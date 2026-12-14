// Terminál — účty, položky, přesuny, platba (databázová část).
//
// Pravidla, která drží celý tenhle soubor:
//  • Ceny se berou VŽDY z databáze (lib/terminalKatalog.vyresPolozku), nikdy od klienta.
//  • Každá operace z tabletu nese `uid` (UUID) → opakování po výpadku nic nezdvojí.
//  • Zaplacení je JEDNA transakce: účet → zaplacen, souvislé číslo účtenky, zápis do zrcadla
//    pokladny (pos_bills / pos_bill_items). Díky tomu fungují uzávěrka, přehledy, marže, export
//    pro účetní i odpis skladu bez dalších změn. Číslo se nikdy nepřidělí nadarmo (bez mezer).
//  • Všechno podle podniku (team_id); účet jiného podniku se tváří jako neexistující.

import { randomBytes, randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { cenaZDb } from './cena';
import { audit } from './audit';
import { businessDayOf, pragueToday } from './pragueTime';
import { vyresPolozku } from './terminalKatalog';
import {
  radekHalere, radekCelkem, souhrnUctu, spocitejUhradu, vratit, presunPolozky, rozdelPomerne, naHalere, naKoruny,
  normalizujZaokrouhleni, jeCerstva, type RadekUctu, type ZpusobPlatby, type SouhrnUctu, type ZaokrouhleniHotovosti,
} from './terminalUcet';

const sql = neon(process.env.DATABASE_URL!);

export type Chyba = { ok: false; status: number; error: string };
export type Ref = { id?: number | null; uid?: string | null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const jeUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const cislo = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const text = (v: unknown, max: number): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Sazba DPH pro položky, které ji v menu nemají (jen u plátce DPH). */
export const VYCHOZI_DPH = 21;

// ---- Nastavení podniku ------------------------------------------------------------

export interface NastaveniTerminalu {
  teamId: number;
  nazev: string;
  mena: string;
  vatPayer: boolean;
  cashRounding: ZaokrouhleniHotovosti;
  payIban: string | null;
  payAccountName: string | null;
  receiptFooter: string | null;
  ico: string | null;
  dic: string | null;
  adresa: string | null;
  eetEnabled: boolean;
  eetProvozovna: string | null;
  eetPokladna: string | null;
  posMode: string;
}

export async function nastaveniTerminalu(teamId: number): Promise<NastaveniTerminalu> {
  const [t] = await sql`
    SELECT name, currency, vat_payer, cash_rounding, pay_iban, pay_account_name, receipt_footer, ico, dic, address,
           eet_enabled, eet_provozovna, eet_pokladna, pos_mode
    FROM teams WHERE id = ${teamId}` as any[];
  return {
    teamId, nazev: String(t?.name ?? ''), mena: String(t?.currency || 'CZK'),
    vatPayer: t?.vat_payer === true, cashRounding: normalizujZaokrouhleni(t?.cash_rounding),
    payIban: t?.pay_iban ? String(t.pay_iban) : null, payAccountName: t?.pay_account_name ? String(t.pay_account_name) : null,
    receiptFooter: t?.receipt_footer ? String(t.receipt_footer) : null,
    ico: t?.ico ? String(t.ico) : null, dic: t?.dic ? String(t.dic) : null, adresa: t?.address ? String(t.address) : null,
    eetEnabled: t?.eet_enabled === true, eetProvozovna: t?.eet_provozovna ? String(t.eet_provozovna) : null,
    eetPokladna: t?.eet_pokladna ? String(t.eet_pokladna) : null, posMode: String(t?.pos_mode ?? 'auto'),
  };
}

/** Pokladna (řada čísel účtenek): v EET to je označení pokladny, jinak „main". */
export const pokladnaTymu = (n: NastaveniTerminalu): string => (n.eetPokladna || 'main').slice(0, 20);

// ---- Tvar účtu pro klienta -----------------------------------------------------------

export interface PolozkaUctu {
  id: number; uid: string; menuItemId: number | null; variantId: number | null; productId: string | null;
  name: string; unitPrice: number; qty: number; modifiers: { id: number; name: string; price: number }[];
  note: string | null; vatRate: number | null; discountPct: number | null;
  status: 'active' | 'void'; voidReason: string | null; source: string; addedAt: string | null; sentAt: string | null;
  lineTotal: number;
}

export interface UcetTvar {
  id: number; uid: string; tableId: number | null; tableName: string | null; name: string | null;
  status: 'open' | 'paid' | 'void'; number: number | null; openedAt: string | null; openedBy: number | null; openedByName: string | null;
  paidAt: string | null; note: string | null; customerId: number | null; splitFrom: number | null;
  discountPct: number | null; discountAmount: number | null;
  method: string | null; cashAmount: number | null; qrAmount: number | null; tendered: number | null; tip: number; rounding: number; change: number | null;
  receiptToken: string | null;
  items: PolozkaUctu[];
  summary: SouhrnUctu;
  /** Náhled úhrady podle zaokrouhlení hotovosti: kolik dát hotově, když se platí celé hotově. */
  cashDue: number; cashRounding: number;
  /** U zaplaceného účtu konečná částka (po zaokrouhlení). */
  total: number | null;
}

const iso = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v).includes('T') || /[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? String(v) : String(v).replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function mapPolozka(r: any): PolozkaUctu {
  const modifiers = Array.isArray(r.modifiers) ? r.modifiers.map((m: any) => ({ id: Number(m.id), name: String(m.name), price: cislo(m.price) })) : [];
  const p: PolozkaUctu = {
    id: Number(r.id), uid: String(r.uid), menuItemId: r.menu_item_id != null ? Number(r.menu_item_id) : null,
    variantId: r.variant_id != null ? Number(r.variant_id) : null, productId: r.product_id ?? null,
    name: String(r.name), unitPrice: cenaZDb(r.unit_price) ?? 0, qty: cislo(r.qty), modifiers,
    note: r.note ?? null, vatRate: r.vat_rate != null ? Number(r.vat_rate) : null,
    discountPct: r.discount_pct != null ? Number(r.discount_pct) : null,
    status: r.status === 'void' ? 'void' : 'active', voidReason: r.void_reason ?? null, source: String(r.source ?? 'terminal'),
    addedAt: iso(r.added_at), sentAt: iso(r.sent_at), lineTotal: 0,
  };
  p.lineTotal = radekCelkem(p);
  return p;
}

export function radekZPolozky(p: PolozkaUctu): RadekUctu {
  return { unitPrice: p.unitPrice, qty: p.qty, modifiers: p.modifiers, discountPct: p.discountPct, status: p.status, vatRate: p.vatRate };
}

function souhrnZ(bill: any, polozky: PolozkaUctu[], n: NastaveniTerminalu): SouhrnUctu {
  return souhrnUctu({
    radky: polozky.map(radekZPolozky),
    sleva: { pct: bill.discount_pct != null ? Number(bill.discount_pct) : null, castka: bill.discount_amount != null ? Number(bill.discount_amount) : null },
    platceDph: n.vatPayer, vychoziDph: VYCHOZI_DPH,
  });
}

export function tvarUctu(bill: any, itemRows: any[], n: NastaveniTerminalu): UcetTvar {
  const polozky = itemRows.map(mapPolozka);
  const souhrn = souhrnZ(bill, polozky, n);
  const hot = spocitejUhradu({ total: souhrn.total, method: 'cash', rezim: n.cashRounding });
  const zaplaceno = bill.status === 'paid';
  const tendered = bill.tendered != null ? Number(bill.tendered) : null;
  const hotovoCelkem = zaplaceno ? cislo(bill.cash_amount) + (bill.method === 'qr' ? 0 : cislo(bill.tip)) : 0;
  return {
    id: Number(bill.id), uid: String(bill.uid), tableId: bill.table_id != null ? Number(bill.table_id) : null, tableName: bill.table_name ?? null,
    name: bill.name ?? null, status: bill.status, number: bill.number != null ? Number(bill.number) : null,
    openedAt: iso(bill.opened_at), openedBy: bill.opened_by != null ? Number(bill.opened_by) : null, openedByName: bill.opened_by_name ?? null,
    paidAt: iso(bill.paid_at), note: bill.note ?? null, customerId: bill.customer_id != null ? Number(bill.customer_id) : null,
    splitFrom: bill.split_from != null ? Number(bill.split_from) : null,
    discountPct: bill.discount_pct != null ? Number(bill.discount_pct) : null, discountAmount: bill.discount_amount != null ? Number(bill.discount_amount) : null,
    method: bill.method ?? null, cashAmount: bill.cash_amount != null ? Number(bill.cash_amount) : null,
    qrAmount: bill.qr_amount != null ? Number(bill.qr_amount) : null, tendered,
    tip: cislo(bill.tip), rounding: cislo(bill.rounding),
    change: zaplaceno && tendered != null ? vratit(tendered, hotovoCelkem).zmena : null,
    receiptToken: zaplaceno ? (bill.receipt_token ?? null) : null,
    items: polozky, summary: souhrn, cashDue: hot.hotove, cashRounding: hot.zaokrouhleni,
    total: zaplaceno && bill.total != null ? Number(bill.total) : null,
  };
}

// ---- Čtení ----------------------------------------------------------------------------

async function radekUctu(teamId: number, ref: Ref): Promise<any | null> {
  if (ref.id != null && Number.isInteger(Number(ref.id))) {
    const [b] = await sql`
      SELECT b.*, ct.name AS table_name, u.name AS opened_by_name FROM terminal_bills b
      LEFT JOIN client_tables ct ON ct.id = b.table_id AND ct.team_id = b.team_id
      LEFT JOIN users u ON u.id = b.opened_by
      WHERE b.team_id = ${teamId} AND b.id = ${Number(ref.id)}` as any[];
    return b ?? null;
  }
  if (jeUuid(ref.uid)) {
    const [b] = await sql`
      SELECT b.*, ct.name AS table_name, u.name AS opened_by_name FROM terminal_bills b
      LEFT JOIN client_tables ct ON ct.id = b.table_id AND ct.team_id = b.team_id
      LEFT JOIN users u ON u.id = b.opened_by
      WHERE b.team_id = ${teamId} AND b.uid = ${ref.uid}::uuid` as any[];
    return b ?? null;
  }
  return null;
}

async function polozkyUctu(teamId: number, billId: number): Promise<any[]> {
  return await sql`
    SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${billId} ORDER BY id` as any[];
}

export async function nactiUcet(teamId: number, ref: Ref, n?: NastaveniTerminalu): Promise<UcetTvar | null> {
  const b = await radekUctu(teamId, ref);
  if (!b) return null;
  return tvarUctu(b, await polozkyUctu(teamId, Number(b.id)), n ?? await nastaveniTerminalu(teamId));
}

export interface StavStolu {
  id: number; name: string; seats: number; mapX: number | null; mapY: number | null; mapW: number | null; mapH: number | null; shape: string | null; rot: number | null;
  bills: number; total: number; since: string | null;
}
export interface StavUctu {
  id: number; uid: string; tableId: number | null; tableName: string | null; name: string | null; openedAt: string | null; openedByName: string | null;
  total: number; items: number; guestItems: number; customerId: number | null;
}

/** Stoly se souhrnem otevřených účtů + seznam otevřených účtů (obrazovka Stoly). */
export async function stavTerminalu(teamId: number): Promise<{ tables: StavStolu[]; bills: StavUctu[] }> {
  const n = await nastaveniTerminalu(teamId);
  const tables = await sql`
    SELECT id, name, seats, map_x, map_y, map_w, map_h, map_shape, map_rot FROM client_tables
    WHERE team_id = ${teamId} AND active = TRUE ORDER BY position, id` as any[];
  const bills = await sql`
    SELECT b.*, ct.name AS table_name, u.name AS opened_by_name FROM terminal_bills b
    LEFT JOIN client_tables ct ON ct.id = b.table_id AND ct.team_id = b.team_id
    LEFT JOIN users u ON u.id = b.opened_by
    WHERE b.team_id = ${teamId} AND b.status = 'open' ORDER BY b.opened_at, b.id` as any[];
  const ids = bills.map(b => Number(b.id));
  const items = ids.length
    ? await sql`SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ANY(${ids}) AND status = 'active'` as any[]
    : [];
  const poUctu = new Map<number, PolozkaUctu[]>();
  const hostPocet = new Map<number, number>();
  for (const r of items) {
    const id = Number(r.bill_id);
    (poUctu.get(id) ?? poUctu.set(id, []).get(id)!).push(mapPolozka(r));
    if (r.source === 'guest') hostPocet.set(id, (hostPocet.get(id) ?? 0) + 1);
  }
  const uctyOut: StavUctu[] = bills.map(b => {
    const pol = poUctu.get(Number(b.id)) ?? [];
    return {
      id: Number(b.id), uid: String(b.uid), tableId: b.table_id != null ? Number(b.table_id) : null, tableName: b.table_name ?? null,
      name: b.name ?? null, openedAt: iso(b.opened_at), openedByName: b.opened_by_name ?? null,
      total: souhrnZ(b, pol, n).total, items: pol.length, guestItems: hostPocet.get(Number(b.id)) ?? 0,
      customerId: b.customer_id != null ? Number(b.customer_id) : null,
    };
  });
  const poStolu = new Map<number, StavUctu[]>();
  for (const u of uctyOut) if (u.tableId != null) (poStolu.get(u.tableId) ?? poStolu.set(u.tableId, []).get(u.tableId)!).push(u);
  return {
    tables: tables.map(t => {
      const u = poStolu.get(Number(t.id)) ?? [];
      return {
        id: Number(t.id), name: String(t.name), seats: Number(t.seats) || 0,
        mapX: t.map_x != null ? Number(t.map_x) : null, mapY: t.map_y != null ? Number(t.map_y) : null,
        mapW: t.map_w != null ? Number(t.map_w) : null, mapH: t.map_h != null ? Number(t.map_h) : null,
        shape: t.map_shape ?? null, rot: t.map_rot != null ? Number(t.map_rot) : null,
        bills: u.length, total: naKoruny(u.reduce((s, x) => s + naHalere(x.total), 0)), since: u.length ? u[0].openedAt : null,
      };
    }),
    bills: uctyOut,
  };
}

// ---- Otevření a úpravy účtu -------------------------------------------------------------

async function stulPatriPodniku(teamId: number, tableId: number): Promise<boolean> {
  const [t] = await sql`SELECT id FROM client_tables WHERE id = ${tableId} AND team_id = ${teamId} AND active = TRUE` as any[];
  return !!t;
}

/** Otevře účet (idempotentně podle uid). Opakované volání se stejným uid vrátí ten samý účet. */
export async function otevriUcet(teamId: number, userId: number | null, v: { uid?: unknown; tableId?: unknown; name?: unknown; splitFrom?: number | null }): Promise<{ ok: true; bill: UcetTvar; existed: boolean } | Chyba> {
  const uid = jeUuid(v.uid) ? v.uid : null;
  if (!uid) return { ok: false, status: 400, error: 'Chybí identifikátor účtu (uid).' };
  const tableId = v.tableId == null || v.tableId === '' ? null : Number(v.tableId);
  if (tableId != null && (!Number.isInteger(tableId) || !(await stulPatriPodniku(teamId, tableId)))) return { ok: false, status: 404, error: 'Stůl nenalezen.' };
  const jmeno = text(v.name, 60) || null;
  const [nove] = await sql`
    INSERT INTO terminal_bills (team_id, uid, table_id, name, status, opened_by, split_from)
    VALUES (${teamId}, ${uid}::uuid, ${tableId}, ${jmeno}, 'open', ${userId || null}, ${v.splitFrom ?? null})
    ON CONFLICT (uid) DO NOTHING RETURNING id` as any[];
  const bill = await nactiUcet(teamId, nove ? { id: Number(nove.id) } : { uid });
  if (!bill) return { ok: false, status: 409, error: 'Identifikátor účtu už patří jinému účtu.' };
  return { ok: true, bill, existed: !nove };
}

async function otevrenyUcet(teamId: number, ref: Ref): Promise<{ ok: true; bill: any } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (b.status !== 'open') return { ok: false, status: 409, error: 'Účet už není otevřený.' };
  return { ok: true, bill: b };
}

export interface PridaniVstup {
  uid?: unknown; menuItemId?: unknown; variantId?: unknown; modifierIds?: unknown; qty?: unknown; note?: unknown;
  source?: 'terminal' | 'guest';
}

/** Přidá položku na účet. Cena, název a DPH jdou z databáze; množství je jediné, co řídí klient. */
export async function pridejPolozku(teamId: number, userId: number | null, ref: Ref, v: PridaniVstup): Promise<{ ok: true; bill: UcetTvar; duplicate: boolean } | Chyba> {
  const u = await otevrenyUcet(teamId, ref);
  if (!u.ok) return u;
  const uid = jeUuid(v.uid) ? v.uid : null;
  if (!uid) return { ok: false, status: 400, error: 'Chybí identifikátor položky (uid).' };
  const [uz] = await sql`SELECT bill_id FROM terminal_bill_items WHERE uid = ${uid}::uuid AND team_id = ${teamId}` as any[];
  if (uz) {
    if (Number(uz.bill_id) !== Number(u.bill.id)) return { ok: false, status: 409, error: 'Identifikátor položky už patří jinému účtu.' };
    return { ok: true, bill: (await nactiUcet(teamId, { id: Number(u.bill.id) }))!, duplicate: true };
  }
  const qty = v.qty == null || v.qty === '' ? 1 : Number(v.qty);
  if (!Number.isFinite(qty) || qty <= 0 || qty > 999) return { ok: false, status: 400, error: 'Neplatné množství.' };
  const menuItemId = Number(v.menuItemId);
  if (!Number.isInteger(menuItemId) || menuItemId <= 0) return { ok: false, status: 400, error: 'Chybí položka z menu.' };
  const variantId = v.variantId == null || v.variantId === '' ? null : Number(v.variantId);
  const r = await vyresPolozku(teamId, menuItemId, variantId, Array.isArray(v.modifierIds) ? v.modifierIds.map(Number) : [], { host: v.source === 'guest' });
  if (!r.ok) return r;
  const p = r.polozka;
  const zdroj = v.source === 'guest' ? 'guest' : 'terminal';
  await sql`
    INSERT INTO terminal_bill_items (team_id, bill_id, uid, menu_item_id, variant_id, product_id, name, unit_price, qty, modifiers, note, vat_rate, added_by, source)
    VALUES (${teamId}, ${Number(u.bill.id)}, ${uid}::uuid, ${p.menuItemId}, ${p.variantId}, ${p.productId}, ${p.name}, ${p.unitPrice}, ${qty},
            ${JSON.stringify(p.modifiers)}::jsonb, ${text(v.note, 200) || null}, ${p.vatRate}, ${userId}, ${zdroj})
    ON CONFLICT (uid) DO NOTHING`;
  return { ok: true, bill: (await nactiUcet(teamId, { id: Number(u.bill.id) }))!, duplicate: false };
}

export interface UpravaPolozky { qty?: unknown; note?: unknown; discountPct?: unknown; void?: unknown; reason?: unknown }
export interface Prava { storno?: boolean; sleva?: boolean; presun?: boolean }

/** Změní množství, poznámku, slevu nebo stornuje položku otevřeného účtu. */
export async function upravPolozku(teamId: number, userId: number | null, ref: Ref, polozka: Ref, v: UpravaPolozky, prava: Prava): Promise<{ ok: true; bill: UcetTvar } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (b.status === 'paid') return { ok: false, status: 409, error: 'Zaplacený účet nejde upravit, použij vrácení.' };
  if (b.status !== 'open') return { ok: false, status: 409, error: 'Účet už není otevřený.' };
  const [r] = (jeUuid(polozka.uid)
    ? await sql`SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${Number(b.id)} AND uid = ${polozka.uid}::uuid`
    : await sql`SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${Number(b.id)} AND id = ${Number(polozka.id) || 0}`) as any[];
  if (!r) return { ok: false, status: 404, error: 'Položka nenalezena.' };
  const hotovo = async () => ({ ok: true as const, bill: (await nactiUcet(teamId, { id: Number(b.id) }))! });
  if (v.void === true) {
    // Překlep se opravuje na místě: položku přidanou před chvílí smí odebrat i obsluha bez oprávnění ke stornu
    // (důvod se doplní sám, audit ji pozná podle „oprava"). Starší položka je storno a chce oprávnění i důvod.
    const oprava = !prava.storno && jeCerstva(r.added_at, r.source);
    if (!prava.storno && !oprava) return { ok: false, status: 403, error: 'Na storno nemáš oprávnění.' };
    const reason = text(v.reason, 120) || (oprava ? 'Oprava obsluhy' : '');
    if (!reason) return { ok: false, status: 400, error: 'Napiš důvod storna.' };
    if (r.status === 'void') return hotovo();
    await sql`
      UPDATE terminal_bill_items SET status = 'void', void_reason = ${reason}, void_by = ${userId}, void_at = NOW()
      WHERE id = ${Number(r.id)} AND team_id = ${teamId} AND status = 'active'`;
    await audit(teamId, userId, 'terminal.storno', 'terminal_bill', Number(b.id), `${String(r.name)} ×${Number(r.qty)}: ${reason}${oprava ? ' (oprava do 2 min)' : ''}`);
    return hotovo();
  }
  if (r.status === 'void') return { ok: false, status: 409, error: 'Položka je stornovaná.' };
  if (v.qty !== undefined) {
    const qty = Number(v.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 999) return { ok: false, status: 400, error: 'Neplatné množství.' };
    await sql`UPDATE terminal_bill_items SET qty = ${qty} WHERE id = ${Number(r.id)} AND team_id = ${teamId}`;
  }
  if (v.note !== undefined) await sql`UPDATE terminal_bill_items SET note = ${text(v.note, 200) || null} WHERE id = ${Number(r.id)} AND team_id = ${teamId}`;
  if (v.discountPct !== undefined) {
    if (!prava.sleva) return { ok: false, status: 403, error: 'Na slevu nemáš oprávnění.' };
    const p = v.discountPct === null || v.discountPct === '' ? null : Number(v.discountPct);
    if (p != null && (!Number.isFinite(p) || p < 0 || p > 100)) return { ok: false, status: 400, error: 'Sleva musí být 0 až 100 %.' };
    await sql`UPDATE terminal_bill_items SET discount_pct = ${p} WHERE id = ${Number(r.id)} AND team_id = ${teamId}`;
    await audit(teamId, userId, 'terminal.sleva', 'terminal_bill', Number(b.id), `${String(r.name)}: ${p ?? 0} %`);
  }
  return hotovo();
}

export interface UpravaUctu {
  name?: unknown; tableId?: unknown; note?: unknown; customerId?: unknown;
  discountPct?: unknown; discountAmount?: unknown; void?: unknown; reason?: unknown;
}

/** Název, stůl, poznámka, host (věrnost), sleva na účet, storno celého otevřeného účtu. */
export async function upravUcet(teamId: number, userId: number | null, ref: Ref, v: UpravaUctu, prava: Prava): Promise<{ ok: true; bill: UcetTvar } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (b.status !== 'open') return { ok: false, status: 409, error: 'Účet už není otevřený.' };
  const id = Number(b.id);
  if (v.void === true) {
    if (!prava.storno) return { ok: false, status: 403, error: 'Na storno nemáš oprávnění.' };
    const reason = text(v.reason, 120);
    if (!reason) return { ok: false, status: 400, error: 'Napiš důvod storna.' };
    await sql.transaction([
      sql`UPDATE terminal_bill_items SET status = 'void', void_reason = ${reason}, void_by = ${userId}, void_at = NOW()
          WHERE bill_id = ${id} AND team_id = ${teamId} AND status = 'active'`,
      sql`UPDATE terminal_bills SET status = 'void', void_reason = ${reason} WHERE id = ${id} AND team_id = ${teamId} AND status = 'open'`,
    ]);
    await audit(teamId, userId, 'terminal.storno_uctu', 'terminal_bill', id, reason);
    return { ok: true, bill: (await nactiUcet(teamId, { id }))! };
  }
  if (v.name !== undefined) await sql`UPDATE terminal_bills SET name = ${text(v.name, 60) || null} WHERE id = ${id} AND team_id = ${teamId}`;
  if (v.note !== undefined) await sql`UPDATE terminal_bills SET note = ${text(v.note, 300) || null} WHERE id = ${id} AND team_id = ${teamId}`;
  if (v.tableId !== undefined) {
    const t = v.tableId === null || v.tableId === '' ? null : Number(v.tableId);
    if (t != null && (!Number.isInteger(t) || !(await stulPatriPodniku(teamId, t)))) return { ok: false, status: 404, error: 'Stůl nenalezen.' };
    await sql`UPDATE terminal_bills SET table_id = ${t} WHERE id = ${id} AND team_id = ${teamId}`;
  }
  if (v.customerId !== undefined) {
    const c = v.customerId === null || v.customerId === '' ? null : Number(v.customerId);
    if (c != null) {
      const [m] = Number.isInteger(c) ? await sql`SELECT customer_id FROM client_memberships WHERE team_id = ${teamId} AND customer_id = ${c}` as any[] : [];
      if (!m) return { ok: false, status: 404, error: 'Host nenalezen.' };
    }
    await sql`UPDATE terminal_bills SET customer_id = ${c} WHERE id = ${id} AND team_id = ${teamId}`;
  }
  if (v.discountPct !== undefined || v.discountAmount !== undefined) {
    if (!prava.sleva) return { ok: false, status: 403, error: 'Na slevu nemáš oprávnění.' };
    const pct = v.discountPct === undefined ? undefined : v.discountPct === null || v.discountPct === '' ? null : Number(v.discountPct);
    const amt = v.discountAmount === undefined ? undefined : v.discountAmount === null || v.discountAmount === '' ? null : Number(v.discountAmount);
    if ((pct != null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) || (amt != null && (!Number.isFinite(amt) || amt < 0))) {
      return { ok: false, status: 400, error: 'Sleva je neplatná.' };
    }
    if (pct !== undefined) await sql`UPDATE terminal_bills SET discount_pct = ${pct} WHERE id = ${id} AND team_id = ${teamId}`;
    if (amt !== undefined) await sql`UPDATE terminal_bills SET discount_amount = ${amt} WHERE id = ${id} AND team_id = ${teamId}`;
    await audit(teamId, userId, 'terminal.sleva', 'terminal_bill', id, `účet: ${pct ?? 0} % / ${amt ?? 0}`);
  }
  return { ok: true, bill: (await nactiUcet(teamId, { id }))! };
}

// ---- Přesun a rozdělení ---------------------------------------------------------------------

export interface PresunVstup {
  /** Položky k přesunu (celé, nebo část množství). */
  items?: unknown;
  /** Cíl: existující účet, stůl (otevře se nový účet, nebo se použije první otevřený), nebo nový účet podle uid. */
  toBillId?: unknown; toBillUid?: unknown; toTableId?: unknown; newBillUid?: unknown; name?: unknown;
}

/**
 * Přesune položky na jiný účet (move), nebo je odloží do nového účtu u téhož stolu (split).
 * Vše v jedné transakci; položka s částí množství se rozdělí na dva řádky.
 */
export async function presunNaUcet(teamId: number, userId: number, ref: Ref, v: PresunVstup, rezim: 'move' | 'split'): Promise<{ ok: true; from: UcetTvar; to: UcetTvar } | Chyba> {
  const z = await otevrenyUcet(teamId, ref);
  if (!z.ok) return z;
  const zdroj = z.bill;
  // Položky se dají vybrat podle id, nebo podle uid (offline vytvořené položky id ještě neznají).
  const uidy = Array.isArray(v.items) ? (v.items as any[]).map(x => x?.uid).filter(jeUuid) : [];
  const poUid = new Map<string, number>();
  if (uidy.length) {
    for (const r of await sql`SELECT id, uid FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${Number(zdroj.id)} AND uid = ANY(${uidy}::uuid[])` as any[]) poUid.set(String(r.uid), Number(r.id));
  }
  const vyber = Array.isArray(v.items)
    ? (v.items as any[]).map(x => ({ id: x?.id != null ? Number(x.id) : (jeUuid(x?.uid) ? (poUid.get(x.uid) ?? NaN) : NaN), qty: x?.qty == null ? null : Number(x.qty) }))
    : [];
  if (!vyber.length || vyber.some(x => !Number.isInteger(x.id))) return { ok: false, status: 400, error: 'Vyber položky k přesunu.' };

  // Cílový účet
  let cil: any = null;
  if (v.toBillId != null || jeUuid(v.toBillUid)) {
    cil = await radekUctu(teamId, v.toBillId != null ? { id: Number(v.toBillId) } : { uid: String(v.toBillUid) });
    if (!cil) return { ok: false, status: 404, error: 'Cílový účet nenalezen.' };
    if (cil.status !== 'open') return { ok: false, status: 409, error: 'Cílový účet už není otevřený.' };
    if (Number(cil.id) === Number(zdroj.id)) return { ok: false, status: 400, error: 'Cílový účet je stejný jako zdrojový.' };
  } else {
    const tableId = v.toTableId != null && v.toTableId !== '' ? Number(v.toTableId) : rezim === 'split' ? (zdroj.table_id != null ? Number(zdroj.table_id) : null) : null;
    if (tableId != null && !(await stulPatriPodniku(teamId, tableId))) return { ok: false, status: 404, error: 'Stůl nenalezen.' };
    // Přesun na stůl s otevřeným účtem jde na ten účet; rozdělení vždy zakládá nový.
    if (rezim === 'move' && tableId != null && !jeUuid(v.newBillUid)) {
      const [o] = await sql`
        SELECT id FROM terminal_bills WHERE team_id = ${teamId} AND table_id = ${tableId} AND status = 'open' AND id <> ${Number(zdroj.id)} ORDER BY id LIMIT 1` as any[];
      if (o) cil = await radekUctu(teamId, { id: Number(o.id) });
    }
    if (!cil) {
      const uid = jeUuid(v.newBillUid) ? v.newBillUid : randomUUID();
      const o = await otevriUcet(teamId, userId, { uid, tableId, name: v.name, splitFrom: rezim === 'split' ? Number(zdroj.id) : null });
      if (!o.ok) return o;
      cil = await radekUctu(teamId, { id: o.bill.id });
      if (cil.status !== 'open') return { ok: false, status: 409, error: 'Cílový účet už není otevřený.' };
      if (Number(cil.id) === Number(zdroj.id)) return { ok: false, status: 400, error: 'Cílový účet je stejný jako zdrojový.' };
    }
  }

  const radky = (await polozkyUctu(teamId, Number(zdroj.id))).filter(r => r.status === 'active').map(r => ({ ...r, id: Number(r.id), qty: Number(r.qty) }));
  const p = presunPolozky(radky, vyber);
  if (!p.ok) return { ok: false, status: 400, error: p.error ?? 'Přesun se nepovedl.' };
  const celeIds = new Set(radky.map(r => r.id));
  const writes: any[] = [];
  for (const m of p.presunuto) {
    const puvodni = radky.find(r => r.id === m.zdrojId)!;
    if (Math.abs(m.qty - puvodni.qty) < 1e-9) {
      writes.push(sql`UPDATE terminal_bill_items SET bill_id = ${Number(cil.id)} WHERE id = ${m.zdrojId} AND team_id = ${teamId} AND bill_id = ${Number(zdroj.id)}`);
    } else {
      writes.push(sql`UPDATE terminal_bill_items SET qty = ${Math.round((puvodni.qty - m.qty) * 1000) / 1000} WHERE id = ${m.zdrojId} AND team_id = ${teamId} AND bill_id = ${Number(zdroj.id)}`);
      writes.push(sql`
        INSERT INTO terminal_bill_items (team_id, bill_id, uid, menu_item_id, variant_id, product_id, name, unit_price, qty, modifiers, note, vat_rate, discount_pct, added_by, added_at, source)
        SELECT team_id, ${Number(cil.id)}::int, ${randomUUID()}::uuid, menu_item_id, variant_id, product_id, name, unit_price, ${m.qty}::numeric, modifiers, note, vat_rate, discount_pct, added_by, added_at, source
        FROM terminal_bill_items WHERE id = ${m.zdrojId} AND team_id = ${teamId}`);
    }
    celeIds.delete(m.zdrojId);
  }
  await sql.transaction(writes);
  // Zdrojový účet bez položek při přesunu zaniká (rozdělení ho nechá otevřený, ať obsluha zaplatí zbytek).
  const [zb] = await sql`SELECT COUNT(*)::int AS n FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${Number(zdroj.id)} AND status = 'active'` as any[];
  if (rezim === 'move' && Number(zb?.n) === 0) {
    await sql`UPDATE terminal_bills SET status = 'void', void_reason = 'Přesunuto na jiný účet' WHERE id = ${Number(zdroj.id)} AND team_id = ${teamId} AND status = 'open'`;
  }
  return { ok: true, from: (await nactiUcet(teamId, { id: Number(zdroj.id) }))!, to: (await nactiUcet(teamId, { id: Number(cil.id) }))! };
}

// ---- Zaplacení -------------------------------------------------------------------------------

export interface PlatbaVstup {
  method?: unknown; cash?: unknown; qr?: unknown; tendered?: unknown; tip?: unknown; customerId?: unknown;
}

export interface VysledekPlatby {
  ok: true; bill: UcetTvar; alreadyPaid: boolean;
  change: number; receiptUrl: string;
  loyalty: { ok: boolean; message?: string; error?: string } | null;
}

const peniz = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
};

/**
 * Zaplatí účet: jedna transakce (účet, číslo účtenky, zrcadlo pokladny), potom věrnost a odpis skladu.
 * Opakované volání zaplaceného účtu vrátí hotovou účtenku (`alreadyPaid`), nic se nezapíše podruhé.
 */
export async function zaplatUcet(teamId: number, userId: number, ref: Ref, v: PlatbaVstup): Promise<VysledekPlatby | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  const n = await nastaveniTerminalu(teamId);
  if (b.status === 'paid') {
    const bill = (await nactiUcet(teamId, { id: Number(b.id) }, n))!;
    return { ok: true, bill, alreadyPaid: true, change: bill.change ?? 0, receiptUrl: `/u/${bill.receiptToken}`, loyalty: null };
  }
  if (b.status !== 'open') return { ok: false, status: 409, error: 'Účet už není otevřený.' };
  const polozkyRows = (await polozkyUctu(teamId, Number(b.id)));
  const polozky = polozkyRows.map(mapPolozka);
  const aktivni = polozky.filter(p => p.status === 'active');
  if (!aktivni.length) return { ok: false, status: 400, error: 'Účet je prázdný.' };
  const souhrn = souhrnZ(b, polozky, n);

  const method = String(v.method ?? '') as ZpusobPlatby;
  if (method !== 'cash' && method !== 'qr' && method !== 'mixed') return { ok: false, status: 400, error: 'Vyber způsob platby.' };
  const tip = peniz(v.tip), cash = peniz(v.cash), qr = peniz(v.qr), tendered = peniz(v.tendered);
  if ([tip, cash, qr, tendered].some(x => x !== null && Number.isNaN(x))) return { ok: false, status: 400, error: 'Částka není platná.' };
  if (method === 'qr' && !(souhrn.total > 0)) return { ok: false, status: 400, error: 'Účet nemá co platit.' };
  let qrCast = qr;
  if (method === 'mixed' && qrCast == null && cash != null) qrCast = Math.round((souhrn.total - cash) * 100) / 100;
  const uh = spocitejUhradu({ total: souhrn.total, method, qr: qrCast, tip, rezim: n.cashRounding });
  if (!uh.ok) return { ok: false, status: 400, error: uh.error ?? 'Platba je neplatná.' };
  if (tendered != null && uh.hotoveCelkem > 0 && vratit(tendered, uh.hotoveCelkem).chybi > 0) return { ok: false, status: 400, error: 'Přijatá částka nestačí.' };

  let customerId = b.customer_id != null ? Number(b.customer_id) : null;
  if (v.customerId !== undefined && v.customerId !== null && v.customerId !== '') {
    const c = Number(v.customerId);
    const [m] = Number.isInteger(c) ? await sql`SELECT customer_id FROM client_memberships WHERE team_id = ${teamId} AND customer_id = ${c}` as any[] : [];
    if (!m) return { ok: false, status: 404, error: 'Host nenalezen.' };
    customerId = c;
  }

  const token = randomBytes(24).toString('base64url');
  const registr = pokladnaTymu(n);
  const kdy = new Date();
  const kdyIso = kdy.toISOString();
  const den = businessDayOf(kdy) || kdyIso.slice(0, 10);
  const billId = Number(b.id);
  const posId = `mgr-${billId}`;

  // Řádky pro zrcadlo: cena za kus po slevě na položku a po poměrném podílu slevy účtu.
  const hodnoty = aktivni.map(p => radekHalere(radekZPolozky(p)));
  const slevaUctuH = naHalere(souhrn.sleva);
  const podily = rozdelPomerne(slevaUctuH, hodnoty);
  const sazbaDphVychozi = VYCHOZI_DPH;
  const polozkaSlevaCelkem = aktivni.reduce((s, p) => {
    const kus = naHalere(p.unitPrice) + p.modifiers.reduce((a, m) => a + naHalere(m.price), 0);
    return s + (Math.round(kus * p.qty) - radekHalere(radekZPolozky(p)));
  }, 0);
  const prodId: string[] = [], prodNazev: string[] = [], prodMnozstvi: number[] = [], prodCena: number[] = [], prodDph: (number | null)[] = [], prodSleva: (string | null)[] = [];
  aktivni.forEach((p, i) => {
    prodId.push(p.productId ?? `m:${p.menuItemId ?? 0}`);
    prodNazev.push(p.modifiers.length ? `${p.name} + ${p.modifiers.map(m => m.name).join(', ')}` : p.name);
    prodMnozstvi.push(p.qty);
    prodCena.push(naKoruny(Math.round((hodnoty[i] - podily[i]) / p.qty)));
    prodDph.push(n.vatPayer ? (p.vatRate ?? sazbaDphVychozi) : (p.vatRate ?? null));
    prodSleva.push(p.discountPct ? JSON.stringify([{ type: 'percent', value: p.discountPct }]) : null);
  });
  const taxSummaries = n.vatPayer && souhrn.dph ? Object.fromEntries(souhrn.dph.map(d => [String(d.sazba), d.dph])) : null;
  const [kdo] = await sql`SELECT (SELECT name FROM users WHERE id = ${userId}) AS plati, (SELECT name FROM users WHERE id = ${b.opened_by ?? userId}) AS otevrel` as any[];
  const celkemSleva = naKoruny(polozkaSlevaCelkem + slevaUctuH);
  const metodaPos = method;
  const jenQr = method === 'qr';
  const aktivnichPoloZek = aktivni.length;

  const vysledky = await sql.transaction([
    // 1) účet → zaplacen (jen když je ještě otevřený a nezměnily se položky)
    sql`
      UPDATE terminal_bills SET status = 'paid', paid_at = ${kdyIso}::timestamp, paid_by = ${userId}, method = ${method},
        cash_amount = ${uh.hotove}, qr_amount = ${uh.qr}, tendered = ${tendered}, tip = ${uh.spropitne}, rounding = ${uh.zaokrouhleni},
        total = ${uh.uctovano}, receipt_token = ${token}, register = ${registr}, customer_id = ${customerId}
      WHERE id = ${billId} AND team_id = ${teamId} AND status = 'open'
        AND (SELECT COUNT(*) FROM terminal_bill_items i WHERE i.bill_id = ${billId} AND i.team_id = ${teamId} AND i.status = 'active') = ${aktivnichPoloZek}
      RETURNING id`,
    // 2) číslo účtenky: souvislá řada; čítač se zvedne jen pro účet, který právě tahle transakce zaplatila
    sql`
      WITH c AS (
        INSERT INTO terminal_counters (team_id, register, last_number)
        SELECT ${teamId}::int, ${registr}::text, 1
        WHERE EXISTS (SELECT 1 FROM terminal_bills WHERE id = ${billId} AND team_id = ${teamId} AND status = 'paid' AND number IS NULL AND receipt_token = ${token})
        ON CONFLICT (team_id, register) DO UPDATE SET last_number = terminal_counters.last_number + 1
        RETURNING last_number)
      UPDATE terminal_bills SET number = (SELECT last_number FROM c)
      WHERE id = ${billId} AND team_id = ${teamId} AND number IS NULL AND receipt_token = ${token} AND EXISTS (SELECT 1 FROM c)
      RETURNING number`,
    // 3) zrcadlo pokladny: účet (idempotentně)
    sql`
      INSERT INTO pos_bills (team_id, bill_id, day, created_at, paid_at, modified_at, final_price, without_tax, tips, discount, rounding, currency,
        payment_method, cash, card, other, other_methods, refunded, deleted, desk_id, created_by_id, created_by_name, paid_by_id, paid_by_name,
        order_provider, tax_summaries, fiscalized, items_synced, customer_id, updated_at)
      SELECT ${teamId}::int, ${posId}::text, ${den}::text, ${iso(b.opened_at) ?? kdyIso}::text, ${kdyIso}::text, ${kdyIso}::text, ${uh.uctovano}::numeric,
        ${n.vatPayer && souhrn.bezDph != null ? souhrn.bezDph : null}::numeric, ${uh.spropitne}::numeric, ${celkemSleva}::numeric, ${uh.zaokrouhleni}::numeric, ${n.mena}::text,
        ${metodaPos}::text, ${uh.hotove}::numeric, 0, ${uh.qr}::numeric, ${JSON.stringify(uh.qr > 0 ? { qr: uh.qr } : {})}::jsonb, FALSE, FALSE,
        ${b.table_id != null ? String(b.table_id) : null}::text, ${b.opened_by != null ? String(b.opened_by) : null}::text, ${kdo?.otevrel ?? null}::text, ${String(userId)}::text, ${kdo?.plati ?? null}::text,
        'managero', ${taxSummaries ? JSON.stringify(taxSummaries) : null}::jsonb, FALSE, TRUE, ${customerId}::int, NOW()
      WHERE EXISTS (SELECT 1 FROM terminal_bills WHERE id = ${billId} AND team_id = ${teamId} AND status = 'paid' AND receipt_token = ${token})
      ON CONFLICT (team_id, bill_id) DO NOTHING`,
    // 4) zrcadlo pokladny: položky (jen když tam ještě nejsou)
    sql`
      INSERT INTO pos_bill_items (team_id, bill_id, product_id, name, amount, price, vat_rate, discounts)
      SELECT ${teamId}::int, ${posId}::text, x.product_id, x.name, x.amount, x.price, x.vat, x.disc::jsonb
      FROM unnest(${prodId}::text[], ${prodNazev}::text[], ${prodMnozstvi}::numeric[], ${prodCena}::numeric[], ${prodDph}::numeric[], ${prodSleva}::text[])
        AS x(product_id, name, amount, price, vat, disc)
      WHERE EXISTS (SELECT 1 FROM terminal_bills WHERE id = ${billId} AND team_id = ${teamId} AND status = 'paid' AND receipt_token = ${token})
        AND NOT EXISTS (SELECT 1 FROM pos_bill_items q WHERE q.team_id = ${teamId} AND q.bill_id = ${posId})`,
  ]);
  void jenQr;
  const vyhral = Array.isArray(vysledky?.[0]) && (vysledky[0] as any[]).length > 0;
  const bill = (await nactiUcet(teamId, { id: billId }, n))!;
  if (!vyhral) {
    if (bill.status === 'paid') return { ok: true, bill, alreadyPaid: true, change: bill.change ?? 0, receiptUrl: `/u/${bill.receiptToken}`, loyalty: null };
    return { ok: false, status: 409, error: 'Účet se mezitím změnil. Načti ho znovu a zkus platbu zopakovat.' };
  }

  // Po zaplacení: věrnost (nikdy neshodí platbu) a odpis skladu (na pozadí).
  let loyalty: VysledekPlatby['loyalty'] = null;
  if (customerId != null) {
    try {
      const { pripisZUctu } = await import('./vernostZUctu');
      const [h] = await sql`SELECT name FROM users WHERE id = ${customerId}` as any[];
      const r = await pripisZUctu({ teamId, customer: { id: customerId, name: String(h?.name ?? 'Host') }, billId: posId, staffId: userId, castka: Math.round(uh.uctovano), zdroj: 'auto' });
      loyalty = r.ok ? { ok: true, message: r.message } : { ok: false, error: r.error };
    } catch { loyalty = { ok: false, error: 'Věrnost se nepodařilo připsat.' }; }
  }
  try {
    const { after } = await import('next/server');
    const { runPosSync } = await import('./posSync');
    try { after(() => runPosSync(teamId, null, true).then(() => undefined, () => undefined)); }
    catch { await runPosSync(teamId, null, true); }
  } catch { /* odpis dožene tik nebo cron */ }

  const zmena = tendered != null ? vratit(tendered, uh.hotoveCelkem).zmena : 0;
  return { ok: true, bill, alreadyPaid: false, change: zmena, receiptUrl: `/u/${token}`, loyalty };
}

/** Vrácení zaplaceného účtu (storno po zaplacení): účet se označí, tržba se z přehledů odečte. */
export async function vratUcet(teamId: number, userId: number, ref: Ref, reasonRaw: unknown): Promise<{ ok: true; bill: UcetTvar } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (b.status !== 'paid') return { ok: false, status: 409, error: 'Vrátit jde jen zaplacený účet.' };
  const reason = text(reasonRaw, 120);
  if (!reason) return { ok: false, status: 400, error: 'Napiš důvod vrácení.' };
  const posId = `mgr-${Number(b.id)}`;
  await sql.transaction([
    sql`UPDATE terminal_bills SET status = 'void', void_reason = ${reason} WHERE id = ${Number(b.id)} AND team_id = ${teamId} AND status = 'paid'`,
    sql`UPDATE pos_bills SET refunded = TRUE, modified_at = ${new Date().toISOString()}, updated_at = NOW() WHERE team_id = ${teamId} AND bill_id = ${posId}`,
  ]);
  await audit(teamId, userId, 'terminal.vraceni', 'terminal_bill', Number(b.id), reason);
  return { ok: true, bill: (await nactiUcet(teamId, { id: Number(b.id) }))! };
}

// ---- Hotovostní pohyby a přehled dne ------------------------------------------------------------

export async function zapisPohyb(teamId: number, userId: number, v: { uid?: unknown; kind?: unknown; amount?: unknown; note?: unknown }): Promise<{ ok: true; duplicate: boolean } | Chyba> {
  const kind = v.kind === 'in' || v.kind === 'out' ? v.kind : null;
  if (!kind) return { ok: false, status: 400, error: 'Vyber vklad nebo výběr.' };
  const amount = Number(v.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) return { ok: false, status: 400, error: 'Částka není platná.' };
  const uid = jeUuid(v.uid) ? v.uid : null;
  const r = await sql`
    INSERT INTO terminal_cash_moves (team_id, kind, amount, note, by_user, uid)
    VALUES (${teamId}, ${kind}, ${Math.round(amount * 100) / 100}, ${text(v.note, 200) || null}, ${userId}, ${uid}::uuid)
    ON CONFLICT (uid) DO NOTHING RETURNING id` as any[];
  return { ok: true, duplicate: uid != null && !r.length };
}

export interface PrehledDne {
  day: string; bills: number; total: number; cash: number; qr: number; tips: number; rounding: number; discounts: number;
  moves: { id: number; kind: 'in' | 'out'; amount: number; note: string | null; at: string | null }[];
  cashIn: number; cashOut: number;
  /** Hotovost, která má být v zásuvce: hotově z účtů + vklady − výběry (bez počátečního stavu). */
  expectedCash: number;
  openBills: number; openTotal: number;
}

/** Přehled obchodního dne: hotově / QR / počet účtů z pos_bills (zdroj pro uzávěrku) + hotovostní pohyby. */
export async function prehledDne(teamId: number, den?: string): Promise<PrehledDne> {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(den ?? '')) ? String(den) : (businessDayOf(new Date()) || pragueToday());
  const [s] = await sql`
    SELECT COUNT(*)::int AS n, COALESCE(SUM(final_price), 0) AS total, COALESCE(SUM(cash), 0) AS cash, COALESCE(SUM(other), 0) AS qr,
           COALESCE(SUM(tips), 0) AS tips, COALESCE(SUM(rounding), 0) AS rounding, COALESCE(SUM(discount), 0) AS discounts
    FROM pos_bills
    WHERE team_id = ${teamId} AND day = ${day} AND order_provider = 'managero' AND deleted = FALSE AND refunded = FALSE` as any[];
  const moves = await sql`
    SELECT id, kind, amount, note, "at" FROM terminal_cash_moves
    WHERE team_id = ${teamId} AND ((("at" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') - INTERVAL '6 hours')::date = ${day}::date
    ORDER BY "at", id` as any[];
  const [o] = await sql`SELECT id FROM terminal_bills WHERE team_id = ${teamId} AND status = 'open' LIMIT 1` as any[];
  let openBills = 0, openTotal = 0;
  if (o) {
    const st = await stavTerminalu(teamId);
    openBills = st.bills.length; openTotal = naKoruny(st.bills.reduce((a, b) => a + naHalere(b.total), 0));
  }
  const cashIn = naKoruny(moves.filter(m => m.kind === 'in').reduce((a, m) => a + naHalere(Number(m.amount)), 0));
  const cashOut = naKoruny(moves.filter(m => m.kind === 'out').reduce((a, m) => a + naHalere(Number(m.amount)), 0));
  const cash = naKoruny(naHalere(Number(s.cash)));
  return {
    day, bills: Number(s.n) || 0, total: naKoruny(naHalere(Number(s.total))), cash, qr: naKoruny(naHalere(Number(s.qr))),
    tips: naKoruny(naHalere(Number(s.tips))), rounding: naKoruny(naHalere(Number(s.rounding))), discounts: naKoruny(naHalere(Number(s.discounts))),
    moves: moves.map(m => ({ id: Number(m.id), kind: m.kind === 'out' ? 'out' as const : 'in' as const, amount: Number(m.amount), note: m.note ?? null, at: iso(m.at) })),
    cashIn, cashOut, expectedCash: naKoruny(naHalere(cash) + naHalere(cashIn) - naHalere(cashOut)), openBills, openTotal,
  };
}

// ---- Veřejná účtenka ------------------------------------------------------------------------------

export interface VerejnaUctenka {
  podnik: { nazev: string; ico: string | null; dic: string | null; adresa: string | null };
  cislo: number | null; zaplaceno: string | null; mena: string; metoda: string | null;
  polozky: { nazev: string; mnozstvi: number; cena: number; priplatky: string[]; poznamka: string | null; celkem: number }[];
  mezisoucet: number; sleva: number; zaokrouhleni: number; spropitne: number; celkem: number;
  dph: { sazba: number; zaklad: number; dph: number; celkem: number }[] | null;
  paticka: string | null; vracena: boolean;
}

/** Účtenka podle tokenu (24+ náhodných znaků). Jen to, co patří na papír: žádná jména obsluhy ani hosta. */
export async function verejnaUctenka(token: string): Promise<VerejnaUctenka | null> {
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(token)) return null;
  const [b] = await sql`SELECT * FROM terminal_bills WHERE receipt_token = ${token} AND status IN ('paid', 'void') AND paid_at IS NOT NULL` as any[];
  if (!b) return null;
  const teamId = Number(b.team_id);
  const n = await nastaveniTerminalu(teamId);
  const bill = tvarUctu(b, await polozkyUctu(teamId, Number(b.id)), n);
  const aktivni = bill.items.filter(i => i.status === 'active');
  return {
    podnik: { nazev: n.nazev, ico: n.ico, dic: n.dic, adresa: n.adresa },
    cislo: bill.number, zaplaceno: bill.paidAt, mena: n.mena, metoda: bill.method,
    polozky: aktivni.map(i => ({ nazev: i.name, mnozstvi: i.qty, cena: i.unitPrice, priplatky: i.modifiers.map(m => m.name), poznamka: i.note, celkem: i.lineTotal })),
    mezisoucet: bill.summary.mezisoucet, sleva: bill.summary.sleva, zaokrouhleni: bill.rounding, spropitne: bill.tip,
    celkem: bill.total ?? bill.summary.total, dph: n.vatPayer ? bill.summary.dph : null, paticka: n.receiptFooter, vracena: b.status === 'void',
  };
}

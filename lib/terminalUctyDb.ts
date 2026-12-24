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
import { sirkaTisku, type SirkaTisku } from './terminalTisk';
import { audit } from './audit';
import { businessDayOf, pragueToday } from './pragueTime';
import { vyresPolozku, zrcadliPoZmeneMenu, menuProTerminal, type VyresenaPolozka } from './terminalKatalog';
import { formaStolu, slouceneStoly, type FormaStolu } from './terminalPlan';
import { cenaKZapisu } from './cenaSloupce';
import { eetPoPlatbe, eetPoVraceni, eetStavUctu, type EetStavTrzby } from './terminalEet';
import { overMnozstvi, overVolnou, overChod, VOLNA_PRODUCT_ID, druhZmenyMnozstvi, casPlatby, zapornaUctenka, rozhodniOfflinePlatbu } from './terminalPravidla';
import { uidRozdelenehoRadku, uidDiluRadku, uidNovehoUctuZOperace } from './terminalUidy';
import {
  radekHalere, hrubaHalere, rozdelRadekNaDily, radekCelkem, souhrnUctu, spocitejUhradu, vratit, presunPolozky, rozdelPomerne, naHalere, naKoruny,
  normalizujZaokrouhleni, spropitneZPrijate, spocitejPlatby, normalizujMetody, type PlatebniMetoda, type RadekUctu, type ZpusobPlatby, type SouhrnUctu, type ZaokrouhleniHotovosti,
} from './terminalUcet';

const sql = neon(process.env.DATABASE_URL!);

export type Chyba = { ok: false; status: number; error: string; code?: string; akce?: string };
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
  /** Způsoby platby podniku (F7): všech pět v pořadí, `enabled` = nabízí se na tabletu. */
  payMethods: PlatebniMetoda[];
  /** Tisk (kolo štafety 3): šířka papíru účtenek a bonů, nabídka tisku bonu po odeslání a časová zóna podniku. */
  receiptWidth: SirkaTisku;
  bonPrint: boolean;
  timeZone: string;
}

export async function nastaveniTerminalu(teamId: number): Promise<NastaveniTerminalu> {
  const [t] = await sql`
    SELECT name, currency, vat_payer, cash_rounding, pay_iban, pay_account_name, receipt_footer, ico, dic, address,
           eet_enabled, eet_provozovna, eet_pokladna, pos_mode, terminal_pay_methods
    FROM teams WHERE id = ${teamId}` as any[];
  // Sloupce tisku čteme zvlášť: před migrací (`/api/init`) ještě nejsou a Terminál kvůli nim nesmí spadnout.
  let tisk: any = null;
  try { [tisk] = await sql`SELECT receipt_width, terminal_bon_print, timezone FROM teams WHERE id = ${teamId}` as any[]; } catch { tisk = null; }
  return {
    receiptWidth: sirkaTisku(tisk?.receipt_width), bonPrint: tisk?.terminal_bon_print === true, timeZone: String(tisk?.timezone || 'Europe/Prague'),
    teamId, nazev: String(t?.name ?? ''), mena: String(t?.currency || 'CZK'),
    vatPayer: t?.vat_payer === true, cashRounding: normalizujZaokrouhleni(t?.cash_rounding),
    payIban: t?.pay_iban ? String(t.pay_iban) : null, payAccountName: t?.pay_account_name ? String(t.pay_account_name) : null,
    receiptFooter: t?.receipt_footer ? String(t.receipt_footer) : null,
    ico: t?.ico ? String(t.ico) : null, dic: t?.dic ? String(t.dic) : null, adresa: t?.address ? String(t.address) : null,
    eetEnabled: t?.eet_enabled === true, eetProvozovna: t?.eet_provozovna ? String(t.eet_provozovna) : null,
    eetPokladna: t?.eet_pokladna ? String(t.eet_pokladna) : null, posMode: String(t?.pos_mode ?? 'auto'),
    payMethods: normalizujMetody(t?.terminal_pay_methods),
  };
}

/** Pokladna (řada čísel účtenek): v EET to je označení pokladny, jinak „main". */
/** ID pokladny pro EET (jen štítek zprávy; s číselnou řadou účtenek nesouvisí, ta má vlastní registr `registrCisel`). */
export const pokladnaTymu = (n: NastaveniTerminalu): string => (n.eetPokladna || 'main').slice(0, 20);

/**
 * Registr číselné řady účtenek: stabilní vnitřní hodnota nezávislá na `teams.eet_pokladna`.
 * Kdo už čítač má (i pod dřívějším klíčem odvozeným z ID pokladny), pokračuje v něm, ať číslování nenaskočí od jedničky.
 */
export async function registrCisel(teamId: number): Promise<string> {
  try {
    const [r] = await sql`SELECT register FROM terminal_counters WHERE team_id = ${teamId} ORDER BY last_number DESC, register LIMIT 1` as any[];
    return r?.register ? String(r.register) : 'main';
  } catch { return 'main'; }
}

// ---- Tvar účtu pro klienta -----------------------------------------------------------

export interface PolozkaUctu {
  id: number; uid: string; menuItemId: number | null; variantId: number | null; productId: string | null;
  name: string; unitPrice: number; qty: number; modifiers: { id: number; name: string; price: number }[];
  note: string | null; vatRate: number | null; discountPct: number | null;
  status: 'active' | 'void'; voidReason: string | null; source: string; addedAt: string | null; sentAt: string | null;
  lineTotal: number;
  /** Pevná hrubá částka řádku (díl rozdělené položky, F1); `null` = cena × množství. */
  lineAmount: number | null;
  /** Díl rozdělené položky: pořadí (od 1) a počet dílů při posledním rozdělení; jinak `null`. */
  partNo: number | null; partCount: number | null;
  /** Chod (F4): `'1' | '2' | '3' | 'takeaway'`, `null` = bez chodu (platí jako 1.). */
  course: string | null;
  /** Stav na stanici (jen `GET účtu`): bon, na který byla položka odeslána; `done` = stanice odškrtla hotovo. */
  bon: { id: number; stationId: number; stationName: string | null; done: boolean } | null;
}

export interface UcetTvar {
  id: number; uid: string;
  /** Verze účtu: každá změna ji zvedne; `pay` ji může poslat zpět (`version`), ať se nezaplatí jiná částka, než jakou obsluha viděla. */
  version: number; tableId: number | null; tableName: string | null; name: string | null;
  status: 'open' | 'paid' | 'void'; number: number | null; openedAt: string | null; openedBy: number | null; openedByName: string | null;
  paidAt: string | null; note: string | null; customerId: number | null; splitFrom: number | null;
  discountPct: number | null; discountAmount: number | null;
  /** Počet hostů u účtu (F5), obsluha účtu a spojené stoly (hlavní stůl první). */
  guests: number | null; waiterId: number | null; waiterName: string | null; tableIds: number[]; tableNames: string[];
  method: string | null; cashAmount: number | null; qrAmount: number | null; tendered: number | null; tip: number; rounding: number; change: number | null;
  /** Rozpis plateb za účet podle způsobu (bez dýška), např. `{ cash: 100, voucher: 87 }`; u starších účtů dopočtený z hotovosti a QR. */
  payments: Record<string, number> | null;
  receiptToken: string | null;
  items: PolozkaUctu[];
  summary: SouhrnUctu;
  /** Náhled úhrady podle zaokrouhlení hotovosti: kolik dát hotově, když se platí celé hotově. */
  cashDue: number; cashRounding: number;
  /** U zaplaceného účtu konečná částka (po zaokrouhlení). */
  total: number | null;
  /** Evidence tržby v EET 2.0 (jen u `GET účtu` a odpovědí platby / vrácení): `null` = neevidováno (EET vypnuté). */
  eet?: EetStavTrzby | null;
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
    lineAmount: r.line_amount != null ? Number(r.line_amount) : null,
    partNo: r.part_no != null ? Number(r.part_no) : null, partCount: r.part_count != null ? Number(r.part_count) : null,
    course: r.course ? String(r.course) : null, bon: null,
  };
  p.lineTotal = radekCelkem(p);
  return p;
}

export function radekZPolozky(p: PolozkaUctu): RadekUctu {
  return { unitPrice: p.unitPrice, qty: p.qty, modifiers: p.modifiers, discountPct: p.discountPct, status: p.status, vatRate: p.vatRate, lineAmount: p.lineAmount };
}

function souhrnZ(bill: any, polozky: PolozkaUctu[], n: NastaveniTerminalu): SouhrnUctu {
  return souhrnUctu({
    radky: polozky.map(radekZPolozky),
    sleva: { pct: bill.discount_pct != null ? Number(bill.discount_pct) : null, castka: bill.discount_amount != null ? Number(bill.discount_amount) : null },
    // Zaplacený účet drží stav DPH z okamžiku platby (přepnutí plátcovství zpětně nemění účtenky).
    platceDph: bill.status !== 'open' && bill.vat_payer != null ? bill.vat_payer === true : n.vatPayer, vychoziDph: VYCHOZI_DPH,
  });
}

function rozpisPlateb(bill: any): Record<string, number> {
  if (bill.payments && typeof bill.payments === 'object') return Object.fromEntries(Object.entries(bill.payments).map(([k, v]) => [k, Number(v) || 0]).filter(([, v]) => (v as number) !== 0));
  const o: Record<string, number> = {};
  if (cislo(bill.cash_amount) !== 0) o.cash = cislo(bill.cash_amount);
  if (cislo(bill.qr_amount) !== 0) o.qr = cislo(bill.qr_amount);
  return o;
}

export function tvarUctu(bill: any, itemRows: any[], n: NastaveniTerminalu): UcetTvar {
  const polozky = itemRows.map(mapPolozka);
  const souhrn = souhrnZ(bill, polozky, n);
  const hot = spocitejUhradu({ total: souhrn.total, method: 'cash', rezim: n.cashRounding });
  const zaplaceno = bill.status === 'paid';
  const tendered = bill.tendered != null ? Number(bill.tendered) : null;
  const hotovoCelkem = zaplaceno ? cislo(bill.cash_amount) + (bill.method === 'qr' ? 0 : cislo(bill.tip)) : 0;
  return {
    id: Number(bill.id), uid: String(bill.uid), version: Number(bill.version) || 0, tableId: bill.table_id != null ? Number(bill.table_id) : null, tableName: bill.table_name ?? null,
    name: bill.name ?? null, status: bill.status, number: bill.number != null ? Number(bill.number) : null,
    openedAt: iso(bill.opened_at), openedBy: bill.opened_by != null ? Number(bill.opened_by) : null, openedByName: bill.opened_by_name ?? null,
    paidAt: iso(bill.paid_at), note: bill.note ?? null, customerId: bill.customer_id != null ? Number(bill.customer_id) : null,
    splitFrom: bill.split_from != null ? Number(bill.split_from) : null,
    discountPct: bill.discount_pct != null ? Number(bill.discount_pct) : null, discountAmount: bill.discount_amount != null ? Number(bill.discount_amount) : null,
    guests: bill.guests != null ? Number(bill.guests) : null, waiterId: bill.waiter_id != null ? Number(bill.waiter_id) : null, waiterName: bill.waiter_name ?? null,
    tableIds: [...(bill.table_id != null ? [Number(bill.table_id)] : []), ...(Array.isArray(bill.extra_tables) ? bill.extra_tables.map(Number) : [])],
    tableNames: [...(bill.table_name ? [String(bill.table_name)] : []), ...(Array.isArray(bill.extra_table_names) ? bill.extra_table_names.map(String) : [])],
    method: bill.method ?? null, cashAmount: bill.cash_amount != null ? Number(bill.cash_amount) : null,
    payments: zaplaceno ? rozpisPlateb(bill) : null,
    qrAmount: bill.qr_amount != null ? Number(bill.qr_amount) : null, tendered,
    tip: cislo(bill.tip), rounding: cislo(bill.rounding),
    change: zaplaceno && tendered != null ? (hotovoCelkem > 0 ? vratit(tendered, hotovoCelkem).zmena : 0) : null,
    receiptToken: zaplaceno ? (bill.receipt_token ?? null) : null,
    items: polozky, summary: souhrn, cashDue: hot.hotove, cashRounding: hot.zaokrouhleni,
    total: zaplaceno && bill.total != null ? Number(bill.total) : null,
  };
}

// ---- Čtení ----------------------------------------------------------------------------

async function radekUctu(teamId: number, ref: Ref): Promise<any | null> {
  if (ref.id != null && Number.isInteger(Number(ref.id))) {
    const [b] = await sql`
      SELECT b.*, ct.name AS table_name, u.name AS opened_by_name,
        (SELECT name FROM users w WHERE w.id = b.waiter_id) AS waiter_name,
        (SELECT COALESCE(array_agg(bt.table_id ORDER BY bt.table_id), '{}') FROM terminal_bill_tables bt WHERE bt.bill_id = b.id AND bt.team_id = b.team_id) AS extra_tables,
        (SELECT COALESCE(array_agg(c2.name ORDER BY c2.id), '{}') FROM terminal_bill_tables bt JOIN client_tables c2 ON c2.id = bt.table_id AND c2.team_id = bt.team_id WHERE bt.bill_id = b.id AND bt.team_id = b.team_id) AS extra_table_names FROM terminal_bills b
      LEFT JOIN client_tables ct ON ct.id = b.table_id AND ct.team_id = b.team_id
      LEFT JOIN users u ON u.id = b.opened_by
      WHERE b.team_id = ${teamId} AND b.id = ${Number(ref.id)}` as any[];
    return b ?? null;
  }
  if (jeUuid(ref.uid)) {
    const [b] = await sql`
      SELECT b.*, ct.name AS table_name, u.name AS opened_by_name,
        (SELECT name FROM users w WHERE w.id = b.waiter_id) AS waiter_name,
        (SELECT COALESCE(array_agg(bt.table_id ORDER BY bt.table_id), '{}') FROM terminal_bill_tables bt WHERE bt.bill_id = b.id AND bt.team_id = b.team_id) AS extra_tables,
        (SELECT COALESCE(array_agg(c2.name ORDER BY c2.id), '{}') FROM terminal_bill_tables bt JOIN client_tables c2 ON c2.id = bt.table_id AND c2.team_id = bt.team_id WHERE bt.bill_id = b.id AND bt.team_id = b.team_id) AS extra_table_names FROM terminal_bills b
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
  const tvar = tvarUctu(b, await polozkyUctu(teamId, Number(b.id)), n ?? await nastaveniTerminalu(teamId));
  // Zaplacený / vrácený účet nese stav evidence v EET (z fronty); u vráceného je to stav vratky.
  if (tvar.status !== 'open') tvar.eet = await eetStavUctu(teamId, tvar.uid, tvar.status === 'void');
  const odeslane = tvar.items.filter(i => i.sentAt).map(i => i.id);
  if (odeslane.length) {
    // Stav položek na stanicích (F4): poslední bon položky a jestli je odškrtnutý. Chyba čtení bonů účet nikdy nerozbije.
    try {
      const bony = await sql`
        SELECT DISTINCT ON (bi.item_id) bi.item_id, bo.id, bo.station_id, bo.done_at, st.name AS station_name
        FROM terminal_bon_items bi JOIN terminal_bons bo ON bo.id = bi.bon_id AND bo.team_id = bi.team_id
        LEFT JOIN terminal_stations st ON st.id = bo.station_id AND st.team_id = bo.team_id
        WHERE bi.team_id = ${teamId} AND bi.item_id = ANY(${odeslane}::int[]) ORDER BY bi.item_id, bo.id DESC` as any[];
      const poPolozce = new Map(bony.map(x => [Number(x.item_id), x]));
      for (const i of tvar.items) {
        const x = poPolozce.get(i.id);
        if (x) i.bon = { id: Number(x.id), stationId: Number(x.station_id), stationName: x.station_name ?? null, done: x.done_at != null };
      }
    } catch { /* bony ještě nejsou (migrace) */ }
  }
  return tvar;
}

/** Víc účtů najednou (dva dotazy místo dvou na účet): zachová pořadí `ids`, neexistující / cizí účty vynechá. */
export async function nactiUctyHromadne(teamId: number, ids: number[], n?: NastaveniTerminalu): Promise<UcetTvar[]> {
  if (!ids.length) return [];
  const nast = n ?? await nastaveniTerminalu(teamId);
  const [uctyRows, polozkyRows] = await Promise.all([
    sql`
      SELECT b.*, ct.name AS table_name, u.name AS opened_by_name,
        (SELECT name FROM users w WHERE w.id = b.waiter_id) AS waiter_name,
        (SELECT COALESCE(array_agg(bt.table_id ORDER BY bt.table_id), '{}') FROM terminal_bill_tables bt WHERE bt.bill_id = b.id AND bt.team_id = b.team_id) AS extra_tables,
        (SELECT COALESCE(array_agg(c2.name ORDER BY c2.id), '{}') FROM terminal_bill_tables bt JOIN client_tables c2 ON c2.id = bt.table_id AND c2.team_id = bt.team_id WHERE bt.bill_id = b.id AND bt.team_id = b.team_id) AS extra_table_names FROM terminal_bills b
      LEFT JOIN client_tables ct ON ct.id = b.table_id AND ct.team_id = b.team_id
      LEFT JOIN users u ON u.id = b.opened_by
      WHERE b.team_id = ${teamId} AND b.id = ANY(${ids}::int[])` as Promise<any[]>,
    sql`SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ANY(${ids}::int[]) ORDER BY id` as Promise<any[]>,
  ]);
  const poUctu = new Map<number, any[]>();
  for (const r of polozkyRows) (poUctu.get(Number(r.bill_id)) ?? poUctu.set(Number(r.bill_id), []).get(Number(r.bill_id))!).push(r);
  const poId = new Map(uctyRows.map(b => [Number(b.id), b]));
  const out: UcetTvar[] = [];
  for (const id of ids) { const b = poId.get(id); if (b) out.push(tvarUctu(b, poUctu.get(id) ?? [], nast)); }
  return out;
}

export interface StavStolu {
  id: number; name: string; seats: number; mapX: number | null; mapY: number | null; mapW: number | null; mapH: number | null; shape: string | null; rot: number | null;
  /** Místnost a nový tvar stolu (`round`|`square`|`rect`); `shape` zůstává starý (`circle`|`rect`) pro dnešní tablet. */
  roomId: number | null; form: FormaStolu;
  /** Ruční pořadí dlaždice (null = přirozené řazení). */
  tileOrder: number | null;
  bills: number; total: number; since: string | null;
}
export interface StavUctu {
  id: number; uid: string; tableId: number | null; tableName: string | null; name: string | null; openedAt: string | null; openedByName: string | null;
  total: number; items: number; guestItems: number; customerId: number | null;
  guests: number | null; waiterId: number | null; waiterName: string | null; tableIds: number[];
}

/** Stoly se souhrnem otevřených účtů + seznam otevřených účtů (obrazovka Stoly). */
export async function stavTerminalu(teamId: number): Promise<{ tables: StavStolu[]; bills: StavUctu[]; rooms: { id: number; name: string; position: number }[] }> {
  const n = await nastaveniTerminalu(teamId);
  const tables = await sql`
    SELECT id, name, seats, map_x, map_y, map_w, map_h, map_shape, map_rot, room_id, terminal_form, tile_order FROM client_tables
    WHERE team_id = ${teamId} AND active = TRUE ORDER BY position, id` as any[];
  const mistnostiRows = await sql`SELECT id, name, position FROM terminal_rooms WHERE team_id = ${teamId} ORDER BY position, id` as any[];
  const bills = await sql`
    SELECT b.*, ct.name AS table_name, u.name AS opened_by_name,
        (SELECT name FROM users w WHERE w.id = b.waiter_id) AS waiter_name,
        (SELECT COALESCE(array_agg(bt.table_id ORDER BY bt.table_id), '{}') FROM terminal_bill_tables bt WHERE bt.bill_id = b.id AND bt.team_id = b.team_id) AS extra_tables,
        (SELECT COALESCE(array_agg(c2.name ORDER BY c2.id), '{}') FROM terminal_bill_tables bt JOIN client_tables c2 ON c2.id = bt.table_id AND c2.team_id = bt.team_id WHERE bt.bill_id = b.id AND bt.team_id = b.team_id) AS extra_table_names FROM terminal_bills b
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
      guests: b.guests != null ? Number(b.guests) : null, waiterId: b.waiter_id != null ? Number(b.waiter_id) : null, waiterName: b.waiter_name ?? null,
      tableIds: [...(b.table_id != null ? [Number(b.table_id)] : []), ...(Array.isArray(b.extra_tables) ? b.extra_tables.map(Number) : [])],
    };
  });
  const poStolu = new Map<number, StavUctu[]>();
  // Spojené stoly: účet obsazuje hlavní i přidružené stoly.
  for (const u of uctyOut) for (const tid of u.tableIds) (poStolu.get(tid) ?? poStolu.set(tid, []).get(tid)!).push(u);
  return {
    tables: tables.map(t => {
      const u = poStolu.get(Number(t.id)) ?? [];
      return {
        id: Number(t.id), name: String(t.name), seats: Number(t.seats) || 0,
        mapX: t.map_x != null ? Number(t.map_x) : null, mapY: t.map_y != null ? Number(t.map_y) : null,
        mapW: t.map_w != null ? Number(t.map_w) : null, mapH: t.map_h != null ? Number(t.map_h) : null,
        shape: t.map_shape ?? null, rot: t.map_rot != null ? Number(t.map_rot) : null,
        roomId: t.room_id != null ? Number(t.room_id) : null, form: formaStolu(t.terminal_form, t.map_shape, Number(t.seats) || 0),
        tileOrder: t.tile_order != null ? Number(t.tile_order) : null,
        bills: u.length, total: naKoruny(u.reduce((s, x) => s + naHalere(x.total), 0)), since: u.length ? u[0].openedAt : null,
      };
    }),
    bills: uctyOut,
    rooms: mistnostiRows.map(r => ({ id: Number(r.id), name: String(r.name), position: Number(r.position) || 0 })),
  };
}

// ---- Otevření a úpravy účtu -------------------------------------------------------------
//
// Souběh (obsluha na tabletu + kolega na telefonu + objednávka hosta + platba) řeší databáze, ne pořadí volání:
//  • každá změna účtu nebo jeho položek je JEDEN příkaz, který nejdřív zvedne `terminal_bills.version` jen u účtu
//    se stavem 'open' (to účet zamkne do konce transakce) a teprve potom sáhne na položky;
//  • platba (`zaplatUcet`) přepne účet jen s verzí, kterou obsluha viděla → změna mezi čtením a platbou = 409;
//  • kdo prohrál souboj o stav, dostane 409 „Účet už není otevřený" a UI si účet načte znovu.

async function stulPatriPodniku(teamId: number, tableId: number): Promise<boolean> {
  const [t] = await sql`SELECT id FROM client_tables WHERE id = ${tableId} AND team_id = ${teamId} AND active = TRUE` as any[];
  return !!t;
}

const UCET_NEOTEVREN: Chyba = { ok: false, status: 409, error: 'Účet už není otevřený.' };
const POLOZKA_ZMENENA: Chyba = { ok: false, status: 409, error: 'Položka se mezitím změnila. Načti účet znovu.', code: 'item_changed' };

/**
 * Otevře účet (idempotentně podle uid, jedinečného v rámci podniku). Opakované volání se stejným uid vrátí ten samý účet.
 * `interni.splitFrom` nastavuje jen server (rozdělení účtu); z těla požadavku se nikdy nebere.
 */
export async function otevriUcet(teamId: number, userId: number | null, v: { uid?: unknown; tableId?: unknown; name?: unknown; guests?: unknown; waiterId?: unknown }, interni: { splitFrom?: number | null } = {}): Promise<{ ok: true; bill: UcetTvar; existed: boolean } | Chyba> {
  const uid = jeUuid(v.uid) ? v.uid : null;
  if (!uid) return { ok: false, status: 400, error: 'Chybí identifikátor účtu (uid).' };
  const tableId = v.tableId == null || v.tableId === '' ? null : Number(v.tableId);
  if (tableId != null && (!Number.isInteger(tableId) || !(await stulPatriPodniku(teamId, tableId)))) return { ok: false, status: 404, error: 'Stůl nenalezen.' };
  const jmeno = text(v.name, 60) || null;
  const hoste = v.guests == null || v.guests === '' ? null : Number(v.guests);
  if (hoste != null && (!Number.isInteger(hoste) || hoste < 0 || hoste > 99)) return { ok: false, status: 400, error: 'Počet hostů musí být 0 až 99.' };
  const obsluha = v.waiterId == null || v.waiterId === '' ? null : Number(v.waiterId);
  if (obsluha != null) {
    const [m] = Number.isInteger(obsluha) ? await sql`SELECT user_id FROM team_members WHERE team_id = ${teamId} AND user_id = ${obsluha}` as any[] : [];
    if (!m) return { ok: false, status: 404, error: 'Obsluha nenalezena.' };
  }
  const [nove] = await sql`
    INSERT INTO terminal_bills (team_id, uid, table_id, name, status, opened_by, split_from, guests, waiter_id)
    VALUES (${teamId}, ${uid}::uuid, ${tableId}, ${jmeno}, 'open', ${userId || null}, ${interni.splitFrom ?? null}, ${hoste}, ${obsluha})
    ON CONFLICT (team_id, uid) DO NOTHING RETURNING id` as any[];
  // uid je jedinečné per podnik: existující řádek je vždy náš (dotaz je omezený na team_id).
  const bill = await nactiUcet(teamId, nove ? { id: Number(nove.id) } : { uid });
  if (!bill) return { ok: false, status: 409, error: 'Identifikátor účtu už patří jinému účtu.' };
  return { ok: true, bill, existed: !nove };
}

async function otevrenyUcet(teamId: number, ref: Ref): Promise<{ ok: true; bill: any } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (b.status !== 'open') return UCET_NEOTEVREN;
  return { ok: true, bill: b };
}

export interface PridaniVstup {
  /** Chod řádku (F4): 1, 2, 3, `takeaway`. */
  course?: unknown;
  uid?: unknown; menuItemId?: unknown; variantId?: unknown; modifierIds?: unknown; qty?: unknown; note?: unknown;
  source?: 'terminal' | 'guest';
  /** Volná položka (S6): název a cena zadané obsluhou; product_id `x:volna`. */
  custom?: unknown; saveToMenu?: unknown; sectionId?: unknown;
  /** Smí jednající osoba zakládat položky v menu (menu.upravit)? Určuje route, ne klient. */
  smiDoMenu?: boolean;
}


/** Kategorie pro novou položku: zvolená (z menu Terminálu), jinak první kategorie menu Terminálu. */
async function sekceProVolnou(teamId: number, sectionId: unknown): Promise<number | null> {
  const board = await menuProTerminal(teamId);
  if (!board) return null;
  const sid = Number(sectionId);
  if (Number.isInteger(sid) && sid > 0) {
    const [s] = await sql`SELECT id FROM menu_sections WHERE id = ${sid} AND board_id = ${board.id}` as any[];
    if (s) return Number(s.id);
  }
  const [prvni] = await sql`SELECT id FROM menu_sections WHERE board_id = ${board.id} ORDER BY position, id LIMIT 1` as any[];
  return prvni ? Number(prvni.id) : null;
}

/** Přidá položku na účet. Cena, název a DPH jdou z databáze; množství (celé 1–99) je jediné, co řídí klient. */
export async function pridejPolozku(teamId: number, userId: number | null, ref: Ref, v: PridaniVstup): Promise<{ ok: true; bill: UcetTvar; duplicate: boolean } | Chyba> {
  const u = await otevrenyUcet(teamId, ref);
  if (!u.ok) return u;
  const billId = Number(u.bill.id);
  const uid = jeUuid(v.uid) ? v.uid : null;
  if (!uid) return { ok: false, status: 400, error: 'Chybí identifikátor položky (uid).' };
  const hotovoDuplicita = async (): Promise<{ ok: true; bill: UcetTvar; duplicate: boolean } | Chyba | null> => {
    const [uz] = await sql`SELECT bill_id FROM terminal_bill_items WHERE uid = ${uid}::uuid AND team_id = ${teamId}` as any[];
    if (!uz) return null;
    if (Number(uz.bill_id) !== billId) return { ok: false, status: 409, error: 'Identifikátor položky už patří jinému účtu.' };
    return { ok: true, bill: (await nactiUcet(teamId, { id: billId }))!, duplicate: true };
  };
  const dup = await hotovoDuplicita();
  if (dup) return dup;
  const q = overMnozstvi(v.qty == null || v.qty === '' ? 1 : v.qty);
  if (!q.ok) return { ok: false, status: 400, error: q.error };
  const qty = q.qty;
  let p: VyresenaPolozka;
  if (v.custom != null && v.source !== 'guest') {
    const vo = overVolnou(v.custom);
    if (!vo.ok) return { ok: false, status: 400, error: vo.error };
    p = { menuItemId: null as any, variantId: null, productId: VOLNA_PRODUCT_ID, name: vo.name, unitPrice: vo.price, vatRate: null, modifiers: [] };
    if (v.saveToMenu === true) {
      if (!v.smiDoMenu) return { ok: false, status: 403, error: 'Na úpravu menu nemáš oprávnění.' };
      const sekceId = await sekceProVolnou(teamId, (v.custom as any)?.sectionId ?? v.sectionId);
      if (!sekceId) return { ok: false, status: 400, error: 'Pro novou položku není v menu žádná kategorie.' };
      const zapis = (await cenaKZapisu('menu_items.price', Math.round(vo.price))) ?? 0;
      const [nova] = await sql`
        INSERT INTO menu_items (section_id, name, price, on_terminal, on_menu, position)
        VALUES (${sekceId}, ${vo.name}, ${zapis}, TRUE, FALSE, COALESCE((SELECT MAX(position) + 1 FROM menu_items WHERE section_id = ${sekceId}), 0))
        RETURNING id` as any[];
      p = { ...p, menuItemId: Number(nova.id), productId: `m:${Number(nova.id)}` };
      await audit(teamId, userId, 'menu.polozka_pridana', 'menu_item', Number(nova.id), `${vo.name} (z Terminálu)`);
      zrcadliPoZmeneMenu(teamId).catch(() => {});
    }
  } else {
    const menuItemId = Number(v.menuItemId);
    if (!Number.isInteger(menuItemId) || menuItemId <= 0) return { ok: false, status: 400, error: 'Chybí položka z menu.' };
    const variantId = v.variantId == null || v.variantId === '' ? null : Number(v.variantId);
    const r = await vyresPolozku(teamId, menuItemId, variantId, Array.isArray(v.modifierIds) ? v.modifierIds.map(Number) : [], { host: v.source === 'guest' });
    if (!r.ok) return r;
    p = r.polozka;
  }
  const zdroj = v.source === 'guest' ? 'guest' : 'terminal';
  const chod = overChod(v.course);
  if (!chod.ok) return { ok: false, status: 400, error: chod.error };
  const course = chod.chod;
  // Jeden příkaz: verze účtu se zvedne jen u OTEVŘENÉHO účtu (zámek) a jen potom se vloží položka. Účet zaplacený
  // mezitím položku nepřijme (0 řádků), nic nezůstane viset na zaplaceném účtu.
  const vlozeno = await sql`
    WITH b AS (UPDATE terminal_bills SET version = version + 1 WHERE id = ${billId} AND team_id = ${teamId} AND status = 'open' RETURNING id)
    INSERT INTO terminal_bill_items (team_id, bill_id, uid, menu_item_id, variant_id, product_id, name, unit_price, qty, modifiers, note, vat_rate, added_by, source, course)
    SELECT ${teamId}::int, b.id, ${uid}::uuid, ${p.menuItemId}::int, ${p.variantId}::int, ${p.productId}::text, ${p.name}::text, ${p.unitPrice}::numeric, ${qty}::numeric,
           ${JSON.stringify(p.modifiers)}::jsonb, ${text(v.note, 200) || null}::text, ${p.vatRate}::numeric, ${userId}::int, ${zdroj}::text, ${course}::text
    FROM b
    ON CONFLICT (team_id, uid) DO NOTHING RETURNING id` as any[];
  if (!vlozeno.length) {
    // Buď souběžné opakování stejného uid, nebo účet mezitím přestal být otevřený.
    const d = await hotovoDuplicita();
    if (d) return d;
    return UCET_NEOTEVREN;
  }
  return { ok: true, bill: (await nactiUcet(teamId, { id: billId }))!, duplicate: false };
}

export interface UpravaPolozky { qty?: unknown; note?: unknown; discountPct?: unknown; void?: unknown; reason?: unknown; course?: unknown }
export interface Prava { storno?: boolean; sleva?: boolean; presun?: boolean }

/**
 * Změní množství, poznámku, slevu nebo stornuje položku otevřeného účtu.
 * Množství: celé 1–99; zvýšení je prodej, SNÍŽENÍ je (částečné) storno — chce `terminal.storno`, důvod a zápis do auditu,
 * rozdíl zůstane na účtu jako stornovaný řádek. Všechna oprávnění a vstupy se ověří dřív, než se cokoli zapíše.
 */
export async function upravPolozku(teamId: number, userId: number | null, ref: Ref, polozka: Ref, v: UpravaPolozky, prava: Prava): Promise<{ ok: true; bill: UcetTvar } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (b.status === 'paid') return { ok: false, status: 409, error: 'Zaplacený účet nejde upravit, použij vrácení.' };
  if (b.status !== 'open') return UCET_NEOTEVREN;
  const [r] = (jeUuid(polozka.uid)
    ? await sql`SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${Number(b.id)} AND uid = ${polozka.uid}::uuid`
    : await sql`SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${Number(b.id)} AND id = ${Number(polozka.id) || 0}`) as any[];
  if (!r) return { ok: false, status: 404, error: 'Položka nenalezena.' };
  const billId = Number(b.id), itemId = Number(r.id);
  const hotovo = async () => ({ ok: true as const, bill: (await nactiUcet(teamId, { id: billId }))! });
  // Po neúspěšném příkazu: účet už není otevřený, nebo je to opakování už provedené změny, nebo se položka mezitím změnila.
  const prohra = async (opakovaniUz: (cur: any) => boolean): Promise<{ ok: true; bill: UcetTvar } | Chyba> => {
    const cur = await radekUctu(teamId, { id: billId });
    if (!cur || cur.status !== 'open') return UCET_NEOTEVREN;
    const [pol] = await sql`SELECT * FROM terminal_bill_items WHERE id = ${itemId} AND team_id = ${teamId}` as any[];
    if (pol && opakovaniUz(pol)) return hotovo();
    return POLOZKA_ZMENENA;
  };

  if (v.void === true) {
    // Odebrání nezaplacené položky smí každý, kdo prodává (terminal.prodavat); důvod je volitelný, audit je vždy se jménem.
    // Oprávnění ke stornu (terminal.storno) chce až vrácení zaplaceného účtu.
    const reason = text(v.reason, 120) || 'Odebráno obsluhou';
    if (r.status === 'void') return hotovo();
    const rows = await sql`
      WITH b AS (UPDATE terminal_bills SET version = version + 1 WHERE id = ${billId} AND team_id = ${teamId} AND status = 'open' RETURNING id)
      UPDATE terminal_bill_items SET status = 'void', void_reason = ${reason}, void_by = ${userId}::int, void_at = NOW()
      WHERE id = ${itemId} AND team_id = ${teamId} AND bill_id = ${billId} AND status = 'active' AND EXISTS (SELECT 1 FROM b)
      RETURNING id` as any[];
    if (!rows.length) return prohra(pol => pol.status === 'void');
    await audit(teamId, userId, 'terminal.storno', 'terminal_bill', billId, `${String(r.name)} ×${Number(r.qty)}: ${reason}`);
    if (r.sent_at) await sql`UPDATE terminal_bon_items SET voided = TRUE WHERE team_id = ${teamId} AND item_id = ${itemId}`.catch(() => undefined);
    return hotovo();
  }
  if (v.void === false) {
    // „Vrátit zpět“ po odebrání (kolo 4): storno odchází na server hned (dřív až po 6 s — kdo mezitím zavřel
    // prohlížeč, tomu položka na účtu zůstala), takže omyl se vrací tady. Jde jen ČERSTVÉ odebrání obsluhou
    // (do 2 minut) na otevřeném účtu: staré storno se neoživuje, to je nová položka.
    if (r.status !== 'void') return hotovo();
    const rows = await sql`
      WITH b AS (UPDATE terminal_bills SET version = version + 1 WHERE id = ${billId} AND team_id = ${teamId} AND status = 'open' RETURNING id)
      UPDATE terminal_bill_items SET status = 'active', void_reason = NULL, void_by = NULL, void_at = NULL
      WHERE id = ${itemId} AND team_id = ${teamId} AND bill_id = ${billId} AND status = 'void'
        AND void_at > NOW() - INTERVAL '2 minutes' AND EXISTS (SELECT 1 FROM b)
      RETURNING id` as any[];
    if (!rows.length) {
      const cur = await radekUctu(teamId, { id: billId });
      if (!cur || cur.status !== 'open') return UCET_NEOTEVREN;
      const [pol] = await sql`SELECT status FROM terminal_bill_items WHERE id = ${itemId} AND team_id = ${teamId}` as any[];
      if (pol?.status === 'active') return hotovo();
      return { ok: false, status: 409, error: 'Odebrání už nejde vrátit. Přidej položku znovu.' };
    }
    await audit(teamId, userId, 'terminal.storno_zpet', 'terminal_bill', billId, `${String(r.name)} ×${Number(r.qty)}`);
    if (r.sent_at) await sql`UPDATE terminal_bon_items SET voided = FALSE WHERE team_id = ${teamId} AND item_id = ${itemId}`.catch(() => undefined);
    return hotovo();
  }
  if (r.status === 'void') return { ok: false, status: 409, error: 'Položka je stornovaná.' };

  // 1) ověř všechno a spočítej, co se zapíše (nic se zatím nezapisuje)
  const staraQty = Number(r.qty);
  let novaQty = staraQty;
  if (v.qty !== undefined) {
    const q = overMnozstvi(v.qty);
    if (!q.ok) return { ok: false, status: 400, error: q.error };
    novaQty = q.qty;
  }
  const druh = druhZmenyMnozstvi(staraQty, novaQty);
  if (druh !== 'beze-zmeny' && r.line_amount != null) return { ok: false, status: 400, error: 'Díl rozdělené položky nejde měnit po kusech. Odeber ho, nebo ho rozděl dál.' };
  let reasonSnizeni = '';
  if (druh === 'snizeni') {
    // Snížení množství nezaplacené položky je totéž co odebrání: stačí prodávat, důvod je volitelný.
    reasonSnizeni = text(v.reason, 120) || 'Odebráno obsluhou';
  }
  const nastavNote = v.note !== undefined;
  const note = nastavNote ? (text(v.note, 200) || null) : null;
  let nastavChod = false; let chod: string | null = null;
  if (v.course !== undefined) {
    const c = overChod(v.course);
    if (!c.ok) return { ok: false, status: 400, error: c.error };
    if (r.sent_at) return { ok: false, status: 409, error: 'Položka už byla odeslána na stanici, chod nejde změnit.' };
    nastavChod = true; chod = c.chod;
  }
  let nastavSlevu = false; let sleva: number | null = null;
  if (v.discountPct !== undefined) {
    if (!prava.sleva) return { ok: false, status: 403, error: 'Na slevu nemáš oprávnění.', code: 'needs_approval', akce: 'sleva' };
    sleva = v.discountPct === null || v.discountPct === '' ? null : Number(v.discountPct);
    if (sleva != null && (!Number.isFinite(sleva) || sleva < 0 || sleva > 100)) return { ok: false, status: 400, error: 'Sleva musí být 0 až 100 %.' };
    nastavSlevu = true;
  }
  if (druh === 'beze-zmeny' && !nastavNote && !nastavSlevu && !nastavChod) return hotovo();
  const nastavQty = druh !== 'beze-zmeny';

  // 2) jeden příkaz (zámek účtu + změna řádku); snížení množství k tomu přidá stornovaný řádek s rozdílem
  let rows: any[];
  if (druh === 'snizeni') {
    const rozdil = Math.round((staraQty - novaQty) * 1000) / 1000;
    rows = await sql`
      WITH b AS (UPDATE terminal_bills SET version = version + 1 WHERE id = ${billId} AND team_id = ${teamId} AND status = 'open' RETURNING id),
      u AS (
        UPDATE terminal_bill_items SET qty = ${novaQty}::numeric,
          note = CASE WHEN ${nastavNote}::boolean THEN ${note}::text ELSE note END,
          course = CASE WHEN ${nastavChod}::boolean THEN ${chod}::text ELSE course END,
          discount_pct = CASE WHEN ${nastavSlevu}::boolean THEN ${sleva}::numeric ELSE discount_pct END
        WHERE id = ${itemId} AND team_id = ${teamId} AND bill_id = ${billId} AND status = 'active' AND qty = ${staraQty}::numeric AND EXISTS (SELECT 1 FROM b)
        RETURNING team_id, bill_id, menu_item_id, variant_id, product_id, name, unit_price, modifiers, note, vat_rate, discount_pct, added_by, added_at, source)
      INSERT INTO terminal_bill_items (team_id, bill_id, uid, menu_item_id, variant_id, product_id, name, unit_price, qty, modifiers, note, vat_rate, discount_pct,
                                       status, void_reason, void_by, void_at, added_by, added_at, source)
      SELECT team_id, bill_id, ${randomUUID()}::uuid, menu_item_id, variant_id, product_id, name, unit_price, ${rozdil}::numeric, modifiers, note, vat_rate, discount_pct,
             'void', ${reasonSnizeni}::text, ${userId}::int, NOW(), added_by, added_at, source
      FROM u
      RETURNING id` as any[];
  } else {
    rows = await sql`
      WITH b AS (UPDATE terminal_bills SET version = version + 1 WHERE id = ${billId} AND team_id = ${teamId} AND status = 'open' RETURNING id)
      UPDATE terminal_bill_items SET
        qty = CASE WHEN ${nastavQty}::boolean THEN ${novaQty}::numeric ELSE qty END,
        note = CASE WHEN ${nastavNote}::boolean THEN ${note}::text ELSE note END,
        course = CASE WHEN ${nastavChod}::boolean THEN ${chod}::text ELSE course END,
        discount_pct = CASE WHEN ${nastavSlevu}::boolean THEN ${sleva}::numeric ELSE discount_pct END
      WHERE id = ${itemId} AND team_id = ${teamId} AND bill_id = ${billId} AND status = 'active' AND qty = ${staraQty}::numeric AND EXISTS (SELECT 1 FROM b)
      RETURNING id` as any[];
  }
  if (!rows.length) return prohra(pol => pol.status === 'active' && Math.abs(Number(pol.qty) - novaQty) < 1e-9 && (!nastavNote || (pol.note ?? null) === note));
  if (druh === 'snizeni') await audit(teamId, userId, 'terminal.storno', 'terminal_bill', billId, `${String(r.name)} ${staraQty}→${novaQty} ks: ${reasonSnizeni}`);
  if (nastavSlevu) await audit(teamId, userId, 'terminal.sleva', 'terminal_bill', billId, `${String(r.name)}: ${sleva ?? 0} %`);
  return hotovo();
}

export interface UpravaUctu {
  name?: unknown; tableId?: unknown; note?: unknown; customerId?: unknown;
  discountPct?: unknown; discountAmount?: unknown; void?: unknown; reason?: unknown;
  /** F5: počet hostů, obsluha účtu (id člena podniku) a spojené stoly (`tableIds`: hlavní stůl první). */
  guests?: unknown; waiterId?: unknown; tableIds?: unknown;
}

/**
 * Název, stůl, poznámka, host (věrnost), sleva na účet, storno celého otevřeného účtu.
 * Nejdřív se ověří všechno (vstupy i oprávnění), potom se zapíše JEDNÍM příkazem — žádná poloviční změna s odpovědí 403.
 */
export async function upravUcet(teamId: number, userId: number | null, ref: Ref, v: UpravaUctu, prava: Prava): Promise<{ ok: true; bill: UcetTvar } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (b.status !== 'open') return UCET_NEOTEVREN;
  const id = Number(b.id);
  if (v.void === true) {
    if (!prava.storno) return { ok: false, status: 403, error: 'Na storno nemáš oprávnění.', code: 'needs_approval', akce: 'storno' };
    const reason = text(v.reason, 120);
    if (!reason) return { ok: false, status: 400, error: 'Napiš důvod storna.' };
    const res = await sql.transaction([
      sql`UPDATE terminal_bills SET status = 'void', void_reason = ${reason}, version = version + 1 WHERE id = ${id} AND team_id = ${teamId} AND status = 'open' RETURNING id`,
      sql`UPDATE terminal_bill_items SET status = 'void', void_reason = ${reason}, void_by = ${userId}::int, void_at = NOW()
          WHERE bill_id = ${id} AND team_id = ${teamId} AND status = 'active'
            AND EXISTS (SELECT 1 FROM terminal_bills WHERE id = ${id} AND team_id = ${teamId} AND status = 'void' AND void_reason = ${reason})`,
    ]);
    if (!Array.isArray(res?.[0]) || !(res[0] as any[]).length) {
      const cur = await radekUctu(teamId, { id });
      if (cur?.status === 'void' && cur.void_reason === reason) return { ok: true, bill: (await nactiUcet(teamId, { id }))! };
      return UCET_NEOTEVREN;
    }
    await audit(teamId, userId, 'terminal.storno_uctu', 'terminal_bill', id, reason);
    await sql`UPDATE terminal_bon_items SET voided = TRUE WHERE team_id = ${teamId} AND item_id IN (SELECT id FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${id})`.catch(() => undefined);
    return { ok: true, bill: (await nactiUcet(teamId, { id }))! };
  }
  const nastavName = v.name !== undefined; const name = nastavName ? (text(v.name, 60) || null) : null;
  const nastavNote = v.note !== undefined; const note = nastavNote ? (text(v.note, 300) || null) : null;
  let nastavStul = false; let stul: number | null = null;
  if (v.tableId !== undefined) {
    stul = v.tableId === null || v.tableId === '' ? null : Number(v.tableId);
    if (stul != null && (!Number.isInteger(stul) || !(await stulPatriPodniku(teamId, stul)))) return { ok: false, status: 404, error: 'Stůl nenalezen.' };
    nastavStul = true;
  }
  let nastavHosty = false; let hoste: number | null = null;
  if (v.guests !== undefined) {
    hoste = v.guests === null || v.guests === '' ? null : Number(v.guests);
    if (hoste != null && (!Number.isInteger(hoste) || hoste < 0 || hoste > 99)) return { ok: false, status: 400, error: 'Počet hostů musí být 0 až 99.' };
    nastavHosty = true;
  }
  let nastavObsluhu = false; let obsluha: number | null = null;
  if (v.waiterId !== undefined) {
    obsluha = v.waiterId === null || v.waiterId === '' ? null : Number(v.waiterId);
    if (obsluha != null) {
      const [m] = Number.isInteger(obsluha) ? await sql`SELECT user_id FROM team_members WHERE team_id = ${teamId} AND user_id = ${obsluha}` as any[] : [];
      if (!m) return { ok: false, status: 404, error: 'Obsluha nenalezena.' };
    }
    nastavObsluhu = true;
  }
  let nastavStoly = false; let stoly: number[] = [];
  if (v.tableIds !== undefined) {
    const ids = slouceneStoly(v.tableIds);
    if (!ids) return { ok: false, status: 400, error: 'Stoly musí být seznam.' };
    for (const tid of ids) if (!(await stulPatriPodniku(teamId, tid))) return { ok: false, status: 404, error: 'Stůl nenalezen.' };
    if (ids.length) {
      // Spojit jde jen volné stoly (nebo stoly tohoto účtu): na jiném otevřeném účtu stůl obsadit nejde.
      const [obsazeny] = await sql`
        SELECT b.id FROM terminal_bills b WHERE b.team_id = ${teamId} AND b.status = 'open' AND b.id <> ${id}
          AND (b.table_id = ANY(${ids}::int[]) OR EXISTS (SELECT 1 FROM terminal_bill_tables bt WHERE bt.bill_id = b.id AND bt.team_id = b.team_id AND bt.table_id = ANY(${ids}::int[]))) LIMIT 1` as any[];
      if (obsazeny) return { ok: false, status: 409, error: 'Některý ze stolů už má jiný otevřený účet.' };
    }
    stoly = ids; nastavStoly = true;
  }
  let nastavHosta = false; let host: number | null = null;
  if (v.customerId !== undefined) {
    host = v.customerId === null || v.customerId === '' ? null : Number(v.customerId);
    if (host != null) {
      const [m] = Number.isInteger(host) ? await sql`SELECT customer_id FROM client_memberships WHERE team_id = ${teamId} AND customer_id = ${host}` as any[] : [];
      if (!m) return { ok: false, status: 404, error: 'Host nenalezen.' };
    }
    nastavHosta = true;
  }
  let nastavPct = false, nastavAmt = false; let pct: number | null = null, amt: number | null = null;
  if (v.discountPct !== undefined || v.discountAmount !== undefined) {
    if (!prava.sleva) return { ok: false, status: 403, error: 'Na slevu nemáš oprávnění.', code: 'needs_approval', akce: 'sleva' };
    if (v.discountPct !== undefined) { pct = v.discountPct === null || v.discountPct === '' ? null : Number(v.discountPct); nastavPct = true; }
    if (v.discountAmount !== undefined) { amt = v.discountAmount === null || v.discountAmount === '' ? null : Number(v.discountAmount); nastavAmt = true; }
    if ((pct != null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) || (amt != null && (!Number.isFinite(amt) || amt < 0 || amt > 10_000_000))) {
      return { ok: false, status: 400, error: 'Sleva je neplatná.' };
    }
  }
  if (!nastavName && !nastavNote && !nastavStul && !nastavHosta && !nastavPct && !nastavAmt && !nastavHosty && !nastavObsluhu && !nastavStoly) return { ok: true, bill: (await nactiUcet(teamId, { id }))! };
  const rows = await sql`
    UPDATE terminal_bills SET
      name = CASE WHEN ${nastavName}::boolean THEN ${name}::text ELSE name END,
      note = CASE WHEN ${nastavNote}::boolean THEN ${note}::text ELSE note END,
      table_id = CASE WHEN ${nastavStoly}::boolean THEN ${stoly[0] ?? null}::int WHEN ${nastavStul}::boolean THEN ${stul}::int ELSE table_id END,
      customer_id = CASE WHEN ${nastavHosta}::boolean THEN ${host}::int ELSE customer_id END,
      guests = CASE WHEN ${nastavHosty}::boolean THEN ${hoste}::int ELSE guests END,
      waiter_id = CASE WHEN ${nastavObsluhu}::boolean THEN ${obsluha}::int ELSE waiter_id END,
      discount_pct = CASE WHEN ${nastavPct}::boolean THEN ${pct}::numeric ELSE discount_pct END,
      discount_amount = CASE WHEN ${nastavAmt}::boolean THEN ${amt}::numeric ELSE discount_amount END,
      version = version + 1
    WHERE id = ${id} AND team_id = ${teamId} AND status = 'open' RETURNING id` as any[];
  if (!rows.length) return UCET_NEOTEVREN;
  if (nastavStoly || nastavStul) {
    // Přidružené stoly: spojení se nastavuje celé (`tableIds`); přesun na jiný hlavní stůl spojení ruší.
    await sql`DELETE FROM terminal_bill_tables WHERE bill_id = ${id} AND team_id = ${teamId}`;
    for (const tid of stoly.slice(1)) await sql`INSERT INTO terminal_bill_tables (team_id, bill_id, table_id) VALUES (${teamId}, ${id}, ${tid}) ON CONFLICT DO NOTHING`;
    if (nastavStoly) await audit(teamId, userId, 'terminal.spojeni_stolu', 'terminal_bill', id, `${stoly.length} stolů`);
  }
  if (nastavPct || nastavAmt) await audit(teamId, userId, 'terminal.sleva', 'terminal_bill', id, `účet: ${pct ?? 0} % / ${amt ?? 0}`);
  return { ok: true, bill: (await nactiUcet(teamId, { id }))! };
}

// ---- Přesun a rozdělení ---------------------------------------------------------------------

export interface PresunVstup {
  /** Položky k přesunu (celé, nebo část množství). */
  items?: unknown;
  /** Totéž v tvaru kontraktu: `lines: [{ itemUid, qty }]` (část řádku = rozdělení řádku), nebo `itemUids: [uid]` (celé řádky). */
  lines?: unknown; itemUids?: unknown;
  /** Cíl: existující účet, stůl (otevře se nový účet, nebo se použije první otevřený), nebo nový účet podle uid. */
  toBillId?: unknown; toBillUid?: unknown; toTableId?: unknown; newBillUid?: unknown; name?: unknown;
  /** Uid operace: s ním je přesun/rozdělení idempotentní (opakování po výpadku nic nepřesune podruhé). Bez něj se vezme `newBillUid`. */
  uid?: unknown;
}

/**
 * Přesune položky na jiný účet (move), nebo je odloží do nového účtu u téhož stolu (split).
 *
 * Idempotence: operace nese uid (`uid`, jinak `newBillUid`) a zapíše se do `terminal_ops` ve stejné transakci jako samotný
 * přesun. Opakování vrátí stav po prvním provedení (`duplicate: true`); řádek vzniklý rozdělením má uid odvozené z operace
 * a zdrojového řádku. Celé je jedna transakce: oba účty se zamknou (verze), přesun se provede jen když jsou OBA stále
 * otevřené a vybrané řádky mají očekávané množství; jinak se nezapíše nic (409).
 */
export async function presunNaUcet(teamId: number, userId: number, ref: Ref, v: PresunVstup, rezim: 'move' | 'split'): Promise<{ ok: true; from: UcetTvar; to: UcetTvar; duplicate: boolean } | Chyba> {
  const zdrojRow = await radekUctu(teamId, ref);
  if (!zdrojRow) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  const zdrojId = Number(zdrojRow.id);
  const opUid: string | null = jeUuid(v.uid) ? v.uid : jeUuid(v.newBillUid) ? v.newBillUid : null;

  // Opakování už provedené operace: vrať stav po ní.
  if (opUid) {
    const [op] = await sql`SELECT from_bill_id, to_bill_id FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${opUid}::uuid` as any[];
    if (op) {
      if (Number(op.from_bill_id) !== zdrojId) return { ok: false, status: 409, error: 'Identifikátor operace už patří jinému přesunu.' };
      const n = await nastaveniTerminalu(teamId);
      const from = await nactiUcet(teamId, { id: zdrojId }, n), to = await nactiUcet(teamId, { id: Number(op.to_bill_id) }, n);
      if (from && to) return { ok: true, from, to, duplicate: true };
    }
  }
  if (zdrojRow.status !== 'open') return UCET_NEOTEVREN;
  const zdroj = zdrojRow;

  // Položky se dají vybrat podle id, nebo podle uid (offline vytvořené položky id ještě neznají).
  const vstup: any[] = Array.isArray(v.items) ? v.items
    : Array.isArray(v.lines) ? (v.lines as any[]).map(x => ({ id: x?.itemId ?? x?.id, uid: x?.itemUid ?? x?.uid, qty: x?.qty }))
    : Array.isArray(v.itemUids) ? (v.itemUids as any[]).map(uid => ({ uid })) : [];
  const uidy = vstup.map(x => x?.uid).filter(jeUuid);
  const poUid = new Map<string, number>();
  if (uidy.length) {
    for (const r of await sql`SELECT id, uid FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${zdrojId} AND uid = ANY(${uidy}::uuid[])` as any[]) poUid.set(String(r.uid), Number(r.id));
  }
  const vyber = vstup.map(x => ({ id: x?.id != null ? Number(x.id) : (jeUuid(x?.uid) ? (poUid.get(x.uid) ?? NaN) : NaN), qty: x?.qty == null ? null : Number(x.qty) }));
  if (!vyber.length || vyber.some(x => !Number.isInteger(x.id))) return { ok: false, status: 400, error: 'Vyber položky k přesunu.' };
  {
    // Díl rozdělené položky (pevná částka) se přesouvá celý; po kusech nejde.
    const pevne = await sql`SELECT id, qty FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${zdrojId} AND line_amount IS NOT NULL AND id = ANY(${vyber.map(x => x.id)}::int[])` as any[];
    for (const f of pevne) {
      const x = vyber.find(y => y.id === Number(f.id));
      if (x && x.qty != null && Math.abs(x.qty - Number(f.qty)) > 1e-9) return { ok: false, status: 400, error: 'Díl rozdělené položky jde přesunout jen celý.' };
    }
  }

  const op = opUid ?? randomUUID();
  // Cílový účet
  let cil: any = null;
  let cilVznikl = false;
  if (v.toBillId != null || jeUuid(v.toBillUid)) {
    cil = await radekUctu(teamId, v.toBillId != null ? { id: Number(v.toBillId) } : { uid: String(v.toBillUid) });
    if (!cil) return { ok: false, status: 404, error: 'Cílový účet nenalezen.' };
    if (cil.status !== 'open') return { ok: false, status: 409, error: 'Cílový účet už není otevřený.' };
    if (Number(cil.id) === zdrojId) return { ok: false, status: 400, error: 'Cílový účet je stejný jako zdrojový.' };
  } else {
    const tableId = v.toTableId != null && v.toTableId !== '' ? Number(v.toTableId) : rezim === 'split' ? (zdroj.table_id != null ? Number(zdroj.table_id) : null) : null;
    if (tableId != null && !(await stulPatriPodniku(teamId, tableId))) return { ok: false, status: 404, error: 'Stůl nenalezen.' };
    // Přesun na stůl s otevřeným účtem jde na ten účet; rozdělení vždy zakládá nový.
    if (rezim === 'move' && tableId != null && !jeUuid(v.newBillUid)) {
      const [o] = await sql`
        SELECT id FROM terminal_bills WHERE team_id = ${teamId} AND table_id = ${tableId} AND status = 'open' AND id <> ${zdrojId} ORDER BY id LIMIT 1` as any[];
      if (o) cil = await radekUctu(teamId, { id: Number(o.id) });
    }
    if (!cil) {
      // Uid nového účtu je odvozené z operace: opakování s tímtéž uid otevře tentýž účet (ne druhý).
      const uid = jeUuid(v.newBillUid) ? v.newBillUid : uidNovehoUctuZOperace(teamId, op);
      const o = await otevriUcet(teamId, userId, { uid, tableId, name: v.name }, { splitFrom: rezim === 'split' ? zdrojId : null });
      if (!o.ok) return o;
      cilVznikl = !o.existed;
      cil = await radekUctu(teamId, { id: o.bill.id });
      if (cil.status !== 'open') return { ok: false, status: 409, error: 'Cílový účet už není otevřený.' };
      if (Number(cil.id) === zdrojId) return { ok: false, status: 400, error: 'Cílový účet je stejný jako zdrojový.' };
    }
  }
  const cilId = Number(cil.id);

  const radky = (await polozkyUctu(teamId, zdrojId)).filter(r => r.status === 'active').map(r => ({ ...r, id: Number(r.id), qty: Number(r.qty) }));
  const p = presunPolozky(radky, vyber);
  if (!p.ok) return { ok: false, status: 400, error: p.error ?? 'Přesun se nepovedl.' };

  const token = randomBytes(12).toString('hex');
  const idsUctu = [zdrojId, cilId];
  const idsRadku = p.presunuto.map(m => m.zdrojId);
  const qtyRadku = p.presunuto.map(m => radky.find(r => r.id === m.zdrojId)!.qty);
  // Příkazy transakce. Každý po prvním je podmíněný záznamem operace s NAŠÍM tokenem: když operaci zapsal už někdo jiný
  // (opakování), nebo když účty nejsou otevřené / řádky nemají očekávané množství, nezapíše se nic.
  const writes: any[] = [
    // 0) zámek obou účtů a nová verze
    sql`UPDATE terminal_bills SET version = version + 1 WHERE team_id = ${teamId} AND id = ANY(${idsUctu}::int[]) AND status = 'open'`,
    // 1) záznam operace: jen když jsou OBA účty otevřené a všechny vybrané řádky jsou aktivní se očekávaným množstvím
    sql`
      INSERT INTO terminal_ops (team_id, uid, kind, token, from_bill_id, to_bill_id)
      SELECT ${teamId}::int, ${op}::uuid, ${rezim}::text, ${token}::text, ${zdrojId}::int, ${cilId}::int
      WHERE (SELECT COUNT(*) FROM terminal_bills WHERE team_id = ${teamId} AND id = ANY(${idsUctu}::int[]) AND status = 'open') = 2
        AND (SELECT COUNT(*) FROM terminal_bill_items i
             WHERE i.team_id = ${teamId} AND i.bill_id = ${zdrojId} AND i.status = 'active'
               AND (i.id, i.qty) IN (SELECT x.id, x.qty FROM unnest(${idsRadku}::int[], ${qtyRadku}::numeric[]) AS x(id, qty))) = ${idsRadku.length}
      ON CONFLICT (team_id, uid) DO NOTHING
      RETURNING uid`,
  ];
  for (const m of p.presunuto) {
    const puvodni = radky.find(r => r.id === m.zdrojId)!;
    if (Math.abs(m.qty - puvodni.qty) < 1e-9) {
      writes.push(sql`
        UPDATE terminal_bill_items SET bill_id = ${cilId}
        WHERE id = ${m.zdrojId} AND team_id = ${teamId} AND bill_id = ${zdrojId} AND status = 'active'
          AND EXISTS (SELECT 1 FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${op}::uuid AND token = ${token})`);
    } else {
      const novyUid = uidRozdelenehoRadku(teamId, op, String(puvodni.uid));
      const zbyva = Math.round((puvodni.qty - m.qty) * 1000) / 1000;
      writes.push(sql`
        INSERT INTO terminal_bill_items (team_id, bill_id, uid, menu_item_id, variant_id, product_id, name, unit_price, qty, modifiers, note, vat_rate, discount_pct, added_by, added_at, sent_at, source, course)
        SELECT team_id, ${cilId}::int, ${novyUid}::uuid, menu_item_id, variant_id, product_id, name, unit_price, ${m.qty}::numeric, modifiers, note, vat_rate, discount_pct, added_by, added_at, sent_at, source, course
        FROM terminal_bill_items
        WHERE id = ${m.zdrojId} AND team_id = ${teamId} AND bill_id = ${zdrojId} AND status = 'active'
          AND EXISTS (SELECT 1 FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${op}::uuid AND token = ${token})
        ON CONFLICT (team_id, uid) DO NOTHING`);
      writes.push(sql`
        UPDATE terminal_bill_items SET qty = ${zbyva}::numeric
        WHERE id = ${m.zdrojId} AND team_id = ${teamId} AND bill_id = ${zdrojId} AND status = 'active'
          AND EXISTS (SELECT 1 FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${op}::uuid AND token = ${token})`);
    }
  }
  // Zdrojový účet bez položek při přesunu zaniká (rozdělení ho nechá otevřený, ať obsluha zaplatí zbytek).
  if (rezim === 'move') {
    writes.push(sql`
      UPDATE terminal_bills SET status = 'void', void_reason = 'Přesunuto na jiný účet'
      WHERE id = ${zdrojId} AND team_id = ${teamId} AND status = 'open'
        AND EXISTS (SELECT 1 FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${op}::uuid AND token = ${token})
        AND NOT EXISTS (SELECT 1 FROM terminal_bill_items WHERE bill_id = ${zdrojId} AND team_id = ${teamId} AND status = 'active')`);
  }
  const res = await sql.transaction(writes);
  const provedeno = Array.isArray(res?.[1]) && (res[1] as any[]).length > 0;
  if (!provedeno) {
    // Opakování souběžné s první operací (zápis operace už existuje), nebo se účet / množství mezitím změnilo.
    const [uz] = await sql`SELECT from_bill_id, to_bill_id FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${op}::uuid` as any[];
    if (uz && Number(uz.from_bill_id) === zdrojId) {
      const n = await nastaveniTerminalu(teamId);
      return { ok: true, from: (await nactiUcet(teamId, { id: zdrojId }, n))!, to: (await nactiUcet(teamId, { id: Number(uz.to_bill_id) }, n))!, duplicate: true };
    }
    // Prázdný účet, který jsme právě otevřeli pro tenhle přesun, nenecháváme viset.
    if (cilVznikl) {
      await sql`
        UPDATE terminal_bills SET status = 'void', void_reason = 'Přesun se nepovedl'
        WHERE id = ${cilId} AND team_id = ${teamId} AND status = 'open' AND NOT EXISTS (SELECT 1 FROM terminal_bill_items WHERE bill_id = ${cilId} AND team_id = ${teamId})`;
    }
    return { ok: false, status: 409, error: 'Účet se mezitím změnil. Načti ho znovu a zkus přesun zopakovat.', code: 'bill_changed' };
  }
  const n = await nastaveniTerminalu(teamId);
  return { ok: true, from: (await nactiUcet(teamId, { id: zdrojId }, n))!, to: (await nactiUcet(teamId, { id: cilId }, n))!, duplicate: false };
}

// ---- Rozdělení položky na díly (F1) ----------------------------------------------------------

export interface DeleniVstup { parts?: unknown; uid?: unknown }

/**
 * Rozdělí jednu řádku účtu na N stejných dílů (jeden čaj za 120 Kč platí 3 lidé). Díl 1 zůstává na původním řádku
 * (nese zbytek haléřů i zbytek množství), díly 2..N jsou nové řádky s uid odvozeným z operace, zdrojového řádku a
 * pořadí. Každý díl nese pevnou částku (`lineAmount`) a množství 1/N, takže součet dílů je přesně původní řádek,
 * odpis skladu je poměrný a díly jdou dál přesouvat / rozdělovat na jiné účty (celé). Idempotentní podle `uid`.
 */
export async function rozdelPolozku(teamId: number, userId: number | null, ref: Ref, polozka: Ref, v: DeleniVstup): Promise<{ ok: true; bill: UcetTvar; duplicate: boolean } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  const billId = Number(b.id);
  const opUid: string = jeUuid(v.uid) ? v.uid : randomUUID();
  if (jeUuid(v.uid)) {
    const [op] = await sql`SELECT from_bill_id FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${v.uid}::uuid` as any[];
    if (op) {
      if (Number(op.from_bill_id) !== billId) return { ok: false, status: 409, error: 'Identifikátor operace už patří jinému přesunu.' };
      return { ok: true, bill: (await nactiUcet(teamId, { id: billId }))!, duplicate: true };
    }
  }
  if (b.status === 'paid') return { ok: false, status: 409, error: 'Zaplacený účet nejde upravit, použij vrácení.' };
  if (b.status !== 'open') return UCET_NEOTEVREN;
  const n = Number(v.parts);
  if (!Number.isInteger(n) || n < 2) return { ok: false, status: 400, error: 'Zadej, na kolik dílů položku rozdělit (2 a víc).' };
  const [r] = (jeUuid(polozka.uid)
    ? await sql`SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${billId} AND uid = ${polozka.uid}::uuid`
    : await sql`SELECT * FROM terminal_bill_items WHERE team_id = ${teamId} AND bill_id = ${billId} AND id = ${Number(polozka.id) || 0}`) as any[];
  if (!r) return { ok: false, status: 404, error: 'Položka nenalezena.' };
  if (r.status !== 'active') return { ok: false, status: 409, error: 'Položka je stornovaná.' };
  const pol = mapPolozka(r);
  const roz = rozdelRadekNaDily(pol.qty, hrubaHalere(radekZPolozky(pol)), n, pol.discountPct);
  if (!roz.ok) return { ok: false, status: 400, error: roz.error };
  const itemId = Number(r.id);
  const token = randomBytes(12).toString('hex');
  const stareQty = Number(r.qty);
  const stareCastka = r.line_amount != null ? String(r.line_amount) : null;
  const writes: any[] = [
    sql`UPDATE terminal_bills SET version = version + 1 WHERE team_id = ${teamId} AND id = ${billId} AND status = 'open'`,
    // záznam operace jen když je účet otevřený a řádek je pořád aktivní se stejným množstvím a částkou
    sql`
      INSERT INTO terminal_ops (team_id, uid, kind, token, from_bill_id, to_bill_id)
      SELECT ${teamId}::int, ${opUid}::uuid, 'divide', ${token}::text, ${billId}::int, ${billId}::int
      WHERE EXISTS (SELECT 1 FROM terminal_bills WHERE team_id = ${teamId} AND id = ${billId} AND status = 'open')
        AND EXISTS (SELECT 1 FROM terminal_bill_items WHERE team_id = ${teamId} AND id = ${itemId} AND bill_id = ${billId} AND status = 'active'
                      AND qty = ${stareQty}::numeric AND line_amount IS NOT DISTINCT FROM ${stareCastka}::numeric)
      ON CONFLICT (team_id, uid) DO NOTHING
      RETURNING uid`,
    sql`
      UPDATE terminal_bill_items SET qty = ${roz.dily[0].qty}::numeric, line_amount = ${naKoruny(roz.dily[0].castkaH)}::numeric, part_no = 1, part_count = ${n}::int
      WHERE id = ${itemId} AND team_id = ${teamId} AND bill_id = ${billId} AND status = 'active'
        AND EXISTS (SELECT 1 FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${opUid}::uuid AND token = ${token})`,
  ];
  for (let i = 1; i < n; i++) {
    writes.push(sql`
      INSERT INTO terminal_bill_items (team_id, bill_id, uid, menu_item_id, variant_id, product_id, name, unit_price, qty, modifiers, note, vat_rate, discount_pct,
                                       added_by, added_at, sent_at, source, line_amount, part_no, part_count, course)
      SELECT team_id, bill_id, ${uidDiluRadku(teamId, opUid, String(r.uid), i)}::uuid, menu_item_id, variant_id, product_id, name, unit_price, ${roz.dily[i].qty}::numeric,
             modifiers, note, vat_rate, discount_pct, added_by, added_at, sent_at, source, ${naKoruny(roz.dily[i].castkaH)}::numeric, ${i + 1}::int, ${n}::int, course
      FROM terminal_bill_items
      WHERE id = ${itemId} AND team_id = ${teamId} AND bill_id = ${billId} AND status = 'active'
        AND EXISTS (SELECT 1 FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${opUid}::uuid AND token = ${token})
      ON CONFLICT (team_id, uid) DO NOTHING`);
  }
  const res = await sql.transaction(writes);
  if (!(Array.isArray(res?.[1]) && (res[1] as any[]).length > 0)) {
    const [uz] = await sql`SELECT from_bill_id FROM terminal_ops WHERE team_id = ${teamId} AND uid = ${opUid}::uuid` as any[];
    if (uz && Number(uz.from_bill_id) === billId) return { ok: true, bill: (await nactiUcet(teamId, { id: billId }))!, duplicate: true };
    return POLOZKA_ZMENENA;
  }
  await audit(teamId, userId, 'terminal.rozdeleni_polozky', 'terminal_bill', billId, `${String(r.name)} na ${n} dílů`);
  return { ok: true, bill: (await nactiUcet(teamId, { id: billId }))!, duplicate: false };
}

// ---- Zaplacení -------------------------------------------------------------------------------

export interface PlatbaVstup {
  method?: unknown; cash?: unknown; qr?: unknown; tendered?: unknown; tip?: unknown; customerId?: unknown;
  /** Dýško přepsáním částky (F3): kolik host dal CELKEM včetně dýška (u `cash` hotově, u `qr` v QR, u `mixed` hotově + QR). Dýško = přijato − k úhradě. */
  received?: unknown;
  /** F7: libovolná kombinace způsobů `[{ method: 'cash'|'qr'|'voucher'|'transfer'|'other', amount }]`; částky jsou to, co podnik přijme, přebytek nad účtem je dýško. Nahrazuje `method`/`qr`/`cash`/`tip`/`received`. */
  payments?: unknown;
  /** Verze účtu, kterou obsluha viděla (`bill.version`). Bez ní se vezme verze přečtená na začátku platby. Nesedí = 409. */
  version?: unknown;
  /** Čas platby z tabletu (ISO), pro offline platby: nejvýš 24 h zpět a 5 min dopředu, jinak platí čas serveru. */
  paidAt?: unknown;
  /** Platba z fronty tabletu (vznikla bez spojení) a částka účtu, kterou obsluha při placení viděla. */
  offline?: unknown;
  expectedTotal?: unknown;
}

export interface VysledekPlatby {
  ok: true; bill: UcetTvar; alreadyPaid: boolean;
  /** Stav EET: `sent` s POK, `queued` (čeká ve frontě), `error` (chce zásah) nebo `null` (EET vypnuté). Platba je v každém případě hotová. */
  eet: EetStavTrzby | null;
  change: number; receiptUrl: string;
  loyalty: { ok: boolean; message?: string; error?: string } | null;
}

/** Nejvyšší částka v jednom poli platby (sloupce jsou NUMERIC(12,2); větší hodnota by shodila celou transakci). */
const PLATBA_MAX = 10_000_000;
const peniz = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= PLATBA_MAX ? Math.round(n * 100) / 100 : NaN;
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
    return { ok: true, bill, alreadyPaid: true, eet: bill.eet ?? null, change: bill.change ?? 0, receiptUrl: `/u/${bill.receiptToken}`, loyalty: null };
  }
  if (b.status !== 'open') return { ok: false, status: 409, error: 'Účet už není otevřený.' };
  // Verzi účtu čteme PŘED položkami: kdyby se položky změnily mezi čtením a platbou, verze nebude sedět a platba spadne na 409.
  const polozkyRows = (await polozkyUctu(teamId, Number(b.id)));
  const polozky = polozkyRows.map(mapPolozka);
  const aktivni = polozky.filter(p => p.status === 'active');
  if (!aktivni.length) return { ok: false, status: 400, error: 'Účet je prázdný.' };
  const souhrn = souhrnZ(b, polozky, n);

  // Dvě cesty k částkám: nová `payments: [{ method, amount }]` (libovolná kombinace způsobů, přebytek = dýško) a stará (`method` + `qr`/`cash`/`tip`/`tendered`/`received`).
  let method: string;
  let uh: { hotove: number; zaokrouhleni: number; uctovano: number; spropitne: number; hotoveCelkem: number };
  let casti: Record<string, number> = {};
  let tendered = peniz(v.tendered);
  if (Array.isArray(v.payments)) {
    const povolene = new Set(n.payMethods.filter(m => m.enabled).map(m => m.key as string));
    for (const p of v.payments as any[]) if (!povolene.has(String(p?.method ?? ''))) return { ok: false, status: 400, error: 'Tenhle způsob platby není zapnutý.' };
    const vp = spocitejPlatby({ total: souhrn.total, payments: v.payments as any[], rezim: n.cashRounding });
    if (!vp.ok) return { ok: false, status: 400, error: vp.error ?? 'Platba je neplatná.' };
    uh = vp; casti = vp.casti as Record<string, number>; method = vp.zpusob;
    if (tendered != null && Number.isNaN(tendered)) return { ok: false, status: 400, error: 'Částka není platná.' };
    if (tendered != null && vp.hotoveCelkem > 0 && vratit(tendered, vp.hotoveCelkem).chybi > 0) return { ok: false, status: 400, error: 'Přijatá částka nestačí.' };
    if (vp.hotoveCelkem <= 0) tendered = null;
  } else {
    method = String(v.method ?? '');
    if (method !== 'cash' && method !== 'qr' && method !== 'mixed') return { ok: false, status: 400, error: 'Vyber způsob platby.' };
    let tip = peniz(v.tip);
    const cash = peniz(v.cash), qr = peniz(v.qr), received = peniz(v.received);
    if ([tip, cash, qr, tendered, received].some(x => x !== null && Number.isNaN(x))) return { ok: false, status: 400, error: 'Částka není platná.' };
    if (method === 'qr' && !(souhrn.total > 0)) return { ok: false, status: 400, error: 'Účet nemá co platit.' };
    let qrCast = qr;
    if (method === 'mixed' && qrCast == null && cash != null) qrCast = Math.round((souhrn.total - cash) * 100) / 100;
    let u1 = spocitejUhradu({ total: souhrn.total, method: method as ZpusobPlatby, qr: qrCast, tip, rezim: n.cashRounding });
    if (!u1.ok) return { ok: false, status: 400, error: u1.error ?? 'Platba je neplatná.' };
    if (received != null) {
      // Dýško přepsáním „K úhradě“: rozdíl mezi přijatým a částkou účtu (hotovost po zaokrouhlení + QR) je dýško; `tip` a `tendered` se ignorují.
      const t = spropitneZPrijate(naKoruny(naHalere(u1.hotove) + naHalere(u1.qr)), received);
      if (!t.ok) return { ok: false, status: 400, error: t.error };
      tip = t.tip;
      u1 = spocitejUhradu({ total: souhrn.total, method: method as ZpusobPlatby, qr: qrCast, tip, rezim: n.cashRounding });
      if (!u1.ok) return { ok: false, status: 400, error: u1.error ?? 'Platba je neplatná.' };
      tendered = u1.hotoveCelkem > 0 ? u1.hotoveCelkem : null;
    }
    if (tendered != null && u1.hotoveCelkem > 0 && vratit(tendered, u1.hotoveCelkem).chybi > 0) return { ok: false, status: 400, error: 'Přijatá částka nestačí.' };
    uh = u1; if (u1.qr > 0) casti = { qr: u1.qr };
  }
  const nehotove = naKoruny(Object.values(casti).reduce((a, x) => a + naHalere(x), 0));
  const rozpis = { ...(uh.hotove !== 0 ? { cash: uh.hotove } : {}), ...casti };

  let customerId = b.customer_id != null ? Number(b.customer_id) : null;
  if (v.customerId !== undefined && v.customerId !== null && v.customerId !== '') {
    const c = Number(v.customerId);
    const [m] = Number.isInteger(c) ? await sql`SELECT customer_id FROM client_memberships WHERE team_id = ${teamId} AND customer_id = ${c}` as any[] : [];
    if (!m) return { ok: false, status: 404, error: 'Host nenalezen.' };
    customerId = c;
  }

  const token = randomBytes(24).toString('base64url');
  const registr = await registrCisel(teamId);
  // Čas platby: z tabletu, když je rozumný (offline platba patří do dne, kdy proběhla, ne do dne synchronizace).
  const cas = casPlatby(v.paidAt, new Date(), b.opened_at ? new Date(iso(b.opened_at) ?? '') : null);
  const kdy = cas.kdy;
  const kdyIso = kdy.toISOString();
  const den = businessDayOf(kdy) || kdyIso.slice(0, 10);
  let ocekavanaVerze = v.version === undefined || v.version === null || v.version === '' ? Number(b.version) || 0 : Number(v.version);
  if (!Number.isInteger(ocekavanaVerze)) return { ok: false, status: 400, error: 'Neplatná verze účtu.' };
  if (v.offline === true) {
    // Offline platba z fronty: verze z tabletu je zastaralá hned, jak před ní ve frontě proběhla jiná operace účtu. Platba se nezahazuje.
    const d = rozhodniOfflinePlatbu({ offline: true, verzeKlient: ocekavanaVerze, verzeServer: Number(b.version) || 0, totalKlient: v.expectedTotal == null || v.expectedTotal === '' ? null : Number(v.expectedTotal), totalServer: souhrn.total });
    if (d.akce === 'prevzit-verzi') ocekavanaVerze = d.verze;
    else if (d.akce === 'ke-kontrole') return { ok: false, status: 409, code: 'offline_review', error: `Platba z tabletu čeká na kontrolu: účet se mezitím změnil o ${d.rozdil} ${n.mena}. Účet zůstal otevřený.` };
  }
  const platceDph = n.vatPayer;
  const billId = Number(b.id);
  const posId = `mgr-${billId}`;

  // Řádky pro zrcadlo: cena za kus po slevě na položku a po poměrném podílu slevy účtu.
  const hodnoty = aktivni.map(p => radekHalere(radekZPolozky(p)));
  const slevaUctuH = naHalere(souhrn.sleva);
  const podily = rozdelPomerne(slevaUctuH, hodnoty);
  const sazbaDphVychozi = VYCHOZI_DPH;
  const polozkaSlevaCelkem = aktivni.reduce((s, p) => {
    return s + (hrubaHalere(radekZPolozky(p)) - radekHalere(radekZPolozky(p)));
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

  const vysledky = await sql.transaction([
    // 1) účet → zaplacen: jen když je ještě otevřený a jeho verze je ta, ze které se počítala částka (každá změna účtu verzi zvedá)
    sql`
      UPDATE terminal_bills SET status = 'paid', paid_at = ${kdyIso}::timestamp, paid_by = ${userId}, method = ${method}, payments = ${JSON.stringify(rozpis)}::jsonb,
        cash_amount = ${uh.hotove}, qr_amount = ${casti.qr ?? 0}, tendered = ${tendered}, tip = ${uh.spropitne}, rounding = ${uh.zaokrouhleni},
        total = ${uh.uctovano}, receipt_token = ${token}, register = ${registr}, customer_id = ${customerId}, vat_payer = ${platceDph}::boolean,
        version = version + 1
      WHERE id = ${billId} AND team_id = ${teamId} AND status = 'open' AND version = ${ocekavanaVerze}::int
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
        ${metodaPos}::text, ${uh.hotove}::numeric, 0, ${nehotove}::numeric, ${JSON.stringify(casti)}::jsonb, FALSE, FALSE,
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
    if (bill.status === 'paid') return { ok: true, bill, alreadyPaid: true, eet: bill.eet ?? null, change: bill.change ?? 0, receiptUrl: `/u/${bill.receiptToken}`, loyalty: null };
    return { ok: false, status: 409, error: 'Účet se mezitím změnil. Načti ho znovu a zkus platbu zopakovat.', code: 'bill_changed' };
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

  // EET 2.0: až po commitu platby. Nikdy neblokuje ani nezhatí platbu (uloží do fronty, online pokus má timeout 2,5 s).
  const eet = await eetPoPlatbe(teamId, { uid: bill.uid, cisloUctenky: bill.number, uctovano: uh.uctovano, zaplaceno: kdy });
  bill.eet = eet;

  // Při platbě bez hotovosti (QR) se nic nevrací, ať `tendered` nevyjde jako „vrátit celou částku“.
  const zmena = tendered != null && uh.hotoveCelkem > 0 ? vratit(tendered, uh.hotoveCelkem).zmena : 0;
  return { ok: true, bill, alreadyPaid: false, eet, change: zmena, receiptUrl: `/u/${token}`, loyalty };
}

/**
 * Vrácení zaplaceného účtu (storno po zaplacení).
 *
 * Původní účtenka a její den se NEMĚNÍ (uzavřená uzávěrka a export pro účetní zůstávají platné). Vrácení se zapíše jako
 * záporná účtenka `mgr-r-<id>` (opak původní: částka, hotovost, QR, spropitné, DPH) v DEN VRÁCENÍ s `refunded_bill_id`
 * původní účtenky — stejně jako opravná účtenka Storyous. Tržba dne vrácení se o ni sníží (hotovost v zásuvce taky, takže
 * ruční výběr se nezapisuje), věrnost za účet vezme zpět `stornujUctenky`. Sklad se NEVRACÍ (zboží je vydané a spotřebované;
 * případný návrat na sklad obsluha zapíše ručně).
 */
export async function vratUcet(teamId: number, userId: number, ref: Ref, reasonRaw: unknown): Promise<{ ok: true; bill: UcetTvar; eet: EetStavTrzby | null } | Chyba> {
  const b = await radekUctu(teamId, ref);
  if (!b) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  const reason = text(reasonRaw, 120);
  // Opakování už provedeného vrácení (stejný důvod) vrátí hotový účet.
  if (b.status === 'void' && b.paid_at && reason && b.void_reason === reason) { const bill = (await nactiUcet(teamId, { id: Number(b.id) }))!; return { ok: true, bill, eet: bill.eet ?? null }; }
  if (b.status !== 'paid') return { ok: false, status: 409, error: 'Vrátit jde jen zaplacený účet.' };
  if (!reason) return { ok: false, status: 400, error: 'Napiš důvod vrácení.' };
  const billId = Number(b.id);
  const posId = `mgr-${billId}`, refId = `mgr-r-${billId}`;
  const [orig] = await sql`SELECT * FROM pos_bills WHERE team_id = ${teamId} AND bill_id = ${posId}` as any[];
  if (!orig) return { ok: false, status: 409, error: 'Účet nemá zápis v pokladně, vrátit ho nejde.' };
  const z = zapornaUctenka(orig);
  const kdy = new Date();
  const kdyIso = kdy.toISOString();
  const den = businessDayOf(kdy) || kdyIso.slice(0, 10);
  const [kdo] = await sql`SELECT name FROM users WHERE id = ${userId}` as any[];
  const res = await sql.transaction([
    sql`UPDATE terminal_bills SET status = 'void', void_reason = ${reason}, version = version + 1 WHERE id = ${billId} AND team_id = ${teamId} AND status = 'paid' RETURNING id`,
    sql`
      INSERT INTO pos_bills (team_id, bill_id, day, created_at, paid_at, modified_at, final_price, without_tax, tips, discount, rounding, currency,
        payment_method, cash, card, other, other_methods, refunded, deleted, refunded_bill_id, desk_id, created_by_id, created_by_name, paid_by_id, paid_by_name,
        order_provider, tax_summaries, fiscalized, items_synced, customer_id, updated_at)
      SELECT ${teamId}::int, ${refId}::text, ${den}::text, ${kdyIso}::text, ${kdyIso}::text, ${kdyIso}::text, ${z.finalPrice}::numeric,
        ${z.withoutTax}::numeric, ${z.tips}::numeric, 0, ${z.rounding}::numeric, ${z.currency}::text,
        ${z.paymentMethod}::text, ${z.cash}::numeric, ${z.card}::numeric, ${z.other}::numeric, ${JSON.stringify(z.otherMethods)}::jsonb, FALSE, FALSE, ${posId}::text,
        ${b.table_id != null ? String(b.table_id) : null}::text, ${String(userId)}::text, ${kdo?.name ?? null}::text, ${String(userId)}::text, ${kdo?.name ?? null}::text,
        'managero', ${z.taxSummaries ? JSON.stringify(z.taxSummaries) : null}::jsonb, FALSE, TRUE, NULL::int, NOW()
      WHERE EXISTS (SELECT 1 FROM terminal_bills WHERE id = ${billId} AND team_id = ${teamId} AND status = 'void' AND void_reason = ${reason} AND paid_at IS NOT NULL)
      ON CONFLICT (team_id, bill_id) DO NOTHING`,
  ]);
  if (!Array.isArray(res?.[0]) || !(res[0] as any[]).length) {
    // Souběžné vrácení: kdo prohrál, vrátí hotový účet, když je účet už vrácený.
    const cur = await radekUctu(teamId, { id: billId });
    if (cur?.status === 'void' && cur.paid_at) { const bill = (await nactiUcet(teamId, { id: billId }))!; return { ok: true, bill, eet: bill.eet ?? null }; }
    return { ok: false, status: 409, error: 'Vrátit jde jen zaplacený účet.' };
  }
  await audit(teamId, userId, 'terminal.vraceni', 'terminal_bill', billId, reason);
  // Věrnost za vrácený účet: opravná účtenka se záporem a odkazem na původní spustí stejné storno bodů jako u pokladny partnera.
  try { const { stornujUctenky } = await import('./bodyPravidlaDb'); await stornujUctenky(teamId); } catch { /* dožene další synchronizace */ }
  // EET 2.0: záporný záznam s vlastním číslem (S<číslo účtenky>) a časem vratky; až po commitu vrácení.
  const eet = await eetPoVraceni(teamId, { uid: String(b.uid), cisloUctenky: b.number != null ? Number(b.number) : null, vraceno: kdy });
  const bill = (await nactiUcet(teamId, { id: billId }))!;
  bill.eet = eet ?? bill.eet ?? null;
  return { ok: true, bill, eet: bill.eet };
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
    SELECT COUNT(*) FILTER (WHERE final_price >= 0)::int AS n, COALESCE(SUM(final_price), 0) AS total, COALESCE(SUM(cash), 0) AS cash, COALESCE(SUM(other), 0) AS qr,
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

/** Hotovostní pohyby obchodního dne s uid a jménem toho, kdo je zapsal (zdroj pro uzávěrku). */
export async function pohybyDne(teamId: number, day: string): Promise<import('./uzaverkaTerminal').PohybTerminaluRadek[]> {
  const rows = await sql`
    SELECT m.id, m.uid::text AS uid, m.kind, m.amount, m.note, m."at", u.name AS by_name
    FROM terminal_cash_moves m LEFT JOIN users u ON u.id = m.by_user
    WHERE m.team_id = ${teamId} AND (((m."at" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') - INTERVAL '6 hours')::date = ${day}::date
    ORDER BY m."at", m.id` as any[];
  return rows.map(m => ({ id: Number(m.id), uid: m.uid ?? null, kind: m.kind === 'out' ? 'out' as const : 'in' as const, amount: Number(m.amount) || 0, note: m.note ?? null, at: iso(m.at), by: m.by_name ?? null }));
}

/** Nezaplacené (otevřené) účty Terminálu: počet a součet. */
export async function otevreneUcty(teamId: number): Promise<{ pocet: number; castka: number }> {
  const [o] = await sql`SELECT id FROM terminal_bills WHERE team_id = ${teamId} AND status = 'open' LIMIT 1` as any[];
  if (!o) return { pocet: 0, castka: 0 };
  const st = await stavTerminalu(teamId);
  return { pocet: st.bills.length, castka: naKoruny(st.bills.reduce((a, b) => a + naHalere(b.total), 0)) };
}

// ---- Veřejná účtenka ------------------------------------------------------------------------------

export interface VerejnaUctenka {
  podnik: { nazev: string; ico: string | null; dic: string | null; adresa: string | null };
  cislo: number | null; zaplaceno: string | null; mena: string; metoda: string | null;
  polozky: { nazev: string; mnozstvi: number; cena: number; priplatky: string[]; poznamka: string | null; celkem: number; slevaPct: number | null; dil: string | null }[];
  mezisoucet: number; sleva: number; zaokrouhleni: number; spropitne: number; celkem: number;
  dph: { sazba: number; zaklad: number; dph: number; celkem: number }[] | null;
  paticka: string | null; vracena: boolean;
  /** Tisk (kolo štafety 3): rozpis plateb s názvy způsobů podniku, přijatá a vrácená hotovost, stůl, EET, pásmo a šířka papíru. */
  platby: { klic: string; nazev: string | null; castka: number }[];
  prijato: number | null; vraceno: number | null; stul: string | null;
  eet: { pok: string; test: boolean; provozovna: string | null; pokladna: string | null } | null;
  pasmo: string; tisk: { sirka: SirkaTisku };
}

/** Zaplacený nebo vrácený účet → data účtenky. Jen to, co patří na papír: žádná jména obsluhy ani hosta, ani poznámky k položkám (jména, alergie). */
async function uctenkaZRadku(b: any): Promise<VerejnaUctenka> {
  const teamId = Number(b.team_id);
  const n = await nastaveniTerminalu(teamId);
  const bill = tvarUctu(b, await polozkyUctu(teamId, Number(b.id)), n);
  const aktivni = bill.items.filter(i => i.status === 'active');
  const nazvy = new Map<string, string>(n.payMethods.map(m => [m.key, m.label]));
  // Stůl a potvrzení EET jsou navíc: když se nenačtou (starší schéma), účtenka se vytiskne bez nich.
  let stul: string | null = null;
  let eet: VerejnaUctenka['eet'] = null;
  try {
    if (b.table_id != null) { const [t] = await sql`SELECT name FROM client_tables WHERE id = ${Number(b.table_id)} AND team_id = ${teamId}` as any[]; stul = t?.name ? String(t.name) : null; }
  } catch { stul = null; }
  try {
    if (b.status === 'paid') {
      const [r] = await sql`SELECT pok, provozovna, pokladna FROM eet_records WHERE team_id = ${teamId} AND bill_ref = ${`pay:${b.uid}`} AND state = 'sent' AND pok IS NOT NULL` as any[];
      if (r?.pok) eet = { pok: String(r.pok), test: /-ff$/i.test(String(r.pok)), provozovna: r.provozovna ? String(r.provozovna) : null, pokladna: r.pokladna ? String(r.pokladna) : null };
    }
  } catch { eet = null; }
  return {
    podnik: { nazev: n.nazev, ico: n.ico, dic: n.dic, adresa: n.adresa },
    cislo: bill.number, zaplaceno: bill.paidAt, mena: n.mena, metoda: bill.method,
    polozky: aktivni.map(i => ({
      nazev: i.name, mnozstvi: i.qty, cena: i.unitPrice, priplatky: i.modifiers.map(m => m.name), poznamka: null, celkem: i.lineTotal,
      slevaPct: i.discountPct != null && i.discountPct > 0 ? i.discountPct : null, dil: i.partCount ? `1/${i.partCount}` : null,
    })),
    mezisoucet: bill.summary.mezisoucet, sleva: bill.summary.sleva, zaokrouhleni: bill.rounding, spropitne: bill.tip,
    celkem: bill.total ?? bill.summary.total, dph: bill.summary.dph, paticka: n.receiptFooter, vracena: b.status === 'void',
    platby: Object.entries(bill.payments ?? {}).filter(([, v]) => Number(v) > 0).map(([klic, v]) => ({ klic, nazev: nazvy.get(klic) ?? null, castka: Number(v) })),
    prijato: bill.tendered, vraceno: bill.change, stul, eet, pasmo: n.timeZone, tisk: { sirka: n.receiptWidth },
  };
}

/** Účtenka podle tokenu (24+ náhodných znaků). */
export async function verejnaUctenka(token: string): Promise<VerejnaUctenka | null> {
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(token)) return null;
  const [b] = await sql`SELECT * FROM terminal_bills WHERE receipt_token = ${token} AND status IN ('paid', 'void') AND paid_at IS NOT NULL` as any[];
  return b ? uctenkaZRadku(b) : null;
}

/**
 * Účtenka zaplaceného účtu podniku pro e-mail hostovi: data a cesta `/u/<token>`.
 * `'nenalezen'` = účet neexistuje nebo podniku nepatří; `null` = není zaplacený, nebo ještě nemá odkaz.
 */
export async function uctenkaProEmail(teamId: number, ref: Ref): Promise<{ id: number; uid: string; cesta: string; uctenka: VerejnaUctenka } | 'nenalezen' | null> {
  const b = await radekUctu(teamId, ref);
  // N83: účet cizího podniku a neexistující účet je „nenalezen" (routa dá 404, pro obojí stejně —
  // nic se neprozradí); dřív obojí spadlo do 409 „až po zaplacení", což mátlo.
  if (!b) return 'nenalezen';
  if (!['paid', 'void'].includes(String(b.status)) || !b.receipt_token || !b.paid_at) return null;
  return { id: Number(b.id), uid: String(b.uid), cesta: `/u/${b.receipt_token}`, uctenka: await uctenkaZRadku(b) };
}

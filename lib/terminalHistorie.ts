// Terminál — historie zaplacených účtů, znovu otevření, sloučení účtů, X report a Z report (uzávěrka směny).
//
// • Historie: zaplacené a vrácené účty obchodního dne s hledáním (číslo, jméno, stůl, částka, název položky).
// • Znovu otevřít = vrácení (záporná účtenka + EET storno ve stávající cestě `vratUcet`) + nový otevřený účet s kopií položek.
// • Sloučení dvou otevřených účtů = přesun všech položek (stávající `presunNaUcet`), zdrojový účet zanikne.
// • X report: průběžný stav směny (nic nezapisuje); Z report: stejná čísla + uzavření směny (`terminal_shifts`), odkaz na předvyplnění uzávěrky (Kasa).

import { randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { audit } from './audit';
import { proHledani } from './hledani';
import { businessDayOf, pragueToday } from './pragueTime';
import { uidNovehoUctuZOperace, uidZTextu } from './terminalUidy';
import { slozReport, type ReportSmeny } from './terminalReport';
import { hodnotyTrzeb } from './uzaverkaTerminal';
import {
  jeUuid, nactiUcet, nactiUctyHromadne, nastaveniTerminalu, otevreneUcty, presunNaUcet, vratUcet, type Chyba, type Ref, type UcetTvar,
} from './terminalUctyDb';

const sql = neon(process.env.DATABASE_URL!);

const text = (v: unknown, max: number): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const dnesniDen = () => businessDayOf(new Date()) || pragueToday();
const platnyDen = (d: unknown): string => (/^\d{4}-\d{2}-\d{2}$/.test(String(d ?? '')) ? String(d) : dnesniDen());

// ---- Historie -------------------------------------------------------------------------------

export interface HistorieVstup { day?: unknown; q?: unknown; refunded?: unknown; limit?: unknown }

/** Zaplacené a vrácené účty obchodního dne (nejnovější první), bez položek (jen `itemCount`). `q` hledá v čísle účtenky, jménu, stolu, částce a názvech položek. */
export async function historieUctu(teamId: number, v: HistorieVstup): Promise<{ day: string; bills: (Omit<UcetTvar, 'items'> & { items: undefined; itemCount: number })[]; count: number; total: number }> {
  const day = platnyDen(v.day);
  const q = text(v.q, 60);
  const qn = proHledani(q); // bez diakritiky a velikosti písmen; sloupce se převádějí `translate` stejně
  const cisloQ = /^\d+([.,]\d{1,2})?$/.test(q) ? Number(q.replace(',', '.')) : null;
  const celeCislo = cisloQ != null && Number.isInteger(cisloQ) ? cisloQ : null;
  const jenVracene = v.refunded === true || v.refunded === '1' || v.refunded === 'true';
  const limit = Math.max(1, Math.min(300, Math.round(Number(v.limit)) || 300));
  const n = await nastaveniTerminalu(teamId);
  const rows = await sql`
    SELECT b.id FROM terminal_bills b
    LEFT JOIN client_tables ct ON ct.id = b.table_id AND ct.team_id = b.team_id
    WHERE b.team_id = ${teamId} AND b.status IN ('paid', 'void') AND b.paid_at IS NOT NULL
      AND ((((b.paid_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') - INTERVAL '6 hours')::date = ${day}::date)
      AND (${!jenVracene}::boolean OR b.status = 'void')
      AND (${q}::text = ''
           OR (${celeCislo}::int IS NOT NULL AND b.number = ${celeCislo}::int)
           OR (${cisloQ}::numeric IS NOT NULL AND b.total = ${cisloQ}::numeric)
           OR strpos(translate(lower(COALESCE(b.name, '')), 'áäčďéěëíňóöřšťúůüýž', 'aacdeeeinoorstuuuyz'), ${qn}::text) > 0
           OR strpos(translate(lower(COALESCE(ct.name, '')), 'áäčďéěëíňóöřšťúůüýž', 'aacdeeeinoorstuuuyz'), ${qn}::text) > 0
           OR EXISTS (SELECT 1 FROM terminal_bill_items i WHERE i.bill_id = b.id AND i.team_id = b.team_id AND i.status = 'active' AND strpos(translate(lower(COALESCE(i.name, '')), 'áäčďéěëíňóöřšťúůüýž', 'aacdeeeinoorstuuuyz'), ${qn}::text) > 0))
    ORDER BY b.paid_at DESC, b.id DESC LIMIT ${limit}` as any[];
  const ucty = await nactiUctyHromadne(teamId, rows.map(r => Number(r.id)), n);
  const bills = ucty.map(b => ({ ...b, items: undefined, itemCount: b.items.filter(i => i.status === 'active').length }));
  const total = Math.round(ucty.filter(b => b.status === 'paid').reduce((s, b) => s + Math.round((b.total ?? 0) * 100), 0)) / 100;
  return { day, bills, count: bills.length, total };
}

// ---- Znovu otevřít účet ----------------------------------------------------------------------

/**
 * Znovu otevře zaplacený účet: vrácení (záporná účtenka v den vrácení, EET storno stávající cestou) a nový otevřený účet se stejnými
 * položkami, stolem, hostem, slevou a obsluhou. Odeslané položky zůstanou odeslané (kuchyně je znovu nedostane). Idempotentní podle `uid` operace.
 */
export async function znovuOtevri(teamId: number, userId: number, ref: Ref, v: { uid?: unknown; reason?: unknown }): Promise<{ ok: true; refunded: UcetTvar; bill: UcetTvar; duplicate: boolean } | Chyba> {
  const orig = await nactiUcet(teamId, ref);
  if (!orig) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  const opUid = jeUuid(v.uid) ? v.uid : randomUUID();
  const novyUid = uidNovehoUctuZOperace(teamId, opUid);
  const uz = await nactiUcet(teamId, { uid: novyUid });
  if (uz) return { ok: true, refunded: orig, bill: uz, duplicate: true };
  if (orig.status === 'open') return { ok: false, status: 409, error: 'Účet je pořád otevřený.' };
  const reason = text(v.reason, 100) || 'Znovu otevřeno';
  const UZ_OTEVREN: Chyba = { ok: false, status: 409, code: 'already_reopened', error: 'Tenhle účet už byl znovu otevřený (nebo vrácený). Znovu otevřít jde jen zaplacený účet.' };
  // Vrácený účet jde znovu otevřít jen jako dokončení téhož pokusu (spadl mezi vrácením a vytvořením kopie): stejný důvod a žádná kopie.
  if (orig.status !== 'paid') {
    const [kopie] = await sql`SELECT 1 AS x FROM terminal_bills WHERE team_id = ${teamId} AND reopened_from = ${orig.id}::int LIMIT 1` as any[];
    const [rv] = await sql`SELECT void_reason FROM terminal_bills WHERE team_id = ${teamId} AND id = ${orig.id}::int` as any[];
    if (kopie || orig.status !== 'void' || !rv || rv.void_reason !== reason) return UZ_OTEVREN;
  }
  const r = await vratUcet(teamId, userId, { id: orig.id }, reason);
  if (!r.ok) return r;
  const [vlozen] = await sql`
    INSERT INTO terminal_bills (team_id, uid, table_id, name, status, opened_by, customer_id, note, discount_pct, discount_amount, guests, waiter_id, reopened_from)
    SELECT team_id, ${novyUid}::uuid, table_id, name, 'open', ${userId}::int, customer_id, note, discount_pct, discount_amount, guests, waiter_id, id
    FROM terminal_bills WHERE id = ${orig.id} AND team_id = ${teamId}
    ON CONFLICT DO NOTHING RETURNING id` as any[];
  if (!vlozen) {
    // Prohráli jsme souběh: kopie z tohoto účtu už existuje. Je naše (stejný uid operace)? Jinak je účet už znovu otevřený.
    const [kopie] = await sql`SELECT uid FROM terminal_bills WHERE team_id = ${teamId} AND reopened_from = ${orig.id}::int` as any[];
    if (!kopie || String(kopie.uid) !== novyUid) return UZ_OTEVREN;
  }
  const novy = await nactiUcet(teamId, { uid: novyUid });
  if (!novy) return { ok: false, status: 500, error: 'Účet se nepodařilo znovu otevřít.' };
  if (vlozen) {
    const polozky = orig.items.filter(i => i.status === 'active');
    if (polozky.length) {
      await sql`
        INSERT INTO terminal_bill_items (team_id, bill_id, uid, menu_item_id, variant_id, product_id, name, unit_price, qty, modifiers, note, vat_rate, discount_pct,
                                         added_by, added_at, sent_at, source, line_amount, part_no, part_count, course)
        SELECT i.team_id, ${novy.id}::int, m.nuid, i.menu_item_id, i.variant_id, i.product_id, i.name, i.unit_price, i.qty, i.modifiers, i.note, i.vat_rate, i.discount_pct,
               ${userId}::int, NOW(), i.sent_at, 'terminal', i.line_amount, i.part_no, i.part_count, i.course
        FROM terminal_bill_items i JOIN unnest(${polozky.map(p => p.id)}::int[], ${polozky.map(p => uidZTextu(`mgr-reopen-line|${teamId}|${opUid}|${p.uid}`))}::uuid[]) AS m(oid, nuid) ON m.oid = i.id
        WHERE i.team_id = ${teamId} AND i.bill_id = ${orig.id}
        ON CONFLICT (team_id, uid) DO NOTHING`;
    }
    await sql`
      INSERT INTO terminal_bill_tables (team_id, bill_id, table_id)
      SELECT team_id, ${novy.id}::int, table_id FROM terminal_bill_tables WHERE team_id = ${teamId} AND bill_id = ${orig.id}
      ON CONFLICT DO NOTHING`;
    await audit(teamId, userId, 'terminal.znovu_otevreno', 'terminal_bill', orig.id, `účtenka ${orig.number ?? orig.id} → nový účet #${novy.id}`);
  }
  return { ok: true, refunded: r.bill, bill: (await nactiUcet(teamId, { id: novy.id }))!, duplicate: !vlozen };
}

// ---- Sloučení dvou otevřených účtů -------------------------------------------------------------

/** Přesune všechny aktivní položky `from` na `cil` a `from` zanikne. Oba účty musí být otevřené; idempotentní podle `uid`. */
export async function sloucUcty(teamId: number, userId: number, cil: Ref, v: { fromBillId?: unknown; fromBillUid?: unknown; uid?: unknown }): Promise<{ ok: true; from: UcetTvar; to: UcetTvar; duplicate: boolean } | Chyba> {
  const zdrojRef: Ref | null = v.fromBillId != null && Number.isInteger(Number(v.fromBillId)) ? { id: Number(v.fromBillId) } : jeUuid(v.fromBillUid) ? { uid: v.fromBillUid } : null;
  if (!zdrojRef) return { ok: false, status: 400, error: 'Vyber účet, který se má sloučit.' };
  const [a, z] = await Promise.all([nactiUcet(teamId, cil), nactiUcet(teamId, zdrojRef)]);
  if (!a || !z) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (a.id === z.id) return { ok: false, status: 400, error: 'Účty ke sloučení musí být dva různé.' };
  const aktivni = z.items.filter(i => i.status === 'active');
  if (!aktivni.length && z.status === 'open' && a.status === 'open') {
    await sql`UPDATE terminal_bills SET status = 'void', void_reason = 'Sloučeno s jiným účtem', version = version + 1 WHERE id = ${z.id} AND team_id = ${teamId} AND status = 'open'`;
    return { ok: true, from: (await nactiUcet(teamId, { id: z.id }))!, to: a, duplicate: false };
  }
  const r = await presunNaUcet(teamId, userId, { id: z.id }, { items: aktivni.map(i => ({ id: i.id })), toBillId: a.id, uid: v.uid }, 'move');
  if (!r.ok) return r;
  await audit(teamId, userId, 'terminal.sloucen_ucet', 'terminal_bill', a.id, `sloučeno s účtem #${z.id}`);
  return r;
}

// ---- X a Z report ---------------------------------------------------------------------------------

async function posledniZ(teamId: number, day: string): Promise<{ number: number; closedAt: Date } | null> {
  const [z] = await sql`SELECT number, closed_at FROM terminal_shifts WHERE team_id = ${teamId} AND day = ${day} ORDER BY number DESC LIMIT 1` as any[];
  return z ? { number: Number(z.number), closedAt: z.closed_at instanceof Date ? z.closed_at : new Date(`${String(z.closed_at).replace(' ', 'T')}Z`) } : null;
}

/** Čísla směny dne: od posledního Z reportu téhož dne (nebo od začátku dne) do `do`. Nic nezapisuje. */
export async function reportSmeny(teamId: number, den?: unknown, doKdy: Date = new Date()): Promise<{ report: ReportSmeny; shiftNumber: number }> {
  const day = platnyDen(den);
  const z = await posledniZ(teamId, day);
  const odIso = z ? z.closedAt.toISOString() : null;
  const doIso = doKdy.toISOString();
  const bills = await sql`
    SELECT final_price, cash, other, other_methods, tips, discount, rounding, refunded_bill_id FROM pos_bills
    WHERE team_id = ${teamId} AND day = ${day} AND order_provider = 'managero' AND deleted = FALSE AND refunded = FALSE
      AND (${odIso}::text IS NULL OR paid_at > ${odIso}::text) AND paid_at <= ${doIso}::text` as any[];
  const storna = await sql`
    SELECT i.unit_price, i.qty, i.modifiers, i.line_amount, i.discount_pct FROM terminal_bill_items i
    WHERE i.team_id = ${teamId} AND i.status = 'void' AND i.void_at IS NOT NULL
      AND ((((i.void_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') - INTERVAL '6 hours')::date = ${day}::date)
      AND (${odIso}::timestamp IS NULL OR i.void_at > ${odIso}::timestamp)` as any[];
  const [sb] = await sql`
    SELECT COUNT(*)::int AS n FROM terminal_bills b
    WHERE b.team_id = ${teamId} AND b.status = 'void' AND b.paid_at IS NULL AND COALESCE(b.void_reason, '') NOT LIKE 'Přesun%' AND COALESCE(b.void_reason, '') NOT LIKE 'Sloučeno%'
      AND EXISTS (SELECT 1 FROM terminal_bill_items i WHERE i.bill_id = b.id AND i.team_id = b.team_id AND i.void_at IS NOT NULL
                    AND ((((i.void_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') - INTERVAL '6 hours')::date = ${day}::date)
                    AND (${odIso}::timestamp IS NULL OR i.void_at > ${odIso}::timestamp))` as any[];
  const pohyby = await sql`
    SELECT kind, COALESCE(SUM(amount), 0) AS suma FROM terminal_cash_moves
    WHERE team_id = ${teamId} AND ((((("at" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague') - INTERVAL '6 hours')::date) = ${day}::date)
      AND (${odIso}::timestamp IS NULL OR "at" > ${odIso}::timestamp) AND "at" <= ${doIso}::timestamp
    GROUP BY kind` as any[];
  const open = await otevreneUcty(teamId);
  const report = slozReport({
    day, from: odIso, to: doIso,
    bills: bills.map(b => ({
      finalPrice: Number(b.final_price) || 0, cash: Number(b.cash) || 0, other: Number(b.other) || 0,
      otherMethods: b.other_methods && typeof b.other_methods === 'object' ? b.other_methods : null,
      tips: Number(b.tips) || 0, discount: Number(b.discount) || 0, rounding: Number(b.rounding) || 0, refundedBillId: b.refunded_bill_id ?? null,
    })),
    voidedItems: storna.map(r => ({
      unitPrice: Number(r.unit_price) || 0, qty: Number(r.qty) || 0, lineAmount: r.line_amount != null ? Number(r.line_amount) : null,
      discountPct: r.discount_pct != null ? Number(r.discount_pct) : null,
      modifiers: Array.isArray(r.modifiers) ? r.modifiers.map((m: any) => ({ price: Number(m.price) || 0 })) : [],
    })),
    voidedBills: Number(sb?.n) || 0,
    cashIn: Number(pohyby.find(p => p.kind === 'in')?.suma) || 0, cashOut: Number(pohyby.find(p => p.kind === 'out')?.suma) || 0,
    open: { count: open.pocet, total: open.castka },
  });
  return { report, shiftNumber: (z?.number ?? 0) + 1 };
}

export interface ZVysledek {
  ok: true; duplicate: boolean; shift: { id: number; number: number; day: string; closedAt: string; closedBy: number | null; note: string | null; countedCash: number | null };
  report: ReportSmeny;
  /** Předvyplnění uzávěrky (Kasa): hodnoty kolonek podle této směny; celý den dává `summaryUrl`. */
  closing: { date: string; summaryUrl: string; prefill: { cashRevenue: string; cardRevenue: string; tips: string; tipsCard: string } };
}

const tvarZ = (r: any): ZVysledek['shift'] => ({
  id: Number(r.id), number: Number(r.number), day: String(r.day), closedAt: (r.closed_at instanceof Date ? r.closed_at : new Date(`${String(r.closed_at).replace(' ', 'T')}Z`)).toISOString(),
  closedBy: r.closed_by != null ? Number(r.closed_by) : null, note: r.note ?? null, countedCash: r.counted_cash != null ? Number(r.counted_cash) : null,
});

function predvyplneni(report: ReportSmeny): ZVysledek['closing'] {
  return {
    date: report.day, summaryUrl: `/api/pos/summary?date=${report.day}`,
    prefill: hodnotyTrzeb({ cash: report.cash, qr: report.nonCash, tips: report.tips, tipsQr: report.tipsNonCash }),
  };
}

/**
 * Uzavře směnu (Z report): zapíše čísla `reportSmeny` do `terminal_shifts` a vrátí je i s odkazem na předvyplnění uzávěrky.
 * Otevřené účty směnu nezastaví jen tak: bez `force` vrátí 409 `open_bills` (otevřený účet po uzávěrce patří do další směny).
 * Idempotentní podle `uid`; číslo směny je souvislá řada podniku.
 */
export async function uzavriSmenu(teamId: number, userId: number, v: { day?: unknown; uid?: unknown; note?: unknown; countedCash?: unknown; force?: unknown }): Promise<ZVysledek | Chyba> {
  const uid = jeUuid(v.uid) ? v.uid : null;
  if (uid) {
    const [uz] = await sql`SELECT * FROM terminal_shifts WHERE team_id = ${teamId} AND uid = ${uid}::uuid` as any[];
    if (uz) return { ok: true, duplicate: true, shift: tvarZ(uz), report: uz.report as ReportSmeny, closing: predvyplneni(uz.report as ReportSmeny) };
  }
  const counted = v.countedCash == null || v.countedCash === '' ? null : Number(v.countedCash);
  if (counted != null && (!Number.isFinite(counted) || counted < 0 || counted > 10_000_000)) return { ok: false, status: 400, error: 'Částka není platná.' };
  // Souběžné Z reporty: report se počítá od posledního Z dne (`zaklad`). Vložení je podmíněné tím, že poslední Z dne je pořád ten samý, a číslo směny
  // je unikátní v podniku, takže ze dvou souběžných uzávěrek projde jedna; druhá report přepočítá od právě uzavřené směny (účet je nejvýš v jednom Z).
  let radek: any, report!: ReportSmeny, kdy = new Date();
  for (let pokus = 0; pokus < 3 && !radek; pokus++) {
    kdy = new Date();
    const r = await reportSmeny(teamId, v.day, kdy);
    report = r.report;
    if (report.open.count > 0 && v.force !== true) {
      return { ok: false, status: 409, code: 'open_bills', error: 'Na Terminálu jsou nezaplacené účty. Zavři je, nebo směnu uzavři i tak.' };
    }
    const zaklad = r.shiftNumber - 1;
    [radek] = await sql`
      INSERT INTO terminal_shifts (team_id, uid, number, day, from_at, closed_at, closed_by, note, counted_cash, report)
      SELECT ${teamId}::int, ${uid}::uuid, COALESCE(MAX(number), 0) + 1, ${report.day}::text, ${report.from}::timestamp, ${kdy.toISOString()}::timestamp, ${userId}::int,
             ${text(v.note, 200) || null}::text, ${counted}::numeric, ${JSON.stringify(report)}::jsonb
      FROM terminal_shifts WHERE team_id = ${teamId}
        AND (SELECT COALESCE(MAX(number), 0) FROM terminal_shifts WHERE team_id = ${teamId} AND day = ${report.day}::text) = ${zaklad}::int
      ON CONFLICT DO NOTHING RETURNING *` as any[];
    if (!radek && uid) { const [uz] = await sql`SELECT * FROM terminal_shifts WHERE team_id = ${teamId} AND uid = ${uid}::uuid` as any[]; if (uz) return { ok: true, duplicate: true, shift: tvarZ(uz), report: uz.report as ReportSmeny, closing: predvyplneni(uz.report as ReportSmeny) }; }
  }
  if (!radek) return { ok: false, status: 409, error: 'Směnu se nepodařilo uzavřít. Zkus to znovu.' };
  await audit(teamId, userId, 'terminal.z_report', 'terminal', Number(radek.id), `směna ${radek.number}, tržba ${report.total}`);
  return { ok: true, duplicate: false, shift: tvarZ(radek), report, closing: predvyplneni(report) };
}

/** Uzavřené směny obchodního dne (nejnovější první). */
export async function zavrenySmeny(teamId: number, den?: unknown): Promise<ZVysledek['shift'][]> {
  const rows = await sql`SELECT * FROM terminal_shifts WHERE team_id = ${teamId} AND day = ${platnyDen(den)} ORDER BY number DESC` as any[];
  return rows.map(tvarZ);
}

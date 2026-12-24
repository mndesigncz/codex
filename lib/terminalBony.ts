// Terminál — stanice (bar, kuchyň), odeslání bonů a fronta bonů pro obrazovku stanice (KDS).
//
// • Stanice podniku (`terminal_stations`); výchozí „Bar“ a „Kuchyň“ se založí při prvním čtení.
// • Stanice sekce menu: `menu_sections.terminal_station_id`; bez volby platí výchozí podle názvu sekce (`vychoziDruhStanice`).
// • Odeslání (`odesliUcet`) je JEDEN příkaz: položky se označí `sent_at` a vzniknou bony (jeden na stanici a chod) s kopií řádků.
//   Co je odeslané, se podruhé neodešle, takže opakování (dávka po výpadku) nic nezdvojí.
// • Stanice čte frontu (`bonyStanice`, polling s `since`) a odškrtává hotovo (`oznacBon`).

import { neon } from '@neondatabase/serverless';
import { audit } from './audit';
import { chodyKOdeslani, ucinnaStanice } from './terminalPravidla';
import { nactiUcet, type Chyba, type Ref, type UcetTvar } from './terminalUctyDb';

const sql = neon(process.env.DATABASE_URL!);

const iso = (v: unknown): string | null => {
  if (!v) return null;
  const s = v instanceof Date ? v.toISOString() : String(v);
  const d = new Date(v instanceof Date || /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export interface Stanice { id: number; name: string; kind: string | null; position: number; active: boolean }

/** Stanice podniku; když žádná není, založí „Bar“ a „Kuchyň“ (idempotentně). */
export async function stanice(teamId: number): Promise<Stanice[]> {
  let rows = await sql`SELECT id, name, kind, position, active FROM terminal_stations WHERE team_id = ${teamId} ORDER BY position, id` as any[];
  if (!rows.length) {
    await sql`
      INSERT INTO terminal_stations (team_id, name, kind, position) VALUES (${teamId}, 'Bar', 'bar', 0), (${teamId}, 'Kuchyň', 'kitchen', 1)
      ON CONFLICT DO NOTHING`;
    rows = await sql`SELECT id, name, kind, position, active FROM terminal_stations WHERE team_id = ${teamId} ORDER BY position, id` as any[];
  }
  return rows.map(r => ({ id: Number(r.id), name: String(r.name), kind: r.kind ?? null, position: Number(r.position) || 0, active: r.active !== false }));
}

export interface SekceStanice { id: number; title: string; boardId: number; stationId: number | null; effectiveStationId: number | null }

export async function sekceStanic(teamId: number, st?: Stanice[]): Promise<SekceStanice[]> {
  const stan = st ?? await stanice(teamId);
  const rows = await sql`
    SELECT s.id, s.title, s.board_id, s.terminal_station_id FROM menu_sections s
    JOIN menu_boards b ON b.id = s.board_id WHERE b.team_id = ${teamId} ORDER BY s.board_id, s.position, s.id` as any[];
  return rows.map(r => {
    const stationId = r.terminal_station_id != null ? Number(r.terminal_station_id) : null;
    return { id: Number(r.id), title: String(r.title), boardId: Number(r.board_id), stationId, effectiveStationId: ucinnaStanice({ title: String(r.title), stationId }, stan) };
  });
}

/**
 * Uloží stanice a přiřazení sekcí: `{ stations?: [{ id?, name, kind?, active? }] (pořadí = pořadí v poli), sections?: { "<sectionId>": stationId | null } }`.
 * Stanice, které nepřišly, se nemažou, jen vypnou (bony zůstanou v historii), když je u nich něco odeslané.
 */
export async function ulozStanice(teamId: number, userId: number, v: { stations?: unknown; sections?: unknown }): Promise<{ ok: true } | Chyba> {
  if (v.stations !== undefined) {
    if (!Array.isArray(v.stations)) return { ok: false, status: 400, error: 'Stanice musí být seznam.' };
    const vstup = (v.stations as any[]).slice(0, 12);
    const nazvy = vstup.map(x => String(x?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40));
    if (nazvy.some(n => !n)) return { ok: false, status: 400, error: 'Stanice musí mít název.' };
    if (new Set(nazvy.map(n => n.toLowerCase())).size !== nazvy.length) return { ok: false, status: 400, error: 'Dvě stanice nemůžou mít stejný název.' };
    const stare = await sql`SELECT id FROM terminal_stations WHERE team_id = ${teamId}` as any[];
    const zname = new Set(stare.map(r => Number(r.id)));
    const ponechat: number[] = [];
    for (let i = 0; i < vstup.length; i++) {
      const x = vstup[i]; const id = Number(x?.id);
      const druh = x?.kind === 'bar' || x?.kind === 'kitchen' ? x.kind : null;
      const aktivni = x?.active !== false;
      if (Number.isInteger(id) && zname.has(id)) {
        await sql`UPDATE terminal_stations SET name = ${nazvy[i]}, position = ${i}, active = ${aktivni}, kind = COALESCE(${druh}::text, kind) WHERE id = ${id} AND team_id = ${teamId}`;
        ponechat.push(id);
      } else {
        const [n] = await sql`INSERT INTO terminal_stations (team_id, name, kind, position, active) VALUES (${teamId}, ${nazvy[i]}, ${druh}, ${i}, ${aktivni}) ON CONFLICT DO NOTHING RETURNING id` as any[];
        if (n) ponechat.push(Number(n.id));
      }
    }
    for (const id of zname) {
      if (ponechat.includes(id)) continue;
      const [pouzita] = await sql`SELECT id FROM terminal_bons WHERE team_id = ${teamId} AND station_id = ${id} LIMIT 1` as any[];
      if (pouzita) await sql`UPDATE terminal_stations SET active = FALSE WHERE id = ${id} AND team_id = ${teamId}`;
      else {
        await sql`DELETE FROM terminal_stations WHERE id = ${id} AND team_id = ${teamId}`;
        await sql`UPDATE menu_sections SET terminal_station_id = NULL WHERE terminal_station_id = ${id} AND board_id IN (SELECT id FROM menu_boards WHERE team_id = ${teamId})`;
      }
    }
  }
  if (v.sections !== undefined) {
    if (!v.sections || typeof v.sections !== 'object' || Array.isArray(v.sections)) return { ok: false, status: 400, error: 'Přiřazení sekcí musí být objekt.' };
    const st = await sql`SELECT id FROM terminal_stations WHERE team_id = ${teamId} AND active = TRUE` as any[];
    const platne = new Set(st.map(r => Number(r.id)));
    for (const [k, val] of Object.entries(v.sections as Record<string, unknown>)) {
      const sid = Number(k);
      if (!Number.isInteger(sid)) continue;
      const stId = val === null || val === '' ? null : Number(val);
      if (stId != null && !platne.has(stId)) return { ok: false, status: 400, error: 'Stanice nenalezena.' };
      await sql`
        UPDATE menu_sections SET terminal_station_id = ${stId}
        WHERE id = ${sid} AND board_id IN (SELECT id FROM menu_boards WHERE team_id = ${teamId})`;
    }
  }
  await audit(teamId, userId, 'terminal.stanice_nastaveni', 'terminal', null, 'stanice a přiřazení sekcí');
  return { ok: true };
}

// ---- Bony ------------------------------------------------------------------------------

export interface BonPolozka { id: number; itemId: number | null; name: string; qty: number; modifiers: { id: number; name: string; price: number }[]; note: string | null; voided: boolean }
export interface Bon {
  id: number; billId: number; billName: string | null; tableId: number | null; tableName: string | null; waiter: string | null;
  stationId: number; course: string; sentAt: string | null; doneAt: string | null; doneBy: string | null; cancelled: boolean;
  items: BonPolozka[];
}

async function nactiBony(teamId: number, where: 'ids' | 'station', arg: { ids?: number[]; stationId?: number; status?: string; since?: string | null; hodinHotovych?: number }): Promise<Bon[]> {
  const rows = where === 'ids'
    ? await sql`
        SELECT bo.*, b.name AS bill_name, b.table_id, ct.name AS table_name, u.name AS waiter, d.name AS done_name
        FROM terminal_bons bo JOIN terminal_bills b ON b.id = bo.bill_id AND b.team_id = bo.team_id
        LEFT JOIN client_tables ct ON ct.id = b.table_id AND ct.team_id = b.team_id
        LEFT JOIN users u ON u.id = COALESCE(b.waiter_id, b.opened_by) LEFT JOIN users d ON d.id = bo.done_by
        WHERE bo.team_id = ${teamId} AND bo.id = ANY(${arg.ids ?? []}::int[]) ORDER BY bo.sent_at, bo.id` as any[]
    : await sql`
        SELECT bo.*, b.name AS bill_name, b.table_id, ct.name AS table_name, u.name AS waiter, d.name AS done_name
        FROM terminal_bons bo JOIN terminal_bills b ON b.id = bo.bill_id AND b.team_id = bo.team_id
        LEFT JOIN client_tables ct ON ct.id = b.table_id AND ct.team_id = b.team_id
        LEFT JOIN users u ON u.id = COALESCE(b.waiter_id, b.opened_by) LEFT JOIN users d ON d.id = bo.done_by
        WHERE bo.team_id = ${teamId} AND bo.station_id = ${arg.stationId ?? 0}
          AND (${arg.status ?? 'pending'}::text = 'all'
               OR (${arg.status ?? 'pending'}::text = 'pending' AND bo.done_at IS NULL)
               OR (${arg.status ?? 'pending'}::text = 'done' AND bo.done_at IS NOT NULL AND bo.done_at > NOW() - (${arg.hodinHotovych ?? 8}::int * INTERVAL '1 hour')))
          AND (${arg.since ?? null}::timestamp IS NULL OR GREATEST(bo.sent_at, COALESCE(bo.done_at, bo.sent_at)) > ${arg.since ?? null}::timestamp)
          AND bo.sent_at > NOW() - INTERVAL '3 days'
        ORDER BY bo.sent_at, bo.id LIMIT 200` as any[];
  if (!rows.length) return [];
  const ids = rows.map(r => Number(r.id));
  const polozky = await sql`SELECT * FROM terminal_bon_items WHERE team_id = ${teamId} AND bon_id = ANY(${ids}::int[]) ORDER BY id` as any[];
  const poBonu = new Map<number, BonPolozka[]>();
  for (const p of polozky) {
    (poBonu.get(Number(p.bon_id)) ?? poBonu.set(Number(p.bon_id), []).get(Number(p.bon_id))!).push({
      id: Number(p.id), itemId: p.item_id != null ? Number(p.item_id) : null, name: String(p.name), qty: Number(p.qty) || 0,
      modifiers: Array.isArray(p.modifiers) ? p.modifiers.map((m: any) => ({ id: Number(m.id), name: String(m.name), price: Number(m.price) || 0 })) : [],
      note: p.note ?? null, voided: p.voided === true,
    });
  }
  return rows.map(r => {
    const items = poBonu.get(Number(r.id)) ?? [];
    return {
      id: Number(r.id), billId: Number(r.bill_id), billName: r.bill_name ?? null, tableId: r.table_id != null ? Number(r.table_id) : null, tableName: r.table_name ?? null,
      waiter: r.waiter ?? null, stationId: Number(r.station_id), course: String(r.course ?? '1'), sentAt: iso(r.sent_at), doneAt: iso(r.done_at), doneBy: r.done_name ?? null,
      cancelled: items.length > 0 && items.every(i => i.voided), items,
    };
  });
}

export interface VysledekOdeslani { ok: true; bill: UcetTvar; bons: Bon[]; sent: number }

/**
 * Odešle neodeslané položky účtu na stanice. `course`: bez volby 1. chod, položky bez chodu a „s sebou“; `2` / `3` čekající chod; `all` vše.
 * Jeden příkaz = atomické (položka se odešle nejvýš jednou, i při souběhu dvou tabletů).
 */
export async function odesliUcet(teamId: number, userId: number, ref: Ref, v: { course?: unknown }): Promise<VysledekOdeslani | Chyba> {
  const ch = chodyKOdeslani(v.course);
  if (!ch.ok) return { ok: false, status: 400, error: ch.error };
  const bill = await nactiUcet(teamId, ref);
  if (!bill) return { ok: false, status: 404, error: 'Účet nenalezen.' };
  if (bill.status !== 'open') return { ok: false, status: 409, error: 'Účet už není otevřený.' };
  const st = await stanice(teamId);
  const aktivni = st.filter(s => s.active);
  if (!aktivni.length) return { ok: false, status: 409, error: 'Není nastavená žádná stanice. Přidej bar nebo kuchyň v nastavení Terminálu.' };
  const sekce = await sekceStanic(teamId, st);
  const mapSekce = sekce.filter(s => s.effectiveStationId != null);
  const zaloha = aktivni[0].id;
  const billId = bill.id;
  const rows = await sql`
    WITH mapa AS (SELECT x.section_id, x.station_id FROM unnest(${mapSekce.map(s => s.id)}::int[], ${mapSekce.map(s => s.effectiveStationId as number)}::int[]) AS x(section_id, station_id)),
    claimed AS (
      UPDATE terminal_bill_items i SET sent_at = NOW()
      WHERE i.team_id = ${teamId} AND i.bill_id = ${billId} AND i.status = 'active' AND i.sent_at IS NULL
        AND COALESCE(i.course, '1') = ANY(${ch.chody}::text[])
        AND EXISTS (SELECT 1 FROM terminal_bills WHERE id = ${billId} AND team_id = ${teamId} AND status = 'open')
      RETURNING i.id, i.menu_item_id, i.name, i.qty, i.modifiers, i.note, COALESCE(i.course, '1') AS course),
    sta AS (
      SELECT c.*, COALESCE(m.station_id, ${zaloha}::int) AS station_id
      FROM claimed c LEFT JOIN menu_items mi ON mi.id = c.menu_item_id LEFT JOIN mapa m ON m.section_id = mi.section_id),
    nb AS (
      INSERT INTO terminal_bons (team_id, bill_id, station_id, course, sent_by)
      SELECT ${teamId}::int, ${billId}::int, station_id, course, ${userId}::int FROM sta GROUP BY station_id, course
      RETURNING id, station_id, course)
    INSERT INTO terminal_bon_items (team_id, bon_id, item_id, name, qty, modifiers, note)
    SELECT ${teamId}::int, nb.id, sta.id, sta.name, sta.qty, sta.modifiers, sta.note FROM sta JOIN nb ON nb.station_id = sta.station_id AND nb.course = sta.course
    RETURNING bon_id, item_id` as any[];
  const bonIds = Array.from(new Set(rows.map(r => Number(r.bon_id))));
  const bons = bonIds.length ? await nactiBony(teamId, 'ids', { ids: bonIds }) : [];
  if (rows.length) await audit(teamId, userId, 'terminal.odeslano', 'terminal_bill', billId, `${rows.length} řádků, ${bons.length} bonů`);
  return { ok: true, bill: (await nactiUcet(teamId, { id: billId }))!, bons, sent: rows.length };
}

/**
 * N18 (rozhodnuto 2026-12-24): zaplacením se neodeslané položky SAMY odešlou na stanice — bon vznikne, bar a kuchyň
 * se o objednávce dozví, žádné okno ani potvrzení navíc. Volá se těsně před `zaplatUcet` (odeslání potřebuje otevřený
 * účet a verzi účtu nemění, takže kontrola verze v platbě platí dál). Platbu nikdy neblokuje: podnik bez stanic,
 * účet bez neodeslaných položek ani výpadek odeslání ji nezastaví — vrací jen počet odeslaných řádků.
 */
export async function odesliPredPlatbou(teamId: number, userId: number, ref: Ref): Promise<number> {
  try {
    const r = await odesliUcet(teamId, userId, ref, { course: 'all' });
    return r.ok ? r.sent : 0;
  } catch {
    return 0;
  }
}

/** Fronta bonů stanice. `status`: `pending` (výchozí), `done` (hotové za posledních 8 h) nebo `all`; `since` = jen to, co se od té doby změnilo. */
export async function bonyStanice(teamId: number, stationId: number, o: { status?: string; since?: string | null }): Promise<{ ok: true; station: Stanice; bons: Bon[]; serverTime: string; pending: number } | Chyba> {
  const st = (await stanice(teamId)).find(s => s.id === stationId);
  if (!st) return { ok: false, status: 404, error: 'Stanice nenalezena.' };
  const status = o.status === 'done' || o.status === 'all' ? o.status : 'pending';
  const since = o.since && !Number.isNaN(new Date(o.since).getTime()) ? new Date(o.since).toISOString() : null;
  const serverTime = new Date().toISOString();
  const bons = await nactiBony(teamId, 'station', { stationId, status, since });
  const [p] = await sql`SELECT COUNT(*)::int AS n FROM terminal_bons WHERE team_id = ${teamId} AND station_id = ${stationId} AND done_at IS NULL AND sent_at > NOW() - INTERVAL '3 days'` as any[];
  return { ok: true, station: st, bons: status === 'pending' ? bons.filter(b => !b.cancelled) : bons, serverTime, pending: Number(p?.n) || 0 };
}

/** Odškrtne bon jako hotový (`done: true`), nebo ho vrátí do fronty (`done: false`). Opakování nic nemění. */
export async function oznacBon(teamId: number, userId: number, bonId: number, done: boolean): Promise<{ ok: true; bon: Bon } | Chyba> {
  if (!Number.isInteger(bonId) || bonId <= 0) return { ok: false, status: 404, error: 'Bon nenalezen.' };
  const rows = await sql`
    UPDATE terminal_bons SET done_at = CASE WHEN ${done}::boolean THEN COALESCE(done_at, NOW()) ELSE NULL END, done_by = CASE WHEN ${done}::boolean THEN COALESCE(done_by, ${userId}::int) ELSE NULL END
    WHERE id = ${bonId} AND team_id = ${teamId} RETURNING id` as any[];
  if (!rows.length) return { ok: false, status: 404, error: 'Bon nenalezen.' };
  const [bon] = await nactiBony(teamId, 'ids', { ids: [bonId] });
  return { ok: true, bon };
}


// Terminál — místnosti a plán stolů (F5): čtení pro tablet a hromadné uložení editoru plánu.
// Stoly jsou `client_tables` (sdílené s rezervacemi a hostovským menu); Terminál k nim přidává místnost, tvar a spojování účtů.

import { randomBytes } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { audit } from './audit';
import { normalizePlan, type FloorPlan } from './floorplan';
import { formaStolu, mapShapeZFormy, normalizujStul, type FormaStolu, type StulVstup } from './terminalPlan';
import type { Chyba } from './terminalUctyDb';

const sql = neon(process.env.DATABASE_URL!);

export interface Mistnost { id: number; name: string; position: number; plan: FloorPlan | null }
export interface StulPlanu {
  id: number; name: string; seats: number; roomId: number | null; form: FormaStolu;
  mapX: number | null; mapY: number | null; mapW: number | null; mapH: number | null; rot: number; active: boolean; tileOrder: number | null;
}

const tokenStolu = () => randomBytes(8).toString('base64url').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10).padEnd(10, 'X');
const n = (v: unknown): number | null => (v == null ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export async function mistnosti(teamId: number): Promise<Mistnost[]> {
  const rows = await sql`SELECT id, name, position, plan FROM terminal_rooms WHERE team_id = ${teamId} ORDER BY position, id` as any[];
  return rows.map(r => ({ id: Number(r.id), name: String(r.name), position: Number(r.position) || 0, plan: r.plan ? normalizePlan(r.plan) : null }));
}

export async function planPodniku(teamId: number): Promise<{ rooms: Mistnost[]; tables: StulPlanu[] }> {
  const [rooms, rows] = await Promise.all([
    mistnosti(teamId),
    sql`SELECT id, name, seats, room_id, terminal_form, map_x, map_y, map_w, map_h, map_shape, map_rot, active, tile_order FROM client_tables WHERE team_id = ${teamId} ORDER BY position, id` as Promise<any[]>,
  ]);
  return {
    rooms,
    tables: rows.map(t => ({
      id: Number(t.id), name: String(t.name), seats: Number(t.seats) || 0, roomId: t.room_id != null ? Number(t.room_id) : null,
      form: formaStolu(t.terminal_form, t.map_shape, Number(t.seats) || 0), mapX: n(t.map_x), mapY: n(t.map_y), mapW: n(t.map_w), mapH: n(t.map_h),
      rot: Number(t.map_rot) || 0, active: t.active !== false, tileOrder: t.tile_order != null ? Number(t.tile_order) : null,
    })),
  };
}

/**
 * Hromadné uložení editoru plánu: `{ rooms?: [{ id?, key?, name, plan? }] (pořadí = pořadí v poli), tables?: [{ id?, name, seats, roomId | roomKey, form, x, y, w, h, rot, active }] }`.
 * Místnosti, které v `rooms` nepřišly, se smažou (jejich stoly zůstanou bez místnosti); stoly se nikdy nemažou, jen vypnou (`active: false`),
 * protože se na ně odkazují účty a rezervace. `key` u nové místnosti dovolí odkázat se na ni ze stolu (`roomKey`) ještě před vznikem id.
 */
export async function ulozPlan(teamId: number, userId: number, v: { rooms?: unknown; tables?: unknown }): Promise<{ ok: true; saved: { rooms: number; tables: number } } | Chyba> {
  if (v.rooms !== undefined && !Array.isArray(v.rooms)) return { ok: false, status: 400, error: 'Místnosti musí být seznam.' };
  if (v.tables !== undefined && !Array.isArray(v.tables)) return { ok: false, status: 400, error: 'Stoly musí být seznam.' };
  const mistVstup = ((v.rooms as any[] | undefined) ?? []).slice(0, 20);
  const stolyVstup = ((v.tables as any[] | undefined) ?? []).slice(0, 200);
  const nazvyMistnosti = mistVstup.map(r => String(r?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40));
  if (nazvyMistnosti.some(x => !x)) return { ok: false, status: 400, error: 'Místnost potřebuje jméno.' };
  const stoly: StulVstup[] = [];
  const klice: (string | null)[] = [];
  for (const raw of stolyVstup) {
    const s = normalizujStul(raw);
    if (!s.ok) return { ok: false, status: 400, error: s.error };
    stoly.push(s.stul); klice.push(raw?.roomKey != null ? String(raw.roomKey) : null);
  }

  // Místnosti: nové se založí, staré přejmenují a seřadí, chybějící smažou.
  let idMistnosti = new Map<string, number>(); const platneMistnosti = new Set<number>();
  if (v.rooms !== undefined) {
    const stare = await sql`SELECT id FROM terminal_rooms WHERE team_id = ${teamId}` as any[];
    const zname = new Set(stare.map(r => Number(r.id)));
    const ponechat: number[] = [];
    for (let i = 0; i < mistVstup.length; i++) {
      const r = mistVstup[i]; const id = Number(r?.id);
      const plan = r?.plan ? JSON.stringify(normalizePlan(r.plan)) : null;
      let finalId: number;
      if (Number.isInteger(id) && zname.has(id)) {
        await sql`UPDATE terminal_rooms SET name = ${nazvyMistnosti[i]}, position = ${i}, plan = CASE WHEN ${r?.plan !== undefined}::boolean THEN ${plan}::jsonb ELSE plan END WHERE id = ${id} AND team_id = ${teamId}`;
        finalId = id;
      } else {
        const [nova] = await sql`INSERT INTO terminal_rooms (team_id, name, position, plan) VALUES (${teamId}, ${nazvyMistnosti[i]}, ${i}, ${plan}::jsonb) RETURNING id` as any[];
        finalId = Number(nova.id);
      }
      ponechat.push(finalId); platneMistnosti.add(finalId);
      if (r?.key != null) idMistnosti.set(String(r.key), finalId);
    }
    for (const id of zname) if (!ponechat.includes(id)) {
      await sql`UPDATE client_tables SET room_id = NULL WHERE team_id = ${teamId} AND room_id = ${id}`;
      await sql`DELETE FROM terminal_rooms WHERE id = ${id} AND team_id = ${teamId}`;
    }
  } else {
    for (const r of await mistnosti(teamId)) platneMistnosti.add(r.id);
  }

  let ulozeno = 0;
  const [{ pocet }] = await sql`SELECT COUNT(*)::int AS pocet FROM client_tables WHERE team_id = ${teamId}` as any[];
  let poradi = Number(pocet) || 0;
  for (let i = 0; i < stoly.length; i++) {
    const s = stoly[i];
    const roomId = klice[i] != null && idMistnosti.has(klice[i]!) ? idMistnosti.get(klice[i]!)! : (s.roomId != null && platneMistnosti.has(s.roomId) ? s.roomId : null);
    const mapShape = mapShapeZFormy(s.form);
    if (s.id != null) {
      const rows = await sql`
        UPDATE client_tables SET
          name = CASE WHEN ${s.name}::text <> '' THEN ${s.name}::text ELSE name END, seats = ${s.seats}, room_id = ${roomId}, terminal_form = ${s.form}, map_shape = ${mapShape},
          map_x = ${s.x}, map_y = ${s.y}, map_w = ${s.w}, map_h = ${s.h}, map_rot = ${s.rot}, active = ${s.active},
          tile_order = CASE WHEN ${s.tileOrder !== undefined}::boolean THEN ${s.tileOrder ?? null}::int ELSE tile_order END
        WHERE id = ${s.id} AND team_id = ${teamId} RETURNING id` as any[];
      if (!rows.length) return { ok: false, status: 404, error: 'Stůl nenalezen.' };
    } else {
      await sql`
        INSERT INTO client_tables (team_id, name, seats, position, token, room_id, terminal_form, map_shape, map_x, map_y, map_w, map_h, map_rot, active, tile_order)
        VALUES (${teamId}, ${s.name}, ${s.seats}, ${poradi++}, ${tokenStolu()}, ${roomId}, ${s.form}, ${mapShape}, ${s.x}, ${s.y}, ${s.w}, ${s.h}, ${s.rot}, ${s.active}, ${s.tileOrder ?? null}::int)`;
    }
    ulozeno++;
  }
  await audit(teamId, userId, 'terminal.plan_stolu', 'terminal', null, `${mistVstup.length} místností, ${ulozeno} stolů`);
  return { ok: true, saved: { rooms: v.rooms !== undefined ? mistVstup.length : 0, tables: ulozeno } };
}

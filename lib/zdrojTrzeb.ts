// Zdroj tržeb podniku (databázová část). Pravidla: lib/zdrojTrzebPravidla.ts.
//
// Konzumenti tržeb (uzávěrka, živé tržby, přehledy, marže, digest, export pro
// účetní) se dřív ptali jen „je pokladna partnera připojená?". Teď se ptají
// `pripojeniTrzeb`: vrátí zdroj, připojení partnera (jen když je zdrojem
// partner) a `ma` = existuje odkud brát tržby ze zrcadla pos_bills.

import { neon } from '@neondatabase/serverless';
import { getConnection, type PosConnection } from './storyous';
import { rozhodniZdroj, type ZdrojTrzeb } from './zdrojTrzebPravidla';

export { rozhodniZdroj, normalizujPosMode, POS_MODY } from './zdrojTrzebPravidla';
export type { ZdrojTrzeb, PosMode } from './zdrojTrzebPravidla';

const sql = neon(process.env.DATABASE_URL!);

/** Zdroj tržeb podniku. Při chybě databáze (před migrací) se chová jako dřív: partner, když existuje připojení. */
export async function zdrojTrzeb(teamId: number): Promise<ZdrojTrzeb> {
  try {
    const [r] = await sql`
      SELECT t.pos_mode, EXISTS (SELECT 1 FROM pos_connections p WHERE p.team_id = t.id) AS ma_pripojeni
      FROM teams t WHERE t.id = ${teamId}`;
    if (!r) return 'none';
    return rozhodniZdroj(r.pos_mode, !!r.ma_pripojeni);
  } catch {
    try {
      const [p] = await sql`SELECT 1 AS x FROM pos_connections WHERE team_id = ${teamId}`;
      return p ? 'partner' : 'none';
    } catch { return 'none'; }
  }
}

export interface PripojeniTrzeb {
  zdroj: ZdrojTrzeb;
  /** Připojení k pokladně partnera — jen když je partner zdrojem tržeb. */
  conn: PosConnection | null;
  /** Je odkud číst tržby (Terminál, nebo připojený partner). */
  ma: boolean;
}

export async function pripojeniTrzeb(teamId: number): Promise<PripojeniTrzeb> {
  const zdroj = await zdrojTrzeb(teamId);
  const conn = zdroj === 'partner' ? await getConnection(teamId) : null;
  return { zdroj, conn, ma: zdroj === 'terminal' || !!conn };
}

/** Okno, kdy tržby psal Terminál ([od, do), do = null znamená dosud). Před migrací nebo bez přepnutí na Terminál: bez okna. */
export async function oknoTerminalu(teamId: number): Promise<{ od: Date | null; do: Date | null }> {
  try {
    const [r] = await sql`
      SELECT (EXTRACT(EPOCH FROM terminal_from) * 1000)::bigint AS od, (EXTRACT(EPOCH FROM terminal_to) * 1000)::bigint AS do
      FROM teams WHERE id = ${teamId}`;
    return { od: r?.od != null ? new Date(Number(r.od)) : null, do: r?.do != null ? new Date(Number(r.do)) : null };
  } catch { return { od: null, do: null }; }
}

/** Týmy, jejichž tržby píše Terminál (cron a odpis skladu). */
export async function tymyTerminalu(): Promise<number[]> {
  try {
    const rows = await sql`SELECT id FROM teams WHERE pos_mode = 'terminal'`;
    return (rows as any[]).map(r => Number(r.id));
  } catch { return []; }
}

// Mzdy podniku za období na serveru — stejná funkce a stejné vstupy jako widgety Docházky.
//
// Finance a Přehled organizace dřív sčítaly jen hodiny × sazba (lib/wages), Docházka
// (Mzdy za období, Souhrn hodin) k tomu přičítá příplatky za víkend, noc a svátek
// a prémie a srážky. Majitel tak měl za stejný měsíc dvě různá „mzdy". Tady se ze
// stejných tabulek složí přesně to, co Docházce posílá /api/attendance a /api/payroll,
// a spočítá to `mzdyZaObdobi` (lib/dochazkaPrehled) — jedno číslo pro celou aplikaci.

import { neon } from '@neondatabase/serverless';
import {
  mzdyZaObdobi, normalizujPravidlaPriplatku, priplatkyVypnute, zaznamyVRozmezi,
  type MzdyObdobi, type UpravaMzdy, type ZaznamDochazky,
} from './dochazkaPrehled';

const sql = neon(process.env.DATABASE_URL!);

/** Čas z databáze ve tvaru, v jakém ho dostane prohlížeč z JSON odpovědi (Date → ISO). */
const jakoJson = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

/**
 * Mzdy za dny `od`–`doD` (pražský den příchodu, „RRRR-MM-DD", oba včetně): mzda z hodin
 * + příplatky podle pravidel podniku + prémie a srážky. `ted` = čas, ke kterému se počítá
 * běžící směna.
 */
export async function mzdyPodnikuZaObdobi(teamId: number, od: string, doD: string, ted = Date.now()): Promise<MzdyObdobi> {
  let radky: any[];
  try {
    radky = await sql`
      SELECT te.id, te.employee_id, te.clock_in, te.clock_out, te.source, te.break_after
      FROM time_entries te
      WHERE te.team_id = ${teamId}
        AND to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') >= ${od}
        AND to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') <= ${doD}` as any[];
  } catch {
    // Sloupec break_after ještě není (migrace): záznamy bez návaznosti pauz, jako /api/attendance.
    radky = await sql`
      SELECT te.id, te.employee_id, te.clock_in, te.clock_out, te.source
      FROM time_entries te
      WHERE te.team_id = ${teamId}
        AND to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') >= ${od}
        AND to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') <= ${doD}` as any[];
  }
  const entries: ZaznamDochazky[] = radky.map(r => ({
    id: r.id, employeeId: r.employee_id, clockIn: jakoJson(r.clock_in) ?? '', clockOut: jakoJson(r.clock_out),
    source: r.source ?? undefined, breakAfter: r.break_after ?? null,
  }));

  // Sazby a jména jako roster Docházky: člen podniku má sazbu z členství, jinak ze zrcadla
  // (jen když zrcadlo ukazuje sem). Kdo v podniku není, sazbu nemá a do mezd se nepočítá.
  const sazby = new Map<string, number>();
  const lide = new Map<string, { jmeno: string; avatar: string | null }>();
  const roster = await sql`
    SELECT u.id, u.name, u.avatar,
           CASE WHEN m.user_id IS NOT NULL THEN COALESCE(m.hourly_rate, 0) ELSE COALESCE(u.hourly_rate, 0) END AS sazba
    FROM users u LEFT JOIN team_members m ON m.user_id = u.id AND m.team_id = ${teamId}
    WHERE m.user_id IS NOT NULL OR u.team_id = ${teamId}` as any[];
  for (const r of roster) {
    lide.set(String(r.id), { jmeno: String(r.name ?? ''), avatar: r.avatar ?? null });
    const s = Number(r.sazba);
    if (Number.isFinite(s) && s > 0) sazby.set(String(r.id), s);
  }

  let upravy: UpravaMzdy[] = [];
  try {
    upravy = (await sql`
      SELECT id, user_id, day, amount, note, source FROM wage_adjustments
      WHERE team_id = ${teamId} AND day >= ${od} AND day <= ${doD}` as any[])
      .map(r => ({ id: r.id, userId: r.user_id, day: String(r.day), amount: Number(r.amount) || 0, note: r.note ?? null, source: r.source ?? null })) as UpravaMzdy[];
  } catch { /* wage_adjustments ještě nejsou (migrace) */ }

  let priplatky = null;
  try {
    const [t] = await sql`SELECT pay_rules FROM teams WHERE id = ${teamId}` as any[];
    const p = normalizujPravidlaPriplatku(t?.pay_rules && typeof t.pay_rules === 'object' ? t.pay_rules : {});
    priplatky = priplatkyVypnute(p) ? null : p;
  } catch { /* sloupec před migrací: bez příplatků, jako Docházka bez pravidel */ }

  return mzdyZaObdobi(zaznamyVRozmezi(entries, od, doD), ted, sazby, upravy, { priplatky, lide });
}

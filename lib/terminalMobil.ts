// Terminál z mobilu (kolo 5–6): kdo je na směně, smí vzít svůj telefon a přihlásit se do
// stejného Terminálu jako tablet — platí pro zaměstnance i vedení (kolo 6). Dvě podmínky,
// které musí platit zároveň:
//   1. je právě na směně (odpíchnutý příchod, žádný odchod),
//   2. podnik má Terminál zapnutý jako zdroj tržeb (jinak by se tržby počítaly dvakrát).
// (Oprávnění `terminal.prodavat` už nerozhoduje — nárok má každý na směně, viz terminalMobilPravidla.ts.)
//
// Rozhodnutí je čistá funkce (testovatelná bez DB, viz scripts/testy/terminal-mobil.ts);
// zjišťování vstupů (DB, zdrojTrzeb) je samostatná I/O obálka kolem ní.

import { neon } from '@neondatabase/serverless';
import { zdrojTrzeb } from './zdrojTrzeb';
import { rozhodniSmi, type DuvodNesmi, type VysledekSmi } from './terminalMobilPravidla';

export { rozhodniSmi, type DuvodNesmi, type VysledekSmi };

const sql = neon(process.env.DATABASE_URL!);

/** Je `userId` právě teď na směně v podniku `teamId`? Stejná podmínka jako u sdíleného tabletu (lib/kioskActing.ts). */
export async function jeNaSmene(userId: number, teamId: number): Promise<boolean> {
  try {
    const [row] = await sql`
      SELECT 1 AS ok FROM time_entries te
      WHERE te.employee_id = ${userId} AND te.clock_out IS NULL
        AND (te.team_id = ${teamId} OR te.team_id IS NULL)
      LIMIT 1`;
    return !!row;
  } catch {
    return false;
  }
}

/**
 * Smí `meId` (zaměstnanec i vedení) na Terminál z vlastního mobilu v podniku `teamId`?
 * Chyba při zjišťování kteréhokoli ze vstupů se chová jako „ne" (nikdy se nepovolí naslibo).
 */
export async function smiNaTerminalMobil(meId: number, teamId: number | null): Promise<VysledekSmi> {
  if (!Number.isFinite(meId) || !teamId) return { ok: false, duvod: 'mimo-smenu' };
  const [naSmene, zdroj] = await Promise.all([
    jeNaSmene(meId, teamId),
    zdrojTrzeb(teamId).catch(() => 'none' as const),
  ]);
  return rozhodniSmi(naSmene, zdroj === 'terminal');
}

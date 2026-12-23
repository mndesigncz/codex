// Terminál z mobilu (kolo 5–6): kdo je na směně, smí vzít svůj telefon a přihlásit se do
// stejného Terminálu jako tablet — platí pro zaměstnance i vedení (kolo 6). Dvě podmínky,
// které musí platit zároveň:
//   1. je právě na směně (odpíchnutý příchod, žádný odchod),
//   2. podnik má Terminál zapnutý jako zdroj tržeb (jinak by se tržby počítaly dvakrát).
// (Oprávnění `terminal.prodavat` už nerozhoduje — nárok má každý na směně, viz terminalMobilPravidla.ts.)
//
// Rozhodnutí je čistá funkce (testovatelná bez DB, viz scripts/testy/terminal-mobil.ts);
// zjišťování vstupů (DB, zdrojTrzeb) je samostatná I/O obálka kolem ní.

import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { pozaduj, jeOdpoved, type Kontext } from './opravneniDb';
import { zdrojTrzeb } from './zdrojTrzeb';
import { rozhodniSmi, pristupTerminalu, PRAVO_NA_SMENE, type DuvodNesmi, type VysledekSmi } from './terminalMobilPravidla';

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

/**
 * Brána rout Terminálu: jako `pozaduj`, jen prodej dostane na směně každý bez ohledu na roli (Martin 2026-12-22:
 * „jediné pravidlo je, že musí být na směně"). Bez ní Kuchař, Skladník nebo Účetní Terminál otevřeli, ale server
 * jim každý účet odmítl. Přidává se jediné oprávnění a jen do kopie role — ta z `roleClena` je sdílená v cache.
 */
export async function pozadujTerminal(klic: string | string[]): Promise<Kontext | NextResponse> {
  const c = await pozaduj(null);
  if (jeOdpoved(c)) return c;
  const pristup = pristupTerminalu(c.role.opravneni, Array.isArray(klic) ? klic : [klic]);
  if (pristup === 'ano') return c;
  if (pristup === 'overSmenu' && (await smiNaTerminalMobil(c.meId, c.teamId)).ok) {
    return { ...c, role: { ...c.role, opravneni: new Set([...c.role.opravneni, PRAVO_NA_SMENE]) } };
  }
  return NextResponse.json({ error: 'Na tohle nemáš v tomto podniku oprávnění.' }, { status: 403 });
}

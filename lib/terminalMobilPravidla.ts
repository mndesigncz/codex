// Terminál z mobilu zaměstnance (kolo 4) — čisté rozhodnutí, žádná DB (viz lib/terminalMobil.ts pro I/O obálku).
// Nárok má každý zaměstnanec, jediné podmínky jsou „je na směně" a „podnik má Terminál zapnutý jako zdroj
// tržeb" (kolo 5, Martin 2026-12-22: zrušeno oprávnění terminal.prodavat — rovný nárok pro každého na směně).

export type DuvodNesmi = 'mimo-smenu' | 'terminal-vypnuty';
export type VysledekSmi = { ok: true } | { ok: false; duvod: DuvodNesmi };

/** Oprávnění, které na směně dostane každý (žádné jiné: pokladna, ceny ani nastavení se směnou neodemykají). */
export const PRAVO_NA_SMENE = 'terminal.prodavat';

/** Smí na routu, která chce kterýkoli z `klice`? `overSmenu` = role ho nemá, ale na směně by ho dostal. */
export function pristupTerminalu(opravneni: { has(k: string): boolean }, klice: readonly string[]): 'ano' | 'overSmenu' | 'ne' {
  if (klice.some(k => opravneni.has(k))) return 'ano';
  return klice.includes(PRAVO_NA_SMENE) ? 'overSmenu' : 'ne';
}

/** Čisté rozhodnutí ze dvou booleanů — žádná DB, žádné async. */
export function rozhodniSmi(naSmene: boolean, terminalZapnuty: boolean): VysledekSmi {
  if (!naSmene) return { ok: false, duvod: 'mimo-smenu' };
  if (!terminalZapnuty) return { ok: false, duvod: 'terminal-vypnuty' };
  return { ok: true };
}

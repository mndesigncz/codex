// Terminál z mobilu zaměstnance (kolo 4) — čisté rozhodnutí, žádná DB (viz lib/terminalMobil.ts pro I/O obálku).
// Nárok má každý zaměstnanec, jediné podmínky jsou „je na směně" a „podnik má Terminál zapnutý jako zdroj
// tržeb" (kolo 5, Martin 2026-12-22: zrušeno oprávnění terminal.prodavat — rovný nárok pro každého na směně).

export type DuvodNesmi = 'mimo-smenu' | 'terminal-vypnuty';
export type VysledekSmi = { ok: true } | { ok: false; duvod: DuvodNesmi };

/** Čisté rozhodnutí ze dvou booleanů — žádná DB, žádné async. */
export function rozhodniSmi(naSmene: boolean, terminalZapnuty: boolean): VysledekSmi {
  if (!naSmene) return { ok: false, duvod: 'mimo-smenu' };
  if (!terminalZapnuty) return { ok: false, duvod: 'terminal-vypnuty' };
  return { ok: true };
}

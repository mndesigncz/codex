// Terminál z mobilu zaměstnance (kolo 4) — čisté rozhodnutí, žádná DB (viz lib/terminalMobil.ts pro I/O obálku).

export type DuvodNesmi = 'mimo-smenu' | 'bez-opravneni' | 'terminal-vypnuty';
export type VysledekSmi = { ok: true } | { ok: false; duvod: DuvodNesmi };

/** Čisté rozhodnutí ze tří booleanů — žádná DB, žádné async. */
export function rozhodniSmi(naSmene: boolean, maOpravneni: boolean, terminalZapnuty: boolean): VysledekSmi {
  if (!naSmene) return { ok: false, duvod: 'mimo-smenu' };
  if (!maOpravneni) return { ok: false, duvod: 'bez-opravneni' };
  if (!terminalZapnuty) return { ok: false, duvod: 'terminal-vypnuty' };
  return { ok: true };
}

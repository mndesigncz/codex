// Terminál: drobnosti kreslení sdílené obrazovkami (barvy dlaždic z tokenů, názvy způsobů platby).

/** Barva dlaždice z menu je token z palety, ne CSS (lib/terminalMenuDb.cistaBarva); neznámý token barvu nemá. */
const BARVY: Record<string, string> = {
  accent: 'var(--lime)', ok: 'var(--ok-ink)', wait: 'var(--wait-ink)', bad: 'var(--bad-ink)', info: 'var(--info-ink)', muted: 'var(--muted-ink)', ink: 'var(--ink)',
};

export function barvaDlazdice(token: string | null | undefined): string | null {
  return token ? BARVY[token] ?? null : null;
}

/** Nejstarší stůl bez hnutí: po tolika minutách se otevřený stůl ukáže jako „dlouho sedí". */
export const DLOUHO_SEDI_MIN = 120;

/** Podržení dlaždice, které otevře rychlou úpravu (ms). */
export const DLOUHY_STISK_MS = 450;

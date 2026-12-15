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

/**
 * Barva kategorie z řady `cat-1..6` (tokeny v globals.css, ne nová paleta): kategorie podle pořadí, položka si může
 * vybrat vlastní barvu z menu (token stavové barvy se mapuje na nejbližší odstín řady). Neutrální položka vrací null.
 */
const TOKEN_NA_KATEGORII: Record<string, number | null> = { accent: 1, info: 2, wait: 4, ok: 5, bad: 6, muted: null, ink: null };

export function cisloBarvy(poradi: number, token?: string | null): number | null {
  if (token && token in TOKEN_NA_KATEGORII) return TOKEN_NA_KATEGORII[token];
  return (((poradi % 6) + 6) % 6) + 1;
}

/** Ikona způsobu platby (F7). */
export const IKONA_METODY: Record<string, string> = { cash: 'coins', qr: 'qr', voucher: 'tag', transfer: 'send', other: 'more' };

/** Bankovky na dlaždicích „Přijato od hosta" (CZK); jiná měna dostane jen „Přesně" a klávesnici. */
export const BANKOVKY_CZK = [100, 200, 500, 1000, 2000, 5000] as const;

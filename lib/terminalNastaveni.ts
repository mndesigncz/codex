// Terminál — pomocné funkce nastavení pro vedení (účet pro QR Platbu, paleta dlaždic, sazby DPH).
// Čistý modul bez závislostí: testuje se přímo Nodem (scripts/testy/terminal-nastaveni.ts).

import { ibanZVstupu, sestavSpayd } from './spayd.ts';

export type KontrolaUctu =
  | { stav: 'prazdny' }
  | { stav: 'ok'; iban: string; zCislaUctu: boolean }
  | { stav: 'chyba' };

/** Číslo účtu („19-2000145399/0800“) nebo IBAN → výsledek kontroly; IBAN je vždy bez mezer. */
export function zkontrolujUcet(raw: unknown): KontrolaUctu {
  const t = String(raw ?? '').trim();
  if (!t) return { stav: 'prazdny' };
  const iban = ibanZVstupu(t);
  return iban ? { stav: 'ok', iban, zCislaUctu: t.includes('/') } : { stav: 'chyba' };
}

/** IBAN po čtveřicích („CZ65 0800 0000 …“) — čitelné a dá se opsat. */
export function ibanSeMezerami(iban: string): string {
  return iban.replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim();
}

/** Řetězec pro náhledový QR: platba 1 Kč na zadaný účet (nic se neodesílá, host ji nikdy neuvidí). */
export function zkusebniSpayd(iban: string, prijemce: string | null | undefined): string | null {
  try { return sestavSpayd({ iban, castka: 1, zprava: 'TEST QR PLATBY', prijemce: prijemce || undefined }); } catch { return null; }
}

/** Barvy dlaždic: tokeny z palety kategorií (`.cat-1` až `.cat-6` v globals.css); null = výchozí. */
export const BARVY_DLAZDIC = ['cat-1', 'cat-2', 'cat-3', 'cat-4', 'cat-5', 'cat-6'] as const;

/** Sazby DPH, které nabízí editor menu (ČR od 2024: základní 21 %, snížená 12 %, 0 %). */
export const SAZBY_DPH = [21, 12, 0] as const;

export type ZdrojVolba = 'terminal' | 'partner' | 'none';
export const ZDROJE: readonly ZdrojVolba[] = ['terminal', 'partner', 'none'];


// Číslo psané do pole — čárka i tečka, nezávisle na jazyku prohlížeče.
//
// <input type="number"> rozumí desetinné čárce jen podle jazyka PROHLÍŽEČE:
// v anglickém nebo německém Chromu se z „123,50" stane 12 350 (čárka se
// zahodí) a nic nevaruje — v uzávěrce to posunulo očekávaný stav kasy o 12 tisíc
// (nález N2, 2026-12-24). Pole s penězi proto nejsou type="number", ale textová
// (components/ui/PoleCisla) a číslo z nich čte tahle funkce. Hlídá
// scripts/check-decimal-inputs.mjs.

export interface VolbyCisla {
  /** Kolik desetinných míst pole bere. 0 (výchozí) = celé číslo; zlomek se pak zaokrouhlí při opuštění pole. */
  desetinna?: number;
  /** Smí být záporné (jen když pole má min < 0). */
  zaporne?: boolean;
}

/**
 * Co uživatel smí mít v poli napsáno: číslice, nejvýš jeden oddělovač (čárka
 * nebo tečka, jak ho napsal) a případně minus na začátku. Mezery (oddělovač
 * tisíců, i pevná a úzká z Intl) a všechno ostatní se zahodí.
 */
export function ocistiPsaneCislo(raw: string, v: VolbyCisla = {}): string {
  let s = String(raw ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(/−/g, '-');
  const minus = v.zaporne && s.startsWith('-');
  s = s.replace(/[^\d.,]/g, '');
  const i = s.search(/[.,]/);
  if (i >= 0) s = s.slice(0, i + 1) + s.slice(i + 1).replace(/[.,]/g, '');
  return (minus ? '-' : '') + s;
}

/**
 * Text pole → řetězec, kterému rozumí `Number()` („123,50" → „123.50").
 * Rozepsané („", „-", „,") je prázdný řetězec, stejně jako u type="number".
 */
export function normalizujPsaneCislo(raw: string, v: VolbyCisla = {}): string {
  const s = ocistiPsaneCislo(raw, v).replace(',', '.');
  if (!/\d/.test(s)) return '';
  const bezKonce = s.endsWith('.') ? s.slice(0, -1) : s;
  return bezKonce.startsWith('.') ? `0${bezKonce}` : bezKonce.startsWith('-.') ? `-0${bezKonce.slice(1)}` : bezKonce;
}

/** Číslo z textu pole, nebo `null`, když v poli číslo není. */
export function cisloZPole(raw: unknown, v: VolbyCisla = {}): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = normalizujPsaneCislo(String(raw ?? ''), { zaporne: true, ...v });
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Zaokrouhlení na počet míst pole (půlka nahoru, bez chyb plovoucí čárky u 1,005). */
export function zaokrouhliNaMista(n: number, desetinna = 0): number {
  const k = 10 ** Math.max(0, desetinna);
  return Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * k) / k || 0;
}

/** Jsou dva texty totéž číslo? („1," a „1", „0,50" a „0.5", „" a „-") — pole pak nechá, co je napsáno. */
export function stejneCislo(a: unknown, b: unknown): boolean {
  const x = cisloZPole(a), y = cisloZPole(b);
  return x === y || (x != null && y != null && Math.abs(x - y) < 1e-9);
}

/** Číslo z rodiče do pole: s desetinnou čárkou tam, kde se čárkou píše (všude kromě angličtiny). */
export function cisloDoPole(v: unknown, carka = true): string {
  if (v === null || v === undefined || v === '') return '';
  const s = String(v);
  return carka ? s.replace('.', ',') : s;
}

/**
 * Proč hodnota neprojde (jako nativní kontrola type="number"): `chybi`, `pod`,
 * `nad`, `krok`, nebo null. Krok se počítá od `min` (jako v prohlížeči).
 */
export function vadaCisla(text: string, o: { required?: boolean; min?: number | null; max?: number | null; step?: number | null; desetinna?: number }): 'chybi' | 'pod' | 'nad' | 'krok' | null {
  const n = cisloZPole(text);
  if (n == null) return o.required ? 'chybi' : null;
  if (o.min != null && n < o.min) return 'pod';
  if (o.max != null && n > o.max) return 'nad';
  const krok = o.step != null && o.step > 0 ? o.step : (o.desetinna ?? 0) > 0 ? null : 1;
  if (krok != null) {
    const od = o.min != null ? o.min : 0;
    const podil = (n - od) / krok;
    if (Math.abs(podil - Math.round(podil)) > 1e-7) return 'krok';
  }
  return null;
}

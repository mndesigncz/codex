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
  /** Smí být záporné. Minus se z textu NIKDY potichu nezahazuje (N69): kde být nesmí, hlásí to mez pole. */
  zaporne?: boolean;
  /** Píše se v jazyce s desetinnou čárkou (všechny kromě angličtiny). Výchozí ano. */
  carka?: boolean;
}

/**
 * Co uživatel smí mít v poli napsáno: číslice, oddělovače tak, jak je napsal
 * (čárky a tečky, i oddělovače tisíců z vloženého „1.250,50"), a minus na
 * začátku. Mezery a apostrofy (oddělovač tisíců, i pevná a úzká mezera z Intl)
 * a všechno ostatní se zahodí. Zdvojený oddělovač („12,,5") je překlep: jeden.
 *
 * Minus se nezahazuje ani v poli, kam záporné číslo nepatří: „-5" by se jinak
 * potichu uložilo jako 5 (N69). Že tam nepatří, řekne mez pole (`vadaCisla`).
 */
export function ocistiPsaneCislo(raw: string, _v: VolbyCisla = {}): string {
  let s = String(raw ?? '').replace(/[\s\u00a0\u202f\u2009'’]/g, '').replace(/[−–—]/g, '-');
  const minus = s.startsWith('-');
  s = s.replace(/[^\d.,]/g, '').replace(/([.,])\1+/g, '$1');
  return (minus ? '-' : '') + s;
}

/** Rozbor psaného čísla: prázdné (i rozepsané „-", „,"), číslo, nebo zápis, který jde číst dvojím způsobem. */
export type RozborCisla = { stav: 'prazdne' } | { stav: 'ok'; cislo: number; norma: string } | { stav: 'nejasne' };

/** „1.250.000": první skupina 1–3 číslice (ne nula), další přesně po třech. */
const jsouTisice = (cela: string, odd: string) => {
  const sk = cela.split(odd);
  return sk.length > 1 && /^[1-9]\d{0,2}$/.test(sk[0]) && sk.slice(1).every(x => /^\d{3}$/.test(x));
};

/**
 * Přečte psané číslo včetně oddělovačů tisíců (N62). Dřív „první oddělovač
 * vyhrává": vložené „1.250,50" bylo 1,2505 a po zaokrouhlení 1 — tisícinásobná
 * chyba bez varování. Teď:
 *  • čárka i tečka naráz: desetinný je ten, který stojí poslední a jen jednou;
 *    ten druhý musí dělit tisíce po třech („1.250,50" i „1,250.50" = 1250,5);
 *  • stejný oddělovač víckrát: tisíce („1.250.000"), jinak nejasné;
 *  • jeden oddělovač: desetinný („123,50", „123.50", „0,125")…
 *  • …kromě tvaru „1.250" / „1,250" (1–3 číslice, oddělovač, přesně tři
 *    číslice), který může být 1250 i 1,25. Za číslo se bere jen tam, kde to
 *    jinak číst nejde: pole bere aspoň tři desetinná místa a oddělovač je
 *    desetinný oddělovač jazyka („1,250 kg" česky). Jinak `nejasne` — pole
 *    řekne proč a nic neuloží. Řád se nikdy nezmění potichu.
 */
export function rozeberPsaneCislo(raw: string, v: VolbyCisla = {}): RozborCisla {
  const s = ocistiPsaneCislo(raw, v);
  const minus = s.startsWith('-');
  let t = minus ? s.slice(1) : s;
  if (!/\d/.test(t)) return { stav: 'prazdne' };
  const hotovo = (cela: string, zlomek = ''): RozborCisla => {
    const norma = `${minus ? '-' : ''}${cela === '' ? '0' : cela}${zlomek !== '' ? `.${zlomek}` : ''}`;
    const cislo = Number(norma);
    return Number.isFinite(cislo) ? { stav: 'ok', cislo, norma } : { stav: 'nejasne' };
  };
  // Rozepsané „12," nebo „1.250,": poslední oddělovač ještě nic neznamená.
  let rozepsany = '';
  if (/[.,]$/.test(t)) { rozepsany = t.slice(-1); t = t.slice(0, -1); }
  const tecky = (t.match(/\./g) ?? []).length, carky = (t.match(/,/g) ?? []).length;
  if (tecky === 0 && carky === 0) return hotovo(t);
  if (tecky > 0 && carky > 0) {
    const des = t.lastIndexOf('.') > t.lastIndexOf(',') ? '.' : ',';
    const tis = des === '.' ? ',' : '.';
    if ((des === '.' ? tecky : carky) !== 1 || rozepsany) return { stav: 'nejasne' };
    const [cela, zlomek] = t.split(des);
    return jsouTisice(cela, tis) ? hotovo(cela.split(tis).join(''), zlomek) : { stav: 'nejasne' };
  }
  const odd = tecky > 0 ? '.' : ',';
  if (tecky + carky > 1) return jsouTisice(t, odd) && rozepsany !== odd ? hotovo(t.split(odd).join('')) : { stav: 'nejasne' };
  // „1.250," — tečka dělila tisíce, čárka teprve začíná desetiny.
  if (rozepsany && rozepsany !== odd) return jsouTisice(t, odd) ? hotovo(t.split(odd).join('')) : { stav: 'nejasne' };
  if (rozepsany) return { stav: 'nejasne' };
  const [cela, zlomek] = t.split(odd);
  const jakoTisice = zlomek.length === 3 && /^[1-9]\d{0,2}$/.test(cela);
  if (!jakoTisice) return hotovo(cela, zlomek);
  const mistni = (v.carka ?? true) ? ',' : '.';
  return odd === mistni && (v.desetinna ?? 0) >= 3 ? hotovo(cela, zlomek) : { stav: 'nejasne' };
}

/**
 * Text pole → řetězec, kterému rozumí `Number()` („123,50" → „123.50",
 * „1.250,50" → „1250.50"). Rozepsané („", „-", „,") i nejasné je prázdný řetězec.
 */
export function normalizujPsaneCislo(raw: string, v: VolbyCisla = {}): string {
  const r = rozeberPsaneCislo(raw, v);
  return r.stav === 'ok' ? r.norma : '';
}

/** Číslo z textu pole, nebo `null`, když v poli číslo není (prázdné, rozepsané, nejasné). */
export function cisloZPole(raw: unknown, v: VolbyCisla = {}): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const r = rozeberPsaneCislo(String(raw ?? ''), v);
  return r.stav === 'ok' ? r.cislo : null;
}

/**
 * Co pole pošle rodiči v `e.target.value`: číslo UŽ zaokrouhlené na místa pole.
 *
 * Dřív šlo ven, co bylo napsáno („123.50" i z pole celých korun), a zaokrouhlilo
 * se až při opuštění pole. Rodiče, kteří si hodnotu ještě „čistili" přes
 * `.replace(/\D/g, '')`, z toho udělali 12350 (N61: odměna 123,50 → 12 350 Kč),
 * ti s `parseInt` zase zahodili desetiny jinak než pole. Teď rodič dostane
 * vždycky to, co se opravdu uloží („124"), a text v poli se na to při opuštění
 * (a po Enteru) viditelně srovná.
 */
export function hodnotaProRodice(raw: string, v: VolbyCisla = {}): string {
  const r = rozeberPsaneCislo(raw, v);
  if (r.stav !== 'ok') return '';
  const z = zaokrouhliNaMista(r.cislo, v.desetinna ?? 0);
  return z === r.cislo ? r.norma : String(z);
}

/** Číslo ve strojovém tvaru od rodiče (číslo, „12.5", „1.250" z NUMERIC) — tečka je vždy desetinná. */
export function cisloOdRodice(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * Drží napsaný text hodnotu rodiče? Pak pole nechá přesně to, co člověk napsal
 * („1," = 1, „0,50" = 0.5, „123,50" v poli celých korun = 124 až do opuštění).
 * Nejasný zápis drží prázdnou hodnotu — text zůstane, aby ho šlo opravit.
 */
export function textDrziHodnotu(text: string, hodnota: unknown, v: VolbyCisla = {}): boolean {
  const r = rozeberPsaneCislo(text, v);
  const y = cisloOdRodice(hodnota);
  if (r.stav !== 'ok') return y == null;
  return y != null && Math.abs(zaokrouhliNaMista(r.cislo, v.desetinna ?? 0) - y) < 1e-9;
}

/**
 * Text, kterým pole ukáže hodnotu od rodiče. Kdyby se dal číst dvojím způsobem
 * („1.250" z NUMERIC(10,3) v poli na dvě místa), vezme se číslo bez koncových nul.
 */
export function textZRodice(hodnota: unknown, v: VolbyCisla = {}): string {
  const carka = v.carka ?? true;
  const t = cisloDoPole(hodnota, carka);
  if (t === '' || rozeberPsaneCislo(t, v).stav === 'ok') return t;
  const n = cisloOdRodice(hodnota);
  return n == null ? t : cisloDoPole(String(n), carka);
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
 * `nad`, `krok`, `nejasne` (zápis jde číst dvojím způsobem, N62), nebo null.
 * Krok se počítá od `min` (jako v prohlížeči). Meze se měří na čísle, které
 * pole pošle rodiči, tedy po zaokrouhlení na místa pole.
 */
export type VadaCisla = 'chybi' | 'pod' | 'nad' | 'krok' | 'nejasne';
export function vadaCisla(text: string, o: { required?: boolean; min?: number | null; max?: number | null; step?: number | null; desetinna?: number; carka?: boolean }): VadaCisla | null {
  const r = rozeberPsaneCislo(text, { desetinna: o.desetinna, carka: o.carka });
  if (r.stav === 'nejasne') return 'nejasne';
  if (r.stav === 'prazdne') return o.required ? 'chybi' : null;
  const n = zaokrouhliNaMista(r.cislo, o.desetinna ?? 0);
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

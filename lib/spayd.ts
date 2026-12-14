// QR Platba (SPAYD, formát Short Payment Descriptor 1.0) a IBAN z českého čísla účtu.
//
// Čistý modul bez závislostí (testuje se přímo Nodem). Řetězec vypadá takto:
//   SPD*1.0*ACC:CZ6508000000192000145399*AM:123.50*CC:CZK*MSG:UCET 12*RN:CAJOVNA*X-VS:12
// Pole za verzí jsou podle specifikace seřazená abecedně. Hvězdička je oddělovač,
// takže se v hodnotách nesmí objevit (v MSG a RN se vyhazuje, jinde se kóduje %2A).

/** Odstraní diakritiku a nechá jen bezpečný ASCII; velká písmena, bez hvězdiček. */
export function asciiVelka(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'SS').replace(/[łŁ]/g, 'L').replace(/[øØ]/g, 'O').replace(/[đĐ]/g, 'D')
    .toUpperCase()
    .replace(/[*\r\n\t]/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Hodnota jiného pole: hvězdička se kóduje, ať nerozbije oddělovač. */
function escapuj(v: string): string { return v.replace(/%/g, '%25').replace(/\*/g, '%2A'); }

/** Zbytek po dělení 97 velkého čísla zapsaného číslicemi (po kouscích, bez BigInt). */
function mod97(cislice: string): number {
  let zb = 0;
  for (let i = 0; i < cislice.length; i += 7) {
    zb = Number(String(zb) + cislice.slice(i, i + 7)) % 97;
  }
  return zb;
}

/** IBAN bez mezer a velkými písmeny. */
export function normalizujIban(raw: unknown): string {
  return String(raw ?? '').replace(/[\s-]/g, '').toUpperCase();
}

/** Platí kontrolní součet IBAN (mod 97) a u českého IBAN i délka 24? */
export function jeIban(raw: unknown): boolean {
  const iban = normalizujIban(raw);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith('CZ') && iban.length !== 24) return false;
  if (iban.startsWith('SK') && iban.length !== 24) return false;
  const preskladany = iban.slice(4) + iban.slice(0, 4);
  const cislice = preskladany.replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  return mod97(cislice) === 1;
}

const VAHY_CISLA = [6, 3, 7, 9, 10, 5, 8, 4, 2, 1];

/**
 * Kontrolní součet českého čísla účtu (vyhláška ČNB 169/2011): číslice zprava násobené vahami 1, 2, 4, 8, 5, 10, 9, 7, 3, 6,
 * součet musí být dělitelný 11 — zvlášť pro předčíslí (6 číslic) a zvlášť pro číslo účtu (10 číslic).
 */
export function jeCeskeCisloUctuOk(predcisli: string, cislo: string): boolean {
  const soucet = (c: string) => {
    const d = c.padStart(10, '0').slice(-10);
    return [...d].reduce((s, ch, i) => s + Number(ch) * VAHY_CISLA[i], 0);
  };
  return soucet(predcisli.padStart(6, '0')) % 11 === 0 && soucet(cislo.padStart(10, '0')) % 11 === 0;
}

/**
 * České číslo účtu „[předčíslí-]číslo/kód banky" → IBAN (CZ + kontrolní číslice + 4 banka + 6 předčíslí + 10 číslo).
 * Vrací null, když tvar nesedí (předčíslí ≤ 6 číslic, číslo ≤ 10, banka 4 číslice, číslo nenulové) nebo nesedí kontrolní
 * součet (mod 11) předčíslí či čísla — překlep v jedné číslici by jinak dal platný IBAN neexistujícího účtu.
 */
export function ibanZCeskehoUctu(raw: unknown): string | null {
  const t = String(raw ?? '').replace(/\s/g, '');
  const m = t.match(/^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/);
  if (!m) return null;
  const predcisli = (m[1] ?? '').padStart(6, '0');
  const cislo = m[2].padStart(10, '0');
  const banka = m[3];
  if (/^0+$/.test(cislo)) return null;
  if (!jeCeskeCisloUctuOk(predcisli, cislo)) return null;
  const bban = banka + predcisli + cislo;
  const kontrola = String(98 - mod97(bban + '123500')).padStart(2, '0');
  return `CZ${kontrola}${bban}`;
}

/** IBAN z libovolného zápisu účtu: platný IBAN projde, české číslo účtu se převede, jinak null. */
export function ibanZVstupu(raw: unknown): string | null {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  if (t.includes('/')) return ibanZCeskehoUctu(t);
  const iban = normalizujIban(t);
  return jeIban(iban) ? iban : null;
}

export interface SpaydVstup {
  iban: string;
  /** Částka v korunách, dvě desetinná místa; 0 < částka ≤ 9 999 999,99. */
  castka: number;
  /** Variabilní symbol — jen číslice, nejvýš 10; nečíselné znaky se vyhodí. */
  vs?: string | number | null;
  zprava?: string | null;
  prijemce?: string | null;
  mena?: string;
}

export const SPAYD_MAX_ZPRAVA = 60;
export const SPAYD_MAX_PRIJEMCE = 35;
export const SPAYD_MAX_CASTKA = 9_999_999.99;

/** Částka tak, jak ji chce SPAYD: tečka, právě dvě desetinná místa. */
export function spaydCastka(n: number): string {
  return (Math.round((n + Number.EPSILON) * 100) / 100).toFixed(2);
}

/** Variabilní symbol: jen číslice, nejvýš 10 (delší se zkrátí zprava — nejnižší číslice zůstanou). */
export function spaydVs(raw: unknown): string {
  const c = String(raw ?? '').replace(/\D/g, '');
  return c.length > 10 ? c.slice(-10) : c;
}

/** Sestaví řetězec pro QR kód. Hází Error s českou hláškou, když IBAN nebo částka nejsou v pořádku. */
export function sestavSpayd(v: SpaydVstup): string {
  const iban = normalizujIban(v.iban);
  if (!jeIban(iban)) throw new Error('Neplatný IBAN.');
  const castka = Number(v.castka);
  if (!Number.isFinite(castka) || castka <= 0 || castka > SPAYD_MAX_CASTKA) throw new Error('Neplatná částka.');
  const mena = (v.mena ?? 'CZK').toUpperCase();
  if (!/^[A-Z]{3}$/.test(mena)) throw new Error('Neplatná měna.');
  const pole: [string, string][] = [
    ['ACC', iban],
    ['AM', spaydCastka(castka)],
    ['CC', mena],
  ];
  const zprava = asciiVelka(v.zprava).slice(0, SPAYD_MAX_ZPRAVA).trim();
  if (zprava) pole.push(['MSG', zprava]);
  const prijemce = asciiVelka(v.prijemce).slice(0, SPAYD_MAX_PRIJEMCE).trim();
  if (prijemce) pole.push(['RN', prijemce]);
  const vs = spaydVs(v.vs);
  if (vs) pole.push(['X-VS', vs]);
  pole.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return 'SPD*1.0*' + pole.map(([k, val]) => `${k}:${escapuj(val)}`).join('*');
}

// Terminál — tisk účtenky a bonu (docs/TERMINAL.md, „Tisk a e-mail“).
//
// Čistý modul: z dat účtenky nebo bonu složí HTML a styl pro papír. Okno prohlížeče neotvírá (to dělá
// lib/terminalTiskOkno.ts), takže jde otestovat Nodem (scripts/testy/terminal-tisk.ts).
//
// Drží pravidla z lib/printDoc.ts:
//   Barva neplatí.    Pokladní tiskárna je termální a černobílá: žádné pozadí, žádná šedá. Důraz nese
//                     velikost, tučnost a čára; stav („VRÁCENO“, „STORNO“) je vždy slovem.
//   Papír má šířku.   Páska 80 mm tiskne asi 72 mm, páska 58 mm asi 48 mm. Dlouhý název se zalomí,
//                     částka vpravo se nikdy nezalomí ani neuřízne.
//   Papír nemá stav.  Na účtence je číslo, datum a čas v časové zóně podniku; na bonu stůl, čas a chod.
//
// Věty se překládají předaným `t` ze slovníku kiosku — na tabletu useT('kiosk'), na serveru getT(['kiosk']).

import { esc } from './printDoc.ts';
import { formatPrice } from './money.ts';
import { LOCALE_PRO_JAZYK, VYCHOZI, type Jazyk } from './i18n/config.ts';
import { NAZVY_METOD } from './terminalUcet.ts';

/** Šířka papíru, kterou si podnik zvolí v Nastavení › Pokladna. */
export type SirkaTisku = '80' | '58' | 'a5' | 'a4';
export const SIRKY_TISKU: readonly SirkaTisku[] = ['80', '58', 'a5', 'a4'];
export const VYCHOZI_SIRKA: SirkaTisku = '80';

/** Cokoli z databáze nebo z formuláře → platná šířka (neznámé = 80 mm). */
export function sirkaTisku(raw: unknown): SirkaTisku {
  const s = String(raw ?? '').trim().toLowerCase();
  return (SIRKY_TISKU as readonly string[]).includes(s) ? (s as SirkaTisku) : VYCHOZI_SIRKA;
}

/** Je to páska (role bez pevné výšky)? U ní se výška stránky měří podle obsahu. */
export const jePaska = (s: SirkaTisku): boolean => s === '80' || s === '58';

/** Rozměry papíru v mm: šířka stránky a okraj (páska tiskne jen prostředek, tiskárna si boky nechává). */
export const PAPIR: Record<SirkaTisku, { sirka: number; okraj: number; pismo: number }> = {
  '80': { sirka: 80, okraj: 4, pismo: 10 },
  '58': { sirka: 58, okraj: 5, pismo: 8.5 },
  a5: { sirka: 148, okraj: 12, pismo: 10.5 },
  a4: { sirka: 210, okraj: 15, pismo: 11 },
};

export type Preklad = (klic: string, hodnoty?: Record<string, string | number | null | undefined>, ctx?: string) => string;

export interface TiskVolby {
  sirka: SirkaTisku;
  t: Preklad;
  jazyk?: Jazyk;
}

/** Data účtenky: totéž co veřejná účtenka (`GET /api/u/<token>`), rozšířené o platby, EET a pásmo. */
export interface UctenkaTisk {
  podnik: { nazev: string; ico: string | null; dic: string | null; adresa: string | null };
  cislo: number | null;
  zaplaceno: string | null;
  mena: string;
  metoda: string | null;
  polozky: { nazev: string; mnozstvi: number; cena: number; priplatky: string[]; poznamka?: string | null; celkem: number; slevaPct?: number | null; dil?: string | null }[];
  mezisoucet: number; sleva: number; zaokrouhleni: number; spropitne: number; celkem: number;
  dph: { sazba: number; zaklad: number; dph: number; celkem: number }[] | null;
  paticka: string | null;
  vracena: boolean;
  /** Rozpis plateb bez dýška; `nazev` je vlastní název způsobu z nastavení podniku (jinak se přeloží podle klíče). */
  platby?: { klic: string; nazev: string | null; castka: number }[];
  /** Hotovost přijatá od hosta a vrácená zpět (jen při platbě hotově se zadanou částkou). */
  prijato?: number | null;
  vraceno?: number | null;
  stul?: string | null;
  /** Evidence tržby v EET 2.0 — jen když ji Finanční správa potvrdila. */
  eet?: { pok: string; test: boolean; provozovna: string | null; pokladna: string | null } | null;
  /** Časová zóna podniku (IANA), ve které se tiskne datum a čas. */
  pasmo?: string | null;
  tisk?: { sirka: SirkaTisku };
}

const PASMO = 'Europe/Prague';

/** Datum a čas platby v pásmu podniku: „24. 12. 2026 14:05“. Neplatné pásmo spadne na pražské. */
export function casNaPapir(isoCas: string | null | undefined, jazyk: Jazyk, pasmo?: string | null): { datum: string; cas: string } {
  if (!isoCas) return { datum: '', cas: '' };
  const d = new Date(isoCas);
  if (Number.isNaN(d.getTime())) return { datum: '', cas: '' };
  const f = (timeZone: string) => ({
    datum: new Intl.DateTimeFormat(LOCALE_PRO_JAZYK[jazyk], { day: 'numeric', month: 'numeric', year: 'numeric', timeZone }).format(d),
    cas: new Intl.DateTimeFormat(LOCALE_PRO_JAZYK[jazyk], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(d),
  });
  try { return f(pasmo || PASMO); } catch { return f(PASMO); }
}

/** Množství na papír: celé číslo bez desetin, díl a váha na tři místa s čárkou podle jazyka. */
export function mnozstviNaPapir(q: number, jazyk: Jazyk): string {
  const n = Math.round(q * 1000) / 1000;
  return new Intl.NumberFormat(LOCALE_PRO_JAZYK[jazyk], { maximumFractionDigits: 3 }).format(n);
}

/** Název způsobu platby: vlastní název podniku vyhrává, jinak překlad podle klíče. */
/** Výchozí české názvy způsobů platby (lib/terminalUcet NAZVY_METOD): ty se překládají, vlastní název podniku ne. */
const VYCHOZI_NAZVY_PLATEB: ReadonlySet<string> = new Set(Object.values(NAZVY_METOD));

export function nazevPlatby(klic: string, vlastni: string | null | undefined, t: Preklad): string {
  if (vlastni && vlastni.trim() && !VYCHOZI_NAZVY_PLATEB.has(vlastni.trim())) return vlastni.trim();
  switch (klic) {
    case 'cash': return t('Hotově');
    case 'qr': return t('QR Platba');
    case 'voucher': return t('Stravenka');
    case 'transfer': return t('Převodem');
    case 'mixed': return t('Kombinace');
    default: return t('Jiné');
  }
}

/** N88: holé číslo stolu („6") je na papíře nejasné — tiskne se „Stůl 6"; pojmenované stoly a účty beze změny. */
export function celyStul(nazev: string, t: Preklad): string {
  const n = String(nazev ?? '').trim();
  return /^\d+$/.test(n) ? t('Stůl {n}', { n }) : n;
}

/**
 * Řádky plateb na účtence. Účtenka bez rozpisu (starší data, ukázka) dostane jeden řádek podle `metoda`;
 * vrácený účet rozpis nemá, tam se způsob platby netiskne.
 */
export function radkyPlateb(u: Pick<UctenkaTisk, 'platby' | 'metoda' | 'celkem' | 'spropitne' | 'vracena'>, t: Preklad): { nazev: string; castka: number }[] {
  const platby = (u.platby ?? []).filter(p => Number(p.castka) > 0);
  if (platby.length) return platby.map(p => ({ nazev: nazevPlatby(p.klic, p.nazev, t), castka: p.castka }));
  if (!u.metoda || u.vracena) return [];
  return [{ nazev: nazevPlatby(u.metoda, null, t), castka: Math.round((u.celkem - (u.spropitne || 0)) * 100) / 100 }];
}

// ---- Styl ------------------------------------------------------------------------------------------

/**
 * Styl výtisku. Všechno je pod `.mgr-tisk`, ať se dá vložit do živé stránky (tisk z Terminálu)
 * i do samostatného dokumentu. Jednotky jsou mm a pt: papír nemá pixely.
 */
export function stylTisku(sirka: SirkaTisku): string {
  const p = PAPIR[sirka];
  const paska = jePaska(sirka);
  const obsah = p.sirka - 2 * p.okraj;
  return `
.mgr-tisk, .mgr-tisk * { box-sizing: border-box; }
.mgr-tisk {
  width: ${paska ? `${p.sirka}mm` : 'auto'}; margin: 0 auto; padding: ${paska ? `3mm ${p.okraj}mm 6mm` : '0'};
  background: #fff; color: #000; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
  font-size: ${p.pismo}pt; line-height: 1.3; font-variant-numeric: tabular-nums; text-align: left;
  -webkit-print-color-adjust: economy; print-color-adjust: economy;
}
.mgr-tisk .arch { ${paska ? '' : `max-width: ${Math.min(obsah, 120)}mm; margin: 0 auto;`} }
.mgr-tisk p { margin: 0; }
.mgr-tisk .stred { text-align: center; }
.mgr-tisk .nazev { font-size: 1.45em; font-weight: 800; line-height: 1.15; overflow-wrap: anywhere; }
.mgr-tisk .udaj { overflow-wrap: anywhere; }
.mgr-tisk .cara { border: 0; border-top: 1px dashed #000; margin: 2mm 0; height: 0; }
.mgr-tisk .plna { border: 0; border-top: 1.5px solid #000; margin: 2mm 0; height: 0; }
.mgr-tisk .rad { display: flex; align-items: baseline; justify-content: space-between; gap: 2mm; }
.mgr-tisk .rad > .l { min-width: 0; flex: 1 1 auto; overflow-wrap: anywhere; }
.mgr-tisk .rad > .r { flex: 0 0 auto; white-space: nowrap; text-align: right; }
.mgr-tisk .rad.zalom { flex-wrap: wrap; gap: 0 2mm; }
.mgr-tisk .rad.zalom > .l { flex: 0 0 auto; white-space: nowrap; }
.mgr-tisk .rad.zalom > .r { margin-left: auto; }
.mgr-tisk .pol { margin: 1.2mm 0; break-inside: avoid; page-break-inside: avoid; }
.mgr-tisk .pol .l { font-weight: 600; }
.mgr-tisk .pod { padding-left: 3mm; font-size: 0.92em; overflow-wrap: anywhere; }
.mgr-tisk .celkem { font-size: 1.5em; font-weight: 800; margin: 1mm 0; }
.mgr-tisk .stit { border: 1.5px solid #000; padding: 1mm 2mm; margin: 2mm 0; text-align: center; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; }
.mgr-tisk table { width: 100%; border-collapse: collapse; font-size: 0.92em; }
.mgr-tisk th { text-align: right; font-weight: 600; padding: 0 0 0.5mm 1mm; border-bottom: 1px solid #000; }
.mgr-tisk td { text-align: right; padding: 0.5mm 0 0 1mm; white-space: nowrap; }
.mgr-tisk th:first-child, .mgr-tisk td:first-child { text-align: left; padding-left: 0; }
.mgr-tisk ${sirka === '58' ? '.dph-tab' : sirka === '80' ? '.dph-tab.siroka, .mgr-tisk .dph-rad:not(.siroka)' : '.dph-rad'} { display: none; }
.mgr-tisk .kod { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 0.85em; overflow-wrap: anywhere; word-break: break-all; }
.mgr-tisk .pata { margin-top: 3mm; white-space: pre-line; overflow-wrap: anywhere; break-inside: avoid; page-break-inside: avoid; orphans: 3; widows: 3; }
/* N89: součty, platby a rozpis DPH se na listu A4 a A5 nedělí řádek po řádku přes stránku. */
.mgr-tisk .rad, .mgr-tisk table { break-inside: avoid; page-break-inside: avoid; }
.mgr-tisk .cara, .mgr-tisk .plna { break-after: avoid; page-break-after: avoid; }
.mgr-tisk .maly { font-size: 0.85em; }
/* Bon pro stanici: čte se z metru od linky, proto velké písmo a silné čáry. */
.mgr-tisk .bon { break-inside: avoid; page-break-inside: avoid; }
.mgr-tisk .bon + .bon { border-top: 2px dashed #000; margin-top: 5mm; padding-top: 5mm; }
.mgr-tisk .bon-stul { font-size: 2.4em; font-weight: 800; line-height: 1.05; overflow-wrap: anywhere; }
.mgr-tisk .bon-cas { font-size: 1.7em; font-weight: 800; white-space: nowrap; }
.mgr-tisk .bon-chod { font-size: 1.3em; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; }
.mgr-tisk .bon-pol { margin: 2.2mm 0; break-inside: avoid; page-break-inside: avoid; }
.mgr-tisk .bon-pol .rad { justify-content: flex-start; }
.mgr-tisk .bon-ks { flex: 0 0 auto; min-width: 2.2em; font-size: 1.6em; font-weight: 800; white-space: nowrap; }
.mgr-tisk .bon-jm { flex: 1 1 auto; min-width: 0; font-size: 1.6em; font-weight: 700; line-height: 1.15; overflow-wrap: anywhere; }
.mgr-tisk .bon-pod { padding-left: 2.2em; font-size: 1.25em; overflow-wrap: anywhere; }
.mgr-tisk .bon-pozn { margin: 1mm 0 0 2.2em; padding: 1mm 2mm; border: 1.5px solid #000; font-size: 1.25em; font-weight: 700; overflow-wrap: anywhere; }
.mgr-tisk .storno .bon-jm, .mgr-tisk .storno .bon-ks { text-decoration: line-through; font-weight: 400; }
`;
}

/** Pravidlo `@page`. U pásky je výška stránky výška obsahu (měří ji okno před tiskem), jinak formát papíru. */
export function strankaTisku(sirka: SirkaTisku, vyskaMm?: number | null): string {
  const p = PAPIR[sirka];
  // N89: dlouhá účtenka na listech — číslo stránky v okraji, ať je vidět, že něco chybí („2 / 3“).
  if (!jePaska(sirka)) return `@page { size: ${sirka === 'a4' ? 'A4' : 'A5'}; margin: ${p.okraj}mm; @bottom-right { content: counter(page) " / " counter(pages); font: 8pt Arial, sans-serif; } }`;
  // Bez změřené výšky dlouhá role: tiskárna účtenek si ji uřízne sama, PDF by ale bylo zbytečně dlouhé.
  const v = vyskaMm && vyskaMm > 0 ? Math.min(3000, Math.max(40, Math.ceil(vyskaMm))) : 297;
  return `@page { size: ${p.sirka}mm ${v}mm; margin: 0; }`;
}

// ---- Účtenka ---------------------------------------------------------------------------------------

const radPapiru = (l: string, r: string, trida = '') => `<p class="rad ${trida}"><span class="l">${l}</span><span class="r">${r}</span></p>`;

/** Položky na papíře (účtenka i předúčet): množství, příplatky, cena za kus, sleva, poznámka. */
function radkyPolozek(u: Pick<UctenkaTisk, 'polozky' | 'mena'>, t: Preklad, jazyk: Jazyk): string[] {
  const cena = (n: number) => esc(formatPrice(n, u.mena, LOCALE_PRO_JAZYK[jazyk]));
  const o: string[] = [];
  for (const p of u.polozky) {
    const ks = p.dil ? `${p.dil} ` : p.mnozstvi !== 1 ? `${mnozstviNaPapir(p.mnozstvi, jazyk)}× ` : '';
    const pod: string[] = [];
    if (p.priplatky.length) pod.push(`+ ${p.priplatky.join(', ')}`);
    if (!p.dil && p.mnozstvi !== 1) pod.push(`${mnozstviNaPapir(p.mnozstvi, jazyk)} × ${formatPrice(p.cena, u.mena, LOCALE_PRO_JAZYK[jazyk])}`);
    if (p.slevaPct && p.slevaPct > 0) pod.push(t('Sleva {p} %', { p: mnozstviNaPapir(p.slevaPct, jazyk) }));
    if (p.poznamka) pod.push(`„${p.poznamka}“`);
    o.push(`<div class="pol">${radPapiru(esc(ks + p.nazev), cena(p.celkem))}${pod.map(x => `<p class="pod">${esc(x)}</p>`).join('')}</div>`);
  }
  return o;
}

/** Tělo účtenky (bez obalu `.mgr-tisk`). */
export function uctenkaTelo(u: UctenkaTisk, { t, jazyk = VYCHOZI }: Omit<TiskVolby, 'sirka'>): string {
  const cena = (n: number) => esc(formatPrice(n, u.mena, LOCALE_PRO_JAZYK[jazyk]));
  const kdy = casNaPapir(u.zaplaceno, jazyk, u.pasmo);
  const rad = radPapiru;
  const o: string[] = [];

  o.push(`<p class="nazev stred">${esc(u.podnik.nazev)}</p>`);
  if (u.podnik.adresa) o.push(`<p class="udaj stred">${esc(u.podnik.adresa)}</p>`);
  const ids = [u.podnik.ico && `${t('IČO')} ${u.podnik.ico}`, u.podnik.dic && `${t('DIČ')} ${u.podnik.dic}`].filter(Boolean).join(' · ');
  if (ids) o.push(`<p class="udaj stred">${esc(ids)}</p>`);
  if (u.vracena) o.push(`<p class="stit">${esc(t('Účet byl vrácen'))}</p>`);
  o.push('<hr class="plna">');
  o.push(rad(esc(u.cislo != null ? t('Účtenka č. {n}', { n: u.cislo }) : t('Účtenka')), esc([kdy.datum, kdy.cas].filter(Boolean).join(' ')), 'zalom'));
  if (u.cislo == null) o.push(`<p class="maly">${esc(t('Číslo účtenky přidělí server'))}</p>`);
  if (u.stul) o.push(`<p>${esc(celyStul(u.stul, t))}</p>`);
  o.push('<hr class="cara">');

  o.push(...radkyPolozek(u, t, jazyk));
  o.push('<hr class="cara">');

  // N87: dýško v „Celkem" není, proto nestojí nad ním (kdo sčítal odshora, vyšla mu jiná částka):
  // tiskne se až pod platbami a s ním součet, který host opravdu zaplatil.
  if (u.sleva > 0 || u.zaokrouhleni !== 0) o.push(rad(esc(t('Mezisoučet')), cena(u.mezisoucet)));
  if (u.sleva > 0) o.push(rad(esc(t('Sleva')), `−${cena(u.sleva)}`));
  if (u.zaokrouhleni !== 0) o.push(rad(esc(t('Zaokrouhlení')), cena(u.zaokrouhleni)));
  // N80: na 58 mm se popisek „Celkem" u dlouhé částky lámal uprostřed slova — řádek se smí zalomit jen mezi popiskem a částkou.
  o.push(rad(esc(t('Celkem')), cena(u.celkem), 'celkem zalom'));

  const platby = radkyPlateb(u, t);
  if (platby.length || u.spropitne > 0) {
    o.push('<hr class="cara">');
    // Jediný způsob: stačí název (částka je o řádek výš). Kombinace: každý způsob se svou částkou.
    if (platby.length === 1) o.push(rad(esc(t('Způsob platby')), esc(platby[0].nazev)));
    else for (const x of platby) o.push(rad(esc(x.nazev), cena(x.castka)));
    if (u.spropitne > 0) {
      o.push(rad(esc(t('Dýško')), cena(u.spropitne)));
      o.push(rad(esc(t('Zaplaceno s dýškem')), cena(Math.round((u.celkem + u.spropitne) * 100) / 100)));
    }
    if (u.prijato != null && u.prijato > 0) {
      o.push(rad(esc(t('Přijato', undefined, 'platba')), cena(u.prijato)));
      if (u.vraceno != null && u.vraceno > 0) o.push(rad(esc(t('Vráceno', undefined, 'hotovost')), cena(u.vraceno)));
    }
  }

  o.push('<hr class="cara">');
  if (u.dph && u.dph.length) {
    // Tabulka se na 58mm pásku se čtyřmi částkami nevejde; úzká páska proto dostane tytéž údaje pod sebou.
    // N80: i na 80 mm tabulka u velkých částek přetekla (od základu kolem 10 000 Kč se „Celkem" dotklo okraje,
    // šestimístné částky byly oříznuté). Řádek, jehož tři částky mají dohromady víc než 32 znaků, se do tabulky
    // nevejde — pak i široká páska tiskne údaje pod sebou (`siroka`), listy A4 a A5 tabulku unesou vždy.
    const siroka = u.dph.some(r => [r.zaklad, r.dph, r.celkem].reduce((s, n) => s + formatPrice(n, u.mena, LOCALE_PRO_JAZYK[jazyk]).length, 0) > 32) ? ' siroka' : '';
    o.push(`<table class="dph-tab${siroka}"><thead><tr><th>${esc(t('Sazba DPH'))}</th><th>${esc(t('Základ'))}</th><th>${esc(t('DPH'))}</th><th>${esc(t('Celkem'))}</th></tr></thead><tbody>${
      u.dph.map(r => `<tr><td>${esc(mnozstviNaPapir(r.sazba, jazyk))} %</td><td>${cena(r.zaklad)}</td><td>${cena(r.dph)}</td><td>${cena(r.celkem)}</td></tr>`).join('')
    }</tbody></table>`);
    o.push(`<div class="dph-rad${siroka}">${u.dph.map(r => {
      const sazba = `${esc(mnozstviNaPapir(r.sazba, jazyk))} %`;
      return rad(`${esc(t('Základ'))} ${sazba}`, cena(r.zaklad)) + rad(`${esc(t('DPH'))} ${sazba}`, cena(r.dph)) + rad(`${esc(t('Celkem'))} ${sazba}`, cena(r.celkem));
    }).join('')}</div>`);
  } else {
    o.push(`<p class="stred">${esc(t('Neplátce DPH'))}</p>`);
  }

  if (u.eet?.pok) {
    o.push('<hr class="cara">');
    o.push(`<p>${esc(u.eet.test ? t('EET: zkušební režim, tržba není evidovaná ostře') : t('EET: tržba je evidovaná'))}</p>`);
    const kde = [u.eet.provozovna && `${t('Provozovna')} ${u.eet.provozovna}`, u.eet.pokladna && `${t('Pokladna', undefined, 'eet')} ${u.eet.pokladna}`].filter(Boolean).join(' · ');
    if (kde) o.push(`<p class="maly">${esc(kde)}</p>`);
    o.push(`<p class="maly">${esc(t('Potvrzení'))}: <span class="kod">${esc(u.eet.pok)}</span></p>`);
  }

  if (u.paticka) o.push(`<p class="pata stred">${esc(u.paticka)}</p>`);
  return `<div class="arch">${o.join('\n')}</div>`;
}

/**
 * Předúčet (N96): co host zaplatí, ještě před platbou. Není to doklad — nemá číslo, platby, rozpis DPH ani EET
 * a na papíře to stojí slovem, aby si ho host nespletl s účtenkou.
 */
export function predUcetTelo(u: UctenkaTisk, { t, jazyk = VYCHOZI }: Omit<TiskVolby, 'sirka'>): string {
  const cena = (n: number) => esc(formatPrice(n, u.mena, LOCALE_PRO_JAZYK[jazyk]));
  const kdy = casNaPapir(u.zaplaceno, jazyk, u.pasmo);
  const o: string[] = [`<p class="nazev stred">${esc(u.podnik.nazev)}</p>`, `<p class="stit">${esc(t('Předúčet'))}</p>`];
  o.push(radPapiru(esc(u.stul ? celyStul(u.stul, t) : ''), esc([kdy.datum, kdy.cas].filter(Boolean).join(' ')), 'zalom'));
  o.push('<hr class="cara">', ...radkyPolozek(u, t, jazyk), '<hr class="cara">');
  if (u.sleva > 0) o.push(radPapiru(esc(t('Mezisoučet')), cena(u.mezisoucet)), radPapiru(esc(t('Sleva')), `−${cena(u.sleva)}`));
  o.push(radPapiru(esc(t('Celkem')), cena(u.celkem), 'celkem zalom'));
  o.push(`<p class="pata stred">${esc(t('Není daňový doklad. Účtenku dostanete po zaplacení.'))}</p>`);
  return `<div class="arch">${o.join('\n')}</div>`;
}

// ---- Bon -------------------------------------------------------------------------------------------

export interface BonTisk {
  /** Stůl, jinak jméno účtu, jinak „#číslo“. */
  kde: string;
  stanice: string | null;
  /** Název chodu už přeložený („1. chod“, „S sebou“), nebo null. */
  chod: string | null;
  odeslano: string | null;
  obsluha: string | null;
  polozky: { nazev: string; mnozstvi: number; priplatky: string[]; poznamka: string | null; storno?: boolean }[];
  pasmo?: string | null;
}

/** Tělo jednoho nebo víc bonů za sebou (víc stanic po jednom odeslání = jeden pás s čárou k odtržení). */
export function bonyTelo(bony: readonly BonTisk[], { t, jazyk = VYCHOZI }: Omit<TiskVolby, 'sirka'>): string {
  return `<div class="arch">${bony.map(b => {
    const kdy = casNaPapir(b.odeslano, jazyk, b.pasmo);
    const o: string[] = [];
    o.push(`<p class="rad"><span class="l bon-stul">${esc(celyStul(b.kde, t))}</span><span class="r bon-cas">${esc(kdy.cas)}</span></p>`);
    const druha = [b.stanice, b.chod].filter(Boolean).join(' · ');
    if (druha) o.push(`<p class="bon-chod">${esc(druha)}</p>`);
    const treti = [b.obsluha, kdy.datum].filter(Boolean).join(' · ');
    if (treti) o.push(`<p>${esc(treti)}</p>`);
    o.push('<hr class="plna">');
    for (const p of b.polozky) {
      o.push(`<div class="bon-pol${p.storno ? ' storno' : ''}">`
        + `<p class="rad"><span class="bon-ks">${esc(mnozstviNaPapir(p.mnozstvi, jazyk))}×</span><span class="bon-jm">${esc(p.nazev)}</span></p>`
        + (p.storno ? `<p class="bon-pod"><b>${esc(t('STORNO'))}</b></p>` : '')
        + (p.priplatky.length ? `<p class="bon-pod">+ ${esc(p.priplatky.join(', '))}</p>` : '')
        + (p.poznamka ? `<p class="bon-pozn">${esc(p.poznamka)}</p>` : '')
        + '</div>');
    }
    return `<section class="bon">${o.join('\n')}</section>`;
  }).join('\n')}</div>`;
}

// ---- Dokument --------------------------------------------------------------------------------------

/** Hotový výtisk: tělo, styl a šířka. Okno ho vloží do stránky a pošle na tiskárnu. */
export interface TiskDokument { titulek: string; telo: string; sirka: SirkaTisku; jazyk: Jazyk }

export function uctenkaDokument(u: UctenkaTisk, v: TiskVolby): TiskDokument {
  const { t, sirka, jazyk = VYCHOZI } = v;
  return { titulek: u.cislo != null ? t('Účtenka č. {n}', { n: u.cislo }) : t('Účtenka'), telo: uctenkaTelo(u, v), sirka, jazyk };
}

export function predUcetDokument(u: UctenkaTisk, v: TiskVolby): TiskDokument {
  const { t, sirka, jazyk = VYCHOZI } = v;
  return { titulek: [t('Předúčet'), u.stul && celyStul(u.stul, t)].filter(Boolean).join(' '), telo: predUcetTelo(u, v), sirka, jazyk };
}

export function bonyDokument(bony: readonly BonTisk[], v: TiskVolby): TiskDokument {
  const { t, sirka, jazyk = VYCHOZI } = v;
  return { titulek: `${t('Bon')} ${bony.map(b => b.kde).join(', ')}`.trim(), telo: bonyTelo(bony, v), sirka, jazyk };
}

/** Samostatný HTML dokument (soubor pro sdílecí list v nativním obalu, testy). */
export function tiskHtml(d: TiskDokument, vyskaMm?: number | null): string {
  return `<!doctype html><html lang="${d.jazyk}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(d.titulek)}</title><style>${strankaTisku(d.sirka, vyskaMm)}
html, body { margin: 0; padding: 0; background: #fff; }${stylTisku(d.sirka)}</style></head>
<body><div class="mgr-tisk" data-sirka="${d.sirka}">${d.telo}</div></body></html>`;
}

// ---- Převody z dat Terminálu -----------------------------------------------------------------------

interface UcetProTisk {
  number: number | null; paidAt: string | null; method: string | null; status: string; tableName?: string | null; name?: string | null;
  tip: number; rounding: number; total: number | null; tendered: number | null; change: number | null;
  payments?: Record<string, number> | null;
  items: { name: string; qty: number; unitPrice: number; modifiers: { name: string }[]; note?: string | null; status: string; lineTotal?: number; discountPct?: number | null; partNo?: number | null; partCount?: number | null }[];
  summary: { mezisoucet: number; sleva: number; total: number; dph: UctenkaTisk['dph'] };
}

/**
 * Účtenka z účtu, který drží tablet (offline platba bez odkazu, nebo když se veřejná účtenka nenačte).
 * Údaje podniku mimo název tablet nezná, EET taky ne: tiskne se to, co je jisté.
 */
export function uctenkaZUctu(b: UcetProTisk, s: { teamName: string; currency: string; receiptFooter: string | null; payMethods?: { key: string; label: string }[]; timeZone?: string | null }, radekCelkem: (r: any) => number): UctenkaTisk {
  const nazvy = new Map((s.payMethods ?? []).map(m => [m.key, m.label]));
  return {
    podnik: { nazev: s.teamName, ico: null, dic: null, adresa: null },
    cislo: b.number, zaplaceno: b.paidAt, mena: s.currency, metoda: b.method,
    polozky: b.items.filter(i => i.status === 'active').map(i => ({
      nazev: i.name, mnozstvi: i.qty, cena: i.unitPrice, priplatky: i.modifiers.map(m => m.name), poznamka: null,
      celkem: i.lineTotal ?? radekCelkem(i), slevaPct: i.discountPct ?? null, dil: i.partCount ? `1/${i.partCount}` : null,
    })),
    mezisoucet: b.summary.mezisoucet, sleva: b.summary.sleva, zaokrouhleni: b.rounding, spropitne: b.tip,
    celkem: b.total ?? b.summary.total, dph: b.summary.dph ?? null, paticka: s.receiptFooter, vracena: b.status === 'void',
    platby: Object.entries(b.payments ?? {}).filter(([, v]) => Number(v) > 0).map(([klic, v]) => ({ klic, nazev: nazvy.get(klic) ?? null, castka: Number(v) })),
    prijato: b.tendered, vraceno: b.change, stul: b.tableName ?? null, eet: null, pasmo: s.timeZone ?? null,
  };
}

interface BonZeStanice {
  billId: number; billName: string | null; tableName: string | null; waiter: string | null; course: string | null; sentAt: string | null;
  items: { name: string; qty: number; modifiers: { name: string }[]; note: string | null; voided?: boolean }[];
}

/** Bon z obrazovky stanice → data pro papír. `chod` překládá volající (názvy chodů má UI). */
export function bonZeStanice(b: BonZeStanice, v: { stanice: string | null; chod: string | null; pasmo?: string | null }): BonTisk {
  return {
    kde: b.tableName ?? b.billName ?? `#${b.billId}`, stanice: v.stanice, chod: v.chod, odeslano: b.sentAt, obsluha: b.waiter, pasmo: v.pasmo ?? null,
    polozky: b.items.map(i => ({ nazev: i.name, mnozstvi: i.qty, priplatky: i.modifiers.map(m => m.name), poznamka: i.note, storno: i.voided === true })),
  };
}

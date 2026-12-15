// Terminál — čistá pravidla (bez databáze, testuje je `npm test`): uid, množství, čas platby,
// oprávnění jednající osoby, záporná účtenka při vrácení, rozpočet času dávky.
//
// Všechno, co rozhoduje o penězích a o idempotenci, je tady jako malá funkce; SQL v terminalUctyDb.ts
// jen provádí, co tyhle funkce rozhodnou.

import { createHash, createHmac } from 'node:crypto';

// ---- uid -----------------------------------------------------------------------------

/** UUID (verze 5, varianta a) složené z hexadecimálního hashe. */
function uuidZHashe(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Stabilní UUID z textu (stejný vstup → stejné uid). Nepředvídatelné NENÍ — pro uid hostů je `uidHosta`. */
export function uidZTextu(s: string): string {
  return uuidZHashe(createHash('sha1').update(s).digest('hex'));
}

/**
 * Uid pro věci vzniklé ze serverové události (objednávka hosta): HMAC tajemstvím serveru + id podniku,
 * takže si ho nikdo nespočítá předem a dva podniky se nikdy nepotkají.
 */
export function uidHosta(teamId: number, text: string, tajemstvi: string): string {
  return uuidZHashe(createHmac('sha256', tajemstvi).update(`${teamId}|${text}`).digest('hex'));
}

/** Tajemství serveru pro `uidHosta` (bez něj by uid byla jen hash známého textu). */
export function tajemstviServeru(): string {
  return process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET || process.env.DATABASE_URL || 'terminal-uid';
}

/** Uid řádku, který vznikl rozdělením (přesunem části množství): z operace a zdrojového řádku, ať opakování nezdvojí. */
export function uidRozdelenehoRadku(teamId: number, opUid: string, zdrojUid: string): string {
  return uidZTextu(`mgr-split-line|${teamId}|${opUid}|${zdrojUid}`);
}

/** Uid dílu rozdělené položky (díl 0 zůstává na původním řádku): z operace, zdrojového řádku a pořadí dílu, ať opakování nezdvojí. */
export function uidDiluRadku(teamId: number, opUid: string, zdrojUid: string, cislo: number): string {
  return uidZTextu(`mgr-divide-line|${teamId}|${opUid}|${zdrojUid}|${cislo}`);
}

// ---- obrázek položky (F6) -------------------------------------------------------------------

/** Obrázek dlaždice: soubor nahraný do aplikace (`/api/upload/<id>`, `/api/client/img/<id>`) nebo https adresa; jinak `null`. */
export function cistaObrazek(raw: unknown): string | null {
  const s = String(raw ?? '').trim().slice(0, 500);
  if (!s) return null;
  if (/^\/api\/(upload|client\/img)\/\d{1,9}$/.test(s)) return s;
  if (/^https:\/\/[^\s<>"']+$/i.test(s)) return s;
  return null;
}

// ---- chody a stanice (F4) -----------------------------------------------------------------

export type Chod = '1' | '2' | '3' | 'takeaway';
export const CHODY: readonly Chod[] = ['1', '2', '3', 'takeaway'];

/** Chod řádku z těla požadavku: `null`/prázdné = bez chodu (platí jako 1.), jinak 1, 2, 3 nebo „s sebou“ (`takeaway`). */
export function overChod(raw: unknown): { ok: true; chod: Chod | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, chod: null };
  const t = String(raw).trim().toLowerCase();
  if (t === 'takeaway' || t === 's sebou') return { ok: true, chod: 'takeaway' };
  if (t === '1' || t === '2' || t === '3') return { ok: true, chod: t };
  return { ok: false, error: 'Neznámý chod. Použij 1, 2, 3 nebo s sebou.' };
}

/**
 * Které chody odeslat: bez volby všechno, co se podává hned (1. chod, bez chodu, „s sebou“); `2` / `3` pošle čekající chod
 * později; `all` pošle vše naráz. Chod `null` se v databázi bere jako „1“.
 */
export function chodyKOdeslani(raw: unknown): { ok: true; chody: Chod[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, chody: ['1', 'takeaway'] };
  if (String(raw).toLowerCase() === 'all') return { ok: true, chody: ['1', '2', '3', 'takeaway'] };
  const c = overChod(raw);
  if (!c.ok) return c;
  return { ok: true, chody: c.chod ? [c.chod] : ['1', 'takeaway'] };
}

const KUCHYN_SLOVA = ['jidl', 'kuchy', 'snidan', 'polev', 'hlavni', 'predkrm', 'dezert', 'dort', 'zakusk', 'burger', 'pizz', 'testovin', 'salat', 'svacin', 'obed', 'toast', 'sendvic', 'baget', 'sladk', 'slan', 'menu dne', 'koláč', 'kolac', 'pecivo', 'vegan'];
/** Výchozí stanice sekce menu podle názvu: jídlo → kuchyň, ostatní (nápoje, čaje, káva, alkohol …) → bar. */
export function vychoziDruhStanice(nazevSekce: string): 'kitchen' | 'bar' {
  const t = String(nazevSekce ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return KUCHYN_SLOVA.some(w => t.includes(w)) ? 'kitchen' : 'bar';
}

/** Která stanice dostane položky z které sekce: nastavená, jinak výchozí podle názvu (jídlo → kuchyň, jinak bar), jinak první stanice. */
export function ucinnaStanice(sekce: { title: string; stationId: number | null }, st: { id: number; kind: string | null; active: boolean }[]): number | null {
  const aktivni = st.filter(s => s.active);
  if (sekce.stationId != null && aktivni.some(s => s.id === sekce.stationId)) return sekce.stationId;
  const druh = vychoziDruhStanice(sekce.title);
  return (aktivni.find(s => s.kind === druh) ?? aktivni[0] ?? null)?.id ?? null;
}

/** Uid nového účtu, který vznikl přesunem na stůl (cíl bez uid od klienta), odvozené z operace. */
export function uidNovehoUctuZOperace(teamId: number, opUid: string): string {
  return uidZTextu(`mgr-split-bill|${teamId}|${opUid}`);
}

// ---- množství --------------------------------------------------------------------------

/**
 * Nejvyšší množství na jednom řádku. Menu zatím nezná jednotku („na váhu"), takže se prodává po celých kusech;
 * zlomky (0,01 ks za 1 % ceny) by byly slevou obejitou kolem oprávnění.
 */
export const MAX_MNOZSTVI = 99;

export type VysledekMnozstvi = { ok: true; qty: number } | { ok: false; error: string };

/** Množství řádku: celé číslo 1 až MAX_MNOZSTVI. */
export function overMnozstvi(v: unknown): VysledekMnozstvi {
  if (typeof v === 'string' && !/^\s*\d{1,4}\s*$/.test(v)) return { ok: false, error: 'Neplatné množství.' };
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_MNOZSTVI) return { ok: false, error: 'Neplatné množství.' };
  return { ok: true, qty: n };
}

export type ZmenaMnozstvi = 'beze-zmeny' | 'zvyseni' | 'snizeni';

/** Zvýšení je prodej, snížení je (částečné) storno: chce oprávnění, důvod a zápis do auditu. */
export function druhZmenyMnozstvi(stare: number, nove: number): ZmenaMnozstvi {
  if (Math.abs(nove - stare) < 1e-9) return 'beze-zmeny';
  return nove > stare ? 'zvyseni' : 'snizeni';
}

// ---- čas platby -------------------------------------------------------------------------

export const PLATBA_NEJVIC_V_MINULOSTI_MS = 24 * 3600_000;
export const PLATBA_NEJVIC_V_BUDOUCNU_MS = 5 * 60_000;

/**
 * Čas platby z tabletu (offline fronta): bere se čas z tabletu, když je rozumný — nejvýš 24 h v minulosti a nejvýš
 * 5 min v budoucnosti vůči serveru; v budoucnosti se ořízne na „teď", před otevřením účtu na čas otevření.
 * Nesmyslný nebo nečitelný čas (špatné hodiny tabletu) se ignoruje a platí čas serveru.
 */
export function casPlatby(klient: unknown, ted: Date, otevreno?: Date | null): { kdy: Date; zKlienta: boolean } {
  const server = { kdy: ted, zKlienta: false };
  if (klient == null || klient === '') return server;
  const d = klient instanceof Date ? klient : new Date(String(klient));
  const ms = d.getTime();
  if (!Number.isFinite(ms)) return server;
  if (ms > ted.getTime() + PLATBA_NEJVIC_V_BUDOUCNU_MS) return server;
  if (ms < ted.getTime() - PLATBA_NEJVIC_V_MINULOSTI_MS) return server;
  let kdy = Math.min(ms, ted.getTime());
  if (otevreno && Number.isFinite(otevreno.getTime()) && otevreno.getTime() <= ted.getTime()) kdy = Math.max(kdy, otevreno.getTime());
  return { kdy: new Date(kdy), zKlienta: true };
}

// ---- oprávnění jednající osoby --------------------------------------------------------------

export interface PravaTerminalu { storno: boolean; sleva: boolean; presun: boolean; pokladna: boolean }

/** Práva z množiny oprávnění role. */
export function pravaZOpravneni(o: { has(k: string): boolean }): PravaTerminalu {
  return { storno: o.has('terminal.storno'), sleva: o.has('terminal.sleva'), presun: o.has('terminal.presun'), pokladna: o.has('terminal.pokladna') };
}

/**
 * Citlivé operace (storno, sleva, vrácení, přesun) rozhoduje role JEDNAJÍCÍ osoby. Účet tabletu sám je nikdy nemá
 * (bílá listina tabletu: prodávat, přesun, pokladna); když za tabletem jedná odpíchnutý člověk, platí jeho role.
 * `roleJednajiciho` je null, když se role nepodařilo načíst: pak sensitivní práva zůstávají zamčená.
 */
export function pravaPodleJednajiciho(
  relace: { has(k: string): boolean },
  jednaZaTablet: boolean,
  roleJednajiciho: { has(k: string): boolean } | null,
): PravaTerminalu {
  if (!jednaZaTablet) return pravaZOpravneni(relace);
  if (!roleJednajiciho) return { storno: false, sleva: false, presun: false, pokladna: relace.has('terminal.pokladna') };
  // Pokladna (vklad/výběr) zůstává u bílé listiny tabletu, citlivé operace jdou podle osoby.
  return { ...pravaZOpravneni(roleJednajiciho), pokladna: relace.has('terminal.pokladna') || roleJednajiciho.has('terminal.pokladna') };
}

// ---- vrácení účtu = záporná účtenka v den vrácení ---------------------------------------------

export interface PosUctenkaRadek {
  final_price?: unknown; without_tax?: unknown; tips?: unknown; rounding?: unknown; cash?: unknown; card?: unknown; other?: unknown;
  other_methods?: unknown; tax_summaries?: unknown; payment_method?: unknown; currency?: unknown;
}

const cislo = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const zap = (v: number): number => (v === 0 ? 0 : Math.round(-v * 100) / 100);
const zapMapa = (m: unknown): Record<string, number> | null => {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(m as Record<string, unknown>)) { const n = Number(v); if (Number.isFinite(n)) out[k] = zap(n); }
  return out;
};

/** Hodnoty záporné účtenky (opak původní účtenky); den, čas a id doplní volající. Původní den se nemění. */
export function zapornaUctenka(orig: PosUctenkaRadek) {
  return {
    finalPrice: zap(cislo(orig.final_price)),
    withoutTax: orig.without_tax == null ? null : zap(cislo(orig.without_tax)),
    tips: zap(cislo(orig.tips)),
    rounding: zap(cislo(orig.rounding)),
    cash: zap(cislo(orig.cash)),
    card: zap(cislo(orig.card)),
    other: zap(cislo(orig.other)),
    otherMethods: zapMapa(orig.other_methods) ?? {},
    taxSummaries: zapMapa(orig.tax_summaries),
    paymentMethod: orig.payment_method == null ? null : String(orig.payment_method),
    currency: orig.currency == null ? null : String(orig.currency),
  };
}

/** Je účtenka v zrcadle vrácením z Terminálu (záporná, odkazuje na původní)? Počítá se do tržby (záporně), ne do počtu účtů. */
export function jeVraceniTerminalu(b: { orderProvider?: string | null; refundedBillId?: string | null; finalPrice: number }): boolean {
  return b.orderProvider === 'managero' && !!b.refundedBillId && b.finalPrice < 0;
}

// ---- EET 2.0: mapování platby a vrácení na záznam tržby -------------------------------------------

/** Pořadové číslo dokladu pro EET: číslo účtenky z řady pokladny (pokladna je v EET zvlášť v `id_pokl`). Jen [0-9a-zA-Z.,:;/#-_ ], nejvýš 25 znaků. */
export const eetPoradCisPlatby = (cisloUctenky: number): string => String(Math.trunc(cisloUctenky)).slice(0, 25);

/** Vlastní číslo vratky: `S` + číslo vrácené účtenky (vrátit jde účet jen jednou, takže je jednoznačné a nekoliduje s číselnou řadou účtenek). */
export const eetPoradCisVraceni = (cisloUctenky: number): string => `S${Math.trunc(cisloUctenky)}`.slice(0, 25);

/**
 * Co se hlásí jako `celk_trzba`: **to, co host zaplatil za účet** (hotovost + QR po zaokrouhlení hotovosti = `total` účtu),
 * BEZ spropitného. Spropitné je dobrovolný dar obsluze, ne protiplnění za zboží ani službu, a proto nepatří do tržby
 * (stejně jako v EET 1.0). Zaokrouhlení hotovosti do tržby patří, protože host zaplatil právě tolik.
 */
export function eetVstupZPlatby(v: { uid: string; cisloUctenky: number; uctovano: number; zaplaceno: Date }): { billRef: string; porad_cis: string; castka: number; cas: Date } {
  return { billRef: `pay:${v.uid}`, porad_cis: eetPoradCisPlatby(v.cisloUctenky), castka: Math.round(v.uctovano * 100) / 100, cas: v.zaplaceno };
}

/**
 * Vratka = nový záznam se ZÁPORNOU částkou, vlastním číslem a časem vratky (s původní tržbou se nespojuje).
 * Částka je opak toho, co se hlásilo při platbě (`puvodniCastka`), takže vratka ruší přesně to, co šlo ven.
 */
export function eetVstupZVraceni(v: { uid: string; cisloUctenky: number; puvodniCastka: number; vraceno: Date }): { billRef: string; porad_cis: string; castka: number; cas: Date } {
  return { billRef: `refund:${v.uid}`, porad_cis: eetPoradCisVraceni(v.cisloUctenky), castka: -Math.abs(Math.round(v.puvodniCastka * 100) / 100), cas: v.vraceno };
}

/**
 * Stav evidence jedné tržby, jak ho vidí tablet. `null` = EET není zapnuté (nebo se tržba neevidovala).
 *  - `sent`: Finanční správa potvrdila, `pok` je potvrzení (z playgroundu končí `-ff`, `test: true`);
 *  - `queued`: uloženo, odešle se, až to půjde (výpadek, chybí certifikát, timeout); platba je v pořádku;
 *  - `error`: uloženo, ale odeslání vázne a chce zásah (špatný certifikát nebo číslo evidenční jednotky).
 */
export type EetStavTrzby =
  | { state: 'sent'; pok: string; test: boolean }
  | { state: 'queued'; reason: string | null }
  | { state: 'error'; reason: string };

export { eetRozhodnuti, type EetNastaveniKroky } from './eetRozhodnuti.ts';

export function stavZVysledku(r: { stav: 'vypnuto' | 'nenastaveno' } | { stav: 'sent'; pok: string; test: boolean } | { stav: 'pending'; duvod: string | null } | { stav: 'error'; duvod: string }): EetStavTrzby | null {
  switch (r.stav) {
    case 'vypnuto': case 'nenastaveno': return null;
    case 'sent': return { state: 'sent', pok: r.pok, test: r.test };
    case 'pending': return { state: 'queued', reason: r.duvod };
    default: return { state: 'error', reason: r.duvod };
  }
}


// ---- rozpočet času dávky ---------------------------------------------------------------------

/** Kolik času z limitu funkce se dávka smí „utratit", než přestane brát další operace. */
export const DAVKA_ROZPOCET_MS = 40_000;

/** Rozpočet dávky: dokud se vejde další operace, `smiPokracovat` je true. */
export function rozpocetDavky(start: number, limitMs: number = DAVKA_ROZPOCET_MS, hodiny: () => number = Date.now) {
  return {
    zbyva: () => Math.max(0, limitMs - (hodiny() - start)),
    smiPokracovat: () => hodiny() - start < limitMs,
  };
}

// ---- přepnutí zdroje tržeb ----------------------------------------------------------------------

/** Smí se zdroj tržeb přepnout? Otevřené účty Terminálu by po odchodu z Terminálu nešlo zaplatit ani stornovat (409). */
export function smiPrepnoutZdroj(zdrojTed: string, zdrojPo: string, otevrenychUctu: number): { ok: true } | { ok: false; error: string } {
  if (zdrojTed === 'terminal' && zdrojPo !== 'terminal' && otevrenychUctu > 0) {
    return { ok: false, error: `V Terminálu je ${otevrenychUctu} otevřených účtů. Nejdřív je zaplať nebo stornuj, potom jde zdroj tržeb přepnout.` };
  }
  return { ok: true };
}

/**
 * Smí se účtenka z pokladny partnera započítat? Po dobu, kdy tržby psal Terminál ([od, do), do = null znamená dosud),
 * se účtenky partnera ignorují — jinak by se při zpětném načtení dne z partnera tržba spočítala dvakrát.
 * Účtenky Terminálu (`managero`) se okno netýká.
 */
export function ucetPartneraMimoOknoTerminalu(cas: Date | null, od: Date | null, doKdy: Date | null): boolean {
  if (!od || !cas) return true;
  if (cas.getTime() < od.getTime()) return true;
  if (doKdy && cas.getTime() >= doKdy.getTime()) return true;
  return false;
}

// ---- objednávka hosta: varianta a příplatky -------------------------------------------------------

export type VolbaVarianty = { ok: true; variantaId: number | null } | { ok: false; error: string; status: number };

/**
 * Kterou variantu účtovat. Obsluha musí vybrat velikost, když ji položka má. Host velikost nevybírá (hostovské menu ukazuje
 * jen základní cenu): bez volby se účtuje cena z menu bez varianty, ať host nezaplatí jinou cenu, než jakou viděl.
 */
export function vyberVariantu(host: boolean, variantId: number | null | undefined, idVariant: number[]): VolbaVarianty {
  if (!idVariant.length) {
    return variantId != null && !host ? { ok: false, error: 'Položka nemá velikosti.', status: 400 } : { ok: true, variantaId: null };
  }
  if (variantId == null) return host ? { ok: true, variantaId: null } : { ok: false, error: 'Vyber velikost.', status: 400 };
  return idVariant.includes(Number(variantId)) ? { ok: true, variantaId: Number(variantId) } : { ok: false, error: 'Taková velikost u položky není.', status: 400 };
}

/**
 * Cena „od“ pro dlaždici: nejlevnější varianta (nebo základní cena) + nejlevnější možný povinný výběr
 * (skupiny s `min` > 0: `min` nejlevnějších příplatků z každé). Částky v Kč, počítá se v haléřích.
 */
export function cenaOd(zaklad: number, varianty: { price: number }[], skupiny: { min: number; modifiers: { price: number }[] }[]): number {
  const h = (kc: number) => Math.round((Number(kc) + Number.EPSILON) * 100);
  let c = varianty.length ? Math.min(...varianty.map(v => h(v.price))) : h(zaklad);
  for (const g of skupiny) {
    const kolik = Math.max(0, Math.floor(Number(g.min) || 0));
    if (!kolik) continue;
    const ceny = g.modifiers.map(m => h(m.price)).sort((a, b) => a - b).slice(0, kolik);
    c += ceny.reduce((s, x) => s + x, 0);
  }
  return c / 100;
}

/** Počty vybraných příplatků proti skupinám; host povinný výběr (min) nesplňuje, takže se u něj nevyžaduje. */
export function zkontrolujPriplatky(skupiny: { id: number; min: number; max: number }[], poSkupine: ReadonlyMap<number, number>, host: boolean): { error: string } | null {
  for (const g of skupiny) {
    const n = poSkupine.get(g.id) ?? 0;
    if (!host && n < (Number(g.min) || 0)) return { error: 'Chybí povinný výběr (příplatek).' };
    if (n > Math.max(Number(g.max) || 1, 1)) return { error: 'Vybráno víc příplatků, než je dovoleno.' };
  }
  return null;
}

/** Přičte vrácení z Terminálu (zápornou účtenku) do denního souhrnu: sníží tržbu a platby, přidá vrácení, nezvýší počet účtů. */
export function pricistVraceniTerminalu(
  out: {
    refundCount: number; refundTotal: number; total: number; cash: number; card: number; other: number; methods: Record<string, number>;
    tips: number; tipsCash: number; tipsCard: number; tipsOther: number; withoutTax: number | null;
  },
  b: { finalPrice: number; tips: number; withoutTax: number | null; buckets: { cash: number; card: number; other: number; methods: Record<string, number> } },
): void {
  out.refundCount++; out.refundTotal += -b.finalPrice;
  out.total += b.finalPrice;
  out.cash += b.buckets.cash; out.card += b.buckets.card; out.other += b.buckets.other;
  for (const [m, v] of Object.entries(b.buckets.methods)) out.methods[m] = (out.methods[m] ?? 0) + v;
  out.tips += b.tips;
  const c = Math.abs(b.buckets.cash), k = Math.abs(b.buckets.card), o = Math.abs(b.buckets.other);
  if (c >= k && c >= o) out.tipsCash += b.tips; else if (k >= o) out.tipsCard += b.tips; else out.tipsOther += b.tips;
  if (out.withoutTax != null) out.withoutTax = b.withoutTax != null ? out.withoutTax + b.withoutTax : null;
}

// ---- menu: změna cen variant ----------------------------------------------------------------------

/**
 * Mění odeslané varianty ceny nebo jejich sadu? Pošle-li editor `variants` beze změny (stejná sada, stejné ceny), není to změna cen
 * a stačí `menu.upravit`; nová varianta (bez id), cizí id, chybějící varianta nebo jiná cena už chtějí `menu.ceny`.
 */
export function variantyMeniCeny(ulozene: { id: number; price: number }[], odeslane: { id?: unknown; price?: unknown }[]): boolean {
  if (ulozene.length !== odeslane.length) return true;
  const podleId = new Map(ulozene.map(v => [Number(v.id), Math.round(Number(v.price) * 100)]));
  for (const v of odeslane) {
    const id = Number(v.id);
    if (!Number.isInteger(id) || !podleId.has(id)) return true;
    if (Math.round(Number(v.price) * 100) !== podleId.get(id)) return true;
  }
  return false;
}

/**
 * Offline platba z fronty tabletu, jejíž `version` už na serveru nesedí (mezitím doběhly operace téhož účtu z fronty, host objednal, jiný tablet).
 * Platbu nezahazujeme: když je částka účtu stejná, jakou obsluha při placení viděla, zapíše se s aktuální verzí.
 * Jinak se nezapíše a klient ji nechá ve frontě „ke kontrole" (peníze už jsou vybrané, rozdíl musí posoudit člověk).
 */
export function rozhodniOfflinePlatbu(v: { offline: boolean; verzeKlient: number | null; verzeServer: number; totalKlient: number | null; totalServer: number }):
  | { akce: 'verze-sedi'; verze: number } | { akce: 'prevzit-verzi'; verze: number } | { akce: 'ke-kontrole'; rozdil: number } {
  if (v.verzeKlient == null || v.verzeKlient === v.verzeServer) return { akce: 'verze-sedi', verze: v.verzeServer };
  if (!v.offline) return { akce: 'verze-sedi', verze: v.verzeKlient }; // online: nesedí → 409 a obsluha zopakuje
  const r = Math.round((v.totalServer - (v.totalKlient ?? NaN)) * 100) / 100;
  if (v.totalKlient != null && Math.abs(r) < 0.005) return { akce: 'prevzit-verzi', verze: v.verzeServer };
  return { akce: 'ke-kontrole', rozdil: Number.isFinite(r) ? r : 0 };
}


/** product_id prodeje: napojení na Storyous (pos_product_id), jinak vlastní `m:…`. Receptury a sklad jedou přes product_id. */
export const idProduktu = (posProductId: unknown, vlastni: string): string => {
  const p = typeof posProductId === 'string' ? posProductId.trim() : '';
  return p || vlastni;
};

// ---- volná položka (S6) ----
export const VOLNA_PRODUCT_ID = 'x:volna';
export const VOLNA_CENA_MAX = 100_000;

/** Vstup volné položky: název 1–80 znaků, cena 0–100 000 (na haléře). */
export function overVolnou(raw: unknown): { ok: true; name: string; price: number } | { ok: false; error: string } {
  const c = raw && typeof raw === 'object' ? raw as any : {};
  const name = String(c.name ?? '').replace(/\s+/g, ' ').trim();
  if (name.length < 1 || name.length > 80) return { ok: false, error: 'Název volné položky musí mít 1 až 80 znaků.' };
  const price = typeof c.price === 'string' ? Number(c.price.replace(',', '.')) : Number(c.price);
  if (c.price === null || c.price === '' || !Number.isFinite(price) || price < 0 || price > VOLNA_CENA_MAX) return { ok: false, error: 'Cena volné položky musí být od 0 do 100 000.' };
  return { ok: true, name, price: Math.round(price * 100) / 100 };
}

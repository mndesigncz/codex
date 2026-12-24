// Položky účtenek — čistá logika (bez databáze a bez Reactu).
//
// K účtence jde (nepovinně) připsat, co na ní bylo: název, množství, jednotka
// a cena za celý řádek, jak ji účtenka tiskne. Z toho tady vzniká:
//  - našeptávání ze skladu a z dřívějších nákupů (nahoře naposledy a nejčastěji
//    kupované, hledá se bez háčků);
//  - součet proti částce účtenky (chybí → doplní se, nesedí → klidná poznámka);
//  - převod do jednotky skladu (6 × 1 l mléka vedeného po litrech, 500 g kávy
//    vedené po kilech, 2 l džusu vedeného po lahvích o 1 000 ml);
//  - hlídání zdražení: jednotková cena proti minulému nákupu téže věci.
//
// Server (lib/uctenkyPolozkyDb.ts), formulář i ukázka /demo počítají odsud, ať
// člověk vidí před uložením přesně to, co se uloží. `npm test` soubor načítá
// přímo Nodem: relativní importy s příponou, žádné `@/`.

import { cenaZFormulare, MAX_CENA, naHalere } from './cena.ts';
import { proHledani } from './hledani.ts';
import { ocistiKlic } from './idempotenceKlic.ts';
import { faktorJednotky, normJednotka, rodinaJednotky } from './jednotky.ts';

/** O kolik procent musí jednotková cena stoupnout, aby se to hlásilo. Pod tím je to běžný pohyb ceny. */
export const PRAH_ZDRAZENI_PCT = 10;
/** Nejvíc řádků na jedné účtence. */
export const MAX_POLOZEK_UCTENKY = 100;
export const MAX_MNOZSTVI = 100_000;
/** Kolik dní zpátky se bere historie nákupů. */
export const HISTORIE_NAKUPU_DNI = 400;

const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

// ---------------------------------------------------------------------------
// Řádky
// ---------------------------------------------------------------------------

/** Řádek účtenky, jak chodí přes API (GET /api/receipts → items). */
export interface PolozkaUctenky {
  id: number | null;
  /** Klíč řádku z prohlížeče: opakované odeslání nezaloží druhý. */
  key: string;
  name: string;
  qty: number;
  unit: string;
  /** Cena za celý řádek (ne za kus); null = nevyplněná, ne nula. */
  price: number | null;
  /** Položka skladu, na kterou je řádek napojený. */
  itemId: number | null;
  /** Kolik se z řádku skutečně naskladnilo (v jednotce skladu); null = nic. */
  stockedQty: number | null;
}

/** Co o položce skladu potřebuje převod: v čem se vede a kolik je v balení (už zděděné z kategorie). */
export interface JednotkaSkladu { unit: string; packageSize: number | null; contentUnit: string | null }

/** Množství z pole: česká čárka i tečka, větší než nula; jinak null. */
export function mnozstviZPole(raw: unknown): number | null {
  const s = String(raw ?? '').replace(/\s/g, '').replace(',', '.');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = r3(Number(s));
  return n > 0 && n <= MAX_MNOZSTVI ? n : null;
}

/** Nejvyšší částka účtenky (sloupec je INTEGER; nad ním by databáze zápis odmítla nesrozumitelně). */
export const MAX_CASTKA_UCTENKY = 99_999_999;

const hrubeCislo = (raw: unknown): number => (typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')));

/**
 * Částka účtenky z těla požadavku na celé jednotky měny. Prázdná = null (dopočítá se z položek).
 * Text, který číslo není, záporná a přes strop se odmítnou s důvodem; dřív z nich byla tiše nula
 * nebo hláška, že se účtenky „ještě připravují".
 */
export function castkaUctenky(raw: unknown): { ok: true; hodnota: number | null } | { ok: false; chyba: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, hodnota: null };
  const n = hrubeCislo(raw);
  if (!Number.isFinite(n) || n < 0) return { ok: false, chyba: 'Částka účtenky musí být číslo, třeba 1 250.' };
  if (n > MAX_CASTKA_UCTENKY) return { ok: false, chyba: 'Částka účtenky může být nejvýš 99 999 999.' };
  return { ok: true, hodnota: Math.round(n) };
}

export type OcistenePolozky = { ok: true; polozky: PolozkaUctenky[] } | { ok: false; chyba: string };

/** Řádky z těla požadavku. Jeden vadný řádek odmítne celé uložení — nic se tiše neztratí. */
export function cistePolozky(raw: unknown): OcistenePolozky {
  if (!Array.isArray(raw)) return { ok: false, chyba: 'Položky účtenky přišly v nečekaném tvaru.' };
  if (raw.length > MAX_POLOZEK_UCTENKY) return { ok: false, chyba: `Na účtenku se vejde nejvýš ${MAX_POLOZEK_UCTENKY} položek.` };
  const polozky: PolozkaUctenky[] = [];
  const klice = new Set<string>();
  for (const r of raw as any[]) {
    const name = String(r?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!name) return { ok: false, chyba: 'Každá položka účtenky potřebuje název.' };
    const qty = mnozstviZPole(r?.qty);
    if (qty == null) return { ok: false, chyba: `Množství u „${name}“ musí být číslo větší než nula.` };
    const cena = cenaZFormulare(r?.price);
    if (!cena.ok) return { ok: false, chyba: `Cena u „${name}“ musí být číslo, třeba 123,45.` };
    // Přes strop se cena dřív potichu ořízla na milion a uložila se jiná, než člověk napsal.
    if (r?.price != null && hrubeCislo(r.price) > MAX_CENA) return { ok: false, chyba: `Cena u „${name}“ může být nejvýš 1 000 000.` };
    const key = ocistiKlic(r?.key);
    if (!key || klice.has(key)) return { ok: false, chyba: 'Položky účtenky přišly v nečekaném tvaru.' };
    klice.add(key);
    const itemId = Number(r?.itemId);
    polozky.push({
      id: null, key, name, qty, unit: String(r?.unit ?? '').trim().slice(0, 12) || 'ks', price: cena.hodnota,
      itemId: r?.itemId != null && Number.isInteger(itemId) && itemId > 0 ? itemId : null, stockedQty: null,
    });
  }
  return { ok: true, polozky };
}

/** Řádky z odpovědi API (starší server je neposílá = prázdno). */
export function vyberPolozky(raw: unknown): PolozkaUctenky[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r: any) => r && typeof r.name === 'string').map((r: any) => ({
    id: Number.isFinite(Number(r.id)) && r.id != null ? Number(r.id) : null,
    key: String(r.key ?? `radek-${r.id}`), name: r.name, qty: Number(r.qty) || 0, unit: String(r.unit ?? 'ks'),
    price: r.price == null || !Number.isFinite(Number(r.price)) ? null : Number(r.price),
    itemId: r.itemId == null ? null : Number(r.itemId),
    stockedQty: r.stockedQty == null ? null : Number(r.stockedQty),
  }));
}

// ---------------------------------------------------------------------------
// Součet proti částce
// ---------------------------------------------------------------------------

export interface SoucetPolozek { soucet: number; sCenou: number; bezCeny: number }

export function soucetPolozek(polozky: readonly { price: number | null }[]): SoucetPolozek {
  let soucet = 0, sCenou = 0;
  for (const p of polozky) if (p.price != null) { soucet += p.price; sCenou++; }
  return { soucet: naHalere(soucet), sCenou, bezCeny: polozky.length - sCenou };
}

/**
 * Částka, která se doplní, když ji člověk nevyplnil: součet na celé jednotky
 * (částka účtenky se vede celá). Když řádku cena chybí, nedoplní se nic —
 * neúplný součet by výdaj tiše podhodnotil.
 */
export function castkaZPolozek(polozky: readonly { price: number | null }[]): number | null {
  const s = soucetPolozek(polozky);
  return s.sCenou > 0 && s.bezCeny === 0 ? Math.round(s.soucet) : null;
}

export type Porovnani =
  | { stav: 'nic' }
  | { stav: 'sedi'; soucet: number }
  /** Některý řádek nemá cenu: rozdíl proti částce by nic neříkal, dokud položky nejsou přes ni. */
  | { stav: 'neuplne'; soucet: number; bezCeny: number }
  /** Kladný rozdíl = položky jsou víc než částka. */
  | { stav: 'nesedi'; soucet: number; rozdil: number };

/** Součet položek proti částce. Rozdíl do jedné jednotky je zaokrouhlení (143,40 → 143), ne chyba. */
export function porovnejSCastkou(castka: number | null, polozky: readonly { price: number | null }[]): Porovnani {
  const s = soucetPolozek(polozky);
  if (s.sCenou === 0) return { stav: 'nic' };
  const rozdil = castka == null ? 0 : naHalere(s.soucet - castka);
  if (s.bezCeny > 0 && rozdil < 1) return { stav: 'neuplne', soucet: s.soucet, bezCeny: s.bezCeny };
  if (castka == null || Math.abs(rozdil) < 1) return { stav: 'sedi', soucet: s.soucet };
  return { stav: 'nesedi', soucet: s.soucet, rozdil };
}

// ---------------------------------------------------------------------------
// Jednotky
// ---------------------------------------------------------------------------

/** Kolik `na` je jedna `z`; null = převést nejde (kusy na kila). */
function pomer(z: unknown, na: unknown): number | null {
  const a = normJednotka(z), b = normJednotka(na);
  if (a === b) return 1;
  const ra = rodinaJednotky(a), rb = rodinaJednotky(b);
  // Rodina „ks" je sběrná (balení, lahev, bedna…): různá slova v ní se nerovnají.
  return ra === rb && ra !== 'ks' ? faktorJednotky(a) / faktorJednotky(b) : null;
}

/** Kolik jednotek skladu je jedna jednotka z účtenky; null = nejde převést. */
export function pomerKeSkladu(jednotka: unknown, s: JednotkaSkladu): number | null {
  const primo = pomer(jednotka, s.unit);
  if (primo != null) return primo;
  const velikost = Number(s.packageSize) || 0;
  if (velikost <= 0 || !s.contentUnit) return null;
  const obsah = pomer(jednotka, s.contentUnit);
  return obsah == null ? null : obsah / velikost;
}

/**
 * Kolik jednotek obsahu (ks, ml, g) je v jedné jednotce z účtenky u položky vedené po baleních;
 * null u položky bez balení nebo když převést nejde. Ukládá se k řádku účtenky v den nákupu.
 */
export function obsahJednotky(jednotka: unknown, s: JednotkaSkladu | null | undefined): number | null {
  const velikost = Number(s?.packageSize) || 0;
  if (!s || velikost <= 0 || !s.contentUnit) return null;
  const p = pomerKeSkladu(jednotka, s);
  return p == null ? null : Math.round(p * velikost * 1e6) / 1e6;
}

/** Množství z účtenky v jednotce skladu (na tisíciny); null = nejde převést. */
export function mnozstviDoSkladu(qty: number, jednotka: unknown, s: JednotkaSkladu): number | null {
  const p = pomerKeSkladu(jednotka, s);
  return p == null ? null : r3(qty * p);
}

/** Základní nabídka jednotek u řádku, který na sklad napojený není. */
export const JEDNOTKY_UCTENKY = ['ks', 'balení', 'kg', 'g', 'l', 'ml'] as const;

/** Jednotky, ze kterých jde u řádku vybrat: u napojeného jen ty, které umíme převést na sklad. */
export function nabidkaJednotekUctenky(s: JednotkaSkladu | null, aktualni?: string): string[] {
  const zaklad = s
    ? [s.unit, ...JEDNOTKY_UCTENKY.filter(j => pomerKeSkladu(j, s) != null)]
    : [...JEDNOTKY_UCTENKY];
  if (aktualni) zaklad.push(aktualni);
  const videno = new Set<string>();
  return zaklad.filter(j => { const k = normJednotka(j); if (!k || videno.has(k)) return false; videno.add(k); return true; });
}

export interface JednotkovaCena { cena: number; jednotka: string }

/**
 * Cena za jednotku, ve které se dá porovnávat: u napojeného řádku za jednotku
 * skladu (lahev, kg), jinak za litr / kilo, a u ostatních za to, co je napsané.
 * Nezaokrouhluje — z půlhaléřů by se u víček na kelímky ztratila procenta.
 */
export function jednotkovaCena(p: { price: number | null; qty: number; unit: string; obsah?: number | null }, sklad?: JednotkaSkladu | null): JednotkovaCena | null {
  if (p.price == null || !(p.price > 0) || !(p.qty > 0)) return null;
  const zaJednu = p.price / p.qty;
  // Nákup si pamatuje, kolik obsahu (kusů, ml) v něm tehdy bylo: cena za dnešní balení se počítá
  // z toho, ne z dnešní velikosti balení. Jinak změna „50 ks v balení" na „100 ks" zpětně
  // přepočítala jen nákupy psané v kusech a ze +30 % udělala +160 % (nález N46).
  const velikost = Number(sklad?.packageSize) || 0;
  if (sklad && p.obsah != null && p.obsah > 0 && velikost > 0) return { cena: (zaJednu / p.obsah) * velikost, jednotka: normJednotka(sklad.unit) };
  const kSkladu = sklad ? pomerKeSkladu(p.unit, sklad) : null;
  if (sklad && kSkladu) return { cena: zaJednu / kSkladu, jednotka: normJednotka(sklad.unit) };
  const j = normJednotka(p.unit) || 'ks';
  const rodina = rodinaJednotky(j);
  return rodina === 'ks' ? { cena: zaJednu, jednotka: j } : { cena: zaJednu / faktorJednotky(j), jednotka: rodina };
}

// ---------------------------------------------------------------------------
// Historie nákupů a zdražení
// ---------------------------------------------------------------------------

/** Jeden dřívější nákup věci: řádek účtenky, nebo řádek přijaté objednávky s cenou. */
export interface Nakup {
  name: string;
  itemId: number | null;
  qty: number;
  unit: string;
  price: number | null;
  /** Kolik obsahu (ks, ml) bylo v jedné jednotce v den nákupu (`obsahJednotky`); starší řádky a objednávky ho nemají. */
  obsah?: number | null;
  /** Den nákupu „RRRR-MM-DD". */
  date: string;
  supplier: string | null;
  receiptId: number | null;
  /** Pořadí v rámci dne (vyšší = později zapsané). */
  poradi: number;
}

export interface PolozkaSkladuNakup extends JednotkaSkladu { id: number; name: string; unitCost?: number | null }

/** Název pro porovnání: „Mléko  plnotučné" = „mleko plnotucne". */
export const klicNazvu = (s: unknown): string => proHledani(s).replace(/\s+/g, ' ');

/**
 * Čí nákup to je. Napojený řádek patří k položce skladu; nenapojený se stejným
 * názvem taky (mléko zapsané na účtenku dřív, než ho někdo založil ve skladu).
 */
export function klicPolozky(p: { itemId: number | null; name: string }, skladPodleNazvu: ReadonlyMap<string, number>): string {
  const id = p.itemId ?? skladPodleNazvu.get(klicNazvu(p.name)) ?? null;
  return id != null ? `s${id}` : `n${klicNazvu(p.name)}`;
}

export function mapaNazvu(sklad: readonly { id: number; name: string }[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of sklad) { const k = klicNazvu(s.name); if (k && !m.has(k)) m.set(k, s.id); }
  return m;
}

/** Cena jednoho dřívějšího nákupu, jak ji dostane formulář. */
export interface CenaNakupu { date: string; cena: number; jednotka: string; receiptId: number | null; supplier: string | null }

export interface Zdrazeni { pct: number; stara: number; nova: number; jednotka: string; den: string; dodavatel: string | null }

const noveDriv = (a: { date: string; poradi: number }, b: { date: string; poradi: number }) =>
  b.date.localeCompare(a.date) || b.poradi - a.poradi;

/** O kolik je `nova` dražší než `minule`; null, když není, je pod prahem nebo se nedá porovnat (kusy s kily). */
export function porovnejCenu(nova: JednotkovaCena | null, minule: CenaNakupu | null | undefined, prah = PRAH_ZDRAZENI_PCT): Zdrazeni | null {
  if (!nova || !minule || !(minule.cena > 0) || nova.jednotka !== minule.jednotka) return null;
  const presne = (nova.cena / minule.cena - 1) * 100;
  if (Math.round(presne * 10) / 10 < prah) return null;
  return { pct: Math.round(presne), stara: minule.cena, nova: nova.cena, jednotka: nova.jednotka, den: minule.date, dodavatel: minule.supplier };
}

/** Ceny před nákupem ze dne `den` (vlastní účtenka se nepočítá), od nejnovější. */
export function drivejsiCeny(ceny: readonly CenaNakupu[], den: string, bezUctenky?: number | null): CenaNakupu[] {
  // Týž den rozhoduje pořadí zápisu: u nové účtenky (bez id) je „minule" i dnešní dřívější nákup.
  return ceny.filter(c => c.date < den ? bezUctenky == null || c.receiptId !== bezUctenky
    : c.date === den && (bezUctenky == null || c.receiptId == null || c.receiptId < bezUctenky));
}

/** Poslední cena před nákupem ze dne `den`. Podle ní se předvyplňuje cena nového řádku. */
export function minulaCena(ceny: readonly CenaNakupu[], den: string, bezUctenky?: number | null): CenaNakupu | null {
  return drivejsiCeny(ceny, den, bezUctenky)[0] ?? null;
}

/**
 * Cena, proti které se hlásí zdražení: z posledních dvou dřívějších nákupů ta vyšší. Jednorázová
 * akce (cukr 30 → 20 → 30 Kč) tak není „+50 %"; věc dvakrát po sobě koupená levněji už ano.
 */
export function srovnavaciCena(drivejsi: readonly CenaNakupu[]): CenaNakupu | null {
  const [a, b] = drivejsi;
  if (!a) return null;
  return b && b.jednotka === a.jednotka && b.cena > a.cena ? b : a;
}

// ---------------------------------------------------------------------------
// Našeptávání
// ---------------------------------------------------------------------------

export interface NavrhPolozky {
  key: string;
  name: string;
  itemId: number | null;
  sklad: JednotkaSkladu | null;
  /** Jednotka posledního nákupu, bez něj jednotka skladu. */
  unit: string;
  pocet: number;
  /** Nejvyšší = koupeno nedávno a často; 0 = zatím nikdy. */
  skore: number;
  /** Poslední ceny od nejnovější (za porovnatelnou jednotku); bez práva na ceny prázdné. */
  ceny: CenaNakupu[];
  /** Nákupní cena ze skladu za jeho jednotku — jen k předvyplnění, dokud věc nebyla na žádné účtence. */
  cenaSkladu: number | null;
}
export interface NavrhDodavatele { name: string; pocet: number; skore: number }

const dniMezi = (od: string, doD: string) => (Date.parse(`${doD}T00:00:00Z`) - Date.parse(`${od}T00:00:00Z`)) / 86_400_000;
/** Váha jednoho nákupu: dnešní 1, po měsíci polovina. Součet tak řadí „naposledy a nejčastěji" jedním číslem. */
export const vahaNakupu = (den: string, dnes: string): number => {
  const d = dniMezi(den, dnes);
  return Number.isFinite(d) ? 0.5 ** (Math.max(0, d) / 30) : 0;
};

export interface VstupNavrhu {
  sklad: readonly PolozkaSkladuNakup[];
  /** Nákupy podniku; `price` je null tam, kam se divák nesmí dívat. */
  nakupy: readonly Nakup[];
  dnes: string;
  /** Kolik posledních cen poslat ke každé věci. */
  cen?: number;
}

/** Seznam věcí k našeptávání: všechno ze skladu a všechno, co už na nějaké účtence bylo. */
export function sestavNavrhy({ sklad, nakupy, dnes, cen = 6 }: VstupNavrhu): NavrhPolozky[] {
  const podleId = new Map(sklad.map(s => [s.id, s]));
  const nazvy = mapaNazvu(sklad);
  const skupiny = new Map<string, Nakup[]>();
  for (const n of nakupy) {
    // Položka ze skladu mezitím smazaná: nákup se drží podle názvu.
    const zive = n.itemId != null && !podleId.has(n.itemId) ? { ...n, itemId: null } : n;
    const k = klicPolozky(zive, nazvy);
    const s = skupiny.get(k); if (s) s.push(zive); else skupiny.set(k, [zive]);
  }
  const out: NavrhPolozky[] = [];
  const pridej = (key: string, s: PolozkaSkladuNakup | null, radky: Nakup[]) => {
    radky.sort(noveDriv);
    const j = s ? { unit: s.unit, packageSize: s.packageSize, contentUnit: s.contentUnit } : null;
    const ceny: CenaNakupu[] = [];
    for (const n of radky) {
      if (ceny.length >= cen) break;
      const c = jednotkovaCena(n, j);
      if (c) ceny.push({ date: n.date, ...c, receiptId: n.receiptId, supplier: n.supplier });
    }
    const posledni = radky[0];
    const unit = posledni && (!j || pomerKeSkladu(posledni.unit, j) != null) ? posledni.unit : j?.unit ?? 'ks';
    out.push({
      key, name: s?.name ?? posledni.name, itemId: s?.id ?? null, sklad: j, unit,
      pocet: radky.length, skore: Math.round(radky.reduce((a, n) => a + vahaNakupu(n.date, dnes), 0) * 1000) / 1000, ceny,
      cenaSkladu: s?.unitCost != null && s.unitCost > 0 ? s.unitCost : null,
    });
  };
  for (const s of sklad) pridej(`s${s.id}`, s, skupiny.get(`s${s.id}`) ?? []);
  for (const [k, radky] of skupiny) if (k.startsWith('n')) pridej(k, null, radky);
  return out.sort((a, b) => b.skore - a.skore || a.name.localeCompare(b.name, 'cs'));
}

/** Dodavatelé z účtenek a z adresáře; „MAKRO" a „Makro" jsou jeden (platí poslední zápis). */
export function sestavDodavatele(nakupy: readonly { supplier: string | null; date: string }[], adresar: readonly string[], dnes: string): NavrhDodavatele[] {
  const m = new Map<string, NavrhDodavatele & { posledni: string }>();
  for (const jmeno of adresar) {
    const k = klicNazvu(jmeno);
    if (k && !m.has(k)) m.set(k, { name: jmeno.trim(), pocet: 0, skore: 0, posledni: '9999' });
  }
  for (const n of nakupy) {
    const k = klicNazvu(n.supplier);
    if (!k) continue;
    const z = m.get(k) ?? { name: String(n.supplier).trim(), pocet: 0, skore: 0, posledni: n.date };
    if (n.date > z.posledni) { z.name = String(n.supplier).trim(); z.posledni = n.date; }
    z.pocet++; z.skore += vahaNakupu(n.date, dnes);
    m.set(k, z);
  }
  return [...m.values()].map(({ posledni: _p, ...d }) => ({ ...d, skore: Math.round(d.skore * 1000) / 1000 }))
    .sort((a, b) => b.skore - a.skore || a.name.localeCompare(b.name, 'cs'));
}

/**
 * Návrhy k napsanému textu. Musí sedět všechna slova dotazu („mleko plno"),
 * první jdou názvy, které dotazem začínají, pak ty, kde jím začíná slovo;
 * uvnitř skupiny drží pořadí od naposledy a nejčastěji kupovaných.
 */
export function hledejNavrhy<T extends { name: string }>(navrhy: readonly T[], dotaz: string, limit = 6): T[] {
  const d = klicNazvu(dotaz);
  if (!d) return navrhy.slice(0, limit);
  const slova = d.split(' ');
  const skupiny: T[][] = [[], [], []];
  for (const n of navrhy) {
    const k = klicNazvu(n.name);
    if (!slova.every(s => k.includes(s))) continue;
    skupiny[k.startsWith(d) ? 0 : ` ${k}`.includes(` ${slova[0]}`) ? 1 : 2].push(n);
  }
  return skupiny.flat().slice(0, limit);
}

/** Cena řádku podle poslední známé ceny: 6 ks × 23,90. Null, když ji neznáme nebo jednotka nesedí. */
export function cenaZMinula(navrh: Pick<NavrhPolozky, 'ceny' | 'sklad' | 'cenaSkladu'>, qty: number | null, unit: string, den: string): number | null {
  const minule: JednotkovaCena | null = minulaCena(navrh.ceny, den) ?? navrh.ceny[0]
    ?? (navrh.sklad && navrh.cenaSkladu ? { cena: navrh.cenaSkladu, jednotka: normJednotka(navrh.sklad.unit) } : null);
  if (!minule || qty == null) return null;
  // Jednotková cena jednoho kusu v zadané jednotce řekne poměr k jednotce, ve které je poslední cena.
  const jedna = jednotkovaCena({ price: 1, qty: 1, unit }, navrh.sklad);
  if (!jedna || jedna.jednotka !== minule.jednotka) return null;
  return naHalere((minule.cena / jedna.cena) * qty);
}

// ---------------------------------------------------------------------------
// Přehled „Zdražilo"
// ---------------------------------------------------------------------------

export interface RadekZdrazeni extends Zdrazeni {
  key: string; name: string; itemId: number | null;
  /** Den posledního nákupu, u koho a z které účtenky. */
  novyDen: string; novyDodavatel: string | null; receiptId: number | null;
}

/**
 * Co zdražilo: u každé věci poslední nákup proti předchozím (`srovnavaciCena`), když se
 * poslední nákup stal od `od`. Věc, která mezitím zlevnila zpátky, v přehledu není.
 */
export function coZdrazilo(sklad: readonly PolozkaSkladuNakup[], nakupy: readonly Nakup[], od: string, prah = PRAH_ZDRAZENI_PCT): RadekZdrazeni[] {
  const dnes = nakupy.reduce((m, n) => (n.date > m ? n.date : m), od);
  const out: RadekZdrazeni[] = [];
  for (const n of sestavNavrhy({ sklad, nakupy: nakupy.filter(x => x.price != null), dnes, cen: 8 })) {
    const posledni = n.ceny[0];
    if (!posledni || posledni.date < od) continue;
    // Dva řádky téže věci na jedné účtence (akce 1 + 1) nejsou zdražení — porovnává se s jiným nákupem.
    const minule = srovnavaciCena(n.ceny.filter((c, i) => i > 0 && (posledni.receiptId == null || c.receiptId !== posledni.receiptId)));
    const z = porovnejCenu(posledni, minule, prah);
    if (z) out.push({ ...z, key: n.key, name: n.name, itemId: n.itemId, novyDen: posledni.date, novyDodavatel: posledni.supplier, receiptId: posledni.receiptId });
  }
  return out.sort((a, b) => b.pct - a.pct || b.novyDen.localeCompare(a.novyDen));
}

export function vyberZdrazilo(raw: any): { radky: RadekZdrazeni[]; dni: number; porovnano: number } {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) throw new Error('Přehled zdražení přišel v nečekaném tvaru.');
  if (typeof raw.error === 'string' && raw.error) throw new Error(raw.error);
  return { radky: raw.items, dni: Number(raw.days) || 0, porovnano: Number(raw.compared) || 0 };
}

// Sklad a výroba — čisté výpočty pro widgety a nástroj stránky Sklad (kolo 69, balík B3).
//
// Čistý modul bez Reactu a bez `@/` importů: bere ho oblast widgetů
// (components/widgety/oblasti/sklad.tsx), nástroj Skladu (Inventory.tsx)
// i testy (`npm test` pouští .ts přímo v Node). Dřív si každé místo
// počítalo „co dochází", „co koupit" a „kolik leží na regálech" samo a čísla
// se rozjela (N7, N8) — proto jeden výpočet tady.

import { baleniPolozky } from './packaging.ts';
import { cenaZFormulare, naHalere } from './cena.ts';

// ---------------------------------------------------------------------------
// Předávání mezi widgetem a nástrojem
// ---------------------------------------------------------------------------

/**
 * Widget žádá nástroj Skladu o akci (otevřít nákupní seznam, upravit
 * položku). Na stránce Sklad ho nástroj slyší hned (událost), z jiné stránky
 * (Přehled) si žádost počká v sessionStorage, než se nástroj po přechodu
 * připojí — layout předává pohledu jen jméno kategorie, ne akci.
 */
export const UDALOST_NAKUP = 'managero:sklad-nakup';
export const KLIC_NAKUP = 'managero-sklad-nakup';
export const UDALOST_UPRAVIT = 'managero:sklad-upravit';
export const KLIC_UPRAVIT = 'managero-sklad-upravit';
/**
 * Widget změnil sklad (schválil návrh, přijal objednávku, zapsal novou věc).
 * Nástroj drží položky ve vlastním stavu (kroky se ukládají optimisticky),
 * takže mezipaměť widgetů mu nestačí — na tuhle událost si sklad načte znovu.
 */
export const UDALOST_ZMENA = 'managero:sklad-zmena';

// ---------------------------------------------------------------------------
// Položky
// ---------------------------------------------------------------------------

/** Položka skladu, jak ji vrací GET /api/inventory (jen pole, která tu potřebujeme). */
export interface PolozkaSkladu {
  id: number;
  name: string;
  category?: string | null;
  categoryId?: number | null;
  quantity: number;
  minQuantity?: number;
  criticalQuantity?: number;
  maxQuantity?: number;
  unit?: string;
  supplier?: string | null;
  unitCost?: number | null;
  packageSize?: number | null;
  /** Hotové balení se zděděním z kategorie (posílá /api/inventory); bez něj platí `packageSize`. */
  effectivePackageSize?: number | null;
  effectiveContentUnit?: string | null;
  openAmount?: number | null;
  archived?: boolean;
  approved?: boolean | null;
  madeInHouse?: boolean;
  status?: 'ok' | 'low' | 'critical' | string;
  buyFor?: { itemId: number; name: string; amount: number | null }[];
  submittedByName?: string | null;
  description?: string | null;
  photoUrl?: string | null;
}

export type StavZasoby = 'ok' | 'low' | 'critical';

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/**
 * N7: do zásob patří jen aktivní položky — archivované (zaparkované) ani
 * neschválené návrhy od týmu ne. Dřív to Přehled počítal jinak než Sklad.
 */
export const jeAktivni = (p: Pick<PolozkaSkladu, 'archived' | 'approved'>) => p.archived !== true && p.approved !== false;

/**
 * Stav zásoby. Počítá ho server (balení a prahy kategorie, /api/inventory);
 * náhradní výpočet jen pro odpověď bez něj, ať widget nehlásí „v pořádku"
 * z neznalosti.
 */
export function stavZasoby(p: PolozkaSkladu): StavZasoby {
  if (p.status === 'ok' || p.status === 'low' || p.status === 'critical') return p.status;
  const q = num(p.quantity);
  if (q <= num(p.criticalQuantity)) return 'critical';
  if (q <= num(p.minQuantity)) return 'low';
  return 'ok';
}

const PORADI: Record<StavZasoby, number> = { critical: 0, low: 1, ok: 2 };
const abecedne = (a: string, b: string) => a.localeCompare(b, 'cs');

// ---------------------------------------------------------------------------
// Nákupní seznam
// ---------------------------------------------------------------------------

/**
 * Kolik objednat: doplnit do maxima; bez maxima na dvojnásobek minima. Surovina
 * chybějící na výrobu aspoň tolik, kolik na dávky chybí. Vždy aspoň 1.
 * (Stejný vzorec jako dřív v Inventory.tsx, teď jediný.)
 */
export function navrhMnozstvi(i: PolozkaSkladu): number {
  const q = num(i.quantity);
  const max = num(i.maxQuantity);
  const base = max > 0 ? max - q : num(i.minQuantity) * 2 - q;
  const naVyrobu = (i.buyFor ?? []).reduce((s, f) => s + num(f.amount), 0);
  return Math.max(1, Math.max(0, base), Math.ceil(naVyrobu));
}

export interface RadekNakupu {
  id: number;
  nazev: string;
  mnozstvi: number;
  jednotka: string;
  kriticke: boolean;
  dodavatel: string | null;
  /** Odhad ceny (množství × nákupní cena); null bez ceny (nebo bez sklad.ceny). */
  cena: number | null;
  /** Pro které vlastní výrobky surovina chybí (prázdné = je pod limitem). */
  naVyrobu: string[];
}

/**
 * Co koupit: pod limitem (kritické první) a suroviny chybějící na výrobu.
 * Vlastní výroba do nákupu nepatří — ta dostává úkol „vyrobit".
 */
export function nakupniSeznam(items: readonly PolozkaSkladu[], volby: { dodavatel?: string | null; jenKriticke?: boolean } = {}): RadekNakupu[] {
  return items
    .filter(jeAktivni)
    .filter(i => !i.madeInHouse && (stavZasoby(i) !== 'ok' || (i.buyFor?.length ?? 0) > 0))
    .filter(i => !volby.jenKriticke || stavZasoby(i) === 'critical')
    .filter(i => !volby.dodavatel || (i.supplier ?? '').trim() === volby.dodavatel)
    .sort((a, b) => PORADI[stavZasoby(a)] - PORADI[stavZasoby(b)] || abecedne(a.name, b.name))
    .map(i => {
      const mnozstvi = navrhMnozstvi(i);
      const cena = i.unitCost != null && num(i.unitCost) > 0 ? Math.round(mnozstvi * num(i.unitCost)) : null;
      return {
        id: i.id,
        nazev: i.name,
        mnozstvi,
        jednotka: i.unit ?? '',
        kriticke: stavZasoby(i) === 'critical',
        dodavatel: (i.supplier ?? '').trim() || null,
        cena,
        naVyrobu: (i.buyFor ?? []).map(f => f.name),
      };
    });
}

/** Seskupení podle dodavatele; „bez dodavatele" na konec. */
export function poDodavatelich<T extends { dodavatel: string | null }>(radky: readonly T[]): { dodavatel: string | null; radky: T[] }[] {
  const skupiny = new Map<string, T[]>();
  for (const r of radky) {
    const k = r.dodavatel ?? '';
    skupiny.set(k, [...(skupiny.get(k) ?? []), r]);
  }
  return [...skupiny.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : abecedne(a, b)))
    .map(([k, r]) => ({ dodavatel: k || null, radky: r }));
}

// ---------------------------------------------------------------------------
// Hodnota zásob (N8)
// ---------------------------------------------------------------------------

export interface HodnotaZasob { hodnota: number; top: { nazev: string; hodnota: number }[]; bezCeny: number }

/**
 * N8: kolik peněz leží na regálech — stejně jako /api/finance (summary.stockValue):
 * bez archivovaných, s podílem načatého balení (zbytek v otevřené lahvi je
 * pořád majetek), každá položka zaokrouhlená zvlášť. Sklad dřív počítal
 * i archivované a bez načatých balení, takže Sklad a Finance ukazovaly za
 * totéž dvě čísla. `bezCeny` = aktivní položky, u kterých cena chybí
 * (hodnota je pak jen dolní odhad).
 */
export function hodnotaZasob(items: readonly PolozkaSkladu[]): HodnotaZasob {
  const oceneno: { nazev: string; hodnota: number }[] = [];
  let bezCeny = 0;
  for (const i of items) {
    if (i.archived === true) continue;
    if (i.unitCost == null) { if (i.approved !== false) bezCeny++; continue; }
    const baleni = num(baleniPolozky(i).packageSize);
    const podil = baleni > 0 ? Math.max(0, num(i.openAmount)) / baleni : 0;
    const hodnota = Math.round((Math.max(0, num(i.quantity)) + podil) * num(i.unitCost));
    if (hodnota > 0) oceneno.push({ nazev: i.name, hodnota });
  }
  oceneno.sort((a, b) => b.hodnota - a.hodnota);
  return { hodnota: oceneno.reduce((s, x) => s + x.hodnota, 0), top: oceneno.slice(0, 5), bezCeny };
}

// ---------------------------------------------------------------------------
// Suroviny bez ceny nebo balení (N4)
// ---------------------------------------------------------------------------

export type ChybiUdaj = 'cena i balení' | 'cena' | 'velikost balení';
export interface RadekChybi { id: number; nazev: string; chybi: ChybiUdaj; produktu: number }

/**
 * Suroviny, které kasa používá v recepturách, ale chybí jim cena nebo
 * velikost balení. N4: bez `sklad.ceny` je unitCost maskovaný null a každá
 * surovina by vypadala bez ceny — widget proto sklad.ceny vyžaduje
 * (katalog) a tady se na to nespoléhá nic dalšího.
 */
export function chybiUdaje(items: readonly PolozkaSkladu[], usage: Record<string, unknown[]> | null | undefined): RadekChybi[] {
  if (!usage) return [];
  return items
    .filter(jeAktivni)
    .map(i => ({ i, produktu: Array.isArray(usage[String(i.id)]) ? usage[String(i.id)].length : 0 }))
    .filter(({ produktu }) => produktu > 0)
    .map(({ i, produktu }) => {
      const cena = num(i.unitCost) > 0;
      const baleni = num(baleniPolozky(i).packageSize) > 0;
      return { id: i.id, nazev: i.name, produktu, chybi: (!cena && !baleni ? 'cena i balení' : !cena ? 'cena' : 'velikost balení') as ChybiUdaj, ok: cena && baleni };
    })
    .filter(r => !r.ok)
    .map(({ ok: _ok, ...r }) => r)
    .sort((a, b) => abecedne(a.nazev, b.nazev));
}

// ---------------------------------------------------------------------------
// Kategorie
// ---------------------------------------------------------------------------

export interface KategorieSkladu { id: number; nazev: string; rodic: number | null }

export function vyberKategorie(raw: unknown): KategorieSkladu[] {
  return (Array.isArray(raw) ? raw : []).map((k: any) => ({
    id: Number(k.id),
    nazev: String(k.name ?? ''),
    rodic: k.parentId != null ? Number(k.parentId) : null,
  }));
}

/** Kategorie a všechny její podkategorie — „Sirupy" zahrnuje i „Sirupy / Ovocné". */
export function podstrom(kategorie: readonly KategorieSkladu[], koren: number): Set<number> {
  const ids = new Set<number>([koren]);
  // Pár průchodů místo rekurze: hloubka stromu je malá a cyklus v datech
  // (rodič sám sobě) tu nemůže zacyklit vykreslení.
  for (let i = 0; i < 6; i++) {
    let pribylo = false;
    for (const k of kategorie) if (k.rodic != null && ids.has(k.rodic) && !ids.has(k.id)) { ids.add(k.id); pribylo = true; }
    if (!pribylo) break;
  }
  return ids;
}

export interface SouhrnKategorie {
  polozek: number;
  kriticke: number;
  dochazi: number;
  /** Docházející položky kategorie (kriticky málo první). */
  nizke: { id: number; nazev: string; mnozstvi: number; jednotka: string; kriticke: boolean }[];
}

/** Jedna kategorie skladu jako widget: kolik položek a co v ní dochází (i v podkategoriích). */
export function souhrnKategorie(items: readonly PolozkaSkladu[], kategorie: readonly KategorieSkladu[], katId: number): SouhrnKategorie {
  const ids = podstrom(kategorie, katId);
  const v = items.filter(jeAktivni).filter(i => i.categoryId != null && ids.has(Number(i.categoryId)));
  const nizke = v
    .filter(i => stavZasoby(i) !== 'ok')
    .sort((a, b) => PORADI[stavZasoby(a)] - PORADI[stavZasoby(b)] || abecedne(a.name, b.name))
    .map(i => ({ id: i.id, nazev: i.name, mnozstvi: num(i.quantity), jednotka: i.unit ?? '', kriticke: stavZasoby(i) === 'critical' }));
  const kriticke = nizke.filter(n => n.kriticke).length;
  return { polozek: v.length, kriticke, dochazi: nizke.length - kriticke, nizke };
}

// ---------------------------------------------------------------------------
// Inventura
// ---------------------------------------------------------------------------

export interface StavInventury {
  bezi: boolean;
  spocitano: number;
  celkem: number;
  /** ISO — kdy běžící inventura začala. */
  zahajena: string | null;
  /** ISO — kdy skončila poslední dokončená. */
  posledni: string | null;
}

/** Z GET /api/stocktake → { open{data[],createdAt}, history[{completedAt}] }. */
export function stavInventury(raw: any): StavInventury {
  const open = raw?.open ?? null;
  const data: any[] = Array.isArray(open?.data) ? open.data : [];
  const historie: any[] = Array.isArray(raw?.history) ? raw.history : [];
  return {
    bezi: !!open,
    celkem: data.length,
    // Stejně jako okno inventury (Stocktake): spočítaná je i položka, u které
    // se napočítal jen zbytek v načatém balení. Jinak widget hlásil „0 z 40",
    // zatímco okno ukazovalo 10/40, a obsluha mohla začít počítat znovu.
    spocitano: data.filter(r => r?.counted != null || r?.countedOpen != null).length,
    zahajena: open?.createdAt ?? null,
    posledni: historie[0]?.completedAt ?? null,
  };
}

// ---------------------------------------------------------------------------
// Hlášení, objednávky, pohyby
// ---------------------------------------------------------------------------

export interface Hlaseni { id: number; autor: string; avatar: string | null; polozky: string[]; poznamka: string | null; nove: boolean; kdy: string | null }

/** GET /api/inventory/reports → reports[]; `items` je JSON řetězec [{id,name}] (nebo pole). */
export function vyberHlaseni(raw: any): Hlaseni[] {
  const rows: any[] = Array.isArray(raw?.reports) ? raw.reports : [];
  return rows.map(r => {
    let polozky: any[] = [];
    try { polozky = typeof r.items === 'string' ? JSON.parse(r.items) : Array.isArray(r.items) ? r.items : []; } catch { polozky = []; }
    return {
      id: Number(r.id),
      autor: String(r.author_name ?? 'Někdo z týmu'),
      avatar: r.author_avatar ?? null,
      polozky: (Array.isArray(polozky) ? polozky : []).map(p => String(p?.name ?? p ?? '')).filter(Boolean),
      poznamka: r.note ? String(r.note) : null,
      nove: r.status !== 'done',
      kdy: r.created_at ?? null,
    };
  });
}

export interface Objednavka {
  id: number;
  dodavatel: string | null;
  polozky: { nazev: string; mnozstvi: number; jednotka: string }[];
  cena: number | null;
  stav: 'ordered' | 'received' | 'cancelled' | string;
  vytvoreno: string | null;
  /** ISO — kdy zboží přišlo (jen přijaté). */
  prijata: string | null;
  autor: string | null;
  /** Přijatá objednávka, u které se část nepodařilo přičíst do skladu: názvy položek k doplnění. */
  nedoplneno: string[];
}

const objednavka = (o: any): Objednavka => ({
  id: Number(o.id),
  dodavatel: o.supplier ? String(o.supplier) : null,
  polozky: (Array.isArray(o.items) ? o.items : []).map((x: any) => ({ nazev: String(x?.name ?? ''), mnozstvi: num(x?.qty), jednotka: String(x?.unit ?? '') })),
  cena: o.totalCost != null ? num(o.totalCost) : null,
  stav: o.status,
  vytvoreno: o.createdAt ?? null,
  prijata: o.receivedAt ?? null,
  autor: o.createdByName ?? null,
  nedoplneno: (Array.isArray(o.restockPending) ? o.restockPending : []).map(String).filter(Boolean),
});

const radkyObjednavek = (raw: any): any[] => (Array.isArray(raw?.orders) ? raw.orders : []).filter((o: any) => o && o.id != null);

/**
 * GET /api/orders → orders[]; čekající na příjem (nejstarší první — ty hoří). Nahoře jsou přijaté
 * objednávky, kterým se část nepřičetla do skladu: bez doplnění by zboží ve stavu chybělo napořád.
 */
export function cekajiciObjednavky(raw: any): Objednavka[] {
  const vse = radkyObjednavek(raw).map(objednavka);
  const podleVzniku = (a: Objednavka, b: Objednavka) => String(a.vytvoreno ?? '').localeCompare(String(b.vytvoreno ?? ''));
  return [
    ...vse.filter(o => o.stav === 'received' && o.nedoplneno.length > 0).sort(podleVzniku),
    ...vse.filter(o => o.stav === 'ordered').sort(podleVzniku),
  ];
}

/** Přijaté a zrušené objednávky, nejnovější první (podle příjmu, jinak vytvoření). */
export function historieObjednavek(raw: any): Objednavka[] {
  const kdy = (o: Objednavka) => String(o.prijata ?? o.vytvoreno ?? '');
  return radkyObjednavek(raw)
    .filter(o => o.status !== 'ordered')
    .map(objednavka)
    .sort((a, b) => kdy(b).localeCompare(kdy(a)));
}

/**
 * Útrata za zboží v kalendářním měsíci `ted` (podle data příjmu). Počítá jen
 * přijaté objednávky se zapsanou cenou — stejně jako dřív panel Objednávky
 * na Skladu. Bez `sklad.ceny` server cenu maskuje (null), útrata je pak 0.
 */
export function utrataZaMesic(historie: Objednavka[], ted: Date = new Date()): number {
  return historie
    .filter(o => o.stav === 'received' && o.cena != null && o.cena > 0 && o.prijata)
    .filter(o => {
      const d = new Date(o.prijata as string);
      return !Number.isNaN(d.getTime()) && d.getFullYear() === ted.getFullYear() && d.getMonth() === ted.getMonth();
    })
    .reduce((s, o) => s + (o.cena as number), 0);
}

export type DruhPohybu = 'vse' | 'rucni' | 'prodej_z_kasy';
export interface Pohyb {
  id: number;
  polozka: string;
  zmena: number;
  zmenaNacate: number | null;
  jednotka: string;
  kdo: string | null;
  poznamka: string | null;
  kdy: string | null;
  zKasy: boolean;
}

/** Odpis z kasy zapisuje synchronizace s poznámkou „Prodej (…)" (lib/posSync.ts). */
export const jeZKasy = (poznamka: string | null | undefined) => /^prodej\b/i.test(String(poznamka ?? '').trim());

/** GET /api/inventory/log → [{itemName,oldQuantity,newQuantity,oldOpen,newOpen,note,userName,createdAt}]. */
export function vyberPohyby(raw: unknown, druh: DruhPohybu = 'vse'): Pohyb[] {
  return (Array.isArray(raw) ? raw : [])
    .map((r: any) => {
      const zmenaNacate = r.oldOpen != null && r.newOpen != null ? num(r.newOpen) - num(r.oldOpen) : null;
      return {
        id: Number(r.id),
        polozka: String(r.itemName ?? ''),
        zmena: num(r.newQuantity) - num(r.oldQuantity),
        zmenaNacate: zmenaNacate != null && Math.abs(zmenaNacate) > 1e-9 ? zmenaNacate : null,
        jednotka: String(r.unit ?? ''),
        kdo: r.userName ? String(r.userName) : null,
        poznamka: r.note ? String(r.note) : null,
        kdy: r.createdAt ?? null,
        zKasy: jeZKasy(r.note),
      };
    })
    .filter(p => druh === 'vse' || (druh === 'prodej_z_kasy' ? p.zKasy : !p.zKasy));
}

// ---------------------------------------------------------------------------
// Příjem objednávky po položkách (kolo 7, R7-6)
// ---------------------------------------------------------------------------
//
// Když přijde jen část dodávky nebo za jinou cenu, zapíše se to po řádcích:
// kolik opravdu přišlo (naskladní se to, ne objednané množství) a za kolik
// jedno balení (cena se propíše do inventory_items.unit_cost — z ní počítají
// marže receptur a hodnota zásob). Server i okno příjmu počítají tady.

/** Položka objednávky, jak leží v orders.items (JSON). `received`/`unitCost` přibudou při příjmu po položkách. */
export interface PolozkaObjednavky {
  name: string;
  qty: number;
  unit?: string;
  itemId?: number | null;
  received?: number | null;
  unitCost?: number | null;
}

/** Strop „přišlo": víc než desetinásobek objednaného je překlep (50 místo 5,0), ne dodávka. */
export const MAX_NASOBEK_PRIJMU = 10;

export type OverenyPrijem =
  | { ok: true; radky: { i: number; itemId: number | null; qty: number; unitCost: number | null }[]; castecny: boolean }
  | { ok: false; status: 400 | 403; chyba: string };

const cisloZTextu = (v: unknown): number => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[\s  ]/g, '').replace(',', '.')));

/**
 * Ověří `received` z PATCH /api/orders proti položkám objednávky. Řádek se hledá
 * podle pořadí `i` (se shodným `itemId`, je-li uvedené), jinak podle `itemId`;
 * cizí položka je chyba, ne tichý příjem. `qty` konečné, ≥ 0 a nejvýš 10×
 * objednané; `unitCost` (cena za balení) jen s oprávněním `sklad.ceny_upravit`.
 * Řádky, které v `received` nejsou, přišly celé. Vrací všechny řádky objednávky.
 */
export function overPrijem(polozky: readonly PolozkaObjednavky[], received: unknown, smiCenu: boolean): OverenyPrijem {
  if (!Array.isArray(received) || received.length === 0) return { ok: false, status: 400, chyba: 'Příjem nemá žádné položky.' };
  if (received.length > polozky.length) return { ok: false, status: 400, chyba: 'Příjem má víc řádků než objednávka.' };
  const zadano = new Map<number, { qty: number; unitCost: number | null }>();
  for (const r of received) {
    if (!r || typeof r !== 'object') return { ok: false, status: 400, chyba: 'Neplatný řádek příjmu.' };
    const itemId = Number.isFinite(Number(r.itemId)) && r.itemId != null && r.itemId !== '' ? Number(r.itemId) : null;
    let i = Number.isInteger(r.i) && r.i >= 0 && r.i < polozky.length && (itemId == null || Number(polozky[r.i].itemId) === itemId) ? r.i : -1;
    if (i < 0 && itemId != null) i = polozky.findIndex((p, k) => Number(p.itemId) === itemId && !zadano.has(k));
    if (i < 0) return { ok: false, status: 400, chyba: 'Položka v objednávce není.' };
    if (zadano.has(i)) return { ok: false, status: 400, chyba: 'Položka je v příjmu dvakrát.' };
    const objednano = Math.max(0, num(polozky[i].qty));
    const qty = cisloZTextu(r.qty);
    if (!Number.isFinite(qty) || qty < 0) return { ok: false, status: 400, chyba: 'Množství musí být číslo, třeba 2 nebo 0,5.' };
    if (qty > Math.max(1, objednano) * MAX_NASOBEK_PRIJMU) return { ok: false, status: 400, chyba: 'Přišlo víc než desetkrát tolik, kolik se objednalo — zkontroluj množství.' };
    let unitCost: number | null = null;
    if (r.unitCost != null && String(r.unitCost).trim() !== '') {
      if (!smiCenu) return { ok: false, status: 403, chyba: 'Nákupní cenu zapisuje jen ten, kdo smí měnit ceny. Přijmi zboží bez ní.' };
      const c = cenaZFormulare(r.unitCost);
      if (!c.ok) return { ok: false, status: 400, chyba: 'Cena musí být číslo, třeba 123,45.' };
      unitCost = c.hodnota;
    }
    zadano.set(i, { qty: Math.round(qty * 1000) / 1000, unitCost });
  }
  const radky = polozky.map((p, i) => {
    const z = zadano.get(i);
    return { i, itemId: p.itemId != null && Number.isFinite(Number(p.itemId)) ? Number(p.itemId) : null, qty: z ? z.qty : Math.max(0, num(p.qty)), unitCost: z ? z.unitCost : null };
  });
  const castecny = radky.some(r => Math.abs(r.qty - Math.max(0, num(polozky[r.i].qty))) > 1e-9);
  return { ok: true, radky, castecny };
}

/** Řádek okna příjmu: objednáno, kolik přišlo (null = pole zatím neplatné) a cena za balení (null = nevyplněno). */
export interface RadekPrijmu { mnozstvi: number; prislo: number | null; cena: number | null }

export interface SouhrnPrijmu {
  /** Součet řádků (přišlo × cena za balení); null, když některému řádku, který přišel, cena chybí — chybějící cena není nula. */
  soucet: number | null;
  /** Kolik řádků přišlo méně, než se objednalo (včetně nuly). */
  nedodano: number;
  /** Kolik řádků přišlo víc. */
  navic: number;
  /** Liší se něco od objednávky? */
  castecny: boolean;
}

export function souhrnPrijmu(radky: readonly RadekPrijmu[]): SouhrnPrijmu {
  let soucet: number | null = 0, nedodano = 0, navic = 0, nejakaCena = false;
  for (const r of radky) {
    const prislo = r.prislo ?? r.mnozstvi;
    if (prislo < r.mnozstvi - 1e-9) nedodano++;
    else if (prislo > r.mnozstvi + 1e-9) navic++;
    if (prislo <= 0) continue;
    if (r.cena == null) { soucet = null; continue; }
    nejakaCena = true;
    if (soucet != null) soucet += prislo * r.cena;
  }
  return { soucet: soucet != null && nejakaCena ? naHalere(soucet) : null, nedodano, navic, castecny: nedodano + navic > 0 };
}

/** Rozdíl jednoho řádku proti objednanému (záporný = chybí), zaokrouhlený na tisíciny. */
export const rozdilPrijmu = (r: Pick<RadekPrijmu, 'mnozstvi' | 'prislo'>): number => Math.round(((r.prislo ?? r.mnozstvi) - r.mnozstvi) * 1000) / 1000;

/** Řádek objednávky pro okno příjmu a historii (s pořadím a odkazem na položku skladu). */
export interface RadekObjednavky {
  i: number;
  itemId: number | null;
  nazev: string;
  mnozstvi: number;
  jednotka: string;
  /** Kolik přišlo (jen u objednávek přijatých po položkách); null = přišlo, co se objednalo. */
  prislo: number | null;
  /** Cena za balení zapsaná při příjmu (jen se `sklad.ceny`). */
  cena: number | null;
}

/** GET /api/orders → id objednávky → její řádky (s itemId a tím, co přišlo). */
export function radkyKPrijmu(raw: any): Record<number, RadekObjednavky[]> {
  const out: Record<number, RadekObjednavky[]> = {};
  for (const o of radkyObjednavek(raw)) {
    out[Number(o.id)] = (Array.isArray(o.items) ? o.items : []).map((x: any, i: number) => ({
      i,
      itemId: x?.itemId != null && Number.isFinite(Number(x.itemId)) ? Number(x.itemId) : null,
      nazev: String(x?.name ?? ''),
      mnozstvi: num(x?.qty),
      jednotka: String(x?.unit ?? ''),
      prislo: x?.received != null && Number.isFinite(Number(x.received)) ? Number(x.received) : null,
      cena: x?.unitCost != null && Number.isFinite(Number(x.unitCost)) && Number(x.unitCost) >= 0 ? Number(x.unitCost) : null,
    }));
  }
  return out;
}

/** Co z přijaté objednávky nedorazilo: řádky, kde přišlo méně, než se objednalo. */
export function nedodano(radky: readonly RadekObjednavky[] | undefined): { nazev: string; chybi: number; jednotka: string }[] {
  return (radky ?? [])
    .filter(r => r.prislo != null && r.prislo < r.mnozstvi - 1e-9)
    .map(r => ({ nazev: r.nazev, chybi: Math.round((r.mnozstvi - (r.prislo as number)) * 1000) / 1000, jednotka: r.jednotka }));
}

/**
 * Poslední zaplacená cena za balení podle položky skladu: z nejnovější přijaté
 * objednávky, která ji u řádku má. Okno příjmu jí předvyplní pole ceny.
 */
export function posledniCenyBaleni(raw: any): Record<number, number> {
  const out: Record<number, number> = {};
  const prijate = radkyObjednavek(raw)
    .filter(o => o.status === 'received')
    .sort((a, b) => String(b.receivedAt ?? b.createdAt ?? '').localeCompare(String(a.receivedAt ?? a.createdAt ?? '')));
  for (const o of prijate) {
    for (const x of Array.isArray(o.items) ? o.items : []) {
      const id = Number(x?.itemId), c = Number(x?.unitCost);
      if (x?.itemId != null && Number.isFinite(id) && x?.unitCost != null && Number.isFinite(c) && c >= 0 && !(id in out)) out[id] = c;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Dodavatelé: kolik položek od nich vedeme a kdy se u nich naposledy objednalo (kolo 7)
// ---------------------------------------------------------------------------

/** Počet aktivních položek skladu podle jména dodavatele (vazba je text `supplier`). */
export function polozekUDodavatelu(items: readonly PolozkaSkladu[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) {
    const jmeno = (i.supplier ?? '').trim();
    if (!jmeno || !jeAktivni(i)) continue;
    out[jmeno] = (out[jmeno] ?? 0) + 1;
  }
  return out;
}

/**
 * Kdy se u dodavatele naposledy objednalo: časová značka vytvoření nejnovější
 * nezrušené objednávky podle jména dodavatele (GET /api/orders, posledních 100).
 */
export function posledniObjednavkaDodavatelu(raw: any): Record<string, string> {
  const out: Record<string, string> = {};
  for (const o of radkyObjednavek(raw)) {
    const jmeno = String(o.supplier ?? '').trim();
    const kdy = String(o.createdAt ?? '');
    if (!jmeno || !kdy || o.status === 'cancelled') continue;
    if (!out[jmeno] || kdy > out[jmeno]) out[jmeno] = kdy;
  }
  return out;
}

/** Kolik celých dní uplynulo od dne `den` do dne `dnes` (oba „RRRR-MM-DD"); nikdy záporně. */
export function dnuOd(den: string, dnes: string): number {
  const d = (s: string) => { const [y, m, dd] = s.slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, dd); };
  const n = Math.round((d(dnes) - d(den)) / 86_400_000);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

// ---------------------------------------------------------------------------
// Ztráty a manka z inventur a jejich vývoj (kolo 7)
// ---------------------------------------------------------------------------
//
// Dřív žil výpočet rozdílů jen v /api/inventory/shrinkage a uměl jednu
// inventuru. Tady je tentýž výpočet (beze změny čísel) pro jednu inventuru
// i pro řadu posledních — widget Ztráty a manka z ní kreslí vývoj a Inventura
// u minulých inventur ukazuje hodnotu rozdílu v penězích.

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Rozdíl jedné spočítané položky inventury (bez poměru k prodeji — ten chce historii pohybů). */
export interface RozdilInventury {
  itemId: number;
  name: string;
  category: string | null;
  unit: string;
  contentUnit: string | null;
  /** Rozdíl v celých baleních (spočítáno − evidence). */
  qtyDiff: number;
  /** Rozdíl v načatém balení, v obsahových jednotkách. */
  openDiff: number | null;
  /** Celkový rozdíl v obsahu (u balení) nebo v kusech. */
  diff: number;
  diffUnit: string;
  /** Hodnota rozdílu v měně podniku; záporná = chybí, null = položka bez ceny. */
  value: number | null;
}

/** Rozdíly ze snímku inventury (stocktakes.data): jen spočítané položky s nenulovým rozdílem. */
export function rozdilyInventury(data: unknown): { radky: RozdilInventury[]; polozek: number; spocitano: number } {
  const vse: any[] = Array.isArray(data) ? data.filter(d => d && typeof d === 'object') : [];
  const spocitane = vse.filter(d => d.counted != null || d.countedOpen != null);
  const radky = spocitane.map((d): RozdilInventury => {
    const pkg = Number(d.packageSize) || 0;
    const unitCost = d.unitCost != null ? Number(d.unitCost) : null;
    const qtyDiff = d.counted != null ? Number(d.counted) - Number(d.expected) : 0;
    const openDiff = d.countedOpen != null && pkg > 0 ? r3(Number(d.countedOpen) - Number(d.expectedOpen ?? 0)) : null;
    const diff = pkg > 0 ? r3(qtyDiff * pkg + (openDiff ?? 0)) : qtyDiff;
    const perUnit = unitCost != null ? (pkg > 0 ? unitCost / pkg : unitCost) : null;
    return {
      itemId: Number(d.itemId),
      name: String(d.name),
      category: d.category ?? null,
      unit: d.unit ?? 'ks',
      contentUnit: d.contentUnit ?? null,
      qtyDiff,
      openDiff,
      diff,
      // Záloha je jednotka položky, ne litr: gramová položka bez uložené jednotky obsahu se nesmí vykázat v litrech.
      diffUnit: pkg > 0 ? (d.contentUnit || d.unit || 'ks') : (d.unit ?? 'ks'),
      value: perUnit != null ? Math.round(perUnit * diff) : null,
    };
  }).filter(r => r.diff !== 0);
  return { radky, polozek: vse.length, spocitano: spocitane.length };
}

/** Součty rozdílů: chybí (záporně), přebývá, čistý rozdíl a počty položek. Položka bez ceny do peněz nevstupuje. */
export function souhrnZtrat(radky: readonly Pick<RozdilInventury, 'diff' | 'value'>[]) {
  const chybi = radky.filter(r => r.diff < 0);
  const prebyva = radky.filter(r => r.diff > 0);
  const lostValue = chybi.reduce((s, r) => s + (r.value ?? 0), 0);
  const surplusValue = prebyva.reduce((s, r) => s + (r.value ?? 0), 0);
  return { lostValue, surplusValue, netValue: lostValue + surplusValue, missing: chybi.length, surplus: prebyva.length };
}

/** Jedna dokončená inventura v řadě vývoje ztrát. */
export interface ZtrataInventury { id: number; completedAt: string; netValue: number; lostValue: number }

/** Řada dokončených inventur od nejstarší po nejnovější (pro BarSpark a změnu proti předchozí). */
export function historieZtrat(inventury: readonly { id: unknown; completed_at?: unknown; completedAt?: unknown; data?: unknown }[]): ZtrataInventury[] {
  return inventury
    .map(s => {
      const { netValue, lostValue } = souhrnZtrat(rozdilyInventury(s.data).radky);
      const kdy = s.completed_at ?? s.completedAt;
      return { id: Number(s.id), completedAt: kdy instanceof Date ? kdy.toISOString() : String(kdy ?? ''), netValue, lostValue };
    })
    .filter(h => Number.isFinite(h.id) && h.completedAt !== '')
    .sort((a, b) => a.completedAt.localeCompare(b.completedAt));
}

/**
 * Změna čistého rozdílu poslední inventury proti předchozí: `rozdil` = nyní − předtím
 * (záporné = ztráty narostly). null, dokud nejsou dvě inventury.
 */
export function zmenaZtrat(historie: readonly ZtrataInventury[]): { rozdil: number; horsi: boolean; predtim: number } | null {
  if (historie.length < 2) return null;
  const ted = historie[historie.length - 1], predtim = historie[historie.length - 2];
  const rozdil = ted.netValue - predtim.netValue;
  return { rozdil, horsi: rozdil < 0, predtim: predtim.netValue };
}

// ---------------------------------------------------------------------------
// Předpověď: „dojde za ~2 dny" podle skutečné spotřeby (kolo 8, R8-4)
// ---------------------------------------------------------------------------
//
// Docházející zásoby a nákupní seznam stály jen na pevném minimu položky. Systémy pro
// sklad v gastru (CogsWell, MarketMan) navrhují objednávku i z projekce spotřeby:
// z odpisů posledních dní (prodeje z kasy, ruční odpisy) se spočítá denní spotřeba
// a z ní, kolik dní zásoba vydrží a kolik koupit na týden. Server (GET
// /api/inventory/forecast) i widgety počítají tady.

/** Kolik dní zpátky se spotřeba počítá. */
export const OKNO_SPOTREBY_DNI = 28;
/** Pod kolik dní je „dojde za" kriticky málo (Chip bad) a pod kolik varování (Chip wait). */
export const DOJDE_BAD_DNI = 2;
export const DOJDE_WAIT_DNI = 5;

/** Pohyb z inventory_log, jak ho čte předpověď (balení položky kvůli přepočtu načatého obsahu). */
export interface PohybProSpotrebu {
  itemId: number;
  oldQuantity: number;
  newQuantity: number;
  oldOpen: number | null;
  newOpen: number | null;
  note: string | null;
  packageSize: number | null;
}

/** Inventurní opravy nejsou spotřeba (manko je ztráta, ne prodej) — stejně tak založení, návraty z akce a oprava nebo smazání účtenky. */
const NENI_SPOTREBA = /^(inventura|založení|zapsáno|návrat|oprava účtenky|smazaná účtenka)/i;

/**
 * Úbytek jednoho pohybu v obsahu (u balení) nebo v kusech; přírůstek a opravy z inventury = 0.
 * Načaté balení: změna kusů × velikost balení + změna zbytku (odpis 0,04 l z lahve má kusy beze změny).
 */
export function ubytekPohybu(p: PohybProSpotrebu): number {
  if (NENI_SPOTREBA.test(String(p.note ?? '').trim())) return 0;
  const pkg = num(p.packageSize);
  const kusy = num(p.newQuantity) - num(p.oldQuantity);
  const zmena = pkg > 0 ? kusy * pkg + ((p.oldOpen != null && p.newOpen != null) ? num(p.newOpen) - num(p.oldOpen) : 0) : kusy;
  return zmena < 0 ? r3(-zmena) : 0;
}

/** Spotřeba za okno po položkách (součet úbytků); položka bez úbytku v mapě není. */
export function spotrebaZPohybu(pohyby: readonly PohybProSpotrebu[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const p of pohyby) {
    const u = ubytekPohybu(p);
    if (u <= 0) continue;
    m.set(p.itemId, r3((m.get(p.itemId) ?? 0) + u));
  }
  return m;
}

/** Zásoba v obsahu (zavřená balení × velikost + načaté), nebo v kusech bez balení. */
export function zasobaVObsahu(i: Pick<PolozkaSkladu, 'quantity' | 'openAmount' | 'packageSize' | 'effectivePackageSize' | 'effectiveContentUnit'>): number {
  const pkg = num(baleniPolozky(i).packageSize);
  return r3(pkg > 0 ? Math.max(0, num(i.quantity)) * pkg + Math.max(0, num(i.openAmount)) : Math.max(0, num(i.quantity)));
}

/** Za kolik dní zásoba dojde při denní spotřebě (na desetiny); bez spotřeby null — „nikdy" se nevymýšlí. */
export function dojdeZaDni(zasoba: number, denni: number): number | null {
  if (!(denni > 0)) return null;
  return Math.round((Math.max(0, zasoba) / denni) * 10) / 10;
}

/** Tón Chipu: pod 2 dny kriticky (bad), pod 5 varování (wait), jinak nic. */
export function tonDojde(dni: number | null): 'bad' | 'wait' | null {
  if (dni == null) return null;
  return dni < DOJDE_BAD_DNI ? 'bad' : dni < DOJDE_WAIT_DNI ? 'wait' : null;
}

/**
 * Kolik koupit, aby zásoba vydržela `dni` dní: spotřeba × dny − co je, v obsahu; a v celých baleních,
 * když položka balení má. Nula = na daný počet dní to stačí.
 */
export function navrhNaDni(zasoba: number, denni: number, dni: number, packageSize: number | null): { mnozstvi: number; baleni: number | null } {
  const potreba = Math.max(0, denni * dni - Math.max(0, zasoba));
  const mnozstvi = Math.round(potreba * 10) / 10;
  const pkg = num(packageSize);
  return { mnozstvi, baleni: pkg > 0 ? Math.ceil(mnozstvi / pkg) : null };
}

/** Předpověď jedné položky z GET /api/inventory/forecast. */
export interface PredpovedPolozky {
  /** Denní spotřeba v jednotce `jednotka` (obsah u balení, jinak kusy). */
  denni: number;
  dojdeZa: number | null;
  zasoba: number;
  jednotka: string;
  baleni: number | null;
}

/** { days, items: { "<id>": { dailyUse, runsOutInDays, stock, unit, packageSize } } } → mapa podle id; vadný tvar = prázdno. */
export function vyberPredpoved(raw: any): Record<number, PredpovedPolozky> {
  const out: Record<number, PredpovedPolozky> = {};
  const items = raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object' ? raw.items : {};
  for (const [id, v] of Object.entries(items as Record<string, any>)) {
    const n = Number(id);
    if (!Number.isFinite(n) || !v || typeof v !== 'object') continue;
    const denni = num(v.dailyUse);
    out[n] = {
      denni, dojdeZa: v.runsOutInDays == null ? null : num(v.runsOutInDays), zasoba: num(v.stock),
      jednotka: String(v.unit ?? ''), baleni: v.packageSize != null && num(v.packageSize) > 0 ? num(v.packageSize) : null,
    };
  }
  return out;
}

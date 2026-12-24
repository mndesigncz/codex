'use client';

// Návrhy k účtence (GET /api/receipts/navrhy) a rozepsané řádky formuláře.
// Čistý výpočet je v lib/uctenkyPolozky, tady je jen převod mezi poli a daty.

import { cenaDoPole, cenaZFormulare, MAX_CENA } from '@/lib/cena';
import { novyKlic } from '@/lib/idempotenceKlic';
import {
  cenaZMinula, drivejsiCeny, klicNazvu, jednotkovaCena, mnozstviDoSkladu, mnozstviZPole, porovnejCenu, srovnavaciCena,
  type JednotkaSkladu, type NavrhDodavatele, type NavrhPolozky, type PolozkaUctenky, type Zdrazeni,
} from '@/lib/uctenkyPolozky';
import { useDataWidgetu } from '../../widgety/useDataWidgetu';

export const URL_NAVRHU = '/api/receipts/navrhy';

export interface Navrhy {
  polozky: NavrhPolozky[];
  dodavatele: NavrhDodavatele[];
  /** Smí člověk naskladnit? (o tom rozhoduje server, tohle jen schová přepínač) */
  smiSklad: boolean;
  /** Unese sklad 2,5 kg, nebo vede celé? */
  desetinnySklad: boolean;
}

function vyberNavrhy(raw: any): Navrhy {
  if (!raw || !Array.isArray(raw.items)) throw new Error('Návrhy přišly v nečekaném tvaru.'); // i18n-ok
  return {
    polozky: raw.items.filter((i: any) => i && typeof i.name === 'string').map((i: any) => ({ ...i, ceny: Array.isArray(i.ceny) ? i.ceny : [] })),
    dodavatele: Array.isArray(raw.suppliers) ? raw.suppliers : [],
    smiSklad: raw.canStock === true, desetinnySklad: raw.decimalStock !== false,
  };
}

export const useNavrhy = (zapnuto = true) => useDataWidgetu(zapnuto ? URL_NAVRHU : null, vyberNavrhy);

/** Řádek ve formuláři: čísla jsou text, jak ho člověk píše. */
export interface RadekFormulare {
  key: string;
  name: string;
  qty: string;
  unit: string;
  price: string;
  itemId: number | null;
  /** Cenu napsal člověk; doplněná z minula se s množstvím přepočítává. */
  cenaRucne: boolean;
  /** Co už účtenka naskladnila (při úpravě). */
  stockedQty: number | null;
  /** Do které položky skladu to naskladnila; po přepojení řádku jinam už „přibude rozdíl" neplatí. */
  skladItemId?: number | null;
}

export const novyRadek = (o: Partial<RadekFormulare> = {}): RadekFormulare =>
  ({ key: novyKlic(), name: '', qty: '1', unit: 'ks', price: '', itemId: null, cenaRucne: false, stockedQty: null, ...o });

export const radekZPolozky = (p: PolozkaUctenky): RadekFormulare => ({
  key: p.key, name: p.name, qty: String(p.qty).replace('.', ','), unit: p.unit, price: cenaDoPole(p.price), itemId: p.itemId, cenaRucne: true, stockedQty: p.stockedQty,
  skladItemId: p.stockedQty ? p.itemId : null,
});

export const jePrazdny = (r: RadekFormulare) => !r.name.trim() && !r.price.trim();

/** Návrh, ke kterému řádek patří: podle vazby na sklad, jinak podle názvu. */
export function navrhRadku(r: { itemId: number | null; name: string }, polozky: readonly NavrhPolozky[]): NavrhPolozky | null {
  if (r.itemId != null) return polozky.find(n => n.itemId === r.itemId) ?? null;
  const k = klicNazvu(r.name);
  return k ? polozky.find(n => klicNazvu(n.name) === k) ?? null : null;
}

export function radekZNavrhu(r: RadekFormulare, n: NavrhPolozky, den: string): RadekFormulare {
  const cena = r.cenaRucne && r.price.trim() ? null : cenaZMinula(n, mnozstviZPole(r.qty), n.unit, den);
  return { ...r, name: n.name, itemId: n.itemId, unit: n.unit, ...(r.cenaRucne && r.price.trim() ? {} : { price: cenaDoPole(cena), cenaRucne: false }) };
}

/** Po změně množství nebo jednotky přepočítá cenu, dokud ji člověk nepřepsal. */
export function prepocitejCenu(r: RadekFormulare, n: NavrhPolozky | null, den: string): RadekFormulare {
  if (r.cenaRucne || !n) return r;
  const cena = cenaZMinula(n, mnozstviZPole(r.qty), r.unit, den);
  return { ...r, price: cenaDoPole(cena) };
}

export interface ChybaRadku { nazev: boolean; mnozstvi: boolean; cena: boolean }
export function chybaRadku(r: RadekFormulare): ChybaRadku | null {
  // Cena přes strop je taky chyba: server ji odmítne, dřív se potichu ořízla na milion.
  const cena = cenaZFormulare(r.price);
  const pres = Number(r.price.replace(/\s/g, '').replace(',', '.')) > MAX_CENA;
  const c = { nazev: !r.name.trim(), mnozstvi: mnozstviZPole(r.qty) == null, cena: !cena.ok || pres };
  return c.nazev || c.mnozstvi || c.cena ? c : null;
}

/** Cena řádku jako číslo (nečitelná = nevyplněná, chybu hlásí chybaRadku). */
export const cenaRadku = (r: Pick<RadekFormulare, 'price'>): number | null => { const c = cenaZFormulare(r.price); return c.ok ? c.hodnota : null; };

export const radkyDoApi = (radky: readonly RadekFormulare[]) => radky.filter(r => !jePrazdny(r)).map(r => ({
  key: r.key, name: r.name.trim(), qty: mnozstviZPole(r.qty), unit: r.unit, price: cenaRadku(r), itemId: r.itemId,
}));

/** O kolik je řádek dražší než minule; null = není, nebo není s čím srovnat. */
export function zdrazeniRadku(p: { price: number | null; qty: number | null; unit: string }, n: NavrhPolozky | null, den: string, uctenkaId?: number | null): Zdrazeni | null {
  if (!n || p.qty == null) return null;
  return porovnejCenu(jednotkovaCena({ price: p.price, qty: p.qty, unit: p.unit }, n.sklad), srovnavaciCena(drivejsiCeny(n.ceny, den, uctenkaId)));
}

/** Kolik se z řádku naskladní (a jestli to sklad musel zaokrouhlit). */
export function doSkladu(qty: number | null, unit: string, s: JednotkaSkladu | null, desetinny: boolean): { kolik: number; zaokrouhleno: boolean } | null {
  if (qty == null || !s) return null;
  const q = mnozstviDoSkladu(qty, unit, s);
  if (q == null) return null;
  const kolik = desetinny ? q : Math.round(q);
  return { kolik, zaokrouhleno: kolik !== q };
}

// Účtenky z nákupů v ukázce: položky, naskladnění, našeptávání a „Zdražilo".
//
// Pravidla (jednotky, součet, zdražení) počítá stejná čistá logika jako server
// (lib/uctenkyPolozky), tady je jen paměť místo databáze. Data jsou postavená
// tak, aby bylo co ukázat hned: ovesný nápoj a karamel z posledního nákupu
// v Makru jsou proti minulému měsíci dražší, minerálka jen o kousek (nehlásí se).

import { castkaZPolozek, cistePolozky, coZdrazilo, mnozstviDoSkladu, sestavDodavatele, sestavNavrhy, type Nakup, type PolozkaSkladuNakup, type PolozkaUctenky } from '@/lib/uctenkyPolozky';
import { chyba, ok, type Kontext, type Obsluha } from '../typy';
import { casDnes, denPraha, posunDen } from '../cas';
import { clen, KDO_JSEM } from '../data/lide';
import type { DemoStav, UctenkaDemo } from '../stav';
import { mojeRole } from './zaklad';

const polozka = (id: number, name: string, qty: number, unit: string, price: number, itemId: number | null, stockedQty: number | null = null): PolozkaUctenky =>
  ({ id, key: `demo-radek-${id}`, name, qty, unit, price, itemId, stockedQty });

function vychozi(dnes: string): UctenkaDemo[] {
  const u = (id: number, pred: number, o: Omit<UctenkaDemo, 'id' | 'createdAt' | 'purchaseDate' | 'photoUrl' | 'authorId'>): UctenkaDemo =>
    ({ id, photoUrl: null, authorId: 1, purchaseDate: posunDen(dnes, -pred), createdAt: casDnes('14:20', posunDen(dnes, -pred)), ...o });
  return [
    u(4, 2, { supplier: 'Pražírna Pod Věží', amount: 6200, note: 'Káva na dva týdny', category: 'suroviny', toStock: false, items: [polozka(41, 'Espresso zrna „Domácí směs"', 10, 'kg', 6200, 1)] }),
    u(3, 5, { supplier: 'Makro', amount: 3480, note: null, category: 'suroviny', toStock: false, items: [
      polozka(31, 'Ovesný nápoj barista', 24, 'l', 1464, 4), polozka(32, 'Sirup karamel', 4, 'ks', 760, 7),
      polozka(33, 'Minerálka jemně perlivá', 48, 'ks', 716, 12), polozka(34, 'Ubrousky', 12, 'balení', 540, null),
    ] }),
    u(2, 30, { supplier: 'Pražírna Pod Věží', amount: 5900, note: null, category: 'suroviny', toStock: true, items: [polozka(21, 'Espresso zrna „Domácí směs"', 10, 'kg', 5900, 1, 10)] }),
    u(1, 33, { supplier: 'Makro', amount: 1710, note: null, category: 'suroviny', toStock: true, items: [
      polozka(11, 'Ovesný nápoj barista', 12, 'l', 624, 4, 12), polozka(12, 'Sirup karamel', 2, 'ks', 330, 7, 2),
      polozka(13, 'Minerálka jemně perlivá', 24, 'ks', 336, 12, 24), polozka(14, 'Ubrousky', 10, 'balení', 420, null),
    ] }),
  ];
}

/** Účtenky ukázky; založí se při prvním dotazu, ať je přenos stavu mezi rolemi nese s sebou. */
export const uctenkyDema = (s: DemoStav): UctenkaDemo[] => (s.uctenky ??= vychozi(s.dnes));

const tvar = (u: UctenkaDemo) => {
  const { authorId, ...zbytek } = u;
  return { ...zbytek, authorName: clen(authorId).name };
};
const skladDema = (s: DemoStav, vidiCeny: boolean): PolozkaSkladuNakup[] => s.zasoby.filter(z => z.supplier !== 'vlastní výroba')
  .map(z => ({ id: z.id, name: z.name, unit: z.unit, packageSize: null, contentUnit: null, unitCost: vidiCeny ? z.unitCost : null }));

function nakupy(s: DemoStav, meId: number, vse: boolean): Nakup[] {
  return [
    ...uctenkyDema(s).flatMap(u => u.items.map((p): Nakup => ({
      name: p.name, itemId: p.itemId, qty: p.qty, unit: p.unit, price: vse || u.authorId === meId ? p.price : null,
      date: u.purchaseDate, supplier: u.supplier, receiptId: u.id, poradi: Date.parse(u.createdAt),
    }))),
    ...s.objednavky.filter(o => o.status === 'received').flatMap(o => o.items.map((i): Nakup => ({
      name: i.name, itemId: i.itemId, qty: i.qty, unit: i.unit, price: null, date: denPraha(new Date(o.receivedAt ?? o.createdAt)), supplier: o.supplier, receiptId: null, poradi: 0,
    }))),
  ];
}

/** Srovná sklad podle řádků: mění se jen o rozdíl proti tomu, co účtenka už naskladnila. */
function srovnej(s: DemoStav, k: Kontext, meId: number, u: UctenkaDemo, nove: PolozkaUctenky[], doSkladu: boolean, poznamka: string) {
  const vysledek = { naskladneno: 0, odebrano: 0, neuplne: [] as string[] };
  const zmen = (itemId: number, o: number, nazev: string) => {
    const z = s.zasoby.find(x => x.id === itemId);
    if (!z || o === 0) return;
    const pred = z.quantity;
    z.quantity = Math.max(0, Math.round((pred + o) * 1000) / 1000);
    z.updatedAt = new Date().toISOString(); z.updatedBy = meId;
    s.pohybySkladu.unshift({ id: ++s.dalsiId, itemId, oldQuantity: pred, newQuantity: z.quantity, note: poznamka, createdAt: z.updatedAt, userId: meId });
    if (o > 0) vysledek.naskladneno++; else vysledek.odebrano++;
    if (z.quantity - pred !== o) vysledek.neuplne.push(nazev);
  };
  const stare = new Map(u.items.map(p => [p.key, p]));
  const radky = nove.map((p): PolozkaUctenky => {
    const byl = stare.get(p.key);
    stare.delete(p.key);
    const z = p.itemId != null ? s.zasoby.find(x => x.id === p.itemId) : undefined;
    const cil = doSkladu && z ? Math.round(mnozstviDoSkladu(p.qty, p.unit, { unit: z.unit, packageSize: null, contentUnit: null }) ?? 0) : 0;
    const mel = byl?.stockedQty ?? 0;
    if (byl?.itemId === p.itemId) { if (p.itemId != null) zmen(p.itemId, cil - mel, p.name); } else {
      if (mel && byl?.itemId != null) zmen(byl.itemId, -mel, p.name);
      if (cil && p.itemId != null) zmen(p.itemId, cil, p.name);
    }
    if (cil && z && p.price != null) z.unitCost = Math.round((p.price / cil) * 100) / 100;
    return { ...p, id: byl?.id ?? ++s.dalsiId, stockedQty: cil || null };
  });
  for (const p of stare.values()) if (p.stockedQty && p.itemId != null) zmen(p.itemId, -p.stockedQty, p.name);
  u.items = radky;
  u.toStock = doSkladu && radky.length > 0;
  if (vysledek.naskladneno) k.hlas('uctenka-naskladnena', { polozek: vysledek.naskladneno });
  return vysledek;
}

export const uctenky: Obsluha = (p, k) => {
  const { cesta, metoda, q } = p;
  if (!cesta.startsWith('/api/receipts')) return undefined;
  const s = k.stav;
  const meId = KDO_JSEM[s.role];
  const opr = new Set(mojeRole(s).opravneni);
  const vse = opr.has('finance.uctenky_zobrazit');
  const seznam = uctenkyDema(s);

  if (cesta === '/api/receipts/navrhy') {
    if (!vse && !opr.has('finance.uctenky_pridat')) return chyba('Na tohle nemáš oprávnění.', 403);
    return ok({
      items: sestavNavrhy({ sklad: skladDema(s, opr.has('sklad.ceny')), nakupy: nakupy(s, meId, vse), dnes: s.dnes }),
      suppliers: sestavDodavatele(seznam.map(u => ({ supplier: u.supplier, date: u.purchaseDate })), [...new Set(s.zasoby.map(z => z.supplier).filter((x): x is string => !!x && x !== 'vlastní výroba'))], s.dnes),
      canStock: opr.has('sklad.zapsat_stav'), decimalStock: false,
    });
  }
  if (cesta === '/api/receipts/zdrazilo') {
    if (!vse || !opr.has('sklad.ceny')) return chyba('Na nákupní ceny nemáš oprávnění.', 403);
    const dni = Number(q.get('dni')) || 30;
    const vsechny = nakupy(s, meId, true);
    const sklad = skladDema(s, true);
    return ok({
      days: dni, items: coZdrazilo(sklad, vsechny, posunDen(s.dnes, -dni)),
      compared: sestavNavrhy({ sklad, nakupy: vsechny.filter(n => n.price != null), dnes: s.dnes, cen: 2 }).filter(n => n.ceny.length > 1).length,
    });
  }
  if (cesta !== '/api/receipts') return undefined;

  if (metoda === 'GET') return ok({ receipts: seznam.filter(u => vse || u.authorId === meId).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(tvar) });
  const b = p.telo ?? {};
  if (metoda === 'DELETE') {
    const u = seznam.find(x => x.id === Number(q.get('id')));
    const stock = u && q.get('sklad') === 'vratit' ? srovnej(s, k, meId, u, [], false, `Smazaná účtenka #${u.id}`) : null;
    s.uctenky = seznam.filter(x => x !== u);
    return ok({ ok: true, stock });
  }
  const cislo = (v: unknown) => (v == null || v === '' ? null : Math.max(0, Math.round(Number(v)) || 0));
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const vstup = b.items == null ? null : cistePolozky(b.items);
  if (vstup && !vstup.ok) return chyba(vstup.chyba);
  if (metoda === 'POST') {
    const stara = seznam.find(x => x.clientKey === b.key);
    const u: UctenkaDemo = stara ?? {
      id: ++s.dalsiId, clientKey: String(b.key ?? ''), photoUrl: null, supplier: null, amount: null, note: null, createdAt: new Date().toISOString(),
      authorId: meId, purchaseDate: s.dnes, category: 'suroviny', items: [], toStock: false,
    };
    Object.assign(u, { photoUrl: text(b.photoUrl), supplier: text(b.supplier), note: text(b.note), amount: cislo(b.amount) ?? castkaZPolozek(vstup?.polozky ?? []),
      purchaseDate: text(b.purchaseDate) ?? s.dnes, category: text(b.category) ?? 'suroviny' });
    if (!stara) seznam.unshift(u);
    const stock = srovnej(s, k, meId, u, vstup?.polozky ?? [], b.toStock === true, `Příjem z účtenky #${u.id}${u.supplier ? ` (${u.supplier})` : ''}`);
    k.hlas('uctenka-pridana', { polozek: u.items.length });
    return ok({ ok: true, receipt: tvar(u), stock });
  }
  if (metoda === 'PATCH') {
    const u = seznam.find(x => x.id === Number(b.id));
    if (!u) return chyba('Účtenka nenalezena', 404);
    if (b.purchaseDate !== undefined) u.purchaseDate = text(b.purchaseDate) ?? u.purchaseDate;
    if (b.category !== undefined) u.category = text(b.category) ?? u.category;
    if (b.amount !== undefined) u.amount = cislo(b.amount) ?? castkaZPolozek(vstup?.polozky ?? []);
    const stock = vstup ? srovnej(s, k, meId, u, vstup.polozky, b.toStock === true, `Oprava účtenky #${u.id}`) : null;
    return ok({ ok: true, amount: u.amount, stock, items: u.items, toStock: u.toStock });
  }
  return undefined;
};

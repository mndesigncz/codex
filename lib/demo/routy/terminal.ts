// Ukázka: Terminál (vlastní pokladna) — stejný tvar odpovědí jako app/api/terminal/*.
// Stav žije v paměti stránky: účty, platby i hotovostní pohyby jsou vidět hned, nic nejde na skutečné API.
// Kavárna s čajem a pár otevřenými účty, oddíly Čaje / Káva / Jídlo, varianty (Malá / Velká konvička) a příplatky (Med, Mléko).

import { ok, chyba, type Obsluha } from '../typy';
import { spocitejPlatby, normalizujMetody, type PlatebniMetoda } from '@/lib/terminalUcet';
import { obsahuje, obsahujeNekde } from '@/lib/hledani';
import { rozpisMetod } from '@/lib/uzaverkaTerminal';
import { souhrnUctu, spocitejUhradu, radekCelkem, vratit, presunPolozky, naHalere, naKoruny, hrubaHalere, rozdelRadekNaDily, spropitneZPrijate } from '@/lib/terminalUcet';
import { cistaObrazek, cenaOd, zkontrolujPriplatky, vychoziDruhStanice, chodyKOdeslani, overChod } from '@/lib/terminalPravidla';
import { demoCertifikatNahran, demoEetRozhodnuti, zaregistrujNastaveniEet } from './eet';
import { sestavSpayd, ibanZVstupu } from '@/lib/spayd';
import { pragueToday } from '@/lib/pragueTime';
import { souhrnTerminalu } from '@/lib/uzaverkaTerminal';
import type { DaySummary } from '@/lib/storyous';
import { SIRKY_TISKU, sirkaTisku, type SirkaTisku } from '@/lib/terminalTisk';
import { emailHosta, maskujEmail, LIMIT_NA_UCET } from '@/lib/terminalEmail';

const DEMO_IBAN = 'CZ6508000000192000145399';

interface DPolozka {
  id: number; uid: string; menuItemId: number; variantId: number | null; productId: string; name: string; unitPrice: number; qty: number;
  modifiers: { id: number; name: string; price: number }[]; note: string | null; vatRate: number | null; discountPct: number | null;
  status: 'active' | 'void'; voidReason: string | null; source: string; addedAt: string; sentAt: string | null;
  lineAmount?: number | null; partNo?: number | null; partCount?: number | null; course?: string | null;
}
interface DUcet {
  id: number; uid: string; tableId: number | null; name: string | null; status: 'open' | 'paid' | 'void'; number: number | null;
  openedAt: string; paidAt: string | null; note: string | null; customerId: number | null; splitFrom: number | null;
  discountPct: number | null; discountAmount: number | null; method: string | null; cashAmount: number | null; qrAmount: number | null;
  tendered: number | null; tip: number; rounding: number; total: number | null; token: string | null; items: DPolozka[];
  guests?: number | null; waiterId?: number | null; extra?: number[];
  /** Rozpis plateb za účet podle způsobu (bez dýška). */
  payments?: Record<string, number> | null;
}

// Souřadnice jsou středy stolů v % plánku (jako v editoru půdorysu).
// `shape` je starý tvar (`circle`|`rect`) pro dnešní tablet, `form` nový (`round`|`square`|`rect`); `roomId` = místnost.
interface DStul { id: number; name: string; seats: number; mapX: number | null; mapY: number | null; mapW: number | null; mapH: number | null; shape: string | null; rot: number; roomId: number | null; form: 'round' | 'square' | 'rect'; active: boolean; tileOrder: number | null }
const stulD = (id: number, name: string, seats: number, roomId: number, form: DStul['form'], mapX: number, mapY: number, mapW: number, mapH: number, rot = 0): DStul =>
  ({ id, name, seats, mapX, mapY, mapW, mapH, shape: form === 'round' ? 'circle' : 'rect', rot, roomId, form, active: true, tileOrder: null });
const MISTNOSTI: { id: number; name: string; position: number; plan: unknown }[] = [
  { id: 1, name: 'Sál', position: 0, plan: null },
];
// Stoly jsou jen dlaždice (bez souřadnic na plánu): Pódium 1–2, čísla 1–8, Lounge 1–3. Souřadnice zůstávají jen pro veřejný půdorys.
const STOLY_VSE: DStul[] = [
  stulD(1, 'Pódium 1', 6, 1, 'rect', 20, 20, 30, 28), stulD(2, 'Pódium 2', 6, 1, 'rect', 60, 20, 30, 28),
  stulD(3, '1', 2, 1, 'round', 11, 50, 19, 28), stulD(4, '2', 2, 1, 'round', 30, 50, 19, 28), stulD(5, '3', 4, 1, 'square', 49, 50, 19, 28),
  stulD(6, '4', 4, 1, 'square', 68, 50, 19, 28), stulD(7, '5', 2, 1, 'round', 87, 50, 19, 28), stulD(8, '6', 4, 1, 'rect', 11, 83, 22, 28),
  stulD(9, '7', 2, 1, 'round', 30, 83, 19, 28), stulD(10, '8', 2, 1, 'round', 49, 83, 19, 28),
  stulD(11, 'Lounge 1', 6, 1, 'rect', 20, 95, 30, 28), stulD(12, 'Lounge 2', 8, 1, 'rect', 60, 95, 30, 28), stulD(13, 'Lounge 3', 4, 1, 'rect', 90, 95, 22, 28),
];
const OBSLUHA: Record<number, string> = { 1: 'Klára Veselá', 2: 'Tomáš Vrba', 3: 'Anna Nováková' };

const MED = { id: 1, name: 'Med', price: 10 }, CITRON = { id: 2, name: 'Citron', price: 5 };
const SKUPINA_DOPLNKY = { id: 1, name: 'Doplňky', min: 0, max: 3, modifiers: [MED, CITRON, { id: 11, name: 'Ovesné mléko', price: 15 }] };
/** Skupiny příplatků podniku (správa v editoru menu); `SKUPINA_DOPLNKY` je jejich první, ať ji dlaždice dál sdílejí. */
const MLEKO_VOLBA = { id: 2, name: 'Mléko', min: 1, max: 1, modifiers: [{ id: 3, name: 'Kravské', price: 0 }, { id: 4, name: 'Ovesné', price: 15 }, { id: 5, name: 'Kokosové', price: 15 }] };
const DRUH_CAJE = { id: 3, name: 'Nálev', min: 1, max: 1, modifiers: [{ id: 6, name: 'První', price: 0 }, { id: 7, name: 'Druhý a třetí', price: 0 }, { id: 8, name: 'Celá série', price: 40 }] };
const SLADIDLO = { id: 4, name: 'Sladidlo', min: 0, max: 1, modifiers: [{ id: 9, name: 'Med', price: 10 }, { id: 10, name: 'Javorový sirup', price: 15 }] };
const SKUPINY: { id: number; name: string; min: number; max: number; modifiers: { id: number; name: string; price: number }[] }[] = [SKUPINA_DOPLNKY, MLEKO_VOLBA, DRUH_CAJE, SLADIDLO];
let dalsiSkupina = 5, dalsiPriplatek = 12, dalsiVarianta = 30;
const cisloOd0 = (v: unknown) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0; };
const skupinaVystup = (g: (typeof SKUPINY)[number]) => ({
  ...g, boardId: 1, itemIds: vsechnyPolozky().filter(i => i.modifierGroups.some((x: any) => x.id === g.id)).map(i => i.id),
});
/** Uloží skupinu příplatků z těla požadavku (stejná pravidla jako ulozSkupinu na serveru). */
function ulozSkupinu(g: (typeof SKUPINY)[number], t: any) {
  g.name = String(t?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || g.name;
  const min = Math.min(10, Math.max(0, Math.round(Number(t?.min ?? 0)) || 0));
  g.min = min; g.max = Math.max(1, min, Math.min(20, Math.round(Number(t?.max ?? 1)) || 1));
  if (Array.isArray(t?.modifiers)) {
    g.modifiers = t.modifiers.filter((m: any) => String(m?.name ?? '').trim()).slice(0, 30).map((m: any) => {
      const stary = g.modifiers.find(x => x.id === Number(m.id));
      return { id: stary ? stary.id : dalsiPriplatek++, name: String(m.name).trim().slice(0, 80), price: cisloOd0(m.price) };
    });
  }
}

const polozka = (id: number, name: string, price: number, extra: Record<string, unknown> = {}) => ({
  id, name, price, priceFrom: false, description: null as string | null, soldOut: false, onTerminal: true, onMenu: true, color: null as string | null,
  vatRate: null as number | null, productId: `m:${id}`, variants: [] as any[], modifierGroups: [] as any[], variantsAsTiles: false,
  fromPrice: price, needsChoice: false, favorite: false, imageUrl: null as string | null, ...extra,
});
/** Dopočítá `fromPrice`, `needsChoice` a `required` jako server (nactiKatalog). */
function obnov(it: any) {
  for (const g of it.modifierGroups) g.required = g.min >= 1;
  it.fromPrice = cenaOd(it.variants.length ? Math.min(...it.variants.map((v: any) => v.price)) : it.price, it.variants, it.modifierGroups);
  it.needsChoice = it.variants.length > 0 || it.modifierGroups.some((g: any) => g.required);
}
/** Kusy prodané dnes podle položky menu (ukázkový „Nejprodávanější dnes“); doplňuje se i z účtů. */
const PRODANO_DNES: Record<number, number> = { 101: 18, 501: 14, 403: 11, 102: 9, 104: 7, 401: 6, 103: 5, 105: 4, 302: 4, 502: 3, 106: 2 };
const v = (id: number, name: string, price: number, item: number) => ({ id, name, price, productId: `m:${item}:v${id}` });
const KATALOG = {
  boardId: 1, boardName: 'Menu', currency: 'CZK', canAddToMenu: true,
  sections: [
    { id: 1, title: 'Čaje', position: 0, items: [
      polozka(101, 'Japonský zelený', 79, { priceFrom: true, favorite: true, variants: [v(1, '0,3 l', 79, 101), v(2, '0,5 l', 98, 101), v(3, 'Konvice 1 l', 168, 101)], modifierGroups: [SKUPINA_DOPLNKY], description: 'Japonský zelený čaj z Uji, svěží a travnatý.' }),
      polozka(102, 'Indický černý', 99, { priceFrom: true, favorite: true, variants: [v(4, 'Konvička 0,5 l', 99, 102), v(5, 'Konvice 1 l', 120, 102)], modifierGroups: [SKUPINA_DOPLNKY] }),
      polozka(103, 'Zrající čaj 2008', 109, { priceFrom: true, variants: [v(6, 'Konvička 0,5 l', 109, 103), v(7, 'Konvice 1 l', 132, 103)], modifierGroups: [DRUH_CAJE] }),
      polozka(104, 'Karkade', 69, { modifierGroups: [SKUPINA_DOPLNKY], favorite: true }),
      polozka(105, 'Earl Grey', 69, { modifierGroups: [SKUPINA_DOPLNKY] }),
      polozka(106, 'Jasmínový zelený', 79, { modifierGroups: [SKUPINA_DOPLNKY] }),
      polozka(107, 'Rooibos vanilka', 69, { modifierGroups: [SKUPINA_DOPLNKY] }),
      polozka(108, 'Máta s citronem', 65),
      polozka(109, 'Stínovaný zelený', 145, { priceFrom: true, variantsAsTiles: true, variants: [v(8, 'Šálek', 145, 109), v(9, 'Konvička', 210, 109)] }),
      polozka(110, 'Zelené latte', 105, { modifierGroups: [MLEKO_VOLBA, SLADIDLO], fromPrice: 105 }),
    ] },
    { id: 2, title: 'Vánoce', position: 1, items: [
      polozka(501, 'Svařák', 79, { favorite: true, priceFrom: true, variants: [v(10, '0,2 l', 79, 501), v(11, '0,3 l', 99, 501)] }),
      polozka(502, 'Vánoční punč', 89), polozka(503, 'Chai s perníkem', 95, { modifierGroups: [MLEKO_VOLBA] }), polozka(504, 'Perníčky', 45),
    ] },
    { id: 3, title: 'Nealko', position: 2, items: [
      polozka(201, 'Domácí limonáda', 69), polozka(202, 'Kombucha', 75), polozka(203, 'Ledový čaj', 65), polozka(204, 'Voda s citronem', 35), polozka(205, 'Kofola', 45, { soldOut: true }),
    ] },
    { id: 4, title: 'Jídlo', position: 3, items: [
      polozka(401, 'Hummus s pitou', 149, { favorite: true }), polozka(402, 'Polévka dne', 89), polozka(403, 'Baklava', 89, { favorite: true }), polozka(404, 'Dýňový koláč', 85),
      polozka(405, 'Datle s mandlemi', 65), polozka(406, 'Mezze pro dva', 289),
    ] },
  ],
};
const STORYOUS_CHYBI: { name: string; category: string | null; price: number }[] = [
  { name: 'Cola 0,33 l', category: 'Nápoje', price: 55 }, { name: 'Sprite 0,33 l', category: 'Nápoje', price: 55 }, { name: 'Vánoční punč', category: 'Nápoje', price: 75 },
];
const vsechnyPolozky = () => KATALOG.sections.flatMap(s => s.items);
vsechnyPolozky().forEach(obnov);

let dalsiMenu = 601, dalsiBill = 20, dalsiItem = 60, dalsiCislo = 41, dalsiPohyb = 3;
const minuty = (n: number) => new Date(Date.now() - n * 60000).toISOString();
const mk = (id: number, itemId: number, name: string, price: number, qty: number, extra: Partial<DPolozka> = {}): DPolozka => ({
  id, uid: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`, menuItemId: itemId, variantId: null, productId: `m:${itemId}`, name, unitPrice: price, qty,
  modifiers: [], note: null, vatRate: null, discountPct: null, status: 'active', voidReason: null, source: 'terminal', addedAt: minuty(30), sentAt: null, ...extra,
});
const otevreny = (id: number, tableId: number | null, minut: number, items: DPolozka[], extra: Partial<DUcet> = {}): DUcet => ({
  id, uid: `10000000-0000-4000-8000-${String(id).padStart(12, '0')}`, tableId, name: null, status: 'open', number: null, openedAt: minuty(minut), paidAt: null, note: null, customerId: null, splitFrom: null,
  discountPct: null, discountAmount: null, method: null, cashAmount: null, qrAmount: null, tendered: null, tip: 0, rounding: 0, total: null, token: null, items, ...extra,
});
const zeleny = (id: number, qty: number, x: Partial<DPolozka> = {}) => mk(id, 101, 'Japonský zelený – 0,5 l', 98, qty, { variantId: 2, productId: 'm:101:v2', ...x });
const UCTY: DUcet[] = [
  otevreny(1, 1, 42, [zeleny(1, 2, { sentAt: minuty(40) }), mk(2, 504, 'Perníčky', 45, 1, { sentAt: minuty(40) }), mk(3, 108, 'Máta s citronem', 65, 1, { sentAt: minuty(40) })], { guests: 2, waiterId: 1 }),
  otevreny(2, 3, 118, [mk(4, 406, 'Mezze pro dva', 289, 2, { sentAt: minuty(100) }), mk(5, 102, 'Indický černý – Konvice 1 l', 120, 2, { variantId: 5, productId: 'm:102:v5', sentAt: minuty(110) }),
    mk(6, 501, 'Svařák – 0,3 l', 99, 4, { variantId: 11, productId: 'm:501:v11', sentAt: minuty(60) }), mk(7, 403, 'Baklava', 89, 2, { sentAt: minuty(30) })], { guests: 4, waiterId: 2 }),
  // Stůl „2“: dva chody — 1. odeslaný, 2. čeká (baklava a pu-erh na později).
  otevreny(3, 4, 72, [zeleny(8, 2, { sentAt: minuty(64) }), mk(9, 102, 'Indický černý – Konvice 1 l', 120, 1, { variantId: 5, productId: 'm:102:v5', sentAt: minuty(64) }),
    mk(10, 501, 'Svařák – 0,3 l', 99, 1, { variantId: 11, productId: 'm:501:v11', sentAt: minuty(64) }), mk(11, 401, 'Hummus s pitou', 149, 1, { sentAt: minuty(64) }),
    mk(12, 403, 'Baklava', 89, 2, { course: '2' }), mk(13, 103, 'Zrající čaj 2008 – Konvice 1 l', 132, 1, { variantId: 7, productId: 'm:103:v7', course: '2', modifiers: [{ id: 6, name: 'První', price: 0 }] })], { guests: 3, waiterId: 1 }),
  otevreny(4, 5, 15, [mk(14, 104, 'Karkade', 69, 1, { sentAt: minuty(13) }), mk(15, 404, 'Dýňový koláč', 85, 1, { sentAt: minuty(13) })], { guests: 1, waiterId: 3 }),
  otevreny(5, 7, 25, [mk(16, 107, 'Rooibos vanilka', 69, 1, { sentAt: minuty(22) }), mk(17, 204, 'Voda s citronem', 35, 1)], { guests: 1, waiterId: 3 }),
  otevreny(6, 8, 140, [zeleny(18, 3, { sentAt: minuty(135) }), mk(19, 109, 'Stínovaný zelený – Konvička', 210, 2, { variantId: 9, productId: 'm:109:v9', sentAt: minuty(130) }),
    mk(20, 406, 'Mezze pro dva', 289, 2, { sentAt: minuty(120) }), mk(21, 502, 'Vánoční punč', 89, 6, { sentAt: minuty(70) }), mk(22, 403, 'Baklava', 89, 4, { sentAt: minuty(40) }), mk(23, 201, 'Domácí limonáda', 69, 2, { source: 'guest', sentAt: minuty(20) })], { guests: 6, waiterId: 2 }),
  otevreny(7, 11, 50, [mk(24, 105, 'Earl Grey', 69, 2, { sentAt: minuty(48), modifiers: [MED] }), mk(25, 402, 'Polévka dne', 89, 2, { sentAt: minuty(45) }), mk(26, 202, 'Kombucha', 75, 1, { sentAt: minuty(30) })], { guests: 2, waiterId: 2 }),
  otevreny(8, 12, 8, [mk(27, 501, 'Svařák – 0,2 l', 79, 1, { variantId: 10, productId: 'm:501:v10' })], { guests: 1, waiterId: 1 }),
  otevreny(9, 13, 33, [mk(28, 203, 'Ledový čaj', 65, 2, { sentAt: minuty(30) }), mk(29, 405, 'Datle s mandlemi', 65, 1, { sentAt: minuty(30) })], { guests: 2, waiterId: 3 }),
  otevreny(10, null, 4, [mk(30, 110, 'Zelené latte', 105, 2, { modifiers: [{ id: 4, name: 'Ovesné', price: 15 }] })], { name: 'Pavel (s sebou)', waiterId: 1 }),
];

interface DBon { id: number; billId: number; stationId: number; course: string; sentAt: string; doneAt: string | null; itemIds: number[] }
const STANICE = [{ id: 1, name: 'Bar', kind: 'bar', position: 0, active: true }, { id: 2, name: 'Kuchyň', kind: 'kitchen', position: 1, active: true }];
/** Přiřazení sekcí ke stanici (null = výchozí podle názvu, v ukázce Jídlo → Kuchyň, ostatní → Bar). */
const SEKCE_STANICE: Record<number, number | null> = { 1: null, 2: null, 3: null, 4: null, 5: null };
const vychoziStanice = (title: string) => (vychoziDruhStanice(title) === 'kitchen' ? STANICE.find(s => s.kind === 'kitchen') : STANICE.find(s => s.kind === 'bar')) ?? STANICE[0];
const stanicePolozky = (menuItemId: number) => {
  const sec = KATALOG.sections.find(s => s.items.some(i => i.id === menuItemId));
  const nast = sec ? SEKCE_STANICE[sec.id] : null;
  return STANICE.find(s => s.id === nast && s.active) ?? (sec ? vychoziStanice(sec.title) : STANICE[0]);
};
const sekceStanic = () => KATALOG.sections.map(s => ({ id: s.id, title: s.title, boardId: 1, stationId: SEKCE_STANICE[s.id] ?? null, effectiveStationId: (STANICE.find(x => x.id === SEKCE_STANICE[s.id] && x.active) ?? vychoziStanice(s.title)).id }));
let dalsiBon = 4;
const BONY: DBon[] = [];
/** Kolikrát se která účtenka v ukázce „poslala“ e-mailem (limit jako na serveru). */
const ODESLANE_MAILY = new Map<number, number>();
const bonPolozky = (id: number) => { for (let i = BONY.length - 1; i >= 0; i--) if (BONY[i].itemIds.includes(id)) return BONY[i]; return null; };
const tvarBonu = (b: DBon) => {
  const u = UCTY.find(x => x.id === b.billId);
  const obsluha = u?.waiterId ? OBSLUHA[u.waiterId] ?? null : null;
  const items = (u?.items ?? []).filter(i => b.itemIds.includes(i.id));
  return {
    id: b.id, billId: b.billId, billName: u?.name ?? null, tableId: u?.tableId ?? null, tableName: u ? stul(u) : null, waiter: obsluha, stationId: b.stationId, course: b.course,
    sentAt: b.sentAt, doneAt: b.doneAt, doneBy: b.doneAt ? 'Anna Nováková' : null, cancelled: items.length > 0 && items.every(i => i.status === 'void'),
    items: items.map(i => ({ id: i.id, itemId: i.id, name: i.name, qty: i.qty, modifiers: i.modifiers, note: i.note, voided: i.status === 'void' })),
  };
};
/** Odešle neodeslané položky daných chodů na stanice: bon na stanici a chod (sdílí „Odeslat“ i platba, N18). */
const odesliPolozky = (u: DUcet, chody: string[]): { bons: DBon[]; sent: number } => {
  const kOdeslani = u.items.filter(i => i.status === 'active' && !i.sentAt && chody.includes(i.course ?? '1'));
  const bons: DBon[] = [];
  for (const i of kOdeslani) {
    i.sentAt = new Date().toISOString();
    const sid = stanicePolozky(i.menuItemId).id; const chod = i.course ?? '1';
    let b = bons.find(x => x.stationId === sid && x.course === chod);
    if (!b) { b = { id: dalsiBon++, billId: u.id, stationId: sid, course: chod, sentAt: i.sentAt, doneAt: null, itemIds: [] }; bons.push(b); BONY.push(b); }
    b.itemIds.push(i.id);
  }
  return { bons, sent: kOdeslani.length };
};
const tvarPolozky = (p: DPolozka) => ({ ...p, course: p.course ?? null, bon: (() => { const b = p.sentAt ? bonPolozky(p.id) : null; return b ? { id: b.id, stationId: b.stationId, stationName: STANICE.find(s => s.id === b.stationId)?.name ?? null, done: b.doneAt != null } : null; })(), lineAmount: p.lineAmount ?? null, partNo: p.partNo ?? null, partCount: p.partCount ?? null, lineTotal: radekCelkem({ unitPrice: p.unitPrice, qty: p.qty, modifiers: p.modifiers, discountPct: p.discountPct, status: p.status, lineAmount: p.lineAmount }) });
const souhrn = (u: DUcet) => souhrnUctu({
  radky: u.items.map(p => ({ unitPrice: p.unitPrice, qty: p.qty, modifiers: p.modifiers, discountPct: p.discountPct, status: p.status, vatRate: p.vatRate, lineAmount: p.lineAmount })),
  sleva: { pct: u.discountPct, castka: u.discountAmount },
});
const stul = (u: DUcet) => STOLY_VSE.find(t => t.id === u.tableId)?.name ?? null;
const tvar = (u: DUcet) => {
  const s = souhrn(u);
  const hot = spocitejUhradu({ total: s.total, method: 'cash' });
  const zaplaceno = u.status === 'paid';
  return {
    id: u.id, uid: u.uid, version: 0, tableId: u.tableId, tableName: stul(u), name: u.name, status: u.status,
    payments: zaplaceno ? castiUctu(u) : null,
    guests: u.guests ?? null, waiterId: u.waiterId ?? null, waiterName: u.waiterId ? OBSLUHA[u.waiterId] ?? null : null,
    tableIds: [...(u.tableId != null ? [u.tableId] : []), ...(u.extra ?? [])], tableNames: [...(u.tableId != null ? [stul(u) ?? ''] : []), ...(u.extra ?? []).map(id => STOLY_VSE.find(t => t.id === id)?.name ?? '')], number: u.number, openedAt: u.openedAt, openedBy: 1, openedByName: OBSLUHA[u.waiterId ?? 1] ?? null,
    paidAt: u.paidAt, note: u.note, customerId: u.customerId, splitFrom: u.splitFrom, discountPct: u.discountPct, discountAmount: u.discountAmount,
    method: u.method, cashAmount: u.cashAmount, qrAmount: u.qrAmount, tendered: u.tendered, tip: u.tip, rounding: u.rounding,
    change: zaplaceno && u.tendered != null ? vratit(u.tendered, (u.cashAmount ?? 0) + (u.method === 'qr' ? 0 : u.tip)).zmena : null,
    receiptToken: zaplaceno ? u.token : null, items: u.items.map(tvarPolozky), summary: s, cashDue: hot.hotove, cashRounding: hot.zaokrouhleni, total: zaplaceno ? u.total : null,
  };
};
const DELENI = new Set<string>();
const castiUctu = (u: DUcet): Record<string, number> => u.payments ?? Object.fromEntries(Object.entries({ cash: u.cashAmount ?? 0, qr: u.qrAmount ?? 0 }).filter(([, v]) => v));
const najdi = (ref: string) => UCTY.find(u => String(u.id) === ref || u.uid === ref);
// Ukázkové bony: odeslané položky otevřených účtů mají bon; poslední bony na baru a v kuchyni ještě čekají.
{
  const sekceKuchyne = new Set(KATALOG.sections.filter(x => vychoziDruhStanice(x.title) === 'kitchen').flatMap(x => x.items.map(i => i.id)));
  for (const u of UCTY.filter(x => x.status === 'open')) {
    const skupiny = new Map<string, DPolozka[]>();
    for (const i of u.items.filter(x => x.sentAt)) {
      const k = `${sekceKuchyne.has(i.menuItemId) ? 2 : 1}|${i.sentAt}`;
      skupiny.set(k, [...(skupiny.get(k) ?? []), i]);
    }
    for (const [k, polozky] of skupiny) {
      const [st, sent] = k.split('|');
      const stari = (Date.now() - new Date(sent).getTime()) / 60000;
      BONY.push({ id: dalsiBon++, billId: u.id, stationId: Number(st), course: polozky[0].course ?? '1', sentAt: sent, doneAt: stari > 20 ? new Date(new Date(sent).getTime() + 8 * 60000).toISOString() : null, itemIds: polozky.map(i => i.id) });
    }
  }
}
const stavUctu = (u: DUcet) => ({
  id: u.id, uid: u.uid, tableId: u.tableId, tableName: stul(u), name: u.name, openedAt: u.openedAt, openedByName: OBSLUHA[u.waiterId ?? 1] ?? null, total: souhrn(u).total,
  guests: u.guests ?? null, waiterId: u.waiterId ?? null, waiterName: u.waiterId ? OBSLUHA[u.waiterId] ?? null : null, tableIds: [...(u.tableId != null ? [u.tableId] : []), ...(u.extra ?? [])],
  items: u.items.filter(p => p.status === 'active').length, guestItems: u.items.filter(p => p.status === 'active' && p.source === 'guest').length, customerId: u.customerId,
});
const MOVES: { id: number; kind: 'in' | 'out'; amount: number; note: string | null; at: string }[] = [
  { id: 1, kind: 'in', amount: 2000, note: 'Drobné do pokladny', at: minuty(300) },
  { id: 2, kind: 'out', amount: 250, note: 'Mléko z obchodu', at: minuty(120) },
];

/** Dnešní zaplacené účty pro historii (vrácený je poslední). */
function zaplacenyUcet(id: number, cislo: number, o: Partial<DUcet> & { items: DPolozka[]; minutZpet: number }): DUcet {
  const { items, minutZpet, ...r } = o;
  return { id, uid: `10000000-0000-4000-8000-${String(id).padStart(12, '0')}`, tableId: null, name: null, status: 'paid', number: cislo, openedAt: minuty(minutZpet + 25), paidAt: minuty(minutZpet), note: null,
    customerId: null, splitFrom: null, discountPct: null, discountAmount: null, method: 'cash', cashAmount: null, qrAmount: null, tendered: null, tip: 0, rounding: 0, total: null,
    token: `demohist${id}abcdefghijklmnopqrstuvwxyz`, items, guests: 2, waiterId: 1, ...r };
}
UCTY.push(
  zaplacenyUcet(101, 36, { name: 'Jana (s sebou)', minutZpet: 95, items: [mk(101, 501, 'Svařák – 0,3 l', 99, 2, { variantId: 11, productId: 'm:501:v11' })], method: 'cash', cashAmount: 198, tendered: 200, total: 198 }),
  zaplacenyUcet(102, 37, { tableId: 2, minutZpet: 70, items: [zeleny(102, 1, { modifiers: [MED] }), mk(108, 403, 'Baklava', 89, 1)], method: 'mixed', cashAmount: 100, qrAmount: 0, payments: { cash: 100, voucher: 97 }, total: 197 }),
  zaplacenyUcet(103, 38, { tableId: 9, minutZpet: 48, items: [mk(103, 102, 'Indický černý – Konvice 1 l', 120, 1, { variantId: 5, productId: 'm:102:v5' }), mk(104, 401, 'Hummus s pitou', 149, 1), mk(105, 202, 'Kombucha', 75, 1)], method: 'qr', qrAmount: 344, tip: 26, total: 344 }),
  zaplacenyUcet(104, 39, { tableId: 6, minutZpet: 30, items: [mk(106, 104, 'Karkade', 69, 2)], method: 'cash', cashAmount: 138, tendered: 200, tip: 12, total: 138 }),
  zaplacenyUcet(105, 40, { tableId: 10, minutZpet: 12, status: 'void', items: [mk(107, 502, 'Vánoční punč', 89, 2)], method: 'cash', cashAmount: 178, total: 178 }),
);
const ZAPLACENO_DNES = { n: 13, cash: 2460, qr: 1630, tips: 185, discounts: 40, rounding: -3 };
/** Po Z reportu se denní čísla počítají jen z plateb po uzavření směny. */
let zPo: string | null = null;
const ZAVRENE: { id: number; number: number; day: string; closedAt: string; closedBy: number; note: string | null; countedCash: number | null; uid: string | null }[] = [];

function den() {
  const zaklad = zPo ? { n: 0, cash: 0, qr: 0, tips: 0, discounts: 0, rounding: 0 } : ZAPLACENO_DNES;
  const dnes = UCTY.filter(u => u.status === 'paid' && u.paidAt && (!zPo || u.paidAt > zPo));
  const cash = zaklad.cash + dnes.reduce((a, u) => a + (castiUctu(u).cash ?? 0), 0);
  const metody = { qr: zaklad.qr, voucher: 0, transfer: 0, other: 0 } as Record<string, number>;
  for (const u of dnes) for (const [k, v] of Object.entries(castiUctu(u))) if (k !== 'cash') metody[k] = (metody[k] ?? 0) + v;
  const qr = naKoruny(Object.values(metody).reduce((a, v) => a + naHalere(v), 0));
  const cashIn = MOVES.filter(m => m.kind === 'in').reduce((a, m) => a + m.amount, 0);
  const cashOut = MOVES.filter(m => m.kind === 'out').reduce((a, m) => a + m.amount, 0);
  const otevrene = UCTY.filter(u => u.status === 'open');
  return {
    day: pragueToday(), bills: zaklad.n + dnes.length, total: naKoruny(naHalere(cash) + naHalere(qr)), cash, qr, methods: metody,
    tips: zaklad.tips + dnes.reduce((a, u) => a + u.tip, 0), rounding: zaklad.rounding, discounts: zaklad.discounts,
    moves: MOVES, cashIn, cashOut, expectedCash: naKoruny(naHalere(cash) + naHalere(cashIn) - naHalere(cashOut)),
    openBills: otevrene.length, openTotal: naKoruny(otevrene.reduce((a, u) => a + naHalere(souhrn(u).total), 0)),
  };
}

const SETTINGS = { posMode: 'terminal', zdroj: 'terminal' as 'terminal' | 'partner' | 'none', partnerConnected: false, payIban: DEMO_IBAN as string | null, payAccountName: 'U Lípy (ukázka)' as string | null, vatPayer: false, cashRounding: 'nearest',
  receiptFooter: 'Děkujeme za návštěvu' as string | null, eetEnabled: false, eetProvozovna: null as string | null, eetPokladna: null as string | null, terminalBoardId: null as number | null,
  effectiveBoard: { id: 1, name: 'Menu', currency: 'CZK' }, ico: null as string | null, dic: null as string | null,
  // Tisk (kolo štafety 3): v ukázce je nabídka tisku bonu po odeslání zapnutá, ať jde vyzkoušet.
  receiptWidth: '80' as SirkaTisku, bonPrint: true,
  payMethods: normalizujMetody([{ key: 'cash' }, { key: 'qr' }, { key: 'voucher', label: 'Stravenky', enabled: true }, { key: 'transfer', label: 'Převodem', enabled: true }, { key: 'other', label: 'Jiné', enabled: true }]) as PlatebniMetoda[] };

/** Plátce DPH podle nastavení Terminálu v ukázce (editor menu podle toho nabízí sazbu). */
export const demoPlatceDph = () => SETTINGS.vatPayer;

let dalsiPolozkaMenu = 900;
/** Volná položka (S6): název 1–80, cena 0–100 000; s `saveToMenu` vznikne položka v menu (on_menu = false) a řádek se na ni naváže. */
function pridejVolnou(u: DUcet, t: any) {
  const c = t?.custom ?? {};
  const name = String(c.name ?? '').replace(/\s+/g, ' ').trim();
  const price = Number(String(c.price ?? '').replace(',', '.'));
  if (name.length < 1 || name.length > 80) return chyba('Název volné položky musí mít 1 až 80 znaků.');
  if (c.price == null || c.price === '' || !Number.isFinite(price) || price < 0 || price > 100000) return chyba('Cena volné položky musí být od 0 do 100 000.');
  if (t?.uid && u.items.some(p => p.uid === t.uid)) return null;
  let menuItemId: number | null = null; let productId = 'x:volna';
  if (t?.saveToMenu === true) {
    const sekce = KATALOG.sections.find(x => x.id === Number(c.sectionId ?? t?.sectionId)) ?? KATALOG.sections[0];
    if (!sekce) return chyba('Pro novou položku není v menu žádná kategorie.');
    menuItemId = dalsiPolozkaMenu++; productId = `m:${menuItemId}`;
    sekce.items.push(polozka(menuItemId, name, Math.round(price), { onMenu: false }));
  }
  u.items.push({
    id: dalsiItem++, uid: t?.uid ?? `20000000-0000-4000-8000-${String(dalsiItem).padStart(12, '0')}`, menuItemId: menuItemId as any, variantId: null, productId,
    name, unitPrice: Math.round(price * 100) / 100, qty: Math.max(0.001, Number(t?.qty) || 1), modifiers: [],
    note: t?.note ? String(t.note).slice(0, 200) : null, vatRate: null, discountPct: null, status: 'active', voidReason: null, source: 'terminal', addedAt: new Date().toISOString(), sentAt: null, course: overChod(t?.course).ok ? ((overChod(t?.course) as any).chod ?? null) : null,
  });
  return null;
}

function pridej(u: DUcet, t: any) {
  if (t?.custom != null) return pridejVolnou(u, t);
  const it = vsechnyPolozky().find(p => p.id === Number(t?.menuItemId));
  if (!it) return chyba('Položka v menu není.', 404);
  if (it.soldOut) return chyba('Položka je vyprodaná.', 409);
  const v = it.variants.length ? it.variants.find((x: any) => x.id === Number(t?.variantId)) : null;
  if (it.variants.length && !v) return chyba('Vyber velikost.');
  if (t?.uid && u.items.some(p => p.uid === t.uid)) return null;
  const skup: any[] = it.modifierGroups;
  const ids = ((t?.modifierIds as number[]) ?? []).map(Number);
  const mods = ids.map(id => skup.flatMap(g => g.modifiers).find((m: any) => m.id === id));
  if (mods.some(m => !m)) return chyba('Příplatek k téhle položce nepatří.');
  const poSkupine = new Map<number, number>();
  for (const id of ids) { const g = skup.find(x => x.modifiers.some((m: any) => m.id === id)); if (g) poSkupine.set(g.id, (poSkupine.get(g.id) ?? 0) + 1); }
  const chybaPriplatku = zkontrolujPriplatky(skup.map(g => ({ id: g.id, min: g.min, max: g.max })), poSkupine, false);
  if (chybaPriplatku) return chyba(chybaPriplatku.error);
  u.items.push({
    id: dalsiItem++, uid: t?.uid ?? `20000000-0000-4000-8000-${String(dalsiItem).padStart(12, '0')}`, menuItemId: it.id, variantId: v ? v.id : null, productId: v ? v.productId : it.productId,
    name: v ? `${it.name} – ${v.name}` : it.name, unitPrice: v ? v.price : it.price, qty: Math.max(0.001, Number(t?.qty) || 1), modifiers: mods.map((m: any) => ({ id: m.id, name: m.name, price: m.price })),
    note: t?.note ? String(t.note).slice(0, 200) : null, vatRate: null, discountPct: null, status: 'active', voidReason: null, source: 'terminal', addedAt: new Date().toISOString(), sentAt: null, course: overChod(t?.course).ok ? ((overChod(t?.course) as any).chod ?? null) : null,
  });
  return null;
}

function zaplat(u: DUcet, t: any) {
  if (u.status === 'paid') return { bill: tvar(u), alreadyPaid: true, change: 0, receiptUrl: `/u/${u.token}`, loyalty: null };
  const s = souhrn(u);
  if (!u.items.some(p => p.status === 'active')) return chyba('Účet je prázdný.');
  const hotovo = (method: string, uh: { hotove: number; zaokrouhleni: number; uctovano: number; spropitne: number; hotoveCelkem: number }, casti: Record<string, number>, tendered: number | null) => {
    Object.assign(u, { status: 'paid', paidAt: new Date().toISOString(), number: dalsiCislo++, method, cashAmount: uh.hotove, qrAmount: casti.qr ?? 0, tendered, tip: uh.spropitne, rounding: uh.zaokrouhleni, total: uh.uctovano,
      payments: { ...(uh.hotove ? { cash: uh.hotove } : {}), ...casti }, token: `demo${u.id}abcdefghijklmnopqrstuvwxyz` });
    return { bill: tvar(u), alreadyPaid: false, change: tendered != null && uh.hotoveCelkem > 0 ? vratit(tendered, uh.hotoveCelkem).zmena : 0, receiptUrl: `/u/${u.token}`, loyalty: null };
  };
  if (Array.isArray(t?.payments)) {
    // F7: kombinace způsobů; přebytek nad účtem je dýško, způsob musí být zapnutý v nastavení.
    const povolene = new Set(SETTINGS.payMethods.filter(m => m.enabled).map(m => m.key as string));
    if ((t.payments as any[]).some(p => !povolene.has(String(p?.method)))) return chyba('Tenhle způsob platby není zapnutý.');
    const vp = spocitejPlatby({ total: s.total, payments: t.payments });
    if (!vp.ok) return chyba(vp.error ?? 'Platba je neplatná.');
    const tendered = vp.hotoveCelkem > 0 && t?.tendered != null ? Number(t.tendered) : null;
    if (tendered != null && vratit(tendered, vp.hotoveCelkem).chybi > 0) return chyba('Přijatá částka nestačí.');
    return hotovo(vp.zpusob, vp, vp.casti as Record<string, number>, tendered);
  }
  const method = String(t?.method);
  const qrCast = t?.qr != null ? Number(t.qr) : t?.cash != null ? Math.round((s.total - Number(t.cash)) * 100) / 100 : null;
  let uh = spocitejUhradu({ total: s.total, method: method as any, qr: qrCast, tip: Number(t?.tip) || 0 });
  if (!uh.ok) return chyba(uh.error ?? 'Platba je neplatná.');
  let tendered = t?.tendered != null ? Number(t.tendered) : null;
  if (t?.received != null && t.received !== '') {
    // Dýško přepsáním částky (F3): dýško = přijato − k úhradě.
    const d = spropitneZPrijate(naKoruny(naHalere(uh.hotove) + naHalere(uh.qr)), Number(t.received));
    if (!d.ok) return chyba(d.error);
    uh = spocitejUhradu({ total: s.total, method: method as any, qr: qrCast, tip: d.tip });
    tendered = uh.hotoveCelkem > 0 ? uh.hotoveCelkem : null;
  }
  if (tendered != null && uh.hotoveCelkem > 0 && vratit(tendered, uh.hotoveCelkem).chybi > 0) return chyba('Přijatá částka nestačí.');
  return hotovo(method, uh, uh.qr > 0 ? { qr: uh.qr } : {}, tendered);
}

/**
 * GET /api/pos/summary ve scéně Terminál: stejné tvary jako ostrý server (lib/uzaverkaTerminal). Ostatní scény
 * (a Terminál přepnutý na partnera) dál dostávají Storyous souhrn ze zaklad.ts, proto `null`.
 */
export function demoPosSouhrn(datum: string) {
  let scena: string | null = null;
  try { scena = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('scena'); } catch { /* bez adresy */ }
  if (scena !== 'terminal' || SETTINGS.zdroj !== 'terminal') return null;
  const d = den();
  const qrTips = d.cash + d.qr > 0 ? Math.round(d.tips * d.qr / (d.cash + d.qr)) : 0;
  const souhrn: DaySummary = { date: datum || d.day, bills: d.bills, total: d.total, cash: d.cash, card: 0, other: d.qr, methods: Object.fromEntries(Object.entries(d.methods).filter(([, v]) => v)), tips: d.tips, tipsCash: d.tips - qrTips, tipsCard: 0, tipsOther: qrTips, withoutTax: null, discounts: d.discounts, refundCount: 0, refundTotal: 0 };
  const pohyby = d.moves.map(m => ({ id: m.id, uid: `00000000-0000-4000-8000-${String(m.id).padStart(12, '0')}`, kind: m.kind, amount: m.amount, note: m.note, at: m.at, by: 'Klára Veselá' }));
  return souhrnTerminalu(souhrn, pohyby, { pocet: d.openBills, castka: d.openTotal }, demoEetRozhodnuti().aktivni ? { aktivni: true, pending: 0 } : null);
}

/** Stav EET tržby v ukázce: jen když EET běží (zapnuté a dokončené) „odesláno“ se zkušebním POK (-ff), jinak null. */
zaregistrujNastaveniEet(() => ({ zapnuto: SETTINGS.eetEnabled, provozovna: SETTINGS.eetProvozovna, pokladna: SETTINGS.eetPokladna }));
/**
 * Ukázka schválení vedoucím (S4): sleva 100 % („zdarma“) chce PIN vedoucího; v ukázce platí PIN 123456.
 * Skutečný server rozhoduje podle oprávnění jednajícího, tady jen předvádí celý tok (403 needs_approval → PIN → token → zopakování).
 */
const DEMO_PIN = '123456';
const TOKENY = new Set<string>();
let spatnePiny = 0, zamcenoDo = 0;
const zadaSchvaleni = (t: any, _akce: string, pct: unknown, zdarma = false) => {
  if (!(Number(pct) >= 100 || zdarma)) return false;
  const tok = String(t?.schvaleni ?? '');
  if (tok && TOKENY.delete(tok)) return false;
  return true;
};
const schvaleniChyba = (akce: string) => chyba('Tohle smí jen vedoucí. Požádej ho o schválení.', 403, { code: 'needs_approval', akce });
const demoEet = () => (demoEetRozhodnuti().aktivni ? { state: 'sent' as const, pok: 'DEMO-ff', test: true } : null);

export const terminal: Obsluha = (p, k) => {
  const { cesta, metoda } = p;
  if (cesta.startsWith('/api/u/')) {
    const u = UCTY.find(x => x.token === cesta.slice('/api/u/'.length));
    if (!u) return chyba('Účtenka nenalezena.', 404);
    const b = tvar(u);
    const nazvy = new Map<string, string>(SETTINGS.payMethods.map(m => [m.key, m.label]));
    return ok({ receipt: { podnik: { nazev: 'U Lípy (ukázka)', ico: SETTINGS.ico, dic: SETTINGS.dic, adresa: 'Lipová 12, Olomouc' }, cislo: b.number, zaplaceno: b.paidAt, mena: 'CZK', metoda: b.method,
      polozky: b.items.filter(i => i.status === 'active').map(i => ({ nazev: i.name, mnozstvi: i.qty, cena: i.unitPrice, priplatky: i.modifiers.map(m => m.name), poznamka: null, celkem: i.lineTotal,
        slevaPct: i.discountPct != null && i.discountPct > 0 ? i.discountPct : null, dil: i.partCount ? `1/${i.partCount}` : null })),
      mezisoucet: b.summary.mezisoucet, sleva: b.summary.sleva, zaokrouhleni: b.rounding, spropitne: b.tip, celkem: b.total ?? b.summary.total, dph: b.summary.dph ?? null, paticka: SETTINGS.receiptFooter, vracena: u.status === 'void',
      platby: Object.entries(b.payments ?? {}).filter(([, v]) => Number(v) > 0).map(([klic, v]) => ({ klic, nazev: nazvy.get(klic) ?? null, castka: Number(v) })),
      prijato: b.tendered, vraceno: b.change, stul: b.tableName,
      eet: u.status === 'paid' && demoEetRozhodnuti().aktivni ? { pok: 'DEMO-0000-0000-ff', test: true, provozovna: SETTINGS.eetProvozovna, pokladna: SETTINGS.eetPokladna } : null,
      pasmo: 'Europe/Prague', tisk: { sirka: SETTINGS.receiptWidth } } });
  }
  if (!cesta.startsWith('/api/terminal')) return undefined;
  const r = cesta.slice('/api/terminal'.length);

  if (r === '/state' && metoda === 'GET') {
    const otevrene = UCTY.filter(u => u.status === 'open');
    return ok({
      teamId: 1,
      rooms: MISTNOSTI.map(({ id, name, position }) => ({ id, name, position })),
      tables: STOLY_VSE.filter(t => t.active).map(t => { const u = otevrene.filter(x => x.tableId === t.id || (x.extra ?? []).includes(t.id)); return { ...t, bills: u.length, total: naKoruny(u.reduce((a, x) => a + naHalere(souhrn(x).total), 0)), since: u[0]?.openedAt ?? null }; }),
      bills: otevrene.map(stavUctu), enabled: SETTINGS.zdroj === 'terminal', zdroj: SETTINGS.zdroj,
      stations: STANICE.filter(s => s.active).map(s => ({ id: s.id, name: s.name, kind: s.kind })),
      eet: SETTINGS.eetEnabled ? { pending: 0, oldestHours: null, alarm: 'ok', hoursLeft: null, lastError: null, failing: 0, certificate: demoCertifikatNahran() ? 'ok' : 'missing', environment: 'playground', ...demoEetRozhodnuti() } : null,
      settings: { teamName: 'U Lípy (ukázka)', currency: 'CZK', vatPayer: false, cashRounding: 'nearest', qrReady: true, receiptFooter: SETTINGS.receiptFooter,
        receiptWidth: SETTINGS.receiptWidth, bonPrint: SETTINGS.bonPrint, timeZone: 'Europe/Prague',
        payMethods: SETTINGS.payMethods.filter(m => m.enabled).map(m => ({ key: m.key, label: m.label })) },
      can: { sell: true, storno: true, discount: true, move: true, cash: true, settings: true, prices: true, soldOut: true, editMenu: true, station: true, floorplan: true },
    });
  }
  // F4: stanice, odeslání na stanice (bony), fronta bonů pro obrazovku stanice.
  if (r === '/stations') {
    if (metoda === 'GET') return ok({ stations: STANICE, sections: sekceStanic() });
    if (metoda === 'PUT') {
      const t = p.telo ?? {};
      if (Array.isArray(t.stations)) {
        const nazvy = t.stations.map((x: any) => String(x?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40));
        if (nazvy.some((n: string) => !n)) return chyba('Stanice musí mít název.');
        if (new Set(nazvy.map((n: string) => n.toLowerCase())).size !== nazvy.length) return chyba('Dvě stanice nemůžou mít stejný název.');
        const nove = t.stations.slice(0, 12).map((x: any, i: number) => {
          const stary = STANICE.find(s => s.id === Number(x?.id));
          return { id: stary ? stary.id : Math.max(0, ...STANICE.map(s => s.id), 0) + 1 + i, name: nazvy[i], kind: x?.kind === 'bar' || x?.kind === 'kitchen' ? x.kind : (stary?.kind ?? null), position: i, active: x?.active !== false };
        });
        STANICE.splice(0, STANICE.length, ...nove);
      }
      if (t.sections && typeof t.sections === 'object') {
        for (const [k, v] of Object.entries(t.sections as Record<string, unknown>)) {
          const sid = Number(k); const st = v == null || v === '' ? null : Number(v);
          if (st != null && !STANICE.some(s => s.id === st && s.active)) return chyba('Stanice nenalezena.');
          if (sid in SEKCE_STANICE) SEKCE_STANICE[sid] = st;
        }
      }
      return ok({ stations: STANICE, sections: sekceStanic() });
    }
  }
  const stBony = r.match(/^\/station\/(\d+)\/bons$/);
  if (stBony && metoda === 'GET') {
    const st = STANICE.find(s => s.id === Number(stBony[1]));
    if (!st) return chyba('Stanice nenalezena.', 404);
    const status = p.q.get('status') === 'done' || p.q.get('status') === 'all' ? p.q.get('status') : 'pending';
    const since = p.q.get('since') ? new Date(String(p.q.get('since'))).getTime() : null;
    const bons = BONY.filter(b => b.stationId === st.id)
      .filter(b => status === 'all' || (status === 'pending' ? b.doneAt == null : b.doneAt != null))
      .filter(b => since == null || Math.max(new Date(b.sentAt).getTime(), b.doneAt ? new Date(b.doneAt).getTime() : 0) > since)
      .map(tvarBonu).filter(b => status !== 'pending' || !b.cancelled);
    return ok({ station: st, bons, serverTime: new Date().toISOString(), pending: BONY.filter(b => b.stationId === st.id && b.doneAt == null).length });
  }
  const bonRoute = r.match(/^\/bons\/(\d+)$/);
  if (bonRoute && metoda === 'PATCH') {
    const b = BONY.find(x => x.id === Number(bonRoute[1]));
    if (!b) return chyba('Bon nenalezen.', 404);
    if (typeof p.telo?.done !== 'boolean') return chyba('Chybí stav bonu (done).');
    b.doneAt = p.telo.done ? (b.doneAt ?? new Date().toISOString()) : null;
    k.hlas('terminal-bon', { bon: b.id, done: p.telo.done });
    return ok({ bon: tvarBonu(b) });
  }
  if (r === '/catalog' && metoda === 'GET') {
    const vse = vsechnyPolozky();
    const pocty = new Map<number, number>(Object.entries(PRODANO_DNES).map(([id, q]) => [Number(id), q]));
    for (const u of UCTY) if (u.status !== 'void') for (const i of u.items) if (i.status === 'active' && i.menuItemId != null) pocty.set(i.menuItemId, (pocty.get(i.menuItemId) ?? 0) + i.qty);
    return ok({ ...KATALOG, canAddToMenu: true, favorites: vse.filter(i => i.favorite).map(i => i.id),
      topToday: [...pocty.entries()].filter(([id]) => vse.some(i => i.id === id)).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 12).map(([id, qty]) => ({ id, qty })) });
  }
  // Doplnění menu ze Storyous (S8): ukázka má připojenou kasu se třemi produkty, které v menu chybí.
  if (r === '/storyous-rozdil' && metoda === 'GET') {
    return ok({ connected: true, chybi: STORYOUS_CHYBI.length, ukazka: STORYOUS_CHYBI.slice(0, 10), rozdilneCeny: 0 });
  }
  if (r === '/storyous-doplnit' && metoda === 'POST') {
    const sekce = KATALOG.sections.find(x => x.title === 'Nápoje') ?? (KATALOG.sections.push({ id: 4, title: 'Nápoje', position: 3, items: [] as any[] }), KATALOG.sections[KATALOG.sections.length - 1]);
    const pridano = STORYOUS_CHYBI.length;
    for (const x of STORYOUS_CHYBI.splice(0)) sekce.items.push(polozka(dalsiPolozkaMenu++, x.name, x.price, { onMenu: false, productId: `storyous-${dalsiPolozkaMenu}` }));
    return ok({ pridano, sekci: pridano ? 1 : 0 });
  }
  const kat = r.match(/^\/catalog\/items\/(\d+)$/);
  if (kat && metoda === 'PATCH') {
    const it = vsechnyPolozky().find(x => x.id === Number(kat[1]));
    if (!it) return chyba('Položka v menu není.', 404);
    if (p.telo?.price !== undefined) {
      if (p.telo?.variantId != null) { const v = it.variants.find((x: any) => x.id === Number(p.telo.variantId)); if (v) v.price = Number(p.telo.price); }
      else it.price = Number(p.telo.price);
      if (it.variants.length) it.price = Math.min(...it.variants.map((v: any) => v.price));
      obnov(it);
    }
    if (p.telo?.soldOut !== undefined) it.soldOut = p.telo.soldOut === true;
    if (p.telo?.favorite !== undefined) {
      if (typeof p.telo.favorite !== 'boolean') return chyba('Oblíbená musí být ano, nebo ne.');
      it.favorite = p.telo.favorite;
    }
    return ok({ item: it });
  }
  if (kat && metoda === 'PUT') {
    const it = vsechnyPolozky().find(x => x.id === Number(kat[1]));
    if (!it) return chyba('Položka v menu není.', 404);
    const t = p.telo ?? {};
    if (typeof t.onTerminal === 'boolean') it.onTerminal = t.onTerminal;
    if (typeof t.onMenu === 'boolean') it.onMenu = t.onMenu;
    if ('color' in t) it.color = t.color ? String(t.color) : null;
    if ('vatRate' in t) it.vatRate = t.vatRate === null || t.vatRate === '' ? null : Number(t.vatRate);
    if (Array.isArray(t.variants)) {
      it.variants = t.variants.filter((v: any) => String(v?.name ?? '').trim()).slice(0, 12).map((v: any) => {
        const id = it.variants.some((x: any) => x.id === Number(v.id)) ? Number(v.id) : dalsiVarianta++;
        return { id, name: String(v.name).trim().slice(0, 80), price: cisloOd0(v.price), productId: `m:${it.id}:v${id}` };
      });
      it.priceFrom = it.variants.length > 0;
      if (it.variants.length) it.price = Math.min(...it.variants.map((v: any) => v.price));
    }
    if (typeof t.variantsAsTiles === 'boolean') it.variantsAsTiles = t.variantsAsTiles;
    if (typeof t.favorite === 'boolean') it.favorite = t.favorite;
    if ('imageUrl' in t) it.imageUrl = cistaObrazek(t.imageUrl);
    // Pořadí skupin u položky = pořadí v požadavku.
    if (Array.isArray(t.modifierGroupIds)) it.modifierGroups = (t.modifierGroupIds as unknown[]).map(Number).map(id => SKUPINY.find(g => g.id === id)).filter(Boolean).slice(0, 8) as any[];
    obnov(it);
    return ok({ item: it });
  }
  if (r === '/modifier-groups') {
    if (metoda === 'GET') return ok({ groups: SKUPINY.map(skupinaVystup) });
    if (metoda === 'POST') {
      if (!String(p.telo?.name ?? '').trim()) return chyba('Zadej název skupiny.');
      const g = { id: dalsiSkupina++, name: '', min: 0, max: 1, modifiers: [] as any[] };
      ulozSkupinu(g, p.telo); SKUPINY.push(g); vsechnyPolozky().forEach(obnov);
      return ok({ group: skupinaVystup(g) }, 201);
    }
  }
  const skup = r.match(/^\/modifier-groups\/(\d+)$/);
  if (skup) {
    const g = SKUPINY.find(x => x.id === Number(skup[1]));
    if (!g) return chyba('Skupina příplatků nenalezena.', 404);
    if (metoda === 'PUT') { ulozSkupinu(g, p.telo); vsechnyPolozky().forEach(obnov); return ok({ group: skupinaVystup(g) }); }
    if (metoda === 'DELETE') {
      SKUPINY.splice(SKUPINY.indexOf(g), 1);
      for (const i of vsechnyPolozky()) { i.modifierGroups = i.modifierGroups.filter((x: any) => x.id !== g.id); obnov(i); }
      return ok({ ok: true });
    }
  }
  if (r === '/schvaleni' && metoda === 'POST') {
    if (Date.now() < zamcenoDo) return chyba(`Moc chybných PINů. Zkus to znovu za ${Math.ceil((zamcenoDo - Date.now()) / 1000)} s.`, 429);
    if (String(p.telo?.pin ?? '') !== DEMO_PIN) {
      if (++spatnePiny >= 5) { spatnePiny = 0; zamcenoDo = Date.now() + 30000; return chyba('Moc chybných PINů. Zkus to znovu za 30 s.', 429); }
      return chyba('PIN nesedí. Zkus to znovu.', 403);
    }
    spatnePiny = 0;
    const token = `demo-schvaleni-${Math.random().toString(36).slice(2, 10)}`;
    TOKENY.add(token);
    return ok({ token, kdo: { id: 9, jmeno: 'Petra (vedoucí)' }, plati_do: new Date(Date.now() + 60000).toISOString() });
  }
  // F5: místnosti a plán stolů (editor plánu); stoly se nemažou, jen vypínají.
  if (r === '/floorplan') {
    const plan = () => ({ rooms: MISTNOSTI, tables: STOLY_VSE.map(t => ({ id: t.id, name: t.name, seats: t.seats, roomId: t.roomId, form: t.form, mapX: t.mapX, mapY: t.mapY, mapW: t.mapW, mapH: t.mapH, rot: t.rot, active: t.active, tileOrder: t.tileOrder })) });
    if (metoda === 'GET') return ok(plan());
    if (metoda === 'PUT') {
      const t = p.telo ?? {};
      const klice = new Map<string, number>();
      if (Array.isArray(t.rooms)) {
        if (t.rooms.some((x: any) => !String(x?.name ?? '').trim())) return chyba('Místnost potřebuje jméno.');
        let dalsi = Math.max(0, ...MISTNOSTI.map(m => m.id)) + 1;
        const nove: typeof MISTNOSTI = t.rooms.slice(0, 20).map((x: any, i: number) => {
          const stara = MISTNOSTI.find(m => m.id === Number(x?.id));
          const m = { id: stara ? stara.id : dalsi++, name: String(x.name).replace(/\s+/g, ' ').trim().slice(0, 40), position: i, plan: x?.plan ?? stara?.plan ?? null };
          if (x?.key != null) klice.set(String(x.key), m.id);
          return m;
        });
        for (const s of STOLY_VSE) if (!nove.some(m => m.id === s.roomId)) s.roomId = null;
        MISTNOSTI.splice(0, MISTNOSTI.length, ...nove);
      }
      if (Array.isArray(t.tables)) {
        let dalsi = Math.max(0, ...STOLY_VSE.map(s => s.id)) + 1;
        for (const x of t.tables.slice(0, 200)) {
          const seats = Math.max(1, Math.min(40, Math.round(Number(x?.seats)) || 2));
          const form = x?.form === 'round' || x?.form === 'square' || x?.form === 'rect' ? x.form : 'rect';
          const roomId = x?.roomKey != null && klice.has(String(x.roomKey)) ? klice.get(String(x.roomKey))! : (MISTNOSTI.some(m => m.id === Number(x?.roomId)) ? Number(x.roomId) : null);
          const num = (v: unknown, lo: number, hi: number) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(lo, Math.min(hi, Math.round(Number(v) * 10) / 10)));
          const stary = STOLY_VSE.find(s => s.id === Number(x?.id));
          if (!stary && !String(x?.name ?? '').trim()) return chyba('Stůl potřebuje jméno.');
          if (x?.id != null && !stary) return chyba('Stůl nenalezen.', 404);
          const novy = { name: String(x?.name ?? '').trim().slice(0, 40) || stary!.name, seats, roomId, form: form as DStul['form'], shape: form === 'round' ? 'circle' : 'rect',
            mapX: num(x?.x ?? x?.mapX, 2, 98), mapY: num(x?.y ?? x?.mapY, 2, 98), mapW: num(x?.w ?? x?.mapW, 4, 60), mapH: num(x?.h ?? x?.mapH, 4, 60), rot: ((Math.round(Number(x?.rot) || 0) % 360) + 360) % 360, active: x?.active !== false,
            ...(x?.tileOrder === undefined ? {} : { tileOrder: x.tileOrder == null || !Number.isFinite(Number(x.tileOrder)) ? null : Math.max(0, Math.min(9999, Math.round(Number(x.tileOrder)))) }) };
          if (stary) Object.assign(stary, novy); else STOLY_VSE.push({ tileOrder: null, id: dalsi++, ...novy });
        }
      }
      return ok({ ...plan(), saved: { rooms: Array.isArray(t.rooms) ? t.rooms.length : 0, tables: Array.isArray(t.tables) ? t.tables.length : 0 } });
    }
  }
  // F7: X report (průběžný stav směny) a Z report (uzávěrka směny).
  const sestavReport = () => {
    const d = den();
    const m = rozpisMetod(d.qr, d.methods);
    const vratene = UCTY.filter(u => u.status === 'void' && u.paidAt && u.number != null && (!zPo || String(u.paidAt) > zPo));
    // D9: `den()` vrácený účet do tržby nepočítá (bere jen zaplacené), takže se tu už neodečítá.
    // Dřív se odečetl podruhé a po vratce 138 Kč klesla Tržba o 276 Kč, Hotově jen o 138.
    const vratkaKc = naKoruny(vratene.reduce((a, u) => a + naHalere(u.total ?? 0), 0));
    return {
      day: d.day, from: zPo, to: new Date().toISOString(), bills: d.bills, total: d.total, average: d.bills ? naKoruny(Math.round(naHalere(d.total) / d.bills)) : 0,
      cash: d.cash, nonCash: d.qr, methods: m, tips: d.tips, tipsCash: Math.round(d.tips * 0.6 * 100) / 100, tipsNonCash: Math.round(d.tips * 0.4 * 100) / 100,
      discounts: d.discounts, rounding: d.rounding, refunds: { count: vratene.length, total: vratkaKc },
      voids: { items: { count: zPo ? 0 : 3, total: zPo ? 0 : 165 }, bills: zPo ? 0 : 1 }, moves: { in: d.cashIn, out: d.cashOut }, expectedCash: d.expectedCash, open: { count: d.openBills, total: d.openTotal },
    };
  };
  if (r === '/reports/x' && metoda === 'GET') return ok({ report: sestavReport(), shiftNumber: ZAVRENE.length + 1 });
  if (r === '/reports/z') {
    if (metoda === 'GET') return ok({ shifts: [...ZAVRENE].reverse().map(({ uid: _u, ...s }) => s) });
    if (metoda === 'POST') {
      const uid = p.telo?.uid ? String(p.telo.uid) : null;
      const uz = uid ? ZAVRENE.find(s => s.uid === uid) : null;
      if (uz) { const { uid: _u, ...shift } = uz; return ok({ shift, report: sestavReport(), closing: { date: den().day, summaryUrl: `/api/pos/summary?date=${den().day}`, prefill: { cashRevenue: '0', cardRevenue: '0', tips: '', tipsCard: '' } }, duplicate: true }); }
      const d = den();
      if (d.openBills > 0 && p.telo?.force !== true) return chyba('Na Terminálu jsou nezaplacené účty. Zavři je, nebo směnu uzavři i tak.', 409, { code: 'open_bills' });
      const report = sestavReport();
      const ted = new Date().toISOString();
      const shift = { id: ZAVRENE.length + 1, number: ZAVRENE.length + 1, day: d.day, closedAt: ted, closedBy: 1, note: p.telo?.note ? String(p.telo.note).slice(0, 200) : null, countedCash: p.telo?.countedCash != null ? Number(p.telo.countedCash) : null, uid };
      ZAVRENE.push(shift); zPo = ted;
      const { uid: _u, ...bezUid } = shift;
      k.hlas('terminal-z', { shift: shift.number });
      return ok({ shift: bezUid, report, closing: { date: d.day, summaryUrl: `/api/pos/summary?date=${d.day}`,
        prefill: { cashRevenue: String(Math.round(report.cash)), cardRevenue: String(Math.round(report.nonCash)), tips: report.tips > 0 ? String(Math.round(report.tips)) : '', tipsCard: report.tipsNonCash > 0 ? String(Math.round(report.tipsNonCash)) : '' } }, duplicate: false });
    }
  }
  if (r === '/day' && metoda === 'GET') return ok(den());
  if (r === '/cash-moves') {
    if (metoda === 'GET') { const d = den(); return ok({ day: d.day, moves: d.moves, cashIn: d.cashIn, cashOut: d.cashOut }); }
    if (metoda === 'POST') {
      const kind = p.telo?.kind === 'out' ? 'out' : p.telo?.kind === 'in' ? 'in' : null;
      const amount = Number(p.telo?.amount);
      if (!kind) return chyba('Vyber vklad nebo výběr.');
      if (!(amount > 0)) return chyba('Částka není platná.');
      MOVES.push({ id: dalsiPohyb++, kind, amount, note: p.telo?.note ? String(p.telo.note) : null, at: new Date().toISOString() });
      k.hlas('terminal-pohyb', { kind, amount });
      return ok({ duplicate: false, moves: MOVES, expectedCash: den().expectedCash }, 201);
    }
  }
  if (r === '/settings') {
    if (metoda === 'GET') return ok({ settings: SETTINGS });
    if (metoda === 'PUT') {
      const t = p.telo ?? {};
      if ('posMode' in t) {
        if (!['terminal', 'partner', 'none', 'auto'].includes(t.posMode)) return chyba('Neznámý zdroj tržeb.');
        SETTINGS.posMode = t.posMode; SETTINGS.zdroj = t.posMode === 'auto' ? 'terminal' : t.posMode;
        k.hlas('terminal-zdroj', { zdroj: SETTINGS.zdroj });
      }
      if ('payIban' in t) {
        const raw = String(t.payIban ?? '').trim();
        const iban = raw ? ibanZVstupu(raw) : null;
        if (raw && !iban) return chyba('Číslo účtu nebo IBAN není platné.');
        SETTINGS.payIban = iban;
      }
      if ('payAccountName' in t) SETTINGS.payAccountName = String(t.payAccountName ?? '').trim().slice(0, 35) || null;
      if ('vatPayer' in t) SETTINGS.vatPayer = t.vatPayer === true;
      if ('receiptFooter' in t) SETTINGS.receiptFooter = String(t.receiptFooter ?? '').trim().slice(0, 300) || null;
      if ('cashRounding' in t) {
        if (!['nearest', 'up', 'down', 'none'].includes(t.cashRounding)) return chyba('Neznámé zaokrouhlování.');
        SETTINGS.cashRounding = t.cashRounding;
      }
      if ('receiptWidth' in t) {
        if (!(SIRKY_TISKU as readonly string[]).includes(String(t.receiptWidth))) return chyba('Neznámá šířka papíru.');
        SETTINGS.receiptWidth = sirkaTisku(t.receiptWidth);
      }
      if ('bonPrint' in t) SETTINGS.bonPrint = t.bonPrint === true;
      if ('terminalBoardId' in t) SETTINGS.terminalBoardId = t.terminalBoardId == null || t.terminalBoardId === '' ? null : Number(t.terminalBoardId);
      if ('payMethods' in t) {
        if (!Array.isArray(t.payMethods)) return chyba('Způsoby platby musí být seznam.');
        SETTINGS.payMethods = normalizujMetody(t.payMethods);
      }
      if ('eetEnabled' in t) SETTINGS.eetEnabled = t.eetEnabled === true;
      if ('eetProvozovna' in t) SETTINGS.eetProvozovna = String(t.eetProvozovna ?? '').trim().slice(0, 20) || null;
      if ('eetPokladna' in t) SETTINGS.eetPokladna = String(t.eetPokladna ?? '').trim().slice(0, 20) || null;
      return ok({ settings: SETTINGS });
    }
  }
  if (r === '/batch' && metoda === 'POST') {
    // Dávka z fronty tabletu: každá operace se provede stejnou obsluhou jako samostatný požadavek (stejné chyby, stejný stav).
    const ops: any[] = Array.isArray(p.telo?.ops) ? p.telo.ops : [];
    if (!ops.length) return chyba('Žádné operace k zapsání.');
    const jedna = (o: any): { metoda: string; cesta: string; telo: any } | null => {
      const b = o.billUid ?? o.billId;
      const polozka = o.itemUid ?? o.itemId;
      switch (o.type) {
        case 'bill.open': return { metoda: 'POST', cesta: '/api/terminal/bills', telo: o };
        case 'item.add': return { metoda: 'POST', cesta: `/api/terminal/bills/${b}/items`, telo: o };
        case 'item.update': return { metoda: 'PATCH', cesta: `/api/terminal/bills/${b}/items/${polozka}`, telo: o };
        case 'item.divide': return { metoda: 'POST', cesta: `/api/terminal/bills/${b}/items/${polozka}/divide`, telo: o };
        case 'bill.send': return { metoda: 'POST', cesta: `/api/terminal/bills/${b}/send`, telo: o };
        case 'bill.update': return { metoda: 'PATCH', cesta: `/api/terminal/bills/${b}`, telo: o };
        case 'bill.move': return { metoda: 'POST', cesta: `/api/terminal/bills/${b}/move`, telo: o };
        case 'bill.split': return { metoda: 'POST', cesta: `/api/terminal/bills/${b}/split`, telo: o };
        case 'bill.pay': return { metoda: 'POST', cesta: `/api/terminal/bills/${b}/pay`, telo: o };
        case 'cash.move': return { metoda: 'POST', cesta: '/api/terminal/cash-moves', telo: o };
        default: return null;
      }
    };
    const results = ops.map((o, index) => {
      const z = jedna(o ?? {});
      const out: any = { index, type: String(o?.type ?? ''), uid: o?.uid ?? o?.billUid ?? null, ok: false };
      if (!z) { out.error = 'Neznámá operace.'; out.status = 400; return out; }
      const odp = terminal({ ...p, metoda: z.metoda, cesta: z.cesta, q: new URLSearchParams(), url: new URL(z.cesta, p.url), telo: z.telo }, k);
      const status = odp?.status ?? 200;
      const telo = (odp?.telo ?? {}) as any;
      out.ok = status < 400;
      if (!out.ok) { out.error = telo.error ?? 'Operaci se nepodařilo zapsat.'; out.status = status; if (telo.code) out.code = telo.code; if (telo.akce) out.akce = telo.akce; return out; }
      if (telo.bill) out.billId = telo.bill.id;
      if (telo.from) { out.billId = telo.from.id; out.toBillId = telo.to?.id; }
      if (o.type === 'bill.pay') { out.number = telo.bill?.number ?? null; out.receiptUrl = telo.receiptUrl; out.change = telo.change; out.duplicate = !!telo.alreadyPaid; }
      else if (telo.duplicate != null) out.duplicate = !!telo.duplicate;
      else if (telo.existed != null) out.duplicate = !!telo.existed;
      return out;
    });
    return ok({ results, applied: results.filter(x => x.ok).length, failed: results.filter(x => !x.ok).length, remaining: 0 });
  }
  if (r === '/bills') {
    if (metoda === 'GET') {
      if (p.q.get('status') === 'paid') {
        // Jako ostrý server: zaplacené i vrácené účty dne (vrácený má status 'void' a čas platby).
        const q = String(p.q.get('q') ?? '').trim().toLowerCase();
        const cislo = /^\d+([.,]\d{1,2})?$/.test(q) ? Number(q.replace(',', '.')) : null;
        const jenVracene = p.q.get('refunded') === '1';
        const bills = UCTY.filter(u => (u.status === 'paid' || u.status === 'void') && u.paidAt)
          .filter(u => !jenVracene || u.status === 'void')
          .filter(u => !q || (cislo != null && (u.number === cislo || u.total === cislo)) || obsahujeNekde(q, u.name, stul(u)) || u.items.some(i => i.status === 'active' && obsahuje(i.name, q)))
          .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)))
          .map(u => ({ ...tvar(u), items: undefined, itemCount: u.items.filter(i => i.status === 'active').length }));
        return ok({ day: den().day, bills, count: bills.length, total: naKoruny(bills.filter(b => b.status === 'paid').reduce((a, b) => a + naHalere(b.total ?? 0), 0)) });
      }
      return ok({ bills: UCTY.filter(u => u.status === 'open').map(stavUctu) });
    }
    if (metoda === 'POST') {
      const ex = UCTY.find(u => u.uid === p.telo?.uid);
      if (ex) return ok({ bill: tvar(ex), existed: true });
      const tableId = p.telo?.tableId != null ? Number(p.telo.tableId) : null;
      if (tableId != null && !STOLY_VSE.some(t => t.id === tableId && t.active)) return chyba('Stůl nenalezen.', 404);
      const u: DUcet = { id: dalsiBill++, uid: p.telo?.uid ?? `10000000-0000-4000-8000-${String(dalsiBill).padStart(12, '0')}`, tableId, name: p.telo?.name ? String(p.telo.name).slice(0, 60) : null,
        guests: p.telo?.guests != null && Number.isInteger(Number(p.telo.guests)) ? Number(p.telo.guests) : null, waiterId: p.telo?.waiterId != null && OBSLUHA[Number(p.telo.waiterId)] ? Number(p.telo.waiterId) : null,
        status: 'open', number: null, openedAt: new Date().toISOString(), paidAt: null, note: null, customerId: null, splitFrom: null, discountPct: null, discountAmount: null,
        method: null, cashAmount: null, qrAmount: null, tendered: null, tip: 0, rounding: 0, total: null, token: null, items: [] };
      UCTY.push(u);
      return ok({ bill: tvar(u), existed: false }, 201);
    }
  }
  // F1: rozdělení položky na N dílů (stejná matematika jako server: množství 1/N, haléře, zbytek na prvním dílu).
  const dil = r.match(/^\/bills\/([^/]+)\/items\/([^/]+)\/divide$/);
  if (dil && metoda === 'POST') {
    const u = najdi(dil[1]);
    if (!u) return chyba('Účet nenalezen.', 404);
    if (u.status !== 'open') return chyba('Účet už není otevřený.', 409);
    const it = u.items.find(x => String(x.id) === dil[2] || x.uid === dil[2]);
    if (!it) return chyba('Položka nenalezena.', 404);
    if (it.status !== 'active') return chyba('Položka je stornovaná.', 409);
    const op = p.telo?.uid;
    if (op && DELENI.has(String(op))) return ok({ bill: tvar(u), duplicate: true });
    const n = Number(p.telo?.parts);
    if (!Number.isInteger(n) || n < 2) return chyba('Zadej, na kolik dílů položku rozdělit (2 a víc).');
    const roz = rozdelRadekNaDily(it.qty, hrubaHalere({ unitPrice: it.unitPrice, qty: it.qty, modifiers: it.modifiers, lineAmount: it.lineAmount }), n, it.discountPct);
    if (!roz.ok) return chyba(roz.error);
    const pos = u.items.indexOf(it);
    const dily = roz.dily.map((d, i) => i === 0 ? it : { ...it, id: dalsiItem++, uid: `50000000-0000-4000-8000-${String(dalsiItem).padStart(12, '0')}` });
    roz.dily.forEach((d, i) => Object.assign(dily[i], { qty: d.qty, lineAmount: naKoruny(d.castkaH), partNo: i + 1, partCount: n }));
    u.items.splice(pos, 1, ...dily);
    if (op) DELENI.add(String(op));
    return ok({ bill: tvar(u), duplicate: false });
  }
  const m = r.match(/^\/bills\/([^/]+)(?:\/([a-z]+))?(?:\/([^/]+))?$/);
  if (m) {
    const u = najdi(m[1]);
    if (!u) return chyba('Účet nenalezen.', 404);
    const akce = m[2], dalsi = m[3];
    if (!akce && metoda === 'GET') return ok({ bill: tvar(u), receiptUrl: u.token && u.status !== 'open' ? `/u/${u.token}` : null });
    // Účtenka e-mailem: ukázka nic neposílá (příznak `demo`), ale ověří adresu a hlídá limit tří odeslání na účtenku jako server.
    if (akce === 'email' && metoda === 'POST') {
      const komu = emailHosta(p.telo?.email);
      if (!komu) return chyba('Zadej platnou e-mailovou adresu.');
      if (u.status === 'open' || !u.token) return chyba('Účtenku jde poslat až po zaplacení účtu.', 409);
      const n = (ODESLANE_MAILY.get(u.id) ?? 0) + 1;
      if (n > LIMIT_NA_UCET.max) return chyba('Tahle účtenka se dnes už poslala třikrát. Ukaž hostovi QR kód účtenky.', 429, { code: 'limit' });
      ODESLANE_MAILY.set(u.id, n);
      k.hlas('terminal-uctenka-email', { ucet: u.id });
      return ok({ sent: true, to: maskujEmail(komu), demo: true });
    }
    if (!akce && metoda === 'PATCH') {
      if (u.status !== 'open') return chyba('Účet už není otevřený.', 409);
      const t = p.telo ?? {};
      if (zadaSchvaleni(t, 'sleva', t.discountPct, t.discountAmount != null ? Number(t.discountAmount) >= souhrn(u).mezisoucet : false)) return schvaleniChyba('sleva');
      if (t.void === true) { u.items.forEach(i => { i.status = 'void'; i.voidReason = String(t.reason ?? ''); }); u.status = 'void'; }
      if (t.name !== undefined) u.name = t.name ? String(t.name).slice(0, 60) : null;
      if (t.tableId !== undefined) { u.tableId = t.tableId == null ? null : Number(t.tableId); u.extra = []; }
      if (t.guests !== undefined) {
        const g = t.guests == null || t.guests === '' ? null : Number(t.guests);
        if (g != null && (!Number.isInteger(g) || g < 0 || g > 99)) return chyba('Počet hostů musí být 0 až 99.');
        u.guests = g;
      }
      if (t.waiterId !== undefined) {
        const w = t.waiterId == null || t.waiterId === '' ? null : Number(t.waiterId);
        if (w != null && !OBSLUHA[w]) return chyba('Obsluha nenalezena.', 404);
        u.waiterId = w;
      }
      if (t.tableIds !== undefined) {
        if (!Array.isArray(t.tableIds)) return chyba('Stoly musí být seznam.');
        const ids = Array.from(new Set((t.tableIds as unknown[]).map(Number).filter(n => Number.isInteger(n) && n > 0))).slice(0, 12);
        if (ids.some(id => !STOLY_VSE.some(x => x.id === id && x.active))) return chyba('Stůl nenalezen.', 404);
        if (UCTY.some(o => o.id !== u.id && o.status === 'open' && ids.some(id => o.tableId === id || (o.extra ?? []).includes(id)))) return chyba('Některý ze stolů už má jiný otevřený účet.', 409);
        u.tableId = ids[0] ?? null; u.extra = ids.slice(1);
      }
      if (t.note !== undefined) u.note = t.note ? String(t.note) : null;
      if (t.customerId !== undefined) u.customerId = t.customerId == null ? null : Number(t.customerId);
      if (t.discountPct !== undefined) u.discountPct = t.discountPct == null ? null : Number(t.discountPct);
      if (t.discountAmount !== undefined) u.discountAmount = t.discountAmount == null ? null : Number(t.discountAmount);
      return ok({ bill: tvar(u) });
    }
    if (akce === 'items' && !dalsi && metoda === 'POST') {
      if (u.status !== 'open') return chyba('Účet už není otevřený.', 409);
      const e = pridej(u, p.telo);
      if (e) return e;
      k.hlas('terminal-polozka', { bill: u.id });
      return ok({ bill: tvar(u), duplicate: false }, 201);
    }
    if (akce === 'items' && dalsi) {
      const it = u.items.find(x => String(x.id) === dalsi || x.uid === dalsi);
      if (!it) return chyba('Položka nenalezena.', 404);
      if (u.status !== 'open') return chyba('Účet už není otevřený.', 409);
      if (metoda === 'DELETE' || p.telo?.void === true) {
        // Jako server: odebrání nezaplacené položky stačí prodávat, důvod je volitelný.
        const reason = String(p.q.get('reason') ?? p.telo?.reason ?? '').trim() || 'Odebráno obsluhou';
        it.status = 'void'; it.voidReason = reason;
      } else if (metoda === 'PATCH' && p.telo?.void === false) {
        // „Vrátit zpět“ po odebrání (jako server): položka je zase na účtu.
        it.status = 'active'; it.voidReason = null;
      } else if (metoda === 'PATCH') {
        if (zadaSchvaleni(p.telo ?? {}, 'sleva', p.telo?.discountPct)) return schvaleniChyba('sleva');
        if (p.telo?.qty !== undefined) {
          const q = Number(p.telo.qty);
          if (!Number.isInteger(q) || q < 1 || q > 99) return chyba('Množství musí být celé číslo od 1 do 99.');
          // Snížení = odebrání: stačí prodávat, důvod volitelný; rozdíl zůstane jako stornovaný řádek.
          if (q < it.qty) {
            const duvod = String(p.telo?.reason ?? '').trim() || 'Odebráno obsluhou';
            u.items.push({ ...it, id: dalsiItem++, uid: `40000000-0000-4000-8000-${String(dalsiItem).padStart(12, '0')}`, qty: it.qty - q, status: 'void', voidReason: duvod });
          }
          it.qty = q;
        }
        if (p.telo?.note !== undefined) it.note = p.telo.note ? String(p.telo.note) : null;
        if (p.telo?.course !== undefined) {
          const c = overChod(p.telo.course);
          if (!c.ok) return chyba(c.error);
          if (it.sentAt) return chyba('Položka už byla odeslána na stanici, chod nejde změnit.', 409);
          it.course = c.chod;
        }
        if (p.telo?.discountPct !== undefined) it.discountPct = p.telo.discountPct == null ? null : Number(p.telo.discountPct);
      }
      return ok({ bill: tvar(u) });
    }
    if ((akce === 'move' || akce === 'split') && metoda === 'POST') {
      if (u.status !== 'open') return chyba('Účet už není otevřený.', 409);
      const vstup: any[] = Array.isArray(p.telo?.items) ? p.telo.items : Array.isArray(p.telo?.lines) ? p.telo.lines.map((x: any) => ({ id: x?.itemId, uid: x?.itemUid ?? x?.uid, qty: x?.qty })) : Array.isArray(p.telo?.itemUids) ? p.telo.itemUids.map((uid: string) => ({ uid })) : [];
      const vyber = vstup.map((x: any) => ({ id: Number(x.id ?? u.items.find(i => i.uid === x.uid)?.id), qty: x.qty == null ? null : Number(x.qty) }));
      const pr = presunPolozky(u.items.filter(i => i.status === 'active'), vyber);
      if (!pr.ok) return chyba(pr.error ?? 'Přesun se nepovedl.');
      let cil = p.telo?.toBillId != null ? UCTY.find(x => x.id === Number(p.telo.toBillId)) : undefined;
      if (!cil && akce === 'move' && p.telo?.toTableId != null) cil = UCTY.find(x => x.status === 'open' && x.tableId === Number(p.telo.toTableId) && x.id !== u.id);
      if (!cil) {
        cil = { id: dalsiBill++, uid: p.telo?.newBillUid ?? `10000000-0000-4000-8000-${String(dalsiBill).padStart(12, '0')}`, tableId: p.telo?.toTableId != null ? Number(p.telo.toTableId) : u.tableId, name: p.telo?.name ?? null,
          status: 'open', number: null, openedAt: new Date().toISOString(), paidAt: null, note: null, customerId: null, splitFrom: akce === 'split' ? u.id : null, discountPct: null, discountAmount: null,
          method: null, cashAmount: null, qrAmount: null, tendered: null, tip: 0, rounding: 0, total: null, token: null, items: [] };
        UCTY.push(cil);
      }
      if (cil.id === u.id) return chyba('Cílový účet je stejný jako zdrojový.');
      for (const mv of pr.presunuto) {
        const orig = u.items.find(i => i.id === mv.zdrojId)!;
        if (Math.abs(orig.qty - mv.qty) < 1e-9) { u.items = u.items.filter(i => i !== orig); cil.items.push(orig); }
        else { orig.qty = Math.round((orig.qty - mv.qty) * 1000) / 1000; cil.items.push({ ...orig, id: dalsiItem++, uid: `30000000-0000-4000-8000-${String(dalsiItem).padStart(12, '0')}`, qty: mv.qty }); }
      }
      if (akce === 'move' && !u.items.some(i => i.status === 'active')) u.status = 'void';
      return ok({ from: tvar(u), to: tvar(cil), duplicate: false });
    }
    if (akce === 'send' && metoda === 'POST') {
      if (u.status !== 'open') return chyba('Účet už není otevřený.', 409);
      const ch = chodyKOdeslani(p.telo?.course);
      if (!ch.ok) return chyba(ch.error);
      const { bons, sent } = odesliPolozky(u, ch.chody as string[]);
      if (bons.length) k.hlas('terminal-bon', { bill: u.id });
      return ok({ bill: tvar(u), bons: bons.map(tvarBonu), sent });
    }
    // F7: znovu otevřít zaplacený účet = vrácení + nový otevřený účet s kopií položek; sloučení dvou otevřených účtů.
    if (akce === 'reopen' && metoda === 'POST') {
      if (u.status === 'open') return chyba('Účet je pořád otevřený.', 409);
      if (zadaSchvaleni(p.telo ?? {}, 'vraceni', 100)) return schvaleniChyba('vraceni');
      const uidNoveho = p.telo?.uid ? `10000000-0000-4000-8000-${String(p.telo.uid).replace(/\W/g, '').slice(0, 12).padStart(12, '0')}` : null;
      const uz = uidNoveho ? UCTY.find(x => x.uid === uidNoveho) : null;
      if (uz) return ok({ refunded: tvar(u), bill: tvar(uz), duplicate: true });
      if (u.status === 'paid') u.status = 'void';
      const kopie: DUcet = { ...u, id: dalsiBill++, uid: uidNoveho ?? `10000000-0000-4000-8000-${String(dalsiBill).padStart(12, '0')}`, status: 'open', number: null, paidAt: null, openedAt: new Date().toISOString(),
        method: null, cashAmount: null, qrAmount: null, tendered: null, tip: 0, rounding: 0, total: null, token: null, payments: null,
        items: u.items.filter(i => i.status === 'active').map(i => ({ ...i, id: dalsiItem++, uid: `60000000-0000-4000-8000-${String(dalsiItem).padStart(12, '0')}` })) };
      UCTY.push(kopie);
      return ok({ refunded: tvar(u), bill: tvar(kopie), duplicate: false });
    }
    if (akce === 'merge' && metoda === 'POST') {
      if (u.status !== 'open') return chyba('Účet už není otevřený.', 409);
      const z = UCTY.find(x => String(x.id) === String(p.telo?.fromBillId) || x.uid === p.telo?.fromBillUid);
      if (!z) return chyba('Vyber účet, který se má sloučit.');
      if (z.id === u.id) return chyba('Účty ke sloučení musí být dva různé.');
      if (z.status !== 'open') return chyba('Účet už není otevřený.', 409);
      u.items.push(...z.items.filter(i => i.status === 'active')); z.items = z.items.filter(i => i.status !== 'active'); z.status = 'void';
      return ok({ from: tvar(z), to: tvar(u), duplicate: false });
    }
    if (akce === 'pay' && metoda === 'POST') {
      if (u.status !== 'open' && u.status !== 'paid') return chyba('Účet už není otevřený.', 409);
      // N18: neodeslané položky jdou s platbou samy na stanice (bon vznikne), stejně jako na serveru.
      if (u.status === 'open') {
        const vse = chodyKOdeslani('all');
        if (vse.ok && odesliPolozky(u, vse.chody as string[]).bons.length) k.hlas('terminal-bon', { bill: u.id });
      }
      const z = zaplat(u, p.telo);
      if ('status' in z && 'telo' in z) return z as any;
      k.hlas('terminal-zaplaceno', { bill: u.id });
      // EET 2.0: v ukázce se nic neodesílá; ukáže se, jak vypadá potvrzená (zkušební) tržba.
      return ok({ ...z, eet: demoEet() });
    }
    if (akce === 'refund' && metoda === 'POST') {
      if (u.status !== 'paid') return chyba('Vrátit jde jen zaplacený účet.', 409);
      if (!String(p.telo?.reason ?? '').trim()) return chyba('Napiš důvod vrácení.');
      u.status = 'void';
      return ok({ bill: tvar(u), eet: demoEet() });
    }
    if (akce === 'qr' && metoda === 'GET') {
      const s = souhrn(u);
      const uh = spocitejUhradu({ total: s.total, method: p.q.get('qr') ? 'mixed' : 'qr', qr: p.q.get('qr') ? Number(p.q.get('qr')) : null, tip: Number(p.q.get('tip')) || 0 });
      if (!uh.ok || !(uh.qrCelkem > 0)) return chyba(uh.error ?? 'Účet nemá co platit.');
      let castka = uh.qrCelkem;
      if (p.q.get('amount')) {
        const d = spropitneZPrijate(uh.qr, Number(p.q.get('amount')));
        if (!d.ok) return chyba(d.error);
        castka = p.q.get('qr') ? Number(p.q.get('amount')) : naKoruny(naHalere(uh.qr) + naHalere(d.tip));
      }
      const spayd = sestavSpayd({ iban: DEMO_IBAN, castka, vs: u.id, zprava: `UCET ${u.id}`, prijemce: SETTINGS.payAccountName });
      return ok({ spayd, amount: castka, vs: String(u.id), message: `UCET ${u.id}`, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29"><rect width="29" height="29" fill="#fff"/><path d="M2 2h7v7H2zM20 2h7v7h-7zM2 20h7v7H2zM12 12h5v5h-5z" fill="#000"/></svg>' });
    }
  }
  return undefined;
};

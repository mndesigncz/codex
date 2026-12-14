// Terminál na tabletu — čistá část (bez Reactu, fetch a úložiště; testuje ji `npm test`).
//
// Tablet drží otevřené účty u sebe a každou změnu nejdřív provede lokálně (aby klepnutí na dlaždici
// odpovědělo hned) a zároveň ji zařadí do fronty operací s `uid`. Fronta jde na server dávkou
// (POST /api/terminal/batch, docs/TERMINAL.md); server každou operaci provede nejvýš jednou.
// Tenhle soubor umí:
//  - provést operaci nad lokálními účty (`aplikuj`) tak, jak ji provede server (součty ze lib/terminalUcet),
//  - složit z dlaždice položku účtu a ohlídat povinné velikosti a příplatky,
//  - odvodit stav stolů z účtů, hledání v katalogu a řazení,
//  - zpracovat výsledky dávky (co je hotovo, co server odmítl, co zkusit znovu),
//  - spočítat rychlé bankovky, klávesnici částky a QR Platbu bez serveru (SPAYD z uložených údajů).
//
// Ceny z katalogu jsou jen náhled: server při zápisu bere cenu z menu a při srovnání se serverem
// (store) lokální odhad nahradí tím, co je skutečně na účtu.
//
// Relativní importy s příponou: `npm test` pouští .ts přímo v Node.

import { souhrnUctu, radekCelkem, naHalere, naKoruny, klicRadku, vratit, type SouhrnUctu } from './terminalUcet.ts';
import { sestavSpayd } from './spayd.ts';
import { obsahuje } from './hledani.ts';

// ---------------------------------------------------------------------------
// Tvary dat (odpovědi API, docs/TERMINAL.md → API)
// ---------------------------------------------------------------------------

export interface TPriplatek { id: number; name: string; price: number }

export interface TPolozka {
  id: number | null;
  uid: string;
  menuItemId: number | null;
  variantId: number | null;
  productId: string | null;
  name: string;
  unitPrice: number;
  qty: number;
  modifiers: TPriplatek[];
  note: string | null;
  vatRate: number | null;
  discountPct: number | null;
  status: 'active' | 'void';
  voidReason: string | null;
  source: string;
  addedAt: string;
  sentAt: string | null;
  lineTotal: number;
}

export type StavUctu = 'open' | 'paid' | 'void';

export interface TUcet {
  id: number | null;
  uid: string;
  /** Verze účtu ze serveru; platba ji posílá zpět a server ohlídá, že se účet mezitím nezměnil. */
  version?: number;
  tableId: number | null;
  tableName: string | null;
  name: string | null;
  status: StavUctu;
  number: number | null;
  openedAt: string;
  openedByName?: string | null;
  paidAt: string | null;
  note: string | null;
  customerId: number | null;
  splitFrom: number | null;
  discountPct: number | null;
  discountAmount: number | null;
  method: string | null;
  cashAmount: number | null;
  qrAmount: number | null;
  tendered: number | null;
  tip: number;
  rounding: number;
  change: number | null;
  receiptToken: string | null;
  total: number | null;
  items: TPolozka[];
  summary: SouhrnUctu;
  cashDue: number;
  cashRounding: number;
  /** Účet vznikl nebo se změnil na tabletu a server o něm ještě nepotvrdil (jen klient). */
  cekaNaOdeslani?: boolean;
}

export interface TStul {
  id: number; name: string; seats: number;
  mapX: number | null; mapY: number | null; mapW: number | null; mapH: number | null;
  shape: string | null; rot: number | null;
  bills: number; total: number; since: string | null;
}

export interface TPrehledUctu {
  id: number | null; uid: string; tableId: number | null; tableName: string | null; name: string | null;
  openedAt: string; openedByName: string | null; total: number; items: number; guestItems: number; customerId: number | null;
}

export interface TPrava {
  sell: boolean; storno: boolean; discount: boolean; move: boolean; cash: boolean; settings: boolean;
  prices: boolean; soldOut: boolean; editMenu: boolean;
}

export interface TNastaveni {
  teamName: string; currency: string; vatPayer: boolean; cashRounding: string; qrReady: boolean; receiptFooter: string | null;
}

/** Fronta EET 2.0 ve stavu tabletu (`GET /state` → `eet`); `null` = EET vypnuté (docs/TERMINAL.md, API). */
export interface TEet {
  pending: number; oldestHours: number | null; alarm: 'ok' | 'upozorneni' | 'poplach'; hoursLeft: number | null;
  lastError: string | null; failing: number; certificate: 'ok' | 'missing' | 'expired' | 'soon'; environment: 'playground' | 'production';
  /** EET je volitelné: evidence běží, jen když je zapnutá a dokončená (certifikát, ID provozovny, ID pokladny). */
  aktivni?: boolean; nastaveni?: { certifikat: boolean; provozovna: boolean; pokladna: boolean };
}

export interface TStav {
  /** Podnik, kterému stav patří (tablet podle něj odděluje frontu a mezipaměť). */
  teamId?: number;
  tables: TStul[]; bills: TPrehledUctu[]; enabled: boolean; zdroj: string; settings: TNastaveni; can: TPrava; eet: TEet | null;
}

/** Malá nerušivá značka v hlavičce Terminálu: jen když fronta EET dává poplach nebo něco čeká déle než hodinu. */
export function eetZnacka(eet: TEet | null | undefined): { tone: 'wait' | 'bad'; pending: number } | null {
  if (!eet || eet.aktivni !== true) return null; // vypnuté nebo nedokončené EET: tablet nic neukazuje
  const stara = eet.pending > 0 && (eet.oldestHours ?? 0) > 1;
  if (eet.alarm === 'poplach') return { tone: 'bad', pending: eet.pending };
  if (eet.alarm === 'upozorneni' || stara) return { tone: 'wait', pending: eet.pending };
  return null;
}

export interface TVarianta { id: number; name: string; price: number; productId?: string | null }
export interface TSkupina { id: number; name: string; min: number; max: number; modifiers: TPriplatek[] }
export interface TPolozkaMenu {
  id: number; name: string; price: number; priceFrom: boolean; description: string | null; soldOut: boolean;
  onTerminal: boolean; onMenu: boolean; color: string | null; vatRate: number | null; productId: string | null;
  variants: TVarianta[]; modifierGroups: TSkupina[];
}
export interface TSekce { id: number; title: string; position: number; items: TPolozkaMenu[] }
export interface TKatalog {
  boardId: number | null; boardName: string | null; currency: string; sections: TSekce[];
  /** Smí jednající založit volnou položku rovnou do menu (perm menu.upravit). */
  canAddToMenu?: boolean;
}

/** Volná položka: řádek bez dlaždice (název a cena zadá obsluha). Server ji prodá pod `x:volna`. */
export interface VolnaPolozka { name: string; price: number; sectionId?: number | null }
export const PRODUCT_VOLNA = 'x:volna';

export const PRAZDNY_SOUHRN: SouhrnUctu = { mezisoucet: 0, sleva: 0, total: 0, radku: 0, dph: null, bezDph: null };

export const VYCHOZI_PRAVA: TPrava = {
  sell: false, storno: false, discount: false, move: false, cash: false, settings: false, prices: false, soldOut: false, editMenu: false,
};

// ---------------------------------------------------------------------------
// Identifikátory
// ---------------------------------------------------------------------------

/** UUID v4 (server chce skutečné UUID; `crypto.randomUUID` jen v zabezpečeném kontextu, jinak getRandomValues). */
export function novyUuid(): string {
  const c: any = typeof crypto !== 'undefined' ? crypto : null;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Číslo účtu, které se ukáže u účtu bez čísla ze serveru: poslední čtyři znaky uid, ať jde účet na tabletu rozlišit. */
export function kratkeUid(uid: string): string { return uid.replace(/-/g, '').slice(-4).toUpperCase(); }

// ---------------------------------------------------------------------------
// Počty účtu
// ---------------------------------------------------------------------------

export function aktivniPolozky(b: Pick<TUcet, 'items'>): TPolozka[] { return b.items.filter(i => i.status === 'active'); }

/** Přepočítá řádky a souhrn účtu (tak, jak je počítá server). */
export function prepocti(b: TUcet, platceDph = false): TUcet {
  const items = b.items.map(i => ({ ...i, lineTotal: radekCelkem({ unitPrice: i.unitPrice, qty: i.qty, modifiers: i.modifiers, discountPct: i.discountPct, status: i.status }) }));
  const summary = souhrnUctu({
    radky: items.map(i => ({ unitPrice: i.unitPrice, qty: i.qty, modifiers: i.modifiers, discountPct: i.discountPct, status: i.status, vatRate: i.vatRate })),
    sleva: { pct: b.discountPct, castka: b.discountAmount },
    platceDph,
  });
  return { ...b, items, summary };
}

export function novyPrazdnyUcet(uid: string, v: { tableId?: number | null; tableName?: string | null; name?: string | null; ts?: string } = {}): TUcet {
  return {
    id: null, uid, tableId: v.tableId ?? null, tableName: v.tableName ?? null, name: v.name ?? null, status: 'open', number: null,
    openedAt: v.ts ?? new Date().toISOString(), paidAt: null, note: null, customerId: null, splitFrom: null, discountPct: null,
    discountAmount: null, method: null, cashAmount: null, qrAmount: null, tendered: null, tip: 0, rounding: 0, change: null,
    receiptToken: null, total: null, items: [], summary: PRAZDNY_SOUHRN, cashDue: 0, cashRounding: 0,
  };
}

/** Počet kusů (součet množství aktivních řádků) — číslo na účtu a na stole. */
export function pocetKusu(b: Pick<TUcet, 'items'>): number {
  return Math.round(aktivniPolozky(b).reduce((s, i) => s + i.qty, 0) * 1000) / 1000;
}

/** Název účtu pro seznam a hlavičku: jméno, jinak stůl, jinak „Rychlý účet". */
export function nazevUctu(b: Pick<TUcet, 'name' | 'tableName'>, vychozi: string): string {
  return (b.name && b.name.trim()) || b.tableName || vychozi;
}

// ---------------------------------------------------------------------------
// Katalog
// ---------------------------------------------------------------------------

export function vsechnyPolozky(k: TKatalog | null | undefined): TPolozkaMenu[] { return (k?.sections ?? []).flatMap(s => s.items); }

export function najdiPolozku(k: TKatalog | null | undefined, id: number | null | undefined): TPolozkaMenu | null {
  if (id == null) return null;
  return vsechnyPolozky(k).find(i => i.id === Number(id)) ?? null;
}

/** Povinné okno před přidáním: velikost, nebo skupina příplatků s minimem. */
export function potrebujeVyber(p: TPolozkaMenu): boolean {
  return p.variants.length > 0 || p.modifierGroups.some(g => g.min > 0);
}

/** Výběr jde na účet? Vrací českou větu o tom, co chybí, nebo null. */
export function chybiVeVyberu(p: TPolozkaMenu, variantId: number | null, modifierIds: number[]): string | null {
  if (p.variants.length && !p.variants.some(v => v.id === variantId)) return 'Vyber velikost.';
  for (const g of p.modifierGroups) {
    const n = g.modifiers.filter(m => modifierIds.includes(m.id)).length;
    if (n < g.min) return 'Vyber povinný příplatek.';
    if (g.max > 0 && n > g.max) return 'Příplatků je moc.';
  }
  return null;
}

export function cenaVyberu(p: TPolozkaMenu, variantId: number | null, modifierIds: number[]): number {
  const v = p.variants.find(x => x.id === variantId);
  const zaklad = v ? v.price : p.price;
  const priplatky = p.modifierGroups.flatMap(g => g.modifiers).filter(m => modifierIds.includes(m.id)).reduce((s, m) => s + naHalere(m.price), 0);
  return naKoruny(naHalere(zaklad) + priplatky);
}

/** Z dlaždice a výběru složí řádek účtu (lokální odhad; cenu potvrdí server). */
export function slozPolozku(p: TPolozkaMenu, v: { uid: string; variantId?: number | null; modifierIds?: number[]; qty?: number; note?: string | null; ts?: string }): TPolozka | null {
  const variantId = v.variantId ?? null;
  const modifierIds = v.modifierIds ?? [];
  if (chybiVeVyberu(p, variantId, modifierIds)) return null;
  const varianta = p.variants.find(x => x.id === variantId) ?? null;
  const priplatky = p.modifierGroups.flatMap(g => g.modifiers).filter(m => modifierIds.includes(m.id)).map(m => ({ id: m.id, name: m.name, price: m.price }));
  return {
    id: null, uid: v.uid, menuItemId: p.id, variantId: varianta?.id ?? null,
    productId: varianta?.productId ?? p.productId ?? null,
    name: varianta ? `${p.name} – ${varianta.name}` : p.name,
    unitPrice: varianta ? varianta.price : p.price, qty: v.qty && v.qty > 0 ? v.qty : 1, modifiers: priplatky,
    note: v.note ? String(v.note).trim().slice(0, 200) || null : null, vatRate: p.vatRate ?? null, discountPct: null,
    status: 'active', voidReason: null, source: 'terminal', addedAt: v.ts ?? new Date().toISOString(), sentAt: null,
    lineTotal: radekCelkem({ unitPrice: varianta ? varianta.price : p.price, qty: v.qty ?? 1, modifiers: priplatky }),
  };
}

/** Řádek, na který se klepnutím na stejnou dlaždici přičte kus (stejná položka, velikost, příplatky, bez poznámky a slevy). */
export function najdiSlucitelnyRadek(b: TUcet, p: TPolozkaMenu, variantId: number | null, modifierIds: number[]): TPolozka | null {
  const cil = slozPolozku(p, { uid: 'x', variantId, modifierIds });
  if (!cil) return null;
  const klic = klicRadku(cil);
  return aktivniPolozky(b).find(i => i.source === 'terminal' && i.sentAt == null && klicRadku(i) === klic) ?? null;
}

/**
 * Dlaždice k zobrazení: vybraná sekce, nebo — při hledání — všechny sekce. Skryté z Terminálu se nekreslí.
 * Vyprodané zůstávají (šedé), ať obsluha vidí, že položka existuje.
 */
export function dlazdice(k: TKatalog | null | undefined, sekceId: number | null, dotaz: string): { sekce: TSekce; polozky: TPolozkaMenu[] }[] {
  const d = dotaz.trim();
  const out: { sekce: TSekce; polozky: TPolozkaMenu[] }[] = [];
  for (const s of k?.sections ?? []) {
    if (!d && sekceId != null && s.id !== sekceId) continue;
    const polozky = s.items.filter(i => i.onTerminal !== false && (!d || obsahuje(i.name, d) || obsahuje(i.description, d)));
    if (polozky.length) out.push({ sekce: s, polozky });
  }
  return out;
}

/** Sekce, které mají co prodávat (prázdné nemají v levém sloupci co dělat). */
export function sekceKProdeji(k: TKatalog | null | undefined): TSekce[] {
  return (k?.sections ?? []).filter(s => s.items.some(i => i.onTerminal !== false)).sort((a, b) => a.position - b.position);
}

// ---------------------------------------------------------------------------
// Operace (fronta) a jejich lokální provedení
// ---------------------------------------------------------------------------

export type DruhOperace = 'bill.open' | 'item.add' | 'item.update' | 'bill.update' | 'bill.move' | 'bill.split' | 'bill.pay' | 'cash.move';

export interface Op {
  /** Klíč záznamu ve frontě (ne uid operace u serveru). */
  opId: string;
  type: DruhOperace;
  /** Kdo na tabletu operaci provedl (id zaměstnance, `actingAs`); null = nevybraný. */
  by: number | null;
  ts: string;
  /** Zbytek těla operace přesně podle hlavičky app/api/terminal/batch/route.ts. */
  [pole: string]: any;
}

export function novaOperace(type: DruhOperace, telo: Record<string, any>, by: number | null, ts = new Date().toISOString()): Op {
  return { ...telo, opId: novyUuid(), type, by, ts };
}

/** Tělo operace pro server (bez našich vnitřních polí). */
export function telaOperace(op: Op): Record<string, any> {
  const { opId: _o, by: _b, ts: _t, hotovoLokalne: _h, ...telo } = op;
  return telo;
}

/** Dávky pro server: souvislé úseky se stejným jednajícím (každá dávka nese `actingAs`), nejvýš `max` operací. */
export function rozdelNaDavky(ops: readonly Op[], max = 100): { by: number | null; ops: Op[] }[] {
  const out: { by: number | null; ops: Op[] }[] = [];
  for (const op of ops) {
    const posledni = out[out.length - 1];
    if (posledni && posledni.by === op.by && posledni.ops.length < max) posledni.ops.push(op);
    else out.push({ by: op.by, ops: [op] });
  }
  return out;
}

export interface VysledekOperace { index: number; type?: string; uid?: string | null; ok: boolean; duplicate?: boolean; error?: string; status?: number; code?: string; akce?: string; billId?: number; number?: number; receiptUrl?: string; change?: number }

export interface ZpracovanaDavka {
  /** Hotové (server je provedl, nebo už provedl dřív). */
  hotove: string[];
  /** Definitivně odmítnuté (4xx): z fronty mizí, obsluha se to dozví. */
  odmitnute: { op: Op; error: string; status: number; code?: string; akce?: string }[];
  /** Zůstávají ve frontě (výpadek serveru, 5xx, chybějící výsledek). */
  znovu: string[];
}

/** Rozdělí výsledky dávky podle operací; výsledek chybějící u operace = zkusit znovu. */
export function zpracujDavku(poslane: readonly Op[], results: readonly VysledekOperace[] | null | undefined): ZpracovanaDavka {
  const out: ZpracovanaDavka = { hotove: [], odmitnute: [], znovu: [] };
  const podle = new Map((results ?? []).map(r => [r.index, r]));
  poslane.forEach((op, i) => {
    const r = podle.get(i);
    if (!r) { out.znovu.push(op.opId); return; }
    if (r.ok) { out.hotove.push(op.opId); return; }
    const status = Number(r.status) || 0;
    if (status >= 500 || status === 0) { out.znovu.push(op.opId); return; }
    out.odmitnute.push({ op, error: String(r.error || 'Operaci se nepodařilo zapsat.'), status, code: r.code, akce: r.akce });
  });
  return out;
}

/**
 * Přidá operaci do fronty. Opakované klepnutí na tutéž dlaždici (`item.update` jen s množstvím téže položky)
 * se slije s poslední neodeslanou operací — pět klepnutí je jedna operace, ne pět.
 */
export function zaradDoFronty(fronta: readonly Op[], op: Op, odeslane: ReadonlySet<string> = new Set()): Op[] {
  const posledni = fronta[fronta.length - 1];
  if (
    posledni && op.type === 'item.update' && posledni.type === 'item.update' && !odeslane.has(posledni.opId)
    && posledni.by === op.by && posledni.billUid === op.billUid && posledni.itemUid === op.itemUid
    && Object.keys(op).every(k => ['opId', 'type', 'by', 'ts', 'billUid', 'itemUid', 'qty'].includes(k))
    && Object.keys(posledni).every(k => ['opId', 'type', 'by', 'ts', 'billUid', 'itemUid', 'qty'].includes(k))
  ) {
    return [...fronta.slice(0, -1), { ...posledni, qty: op.qty, ts: op.ts }];
  }
  return [...fronta, op];
}

export interface KontextAplikace {
  katalog: TKatalog | null;
  stoly: readonly Pick<TStul, 'id' | 'name'>[];
  platceDph?: boolean;
  /** Pro `bill.pay`: nastavení zaokrouhlení hotovosti už je v `cashDue` účtu, tady stačí hodnoty z operace. */
}

export type UctyPodleUid = Record<string, TUcet>;

const jmenoStolu = (k: KontextAplikace, id: number | null): string | null => (id == null ? null : k.stoly.find(s => s.id === id)?.name ?? null);

/** Vybere položky k přesunu podle uid (a množství); nic neupravuje. */
export function vyberKPresunu(b: TUcet, vyber: { uid?: string; id?: number; qty?: number | null }[]): { ok: true; zustava: TPolozka[]; presun: TPolozka[]; rozdelene: Record<string, string> } | { ok: false; error: string } {
  if (!vyber.length) return { ok: false, error: 'Nic nevybráno.' };
  const aktivni = new Map(aktivniPolozky(b).map(i => [i.uid, i]));
  const podleId = new Map(aktivniPolozky(b).filter(i => i.id != null).map(i => [i.id as number, i]));
  const videno = new Set<string>();
  const zbyva = new Map<string, number>();
  const presun: TPolozka[] = [];
  const rozdelene: Record<string, string> = {};
  for (const v of vyber) {
    const r = (v.uid ? aktivni.get(v.uid) : undefined) ?? (v.id != null ? podleId.get(v.id) : undefined);
    if (!r) return { ok: false, error: 'Vybraná položka na účtu není.' };
    if (videno.has(r.uid)) return { ok: false, error: 'Položka je vybraná dvakrát.' };
    videno.add(r.uid);
    const chci = v.qty == null ? r.qty : Number(v.qty);
    if (!Number.isFinite(chci) || chci <= 0 || chci > r.qty + 1e-9) return { ok: false, error: 'Neplatné množství.' };
    if (chci >= r.qty - 1e-9) { zbyva.set(r.uid, 0); presun.push(r); }
    else {
      zbyva.set(r.uid, Math.round((r.qty - chci) * 1000) / 1000);
      const nove = novyUuid();
      rozdelene[r.uid] = nove;
      presun.push({ ...r, id: null, uid: nove, qty: chci });
    }
  }
  const zustava = b.items.map(i => (zbyva.has(i.uid) ? { ...i, qty: zbyva.get(i.uid)! } : i)).filter(i => zbyva.get(i.uid) !== 0);
  return { ok: true, zustava, presun, rozdelene };
}

/**
 * Provede operaci nad lokálními účty. Čistá funkce: vrací nový objekt a vstup nemění.
 * Operace, kterou nejde provést (účet není, položka není), se přeskočí a účty zůstanou, jaké byly —
 * rozhodne server a odmítnutí se obsluze ukáže.
 */
export function aplikuj(ucty: UctyPodleUid, op: Op, k: KontextAplikace): UctyPodleUid {
  const out: UctyPodleUid = { ...ucty };
  const dph = !!k.platceDph;
  const dej = (b: TUcet) => { out[b.uid] = { ...prepocti(b, dph), cekaNaOdeslani: true }; };
  const ucet = (uid: unknown) => (typeof uid === 'string' ? out[uid] : undefined);

  switch (op.type) {
    case 'bill.open': {
      if (out[op.uid]) return out;
      dej(novyPrazdnyUcet(op.uid, { tableId: op.tableId ?? null, tableName: jmenoStolu(k, op.tableId ?? null), name: op.name ?? null, ts: op.ts }));
      return out;
    }
    case 'item.add': {
      const b = ucet(op.billUid);
      if (b && b.status === 'open' && op.custom && typeof op.custom === 'object') {
        const c = op.custom as VolnaPolozka;
        if (b.items.some(i => i.uid === op.uid)) return out;
        const qty = Math.max(0.001, Number(op.qty) || 1);
        const cena = Math.round(Number(c.price) * 100) / 100;
        const radek: TPolozka = {
          id: null, uid: String(op.uid), menuItemId: null, variantId: null, productId: PRODUCT_VOLNA, name: String(c.name).trim().slice(0, 80), unitPrice: cena, qty, modifiers: [],
          note: null, vatRate: null, discountPct: null, status: 'active', voidReason: null, source: 'terminal', addedAt: op.ts, sentAt: null,
          lineTotal: radekCelkem({ unitPrice: cena, qty, modifiers: [], discountPct: null, status: 'active' }),
        };
        dej({ ...b, items: [...b.items, radek] });
        return out;
      }
      const p = najdiPolozku(k.katalog, op.menuItemId);
      if (!b || !p || b.status !== 'open') return out;
      if (b.items.some(i => i.uid === op.uid)) return out;
      const i = slozPolozku(p, { uid: op.uid, variantId: op.variantId, modifierIds: op.modifierIds, qty: op.qty, note: op.note, ts: op.ts });
      if (!i) return out;
      dej({ ...b, items: [...b.items, i] });
      return out;
    }
    case 'item.update': {
      const b = ucet(op.billUid);
      if (!b || b.status !== 'open') return out;
      const i = b.items.find(x => x.uid === op.itemUid);
      if (!i) return out;
      const upravena: TPolozka = { ...i };
      if (op.void === true) { upravena.status = 'void'; upravena.voidReason = String(op.reason ?? '') || null; }
      else {
        if (op.qty !== undefined) upravena.qty = Math.max(0.001, Number(op.qty) || i.qty);
        if (op.note !== undefined) upravena.note = op.note ? String(op.note).trim().slice(0, 200) || null : null;
        if (op.discountPct !== undefined) upravena.discountPct = op.discountPct == null ? null : Number(op.discountPct);
      }
      dej({ ...b, items: b.items.map(x => (x.uid === i.uid ? upravena : x)) });
      return out;
    }
    case 'bill.update': {
      const b = ucet(op.billUid);
      if (!b || b.status !== 'open') return out;
      const n: TUcet = { ...b };
      if (op.void === true) { n.status = 'void'; n.items = n.items.map(i => ({ ...i, status: 'void' as const, voidReason: String(op.reason ?? '') || null })); }
      if (op.name !== undefined) n.name = op.name ? String(op.name).trim().slice(0, 60) || null : null;
      if (op.tableId !== undefined) { n.tableId = op.tableId == null ? null : Number(op.tableId); n.tableName = jmenoStolu(k, n.tableId); }
      if (op.note !== undefined) n.note = op.note ? String(op.note) : null;
      if (op.customerId !== undefined) n.customerId = op.customerId == null ? null : Number(op.customerId);
      if (op.discountPct !== undefined) n.discountPct = op.discountPct == null ? null : Number(op.discountPct);
      if (op.discountAmount !== undefined) n.discountAmount = op.discountAmount == null ? null : Number(op.discountAmount);
      dej(n);
      return out;
    }
    case 'bill.move':
    case 'bill.split': {
      const z = ucet(op.billUid);
      if (!z || z.status !== 'open') return out;
      const v = vyberKPresunu(z, Array.isArray(op.items) ? op.items : []);
      if (!v.ok) return out;
      let cil: TUcet | undefined = typeof op.toBillUid === 'string' ? out[op.toBillUid] : undefined;
      if (!cil && op.type === 'bill.move' && op.toTableId != null) {
        cil = Object.values(out).find(b => b.status === 'open' && b.tableId === Number(op.toTableId) && b.uid !== z.uid);
      }
      if (!cil) {
        const uid = String(op.newBillUid ?? op.toBillUid ?? novyUuid());
        const tableId = op.toTableId != null ? Number(op.toTableId) : (op.type === 'bill.split' ? z.tableId : null);
        cil = { ...novyPrazdnyUcet(uid, { tableId, tableName: jmenoStolu(k, tableId), name: op.name ?? null, ts: op.ts }), splitFrom: op.type === 'bill.split' ? z.id : null };
      }
      if (cil.uid === z.uid) return out;
      dej({ ...cil, items: [...cil.items, ...v.presun] });
      if (op.type === 'bill.move' && !v.zustava.some(i => i.status === 'active')) delete out[z.uid];
      else dej({ ...z, items: v.zustava });
      return out;
    }
    case 'bill.pay': {
      const b = ucet(op.billUid);
      if (!b || b.status !== 'open') return out;
      const u = op.hotovoLokalne as { hotove: number; qr: number; zaokrouhleni: number; uctovano: number; spropitne: number; zmena: number } | undefined;
      out[b.uid] = {
        ...prepocti(b, dph), status: 'paid', paidAt: op.ts, method: String(op.method), cashAmount: u?.hotove ?? null, qrAmount: u?.qr ?? null,
        tendered: op.tendered != null ? Number(op.tendered) : null, tip: u?.spropitne ?? (Number(op.tip) || 0), rounding: u?.zaokrouhleni ?? 0,
        change: u?.zmena ?? null, total: u?.uctovano ?? null, customerId: op.customerId != null ? Number(op.customerId) : b.customerId, cekaNaOdeslani: true,
      };
      return out;
    }
    default:
      return out;
  }
}

/** Provede operace za sebou (nad uloženým stavem po obnově, nebo nad stavem ze serveru s ještě neodeslanou frontou). */
export function aplikujVsechny(ucty: UctyPodleUid, ops: readonly Op[], k: KontextAplikace): UctyPodleUid {
  return ops.reduce((u, op) => aplikuj(u, op, k), ucty);
}

// ---------------------------------------------------------------------------
// Stoly
// ---------------------------------------------------------------------------

export interface StavStolu {
  stul: TStul;
  ucty: TUcet[];
  total: number;
  /** Nejstarší otevřený účet (ISO) — „jak dlouho stůl sedí". */
  od: string | null;
  hosteObjednali: number;
}

export function otevreneUcty(ucty: UctyPodleUid | readonly TUcet[]): TUcet[] {
  const seznam = Array.isArray(ucty) ? ucty as TUcet[] : Object.values(ucty as UctyPodleUid);
  return seznam.filter(b => b.status === 'open').sort((a, b) => a.openedAt.localeCompare(b.openedAt));
}

export function stavyStolu(stoly: readonly TStul[], ucty: UctyPodleUid): StavStolu[] {
  const otevrene = otevreneUcty(ucty).filter(b => aktivniPolozky(b).length > 0 || b.cekaNaOdeslani || b.id != null);
  return stoly.map(stul => {
    const ma = otevrene.filter(b => b.tableId === stul.id);
    return {
      stul, ucty: ma,
      total: naKoruny(ma.reduce((s, b) => s + naHalere(b.summary.total), 0)),
      od: ma[0]?.openedAt ?? null,
      hosteObjednali: ma.reduce((s, b) => s + aktivniPolozky(b).filter(i => i.source === 'guest').length, 0),
    };
  });
}

/** Otevřené účty bez stolu (rychlé účty, s sebou). */
export function uctyBezStolu(ucty: UctyPodleUid): TUcet[] { return otevreneUcty(ucty).filter(b => b.tableId == null); }

/** Minuty od času do teď (nezáporné, celé). */
export function minutOd(iso: string | null | undefined, ted: number): number {
  const t = Date.parse(String(iso ?? ''));
  return Number.isFinite(t) ? Math.max(0, Math.floor((ted - t) / 60000)) : 0;
}

/** 5 → { h: 0, m: 5 }, 125 → { h: 2, m: 5 } */
export function trvani(min: number): { h: number; m: number } { return { h: Math.floor(min / 60), m: min % 60 }; }

/** Souřadnice stolu na plánku: pozice je ve středu (v % plátna), stůl bez souřadnic na plánek nepatří. */
export function maSouradnice(s: Pick<TStul, 'mapX' | 'mapY'>): boolean { return s.mapX != null && s.mapY != null; }

export function stolyNaPlanku(stoly: readonly TStul[]): TStul[] { return stoly.filter(maSouradnice); }

// ---------------------------------------------------------------------------
// Platba
// ---------------------------------------------------------------------------

const BANKOVKY = [100, 200, 500, 1000, 2000, 5000];

/**
 * Rychlé částky přijaté hotovosti: přesně, a nejbližší bankovky nad částkou
 * (nejvýš čtyři, ať se vejdou do jednoho řádku). Nad 5 000 Kč po tisících.
 */
export function rychleCastky(kUhrade: number): number[] {
  const due = Math.max(0, kUhrade);
  const out: number[] = [due];
  let nad = BANKOVKY.filter(b => b > due + 1e-9);
  if (!nad.length) nad = [Math.ceil((due + 1e-9) / 1000) * 1000, Math.ceil((due + 1e-9) / 1000) * 1000 + 1000];
  for (const b of nad) { if (out.length >= 5) break; if (!out.includes(b)) out.push(b); }
  return out;
}

/** Částka vypsaná na klávesnici: číslice a čárka, nejvýš dvě desetinná místa, nejvýš sedm číslic celé části. */
export function klavesnice(cur: string, klic: string): string {
  if (klic === 'C') return '';
  if (klic === '<') return cur.slice(0, -1);
  if (klic === ',' || klic === '.') return cur.includes(',') ? cur : (cur === '' ? '0,' : cur + ',');
  if (!/^\d$/.test(klic)) return cur;
  const [cele, des] = cur.split(',');
  if (des !== undefined) return des.length >= 2 ? cur : cur + klic;
  if (cele.length >= 7) return cur;
  return cele === '0' ? klic : cele + klic;
}

/** Text z klávesnice → číslo (nebo null, když je prázdný). */
export function castkaZTextu(t: string): number | null {
  if (!t) return null;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Přijato − k úhradě (pro zobrazení vrácení). */
export function zmena(prijato: number, kUhrade: number) { return vratit(prijato, kUhrade); }

// ---------------------------------------------------------------------------
// QR Platba bez serveru
// ---------------------------------------------------------------------------

export interface ZakladSpayd { iban: string; prijemce: string | null; mena: string }

const odescape = (v: string) => v.replace(/%2A/gi, '*').replace(/%25/g, '%');

/** Z hotového SPAYD (odpověď serveru) vytáhne příjemce platby: IBAN, jméno a měnu. Co tablet jednou viděl, zvládne sestavit sám. */
export function zakladZeSpayd(spayd: string): ZakladSpayd | null {
  if (!/^SPD\*1\.0\*/.test(spayd)) return null;
  const pole = new Map<string, string>();
  for (const kus of spayd.split('*').slice(2)) {
    const i = kus.indexOf(':');
    if (i > 0) pole.set(kus.slice(0, i), odescape(kus.slice(i + 1)));
  }
  const iban = pole.get('ACC');
  if (!iban) return null;
  return { iban, prijemce: pole.get('RN') ?? null, mena: pole.get('CC') ?? 'CZK' };
}

/** Variabilní symbol účtu: číslo účtu ze serveru, offline založený účet má dočasný devítimístný (z uid). */
export function variabilniSymbol(b: Pick<TUcet, 'id' | 'uid'>): string {
  if (b.id != null) return String(b.id);
  const n = parseInt(b.uid.replace(/-/g, '').slice(0, 7), 16) % 900_000_000;
  return String(100_000_000 + (Number.isFinite(n) ? n : 0));
}

/** SPAYD pro částku; hází Error s českou hláškou jako `sestavSpayd`. */
export function spaydProUcet(z: ZakladSpayd, castka: number, b: Pick<TUcet, 'id' | 'uid'>): string {
  const vs = variabilniSymbol(b);
  return sestavSpayd({ iban: z.iban, castka, vs, zprava: `UCET ${vs}`, prijemce: z.prijemce, mena: z.mena });
}

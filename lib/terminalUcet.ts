// Terminál — počty na účtu (čisté funkce, bez databáze; testuje je `npm test`).
//
// Všechno se počítá v haléřích (celá čísla), ať 0,1 + 0,2 nedá 0,30000000000000004.
// Ceny se čtou VÝHRADNĚ z databáze (menu, varianty, příplatky) — tenhle modul
// počítá jen s tím, co mu server dá; od klienta nikdy nepřijde cena.
//
// Zaokrouhlování: jednou na konci, na celé koruny, a jen u HOTOVOSTI (česká
// praxe — haléře se hotově neplatí). Platba QR a kartou se zaokrouhluje nikdy.
// Režim se dá nastavit: 'nearest' (matematicky), 'up', 'down', 'none'.

export type ZaokrouhleniHotovosti = 'nearest' | 'up' | 'down' | 'none';
export const ZAOKROUHLENI: readonly ZaokrouhleniHotovosti[] = ['nearest', 'up', 'down', 'none'];
export const normalizujZaokrouhleni = (v: unknown): ZaokrouhleniHotovosti =>
  ZAOKROUHLENI.includes(v as ZaokrouhleniHotovosti) ? (v as ZaokrouhleniHotovosti) : 'nearest';

/** Koruny (desetinné) → haléře (celé číslo). */
export const naHalere = (kc: number): number => Math.round((Number(kc) + Number.EPSILON) * 100);
/** Haléře → koruny na dvě desetinná místa. */
export const naKoruny = (h: number): number => Math.round(h) / 100;

export interface Priplatek { price: number }

export interface RadekUctu {
  unitPrice: number;
  qty: number;
  modifiers?: Priplatek[] | null;
  /** Sleva na položku v %, 0–100. */
  discountPct?: number | null;
  /** 'void' = stornováno, do součtu nejde. */
  status?: string | null;
  /** Sazba DPH v %, null = výchozí sazba podniku. */
  vatRate?: number | null;
  /** Pevná hrubá částka řádku v Kč před slevou (díl rozdělené položky: peníze v haléřích, zbytek na prvním dílu). `null` = cena × množství. */
  lineAmount?: number | null;
}

const jeAktivni = (r: RadekUctu) => (r.status ?? 'active') === 'active';
const pct = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
};

/** Hrubá cena řádku v haléřích před slevou: pevná částka dílu, jinak (základ + příplatky) × množství. */
export function hrubaHalere(r: RadekUctu): number {
  const qty = Number(r.qty);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  if (r.lineAmount != null && Number.isFinite(Number(r.lineAmount))) return Math.max(0, naHalere(Number(r.lineAmount)));
  const kus = naHalere(r.unitPrice) + (r.modifiers ?? []).reduce((s, m) => s + naHalere(m.price), 0);
  return Math.round(kus * qty);
}

/** Cena jedné položky v haléřích: (základ + příplatky) × množství × (1 − sleva). Zaokrouhleno jednou na haléř. */
export function radekHalere(r: RadekUctu): number {
  const qty = Number(r.qty);
  if (!Number.isFinite(qty) || qty <= 0) return 0;
  const hruba = r.lineAmount != null && Number.isFinite(Number(r.lineAmount))
    ? hrubaHalere(r)
    : (naHalere(r.unitPrice) + (r.modifiers ?? []).reduce((s, m) => s + naHalere(m.price), 0)) * qty;
  return Math.round(hruba * (1 - pct(r.discountPct) / 100) + 1e-9);
}

/** Nejvíc dílů, na které jde jedna položka rozdělit. */
export const MAX_DILU = 20;

export interface DilRadku { qty: number; castkaH: number }

/**
 * Rozdělí řádek na `n` stejných dílů: množství po 1/n (na tisíciny, zbytek na prvním dílu) a peníze v haléřích
 * (zbytek haléřů také na prvním dílu), takže součet dílů je vždy přesně původní řádek.
 */
export function rozdelRadekNaDily(qty: number, hrubaH: number, n: number, slevaPct: number | null = null): { ok: true; dily: DilRadku[] } | { ok: false; error: string } {
  if (!Number.isInteger(n) || n < 2 || n > MAX_DILU) return { ok: false, error: 'Rozdělit jde na 2 až 20 dílů.' };
  if (!(qty > 0)) return { ok: false, error: 'Položka nemá množství.' };
  if (!Number.isInteger(hrubaH) || hrubaH < n) return { ok: false, error: 'Částka je na tolik dílů příliš malá.' };
  const qtyTis = Math.round(qty * 1000);
  if (qtyTis < n) return { ok: false, error: 'Množství je na tolik dílů příliš malé.' };
  const zakladQ = Math.floor(qtyTis / n), zakladH = Math.floor(hrubaH / n);
  const dily: DilRadku[] = [];
  for (let i = 0; i < n; i++) {
    dily.push(i === 0
      ? { qty: (qtyTis - zakladQ * (n - 1)) / 1000, castkaH: hrubaH - zakladH * (n - 1) }
      : { qty: zakladQ / 1000, castkaH: zakladH });
  }
  // Sleva: každý díl se zaokrouhluje zvlášť, proto se cílový součet (zaokrouhlená cena původního řádku) rozdělí po haléřích
  // (zbytek na první díl) a hrubá částka dílu se dohledá tak, aby po slevě vyšla přesně jeho část.
  const k = 1 - pct(slevaPct) / 100;
  if (k < 1 && k > 0) {
    const cil = Math.round(hrubaH * k + 1e-9);
    const zakladT = Math.floor(cil / n);
    const casti = dily.map((_, i) => i === 0 ? cil - zakladT * (n - 1) : zakladT);
    for (let i = 0; i < n; i++) {
      const zaklad = dily[i].castkaH, stred = Math.round(casti[i] / k);
      let best = zaklad, bestD = Infinity;
      for (let g = Math.max(1, stred - 2); g <= stred + 2; g++) {
        if (Math.round(g * k + 1e-9) === casti[i] && Math.abs(g - zaklad) < bestD) { best = g; bestD = Math.abs(g - zaklad); }
      }
      dily[i].castkaH = best;
    }
  }
  return { ok: true, dily };
}

/** Cena řádku v korunách (stornovaný = 0). */
export function radekCelkem(r: RadekUctu): number {
  return jeAktivni(r) ? naKoruny(radekHalere(r)) : 0;
}

/** Součet v Kč za vybrané řádky (rozdělení účtu na platbě) podle jejich `uid`. */
export function soucetVybranych<T extends RadekUctu & { uid: string }>(radky: T[], vybrane: Set<string>): number {
  return naKoruny(radky.filter(r => vybrane.has(r.uid)).reduce((s, r) => s + naHalere(radekCelkem(r)), 0));
}

export interface SlevaUctu { pct?: number | null; castka?: number | null }

/** Sleva na celý účet v haléřích: nejdřív procenta, pak pevná částka; nikdy víc než mezisoučet. */
export function slevaUctuHalere(mezisoucetH: number, s?: SlevaUctu | null): number {
  if (!s || mezisoucetH <= 0) return 0;
  let zbyva = mezisoucetH;
  let sleva = 0;
  const p = pct(s.pct);
  if (p > 0) { const d = Math.round(zbyva * p / 100 + 1e-9); sleva += d; zbyva -= d; }
  const a = naHalere(Number(s.castka) || 0);
  if (a > 0) { const d = Math.min(a, zbyva); sleva += d; zbyva -= d; }
  return sleva;
}

/** Zaokrouhlí částku (haléře) na celé koruny podle režimu; vrací haléře. */
export function zaokrouhliHalere(h: number, rezim: ZaokrouhleniHotovosti): number {
  if (rezim === 'none') return h;
  const k = h / 100;
  const r = rezim === 'up' ? Math.ceil(k - 1e-9) : rezim === 'down' ? Math.floor(k + 1e-9) : Math.round(k + 1e-9);
  return r * 100;
}

export interface DphRadek { sazba: number; zaklad: number; dph: number; celkem: number }

export interface SouhrnUctu {
  /** Součet řádků před slevou účtu. */
  mezisoucet: number;
  sleva: number;
  /** K úhradě před zaokrouhlením (mezisoučet − sleva). */
  total: number;
  /** Počet aktivních řádků. */
  radku: number;
  /** Rozpis DPH jen u plátce, jinak null. */
  dph: DphRadek[] | null;
  /** Základ bez DPH (jen u plátce), jinak null. */
  bezDph: number | null;
}

export interface SouhrnVstup {
  radky: RadekUctu[];
  sleva?: SlevaUctu | null;
  platceDph?: boolean;
  /** Výchozí sazba DPH pro řádky bez vlastní (podnik). */
  vychoziDph?: number | null;
}

/** Rozdělí částku v haléřích v poměru vah tak, aby součet seděl přesně (největší zbytek). */
export function rozdelPomerne(celkemH: number, vahy: number[]): number[] {
  const soucet = vahy.reduce((s, v) => s + v, 0);
  if (soucet <= 0 || celkemH === 0) return vahy.map(() => 0);
  const podily = vahy.map(v => (celkemH * v) / soucet);
  const zaklad = podily.map(p => Math.floor(p + 1e-9));
  let zbytek = celkemH - zaklad.reduce((s, v) => s + v, 0);
  const poradi = podily.map((p, i) => ({ i, f: p - Math.floor(p + 1e-9) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; zbytek > 0 && k < poradi.length; k++, zbytek--) zaklad[poradi[k].i]++;
  return zaklad;
}

export function souhrnUctu(v: SouhrnVstup): SouhrnUctu {
  const aktivni = v.radky.filter(jeAktivni);
  const hodnoty = aktivni.map(radekHalere);
  const mezisoucetH = hodnoty.reduce((s, x) => s + x, 0);
  const slevaH = slevaUctuHalere(mezisoucetH, v.sleva);
  const totalH = mezisoucetH - slevaH;
  let dph: DphRadek[] | null = null;
  let bezDph: number | null = null;
  if (v.platceDph) {
    // Sleva účtu se rozloží na řádky poměrně, ať DPH sedí na celkovou částku.
    const poSleve = rozdelPomerne(slevaH, hodnoty).map((s, i) => hodnoty[i] - s);
    const skupiny = new Map<number, number>();
    aktivni.forEach((r, i) => {
      const sazba = r.vatRate != null ? Number(r.vatRate) : Number(v.vychoziDph ?? 0);
      const s = Number.isFinite(sazba) ? sazba : 0;
      skupiny.set(s, (skupiny.get(s) ?? 0) + poSleve[i]);
    });
    dph = [...skupiny.entries()].sort((a, b) => a[0] - b[0]).map(([sazba, celkemH]) => {
      const zakladH = Math.round(celkemH / (1 + sazba / 100));
      return { sazba, zaklad: naKoruny(zakladH), dph: naKoruny(celkemH - zakladH), celkem: naKoruny(celkemH) };
    });
    bezDph = naKoruny(dph.reduce((s, d) => s + naHalere(d.zaklad), 0));
  }
  return { mezisoucet: naKoruny(mezisoucetH), sleva: naKoruny(slevaH), total: naKoruny(totalH), radku: aktivni.length, dph, bezDph };
}

export type ZpusobPlatby = 'cash' | 'qr' | 'mixed';

export interface UhradaVstup {
  /** Celková částka účtu před zaokrouhlením (z `souhrnUctu`). */
  total: number;
  method: ZpusobPlatby;
  /** Při smíšené platbě částka, která jde QR (zbytek je hotově). */
  qr?: number | null;
  /** Spropitné (nepatří do účtu). Hotově se přidá k hotovosti, u QR k částce QR. */
  tip?: number | null;
  rezim?: ZaokrouhleniHotovosti;
}

export interface Uhrada {
  ok: boolean;
  error?: string;
  /** Hotovost, kterou má host dát za účet (už zaokrouhlená), bez spropitného. */
  hotove: number;
  /** Částka QR za účet, bez spropitného. */
  qr: number;
  /** Zaokrouhlení hotovosti (kladné = host platí víc). */
  zaokrouhleni: number;
  /** Konečná cena účtu = total + zaokrouhlení. */
  uctovano: number;
  spropitne: number;
  /** Kolik se má přijmout hotově celkem (hotove + spropitné u hotovosti). */
  hotoveCelkem: number;
  /** Částka v QR kódu (qr + spropitné u QR). */
  qrCelkem: number;
}

/** Rozdělení účtu na hotovost a QR, zaokrouhlení jen hotovosti, spropitné. */
export function spocitejUhradu(v: UhradaVstup): Uhrada {
  const rezim = v.rezim ?? 'nearest';
  const totalH = naHalere(v.total);
  const tipH = Math.max(0, naHalere(v.tip ?? 0));
  const bad = (e: { error: string }): Uhrada => ({ ok: false, ...e, hotove: 0, qr: 0, zaokrouhleni: 0, uctovano: v.total, spropitne: 0, hotoveCelkem: 0, qrCelkem: 0 });
  if (!(totalH >= 0)) return bad({ error: 'Neplatná částka účtu.' });
  let qrH = 0;
  if (v.method === 'qr') qrH = totalH;
  else if (v.method === 'mixed') {
    qrH = naHalere(v.qr ?? 0);
    if (!(qrH > 0) || qrH >= totalH) return bad({ error: 'Při smíšené platbě musí být částka QR větší než nula a menší než účet.' });
  } else if (v.method !== 'cash') return bad({ error: 'Neznámý způsob platby.' });
  const hotoveRawH = totalH - qrH;
  const hotoveH = zaokrouhliHalere(hotoveRawH, rezim);
  const zaokrouhleniH = hotoveH - hotoveRawH;
  // Spropitné jde tam, kde se platí většina účtu (u smíšené platby do hotovosti).
  const tipVQr = v.method === 'qr';
  return {
    ok: true,
    hotove: naKoruny(hotoveH), qr: naKoruny(qrH),
    zaokrouhleni: naKoruny(zaokrouhleniH), uctovano: naKoruny(totalH + zaokrouhleniH),
    spropitne: naKoruny(tipH),
    hotoveCelkem: naKoruny(hotoveH + (tipVQr ? 0 : tipH)),
    qrCelkem: naKoruny(qrH + (tipVQr ? tipH : 0)),
  };
}

/**
 * Dýško přepsáním částky: host dal `prijato` (včetně dýška), k úhradě je `kUhrade` (po zaokrouhlení hotovosti) →
 * dýško je rozdíl (≥ 0, na haléře). Málo dané = chyba, nic se nezapíše.
 */
export function spropitneZPrijate(kUhrade: number, prijato: number): { ok: true; tip: number } | { ok: false; error: string } {
  const d = naHalere(prijato) - naHalere(kUhrade);
  if (!Number.isFinite(d)) return { ok: false, error: 'Částka není platná.' };
  if (d < 0) return { ok: false, error: 'Přijatá částka nestačí.' };
  return { ok: true, tip: naKoruny(d) };
}

// ---- Způsoby platby (F7): hotově, QR, stravenky, převodem, jiné; libovolná kombinace ----------

export const METODY_PLATBY = ['cash', 'qr', 'voucher', 'transfer', 'other'] as const;
export type MetodaPlatby = (typeof METODY_PLATBY)[number];
export const NAZVY_METOD: Record<MetodaPlatby, string> = { cash: 'Hotově', qr: 'QR Platba', voucher: 'Stravenky', transfer: 'Převodem', other: 'Jiné' };

export interface PlatebniMetoda { key: MetodaPlatby; label: string; enabled: boolean }

/** Nastavení způsobů platby podniku (`teams.terminal_pay_methods`): všech pět klíčů v daném pořadí, hotově je zapnuté vždy, QR ve výchozím stavu také. */
export function normalizujMetody(raw: unknown): PlatebniMetoda[] {
  const vstup = Array.isArray(raw) ? raw : [];
  const videne = new Set<string>();
  const out: PlatebniMetoda[] = [];
  const pridej = (key: MetodaPlatby, x: any) => {
    const label = String(x?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
    const zapnuto = key === 'cash' ? true : x?.enabled === undefined ? key === 'qr' : x.enabled === true;
    out.push({ key, label: label || NAZVY_METOD[key], enabled: zapnuto });
  };
  for (const x of vstup) {
    const key = String(x?.key ?? '') as MetodaPlatby;
    if (!(METODY_PLATBY as readonly string[]).includes(key) || videne.has(key)) continue;
    videne.add(key); pridej(key, x);
  }
  for (const key of METODY_PLATBY) if (!videne.has(key)) pridej(key, null);
  return out;
}

export interface PlatbaVRadku { method: MetodaPlatby; amount: number }

export interface UhradaViceZpusobu {
  ok: boolean; error?: string;
  /** Hotovost za účet po zaokrouhlení (bez dýška) a nehotové části účtu podle způsobu (bez dýška). */
  hotove: number; casti: Partial<Record<Exclude<MetodaPlatby, 'cash'>, number>>; nehotove: number;
  zaokrouhleni: number; uctovano: number; spropitne: number;
  /** Kolik hotovosti zůstává v zásuvce (hotove + dýško z hotovosti) a kolik host dal celkem. */
  hotoveCelkem: number; prijato: number;
  /** Jednotný zápis způsobu: jediný způsob = jeho klíč, jinak `mixed`. */
  zpusob: string;
}

/**
 * Platba kombinací způsobů (`payments: [{ method, amount }]`): částky jsou to, co podnik z každého způsobu **přijme**; přebytek nad účtem je dýško.
 * Hotově se zaokrouhluje jen zbytek po nehotových částkách. Přebytek nehotových způsobů (QR s dýškem, stravenky nad účet) se strhne z posledního
 * nehotového řádku a stává se dýškem; hotovost, když už nehotové částky účet pokryly, se odmítne. Počítá se v haléřích.
 */
export function spocitejPlatby(v: { total: number; payments: { method: unknown; amount: unknown }[]; rezim?: ZaokrouhleniHotovosti }): UhradaViceZpusobu {
  const bad = (error: string): UhradaViceZpusobu => ({ ok: false, error, hotove: 0, casti: {}, nehotove: 0, zaokrouhleni: 0, uctovano: v.total, spropitne: 0, hotoveCelkem: 0, prijato: 0, zpusob: '' });
  const totalH = naHalere(v.total);
  if (!(totalH >= 0)) return bad('Neplatná částka účtu.');
  const radky: { method: MetodaPlatby; h: number }[] = [];
  for (const p of v.payments ?? []) {
    const method = String(p?.method ?? '') as MetodaPlatby;
    if (!(METODY_PLATBY as readonly string[]).includes(method)) return bad('Neznámý způsob platby.');
    const amount = Number(p?.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) return bad('Částka není platná.');
    const h = naHalere(amount);
    const stary = radky.find(r => r.method === method);
    if (stary) stary.h += h; else radky.push({ method, h });
  }
  const cashH = radky.filter(r => r.method === 'cash').reduce((s, r) => s + r.h, 0);
  const nehotRadky = radky.filter(r => r.method !== 'cash');
  const ncH = nehotRadky.reduce((s, r) => s + r.h, 0);
  const prijatoH = cashH + ncH;
  if (!radky.length) return totalH === 0 ? { ok: true, hotove: 0, casti: {}, nehotove: 0, zaokrouhleni: 0, uctovano: 0, spropitne: 0, hotoveCelkem: 0, prijato: 0, zpusob: 'cash' } : bad('Přijatá částka nestačí.');
  const casti: UhradaViceZpusobu['casti'] = {};
  let hotoveH = 0, zaokrouhleniH = 0, tipH = 0;
  if (ncH >= totalH) {
    if (cashH > 0) return { ...bad(''), error: 'Hotovost k účtu už nezbývá.' };
    // Nehotové částky pokryly účet; přebytek je dýško, strhne se z posledního řádku.
    let prebytek = ncH - totalH; tipH = prebytek;
    const kopie = nehotRadky.map(r => ({ ...r }));
    for (let i = kopie.length - 1; i >= 0 && prebytek > 0; i--) { const d = Math.min(kopie[i].h, prebytek); kopie[i].h -= d; prebytek -= d; }
    for (const r of kopie) if (r.h > 0) (casti as any)[r.method] = naKoruny(r.h);
  } else {
    for (const r of nehotRadky) (casti as any)[r.method] = naKoruny(r.h);
    const zbyvaH = totalH - ncH;
    hotoveH = zaokrouhliHalere(zbyvaH, v.rezim ?? 'nearest');
    zaokrouhleniH = hotoveH - zbyvaH;
    if (cashH < hotoveH) return bad('Přijatá částka nestačí.');
    tipH = cashH - hotoveH;
  }
  const pouzite = new Set<string>([...(hotoveH > 0 || cashH > 0 ? ['cash'] : []), ...Object.keys(casti)]);
  const nehotoveH = Object.values(casti).reduce((s, x) => s + naHalere(x ?? 0), 0);
  return {
    ok: true, hotove: naKoruny(hotoveH), casti, nehotove: naKoruny(nehotoveH), zaokrouhleni: naKoruny(zaokrouhleniH), uctovano: naKoruny(totalH + zaokrouhleniH),
    spropitne: naKoruny(tipH), hotoveCelkem: naKoruny(cashH), prijato: naKoruny(prijatoH),
    zpusob: pouzite.size === 1 ? [...pouzite][0] : pouzite.size === 0 ? 'cash' : 'mixed',
  };
}

/** Vrácení: zadáno − k úhradě. `chybi` > 0, když host dal méně. */
export function vratit(zadano: number, kUhrade: number): { zmena: number; chybi: number } {
  const d = naHalere(zadano) - naHalere(kUhrade);
  return d >= 0 ? { zmena: naKoruny(d), chybi: 0 } : { zmena: 0, chybi: naKoruny(-d) };
}

// ---- Přesun a rozdělení ---------------------------------------------------

export interface PresunVyber { id: number; qty?: number | null }

export interface PresunVysledek<T> {
  ok: boolean;
  error?: string;
  /** Co zůstává na původním účtu. */
  zustava: T[];
  /** Co se přesouvá; u rozdělené položky nový řádek s `zdrojId` původního a vybraným množstvím. */
  presunuto: (T & { zdrojId: number })[];
}

/**
 * Vybere položky k přesunu (celé, nebo jen část množství). Pure: vrací nové pole,
 * vstup nemění. Stornované řádky se nepřesouvají. Nesmí zůstat prázdný ani celý
 * účet přesunutý „na sebe" — to ošetří volající (cílový účet).
 */
export function presunPolozky<T extends { id: number; qty: number; status?: string | null }>(radky: T[], vyber: PresunVyber[]): PresunVysledek<T> {
  const prazdny = (e: { error: string }): PresunVysledek<T> => ({ ok: false, ...e, zustava: radky, presunuto: [] });
  if (!vyber.length) return prazdny({ error: 'Nic nevybráno.' });
  const podleId = new Map(radky.map(r => [r.id, r]));
  const videno = new Set<number>();
  const zbyva = new Map<number, number>();
  const presunuto: (T & { zdrojId: number })[] = [];
  for (const v of vyber) {
    if (videno.has(v.id)) return prazdny({ error: 'Položka je vybraná dvakrát.' });
    videno.add(v.id);
    const r = podleId.get(v.id);
    if (!r) return prazdny({ error: 'Vybraná položka na účtu není.' });
    if ((r.status ?? 'active') !== 'active') return prazdny({ error: 'Stornovanou položku nejde přesunout.' });
    const mam = Number(r.qty);
    const chci = v.qty == null ? mam : Number(v.qty);
    if (!Number.isFinite(chci) || chci <= 0 || chci > mam + 1e-9) return prazdny({ error: 'Neplatné množství.' });
    presunuto.push({ ...r, qty: Math.min(chci, mam), zdrojId: r.id });
    if (chci < mam - 1e-9) zbyva.set(r.id, Math.round((mam - chci) * 1000) / 1000);
    else zbyva.set(r.id, 0);
  }
  const zustava = radky
    .map(r => (zbyva.has(r.id) ? { ...r, qty: zbyva.get(r.id)! } : r))
    .filter(r => !(zbyva.get(r.id) === 0));
  return { ok: true, zustava, presunuto };
}

/** Sjednocení řádků se stejnou položkou, variantou, příplatky, poznámkou a slevou (po přesunu na účet s tou samou položkou). */
export function klicRadku(r: { menuItemId?: number | null; variantId?: number | null; modifiers?: { id?: number }[] | null; note?: string | null; discountPct?: number | null; unitPrice: number }): string {
  const mods = (r.modifiers ?? []).map(m => m.id ?? 0).sort((a, b) => a - b).join(',');
  return [r.menuItemId ?? '', r.variantId ?? '', mods, (r.note ?? '').trim(), r.discountPct ?? 0, r.unitPrice].join('|');
}

// ---- Oprava vlastní chyby ---------------------------------------------------

/** Jak dlouho po přidání smí obsluha položku odebrat bez oprávnění ke stornu (překlep, špatná dlaždice). */
export const OPRAVA_MS = 120_000;

/** Přidaná před chvílí (a ne hostem z aplikace)? Takovou řádku jde odebrat jako opravu, ne jako storno. */
export function jeCerstva(addedAt: string | Date | null | undefined, zdroj: string | null | undefined, ted: number = Date.now()): boolean {
  if (zdroj === 'guest') return false;
  const t = addedAt instanceof Date ? addedAt.getTime() : Date.parse(String(addedAt ?? ''));
  return Number.isFinite(t) && ted - t >= -5000 && ted - t <= OPRAVA_MS;
}

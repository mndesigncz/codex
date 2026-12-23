// Přizpůsobení navigace aplikace: co podnik skryje, přejmenuje a přeuspořádá.
//
// Jedno místo, čistá logika, bez Reactu (běží i v `npm test`). Oba layouty
// (vedení, zaměstnanec) z něj berou výchozí seznam pohledů i výsledek skládání,
// takže pravidlo není ve dvou kopiích.
//
// PRAVIDLA, která se nesmějí rozbít:
//  1. Oprávnění a tarif rozhodují JAKO PRVNÍ. Pohled, na který role nemá právo,
//     není v nabídce nikdy, ať `nav_config` říká cokoli (`smiPohled`).
//  2. Skrytí je jen PREFERENCE, ne bezpečnostní vrstva. Skrytý pohled zůstává
//     dostupný přes odkaz (?view=), widget i oznámení; layout v tom případě
//     ukáže štítek „Skrytá sekce". `BezOpravneni` se ukazuje jen při chybějícím právu.
//  3. Nejde skrýt Přehled (`NEUKRYVATELNE`): člověk by neměl kam se vrátit.
//  4. Skrytí neodebírá oprávnění ani widgety na ploše.
//  5. Neznámé id (uložené starší verzí aplikace) se tiše ignoruje.
//  6. Bez `nav_config` (null, sloupec ještě není) je výsledek přesně dnešní navigace.
//
// Přejmenování je OBSAH PODNIKU, jako názvy rolí: mapa jazyk → text. Chybí-li text
// pro jazyk uživatele, ukáže se přeložený VÝCHOZÍ název, ne text v jiném jazyce
// (Němec uvidí „Kassenabschluss", ne českou „Denní odvod" z nastavení českého majitele).

import { cistyJazyk, type Jazyk } from './i18n/config.ts';

export type Rozhrani = 'vedeni' | 'zamestnanec';

export interface PolozkaNav { id: string; label: string; icon: string; short?: string }
export interface SekceNav { id: string; title: string | null; items: PolozkaNav[] }

interface VychoziSekce { id: string; title: string | null; ids: string[] }
interface VychoziNav { polozky: PolozkaNav[]; sekce: VychoziSekce[]; dok: string[] }

/** Česky; kontext `nav` ve slovníku (`Sklad|nav`), protože „Sklad" jinde znamená i jiné věci. */
export const VYCHOZI_NAV: Record<Rozhrani, VychoziNav> = {
  vedeni: {
    polozky: [
      { id: 'overview', label: 'Přehled', icon: 'overview' },
      { id: 'shifts', label: 'Rozvrh', icon: 'calendar' },
      { id: 'inventory', label: 'Sklad', icon: 'box' },
      { id: 'recipes', label: 'Receptury', icon: 'clipboard' },
      { id: 'procedures', label: 'Postupy', icon: 'clipboard' },
      { id: 'tasks', label: 'Úkoly', icon: 'check' },
      { id: 'chat', label: 'Chat', icon: 'chat' },
      { id: 'guides', label: 'Návody', icon: 'book' },
      { id: 'planning', label: 'Plánování', icon: 'kanban' },
      { id: 'reports', label: 'Uzávěrky', icon: 'trend' },
      // Pokladna: zdroj tržeb a nastavení Terminálu (otevře Nastavení → Pokladna). Jen terminal.nastavit / pokladna.stav.
      { id: 'pokladna', label: 'Pokladna', icon: 'receipt' },
      { id: 'finance', label: 'Finance', icon: 'coins' },
      // Podklady pro účetní (ZIP s tabulkami a fotkami, odkaz, měsíční e-mail) — jen finance.exportovat.
      { id: 'ucetni', label: 'Pro účetní', icon: 'receipt' },
      // Kolo 6 (Martin 2026-12-23: dlaždice vidí i mimo směnu, jen zamčená — viz lib/terminalMobilPravidla.ts):
      // Terminál z vlastního mobilu dřív měl nárok jen zaměstnanec; vedení ho vidělo vždycky, i na směně,
      // protože tahle položka v jeho navigaci vůbec nebyla. Vlastní route /employer/terminal, jako u zaměstnance.
      { id: 'terminal', label: 'Terminál', icon: 'coins' },
      { id: 'suggestions', label: 'Nápady', icon: 'bulb' },
      { id: 'attendance', label: 'Docházka', icon: 'clock' },
      { id: 'my-shifts', label: 'Moje směny', icon: 'swap' },
      { id: 'rewards', label: 'Odměny', icon: 'award' },
    ],
    sekce: [
      { id: 'prehled', title: null, ids: ['overview'] },
      { id: 'smeny', title: 'Směny', ids: ['shifts', 'my-shifts', 'attendance'] },
      { id: 'kasa', title: 'Kasa & sklad', ids: ['reports', 'pokladna', 'finance', 'ucetni', 'terminal', 'inventory', 'recipes'] },
      { id: 'prace', title: 'Práce', ids: ['tasks', 'procedures', 'planning'] },
      { id: 'tym', title: 'Tým', ids: ['rewards', 'chat', 'guides', 'suggestions'] },
    ],
    dok: ['overview', 'shifts', 'inventory', 'chat'],
  },
  zamestnanec: {
    polozky: [
      // Krátké štítky (`short`) jsou pro dok: pět položek + Více se musí vejít na 320 px
      // i v němčině a polštině, kde je „Uzávěrka" „Kassenabschluss" a „Zamknięcie kasy".
      { id: 'home', label: 'Přehled', icon: 'overview', short: 'Domů' },
      { id: 'my-shifts', label: 'Moje směny', icon: 'calendar', short: 'Směny' },
      { id: 'procedures', label: 'Postupy', icon: 'clipboard' },
      // Kolo 7: „a volno" — žádost o volno je na téže stránce (tlačítko v hlavičce) a název o ní dřív mlčel.
      // V doku (když si ho tam podnik dá) by se celý název na 320 px nevešel — tam „Dostupnost".
      { id: 'availability', label: 'Dostupnost a volno', icon: 'swap', short: 'Dostupnost' },
      { id: 'inventory', label: 'Sklad', icon: 'box' },
      // Kolo 5: receptury i pro zaměstnance (jen s receptury.zobrazit — smiPohled je jinak schová).
      { id: 'recipes', label: 'Receptury', icon: 'clipboard' },
      // „Udělat kasu“ = uzávěrka; v doku kratší slovo, název stránky zůstává Uzávěrka.
      { id: 'closing', label: 'Uzávěrka', icon: 'trend', short: 'Kasa' },
      // Kolo 5: Terminál z vlastního mobilu — nárok má každý na směně (žádné oprávnění
      // tuhle položku neskrývá, viz lib/terminalMobilPravidla.ts); vlastní route
      // /employee/terminal mimo tenhle SPA shell, proto zvláštní přesměrování v EmployeeLayout.
      { id: 'terminal', label: 'Terminál', icon: 'coins', short: 'Terminál' },
      { id: 'tasks', label: 'Úkoly', icon: 'check' },
      { id: 'rewards', label: 'Odměny', icon: 'award' },
      { id: 'chat', label: 'Chat', icon: 'chat' },
      { id: 'guides', label: 'Návody', icon: 'book' },
      { id: 'suggestions', label: 'Nápady', icon: 'bulb' },
    ],
    sekce: [
      { id: 'prehled', title: null, ids: ['home'] },
      { id: 'smeny', title: 'Směny', ids: ['my-shifts', 'availability'] },
      { id: 'prace', title: 'Práce', ids: ['closing', 'terminal', 'inventory', 'recipes', 'tasks', 'procedures'] },
      { id: 'tym', title: 'Tým', ids: ['rewards', 'chat', 'guides', 'suggestions'] },
    ],
    // Audit kola 6 (Z16): denní věci baristy — úkoly a uzávěrka — byly za „Více" (odškrtnout
    // úkol = Více → Úkoly → checkbox). Sklad a chat jsou v listu Více (chat tam nese odznak
    // nepřečtených, stejně jako dřív v doku); podnik si dok v Nastavení přeskládá.
    dok: ['home', 'my-shifts', 'terminal', 'tasks', 'closing'],
  },
};

/** Vždy vidět: bez Přehledu by člověk neměl kam se vrátit. */
export const NEUKRYVATELNE: Record<Rozhrani, readonly string[]> = { vedeni: ['overview'], zamestnanec: ['home'] };
/** Kolik položek unese dok vedle „Více". Zaměstnanec má pět: k denní čtveřici (Domů, Směny, Úkoly, Kasa)
 *  přibyl Terminál (Martin 2026-12-22: „v rychlém hotbaru"), Kasu přitom nesmí vytlačit. */
export const MAX_DOK: Record<Rozhrani, number> = { vedeni: 4, zamestnanec: 5 };
const MAX_NAZEV = 30;
const MAX_SEKCI = 8;

/** Všechny české texty navigace (štítky i nadpisy skupin), pro kontrolu slovníků. */
export const NAV_TEXTY: string[] = Array.from(new Set(
  (Object.values(VYCHOZI_NAV) as VychoziNav[]).flatMap(n => [
    ...n.polozky.map(p => p.label),
    ...n.polozky.flatMap(p => (p.short ? [p.short] : [])),
    ...n.sekce.flatMap(s => (s.title ? [s.title] : [])),
  ]),
));

// ---------------------------------------------------------------------------
// Uložená konfigurace

type JazykovaMapa = Record<string, string>;

export interface NavSekceKonfig { id: string; nazev: JazykovaMapa | null; ids: string[] }
export interface NavRozhraniKonfig {
  skryte: string[];
  /** Pořadí spodního docku (nejvýš MAX_DOK); null = výchozí. */
  dok: string[] | null;
  /** Vlastní skupiny a jejich pořadí; null = výchozí skupiny. */
  sekce: NavSekceKonfig[] | null;
  prejmenovat: Record<string, JazykovaMapa>;
}
export interface NavKonfig { v: 1; vedeni: NavRozhraniKonfig; zamestnanec: NavRozhraniKonfig }

export const PRAZDNE_ROZHRANI: NavRozhraniKonfig = { skryte: [], dok: null, sekce: null, prejmenovat: {} };

const idsRozhrani = (r: Rozhrani) => new Set(VYCHOZI_NAV[r].polozky.map(p => p.id));

function cistiText(v: unknown, max: number): string {
  // Řídicí znaky pryč (nový řádek v názvu položky nabídky nemá smysl), mezery sloučit.
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cistaMapa(raw: unknown, max: number): JazykovaMapa | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: JazykovaMapa = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const j = cistyJazyk(k);
    const t = cistiText(v, max);
    if (j && t) out[j] = t;
  }
  return Object.keys(out).length ? out : null;
}

function cistaRozhrani(raw: unknown, r: Rozhrani): NavRozhraniKonfig {
  const zname = idsRozhrani(r);
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const jenZnama = (v: unknown, strop: number): string[] => {
    const out: string[] = [];
    if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && zname.has(x) && !out.includes(x)) out.push(x);
    return out.slice(0, strop);
  };
  const skryte = jenZnama(o.skryte, 50).filter(id => !NEUKRYVATELNE[r].includes(id));
  const dok = Array.isArray(o.dok) ? jenZnama(o.dok, MAX_DOK[r]) : null;
  let sekce: NavSekceKonfig[] | null = null;
  if (Array.isArray(o.sekce)) {
    const videne = new Set<string>();
    const tmp: NavSekceKonfig[] = [];
    for (const s of o.sekce.slice(0, MAX_SEKCI)) {
      if (!s || typeof s !== 'object') continue;
      const id = cistiText((s as any).id, 24).toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (!id || tmp.some(t => t.id === id)) continue;
      // Položka patří nejvýš jedné skupině (první vyhrává).
      const ids = jenZnama((s as any).ids, 40).filter(x => !videne.has(x));
      ids.forEach(x => videne.add(x));
      tmp.push({ id, nazev: cistaMapa((s as any).nazev, MAX_NAZEV), ids });
    }
    sekce = tmp.length ? tmp : null;
  }
  const prejmenovat: Record<string, JazykovaMapa> = {};
  if (o.prejmenovat && typeof o.prejmenovat === 'object' && !Array.isArray(o.prejmenovat)) {
    for (const [id, mapa] of Object.entries(o.prejmenovat as Record<string, unknown>)) {
      if (!zname.has(id)) continue;
      const m = cistaMapa(mapa, MAX_NAZEV);
      if (m) prejmenovat[id] = m;
    }
  }
  return { skryte, dok, sekce, prejmenovat };
}

/**
 * Cokoli z databáze nebo z těla požadavku → bezpečná konfigurace, nebo null
 * (nic nenastaveno = výchozí navigace). Nikdy nevyhazuje; neznámá id zahazuje.
 */
export function normalizujNavKonfig(raw: unknown): NavKonfig | null {
  let v: unknown = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const k: NavKonfig = { v: 1, vedeni: cistaRozhrani(o.vedeni, 'vedeni'), zamestnanec: cistaRozhrani(o.zamestnanec, 'zamestnanec') };
  return jeVychoziKonfig(k) ? null : k;
}

export function jeVychoziRozhrani(r: NavRozhraniKonfig | null | undefined): boolean {
  return !r || (r.skryte.length === 0 && r.dok === null && r.sekce === null && Object.keys(r.prejmenovat).length === 0);
}

export function jeVychoziKonfig(k: NavKonfig | null | undefined): boolean {
  return !k || (jeVychoziRozhrani(k.vedeni) && jeVychoziRozhrani(k.zamestnanec));
}

// ---------------------------------------------------------------------------
// Skládání

export interface SlozenaNavigace {
  sekce: SekceNav[];
  dok: PolozkaNav[];
  /** Všechny viditelné položky v pořadí skupin. */
  vse: PolozkaNav[];
  /** Položky, na které člověk má právo, ale podnik je skryl (pro štítek „Skrytá sekce"). */
  skryte: PolozkaNav[];
}

export interface SlozArg {
  rozhrani: Rozhrani;
  /** Oprávnění a tarif. Rozhoduje první: co sem neprojde, není v nabídce vůbec. */
  smiPohled: (id: string) => boolean;
  nastaveni?: NavKonfig | null;
  jazyk: Jazyk;
  /** Přeložený výchozí název (štítek položky nebo nadpis skupiny); bez něj česky. */
  nazev?: (cs: string) => string;
}

export function slozNavigaci({ rozhrani, smiPohled, nastaveni, jazyk, nazev }: SlozArg): SlozenaNavigace {
  const vych = VYCHOZI_NAV[rozhrani];
  const kfg = nastaveni ? (rozhrani === 'vedeni' ? nastaveni.vedeni : nastaveni.zamestnanec) : null;
  const preloz = nazev ?? ((cs: string) => cs);
  const nezkryte = NEUKRYVATELNE[rozhrani];

  // 1. Oprávnění (a tarif) jako první.
  const povolene = vych.polozky.filter(p => smiPohled(p.id));
  // 2. Skrytí: jen preference, přehled nejde skrýt.
  const skrytaId = new Set((kfg?.skryte ?? []).filter(id => !nezkryte.includes(id)));
  const videne = povolene.filter(p => !skrytaId.has(p.id));
  const videneId = new Set(videne.map(p => p.id));
  const popis = new Map(vych.polozky.map(p => [p.id, p]));

  // 3. Přejmenování; jazyk uživatele, jinak přeložený výchozí název.
  const hotova = (p: PolozkaNav): PolozkaNav => {
    const vlastni = kfg?.prejmenovat[p.id]?.[jazyk];
    const label = vlastni || preloz(p.label);
    return { ...p, label, ...(p.short ? { short: vlastni ? undefined : preloz(p.short) } : {}) };
  };

  // 4. Skupiny: vlastní (z nastavení) nebo výchozí. Položka, kterou vlastní skupiny
  //    nezmiňují (přibyla po uložení), se vrátí do své výchozí skupiny, jinak na konec.
  const zdroj: { id: string; title: string | null; nazev: JazykovaMapa | null; ids: string[] }[] =
    kfg?.sekce ? kfg.sekce.map(s => ({ id: s.id, title: vychoziTitul(vych.sekce, s.id), nazev: s.nazev, ids: [...s.ids] }))
               : vych.sekce.map(s => ({ id: s.id, title: s.title, nazev: null, ids: [...s.ids] }));
  if (kfg?.sekce) {
    const umistene = new Set(zdroj.flatMap(s => s.ids));
    for (const p of vych.polozky) {
      if (umistene.has(p.id)) continue;
      const vychozi = vych.sekce.find(s => s.ids.includes(p.id));
      const cil = (vychozi && zdroj.find(s => s.id === vychozi.id)) ?? zdroj[zdroj.length - 1];
      if (cil) cil.ids.push(p.id); else zdroj.push({ id: vychozi?.id ?? 'dalsi', title: vychozi?.title ?? null, nazev: null, ids: [p.id] });
    }
  }
  const sekce: SekceNav[] = zdroj
    .map(s => ({
      id: s.id,
      title: s.nazev?.[jazyk] ?? (s.title ? preloz(s.title) : null),
      items: s.ids.filter(id => videneId.has(id)).map(id => hotova(popis.get(id)!)),
    }))
    .filter(s => s.items.length > 0);

  // 5. Dok. Bez konfigurace přesně dnešní chování (výchozí čtyři, co člověk smí).
  //    S konfigurací se chybějící místa (skrytý pohled) doplní z výchozích, a pak z ostatních.
  let dokIds = (kfg?.dok ?? vych.dok).filter((id, i, a) => videneId.has(id) && a.indexOf(id) === i).slice(0, MAX_DOK[rozhrani]);
  if (kfg && !jeVychoziRozhrani(kfg)) {
    for (const id of [...vych.dok, ...vych.polozky.map(p => p.id)]) {
      if (dokIds.length >= MAX_DOK[rozhrani]) break;
      if (videneId.has(id) && !dokIds.includes(id)) dokIds.push(id);
    }
  }
  dokIds = dokIds.slice(0, MAX_DOK[rozhrani]);

  const vse = sekce.flatMap(s => s.items);
  const dok = dokIds.map(id => vse.find(p => p.id === id)).filter((p): p is PolozkaNav => !!p);
  const skryte = povolene.filter(p => skrytaId.has(p.id)).map(hotova);
  return { sekce, dok, vse, skryte };
}

function vychoziTitul(sekce: VychoziSekce[], id: string): string | null {
  return sekce.find(s => s.id === id)?.title ?? null;
}

// ---------------------------------------------------------------------------
// Adresa obrazovky (kolo 8)
//
// Každý pohled má adresu `?view=…&arg=…`, otevřené okno k ní přidá `&okno=1`.
// Layouty zapisují přechody do historie prohlížeče (history.pushState) a Zpět
// (gesto na telefonu, tlačítko prohlížeče) vrací o pohled dřív místo opuštění
// aplikace; odkaz na obrazovku jde poslat. Tady je jen čistá práce s query
// stringem — bez `window`, ať se dá proměřit testem.

export interface StavAdresy {
  view: string | null;
  arg: string | null;
  /** `&okno=1`: v adrese je otevřené okno (záznam historie patří oknu, ne pohledu). */
  okno: boolean;
}

/** Parametry, které říkají, CO je otevřené; při zápisu nového pohledu se přepisují. */
const PARAMETRY_POHLEDU = ['view', 'arg', 'tab', 'guide', 'billing', 'okno', 'mode'];

const paramy = (search: string) => new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);

/**
 * Rozebere query string. Starší odkazy nesou argument pod jiným jménem —
 * `?view=settings&tab=billing`, `?view=guides&guide=12`, návrat ze Stripe
 * `?view=settings&billing=success` — ty se čtou jako `arg`, ať je jedna cesta.
 */
export function rozeberAdresu(search: string): StavAdresy {
  const q = paramy(search);
  const view = (q.get('view') ?? '').trim() || null;
  let arg = (q.get('arg') ?? '').trim() || null;
  if (!arg) {
    const tab = (q.get('tab') ?? '').trim();
    const guide = (q.get('guide') ?? '').trim();
    if (view === 'settings' && tab) arg = tab;
    else if (view === 'settings' && q.get('billing')) arg = 'billing';
    else if (view === 'guides' && /^\d+$/.test(guide)) arg = guide;
  }
  return { view, arg, okno: q.get('okno') === '1' };
}

/**
 * Query string pro pohled (`?view=finance&arg=…`): parametry pohledu se přepíšou,
 * ostatní (`scena`, `role` v ukázce) zůstanou. `mode` se zahazuje — pohled
 * administrace sám říká, že jde o plný režim. Prázdný výsledek = bez otazníku.
 */
export function adresaPohledu(search: string, view: string, arg?: string | null): string {
  const q = paramy(search);
  for (const k of PARAMETRY_POHLEDU) q.delete(k);
  q.set('view', view);
  if (arg) q.set('arg', arg);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Táž adresa s otevřeným (`&okno=1`) nebo zavřeným oknem. */
export function adresaOkna(search: string, otevreno: boolean): string {
  const q = paramy(search);
  if (otevreno) q.set('okno', '1'); else q.delete('okno');
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Tentýž pohled se stejným argumentem (prázdný a chybějící argument jsou totéž). */
export function stejnyPohled(a: { view: string | null; arg?: string | null }, b: { view: string | null; arg?: string | null }): boolean {
  return a.view === b.view && (a.arg || null) === (b.arg || null);
}

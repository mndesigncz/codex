'use client';

// Sklad (vedení) — plocha s widgety a položky skladu jako hlavní nástroj
// (kolo 69, balík B3, spec §6.2).
//
// Do kola 68 byly nad seznamem natvrdo až čtyři tónované karty (chybějící
// údaje, návrhy od týmu, souhrn „kriticky/dochází", K výrobě) a panel
// objednávek; hlášení od týmu a inventura se schovávaly v menu. Všechno
// z jednoho velkého načtení a všechno bez ohledu na oprávnění. Bloky jsou teď
// widgety (components/widgety/oblasti/sklad.tsx), každý se svým dotazem za
// svým oprávněním; kdo je nechce, odebere je. Tady zůstaly položky skladu
// s hledáním, kategoriemi, řazením, hromadnými úpravami a okna, která s nimi
// pracují (položka, nákupní seznam, kategorie, dodavatelé, inventura).
//
// Položky se berou přes useDataWidgetu: widget, který schválí návrh nebo
// přijme objednávku, obnoví tutéž URL a seznam se srovná sám (a na stránku
// je to jeden dotaz na /api/inventory, ne tři). Kroky ± se dál ukládají
// optimisticky do místního stavu, ten se s další odpovědí serveru přepíše.
//
// Widgety s nástrojem mluví událostmi (lib/skladPrehled.ts): „Objednat"
// v Nákupním seznamu otevře okno nákupu, řádek v Surovinách bez ceny
// otevře úpravu položky. Z jiné stránky žádost počká v sessionStorage.

import { useState, useEffect, useMemo, useRef, useCallback, type ReactNode } from 'react';
import { Icon } from '../Icons';
import {
  Button, Card, Chip, EmptyState, ErrorState, Field, ListRow, Menu, Modal, Rada, SearchField, Segmented, Skeleton, Toast,
  BulkBar, SelectBox, Avatar, SwitchRow, PoleCisla, type MenuItem,
} from '../ui';
import CategoryStockView from '../inventory/CategoryStockView';
import {
  normalizeCategoryPackaging, normalizeScale, stockStatus, thresholdUnitLabel,
  formatStock, totalContent, fmtAmount, itemContentUnit,
  CONTENT_UNITS, type ScaleStep, type CategoryPackaging,
} from '@/lib/packaging';
import ConsumeControl from '../inventory/ConsumeControl';
import PoleMnozstvi from '../inventory/PoleMnozstvi';
import { VolbaDil, VolbaRadek } from '../ui/Volby';
import SkladZalozky from '../inventory/SkladZalozky';
import { vyznamCeny, jednotkaSnesDesetiny } from '@/lib/jednotky';
import { NABIDKA_JEDNOTEK, jeZNabidky, vedeniPolozky, celkemObsahu } from '@/lib/mnozstvi';
import { pocetDoPole } from '@/lib/inventura';
import {
  buildTree, flattenTree, scopeIds, pathOfId, childrenOfId, possibleParents,
  packagingSourceOf, ancestryOfId, findById, matcher, type TreeNode,
} from '@/lib/categoryTree';
import CategoryNav from '../inventory/CategoryNav';
import { type ItemDefaults, DEFAULT_FIELDS, mergeDefaults, hasDefaults } from '@/lib/itemDefaults';
import StocktakeModal from '../inventory/Stocktake';
import NakupniSeznamOkno, { type RadekSeznamu } from './NakupniSeznamOkno';
import DodavateleOkno from '../inventory/DodavateleOkno';
import ItemRecipeLinks from '../inventory/ItemRecipeLinks';
import ProductionRecipe from '../inventory/ProductionRecipe';
import { Poznamky } from '../Poznamky';
import { useMoney, usePrice, useSymbol } from '../CurrencyProvider';
import { okJson } from '@/lib/api';
import { openPrint, esc } from '@/lib/printDoc';
import { obsahujeNekde } from '@/lib/hledani';
import { cenaDoPole, cenaZFormulare } from '@/lib/cena';
import { pocetZPole } from '@/lib/inventura';
import { kObjednani, objednanePolozky, type ObjednavkaNakupu } from '@/lib/nakupSeznam';
import { PlochaWidgetu } from '../widgety/PlochaWidgetu';
import { obnovDataWidgetu, useDataWidgetu } from '../widgety/useDataWidgetu';
import { useSmi } from '../widgety/NavigaceKontext';
import { useOpravneni } from '../role/useOpravneni';
import {
  KLIC_NAKUP, KLIC_UPRAVIT, UDALOST_NAKUP, UDALOST_UPRAVIT, hodnotaZasob, navrhMnozstvi,
} from '@/lib/skladPrehled';
import { useT, type PrekladFn } from '@/lib/i18n/client';
import { useLocale } from './jazyk';
import { rozborSkladArg } from '@/lib/skladPredani';
import { KLIC_HLASENI, UDALOST_HLASENI } from '../widgety/oblasti/sklad';
import { useJeTelefon } from '@/lib/useJeTelefon';

const URL_SKLAD = '/api/inventory';
const URL_FORMAT = '/api/inventory/format';
const URL_KATEGORIE = '/api/inventory/categories';



interface Item {
  id: number;
  name: string;
  category: string;
  categoryId?: number | null;
  quantity: number;
  minQuantity: number;
  criticalQuantity: number;
  maxQuantity: number;
  unit: string;
  supplier?: string;
  supplierUrl?: string;
  unitCost?: number | null;
  packageSize?: number | null;
  openAmount?: number | null;
  contentUnit?: string | null;
  brand?: string | null;
  description?: string | null;
  archived?: boolean;
  hideFromOverview?: boolean;
  highlight?: string | null;
  approved?: boolean;
  submittedBy?: number | null;
  updatedAt?: string;
  updatedByName?: string;
  madeInHouse?: boolean;
  batchYield?: number | null;
  productionLabel?: string | null;
  /** koupit kvůli výrobě těchhle vlastních produktů */
  buyFor?: { itemId: number; name: string; amount: number | null }[];
}

interface Category {
  id: number;
  name: string;
  position: number;
  parentId?: number | null;
  defaults?: ItemDefaults;
  tracksOpen?: boolean;
  thresholdUnit?: 'package' | 'content';
  contentUnit?: string | null;
  defaultPackageSize?: number | null;
  scale?: any;
  hideFromOverview?: boolean;
  /** Kategorie zdrojového podniku organizace (kolo 60) — jen ke čtení. */
  zOrganizace?: boolean;
  /** Naše kategorie, kterou vidí i ostatní podniky organizace. */
  sdileno?: boolean;
  /** Název podniku, který cizí kategorii spravuje. */
  spravuje?: string | null;
}

type SortKey = 'name' | 'qtyAsc' | 'qtyDesc' | 'status' | 'updated';
type View = 'list' | 'grid';

// Výchozí kategorie musí dávat smysl kavárně, restauraci i čajovně —
// proto obecné skupiny, ne konkrétní sortiment.
const inputClass = 'field';
/** Číslo z pole, které snese i desetinnou čárku. V poli type="number"
 *  se „0,7" zahodí na prázdno — a velikost balení pak tiše zmizí. */
const dec = (v: string | number) => Number(String(v).replace(',', '.')) || 0;

const emptyForm = { name: '', categoryId: null as number | null, quantity: '0', minQuantity: '5', criticalQuantity: '2', maxQuantity: '50', unit: 'ks', supplier: '', supplierUrl: '', unitCost: '', brand: '', description: '', packageSize: '', contentUnit: '', openAmount: '', portions: [] as { name: string; amount: string }[], archived: false, hideFromOverview: false, highlight: '' };

// Popisky řazení slovy — šipky ↑↓ a „A→Z" v textu nahrazovaly ikonu (DP §6.8).
const razeni = (t: PrekladFn): { key: SortKey; label: string }[] => [
  { key: 'name', label: t('Podle názvu') },
  { key: 'qtyAsc', label: t('Od nejmenšího množství') },
  { key: 'qtyDesc', label: t('Od největšího množství') },
  { key: 'status', label: t('Podle stavu') },
  { key: 'updated', label: t('Naposledy upraveno') },
];

// Packaged categories decide what the thresholds are counted in, so the status
// always comes from the same helper the stock view and the server alert use.
type PackagingLookup = (item: { category?: string; categoryId?: number | null }) => CategoryPackaging | null;

function statusOf(i: Item, pk?: PackagingLookup): 'ok' | 'low' | 'critical' {
  return stockStatus(i as any, pk ? pk(i) : null);
}
const statusRank = { critical: 0, low: 1, ok: 2 } as const;
const STAV_CHIP: Record<'ok' | 'low' | 'critical', 'ok' | 'wait' | 'bad'> = { ok: 'ok', low: 'wait', critical: 'bad' };

// Návrh množství k objednání je jeden pro nástroj i widget Nákupní seznam
// (lib/skladPrehled.ts navrhMnozstvi) — dřív si ho počítal každý sám.
const suggestedAmount = (i: Item): number => navrhMnozstvi(i);

function relTime(iso: string | undefined, t: PrekladFn, loc: string) {
  if (!iso) return '';
  const d = new Date(iso).getTime();
  if (isNaN(d)) return '';
  const diff = Date.now() - d;
  const min = Math.round(diff / 60000);
  if (min < 1) return t('právě teď');
  if (min < 60) return t('před {n} min', { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return t('před {n} h', { n: h });
  const days = Math.round(h / 24);
  if (days < 30) return t('před {n} d', { n: days });
  return new Date(iso).toLocaleDateString(loc, { day: 'numeric', month: 'numeric' });
}

/** Potvrzení nevratné akce — místo confirm() (DP §3.10, audit: 8× confirm v tomhle souboru). */
interface Potvrzeni { titulek: string; text: string; akce: string; provest: () => Promise<void> | void }

function OknoPotvrzeni({ p, onZavrit }: { p: Potvrzeni; onZavrit: () => void }) {
  const t = useT('sprava');
  const [pracuji, setPracuji] = useState(false);
  return (
    <Modal open onClose={onZavrit} size="sm" title={p.titulek}
      footer={<>
        <Button variant="secondary" onClick={onZavrit}>{t('Zrušit')}</Button>
        <Button variant="danger-solid" loading={pracuji} onClick={async () => {
          setPracuji(true);
          try { await p.provest(); } finally { setPracuji(false); onZavrit(); }
        }}>{p.akce}</Button>
      </>}>
      <p className="t-meta">{p.text}</p>
    </Modal>
  );
}

export default function Inventory({ initialCategory, predaniN = 0, onNavigate }: {
  user?: any; initialCategory?: string; predaniN?: number; onNavigate?: (view: string, arg?: string) => void;
}) {
  const loc = useLocale();
  const t = useT('sprava');
  const smi = useSmi();
  // Položky a kategorie přes sdílenou mezipaměť widgetů (viz hlavička souboru).
  const objednavkyNakupu = useDataWidgetu<ObjednavkaNakupu[]>('/api/orders', raw => (Array.isArray(raw?.orders) ? raw.orders : []));
  const sklad = useDataWidgetu<Item[]>(URL_SKLAD, raw => (Array.isArray(raw) ? raw : []));
  const katData = useDataWidgetu<Category[]>(URL_KATEGORIE, raw => (Array.isArray(raw) ? raw : []));
  const [items, setItems] = useState<Item[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  useEffect(() => { if (sklad.data) setItems(sklad.data); }, [sklad.data]);
  useEffect(() => { if (katData.data) setCategories(katData.data); }, [katData.data]);
  const loading = sklad.data == null && !sklad.error;
  // Which category is open, by id. Names may repeat across branches, ids never do.
  const [catId, setCatId] = useState<number | null>(null);
  // A label used by items whose category was deleted; browsed on its own.
  const [orphanCat, setOrphanCat] = useState<string | null>(null);
  // A quick-access tile still points at a category by name; resolve it once the
  // categories are loaded. An ambiguous name resolves to the first match.
  // `initialCategory` je argument z widgetu: jméno kategorie a/nebo `stav:dochazi` (lib/skladPredani.ts).
  const predani = useMemo(() => rozborSkladArg(initialCategory), [initialCategory]);
  useEffect(() => {
    if (!predani.kategorie || categories.length === 0) return;
    const hit = categories.find(c => c.name === predani.kategorie);
    if (hit) { setCatId(hit.id); setOrphanCat(null); }
    else { setOrphanCat(predani.kategorie); setCatId(null); }
  }, [predani.kategorie, categories]);
  // Filtr „Dochází" se z widgetu zapne při každém příchodu (`predaniN`), i když je argument stejný jako minule.
  const [jenDochazi, setJenDochazi] = useState(predani.jenDochazi);
  useEffect(() => { if (initialCategory != null) setJenDochazi(predani.jenDochazi); }, [predani.jenDochazi, initialCategory, predaniN]);

  const current = findById(categories, catId) ?? null;
  const catLabel = orphanCat ?? (current ? current.name : '');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>('name');
  // Výchozí je seznam v jedné kartě (DP §3.6); karty na položku jsou volitelný pohled.
  const [view, setView] = useState<View>('list');
  const [showForm, setShowForm] = useState(false);
  const [showCats, setShowCats] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [form, setForm] = useState(emptyForm);
  // „Jiná…" jednotka (lahev, krabička) má textové pole; pilulky nabízejí ks, balení, l, kg, g, ml.
  const [jinaJednotka, setJinaJednotka] = useState(false);
  // „Další nastavení" (hlídání zásob, cena, díly, zobrazení, výroba, kasa) je sbalené —
  // nejdřív co to je a v čem se počítá (zadání kola 82). Rozbalí se samo, když sem
  // člověk přijde kvůli chybějící ceně nebo z receptury.
  const [dalsi, setDalsi] = useState(false);
  // Formulář položky (kolo 2 štafety): výběr kategorie je sbalený do jednoho pole, obsah balení se nabízí
  // jen tam, kde dává smysl, a chyby jsou česky u pole, kterého se týkají (N8, N9, N29).
  const [katOtevrena, setKatOtevrena] = useState(false);
  const [baleniOtevrene, setBaleniOtevrene] = useState(false);
  const [chybaNazvu, setChybaNazvu] = useState('');
  const chybaRef = useRef<HTMLParagraphElement | null>(null);
  // Právě uložená položka se v seznamu krátce podbarví a seznam k ní dojede (N29: dřív skočil nahoru).
  const [zvyraznena, setZvyraznena] = useState<number | null>(null);
  // Množství a prahy jsou v databázi INTEGER, dokud se sloupce nepřevedou na NUMERIC;
  // desetiny (2,5 kg) se nabídnou jen tam, kde je sloupec unese, a jen u kg / l
  // (g, ml a kusy zůstávají celé).
  const sloupce = useDataWidgetu<{ mnozstvi: boolean; prahy: boolean }>(URL_FORMAT, raw => ({ mnozstvi: raw?.mnozstvi === true, prahy: raw?.prahy === true }));
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState('');
  /** Pole, kvůli kterému uložení neprošlo (N65): označí se, sbalená sekce se rozbalí a kurzor jde do něj. */
  const [vadnePole, setVadnePole] = useState<string | null>(null);
  const naVadnePole = (id: string, veSbalene: boolean) => {
    setVadnePole(id);
    if (veSbalene) setDalsi(true);
    // Sbalená sekce se vykreslí až v dalším průchodu.
    setTimeout(() => { const el = document.getElementById(id); el?.focus(); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 60);
  };
  const money = useMoney();
  const symbol = useSymbol();
  const [newCatInline, setNewCatInline] = useState('');
  // Which parent a category created from inside the item form goes under.
  const [inlineParent, setInlineParent] = useState('');
  const [addingCat, setAddingCat] = useState(false);
  const [showShopping, setShowShopping] = useState(false);
  // Jen dodavatel z widgetu Nákupní seznam (nastavení widgetu) — okno ukáže jeho skupinu.
  const [shoppingSupplier, setShoppingSupplier] = useState<string | null>(null);
  // Reports employees filed via "Nahlásit chybějící" on the tablet/phone.
  const [reports, setReports] = useState<any[]>([]);
  const [showReports, setShowReports] = useState(false);
  const [showStocktake, setShowStocktake] = useState(false);
  // Supplier entities — the address an order can actually be sent to.
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [showSuppliers, setShowSuppliers] = useState(false);
  // Movement history of the item being edited — who changed the stock and when.
  const [itemLog, setItemLog] = useState<any[]>([]);
  const [logOpen, setLogOpen] = useState(false);
  // Items carried from an employee report straight into the shopping list.
  const [shoppingExtra, setShoppingExtra] = useState<Item[]>([]);
  // Parked items live behind a toggle so they can't clutter the active stock.
  const [showArchived, setShowArchived] = useState(false);
  // Bulk editing: a selection mode with a bar of actions for what is ticked.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [showBulk, setShowBulk] = useState(false);
  const [potvrzeni, setPotvrzeni] = useState<Potvrzeni | null>(null);
  // Lišta nástroje má dvě podoby a ŽÁDNÁ z nich při posunu nemění výšku
  // v toku stránky. Plná (hledání, Seznam/Karty, mřížka kategorií) leží v toku
  // a nelepí se. Kompaktní (hledání + dvě ikony + pás kategorií) se ukáže
  // jako plovoucí vrstva nad obsahem, až plná odjede nad horní hranu
  // posuvné oblasti — v obalu výšky 0, takže nic neposune.
  //
  // Dřív jedna přilepená lišta při přilepení zmizela o ~300 px (mřížka →
  // pás): obsah pod prstem poskočil, hlídač se na hraně přepínal tam a zpět
  // a posun se „sekal a nechtěl pustit". A „nevidím značku" se bralo jako
  // „přilepeno", takže na počítači, kde nástroj začíná pod widgety mimo
  // obrazovku, se lišta sbalila hned bez posunu.
  //
  // Hlídač se zapíná, když plná lišta vznikne (callback ref) — na ploše
  // widgetů přijde nástroj až s rozložením (kolo 69). Kořen je posuvný
  // <main> layoutu, ne okno: jen tak jde poznat „odjela nahoru".
  const telefon = useJeTelefon();
  const seznamRef = useRef<HTMLDivElement | null>(null);
  const [plovouci, setPlovouci] = useState(false);
  const [plnaListaEl, setPlnaListaEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!plnaListaEl || typeof IntersectionObserver === 'undefined') return;
    const koren = plnaListaEl.closest('main');
    const io = new IntersectionObserver(([e]) => {
      const horni = e.rootBounds?.top ?? 0;
      // Plovoucí jen když lišta NENÍ vidět a je NAD horní hranou (ne pod
      // spodní — to je stav „ještě jsem k ní nedojel").
      setPlovouci(!e.isIntersecting && e.boundingClientRect.bottom <= horni + 1);
    }, { root: koren, threshold: 0 });
    io.observe(plnaListaEl);
    return () => { io.disconnect(); setPlovouci(false); };
  }, [plnaListaEl]);
  // Potvrzení akce jako Toast (DP §3.17) místo ručně limetkového boxu na stránce.
  const [notice, setNotice] = useState<{ text: string; ton?: 'bad' } | null>(null);
  const showNotice = (text: string, ton?: 'bad') => setNotice({ text, ton });

  // Oprávnění nástroje (katalog kola 67). Server hlídá každý zápis sám; tady
  // jde o to, aby se tlačítko, které skončí 403, vůbec nekreslilo. Tlačítka
  // berou `ma()` (záchyt „ukázat vše", dokud /api/teams/mine nedorazí nebo
  // když ho starší server neposílá — nástroj nesmí zmizet celý), dotazy na
  // data přísné `smi()` (useSmi: bez jistoty se neptat, jinak 403 v konzoli).
  const { ma } = useOpravneni();
  const smiPridat = ma('sklad.pridat');
  const smiUpravit = ma('sklad.upravit');
  const smiMazat = ma('sklad.mazat');
  const smiStav = ma(['sklad.zapsat_stav', 'sklad.upravit']);
  const smiKategorie = ma('sklad.kategorie');
  const smiCeny = smi('sklad.ceny');
  const smiInventura = ma('inventura.pocitat');
  const smiHlaseni = smi('sklad.hlaseni_vyridit');
  const smiReceptury = smi('receptury.zobrazit');
  const smiObjednat = ma('nakup.vytvorit');
  const smiDodavatele = ma('dodavatele.zobrazit');

  const nactiDodavatele = useCallback(() => {
    fetch('/api/suppliers').then(okJson)
      .then(d => setSuppliers(Array.isArray(d.suppliers) ? d.suppliers : []))
      .catch(() => {});
  }, []);
  const nactiHlaseni = useCallback(() => {
    if (!smiHlaseni) return;
    fetch('/api/inventory/reports').then(okJson)
      .then(d => setReports(Array.isArray(d.reports) ? d.reports : []))
      .catch(() => {});
  }, [smiHlaseni]);
  useEffect(() => { nactiDodavatele(); }, [nactiDodavatele]);
  useEffect(() => { nactiHlaseni(); }, [nactiHlaseni]);

  /** Znovu načíst sklad — nástroji i všem widgetům na ploše (sdílená mezipaměť). */
  const load = async () => {
    obnovDataWidgetu(URL_SKLAD);
    obnovDataWidgetu(URL_KATEGORIE);
  };

  // Category names available for the pick-list: custom categories, plus any
  // category strings already used by items (so nothing gets orphaned in the UI).
  const flatCats = useMemo(() => flattenTree(categories), [categories]);
  // Nová kategorie jde zanořit jen pod vlastní — kategorie z organizace
  // spravuje jiný podnik a server zanoření pod ně odmítne.
  const flatOwnCats = useMemo(() => flattenTree(categories.filter(c => !c.zOrganizace)), [categories]);
  // Category strings used by items but no longer configured — kept at the top
  // level so nothing becomes unreachable.
  const orphanNames = useMemo(() => {
    const knownIds = new Set(categories.map(c => c.id));
    const set = new Set<string>();
    items.forEach(i => {
      const orphan = i.categoryId != null
        ? !knownIds.has(i.categoryId)
        : !categories.some(c => c.name === i.category);
      if (i.category && orphan) set.add(i.category);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'cs'));
  }, [categories, items]);

  const subCats = useMemo(
    () => (catId == null ? [] : childrenOfId(categories, catId)),
    [categories, catId],
  );

  // Packaging settings by category name, inherited from the nearest ancestor
  // that has them. Everything that judges stock levels goes through this.
  const pk = useMemo<PackagingLookup>(() => {
    const byId = new Map<number, CategoryPackaging>();
    const byName = new Map<string, CategoryPackaging>();
    categories.forEach(c => {
      const source = packagingSourceOf(categories, c);
      if (!source) return;
      const settings = normalizeCategoryPackaging(source);
      byId.set(c.id, settings);
      if (!byName.has(c.name)) byName.set(c.name, settings);
    });
    // Items carry an id after the migration; the label is the fallback until then.
    return (i: { category?: string; categoryId?: number | null }) =>
      (i.categoryId != null ? byId.get(i.categoryId) : undefined)
      ?? (i.category ? byName.get(i.category) : undefined) ?? null;
  }, [categories]);

  // Parked items are out of the active stock entirely — they must not show up
  // in counts, alerts or the shopping list.
  const active = useMemo(() => items.filter(i => i.archived !== true && i.approved !== false), [items]);
  const pocetDochazi = useMemo(() => active.filter(i => statusOf(i, pk) !== 'ok').length, [active, pk]);
  const archivedCount = items.filter(i => i.archived === true && i.approved !== false).length;

  // Counts on the navigation buttons include everything nested below.
  const countIn = useMemo(() => (id: number) => {
    const inCat = matcher(categories, id, null);
    return active.filter(inCat).length;
  }, [categories, active]);

  const alertsIn = useMemo(() => (id: number) => {
    const inCat = matcher(categories, id, null);
    return active.filter(i => inCat(i) && statusOf(i, pk) !== 'ok').length;
  }, [categories, active, pk]);

  // A category that tracks open packages renders its own two-mode view.
  // Subcategories inherit the setting from their parent, so packaging is
  // configured once on "Tabáky" and every subcategory under it behaves the same.
  const packagedCat = useMemo(
    () => (current ? packagingSourceOf(categories, current) : null),
    [categories, current],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Picking a parent category includes everything filed under its subcategories.
    const inCat = matcher(categories, catId, orphanCat);
    // On the "Vše" overview, items flagged "jen ve své kategorii" (or living in
    // a hidden category) stay out of sight — unless the person is searching.
    const hiddenCatIds = new Set(
      categories.filter(c => c.hideFromOverview).flatMap(c => Array.from(scopeIds(categories, c.id))),
    );
    const hiddenOnOverview = (i: Item) =>
      catId === null && q === '' &&
      (i.hideFromOverview === true || (i.categoryId != null && hiddenCatIds.has(i.categoryId)));
    const list = items.filter(i =>
      i.approved !== false &&
      (showArchived ? i.archived === true : i.archived !== true) &&
      inCat(i) &&
      !hiddenOnOverview(i) &&
      (!jenDochazi || statusOf(i, pk) !== 'ok') &&
      obsahujeNekde(q, i.name, i.brand, i.supplier));
    const sorted = [...list];
    sorted.sort((a, b) => {
      switch (sort) {
        case 'qtyAsc': return a.quantity - b.quantity;
        case 'qtyDesc': return b.quantity - a.quantity;
        case 'status': {
          const d = statusRank[statusOf(a, pk)] - statusRank[statusOf(b, pk)];
          return d !== 0 ? d : a.name.localeCompare(b.name, 'cs');
        }
        case 'updated': {
          const ta = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
          const tb = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
          return tb - ta;
        }
        default: return a.name.localeCompare(b.name, 'cs');
      }
    });
    return sorted;
  }, [items, categories, catId, orphanCat, search, sort, pk, showArchived, jenDochazi]);

  // Items to (re)order: critical first, then low, alphabetically within each group.
  // Vlastní výroba do nákupu nepatří — ta dostává úkol „vyrobit". Naopak
  // surovina, která chybí na dávku, jde do nákupu i když sama pod limitem není.
  const toBuy = useMemo(() =>
    active
      .filter(i => !i.madeInHouse && (statusOf(i, pk) !== 'ok' || (i.buyFor?.length ?? 0) > 0))
      .sort((a, b) => {
        const d = statusRank[statusOf(a, pk)] - statusRank[statusOf(b, pk)];
        return d !== 0 ? d : a.name.localeCompare(b.name, 'cs');
      }),
  [active, pk]);

  // Řádky nákupního seznamu pro okno (lib/nakupSeznam.ts): položky z hlášení týmu
  // (shoppingExtra) se přidají k tomu, co je pod limitem, bez duplicit.
  const radkyNakupu = useMemo<RadekSeznamu[]>(() =>
    [...toBuy, ...shoppingExtra.filter(e => !toBuy.some(x => x.id === e.id))].map(i => ({
      id: i.id, name: i.name, category: i.category, categoryId: i.categoryId ?? null,
      supplier: i.supplier ?? null, unit: i.unit, unitCost: i.unitCost ?? null,
      stav: statusOf(i, pk), naVyrobu: (i.buyFor?.length ?? 0) > 0, navrh: suggestedAmount(i),
      zbyva: i.quantity, naVyrobuJmena: (i.buyFor ?? []).map(f => f.name), supplierUrl: i.supplierUrl ?? null,
    })),
  [toBuy, shoppingExtra, pk]);

  // N8: hodnota zásob jedním výpočtem se stejným vzorcem jako Finance
  // (bez archivovaných, s podílem načatého balení). Dřív tu bylo Σ množství ×
  // cena včetně archivovaných a bez načatých balení — jiné číslo za totéž.
  const hodnota = useMemo(() => (smiCeny ? hodnotaZasob(items).hodnota : 0), [items, smiCeny]);

  // Defaults for a category = everything its ancestors set, overridden by its
  // own, so a rule high up still holds while a subcategory can tweak one field.
  const defaultsFor = useMemo(() => (id: number | null): ItemDefaults =>
    mergeDefaults(ancestryOfId(categories, id).map(c => c.defaults)),
  [categories]);

  // Choosing a category while creating re-applies its prefill; while editing an
  // existing item it only re-files it, so nothing typed gets overwritten.
  const pickCategory = (id: number | null) => {
    if (editing) { setForm(f => ({ ...f, categoryId: id })); return; }
    setForm(f => ({ ...seedForm(id), name: f.name, quantity: f.quantity }));
  };

  const seedForm = (categoryId: number | null) => {
    const d = defaultsFor(categoryId);
    return {
      ...emptyForm,
      categoryId,
      brand: d.brand ?? '',
      description: d.description ?? '',
      unit: d.unit ?? emptyForm.unit,
      supplier: d.supplier ?? '',
      supplierUrl: d.supplierUrl ?? '',
      unitCost: cenaDoPole(d.unitCost),
      packageSize: d.packageSize != null ? pocetDoPole(d.packageSize) : '',
      minQuantity: d.minQuantity != null ? String(d.minQuantity) : emptyForm.minQuantity,
      criticalQuantity: d.criticalQuantity != null ? String(d.criticalQuantity) : emptyForm.criticalQuantity,
      maxQuantity: d.maxQuantity != null ? String(d.maxQuantity) : emptyForm.maxQuantity,
    };
  };

  const openNew = () => {
    setFormErr('');
    setEditing(null);
    setForm(seedForm(catId ?? categories[0]?.id ?? null));
    setNewCatInline('');
    setItemLog([]); setLogOpen(false);
    setJinaJednotka(false); setDalsi(false);
    setKatOtevrena(false); setBaleniOtevrene(false); setChybaNazvu('');
    setShowForm(true);
  };
  // Kde se položka používá v kase — čte jen tabulku párování, takže se to dá
  // ukázat rovnou v editaci položky bez čekání na pokladnu. Jen s oprávněním
  // na receptury (jinak by dotaz skončil 403 v konzoli).
  const [posUsage, setPosUsage] = useState<Record<string, { productId: string; productName: string | null; amount: number }[]>>({});
  useEffect(() => {
    if (!smiReceptury) return;
    fetch('/api/pos/usage').then(okJson)
      .then(d => setPosUsage(d?.usage ?? {}))
      .catch(() => {});
  }, [smiReceptury]);

  const openEdit = (i: Item, volby?: { dalsi?: boolean }) => {
    setFormErr('');
    setEditing(i);
    setJinaJednotka(!jeZNabidky(i.unit));
    setDalsi(volby?.dalsi === true);
    setKatOtevrena(false); setBaleniOtevrene(false); setChybaNazvu('');
    setForm({ name: i.name, categoryId: i.categoryId ?? categories.find(c => c.name === i.category)?.id ?? null, quantity: pocetDoPole(i.quantity), minQuantity: pocetDoPole(i.minQuantity), criticalQuantity: pocetDoPole(i.criticalQuantity), maxQuantity: pocetDoPole(i.maxQuantity), unit: i.unit, supplier: i.supplier ?? '', supplierUrl: i.supplierUrl ?? '', unitCost: cenaDoPole(i.unitCost), brand: i.brand ?? '', description: i.description ?? '', packageSize: i.packageSize != null ? pocetDoPole(i.packageSize) : '', contentUnit: i.contentUnit ?? '', openAmount: i.openAmount != null ? pocetDoPole(i.openAmount) : '', portions: Array.isArray((i as any).portions) ? (i as any).portions.map((p: any) => ({ name: String(p.name ?? ''), amount: pocetDoPole(Number(p.amount)) })) : [], archived: i.archived === true, hideFromOverview: i.hideFromOverview === true, highlight: i.highlight ?? '' });
    setNewCatInline('');
    setItemLog([]); setLogOpen(false);
    if (smi('sklad.historie')) {
      fetch(`/api/inventory/log?itemId=${i.id}`).then(okJson)
        .then(d => setItemLog(Array.isArray(d.log) ? d.log : Array.isArray(d) ? d : []))
        .catch(() => {});
    }
    setShowForm(true);
  };

  // ---- Žádosti z widgetů (lib/skladPrehled.ts) ----
  // Nástroj je přijme synchronně (detail.prijato), z jiné stránky počkají
  // v sessionStorage, než se sem člověk přepne.
  const openEditRef = useRef(openEdit);
  openEditRef.current = openEdit;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const [cekaUprava, setCekaUprava] = useState<{ id: number; dalsi: boolean } | null>(null);
  useEffect(() => {
    const nakup = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      d.prijato = true;
      setShoppingSupplier(typeof d.dodavatel === 'string' ? d.dodavatel : null);
      setShowShopping(true);
    };
    const uprav = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      d.prijato = true;
      // Z widgetu (Suroviny bez ceny) jde člověk doplnit cenu nebo balení — to je v Dalším nastavení.
      if (Number.isFinite(Number(d.id))) setCekaUprava({ id: Number(d.id), dalsi: true });
    };
    // Malý widget Hlášení ze skladu otevře okno hlášení (na telefonu jinak schované v „···").
    const hlaseni = (e: Event) => {
      const d = (e as CustomEvent).detail ?? {};
      d.prijato = true;
      setShowReports(true);
    };
    window.addEventListener(UDALOST_NAKUP, nakup);
    window.addEventListener(UDALOST_UPRAVIT, uprav);
    window.addEventListener(UDALOST_HLASENI, hlaseni);
    try {
      if (sessionStorage.getItem(KLIC_HLASENI) != null) {
        sessionStorage.removeItem(KLIC_HLASENI);
        setShowReports(true);
      }
      const n = sessionStorage.getItem(KLIC_NAKUP);
      if (n != null) {
        sessionStorage.removeItem(KLIC_NAKUP);
        const d = JSON.parse(n || '{}');
        setShoppingSupplier(typeof d?.dodavatel === 'string' ? d.dodavatel : null);
        setShowShopping(true);
      }
      const u = sessionStorage.getItem(KLIC_UPRAVIT);
      if (u != null) {
        sessionStorage.removeItem(KLIC_UPRAVIT);
        const d = JSON.parse(u || '{}');
        if (Number.isFinite(Number(d?.id))) setCekaUprava({ id: Number(d.id), dalsi: true });
      }
    } catch { /* soukromé okno */ }
    return () => {
      window.removeEventListener(UDALOST_NAKUP, nakup);
      window.removeEventListener(UDALOST_UPRAVIT, uprav);
      window.removeEventListener(UDALOST_HLASENI, hlaseni);
    };
  }, []);
  // Úprava položky čeká, až dorazí seznam (ze Skladu je hned, z Přehledu ne).
  useEffect(() => {
    if (cekaUprava == null || items.length === 0) return;
    const i = itemsRef.current.find(x => x.id === cekaUprava.id);
    setCekaUprava(null);
    if (i) openEditRef.current(i, { dalsi: cekaUprava.dalsi });
  }, [cekaUprava, items]);
  // Argument z jiné stránky (záložky Sklad › Inventura, proklik z receptury na položku):
  // `akce:inventura` otevře inventuru, `polozka:<id>` úpravu položky (lib/skladPredani).
  useEffect(() => {
    if (initialCategory == null) return;
    if (predani.akce === 'inventura') setShowStocktake(true);
    if (predani.polozkaId) setCekaUprava({ id: predani.polozkaId, dalsi: true });
  }, [predani.akce, predani.polozkaId, initialCategory, predaniN]);

  const createCategory = async (name: string, parentId?: number | null): Promise<boolean> => {
    const clean = name.trim();
    if (!clean) return false;
    try {
      const res = await fetch(URL_KATEGORIE, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: clean, parentId: parentId ?? null }),
      });
      if (!res.ok) return false;
      const cats = await fetch(URL_KATEGORIE).then(okJson);
      if (Array.isArray(cats)) { setCategories(cats); lastCats.current = cats; }
      obnovDataWidgetu(URL_KATEGORIE);
      return true;
    } catch { return false; }
  };
  // Fresh list from the last createCategory call — state updates land too late
  // for the caller that needs the new id right away.
  const lastCats = useRef<any[]>([]);

  // Inline "+ nová kategorie" inside the item form.
  const addInlineCategory = async () => {
    const clean = newCatInline.trim();
    if (!clean) return;
    setAddingCat(true);
    const parentId = inlineParent ? parseInt(inlineParent) : null;
    const ok = await createCategory(clean, parentId);
    setAddingCat(false);
    if (ok) {
      const created = lastCats.current.find((c: any) =>
        c.name === clean && (parentId == null ? c.parentId == null : Number(c.parentId) === parentId));
      if (created) setForm(f => ({ ...f, categoryId: created.id }));
      setNewCatInline('');
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    // N9: prázdný název hlásila anglická bublina prohlížeče (`required`); teď česky u pole a s kurzorem v něm.
    if (!form.name.trim()) {
      setChybaNazvu(t('Napiš název položky.'));
      document.getElementById('sklad-f-nazev')?.focus();
      return;
    }
    // Cena smí mít haléře (4,99 €); co cenou není, se nesmí tiše uložit jako
    // nula — dřív parseInt z „4,99" udělal 4 a z „abc" nulu.
    const cena = cenaZFormulare(form.unitCost);
    if (!cena.ok) { setFormErr(t('Cena musí být číslo, třeba 4,99.')); naVadnePole('sklad-f-cena', true); return; }
    if (!form.unit.trim()) { setFormErr(t('Vyber, v čem položku počítáš (ks, balení, l…).')); return; }
    // Množství a prahy: české číslo s čárkou i tečkou; kde se počítá na celé, desetina je chyba, ne tiché zaokrouhlení.
    const cisla = { quantity: 0, minQuantity: 0, criticalQuantity: 0, maxQuantity: 0 };
    for (const [klic, text, desetinne, idPole, nazevPole] of [
      ['quantity', form.quantity, desMnozstvi, 'sklad-f-q', vedeni.baleni ? t('Zavřených balení') : t('Aktuální množství')], ['minQuantity', form.minQuantity, desPrahy, 'sklad-f-min', t('Upozornit při')],
      ['criticalQuantity', form.criticalQuantity, desPrahy, 'sklad-f-krit', t('Kriticky málo při')], ['maxQuantity', form.maxQuantity, desPrahy, 'sklad-f-max', t('Max. množství')],
    ] as const) {
      const p = pocetZPole(text, desetinne);
      // N75: smazané množství u existující položky se uložilo jako 0 bez hlášky.
      if (p.ok && p.hodnota == null && klic === 'quantity' && editing) {
        setFormErr(t('{pole}: tady má být číslo, třeba 2 nebo 0,5.', { pole: nazevPole }));
        naVadnePole(idPole, false);
        return;
      }
      if (!p.ok) {
        // N65: chyba ve sbalených „Dalších údajích" sekci neotevřela a neřekla, které pole to je.
        setFormErr(p.duvod === 'cele' ? t('{pole}: tahle jednotka se eviduje v celých číslech — zapiš celé číslo.', { pole: nazevPole }) : t('{pole}: tady má být číslo, třeba 2 nebo 0,5.', { pole: nazevPole }));
        naVadnePole(idPole, klic !== 'quantity');
        return;
      }
      cisla[klic] = p.hodnota ?? 0;
    }
    setVadnePole(null);
    setSaving(true);
    const payload = {
      name: form.name,
      category: findById(categories, form.categoryId)?.name ?? '',
      categoryId: form.categoryId,
      unit: form.unit, supplier: form.supplier, supplierUrl: form.supplierUrl,
      quantity: cisla.quantity, minQuantity: cisla.minQuantity,
      criticalQuantity: cisla.criticalQuantity, maxQuantity: cisla.maxQuantity,
      unitCost: cena.hodnota,
      brand: form.brand, description: form.description, archived: form.archived, hideFromOverview: form.hideFromOverview, highlight: form.highlight || null,
      packageSize: form.packageSize === '' ? null : dec(form.packageSize) || null,
      contentUnit: form.contentUnit || null,
      portions: (form.portions ?? [])
        .filter(p => p.name.trim() && Number(String(p.amount).replace(',', '.')) > 0)
        .map(p => ({ name: p.name.trim(), amount: Number(String(p.amount).replace(',', '.')) })),
      openAmount: form.openAmount === '' ? null : Math.max(0, dec(form.openAmount)),
    };
    // Bez práva měnit ceny server cenu zahodí (kolo 67) — neposílat ji vůbec,
    // ať úprava jiného pole nevypadá, že přepsala cenu na nic.
    if (!ma('sklad.ceny_upravit')) delete (payload as any).unitCost;
    setFormErr('');
    try {
      const res = editing
        ? await fetch(`/api/inventory/${editing.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
        : await fetch(URL_SKLAD, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (res.ok) {
        const ulozena = await res.clone().json().catch(() => null);
        const idUlozene = editing?.id ?? (Number.isFinite(Number(ulozena?.id)) ? Number(ulozena.id) : null);
        setShowForm(false);
        showNotice(editing ? t('Položka uložena.') : t('Položka přidána.'));
        await load();
        if (idUlozene != null) setZvyraznena(idUlozene);
      } else {
        // Keep the form open with what was typed — closing it would look like
        // a successful save and quietly lose the work.
        const d = await res.json().catch(() => ({}));
        setFormErr(d.error || t('Položku se nepodařilo uložit.'));
      }
    } catch {
      setFormErr(t('Nepodařilo se spojit se serverem.'));
    }
    setSaving(false);
  };

  // Množství na konkrétní číslo (pole v rozbaleném řádku na telefonu, N68) i o krok (− / +).
  const nastavMnozstvi = async (i: Item, q: number) => {
    setItems(prev => prev.map(x => x.id === i.id ? { ...x, quantity: q } : x));
    try {
      const res = await fetch(`/api/inventory/${i.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quantity: q }) });
      if (!res.ok) throw new Error();
    } catch {
      // Put the old number back — a stepper that lies is worse than one that fails.
      setItems(prev => prev.map(x => x.id === i.id ? { ...x, quantity: i.quantity } : x));
      showNotice(t('Množství se nepodařilo uložit.'), 'bad');
    }
  };
  const step = (i: Item, delta: number) => nastavMnozstvi(i, Math.max(0, i.quantity + delta));

  // Parking and un-parking an item is one click — no dialog, no form.
  const setArchived = async (i: Item, archived: boolean) => {
    setItems(prev => prev.map(x => x.id === i.id ? { ...x, archived } : x));
    try {
      const res = await fetch(`/api/inventory/${i.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived }),
      });
      if (!res.ok) throw new Error();
    } catch {
      // I HTTP chyba (ne jen síť): vrať stav zpět, ať UI neukazuje odmítnutou změnu.
      setItems(prev => prev.map(x => x.id === i.id ? { ...x, archived: !archived } : x));
      showNotice(archived ? t('Zaparkování se nepodařilo.') : t('Odparkování se nepodařilo.'), 'bad');
    }
  };

  // A write-off returns the item's fresh state from the server (packages may
  // have been cracked open) — merge it in place instead of refetching the list.
  const onConsumed = (updated: any) =>
    setItems(prev => prev.map(x => x.id === updated.id ? { ...x, ...updated } : x));
  // Selhání odpisu se u vedení dřív spolklo (na rozdíl od kiosku a zaměstnance):
  // tlačítko se odemklo, číslo se nezměnilo a nikdo nevěděl, jestli je odepsáno.
  const onConsumeFail = () => showNotice(t('Odpis se nepodařilo uložit. Zkontroluj připojení a zkus to znovu.'), 'bad');

  const toggleSelected = (id: number) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const exitSelection = () => { setSelecting(false); setSelected(new Set()); };

  const bulkPatch = async (patch: Record<string, any>) => {
    const ids = Array.from(selected);
    if (ids.length === 0) return false;
    try {
      const res = await fetch('/api/inventory/bulk', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, patch }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        showNotice(d.error || t('Hromadnou úpravu se nepodařilo uložit.'), 'bad');
        return false;
      }
      const d = await res.json().catch(() => ({}));
      await load();
      showNotice(`Upraveno: ${t('{n, plural, one {# položka} few {# položky} other {# položek}}', { n: d.count ?? ids.length })}.`);
      return true;
    } catch {
      showNotice(t('Nepodařilo se spojit se serverem.'), 'bad');
      return false;
    }
  };

  const bulkDelete = () => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    setPotvrzeni({
      titulek: t('Smazat {n, plural, one {# položka} few {# položky} other {# položek}}?', { n: ids.length }),
      text: t('Položky zmizí ze skladu i z historie. Tohle nejde vrátit — jestli je jen teď nevedete, odlož je.'),
      akce: t('Smazat'),
      provest: async () => {
        try {
          const res = await fetch('/api/inventory/bulk', {
            method: 'DELETE', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids }),
          });
          if (res.ok) {
            setItems(prev => prev.filter(x => !ids.includes(x.id)));
            exitSelection();
            showNotice(t('Smazáno: {n, plural, one {# položka} few {# položky} other {# položek}}.', { n: ids.length }));
            await load();
          } else showNotice(t('Smazání se nepodařilo.'), 'bad');
        } catch { showNotice(t('Nepodařilo se spojit se serverem.'), 'bad'); }
      },
    });
  };

  const remove = (i: Item) => {
    setPotvrzeni({
      titulek: t('Smazat „{nazev}"?', { nazev: i.name }),
      text: t('Položka zmizí ze skladu i z historie. Jestli ji jen teď nevedete, odlož ji — jde vrátit jedním klepnutím.'),
      akce: t('Smazat položku'),
      provest: async () => {
        setItems(prev => prev.filter(x => x.id !== i.id));
        try {
          const res = await fetch(`/api/inventory/${i.id}`, { method: 'DELETE' });
          if (!res.ok) throw new Error();
          await load();
        } catch {
          setItems(prev => [...prev, i].sort((a, b) => a.name.localeCompare(b.name, 'cs')));
          showNotice(t('Položku se nepodařilo smazat.'), 'bad');
        }
      },
    });
  };

  // ---- Hlavička ----
  const noveHlaseni = reports.filter(r => r.status !== 'done').length;
  const otevriNakup = () => { setShoppingSupplier(null); setShowShopping(true); };
  // Hlášení od týmu: s novými nahoře v „···" (na telefonu je to jediná cesta vedle widgetu), jinak na konci.
  const polozkaHlaseni: MenuItem[] = smiHlaseni && reports.length > 0 ? [{
    label: noveHlaseni > 0 ? t('Hlášení od týmu ({n, plural, one {# nové} few {# nová} other {# nových}})', { n: noveHlaseni }) : t('Hlášení od týmu'),
    icon: 'inbox', onClick: () => setShowReports(true),
  }] : [];
  // Zbytek z kola 2: počet na tlačítku nepočítá, co už je na otevřené objednávce. Dřív „Nakoupit (7)“
  // svítilo dál, i když bylo všech sedm objednaných a čekalo se jen na dodání. Bez načtených objednávek
  // (bez práva nakup.zobrazit, výpadek) se počítá jako dřív.
  const zbyvaKoupit = kObjednani(toBuy, objednanePolozky(objednavkyNakupu.data)).length;
  const nakupJeHlavni = zbyvaKoupit > 0;
  const popisNakupu = zbyvaKoupit > 0 ? t('Nakoupit ({n})', { n: zbyvaKoupit }) : t('Nákupní seznam');
  // „Nakoupit (7)" v „···" není: na monitoru je vedlejší akcí vedle limetky, na telefonu limetkou (V05).
  const menu: MenuItem[] = [
    // N29: na telefonu je limetkou Nakoupit a „Přidat položku“ bývala až sedmá v nabídce — patří nahoru.
    // Před ní smí jen nová hlášení od týmu (V05: to, co čeká na vyřízení, je v „···“ první).
    ...(noveHlaseni > 0 ? polozkaHlaseni : []),
    ...(telefon && zbyvaKoupit > 0 && smiPridat ? [{ label: t('Přidat položku'), icon: 'plus', onClick: () => openNew() }] : []),
    // Všechno pod limitem je objednané: na telefonu je limetkou zase Přidat položku a seznam je tady.
    ...(telefon && toBuy.length > 0 && zbyvaKoupit === 0 ? [{ label: t('Nákupní seznam'), icon: 'cart', hint: t('Všechno pod limitem už je objednané.'), onClick: otevriNakup }] : []),
    ...(smiUpravit || smiMazat ? [{ label: t('Vybrat víc položek'), icon: 'check', onClick: () => setSelecting(true) }] : []),
    ...(smiKategorie ? [{ label: t('Kategorie a balení'), icon: 'settings', onClick: () => setShowCats(true) }] : []),
    ...(smiDodavatele ? [{ label: t('Dodavatelé'), icon: 'users', onClick: () => setShowSuppliers(true) }] : []),
    ...(smiInventura ? [{ label: t('Inventura'), icon: 'clipboard', onClick: () => setShowStocktake(true),
      hint: t('Přepočítat sklad a zapsat rozdíly.') }] : []),
    ...(archivedCount > 0 || showArchived ? [{
      label: showArchived ? t('Zpět na aktivní sklad') : t('Momentálně nevedeme ({n})', { n: archivedCount }), icon: 'archive',
      onClick: () => setShowArchived(v => !v),
    }] : []),
    // Párování s kasou má vlastní obrazovku — dvě místa na jednu věc
    // byla hlavní důvod, proč to působilo krkolomně.
    ...(smiReceptury && onNavigate ? [{ label: t('Receptury a prodeje z kasy'), icon: 'card', onClick: () => onNavigate('recipes') }] : []),
    ...(noveHlaseni > 0 ? [] : polozkaHlaseni),
  ];
  // Na telefonu majitel ze Skladu hlavně objednává, co dochází — zakládá položky u počítače.
  // S položkami pod limitem je proto limetkou „Nakoupit (7)" a „Přidat položku" jde do „···";
  // bez nich zůstává limetkou Přidat položku (V05, vzor Toast Now / MarketMan).
  const tlacitkoPridat = smiPridat ? <Button variant="accent" icon="plus" onClick={openNew}>{t('Přidat položku')}</Button> : undefined;

  const subtitle = <>
    {t('{n, plural, one {# položka} few {# položky} other {# položek}}', { n: active.length })}
    {hodnota > 0 ? <> · {t('hodnota zásob')} <span className="font-semibold text-[#16181A]">{money(hodnota)}</span></> : ` · ${t('přidávej položky a hlídej limity')}`}
  </>;

  // Obsah lišty ve dvou podobách (viz hlídač výš). Hledání sdílí stav,
  // takže rozepsaný dotaz je v obou stejný.
  // Telefon (kolo 2 štafety): i v klidu jedna řada 44 (hledání + zobrazení + řazení) a kategorie jako
  // posuvný pás 36 — dřív hledání, pod ním segment a šest dlaždic kategorií ve třech řadách (≈ 330 px),
  // takže první položka začínala až na druhé obrazovce. `plove` = přilepená skleněná lišta (nižší pole).
  const lista = (plove: boolean) => { const kompakt = plove || telefon; return (
    <>
        {/* V klidu: hledání přes celou šířku, pod ním Seznam/Karty a řazení.
            Přilepená: jeden řádek — hledání a vedle dvě ikonová tlačítka
            (zobrazení, řazení), pod ním posuvný pás kategorií. Dřív měla
            přilepená lišta na telefonu tři řádky (157 px, pětina obrazovky)
            a pás kategorií byl na pravé hraně useknutý bez náznaku. */}
        <div className={`flex gap-2 ${kompakt ? 'items-center' : 'flex-col lg:flex-row gap-3 lg:items-center'}`}>
          <SearchField
            className="flex-1 min-w-0"
            value={search} onChange={setSearch}
            placeholder={kompakt ? t('Hledat ve skladu…') : t('Hledat položku nebo dodavatele…')}
            ariaLabel={t('Hledat ve skladu')}
            storageKey="inventory"
            suggestions={[
              ...categories.map(c => ({ label: c.name, hint: t('kategorie') })),
              ...Array.from(new Set(items.map(i => (i.supplier ?? '').trim()).filter(Boolean))).slice(0, 6).map(sp => ({ label: sp, hint: t('dodavatel') })),
            ]}
            inputClassName={plove ? '!py-2' : ''}
          />
          {kompakt ? (
            <div className="flex items-center gap-2 shrink-0 min-w-0">
              {selecting && <Button variant="secondary" size={plove ? 'sm' : 'md'} onClick={exitSelection}>{t('Zrušit výběr')}</Button>}
              <Button variant="secondary" iconOnly icon={view === 'list' ? 'grid' : 'menu'}
                aria-label={view === 'list' ? t('Zobrazit jako karty') : t('Zobrazit jako seznam')}
                onClick={() => setView(view === 'list' ? 'grid' : 'list')} />
              <Menu className="[&>button]:!w-11 [&>button]:!h-11" label={t('Řadit: {druh}', { druh: razeni(t).find(s => s.key === sort)?.label ?? '' })} icon="swap"
                items={razeni(t).map(s => ({ label: s.label, icon: s.key === sort ? 'check' : undefined, onClick: () => setSort(s.key) }))} />
            </div>
          ) : (
            // v4 (P7/P10): Seznam | Karty pružně a řazení na R v jedné řadě 44 (dřív segment 36 a kruh 40).
            <Rada deleni="pruzne" vyska="m" className="lg:w-auto lg:flex-none">
              <Segmented ariaLabel={t('Zobrazení')} value={view} onChange={setView}
                options={[{ id: 'list', label: t('Seznam'), icon: 'menu' }, { id: 'grid', label: t('Karty'), icon: 'grid' }]} />
              {selecting && <Button variant="secondary" onClick={exitSelection}>{t('Zrušit výběr')}</Button>}
              <Menu className="[&>button]:!w-11" label={t('Řadit: {druh}', { druh: razeni(t).find(s => s.key === sort)?.label ?? '' })} icon="swap"
                items={razeni(t).map(s => ({ label: s.label, icon: s.key === sort ? 'check' : undefined, onClick: () => setSort(s.key) }))} />
            </Rada>
          )}
        </div>
        {/* Pás bez přesahu −4 px do stran (jinak nástroj přeteče o 4 px); fokus pilulky se proto kreslí dovnitř. */}
        <div className="min-w-0 [&>[data-posuvny-pas]]:mx-0 [&>[data-posuvny-pas]]:px-0 [&_button:focus-visible]:-outline-offset-2">
          <CategoryNav
            categories={categories}
            current={catId}
            onNavigate={id => { setCatId(id); setOrphanCat(null); }}
            countOf={countIn}
            alertOf={alertsIn}
            extraRoots={orphanNames}
            onNavigateOrphan={name => { setOrphanCat(name); setCatId(null); }}
            // Kolo 2 štafety: kategorie jsou pás pilulek na všech šířkách — dlaždice na monitoru zkracovaly názvy
            // („Mléčn…“, „Provo…“) a braly dvě řady nad seznamem.
            condensed
          />
        </div>
    </>
  ); };

  const nastroj = (
    <div className="space-y-4">
      {/* Toolbar — v klidu leží na papíře; až se přilepí nahoru, stane se plovoucím chromem. */}
      {/* Kompaktní lišta: obal výšky 0 lepí k horní hraně, vrstva uvnitř
          plave nad obsahem a v toku nezabírá místo. */}
      <div className="sticky top-0 z-20 h-0">
        {plovouci && (
          // Drží se uvnitř widgetu: záporné okraje (-mx-4) ji dřív vysunuly 16 px za jeho pravou hranu (kolo 82).
          <div className="absolute inset-x-0 top-0 px-3 py-2 space-y-2 glass-strong rounded-2xl shadow-[shadow:var(--shadow-float)] pop-in">
            {lista(true)}
          </div>
        )}
      </div>
      {/* `!mt-0`: přilepený obal výšky 0 nad tím by jinak přidal mezeru skupiny (16) nad hledání. */}
      <div ref={setPlnaListaEl} className="!mt-0 space-y-3">
        {lista(false)}
      </div>

      <div ref={seznamRef} className="flex flex-wrap items-center justify-between gap-2">
        <p className="t-meta" aria-live="polite">
          {t('{n, plural, one {# položka} few {# položky} other {# položek}}', { n: filtered.length })}
          {orphanCat ? ` v „${orphanCat}"` : catId != null ? ` v „${pathOfId(categories, catId)}"` : ''}
          {catId != null && subCats.length > 0 ? ` ${t('včetně podkategorií')}` : ''}
          {showArchived ? ` · ${t('momentálně nevedeme')}` : ''}
        </p>
        {showArchived && (
          <Button variant="secondary" size="sm" onClick={() => setShowArchived(false)}>{t('Zpět na aktivní sklad')}</Button>
        )}
        {/* Jen co dochází: totéž, co ukazuje widget Dochází, jedním klepnutím. Bez položek pod limitem se nenabízí. */}
        {!showArchived && (pocetDochazi > 0 || jenDochazi) && (
          <button type="button" aria-pressed={jenDochazi} onClick={() => setJenDochazi(v => !v)}
            className={`filter-pill tap-target-sm ${jenDochazi ? 'seg-on' : 'seg-off glass'}`}>
            {t('Jen co dochází')}<span className={jenDochazi ? 'text-white/60' : 'text-black/45'}> · {pocetDochazi}</span>
          </button>
        )}
      </div>

      {sklad.error && !sklad.data ? (
        <Card><ErrorState compact title={t('Sklad se nenačetl')} onRetry={sklad.reload} detail={sklad.error} /></Card>
      ) : loading ? (
        <Card aria-busy className="space-y-2">
          <Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12 w-2/3" />
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          {items.length === 0 ? (
            <EmptyState compact illustration="sklad" title={t('Sklad je zatím prázdný')}
              hint={t('Přidej první položku — pak tu uvidíš, co dochází, a nákupní seznam se sestaví sám.')}
              action={smiPridat ? <Button variant="secondary" icon="plus" onClick={openNew}>{t('Přidat položku')}</Button> : undefined} />
          ) : (
            <EmptyState compact icon="search" title={t('Nic neodpovídá filtru')}
              hint={search ? t('Zkus hledat jinak, nebo vyber jinou kategorii.') : t('V téhle kategorii zatím nic není.')} />
          )}
        </Card>
      ) : packagedCat ? (
        <CategoryStockView
          category={catLabel}
          packaging={normalizeCategoryPackaging(packagedCat)}
          items={filtered as any}
          canEdit={smiStav}
          onChanged={updated => setItems(list => list.map(x => x.id === updated.id ? { ...x, ...updated } : x))}
          onEditItem={smiUpravit ? (i => openEdit(items.find(x => x.id === i.id) ?? (i as any))) : undefined}
          onRemoveItem={smiMazat ? (i => remove(items.find(x => x.id === i.id) ?? (i as any))) : undefined}
          onStep={smiStav ? ((i, d) => step(items.find(x => x.id === i.id) ?? (i as any), d)) : undefined}
        />
      ) : view === 'list' ? (
        <ListView items={filtered} step={smiStav ? step : undefined} nastavMnozstvi={smiStav ? nastavMnozstvi : undefined} desetinnaMnozstvi={sloupce.data?.mnozstvi === true} openEdit={smiUpravit ? openEdit : undefined} remove={smiMazat ? remove : undefined} pk={pk}
          setArchived={smiUpravit || smiStav ? setArchived : undefined} selecting={selecting} selected={selected} onToggle={toggleSelected}
          onConsumed={onConsumed} onConsumeFail={onConsumeFail} zvyraznena={zvyraznena} />
      ) : (
        <GridView items={filtered} step={smiStav ? step : undefined} openEdit={smiUpravit ? openEdit : undefined} remove={smiMazat ? remove : undefined} money={money} pk={pk}
          setArchived={smiUpravit || smiStav ? setArchived : undefined} selecting={selecting} selected={selected} onToggle={toggleSelected}
          onConsumed={onConsumed} onConsumeFail={onConsumeFail} />
      )}
    </div>
  );

  // N8: chyba při ukládání byla na konci dlouhého formuláře mimo obraz (y ≈ 1800 při výšce 844) a tlačítko
  // vypadalo mrtvě — okno k ní teď dojede.
  useEffect(() => {
    if (formErr) chybaRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [formErr]);
  useEffect(() => {
    if (zvyraznena == null) return;
    const najdi = window.setTimeout(() => {
      document.querySelector(`[data-polozka="${zvyraznena}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 120);
    const zhasni = window.setTimeout(() => setZvyraznena(null), 2400);
    return () => { window.clearTimeout(najdi); window.clearTimeout(zhasni); };
  }, [zvyraznena]);
  // N12: hledání z přilepené lišty — stránka zůstala odrolovaná jinde a místo výsledků byl vidět widget pod
  // seznamem. Po napsání dojede začátek seznamu pod lištu.
  useEffect(() => {
    if (!plovouci) return;
    const el = seznamRef.current; const hl = el?.closest('main');
    if (!el || !hl) return;
    const r = el.getBoundingClientRect(); const h = hl.getBoundingClientRect();
    hl.scrollTo({ top: hl.scrollTop + r.top - h.top - 132, behavior: 'smooth' });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const idFormulare = 'sklad-polozka-formular';
  const balKat = pk(form);
  // Co o vedení položky plyne z jednotky, balení a kategorie (lib/mnozstvi): v čem se
  // zadává stav, v čem prahy, v čem receptury — a jedna věta, která to člověku řekne.
  const vedeni = vedeniPolozky({ unit: form.unit, packageSize: form.packageSize, contentUnit: form.contentUnit }, balKat);
  const jednotka = vedeni.jednotka;
  const jednotkaPrahu = vedeni.prahyV;
  const cenaZaBaleni = vyznamCeny(form.packageSize || balKat?.defaultPackageSize) === 'baleni';
  const desMnozstvi = sloupce.data?.mnozstvi === true && jednotkaSnesDesetiny(jednotka);
  // Prahy se počítají v jednotce položky, nebo obsahu (gramy jsou celé) — to říká `jednotkaPrahu`.
  const desPrahy = sloupce.data?.prahy === true && jednotkaSnesDesetiny(jednotkaPrahu);
  const vlastniJednotka = jinaJednotka || !jeZNabidky(form.unit);
  // Obsah balení: kg a litry ho nemají (jsou samy obsahem), kusy až na vyžádání; vyplněný je vidět vždy.
  const jdeBaleni = vedeni.druh !== 'objem' && vedeni.druh !== 'hmotnost';
  const ukazBaleni = form.packageSize !== '' || (jdeBaleni && (baleniOtevrene || vedeni.druh !== 'kusy' || !!balKat?.defaultPackageSize));
  const obsahJ = vedeni.baleni?.jednotka ?? (form.contentUnit || balKat?.contentUnit || '');
  const celkem = vedeni.baleni ? celkemObsahu(form.quantity, vedeni.baleni.velikost, form.openAmount) : null;
  // Jedna věta „jak se to počítá" pod výběrem jednotky — nahrazuje čtyři vysvětlivky rozházené po formuláři.
  const vetaVedeni = vedeni.baleni
    ? t('1 {j} = {v} {o}. Stav a limity píšeš v {j}; receptury a odpis z kasy jdou v {o} — nejdřív z načatého balení.', { j: jednotka, v: fmtAmount(vedeni.baleni.velikost), o: vedeni.baleni.jednotka })
    : vedeni.druh === 'kusy' ? t('Stav, limity i receptury píšeš v kusech.')
    : vedeni.druh === 'objem' || vedeni.druh === 'hmotnost'
      ? t('Stav a limity píšeš v {j}; v receptuře můžeš psát i {mensi} — přepočte se.', { j: jednotka, mensi: vedeni.mensiJednotky.join(', ') })
      : t('Doplň, kolik jedno {j} obsahuje — bez toho se z kasy odepisují jen celá {j} a receptura na 0,04 {j} neodepíše nic.', { j: jednotka });
  // Souhrn sbaleného „Dalšího nastavení": co je vyplněné, bez rozbalování.
  const pocetDilu = (form.portions ?? []).filter(p => p.name.trim()).length;
  const vKase = editing ? (posUsage[String(editing.id)]?.length ?? 0) : 0;
  const souhrnDalsich = [
    t('hlídání od {n} {j}', { n: form.minQuantity || '0', j: jednotkaPrahu }),
    ma('sklad.ceny_upravit') && form.unitCost ? t('cena {castka}', { castka: `${form.unitCost} ${symbol}` }) : null,
    form.supplier.trim() || null,
    pocetDilu > 0 ? t('{n, plural, one {# díl} few {# díly} other {# dílů}}', { n: pocetDilu }) : null,
    vKase > 0 ? t('v kase {n}×', { n: vKase }) : null,
    editing?.madeInHouse ? t('vyrábíme sami') : null,
    form.archived ? t('momentálně nevedeme') : null,
  ].filter(Boolean).join(' · ');

  return (
    <>
      <PlochaWidgetu
        stranka="vedeni.sklad"
        hlavicka={{
          title: t('Sklad'),
          subtitle,
          hintId: 'inventory',
          secondary: toBuy.length > 0
            ? <Button variant="secondary" icon="cart" title={zbyvaKoupit > 0 ? t('Nákupní seznam z položek pod limitem.') : t('Všechno pod limitem už je objednané.')} onClick={otevriNakup}>{popisNakupu}</Button>
            : undefined,
          menu,
          primary: tlacitkoPridat,
          ...(nakupJeHlavni ? {
            primaryTelefon: <Button variant="accent" icon="cart" onClick={otevriNakup}>{popisNakupu}</Button>,
            menuTelefon: [],
          } : {}),
          // Sklad › Položky / Receptury z kasy / Inventura — totéž je na stránce Receptury,
          // takže se mezi nimi chodí jedním klepnutím oběma směry (kolo 82).
          aside: <SkladZalozky aktivni="polozky" onNavigate={onNavigate} smiReceptury={smiReceptury} smiInventura={smiInventura}
            onInventura={() => setShowStocktake(true)} />,
        }}
        nastroj={nastroj}
      />

      {notice && <Toast message={notice.text} tone={notice.ton} onClose={() => setNotice(null)} />}

      {/* Formulář položky — jedno okno z ui. Kolo 82: pořadí podle toho, co člověk
          potřebuje vědět první — co to je, v čem to počítá, kolik je teď. Hlídání
          zásob, cena, díly, zobrazení, výroba a kasa jsou za „Další nastavení". */}
      <Modal open={showForm} onClose={() => setShowForm(false)} size="lg"
        title={editing ? t('Upravit položku') : t('Nová položka')}
        subtitle={editing ? editing.name : t('Přidej novou zásobu do skladu.')}
        footer={<>
          <Button variant="secondary" onClick={() => setShowForm(false)}>{t('Zrušit')}</Button>
          <Button type="submit" form={idFormulare} variant="primary" icon="check" loading={saving}>{t('Uložit položku')}</Button>
        </>}>
        <form id={idFormulare} onSubmit={save} noValidate className="space-y-6">
          {/* Základ (kolo 2 štafety): čtyři věci, bez kterých položka nevznikne — název, kategorie, jednotka,
              kolik je teď. Značka, hlídání, cena a ostatní jsou v „Dalších údajích“. */}
          <section className="space-y-4" aria-label={t('Základní údaje')}>
            <Field id="sklad-f-nazev" label={t('Název')} error={chybaNazvu || undefined}>
              <input id="sklad-f-nazev" value={form.name} aria-invalid={chybaNazvu ? true : undefined}
                onChange={e => { setForm(f => ({ ...f, name: e.target.value })); if (chybaNazvu) setChybaNazvu(''); }}
                // N72: nová položka začíná psaním názvu — kurzor rovnou v poli (dřív na křížku okna). Úprava ne: tam se čte.
                autoFocus={!editing}
                placeholder={t('Např. Mléko plnotučné')} className={inputClass} />
            </Field>
            <div>
              <p className="field-label" id="sklad-f-kat">{t('Kategorie')}</p>
              {/* Vybraná kategorie jako jedno pole; seznam se rozbalí až na klepnutí (dřív 4–6 řádků 52 vždy). */}
              <button type="button" aria-expanded={katOtevrena} aria-controls="sklad-f-kat-seznam" aria-labelledby="sklad-f-kat sklad-f-kat-hodnota"
                onClick={() => setKatOtevrena(o => !o)}
                className={`${inputClass} flex items-center justify-between gap-3 text-left`}>
                <span id="sklad-f-kat-hodnota" className={`min-w-0 truncate ${form.categoryId == null ? 'text-black/55' : 'font-medium text-[#16181A]'}`}>
                  {form.categoryId != null ? (pathOfId(categories, form.categoryId) || findById(categories, form.categoryId)?.name) : t('Bez kategorie')}
                </span>
                <Icon name="chevron" size={16} className={`shrink-0 text-black/55 transition-transform ${katOtevrena ? 'rotate-180' : ''}`} />
              </button>
              {katOtevrena && (
                <div id="sklad-f-kat-seznam" className="sloupec sloupec-2 mt-2 pop-in">
                  {(flatCats.length > 0 || orphanNames.length > 0) && (
                    <div role="group" aria-labelledby="sklad-f-kat" className="sloupec sloupec-2 max-h-64 overflow-y-auto scrollbar-thin">
                      {flatCats.map(({ cat: c, depth }) => (
                        <div key={c.id} style={depth ? { paddingLeft: depth * 16 } : undefined} className="min-w-0">
                          <VolbaRadek vybrano={form.categoryId === c.id} onClick={() => { pickCategory(c.id); setKatOtevrena(false); }} ikona={form.categoryId === c.id ? 'check' : undefined}
                            titul={c.zOrganizace ? `${c.name} · ${t('z organizace')}` : c.name} />
                        </div>
                      ))}
                      {orphanNames.map(c => (
                        <VolbaRadek key={c} vybrano={false} titul={c} ikona="plus" onClick={async () => {
                          if (await createCategory(c)) {
                            const created = lastCats.current.find((x: any) => x.name === c);
                            if (created) { pickCategory(created.id); setKatOtevrena(false); }
                          }
                        }} />
                      ))}
                    </div>
                  )}
                  {smiKategorie && (
                    // Nová kategorie: pole L→R a pod ním výběr + Přidat ½ + ½; od sm jedna řada 52.
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]">
                      <input value={newCatInline} onChange={e => setNewCatInline(e.target.value)} placeholder={t('Nová kategorie')}
                        aria-label={t('Nová kategorie')}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addInlineCategory(); } }}
                        className={`${inputClass} col-span-2 sm:col-span-1 min-w-0`} />
                      <select value={inlineParent} onChange={e => setInlineParent(e.target.value)}
                        aria-label={t('Kam novou kategorii zařadit')}
                        className={`${inputClass} min-w-0`}>
                        <option value="">{t('Hlavní')}</option>
                        {flatOwnCats.map(({ cat: c, depth }) => (
                          <option key={c.id} value={String(c.id)}>{' '.repeat(depth * 2)}{t('pod {nazev}', { nazev: c.name })}</option>
                        ))}
                      </select>
                      <Button type="button" variant="secondary" size="lg" icon="plus" onClick={async () => { await addInlineCategory(); setKatOtevrena(false); }} loading={addingCat} disabled={!newCatInline.trim()} className="!px-5">{t('Přidat')}</Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* 2. V čem to počítáš — jednotka stavu, a když se bere po částech, co jedno balení obsahuje. */}
          <section className="space-y-3" aria-labelledby="sklad-f-jednotka-l">
            <p id="sklad-f-jednotka-l" className="field-label !mb-0">{t('V čem to počítáš')}</p>
            {/* Jednotky mřížkou stejných dílů (4 + „Jiná…" přes dva na telefonu, 7 v řadě od sm). */}
            <div role="group" aria-labelledby="sklad-f-jednotka-l" className="grid grid-cols-4 gap-2 sm:grid-cols-7">
              {NABIDKA_JEDNOTEK.map(u => (
                <VolbaDil key={u} vybrano={!vlastniJednotka && form.unit === u} onClick={() => { setJinaJednotka(false); setForm(f => ({ ...f, unit: u })); }}>
                  {u === 'balení' ? t('balení') : u /* i18n-ok: „balení" je hodnota jednotky v datech; text kreslí t() */}
                </VolbaDil>
              ))}
              <VolbaDil vybrano={vlastniJednotka} className="col-span-2 sm:col-span-1"
                onClick={() => { setJinaJednotka(true); setForm(f => ({ ...f, unit: jeZNabidky(f.unit) ? '' : f.unit })); }}>{t('Jiná…')}</VolbaDil>
            </div>
            {vlastniJednotka && (
              <Field id="sklad-f-jednotka" label={t('Vlastní jednotka')} hint={t('Např. lahev, krabička, pytel — tak se bude psát u každého čísla.')}>
                <input id="sklad-f-jednotka" autoFocus={jinaJednotka && !form.unit} value={form.unit} onChange={e => setForm(f => ({ ...f, unit: e.target.value }))}
                  placeholder={t('lahev')} maxLength={20} className={`${inputClass} sm:!w-60`} />
              </Field>
            )}
            {/* Obsah balení (N29): u kg a litrů se nenabízí vůbec („1 kg obsahuje 0,7 —“ nedávalo smysl),
                u kusů až na vyžádání, u balení a vlastní jednotky rovnou. Vyplněná hodnota je vidět vždy. */}
            {ukazBaleni ? (
              <div className="well p-4 space-y-2">
                <label htmlFor="sklad-f-baleni" className="field-label !text-[#16181A]">{t('1 {j} obsahuje', { j: jednotka })}</label>
                <div className="grid grid-cols-2 gap-2">
                  <PoleMnozstvi id="sklad-f-baleni" value={form.packageSize} onChange={v => setForm(f => ({ ...f, packageSize: v }))} desetinne
                    placeholder={balKat?.defaultPackageSize ? pocetDoPole(balKat.defaultPackageSize) : '0,7'} />
                  <select aria-label={t('Jednotka obsahu')} value={form.contentUnit} onChange={e => setForm(f => ({ ...f, contentUnit: e.target.value }))}
                    className={`${inputClass} min-w-0`}>
                    {balKat?.contentUnit ? <option value="">{balKat.contentUnit}</option> : <option value="" disabled>{t('jednotka')}</option>}
                    {CONTENT_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                <p className="t-meta text-pretty">
                  {vedeni.baleni?.zKategorie
                    ? t('Z kategorie „{k}“: {v} {o}. Vlastní hodnota ji přebije.', { k: findById(categories, form.categoryId)?.name ?? '', v: fmtAmount(vedeni.baleni.velikost), o: vedeni.baleni.jednotka })
                    : t('Vyplň u věcí, ze kterých se bere po částech (láhev 0,7 l, pytel kávy 1 kg). U kusového zboží nech prázdné.')}
                </p>
              </div>
            ) : jdeBaleni ? (
              <Button type="button" variant="ghost" size="sm" icon="plus" className="-ml-2" onClick={() => setBaleniOtevrene(true)}>
                {t('Bere se po částech? Doplnit obsah')}
              </Button>
            ) : null}
            <p className="t-meta text-pretty" aria-live="polite">{vetaVedeni}</p>
          </section>

          {/* 3. Kolik je teď */}
          <section className="space-y-3" aria-labelledby="sklad-f-stav">
            <p id="sklad-f-stav" className="sr-only">{t('Kolik je teď')}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="sklad-f-q" className="field-label">{vedeni.baleni ? t('Zavřených balení') : t('Aktuální množství')}</label>
                <PoleMnozstvi id="sklad-f-q" invalid={vadnePole === 'sklad-f-q'} value={form.quantity} onChange={v => setForm(f => ({ ...f, quantity: v }))}
                  jednotka={jednotka} krok={1} desetinne={desMnozstvi} velikost="lg" nazev={form.name.trim() || undefined} />
              </div>
              {vedeni.baleni && (
                <div>
                  <label htmlFor="sklad-f-nacate" className="field-label">{t('V načatém balení zbývá')}</label>
                  <PoleMnozstvi id="sklad-f-nacate" value={form.openAmount} onChange={v => setForm(f => ({ ...f, openAmount: v }))}
                    jednotka={obsahJ} desetinne velikost="lg" zarovnat="center" placeholder="0" />
                </div>
              )}
            </div>
            {vedeni.baleni && celkem != null && (
              <p className="t-meta tabular-nums text-pretty" aria-live="polite">
                <span className="font-medium text-[#16181A]">
                  {t('{n} × {v} {o} + {z} {o} = {c} {o} celkem', { n: pocetDoPole(dec(form.quantity)), v: fmtAmount(vedeni.baleni.velikost), o: obsahJ, z: pocetDoPole(dec(form.openAmount)), c: fmtAmount(celkem) })}
                </span>
                {' · '}{t('Odpisy (ruční i z kasy) berou nejdřív z načatého, pak načnou další balení.')}
              </p>
            )}
          </section>

          {/* Další nastavení — sbalené; souhrn říká, co je vyplněné. */}
          <section className="space-y-4" aria-labelledby="sklad-f-dalsi-l">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Button type="button" variant="ghost" size="sm" iconAfter="chevron" aria-expanded={dalsi} aria-controls="sklad-f-dalsi"
                className={`-ml-2 ${dalsi ? '[&_svg]:rotate-180' : ''}`} onClick={() => setDalsi(d => !d)}>
                <span id="sklad-f-dalsi-l">{t('Další údaje')}</span>
              </Button>
              {!dalsi && <p className="t-meta min-w-0 flex-1 truncate">{souhrnDalsich}</p>}
            </div>
            {!dalsi && (
              <p className="t-meta -mt-2 text-pretty">
                {editing ? t('Značka, hlídání zásob, cena a dodavatel, dílčí díly, zobrazení, výroba a použití v kase.') : t('Značka, hlídání zásob, cena a dodavatel, dílčí díly, zobrazení.')}
              </p>
            )}
            {dalsi && (
              <div id="sklad-f-dalsi" className="space-y-6">
                <Field id="sklad-f-znacka" label={t('Značka')}>
                  <input id="sklad-f-znacka" value={form.brand} onChange={e => setForm(f => ({ ...f, brand: e.target.value }))} placeholder={t('Např. Stanislaw')} className={inputClass} />
                </Field>
                <section className="space-y-3" aria-labelledby="sklad-f-hlidani">
                  <p id="sklad-f-hlidani" className="t-label">{t('Hlídání zásob · v {jednotka}', { jednotka: jednotkaPrahu })}</p>
                  <p className="t-meta -mt-1 text-pretty">{t('Pod „Upozornit při“ se položka objeví v Dochází a v nákupním seznamu, pod „Kriticky“ jde nahoru. Maximum je cíl, na který nákup doplňuje.')}</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div>
                      <label htmlFor="sklad-f-min" className="field-label flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-wait" aria-hidden /> {t('Upozornit při')}</label>
                      <PoleMnozstvi id="sklad-f-min" invalid={vadnePole === 'sklad-f-min'} value={form.minQuantity} onChange={v => { setForm(f => ({ ...f, minQuantity: v })); if (vadnePole === 'sklad-f-min') setVadnePole(null); }} jednotka={jednotkaPrahu} desetinne={desPrahy} />
                    </div>
                    <div>
                      <label htmlFor="sklad-f-krit" className="field-label flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-bad" aria-hidden /> {t('Kriticky málo při')}</label>
                      <PoleMnozstvi id="sklad-f-krit" invalid={vadnePole === 'sklad-f-krit'} value={form.criticalQuantity} onChange={v => { setForm(f => ({ ...f, criticalQuantity: v })); if (vadnePole === 'sklad-f-krit') setVadnePole(null); }} jednotka={jednotkaPrahu} desetinne={desPrahy} />
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <label htmlFor="sklad-f-max" className="field-label">{t('Max. množství')}</label>
                      <PoleMnozstvi id="sklad-f-max" invalid={vadnePole === 'sklad-f-max'} value={form.maxQuantity} onChange={v => { setForm(f => ({ ...f, maxQuantity: v })); if (vadnePole === 'sklad-f-max') setVadnePole(null); }} jednotka={jednotkaPrahu} desetinne={desPrahy} />
                    </div>
                  </div>
                  {balKat?.thresholdUnit === 'content' && (
                    <p className="note note-info text-[13px]">
                      {t('Kategorie „{nazev}" hlídá zásoby podle obsahu, ne podle počtu balení — započítá se i zbytek v načatém balení.', { nazev: findById(categories, form.categoryId)?.name })}
                    </p>
                  )}
                </section>

                {/* Dílčí díly: pojmenované porce, které pak receptury jen vybírají — místo aby se 0,02 přepisovalo u každého drinku. */}
                <section className="space-y-2" aria-labelledby="sklad-f-dily">
                  <p id="sklad-f-dily" className="t-label">{t('Dílčí díly')}</p>
                  <p className="t-meta -mt-1 text-pretty">{t('Pojmenované porce (panák 0,04 l), které pak v receptuře jen vybereš místo psaní čísla.')}</p>
                  {(form.portions ?? []).map((p, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <input value={p.name} placeholder={t('panák')} aria-label={t('Název dílu {n}', { n: idx + 1 })}
                        onChange={e => setForm(f => ({ ...f, portions: f.portions.map((x, i) => i === idx ? { ...x, name: e.target.value } : x) }))}
                        className={`${inputClass} flex-1 min-w-0`} />
                      <PoleMnozstvi value={p.amount} placeholder="0,04" desetinne jednotka={vedeni.odepisujeV} ariaLabel={t('Množství dílu {n}', { n: idx + 1 })}
                        onChange={v => setForm(f => ({ ...f, portions: f.portions.map((x, i) => i === idx ? { ...x, amount: v } : x) }))}
                        className="!w-32 shrink-0" />
                      <Button type="button" variant="ghost" size="sm" iconOnly icon="trash" aria-label={t('Odebrat díl {nazev}', { nazev: p.name || idx + 1 })}
                        onClick={() => setForm(f => ({ ...f, portions: f.portions.filter((_, i) => i !== idx) }))} />
                    </div>
                  ))}
                  <Button type="button" variant="ghost" size="sm" icon="plus"
                    onClick={() => setForm(f => ({ ...f, portions: [...(f.portions ?? []), { name: '', amount: '' }] }))}>
                    {t('Přidat díl')}
                  </Button>
                </section>

                <section className="space-y-3" aria-labelledby="sklad-f-dodavatel">
                  <p id="sklad-f-dodavatel" className="t-label">{t('Cena a dodavatel · volitelné')}</p>
                  {/* Pole znamená cenu BALENÍ, když má položka velikost balení (vlastní nebo
                      z kategorie), jinak cenu jednotky — popisek i přípona se řídí tím, co
                      právě znamená, a při změně velikosti balení se přepnou (lib/recipeCost). */}
                  {ma('sklad.ceny_upravit') && (
                    <Field id="sklad-f-cena" label={cenaZaBaleni ? t('Cena za balení') : t('Cena za jednotku')}
                      hint={cenaZaBaleni ? t('Co stojí jedno balení ({v} {o}). Z toho se počítá hodnota zásob a marže.', { v: fmtAmount(vedeni.baleni?.velikost ?? dec(form.packageSize)), o: obsahJ || jednotka }) : t('Co stojí 1 {j}. Z toho se počítá hodnota zásob a marže.', { j: jednotka })}>
                      <PoleMnozstvi id="sklad-f-cena" invalid={vadnePole === 'sklad-f-cena'} value={form.unitCost} onChange={v => { setForm(f => ({ ...f, unitCost: v })); if (vadnePole === 'sklad-f-cena') setVadnePole(null); }} desetinne placeholder="0"
                        jednotka={cenaZaBaleni ? symbol : `${symbol}/${jednotka}`} className="sm:!w-60" />
                    </Field>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field id="sklad-f-dod" label={t('Název dodavatele')} hint={t('Podle dodavatele se skládá nákupní seznam.')}>
                      <input id="sklad-f-dod" value={form.supplier} onChange={e => setForm(f => ({ ...f, supplier: e.target.value }))} placeholder={t('Např. Velkoobchod s.r.o.')} className={inputClass} list="managero-suppliers" />
                    </Field>
                    <Field id="sklad-f-url" label={t('Odkaz na objednání')} hint={t('S odkazem jde objednat jedním klepnutím ze seznamu.')}>
                      <input id="sklad-f-url" type="url" inputMode="url" value={form.supplierUrl} onChange={e => setForm(f => ({ ...f, supplierUrl: e.target.value }))} placeholder="https://..." className={inputClass} />
                    </Field>
                  </div>
                </section>

                <section className="space-y-3" aria-labelledby="sklad-f-zobrazeni">
                  <p id="sklad-f-zobrazeni" className="t-label">{t('Zobrazení')}</p>
                  <Field id="sklad-f-popis" label={t('Krátký popis')} hint={t('Uvidí ho obsluha rovnou na kartě.')}>
                    <textarea id="sklad-f-popis" value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} rows={2}
                      placeholder={t('Např. medová, jemná, pro začátečníky')}
                      className={`${inputClass} resize-none`} />
                  </Field>
                  <ul className="list">
                    <SwitchRow title={t('Momentálně nevedeme')}
                      hint={t('Zůstane v katalogu, ale zmizí z aktivního skladu i z hlídání zásob. Až přijde, jedním klepnutím ji vrátíš.')}
                      checked={form.archived} onChange={v => setForm(f => ({ ...f, archived: v }))} />
                    <SwitchRow title={t('Jen ve své kategorii')}
                      hint={t('V přehledu „Vše“ se nezobrazí — uvidíš ji až po otevření kategorie. Hlídání zásob funguje dál.')}
                      checked={form.hideFromOverview} onChange={v => setForm(f => ({ ...f, hideFromOverview: v }))} />
                    <li className="py-3">
                      <p className="text-sm font-medium text-[#16181A]" id="sklad-f-zvyraznit">{t('Zvýraznit zákazníkům')}</p>
                      <p className="t-meta mt-0.5 mb-2">{t('Na sdílené stránce dostane odznak a řadí se nahoru.')}</p>
                      <Segmented ariaLabel={t('Zvýraznit zákazníkům')} size="sm" value={(form.highlight || 'nic') as 'nic' | 'new' | 'tip'}
                        onChange={v => setForm(f => ({ ...f, highlight: v === 'nic' ? '' : v }))}
                        options={[{ id: 'nic', label: t('Nic') }, { id: 'new', label: t('Novinka') }, { id: 'tip', label: t('Tip') }]} />
                    </li>
                  </ul>
                </section>

                {/* Druhá strana provázání: co se z téhle položky na kase prodává. Bez toho člověk mění gramáž nebo cenu naslepo. */}
                {editing && smiReceptury && (
                  <ItemRecipeLinks
                    item={{ id: editing.id, name: editing.name }}
                    links={posUsage[String(editing.id)] ?? []}
                    unitLabel={vedeni.odepisujeV}
                    onChanged={next => setPosUsage(u => ({ ...u, [String(editing.id)]: next }))}
                    onOpenRecipe={pid => { setShowForm(false); onNavigate?.('recipes', pid); }}
                  />
                )}
                {/* Z čeho se položka dělá — když ji vyrábíme sami. */}
                {editing && (
                  <ProductionRecipe
                    item={{ id: editing.id, name: editing.name, unit: editing.unit }}
                    items={items.filter(i => !i.archived)}
                    onSaved={r => setItems(prev => prev.map(x => x.id === r.itemId
                      ? { ...x, madeInHouse: r.madeInHouse, batchYield: r.batchYield, productionLabel: r.productionLabel || null } : x))}
                  />
                )}

                {editing && itemLog.length > 0 && (
                  <section className="space-y-2">
                    <Button type="button" variant="ghost" size="sm" iconAfter="chevron" aria-expanded={logOpen}
                      className={logOpen ? '[&_svg]:rotate-180' : ''} onClick={() => setLogOpen(o => !o)}>
                      {t('Historie změn ({n})', { n: itemLog.length })}
                    </Button>
                    {logOpen && (
                      <ul className="list max-h-56 overflow-y-auto scrollbar-thin">
                        {itemLog.map((l: any) => {
                          const delta = Number(l.newQuantity) - Number(l.oldQuantity);
                          // Odpis podle receptury často ubere jen z načatého balení —
                          // kusy se nezmění a bez tohohle by řádek hlásil „0".
                          const openDelta = l.oldOpen != null && l.newOpen != null
                            ? Math.round((Number(l.newOpen) - Number(l.oldOpen)) * 1000) / 1000 : 0;
                          const label = delta !== 0
                            ? (delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`)
                            : openDelta !== 0
                              ? `${openDelta > 0 ? '+' : '−'}${Math.abs(openDelta).toLocaleString(loc, { maximumFractionDigits: 3 })}${l.contentUnit ? ' ' + l.contentUnit : ''}`
                              : '0';
                          const tone = delta || openDelta;
                          return (
                            <ListRow key={l.id}
                              title={`${l.userName ?? t('Někdo')}${l.note ? ` · ${l.note}` : ''}`}
                              meta={new Date(l.createdAt).toLocaleDateString(loc, { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}
                              value={<span className={tone > 0 ? 'text-ok-ink' : tone < 0 ? 'text-bad-ink' : 'text-black/55'}>{label}</span>} />
                          );
                        })}
                      </ul>
                    )}
                  </section>
                )}
              </div>
            )}
          </section>
          {formErr && <p ref={chybaRef} className="note note-danger" role="alert">{formErr}</p>}
        </form>
        {/* Poznámky k položce mimo formulář (vlastní pole, vlastní tlačítko) — jen u existující položky. */}
        {editing && <Poznamky typ="inventory_item" id={editing.id} className="mt-6" />}
      </Modal>

      {/* Lišta, ze které tenhle vzor vzešel — teď už sdílená komponenta,
          takže vypadá stejně tady i ve frontách ke schválení. */}
      {selecting && (
        <BulkBar
          count={selected.size}
          totalLabel={t('Vybrat vše ({n})', { n: filtered.length })}
          onSelectAll={() => setSelected(new Set(filtered.map(i => i.id)))}
          onExit={exitSelection}
          actions={[
            ...(smiUpravit ? [{ label: t('Upravit'), primary: true, onClick: () => setShowBulk(true) }] : []),
            ...(smiUpravit ? [{ label: showArchived ? t('Naskladnit') : t('Odložit', {}, 'sklad'),
              onClick: async () => { if (await bulkPatch({ archived: !showArchived })) exitSelection(); } }] : []),
            ...(smiMazat ? [{ label: t('Smazat'), danger: true, onClick: bulkDelete }] : []),
          ]}
        />
      )}

      {showBulk && (
        <BulkEditModal
          count={selected.size}
          vybrane={items.filter(i => selected.has(i.id))}
          pk={pk}
          categories={categories}
          symbol={symbol}
          smiCenu={ma('sklad.ceny_upravit')}
          onClose={() => setShowBulk(false)}
          onApply={async patch => {
            const ok = await bulkPatch(patch);
            if (ok) { setShowBulk(false); exitSelection(); }
            return ok;
          }}
        />
      )}

      {showCats && (
        <CategoryManager
          categories={categories}
          onClose={() => setShowCats(false)}
          onChanged={load}
          createCategory={createCategory}
          potvrdit={setPotvrzeni}
        />
      )}

      <datalist id="managero-suppliers">
        {suppliers.map(sp => <option key={sp.id} value={sp.name} />)}
      </datalist>

      {showSuppliers && (
        <DodavateleOkno suppliers={suppliers} polozky={items} smiUpravit={ma('dodavatele.upravit')} smiObjednavky={ma('nakup.zobrazit')}
          onClose={() => setShowSuppliers(false)} onChanged={nactiDodavatele} potvrdit={setPotvrzeni}
          // „Objednat" u dodavatele: okno se zavře a otevře se nákupní seznam jen s jeho položkami.
          onObjednat={jmeno => { setShowSuppliers(false); setShoppingSupplier(jmeno); setShowShopping(true); }} />
      )}

      {showStocktake && (
        <StocktakeModal smiZahajit={ma('inventura.spravovat')} smiDokoncit={ma('inventura.dokoncit')} smiZtraty={ma('finance.ztraty')} onClose={() => { setShowStocktake(false); obnovDataWidgetu('/api/stocktake'); }} onApplied={load} />
      )}

      <Modal open={showReports} onClose={() => setShowReports(false)} size="md" title={t('Hlášení ze skladu')}
        subtitle={t('Co tým nahlásil jako docházející nebo chybějící.')}>
        {reports.length === 0 ? (
          <p className="t-meta">{t('Žádná hlášení od týmu.')}</p>
        ) : (
          <ul className="list">
            {reports.map(r => {
              let list: any[] = [];
              try { list = typeof r.items === 'string' ? JSON.parse(r.items) : (r.items ?? []); } catch { list = []; }
              const done = r.status === 'done';
              const nazvy = list.map((it: any) =>
                typeof it === 'string' ? it
                  : typeof it === 'number' ? (items.find(x => x.id === it)?.name ?? t('Položka #{id}', { id: it }))
                    : `${it.name ?? it.title ?? '?'}${it.quantity ? ` — ${it.quantity}` : ''}${it.note ? ` (${it.note})` : ''}`);
              return (
                <li key={r.id}>
                  <ListRow as="div"
                    lead={<Avatar emoji={r.author_avatar} size="sm" />}
                    title={nazvy.length > 0 ? nazvy.join(', ') : t('Bez položek')}
                    meta={[r.author_name ?? t('Zaměstnanec'),
                      new Date(r.created_at).toLocaleDateString(loc, { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }),
                      r.note ? `„${r.note}"` : null].filter(Boolean).join(' · ')}
                    right={!done ? <Chip tone="wait" size="sm">{t('nové')}</Chip> : undefined}
                    actions={<>
                      <Button variant="secondary" size="sm" icon="cart" onClick={() => {
                        const wanted: Item[] = [];
                        list.forEach((it: any) => {
                          const id = typeof it === 'number' ? it : it?.id;
                          const found = items.find(x => x.id === id)
                            ?? items.find(x => x.name === (typeof it === 'string' ? it : it?.name));
                          if (found && !wanted.some(w => w.id === found.id)) wanted.push(found);
                        });
                        setShoppingExtra(wanted);
                        setShowReports(false);
                        setShoppingSupplier(null);
                        setShowShopping(true);
                      }}>{t('Do nákupu')}</Button>
                      <Button variant={done ? 'ghost' : 'primary'} size="sm" onClick={async () => {
                        const res = await fetch('/api/inventory/reports', {
                          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ id: r.id, status: done ? 'new' : 'done' }),
                        }).catch(() => null);
                        if (res?.ok) {
                          setReports(prev => prev.map(x => x.id === r.id ? { ...x, status: done ? 'new' : 'done' } : x));
                          obnovDataWidgetu('/api/inventory/reports');
                        } else showNotice(t('Uložení se nepodařilo.'), 'bad');
                      }}>{done ? t('Znovu otevřít') : t('Vyřízeno')}</Button>
                    </>}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </Modal>

      {showShopping && (
        <NakupniSeznamOkno
          suppliers={suppliers}
          polozky={radkyNakupu}
          kategorie={categories}
          dodavatel={shoppingSupplier}
          smiObjednat={smiObjednat}
          smiOdeslat={ma('nakup.odeslat')}
          onClose={() => { setShowShopping(false); setShoppingExtra([]); setShoppingSupplier(null); }}
          onOrdered={(count, zadano) => {
            setShowShopping(false);
            setShoppingExtra([]);
            setShoppingSupplier(null);
            if (count > 0) {
              showNotice(count === zadano ? t('Vytvořeno: {n, plural, one {# objednávka} few {# objednávky} other {# objednávek}}.', { n: count }) : t('Vytvořeno {n} z {celkem, plural, one {# objednávka} few {# objednávky} other {# objednávek}} — zbytek zkus znovu.', { n: count, celkem: zadano }), count === zadano ? undefined : 'bad');
              obnovDataWidgetu('/api/orders');
            } else {
              showNotice(t('Objednávku se nepodařilo vytvořit.'), 'bad');
            }
          }}
        />
      )}
      {/* Potvrzení až na konci: otevírá se i nad oknem kategorií a dodavatelů. */}
      {potvrzeni && <OknoPotvrzeni p={potvrzeni} onZavrit={() => setPotvrzeni(null)} />}
    </>
  );
}

/* ---------- Bulk edit ---------- */
// Only the ticked fields are sent, so a bulk edit changes exactly what was asked
// for and leaves everything else on each item alone.
const bulkFields = (t: PrekladFn): { key: string; label: string; kind: 'text' | 'number' | 'url' | 'multiline' | 'category' }[] => [
  { key: 'categoryId', label: t('Kategorie'), kind: 'category' },
  { key: 'brand', label: t('Značka'), kind: 'text' },
  { key: 'description', label: t('Popis'), kind: 'multiline' },
  { key: 'unit', label: t('Jednotka'), kind: 'text' },
  { key: 'packageSize', label: t('Velikost balení'), kind: 'number' },
  { key: 'minQuantity', label: t('Upozornit při'), kind: 'number' },
  { key: 'criticalQuantity', label: t('Kriticky málo při'), kind: 'number' },
  { key: 'maxQuantity', label: t('Max. množství'), kind: 'number' },
  // Hromadně se mění položky s balením i bez: pole je u nich cena balení, jinak jednotky.
  { key: 'unitCost', label: t('Cena (za balení, jinak za jednotku)'), kind: 'number' },
  { key: 'supplier', label: t('Dodavatel'), kind: 'text' },
  { key: 'supplierUrl', label: t('Odkaz na objednání'), kind: 'url' },
];

function BulkEditModal({ count, vybrane, pk, categories, symbol, smiCenu, onClose, onApply }: {
  count: number;
  /** Vybrané položky a balení jejich kategorií — podle nich se u čísel ukáže jednotka. */
  vybrane: Item[];
  pk: PackagingLookup;
  categories: Category[];
  symbol: string;
  smiCenu: boolean;
  onClose: () => void;
  onApply: (patch: Record<string, any>) => Promise<boolean>;
}) {
  const t = useT('sprava');
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const flat = useMemo(() => flattenTree(categories), [categories]);
  const pole = bulkFields(t).filter(f => f.key !== 'unitCost' || smiCenu);
  const chosen = pole.filter(f => on[f.key]);

  const [chyba, setChyba] = useState<string | null>(null);

  // Jednotky, ve kterých se číslo zapíše (stejné pravidlo jako formulář položky); nová jednotka
  // a kategorie z tohohle okna platí hned. Jedna společná stojí v poli, různé vypíše věta pod ním.
  const jednotkyPole = (klic: string): string[] => {
    if (klic === 'unitCost') return [symbol];
    const novaKat = on.categoryId && values.categoryId ? Number(values.categoryId) : null;
    const j = vybrane.map(i => {
      const baleni = pk(novaKat ? { categoryId: novaKat } : i);
      const v = vedeniPolozky({ ...i, unit: on.unit ? values.unit : i.unit }, baleni);
      return klic === 'packageSize' ? (v.baleni?.jednotka ?? String(i.contentUnit || baleni?.contentUnit || '').trim()) : v.prahyV;
    });
    return [...new Set(j.filter(Boolean))];
  };

  const apply = async () => {
    const patch: Record<string, any> = {};
    const spatne: string[] = [];
    chosen.forEach(f => {
      const raw = values[f.key] ?? '';
      if (f.kind === 'category') { if (raw) patch.categoryId = Number(raw); return; }
      // Textové pole s čárkou („0,7", „4,99"): Number('4,99') je NaN. Cenu server
      // parsuje sám (lib/cena), tak jde dál jako text.
      if (f.key === 'unitCost') { if (raw.trim() !== '') patch[f.key] = raw; return; }
      if (f.kind === 'number') {
        // Nečíslo („abc", „5 ks") se neposílá: NaN by v JSONu skončilo jako null
        // a dřív z něj server udělal nulu pro všechny vybrané položky.
        if (raw.trim() === '') return;
        const p = pocetZPole(raw, true);
        if (!p.ok || p.hodnota == null) { spatne.push(f.label); return; }
        patch[f.key] = p.hodnota;
        return;
      }
      patch[f.key] = raw;   // empty string clears the field on purpose
    });
    if (spatne.length) {
      setChyba(t('{pole}: napiš číslo, třeba 12 nebo 0,5.', { pole: spatne.join(', ') }));
      return;
    }
    setChyba(null);
    setBusy(true);
    await onApply(patch);
    setBusy(false);
  };

  return (
    <Modal open onClose={onClose} size="md" title={t('Hromadná úprava')}
      subtitle={t('Změní se {n, plural, one {# položka} few {# položky} other {# položek}} — jen zaškrtnutá pole.', { n: count })}
      footer={<>
        <Button variant="secondary" onClick={onClose}>{t('Zrušit')}</Button>
        <Button variant="primary" loading={busy} disabled={chosen.length === 0} onClick={apply}>
          {t('Použít na {n, plural, one {# položka} few {# položky} other {# položek}}', { n: count })}
        </Button>
      </>}>
      {chyba && <p className="note note-danger mb-3" role="alert">{chyba}</p>}
      <ul className="list">
        {pole.map(f => {
          const id = `sklad-hromadne-${f.key}`;
          return (
            <li key={f.key} className="py-1">
              <label className="flex items-center gap-3 cursor-pointer min-h-11">
                <input type="checkbox" checked={!!on[f.key]}
                  onChange={e => setOn(v => ({ ...v, [f.key]: e.target.checked }))}
                  className="h-5 w-5 shrink-0 accent-[#16181A]" />
                <span className="text-sm font-medium text-[#16181A]">{f.label}</span>
              </label>
              {on[f.key] && (
                <div className="mt-1 mb-2.5">
                  {f.kind === 'category' ? (
                    <select id={id} aria-label={f.label} value={values[f.key] ?? ''} onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))}
                      className={inputClass}>
                      <option value="">{t('— vyber kategorii —')}</option>
                      {flat.map(({ cat: c, depth }) => (
                        <option key={c.id} value={String(c.id)}>{' '.repeat(depth * 2)}{c.name}{c.zOrganizace ? ` · ${t('z organizace')}` : ''}</option>
                      ))}
                    </select>
                  ) : f.kind === 'number' ? (() => {
                    const j = jednotkyPole(f.key);
                    return <>
                      <PoleMnozstvi id={id} ariaLabel={j.length === 1 ? `${f.label} (${j[0]})` : f.label} desetinne zarovnat="left"
                        value={values[f.key] ?? ''} onChange={x => setValues(v => ({ ...v, [f.key]: x }))}
                        jednotka={j.length === 1 ? j[0] : undefined} />
                      {j.length > 1 && <p className="t-meta mt-1.5 text-pretty">{t('Každá položka ve své jednotce: {jednotky}.', { jednotky: j.join(', ') })}</p>}
                    </>;
                  })() : f.kind === 'multiline' ? (
                    <textarea id={id} aria-label={f.label} rows={2} value={values[f.key] ?? ''} onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))}
                      placeholder={t('Prázdné pole popis smaže')}
                      className={`${inputClass} resize-none`} />
                  ) : (
                    <input id={id} aria-label={f.label} type={f.kind === 'url' ? 'url' : 'text'}
                      value={values[f.key] ?? ''} onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))}
                      placeholder={t('Prázdné pole hodnotu smaže')}
                      className={inputClass} />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

/* ---------- One category chip in the item form ---------- */
// Vybraná kategorie je inkoustová pilulka (DP §3.8) — dřív limetková, jako by šlo o akci.
/** Akce řádku položky: nejvýš dvě tlačítka, zbytek v „···" (DP §3.6). */
function akcePolozky(t: PrekladFn, i: Item, h: { openEdit?: (i: Item) => void; remove?: (i: Item) => void; setArchived?: (i: Item, a: boolean) => void; objednat?: boolean }): MenuItem[] {
  return [
    // Seznam nemá pro odkaz na dodavatele místo v řádku (akce nejvýš dvě),
    // tak jde do „···" — dřív ho měl řádek i karta a kdo přes něj objednával,
    // v seznamu ho po kole 69 nenašel. Karty mají vlastní tlačítko „Objednat".
    ...(h.objednat && i.supplierUrl ? [{ label: t('Objednat u dodavatele'), icon: 'external', onClick: () => { window.open(i.supplierUrl, '_blank', 'noopener'); } }] : []),
    ...(h.openEdit ? [{ label: t('Upravit položku'), icon: 'pencil', onClick: () => h.openEdit!(i) }] : []),
    ...(h.setArchived ? [{ label: i.archived ? t('Vrátit do skladu') : t('Momentálně nevedeme'), icon: 'archive', onClick: () => h.setArchived!(i, !i.archived) }] : []),
    ...(h.remove ? [{ label: t('Smazat položku…'), icon: 'trash', danger: true, onClick: () => h.remove!(i) }] : []),
  ];
}

/** Krokovač ± (ikonová tlačítka s popiskem — dřív holé znaky − a + bez aria-label). */
function Krokovac({ i, step, children, velke }: { i: Item; step: (i: Item, d: number) => void; children?: ReactNode; velke?: boolean }) {
  const t = useT('sprava');
  const size = velke ? 'md' : 'sm';
  return (
    <span className="flex items-center gap-1">
      <Button variant="secondary" size={size} iconOnly icon="minus" aria-label={t('Ubrat — {nazev}', { nazev: i.name })} onClick={() => step(i, -1)} />
      {children}
      <Button variant="secondary" size={size} iconOnly icon="plus" aria-label={t('Přidat — {nazev}', { nazev: i.name })} onClick={() => step(i, 1)} />
    </span>
  );
}

/**
 * Množství v rozbaleném řádku Skladu na telefonu jako pole (N68). Uloží se při opuštění pole nebo Enterem;
 * co číslem není, zůstane v poli označené a nic se neodešle. Prázdné pole se vrátí na uložený stav.
 */
function MnozstviRadku({ i, desetinne, uloz }: { i: Item; desetinne: boolean; uloz: (i: Item, q: number) => void }) {
  const t = useT('sprava');
  const [text, setText] = useState<string | null>(null);
  const [vada, setVada] = useState(false);
  const potvrd = () => {
    if (text == null) return;
    const p = pocetZPole(text, desetinne);
    if (p.ok && p.hodnota == null) { setText(null); setVada(false); return; }
    if (!p.ok) { setVada(true); return; }
    setVada(false); setText(null);
    if (p.hodnota !== i.quantity) uloz(i, p.hodnota!);
  };
  return (
    <span className="relative">
      <PoleMnozstvi id={`sklad-radek-q-${i.id}`} value={text ?? pocetDoPole(i.quantity)} jednotka={i.unit} desetinne={desetinne} invalid={vada} zarovnat="center"
        ariaLabel={i.unit ? t('Množství — {nazev} ({jednotka})', { nazev: i.name, jednotka: i.unit }) : t('Množství — {nazev}', { nazev: i.name })}
        onChange={v => { setText(v); setVada(false); }} onBlur={potvrd}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); potvrd(); } else if (e.key === 'Escape' && text != null) { e.stopPropagation(); setText(null); setVada(false); } }}
        className="!w-[6.5rem]" />
      {vada && <span role="alert" className="absolute left-0 top-full mt-1 whitespace-nowrap text-xs text-[var(--bad-ink)]">{desetinne ? t('Napiš číslo, třeba 2 nebo 0,5.') : t('Napiš celé číslo.')}</span>}
    </span>
  );
}

const stavPopisek = (t: PrekladFn, st: 'ok' | 'low' | 'critical', vyroba?: boolean) =>
  st === 'critical' ? (vyroba ? t('Vyrobit') : t('Kriticky')) : st === 'low' ? (vyroba ? t('Vyrobit') : t('Dochází')) : t('OK');

/* ---------- List view: jedna karta s linkami (DP §3.6) ---------- */
function ListView({ items, step, nastavMnozstvi, desetinnaMnozstvi, openEdit, remove, pk, setArchived, selecting, selected, onToggle, onConsumed, onConsumeFail, zvyraznena }: {
  items: Item[]; step?: (i: Item, d: number) => void;
  /** Uloží napsané množství (telefon: pole mezi − a +). */
  nastavMnozstvi?: (i: Item, q: number) => void;
  /** Sloupec množství už unese desetiny (migrace proběhla). */
  desetinnaMnozstvi?: boolean;
  openEdit?: (i: Item) => void; remove?: (i: Item) => void;
  pk: PackagingLookup; setArchived?: (i: Item, archived: boolean) => void;
  selecting: boolean; selected: Set<number>; onToggle: (id: number) => void;
  onConsumed: (updated: any) => void; onConsumeFail: () => void;
  /** Právě uložená položka: krátce se podbarví, ať je po zavření okna vidět, kde v seznamu je. */
  zvyraznena?: number | null;
}) {
  const t = useT('sprava');
  const loc = useLocale();
  // Telefon (kolo 2 štafety): položka je JEDEN řádek — název a pod ním kategorie, množství vpravo na R
  // a pod ním stav slovem. Krokovač a „···" na vlastním řádku dělaly z 16 položek čtyři obrazovky (78 px
  // na položku); teď se ovládání rozbalí klepnutím jen u položky, se kterou člověk pracuje (56–64 px).
  const telefon = useJeTelefon();
  const [otevrena, setOtevrena] = useState<number | null>(null);
  return (
    <Card pad="none" className="px-5">
      <ul className="list">
        {items.map(i => {
          const st = statusOf(i, pk);
          const cu = itemContentUnit(i, pk(i));
          const mnozstvi = Number(i.packageSize) > 0 ? formatStock(i, cu, i.unit) : `${fmtAmount(Number(i.quantity) || 0)} ${i.unit}`; // N82: „12,5 ks", ne „12.5 ks"
          // Popis (jak se položka používá, co s ní) patří do meta jako na
          // Skladu zaměstnance — seznam je výchozí pohled, karty ho mají zvlášť.
          const meta = [i.brand, i.description || null, i.category || null, i.supplier || null, i.updatedAt ? `${relTime(i.updatedAt, t, loc)}${i.updatedByName ? ` · ${i.updatedByName}` : ''}` : null]
            .filter(Boolean).join(' · ');
          const menu = akcePolozky(t, i, { openEdit, remove, setArchived, objednat: true });
          const tecka = <span className={`w-2 h-2 rounded-full shrink-0 ${st === 'critical' ? 'bg-bad' : st === 'low' ? 'bg-wait' : 'bg-ok'}`} aria-hidden />;
          const cls = zvyraznena === i.id ? 'sklad-nova' : undefined;
          if (telefon && !selecting) {
            const jeOtevrena = otevrena === i.id;
            const maOvladani = !!(step || (i.archived && setArchived) || menu.length > 0);
            // Na telefonu stačí v meta to, podle čeho se položka pozná; kdo a kdy ji upravil, je v rozbalení.
            const metaTel = [i.brand, i.category || null, i.supplier || null].filter(Boolean).join(' · ');
            return (
              <li key={i.id} data-polozka={i.id} className={cls}>
                <ListRow as="div"
                  lead={tecka}
                  title={i.name}
                  meta={metaTel || undefined}
                  value={<span className="tabular-nums">{mnozstvi}</span>}
                  valueMeta={st !== 'ok' ? <span className={st === 'critical' ? 'font-semibold text-bad-ink' : 'font-semibold text-wait-ink'}>{stavPopisek(t, st, i.madeInHouse)}</span> : undefined}
                  // N68: šipka dolů a aria-expanded říkají, že řádek jde rozbalit (dřív bez jakéhokoli znaku).
                  rozbaleno={maOvladani ? jeOtevrena : undefined}
                  onClick={maOvladani ? () => setOtevrena(jeOtevrena ? null : i.id) : undefined}
                />
                {jeOtevrena && (
                  <div className="sklad-rozbal" ref={el => { el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }} role="group" aria-label={t('Ovládání: {nazev}', { nazev: i.name })}>
                    {i.updatedAt && <p className="t-meta truncate">{t('Upraveno {kdy}', { kdy: relTime(i.updatedAt, t, loc) })}{i.updatedByName ? ` · ${i.updatedByName}` : ''}</p>}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {i.archived && setArchived
                        ? <Button variant="secondary" onClick={() => setArchived(i, false)}>{t('Naskladnit')}</Button>
                        : step ? (
                          <Krokovac i={i} step={step} velke>
                            {/* N68: číslo mezi − a + je skutečné pole — 6 → 14 je jedno napsání, ne osm klepnutí a osm požadavků. */}
                            {nastavMnozstvi
                              ? <MnozstviRadku i={i} desetinne={!!desetinnaMnozstvi && jednotkaSnesDesetiny(i.unit)} uloz={nastavMnozstvi} />
                              : <span className="min-w-[3.5rem] px-1 text-center text-base font-bold tabular-nums text-[#16181A]">{mnozstvi}</span>}
                          </Krokovac>
                        ) : <span />}
                      <span className="flex items-center gap-2">
                        {openEdit && <Button variant="secondary" icon="pencil" onClick={() => openEdit(i)}>{t('Upravit')}</Button>}
                        {menu.length > 0 && <Menu size="lg" label={t('Další akce: {nazev}', { nazev: i.name })} items={menu} />}
                      </span>
                    </div>
                  </div>
                )}
              </li>
            );
          }
          return (
            <li key={i.id} data-polozka={i.id} className={cls}>
              <ListRow as="div"
                lead={selecting
                  ? <SelectBox checked={selected.has(i.id)} onChange={() => onToggle(i.id)} label={t('Vybrat {nazev}', { nazev: i.name })} />
                  : tecka}
                title={i.name}
                meta={meta || undefined}
                // v4 (P15): stav pod meta na ose textu — v ocasu posouval množství o šířku chipu
                // (sloupec čísel na 1030 / 1103 px).
                akceVRadku
                detail={st !== 'ok' ? <span className="mt-1 flex"><Chip tone={STAV_CHIP[st]} size="sm">{stavPopisek(t, st, i.madeInHouse)}</Chip></span> : undefined}
                value={<span className="tabular-nums">{mnozstvi}</span>}
                onClick={selecting ? () => onToggle(i.id) : undefined}
                actions={selecting ? undefined : <>
                  {Number(i.packageSize) > 0 && step && (
                    <span className="hidden sm:block"><ConsumeControl itemId={i.id} unit={cu} onDone={onConsumed} onFail={onConsumeFail} /></span>
                  )}
                  {i.archived && setArchived
                    ? <Button variant="secondary" size="sm" onClick={() => setArchived(i, false)}>{t('Naskladnit')}</Button>
                    : step ? <Krokovac i={i} step={step} /> : null}
                  {menu.length > 0 && <Menu size="sm" label={t('Další akce: {nazev}', { nazev: i.name })} items={menu} />}
                </>}
              />
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/* ---------- Grid view (karta na položku — volitelný pohled) ---------- */
function GridView({ items, step, openEdit, remove, money, pk, setArchived, selecting, selected, onToggle, onConsumed, onConsumeFail }: {
  items: Item[]; step?: (i: Item, d: number) => void; openEdit?: (i: Item) => void; remove?: (i: Item) => void;
  money: (n: number) => string; pk: PackagingLookup; setArchived?: (i: Item, archived: boolean) => void;
  selecting: boolean; selected: Set<number>; onToggle: (id: number) => void;
  onConsumed: (updated: any) => void; onConsumeFail: () => void;
}) {
  const t = useT('sprava');
  const loc = useLocale();
  // Nákupní cena balení smí mít haléře (4,99 €) — money() ji ukáže jako 5 €.
  const cena = usePrice();
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      {items.map(i => {
        const st = statusOf(i, pk);
        const pct = Math.min(100, Math.round((i.quantity / Math.max(1, i.maxQuantity)) * 100));
        const barColor = st === 'critical' ? 'bg-bad' : st === 'low' ? 'bg-wait' : 'bg-ok';
        const menu = akcePolozky(t, i, { openEdit, remove, setArchived });
        return (
          <Card key={i.id} className={`flex flex-col h-full ${selecting && selected.has(i.id) ? 'ring-2 ring-[#16181A]' : ''}`}>
            <div className="flex items-start justify-between gap-x-2 gap-y-1">
              {selecting && <SelectBox checked={selected.has(i.id)} onChange={() => onToggle(i.id)} label={t('Vybrat {nazev}', { nazev: i.name })} />}
              <div className="min-w-0 flex-1">
                <h3 className="t-card line-clamp-2">
                  {i.name}
                  {i.brand && <span className="ml-1.5 font-normal text-black/55">{i.brand}</span>}
                </h3>
                {i.description && <p className="t-meta line-clamp-2 mt-0.5">{i.description}</p>}
                <p className="t-meta line-clamp-2 mt-0.5">{i.category}{i.supplier ? ` · ${i.supplier}` : ''}</p>
              </div>
              <span className="flex items-center gap-1 shrink-0">
                {i.madeInHouse && <Chip tone="info" size="sm">{t('vyrábíme')}</Chip>}
                <Chip tone={STAV_CHIP[st]} size="sm">{stavPopisek(t, st, i.madeInHouse)}</Chip>
              </span>
            </div>
            <div className="mt-3 h-1.5 bg-black/[0.06] rounded-full overflow-hidden">
              <div className={`h-full ${barColor} rounded-full transition-[width,background-color]`} style={{ width: `${pct}%` }} />
            </div>
            {Number(i.packageSize) > 0 && (() => {
              const cu = itemContentUnit(i, pk(i));
              return (
                <div className={`mt-2.5 flex flex-wrap items-center justify-between gap-2 ${selecting ? 'hidden' : ''}`}>
                  <span className="t-meta tabular-nums min-w-0">
                    {formatStock(i, cu, i.unit)}
                    {cu ? <> · {t('celkem {mnozstvi} {jednotka}', { mnozstvi: fmtAmount(totalContent(i)), jednotka: cu })}</> : null}
                  </span>
                  {step && <ConsumeControl itemId={i.id} unit={cu} onDone={onConsumed} onFail={onConsumeFail} />}
                </div>
              );
            })()}
            <div className={`mt-auto pt-3 flex items-center justify-between gap-2 ${selecting ? 'hidden' : ''}`}>
              <div className="flex items-center gap-2">
                {step && <Button variant="secondary" size="sm" iconOnly icon="minus" aria-label={t('Ubrat — {nazev}', { nazev: i.name })} onClick={() => step(i, -1)} />}
                <span className="text-[18px] font-semibold text-[#16181A] min-w-[4rem] text-center tabular-nums">{fmtAmount(Number(i.quantity) || 0)} <span className="text-xs font-normal text-black/55">{i.unit}</span></span>
                {step && <Button variant="secondary" size="sm" iconOnly icon="plus" aria-label={t('Přidat — {nazev}', { nazev: i.name })} onClick={() => step(i, 1)} />}
              </div>
              <div className="flex items-center gap-1">
                {i.archived && setArchived ? (
                  <Button variant="secondary" size="sm" onClick={() => setArchived(i, false)}>{t('Naskladnit')}</Button>
                ) : i.supplierUrl ? (
                  <a href={i.supplierUrl} target="_blank" rel="noopener" className="btn btn-secondary btn-sm">
                    <Icon name="external" size={15} />  {t('Objednat')}
                  </a>
                ) : null}
                {menu.length > 0 && <Menu size="sm" label={t('Další akce: {nazev}', { nazev: i.name })} items={menu} />}
              </div>
            </div>
            <p className="t-meta mt-2">{t('Limit: {limit} · kriticky: {krit} {jednotka}', { limit: i.minQuantity, krit: i.criticalQuantity, jednotka: thresholdUnitLabel(pk(i), i.unit) })}{i.unitCost ? ` · ${cena(i.unitCost)}/${i.unit}` : ''}{i.updatedByName ? ` · ${relTime(i.updatedAt, t, loc)} ${i.updatedByName}` : ''}</p>
          </Card>
        );
      })}
    </div>
  );
}

/* ---------- Category management modal ---------- */
function CategoryManager({ categories, onClose, onChanged, createCategory, potvrdit }: {
  categories: Category[];
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  createCategory: (name: string, parentId?: number | null) => Promise<boolean>;
  potvrdit: (p: Potvrzeni) => void;
}) {
  const t = useT('sprava');
  const [newName, setNewName] = useState('');
  const [newParent, setNewParent] = useState('');
  const [busy, setBusy] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [packId, setPackId] = useState<number | null>(null);
  const [moveId, setMoveId] = useState<number | null>(null);
  const [prefillId, setPrefillId] = useState<number | null>(null);
  const [err, setErr] = useState('');

  // Vlastní a cizí zvlášť: kategorie z organizace (kolo 60) se tu jen čtou
  // a mají vlastní blok pod našimi. Rodič se vždy drží uvnitř skupiny
  // (server zanoření napříč podniky odmítá), takže dva stromy jsou bezpečné.
  const own = useMemo(() => categories.filter(c => !c.zOrganizace), [categories]);
  const cizi = useMemo(() => categories.filter(c => c.zOrganizace), [categories]);
  const tree = useMemo(() => buildTree(own), [own]);
  const ciziTree = useMemo(() => buildTree(cizi), [cizi]);
  const flat = useMemo(() => flattenTree(own), [own]);
  const spravuje = cizi.find(c => c.spravuje)?.spravuje ?? null;

  // Nesting has no fixed depth, so a branch renders itself.
  const renderNode = (node: TreeNode<Category>, siblings: Category[], depth: number, readOnly = false): React.ReactNode => {
    const c = node.cat;
    const idx = siblings.findIndex(s => s.id === c.id);
    const inherited = packagingSourceOf(readOnly ? cizi : own, c.name);
    return (
      <div key={c.id} className={depth === 0 ? 'py-2.5 space-y-2' : 'space-y-2'}>
        <CategoryRow
          c={c} siblings={siblings} idx={idx} busy={busy} nested={depth > 0} readOnly={readOnly}
          editing={editId === c.id} editName={editName} setEditName={setEditName}
          startEdit={() => { setEditId(c.id); setEditName(c.name); }}
          cancelEdit={() => setEditId(null)} saveRename={() => saveRename(c.id)}
          move={move} onDelete={() => del(c)}
          packOpen={packId === c.id} togglePack={() => setPackId(packId === c.id ? null : c.id)}
          moveOpen={moveId === c.id} toggleMove={() => { setMoveId(moveId === c.id ? null : c.id); setErr(''); }}
          parentOptions={readOnly ? [] : possibleParents(own, c.id)} setParent={p => setParent(c, p)}
          childCount={node.children.length}
          inheritsPackaging={!c.tracksOpen && inherited != null}
          prefillOpen={prefillId === c.id}
          togglePrefill={() => setPrefillId(prefillId === c.id ? null : c.id)}
          hasPrefill={hasDefaults(c.defaults)}
          pathLabel={target => pathOfId(own, target)}
          onToggleHide={async () => {
            const res = await fetch(`/api/inventory/categories/${c.id}`, {
              method: 'PATCH', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ hideFromOverview: !(c.hideFromOverview === true) }),
            }).catch(() => null);
            if (res?.ok) await onChanged();
            else setErr(t('Skrytí kategorie se nepodařilo uložit.'));
          }}
        />
        {!readOnly && prefillId === c.id && (
          <DefaultsEditor
            category={c}
            inherited={mergeDefaults(ancestryOfId(own, c.id).slice(0, -1).map(a => a.defaults))}
            onSaved={onChanged}
          />
        )}
        {!readOnly && packId === c.id && <PackagingEditor category={c} onSaved={onChanged} />}
        {node.children.length > 0 && (
          <div className="ml-3 pl-3 border-l border-black/[0.08] space-y-2">
            {node.children.map(child => renderNode(child, node.children.map(n => n.cat), depth + 1, readOnly))}
          </div>
        )}
      </div>
    );
  };

  const add = async () => {
    if (!newName.trim()) return;
    setBusy(true);
    const ok = await createCategory(newName, newParent ? parseInt(newParent) : null);
    setBusy(false);
    if (ok) { setNewName(''); await onChanged(); }
    else setErr(t('Kategorii se nepodařilo vytvořit.'));
  };

  // Re-file a category: null lifts it back to the top level.
  const setParent = async (c: Category, parentId: number | null) => {
    setBusy(true); setErr('');
    try {
      const res = await fetch(`/api/inventory/categories/${c.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentId }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setErr(d.error || t('Přesun se nepodařil.'));
      } else {
        setMoveId(null);
        await onChanged();
      }
    } catch { setErr(t('Nepodařilo se spojit se serverem.')); }
    setBusy(false);
  };

  const vychoziKategorie = ['Nápoje', 'Suroviny', 'Nádobí', 'Drogerie']; // i18n-ok (obsah podniku: ukládá se na server česky, nezávisle na jazyce prohlížení)
  const seedDefaults = async () => {
    setBusy(true);
    const existing = new Set(own.map(c => c.name.toLowerCase()));
    for (const name of vychoziKategorie) {
      if (!existing.has(name.toLowerCase())) await createCategory(name);
    }
    setBusy(false);
    await onChanged();
  };

  const saveRename = async (id: number) => {
    const name = editName.trim();
    if (!name) { setEditId(null); return; }
    setBusy(true); setErr('');
    try {
      const res = await fetch(`/api/inventory/categories/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setErr(d.error || t('Přejmenování se nepodařilo.'));
        setBusy(false);
        return; // keep the editor open — closing would throw the typed name away
      }
    } catch {
      setErr(t('Nepodařilo se spojit se serverem.'));
      setBusy(false);
      return;
    }
    setBusy(false);
    setEditId(null);
    await onChanged();
  };

  // Reordering happens inside a sibling group, so subcategories move within
  // their parent instead of jumping across the whole list.
  const move = async (siblings: Category[], idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= siblings.length) return;
    const a = siblings[idx], b = siblings[target];
    setBusy(true); setErr('');
    try {
      const res = await Promise.all([
        fetch(`/api/inventory/categories/${a.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ position: b.position }) }),
        fetch(`/api/inventory/categories/${b.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ position: a.position }) }),
      ]);
      if (res.some(r => !r.ok)) setErr(t('Pořadí se nepodařilo uložit.'));
    } catch { setErr(t('Nepodařilo se spojit se serverem.')); }
    setBusy(false);
    await onChanged();
  };

  const del = (c: Category) => {
    const kids = own.filter(x => x.parentId === c.id).length;
    const extra = kids > 0 ? ` ${t('{n, plural, one {# podkategorie se přesune na hlavní úroveň.} few {# podkategorie se přesunou na hlavní úroveň.} other {# podkategorií se přesune na hlavní úroveň.}}', { n: kids })}` : '';
    potvrdit({
      titulek: t('Smazat kategorii „{nazev}"?', { nazev: c.name }),
      text: `${t('Položky si svůj štítek ponechají.')}${extra}`,
      akce: t('Smazat kategorii'),
      provest: async () => {
        setBusy(true); setErr('');
        try {
          const res = await fetch(`/api/inventory/categories/${c.id}`, { method: 'DELETE' });
          if (!res.ok) setErr(t('Kategorii se nepodařilo smazat.'));
        } catch { setErr(t('Nepodařilo se spojit se serverem.')); }
        setBusy(false);
        await onChanged();
      },
    });
  };

  return (
    <Modal open onClose={onClose} size="lg" title={t('Kategorie a balení')}
      subtitle={t('Pořadí, zanoření, předvyplnění nových položek a sledování načatých balení.')}
      footer={<Button variant="secondary" onClick={onClose}>{t('Hotovo')}</Button>}>
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row gap-2">
          <input value={newName} onChange={e => setNewName(e.target.value)} placeholder={t('Název nové kategorie')}
            aria-label={t('Název nové kategorie')}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
            className={`${inputClass} flex-1 min-w-0`} />
          {flat.length > 0 && (
            <select value={newParent} onChange={e => setNewParent(e.target.value)}
              aria-label={t('Kam novou kategorii zařadit')}
              className={`${inputClass} !w-full sm:!w-40 shrink-0`}>
              <option value="">{t('Hlavní')}</option>
              {flat.map(({ cat: c, depth }) => (
                <option key={c.id} value={String(c.id)}>{' '.repeat(depth * 2)}{t('pod {nazev}', { nazev: c.name })}</option>
              ))}
            </select>
          )}
          <Button variant="primary" icon="plus" onClick={add} loading={busy} disabled={!newName.trim()}>{t('Přidat')}</Button>
        </div>

        {err && <p className="note note-danger" role="alert">{err}</p>}

        {own.length === 0 ? (cizi.length > 0 ? (
          // Bez vlastních kategorií, ale s kategoriemi z organizace: sklad
          // prázdný není a výchozí sada by se dublovala s tou sdílenou.
          <p className="t-meta py-2">{t('Vlastní kategorie zatím nemáš — používáš kategorie z organizace níže. Vlastní přidáš nahoře.')}</p>
        ) : (
          <EmptyState illustration="sklad" title={t('Sklad je zatím prázdný')} compact
            hint={t('Začni kategoriemi — nápoje, suroviny, nádobí, drogerie. Můžeš je nechat založit a pak upravit.')}
            action={<Button variant="secondary" onClick={seedDefaults} loading={busy}>{t('Přidat výchozí: {seznam}', { seznam: vychoziKategorie.join(', ') })}</Button>} />
        )) : (
          <div className="divide-y divide-black/[0.06]">
            {tree.map(node => renderNode(node, tree.map(t => t.cat), 0))}
          </div>
        )}

        {/* Kategorie zdrojového podniku organizace — jen ke čtení; položky
            na ně můžou ukazovat, ale upraví je vedení podniku, který je spravuje. */}
        {ciziTree.length > 0 && (
          <section className="space-y-1 pt-2" aria-labelledby="sklad-kat-org">
            <p id="sklad-kat-org" className="t-label flex items-center gap-2">
              {t('Z organizace')} <Chip tone="muted" size="sm">{t('{n, plural, one {# kategorie} few {# kategorie} other {# kategorií}}', { n: cizi.length })}</Chip>
            </p>
            {spravuje && <p className="t-meta">{t('Spravuje: {kdo}. Upraví je jeho vedení.', { kdo: spravuje })}</p>}
            <div className="divide-y divide-black/[0.06]">
              {ciziTree.map(node => renderNode(node, ciziTree.map(t => t.cat), 0, true))}
            </div>
          </section>
        )}
      </div>
    </Modal>
  );
}

/* ---------- One row in the category manager ---------- */
// Akce řádku jsou v jedné nabídce „···" (DP §3.6: nejvýš dvě tlačítka v řádku).
// Dřív šest kulatých tlačítek, řazení znaky ▲▼, skrytí emoji a mazání ikonou
// křížku s popiskem „Zavřít".
function CategoryRow({
  c, siblings, idx, busy, nested, readOnly, editing, editName, setEditName, startEdit, cancelEdit, saveRename,
  move, onDelete, packOpen, togglePack, moveOpen, toggleMove, parentOptions, setParent, childCount,
  inheritsPackaging, prefillOpen, togglePrefill, hasPrefill, pathLabel, onToggleHide,
}: {
  c: Category; siblings: Category[]; idx: number; busy: boolean; nested?: boolean;
  /** Kategorie z organizace: bez úprav, přesunu, mazání i editorů. */
  readOnly?: boolean;
  onToggleHide: () => void;
  editing: boolean; editName: string; setEditName: (v: string) => void;
  startEdit: () => void; cancelEdit: () => void; saveRename: () => void;
  move: (siblings: Category[], idx: number, dir: -1 | 1) => void;
  onDelete: () => void;
  packOpen: boolean; togglePack: () => void;
  moveOpen: boolean; toggleMove: () => void;
  parentOptions: Category[]; setParent: (parentId: number | null) => void;
  childCount: number; inheritsPackaging?: boolean;
  prefillOpen: boolean; togglePrefill: () => void; hasPrefill: boolean;
  /** Full path of a category, so two same-named options stay distinguishable. */
  pathLabel: (id: number) => string;
}) {
  const t = useT('sprava');
  // Anything can be re-filed except under its own branch, which possibleParents
  // has already excluded.
  const canMove = parentOptions.length > 0 || c.parentId != null;
  const nazev = (
    <span className={`flex-1 min-w-0 truncate ${nested ? 'text-[13px] text-black/70' : 'text-sm text-[#16181A] font-medium'}`}>
      {c.name}
      {childCount > 0 && <span className="text-xs text-black/55 ml-1.5">{t('{n} podkat.', { n: childCount })}</span>}
      {inheritsPackaging && !c.tracksOpen && <span className="text-xs text-black/55 ml-1.5">{t('balení dědí')}</span>}
    </span>
  );
  if (readOnly) {
    return (
      <div className="flex items-center gap-2">
        {nazev}
        <Chip tone="muted" size="sm" className="shrink-0">{t('z organizace')}</Chip>
      </div>
    );
  }
  const stavy = [
    c.sdileno ? <Chip key="s" tone="info" size="sm">{t('sdíleno')}</Chip> : null,
    c.hideFromOverview ? <Chip key="h" tone="muted" size="sm">{t('skrytá ve Vše')}</Chip> : null,
    hasPrefill ? <Chip key="p" tone="muted" size="sm">{t('předvyplnění')}</Chip> : null,
    c.tracksOpen ? <Chip key="b" tone="muted" size="sm">{t('balení')}</Chip> : null,
  ].filter(Boolean);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        {editing ? (
          <input autoFocus value={editName} onChange={e => setEditName(e.target.value)} aria-label={t('Nový název kategorie {nazev}', { nazev: c.name })}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveRename(); } if (e.key === 'Escape') cancelEdit(); }}
            onBlur={saveRename}
            className={`${inputClass} flex-1 min-w-0`} />
        ) : nazev}
        {stavy.length > 0 && <span className="hidden sm:flex items-center gap-1 shrink-0">{stavy}</span>}
        <Menu size="sm" label={t('Další akce: {nazev}', { nazev: c.name })} items={[
          { label: t('Přejmenovat'), icon: 'pencil', onClick: startEdit },
          ...(idx > 0 ? [{ label: t('Posunout výš'), icon: 'chevron', onClick: () => { if (!busy) move(siblings, idx, -1); } }] : []),
          ...(idx < siblings.length - 1 ? [{ label: t('Posunout níž'), icon: 'chevron', onClick: () => { if (!busy) move(siblings, idx, 1); } }] : []),
          ...(canMove ? [{ label: moveOpen ? t('Zavřít přesun') : t('Přesunout pod jinou…'), icon: 'swap', onClick: toggleMove }] : []),
          { label: c.hideFromOverview ? t('Ukázat v přehledu „Vše"') : t('Skrýt z přehledu „Vše"'), icon: 'search', onClick: onToggleHide },
          { label: prefillOpen ? t('Zavřít předvyplnění') : t('Předvyplnění nových položek'), icon: 'clipboard', onClick: togglePrefill },
          { label: packOpen ? t('Zavřít balení') : t('Balení a zbytky'), icon: 'box', onClick: togglePack },
          { label: t('Smazat kategorii…'), icon: 'trash', danger: true, onClick: onDelete },
        ]} />
      </div>

      {moveOpen && (
        <div className="well flex flex-wrap items-center gap-1.5 px-3 py-2" role="group" aria-label={t('Kam zařadit {nazev}', { nazev: c.name })}>
          <span className="t-meta">{t('Zařadit:')}</span>
          <button type="button" onClick={() => setParent(null)} disabled={busy || c.parentId == null} aria-pressed={c.parentId == null}
            className={`filter-pill tap-target-sm disabled:opacity-40 ${c.parentId == null ? 'seg-on' : 'seg-off glass'}`}>
            
            {t('Hlavní úroveň')}
          </button>
          {parentOptions.map(p => (
            <button type="button" key={p.id} onClick={() => setParent(p.id)} disabled={busy || c.parentId === p.id}
              title={pathLabel(p.id)} aria-pressed={c.parentId === p.id}
              className={`filter-pill tap-target-sm disabled:opacity-40 ${c.parentId === p.id ? 'seg-on' : 'seg-off glass'}`}>
              {t('pod {cesta}', { cesta: pathLabel(p.id) })}
            </button>
          ))}
          {parentOptions.length === 0 && c.parentId == null && (
            <span className="t-meta">{t('Zatím není kam ji zanořit.')}</span>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- Per-category prefill for new items ---------- */
// The fields a shop fills in the same way for every product in a category are
// set here once; a new item in the category starts with them already filled.
function DefaultsEditor({ category, inherited, onSaved }: {
  category: Category;
  inherited: ItemDefaults;
  onSaved: () => Promise<void> | void;
}) {
  const t = useT('sprava');
  const symbol = useSymbol();
  const [values, setValues] = useState<Record<string, string>>(() => {
    const own = category.defaults ?? {};
    const out: Record<string, string> = {};
    DEFAULT_FIELDS.forEach(f => { out[f.key] = (own as any)[f.key] != null ? String((own as any)[f.key]) : ''; });
    return out;
  });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');
  // Výchozí cena je cena balení, když kategorie předvyplňuje i velikost balení (vlastní nebo zděděnou).
  const cenaZaBaleni = vyznamCeny(values.packageSize || (inherited as any).packageSize) === 'baleni';

  const save = async () => {
    setBusy(true); setSaved(false); setErr('');
    const payload: Record<string, any> = {};
    DEFAULT_FIELDS.forEach(f => {
      const v = values[f.key]?.trim();
      // Česká čárka: type="number" ji nepustí, proto textové pole a převod tady.
      if (v) payload[f.key] = f.kind === 'number' ? Number(v.replace(',', '.')) : v;
    });
    try {
      const res = await fetch(`/api/inventory/categories/${category.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaults: payload }),
      });
      if (res.ok) { setSaved(true); await onSaved(); setTimeout(() => setSaved(false), 1800); }
      else {
        const d = await res.json().catch(() => ({}));
        setErr(d.error || t('Předvyplnění se nepodařilo uložit.'));
      }
    } catch { setErr(t('Nepodařilo se spojit se serverem.')); }
    setBusy(false);
  };

  return (
    <div className="mt-2.5 well p-4 space-y-3">
      <p className="t-meta">{t('Nová položka v této kategorii se předvyplní tímhle. Cokoliv jde u položky přepsat.')}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {DEFAULT_FIELDS.map(f => {
          const fromParent = (inherited as any)[f.key];
          const id = `sklad-predvyplneni-${category.id}-${f.key}`;
          return (
            <Field key={f.key} id={id} label={f.key === 'unitCost' ? (cenaZaBaleni ? t('Cena za balení') : t('Cena za jednotku')) : f.label} className={f.kind === 'multiline' ? 'sm:col-span-2' : ''}
              hint={fromParent != null && !values[f.key] ? t('Zdědí se z nadřazené kategorie.') : undefined}>
              {f.kind === 'multiline' ? (
                <textarea id={id} rows={2} value={values[f.key]} onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))}
                  placeholder={fromParent != null ? String(fromParent) : f.hint}
                  className={`${inputClass} resize-none`} />
              ) : f.kind === 'number' ? (
                // Jednotka přímo v poli: prahy a balení v jednotce, kterou kategorie předvyplňuje (nebo dědí), cena v měně.
                <PoleMnozstvi id={id} value={values[f.key]} onChange={v => setValues(x => ({ ...x, [f.key]: v }))} desetinne
                  placeholder={fromParent != null ? String(fromParent) : f.hint}
                  jednotka={f.key === 'unitCost' ? symbol : f.key === 'packageSize' ? '' : (values.unit || (inherited as any).unit || '')} />
              ) : (
                <input id={id} type={f.kind === 'url' ? 'url' : 'text'}
                  value={values[f.key]} onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))}
                  placeholder={fromParent != null ? String(fromParent) : f.hint}
                  className={inputClass} />
              )}
            </Field>
          );
        })}
      </div>
      <div className="flex items-center gap-2">
        <Button variant="primary" size="sm" onClick={save} loading={busy}>{t('Uložit')}</Button>
        {saved && <span className="text-xs font-medium text-ok-ink" role="status">{t('Uloženo')}</span>}
        {err && <span className="text-xs font-medium text-bad-ink" role="alert">{err}</span>}
      </div>
    </div>
  );
}

/* ---------- Per-category packaging settings ---------- */
// Turning this on makes every item in the category track how much is left in
// its open package, and gives staff a tap-scale instead of a scale-and-weigh.
function PackagingEditor({ category, onSaved }: {
  category: Category;
  onSaved: () => Promise<void> | void;
}) {
  const t = useT('sprava');
  const [on, setOn] = useState(category.tracksOpen === true);
  const [unit, setUnit] = useState(category.contentUnit ?? 'g');
  // Textové pole s českou čárkou (0,7) — type="number" by ji zahodil a velikost tiše zmizela.
  const [size, setSize] = useState(category.defaultPackageSize != null ? pocetDoPole(category.defaultPackageSize) : '');
  const [steps, setSteps] = useState<ScaleStep[]>(() => normalizeScale(category.scale).steps);
  const [thresholdUnit, setThresholdUnit] = useState<'package' | 'content'>(
    category.thresholdUnit === 'content' ? 'content' : 'package',
  );
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');

  const save = async () => {
    setBusy(true); setSaved(false); setErr('');
    try {
      const res = await fetch(`/api/inventory/categories/${category.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tracksOpen: on,
          contentUnit: unit || null,
          defaultPackageSize: size.trim() === '' ? null : dec(size),
          thresholdUnit,
          scale: { kind: 'fraction', steps },
        }),
      });
      if (res.ok) {
        setSaved(true); await onSaved(); setTimeout(() => setSaved(false), 1800);
      } else {
        const d = await res.json().catch(() => ({}));
        setErr(d.error || t('Nastavení se nepodařilo uložit.'));
      }
    } catch {
      setErr(t('Nepodařilo se spojit se serverem.'));
    }
    setBusy(false);
  };

  const setStep = (i: number, patch: Partial<ScaleStep>) =>
    setSteps(list => list.map((s, idx) => idx === i ? { ...s, ...patch } : s));
  const idK = `sklad-baleni-${category.id}`;

  return (
    <div className="mt-2.5 well p-4 space-y-3">
      <SwitchRow as="div" title={t('Sledovat zbytek v načatém balení')}
        hint={t('Obsluha na konci směny jen ťukne, jak je krabička plná — nic neváží.')}
        checked={on} onChange={setOn} />

      {on && (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <Field id={`${idK}-jednotka`} label={t('Jednotka obsahu')} hint={t('V ní se píšou zbytky i receptury.')}>
              <select id={`${idK}-jednotka`} value={unit} onChange={e => setUnit(e.target.value)} className={inputClass}>
                {CONTENT_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
              </select>
            </Field>
            <Field id={`${idK}-velikost`} label={t('Výchozí balení')} hint={t('Pro položky bez vlastní velikosti balení.')}>
              <PoleMnozstvi id={`${idK}-velikost`} value={size} onChange={setSize} desetinne jednotka={unit} placeholder="100" />
            </Field>
          </div>

          <div>
            <p className="field-label">{t('Hlídat zásoby podle')}</p>
            <Segmented ariaLabel={t('Hlídat zásoby podle')} size="sm" value={thresholdUnit} onChange={setThresholdUnit}
              options={[{ id: 'package', label: t('Balení') }, { id: 'content', label: unit ? t('Obsahu ({jednotka})', { jednotka: unit }) : t('Obsahu') }]} />
            <p className="t-meta mt-1.5">
              {thresholdUnit === 'content'
                ? t('„Upozornit při" a „Kriticky málo při" se u položek zadávají v {jednotka} — počítá se všechno dohromady, zavřená balení i zbytek v načatém.', { jednotka: unit || t('jednotkách obsahu') })
                : t('Prahy se zadávají v balení; načaté balení se počítá jako část (půl krabičky = 0,5).')}
            </p>
            {thresholdUnit !== (category.thresholdUnit === 'content' ? 'content' : 'package') && (
              <p className="note note-wait mt-1.5 text-[13px]">
                {t('Prahy u položek v této kategorii jsou zadané v {jednotka} — po uložení je bude potřeba přepsat, jinak budou hlásit nesmysl.', { jednotka: thresholdUnit === 'content' ? t('balení') : (unit || t('jednotkách obsahu')) })}
              </p>
            )}
          </div>

          <div>
            <p className="field-label">{t('Stupně měřítka')}</p>
            <div className="space-y-1.5">
              {steps.map((s, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input value={s.label} onChange={e => setStep(i, { label: e.target.value })} aria-label={t('Název stupně {n}', { n: i + 1 })}
                    className={`${inputClass} flex-1 min-w-0`} />
                  <div className="flex items-center gap-1 shrink-0">
                    <PoleCisla bezTridy min={0} max={100} step={1} value={String(s.pct ?? 0)} aria-label={t('Procenta stupně {nazev}', { nazev: s.label || i + 1 })}
                      onChange={e => setStep(i, { pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                      className={`${inputClass} !w-20 tabular-nums`} />
                    <span className="text-xs text-black/55">%</span>
                  </div>
                  <Button variant="ghost" size="sm" iconOnly icon="trash" aria-label={t('Odebrat stupeň {nazev}', { nazev: s.label || i + 1 })}
                    onClick={() => setSteps(l => l.filter((_, idx) => idx !== i))} />
                </div>
              ))}
            </div>
            <Button variant="ghost" size="sm" icon="plus" className="mt-2" onClick={() => setSteps(l => [...l, { label: t('Nový stupeň'), pct: 50 }])}>
              
              {t('Přidat stupeň')}
            </Button>
            <p className="t-meta mt-1.5">
              
              {t('Procenta platí pro jakoukoliv velikost balení — „Půl" je 50 g u stogramové i 25 g u padesátigramové.')}
            </p>
          </div>
        </>
      )}

      <div className="flex items-center gap-2">
        <Button variant="primary" size="sm" onClick={save} loading={busy}>{t('Uložit')}</Button>
        {saved && <span className="text-xs font-medium text-ok-ink" role="status">{t('Uloženo')}</span>}
        {err && <span className="text-xs font-medium text-bad-ink" role="alert">{err}</span>}
      </div>
    </div>
  );
}

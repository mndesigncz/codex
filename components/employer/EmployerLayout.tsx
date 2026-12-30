'use client';

import { useProcedures } from '../procedures/ProcedureProvider';
import { predejUkolum } from '@/lib/ukolyFiltr';
import { GlobalniHledani, useZkratkaHledani } from '../GlobalniHledani';
import { akceProHledani, type AkceHledani } from '@/components/widgety/akceHledani';
import { useSession } from 'next-auth/react';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { predejPohledu } from '@/lib/predaniPohledu';
import { odhlasit } from '@/lib/odhlaseni';
import PodnikSwitcher, { uklidKonceptu } from '../PodnikSwitcher';
import { Icon, LogoMark } from '../Icons';
import { Avatar, ErrorBoundary, IconButton, MenuPanel, MenuItemButton, type MenuItem } from '../ui';
import { MenuListy, MenuStrankyProvider } from '../ui/MenuStranky';
import { Dock } from '../ui/Dock';
import { usePopover } from '@/lib/usePopover';
import NotificationBell from '../NotificationBell';

import MessengerDock from '../chat/MessengerDock';
import { useConversations } from '../chat/useChat';

import EmployerDashboard from './EmployerDashboard';

import ReceiptsPanel from './ReceiptsPanel';
import MobileMoreSheet from '../MobileMoreSheet';
import { ProfileLinkProvider, usePersonProfile } from './ProfileLinkProvider';
import { usePlan, MaxGate } from '../Pro';
import { useObal } from '../ObalProvider';
import { TRIAL_DAYS } from '@/lib/plan';
import { textZkousky } from '@/lib/predplatneTexty';
import { poZavreniOkna, useModal } from '@/lib/useModal';
import { DiscardGuard } from '../ui/DiscardGuard';
import dynamic from 'next/dynamic';
import { PageSkeleton } from '../ui';
import { useOpravneni } from '../role/useOpravneni';
import BezOpravneni from '../role/BezOpravneni';
import { useStrazRole, coSeZahodi } from '../role/rozepsano';
import { NavigaceKontext, useHodnotaNavigace } from '../widgety/NavigaceKontext';
import { otevriPostupPoPrechodu } from '@/lib/otevriPostup';
import { VYCHOZI_NAV } from '@/lib/navigace';
import { useHistoriePohledu, useNavigaceAplikace } from '../useNavigaceAplikace';
import { useJazyk, useT } from '@/lib/i18n/client';
import { JAZYK_NAZEV } from '@/lib/i18n/config';
import JazykOkno from '../JazykOkno';
import { Chip } from '../ui';
import { PotvrditEmailBanner } from '../auth/OvereniEmailu';
import { useDruhaStrana } from '@/lib/dveStranyKlient';
import Toast from '../ui/Toast';

// Pohledy se stahují až při otevření.
//
// Hlavní obrazovka měla 421 kB prvního načtení, zatímco zbytek aplikace
// 87–137 kB: všech dvaadvacet pohledů — rozvrh, sklad, receptury, postupy,
// chat i správa hostovské části — se stahovalo dřív, než se ukázal přehled.
// Manažer na telefonu v kavárně tak čekal na věci, které ten den vůbec
// neotevře.
//
// Přehled zůstává statický schválně: je to první obrazovka po přihlášení
// a ta čekat nemá. Zbytek dostane kostru, než dojede.
function naLine<P extends object>(nacti: () => Promise<{ default: React.ComponentType<P> }>) {
  return dynamic(nacti, { loading: () => <PageSkeleton /> }) as React.ComponentType<P>;
}

const ChatView = naLine(() => import('../chat/ChatView'));
const Guides = naLine(() => import('../Guides'));
const Settings = naLine(() => import('../Settings'));
const TeamManagement = naLine(() => import('../TeamManagement'));
const ScheduleBuilder = naLine(() => import('../scheduling/ScheduleBuilder'));
const Inventory = naLine(() => import('./Inventory'));
const PlanningBoard = naLine(() => import('./PlanningBoard'));
const EventsView = naLine(() => import('./EventsView'));
const ClosingsOverview = naLine(() => import('./ClosingsOverview'));
const OrgOverview = naLine(() => import('./OrgOverview'));
const FinanceView = naLine(() => import('./FinanceView'));
const UcetniView = naLine(() => import('./UcetniView'));
const MenuEditor = naLine(() => import('./MenuEditor'));
const SuggestionsBoard = naLine(() => import('../SuggestionsBoard'));
const TaskManager = naLine(() => import('./TaskManager'));
const RewardsView = naLine(() => import('./RewardsView'));
const Attendance = naLine(() => import('./Attendance'));
const MyShifts = naLine(() => import('../employee/MyShifts'));
const AvailabilitySubmit = naLine(() => import('../scheduling/AvailabilitySubmit'));
const TimeOffRequest = naLine(() => import('../scheduling/TimeOffRequest'));
const Procedures = naLine(() => import('../procedures/Procedures'));
const ToGoMode = naLine(() => import('./ToGoMode'));
const ClientAdmin = naLine(() => import('../client/ClientAdmin'));
const RecipesView = naLine<import('../inventory/RecipesView').RecipesViewProps>(() => import('../inventory/RecipesView'));


// Výchozí pohledy, skupiny a dok jsou v lib/navigace.ts (sdílí je oba layouty
// a skládání navigace podle nastavení podniku). Tady zůstává jen vyhledání podle id.
const navItems = VYCHOZI_NAV.vedeni.polozky;
const byId = Object.fromEntries(navItems.map(n => [n.id, n]));

// Která oprávnění otevírají který pohled (kolo 67). Stačí kterékoli z
// pole — Rozvrh vidí plánovač i ten, kdo má jen náhled. `null` = pohled
// patří každému členovi: přehled, vlastní směny, osobní nastavení
// (účet, heslo, vzhled mají všichni; záložky podniku uvnitř Nastavení
// hlídá Nastavení samo) a přehled organizace, který se řídí vlastnictvím.
// Vedení má celý katalog, takže se mu nic neschová.
const KLICE_POHLEDU: Record<string, readonly string[] | null> = {
  overview: null, 'my-shifts': null, settings: null, org: null,
  shifts: ['rozvrh.zobrazit', 'rozvrh.nahled'],
  inventory: ['sklad.zobrazit'],
  recipes: ['receptury.zobrazit'],
  procedures: ['postupy.zobrazit'],
  tasks: ['ukoly.zobrazit_tym', 'ukoly.zadavat'],
  guides: ['navody.zobrazit'],
  planning: ['planovani.zobrazit'],
  reports: ['uzaverky.zobrazit_vse'],
  finance: ['finance.zobrazit', 'finance.trzby'],
  ucetni: ['finance.exportovat'],
  // Pokladna otevře Nastavení → Pokladna (zdroj tržeb, Terminál, napojení partnera).
  pokladna: ['terminal.nastavit', 'pokladna.stav'],
  // Terminál vidí každý; mimo směnu ho zamkne sama stránka /employer/terminal a řekne proč.
  terminal: null,
  suggestions: ['napady.spravovat', 'napady.pridat'],
  attendance: ['dochazka.zobrazit'],
  rewards: ['odmeny.zebricek', 'odmeny.katalog'],
  'team-settings': ['tym.zobrazit'],
  chat: ['chat.pouzivat'],
  menu: ['menu.zobrazit'],
  events: ['akce.zobrazit'],
};
const KLIENT = ['klient.prehled'];
const UCTENKY = ['finance.uctenky_zobrazit', 'finance.uctenky_pridat'];

interface Props {
  user: { name?: string | null; email?: string | null; id?: string; role?: string; avatar?: string };
}

/** Hledání uvnitř ProfileLinkProvideru (kvůli otevření profilu člověka). */
function HledaniVedeni({ otevreno, zavrit, stranky, akce, onStranka, ukoly, sklad, lide, navody, postupy, hoste, rezervace, receptury, menu, uzaverky }: {
  otevreno: boolean; zavrit: () => void; stranky: { id: string; label: string; icon: string }[]; akce: AkceHledani[]; onStranka: (id: string, arg?: string) => void;
  ukoly: boolean; sklad: boolean; lide: boolean; navody: boolean; postupy: boolean;
  /** Kolo 8: hosté, rezervace, receptury, menu a uzávěrky — každé jen s příslušným oprávněním. */
  hoste: boolean; rezervace: boolean; receptury: boolean; menu: boolean; uzaverky: boolean;
}) {
  const otevriProfil = usePersonProfile();
  return <GlobalniHledani open={otevreno} onClose={zavrit} stranky={stranky} akce={akce} onStranka={onStranka} hledatUkoly={ukoly} hledatSklad={sklad} hledatNavody={navody} hledatPostupy={postupy}
    hledatLidi={lide && !!otevriProfil} onOsoba={otevriProfil ?? undefined}
    hledatHosty={hoste} hledatRezervace={rezervace} hledatReceptury={receptury} hledatMenu={menu} hledatUzaverky={uzaverky} />;
}

export default function EmployerLayout({ user }: Props) {
  const { plan: planPodniku } = usePlan();
  // V obalu žádné bannery o tarifu, zkoušce a platbě (Apple 3.1.1): plán se tváří jako neznámý.
  const { smiPlatby } = useObal();
  const plan = smiPlatby ? planPodniku : null;
  const { ma, role, opravneni, nacteno } = useOpravneni();
  const smiPohled = (id: string) => { const k = KLICE_POHLEDU[id]; return k == null || ma(k); };
  const t = useT('sprava');
  const { jazyk } = useJazyk();
  // Majitel bývá i hostem jiných podniků: jeden účet, přepínač na jeho karty a rezervace.
  const druhaStrana = useDruhaStrana();
  const polozkaHosta = druhaStrana.druha === 'host'
    ? [{ label: druhaStrana.busy ? t('Načítání…') : t('Moje karty a rezervace'), icon: 'card', onClick: () => { void druhaStrana.prepnout(); } }]
    : [];
  // Navigace podle oprávnění (první) a nastavení podniku (skrýt, přejmenovat, pořadí).
  const nav = useNavigaceAplikace('vedeni', smiPohled, [opravneni, nacteno]);
  const [jazykOpen, setJazykOpen] = useState(false);
  const [currentView, setCurrentViewRaw] = useState('overview');
  // Globální hledání: Ctrl/⌘ K, ikona v hlavičce (od tabletu výš) a řádek „Hledat" v nabídce Více na telefonu.
  const { otevreno: hledaniOtevreno, setOtevreno: setHledani } = useZkratkaHledani();
  // Rozepsaná role v Nastavení (editor sedí na stránce, ne v okně): přechod
  // na jiný pohled nebo do jiného režimu ji odmontuje, takže se nejdřív
  // zeptá. Přechod na tentýž pohled nic neodmontuje, ten projde rovnou.
  const straz = useStrazRole();
  // Každý přechod jde přes `navigate`: zapíše se do historie prohlížeče (kolo 8), takže Zpět
  // na telefonu vrátí předchozí obrazovku a adresa `?view=…&arg=…` jde poslat.
  const setCurrentView = (v: string) => navigate(v);
  // TO GO vs. full administration. Phones default to TO GO (the pocket view);
  // the choice is remembered and the switch is always one tap away.
  const [appMode, setAppMode] = useState<'togo' | 'full' | 'client' | null>(null);
  // Odkaz z oznámení o nové rezervaci otevře rovnou správnou záložku Clientu.
  const [clientTab, setClientTab] = useState<string | undefined>();
  const [receiptsOpen, setReceiptsOpen] = useState(false);
  const receiptsModal = useModal(receiptsOpen, () => setReceiptsOpen(false), t('Účtenky'));
  useEffect(() => {
    // Odkaz na konkrétní obrazovku má přednost před kapesním režimem. Bez
    // toho notifikace „schvaluje se ti uzávěrka" otevřela na telefonu TO GO
    // a člověk nepochopil, kam se dostal.
    const qs = new URLSearchParams(window.location.search);
    const asked = qs.get('view');
    // Menu a Akce se přestěhovaly do Managero client. Starý odkaz (z oznámení,
    // z checklistu prvních kroků) proto nepadá na Přehled, ale otevře je tam,
    // kde teď bydlí.
    const MOVED: Record<string, string> = { menu: 'menu', events: 'events' };
    if (qs.get('mode') === 'client') { setClientTab(qs.get('tab') ?? undefined); setAppMode('client'); }
    else if (asked && MOVED[asked]) { setClientTab(MOVED[asked]); setAppMode('client'); }
    else if (asked && asked !== 'overview') { setAppMode('full'); }
    else {
      let stored: string | null = null;
      try { stored = localStorage.getItem('managero-app-mode'); } catch { /* ignore */ }
      if (stored === 'togo' || stored === 'full' || stored === 'client') setAppMode(stored);
      else setAppMode(window.innerWidth < 768 ? 'togo' : 'full');
    }
    // Na tabletu sebere rozbalený rail třetinu šířky a obsah se zmáčkne —
    // do 1024 px startuje zúžený.
    if (window.innerWidth < 1024) setSidebarOpen(false);
  }, []);
  // N94: shrnutí hotového postupu do správy hostů nepatří — viselo tam nad navigací a bralo klepnutí.
  const { dismissCelebration } = useProcedures();
  const switchMode = (m: 'togo' | 'full' | 'client') => {
    const prepni = () => {
      if (m === 'client') dismissCelebration();
      setAppMode(m);
      try { localStorage.setItem('managero-app-mode', m); } catch { /* ignore */ }
    };
    if (m === appMode) prepni(); else straz.pokus(prepni);
  };
  // A quick-access tile can ask for a specific stock category.
  const [inventoryCat, setInventoryCat] = useState<string | undefined>();
  const [inventoryN, setInventoryN] = useState(0);
  // Proklik ze skladu do konkrétní receptury: „tahle surovina se používá v
  // Blue Lagoon" → jedno kliknutí a jsi v jeho receptuře.
  const [recipeProduct, setRecipeProduct] = useState<string | undefined>();
  // Proklik do konkrétní konverzace — z dlaždice v TO GO nebo z karty
  // s poslední nepřečtenou zprávou. Bez toho vedl každý proklik jen na
  // seznam a člověk musel vlákno najít znovu sám.
  const [chatConvId, setChatConvId] = useState<number | null>(null);
  // Proklik na KONKRÉTNÍ návod. Odkaz `?view=guides&guide=12` se generoval
  // z receptur už dřív, ale `guide` nikdo nečetl — člověk skončil na seznamu
  // návodů a hledal ten svůj znovu ručně. Teď na něj míří i úkol „Vyrobit X“,
  // takže mrtvý odkaz by byl vidět mnohem víc.
  const [guideId, setGuideId] = useState<number | null>(null);
  // Filtr Návodů z widgetu (`stav:kprecteni`, `stav:navrhy`); `n` se zvedne při každém příchodu.
  const [guideFiltr, setGuideFiltr] = useState<{ stav?: 'kprecteni' | 'navrhy'; n: number }>({ n: 0 });
  // Z přehledu organizace do konkrétního podniku: přepnout členství na
  // serveru a načíst znovu — stejná cesta jako přepínač v hlavičce.
  // Stejná cesta jako v přepínači: koncepty starého podniku pryč, token
  // obnovit, načíst znovu. Chyba se vrací přehledu, ať ji ukáže.
  const { update: obnovRelaci } = useSession();
  const prepniAOtevri = async (teamId: number): Promise<string | null> => {
    try {
      const res = await fetch('/api/teams/switch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ teamId }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) return d?.error || t('Přepnutí se nepodařilo.');
      uklidKonceptu();
      try { await obnovRelaci(); } catch { /* token se obnoví při načtení */ }
      window.location.href = '/employer/overview';
      return null;
    } catch { return t('Nepodařilo se spojit se serverem.'); }
  };
  const router = useRouter();
  const navigate = (view: string, arg?: string) => {
    if (view !== currentView) { straz.pokus(() => naviguj(view, arg)); return; }
    naviguj(view, arg);
  };
  /** Přepne pohled; `zapsat` = zapsat i do historie (při Zpět a při načtení z adresy ne — záznam už tam je). */
  const naviguj = (view: string, arg?: string, zapsat = true): void => {
    // Položka Pokladna v navigaci je zkratka do Nastavení → Pokladna.
    if (view === 'pokladna') return naviguj('settings', 'pos', zapsat);
    // Terminál z mobilu (kolo 6) je vlastní route mimo tenhle SPA shell (bez doku a bočního panelu —
    // na kase nemá co rozptylovat), stejně jako u zaměstnance (viz EmployeeLayout).
    if (view === 'terminal') { poZavreniOkna(() => router.push('/employer/terminal')); return; }
    if (view === 'tasks') predejUkolum(arg);
    setInventoryCat(view === 'inventory' ? arg : undefined);
    if (view === 'inventory') setInventoryN(n => n + 1);
    // „Nová účtenka" z hledání (Ctrl K): okno Účtenky nad Financemi.
    if (view === 'finance' && arg === 'uctenky' && ma(UCTENKY)) setReceiptsOpen(true);
    setRecipeProduct(view === 'recipes' ? arg : undefined);
    setChatConvId(view === 'chat' && arg ? Number(arg) : null);
    setGuideId(view === 'guides' && arg && /^\d+$/.test(arg) ? Number(arg) : null);
    if (view === 'suggestions' || view === 'procedures') predejPohledu(view, arg);
    if (view === 'guides') setGuideFiltr(f => ({ stav: arg === 'stav:kprecteni' ? 'kprecteni' : arg === 'stav:navrhy' ? 'navrhy' : undefined, n: f.n + 1 }));
    // Konkrétní postup (zamčená uzávěrka, widget) — detail se otevře, až se Postupy připojí.
    if (view === 'procedures' && arg && /^\d+$/.test(arg)) otevriPostupPoPrechodu(Number(arg));
    // Rada, která říká „nastav to v Nastavení → Pokladna", musí umět
    // otevřít rovnou tu záložku. Bez tohohle vedla do Účtu a člověk
    // hledal dál sám.
    setSettingsTab(view === 'settings' ? arg : undefined);
    // Settings už může být otevřené (banner v hlavičce je vidět všude), takže
    // změna záložky se mu oznámí počítadlem, ne jen novým výchozím tabem.
    if (view === 'settings') setSettingsNonce(n => n + 1);
    setCurrentViewRaw(view);
    if (zapsat) historie.zapis(view, arg);
  };
  // Adresa a historie obrazovek (kolo 8). Odkaz z oznámení nebo starší záložka
  // `/employer/overview?view=X` (i `&tab=billing`, `&guide=12`, `&billing=success`
  // ze Stripe — všechno se čte jako `arg`) otevře rovnou tu obrazovku; Zpět a Vpřed
  // přepínají pohledy. Rozepsaná role se při Zpět zeptá jako při každém přechodu —
  // záznam pohledu se nejdřív vrátí, ať adresa nelže, než se člověk rozhodne.
  const zname = (v: string) => byId[v] != null || v === 'settings' || v === 'team-settings' || v === 'org';
  const historie = useHistoriePohledu({
    vychozi: 'overview', zname,
    naStart: (v, a) => naviguj(v, a, false),
    naZpet: (v, a) => {
      if (!straz.guard.dirty) { naviguj(v, a, false); return; }
      historie.zapis(currentView);
      straz.pokus(() => naviguj(v, a));
    },
  });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Chat byl na telefonu jediná ikona v docku, která nikdy nedala vědět,
  // že něco přišlo. Sklad hlásil „3", Docházka „2", chat mlčel — takže
  // nebyl důvod na něj ťuknout.
  const { conversations: chatConvs } = useConversations();
  const unreadChat = chatConvs.reduce((n, c) => n + (c.unreadCount || 0), 0);
  const [settingsTab, setSettingsTab] = useState<string | undefined>();
  const [settingsNonce, setSettingsNonce] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const ucet = usePopover(accountOpen, setAccountOpen, { focusFirst: true, arrowKeys: true });
  const openSettings = () => { setSettingsTab(undefined); setCurrentView('settings'); setAccountOpen(false); setMoreOpen(false); };
  const openTeam = () => { setCurrentView('team-settings'); setAccountOpen(false); setMoreOpen(false); };

  const renderView = () => {
    // Odkaz z oznámení nebo dlaždice může vést na pohled, který role
    // nezahrnuje — poctivý stav místo 403 uvnitř obrazovky.
    if (!smiPohled(currentView)) return <BezOpravneni onZpet={() => setCurrentView('overview')} />;
    switch (currentView) {
      case 'overview':  return <EmployerDashboard user={user} />;
      // Výměny a žádosti o volno jsou od kola 69 widgety plochy Rozvrhu.
      case 'shifts':    return <ScheduleBuilder user={user as any} onNavigate={navigate} />;
      case 'inventory': return <Inventory user={user as any} initialCategory={inventoryCat} predaniN={inventoryN} onNavigate={navigate} />;
      // Menu je plocha s vlastní hlavičkou a odsazením (kolo 69).
      case 'menu':      return <MenuEditor />;
      case 'recipes':   return <RecipesView openProductId={recipeProduct} onNavigate={navigate} />;
      case 'chat':      return <ChatView user={user as any} openConversationId={chatConvId} />;
      case 'procedures': return <Procedures user={user as any} />;
      case 'guides':    return <Guides user={user as any} openGuideId={guideId} predani={guideFiltr} />;
      case 'planning':  return <PlanningBoard />;
      case 'events':    return <EventsView user={user as any} />;
      case 'tasks':     return <TaskManager user={user as any} />;
      case 'rewards':   return <RewardsView user={user as any} />;
      case 'attendance': return <Attendance user={user as any} />;
      case 'my-shifts': return (
        <div className="space-y-2">
          <MyShifts user={user as any} />
          {/* Uvnitř Mých směn; `h1` už patří jim. */}
          <AvailabilitySubmit user={user as any} headingLevel="h2" />
          <div className="px-4 sm:px-6 pb-6 max-w-3xl mx-auto w-full"><TimeOffRequest /></div>
        </div>
      );
      case 'reports':   return <ClosingsOverview />;
      case 'org':       return <OrgOverview onOpenTeam={prepniAOtevri} />;
      case 'finance':   return <FinanceView />;
      case 'ucetni':    return <UcetniView />;
      case 'suggestions': return <SuggestionsBoard />;
      case 'settings':  return <Settings user={user as any} initialTab={(settingsTab ?? 'account') as any} tabNonce={settingsNonce} />;
      case 'team-settings': return <TeamManagement user={user as any} />;
      default:          return <EmployerDashboard user={user} />;
    }
  };

  // Štítek aktivního pohledu z poskládané navigace (přejmenování, jazyk); skrytý
  // pohled otevřený odkazem se hledá mezi skrytými, neznámý spadne na výchozí název.
  const active = [...nav.vse, ...nav.skryte].find(n => n.id === currentView)
    ?? (byId[currentView] ? { ...byId[currentView], label: t(byId[currentView].label, undefined, 'nav') } : undefined);
  const jeSkryty = nav.skryte.some(n => n.id === currentView);
  const mojeNav = navItems.filter(n => smiPohled(n.id));
  const smiKlient = ma(KLIENT);
  const smiTym = smiPohled('team-settings');

  // Navigace pro widgety na ploše (kolo 68, spec §2.6). Jeden kontext kolem
  // všech režimů — plný, TO GO i Managero client — protože tentýž widget se
  // kreslí na Přehledu i v TO GO a proklik z něj musí vést vždycky tam, kam
  // divák smí. Záložky Managero client mají tvar 'klient:<záložka>', TO GO
  // 'togo' (lib/widgety/typy, DefiniceStranky.pohled).
  const navigujZWidgetu = (pohled: string, arg?: string) => {
    if (pohled.startsWith('klient:')) { setClientTab(pohled.slice('klient:'.length) || undefined); switchMode('client'); return; }
    if (pohled === 'togo') { switchMode('togo'); return; }
    if (appMode !== 'full') switchMode('full');
    navigate(pohled, arg);
  };
  // Jen pohledy, které layout opravdu zná: smiPohled pro neznámé id vrací ano
  // (null = každý) a widget by pak ukázal odkaz, který vede na Přehled.
  const smiPohledZWidgetu = (pohled: string) =>
    pohled.startsWith('klient:') ? smiKlient
      : pohled === 'togo' ? true
      : (byId[pohled] != null || pohled in KLICE_POHLEDU) && smiPohled(pohled);
  const navigaceWidgetu = useHodnotaNavigace(navigujZWidgetu, smiPohledZWidgetu, mojeNav, [opravneni, nacteno, appMode]);
  const title = currentView === 'settings' ? t('Nastavení')
    : currentView === 'team-settings' ? t('Tým')
    : currentView === 'org' ? t('Všechny podniky')
    : active?.label;
  const vDoku = (id: string) => nav.dok.some(d => d.id === id);
  // Odznak na „Více": nepřečtené zprávy, když Chat v doku není (podnik si dok přeskládal) —
  // jinak by čekající zprávy schované v listu nebyly z doku vidět vůbec.
  const odznakVice = ma(KLICE_POHLEDU.chat!) && !vDoku('chat') && nav.vse.some(n => n.id === 'chat') ? unreadChat : 0;
  const odznakViceVeta = t('{n, plural, one {# nepřečtená zpráva} few {# nepřečtené zprávy} other {# nepřečtených zpráv}}', { n: odznakVice });
  const mobileSecondary = nav.vse.filter(n => !vDoku(n.id));
  // Same categories as the sidebar, minus whatever is already in the bottom dock.
  const mobileGroups = nav.sekce
    .map(sec => ({ title: sec.title, items: sec.items.filter(n => !vDoku(n.id)) }))
    .filter(g => g.items.length);

  // Účtové menu je MenuPanel jako každá jiná nabídka (audit kola 68, rám):
  // dřív vlastní panel se stínem psaným ručně, bez Escapu, bez zavření
  // klepnutím vedle a bez šipek. Otevírá se nahoru, protože sedí na dně pásu.
  const polozkyUctu: MenuItem[] = [
    { label: t('Nastavení'), icon: 'settings', onClick: openSettings },
    ...(smiTym ? [{ label: t('Tým'), icon: 'users', onClick: openTeam }] : []),
    ...(smiKlient ? [{ label: 'Managero client', icon: 'gift', onClick: () => { setAccountOpen(false); switchMode('client'); } }] : []),
    // Endonym v popisku: kdo se ocitne v cizím jazyce, pozná cestu zpět.
    { label: `${t('Jazyk')}: ${JAZYK_NAZEV[jazyk]}`, icon: 'globe', onClick: () => { setAccountOpen(false); setJazykOpen(true); } },
    ...polozkaHosta,
  ];
  // Prvek, ne komponenta: `const AccountMenu = () => …` by byl při každém
  // překreslení layoutu (tik chatu každých 8 s) nový typ a React by panel
  // odpojil a připojil znovu — fokus z položky by spadl na <body>, šipky by
  // přestaly fungovat a pop-in by se přehrál znovu (review kola 68).
  const accountMenu = (
    <MenuPanel ref={ucet.panelRef} onKeyDown={ucet.onPanelKeyDown} direction="up" aria-label={t('Účet')}
      className="absolute left-3 right-3 bottom-full mb-2 origin-bottom-left">
      {polozkyUctu.map((it, i) => <MenuItemButton key={i} {...it} />)}
      <div role="separator" className="h-px bg-black/[0.06] my-1" />
      <MenuItemButton label={t('Odhlásit se')} icon="logout" danger onClick={() => odhlasit({ callbackUrl: '/login' })} />
    </MenuPanel>
  );

  if (appMode === 'client' && !smiKlient) {
    // Uložený režim z doby, kdy člověk měl jinou roli (nebo odkaz
    // ?mode=client) — ne bílá obrazovka, ale vysvětlení a cesta zpět.
    return (
      <NavigaceKontext.Provider value={navigaceWidgetu}>
        <BezOpravneni co={t('Managero client (hosté, rezervace, věrnost)')} onZpet={() => switchMode('full')} />
      </NavigaceKontext.Provider>
    );
  }
  if (appMode === 'client') {
    return (
      <NavigaceKontext.Provider value={navigaceWidgetu}>
        <MaxGate feature="Managero client" benefit={'Věrnost, rezervace a objednávky od stolu pro vaše hosty patří do plánu Max.' /* i18n-ok (platební a cenové věty jsou právně citlivé, překlad až po lidské revizi) */}>
          <ProfileLinkProvider>
            <ClientAdmin onExit={() => switchMode('full')} initialTab={clientTab} user={user as any} />
          </ProfileLinkProvider>
        </MaxGate>
      </NavigaceKontext.Provider>
    );
  }

  if (appMode === 'togo') {
    // Spodní dok i v TO GO (kolo 6, V01): stejné položky jako administrace, „Více" se
    // všemi pohledy mimo dok a akcemi; klepnutí přepne do administrace na ten pohled.
    const doAdministrace = (fn?: () => void) => { switchMode('full'); fn?.(); };
    const dokToGo = {
      polozky: nav.dok.map(n => ({
        id: n.id, label: n.label, icon: n.icon,
        ...(n.id === 'chat' ? { badge: unreadChat, badgeLabel: t('{n, plural, one {# nepřečtená zpráva} few {# nepřečtené zprávy} other {# nepřečtených zpráv}}', { n: unreadChat }) } : {}),
      })),
      skupiny: mobileGroups,
      odznakVice: { pocet: odznakVice, veta: odznakViceVeta },
      akce: [
        { label: t('Hledat'), icon: 'search', onClick: () => doAdministrace(() => setHledani(true)) },
        { label: t('Nastavení'), icon: 'settings', onClick: () => doAdministrace(openSettings) },
        ...(smiTym ? [{ label: t('Tým'), icon: 'users', onClick: () => doAdministrace(openTeam) }] : []),
        ...(smiKlient ? [{ label: 'Managero client', icon: 'gift', onClick: () => switchMode('client') }] : []),
        ...polozkaHosta,
        { label: t('Odhlásit se'), icon: 'logout', onClick: () => odhlasit({ callbackUrl: '/login' }), danger: true },
      ],
    };
    return (
      <NavigaceKontext.Provider value={navigaceWidgetu}>
        <ProfileLinkProvider>
          <ToGoMode
            user={user as any}
            onExit={() => switchMode('full')}
            onOpenView={(v, arg) => { switchMode('full'); navigate(v, arg); }}
            smiPohled={smiPohled}
            dok={dokToGo}
          />
        </ProfileLinkProvider>
      </NavigaceKontext.Provider>
    );
  }

  // Položky „···" lišty (MenuStranky je přibere do „···" hlavičky, má-li stránka vlastní).
  const polozkyListy: MenuItem[] = [
    ...(ma(UCTENKY) ? [{ label: t('Účtenky'), icon: 'receipt', onClick: () => setReceiptsOpen(true) }] : []),
    ...(smiKlient ? [{ label: t('Přepnout do Managero client'), icon: 'gift', onClick: () => switchMode('client') }] : []),
    { label: t('Přepnout do TO GO režimu'), icon: 'cup', onClick: () => switchMode('togo') },
  ];

  return (
    <NavigaceKontext.Provider value={navigaceWidgetu}>
    <ProfileLinkProvider>
    {/* v4 (P18): „···" jedno na obrazovce — hlavička s vlastními akcemi přibere položky lišty (MenuStranky). */}
    <MenuStrankyProvider polozky={polozkyListy}>
    <div className="flex h-[100dvh] overflow-hidden">
      <DiscardGuard guard={straz.guard} what={coSeZahodi()} />
      {/* Desktop sidebar */}
      <aside className={`${sidebarOpen ? 'w-64' : 'w-[76px]'} glass-strong hidden md:flex m-4 mr-0 rounded-3xl text-[#16181A] flex-col transition-[width] duration-300 flex-shrink-0`}>
        <div className={`flex items-center gap-3 py-3.5 border-b border-black/[0.07] ${sidebarOpen ? 'px-5' : 'px-0 justify-center'}`}>
          <LogoMark size={40} />
          {sidebarOpen && (
            <div className="overflow-hidden">
              <p className="font-bold text-sm leading-tight tracking-tight">{t('Managero')}</p>
              <p className="t-label text-black/40 mt-0.5">{t('Správa podniku')}</p>
            </div>
          )}
        </div>
        {/* Který podnik právě spravuju. Do kola 55 tu název podniku nebyl
            vůbec — s jedním to nevadilo, s třemi je to první otázka. */}
        <div className={`border-b border-black/[0.07] ${sidebarOpen ? 'px-2 py-1.5' : 'px-1 py-1.5'}`}>
          <PodnikSwitcher compact={!sidebarOpen} canCreate onOverview={() => setCurrentView('org')} onNastaveniOrganizace={() => navigate('settings', 'organizace')} />
        </div>
        {/* Šestnáct položek se na notebooku s 900 px na výšku nevejde. Dřív se
            poslední („Nápady") prostě uřízla a nic nenaznačilo, že se rail
            roluje — tak se na ni nikdo nedostal. Teď je odsazení těsnější a
            pod seznamem je měkký přechod, který přiznává, že pokračuje. */}
        <div className="flex-1 min-h-0 relative">
        <nav className="h-full py-1.5 space-y-px px-3 overflow-y-auto scrollbar-thin">
          {nav.sekce.map((sec, si) => {
            // Chat lives in the Messenger dock on desktop, so drop it here.
            const items = sec.items.filter(n => n.id !== 'chat');
            if (!items.length) return null;
            return (
              <div key={sec.id} className={si > 0 ? 'pt-1.5' : ''}>
                {sec.title && (sidebarOpen
                  // Štítek skupiny jako všude jinde (t-label), ne ručně psaný (audit kola 68, rám).
                  ? <p className="t-label px-3.5 pb-0.5">{sec.title}</p>
                  : <div className="mx-3 mb-1.5 h-px bg-black/[0.07]" />
                )}
                <div className="space-y-px">
                  {items.map(item => (
                    <button key={item.id} onClick={() => setCurrentView(item.id)} title={item.label}
                      className={`w-full flex items-center gap-3 py-2 rounded-2xl text-sm font-medium transition duration-200 ${sidebarOpen ? 'px-3.5' : 'px-0 justify-center'} ${
                        currentView === item.id ? 'seg-on' : 'seg-off'
                      }`}>
                      <Icon name={item.icon} size={21} className="flex-shrink-0 i-lead"
                        motion={currentView === item.id ? 'pop' : undefined}
                        key={currentView === item.id ? 'on' : 'off'} />
                      {sidebarOpen && <span className="truncate">{item.label}</span>}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>
        <div className="nav-fade" aria-hidden="true" />
        </div>
        <div ref={ucet.ref} className="p-2.5 border-t border-black/[0.07] relative">
          {accountOpen && accountMenu}
          <button ref={ucet.triggerRef} type="button" onClick={() => setAccountOpen(v => !v)} onKeyDown={ucet.onTriggerKeyDown}
            title={t('Účet')} aria-haspopup="menu" aria-expanded={accountOpen}
            className={`w-full flex items-center gap-3 rounded-2xl transition-colors ${accountOpen ? 'bg-black/[0.06]' : 'bg-black/[0.04] hover:bg-black/[0.05]'} ${sidebarOpen ? 'p-2' : 'p-2 justify-center'}`}>
            <Avatar emoji={user.avatar} size="md" />
            {sidebarOpen && (
              <>
                <div className="flex-1 min-w-0 text-left">
                  <p className="text-sm font-semibold truncate">{user.name}</p>
                  {/* Vedení a vlastník vidí totéž co dřív; jiná role vedení
                      (Provozní, Účetní…) ukáže svůj název — ať je jasné,
                      proč v navigaci něco chybí. */}
                  <p className="text-[11px] text-black/45 truncate">{role && !role.jeVlastnik && role.klic !== 'vedeni' ? role.nazev : t('Zaměstnavatel')}</p>
                </div>
                <Icon name="chevron" size={16} className={`text-black/40 transition-transform ${accountOpen ? 'rotate-180' : ''}`} />
              </>
            )}
          </button>
        </div>
      </aside>

      {/* Main column */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Horní lišta v3: vlevo značka a podnik, vpravo nejvýš dvě akce (hledat,
            oznámení) v šedých kruzích a „···" se vším ostatním (účtenky, Managero
            client, TO GO). Název stránky tu NENÍ — stojí jednou, velkým h1 pod
            lištou (PageHeader). Dřív tu byl tentýž název podruhé a vedle něj pět
            ikon a limetkové kolečko TO GO, takže lišta křičela víc než obsah. */}
        <header className="px-4 min-[360px]:px-5 sm:px-6 pt-3 pb-1 flex items-center gap-1.5 sm:gap-2 flex-shrink-0 min-h-[3.75rem]">
          {/* Ikonové tlačítko bez textu je pro odečítač obrazovky prostě
              „tlačítko". Tenhle přepínač je na každé obrazovce aplikace. */}
          <IconButton icon="menu" onClick={() => setSidebarOpen(v => !v)}
            aria-label={sidebarOpen ? t('Zúžit boční pás') : t('Rozbalit boční pás')}
            aria-expanded={sidebarOpen} className="hidden md:inline-flex" />
          <div className="md:hidden shrink-0"><LogoMark size={30} /></div>
          {/* Přepínač podniků byl jen v bočním pásu, který na telefonu není —
              majitel tří podniků se na mobilu nepřepnul a „Všechny podniky"
              nenašel. S jedním podnikem se nic nekreslí. */}
          <div className="md:hidden shrink-0"><PodnikSwitcher compact canCreate jenPrepinani onOverview={() => setCurrentView('org')} onNastaveniOrganizace={() => navigate('settings', 'organizace')} /></div>
          {/* Název stránky jen pro odečítač: orientace „kde jsem" v landmarku lišty,
              vidět je jednou — jako h1 obrazovky. */}
          <p className="sr-only">{title}</p>
          <div className="flex-1 min-w-0" />
          {/* Sekce skrytá v nastavení podniku, otevřená odkazem nebo widgetem: jedna
              informace, žádné okno. Skrytí je preference, ne zákaz. */}
          {jeSkryty && <Chip tone="muted" size="sm" className="shrink-0">{t('Skrytá sekce')}</Chip>}
          {/* Hledání (paleta Ctrl K) i na telefonu (kolo 6): vedení kontroluje podnik hlavně z mobilu. */}
          <IconButton icon="search" onClick={() => setHledani(true)} title={t('Hledat v aplikaci (Ctrl K)')} aria-label={t('Hledat v aplikaci')} aria-haspopup="dialog" />
          <NotificationBell />
          {/* Všechno ostatní z lišty: Účtenky, přepnutí do Managero client a do TO GO.
              Položky jsou tytéž akce co dřív, jen bez pěti ikon vedle sebe.
              v4: na obrazovce, jejíž hlavička má vlastní „···", jsou tyhle položky v něm
              pod linkou a lišta své kolečko nekreslí (dřív dvě „···" nad sebou). */}
          <MenuListy label={t('Další možnosti')} />
        </header>

        {/* Bannery předplatného vedou rovnou na záložku Předplatné, ne na Účet.
            Past_due je jedno tlačítko (dřív <button> v <button>: neplatné HTML
            a dvě různé cesty podle toho, kam se kliklo). */}
        {plan?.pastDue ? (
          <button type="button" onClick={() => navigate('settings', 'billing')}
            className="mx-4 mt-3 note note-danger text-left font-medium hover:brightness-95 transition">
            <Icon name="warning" size={15} className="inline -mt-0.5 mr-1.5" />{'Platba předplatného se nezdařila.' /* i18n-ok (platební a cenové věty jsou právně citlivé, překlad až po lidské revizi) */}{' '}
            <span className="font-semibold underline underline-offset-2">{t('Zkontrolovat kartu')}</span>
          </button>
        ) : plan?.trialing ? (
          <button type="button" onClick={() => navigate('settings', 'billing')}
            className="mx-4 mt-3 rounded-2xl bg-[#C8F542]/15 border border-[#C8F542]/35 px-4 py-2.5 text-sm text-left text-[#5B7A08] font-medium hover:bg-[#C8F542]/25 transition">
            <Icon name="sparkle" size={15} className="inline -mt-0.5 mr-1.5" />
            {textZkousky(plan)}
          </button>
        ) : plan && plan.effective === 'free' && !plan.hadSubscription ? (
          <button type="button" onClick={() => navigate('settings', 'billing')}
            className="mx-4 mt-3 rounded-2xl bg-[#C8F542]/15 border border-[#C8F542]/35 px-4 py-2.5 text-sm text-left text-[#5B7A08] font-medium hover:bg-[#C8F542]/25 transition">
            {/* Spuštění: lišta visí nad každou obrazovkou nového podniku, v en/de/sk/pl byla česky.
                Česká věta zůstává beze změny; překlad drží smysl vět o kartě z registrace (auth). */}
            <Icon name="sparkle" size={15} className="inline -mt-0.5 mr-1.5" />{t('Vyzkoušejte Pro {n} dní zdarma — neomezený tým, kiosk, odměny a přehledy. Karta se strhne až po měsíci.', { n: TRIAL_DAYS })}
          </button>
        ) : null}
        {/* Ověření e-mailu vedení (spuštění, balík S): jen prosba, nic neblokuje. */}
        <PotvrditEmailBanner />
        {/* relative: absolutně umístěné prvky uvnitř (skryté popisky pro
            odečítač, sr-only) se jinak vztahují k celému dokumentu, ne
            k posuvné <main> — v jejím obsahu ležely pod okrajem obrazovky
            a nafoukly dokument. Na telefonu pak tah prstem po pozadí
            posunul celé rozvržení nahoru: hlavička zmizela a pod kartami
            zůstal prázdný pruh. */}
        <main className={`relative flex-1 ${currentView === 'chat'
            // Chat se na telefonu nescrolluje, takže odsazení pro dok
            // jen ukusovalo z plochy na zprávy: z 844px displeje zbývalo
            // na vlákno 467, a pod psacím polem bylo 80px prázdna.
            ? 'pb-[84px] md:pb-4 overflow-hidden flex flex-col mx-2 my-2 md:m-4'
            // N58: na počítači 96 px dole, ať jde poslední řádek stránky vysunout nad plovoucí chat
            // (56 px v pravém dolním rohu) — s 16 px zůstala částka posledního řádku knihy pod ním.
            : 'pb-36 md:pb-24 overflow-y-auto scrollbar-thin'}`}>
          {currentView === 'chat' ? (
            <ErrorBoundary resetKey={currentView} oblast={title}>{renderView()}</ErrorBoundary>
          ) : (
            <div className="mx-auto w-full max-w-7xl">
              <ErrorBoundary resetKey={currentView} oblast={title}>{renderView()}</ErrorBoundary>
            </div>
          )}
        </main>
      </div>

      {/* Na obrazovce Chatu plovoucí tlačítko nedává smysl — otevírá
          přesně to, co má člověk otevřené pod ním. */}
      {currentView !== 'chat' && ma(KLICE_POHLEDU.chat!) && <MessengerDock user={user as any} />}

      {/* Spodní dok na telefonu — sdílený components/ui/Dock (kolo 69, B8). */}
      <Dock label={t('Spodní navigace')}
        items={nav.dok.map(n => ({
          id: n.id, label: n.label, icon: n.icon,
          ...(n.id === 'chat' && currentView !== 'chat' ? { badge: unreadChat, badgeLabel: t('{n, plural, one {# nepřečtená zpráva} few {# nepřečtené zprávy} other {# nepřečtených zpráv}}', { n: unreadChat }) } : {}),
        }))}
        activeId={currentView}
        onSelect={id => { setCurrentView(id); setMoreOpen(false); }}
        more={{ onClick: () => setMoreOpen(v => !v), active: moreOpen || currentView === 'settings' || currentView === 'team-settings' || mobileSecondary.some(n => n.id === currentView),
          badge: moreOpen || currentView === 'chat' ? 0 : odznakVice, badgeLabel: odznakViceVeta }} />

      {receiptsOpen && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center modal-overlay p-0 sm:p-4" onClick={() => setReceiptsOpen(false)}>
          <div ref={receiptsModal.ref} {...receiptsModal.dialogProps} className="modal-sheet rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 scrollbar-thin" onClick={e => e.stopPropagation()}>
            <DiscardGuard guard={receiptsModal.guard} />
            <div className="flex items-center justify-between gap-3 mb-3">
              <h3 className="t-card flex items-center gap-2">
                <Icon name="receipt" size={20} className="text-[#5B7A08]" />  {t('Účtenky')}
              </h3>
              <button aria-label={t('Zavřít')} onClick={() => setReceiptsOpen(false)} className="btn-icon"><Icon name="close" size={15} /></button>
            </div>
            <ReceiptsPanel />
          </div>
        </div>
      )}

      <MobileMoreSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        groups={mobileGroups}
        activeId={currentView}
        onSelect={setCurrentView}
        actions={[
          { label: t('Hledat'), icon: 'search', onClick: () => { setMoreOpen(false); setHledani(true); } },
          { label: t('Nastavení'), icon: 'settings', onClick: openSettings },
          ...(smiTym ? [{ label: t('Tým'), icon: 'users', onClick: openTeam }] : []),
          { label: `${t('Jazyk')}: ${JAZYK_NAZEV[jazyk]}`, icon: 'globe', onClick: () => { setMoreOpen(false); setJazykOpen(true); } },
          ...(smiKlient ? [{ label: 'Managero client', icon: 'gift', onClick: () => { setMoreOpen(false); switchMode('client'); } }] : []),
          ...polozkaHosta,
          { label: t('Odhlásit se'), icon: 'logout', onClick: () => odhlasit({ callbackUrl: '/login' }), danger: true },
        ]}
      />
      <Toast message={druhaStrana.chyba ? t(druhaStrana.chyba) : null} tone="bad" onClose={druhaStrana.zrusChybu} />
      {/* Cíl hledání jde stejnou cestou jako proklik z widgetu: záložky Managero client („klient:customers") i pohledy administrace. */}
      <HledaniVedeni otevreno={hledaniOtevreno} zavrit={() => setHledani(false)} stranky={nav.vse} akce={akceProHledani('vedeni', smiPohled)} onStranka={navigujZWidgetu}
        ukoly={smiPohled('tasks')} sklad={smiPohled('inventory')} lide={ma('tym.profil')} navody={smiPohled('guides')} postupy={smiPohled('procedures')}
        hoste={smiKlient && ma('zakaznici.zobrazit')} rezervace={smiKlient && ma('rezervace.zobrazit')} receptury={smiPohled('recipes')} menu={smiKlient && ma('menu.zobrazit')} uzaverky={smiPohled('reports')} />
      <JazykOkno open={jazykOpen} onClose={() => setJazykOpen(false)} />
    </div>
    </MenuStrankyProvider>
    </ProfileLinkProvider>
    </NavigaceKontext.Provider>
  );
}

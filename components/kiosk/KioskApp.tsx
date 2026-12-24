'use client';

import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { odhlasit } from '@/lib/odhlaseni';
import { Icon, LogoMark } from '../Icons';
import PosTick from '../PosTick';
import StaffInbox, { useStaffInbox } from '../client/StaffInbox';
import { Modal, Button, Badge, PageHeader } from '../ui';
import KioskInventory, { type PredaniSkladuTabletu } from './KioskInventory';
import KioskNastaveni from './KioskNastaveni';
import KioskTasks from './KioskTasks';
import TerminalTab from './terminal/TerminalTab';
import { MimoSmenuNaMobilu, OdkazDomu } from './terminal/ZamekTerminalu';
import { jeCestaDema } from '@/lib/demo/cesta';
import { useTerminalStav } from './terminal/useTerminal';
import Procedures from '../procedures/Procedures';
import Guides from '../Guides';
import { prevezmiOtevreniNavodu } from '@/lib/otevriNavod';
import CashClosing from '../employee/CashClosing';
import { UDALOST_CTENI_ZA } from '../employee/ZamekUzaverky';
import MessengerDock from '../chat/MessengerDock';
import { usePlan, ProBadge } from '../Pro';
import { useObal } from '../ObalProvider';
import { PlochaWidgetu } from '../widgety/PlochaWidgetu';
import { NavigaceKontext, useHodnotaNavigace } from '../widgety/NavigaceKontext';
import { otevriPostupPoPrechodu } from '@/lib/otevriPostup';
import type { PohledNavigace } from '@/lib/widgety/typy';
import { useJazyk, useT } from '@/lib/i18n/client';
import { fmtDatum, fmtHM } from '@/lib/i18n/format';
import { LOCALE_PRO_JAZYK } from '@/lib/i18n/config';
import { useSmi } from '../widgety/NavigaceKontext';
import { useDataWidgetu } from '../widgety/useDataWidgetu';
import { pragueToday } from '@/lib/pragueTime';
import { radyNavigace, stejneSloupce } from '@/lib/radyNavigace';
import { vyberUkoly } from '@/lib/ukolyPrehled';
import { URL_POSTUPY, URL_PRUBEHY_DNES, vyberPostupy, vyberPrubehy } from '@/lib/postupyPrehled';
import {
  ZALOZKY_TABLETU, viditelneZalozky, zalozkaPoOmezeni, pocetUkoluTabletu, pocetPostupuTabletu, type IdZalozkyTabletu,
} from '@/lib/kioskPrehled';
import {
  KioskShiftProvider, KioskShiftGate, WhoIsWorking, ActivePersonChip, SouhrnPoOdchodu,
  useKioskShift, useNow,
} from './KioskShiftGate';

// Záložky s klíčem oprávnění žijí v lib/kioskPrehled.ts (testy): role tabletu
// bez `sklad.zobrazit` dřív Sklad viděla a dostala 403 až po klepnutí.
const TABS = ZALOZKY_TABLETU;

type IdZalozky = IdZalozkyTabletu;

// Pohled z widgetu → záložka tabletu (kolo 69, B9). Widgety znají pohledy
// z aplikace vedení a zaměstnance ('inventory', 'klient:orders'…); tablet
// má vlastní záložky, tak je tady jednou přeložíme. Co tu není (Rozvrh,
// Finance, chat…), na tabletu nemá kam vést — smiPohled pak vrátí ne
// a widget odkaz vůbec nenakreslí (spec §2.6, pravidlo 4).
const POHLED_NA_ZALOZKU: Record<string, IdZalozky> = {
  tasks: 'tasks',
  procedures: 'procedures',
  inventory: 'inventory',
  'klient:orders': 'orders',
  closing: 'closing',
  guides: 'guides',
};


interface KioskUser { id?: string | number; name: string; role: string; avatar?: string }

/**
 * `mobile`: zaměstnanec přihlášený z vlastního telefonu (app/employee/terminal/page.tsx), ne sdílený tablet.
 * Omezí rozpis na směně jen na jeho vlastní řádek (viz `soloId` v KioskShiftProvider), ať se volič
 * „kdo teď stojí u tabletu" nikdy neukáže — bez něj by šlo bez PINu zaúčtovat akci pod kolegou na směně.
 * `smiProdavat`: server ověřil, že je na směně, takže smí prodávat bez ohledu na roli (stejně jako pozadujTerminal na API).
 * Telefon otevírá rovnou Terminál a místo hlavičky a záložek tabletu má jeden řádek s cestou zpět do aplikace:
 * směnu, úkoly, sklad i uzávěrku má člověk ve své aplikaci. Data a API jsou stejné jako na tabletu.
 */
export default function KioskApp({ user, mobile, smiProdavat }: { user: KioskUser; mobile?: boolean; smiProdavat?: boolean }) {
  const t = useT('kiosk');
  // The shared tablet is a Pro feature. The gate explains instead of erroring.
  const { pro, loaded } = usePlan();
  const { smiPlatby } = useObal();
  if (loaded && !pro) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center p-6">
        <div className="glass-card p-10 max-w-md text-center space-y-3">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-black/[0.05] text-black/50"><Icon name="lock" size={28} /></div>
          <div className="flex items-center justify-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[#16181A]">{t('Kiosk režim')}</h1>
            <ProBadge />
          </div>
          <p className="text-sm text-black/55">{smiPlatby ? t('Sdílený tablet na prodejně — docházka, úkoly, sklad a uzávěrky pro celý tým — patří do plánu Pro. Zapíná se v Nastavení → Předplatné v účtu vedení.') : t('Sdílený tablet na prodejně — docházka, úkoly, sklad a uzávěrky pro celý tým — tarif vašeho podniku nezahrnuje.')}</p>
        </div>
      </div>
    );
  }

  const soloId = mobile ? Number(user.id) : undefined;
  return (
    <KioskShiftProvider soloId={soloId}>
      <PosTick />
      <KioskShell user={user} mobile={mobile} smiProdavat={smiProdavat} />
    </KioskShiftProvider>
  );
}

function KioskShell({ user, mobile, smiProdavat }: { user: KioskUser; mobile?: boolean; smiProdavat?: boolean }) {
  const t = useT('kiosk');
  const { jazyk } = useJazyk();
  const nazevZalozky = (id: IdZalozky): string => {
    switch (id) {
      case 'terminal': return t('Terminál');
      case 'shift': return t('Směna');
      case 'tasks': return t('Úkoly');
      case 'procedures': return t('Postupy');
      case 'inventory': return t('Sklad');
      case 'orders': return t('Objednávky');
      case 'closing': return t('Uzávěrka');
      default: return t('Návody');
    }
  };
  // Záložky podle role tabletu: tablet v kuchyni bez skladu Sklad nemá.
  // useSmi je přísné: dokud /api/teams/mine neodpoví, je vidět jen Směna (žádný
  // záblesk Skladu, který by po načtení zmizel); když načtení selže, ukážou
  // se všechny a rozhodne server — jako u widgetů.
  const smiRole = useSmi();
  const smi = useCallback<typeof smiRole>(klic => (!!smiProdavat && klic === 'terminal.prodavat') || smiRole(klic), [smiProdavat, smiRole]);
  // Terminál (vlastní pokladna) je první záložka a tablet s oprávněním ji vidí vždy: když podnik ještě
  // neprodává přes Terminál (pos_mode ≠ terminal), záložka vysvětlí, kde se zapíná. Schovaná nová funkce
  // se nedá najít (Registr chyb #116); prodej sám hlídá server.
  const smiTerminal = smi('terminal.prodavat');
  useTerminalStav(smiTerminal); // spustí synchronizaci a offline frontu Terminálu hned po přihlášení tabletu
  const terminalVidet = smiTerminal;
  const viditelne = useMemo(() => viditelneZalozky(TABS, smi).filter(z => z.id !== 'terminal' || terminalVidet), [smi, terminalVidet]);
  // Seznam pohledů pro widget Odkaz (výběr cíle): jen záložky, kam z plochy
  // vede cesta (a na které role má), pod id, kterému widgety rozumí.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pohledyTabletu: PohledNavigace[] = useMemo(() => Object.entries(POHLED_NA_ZALOZKU).flatMap(([pohled, zalozka]) => {
    const zal = viditelne.find(x => x.id === zalozka);
    return zal ? [{ id: pohled, label: nazevZalozky(zalozka), icon: zal.icon }] : [];
  }), [t, viditelne]);
  const { active, onShift, selectPerson, requireActive } = useKioskShift();
  const [tab, setTab] = useState<IdZalozky>(mobile ? 'terminal' : 'shift');
  const router = useRouter();
  // D1: v ukázce (/demo) vede „zpět do aplikace“ do ukázky zaměstnance, ne na skutečnou aplikaci za přihlášením.
  const vDemu = typeof window !== 'undefined' && jeCestaDema(window.location.pathname);
  const domu = vDemu ? '/demo?scena=rozvrh&role=zamestnanec' : user.role === 'employer' ? '/employer/overview' : '/employee/shifts';
  // Terminál při otevřeném účtu zabere celou obrazovku (hlavička a záložky tabletu zmizí, ať je víc místa na dlaždice).
  const [terminalCela, setTerminalCela] = useState(false);
  const cela = tab === 'terminal' && terminalCela;
  // Odkaz `?view=terminal` (ukázka, záložka v prohlížeči tabletu) otevře Terminál, jakmile je k dispozici.
  const hlubokyOdkaz = useRef(true);
  useEffect(() => {
    if (!hlubokyOdkaz.current || !viditelne.some(z => z.id === 'terminal')) return;
    hlubokyOdkaz.current = false;
    try { if (new URLSearchParams(window.location.search).get('view') === 'terminal') setTab('terminal'); } catch { /* bez adresy */ }
  }, [viditelne]);
  // Když role o záložku přijde (nebo se oprávnění dočtou), aktivní záložka se
  // vrátí na Směnu — v efektu, ne při renderu.
  useEffect(() => {
    const dalsi = zalozkaPoOmezeni(tab, viditelne);
    if (dalsi !== tab) setTab(dalsi);
  }, [tab, viditelne]);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [nastaveniOtevreno, setNastaveniOtevreno] = useState(false);
  // Počet nových objednávek od stolu do záložky — tablet na baru je první, kdo je má vidět.
  const inbox = useStaffInbox(true);
  const newOrders = Number(inbox.d?.newCount ?? 0);
  // Odznaky Úkolů a Postupů: stejné zdroje (a stejná mezipaměť useDataWidgetu)
  // jako widgety ukoly.dnes a postupy.povinne_dnes na ploše Směna — druhý
  // odběratel žádný dotaz nepřidá. Dotaz jde jen se splněným klíčem (jinak 403).
  const dnes = pragueToday();
  const ukoly = useDataWidgetu(smi('ukoly.zobrazit_tym') ? '/api/tasks' : null, vyberUkoly);
  const postupy = useDataWidgetu(smi('postupy.zobrazit') ? URL_POSTUPY : null, vyberPostupy);
  const behy = useDataWidgetu(smi('postupy.zobrazit') ? URL_PRUBEHY_DNES : null, vyberPrubehy);
  const pocetUkolu = useMemo(() => pocetUkoluTabletu(ukoly.data ?? [], dnes), [ukoly.data, dnes]);
  const pocetPostupu = useMemo(() => pocetPostupuTabletu(postupy.data?.postupy ?? [], behy.data ?? []), [postupy.data, behy.data]);
  // Úkol „Vyrobit limonádu“ s návodem musí na tabletu otevřít ten návod,
  // ne jen přepnout na záložku Návody — u baru se nehledá v seznamu.
  const [wantGuide, setWantGuide] = useState<number | null>(null);
  // Proklik z widgetu do Skladu (Docházející zásoby → `stav:dochazi|Nápoje`): argument putuje
  // jako prop s počítadlem, ať druhý stejný proklik filtr znovu nastaví.
  const [skladPredani, setSkladPredani] = useState<PredaniSkladuTabletu>({ n: 0 });
  // Na tabletu nejsou URL, takže odkaz `?view=guides&guide=N` tu nefunguje.
  // Plovoucí běžec postupů visí nad všemi třemi rozhraními a sám neví, že
  // je na kiosku — proto si otevírání návodů přebereme a přepneme záložku.
  useEffect(() => prevezmiOtevreniNavodu(id => { setWantGuide(id); setTab('guides'); }), []);
  // Návod ze zamčené uzávěrky: přečtení potvrzuje ten, za koho se zavírá —
  // NIKDY tiše ten, kdo byl u tabletu vybraný předtím. Je-li na směně,
  // vybere se u tabletu; kdo už odešel (nebo se dohání včerejšek), toho
  // čtečka dostane i s dnem uzávěrky a server ho ověří podle směny
  // (ctenarNaTabletu). Jméno doplní čtečka z odpovědi serveru.
  const naSmene = useRef(onShift);
  naSmene.current = onShift;
  const [cteniZa, setCteniZa] = useState<{ id: number; name: string; den: string | null } | null>(null);
  useEffect(() => {
    const zmena = (e: Event) => {
      const d = (e as CustomEvent<{ id?: unknown; den?: unknown }>).detail;
      const id = Number(d?.id);
      if (!Number.isFinite(id)) return;
      const den = typeof d?.den === 'string' ? d.den : null;
      const clen = naSmene.current.find(m => m.id === id);
      if (clen) selectPerson(id);
      setCteniZa({ id, name: clen?.name ?? '', den });
    };
    window.addEventListener(UDALOST_CTENI_ZA, zmena);
    return () => window.removeEventListener(UDALOST_CTENI_ZA, zmena);
  }, [selectPerson]);
  // Cíl ze zámku platí jen pro tuhle návštěvu návodů — po odchodu ze záložky
  // se čte zase za toho, kdo je u tabletu vybraný.
  useEffect(() => { if (tab !== 'guides') setCteniZa(null); }, [tab]);
  // Ručně PŘEPNUTÝ člověk u tabletu má přednost před cílem ze zámku. První
  // výběr (null → někdo, třeba když se brána zeptá, kdo u tabletu stojí)
  // cíl nechá — jinak by se návod za odpíchnutého přepsal na toho, kdo
  // zrovna klepl na své jméno.
  const aktivniId = active?.id ?? null;
  const predtimAktivni = useRef(aktivniId);
  useEffect(() => {
    const predtim = predtimAktivni.current;
    predtimAktivni.current = aktivniId;
    if (predtim != null && aktivniId != null && aktivniId !== predtim) {
      setCteniZa(z => (z && z.id !== aktivniId ? null : z));
    }
  }, [aktivniId]);
  const now = useNow();

  // Navigace pro widgety plochy Směna. Proklik vede na záložku tabletu;
  // ta je za KioskShiftGate, takže práce se zapíše pod toho, kdo píchl,
  // stejně jako při ťuknutí na záložku nahoře.
  const navigujZWidgetu = useCallback((pohled: string, arg?: string) => {
    const zalozka = POHLED_NA_ZALOZKU[pohled];
    if (!zalozka) return;
    if (zalozka === 'guides') setWantGuide(arg && /^\d+$/.test(arg) ? Number(arg) : null);
    // Konkrétní postup ze zamčené uzávěrky: detail se otevře, až Postupy
    // naskočí (i po „Kdo jsi?" ve WhoFirst — událost se zkouší znovu).
    if (zalozka === 'procedures' && arg && /^\d+$/.test(arg)) otevriPostupPoPrechodu(Number(arg));
    if (zalozka === 'inventory') setSkladPredani(s => ({ arg, n: s.n + 1 }));
    setTab(zalozka);
  }, []);
  // Jen známé pohledy — a jen ty, na jejichž záložku role tabletu má.
  const smiPohledTabletu = useCallback((pohled: string) => pohled in POHLED_NA_ZALOZKU && viditelne.some(z => z.id === POHLED_NA_ZALOZKU[pohled]), [viditelne]);
  const navigaceWidgetu = useHodnotaNavigace(navigujZWidgetu, smiPohledTabletu, pohledyTabletu, [pohledyTabletu]);
  // The real kiosk session user — used where the surface is shared/read-only.
  const kioskUser = { id: user.id ?? 0, name: user.name, role: 'kiosk', avatar: user.avatar ?? '📟' } as any;
  // Work surfaces run under the person currently selected on the tablet.
  const actingUser = active
    ? ({ id: active.id, name: active.name, role: 'employee', avatar: active.avatar } as any)
    : kioskUser;

  // Dokud se neozve prohlížeč, držíme místo zástupným znakem — jinak by se
  // serverový a klientský čas rozešly a React by překreslil celou obrazovku.
  // Hodiny na kiosku ukazují pražský čas i na tabletu nastaveném jinam.
  // Okna widgetů (NadPlochou v oblastech) a další portály míří do <body>,
  // tedy mimo .kiosk-surface — a přišla by o tabletových 14 px písma a 44 px
  // cílů. Třída na <body> po dobu tabletu platí i pro ně. Samotná
  // .kiosk-surface nemá vlastní vzhled, jen pravidla pro potomky, takže
  // dvojí výskyt (body i obal) nic nezdvojí.
  useEffect(() => {
    document.body.classList.add('kiosk-surface');
    return () => { document.body.classList.remove('kiosk-surface'); };
  }, []);

  // Hodiny jdou podle formátu času: osobní volba přebíjí podnik (teams.time_format), na tabletu tedy platí nastavení podniku.
  const clock = now ? fmtHM(new Date(now).toLocaleTimeString(LOCALE_PRO_JAZYK[jazyk], { timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit' })) : '—:—';
  // Datum musí jít stejným pásmem jako hodiny: tablet v UTC by ve 0:30 pražského času ukázal půlnoční hodiny a včerejší datum.
  const dateStr = now ? fmtDatum(now, { jazyk, styl: 'denDlouze' }) : '\u00a0';
  const popisekObjednavek = t('Nové objednávky: {n}', { n: newOrders });
  const popisekUkolu = t('Nesplněné úkoly: {n}', { n: pocetUkolu });
  const popisekPostupu = t('Nehotové povinné postupy: {n}', { n: pocetPostupu });

  // Navigace tabletu (N66): řady podle toho, co se vejde celými slovy.
  const navRef = useRef<HTMLElement>(null);
  const [radyZmerene, setRady] = useState<{ pocet: number; sloupcu: number; stejne: boolean; rady: number[][] } | null>(null);
  // Změřené řady platí jen pro stejný počet pilulek, pro jaký vznikly. Když záložky přibudou (oprávnění a
  // Terminál dorazí až po prvním vykreslení), staré řady by vykreslily jen tolik pilulek, kolik znaly — a nové
  // měření by z toho zase napočítalo totéž. Do přeměření se proto kreslí všechny ve výchozím rozvržení.
  const rady = radyZmerene && radyZmerene.rady.reduce((a, r) => a + r.length, 0) === viditelne.length ? radyZmerene : null;
  const klicNavigace = `${jazyk}|${viditelne.map(z => z.id).join(',')}|${newOrders}|${pocetUkolu}|${pocetPostupu}`;
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) { setRady(null); return; }
    const zmer = () => {
      const tl = [...nav.querySelectorAll<HTMLElement>('button[data-zalozka]')];
      if (tl.length === 0) return;
      // Přirozená šířka pilulky: odsazení + děti (text celou šířkou, i když je teď zkrácený) + mezery.
      const sirky = tl.map(b => {
        const cs = getComputedStyle(b);
        const deti = [...b.children] as HTMLElement[];
        const obsah = deti.reduce((a, d) => a + (d.dataset.nazev != null ? d.scrollWidth : d.getBoundingClientRect().width) + (parseFloat(getComputedStyle(d).marginLeft) || 0), 0);
        return Math.ceil(parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + obsah + (parseFloat(cs.columnGap) || 0) * Math.max(0, deti.length - 1)) + 2;
      });
      const misto = nav.clientWidth - (parseFloat(getComputedStyle(nav).paddingLeft) || 0) - (parseFloat(getComputedStyle(nav).paddingRight) || 0);
      const r = radyNavigace(sirky, 6, misto);
      // Stejně široké sloupce jen když vyjdou řady plné (8 = 4 + 4): mřížka 5 + 3 nechala v druhé řadě díru.
      // Jinak řady s různě širokými pilulkami, každá přes celou šířku.
      const sl = Math.ceil(sirky.length / r.length);
      const plne = r.length > 1 && sirky.length % sl === 0 && stejneSloupce(sirky, 6, misto, Array.from({ length: r.length }, () => Array<number>(sl).fill(0)));
      const dalsi = { pocet: r.length, sloupcu: plne ? sl : Math.max(...r.map(x => x.length), 1), stejne: plne, rady: r };
      setRady(p => (p && JSON.stringify(p) === JSON.stringify(dalsi) ? p : dalsi));
    };
    zmer();
    const ro = new ResizeObserver(zmer);
    ro.observe(nav);
    // Písmo se může načíst až po prvním změření.
    void document.fonts?.ready.then(zmer);
    return () => ro.disconnect();
  }, [klicNavigace, mobile, cela]);

  const pilulka = (t: (typeof viditelne)[number]) => t && (
          // aria-current: odečítač musí říct, na které obrazovce obsluha je —
          // třída seg-on je jen pro oko (v tmavém režimu ji odliší světlý okraj v globals.css).
    <button key={t.id} type="button" onClick={() => setTab(t.id)}
            aria-current={tab === t.id ? 'page' : undefined}
            // v4 (P2, P11): na tabletu záložky rostou rovným dílem a vyplní řadu L→R — dřív se
            // poslední („Návody") zalomila sama na další řádek k levému okraji.
            data-zalozka={t.id}
            className={`inline-flex items-center justify-center gap-2 sm:gap-1.5 px-5 sm:px-2 py-3 rounded-full text-sm font-semibold whitespace-nowrap min-h-[48px] transition active:scale-[0.97] ${
              rady ? (rady.stejne ? 'min-w-0' : 'flex-auto min-w-0')
                : `shrink-0 sm:shrink sm:min-w-0 lg:flex-auto ${viditelne.length > 5 && viditelne.length % 2 === 1 ? 'sm:max-lg:last:col-span-2' : ''}`} ${
              tab === t.id ? 'seg-on' : 'btn-secondary'
            }`}>
            <Icon key={tab === t.id ? 'on' : 'off'} name={t.icon} size={17}
              className="i-lead shrink-0" motion={tab === t.id ? 'pop' : undefined} /> <span data-nazev="" className="min-w-0 truncate">{nazevZalozky(t.id)}</span>
            {/* Jeden odznak jako v doku a na zvonku (DP §3.20): inkoust
                s limetkovým číslem, ne ručně limetková pilulka. Na vybrané
                (inkoustové) záložce odliší odznak prstenec plochy. Úkoly a
                Postupy nesou počet stejně jako Objednávky; Uzávěrka tečku nemá. */}
            {t.id === 'orders' && (
              <Badge count={newOrders} max={99} className="ml-0.5" label={popisekObjednavek} />
            )}
            {t.id === 'tasks' && (
              <Badge count={pocetUkolu} max={99} className="ml-0.5" label={popisekUkolu} />
            )}
            {t.id === 'procedures' && (
              <Badge count={pocetPostupu} max={99} className="ml-0.5" label={popisekPostupu} />
            )}
          </button>
  );

  return (
    <NavigaceKontext.Provider value={navigaceWidgetu}>
    <div className={`kiosk-surface flex flex-col ${cela ? 'terminal-cela h-[calc(100dvh-var(--obal-top,0px))] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]' : mobile ? 'min-h-[calc(100dvh-var(--obal-top,0px))] px-4 pt-3 sm:p-8' : 'min-h-[100dvh] p-5 sm:p-8 md:pr-20'}`}>
      {/* Záložky bez plochy nemají viditelný nadpis — identitu nese jméno
          a hodiny v hlavičce tabletu. Pro odečítač obrazovky ale obrazovka
          jméno mít musí. Směna má vlastní h1 v hlavičce plochy, tam by
          byl druhý (DP T6: právě jeden h1). */}
      {tab !== 'shift' && <h1 className="sr-only">{t('Kiosk — {jmeno}', { jmeno: user.name })}</h1>}
      {/* Header */}
      {/* Kiosk běží hlavně na tabletu, ale na úzkém displeji se jméno mačkalo
          mezi značku a velké hodiny na 28 px. Identita si vezme celý řádek
          a hodiny se zalomí pod ni. */}
      {mobile && !cela && (
        <header className="flex items-center gap-1 -ml-2">
          <OdkazDomu href={domu} aria-label={t('Zpět do aplikace')} title={t('Zpět do aplikace')}
            className="h-12 w-12 shrink-0 rounded-full grid place-items-center transition active:scale-[0.95] hover:bg-black/[0.05]"><Icon name="chevronLeft" size={24} /></OdkazDomu>
          <p aria-hidden className="flex-1 min-w-0 truncate text-[22px] font-bold tracking-tight text-[#16181A]">{t('Terminál')}</p>
          <span className="min-w-0 truncate text-sm text-black/60">{user.name}</span>
        </header>
      )}
      {!mobile && !cela && <header className="flex items-center justify-between gap-x-4 gap-y-3 flex-wrap">
        <div className="flex items-center gap-3 min-w-0 basis-full sm:basis-0 sm:flex-1">
          <LogoMark size={44} />
          <div className="min-w-0 flex-1">
            <p className="font-bold text-lg tracking-tight text-[#16181A] truncate">{user.name}</p>
            <p className="text-sm text-black/45 cz-sentence truncate">{dateStr}</p>
          </div>
        </div>
        {/* v4 (P2, P18): druhá řada hlavičky nezalamuje — na telefonu přes celou šířku (čip a hodiny vlevo,
            ikonová tlačítka na pravé hraně), dřív „Odhlásit" spadl sám na další řádek. */}
        <div className="flex items-center gap-3 basis-full sm:basis-auto min-w-0">
          <span className="min-w-0 empty:hidden"><ActivePersonChip /></span>
          <span className="flex-1 sm:hidden" aria-hidden />
          {/* Na telefonu má čas stavový řádek systému — velké hodiny by jménu u čipu nechaly „Eli…" (audit K01). */}
          <p className="hidden sm:block shrink-0 text-3xl font-bold tracking-tight text-[#16181A] tabular-nums leading-none">{clock}</p>
          {/* Odhlášení tabletu je pro obsluhu slepá ulička: e-mail ani heslo
              zařízení nikdo z baru nezná, takže jedno ťuknutí znamená tablet
              mimo provoz do příchodu vedení. Proto se ptáme. Na mobilu
              zaměstnance je to jeho vlastní účet, odhlášení není slepá ulička. */}
          {/* Nastavení tabletu (jazyk, motiv, písmo): jen ikona, ať obsluhu u baru nic nezdržuje. Platí jen pro tenhle tablet. */}
          <Button variant="ghost" iconOnly icon="globe" aria-label={t('Nastavení tabletu')} title={t('Nastavení tabletu')}
            className="shrink-0" onClick={() => setNastaveniOtevreno(true)} />
          <Button variant="secondary" iconOnly icon="logout" aria-label={t('Odhlásit tablet')} title={t('Odhlásit tablet')}
            className="shrink-0" onClick={() => setConfirmSignOut(true)} />
        </div>
      </header>}

      {/* Tabs — big touch targets for a shared tablet. v3: nevybraná záložka je šedá
          pilulka (btn-secondary — `.glass` na <button> přebíjí preflight a záložky pak
          vypadaly jako holý text), vybraná inkoustová jako výběr v navigaci; limetka
          zůstává hlavní akci obrazovky. Velikost 48 px pro prst u baru beze změny. */}
      {/* Na tabletu se záložky zalomí místo scrollování: 882 px pásu se do
          712 px nevešlo a poslední („Uzávěrka") byla uříznutá bez jakéhokoli
          náznaku, že tam ještě něco je. U baru se nehledá posuvník. */}
      {/* Na telefonu (pod sm) jeden posuvný řádek: sedm šedých pilulek by se zalomilo do čtyř
          řad nad obsahem. Tablet zalamuje do mřížky dál. */}
      {/* Kolo 2 štafety (vzhled 5, N19): na tabletu na šířku (od 1024) je navigace JEDNA řada — osm pilulek se
          zalamovalo na 7 + 1 a „Návody" natažené přes celou druhou řadu vypadaly jako chyba. Užší tablet (768)
          má mřížku dvou stejných řad (4 + 4), ne zbytek na vlastním řádku. */}
      {/* Kolo 4 (N66): německy bylo na 1024 px všech osm pilulek zkrácených („Termi…", „Kassenabsch…"). Počet řad
          teď určuje, co se vejde CELÝMI slovy (lib/radyNavigace): česky na šířku jedna řada jako dřív, delší jazyk
          dvě vyrovnané řady, úzký tablet podle potřeby víc. Než se změří (první vykreslení), platí staré rozvržení. */}
      {!mobile && !cela && <nav ref={navRef} data-rady={rady ? rady.pocet : undefined}
        style={{ '--sl': rady ? rady.sloupcu : viditelne.length > 5 ? Math.ceil(viditelne.length / 2) : Math.max(1, viditelne.length) } as React.CSSProperties}
        className={rady
          ? `mt-5 gap-1.5 ${rady.stejne ? 'grid grid-cols-[repeat(var(--sl),minmax(0,1fr))]' : 'flex flex-col'}`
          : 'mt-5 flex gap-1.5 lg:max-xl:gap-1 overflow-x-auto scrollbar-none -mx-1 px-1 sm:grid sm:overflow-x-visible sm:grid-cols-[repeat(var(--sl),minmax(0,1fr))] lg:flex lg:flex-nowrap'}>
        {rady && !rady.stejne
          // Řady s různě širokými pilulkami: každá řada vyplní šířku, slova zůstávají celá.
          ? rady.rady.map((rada, i) => <div key={i} className="flex gap-1.5">{rada.map(x => pilulka(viditelne[x])).filter(Boolean)}</div>)
          : viditelne.map(pilulka)}
      </nav>}

      {/* Směna je vždy dostupná — tady se píchá příchod. Od kola 69 je to
          plocha s widgety (kiosk.smena): nástěnka, předávka, objednávky od
          stolu, povinné postupy… skládá je vedení v Nastavení → Stránky,
          tablet sám jen čte (rezim jen-cteni, sdílené zařízení). Nástrojem
          plochy je „Kdo je na směně" — příchod, odchod a kdo u tabletu stojí. */}
      {tab === 'shift' && (
        <main className="flex-1 mt-5 kiosk-zalozka">
          <ZapisPodJmenem>
            {zamceno => (
              <PlochaWidgetu
                stranka="kiosk.smena"
                rezim="jen-cteni"
                hlavicka={{
                  title: t('Směna'),
                  subtitle: zamceno
                    ? t('Tablet je zamčený — widgety se odemknou, jakmile se někdo odpíchne.')
                    : t('Kdo je na směně a co dnes čeká.'),
                }}
                nastroj={<WhoIsWorkingOrLock />}
              />
            )}
          </ZapisPodJmenem>
        </main>
      )}

      {/* Everything else unlocks once somebody is on shift and records under
          the active person's account. Widgety na Směně hlídá ZapisPodJmenem. */}
      {tab !== 'shift' && (
        <KioskShiftGate zamek={mobile ? <MimoSmenuNaMobilu domu={domu} /> : undefined}>
          {/* Audit K03/K04/B12: všechny záložky tabletu mají stejnou hlavičku (nadpis + věta)
              a obsah na stejné hraně L/R. Úkoly, Sklad a Objednávky byly bez nadpisu; Postupy,
              Uzávěrka a Návody měly vlastní kontejner (Postupy max-w-5xl na střed: hrana 102 px
              proti 32 px) — `.kiosk-zalozka` v globals.css ho na tabletu srovná s ostatními. */}
          {tab === 'terminal' && (
            <WhoFirst>
              <main className={`flex-1 flex flex-col ${cela ? 'min-h-0' : mobile ? 'mt-2' : 'mt-5'}`}>
                <TerminalTab mobile={mobile} onCelaObrazovka={setTerminalCela}
                  jdiNaUzaverku={() => { if (mobile) router.push(user.role === 'employer' ? '/employer/overview?view=reports' : '/employee/shifts?view=closing'); else setTab('closing'); }} />
              </main>
            </WhoFirst>
          )}
          {tab === 'tasks' && (
            <main className="flex-1 mt-5 space-y-5">
              <PageHeader title={nazevZalozky('tasks')} subtitle={t('Co je dnes potřeba udělat. Ťukni na úkol, až je hotový.')} />
              <KioskTasks onOpenGuide={id => { setWantGuide(id); setTab('guides'); }} />
            </main>
          )}
          {tab === 'procedures' && (
            <WhoFirst>
              <main className="flex-1 mt-5 kiosk-zalozka"><Procedures user={actingUser} /></main>
            </WhoFirst>
          )}
          {tab === 'inventory' && (
            <WhoFirst>
              <main className="flex-1 mt-5 space-y-5">
                <PageHeader title={nazevZalozky('inventory')} subtitle={t('Co dochází a co jsi přivezl — zapiš to rovnou tady.')} />
                <KioskInventory predani={skladPredani} />
              </main>
            </WhoFirst>
          )}
          {tab === 'orders' && (
            <main className="flex-1 mt-5 space-y-5">
              <PageHeader title={nazevZalozky('orders')} subtitle={t('Objednávky od stolu — přijmi je a dej vědět, až jsou hotové.')} />
              <StaffInbox />
            </main>
          )}
          {tab === 'closing' && <main className="flex-1 mt-5 kiosk-zalozka"><CashClosing user={kioskUser} jdiNaTerminal={() => setTab('terminal')} /></main>}
          {tab === 'guides' && (
            <main className="flex-1 mt-5 kiosk-zalozka">
              {/* Čtení se potvrzuje za vybraného člověka; bez výběru se čtečka zeptá. */}
              <Guides user={kioskUser} ticksFor={active?.id ?? null} openGuideId={wantGuide}
                zaKoho={cteniZa ?? (active ? { id: active.id, name: active.name } : null)} vyberKoho={requireActive} />
            </main>
          )}
        </KioskShiftGate>
      )}

      {!mobile && !cela && <MessengerDock user={kioskUser} />}

      <KioskNastaveni open={nastaveniOtevreno} onClose={() => setNastaveniOtevreno(false)} />

      {/* Souhrn směny po odchodu: uvnitř navigace tabletu, ať „Vyplnit uzávěrku" přepne záložku. */}
      <SouhrnPoOdchodu />

      <Modal open={confirmSignOut} onClose={() => setConfirmSignOut(false)} size="sm"
        title={t('Odhlásit tablet?')}
        subtitle={t('Zařízení se vrátí na přihlašovací obrazovku a bude potřeba e-mail a heslo tabletového účtu. Odpíchnout se odsud do té doby nepůjde.')}
        footer={<>
          <Button variant="secondary" onClick={() => setConfirmSignOut(false)}>{t('Zrušit')}</Button>
          <Button variant="primary" icon="logout" onClick={() => odhlasit({ callbackUrl: '/login' })}>{t('Odhlásit tablet')}</Button>
        </>}>
        <p className="t-meta text-pretty">
          {t('Tohle není konec směny — na ten je tlačítko u jména nahoře.')}
        </p>
      </Modal>
    </div>
    </NavigaceKontext.Provider>
  );
}

/**
 * Widgety na ploše Směna stojí mimo KioskShiftGate (plocha je vidět i na
 * zamčeném tabletu), a přitom některé zapisují: „Vyrobeno", „Přijmout"
 * objednávku od stolu, kartička hosta, „Zapsat novou věc", úkoly. Bez téhle
 * pojistky by šel zápis pod anonymní účet tabletu, nebo pod toho, kdo zůstal
 * v cookie — přesně to, co kolo 19 zakázalo („tablet nesmí hádat").
 *
 * - Nikdo na směně: widgety jsou `inert` (nejdou ťuknout ani zaostřit),
 *   nástroj — zamykací obrazovka s příchodem — zůstává živý.
 * - Na směně víc lidí a nikdo vybraný: první ťuknutí na ovládací prvek
 *   widgetu se zadrží a tablet se zeptá, kdo u něj stojí (requireActive,
 *   stejně jako WhoFirst). Po výběru se ťuknutí zopakuje, po zavření
 *   výběru se nestane nic.
 *
 * Widgety samy o tabletu nevědí (patří všem rozhraním), proto se hlídá
 * tady, na hranici plochy — jedno místo pro každý widget, i ten, který
 * vedení přidá do rozložení později.
 */
const NASTROJ_PLOCHY = 'nastroj';
const OVLADACI_PRVEK = 'button, a[href], input, select, textarea, summary, label, [role="button"], [role="menuitem"], [role="checkbox"], [role="switch"]';

function ZapisPodJmenem({ children }: { children: (zamceno: boolean) => React.ReactNode }) {
  const { active, onShift, requireActive, loading } = useKioskShift();
  const obal = useRef<HTMLDivElement>(null);
  const zamceno = onShift.length === 0;
  const ptatSe = !active && onShift.length > 1;
  /** Opakované ťuknutí po výběru osoby — to už pustit. */
  const propustit = useRef(false);

  // `inert` na buňky widgetů (ne na nástroj). Plocha si buňky překresluje
  // sama (načtení rozložení, obnovení), proto hlídač změn ve stromu.
  useLayoutEffect(() => {
    const el = obal.current;
    if (!el) return;
    const nastav = () => {
      el.querySelectorAll<HTMLElement>('li[data-widget]').forEach(li => {
        const ma = zamceno && li.dataset.widget !== NASTROJ_PLOCHY;
        if (li.hasAttribute('inert') !== ma) li.toggleAttribute('inert', ma);
      });
    };
    nastav();
    const hlidac = new MutationObserver(nastav);
    hlidac.observe(el, { childList: true, subtree: true });
    return () => {
      hlidac.disconnect();
      el.querySelectorAll<HTMLElement>('li[data-widget][inert]').forEach(li => li.removeAttribute('inert'));
    };
  }, [zamceno]);

  const prvekWidgetu = (cil: EventTarget | null): HTMLElement | null => {
    if (!(cil instanceof Element)) return null;
    const li = cil.closest<HTMLElement>('li[data-widget]');
    // Portál (okno widgetu) v DOM do buňky nepatří — to už prošlo branou při otevření.
    if (!li || !obal.current?.contains(li) || li.dataset.widget === NASTROJ_PLOCHY) return null;
    const prvek = cil.closest<HTMLElement>(OVLADACI_PRVEK);
    return prvek && li.contains(prvek) ? prvek : null;
  };

  const zeptatSeANavazat = (prvek: HTMLElement, akce: () => void) => {
    void requireActive().then(kdo => {
      if (!kdo) return;
      // Po výběru se musí překreslit a zapsat cookie s osobou (efekt
      // v KioskShiftProvider) — až pak smí odejít zápis.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!prvek.isConnected) return;
        propustit.current = true;
        try { akce(); } finally { propustit.current = false; }
      }));
    });
  };

  const onClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!ptatSe || propustit.current) return;
    const prvek = prvekWidgetu(e.target);
    if (!prvek) return;
    e.preventDefault();
    e.stopPropagation();
    zeptatSeANavazat(prvek, () => prvek.click());
  };
  // Pole ve widgetu (rychlý zápis) jde zaostřit i Tabem, bez kliknutí.
  const onFocusCapture = (e: React.FocusEvent<HTMLDivElement>) => {
    if (!ptatSe || propustit.current) return;
    const cil = e.target as HTMLElement;
    if (!cil.matches('input, select, textarea') || !prvekWidgetu(cil)) return;
    cil.blur();
    zeptatSeANavazat(cil, () => cil.focus());
  };

  return (
    <div ref={obal} onClickCapture={onClickCapture} onFocusCapture={onFocusCapture}
      data-kiosk-zapis={zamceno ? 'zamceno' : ptatSe ? 'kdo' : 'ok'}>
      {/* Během prvního načtení rozpisu je plocha taky inert (nevíme, kdo je
          na směně), ale „zamčeno" do podtitulku píšeme až podle odpovědi. */}
      {children(zamceno && !loading)}
    </div>
  );
}

/**
 * Záložky, kde se zapisuje práce, se neotevřou dřív, než tablet ví, kdo u něj
 * stojí. Bez toho běžel zavírací postup pod účtem tabletu — a v uzávěrce pak
 * stálo, že ho odklikal „iPad na baru".
 *
 * Když je na směně jeden člověk, není co splést a tohle se nikdy neukáže.
 */
function WhoFirst({ children }: { children: React.ReactNode }) {
  const t = useT('kiosk');
  const { active, onShift, requireActive } = useKioskShift();
  if (active || onShift.length === 0) return <>{children}</>;
  return (
    <div className="flex-1 flex items-start justify-center pt-10 pb-10">
      <div className="card w-full max-w-lg p-8 text-center">
        <div className="mx-auto h-16 w-16 rounded-full bg-black/[0.05] text-black/50 grid place-items-center">
          <Icon name="user" size={30} />
        </div>
        <h2 className="t-page mt-5">{t('Kdo teď u tabletu stojí?')}</h2>
        <p className="text-black/50 mt-2.5 max-w-sm mx-auto text-pretty">
          {t('Na směně je vás víc. Ať se práce zapíše pod správné jméno, ťukni na sebe.')}
        </p>
        {/* Jediná akce obrazovky → jediná limetka (DP §3.1), velikost lg pro tablet. */}
        <Button variant="accent" size="lg" icon="user" className="mt-7" onClick={() => { void requireActive(); }}>
          {t('Vybrat sebe')}
        </Button>
      </div>
    </div>
  );
}

// Nástroj plochy Směna: když nikdo nepíchl, je to zamykací obrazovka (a tím
// i příchod), jinak „Kdo teď pracuje". Jeden nástroj pro prázdnou i běžící
// směnu — widgety kolem se nemusí starat, v jakém stavu tablet je.
function WhoIsWorkingOrLock() {
  const { onShift } = useKioskShift();
  if (onShift.length === 0) return <KioskShiftGate>{null}</KioskShiftGate>;
  return <WhoIsWorking />;
}

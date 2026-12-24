'use client';

// Widgety oblasti „Sklad a výroba" — komponenty (kolo 68 a 69, spec §2.5, §2.6 a §6.3).
//
// Vlastník: balík B3 (spec §6.3) — do souboru nesahá nikdo jiný.
// Metadata (název, velikosti, oprávnění, `stav`) jsou v lib/widgety/katalog/sklad.ts,
// výpočty (co dochází, co koupit, hodnota zásob, chybějící údaje) v lib/skladPrehled.ts;
// tady je jen kreslení. Klíč v KOMPONENTY = id widgetu a musí sedět se `stav: 'hotovo'`
// v katalogu — test AK-20 v scripts/testy/k68-widgety.ts klíče čte z textu, proto bez spreadu.
//
// Kolo 69: bloky, které stránka Sklad kreslila natvrdo nad seznamem (návrhy od týmu,
// chybějící údaje, souhrn „kriticky/dochází", K výrobě, objednávky) a okna schovaná
// v menu (hlášení, inventura) jsou widgety. Dřív byly až čtyři tónované karty nad sebou
// (DP §6.3), řádky návrhů jako boxy v tónované kartě (karta v kartě) a každé potvrzení
// přes confirm(). Teď bílé karty s `.list`, schválení v řádku `primary`, zamítnutí
// přes <Modal> s `danger-solid` a potvrzení Toastem.
//
// Oprávnění (spec §1.5, katalog): widget se kreslí a ptá serveru, až když
// `nacteno && vse (všechny) && nektere (aspoň jedno)`; tlačítka a pole podle
// `opravneni.pole` přes useSmi. Dotazy jen přes useDataWidgetu (sdílená mezipaměť —
// Sklad, nástroj i náhledy čtou tentýž /api/inventory jednou). V náhledu (galerie)
// se nic nezapisuje, nenaviguje ani neotevírá.

import { kObjednani, objednanePolozky, type ObjednavkaNakupu } from '@/lib/nakupSeznam';
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DefiniceWidgetu, KomponentaWidgetu, Navigace, WidgetProps } from '@/lib/widgety/typy';
import { widget } from '@/lib/widgety/katalog';
import { apiMessage, okJson } from '@/lib/api';
import { pragueToday } from '@/lib/pragueTime';
import { useT, type PrekladFn } from '@/lib/i18n/client';
import { aktualniJazyk } from '@/lib/i18n/stav';
import { LOCALE_PRO_JAZYK } from '@/lib/i18n/config';
import {
  KLIC_NAKUP, KLIC_UPRAVIT, UDALOST_NAKUP, UDALOST_UPRAVIT,
  chybiUdaje, cekajiciObjednavky, historieObjednavek, hodnotaZasob, utrataZaMesic, jeAktivni, nakupniSeznam, podstrom, poDodavatelich,
  souhrnKategorie, stavInventury, stavZasoby, vyberHlaseni, vyberKategorie, vyberPohyby,
  MAX_NASOBEK_PRIJMU, nedodano, posledniCenyBaleni, radkyKPrijmu, rozdilPrijmu, souhrnPrijmu,
  navrhNaDni, tonDojde, vyberPredpoved,
  type DruhPohybu, type HodnotaZasob, type Hlaseni, type KategorieSkladu, type Objednavka, type PolozkaSkladu, type Pohyb, type PredpovedPolozky, type RadekObjednavky,
} from '@/lib/skladPrehled';
import { cenaDoPole, cenaZFormulare } from '@/lib/cena';
import { pocetDoPole, pocetZPole } from '@/lib/inventura';
import { Icon } from '../../Icons';
import { Avatar, BulkBar, Button, Chip, Field, Input, ListRow, Modal, SearchField, Segmented, SelectBox, Sloupec, Stat, Textarea, Toast, Well, useSelection } from '../../ui';
import { useOpravneni } from '../../role/useOpravneni';
import { useMoney, useSymbol } from '../../CurrencyProvider';
import PoleMnozstvi from '../../inventory/PoleMnozstvi';
import type { ToMake } from '../../inventory/ProductionBoard';
import NewStockEntry from '../../inventory/NewStockEntry';
import FotkyDokladu from '../../ucetni/FotkyDokladu';
import StocktakeModal from '../../inventory/Stocktake';
import { Widget, useVyrizeno, useWidget, type StavNacteni } from '../Widget';
import { obnovDataWidgetu, useDataWidgetu } from '../useDataWidgetu';
import { useNavigace, useSmi } from '../NavigaceKontext';
import { skladArg } from '@/lib/skladPredani';
import { useUlozeno } from '@/lib/useUlozeno';

// ---------------------------------------------------------------------------
// Společné drobnosti
// ---------------------------------------------------------------------------

const URL_SKLAD = '/api/inventory';
const URL_KATEGORIE = '/api/inventory/categories';
/** Předpověď spotřeby (kolo 8, R8-4): denní spotřeba a „dojde za" z odpisů posledních 28 dní. */
const URL_PREDPOVED = '/api/inventory/forecast';

const seznam = (x: unknown): any[] => (Array.isArray(x) ? x : []);
// Čísla se píšou podle zvoleného jazyka (v němčině „1.250“, v angličtině „1,250“),
// ne napevno česky; `aktualniJazyk` je jazyk prohlížeče aplikace i mimo hook.
const cislo = (n: number) => n.toLocaleString(LOCALE_PRO_JAZYK[aktualniJazyk()]);
/** Množství skladu: až tři desetinná místa (0,125 kg), celé bez čárky. */
const mnozstvi = (n: number) => n.toLocaleString(LOCALE_PRO_JAZYK[aktualniJazyk()], { maximumFractionDigits: 3 });
/** „…a další 2" / „…a dalších 5" — strop seznamu se nesmí zamlčet (DP §3.6). */
const aDalsich = (n: number, t: PrekladFn) => t('…a {n, plural, one {# další} few {# další} other {# dalších}}', { n });

/** Položky skladu z odpovědi /api/inventory (surově, filtruje se až v komponentě podle nastavení). */
const vyberSklad = (raw: unknown): PolozkaSkladu[] => seznam(raw) as PolozkaSkladu[];

/** „před 5 min", „před 2 h", „před 3 dny" — pro řádky, kde přesný čas nic neřekne. */
function pred(iso: string | null | undefined, t: PrekladFn): string {
  if (!iso) return '';
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return t('právě teď');
  if (min < 60) return t('před {n} min', { n: min });
  const h = Math.round(min / 60);
  if (h < 24) return t('před {n} h', { n: h });
  const dny = Math.round(h / 24);
  return t('před {n, plural, one {# dnem} few {# dny} other {# dny}}', { n: dny });
}

const datumKratce = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(LOCALE_PRO_JAZYK[aktualniJazyk()], { day: 'numeric', month: 'numeric', year: 'numeric' }) : '');

/**
 * Brána widgetu (spec §1.5): přísně `nacteno && všechny z vse && aspoň jedno
 * z nektere`. Samotné `ma()` před načtením oprávnění vrací ANO a dotaz by
 * odešel dřív, než víme, jestli na data divák má; `ma(pole)` navíc znamená
 * „stačí kterékoli", takže widget se dvěma povinnými klíči (Suroviny bez
 * ceny: receptury + ceny, N4) by prošel i s jedním. Když /api/teams/mine
 * selže, rozhodl už server — widget je na ploše jen tehdy, když ho vrátil.
 */
function useBrana(id: string): { ok: boolean; ceka: boolean } {
  const { nacteno, chyba, ma } = useOpravneni();
  const o = widget(id)?.opravneni ?? { vse: ['sklad.zobrazit'], nektere: [] };
  if (!nacteno) return { ok: chyba, ceka: !chyba };
  const ok = o.vse.every(k => ma(k)) && (o.nektere.length === 0 || o.nektere.some(k => ma(k)));
  return { ok, ceka: false };
}

/** Klíč tlačítka nebo pole z katalogu (`opravneni.pole`). */
const pole = (def: DefiniceWidgetu | undefined, klic: string): string | string[] | undefined => def?.opravneni.pole?.[klic];

/** „Ještě nevíme, jestli smí": kostra a žádný dotaz. */
const CEKA: StavNacteni = { data: null, error: null, loading: true, reload: () => {} };

/**
 * Okno a toast z widgetu se kreslí do <body>, ne do karty. Buňka mřížky
 * dostává transformace (FLIP, promáčknutí při podržení) a pod transformovaným
 * předkem by `position: fixed` počítalo od karty, ne od okna prohlížeče.
 * `data-plocha-chrom` říká ploše, že klepnutí a podržení v okně nejsou gesta
 * nad widgetem — React události z portálu bublají stromem až do plochy.
 */
function NadPlochou({ children }: { children: React.ReactNode }) {
  const [cil, setCil] = useState<HTMLElement | null>(null);
  useEffect(() => { setCil(document.body); }, []);
  return cil ? createPortal(<div data-plocha-chrom="">{children}</div>, cil) : null;
}

/** Potvrzení nevratné akce (zamítnout návrh, zrušit objednávku) — místo confirm() (DP §3.10). */
function Potvrzeni({ titulek, text, akce, onPotvrdit, onZavrit }: {
  titulek: string; text: string; akce: string; onPotvrdit: () => Promise<void>; onZavrit: () => void;
}) {
  const t = useT('widgety');
  const [pracuji, setPracuji] = useState(false);
  const [chyba, setChyba] = useState('');
  return (
    <NadPlochou>
      <Modal open onClose={onZavrit} size="sm" title={titulek}
        footer={<>
          <Button variant="secondary" onClick={onZavrit}>{t('Zrušit', undefined, 'dialog')}</Button>
          <Button variant="danger-solid" loading={pracuji} onClick={async () => {
            setPracuji(true); setChyba('');
            try { await onPotvrdit(); onZavrit(); }
            catch (e) { setChyba(apiMessage(e, t('Nepodařilo se to uložit.'))); setPracuji(false); }
          }}>{akce}</Button>
        </>}>
        <p className="t-meta">{text}</p>
        {chyba && <p className="note note-danger mt-3" role="alert">{chyba}</p>}
      </Modal>
    </NadPlochou>
  );
}

/** Pomíjivé potvrzení dokončené akce (DP §3.17); chyba akce `tone="bad"`. */
function useZprava() {
  const [zprava, setZprava] = useState<{ text: string; ton?: 'bad' } | null>(null);
  const toast = zprava ? (
    <NadPlochou><Toast message={zprava.text} tone={zprava.ton} onClose={() => setZprava(null)} /></NadPlochou>
  ) : null;
  return { toast, ok: (text: string) => setZprava({ text }), chyba: (text: string) => setZprava({ text, ton: 'bad' }) };
}

/**
 * Žádost na nástroj Skladu (otevřít nákupní seznam, upravit položku).
 * Nástroj na stránce Sklad událost přijme synchronně (`detail.prijato`);
 * jinde (Přehled) si žádost počká v sessionStorage a widget přejde na Sklad.
 */
function pozadejSklad(nav: Navigace, udalost: string, klic: string, data: Record<string, unknown> = {}) {
  const detail: Record<string, unknown> = { ...data, prijato: false };
  window.dispatchEvent(new CustomEvent(udalost, { detail }));
  if (detail.prijato) return;
  try { sessionStorage.setItem(klic, JSON.stringify(data)); } catch { /* soukromé okno: jen přejdeme */ }
  nav.onNavigate('inventory');
}

/** Po zápisu z widgetu: sklad a vše, co z něj počítá, ať to vidí hned (i nástroj Skladu). */
const obnovSklad = () => obnovDataWidgetu(URL_SKLAD);

// ---------------------------------------------------------------------------
// Docházející zásoby
// ---------------------------------------------------------------------------

interface Polozka {
  id: number;
  nazev: string;
  mnozstvi: number;
  jednotka: string;
  kriticke: boolean;
  dochazi: boolean;
  kategorieId: number | null;
  kategorie: string | null;
  vyroba: boolean;
}

function vyberPolozky(raw: unknown): Polozka[] {
  return (seznam(raw) as PolozkaSkladu[])
    // N7: stejně jako Sklad — archivované položky a neschválené návrhy
    // od týmu do zásob nepatří, jinak Přehled a Sklad hlásí jiná čísla.
    .filter(p => p && jeAktivni(p))
    .map(p => {
      const stav = stavZasoby(p);
      return {
        id: Number(p.id),
        nazev: String(p.name ?? ''),
        mnozstvi: Number(p.quantity) || 0,
        jednotka: String(p.unit ?? ''),
        kriticke: stav === 'critical',
        dochazi: stav !== 'ok',
        kategorieId: p.categoryId != null ? Number(p.categoryId) : null,
        kategorie: typeof p.category === 'string' && p.category ? p.category : null,
        vyroba: p.madeInHouse === true,
      };
    });
}

type NastaveniDochazi = { kategorie: number | string | null; jen_kriticke: boolean; vyroba: boolean };

const idKategorie = (v: unknown): number | null =>
  v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);

/** Kolik řádků má nákupní seznam (totéž číslo jako „Nakoupit (7)" v hlavičce Skladu). */
const vyberIdNakupu = (raw: unknown): number[] => nakupniSeznam(vyberSklad(raw)).map(r => r.id);
const vyberObjednavkyNakupu = (raw: any): ObjednavkaNakupu[] => (Array.isArray(raw?.orders) ? raw.orders : []);

/** Číslo spotřeby: do 10 s jednou desetinou (0,8 l), jinak celé (30 ks). */
const spotrebaCislo = (n: number) => n.toLocaleString(LOCALE_PRO_JAZYK[aktualniJazyk()], { maximumFractionDigits: n < 10 ? 1 : 0 });

/**
 * „dojde za ~2 dny (spotřeba 6,1 l/den)" — druhý řádek položky; bez spotřeby za okno nic (nevymýšlí se „nikdy").
 * Pod jeden den „dojde dnes".
 */
function vetaDojde(p: PredpovedPolozky | undefined, t: PrekladFn): string | null {
  if (!p || !(p.denni > 0) || p.dojdeZa == null) return null;
  const spotreba = t('spotřeba {n} {jednotka}/den', { n: spotrebaCislo(p.denni), jednotka: p.jednotka });
  return p.dojdeZa < 1 ? `${t('dojde dnes')} (${spotreba})` : `${t('dojde za ~{n, plural, one {# den} few {# dny} other {# dní}}', { n: Math.round(p.dojdeZa) })} (${spotreba})`;
}

/**
 * Chip „~2 dny" (bad pod 2 dny, wait pod 5); nad 5 dní nic — řádek by byl samý štítek. Jen od `sm`: na telefonu
 * by ocas spadl pod řádek a opakoval větu „dojde za", která tam nese tón sama (DetailDojde). Vrací undefined, ne
 * prázdný prvek: ListRow by jinak kreslil prázdný ocas a řádek by narostl (sonda k69-b3 T1, řádek do 72 px).
 */
function chipDojde(p: PredpovedPolozky | undefined, t: PrekladFn): React.ReactNode | undefined {
  const ton = p ? tonDojde(p.dojdeZa) : null;
  if (!p || !ton || p.dojdeZa == null) return undefined;
  return <Chip tone={ton} size="sm" className="tabular-nums hidden sm:inline-flex">{p.dojdeZa < 1 ? t('dnes') : t('~{n, plural, one {# den} few {# dny} other {# dní}}', { n: Math.round(p.dojdeZa) })}</Chip>;
}

/** Věta „dojde za…" v tónu stavu (pod 2 dny bad, pod 5 wait) — na telefonu jediný nositel tónu. */
function DetailDojde({ p, t }: { p: PredpovedPolozky | undefined; t: PrekladFn }) {
  const veta = vetaDojde(p, t);
  if (!veta) return null;
  const ton = p ? tonDojde(p.dojdeZa) : null;
  return <span className={ton === 'bad' ? 'text-bad-ink' : ton === 'wait' ? 'text-wait-ink' : ''}>{veta}</span>;
}

function Dochazi({ velikost, nastaveni, nahled }: WidgetProps<NastaveniDochazi>) {
  const t = useT('widgety');
  const nav = useNavigace();
  const { rozhraniStranky } = useWidget();
  const { ok, ceka } = useBrana('sklad.dochazi');
  const katId = idKategorie(nastaveni.kategorie);
  // Pohled `inventory` je u vedení Sklad (nákupní seznam, úprava položky), u zaměstnance a na tabletu
  // hlášení chybějícího. Podle toho se liší, co řádek a patička widgetu předají.
  const naVedeni = rozhraniStranky === 'vedeni';

  const sklad = useDataWidgetu<Polozka[]>(ok ? URL_SKLAD : null, vyberPolozky);
  // Kategorie jen s vybranou kategorií: kvůli podkategoriím a jménu do odkazu.
  // Stejná URL jako výběr v nastavení widgetu, takže dotaz se sdílí.
  const kategorie = useDataWidgetu<KategorieSkladu[]>(ok && katId != null ? URL_KATEGORIE : null, vyberKategorie);
  // Předpověď (kolo 8): „dojde za" podle skutečné spotřeby; bez ní (starší server, chyba) zůstane jen minimum položky.
  const predpoved = useDataWidgetu<Record<number, PredpovedPolozky>>(ok && velikost !== 'S' ? URL_PREDPOVED : null, vyberPredpoved);
  const pred = predpoved.data ?? {};
  // Řazení (M/L): podle stavu (kriticky málo první), nebo podle toho, co dojde dřív; pamatuje se v prohlížeči.
  const [razeni, setRazeni] = useUlozeno<'stav' | 'dojde'>('dochazi-razeni', 'stav', ['stav', 'dojde']);

  const vybrana = katId != null ? kategorie.data?.find(k => k.id === katId) ?? null : null;
  const ztracena = katId != null && kategorie.data != null && !vybrana;

  const polozky = useMemo(() => {
    const ids = katId != null && kategorie.data ? podstrom(kategorie.data, katId) : null;
    const dojde = (p: Polozka) => pred[p.id]?.dojdeZa ?? Infinity;
    return (sklad.data ?? [])
      .filter(p => nastaveni.vyroba || !p.vyroba)
      .filter(p => !ids || (p.kategorieId != null && ids.has(p.kategorieId)))
      .filter(p => (nastaveni.jen_kriticke ? p.kriticke : p.dochazi))
      // Nejdřív kriticky málo, pak podle abecedy — nejhorší nahoře; „dojde dřív" podle předpovědi (bez spotřeby na konec).
      .sort((a, b) => (razeni === 'dojde' && velikost !== 'S' ? dojde(a) - dojde(b) : 0) || Number(b.kriticke) - Number(a.kriticke) || a.nazev.localeCompare(b.nazev, 'cs'));
  }, [sklad.data, kategorie.data, katId, nastaveni.vyroba, nastaveni.jen_kriticke, pred, razeni, velikost]);

  const kritickych = polozky.filter(p => p.kriticke).length;
  const dochazi = polozky.length - kritickych;

  // Nic nedochází = vyřízeno: plocha widget v klidu minimalizuje (kolo 71).
  // Prázdný sklad NENÍ vyřízeno (to je nezačaté nastavení podniku) a se
  // zvolenou kategorií se čeká i na seznam kategorií (bez něj se nefiltruje).
  useVyrizeno(
    sklad.data != null && sklad.data.length > 0 && !ztracena && (katId == null || kategorie.data != null) && polozky.length === 0,
    nastaveni.jen_kriticke ? t('Nic není kriticky málo') : vybrana ? t('V kategorii {nazev} je všeho dost', { nazev: vybrana.nazev }) : t('Zásoby jsou v pořádku'),
  );

  // Odkaz vede do vybrané kategorie (Sklad ji hledá podle jména), jinak na celý sklad.
  const smiSklad = nav.smiPohled('inventory');
  // Widget ukazuje to, co dochází, takže se Sklad otevře rovnou s filtrem „Jen co dochází" (lib/skladPredani.ts).
  // Zaměstnanci (a tabletu) řádek předá i položku (`polozka:<id>`): jeho Sklad na ni posune seznam
  // a zaostří pole množství — položku nehledá znovu. Vedení ne: tam `polozka:` otevírá okno Upravit
  // položku (proklik z receptury), a to klepnutí na docházející zboží nečeká.
  const doSkladu = (kat?: string | null, polozkaId?: number) => {
    if (!nahled && smiSklad) nav.onNavigate('inventory', skladArg({ polozkaId: naVedeni ? undefined : polozkaId, kategorie: kat, jenDochazi: true }));
  };
  // „Nakoupit (7)" v patičce (jen vedení, střední a velká karta): totéž okno nákupního seznamu jako
  // v hlavičce Skladu — na telefonu je tak objednání docházejícího zboží jedno klepnutí z Přehledu.
  // Sdílí dotaz se seznamem výš (stejná URL), jen z odpovědi počítá řádky nákupu.
  const nakup = useDataWidgetu<number[]>(ok && naVedeni && velikost !== 'S' ? URL_SKLAD : null, vyberIdNakupu);
  // Počet bez toho, co už je na otevřené objednávce (stejně jako tlačítko v hlavičce Skladu). Bez načtených
  // objednávek (bez práva nakup.zobrazit, výpadek) se počítá všechno jako dřív.
  const objednavkyNakupu = useDataWidgetu<ObjednavkaNakupu[]>(ok && naVedeni && velikost !== 'S' ? '/api/orders' : null, vyberObjednavkyNakupu);
  const radkuNakupu = nakup.data?.length ?? 0;
  const kNakupu = kObjednani((nakup.data ?? []).map(id => ({ id })), objednanePolozky(objednavkyNakupu.data)).length;
  const smiNakoupit = naVedeni && smiSklad && !nahled && radkuNakupu > 0;

  const prazdno = ztracena
    ? <p className="t-meta">{t('Vybraná kategorie už ve skladu není. Vyber jinou v nastavení widgetu.')}</p>
    : sklad.data && sklad.data.length === 0
      ? <p className="t-meta">{t('Ve skladu zatím nic není.')}</p>
      : sklad.data && polozky.length === 0
        ? <p className="t-meta">{nastaveni.jen_kriticke ? t('Nic není kriticky málo.') : vybrana ? t('V kategorii {nazev} je všeho dost.', { nazev: vybrana.nazev }) : t('Zásoby jsou v pořádku.')}</p>
        : undefined;

  if (velikost === 'S') {
    return (
      <Widget
        nacteni={ceka ? CEKA : [sklad, kategorie]}
        kostra="cislo"
        otevrit={smiSklad && !nahled ? () => doSkladu(vybrana?.nazev) : undefined}
        prazdno={prazdno}
      >
        {/* Malý widget = jedno číslo (DP §3.5). Kriticky málo má přednost,
            zbytek jde do poznámky; bez kritických ukáže, kolik dochází. */}
        {kritickych > 0
          ? <Stat label={t('Kriticky málo')} value={cislo(kritickych)} note={dochazi > 0 ? t('dochází dalších {n}', { n: cislo(dochazi) }) : undefined} />
          : <Stat label={t('Dochází')} value={cislo(dochazi)} note={t('{n, plural, one {položka} few {položky} other {položek}}', { n: dochazi })} />}
      </Widget>
    );
  }

  const strop = velikost === 'M' ? 5 : 15;
  const ukazat = polozky.slice(0, strop);
  const radek = (p: Polozka, metaKategorie: boolean) => (
    <li key={p.id}>
      <ListRow
        as="div"
        lead={<span className={`w-2 h-2 rounded-full shrink-0 ${p.kriticke ? 'bg-bad' : 'bg-wait'}`} aria-hidden />}
        title={p.nazev}
        // Množství jde do meta tónovaným textem, ne jako chip do ocasu: na
        // telefonu se ocas s chipem i šipkou zalamoval každý na vlastní
        // řádek a tři položky zabraly přes 400 px.
        meta={<>
          <span className={`font-medium tabular-nums ${p.kriticke ? 'text-bad-ink' : 'text-wait-ink'}`}>{mnozstvi(p.mnozstvi)} {p.jednotka}</span>
          {metaKategorie && p.kategorie ? ` · ${p.kategorie}` : ''}
        </>}
        // „dojde za ~2 dny (spotřeba 6,1 l/den)" jako druhý řádek meta (zalamuje se — na telefonu nic neuřízne).
        detail={vetaDojde(pred[p.id], t) ? <DetailDojde p={pred[p.id]} t={t} /> : undefined}
        right={chipDojde(pred[p.id], t)}
        onClick={smiSklad && !nahled ? () => doSkladu(p.kategorie, p.id) : undefined}
      />
    </li>
  );

  // Velký widget seskupí položky podle kategorie (v pořadí, jak přišly po řazení).
  const skupiny: { nazev: string; polozky: Polozka[] }[] = [];
  if (velikost === 'L') {
    for (const p of ukazat) {
      const nazev = p.kategorie ?? t('Bez kategorie');
      const s = skupiny.find(x => x.nazev === nazev);
      if (s) s.polozky.push(p); else skupiny.push({ nazev, polozky: [p] });
    }
  }

  return (
    <Widget
      nacteni={ceka ? CEKA : [sklad, kategorie]}
      kostra="seznam"
      // v4 (V2, V16): řazení je slot `segment` (L→R × 36 pod hlavičkou), „Nakoupit" akce widgetu v patce (L→R × 44).
      // Řazení jen s předpovědí: bez ní by „Dojde dřív" nemělo podle čeho řadit.
      segment={Object.keys(pred).length > 0 ? (
        <Segmented size="sm" ariaLabel={t('Řadit')} value={razeni} onChange={setRazeni}
          options={[{ id: 'stav', label: t('Podle stavu') }, { id: 'dojde', label: t('Dojde dřív') }]} />
      ) : undefined}
      patka={smiNakoupit ? (
        // Ve widgetu nikdy limetka (DESIGN.md) — ta patří hlavní akci stránky.
        <Button variant="secondary" icon="cart" onClick={() => pozadejSklad(nav, UDALOST_NAKUP, KLIC_NAKUP, { dodavatel: null })}>
          {kNakupu > 0 ? t('Nakoupit ({n})', { n: cislo(kNakupu) }) : t('Nákupní seznam')}
        </Button>
      ) : undefined}
      doplnek={polozky.length > 0 ? <Chip tone={kritickych > 0 ? 'bad' : 'wait'} size="sm">{cislo(polozky.length)}</Chip> : undefined}
      // Popisek odkazu je jméno cíle (DP §5.1): s vybranou kategorií její
      // jméno — dvě instance pro dvě kategorie se tak na ploše rozliší.
      odkaz={{ popisek: vybrana?.nazev ?? t('Sklad'), pohled: 'inventory', arg: vybrana?.nazev }}
      prazdno={prazdno}
    >
      <Sloupec mezera={2}>
      {velikost === 'L' && razeni !== 'dojde' ? (
        <Sloupec mezera={3}>
          {skupiny.map(s => (
            <section key={s.nazev} aria-label={s.nazev} className="sloupec sloupec-1">
              <p className="t-label">{s.nazev}</p>
              <ul className="list">{s.polozky.map(p => radek(p, false))}</ul>
            </section>
          ))}
        </Sloupec>
      ) : (
        <ul className="list">{ukazat.map(p => radek(p, !vybrana))}</ul>
      )}
      {polozky.length > strop && <p className="t-meta">{aDalsich(polozky.length - strop, t)}</p>}
      </Sloupec>
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Nákupní seznam
// ---------------------------------------------------------------------------

type NastaveniNakupu = { dodavatel: string | number | null; jen_kriticke: boolean };

function NakupniSeznam({ velikost, nastaveni, nahled }: WidgetProps<NastaveniNakupu>) {
  const t = useT('widgety');
  const nav = useNavigace();
  const smi = useSmi();
  const money = useMoney();
  const def = widget('sklad.nakupni_seznam');
  const { ok, ceka } = useBrana('sklad.nakupni_seznam');
  const sklad = useDataWidgetu<PolozkaSkladu[]>(ok ? URL_SKLAD : null, vyberSklad);
  // Předpověď (kolo 8): „na 7 dní: 43 l → 5 balení" u řádku podle skutečné spotřeby.
  const predpoved = useDataWidgetu<Record<number, PredpovedPolozky>>(ok ? URL_PREDPOVED : null, vyberPredpoved);
  const pred = predpoved.data ?? {};
  const smiCeny = smi(pole(def, 'odhad_ceny') ?? 'sklad.ceny');
  const smiObjednat = smi(pole(def, 'akce:sestavit_objednavku') ?? 'nakup.vytvorit') && nav.smiPohled('inventory');
  const dodavatel = nastaveni.dodavatel == null || nastaveni.dodavatel === '' ? null : String(nastaveni.dodavatel);

  const radky = useMemo(
    () => nakupniSeznam(sklad.data ?? [], { dodavatel, jenKriticke: nastaveni.jen_kriticke }),
    [sklad.data, dodavatel, nastaveni.jen_kriticke],
  );
  const L = velikost === 'L';
  const strop = L ? 20 : 5;
  const ukazat = radky.slice(0, strop);
  const odhad = smiCeny ? radky.reduce((s, r) => s + (r.cena ?? 0), 0) : 0;

  const radek = (r: (typeof radky)[number], sDodavatelem: boolean) => {
    const pp = pred[r.id];
    const navrh = pp && pp.denni > 0 ? navrhNaDni(pp.zasoba, pp.denni, 7, pp.baleni) : null;
    const meta = [
      sDodavatelem ? r.dodavatel : null,
      r.naVyrobu.length > 0 ? t('na výrobu: {suroviny}', { suroviny: r.naVyrobu.join(', ') }) : null,
      navrh && navrh.mnozstvi > 0
        ? `${t('na 7 dní: {mnozstvi} {jednotka}', { mnozstvi: mnozstvi(navrh.mnozstvi), jednotka: pp.jednotka })}${navrh.baleni != null && navrh.baleni > 0 ? ` → ${t('{n, plural, one {# balení} few {# balení} other {# balení}}', { n: navrh.baleni })}` : ''}`
        : null,
    ].filter(Boolean).join(' · ');
    return (
      <ListRow key={r.id} title={r.nazev} meta={meta || undefined}
        value={L && smiCeny && r.cena != null ? money(r.cena) : undefined}
        right={<Chip tone={r.kriticke ? 'bad' : 'wait'} size="sm" className="tabular-nums">{mnozstvi(r.mnozstvi)} {r.jednotka}</Chip>} />
    );
  };

  return (
    <Widget
      nacteni={ceka ? CEKA : sklad}
      kostra="seznam"
      doplnek={radky.length > 0 ? <Chip tone={radky.some(r => r.kriticke) ? 'bad' : 'wait'} size="sm">{cislo(radky.length)}</Chip> : undefined}
      odkaz={{ popisek: t('Sklad'), pohled: 'inventory' }}
      prazdno={sklad.data && radky.length === 0
        ? <p className="t-meta">{dodavatel ? t('Od dodavatele {dodavatel} teď nic nechybí.', { dodavatel }) : t('Není co kupovat — všechno je nad limitem.')}</p>
        : undefined}
      // v4 (V16, P15): odhad nákupu je souhrn nad seznamem, „Objednat" akce widgetu v patce (L→R × 44).
      souhrn={L && smiCeny && odhad > 0 ? t('Odhad nákupu {castka}', { castka: money(odhad) }) : undefined}
      patka={smiObjednat ? (
        <Button variant="secondary" icon="cart"
          onClick={() => { if (!nahled) pozadejSklad(nav, UDALOST_NAKUP, KLIC_NAKUP, { dodavatel }); }}>
          {t('Objednat')}
        </Button>
      ) : undefined}
    >
      <Sloupec mezera={2}>
      {L ? (
        <Sloupec mezera={3}>
          {poDodavatelich(ukazat).map(s => (
            <section key={s.dodavatel ?? '-'} aria-label={s.dodavatel ?? t('Bez dodavatele')} className="sloupec sloupec-1">
              <p className="t-label">{s.dodavatel ?? t('Bez dodavatele')}</p>
              <ul className="list sm:[&_.list-value]:order-1">{s.radky.map(r => radek(r, false))}</ul>
            </section>
          ))}
        </Sloupec>
      ) : (
        <ul className="list">{ukazat.map(r => radek(r, !dodavatel))}</ul>
      )}
      {radky.length > strop && <p className="t-meta">{aDalsich(radky.length - strop, t)}</p>}
      </Sloupec>
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Hodnota zásob (N8)
// ---------------------------------------------------------------------------

const vyberHodnotuSkladu = (raw: unknown): HodnotaZasob => hodnotaZasob(seznam(raw) as PolozkaSkladu[]);
const vyberHodnotuFinanci = (raw: any): HodnotaZasob => ({
  hodnota: Number(raw?.summary?.stockValue) || 0,
  top: seznam(raw?.summary?.stockTop).map((x: any) => ({ nazev: String(x?.name ?? ''), hodnota: Number(x?.value) || 0 })),
  bezCeny: 0,
});

function HodnotaZasobW({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const nav = useNavigace();
  const smi = useSmi();
  const money = useMoney();
  const { ok, ceka } = useBrana('sklad.hodnota_zasob');
  // N8: jeden výpočet. Se sklad.ceny z položek skladu (stejný vzorec jako
  // /api/finance, lib/skladPrehled.ts — a dotaz se sdílí s ostatními widgety);
  // vlastní role jen s finance.zobrazit ceny ve skladu nevidí (unitCost null),
  // tak dostane číslo z Financí, které ho počítají na serveru.
  const zeSkladu = ok && smi('sklad.ceny');
  const sklad = useDataWidgetu<HodnotaZasob>(zeSkladu ? URL_SKLAD : null, vyberHodnotuSkladu);
  const finance = useDataWidgetu<HodnotaZasob>(ok && !zeSkladu ? `/api/finance?month=${pragueToday().slice(0, 7)}` : null, vyberHodnotuFinanci);
  const data = zeSkladu ? sklad.data : finance.data;
  const smiSklad = nav.smiPohled('inventory');
  const note = data && data.bezCeny > 0 ? t('{n, plural, one {# položka} few {# položky} other {# položek}} bez ceny', { n: data.bezCeny }) : t('podle nákupních cen');

  return (
    <Widget
      nacteni={ceka ? CEKA : [sklad, finance]}
      kostra={velikost === 'S' ? 'cislo' : 'seznam'}
      otevrit={velikost === 'S' && smiSklad && !nahled ? () => nav.onNavigate('inventory') : undefined}
      odkaz={velikost === 'M' ? { popisek: t('Sklad'), pohled: 'inventory' } : undefined}
      prazdno={data && data.hodnota === 0 ? <p className="t-meta">{t('Položky zatím nemají nákupní cenu.')}</p> : undefined}
    >
      {data && (
        <>
          <Stat label={t('Na regálech')} value={money(data.hodnota)} note={note} />
          {velikost === 'M' && data.top.length > 0 && (
            <ul className="list mt-2">
              {data.top.slice(0, 3).map(t => <ListRow key={t.nazev} title={t.nazev} value={money(t.hodnota)} />)}
            </ul>
          )}
        </>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Nové věci od týmu (návrhy)
// ---------------------------------------------------------------------------

const vyberNavrhy = (raw: unknown): PolozkaSkladu[] => (seznam(raw) as PolozkaSkladu[]).filter(p => p.approved === false);

// okJson vyhodí u odpovědi, která není ok — volající chybu ukáže (Toast / okno).
const schvalNavrh = (id: number) => fetch(`/api/inventory/${id}`, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approve: true }),
}).then(okJson);
const zamitniNavrh = (id: number) => fetch(`/api/inventory/${id}`, { method: 'DELETE' }).then(okJson);

function Navrhy({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const nav = useNavigace();
  const smi = useSmi();
  const { upravy } = useWidget();
  const def = widget('sklad.navrhy');
  const { ok, ceka } = useBrana('sklad.navrhy');
  const data = useDataWidgetu<PolozkaSkladu[]>(ok ? URL_SKLAD : null, vyberNavrhy);
  const smiSchvalit = smi(pole(def, 'akce:schvalit') ?? 'sklad.schvalovat');
  const smiZamitnout = smi(pole(def, 'akce:zamitnout') ?? 'sklad.schvalovat');
  const [pracuji, setPracuji] = useState<number | 'vse' | null>(null);
  const [zamitam, setZamitam] = useState<PolozkaSkladu[] | null>(null);
  // Hromadné schválení a zamítnutí (kolo 8): po inventuře přijde třicet návrhů
  // a po jednom by to byla práce navíc. Stejná lišta jako ve všech frontách.
  const vyber = useSelection<number>();
  const z = useZprava();
  useEffect(() => { if (upravy || nahled) { setZamitam(null); vyber.exit(); } }, [upravy, nahled, vyber.exit]);

  const navrhy = data.data ?? [];
  // Ve výběru se ukážou všechny návrhy — zaškrtnout jde jen to, co je vidět.
  const strop = vyber.selecting ? 50 : 5;

  const schval = async (ids: number[]) => {
    setPracuji(ids.length > 1 ? 'vse' : ids[0]);
    const vysledky = await Promise.allSettled(ids.map(schvalNavrh));
    setPracuji(null);
    obnovSklad();
    const selhalo = vysledky.filter(v => v.status === 'rejected').length;
    if (selhalo) z.chyba(selhalo === ids.length ? t('Schválení se nepodařilo.') : t('{selhalo} z {celkem} se neuložilo — zkus to znovu.', { selhalo, celkem: cislo(ids.length) }));
    else { z.ok(ids.length > 1 ? t('Schváleno: {n, plural, one {# návrh} few {# návrhy} other {# návrhů}}.', { n: ids.length }) : t('Schváleno — položka je ve skladu.')); vyber.exit(); }
  };
  const zamitni = async (polozky: PolozkaSkladu[]) => {
    const vysledky = await Promise.allSettled(polozky.map(x => zamitniNavrh(x.id)));
    obnovSklad();
    const selhalo = vysledky.filter(v => v.status === 'rejected').length;
    if (selhalo === polozky.length) throw new Error(t('Zamítnutí se nepodařilo.'));
    if (selhalo) z.chyba(t('{selhalo} z {celkem} se nezamítlo — zkus to znovu.', { selhalo, celkem: cislo(polozky.length) }));
    else z.ok(polozky.length > 1 ? t('Zamítnuto: {n, plural, one {# návrh} few {# návrhy} other {# návrhů}}.', { n: polozky.length }) : t('Návrh zamítnut.'));
    vyber.exit();
  };

  if (velikost === 'S') {
    return (
      <Widget nacteni={ceka ? CEKA : data} kostra="cislo" prazdno={data.data && navrhy.length === 0 ? null : undefined}
        otevrit={nav.smiPohled('inventory') && !nahled ? () => nav.onNavigate('inventory') : undefined}>
        <Stat label={t('Čeká na schválení')} value={cislo(navrhy.length)} note={t('{n, plural, one {návrh} few {návrhy} other {návrhů}}', { n: navrhy.length })} />
      </Widget>
    );
  }

  return (
    <>
      <Widget
        nacteni={ceka ? CEKA : data}
        kostra="seznam"
        doplnek={navrhy.length > 0 ? <Chip tone="wait" size="sm">{cislo(navrhy.length)}</Chip> : undefined}
        odkaz={{ popisek: t('Sklad'), pohled: 'inventory' }}
        // Nic nečeká = dobrá zpráva; v klidu se karta nekreslí (dřív taky ne).
        prazdno={data.data && navrhy.length === 0 ? null : undefined}
      >
        <ul className="list">
          {navrhy.slice(0, strop).map(p => (
            <li key={p.id}>
              <ListRow as="div"
                lead={vyber.selecting ? (
                  <SelectBox checked={vyber.has(p.id)} onChange={() => vyber.toggle(p.id)} label={t('Vybrat návrh — {nazev}', { nazev: p.name })} />
                ) : p.photoUrl ? (
                  <a href={p.photoUrl} target="_blank" rel="noreferrer" className="block shrink-0" aria-label={t('Fotka: {nazev}', { nazev: p.name })}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.photoUrl} alt="" className="h-9 w-9 rounded-xl object-cover" />
                  </a>
                ) : (
                  <span className="well h-9 w-9 grid place-items-center text-black/55"><Icon name="box" size={16} /></span>
                )}
                title={p.name}
                meta={[
                  `${mnozstvi(Number(p.quantity) || 0)} ${p.unit ?? ''}`.trim(),
                  p.category || t('bez kategorie'),
                  p.submittedByName ? t('zapsal/a {jmeno}', { jmeno: p.submittedByName }) : t('zapsal někdo z týmu'),
                ].join(' · ')}
                actions={vyber.selecting ? undefined : <span className="flex items-center justify-end gap-1">
                  {/* v3: v řádku fronty šedá pilulka, ne inkoust — pět inkoustových „Schválit“ pod sebou tahalo oko víc než hlavní akce (DESIGN „max jedno inkoustové v zorném poli“). Obal drží akce u pravého okraje, .list-actions by první natáhl přes šířku. */}
                  {smiSchvalit && (
                    <Button variant="secondary" size="sm" icon="check" loading={pracuji === p.id} disabled={pracuji != null}
                      onClick={() => { if (!nahled) void schval([p.id]); }}>{t('Schválit')}</Button>
                  )}
                  {smiZamitnout && (
                    <Button variant="danger" size="sm" disabled={pracuji != null}
                      onClick={() => { if (!nahled) setZamitam([p]); }}>{t('Zamítnout')}</Button>
                  )}
                </span>}
              />
            </li>
          ))}
        </ul>
        {navrhy.length > strop && <p className="t-meta mt-2">{aDalsich(navrhy.length - strop, t)}</p>}
        {/* „Vybrat víc" se ukáže, až je co vybírat (DP §3.19). */}
        {(smiSchvalit || smiZamitnout) && navrhy.length > 1 && !vyber.selecting && (
          <div className="mt-3 flex justify-end">
            <Button variant="secondary" size="sm" icon="check" disabled={pracuji != null}
              onClick={() => { if (!nahled) vyber.start(); }}>{t('Vybrat víc')}</Button>
          </div>
        )}
      </Widget>
      {vyber.selecting && !nahled && (
        <NadPlochou>
          <BulkBar
            count={vyber.count}
            totalLabel={t('Vybrat vše ({n})', { n: navrhy.length })}
            onSelectAll={() => vyber.selectAll(navrhy.map(p => p.id))}
            onExit={vyber.exit}
            actions={[
              ...(smiSchvalit ? [{ label: t('Schválit'), primary: true, onClick: () => { void schval(Array.from(vyber.selected)); } }] : []),
              ...(smiZamitnout ? [{ label: t('Zamítnout'), danger: true, onClick: () => setZamitam(navrhy.filter(p => vyber.has(p.id))) }] : []),
            ]}
          />
        </NadPlochou>
      )}
      {zamitam && zamitam.length > 0 && (
        <Potvrzeni titulek={zamitam.length === 1 ? t('Zamítnout „{nazev}"?', { nazev: zamitam[0].name }) : t('Zamítnout {n, plural, one {# návrh} few {# návrhy} other {# návrhů}}?', { n: zamitam.length })} akce={t('Zamítnout')}
          text={t('Návrh se smaže ze skladu. Kdo ho zapsal, ho uvidí zmizet.')}
          onZavrit={() => setZamitam(null)}
          onPotvrdit={() => zamitni(zamitam)} />
      )}
      {z.toast}
    </>
  );
}

// ---------------------------------------------------------------------------
// Hlášení ze skladu
// ---------------------------------------------------------------------------

const URL_HLASENI = '/api/inventory/reports';

/**
 * Žádost „otevři hlášení od týmu" (malý widget Hlášení ze skladu → okno Hlášení v nástroji Skladu).
 * Stejný vzor jako nákup a úprava (pozadejSklad): na Skladu ji nástroj přijme hned, z Přehledu
 * počká v sessionStorage. Dřív klepnutí na widget přímo na Skladu nedělalo nic (vedlo na tutéž
 * stránku) a hlášení byla na telefonu jen v „···".
 */
export const UDALOST_HLASENI = 'managero:sklad-hlaseni';
export const KLIC_HLASENI = 'managero-sklad-hlaseni';

function HlaseniW({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const nav = useNavigace();
  const { rozhraniStranky } = useWidget();
  const { ok, ceka } = useBrana('sklad.hlaseni');
  const data = useDataWidgetu<Hlaseni[]>(ok ? URL_HLASENI : null, vyberHlaseni);
  const [pracuji, setPracuji] = useState<number | null>(null);
  const z = useZprava();
  const nova = (data.data ?? []).filter(h => h.nove);

  const vyrizeno = async (h: Hlaseni) => {
    setPracuji(h.id);
    try {
      await fetch(URL_HLASENI, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: h.id, status: 'done' }),
      }).then(okJson);
      data.set(prev => (prev ?? []).map(x => (x.id === h.id ? { ...x, nove: false } : x)));
      obnovDataWidgetu(URL_HLASENI);
      z.ok(t('Hlášení vyřízeno.'));
    } catch (e) {
      z.chyba(apiMessage(e, t('Nepodařilo se to uložit.')));
    }
    setPracuji(null);
  };

  if (velikost === 'S') {
    return (
      <Widget nacteni={ceka ? CEKA : data} kostra="cislo"
        otevrit={nav.smiPohled('inventory') && !nahled
          ? () => (rozhraniStranky === 'vedeni' ? pozadejSklad(nav, UDALOST_HLASENI, KLIC_HLASENI) : nav.onNavigate('inventory'))
          : undefined}>
        <Stat label={t('Nevyřízeno')} value={cislo(nova.length)} note={nova.length === 0 ? t('vše vyřízeno') : t('{n, plural, one {hlášení} few {hlášení} other {hlášení}} od týmu', { n: nova.length })} />
      </Widget>
    );
  }

  const strop = 5;
  return (
    <>
      <Widget
        nacteni={ceka ? CEKA : data}
        kostra="seznam"
        doplnek={nova.length > 0 ? <Chip tone="wait" size="sm">{cislo(nova.length)}</Chip> : undefined}
        odkaz={{ popisek: t('Sklad'), pohled: 'inventory' }}
        prazdno={data.data && nova.length === 0 ? <p className="t-meta">{t('Žádné nové hlášení — tým nic nehlásí.')}</p> : undefined}
      >
        <ul className="list">
          {nova.slice(0, strop).map(h => (
            <li key={h.id}>
              <ListRow as="div"
                lead={<Avatar emoji={h.avatar} name={h.autor} size="sm" />}
                title={h.polozky.length > 0 ? h.polozky.join(', ') : t('Bez položek')}
                meta={[h.autor, pred(h.kdy, t), h.poznamka ? `„${h.poznamka}"` : null].filter(Boolean).join(' · ')}
                actions={
                  <Button variant="primary" size="sm" loading={pracuji === h.id} disabled={pracuji != null}
                    onClick={() => { if (!nahled) void vyrizeno(h); }}>{t('Vyřízeno')}</Button>
                }
              />
            </li>
          ))}
        </ul>
        {nova.length > strop && <p className="t-meta mt-2">{aDalsich(nova.length - strop, t)}</p>}
      </Widget>
      {z.toast}
    </>
  );
}

// ---------------------------------------------------------------------------
// Objednávky u dodavatelů
// ---------------------------------------------------------------------------

const URL_OBJEDNAVKY = '/api/orders';

/** Řádek příjmu po položkách, jak jde na server (PATCH /api/orders `received`). */
interface PrijatyRadek { i: number; itemId: number | null; qty: number; unitCost?: number }
/** Doklad k příjmu pro účetní: číslo dodacího listu / faktury a fotky (adresy /api/upload/<id>). */
interface DokladPrijmu { docNumber: string; docPhotos: string[] }

/**
 * Okno příjmu objednávky: co v ní je, volitelná celková cena a Přijmout /
 * Zrušit. Dřív to uměl panel Objednávky na Skladu (tlačítko „Přišlo" a pole
 * ceny); cena jde do orders.total_cost a z ní počítá výdaje /api/finance
 * („Objednávka — dodavatel"). Bez ní by Finance příjem zboží neviděly.
 * Pole ceny jen pro `sklad.ceny_upravit` — server cenu bez něj odmítne 403.
 *
 * Kolo 7: příjem u dodávky dělá obsluha palcem na telefonu. Výchozí „Přišlo vše"
 * zůstává na dvě klepnutí; „Upravit množství" odkryje u každého řádku pole Přišlo
 * (předvyplněné objednaným, jednotka v poli) a se `sklad.ceny_upravit` cenu za
 * balení předvyplněnou poslední zaplacenou cenou. Rozdíl proti objednanému je vidět
 * hned u řádku, součet řádků předvyplní celkovou cenu (dá se přepsat).
 */
function OknoPrijmu({ o, radky: radkyZApi, ceny, smiCenu, onPrijmout, onZrusit, onZavrit }: {
  o: Objednavka;
  /** Řádky objednávky s itemId (radkyKPrijmu); bez nich se vezmou položky z `o` bez odkazu na sklad. */
  radky: RadekObjednavky[] | undefined;
  /** Předvyplnění ceny za balení podle položky skladu (poslední příjem, jinak cena ve skladu). */
  ceny: Record<number, number>;
  smiCenu: boolean;
  onPrijmout: (cena: number | null, prijato: PrijatyRadek[] | null, doklad: DokladPrijmu) => Promise<void>;
  onZrusit: () => void;
  onZavrit: () => void;
}) {
  const t = useT('widgety');
  const money = useMoney();
  const symbol = useSymbol();
  const radky = useMemo<RadekObjednavky[]>(() => radkyZApi && radkyZApi.length
    ? radkyZApi
    : o.polozky.map((p, i) => ({ i, itemId: null, nazev: p.nazev, mnozstvi: p.mnozstvi, jednotka: p.jednotka, prislo: null, cena: null })), [radkyZApi, o.polozky]);
  const [rezim, setRezim] = useState<'vse' | 'upravit'>('vse');
  const [prislo, setPrislo] = useState<string[]>(() => radky.map(r => pocetDoPole(r.mnozstvi)));
  const predvyplnena = (r: RadekObjednavky) => (r.itemId != null && ceny[r.itemId] != null ? cenaDoPole(ceny[r.itemId]) : '');
  const [cenyRadku, setCenyRadku] = useState<string[]>(() => radky.map(predvyplnena));
  // Ceny se načítají až s otevřením okna: dorazí-li později, doplní se jen do polí, na která člověk ještě nesáhl.
  const dotcene = React.useRef(new Set<number>());
  useEffect(() => {
    setCenyRadku(s => s.map((v, k) => (dotcene.current.has(k) || v !== '' ? v : predvyplnena(radky[k]))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ceny, radky]);
  const [cena, setCena] = useState('');
  // Dokud člověk celkovou cenu nepřepíše, drží součet řádků.
  const [cenaRucne, setCenaRucne] = useState(false);
  const [pracuji, setPracuji] = useState(false);
  const [chyba, setChyba] = useState('');
  // Doklad pro účetní (nepovinný): číslo dodacího listu / faktury a jeho fotky.
  const [cisloDokladu, setCisloDokladu] = useState('');
  const [fotkyDokladu, setFotkyDokladu] = useState<string[]>([]);
  const upravit = rezim === 'upravit';

  const rozbor = radky.map((r, i) => {
    const p = pocetZPole(prislo[i], true);
    const strop = Math.max(1, r.mnozstvi) * MAX_NASOBEK_PRIJMU;
    const chybaQty: 'cislo' | 'moc' | null = !p.ok || p.hodnota == null ? 'cislo' : p.hodnota > strop ? 'moc' : null;
    const c = cenaZFormulare(cenyRadku[i]);
    return { r, qty: chybaQty ? null : (p.ok ? p.hodnota : null), chybaQty, strop, cena: c.ok ? c.hodnota : null, chybaCeny: !c.ok };
  });
  const souhrn = souhrnPrijmu(rozbor.map(x => ({ mnozstvi: x.r.mnozstvi, prislo: x.qty, cena: smiCenu ? x.cena : null })));
  const auto = upravit && smiCenu && !cenaRucne;
  const cenaText = auto ? (souhrn.soucet != null ? cenaDoPole(souhrn.soucet) : '') : cena;
  const zadana = cenaZFormulare(cenaText);
  const spatne = !zadana.ok;
  const castka = zadana.ok ? zadana.hodnota : null;
  const chybaRadku = upravit && rozbor.some(x => x.chybaQty || (smiCenu && x.chybaCeny));
  const potvrdit = async () => {
    if (spatne || chybaRadku) return;
    setPracuji(true); setChyba('');
    const prijato: PrijatyRadek[] | null = upravit
      ? rozbor.map(x => ({ i: x.r.i, itemId: x.r.itemId, qty: x.qty ?? 0, ...(smiCenu && x.cena != null ? { unitCost: x.cena } : {}) }))
      : null;
    try { await onPrijmout(castka, prijato, { docNumber: cisloDokladu.trim(), docPhotos: fotkyDokladu }); onZavrit(); }
    catch (e) { setChyba(apiMessage(e, t('Příjem se nepodařil.'))); setPracuji(false); }
  };
  const naEnter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); void potvrdit(); } };
  return (
    <NadPlochou>
      <Modal open onClose={onZavrit} size="md"
        title={o.dodavatel ? t('Přišlo od {dodavatel}?', { dodavatel: o.dodavatel }) : t('Přišla objednávka?')}
        subtitle={`${t('Objednáno {kdy}', { kdy: pred(o.vytvoreno, t) })}${o.autor ? ` · ${o.autor}` : ''}`}
        footer={<>
          <Button variant="secondary" disabled={pracuji} onClick={onZavrit}>{t('Zavřít')}</Button>
          <Button variant="primary" loading={pracuji} disabled={spatne || chybaRadku} onClick={potvrdit}>{t('Přijmout a naskladnit')}</Button>
        </>}>
        <div className="space-y-4">
          <Segmented size="sm" ariaLabel={t('Co přišlo')} value={rezim} onChange={setRezim}
            options={[{ id: 'vse', label: t('Přišlo vše') }, { id: 'upravit', label: t('Upravit množství') }]} />
          {!upravit ? (
            <ul className="list" aria-label={t('Položky objednávky')}>
              {radky.map(r => (
                <ListRow key={r.i} title={r.nazev} value={`${mnozstvi(r.mnozstvi)} ${r.jednotka}`.trim()} />
              ))}
            </ul>
          ) : (
            // Řádek se na telefonu láme: název a objednané nahoře, pole pod ním vedle sebe
            // (DESIGN: pevné sloupce se na 390 px nevejdou — pod `sm` je z tabulky věta pod názvem).
            <ul className="list" aria-label={t('Položky objednávky')}>
              {rozbor.map((x, k) => {
                const rozdil = x.qty == null ? 0 : rozdilPrijmu({ mnozstvi: x.r.mnozstvi, prislo: x.qty });
                const j = x.r.jednotka;
                const idQ = `sklad-prijem-${o.id}-${x.r.i}-q`, idC = `sklad-prijem-${o.id}-${x.r.i}-c`;
                return (
                  <li key={x.r.i} className="py-3 flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3" data-radek-prijmu="">
                    <div className="min-w-0 flex-1 sm:pt-6">
                      <p className="font-medium text-[15px] leading-snug text-[#16181A] break-words">{x.r.nazev}</p>
                      <p className="t-meta mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="tabular-nums whitespace-nowrap">{t('objednáno {n} {jednotka}', { n: mnozstvi(x.r.mnozstvi), jednotka: j })}</span>
                        {rozdil < 0 && <Chip tone="wait" size="sm">{t('chybí {n} {jednotka}', { n: mnozstvi(-rozdil), jednotka: j })}</Chip>}
                        {rozdil > 0 && <Chip tone="info" size="sm">{t('navíc {n} {jednotka}', { n: mnozstvi(rozdil), jednotka: j })}</Chip>}
                      </p>
                    </div>
                    <div className={`grid gap-2 ${smiCenu ? 'grid-cols-2' : 'grid-cols-1'} sm:flex sm:shrink-0`}>
                      <Field id={idQ} label={t('Přišlo')} className="sm:w-32"
                        error={x.chybaQty === 'cislo' ? t('Zadej číslo, i 0.') : x.chybaQty === 'moc' ? t('Nejvýš {n}', { n: mnozstvi(x.strop) }) : undefined}>
                        <PoleMnozstvi id={idQ} value={prislo[k]} jednotka={j} desetinne invalid={!!x.chybaQty} nazev={x.r.nazev}
                          onChange={v => setPrislo(s => s.map((z, n) => (n === k ? v : z)))} onKeyDown={naEnter} />
                      </Field>
                      {smiCenu && (
                        <Field id={idC} label={j ? t('Cena za {jednotka}', { jednotka: j }) : t('Cena za balení')} className="sm:w-36"
                          error={x.chybaCeny ? t('Zadej částku, například 1 250.') : undefined}>
                          <PoleMnozstvi id={idC} value={cenyRadku[k]} jednotka={symbol} desetinne invalid={x.chybaCeny}
                            placeholder={t('cena')} onChange={v => { dotcene.current.add(k); setCenyRadku(s => s.map((z, n) => (n === k ? v : z))); }} onKeyDown={naEnter} />
                        </Field>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {upravit && souhrn.castecny && (
            <p className="t-meta" role="status">
              {souhrn.nedodano > 0 && t('{n, plural, one {# položka nepřišla celá} few {# položky nepřišly celé} other {# položek nepřišlo celých}} — naskladní se jen to, co přišlo.', { n: souhrn.nedodano })}
              {souhrn.nedodano > 0 && souhrn.navic > 0 && ' '}
              {souhrn.navic > 0 && t('{n, plural, one {# položka přišla} few {# položky přišly} other {# položek přišlo}} navíc.', { n: souhrn.navic })}
            </p>
          )}
          {smiCenu && (
            <Field id={`sklad-prijem-cena-${o.id}`} label={t('Celková cena (nepovinné)')}
              hint={spatne ? undefined : auto && souhrn.soucet != null ? t('Součet řádků — můžeš ho přepsat.') : t('Z ceny počítají Finance výdaje za zboží.')}
              error={spatne ? t('Zadej částku, například 1 250.') : undefined}>
              <Input id={`sklad-prijem-cena-${o.id}`} inputMode="decimal" value={cenaText} placeholder={t('např. {castka}', { castka: money(1250) })}
                onChange={e => { setCenaRucne(true); setCena(e.target.value); }}
                onKeyDown={naEnter} />
            </Field>
          )}
          <Field id={`sklad-prijem-doklad-${o.id}`} label={t('Číslo dodacího listu / faktury')} hint={t('Nepovinné — s fotkou dokladu dostane účetní příjemku celou.')}>
            <Input id={`sklad-prijem-doklad-${o.id}`} value={cisloDokladu} maxLength={60} autoComplete="off" placeholder={t('např. FA 2026/123')}
              onChange={e => setCisloDokladu(e.target.value)} onKeyDown={naEnter} />
          </Field>
          <FotkyDokladu fotky={fotkyDokladu} onChange={setFotkyDokladu} />
          <p className="t-meta">{!upravit ? t('Přijetí přičte objednané množství ke skladu.') : smiCenu ? t('Ke skladu se přičte, co přišlo; cena za balení se zapíše k položce.') : t('Ke skladu se přičte, co přišlo.')}</p>
          {chyba && <p className="note note-danger" role="alert">{chyba}</p>}
          {/* Zrušení je destruktivní a vzácné — stranou pod obsahem, ne vedle
              hlavní akce v patičce (na telefonu by se tři tlačítka nevešla). */}
          <Button variant="danger" size="sm" icon="close" disabled={pracuji} onClick={onZrusit}>{t('Zrušit objednávku…')}</Button>
        </div>
      </Modal>
    </NadPlochou>
  );
}

function Objednavky({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const nav = useNavigace();
  const smi = useSmi();
  const money = useMoney();
  const { upravy } = useWidget();
  const def = widget('sklad.objednavky');
  const { ok, ceka } = useBrana('sklad.objednavky');
  const data = useDataWidgetu<Objednavka[]>(ok ? URL_OBJEDNAVKY : null, cekajiciObjednavky);
  // Stejná URL = tatáž odpověď z mezipaměti, jen jiný výběr (žádný druhý dotaz).
  const historie = useDataWidgetu<Objednavka[]>(ok && velikost === 'L' ? URL_OBJEDNAVKY : null, historieObjednavek);
  // Řádky s itemId a tím, co přišlo (okno příjmu, „nedodáno" v historii) a poslední ceny za balení.
  const radkyObj = useDataWidgetu<Record<number, RadekObjednavky[]>>(ok ? URL_OBJEDNAVKY : null, radkyKPrijmu);
  const smiCenu = smi(pole(def, 'totalcost') ?? 'sklad.ceny');
  const smiZapsatCenu = smi(pole(def, 'pole:cena_prijmu') ?? 'sklad.ceny_upravit');
  const smiMazat = smi(pole(def, 'akce:smazat_historii') ?? 'nakup.prijmout');
  const smiPrijmout = smi(pole(def, 'akce:prijmout_zrusit') ?? 'nakup.prijmout');
  const [prijimam, setPrijimam] = useState<Objednavka | null>(null);
  const [rusim, setRusim] = useState<Objednavka | null>(null);
  const [mazu, setMazu] = useState<Objednavka | null>(null);
  const [ukazHistorii, setUkazHistorii] = useState(false);
  // Ceny skladu jen tomu, kdo je smí zapisovat, a až když se okno příjmu otevře.
  const sklad = useDataWidgetu<PolozkaSkladu[]>(ok && smiZapsatCenu && prijimam ? URL_SKLAD : null, vyberSklad);
  const posledni = useDataWidgetu<Record<number, number>>(ok && smiZapsatCenu && prijimam ? URL_OBJEDNAVKY : null, posledniCenyBaleni);
  const cenyKPrijmu = useMemo(() => {
    const out: Record<number, number> = {};
    for (const p of sklad.data ?? []) if (p.unitCost != null && Number(p.unitCost) > 0) out[p.id] = Number(p.unitCost);
    // Poslední zaplacená cena má přednost před cenou ve skladu (ta může být i ručně odhadnutá).
    return { ...out, ...(posledni.data ?? {}) };
  }, [sklad.data, posledni.data]);
  const z = useZprava();
  useEffect(() => { if (upravy || nahled) { setPrijimam(null); setRusim(null); setMazu(null); } }, [upravy, nahled]);

  const cekajici = data.data ?? [];
  const zmen = async (o: Objednavka, action: 'received' | 'cancelled', cena: number | null = null, prijato: PrijatyRadek[] | null = null, doklad: DokladPrijmu | null = null) => {
    const res = await fetch(URL_OBJEDNAVKY, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: o.id, action,
        ...(action === 'received' && cena != null ? { totalCost: cena } : {}),
        ...(action === 'received' && prijato ? { received: prijato } : {}),
        ...(action === 'received' && doklad?.docNumber ? { docNumber: doklad.docNumber } : {}),
        ...(action === 'received' && doklad?.docPhotos.length ? { docPhotos: doklad.docPhotos } : {}),
      }),
    });
    const d = await okJson(res);
    obnovDataWidgetu(URL_OBJEDNAVKY);
    // Příjem naskladňuje — sklad a všechno, co z něj počítá, ať to vidí hned.
    // Cena příjmu mění výdaje ve Financích, cena za balení marže receptur a hodnotu zásob.
    if (action === 'received') {
      obnovSklad(); obnovDataWidgetu('/api/finance');
      if (prijato?.some(r => r.unitCost != null)) { obnovDataWidgetu(`/api/pos/margins?month=${pragueToday().slice(0, 7)}`); obnovDataWidgetu('/api/pos/usage'); }
    }
    return d as { restocked?: number; castecny?: boolean; neuplne?: string[] } | null;
  };
  const nedoslo = (d: { neuplne?: string[] } | null) => (Array.isArray(d?.neuplne) ? d!.neuplne!.filter(Boolean) : []);
  const [doplnuji, setDoplnuji] = useState<number | null>(null);
  /** Přijatá objednávka, u které se část nepřičetla do skladu: zkusí to znovu (nic se nepřičte dvakrát). */
  const doplnit = async (o: Objednavka) => {
    if (doplnuji != null) return;
    setDoplnuji(o.id);
    try {
      const d = await okJson(await fetch(URL_OBJEDNAVKY, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: o.id, action: 'restock' }) }));
      obnovDataWidgetu(URL_OBJEDNAVKY); obnovSklad();
      const zbyva = nedoslo(d);
      if (zbyva.length) z.chyba(t('Do skladu se pořád nepodařilo přičíst: {polozky}. Zkus to za chvíli znovu.', { polozky: zbyva.join(', ') }));
      else z.ok(t('Doplněno do skladu.'));
    } catch (e) {
      obnovDataWidgetu(URL_OBJEDNAVKY);
      z.chyba(apiMessage(e, t('Doplnění se nepodařilo. Zkus to znovu.')));
    } finally { setDoplnuji(null); }
  };
  const prijmout = async (o: Objednavka, cena: number | null, prijato: PrijatyRadek[] | null, doklad: DokladPrijmu) => {
    const d = await zmen(o, 'received', cena, prijato, doklad);
    const n = typeof d?.restocked === 'number' ? d.restocked : o.polozky.length;
    const chybi = prijato ? prijato.filter(r => r.qty < (radkyObj.data?.[o.id]?.[r.i]?.mnozstvi ?? 0)).length : 0;
    const zbyva = nedoslo(d);
    if (zbyva.length) {
      // Objednávka je přijatá, ale sklad o části neví: říct to a nechat ji nahoře s tlačítkem Doplnit.
      z.chyba(t('Přijato, ale do skladu se nepodařilo přičíst: {polozky}. Objednávka zůstává nahoře, doplň to tlačítkem Doplnit do skladu.', { polozky: zbyva.join(', ') }));
      return;
    }
    if (d?.castecny && chybi > 0) {
      z.ok(t('Přijato částečně — naskladněno {n, plural, one {# položka} few {# položky} other {# položek}}, nedorazilo {m}.', { n, m: chybi }));
      return;
    }
    z.ok(o.dodavatel
      ? t('Přijato od {dodavatel} — naskladněno {n, plural, one {# položka} few {# položky} other {# položek}}.', { dodavatel: o.dodavatel, n })
      : t('Přijato — naskladněno {n, plural, one {# položka} few {# položky} other {# položek}}.', { n }));
  };
  const smazat = async (o: Objednavka) => {
    const res = await fetch(`${URL_OBJEDNAVKY}?id=${o.id}`, { method: 'DELETE' });
    await okJson(res);
    obnovDataWidgetu(URL_OBJEDNAVKY);
    obnovDataWidgetu('/api/finance');
    z.ok(t('Objednávka smazána z historie.'));
  };

  if (velikost === 'S') {
    return (
      <Widget nacteni={ceka ? CEKA : data} kostra="cislo"
        otevrit={nav.smiPohled('inventory') && !nahled ? () => nav.onNavigate('inventory') : undefined}>
        <Stat label={t('Čeká na příjem')} value={cislo(cekajici.length)} note={cekajici.length === 0 ? t('nic nečeká') : t('{n, plural, one {objednávka} few {objednávky} other {objednávek}}', { n: cekajici.length })} />
      </Widget>
    );
  }

  const L = velikost === 'L';
  const strop = L ? 10 : 5;
  const hist = historie.data ?? [];
  const utrata = smiCenu ? utrataZaMesic(hist) : 0;
  const stropHistorie = 10;
  return (
    <>
      <Widget
        nacteni={ceka ? CEKA : data}
        kostra="seznam"
        doplnek={cekajici.length > 0 ? <Chip tone="muted" size="sm">{cislo(cekajici.length)}</Chip> : undefined}
        odkaz={{ popisek: t('Sklad'), pohled: 'inventory' }}
        // Prázdno jen ve středním: velký má pod tím historii a útratu.
        prazdno={!L && data.data && cekajici.length === 0 ? <p className="t-meta">{t('Žádná objednávka nečeká na příjem.')}</p> : undefined}
      >
        {cekajici.length === 0 && L && <p className="t-meta">{t('Žádná objednávka nečeká na příjem.')}</p>}
        <ul className="list">
          {cekajici.slice(0, strop).map(o => {
            const obsah = L
              ? o.polozky.map(p => `${p.nazev} ${mnozstvi(p.mnozstvi)} ${p.jednotka}`.trim()).join(', ')
              : t('{n, plural, one {# položka} few {# položky} other {# položek}}', { n: o.polozky.length });
            return (
              <li key={o.id}>
                {/* Přijmout je v řádku i ve středním widgetu — výchozí Sklad vedení
                    ho má ve velikosti M a příjem je hlavní důvod, proč tu widget je
                    (dřív tlačítko „Přišlo" přímo na stránce). Zrušit je v okně
                    příjmu, ať řádek nese nejvýš jednu akci a vejde se na telefon. */}
                {o.stav === 'received' ? (
                  <ListRow as="div" data-nedoplneno=""
                    title={o.dodavatel ?? t('Bez dodavatele')}
                    meta={<span className="text-[var(--wait-ink)]">{t('Přijato, do skladu se nepřičetlo: {polozky}', { polozky: o.nedoplneno.join(', ') })}</span>}
                    actions={smiPrijmout ? (
                      <Button variant="secondary" size="sm" icon="refresh" loading={doplnuji === o.id} onClick={() => { if (!nahled) doplnit(o); }}>{t('Doplnit do skladu')}</Button>
                    ) : undefined}
                  />
                ) : (
                <ListRow as="div"
                  title={o.dodavatel ?? t('Bez dodavatele')}
                  meta={[pred(o.vytvoreno, t), obsah].filter(Boolean).join(' · ')}
                  value={smiCenu && o.cena != null ? money(o.cena) : undefined}
                  actions={smiPrijmout ? (
                    <Button variant="secondary" size="sm" icon="check" onClick={() => { if (!nahled) setPrijimam(o); }}>{t('Přijmout')}</Button>
                  ) : undefined}
                />
                )}
              </li>
            );
          })}
        </ul>
        {cekajici.length > strop && <p className="t-meta mt-2">{aDalsich(cekajici.length - strop, t)}</p>}
        {L && utrata > 0 && (
          <p className="t-meta mt-3">{t('Tento měsíc utraceno za zboží:')} <span className="font-semibold text-[#16181A] tabular-nums">{money(utrata)}</span></p>
        )}
        {L && hist.length > 0 && (
          <div className="mt-3">
            <Button variant="ghost" size="sm" iconAfter="chevron" aria-expanded={ukazHistorii}
              className={ukazHistorii ? '[&>svg]:rotate-180' : ''}
              onClick={() => setUkazHistorii(v => !v)}>
              {t('Historie ({n})', { n: cislo(hist.length) })}
            </Button>
            {ukazHistorii && (
              <>
                <ul className="list mt-1" aria-label={t('Historie objednávek')}>
                  {hist.slice(0, stropHistorie).map(o => {
                    // Co z přijaté objednávky nedorazilo (příjem po položkách) — ať se ví, co doobjednat.
                    const chybi = o.stav === 'received' ? nedodano(radkyObj.data?.[o.id]) : [];
                    return (
                    <li key={o.id}>
                      <ListRow as="div"
                        title={o.dodavatel ?? t('Bez dodavatele')}
                        meta={<>
                          <span className={o.stav === 'received' ? 'text-ok-ink' : 'text-bad-ink'}>{o.stav === 'received' ? t('Přijato', undefined, 'widgety') : t('Zrušeno')}</span>
                          {` · ${datumKratce(o.prijata ?? o.vytvoreno)}`}
                        </>}
                        detail={chybi.length > 0 ? (
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            {chybi.map((c, k) => (
                              <span key={k} className="inline-flex items-center gap-1.5 min-w-0">
                                <span className="truncate">{c.nazev}</span>
                                <Chip tone="wait" size="sm">{t('nedodáno {n} {jednotka}', { n: mnozstvi(c.chybi), jednotka: c.jednotka })}</Chip>
                              </span>
                            ))}
                          </span>
                        ) : undefined}
                        value={smiCenu && o.cena != null && o.cena > 0 ? money(o.cena) : undefined}
                        actions={smiMazat ? (
                          <Button variant="ghost" size="sm" iconOnly icon="trash" className="tap-target-sm"
                            aria-label={t('Smazat z historie: {kdo} {datum}', { kdo: o.dodavatel ?? t('objednávka bez dodavatele'), datum: datumKratce(o.prijata ?? o.vytvoreno) })}
                            onClick={() => { if (!nahled) setMazu(o); }} />
                        ) : undefined}
                      />
                    </li>
                    );
                  })}
                </ul>
                {hist.length > stropHistorie && <p className="t-meta mt-2">{aDalsich(hist.length - stropHistorie, t)}</p>}
              </>
            )}
          </div>
        )}
      </Widget>
      {prijimam && (
        <OknoPrijmu o={prijimam} smiCenu={smiZapsatCenu} radky={radkyObj.data?.[prijimam.id]} ceny={cenyKPrijmu}
          onPrijmout={(cena, prijato, doklad) => prijmout(prijimam, cena, prijato, doklad)}
          onZrusit={() => { setRusim(prijimam); setPrijimam(null); }}
          onZavrit={() => setPrijimam(null)} />
      )}
      {rusim && (
        <Potvrzeni titulek={rusim.dodavatel ? t('Zrušit objednávku u {dodavatel}?', { dodavatel: rusim.dodavatel }) : t('Zrušit objednávku?')} akce={t('Zrušit objednávku')}
          text={t('Nic se nenaskladní. Dodavateli dej vědět sám — aplikace mu nic neposílá.')}
          onZavrit={() => setRusim(null)}
          onPotvrdit={async () => { await zmen(rusim, 'cancelled'); z.ok(t('Objednávka zrušena.')); }} />
      )}
      {mazu && (
        <Potvrzeni titulek={t('Smazat objednávku z historie?')} akce={t('Smazat')}
          text={mazu.stav === 'received' && mazu.cena ? t('Zmizí i z výdajů ve Financích. Naskladněné zboží ve skladu zůstane.') : t('Záznam zmizí z historie. Sklad se nemění.')}
          onZavrit={() => setMazu(null)}
          onPotvrdit={() => smazat(mazu)} />
      )}
      {z.toast}
    </>
  );
}

// ---------------------------------------------------------------------------
// Suroviny bez ceny nebo balení (N4)
// ---------------------------------------------------------------------------

const vyberUsage = (raw: any): Record<string, unknown[]> => (raw?.usage && typeof raw.usage === 'object' ? raw.usage : {});

function ChybiUdaje({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const nav = useNavigace();
  const smi = useSmi();
  const def = widget('sklad.chybi_udaje');
  // N4: brána chce receptury.zobrazit I sklad.ceny (useBrana čte `vse` jako
  // „všechny"). Bez cen je unitCost maskovaný null a widget by hlásil
  // chybějící cenu u každé suroviny z receptur.
  const { ok, ceka } = useBrana('sklad.chybi_udaje');
  const sklad = useDataWidgetu<PolozkaSkladu[]>(ok ? URL_SKLAD : null, vyberSklad);
  const CHYBI_TEXT: Record<string, string> = { 'cena i balení': t('cena i balení'), 'cena': t('cena'), 'velikost balení': t('velikost balení') }; // i18n-ok: klíče jsou české popisky z lib/skladPrehled
  const usage = useDataWidgetu<Record<string, unknown[]>>(ok ? '/api/pos/usage' : null, vyberUsage);
  const radky = useMemo(() => chybiUdaje(sklad.data ?? [], usage.data), [sklad.data, usage.data]);
  const smiDoplnit = smi(pole(def, 'akce:doplnit') ?? ['sklad.upravit', 'sklad.ceny_upravit']) && nav.smiPohled('inventory');
  const hotovo = sklad.data != null && usage.data != null;

  if (velikost === 'S') {
    return (
      // Malá karta má na název ~107 px: katalogové „Suroviny bez ceny nebo balení" končilo jako
      // „Suroviny bez ceny nebo…". Krátký titulek se vejde na dva řádky celý; plný název zůstává
      // v galerii a ve střední velikosti.
      <Widget titulek={t('Bez ceny či balení')} nacteni={ceka ? CEKA : [sklad, usage]} kostra="cislo" prazdno={hotovo && radky.length === 0 ? null : undefined}
        otevrit={nav.smiPohled('inventory') && !nahled ? () => nav.onNavigate('inventory') : undefined}>
        <Stat label={t('K doplnění')} value={cislo(radky.length)} note={t('{n, plural, one {surovina} few {suroviny} other {surovin}}', { n: radky.length })} />
      </Widget>
    );
  }

  const strop = 6;
  return (
    <Widget
      nacteni={ceka ? CEKA : [sklad, usage]}
      kostra="seznam"
      doplnek={radky.length > 0 ? <Chip tone="wait" size="sm">{cislo(radky.length)}</Chip> : undefined}
      odkaz={{ popisek: t('Sklad'), pohled: 'inventory' }}
      // Všechno doplněné = dobrá zpráva, karta se v klidu nekreslí (jako dřív blok).
      prazdno={hotovo && radky.length === 0 ? null : undefined}
    >
      <ul className="list">
        {radky.slice(0, strop).map(r => (
          <li key={r.id}>
            <ListRow as="div" title={r.nazev}
              meta={<>
                <span className="font-medium text-wait-ink">{t('chybí {co}', { co: CHYBI_TEXT[r.chybi] })}</span>
                {` · ${t('kasa ho používá v {n, plural, one {# produktu} few {# produktech} other {# produktech}}', { n: r.produktu })}`}
              </>}
              onClick={smiDoplnit && !nahled ? () => pozadejSklad(nav, UDALOST_UPRAVIT, KLIC_UPRAVIT, { id: r.id }) : undefined} />
          </li>
        ))}
      </ul>
      {radky.length > strop && <p className="t-meta mt-2">{aDalsich(radky.length - strop, t)}</p>}
      <p className="t-meta mt-2">{t('Dokud chybí, nespočítá se marže produktů, které je používají, a odpis nebere z načatého balení.')}</p>
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Poslední pohyby skladu
// ---------------------------------------------------------------------------

type NastaveniPohybu = { druh: DruhPohybu };

function PosledniPohyby({ velikost, nastaveni }: WidgetProps<NastaveniPohybu>) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana('sklad.posledni_pohyby');
  const data = useDataWidgetu<Pohyb[]>(ok ? '/api/inventory/log' : null, raw => vyberPohyby(raw));
  const druh: DruhPohybu = nastaveni.druh === 'rucni' || nastaveni.druh === 'prodej_z_kasy' ? nastaveni.druh : 'vse';
  const pohyby = useMemo(() => (data.data ?? []).filter(p => druh === 'vse' || (druh === 'prodej_z_kasy' ? p.zKasy : !p.zKasy)), [data.data, druh]);
  const strop = velikost === 'L' ? 20 : 5;
  const zmena = (p: Pohyb) => {
    // Pohyb jen v načatém balení (odpis 0,04 l z lahve): počet kusů se nezmění.
    const n = p.zmena !== 0 ? p.zmena : p.zmenaNacate ?? 0;
    return `${n > 0 ? '+' : n < 0 ? '−' : ''}${mnozstvi(Math.abs(n))}${p.zmena === 0 && p.zmenaNacate != null ? ` ${t('z načatého')}` : ` ${p.jednotka}`}`;
  };

  return (
    <Widget
      nacteni={ceka ? CEKA : data}
      kostra="seznam"
      prazdno={data.data && pohyby.length === 0 ? <p className="t-meta">{t('Zatím žádné pohyby.')}</p> : undefined}
    >
      <ul className="list">
        {pohyby.slice(0, strop).map(p => (
          <ListRow key={p.id} title={p.polozka}
            meta={[p.kdo ?? (p.zKasy ? t('kasa') : null), pred(p.kdy, t), p.poznamka].filter(Boolean).join(' · ')}
            value={<span className={p.zmena > 0 ? 'text-ok-ink' : undefined}>{zmena(p)}</span>} />
        ))}
      </ul>
      {pohyby.length > strop && <p className="t-meta mt-2">{aDalsich(pohyby.length - strop, t)}</p>}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Inventura
// ---------------------------------------------------------------------------

const URL_INVENTURA = '/api/stocktake';

function Inventura({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const smi = useSmi();
  const { upravy } = useWidget();
  const def = widget('sklad.inventura');
  const { ok, ceka } = useBrana('sklad.inventura');
  const data = useDataWidgetu(ok ? URL_INVENTURA : null, stavInventury);
  const [okno, setOkno] = useState(false);
  useEffect(() => { if (upravy || nahled) setOkno(false); }, [upravy, nahled]);
  const smiZahajit = smi(pole(def, 'akce:zahajit_zrusit') ?? 'inventura.spravovat');
  const smiDokoncit = smi(pole(def, 'akce:dokoncit') ?? 'inventura.dokoncit');
  const s = data.data;
  const otevri = () => { if (!nahled) setOkno(true); };
  const zavri = () => { setOkno(false); data.reload(); };

  // v4 (V16): akce widgetu v patce (L→R × 44), ne obsahová pilulka pod větou.
  const akce = s && (s.bezi
    ? <Button variant="secondary" icon="clipboard" onClick={otevri}>{t('Pokračovat v počítání')}</Button>
    : smiZahajit ? <Button variant="secondary" icon="clipboard" onClick={otevri}>{t('Zahájit inventuru')}</Button> : null);

  return (
    <>
      <Widget
        nacteni={ceka ? CEKA : data}
        kostra={velikost === 'S' ? 'cislo' : 'text'}
        // Malý widget je celý proklik (bez dalšího tlačítka v těle).
        otevrit={velikost === 'S' && s && (s.bezi || smiZahajit) && !nahled ? otevri : undefined}
        patka={velikost !== 'S' && akce ? akce : undefined}
      >
        {s && (velikost === 'S' ? (
          s.bezi
            ? <Stat label={t('Inventura běží')} value={`${cislo(s.spocitano)}/${cislo(s.celkem)}`} note={t('spočítáno')} />
            : <Stat label={t('Poslední inventura')} value={s.posledni ? datumKratce(s.posledni) : t('Zatím žádná')} />
        ) : (
          <Sloupec mezera={2}>
            {s.bezi ? (
              <>
                <p className="text-[15px] text-[#16181A]">
                  {t('Běží inventura · spočítáno')} <span className="font-semibold tabular-nums">{t('{spocitano} z {celkem}', { spocitano: cislo(s.spocitano), celkem: cislo(s.celkem) })}</span>
                </p>
                <div className="h-2 rounded-full bg-black/[0.06] overflow-hidden" role="progressbar" aria-label={t('Spočítáno')}
                  aria-valuemin={0} aria-valuemax={s.celkem} aria-valuenow={s.spocitano}>
                  <div className="h-full rounded-full bg-[#16181A]" style={{ width: `${s.celkem ? Math.round((s.spocitano / s.celkem) * 100) : 0}%` }} />
                </div>
                <p className="t-meta">{t('Zahájena {kdy}.', { kdy: pred(s.zahajena, t) })}{smiDokoncit ? ` ${t('Po spočítání zapiš rozdíly do skladu.')}` : ` ${t('Rozdíly do skladu zapíše vedení.')}`}</p>
              </>
            ) : (
              <p className="t-meta">{s.posledni ? t('Poslední inventura byla {datum}.', { datum: datumKratce(s.posledni) }) : t('Inventura ještě nebyla.')}{smiZahajit ? '' : ` ${t('Zahajuje ji vedení.')}`}</p>
            )}
          </Sloupec>
        ))}
      </Widget>
      {okno && (
        <NadPlochou>
          <StocktakeModal smiZahajit={smiZahajit} smiDokoncit={smiDokoncit} smiZtraty={smi('finance.ztraty')} onClose={zavri} onApplied={() => { obnovSklad(); data.reload(); }} />
        </NadPlochou>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Zapsat novou věc
// ---------------------------------------------------------------------------

function ZapsatNovou({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const smi = useSmi();
  const { upravy } = useWidget();
  const { ok, ceka } = useBrana('sklad.zapsat_novou');
  const [okno, setOkno] = useState(false);
  const z = useZprava();
  useEffect(() => { if (upravy || nahled) setOkno(false); }, [upravy, nahled]);
  // Bez sklad.pridat jde zápis jako návrh ke schválení (server rozhoduje stejně).
  const navrh = !smi('sklad.pridat');

  return (
    <>
      {/* v4 (V16, P17): tlačítko je akce widgetu — patka L→R × 44 na konci karty (v malé kartě dole,
          nad ní volné místo), ne obsahová pilulka vlevo pod větou. */}
      <Widget nacteni={ceka ? CEKA : undefined} kostra="text"
        patka={(
          <Button variant="secondary" icon="plus"
            aria-label={velikost === 'S' ? t('Zapsat novou věc') : undefined}
            onClick={() => { if (!nahled) setOkno(true); }}>
            {/* Malá karta už název nese v titulku — tlačítko řekne jen sloveso (celé jméno čte odečítač). */}
            {velikost === 'S' ? t('Zapsat') : t('Zapsat novou věc')}
          </Button>
        )}>
        {velikost === 'S' ? <div aria-hidden className="flex-1" /> : (
          <p className="t-meta">{t('Přišlo zboží? Vyfoť ho a napiš kolik.')}{navrh ? ` ${t('Vedení zápis jen potvrdí.')}` : ''}</p>
        )}
      </Widget>
      {okno && (
        <NadPlochou>
          <Modal open onClose={() => setOkno(false)} size="md" title={t('Nová věc do skladu')}
            subtitle={navrh ? t('Počítá se hned, vedení ji jen potvrdí.') : t('Položka se hned objeví ve skladu.')}>
            <NewStockEntry
              onSaved={() => { setOkno(false); obnovSklad(); z.ok(navrh ? t('Zapsáno do skladu — vedení to potvrdí.') : t('Zapsáno do skladu.')); }}
              onCancel={() => setOkno(false)} />
          </Modal>
        </NadPlochou>
      )}
      {z.toast}
    </>
  );
}

// ---------------------------------------------------------------------------
// Nahlásit chybějící
// ---------------------------------------------------------------------------

function OknoNahlasit({ onClose, onOdeslano }: { onClose: () => void; onOdeslano: (n: number) => void }) {
  const t = useT('widgety');
  const sklad = useDataWidgetu<PolozkaSkladu[]>(URL_SKLAD, vyberSklad);
  const [hledat, setHledat] = useState('');
  const [vybrane, setVybrane] = useState<number[]>([]);
  const [poznamka, setPoznamka] = useState('');
  const [pracuji, setPracuji] = useState(false);
  const [chyba, setChyba] = useState('');

  // Docházející nahoře (ty se hlásí nejčastěji), pak podle abecedy.
  const polozky = useMemo(() => {
    const q = hledat.trim().toLocaleLowerCase('cs');
    return (sklad.data ?? [])
      .filter(jeAktivni)
      .filter(p => !q || p.name.toLocaleLowerCase('cs').includes(q))
      .sort((a, b) => Number(stavZasoby(a) === 'ok') - Number(stavZasoby(b) === 'ok') || a.name.localeCompare(b.name, 'cs'));
  }, [sklad.data, hledat]);

  const prepni = (id: number) => setVybrane(v => (v.includes(id) ? v.filter(x => x !== id) : [...v, id]));
  const odeslat = async () => {
    setPracuji(true); setChyba('');
    try {
      await fetch('/api/inventory/reports', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: JSON.stringify(vybrane.map(id => ({ id, name: sklad.data?.find(p => p.id === id)?.name ?? `#${id}` }))),
          note: poznamka,
        }),
      }).then(okJson);
      onOdeslano(vybrane.length);
    } catch (e) {
      setChyba(apiMessage(e, t('Hlášení se nepodařilo odeslat.')));
      setPracuji(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="md" title={t('Nahlásit chybějící')} subtitle={t('Vedení dostane upozornění se seznamem.')}
      footer={<>
        <Button variant="secondary" onClick={onClose}>{t('Zrušit', undefined, 'dialog')}</Button>
        <Button variant="primary" loading={pracuji} disabled={vybrane.length === 0} onClick={odeslat}>
          {vybrane.length > 0 ? t('Odeslat ({n, plural, one {# položka} few {# položky} other {# položek}})', { n: vybrane.length }) : t('Odeslat hlášení')}
        </Button>
      </>}>
      <div className="space-y-4">
        <SearchField value={hledat} onChange={setHledat} placeholder={t('Hledat položku…')} ariaLabel={t('Hledat položku k nahlášení')} />
        {sklad.error ? (
          <p className="note note-danger" role="alert">{t('Sklad se nenačetl. Zavři okno a zkus to znovu.')}</p>
        ) : sklad.data == null ? (
          <p className="t-meta">{t('Načítám sklad…')}</p>
        ) : polozky.length === 0 ? (
          <p className="t-meta">{t('Nic neodpovídá hledání.')}</p>
        ) : (
          <ul className="list max-h-72 overflow-y-auto scrollbar-thin" aria-label={t('Položky')}>
            {polozky.slice(0, 60).map(p => {
              const stav = stavZasoby(p);
              return (
                <ListRow key={p.id}
                  lead={<SelectBox checked={vybrane.includes(p.id)} onChange={() => prepni(p.id)} label={t('Nahlásit {nazev}', { nazev: p.name })} />}
                  title={p.name} meta={p.category || undefined}
                  right={stav !== 'ok'
                    ? <Chip tone={stav === 'critical' ? 'bad' : 'wait'} size="sm" className="tabular-nums">{mnozstvi(Number(p.quantity) || 0)} {p.unit ?? ''}</Chip>
                    : undefined} />
              );
            })}
          </ul>
        )}
        <Field id="sklad-nahlasit-poznamka" label={t('Poznámka (volitelné)')}>
          <Textarea id="sklad-nahlasit-poznamka" rows={2} value={poznamka} onChange={e => setPoznamka(e.target.value)} />
        </Field>
        {chyba && <p className="note note-danger" role="alert">{chyba}</p>}
      </div>
    </Modal>
  );
}

function Nahlasit({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const { upravy } = useWidget();
  const { ok, ceka } = useBrana('sklad.nahlasit');
  // M ukáže, co dochází (sdílený dotaz se skladem), S je jen tlačítko.
  const sklad = useDataWidgetu<PolozkaSkladu[]>(ok && velikost === 'M' ? URL_SKLAD : null, vyberSklad);
  const [okno, setOkno] = useState(false);
  const z = useZprava();
  useEffect(() => { if (upravy || nahled) setOkno(false); }, [upravy, nahled]);
  const nizke = (sklad.data ?? []).filter(p => jeAktivni(p) && stavZasoby(p) !== 'ok');

  return (
    <>
      {/* v4 (V16, P17): tlačítko je akce widgetu — patka L→R × 44 na konci karty (v malé kartě dole). */}
      <Widget nacteni={ceka ? CEKA : sklad} kostra="text"
        patka={(
          <Button variant="secondary" icon="send"
            aria-label={velikost === 'S' ? t('Nahlásit chybějící') : undefined}
            onClick={() => { if (!nahled) setOkno(true); }}>
            {velikost === 'S' ? t('Nahlásit') : t('Nahlásit chybějící')}
          </Button>
        )}>
        {velikost === 'M' ? (
          <p className="t-meta">
            {nizke.length > 0
              ? t('Dochází {n, plural, one {# položka} few {# položky} other {# položek}}: {seznam}', { n: nizke.length, seznam: `${nizke.slice(0, 3).map(p => p.name).join(', ')}${nizke.length > 3 ? '…' : ''}` })
              : t('Něco došlo? Vyber, co chybí, a vedení dostane upozornění.')}
          </p>
        ) : <div aria-hidden className="flex-1" />}
      </Widget>
      {okno && (
        <NadPlochou>
          <OknoNahlasit onClose={() => setOkno(false)}
            onOdeslano={n => { setOkno(false); z.ok(t('Nahlášeno: {n, plural, one {# položka} few {# položky} other {# položek}}. Vedení dostalo upozornění.', { n })); }} />
        </NadPlochou>
      )}
      {z.toast}
    </>
  );
}

// ---------------------------------------------------------------------------
// Stav kategorie
// ---------------------------------------------------------------------------

type NastaveniKategorie = { kategorie: number | string | null };

function StavKategorie({ velikost, nastaveni, nahled }: WidgetProps<NastaveniKategorie>) {
  const t = useT('widgety');
  const nav = useNavigace();
  const { ok, ceka } = useBrana('sklad.stav_kategorie');
  const katId = idKategorie(nastaveni.kategorie);
  const sklad = useDataWidgetu<PolozkaSkladu[]>(ok && katId != null ? URL_SKLAD : null, vyberSklad);
  const kategorie = useDataWidgetu<KategorieSkladu[]>(ok && katId != null ? URL_KATEGORIE : null, vyberKategorie);
  const vybrana = katId != null ? kategorie.data?.find(k => k.id === katId) ?? null : null;
  const souhrn = useMemo(
    () => (katId != null && sklad.data && kategorie.data ? souhrnKategorie(sklad.data, kategorie.data, katId) : null),
    [sklad.data, kategorie.data, katId],
  );
  const smiSklad = nav.smiPohled('inventory');
  const doKategorie = () => { if (!nahled && smiSklad && vybrana) nav.onNavigate('inventory', vybrana.nazev); };

  const prazdno = katId == null
    ? <p className="t-meta">{t('Vyber kategorii v nastavení widgetu.')}</p>
    : kategorie.data && !vybrana
      ? <p className="t-meta">{t('Vybraná kategorie už ve skladu není. Vyber jinou v nastavení widgetu.')}</p>
      : undefined;

  if (velikost === 'S') {
    return (
      <Widget titulek={vybrana?.nazev} nacteni={ceka ? CEKA : [sklad, kategorie]} kostra="cislo"
        otevrit={vybrana && smiSklad && !nahled ? doKategorie : undefined} prazdno={prazdno}>
        {souhrn && (souhrn.kriticke > 0
          ? <Stat label={t('Kriticky málo')} value={cislo(souhrn.kriticke)} note={t('z {n, plural, one {# položky} few {# položek} other {# položek}}', { n: souhrn.polozek })} />
          : <Stat label={t('Dochází')} value={cislo(souhrn.dochazi)} note={t('z {n, plural, one {# položky} few {# položek} other {# položek}}', { n: souhrn.polozek })} />)}
      </Widget>
    );
  }

  const strop = 5;
  return (
    <Widget
      titulek={vybrana?.nazev}
      nacteni={ceka ? CEKA : [sklad, kategorie]}
      kostra="seznam"
      doplnek={souhrn && souhrn.nizke.length > 0 ? <Chip tone={souhrn.kriticke > 0 ? 'bad' : 'wait'} size="sm">{cislo(souhrn.nizke.length)}</Chip> : undefined}
      odkaz={vybrana ? { popisek: t('Otevřít'), pohled: 'inventory', arg: vybrana.nazev } : undefined}
      prazdno={prazdno ?? (souhrn && souhrn.nizke.length === 0
        ? <p className="t-meta">{souhrn.polozek === 0 ? t('V kategorii zatím nic není.') : t('Všeho je dost ({n, plural, one {# položka} few {# položky} other {# položek}}).', { n: souhrn.polozek })}</p>
        : undefined)}
    >
      {souhrn && (
        <>
          <ul className="list">
            {souhrn.nizke.slice(0, strop).map(p => (
              <ListRow key={p.id} title={p.nazev}
                right={<Chip tone={p.kriticke ? 'bad' : 'wait'} size="sm" className="tabular-nums">{mnozstvi(p.mnozstvi)} {p.jednotka}</Chip>} />
            ))}
          </ul>
          {souhrn.nizke.length > strop && <p className="t-meta mt-2">{aDalsich(souhrn.nizke.length - strop, t)}</p>}
        </>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// K výrobě
// ---------------------------------------------------------------------------

/** Strop dávek v okně — stejný jako dřív v ProductionBoard (překlep 100 místo 10 by odepsal celý sklad). */
const MAX_DAVEK = 10;

const vyberVyrobu = (raw: any): ToMake[] => seznam(raw?.toMake);

function metaVyroby(e: ToMake, t: PrekladFn): string {
  const casti = [t('{n}× dávka', { n: cislo(e.batches) }), t('zbývá {mnozstvi} {jednotka}', { mnozstvi: mnozstvi(e.item.available), jednotka: e.item.recipeUnit })];
  if (e.lines.length > 0) casti.push(e.ready ? t('suroviny jsou') : t('chybí {n, plural, one {# surovina} few {# suroviny} other {# surovin}}', { n: e.missing.length }));
  return casti.join(' · ');
}

function OknoVyrobeno({ polozka, onClose, onHotovo }: { polozka: ToMake; onClose: () => void; onHotovo: (zprava: string) => void }) {
  const t = useT('widgety');
  const [davek, setDavek] = useState(Math.max(1, Math.min(MAX_DAVEK, polozka.batches || 1)));
  const [pracuji, setPracuji] = useState(false);
  const [chyba, setChyba] = useState('');
  const { item } = polozka;
  const nestaci = polozka.lines.filter(l => l.amount * davek > l.available);

  const potvrdit = async () => {
    setPracuji(true); setChyba('');
    try {
      const d = await fetch(`/api/inventory/${item.id}/produce`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batches: davek, taskId: polozka.taskId }),
      }).then(okJson);
      const pridano = Number(d?.added);
      const odepsano = seznam(d?.consumed).length > 0;
      const hodnoty = { nazev: item.name, pridano: Number.isFinite(pridano) ? `+${mnozstvi(pridano)} ${d?.unit ?? item.unit}` : '' };
      onHotovo(Number.isFinite(pridano)
        ? (odepsano ? t('{nazev}: {pridano} naskladněno, suroviny odepsány.', hodnoty) : t('{nazev}: {pridano} naskladněno.', hodnoty))
        : (odepsano ? t('{nazev}: naskladněno, suroviny odepsány.', hodnoty) : t('{nazev}: naskladněno.', hodnoty)));
    } catch (e) {
      setChyba(apiMessage(e, t('Nepodařilo se zapsat.')));
      setPracuji(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="md" title={t('Vyrobeno: {nazev}', { nazev: item.name })} subtitle={t('Naskladní se dávka a suroviny se odepíšou.')}
      footer={<>
        <Button variant="secondary" onClick={onClose}>{t('Zrušit', undefined, 'dialog')}</Button>
        <Button variant="primary" onClick={potvrdit} loading={pracuji}>{t('Vyrobeno, naskladnit')}</Button>
      </>}>
      <div className="space-y-4">
        <Well pad="md" className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="t-label">{t('Dávek')}</p>
            <p className="t-meta mt-0.5">
              {polozka.batchYield
                ? t('{davka} {jednotka} na dávku, celkem +{celkem} {jednotka}', { davka: mnozstvi(polozka.batchYield), jednotka: item.unit, celkem: mnozstvi(polozka.batchYield * davek) })
                : `+${cislo(davek)} ${item.unit}`}
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button variant="secondary" size="sm" iconOnly icon="minus" aria-label={t('Méně dávek')}
              disabled={davek <= 1} onClick={() => setDavek(b => Math.max(1, b - 1))} />
            <span className="w-10 text-center text-[18px] font-semibold tabular-nums" aria-live="polite">{davek}</span>
            <Button variant="secondary" size="sm" iconOnly icon="plus" aria-label={t('Více dávek')}
              disabled={davek >= MAX_DAVEK} onClick={() => setDavek(b => Math.min(MAX_DAVEK, b + 1))} />
          </div>
        </Well>

        {polozka.lines.length > 0 && (
          <ul className="list">
            {polozka.lines.map(l => {
              const odepise = l.amount * davek;
              const chybi = odepise > l.available;
              return (
                <ListRow key={l.ingredientId} title={l.name}
                  meta={t('odepíše se {odepise} {jednotka} · ve skladu {sklad} {jednotka}', { odepise: mnozstvi(odepise), jednotka: l.unit, sklad: mnozstvi(l.available) })}
                  right={<Chip tone={chybi ? 'bad' : 'ok'} size="sm">{chybi ? t('nestačí') : t('je')}</Chip>} />
              );
            })}
          </ul>
        )}
        {nestaci.length > 0 && (
          <p className="note note-wait text-[13px]">{t('Některé suroviny nestačí. Jestli se vyrobilo i tak, sklad se u nich jen vynuluje — přesné množství doplň u položky.')}</p>
        )}
        {chyba && <p className="note note-danger" role="alert">{chyba}</p>}
      </div>
    </Modal>
  );
}

/** Rozbalený detail ve velkém widgetu: suroviny a postup (návod má přednost před textem). */
function DetailVyroby({ e, nahled }: { e: ToMake; nahled: boolean }) {
  const t = useT('widgety');
  const nav = useNavigace();
  const smiNavod = !!e.guideId && nav.smiPohled('guides');
  return (
    <Well className="mb-3 space-y-2">
      {e.lines.length > 0 && (
        <ul className="space-y-1">
          {e.lines.map(l => (
            <li key={l.ingredientId} className="flex items-center gap-2 text-[13px]">
              <Icon name={l.missing > 0 ? 'close' : 'check'} size={14} className={`shrink-0 ${l.missing > 0 ? 'text-bad-ink' : 'text-ok-ink'}`} />
              <span className="min-w-0 flex-1 truncate text-[#16181A]">{l.name} {mnozstvi(l.need)} {l.unit}</span>
              <span className="shrink-0 text-black/55 tabular-nums">{t('ve skladu {mnozstvi} {jednotka}', { mnozstvi: mnozstvi(l.available), jednotka: l.unit })}</span>
              <span className="sr-only">{l.missing > 0 ? t('chybí') : t('je')}</span>
            </li>
          ))}
        </ul>
      )}
      {/* Návod má přednost před textem: je schválený, má kroky a dá se
          u něj potvrdit přečtení. */}
      {smiNavod ? (
        <Button variant="secondary" size="sm" icon="book"
          onClick={() => { if (!nahled) nav.onNavigate('guides', String(e.guideId)); }}>
          {e.guideTitle ? t('Návod: {nazev}', { nazev: e.guideTitle }) : t('Otevřít návod')}
        </Button>
      ) : e.steps ? (
        <p className="text-[13px] text-black/60 whitespace-pre-wrap">{e.steps}</p>
      ) : e.lines.length === 0 ? (
        <p className="t-meta">{t('Bez receptury — vedení ji nastaví u položky ve skladu.')}</p>
      ) : null}
    </Well>
  );
}

function KVyrobe({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const { upravy } = useWidget();
  const { ok, ceka } = useBrana('vyroba.k_vyrobe');
  const data = useDataWidgetu<ToMake[]>(ok ? '/api/production' : null, vyberVyrobu);
  const [okno, setOkno] = useState<ToMake | null>(null);
  const [rozbaleno, setRozbaleno] = useState<number | null>(null);
  const z = useZprava();

  // Okno nesmí přežít vstup do úprav (karta je pak `inert`) ani náhled.
  useEffect(() => { if (upravy || nahled) setOkno(null); }, [upravy, nahled]);

  const seznamVyroby = data.data ?? [];
  const L = velikost === 'L';
  const strop = L ? 10 : 5;
  const ukazat = seznamVyroby.slice(0, strop);

  const hotovo = (text: string) => {
    setOkno(null);
    z.ok(text);
    data.reload();
    // Naskladnění změnilo sklad: Docházející zásoby a Sklad ať to vidí hned.
    obnovSklad();
  };

  return (
    <>
      <Widget
        nacteni={ceka ? CEKA : data}
        kostra="seznam"
        doplnek={seznamVyroby.length > 0 ? <Chip tone="muted" size="sm">{cislo(seznamVyroby.length)}</Chip> : undefined}
        odkaz={{ popisek: t('Úkoly'), pohled: 'tasks' }}
        // Není co vyrábět = dobrá zpráva a dřív se karta nekreslila vůbec;
        // v klidu tak zůstane, v úpravách ukáže „Teď tu nic není."
        prazdno={data.data && seznamVyroby.length === 0 ? null : undefined}
      >
        <ul className="list">
          {ukazat.map(e => {
            const otevreno = L && rozbaleno === e.taskId;
            const vyrobeno = (
              <Button variant="secondary" size="sm" onClick={() => { if (!nahled) setOkno(e); }}>{t('Vyrobeno')}</Button>
            );
            return (
              <li key={e.taskId}>
                <ListRow
                  as="div"
                  title={e.title}
                  meta={metaVyroby(e, t)}
                  right={L ? <Chip tone={e.ready ? 'ok' : 'wait'} size="sm">{e.ready ? t('lze vyrobit') : t('do nákupu')}</Chip> : undefined}
                  actions={L ? (
                    <>
                      <Button variant="ghost" size="sm" iconOnly icon="chevron"
                        aria-label={otevreno ? t('Skrýt postup: {nazev}', { nazev: e.title }) : t('Ukázat postup: {nazev}', { nazev: e.title })}
                        aria-expanded={otevreno}
                        className={otevreno ? '[&_svg]:rotate-180' : ''}
                        onClick={() => setRozbaleno(otevreno ? null : e.taskId)} />
                      {vyrobeno}
                    </>
                  ) : vyrobeno}
                />
                {otevreno && <DetailVyroby e={e} nahled={nahled} />}
              </li>
            );
          })}
        </ul>
        {seznamVyroby.length > strop && <p className="t-meta mt-2">{aDalsich(seznamVyroby.length - strop, t)}</p>}
      </Widget>
      {okno && (
        <NadPlochou>
          <OknoVyrobeno polozka={okno} onClose={() => setOkno(null)} onHotovo={hotovo} />
        </NadPlochou>
      )}
      {z.toast}
    </>
  );
}

export const KOMPONENTY: Record<string, KomponentaWidgetu> = {
  'sklad.dochazi': Dochazi,
  'sklad.nakupni_seznam': NakupniSeznam,
  'sklad.hodnota_zasob': HodnotaZasobW,
  'sklad.navrhy': Navrhy,
  'sklad.hlaseni': HlaseniW,
  'sklad.objednavky': Objednavky,
  'vyroba.k_vyrobe': KVyrobe,
  'sklad.chybi_udaje': ChybiUdaje,
  'sklad.posledni_pohyby': PosledniPohyby,
  'sklad.inventura': Inventura,
  'sklad.zapsat_novou': ZapsatNovou,
  'sklad.nahlasit': Nahlasit,
  'sklad.stav_kategorie': StavKategorie,
};

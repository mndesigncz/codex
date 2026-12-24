'use client';

// Widgety oblasti „Uzávěrky" — komponenty (kolo 68, doplněno v kole 69; spec §2.5, §2.6, §6.2).
//
// Vlastník v kole 69: balík B5a (spec §6.3) — do souboru nesahá nikdo jiný.
// Metadata (název, velikosti, oprávnění, `stav`) jsou v lib/widgety/katalog/uzaverky.ts,
// výpočty (součty, rozdíl kasy, trend, kalendář) v lib/uzaverkyPrehled.ts, kde je hlídají
// testy scripts/testy/k69-b5a.ts. Tady je jen kreslení. Klíč v KOMPONENTY = id widgetu
// a musí sedět se `stav: 'hotovo'` v katalogu — test AK-20 čte klíče z textu, proto bez spreadu.
//
// Kontrakt (spec §2.6): data jen přes useDataWidgetu (URL null, dokud neplatí brána
// a u polí useSmi), navigace přes useNavigace, v náhledu (`nahled`) žádné zápisy.
//
// Z čeho widgety vznikly (ClosingsOverview a CashClosing do kola 68):
//  - Chybějící uzávěrky — červená tónovaná karta s bílými kartami dnů uvnitř (karta v kartě)
//    a ručně psanou tmavou pilulkou „Vyplnit". Teď jeden `.list`, lidé jako text v meta
//    (PersonChipy se na telefonu lámaly a odtrhly šipku), řádek sám vede k vyplnění. Dnešní běžící směna už nesvítí (N9).
//  - Ke schválení — žlutá karta s limetkovým „Schválit" v každém řádku (druhá, třetí limetka
//    na obrazovce). Teď `primary sm` v řádku (DP §3.1) a mazání v „···" za Modal.
//  - Souhrn — čtyři dlaždice s ručními štítky, které bez finance.trzby ukazovaly „0 Kč"
//    a červený „Rozdíl kasy 0 Kč" (N3). Teď Stat/StatRow a bez tržeb se widget nekreslí.
//  - Trendy a Měsíc v číslech — schované za sbalovacím pásem „Přehledy a trendy". Měsíc
//    v číslech počítal nákupy jen z přijatých objednávek, takže se lišil od Financí; teď
//    bere /api/finance jako Finance (poznámka katalogu).
//  - Kalendář — tónované buňky (limetka, červená, žlutá přes celý měsíc) a vlastní šipky.
//    Teď neutrální buňky s tečkou stavu a MonthNav; klepnutí zúží seznam uzávěrek.
//  - Moje uzávěrky — karta na každou uzávěrku pod formulářem, ruční štítky, `confirm()`.
//    Teď řádky s rozklikem do detailu (pohyby, bankovky, odvod, důvod rozdílu, poznámka;
//    tam i smazání vlastní) a „Zobrazit všechny" místo mrtvého „…a dalších N".

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { Button, CasovyGraf, Chip, ListRow, Menu, Modal, MonthNav, ObdobiLista, Segmented, Sloupec, Stat, StatRow, posunMesic } from '../../ui';
import { Icon } from '../../Icons';
import type { KomponentaWidgetu, Navigace, WidgetProps } from '@/lib/widgety/typy';
import { Widget, useVyrizeno, useWidget, type StavNacteni } from '../Widget';
import { obnovDataWidgetu, useDataWidgetu } from '../useDataWidgetu';
import { useNavigace, useSmi } from '../NavigaceKontext';
import { useOpravneni } from '../../role/useOpravneni';
import { useCurrency, useMoney } from '../../CurrencyProvider';
import { useJazyk, useT, type PrekladFn } from '@/lib/i18n/client';
import { fmtDatum, fmtDenVTydnu } from '@/lib/i18n/format';
import type { Jazyk } from '@/lib/i18n/config';
import { zkratkyDnuJazyk } from '@/lib/weekJazyk';
import { pragueDaySafe, pragueToday } from '@/lib/pragueTime';
import { zacatekTydne } from '@/lib/week';
import { apiMessage, okJson } from '@/lib/api';
import { agreguj, hrubostProRozmezi, obdobiZPresetu, platneRozmezi, pocetDni, predchoziRozmezi, zmenaPct, type Slot } from '@/lib/obdobi';
import { useObdobi } from '@/lib/useObdobi';
import { useUlozeno } from '@/lib/useUlozeno';
import {
  KLIC_DEN, KLIC_VYPLNIT, UDALOST_DEN, UDALOST_VYPLNIT,
  bunkyMesice, chybejiciDny, denUzaverky, keSchvaleni, mesicPred, mojeUzaverky, rozdilKasy, rozdilUzaverky,
  souhrnUzaverek, souhrnUzaverekRozmezi, hodnotyUzaverekPoDnech, stavDne, trendyTrzeb, maHosty, nejviceHostu,
  type MetrikaGrafu, type ChybejiciDen, type DenKalendare, type ObdobiSouhrnu, type RadekUzaverky, type StavDne,
} from '@/lib/uzaverkyPrehled';

// ---------------------------------------------------------------------------
// Pomocníci (záměrně v souboru — oblast je samostatný líný kus s jedním vlastníkem)
// ---------------------------------------------------------------------------

/**
 * Hlavní brána widgetu (spec §1.5): s načtenými oprávněními musí platit VŠECHNY
 * klíče (tak čte `opravneni.vse` i server — `ma(pole)` by stačilo kterékoli).
 * Když /api/teams/mine selhal, rozhodl za nás server — plocha widget připojila
 * jen proto, že ho vrátil v rozložení. Dokud se neví, `ceka` drží kostru.
 */
function useBrana(klice: readonly string[]): { ok: boolean; ceka: boolean } {
  const { nacteno, chyba, ma } = useOpravneni();
  return { ok: nacteno ? klice.every(k => ma(k)) : chyba, ceka: !nacteno && !chyba };
}

/** „Ještě nevíme, jestli smí": kostra a žádný dotaz. */
const CEKA: StavNacteni = { data: null, error: null, loading: true, reload: () => {} };

/** Den z databáze: „2026-09-26" i ISO s časem; jinak pražský den z časové značky. */
const den = (v: unknown): string => (/^\d{4}-\d{2}-\d{2}/.test(String(v ?? '')) ? String(v).slice(0, 10) : pragueDaySafe(v));
const hm = (t: unknown) => String(t ?? '').slice(0, 5);
const denVetou = (d: string, jazyk: Jazyk) => fmtDatum(d, { jazyk, styl: 'denDlouze' });
const denKratce = (d: string, jazyk: Jazyk) => fmtDatum(d, { jazyk, styl: 'denKratce' });
function kdyVetou(d: string, t: PrekladFn): string {
  if (d === pragueToday()) return t('dnes');
  if (d === pragueToday(-1)) return t('včera');
  return denVetou(d, t.jazyk);
}
const cislo = (n: number) => n.toLocaleString('cs-CZ');
// Počty a tvary podstatných jmen přes plurály slovníku (dřív czCount/czForm s českými tvary).
const uzaverekPocet = (t: PrekladFn, n: number) => t('{n, plural, one {# uzávěrka} few {# uzávěrky} other {# uzávěrek}}', { n });
const uzaverekTvar = (t: PrekladFn, n: number) => t('{n, plural, one {uzávěrka} few {uzávěrky} other {uzávěrek}}', { n });
const smenaPocet = (t: PrekladFn, n: number) => t('{n, plural, one {# neuzavřená směna} few {# neuzavřené směny} other {# neuzavřených směn}}', { n });
const smenaTvar = (t: PrekladFn, n: number) => t('{n, plural, one {neuzavřená směna} few {neuzavřené směny} other {neuzavřených směn}}', { n });
const denTvar = (t: PrekladFn, n: number) => t('{n, plural, one {den} few {dny} other {dní}}', { n });

/** Ikona v jamce 36 px jako `lead` řádku (DP §3.6). */
function Jamka({ ikona }: { ikona: string }) {
  return (
    <span aria-hidden className="well grid h-9 w-9 shrink-0 place-items-center">
      <Icon name={ikona} size={16} className="text-black/55" />
    </span>
  );
}

/** Rozdíl kasy jako stav: sedí / přebytek / manko (tón nese stav, ne ozdobu). */
function RozdilChip({ rozdil, money }: { rozdil: number; money: (n: number) => string }) {
  const t = useT('widgety');
  if (rozdil === 0) return <Chip tone="ok" size="sm">{t('Sedí')}</Chip>;
  return <Chip tone={rozdil > 0 ? 'info' : 'bad'} size="sm">{rozdil > 0 ? '+' : ''}{money(rozdil)}</Chip>;
}

/** „…a dalších N" pod useknutým seznamem (DP §3.6: tichý strop seznamu je zákaz). */
function ADalsich({ n }: { n: number }) {
  const t = useT('widgety');
  // v4: mezeru nad sebou nenese (dřív mt-2) — dává ji Sloupec, ve kterém stojí pod seznamem.
  return n > 0 ? <p className="t-meta">{t('…a dalších {n}', { n: cislo(n) })}</p> : null;
}

/**
 * Předá žádost nástroji (formulář, seznam) — na stejné stránce hned událostí,
 * jinak přes sessionStorage po přechodu na pohled. Posluchač nástroje si
 * událost „vezme" (`detail.prijato`), takže se na stejné stránce nikam nenaviguje.
 */
function predejNastroji(nav: Navigace, udalost: string, klic: string, hodnota: string, pohled: string | null): void {
  const detail = { hodnota, prijato: false };
  window.dispatchEvent(new CustomEvent(udalost, { detail }));
  if (detail.prijato || !pohled || !nav.smiPohled(pohled)) return;
  try { sessionStorage.setItem(klic, hodnota); } catch { /* soukromé okno: nástroj se otevře bez předvyplnění */ }
  nav.onNavigate(pohled);
}

/** Tvar /api/closings, který widgety čtou (sdílená mezipaměť — jeden dotaz pro všechny). */
interface SeznamUzaverek {
  radky: RadekUzaverky[];
  meId: number | null;
  payDailyCash: boolean;
  raw: any;
}
function vyberSeznam(raw: any): SeznamUzaverek {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.closings)) throw new Error('Uzávěrky přišly v nečekaném tvaru.'); // i18n-ok: věta jde přes apiMessage, ten ji překládá
  return { radky: raw.closings, meId: typeof raw.meId === 'number' ? raw.meId : null, payDailyCash: raw.payDailyCash === true, raw };
}
const URL_SEZNAM = '/api/closings';

// ---------------------------------------------------------------------------
// Předávka
// ---------------------------------------------------------------------------

interface Predavka {
  todo: string | null;
  runningOut: string | null;
  message: string | null;
  den: string;
  autor: string | null;
}

function vyberPredavku(raw: any): Predavka | null {
  if (!raw || typeof raw !== 'object' || !('handover' in raw)) throw new Error('Předávka přišla v nečekaném tvaru.'); // i18n-ok: překládá apiMessage
  const h = raw.handover;
  if (!h || typeof h !== 'object') return null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const p = { todo: text(h.todo), runningOut: text(h.runningOut), message: text(h.message) };
  if (!p.todo && !p.runningOut && !p.message) return null;
  return { ...p, den: den(raw.date), autor: text(raw.authorName) };
}

/** Pořadí řádků: co udělat, co dokoupit, pak vzkaz — tak, jak je formulář uzávěrky vyplňuje. */
const RADKY_PREDAVKY: { klic: 'todo' | 'runningOut' | 'message'; ikona: string }[] = [
  { klic: 'todo', ikona: 'check' },
  { klic: 'runningOut', ikona: 'box' },
  { klic: 'message', ikona: 'chat' },
];

function PredavkaWidget({ velikost }: WidgetProps) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana(['uzaverky.predavka']);
  // „Žádná předávka" (handover: null) je platná odpověď, ne načítání: useDataWidgetu
  // čte data === null jako „ještě nedorazilo", proto obal { p }.
  const data = useDataWidgetu<{ p: Predavka | null }>(ok ? '/api/closings/handover' : null, raw => ({ p: vyberPredavku(raw) }));
  const p = data.data?.p ?? null;

  // Bez oprávnění ho plocha vůbec nepřipojí; kdyby přece, nesmí tvrdit „nic nepředala".
  if (!ok && !ceka) return <Widget prazdno={null} />;

  const od = p ? [p.autor && t('Od: {autor}', { autor: p.autor }), p.den && kdyVetou(p.den, t)].filter(Boolean).join(' · ') : '';
  return (
    <Widget nacteni={ceka ? CEKA : data} prazdno={p || ceka ? undefined : <p className="t-meta">{t('Minulá směna nic nepředala.')}</p>}>
      {p && (
        <>
          {od && <p className="t-meta cz-sentence">{od}</p>}
          <ul className="list mt-1">
            {RADKY_PREDAVKY.filter(r => p[r.klic]).map(r => (
              <ListRow key={r.klic}
                lead={<Jamka ikona={r.ikona} />}
                // Text předávky se zalamuje (ListRow jinak řádek zkracuje) — ve střední
                // velikosti nejvýš na čtyři řádky, ve velké celý.
                title={<span className={`whitespace-normal text-pretty ${velikost === 'L' ? '' : 'line-clamp-4'}`}>{p[r.klic]}</span>}
                meta={r.klic === 'todo' ? t('Co dodělat') : r.klic === 'runningOut' ? t('Co dochází') : t('Vzkaz')}
              />
            ))}
          </ul>
        </>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Moje uzávěrka
// ---------------------------------------------------------------------------

interface NeuzavrenaSmena { id: number; den: string; od: string; do: string }

function vyberNeuzavrene(raw: any): { smeny: NeuzavrenaSmena[]; zaJineho: boolean } {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.eligibleShifts)) throw new Error('Uzávěrky přišly v nečekaném tvaru.'); // i18n-ok: věta jde přes apiMessage, ten ji překládá
  return {
    smeny: raw.eligibleShifts.map((s: any, i: number) => ({ id: Number(s.id ?? i), den: den(s.date), od: hm(s.startTime), do: hm(s.endTime) })),
    // `isEmployer` = smí zavírat za jiné s volným datem; takovému API vlastní seznam nevrací.
    zaJineho: raw.isEmployer === true,
  };
}

function MojeUzaverka({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana(['uzaverky.vytvorit']);
  const smi = useSmi();
  const nav = useNavigace();
  // Kdo smí zavírat za jiné (typicky vedení), vybírá den i směnu sám a API mu
  // seznam vlastních neuzavřených směn nevrací (eligibleShifts = []). Ptát se
  // by stálo celou historii uzávěrek a „všechno máš hotové" by byla lež —
  // widget je pak jen rychlý vstup do vyplnění. Když oprávnění nevíme, řekne to odpověď.
  const zaJinehoPredem = !ceka && smi('uzaverky.za_jineho');
  const data = useDataWidgetu(ok && !zaJinehoPredem ? URL_SEZNAM : null, vyberNeuzavrene);
  const zaJineho = zaJinehoPredem || data.data?.zaJineho === true;
  // Nejnovější nahoře (jako v API a ve formuláři uzávěrky) — ta se vyplňuje nejspíš teď.
  const smeny = useMemo(() => [...(data.data?.smeny ?? [])].sort((a, b) => b.den.localeCompare(a.den)), [data.data]);

  if (!ok && !ceka) return <Widget prazdno={null} />;

  // Zaměstnanec vyplňuje na své záložce Uzávěrka, vedení v přehledu uzávěrek („Nová uzávěrka").
  const pohled = nav.smiPohled('closing') ? 'closing' : 'reports';
  const muze = !nahled && nav.smiPohled(pohled);
  const vyplnitDen = (d: string) => predejNastroji(nav, UDALOST_VYPLNIT, KLIC_VYPLNIT, d, pohled);
  const vyplnit = muze ? (
    <Button variant="primary" icon="coins" onClick={() => vyplnitDen(smeny[0]?.den ?? pragueToday())}>{t('Vyplnit')}</Button>
  ) : null;
  const S = velikost === 'S';
  const n = smeny.length;

  let telo: ReactNode = null;
  let prazdno: ReactNode | undefined;
  if (zaJineho) {
    telo = S ? (
      <p className="t-meta text-pretty">{t('Uzávěrku vyplníš za kteroukoli směnu.')}</p>
    ) : (
      <p className="t-meta text-pretty">{t('Uzávěrku vyplníš za kteroukoli směnu a den — i za kolegu.')}</p>
    );
  } else if (n === 0) {
    prazdno = <p className="t-meta text-pretty">{S ? t('Uzávěrky máš hotové.') : t('Uzávěrky máš hotové. Na konci směny ji vyplníš tady.')}</p>;
  } else if (S) {
    telo = <Stat label={t('Chybí')} value={cislo(n)} note={smenaTvar(t, n)} />;
  } else {
    telo = (
      <Sloupec mezera={2}>
        <p className="text-[15px] font-medium leading-snug text-[#16181A] text-pretty">
          {n === 1 ? t('Vyplň uzávěrku ze své směny.') : t('Máš {pocet}.', { pocet: smenaPocet(t, n) })}
        </p>
        {/* Řádek vede rovnou do formuláře na ten den (dřív jen obecný proklik). */}
        <ul className="list">
          {smeny.slice(0, 5).map(s => (
            <li key={`${s.id}-${s.den}`}>
              <ListRow as="div" title={<span className="cz-sentence block truncate">{denVetou(s.den, t.jazyk)}</span>}
                value={s.od ? `${s.od}–${s.do}` : undefined}
                chevron={muze}
                onClick={muze ? () => vyplnitDen(s.den) : undefined} />
            </li>
          ))}
        </ul>
        <ADalsich n={n - 5} />
      </Sloupec>
    );
  }

  return (
    <Widget
      nacteni={ceka ? CEKA : data}
      otevrit={S && muze ? () => vyplnitDen(smeny[0]?.den ?? pragueToday()) : undefined}
      prazdno={prazdno}
      // v4 (V16): „Vyplnit" je akce widgetu — patka L→R × 44 na konci karty (střední a velká; malá je celá proklik).
      patka={!S && telo ? vyplnit ?? undefined : undefined}
    >
      {telo}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Chybějící uzávěrky
// ---------------------------------------------------------------------------

function Chybejici({ velikost, nastaveni, nahled }: WidgetProps<{ dnes?: boolean }>) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana(['uzaverky.zobrazit_vse']);
  const smi = useSmi();
  const nav = useNavigace();
  const data = useDataWidgetu(ok ? URL_SEZNAM : null, raw => {
    if (!raw || typeof raw !== 'object') throw new Error('Uzávěrky přišly v nečekaném tvaru.'); // i18n-ok: věta jde přes apiMessage, ten ji překládá
    return raw as { missingClosings?: unknown; missingToday?: unknown };
  });
  const dnes = pragueToday();
  const { dny, dnes: dnesni } = useMemo(() => chybejiciDny(data.data ?? {}, dnes, nastaveni.dnes === true), [data.data, dnes, nastaveni.dnes]);
  // Kolo 2 štafety: když nic nechybí, je to dobrá zpráva na jeden řádek — ne rozevřená karta nad seznamem.
  useVyrizeno(ok && data.data != null && !data.error && dny.length === 0 && !dnesni, t('Za posledních 30 dní nic nechybí'));

  if (!ok && !ceka) return <Widget prazdno={null} />;

  // Vyplnit za směnu smí jen ten, kdo zavírá za jiné (uzaverky.za_jineho) — a jen
  // tam, kam smí (Uzávěrky). Bez toho je řádek jen informace, ne tlačítko.
  const muze = !nahled && smi('uzaverky.za_jineho') && nav.smiPohled('reports');
  const vyplnit = (d: string) => predejNastroji(nav, UDALOST_VYPLNIT, KLIC_VYPLNIT, d, 'reports');
  const vse: (ChybejiciDen & { dnesni?: boolean })[] = [...(dnesni ? [{ ...dnesni, dnesni: true }] : []), ...dny];
  const S = velikost === 'S';
  const limit = velikost === 'M' ? 3 : Infinity;

  return (
    <Widget
      nacteni={ceka ? CEKA : data}
      doplnek={dny.length > 0 && !S ? <Chip tone="bad" size="sm">{cislo(dny.length)}</Chip> : undefined}
      otevrit={S && muze && vse[0] ? () => vyplnit(vse[0].date) : undefined}
      prazdno={vse.length === 0 ? <p className="t-meta text-pretty">{S ? t('Nic nechybí.') : t('Za posledních 30 dní nic nechybí.')}</p> : undefined}
    >
      {S ? (
        <Stat label={t('Chybí')} value={cislo(dny.length)} note={dnesni ? `${denTvar(t, dny.length)} · ${t('dnes čeká')}` : denTvar(t, dny.length)} />
      ) : (
        <Sloupec mezera={2}>
          {velikost === 'L' && <p className="t-meta text-pretty">{t('Tyhle dny někdo pracoval, ale uzávěrku nikdo neudělal. Stačí jedna za celou směnu.')}</p>}
          <ul className="list">
            {vse.slice(0, limit).map(d => (
              <li key={d.date}>
                <ListRow as="div"
                  title={<span className="cz-sentence block truncate">{d.dnesni ? `${t('Dnes')} · ${denVetou(d.date, t.jazyk)}` : denVetou(d.date, t.jazyk)}</span>}
                  // Lidé textem: PersonChipy v meta se na telefonu zalamovaly a řádek odtrhl šipku.
                  meta={d.employees.length > 0
                    ? `${d.employees.slice(0, 3).map(e => e.name).join(', ')}${d.employees.length > 3 ? ` +${d.employees.length - 3}` : ''}`
                    : undefined}
                  right={d.dnesni ? <Chip tone="wait" size="sm">{t('Čeká')}</Chip> : undefined}
                  chevron={muze}
                  onClick={muze ? () => vyplnit(d.date) : undefined} />
              </li>
            ))}
          </ul>
          <ADalsich n={vse.length - Math.min(vse.length, limit)} />
        </Sloupec>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Ke schválení
// ---------------------------------------------------------------------------

function KeSchvaleni({ velikost, nahled }: WidgetProps) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana(['uzaverky.zobrazit_vse']);
  const smi = useSmi();
  const money = useMoney();
  const data = useDataWidgetu(ok ? URL_SEZNAM : null, vyberSeznam);
  const [pracuji, setPracuji] = useState<number | null>(null);
  const [mazat, setMazat] = useState<RadekUzaverky | null>(null);
  const [chyba, setChyba] = useState<string | null>(null);
  const cekaji = useMemo(() => keSchvaleni(data.data?.radky ?? []), [data.data]);

  // Prázdná fronta = vyřízeno: plocha widget v klidu minimalizuje (kolo 71).
  // Hook musí běžet před podmíněným návratem, jinak by se rozjelo pořadí hooků.
  useVyrizeno(ok && data.data != null && cekaji.length === 0, t('Nic nečeká na schválení'));

  if (!ok && !ceka) return <Widget prazdno={null} />;

  const smiSchvalit = !nahled && smi('uzaverky.schvalovat');
  const smiMazat = !nahled && smi('uzaverky.mazat');
  // Rozdíl kasy je peněžní pole (finance.trzby) — bez něj ho API nedá spočítat a chip se nekreslí.
  const smiRozdil = smi('finance.trzby');

  const zapis = async (c: RadekUzaverky, metoda: 'PATCH' | 'DELETE') => {
    setPracuji(c.id); setChyba(null);
    try {
      const res = await fetch(`/api/closings/${c.id}`, { method: metoda });
      await okJson(res);
      // Stejná URL jako seznam na stránce Uzávěrky — obnoví se všem, kdo ji ukazují.
      obnovDataWidgetu(URL_SEZNAM);
      setMazat(null);
    } catch (e) {
      setChyba(apiMessage(e, metoda === 'PATCH' ? t('Uzávěrka se neschválila.') : t('Uzávěrka se nesmazala.')));
    }
    setPracuji(null);
  };

  const S = velikost === 'S';
  return (
    <Widget
      nacteni={ceka ? CEKA : data}
      doplnek={cekaji.length > 0 && !S ? <Chip tone="wait" size="sm">{cislo(cekaji.length)}</Chip> : undefined}
      prazdno={cekaji.length === 0 ? <p className="t-meta">{t('Nic nečeká na schválení.')}</p> : undefined}
    >
      {S ? (
        <Stat label={t('Čeká')} value={cislo(cekaji.length)} note={uzaverekTvar(t, cekaji.length)} />
      ) : (
        <Sloupec mezera={2}>
          {chyba && <p className="note note-danger text-sm" role="alert">{chyba}</p>}
          <ul className="list">
            {cekaji.slice(0, 5).map(c => {
              const r = smiRozdil ? rozdilUzaverky(c) : null;
              return (
                <ListRow key={c.id}
                  title={c.author_name ?? t('Neznámý')}
                  meta={<span className="cz-sentence">{denKratce(denUzaverky(c), t.jazyk)} · {t('odesláno bez směny')}</span>}
                  right={r != null ? <RozdilChip rozdil={r} money={money} /> : undefined}
                  actions={(smiSchvalit || smiMazat) ? (
                    <>
                      {smiSchvalit && (
                        // v3: v řádku fronty šedá pilulka, ne inkoust (max jedno inkoustové v zorném poli).
                        <Button variant="secondary" size="sm" icon="check" loading={pracuji === c.id && !mazat}
                          onClick={() => zapis(c, 'PATCH')}>{t('Schválit')}</Button>
                      )}
                      {smiMazat && (
                        <Menu size="sm" label={t('Další akce s uzávěrkou od {jmeno}', { jmeno: c.author_name ?? t('neznámého') })}
                          items={[{ label: t('Smazat uzávěrku…'), icon: 'trash', danger: true, hint: t('Nenávratně smaže odeslané hodnoty.'), onClick: () => setMazat(c) }]} />
                      )}
                    </>
                  ) : undefined}
                />
              );
            })}
          </ul>
          <ADalsich n={cekaji.length - 5} />
        </Sloupec>
      )}
      {mazat && (
        <Modal open onClose={() => setMazat(null)} size="sm" title={t('Smazat uzávěrku?')}
          subtitle={`${mazat.author_name ?? t('Neznámý')} · ${denVetou(denUzaverky(mazat), t.jazyk)}`}
          footer={<>
            <Button variant="secondary" onClick={() => setMazat(null)}>{t('Zrušit', undefined, 'dialog')}</Button>
            <Button variant="danger-solid" icon="trash" loading={pracuji === mazat.id} onClick={() => zapis(mazat, 'DELETE')}>{t('Smazat')}</Button>
          </>}>
          <p className="text-sm text-black/60">{t('Odeslané hodnoty se nenávratně smažou. Autor pak může uzávěrku vyplnit znovu.')}</p>
        </Modal>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Souhrn uzávěrek
// ---------------------------------------------------------------------------

type Metrika = 'trzba' | 'odvedeno' | 'vyplaceno' | 'spropitne' | 'rozdil_kasy' | 'na_hosta';
const hostuPocet = (t: PrekladFn, n: number) => t('{n, plural, one {# host} few {# hosté} other {# hostů}}', { n });
const nazevObdobi = (t: PrekladFn, o: ObdobiSouhrnu): string => (o === 'tento_mesic' ? t('tento měsíc') : o === 'minuly_mesic' ? t('minulý měsíc') : t('celkem'));

/** Velký Souhrn uzávěrek: tlačítko období, jedno hlavní číslo se změnou proti předchozímu období a graf po dnech. */
function SouhrnL({ radky, vyplata, vychozi, instance, nav }: { radky: RadekUzaverky[]; vyplata: boolean; vychozi: ObdobiSouhrnu; instance: string; nav: Navigace }) {
  const t = useT('widgety');
  const money = useMoney();
  const loc = useJazyk().jazyk;
  const dnes = pragueToday();
  const pocatek = useMemo(() => obdobiZPresetu(vychozi === 'minuly_mesic' ? 'minuly_mesic' : vychozi === 'vse' ? '365_dni' : 'mesic', dnes), [vychozi, dnes]);
  const { obdobi, nastav } = useObdobi(`uzaverky_souhrn-${instance}`, pocatek);
  const [porovnat, setPorovnat] = useUlozeno<boolean>('uzaverky-porovnat-2', true);
  const treti: MetrikaGrafu = vyplata ? 'vyplaceno' : 'spropitne';
  const [metrika, setMetrika] = useUlozeno<MetrikaGrafu>('uzaverky-metrika', 'trzba', ['trzba', 'spropitne', 'vyplaceno', 'odvedeno', 'hoste']);
  // Hosté jen tam, kde je tým v uzávěrkách vyplňuje — jinak by graf byl řada nul.
  const hoste = useMemo(() => maHosty(radky), [radky]);
  const m: MetrikaGrafu = metrika === 'spropitne' || metrika === 'vyplaceno' ? treti : metrika === 'hoste' && !hoste ? 'trzba' : metrika;
  const cisloLoc = (n: number) => Math.round(n).toLocaleString(loc);
  const format = m === 'hoste' ? cisloLoc : money;

  const r = platneRozmezi(obdobi, dnes);
  const pred = predchoziRozmezi(r.od, r.do);
  const hr = hrubostProRozmezi(obdobi, pocetDni(r.od, r.do));
  const hodnoty = useMemo(() => hodnotyUzaverekPoDnech(radky, m, r.od, r.do), [radky, m, r.od, r.do]);
  const hodnotyPred = useMemo(() => (porovnat ? hodnotyUzaverekPoDnech(radky, m, pred.od, pred.do) : null), [porovnat, radky, m, pred.od, pred.do]);
  const sloty: Slot[] = useMemo(() => agreguj(hodnoty, r.od, r.do, hr, obdobi.dnyTydne), [hodnoty, r.od, r.do, hr, obdobi.dnyTydne]);
  const slotyPred: Slot[] | null = useMemo(() => (hodnotyPred ? agreguj(hodnotyPred, pred.od, pred.do, hr, obdobi.dnyTydne) : null), [hodnotyPred, pred.od, pred.do, hr, obdobi.dnyTydne]);
  const s = useMemo(() => souhrnUzaverekRozmezi(radky, r.od, r.do, obdobi.dnyTydne), [radky, r.od, r.do, obdobi.dnyTydne]);
  const sp = useMemo(() => (porovnat ? souhrnUzaverekRozmezi(radky, pred.od, pred.do, obdobi.dnyTydne) : null), [porovnat, radky, pred.od, pred.do, obdobi.dnyTydne]);

  const hodnotaMetriky = (x: typeof s) => (m === 'trzba' ? x.trzba : m === 'odvedeno' ? x.odvedeno : m === 'vyplaceno' ? x.vyplaceno : m === 'hoste' ? x.zakaznici : x.spropitne);
  const zmena = sp ? zmenaPct(hodnotaMetriky(s), hodnotaMetriky(sp)) : null;
  const nazev = m === 'trzba' ? t('Tržba') : m === 'odvedeno' ? t('Odvedeno') : m === 'vyplaceno' ? t('Vyplaceno') : m === 'hoste' ? t('Hosté') : t('Spropitné');
  // U hostů je pod číslem útrata na hosta (jen z uzávěrek, kde tým hosty vyplnil).
  const poznamka = m === 'hoste'
    ? (s.naZakaznika != null ? t('Ø na hosta {castka}', { castka: money(s.naZakaznika) }) : t('hosté nevyplnění'))
    : uzaverekPocet(t, s.pocet);
  const rozdil = <span className={s.rozdil === 0 ? '' : s.rozdil > 0 ? 'text-info-ink' : 'text-bad-ink'}>{s.rozdil > 0 ? '+' : ''}{money(s.rozdil)}</span>;

  const kratceDatum = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(loc, { day: 'numeric', month: 'numeric' });
  const pismeno = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(loc, { weekday: 'short' });
  const jmenoSlotu = (sl: Slot) => hr === 'den' ? `${pismeno(sl.klic)} ${kratceDatum(sl.klic)}` : hr === 'tyden' ? `${kratceDatum(sl.od)} – ${kratceDatum(sl.do)}`
    : new Date(`${sl.klic}-01T12:00:00`).toLocaleDateString(loc, { month: 'long', year: 'numeric' });
  const popisekOsy = (sl: Slot) => hr === 'den' ? (sloty.length <= 10 ? pismeno(sl.klic) : String(Number(sl.klic.slice(8)))) : hr === 'tyden' ? kratceDatum(sl.od)
    : new Date(`${sl.klic}-01T12:00:00`).toLocaleDateString(loc, { month: 'short' });
  const kratce = (v: number) => (v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1).replace('.', ',')} M` : v >= 10_000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1).replace('.', ',')}k` : String(Math.round(v)));
  const dnesKlic = hr === 'den' ? dnes : hr === 'tyden' ? obdobiZPresetu('tyden', dnes).od : dnes.slice(0, 7);
  const vyber = (sl: Slot) => {
    // Den: seznam uzávěrek se zúží na něj. Týden a měsíc: období se přiblíží (zpátky přes tlačítko období).
    if (hr === 'den') predejNastroji(nav, UDALOST_DEN, KLIC_DEN, sl.klic, 'reports');
    else nastav({ ...obdobi, preset: 'vlastni', od: sl.od, do: sl.do, hrubost: 'auto' });
  };

  return (
    <div className="space-y-4">
      <ObdobiLista value={obdobi} onChange={nastav} porovnat={porovnat} onPorovnat={setPorovnat} />
      <div>
        <Stat label={nazev} value={format(hodnotaMetriky(s))} note={poznamka} />
        {zmena != null && (
          <p className="t-meta mt-2 text-pretty">
            <Chip tone={zmena >= 0 ? 'ok' : 'wait'} size="sm">{zmena > 0 ? '+' : ''}{zmena} %</Chip> {t('proti předchozímu období')} ({format(hodnotaMetriky(sp!))})
          </p>
        )}
        <p className="t-meta mt-2">{t('Rozdíl kasy')}: {rozdil} · {m === 'trzba' ? `${t('Odvedeno')}: ${money(s.odvedeno)}` : `${t('Tržba')}: ${money(s.trzba)}`}</p>
      </div>
      <Segmented size="sm" ariaLabel={t('Co ukázat v grafu')} value={m} onChange={(v: MetrikaGrafu) => setMetrika(v)}
        options={[
          { id: 'trzba', label: t('Tržba') }, { id: treti, label: vyplata ? t('Vyplaceno') : t('Spropitné') }, { id: 'odvedeno', label: t('Odvedeno') },
          ...(hoste ? [{ id: 'hoste' as MetrikaGrafu, label: t('Hosté') }] : []),
        ]} />
      <CasovyGraf sloty={sloty} porovnani={porovnat ? slotyPred : null} druh="sloupce" vyska={190} format={format} kratce={kratce}
        jmenoSlotu={jmenoSlotu} popisekOsy={popisekOsy} zvyraznit={dnesKlic} onVyber={vyber} popisekPorovnani={t('předchozí období')}
        label={t('{co}: {obdobi}', { co: nazev, obdobi: `${kratceDatum(r.od)} – ${kratceDatum(r.do)}` })} />
      <p className="t-meta">{hr === 'den' ? t('Klepnutím na den otevřeš jeho uzávěrky.') : t('Klepnutím na sloupec se přiblížíš na jeho období.')}</p>
    </div>
  );
}

function Souhrn({ velikost, nastaveni }: WidgetProps<{ obdobi?: ObdobiSouhrnu; metrika?: Metrika }>) {
  const t = useT('widgety');
  const nav = useNavigace();
  const { instance } = useWidget();
  const { ok, ceka } = useBrana(['uzaverky.zobrazit_vse', 'finance.trzby']);
  const money = useMoney();
  const data = useDataWidgetu(ok ? URL_SEZNAM : null, vyberSeznam);
  const obdobi = nastaveni.obdobi ?? 'tento_mesic';
  const s = useMemo(() => (data.data ? souhrnUzaverek(data.data.radky, obdobi, pragueToday()) : null), [data.data, obdobi]);

  if (!ok && !ceka) return <Widget prazdno={null} />;
  // N3: bez tržeb (starší odpověď, role změněná za běhu) se nekreslí ani nula.
  if (s?.skryto) return <Widget prazdno={null} />;

  const vyplata = data.data?.payDailyCash === true;
  const rozdil = s ? <span className={s.rozdil === 0 ? '' : s.rozdil > 0 ? 'text-info-ink' : 'text-bad-ink'}>{s.rozdil > 0 ? '+' : ''}{money(s.rozdil)}</span> : null;
  const cisla: Record<Metrika, { label: string; value: ReactNode; note?: string }> = s ? {
    trzba: { label: t('Tržba'), value: money(s.trzba), note: t('z toho kartou {castka}', { castka: money(s.kartou) }) },
    odvedeno: { label: t('Odvedeno'), value: money(s.odvedeno), note: t('odloženo ven a odvody') },
    vyplaceno: { label: t('Vyplaceno'), value: money(s.vyplaceno), note: t('v hotovosti z kasy') },
    spropitne: { label: t('Spropitné'), value: money(s.spropitne) },
    rozdil_kasy: { label: t('Rozdíl kasy'), value: rozdil, note: t('manko a přebytek dohromady') },
    na_hosta: { label: t('Ø na hosta'), value: s.naZakaznika != null ? money(s.naZakaznika) : '—', note: hostuPocet(t, s.zakaznici) },
  } : ({} as any);
  // „Ø na hosta" bez vyplněných hostů nemá z čeho počítat — ukáže se tržba jako bez volby.
  const metrika = nastaveni.metrika === 'na_hosta' && s?.naZakaznika == null ? 'trzba' : (nastaveni.metrika ?? 'trzba');
  const obdobiNote = `${nazevObdobi(t, obdobi)} · ${uzaverekPocet(t, s?.pocet ?? 0)}`;
  // Třetí číslo podle toho, jak podnik platí: denní výplata z kasy, nebo spropitné.
  const treti: Metrika = vyplata ? 'vyplaceno' : 'spropitne';

  return (
    <Widget nacteni={ceka ? CEKA : data} kostra="cislo"
      prazdno={velikost !== 'L' && s && s.pocet === 0 ? <p className="t-meta">{obdobi === 'vse' ? t('Za celé období zatím žádná uzávěrka.') : obdobi === 'minuly_mesic' ? t('Za minulý měsíc zatím žádná uzávěrka.') : t('Za tento měsíc zatím žádná uzávěrka.')}</p> : undefined}>
      {s && (velikost === 'S' ? (
        <Stat label={cisla[metrika].label} value={cisla[metrika].value}
          note={metrika === 'na_hosta' ? `${nazevObdobi(t, obdobi)} · ${cisla.na_hosta.note}` : nazevObdobi(t, obdobi)} />
      ) : velikost === 'M' ? (
        <StatRow>
          <Stat label={t('Tržba')} value={money(s.trzba)} note={obdobiNote} />
          <Stat label={t('Rozdíl kasy')} value={rozdil} note={t('manko a přebytek')} />
        </StatRow>
      ) : (
        <SouhrnL radky={data.data!.radky} vyplata={vyplata} vychozi={obdobi} instance={instance} nav={nav} />
      ))}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Rozdíl pokladny
// ---------------------------------------------------------------------------

function RozdilPokladny({ velikost, nastaveni }: WidgetProps<{ obdobi?: '7_dni' | 'tento_mesic'; prah?: number }>) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana(['uzaverky.zobrazit_vse', 'finance.trzby']);
  const smi = useSmi();
  const money = useMoney();
  const data = useDataWidgetu(ok ? URL_SEZNAM : null, vyberSeznam);
  const obdobi = nastaveni.obdobi ?? '7_dni';
  const prah = Number.isFinite(Number(nastaveni.prah)) ? Number(nastaveni.prah) : 50;
  const r = useMemo(() => (data.data ? rozdilKasy(data.data.radky, obdobi, prah, pragueToday()) : null), [data.data, obdobi, prah]);

  if (!ok && !ceka) return <Widget prazdno={null} />;
  if (r?.skryto && r.porovnano === 0) return <Widget prazdno={null} />;

  // Jméno u rozdílu je citlivější než číslo (kdo „dělá manko") — jen s finance.trzby_lide.
  const jmena = smi('finance.trzby_lide');
  const nazevObd = obdobi === '7_dni' ? t('za 7 dní') : t('tento měsíc');
  const barva = (n: number) => (n === 0 ? '' : n > 0 ? 'text-info-ink' : 'text-bad-ink');
  const hodnota = r ? <span className={barva(r.soucet)}>{r.soucet > 0 ? '+' : ''}{money(r.soucet)}</span> : null;

  return (
    <Widget nacteni={ceka ? CEKA : data} kostra="cislo"
      prazdno={r && r.porovnano === 0 ? <p className="t-meta">{obdobi === '7_dni' ? t('Za posledních 7 dní zatím žádná uzávěrka.') : t('Za tento měsíc zatím žádná uzávěrka.')}</p> : undefined}>
      {r && (velikost === 'S' ? (
        <Stat label={t('Součet')} value={hodnota} note={nazevObd} />
      ) : (
        <div className="space-y-3">
          <StatRow>
            <Stat label={t('Součet')} value={hodnota} note={nazevObd} />
            <Stat label={t('Absolutně')} value={money(r.absolutne)} note={t('{n, plural, one {# den nad práh} few {# dny nad práh} other {# dní nad práh}}', { n: r.dny.length })} />
          </StatRow>
          {r.dny.length === 0 ? (
            <p className="t-meta">{t('Kasa seděla — žádný den nepřesáhl práh {prah}.', { prah: money(prah) })}</p>
          ) : (
            <Sloupec mezera={2}>
              <ul className="list">
                {r.dny.slice(0, 5).map(d => (
                  <ListRow key={d.den} title={<span className="cz-sentence block truncate">{denVetou(d.den, t.jazyk)}</span>}
                    meta={jmena && d.autor ? d.autor : undefined}
                    right={<RozdilChip rozdil={d.rozdil} money={money} />} />
                ))}
              </ul>
              <ADalsich n={r.dny.length - 5} />
            </Sloupec>
          )}
        </div>
      ))}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Trendy tržeb
// ---------------------------------------------------------------------------

function Trendy({ velikost }: WidgetProps) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana(['uzaverky.zobrazit_vse', 'finance.trzby']);
  const money = useMoney();
  const data = useDataWidgetu(ok ? URL_SEZNAM : null, vyberSeznam);
  const tr = useMemo(() => (data.data ? trendyTrzeb(data.data.radky, pragueToday()) : null), [data.data]);
  // Den s nejvíc hosty (z uzávěrek, kde tým hosty vyplňuje); bez vyplněných se řádek nekreslí.
  const hoste = useMemo(() => (data.data ? nejviceHostu(data.data.radky) : null), [data.data]);

  if (!ok && !ceka) return <Widget prazdno={null} />;
  if (tr?.skryto) return <Widget prazdno={null} />;

  const zmena = tr?.zmena == null ? '—' : `${tr.zmena >= 0 ? '+' : '−'}${Math.abs(Math.round(tr.zmena))} %`;
  const tonZmeny = tr?.zmena == null ? '' : tr.zmena >= 0 ? 'text-ok-ink' : 'text-bad-ink';

  return (
    <Widget nacteni={ceka ? CEKA : data} kostra="cislo"
      prazdno={data.data && !tr ? <p className="t-meta text-pretty">{t('Trend půjde spočítat, až budou uzávěrky aspoň ze čtyř dní.')}</p> : undefined}>
      {tr && (
        <StatRow>
          <Stat label={t('Tento týden')} value={money(tr.tentoTyden)} note={t('od pondělí do dneška')} />
          <Stat label={t('Proti minulému')} value={<span className={tonZmeny}>{zmena}</span>} note={t('stejné dny: {castka}', { castka: money(tr.minulyTyden) })} />
          {velikost === 'L' && <Stat label={t('Nejsilnější den')} value={<span className="cz-sentence inline-block">{fmtDenVTydnu(tr.nejsilnejsiDen, { jazyk: t.jazyk, styl: 'dlouhy' })}</span>} note={t('průměr {castka}', { castka: money(tr.prumerNejsilnejsiho) })} />}
          {velikost === 'L' && <Stat label={t('Rekordní den')} value={money(tr.rekord)} note={tr.rekordDen ? fmtDatum(tr.rekordDen, { jazyk: t.jazyk, styl: 'dlouze' }) : undefined} />}
        </StatRow>
      )}
      {tr && hoste && (
        <p className="t-meta mt-3 text-pretty">
          {t('Nejvíc hostů: {den}', { den: fmtDenVTydnu(hoste.den, { jazyk: t.jazyk, styl: 'dlouhy' }) })} · {t('průměr {pocet}', { pocet: hostuPocet(t, hoste.prumer) })}
        </p>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Měsíc v číslech
// ---------------------------------------------------------------------------

interface MesicFinanci { trzby: number; nakupy: number; mzdy: number; vysledek: number; poPevnych: boolean; mzdySkryte: boolean }

function MesicVCislech({ velikost, nastaveni }: WidgetProps<{ mesic?: 'tento' | 'minuly' }>) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana(['finance.zobrazit', 'finance.mzdy']);
  const money = useMoney();
  const { laborTargetPct } = useCurrency();
  const tento = pragueToday().slice(0, 7);
  const mesic = nastaveni.mesic === 'minuly' ? mesicPred(tento) : tento;
  // Stejný zdroj jako obrazovka Finance: nákupy z účtenek, objednávek i výdajů
  // z kasy. Dřív tu byly jen přijaté objednávky a čísla se s Financemi rozcházela.
  const data = useDataWidgetu<MesicFinanci>(ok ? `/api/finance?month=${mesic}` : null, raw => {
    const s = raw?.summary;
    if (!s || typeof s !== 'object') throw new Error('Finance přišly v nečekaném tvaru.'); // i18n-ok: překládá apiMessage
    const n = (v: unknown) => Number(v) || 0;
    // Mzdy jako Finance: vyšší z odpracovaného a vyplaceného (jinak by se denní výplata počítala dvakrát nebo vůbec).
    const mzdy = Math.max(n(s.wagesWorked), n(s.wagesCash));
    // Výsledek jako Souhrn měsíce ve Financích: po pravidelných nákladech (nájem, energie), když je podnik
    // vyplnil; jinak hrubý. Dřív tu byl vždy hrubý a dva widgety téhož měsíce ukazovaly dvě různá čísla.
    const poPevnych = s.fixedCostsSet === true;
    return { trzby: n(s.revenue), nakupy: n(s.purchases), mzdy, vysledek: poPevnych ? n(s.net) : n(s.gross), poPevnych, mzdySkryte: s.mzdySkryte === true };
  });
  const f = data.data;

  if (!ok && !ceka) return <Widget prazdno={null} />;

  const podil = f && f.trzby > 0 && f.mzdy > 0 ? (f.mzdy / f.trzby) * 100 : null;
  const nadCilem = podil != null && laborTargetPct != null && podil > laborTargetPct;
  const vysledek = f ? <span className={f.vysledek >= 0 ? 'text-ok-ink' : 'text-bad-ink'}>{f.vysledek >= 0 ? '+' : '−'}{money(Math.abs(f.vysledek))}</span> : null;
  const podilText = podil == null ? '—' : `${Math.round(podil)} %`;
  const cil = laborTargetPct != null ? t('cíl {n} %', { n: laborTargetPct }) : t('mzdy z tržeb');

  return (
    <Widget nacteni={ceka ? CEKA : data} kostra="cislo"
      prazdno={f && f.trzby === 0 && f.nakupy === 0 && f.mzdy === 0 ? <p className="t-meta">{t('Za tenhle měsíc zatím nejsou čísla.')}</p> : undefined}>
      {f && (
        <div className="space-y-2">
          <StatRow>
            <Stat label={t('Výsledek')} value={vysledek} note={f.poPevnych ? t('po nájmu a energiích') : t('orientačně, bez DPH')} />
            <Stat label={t('Podíl mezd')} value={<span className={nadCilem ? 'text-bad-ink' : ''}>{podilText}</span>} note={cil} />
            {velikost === 'L' && <Stat label={t('Tržby')} value={money(f.trzby)} />}
            {velikost === 'L' && <Stat label={t('Mzdy a nákupy')} value={`−${money(f.mzdy + f.nakupy)}`} note={`${t('mzdy {castka}', { castka: money(f.mzdy) })} · ${t('nákupy {castka}', { castka: money(f.nakupy) })}`} />}
          </StatRow>
          <p className="t-meta cz-sentence">{fmtDatum(`${mesic}-01`, { jazyk: t.jazyk, styl: 'mesic' })}</p>
        </div>
      )}
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Kalendář uzávěrek
// ---------------------------------------------------------------------------

const TECKA: Record<StavDne, string> = {
  hotovo: 'bg-[#8FB811]',
  chybi: 'bg-bad',
  ceka: 'bg-wait',
  nic: 'bg-transparent',
};
const popisStavu = (t: PrekladFn, st: StavDne): string => (
  st === 'hotovo' ? t('uzávěrka hotová') : st === 'chybi' ? t('chybí uzávěrka') : st === 'ceka' ? t('uzávěrka zatím nevyplněná') : t('bez směny')
);

/** „12,4k" — buňka dne je malá, celá částka se do ní nevejde (celá je v popisku). */
const kratce = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')}k` : String(Math.round(n)));

function Kalendar({ velikost, nastaveni, nahled }: WidgetProps<{ mesic?: 'tento' | 'minuly'; rozsah?: 'moje' | 'tym' }>) {
  const t = useT('widgety');
  const { jazyk } = useJazyk();
  const smi = useSmi();
  const nav = useNavigace();
  const money = useMoney();
  const { weekStart } = useCurrency();
  const { nacteno, chyba: chybaOpravneni, role } = useOpravneni();
  const tento = pragueToday().slice(0, 7);
  const vychozi = nastaveni.mesic === 'minuly' ? mesicPred(tento) : tento;
  const [mesic, setMesic] = useState(vychozi);
  useEffect(() => setMesic(vychozi), [vychozi]);
  const [vybrany, setVybrany] = useState<string | null>(null);
  // Tým jen s uzaverky.zobrazit_vse (jinak server stejně vrátí jen vlastní dny).
  const tym = (nastaveni.rozsah ?? 'tym') === 'tym' && smi('uzaverky.zobrazit_vse');
  const ceka = !nacteno && !chybaOpravneni;
  // Tablet kalendář nemá (sdílená obrazovka) — server mu vrací prázdno, neptáme se.
  const tablet = role?.typ === 'kiosk';
  const data = useDataWidgetu(!ceka && !tablet ? `/api/closings/calendar?month=${mesic}${tym ? '' : '&scope=me'}` : null, raw => {
    if (!raw || typeof raw !== 'object' || typeof raw.days !== 'object') throw new Error('Kalendář přišel v nečekaném tvaru.'); // i18n-ok: překládá apiMessage
    return raw.days as Record<string, DenKalendare>;
  });

  // Klepnutí na den zúží seznam uzávěrek (na stránce Uzávěrky hned, odjinud po přechodu).
  useEffect(() => {
    const zmena = (e: Event) => { setVybrany(((e as CustomEvent).detail?.hodnota as string) || null); };
    window.addEventListener(`${UDALOST_DEN}:stav`, zmena);
    return () => window.removeEventListener(`${UDALOST_DEN}:stav`, zmena);
  }, []);
  const muzeFiltrovat = !nahled && tym && nav.smiPohled('reports');

  if (tablet) return <Widget prazdno={null} />;

  const dny = data.data ?? {};
  const dnes = pragueToday();
  const bunky = bunkyMesice(mesic, zacatekTydne(weekStart));
  const zkratky = zkratkyDnuJazyk(zacatekTydne(weekStart), jazyk);
  const vMesici = Object.keys(dny).filter(d => d.slice(0, 7) === mesic);
  const hotovych = vMesici.filter(d => dny[d].hasClosing).length;
  const chybi = vMesici.filter(d => stavDne(dny[d], d, dnes) === 'chybi').length;
  const trzba = vMesici.reduce((s, d) => s + (Number(dny[d].revenue) || 0), 0);
  const M = velikost === 'M';

  return (
    <Widget nacteni={ceka ? CEKA : data} kostra="graf">
      {/* v4 (V14): měsíc → mřížka → legenda s jednou mezerou 12 (Sloupec), ne mt-3 v obsahu. */}
      <Sloupec mezera={3}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <MonthNav velikost="s" value={mesic} onChange={m => setMesic(m)} max={tento} className="sm:!w-full" />
        <p className="t-meta tabular-nums">
          {uzaverekPocet(t, hotovych)}
          {chybi > 0 && <span className="text-bad-ink font-semibold"> · {t('{n} chybí', { n: chybi })}</span>}
          {trzba > 0 && !M && <span> · {t('tržba {castka}', { castka: money(trzba) })}</span>}
        </p>
      </div>
      {/* Žádné role=grid: slibovalo by řádky a šipky, které tu nejsou. Každý den nese
          celé datum a stav v popisku, zkratky dnů jsou jen pro oko. */}
      <div className="grid grid-cols-7 gap-1 sm:gap-1.5" role="group" aria-label={t('Uzávěrky po dnech')}>
        {zkratky.map(z => <div key={z} aria-hidden className="text-center text-[11px] font-semibold text-black/45 pb-1">{z}</div>)}
        {bunky.map((d, i) => {
          if (!d) return <div key={`p${i}`} aria-hidden />;
          const den = dny[d];
          const stav = stavDne(den, d, dnes);
          const cisloDne = Number(d.slice(8, 10));
          const vybranyDen = vybrany === d;
          const revenue = Number(den?.revenue) || 0;
          const popis = `${cisloDne}. ${Number(d.slice(5, 7))}. — ${popisStavu(t, stav)}${stav === 'hotovo' && revenue > 0 ? `, ${t('tržba {castka}', { castka: money(revenue) })}` : ''}${den?.onShift?.length ? `, ${t('na směně {lidi}', { lidi: den.onShift.map(p => p.name).join(', ') })}` : ''}`;
          const obsah = (
            <>
              {/* Vybraný den = inkoustová pilulka čísla (chip-ink má tmavou variantu);
                  prstenec ring-[#16181A] v tmavém režimu na tmavé kartě zmizel. */}
              <span className={`text-[11px] font-semibold leading-none mt-0.5 tabular-nums ${vybranyDen ? 'chip-ink rounded-full px-1.5 py-0.5 -mt-0.5' : d === dnes ? 'text-[#16181A] underline underline-offset-2' : 'text-black/55'}`}>{cisloDne}</span>
              {!M && stav === 'hotovo' && revenue > 0 && <span className="text-[11px] leading-none font-semibold text-ok-ink tabular-nums truncate max-w-full">{kratce(revenue)}</span>}
              {!M && stav !== 'hotovo' && (den?.onShift?.length ?? 0) > 0 && <span className="text-[11px] leading-none text-black/45 tabular-nums">{den!.onShift.length}×</span>}
              <span aria-hidden className={`mt-auto h-1.5 w-1.5 rounded-full ${TECKA[stav]}`} />
            </>
          );
          // Pevná výška, ne čtverec: ve velkém widgetu přes celou šířku by čtverec měl 130 px.
          // Nejmíň 44 px na výšku (h-11 v M); na šířku se sedm sloupců na 390 px do 44 px
          // nevejde, cíl dorovná tap-target (::before 44 × 44).
          const tvar = `${M ? 'h-11' : 'h-14 sm:h-16'} min-w-0 rounded-xl p-1 flex flex-col items-center justify-start gap-0.5 ${den ? 'bg-black/[0.03]' : ''}`;
          return muzeFiltrovat ? (
            <button key={d} type="button" title={popis} aria-label={popis} aria-pressed={vybranyDen}
              onClick={() => predejNastroji(nav, UDALOST_DEN, KLIC_DEN, vybranyDen ? '' : d, vybranyDen ? null : 'reports')}
              className={`${tvar} tap-target transition-colors hover:bg-black/[0.06]`}>
              {obsah}
            </button>
          ) : (
            <div key={d} title={popis} className={tvar}>
              <span className="sr-only">{popis}</span>
              <span aria-hidden className="contents">{obsah}</span>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 t-meta">
        <span className="flex items-center gap-1.5"><span aria-hidden className={`h-2 w-2 rounded-full ${TECKA.hotovo}`} /> {t('Hotová')}</span>
        <span className="flex items-center gap-1.5"><span aria-hidden className={`h-2 w-2 rounded-full ${TECKA.chybi}`} /> {t('Chybí')}</span>
        <span className="flex items-center gap-1.5"><span aria-hidden className={`h-2 w-2 rounded-full ${TECKA.ceka}`} /> {t('Čeká')}</span>
      </div>
      </Sloupec>
    </Widget>
  );
}

// ---------------------------------------------------------------------------
// Moje uzávěrky (historie)
// ---------------------------------------------------------------------------

// Detail je velký (pohyby, bankovky, docházka…) a otvírá se až na klepnutí —
// do líného kusu oblasti ho netaháme předem.
const ClosingDetail = dynamic(() => import('../../employer/ClosingDetail'), { ssr: false });

function MojeHistorie({ velikost, nastaveni, nahled }: WidgetProps<{ pocet?: string }>) {
  const t = useT('widgety');
  const { ok, ceka } = useBrana(['uzaverky.vytvorit']);
  const money = useMoney();
  const data = useDataWidgetu(ok ? URL_SEZNAM : null, vyberSeznam);
  // Rozkliknutá uzávěrka a okno se všemi — do kola 68 ukazovala historie pod
  // formulářem všechny vlastní uzávěrky i s pohyby, bankovkami a důvodem rozdílu.
  // Widget má strop řádků, tak se zbytek i detail otvírají, ne zahazují.
  const [detail, setDetail] = useState<number | null>(null);
  const [vse, setVse] = useState(false);
  const tablet = useOpravneni().role?.typ === 'kiosk';
  const moje = useMemo(() => mojeUzaverky(data.data?.radky ?? [], data.data?.meId ?? null), [data.data]);

  if (!ok && !ceka) return <Widget prazdno={null} />;

  // Nastavení „Kolik řádků"; M má strop 5 řádků (DP §3.6), L až 10.
  const pocet = Math.min(Number(nastaveni.pocet) || 3, velikost === 'M' ? 5 : 10);
  const vyplata = data.data?.payDailyCash === true;
  // V náhledu (galerie, úpravy) se nic neotvírá; sdílený tablet detail nečte (API 403).
  const otevri = nahled || tablet ? undefined : (id: number) => setDetail(id);

  const radek = (c: RadekUzaverky) => {
    const r = rozdilUzaverky(c);
    const castky = [
      t('hotově {castka}', { castka: money(Number(c.cash_revenue) || 0) }),
      t('kartou {castka}', { castka: money(Number(c.card_revenue) || 0) }),
      (Number(c.cash_removed) || 0) > 0 ? t('odloženo {castka}', { castka: money(Number(c.cash_removed)) }) : null,
      vyplata && (Number(c.self_payout) || 0) > 0 ? t('výplata {castka}', { castka: money(Number(c.self_payout)) }) : null,
    ].filter(Boolean).join(' · ');
    return (
      <ListRow key={c.id}
        title={<span className="cz-sentence block truncate">{denVetou(denUzaverky(c), t.jazyk)}{c.shift_label ? ` · ${c.shift_label}` : ''}</span>}
        meta={castky}
        right={(c.approved === false || r != null) ? <>
          {c.approved === false && <Chip tone="wait" size="sm">{t('Čeká na schválení')}</Chip>}
          {r != null && <RozdilChip rozdil={r} money={money} />}
        </> : undefined}
        chevron={!!otevri}
        onClick={otevri ? () => otevri(c.id) : undefined}
      />
    );
  };
  const zbyva = moje.length - pocet;

  return (
    <Widget nacteni={ceka ? CEKA : data}
      prazdno={moje.length === 0 ? <p className="t-meta text-pretty">{t('Zatím žádná uzávěrka. Po směně ji vyplníš ve formuláři na téhle stránce.')}</p> : undefined}
      // v4 (V16): „Zobrazit všechny" v patce přes celou šířku (jako „Zobrazit vše" obalu), ne ghost vlevo pod seznamem.
      patka={zbyva > 0 && !nahled ? (
        <Button variant="ghost" onClick={() => setVse(true)}>{t('Zobrazit všechny ({n})', { n: cislo(moje.length) })}</Button>
      ) : undefined}>
      <Sloupec mezera={2}>
        <ul className="list">{moje.slice(0, pocet).map(radek)}</ul>
        {zbyva > 0 && nahled && <ADalsich n={zbyva} />}
      </Sloupec>
      {vse && (
        <Modal open onClose={() => setVse(false)} size="lg" title={t('Moje uzávěrky')}
          subtitle={uzaverekPocet(t, moje.length)}>
          <ul className="list">{moje.map(radek)}</ul>
        </Modal>
      )}
      {detail != null && (
        <ClosingDetail id={detail} payDailyCash={vyplata} mazatVlastni
          onClose={() => setDetail(null)}
          onChanged={() => obnovDataWidgetu(URL_SEZNAM)} />
      )}
    </Widget>
  );
}

export const KOMPONENTY: Record<string, KomponentaWidgetu> = {
  'uzaverky.predavka': PredavkaWidget,
  'uzaverky.moje_uzaverka': MojeUzaverka,
  'uzaverky.chybejici': Chybejici,
  'uzaverky.ke_schvaleni': KeSchvaleni,
  'uzaverky.souhrn': Souhrn,
  'uzaverky.rozdil_kasy': RozdilPokladny,
  'uzaverky.trendy': Trendy,
  'uzaverky.mesic_v_cislech': MesicVCislech,
  'uzaverky.kalendar': Kalendar,
  'uzaverky.moje_historie': MojeHistorie,
};

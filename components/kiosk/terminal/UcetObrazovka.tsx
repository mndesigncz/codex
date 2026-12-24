'use client';

// Účet (celá obrazovka): nahoře stůl, hosté, čas a obsluha; vlevo kategorie jako pilulky, „Dnes nejvíc prodáno"
// a dlaždice (text napřed: název, cena „od", počet na účtu, barva kategorie; fotka jen když ji položka má); vpravo účet
// po chodech („1. chod · Odesláno", „2. chod · k odeslání"); dole inkoustová lišta s celkem a akcemi (Sleva, Rozdělit,
// Předúčet, Odeslat, Zaplatit). Klepnutí na dlaždici = +1, položka s povinnou volbou otevře výběr. Účet u stolu se
// zakládá až první položkou (žádné prázdné účty).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, SearchField, EmptyState } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT, type PrekladFn } from '@/lib/i18n/client';
import { useSmi } from '../../widgety/NavigaceKontext';
import {
  aktivniPolozky, dlazdice, sekceKProdeji, nazevUctu, novyPrazdnyUcet, potrebujeVyber, stavyStolu, otevreneUcty, minutOd, chodyUctu, kOdeslani,
  cenaDlazdice, polozkyPodleId, najdiPolozku, bezPolozky, chodyProOdeslani, VRATIT_ZPET_MS,
  type TPolozkaMenu, type TPolozka, type TUcet,
} from '@/lib/terminalKlient';
import { radekCelkem } from '@/lib/terminalUcet';
import type { TerminalSnap, terminalStore } from '@/lib/terminalStore';
import { useNow } from '../KioskShiftGate';
import { cisloBarvy, DLOUHY_STISK_MS } from './terminalUi';
import { VyberPolozkyOkno, RychlaUpravaOkno, RadekOkno, HosteOkno, PreducetOkno } from './OknaPolozky';
import { AkceUctuOkno, PresunOkno, KartaHostaOkno, operaceZPresunu, type ZadaniPresunu } from './OknaUctu';
import { SlevaOkno, type ZadaniSlevy } from './SlevaOkno';
import { VolnaPolozkaOkno, NasobekPanel, type ZadaniVolne } from './OknaProdej';
import { celeJmeno, useTrvani } from './PlanObrazovka';
import { InkoustovaLista, ListaTlacitko, PocetOdznak, KratkaNabidka, useNazevChodu } from './spolecne';
import { useTisk } from './Tisk';
import type { BonTisk } from '@/lib/terminalTisk';
import EetZnacka from './EetZnacka';

const OBLIBENE = -1;

export default function UcetObrazovka({ snap, by, store, uid, tableId, name, ucetExistuje, ucetOtevren, onUcetOtevren, onZpet, onPlatba, onJinyUcet }: {
  snap: TerminalSnap; by: number | null; store: typeof terminalStore; uid: string; tableId: number | null; name: string | null; ucetExistuje: boolean;
  /** Telefon: místo nabídky je vidět účet (od `sm` stojí vedle sebe a nic se nepřepíná). */
  ucetOtevren: boolean; onUcetOtevren: (otevreno: boolean) => void;
  onZpet: () => void; onPlatba: () => void; onJinyUcet: (uid: string) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const smi = useSmi();
  const now = useNow(30_000);
  const minuty = useTrvani();
  const chodNazev = useNazevChodu();
  const can = snap.stav!.can;
  const katalog = snap.katalog;

  const koncept = useMemo(() => novyPrazdnyUcet(uid, { tableId, tableName: snap.stav?.tables.find(s => s.id === tableId)?.name ?? null, name }), [uid, tableId, name, snap.stav]);
  const billZeStoru: TUcet = snap.ucty[uid] ?? koncept;
  // N54: odebrání už odeslané položky jde pár vteřin vrátit. Obrazovka hned ukazuje účet bez ní, operace odejde
  // až po uplynutí lhůty, nebo před další akcí s účtem a při odchodu z obrazovky. Vrácení tak nic neposílá.
  const [odebirano, setOdebirano] = useState<{ uid: string; popis: string } | null>(null);
  const odebiranoRef = useRef<{ uid: string; popis: string } | null>(null);
  const byRef = useRef(by); byRef.current = by;
  const dokonciOdebrani = useCallback(() => {
    const o = odebiranoRef.current;
    if (!o) return;
    odebiranoRef.current = null;
    setOdebirano(null);
    store.dispatch('item.update', { billUid: uid, itemUid: o.uid, void: true }, byRef.current);
  }, [store, uid]);
  useEffect(() => {
    if (!odebirano) return;
    const c = setTimeout(dokonciOdebrani, VRATIT_ZPET_MS);
    return () => clearTimeout(c);
  }, [odebirano, dokonciOdebrani]);
  useEffect(() => () => dokonciOdebrani(), [dokonciOdebrani]);
  const bill: TUcet = useMemo(() => bezPolozky(billZeStoru, odebirano?.uid, snap.stav?.settings.vatPayer === true), [billZeStoru, odebirano, snap.stav?.settings.vatPayer]);
  // Tisk bonu po odeslání (Nastavení › Pokladna): které řádky právě odešly, ať se dá bon vytisknout jedním klepnutím.
  const tisk = useTisk(snap, store);
  const [kTisku, setKTisku] = useState<{ uids: string[]; chod: string; v: string } | null>(null);
  useEffect(() => {
    if (!kTisku) return;
    const c = setTimeout(() => setKTisku(null), 12_000);
    return () => clearTimeout(c);
  }, [kTisku]);
  const radky = aktivniPolozky(bill);
  const chody = useMemo(() => chodyUctu(bill), [bill]);
  const sekce = useMemo(() => sekceKProdeji(katalog), [katalog]);
  const oblibene = useMemo(() => polozkyPodleId(katalog, katalog?.favorites ?? []), [katalog]);
  const top = useMemo(() => {
    const vse = polozkyPodleId(katalog, (katalog?.topToday ?? []).map(x => x.id));
    return vse.map(p => ({ p, qty: katalog?.topToday?.find(x => x.id === p.id)?.qty ?? 0 })).slice(0, 8);
  }, [katalog]);
  const [sekceId, setSekceId] = useState<number | null>(null);
  const [hledam, setHledam] = useState(false);
  const [dotaz, setDotaz] = useState('');
  const [chod, setChod] = useState<string>('1');
  const [vyber, setVyber] = useState<{ p: TPolozkaMenu; variantId: number | null } | null>(null);
  const [uprava, setUprava] = useState<TPolozkaMenu | null>(null);
  const [upravyRezim, setUpravyRezim] = useState(false);
  const [radek, setRadek] = useState<TPolozka | null>(null);
  const [akce, setAkce] = useState(false);
  const [karta, setKarta] = useState(false);
  const [hoste, setHoste] = useState(false);
  const [preducet, setPreducet] = useState(false);
  const [presun, setPresun] = useState<{ rezim: 'presun' | 'rozdel'; predvybrano: string | null } | null>(null);
  const aktivniSekce = sekceId === OBLIBENE && oblibene.length ? OBLIBENE : sekceId != null && sekce.some(s => s.id === sekceId) ? sekceId : (sekce[0]?.id ?? null);

  // Účet, který zmizel (zaplacený jinde, přesunutý celý): zpět. Koncept bez položek nezmizí nikdy.
  const bylo = useRef(false);
  const odchazim = useRef(false);
  useEffect(() => {
    if (ucetExistuje) bylo.current = true;
    else if (bylo.current && !odchazim.current) { odchazim.current = true; onZpet(); }
  }, [ucetExistuje, onZpet]);

  const naUcte = useMemo(() => {
    const m = new Map<number, number>();
    for (const r of radky) if (r.menuItemId != null) m.set(r.menuItemId, (m.get(r.menuItemId) ?? 0) + r.qty);
    return m;
  }, [radky]);
  const poSekcich = useMemo(() => {
    const m = new Map<number, number>();
    for (const s of sekce) m.set(s.id, s.items.reduce((a, i) => a + (naUcte.get(i.id) ?? 0), 0));
    return m;
  }, [sekce, naUcte]);
  const barvaSekce = useMemo(() => {
    const m = new Map<number, number | null>();
    sekce.forEach((s, i) => s.items.forEach(p => m.set(p.id, cisloBarvy(i, p.color))));
    return m;
  }, [sekce]);
  const skupiny = useMemo(() => {
    if (!dotaz && aktivniSekce === OBLIBENE) return [{ sekce: { id: OBLIBENE, title: t('Oblíbené'), position: -1, items: oblibene }, polozky: oblibene }];
    return dlazdice(katalog, aktivniSekce, dotaz);
  }, [katalog, aktivniSekce, dotaz, oblibene]); // eslint-disable-line react-hooks/exhaustive-deps
  const koncept0 = { tableId, name };

  // Násobení množství: „×“ + číslo, další klepnutí na dlaždici přidá tolik kusů (jednorázově).
  const [nasobek, setNasobek] = useState(0);
  const [nasobekOtevreny, setNasobekOtevreny] = useState(false);
  const [volna, setVolna] = useState<{ navrh: string } | null>(null);
  const [slevaCil, setSlevaCil] = useState<{ druh: 'ucet' } | { druh: 'radek'; uid: string } | null>(null);
  const pocetKs = nasobek > 1 ? nasobek : 1;
  const konecNasobku = () => { if (nasobek > 0) { setNasobek(0); setNasobekOtevreny(false); } };

  const pridej = useCallback((p: TPolozkaMenu, v: { variantId: number | null; modifierIds: number[]; note: string | null }, qty = 1) => {
    store.pridej(by, uid, { menuItemId: p.id, variantId: v.variantId, modifierIds: v.modifierIds, note: v.note, qty, course: chod }, koncept0);
  }, [store, by, uid, tableId, name, chod]); // eslint-disable-line react-hooks/exhaustive-deps

  const klepnuti = (p: TPolozkaMenu, variantId: number | null = null) => {
    if (upravyRezim) { setUprava(p); return; }
    if (p.soldOut) { store.hlaska(t('{nazev} je vyprodané.', { nazev: p.name }), 'bad'); return; }
    if (!can.sell) { store.hlaska(t('Na tomhle tabletu nemáš oprávnění prodávat.'), 'bad'); return; }
    // Varianta jako dlaždice: velikost je vybraná, okno jen když je ještě povinný příplatek.
    if (variantId != null && !p.modifierGroups.some(g => g.min > 0)) { pridej(p, { variantId, modifierIds: [], note: null }, pocetKs); konecNasobku(); return; }
    if (potrebujeVyber(p)) { setVyber({ p, variantId }); return; }
    pridej(p, { variantId: null, modifierIds: [], note: null }, pocetKs);
    konecNasobku();
  };

  const qty = (r: TPolozka, nove: number) => store.dispatch('item.update', { billUid: uid, itemUid: r.uid, qty: Math.min(99, Math.max(1, Math.round(nove))) }, by);
  // Odebrání nezaplacené položky je oprava, ne storno: bez důvodu a bez zvláštního oprávnění.
  const odeber = (r: TPolozka) => {
    if (!can.sell) { store.hlaska(t('Na tomhle tabletu nemáš oprávnění prodávat.'), 'bad'); return; }
    dokonciOdebrani();
    // Odeslanou položku už dělá bar nebo kuchyň: žádné potvrzení navíc, ale pár vteřin na „Vrátit zpět“.
    if (r.sentAt) {
      const o = { uid: r.uid, popis: `${r.partCount ? `1/${r.partCount}` : `${Math.round(r.qty * 1000) / 1000}×`} ${r.name}` };
      odebiranoRef.current = o; setOdebirano(o);
      return;
    }
    store.dispatch('item.update', { billUid: uid, itemUid: r.uid, void: true }, by);
  };
  const vratOdebrani = () => { odebiranoRef.current = null; setOdebirano(null); };

  const pouzijSlevu = (z: ZadaniSlevy) => {
    const cil = slevaCil;
    if (!cil) return;
    if (cil.druh === 'ucet') store.dispatch('bill.update', { billUid: uid, discountPct: z.pct, discountAmount: z.castka }, by);
    else {
      const r = radky.find(x => x.uid === cil.uid);
      if (r) store.dispatch('item.update', { billUid: uid, itemUid: r.uid, discountPct: z.pct }, by);
    }
  };
  const pridejVolnou = (z: ZadaniVolne) => {
    store.pridejVolnou(by, uid, { name: z.name, price: z.price, qty: pocetKs, saveToMenu: z.saveToMenu, sectionId: z.sectionId ?? (z.saveToMenu && aktivniSekce !== OBLIBENE ? aktivniSekce : null), course: chod }, koncept0);
    konecNasobku();
  };

  const stoly = useMemo(() => stavyStolu(snap.stav?.tables ?? [], snap.ucty), [snap.stav, snap.ucty]);
  const ostatni = useMemo(() => otevreneUcty(snap.ucty).filter(u => u.uid !== uid), [snap.ucty, uid]);

  const potvrdPresun = (z: ZadaniPresunu) => {
    setPresun(null); setRadek(null);
    dokonciOdebrani();
    // Celý účet na jiný otevřený účet = sloučení (F7), jde přímo na server.
    if (z.rezim === 'presun' && z.celyUcet && z.cil.druh === 'ucet') {
      const cil = z.cil.uid;
      odchazim.current = true;
      void store.sloucit(cil, uid).then(ok => { if (ok) onJinyUcet(cil); else odchazim.current = false; });
      return;
    }
    const o = operaceZPresunu(bill, z);
    store.dispatch(o.druh, o.telo, by);
    // Po rozdělení se otevře nový účet (obsluha ho většinou hned platí).
    if (o.druh === 'bill.split' && o.novyUid) onJinyUcet(o.novyUid);
  };

  const radekAktualni = radek ? radky.find(r => r.uid === radek.uid) ?? null : null;
  const obsazeno = radky.length > 0;
  const slevaRadek = slevaCil?.druh === 'radek' ? radky.find(r => r.uid === slevaCil.uid) ?? null : null;
  const ceka = kOdeslani(bill);
  // „Odeslat": nejdřív 1. chod (+ s sebou); když je odeslaný, další čekající chod.
  const dalsiChod = chody.find(c => c.kOdeslani > 0)?.chod ?? null;
  const odesliChod = (c: string) => {
    dokonciOdebrani();
    const course = c === '1' || c === 'takeaway' ? undefined : c;
    const posilane = aktivniPolozky(bill).filter(i => i.sentAt == null && chodyProOdeslani(course).includes(i.course ?? '1'));
    store.odesliNaStanice(by, uid, course);
    // S nabídkou tisku nese zprávu „Odesláno“ pruh nad lištou (s tlačítkem), jinak běžná hláška.
    if (snap.stav?.settings.bonPrint && posilane.length) setKTisku({ uids: posilane.map(i => i.uid), chod: c, v: new Date().toISOString() });
    else store.hlaska(t('Odesláno: {chod}', { chod: chodNazev(c) }), 'ok');
  };
  const odeslat = () => { if (dalsiChod) odesliChod(dalsiChod); };
  // Bony k tisku z právě odeslaných řádků: po potvrzení serverem jeden na stanici, do té doby (bez internetu) jeden společný.
  const vytiskniBony = () => {
    if (!kTisku) return;
    const polozky = bill.items.filter(i => kTisku.uids.includes(i.uid));
    const poStanici = new Map<string, TPolozka[]>();
    for (const i of polozky) { const k = i.bon?.stationName ?? ''; poStanici.set(k, [...(poStanici.get(k) ?? []), i]); }
    const bony: BonTisk[] = [...poStanici.entries()].map(([stanice, radkyBonu]) => ({
      kde: celeJmeno(titul, t), stanice: stanice || null, chod: chodNazev(kTisku.chod), odeslano: radkyBonu[0]?.sentAt ?? kTisku.v,
      obsluha: bill.waiterName ?? bill.openedByName ?? null, pasmo: snap.stav?.settings.timeZone ?? null,
      polozky: radkyBonu.map(i => ({ nazev: i.name, mnozstvi: i.qty, priplatky: i.modifiers.map(m => m.name), poznamka: i.note ?? null, storno: i.status === 'void' })),
    }));
    void tisk.bony(bony);
  };
  const titul = nazevUctu(bill, t('Rychlý účet'));
  const pocetHostu = bill.guests ?? null;

  // Dvakrát v rozvržení (telefon × tablet), vidět je vždy jen jedno.
  const pasNejvic = top.length > 0 ? (
      <div className="flex items-center gap-2 min-w-0 max-sm:flex-col max-sm:items-stretch max-sm:gap-1.5">
        <p className="t-label shrink-0 w-[92px] max-sm:w-auto leading-tight">{t('Dnes nejvíc prodáno')}</p>
        <ul className="flex gap-2 overflow-x-auto scrollbar-none min-w-0">
          {top.map(({ p, qty: kusu }) => (
            <li key={p.id} className="shrink-0">
              <button type="button" onClick={() => klepnuti(p)} disabled={p.soldOut} aria-label={t('{nazev}, dnes {n}×', { nazev: p.name, n: kusu })}
                className="h-11 rounded-full bg-[var(--surface)] border border-[var(--surface-line)] pl-3 pr-1.5 inline-flex items-center gap-2 font-semibold transition active:scale-[0.97] hover:bg-black/[0.03] disabled:opacity-45">
                <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${barvaSekce.get(p.id) ? `cat-dot-${barvaSekce.get(p.id)}` : 'bg-black/30'}`} />
                <span className="whitespace-nowrap">{p.name}</span>
                <span className="h-8 min-w-8 px-2 rounded-full bg-black/[0.06] text-sm font-bold grid place-items-center tabular-nums">{kusu}×</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
  ) : null;
  const prepinacChodu = (
    <div role="radiogroup" aria-label={t('Chod pro nové položky')} className="grid grid-cols-4 max-sm:grid-cols-[1fr_1fr_1fr_auto] gap-1 max-[359px]:gap-0 rounded-full bg-black/[0.05] p-1">
      {(['1', '2', '3', 'takeaway'] as const).map(c => (
        <button key={c} type="button" role="radio" aria-checked={chod === c} onClick={() => setChod(c)}
          className={`h-11 rounded-full max-sm:px-2 max-[359px]:px-1 text-[15px] max-[359px]:text-[13px] font-semibold leading-tight whitespace-nowrap transition ${chod === c ? 'bg-[var(--surface)] shadow-[shadow:var(--shadow-card)] text-[#16181A]' : 'text-black/65'}`}>
          {c === 'takeaway' ? t('S sebou') : t('{n}. chod', { n: c })}
        </button>
      ))}
    </div>
  );

  const podtitul = [
    pocetHostu != null ? t('{n, plural, one {# host} few {# hosté} other {# hostů}}', { n: pocetHostu }) : t('Přidat hosty'),
    obsazeno ? minuty(minutOd(bill.openedAt, now)) : '',
    bill.waiterName ?? bill.openedByName ?? '',
  ].filter(Boolean).join(' · ');

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 max-sm:gap-2.5">
      {/* Telefon: jeden řádek. Hosté, čas a obsluha jsou pod jménem stolu, ostatní akce v pohledu účtu. */}
      <header className="sm:hidden flex items-center gap-1.5">
        <Button variant="secondary" icon="chevronLeft" iconOnly aria-label={ucetOtevren ? t('Zpět na nabídku') : t('Zpět na plán')} onClick={() => (ucetOtevren ? onUcetOtevren(false) : onZpet())} />
        <button type="button" onClick={() => setHoste(true)} className="flex-1 min-w-0 min-h-11 px-1.5 text-left rounded-[var(--r-sm)] active:bg-black/[0.05]">
          <span className="block text-xl leading-tight font-bold tracking-tight truncate">{celeJmeno(titul, t)}</span>
          <span className="block text-[14px] leading-tight text-black/60 truncate tabular-nums">{podtitul}</span>
        </button>
        <EetZnacka eet={snap.stav?.eet} />
        {!ucetOtevren && <Button variant="secondary" icon="search" iconOnly aria-label={t('Hledat')} aria-pressed={hledam} onClick={() => { setHledam(h => !h); setDotaz(''); }} />}
        <Button variant="secondary" icon="more" iconOnly onClick={() => setAkce(true)} disabled={!obsazeno && bill.id == null} aria-label={t('Další akce účtu')} />
      </header>
      <header className="flex items-center gap-2 flex-wrap max-sm:hidden">
        <Button variant="secondary" icon="chevronLeft" onClick={onZpet}>{t('Plán', undefined, 'stoly')}</Button>
        <h2 className="text-[26px] font-bold tracking-tight truncate max-w-[34%] ml-1">{celeJmeno(titul, t)}</h2>
        <button type="button" onClick={() => setHoste(true)} className="chip chip-muted !h-11 !px-3.5 !text-[15px] gap-1.5" aria-label={t('Počet hostů')}>
          <Icon name="users" size={16} />{pocetHostu != null ? t('{n, plural, one {# host} few {# hosté} other {# hostů}}', { n: pocetHostu }) : t('Hosté')}
        </button>
        {obsazeno && <span className="chip chip-muted !h-11 !px-3.5 !text-[15px] gap-1.5 tabular-nums"><Icon name="clock" size={16} />{minuty(minutOd(bill.openedAt, now))}</span>}
        {(bill.waiterName || bill.openedByName) && <span className="chip chip-muted !h-11 !px-3.5 !text-[15px] gap-1.5"><Icon name="user" size={16} />{bill.waiterName ?? bill.openedByName}</span>}
        {bill.customerId != null && <span className="chip chip-ok !h-11 !px-3.5 !text-[15px]">{t('Host s kartou')}</span>}
        <div className="flex-1" />
        <EetZnacka eet={snap.stav?.eet} />
        <Button variant="secondary" icon="search" aria-pressed={hledam} onClick={() => { setHledam(h => !h); setDotaz(''); }}>{t('Hledat')}</Button>
        <Button variant="secondary" icon="swap" disabled={!obsazeno || !can.move} onClick={() => setPresun({ rezim: 'presun', predvybrano: null })}>{t('Přesunout')}</Button>
        <Button variant="secondary" icon="more" iconOnly onClick={() => setAkce(true)} disabled={!obsazeno && bill.id == null} aria-label={t('Další akce účtu')} />
      </header>

      <div className="flex-1 min-h-0 flex flex-col sm:flex-row gap-3">
        {/* Katalog */}
        <div className={`flex-1 min-w-0 min-h-0 flex flex-col gap-3 max-sm:gap-2.5 ${ucetOtevren ? 'max-sm:hidden' : ''}`}>
          {hledam ? (
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0"><SearchField value={dotaz} onChange={setDotaz} autoFocus placeholder={t('Hledat v nabídce')} ariaLabel={t('Hledat v nabídce')} /></div>
              <Button variant="secondary" onClick={() => { setHledam(false); setDotaz(''); }}>{t('Zavřít')}</Button>
            </div>
          ) : (
            <nav aria-label={t('Kategorie')} className="flex gap-2 overflow-x-auto scrollbar-none pb-0.5 -mb-0.5 max-sm:shrink-0 max-sm:-mx-3 max-sm:px-3">
              {oblibene.length > 0 && (
                <KategoriePilulka aktivni={aktivniSekce === OBLIBENE} onClick={() => setSekceId(OBLIBENE)} pocet={0}>
                  <Icon name="star" size={18} className="shrink-0" />{t('Oblíbené')}
                </KategoriePilulka>
              )}
              {sekce.map((s, i) => {
                const c = cisloBarvy(i);
                return (
                  <KategoriePilulka key={s.id} aktivni={s.id === aktivniSekce} onClick={() => setSekceId(s.id)} pocet={poSekcich.get(s.id) ?? 0}>
                    <span aria-hidden className={`h-3 w-3 shrink-0 rounded-full ${c ? `cat-dot-${c}` : 'bg-black/30'}`} />{s.title}
                  </KategoriePilulka>
                );
              })}
            </nav>
          )}

          {!hledam && <div className="max-sm:hidden">{pasNejvic}</div>}

          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain -mr-1 pr-1 max-sm:-mr-3 max-sm:pr-3 max-sm:pt-2.5 max-sm:-mt-2.5 pb-1 space-y-4">
            {!hledam && <div className="sm:hidden">{pasNejvic}</div>}
            {upravyRezim && <p className="note note-info" role="status">{t('Klepni na dlaždici, kterou chceš upravit (cena, vyprodáno, oblíbená).')}</p>}
            {nasobek > 1 && !nasobekOtevreny && <p className="note note-ok" role="status">{t('Další klepnutí přidá {n} kusů.', { n: nasobek })}</p>}
            {!katalog || sekce.length === 0 ? (
              <div className="space-y-3">
                <EmptyState icon="menu" title={t('Nabídka je prázdná')} hint={t('Položky se přidávají v menu podniku. Dokud tu nejsou, jde prodávat volnou položkou.')} />
                {can.sell && <VolnaDlazdice onKlep={() => setVolna({ navrh: '' })} />}
              </div>
            ) : skupiny.length === 0 ? (
              <div className="space-y-3">
                <EmptyState icon="search" title={t('Nic jsme nenašli')} hint={t('Zkus kratší název.')} />
                {can.sell && dotaz.trim() && (
                  <Button variant="secondary" size="lg" icon="plus" className="w-full" onClick={() => setVolna({ navrh: dotaz.trim() })}>{t('Přidat „{nazev}“ jako volnou položku', { nazev: dotaz.trim() })}</Button>
                )}
              </div>
            ) : skupiny.map(g => (
              <section key={g.sekce.id} aria-label={g.sekce.title}>
                {dotaz && <p className="t-label mb-2">{g.sekce.title}</p>}
                <ul className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(156px,1fr))] content-start max-sm:grid-cols-2">
                  {g.polozky.flatMap((p): { p: TPolozkaMenu; v: TPolozkaMenu['variants'][number] | null }[] => (p.variantsAsTiles && p.variants.length > 1 ? p.variants.map(v => ({ p, v })) : [{ p, v: null }])).map(({ p, v }) => (
                    <li key={`${p.id}-${v?.id ?? 0}`}>
                      <Dlazdice p={p} varianta={v} barva={barvaSekce.get(p.id) ?? null} pocet={v ? radky.filter(r => r.menuItemId === p.id && r.variantId === v.id).reduce((a, r) => a + r.qty, 0) : (naUcte.get(p.id) ?? 0)}
                        onKlep={() => klepnuti(p, v?.id ?? null)} onDlouhy={can.prices || can.soldOut || can.sell ? () => setUprava(p) : undefined} />
                    </li>
                  ))}
                  {!dotaz && can.sell && aktivniSekce !== OBLIBENE && <li><VolnaDlazdice onKlep={() => setVolna({ navrh: '' })} /></li>}
                </ul>
              </section>
            ))}
          </div>
          <div className="relative flex items-center gap-2">
            <Button className="shrink-0" variant={nasobek > 1 ? 'primary' : 'secondary'} aria-expanded={nasobekOtevreny} onClick={() => { if (nasobek > 1 && !nasobekOtevreny) setNasobek(0); else setNasobekOtevreny(o => !o); }}
              aria-label={nasobek > 1 ? t('Násobení: {n} kusů, zrušit', { n: nasobek }) : t('Násobení množství')}>
              <span aria-hidden className="text-xl leading-none">×</span>{nasobek > 1 ? <span className="tabular-nums">{nasobek}</span> : <span className="max-sm:hidden">{t('Kusů')}</span>}
            </Button>
            {nasobekOtevreny && <div className="absolute left-0 bottom-full mb-2 z-20"><NasobekPanel hodnota={nasobek} onZmena={setNasobek} onZavrit={() => setNasobekOtevreny(false)} /></div>}
            {/* Telefon: chod po ruce pod dlaždicemi; úprava dlaždice je tam podržením, vlastní tlačítko má tablet. */}
            <div className="sm:hidden flex-1 min-w-0">{prepinacChodu}</div>
            {(can.prices || can.soldOut || can.sell) && (
              <Button className="max-sm:hidden" variant={upravyRezim ? 'primary' : 'secondary'} icon="pencil" aria-pressed={upravyRezim} onClick={() => setUpravyRezim(u => !u)}>{upravyRezim ? t('Hotovo') : t('Upravit dlaždice')}</Button>
            )}
          </div>
        </div>

        {/* Účet */}
        <aside aria-label={t('Účet')} className={`card w-full sm:w-[300px] min-[1000px]:w-[380px] max-sm:flex-1 sm:shrink-0 min-h-0 flex flex-col !p-0 overflow-hidden ${ucetOtevren ? '' : 'max-sm:hidden'}`}>
          <div className="px-4 pt-4 pb-3 flex items-baseline justify-between gap-2">
            <h3 className="t-section">{t('Účet')}</h3>
            {obsazeno && <p className="text-sm text-black/60 tabular-nums">{t('{n, plural, one {# položka} few {# položky} other {# položek}}', { n: radky.length })}{chody.length > 1 ? ` · ${t('{n, plural, one {# chod} few {# chody} other {# chodů}}', { n: chody.length })}` : ''}</p>}
          </div>
          <div className="px-4 pb-3 max-sm:hidden">
            <p className="text-sm text-black/60 mb-1.5">{t('Přidávat do')}</p>
            {prepinacChodu}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2">
            {!obsazeno ? (
              <div className="h-full min-h-40 grid place-items-center p-6 text-center text-black/55">
                <div><Icon name="cart" size={30} className="mx-auto mb-2 opacity-60" /><p className="text-pretty">{t('Klepni na dlaždici — položka se přidá na účet.')}</p></div>
              </div>
            ) : chody.map(c => (
              <section key={c.chod} aria-label={chodNazev(c.chod)} className="mb-2">
                <div className={`mx-1 mb-1 rounded-full px-3 min-h-11 flex items-center justify-between gap-2 ${c.odeslano ? 'bg-[var(--ok-bg)] text-[var(--ok-ink)]' : 'bg-[var(--wait-bg)] text-[var(--wait-ink)]'}`}>
                  <span className="font-semibold">{chodNazev(c.chod)}</span>
                  {c.odeslano ? (
                    <span className="text-sm font-semibold inline-flex items-center gap-1"><Icon name="check" size={14} />{t('Odesláno {cas}', { cas: casHHMM(c.odeslanoV) })}</span>
                  ) : c.kOdeslani < c.polozky.length || c.chod === '1' || c.chod === 'takeaway' ? (
                    <span className="text-sm font-semibold">{t('k odeslání')}</span>
                  ) : (
                    <button type="button" onClick={() => odesliChod(c.chod)}
                      className="h-9 -mr-1.5 rounded-full bg-[var(--surface)] px-3 text-sm font-semibold text-[#16181A] tap-target inline-flex items-center gap-1.5">
                      <Icon name="send" size={14} />{t('Odeslat')}
                    </button>
                  )}
                </div>
                <ul>
                  {c.polozky.map(r => (
                    <li key={r.uid}>
                      <button type="button" onClick={() => setRadek(r)} aria-label={`${r.name} · ${price(r.lineTotal)}`}
                        className="w-full min-h-[56px] rounded-[var(--r-md)] px-2 py-1.5 flex items-center gap-2 text-left hover:bg-black/[0.03] active:bg-black/[0.05]">
                        <span className="w-9 shrink-0 text-black/60 tabular-nums text-[15px]">{r.partCount ? `1/${r.partCount}` : `${Math.round(r.qty * 1000) / 1000}×`}</span>
                        <span className="flex-1 min-w-0">
                          <span className="block font-semibold leading-tight line-clamp-2 text-pretty">{r.name}</span>
                          {metaRadku(r, t) && <span className="block text-sm text-black/60 leading-tight truncate">{metaRadku(r, t)}</span>}
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums whitespace-nowrap">{price(r.lineTotal)}</span>
                        {r.sentAt ? <Icon name="check" size={16} className="shrink-0 text-[var(--ok-ink)]" aria-label={t('Odesláno')} />
                          : <span className="h-2.5 w-2.5 mx-[3px] shrink-0 rounded-full bg-[var(--wait-ink)]" aria-label={t('Čeká na odeslání')} />}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <div className="sm:hidden px-3 pb-3">
            <Button variant="secondary" icon="plus" className="w-full" onClick={() => onUcetOtevren(false)}>{t('Přidat položky')}</Button>
          </div>
          {bill.summary.sleva > 0 && (
            <dl className="border-t border-[var(--surface-line)] px-4 py-2.5 space-y-0.5 tabular-nums text-[15px]">
              <div className="flex justify-between"><dt className="text-black/60">{t('Mezisoučet')}</dt><dd>{price(bill.summary.mezisoucet)}</dd></div>
              <div className="flex justify-between"><dt className="text-black/60">{t('Sleva')}</dt><dd>−{price(bill.summary.sleva)}</dd></div>
            </dl>
          )}
          {/* Telefon: akce celého účtu se štítky — v liště dole by se vešly jen jako čtyři ikony bez jména. */}
          <div className="sm:hidden border-t border-[var(--surface-line)] p-2 grid grid-cols-4 gap-1">
            <AkceUctu icon="tag" disabled={!obsazeno || !can.discount} onClick={() => setSlevaCil({ druh: 'ucet' })}>{t('Sleva')}</AkceUctu>
            <AkceUctu icon="users" disabled={!obsazeno || !can.move} onClick={() => setPresun({ rezim: 'rozdel', predvybrano: null })}>{t('Rozdělit')}</AkceUctu>
            <AkceUctu icon="swap" disabled={!obsazeno || !can.move} onClick={() => setPresun({ rezim: 'presun', predvybrano: null })}>{t('Přesunout')}</AkceUctu>
            <AkceUctu icon="receipt" disabled={!obsazeno} onClick={() => { setPreducet(true); store.oznacPreducet(uid); }}>{t('Předúčet')}</AkceUctu>
          </div>
        </aside>
      </div>

      {odebirano ? (
        <KratkaNabidka icon="trash" text={t('Odebráno: {polozka}', { polozka: odebirano.popis })} akce={t('Vrátit zpět')} akceIcon="undo"
          onAkce={vratOdebrani} onZavrit={dokonciOdebrani} zavritLabel={t('Zavřít')} />
      ) : kTisku ? (
        <KratkaNabidka icon="send" text={t('Odesláno: {chod}', { chod: chodNazev(kTisku.chod) })} akce={t('Vytisknout bon')} akceIcon="print" cekam={tisk.tisknu}
          onAkce={vytiskniBony} onZavrit={() => setKTisku(null)} zavritLabel={t('Zavřít')} />
      ) : null}
      <InkoustovaLista label={t('Akce účtu')}>
        {/* Telefon: částka je tlačítko, které přepíná nabídku a účet. */}
        <button type="button" onClick={() => onUcetOtevren(!ucetOtevren)} aria-expanded={ucetOtevren} aria-label={ucetOtevren ? t('Zpět na nabídku') : t('Zobrazit účet')}
          className="sm:hidden flex-1 min-w-0 min-h-[52px] rounded-[var(--r-md)] px-2 text-left transition active:bg-white/10">
          <span className="flex items-center gap-1 text-[14px] text-white/70 leading-tight whitespace-nowrap">
            <Icon name={ucetOtevren ? 'chevronDown' : 'chevronUp'} size={16} className="shrink-0" />
            <span className="truncate">{obsazeno ? t('{n, plural, one {# položka} few {# položky} other {# položek}}', { n: radky.length }) : t('Účet')}</span>
          </span>
          <span className="block text-2xl max-[359px]:text-lg font-bold tabular-nums tracking-tight leading-tight whitespace-nowrap">{price(bill.summary.total)}</span>
        </button>
        <div className="px-2 min-w-0 mr-auto max-sm:hidden">
          <p className="text-sm text-white/65 leading-tight">{t('Celkem')}</p>
          <p className="text-[28px] font-bold tabular-nums tracking-tight leading-tight whitespace-nowrap">{price(bill.summary.total)}</p>
        </div>
        <ListaTlacitko icon="tag" disabled={!obsazeno || !can.discount} onClick={() => setSlevaCil({ druh: 'ucet' })} label={t('Sleva')} className="max-sm:hidden"><span className="max-[1099px]:sr-only">{t('Sleva')}</span></ListaTlacitko>
        <ListaTlacitko icon="users" disabled={!obsazeno || !can.move} onClick={() => setPresun({ rezim: 'rozdel', predvybrano: null })} label={t('Rozdělit')} className="max-sm:hidden"><span className="max-[1099px]:sr-only">{t('Rozdělit')}</span></ListaTlacitko>
        <ListaTlacitko icon="receipt" disabled={!obsazeno} onClick={() => { setPreducet(true); store.oznacPreducet(uid); }} label={t('Předúčet')} className="max-sm:hidden"><span className="max-[1099px]:sr-only">{t('Předúčet')}</span></ListaTlacitko>
        <ListaTlacitko icon="send" disabled={!ceka} pocet={ceka} onClick={odeslat} className={`max-sm:!px-3.5 max-[359px]:!px-2.5 ${ceka ? '' : 'max-sm:hidden'}`}><span className="max-sm:sr-only">{t('Odeslat')}</span></ListaTlacitko>
        <ListaTlacitko hlavni icon="coins" disabled={!obsazeno || !can.sell} onClick={onPlatba} className="max-sm:!px-4 max-[359px]:!px-3.5 max-[359px]:[&>svg]:hidden">{t('Zaplatit')}</ListaTlacitko>
      </InkoustovaLista>

      <VyberPolozkyOkno polozka={vyber?.p ?? null} predvybrano={vyber?.variantId ?? null} onClose={() => setVyber(null)}
        onPridat={v => { if (vyber) { pridej(vyber.p, v, v.qty * pocetKs); konecNasobku(); } }} />
      <RychlaUpravaOkno polozka={uprava ? najdiPolozku(katalog, uprava.id) ?? uprava : null} can={can} onClose={() => setUprava(null)} onUloz={(id, z) => store.upravDlazdici(id, z)} />
      <VolnaPolozkaOkno open={!!volna} navrh={volna?.navrh ?? ''} sekce={sekce} vychoziSekce={aktivniSekce === OBLIBENE ? null : aktivniSekce} smiDoMenu={katalog?.canAddToMenu === true} onClose={() => setVolna(null)} onPridat={pridejVolnou} />
      <SlevaOkno open={!!slevaCil && (slevaCil.druh === 'ucet' || !!slevaRadek)} cil={slevaCil?.druh ?? 'ucet'}
        nazev={slevaRadek ? slevaRadek.name : titul}
        zaklad={slevaRadek ? radekCelkem({ ...slevaRadek, discountPct: null }) : bill.summary.mezisoucet}
        pct={slevaRadek ? slevaRadek.discountPct : bill.discountPct} castka={slevaRadek ? null : bill.discountAmount}
        onClose={() => setSlevaCil(null)} onPouzit={pouzijSlevu} />
      <RadekOkno radek={radekAktualni} can={can} hoste={pocetHostu} onClose={() => setRadek(null)} akce={{
        onQty: q => radekAktualni && qty(radekAktualni, q),
        onOdeber: () => radekAktualni && odeber(radekAktualni),
        onPoznamka: n => radekAktualni && store.dispatch('item.update', { billUid: uid, itemUid: radekAktualni.uid, note: n }, by),
        onChod: c => radekAktualni && store.dispatch('item.update', { billUid: uid, itemUid: radekAktualni.uid, course: c }, by),
        onRozdelit: n => { if (radekAktualni) { store.rozdelPolozku(by, uid, radekAktualni.uid, n); store.hlaska(t('Položka je rozdělená, dílů: {n}. Každý jde zaplatit zvlášť.', { n }), 'ok'); } },
        onSleva: () => { if (radekAktualni) { setSlevaCil({ druh: 'radek', uid: radekAktualni.uid }); setRadek(null); } },
        onZdarma: z => radekAktualni && store.dispatch('item.update', { billUid: uid, itemUid: radekAktualni.uid, discountPct: z ? 100 : null }, by),
        onPresun: () => { if (radekAktualni) { setPresun({ rezim: 'presun', predvybrano: radekAktualni.uid }); setRadek(null); } },
      }} />
      <HosteOkno open={hoste} hodnota={pocetHostu} onClose={() => setHoste(false)} onVyber={n => store.upravUcet(by, uid, { guests: n }, { ...koncept0, guests: n })} />
      <PreducetOkno bill={preducet ? bill : null} onClose={() => setPreducet(false)} onZaplatit={() => { setPreducet(false); onPlatba(); }} />
      <AkceUctuOkno bill={akce ? bill : null} can={can} smiKartu={smi('vernost.karta')} onClose={() => setAkce(false)}
        onPrejmenuj={j => store.upravUcet(by, uid, { name: j }, koncept0)}
        onStornoUctu={d => { dokonciOdebrani(); store.dispatch('bill.update', { billUid: uid, void: true, ...(d ? { reason: d } : {}) }, by); odchazim.current = true; onZpet(); }}
        onKarta={() => setKarta(true)} />
      <KartaHostaOkno open={karta} bill={bill} onClose={() => setKarta(false)} onPrirad={id => store.dispatch('bill.update', { billUid: uid, customerId: id }, by)} />
      <PresunOkno bill={presun ? bill : null} rezim={presun?.rezim ?? 'presun'} predvybrano={presun?.predvybrano ?? null} stoly={stoly} ostatniUcty={ostatni} onClose={() => setPresun(null)} onPotvrdit={potvrdPresun} />
    </div>
  );
}

function casHHMM(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function metaRadku(r: TPolozka, t: PrekladFn): string {
  return [
    r.source === 'guest' ? t('Z aplikace') : '',
    r.partCount ? t('díl {a}/{b}', { a: r.partNo ?? 1, b: r.partCount }) : '',
    r.modifiers.length ? `+ ${r.modifiers.map(m => m.name).join(', ')}` : '',
    r.note ? `„${r.note}“` : '',
    (r.discountPct ?? 0) >= 100 ? t('Zdarma') : (r.discountPct ?? 0) > 0 ? t('Sleva {n} %', { n: r.discountPct }) : '',
  ].filter(Boolean).join(' · ');
}

function KategoriePilulka({ aktivni, onClick, pocet, children }: { aktivni: boolean; onClick: () => void; pocet: number; children: React.ReactNode }) {
  return (
    <button type="button" aria-current={aktivni ? 'true' : undefined} onClick={onClick}
      className={`shrink-0 min-h-[52px] rounded-full pl-4 pr-3 inline-flex items-center gap-2 text-base font-semibold transition active:scale-[0.97] ${aktivni ? 'seg-on' : 'bg-[var(--surface)] border border-[var(--surface-line)] hover:bg-black/[0.03]'} ${pocet ? '' : 'pr-5'}`}>
      {children}
      {pocet > 0 && <span className={`min-w-6 h-6 px-1.5 rounded-full text-sm font-bold grid place-items-center tabular-nums ${aktivni ? 'bg-[#C8F542] on-accent' : 'bg-[#16181A] text-white'}`}>{Math.round(pocet * 100) / 100}</span>}
    </button>
  );
}

/** Akce účtu na telefonu: ikona nad štítkem, čtyři vedle sebe. */
function AkceUctu({ icon, children, onClick, disabled }: { icon: string; children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className="min-w-0 min-h-[56px] rounded-[var(--r-md)] px-0.5 flex flex-col items-center justify-center gap-1 text-[14px] max-[359px]:text-[12.5px] leading-none font-semibold transition active:scale-[0.97] active:bg-black/[0.05] disabled:opacity-40">
      <Icon name={icon} size={20} className="shrink-0" />{children}
    </button>
  );
}

function VolnaDlazdice({ onKlep }: { onKlep: () => void }) {
  const t = useT('kiosk');
  return (
    <button type="button" onClick={onKlep}
      className="w-full h-full min-h-[96px] rounded-[var(--r-md)] border-2 border-dashed border-black/20 px-3 py-2 flex flex-col items-center justify-center gap-1 text-center font-semibold text-black/70 touch-manipulation transition active:scale-[0.97] hover:bg-black/[0.03]">
      <Icon name="plus" size={20} />
      <span className="leading-tight">{t('Volná položka')}</span>
    </button>
  );
}

/** Dlaždice položky: text napřed (název, cena „od"), barevná hrana kategorie, počet na účtu; fotka jen když ji položka má. */
function Dlazdice({ p, varianta, barva, pocet, onKlep, onDlouhy }: {
  p: TPolozkaMenu; varianta: { id: number; name: string; price: number } | null; barva: number | null; pocet: number; onKlep: () => void; onDlouhy?: () => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const spustil = useRef(false);
  const zrus = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const { od, cena } = varianta ? { od: false, cena: varianta.price } : cenaDlazdice(p);
  const nazev = varianta ? `${p.name} · ${varianta.name}` : p.name;
  const voleb = varianta ? 0 : p.variants.length;
  return (
    <button type="button" aria-label={`${nazev}${p.soldOut ? ` · ${t('Vyprodáno')}` : ''}`}
      onPointerDown={e => {
        spustil.current = false;
        if (!onDlouhy) return;
        start.current = { x: e.clientX, y: e.clientY };
        timer.current = setTimeout(() => { spustil.current = true; onDlouhy(); }, DLOUHY_STISK_MS);
      }}
      onPointerMove={e => { if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 12) zrus(); }}
      onPointerUp={zrus} onPointerCancel={zrus} onPointerLeave={zrus}
      onContextMenu={e => e.preventDefault()}
      onClick={() => { if (spustil.current) { spustil.current = false; return; } onKlep(); }}
      className={`relative w-full h-full min-h-[96px] rounded-[var(--r-md)] border bg-[var(--surface)] pl-4 pr-3 py-3 text-left flex flex-col justify-between gap-2 select-none touch-manipulation transition active:scale-[0.97] hover:bg-black/[0.02] ${pocet > 0 ? 'border-[#16181A] border-2 !pl-[15px] !py-[11px] !pr-[11px]' : 'border-[var(--surface-line)]'} ${p.soldOut ? 'opacity-50' : ''}`}>
      <span aria-hidden className={`absolute left-1.5 top-3 bottom-3 w-1 rounded-full ${barva ? `cat-dot-${barva}` : 'bg-black/15'}`} />
      <span className="flex items-start gap-2">
        <span className="flex-1 min-w-0 text-[17px] font-semibold leading-snug line-clamp-2 text-pretty">{nazev}</span>
        {p.imageUrl && !pocet && <img src={p.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded-[var(--r-sm)] object-cover" loading="lazy" />}
      </span>
      <span className="flex flex-wrap items-end justify-between gap-x-2 gap-y-1">
        <span className="tabular-nums text-black/60 text-[15px]">{od ? `${t('od')} ` : ''}<span className="text-[17px] font-bold text-[#16181A]">{price(cena)}</span></span>
        {p.soldOut ? <span className="chip chip-bad chip-sm">{t('Vyprodáno')}</span>
          : voleb > 1 ? <span className="text-sm text-black/55 tabular-nums inline-flex items-center gap-1" aria-label={t('Velikostí: {n}', { n: voleb })}><Icon name="grid" size={13} />{voleb}</span>
          : p.favorite ? <Icon name="star" size={15} className="text-black/40" aria-label={t('Oblíbená')} /> : null}
      </span>
      {pocet > 0 && <PocetOdznak n={pocet} label={t('Na účtu: {n}', { n: pocet })} className="absolute -top-2.5 -right-2 shadow-sm" />}
    </button>
  );
}

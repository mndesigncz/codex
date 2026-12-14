'use client';

// Účet: vlevo kategorie (sekce menu), uprostřed dlaždice s hledáním, vpravo účet s velkým „Zaplatit".
// Klepnutí na dlaždici = +1 (u položky s velikostí nebo povinným příplatkem se otevře výběr), dlouhý stisk
// = rychlá úprava ceny / vyprodáno. Účet u stolu se zakládá až první položkou (žádné prázdné účty).
import EetZnacka from './EetZnacka';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, SearchField, EmptyState } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { useSmi } from '../../widgety/NavigaceKontext';
import {
  aktivniPolozky, dlazdice, sekceKProdeji, nazevUctu, novyPrazdnyUcet, potrebujeVyber, stavyStolu, otevreneUcty, pocetKusu, minutOd,
  type TPolozkaMenu, type TPolozka, type TUcet,
} from '@/lib/terminalKlient';
import { jeCerstva } from '@/lib/terminalUcet';
import type { TerminalSnap, terminalStore, Zaplaceno } from '@/lib/terminalStore';
import { useNow } from '../KioskShiftGate';
import { barvaDlazdice, DLOUHY_STISK_MS } from './terminalUi';
import { Stepper } from './Stepper';
import { VyberPolozkyOkno, RychlaUpravaOkno, RadekOkno } from './OknaPolozky';
import { AkceUctuOkno, PresunOkno, KartaHostaOkno, operaceZPresunu, type ZadaniPresunu } from './OknaUctu';
import PlatbaOkno from './PlatbaOkno';
import { useTrvani } from './StolyObrazovka';

export default function UcetObrazovka({ snap, by, store, uid, tableId, name, ucetExistuje, onZpet, onZaplaceno, onJinyUcet }: {
  snap: TerminalSnap; by: number | null; store: typeof terminalStore; uid: string; tableId: number | null; name: string | null; ucetExistuje: boolean;
  onZpet: () => void; onZaplaceno: (uid: string) => void; onJinyUcet: (uid: string) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const smi = useSmi();
  const now = useNow(30_000);
  const minuty = useTrvani();
  const can = snap.stav!.can;
  const katalog = snap.katalog;

  const koncept = useMemo(() => novyPrazdnyUcet(uid, { tableId, tableName: snap.stav?.tables.find(s => s.id === tableId)?.name ?? null, name }), [uid, tableId, name, snap.stav]);
  const bill: TUcet = snap.ucty[uid] ?? koncept;
  const radky = aktivniPolozky(bill);
  const sekce = useMemo(() => sekceKProdeji(katalog), [katalog]);
  const [sekceId, setSekceId] = useState<number | null>(null);
  const [dotaz, setDotaz] = useState('');
  const [vyber, setVyber] = useState<TPolozkaMenu | null>(null);
  const [uprava, setUprava] = useState<TPolozkaMenu | null>(null);
  const [radek, setRadek] = useState<TPolozka | null>(null);
  const [akce, setAkce] = useState(false);
  const [karta, setKarta] = useState(false);
  const [presun, setPresun] = useState<{ rezim: 'presun' | 'rozdel'; predvybrano: string | null } | null>(null);
  const [platba, setPlatba] = useState(false);
  const aktivniSekce = sekceId != null && sekce.some(s => s.id === sekceId) ? sekceId : (sekce[0]?.id ?? null);

  // Účet, který zmizel (zaplacený jinde, přesunutý celý): zpět ke stolům. Koncept bez položek nezmizí nikdy.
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
  const skupiny = useMemo(() => dlazdice(katalog, aktivniSekce, dotaz), [katalog, aktivniSekce, dotaz]);
  const koncept0 = { tableId, name };

  const pridej = useCallback((p: TPolozkaMenu, v: { variantId: number | null; modifierIds: number[]; note: string | null }) => {
    store.pridej(by, uid, { menuItemId: p.id, variantId: v.variantId, modifierIds: v.modifierIds, note: v.note }, koncept0);
  }, [store, by, uid, tableId, name]); // eslint-disable-line react-hooks/exhaustive-deps

  const klepnuti = (p: TPolozkaMenu) => {
    if (p.soldOut) { store.hlaska(t('{nazev} je vyprodané.', { nazev: p.name }), 'bad'); return; }
    if (potrebujeVyber(p)) setVyber(p);
    else pridej(p, { variantId: null, modifierIds: [], note: null });
  };

  const qty = (r: TPolozka, nove: number) => store.dispatch('item.update', { billUid: uid, itemUid: r.uid, qty: Math.min(99, Math.max(1, Math.round(nove))) }, by);
  const mohuOpravit = (r: TPolozka) => jeCerstva(r.addedAt, r.source);
  // Snížení množství i odebrání řádku je storno: čerstvý řádek (překlep) jde opravit hned, starší chce oprávnění a důvod.
  const [snizit, setSnizit] = useState(false);
  const ubrat = (r: TPolozka) => {
    const cerstva = mohuOpravit(r);
    if (!cerstva && !can.storno) { store.hlaska(t('Starší položku smí stornovat jen ten, kdo má oprávnění ke stornu.'), 'bad'); return; }
    if (r.qty > 1) {
      if (cerstva) store.dispatch('item.update', { billUid: uid, itemUid: r.uid, qty: r.qty - 1, reason: t('Oprava obsluhy') }, by);
      else { setSnizit(true); setRadek(r); }
    } else if (cerstva) store.dispatch('item.update', { billUid: uid, itemUid: r.uid, void: true, reason: t('Oprava obsluhy') }, by);
    else { setSnizit(false); setRadek(r); }
  };

  const stoly = useMemo(() => stavyStolu(snap.stav?.tables ?? [], snap.ucty), [snap.stav, snap.ucty]);
  const ostatni = useMemo(() => otevreneUcty(snap.ucty).filter(u => u.uid !== uid), [snap.ucty, uid]);

  const potvrdPresun = (z: ZadaniPresunu) => {
    const o = operaceZPresunu(bill, z);
    store.dispatch(o.druh, o.telo, by);
    setPresun(null); setRadek(null);
    // Po rozdělení se otevře nový účet (obsluha ho většinou hned platí).
    if (o.druh === 'bill.split' && o.novyUid) onJinyUcet(o.novyUid);
  };

  const radekAktualni = radek ? radky.find(r => r.uid === radek.uid) ?? null : null;
  const obsazeno = radky.length > 0;
  const chyb = bill.summary.sleva > 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <header className="flex items-center gap-3 flex-wrap">
        <Button variant="secondary" icon="chevronLeft" onClick={onZpet}>{t('Ke stolům')}</Button>
        <div className="min-w-0 flex-1">
          <h2 className="font-bold text-xl tracking-tight truncate">{nazevUctu(bill, t('Rychlý účet'))}</h2>
          <p className="t-meta truncate tabular-nums">
            {bill.tableName && bill.name ? `${bill.tableName} · ` : ''}
            {obsazeno ? `${minuty(minutOd(bill.openedAt, now))} · ` : ''}
            {bill.id != null ? t('Účet č. {n}', { n: bill.id }) : t('Nový účet')}
            {bill.cekaNaOdeslani && snap.fronta.length > 0 ? ` · ${t('čeká na odeslání')}` : ''}
          </p>
        </div>
        <EetZnacka eet={snap.stav?.eet} />
        {bill.customerId != null && <Chip tone="ok" icon="user">{t('Host s kartou')}</Chip>}
        {can.move && <Button variant="secondary" icon="swap" disabled={!obsazeno} onClick={() => setPresun({ rezim: 'rozdel', predvybrano: null })}>{t('Rozdělit')}</Button>}
        {can.move && <Button variant="secondary" icon="share" disabled={!obsazeno} onClick={() => setPresun({ rezim: 'presun', predvybrano: null })}>{t('Přesunout')}</Button>}
        <Button variant="secondary" icon="more" onClick={() => setAkce(true)} disabled={!obsazeno && bill.id == null} aria-label={t('Další akce účtu')}>{t('Další')}</Button>
      </header>

      <div className="flex-1 min-h-0 flex flex-col sm:flex-row gap-3 max-sm:overflow-y-auto">
        {/* Katalog: kategorie + hledání + dlaždice */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col min-[1000px]:flex-row gap-3">
          <nav aria-label={t('Kategorie')} className="flex gap-2 overflow-x-auto scrollbar-none min-[1000px]:flex-col min-[1000px]:overflow-y-auto min-[1000px]:overflow-x-visible min-[1000px]:w-44 shrink-0 min-[1000px]:pr-1 pb-1 min-[1000px]:pb-0">
            {sekce.map(s => {
              const aktivni = !dotaz && s.id === aktivniSekce;
              const n = poSekcich.get(s.id) ?? 0;
              return (
                <button key={s.id} type="button" aria-current={aktivni ? 'true' : undefined} onClick={() => { setSekceId(s.id); setDotaz(''); }}
                  className={`shrink-0 min-h-14 rounded-2xl px-4 flex items-center justify-between gap-2 text-left font-semibold transition active:scale-[0.98] min-[1000px]:w-full ${aktivni ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>
                  <span className="truncate">{s.title}</span>
                  {n > 0 && <span className={`min-w-6 h-6 px-1.5 rounded-full text-sm font-bold grid place-items-center tabular-nums ${aktivni ? 'bg-[#C8F542] text-[#16181A]' : 'bg-[#16181A] text-white'}`}>{n}</span>}
                </button>
              );
            })}
          </nav>
          <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3">
            <SearchField value={dotaz} onChange={setDotaz} placeholder={t('Hledat v nabídce')} ariaLabel={t('Hledat v nabídce')} />
            <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-4">
              {!katalog || sekce.length === 0 ? (
                <EmptyState icon="menu" title={t('Nabídka je prázdná')} hint={t('Položky se přidávají v menu podniku. Terminál prodává to, co je v menu.')} />
              ) : skupiny.length === 0 ? (
                <EmptyState icon="search" title={t('Nic jsme nenašli')} hint={t('Zkus kratší název.')} />
              ) : skupiny.map(g => (
                <section key={g.sekce.id} aria-label={g.sekce.title}>
                  {dotaz && <p className="t-label mb-2">{g.sekce.title}</p>}
                  <ul className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(124px,1fr))] content-start">
                    {g.polozky.map(p => (
                      <li key={p.id}>
                        <Dlazdice p={p} pocet={naUcte.get(p.id) ?? 0} onKlep={() => klepnuti(p)} onDlouhy={can.prices || can.soldOut ? () => setUprava(p) : undefined} />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        </div>

        {/* Účet */}
        <aside aria-label={t('Účet')} className="card w-full sm:w-[380px] min-[1000px]:w-[400px] shrink-0 max-sm:min-h-[360px] sm:min-h-0 flex flex-col p-0 overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto">
            {!obsazeno ? (
              <div className="h-full min-h-48 grid place-items-center p-6 text-center text-black/55">
                <div><Icon name="cart" size={32} className="mx-auto mb-2 opacity-60" /><p className="text-pretty">{t('Klepni na dlaždici — položka se přidá na účet.')}</p></div>
              </div>
            ) : (
              <ul>
                {radky.map(r => (
                  <li key={r.uid} className="px-3 py-1 border-b border-[var(--surface-line)] last:border-b-0 flex items-center gap-1.5 min-h-[52px]">
                    <button type="button" onClick={() => setRadek(r)} aria-label={`${r.name} · ${price(r.lineTotal)}`} className="flex-1 min-w-0 min-h-11 text-left flex flex-col justify-center">
                      <span className="block font-semibold leading-tight line-clamp-2 text-pretty">{r.name}</span>
                      {(r.modifiers.length > 0 || r.note || (r.discountPct ?? 0) > 0 || r.source === 'guest') && (
                        <span className="block t-meta leading-tight truncate">
                          {r.source === 'guest' ? `${t('Z aplikace')} · ` : ''}
                          {r.modifiers.length > 0 ? `+ ${r.modifiers.map(m => m.name).join(', ')}` : ''}
                          {r.note ? `${r.modifiers.length > 0 ? ' · ' : ''}„${r.note}“` : ''}
                          {(r.discountPct ?? 0) > 0 ? ` · ${t('Sleva {n} %', { n: r.discountPct })}` : ''}
                        </span>
                      )}
                    </button>
                    <Stepper value={r.qty} minusLabel={t('Ubrat kus: {nazev}', { nazev: r.name })} plusLabel={t('Přidat kus: {nazev}', { nazev: r.name })} onMinus={() => ubrat(r)} onPlus={() => qty(r, r.qty + 1)} />
                    <span className="shrink-0 min-w-[4.25rem] text-right font-semibold tabular-nums whitespace-nowrap">{price(r.lineTotal)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="border-t border-[var(--surface-line)] p-3.5 space-y-2.5 bg-[var(--surface)]">
            <dl className="space-y-1 tabular-nums">
              {chyb && <div className="flex justify-between"><dt className="text-black/60">{t('Mezisoučet')}</dt><dd>{price(bill.summary.mezisoucet)}</dd></div>}
              {chyb && <div className="flex justify-between"><dt className="text-black/60">{t('Sleva')}</dt><dd>−{price(bill.summary.sleva)}</dd></div>}
              <div className="flex items-baseline justify-between">
                <dt className="font-semibold">{t('Celkem')}{obsazeno ? <span className="t-meta ml-2 font-normal">{t('{n} ks', { n: pocetKusu(bill) })}</span> : null}</dt>
                <dd className="text-3xl font-bold tracking-tight">{price(bill.summary.total)}</dd>
              </div>
            </dl>
            <Button variant="accent" size="lg" className="w-full !h-16 !text-xl" icon="coins" disabled={!obsazeno || !can.sell} onClick={() => setPlatba(true)}>
              {t('Zaplatit')}
            </Button>
          </div>
        </aside>
      </div>

      <VyberPolozkyOkno polozka={vyber} onClose={() => setVyber(null)} onPridat={v => { if (vyber) pridej(vyber, v); }} />
      <RychlaUpravaOkno polozka={uprava} can={can} onClose={() => setUprava(null)} onUloz={(id, z) => store.upravDlazdici(id, z)} />
      <RadekOkno radek={radekAktualni} can={can} snizit={snizit} mohuOpravit={radekAktualni ? mohuOpravit(radekAktualni) : false} onClose={() => { setRadek(null); setSnizit(false); }}
        onQty={q => radekAktualni && qty(radekAktualni, q)}
        onMinus={() => radekAktualni && ubrat(radekAktualni)}
        onSnizit={d => radekAktualni && store.dispatch('item.update', { billUid: uid, itemUid: radekAktualni.uid, qty: radekAktualni.qty - 1, reason: d }, by)}
        onPoznamka={n => radekAktualni && store.dispatch('item.update', { billUid: uid, itemUid: radekAktualni.uid, note: n }, by)}
        onSleva={p => radekAktualni && store.dispatch('item.update', { billUid: uid, itemUid: radekAktualni.uid, discountPct: p }, by)}
        onStorno={d => radekAktualni && store.dispatch('item.update', { billUid: uid, itemUid: radekAktualni.uid, void: true, reason: d }, by)}
        onPresun={() => { if (radekAktualni) { setPresun({ rezim: 'presun', predvybrano: radekAktualni.uid }); setRadek(null); } }} />
      <AkceUctuOkno bill={akce ? bill : null} can={can} smiKartu={smi('vernost.karta')} onClose={() => setAkce(false)}
        onPrejmenuj={j => store.dispatch(bill.id == null && !snap.ucty[uid] ? 'bill.open' : 'bill.update', snap.ucty[uid] ? { billUid: uid, name: j } : { uid, tableId, name: j }, by)}
        onSleva={s => store.dispatch('bill.update', { billUid: uid, discountPct: s.pct, discountAmount: s.castka }, by)}
        onStornoUctu={d => { store.dispatch('bill.update', { billUid: uid, void: true, reason: d }, by); odchazim.current = true; onZpet(); }}
        onKarta={() => setKarta(true)} />
      <KartaHostaOkno open={karta} bill={bill} onClose={() => setKarta(false)} onPrirad={id => store.dispatch('bill.update', { billUid: uid, customerId: id }, by)} />
      <PresunOkno bill={presun ? bill : null} rezim={presun?.rezim ?? 'presun'} predvybrano={presun?.predvybrano ?? null} stoly={stoly} ostatniUcty={ostatni} onClose={() => setPresun(null)} onPotvrdit={potvrdPresun} />
      {platba && (
        <PlatbaOkno open bill={bill} snap={snap} store={store} by={by} onClose={() => setPlatba(false)}
          onZaplaceno={(z: Zaplaceno) => { odchazim.current = true; setPlatba(false); onZaplaceno(z.uid); }} />
      )}
    </div>
  );
}

/** Dlaždice položky: název, cena, počet na účtu, vyprodáno; dlouhý stisk otevře rychlou úpravu. */
function Dlazdice({ p, pocet, onKlep, onDlouhy }: { p: TPolozkaMenu; pocet: number; onKlep: () => void; onDlouhy?: () => void }) {
  const t = useT('kiosk');
  const price = usePrice();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const spustil = useRef(false);
  const zrus = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  const barva = barvaDlazdice(p.color);
  return (
    <button type="button" aria-label={`${p.name}${p.soldOut ? ` · ${t('Vyprodáno')}` : ''}`}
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
      className={`relative w-full min-h-[104px] rounded-[var(--r-md)] border border-[var(--surface-line)] bg-[var(--surface)] px-3 py-2 text-left flex flex-col justify-between gap-1 select-none touch-manipulation transition active:scale-[0.96] hover:border-black/25 ${p.soldOut ? 'opacity-55' : ''}`}>
      {barva && <span aria-hidden className="absolute left-0 top-3 bottom-3 w-1.5 rounded-r-full" style={{ background: barva }} />}
      <span className="text-[18px] font-semibold leading-tight line-clamp-2 text-pretty">{p.name}</span>
      <span className="flex items-end justify-between gap-2">
        <span className="tabular-nums text-base font-medium text-black/80">{p.priceFrom ? t('od {cena}', { cena: price(p.price) }) : price(p.price)}</span>
        {p.soldOut && <Chip tone="bad" size="sm">{t('Vyprodáno')}</Chip>}
      </span>
      {pocet > 0 && (
        <span className="absolute -top-2 -right-1.5 min-w-7 h-7 px-2 rounded-full bg-[#16181A] text-white text-sm font-bold grid place-items-center tabular-nums shadow-sm" aria-label={t('Na účtu: {n}', { n: pocet })}>{pocet}</span>
      )}
    </button>
  );
}

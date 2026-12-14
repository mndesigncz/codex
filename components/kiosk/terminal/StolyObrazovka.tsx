'use client';

// Stoly: mapa podle půdorysu (client_tables x/y) nebo seznam, stav každého stolu (volný / otevřený účet
// s částkou a minutami / objednávka hosta), „Rychlý účet" a pás otevřených účtů bez stolu. Třetí pohled je Pokladna.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Segmented, Chip } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { tableBox } from '@/lib/floorplan';
import { minutOd, trvani, stolyNaPlanku, uctyBezStolu, otevreneUcty, nazevUctu, pocetKusu, type StavStolu, type TStul, type TUcet } from '@/lib/terminalKlient';
import { naHalere, naKoruny } from '@/lib/terminalUcet';
import type { TerminalSnap } from '@/lib/terminalStore';
import { useNow } from '../KioskShiftGate';
import { DLOUHO_SEDI_MIN } from './terminalUi';
import PokladnaPanel from './PokladnaPanel';
import EetZnacka from './EetZnacka';

type Zobrazeni = 'mapa' | 'seznam' | 'pokladna';
const KLIC_ZOBRAZENI = 'managero-terminal-zobrazeni';
const cist = (): Zobrazeni | null => { try { const v = localStorage.getItem(KLIC_ZOBRAZENI); return v === 'mapa' || v === 'seznam' ? v : null; } catch { return null; } };

/** „52 min", „2 h 05 min" — přes překladový klíč, ať jde jednotka podle jazyka. */
export function useTrvani() {
  const t = useT('kiosk');
  return (min: number) => {
    const { h, m } = trvani(min);
    return h > 0 ? t('{h} h {m} min', { h, m: String(m).padStart(2, '0') }) : t('{m} min', { m });
  };
}

export default function StolyObrazovka({ snap, stoly, by, onStul, onRychly, onUcet, jdiNaUzaverku }: {
  snap: TerminalSnap; stoly: StavStolu[]; by: number | null;
  onStul: (s: StavStolu) => void; onRychly: () => void; onUcet: (uid: string) => void; jdiNaUzaverku: () => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const now = useNow(30_000);
  const minuty = useTrvani();
  const naPlanku = useMemo(() => stolyNaPlanku(stoly.map(s => s.stul)), [stoly]);
  const [zobrazeni, setZobrazeni] = useState<Zobrazeni>('mapa');
  // Zapamatovaná volba mapa/seznam je pohodlí tabletu; bez ní a bez souřadnic stolů začíná seznam.
  useEffect(() => { setZobrazeni(cist() ?? (naPlanku.length ? 'mapa' : 'seznam')); }, [naPlanku.length]);
  const zmen = (z: Zobrazeni) => { setZobrazeni(z); if (z !== 'pokladna') { try { localStorage.setItem(KLIC_ZOBRAZENI, z); } catch { /* bez paměti */ } } };

  const otevrene = useMemo(() => otevreneUcty(snap.ucty), [snap.ucty]);
  const bezStolu = useMemo(() => uctyBezStolu(snap.ucty), [snap.ucty]);
  const soucet = naKoruny(otevrene.reduce((s, b) => s + naHalere(b.summary.total), 0));
  const hosteCelkem = stoly.reduce((s, x) => s + x.hosteObjednali, 0);
  const jenMapa = zobrazeni === 'mapa' && naPlanku.length > 0;
  const nemaMapu = naPlanku.length === 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <div className="flex items-center gap-3 flex-wrap">
        <Segmented<Zobrazeni> ariaLabel={t('Pohled na stoly')} sirka="obsah" value={zobrazeni} onChange={zmen}
          options={[
            ...(nemaMapu ? [] : [{ id: 'mapa' as const, label: t('Mapa'), icon: 'location' }]),
            { id: 'seznam', label: t('Seznam'), icon: 'grid' },
            ...(snap.stav?.can.cash ? [{ id: 'pokladna' as const, label: t('Pokladna'), icon: 'coins' }] : []),
          ]} />
        <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1" aria-live="polite">
          <Chip tone={otevrene.length ? 'ink' : 'muted'}>{t('Otevřeno: {n}', { n: otevrene.length })}</Chip>
          {otevrene.length > 0 && <span className="font-semibold tabular-nums text-[#16181A]">{price(soucet)}</span>}
          {hosteCelkem > 0 && <Chip tone="info" icon="bell">{t('Od hostů: {n}', { n: hosteCelkem })}</Chip>}
          <EetZnacka eet={snap.stav?.eet} />
        </div>
        {zobrazeni !== 'pokladna' && snap.stav?.can.sell && (
          <Button variant="accent" size="lg" icon="plus" onClick={onRychly}>{t('Rychlý účet')}</Button>
        )}
      </div>

      {zobrazeni === 'pokladna' ? (
        <PokladnaPanel snap={snap} by={by} jdiNaUzaverku={jdiNaUzaverku} />
      ) : (
        <>
          {stoly.length === 0 ? (
            <div className="card p-8 text-center text-black/60">{t('Podnik zatím nemá stoly. Stůl se přidává v Managero client → Plánek; účet jde otevřít i přes Rychlý účet.')}</div>
          ) : jenMapa ? (
            <MapaStolu stoly={stoly} now={now} onStul={onStul} minuty={minuty} />
          ) : (
            <SeznamStolu stoly={stoly} now={now} onStul={onStul} minuty={minuty} />
          )}
          {jenMapa && stoly.some(s => !naPlanku.includes(s.stul)) && (
            <div>
              <p className="t-label mb-2">{t('Stoly mimo plánek')}</p>
              <SeznamStolu stoly={stoly.filter(s => !naPlanku.includes(s.stul))} now={now} onStul={onStul} minuty={minuty} kompakt />
            </div>
          )}
          <PasBezStolu ucty={bezStolu} now={now} onUcet={onUcet} minuty={minuty} />
        </>
      )}
    </div>
  );
}

function StavTextu({ s, now, minuty }: { s: StavStolu; now: number; minuty: (n: number) => string }) {
  const t = useT('kiosk');
  const price = usePrice();
  if (!s.ucty.length) return <span className="t-meta inline-flex items-center gap-1 tabular-nums" title={t('Volný')}>{t('Volný')} · <Icon name="user" size={14} />{s.stul.seats}</span>;
  return (
    <>
      <span className="font-bold tabular-nums text-base leading-tight">{price(s.total)}</span>
      <span className="t-meta !text-current opacity-75 tabular-nums">{minuty(minutOd(s.od, now))}{s.ucty.length > 1 ? ` · ${t('Účty: {n}', { n: s.ucty.length })}` : ''}</span>
    </>
  );
}

const trida = (s: StavStolu, now: number) => {
  if (!s.ucty.length) return 'bg-[var(--surface)] text-[#16181A] border-[var(--surface-line)]';
  const dlouho = minutOd(s.od, now) >= DLOUHO_SEDI_MIN;
  return dlouho ? 'bg-[var(--wait-bg)] text-[var(--wait-ink)] border-[var(--wait-ink)]/40' : 'bg-[#16181A] text-white border-[#16181A]';
};

function Hoste({ n }: { n: number }) {
  const t = useT('kiosk');
  if (!n) return null;
  return (
    <span className="absolute -top-2 -right-2 min-w-6 h-6 px-1.5 rounded-full bg-[#C8F542] text-[#16181A] text-sm font-bold grid place-items-center tabular-nums shadow-sm" aria-label={t('Objednávka od hosta')} title={t('Objednávka od hosta')}>
      {n}
    </span>
  );
}

function MapaStolu({ stoly, now, onStul, minuty }: { stoly: StavStolu[]; now: number; onStul: (s: StavStolu) => void; minuty: (n: number) => string }) {
  const t = useT('kiosk');
  const umistene = stoly.filter(s => s.stul.mapX != null && s.stul.mapY != null);
  const obal = useRef<HTMLDivElement>(null);
  const [rozmer, setRozmer] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = obal.current;
    if (!el) return;
    const zmer = () => setRozmer({ w: el.clientWidth, h: el.clientHeight });
    zmer();
    const ro = new ResizeObserver(zmer);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Plánek zabere celou zbylou výšku a drží poměr 3 : 2 (jako editor půdorysu); šířka se dopočítá z naměřené výšky.
  return (
    <div ref={obal} className="flex-1 min-h-[340px] relative">
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-3xl border border-[var(--surface-line)] bg-[var(--surface)] overflow-hidden"
        style={{ width: rozmer ? Math.floor(Math.min(rozmer.w, rozmer.h * 1.5)) : '100%', aspectRatio: '3 / 2', backgroundImage: 'radial-gradient(rgba(22,24,26,0.07) 1px, transparent 1px)', backgroundSize: '18px 18px' }}
        role="group" aria-label={t('Plánek stolů')}>
        {umistene.map(s => {
          const b = tableBox(mapTable(s.stul));
          const kruh = b.shape === 'circle';
          return (
            <button key={s.stul.id} type="button" onClick={() => onStul(s)}
              aria-label={`${s.stul.name}${s.ucty.length ? ` · ${minuty(minutOd(s.od, now))}` : ''}`}
              className={`absolute flex flex-col items-center justify-center text-center border-2 transition active:scale-[0.97] ${kruh ? 'rounded-full' : 'rounded-2xl'} ${trida(s, now)}`}
              style={{ left: `${s.stul.mapX}%`, top: `${s.stul.mapY}%`, width: `${b.w}%`, height: `${b.h}%`, minWidth: kruh ? 88 : 96, minHeight: kruh ? 88 : 72, transform: `translate(-50%, -50%)` }}>
              <span className="font-semibold text-base leading-tight px-1 truncate max-w-full">{s.stul.name}</span>
              <StavTextu s={s} now={now} minuty={minuty} />
              <Hoste n={s.hosteObjednali} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Stůl z odpovědi serveru (mapX…) ve tvaru, který zná lib/floorplan (map_x…). */
function mapTable(s: TStul) {
  return { id: s.id, name: s.name, seats: s.seats, map_x: s.mapX, map_y: s.mapY, map_w: s.mapW, map_h: s.mapH, map_shape: s.shape, map_rot: s.rot } as any;
}

function SeznamStolu({ stoly, now, onStul, minuty, kompakt }: { stoly: StavStolu[]; now: number; onStul: (s: StavStolu) => void; minuty: (n: number) => string; kompakt?: boolean }) {
  return (
    <ul className={`grid gap-3 ${kompakt ? 'grid-cols-[repeat(auto-fill,minmax(160px,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(200px,1fr))]'}`}>
      {stoly.map(s => (
        <li key={s.stul.id} className="relative">
          <button type="button" onClick={() => onStul(s)}
            className={`w-full ${kompakt ? 'min-h-[76px]' : 'min-h-[104px]'} rounded-2xl border-2 px-4 py-3 flex flex-col items-start justify-center gap-0.5 text-left transition active:scale-[0.98] ${trida(s, now)}`}>
            <span className="font-semibold text-base leading-tight truncate max-w-full">{s.stul.name}</span>
            <StavTextu s={s} now={now} minuty={minuty} />
          </button>
          <Hoste n={s.hosteObjednali} />
        </li>
      ))}
    </ul>
  );
}

function PasBezStolu({ ucty, now, onUcet, minuty }: { ucty: TUcet[]; now: number; onUcet: (uid: string) => void; minuty: (n: number) => string }) {
  const t = useT('kiosk');
  const price = usePrice();
  if (!ucty.length) return null;
  return (
    <section aria-label={t('Účty bez stolu')}>
      <p className="t-label mb-2">{t('Účty bez stolu')}</p>
      <ul className="flex gap-2 flex-wrap">
        {ucty.map(b => (
          <li key={b.uid}>
            <button type="button" onClick={() => onUcet(b.uid)}
              className="min-h-[56px] rounded-2xl border-2 border-[#16181A] bg-[#16181A] text-white px-4 py-2 flex items-center gap-3 text-left transition active:scale-[0.98]">
              <span className="font-semibold truncate max-w-[220px]">{nazevUctu(b, t('Rychlý účet'))}</span>
              <span className="font-bold tabular-nums">{price(b.summary.total)}</span>
              <span className="t-meta !text-white/70 tabular-nums">{minuty(minutOd(b.openedAt, now))} · {pocetKusu(b)}×</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

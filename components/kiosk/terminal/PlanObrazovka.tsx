'use client';

// Plán: místnosti jako záložky nahoře, půdorys se stoly a jejich stavem (volný / otevřený účet s částkou a časem /
// host chce platit / položky čekají na odeslání), hosté a obsluha u stolu. Upozornění („Stůl 3 chce platit") vpravo
// nahoře jsou zkratky rovnou na účet. Účty bez stolu jsou pás pod plánem. Úprava plánu je tlačítko, ne gesto.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT, type PrekladFn } from '@/lib/i18n/client';
import { inicialy } from '../../ui/Avatar';
import { minutOd, trvani, uctyBezStolu, nazevUctu, kOdeslani, type StavStolu, type TStul, type TMistnost } from '@/lib/terminalKlient';
import type { TerminalSnap } from '@/lib/terminalStore';
import { useNow } from '../KioskShiftGate';
import { DLOUHO_SEDI_MIN } from './terminalUi';
import EetZnacka from './EetZnacka';
import { rozlozStoly, type RozlozenyStul, type VstupStolu } from '@/lib/terminalPlanRozlozeni';

/** „52 min", „2 h 05 min" — přes překladový klíč, ať jde jednotka podle jazyka. */
export function useTrvani() {
  const t = useT('kiosk');
  return (min: number) => {
    const { h, m } = trvani(min);
    return h > 0 ? t('{h} h {m} min', { h, m: String(m).padStart(2, '0') }) : t('{m} min', { m });
  };
}

/** Stoly místnosti: stůl bez místnosti patří do první (ať nezmizí z plánu). */
export function stolyMistnosti<T extends { roomId?: number | null }>(stoly: T[], mistnosti: TMistnost[], id: number | null): T[] {
  if (!mistnosti.length || id == null) return stoly;
  const prvni = mistnosti[0]?.id;
  return stoly.filter(s => (s.roomId ?? prvni) === id || (s.roomId != null && !mistnosti.some(m => m.id === s.roomId) && id === prvni));
}

export default function PlanObrazovka({ snap, stoly, mistnost, onMistnost, onStul, onUcet, onEditor }: {
  snap: TerminalSnap; stoly: StavStolu[]; mistnost: number | null; onMistnost: (id: number) => void;
  onStul: (s: StavStolu) => void; onUcet: (uid: string) => void; onEditor: () => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const now = useNow(30_000);
  const minuty = useTrvani();
  const mistnosti = useMemo(() => [...(snap.stav?.rooms ?? [])].sort((a, b) => a.position - b.position), [snap.stav?.rooms]);
  const aktivni = mistnost != null && mistnosti.some(m => m.id === mistnost) ? mistnost : (mistnosti[0]?.id ?? null);
  const vMistnosti = useMemo(() => stolyMistnosti(stoly.map(s => ({ ...s, roomId: s.stul.roomId })), mistnosti, aktivni), [stoly, mistnosti, aktivni]);
  const naPlanku = vMistnosti.filter(s => s.stul.mapX != null && s.stul.mapY != null);
  const mimo = vMistnosti.filter(s => s.stul.mapX == null || s.stul.mapY == null);
  const bezStolu = useMemo(() => uctyBezStolu(snap.ucty), [snap.ucty]);
  const chtejiPlatit = stoly.filter(s => s.chcePlatit);
  const neodeslano = stoly.filter(s => s.kOdeslani > 0 && !s.chcePlatit);
  const can = snap.stav!.can;

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        {mistnosti.length > 1 && (
          <div role="tablist" aria-label={t('Místnosti')} className="flex gap-2 overflow-x-auto scrollbar-none min-w-0">
            {mistnosti.map(m => {
              const ucty = stolyMistnosti(stoly.map(s => ({ ...s, roomId: s.stul.roomId })), mistnosti, m.id).reduce((a, s) => a + s.ucty.length, 0);
              const vybrano = m.id === aktivni;
              return (
                <button key={m.id} type="button" role="tab" aria-selected={vybrano} onClick={() => onMistnost(m.id)}
                  className={`min-h-[52px] shrink-0 rounded-[var(--r-md)] px-4 py-1.5 text-left transition active:scale-[0.98] ${vybrano ? 'seg-on' : 'bg-[var(--surface)] border border-[var(--surface-line)] hover:bg-black/[0.03]'}`}>
                  <span className="block font-semibold leading-tight">{m.name}</span>
                  <span className={`block text-sm leading-tight tabular-nums ${vybrano ? 'text-white/70' : 'text-black/60'}`}>{ucty ? t('{n, plural, one {# účet} few {# účty} other {# účtů}}', { n: ucty }) : t('Bez účtů')}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="flex-1" />
        <EetZnacka eet={snap.stav?.eet} />
        {chtejiPlatit.slice(0, 2).map(s => (
          <button key={`p${s.stul.id}`} type="button" onClick={() => onStul(s)} className="chip chip-ok !h-11 !px-3.5 !text-[15px] gap-2">
            <Icon name="receipt" size={16} />{t('{stul} chce platit', { stul: s.stul.name })}
          </button>
        ))}
        {neodeslano.slice(0, 2).map(s => (
          <button key={`o${s.stul.id}`} type="button" onClick={() => onStul(s)} className="chip chip-wait !h-11 !px-3.5 !text-[15px] gap-2">
            <Icon name="send" size={16} />{t('{stul} · neodesláno', { stul: s.stul.name })}
          </button>
        ))}
        {can.floorplan && <Button variant="secondary" icon="pencil" onClick={onEditor}>{t('Upravit plán')}</Button>}
      </div>

      {stoly.length === 0 ? (
        <div className="card p-8 text-center text-black/60 space-y-3">
          <p>{t('Podnik zatím nemá stoly. Účet jde otevřít i bez stolu přes Nový účet.')}</p>
          {can.floorplan && <Button variant="primary" icon="plus" onClick={onEditor}>{t('Nakreslit plán')}</Button>}
        </div>
      ) : (
        <Planek stoly={naPlanku} now={now} onStul={onStul} minuty={minuty} rezerva={(bezStolu.length ? 84 : 0) + (mimo.length ? 104 : 0)} />
      )}
      {mimo.length > 0 && (
        <section aria-label={t('Stoly mimo plán')}>
          <p className="t-label mb-2">{t('Stoly mimo plán')}</p>
          <ul className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(150px,1fr))]">
            {mimo.map(s => (
              <li key={s.stul.id}>
                <button type="button" onClick={() => onStul(s)} aria-label={popisStolu(s, t, price, minuty, now)}
                  className={`w-full min-h-[64px] rounded-[var(--r-md)] border px-3 py-2 text-left transition active:scale-[0.98] ${s.ucty.length ? 'bg-[var(--surface)] border-[#16181A]' : 'bg-transparent border-dashed border-black/25'}`}>
                  <span className="block font-semibold">{s.stul.name}</span>
                  <span className="block text-sm text-black/60 tabular-nums">{s.ucty.length ? price(s.total) : t('{n, plural, one {# místo} few {# místa} other {# míst}}', { n: s.stul.seats })}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {bezStolu.length > 0 && (
        <section aria-label={t('Účty bez stolu')}>
          <p className="t-label mb-2">{t('Účty bez stolu')}</p>
          <ul className="flex gap-2 flex-wrap">
            {bezStolu.map(b => (
              <li key={b.uid}>
                <button type="button" onClick={() => onUcet(b.uid)}
                  className="min-h-[52px] rounded-full border border-[var(--surface-line)] bg-[var(--surface)] px-4 flex items-center gap-3 text-left transition active:scale-[0.98] hover:bg-black/[0.03]">
                  <span className="font-semibold truncate max-w-[220px]">{nazevUctu(b, t('Rychlý účet'))}</span>
                  <span className="font-bold tabular-nums">{price(b.summary.total)}</span>
                  <span className="text-sm text-black/60 tabular-nums">{minuty(minutOd(b.openedAt, now))}</span>
                  {kOdeslani(b) > 0 && <span className="h-2.5 w-2.5 rounded-full bg-[var(--wait-ink)]" aria-label={t('Čeká na odeslání')} />}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function popisStolu(s: StavStolu, t: PrekladFn, price: (n: number) => string, minuty: (n: number) => string, now: number): string {
  if (!s.ucty.length) return `${s.stul.name} · ${t('Volný')}`;
  return [s.stul.name, price(s.total), minuty(minutOd(s.od, now)), s.chcePlatit ? t('Chce platit') : '', s.kOdeslani ? t('Čeká na odeslání') : ''].filter(Boolean).join(' · ');
}

/** „Stůl 4" → „4", „B1" zůstane: do kolečka na plánu se vejde jen krátké označení (celé jméno nese aria-label). */
export function kratkyNazev(n: string): string {
  const m = n.match(/^\p{L}{3,}\.?\s+(\S{1,4})$/u);
  return m ? m[1] : n;
}

/** 72 → „1:12", 8 → „0:08" (čas u stolu jako na hodinkách). */
function hodinMinut(min: number): string { return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`; }

/** Výchozí velikost stolu bez uložené velikosti (v % půdorysu 3 : 2 jako v editoru): kulatý a čtvercový stůl je pravidelný. */
export function velikostStolu(s: Pick<TStul, 'mapW' | 'mapH' | 'form' | 'shape'>): { w: number; h: number } {
  const tvar = s.form ?? (s.shape === 'circle' ? 'round' : 'rect');
  const zaklad = tvar === 'rect' ? { w: 26, h: 28 } : { w: 19, h: 28 };
  return { w: s.mapW ?? zaklad.w, h: s.mapH ?? zaklad.h };
}

/**
 * Půdorys zabere celou plochu pod záložkami (žádné pruhy po stranách): středy stolů jsou v % plochy, velikost se
 * odvodí z největšího půdorysu 3 : 2, který se vejde. `rozlozStoly` pak stoly případně společně zmenší a odsune,
 * aby se nikdy nepřekrývaly a nevyjely z plochy (platí pro jakékoli uložené souřadnice, ne jen ukázková data).
 */
function Planek({ stoly, now, onStul, minuty, rezerva }: { stoly: StavStolu[]; now: number; onStul: (s: StavStolu) => void; minuty: (n: number) => string; rezerva: number }) {
  const t = useT('kiosk');
  const price = usePrice();
  const obal = useRef<HTMLDivElement>(null);
  const rezervaRef = useRef(rezerva);
  rezervaRef.current = rezerva;
  const [rozmer, setRozmer] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = obal.current;
    if (!el) return;
    // Plán dostane zbytek výšky obrazovky (stránka kiosku jinak roste podle obsahu); 96 px nechá místo liště dole.
    const zmer = () => {
      const nahore = el.getBoundingClientRect().top + window.scrollY;
      setRozmer({ w: el.clientWidth, h: Math.max(360, Math.floor(window.innerHeight - nahore - 96 - rezervaRef.current)) });
    };
    zmer();
    const ro = new ResizeObserver(zmer);
    ro.observe(el);
    window.addEventListener('resize', zmer);
    return () => { ro.disconnect(); window.removeEventListener('resize', zmer); };
  }, []);
  const rozlozeni = useMemo(() => {
    if (!rozmer) return new Map<number, RozlozenyStul>();
    const vstup: VstupStolu[] = stoly.map(s => {
      const { w, h } = velikostStolu(s.stul);
      return { id: s.stul.id, x: s.stul.mapX ?? 50, y: s.stul.mapY ?? 50, w, h, form: s.stul.form ?? (s.stul.shape === 'circle' ? 'round' : 'rect'), rot: s.stul.rot ?? 0 };
    });
    return new Map(rozlozStoly(vstup, rozmer.w, rozmer.h).map(r => [r.id, r]));
  }, [stoly, rozmer]);
  return (
    <div ref={obal} className="shrink-0 w-full relative" style={{ height: rozmer?.h ?? 360 }}>
      <div className="absolute inset-0 rounded-[var(--r-lg)] border border-[var(--surface-line)] bg-[var(--surface)] overflow-hidden"
        style={{ backgroundImage: 'radial-gradient(rgba(22,24,26,0.07) 1px, transparent 1px)', backgroundSize: '24px 24px' }}
        role="group" aria-label={t('Plán stolů')}>
        {stoly.map(s => {
          const r = rozlozeni.get(s.stul.id);
          if (!r) return null;
          return <StulNaPlanu key={s.stul.id} s={s} r={r} now={now} price={price} minuty={minuty} onStul={onStul} />;
        })}
      </div>
    </div>
  );
}

/**
 * Jeden stůl. Vše je uvnitř jeho tvaru: číslo vlevo nahoře, iniciály obsluhy vpravo nahoře, částka a čas uprostřed,
 * čip stavu dole. U kruhu se rohy odsadí o 15 % průměru, aby štítky ležely uvnitř kružnice. Pod 96 px (barová místa)
 * zbyde jen název a částka; stav pak nese barva a puntík.
 */
function StulNaPlanu({ s, r, now, price, minuty, onStul }: { s: StavStolu; r: RozlozenyStul; now: number; price: (n: number) => string; minuty: (n: number) => string; onStul: (s: StavStolu) => void }) {
  const t = useT('kiosk');
  const tvar = s.stul.form ?? (s.stul.shape === 'circle' ? 'round' : 'rect');
  const kruh = tvar === 'round';
  const obsazeny = s.ucty.length > 0;
  const min = minutOd(s.od, now);
  const dlouho = obsazeny && min >= DLOUHO_SEDI_MIN;
  const stav: 'volny' | 'otevreny' | 'odeslat' | 'platit' = !obsazeny ? 'volny' : s.chcePlatit ? 'platit' : s.kOdeslani > 0 ? 'odeslat' : 'otevreny';
  const kratsi = Math.min(r.w, r.h);
  // Tři stupně podle místa: plný (štítky v rozích + čip dole), kompaktní (název nad částkou, čip místo času) a malý
  // (barová místa: název a částka). Kruh potřebuje víc místa, jeho rohy jsou prázdné.
  const rezim: 'plny' | 'kompakt' | 'maly' = kratsi < 84 ? 'maly' : kratsi < (kruh ? 125 : 96) ? 'kompakt' : 'plny';
  const roh = kruh ? Math.round(kratsi * 0.15) + 2 : 6;
  const plocha = {
    volny: 'bg-[var(--surface)] border-2 border-dashed border-[#7B817E]',
    otevreny: 'bg-[var(--surface)] border-2 border-[#16181A] shadow-[shadow:var(--shadow-card)]',
    odeslat: 'bg-[var(--wait-bg)] border-[3px] border-[var(--wait-ink)] shadow-[shadow:var(--shadow-card)]',
    platit: 'bg-[var(--lime)] border-2 border-[#16181A] shadow-[shadow:var(--shadow-card)]',
  }[stav];
  const tlumeny = stav === 'platit' ? 'text-black/80' : stav === 'odeslat' ? 'text-[var(--wait-ink)]' : 'text-black/65';
  const nazev = kratkyNazev(s.stul.name);
  const mist = t('{n, plural, one {# místo} few {# místa} other {# míst}}', { n: s.stul.seats });
  const chip = stav === 'platit' || stav === 'odeslat';
  const chipText = stav === 'platit' ? t('Chce platit') : t('Neodesláno: {n}', { n: s.kOdeslani });
  const chipTrida = stav === 'platit' ? 'bg-[#16181A] text-[var(--lime)]' : 'chip-wait';
  // Celý text čipu („Neodesláno: 2“) potřebuje ~125 px; užší stůl dostane jen ikonu (a počet), plný popis nese aria-label.
  const siroky = r.w >= 150 && !kruh;
  const chipObsah = <><Icon name={stav === 'platit' ? 'receipt' : 'send'} size={14} />{siroky ? chipText : stav === 'odeslat' ? s.kOdeslani : null}</>;
  const meta = obsazeny && (
    <span className={`relative text-sm tabular-nums inline-flex items-center gap-1 whitespace-nowrap ${tlumeny} ${dlouho ? 'font-bold' : ''}`}>
      <Icon name="clock" size={14} />{hodinMinut(min)}
      {s.hoste != null && s.hoste > 0 && <><Icon name="users" size={14} className="ml-1" />{s.hoste}</>}
    </span>
  );
  const plny = rezim === 'plny';
  return (
    <button type="button" onClick={() => onStul(s)} aria-label={popisStolu(s, t, price, minuty, now)}
      className="absolute flex flex-col items-center justify-center text-center transition active:scale-[0.97]"
      style={{ left: r.cx - r.w / 2, top: r.cy - r.h / 2, width: r.w, height: r.h, paddingTop: plny ? 32 : 4, paddingBottom: plny && chip ? 30 : 4 }}>
      <span aria-hidden className={`absolute inset-0 ${kruh ? 'rounded-full' : 'rounded-[var(--r-lg)]'} ${plocha}`} style={{ transform: s.stul.rot && !kruh ? `rotate(${s.stul.rot}deg)` : undefined }} />
      {plny && (
        <span aria-hidden className="absolute h-7 min-w-7 px-2 rounded-full bg-[#16181A] text-white text-sm font-bold grid place-items-center max-w-[60%] truncate" style={{ left: roh, top: roh }}>{nazev}</span>
      )}
      {plny && s.obsluha && obsazeny && (
        <span aria-hidden className="absolute h-7 w-7 rounded-full bg-white border border-[#16181A]/40 text-[#16181A] text-sm font-bold grid place-items-center" style={{ right: roh, top: roh }}>{inicialy(s.obsluha)}</span>
      )}
      {!plny && <span aria-hidden className="relative text-sm font-bold leading-tight">{nazev}</span>}
      {obsazeny ? (
        <span className="relative flex flex-col items-center leading-tight min-w-0 max-w-full">
          <span className={`font-bold tabular-nums tracking-tight whitespace-nowrap ${rezim === 'maly' ? 'text-base' : plny && !chip ? 'text-[22px]' : 'text-xl'}`}>{price(s.total)}</span>
          {rezim !== 'maly' && !(rezim === 'kompakt' && chip) && meta}
        </span>
      ) : (
        <span className={`relative tabular-nums text-black/65 ${plny ? 'text-[15px]' : 'text-sm'}`}>{mist}</span>
      )}
      {chip && rezim !== 'maly' && (
        <span aria-hidden className={`${plny ? 'absolute left-1/2 -translate-x-1/2' : 'relative mt-0.5'} chip !text-sm !py-0.5 ${chipTrida}`} style={plny ? { bottom: kruh ? Math.round(r.h * 0.1) + 2 : 6 } : undefined}>{chipObsah}</span>
      )}
      {chip && rezim === 'maly' && <span aria-hidden className={`absolute h-3 w-3 rounded-full border-2 border-white ${stav === 'platit' ? 'bg-[#16181A]' : 'bg-[var(--wait-ink)]'}`} style={{ right: 8, top: 8 }} />}
    </button>
  );
}

'use client';

// Plán: stoly jako mřížka dlaždic (žádný půdorys). Pořadí: Pódium, čísla, ostatní (nebo ruční z „Upravit stoly“).
// Dlaždice ukazuje stav: volný / otevřený účet (částka, čas, hosté, obsluha) / čeká na odeslání / host chce platit.
// Více místností = sekce s nadpisem v jednom posuvu. Upozornění („Stůl 3 chce platit") vpravo nahoře jsou zkratky
// rovnou na účet. Účty bez stolu jsou pás pod dlaždicemi. Úprava stolů je tlačítko, ne gesto.
import { useMemo } from 'react';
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
import { poradiDlazdic } from '@/lib/terminalPlanRozlozeni';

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

/** „5" → „Stůl 5" (čisté číslo je mimo dlaždici nejasné), ostatní jména beze změny. */
export const celeJmeno = (n: string, t: PrekladFn) => (/^\d+$/.test(n.trim()) ? t('Stůl {n}', { n: n.trim() }) : n);

/** Rozdělí stoly podle místnosti (stůl bez místnosti patří do první); každá sekce je seřazená podle `poradiDlazdic`. */
export function sekceStolu(stoly: StavStolu[], mistnosti: TMistnost[]): { id: number | null; name: string | null; stoly: StavStolu[] }[] {
  const razene = poradiDlazdic(stoly.map(s => ({ id: s.stul.id, name: s.stul.name, tileOrder: s.stul.tileOrder ?? null, s }))).map(x => x.s);
  if (mistnosti.length < 2) return [{ id: mistnosti[0]?.id ?? null, name: null, stoly: razene }];
  return mistnosti.map(m => ({ id: m.id, name: m.name, stoly: stolyMistnosti(razene.map(s => ({ ...s, roomId: s.stul.roomId })), mistnosti, m.id) })).filter(x => x.stoly.length);
}

export default function PlanObrazovka({ snap, stoly, onStul, onUcet, onEditor }: {
  snap: TerminalSnap; stoly: StavStolu[]; mistnost?: number | null; onMistnost?: (id: number) => void;
  onStul: (s: StavStolu) => void; onUcet: (uid: string) => void; onEditor: () => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const now = useNow(30_000);
  const minuty = useTrvani();
  const mistnosti = useMemo(() => [...(snap.stav?.rooms ?? [])].sort((a, b) => a.position - b.position), [snap.stav?.rooms]);
  const sekce = useMemo(() => sekceStolu(stoly, mistnosti), [stoly, mistnosti]);
  const bezStolu = useMemo(() => uctyBezStolu(snap.ucty), [snap.ucty]);
  const chtejiPlatit = stoly.filter(s => s.chcePlatit);
  const neodeslano = stoly.filter(s => s.kOdeslani > 0 && !s.chcePlatit);
  const can = snap.stav!.can;

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-4">
      {/* Telefon: jeden posuvný řádek až k hraně obrazovky (upozornění napřed, úprava stolů na konci); prázdný řádek nedrží místo. */}
      <div className="flex items-center gap-2 sm:flex-wrap max-sm:overflow-x-auto scrollbar-none max-sm:-mx-4 max-sm:px-4 max-sm:[&>*]:shrink-0">
        <EetZnacka eet={snap.stav?.eet} />
        <div className="flex-1 max-sm:hidden" />
        {chtejiPlatit.slice(0, 2).map(s => (
          <button key={`p${s.stul.id}`} type="button" onClick={() => onStul(s)} className="chip chip-ok !h-11 !px-3.5 !text-[15px] gap-2">
            <Icon name="receipt" size={16} />{t('{stul} chce platit', { stul: celeJmeno(s.stul.name, t) })}
          </button>
        ))}
        {neodeslano.slice(0, 2).map(s => (
          <button key={`o${s.stul.id}`} type="button" onClick={() => onStul(s)} className="chip chip-wait !h-11 !px-3.5 !text-[15px] gap-2">
            <Icon name="send" size={16} />{t('{stul} · neodesláno', { stul: celeJmeno(s.stul.name, t) })}
          </button>
        ))}
        {can.floorplan && <Button variant="secondary" icon="pencil" onClick={onEditor}>{t('Upravit stoly')}</Button>}
      </div>

      {stoly.length === 0 ? (
        <div className="card p-8 text-center text-black/60 space-y-3">
          <p>{t('Podnik zatím nemá stoly. Účet jde otevřít i bez stolu přes Nový účet.')}</p>
          {can.floorplan && <Button variant="primary" icon="plus" onClick={onEditor}>{t('Přidat stoly')}</Button>}
        </div>
      ) : (
        <div className="space-y-5">
          {sekce.map(sk => (
            <section key={sk.id ?? 'x'} aria-label={sk.name ?? t('Stoly')}>
              {sk.name && <h2 className="t-label mb-2">{sk.name}<span className="ml-2 tabular-nums text-black/60">{sk.stoly.reduce((a, s) => a + s.ucty.length, 0) ? t('{n, plural, one {# účet} few {# účty} other {# účtů}}', { n: sk.stoly.reduce((a, s) => a + s.ucty.length, 0) }) : ''}</span></h2>}
              <ul className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(164px,1fr))] max-sm:grid-cols-2">
                {sk.stoly.map(s => <li key={s.stul.id}><Dlazdice s={s} now={now} price={price} minuty={minuty} onStul={onStul} /></li>)}
              </ul>
            </section>
          ))}
        </div>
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
  if (!s.ucty.length) return `${celeJmeno(s.stul.name, t)} · ${t('Volný')}`;
  return [celeJmeno(s.stul.name, t), price(s.total), minuty(minutOd(s.od, now)), s.chcePlatit ? t('Chce platit') : '', s.kOdeslani ? t('Čeká na odeslání') : ''].filter(Boolean).join(' · ');
}

/** 72 → „1:12", 8 → „0:08" (čas u stolu jako na hodinkách). */
function hodinMinut(min: number): string { return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`; }

/** Jedna dlaždice stolu: jméno velké vlevo, obsluha vpravo nahoře, částka, čas a hosté; čip jen u „k odeslání" a „chce platit". */
function Dlazdice({ s, now, price, minuty, onStul }: { s: StavStolu; now: number; price: (n: number) => string; minuty: (n: number) => string; onStul: (s: StavStolu) => void }) {
  const t = useT('kiosk');
  const obsazeny = s.ucty.length > 0;
  const min = minutOd(s.od, now);
  const dlouho = obsazeny && min >= DLOUHO_SEDI_MIN;
  const stav: 'volny' | 'otevreny' | 'odeslat' | 'platit' = !obsazeny ? 'volny' : s.chcePlatit ? 'platit' : s.kOdeslani > 0 ? 'odeslat' : 'otevreny';
  // Kolo 2 štafety (vzhled 6): všechny dlaždice mají STEJNOU výšku a tři řádky (jméno + stav, částka, čas
  // + obsluha) — stavový čip dřív přidával čtvrtý řádek a mřížka se rozjížděla. Méně linek: volný stůl je
  // tichá jamka bez čárkovaného rámu, obsazený bílá karta se stínem bez silné černé linky; stav nese výplň
  // (jantarová = čeká na odeslání, limetka = chce platit) a malý odznak vpravo nahoře.
  // N75: s odznakem zbyde na jméno míň místa („Loung…“) — delší jméno se napíše menším písmem na dva řádky, výška dlaždice se nemění.
  const odznak = stav === 'odeslat' || stav === 'platit';
  const pismo = s.stul.name.length > (odznak ? 9 : 10) ? 'text-[17px] leading-[1.15] line-clamp-2 [overflow-wrap:anywhere]'
    : odznak && s.stul.name.length > 6 ? 'text-[20px] max-[359px]:text-[16px] leading-[1.15] line-clamp-2' : 'text-[24px] leading-tight truncate';
  const plocha = {
    volny: 'well',
    otevreny: 'bg-[var(--surface)] border border-[var(--surface-line)] shadow-[shadow:var(--shadow-card)]',
    odeslat: 'bg-[var(--wait-bg)] border border-[var(--wait-ink)]/40 shadow-[shadow:var(--shadow-card)]',
    // N42: limetka má vždy inkoustový text — v tmavém motivu by zděděná světlá barva na limetce nebyla čitelná.
    platit: 'bg-[var(--lime)] on-accent shadow-[shadow:var(--shadow-card)]',
  }[stav];
  const tlumeny = stav === 'platit' ? 'on-accent' : stav === 'odeslat' ? 'text-[var(--wait-ink)]' : 'text-black/65';
  return (
    <button type="button" onClick={() => onStul(s)} aria-label={popisStolu(s, t, price, minuty, now)}
      className={`w-full h-[116px] rounded-[var(--r-lg)] px-3.5 py-3 text-left flex flex-col transition active:scale-[0.97] ${plocha}`}>
      <span className="flex items-start justify-between gap-2">
        <span className={`min-w-0 font-bold tracking-tight ${pismo} ${obsazeny ? '' : 'text-black/70'}`}>{s.stul.name}</span>
        {stav === 'odeslat' && (
          <span aria-hidden className="shrink-0 h-7 px-2 rounded-full bg-[var(--surface)] text-[var(--wait-ink)] text-sm font-bold tabular-nums inline-flex items-center gap-1">
            <Icon name="send" size={14} />{s.kOdeslani}
          </span>
        )}
        {stav === 'platit' && (
          <span aria-hidden className="shrink-0 h-8 w-8 rounded-full bg-[#16181A] text-white grid place-items-center"><Icon name="receipt" size={18} strokeWidth={2.2} /></span>
        )}
      </span>
      {obsazeny ? (
        <>
          <span className="mt-0.5 text-[22px] leading-tight font-bold tabular-nums tracking-tight whitespace-nowrap">{price(s.total)}</span>
          <span className="mt-auto flex items-center justify-between gap-2">
            <span className={`text-sm tabular-nums inline-flex items-center gap-1 whitespace-nowrap ${tlumeny} ${dlouho ? 'font-bold' : ''}`}>
              <Icon name="clock" size={14} />{hodinMinut(min)}
              {s.hoste != null && s.hoste > 0 && <><Icon name="users" size={14} className="ml-1.5" />{s.hoste}</>}
            </span>
            {s.obsluha && <span aria-hidden className={`shrink-0 max-[359px]:hidden text-sm font-bold ${tlumeny}`}>{inicialy(s.obsluha)}</span>}
          </span>
        </>
      ) : (
        <span className="mt-auto text-[15px] tabular-nums text-black/65">{t('{n, plural, one {# místo} few {# místa} other {# míst}}', { n: s.stul.seats })}</span>
      )}
    </button>
  );
}

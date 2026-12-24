'use client';

// Účty: všechny otevřené účty jako dlaždice (stůl nebo jméno, částka, jak dlouho, obsluha, co čeká na odeslání).
import { useMemo } from 'react';
import { EmptyState } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { otevreneUcty, nazevUctu, minutOd, pocetKusu, kOdeslani } from '@/lib/terminalKlient';
import type { TerminalSnap } from '@/lib/terminalStore';
import { useNow } from '../KioskShiftGate';
import { celeJmeno, useTrvani } from './PlanObrazovka';

export default function UctyObrazovka({ snap, onUcet }: { snap: TerminalSnap; onUcet: (uid: string) => void }) {
  const t = useT('kiosk');
  const price = usePrice();
  const now = useNow(30_000);
  const minuty = useTrvani();
  const ucty = useMemo(() => otevreneUcty(snap.ucty).filter(b => b.items.some(i => i.status === 'active') || b.id != null), [snap.ucty]);
  const soucet = ucty.reduce((a, b) => a + b.summary.total, 0);
  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="t-section">{t('Otevřené účty')}</h2>
        {ucty.length > 0 && <p className="t-meta tabular-nums">{t('{n, plural, one {# účet} few {# účty} other {# účtů}}', { n: ucty.length })} · {price(Math.round(soucet * 100) / 100)}</p>}
      </div>
      {ucty.length === 0 ? (
        <EmptyState icon="receipt" title={t('Žádný otevřený účet')} hint={t('Nový účet založíš tlačítkem dole nebo klepnutím na stůl v plánu.')} />
      ) : (
        <ul className="grid gap-3 max-sm:gap-2 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
          {ucty.map(b => {
            const ceka = kOdeslani(b);
            const chce = snap.preducet[b.uid] != null;
            return (
              <li key={b.uid}>
                <button type="button" onClick={() => onUcet(b.uid)}
                  className="card w-full h-full min-h-[132px] max-sm:min-h-0 p-4 max-sm:py-3 justify-start text-left flex flex-col gap-1 transition active:scale-[0.98] hover:bg-black/[0.02]">
                  <span className="flex items-start justify-between gap-2">
                    <span className="t-card truncate">{celeJmeno(nazevUctu(b, t('Rychlý účet')), t)}</span>
                    {b.name && b.tableName && <span className="text-sm text-black/60 truncate max-sm:mr-auto">{b.tableName}</span>}
                    <span className="sm:hidden shrink-0 text-xl leading-tight font-bold tabular-nums tracking-tight">{price(b.summary.total)}</span>
                  </span>
                  <span className="text-2xl font-bold tabular-nums tracking-tight max-sm:hidden">{price(b.summary.total)}</span>
                  <span className="text-sm text-black/60 tabular-nums inline-flex items-center gap-1.5 flex-wrap">
                    <Icon name="clock" size={14} />{minuty(minutOd(b.openedAt, now))}
                    <span aria-hidden>·</span>{t('{n} ks', { n: pocetKusu(b) })}
                    {b.waiterName && <><span aria-hidden>·</span>{b.waiterName}</>}
                  </span>
                  {(ceka > 0 || chce) && (
                    <span className="flex gap-1.5 flex-wrap pt-1">
                      {chce && <span className="chip chip-ok chip-sm">{t('Chce platit')}</span>}
                      {ceka > 0 && <span className="chip chip-wait chip-sm">{t('Neodesláno: {n}', { n: ceka })}</span>}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

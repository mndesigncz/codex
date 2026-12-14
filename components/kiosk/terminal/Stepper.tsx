'use client';

// Množství −/+ s 44px terči (dotykové plochy kiosku); číslo je tabulární, ať neposkakuje.
import { Icon } from '../../Icons';

export function Stepper({ value, onMinus, onPlus, minusLabel, plusLabel, velky = false, minusVypnuto = false, plusVypnuto = false, minusKos = false }: {
  value: number; onMinus: () => void; onPlus: () => void; minusLabel: string; plusLabel: string; velky?: boolean; minusVypnuto?: boolean; plusVypnuto?: boolean;
  /** Mínus se tváří jako koš (u posledního kusu: další klepnutí řádek odebere). */
  minusKos?: boolean;
}) {
  const tlacitko = `grid place-items-center rounded-full bg-black/[0.06] transition active:scale-90 hover:bg-black/[0.1] disabled:opacity-40 ${velky ? 'h-14 w-14' : 'h-11 w-11'}`;
  const kos = 'text-[var(--bad-ink)]', ink = 'text-[#16181A]';
  return (
    <div className="inline-flex items-center gap-1">
      <button type="button" className={`${tlacitko} ${minusKos ? kos : ink}`} onClick={onMinus} disabled={minusVypnuto} aria-label={minusLabel}><Icon name={minusKos ? 'trash' : 'minus'} size={velky ? 24 : 20} /></button>
      <span className={`${velky ? 'min-w-10 text-2xl' : 'min-w-8 text-base'} text-center font-bold tabular-nums`} aria-live="polite">{Math.round(value * 1000) / 1000}</span>
      <button type="button" className={`${tlacitko} ${ink}`} onClick={onPlus} disabled={plusVypnuto} aria-label={plusLabel}><Icon name="plus" size={velky ? 24 : 20} /></button>
    </div>
  );
}

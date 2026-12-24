'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../Icons';
import { useJazyk, useT } from '@/lib/i18n/client';
import { fmtDatum } from '@/lib/i18n/format';
import { LOCALE_PRO_JAZYK } from '@/lib/i18n/config';
import type { Jazyk } from '@/lib/i18n/config';

// Přepínač měsíce: ‹ Září 2026 ›.
//
// Finance, Rozvrh, Uzávěrky i Všechny podniky si ho kreslily samy, každý
// trochu jinak — jednou v tónované pilulce, jednou holé šipky vedle nadpisu,
// jednou s popiskem „title" místo `aria-label`, takže odečítač slyšel jen
// „tlačítko". Tady je ta převažující podoba: pilulka `glass`, kulaté šipky
// `btn-icon`, název měsíce uprostřed s pevnou minimální šířkou, aby šipky
// při přepnutí z „Května" na „Listopad" neuskakovaly.

/** „2026-09" posunuté o `o` měsíců. Počítá se v místním čase na 1. dni, takže přechod roku ani délka měsíce nevadí. */
export function posunMesic(mesic: string, o: number): string {
  const [y, m] = mesic.split('-').map(Number);
  const d = new Date(y, m - 1 + o, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** „2026-09" → „září 2026". Velké písmeno na začátku dodá `cz-sentence`, ne `capitalize` (to by zvětšilo každé slovo). */
export function nazevMesice(mesic: string, jazyk: Jazyk): string {
  const [y, m] = mesic.split('-').map(Number);
  return fmtDatum(`${y}-${String(m).padStart(2, '0')}-01`, { jazyk, styl: 'mesic' });
}

/** „2026-12" → „pro 2026" / „Dez. 2026" — když se celý název mezi šipky nevejde. */
export function nazevMesiceKratce(mesic: string, jazyk: Jazyk): string {
  const [y, m] = mesic.split('-').map(Number);
  // Měsíc a rok se skládají ručně: `month: 'short'` spolu s rokem dá v češtině celé „prosinec 2026"
  // a ve slovenštině „12/2026" (zvyklost ICU), samotný měsíc je ale všude zkratka („pro", „Dez", „gru").
  const zkratka = new Intl.DateTimeFormat(LOCALE_PRO_JAZYK[jazyk], { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
  return `${zkratka.replace(/\.$/, '')} ${y}`;
}
/** „2026-12" → „12/2026" — poslední stupeň pro 320 px vedle dalších tlačítek. */
export function mesicCislem(mesic: string): string {
  const [y, m] = mesic.split('-').map(Number);
  return `${m}/${y}`;
}

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Přepínač měsíce se šipkami. Pro obrazovky, které ukazují jeden měsíc
 * (Finance, Rozvrh, Uzávěrky, přehled organizace). Hodnota je „RRRR-MM";
 * `min`/`max` zamknou šipku na kraji (třeba budoucí měsíce, kde nic není).
 * Rychlé skoky („Tento měsíc") patří vedle, ne dovnitř.
 */
export function MonthNav({ value, onChange, min, max, velikost = 'm', className = '' }: {
  value: string;
  onChange: (mesic: string) => void;
  min?: string;
  max?: string;
  /** m = 44 (stránka, toolbar vedle „Filtry"), s = 36 (v kartě — P6: MonthNav v kartě je stupeň S). */
  velikost?: 's' | 'm';
  className?: string;
}) {
  const t = useT('spolecne');
  const { jazyk } = useJazyk();
  // „RRRR-MM" se dá porovnávat jako text — nuly na začátku drží pořadí.
  const naZacatku = !!min && value <= min;
  const naKonci = !!max && value >= max;
  // Šipka na kraji je `aria-disabled`, ne `disabled`: kdo došel šipkou
  // z klávesnice na poslední měsíc, nesmí o fokus přijít (zakázané tlačítko
  // prohlížeč odfokusuje a Tab pak začíná od začátku stránky).
  // N17: v Rozvrhu na telefonu stojí vedle přepínače „Filtry" a přepínač pohledu, na název zbylo
  // 60 px a bylo vidět „Prosinec …" (na 320 px „D…") — rok se člověk nedozvěděl. Název se proto
  // zkracuje po stupních podle skutečného místa: „Prosinec 2026" → „pro 2026" → „12/2026".
  // Neviditelné měřítko nese všechny tři podoby; odečítač slyší vždy celý název.
  const plne = nazevMesice(value, jazyk);
  const kratce = nazevMesiceKratce(value, jazyk);
  const cislem = mesicCislem(value);
  const misto = useRef<HTMLSpanElement>(null);
  const meritko = useRef<HTMLSpanElement>(null);
  const [stupen, setStupen] = useState<0 | 1 | 2>(0);
  useIsoLayoutEffect(() => {
    const el = misto.current, m = meritko.current;
    if (!el || !m) return;
    const zmer = () => {
      const cs = getComputedStyle(el);
      const volno = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const [a, b] = [...m.children].map(x => (x as HTMLElement).getBoundingClientRect().width);
      setStupen(a <= volno + 0.5 ? 0 : b <= volno + 0.5 ? 1 : 2);
    };
    zmer();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(zmer);
    ro.observe(el);
    return () => ro.disconnect();
  }, [plne, kratce]);
  const zamcena = 'aria-disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:active:scale-100';
  return (
    <div role="group" aria-label={t('Měsíc')}
      // v4 (P6/P7): celková výška 44 (stupeň M) — šipky 36 v dráze s odsazením 3 + linkou 1;
      // dřív 46 a vedle tlačítka „Filtry" 36 tři výšky v jedné řadě.
      className={`flex items-center gap-1 glass rounded-full ${velikost === 's' ? 'h-9 p-[2px] [&>button]:!h-[1.875rem] [&>button]:!w-[1.875rem]' : 'h-11 p-[3px]'} min-w-0 w-full sm:w-fit ${className}`}>
      <button type="button" onClick={() => { if (!naZacatku) onChange(posunMesic(value, -1)); }}
        aria-disabled={naZacatku || undefined}
        aria-label={t('Předchozí měsíc')} className={`tap-target btn-icon ${zamcena}`}>
        <Icon name="chevronRight" size={16} className="rotate-180" />
      </button>
      {/* aria-live: po přepnutí odečítač řekne nový měsíc, jinak by po
          stisku šipky bylo ticho a člověk by nevěděl, kde je. */}
      <span ref={misto} aria-live="polite" data-mesic-stupen={stupen} title={stupen ? plne : undefined}
        className="relative px-2 min-w-0 sm:min-w-[9rem] flex-1 text-center text-sm font-semibold cz-sentence text-[#16181A] whitespace-nowrap overflow-hidden tabular-nums">
        {stupen === 0 ? plne : <><span className="sr-only">{plne}</span><span aria-hidden>{stupen === 1 ? kratce : cislem}</span></>}
        <span ref={meritko} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 flex flex-col items-start whitespace-nowrap">
          <span>{plne}</span><span>{kratce}</span>
        </span>
      </span>
      <button type="button" onClick={() => { if (!naKonci) onChange(posunMesic(value, 1)); }}
        aria-disabled={naKonci || undefined}
        aria-label={t('Další měsíc')} className={`tap-target btn-icon ${zamcena}`}>
        <Icon name="chevronRight" size={16} />
      </button>
    </div>
  );
}

export default MonthNav;

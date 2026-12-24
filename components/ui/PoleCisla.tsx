'use client';

// Číselné pole, které rozumí čárce i tečce bez ohledu na jazyk prohlížeče.
//
// Náhrada za <input type="number"> / <Input type="number">: stejné atributy
// (value, onChange s `e.target.value`, min, max, step, required…), ale pole je
// textové. type="number" čte desetinnou čárku podle jazyka PROHLÍŽEČE, takže
// na telefonu v angličtině z „123,50" udělal 12 350 (nález N2). Tady:
//  • čárka i tečka jsou desetinný oddělovač, mezery se zahodí; vložené „1.250,50" se
//    čte jako 1250,5 a zápis, který jde číst dvojím způsobem („1.250"), pole odmítne
//    viditelnou hláškou (N62) — řád se nikdy nezmění potichu;
//  • rodič dostane v `e.target.value` vždy řetězec pro `Number()`, už zaokrouhlený
//    na místa pole („124" z „123,50" v poli celých korun) — nic dalšího si z něj
//    nečistí (N61: `.replace(/\D/g, '')` z „123.50" dělal 12350);
//  • pole celých čísel (výchozí, kasa se vede v celých korunách) zlomek při
//    opuštění pole VIDITELNĚ zaokrouhlí, ne potichu až při výpočtu;
//  • min / max / step / required hlásí česky (setCustomValidity), ne anglickou
//    bublinou prohlížeče; šipky ↑ ↓ mění hodnotu o krok jako dřív.
// Logika je v lib/cisloZPole.ts (testy), kontrola scripts/check-decimal-inputs.mjs.

import React, { useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useJazyk, useT } from '@/lib/i18n/client';
import { LOCALE_PRO_JAZYK } from '@/lib/i18n/config';
import { cisloDoPole, cisloZPole, hodnotaProRodice, ocistiPsaneCislo, rozeberPsaneCislo, textDrziHodnotu, textZRodice, vadaCisla, zaokrouhliNaMista } from '@/lib/cisloZPole';
import { HlaskaPoleKontext } from './Field';

export interface PoleCislaProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'defaultValue' | 'min' | 'max' | 'step' | 'inputMode'> {
  /** Řízená hodnota. Bez ní (jen `defaultValue`) si pole drží text samo, jako neřízený input. */
  value?: string | number | null;
  defaultValue?: string | number | null;
  min?: number;
  max?: number;
  step?: number;
  /** Kolik desetinných míst pole bere (výchozí 0 = celé číslo). */
  desetinna?: number;
  /** Bez třídy `.field` (pole s vlastním vzhledem, dřív holý <input>). */
  bezTridy?: boolean;
}

/** Hláška pole, které nestojí ve `Field`: bublina pod polem (přes portál, ať ji neořízne tabulka ani okno). */
function Bublina({ pole, text }: { pole: React.RefObject<HTMLInputElement | null>; text: string }) {
  const [misto, setMisto] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const zmer = () => {
      const r = pole.current?.getBoundingClientRect();
      if (r) setMisto({ left: Math.max(8, Math.min(r.left, window.innerWidth - 248)), top: r.bottom + 6 });
    };
    zmer();
    window.addEventListener('scroll', zmer, true);
    window.addEventListener('resize', zmer);
    return () => { window.removeEventListener('scroll', zmer, true); window.removeEventListener('resize', zmer); };
  }, [pole, text]);
  if (!misto || typeof document === 'undefined') return null;
  return createPortal(
    <p role="alert" data-chyba-pole="" style={{ left: misto.left, top: misto.top }}
      className="pointer-events-none fixed z-[95] max-w-[240px] rounded-xl bg-[#16181A] px-3 py-2 text-xs leading-snug text-white shadow-[shadow:var(--shadow-float)]">{text}</p>,
    document.body,
  );
}

export const PoleCisla = React.forwardRef<HTMLInputElement, PoleCislaProps>(function PoleCisla(
  { value: rizena, defaultValue, onChange, onBlur, onKeyDown, min, max, step, required, desetinna = 0, bezTridy = false, className = '', ...rest }, ref,
) {
  const t = useT('spolecne');
  const { jazyk } = useJazyk();
  const carka = jazyk !== 'en';
  const volby = { desetinna, carka };
  const el = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => el.current as HTMLInputElement);
  const doFieldu = useContext(HlaskaPoleKontext);
  const [text, setText] = useState(() => textZRodice(rizena !== undefined ? rizena : defaultValue, volby));
  // Neřízené pole: „hodnota rodiče“ je to, co je napsáno.
  const value = rizena !== undefined ? rizena : hodnotaProRodice(text, volby);
  // Rodič hodnotu změnil jinak, než je napsáno (vynulování formuláře, předvyplnění, oříznutí na strop): převzít.
  // Dokud napsaný text tu hodnotu dává, zůstává přesně to, co člověk napsal („1,", „0,50", nejasné „1.250").
  const zobrazeno = textDrziHodnotu(text, value, volby) ? text : textZRodice(value, volby);
  useEffect(() => { if (zobrazeno !== text) setText(zobrazeno); }, [zobrazeno, text]);

  const vada = vadaCisla(zobrazeno, { required, min, max, step, desetinna, carka });
  // Minus v poli, kam záporné číslo nepatří: neztrácí se potichu (N69), pole to řekne.
  const zakazanyMinus = vada === 'pod' && min != null && min >= 0 && (cisloZPole(zobrazeno, volby) ?? 0) < 0;
  // Mez v hlášce s oddělovačem tisíců („Nejvýš 1 000 000.", N92) — v poli samotném se tisíce nepíšou.
  const mez = (n: number | null | undefined) => (n == null ? '' : new Intl.NumberFormat(LOCALE_PRO_JAZYK[jazyk], { maximumFractionDigits: 6 }).format(n));
  const hlaska = vada === 'chybi' ? t('Vyplň číslo.')
    : vada === 'nejasne' ? t('„{co}“ jde číst dvojím způsobem. Napiš číslo bez oddělovače tisíců, třeba 1250,5.', { co: zobrazeno })
    : zakazanyMinus ? t('Záporné číslo sem nepatří.')
    : vada === 'pod' ? t('Nejméně {n}.', { n: mez(min) })
    : vada === 'nad' ? t('Nejvýš {n}.', { n: mez(max) })
    : vada === 'krok' ? (step != null && step !== 1 ? t('Číslo po {n}.', { n: cisloDoPole(step, carka) }) : t('Jen celé číslo.'))
    : '';
  useEffect(() => { el.current?.setCustomValidity(hlaska); }, [hlaska]);
  // Co se neuloží tak, jak je napsáno, musí být vidět hned, ne až po odeslání.
  const viditelna = vada === 'nejasne' || zakazanyMinus ? hlaska : '';
  useEffect(() => { doFieldu?.(viditelna); return () => doFieldu?.(''); }, [doFieldu, viditelna]);

  /** Událost ve tvaru, který rodič čekal od type="number": `e.target.value` je řetězec pro Number(). */
  const sHodnotou = <E extends React.SyntheticEvent<HTMLInputElement>>(e: E, hodnota: string): E => {
    // Skutečný prvek s podvrženou `value` (ostatní vlastnosti a metody jdou na prvek).
    const cil = new Proxy(e.currentTarget, {
      get: (prvek, klic) => {
        if (klic === 'value') return hodnota;
        const v = Reflect.get(prvek, klic, prvek);
        return typeof v === 'function' ? v.bind(prvek) : v;
      },
    });
    return Object.create(e, { target: { value: cil, enumerable: true }, currentTarget: { value: cil, enumerable: true } }) as E;
  };
  const nastav = (e: React.SyntheticEvent<HTMLInputElement>, novy: string) => {
    setText(novy);
    onChange?.(sHodnotou(e, hodnotaProRodice(novy, volby)) as React.ChangeEvent<HTMLInputElement>);
  };
  /** Víc míst, než pole bere: text se srovná na číslo, které šlo rodiči (kasa je v celých korunách). */
  const srovnej = (e: React.SyntheticEvent<HTMLInputElement>): string => {
    const n = cisloZPole(zobrazeno, volby);
    if (n == null) return zobrazeno;
    const z = zaokrouhliNaMista(n, desetinna);
    if (z === n) return zobrazeno;
    const konecny = cisloDoPole(z, carka);
    nastav(e, konecny);
    return konecny;
  };

  return (
    <>
    <input
      ref={el}
      {...rest}
      type="text"
      // Záporné číslo: číselná ani desetinná klávesnice iPhonu minus nemá (N69), proto plná.
      inputMode={min != null && min < 0 ? 'text' : desetinna > 0 ? 'decimal' : 'numeric'}
      autoComplete={rest.autoComplete ?? 'off'}
      required={required}
      // Pro kontroly a odečítač: je to číslo s mezemi, i když pole je textové.
      data-pole-cisla=""
      aria-invalid={rest['aria-invalid'] ?? (vada && vada !== 'chybi' ? true : undefined)}
      className={bezTridy ? className : `field ${className}`}
      value={zobrazeno}
      onChange={e => nastav(e, ocistiPsaneCislo(e.target.value, volby))}
      onBlur={e => {
        // Zaokrouhlit TEĎ a viditelně; rodič tu hodnotu má už od psaní.
        const konecny = srovnej(e);
        onBlur?.(sHodnotou(e, hodnotaProRodice(konecny, volby)));
      }}
      onKeyDown={e => {
        // Enter odesílá bez opuštění pole: ať je vidět, co se odeslalo.
        if (e.key === 'Enter') srovnej(e);
        onKeyDown?.(e);
        if (e.defaultPrevented || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || rest.readOnly || rest.disabled) return;
        e.preventDefault();
        const krok = step != null && step > 0 ? step : 1;
        let n = (cisloZPole(zobrazeno, volby) ?? (min != null && min > 0 ? min - krok : 0)) + (e.key === 'ArrowUp' ? krok : -krok);
        if (min != null) n = Math.max(min, n);
        if (max != null) n = Math.min(max, n);
        nastav(e, cisloDoPole(zaokrouhliNaMista(n, Math.max(desetinna, 4)), carka));
      }}
    />
    {viditelna && !doFieldu && <Bublina pole={el} text={viditelna} />}
    </>
  );
});

export default PoleCisla;

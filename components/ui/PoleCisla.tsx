'use client';

// Číselné pole, které rozumí čárce i tečce bez ohledu na jazyk prohlížeče.
//
// Náhrada za <input type="number"> / <Input type="number">: stejné atributy
// (value, onChange s `e.target.value`, min, max, step, required…), ale pole je
// textové. type="number" čte desetinnou čárku podle jazyka PROHLÍŽEČE, takže
// na telefonu v angličtině z „123,50" udělal 12 350 (nález N2). Tady:
//  • čárka i tečka jsou desetinný oddělovač, mezery se zahodí;
//  • rodič dostane v `e.target.value` vždy řetězec pro `Number()` („123.50"),
//    takže stávající výpočty zůstávají;
//  • pole celých čísel (výchozí, kasa se vede v celých korunách) zlomek při
//    opuštění pole VIDITELNĚ zaokrouhlí, ne potichu až při výpočtu;
//  • min / max / step / required hlásí česky (setCustomValidity), ne anglickou
//    bublinou prohlížeče; šipky ↑ ↓ mění hodnotu o krok jako dřív.
// Logika je v lib/cisloZPole.ts (testy), kontrola scripts/check-decimal-inputs.mjs.

import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useJazyk, useT } from '@/lib/i18n/client';
import { cisloDoPole, cisloZPole, normalizujPsaneCislo, ocistiPsaneCislo, stejneCislo, vadaCisla, zaokrouhliNaMista } from '@/lib/cisloZPole';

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

export const PoleCisla = React.forwardRef<HTMLInputElement, PoleCislaProps>(function PoleCisla(
  { value: rizena, defaultValue, onChange, onBlur, onKeyDown, min, max, step, required, desetinna = 0, bezTridy = false, className = '', ...rest }, ref,
) {
  const t = useT('spolecne');
  const { jazyk } = useJazyk();
  const carka = jazyk !== 'en';
  const volby = { desetinna, zaporne: min != null && min < 0 };
  const el = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => el.current as HTMLInputElement);
  const [text, setText] = useState(() => cisloDoPole(rizena !== undefined ? rizena : defaultValue, carka));
  // Neřízené pole: „hodnota rodiče“ je to, co je napsáno.
  const value = rizena !== undefined ? rizena : normalizujPsaneCislo(text, volby);
  // Rodič hodnotu změnil jinak, než je napsáno (vynulování formuláře, předvyplnění, zaokrouhlení): převzít.
  // Dokud je to totéž číslo, zůstává přesně to, co člověk napsal („1," nebo „0,50").
  const zobrazeno = stejneCislo(text, value) ? text : cisloDoPole(value, carka);
  useEffect(() => { if (zobrazeno !== text) setText(zobrazeno); }, [zobrazeno, text]);

  const vada = vadaCisla(zobrazeno, { required, min, max, step, desetinna });
  const hlaska = vada === 'chybi' ? t('Vyplň číslo.')
    : vada === 'pod' ? t('Nejméně {n}.', { n: cisloDoPole(min, carka) })
    : vada === 'nad' ? t('Nejvýš {n}.', { n: cisloDoPole(max, carka) })
    : vada === 'krok' ? (step != null && step !== 1 ? t('Číslo po {n}.', { n: cisloDoPole(step, carka) }) : t('Jen celé číslo.'))
    : '';
  useEffect(() => { el.current?.setCustomValidity(hlaska); }, [hlaska]);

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
    onChange?.(sHodnotou(e, normalizujPsaneCislo(novy, volby)) as React.ChangeEvent<HTMLInputElement>);
  };

  return (
    <input
      ref={el}
      {...rest}
      type="text"
      inputMode={desetinna > 0 || volby.zaporne ? 'decimal' : 'numeric'}
      autoComplete={rest.autoComplete ?? 'off'}
      required={required}
      // Pro kontroly a odečítač: je to číslo s mezemi, i když pole je textové.
      data-pole-cisla=""
      aria-invalid={rest['aria-invalid'] ?? (vada && vada !== 'chybi' ? true : undefined)}
      className={bezTridy ? className : `field ${className}`}
      value={zobrazeno}
      onChange={e => nastav(e, ocistiPsaneCislo(e.target.value, volby))}
      onBlur={e => {
        // Víc míst, než pole bere: zaokrouhlit TEĎ a viditelně (kasa je v celých korunách).
        let konecny = zobrazeno;
        const n = cisloZPole(zobrazeno, volby);
        if (n != null) {
          const z = zaokrouhliNaMista(n, desetinna);
          if (z !== n) { konecny = cisloDoPole(z, carka); nastav(e, konecny); }
        }
        onBlur?.(sHodnotou(e, normalizujPsaneCislo(konecny, volby)));
      }}
      onKeyDown={e => {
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
  );
});

export default PoleCisla;

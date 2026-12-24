'use client';

// Textové pole s našeptáváním: člověk píše volně a nabídka pod polem mu to
// zkrátí. Na rozdíl od SearchField si nic nepamatuje a výběr vrací celý návrh
// (ne jen text), takže se z něj dá doplnit jednotka nebo cena.
//
// Klávesnice: ↓/↑ návrhy, Enter vybere zvýrazněný (jinak ho dostane volající),
// Esc zavře jen nabídku, ne okno. Palec: řádek 48 px, klepnutí pole neopustí.

import { useEffect, useId, useRef, useState } from 'react';

export interface NavrhNaseptavace<T> { klic: string; nazev: string; popis?: string; hodnota: T }

export function Naseptavac<T>({ id, value, onChange, navrhy, onVyber, onEnter, onBlur, ariaLabel, ariaNabidka, placeholder, invalid, disabled, autoFocus, maxLength = 120, className = '', enterKeyHint, inputRef }: {
  id?: string;
  value: string;
  onChange: (text: string) => void;
  /** Návrhy k právě napsanému textu (filtruje volající). */
  navrhy: NavrhNaseptavace<T>[];
  onVyber: (n: NavrhNaseptavace<T>) => void;
  /** Enter bez zvýrazněného návrhu (třeba „na další pole"). */
  onEnter?: () => void;
  onBlur?: () => void;
  ariaLabel?: string;
  /** Jméno nabídky pro odečítač. */
  ariaNabidka: string;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  className?: string;
  enterKeyHint?: 'next' | 'done' | 'enter';
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const uid = useId();
  const [otevreno, setOtevreno] = useState(false);
  const [aktivni, setAktivni] = useState(-1);
  const obal = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const vidim = otevreno && !disabled && navrhy.length > 0;

  useEffect(() => {
    if (!vidim) return;
    const mimo = (e: PointerEvent) => { if (!obal.current?.contains(e.target as Node)) setOtevreno(false); };
    // Okno (lib/useModal) poslouchá Escape v zachytávací fázi na dokumentu; tady se zastaví o krok dřív.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !obal.current?.contains(document.activeElement)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      setOtevreno(false); setAktivni(-1);
    };
    document.addEventListener('pointerdown', mimo);
    window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', mimo); window.removeEventListener('keydown', esc, true); };
  }, [vidim]);

  // Nabídka pod posledním polem by jinak zůstala pod hranou okna nebo pod klávesnicí. Dosouvá se
  // při každé změně své výšky (N50): po dalším písmenu bývá seznam vyšší a spodek by zůstal pod hranou.
  useEffect(() => {
    const el = panel.current;
    if (!vidim || !el) return;
    const dosun = () => el.scrollIntoView({ block: 'nearest' });
    dosun();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(dosun) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [vidim]);

  useEffect(() => {
    if (aktivni >= 0) panel.current?.querySelector(`[data-poradi="${aktivni}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [aktivni]);

  const vyber = (n: NavrhNaseptavace<T>) => { setOtevreno(false); setAktivni(-1); onVyber(n); };

  return (
    <div ref={obal} className={`relative min-w-0 ${className}`}>
      <input ref={inputRef} id={id} type="text" role="combobox" autoComplete="off" autoCorrect="off" spellCheck={false}
        aria-label={ariaLabel} aria-autocomplete="list" aria-expanded={vidim} aria-controls={vidim ? `${uid}-n` : undefined}
        aria-activedescendant={vidim && aktivni >= 0 ? `${uid}-${aktivni}` : undefined} aria-invalid={invalid || undefined}
        value={value} placeholder={placeholder} disabled={disabled} autoFocus={autoFocus} maxLength={maxLength} enterKeyHint={enterKeyHint}
        onChange={e => { onChange(e.target.value); setOtevreno(true); setAktivni(-1); }}
        onFocus={() => setOtevreno(true)}
        onBlur={e => { if (!obal.current?.contains(e.relatedTarget as Node)) { setOtevreno(false); setAktivni(-1); onBlur?.(); } }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' && navrhy.length) { e.preventDefault(); setOtevreno(true); setAktivni(a => (a + 1) % navrhy.length); }
          else if (e.key === 'ArrowUp' && vidim) { e.preventDefault(); setAktivni(a => (a <= 0 ? navrhy.length - 1 : a - 1)); }
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (vidim && aktivni >= 0 && navrhy[aktivni]) vyber(navrhy[aktivni]);
            else { setOtevreno(false); onEnter?.(); }
          }
        }}
        className="field" />
      {vidim && (
        // N50: výška na šest běžných řádků (víc jich našeptávač nedává). Dřív 240 px uřízlo pátý návrh
        // v půlce a šestý nebyl vidět vůbec; panel se po otevření sám dosune nad patičku okna.
        <div ref={panel} id={`${uid}-n`} role="listbox" aria-label={ariaNabidka}
          // Příjezd panel zmenšuje (transform), takže první dosunutí měří menší obdélník: po doběhnutí znovu.
          onAnimationEnd={e => { if (e.target === e.currentTarget) e.currentTarget.scrollIntoView({ block: 'nearest' }); }}
          className="absolute z-30 left-0 right-0 mt-1.5 card p-1.5 shadow-[shadow:var(--shadow-float)] pop-in origin-top max-h-[min(20rem,55vh)] overflow-y-auto overscroll-contain scrollbar-thin scroll-mb-3">
          {navrhy.map((n, i) => (
            // Fokus zůstává v poli (preventDefault na stisku), ať na telefonu neproblikne klávesnice.
            <button key={n.klic} id={`${uid}-${i}`} data-poradi={i} type="button" role="option" aria-selected={i === aktivni} tabIndex={-1}
              onPointerDown={e => { if (e.pointerType === 'mouse') e.preventDefault(); }} onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setAktivni(i)} onClick={() => vyber(n)}
              className={`w-full min-h-12 flex flex-col justify-center rounded-xl px-3 py-1.5 text-left transition-colors ${i === aktivni ? 'bg-black/[0.05]' : ''}`}>
              <span className="block max-w-full text-[15px] leading-snug text-[#16181A] break-words">{n.nazev}</span>
              {n.popis && <span className="block max-w-full truncate text-[13px] leading-snug text-black/55">{n.popis}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default Naseptavac;

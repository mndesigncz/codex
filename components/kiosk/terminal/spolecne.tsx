'use client';

// Terminál: malé společné kusy obrazovek — název chodu, inkoustová lišta dole, tlačítka v ní, odznak počtu.
// Inkoustová lišta je stejný tvar jako PlovouciLista (`.chrom-inkoust`, DESIGN „Komponenty“): v ní nejvýš jedna
// limetka (hlavní akce obrazovky), ostatní akce jsou tlumené pilulky `bg-white/10`.
import React, { useEffect } from 'react';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';

/** „1. chod“, „2. chod“, „S sebou“. */
export function useNazevChodu() {
  const t = useT('kiosk');
  return (chod: string | null | undefined) => {
    const c = chod ?? '1';
    if (c === 'takeaway') return t('S sebou');
    return t('{n}. chod', { n: c });
  };
}

/**
 * Toast si bere spodní odsazení z `--lista-vyska` (jako u PlovouciLista): hláška nesmí ležet přes spodní lištu.
 * Přes navigaci by navíc zůstala viset — ukazatel nad toastem mu zastaví odpočet.
 */
export function useMistoProListu(vyska: number | null) {
  useEffect(() => {
    if (vyska === null) return;
    const root = document.documentElement;
    root.style.setProperty('--lista-vyska', `calc(${vyska}px + env(safe-area-inset-bottom, 0px))`);
    return () => { root.style.removeProperty('--lista-vyska'); };
  }, [vyska]);
}

export function InkoustovaLista({ children, label, className = '' }: { children: React.ReactNode; label: string; className?: string }) {
  useMistoProListu(100);
  return (
    <div role="region" aria-label={label} className={`chrom-inkoust rounded-[var(--r-lg)] px-3 py-2.5 flex items-center gap-2 min-h-[72px] ${className}`}>
      {children}
    </div>
  );
}

/** Tlumená akce v inkoustové liště (52 px, pilulka). `hlavni` = limetka (jediná na obrazovce). */
export function ListaTlacitko({ icon, children, onClick, disabled, hlavni, pocet, label, className = '' }: {
  icon?: string; children: React.ReactNode; onClick?: () => void; disabled?: boolean; hlavni?: boolean; pocet?: number; label?: string; className?: string;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label}
      className={`h-[52px] shrink-0 rounded-full px-5 inline-flex items-center justify-center gap-2 text-base font-semibold whitespace-nowrap transition active:scale-[0.97] disabled:opacity-40 disabled:active:scale-100 ${hlavni ? 'bg-[#C8F542] on-accent hover:brightness-105' : 'bg-white/10 text-white hover:bg-white/[0.16]'} ${className}`}>
      {icon && <Icon name={icon} size={20} className="shrink-0" />}
      <span className="truncate">{children}</span>
      {pocet != null && pocet > 0 && (
        <span className="min-w-7 h-7 px-2 rounded-full bg-[#C8F542] on-accent text-sm font-bold grid place-items-center tabular-nums">{pocet}</span>
      )}
    </button>
  );
}

/** Odznak počtu (inkoust s limetkovým číslem, jako Badge) — na dlaždici a kategorii. */
export function PocetOdznak({ n, label, className = '' }: { n: number; label?: string; className?: string }) {
  if (!n) return null;
  return (
    <span aria-label={label} className={`min-w-7 h-7 px-2 rounded-full bg-[#16181A] text-[#C8F542] text-sm font-bold grid place-items-center tabular-nums ${className}`}>
      {Math.round(n * 100) / 100}
    </span>
  );
}

/** Pilulka-volba (kategorie, chod, počet hostů): 52 px, vybraná je inkoustová (`.seg-on`). */
export function Volba({ vybrano, onClick, children, className = '', ...rest }: { vybrano: boolean; onClick: () => void; children: React.ReactNode; className?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-pressed={vybrano} onClick={onClick} {...rest}
      className={`min-h-[52px] shrink-0 rounded-full px-5 inline-flex items-center justify-center gap-2 text-base font-semibold transition active:scale-[0.97] ${vybrano ? 'seg-on' : 'bg-black/[0.05] text-[#16181A] hover:bg-black/[0.08]'} ${className}`}>
      {children}
    </button>
  );
}

/**
 * Krátká nabídka nad spodní lištou: co se právě stalo a jedna akce k tomu („Vrátit zpět“, „Vytisknout bon“).
 * Sama po chvíli zmizí; křížkem jde zavřít hned. Není to potvrzení — práce pokračuje, i když si jí nikdo nevšimne.
 */
export function KratkaNabidka({ icon, text, akce, akceIcon, onAkce, onZavrit, zavritLabel, cekam }: {
  icon: string; text: React.ReactNode; akce: string; akceIcon?: string; onAkce: () => void; onZavrit: () => void; zavritLabel: string; cekam?: boolean;
}) {
  return (
    <div role="status" data-kratka-nabidka className="rounded-[var(--r-lg)] bg-[var(--surface)] border border-[var(--surface-line)] shadow-[shadow:var(--shadow-card)] pl-4 max-[359px]:pl-3 pr-1.5 py-1.5 flex items-center gap-2">
      <Icon name={icon} size={18} className="shrink-0 text-black/60 max-[359px]:hidden" />
      <span className="flex-1 min-w-0 font-semibold leading-tight text-pretty line-clamp-2 max-[359px]:text-[14px]">{text}</span>
      <button type="button" onClick={onAkce} disabled={cekam}
        className="h-11 shrink-0 rounded-full bg-[#16181A] text-white px-4 max-[359px]:px-3 inline-flex items-center gap-2 max-[359px]:gap-1.5 font-semibold whitespace-nowrap transition active:scale-[0.97] disabled:opacity-50">
        {akceIcon && <Icon name={akceIcon} size={17} className="shrink-0" />}{akce}
      </button>
      <button type="button" onClick={onZavrit} aria-label={zavritLabel} className="h-11 w-11 shrink-0 rounded-full grid place-items-center text-black/60 hover:bg-black/[0.05]"><Icon name="close" size={18} /></button>
    </div>
  );
}

/**
 * N53: okno se po potvrzení zavře hned a druhé klepnutí z dvojitého klepnutí by propadlo na tlačítko pod ním
 * (Předúčet, dlaždice stolu, na telefonu Zaplatit).
 *
 * Kolo 4: dřív plocha Terminálu 450 ms nebrala ŽÁDNÉ klepnutí — rychlá obsluha tak ztrácela první klepnutí
 * po zavření okna, i když mířila jinam. Teď se pohltí jen to jedno klepnutí, které k zavření patří: další
 * klepnutí prstem do `ms` na stejné místo (do 48 px od tlačítka, které okno zavřelo). Klepnutí jinam, klávesnice
 * a všechno po lhůtě projde. Okna (portály) dotčená nejsou.
 */
let posledniDotyk: { x: number; y: number; t: number } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerup', e => { posledniDotyk = { x: e.clientX, y: e.clientY, t: performance.now() }; }, true);
}
export const DOSAH_DVOJKLEPNUTI = 48;
/** Patří klepnutí `k` k dvojitému klepnutí, které zavřelo okno v bodě `zdroj`? (čistá funkce pro testy) */
export function jeDruheKlepnuti(zdroj: { x: number; y: number } | null, k: { x: number; y: number; detail: number }, uplynulo: number, ms = 450): boolean {
  if (!zdroj || uplynulo > ms) return false;
  // detail 0 = klávesnice nebo program, ne prst.
  if (k.detail === 0) return false;
  return Math.hypot(k.x - zdroj.x, k.y - zdroj.y) <= DOSAH_DVOJKLEPNUTI;
}
export function ztlumKlepnuti(ms = 450): void {
  if (typeof document === 'undefined') return;
  const ted = performance.now();
  // Okno zavřela klávesnice (žádný čerstvý dotyk): není co pohlcovat.
  const zdroj = posledniDotyk && ted - posledniDotyk.t < 1000 ? posledniDotyk : null;
  if (!zdroj) return;
  let casovac = 0;
  const pohlt = (e: MouseEvent) => {
    document.removeEventListener('click', pohlt, true);
    window.clearTimeout(casovac);
    if ((e.target as Element | null)?.closest?.('[role="dialog"]')) return;
    if (!jeDruheKlepnuti(zdroj, { x: e.clientX, y: e.clientY, detail: e.detail }, performance.now() - ted, ms)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener('click', pohlt, true);
  casovac = window.setTimeout(() => document.removeEventListener('click', pohlt, true), ms);
}

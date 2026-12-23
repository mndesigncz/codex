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

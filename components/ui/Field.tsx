'use client';

import React from 'react';

// Formulářové pole Managera 2: popisek nad polem, nápověda pod ním, chyba
// červeně pod polem. Jedna podoba pole pro celou aplikaci (třída .field
// v globals.css) — dřív jich bylo osm kopií s různým odsazením.

export function Label({ htmlFor, children, className = '' }: { htmlFor?: string; children: React.ReactNode; className?: string }) {
  return <label htmlFor={htmlFor} className={`field-label ${className}`}>{children}</label>;
}

/**
 * Pole uvnitř `Field` může samo ohlásit, proč jeho obsah neplatí (PoleCisla:
 * „1.250" jde číst jako 1250 i 1,25; minus v poli, kam nepatří). Ukáže se na
 * místě chyby pod polem, když rodič vlastní `error` nemá. Mimo `Field` si
 * pole hlášku nakreslí samo.
 */
export const HlaskaPoleKontext = React.createContext<((text: string) => void) | null>(null);

export function Field({ id, label, hint, error, children, className = '' }: {
  id?: string; label?: React.ReactNode; hint?: React.ReactNode; error?: React.ReactNode;
  children: React.ReactNode; className?: string;
}) {
  const [odPole, setOdPole] = React.useState('');
  const chyba = error || odPole;
  return (
    <div className={`min-w-0 ${className}`}>
      {label && <Label htmlFor={id}>{label}</Label>}
      <HlaskaPoleKontext.Provider value={setOdPole}>{children}</HlaskaPoleKontext.Provider>
      {chyba ? <p role="alert" className="mt-1.5 text-xs text-[var(--bad-ink)]" data-chyba-pole={error ? undefined : ''}>{chyba}</p>
        : hint ? <p className="mt-1.5 text-xs text-black/50">{hint}</p> : null}
    </div>
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className = '', ...rest }, ref) {
  return <input ref={ref} className={`field ${className}`} {...rest} />;
});

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className = '', children, ...rest }, ref) {
  return <select ref={ref} className={`field ${className}`} {...rest}>{children}</select>;
});

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className = '', ...rest }, ref) {
  return <textarea ref={ref} className={`field resize-none ${className}`} {...rest} />;
});

export default Field;

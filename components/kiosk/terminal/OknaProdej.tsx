'use client';

// Rychlý prodej: volná položka (název a cena z hlavy obsluhy) a násobení množství („×“ jako ve Storyous).
import { useEffect, useState } from 'react';
import { Button, Input, Modal, Field, Select } from '../../ui';
import { SwitchRow } from '../../ui/Switch';
import { useT } from '@/lib/i18n/client';
import { cenaZFormulare } from '@/lib/cena';
import type { TSekce } from '@/lib/terminalKlient';

export const MAX_NASOBEK = 99;
export const MAX_CENA_VOLNE = 100_000;

export interface ZadaniVolne { name: string; price: number; saveToMenu: boolean; sectionId: number | null }

export function VolnaPolozkaOkno({ open, navrh, sekce, vychoziSekce, smiDoMenu, onClose, onPridat }: {
  open: boolean; navrh: string; sekce: TSekce[]; vychoziSekce: number | null; smiDoMenu: boolean;
  onClose: () => void; onPridat: (z: ZadaniVolne) => void;
}) {
  const t = useT('kiosk');
  const [nazev, setNazev] = useState('');
  const [cena, setCena] = useState('');
  const [doMenu, setDoMenu] = useState(false);
  const [sekceId, setSekceId] = useState<number | null>(null);
  const [chyba, setChyba] = useState<{ nazev?: string; cena?: string }>({});
  useEffect(() => { if (open) { setNazev(navrh); setCena(''); setDoMenu(false); setSekceId(vychoziSekce ?? sekce[0]?.id ?? null); setChyba({}); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const uloz = () => {
    const jmeno = nazev.trim().replace(/\s+/g, ' ');
    const c = cenaZFormulare(cena);
    const e: { nazev?: string; cena?: string } = {};
    if (!jmeno) e.nazev = t('Napiš název položky.');
    else if (jmeno.length > 80) e.nazev = t('Název je nejvýš 80 znaků.');
    if (!c.ok || c.hodnota == null) e.cena = t('Zadej cenu, třeba 45 nebo 45,50.');
    else if (c.hodnota > MAX_CENA_VOLNE) e.cena = t('Cena je nejvýš 100 000.')
    if (e.nazev || e.cena) { setChyba(e); return; }
    onPridat({ name: jmeno, price: c.ok ? (c.hodnota as number) : 0, saveToMenu: smiDoMenu && doMenu, sectionId: smiDoMenu && doMenu ? sekceId : null });
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} className="terminal-okno" size="sm" title={t('Volná položka')} subtitle={t('Prodej, který není v nabídce. Přidá se na účet hned.')}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Zrušit')}</Button><Button variant="primary" onClick={uloz}>{t('Přidat na účet')}</Button></>}>
      <div className="space-y-4">
        <Field label={t('Název položky')} id="volna-nazev" error={chyba.nazev}>
          <Input id="volna-nazev" autoFocus value={nazev} maxLength={80} placeholder={t('Třeba Cola 0,33')} onChange={e => { setNazev(e.target.value); setChyba(c => ({ ...c, nazev: undefined })); }} onKeyDown={e => { if (e.key === 'Enter') uloz(); }} />
        </Field>
        <Field label={t('Cena')} id="volna-cena" error={chyba.cena}>
          <Input id="volna-cena" inputMode="decimal" value={cena} placeholder="0" onChange={e => { setCena(e.target.value); setChyba(c => ({ ...c, cena: undefined })); }} onKeyDown={e => { if (e.key === 'Enter') uloz(); }} />
        </Field>
        {smiDoMenu && (
          <div className="space-y-3">
            <SwitchRow as="div" title={t('Uložit do menu')} hint={t('Příště bude mít vlastní dlaždici.')} checked={doMenu} onChange={setDoMenu} />
            {doMenu && (
              <Field label={t('Kategorie')} id="volna-sekce">
                <Select id="volna-sekce" value={sekceId ?? ''} onChange={e => setSekceId(Number(e.target.value) || null)}>
                  {sekce.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
                </Select>
              </Field>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * Násobení množství: číslice nahoře v liště. Po zadání čísla přidá další klepnutí na dlaždici N kusů a režim se vypne.
 * Klávesnice je malá, vedle pole hledání; obsluha ji nepotřebuje otevírat modálně.
 */
export function NasobekPanel({ hodnota, onZmena, onZavrit }: { hodnota: number; onZmena: (n: number) => void; onZavrit: () => void }) {
  const t = useT('kiosk');
  const klep = (c: string) => onZmena(Math.min(MAX_NASOBEK, Number(`${hodnota > 0 ? hodnota : ''}${c}`) || 0));
  const kl = 'h-12 rounded-xl bg-black/[0.06] text-xl font-semibold tabular-nums transition active:scale-95 hover:bg-black/[0.1] touch-manipulation';
  return (
    <div role="group" aria-label={t('Násobení množství')} className="card p-3 w-56 space-y-2 shadow-lg">
      <p className="text-center text-3xl font-bold tabular-nums" aria-live="polite">× {hodnota > 0 ? hodnota : '…'}</p>
      <div className="grid grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(c => <button key={c} type="button" className={kl} onClick={() => klep(c)}>{c}</button>)}
        <span aria-hidden />
        <button type="button" className={kl} onClick={() => klep('0')}>0</button>
        <button type="button" className={kl} onClick={() => onZmena(Math.floor(hodnota / 10))} aria-label={t('Smazat poslední číslici')}><span aria-hidden>⌫</span></button>
      </div>
      <button type="button" className={`${kl} w-full !bg-[#16181A] !text-white text-base disabled:opacity-40`} disabled={hodnota < 2} onClick={onZavrit}>{t('Hotovo')}</button>
      <p className="t-meta text-center text-pretty">{t('Pak klepni na položku: přidá se tolik kusů.')}</p>
    </div>
  );
}

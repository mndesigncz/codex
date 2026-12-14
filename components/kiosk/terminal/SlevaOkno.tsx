'use client';

// Sleva na účet i na řádek: rychlé volby (10 / 15 / 20 / 50 % a „Zaměstnanecká 30 %“), vlastní procenta nebo částka.
// Před potvrzením je vidět, o kolik se účet sníží; zrušení slevy je vždy po ruce.
import { useEffect, useState } from 'react';
import { Button, Input, Modal, Segmented, Field } from '../../ui';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { cenaZFormulare } from '@/lib/cena';
import { naHalere, naKoruny } from '@/lib/terminalUcet';

export const RYCHLE_SLEVY = [10, 15, 20, 50] as const;
/** Zaměstnanecká sleva (později nastavitelná v Nastavení › Pokladna). */
export const ZAMESTNANECKA_SLEVA = 30;

export interface ZadaniSlevy { pct: number | null; castka: number | null }

export function SlevaOkno({ open, cil, nazev, zaklad, pct, castka, onClose, onPouzit }: {
  open: boolean; cil: 'ucet' | 'radek'; nazev: string;
  /** Částka před slevou (mezisoučet účtu, nebo řádek bez slevy). */
  zaklad: number; pct: number | null; castka: number | null;
  onClose: () => void; onPouzit: (z: ZadaniSlevy) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const [druh, setDruh] = useState<'pct' | 'castka'>('pct');
  const [hodnota, setHodnota] = useState('');
  const [chyba, setChyba] = useState('');
  useEffect(() => { if (open) { setDruh('pct'); setHodnota(''); setChyba(''); } }, [open]);

  const maSlevu = (pct ?? 0) > 0 || (castka ?? 0) > 0;
  const c = cenaZFormulare(hodnota);
  const cislo = c.ok && c.hodnota != null ? c.hodnota : null;
  // Náhled: o kolik se sníží, co zbude.
  const snizeni = cislo == null ? null : druh === 'pct' ? naKoruny(Math.round(naHalere(zaklad) * Math.min(100, cislo) / 100)) : Math.min(zaklad, cislo);
  const pouzit = (z: ZadaniSlevy) => { onPouzit(z); onClose(); };
  const zadat = () => {
    if (cislo == null || cislo <= 0) { setChyba(t('Zadej číslo větší než nula.')); return; }
    if (druh === 'pct' && cislo > 100) { setChyba(t('Sleva je nejvýš 100 %.')); return; }
    if (druh === 'castka' && cislo > zaklad) { setChyba(t('Sleva je vyšší než {castka}.', { castka: price(zaklad) })); return; }
    if (cil === 'radek' && druh === 'castka') { pouzit({ pct: Math.round(cislo / zaklad * 10000) / 100, castka: null }); return; }
    pouzit({ pct: druh === 'pct' ? cislo : null, castka: druh === 'castka' ? cislo : null });
  };
  const chip = (aktivni: boolean) => `min-h-12 rounded-full px-4 font-semibold tabular-nums transition active:scale-95 ${aktivni ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`;

  return (
    <Modal open={open} onClose={onClose} className="terminal-okno" size="sm" title={cil === 'ucet' ? t('Sleva na účet') : t('Sleva na položku')} subtitle={nazev}
      footer={<><Button variant="secondary" onClick={onClose}>{t('Zrušit')}</Button><Button variant="primary" disabled={!hodnota} onClick={zadat}>{t('Dát slevu')}</Button></>}>
      <div className="space-y-4">
        <div>
          <p className="t-label mb-2">{t('Rychlé volby')}</p>
          <div className="flex flex-wrap gap-2">
            {RYCHLE_SLEVY.map(p => <button key={p} type="button" aria-pressed={pct === p} className={chip(pct === p)} onClick={() => pouzit({ pct: p, castka: null })}>{p} %</button>)}
          </div>
          <button type="button" aria-pressed={pct === ZAMESTNANECKA_SLEVA} className={`mt-2 w-full ${chip(pct === ZAMESTNANECKA_SLEVA)}`} onClick={() => pouzit({ pct: ZAMESTNANECKA_SLEVA, castka: null })}>
            {t('Zaměstnanecká {n} %', { n: ZAMESTNANECKA_SLEVA })}
          </button>
        </div>
        <div className="space-y-3">
          <p className="t-label">{t('Vlastní sleva')}</p>
          <Segmented ariaLabel={t('Druh slevy')} value={druh} onChange={v => { setDruh(v); setChyba(''); }} options={[{ id: 'pct', label: '%' }, { id: 'castka', label: t('Částka') }]} />
          <Field label={druh === 'pct' ? t('Sleva v procentech') : t('Sleva v měně podniku')} id="sleva-hodnota" error={chyba || undefined}>
            <Input id="sleva-hodnota" inputMode="decimal" value={hodnota} onChange={e => { setHodnota(e.target.value); setChyba(''); }} onKeyDown={e => { if (e.key === 'Enter') zadat(); }} />
          </Field>
          {snizeni != null && snizeni > 0 && (
            <p className="tabular-nums text-black/70" aria-live="polite">{t('Sníží se o {castka}, zbude {zbyde}.', { castka: price(snizeni), zbyde: price(naKoruny(naHalere(zaklad) - naHalere(snizeni))) })}</p>
          )}
        </div>
        {maSlevu && <Button variant="danger" className="w-full" onClick={() => pouzit({ pct: null, castka: null })}>{t('Zrušit slevu')}</Button>}
      </div>
    </Modal>
  );
}

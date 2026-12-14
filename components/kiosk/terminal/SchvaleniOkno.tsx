'use client';

// Schválit vedoucím: akce, na kterou jednající nemá oprávnění, se nezahodí, ale zastaví. Vedoucí (nebo majitel)
// zadá svůj 6místný PIN, server vrátí jednorázový token (60 s) a akce se zopakuje s ním. Okno vždy řekne,
// co se schvaluje a kdo to smí, a chybný PIN vysvětlí (nikdy tiché selhání).
import { useEffect, useState } from 'react';
import { Button, Modal } from '../../ui';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';
import type { PozadavekSchvaleni, AkceSchvaleni, terminalStore } from '@/lib/terminalStore';

const DELKA_PINU = 6;

/** Kdo smí danou akci schválit (věta pod nadpisem okna). */
function kdoSmi(akce: AkceSchvaleni, t: (s: string) => string): string {
  switch (akce) {
    case 'sleva': return t('Slevu smí schválit vedoucí nebo majitel s oprávněním ke slevám.');
    case 'presun': return t('Přesun a rozdělení smí schválit vedoucí nebo majitel s oprávněním k přesunům.');
    case 'vraceni': return t('Vrácení zaplaceného účtu smí schválit vedoucí nebo majitel s oprávněním ke stornu.');
    default: return t('Storno smí schválit vedoucí nebo majitel s oprávněním ke stornu.');
  }
}

export default function SchvaleniOkno({ pozadavek, store }: { pozadavek: PozadavekSchvaleni | null; store: typeof terminalStore }) {
  const t = useT('kiosk');
  const [pin, setPin] = useState('');
  const [chyba, setChyba] = useState('');
  const [cekam, setCekam] = useState(false);
  useEffect(() => { setPin(''); setChyba(''); setCekam(false); }, [pozadavek?.id]);

  const odesli = async (hodnota: string) => {
    setCekam(true); setChyba('');
    const r = await store.potvrdPin(hodnota);
    setCekam(false);
    if (!r.ok) { setChyba(r.error); setPin(''); }
  };
  const klep = (c: string) => {
    if (cekam) return;
    setChyba('');
    const dalsi = (pin + c).slice(0, DELKA_PINU);
    setPin(dalsi);
    if (dalsi.length === DELKA_PINU) void odesli(dalsi);
  };
  const klavesy = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const kl = 'h-14 rounded-2xl bg-black/[0.06] text-2xl font-semibold tabular-nums transition active:scale-95 hover:bg-black/[0.1] disabled:opacity-40 touch-manipulation';

  return (
    <Modal open={!!pozadavek} onClose={() => store.zrusSchvaleni()} className="terminal-okno" size="sm" nadOkny
      title={t('Schválit vedoucím')} subtitle={pozadavek?.text}
      footer={<Button variant="secondary" onClick={() => store.zrusSchvaleni()}>{t('Zrušit')}</Button>}>
      <div className="space-y-4" onKeyDown={e => { if (/^\d$/.test(e.key)) klep(e.key); else if (e.key === 'Backspace') setPin(p => p.slice(0, -1)); }}>
        <p className="t-meta text-pretty">{pozadavek ? kdoSmi(pozadavek.akce, t) : ''} {t('Zadej svůj PIN, nikomu ho nediktuj.')}</p>
        <div className="flex justify-center gap-3" role="img" aria-label={t('Zadáno {n} z {max} číslic', { n: pin.length, max: DELKA_PINU })}>
          {Array.from({ length: DELKA_PINU }, (_, i) => (
            <span key={i} className={`h-4 w-4 rounded-full border-2 transition ${i < pin.length ? 'bg-[#16181A] border-[#16181A]' : 'border-black/30'}`} />
          ))}
        </div>
        {chyba && <p role="alert" className="note note-danger flex items-start gap-2"><Icon name="warning" size={18} className="shrink-0 mt-0.5" /><span>{chyba}</span></p>}
        <div className="grid grid-cols-3 gap-2.5">
          {klavesy.map(c => <button key={c} type="button" className={kl} disabled={cekam} onClick={() => klep(c)}>{c}</button>)}
          <span aria-hidden />
          <button type="button" className={kl} disabled={cekam} onClick={() => klep('0')}>0</button>
          <button type="button" className={`${kl} grid place-items-center`} disabled={cekam || !pin} onClick={() => setPin(p => p.slice(0, -1))} aria-label={t('Smazat poslední číslici')}><span aria-hidden>⌫</span></button>
        </div>
        <p className="t-meta text-center" aria-live="polite">{cekam ? t('Ověřuji…') : t('Po pěti chybách se zadávání na chvíli zamkne.')}</p>
      </div>
    </Modal>
  );
}

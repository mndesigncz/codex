'use client';

// Terminál: tisk účtenky a bonu a účtenka e-mailem hostovi (docs/TERMINAL.md, „Tisk a e-mail“).
// Tiskne se přes prohlížeč (`window.print`) s tiskovým stylem podle šířky papíru z Nastavení › Pokladna;
// obsah skládá čistý lib/terminalTisk.ts, na tiskárnu ho pošle lib/terminalTiskOkno.ts.
import { useCallback, useEffect, useState } from 'react';
import { Button, Input } from '../../ui';
import { Icon } from '../../Icons';
import { useT, useJazyk } from '@/lib/i18n/client';
import { okJson } from '@/lib/api';
import { radekCelkem } from '@/lib/terminalUcet';
import type { TUcet } from '@/lib/terminalKlient';
import type { TerminalSnap, terminalStore } from '@/lib/terminalStore';
import { bonyDokument, predUcetDokument, sirkaTisku, uctenkaDokument, uctenkaZUctu, type BonTisk, type UctenkaTisk } from '@/lib/terminalTisk';
import { uklidTisk, vytiskni } from '@/lib/terminalTiskOkno';

/**
 * Tisk z Terminálu. `uctenka` vezme veřejná data účtenky (údaje podniku, DPH, EET); když odkaz ještě není
 * (platba čeká ve frontě) nebo se nenačte, vytiskne to, co o účtu ví tablet. Když prohlížeč tisknout neumí,
 * řekne to hláškou — nikdy tiché nic.
 */
export function useTisk(snap: TerminalSnap, store: typeof terminalStore) {
  const t = useT('kiosk');
  const { jazyk } = useJazyk();
  const [tisknu, setTisknu] = useState(false);
  const n = snap.stav?.settings;
  // Připravený výtisk zůstává ve stránce jen do odchodu z obrazovky.
  useEffect(() => () => uklidTisk(), []);

  const posli = useCallback(async (dok: ReturnType<typeof uctenkaDokument>) => {
    const r = await vytiskni(dok);
    if (r === 'nejde') store.hlaska(t('Tisk se nepodařilo spustit. Tenhle prohlížeč nebo zařízení tisknout neumí.'), 'bad');
  }, [store, t]);

  const uctenka = useCallback(async (bill: TUcet, receiptUrl: string | null) => {
    if (tisknu || !n) return;
    setTisknu(true);
    try {
      let u: UctenkaTisk | null = null;
      if (receiptUrl) {
        try { u = (await fetch(`/api${receiptUrl}`, { cache: 'no-store' }).then(okJson)).receipt as UctenkaTisk; } catch { u = null; }
      }
      u ??= uctenkaZUctu(bill, n, radekCelkem);
      await posli(uctenkaDokument(u, { sirka: sirkaTisku(u.tisk?.sirka ?? n.receiptWidth), t, jazyk }));
    } finally { setTisknu(false); }
  }, [tisknu, n, posli, t, jazyk]);

  const bony = useCallback(async (seznam: BonTisk[]) => {
    if (tisknu || !seznam.length) return;
    setTisknu(true);
    try { await posli(bonyDokument(seznam, { sirka: sirkaTisku(n?.receiptWidth), t, jazyk })); } finally { setTisknu(false); }
  }, [tisknu, n, posli, t, jazyk]);

  /** Předúčet z účtu na tabletu: čas je teď, platba ještě neproběhla. */
  const predUcet = useCallback(async (bill: TUcet) => {
    if (tisknu || !n) return;
    setTisknu(true);
    try {
      const u = { ...uctenkaZUctu(bill, n, radekCelkem), zaplaceno: new Date().toISOString(), celkem: bill.summary.total, stul: bill.tableName ?? bill.name };
      await posli(predUcetDokument(u, { sirka: sirkaTisku(n.receiptWidth), t, jazyk }));
    } finally { setTisknu(false); }
  }, [tisknu, n, posli, t, jazyk]);

  return { uctenka, bony, predUcet, tisknu };
}

/**
 * Účtenka e-mailem hostovi: pole pro adresu a „Poslat“. Adresa se nikam neukládá (jen se předá odesílací
 * službě); výsledek je vidět přímo pod polem — odesláno, nebo proč ne.
 */
export function PoslatUctenku({ billUid, store, offline = false, className = '' }: { billUid: string | null; store: typeof terminalStore; offline?: boolean; className?: string }) {
  const t = useT('kiosk');
  const [email, setEmail] = useState('');
  const [cekam, setCekam] = useState(false);
  const [stav, setStav] = useState<{ tone: 'ok' | 'bad' | 'info'; text: string } | null>(null);
  useEffect(() => { setEmail(''); setStav(null); }, [billUid]);

  const nejde = !billUid || offline;
  const posli = async (e: React.FormEvent) => {
    e.preventDefault();
    const adresa = email.trim();
    if (!billUid || cekam) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(adresa)) { setStav({ tone: 'bad', text: t('Zadej platnou e-mailovou adresu.') }); return; }
    setCekam(true); setStav(null);
    const r = await store.api<{ sent: boolean; to: string; demo?: boolean }>(`/api/terminal/bills/${billUid}/email`, { method: 'POST', body: { email: adresa } });
    setCekam(false);
    if (!r.ok) { setStav({ tone: 'bad', text: r.chyba }); return; }
    setStav(r.data.demo
      // N81: po odeslání je vidět CELÁ adresa, jak ji obsluha napsala (server vrací jen masku pro audit) —
      // překlep jde poznat a poslat znovu. Adresa žije jen v téhle hlášce; neukládá se.
      ? { tone: 'info', text: t('Ukázka: e-mail se doopravdy neposlal. V ostrém provozu by účtenka odešla na {adresa}.', { adresa }) }
      : { tone: 'ok', text: t('Účtenka odešla na {adresa}.', { adresa }) });
    setEmail('');
  };

  return (
    <form onSubmit={posli} noValidate className={`space-y-2 ${className}`} data-uctenka-email>
      <label htmlFor="uct-email" className="t-label block">{t('Účtenka e-mailem')}</label>
      {/* N81: v úzkém sloupci (telefon 320–390 px) tlačítko spadne pod pole a pole má celou šířku — dřív na adresu zbylo 118 px. */}
      <div className="flex flex-wrap gap-2">
        <Input id="uct-email" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={120} disabled={nejde || cekam}
          placeholder={t('e-mail hosta')} value={email} onChange={e => { setEmail(e.target.value); if (stav?.tone === 'bad') setStav(null); }}
          aria-describedby="uct-email-stav" className="!w-auto grow-[999] basis-[15rem] min-w-0 !h-[52px]" />
        <Button type="submit" variant="secondary" size="lg" icon="send" loading={cekam} disabled={nejde || !email.trim()} className="grow shrink-0">{t('Poslat')}</Button>
      </div>
      <p id="uct-email-stav" role={stav?.tone === 'bad' ? 'alert' : 'status'} className={stav ? `note ${stav.tone === 'ok' ? 'note-ok' : stav.tone === 'bad' ? 'note-danger' : 'note-info'} flex items-start gap-2` : 't-meta text-pretty'}>
        {stav ? <><Icon name={stav.tone === 'ok' ? 'check' : stav.tone === 'bad' ? 'warning' : 'info'} size={16} className="mt-0.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{stav.text}</span></>
          : offline ? t('Bez internetu e-mail poslat nejde. Půjde to z Historie, až se tablet připojí.')
          : !billUid ? t('E-mail půjde poslat, až se platba odešle na server.')
          : t('Adresu si podnik neukládá. Použije se jen k odeslání téhle účtenky.')}
      </p>
    </form>
  );
}

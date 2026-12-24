'use client';

// Po zaplacení: hotovo, vrácení hostovi velkým písmem, QR s odkazem na účtenku (/u/<token>) a cesta dál (Nový účet / Zpět).
// Pokud platba jen čeká ve frontě (bez internetu), obrazovka to říká otevřeně — číslo a odkaz přijdou po odeslání.
import { useEffect, useState } from 'react';
import { Button, Chip, Modal, Skeleton } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { okJson, apiMessage } from '@/lib/api';
import type { TerminalSnap, terminalStore } from '@/lib/terminalStore';
import { UctenkaView, type VerejnaUctenkaData } from '../../terminal/UctenkaView';
import { QrKod } from './QrKod';
import { IKONA_METODY } from './terminalUi';
import { PoslatUctenku, useTisk } from './Tisk';

export default function UctenkaObrazovka({ snap, store, uid, onKeStolum, onNovy }: { snap: TerminalSnap; store: typeof terminalStore; uid: string; onKeStolum: () => void; onNovy: () => void }) {
  const t = useT('kiosk');
  const tisk = useTisk(snap, store);
  const price = usePrice();
  const z = snap.zaplacene[uid];
  const [nahled, setNahled] = useState(false);
  const [data, setData] = useState<VerejnaUctenkaData | null>(null);
  const [chyba, setChyba] = useState('');
  const odkaz = z?.receiptUrl ? `${typeof window !== 'undefined' ? window.location.origin : ''}${z.receiptUrl}` : null;

  useEffect(() => {
    if (!nahled || !z?.receiptUrl) return;
    let zrusit = false;
    setData(null); setChyba('');
    fetch(`/api${z.receiptUrl}`).then(okJson).then(r => { if (!zrusit) setData(r.receipt); }).catch(e => { if (!zrusit) setChyba(apiMessage(e)); });
    return () => { zrusit = true; };
  }, [nahled, z?.receiptUrl]);

  if (!z) return (
    <div className="card p-8 text-center space-y-4 max-w-lg mx-auto">
      <p>{t('Účtenka už není po ruce.')}</p>
      <Button variant="primary" onClick={onKeStolum}>{t('Zpět na plán')}</Button>
    </div>
  );
  const b = z.bill;
  const celkem = b.total ?? b.summary.total;
  const nazev = (k: string) => (k === 'cash' ? t('Hotově') : k === 'qr' ? t('QR Platba') : k === 'voucher' ? t('Stravenka') : k === 'transfer' ? t('Převodem') : t('Jiné'));
  const casti = Object.entries(b.payments ?? (b.method ? { [b.method === 'mixed' ? 'cash' : b.method]: celkem } : {})).filter(([, v]) => Number(v) > 0);
  const hotove = casti.some(([k]) => k === 'cash');
  return (
    <div className="flex-1 flex items-start justify-center pt-2">
      <div className="card w-full max-w-3xl p-5 sm:p-8 grid gap-6 md:grid-cols-[1fr_auto] items-center">
        <div className="space-y-4 min-w-0">
          <div className="flex items-center gap-3">
            <span className={`h-12 w-12 rounded-full grid place-items-center ${z.cekaNaOdeslani ? 'bg-[var(--wait-bg)] text-[var(--wait-ink)]' : 'bg-[var(--ok-bg)] text-[var(--ok-ink)]'}`}><Icon name={z.cekaNaOdeslani ? 'clock' : 'check'} size={26} /></span>
            <div className="min-w-0">
              <h2 className="t-page leading-tight">{z.cekaNaOdeslani ? t('Platba čeká na odeslání') : t('Zaplaceno')}</h2>
              <p className="t-meta tabular-nums">{b.number != null ? t('Účtenka č. {n}', { n: b.number }) : t('Číslo účtenky přidělí server')}</p>
            </div>
          </div>
          <p className="text-4xl font-bold tabular-nums tracking-tight">{price(celkem)}</p>
          <ul className="flex flex-wrap gap-2">
            {casti.map(([k, v]) => <li key={k}><Chip tone="muted" icon={IKONA_METODY[k] ?? 'coins'}>{nazev(k)} · {price(Number(v))}</Chip></li>)}
            {b.tip > 0 && <li><Chip tone="ok" icon="plus">{t('Dýško {castka}', { castka: price(b.tip) })}</Chip></li>}
          </ul>
          {hotove && b.tendered != null && (
            <div className="rounded-[var(--r-md)] bg-[var(--ok-bg)] text-[var(--ok-ink)] px-5 py-4">
              <p className="t-label !text-current">{t('Vrátit hostovi')}</p>
              <p className="text-5xl font-bold tabular-nums leading-tight" aria-live="polite">{price(z.change)}</p>
              <p className="t-meta !text-current opacity-80 tabular-nums">{t('Přijato {castka}', { castka: price(b.tendered) })}</p>
            </div>
          )}
          {z.cekaNaOdeslani && <p className="note note-wait">{t('Účet je uložený na tabletu. Odešle se po připojení a číslo účtenky s odkazem se pak objeví tady.')}</p>}
          {z.loyalty && <p className={`note ${z.loyalty.ok ? 'note-ok' : 'note-wait'}`}>{z.loyalty.message ?? z.loyalty.error}</p>}
          <div className="grid grid-cols-2 max-[359px]:grid-cols-1 gap-2 pt-1">
            <Button variant="primary" size="lg" icon="plus" onClick={onNovy}>{t('Nový účet')}</Button>
            <Button variant="secondary" size="lg" onClick={onKeStolum}>{t('Zpět na plán')}</Button>
            {/* Tisk jde i u platby, která čeká na odeslání: vytiskne se to, co tablet o účtu ví (číslo přidělí server). */}
            <Button variant="secondary" size="lg" icon="print" loading={tisk.tisknu} className={z.receiptUrl ? '' : 'min-[360px]:col-span-2'} onClick={() => { void tisk.uctenka(b, z.receiptUrl ?? null); }}>{t('Vytisknout')}</Button>
            {z.receiptUrl && <Button variant="ghost" size="lg" icon="receipt" className="!px-3 max-[419px]:[&>svg]:hidden" onClick={() => setNahled(true)}>{t('Náhled účtenky')}</Button>}
          </div>
          <PoslatUctenku billUid={z.receiptUrl ? b.uid : null} store={store} offline={snap.offline} className="pt-1" />
        </div>
        <div className="w-64 shrink-0 mx-auto text-center space-y-2">
          {odkaz ? (
            <>
              <QrKod text={odkaz} popisek={t('Odkaz na účtenku')} className="w-64 h-64 border border-[var(--surface-line)]" />
              <p className="t-meta text-pretty">{t('Účtenka pro hosta: naskenuje QR telefonem. Jde i vytisknout nebo poslat e-mailem.')}</p>
            </>
          ) : (
            <div className="w-64 h-64 rounded-[var(--r-md)] bg-black/[0.04] grid place-items-center p-4"><Chip tone="wait" icon="clock">{t('Odkaz na účtenku čeká na odeslání')}</Chip></div>
          )}
        </div>
      </div>
      <Modal open={nahled} onClose={() => setNahled(false)} className="terminal-okno" size="md" title={t('Náhled účtenky')} subtitle={t('Takhle ji uvidí host.')} footer={<><Button variant="secondary" onClick={() => setNahled(false)}>{t('Zavřít')}</Button><Button variant="primary" icon="print" loading={tisk.tisknu} onClick={() => { void tisk.uctenka(b, z.receiptUrl ?? null); }}>{t('Vytisknout')}</Button></>}>
        {data ? <UctenkaView u={data} className="!shadow-none" /> : chyba ? <p role="alert" className="note note-danger">{chyba}</p> : <Skeleton className="h-72" />}
      </Modal>
    </div>
  );
}

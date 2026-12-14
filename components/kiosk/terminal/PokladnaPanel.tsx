'use client';

// Pokladna: dnešní tržby z Terminálu (hotově / QR / počet účtů), vklad a výběr hotovosti a dnešní zaplacené
// účty s vrácením. Čísla jsou z pos_bills (stejná, která předvyplní uzávěrku v záložce Uzávěrka).
import { useEffect, useMemo, useState } from 'react';
import { Button, Chip, Input, Modal, Stat, StatRow, Field, Skeleton } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT, useJazyk } from '@/lib/i18n/client';
import { fmtCas } from '@/lib/i18n/format';
import { okJson, apiMessage, ApiError } from '@/lib/api';
import { cenaZFormulare } from '@/lib/cena';
import { novyUuid } from '@/lib/terminalKlient';
import { naHalere, naKoruny } from '@/lib/terminalUcet';
import { terminalStore, type TerminalSnap } from '@/lib/terminalStore';

interface ZaplacenyUcet { id: number; uid: string; number: number | null; paidAt: string | null; method: string | null; total: number | null; status: string; itemCount?: number }

export default function PokladnaPanel({ snap, by, jdiNaUzaverku }: { snap: TerminalSnap; by: number | null; jdiNaUzaverku: () => void }) {
  const t = useT('kiosk');
  const price = usePrice();
  const { jazyk } = useJazyk();
  const can = snap.stav!.can;
  const [pohyb, setPohyb] = useState<'in' | 'out' | null>(null);
  const [castka, setCastka] = useState('');
  const [pozn, setPozn] = useState('');
  const [chyba, setChyba] = useState('');
  const [zaplacene, setZaplacene] = useState<ZaplacenyUcet[] | null>(null);
  const [vratit, setVratit] = useState<ZaplacenyUcet | null>(null);
  const [duvod, setDuvod] = useState('');
  const [cekam, setCekam] = useState(false);

  useEffect(() => {
    void terminalStore.nactiDen();
    const c = setInterval(() => { void terminalStore.nactiDen(); }, 30_000);
    return () => clearInterval(c);
  }, []);
  const nactiZaplacene = () => fetch('/api/terminal/bills?status=paid', { cache: 'no-store' }).then(okJson).then(r => setZaplacene(r.bills ?? [])).catch(() => setZaplacene(z => z));
  useEffect(() => { void nactiZaplacene(); }, [snap.den?.bills]);

  const den = snap.den;
  // Vklady a výběry, které ještě čekají ve frontě, se počítají hned (a jsou označené).
  const cekajici = snap.fronta.filter(o => o.type === 'cash.move');
  const upraveno = useMemo(() => {
    if (!den) return null;
    const vklad = cekajici.filter(o => o.kind === 'in').reduce((s, o) => s + naHalere(Number(o.amount)), 0);
    const vyber = cekajici.filter(o => o.kind === 'out').reduce((s, o) => s + naHalere(Number(o.amount)), 0);
    return { cashIn: naKoruny(naHalere(den.cashIn) + vklad), cashOut: naKoruny(naHalere(den.cashOut) + vyber), expected: naKoruny(naHalere(den.expectedCash) + vklad - vyber) };
  }, [den, cekajici]);

  const uloz = () => {
    const c = cenaZFormulare(castka);
    if (!c.ok || c.hodnota == null || !(c.hodnota > 0)) { setChyba(t('Zadej částku větší než nula.')); return; }
    terminalStore.dispatch('cash.move', { uid: novyUuid(), kind: pohyb, amount: c.hodnota, note: pozn.trim() || undefined }, by);
    setPohyb(null); setCastka(''); setPozn(''); setChyba('');
    terminalStore.hlaska(pohyb === 'in' ? t('Vklad zapsán.') : t('Výběr zapsán.'), 'ok');
  };

  const vrat = async () => {
    if (!vratit || !duvod.trim()) return;
    setCekam(true);
    const posli = (schvaleni?: string) => fetch(`/api/terminal/bills/${vratit.uid}/refund`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(schvaleni ? { 'X-Schvaleni': schvaleni } : {}) }, body: JSON.stringify({ reason: duvod.trim(), actingAs: by ?? undefined }),
    }).then(okJson);
    try {
      try { await posli(); } catch (e) {
        // Vrácení zaplaceného účtu chce oprávnění ke stornu; bez něj ho odklepne vedoucí svým PINem.
        if (!(e instanceof ApiError) || e.data?.code !== 'needs_approval') throw e;
        const token = await terminalStore.pozadujSchvaleni('vraceni', t('Vrácení zaplaceného účtu'));
        if (!token) { terminalStore.hlaska(t('Bez schválení vedoucího se nic nezměnilo.'), 'bad'); setCekam(false); return; }
        await posli(token);
      }
      terminalStore.hlaska(t('Účet je vrácený. Vrácení se odečte z dnešní hotovosti a tržeb samo.'), 'ok');
      setVratit(null); setDuvod('');
      await Promise.all([terminalStore.nactiDen(), nactiZaplacene()]);
    } catch (e) { terminalStore.hlaska(apiMessage(e), 'bad'); }
    setCekam(false);
  };

  if (!den) return <div aria-busy="true"><Skeleton className="h-40" /></div>;
  return (
    <div className="flex-1 min-h-0 overflow-y-auto space-y-4">
      <section className="card p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="t-section">{t('Dnešní tržby z Terminálu')}</h2>
          <Button variant="primary" icon="trend" onClick={jdiNaUzaverku}>{t('Uzavřít den → Uzávěrka')}</Button>
        </div>
        <StatRow>
          <Stat label={t('Hotově')} value={price(den.cash)} icon="coins" tone="ok" />
          <Stat label={t('QR Platba')} value={price(den.qr)} icon="qr" tone="info" />
          <Stat label={t('Účtů')} value={den.bills} icon="receipt" />
          <Stat label={t('Celkem')} value={price(den.total)} />
        </StatRow>
        {(den.tips > 0 || den.discounts > 0 || den.openBills > 0) && (
          <p className="t-meta tabular-nums">
            {[den.tips > 0 && `${t('Dýška')} ${price(den.tips)}`, den.discounts > 0 && `${t('Slevy')} ${price(den.discounts)}`, den.openBills > 0 && `${t('Otevřené účty')} ${den.openBills} · ${price(den.openTotal)}`].filter(Boolean).join(' · ')}
          </p>
        )}
      </section>

      <section className="card p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="t-section">{t('Hotovost v pokladně')}</h2>
            <p className="t-meta">{t('Bez počátečního stavu: hotově z účtů + vklady − výběry.')}</p>
          </div>
          {can.cash && (
            <div className="flex gap-2">
              <Button variant="secondary" icon="download" onClick={() => setPohyb('in')}>{t('Vklad')}</Button>
              <Button variant="secondary" icon="upload" onClick={() => setPohyb('out')}>{t('Výběr')}</Button>
            </div>
          )}
        </div>
        <p className="text-4xl font-bold tabular-nums">{price(upraveno?.expected ?? den.expectedCash)}</p>
        <p className="t-meta tabular-nums">{t('Vklady {vklady} · výběry {vybery}', { vklady: price(upraveno?.cashIn ?? den.cashIn), vybery: price(upraveno?.cashOut ?? den.cashOut) })}</p>
        {(den.moves.length > 0 || cekajici.length > 0) && (
          <ul className="divide-y divide-[var(--surface-line)]">
            {cekajici.map(o => (
              <li key={o.opId} className="py-2.5 flex items-center gap-3">
                <Icon name={o.kind === 'in' ? 'download' : 'upload'} size={18} className="shrink-0 opacity-60" />
                <span className="flex-1 min-w-0 truncate">{o.note || (o.kind === 'in' ? t('Vklad') : t('Výběr'))}</span>
                <Chip tone="wait" size="sm">{t('Čeká na odeslání')}</Chip>
                <span className="font-semibold tabular-nums">{o.kind === 'in' ? '+' : '−'}{price(Number(o.amount))}</span>
              </li>
            ))}
            {[...den.moves].reverse().map(m => (
              <li key={m.id} className="py-2.5 flex items-center gap-3">
                <Icon name={m.kind === 'in' ? 'download' : 'upload'} size={18} className="shrink-0 opacity-60" />
                <span className="flex-1 min-w-0 truncate">{m.note || (m.kind === 'in' ? t('Vklad') : t('Výběr'))}</span>
                <span className="t-meta tabular-nums">{fmtCas(m.at, { jazyk })}</span>
                <span className="font-semibold tabular-nums">{m.kind === 'in' ? '+' : '−'}{price(m.amount)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card p-5 space-y-3">
        <h2 className="t-section">{t('Dnešní zaplacené účty')}</h2>
        {zaplacene == null ? <Skeleton className="h-16" /> : zaplacene.length === 0 ? <p className="text-black/60">{t('Dnes zatím nic nezaplaceno.')}</p> : (
          <ul className="divide-y divide-[var(--surface-line)]">
            {zaplacene.map(u => (
              <li key={u.uid} className="py-2.5 flex items-center gap-3 flex-wrap">
                <span className="font-semibold tabular-nums min-w-16">{u.number != null ? `#${u.number}` : '—'}</span>
                <span className="t-meta tabular-nums">{u.paidAt ? fmtCas(u.paidAt, { jazyk }) : ''}</span>
                <span className="flex-1 min-w-0 text-black/65">{u.method === 'cash' ? t('Hotově') : u.method === 'qr' ? t('QR Platba') : t('Kombinace')}</span>
                {u.status === 'void' ? <Chip tone="bad" size="sm">{t('Vráceno')}</Chip> : null}
                <span className="font-semibold tabular-nums">{u.total != null ? price(u.total) : ''}</span>
                {can.storno && u.status === 'paid' && <Button variant="danger" size="md" onClick={() => setVratit(u)}>{t('Vrátit')}</Button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <Modal open={pohyb != null} onClose={() => setPohyb(null)} className="terminal-okno" size="sm" title={pohyb === 'in' ? t('Vklad do pokladny') : t('Výběr z pokladny')}
        footer={<><Button variant="secondary" onClick={() => setPohyb(null)}>{t('Zrušit')}</Button><Button variant="primary" onClick={uloz}>{pohyb === 'in' ? t('Zapsat vklad') : t('Zapsat výběr')}</Button></>}>
        <div className="space-y-3">
          <Field label={t('Částka')} id="pohyb-castka" error={chyba || undefined}>
            <Input id="pohyb-castka" autoFocus inputMode="decimal" value={castka} onChange={e => { setCastka(e.target.value); setChyba(''); }} onKeyDown={e => { if (e.key === 'Enter') uloz(); }} />
          </Field>
          <Field label={t('Poznámka')} id="pohyb-pozn">
            <Input id="pohyb-pozn" value={pozn} maxLength={120} onChange={e => setPozn(e.target.value)} placeholder={pohyb === 'in' ? t('Třeba drobné do pokladny') : t('Třeba mléko z obchodu')} />
          </Field>
        </div>
      </Modal>

      <Modal open={!!vratit} onClose={() => setVratit(null)} className="terminal-okno" size="sm" title={t('Vrátit zaplacený účet?')} subtitle={vratit?.total != null ? `${vratit.number != null ? `#${vratit.number} · ` : ''}${price(vratit.total)}` : undefined}
        footer={<><Button variant="secondary" onClick={() => setVratit(null)}>{t('Zrušit')}</Button><Button variant="danger-solid" loading={cekam} disabled={!duvod.trim()} onClick={vrat}>{t('Vrátit účet')}</Button></>}>
        <Field label={t('Důvod vrácení')} id="vraceni-duvod">
          <Input id="vraceni-duvod" autoFocus value={duvod} maxLength={120} onChange={e => setDuvod(e.target.value)} />
        </Field>
      </Modal>
    </div>
  );
}

'use client';

// Report: X report (živý stav směny — tržba, způsoby platby, dýška, slevy, vrácení, hotovost v pokladně) a Z report
// (uzavření směny) s odkazem do uzávěrky (Kasa). Vklad a výběr hotovosti jsou tady (jdou frontou, fungují i offline).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Chip, Input, Modal, Stat, StatRow, Field, Skeleton, ErrorState } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT, useJazyk } from '@/lib/i18n/client';
import { fmtCas } from '@/lib/i18n/format';
import { cenaZFormulare } from '@/lib/cena';
import { novyUuid } from '@/lib/terminalKlient';
import { naHalere, naKoruny } from '@/lib/terminalUcet';
import type { TerminalSnap, terminalStore } from '@/lib/terminalStore';

interface XReport {
  day: string; from: string | null; to: string; bills: number; total: number; average: number; cash: number; nonCash: number;
  methods: { qr: number; voucher: number; transfer: number; other: number }; tips: number; tipsCash: number; tipsNonCash: number;
  discounts: number; rounding: number; refunds: { count: number; total: number }; voids: { items: { count: number; total: number }; bills: number };
  moves: { in: number; out: number }; expectedCash: number; open: { count: number; total: number };
}

export default function ReportObrazovka({ snap, store, by, jdiNaUzaverku }: { snap: TerminalSnap; store: typeof terminalStore; by: number | null; jdiNaUzaverku: () => void }) {
  const t = useT('kiosk');
  const price = usePrice();
  const { jazyk } = useJazyk();
  const can = snap.stav!.can;
  const [x, setX] = useState<{ report: XReport; shiftNumber: number } | null>(null);
  const [chyba, setChyba] = useState('');
  const [pohyb, setPohyb] = useState<'in' | 'out' | null>(null);
  const [castka, setCastka] = useState('');
  const [pozn, setPozn] = useState('');
  const [chybaPohybu, setChybaPohybu] = useState('');
  const [zOkno, setZOkno] = useState(false);
  const [spocitano, setSpocitano] = useState('');
  const [cekam, setCekam] = useState(false);
  const [chybaZ, setChybaZ] = useState('');
  const [uzavreno, setUzavreno] = useState<{ number: number } | null>(null);

  const nacti = useCallback(async () => {
    const r = await store.api<{ report: XReport; shiftNumber: number }>('/api/terminal/reports/x');
    if (r.ok) { setX(r.data); setChyba(''); } else setChyba(r.chyba);
    void store.nactiDen();
  }, [store]);
  useEffect(() => { void nacti(); const c = setInterval(() => { void nacti(); }, 30_000); return () => clearInterval(c); }, [nacti]);

  // Vklady a výběry, které ještě čekají ve frontě, se počítají hned (a jsou označené).
  const cekajici = snap.fronta.filter(o => o.type === 'cash.move');
  const ocekavano = useMemo(() => {
    if (!x) return 0;
    const d = cekajici.reduce((s, o) => s + (o.kind === 'in' ? 1 : -1) * naHalere(Number(o.amount)), 0);
    return naKoruny(naHalere(x.report.expectedCash) + d);
  }, [x, cekajici]);

  const ulozPohyb = () => {
    const c = cenaZFormulare(castka);
    if (!c.ok || c.hodnota == null || !(c.hodnota > 0)) { setChybaPohybu(t('Zadej částku větší než nula.')); return; }
    store.dispatch('cash.move', { uid: novyUuid(), kind: pohyb, amount: c.hodnota, note: pozn.trim() || undefined }, by);
    store.hlaska(pohyb === 'in' ? t('Vklad zapsán.') : t('Výběr zapsán.'), 'ok');
    setPohyb(null); setCastka(''); setPozn(''); setChybaPohybu('');
    setTimeout(() => { void nacti(); }, 800);
  };

  const uzavri = async (force: boolean) => {
    setCekam(true); setChybaZ('');
    const c = spocitano.trim() ? cenaZFormulare(spocitano) : null;
    const r = await store.api('/api/terminal/reports/z', { method: 'POST', body: { uid: novyUuid(), force, ...(c && c.ok && c.hodnota != null ? { countedCash: c.hodnota } : {}) } });
    setCekam(false);
    if (!r.ok) { setChybaZ(r.code === 'open_bills' ? t('Na Terminálu jsou nezaplacené účty. Zaplať je, nebo směnu uzavři i tak.') : r.chyba); return; }
    setZOkno(false); setUzavreno({ number: Number(r.data?.shift?.number ?? 0) });
    void nacti();
  };

  if (chyba && !x) return <ErrorState title={t('Report se nenačetl')} hint={chyba} onRetry={() => { void nacti(); }} />;
  if (!x) return <div aria-busy="true" className="space-y-3"><Skeleton className="h-32" /><Skeleton className="h-64" /></div>;
  const r = x.report;
  const radky: { text: string; hodnota: string; zobraz: boolean; ikona?: string }[] = [
    { text: t('Hotově'), hodnota: price(r.cash), zobraz: true, ikona: 'coins' },
    { text: t('QR Platba'), hodnota: price(r.methods.qr), zobraz: true, ikona: 'qr' },
    { text: t('Stravenky'), hodnota: price(r.methods.voucher), zobraz: r.methods.voucher > 0, ikona: 'tag' },
    { text: t('Převodem'), hodnota: price(r.methods.transfer), zobraz: r.methods.transfer > 0, ikona: 'send' },
    { text: t('Jiné'), hodnota: price(r.methods.other), zobraz: r.methods.other > 0, ikona: 'more' },
    { text: t('Dýška'), hodnota: `${price(r.tips)} · ${t('hotově {a}, jinak {b}', { a: price(r.tipsCash), b: price(r.tipsNonCash) })}`, zobraz: true, ikona: 'gift' },
    { text: t('Slevy'), hodnota: price(r.discounts), zobraz: true, ikona: 'tag' },
    { text: t('Zaokrouhlení'), hodnota: price(r.rounding), zobraz: r.rounding !== 0 },
    { text: t('Vrácené účty'), hodnota: `${r.refunds.count} · ${price(r.refunds.total)}`, zobraz: true, ikona: 'undo' },
    { text: t('Odebrané položky'), hodnota: `${r.voids.items.count} · ${price(r.voids.items.total)}`, zobraz: true, ikona: 'trash' },
    { text: t('Otevřené účty'), hodnota: `${r.open.count} · ${price(r.open.total)}`, zobraz: true, ikona: 'receipt' },
  ];
  const pohyby = snap.den?.moves ?? [];

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap max-sm:grid max-sm:grid-cols-2">
        <div className="mr-auto max-sm:col-span-2">
          <h2 className="t-section">{t('X report · směna č. {n}', { n: x.shiftNumber })}</h2>
          <p className="t-meta tabular-nums">{r.from ? t('Od {cas} do teď', { cas: fmtCas(r.from, { jazyk }) }) : t('Celý obchodní den do teď')}</p>
        </div>
        {can.cash && <Button variant="secondary" icon="download" onClick={() => setPohyb('in')}>{t('Vklad')}</Button>}
        {can.cash && <Button variant="secondary" icon="upload" onClick={() => setPohyb('out')}>{t('Výběr')}</Button>}
        <Button variant="primary" icon="lock" className="max-sm:col-span-2" onClick={() => { setZOkno(true); setChybaZ(''); }}>{t('Uzavřít směnu (Z report)')}</Button>
      </div>

      <section className="card p-5">
        <StatRow>
          <Stat label={t('Tržba')} value={price(r.total)} />
          <Stat label={t('Účtů')} value={r.bills} />
          <Stat label={t('Průměrný účet')} value={price(r.average)} />
          <Stat label={t('Hotovost v pokladně')} value={price(ocekavano)} />
        </StatRow>
      </section>

      <div className="grid gap-3 grid-cols-1 min-[1000px]:grid-cols-2 items-start">
        <section className="card p-5" aria-label={t('Rozpis směny')}>
          <h3 className="t-card mb-2">{t('Rozpis směny')}</h3>
          <ul className="divide-y divide-[var(--surface-line)]">
            {radky.filter(x => x.zobraz).map(x => (
              <li key={x.text} className="min-h-[48px] flex items-center gap-3">
                <span className="w-5 shrink-0 text-black/45">{x.ikona && <Icon name={x.ikona} size={17} />}</span>
                <span className="flex-1">{x.text}</span>
                <span className="font-semibold tabular-nums text-right">{x.hodnota}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="card p-5" aria-label={t('Hotovost v pokladně')}>
          <h3 className="t-card">{t('Hotovost v pokladně')}</h3>
          <p className="t-meta mb-2">{t('Bez počátečního stavu: hotově z účtů + vklady − výběry.')}</p>
          <p className="text-4xl font-bold tabular-nums">{price(ocekavano)}</p>
          <p className="t-meta tabular-nums mt-1">{t('Vklady {vklady} · výběry {vybery}', { vklady: price(r.moves.in), vybery: price(r.moves.out) })}</p>
          {(pohyby.length > 0 || cekajici.length > 0) && (
            <ul className="divide-y divide-[var(--surface-line)] mt-3">
              {cekajici.map(o => (
                <li key={o.opId} className="min-h-[48px] flex items-center gap-3">
                  <Icon name={o.kind === 'in' ? 'download' : 'upload'} size={18} className="shrink-0 opacity-60" />
                  <span className="flex-1 min-w-0 truncate">{o.note || (o.kind === 'in' ? t('Vklad') : t('Výběr'))}</span>
                  <Chip tone="wait" size="sm">{t('Čeká na odeslání')}</Chip>
                  <span className="font-semibold tabular-nums">{o.kind === 'in' ? '+' : '−'}{price(Number(o.amount))}</span>
                </li>
              ))}
              {[...pohyby].reverse().map(m => (
                <li key={m.id} className="min-h-[48px] flex items-center gap-3">
                  <Icon name={m.kind === 'in' ? 'download' : 'upload'} size={18} className="shrink-0 opacity-60" />
                  <span className="flex-1 min-w-0 truncate">{m.note || (m.kind === 'in' ? t('Vklad') : t('Výběr'))}</span>
                  <span className="t-meta tabular-nums">{fmtCas(m.at, { jazyk })}</span>
                  <span className="font-semibold tabular-nums">{m.kind === 'in' ? '+' : '−'}{price(m.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <Modal open={pohyb != null} onClose={() => setPohyb(null)} className="terminal-okno" size="sm" title={pohyb === 'in' ? t('Vklad do pokladny') : t('Výběr z pokladny')}
        footer={<><Button variant="secondary" onClick={() => setPohyb(null)}>{t('Zrušit')}</Button><Button variant="primary" onClick={ulozPohyb}>{pohyb === 'in' ? t('Zapsat vklad') : t('Zapsat výběr')}</Button></>}>
        <div className="space-y-3">
          <Field label={t('Částka')} id="pohyb-castka" error={chybaPohybu || undefined}>
            <Input id="pohyb-castka" autoFocus inputMode="decimal" value={castka} onChange={e => { setCastka(e.target.value); setChybaPohybu(''); }} onKeyDown={e => { if (e.key === 'Enter') ulozPohyb(); }} />
          </Field>
          <Field label={t('Poznámka')} id="pohyb-pozn">
            <Input id="pohyb-pozn" value={pozn} maxLength={120} onChange={e => setPozn(e.target.value)} placeholder={pohyb === 'in' ? t('Třeba drobné do pokladny') : t('Třeba mléko z obchodu')} />
          </Field>
        </div>
      </Modal>

      <Modal open={zOkno} onClose={() => setZOkno(false)} className="terminal-okno" size="sm" title={t('Uzavřít směnu?')}
        subtitle={t('Z report uzavře směnu č. {n}; další X report začne od nuly. Tržba {castka}.', { n: x.shiftNumber, castka: price(r.total) })}
        footer={<><Button variant="secondary" size="lg" onClick={() => setZOkno(false)}>{t('Zrušit')}</Button>
          {chybaZ && r.open.count > 0
            ? <Button variant="danger-solid" size="lg" loading={cekam} onClick={() => { void uzavri(true); }}>{t('Uzavřít i tak')}</Button>
            : <Button variant="primary" size="lg" loading={cekam} onClick={() => { void uzavri(false); }}>{t('Uzavřít směnu')}</Button>}</>}>
        <div className="space-y-3">
          {r.open.count > 0 && <p className="note note-wait">{t('Otevřené účty: {n} za {castka}. Zůstanou otevřené do další směny.', { n: r.open.count, castka: price(r.open.total) })}</p>}
          <Field label={t('Spočítaná hotovost (nepovinné)')} id="z-hotovost" hint={t('Očekáváno {castka}', { castka: price(ocekavano) })}>
            <Input id="z-hotovost" inputMode="decimal" value={spocitano} onChange={e => setSpocitano(e.target.value)} />
          </Field>
          {chybaZ && <p role="alert" className="note note-danger">{chybaZ}</p>}
        </div>
      </Modal>

      <Modal open={!!uzavreno} onClose={() => setUzavreno(null)} className="terminal-okno" size="sm" title={t('Směna č. {n} je uzavřená', { n: uzavreno?.number ?? 0 })}
        subtitle={t('Čísla jsou připravená v uzávěrce. Tam spočítáš kasu a uzávěrku odešleš vedení.')}
        footer={<><Button variant="secondary" size="lg" onClick={() => setUzavreno(null)}>{t('Zavřít')}</Button><Button variant="primary" size="lg" icon="chevronRight" onClick={() => { setUzavreno(null); jdiNaUzaverku(); }}>{t('Otevřít uzávěrku')}</Button></>}>
        <p className="t-meta">{t('Uzávěrka (Kasa) se předvyplní hotovostí, QR Platbou a dýšky z Terminálu.')}</p>
      </Modal>
    </div>
  );
}

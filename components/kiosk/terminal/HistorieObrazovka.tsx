'use client';

// Historie: dnešní zaplacené a vrácené účty (obchodní den do 6:00), hledání v čísle, částce, stole i položkách,
// detail s položkami, způsoby platby a odkazem na účtenku; z detailu „Vrátit" (záporná účtenka) a „Znovu otevřít"
// (vrácení + nový otevřený účet s kopií položek). Bez PINu: rozhoduje oprávnění jednající osoby.
import { useEffect, useState } from 'react';
import { Button, Chip, EmptyState, ErrorState, Input, Modal, SearchField, Skeleton, Field } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT, useJazyk } from '@/lib/i18n/client';
import { fmtCas } from '@/lib/i18n/format';
import { novyUuid, nazevUctu, aktivniPolozky, type TUcet } from '@/lib/terminalKlient';
import { radekCelkem } from '@/lib/terminalUcet';
import type { TerminalSnap, terminalStore } from '@/lib/terminalStore';
import { QrKod } from './QrKod';
import { IKONA_METODY } from './terminalUi';
import { Volba } from './spolecne';
import { PoslatUctenku, useTisk } from './Tisk';

interface Radek extends Omit<TUcet, 'items'> { itemCount?: number }

export default function HistorieObrazovka({ snap, store, onOtevrenUcet }: { snap: TerminalSnap; store: typeof terminalStore; onOtevrenUcet: (uid: string) => void }) {
  const t = useT('kiosk');
  const price = usePrice();
  const { jazyk } = useJazyk();
  const [dotaz, setDotaz] = useState('');
  const [jenVracene, setJenVracene] = useState(false);
  const [data, setData] = useState<{ bills: Radek[]; count: number; total: number } | null>(null);
  const [chyba, setChyba] = useState('');
  const [znovu, setZnovu] = useState(0);
  const [detail, setDetail] = useState<Radek | null>(null);

  useEffect(() => {
    let zrusit = false;
    const c = setTimeout(async () => {
      const r = await store.api(`/api/terminal/bills?status=paid${dotaz.trim() ? `&q=${encodeURIComponent(dotaz.trim())}` : ''}${jenVracene ? '&refunded=1' : ''}`);
      if (zrusit) return;
      if (r.ok) { setData({ bills: r.data.bills ?? [], count: Number(r.data.count ?? r.data.bills?.length ?? 0), total: Number(r.data.total ?? 0) }); setChyba(''); }
      else setChyba(r.chyba);
    }, dotaz ? 300 : 0);
    return () => { zrusit = true; clearTimeout(c); };
  }, [dotaz, jenVracene, znovu, store, snap.zaplacene]);

  const nazevMetody = (k: string | null) => (k === 'cash' ? t('Hotově') : k === 'qr' ? t('QR Platba') : k === 'voucher' ? t('Stravenka') : k === 'transfer' ? t('Převodem') : k === 'other' ? t('Jiné') : t('Kombinace'));

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="t-section mr-auto">{t('Historie dne')}</h2>
        {data && <p className="t-meta tabular-nums">{t('{n, plural, one {# účet} few {# účty} other {# účtů}}', { n: data.count })} · {price(data.total)}</p>}
      </div>
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0"><SearchField value={dotaz} onChange={setDotaz} placeholder={t('Číslo účtenky, částka, stůl nebo položka')} ariaLabel={t('Hledat v historii')} /></div>
        <Volba vybrano={jenVracene} onClick={() => setJenVracene(v => !v)}>{t('Jen vrácené')}</Volba>
      </div>
      {chyba ? <ErrorState vlevo title={t('Historie se nenačetla')} hint={chyba} onRetry={() => setZnovu(n => n + 1)} />
        : !data ? <Skeleton className="h-72" />
        : data.bills.length === 0 ? <EmptyState icon="clock" title={dotaz || jenVracene ? t('Nic jsme nenašli') : t('Dnes zatím nic nezaplaceno.')} />
        : (
          <ul className="card list !p-0 overflow-hidden">
            {data.bills.map(b => (
              <li key={b.uid}>
                <button type="button" onClick={() => setDetail(b)} className="w-full min-h-[64px] px-4 py-2 flex items-center gap-3 sm:gap-4 text-left hover:bg-black/[0.03]">
                  <span className="w-11 sm:w-14 shrink-0 font-bold tabular-nums">{b.number != null ? `#${b.number}` : '—'}</span>
                  <span className="hidden sm:block w-14 shrink-0 text-black/60 tabular-nums">{b.paidAt ? fmtCas(b.paidAt, { jazyk }) : ''}</span>
                  <span className="flex-1 min-w-0">
                    <span className="block font-semibold truncate">{nazevUctu(b, t('Rychlý účet'))}</span>
                    <span className="block text-sm text-black/60 truncate">{b.paidAt && <span className="sm:hidden tabular-nums">{fmtCas(b.paidAt, { jazyk })} · </span>}{t('{n} ks', { n: b.itemCount ?? 0 })}{b.waiterName ? ` · ${b.waiterName}` : ''}</span>
                  </span>
                  <span className="hidden min-[900px]:inline-flex items-center gap-1.5 text-black/60"><Icon name={IKONA_METODY[b.method ?? ''] ?? 'swap'} size={16} />{nazevMetody(b.method)}</span>
                  {b.status === 'void' && <Chip tone="bad" size="sm">{t('Vráceno', undefined, 'ucet')}</Chip>}
                  <span className={`sm:w-24 shrink-0 whitespace-nowrap text-right font-bold tabular-nums ${b.status === 'void' ? 'line-through text-black/45' : ''}`}>{b.total != null ? price(b.total) : ''}</span>
                  <Icon name="chevronRight" size={18} className="shrink-0 text-black/40" />
                </button>
              </li>
            ))}
          </ul>
        )}
      <DetailOkno radek={detail} snap={snap} store={store} onClose={() => setDetail(null)} nazevMetody={nazevMetody}
        onZmena={() => { setZnovu(n => n + 1); void store.nactiDen(); }} onOtevrenUcet={uid => { setDetail(null); onOtevrenUcet(uid); }} />
    </div>
  );
}

function DetailOkno({ radek, snap, store, onClose, nazevMetody, onZmena, onOtevrenUcet }: {
  radek: Radek | null; snap: TerminalSnap; store: typeof terminalStore; onClose: () => void; nazevMetody: (k: string | null) => string;
  onZmena: () => void; onOtevrenUcet: (uid: string) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const [bill, setBill] = useState<TUcet | null>(null);
  const [odkaz, setOdkaz] = useState<string | null>(null);
  const [chyba, setChyba] = useState('');
  const [krok, setKrok] = useState<'detail' | 'vratit' | 'otevrit'>('detail');
  const [duvod, setDuvod] = useState('');
  const [cekam, setCekam] = useState(false);
  const can = snap.stav!.can;
  const tisk = useTisk(snap, store);
  useEffect(() => {
    setBill(null); setOdkaz(null); setChyba(''); setKrok('detail'); setDuvod('');
    if (!radek) return;
    let zrusit = false;
    void store.api(`/api/terminal/bills/${radek.uid}`).then(r => {
      if (zrusit) return;
      if (r.ok) { setBill(r.data.bill); setOdkaz(r.data.receiptUrl ?? null); } else setChyba(r.chyba);
    });
    return () => { zrusit = true; };
  }, [radek?.uid]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!radek) return <Modal open={false} onClose={onClose} title="" children={null} />;
  const duvody = [t('Reklamace'), t('Překlep obsluhy'), t('Špatný způsob platby'), t('Host si to rozmyslel')];
  const vracen = radek.status === 'void';

  const proved = async () => {
    if (!duvod.trim() && krok === 'vratit') return;
    setCekam(true);
    const r = krok === 'vratit'
      ? await store.api(`/api/terminal/bills/${radek.uid}/refund`, { method: 'POST', body: { reason: duvod.trim() } })
      : await store.api(`/api/terminal/bills/${radek.uid}/reopen`, { method: 'POST', body: { uid: novyUuid(), reason: duvod.trim() || undefined } });
    setCekam(false);
    if (!r.ok) { setChyba(r.chyba); return; }
    if (krok === 'vratit') { store.hlaska(t('Účet je vrácený. Vrácení se odečte z dnešní hotovosti a tržeb samo.'), 'ok'); onZmena(); onClose(); return; }
    store.hlaska(t('Účet je znovu otevřený. Původní platba je vrácená.'), 'ok');
    onZmena();
    if (r.data?.bill?.uid) onOtevrenUcet(r.data.bill.uid); else onClose();
  };

  if (krok !== 'detail') return (
    <Modal open onClose={onClose} className="terminal-okno" size="sm"
      title={krok === 'vratit' ? t('Vrátit zaplacený účet?') : t('Znovu otevřít účet?')}
      subtitle={krok === 'vratit' ? t('Vznikne záporná účtenka, tržba a hotovost dne se sníží samy.') : t('Původní platba se vrátí a vznikne otevřený účet se stejnými položkami.')}
      footer={<><Button variant="secondary" size="lg" onClick={() => setKrok('detail')}>{t('Zpět')}</Button>
        <Button variant={krok === 'vratit' ? 'danger-solid' : 'primary'} size="lg" loading={cekam} disabled={krok === 'vratit' && !duvod.trim()} onClick={() => { void proved(); }}>{krok === 'vratit' ? t('Vrátit účet') : t('Otevřít znovu')}</Button></>}>
      <div className="space-y-3">
        <p className="t-label">{krok === 'vratit' ? t('Důvod') : t('Důvod (nepovinný)')}</p>
        <div className="flex flex-wrap gap-2">{duvody.map(d => <Volba key={d} vybrano={duvod === d} onClick={() => setDuvod(d)}>{d}</Volba>)}</div>
        <Field label={t('Vlastní důvod')} id="hist-duvod"><Input id="hist-duvod" value={duvod} maxLength={120} onChange={e => setDuvod(e.target.value)} /></Field>
        {chyba && <p role="alert" className="note note-danger">{chyba}</p>}
      </div>
    </Modal>
  );

  const celkem = bill?.total ?? radek.total ?? 0;
  const casti = Object.entries(bill?.payments ?? {}).filter(([, v]) => Number(v) > 0);
  return (
    <Modal open onClose={onClose} className="terminal-okno" size="lg"
      title={radek.number != null ? t('Účtenka č. {n}', { n: radek.number }) : nazevUctu(radek, t('Rychlý účet'))}
      subtitle={`${nazevUctu(radek, t('Rychlý účet'))}${vracen ? ` · ${t('Vráceno', undefined, 'ucet')}` : ''}`}
      footer={<>
        <Button variant="secondary" size="lg" onClick={onClose}>{t('Zavřít')}</Button>
        <Button variant="secondary" size="lg" icon="print" loading={tisk.tisknu} disabled={!bill} onClick={() => { if (bill) void tisk.uctenka(bill, odkaz); }}>{t('Vytisknout')}</Button>
        {!vracen && <Button variant="secondary" size="lg" icon="undo" disabled={!can.storno || !bill} onClick={() => setKrok('otevrit')}>{t('Znovu otevřít')}</Button>}
        {!vracen && <Button variant="danger" size="lg" icon="trash" disabled={!can.storno || !bill} onClick={() => setKrok('vratit')}>{t('Vrátit')}</Button>}
      </>}>
      {chyba ? <p role="alert" className="note note-danger">{chyba}</p> : !bill ? <Skeleton className="h-48" /> : (
        <div className="grid gap-5 md:grid-cols-[1fr_auto]">
          <div className="space-y-3 min-w-0">
            <ul className="divide-y divide-[var(--surface-line)]">
              {aktivniPolozky(bill).map(r => (
                <li key={r.uid} className="py-2 flex items-baseline gap-3">
                  <span className="w-10 shrink-0 tabular-nums text-black/60">{r.partCount ? `1/${r.partCount}` : `${Math.round(r.qty * 1000) / 1000}×`}</span>
                  <span className="flex-1 min-w-0">{r.name}{r.modifiers.length ? <span className="text-black/60"> + {r.modifiers.map(m => m.name).join(', ')}</span> : null}</span>
                  <span className="font-semibold tabular-nums">{price(radekCelkem(r))}</span>
                </li>
              ))}
            </ul>
            <dl className="border-t border-[var(--surface-line)] pt-2 space-y-1 tabular-nums">
              {bill.summary.sleva > 0 && <div className="flex justify-between"><dt className="text-black/60">{t('Sleva')}</dt><dd>−{price(bill.summary.sleva)}</dd></div>}
              {casti.map(([k, v]) => <div key={k} className="flex justify-between"><dt className="text-black/60 inline-flex items-center gap-1.5"><Icon name={IKONA_METODY[k] ?? 'coins'} size={15} />{nazevMetody(k)}</dt><dd>{price(Number(v))}</dd></div>)}
              {bill.tip > 0 && <div className="flex justify-between"><dt className="text-black/60">{t('Dýško')}</dt><dd>{price(bill.tip)}</dd></div>}
              <div className="flex justify-between items-baseline"><dt className="font-semibold">{t('Celkem')}</dt><dd className="text-2xl font-bold">{price(celkem)}</dd></div>
            </dl>
            {!can.storno && !vracen && <p className="t-meta">{t('Vrátit nebo znovu otevřít účet smí obsluha s oprávněním ke stornu.')}</p>}
            {odkaz && <PoslatUctenku billUid={bill.uid} store={store} offline={snap.offline} className="pt-2 border-t border-[var(--surface-line)]" />}
          </div>
          {odkaz && (
            <div className="w-44 text-center space-y-1 mx-auto">
              <QrKod text={`${typeof window !== 'undefined' ? window.location.origin : ''}${odkaz}`} popisek={t('Odkaz na účtenku')} className="w-44 h-44 border border-[var(--surface-line)]" />
              <p className="t-meta">{t('Účtenka pro hosta')}</p>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

'use client';

// Zaplatit: Hotově (částka k úhradě, rychlé bankovky, klávesnice, vrácení hostovi velkým písmem), QR Platba
// (velký QR, částka, VS, „Zaplaceno" potvrzuje obsluha) a Kombinace. Platby kartou Terminál nemá.
import { useEffect, useMemo, useState } from 'react';
import { Button, Modal, Chip } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { rychleCastky, klavesnice, castkaZTextu, type TUcet } from '@/lib/terminalKlient';
import { spocitejUhradu, normalizujZaokrouhleni, vratit, naHalere, naKoruny } from '@/lib/terminalUcet';
import type { terminalStore, TerminalSnap, Zaplaceno } from '@/lib/terminalStore';
import { QrKod } from './QrKod';

type Zpusob = 'cash' | 'qr' | 'mixed';
const DYSKA = [0, 10, 20, 50];

export default function PlatbaOkno({ open, bill, snap, store, by, onClose, onZaplaceno }: {
  open: boolean; bill: TUcet; snap: TerminalSnap; store: typeof terminalStore; by: number | null;
  onClose: () => void; onZaplaceno: (z: Zaplaceno) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const total = bill.summary.total;
  const rezim = normalizujZaokrouhleni(snap.stav?.settings.cashRounding);
  const [zpusob, setZpusob] = useState<Zpusob>('cash');
  const [tip, setTip] = useState(0);
  const [tipPole, setTipPole] = useState<string | null>(null);
  const [prijato, setPrijato] = useState<string | null>(null); // null = přesně
  const [qrCast, setQrCast] = useState('');
  const [cilKlavesnice, setCilKlavesnice] = useState<'prijato' | 'qr' | 'tip'>('prijato');
  const [cekam, setCekam] = useState(false);
  const [chyba, setChyba] = useState('');
  const [qr, setQr] = useState<{ spayd: string; vs: string; offline: boolean } | { chyba: string; kod?: string } | null>(null);

  useEffect(() => { if (open) { setZpusob('cash'); setTip(0); setTipPole(null); setPrijato(null); setQrCast(''); setCilKlavesnice('prijato'); setChyba(''); setCekam(false); setQr(null); } }, [open, bill.uid]);

  const qrZadano = zpusob === 'mixed' ? castkaZTextu(qrCast) : null;
  const uhrada = useMemo(
    () => spocitejUhradu({ total, method: zpusob, qr: qrZadano, tip, rezim }),
    [total, zpusob, qrZadano, tip, rezim],
  );
  const hotove = uhrada.ok ? uhrada.hotoveCelkem : 0;
  const prijatoCislo = prijato == null ? hotove : (castkaZTextu(prijato) ?? 0);
  const v = vratit(prijatoCislo, hotove);
  const potrebujeHotovost = uhrada.ok && hotove > 0;
  const potrebujeQr = uhrada.ok && uhrada.qrCelkem > 0;
  const platnaHotovost = !potrebujeHotovost || v.chybi === 0;
  const smi = uhrada.ok && platnaHotovost && total >= 0 && (zpusob !== 'mixed' || qrZadano != null);

  // QR kód: online ze serveru (SPAYD), bez internetu složený na tabletu. Obnoví se při změně částky nebo dýška.
  const qrCastka = uhrada.ok ? uhrada.qr : 0;
  const tipDoQr = zpusob === 'qr' ? tip : 0;
  useEffect(() => {
    if (!open || !potrebujeQr || !uhrada.ok) { setQr(null); return; }
    let zrusit = false;
    const c = setTimeout(async () => {
      const r = await store.qr(bill, zpusob === 'qr' ? null : qrCastka, tipDoQr);
      if (!zrusit) setQr(r);
    }, 150);
    return () => { zrusit = true; clearTimeout(c); };
  }, [open, potrebujeQr, qrCastka, tipDoQr, zpusob, bill.uid, bill.summary.total, snap.offline]); // eslint-disable-line react-hooks/exhaustive-deps

  const klic = (k: string) => {
    if (cilKlavesnice === 'qr') { setQrCast(c => klavesnice(c, k)); return; }
    if (cilKlavesnice === 'tip') { const n = klavesnice(tipPole ?? '', k); setTipPole(n); setTip(Math.max(0, castkaZTextu(n) ?? 0)); return; }
    setPrijato(c => klavesnice(c ?? '', k));
  };
  const rychle = rychleCastky(hotove);
  const klavesy = (
    <div className="grid grid-cols-4 gap-2 w-full max-w-[460px]" role="group" aria-label={t('Klávesnice')}>
      {['7', '8', '9', '<', '4', '5', '6', 'C', '1', '2', '3', ',', '0'].map(k => (
        <button key={k} type="button" onClick={() => klic(k)} aria-label={k === '<' ? t('Smazat znak') : k === 'C' ? t('Vymazat') : k}
          className={`h-14 rounded-xl text-2xl font-bold bg-black/[0.06] hover:bg-black/[0.1] active:scale-90 transition ${k === '0' ? 'col-span-2' : ''}`}>
          {k === '<' ? <Icon name="chevronLeft" size={22} className="mx-auto" /> : k}
        </button>
      ))}
    </div>
  );

  const zaplat = async () => {
    if (!smi || !uhrada.ok) return;
    setCekam(true); setChyba('');
    const r = await store.zaplat(by, bill.uid, {
      method: zpusob, qr: zpusob === 'mixed' ? uhrada.qr : undefined,
      tendered: potrebujeHotovost ? prijatoCislo : undefined, tip: tip || undefined,
    }, uhrada);
    setCekam(false);
    if (r.druh === 'chyba') { setChyba(r.text); return; }
    onZaplaceno(r.zaplaceno);
  };

  const zpusoby: { id: Zpusob; text: string; ikona: string }[] = [
    { id: 'cash', text: t('Hotově'), ikona: 'coins' },
    { id: 'qr', text: t('QR Platba'), ikona: 'qr' },
    { id: 'mixed', text: t('Kombinace'), ikona: 'swap' },
  ];
  const ibanChybi = !!qr && 'kod' in qr && qr.kod === 'iban_missing';

  return (
    <Modal open={open} onClose={onClose} className="terminal-okno" size="xl" title={t('Zaplatit · {castka}', { castka: price(total) })}
      subtitle={uhrada.ok && uhrada.zaokrouhleni !== 0 && potrebujeHotovost ? t('Hotově zaokrouhleno o {castka}', { castka: price(uhrada.zaokrouhleni) }) : undefined}
      footer={<>
        <Button variant="secondary" onClick={onClose}>{t('Zpět k účtu')}</Button>
        <Button variant="accent" size="lg" disabled={!smi} loading={cekam} icon="check" onClick={zaplat}>
          {zpusob === 'cash' ? t('Zaplaceno hotově') : zpusob === 'qr' ? t('Zaplaceno QR') : t('Zaplaceno')}
        </Button>
      </>}>
      <div className={`grid gap-5 ${zpusob === 'qr' ? 'md:grid-cols-2' : 'md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]'}`}>
        {/* Levý sloupec: způsob, dýško, rekapitulace */}
        <div className="space-y-4">
          <div role="radiogroup" aria-label={t('Způsob platby')} className="grid gap-2">
            {zpusoby.map(z => (
              <button key={z.id} type="button" role="radio" aria-checked={zpusob === z.id} onClick={() => { setZpusob(z.id); setCilKlavesnice(z.id === 'mixed' ? 'qr' : 'prijato'); setPrijato(null); }}
                className={`min-h-14 rounded-2xl px-4 flex items-center gap-3 text-left font-semibold transition active:scale-[0.98] ${zpusob === z.id ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>
                <Icon name={z.ikona} size={22} /> {z.text}
              </button>
            ))}
          </div>
          <div>
            <p className="t-label mb-2">{t('Dýško')}</p>
            <div className="flex flex-wrap gap-2">
              {DYSKA.map(d => (
                <button key={d} type="button" aria-pressed={tip === d && tipPole == null} onClick={() => { setTip(d); setTipPole(null); if (cilKlavesnice === 'tip') setCilKlavesnice('prijato'); }}
                  className={`min-h-12 min-w-14 rounded-full px-4 font-semibold tabular-nums transition ${tip === d && tipPole == null ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>{d === 0 ? t('Bez') : price(d)}</button>
              ))}
              <button type="button" aria-pressed={cilKlavesnice === 'tip'} onClick={() => { setCilKlavesnice('tip'); setTipPole(tipPole ?? ''); }}
                className={`min-h-12 rounded-full px-4 font-semibold tabular-nums transition ${cilKlavesnice === 'tip' ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>{tipPole != null && tipPole !== '' ? `${tipPole}` : t('Jiné')}</button>
            </div>
          </div>
          <dl className="rounded-2xl bg-black/[0.04] p-4 space-y-1.5 tabular-nums">
            <div className="flex justify-between"><dt>{t('Účet')}</dt><dd className="font-semibold">{price(total)}</dd></div>
            {uhrada.ok && uhrada.zaokrouhleni !== 0 && potrebujeHotovost && <div className="flex justify-between"><dt>{t('Zaokrouhlení')}</dt><dd>{price(uhrada.zaokrouhleni)}</dd></div>}
            {tip > 0 && <div className="flex justify-between"><dt>{t('Dýško')}</dt><dd>{price(tip)}</dd></div>}
            {uhrada.ok && potrebujeHotovost && <div className="flex justify-between"><dt>{t('Hotově')}</dt><dd className="font-semibold">{price(uhrada.hotoveCelkem)}</dd></div>}
            {uhrada.ok && potrebujeQr && <div className="flex justify-between"><dt>{t('QR Platba')}</dt><dd className="font-semibold">{price(uhrada.qrCelkem)}</dd></div>}
          </dl>
        </div>

        {/* Pravý sloupec: obsah podle způsobu */}
        <div className="space-y-4 min-w-0">
          {zpusob === 'mixed' && (
            <button type="button" onClick={() => setCilKlavesnice('qr')}
              className={`w-full rounded-2xl border-2 px-4 py-3 text-left transition ${cilKlavesnice === 'qr' ? 'border-[#16181A]' : 'border-transparent bg-black/[0.04]'}`}>
              <span className="t-label block">{t('Částka přes QR')}</span>
              <span className="block text-2xl font-bold tabular-nums">{qrCast === '' ? '—' : qrCast}</span>
            </button>
          )}
          {!uhrada.ok && zpusob === 'mixed' && qrCast !== '' && <p role="alert" className="note note-danger">{t('Částka přes QR musí být větší než nula a menší než účet.')}</p>}

          {potrebujeQr && (
            <div className={zpusob === 'qr' ? 'flex flex-col items-center gap-3' : 'flex gap-4 items-center flex-wrap'}>
              <div className={`shrink-0 grid place-items-center rounded-[var(--r-md)] bg-white border border-[var(--surface-line)] ${zpusob === 'qr' ? 'w-full max-w-[460px] min-w-[360px] aspect-square' : 'w-56 h-56'}`}>
                {qr && 'spayd' in qr ? <QrKod text={qr.spayd} popisek={t('QR Platba')} className="w-full h-full" />
                  : ibanChybi ? <Icon name="warning" size={40} className="text-black/40" />
                  : qr && 'chyba' in qr ? <Icon name="warning" size={40} className="text-black/40" />
                  : <span className="t-meta">{t('Připravuji QR…')}</span>}
              </div>
              <div className={`min-w-0 space-y-1 ${zpusob === 'qr' ? 'w-full max-w-[460px] text-center' : 'flex-1'}`}>
                <p className={`font-bold tabular-nums ${zpusob === 'qr' ? 'text-5xl leading-none' : 'text-3xl'}`}>{price(uhrada.ok ? uhrada.qrCelkem : 0)}</p>
                {qr && 'spayd' in qr && <p className="t-meta tabular-nums">{t('Variabilní symbol: {vs}', { vs: qr.vs })}</p>}
                {qr && 'spayd' in qr && qr.offline && <Chip tone="wait" icon="warning">{t('QR sestaven na tabletu bez internetu')}</Chip>}
                <p className="t-meta text-pretty">{t('Host naskenuje QR v bankovní aplikaci. Až platba dorazí, klepni na Zaplaceno.')}</p>
              </div>
            </div>
          )}
          {qr && 'chyba' in qr && (
            <p role="alert" className="note note-wait">
              {ibanChybi ? t('Podnik nemá v nastavení účet pro QR Platbu. Vedení ho doplní v Nastavení → Terminál; hotovost jde dál.') : qr.chyba}
            </p>
          )}

          {potrebujeHotovost && (
            <div className="space-y-3">
              <div className="rounded-2xl bg-black/[0.04] p-4 grid grid-cols-2 gap-3 items-end">
                <div>
                  <p className="t-label">{t('K úhradě hotově')}</p>
                  <p className="text-3xl font-bold tabular-nums">{price(hotove)}</p>
                </div>
                <div className="text-right">
                  <p className="t-label">{v.chybi > 0 ? t('Chybí') : t('Vrátit hostovi')}</p>
                  <p className={`text-5xl font-bold tabular-nums leading-none ${v.chybi > 0 ? 'text-[var(--bad-ink)]' : 'text-[var(--ok-ink)]'}`} aria-live="polite">{price(v.chybi > 0 ? v.chybi : v.zmena)}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t('Přijatá hotovost')}>
                {rychle.map((c, i) => (
                  <button key={c} type="button" aria-pressed={prijato == null ? i === 0 : naHalere(castkaZTextu(prijato) ?? -1) === naHalere(c)}
                    onClick={() => { setPrijato(i === 0 ? null : String(c).replace('.', ',')); setCilKlavesnice('prijato'); }}
                    className={`min-h-14 min-w-20 rounded-2xl px-4 text-lg font-bold tabular-nums transition active:scale-95 ${(prijato == null ? i === 0 : naHalere(castkaZTextu(prijato) ?? -1) === naHalere(c)) ? 'seg-on' : 'bg-black/[0.06] hover:bg-black/[0.1]'}`}>
                    {i === 0 ? t('Přesně') : price(c)}
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => setCilKlavesnice('prijato')} aria-label={cilKlavesnice === 'tip' ? t('Dýško') : cilKlavesnice === 'qr' ? t('Částka přes QR') : t('Přijato')}
                className={`w-full max-w-[460px] rounded-2xl border-2 px-4 min-h-14 flex items-baseline justify-between gap-3 ${cilKlavesnice === 'prijato' ? 'border-[#16181A]' : 'border-transparent bg-black/[0.04]'}`}>
                <span className="t-label">{cilKlavesnice === 'tip' ? t('Dýško') : cilKlavesnice === 'qr' ? t('Částka přes QR') : t('Přijato')}</span>
                <span className="text-3xl font-bold tabular-nums">
                  {cilKlavesnice === 'tip' ? (tipPole || '0') : cilKlavesnice === 'qr' ? (qrCast || '—') : prijato == null ? price(hotove) : (prijato || '—')}
                </span>
              </button>
              {klavesy}
            </div>
          )}
          {!potrebujeHotovost && (zpusob === 'mixed' || cilKlavesnice === 'tip') && klavesy}
          {chyba && <p role="alert" className="note note-danger">{chyba}</p>}
          {snap.offline && <p className="note note-wait">{t('Bez internetu: platba se uloží na tabletu a odešle po připojení.')}</p>}
        </div>
      </div>
    </Modal>
  );
}

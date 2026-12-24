'use client';

// Stanice (KDS, celá obrazovka): fronta bonů pro bar nebo kuchyň. Bon = stůl, chod, obsluha, jak dlouho čeká
// a položky s příplatky a poznámkou. „Hotovo" bon odškrtne, „Vrátit" ho vrátí do fronty (i z pohledu Hotové).
// Fronta se obnovuje každých 5 s jen o změny (`since`), nový bon pípne (zvuk jde vypnout).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, EmptyState, ErrorState, Skeleton } from '../../ui';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';
import type { TerminalSnap, terminalStore } from '@/lib/terminalStore';
import { minutOd } from '@/lib/terminalKlient';
import { useNow } from '../KioskShiftGate';
import { useNazevChodu, Volba } from './spolecne';
import { useTisk } from './Tisk';
import { bonZeStanice } from '@/lib/terminalTisk';

interface Bon {
  id: number; billId: number; billName: string | null; tableId: number | null; tableName: string | null; waiter: string | null; stationId: number;
  course: string | null; sentAt: string; doneAt: string | null; doneBy: string | null; cancelled: boolean;
  items: { id: number; itemId: number; name: string; qty: number; modifiers: { name: string }[]; note: string | null; voided: boolean }[];
}

const POLL_MS = 5000;
const KLIC_ZVUK = 'managero-terminal-stanice-zvuk';

function pipni() {
  try {
    const Ctx = (window as any).AudioContext ?? (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 880; g.gain.value = 0.12;
    o.connect(g); g.connect(ctx.destination); o.start();
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    o.stop(ctx.currentTime + 0.4);
    setTimeout(() => { void ctx.close?.(); }, 600);
  } catch { /* bez zvuku */ }
}

export default function StaniceObrazovka({ snap, store, onZpet }: { snap: TerminalSnap; store: typeof terminalStore; onZpet: () => void }) {
  const t = useT('kiosk');
  const chodNazev = useNazevChodu();
  const now = useNow(15_000);
  const tisk = useTisk(snap, store);
  const stanice = snap.stav?.stations ?? [];
  const [stId, setStId] = useState<number | null>(stanice[0]?.id ?? null);
  const [pohled, setPohled] = useState<'fronta' | 'hotove'>('fronta');
  const [bony, setBony] = useState<Bon[] | null>(null);
  const [chyba, setChyba] = useState('');
  const [zvuk, setZvuk] = useState(true);
  const [posledni, setPosledni] = useState<Bon | null>(null);
  const since = useRef<string | null>(null);
  const znamy = useRef<Set<number>>(new Set());

  useEffect(() => { try { setZvuk(localStorage.getItem(KLIC_ZVUK) !== '0'); } catch { /* bez paměti */ } }, []);
  const prepniZvuk = () => setZvuk(z => { try { localStorage.setItem(KLIC_ZVUK, z ? '0' : '1'); } catch { /* bez paměti */ } return !z; });

  const nacti = useCallback(async (cele: boolean) => {
    if (stId == null) return;
    const status = pohled === 'fronta' ? 'pending' : 'done';
    const adresa = `/api/terminal/station/${stId}/bons?status=${status}${!cele && since.current ? `&since=${encodeURIComponent(since.current)}` : ''}`;
    const r = await store.api<{ bons: Bon[]; serverTime: string }>(adresa);
    if (!r.ok) { setChyba(r.chyba); return; }
    setChyba('');
    since.current = r.data.serverTime;
    const prisle = r.data.bons ?? [];
    if (cele) {
      setBony(prisle);
      if (pohled === 'fronta') znamy.current = new Set(prisle.map(b => b.id));
      return;
    }
    // Jen změny: hotový nebo zrušený bon z fronty zmizí, nový nebo vrácený přibude.
    const nove = prisle.filter(b => pohled === 'fronta' && !b.doneAt && !b.cancelled && !znamy.current.has(b.id));
    if (nove.length && zvuk) pipni();
    nove.forEach(b => znamy.current.add(b.id));
    setBony(cur => {
      const m = new Map((cur ?? []).map(b => [b.id, b]));
      for (const b of prisle) {
        const patri = pohled === 'fronta' ? !b.doneAt && !b.cancelled : !!b.doneAt;
        if (patri) m.set(b.id, b); else m.delete(b.id);
      }
      return [...m.values()].sort((a, b) => (pohled === 'fronta' ? a.sentAt.localeCompare(b.sentAt) : String(b.doneAt).localeCompare(String(a.doneAt))));
    });
  }, [stId, pohled, store, zvuk]);

  useEffect(() => {
    setBony(null); since.current = null;
    void nacti(true);
    const c = setInterval(() => { if (document.visibilityState !== 'hidden') void nacti(false); }, POLL_MS);
    return () => clearInterval(c);
  }, [stId, pohled]); // eslint-disable-line react-hooks/exhaustive-deps

  const oznac = async (b: Bon, done: boolean) => {
    setBony(cur => (cur ?? []).filter(x => x.id !== b.id));
    const r = await store.api(`/api/terminal/bons/${b.id}`, { method: 'PATCH', body: { done } });
    if (!r.ok) { store.hlaska(r.chyba, 'bad'); void nacti(true); return; }
    setPosledni(done ? b : null);
    if (!done) store.hlaska(t('Bon je zpátky ve frontě.'), 'ok');
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <header className="flex items-center gap-2 flex-wrap">
        <Button variant="secondary" icon="chevronLeft" onClick={onZpet} className="max-sm:!w-11 max-sm:!px-0"><span className="max-sm:sr-only">{t('Plán', undefined, 'stoly')}</span></Button>
        <h2 className="text-[26px] font-bold tracking-tight ml-1 mr-2 max-sm:text-[22px] max-[359px]:!text-lg max-[359px]:!ml-0 max-sm:mr-auto">{t('Stanice')}</h2>
        {stanice.length > 1 && (
          <div role="tablist" aria-label={t('Stanice')} className="flex gap-2 max-sm:order-last max-sm:basis-full max-sm:[&>*]:flex-1">
            {stanice.map(s => (
              <button key={s.id} type="button" role="tab" aria-selected={stId === s.id} onClick={() => setStId(s.id)}
                className={`min-h-[52px] rounded-full px-5 font-semibold transition ${stId === s.id ? 'seg-on' : 'bg-[var(--surface)] border border-[var(--surface-line)] hover:bg-black/[0.03]'}`}>{s.name}</button>
            ))}
          </div>
        )}
        <div className="flex-1 max-sm:hidden" />
        {posledni && pohled === 'fronta' && (
          <Button variant="secondary" icon="undo" onClick={() => { void oznac(posledni, false); }}>{t('Vrátit: {kde}', { kde: posledni.tableName ?? posledni.billName ?? `#${posledni.billId}` })}</Button>
        )}
        <Volba vybrano={pohled === 'hotove'} onClick={() => setPohled(p => (p === 'fronta' ? 'hotove' : 'fronta'))} className="max-[359px]:!px-4">{t('Hotové')}</Volba>
        <Volba vybrano={zvuk} onClick={prepniZvuk} className="max-[359px]:!px-3.5" aria-label={zvuk ? t('Zvuk zapnutý') : t('Zvuk vypnutý')}><Icon name={zvuk ? 'bell' : 'close'} size={18} /><span className="max-sm:sr-only">{t('Zvuk')}</span></Volba>
      </header>

      {chyba && !bony ? <ErrorState title={t('Bony se nenačetly')} hint={chyba} onRetry={() => { void nacti(true); }} />
        : !bony ? <Skeleton className="h-80" />
        : bony.length === 0 ? <EmptyState icon="cup" title={pohled === 'fronta' ? t('Fronta je prázdná') : t('Zatím nic hotového')} hint={pohled === 'fronta' ? t('Nový bon se tu objeví sám a pípne.') : undefined} />
        : (
          <ul className="flex-1 min-h-0 overflow-y-auto grid gap-3 grid-cols-[repeat(auto-fill,minmax(260px,1fr))] content-start pb-2">
            {bony.map(b => {
              const min = minutOd(b.sentAt, now || Date.now());
              const dlouho = pohled === 'fronta' && min >= 10;
              return (
                <li key={b.id} className={`card !p-0 flex flex-col overflow-hidden ${dlouho ? '!border-[var(--wait-ink)] border-2' : ''}`}>
                  <div className="px-4 pt-3 pb-2 flex items-start gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-xl font-bold leading-tight truncate">{b.tableName ?? b.billName ?? `#${b.billId}`}</p>
                      <p className="text-sm text-black/60 truncate">{[chodNazev(b.course), b.waiter].filter(Boolean).join(' · ')}</p>
                    </div>
                    <span className={`chip ${dlouho ? 'chip-wait' : 'chip-muted'} tabular-nums`}>{t('{m} min', { m: min })}</span>
                  </div>
                  <ul className="px-4 pb-3 space-y-2 flex-1">
                    {b.items.map(i => (
                      <li key={i.id} className={`flex gap-2 ${i.voided ? 'line-through text-black/40' : ''}`}>
                        <span className="w-9 shrink-0 font-bold tabular-nums text-lg">{Math.round(i.qty * 1000) / 1000}×</span>
                        <span className="flex-1 min-w-0">
                          <span className="block font-semibold text-lg leading-snug">{i.name}</span>
                          {i.modifiers.length > 0 && <span className="block text-black/65">+ {i.modifiers.map(m => m.name).join(', ')}</span>}
                          {i.note && <span className="block font-semibold text-[var(--wait-ink)]">„{i.note}“</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="p-3 pt-0 flex gap-2">
                    <Button variant="secondary" size="lg" icon="print" iconOnly loading={tisk.tisknu} aria-label={t('Vytisknout bon: {kde}', { kde: b.tableName ?? b.billName ?? `#${b.billId}` })}
                      onClick={() => { void tisk.bony([bonZeStanice(b, { stanice: stanice.find(s => s.id === b.stationId)?.name ?? null, chod: chodNazev(b.course), pasmo: snap.stav?.settings.timeZone ?? null })]); }} />
                    {pohled === 'fronta'
                      ? <Button variant="primary" size="lg" icon="check" className="flex-1 min-w-0" onClick={() => { void oznac(b, true); }}>{t('Hotovo')}</Button>
                      : <Button variant="secondary" size="lg" icon="undo" className="flex-1 min-w-0" onClick={() => { void oznac(b, false); }}>{t('Vrátit do fronty')}</Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}

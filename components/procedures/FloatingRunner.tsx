'use client';

// Plovoucí běh postupu — nad všemi rozhraními (app/providers.tsx).
//
// Kolo 69 (B6b), audit final_sorted.json / obsah-kontrola.txt: zmenšená pilulka byla plná
// limetka s animate-ping (s tlačítkem chatu dvě limetky dole) → inkoustová pilulka jako
// BulkBar, bez pulzu; oslava s konfetami, odskokem a „Hotovo!" text-2xl → klidný panel
// glass-strong s pop-in; ručně psaná tlačítka a inline SVG → Button a Icon; štítek
// „Celkový čas" verzálkami ručně → t-label. „Dokončit" je primary vždy: běžec visí nad
// stránkou, která svou limetku už má (DP: jedna limetka na obrazovce).

import React, { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useProcedures } from './ProcedureProvider';
import { parseSteps, cisloZTextu, mimoRozsah, rozsahKroku } from '@/lib/steps';
import { SKIP_REASONS } from '@/lib/procedureScoring';
import StepTimeline from './StepTimeline';
import { duvodPreskoceni } from './DetailPrubehu';
import { useOtevreniNavodu } from '@/lib/otevriNavod';
import { Icon } from '../Icons';
import { Button, Chip, Input } from '../ui';
import { useT, useJazyk } from '@/lib/i18n/client';
import { fmtCislo } from '@/lib/i18n/format';
import { LOCALE_PRO_JAZYK } from '@/lib/i18n/config';

function fmt(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.max(0, sec) % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Live mm:ss timer since a start timestamp.
function useElapsed(startedAt?: string | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  if (!startedAt) return 0;
  return Math.max(0, Math.round((now - new Date(startedAt).getTime()) / 1000));
}


// Na monitoru stál běžec na `left-4` přes boční pás a zakryl položky Sklad…Nápady —
// dokud se nesbalil, nešlo na ně kliknout (audit 2026-10 B4). Teď začíná až za pásem
// (`--runner-left` měří useOdsazeniZaPasem), na tabletu bez pásu zůstává u kraje.
const POZICE = 'fixed z-50 bottom-[calc(92px+env(safe-area-inset-bottom))] inset-x-3 md:inset-x-auto md:bottom-4 md:left-[var(--runner-left,16px)] md:w-[360px]';
const PANEL = 'overflow-hidden glass-strong rounded-3xl shadow-[shadow:var(--shadow-float)] pop-in';

/** Levá hrana běžce na monitoru: 16 px za pravou hranou viditelného bočního pásu
 *  (`<aside>` vedení i zaměstnance), jinak 16 px od kraje. Pás se dá zúžit
 *  (w-64 ↔ w-[76px]), proto ResizeObserver, ne jednorázové měření. */
function useOdsazeniZaPasem(aktivni: boolean) {
  const [left, setLeft] = useState(16);
  useEffect(() => {
    if (!aktivni || typeof window === 'undefined') return;
    let ro: ResizeObserver | null = null;
    const zmer = () => {
      const pas = [...document.querySelectorAll('aside')].find(a => {
        const r = a.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left < 40 && r.height > window.innerHeight / 2;
      });
      setLeft(pas ? Math.round(pas.getBoundingClientRect().right + 16) : 16);
      return pas;
    };
    const pas = zmer();
    if (pas && typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(() => zmer()); ro.observe(pas); }
    window.addEventListener('resize', zmer);
    return () => { ro?.disconnect(); window.removeEventListener('resize', zmer); };
  }, [aktivni]);
  return left;
}

/** Jak dlouho visí shrnutí hotového postupu, než zmizí samo (N94). */
const OSLAVA_MS = 8000;

/** N94: běžec leží nad stránkou — dokud je otevřený, dostane stránka dole tolik místa, aby šly zakryté řádky odrolovat nad něj.
 *  Terminál má vlastní rozvržení na výšku okna, tam se nic nepřidává. */
function useMistoPodBezcem(ref: React.RefObject<HTMLDivElement | null>, klic: string) {
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined' || document.querySelector('[data-terminal]')) return;
    // Roluje <main> (rozhraní jsou na výšku okna), ne dokument — místo dostane on, přes proměnnou v app/globals.css.
    const koren = document.documentElement;
    const zmer = () => koren.style.setProperty('--bezec-dole', `${Math.round(window.innerHeight - el.getBoundingClientRect().top + 16)}px`);
    zmer();
    koren.dataset.bezecOtevren = '';
    const ro = new ResizeObserver(zmer);
    ro.observe(el);
    window.addEventListener('resize', zmer);
    return () => { ro.disconnect(); window.removeEventListener('resize', zmer); delete koren.dataset.bezecOtevren; koren.style.removeProperty('--bezec-dole'); };
  }, [ref, klic]);
}

export default function FloatingRunner() {
  const t = useT('postupy');
  const { active, justCompleted, syncFailed, toggleItem, toggleSkip, setSkipReason, setValue, complete, cancel, dismissCelebration } = useProcedures();
  const { jazyk } = useJazyk();
  const cislo = (n: number) => fmtCislo(n, { locale: LOCALE_PRO_JAZYK[jazyk] });
  // Měřené kroky (kolo 7): rozepsaný text pole (ať „4," při psaní nezmizí) a krok, u kterého
  // člověk zkusil odškrtnout bez hodnoty.
  const [texty, setTexty] = useState<Record<number, string>>({});
  const [chybiHodnota, setChybiHodnota] = useState<number | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [completing, setCompleting] = useState(false);
  // Skipping asks WHY — the reason decides whether it costs points.
  const [skipFor, setSkipFor] = useState<number | null>(null);
  const [skipNote, setSkipNote] = useState('');
  const elapsed = useElapsed(active?.startedAt);
  const bodyRef = useRef<HTMLDivElement>(null);
  const odsazeni = useOdsazeniZaPasem(!!(active || justCompleted));
  const stylPozice = { ['--runner-left' as string]: `${odsazeni}px` } as CSSProperties;

  // Běžec visí v `app/providers.tsx`, tedy nad vedením, zaměstnancem
  // i tabletem naráz, a sám neví, kde je. Na tabletu si otevírání přebírá
  // kiosk (přepne záložku), jinde stačí odkaz odvozený z cesty. Když ani
  // jedno, tlačítko se nevykreslí — viz lib/otevriNavod.ts.
  const navodOdkaz = useOtevreniNavodu();

  // Reset transient UI when a new run starts / celebration appears.
  useEffect(() => { if (active) { setMinimized(false); setConfirmClose(false); setConfirmFinish(false); setTexty({}); setChybiHodnota(null); } }, [active?.id]);

  const obal = useRef<HTMLDivElement>(null);
  useMistoPodBezcem(obal, active && !minimized ? `beh-${active.id}` : '');
  const oslava = !active && justCompleted ? justCompleted : null;
  useEffect(() => {
    if (!oslava) return;
    const c = setTimeout(dismissCelebration, OSLAVA_MS);
    return () => clearTimeout(c);
  }, [oslava, dismissCelebration]);

  if (!active && !justCompleted) return null;

  // ---- Celebration ----
  if (!active && justCompleted) {
    return (
      <div className={POZICE} style={stylPozice}>
        <div className={PANEL} role="status" data-bezec-hotovo>
          <div className="px-6 py-6 text-center">
            <span aria-hidden className="chip-ok mx-auto grid h-11 w-11 place-items-center rounded-full"><Icon name="check" size={20} strokeWidth={2.2} /></span>
            <h3 className="t-section mt-3">{t('Postup je hotový')}</h3>
            <p className="t-meta mt-1 truncate">{justCompleted.name}</p>
            <p className="mt-4 text-[28px] font-bold leading-none tracking-tight text-[#16181A] tabular-nums">{fmt(justCompleted.duration)}</p>
            <p className="t-label mt-1.5">{t('Celkový čas')}</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
              <Chip tone="ok" size="sm" icon="check">{t('{n, plural, one {# krok} few {# kroky} other {# kroků}} splněno', { n: justCompleted.done })}</Chip>
              {justCompleted.skipped > 0 && <Chip tone="wait" size="sm">{t('{n} přeskočeno', { n: justCompleted.skipped })}</Chip>}
            </div>
            <Button variant="primary" block className="mt-5 sm:w-full" onClick={dismissCelebration}>{t('Zavřít')}</Button>
          </div>
        </div>
      </div>
    );
  }

  if (!active) return null;

  const total = active.totalItems || active.items.length;
  const done = active.checkedItems.length;
  const skipped = active.skippedItems.length;
  const remaining = Math.max(0, total - done - skipped); // neither done nor skipped
  const allDone = total > 0 && done >= total;
  const unfinished = skipped + remaining; // everything not actually done
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  // Měřené kroky: odškrtnout jde až s hodnotou (HACCP — „hotovo" bez čísla nic neříká).
  const kroky = parseSteps(active.items);
  const hodnoty = active.values ?? {};
  const merene = kroky.map((k, i) => ({ k, i })).filter(x => x.k.valueKind === 'number');
  const idPole = (i: number) => `runner-${active.id}-hodnota-${i}`;
  const odskrtni = (i: number) => {
    const k = kroky[i];
    if (k?.valueKind === 'number' && !active.checkedItems.includes(i) && hodnoty[String(i)] == null) {
      setChybiHodnota(i);
      const pole = document.getElementById(idPole(i));
      pole?.scrollIntoView({ block: 'nearest' });
      pole?.focus({ preventScroll: true });
      return;
    }
    toggleItem(i);
  };
  const zapis = (i: number, text: string) => {
    setTexty(prev => ({ ...prev, [i]: text }));
    const n = cisloZTextu(text);
    setValue(i, n);
    if (n != null && chybiHodnota === i) setChybiHodnota(null);
  };

  const doCancel = () => { cancel(); setConfirmClose(false); };
  const doComplete = async () => { setCompleting(true); await complete(); setCompleting(false); };
  // Finishing: straight through when everything's done, otherwise ask first.
  const onFinishClick = () => { if (allDone) doComplete(); else setConfirmFinish(true); };

  // ---- Minimized pill ----
  if (minimized) {
    return (
      <Button variant="primary" onClick={() => setMinimized(false)} aria-label={t('Otevřít průběh postupu {nazev}', { nazev: active.name })}
        style={stylPozice}
        className="fixed z-50 bottom-[calc(92px+env(safe-area-inset-bottom))] left-4 md:bottom-4 md:left-[var(--runner-left,16px)] shadow-[shadow:var(--shadow-float)]">
        <Icon name="play" size={14} />
        <span className="max-w-[140px] truncate">{active.name}</span>
        <span className="tabular-nums text-[#C8F542]">{done}/{total}</span>
      </Button>
    );
  }

  // ---- Full floating window ----
  return (
    <div ref={obal} className={POZICE} style={stylPozice} data-bezec>
      <div className={PANEL}>
        {/* Průběh: inkoust, ne limetka — limetka je akce. */}
        <div className="h-1 w-full bg-black/[0.06]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t('Hotové kroky')}>
          <div className="h-full bg-[#16181A] transition-[width] duration-300 ease-out" style={{ width: `${pct}%` }} />
        </div>

        {/* The ticks live on this device but never reached the server, so the
            employer wouldn't see the run at all. */}
        {syncFailed && (
          // 13 px, ne 11: je to nejdůležitější věta v celém okně a na
          // tabletu za barem se čte na délku paže.
          <p className="note note-wait !rounded-none flex items-start gap-1.5 text-[13px] font-medium leading-snug" role="alert">
            <Icon name="warning" size={16} className="mt-px shrink-0" />
            
            {t('Neukládá se na server — zkontroluj připojení a zkus to znovu. Postup zůstane otevřený, dokud se odeslání nepovede.')}
          </p>
        )}

        {/* Header */}
        <div className="flex items-center gap-1 px-4 pt-3 pb-2">
          <div className="min-w-0 flex-1">
            <h3 className="t-card truncate">{active.name}</h3>
            <p className="t-meta mt-0.5 flex items-center gap-2 tabular-nums">
              <span>{done}/{total}</span>
              <span aria-hidden className="text-black/25">·</span>
              <span className="inline-flex items-center gap-1"><Icon name="clock" size={13} />{fmt(elapsed)}</span>
            </p>
          </div>
          <Button variant="ghost" size="sm" iconOnly icon="minus" aria-label={t('Zmenšit')} title={t('Zmenšit')} onClick={() => setMinimized(true)} />
          <Button variant="ghost" size="sm" iconOnly icon="close" aria-label={t('Zrušit průběh')} title={t('Zrušit průběh')} onClick={() => setConfirmClose(true)} />
        </div>

        {confirmClose ? (
          /* Confirm cancel — replaces the card body cleanly (no foggy overlay) */
          <div className="px-5 pb-5 pt-3 text-center pop-in">
            <p className="text-sm font-semibold text-[#16181A]">{t('Zrušit tento průběh?')}</p>
            <p className="t-meta mt-1">{t('Odškrtnuté kroky se neuloží.')}</p>
            <div className="mt-4 flex gap-2">
              <Button variant="secondary" block className="flex-1" onClick={() => setConfirmClose(false)}>{t('Pokračovat')}</Button>
              <Button variant="danger-solid" block className="flex-1" onClick={doCancel}>{t('Zrušit průběh')}</Button>
            </div>
          </div>
        ) : confirmFinish ? (
          /* Confirm finishing with unfinished steps */
          <div className="px-5 pb-5 pt-3 text-center pop-in">
            <p className="text-sm font-semibold text-[#16181A]">{t('Dokončit, i když není vše hotové?')}</p>
            <p className="t-meta mt-1 text-pretty">
              {[skipped > 0 ? t('přeskočeno: {n, plural, one {# krok} few {# kroky} other {# kroků}}', { n: skipped }) : null, remaining > 0 ? t('neodškrtnuto: {n, plural, one {# krok} few {# kroky} other {# kroků}}', { n: remaining }) : null].filter(Boolean).join(', ')}.
              {' '}{t('Vedení uvidí, co zůstalo nedokončené.')}
            </p>
            <div className="mt-4 flex gap-2">
              <Button variant="secondary" block className="flex-1" onClick={() => setConfirmFinish(false)} disabled={completing}>{t('Pokračovat')}</Button>
              <Button variant="primary" block className="flex-1" onClick={doComplete} loading={completing}>{t('Přesto dokončit')}</Button>
            </div>
          </div>
        ) : (
          <>
            {/* Steps timeline */}
            <div ref={bodyRef} className="max-h-[46vh] md:max-h-[340px] overflow-y-auto scrollbar-thin px-3.5 pb-2 pt-1">
              <StepTimeline
                steps={kroky}
                statuses={{
                  ...Object.fromEntries(active.skippedItems.map(i => [i, 'skipped' as const])),
                  ...Object.fromEntries(active.checkedItems.map(i => [i, 'done' as const])),
                }}
                onToggle={odskrtni}
                onSkip={(i) => {
                  if (active.skippedItems.includes(i)) toggleSkip(i);
                  else { setSkipFor(i); setSkipNote(''); }
                }}
                interactive
                compact
                {...navodOdkaz}
              />
              {/* Naměřené hodnoty (kolo 7): pole pod kroky — StepTimeline je sdílený s detailem
                  a návody, do jeho řádku se pole nepřidává. Číslo palcem: inputMode decimal,
                  čárka i tečka, jednotka v poli; mimo rozsah upozorní, ale neblokuje. */}
              {merene.length > 0 && (
                <div className="mt-1 mb-2 space-y-2" role="group" aria-labelledby={`runner-${active.id}-hodnoty`}>
                  <p id={`runner-${active.id}-hodnoty`} className="t-label px-0.5">{t('Naměřené hodnoty')}</p>
                  {merene.map(({ k, i }) => {
                    const v = hodnoty[String(i)];
                    const mimo = mimoRozsah(k, v);
                    const rozsah = rozsahKroku(k, cislo);
                    const preskoceno = active.skippedItems.includes(i);
                    return (
                      <div key={i} className="well p-2.5">
                        <label htmlFor={idPole(i)} className="block text-sm font-semibold leading-snug text-[#16181A] text-pretty">
                          <span className="tabular-nums text-black/45">{i + 1}.</span> {k.text}
                        </label>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <div className="relative w-full sm:w-auto">
                            <Input id={idPole(i)} inputMode="decimal" autoComplete="off" enterKeyHint="done" disabled={preskoceno}
                              value={texty[i] ?? (v != null ? cislo(v) : '')}
                              onChange={e => zapis(i, e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (hodnoty[String(i)] != null && !active.checkedItems.includes(i)) toggleItem(i); } }}
                              aria-invalid={mimo || undefined}
                              aria-describedby={`${idPole(i)}-info`}
                              className={`!w-full sm:!w-28 min-h-11 tabular-nums ${k.valueUnit ? 'pr-12' : ''}`} />
                            {k.valueUnit && <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-black/45">{k.valueUnit}</span>}
                          </div>
                          {mimo && <Chip tone="bad" size="sm" icon="warning">{t('mimo rozsah')}</Chip>}
                        </div>
                        <p id={`${idPole(i)}-info`} className={`t-meta mt-1 ${chybiHodnota === i ? '!text-bad-ink' : ''}`} role={chybiHodnota === i ? 'alert' : undefined}>
                          {chybiHodnota === i
                            ? t('Nejdřív zapiš naměřenou hodnotu, pak krok odškrtni.')
                            : rozsah ? t('Rozsah {rozsah}', { rozsah }) : t('Zapiš naměřenou hodnotu.')}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {skipFor != null && (
              <div className="px-3.5 pb-2">
                <div className="well p-3 space-y-2" role="group" aria-label={t('Proč krok přeskakuješ')}>
                  <p className="text-xs font-semibold text-[#16181A]">{t('Proč krok přeskakuješ?')}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {SKIP_REASONS.map(r => (
                      <button key={r.id} type="button"
                        disabled={r.id === 'other' && !skipNote.trim()}
                        onClick={() => {
                          if (r.id === 'other' && !skipNote.trim()) return;
                          toggleSkip(skipFor);
                          setSkipReason(skipFor, r.id, r.id === 'other' ? skipNote.trim() : undefined);
                          setSkipFor(null);
                        }}
                        className="filter-pill tap-target seg-off glass disabled:opacity-50">
                        {duvodPreskoceni(r.id, t)}{r.excused ? '' : ` ${t('(−body)')}`}
                      </button>
                    ))}
                  </div>
                  <Input value={skipNote} onChange={e => setSkipNote(e.target.value)} maxLength={200}
                    aria-label={t('Důvod přeskočení (u „Jiný důvod“ povinný)')} placeholder={t('U „Jiný důvod" napiš proč…')} />
                  <Button variant="ghost" size="sm" onClick={() => setSkipFor(null)}>{t('Zrušit')}</Button>
                </div>
              </div>
            )}

            {/* Footer / complete */}
            <div className="px-3 pb-3 pt-1 space-y-2">
              {/* Live tally — highlights anything not yet finished */}
              {unfinished > 0 && (
                <p className="t-meta text-center">
                  {t('{n} hotovo', { n: done })}
                  {skipped > 0 && <span className="text-wait-ink"> · {t('{n} přeskočeno', { n: skipped })}</span>}
                  {remaining > 0 && <> · {t('{n} zbývá', { n: remaining })}</>}
                </p>
              )}
              <Button variant="primary" block icon="check" onClick={onFinishClick} loading={completing} className="sm:w-full">{t('Dokončit')}</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

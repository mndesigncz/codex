'use client';

// Celá uzávěrka na jedné obrazovce.
//
// Do uzávěrky se toho vyplňuje hodně — peníze, pohyby v kase, bankovky, důvod
// rozdílu, předávka další směně, kdo na směně byl. V seznamu se z toho dá
// ukázat jen shrnutí, protože uzávěrek jsou na obrazovce desítky. Když si ale
// vedení jednu rozklikne, chce vidět všechno, a k tomu i to, co uzávěrka sama
// neobsahuje, ale patří ke stejnému dni: co říká pokladna, kdo byl doopravdy
// odpíchnutý, jaké postupy proběhly, jaké účtenky přibyly.
//
// Nic se tu neschovává za „zobrazit více". Když člověk něco vyplnil, musí to
// být vidět — i kdyby to bylo jen proto, aby poznal, že to vyplňovat nemusel.

import { useEffect, useState, useCallback, useRef } from 'react';
import { Icon } from '../Icons';
import { PersonLink } from './ProfileLinkProvider';
import { useMoney, useSymbol } from '../CurrencyProvider';
import {
  Closing, expectedCash, expectedCashLines, cashLeft,
  movementLabel, diffReasonLabel, hasDenominations, normalizePhotos, MOVEMENT_KINDS, vyplatyZKasyUzaverky, vyplatyICizim, type DruhFotky,
} from '@/lib/closing';
import { rozdilUzaverky, maSkrytouTrzbu } from '@/lib/uzaverkyPrehled';
import { okJson, apiMessage } from '@/lib/api';
import { dbTimeHM, dbTimeDayHM } from '@/lib/pragueTime';
import { useModal } from '@/lib/useModal';
import { otevriDen } from '@/lib/denUdalost';
import { openPrint, esc } from '@/lib/printDoc';
import { DiscardGuard } from '../ui/DiscardGuard';
import { Avatar, Button, Chip } from '../ui';
import { useSmi } from '../widgety/NavigaceKontext';
import type { PovinnaPolozka } from '@/lib/povinnePredUzaverkou';
import { useT } from '@/lib/i18n/client';
import { useLocale } from './jazyk';
import { Poznamky } from '../Poznamky';
import { NavicUzaverky } from '../navic-vedeni/NavicUzaverky';
import { TrestTlacitko, TrestyUzaverky } from '../tresty-vedeni/TrestyUzaverky';
import { textNavrhu } from '@/lib/tresty';
import { TlacitkoHodnotitSmenu, useSmiHodnotitSmenu } from '../hodnoceni-smeny/TlacitkoHodnotitSmenu';

type Person = { id: number; name: string; avatar?: string | null };

interface Detail {
  closing: Closing & {
    approved?: boolean; covered_by?: number | null; approvedByName?: string | null;
    approved_by?: number | null; review_note?: string | null; shift_date?: string | null;
    event_title?: string | null; tips_card?: number | null;
    /** Server cizí uzávěrce roli bez finance.trzby smaže tržbu, spropitné a stav kasy. */
    trzbaSkryta?: boolean;
  };
  crew: Person[];
  covered: { id: number; employeeId: number; name: string | null; avatar: string | null; selfPayout: number }[];
  planned: { employee: Person | null; startTime: string; endTime: string; type: string; autoCreated: boolean }[];
  attendance: { id: number; employee: Person | null; clockIn: string; clockOut: string | null; source: string | null; note: string | null; minutes: number | null }[];
  procedures: { id: number; name: string; employee: Person | null; status: string; completedAt: string | null; durationSeconds: number | null; done: number; total: number; required: boolean }[];
  missingProcedures: string[];
  /** Povinné postupy a úkoly, které ten den chyběly (návody ne — stav čtení je dnešní, ne tehdejší).
   *  Starší server pole neposílá, pak platí jen missingProcedures. */
  missingRequired?: PovinnaPolozka[];
  tasks: { id: number; title: string; employee: Person | null; completedAt: string | null; priority: string }[];
  receipts: { id: number; employee: Person | null; photoUrl: string | null; supplier: string | null; amount: number; note: string | null; createdAt: string }[];
  pos: null | {
    bills: number; total: number; cash: number; card: number; other: number;
    tips: number; tipsCash: number; tipsCard: number; tipsOther: number;
    siblingClosings: number; dayCash: number; dayCard: number; diffCash: number; diffCard: number;
  };
  products: { name: string | null; qty: number }[];
  notes: string[];
  day: string;
  /** Zdroj tržeb podniku: u Terminálu je nehotová tržba QR Platba, ne karta. */
  zdroj?: 'terminal' | 'partner' | 'none';
}

const hhmm = dbTimeHM;
const dayTime = dbTimeDayHM;

const hours = (min: number | null) =>
  min == null ? '—' : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;

/** Nadpis oddílu. Ploché — žádná karta v kartě v kartě. */
function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="pt-5 first:pt-0">
      <h3 className="t-label mb-2.5">{title}</h3>
      {hint && <p className="t-meta -mt-1.5 mb-2.5">{hint}</p>}
      {children}
    </section>
  );
}

/** Řádek štítek → hodnota, zarovnaný na desetinné čárce. */
/** „7 h 40 min" z milisekund — pro popisek mzdy. */
function hodinyMinuty(ms: number): string {
  const min = Math.round(ms / 60000);
  const h = Math.floor(min / 60), m = min % 60;
  return h > 0 ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

function Row({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'plus' | 'minus' | 'strong' }) {
  return (
    <div className="flex items-baseline justify-between gap-x-4 gap-y-0.5 flex-wrap py-1.5">
      <span className="text-[13px] text-black/50 min-w-0 flex-1 basis-24">{label}</span>
      <span className={`shrink-0 whitespace-nowrap tabular-nums text-sm ${
        tone === 'strong' ? 'font-bold text-[#16181A]'
          : tone === 'plus' ? 'font-semibold text-[#5B7A08]'
          : tone === 'minus' ? 'font-semibold text-bad-ink'
          : 'font-semibold text-[#16181A]'}`}>{value}</span>
    </div>
  );
}

export default function ClosingDetail({ id, onClose, onChanged, payDailyCash, mazatVlastni }: {
  id: number; onClose: () => void; onChanged?: () => void; payDailyCash?: boolean;
  /** Otevřeno z widgetu Moje uzávěrky (jen vlastní uzávěrky): smazat smí i autor
   *  s uzaverky.mazat_vlastni — server to ověří znovu. */
  mazatVlastni?: boolean;
}) {
  const loc = useLocale();
  const t = useT('sprava');
  // Hodnocení celé směny (lib/hodnoceniSmeny): pochvala i kritika směny, ke které uzávěrka patří.
  const smiHodnotitSmenu = useSmiHodnotitSmenu();
  const tRef = useRef(t); tRef.current = t; // callbacky nesmí držet starý jazyk po přepnutí
  const money = useMoney();
  const symbol = useSymbol();
  // Jediné okno v aplikaci, které si překryv skládalo samo. Mělo sice
  // `role="dialog"`, ale Escape ho nezavřel, Tab z něj utekl na stránku pod
  // ním a pozadí se scrollovalo — a je to zrovna to okno, ve kterém se čte
  // nejvíc čísel. `useModal` řeší fokus, Escape i zámek posouvání.
  const modal = useModal<HTMLDivElement>(true, onClose, t('Detail uzávěrky'));
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qr = d?.zdroj === 'terminal';

  const load = useCallback(async () => {
    const t = tRef.current;
    setErr(null);
    try {
      const res = await fetch(`/api/closings/${id}`);
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setErr(j.error ?? t('Detail se nepodařilo načíst.'));
        return;
      }
      setD(await res.json());
    } catch {
      setErr(t('Detail se nepodařilo načíst — zkontroluj připojení.'));
    }
  }, [id]);

  const c = d?.closing;
  // Nový server posílá postupy i úkoly; starší jen názvy postupů — ty se převedou do stejného tvaru.
  const chybelo: Pick<PovinnaPolozka, 'typ' | 'id' | 'nazev' | 'ikona' | 'kdo'>[] = d
    ? (Array.isArray(d.missingRequired)
      ? d.missingRequired
      : (d.missingProcedures ?? []).map((nazev, i) => ({ typ: 'postup' as const /* i18n-ok (id) */, id: -1 - i, nazev, ikona: null, kdo: null })))
    : [];
  // Bez finance.trzby server tržbová pole maže. Počítat z nich rozdíl kasy by dalo
  // NaN → „Manko 0 Kč" a vedení by schvalovalo podle falešného manka; proto se
  // rozdíl, očekávaná kasa i celé peněžní řádky u skryté uzávěrky vůbec nekreslí.
  const skryta = !!c && maSkrytouTrzbu(c);
  const diff = c && !skryta ? (rozdilUzaverky({ ...c, covered_by: null }) ?? 0) : 0;
  // Výplata z kasy i kolegům (R8-5): řádek se jmenuje „Výplaty z kasy" a rozepíše se po lidech.
  const cizimVyplata = !!c && vyplatyICizim(c);
  const vyplaty = c ? vyplatyZKasyUzaverky(c) : [];
  const lines = c && !skryta ? expectedCashLines(c, { payoutLabel: cizimVyplata ? t('Výplaty z kasy') : t('Výplata zaměstnance') }) : [];
  const cashTips = c && !skryta ? Math.max(0, (c.tips ?? 0) - (Number(c.tips_card) || 0)) : 0;
  // Fotky dokladů (R8-5): výpis z terminálu, Z-report, účtenky výdajů — náhledy s proklikem na celou velikost.
  const fotky = c ? normalizePhotos(c.photos) : [];
  const druhFotky = (d: DruhFotky) => (d === 'terminal' ? t('Výpis z terminálu') : d === 'zreport' ? t('Z-report pokladny') : t('Účtenka výdaje'));

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  // Tisk staví na týchž řádcích jako obrazovka, aby papír a appka nikdy
  // neukazovaly jiné číslo. Dokument skládá `lib/printDoc`: společný
  // černobílý vzhled a — hlavně — poznatelný neúspěch, když prohlížeč
  // tiskové okno zablokuje. Dřív se v takovém případě nestalo nic.
  const [printFailed, setPrintFailed] = useState(false);
  const print = () => {
    if (!c) return;
    const row = (label: string, val: string, strong = false) =>
      `<tr><td>${esc(label)}</td><td class="num"${strong ? ' style="font-weight:700"' : ''}>${esc(val)}</td></tr>`;
    // Skrytá tržba se netiskne ani jako nula — papír by lhal stejně jako obrazovka.
    const body = `<table><tbody>
        ${skryta ? '' : lines.map(l => row(l.label, `${l.sign < 0 ? '− ' : '+ '}${money(l.amount)}`)).join('')}
        ${skryta ? '' : row(t('Očekávaný stav kasy'), money(expectedCash(c)), true)}
        ${skryta ? '' : row(t('Skutečný stav kasy'), money(c.closing_cash), true)}
        ${skryta ? '' : row(diff === 0 ? t('Kasa sedí') : diff > 0 ? t('Přebytek') : t('Manko'), (diff > 0 ? '+' : '') + money(diff), true)}
        ${skryta ? '' : Number(c.final_removal) ? row(t('Odvod na konci směny'), '− ' + money(Number(c.final_removal))) + row(t('Zůstalo v kase'), money(cashLeft(c))) : ''}
        ${skryta ? '' : row(qr ? t('QR Platba') : t('Tržba kartou'), money(c.card_revenue))}
        ${skryta ? '' : row(t('Spropitné hotově'), money(cashTips))}
        ${skryta ? '' : row(qr ? t('Spropitné QR Platbou') : t('Spropitné kartou'), money(Number(c.tips_card) || 0))}
        ${row(t('Zákazníků'), String(c.customers))}
        ${d?.pos ? row(t('Pokladna — hotovost'), money(d.pos.cash)) + row(qr ? t('Pokladna — QR Platba') : t('Pokladna — karta'), money(d.pos.card)) : ''}
      </tbody></table>
      ${c.notes ? `<p class="note">${esc(t('Poznámka: {text}', { text: c.notes }))}</p>` : ''}`;
    const ok = openPrint({
      title: t('Uzávěrka — {den}', { den: new Date(c.date + 'T00:00:00').toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) }),
      subtitle: `${c.shift_label ?? ''}${c.shift_label ? ' · ' : ''}${t('vyplnil/a {jmeno}', { jmeno: c.author_name ?? '—' })}${c.created_at ? ` · ${dayTime(c.created_at)}` : ''}`,
      body,
    });
    setPrintFailed(!ok);
  };

  // Smazání se potvrzuje v patičce okna (dřív confirm() prohlížeče). Modal
  // by tu byl okno nad oknem — detail sám je překryv nad stránkou.
  const [potvrdSmazani, setPotvrdSmazani] = useState(false);
  const smi = useSmi();
  const smiSchvalit = smi('uzaverky.schvalovat');
  // Cizí uzávěrku maže jen vedení (uzaverky.mazat); vlastní i autor, když detail
  // otevřel z widgetu Moje uzávěrky (tam jsou jen jeho uzávěrky).
  const smiSmazat = smi('uzaverky.mazat') || (!!mazatVlastni && smi('uzaverky.mazat_vlastni'));
  const remove = async () => {
    if (!c) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/closings/${id}`, { method: 'DELETE' });
      if (!res.ok) { setErr(t('Uzávěrku se nepodařilo smazat.')); return; }
      onChanged?.();
      onClose();
    } finally { setBusy(false); }
  };

  // Bez kontroly odpovědi tlačítko po 403 nebo 400 „chybí migrace" jen přestalo
  // se točit a uzávěrka dál „čekala na schválení" bez jediného slova.
  const approve = async () => {
    setBusy(true);
    setErr(null);
    try {
      await okJson(await fetch(`/api/closings/${id}`, { method: 'PATCH' }));
      await load();
      onChanged?.();
    } catch (e) {
      setErr(apiMessage(e, t('Uzávěrku se nepodařilo schválit.')));
    } finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center modal-overlay p-0 sm:p-4"
      onClick={onClose}>
      <div ref={modal.ref} {...modal.dialogProps}
        className="modal-sheet w-full sm:max-w-2xl rounded-t-3xl sm:rounded-3xl max-h-[94vh] sm:max-h-[90vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}>
        <DiscardGuard guard={modal.guard} />

        {/* Hlavička drží datum a rozdíl pořád na očích, i když se scrolluje. */}
        <div className="dock-strong shrink-0 px-5 sm:px-6 py-4 flex items-start justify-between gap-3 border-b border-black/[0.07]">
          <div className="min-w-0">
            <p className="font-bold tracking-tight text-[#16181A] text-lg truncate">
              {c ? new Date(c.date + 'T00:00:00').toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : t('Uzávěrka')}
            </p>
            <p className="text-xs text-black/45 truncate">
              {c?.shift_label ? `${c.shift_label} · ` : ''}
              {t('vyplnil/a {jmeno}', { jmeno: c?.author_name ?? '—' })}
              {c?.created_at ? ` · ${dayTime(c.created_at)}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            {c && !c.covered_by && !skryta && (
              // Stav rozdílu jako Chip (tóny ze stavových tokenů, i v tmavém režimu) —
              // dřív ručně psaná pilulka s hexy mimo tokeny.
              <Chip tone={diff === 0 ? 'ok' : diff > 0 ? 'info' : 'bad'} className="tabular-nums">
                {diff === 0 ? t('Sedí') : `${diff > 0 ? '+' : ''}${money(diff)}`}
              </Chip>
            )}
            {c && (
              // Celý den té uzávěrky: tržba z pokladny, otevřené účty, výdaje, směny. Okno uzávěrky se nejdřív zavře.
              <Button variant="ghost" size="sm" icon="calendar"
                onClick={() => { onClose(); otevriDen(String(c.shift_date ?? c.date).slice(0, 10), 'uzaverky'); }}>{t('Celý den')}</Button>
            )}
            <button onClick={modal.guard.attemptClose} aria-label={t('Zavřít')}
              className="tap-target h-9 w-9 flex items-center justify-center rounded-full text-black/40 hover:text-[#16181A] hover:bg-black/[0.06] transition-colors">
              <Icon name="close" size={17} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto scrollbar-thin px-5 sm:px-6 py-5 divide-y divide-black/[0.06]">
          {err && !d && <p className="text-sm text-bad-ink py-4">{err}</p>}
          {!d && !err && <p className="text-sm text-black/40 py-8 text-center">{t('Načítám…')}</p>}

          {d && c && (
            <>
              {/* Co všechno se do uzávěrky vyplnilo. Nulové kolonky zůstávají —
                  „nula" je taky odpověď a její chybění vypadá jako opomenutí. */}
              <Section title={t('Vyplněná čísla')}>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-5">
                  <Row label={t('Kasa na začátku')} value={money(c.opening_cash)} />
                  {!skryta && <Row label={t('Tržba hotově')} value={money(c.cash_revenue)} />}
                  {!skryta && <Row label={qr ? t('QR Platba') : t('Tržba kartou')} value={money(c.card_revenue)} />}
                  {!skryta && Array.isArray((c as any).event_breakdown) && (c as any).event_breakdown.length > 0 && (
                    // „Podřadná uzávěrka" akce: kolik z denní tržby spadlo do
                    // okna akce (z účtenek pokladny). Jen rozpis, nic se nemění.
                    <div className="rounded-xl bg-[#0A84FF]/[0.06] border border-[#0A84FF]/20 px-3 py-2 my-1.5 space-y-1">
                      {(c as any).event_breakdown.map((eb: any, i: number) => (
                        <p key={i} className="text-sm text-[#16181A]">
                          <Icon name="calendarCheck" size={14} className="inline -mt-0.5 mr-1.5 text-[#0A5CC0]" />
                          {t('Z toho akce „{nazev}"{cas}:', { nazev: eb.title, cas: eb.from ? ` (${eb.from}–${eb.till ?? t('konec')})` : '' })} <span className="font-bold tabular-nums">{money(eb.revenue)}</span>
                          <span className="text-black/45"> · {t('{n} úč.', { n: eb.bills })}</span>
                        </p>
                      ))}
                    </div>
                  )}
                  {!skryta && <Row label={t('Spropitné hotově')} value={money(cashTips)} />}
                  {!skryta && <Row label={qr ? t('Spropitné QR Platbou') : t('Spropitné kartou')} value={money(Number(c.tips_card) || 0)} />}
                  <Row label={t('Výdaje z kasy')} value={money(c.expenses)} />
                  <Row label={t('Odloženo ven')} value={money(c.cash_removed)} />
                  {payDailyCash && <Row label={cizimVyplata ? t('Výplaty z kasy') : t('Výplata zaměstnance')} value={money(c.self_payout)} />}
                  {payDailyCash && cizimVyplata && vyplaty.map(v => (
                    // Komu z kasy odešlo — Výplatní listina to stejnému člověku odečte z Doplatit.
                    <Row key={v.userId} label={`↳ ${v.userId === c.created_by ? (c.author_name ?? t('vyplnil/a')) : (v.jmeno ?? t('Neznámý'))}`} value={money(v.castka)} />
                  ))}
                  {/* Snímek z okamžiku uzávěrky — sazba i čas tak, jak byly tehdy.
                      Docházka a Finance počítají živě; tady zůstává, co člověk
                      viděl, když uzávěrku odesílal. */}
                  {(c as any).wage_earned != null && (Number((c as any).worked_ms) || 0) > 0 && (
                    <Row label={t('Mzda za směnu ({cas} × {sazba} {mena}/h)', { cas: hodinyMinuty(Number((c as any).worked_ms)), sazba: Number((c as any).wage_rate) || 0, mena: symbol })}
                      value={money(Number((c as any).wage_earned) || 0)} />
                  )}
                  {!skryta && <Row label={t('Kasa na konci')} value={money(c.closing_cash)} />}
                  {(Number(c.final_removal) || 0) > 0 && <Row label={t('Odvod na konci')} value={money(Number(c.final_removal))} />}
                  <Row label={t('Zákazníků')} value={String(c.customers)} />
                </div>
                {skryta && (
                  // Prázdné místo by vypadalo jako „nic nevyplnil" — vedení má vědět, že je to záměr.
                  <p className="note note-wait mt-3 cz-sentence" role="note">
                    
                    {t('Tržbu, spropitné a stav kasy tahle role u cizí uzávěrky nevidí (chybí oprávnění Tržby). Rozdíl kasy se proto nepočítá.')}
                  </p>
                )}
                {/* Dva přepínače, které mění výpočet. Když nejsou vidět, vypadá
                    očekávaná kasa jako záhada. */}
                <div className="flex flex-wrap gap-1.5 mt-3">
                  <span className="chip chip-muted">
                    {c.tips_in_drawer ? t('Spropitné zůstalo v kase') : t('Spropitné se z kasy vyndalo')}
                  </span>
                  {payDailyCash && (
                    <span className="chip chip-muted">
                      {c.payout_from_register === false ? t('Výplata nešla z kasy') : t('Výplata šla z kasy')}
                    </span>
                  )}
                  {c.event_title && (
                    <span className="rounded-full bg-[#0A84FF]/15 text-[#0A5CC0] px-2.5 py-1 text-[11px] font-bold"><Icon name="calendarCheck" size={15} className="inline -mt-0.5 mr-1.5 shrink-0" /> {c.event_title}</span>
                  )}
                  {c.shift_date && c.shift_date !== c.date && (
                    <span className="chip chip-muted">
                      {t('Obchodní den {datum}', { datum: c.shift_date })}
                    </span>
                  )}
                </div>
              </Section>

              {!c.covered_by && !skryta && (
                <Section title={t('Jak vyšla kasa')} hint={t('Řádek po řádku, v pořadí, jak se peníze pohnuly.')}>
                  <div className="well border border-black/[0.07] px-4 py-2">
                    {lines.map(l => (
                      <Row key={l.label} label={l.label} value={`${l.sign < 0 ? '− ' : '+ '}${money(l.amount)}`} />
                    ))}
                    <div className="border-t border-black/[0.07] mt-1 pt-1">
                      <Row label={t('Očekávaný stav kasy')} value={money(expectedCash(c))} tone="strong" />
                      <Row label={t('Skutečný stav kasy')} value={money(c.closing_cash)} tone="strong" />
                      {(Number(c.final_removal) || 0) > 0 && (
                        <>
                          <Row label={t('Odvod na konci směny')} value={`− ${money(Number(c.final_removal))}`} />
                          <Row label={t('Zůstalo na další směnu')} value={money(cashLeft(c))} tone="strong" />
                        </>
                      )}
                    </div>
                    <div className={`-mx-1 mt-1 mb-1.5 rounded-xl px-3 py-2 flex items-center justify-between gap-3 ${
                      diff === 0 ? 'bg-[#C8F542]/15 text-[#5B7A08]' : diff > 0 ? 'bg-[#0A84FF]/10 text-[#0A5CC0]' : 'bg-bad/10 text-bad-ink'}`}>
                      <span className="text-sm font-semibold">{diff === 0 ? t('Kasa sedí') : diff > 0 ? t('Přebytek') : t('Manko')}</span>
                      <span className="text-sm font-bold tabular-nums">{diff > 0 ? '+' : ''}{money(diff)}</span>
                    </div>
                    {/* Manko trestem není (§ 346b ZP). Kolo 96: s finance.mzdy otevře TrestTlacitko okno „Dát trest" rovnou
                        v Náhradě škody se schodkem a výší manka (dohoda o odpovědnosti, souhlas se srážkou; autor
                        předvyplněný, „Všichni na uzávěrce" ve výběru lidí); bez něj věta, jak manko řešit. */}
                    {diff < 0 && c.created_by ? (
                      <div className="mb-1.5 flex justify-end" data-trest-za-manko>
                        <TrestTlacitko onUlozeno={onChanged}
                          vyrizeno={{ day: String(c.shift_date ?? c.date).slice(0, 10), closingId: id }}
                          predvolby={{
                            userId: Number(c.created_by), jmeno: c.author_name ?? undefined, day: String(c.shift_date ?? c.date).slice(0, 10), closingId: id,
                            text: textNavrhu({ druh: 'manko', castka: -diff, minuty: null, poznamka: null }, money, t), druhNavrhu: 'manko',
                            penize: { rezim: 'nahrada', druhSkody: 'schodek', skoda: -diff },
                          }} />
                      </div>
                    ) : null}
                  </div>
                </Section>
              )}

              {/* Kontrola proti pokladně. Nejdůležitější číslo na téhle
                  obrazovce — a jediné, které uzávěrka sama nemůže potvrdit. */}
              <Section title={t('Kontrola proti pokladně')}>
                {d.pos ? (
                  <div className="well border border-black/[0.07] px-4 py-2">
                    <Row label={t('Pokladna — hotovost ({n} úč.)', { n: d.pos.bills })} value={money(d.pos.cash)} />
                    <Row label={t('Uzávěrka — hotovost')} value={money(d.pos.dayCash)} />
                    <Row label={t('Rozdíl hotovost')} value={`${d.pos.diffCash > 0 ? '+' : ''}${money(d.pos.diffCash)}`}
                      tone={d.pos.diffCash === 0 ? undefined : d.pos.diffCash > 0 ? 'plus' : 'minus'} />
                    <div className="border-t border-black/[0.07] my-1" />
                    <Row label={qr ? t('Pokladna — QR Platba') : t('Pokladna — karta')} value={money(d.pos.card)} />
                    <Row label={qr ? t('Uzávěrka — QR Platba') : t('Uzávěrka — karta')} value={money(d.pos.dayCard)} />
                    <Row label={qr ? t('Rozdíl QR Platba') : t('Rozdíl karta')} value={`${d.pos.diffCard > 0 ? '+' : ''}${money(d.pos.diffCard)}`}
                      tone={d.pos.diffCard === 0 ? undefined : d.pos.diffCard > 0 ? 'plus' : 'minus'} />
                    {(d.pos.other > 0 || d.pos.tips > 0) && (
                      <div className="border-t border-black/[0.07] my-1 pt-1">
                        {d.pos.other > 0 && <Row label={t('Pokladna — jiná platba')} value={money(d.pos.other)} />}
                        {d.pos.tips > 0 && (
                          <Row label={t('Pokladna — spropitné')}
                            value={`${money(d.pos.tips)} (${qr ? t('{hotove} hotově, {qr} QR Platbou', { hotove: money(d.pos.tipsCash), qr: money(d.pos.tipsCard) }) : t('{hotove} hotově, {kartou} kartou', { hotove: money(d.pos.tipsCash), kartou: money(d.pos.tipsCard) })}${d.pos.tipsOther ? `, ${t('{castka} neurčeno', { castka: money(d.pos.tipsOther) })}` : ''})`} />
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-black/45">{skryta ? t('Porovnání s pokladnou vidí jen role s oprávněním Tržby.') : t('Bez dat z pokladny.')}</p>
                )}
                {(d.notes?.length ?? 0) > 0 && (
                  <ul className="mt-3 space-y-1.5">
                    {(d.notes ?? []).map((n, i) => (
                      <li key={i} className="flex gap-2 text-[13px] text-black/55 leading-snug">
                        <Icon name="warning" size={13} className="shrink-0 mt-0.5 text-wait-ink" />
                        <span>{n}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              {(c.movements?.length ?? 0) > 0 && (
                <Section title={t('Pohyby v kase')} hint={t('Co přesně z kasy odešlo nebo do ní přišlo.')}>
                  <div className="divide-y divide-black/[0.06]">
                    {c.movements!.map((m, i) => {
                      const spec = MOVEMENT_KINDS.find(k => k.kind === m.kind);
                      return (
                        <div key={i} className="flex items-center gap-2.5 py-2 text-sm">
                          <span className="t-label shrink-0 w-24">{movementLabel(m.kind)}</span>
                          <span className="min-w-0 flex-1 text-black/60">
                            {m.kind === 'payout' && (m.userName || m.userId != null) && (
                              <span className="font-medium text-[#16181A]">{m.userName ?? (m.userId === c.created_by ? c.author_name : t('Neznámý'))}</span>
                            )}
                            {m.kind === 'payout' && (m.userName || m.userId != null) && m.note ? ' · ' : ''}
                            {m.note || (m.kind === 'payout' && (m.userName || m.userId != null) ? '' : '—')}
                            {m.src === 'terminal' && <span className="text-black/45"> · {t('Z Terminálu')}</span>}
                          </span>
                          <span className="shrink-0 font-semibold text-[#16181A] tabular-nums">{spec?.sign === 1 ? '+' : '−'}{money(m.amount)}</span>
                        </div>
                      );
                    })}
                  </div>
                </Section>
              )}

              {fotky.length > 0 && (
                <Section title={t('Doklady')} hint={t('Fotky z telefonu při uzávěrce — podle nich se dohledá rozdíl proti terminálu.')}>
                  <ul className="flex flex-wrap gap-3" data-doklady-uzaverky>
                    {fotky.map((f, i) => (
                      <li key={f.url} className="w-28">
                        <a href={f.url} target="_blank" rel="noreferrer" className="block rounded-xl overflow-hidden ring-1 ring-black/10 tap-target"
                          aria-label={t('Otevřít doklad {n}: {druh}', { n: i + 1, druh: druhFotky(f.druh) })}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={f.url} alt="" className="h-28 w-28 object-cover" loading="lazy" />
                        </a>
                        <p className="t-meta mt-1 truncate">{druhFotky(f.druh)}{f.note ? ` · ${f.note}` : ''}</p>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              {hasDenominations(c.denominations) && (
                <Section title={t('Kasa napočítaná po bankovkách')}>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(c.denominations!).sort((a, b) => Number(b[0]) - Number(a[0])).map(([den, count]) => (
                      <span key={den} className="tap-target-sm rounded-full bg-white border border-black/[0.08] px-2.5 py-1 text-xs tabular-nums text-[#16181A]">
                        <strong>{count}×</strong> {Number(den).toLocaleString(loc)}
                      </span>
                    ))}
                  </div>
                </Section>
              )}

              {(c.diff_reason || c.diff_note) && (
                <Section title={t('Proč kasa nesedí')}>
                  <div className="rounded-2xl bg-wait/[0.08] border border-wait/25 p-3.5">
                    {c.diff_reason && <p className="text-sm font-semibold text-[#16181A]">{diffReasonLabel(c.diff_reason)}</p>}
                    {c.diff_note && <p className="text-sm text-black/55 mt-0.5">{c.diff_note}</p>}
                  </div>
                </Section>
              )}

              {/* Předávka se dosud zobrazovala jen další směně na dashboardu —
                  v uzávěrce, kde vznikla, ji nikdo nenašel. */}
              {c.handover && (
                <Section title={t('Předávka další směně')}>
                  <div className="space-y-2.5">
                    {c.handover.todo && (
                      <div><p className="t-label">{t('Zbývá udělat')}</p>
                        <p className="text-sm text-[#16181A] whitespace-pre-wrap">{c.handover.todo}</p></div>
                    )}
                    {c.handover.runningOut && (
                      <div><p className="t-label">{t('Dochází')}</p>
                        <p className="text-sm text-[#16181A] whitespace-pre-wrap">{c.handover.runningOut}</p></div>
                    )}
                    {c.handover.message && (
                      <div><p className="t-label">{t('Vzkaz')}</p>
                        <p className="text-sm text-[#16181A] whitespace-pre-wrap">{c.handover.message}</p></div>
                    )}
                  </div>
                </Section>
              )}

              {c.notes && (
                <Section title={t('Poznámka k uzávěrce')}>
                  <p className="text-sm text-black/65 whitespace-pre-wrap">{c.notes}</p>
                </Section>
              )}

              {/* Kdo tam byl podle plánu, kdo podle píchaček. Rozdíl mezi tím
                  dvojím je přesně to, co vedení potřebuje vidět. */}
              <Section title={t('Kdo byl na směně')}>
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {d.crew.map(p => (
                    <PersonLink key={p.id} id={p.id}
                      className="tap-target-sm inline-flex items-center gap-1.5 rounded-full bg-[#C8F542]/15 text-[#5B7A08] px-2.5 py-1 text-xs font-medium">
                      <Avatar emoji={p.avatar} size="xs" ring={false} />{p.name}
                      {p.id === c.created_by && <span className="opacity-70">· {t('vyplnil/a')}</span>}
                    </PersonLink>
                  ))}
                  {d.covered.map(cv => (
                    <PersonLink key={cv.id} id={cv.employeeId}
                      className="tap-target-sm inline-flex items-center gap-1.5 rounded-full bg-[#C8F542]/15 text-[#5B7A08] px-2.5 py-1 text-xs font-medium">
                      <Avatar emoji={cv.avatar} size="xs" ring={false} />{cv.name ?? t('Neznámý')}
                      {payDailyCash && cv.selfPayout > 0 && <span className="opacity-70">· {t('výplata {castka}', { castka: money(cv.selfPayout) })}</span>}
                    </PersonLink>
                  ))}
                </div>
                {d.attendance.length > 0 ? (
                  <div className="divide-y divide-black/[0.06]">
                    {d.attendance.map(a => (
                      <div key={a.id} className="flex items-center gap-2.5 py-2 text-sm">
                        <Avatar emoji={a.employee?.avatar} size="xs" ring={false} />
                        <span className="min-w-0 flex-1 truncate text-[#16181A]">{a.employee?.name ?? t('Neznámý')}</span>
                        <span className="shrink-0 text-black/45 tabular-nums text-[13px] whitespace-nowrap">
                          {hhmm(a.clockIn)}–{a.clockOut ? hhmm(a.clockOut) : t('běží')}
                        </span>
                        <span className="shrink-0 font-semibold text-[#16181A] tabular-nums text-[13px] w-24 text-right whitespace-nowrap">{hours(a.minutes)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-black/45">{t('Za tenhle den není žádná docházka.')}</p>
                )}
                {/* Automaticky doplněný odchod je odhad — ať je to vidět tady,
                    ne až ve mzdách. */}
                {d.attendance.filter(a => a.note).map(a => (
                  <p key={a.id} className="mt-2 flex gap-2 text-[13px] text-wait-ink leading-snug">
                    <Icon name="warning" size={13} className="shrink-0 mt-0.5" />
                    <span>{a.employee?.name}: {a.note}</span>
                  </p>
                ))}
                {d.planned.length > 0 && (
                  <div className="mt-3">
                    <p className="t-label mb-1.5">{t('Podle rozvrhu')}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {d.planned.map((p, i) => (
                        <span key={i} className="chip chip-muted">
                          {p.employee?.name ?? '—'} {p.startTime}–{p.endTime}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </Section>

              {(d.procedures.length > 0 || chybelo.length > 0 || d.tasks.length > 0) && (
                <Section title={t('Co se ten den udělalo')}>
                  {d.procedures.length > 0 && (
                    <div className="divide-y divide-black/[0.06] mb-2">
                      {d.procedures.map(p => (
                        <div key={p.id} className="flex items-center gap-2.5 py-2 text-sm">
                          <Icon name={p.status === 'completed' ? 'check' : 'clock'} size={14}
                            className={`shrink-0 ${p.status === 'completed' ? 'text-[#5B7A08]' : 'text-black/30'}`} />
                          <span className="min-w-0 flex-1 truncate text-[#16181A]">
                            {p.name}
                            {p.required && <Chip tone="muted" size="sm" className="ml-1.5">{t('povinný')}</Chip>}
                          </span>
                          <span className="shrink-0 text-black/45 text-[13px] tabular-nums whitespace-nowrap">
                            {p.done}/{p.total} · {p.employee?.name ?? '—'} · {hhmm(p.completedAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {chybelo.length > 0 && (
                    // Vedení u schvalování vidí, co bylo před uzávěrkou povinné a nestalo se —
                    // uzávěrka mohla projít obejitím nebo proto, že člověk neměl směnu.
                    <div className="note note-wait text-[13px] leading-snug" role="note">
                      <p className="flex items-center gap-2 font-medium">
                        <Icon name="lock" size={13} className="shrink-0" />
                        
                        {t('Povinné před uzávěrkou, co ten den chybělo')}
                      </p>
                      <ul className="mt-1.5 space-y-1 pl-[21px]">
                        {chybelo.map(x => (
                          <li key={`${x.typ}-${x.id}`} className="flex items-center gap-1.5 min-w-0">
                            <Icon name={x.typ === 'ukol' ? 'check' : (x.ikona || 'clipboard')} size={13} className="shrink-0 opacity-70" />
                            <span className="truncate">{x.nazev}</span>
                            <span className="shrink-0 opacity-70">· {x.typ === 'ukol' ? `${t('úkol')}${x.kdo ? `, ${x.kdo}` : ''}` : t('postup')}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {d.tasks.length > 0 && (
                    <div className="divide-y divide-black/[0.06] mt-2">
                      {d.tasks.map(t => (
                        <div key={t.id} className="flex items-center gap-2.5 py-2 text-sm">
                          <Icon name="check" size={14} className="shrink-0 text-[#5B7A08]" />
                          <span className="min-w-0 flex-1 truncate text-[#16181A]">{t.title}</span>
                          <span className="shrink-0 text-black/45 text-[13px] whitespace-nowrap">{t.employee?.name ?? '—'} · {hhmm(t.completedAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </Section>
              )}

              {smiHodnotitSmenu && (
                <Section title={t('Hodnocení směny')} hint={t('Pochval nebo zkritizuj celou směnu — uvidí to všichni, kdo na ní byli.')}>
                  <div data-hodnoceni-smeny-uzaverky="">
                    <TlacitkoHodnotitSmenu den={String(c.shift_date ?? c.date).slice(0, 10)} clovek={c.created_by != null ? Number(c.created_by) : null} onUlozeno={onChanged} />
                  </div>
                </Section>
              )}

              {/* Kolo 9 (N1): co lidé z osádky ten den zapsali navíc — s Uznat / Odmítnout; bez oprávnění se nekreslí. */}
              <NavicUzaverky uzaverka={{ id, day: String(c.shift_date ?? c.date).slice(0, 10), lide: d.crew.map(p => p.id) }} onZmena={onChanged} />

              {/* Kolo 10: tresty z téhle směny (svázané s uzávěrkou nebo ze dne u lidí z osádky). */}
              <TrestyUzaverky uzaverka={{ id, day: String(c.shift_date ?? c.date).slice(0, 10), lide: d.crew.map(p => p.id) }} onZmena={onChanged} />

              {d.receipts.length > 0 && (
                <Section title={t('Účtenky z toho dne')}>
                  <div className="space-y-2">
                    {d.receipts.map(r => (
                      <div key={r.id} className="flex items-center gap-3">
                        {r.photoUrl
                          ? <a href={r.photoUrl} target="_blank" rel="noreferrer" className="shrink-0">
                              <img src={r.photoUrl} alt="" className="h-12 w-12 rounded-xl object-cover ring-1 ring-black/10" />
                            </a>
                          : <span className="shrink-0 h-12 w-12 rounded-xl bg-black/[0.05] flex items-center justify-center text-black/25"><Icon name="receipt" size={18} /></span>}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-[#16181A] truncate">{r.supplier || t('Bez dodavatele')}</p>
                          <p className="text-xs text-black/45 truncate">{r.employee?.name ?? '—'} · {hhmm(r.createdAt)}{r.note ? ` · ${r.note}` : ''}</p>
                        </div>
                        <span className="shrink-0 font-semibold text-[#16181A] tabular-nums text-sm">{money(r.amount)}</span>
                      </div>
                    ))}
                  </div>
                </Section>
              )}

              {d.products.length > 0 && (
                <Section title={t('Co se ten den prodalo')} hint={t('Z prodejů stažených z pokladny — podle nich se odepisuje sklad.')}>
                  <div className="flex flex-wrap gap-1.5">
                    {d.products.map((p, i) => (
                      <span key={i} className="tap-target-sm rounded-full bg-black/[0.04] border border-black/[0.06] px-2.5 py-1 text-xs text-[#16181A]">
                        <strong className="tabular-nums">{Math.round(p.qty * 10) / 10}×</strong> {p.name ?? t('bez názvu')}
                      </span>
                    ))}
                  </div>
                </Section>
              )}

              <Section title={t('Záznam')}>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5">
                  <Row label={t('Vyplněno')} value={dayTime(c.created_at)} />
                  <Row label={t('Vyplnil/a')} value={c.author_name ?? '—'} />
                  <Row label={t('Stav')} value={c.approved === false ? t('Čeká na schválení') : t('Schváleno')} />
                  {c.approvedByName && <Row label={t('Schválil/a')} value={c.approvedByName} />}
                </div>
              </Section>

              {/* Vlákno k uzávěrce (kolo 8, R8-5): vedení se zeptá „proč manko 200?", autor dostane oznámení a odpoví
                  z telefonu. „Poznámka vedení" (review_note) zůstává první, připnutá zpráva vlákna. */}
              <section className="pt-5" data-poznamky-uzaverky>
                <Poznamky typ="closing" id={id}
                  uvod={c.review_note ? { text: c.review_note, autor: c.approvedByName ?? t('Vedení'), kdy: null, popisek: t('Poznámka vedení') } : null} />
              </section>
            </>
          )}
        </div>

        {err && d && (
          <p className="note note-danger mx-5 sm:mx-6 mb-3 cz-sentence" role="alert">{err}</p>
        )}
        {printFailed && (
          <p className="note note-wait mx-5 sm:mx-6 mb-3 cz-sentence">
            
            {t('Tiskové okno prohlížeč zablokoval. Povol vyskakovací okna pro tuhle stránku a zkus to znovu.')}
          </p>
        )}
        {c && (
          <div className="dock-strong shrink-0 px-5 sm:px-6 py-3 border-t border-black/[0.07] flex flex-wrap items-center gap-2">
            {potvrdSmazani ? (
              <>
                <p className="text-sm text-[#16181A] min-w-0 flex-1">{t('Smazat uzávěrku? Tohle nejde vrátit.')}</p>
                <Button variant="secondary" size="sm" onClick={() => setPotvrdSmazani(false)}>{t('Zrušit')}</Button>
                <Button variant="danger-solid" size="sm" icon="trash" loading={busy} onClick={remove}>{t('Smazat')}</Button>
              </>
            ) : (
              <>
                {c.approved === false && smiSchvalit && (
                  <Button variant="primary" icon="check" loading={busy} onClick={approve}>{t('Schválit uzávěrku')}</Button>
                )}
                <Button variant="secondary" icon="print" onClick={print}>{t('Vytisknout')}</Button>
                {smiSmazat && <Button variant="danger" onClick={() => setPotvrdSmazani(true)} disabled={busy}>{t('Smazat')}</Button>}
                <Button variant="secondary" onClick={onClose} className="ml-auto">{t('Zavřít')}</Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

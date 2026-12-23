'use client';

// Platba (celá obrazovka): velká částka, kterou host platí — přepsáním vznikne dýško (F3) —, způsoby platby jako dlaždice
// (jen ty, které má podnik zapnuté, F7), u hotovosti bankovky „Přijato od hosta" a vrácení, u QR Platby velký QR na
// přesnou částku (při změně částky se vygeneruje znovu). Víc způsobů za sebou: „Další způsob platby" uloží část a zbytek
// se doplatí jinak. Vpravo rekapitulace účtu a klávesnice, dole inkoustová lišta s „Dokončit platbu".
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice, useSymbol } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { tg } from '@/lib/i18n/stav';
import { klavesnice, castkaZTextu, nazevUctu, aktivniPolozky, type TUcet } from '@/lib/terminalKlient';
import { spocitejPlatby, normalizujZaokrouhleni, zaokrouhliHalere, naHalere, naKoruny, radekCelkem, soucetVybranych, NAZVY_METOD, type MetodaPlatby } from '@/lib/terminalUcet';
import type { terminalStore, TerminalSnap } from '@/lib/terminalStore';
import { QrKod } from './QrKod';
import { celeJmeno } from './PlanObrazovka';
import { IKONA_METODY, BANKOVKY_CZK } from './terminalUi';
import { InkoustovaLista, ListaTlacitko } from './spolecne';

type Cast = { method: MetodaPlatby; amount: number };

export default function PlatbaObrazovka({ snap, by, store, uid, onZpet, onZaplaceno }: {
  snap: TerminalSnap; by: number | null; store: typeof terminalStore; uid: string;
  onZpet: () => void; onZaplaceno: (uid: string) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const symbol = useSymbol();
  // Aktivní účet pro platbu: zpočátku ten, na který obrazovka přišla (`uid`); po úspěšném rozdělení vybraných
  // položek (F-rozdělení) se přepne na nově vyčleněný dílčí účet — celý zbytek obrazovky (součet, klávesnice,
  // způsoby platby) tím pádem počítá s ním, beze změny vlastní logiky.
  const [aktivniUid, setAktivniUid] = useState(uid);
  const bill: TUcet | undefined = snap.ucty[aktivniUid];
  const total = bill?.summary.total ?? 0;
  const rezim = normalizujZaokrouhleni(snap.stav?.settings.cashRounding);
  const metody = useMemo(() => {
    const z = snap.stav?.settings.payMethods;
    const seznam = z && z.length ? z : [{ key: 'cash', label: '' }, ...(snap.stav?.settings.qrReady ? [{ key: 'qr', label: '' }] : [])];
    return seznam.filter(m => m.key in NAZVY_METOD) as { key: MetodaPlatby; label: string }[];
  }, [snap.stav?.settings]);
  const nazevMetody = (k: string) => {
    const m = metody.find(x => x.key === k);
    if (m?.label && m.label !== NAZVY_METOD[k as MetodaPlatby]) return m.label;
    return k === 'cash' ? t('Hotově') : k === 'qr' ? t('QR Platba') : k === 'voucher' ? t('Stravenka') : k === 'transfer' ? t('Převodem') : t('Jiné');
  };

  const [casti, setCasti] = useState<Cast[]>([]);
  const [metoda, setMetoda] = useState<MetodaPlatby>('cash');
  const [castkaText, setCastkaText] = useState<string | null>(null);
  const [prijatoText, setPrijatoText] = useState<string | null>(null);
  const [cil, setCil] = useState<'castka' | 'prijato'>('castka');
  const [klavesniceNahore, setKlavesniceNahore] = useState(false);
  const [cekam, setCekam] = useState(false);
  const [chyba, setChyba] = useState('');
  // Rozdělení účtu na platbě: výběr položek, které se odloží do nového dílčího účtu a zaplatí samy o sobě
  // (zbytek zůstává na `uid` otevřený). `vybrane` nese jen uid řádků aktivního účtu; po rozdělení se vyprázdní.
  const [vybrane, setVybrane] = useState<Set<string>>(() => new Set());
  const [cekamRozdeleni, setCekamRozdeleni] = useState(false);
  const [qr, setQr] = useState<{ spayd: string; vs: string; offline: boolean; amount: number } | { chyba: string; kod?: string } | null>(null);

  const zaplacenoH = casti.reduce((s, c) => s + naHalere(c.amount), 0);
  const zbyvaH = Math.max(0, naHalere(total) - zaplacenoH);
  const vychoziH = metoda === 'cash' ? zaokrouhliHalere(zbyvaH, rezim) : zbyvaH;
  const vychozi = naKoruny(vychoziH);
  const castka = castkaText == null ? vychozi : (castkaZTextu(castkaText) ?? 0);
  const prijato = metoda === 'cash' ? (prijatoText == null ? null : (castkaZTextu(prijatoText) ?? 0)) : null;
  const vse: Cast[] = [...casti, ...(castka > 0 ? [{ method: metoda, amount: castka }] : [])];
  const vysledek = useMemo(() => spocitejPlatby({ total, payments: vse, rezim }), [total, JSON.stringify(vse), rezim]); // eslint-disable-line react-hooks/exhaustive-deps
  const dysko = vysledek.ok ? vysledek.spropitne : Math.max(0, naKoruny(naHalere(castka) - vychoziH));
  const vratit = prijato != null ? naKoruny(naHalere(prijato) - naHalere(castka)) : 0;
  const hotovostOk = metoda !== 'cash' || prijato == null || vratit >= 0;
  const smiDokoncit = vysledek.ok && hotovostOk && !cekam && !!bill;
  const castecne = castka > 0 && naHalere(castka) < zbyvaH && metody.length > 1;

  // Bez účtu (zaplacený jinde): zpět.
  useEffect(() => { if (!bill && !cekam) onZpet(); }, [bill, cekam, onZpet]);

  // QR na přesnou částku: obnoví se při každé změně částky (dýško přepsáním).
  useEffect(() => {
    if (metoda !== 'qr' || !bill || !(castka > 0)) { setQr(null); return; }
    let zrusit = false;
    const c = setTimeout(async () => { const r = await store.qr(bill, castka); if (!zrusit) setQr(r); }, 250);
    return () => { zrusit = true; clearTimeout(c); };
  }, [metoda, castka, bill?.uid, bill?.summary.total, snap.offline]); // eslint-disable-line react-hooks/exhaustive-deps

  // Telefon: host skenuje rovnou z obrazovky, QR proto musí být vidět celý (na malém displeji leží pod částkou).
  const qrKarta = useRef<HTMLElement>(null);
  const maQr = !!qr && 'spayd' in qr;
  useEffect(() => {
    if (maQr && window.matchMedia('(max-width: 639px)').matches) qrKarta.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [maQr]);

  if (!bill) return null;

  const zmenMetodu = (m: MetodaPlatby) => { setMetoda(m); setKlavesniceNahore(false); setPrijatoText(null); setCil('castka'); setChyba(''); };
  const nastavCastku = (n: number) => { setCastkaText(String(naKoruny(naHalere(n))).replace('.', ',')); setCil('castka'); };
  const klic = (k: string) => {
    if (cil === 'prijato') { setPrijatoText(c => klavesnice(c ?? '', k)); return; }
    setCastkaText(c => klavesnice(c ?? '', k));
  };
  const navrhDyska = Math.max(10, Math.round((total * 0.05) / 10) * 10);
  const nahoru = (() => { const krok = vychozi >= 500 ? 100 : vychozi >= 100 ? 50 : 10; const n = Math.ceil((vychozi + 0.001) / krok) * krok; return n; })();

  const dalsiZpusob = () => {
    if (!(castka > 0) || naHalere(castka) >= zbyvaH) return;
    setCasti(c => [...c, { method: metoda, amount: castka }]);
    setCastkaText(null); setPrijatoText(null); setCil('castka');
    const dalsi = metody.find(m => m.key !== metoda)?.key ?? 'cash';
    setMetoda(dalsi);
  };

  const dokoncit = async () => {
    if (!smiDokoncit || !vysledek.ok) return;
    setCekam(true); setChyba('');
    const tendered = metoda === 'cash' && prijato != null ? naKoruny(naHalere(prijato) + casti.filter(c => c.method === 'cash').reduce((s, c) => s + naHalere(c.amount), 0)) : null;
    const r = await store.zaplat(by, bill.uid, { payments: vse.map(c => ({ method: c.method, amount: c.amount })), tendered }, vysledek);
    setCekam(false);
    if (r.druh === 'chyba') { setChyba(r.text); return; }
    onZaplaceno(r.zaplaceno.uid);
  };

  const ibanChybi = !!qr && 'kod' in qr && qr.kod === 'iban_missing';
  const bankovky = (snap.stav?.settings.currency ?? 'CZK') === 'CZK' ? BANKOVKY_CZK.filter(b => b >= castka || b === 5000).slice(0, 5) : [];
  const radky = aktivniPolozky(bill);
  const klavesy = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '<'];

  // Rozdělení na platbě: zaškrtnuté řádky → kolik se za ně platí a jestli jde o celý účet (pak netřeba nic dělit).
  const prepniVyber = (radekUid: string) => setVybrane(v => { const n = new Set(v); if (n.has(radekUid)) n.delete(radekUid); else n.add(radekUid); return n; });
  const vybranyPocet = radky.filter(r => vybrane.has(r.uid)).length;
  const vybranySoucet = soucetVybranych(radky, vybrane);
  const vseVybrano = vybranyPocet > 0 && vybranyPocet === radky.length;
  const vyberCasti = vybranyPocet > 0 && !vseVybrano;
  const smiZaplatitVybrane = vybranyPocet > 0 && !cekamRozdeleni && !cekam;

  const zaplatitVybrane = async () => {
    if (!smiZaplatitVybrane) return;
    // Vybrané jsou úplně všechny položky: rozdělení by jen vyčlenilo celý účet do druhého se stejným obsahem — zbytečná
    // cesta na server navíc, rovnou se pokračuje stejně jako u Zaplatit vše.
    if (vseVybrano) { setVybrane(new Set()); await dokoncit(); return; }
    setCekamRozdeleni(true); setChyba('');
    const r = await store.split(by, bill.uid, [...vybrane]);
    setCekamRozdeleni(false);
    if (!r.ok) { setChyba(r.text); return; }
    // Platba teď pokračuje stejným tokem (hotovost/QR, víc způsobů) proti nově vyčleněnému dílčímu účtu; vstup
    // částky se vynuluje, ať se nepřenese zbytek po doplatku počítaný na starý (větší) součet.
    setAktivniUid(r.uid);
    setVybrane(new Set());
    setCasti([]); setCastkaText(null); setPrijatoText(null); setCil('castka');
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      <header className="flex items-center gap-3 sm:flex-wrap">
        <Button variant="secondary" icon="chevronLeft" onClick={onZpet} className="max-sm:!w-11 max-sm:!px-0 max-sm:shrink-0"><span className="max-sm:sr-only">{t('Zpět na účet')}</span></Button>
        <h2 className="text-[26px] max-sm:text-xl max-sm:flex-1 max-sm:min-w-0 font-bold tracking-tight truncate">{t('Platba · {ucet}', { ucet: celeJmeno(nazevUctu(bill, t('Rychlý účet')), t) })}</h2>
        {bill.guests != null && <span className="max-sm:hidden chip chip-muted !h-11 !px-3.5 !text-[15px] gap-1.5"><Icon name="users" size={16} />{t('{n, plural, one {# host} few {# hosté} other {# hostů}}', { n: bill.guests })}</span>}
      </header>

      {/* Na šířku: vlevo ovládání, vpravo účet s klávesnicí. Na výšku (pod 1000 px) ovládání přes celou šířku a pod ním účet
          vedle klávesnice, obojí natažené do zbytku výšky, aby dole nezůstala prázdná plocha. */}
      <div className="flex-1 min-h-0 grid gap-3 grid-cols-[minmax(0,1fr)_380px] max-[999px]:grid-cols-2 max-[999px]:grid-rows-[auto_minmax(0,1fr)] max-sm:flex max-sm:flex-col max-sm:overflow-y-auto max-sm:overscroll-contain max-sm:-mx-3 max-sm:px-3 max-sm:pb-1 max-sm:[&>*]:shrink-0">
        <div className="min-h-0 overflow-y-auto flex flex-col gap-3 pr-0.5 max-[999px]:col-span-2 max-[999px]:overflow-visible">
          <section className="card p-5 max-sm:p-4 space-y-3 max-sm:space-y-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <p className="t-label">{casti.length ? t('Zbývá doplatit') : t('K úhradě')}</p>
              <p className="font-semibold tabular-nums">{price(naKoruny(zbyvaH))}</p>
            </div>
            <button type="button" onClick={() => { setCil('castka'); setKlavesniceNahore(true); }} aria-label={t('Částka, kterou host platí')}
              className={`w-full rounded-[var(--r-md)] px-5 h-[88px] max-sm:h-[68px] max-sm:px-4 flex items-center justify-between gap-3 transition ${cil === 'castka' ? `bg-[var(--surface)] border-2 border-[#16181A] ${klavesniceNahore ? '' : 'max-sm:border-black/15'}` : 'bg-black/[0.04] border-2 border-transparent'}`}>
              <span className="text-[56px] max-sm:text-[44px] font-bold tabular-nums tracking-tight leading-none" aria-live="polite">{castkaText == null ? String(vychozi).replace('.', ',') : (castkaText || '0')}</span>
              <span className="text-2xl text-black/50 inline-flex items-center gap-3">{symbol}<Icon name="pencil" size={18} className="sm:hidden" /></span>
            </button>
            <div className="flex items-center gap-2 flex-wrap">
              <button type="button" onClick={() => nastavCastku(vychozi + navrhDyska)} className="h-11 rounded-full px-4 max-sm:px-3 whitespace-nowrap inline-flex items-center gap-1.5 font-semibold bg-[var(--ok-bg)] text-[var(--ok-ink)] transition active:scale-[0.97]">
                <Icon name="plus" size={16} />{t('Dýško {castka}', { castka: price(navrhDyska) })}
              </button>
              <button type="button" onClick={() => nastavCastku(castka + 10)} className="h-11 rounded-full px-4 max-sm:px-3 font-semibold bg-black/[0.05] hover:bg-black/[0.08] tabular-nums">+10</button>
              <button type="button" onClick={() => nastavCastku(nahoru)} className="h-11 rounded-full px-4 max-sm:px-3 whitespace-nowrap font-semibold bg-black/[0.05] hover:bg-black/[0.08] tabular-nums">{t('Na {castka}', { castka: price(nahoru) })}</button>
              {castkaText != null && <button type="button" onClick={() => setCastkaText(null)} className="h-11 rounded-full px-4 font-semibold bg-black/[0.05] hover:bg-black/[0.08]">{t('Bez dýška')}</button>}
              <p className={`text-sm text-black/60 text-pretty flex-1 min-w-[160px] max-sm:basis-full ${dysko > 0 ? '' : 'max-sm:hidden'}`}>
                {dysko > 0 ? <b className="text-[var(--ok-ink)] tabular-nums">{t('Dýško {castka}', { castka: price(dysko) })}</b> : t('Přepiš částku, rozdíl je dýško.')}
              </p>
            </div>
          </section>

          <div role="radiogroup" aria-label={t('Způsob platby')} className="grid gap-2 grid-cols-[repeat(var(--sloupce),minmax(0,1fr))] max-sm:grid-cols-[repeat(var(--sloupce-tel),minmax(0,1fr))]"
            style={{ '--sloupce': Math.max(2, metody.length), '--sloupce-tel': metody.length === 3 || metody.length > 4 ? 3 : 2 } as React.CSSProperties}>
            {metody.map(m => (
              <button key={m.key} type="button" role="radio" aria-checked={metoda === m.key} onClick={() => zmenMetodu(m.key)}
                className={`min-h-[88px] max-sm:min-h-[52px] rounded-[var(--r-md)] px-2 max-sm:px-1.5 py-3 max-sm:py-1.5 max-sm:text-[15px] max-[359px]:text-[14px] flex flex-col max-sm:flex-row items-center justify-center gap-1.5 font-semibold text-center transition active:scale-[0.97] ${metoda === m.key ? 'seg-on' : 'bg-[var(--surface)] border border-[var(--surface-line)] hover:bg-black/[0.03]'}`}>
                <span className={`h-9 w-9 max-sm:h-5 max-sm:w-5 max-[359px]:hidden shrink-0 rounded-full grid place-items-center ${metoda === m.key ? 'bg-[#C8F542] on-accent max-sm:bg-transparent max-sm:text-[#C8F542]' : 'bg-black/[0.05] max-sm:bg-transparent'}`}><Icon name={IKONA_METODY[m.key] ?? 'coins'} size={18} /></span>
                <span className="leading-tight max-sm:min-w-0 max-sm:truncate">{nazevMetody(m.key)}</span>
              </button>
            ))}
          </div>

          {metoda === 'cash' && (
            <section aria-label={t('Přijato od hosta')} className="space-y-2">
              <p className="t-label">{t('Přijato od hosta')}</p>
              <div className="grid gap-2 grid-cols-3 min-[1000px]:grid-cols-6">
                <BankovkaTlacitko vybrano={prijatoText == null && cil !== 'prijato'} onClick={() => { setPrijatoText(null); setCil('castka'); }}>{t('Přesně')}</BankovkaTlacitko>
                {bankovky.map(b => (
                  <BankovkaTlacitko key={b} vybrano={prijato === b && cil !== 'prijato'} onClick={() => { setPrijatoText(String(b)); setCil('castka'); }}>{price(b)}</BankovkaTlacitko>
                ))}
                {bankovky.length < 5 && <BankovkaTlacitko vybrano={cil === 'prijato'} onClick={() => { setCil('prijato'); setPrijatoText(''); setKlavesniceNahore(true); }}>{t('Jiná')}</BankovkaTlacitko>}
              </div>
              {prijato == null && (
                <div className="rounded-[var(--r-md)] px-5 py-3 flex items-center justify-between gap-3 bg-black/[0.04]">
                  <span className="font-semibold">{t('Host platí přesně · nic nevracíš')}</span>
                  <span className="text-[34px] font-bold tabular-nums leading-none text-black/40">{price(0)}</span>
                </div>
              )}
              {prijato != null && (
                <div className={`rounded-[var(--r-md)] px-5 py-3 flex items-center justify-between gap-3 ${vratit >= 0 ? 'bg-[var(--ok-bg)] text-[var(--ok-ink)]' : 'bg-[var(--bad-bg)] text-[var(--bad-ink)]'}`} aria-live="polite">
                  <span className="font-semibold">{vratit >= 0 ? t('Přijato {castka} · vrátit hostovi', { castka: price(prijato) }) : t('Přijato {castka} · chybí', { castka: price(prijato) })}</span>
                  <span className="text-[34px] font-bold tabular-nums leading-none">{price(Math.abs(vratit))}</span>
                </div>
              )}
              {cil === 'prijato' && <p className="t-meta">{t('Napiš na klávesnici, kolik host dal.')}</p>}
            </section>
          )}

          {metoda === 'qr' && (
            <section ref={qrKarta} className="card p-5 max-sm:p-4 flex items-center gap-5 max-sm:gap-3 flex-wrap max-sm:flex-col max-sm:text-center" aria-label={t('QR Platba')}>
              <div className="w-[248px] h-[248px] shrink-0 grid place-items-center rounded-[var(--r-md)] bg-white border border-[var(--surface-line)]">
                {qr && 'spayd' in qr ? <QrKod text={qr.spayd} popisek={t('QR Platba')} className="w-full h-full" />
                  : qr && 'chyba' in qr ? <Icon name="warning" size={40} className="text-black/40" />
                  : <span className="t-meta">{t('Připravuji QR…')}</span>}
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-[40px] max-sm:hidden font-bold tabular-nums leading-none">{price(qr && 'spayd' in qr ? qr.amount : castka)}</p>
                {qr && 'spayd' in qr && <p className="t-meta tabular-nums">{t('Variabilní symbol: {vs}', { vs: qr.vs })}</p>}
                {qr && 'spayd' in qr && qr.offline && <Chip tone="wait" icon="warning">{t('QR sestaven na tabletu bez internetu')}</Chip>}
                {qr && 'chyba' in qr && <p role="alert" className="note note-wait">{ibanChybi ? t('Podnik nemá v nastavení účet pro QR Platbu. Vedení ho doplní v Nastavení → Pokladna; hotovost jde dál.') : qr.chyba}</p>}
                <p className="text-black/65 text-pretty">{t('Host naskenuje QR v bankovní aplikaci. Až platba dorazí, klepni na Dokončit platbu.')}</p>
              </div>
            </section>
          )}

          {(metoda === 'voucher' || metoda === 'transfer' || metoda === 'other') && (
            <p className="note note-info">{t('Zkontroluj částku a klepni na Dokončit platbu. Přebytek nad účet je dýško.')}</p>
          )}
          {chyba && <p role="alert" className="note note-danger">{chyba}</p>}
          {!vysledek.ok && castka > 0 && vysledek.error && <p role="status" className="note note-wait">{tg(vysledek.error)}</p>}
          {snap.offline && <p className="note note-wait">{t('Bez internetu: platba se uloží na tabletu a odešle po připojení.')}</p>}
        </div>

        <div className="min-h-0 flex flex-col gap-3 max-[999px]:contents">
          <section className="card p-4 min-h-0 flex-1 flex flex-col max-[999px]:col-start-1 max-sm:flex-none" aria-label={t('Účet')}>
            <div className="flex items-center justify-between gap-2 mb-2">
              <p className="t-label">{celeJmeno(nazevUctu(bill, t('Rychlý účet')), t)}</p>
              {/* Rozdělení na platbě má smysl jen s víc řádky — jediná položka se dá platit jen celá. */}
              {radky.length > 1 && (
                <button type="button" onClick={() => setVybrane(vseVybrano ? new Set() : new Set(radky.map(r => r.uid)))}
                  className="text-sm font-semibold underline underline-offset-2 min-h-11 px-2 shrink-0">
                  {vseVybrano ? t('Zrušit výběr') : t('Vybrat vše')}
                </button>
              )}
            </div>
            <ul className="flex-1 min-h-0 overflow-y-auto space-y-1 text-[15px]">
              {radky.map(r => {
                const vybran = vybrane.has(r.uid);
                return (
                  <li key={r.uid} className="flex items-center gap-2">
                    {radky.length > 1 ? (
                      <button type="button" role="checkbox" aria-checked={vybran} onClick={() => prepniVyber(r.uid)}
                        className="flex-1 min-w-0 min-h-11 -my-1 py-1 text-left flex items-center gap-2.5">
                        <span aria-hidden className={`h-5 w-5 shrink-0 rounded-[6px] border-2 grid place-items-center ${vybran ? 'bg-[#16181A] border-[#16181A] text-white' : 'border-black/25'}`}>
                          {vybran && <Icon name="check" size={13} strokeWidth={2.8} />}
                        </span>
                        <span className="flex-1 min-w-0 truncate">{r.partCount ? `1/${r.partCount} ` : `${Math.round(r.qty * 1000) / 1000}× `}{r.name}</span>
                      </button>
                    ) : (
                      <span className="flex-1 min-w-0 truncate">{r.partCount ? `1/${r.partCount} ` : `${Math.round(r.qty * 1000) / 1000}× `}{r.name}</span>
                    )}
                    <span className="font-semibold tabular-nums">{price(radekCelkem(r))}</span>
                  </li>
                );
              })}
            </ul>
            {vybranyPocet > 0 && (
              <p className="t-meta !text-current flex items-center justify-between gap-2 pt-1" aria-live="polite">
                <span>{t('Vybráno: {n}', { n: vybranyPocet })}</span>
                <span className="font-semibold tabular-nums">{price(vybranySoucet)}</span>
              </p>
            )}
            <dl className="border-t border-[var(--surface-line)] mt-2 pt-2 space-y-1 tabular-nums text-[15px]">
              {bill.summary.sleva > 0 && <div className="flex justify-between"><dt className="text-black/60">{t('Sleva')}</dt><dd>−{price(bill.summary.sleva)}</dd></div>}
              {vysledek.ok && vysledek.zaokrouhleni !== 0 && <div className="flex justify-between"><dt className="text-black/60">{t('Zaokrouhlení')}</dt><dd>{price(vysledek.zaokrouhleni)}</dd></div>}
              {dysko > 0 && <div className="flex justify-between"><dt className="text-black/60">{t('Dýško')}</dt><dd className="font-semibold">{price(dysko)}</dd></div>}
              {casti.map((c, i) => (
                <div key={i} className="flex justify-between items-center gap-2">
                  <dt className="text-black/60 inline-flex items-center gap-1.5"><Icon name={IKONA_METODY[c.method]} size={14} />{nazevMetody(c.method)}</dt>
                  <dd className="inline-flex items-center gap-1 font-semibold">{price(c.amount)}
                    <button type="button" onClick={() => setCasti(x => x.filter((_, j) => j !== i))} className="btn-icon tap-target h-8 w-8 ml-1" aria-label={t('Zrušit část platby {castka}', { castka: price(c.amount) })}><Icon name="close" size={14} /></button>
                  </dd>
                </div>
              ))}
              <div className="flex justify-between items-baseline"><dt className="font-semibold">{t('Účet')}</dt><dd className="font-bold text-lg">{price(total)}</dd></div>
            </dl>
          </section>
          <Klavesy klavesy={klavesy} onKlic={klic} className="max-sm:hidden max-[999px]:col-start-2 max-[999px]:grid-rows-4 max-[999px]:min-h-0" klavesa="h-[60px] max-[999px]:h-auto max-[999px]:min-h-[60px]" />
        </div>
      </div>

      {/* Telefon: číslice vyjedou jen když se píše částka, vždy u palce nad lištou — jako systémová klávesnice. */}
      {klavesniceNahore && (
        <div className="sm:hidden -mx-3 px-3 pt-2 border-t border-[var(--surface-line)] space-y-2">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 flex-1 text-sm text-black/60 truncate">{cil === 'prijato' ? t('Přijato od hosta') : t('Částka, kterou host platí')}</p>
            <p className="shrink-0 text-xl font-bold tabular-nums">{price(cil === 'prijato' ? prijato ?? 0 : castka)}</p>
            <button type="button" onClick={() => setKlavesniceNahore(false)} className="min-h-11 px-3 -mr-3 font-semibold">{t('Hotovo')}</button>
          </div>
          <Klavesy klavesy={klavesy} onKlic={klic} klavesa="h-[52px]" />
        </div>
      )}

      <InkoustovaLista label={t('Dokončení platby')}>
        {/* Telefon: s výběrem položek ukazuje lišta, kolik se zaplatí za ně (tlačítko vpravo platí jen vybrané). */}
        {vyberCasti && (
          <div className="sm:hidden px-2 min-w-0 mr-auto">
            <p className="text-sm text-white/65 leading-tight truncate">{t('Vybráno: {n}', { n: vybranyPocet })}</p>
            <p className="text-2xl max-[359px]:text-lg font-bold tabular-nums tracking-tight leading-tight whitespace-nowrap">{price(vybranySoucet)}</p>
          </div>
        )}
        <div className={`px-2 min-w-0 mr-auto ${vyberCasti ? 'max-sm:hidden' : ''}`}>
          <p className="text-sm text-white/65 leading-tight truncate">
            {nazevMetody(metoda)}{prijato != null && metoda === 'cash' ? ` · ${t('přijato {castka}', { castka: price(prijato) })}` : ''}{casti.length ? ` · ${t('+ {n} další', { n: casti.length })}` : ''}
          </p>
          <p className="text-[28px] max-sm:text-2xl max-[359px]:!text-lg font-bold tabular-nums tracking-tight leading-tight whitespace-nowrap">{price(vysledek.ok ? vysledek.prijato : naKoruny(zaplacenoH + naHalere(castka)))}</p>
        </div>
        {metody.length > 1 && <ListaTlacitko icon="plus" disabled={!castecne} onClick={dalsiZpusob} label={t('Další způsob platby')} className={castecne && vybranyPocet === 0 ? 'max-sm:!px-4' : 'max-sm:hidden'}><span className="max-[1099px]:sr-only">{t('Další způsob platby')}</span></ListaTlacitko>}
        {vyberCasti && (
          <ListaTlacitko icon="swap" pocet={vybranyPocet} disabled={!smiZaplatitVybrane} onClick={() => { void zaplatitVybrane(); }} className="max-sm:!px-4 max-[359px]:[&>svg]:hidden max-sm:!bg-[#C8F542] max-sm:!text-[#16181A] max-sm:[&>span:last-child]:!bg-[#16181A] max-sm:[&>span:last-child]:!text-[#C8F542]">
            {cekamRozdeleni ? t('Rozděluji…') : t('Zaplatit vybrané')}
          </ListaTlacitko>
        )}
        <ListaTlacitko hlavni icon="check" disabled={!smiDokoncit} onClick={() => { void dokoncit(); }} className={vyberCasti ? 'max-sm:hidden' : 'max-sm:!px-4'}>{cekam ? t('Ukládám…') : t('Dokončit platbu')}</ListaTlacitko>
      </InkoustovaLista>
    </div>
  );
}

function Klavesy({ klavesy, onKlic, className = '', klavesa }: { klavesy: string[]; onKlic: (k: string) => void; className?: string; klavesa: string }) {
  const t = useT('kiosk');
  return (
    <div className={`grid grid-cols-3 gap-2 ${className}`} role="group" aria-label={t('Klávesnice')}>
      {klavesy.map(k => (
        <button key={k} type="button" onClick={() => onKlic(k)} aria-label={k === '<' ? t('Smazat znak') : k === 'C' ? t('Vymazat') : k}
          className={`${klavesa} rounded-[var(--r-md)] text-2xl font-semibold tabular-nums transition active:scale-95 ${k === 'C' || k === '<' ? 'bg-black/[0.06] hover:bg-black/[0.09]' : 'bg-[var(--surface)] border border-[var(--surface-line)] hover:bg-black/[0.03]'}`}>
          {k === '<' ? <Icon name="chevronLeft" size={22} className="mx-auto" /> : k}
        </button>
      ))}
    </div>
  );
}

function BankovkaTlacitko({ vybrano, onClick, children }: { vybrano: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={vybrano} onClick={onClick}
      className={`h-[64px] max-sm:h-[52px] rounded-[var(--r-md)] px-2 text-lg font-bold tabular-nums transition active:scale-[0.97] ${vybrano ? 'seg-on' : 'bg-[var(--surface)] border border-[var(--surface-line)] hover:bg-black/[0.03]'}`}>
      {children}
    </button>
  );
}

'use client';

// Okna kolem dlaždic a řádků účtu: výběr velikosti a příplatků (povinné volby), řádek účtu (množství, chod, poznámka,
// rozdělení mezi hosty, sleva, zdarma, přesun, odebrání), rychlá úprava dlaždice, počet hostů a předúčet.
// Všechno jsou viditelná tlačítka; žádná akce nevisí jen na gestu.
import { useEffect, useMemo, useState } from 'react';
import { Button, Input, Modal, Field } from '../../ui';
import { Icon } from '../../Icons';
import { SwitchRow } from '../../ui/Switch';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { cenaZFormulare, cenaDoPole } from '@/lib/cena';
import { chybiVeVyberu, cenaVyberu, chodyUctu, nazevUctu, type TPolozkaMenu, type TPolozka, type TPrava, type TUcet } from '@/lib/terminalKlient';
import { radekCelkem, rozdelRadekNaDily, hrubaHalere, naKoruny } from '@/lib/terminalUcet';
import { Stepper } from './Stepper';
import { useNazevChodu, Volba, ztlumKlepnuti } from './spolecne';

const CHODY = ['1', '2', '3', 'takeaway'] as const;

// ---------------------------------------------------------------------------
// Velikost a příplatky
// ---------------------------------------------------------------------------

export function VyberPolozkyOkno({ polozka, predvybrano, onClose, onPridat }: {
  polozka: TPolozkaMenu | null; predvybrano?: number | null; onClose: () => void;
  onPridat: (v: { variantId: number | null; modifierIds: number[]; note: string | null; qty: number }) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const [variantId, setVariantId] = useState<number | null>(null);
  const [mods, setMods] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [qty, setQty] = useState(1);
  useEffect(() => {
    setVariantId(predvybrano ?? (polozka?.variants.length === 1 ? polozka.variants[0].id : null));
    // Povinná skupina s jedinou možností se vybere sama.
    setMods((polozka?.modifierGroups ?? []).filter(g => g.min >= 1 && g.modifiers.length === 1).map(g => g.modifiers[0].id));
    setNote(''); setQty(1);
  }, [polozka?.id, predvybrano]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!polozka) return <Modal open={false} onClose={onClose} title="" children={null} />;
  const chybi = chybiVeVyberu(polozka, variantId, mods);
  const pridat = () => { if (chybi) return; onPridat({ variantId, modifierIds: mods, note: note.trim() || null, qty }); onClose(); };
  const prepniPriplatek = (g: TPolozkaMenu['modifierGroups'][number], id: number) => setMods(cur => {
    if (cur.includes(id)) return g.min >= 1 && g.max === 1 ? cur : cur.filter(x => x !== id);
    if (g.max === 1) return [...cur.filter(x => !g.modifiers.some(m => m.id === x)), id];
    const vSkupine = cur.filter(x => g.modifiers.some(m => m.id === x)).length;
    return g.max > 0 && vSkupine >= g.max ? cur : [...cur, id];
  });
  const cena = cenaVyberu(polozka, variantId, mods);
  return (
    <Modal open onClose={onClose} className="terminal-okno" size="lg" title={polozka.name}
      subtitle={polozka.description ?? undefined}
      footer={<>
        <Button variant="secondary" size="lg" onClick={onClose}>{t('Zrušit')}</Button>
        <Button variant="primary" size="lg" disabled={!!chybi} onClick={pridat}>
          {chybi ? t('Vyber povinné') : t('Přidat na účet · {cena}', { cena: price(Math.round(cena * qty * 100) / 100) })}
        </Button>
      </>}>
      <div className="space-y-6">
        {polozka.variants.length > 0 && (
          <section aria-label={t('Velikost')}>
            <p className="t-label mb-2 flex items-center gap-2">{t('Velikost')}<span className="chip chip-sm chip-ink">{t('povinné')}</span></p>
            <div className="grid grid-cols-3 gap-2">
              {polozka.variants.map(v => (
                <button key={v.id} type="button" aria-pressed={variantId === v.id} onClick={() => setVariantId(v.id)}
                  className={`min-h-[64px] rounded-[var(--r-md)] px-3 py-2 text-left transition active:scale-[0.97] ${variantId === v.id ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>
                  <span className="block font-semibold leading-tight">{v.name}</span>
                  <span className={`block tabular-nums ${variantId === v.id ? 'text-white/75' : 'text-black/60'}`}>{price(v.price)}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {polozka.modifierGroups.map(g => (
          <section key={g.id} aria-label={g.name}>
            <p className="t-label mb-2 flex items-center gap-2 flex-wrap">
              {g.name}
              {g.min > 0 && <span className="chip chip-sm chip-ink">{t('povinné')}</span>}
              {g.max > 1 && <span className="text-black/55 font-normal">{t('nejvýš {n}', { n: g.max })}</span>}
            </p>
            <div className="flex flex-wrap gap-2">
              {g.modifiers.map(m => (
                <Volba key={m.id} vybrano={mods.includes(m.id)} onClick={() => prepniPriplatek(g, m.id)}>
                  {m.name}{m.price ? <span className="tabular-nums opacity-70">+{price(m.price)}</span> : null}
                </Volba>
              ))}
            </div>
          </section>
        ))}
        <div className="grid gap-4 sm:grid-cols-[1fr_auto] items-end">
          <Field label={t('Poznámka')} id="vyber-pozn">
            <Input id="vyber-pozn" value={note} maxLength={200} onChange={e => setNote(e.target.value)} placeholder={t('Třeba bez cukru')} />
          </Field>
          <div>
            <p className="field-label mb-1.5">{t('Množství')}</p>
            <Stepper velky value={qty} minusLabel={t('Ubrat kus')} plusLabel={t('Přidat kus')} minusVypnuto={qty <= 1} plusVypnuto={qty >= 99}
              onMinus={() => setQty(q => Math.max(1, q - 1))} onPlus={() => setQty(q => Math.min(99, q + 1))} />
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Rychlá úprava dlaždice: cena, vyprodáno, oblíbená
// ---------------------------------------------------------------------------

export function RychlaUpravaOkno({ polozka, can, onClose, onUloz }: {
  polozka: TPolozkaMenu | null; can: Pick<TPrava, 'prices' | 'soldOut' | 'sell'>; onClose: () => void;
  onUloz: (id: number, zmena: { price?: number; soldOut?: boolean; variantId?: number | null; favorite?: boolean }) => Promise<boolean>;
}) {
  const t = useT('kiosk');
  const [ceny, setCeny] = useState<Record<string, string>>({});
  const [cekam, setCekam] = useState(false);
  const [chyba, setChyba] = useState('');
  useEffect(() => {
    if (!polozka) return;
    const out: Record<string, string> = {};
    if (polozka.variants.length) polozka.variants.forEach(v => { out[`v${v.id}`] = cenaDoPole(v.price); });
    else out.p = cenaDoPole(polozka.price);
    setCeny(out); setChyba(''); setCekam(false);
  }, [polozka?.id, polozka?.price, polozka?.variants]);
  if (!polozka) return <Modal open={false} onClose={onClose} title="" children={null} />;
  const uloz = async () => {
    setChyba('');
    const zmeny: { price?: number; variantId?: number | null }[] = [];
    for (const [k, raw] of Object.entries(ceny)) {
      const c = cenaZFormulare(raw);
      if (!c.ok || c.hodnota == null) { setChyba(t('Cena není číslo.')); return; }
      if (k === 'p' && c.hodnota !== polozka.price) zmeny.push({ price: c.hodnota });
      if (k.startsWith('v')) { const id = Number(k.slice(1)); if (c.hodnota !== polozka.variants.find(v => v.id === id)?.price) zmeny.push({ price: c.hodnota, variantId: id }); }
    }
    setCekam(true);
    for (const z of zmeny) { if (!(await onUloz(polozka.id, z))) { setCekam(false); return; } }
    setCekam(false); onClose();
  };
  const prepni = async (z: { soldOut?: boolean; favorite?: boolean }) => { setCekam(true); await onUloz(polozka.id, z); setCekam(false); };
  return (
    <Modal open onClose={onClose} className="terminal-okno" size="sm" title={polozka.name} subtitle={t('Úprava dlaždice')}
      footer={can.prices ? (<><Button variant="secondary" onClick={onClose}>{t('Zrušit')}</Button><Button variant="primary" loading={cekam} onClick={uloz}>{t('Uložit cenu')}</Button></>) : <Button variant="secondary" onClick={onClose}>{t('Zavřít')}</Button>}>
      <div className="space-y-4">
        <ul className="list card !p-0">
          {can.sell && <SwitchRow title={t('Oblíbená')} hint={t('Bude v kategorii Oblíbené.')} checked={polozka.favorite === true} onChange={v => { void prepni({ favorite: v }); }} />}
          {can.soldOut && <SwitchRow title={t('Vyprodáno')} hint={t('Dlaždice zešedne a nejde přidat.')} checked={polozka.soldOut} onChange={v => { void prepni({ soldOut: v }); }} />}
        </ul>
        {can.prices && Object.keys(ceny).map(k => {
          const v = k === 'p' ? null : polozka.variants.find(x => `v${x.id}` === k);
          return (
            <Field key={k} id={`cena-${k}`} label={v ? v.name : t('Cena')} error={chyba && k === Object.keys(ceny)[0] ? chyba : undefined}>
              <Input id={`cena-${k}`} inputMode="decimal" value={ceny[k]} onChange={e => setCeny(c => ({ ...c, [k]: e.target.value }))}
                onKeyDown={e => { if (e.key === 'Enter') void uloz(); }} />
            </Field>
          );
        })}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Řádek účtu
// ---------------------------------------------------------------------------

export interface AkceRadku {
  onQty: (qty: number) => void; onOdeber: () => void; onPoznamka: (note: string | null) => void; onChod: (chod: string) => void;
  onRozdelit: (parts: number) => void; onSleva: () => void; onZdarma: (zdarma: boolean) => void; onPresun: () => void;
}

export function RadekOkno({ radek, can, hoste, onClose, akce }: {
  radek: TPolozka | null; can: TPrava; hoste: number | null; onClose: () => void; akce: AkceRadku;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const chodNazev = useNazevChodu();
  const [note, setNote] = useState('');
  const [deleni, setDeleni] = useState<number | null>(null);
  useEffect(() => { setNote(radek?.note ?? ''); setDeleni(null); }, [radek?.uid]); // eslint-disable-line react-hooks/exhaustive-deps
  const jednotka = useMemo(() => (radek ? radek.unitPrice + radek.modifiers.reduce((s, m) => s + m.price, 0) : 0), [radek]);
  const dily = useMemo(() => {
    if (!radek || deleni == null) return null;
    const r = rozdelRadekNaDily(radek.qty, hrubaHalere(radek), deleni, radek.discountPct);
    return r.ok ? r.dily.map(d => naKoruny(Math.round(d.castkaH * (1 - (radek.discountPct ?? 0) / 100)))) : null;
  }, [radek, deleni]);
  if (!radek) return <Modal open={false} onClose={onClose} title="" children={null} />;
  const odeslano = radek.sentAt != null;
  const dil = radek.partCount != null;
  const zdarma = (radek.discountPct ?? 0) >= 100;
  const navrhy = [2, 3, 4, 5, 6];
  const vychozi = hoste != null && hoste >= 2 && hoste <= 20 ? hoste : 2;

  return (
    <Modal open onClose={onClose} className="terminal-okno" size="lg" title={radek.name}
      subtitle={[
        dil ? t('Díl {a} z {b}', { a: radek.partNo ?? 1, b: radek.partCount ?? 1 }) : `${price(jednotka)} ${t('za kus')}`,
        odeslano ? t('Odesláno') : t('Čeká na odeslání'),
        radek.source === 'guest' ? t('Z aplikace hosta') : '',
      ].filter(Boolean).join(' · ')}
      footer={<Button variant="secondary" size="lg" onClick={onClose}>{t('Hotovo')}</Button>}>
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <p className="t-label">{t('Řádek celkem')}</p>
            <p className="text-2xl font-bold tabular-nums">{price(radek.lineTotal)}</p>
          </div>
          {dil ? <p className="t-meta max-w-[260px] text-pretty">{t('Díl rozdělené položky se platí celý; množství se nemění.')}</p> : (
            <Stepper velky value={radek.qty} minusKos={radek.qty <= 1} minusLabel={radek.qty <= 1 ? t('Odebrat položku') : t('Ubrat kus')} plusLabel={t('Přidat kus')}
              onMinus={() => { if (radek.qty <= 1) { akce.onOdeber(); onClose(); } else akce.onQty(radek.qty - 1); }} onPlus={() => akce.onQty(Math.min(99, radek.qty + 1))} plusVypnuto={radek.qty >= 99} />
          )}
        </div>

        {!odeslano && (
          <section>
            <p className="t-label mb-2">{t('Chod')}</p>
            <div className="grid grid-cols-4 gap-2">
              {CHODY.map(c => <Volba key={c} vybrano={(radek.course ?? '1') === c} onClick={() => akce.onChod(c)} className="!px-1 whitespace-nowrap max-sm:!text-[15px]">{chodNazev(c)}</Volba>)}
            </div>
          </section>
        )}

        <Field label={t('Poznámka')} id="radek-pozn">
          <div className="flex gap-2">
            <Input id="radek-pozn" value={note} maxLength={200} onChange={e => setNote(e.target.value)} placeholder={t('Třeba bez cukru')}
              onKeyDown={e => { if (e.key === 'Enter') akce.onPoznamka(note.trim() || null); }} />
            <Button variant="secondary" onClick={() => akce.onPoznamka(note.trim() || null)} disabled={note.trim() === (radek.note ?? '')}>{t('Uložit')}</Button>
          </div>
        </Field>

        {deleni == null ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <Button variant="secondary" size="lg" icon="users" className="max-sm:col-span-2" onClick={() => setDeleni(vychozi)}>{t('Rozdělit mezi hosty')}</Button>
            <Button variant="secondary" size="lg" icon="tag" disabled={!can.discount} onClick={akce.onSleva}>{(radek.discountPct ?? 0) > 0 && !zdarma ? t('Sleva {n} %', { n: radek.discountPct }) : t('Sleva')}</Button>
            <Button variant="secondary" size="lg" icon="gift" disabled={!can.discount} onClick={() => akce.onZdarma(!zdarma)}>{zdarma ? t('Zrušit zdarma') : t('Zdarma')}</Button>
            <Button variant="secondary" size="lg" icon="swap" disabled={!can.move} onClick={akce.onPresun}>{t('Přesunout jinam')}</Button>
            <Button variant="danger" size="lg" icon="trash" onClick={() => { ztlumKlepnuti(); akce.onOdeber(); onClose(); }}>{t('Odebrat')}</Button>
          </div>
        ) : (
          <section className="well rounded-[var(--r-md)] p-4 space-y-3" aria-label={t('Rozdělit mezi hosty')}>
            <p className="font-semibold">{t('Na kolik hostů?')}</p>
            <div className="flex gap-2 flex-wrap">
              {[...new Set([...navrhy, vychozi])].sort((a, b) => a - b).map(n => <Volba key={n} vybrano={deleni === n} onClick={() => setDeleni(n)} className="min-w-[64px] tabular-nums">{n}</Volba>)}
            </div>
            {dily && <p className="tabular-nums text-black/70" aria-live="polite">{t('Každý zaplatí {castka}', { castka: price(dily[dily.length - 1]) })}{dily[0] !== dily[dily.length - 1] ? ` · ${t('první {castka}', { castka: price(dily[0]) })}` : ''}</p>}
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="lg" onClick={() => setDeleni(null)}>{t('Zpět')}</Button>
              <Button variant="primary" size="lg" icon="users" onClick={() => { akce.onRozdelit(deleni); onClose(); }}>{t('Rozdělit na {n}', { n: deleni })}</Button>
            </div>
          </section>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Počet hostů
// ---------------------------------------------------------------------------

export function HosteOkno({ open, hodnota, onClose, onVyber }: { open: boolean; hodnota: number | null; onClose: () => void; onVyber: (n: number | null) => void }) {
  const t = useT('kiosk');
  return (
    <Modal open={open} onClose={onClose} className="terminal-okno" size="sm" title={t('Počet hostů')} footer={<Button variant="secondary" onClick={onClose}>{t('Zavřít')}</Button>}>
      <div className="grid grid-cols-4 gap-2">
        {Array.from({ length: 12 }, (_, i) => i + 1).map(n => (
          <Volba key={n} vybrano={hodnota === n} onClick={() => { onVyber(n); onClose(); }} className="!px-0 tabular-nums text-xl">{n}</Volba>
        ))}
      </div>
      {hodnota != null && <Button variant="ghost" className="w-full mt-3" onClick={() => { onVyber(null); onClose(); }}>{t('Bez počtu hostů')}</Button>}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Předúčet: co host zaplatí, ukázané na tabletu nebo vytištěné (N96)
// ---------------------------------------------------------------------------

export function PreducetOkno({ bill, onClose, onZaplatit, onTisk, tisknu = false }: { bill: TUcet | null; onClose: () => void; onZaplatit: () => void; onTisk: (b: TUcet) => void; tisknu?: boolean }) {
  const t = useT('kiosk');
  const price = usePrice();
  const chodNazev = useNazevChodu();
  if (!bill) return <Modal open={false} onClose={onClose} title="" children={null} />;
  const chody = chodyUctu(bill);
  return (
    <Modal open onClose={onClose} className="terminal-okno" size="md" title={t('Předúčet')} subtitle={nazevUctu(bill, t('Rychlý účet'))}
      footer={<><Button variant="secondary" size="lg" onClick={onClose}>{t('Zavřít')}</Button><Button variant="secondary" size="lg" icon="print" loading={tisknu} onClick={() => onTisk(bill)}>{t('Vytisknout')}</Button><Button variant="primary" size="lg" icon="coins" onClick={onZaplatit}>{t('Zaplatit')}</Button></>}>
      <div className="space-y-4">
        {chody.map(c => (
          <section key={c.chod}>
            {chody.length > 1 && <p className="t-label mb-1">{chodNazev(c.chod)}</p>}
            <ul className="divide-y divide-[var(--surface-line)]">
              {c.polozky.map(r => (
                <li key={r.uid} className="py-2 flex items-baseline gap-3">
                  <span className="w-10 shrink-0 tabular-nums text-black/60">{Math.round(r.qty * 1000) / 1000}×</span>
                  <span className="flex-1 min-w-0">{r.name}</span>
                  <span className="font-semibold tabular-nums">{price(radekCelkem(r))}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
        <dl className="border-t border-[var(--surface-line)] pt-3 space-y-1 tabular-nums">
          {bill.summary.sleva > 0 && <div className="flex justify-between"><dt className="text-black/60">{t('Sleva')}</dt><dd>−{price(bill.summary.sleva)}</dd></div>}
          <div className="flex justify-between items-baseline"><dt className="font-semibold">{t('Celkem')}</dt><dd className="text-3xl font-bold">{price(bill.summary.total)}</dd></div>
        </dl>
        <p className="t-meta flex items-center gap-2"><Icon name="info" size={16} />{t('Stůl se v plánu ukáže jako „Chce platit“.')}</p>
      </div>
    </Modal>
  );
}

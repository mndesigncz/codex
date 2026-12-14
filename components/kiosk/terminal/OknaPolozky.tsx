'use client';

// Okna kolem dlaždic a řádků účtu: výběr velikosti a příplatků, rychlá úprava dlaždice (dlouhý stisk),
// akce řádku (poznámka, sleva, storno s důvodem, přesun).
import { useEffect, useMemo, useState } from 'react';
import { Button, Input, Modal, Segmented, Field } from '../../ui';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { cenaZFormulare, cenaDoPole } from '@/lib/cena';
import { chybiVeVyberu, cenaVyberu, type TPolozkaMenu, type TPolozka, type TPrava } from '@/lib/terminalKlient';
import { Stepper } from './Stepper';

// ---------------------------------------------------------------------------
// Velikost a příplatky
// ---------------------------------------------------------------------------

export function VyberPolozkyOkno({ polozka, onClose, onPridat }: {
  polozka: TPolozkaMenu | null; onClose: () => void;
  onPridat: (v: { variantId: number | null; modifierIds: number[]; note: string | null }) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const [variantId, setVariantId] = useState<number | null>(null);
  const [mods, setMods] = useState<number[]>([]);
  const [note, setNote] = useState('');
  useEffect(() => { setVariantId(null); setMods([]); setNote(''); }, [polozka?.id]);
  if (!polozka) return <Modal open={false} onClose={onClose} title="" children={null} />;
  const jenVelikosti = polozka.variants.length > 0 && polozka.modifierGroups.length === 0;
  const chybi = chybiVeVyberu(polozka, variantId, mods);
  const pridat = (v: number | null, m: number[]) => { onPridat({ variantId: v, modifierIds: m, note: note.trim() || null }); onClose(); };
  const prepniPriplatek = (g: TPolozkaMenu['modifierGroups'][number], id: number) => setMods(cur => {
    if (cur.includes(id)) return cur.filter(x => x !== id);
    if (g.max === 1) return [...cur.filter(x => !g.modifiers.some(m => m.id === x)), id];
    const vSkupine = cur.filter(x => g.modifiers.some(m => m.id === x)).length;
    return g.max > 0 && vSkupine >= g.max ? cur : [...cur, id];
  });
  return (
    <Modal open onClose={onClose} className="terminal-okno" size="md" title={polozka.name}
      subtitle={polozka.description ?? undefined}
      footer={jenVelikosti ? <Button variant="secondary" onClick={onClose}>{t('Zrušit')}</Button> : (
        <>
          <Button variant="secondary" onClick={onClose}>{t('Zrušit')}</Button>
          <Button variant="primary" disabled={!!chybi} onClick={() => pridat(variantId, mods)}>
            {t('Přidat')} · {price(cenaVyberu(polozka, variantId, mods))}
          </Button>
        </>
      )}>
      <div className="space-y-5">
        {polozka.variants.length > 0 && (
          <section>
            <p className="t-label mb-2">{t('Velikost')}</p>
            <div className="grid grid-cols-2 gap-2">
              {polozka.variants.map(v => (
                <button key={v.id} type="button" aria-pressed={variantId === v.id}
                  onClick={() => (jenVelikosti ? pridat(v.id, []) : setVariantId(v.id))}
                  className={`min-h-[64px] rounded-2xl px-3 py-2 text-left transition active:scale-[0.97] ${variantId === v.id ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>
                  <span className="block font-semibold leading-tight">{v.name}</span>
                  <span className="block tabular-nums opacity-70">{price(v.price)}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {polozka.modifierGroups.map(g => (
          <section key={g.id}>
            <p className="t-label mb-2">{g.name}{g.min > 0 ? ` · ${t('povinné')}` : ''}{g.max > 1 ? ` · ${t('nejvýš {n}', { n: g.max })}` : ''}</p>
            <div className="flex flex-wrap gap-2">
              {g.modifiers.map(m => (
                <button key={m.id} type="button" aria-pressed={mods.includes(m.id)} onClick={() => prepniPriplatek(g, m.id)}
                  className={`min-h-12 rounded-full px-4 font-semibold transition active:scale-[0.97] ${mods.includes(m.id) ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>
                  {m.name}{m.price ? <span className="tabular-nums opacity-70"> +{price(m.price)}</span> : null}
                </button>
              ))}
            </div>
          </section>
        ))}
        {!jenVelikosti && (
          <Field label={t('Poznámka')} id="vyber-pozn">
            <Input id="vyber-pozn" value={note} maxLength={200} onChange={e => setNote(e.target.value)} placeholder={t('Třeba bez ledu')} />
          </Field>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Rychlá úprava dlaždice (dlouhý stisk): cena a vyprodáno
// ---------------------------------------------------------------------------

export function RychlaUpravaOkno({ polozka, can, onClose, onUloz }: {
  polozka: TPolozkaMenu | null; can: Pick<TPrava, 'prices' | 'soldOut'>; onClose: () => void;
  onUloz: (id: number, zmena: { price?: number; soldOut?: boolean; variantId?: number | null }) => Promise<boolean>;
}) {
  const t = useT('kiosk');
  const price = usePrice();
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
  const prepniVyprodano = async () => { setCekam(true); const ok = await onUloz(polozka.id, { soldOut: !polozka.soldOut }); setCekam(false); if (ok) onClose(); };
  return (
    <Modal open onClose={onClose} className="terminal-okno" size="sm" title={polozka.name} subtitle={t('Rychlá úprava dlaždice')}
      footer={can.prices ? (<><Button variant="secondary" onClick={onClose}>{t('Zrušit')}</Button><Button variant="primary" loading={cekam} onClick={uloz}>{t('Uložit cenu')}</Button></>) : <Button variant="secondary" onClick={onClose}>{t('Zavřít')}</Button>}>
      <div className="space-y-4">
        {can.soldOut && (
          <Button variant={polozka.soldOut ? 'accent' : 'secondary'} size="lg" className="w-full" loading={cekam} onClick={prepniVyprodano}>
            {polozka.soldOut ? t('Vrátit do nabídky') : t('Označit jako vyprodané')}
          </Button>
        )}
        {can.prices && Object.keys(ceny).map(k => {
          const v = k === 'p' ? null : polozka.variants.find(x => `v${x.id}` === k);
          return (
            <Field key={k} id={`cena-${k}`} label={v ? v.name : t('Cena')} error={chyba && k === Object.keys(ceny)[0] ? chyba : undefined}>
              <Input id={`cena-${k}`} inputMode="decimal" value={ceny[k]} onChange={e => setCeny(c => ({ ...c, [k]: e.target.value }))}
                onKeyDown={e => { if (e.key === 'Enter') void uloz(); }} aria-describedby={undefined} />
              {v && <span className="sr-only">{price(v.price)}</span>}
            </Field>
          );
        })}
        {!can.prices && !can.soldOut && <p className="t-meta">{t('Na úpravu menu nemáš oprávnění.')}</p>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Akce řádku účtu
// ---------------------------------------------------------------------------

/**
 * Detail řádku: množství, poznámka, sleva, přesun a „Odebrat“. Odebrání nezaplacené položky je oprava,
 * ne storno: nechce důvod ani oprávnění ke stornu (storno je jen vrácení zaplaceného účtu).
 */
export function RadekOkno({ radek, can, onClose, onQty, onOdeber, onPoznamka, onSleva, onPresun }: {
  radek: TPolozka | null; can: TPrava; onClose: () => void;
  onQty: (qty: number) => void; onOdeber: () => void; onPoznamka: (note: string | null) => void; onSleva: () => void; onPresun: () => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const [note, setNote] = useState('');
  useEffect(() => { setNote(radek?.note ?? ''); }, [radek?.uid]);
  const sleva = radek?.discountPct ?? 0;
  const jednotka = useMemo(() => (radek ? radek.unitPrice + radek.modifiers.reduce((s, m) => s + m.price, 0) : 0), [radek]);
  if (!radek) return <Modal open={false} onClose={onClose} title="" children={null} />;

  return (
    <Modal open onClose={onClose} className="terminal-okno" size="sm" title={radek.name} subtitle={`${price(jednotka)} ${t('za kus')}${radek.source === 'guest' ? ` · ${t('Z aplikace hosta')}` : ''}`}
      footer={<Button variant="secondary" onClick={onClose}>{t('Hotovo')}</Button>}>
      <div className="space-y-5">
        <section className="flex items-center justify-between gap-3">
          <p className="t-label">{t('Množství')}</p>
          <Stepper velky value={radek.qty} minusKos={radek.qty <= 1} minusLabel={radek.qty <= 1 ? t('Odebrat položku') : t('Ubrat kus')} plusLabel={t('Přidat kus')}
            onMinus={() => { if (radek.qty <= 1) { onOdeber(); onClose(); } else onQty(radek.qty - 1); }} onPlus={() => onQty(Math.min(99, radek.qty + 1))} plusVypnuto={radek.qty >= 99} />
        </section>
        <section>
          <Field label={t('Poznámka')} id="radek-pozn">
            <div className="flex gap-2">
              <Input id="radek-pozn" value={note} maxLength={200} onChange={e => setNote(e.target.value)} placeholder={t('Třeba bez ledu')}
                onKeyDown={e => { if (e.key === 'Enter') onPoznamka(note.trim() || null); }} />
              <Button variant="secondary" onClick={() => onPoznamka(note.trim() || null)} disabled={note.trim() === (radek.note ?? '')}>{t('Uložit')}</Button>
            </div>
          </Field>
        </section>
        <section className="flex flex-wrap gap-2 pt-1">
          <Button variant="secondary" icon="tag" onClick={onSleva}>{sleva > 0 ? t('Sleva {n} %', { n: sleva }) : t('Sleva')}</Button>
          <Button variant="secondary" icon="swap" onClick={onPresun}>{t('Přesunout jinam')}</Button>
          <Button variant="danger" icon="trash" onClick={() => { onOdeber(); onClose(); }}>{t('Odebrat')}</Button>
        </section>
        {!can.sell && <p className="t-meta">{t('Na tomhle tabletu nemáš oprávnění prodávat.')}</p>}
      </div>
    </Modal>
  );
}

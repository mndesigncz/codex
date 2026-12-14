'use client';

// Okna nad celým účtem: akce účtu (přejmenovat, sleva, storno), přesun a rozdělení, karta hosta (věrnost).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, Input, Modal, Segmented, Field } from '../../ui';
import { Icon } from '../../Icons';
import { usePrice } from '../../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { ApiError, okJson, apiMessage } from '@/lib/api';
import { rozpoznejKod } from '@/lib/ctecka';
import { cenaZFormulare } from '@/lib/cena';
import { aktivniPolozky, nazevUctu, novyUuid, type TUcet, type TPrava, type StavStolu } from '@/lib/terminalKlient';
import { naHalere, naKoruny, radekCelkem } from '@/lib/terminalUcet';
import { Stepper } from './Stepper';

// ---------------------------------------------------------------------------
// Akce účtu
// ---------------------------------------------------------------------------

export function AkceUctuOkno({ bill, can, smiKartu, onClose, onPrejmenuj, onSleva, onStornoUctu, onKarta }: {
  bill: TUcet | null; can: TPrava; smiKartu: boolean; onClose: () => void;
  onPrejmenuj: (jmeno: string | null) => void; onSleva: (v: { pct: number | null; castka: number | null }) => void;
  onStornoUctu: (duvod: string) => void; onKarta: () => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const [krok, setKrok] = useState<'menu' | 'jmeno' | 'sleva' | 'storno'>('menu');
  const [jmeno, setJmeno] = useState('');
  const [druhSlevy, setDruhSlevy] = useState<'pct' | 'castka'>('pct');
  const [hodnota, setHodnota] = useState('');
  const [duvod, setDuvod] = useState('');
  const [chyba, setChyba] = useState('');
  useEffect(() => { setKrok('menu'); setJmeno(bill?.name ?? ''); setHodnota(''); setDuvod(''); setChyba(''); setDruhSlevy('pct'); }, [bill?.uid]);
  if (!bill) return <Modal open={false} onClose={onClose} title="" children={null} />;
  const zpet = <Button variant="secondary" onClick={() => setKrok('menu')}>{t('Zpět')}</Button>;
  const duvody = [t('Překlep obsluhy'), t('Host odešel'), t('Reklamace'), t('Zbytečně otevřený účet')];

  if (krok === 'jmeno') return (
    <Modal open onClose={onClose} className="terminal-okno" size="sm" title={t('Přejmenovat účet')} footer={<>{zpet}<Button variant="primary" onClick={() => { onPrejmenuj(jmeno.trim() || null); onClose(); }}>{t('Uložit')}</Button></>}>
      <Field label={t('Jméno účtu')} id="ucet-jmeno">
        <Input id="ucet-jmeno" autoFocus value={jmeno} maxLength={60} placeholder={t('Třeba Pavel (s sebou)')} onChange={e => setJmeno(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { onPrejmenuj(jmeno.trim() || null); onClose(); } }} />
      </Field>
    </Modal>
  );

  if (krok === 'sleva') {
    const pouzit = (pct: number | null, castka: number | null) => { onSleva({ pct, castka }); onClose(); };
    const zadat = () => {
      const c = cenaZFormulare(hodnota);
      if (!c.ok || c.hodnota == null) { setChyba(t('Zadej číslo.')); return; }
      if (druhSlevy === 'pct' && c.hodnota > 100) { setChyba(t('Sleva je nejvýš 100 %.')); return; }
      pouzit(druhSlevy === 'pct' ? c.hodnota : null, druhSlevy === 'castka' ? c.hodnota : null);
    };
    return (
      <Modal open onClose={onClose} className="terminal-okno" size="sm" title={t('Sleva na účet')} subtitle={bill.summary.sleva > 0 ? t('Teď: −{castka}', { castka: price(bill.summary.sleva) }) : undefined}
        footer={<>{zpet}<Button variant="primary" onClick={zadat}>{t('Dát slevu')}</Button></>}>
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {[5, 10, 15, 20, 50].map(p => (
              <button key={p} type="button" onClick={() => pouzit(p, null)} className="min-h-12 min-w-14 rounded-full bg-black/[0.05] px-4 font-semibold tabular-nums hover:bg-black/[0.08] active:scale-95">{p} %</button>
            ))}
            {(bill.discountPct || bill.discountAmount) ? <Button variant="danger" onClick={() => pouzit(null, null)}>{t('Zrušit slevu')}</Button> : null}
          </div>
          <Segmented ariaLabel={t('Druh slevy')} value={druhSlevy} onChange={setDruhSlevy} options={[{ id: 'pct', label: '%' }, { id: 'castka', label: t('Částka') }]} />
          <Field label={druhSlevy === 'pct' ? t('Sleva v procentech') : t('Sleva v měně podniku')} id="sleva-hodnota" error={chyba || undefined}>
            <Input id="sleva-hodnota" inputMode="decimal" value={hodnota} onChange={e => { setHodnota(e.target.value); setChyba(''); }} onKeyDown={e => { if (e.key === 'Enter') zadat(); }} />
          </Field>
        </div>
      </Modal>
    );
  }

  if (krok === 'storno') return (
    <Modal open onClose={onClose} className="terminal-okno" size="sm" title={t('Stornovat celý účet?')} subtitle={t('Všechny položky se stornují a účet se zavře bez zaplacení.')}
      footer={<>{zpet}<Button variant="danger-solid" disabled={!duvod.trim()} onClick={() => { onStornoUctu(duvod.trim()); onClose(); }}>{t('Stornovat účet')}</Button></>}>
      <div className="space-y-3">
        <p className="t-label">{t('Důvod storna')}</p>
        <div className="flex flex-wrap gap-2">
          {duvody.map(d => (
            <button key={d} type="button" aria-pressed={duvod === d} onClick={() => setDuvod(d)}
              className={`min-h-12 rounded-full px-4 font-semibold ${duvod === d ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>{d}</button>
          ))}
        </div>
        <Input value={duvod} maxLength={120} onChange={e => setDuvod(e.target.value)} placeholder={t('Nebo napiš vlastní důvod')} aria-label={t('Důvod storna')} />
      </div>
    </Modal>
  );

  const radky: { ikona: string; text: string; sub?: string; nebezpecne?: boolean; jde: () => void; zobraz: boolean }[] = [
    { ikona: 'pencil', text: t('Přejmenovat účet'), sub: bill.name ?? undefined, jde: () => setKrok('jmeno'), zobraz: true },
    { ikona: 'tag', text: t('Sleva na účet'), sub: bill.summary.sleva > 0 ? `−${price(bill.summary.sleva)}` : undefined, jde: () => setKrok('sleva'), zobraz: can.discount },
    { ikona: 'qr', text: t('Karta hosta'), sub: bill.customerId ? t('Přiřazená') : t('Body a odměny z věrnosti'), jde: () => { onClose(); onKarta(); }, zobraz: smiKartu },
    { ikona: 'trash', text: t('Stornovat celý účet'), nebezpecne: true, jde: () => setKrok('storno'), zobraz: can.storno },
  ];
  return (
    <Modal open onClose={onClose} className="terminal-okno" size="sm" title={t('Akce účtu')} subtitle={nazevUctu(bill, t('Rychlý účet'))} footer={<Button variant="secondary" onClick={onClose}>{t('Zavřít')}</Button>}>
      <ul className="space-y-2">
        {radky.filter(r => r.zobraz).map(r => (
          <li key={r.text}>
            <button type="button" onClick={r.jde}
              className={`w-full min-h-14 rounded-2xl px-4 flex items-center gap-3 text-left bg-black/[0.05] hover:bg-black/[0.08] active:scale-[0.99] transition ${r.nebezpecne ? 'text-[var(--bad-ink)]' : 'text-[#16181A]'}`}>
              <Icon name={r.ikona} size={20} className="shrink-0" />
              <span className="flex-1 min-w-0"><span className="block font-semibold">{r.text}</span>{r.sub && <span className="block t-meta truncate">{r.sub}</span>}</span>
              <Icon name="chevronRight" size={18} className="shrink-0 opacity-50" />
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Přesun a rozdělení
// ---------------------------------------------------------------------------

export type CilPresunu =
  | { druh: 'novy' }
  | { druh: 'stul'; tableId: number }
  | { druh: 'ucet'; uid: string };

export interface ZadaniPresunu {
  rezim: 'presun' | 'rozdel';
  /** Vybrané položky (uid, množství) — všechny aktivní řádky = celý účet. */
  vyber: { uid: string; qty: number }[];
  celyUcet: boolean;
  cil: CilPresunu;
}

export function PresunOkno({ bill, rezim, predvybrano, stoly, ostatniUcty, onClose, onPotvrdit }: {
  bill: TUcet | null; rezim: 'presun' | 'rozdel'; predvybrano?: string | null; stoly: StavStolu[]; ostatniUcty: TUcet[];
  onClose: () => void; onPotvrdit: (z: ZadaniPresunu) => void;
}) {
  const t = useT('kiosk');
  const price = usePrice();
  const radky = useMemo(() => (bill ? aktivniPolozky(bill) : []), [bill]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [cil, setCil] = useState<CilPresunu | null>(null);
  useEffect(() => {
    if (!bill) return;
    // Přesun začíná celým účtem, rozdělení prázdným výběrem; z akce řádku je předvybraný jen ten řádek.
    const start: Record<string, number> = {};
    for (const r of radky) if (predvybrano ? r.uid === predvybrano : rezim === 'presun') start[r.uid] = r.qty;
    setQty(start); setCil(null);
  }, [bill?.uid, rezim, predvybrano]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!bill) return <Modal open={false} onClose={onClose} title="" children={null} />;

  const vybrano = radky.filter(r => (qty[r.uid] ?? 0) > 0);
  const celyUcet = vybrano.length === radky.length && vybrano.every(r => (qty[r.uid] ?? 0) >= r.qty - 1e-9);
  const soucet = naKoruny(vybrano.reduce((s, r) => s + naHalere(radekCelkem({ ...r, qty: qty[r.uid] ?? 0 })), 0));
  const prepni = (r: typeof radky[number]) => setQty(q => ({ ...q, [r.uid]: (q[r.uid] ?? 0) > 0 ? 0 : r.qty }));
  const cilJeStul = (id: number) => cil?.druh === 'stul' && cil.tableId === id;
  const hotovo = vybrano.length > 0 && (rezim === 'rozdel' || cil != null) && !(rezim === 'presun' && cil?.druh === 'ucet' && cil.uid === bill.uid);

  return (
    <Modal open onClose={onClose} className="terminal-okno" size="lg" title={rezim === 'rozdel' ? t('Rozdělit účet') : t('Přesunout')}
      subtitle={rezim === 'rozdel' ? t('Vyber položky, které půjdou na nový účet u stejného stolu.') : t('Vyber, co se přesune, a kam.')}
      footer={<>
        <Button variant="secondary" onClick={onClose}>{t('Zrušit')}</Button>
        <Button variant="primary" disabled={!hotovo} onClick={() => {
          onPotvrdit({ rezim, vyber: vybrano.map(r => ({ uid: r.uid, qty: qty[r.uid] })), celyUcet, cil: rezim === 'rozdel' ? { druh: 'novy' } : cil! });
        }}>{rezim === 'rozdel' ? t('Rozdělit · {castka}', { castka: price(soucet) }) : t('Přesunout · {castka}', { castka: price(soucet) })}</Button>
      </>}>
      <div className={`grid gap-5 ${rezim === 'presun' ? 'md:grid-cols-2' : ''}`}>
        <section>
          <div className="flex items-center justify-between mb-2">
            <p className="t-label">{t('Položky')}</p>
            <button type="button" className="text-sm font-semibold underline underline-offset-2 min-h-11 px-2"
              onClick={() => setQty(celyUcet ? {} : Object.fromEntries(radky.map(r => [r.uid, r.qty])))}>{celyUcet ? t('Zrušit výběr') : t('Vybrat vše')}</button>
          </div>
          <ul className="space-y-2">
            {radky.map(r => {
              const n = qty[r.uid] ?? 0;
              return (
                <li key={r.uid} className={`rounded-2xl px-3 py-2 flex items-center gap-3 ${n > 0 ? 'bg-[var(--ok-bg)]' : 'bg-black/[0.04]'}`}>
                  <button type="button" role="checkbox" aria-checked={n > 0} onClick={() => prepni(r)} className="flex-1 min-w-0 min-h-11 text-left flex items-center gap-3">
                    <span className={`h-6 w-6 shrink-0 rounded-md border-2 grid place-items-center ${n > 0 ? 'bg-[#16181A] border-[#16181A] text-white' : 'border-black/30'}`}>{n > 0 && <Icon name="check" size={16} />}</span>
                    <span className="min-w-0"><span className="block font-semibold truncate">{r.name}</span><span className="block t-meta tabular-nums">{r.qty}× · {price(r.lineTotal)}</span></span>
                  </button>
                  {r.qty > 1 && n > 0 && <Stepper value={n} minusLabel={t('Ubrat kus')} plusLabel={t('Přidat kus')} minusVypnuto={n <= 1} plusVypnuto={n >= r.qty}
                    onMinus={() => setQty(q => ({ ...q, [r.uid]: Math.max(1, n - 1) }))} onPlus={() => setQty(q => ({ ...q, [r.uid]: Math.min(r.qty, n + 1) }))} />}
                </li>
              );
            })}
          </ul>
        </section>
        {rezim === 'presun' && (
          <section>
            <p className="t-label mb-2">{t('Kam')}</p>
            <div className="space-y-3">
              <Button variant={cil?.druh === 'novy' ? 'primary' : 'secondary'} icon="plus" className="w-full" onClick={() => setCil({ druh: 'novy' })}>{t('Nový účet bez stolu')}</Button>
              <ul className="grid grid-cols-2 gap-2">
                {stoly.map(s => {
                  const jeTenHle = s.ucty.length === 0 && s.stul.id === bill.tableId;
                  return (
                    <li key={s.stul.id}>
                      <button type="button" aria-pressed={cilJeStul(s.stul.id)} disabled={jeTenHle && celyUcet} onClick={() => setCil({ druh: 'stul', tableId: s.stul.id })}
                        className={`w-full min-h-14 rounded-2xl px-3 py-1.5 text-left transition active:scale-[0.97] disabled:opacity-40 ${cilJeStul(s.stul.id) ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>
                        <span className="block font-semibold truncate">{s.stul.name}</span>
                        <span className="block t-meta !text-current opacity-70 tabular-nums">{s.ucty.length ? `${price(s.total)}` : t('Volný')}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {ostatniUcty.length > 0 && (
                <>
                  <p className="t-label">{t('Na jiný otevřený účet')}</p>
                  <ul className="space-y-2">
                    {ostatniUcty.map(u => (
                      <li key={u.uid}>
                        <button type="button" aria-pressed={cil?.druh === 'ucet' && cil.uid === u.uid} onClick={() => setCil({ druh: 'ucet', uid: u.uid })}
                          className={`w-full min-h-12 rounded-2xl px-3 flex items-center justify-between gap-2 transition ${cil?.druh === 'ucet' && cil.uid === u.uid ? 'seg-on' : 'bg-black/[0.05] hover:bg-black/[0.08]'}`}>
                          <span className="font-semibold truncate">{nazevUctu(u, t('Rychlý účet'))}</span>
                          <span className="tabular-nums opacity-70">{price(u.summary.total)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </section>
        )}
      </div>
    </Modal>
  );
}

/** Operace, které z potvrzeného přesunu vzniknou (jedno místo pro obrazovku účtu i test chování). */
export function operaceZPresunu(bill: TUcet, z: ZadaniPresunu): { druh: 'bill.update'; telo: Record<string, any> } | { druh: 'bill.move' | 'bill.split'; telo: Record<string, any>; novyUid: string | null } {
  const items = z.vyber.map(v => ({ uid: v.uid, qty: v.qty }));
  if (z.rezim === 'rozdel') {
    const novyUid = novyUuid();
    return { druh: 'bill.split', telo: { billUid: bill.uid, items, newBillUid: novyUid }, novyUid };
  }
  // Celý účet na volný stůl = jen změna stolu; jinak se položky přesouvají.
  if (z.celyUcet && z.cil.druh === 'stul') {
    return { druh: 'bill.update', telo: { billUid: bill.uid, tableId: z.cil.tableId } };
  }
  if (z.cil.druh === 'ucet') return { druh: 'bill.move', telo: { uid: novyUuid(), billUid: bill.uid, items, toBillUid: z.cil.uid }, novyUid: null };
  if (z.cil.druh === 'stul') return { druh: 'bill.move', telo: { uid: novyUuid(), billUid: bill.uid, items, toTableId: z.cil.tableId, newBillUid: novyUuid() }, novyUid: null };
  const novyUid = novyUuid();
  return { druh: 'bill.move', telo: { billUid: bill.uid, items, newBillUid: novyUid }, novyUid };
}


// ---------------------------------------------------------------------------
// Karta hosta (věrnost)
// ---------------------------------------------------------------------------

interface Host { id: number; name: string; points?: number; credit?: number; stamps?: number; discount?: number; levelLabel?: string }

export function KartaHostaOkno({ open, bill, onClose, onPrirad }: {
  open: boolean; bill: TUcet | null; onClose: () => void; onPrirad: (customerId: number | null) => void;
}) {
  const t = useT('kiosk');
  const [kod, setKod] = useState('');
  const [host, setHost] = useState<Host | null>(null);
  const [chyba, setChyba] = useState('');
  const [cekam, setCekam] = useState(false);
  const pole = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setKod(''); setHost(null); setChyba(''); } }, [open]);

  const najdi = async (raw: string) => {
    const r = rozpoznejKod(raw);
    if (r.typ !== 'karta') { setChyba(r.typ === 'prazdny' ? t('Přilož kartu ke čtečce nebo napiš kód.') : t('Tohle není karta hosta.')); return; }
    setCekam(true); setChyba(''); setHost(null);
    try {
      const d = await fetch(`/api/client/staff/scan?code=${encodeURIComponent(r.kod)}`).then(okJson);
      if (!d?.customer?.id) setChyba(t('Takovou kartičku neznáme.'));
      else setHost({ id: Number(d.customer.id), name: String(d.customer.name ?? ''), points: d.points, credit: d.credit, stamps: d.stamps, discount: d.discount, levelLabel: d.levelLabel });
    } catch (e) {
      setChyba(e instanceof ApiError ? apiMessage(e) : t('Bez internetu se karta nedá načíst. Zkus to, až se tablet připojí.'));
    }
    setCekam(false);
  };

  return (
    <Modal open={open} onClose={onClose} className="terminal-okno" size="sm" title={t('Karta hosta')} subtitle={t('Body a odměny se připíšou po zaplacení účtu.')}
      footer={<Button variant="secondary" onClick={onClose}>{t('Zavřít')}</Button>}>
      <div className="space-y-4">
        {bill?.customerId && (
          <div className="note note-ok flex items-center gap-3 flex-wrap">
            <Icon name="check" size={18} className="shrink-0" /><span className="flex-1">{t('K účtu je přiřazený host.')}</span>
            <Button variant="secondary" size="md" onClick={() => { onPrirad(null); onClose(); }}>{t('Odebrat')}</Button>
          </div>
        )}
        <Field label={t('Kód karty')} id="host-kod">
          <div className="flex gap-2">
            <Input id="host-kod" ref={pole} autoFocus value={kod} placeholder="ABCD-EFGH" autoCapitalize="characters" autoComplete="off"
              onChange={e => { setKod(e.target.value); setChyba(''); }} onKeyDown={e => { if (e.key === 'Enter') void najdi(kod); }} />
            <Button variant="primary" loading={cekam} onClick={() => { void najdi(kod); }}>{t('Najít')}</Button>
          </div>
        </Field>
        {chyba && <p role="alert" className="note note-danger">{chyba}</p>}
        {host && (
          <div className="rounded-2xl bg-black/[0.04] p-4 space-y-2">
            <p className="font-semibold text-base">{host.name}</p>
            <div className="flex flex-wrap gap-2">
              {host.levelLabel && <Chip tone="ok">{host.levelLabel}</Chip>}
              {host.points != null && <Chip tone="muted">{t('Body: {n}', { n: host.points })}</Chip>}
              {host.stamps != null && <Chip tone="muted">{t('Razítka: {n}', { n: host.stamps })}</Chip>}
              {host.discount ? <Chip tone="info">{t('Sleva {n} %', { n: host.discount })}</Chip> : null}
            </div>
            <Button variant="primary" className="w-full" onClick={() => { onPrirad(host.id); onClose(); }}>{t('Přiřadit k účtu')}</Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

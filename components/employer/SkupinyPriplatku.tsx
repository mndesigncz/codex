'use client';

// Správa skupin příplatků (Mléko, Sirup, Extra…) pro Terminál: název, kolik se smí vybrat
// (od–do) a příplatky s cenou. Skupina patří celému menu; které položky ji nabízejí, se volí
// u položky (PolozkaTerminal). Ukládá se hned přes /api/terminal/modifier-groups (menu.upravit,
// zápis tarif Pro), ne s menu.

import { useState } from 'react';
import { Button, Field, Input, Modal, EmptyState } from '../ui';
import { useT } from '@/lib/i18n/client';
import { apiMessage, okJson } from '@/lib/api';
import { cenaDoPole, cenaZFormulare } from '@/lib/cena';
import type { SkupinaPriplatku } from './PolozkaTerminal';

const URL_SKUPINY = '/api/terminal/modifier-groups';

interface Rozepsana { id: number | null; name: string; min: string; max: string; modifiers: { id?: number; name: string; price: string }[] }

const naRozepsanou = (g: SkupinaPriplatku | null): Rozepsana => g
  ? { id: g.id, name: g.name, min: String(g.min), max: String(g.max), modifiers: g.modifiers.map(m => ({ id: m.id, name: m.name, price: cenaDoPole(m.price) })) }
  : { id: null, name: '', min: '0', max: '1', modifiers: [{ name: '', price: '0' }] };

export default function SkupinyPriplatku({ open, onClose, skupiny, boardId, smiCeny, zmeneno, nadOkny = false }: {
  open: boolean; onClose: () => void; skupiny: SkupinaPriplatku[]; boardId: number | null; smiCeny: boolean;
  /** Po uložení nebo smazání: nový seznam skupin. */
  zmeneno: () => void;
  nadOkny?: boolean;
}) {
  const t = useT('sprava');
  const [uprava, setUprava] = useState<Rozepsana | null>(null);
  const [mazat, setMazat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chyba, setChyba] = useState<string | null>(null);

  const zavrit = () => { setUprava(null); setMazat(false); setChyba(null); onClose(); };
  const pocetPlatnych = uprava ? uprava.modifiers.filter(m => m.name.trim()).length : 0;

  const uloz = async () => {
    if (!uprava) return;
    if (!uprava.name.trim()) { setChyba(t('Zadej název skupiny.')); return; }
    const ceny = uprava.modifiers.filter(m => m.name.trim()).map(m => cenaZFormulare(m.price));
    if (ceny.some(c => !c.ok)) { setChyba(t('Některá cena příplatku není číslo.')); return; }
    setBusy(true); setChyba(null);
    try {
      const telo = {
        name: uprava.name.trim(), min: Number(uprava.min) || 0, max: Number(uprava.max) || 1,
        modifiers: uprava.modifiers.filter(m => m.name.trim()).map((m, i) => ({ id: m.id, name: m.name.trim(), price: (ceny[i] as { ok: true; hodnota: number | null }).hodnota ?? 0 })),
        ...(uprava.id == null && boardId != null ? { boardId } : {}),
      };
      await fetch(uprava.id == null ? URL_SKUPINY : `${URL_SKUPINY}/${uprava.id}`, {
        method: uprava.id == null ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(telo),
      }).then(okJson);
      setUprava(null); zmeneno();
    } catch (e) { setChyba(apiMessage(e, t('Skupinu se nepodařilo uložit.'))); } finally { setBusy(false); }
  };

  const smaz = async () => {
    if (!uprava || uprava.id == null) return;
    setBusy(true); setChyba(null);
    try {
      await fetch(`${URL_SKUPINY}/${uprava.id}`, { method: 'DELETE' }).then(okJson);
      setUprava(null); setMazat(false); zmeneno();
    } catch (e) { setChyba(apiMessage(e, t('Skupinu se nepodařilo smazat.'))); } finally { setBusy(false); }
  };

  const nastav = (fn: (u: Rozepsana) => void) => setUprava(u => { if (!u) return u; const k = JSON.parse(JSON.stringify(u)) as Rozepsana; fn(k); return k; });
  const puvodniPocet = uprava?.id != null ? skupiny.find(s => s.id === uprava.id)?.itemIds?.length ?? 0 : 0;

  return (
    <Modal open={open} onClose={zavrit} size="md" nadOkny={nadOkny}
      title={uprava ? (uprava.id == null ? t('Nová skupina příplatků') : t('Skupina příplatků')) : t('Skupiny příplatků')}
      subtitle={uprava ? undefined : t('Mléko, sirup, extra porce — nabídnou se u položek, které si vybereš.')}
      footer={uprava ? (
        <>
          {uprava.id != null && <Button variant="danger" className="mr-auto" disabled={busy} onClick={() => setMazat(true)}>{t('Smazat skupinu')}</Button>}
          <Button variant="secondary" disabled={busy} onClick={() => { setUprava(null); setMazat(false); setChyba(null); }}>{t('Zrušit')}</Button>
          <Button variant="primary" loading={busy} disabled={!smiCeny} onClick={() => void uloz()}>{t('Uložit skupinu')}</Button>
        </>
      ) : <Button variant="primary" onClick={zavrit}>{t('Hotovo')}</Button>}>
      {!uprava ? (
        <div className="space-y-3">
          {skupiny.length === 0 ? (
            <EmptyState compact icon="menu" title={t('Zatím žádná skupina')} hint={t('Založ třeba skupinu Mléko s příplatky Ovesné a Sojové.')} />
          ) : (
            <ul className="list">
              {skupiny.map(g => (
                <li key={g.id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-pretty [overflow-wrap:anywhere]">{g.name}</p>
                    <p className="t-meta text-pretty">
                      {g.modifiers.map(m => m.name).join(', ') || t('Bez příplatků')} · {t('vybírá se {min} až {max}', { min: g.min, max: g.max })}
                    </p>
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => { setUprava(naRozepsanou(g)); setChyba(null); }}>{t('Upravit')}</Button>
                </li>
              ))}
            </ul>
          )}
          <Button variant="secondary" icon="plus" className="w-full sm:w-auto" disabled={!smiCeny} onClick={() => { setUprava(naRozepsanou(null)); setChyba(null); }}>{t('Nová skupina')}</Button>
          {!smiCeny && <p className="t-meta">{t('Příplatky mají ceny. Na jejich změnu potřebuješ oprávnění.')}</p>}
        </div>
      ) : (
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); void uloz(); }}>
          <Field id="sp-nazev" label={t('Název skupiny')}>
            <Input id="sp-nazev" value={uprava.name} maxLength={80} autoFocus onChange={e => nastav(u => { u.name = e.target.value; })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id="sp-min" label={t('Nejméně vybrat')} hint={t('0 = příplatek je nepovinný.')}>
              <Input id="sp-min" value={uprava.min} inputMode="numeric" onChange={e => nastav(u => { u.min = e.target.value.replace(/\D/g, '').slice(0, 2); })} />
            </Field>
            <Field id="sp-max" label={t('Nejvíc vybrat')}>
              <Input id="sp-max" value={uprava.max} inputMode="numeric" onChange={e => nastav(u => { u.max = e.target.value.replace(/\D/g, '').slice(0, 2); })} />
            </Field>
          </div>
          <div>
            <p className="field-label">{t('Příplatky', undefined, 'polozka')}</p>
            <ul className="space-y-2">
              {uprava.modifiers.map((m, i) => (
                <li key={m.id ?? `n-${i}`} className="grid grid-cols-[minmax(0,1fr)_6.5rem_auto] items-center gap-2">
                  <Input value={m.name} maxLength={80} placeholder={t('Název příplatku')} aria-label={t('Název příplatku {n}', { n: i + 1 })} onChange={e => nastav(u => { u.modifiers[i].name = e.target.value; })} />
                  <Input value={m.price} inputMode="decimal" aria-label={t('Cena příplatku {n}', { n: i + 1 })} className="text-right tabular-nums" onChange={e => nastav(u => { u.modifiers[i].price = e.target.value; })} />
                  <Button variant="danger" size="sm" iconOnly icon="trash" className="tap-target" aria-label={t('Smazat příplatek {n}', { n: i + 1 })}
                    onClick={() => nastav(u => { u.modifiers.splice(i, 1); })} />
                </li>
              ))}
            </ul>
            {uprava.modifiers.length < 30 && (
              <Button variant="secondary" size="sm" icon="plus" className="mt-2" onClick={() => nastav(u => { u.modifiers.push({ name: '', price: '0' }); })}>{t('Příplatek')}</Button>
            )}
            {pocetPlatnych === 0 && <p className="t-meta mt-2">{t('Bez příplatků nemá skupina co nabídnout.')}</p>}
          </div>
          {mazat && (
            <div className="note note-wait px-4 py-3 text-sm space-y-2" role="alert">
              <p className="text-pretty">{puvodniPocet > 0
                ? t('Skupina zmizí z {n, plural, one {# položky} few {# položek} other {# položek}}. Hotové účty se nemění.', { n: puvodniPocet })
                : t('Skupinu nikde nepoužíváš, smazání nic nezmění.')}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger-solid" size="sm" loading={busy} onClick={() => void smaz()}>{t('Smazat skupinu')}</Button>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => setMazat(false)}>{t('Nemazat')}</Button>
              </div>
            </div>
          )}
          {chyba && <p role="alert" className="note note-danger px-4 py-2.5 text-sm">{chyba}</p>}
          <button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true" />
        </form>
      )}
      {!uprava && chyba && <p role="alert" className="note note-danger mt-3 px-4 py-2.5 text-sm">{chyba}</p>}
    </Modal>
  );
}

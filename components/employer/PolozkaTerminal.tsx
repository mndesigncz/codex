'use client';

// Položka menu pro Terminál — příznaky (prodávat na terminálu, ukazovat hostům), barva dlaždice,
// sazba DPH (jen plátce), varianty (velikosti s vlastní cenou) a skupiny příplatků.
//
// Obsah okna v editoru menu (MenuEditor). Nic neukládá samo: mění rozpracovanou položku
// (`zmen`) a ukládá se spolu s menu tlačítkem Uložit. Skupiny příplatků se spravují zvlášť
// (SkupinyPriplatku), protože patří celému menu, ne jedné položce.

import { useState } from 'react';
import { Button, Field, Input, Select } from '../ui';
import { SwitchRow } from '../ui/Switch';
import { useT } from '@/lib/i18n/client';
import { cenaDoPole, cenaZFormulare } from '@/lib/cena';
import { BARVY_DLAZDIC, SAZBY_DPH } from '@/lib/terminalNastaveni';

export interface Varianta { id?: number; name: string; price: number }
export interface SkupinaPriplatku {
  id: number; boardId?: number; name: string; min: number; max: number;
  modifiers: { id?: number; name: string; price: number }[]; itemIds?: number[];
}
/** Pole položky, která Terminál přidává (viz `GET /api/menu`). */
export interface PolozkaTerminalData {
  name: string; price: number;
  onTerminal?: boolean; onMenu?: boolean; color?: string | null; vatRate?: number | null;
  variants?: Varianta[]; modifierGroupIds?: number[];
}

const MAX_VARIANT = 12;

/** Pole ceny s rozepsaným textem (čárka, haléře); po opuštění ukáže normalizovanou cenu. */
function CenaPole({ hodnota, popis, onChange, disabled }: { hodnota: number; popis: string; onChange: (n: number) => void; disabled?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const platne = text == null || cenaZFormulare(text).ok;
  return (
    <Input value={text ?? cenaDoPole(hodnota)} inputMode="decimal" aria-label={popis} aria-invalid={platne ? undefined : true}
      className="text-right tabular-nums" disabled={disabled}
      onChange={e => { setText(e.target.value); const c = cenaZFormulare(e.target.value); if (c.ok) onChange(c.hodnota ?? 0); }}
      // Nečitelná cena v poli zůstane (červeně), ať ji jde opravit; dřív se potichu vrátila předchozí (N62).
      onBlur={() => { if (platne) setText(null); }} />
  );
}

export default function PolozkaTerminal({ polozka, mena, platceDph, skupiny, smiCeny, zamceno, zmen, spravovat }: {
  polozka: PolozkaTerminalData; mena: string; platceDph: boolean; skupiny: SkupinaPriplatku[];
  smiCeny: boolean; zamceno: boolean;
  zmen: (fn: (p: PolozkaTerminalData) => void) => void;
  /** Otevře správu skupin příplatků. */
  spravovat: () => void;
}) {
  const t = useT('sprava');
  const varianty = polozka.variants ?? [];
  const priplatky = new Set(polozka.modifierGroupIds ?? []);
  const nazvyBarev: Record<string, string> = {
    'cat-1': t('Limetková'), 'cat-2': t('Modrá'), 'cat-3': t('Fialová'), 'cat-4': t('Jantarová'), 'cat-5': t('Tyrkysová'), 'cat-6': t('Růžová'),
  };
  const zamcenoCeny = zamceno || !smiCeny;
  /** Položka s velikostmi se prodává za cenu vybrané velikosti; základní cena je cena nejlevnější (hostům „od X“). */
  const prepocti = (p: PolozkaTerminalData) => { if (p.variants?.length) p.price = Math.min(...p.variants.map(v => v.price)); };
  const posun = (i: number, smer: -1 | 1) => zmen(p => {
    const v = p.variants ?? []; const k = i + smer;
    if (k < 0 || k >= v.length) return;
    [v[i], v[k]] = [v[k], v[i]];
  });

  return (
    <div className="space-y-6">
      <ul className="list">
        <SwitchRow title={t('Prodávat na terminálu')} hint={t('Položka bude jako dlaždice na tabletu v Terminálu.')}
          checked={polozka.onTerminal !== false} disabled={zamceno} onChange={v => zmen(p => { p.onTerminal = v; })} />
        <SwitchRow title={t('Ukazovat v menu pro hosty')} hint={t('Vypnutá položka se hostům v menu neukáže, na terminálu zůstane.')}
          checked={polozka.onMenu !== false} disabled={zamceno} onChange={v => zmen(p => { p.onMenu = v; })} />
      </ul>

      <div>
        <p className="field-label">{t('Barva dlaždice')}</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('Barva dlaždice')}>
          <button type="button" aria-pressed={!polozka.color} disabled={zamceno} onClick={() => zmen(p => { p.color = null; })}
            className={`tap-target h-11 min-w-11 rounded-xl border-2 border-black/[0.12] bg-black/[0.04] px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C8F542] ${!polozka.color ? 'ring-2 ring-[#16181A]' : ''}`}>
            {t('Výchozí')}
          </button>
          {BARVY_DLAZDIC.map(b => (
            <button key={b} type="button" aria-pressed={polozka.color === b} aria-label={nazvyBarev[b]} title={nazvyBarev[b]} disabled={zamceno} onClick={() => zmen(p => { p.color = b; })}
              className={`tap-target h-11 w-11 rounded-xl border-2 ${b} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C8F542] ${polozka.color === b ? 'ring-2 ring-[#16181A]' : ''}`}>
              {polozka.color === b && <span aria-hidden="true" className="text-base font-bold">✓</span>}
            </button>
          ))}
        </div>
      </div>

      {platceDph && (
        <Field id="pt-dph" label={t('Sazba DPH')} hint={t('Použije se na účtence. Prázdná sazba znamená, že se DPH u položky nepočítá.')}>
          <Select id="pt-dph" value={polozka.vatRate == null ? '' : String(polozka.vatRate)} disabled={zamceno}
            onChange={e => zmen(p => { p.vatRate = e.target.value === '' ? null : Number(e.target.value); })}>
            <option value="">{t('Bez sazby', undefined, 'dph')}</option>
            {SAZBY_DPH.map(s => <option key={s} value={s}>{s} %</option>)}
          </Select>
        </Field>
      )}

      <div data-varianty>
        <p className="field-label">{t('Varianty (velikosti)')}</p>
        <p className="t-meta mb-2 text-pretty">{t('Třeba Malá a Velká. Číšník si na tabletu vybere velikost; hostům se v menu ukáže „od“ a ceník velikostí.')}</p>
        {varianty.length > 0 && (
          <ul className="space-y-2">
            {varianty.map((v, i) => (
              <li key={v.id ?? `nova-${i}`} className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
                <Input value={v.name} maxLength={80} placeholder={t('Název varianty')} aria-label={t('Název varianty {n}', { n: i + 1 })} disabled={zamceno}
                  onChange={e => zmen(p => { (p.variants ?? [])[i].name = e.target.value; })} />
                <CenaPole hodnota={v.price} popis={t('Cena varianty {n} ({mena})', { n: i + 1, mena })} disabled={zamcenoCeny}
                  onChange={n => zmen(p => { (p.variants ?? [])[i].price = n; prepocti(p); })} />
                {!zamceno && (
                  <div className="col-span-2 flex items-center justify-end gap-2">
                    <Button variant="ghost" size="sm" iconOnly icon="chevron" className="tap-target [&>svg]:rotate-180" aria-label={t('Posunout variantu {nazev} výš', { nazev: v.name || i + 1 })}
                      disabled={i === 0} onClick={() => posun(i, -1)} />
                    <Button variant="ghost" size="sm" iconOnly icon="chevron" className="tap-target" aria-label={t('Posunout variantu {nazev} níž', { nazev: v.name || i + 1 })}
                      disabled={i === varianty.length - 1} onClick={() => posun(i, 1)} />
                    <Button variant="danger" size="sm" iconOnly icon="trash" className="tap-target ml-2" aria-label={t('Smazat variantu {nazev}', { nazev: v.name || i + 1 })}
                      onClick={() => zmen(p => { p.variants = (p.variants ?? []).filter((_, k) => k !== i); prepocti(p); })} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {!zamcenoCeny && varianty.length < MAX_VARIANT && (
          <Button variant="secondary" size="sm" icon="plus" className="mt-2" data-pridat-variantu
            onClick={() => zmen(p => { p.variants = [...(p.variants ?? []), { name: '', price: (p.variants?.length ? p.variants[p.variants.length - 1].price : p.price) || 0 }]; prepocti(p); })}>
            {t('Variantu')}
          </Button>
        )}
        {zamceno || smiCeny ? null : <p className="t-meta mt-2">{t('Varianty mají vlastní ceny. Na změnu cen potřebuješ oprávnění.')}</p>}
        {varianty.length > 0 && <p className="t-meta mt-2">{t('Cena položky je cena nejlevnější varianty.')}</p>}
      </div>

      <div data-priplatky>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="field-label !mb-0">{t('Příplatky', undefined, 'polozka')}</p>
          {!zamceno && <Button variant="ghost" size="sm" onClick={spravovat}>{t('Spravovat skupiny příplatků')}</Button>}
        </div>
        <p className="t-meta mb-2 mt-1 text-pretty">{t('Skupina příplatků je třeba Mléko nebo Sirup. Vyber, které se nabídnou u téhle položky.')}</p>
        {skupiny.length === 0 ? (
          <p className="note note-info px-4 py-3 text-sm">{t('Zatím nemáš žádnou skupinu příplatků. Založíš ji ve správě skupin.')}</p>
        ) : (
          <ul className="list">
            {skupiny.map(g => (
              <SwitchRow key={g.id} title={g.name}
                hint={t('{n, plural, one {# příplatek} few {# příplatky} other {# příplatků}}, vybírá se {min} až {max}', { n: g.modifiers.length, min: g.min, max: g.max })}
                checked={priplatky.has(g.id)} disabled={zamceno}
                onChange={v => zmen(p => { const s = new Set(p.modifierGroupIds ?? []); if (v) s.add(g.id); else s.delete(g.id); p.modifierGroupIds = Array.from(s); })} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

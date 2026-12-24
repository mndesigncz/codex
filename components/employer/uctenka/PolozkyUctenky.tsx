'use client';

// Řádky účtenky ve formuláři: název s našeptáváním, množství, jednotka a cena
// za celý řádek (jak ji účtenka tiskne). Pod řádkem je, co z toho plyne:
// cena za jednotku, zdražení proti minulému nákupu a kolik přibude ve skladu.
//
// Stejný kus používá nová účtenka i úprava v detailu. Enter vede dál: název →
// množství → cena → nový řádek, takže papír jde opsat bez myši.

import { useRef, useState, type Dispatch, type FocusEvent, type SetStateAction } from 'react';
import { usePrice, useSymbol } from '../../CurrencyProvider';
import { Button, Input, Naseptavac, Select, SwitchRow } from '../../ui';
import { useT, type PrekladFn } from '@/lib/i18n/client';
import {
  hledejNavrhy, jednotkovaCena, MAX_POLOZEK_UCTENKY, mnozstviZPole, nabidkaJednotekUctenky, porovnejSCastkou,
  type NavrhPolozky, type Zdrazeni,
} from '@/lib/uctenkyPolozky';
import { useLocale } from '../jazyk';
import {
  cenaRadku, chybaRadku, doSkladu, jePrazdny, navrhRadku, novyRadek, prepocitejCenu, radekZNavrhu, zdrazeniRadku,
  type Navrhy, type RadekFormulare,
} from './navrhy';

/** „3. 12." z „2026-12-03". */
export const denKratce = (d: string) => { const [, m, dd] = d.split('-').map(Number); return m && dd ? `${dd}. ${m}.` : d; };

/**
 * Po neúspěšném uložení: odroluje k prvnímu zvýrazněnému poli a dá do něj kurzor. U dlouhé účtenky
 * byla hláška u tlačítka a vadný řádek o šestnáct obrazovek výš (nález N37).
 */
export function naPrvniChybu() {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>('[data-radek] [aria-invalid="true"]');
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  });
}

/** Předvyplněné číslo se při vstupu do pole označí celé: psaní ho přepíše, ne připíše se za něj (nález N36). */
const oznacVse = (e: FocusEvent<HTMLInputElement>) => {
  const el = e.currentTarget;
  // Až po klepnutí: prohlížeč jinak výběr zruší tím, že do místa klepnutí postaví kurzor.
  requestAnimationFrame(() => { if (document.activeElement === el) el.select(); });
};

export const textZdrazeni = (t: PrekladFn, z: Zdrazeni) => t('o {pct} % dražší než {den}', { pct: z.pct, den: denKratce(z.den) });

export function PolozkyUctenky({ radky, onZmena, castka, onPouzitSoucet, den, uctenkaId = null, navrhy, naSklad, onNaSklad, bylaNaSkladu = false, ukazChyby, autoFocus = false }: {
  radky: RadekFormulare[];
  onZmena: Dispatch<SetStateAction<RadekFormulare[]>>;
  /** Částka účtenky z formuláře; null = nevyplněná. */
  castka: number | null;
  onPouzitSoucet: () => void;
  den: string;
  uctenkaId?: number | null;
  navrhy: Navrhy | null;
  naSklad: boolean;
  onNaSklad: (v: boolean) => void;
  /** Účtenka už něco naskladnila: vypnutí přepínače to vrátí. */
  bylaNaSkladu?: boolean;
  ukazChyby: boolean;
  autoFocus?: boolean;
}) {
  const t = useT('sprava');
  const loc = useLocale();
  const price = usePrice();
  const symbol = useSymbol();
  const obal = useRef<HTMLUListElement>(null);
  /** Řádky, kde se od posledního opuštění pole psal název. */
  const psano = useRef(new Set<string>());
  const [novy, setNovy] = useState<string | null>(autoFocus ? radky[0]?.key ?? null : null);
  const polozky = navrhy?.polozky ?? [];
  const smiSklad = navrhy?.smiSklad === true;
  const cislo = (n: number) => n.toLocaleString(loc, { maximumFractionDigits: 3 });

  const zmen = (key: string, uprav: (r: RadekFormulare) => RadekFormulare) => onZmena(rs => rs.map(r => (r.key === key ? uprav(r) : r)));
  const na = (key: string, pole: 'mnozstvi' | 'cena') => {
    const el = obal.current?.querySelector<HTMLInputElement>(`[data-radek="${key}"] [data-pole="${pole}"]`);
    el?.focus(); el?.select();
  };
  /** Po výběru návrhu kurzor do množství, ale jen když člověk mezitím neklepl jinam (na pomalém telefonu by se cena psala do množství). */
  const poVyberu = (key: string) => requestAnimationFrame(() => {
    const nazev = obal.current?.querySelector(`[data-radek="${key}"] input`);
    if (document.activeElement === nazev || document.activeElement === document.body) na(key, 'mnozstvi');
  });
  const pridej = () => {
    if (radky.length >= MAX_POLOZEK_UCTENKY) return;
    const r = novyRadek();
    setNovy(r.key);
    onZmena(rs => [...rs, r]);
  };
  const dalsi = (key: string) => {
    const i = radky.findIndex(r => r.key === key);
    const nasledujici = radky[i + 1];
    if (nasledujici) obal.current?.querySelector<HTMLInputElement>(`[data-radek="${nasledujici.key}"] input`)?.focus();
    else if (!jePrazdny(radky[i])) pridej();
  };

  const vyplnene = radky.filter(r => !jePrazdny(r));
  const porovnani = porovnejSCastkou(castka, vyplnene.map(r => ({ price: cenaRadku(r) })));
  const napojenych = vyplnene.filter(r => r.itemId != null).length;
  const popisNavrhu = (n: NavrhPolozky) => [
    n.itemId != null ? t('ve skladu') : null,
    n.ceny[0] ? t('naposledy {cena} / {jednotka}', { cena: price(n.ceny[0].cena), jednotka: n.ceny[0].jednotka }) : null,
    n.ceny[0] ? denKratce(n.ceny[0].date) : null,
  ].filter(Boolean).join(' · ') || t('z dřívější účtenky');

  return (
    <div className="space-y-3">
      <ul ref={obal} className="list" aria-label={t('Položky účtenky')}>
        {radky.map((r, i) => {
          const n = navrhRadku(r, polozky);
          const qty = mnozstviZPole(r.qty);
          const cena = cenaRadku(r);
          const zaJednotku = qty == null ? null : jednotkovaCena({ price: cena, qty, unit: r.unit }, r.itemId != null ? n?.sklad : null);
          const z = zdrazeniRadku({ price: cena, qty, unit: r.unit }, n, den, uctenkaId);
          const sklad = naSklad && r.itemId != null ? doSkladu(qty, r.unit, n?.sklad ?? null, navrhy?.desetinnySklad !== false) : null;
          const chyba = ukazChyby && !jePrazdny(r) ? chybaRadku(r) : null;
          // Naskladněný řádek smí měnit jen ten, kdo smí do skladu; cenu opraví každý.
          const zamceno = !!r.stockedQty && !smiSklad;
          const poradi = i + 1;
          return (
            <li key={r.key} data-radek={r.key} className="py-3 first:pt-0 space-y-2">
              {/* Křížek je v DOM až za poli: tabulátor jde název → množství → jednotka → cena → odebrat (nález N51). */}
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-1 gap-y-2">
                <Naseptavac className="col-start-1 row-start-1" value={r.name} disabled={zamceno} invalid={chyba?.nazev} autoFocus={novy === r.key}
                  ariaLabel={t('Název položky {n}', { n: poradi })} ariaNabidka={t('Návrhy ze skladu a dřívějších účtenek')} placeholder={t('Mléko, kelímky…')}
                  enterKeyHint="next"
                  navrhy={(r.itemId != null ? [] : hledejNavrhy(polozky, r.name)).map(x => ({ klic: x.key, nazev: x.name, popis: popisNavrhu(x), hodnota: x }))}
                  onChange={name => { psano.current.add(r.key); zmen(r.key, x => ({ ...x, name, itemId: null, ...(x.cenaRucne ? {} : { price: '' }) })); }}
                  onVyber={v => { psano.current.delete(r.key); zmen(r.key, x => radekZNavrhu(x, v.hodnota, den)); poVyberu(r.key); }}
                  onEnter={() => na(r.key, 'mnozstvi')}
                  // Celý název napsaný rukou je tatáž věc, i když na návrh nikdo neklepl.
                  onBlur={() => { if (psano.current.delete(r.key) && n && r.itemId == null) zmen(r.key, x => radekZNavrhu(x, n, den)); }} />
                {/* Pod 360 px má cena vlastní řádek: ve třech sloupcích na ni zbývalo 47 px (nález N41). */}
                <div className="col-span-2 row-start-2 grid grid-cols-2 min-[360px]:grid-cols-[minmax(0,4fr)_minmax(0,5fr)_minmax(0,6fr)] gap-2">
                  <Input data-pole="mnozstvi" className="tabular-nums" inputMode="decimal" enterKeyHint="next" value={r.qty} disabled={zamceno} aria-invalid={chyba?.mnozstvi || undefined}
                    aria-label={t('Množství položky {n}', { n: poradi })} autoComplete="off" onFocus={oznacVse}
                    onChange={e => zmen(r.key, x => prepocitejCenu({ ...x, qty: e.target.value }, n, den))}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); na(r.key, 'cena'); } }} />
                  <Select value={r.unit} disabled={zamceno} aria-label={t('Jednotka položky {n}', { n: poradi })}
                    onChange={e => zmen(r.key, x => prepocitejCenu({ ...x, unit: e.target.value }, n, den))}>
                    {nabidkaJednotekUctenky(r.itemId != null ? n?.sklad ?? null : null, r.unit).map(j => <option key={j} value={j}>{j}</option>)}
                  </Select>
                  <div className="relative min-w-0 col-span-2 min-[360px]:col-span-1">
                    <Input data-pole="cena" className="tabular-nums !pr-9" inputMode="decimal" enterKeyHint="next" value={r.price} aria-invalid={chyba?.cena || undefined}
                      aria-label={t('Cena za položku {n} celkem', { n: poradi })} placeholder={t('Cena')} autoComplete="off"
                      // Cenu doplněnou z minula přepíše první napsaná číslice; do vlastní ceny jde kurzor normálně.
                      onFocus={r.cenaRucne ? undefined : oznacVse}
                      onChange={e => zmen(r.key, x => ({ ...x, price: e.target.value, cenaRucne: e.target.value.trim() !== '' }))}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); dalsi(r.key); } }} />
                    <span aria-hidden className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-xs text-black/55">{symbol}</span>
                  </div>
                </div>
                <Button type="button" variant="ghost" iconOnly icon="close" disabled={zamceno} className="col-start-2 row-start-1 shrink-0"
                  aria-label={r.name.trim() ? t('Odebrat {nazev}', { nazev: r.name.trim() }) : t('Odebrat řádek {n}', { n: poradi })}
                  onClick={() => onZmena(rs => rs.filter(x => x.key !== r.key))} />
              </div>
              {(zaJednotku || sklad || r.stockedQty) && (
                <p className="t-meta text-pretty">
                  {[
                    zaJednotku ? `${price(zaJednotku.cena)} / ${zaJednotku.jednotka}` : null,
                    !r.cenaRucne && r.price ? t('cena z minula, zkontroluj ji') : null,
                    zamceno ? t('ve skladu, množství mění jen kdo smí do skladu')
                      : sklad ? (r.stockedQty === sklad.kolik ? t('ve skladu {mnozstvi} {jednotka}', { mnozstvi: cislo(sklad.kolik), jednotka: n!.sklad!.unit })
                        // Účtenka už něco naskladnila: uložení přičte nebo ubere jen rozdíl, ne celý řádek (nález N49).
                        : r.stockedQty && r.itemId === r.skladItemId ? (sklad.kolik > r.stockedQty
                          ? t('ve skladu už {ma} {jednotka}, přibude {rozdil}', { ma: cislo(r.stockedQty), rozdil: cislo(Math.round((sklad.kolik - r.stockedQty) * 1000) / 1000), jednotka: n!.sklad!.unit })
                          : t('ve skladu {ma} {jednotka}, ubude {rozdil}', { ma: cislo(r.stockedQty), rozdil: cislo(Math.round((r.stockedQty - sklad.kolik) * 1000) / 1000), jednotka: n!.sklad!.unit }))
                        : sklad.zaokrouhleno ? t('do skladu {mnozstvi} {jednotka}, sklad vede celé', { mnozstvi: cislo(sklad.kolik), jednotka: n!.sklad!.unit })
                          : t('do skladu {mnozstvi} {jednotka}', { mnozstvi: cislo(sklad.kolik), jednotka: n!.sklad!.unit }))
                        : r.stockedQty ? t('po uložení se ze skladu odebere') : null,
                  ].filter(Boolean).join(' · ')}
                </p>
              )}
              {z && <p className="text-[13px] leading-snug text-[var(--wait-ink)] text-pretty" data-zdrazeni>
                {textZdrazeni(t, z)} ({price(z.stara)} → {price(z.nova)} / {z.jednotka})
              </p>}
            </li>
          );
        })}
      </ul>
      {radky.length < MAX_POLOZEK_UCTENKY && <Button type="button" variant="secondary" icon="plus" block onClick={pridej}>{t('Přidat řádek')}</Button>}

      {porovnani.stav !== 'nic' && (
        <div role="status">
          {porovnani.stav === 'nesedi' ? (
            <div className="note note-info">
              <p className="text-pretty">{porovnani.rozdil > 0
                ? t('Položky dávají {soucet}, to je o {rozdil} víc než částka účtenky.', { soucet: price(porovnani.soucet), rozdil: price(porovnani.rozdil) })
                : t('Položky dávají {soucet}, do částky účtenky chybí {rozdil}.', { soucet: price(porovnani.soucet), rozdil: price(-porovnani.rozdil) })}</p>
              <div className="mt-2 flex"><Button type="button" variant="secondary" onClick={onPouzitSoucet}>{t('Použít součet položek')}</Button></div>
            </div>
          ) : (
            <p className="t-meta">{porovnani.stav === 'neuplne'
              ? t('Zatím {soucet}, {n, plural, one {# položka nemá cenu} few {# položky nemají cenu} other {# položek nemá cenu}}.', { soucet: price(porovnani.soucet), n: porovnani.bezCeny })
              : t('Položky celkem {soucet}', { soucet: price(porovnani.soucet) })}</p>
          )}
        </div>
      )}

      {smiSklad && (napojenych > 0 || bylaNaSkladu) && (
        <SwitchRow as="div" title={t('Přidat do skladu')} checked={naSklad} onChange={onNaSklad}
          hint={!naSklad && bylaNaSkladu ? t('Po uložení se ze skladu odebere, co účtenka naskladnila.')
            : bylaNaSkladu ? t('Po uložení se sklad srovná podle položek. Co už ve skladu je, se nepřičte znovu.')
            : napojenych === vyplnene.length ? t('Po uložení se přičtou všechny položky.')
              : t('Přičte se jen to, co vedeme ve skladu ({n} z {celkem}).', { n: napojenych, celkem: vyplnene.length })} />
      )}
    </div>
  );
}

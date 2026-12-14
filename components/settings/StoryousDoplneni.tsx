'use client';

// Nabídka ze Storyous: v pokladně Storyous jsou produkty, které v menu Terminálu chybí (obsluha je pak
// markovala jako jiné věci). Karta ukáže kolik a které, jedním tlačítkem je doplní do menu a řekne výsledek.
// Skrytá, když Storyous není připojený, nebo nic nechybí (a před prvním načtením, ať nic neskáče).
import { useCallback, useEffect, useState } from 'react';
import { Button, Card } from '../ui';
import { Icon } from '../Icons';
import { usePrice } from '../CurrencyProvider';
import { useT } from '@/lib/i18n/client';
import { apiMessage, okJson } from '@/lib/api';

interface Rozdil { connected: boolean; chybi: number; ukazka: { name: string; category: string; price: number }[]; rozdilneCeny: number }

export default function StoryousDoplneni({ smiDoplnit, onDoplneno, jdiDoMenu }: {
  /** Doplnění do menu chce oprávnění menu.upravit; bez něj karta jen informuje. */
  smiDoplnit: boolean; onDoplneno?: () => void; jdiDoMenu?: () => void;
}) {
  const t = useT('sprava');
  const price = usePrice();
  const [r, setR] = useState<Rozdil | null>(null);
  const [cekam, setCekam] = useState(false);
  const [vysledek, setVysledek] = useState<{ pridano: number; sekci: number } | null>(null);
  const [chyba, setChyba] = useState<string | null>(null);

  const nacti = useCallback(() => {
    fetch('/api/terminal/storyous-rozdil', { cache: 'no-store' }).then(okJson).then(d => setR(d as Rozdil)).catch(() => setR(null));
  }, []);
  useEffect(() => { nacti(); }, [nacti]);

  const doplnit = async () => {
    setCekam(true); setChyba(null);
    try {
      const d = await fetch('/api/terminal/storyous-doplnit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(okJson);
      setVysledek({ pridano: Number(d?.pridano) || 0, sekci: Number(d?.sekci) || 0 });
      onDoplneno?.();
      nacti();
    } catch (e) { setChyba(apiMessage(e, t('Doplnění se nepovedlo.'))); }
    setCekam(false);
  };

  // Po doplnění zůstane karta s výsledkem, i když už nic nechybí.
  if (!vysledek && (!r || !r.connected || r.chybi <= 0)) return null;
  const ukazka = (r?.ukazka ?? []).slice(0, 4);
  return (
    <Card as="section" aria-labelledby="stor-dopl-t" data-storyous-doplneni>
      <h2 id="stor-dopl-t" className="t-card flex items-center gap-2"><Icon name="refresh" size={17} className="shrink-0 text-black/40" />{t('Nabídka ze Storyous')}</h2>
      {vysledek ? (
        <div className="mt-3 space-y-3">
          <p className="note note-ok" role="status">
            {t('{n, plural, one {Přidána # položka} few {Přidány # položky} other {Přidáno # položek}}', { n: vysledek.pridano })}
            {vysledek.sekci > 0 ? ` · ${t('{n, plural, one {# nová kategorie} few {# nové kategorie} other {# nových kategorií}}', { n: vysledek.sekci })}` : ''}
            {'. '}{t('Jsou v menu Terminálu, ne v jídelním lístku pro hosty.')}
          </p>
          {jdiDoMenu && <Button variant="secondary" onClick={jdiDoMenu}>{t('Otevřít menu')}</Button>}
        </div>
      ) : r && (
        <>
          <p className="mt-1 text-pretty">
            {t('{n, plural, one {V pokladně Storyous je # produkt, který v menu chybí} few {V pokladně Storyous jsou # produkty, které v menu chybí} other {V pokladně Storyous je # produktů, které v menu chybí}}', { n: r.chybi })}
            {ukazka.length > 0 ? ` (${t('např.')} ${ukazka.map(u => u.name).join(', ')}${r.chybi > ukazka.length ? '…' : ''})` : ''}.
          </p>
          {ukazka.length > 0 && (
            <ul className="mt-3 divide-y divide-[var(--surface-line)] rounded-2xl bg-black/[0.03] px-4">
              {ukazka.map(u => (
                <li key={`${u.category}-${u.name}`} className="flex items-center justify-between gap-3 py-2.5">
                  <span className="min-w-0"><span className="block font-semibold truncate">{u.name}</span><span className="block t-meta truncate">{u.category}</span></span>
                  <span className="tabular-nums font-semibold shrink-0">{price(u.price)}</span>
                </li>
              ))}
            </ul>
          )}
          {r.rozdilneCeny > 0 && <p className="t-meta mt-2">{t('{n, plural, one {Jedna cena se v menu liší od pokladny} few {# ceny se v menu liší od pokladny} other {# cen se v menu liší od pokladny}}', { n: r.rozdilneCeny })}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button variant="primary" icon="plus" loading={cekam} disabled={!smiDoplnit} onClick={doplnit}>{t('Doplnit do menu')}</Button>
            {!smiDoplnit && <span className="t-meta">{t('Doplnit smí jen ten, kdo smí upravovat menu.')}</span>}
          </div>
          {chyba && <p role="alert" className="note note-danger mt-3">{chyba}</p>}
        </>
      )}
    </Card>
  );
}

'use client';

// EET 2.0 je VOLITELNÉ. Po zapnutí přepínače se tu ukáže kontrolní seznam kroků nastavení se stavem každého kroku
// (hotovo / chybí). Evidence běží, až když jsou hotové první tři; do té doby se nic neeviduje a platby jedou normálně.
// Data: GET /api/eet/stav (`aktivni`, `nastaveni`); po každé změně v nastavení se načtou znovu (`verze`).
import { useEffect, useState } from 'react';
import { Chip } from '../ui';
import { useT } from '@/lib/i18n/client';
import { okJson } from '@/lib/api';

interface StavKroku { aktivni: boolean; nastaveni: { certifikat: boolean; provozovna: boolean; pokladna: boolean } }

export default function EetKroky({ verze }: { verze: number }) {
  const t = useT('sprava');
  const [s, setS] = useState<StavKroku | null>(null);
  const [selhalo, setSelhalo] = useState(false);
  useEffect(() => {
    let zije = true;
    fetch('/api/eet/stav', { cache: 'no-store' }).then(okJson).then(d => { if (zije) { setS(d as StavKroku); setSelhalo(false); } }).catch(() => { if (zije) setSelhalo(true); });
    return () => { zije = false; };
  }, [verze]);

  if (selhalo) return <p className="t-meta mt-3" role="status">{t('Stav nastavení EET se nepodařilo načíst.')}</p>;
  if (!s) return <p className="t-meta mt-3" role="status">{t('Zjišťuju stav…')}</p>;
  const n = s.nastaveni;
  const kroky: { cislo: string; text: string; hotovo: boolean | null }[] = [
    { cislo: '①', text: t('Nahraj certifikát pokladny (.p12 a heslo, z DIS+ na MOJE daně)'), hotovo: n.certifikat },
    { cislo: '②', text: t('Vyplň ID provozovny'), hotovo: n.provozovna },
    { cislo: '③', text: t('Vyplň ID pokladny'), hotovo: n.pokladna },
    { cislo: '④', text: t('Pošli ověřovací zprávu (nepovinné)'), hotovo: null },
  ];
  return (
    <div className="mt-3 space-y-3" data-eet-kroky>
      <ol className="space-y-2">
        {kroky.map(k => (
          <li key={k.cislo} className="flex items-start gap-3 text-sm">
            <span aria-hidden className="shrink-0 w-6 text-center font-semibold">{k.cislo}</span>
            <span className="min-w-0 flex-1 text-pretty">{k.text}</span>
            {k.hotovo === null ? <Chip size="sm" tone="muted">{t('nepovinné')}</Chip>
              : k.hotovo ? <Chip size="sm" tone="ok" icon="check">{t('hotovo')}</Chip>
              : <Chip size="sm" tone="wait">{t('chybí')}</Chip>}
          </li>
        ))}
      </ol>
      {s.aktivni
        ? <p role="status" className="note note-ok text-pretty">{t('Evidence tržeb běží. Každá platba se po zaplacení odešle Finanční správě.')}</p>
        : <p role="status" className="note note-wait text-pretty" data-eet-neni-aktivni>{t('Evidence zatím neběží — dokonči nastavení. Do té doby se nic neeviduje a platby i účtenky fungují jako dřív.')}</p>}
    </div>
  );
}

/** Při vypnutém EET: čekající zprávy (např. vratky už evidovaných tržeb) se odešlou, až půjde certifikát a spojení; tady je to vidět. */
export function EetCekajiciPriVypnuti({ verze }: { verze: number }) {
  const t = useT('sprava');
  const [n, setN] = useState(0);
  useEffect(() => {
    let zije = true;
    fetch('/api/eet/stav', { cache: 'no-store' }).then(okJson).then(d => { if (zije) setN(Number(d?.cekajici) || 0); }).catch(() => undefined);
    return () => { zije = false; };
  }, [verze]);
  if (n <= 0) return null;
  return <p role="status" className="note note-wait mt-3 text-pretty" data-eet-cekajici>{t('V evidenci tržeb čeká na odeslání {n, plural, one {# záznam} few {# záznamy} other {# záznamů}} (např. vratka už evidované tržby). Odešlou se, až bude certifikát a nastavení v pořádku; neodstraňuj certifikát ani údaje.', { n })}</p>;
}

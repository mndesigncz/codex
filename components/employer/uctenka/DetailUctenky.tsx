'use client';

// Detail účtenky — jeden pro knihu výdajů (Finance) i pro seznam účtenek.
//
// Čtení: poznámka, položky s cenou za jednotku a zdražením, fotka. S právem
// `finance.uctenky_upravit` jde opravit datum a kategorie, upravit položky
// a účtenku smazat. Když účtenka něco naskladnila, smazání se na sklad výslovně
// zeptá: nic se neodečte potichu a nic nezůstane nevysvětlené.

import { useState } from 'react';
import { apiMessage, okJson } from '@/lib/api';
import { pragueToday } from '@/lib/pragueTime';
import { castkaZPolozek, jednotkovaCena, mnozstviDoSkladu, type PolozkaUctenky } from '@/lib/uctenkyPolozky';
import { VYCHOZI_KATEGORIE_UCTENKY, type KategorieUctenky } from '@/lib/financeWidgety';
import { useT } from '@/lib/i18n/client';
import { useMoney, usePrice, useSymbol } from '../../CurrencyProvider';
import { Button, Field, Input, Modal, Segmented, SwitchRow, Well, PoleCisla } from '../../ui';
import { useLocale } from '../jazyk';
import { URL_UCTENEK, obnovUctenky, popiskyKategorii, volbyKategorii } from '../ReceiptsPanel';
import { naPrvniChybu, PolozkyUctenky, textZdrazeni } from './PolozkyUctenky';
import { cenaRadku, chybaRadku, jePrazdny, navrhRadku, novyRadek, radekZPolozky, radkyDoApi, useNavrhy, zdrazeniRadku, type RadekFormulare } from './navrhy';

export interface UctenkaDetailu {
  id: number;
  supplier: string | null;
  amount: number | null;
  note: string | null;
  photoUrl: string | null;
  /** Den nákupu „RRRR-MM-DD". */
  date: string;
  category: KategorieUctenky | null;
  items: PolozkaUctenky[];
  toStock: boolean;
}

export function DetailUctenky({ uctenka: u, smiUpravit, onSmazano, onHlaska }: {
  uctenka: UctenkaDetailu;
  smiUpravit: boolean;
  onSmazano: () => void;
  /** Hlášení do toastu volajícího; bez něj se ukáže v okně. */
  onHlaska?: (text: string, ton?: 'bad') => void;
}) {
  const t = useT('sprava');
  const loc = useLocale();
  const popisky = popiskyKategorii(t);
  const dnes = pragueToday();
  const navrhy = useNavrhy();
  const [datum, setDatum] = useState(u.date);
  const [kategorie, setKategorie] = useState<KategorieUctenky>(u.category ?? VYCHOZI_KATEGORIE_UCTENKY);
  const [ukladam, setUkladam] = useState(false);
  const [upravuji, setUpravuji] = useState(false);
  const [mazani, setMazani] = useState(false);
  const [hlaska, setHlaska] = useState<{ text: string; ton?: 'bad' } | null>(null);
  const zmeneno = datum !== u.date || kategorie !== (u.category ?? VYCHOZI_KATEGORIE_UCTENKY);
  const rekni = (text: string, ton?: 'bad') => (onHlaska ? onHlaska(text, ton) : setHlaska({ text, ton }));
  const dlouze = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

  const ulozit = async () => {
    setUkladam(true); setHlaska(null);
    try {
      await fetch(URL_UCTENEK, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: u.id, purchaseDate: datum, category: kategorie }),
      }).then(okJson);
      // Jiné datum může účtenku přesunout do jiného měsíce — kniha i seznam účtenek se načtou znovu.
      obnovUctenky(u.date, datum);
      rekni(t('Účtenka upravena: {datum} · {kategorie}.', { datum: dlouze(datum), kategorie: popisky[kategorie] }));
    } catch (e) {
      rekni(apiMessage(e, t('Účtenku se nepodařilo upravit.')), 'bad');
    } finally { setUkladam(false); }
  };

  if (upravuji) {
    return <UpravaPolozek u={u} navrhy={navrhy.data} onZpet={() => setUpravuji(false)} onUlozeno={text => { setUpravuji(false); rekni(text); }} />;
  }

  return (
    <div className="space-y-4">
      {hlaska && <p role={hlaska.ton ? 'alert' : 'status'} className={`note ${hlaska.ton ? 'note-danger' : 'note-ok'}`}>{hlaska.text}</p>}
      {u.note && <Well><p className="text-sm text-[#16181A]">{u.note}</p></Well>}

      {(u.items.length > 0 || smiUpravit) && (
        <section aria-label={t('Položky účtenky')}>
          <p className="t-label mb-1">{t('Položky')}</p>
          {u.items.length > 0 ? <SeznamPolozek u={u} navrhy={navrhy.data} />
            : <p className="t-meta text-pretty">{t('Účtenka nemá položky. S nimi uvidíš, co zdražilo, a zboží přidáš do skladu.')}</p>}
          {smiUpravit && (
            <Button className="mt-2" variant="secondary" block icon={u.items.length ? 'pencil' : 'plus'} disabled={navrhy.loading} onClick={() => { setHlaska(null); setUpravuji(true); }}>
              {u.items.length ? t('Upravit položky') : t('Přidat položky')}
            </Button>
          )}
        </section>
      )}

      {smiUpravit ? (
        <div className="space-y-3">
          <Field id="uct-datum" label={t('Datum nákupu')}>
            <Input id="uct-datum" type="date" value={datum} max={dnes} onChange={e => setDatum(e.target.value)} />
          </Field>
          <div>
            <p className="t-label mb-1.5">{t('Kategorie')}</p>
            <Segmented ariaLabel={t('Kategorie účtenky')} value={kategorie} onChange={setKategorie} options={volbyKategorii(t)} />
          </div>
          {zmeneno && (
            <div className="flex justify-end">
              <Button variant="secondary" loading={ukladam} disabled={!datum || datum > dnes} onClick={ulozit}>{t('Uložit změnu')}</Button>
            </div>
          )}
        </div>
      ) : (
        <p className="t-meta">{t('Nákup {datum}', { datum: dlouze(u.date) })} · {u.category ? popisky[u.category] : t('bez kategorie', undefined, 'uctenka')}</p>
      )}

      {u.photoUrl ? (
        <a href={u.photoUrl} target="_blank" rel="noreferrer" aria-label={t('Fotka účtenky {dodavatel}', { dodavatel: u.supplier ?? '' }).trim()} className="block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={u.photoUrl} alt={t('Účtenka {nazev}', { nazev: u.supplier ?? '' }).trim()} className="w-full rounded-2xl border border-[var(--surface-line)]" />
        </a>
      ) : <p className="t-meta">{t('Účtenka je bez fotky.')}</p>}

      {smiUpravit && <Button variant="ghost" block icon="trash" onClick={() => setMazani(true)}>{t('Smazat účtenku')}</Button>}
      {mazani && <SmazatUctenku u={u} smiSklad={navrhy.data?.smiSklad === true} onZavrit={() => setMazani(false)} onSmazano={onSmazano} onHlaska={onHlaska} />}
    </div>
  );
}

function SeznamPolozek({ u, navrhy }: { u: UctenkaDetailu; navrhy: ReturnType<typeof useNavrhy>['data'] }) {
  const t = useT('sprava');
  const loc = useLocale();
  const price = usePrice();
  const cislo = (n: number) => n.toLocaleString(loc, { maximumFractionDigits: 3 });
  return (
    <ul className="list">
      {u.items.map(p => {
        const n = navrhRadku(p, navrhy?.polozky ?? []);
        const za = jednotkovaCena(p, p.itemId != null ? n?.sklad : null);
        const z = zdrazeniRadku(p, n, u.date, u.id);
        // Účtenka šla do skladu, ale z řádku tam přibylo míň, než na něm je (sklad vede celé kusy,
        // 0,25 kg → 0): bez téhle poznámky to z detailu nebylo poznat (nález N48).
        const melo = u.toStock && p.itemId != null && n?.sklad ? mnozstviDoSkladu(p.qty, p.unit, n.sklad) : null;
        const jednotkaSkladu = n?.sklad?.unit ?? '';
        const veSkladu = p.stockedQty
          ? (melo != null && melo !== p.stockedQty && navrhy?.desetinnySklad === false
            ? t('ve skladu {mnozstvi} {jednotka}, sklad vede celé', { mnozstvi: `+${cislo(p.stockedQty)}`, jednotka: jednotkaSkladu }).trim()
            : t('ve skladu {mnozstvi} {jednotka}', { mnozstvi: `+${cislo(p.stockedQty)}`, jednotka: jednotkaSkladu }).trim())
          : melo != null && melo > 0
            ? (navrhy?.desetinnySklad === false && Math.round(melo) === 0 ? t('do skladu nepřibylo nic, sklad vede celé {jednotka}', { jednotka: jednotkaSkladu }).trim() : t('do skladu nepřibylo nic'))
            : null;
        return (
          <li key={p.key} className="flex items-start gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-medium leading-snug text-[#16181A] break-words">{p.name}</p>
              <p className="t-meta text-pretty">{[
                `${cislo(p.qty)} ${p.unit}`,
                za && p.qty !== 1 ? `${price(za.cena)} / ${za.jednotka}` : null,
                veSkladu,
              ].filter(Boolean).join(' · ')}</p>
              {z && <p className="text-[13px] leading-snug text-[var(--wait-ink)]" data-zdrazeni>{textZdrazeni(t, z)}</p>}
            </div>
            <span className="shrink-0 text-[15px] font-bold tabular-nums text-[#16181A]">{p.price != null ? price(p.price) : <span className="font-normal text-black/55">{t('bez ceny', undefined, 'uctenka')}</span>}</span>
          </li>
        );
      })}
    </ul>
  );
}

function UpravaPolozek({ u, navrhy, onZpet, onUlozeno }: { u: UctenkaDetailu; navrhy: ReturnType<typeof useNavrhy>['data']; onZpet: () => void; onUlozeno: (text: string) => void }) {
  const t = useT('sprava');
  const symbol = useSymbol();
  const [radky, setRadky] = useState<RadekFormulare[]>(() => (u.items.length ? u.items.map(radekZPolozky) : [novyRadek()]));
  const [castka, setCastka] = useState(u.amount != null ? String(u.amount) : '');
  const [naSklad, setNaSklad] = useState(u.toStock);
  const [ukazChyby, setUkazChyby] = useState(false);
  const [ukladam, setUkladam] = useState(false);
  const [chyba, setChyba] = useState('');
  const vyplnene = radky.filter(r => !jePrazdny(r));
  const zPolozek = castkaZPolozek(vyplnene.map(r => ({ price: cenaRadku(r) })));

  const uloz = async () => {
    if (ukladam) return;
    if (vyplnene.some(chybaRadku)) { setUkazChyby(true); setChyba(t('Zvýrazněným položkám chybí název, množství nebo mají nečitelnou cenu.')); naPrvniChybu(); return; }
    setUkladam(true); setChyba('');
    try {
      const d = await fetch(URL_UCTENEK, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: u.id, amount: castka === '' ? null : Math.round(Number(castka)), items: radkyDoApi(vyplnene), toStock: naSklad }),
      }).then(okJson);
      obnovUctenky(u.date);
      const nedoslo: string[] = Array.isArray(d?.stock?.neuplne) ? d.stock.neuplne : [];
      const pohyb = (d?.stock?.naskladneno ?? 0) + (d?.stock?.odebrano ?? 0) > 0;
      onUlozeno(nedoslo.length ? t('Položky uloženy. Stav skladu nešel celý srovnat u: {polozky}. Zkontroluj ho.', { polozky: nedoslo.join(', ') })
        : pohyb ? t('Položky uloženy, sklad je podle nich srovnaný.') : t('Položky uloženy.'));
    } catch (e) { setChyba(apiMessage(e, t('Uložení se nepodařilo.'))); setUkladam(false); }
  };

  return (
    <div className="space-y-4">
      <Field id="uct-castka" label={t('Částka ({symbol})', { symbol })} hint={castka === '' && zPolozek != null ? t('Prázdná částka se doplní součtem položek.') : undefined}>
        <PoleCisla id="uct-castka" min={0} value={castka} onChange={e => setCastka(e.target.value)} />
      </Field>
      <PolozkyUctenky radky={radky} onZmena={setRadky} castka={castka === '' ? null : Math.round(Number(castka))}
        onPouzitSoucet={() => setCastka(String(zPolozek ?? Math.round(vyplnene.reduce((a, r) => a + (cenaRadku(r) ?? 0), 0))))}
        den={u.date} uctenkaId={u.id} navrhy={navrhy} naSklad={naSklad} onNaSklad={setNaSklad}
        bylaNaSkladu={u.items.some(p => !!p.stockedQty)} ukazChyby={ukazChyby} autoFocus={u.items.length === 0} />
      {chyba && <p role="alert" className="note note-danger">{chyba}</p>}
      <div className="rada rada-rovne rada-l">
        <Button variant="secondary" onClick={onZpet}>{t('Zpět')}</Button>
        <Button variant="primary" loading={ukladam} onClick={uloz}>{t('Uložit')}</Button>
      </div>
    </div>
  );
}

function SmazatUctenku({ u, smiSklad, onZavrit, onSmazano, onHlaska }: { u: UctenkaDetailu; smiSklad: boolean; onZavrit: () => void; onSmazano: () => void; onHlaska?: (text: string) => void }) {
  const t = useT('sprava');
  const money = useMoney();
  const naSklade = u.items.filter(p => !!p.stockedQty);
  const [vratit, setVratit] = useState(true);
  const [mazu, setMazu] = useState(false);
  const [chyba, setChyba] = useState('');

  const smaz = async () => {
    setMazu(true); setChyba('');
    try {
      const d = await fetch(`${URL_UCTENEK}?id=${u.id}${naSklade.length && smiSklad && vratit ? '&sklad=vratit' : ''}`, { method: 'DELETE' }).then(okJson);
      obnovUctenky(u.date);
      const nedoslo: string[] = Array.isArray(d?.stock?.neuplne) ? d.stock.neuplne : [];
      onHlaska?.(nedoslo.length ? t('Účtenka smazána. Ve skladu bylo míň, než naskladnila: {polozky}.', { polozky: nedoslo.join(', ') }) : t('Účtenka smazána.'));
      onZavrit(); onSmazano();
    } catch (e) { setChyba(apiMessage(e, t('Účtenku se nepodařilo smazat.'))); setMazu(false); }
  };

  return (
    <Modal open onClose={onZavrit} size="sm" title={t('Smazat účtenku?')}
      subtitle={[u.supplier ?? t('Účtenka'), u.amount != null ? money(u.amount) : null].filter(Boolean).join(' · ')}
      footer={<>
        <Button variant="secondary" onClick={onZavrit}>{t('Zrušit')}</Button>
        <Button variant="danger" icon="trash" loading={mazu} onClick={smaz}>{t('Smazat')}</Button>
      </>}>
      <p className="t-meta text-pretty">{t('Účtenka zmizí z Financí i z knihy výdajů. Fotka se smaže s ní.')}</p>
      {naSklade.length > 0 && (smiSklad ? (
        <SwitchRow as="div" title={t('Odebrat zboží ze skladu')} checked={vratit} onChange={setVratit}
          hint={t('Účtenka naskladnila: {polozky}. Stav neklesne pod nulu.', { polozky: naSklade.map(p => p.name).join(', ') })} />
      ) : (
        <p className="note note-info mt-3">{t('Zboží z účtenky zůstane ve skladu. Odebrat ho může jen ten, kdo smí zapisovat stav.')}</p>
      ))}
      {chyba && <p role="alert" className="note note-danger mt-3">{chyba}</p>}
    </Modal>
  );
}

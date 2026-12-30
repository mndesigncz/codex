'use client';

// Účtenky z nákupů: nafotit papírovou účtenku, připsat obchod a částku, hotovo.
// Kdo chce, opíše i položky (components/employer/uctenka): hlídá se u nich cena
// a jdou rovnou naskladnit — účtenka JE dodací list.
//
// Kolo 69 (B5b): z panelu, který si TO GO a okno „Účtenky" v hlavičce kreslily
// po svém (ručně psané tmavé „Uložit účtenku", titulek p.font-bold s limetkovou
// ikonou, „✓" a „＋1" jako znaky, chyba holým textem, každá účtenka vlastní
// karta, křížek na mazání bez popisku s cílem ~28 px, měna natvrdo „Kč", datum
// podle hodin prohlížeče a `confirm()` na smazání), jsou tři kusy:
//  - NovaUctenka: formulář z components/ui (Field, Input, Button primary,
//    chip-tlačítka naskladnění, hlášení přes .note);
//  - SeznamUctenek: jedna `.list` se ListRow, částka přes useMoney, den přes
//    lib/pragueTime; řádek otevře detail s položkami, úpravou a smazáním;
//  - ReceiptsPanel (výchozí export): obojí pod sebou pro okno „Účtenky"
//    v hlavičce administrace. V TO GO a na Financích je z toho widget
//    „Účtenky z nákupů" (components/widgety/oblasti/finance.tsx).
//
// Seznam se čte přes useDataWidgetu — stejná URL jako ve widgetu, takže po
// uložení obnoví jedno `obnovDataWidgetu` seznam všude, kde je vidět.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icons';
import { apiMessage, okJson } from '@/lib/api';
import { pragueDaySafe, pragueToday } from '@/lib/pragueTime';
import { useMoney, useSymbol } from '../CurrencyProvider';
import { novyKlic } from '@/lib/idempotenceKlic';
import { castkaZPolozek, hledejNavrhy, klicNazvu, vyberPolozky, type PolozkaUctenky } from '@/lib/uctenkyPolozky';
import { Button, Field, Input, ListRow, Modal, Naseptavac, Segmented, Skeleton, ErrorState, PoleCisla } from '../ui';
import { cenaRadku, chybaRadku, jePrazdny, novyRadek, radekZNavrhu, radkyDoApi, useNavrhy, URL_NAVRHU, type RadekFormulare } from './uctenka/navrhy';
import { naPrvniChybu, PolozkyUctenky } from './uctenka/PolozkyUctenky';
import { DetailUctenky } from './uctenka/DetailUctenky';
import { useDataWidgetu, obnovDataCesty, obnovDataWidgetu } from '../widgety/useDataWidgetu';
import { useSmi } from '../widgety/NavigaceKontext';
import { useT, type PrekladFn } from '@/lib/i18n/client';
import { useLocale } from './jazyk';
import { KATEGORIE_UCTENEK, VYCHOZI_KATEGORIE_UCTENKY, jeKategorieUctenky, urlFinanci, type KategorieUctenky } from '@/lib/financeWidgety';

export const URL_UCTENEK = '/api/receipts';

export interface Uctenka {
  id: number;
  photoUrl: string | null;
  supplier: string | null;
  amount: number | null;
  note: string | null;
  createdAt: string;
  authorName: string | null;
  /** Datum nákupu „RRRR-MM-DD" (kolo 81); null = starší účtenka, platí den nafocení. */
  purchaseDate: string | null;
  category: KategorieUctenky | null;
  items: PolozkaUctenky[];
  /** Účtenka naskladňuje své položky („Přidat do skladu"). */
  toStock: boolean;
}

/** Popisky kategorií účtenek v jazyce uživatele (hodnoty do databáze jsou v KATEGORIE_UCTENEK). */
export const popiskyKategorii = (t: PrekladFn): Record<KategorieUctenky, string> => ({
  suroviny: t('Suroviny'), napoje: t('Nápoje'), provoz: t('Provoz', undefined, 'kategorie'), vybaveni: t('Vybavení'), jine: t('Jiné'),
});

/** Volby Segmented kategorií: pět krátkých slov, na telefonu jeden posuvný pás. */
export const volbyKategorii = (t: PrekladFn) => {
  const p = popiskyKategorii(t);
  return KATEGORIE_UCTENEK.map(k => ({ id: k, label: p[k] }));
};

/** Odpověď /api/receipts: `{ receipts, error? }`. Chybějící tabulka (error) je chyba, ne prázdný seznam. */
export function vyberUctenky(raw: any): Uctenka[] {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.receipts)) throw new Error('Účtenky přišly v nečekaném tvaru.'); // i18n-ok
  if (typeof raw.error === 'string' && raw.error) throw new Error(raw.error);
  return raw.receipts.map((r: any) => ({
    id: Number(r.id),
    photoUrl: typeof r.photoUrl === 'string' && r.photoUrl ? r.photoUrl : null,
    supplier: typeof r.supplier === 'string' && r.supplier.trim() ? r.supplier.trim() : null,
    amount: r.amount == null || !Number.isFinite(Number(r.amount)) ? null : Number(r.amount),
    note: typeof r.note === 'string' && r.note.trim() ? r.note.trim() : null,
    createdAt: String(r.createdAt ?? ''),
    authorName: typeof r.authorName === 'string' && r.authorName.trim() ? r.authorName.trim() : null,
    purchaseDate: typeof r.purchaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.purchaseDate) ? r.purchaseDate : null,
    category: jeKategorieUctenky(r.category) ? r.category : null,
    items: vyberPolozky(r.items), toStock: r.toStock === true,
  }));
}

/** „26. 9." z časové značky — pražský den, ne den prohlížeče. Datum nákupu („RRRR-MM-DD") je už den. */
export function denUctenky(kdy: string): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(kdy) ? kdy : pragueDaySafe(kdy);
  const [, m, dd] = d.split('-').map(Number);
  return m && dd ? `${dd}. ${m}.` : '';
}

/** Den účtenky pro seznam: datum nákupu, když ho má, jinak den nafocení. */
export const denNakupu = (r: Pick<Uctenka, 'purchaseDate' | 'createdAt'>) => denUctenky(r.purchaseDate ?? r.createdAt);

/** Po změně účtenky se znovu načte všechno, co ji ukazuje: seznam, kniha měsíce, návrhy, zdražení a sklad. */
export function obnovUctenky(...dny: string[]) {
  obnovDataWidgetu(URL_UCTENEK);
  obnovDataWidgetu(URL_NAVRHU);
  // Kniha výdajů může mít otevřené delší období nebo srovnání: obnoví se každý načtený výřez financí, ne jen měsíc účtenky.
  for (const m of new Set(dny.filter(Boolean).map(d => d.slice(0, 7)))) obnovDataWidgetu(urlFinanci(m));
  obnovDataCesty('/api/finance');
  for (const dni of DNI_ZDRAZENI) obnovDataWidgetu(urlZdrazilo(dni));
  obnovDataWidgetu('/api/inventory');
}

/** Přehled „Zdražilo": období, která jde vybrat, a jeho adresa. */
export const DNI_ZDRAZENI = [30, 90] as const;
export const urlZdrazilo = (dni: number) => `/api/receipts/zdrazilo?dni=${dni}`;

/**
 * Formulář nové účtenky. `onUlozeno` dostane uloženou účtenku; seznam se
 * obnoví sám. Fotka se zmenší v prohlížeči a nahraje hned po výběru, aby
 * uložení nečekalo na síť dvakrát.
 */
export function NovaUctenka({ onUlozeno }: { onUlozeno?: (hlaska: string) => void }) {
  const t = useT('sprava');
  const symbol = useSymbol();
  const navrhy = useNavrhy();
  const polozkySkladu = useMemo(() => (navrhy.data?.polozky ?? []).filter(n => n.itemId != null), [navrhy.data]);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [nahravam, setNahravam] = useState(false);
  const [obchod, setObchod] = useState('');
  const [castka, setCastka] = useState('');
  // Dokud částku nikdo nenapsal, drží se součtu položek.
  const [castkaRucne, setCastkaRucne] = useState(false);
  const [poznamka, setPoznamka] = useState('');
  // Datum nákupu a kategorie (kolo 81): výchozí dnešek (pražský) a suroviny — účtenka za
  // zářijový nákup nafocená v říjnu se bez data řadila do října.
  const dnes = pragueToday();
  const [datum, setDatum] = useState(dnes);
  const [kategorie, setKategorie] = useState<KategorieUctenky>(VYCHOZI_KATEGORIE_UCTENKY);
  const [ukladam, setUkladam] = useState(false);
  const [chyba, setChyba] = useState('');
  const [hotovo, setHotovo] = useState('');
  const [radky, setRadky] = useState<RadekFormulare[]>([]);
  const [naSklad, setNaSklad] = useState(false);
  const [ukazChyby, setUkazChyby] = useState(false);
  // Klíč téhle účtenky: opakované odeslání (dvojklik, výpadek sítě) nezaloží druhou.
  const [klic, setKlic] = useState(novyKlic);
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (f: File | null) => {
    if (!f) return;
    setNahravam(true); setChyba('');
    try {
      const { compressImage } = await import('@/lib/clientImage');
      const fd = new FormData();
      fd.append('file', await compressImage(f));
      const d = await fetch('/api/upload', { method: 'POST', body: fd }).then(okJson);
      if (typeof d?.url === 'string' && d.url) setPhotoUrl(d.url);
      else setChyba(t('Fotku se nepodařilo nahrát.'));
    } catch (e) { setChyba(apiMessage(e, t('Fotku se nepodařilo nahrát — zkontroluj připojení.'))); }
    setNahravam(false);
  };

  const den = datum || dnes;
  const vyplnene = radky.filter(r => !jePrazdny(r));
  const zPolozek = castkaZPolozek(vyplnene.map(r => ({ price: cenaRadku(r) })));
  useEffect(() => {
    if (!castkaRucne) setCastka(zPolozek == null ? '' : String(zPolozek));
  }, [zPolozek, castkaRucne]);

  // Položky skladu zmíněné v textu („tohle vedeme"), které ještě nejsou v řádcích.
  const shody = useMemo(() => {
    const hay = klicNazvu(`${obchod} ${poznamka}`);
    if (hay.length < 3) return [];
    return polozkySkladu.filter(i => { const n = klicNazvu(i.name); return n.length >= 3 && hay.includes(n) && !radky.some(r => r.itemId === i.itemId); }).slice(0, 6);
  }, [polozkySkladu, obchod, poznamka, radky]);

  const uloz = async () => {
    if (ukladam) return;
    setHotovo('');
    if (vyplnene.some(chybaRadku)) { setUkazChyby(true); setChyba(t('Zvýrazněným položkám chybí název, množství nebo mají nečitelnou cenu.')); naPrvniChybu(); return; }
    setUkladam(true); setChyba('');
    const doSkladu = naSklad && vyplnene.some(r => r.itemId != null);
    try {
      const d = await fetch(URL_UCTENEK, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: klic,
          photoUrl,
          supplier: obchod.trim() || null,
          amount: castka === '' ? null : Math.round(Number(castka)),
          note: poznamka.trim() || null,
          purchaseDate: den,
          category: kategorie,
          items: radkyDoApi(vyplnene),
          toStock: doSkladu,
        }),
      }).then(okJson);
      setPhotoUrl(null); setObchod(''); setCastka(''); setCastkaRucne(false); setPoznamka(''); setDatum(dnes); setKategorie(VYCHOZI_KATEGORIE_UCTENKY);
      setRadky([]); setNaSklad(false); setUkazChyby(false); setKlic(novyKlic());
      const nedoslo: string[] = Array.isArray(d?.stock?.neuplne) ? d.stock.neuplne : [];
      const hlaska = nedoslo.length ? t('Účtenka uložena, ale do skladu se nepřičetlo: {polozky}.', { polozky: nedoslo.join(', ') })
        : doSkladu ? t('Účtenka uložena a zboží je ve skladu.') : t('Účtenka uložena.');
      setHotovo(hlaska);
      // Kniha výdajů a souhrn měsíce nákupu (podle data nákupu, ne nafocení) se načtou znovu.
      obnovUctenky(den);
      if (!nedoslo.length) onUlozeno?.(hlaska);
    } catch (e) { setChyba(apiMessage(e, t('Uložení se nepodařilo.'))); }
    setUkladam(false);
  };

  const prazdna = !photoUrl && !obchod.trim() && !castka && !poznamka.trim() && vyplnene.length === 0;
  return (
    <div className="space-y-3">
      <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" aria-hidden tabIndex={-1}
        onChange={e => onFile(e.target.files?.[0] ?? null)} />
      <div className="flex items-start gap-3">
        <button type="button" onClick={() => fileRef.current?.click()} disabled={nahravam}
          aria-label={photoUrl ? t('Vyfotit účtenku znovu') : t('Vyfotit účtenku')}
          className={`shrink-0 h-20 w-20 rounded-2xl border grid place-items-center overflow-hidden transition-colors ${
            photoUrl ? 'border-[var(--surface-line)]' : 'border-dashed border-black/15 text-black/45 hover:text-[#16181A] hover:bg-black/[0.03]'}`}>
          {nahravam ? <Skeleton className="h-full w-full !rounded-none" />
            : photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={photoUrl} alt={t('Nafocená účtenka')} className="h-full w-full object-cover" />
            ) : <Icon name="camera" size={22} />}
        </button>
        <div className="min-w-0 flex-1 space-y-2">
          <Field id="uctenka-obchod" label={t('Kde nakoupeno')}>
            <Naseptavac id="uctenka-obchod" value={obchod} onChange={setObchod} placeholder={t('Makro, večerka…')} maxLength={160}
              ariaNabidka={t('Kde se u vás nakupuje')} enterKeyHint="next"
              navrhy={hledejNavrhy(navrhy.data?.dodavatele ?? [], obchod).filter(d => d.name !== obchod).map(d => ({ klic: d.name, nazev: d.name, hodnota: d }))}
              onVyber={d => setObchod(d.nazev)} onEnter={() => document.getElementById('uctenka-castka')?.focus()} />
          </Field>
          <Field id="uctenka-castka" label={t('Částka ({symbol})', { symbol })} hint={!castkaRucne && castka ? t('Doplněno z položek') : undefined}>
            <PoleCisla id="uctenka-castka" min={0} value={castka}
              onChange={e => { setCastka(e.target.value); setCastkaRucne(e.target.value !== ''); }} />
          </Field>
        </div>
      </div>
      <Field id="uctenka-poznamka" label={t('Co se kupovalo')}>
        <Input id="uctenka-poznamka" value={poznamka} onChange={e => setPoznamka(e.target.value)} placeholder={t('Mléko, sirup Mango…')} autoComplete="off" />
      </Field>
      <Field id="uctenka-datum" label={t('Datum nákupu')}>
        <Input id="uctenka-datum" type="date" value={datum} max={dnes} onChange={e => setDatum(e.target.value)} />
      </Field>
      <div>
        <p id="uctenka-kategorie" className="t-label mb-1.5">{t('Kategorie')}</p>
        <Segmented ariaLabel={t('Kategorie účtenky')} value={kategorie} onChange={setKategorie} options={volbyKategorii(t)} />
      </div>

      <div>
        <p className="t-label mb-1.5">{t('Položky')}</p>
        {radky.length > 0 ? (
          <PolozkyUctenky radky={radky} onZmena={setRadky} castka={castkaRucne && castka !== '' ? Math.round(Number(castka)) : null}
            onPouzitSoucet={() => { setCastkaRucne(false); if (zPolozek == null) setCastka(String(Math.round(vyplnene.reduce((a, r) => a + (cenaRadku(r) ?? 0), 0)))); }}
            den={den} navrhy={navrhy.data} naSklad={naSklad} onNaSklad={setNaSklad} ukazChyby={ukazChyby} autoFocus />
        ) : (
          <>
            <p className="t-meta text-pretty mb-2">{t('Nepovinné. Uvidíš, co zdražilo, a zboží půjde rovnou do skladu.')}</p>
            <Button type="button" variant="secondary" icon="plus" block onClick={() => setRadky([novyRadek()])}>{t('Přidat položky')}</Button>
          </>
        )}
        {radky.length > 0 && navrhy.error && <p className="t-meta mt-2">{t('Návrhy se nenačetly, položky ale jdou napsat ručně.')}</p>}
      </div>

      {navrhy.data?.smiSklad && shody.length > 0 && (
        <div>
          <p className="t-label mb-1.5">{t('Tohle vedeme ve skladu')}</p>
          <div className="flex flex-wrap gap-2">
            {shody.map(i => (
              // Dřív tohle sklad rovnou navýšilo o jedničku; teď přidá řádek a naskladní se až s účtenkou, a to jednou.
              <Button key={i.key} type="button" variant="secondary" size="sm" icon="plus"
                onClick={() => { setRadky(rs => [...rs.filter(r => !jePrazdny(r)), radekZNavrhu(novyRadek(), i, den)]); setNaSklad(true); }}>
                {i.name}
              </Button>
            ))}
          </div>
        </div>
      )}

      {chyba && <p role="alert" className="note note-danger">{chyba}</p>}
      {hotovo && !chyba && <p role="status" className="note note-ok">{hotovo}</p>}
      <Button variant="primary" block loading={ukladam} disabled={nahravam || prazdna} onClick={uloz}>{t('Uložit účtenku')}</Button>
    </div>
  );
}

/**
 * Seznam účtenek v jedné `.list`. `sFotkou` = náhled fotky vlevo (velký
 * widget a okno), jinak ikona v jamce. Klepnutí otevře detail; upravovat a
 * mazat v něm jde jen se `smiUpravit`.
 */
export function SeznamUctenek({ uctenky, limit = Infinity, sFotkou = false, smiUpravit = false }: {
  uctenky: Uctenka[]; limit?: number; sFotkou?: boolean; smiUpravit?: boolean;
}) {
  const loc = useLocale();
  const t = useT('sprava');
  const money = useMoney();
  // Drží se id, ne kopie: po uložení ukáže detail to, co se načetlo znovu.
  const [idDetailu, setIdDetailu] = useState<number | null>(null);
  const detail = uctenky.find(r => r.id === idDetailu) ?? null;
  const vidim = uctenky.slice(0, limit);

  return (
    <>
      <ul className="list">
        {vidim.map(r => (
          <li key={r.id}>
          <ListRow as="div" onClick={() => setIdDetailu(r.id)}
            lead={sFotkou && r.photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={r.photoUrl} alt="" className="h-10 w-10 shrink-0 rounded-xl object-cover border border-[var(--surface-line)]" />
            ) : (
              <span aria-hidden className="well grid h-10 w-10 shrink-0 place-items-center">
                <Icon name={r.photoUrl ? 'camera' : 'receipt'} size={16} className="text-black/55" />
              </span>
            )}
            title={r.supplier ?? t('Účtenka')}
            meta={[denNakupu(r), r.category ? popiskyKategorii(t)[r.category] : null,
              r.items.length ? t('{n, plural, one {# položka} few {# položky} other {# položek}}', { n: r.items.length }) : null, r.note, r.authorName].filter(Boolean).join(' · ')}
            value={r.amount != null ? <span className="tabular-nums">{money(r.amount)}</span> : undefined} />
          </li>
        ))}
      </ul>
      {uctenky.length > vidim.length && <p className="t-meta mt-2">{t('…a dalších {n}', { n: (uctenky.length - vidim.length).toLocaleString(loc) })}</p>}
      <Modal open={!!detail} onClose={() => setIdDetailu(null)} size="md" title={detail?.supplier ?? t('Účtenka')}
        subtitle={detail ? [denNakupu(detail), detail.amount != null ? money(detail.amount) : null, detail.authorName].filter(Boolean).join(' · ') : undefined}>
        {detail && <DetailUctenky key={detail.id} smiUpravit={smiUpravit} onSmazano={() => setIdDetailu(null)} uctenka={{
          id: detail.id, supplier: detail.supplier, amount: detail.amount, note: detail.note, photoUrl: detail.photoUrl,
          date: detail.purchaseDate ?? pragueDaySafe(detail.createdAt), category: detail.category, items: detail.items, toStock: detail.toStock,
        }} />}
      </Modal>
    </>
  );
}

/** Okno „Účtenky" v hlavičce administrace: nová účtenka a pod ní posledních třicet. */
export default function ReceiptsPanel() {
  const t = useT('sprava');
  const smi = useSmi();
  const data = useDataWidgetu(URL_UCTENEK, vyberUctenky);
  const smiPridat = smi('finance.uctenky_pridat');
  return (
    <div className="space-y-5">
      {smiPridat && <NovaUctenka />}
      {data.error ? (
        <ErrorState compact title={t('Účtenky se nenačetly')} detail={data.error} onRetry={data.reload} />
      ) : data.loading ? (
        <div className="space-y-2"><Skeleton className="h-12" /><Skeleton className="h-12 w-2/3" /></div>
      ) : (data.data?.length ?? 0) > 0 && (
        <div>
          <p className="t-label mb-1">{t('Poslední účtenky')}</p>
          <SeznamUctenek uctenky={data.data!} limit={30} sFotkou smiUpravit={smi('finance.uctenky_upravit')} />
        </div>
      )}
    </div>
  );
}

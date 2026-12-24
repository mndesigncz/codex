'use client';

// Účtenka z Terminálu — veřejný pohled (stránka /u/<token>) i náhled na tabletu. Světlá, tisknutelná,
// bez přihlášení; ukazuje jen to, co patří na účtenku (docs/TERMINAL.md → GET /api/u/<token>).
import { useJazyk, useT } from '@/lib/i18n/client';
import { fmtDatum, fmtCas } from '@/lib/i18n/format';
import { LOCALE_PRO_JAZYK } from '@/lib/i18n/config';
import { formatPrice } from '@/lib/money';
import { radkyPlateb, type UctenkaTisk } from '@/lib/terminalTisk';

/** Data veřejné účtenky (`GET /api/u/<token>`); stejný tvar tiskne lib/terminalTisk.ts. */
export type VerejnaUctenkaData = UctenkaTisk;

export function UctenkaView({ u, className = '' }: { u: VerejnaUctenkaData; className?: string }) {
  const t = useT('kiosk');
  const { jazyk } = useJazyk();
  const locale = LOCALE_PRO_JAZYK[jazyk];
  const cena = (n: number) => formatPrice(n, u.mena, locale);
  // Jediný způsob platby se píše názvem, kombinace po řádcích s částkami (i stravenky a převod, s názvy podniku).
  const platby = radkyPlateb(u, t);
  return (
    <article className={`bg-white text-[#16181A] rounded-2xl border border-black/10 p-6 sm:p-8 max-w-md mx-auto print:border-0 print:shadow-none ${className}`} aria-label={t('Účtenka')}>
      <header className="text-center space-y-1">
        <h1 className="text-xl font-bold tracking-tight text-balance">{u.podnik.nazev}</h1>
        {u.podnik.adresa && <p className="text-sm text-black/65 text-pretty">{u.podnik.adresa}</p>}
        {(u.podnik.ico || u.podnik.dic) && (
          <p className="text-sm text-black/65 tabular-nums">{[u.podnik.ico && `${t('IČO')} ${u.podnik.ico}`, u.podnik.dic && `${t('DIČ')} ${u.podnik.dic}`].filter(Boolean).join(' · ')}</p>
        )}
      </header>
      {u.vracena && <p role="status" className="mt-4 rounded-xl bg-[var(--bad-bg)] text-[var(--bad-ink)] px-3 py-2 text-center font-semibold">{t('Účet byl vrácen')}</p>}
      <p className="mt-5 flex justify-between gap-3 text-sm text-black/65 tabular-nums">
        <span>{u.cislo != null ? `${t('Účtenka č.')} ${u.cislo}` : t('Účtenka')}</span>
        <span>{u.zaplaceno ? `${fmtDatum(u.zaplaceno, { jazyk, styl: 'cislo' })} ${fmtCas(u.zaplaceno, { jazyk })}` : ''}</span>
      </p>
      <ul className="mt-3 divide-y divide-black/10 border-y border-black/10">
        {u.polozky.map((p, i) => (
          <li key={i} className="py-2.5 flex justify-between gap-4">
            <div className="min-w-0">
              <p className="font-medium text-pretty">{p.mnozstvi !== 1 ? `${p.mnozstvi}× ` : ''}{p.nazev}</p>
              {p.priplatky.length > 0 && <p className="text-sm text-black/60 text-pretty">+ {p.priplatky.join(', ')}</p>}
              {p.poznamka && <p className="text-sm text-black/60 italic text-pretty">„{p.poznamka}“</p>}
            </div>
            <p className="font-medium tabular-nums shrink-0">{cena(p.celkem)}</p>
          </li>
        ))}
      </ul>
      <dl className="mt-3 space-y-1 text-sm tabular-nums">
        {(u.sleva > 0 || u.zaokrouhleni !== 0 || u.spropitne > 0) && <div className="flex justify-between"><dt className="text-black/65">{t('Mezisoučet')}</dt><dd>{cena(u.mezisoucet)}</dd></div>}
        {u.sleva > 0 && <div className="flex justify-between"><dt className="text-black/65">{t('Sleva')}</dt><dd>−{cena(u.sleva)}</dd></div>}
        {u.zaokrouhleni !== 0 && <div className="flex justify-between"><dt className="text-black/65">{t('Zaokrouhlení')}</dt><dd>{cena(u.zaokrouhleni)}</dd></div>}
        {u.spropitne > 0 && <div className="flex justify-between"><dt className="text-black/65">{t('Dýško')}</dt><dd>{cena(u.spropitne)}</dd></div>}
        <div className="flex justify-between items-baseline pt-2 text-lg font-bold"><dt>{t('Celkem')}</dt><dd className="text-2xl">{cena(u.celkem)}</dd></div>
        {platby.length === 1 && <div className="flex justify-between"><dt className="text-black/65">{t('Způsob platby')}</dt><dd>{platby[0].nazev}</dd></div>}
        {platby.length > 1 && platby.map(x => <div key={x.nazev} className="flex justify-between"><dt className="text-black/65">{x.nazev}</dt><dd>{cena(x.castka)}</dd></div>)}
      </dl>
      {u.dph ? (
        <table className="mt-4 w-full text-sm tabular-nums">
          <thead><tr className="text-black/65 text-left"><th className="font-medium py-1">{t('Sazba DPH')}</th><th className="font-medium text-right">{t('Základ')}</th><th className="font-medium text-right">{t('DPH')}</th><th className="font-medium text-right">{t('Celkem')}</th></tr></thead>
          <tbody>{u.dph.map(r => <tr key={r.sazba}><td className="py-0.5">{r.sazba} %</td><td className="text-right">{cena(r.zaklad)}</td><td className="text-right">{cena(r.dph)}</td><td className="text-right">{cena(r.celkem)}</td></tr>)}</tbody>
        </table>
      ) : (
        <p className="mt-4 text-sm text-black/65 text-center">{t('Neplátce DPH')}</p>
      )}
      {u.eet?.pok && (
        <p className="mt-4 text-sm text-black/65 text-center text-pretty">
          {u.eet.test ? t('EET: zkušební režim, tržba není evidovaná ostře') : t('EET: tržba je evidovaná')}
          <span className="block font-mono text-xs [overflow-wrap:anywhere]">{u.eet.pok}</span>
        </p>
      )}
      {u.paticka && <p className="mt-5 text-center text-sm text-black/70 text-pretty">{u.paticka}</p>}
    </article>
  );
}

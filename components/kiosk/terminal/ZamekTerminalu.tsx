'use client';

// Zámek Terminálu na telefonu (docs/TERMINAL.md, F9): dlaždice v aplikaci nikdy nemizí, mimo směnu nebo s vypnutým
// Terminálem ale stránka řekne proč a nabídne cestu dál. Rozmazané pozadí je nakreslený plán stolů bez dat — zamčený
// člověk nesmí ani v náhledu stahovat účty podniku a prázdný tablet pod rozmazáním nebyl k poznání.
import Link from 'next/link';
import { Icon } from '../../Icons';
import { useT } from '@/lib/i18n/client';
import type { DuvodNesmi } from '@/lib/terminalMobilPravidla';

/**
 * Odkaz „zpátky do aplikace“. V ukázce (/demo) vede zpět do ukázky a načte ji celou: skutečná aplikace je za
 * přihlášením a návštěvník ukázky by skončil na /login (D1).
 */
export function OdkazDomu({ href, children, ...rest }: { href: string; children: React.ReactNode } & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  if (href.startsWith('/demo')) return <a href={href} {...rest}>{children}</a>;
  return <Link href={href} prefetch={false} {...rest}>{children}</Link>;
}

/** Vzor dlaždic v pozadí: o = obsazený stůl, w = čeká na odeslání, v = volný. */
const VZOR = ['o', 'v', 'o', 'w', 'v', 'o', 'o', 'v', 'w', 'o', 'v', 'o'] as const;
const PLOCHA = { o: 'bg-[var(--surface)] border-2 border-[#16181A]', w: 'bg-[var(--wait-bg)] border-[3px] border-[var(--wait-ink)]', v: 'border-2 border-dashed border-[#7B817E]' };

function PozadiPlanu() {
  return (
    <div aria-hidden className="absolute inset-0 p-4 pt-16 blur-[7px] scale-105 pointer-events-none select-none">
      <div className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(164px,1fr))]">
        {VZOR.map((v, i) => (
          <div key={i} className={`h-[116px] rounded-[var(--r-lg)] p-3 space-y-2.5 ${PLOCHA[v]}`}>
            <div className="h-5 w-1/3 rounded-full bg-black/70" />
            {v !== 'v' && <><div className="h-5 w-3/5 rounded-full bg-black/70" /><div className="h-3 w-2/5 rounded-full bg-black/30" /></>}
          </div>
        ))}
      </div>
      <div className="chrom-inkoust absolute inset-x-4 bottom-4 h-16 rounded-full" />
    </div>
  );
}

function Karta({ duvod, domu }: { duvod: DuvodNesmi; domu: string }) {
  const t = useT('kiosk');
  const mimo = duvod === 'mimo-smenu';
  return (
    <div className="card w-full max-w-md p-6 sm:p-8 text-center">
      <div className="mx-auto mb-4 h-14 w-14 rounded-full bg-black/[0.05] grid place-items-center"><Icon name="lock" size={24} /></div>
      <h1 className="t-page text-balance">{mimo ? t('Nejsi na směně') : t('Terminál není zapnutý')}</h1>
      <p className="mt-2 text-black/65 text-pretty">{mimo
        ? t('Terminál se odemkne, jakmile si píchneš příchod. Účty a stoly na tebe počkají.')
        : t('Podnik teď přes Terminál neprodává. Zapíná ho vedení v Nastavení → Pokladna.')}</p>
      <OdkazDomu href={domu} className="btn btn-primary mt-6 w-full h-[52px] rounded-full inline-flex items-center justify-center font-semibold">
        {domu.startsWith('/employer') ? t('Zpátky na přehled') : t('Zpátky na směny')}
      </OdkazDomu>
    </div>
  );
}

/** Celá stránka se zámkem (vstup na /employee/terminal a /employer/terminal). */
export default function ZamekTerminalu({ duvod, domu }: { duvod: DuvodNesmi; domu: string }) {
  return (
    <main className="min-h-[100dvh] relative overflow-hidden">
      <PozadiPlanu />
      <div className="absolute inset-0 bg-black/30" aria-hidden />
      <div className="relative min-h-[100dvh] flex items-center justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"><Karta duvod={duvod} domu={domu} /></div>
    </main>
  );
}

/** Směna skončila s otevřeným Terminálem (odchod z tabletu nebo z Píchaček): stejná karta místo zamčeného tabletu. */
export function MimoSmenuNaMobilu({ domu }: { domu: string }) {
  return <div className="flex-1 flex items-center justify-center py-6"><Karta duvod="mimo-smenu" domu={domu} /></div>;
}

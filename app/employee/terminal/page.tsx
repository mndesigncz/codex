// Terminál z mobilu zaměstnance (kolo 5): kdo je právě na směně, může vzít svůj telefon a přihlásit se
// do stejného Terminálu jako tablet podniku — sdílí stejné stoly a účty (lib/terminalStore.ts
// synchronizuje přes týmové ID, žádný nový mechanismus netřeba). Rozhodnutí dělá lib/terminalMobil.ts.
//
// Mimo směnu / s vypnutým Terminálem jako zdrojem tržeb se nepřesměruje potichu — zámek s rozmazaným
// náhledem Terminálu v pozadí řekne přesně proč, ať si člověk neláme hlavu, kde udělal chybu.

import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { authOptions } from '@/lib/auth';
import { smiNaTerminalMobil, type DuvodNesmi } from '@/lib/terminalMobil';
import KioskApp from '@/components/kiosk/KioskApp';
import { CurrencyProvider } from '@/components/CurrencyProvider';
import { PlanProvider } from '@/components/Pro';
import { Icon } from '@/components/Icons';

export const metadata: Metadata = { title: 'Terminál', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const ZPRAVA: Record<DuvodNesmi, { nadpis: string; text: string }> = {
  'mimo-smenu': {
    nadpis: 'Nejsi na směně',
    text: 'Terminál z mobilu jde otevřít jen v době, kdy jsi odpíchnutý na směnu. Zkus to znovu po příchodu.',
  },
  'terminal-vypnuty': {
    nadpis: 'Terminál není zapnutý',
    text: 'Podnik nemá Terminál zapnutý jako zdroj tržeb, takže mobil se nemá k čemu připojit.',
  },
};

export default async function EmployeeTerminalPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/login');
  const u = session.user as { id?: string; name?: string; role?: string; avatar?: string; teamId?: number | null };
  if (u.role !== 'employee') redirect('/employee/shifts');

  const meId = parseInt(String(u.id), 10);
  const vysledek = await smiNaTerminalMobil(meId, u.teamId ?? null);

  if (!vysledek.ok) {
    const z = ZPRAVA[vysledek.duvod];
    return (
      <main className="min-h-[100dvh] relative overflow-hidden">
        {/* Rozmazaný náhled Terminálu v pozadí — tlačítko v hotbaru nemizí, jen se zamkne a řekne proč. */}
        <div aria-hidden inert className="absolute inset-0 blur-md scale-105 opacity-60 pointer-events-none select-none">
          <CurrencyProvider>
            <PlanProvider>
              <KioskApp user={{ id: 0, name: u.name ?? 'Terminál', role: 'employee', avatar: u.avatar ?? '📱' }} mobile />
            </PlanProvider>
          </CurrencyProvider>
        </div>
        <div className="absolute inset-0 bg-black/40" aria-hidden />
        <div className="relative min-h-[100dvh] flex items-center justify-center p-6">
          <div className="card max-w-md w-full p-8 text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-black/5">
              <Icon name="lock" size={22} />
            </div>
            <h1 className="t-page">{z.nadpis}</h1>
            <p className="t-meta mt-2.5 text-pretty">{z.text}</p>
            <a href="/employee/shifts" className="btn btn-primary mt-6 inline-flex">Zpátky na směny</a>
          </div>
        </div>
      </main>
    );
  }

  return (
    <CurrencyProvider>
      <PlanProvider>
        <KioskApp user={{ id: meId, name: u.name ?? 'Terminál', role: 'employee', avatar: u.avatar ?? '📱' }} mobile smiProdavat />
      </PlanProvider>
    </CurrencyProvider>
  );
}

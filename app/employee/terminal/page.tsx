// Terminál z mobilu zaměstnance (kolo 4): kdo je právě na směně a smí prodávat, může vzít svůj telefon
// a přihlásit se do stejného Terminálu jako tablet podniku — sdílí stejné stoly a účty (lib/terminalStore.ts
// synchronizuje přes týmové ID, žádný nový mechanismus netřeba). Rozhodnutí dělá lib/terminalMobil.ts.
//
// Mimo směnu / bez oprávnění / s vypnutým Terminálem jako zdrojem tržeb se nepřesměruje potichu — řekne se
// přesně proč, ať si člověk neláme hlavu, kde udělal chybu.

import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { authOptions } from '@/lib/auth';
import { zamestnanecSmiNaTerminal, type DuvodNesmi } from '@/lib/terminalMobil';
import KioskApp from '@/components/kiosk/KioskApp';
import { CurrencyProvider } from '@/components/CurrencyProvider';
import { PlanProvider } from '@/components/Pro';

export const metadata: Metadata = { title: 'Terminál', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const ZPRAVA: Record<DuvodNesmi, { nadpis: string; text: string }> = {
  'mimo-smenu': {
    nadpis: 'Nejsi na směně',
    text: 'Terminál z mobilu jde otevřít jen v době, kdy jsi odpíchnutý na směnu. Zkus to znovu po příchodu.',
  },
  'bez-opravneni': {
    nadpis: 'Nemáš oprávnění k prodeji',
    text: 'Terminál z mobilu je jen pro lidi s oprávněním prodávat na Terminálu. O přidání oprávnění požádej vedoucího.',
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
  const vysledek = await zamestnanecSmiNaTerminal(meId, u.teamId ?? null);

  if (!vysledek.ok) {
    const z = ZPRAVA[vysledek.duvod];
    return (
      <main className="min-h-[100dvh] flex items-center justify-center p-6">
        <div className="card max-w-md w-full p-8">
          <h1 className="t-page">{z.nadpis}</h1>
          <p className="t-meta mt-2.5 text-pretty">{z.text}</p>
          <a href="/employee/shifts" className="btn btn-primary mt-6 inline-flex">Zpátky na směny</a>
        </div>
      </main>
    );
  }

  return (
    <CurrencyProvider>
      <PlanProvider>
        <KioskApp user={{ id: meId, name: u.name ?? 'Terminál', role: 'employee', avatar: u.avatar ?? '📱' }} mobile />
      </PlanProvider>
    </CurrencyProvider>
  );
}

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
import { smiNaTerminalMobil } from '@/lib/terminalMobil';
import KioskApp from '@/components/kiosk/KioskApp';
import ZamekTerminalu from '@/components/kiosk/terminal/ZamekTerminalu';
import { CurrencyProvider } from '@/components/CurrencyProvider';
import { PlanProvider } from '@/components/Pro';

export const metadata: Metadata = { title: 'Terminál', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function EmployeeTerminalPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/login');
  const u = session.user as { id?: string; name?: string; role?: string; avatar?: string; teamId?: number | null };
  if (u.role !== 'employee') redirect('/employee/shifts');

  const meId = parseInt(String(u.id), 10);
  const vysledek = await smiNaTerminalMobil(meId, u.teamId ?? null);

  if (!vysledek.ok) return <ZamekTerminalu duvod={vysledek.duvod} domu="/employee/shifts" />;

  return (
    <CurrencyProvider>
      <PlanProvider>
        <KioskApp user={{ id: meId, name: u.name ?? 'Terminál', role: 'employee', avatar: u.avatar ?? '📱' }} mobile smiProdavat />
      </PlanProvider>
    </CurrencyProvider>
  );
}

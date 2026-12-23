// Terminál z mobilu vedení (kolo 6, Martin 2026-12-23): stejný nárok a stejný zámek jako u
// zaměstnance (app/employee/terminal/page.tsx) — dlaždice v navigaci vedení dřív chyběla úplně,
// takže majitel Terminál z vlastního mobilu nikdy neviděl, ani na směně. Rozhodnutí dělá
// lib/terminalMobil.ts (role-neutrální), stejná pravidla pro oba.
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

export default async function EmployerTerminalPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/login');
  const u = session.user as { id?: string; name?: string; role?: string; avatar?: string; teamId?: number | null };
  if (u.role !== 'employer') redirect('/employer/overview');

  const meId = parseInt(String(u.id), 10);
  const vysledek = await smiNaTerminalMobil(meId, u.teamId ?? null);

  if (!vysledek.ok) return <ZamekTerminalu duvod={vysledek.duvod} domu="/employer/overview" />;

  return (
    <CurrencyProvider>
      <PlanProvider>
        <KioskApp user={{ id: meId, name: u.name ?? 'Terminál', role: 'employer', avatar: u.avatar ?? '📱' }} mobile smiProdavat />
      </PlanProvider>
    </CurrencyProvider>
  );
}

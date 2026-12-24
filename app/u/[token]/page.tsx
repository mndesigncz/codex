// Veřejná účtenka z Terminálu (Managero): bez přihlášení, světlá a tisknutelná. Odkaz je v QR kódu
// na tabletu; přístup má jen ten, kdo zná token (32 náhodných znaků). Stránka kreslí stejná data jako
// GET /api/u/<token> — čte je přímo z databáze, ne přes vlastní API.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { verejnaUctenka } from '@/lib/terminalUctyDb';
import { UctenkaView, type VerejnaUctenkaData } from '@/components/terminal/UctenkaView';
import { TiskTlacitko } from './TiskTlacitko';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Účtenka',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function Uctenka(props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params;
  let u: VerejnaUctenkaData | null = null;
  try { u = await verejnaUctenka(token) as VerejnaUctenkaData | null; } catch { u = null; }
  if (!u) notFound();
  return (
    <main className="min-h-[100dvh] bg-[#F6F7F3] px-4 py-8 sm:py-12 print:bg-white print:p-0" style={{ colorScheme: 'light' }}>
      <UctenkaView u={u} />
      <div className="mt-6 flex justify-center print:hidden"><TiskTlacitko u={u} /></div>
    </main>
  );
}

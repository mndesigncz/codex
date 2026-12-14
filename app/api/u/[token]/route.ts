// Veřejná účtenka z Terminálu. Bez přihlášení; přístup má jen ten, kdo zná token (32 náhodných znaků z QR kódu
// na obrazovce nebo z e-mailu). Vrací jen to, co patří na účtenku: podnik, položky, součty, DPH u plátce;
// žádná jména obsluhy ani hosta, žádná id.
import { NextResponse } from 'next/server';
import { verejnaUctenka } from '@/lib/terminalUctyDb';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const u = await verejnaUctenka((await params).token);
  if (!u) return NextResponse.json({ error: 'Účtenka nenalezena.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return NextResponse.json({ receipt: u }, { headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' } });
}

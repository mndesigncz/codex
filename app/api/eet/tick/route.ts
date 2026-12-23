// EET 2.0: tik z otevřené aplikace (terminál, vedení). Cron běží jen po 3 hodinách (docs/EET2.md),
// jenže zákon chce odeslat tržbu bez prodlení po odpadnutí výpadku (nejpozději do 48 h), takže doháněcí
// běh volá i otevřené okno Terminálu (stejný princip jako /api/pos/tick). Bere jen záznamy podniku,
// kterým vypršel odklad; souběžné běhy si je zamykají, takže se nic neposílá dvakrát.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { odesliCekajici } from '@/lib/eet2/fronta';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET() {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  try {
    const r = await odesliCekajici(c.teamId, { limit: 10, rozpocetMs: 20_000 });
    return NextResponse.json({ ok: true, ...r });
  } catch {
    return NextResponse.json({ ok: false, error: 'Odeslání tržeb se nepodařilo.' }, { status: 502 });
  }
}

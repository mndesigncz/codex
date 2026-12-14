// EET 2.0: stav odesílání pro rozhraní (terminal.nastavit): počet čekajících, stáří nejstarší,
// poslední chyba, prostředí (playground / ostrý provoz), platnost certifikátu a poplach (> 40 h).
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { nastaveniTerminalu } from '@/lib/terminalUctyDb';
import { stavEet } from '@/lib/eet2/fronta';
import { eetRozhodnuti } from '@/lib/terminalPravidla';

export const dynamic = 'force-dynamic';

export async function GET() {
  const c = await pozaduj('terminal.nastavit');
  if (jeOdpoved(c)) return c;
  const [stav, n] = await Promise.all([stavEet(c.teamId), nastaveniTerminalu(c.teamId)]);
  // EET je volitelné: `aktivni` = zapnuté + certifikát + ID provozovny + ID pokladny; `nastaveni` = stav jednotlivých kroků.
  const { aktivni, nastaveni } = eetRozhodnuti({ zapnuto: n.eetEnabled, certifikat: !!stav.certifikat, provozovna: n.eetProvozovna, pokladna: n.eetPokladna });
  return NextResponse.json({ zapnuto: n.eetEnabled, provozovna: n.eetProvozovna, pokladna: n.eetPokladna, aktivni, nastaveni, ...stav });
}

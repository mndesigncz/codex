// Terminál: odškrtnutí bonu na stanici.
//   PATCH { done: boolean }  → { bon }   true = hotovo, false = vrátit do fronty; opakování nic nemění. Oprávnění `terminal.stanice`.
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { oznacBon } from '@/lib/terminalBony';
import { teloJson, jednajici, odpoved } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozaduj('terminal.stanice');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const b = await teloJson(req);
  if (typeof b.done !== 'boolean') return NextResponse.json({ error: 'Chybí stav bonu (done).' }, { status: 400 });
  const r = await oznacBon(c.teamId, await jednajici(c, req, b.actingAs), Number((await params).id), b.done);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bon: r.bon });
}

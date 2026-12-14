// Terminál: přidání položky na účet.
//   POST { uid, menuItemId, variantId?, modifierIds?, qty?, note? }
// Cena, název a DPH se berou z databáze (menu, varianta, příplatky) — klient cenu neposílá a kdyby poslal, ignoruje se.
// Stejné uid vrátí účet beze změny (`duplicate: true`).
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { pridejPolozku } from '@/lib/terminalUctyDb';
import { teloJson, jednajici, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozaduj('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const ref = refZAdresy((await params).id);
  if (!ref) return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  const b = await teloJson(req);
  const r = await pridejPolozku(c.teamId, await jednajici(c, req, b.actingAs), ref, { ...b, source: 'terminal' });
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill, duplicate: r.duplicate }, { status: r.duplicate ? 200 : 201 });
}

// Terminál: jeden účet. `[id]` je číslo účtu, nebo uid (účet založený offline).
//   GET → { bill, receiptUrl }   (receiptUrl jen u zaplaceného účtu)
//   PATCH { name?, tableId?, note?, customerId?, discountPct?, discountAmount?, void?, reason? }
//     sleva: terminal.sleva, storno celého účtu (void + reason): terminal.storno — rozhoduje role jednající osoby (tablet: odpíchnutý člověk)
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { nactiUcet, upravUcet } from '@/lib/terminalUctyDb';
import { teloJson, kdoJedna, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const ref = refZAdresy((await params).id);
  const bill = ref ? await nactiUcet(c.teamId, ref) : null;
  if (!bill) return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  return NextResponse.json({ bill, receiptUrl: bill.receiptToken ? `/u/${bill.receiptToken}` : null });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const ref = refZAdresy((await params).id);
  if (!ref) return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  const b = await teloJson(req);
  const kdo = await kdoJedna(c, req, b.actingAs, b.schvaleni);
  const r = await upravUcet(c.teamId, kdo.user, ref, b, kdo.prava);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill });
}

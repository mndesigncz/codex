// Terminál: úprava a storno položky. `[itemId]` je číslo položky, nebo uid.
//   PATCH  { qty?, note?, discountPct?, void?, reason? }   qty celé 1–99; SNÍŽENÍ qty je storno (terminal.storno + reason); sleva: terminal.sleva
//   DELETE ?reason=…                      storno s důvodem: terminal.storno (po zaplacení jen vrácení účtu);
//                                         položku přidanou před méně než 2 minutami smí odebrat i obsluha bez storna (oprava překlepu)
import { NextResponse } from 'next/server';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { upravPolozku } from '@/lib/terminalUctyDb';
import { teloJson, kdoJedna, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const c = await pozaduj('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const p = await params;
  const ref = refZAdresy(p.id), pol = refZAdresy(p.itemId);
  if (!ref || !pol) return NextResponse.json({ error: 'Položka nenalezena.' }, { status: 404 });
  const b = await teloJson(req);
  // Storno jde i přes PATCH { void: true, reason } (offline fronta), stejná oprávnění jako DELETE.
  const kdo = await kdoJedna(c, req, b.actingAs);
  const r = await upravPolozku(c.teamId, kdo.user, ref, pol, b, kdo.prava);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const c = await pozaduj('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const p = await params;
  const ref = refZAdresy(p.id), pol = refZAdresy(p.itemId);
  if (!ref || !pol) return NextResponse.json({ error: 'Položka nenalezena.' }, { status: 404 });
  const reason = new URL(req.url).searchParams.get('reason') ?? (await teloJson(req)).reason;
  const kdo = await kdoJedna(c, req);
  const r = await upravPolozku(c.teamId, kdo.user, ref, pol, { void: true, reason }, kdo.prava);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill });
}

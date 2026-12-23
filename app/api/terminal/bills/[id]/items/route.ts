// Terminál: přidání položky na účet.
//   POST { uid, menuItemId, variantId?, modifierIds?, qty?, note? }
//   POST { uid, custom: { name, price, sectionId? }, qty?, note?, saveToMenu?, sectionId? }   volná položka (product_id `x:volna`); saveToMenu chce menu.upravit
// Cena, název a DPH se berou z databáze (menu, varianta, příplatky) — klient cenu neposílá a kdyby poslal, ignoruje se.
// Stejné uid vrátí účet beze změny (`duplicate: true`).
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { pridejPolozku } from '@/lib/terminalUctyDb';
import { teloJson, jednajici, smiUpravitMenu, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const ref = refZAdresy((await params).id);
  if (!ref) return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  const b = await teloJson(req);
  const user = await jednajici(c, req, b.actingAs);
  const r = await pridejPolozku(c.teamId, user, ref, { ...b, source: 'terminal', smiDoMenu: b.saveToMenu === true ? await smiUpravitMenu(c, user) : false });
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill, duplicate: r.duplicate }, { status: r.duplicate ? 200 : 201 });
}

// Terminál: zaplacení účtu.
//   POST { method: 'cash'|'qr'|'mixed', qr?, cash?, tendered?, tip?, customerId? }
// Jedna transakce: účet → zaplacen, souvislé číslo účtenky, zápis do zrcadla pokladny (pos_bills, pos_bill_items).
// Před platbou se neodeslané položky samy odešlou na stanice (N18). Potom věrnost (host na účtu) a odpis skladu. Opakované zaplacení vrátí hotovou účtenku (`alreadyPaid: true`).
// Hotovost se zaokrouhluje na celé koruny podle nastavení podniku, QR a spropitné ne.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { zaplatUcet } from '@/lib/terminalUctyDb';
import { odesliPredPlatbou } from '@/lib/terminalBony';
import { teloJson, jednajici, odpoved, refZAdresy, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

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
  const kdo = await jednajici(c, req, b.actingAs);
  // N18: co ještě nešlo na bar nebo do kuchyně, odejde samo s platbou (bon vznikne), bez okna navíc.
  await odesliPredPlatbou(c.teamId, kdo, ref);
  const r = await zaplatUcet(c.teamId, kdo, ref, b);
  if (!r.ok) return odpoved(r);
  return NextResponse.json({ bill: r.bill, alreadyPaid: r.alreadyPaid, change: r.change, receiptUrl: r.receiptUrl, loyalty: r.loyalty, eet: r.eet });
}

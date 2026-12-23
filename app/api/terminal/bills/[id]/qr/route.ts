// Terminál: QR Platba (SPAYD) k účtu.
//   GET ?qr=<částka QR při smíšené platbě>&tip=<spropitné>&amount=<celková částka v QR včetně dýška>&format=svg|json
//   amount (F3, dýško přepsáním částky): QR se vygeneruje na tuto částku; dýško = amount − QR část účtu (amount menší než k úhradě → 400)
//   svg (výchozí): obrázek QR kódu; json: { spayd, amount, vs, message, svg } — z řetězce SPAYD si tablet umí QR nakreslit i offline.
// VS = číslo účtu v Terminálu (číslo účtenky se přidělí až při zaplacení). Bez IBAN v nastavení vrací 409.
import { NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { nactiUcet, nastaveniTerminalu } from '@/lib/terminalUctyDb';
import { refZAdresy } from '@/lib/terminalRoute';
import { sestavSpayd, ibanZVstupu } from '@/lib/spayd';
import { spocitejUhradu, spropitneZPrijate } from '@/lib/terminalUcet';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const ref = refZAdresy((await params).id);
  const n = await nastaveniTerminalu(c.teamId);
  const bill = ref ? await nactiUcet(c.teamId, ref, n) : null;
  if (!bill) return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  if (bill.status !== 'open') return NextResponse.json({ error: 'Účet už není otevřený.' }, { status: 409 });
  const iban = ibanZVstupu(n.payIban);
  if (!iban) return NextResponse.json({ error: 'Chybí účet pro QR Platbu. Doplň IBAN v nastavení Terminálu.', code: 'iban_missing' }, { status: 409 });

  const sp = new URL(req.url).searchParams;
  const qrQuery = sp.get('qr');
  let tip = Number(sp.get('tip') ?? 0) || 0;
  if (!(tip >= 0 && tip <= 10_000_000) || (qrQuery && !(Number(qrQuery) >= 0 && Number(qrQuery) <= 10_000_000))) return NextResponse.json({ error: 'Částka není platná.' }, { status: 400 });
  let uh = spocitejUhradu({ total: bill.summary.total, method: qrQuery ? 'mixed' : 'qr', qr: qrQuery ? Number(qrQuery) : null, tip, rezim: n.cashRounding });
  let castkaQr = uh.qrCelkem;
  const amountQuery = sp.get('amount');
  if (amountQuery != null && amountQuery !== '' && uh.ok) {
    const amount = Number(amountQuery);
    if (!(amount >= 0 && amount <= 10_000_000)) return NextResponse.json({ error: 'Částka není platná.' }, { status: 400 });
    const t = spropitneZPrijate(uh.qr, amount);
    if (!t.ok) return NextResponse.json({ error: t.error }, { status: 400 });
    tip = t.tip;
    // Smíšená platba: dýško se účtuje v hotovosti, ale host zaplatil QR právě `amount`.
    if (qrQuery) castkaQr = amount;
    else { uh = spocitejUhradu({ total: bill.summary.total, method: 'qr', qr: null, tip, rezim: n.cashRounding }); castkaQr = uh.qrCelkem; }
  }
  if (!uh.ok || !(uh.qrCelkem > 0)) return NextResponse.json({ error: uh.error ?? 'Účet nemá co platit.' }, { status: uh.ok ? 400 : 400 });
  const zprava = `UCET ${bill.id}`;
  let spayd: string;
  try { spayd = sestavSpayd({ iban, castka: castkaQr, vs: bill.id, zprava, prijemce: n.payAccountName || n.nazev, mena: n.mena }); }
  catch (e) { return NextResponse.json({ error: e instanceof Error && e.message ? e.message : 'QR Platbu se nepodařilo sestavit.' }, { status: 400 }); }
  const svg = await QRCode.toString(spayd, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  if (sp.get('format') === 'json') return NextResponse.json({ spayd, amount: castkaQr, vs: String(bill.id), message: zprava, svg });
  return new NextResponse(svg, { headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' } });
}

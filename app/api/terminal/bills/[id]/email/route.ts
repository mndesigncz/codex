// Terminál: účtenka e-mailem hostovi — terminal.prodavat.
//   POST { email, actingAs? } → { sent: true, to: 'j•••@domena.cz' }
// E-mail jde v jazyce podniku přes lib/email.ts (Resend) s odkazem na veřejnou účtenku `/u/<token>` a shrnutím.
// Adresa hosta se k účtu NEUKLÁDÁ: předá se odesílací službě a zahodí; v auditu je jen zamaskovaná.
// Ochrana proti zneužití: nejvýš 3 odeslání na účtenku za den a 60 za hodinu na podnik (lib/rateLimit.ts);
// počítají se jen e-maily, které opravdu odešly (nepovedený pokus se do limitu vrací, N78).
// Bez nastaveného odesílání (chybí klíč) vrací 503 s jasnou větou, nikdy „odesláno“.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { uctenkaProEmail } from '@/lib/terminalUctyDb';
import { teloJson, jednajici, refZAdresy } from '@/lib/terminalRoute';
import { emailHosta, emailUctenky, maskujEmail, LIMIT_NA_UCET, LIMIT_NA_PODNIK } from '@/lib/terminalEmail';
import { sendUctenkaEmail, odkazovyZaklad } from '@/lib/email';
import { hit, vrat } from '@/lib/rateLimit';
import { audit } from '@/lib/audit';
import { getT } from '@/lib/i18n/server';
import { jazykPodniku } from '@/lib/i18n/jazykPozadavku';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const ref = refZAdresy((await params).id);
  if (!ref) return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  const b = await teloJson(req);
  const komu = emailHosta(b.email);
  if (!komu) return NextResponse.json({ error: 'Zadej platnou e-mailovou adresu.' }, { status: 400 });
  const u = await uctenkaProEmail(c.teamId, ref);
  if (u === 'nenalezen') return NextResponse.json({ error: 'Účet nenalezen.' }, { status: 404 });
  if (!u) return NextResponse.json({ error: 'Účtenku jde poslat až po zaplacení účtu.' }, { status: 409 });
  // Bez klíče odesílací služby se nic neodešle. Říct to hned, ještě než se spotřebuje pokus z limitu.
  if (!process.env.RESEND_API_KEY) {
    return NextResponse.json({ error: 'Odesílání e-mailů není nastavené. Ukaž hostovi QR kód účtenky.', code: 'email_off' }, { status: 503 });
  }
  const naUcet = await hit(`uct-mail:b:${c.teamId}:${u.id}`, LIMIT_NA_UCET.max, LIMIT_NA_UCET.oknoSec);
  if (!naUcet.ok) return NextResponse.json({ error: 'Tahle účtenka se dnes už poslala třikrát. Ukaž hostovi QR kód účtenky.', code: 'limit', retryAfter: naUcet.retryAfter }, { status: 429 });
  const klicUctu = `uct-mail:b:${c.teamId}:${u.id}`, klicPodniku = `uct-mail:t:${c.teamId}`;
  const naPodnik = await hit(klicPodniku, LIMIT_NA_PODNIK.max, LIMIT_NA_PODNIK.oknoSec);
  // N78: pokus, který nic neodeslal, se do limitu účtenky nepočítá — ani když narazí limit podniku.
  if (!naPodnik.ok) await vrat(klicUctu);
  if (!naPodnik.ok) return NextResponse.json({ error: 'Podnik poslal za poslední hodinu příliš mnoho účtenek. Zkus to později, nebo ukaž hostovi QR kód.', code: 'limit', retryAfter: naPodnik.retryAfter }, { status: 429 });

  const jazyk = await jazykPodniku(c.teamId);
  const t = await getT(['kiosk'], jazyk);
  const obsah = emailUctenky(u.uctenka, { odkaz: `${odkazovyZaklad()}${u.cesta}`, t, jazyk });
  const r = await sendUctenkaEmail(komu, u.uctenka.podnik.nazev, obsah);
  const kdo = await jednajici(c, req, b.actingAs);
  const maska = maskujEmail(komu);
  await audit(c.teamId, kdo, 'terminal.uctenka_email', 'terminal', u.id, `účtenka č. ${u.uctenka.cislo ?? '—'} na ${maska}${r.sent ? '' : ' — neodesláno'}`);
  // N78: nepovedené odeslání limit nespotřebuje (dřív tři chyby služby = „dnes už třikrát posláno", a neodešlo nic).
  if (!r.sent) await Promise.all([vrat(klicUctu), vrat(klicPodniku)]);
  if (!r.sent) return NextResponse.json({ error: 'E-mail se nepodařilo odeslat. Zkus to znovu, nebo ukaž hostovi QR kód účtenky.', code: 'send_failed' }, { status: 502 });
  return NextResponse.json({ sent: true, to: maska });
}

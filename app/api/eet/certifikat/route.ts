// EET 2.0: certifikát pokladny podniku (terminal.nastavit).
//   GET     → stav certifikátu bez tajemství (EIČ, platnost, prostředí) nebo null
//   POST    multipart: file (.p12) + password → ověří, že se dá načíst, vytáhne EIČ a platnost, uloží zašifrovaně
//   DELETE  → smaže certifikát (neodeslané tržby zůstávají ve frontě a čekají na nový)
// Soubor ani heslo se nikdy nevracejí ani nelogují.
import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { audit } from '@/lib/audit';
import { nactiP12, ChybaCertifikatu } from '@/lib/eet2/podpis';
import { zasifrujCertifikat, zneplatniCertifikat, stavEet } from '@/lib/eet2/fronta';

export const dynamic = 'force-dynamic';
const sql = neon(process.env.DATABASE_URL!);
const MAX_BAJTU = 64 * 1024; // .p12 z CA EET má kolem 6 kB

export async function GET() {
  const c = await pozaduj('terminal.nastavit');
  if (jeOdpoved(c)) return c;
  const s = await stavEet(c.teamId);
  return NextResponse.json({ certifikat: s.certifikat, prostredi: s.prostredi });
}

export async function POST(req: Request) {
  const c = await pozaduj('terminal.nastavit');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const form = await req.formData().catch(() => null);
  const soubor = form?.get('file'), heslo = form?.get('password');
  if (!soubor || typeof soubor === 'string') return NextResponse.json({ error: 'Chybí soubor certifikátu (.p12).' }, { status: 400 });
  if (typeof heslo !== 'string' || !heslo) return NextResponse.json({ error: 'Chybí heslo k certifikátu.' }, { status: 400 });
  const f = soubor as File;
  if (f.size > MAX_BAJTU) return NextResponse.json({ error: 'Soubor je příliš velký, certifikát má kolem 6 kB.' }, { status: 413 });
  const bajty = Buffer.from(await f.arrayBuffer());

  let cert;
  try { cert = nactiP12(bajty, heslo); }
  catch (e) {
    // Věty jsou tady, ne v knihovně: slovník serverových hlášek (locales/*/api.json) je hledá v routách.
    if (e instanceof ChybaCertifikatu && e.kod === 'heslo') return NextResponse.json({ error: 'Heslo k certifikátu nesedí.' }, { status: 400 });
    if (e instanceof ChybaCertifikatu && e.kod === 'bez_klice') return NextResponse.json({ error: 'V souboru chybí soukromý klíč RSA.' }, { status: 400 });
    if (e instanceof ChybaCertifikatu && e.kod === 'bez_certifikatu') return NextResponse.json({ error: 'V souboru chybí certifikát k soukromému klíči.' }, { status: 400 });
    return NextResponse.json({ error: 'Soubor není platný PKCS#12.' }, { status: 400 });
  }
  if (!cert.eic) return NextResponse.json({ error: 'Certifikát nemá v názvu (CN) evidenční identifikační číslo (EIČ) ve tvaru CZ a číslic.' }, { status: 400 });
  if (cert.platiDo.getTime() <= Date.now()) return NextResponse.json({ error: 'Certifikát už je prošlý.' }, { status: 400 });
  const sifra = zasifrujCertifikat(bajty, heslo);
  if (!sifra) return NextResponse.json({ error: 'Certifikát nejde bezpečně uložit (na serveru chybí šifrovací klíč).' }, { status: 503 });

  const prostredi = cert.playground ? 'playground' : 'production';
  await sql`
    INSERT INTO eet_certificates (team_id, p12, password, eic, valid_to, prostredi, uploaded_by, uploaded_at)
    VALUES (${c.teamId}, ${sifra.p12Hex}::bytea, ${sifra.heslo}, ${cert.eic}, ${cert.platiDo.toISOString()}, ${prostredi}, ${c.meId}, NOW())
    ON CONFLICT (team_id) DO UPDATE SET p12 = EXCLUDED.p12, password = EXCLUDED.password, eic = EXCLUDED.eic,
      valid_to = EXCLUDED.valid_to, prostredi = EXCLUDED.prostredi, uploaded_by = EXCLUDED.uploaded_by, uploaded_at = NOW()`;
  zneplatniCertifikat(c.teamId);
  // Co čekalo na certifikát nebo na opravu, ať se zkusí hned při nejbližším běhu.
  await sql`UPDATE eet_records SET next_try_at = NOW() WHERE team_id = ${c.teamId} AND state <> 'sent'`;
  await audit(c.teamId, c.meId, 'eet.certifikat_nahran', 'eet_certificate', null, `${cert.eic}, platí do ${cert.platiDo.toISOString().slice(0, 10)}, ${prostredi}`);
  const s = await stavEet(c.teamId);
  return NextResponse.json({ certifikat: s.certifikat, prostredi: s.prostredi });
}

export async function DELETE() {
  const c = await pozaduj('terminal.nastavit');
  if (jeOdpoved(c)) return c;
  await sql`DELETE FROM eet_certificates WHERE team_id = ${c.teamId}`;
  zneplatniCertifikat(c.teamId);
  await audit(c.teamId, c.meId, 'eet.certifikat_smazan', 'eet_certificate', null);
  return NextResponse.json({ ok: true });
}

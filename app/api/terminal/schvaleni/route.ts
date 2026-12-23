// Terminál: schválení vedoucím.
//   POST { pin, akce: 'sleva' | 'storno' | 'presun' | 'vraceni' }
//   → { token, kdo: { id, jmeno }, plati_do }   (token platí 60 s a jen jednou; použije se v hlavičce X-Schvaleni nebo v poli `schvaleni`)
// PIN se ověří proti členům podniku, kteří mají příslušné oprávnění (PIN tabletu = users.pin_hash). 5 chyb za sebou = pauza 30 s.
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { jeOdpoved, clenoveSOpravnenim } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import { hit, clear } from '@/lib/rateLimit';
import { audit } from '@/lib/audit';
import { podpisoveTajemstvi } from '@/lib/tajemstvi';
import { jeAkceSchvaleni, KLIC_SCHVALENI, podepisSchvaleni } from '@/lib/terminalSchvaleni';
import { teloJson, terminalZapnuty } from '@/lib/terminalRoute';

export const dynamic = 'force-dynamic';

const sql = neon(process.env.DATABASE_URL!);

export async function POST(req: Request) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const b = await teloJson(req);
  const pin = String(b.pin ?? '').trim();
  const akce = b.akce;
  if (!jeAkceSchvaleni(akce)) return NextResponse.json({ error: 'Neznámá akce ke schválení.' }, { status: 400 });
  if (!/^\d{4,6}$/.test(pin)) return NextResponse.json({ error: 'PIN musí mít 4 až 6 číslic.' }, { status: 400 });
  // Omezení pokusů jako u PINu tabletu: pět chyb za sebou = pauza 30 s (počítá se za podnik, úspěch počítadlo nuluje).
  const klicLimitu = `schvaleni:${c.teamId}`;
  const brana = await hit(klicLimitu, 5, 30, { failClosed: true });
  if (!brana.ok) return NextResponse.json({ error: `Moc pokusů. Zkus to za ${brana.retryAfter} s.`, code: 'too_many', retryAfter: brana.retryAfter }, { status: 429 });
  const kandidati = await clenoveSOpravnenim(c.teamId, KLIC_SCHVALENI[akce]);
  let nalezen: { id: number; jmeno: string } | null = null;
  if (kandidati.length) {
    const rows = await sql`SELECT id, name, pin, pin_hash FROM users WHERE id = ANY(${kandidati})` as any[];
    for (const r of rows) {
      let shoda = false;
      if (r.pin_hash) shoda = await bcrypt.compare(pin, String(r.pin_hash));
      else if (r.pin) { const a = Buffer.from(pin), x = Buffer.from(String(r.pin)); shoda = a.length === x.length && timingSafeEqual(a, x); }
      if (shoda) { nalezen = { id: Number(r.id), jmeno: String(r.name ?? '') }; break; }
    }
  }
  if (!nalezen) return NextResponse.json({ error: 'Nesprávný PIN, nebo osoba nemá oprávnění.' }, { status: 403 });
  await clear(klicLimitu);
  let tajemstvi: string;
  try { tajemstvi = podpisoveTajemstvi(); } catch { return NextResponse.json({ error: 'Schválení teď nejde vydat.' }, { status: 503 }); }
  const t = podepisSchvaleni(c.teamId, nalezen.id, akce, tajemstvi);
  await audit(c.teamId, nalezen.id, 'terminal.schvaleni_vydano', 'terminal', null, `${akce}, tablet #${c.meId}`);
  return NextResponse.json({ token: t.token, kdo: nalezen, plati_do: new Date(t.platiDo * 1000).toISOString() });
}

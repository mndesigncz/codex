// Cron: dožene neodeslané tržby EET 2.0 všech podniků (vercel.json). Ověření CRON_SECRET jako u ostatních cronů.
// Poplach (nejstarší neodeslaná > 40 h) jde do logu jako selhání běhu, ať ho ukáže přehled chyb.
import { NextResponse } from 'next/server';
import { checkCron } from '@/lib/cronAuth';
import { zapisBehCronu } from '@/lib/cronSouhrn';
import { odesliCekajici, tymySFrontou, stavEet } from '@/lib/eet2/fronta';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  const gate = checkCron(request);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  try {
    const r = await odesliCekajici(undefined, { limit: 80, rozpocetMs: 45_000 });
    let poplach = 0;
    for (const t of await tymySFrontou()) if ((await stavEet(t)).alarm.uroven === 'poplach') poplach++;
    const out = { ok: true, vybrano: r.vybrano, odeslano: r.odeslano, zbyva: r.zbyva, nestihnuto: r.nestihnuto ? 1 : 0, selhalo: poplach };
    zapisBehCronu('eet/cron', out);
    return NextResponse.json(out);
  } catch (e) {
    console.error('eet/cron selhal', (e as Error)?.message);
    zapisBehCronu('eet/cron', { ok: false });
    return NextResponse.json({ ok: false, error: 'Běh selhal.' }, { status: 500 });
  }
}

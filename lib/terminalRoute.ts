// Terminál — pomocné funkce rout (API pod app/api/terminal): tělo požadavku, jednající osoba na tabletu,
// oprávnění, odpověď z chyby knihovny a kontrola, že je Terminál zapnutý jako zdroj tržeb.

import { NextResponse } from 'next/server';
import { jeUuid, type Chyba, type Ref } from './terminalUctyDb';
import { resolveActingUser } from './kioskActing';
import { typNaUcet } from './opravneni';
import { roleClena, type Kontext } from './opravneniDb';
import { zdrojTrzeb } from './zdrojTrzeb';
import { pravaZOpravneni, pravaPodleJednajiciho, type PravaTerminalu } from './terminalPravidla';

export async function teloJson(req: Request): Promise<any> {
  try { const b = await req.json(); return b && typeof b === 'object' ? b : {}; } catch { return {}; }
}

/** Kdo za tabletem jedná: účet tabletu → odpíchnutý člověk (actingAs / cookie), jinak přihlášený. */
export async function jednajici(c: Kontext, req: Request, actingAs?: unknown): Promise<number> {
  return resolveActingUser(c.meId, typNaUcet(c.role.typ), c.teamId, actingAs, req);
}

/** Práva SESSION účtu (u tabletu jen bílá listina). Citlivé operace na tabletu řeší `kdoJedna` podle jednající osoby. */
export const prava = (c: Kontext): PravaTerminalu => pravaZOpravneni(c.role.opravneni);

/**
 * Kdo jedná a co smí. Za tabletem jedná odpíchnutý člověk (actingAs / cookie) a storno, slevu, vrácení a přesun
 * rozhoduje JEHO role v podniku, ne účet tabletu (ten je nikdy nemá). Bez jednající osoby platí práva session účtu.
 * Když se role jednajícího nepodaří načíst, citlivé operace zůstanou zamčené (nikdy se nepovolí naslepo).
 */
export async function kdoJedna(c: Kontext, req: Request, actingAs?: unknown): Promise<{ user: number; prava: PravaTerminalu }> {
  const user = await jednajici(c, req, actingAs);
  if (user === c.meId) return { user, prava: pravaZOpravneni(c.role.opravneni) };
  let role: Set<string> | null = null;
  try { role = (await roleClena(user, c.teamId))?.opravneni ?? null; } catch { role = null; }
  return { user, prava: pravaPodleJednajiciho(c.role.opravneni, true, role) };
}

export function odpoved(e: Chyba) {
  return NextResponse.json(e.code ? { error: e.error, code: e.code } : { error: e.error }, { status: e.status });
}

/** Účet z adresy: číslo (id), nebo UUID (účet založený offline, který server ještě nezná podle id). */
export function refZAdresy(s: string): Ref | null {
  if (/^\d{1,9}$/.test(s)) return { id: Number(s) };
  if (jeUuid(s)) return { uid: s };
  return null;
}

/** Prodávat jde jen tomu, komu Terminál píše tržby; jinak by se tržby počítaly dvakrát (pokladna partnera). */
export async function terminalZapnuty(teamId: number): Promise<NextResponse | null> {
  if ((await zdrojTrzeb(teamId)) === 'terminal') return null;
  return NextResponse.json({ error: 'Terminál není zapnutý. Zdroj tržeb přepni v nastavení Terminálu.' }, { status: 409 });
}

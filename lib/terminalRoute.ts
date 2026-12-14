// Terminál — pomocné funkce rout (API pod app/api/terminal): tělo požadavku, jednající osoba na tabletu,
// oprávnění, odpověď z chyby knihovny a kontrola, že je Terminál zapnutý jako zdroj tržeb.

import { NextResponse } from 'next/server';
import { jeUuid, type Chyba, type Ref } from './terminalUctyDb';
import { resolveActingUser } from './kioskActing';
import { typNaUcet } from './opravneni';
import type { Kontext } from './opravneniDb';
import { zdrojTrzeb } from './zdrojTrzeb';

export async function teloJson(req: Request): Promise<any> {
  try { const b = await req.json(); return b && typeof b === 'object' ? b : {}; } catch { return {}; }
}

/** Kdo za tabletem jedná: účet tabletu → odpíchnutý člověk (actingAs / cookie), jinak přihlášený. */
export async function jednajici(c: Kontext, req: Request, actingAs?: unknown): Promise<number> {
  return resolveActingUser(c.meId, typNaUcet(c.role.typ), c.teamId, actingAs, req);
}

export const prava = (c: Kontext) => ({
  storno: c.role.opravneni.has('terminal.storno'),
  sleva: c.role.opravneni.has('terminal.sleva'),
  presun: c.role.opravneni.has('terminal.presun'),
});

export function odpoved(e: Chyba) {
  return NextResponse.json({ error: e.error }, { status: e.status });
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

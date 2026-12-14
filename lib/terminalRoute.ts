// Terminál — pomocné funkce rout (API pod app/api/terminal): tělo požadavku, jednající osoba na tabletu,
// oprávnění, odpověď z chyby knihovny a kontrola, že je Terminál zapnutý jako zdroj tržeb.

import { NextResponse } from 'next/server';
import { jeUuid, type Chyba, type Ref } from './terminalUctyDb';
import { resolveActingUser } from './kioskActing';
import { typNaUcet } from './opravneni';
import { roleClena, type Kontext } from './opravneniDb';
import { zdrojTrzeb } from './zdrojTrzeb';
import { pravaZOpravneni, pravaPodleJednajiciho, type PravaTerminalu } from './terminalPravidla';
import { overSchvaleni, PRAVO_SCHVALENI } from './terminalSchvaleni';
import { podpisoveTajemstvi } from './tajemstvi';
import { hit } from './rateLimit';
import { audit } from './audit';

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
export async function kdoJedna(c: Kontext, req: Request, actingAs?: unknown, schvaleni?: unknown, hlavicka = true): Promise<{ user: number; prava: PravaTerminalu; schvalil?: number }> {
  const user = await jednajici(c, req, actingAs);
  let zaklad: PravaTerminalu;
  if (user === c.meId) zaklad = pravaZOpravneni(c.role.opravneni);
  else {
    let role: Set<string> | null = null;
    try { role = (await roleClena(user, c.teamId))?.opravneni ?? null; } catch { role = null; }
    zaklad = pravaPodleJednajiciho(c.role.opravneni, true, role);
  }
  // Schválení vedoucím (X-Schvaleni / pole `schvaleni`): jednorázový token odemkne JEDNO právo, audit zapíše i schvalovatele.
  // V dávce se hlavička nečte: jeden token = jedna operace (pole `schvaleni` u operace), ne celá dávka.
  const token = schvaleni ?? (hlavicka ? req.headers.get('x-schvaleni') : null);
  if (typeof token !== 'string' || !token) return { user, prava: zaklad };
  let tajemstvi: string;
  try { tajemstvi = podpisoveTajemstvi(); } catch { return { user, prava: zaklad }; }
  const v = overSchvaleni(token, tajemstvi);
  if (!v.ok || v.obsah.teamId !== c.teamId) return { user, prava: zaklad };
  const pravo = PRAVO_SCHVALENI[v.obsah.akce];
  if (zaklad[pravo]) return { user, prava: zaklad }; // oprávnění už má, token se nespotřebuje
  // Jednorázovost: první použití nonce projde, každé další ne.
  const jednou = await hit(`schv-nonce:${v.obsah.nonce}`, 1, 300, { failClosed: true });
  if (!jednou.ok) return { user, prava: zaklad };
  await audit(c.teamId, v.obsah.kdo, 'terminal.schvaleni', 'terminal', null, `${v.obsah.akce}: schválil(a) vedoucí #${v.obsah.kdo}, jednal(a) #${user}`);
  return { user, prava: { ...zaklad, [pravo]: true }, schvalil: v.obsah.kdo };
}

export function odpoved(e: Chyba) {
  return NextResponse.json(e.code ? { error: e.error, code: e.code, ...(e.akce ? { akce: e.akce } : {}) } : { error: e.error }, { status: e.status });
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

/** Smí jednající osoba zakládat a měnit položky menu (menu.upravit)? Za tabletem rozhoduje role odpíchnutého člověka. */
export async function smiUpravitMenu(c: Kontext, user: number): Promise<boolean> {
  if (user === c.meId) return c.role.opravneni.has('menu.upravit');
  try { return !!(await roleClena(user, c.teamId))?.opravneni.has('menu.upravit'); } catch { return false; }
}

// Terminál: schválení vedoucím. Obsluha na tabletu zadá PIN vedoucího a dostane jednorázový podepsaný token (60 s),
// který u citlivé akce (sleva, storno, přesun, vrácení) nahradí oprávnění jednající osoby. Čistý modul bez databáze.
//
// Token: `<podnik>.<kdo>.<akce>.<platí do (s)>.<nonce>.<podpis>`; podpis HMAC-SHA256 přes tajemství aplikace.
// Jednorázovost drží databázové počítadlo (lib/rateLimit.ts) nad nonce; tady jen tvar a podpis.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SCHVALENI_PLATNOST_S = 60;
export const AKCE_SCHVALENI = ['sleva', 'storno', 'presun', 'vraceni'] as const;
export type AkceSchvaleni = typeof AKCE_SCHVALENI[number];

/** Oprávnění, které schvalující musí mít. Vrácení zaplaceného účtu je storno. */
export const KLIC_SCHVALENI: Record<AkceSchvaleni, string> = {
  sleva: 'terminal.sleva', storno: 'terminal.storno', presun: 'terminal.presun', vraceni: 'terminal.storno',
};

/** Které právo (PravaTerminalu) token odemyká. */
export const PRAVO_SCHVALENI: Record<AkceSchvaleni, 'sleva' | 'storno' | 'presun'> = {
  sleva: 'sleva', storno: 'storno', presun: 'presun', vraceni: 'storno',
};

export const jeAkceSchvaleni = (v: unknown): v is AkceSchvaleni => typeof v === 'string' && (AKCE_SCHVALENI as readonly string[]).includes(v);

const podpis = (telo: string, tajemstvi: string) => createHmac('sha256', tajemstvi).update(`schvaleni:${telo}`).digest('base64url');

export interface ObsahSchvaleni { teamId: number; kdo: number; akce: AkceSchvaleni; platiDo: number; nonce: string }

export function podepisSchvaleni(teamId: number, kdo: number, akce: AkceSchvaleni, tajemstvi: string, ted: number = Date.now()): { token: string; platiDo: number; nonce: string } {
  const platiDo = Math.floor(ted / 1000) + SCHVALENI_PLATNOST_S;
  const nonce = randomBytes(12).toString('base64url');
  const telo = `${teamId}.${kdo}.${akce}.${platiDo}.${nonce}`;
  return { token: `${telo}.${podpis(telo, tajemstvi)}`, platiDo, nonce };
}

export function overSchvaleni(token: unknown, tajemstvi: string, ted: number = Date.now()): { ok: true; obsah: ObsahSchvaleni } | { ok: false; duvod: 'neplatny' | 'vyprsel' } {
  if (typeof token !== 'string' || token.length > 200) return { ok: false, duvod: 'neplatny' };
  const casti = token.split('.');
  if (casti.length !== 6) return { ok: false, duvod: 'neplatny' };
  const [t, k, a, e, nonce, sig] = casti;
  if (!/^\d{1,9}$/.test(t) || !/^\d{1,9}$/.test(k) || !/^\d{9,12}$/.test(e) || !/^[A-Za-z0-9_-]{8,32}$/.test(nonce) || !jeAkceSchvaleni(a)) return { ok: false, duvod: 'neplatny' };
  const ocekavany = Buffer.from(podpis(`${t}.${k}.${a}.${e}.${nonce}`, tajemstvi));
  const dany = Buffer.from(sig);
  if (ocekavany.length !== dany.length || !timingSafeEqual(ocekavany, dany)) return { ok: false, duvod: 'neplatny' };
  if (Number(e) * 1000 <= ted) return { ok: false, duvod: 'vyprsel' };
  return { ok: true, obsah: { teamId: Number(t), kdo: Number(k), akce: a, platiDo: Number(e), nonce } };
}

/** Odpověď 403 u citlivé akce, kterou jde odemknout schválením vedoucím. */
export function chybaSchvaleni(akce: AkceSchvaleni, error: string): { ok: false; status: 403; error: string; code: 'needs_approval'; akce: AkceSchvaleni } {
  return { ok: false, status: 403, error, code: 'needs_approval', akce };
}

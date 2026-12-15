// Terminál — stabilní a nepředvídatelná uid (jen server: potřebuje node:crypto, proto mimo terminalPravidla,
// která čte i ukázka v prohlížeči).

import { createHash, createHmac } from 'node:crypto';

// ---- uid -----------------------------------------------------------------------------

/** UUID (verze 5, varianta a) složené z hexadecimálního hashe. */
function uuidZHashe(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Stabilní UUID z textu (stejný vstup → stejné uid). Nepředvídatelné NENÍ — pro uid hostů je `uidHosta`. */
export function uidZTextu(s: string): string {
  return uuidZHashe(createHash('sha1').update(s).digest('hex'));
}

/**
 * Uid pro věci vzniklé ze serverové události (objednávka hosta): HMAC tajemstvím serveru + id podniku,
 * takže si ho nikdo nespočítá předem a dva podniky se nikdy nepotkají.
 */
export function uidHosta(teamId: number, text: string, tajemstvi: string): string {
  return uuidZHashe(createHmac('sha256', tajemstvi).update(`${teamId}|${text}`).digest('hex'));
}

/** Tajemství serveru pro `uidHosta` (bez něj by uid byla jen hash známého textu). */
export function tajemstviServeru(): string {
  return process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET || process.env.DATABASE_URL || 'terminal-uid';
}

/** Uid řádku, který vznikl rozdělením (přesunem části množství): z operace a zdrojového řádku, ať opakování nezdvojí. */
export function uidRozdelenehoRadku(teamId: number, opUid: string, zdrojUid: string): string {
  return uidZTextu(`mgr-split-line|${teamId}|${opUid}|${zdrojUid}`);
}

/** Uid dílu rozdělené položky (díl 0 zůstává na původním řádku): z operace, zdrojového řádku a pořadí dílu, ať opakování nezdvojí. */
export function uidDiluRadku(teamId: number, opUid: string, zdrojUid: string, cislo: number): string {
  return uidZTextu(`mgr-divide-line|${teamId}|${opUid}|${zdrojUid}|${cislo}`);
}

/** Uid nového účtu, který vznikl přesunem na stůl (cíl bez uid od klienta), odvozené z operace. */
export function uidNovehoUctuZOperace(teamId: number, opUid: string): string {
  return uidZTextu(`mgr-split-bill|${teamId}|${opUid}`);
}

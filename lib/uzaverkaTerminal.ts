// Tržby z Terminálu v uzávěrce (Kasa). Čisté funkce bez databáze a bez Reactu, ať jdou testovat.
//
//  - `souhrnTerminalu`   mapuje denní souhrn z pos_bills + hotovostní pohyby na odpověď /api/pos/summary.
//  - `naQrPorovnani`     pro schvalování: QR Platba z Terminálu je v uzávěrce „nehotová“ kolonka, takže se
//                        porovnává s karta + jiné (Terminál žádné karty nemá), aby nevznikl falešný rozdíl.
//  - `pohybyZTerminalu`  vklad → vklad do kasy, výběr → odloženo ven; uid pohybu je klíč idempotence.
//  - `planPredvyplneni`  rozhodne, co formulář uzávěrky s čísly z Terminálu udělá (samo / nabídka / nic).
//
// Odpověď pro pokladnu partnera (Storyous) se nemění: `source` je jen u Terminálu.

import type { DaySummary } from './storyous';
import type { Movement } from './closing';

export interface PohybTerminaluRadek {
  id: number;
  uid: string | null;
  kind: 'in' | 'out';
  amount: number;
  note: string | null;
  at: string | null;
  by: string | null;
}

export interface PohybTerminalu {
  uid: string;
  kind: 'in' | 'out';
  amount: number;
  note: string | null;
  at: string | null;
  by: string | null;
}

export interface SouhrnTerminalu {
  connected: true;
  source: 'terminal';
  placeName: null;
  date: string;
  bills: number;
  total: number;
  cash: number;
  /** Terminál karty nemá; pole zůstává kvůli tvaru odpovědi. */
  card: 0;
  /** QR Platba (v pos_bills sloupec `other`). */
  other: number;
  /** Nehotově celkem (kolonka „QR Platba“ v uzávěrce; vždy stejná jako `other`). Rozpis podle způsobu platby je v `methods`. */
  qr: number;
  /** Nehotově podle způsobu platby: QR, stravenky, převodem, jiné (součet = `other`). */
  methods: { qr: number; voucher: number; transfer: number; other: number };
  tips: number;
  tipsCash: number;
  /** Spropitné placené QR = nehotové spropitné (kolonka „Z toho kartou“ v uzávěrce). */
  tipsQr: number;
  tipsCard: number;
  tipsOther: 0;
  discounts: number;
  refundCount: number;
  refundTotal: number;
  openBills: number;
  openTotal: number;
  moves: PohybTerminalu[];
  eet: { pending: number } | null;
}

const kc = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Rozpis nehotových tržeb podle způsobu platby: QR, stravenky, převodem, jiné. `other` je nehotově celkem, `methods` rozpis z `other_methods`
 * (starší účty mají jen `{ qr }`); co v rozpisu chybí nebo má neznámý klíč, jde do „jiné“.
 */
export function rozpisMetod(other: number, methods: Record<string, number> | null | undefined): { qr: number; voucher: number; transfer: number; other: number } {
  const m = methods && typeof methods === 'object' ? methods : {};
  const qr = kc(Number(m.qr) || 0), voucher = kc(Number(m.voucher) || 0), transfer = kc(Number(m.transfer) || 0);
  const znama = kc(qr + voucher + transfer);
  return { qr, voucher, transfer, other: kc((Number(other) || 0) - znama) };
}

/** Pohyby bez uid (starší záznamy před migrací) dostanou stabilní klíč z id řádku. */
export function uidPohybu(r: { uid: string | null; id: number }): string {
  return r.uid ? String(r.uid) : `id-${r.id}`;
}

export function souhrnTerminalu(
  den: DaySummary,
  pohyby: PohybTerminaluRadek[],
  otevrene: { pocet: number; castka: number },
  eet: { aktivni: boolean; pending: number } | null,
): SouhrnTerminalu {
  // Terminál píše QR do `other`; kdyby se někdy objevila `card`, patří také mezi nehotové.
  const qr = kc(den.other + den.card);
  const tipsQr = kc(den.tipsOther + den.tipsCard);
  return {
    connected: true, source: 'terminal', placeName: null, date: den.date,
    bills: den.bills, total: kc(den.total), cash: kc(den.cash), card: 0, other: qr, qr, methods: rozpisMetod(qr, den.methods),
    tips: kc(den.tips), tipsCash: kc(den.tipsCash), tipsQr, tipsCard: tipsQr, tipsOther: 0,
    discounts: kc(den.discounts), refundCount: den.refundCount, refundTotal: kc(den.refundTotal),
    openBills: Math.max(0, Math.round(otevrene.pocet) || 0), openTotal: kc(otevrene.castka),
    moves: pohyby
      .filter(p => p.amount > 0)
      .map(p => ({ uid: uidPohybu(p), kind: p.kind === 'out' ? 'out' as const : 'in' as const, amount: kc(p.amount), note: p.note, at: p.at, by: p.by })),
    eet: eet && eet.aktivni ? { pending: Math.max(0, Math.round(eet.pending) || 0) } : null,
  };
}

/** Souhrn pro schvalování uzávěrky: QR Platba je „karta“ uzávěrky (Terminál žádné karty nemá). */
export function naQrPorovnani<T extends { card: number; other: number; tipsCard: number; tipsOther: number }>(s: T): T {
  return { ...s, card: kc(s.card + s.other), other: 0, tipsCard: kc(s.tipsCard + s.tipsOther), tipsOther: 0 };
}

export const jeTerminal = (pos: { source?: string } | null | undefined): boolean => pos?.source === 'terminal';

/** Pohyb v kase uzávěrky z pohybu Terminálu. Vklad = vklad do kasy, výběr = odloženo ven. */
export function pohybyZTerminalu(moves: PohybTerminalu[] | null | undefined): Movement[] {
  return (Array.isArray(moves) ? moves : [])
    .filter(m => m && Number.isFinite(m.amount) && Math.round(m.amount) > 0 && typeof m.uid === 'string' && m.uid)
    .map(m => ({
      kind: m.kind === 'out' ? 'removal' as const : 'deposit' as const,
      amount: Math.round(m.amount),
      note: (m.note || '').trim() || undefined,
      uid: m.uid,
      src: 'terminal' as const,
    }));
}

/** Pohyby, které v uzávěrce ještě nejsou (podle uid). Jednou přidaný pohyb se nikdy nepřidá podruhé. */
export function chybejiciPohyby(movements: Movement[], zTerminalu: Movement[]): Movement[] {
  const mam = new Set(movements.filter(m => m.uid).map(m => m.uid));
  return zTerminalu.filter(m => !mam.has(m.uid));
}

export interface FormTrzeb { cashRevenue: string; cardRevenue: string; tips: string; tipsCard: string }

/** Hodnoty kolonek podle Terminálu. */
export function hodnotyTrzeb(pos: Pick<SouhrnTerminalu, 'cash' | 'qr' | 'tips' | 'tipsQr'>): FormTrzeb {
  return {
    cashRevenue: String(Math.round(pos.cash)),
    cardRevenue: String(Math.round(pos.qr)),
    tips: pos.tips > 0 ? String(Math.round(pos.tips)) : '',
    tipsCard: pos.tipsQr > 0 ? String(Math.round(pos.tipsQr)) : '',
  };
}

export interface PlanPredvyplneni {
  /** auto = vyplní se samo, nabidka = formulář už má vlastní čísla (banner „použít“), nic = není co. */
  rezim: 'auto' | 'nabidka' | 'nic';
  hodnoty: FormTrzeb;
  /** Pohyby, které se přidají (nové podle uid). */
  pridat: Movement[];
  /** Platí už formulář přesně to, co říká Terminál? */
  souhlasi: boolean;
}

/**
 * Co udělat s čísly z Terminálu při načtení uzávěrky.
 * Formulář bez čísel tržeb → vyplnit samo. Rozepsaný nebo obnovený koncept → nic nepřepisovat, jen nabídnout.
 */
export function planPredvyplneni(pos: SouhrnTerminalu, form: FormTrzeb, movements: Movement[]): PlanPredvyplneni {
  const hodnoty = hodnotyTrzeb(pos);
  const pridat = chybejiciPohyby(movements, pohybyZTerminalu(pos.moves));
  const prazdny = form.cashRevenue === '' && form.cardRevenue === '' && form.tips === '' && form.tipsCard === '';
  const souhlasi = form.cashRevenue === hodnoty.cashRevenue && form.cardRevenue === hodnoty.cardRevenue
    && (form.tips || '') === hodnoty.tips && (form.tipsCard || '') === hodnoty.tipsCard && pridat.length === 0;
  const maCo = pos.bills > 0 || pos.cash > 0 || pos.qr > 0 || pridat.length > 0 || pos.refundCount > 0;
  if (!maCo) return { rezim: 'nic', hodnoty, pridat, souhlasi };
  return { rezim: prazdny ? 'auto' : 'nabidka', hodnoty, pridat, souhlasi };
}

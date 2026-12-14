// Terminál → uzávěrka: mapování souhrnu dne, pohyby v kase (idempotence podle uid) a rozhodnutí o předvyplnění.
import type { Testy } from './_testy.ts';
import { souhrnTerminalu, naQrPorovnani, pohybyZTerminalu, chybejiciPohyby, planPredvyplneni, uidPohybu, jeTerminal } from '../../lib/uzaverkaTerminal.ts';
import { normalizeMovements } from '../../lib/closing.ts';

const den = {
  date: '2026-12-14', bills: 12, total: 4765, cash: 2840, card: 0, other: 1925, methods: { qr: 1925 }, tips: 210, tipsCash: 150, tipsCard: 0, tipsOther: 60,
  withoutTax: null, discounts: 40, refundCount: 1, refundTotal: 120,
};
const pohyby = [
  { id: 1, uid: 'aaaa', kind: 'in' as const, amount: 2000, note: 'Drobné', at: '2026-12-14T08:00:00Z', by: 'Barbora' },
  { id: 2, uid: null, kind: 'out' as const, amount: 250.4, note: null, at: '2026-12-14T10:00:00Z', by: null },
  { id: 3, uid: 'cccc', kind: 'out' as const, amount: 0, note: 'nula', at: null, by: null },
];

export default function ({ eq, ok }: Testy) {
  const s = souhrnTerminalu(den, pohyby, { pocet: 2, castka: 380 }, { aktivni: true, pending: 3 });
  eq('terminál: zdroj a tvar', [s.source, s.connected, jeTerminal(s)], ['terminal', true, true]);
  eq('terminál: hotově, QR, spropitné s rozpadem', [s.cash, s.qr, s.other, s.card, s.tips, s.tipsCash, s.tipsQr], [2840, 1925, 1925, 0, 210, 150, 60]);
  eq('terminál: vratky, otevřené účty, EET', [s.refundCount, s.refundTotal, s.openBills, s.openTotal, s.eet], [1, 120, 2, 380, { pending: 3 }]);
  eq('terminál: pohyby bez nuly, uid z id, částka na haléře', s.moves.map(m => [m.uid, m.kind, m.amount]), [['aaaa', 'in', 2000], ['id-2', 'out', 250.4]]);
  eq('terminál: EET neaktivní = null', souhrnTerminalu(den, [], { pocet: 0, castka: 0 }, { aktivni: false, pending: 5 }).eet, null);
  eq('terminál: karta spadne mezi QR (nehotové)', souhrnTerminalu({ ...den, card: 100 }, [], { pocet: 0, castka: 0 }, null).qr, 2025);
  eq('uid pohybu', [uidPohybu({ uid: 'x', id: 1 }), uidPohybu({ uid: null, id: 7 })], ['x', 'id-7']);
  ok('storyous bez source není terminál', !jeTerminal({}) && !jeTerminal(null));

  const q = naQrPorovnani({ card: 0, other: 1925, tipsCard: 0, tipsOther: 60 });
  eq('schvalování: QR se porovnává jako nehotové', q, { card: 1925, other: 0, tipsCard: 60, tipsOther: 0 });

  const mv = pohybyZTerminalu(s.moves);
  eq('pohyby: vklad = vklad do kasy, výběr = odloženo ven (zaokrouhleno)', mv.map(m => [m.kind, m.amount, m.src, m.uid]), [['deposit', 2000, 'terminal', 'aaaa'], ['removal', 250, 'terminal', 'id-2']]);
  eq('pohyby: nic nepadá na nesmysl', pohybyZTerminalu(null as any), []);
  eq('pohyby: znovu načtení nepřidá nic podruhé', chybejiciPohyby(mv, mv), []);
  eq('pohyby: přidá jen chybějící', chybejiciPohyby([mv[0]], mv).map(m => m.uid), ['id-2']);
  eq('pohyby: ruční pohyb bez uid nebrání přidání', chybejiciPohyby([{ kind: 'deposit', amount: 2000 }], mv).length, 2);

  const prazdny = { cashRevenue: '', cardRevenue: '', tips: '', tipsCard: '' };
  const a = planPredvyplneni(s, prazdny, []);
  eq('plán: prázdný formulář se vyplní sám', [a.rezim, a.hodnoty, a.pridat.length], ['auto', { cashRevenue: '2840', cardRevenue: '1925', tips: '210', tipsCard: '60' }, 2]);
  const b = planPredvyplneni(s, { ...prazdny, cashRevenue: '2800' }, []);
  eq('plán: rozepsané hodnoty se nepřepisují, jen nabídka', b.rezim, 'nabidka');
  const c = planPredvyplneni(s, { cashRevenue: '2840', cardRevenue: '1925', tips: '210', tipsCard: '60' }, mv);
  eq('plán: obnovený koncept se stejnými čísly souhlasí a nepřidává nic', [c.rezim, c.souhlasi, c.pridat.length], ['nabidka', true, 0]);
  const d = planPredvyplneni(souhrnTerminalu({ ...den, bills: 0, total: 0, cash: 0, other: 0, tips: 0, tipsCash: 0, tipsOther: 0, refundCount: 0, refundTotal: 0 }, [], { pocet: 0, castka: 0 }, null), prazdny, []);
  eq('plán: prázdný den nic nenabízí', d.rezim, 'nic');
  eq('plán: nulové spropitné zůstane prázdné', d.hodnoty.tips, '');

  const n = normalizeMovements([{ kind: 'deposit', amount: 2000, uid: 'aaaa', src: 'terminal', note: 'Drobné' }, { kind: 'expense', amount: 5, uid: 'zzz', src: 'jiny' }]);
  eq('normalizace pohybů drží uid a původ jen u Terminálu', n.map(m => [m.uid ?? null, m.src ?? null]), [['aaaa', 'terminal'], [null, null]]);
}

// Terminál — počty na účtu: příplatky, slevy, zaokrouhlení hotovosti, DPH, přesun.
import type { Testy } from './_testy.ts';
import {
  radekCelkem, souhrnUctu, spocitejUhradu, vratit, presunPolozky, zaokrouhliHalere, rozdelPomerne, klicRadku, naHalere, normalizujZaokrouhleni, jeCerstva, OPRAVA_MS,
} from '../../lib/terminalUcet.ts';

export default function ({ eq, ok }: Testy) {
  eq('řádek: cena × množství', radekCelkem({ unitPrice: 85, qty: 2 }), 170);
  eq('řádek: příplatky se násobí množstvím', radekCelkem({ unitPrice: 60, qty: 2, modifiers: [{ price: 10 }, { price: 5 }] }), 150);
  eq('řádek: sleva na položku', radekCelkem({ unitPrice: 100, qty: 1, discountPct: 10 }), 90);
  eq('řádek: sleva jde i na příplatky', radekCelkem({ unitPrice: 90, qty: 1, modifiers: [{ price: 10 }], discountPct: 50 }), 50);
  eq('řádek: stornovaný je nula', radekCelkem({ unitPrice: 85, qty: 2, status: 'void' }), 0);
  eq('řádek: haléře bez plovoucí čárky', radekCelkem({ unitPrice: 0.1, qty: 3 }), 0.3);
  eq('řádek: desetinné množství (gramáž)', radekCelkem({ unitPrice: 120, qty: 0.5 }), 60);
  eq('řádek: záporné množství nic nedá', radekCelkem({ unitPrice: 100, qty: -1 }), 0);
  eq('řádek: sleva nad 100 % je 100 %', radekCelkem({ unitPrice: 100, qty: 1, discountPct: 250 }), 0);

  const radky = [
    { unitPrice: 85, qty: 2 },
    { unitPrice: 60, qty: 1, modifiers: [{ price: 10 }] },
    { unitPrice: 999, qty: 1, status: 'void' },
  ];
  const s = souhrnUctu({ radky });
  eq('souhrn: mezisoučet bez storna', [s.mezisoucet, s.sleva, s.total, s.radku], [240, 0, 240, 2]);
  eq('souhrn: neplátce nemá DPH', [s.dph, s.bezDph], [null, null]);
  eq('souhrn: sleva procenty', souhrnUctu({ radky, sleva: { pct: 10 } }).total, 216);
  eq('souhrn: sleva částkou', souhrnUctu({ radky, sleva: { castka: 40 } }).total, 200);
  eq('souhrn: procenta pak částka', souhrnUctu({ radky, sleva: { pct: 50, castka: 20 } }).total, 100);
  eq('souhrn: sleva nepřekročí účet', souhrnUctu({ radky, sleva: { castka: 5000 } }).total, 0);
  eq('souhrn: prázdný účet', souhrnUctu({ radky: [] }).total, 0);

  const dph = souhrnUctu({ radky: [{ unitPrice: 121, qty: 1, vatRate: 21 }, { unitPrice: 112, qty: 1, vatRate: 12 }], platceDph: true });
  eq('DPH: rozpis po sazbách', dph.dph, [{ sazba: 12, zaklad: 100, dph: 12, celkem: 112 }, { sazba: 21, zaklad: 100, dph: 21, celkem: 121 }]);
  eq('DPH: základ celkem', dph.bezDph, 200);
  const dphSleva = souhrnUctu({ radky: [{ unitPrice: 121, qty: 1, vatRate: 21 }, { unitPrice: 121, qty: 1, vatRate: 21 }], sleva: { castka: 42 }, platceDph: true });
  eq('DPH: sleva účtu se rozloží, součet sedí', dphSleva.dph, [{ sazba: 21, zaklad: 165.29, dph: 34.71, celkem: 200 }]);
  eq('DPH: výchozí sazba podniku', souhrnUctu({ radky: [{ unitPrice: 121, qty: 1 }], platceDph: true, vychoziDph: 21 }).dph?.[0].sazba, 21);

  eq('rozdělení: součet sedí přesně', rozdelPomerne(100, [1, 1, 1]).reduce((a, b) => a + b, 0), 100);
  eq('rozdělení: nulové váhy', rozdelPomerne(100, [0, 0]), [0, 0]);

  // Zaokrouhlení hotovosti
  eq('zaokrouhlení: nejbližší', [zaokrouhliHalere(12349, 'nearest'), zaokrouhliHalere(12350, 'nearest'), zaokrouhliHalere(12351, 'nearest')], [12300, 12400, 12400]);
  eq('zaokrouhlení: nahoru a dolů', [zaokrouhliHalere(12301, 'up'), zaokrouhliHalere(12399, 'down'), zaokrouhliHalere(12300, 'up')], [12400, 12300, 12300]);
  eq('zaokrouhlení: vypnuté', zaokrouhliHalere(12349, 'none'), 12349);
  eq('zaokrouhlení: neznámý režim je nearest', normalizujZaokrouhleni('x'), 'nearest');

  const hot = spocitejUhradu({ total: 123.4, method: 'cash' });
  eq('úhrada hotově: zaokrouhleno na koruny', [hot.hotove, hot.zaokrouhleni, hot.uctovano, hot.qr], [123, -0.4, 123, 0]);
  const qr = spocitejUhradu({ total: 123.4, method: 'qr' });
  eq('úhrada QR: bez zaokrouhlení', [qr.qr, qr.zaokrouhleni, qr.uctovano, qr.hotove], [123.4, 0, 123.4, 0]);
  const mix = spocitejUhradu({ total: 123.4, method: 'mixed', qr: 50.4 });
  eq('úhrada smíšená: zaokrouhlí se jen hotovost', [mix.qr, mix.hotove, mix.zaokrouhleni, mix.uctovano], [50.4, 73, 0, 123.4]);
  eq('úhrada smíšená: QR musí být část účtu', [spocitejUhradu({ total: 100, method: 'mixed', qr: 100 }).ok, spocitejUhradu({ total: 100, method: 'mixed', qr: 0 }).ok, spocitejUhradu({ total: 100, method: 'mixed' }).ok], [false, false, false]);
  eq('úhrada: neznámý způsob', spocitejUhradu({ total: 100, method: 'karta' as any }).ok, false);
  const tipH = spocitejUhradu({ total: 100, method: 'cash', tip: 15 });
  eq('úhrada: spropitné hotově navíc k hotovosti', [tipH.hotoveCelkem, tipH.qrCelkem, tipH.spropitne], [115, 0, 15]);
  const tipQ = spocitejUhradu({ total: 100, method: 'qr', tip: 15 });
  eq('úhrada: spropitné u QR do QR', [tipQ.hotoveCelkem, tipQ.qrCelkem], [0, 115]);
  eq('úhrada: nastavitelné zaokrouhlení nahoru', spocitejUhradu({ total: 123.1, method: 'cash', rezim: 'up' }).hotove, 124);
  eq('úhrada: bez zaokrouhlení', spocitejUhradu({ total: 123.1, method: 'cash', rezim: 'none' }).hotove, 123.1);

  eq('vrácení: zadáno − k úhradě', vratit(200, 123), { zmena: 77, chybi: 0 });
  eq('vrácení: přesně', vratit(123, 123), { zmena: 0, chybi: 0 });
  eq('vrácení: málo', vratit(100, 123.5), { zmena: 0, chybi: 23.5 });
  eq('vrácení: haléře bez šumu', vratit(1, 0.9).zmena, 0.1);

  // Přesun / rozdělení
  const ucet = [{ id: 1, qty: 3, name: 'Čaj' }, { id: 2, qty: 1, name: 'Dort' }, { id: 3, qty: 2, name: 'Káva', status: 'void' }];
  const cele = presunPolozky(ucet, [{ id: 2 }]);
  eq('přesun: celá položka', [cele.ok, cele.zustava.map(r => r.id), cele.presunuto.map(r => [r.id, r.qty, r.zdrojId])], [true, [1, 3], [[2, 1, 2]]]);
  const cast = presunPolozky(ucet, [{ id: 1, qty: 1 }]);
  eq('přesun: část množství', [cast.ok, cast.zustava.find(r => r.id === 1)?.qty, cast.presunuto[0].qty], [true, 2, 1]);
  ok('přesun: vstup se nemění', ucet[0].qty === 3 && ucet.length === 3);
  eq('přesun: víc než je', presunPolozky(ucet, [{ id: 1, qty: 4 }]).ok, false);
  eq('přesun: stornovaná ne', presunPolozky(ucet, [{ id: 3 }]).ok, false);
  eq('přesun: neznámá položka', presunPolozky(ucet, [{ id: 99 }]).ok, false);
  eq('přesun: nic nevybráno', presunPolozky(ucet, []).ok, false);
  eq('přesun: stejná položka dvakrát', presunPolozky(ucet, [{ id: 1 }, { id: 1 }]).ok, false);
  eq('přesun: všechno aktivní', presunPolozky(ucet.slice(0, 2), [{ id: 1 }, { id: 2 }]).zustava.length, 0);

  eq('klíč řádku: pořadí příplatků nehraje roli', klicRadku({ menuItemId: 1, variantId: 2, modifiers: [{ id: 5 }, { id: 3 }], unitPrice: 50 }), klicRadku({ menuItemId: 1, variantId: 2, modifiers: [{ id: 3 }, { id: 5 }], unitPrice: 50 }));
  ok('klíč řádku: jiná varianta = jiný řádek', klicRadku({ menuItemId: 1, variantId: 2, unitPrice: 50 }) !== klicRadku({ menuItemId: 1, variantId: 3, unitPrice: 50 }));
  eq('haléře: 19,99', naHalere(19.99), 1999);

  const ted = Date.parse('2026-12-14T12:00:00Z');
  eq('oprava: položka před minutou je čerstvá', jeCerstva(new Date(ted - 60_000).toISOString(), 'terminal', ted), true);
  eq('oprava: hranice je dvě minuty', jeCerstva(new Date(ted - OPRAVA_MS).toISOString(), 'terminal', ted), true);
  eq('oprava: po dvou minutách je to už storno', jeCerstva(new Date(ted - OPRAVA_MS - 1000).toISOString(), 'terminal', ted), false);
  eq('oprava: položka hosta z aplikace se neopravuje', jeCerstva(new Date(ted - 1000).toISOString(), 'guest', ted), false);
  eq('oprava: nečitelný čas není čerstvý', jeCerstva('nesmysl', 'terminal', ted), false);
  eq('oprava: čas z budoucnosti (rozladěné hodiny) přes rezervu není čerstvý', jeCerstva(new Date(ted + 60_000).toISOString(), 'terminal', ted), false);
}

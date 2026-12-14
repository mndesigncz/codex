// Terminál × EET 2.0 — mapování platby a vrácení na záznam tržby (číslo, částka, čas, ref).
import type { Testy } from './_testy.ts';
import { rozhodniOfflinePlatbu, eetRozhodnuti, eetVstupZPlatby, eetVstupZVraceni, eetPoradCisPlatby, eetPoradCisVraceni, stavZVysledku } from '../../lib/terminalPravidla.ts';
import { castkaEet, sestavData } from '../../lib/eet2/zprava.ts';

export default function ({ eq, ok }: Testy) {
  const uid = '11111111-1111-4111-8111-111111111111';
  const cas = new Date('2027-01-05T10:15:00Z');
  // Účet 118 Kč hotově zaokrouhlený na 118, spropitné 12 Kč: do tržby jde jen 118 (spropitné je dar, ne protiplnění).
  const p = eetVstupZPlatby({ uid, cisloUctenky: 42, uctovano: 118, zaplaceno: cas });
  eq('EET platba: ref podle uid účtu (idempotence)', p.billRef, `pay:${uid}`);
  eq('EET platba: pořadové číslo = číslo účtenky', p.porad_cis, '42');
  eq('EET platba: částka je účtováno bez spropitného', p.castka, 118);
  eq('EET platba: čas je okamžik platby', p.cas.toISOString(), cas.toISOString());
  eq('EET platba: zaokrouhlení hotovosti je v tržbě (host zaplatil tolik)', eetVstupZPlatby({ uid, cisloUctenky: 1, uctovano: 119, zaplaceno: cas }).castka, 119);
  eq('EET platba: haléřové artefakty se srovnají', eetVstupZPlatby({ uid, cisloUctenky: 1, uctovano: 10.1 + 0.2, zaplaceno: cas }).castka, 10.3);
  eq('EET: číslo platby', eetPoradCisPlatby(7), '7');
  eq('EET: číslo vratky je vlastní a odlišné od platby', eetPoradCisVraceni(7), 'S7');
  ok('EET: čísla se nikdy nepotkají', eetPoradCisPlatby(7) !== eetPoradCisVraceni(7));

  // Vratka: opak původní částky, vlastní číslo i ref, čas vratky.
  const vr = new Date('2027-01-06T09:00:00Z');
  const v = eetVstupZVraceni({ uid, cisloUctenky: 42, puvodniCastka: 118, vraceno: vr });
  eq('EET vratka: ref refund:<uid>', v.billRef, `refund:${uid}`);
  eq('EET vratka: vlastní číslo', v.porad_cis, 'S42');
  eq('EET vratka: částka je záporná', v.castka, -118);
  eq('EET vratka: čas vratky, ne platby', v.cas.toISOString(), vr.toISOString());
  eq('EET vratka: i kdyby přišla částka se znaménkem, je záporná', eetVstupZVraceni({ uid, cisloUctenky: 42, puvodniCastka: -118, vraceno: vr }).castka, -118);
  ok('EET vratka: ref se liší od platby', v.billRef !== p.billRef);

  // Výstup projde kontrolou proti XSD (stejné funkce jako při odeslání).
  const d = sestavData({ eic: 'CZ00000019', idJednotky: '303', pokladna: 'POKLADNA 1', poradCis: p.porad_cis, cas: p.cas, castka: p.castka });
  eq('EET data: celk_trzba platba', d.celk_trzba, castkaEet(118));
  const dv = sestavData({ eic: 'CZ00000019', idJednotky: '303', pokladna: 'POKLADNA 1', poradCis: v.porad_cis, cas: v.cas, castka: v.castka });
  ok('EET data: vratka má záporný celk_trzba', dv.celk_trzba.startsWith('-'));

  // Stav pro tablet.
  eq('EET stav: vypnuto → null', stavZVysledku({ stav: 'vypnuto' }), null);
  eq('EET stav: odesláno s POK', stavZVysledku({ stav: 'sent', pok: 'ABC-ff', test: true }), { state: 'sent', pok: 'ABC-ff', test: true });
  eq('EET stav: čeká ve frontě', stavZVysledku({ stav: 'pending', duvod: 'timeout' }), { state: 'queued', reason: 'timeout' });
  eq('EET stav: chyba chce zásah', stavZVysledku({ stav: 'error', duvod: 'neplatná pole: id_jednotky' }), { state: 'error', reason: 'neplatná pole: id_jednotky' });

  // Volitelné EET: aktivní jen zapnuté + certifikát + ID provozovny + ID pokladny; jinak se nic nefrontuje.
  const celek = { zapnuto: true, certifikat: true, provozovna: '303', pokladna: 'POKLADNA 1' };
  eq('EET aktivní: vše hotovo', eetRozhodnuti(celek).aktivni, true);
  eq('EET aktivní: vypnuté (výchozí) není aktivní', eetRozhodnuti({ ...celek, zapnuto: false }).aktivni, false);
  eq('EET aktivní: bez certifikátu ne', eetRozhodnuti({ ...celek, certifikat: false }), { aktivni: false, nastaveni: { certifikat: false, provozovna: true, pokladna: true } });
  eq('EET aktivní: bez ID provozovny ne', eetRozhodnuti({ ...celek, provozovna: null }).nastaveni.provozovna, false);
  eq('EET aktivní: špatné ID provozovny ne', eetRozhodnuti({ ...celek, provozovna: 'abc' }).aktivni, false);
  eq('EET aktivní: bez ID pokladny ne', eetRozhodnuti({ ...celek, pokladna: '  ' }).aktivni, false);
  eq('EET stav: nenastaveno → null (nic se neeviduje)', stavZVysledku({ stav: 'nenastaveno' }), null);

  // Offline platba ve frontě (H2): zastaralá verze se nezahazuje, když se částka účtu nezměnila; jinak jde ke kontrole.
  eq('offline platba: verze sedí', rozhodniOfflinePlatbu({ offline: true, verzeKlient: 3, verzeServer: 3, totalKlient: 100, totalServer: 100 }).akce, 'verze-sedi');
  eq('offline platba: stará verze, stejná částka → převzít verzi serveru', rozhodniOfflinePlatbu({ offline: true, verzeKlient: 3, verzeServer: 4, totalKlient: 100, totalServer: 100 }), { akce: 'prevzit-verzi', verze: 4 });
  eq('offline platba: stará verze, jiná částka → ke kontrole', rozhodniOfflinePlatbu({ offline: true, verzeKlient: 3, verzeServer: 4, totalKlient: 100, totalServer: 130 }), { akce: 'ke-kontrole', rozdil: 30 });
  eq('offline platba: bez očekávané částky → ke kontrole', rozhodniOfflinePlatbu({ offline: true, verzeKlient: 3, verzeServer: 4, totalKlient: null, totalServer: 130 }).akce, 'ke-kontrole');
  eq('online platba: stará verze zůstává 409 (použije se verze klienta)', rozhodniOfflinePlatbu({ offline: false, verzeKlient: 3, verzeServer: 4, totalKlient: 100, totalServer: 100 }), { akce: 'verze-sedi', verze: 3 });
}

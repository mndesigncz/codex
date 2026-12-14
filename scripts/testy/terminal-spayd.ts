// Terminál — QR Platba (SPAYD) a IBAN z českého čísla účtu.
import type { Testy } from './_testy.ts';
import { sestavSpayd, jeIban, ibanZCeskehoUctu, ibanZVstupu, normalizujIban, asciiVelka, spaydCastka, spaydVs } from '../../lib/spayd.ts';

export default function ({ eq, ok }: Testy) {
  const IBAN = 'CZ6508000000192000145399';
  ok('iban: platný český IBAN', jeIban(IBAN));
  ok('iban: s mezerami a malými písmeny', jeIban('cz65 0800 0000 1920 0014 5399'));
  ok('iban: chybná kontrolní číslice neprojde', !jeIban('CZ6608000000192000145399'));
  ok('iban: špatná délka českého IBAN neprojde', !jeIban('CZ650800000019200014539'));
  ok('iban: německý IBAN (jiná země) projde', jeIban('DE89370400440532013000'));
  ok('iban: nesmysl neprojde', !jeIban('ahoj') && !jeIban('') && !jeIban(null));
  eq('iban: normalizace', normalizujIban(' cz65 0800-0000 '), 'CZ650800 0000'.replace(' ', ''));

  eq('účet → IBAN s předčíslím', ibanZCeskehoUctu('19-2000145399/0800'), IBAN);
  eq('účet → IBAN bez předčíslí', ibanZCeskehoUctu('123456789/0100'), ibanZCeskehoUctu('000000-0123456789/0100'));
  ok('účet → IBAN je platný', jeIban(ibanZCeskehoUctu('2000145399/2010')!));
  eq('účet → IBAN: kód banky se kontroluje', ibanZCeskehoUctu('2000145399/08'), null);
  eq('účet → IBAN: nuly nejsou účet', ibanZCeskehoUctu('0/0800'), null);
  eq('účet → IBAN: písmena ven', ibanZCeskehoUctu('abc/0800'), null);
  eq('vstup: číslo účtu i IBAN', [ibanZVstupu('19-2000145399/0800'), ibanZVstupu('CZ65 0800 0000 1920 0014 5399'), ibanZVstupu('blbost'), ibanZVstupu('')], [IBAN, IBAN, null, null]);

  eq('částka: dvě desetinná místa a tečka', [spaydCastka(5), spaydCastka(12.5), spaydCastka(0.1 + 0.2), spaydCastka(1234.567)], ['5.00', '12.50', '0.30', '1234.57']);
  eq('VS: jen číslice, nejvýš 10', [spaydVs('12-34'), spaydVs('123456789012'), spaydVs(null), spaydVs(7)], ['1234', '3456789012', '', '7']);
  eq('ASCII: diakritika pryč, velká písmena, bez hvězdiček', asciiVelka('Čajovna *U Žlutého kocoura* – příliš'), 'CAJOVNA U ZLUTEHO KOCOURA PRILIS');

  eq('SPAYD: celý řetězec (abecední pořadí polí)',
    sestavSpayd({ iban: 'cz65 0800 0000 1920 0014 5399', castka: 245, vs: 12, zprava: 'Účet č. 12', prijemce: 'Čajovna Pangea' }),
    'SPD*1.0*ACC:CZ6508000000192000145399*AM:245.00*CC:CZK*MSG:UCET C. 12*RN:CAJOVNA PANGEA*X-VS:12');
  eq('SPAYD: bez nepovinných polí', sestavSpayd({ iban: IBAN, castka: 10.5 }), `SPD*1.0*ACC:${IBAN}*AM:10.50*CC:CZK`);
  const dlouhy = sestavSpayd({ iban: IBAN, castka: 1, zprava: 'x'.repeat(100), prijemce: 'y'.repeat(100) });
  ok('SPAYD: MSG nejvýš 60 znaků', /\*MSG:X{60}\*/.test(dlouhy));
  ok('SPAYD: RN nejvýš 35 znaků', /\*RN:Y{35}$/.test(dlouhy));
  const hvezda = sestavSpayd({ iban: IBAN, castka: 1, zprava: 'a*b', prijemce: 'c*d' });
  ok('SPAYD: hvězdička nerozbije pole', hvezda.split('*').length === 7 && !hvezda.includes('a*b'));
  const vs = sestavSpayd({ iban: IBAN, castka: 1, vs: '99999999999' });
  ok('SPAYD: VS nejvýš 10 číslic', /\*X-VS:\d{10}$/.test(vs));
  let chyba = '';
  try { sestavSpayd({ iban: 'CZ00', castka: 1 }); } catch (e) { chyba = (e as Error).message; }
  eq('SPAYD: neplatný IBAN hází', chyba, 'Neplatný IBAN.');
  chyba = '';
  try { sestavSpayd({ iban: IBAN, castka: 0 }); } catch (e) { chyba = (e as Error).message; }
  eq('SPAYD: nulová částka hází', chyba, 'Neplatná částka.');
}

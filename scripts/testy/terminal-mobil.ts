// Terminál z mobilu zaměstnance — čisté rozhodnutí (lib/terminalMobil.ts), bez DB.
import type { Testy } from './_testy.ts';
import { rozhodniSmi } from '../../lib/terminalMobilPravidla.ts';

export default function ({ eq, ok }: Testy) {
  eq('smí: na směně, Terminál zapnutý', rozhodniSmi(true, true), { ok: true });
  eq('nesmí: mimo směnu vyhrává nad vším ostatním', rozhodniSmi(false, true), { ok: false, duvod: 'mimo-smenu' });
  eq('nesmí: na směně, ale Terminál vypnutý (jiný zdroj tržeb)', rozhodniSmi(true, false), { ok: false, duvod: 'terminal-vypnuty' });
  eq('nesmí: mimo směnu a Terminál vypnutý — důvod je vždy mimo-smenu (první podmínka)', rozhodniSmi(false, false), { ok: false, duvod: 'mimo-smenu' });
  // Výlučnost: při ok:false je vždy právě jeden ze dvou důvodů (oprávnění terminal.prodavat kolo 5 zrušeno).
  const vse = [true, false].flatMap(a => [true, false].map(b => rozhodniSmi(a, b)));
  ok('rozhodnutí: každý neúspěch má přesně jeden důvod z definované dvojice', vse.every(v => v.ok === true || v.duvod === 'mimo-smenu' || v.duvod === 'terminal-vypnuty'));
}

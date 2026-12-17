// Terminál z mobilu zaměstnance — čisté rozhodnutí (lib/terminalMobil.ts), bez DB.
import type { Testy } from './_testy.ts';
import { rozhodniSmi } from '../../lib/terminalMobilPravidla.ts';

export default function ({ eq, ok }: Testy) {
  eq('smí: na směně, s oprávněním, Terminál zapnutý', rozhodniSmi(true, true, true), { ok: true });
  eq('nesmí: mimo směnu vyhrává nad vším ostatním', rozhodniSmi(false, true, true), { ok: false, duvod: 'mimo-smenu' });
  eq('nesmí: na směně, ale bez oprávnění terminal.prodavat', rozhodniSmi(true, false, true), { ok: false, duvod: 'bez-opravneni' });
  eq('nesmí: na směně, s oprávněním, ale Terminál vypnutý (jiný zdroj tržeb)', rozhodniSmi(true, true, false), { ok: false, duvod: 'terminal-vypnuty' });
  eq('nesmí: mimo směnu a bez oprávnění — důvod je vždy mimo-smenu (první podmínka)', rozhodniSmi(false, false, false), { ok: false, duvod: 'mimo-smenu' });
  // Výlučnost: při ok:false je vždy právě jeden ze tří důvodů.
  const vse = [true, false].flatMap(a => [true, false].flatMap(b => [true, false].map(c => rozhodniSmi(a, b, c))));
  ok('rozhodnutí: každý neúspěch má přesně jeden důvod z definované trojice', vse.every(v => v.ok === true || v.duvod === 'mimo-smenu' || v.duvod === 'bez-opravneni' || v.duvod === 'terminal-vypnuty'));
}

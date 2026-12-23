// Terminál z mobilu zaměstnance — čisté rozhodnutí (lib/terminalMobil.ts), bez DB.
import { readdirSync, readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import { rozhodniSmi, pristupTerminalu } from '../../lib/terminalMobilPravidla.ts';

export default function ({ eq, ok }: Testy) {
  eq('smí: na směně, Terminál zapnutý', rozhodniSmi(true, true), { ok: true });
  eq('nesmí: mimo směnu vyhrává nad vším ostatním', rozhodniSmi(false, true), { ok: false, duvod: 'mimo-smenu' });
  eq('nesmí: na směně, ale Terminál vypnutý (jiný zdroj tržeb)', rozhodniSmi(true, false), { ok: false, duvod: 'terminal-vypnuty' });
  eq('nesmí: mimo směnu a Terminál vypnutý — důvod je vždy mimo-smenu (první podmínka)', rozhodniSmi(false, false), { ok: false, duvod: 'mimo-smenu' });
  // Výlučnost: při ok:false je vždy právě jeden ze dvou důvodů (oprávnění terminal.prodavat kolo 5 zrušeno).
  const vse = [true, false].flatMap(a => [true, false].map(b => rozhodniSmi(a, b)));
  ok('rozhodnutí: každý neúspěch má přesně jeden důvod z definované dvojice', vse.every(v => v.ok === true || v.duvod === 'mimo-smenu' || v.duvod === 'terminal-vypnuty'));

  // ---- brána rout: na směně prodává každý, i role bez terminal.prodavat ----
  const kuchar = new Set(['sklad.zobrazit']);
  eq('brána: kdo má oprávnění, projde bez ověřování směny', pristupTerminalu(new Set(['terminal.prodavat']), ['terminal.prodavat']), 'ano');
  eq('brána: kuchař bez oprávnění → rozhodne směna', pristupTerminalu(kuchar, ['terminal.prodavat']), 'overSmenu');
  eq('brána: u „kterékoli z" stačí jiné oprávnění', pristupTerminalu(new Set(['stoly.upravit']), ['terminal.prodavat', 'stoly.upravit']), 'ano');
  eq('brána: směna neodemkne pokladnu ani nastavení', [pristupTerminalu(kuchar, ['terminal.pokladna']), pristupTerminalu(kuchar, ['terminal.nastavit'])], ['ne', 'ne']);
  // Routa, která by prodej hlídala přímo přes `pozaduj`, by kuchaře na směně zase odmítla.
  const koren = new URL('../../app/api/terminal/', import.meta.url);
  const primo = (readdirSync(koren, { recursive: true }) as string[]).filter(f => f.endsWith('route.ts'))
    .filter(f => /\bpozaduj\([^)]*'terminal\.prodavat'/.test(readFileSync(new URL(f, koren), 'utf8')));
  eq('brána: žádná routa Terminálu nehlídá prodej mimo pozadujTerminal', primo, []);
}

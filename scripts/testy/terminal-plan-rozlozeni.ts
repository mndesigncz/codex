import type { Testy } from './_testy.ts';
import { poradiDlazdic, seradPrirozene, maRucniPoradi } from '../../lib/terminalPlanRozlozeni.ts';

const mk = (jmena: string[]) => jmena.map((name, i) => ({ id: i + 1, name, tileOrder: null as number | null }));
const jmena = (a: { name: string }[]) => a.map(s => s.name);

export default function (t: Testy) {
  const vstup = mk(['Lounge 2', '3', 'Pódium 2', '10', '1', 'Lounge 1', 'Pódium 1', '2', 'Lounge 3']);
  const cil = ['Pódium 1', 'Pódium 2', '1', '2', '3', '10', 'Lounge 1', 'Lounge 2', 'Lounge 3'];
  t.eq('přirozené pořadí: Pódium, čísla, Lounge', jmena(poradiDlazdic(vstup)), cil);
  t.eq('přirozené pořadí nemění vstup', jmena(vstup)[0], 'Lounge 2');
  t.eq('Podium bez diakritiky a velká písmena', jmena(seradPrirozene(mk(['B1', '5', 'PODIUM 1', 'podium 2']))), ['PODIUM 1', 'podium 2', '5', 'B1']);
  t.eq('Lounge 10 až po Lounge 2', jmena(seradPrirozene(mk(['Lounge 10', 'Lounge 2', 'Lounge 1']))), ['Lounge 1', 'Lounge 2', 'Lounge 10']);
  t.ok('bez ručního pořadí', !maRucniPoradi(vstup));

  const rucni = mk(['A', 'B', 'C', '1']);
  rucni[0].tileOrder = 2; rucni[1].tileOrder = 0; rucni[2].tileOrder = 1;
  t.ok('s ručním pořadím', maRucniPoradi(rucni));
  t.eq('ruční pořadí má přednost, stůl bez čísla na konec', jmena(poradiDlazdic(rucni)), ['B', 'C', 'A', '1']);
  t.eq('prázdný seznam', poradiDlazdic([]), []);
}

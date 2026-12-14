// Terminál — rozhodnutí o zdroji tržeb (nikdy dvakrát).
import type { Testy } from './_testy.ts';
import { rozhodniZdroj, normalizujPosMode } from '../../lib/zdrojTrzebPravidla.ts';

export default function ({ eq, ok }: Testy) {
  eq('zdroj: terminal vyhrává i s připojeným Storyous', rozhodniZdroj('terminal', true), 'terminal');
  eq('zdroj: terminal bez připojení', rozhodniZdroj('terminal', false), 'terminal');
  eq('zdroj: partner', rozhodniZdroj('partner', true), 'partner');
  eq('zdroj: partner bez připojení zůstává partner (jen nemá data)', rozhodniZdroj('partner', false), 'partner');
  eq('zdroj: none vypíná i připojenou pokladnu', rozhodniZdroj('none', true), 'none');
  eq('zdroj: auto s připojením = partner', rozhodniZdroj('auto', true), 'partner');
  eq('zdroj: auto bez připojení = none', rozhodniZdroj('auto', false), 'none');
  eq('zdroj: neznámá hodnota se chová jako auto', [rozhodniZdroj('blbost', true), rozhodniZdroj(null, false), rozhodniZdroj(undefined, true)], ['partner', 'none', 'partner']);
  eq('režim: normalizace', [normalizujPosMode('terminal'), normalizujPosMode('x'), normalizujPosMode(5)], ['terminal', 'auto', 'auto']);
  // Výlučnost: pro žádný vstup není víc zdrojů současně (návratová hodnota je jedna).
  const vse = ['terminal', 'partner', 'none', 'auto', 'x'].flatMap(m => [true, false].map(p => rozhodniZdroj(m, p)));
  ok('zdroj: vždy právě jedna ze tří hodnot', vse.every(z => z === 'terminal' || z === 'partner' || z === 'none'));
}

// Rozdělení účtu na platbě (kolo 4) — součet za vybrané řádky (lib/terminalUcet.ts), bez DB.
import type { Testy } from './_testy.ts';
import { soucetVybranych, type RadekUctu } from '../../lib/terminalUcet.ts';

type Radek = RadekUctu & { uid: string };

const radek = (uid: string, unitPrice: number, qty = 1, extra: Partial<Radek> = {}): Radek =>
  ({ uid, unitPrice, qty, ...extra });

export default function ({ eq, ok }: Testy) {
  const radky: Radek[] = [radek('a', 100), radek('b', 50, 2), radek('c', 30, 1, { status: 'void' })];

  eq('prázdný výběr → součet 0', soucetVybranych(radky, new Set()), 0);
  eq('jeden řádek → jeho celková cena', soucetVybranych(radky, new Set(['a'])), 100);
  eq('víc řádků → součet jejich cen (b: 50 × 2 = 100)', soucetVybranych(radky, new Set(['a', 'b'])), 200);
  eq('stornovaný řádek se do součtu nepočítá, i když je vybraný', soucetVybranych(radky, new Set(['c'])), 0);
  eq('neexistující uid ve výběru se tiše ignoruje', soucetVybranych(radky, new Set(['zadny'])), 0);
  ok('výběr všech aktivních řádků dá stejný součet jako prostý součet všech aktivních', soucetVybranych(radky, new Set(['a', 'b', 'c'])) === 200);
}

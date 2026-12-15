// Plán terminálu: stoly se nikdy nepřekrývají a neleží mimo plochu, ať jsou uložené souřadnice jakékoli.
import { rozlozStoly, MEZERA, type VstupStolu } from '../../lib/terminalPlanRozlozeni.ts';
import type { Testy } from './_testy.ts';

const kolize = (r: ReturnType<typeof rozlozStoly>) => {
  let n = 0;
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
    const a = r[i], b = r[j];
    if (Math.abs(a.cx - b.cx) < (a.w + b.w) / 2 + MEZERA - 0.5 && Math.abs(a.cy - b.cy) < (a.h + b.h) / 2 + MEZERA - 0.5) n++;
  }
  return n;
};
const uvnitr = (r: ReturnType<typeof rozlozStoly>, w: number, h: number) =>
  r.every(t => t.cx - t.w / 2 >= -0.5 && t.cx + t.w / 2 <= w + 0.5 && t.cy - t.h / 2 >= -0.5 && t.cy + t.h / 2 <= h + 0.5);
const stul = (id: number, x: number, y: number, w: number, h: number, form: VstupStolu['form'] = 'round', rot = 0): VstupStolu => ({ id, x, y, w, h, form, rot });

export default function (t: Testy) {
  const husty = [stul(1, 10, 20, 10, 15), stul(2, 14, 22, 10, 15), stul(3, 90, 84, 7, 11), stul(4, 92, 86, 7, 11), stul(5, 50, 50, 44, 26, 'rect', 30), stul(6, 52, 52, 14, 21, 'square', 15)];
  for (const [w, h] of [[1116, 430], [788, 655], [300, 360], [1500, 300]]) {
    const r = rozlozStoly(husty, w, h);
    t.ok(`plán ${w}×${h}: bez překryvu`, kolize(r) === 0);
    t.ok(`plán ${w}×${h}: uvnitř plochy`, uvnitr(r, w, h));
  }
  const stejne = rozlozStoly([stul(1, 50, 50, 15, 22), stul(2, 50, 50, 15, 22), stul(3, 50, 50, 15, 22)], 900, 500);
  t.ok('stoly na stejném místě se rozdělí', kolize(stejne) === 0 && uvnitr(stejne, 900, 500));
  const klidne = rozlozStoly([stul(1, 20, 20, 15, 22), stul(2, 60, 60, 15, 22)], 900, 500);
  t.ok('volné stoly se nezmenšují', klidne.every(s => !s.zmenseno));
  t.ok('kruh je kruh', rozlozStoly([stul(1, 50, 50, 15, 30)], 900, 500).every(s => Math.abs(s.w - s.h) < 0.01));
  t.eq('prázdný plán', rozlozStoly([], 900, 500), []);
}

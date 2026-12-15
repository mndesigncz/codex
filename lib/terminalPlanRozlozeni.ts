// Terminál, plán: z uložených procent (střed + velikost v % půdorysu 3 : 2 jako v editoru) udělá pixely na plochu
// libovolného rozměru tak, aby se stoly nikdy nepřekrývaly a nevyjely z plochy. Čistá funkce, bez Reactu.

export interface VstupStolu { id: number; x: number; y: number; w: number; h: number; form: 'round' | 'square' | 'rect'; rot: number }
export interface RozlozenyStul { id: number; cx: number; cy: number; w: number; h: number; zmenseno: boolean }

/** Poměr editoru (šířka : výška), v něm jsou uložená procenta velikosti. */
export const POMER_EDITORU = 1.5;
/** Světlá mezera mezi stoly a odsazení od okraje plochy (px). */
export const MEZERA = 10;
export const OKRAJ = 8;
/** Pod toto měřítko stoly raději odsouváme, než aby se zmenšovaly (obsah stolu by přestal být čitelný). */
const MIN_ROZUMNE = 0.7;

/** Obdélník otočený o `rot` stupňů zabere v ose x/y tolik (kvůli kolizím jde o obalový obdélník). */
function obal(w: number, h: number, rot: number): { w: number; h: number } {
  const r = ((rot % 180) * Math.PI) / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  return { w: w * c + h * s, h: w * s + h * c };
}

/**
 * Plocha `sirka` × `vyska` px. Pozice jsou v % plochy (plán se roztáhne přes celou plochu, žádné pruhy po stranách),
 * velikost v px se odvodí z největšího půdorysu 3 : 2, který se do plochy vejde, takže kruh zůstane kruhem.
 * Stoly se pak společně zmenší jen tolik, aby mezi žádnými dvěma nezůstal průnik (s mezerou MEZERA) a každý
 * ležel celý uvnitř plochy.
 */
export function rozlozStoly(stoly: VstupStolu[], sirka: number, vyska: number): RozlozenyStul[] {
  if (!stoly.length || sirka <= 0 || vyska <= 0) return [];
  const f = Math.min(sirka / POMER_EDITORU, vyska);
  const zaklad = stoly.map(s => {
    let w = (s.w / 100) * POMER_EDITORU * f, h = (s.h / 100) * f;
    if (s.form !== 'rect') { const d = Math.min(w, h); w = d; h = d; } // kruh a čtverec jsou vždy pravidelné
    const o = obal(w, h, s.form === 'round' ? 0 : s.rot);
    return { s, w, h, ow: o.w, oh: o.h };
  });
  // Žádný stůl nesmí být větší než plocha, jinak by nešlo nic umístit.
  const strop = Math.min(1, ...zaklad.map(z => Math.min((sirka - 2 * OKRAJ) / z.ow, (vyska - 2 * OKRAJ) / z.oh)));
  const stredy = zaklad.map(z => ({
    x: Math.min(Math.max((z.s.x / 100) * sirka, OKRAJ + (z.ow * strop) / 2), sirka - OKRAJ - (z.ow * strop) / 2),
    y: Math.min(Math.max((z.s.y / 100) * vyska, OKRAJ + (z.oh * strop) / 2), vyska - OKRAJ - (z.oh * strop) / 2),
  }));
  // 1) Stoly, které by se ani po rozumném zmenšení (MIN_ROZUMNE) nevešly vedle sebe (třeba dva na stejném místě),
  //    se od sebe odsunou po ose menšího průniku; střed zůstává uvnitř plochy.
  const minX = (i: number) => OKRAJ + (zaklad[i].ow * strop) / 2, maxX = (i: number) => sirka - OKRAJ - (zaklad[i].ow * strop) / 2;
  const minY = (i: number) => OKRAJ + (zaklad[i].oh * strop) / 2, maxY = (i: number) => vyska - OKRAJ - (zaklad[i].oh * strop) / 2;
  const klamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  for (let kolo = 0; kolo < 60; kolo++) {
    let posunuto = false;
    for (let i = 0; i < zaklad.length; i++) {
      for (let j = i + 1; j < zaklad.length; j++) {
        const a = zaklad[i], b = zaklad[j];
        const nutne = (a.ow + b.ow) / 2 * MIN_ROZUMNE + MEZERA, nutneY = (a.oh + b.oh) / 2 * MIN_ROZUMNE + MEZERA;
        const dx = stredy[j].x - stredy[i].x, dy = stredy[j].y - stredy[i].y;
        if (Math.abs(dx) >= nutne || Math.abs(dy) >= nutneY) continue;
        posunuto = true;
        if (nutne - Math.abs(dx) <= nutneY - Math.abs(dy)) {
          const d = ((dx >= 0 ? 1 : -1) * (nutne - Math.abs(dx))) / 2 + (dx === 0 ? (i < j ? 0.5 : -0.5) : 0);
          stredy[i].x = klamp(stredy[i].x - d, minX(i), maxX(i)); stredy[j].x = klamp(stredy[j].x + d, minX(j), maxX(j));
        } else {
          const d = ((dy >= 0 ? 1 : -1) * (nutneY - Math.abs(dy))) / 2 + (dy === 0 ? (i < j ? 0.5 : -0.5) : 0);
          stredy[i].y = klamp(stredy[i].y - d, minY(i), maxY(i)); stredy[j].y = klamp(stredy[j].y + d, minY(j), maxY(j));
        }
      }
    }
    if (!posunuto) break;
  }
  // 2) Největší společné měřítko k: pro každou dvojici stačí, aby po ose x nebo po ose y byl odstup aspoň
  //    k · (součet polovin obalů) + mezera. Stoly zůstanou ve stejném poměru, zmenší se všechny najednou.
  let k = strop;
  for (let i = 0; i < zaklad.length; i++) {
    for (let j = i + 1; j < zaklad.length; j++) {
      const a = zaklad[i], b = zaklad[j];
      const kx = (Math.abs(stredy[i].x - stredy[j].x) - MEZERA) / ((a.ow + b.ow) / 2);
      const ky = (Math.abs(stredy[i].y - stredy[j].y) - MEZERA) / ((a.oh + b.oh) / 2);
      k = Math.min(k, Math.max(kx, ky, 0.02));
    }
  }
  return zaklad.map((z, i) => ({ id: z.s.id, cx: stredy[i].x, cy: stredy[i].y, w: z.w * k, h: z.h * k, zmenseno: k < 0.999 }));
}

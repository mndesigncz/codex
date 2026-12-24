// Navigace tabletu: do kolika řad se pilulky vejdou CELÝMI slovy (nález N66).
//
// Dřív měla navigace pevný počet řad podle šířky (od 1024 px jedna, pod tím dvě
// stejné) a text pilulky se zkracoval. Česky se vešla, německy z ní bylo osm
// zkratek („Termi…", „Schi…", „Kassenabsch…"). Teď se z přirozených šířek
// pilulek spočítá nejmenší počet řad, do kterých se vejdou bez zkrácení, a
// pilulky se do řad rozdělí co nejvyrovnaněji (ne 7 + 1).
//
// Čistá funkce bez závislostí — testy ji volají přímo.

/** Šířka řady: součet šířek a mezer mezi nimi. */
const sirkaRady = (sirky: number[], mezera: number) => sirky.reduce((a, b) => a + b, 0) + Math.max(0, sirky.length - 1) * mezera;

/**
 * Rozdělí pilulky (v pořadí) do `r` souvislých řad tak, aby nejširší řada byla
 * co nejužší. Vrací indexy po řadách.
 */
function vyrovnane(sirky: number[], mezera: number, r: number): number[][] {
  const n = sirky.length;
  // nej[k][i] = nejmenší možná šířka nejširší řady, když prvních i pilulek stojí v k řadách.
  const nej: number[][] = Array.from({ length: r + 1 }, () => Array(n + 1).fill(Infinity));
  const rez: number[][] = Array.from({ length: r + 1 }, () => Array(n + 1).fill(0));
  nej[0][0] = 0;
  for (let k = 1; k <= r; k++) {
    for (let i = k; i <= n; i++) {
      for (let j = k - 1; j < i; j++) {
        const v = Math.max(nej[k - 1][j], sirkaRady(sirky.slice(j, i), mezera));
        // Při shodě řada nahoře delší (4 + 4, 3 + 3 + 2): menší j.
        if (v < nej[k][i] - 0.5) { nej[k][i] = v; rez[k][i] = j; }
      }
    }
  }
  const rady: number[][] = [];
  for (let k = r, i = n; k >= 1; k--) {
    const j = rez[k][i];
    rady.unshift(Array.from({ length: i - j }, (_, x) => j + x));
    i = j;
  }
  return rady;
}

/**
 * Řady navigace: nejmenší počet řad, ve kterých se každá vejde do `misto`
 * (celá slova). Když se nevejde ani jedna pilulka sama, stojí každá na vlastní
 * řadě (a text se v ní smí zalomit — to už řeší vzhled).
 */
export function radyNavigace(sirky: number[], mezera: number, misto: number): number[][] {
  const n = sirky.length;
  if (n === 0) return [];
  for (let r = 1; r <= n; r++) {
    const rady = vyrovnane(sirky, mezera, r);
    if (rady.every(rada => sirkaRady(rada.map(i => sirky[i]), mezera) <= misto + 0.5)) return rady;
  }
  return sirky.map((_, i) => [i]);
}

/** Vejdou se pilulky řad do stejně širokých sloupců? Pak mají všechny stejnou šířku (klidnější mřížka). */
export function stejneSloupce(sirky: number[], mezera: number, misto: number, rady: number[][]): boolean {
  const sloupcu = Math.max(...rady.map(r => r.length), 1);
  return Math.max(...sirky, 0) * sloupcu + (sloupcu - 1) * mezera <= misto + 0.5;
}

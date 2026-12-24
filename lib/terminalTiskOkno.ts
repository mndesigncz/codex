// Terminál — odeslání výtisku na tiskárnu z prohlížeče (docs/TERMINAL.md, „Tisk a e-mail“).
//
// Proč ne vyskakovací okno jako lib/printDoc.ts: Terminál běží na tabletu a telefonu často jako
// nainstalovaná aplikace, kde `window.open` okno nepustí, a páska potřebuje stránku vysokou přesně
// jako obsah (jinak pokladní tiskárna vysune prázdný papír a PDF má jednu stránku na metr).
// Výtisk se proto vloží do živé stránky do skrytého prvku, pro tisk se zbytek stránky schová
// a zavolá se `window.print()` téhle stránky. Obsah i styl skládá čistý lib/terminalTisk.ts.
//
// V nativním obalu `window.print()` nedělá nic: tam jde dokument do sdílecího listu jako soubor
// (stejně jako openPrint).

import { stylTisku, strankaTisku, tiskHtml, jePaska, PAPIR, type TiskDokument } from './terminalTisk.ts';

const ID = 'mgr-tisk';
const ID_STYL = 'mgr-tisk-styl';
const MM_NA_PX = 96 / 25.4;

/** Odstraní připravený výtisk ze stránky (další tisk si připraví nový). */
export function uklidTisk(): void {
  if (typeof document === 'undefined') return;
  document.getElementById(ID)?.remove();
  document.getElementById(ID_STYL)?.remove();
}

/**
 * Vloží výtisk do stránky a změří ho. Vrací výšku v mm. Oddělené od `window.print()`, ať jde výstup
 * ověřit i bez tiskového dialogu (sondy: `page.emulateMedia({ media: 'print' })` + `page.pdf()`).
 */
export function pripravTisk(d: TiskDokument): number {
  uklidTisk();
  const p = PAPIR[d.sirka];
  const el = document.createElement('div');
  el.id = ID;
  el.className = 'mgr-tisk';
  el.lang = d.jazyk;
  el.dataset.sirka = d.sirka;
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = d.telo; // tělo skládá terminalTisk.ts z hodnot ošetřených přes esc()
  const styl = document.createElement('style');
  styl.id = ID_STYL;
  // Na obrazovce je výtisk mimo plochu (ne display:none, ať se dá změřit); při tisku je na stránce jen on.
  const obrazovka = `@media screen { #${ID} { position: fixed !important; left: -10000px !important; top: 0 !important; visibility: hidden !important; pointer-events: none !important; width: ${jePaska(d.sirka) ? p.sirka : p.sirka - 2 * p.okraj}mm !important; } }`;
  const tisk = `@media print {
  html, body { background: #fff !important; color: #000 !important; margin: 0 !important; padding: 0 !important; height: auto !important; min-height: 0 !important; overflow: visible !important; color-scheme: light !important; }
  body > *:not(#${ID}) { display: none !important; }
  #${ID} { display: block !important; position: static !important; visibility: visible !important; }
}`;
  styl.textContent = `${stylTisku(d.sirka)}\n${obrazovka}\n${tisk}\n${strankaTisku(d.sirka)}`;
  document.head.appendChild(styl);
  document.body.appendChild(el);
  const vyskaMm = el.getBoundingClientRect().height / MM_NA_PX;
  // Páska: stránka vysoká jako obsah + pár mm na odtržení. Listy A4/A5 mají pevný formát.
  if (jePaska(d.sirka)) styl.textContent = `${stylTisku(d.sirka)}\n${obrazovka}\n${tisk}\n${strankaTisku(d.sirka, vyskaMm + 4)}`;
  el.dataset.vyska = String(Math.ceil(vyskaMm));
  return vyskaMm;
}

export type VysledekTisku = 'tisk' | 'soubor' | 'nejde';

/**
 * Vytiskne dokument. `tisk` = otevřel se tiskový dialog prohlížeče, `soubor` = v nativním obalu se
 * dokument nabídl ke sdílení (tam je „Vytisknout“), `nejde` = prohlížeč tisknout neumí — volající to
 * musí člověku říct, jinak klepne a nestane se nic.
 */
export async function vytiskni(d: TiskDokument): Promise<VysledekTisku> {
  if (typeof window === 'undefined') return 'nejde';
  if (typeof navigator !== 'undefined' && /Managero(App|Client)\//.test(navigator.userAgent)) {
    try {
      const m = await import('./stahni');
      if (!m.muzeSdiletSoubor()) return 'nejde';
      const r = await m.ulozSoubor(`${m.bezpecnyNazev(d.titulek, 'uctenka')}.html`, tiskHtml(d), 'text/html;charset=utf-8');
      return r === 'nejde' ? 'nejde' : 'soubor';
    } catch { return 'nejde'; }
  }
  if (typeof window.print !== 'function') return 'nejde';
  try {
    pripravTisk(d);
    // Dva snímky: styl s `@page` se musí uplatnit dřív, než prohlížeč začne skládat tiskový náhled.
    await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    window.print();
    return 'tisk';
  } catch { return 'nejde'; }
}

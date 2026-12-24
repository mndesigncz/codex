// N18 (kolo 2 štafety): zaplacením se neodeslané položky samy odešlou na stanice (bon vznikne), bez okna navíc.
// Čistá část (které chody „all“ pokryje) + pojistky nad zdrojáky: každá cesta k `zaplatUcet` nejdřív volá
// `odesliPredPlatbou`, ta posílá všechny chody a platbu nikdy neblokuje; ukázka dělá totéž. Chování v prohlížeči
// (bon 3. chodu po platbě ve frontě stanice) bylo ověřeno v ukázce /demo?scena=terminal&mobil=1.
import { readdirSync, readFileSync } from 'node:fs';
import type { Testy } from './_testy.ts';
import { chodyKOdeslani } from '../../lib/terminalPravidla.ts';

export default function ({ eq, ok }: Testy) {
  eq('platba posílá všechny chody: 1., 2., 3. i „s sebou“', chodyKOdeslani('all'), { ok: true, chody: ['1', '2', '3', 'takeaway'] });
  eq('běžné „Odeslat“ zůstává jen 1. chod a „s sebou“ (platba je jiná cesta)', chodyKOdeslani(undefined), { ok: true, chody: ['1', 'takeaway'] });

  const cti = (c: string) => readFileSync(new URL(`../../${c}`, import.meta.url), 'utf8');
  const bony = cti('lib/terminalBony.ts');
  const fn = bony.slice(bony.indexOf('export async function odesliPredPlatbou'), bony.indexOf('/** Fronta bonů stanice.'));
  ok('odesliPredPlatbou existuje a posílá všechny chody', /odesliUcet\(teamId, userId, ref, \{ course: 'all' \}\)/.test(fn));
  ok('odesliPredPlatbou platbu neblokuje (chyba ani výjimka nejdou ven)', /try \{/.test(fn) && /catch \{\s*return 0;/.test(fn) && /r\.ok \? r\.sent : 0/.test(fn));
  // Odeslání nesmí zvednout verzi účtu — jinak by platba s verzí, kterou obsluha viděla, spadla na 409.
  const odesli = bony.slice(bony.indexOf('export async function odesliUcet'), bony.indexOf('export async function odesliPredPlatbou'));
  ok('odeslání na stanice nemění verzi účtu', !/version\s*=\s*version\s*\+\s*1/.test(odesli));

  // Každá routa, která platí, nejdřív odešle: `odesliPredPlatbou(` stojí v souboru PŘED každým `zaplatUcet(`.
  const koren = new URL('../../app/api/terminal/', import.meta.url);
  const platici = (readdirSync(koren, { recursive: true }) as string[]).filter(f => f.endsWith('route.ts'))
    .map(f => ({ f, src: readFileSync(new URL(f, koren), 'utf8') }))
    .filter(x => /\bzaplatUcet\(/.test(x.src));
  ok('platí aspoň dvě routy (přímá platba a fronta)', platici.length >= 2);
  const bezOdeslani = platici.filter(({ src }) => {
    const volani = [...src.matchAll(/await zaplatUcet\(/g)].map(m => m.index ?? 0);
    return !volani.length || volani.some(i => !src.slice(Math.max(0, i - 300), i).includes('await odesliPredPlatbou('));
  }).map(x => x.f);
  eq('žádná routa neplatí bez předchozího odeslání na stanice', bezOdeslani, []);

  const demo = cti('lib/demo/routy/terminal.ts');
  const pay = demo.slice(demo.indexOf("if (akce === 'pay' && metoda === 'POST')"), demo.indexOf("if (akce === 'refund' && metoda === 'POST')"));
  ok('ukázka: platba nejdřív odešle neodeslané položky (všechny chody) a teprve pak platí',
    pay.indexOf("chodyKOdeslani('all')") > 0 && pay.indexOf('odesliPolozky(u,') > 0 && pay.indexOf('odesliPolozky(u,') < pay.indexOf('zaplat(u, p.telo)'));
}

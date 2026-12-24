#!/usr/bin/env node
// Ikona, která neexistuje, se vykreslí jako prázdné místo.
//
// `<Icon name="…">` i `icon="…"` na tlačítku berou jméno jako řetězec a neznámé
// jméno potichu nenakreslí nic: tlačítko „Zpět" bez šipky, prázdný stav bez
// obrázku (nález N26, 2026-12-24: `chevronDown` a `stamp`). Tahle kontrola
// porovná jména psaná v kódu natvrdo se sadou v components/Icons.tsx.
//
// Hlídá: <Icon name="x">, name={a ? 'x' : 'y'} na <Icon>, icon="x", iconAfter="x",
// a icon={a ? 'x' : 'y'}. Objekty (`icon: 'x'` v položkách nabídek) nehlídá — klíč `icon` nesou i emoji.
// Jméno složené za běhu (proměnná) nevidí — to hlásí Icon ve vývoji do konzole.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const zdroj = readFileSync('components/Icons.tsx', 'utf8');
const telo = zdroj.slice(zdroj.indexOf('const paths'), zdroj.indexOf('export type IconName'));
const ZNAME = new Set([...telo.matchAll(/^  ([A-Za-z][A-Za-z0-9]*):/gm)].map(m => m[1]));
if (ZNAME.size < 50) { console.error('check-icons: nepodařilo se přečíst sadu ikon z components/Icons.tsx.'); process.exit(1); }

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '.next') yield* walk(p); }
    else if (/\.tsx?$/.test(name)) yield p;
  }
}

// Jména z větví ternáru; řetězce v porovnání (`stav === 'uznano'`) jména ikon nejsou.
const jmenaZ = (vyraz) => [...vyraz.replace(/[!=]==?\s*(?:'[^']*'|"[^"]*")/g, '').matchAll(/'([A-Za-z][A-Za-z0-9]*)'|"([A-Za-z][A-Za-z0-9]*)"/g)].map(m => m[1] ?? m[2]);
const hits = [];
for (const root of ['app', 'components']) {
  for (const file of walk(root)) {
    const rel = relative('.', file).replaceAll('\\', '/');
    if (rel === 'components/Icons.tsx') continue;
    const src = readFileSync(file, 'utf8');
    const radek = (i) => src.slice(0, i).split('\n').length;
    const zkus = (jmena, i) => { for (const j of jmena) if (!ZNAME.has(j)) hits.push(`${rel}:${radek(i)}  ikona „${j}“ neexistuje`); };
    // <Icon name="x"> a <Icon name={podmínka ? 'x' : 'y'}>
    for (const m of src.matchAll(/<Icon\b[^>]*?\bname=(?:"([^"]+)"|\{([^{}]*)\})/g)) {
      if (m[1]) zkus([m[1]], m.index);
      else if (/^[\s\w.?!&|()=<>:'"-]+$/.test(m[2]) && /['"]/.test(m[2]) && /\?/.test(m[2])) zkus(jmenaZ(m[2].replace(/^[^?]*\?/, '')), m.index);
    }
    // icon="x" / iconAfter="x" / icon={podmínka ? 'x' : 'y'} na komponentách
    for (const m of src.matchAll(/\b(?:icon|iconAfter)=(?:"([^"]+)"|\{([^{}]*)\})/g)) {
      if (m[1]) zkus([m[1]], m.index);
      else if (/\?/.test(m[2]) && /^[\s\w.?!&|()=<>:'"-]+$/.test(m[2])) zkus(jmenaZ(m[2].replace(/^[^?]*\?/, '')), m.index);
    }
  }
}

if (hits.length) {
  console.error('\nIkona s tímhle jménem v components/Icons.tsx není — vykreslí se prázdné místo.');
  console.error('Použij existující jméno, nebo ikonu do sady přidej.\n');
  for (const h of hits) console.error('  ' + h);
  console.error(`\n${hits.length} ${hits.length === 1 ? 'místo' : 'míst'} k opravě.\n`);
  process.exit(1);
}
console.log(`check-icons: v pořádku — všechna jména ikon psaná v kódu jsou v sadě (${ZNAME.size} ikon).`);

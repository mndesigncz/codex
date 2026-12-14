#!/usr/bin/env node
// Ruční zkouška proti playgroundu EET 2.0 (NE do CI). Posílá zprávy s overeni="true"
// (nic se neeviduje) a potom jednu ostrou „testovací“ tržbu a její storno.
//
// Použití (testovací .p12 je ve veřejném balíčku CAEET_Playground_2026_v1.zip na eet.gov.cz):
//   EET_P12=/cesta/CA_EET-Playground-CZ00000019.p12 EET_P12_HESLO=… \
//   EET_ID_JEDNOTKY=303 node scripts/eet-playground.mjs [--ostre]
// Bez --ostre jde jen ověřovací režim. Heslo se nikam nezapisuje.
import { readFileSync } from 'node:fs';
import { nactiP12, podepisZpravu } from '../lib/eet2/podpis.ts';
import { sestavData, trzbaXml, hlavickaPokusu } from '../lib/eet2/zprava.ts';
import { odesliZpravu } from '../lib/eet2/klient.ts';

const { EET_P12, EET_P12_HESLO, EET_ID_JEDNOTKY = '303' } = process.env;
if (!EET_P12 || !EET_P12_HESLO) { console.error('Chybí EET_P12 a EET_P12_HESLO.'); process.exit(2); }
const ostre = process.argv.includes('--ostre');
const cert = nactiP12(readFileSync(EET_P12), EET_P12_HESLO);
console.log(`Certifikát: CN=${cert.cn}, platí do ${cert.platiDo.toISOString().slice(0, 10)}, vydavatel ${cert.vydavatel}`);

async function posli(popis, castka, overeni) {
  const data = sestavData({ eic: cert.eic, idJednotky: EET_ID_JEDNOTKY, pokladna: 'POKL-TEST', poradCis: `T${Date.now() % 1e9}${castka < 0 ? 'S' : ''}`, cas: new Date(), castka });
  const obalka = podepisZpravu(trzbaXml(hlavickaPokusu(1, overeni), data), cert);
  const t0 = Date.now();
  const r = await odesliZpravu(obalka, { prostredi: 'playground', timeoutMs: 15000 });
  console.log(`${popis}: ${JSON.stringify(r)} (${Date.now() - t0} ms)`);
  return r;
}
await posli('overeni=true, +100.00', 100, true);
if (ostre) {
  await posli('tržba +123.50', 123.5, false);
  await posli('storno −123.50', -123.5, false);
}

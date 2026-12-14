// EET 2.0: zpracování odpovědi <v4:Odpoved> (XSD v4.1, popis rozhraní §3.4–3.5).
//
// Úspěch: Potvrzeni@pok (+ volitelně test="true"), Hlavicka@dat_prij, 0–10 Varovani.
// Chyba:  Chyba@kod s textem. Kód 0 = ověřovací režim v pořádku (bez POK).
// Odpověď serveru je cizí vstup: nic z ní se nevykonává, délky se ořezávají.
// Podpis odpovědi (zařízení FS) se neověřuje; není to v dokumentaci uložené jako povinnost klienta.

import { parseXml, najdiHluboko, najdi, potomci, textPrvku, atribut, type XmlEl } from './xml.ts';
import { NS_TRZBA, RE_UUID } from './zprava.ts';

export const RE_POK = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}-[0-9a-fA-F]{2}$/;

export interface Varovani { kod: number; text: string }

export type VysledekOdpovedi =
  | { druh: 'potvrzeno'; pok: string; test: boolean; uuid: string | null; datPrij: string | null; varovani: Varovani[] }
  /** Kód chyby 0 při overeni="true": zpráva by prošla, nic se neevidovalo. */
  | { druh: 'overeno'; uuid: string | null; varovani: Varovani[] }
  | { druh: 'chyba'; kod: number; text: string; uuid: string | null; varovani: Varovani[] }
  /** SOAP Fault, ne XML nebo tvar, který neznáme. */
  | { druh: 'nesrozumitelna'; duvod: string };

const ořež = (s: string, n = 300) => s.replace(/\s+/g, ' ').trim().slice(0, n);

function varovaniZ(o: XmlEl): Varovani[] {
  return potomci(o).filter(c => c.local === 'Varovani').slice(0, 10).map(v => ({
    kod: parseInt(atribut(v, 'kod_varov') ?? '', 10), text: ořež(textPrvku(v)),
  })).filter(v => Number.isInteger(v.kod));
}

export function zpracujOdpoved(xml: string): VysledekOdpovedi {
  let koren: XmlEl;
  try { koren = parseXml(xml); } catch (e) { return { druh: 'nesrozumitelna', duvod: ořež(String((e as Error).message), 120) }; }
  const fault = najdiHluboko(koren, 'Fault');
  if (fault) return { druh: 'nesrozumitelna', duvod: `SOAP Fault: ${ořež(textPrvku(najdiHluboko(fault, 'faultstring') ?? fault), 160)}` };
  const o = najdiHluboko(koren, 'Odpoved');
  if (!o) return { druh: 'nesrozumitelna', duvod: 'Chybí element Odpoved.' };
  if (o.nsScope.get(o.prefix) !== NS_TRZBA) return { druh: 'nesrozumitelna', duvod: 'Odpověď má cizí jmenný prostor.' };

  const hl = najdi(o, null, 'Hlavicka');
  const uuidRaw = hl ? atribut(hl, 'uuid_zpravy') : null;
  const uuid = uuidRaw && RE_UUID.test(uuidRaw) ? uuidRaw : null;
  const varovani = varovaniZ(o);

  const pot = najdi(o, null, 'Potvrzeni');
  if (pot) {
    const pok = atribut(pot, 'pok');
    if (!pok || !RE_POK.test(pok)) return { druh: 'nesrozumitelna', duvod: 'POK má neplatný tvar.' };
    return { druh: 'potvrzeno', pok, test: atribut(pot, 'test') === 'true', uuid, datPrij: hl ? atribut(hl, 'dat_prij') : null, varovani };
  }
  const ch = najdi(o, null, 'Chyba');
  if (ch) {
    const kod = parseInt(atribut(ch, 'kod') ?? '', 10);
    if (!Number.isInteger(kod)) return { druh: 'nesrozumitelna', duvod: 'Chyba bez kódu.' };
    if (kod === 0) return { druh: 'overeno', uuid, varovani };
    return { druh: 'chyba', kod, text: ořež(textPrvku(ch)), uuid, varovani };
  }
  return { druh: 'nesrozumitelna', duvod: 'Odpověď nemá Potvrzeni ani Chyba.' };
}

/** Jsou to hodnoty z playgroundu (POK končí „-ff“, není platný)? */
export const jePokZPlaygroundu = (pok: string): boolean => /-ff$/i.test(pok);

/** Význam kódů chyb z popisu rozhraní §3.5; jiné jsou rezervované. */
export const POPIS_CHYB: Record<number, string> = {
  [-1]: 'Dočasná technická chyba, zprávu poslat později.',
  0: 'Ověřovací režim: zpráva je v pořádku.',
  2: 'Neplatné kódování XML.',
  3: 'Zpráva nesplňuje XSD.',
  4: 'Neplatný podpis.',
  6: 'Neplatná struktura EIČ.',
  7: 'Zpráva je příliš velká.',
  8: 'Zpráva nebyla zpracována (technická nebo datová chyba).',
};

/** Přechodná (zkusit znovu) × trvalá (zkusit až po opravě nastavení) chyba serveru. */
export function jeChybaPrechodna(kod: number): boolean {
  return kod === -1 || kod === 8;
}

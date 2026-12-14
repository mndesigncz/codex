// EET 2.0: sestavení datové zprávy <Trzba> (čistá logika, bez sítě a bez databáze).
//
// Zdroj pravdy je XSD v4.1 (EETXMLSchema.xsd, jmenný prostor http://fs.gov.cz/eet/schema/v4).
// Všechno jsou ATRIBUTY, prázdné atributy jsou zakázané (nepovinné se vynechají).
// Názvy atributů jsou doslovně z XSD: uuid_zpravy, dat_odesl, prvni_zaslani, overeni,
// eic_popl, id_jednotky, id_pokl, porad_cis, dat_trzby, celk_trzba (+ nepovinné
// eic_poverujiciho, povereni_vice_popl, urceno_cerp_zuct, cerp_zuct, které nepoužíváme).
//
// Opakované odeslání téže tržby: Data zůstanou bajt po bajtu stejná, mění se jen
// uuid_zpravy (nové), dat_odesl (teď) a prvni_zaslani (false). Proto je Data
// a Hlavička rozdělená a Data se ukládají do databáze jako neměnný záznam.

import { randomUUID } from 'node:crypto';
import { escAttr } from './xml.ts';

export const NS_TRZBA = 'http://fs.gov.cz/eet/schema/v4';
export const SOAP_ACTION = 'http://fs.gov.cz/eet/OdeslaniTrzby';
/** Největší povolená zpráva včetně SOAP obálky (popis rozhraní §2.2.3), jinak chyba 7. */
export const MAX_ZPRAVA_BAJTU = 12 * 1024;

// Regulární výrazy z XSD (kotvené, XSD pattern je vždy celý řetězec).
export const RE_EIC = /^CZ[0-9]{8,10}$/;
export const RE_ID_JEDNOTKY = /^[1-9][0-9]{0,8}$/;
export const RE_STRING20 = /^[0-9a-zA-Z.,:;/#\-_ ]{1,20}$/;
export const RE_STRING25 = /^[0-9a-zA-Z.,:;/#\-_ ]{1,25}$/;
export const RE_DATETIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+-]\d\d:\d\d)$/;
export const RE_CASTKA = /^((0|-?[1-9]\d{0,7})\.\d\d|-0\.(0[1-9]|[1-9]\d))$/;
export const RE_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;

/** Data tržby: to, co se při opakování nesmí změnit. */
export interface DataTrzby {
  eic_popl: string;
  id_jednotky: string;
  id_pokl: string;
  porad_cis: string;
  /** Okamžik tržby, už ve tvaru z XSD (YYYY-MM-DDThh:mm:ss±hh:mm). */
  dat_trzby: string;
  /** Už ve tvaru z XSD, dvě desetinná místa. Záporná = storno / vratka. */
  celk_trzba: string;
}

export interface HlavickaZpravy {
  uuid_zpravy: string;
  dat_odesl: string;
  prvni_zaslani: boolean;
  overeni?: boolean;
}

const PRAHA = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** Čas ve tvaru z XSD v pražském čase se správným posunem (+01:00 / +02:00), bez zlomků sekund. */
export function datumEet(d: Date): string {
  if (!Number.isFinite(d.getTime())) throw new Error('Neplatné datum.');
  const sekunda = Math.floor(d.getTime() / 1000) * 1000;
  const p: Record<string, string> = {};
  for (const x of PRAHA.formatToParts(new Date(sekunda))) p[x.type] = x.value;
  const mistni = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const posun = Math.round((mistni - sekunda) / 60000);
  const znam = posun < 0 ? '-' : '+'; const a = Math.abs(posun);
  const hh = String(Math.floor(a / 60)).padStart(2, '0'), mm = String(a % 60).padStart(2, '0');
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${znam}${hh}:${mm}`;
}

/** Částka v Kč na řetězec z XSD (CastkaType): tečka, právě dvě místa, bez „-0.00", |x| < 100 000 000. */
export function castkaEet(kc: number): string {
  if (!Number.isFinite(kc)) throw new Error('Částka není číslo.');
  const halere = Math.round(kc * 100);
  if (Math.abs(halere) >= 100_000_000 * 100) throw new Error('Částka je mimo povolený rozsah EET.');
  if (halere === 0) return '0.00';
  const znam = halere < 0 ? '-' : '';
  const a = Math.abs(halere);
  return `${znam}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

/** Z EET řetězce zpět na haléře (celé číslo), pro kontroly a součty. */
export const castkaNaHalere = (s: string): number => Math.round(parseFloat(s) * 100);

export function novyUuid(): string {
  return randomUUID(); // verze 4, varianta 8/9/a/b, 36 znaků
}

/** Seznam porušení pravidel XSD pro Data (prázdný = v pořádku). Zprávy jsou technické, pro log a testy. */
export function zkontrolujData(d: DataTrzby): string[] {
  const e: string[] = [];
  if (!RE_EIC.test(d.eic_popl)) e.push('eic_popl');
  if (!RE_ID_JEDNOTKY.test(d.id_jednotky)) e.push('id_jednotky');
  if (!RE_STRING20.test(d.id_pokl)) e.push('id_pokl');
  if (!RE_STRING25.test(d.porad_cis)) e.push('porad_cis');
  if (!RE_DATETIME.test(d.dat_trzby)) e.push('dat_trzby');
  if (!RE_CASTKA.test(d.celk_trzba)) e.push('celk_trzba');
  return e;
}

export function zkontrolujHlavicku(h: HlavickaZpravy): string[] {
  const e: string[] = [];
  if (!RE_UUID.test(h.uuid_zpravy)) e.push('uuid_zpravy');
  if (!RE_DATETIME.test(h.dat_odesl)) e.push('dat_odesl');
  return e;
}

/** Sestaví Data z lidských vstupů (Kč jako číslo, okamžik jako Date) a ověří je proti XSD. */
export function sestavData(v: { eic: string; idJednotky: string | number; pokladna: string; poradCis: string; cas: Date; castka: number }): DataTrzby {
  const d: DataTrzby = {
    eic_popl: v.eic, id_jednotky: String(v.idJednotky).trim(), id_pokl: v.pokladna, porad_cis: v.poradCis,
    dat_trzby: datumEet(v.cas), celk_trzba: castkaEet(v.castka),
  };
  const chyby = zkontrolujData(d);
  if (chyby.length) throw new ChybaZpravy(chyby);
  return d;
}

export class ChybaZpravy extends Error {
  pole: string[];
  constructor(pole: string[]) { super(`Neplatná pole zprávy EET: ${pole.join(', ')}`); this.pole = pole; }
}

/**
 * Element <v4:Trzba> v kanonickém tvaru (atributy podle abecedy, jako ve vzorovém souboru
 * CZ00000019.eet.v4.req.xml). Předpona v4 je deklarovaná na obálce.
 */
export function trzbaXml(h: HlavickaZpravy, d: DataTrzby): string {
  const chyby = [...zkontrolujHlavicku(h), ...zkontrolujData(d)];
  if (chyby.length) throw new ChybaZpravy(chyby);
  const a = (o: Record<string, string | undefined>) => Object.keys(o).sort()
    .filter(k => o[k] !== undefined && o[k] !== '')
    .map(k => ` ${k}="${escAttr(o[k] as string)}"`).join('');
  const hlavicka = a({
    dat_odesl: h.dat_odesl, overeni: h.overeni === undefined ? undefined : String(h.overeni),
    prvni_zaslani: String(h.prvni_zaslani), uuid_zpravy: h.uuid_zpravy,
  });
  const data = a({
    celk_trzba: d.celk_trzba, dat_trzby: d.dat_trzby, eic_popl: d.eic_popl,
    id_jednotky: d.id_jednotky, id_pokl: d.id_pokl, porad_cis: d.porad_cis,
  });
  return `<v4:Trzba><v4:Hlavicka${hlavicka}/><v4:Data${data}/></v4:Trzba>`;
}

/** Hlavička nového pokusu: vždy nový UUID a čas odeslání; `pokus` = kolikátý pokus (1 = první). */
export function hlavickaPokusu(pokus: number, overeni = false, ted: Date = new Date()): HlavickaZpravy {
  return { uuid_zpravy: novyUuid(), dat_odesl: datumEet(ted), prvni_zaslani: pokus <= 1, ...(overeni ? { overeni: true } : {}) };
}

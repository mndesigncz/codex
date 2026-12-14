// EET 2.0: odeslání podepsané zprávy na službu FS a rozlišení přechodných × trvalých chyb.
//
// Bez mTLS (certifikát pokladny slouží jen k podpisu). HTTPS, POST, SOAP 1.1,
// Content-Type text/xml; charset=utf-8, SOAPAction „http://fs.gov.cz/eet/OdeslaniTrzby“.
// Mezní doba odezvy je podle zákona (§19) aspoň 2 s; online cesta čeká 2,5 s, pak se tržba
// nechá ve frontě (§20: odeslat bez prodlení po odpadnutí příčiny, nejpozději do 48 h).

import { zpracujOdpoved, jeChybaPrechodna, type VysledekOdpovedi, type Varovani } from './odpoved.ts';
import { SOAP_ACTION } from './zprava.ts';

export type Prostredi = 'playground' | 'production';

export const ADRESY: Record<Prostredi, string> = {
  production: 'https://trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4',
  playground: 'https://pg.trzbyeet.gov.cz/eet/services/EETServiceSOAP/v4',
};

export const TIMEOUT_ONLINE_MS = 2500;
export const TIMEOUT_FRONTA_MS = 8000;

/** Které prostředí se použije: EET_PROSTREDI v env má přednost, jinak podle certifikátu (playground × ostrý). */
export function zvolProstredi(zCertifikatu: Prostredi | null | undefined, env: string | undefined = process.env.EET_PROSTREDI): Prostredi {
  if (env === 'production' || env === 'playground') return env;
  return zCertifikatu === 'production' ? 'production' : 'playground';
}

export type VysledekOdeslani =
  | { ok: true; pok: string; test: boolean; varovani: Varovani[]; trace: string | null; overeno?: false }
  /** Ověřovací režim (overeni="true") prošel (kód 0). */
  | { ok: true; overeno: true; varovani: Varovani[]; trace: string | null }
  | { ok: false; prechodna: boolean; duvod: string; kod: number | null; http: number | null; trace: string | null };

export interface MoznostiOdeslani {
  prostredi: Prostredi;
  timeoutMs?: number;
  /** Pro testy: náhrada za fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Pošle hotovou obálku. Nikdy nevyhazuje: síť, timeout i nesmysl od serveru se vrátí jako ok:false.
 * `prechodna` = má smysl zkusit znovu bez zásahu člověka. Trvalá chyba (špatný podpis, XSD, EIČ) potřebuje
 * opravu nastavení nebo certifikátu, ale tržba se přesto nesmí ztratit (fronta ji zkouší dál, řidčeji).
 */
export async function odesliZpravu(obalka: string, m: MoznostiOdeslani): Promise<VysledekOdeslani> {
  const f = m.fetchImpl ?? fetch;
  const ac = new AbortController();
  const casovac = setTimeout(() => ac.abort(), m.timeoutMs ?? TIMEOUT_ONLINE_MS);
  let res: Response;
  try {
    res = await f(ADRESY[m.prostredi], {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${SOAP_ACTION}"`, Accept: 'text/xml' },
      body: obalka, signal: ac.signal, redirect: 'error', cache: 'no-store',
    });
  } catch (e) {
    clearTimeout(casovac);
    const prerusene = (e as Error)?.name === 'AbortError';
    return { ok: false, prechodna: true, duvod: prerusene ? 'timeout' : 'sit', kod: null, http: null, trace: null };
  }
  let telo = '';
  try { telo = (await res.text()).slice(0, 200_000); } catch { /* čtení těla přerušeno */ }
  clearTimeout(casovac);
  const trace = (res.headers.get('X-Global-Transaction-Id') ?? '').slice(0, 64) || null;
  return vyhodnot(res.status, telo, trace);
}

/** Čisté vyhodnocení odpovědi (HTTP stav + tělo), aby šlo testovat bez sítě. */
export function vyhodnot(http: number, telo: string, trace: string | null = null): VysledekOdeslani {
  const v: VysledekOdpovedi = zpracujOdpoved(telo);
  switch (v.druh) {
    case 'potvrzeno': return { ok: true, pok: v.pok, test: v.test, varovani: v.varovani, trace };
    case 'overeno': return { ok: true, overeno: true, varovani: v.varovani, trace };
    case 'chyba': return { ok: false, prechodna: jeChybaPrechodna(v.kod), duvod: `chyba ${v.kod}`, kod: v.kod, http, trace };
    case 'nesrozumitelna':
      // 5xx, 429, 408 a prázdné/nesmyslné tělo bývají dočasné (výpadek, load balancer, zpráva nedorazila).
      // Ostatní 4xx bez Odpovědi jsou chybná žádost, ale tržbu to nesmí zahodit — rozhodne fronta.
      return { ok: false, prechodna: http >= 500 || http === 429 || http === 408 || http === 200, duvod: `http ${http}: ${v.duvod}`.slice(0, 200), kod: null, http, trace };
  }
}

// EET 2.0: fronta tržeb k odeslání (outbox) nad tabulkami eet_records a eet_certificates.
//
// Tok: terminál při zaplacení účtu zavolá zaevidujTrzbu(). Ta tržbu NEJDŘÍV uloží (neměnné Data:
// porad_cis, dat_trzby, částka, EIČ, jednotka, pokladna) a teprve potom zkusí online odeslání
// s krátkým timeoutem. Co se nepotvrdí, dožene odesliCekajici() (cron, tik z otevřené aplikace).
// zaevidujTrzbu nikdy nevyhazuje: placení se kvůli EET nesmí zablokovat.

import { neon } from '@neondatabase/serverless';
import { seal, open } from '../secretBox';
import { nastaveniTerminalu, pokladnaTymu } from '../terminalUctyDb';
import { nactiP12, podepisZpravu, ChybaCertifikatu, type NactenyCertifikat } from './podpis.ts';
import { trzbaXml, hlavickaPokusu, zkontrolujData, castkaEet, datumEet, type DataTrzby } from './zprava.ts';
import { odesliZpravu, zvolProstredi, TIMEOUT_ONLINE_MS, TIMEOUT_FRONTA_MS, type Prostredi } from './klient.ts';
import { eetRozhodnuti } from '../terminalPravidla';
import { poOdeslani, alarmFronty, dnuDoKonceCertifikatu, odkladMin, ODKLAD_BEZ_CERTIFIKATU_MIN, ODKLAD_TRVALA_MIN, CERTIFIKAT_UPOZORNIT_DNU, type StavAlarmu } from './planovac.ts';

const sql = neon(process.env.DATABASE_URL!);

export interface VstupTrzby {
  /** Stabilní odkaz na doklad v Terminálu (např. uid účtu); podle něj je zápis idempotentní. */
  billRef: string;
  /** Pořadové číslo dokladu (u storna NOVÉ číslo). */
  porad_cis: string;
  /** Částka v Kč včetně DPH; u storna / vratky záporná. */
  castka: number;
  /** Okamžik přijetí platby. */
  cas: Date;
  /** Přepsání nastavení podniku (jinak eet_provozovna / eet_pokladna z nastavení Terminálu). */
  provozovna?: string;
  pokladna?: string;
  /** Vratka již evidované tržby: ukládá se do fronty i při vypnutém / rozbitém EET (v EET jinak zůstane vyšší tržba než skutečná). */
  vynutit?: boolean;
}

export type VysledekZaevidovani =
  | { stav: 'vypnuto' }
  /** EET je zapnuté, ale nastavení není dokončené (certifikát, ID provozovny, ID pokladny): nic se nefrontuje. */
  | { stav: 'nenastaveno' }
  | { stav: 'sent'; pok: string; test: boolean }
  | { stav: 'pending'; duvod: string | null }
  | { stav: 'error'; duvod: string };

interface Radek {
  id: number; team_id: number; bill_ref: string; eic: string | null; provozovna: string | null; pokladna: string | null;
  porad_cis: string; dat_trzby: Date | string; celk_trzba: string | number; state: string; pok: string | null; tries: number;
  last_error: string | null; first_sent_at: Date | string | null; next_try_at: Date | string; created_at: Date | string;
}

// ---- certifikát (rozšifrovaný a načtený se drží v paměti instance jen krátce) ----

interface UlozenyCert { cert: NactenyCertifikat; prostredi: Prostredi; platiDo: Date; nahrano: string }
const cache = new Map<number, { at: number; v: UlozenyCert | null }>();
const TTL_MS = 5 * 60_000;

export const zneplatniCertifikat = (teamId: number) => { cache.delete(teamId); };

function bajty(v: unknown): Buffer | null {
  if (v == null) return null;
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (typeof v === 'string') return Buffer.from(v.startsWith('\\x') ? v.slice(2) : v, v.startsWith('\\x') ? 'hex' : 'utf8');
  return null;
}

/** Zašifruje p12 (base64) a heslo; bez klíče pro secretBox se NEUKLÁDÁ (certifikát nesmí ležet čitelně). */
export function zasifrujCertifikat(p12: Buffer, heslo: string): { p12Hex: string; heslo: string } | null {
  const a = seal(p12.toString('base64')), b = seal(heslo);
  if (!a?.startsWith('enc:v1:') || !b?.startsWith('enc:v1:')) return null;
  return { p12Hex: '\\x' + Buffer.from(a, 'utf8').toString('hex'), heslo: b };
}

export async function nactiCertifikatTymu(teamId: number): Promise<UlozenyCert | null> {
  const hit = cache.get(teamId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v;
  const [r] = await sql`SELECT p12, password, prostredi, valid_to, uploaded_at FROM eet_certificates WHERE team_id = ${teamId}` as any[];
  let v: UlozenyCert | null = null;
  if (r) {
    const b64 = open(bajty(r.p12)?.toString('utf8') ?? null), heslo = open(r.password);
    if (b64 && heslo != null) {
      try {
        const cert = nactiP12(Buffer.from(b64, 'base64'), heslo);
        v = { cert, prostredi: r.prostredi === 'production' ? 'production' : 'playground', platiDo: new Date(r.valid_to), nahrano: String(r.uploaded_at) };
      } catch (e) {
        console.error('eet: uložený certifikát nejde načíst', e instanceof ChybaCertifikatu ? e.kod : 'jiná chyba');
      }
    }
  }
  cache.set(teamId, { at: Date.now(), v });
  return v;
}

// ---- odeslání jednoho záznamu ----

const jeJednotka = (s: string | null): s is string => !!s && /^[1-9][0-9]{0,8}$/.test(s);

/** Neměnná Data záznamu: stejný výstup při každém pokusu (jen EIČ se dopíše z certifikátu, když chybělo). */
export function dataZRadku(r: Pick<Radek, 'eic' | 'provozovna' | 'pokladna' | 'porad_cis' | 'dat_trzby' | 'celk_trzba'>, eic: string): DataTrzby {
  return {
    eic_popl: eic, id_jednotky: r.provozovna ?? '', id_pokl: r.pokladna ?? '', porad_cis: r.porad_cis,
    dat_trzby: datumEet(new Date(r.dat_trzby)), celk_trzba: castkaEet(Number(r.celk_trzba)),
  };
}

async function odesliRadek(r: Radek, ulozeny: UlozenyCert | null, timeoutMs: number): Promise<VysledekZaevidovani> {
  const ted = new Date();
  // Dokud se zpráva nikdy neodeslala, Data ještě nikdo neviděl: chybějící evidenční jednotku / pokladnu
  // z nastavení lze doplnit (jinak by tržba z doby před nastavením EET zůstala navždy v chybě).
  if (r.tries === 0 && (!jeJednotka(r.provozovna) || !r.pokladna)) {
    const n = await nastaveniTerminalu(Number(r.team_id));
    const provozovna = jeJednotka(r.provozovna) ? r.provozovna : (n.eetProvozovna ?? '').trim() || null;
    const pokladna = r.pokladna || pokladnaTymu(n);
    if (provozovna !== r.provozovna || pokladna !== r.pokladna) {
      await sql`UPDATE eet_records SET provozovna = ${provozovna}, pokladna = ${pokladna} WHERE id = ${r.id} AND tries = 0 AND state <> 'sent'`;
      r = { ...r, provozovna, pokladna };
    }
  }
  const odloz = async (state: 'pending' | 'error', chyba: string, min: number, tries = r.tries) => {
    await sql`UPDATE eet_records SET state = ${state}, last_error = ${chyba}, tries = ${tries}, next_try_at = ${new Date(ted.getTime() + min * 60_000).toISOString()} WHERE id = ${r.id} AND state <> 'sent'`;
  };
  if (!ulozeny) { await odloz('pending', 'chybí certifikát', ODKLAD_BEZ_CERTIFIKATU_MIN); return { stav: 'pending', duvod: 'chybí certifikát' }; }
  const eic = r.eic ?? ulozeny.cert.eic;
  if (!eic) { await odloz('error', 'certifikát nemá EIČ v CN', ODKLAD_TRVALA_MIN); return { stav: 'error', duvod: 'certifikát nemá EIČ v CN' }; }
  const data = dataZRadku(r, eic);
  const spatna = zkontrolujData(data);
  if (spatna.length) { const d = `neplatná pole: ${spatna.join(', ')}`; await odloz('error', d, ODKLAD_TRVALA_MIN); return { stav: 'error', duvod: d }; }

  const obalka = podepisZpravu(trzbaXml(hlavickaPokusu(r.tries + 1, false, ted), data), ulozeny.cert);
  const v = await odesliZpravu(obalka, { prostredi: zvolProstredi(ulozeny.prostredi), timeoutMs });
  const z = poOdeslani(r.tries, v, ted);
  if (v.ok && !v.overeno) {
    await sql`UPDATE eet_records SET state = 'sent', pok = ${z.pok}, tries = ${z.tries}, last_error = NULL, eic = ${eic}, first_sent_at = COALESCE(first_sent_at, NOW()), next_try_at = NOW() WHERE id = ${r.id}`;
    return { stav: 'sent', pok: v.pok, test: v.test };
  }
  await sql`UPDATE eet_records SET state = ${z.state}, tries = ${z.tries}, last_error = ${z.lastError}, eic = ${eic}, next_try_at = ${z.nextTryAt!.toISOString()} WHERE id = ${r.id} AND state <> 'sent'`;
  return z.state === 'error' ? { stav: 'error', duvod: z.lastError ?? 'chyba' } : { stav: 'pending', duvod: z.lastError };
}

// ---- veřejné rozhraní ----

/**
 * Zaeviduje tržbu a zkusí ji hned poslat (online cesta, timeout 2,5 s). Idempotentní podle billRef.
 * Nikdy nevyhazuje; selhání uložení vrátí stav 'error' (volající to zaloguje, platba proběhla).
 */
export async function zaevidujTrzbu(teamId: number, v: VstupTrzby): Promise<VysledekZaevidovani> {
  try {
    const n = await nastaveniTerminalu(teamId);
    if (!n.eetEnabled && !v.vynutit) return { stav: 'vypnuto' };
    const provozovna = (v.provozovna ?? n.eetProvozovna ?? '').trim() || null;
    const pokladna = (v.pokladna ?? pokladnaTymu(n)).trim() || null;
    const ulozeny = await nactiCertifikatTymu(teamId);
    // Volitelné EET: bez dokončeného nastavení se nic neukládá (platba proběhne, účtenka je beze změny).
    if (!v.vynutit && !eetRozhodnuti({ zapnuto: true, certifikat: !!ulozeny, provozovna, pokladna: n.eetPokladna }).aktivni) return { stav: 'nenastaveno' };
    const eic = ulozeny?.cert.eic ?? null;
    const celk = castkaEet(v.castka);
    const kus = { eic, provozovna, pokladna, porad_cis: v.porad_cis, dat_trzby: v.cas, celk_trzba: celk };
    // Zjevně neplatná data se uloží taky (tržba se nesmí ztratit), jen se hned označí chybou k opravě nastavení.
    const spatna = eic ? zkontrolujData(dataZRadku(kus, eic)) : [!jeJednotka(provozovna) ? 'id_jednotky' : ''].filter(Boolean);
    const [vlozeno] = await sql`
      INSERT INTO eet_records (team_id, bill_ref, eic, provozovna, pokladna, porad_cis, dat_trzby, celk_trzba, state, next_try_at, last_error)
      VALUES (${teamId}, ${v.billRef}, ${eic}, ${provozovna}, ${pokladna}, ${v.porad_cis}, ${v.cas.toISOString()}, ${celk}, ${spatna.length ? 'error' : 'pending'},
              NOW() + INTERVAL '2 minutes', ${spatna.length ? `neplatná pole: ${spatna.join(', ')}` : null})
      ON CONFLICT (team_id, bill_ref) DO NOTHING
      RETURNING *` as any[];
    if (!vlozeno) {
      const [stary] = await sql`SELECT state, pok, last_error FROM eet_records WHERE team_id = ${teamId} AND bill_ref = ${v.billRef}` as any[];
      if (stary?.state === 'sent') return { stav: 'sent', pok: String(stary.pok), test: /-ff$/i.test(String(stary.pok)) };
      return stary?.state === 'error' ? { stav: 'error', duvod: String(stary.last_error ?? 'chyba') } : { stav: 'pending', duvod: stary?.last_error ?? null };
    }
    if (spatna.length) return { stav: 'error', duvod: `neplatná pole: ${spatna.join(', ')}` };
    return await odesliRadek(vlozeno as Radek, ulozeny, TIMEOUT_ONLINE_MS);
  } catch (e) {
    console.error('eet: tržbu se nepodařilo zaevidovat', (e as { code?: string })?.code ?? (e as Error)?.message);
    return { stav: 'error', duvod: 'uložení selhalo' };
  }
}

export type VysledekOvereni =
  | { stav: 'ok'; varovani: { kod: number; text: string }[]; prostredi: Prostredi }
  | { stav: 'chyba'; duvod: string; prostredi: Prostredi }
  | { stav: 'bez_certifikatu' | 'bez_nastaveni'; duvod: string };

/**
 * Ověřovací zpráva (overeni="true"): server zprávu zkontroluje (podpis, EIČ, evidenční jednotka), ale NIC neeviduje a nevrací POK.
 * Nic se neukládá do fronty. Tlačítko „Odeslat ověřovací zprávu“ v nastavení; hodí se po nahrání certifikátu a po změně jednotky.
 */
export async function overSpojeni(teamId: number): Promise<VysledekOvereni> {
  const n = await nastaveniTerminalu(teamId);
  const ulozeny = await nactiCertifikatTymu(teamId);
  if (!ulozeny || !ulozeny.cert.eic) return { stav: 'bez_certifikatu', duvod: 'Nejdřív nahraj certifikát pokladny.' };
  const provozovna = (n.eetProvozovna ?? '').trim();
  if (!jeJednotka(provozovna)) return { stav: 'bez_nastaveni', duvod: 'Vyplň číslo evidenční jednotky (provozovny).' };
  const prostredi = zvolProstredi(ulozeny.prostredi);
  const ted = new Date();
  const data = dataZRadku({ eic: ulozeny.cert.eic, provozovna, pokladna: pokladnaTymu(n), porad_cis: 'OVERENI', dat_trzby: ted, celk_trzba: 0 }, ulozeny.cert.eic);
  const spatna = zkontrolujData(data);
  if (spatna.length) return { stav: 'chyba', duvod: `neplatná pole: ${spatna.join(', ')}`, prostredi };
  const obalka = podepisZpravu(trzbaXml(hlavickaPokusu(1, true, ted), data), ulozeny.cert);
  const v = await odesliZpravu(obalka, { prostredi, timeoutMs: TIMEOUT_FRONTA_MS });
  if (v.ok) return { stav: 'ok', varovani: v.varovani, prostredi };
  return { stav: 'chyba', duvod: v.duvod, prostredi };
}

export interface VysledekBehu { vybrano: number; odeslano: number; zbyva: number; nestihnuto: boolean }

/**
 * Dožene neodeslané tržby (nejstarší první). Bere jen záznamy, kterým vypršel next_try_at (a hned si je
 * „zamkne“ posunem o 3 min, takže souběžné běhy je neposílají dvakrát). Bez teamId projde všechny podniky.
 */
export async function odesliCekajici(teamId?: number, opt: { limit?: number; rozpocetMs?: number } = {}): Promise<VysledekBehu> {
  const start = Date.now(), rozpocet = opt.rozpocetMs ?? 45_000, limit = opt.limit ?? 40;
  const radky = await sql`
    UPDATE eet_records SET next_try_at = NOW() + INTERVAL '3 minutes'
    WHERE id IN (
      SELECT id FROM eet_records
      WHERE state <> 'sent' AND next_try_at <= NOW() AND (${teamId ?? null}::int IS NULL OR team_id = ${teamId ?? null}::int)
      ORDER BY dat_trzby LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING *` as any[];
  radky.sort((a, b) => +new Date(a.dat_trzby) - +new Date(b.dat_trzby));
  let odeslano = 0, i = 0;
  for (; i < radky.length; i++) {
    if (Date.now() - start > rozpocet) break;
    const r = radky[i] as Radek;
    try {
      const out = await odesliRadek(r, await nactiCertifikatTymu(Number(r.team_id)), TIMEOUT_FRONTA_MS);
      if (out.stav === 'sent') odeslano++;
    } catch (e) {
      console.error('eet: odeslání záznamu selhalo', (e as Error)?.message);
      const min = odkladMin(r.tries + 1, true);
      await sql`UPDATE eet_records SET tries = tries + 1, last_error = 'vnitřní chyba', next_try_at = ${new Date(Date.now() + min * 60_000).toISOString()} WHERE id = ${r.id} AND state <> 'sent'`;
    }
  }
  // Nestihnuté vrátit do hry dřív než za 3 minuty.
  const nestihnute = radky.slice(i).map(r => r.id);
  if (nestihnute.length) await sql`UPDATE eet_records SET next_try_at = NOW() WHERE id = ANY(${nestihnute}::int[]) AND state <> 'sent'`;
  const [z] = await sql`SELECT COUNT(*)::int AS n FROM eet_records WHERE state <> 'sent' AND (${teamId ?? null}::int IS NULL OR team_id = ${teamId ?? null}::int)` as any[];
  return { vybrano: radky.length, odeslano, zbyva: Number(z?.n ?? 0), nestihnuto: nestihnute.length > 0 };
}

export interface StavEet {
  certifikat: null | { eic: string | null; platiDo: string; dnuZbyva: number; prosly: boolean; brzyVyprsi: boolean; prostredi: Prostredi; nahrano: string };
  prostredi: Prostredi;
  cekajici: number;
  chybnych: number;
  nejstarsiHodin: number | null;
  alarm: StavAlarmu;
  posledniChyba: string | null;
}

/** Souhrn pro UI (bez tajemství). Neodeslané = state <> 'sent'. */
export async function stavEet(teamId: number): Promise<StavEet> {
  const ted = new Date();
  const [c] = await sql`SELECT eic, valid_to, prostredi, uploaded_at FROM eet_certificates WHERE team_id = ${teamId}` as any[];
  const [s] = await sql`
    SELECT COUNT(*)::int AS cekajici, COUNT(*) FILTER (WHERE state = 'error')::int AS chybnych, MIN(dat_trzby) AS nejstarsi
    FROM eet_records WHERE team_id = ${teamId} AND state <> 'sent'` as any[];
  const [e] = await sql`SELECT last_error FROM eet_records WHERE team_id = ${teamId} AND state <> 'sent' AND last_error IS NOT NULL ORDER BY created_at DESC LIMIT 1` as any[];
  const prostredi = zvolProstredi(c?.prostredi === 'production' ? 'production' : 'playground');
  const nejstarsi = s?.nejstarsi ? new Date(s.nejstarsi) : null;
  const platiDo = c ? new Date(c.valid_to) : null;
  const dnu = platiDo ? dnuDoKonceCertifikatu(platiDo, ted) : 0;
  return {
    certifikat: c && platiDo ? { eic: c.eic ?? null, platiDo: platiDo.toISOString(), dnuZbyva: dnu, prosly: dnu < 0, brzyVyprsi: dnu >= 0 && dnu <= CERTIFIKAT_UPOZORNIT_DNU, prostredi: c.prostredi === 'production' ? 'production' : 'playground', nahrano: new Date(c.uploaded_at).toISOString() } : null,
    prostredi, cekajici: Number(s?.cekajici ?? 0), chybnych: Number(s?.chybnych ?? 0),
    nejstarsiHodin: nejstarsi ? alarmFronty(nejstarsi, ted).hodin : null,
    alarm: alarmFronty(nejstarsi, ted),
    posledniChyba: e?.last_error ? String(e.last_error) : null,
  };
}

/** Týmy, které mají co dohánět nebo certifikát (pro cron). */
export async function tymySFrontou(): Promise<number[]> {
  const r = await sql`SELECT DISTINCT team_id FROM eet_records WHERE state <> 'sent'` as any[];
  return r.map(x => Number(x.team_id));
}

// Terminál na tabletu — úložiště: stav ze serveru, lokální účty, fronta operací a mezipaměť (kolo Terminál UI).
//
// Pravidla, podle kterých to celé funguje:
//  1. Každá změna účtu se nejdřív provede LOKÁLNĚ (klepnutí na dlaždici odpoví hned) a zároveň se zařadí
//     do fronty operací s `uid`. Fronta jde na server dávkou (POST /api/terminal/batch). Server operaci
//     provede nejvýš jednou, takže opakování po výpadku nic nezdvojí.
//  2. Obrazovka nikdy netvrdí, že se něco stalo, když se to nestalo: operace buď server potvrdil
//     (zmizí z fronty), nebo čeká (účet nese `cekaNaOdeslani`, hlavička ukazuje počet), nebo ji server
//     odmítl (zmizí z fronty a obsluha dostane hlášku, účty se srovnají se serverem).
//  3. Fronta se NIKDY nezahazuje potichu: výpadek sítě, 5xx ani odmítnutí celé dávky (relace, tarif)
//     z ní nic neodeberou — jen 4xx u jedné operace říká „tohle server nechce".
//  4. Dokud je ve frontě cokoli, srovnání se serverem se nedělá (přepsalo by lokální změny).
//  5. Otevřené účty, katalog a poslední stav se ukládají do localStorage (vzor lib/kioskOffline.ts):
//     po obnovení stránky bez internetu tablet pokračuje. Účty patří podniku, ne člověku, proto klíč
//     bez jména; kdo operaci provedl, nese každá operace zvlášť (`by` → `actingAs` dávky).
//  6. Zaplacení jde mimo frontu přímo na server (POST …/pay), aby obrazovka dostala číslo a odkaz na
//     účtenku. Jen když se nedovolá, zařadí se `bill.pay` do fronty a obrazovka řekne „čeká na odeslání".

import { okJson, ApiError } from './api.ts';
import { tg } from './i18n/stav.ts';
import {
  aplikuj, novaOperace, telaOperace, rozdelNaDavky, zpracujDavku, zaradDoFronty, aktivniPolozky,
  najdiSlucitelnyRadek, najdiPolozku, novyUuid, zakladZeSpayd, spaydProUcet, variabilniSymbol,
  VYCHOZI_PRAVA, type Op, type TUcet, type TStav, type TKatalog, type UctyPodleUid, type ZakladSpayd, type VysledekOperace,
  type KontextAplikace, type DruhOperace,
} from './terminalKlient.ts';
import type { UhradaViceZpusobu } from './terminalUcet.ts';

const KLIC = 'managero-terminal-v1';
const POLL_MS = 15_000;
const POLL_VYPNUTO_MS = 120_000;
const KATALOG_MS = 60_000;
const MAX_ZAPLACENYCH = 20;
const EET_TIK_MS = 5 * 60_000;

export interface Hlaska { id: number; text: string; tone: 'ok' | 'bad' }

/** Zaplacený účet pro obrazovku účtenky; `cekaNaOdeslani` = platba je jen ve frontě a číslo ještě nemáme. */
export interface Zaplaceno {
  uid: string;
  bill: TUcet;
  receiptUrl: string | null;
  change: number;
  cekaNaOdeslani: boolean;
  loyalty: { ok: boolean; message?: string; error?: string } | null;
}

export interface DenTerminalu {
  day: string; bills: number; total: number; cash: number; qr: number; tips: number; rounding: number; discounts: number;
  moves: { id: number; kind: 'in' | 'out'; amount: number; note: string | null; at: string }[];
  cashIn: number; cashOut: number; expectedCash: number; openBills: number; openTotal: number;
}

export interface TerminalSnap {
  /** Je co ukázat (ze serveru, nebo z mezipaměti). */
  nacteno: boolean;
  nacitam: boolean;
  /** První načtení selhalo a mezipaměť není. */
  chyba: string | null;
  offline: boolean;
  /** Fronta stojí, protože server dávku odmítl jako celek (relace, tarif, vypnutý Terminál). */
  blokovano: string | null;
  stav: TStav | null;
  katalog: TKatalog | null;
  /** Lokální pohled na účty: stav ze serveru + ještě neodeslané operace. */
  ucty: UctyPodleUid;
  fronta: Op[];
  odesilam: boolean;
  hlasky: Hlaska[];
  zaplacene: Record<string, Zaplaceno>;
  den: DenTerminalu | null;
  /** Offline platby, které server nechtěl zapsat (účet se mezitím změnil): peníze jsou vybrané, rozhodne obsluha. Nikdy se tiše nezahazují. */
  kontrola: { op: Op; text: string }[];
  /** Účty, kterým obsluha ukázala předúčet (host chce platit): uid → kdy. Jen tablet, kvůli stavu stolu na plánu. */
  preducet: Record<string, string>;
}

const PRAZDNY: TerminalSnap = {
  nacteno: false, nacitam: false, chyba: null, offline: false, blokovano: null, stav: null, katalog: null, ucty: {}, fronta: [],
  odesilam: false, hlasky: [], zaplacene: {}, den: null, kontrola: [], preducet: {},
};

export type VysledekPlatby =
  | { druh: 'zaplaceno'; zaplaceno: Zaplaceno }
  | { druh: 'ceka'; zaplaceno: Zaplaceno }
  | { druh: 'chyba'; text: string };

// Hlášky, které tablet skládá sám (ne server). Přes tg() a ve slovníku `api` — kontrola překladů je čte z HLASKA_*.
const HLASKA_BEZ_DAT = 'Bez internetu a bez uložených dat. Připoj tablet k síti.';
const HLASKA_BEZ_MENU = 'Bez internetu nejde upravit menu. Zkus to, až se tablet připojí.';
const HLASKA_BEZ_QR = 'Bez internetu a bez uloženého účtu příjemce se QR nedá vytvořit. Platba hotově jde dál.';
const HLASKA_NEULOZENO = 'Uložení se nepovedlo.';

const jeSit = (e: unknown) => !(e instanceof ApiError);

/** Mezipaměť a fronta patří podniku: klíč nese id podniku, ukazatel říká, který podnik tablet používal naposled. */
const klicTymu = (teamId: number | null) => (teamId == null ? KLIC : `${KLIC}:${teamId}`);
const KLIC_AKTIVNI = `${KLIC}:aktivni`;
function cistTym(): number | null {
  try { const n = Number(localStorage.getItem(KLIC_AKTIVNI)); return Number.isInteger(n) && n > 0 ? n : null; } catch { return null; }
}
function psatTym(teamId: number) { try { localStorage.setItem(KLIC_AKTIVNI, String(teamId)); } catch { /* bez úložiště */ } }

function cist(teamId: number | null): any | null {
  try {
    const raw = localStorage.getItem(klicTymu(teamId));
    if (!raw) return null;
    const d = JSON.parse(raw);
    return d && d.v === 1 ? d : null;
  } catch { return null; }
}
function psat(d: unknown, teamId: number | null) {
  try {
    const s = JSON.stringify(d);
    if (s.length < 4_000_000) localStorage.setItem(klicTymu(teamId), s);
  } catch { /* soukromé okno, plné úložiště: tablet jede dál jen z paměti */ }
}

class TerminalStore {
  snap: TerminalSnap = PRAZDNY;
  private listeners = new Set<() => void>();
  private odberatele = 0;
  private casovac: ReturnType<typeof setInterval> | null = null;
  private ulozit: ReturnType<typeof setTimeout> | null = null;
  private bezi = false;
  private flushuje = false;
  private znovuFlush = false;
  private odeslane = new Set<string>();
  /** Zvyšuje se při každé lokální změně; srovnání se serverem, které začalo dřív, se zahodí. */
  private verze = 0;
  private katalogOd = 0;
  private eetTikOd = 0;
  /** Podnik, kterému patří fronta a mezipaměť na tabletu (null = ještě nevíme). */
  private teamId: number | null = null;
  private hlaskaId = 0;
  private qrZaklad: ZakladSpayd | null = null;
  private obnovuji: Promise<void> | null = null;
  private pocitadlo = 0;
  private jednajici: number | null = null;

  /** Kdo u tabletu stojí: práva (storno, sleva, přesun) se berou podle jeho role, proto se s ním stav načítá. */
  nastavJednajiciho(id: number | null) {
    if (this.jednajici === id) return;
    this.jednajici = id;
    if (this.bezi) { this.katalogOd = 0; void this.obnov(); }
  }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = () => this.snap;
  getServerSnapshot = () => PRAZDNY;

  private set(cast: Partial<TerminalSnap>) {
    this.snap = { ...this.snap, ...cast };
    this.listeners.forEach(f => f());
    if (this.ulozit) clearTimeout(this.ulozit);
    this.ulozit = setTimeout(() => this.zapis(), 250);
  }

  private zapis() {
    const s = this.snap;
    if (!s.nacteno) return;
    if (this.teamId == null && s.stav?.teamId != null) this.teamId = Number(s.stav.teamId);
    if (this.teamId == null && s.fronta.length) return; // cizí / neznámý podnik: nepřepisovat, dokud nevíme čí
    psat({
      v: 1, ulozeno: new Date().toISOString(), stav: s.stav, katalog: s.katalog, ucty: s.ucty, fronta: s.fronta, qrZaklad: this.qrZaklad,
      zaplacene: s.zaplacene, den: s.den, kontrola: s.kontrola, preducet: s.preducet,
    }, this.teamId);
    if (this.teamId != null) { psatTym(this.teamId); try { localStorage.removeItem(KLIC); } catch { /* bez úložiště */ } }
  }

  private kontext(): KontextAplikace {
    return { katalog: this.snap.katalog, stoly: this.snap.stav?.tables ?? [], platceDph: !!this.snap.stav?.settings?.vatPayer, teamId: this.teamId ?? this.snap.stav?.teamId ?? null };
  }

  // ----- životní cyklus -----

  /** Spustí načítání a obnovování; volá se z každé komponenty, která store čte, a vrací zastavení. */
  start(): () => void {
    this.odberatele++;
    if (!this.bezi) {
      this.bezi = true;
      this.teamId = cistTym();
      const c = cist(this.teamId);
      if (c && !this.snap.nacteno) {
        this.qrZaklad = c.qrZaklad ?? null;
        this.snap = {
          ...this.snap, nacteno: !!c.stav, stav: c.stav ?? null, katalog: c.katalog ?? null, ucty: c.ucty ?? {}, fronta: Array.isArray(c.fronta) ? c.fronta : [],
          zaplacene: c.zaplacene ?? {}, den: c.den ?? null, kontrola: Array.isArray(c.kontrola) ? c.kontrola : [], preducet: c.preducet && typeof c.preducet === 'object' ? c.preducet : {},
        };
        this.listeners.forEach(f => f());
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('online', this.poPripojeni);
        document.addEventListener('visibilitychange', this.poZobrazeni);
      }
      this.casovac = setInterval(() => { if (document.visibilityState !== 'hidden') void this.tik(); }, POLL_MS);
      void this.tik(true);
    }
    return () => {
      this.odberatele = Math.max(0, this.odberatele - 1);
      if (this.odberatele === 0 && this.bezi) {
        this.bezi = false;
        if (this.casovac) clearInterval(this.casovac);
        this.casovac = null;
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', this.poPripojeni);
          document.removeEventListener('visibilitychange', this.poZobrazeni);
        }
        this.zapis();
      }
    };
  }

  private poPripojeni = () => { void this.tik(true); };
  private poZobrazeni = () => { if (document.visibilityState === 'visible') void this.tik(); };

  /** Jeden obrat: nejdřív odeslat frontu, pak (když je prázdná) srovnat se serverem. */
  private async tik(prvni = false) {
    // Podnik bez Terminálu: stav se ptá jen občas (jednou za dvě minuty), ať tablet zbytečně nezatěžuje server.
    if (!prvni && this.snap.stav && !this.snap.stav.enabled && ++this.pocitadlo % (POLL_VYPNUTO_MS / POLL_MS) !== 0) return;
    // Stará fronta bez podniku (před aktualizací): nejdřív zjistit, čí je, a teprve pak ji odeslat.
    if (this.teamId == null && this.snap.fronta.length) { this.teamId = await this.zjistiTym(); if (this.teamId == null) return; }
    if (this.snap.fronta.length) await this.flush();
    if (!this.snap.fronta.length) await this.obnov(prvni);
    this.eetTik();
  }

  /** Dohnání fronty EET z otevřeného Terminálu (cron na Hobby plánu běží jen jednou denně): nejvýš jednou za 5 minut, jen online a při aktivním EET s čekajícími tržbami. */
  private eetTik() {
    const e = this.snap.stav?.eet;
    if (!e || e.aktivni !== true || !(e.pending > 0) || this.snap.offline) return;
    if (Date.now() - this.eetTikOd < EET_TIK_MS) return;
    this.eetTikOd = Date.now();
    void fetch('/api/eet/tick', { cache: 'no-store' }).catch(() => undefined);
  }

  private async zjistiTym(): Promise<number | null> {
    try {
      const st = await fetch('/api/terminal/state', { cache: 'no-store' }).then(okJson);
      return st?.teamId != null ? Number(st.teamId) : null;
    } catch { return null; /* bez spojení se fronta neposílá, příště */ }
  }

  // ----- načítání ze serveru -----

  obnov(prvni = false): Promise<void> {
    if (this.obnovuji) return this.obnovuji;
    this.obnovuji = this.obnovImpl(prvni).finally(() => { this.obnovuji = null; });
    return this.obnovuji;
  }

  /**
   * Tablet se přihlásil do jiného podniku, než kterému patří fronta a mezipaměť: nic se neodešle ani nesmaže.
   * Cizí data zůstanou v úložišti pod klíčem svého podniku (po návratu se vrátí) a obsluha dostane varování.
   */
  private zmenaTymu(novy: number | null) {
    const stary = this.teamId;
    const pocet = this.snap.fronta.length;
    this.zapis();
    if (this.ulozit) { clearTimeout(this.ulozit); this.ulozit = null; }
    this.teamId = novy;
    const c = novy != null ? cist(novy) : null;
    this.snap = {
      ...PRAZDNY, nacteno: !!c?.stav, stav: c?.stav ?? null, katalog: c?.katalog ?? null, ucty: c?.ucty ?? {}, fronta: Array.isArray(c?.fronta) ? c.fronta : [],
      zaplacene: c?.zaplacene ?? {}, den: c?.den ?? null, kontrola: Array.isArray(c?.kontrola) ? c.kontrola : [], preducet: c?.preducet ?? {},
    };
    this.qrZaklad = c?.qrZaklad ?? null;
    this.katalogOd = 0;
    if (novy != null) psatTym(novy); else { try { localStorage.removeItem(KLIC_AKTIVNI); } catch { /* bez úložiště */ } }
    this.listeners.forEach(f => f());
    if (pocet > 0 && stary !== novy) this.hlaska(tg('Na tabletu čeká neodeslaná fronta z jiného podniku. Neposlala se; zůstane uložená, dokud se do něj tablet nepřihlásí zpět.'), 'bad');
    void this.tik(true);
  }

  private async obnovImpl(prvni: boolean) {
    if (this.snap.fronta.length || this.flushuje) return;
    const verze = this.verze;
    if (!this.snap.nacteno) this.set({ nacitam: true });
    try {
      const stav: TStav = normalizujStav(await fetch(`/api/terminal/state${this.jednajici != null ? `?actingAs=${this.jednajici}` : ''}`, { cache: 'no-store' }).then(okJson));
      if (stav.teamId != null && this.teamId !== stav.teamId) {
        // První start po aktualizaci (starý klíč bez podniku) jen převezme podnik; jinak jde o přepnutí podniku.
        if (this.teamId == null && !this.snap.fronta.length && !this.snap.nacteno) this.teamId = stav.teamId;
        else { this.set({ nacitam: false }); this.zmenaTymu(stav.teamId); return; }
      }
      let katalog = this.snap.katalog;
      if (stav.enabled && (!katalog || Date.now() - this.katalogOd > KATALOG_MS || prvni)) {
        katalog = await fetch('/api/terminal/catalog', { cache: 'no-store' }).then(okJson);
        this.katalogOd = Date.now();
      }
      // Úplné účty: čteme jen ty, které se liší od lokálních (nové, změněné jinde, hosté).
      const ucty: UctyPodleUid = {};
      const koho: string[] = [];
      for (const s of stav.enabled ? stav.bills : []) {
        const m = this.snap.ucty[s.uid];
        const sedi = m && m.status === 'open' && m.summary.total === s.total && aktivniPolozky(m).length === s.items && m.id != null && !m.cekaNaOdeslani;
        if (sedi) ucty[s.uid] = m; else koho.push(s.uid);
      }
      const nactene = await Promise.all(koho.map(uid => fetch(`/api/terminal/bills/${uid}`, { cache: 'no-store' }).then(okJson).then(r => r.bill as TUcet).catch(() => null)));
      nactene.forEach((b, i) => { if (b && b.status === 'open') ucty[b.uid] = b; else if (!b && this.snap.ucty[koho[i]]) ucty[koho[i]] = this.snap.ucty[koho[i]]; });
      // Něco se mezitím změnilo na tabletu: tohle srovnání je zastaralé, příští tik ho udělá znovu.
      if (verze !== this.verze || this.snap.fronta.length) { this.set({ nacitam: false }); return; }
      const preducet = Object.fromEntries(Object.entries(this.snap.preducet).filter(([uid]) => ucty[uid]));
      this.set({ stav, katalog, ucty, preducet, nacteno: true, nacitam: false, chyba: null, offline: false });
      void this.nactiQrZaklad();
    } catch (e) {
      if (jeSit(e)) { this.set({ offline: true, nacitam: false, chyba: this.snap.nacteno ? null : tg(HLASKA_BEZ_DAT) }); return; }
      const text = e instanceof ApiError ? tg(e.message) : tg('Načtení se nepovedlo.');
      this.set({ nacitam: false, offline: false, chyba: this.snap.nacteno ? null : text });
      if (this.snap.nacteno) this.hlaska(text, 'bad');
    }
  }

  /** Údaje příjemce QR Platby uložíme jednou, ať jde QR sestavit i bez internetu (SPAYD si tablet složí sám). */
  private async nactiQrZaklad() {
    if (this.qrZaklad || !this.snap.stav?.settings?.qrReady) return;
    const b = Object.values(this.snap.ucty).find(x => x.status === 'open' && x.id != null && x.summary.total > 0);
    if (!b) return;
    try {
      const j = await fetch(`/api/terminal/bills/${b.uid}/qr?format=json`, { cache: 'no-store' }).then(okJson);
      const z = zakladZeSpayd(String(j.spayd ?? ''));
      if (z) { this.qrZaklad = z; this.zapis(); }
    } catch { /* příště */ }
  }

  async nactiDen(): Promise<void> {
    try {
      const den = await fetch('/api/terminal/day', { cache: 'no-store' }).then(okJson);
      this.set({ den, offline: false });
    } catch (e) {
      if (jeSit(e)) this.set({ offline: true });
      else this.hlaska(e instanceof ApiError ? tg(e.message) : tg('Načtení se nepovedlo.'), 'bad');
    }
  }

  // ----- hlášky -----

  hlaska(text: string, tone: 'ok' | 'bad' = 'bad') {
    const id = ++this.hlaskaId;
    if (this.snap.hlasky.some(h => h.text === text)) return;
    this.set({ hlasky: [...this.snap.hlasky.slice(-2), { id, text, tone }] });
  }
  zavriHlasku(id: number) { this.set({ hlasky: this.snap.hlasky.filter(h => h.id !== id) }); }

  // ----- operace a fronta -----

  /** Provede operaci lokálně a zařadí ji k odeslání. */
  dispatch(druh: DruhOperace, telo: Record<string, any>, by: number | null): Op {
    const op = novaOperace(druh, telo, by);
    this.verze++;
    this.set({ ucty: aplikuj(this.snap.ucty, op, this.kontext()), fronta: zaradDoFronty(this.snap.fronta, op, this.odeslane) });
    void this.flush();
    return op;
  }

  /** Počká, až se fronta odešle (nebo to nejde). Vrací, jestli je prázdná. */
  async odesli(): Promise<boolean> {
    if (this.snap.fronta.length) await this.flush();
    while (this.flushuje) await new Promise(r => setTimeout(r, 40));
    return this.snap.fronta.length === 0;
  }

  private async flush(): Promise<void> {
    if (this.flushuje) { this.znovuFlush = true; return; }
    this.flushuje = true;
    this.set({ odesilam: true });
    try {
      do {
        this.znovuFlush = false;
        const fronta = this.snap.fronta;
        if (!fronta.length) break;
        let pokracovat = true;
        for (const davka of rozdelNaDavky(fronta)) {
          davka.ops.forEach(o => this.odeslane.add(o.opId));
          let res: Response;
          try {
            res = await fetch('/api/terminal/batch', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ops: davka.ops.map(telaOperace), ...(this.teamId != null ? { teamId: this.teamId } : {}), ...(davka.by != null ? { actingAs: davka.by } : {}) }),
            });
          } catch {
            davka.ops.forEach(o => this.odeslane.delete(o.opId));
            this.set({ offline: true });
            pokracovat = false;
            break;
          }
          let telo: any = null;
          try { telo = await res.json(); } catch { /* HTML od proxy */ }
          if (!res.ok || !Array.isArray(telo?.results)) {
            davka.ops.forEach(o => this.odeslane.delete(o.opId));
            // Dávku server nevzal jako celek: nic z fronty nemažeme, hlavička řekne proč.
            if (res.status === 409 && telo?.code === 'team_mismatch') { void this.zjistiTym().then(t => this.zmenaTymu(t)); pokracovat = false; break; }
            const text = typeof telo?.error === 'string' ? tg(telo.error) : tg('Server právě nestíhá.');
            this.set({ blokovano: res.status >= 500 ? null : text, offline: res.status >= 500 });
            pokracovat = false;
            break;
          }
          const z = zpracujDavku(davka.ops, telo.results as VysledekOperace[]);
          // Server se do časového rozpočtu nevešel: zbytek zůstává ve frontě a jde další dávkou.
          if (Number(telo.remaining) > 0 && telo.results.length > 0) this.znovuFlush = true;
          const hotovo = new Set([...z.hotove, ...z.odmitnute.map(x => x.op.opId)]);
          davka.ops.forEach(o => this.odeslane.delete(o.opId));
          const zaplacene = { ...this.snap.zaplacene };
          davka.ops.forEach((op, i) => {
            const r = (telo.results as VysledekOperace[]).find(x => x.index === i);
            if (op.type === 'bill.pay' && r?.ok && zaplacene[op.billUid]) {
              zaplacene[op.billUid] = { ...zaplacene[op.billUid], receiptUrl: r.receiptUrl ?? zaplacene[op.billUid].receiptUrl, cekaNaOdeslani: false,
                bill: { ...zaplacene[op.billUid].bill, number: r.number ?? zaplacene[op.billUid].bill.number, cekaNaOdeslani: false } };
            }
          });
          this.set({ fronta: this.snap.fronta.filter(o => !hotovo.has(o.opId)), zaplacene, offline: false, blokovano: null });
          // Offline platba, kterou server nezapsal, protože se účet změnil: nezahazovat, dát ke kontrole.
          const kKontrole = z.odmitnute.filter(x => x.op.type === 'bill.pay' && x.code === 'offline_review');
          if (kKontrole.length) {
            const zap = { ...this.snap.zaplacene };
            for (const x of kKontrole) delete zap[x.op.billUid];
            this.set({ kontrola: [...this.snap.kontrola, ...kKontrole.map(x => ({ op: x.op, text: x.error }))], zaplacene: zap });
          }
          for (const x of z.odmitnute) {
            if (kKontrole.includes(x)) continue;
            this.hlaska(tg(x.error), 'bad');
          }
          // Odmítnutí = lokální odhad nesedí se serverem; po vyprázdnění fronty se účty načtou znovu.
          if (z.odmitnute.length) this.katalogOd = 0;
        }
        if (!pokracovat) break;
      } while (this.znovuFlush);
    } finally {
      this.flushuje = false;
      this.set({ odesilam: false });
    }
    if (!this.snap.fronta.length) void this.obnov();
  }

  // ----- vyšší akce pro obrazovky -----

  /** Přidá dlaždici na účet (a účet případně otevře). Opakované klepnutí na stejný řádek jen přičte kus. */
  pridej(by: number | null, billUid: string, v: { menuItemId: number; variantId?: number | null; modifierIds?: number[]; note?: string | null; qty?: number; course?: string | null }, koncept: Koncept): void {
    const katalog = this.snap.katalog;
    const p = najdiPolozku(katalog, v.menuItemId);
    if (!p) return;
    let b = this.snap.ucty[billUid];
    if (!b) { this.otevriKoncept(by, billUid, koncept); b = this.snap.ucty[billUid]; }
    if (!b) return;
    const course = v.course && v.course !== '1' ? v.course : undefined;
    const slucit = !v.note ? najdiSlucitelnyRadek(b, p, v.variantId ?? null, v.modifierIds ?? [], v.course ?? null) : null;
    if (slucit) this.dispatch('item.update', { billUid, itemUid: slucit.uid, qty: Math.min(99, slucit.qty + (v.qty ?? 1)) }, by);
    else this.dispatch('item.add', { uid: novyUuid(), billUid, menuItemId: p.id, variantId: v.variantId ?? undefined, modifierIds: v.modifierIds?.length ? v.modifierIds : undefined, qty: v.qty && v.qty !== 1 ? v.qty : undefined, note: v.note || undefined, course }, by);
  }

  /** Založí účet z konceptu (stůl, jméno, hosté) — až s první položkou, prázdné účty nevznikají. */
  private otevriKoncept(by: number | null, uid: string, k: Koncept) {
    this.dispatch('bill.open', { uid, tableId: k.tableId ?? null, name: k.name ?? null, ...(k.guests != null ? { guests: k.guests } : {}) }, by);
  }

  /** Volná položka (název a cena z hlavy obsluhy); `saveToMenu` ji server založí i v menu (jen s oprávněním k menu). */
  pridejVolnou(by: number | null, billUid: string, v: { name: string; price: number; qty?: number; saveToMenu?: boolean; sectionId?: number | null; course?: string | null }, koncept: Koncept): void {
    if (!this.snap.ucty[billUid]) this.otevriKoncept(by, billUid, koncept);
    if (!this.snap.ucty[billUid]) return;
    const custom = { name: v.name, price: v.price, ...(v.sectionId != null ? { sectionId: v.sectionId } : {}) };
    if (v.saveToMenu) this.katalogOd = 0; // po odeslání se katalog načte znovu a nová dlaždice se objeví
    this.dispatch('item.add', { uid: novyUuid(), billUid, custom, qty: v.qty && v.qty !== 1 ? v.qty : undefined, course: v.course && v.course !== '1' ? v.course : undefined, ...(v.saveToMenu ? { saveToMenu: true, sectionId: v.sectionId ?? undefined } : {}) }, by);
  }

  otevri(by: number | null, v: Koncept): string {
    const uid = novyUuid();
    this.otevriKoncept(by, uid, v);
    return uid;
  }

  /** Údaj účtu, který jde jen přes `bill.update` (hosté, obsluha, jméno, stoly); u konceptu bez položek účet založí. */
  upravUcet(by: number | null, uid: string, zmena: Record<string, unknown>, koncept: Koncept) {
    if (!this.snap.ucty[uid]) { this.otevriKoncept(by, uid, { ...koncept, ...(zmena.guests != null ? { guests: Number(zmena.guests) } : {}), ...(typeof zmena.name === 'string' ? { name: zmena.name } : {}) }); const { guests: _g, name: _n, ...zbytek } = zmena; if (!Object.keys(zbytek).length) return; zmena = zbytek; }
    this.dispatch('bill.update', { billUid: uid, ...zmena }, by);
  }

  /** Odeslat na bar / do kuchyně (F4): bony vzniknou na serveru, lokálně se položky označí jako odeslané. */
  odesliNaStanice(by: number | null, billUid: string, course?: string) {
    this.dispatch('bill.send', { billUid, ...(course ? { course } : {}) }, by);
    this.oznacPreducet(billUid, false);
  }

  /** Rozdělení položky na díly mezi hosty (F1). */
  rozdelPolozku(by: number | null, billUid: string, itemUid: string, parts: number) {
    this.dispatch('item.divide', { uid: novyUuid(), billUid, itemUid, parts }, by);
  }

  /** Předúčet ukázaný hostovi: stůl na plánu ukáže „Chce platit". */
  oznacPreducet(uid: string, ano = true) {
    const p = { ...this.snap.preducet };
    if (ano) p[uid] = new Date().toISOString(); else if (p[uid]) delete p[uid]; else return;
    this.set({ preducet: p });
  }

  /** Volání API mimo frontu (sloučení, historie, report, plán, stanice): JSON, chyba jako česká věta. Bez sítě `{ chyba, offline: true }`. */
  async api<T = any>(adresa: string, init?: { method?: string; body?: unknown }): Promise<{ ok: true; data: T } | { ok: false; chyba: string; offline: boolean; code?: string }> {
    try {
      const telo = init?.body !== undefined ? JSON.stringify({ ...(init.body as object), ...(this.jednajici != null ? { actingAs: this.jednajici } : {}) }) : undefined;
      const data = await fetch(adresa, { method: init?.method ?? 'GET', cache: 'no-store', ...(telo ? { headers: { 'Content-Type': 'application/json' }, body: telo } : {}) }).then(okJson);
      return { ok: true, data: data as T };
    } catch (e) {
      if (jeSit(e)) { this.set({ offline: true }); return { ok: false, chyba: tg('Bez internetu to nejde. Zkus to, až se tablet připojí.'), offline: true }; }
      return { ok: false, chyba: e instanceof ApiError ? tg(e.message) : tg('Načtení se nepovedlo.'), offline: false, code: e instanceof ApiError && typeof e.data?.code === 'string' ? e.data.code : undefined };
    }
  }

  /** Sloučení dvou otevřených účtů (F7): jde přímo na server, předtím se odešle fronta. */
  async sloucit(cilUid: string, zdrojUid: string): Promise<boolean> {
    if (!(await this.odesli())) { this.hlaska(tg('Bez internetu to nejde. Zkus to, až se tablet připojí.'), 'bad'); return false; }
    const r = await this.api(`/api/terminal/bills/${cilUid}/merge`, { method: 'POST', body: { fromBillUid: zdrojUid, uid: novyUuid() } });
    if (!r.ok) { this.hlaska(r.chyba, 'bad'); return false; }
    this.verze++;
    const ucty = { ...this.snap.ucty };
    delete ucty[zdrojUid];
    if (r.data?.to?.uid) ucty[r.data.to.uid] = r.data.to;
    this.set({ ucty });
    void this.obnov();
    return true;
  }

  /** Rychlá úprava dlaždice (cena, vyprodáno) — jde přímo na server, v menu je jediný zdroj pravdy. */
  async upravDlazdici(id: number, zmena: { price?: number; soldOut?: boolean; variantId?: number | null; favorite?: boolean }): Promise<boolean> {
    try {
      await fetch(`/api/terminal/catalog/items/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(zmena) }).then(okJson);
      const katalog: TKatalog = await fetch('/api/terminal/catalog', { cache: 'no-store' }).then(okJson);
      this.katalogOd = Date.now();
      this.set({ katalog, offline: false });
      return true;
    } catch (e) {
      if (jeSit(e)) { this.set({ offline: true }); this.hlaska(tg(HLASKA_BEZ_MENU), 'bad'); }
      else this.hlaska(e instanceof ApiError ? tg(e.message) : tg(HLASKA_NEULOZENO), 'bad');
      return false;
    }
  }

  /**
   * QR Platba účtu na přesnou částku `castka` (F3: včetně dýška; u kombinace jen část placená QR).
   * Řetězec SPAYD dělá server; bez internetu (nebo u účtu, který na serveru ještě není celý) si ho složí tablet
   * z údajů příjemce, které si pamatuje z posledního QR.
   */
  async qr(b: TUcet, castka: number): Promise<{ spayd: string; vs: string; offline: boolean; amount: number } | { chyba: string; kod?: string }> {
    const cast = Math.round(castka * 100) / 100;
    const lokalne = (): { spayd: string; vs: string; offline: boolean; amount: number } | { chyba: string } => {
      if (!this.qrZaklad) return { chyba: tg(HLASKA_BEZ_QR) };
      try { return { spayd: spaydProUcet(this.qrZaklad, cast, b), vs: variabilniSymbol(b), offline: true, amount: cast }; } catch (e) { return { chyba: tg((e as Error).message) }; }
    };
    // Účet ještě není na serveru, nebo má neodeslané změny: částka na serveru by nesedla, QR si složí tablet.
    if (b.id == null || b.cekaNaOdeslani || this.snap.offline) return lokalne();
    try {
      const cela = cast >= b.summary.total - 1e-9;
      const adresa = `/api/terminal/bills/${b.uid}/qr?format=json${cela ? '' : `&qr=${cast.toFixed(2)}`}&amount=${cast.toFixed(2)}`;
      const j = await fetch(adresa, { cache: 'no-store' }).then(okJson);
      const z = zakladZeSpayd(String(j.spayd ?? ''));
      if (z && !this.qrZaklad) { this.qrZaklad = z; this.zapis(); }
      return { spayd: String(j.spayd), vs: String(j.vs ?? b.id), offline: false, amount: Number(j.amount ?? cast) };
    } catch (e) {
      if (e instanceof ApiError) return { chyba: tg(e.message), kod: typeof e.data?.code === 'string' ? e.data.code : undefined };
      return lokalne();
    }
  }

  /**
   * Rozdělení účtu na platbě (F-rozdělení: vybrané položky jdou samy o sobě zaplatit, zbytek zůstává otevřený). Vyčlení
   * `itemUids` (celé aktivní řádky zdrojového účtu) do nového účtu u téhož stolu přímo na serveru (`POST …/split`), aby
   * obrazovka platby hned dostala skutečný součet dílčího účtu a nemusela věřit optimistickému odhadu. Idempotentní podle
   * `newBillUid` (opakování po výpadku nerozdělí podruhé) — uid se bere jako id operace, stejně jako u ostatních front.
   * Bez spojení (nebo s neodeslanou frontou) se rozdělení provede jen lokálně přes stejnou operaci `bill.split`, jakou
   * používá přesun z obrazovky účtu (`OknaUctu.operaceZPresunu`) — dílčí účet je hned k zaplacení i offline.
   */
  async split(by: number | null, billUid: string, itemUids: string[], newBillUid?: string): Promise<{ ok: true; uid: string } | { ok: false; text: string }> {
    const lokalni = this.snap.ucty[billUid];
    if (!lokalni || lokalni.status !== 'open') return { ok: false, text: tg('Účet už není otevřený.') };
    if (!itemUids.length) return { ok: false, text: tg('Vyber aspoň jednu položku.') };
    const uid = newBillUid ?? novyUuid();
    await this.odesli();
    if (!this.snap.fronta.length && !this.snap.offline) {
      try {
        const r = await fetch(`/api/terminal/bills/${billUid}/split`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ itemUids, newBillUid: uid, actingAs: by ?? undefined }),
        }).then(okJson);
        const from: TUcet = r.from, to: TUcet = r.to;
        this.verze++;
        this.set({ ucty: { ...this.snap.ucty, [from.uid]: from, [to.uid]: to } });
        return { ok: true, uid: to.uid };
      } catch (e) {
        if (e instanceof ApiError) return { ok: false, text: tg(e.message) };
        this.set({ offline: true });
      }
    }
    // Bez spojení: stejná lokální operace jako u rozdělení z obrazovky účtu — dílčí účet vznikne hned, server to dorovná z fronty.
    this.dispatch('bill.split', { billUid, items: itemUids.map(u => ({ uid: u })), newBillUid: uid }, by);
    return { ok: true, uid };
  }

  /**
   * Zaplacení účtu (F7: libovolná kombinace způsobů; přebytek nad účtem je dýško). Nejdřív se odešle fronta (server musí
   * mít všechny položky), pak jde platba přímo, aby obrazovka dostala číslo účtenky a odkaz. Bez spojení se platba zařadí
   * do fronty a obrazovka řekne, že čeká na odeslání (nikdy ne, že je hotovo).
   */
  async zaplat(by: number | null, billUid: string, p: { payments: { method: string; amount: number }[]; tendered?: number | null; customerId?: number | null }, uhrada: UhradaViceZpusobu): Promise<VysledekPlatby> {
    const lokalni = this.snap.ucty[billUid];
    if (!lokalni || lokalni.status !== 'open') return { druh: 'chyba', text: tg('Účet už není otevřený.') };
    await this.odesli();
    const zaklad = { payments: p.payments, tendered: p.tendered ?? undefined, customerId: p.customerId ?? lokalni.customerId ?? undefined };
    const telo: Record<string, any> = { version: lokalni.version, ...zaklad, actingAs: by ?? undefined };
    if (!this.snap.fronta.length && !this.snap.offline) {
      try {
        const r = await fetch(`/api/terminal/bills/${billUid}/pay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(telo) }).then(okJson);
        const bill: TUcet = r.bill;
        const zaplaceno: Zaplaceno = { uid: billUid, bill, receiptUrl: r.receiptUrl ?? null, change: Number(r.change) || 0, cekaNaOdeslani: false, loyalty: r.loyalty ?? null };
        this.verze++;
        const ucty = { ...this.snap.ucty }; delete ucty[billUid];
        const preducet = { ...this.snap.preducet }; delete preducet[billUid];
        this.set({ ucty, preducet, zaplacene: pridejZaplacene(this.snap.zaplacene, zaplaceno), offline: false });
        void this.obnov();
        return { druh: 'zaplaceno', zaplaceno };
      } catch (e) {
        if (e instanceof ApiError) {
          // Účet se na serveru mezitím změnil (host objednal u stolu, jiný tablet): načíst ho znovu a nechat obsluhu zkontrolovat.
          const kod = e.data?.code;
          if (e.status === 409 && (kod === 'bill_changed' || kod === 'item_changed')) {
            try {
              const r = await fetch(`/api/terminal/bills/${billUid}`, { cache: 'no-store' }).then(okJson);
              if (r.bill?.status === 'open') this.set({ ucty: { ...this.snap.ucty, [billUid]: r.bill } });
              else { const u = { ...this.snap.ucty }; delete u[billUid]; this.set({ ucty: u }); }
            } catch { void this.obnov(); }
          }
          return { druh: 'chyba', text: tg(e.message) };
        }
        this.set({ offline: true });
      }
    }
    // Bez spojení (nebo s neodeslanou frontou): platba jde do fronty, lokálně je účet zaplacený.
    const zmena = p.tendered != null && uhrada.hotoveCelkem > 0 ? Math.max(0, Math.round((p.tendered - uhrada.hotoveCelkem) * 100) / 100) : 0;
    const op = this.dispatch('bill.pay', {
      billUid, version: lokalni.version, offline: true, expectedTotal: lokalni.summary.total, paidAt: new Date().toISOString(), ...zaklad,
      hotovoLokalne: { hotove: uhrada.hotove, qr: uhrada.casti.qr ?? 0, zaokrouhleni: uhrada.zaokrouhleni, uctovano: uhrada.uctovano, spropitne: uhrada.spropitne, zmena, zpusob: uhrada.zpusob },
    }, by);
    const bill = this.snap.ucty[billUid] ?? { ...lokalni, status: 'paid' as const };
    const zaplaceno: Zaplaceno = { uid: billUid, bill: { ...bill, payments: { ...(uhrada.hotove ? { cash: uhrada.hotove } : {}), ...uhrada.casti } as Record<string, number>, tendered: p.tendered ?? null }, receiptUrl: null, change: zmena, cekaNaOdeslani: this.snap.fronta.some(o => o.opId === op.opId), loyalty: null };
    const ucty = { ...this.snap.ucty }; delete ucty[billUid];
    const preducet = { ...this.snap.preducet }; delete preducet[billUid];
    this.set({ ucty, preducet, zaplacene: pridejZaplacene(this.snap.zaplacene, zaplaceno) });
    return { druh: 'ceka', zaplaceno };
  }

  /** Kontrola offline platby: znovu odeslat s aktuální částkou účtu (obsluha viděla rozdíl a potvrdila), nebo platbu zrušit (účet zůstane otevřený). */
  async kontrolaZopakuj(opId: string): Promise<void> {
    const k = this.snap.kontrola.find(x => x.op.opId === opId);
    if (!k) return;
    try {
      const r = await fetch(`/api/terminal/bills/${k.op.billUid}`, { cache: 'no-store' }).then(okJson);
      const b: TUcet | undefined = r.bill;
      if (!b || b.status !== 'open') { this.hlaska(tg('Účet už není otevřený. Zkontroluj ho v historii.'), 'bad'); return; }
      const op: Op = { ...k.op, version: b.version, expectedTotal: b.summary.total, offline: true };
      this.verze++;
      this.set({ kontrola: this.snap.kontrola.filter(x => x.op.opId !== opId), fronta: [...this.snap.fronta, op] });
      void this.flush();
    } catch (e) {
      if (jeSit(e)) this.set({ offline: true }); else this.hlaska(e instanceof ApiError ? tg(e.message) : tg('Načtení se nepovedlo.'), 'bad');
    }
  }
  kontrolaZrus(opId: string) {
    this.katalogOd = 0;
    this.set({ kontrola: this.snap.kontrola.filter(x => x.op.opId !== opId) });
    void this.obnov();
  }

  /** Znovu načte stav po akci, kterou server udělal mimo frontu (vrácení účtu apod.). */
  async pozadujObnovu() { this.katalogOd = 0; await this.obnov(); }
}

function pridejZaplacene(z: Record<string, Zaplaceno>, n: Zaplaceno): Record<string, Zaplaceno> {
  const out = { ...z, [n.uid]: n };
  const klice = Object.keys(out);
  if (klice.length <= MAX_ZAPLACENYCH) return out;
  for (const k of klice.slice(0, klice.length - MAX_ZAPLACENYCH)) delete out[k];
  return out;
}

/** Odpověď /state z neúplné odpovědi (starší server, ukázka): doplní, co chybí. */
function normalizujStav(d: any): TStav {
  return {
    ...(d?.teamId != null && Number.isInteger(Number(d.teamId)) ? { teamId: Number(d.teamId) } : {}),
    rooms: Array.isArray(d?.rooms) ? d.rooms : [],
    stations: Array.isArray(d?.stations) ? d.stations : [],
    tables: Array.isArray(d?.tables) ? d.tables : [],
    bills: Array.isArray(d?.bills) ? d.bills : [],
    enabled: d?.enabled === true,
    zdroj: String(d?.zdroj ?? ''),
    settings: { teamName: '', currency: 'CZK', vatPayer: false, cashRounding: 'nearest', qrReady: false, receiptFooter: null, ...(d?.settings ?? {}) },
    can: { ...VYCHOZI_PRAVA, ...(d?.can ?? {}) },
    eet: d?.eet && typeof d.eet === 'object' ? d.eet : null,
  };
}

export type Koncept = { tableId?: number | null; name?: string | null; guests?: number | null };

export const terminalStore = new TerminalStore();

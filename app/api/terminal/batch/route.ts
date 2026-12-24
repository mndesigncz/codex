// Terminál: dávka operací z offline fronty tabletu.
//   POST { ops: [ { type, uid, ... }, ... ] }   nejvýš 200 operací, provádějí se POSTUPNĚ v zadaném pořadí
// Každá operace nese `uid` a je idempotentní: opakování po výpadku nic nezdvojí (`duplicate: true`).
// Účet i položka se v operacích odkazují podle uid (`billUid`, `itemUid`) — offline vytvořené ještě nemají číslo
// (`billId`, `itemId` jde použít u účtů, které tablet zná ze serveru).
//
//   bill.open    { uid, tableId?, name? }
//   item.add     { uid, billUid|billId, menuItemId, variantId?, modifierIds?, qty?, note? }
//   item.update  { billUid|billId, itemUid|itemId, qty?, note?, discountPct?, void?, reason? }   sleva / storno podle oprávnění
//   item.divide  { billUid|billId, itemUid|itemId, parts, uid? }   rozdělení položky na N dílů
//   bill.send    { billUid|billId, course? }   odeslání na stanice (bony)
//   bill.update  { billUid|billId, name?, tableId?, note?, customerId?, discountPct?, discountAmount?, void?, reason? }
//   bill.move    { billUid|billId, items:[{ uid|id, qty? }], toBillUid?|toBillId?|toTableId?|newBillUid?, name? }   terminal.presun
//   bill.split   { billUid|billId, items:[…], newBillUid?, name? }   terminal.presun
//   bill.pay     { billUid|billId, method, qr?, cash?, tendered?, tip?, received?, customerId? }
//   cash.move    { uid, kind: 'in'|'out', amount, note? }   terminal.pokladna
//
//   Každá operace smí nést vlastní `actingAs` (kdo ji na tabletu provedl; jinak platí `actingAs` z těla dávky): offline
//   operace různých lidí se tak nepřipíšou tomu, kdo je zrovna při synchronizaci za tabletem.
//   bill.pay smí nést `paidAt` (čas platby z tabletu, ISO) a `version` (verze účtu, kterou obsluha viděla).
//
// Odpověď: { results: [{ index, type, uid, ok, duplicate?, error?, status?, billId?, number?, eet? }], applied, failed, remaining, timedOut? }.
// Dávka má časový rozpočet (~40 s z 60 s limitu funkce). Co se do něj nevejde, se NEZPRACUJE a vrátí se v `remaining`
// (počet zbylých operací od konce `results`): tablet je pošle znovu (`ops.slice(results.length)`). Operace jsou idempotentní,
// takže opakování i té, která mezitím doběhla na pozadí, nic nezdvojí.
// Číslo účtenky přidělí server při zaplacení (`number` v odpovědi); offline zobrazené číslo je jen dočasné.
import { NextResponse } from 'next/server';
import { jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTerminal } from '@/lib/terminalMobil';
import { pozadujTarif } from '@/lib/tarifServer';
import {
  otevriUcet, pridejPolozku, upravPolozku, upravUcet, presunNaUcet, rozdelPolozku, zaplatUcet, zapisPohyb, jeUuid, type Ref,
} from '@/lib/terminalUctyDb';
import { odesliUcet, odesliPredPlatbou } from '@/lib/terminalBony';
import { smiUpravitMenu, teloJson, kdoJedna, terminalZapnuty } from '@/lib/terminalRoute';
import { rozpocetDavky } from '@/lib/terminalPravidla';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_OPS = 200;

const refUctu = (o: any): Ref | null =>
  o?.billId != null && Number.isInteger(Number(o.billId)) ? { id: Number(o.billId) } : jeUuid(o?.billUid) ? { uid: o.billUid } : null;
const refPolozky = (o: any): Ref | null =>
  o?.itemId != null && Number.isInteger(Number(o.itemId)) ? { id: Number(o.itemId) } : jeUuid(o?.itemUid) ? { uid: o.itemUid } : null;

export async function POST(req: Request) {
  const c = await pozadujTerminal('terminal.prodavat');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const zap = await terminalZapnuty(c.teamId);
  if (zap) return zap;
  const b = await teloJson(req);
  const ops: any[] = Array.isArray(b.ops) ? b.ops : [];
  // Fronta tabletu patří podniku, ve kterém vznikla; po přihlášení do jiného podniku se nesmí zapsat sem.
  if (b.teamId != null && Number(b.teamId) !== c.teamId) return NextResponse.json({ error: 'Fronta patří jinému podniku. Neodeslané operace zůstaly na tabletu.', code: 'team_mismatch' }, { status: 409 });
  if (!ops.length) return NextResponse.json({ error: 'Žádné operace k zapsání.' }, { status: 400 });
  if (ops.length > MAX_OPS) return NextResponse.json({ error: 'Operací je najednou moc. Pošli je po menších dávkách.' }, { status: 400 });
  // Storno, slevu a přesun rozhoduje role jednající osoby (za tabletem odpíchnutý člověk), ne účet tabletu.
  // Jednající se určuje PER OPERACE (`actingAs` operace, jinak dávky); stejná osoba se zjišťuje jen jednou.
  const kdoCache = new Map<string, ReturnType<typeof kdoJedna>>();
  const kdoPro = (acting: unknown, schvaleni?: unknown) => {
    // Operace se schválením vedoucím (jednorázový token) se nesdílí s ostatními.
    if (typeof schvaleni === 'string' && schvaleni) return kdoJedna(c, req, acting, schvaleni);
    const k = String(acting ?? '');
    if (!kdoCache.has(k)) kdoCache.set(k, kdoJedna(c, req, acting, undefined, false));
    return kdoCache.get(k)!;
  };
  const rozpocet = rozpocetDavky(Date.now());
  const results: any[] = [];
  let timedOut = false;
  for (let i = 0; i < ops.length; i++) {
    if (!rozpocet.smiPokracovat()) { timedOut = true; break; }
    const o = ops[i] ?? {};
    const { user, prava: p } = await kdoPro(o.actingAs ?? b.actingAs, o.schvaleni);
    const pokladna = p.pokladna;
    const out: any = { index: i, type: String(o.type ?? ''), uid: jeUuid(o.uid) ? o.uid : (jeUuid(o.billUid) ? o.billUid : null), ok: false };
    let hotovo = false;
    const provedeni = (async () => {
      const ucet = refUctu(o);
      let r: any;
      switch (o.type) {
        case 'bill.open': { r = await otevriUcet(c.teamId, user, o); if (r.ok) { out.duplicate = r.existed; out.billId = r.bill.id; } break; }
        case 'item.add': {
          if (!ucet) { r = { ok: false, status: 404, error: 'Účet nenalezen.' }; break; }
          r = await pridejPolozku(c.teamId, user, ucet, { ...o, source: 'terminal', smiDoMenu: o.saveToMenu === true ? await smiUpravitMenu(c, user) : false });
          if (r.ok) { out.duplicate = r.duplicate; out.billId = r.bill.id; }
          break;
        }
        case 'item.update': {
          const pol = refPolozky(o);
          if (!ucet || !pol) { r = { ok: false, status: 404, error: 'Položka nenalezena.' }; break; }
          r = await upravPolozku(c.teamId, user, ucet, pol, o, p);
          if (r.ok) out.billId = r.bill.id;
          break;
        }
        case 'item.divide': {
          const pol = refPolozky(o);
          if (!ucet || !pol) { r = { ok: false, status: 404, error: 'Položka nenalezena.' }; break; }
          r = await rozdelPolozku(c.teamId, user, ucet, pol, o);
          if (r.ok) { out.billId = r.bill.id; out.duplicate = r.duplicate; }
          break;
        }
        case 'bill.send': {
          if (!ucet) { r = { ok: false, status: 404, error: 'Účet nenalezen.' }; break; }
          r = await odesliUcet(c.teamId, user, ucet, o);
          if (r.ok) { out.billId = r.bill.id; out.sent = r.sent; }
          break;
        }
        case 'bill.update': {
          if (!ucet) { r = { ok: false, status: 404, error: 'Účet nenalezen.' }; break; }
          r = await upravUcet(c.teamId, user, ucet, o, p);
          if (r.ok) out.billId = r.bill.id;
          break;
        }
        case 'bill.move':
        case 'bill.split': {
          if (!p.presun) { r = { ok: false, status: 403, error: 'Na přesun a rozdělení účtu nemáš oprávnění.', code: 'needs_approval', akce: 'presun' }; break; }
          if (!ucet) { r = { ok: false, status: 404, error: 'Účet nenalezen.' }; break; }
          r = await presunNaUcet(c.teamId, user, ucet, o, o.type === 'bill.split' ? 'split' : 'move');
          if (r.ok) { out.billId = r.from.id; out.toBillId = r.to.id; out.duplicate = r.duplicate; }
          break;
        }
        case 'bill.pay': {
          if (!ucet) { r = { ok: false, status: 404, error: 'Účet nenalezen.' }; break; }
          // N18: i platba z fronty (offline) nejdřív pošle neodeslané položky na stanice.
          await odesliPredPlatbou(c.teamId, user, ucet);
          r = await zaplatUcet(c.teamId, user, ucet, o);
          if (r.ok) { out.duplicate = r.alreadyPaid; out.billId = r.bill.id; out.number = r.bill.number; out.receiptUrl = r.receiptUrl; out.change = r.change; out.eet = r.eet; }
          break;
        }
        case 'cash.move': {
          if (!pokladna) { r = { ok: false, status: 403, error: 'Na vklad a výběr hotovosti nemáš oprávnění.' }; break; }
          r = await zapisPohyb(c.teamId, user, o);
          if (r.ok) out.duplicate = r.duplicate;
          break;
        }
        default: r = { ok: false, status: 400, error: 'Neznámá operace.' };
      }
      out.ok = !!r.ok;
      if (!r.ok) { out.error = r.error; out.status = r.status; if (r.code) out.code = r.code; if (r.akce) out.akce = r.akce; }
    })().then(() => { hotovo = true; }, (e) => {
      hotovo = true;
      console.error('terminal/batch', o?.type, e);
      out.error = 'Operaci se nepodařilo zapsat.'; out.status = 500;
    });
    // Jedna operace nesmí sníst zbytek rozpočtu: kdo nedoběhne včas, jde znovu (operace jsou idempotentní).
    let casovac: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([provedeni, new Promise<void>(res => { casovac = setTimeout(res, Math.max(1000, Math.min(25_000, rozpocet.zbyva()))); })]);
    if (casovac) clearTimeout(casovac);
    if (!hotovo) { timedOut = true; break; }
    results.push(out);
  }
  return NextResponse.json({
    results, applied: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length,
    remaining: ops.length - results.length, ...(timedOut ? { timedOut: true } : {}),
  });
}

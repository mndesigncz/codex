// Receipts snapped on the go: a photo, who sold it, how much, and a note.
// The employer captures them in TO GO mode standing in the shop doorway;
// the details can be pushed into the stock later.
//
// Kolo 67: účtenku může nafotit i ten, kdo nakupuje, ale nevidí výdaje
// podniku (`finance.uctenky_pridat`) — takový člověk dostane v seznamu jen
// ty svoje, aby viděl, že se uložila. Všechny vidí `finance.uctenky_zobrazit`,
// upravuje a maže `finance.uctenky_upravit`.
//
// Účtenka může nést položky (`items`) a přepínač „Přidat do skladu" (`toStock`).
// Naskladnění a jeho opravy řeší lib/uctenkyPolozkyDb a potřebují navíc
// `sklad.zapsat_stav`. Formulář posílá `key`: opakované odeslání téže účtenky
// (dvojklik, výpadek sítě) nezaloží druhou, jen dorovná tu první.

import { NextRequest, NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { audit } from '@/lib/audit';
import { souborUrl } from '@/lib/bezpecnaUrl';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { menaPodniku } from '@/lib/menaPodniku';
import { pragueDaySafe, pragueToday } from '@/lib/pragueTime';
import { datumNakupu, jeKategorieUctenky } from '@/lib/financeWidgety';
import { ocistiKlic } from '@/lib/idempotenceKlic';
import { castkaUctenky, castkaZPolozek, cistePolozky, type PolozkaUctenky } from '@/lib/uctenkyPolozky';
import {
  odemkniUctenku, overPolozky, polozkyUctenek, polozkyUctenky, UCTENKA_ZAMCENA, ulozPolozky, vratZeSkladu, zamkniUctenku,
  type KontextUctenky, type VysledekSkladu,
} from '@/lib/uctenkyPolozkyDb';
import { zajistiUctenky } from '@/lib/uctenkySchema';

export const dynamic = 'force-dynamic';

const sql = neon(process.env.DATABASE_URL!);

async function clen(klic: string | string[]) {
  const c = await pozaduj(klic);
  if (jeOdpoved(c)) return c;
  const smi = (k: string) => c.role.opravneni.has(k);
  return {
    id: c.meId, team_id: c.teamId, vse: smi('finance.uctenky_zobrazit'),
    smiSklad: smi('sklad.zapsat_stav'), smiCeny: smi('sklad.ceny_upravit'),
  };
}
type Clen = Exclude<Awaited<ReturnType<typeof clen>>, NextResponse>;

const kontext = (u: Clen, receiptId: number, dodavatel: string | null, den: string): KontextUctenky =>
  ({ teamId: u.team_id, meId: u.id, receiptId, dodavatel, den, smiSklad: u.smiSklad, smiCeny: u.smiCeny });

/** Sloupce a tabulka položek založené i bez /api/init; když to nejde, routy se chovají jako před migrací. */
const priprav = () => zajistiUctenky().catch(e => { console.error('[uctenky] schéma se nepodařilo připravit', e); });

const NEULOZENE_POLOZKY = 'Účtenka se uložila, ale položky ne. Zkus to odeslat znovu, podruhé se nic nezaloží.';

export async function GET() {
  const u = await clen(['finance.uctenky_zobrazit', 'finance.uctenky_pridat']);
  if (jeOdpoved(u)) return u;
  await priprav();
  try {
    // Kolo 81: datum nákupu a kategorie (sloupce přibyly s DDL; před migrací GET spadne do catch jako dřív).
    const rows = u.vse
      ? await sql`
        SELECT r.id, r.photo_url AS "photoUrl", r.supplier, r.amount, r.note, r.created_at AS "createdAt",
               r.purchase_date AS "purchaseDate", r.category,
               COALESCE((to_jsonb(r)->>'to_stock')::boolean, FALSE) AS "toStock",
               us.name AS "authorName"
        FROM receipts r LEFT JOIN users us ON us.id = r.user_id
        WHERE r.team_id = ${u.team_id}
        ORDER BY r.created_at DESC LIMIT 100`
      : await sql`
        SELECT r.id, r.photo_url AS "photoUrl", r.supplier, r.amount, r.note, r.created_at AS "createdAt",
               r.purchase_date AS "purchaseDate", r.category,
               COALESCE((to_jsonb(r)->>'to_stock')::boolean, FALSE) AS "toStock",
               us.name AS "authorName"
        FROM receipts r LEFT JOIN users us ON us.id = r.user_id
        WHERE r.team_id = ${u.team_id} AND r.user_id = ${u.id}
        ORDER BY r.created_at DESC LIMIT 100`;
    const polozky = await polozkyUctenek(u.team_id, (rows as any[]).map(r => Number(r.id)));
    return NextResponse.json({ receipts: (rows as any[]).map(r => ({ ...r, items: polozky.get(Number(r.id)) ?? [] })) });
  } catch {
    return NextResponse.json({ receipts: [], error: 'Účtenky se ještě připravují. Zkus to za chvíli znovu.' });
  }
}

export async function POST(req: NextRequest) {
  const u = await clen('finance.uctenky_pridat');
  if (jeOdpoved(u)) return u;
  const b = await req.json().catch(() => ({}));
  const photoUrl = souborUrl(b.photoUrl);
  const supplier = b.supplier ? String(b.supplier).trim().slice(0, 160) : null;
  const note = b.note ? String(b.note).trim().slice(0, 1000) : null;
  const vstup = b.items == null ? { ok: true as const, polozky: [] as PolozkaUctenky[] } : cistePolozky(b.items);
  if (!vstup.ok) return NextResponse.json({ error: vstup.chyba }, { status: 400 });
  const { polozky } = vstup;
  const doSkladu = b.toStock === true && polozky.length > 0;
  // Chybějící částka se dopočítá z položek (jen když mají cenu všechny).
  const zadana = castkaUctenky(b.amount);
  if (!zadana.ok) return NextResponse.json({ error: zadana.chyba }, { status: 400 });
  const amount = zadana.hodnota ?? castkaZPolozek(polozky);
  if (!photoUrl && !supplier && !amount && !note && polozky.length === 0) {
    return NextResponse.json({ error: 'Účtenka je prázdná.' }, { status: 400 });
  }
  // Datum nákupu: dnešek, když chybí; budoucí nebo nečitelné datum se odmítne. Kategorie jen z whitelistu.
  const dnes = pragueToday();
  const purchaseDate = b.purchaseDate == null || b.purchaseDate === '' ? dnes : datumNakupu(b.purchaseDate, dnes);
  if (!purchaseDate) return NextResponse.json({ error: 'Datum nákupu musí být ve tvaru RRRR-MM-DD a nejpozději dnes.' }, { status: 400 });
  const category = b.category == null || b.category === '' ? 'suroviny' : (jeKategorieUctenky(b.category) ? b.category : null);
  if (!category) return NextResponse.json({ error: 'Neznámá kategorie účtenky.' }, { status: 400 });
  const klic = ocistiKlic(b.key);
  await priprav();
  let zamek: { id: number; token: string } | null = null;
  try {
    // Opakované odeslání: tahle účtenka už je založená, jen se dorovná podle formuláře.
    let [row] = klic
      ? await sql`SELECT id FROM receipts WHERE team_id = ${u.team_id} AND client_key = ${klic} AND user_id = ${u.id}`
        .catch(() => []) as any[] : [];
    let nova = !row;
    if (polozky.length) {
      const vada = await overPolozky(kontext(u, row ? Number(row.id) : 0, supplier, purchaseDate), polozky, doSkladu);
      if (vada) return NextResponse.json({ error: vada.chyba }, { status: vada.status });
    }
    if (nova && klic) {
      try {
        [row] = await sql`
          INSERT INTO receipts (team_id, user_id, photo_url, supplier, amount, note, purchase_date, category, client_key, to_stock)
          VALUES (${u.team_id}, ${u.id}, ${photoUrl}, ${supplier}, ${amount}, ${note}, ${purchaseDate}, ${category}, ${klic}, ${doSkladu})
          ON CONFLICT (team_id, client_key) WHERE client_key IS NOT NULL DO NOTHING
          RETURNING id` as any[];
        if (!row) {
          // Dvojklik: druhý požadavek předběhl tenhle.
          nova = false;
          [row] = await sql`SELECT id FROM receipts WHERE team_id = ${u.team_id} AND client_key = ${klic} AND user_id = ${u.id}` as any[];
          if (!row) return NextResponse.json({ error: 'Účtenku se nepodařilo uložit. Zavři okno a zkus to znovu.' }, { status: 409 });
        }
      } catch (e) {
        if (polozky.length) throw e; // před migrací položky uložit nejde, holá účtenka ano (níž)
      }
    }
    if (nova && !row) {
      [row] = await sql`
        INSERT INTO receipts (team_id, user_id, photo_url, supplier, amount, note, purchase_date, category)
        VALUES (${u.team_id}, ${u.id}, ${photoUrl}, ${supplier}, ${amount}, ${note}, ${purchaseDate}, ${category})
        RETURNING id` as any[];
    }
    const id = Number(row.id);
    // Dvojklik i opakování po výpadku jdou po sobě: druhý požadavek počká, až první srovná sklad.
    const z = await zamkniUctenku(u.team_id, id);
    if (!z || z === 'neni') return NextResponse.json({ error: z ? 'Účtenku mezitím někdo smazal. Zavři okno a zapiš ji znovu.' : UCTENKA_ZAMCENA }, { status: 409 });
    zamek = { id, token: z.token };
    if (!nova) {
      await sql`
        UPDATE receipts SET photo_url = ${photoUrl}, supplier = ${supplier}, amount = ${amount}, note = ${note},
          purchase_date = ${purchaseDate}, category = ${category}, to_stock = ${doSkladu}
        WHERE id = ${id} AND team_id = ${u.team_id}`;
    }
    let sklad: VysledekSkladu | null = null;
    if (polozky.length || !nova) {
      try {
        const v = await ulozPolozky(kontext(u, id, supplier, purchaseDate), polozky, doSkladu);
        if (!v.ok) return NextResponse.json({ error: v.chyba }, { status: v.status });
        sklad = v.sklad;
      } catch (e) {
        console.error('[uctenky] položky se nepodařilo uložit', e);
        return NextResponse.json({ error: NEULOZENE_POLOZKY }, { status: 500 });
      }
    }
    if (nova) {
      audit(u.team_id, u.id, 'receipt.add', 'receipt', id,
        `${supplier ?? 'Účtenka'}${amount ? ` · ${(await menaPodniku(u.team_id)).money(amount)}` : ''}${popisZmeny(polozky.length, sklad)}`);
    }
    const [ulozena] = await sql`
      SELECT id, photo_url AS "photoUrl", supplier, amount, note, created_at AS "createdAt", purchase_date AS "purchaseDate", category
      FROM receipts WHERE id = ${id} AND team_id = ${u.team_id}` as any[];
    return NextResponse.json({ ok: true, receipt: { ...ulozena, toStock: doSkladu, items: polozky.length ? await polozkyUctenky(u.team_id, id) : [] }, stock: sklad });
  } catch (e) {
    console.error('[uctenky] uložení selhalo', e);
    return NextResponse.json({ error: 'Účtenku se nepodařilo uložit. Zkus to za chvíli znovu, podruhé se nic nezaloží.' }, { status: 500 });
  } finally {
    if (zamek) await odemkniUctenku(u.team_id, zamek.id, zamek.token);
  }
}

/** „ · 4 položky, sklad +3" do Historie změn. */
function popisZmeny(polozek: number, s: VysledekSkladu | null): string {
  const casti = [polozek ? `položek: ${polozek}` : '', s?.naskladneno ? `do skladu: ${s.naskladneno}` : '', s?.odebrano ? `ze skladu: ${s.odebrano}` : ''].filter(Boolean);
  return casti.length ? ` · ${casti.join(', ')}` : '';
}

export async function PATCH(req: NextRequest) {
  const u = await clen('finance.uctenky_upravit');
  if (jeOdpoved(u)) return u;
  const b = await req.json().catch(() => ({}));
  const id = parseInt(b.id);
  if (!Number.isFinite(id)) return NextResponse.json({ error: 'Neplatné ID' }, { status: 400 });
  // Bez `items` zůstanou položky, jak jsou; prázdný seznam je smaže.
  const vstup = b.items === undefined ? null : cistePolozky(b.items);
  if (vstup && !vstup.ok) return NextResponse.json({ error: vstup.chyba }, { status: 400 });
  const zadana = castkaUctenky(b.amount);
  if (!zadana.ok) return NextResponse.json({ error: zadana.chyba }, { status: 400 });
  await priprav();
  // Úprava drží účtenku celou dobu: souběžné smazání nebo druhá úprava počkají a pak pracují
  // s tím, co tahle nechala (dřív se proplétaly a ve skladu zůstalo zboží smazané účtenky).
  const z = await zamkniUctenku(u.team_id, id);
  if (z === 'neni') return NextResponse.json({ error: 'Účtenka nenalezena' }, { status: 404 });
  if (!z) return NextResponse.json({ error: UCTENKA_ZAMCENA }, { status: 409 });
  try {
    const [row] = await sql`SELECT * FROM receipts WHERE id = ${id} AND team_id = ${u.team_id}`;
    if (!row) return NextResponse.json({ error: 'Účtenka nenalezena' }, { status: 404 });
    const supplier = b.supplier !== undefined ? (b.supplier ? String(b.supplier).trim().slice(0, 160) : null) : row.supplier;
    const amount = b.amount !== undefined
      ? (zadana.hodnota ?? (vstup ? castkaZPolozek(vstup.polozky) : null))
      : row.amount;
    const note = b.note !== undefined ? (b.note ? String(b.note).trim().slice(0, 1000) : null) : row.note;
    // Kolo 81: datum nákupu a kategorie se dají opravit z detailu v knize výdajů.
    const dnes = pragueToday();
    const purchaseDate = b.purchaseDate !== undefined ? datumNakupu(b.purchaseDate, dnes) : (row.purchase_date ?? null);
    if (b.purchaseDate !== undefined && !purchaseDate) return NextResponse.json({ error: 'Datum nákupu musí být ve tvaru RRRR-MM-DD a nejpozději dnes.' }, { status: 400 });
    const category = b.category !== undefined ? (jeKategorieUctenky(b.category) ? b.category : null) : (row.category ?? null);
    if (b.category !== undefined && !category) return NextResponse.json({ error: 'Neznámá kategorie účtenky.' }, { status: 400 });
    const den = purchaseDate ?? pragueDaySafe(row.created_at);
    const k = kontext(u, id, supplier, den);
    let polozky = vstup?.polozky ?? null;
    let doSkladu = b.toStock === undefined ? row.to_stock === true : b.toStock === true;
    if (!polozky && b.toStock !== undefined && doSkladu !== (row.to_stock === true)) polozky = await polozkyUctenky(u.team_id, id);
    if (polozky) {
      if (polozky.length === 0) doSkladu = false;
      const vada = await overPolozky(k, polozky, doSkladu);
      if (vada) return NextResponse.json({ error: vada.chyba }, { status: vada.status });
    }
    await sql`UPDATE receipts SET supplier = ${supplier}, amount = ${amount}, note = ${note}, purchase_date = ${purchaseDate}, category = ${category} WHERE id = ${id} AND team_id = ${u.team_id}`;
    let sklad: VysledekSkladu | null = null;
    if (polozky) {
      try {
        const v = await ulozPolozky(k, polozky, doSkladu);
        if (!v.ok) return NextResponse.json({ error: v.chyba }, { status: v.status });
        sklad = v.sklad;
        await sql`UPDATE receipts SET to_stock = ${doSkladu} WHERE id = ${id} AND team_id = ${u.team_id}`;
      } catch (e) {
        console.error('[uctenky] položky se nepodařilo uložit', e);
        return NextResponse.json({ error: 'Položky se nepodařilo uložit celé. Zkus to znovu, nic se nepřičte dvakrát.' }, { status: 500 });
      }
    }
    audit(u.team_id, u.id, 'receipt.update', 'receipt', id, `${supplier ?? 'Účtenka'}${popisZmeny(polozky?.length ?? 0, sklad)}`);
    return NextResponse.json({ ok: true, amount, stock: sklad, ...(polozky ? { items: await polozkyUctenky(u.team_id, id), toStock: doSkladu } : {}) });
  } catch (e) {
    console.error('[uctenky] úprava selhala', e);
    return NextResponse.json({ error: 'Účtenku se nepodařilo upravit. Zkus to za chvíli znovu.' }, { status: 500 });
  } finally {
    await odemkniUctenku(u.team_id, id, z.token);
  }
}

/**
 * Smazání: `?id=5` nechá sklad být, `?id=5&sklad=vratit` odebere, co účtenka
 * naskladnila (nejvýš na nulu; co se mezitím prodalo, se nevymýšlí).
 */
export async function DELETE(req: NextRequest) {
  const u = await clen('finance.uctenky_upravit');
  if (jeOdpoved(u)) return u;
  const q = new URL(req.url).searchParams;
  const id = parseInt(q.get('id') ?? '');
  if (!Number.isFinite(id)) return NextResponse.json({ error: 'Neplatné ID' }, { status: 400 });
  const vratit = q.get('sklad') === 'vratit';
  if (vratit && !u.smiSklad) return NextResponse.json({ error: 'Na změnu skladu nemáš oprávnění. Účtenku můžeš smazat a sklad nechat, jak je.' }, { status: 403 });
  await priprav();
  // Smazání počká na rozdělanou úpravu téže účtenky: vrací pak ze skladu to, co úprava opravdu nechala.
  const z = await zamkniUctenku(u.team_id, id);
  if (z === 'neni') return NextResponse.json({ ok: true, stock: null });
  if (!z) return NextResponse.json({ error: UCTENKA_ZAMCENA }, { status: 409 });
  try {
    const [row] = await sql`SELECT * FROM receipts WHERE id = ${id} AND team_id = ${u.team_id}`;
    if (!row) return NextResponse.json({ ok: true, stock: null });
    let sklad: VysledekSkladu | null = null;
    if (vratit) sklad = await vratZeSkladu(kontext(u, id, row.supplier ?? null, row.purchase_date ?? pragueDaySafe(row.created_at)));
    await sql`DELETE FROM receipt_items WHERE receipt_id = ${id} AND team_id = ${u.team_id}`.catch(() => { /* před migrací */ });
    await sql`DELETE FROM receipts WHERE id = ${id} AND team_id = ${u.team_id}`;
    audit(u.team_id, u.id, 'receipt.delete', 'receipt', id, `${row.supplier ?? 'Účtenka'}${popisZmeny(0, sklad)}`);
    return NextResponse.json({ ok: true, stock: sklad });
  } catch (e) {
    console.error('[uctenky] smazání selhalo', e);
    return NextResponse.json({ error: 'Účtenku se nepodařilo smazat. Zkus to za chvíli znovu.' }, { status: 500 });
  } finally {
    await odemkniUctenku(u.team_id, id, z.token);
  }
}

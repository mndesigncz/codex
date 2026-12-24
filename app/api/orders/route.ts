// Objednávky u dodavatelů.
//
// Kolo 67: dřív „jen vedení, jde o peníze". Teď se rozlišuje, co kdo dělá:
// sestavit objednávku (`nakup.vytvorit`) a odeslat ji dodavateli e-mailem
// (`nakup.odeslat`) jsou dvě věci — odeslání je závazek navenek. Nákupní
// cenu objednávky vidí jen `sklad.ceny` a zapisuje při příjmu jen
// `sklad.ceny_upravit`; zboží přijmout může i ten, kdo ceny nevidí.

import { NextRequest, NextResponse } from 'next/server';
import { sendOrderEmail } from '@/lib/email';
import { jazykPodniku } from '@/lib/i18n/jazykPozadavku';
import { neon } from '@neondatabase/serverless';
import { ensureProductionTasks } from '@/lib/production';
import { tymyCiselniku } from '@/lib/tenant';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { cenaZDb, cenaZFormulare } from '@/lib/cena';
import { cenaKZapisu } from '@/lib/cenaSloupce';
import { pohybSkladu, zapisNakupniCenu, zaokrouhleniSkladu } from '@/lib/naskladneni';
import { overPrijem, type PolozkaObjednavky } from '@/lib/skladPrehled';
import { audit } from '@/lib/audit';
import { cisloDokladu, fotkyObjednavky, idUploadu, MAX_FOTEK_PRIJEMKY } from '@/lib/ucetniExport';

export const dynamic = 'force-dynamic';

const sql = neon(process.env.DATABASE_URL!);

interface OrderItem { name: string; qty: number; unit: string; itemId?: number | null }

function cleanItems(raw: any): OrderItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((i: any) => ({
      name: String(i?.name ?? '').trim().slice(0, 120),
      qty: Math.max(1, Math.round(Number(i?.qty)) || 1),
      unit: String(i?.unit ?? 'ks').slice(0, 12),
      itemId: Number.isFinite(parseInt(i?.itemId)) ? parseInt(i.itemId) : null,
    }))
    .filter(i => i.name);
}

// Cena za balení zapsaná při příjmu po položkách je nákupní cena — bez `sklad.ceny` z řádků zmizí stejně jako totalCost.
const polozkyProRoli = (items: unknown, sCenou: boolean) =>
  (Array.isArray(items) ? items : []).map((x: any) => (sCenou || !x || typeof x !== 'object' ? x : (({ unitCost: _u, ...zbytek }) => zbytek)(x)));

const shape = (r: any, sCenou: boolean) => ({
  id: r.id, supplier: r.supplier, items: polozkyProRoli(r.items, sCenou), totalCost: sCenou ? cenaZDb(r.total_cost) : null, // NUMERIC chodí jako řetězec
  status: r.status, note: r.note, createdAt: r.created_at, receivedAt: r.received_at,
  createdByName: r.created_by_name ?? null,
  // Doklad k příjemce (pro účetní): číslo dodacího listu / faktury a jeho fotky.
  docNumber: r.doc_number ?? null, docPhotos: fotkyObjednavky(r.doc_photos),
  // Co se při příjmu nepodařilo přičíst do skladu a čeká na doplnění (názvy položek).
  restockPending: nedoplnene(r).map(i => String((Array.isArray(r.items) ? r.items : [])[i]?.name ?? '')).filter(Boolean),
});

/** Indexy řádků objednávky, které se při příjmu nepodařilo naskladnit. */
function nedoplnene(r: any): number[] {
  const v = r?.restock_pending;
  return Array.isArray(v) ? v.map(Number).filter(i => Number.isInteger(i) && i >= 0) : [];
}

/**
 * Přičte řádky objednávky do skladu. Vrací, kolik se jich přičetlo, a indexy těch, kde změna
 * skladu spadla (výpadek databáze). Položka, kterou sklad nevede, není chyba: jen se nepřičte.
 */
async function naskladni(c: { teamId: number; meId: number }, id: number, items: PolozkaObjednavky[], indexy: number[], kolik: (i: number) => number, cena: (i: number) => number | null | undefined, poznamka: string) {
  let restocked = 0;
  const selhalo: number[] = [];
  for (const i of indexy) {
    const it = items[i];
    const q = kolik(i);
    if (!it || !(q > 0)) continue; // nedorazilo nic — sklad se nemění
    try {
      const pohyb = await pohybSkladu({ teamId: c.teamId, meId: c.meId, itemId: it.itemId ?? null, nazev: it.name, zmena: q, poznamka });
      if (pohyb) {
        restocked++;
        // Cena za balení tam, kde přišla.
        const uc = cena(i);
        if (uc != null) await zapisNakupniCenu(c.teamId, pohyb.itemId, uc);
      }
    } catch (e) {
      console.error(`[orders] příjem #${id}: „${it.name}“ se nepodařilo naskladnit`, e);
      selhalo.push(i);
    }
  }
  return { restocked, selhalo };
}

/** Zapíše, co zbývá doplnit. Když to nejde (sloupec před migrací), aspoň to řekne odpověď. */
async function zapisNedoplnene(teamId: number, id: number, indexy: number[]): Promise<void> {
  try {
    await sql`UPDATE orders SET restock_pending = ${indexy.length ? JSON.stringify(indexy) : null} WHERE id = ${id} AND team_id = ${teamId}`;
  } catch (e) { console.error('[orders] nedoplněné položky se nepodařilo zapsat', e); }
}

/**
 * Doplnění skladu u přijaté objednávky, kde naskladnění některé položky spadlo. Seznam se nejdřív
 * zabere (dva souběžné pokusy nepřičtou totéž dvakrát), co spadne znovu, se do něj vrátí.
 */
async function dopln(c: { teamId: number; meId: number; role: { opravneni: Set<string> } }, id: number) {
  let zabrano: any[];
  try {
    zabrano = await sql`
      UPDATE orders o SET restock_pending = NULL
      FROM (SELECT id, restock_pending, items FROM orders WHERE id = ${id} AND team_id = ${c.teamId} AND status = 'received' AND restock_pending IS NOT NULL FOR UPDATE) AS pred
      WHERE o.id = pred.id AND o.team_id = ${c.teamId}
      RETURNING pred.restock_pending, pred.items` as any[];
  } catch { zabrano = []; }
  if (zabrano.length === 0) return NextResponse.json({ error: 'U téhle objednávky není co doplnit.' }, { status: 409 });
  const items: PolozkaObjednavky[] = Array.isArray(zabrano[0].items) ? zabrano[0].items : [];
  const indexy = nedoplnene(zabrano[0]);
  const zaokrouhli = await zaokrouhleniSkladu();
  const smiCenu = c.role.opravneni.has('sklad.ceny_upravit');
  const v = await naskladni(c, id, items, indexy,
    i => zaokrouhli(Number((items[i] as any)?.received ?? items[i]?.qty) || 0),
    i => (smiCenu ? cenaZDb((items[i] as any)?.unitCost) : null),
    `Příjem objednávky #${id} (doplnění)`);
  if (v.selhalo.length) await zapisNedoplnene(c.teamId, id, v.selhalo);
  if (v.restocked > 0) { try { await ensureProductionTasks(c.teamId, c.meId); } catch { /* před migrací */ } }
  audit(c.teamId, c.meId, 'order.receive', 'order', id, `doplnění skladu: ${v.restocked} z ${indexy.length}`); // i18n-ok (detail auditu)
  const [radek] = await sql`SELECT * FROM orders WHERE id = ${id} AND team_id = ${c.teamId}`;
  return NextResponse.json({
    ok: true, order: radek ? shape(radek, c.role.opravneni.has('sklad.ceny')) : null, restocked: v.restocked,
    neuplne: v.selhalo.map(i => String(items[i]?.name ?? '')).filter(Boolean),
  });
}

// GET — objednávky podniku.
export async function GET() {
  const c = await pozaduj('nakup.zobrazit');
  if (jeOdpoved(c)) return c;
  const sCenou = c.role.opravneni.has('sklad.ceny');
  try {
    const rows = await sql`
      SELECT o.*, u.name AS created_by_name
      FROM orders o LEFT JOIN users u ON u.id = o.created_by
      WHERE o.team_id = ${c.teamId}
      ORDER BY (o.status = 'ordered') DESC, o.created_at DESC
      LIMIT 100`;
    return NextResponse.json({ orders: rows.map(r => shape(r, sCenou)) });
  } catch {
    return NextResponse.json({ orders: [] });
  }
}

// POST — create an order: { supplier?, items: [{name, qty, unit, itemId?}], note?, supplierId?, sendEmail? }.
export async function POST(req: NextRequest) {
  const c = await pozaduj('nakup.vytvorit');
  if (jeOdpoved(c)) return c;

  const b = await req.json().catch(() => ({}));
  // Odeslání se ověří dřív, než objednávka vznikne — jinak by vznikla
  // a člověk by si myslel, že odešla.
  if (b.sendEmail === true && !c.role.opravneni.has('nakup.odeslat')) {
    return NextResponse.json({ error: 'Objednávku dodavateli odesílá jen ten, kdo na to má oprávnění. Ulož ji bez odeslání.' }, { status: 403 });
  }
  const items = cleanItems(b.items);
  if (items.length === 0) return NextResponse.json({ error: 'Objednávka nemá žádné položky.' }, { status: 400 });

  const [row] = await sql`
    INSERT INTO orders (team_id, created_by, supplier, items, note)
    VALUES (${c.teamId}, ${c.meId}, ${b.supplier ? String(b.supplier).slice(0, 120) : null},
            ${JSON.stringify(items)}, ${b.note ? String(b.note).slice(0, 500) : null})
    RETURNING *`;

  // Link the supplier entity and — when asked and it has an e-mail — send the
  // order straight out. Both steps are additive; the order exists regardless.
  const supplierId = parseInt(b.supplierId);
  let emailed = false;
  // Proč se neodeslalo — obrazovka to má říct, ne mlčet. Dřív se
  // `email_sent_at` zapsalo i při odmítnutí, protože `send()` nepadá:
  // chybu vrací v odpovědi. Vedoucí pak čekal na zboží, které nikdo
  // neobjednal.
  let emailError: string | null = null;
  if (Number.isFinite(supplierId)) {
    try { await sql`UPDATE orders SET supplier_id = ${supplierId} WHERE id = ${row.id}`; } catch { /* not migrated */ }
    if (b.sendEmail === true) {
      try {
        // Dodavatel smí být i ze zdrojového podniku organizace (kolo 60);
        // objednávka sama zůstává řádek tohoto podniku a e-mail odchází
        // z účtu toho, kdo objednává.
        const tymy = await tymyCiselniku(c.teamId, 'dodavatele');
        const [sup] = await sql`SELECT name, email FROM suppliers WHERE id = ${supplierId} AND team_id = ANY(${tymy})`;
        if (!sup?.email) {
          emailError = 'Dodavatel nemá uložený e-mail.';
        } else {
          const [team] = await sql`SELECT name FROM teams WHERE id = ${c.teamId}`;
          // Odpověď musí dojít živému člověku. Tým vlastní kontaktní
          // adresu nemá, takže se bere e-mail toho, kdo objednává.
          const [me] = await sql`SELECT email FROM users WHERE id = ${c.meId}`;
          const text = items.map((i: any) => `• ${i.name} — ${i.qty} ${i.unit ?? ''}`.trim()).join('\n');
          // Odpověď dodavatele musí dojít do podniku, ne odesílací službě.
          const replyTo = (me?.email as string | undefined) || null;
          const res = await sendOrderEmail(sup.email, team?.name ?? 'Podnik', text, b.note ?? null, replyTo, await jazykPodniku(c.teamId));
          if (res.sent) {
            await sql`UPDATE orders SET email_sent_at = NOW() WHERE id = ${row.id}`;
            emailed = true;
          } else {
            // Text chyby odesílací služby ven nejde (umí prozradit adresu
            // účtu); do logu ano.
            console.error('[orders] e-mail dodavateli neodešel', res.error);
            emailError = 'E-mail dodavateli se nepodařilo odeslat. Zkontroluj jeho adresu, nebo objednávku pošli jinak.';
          }
        }
      } catch (e: any) {
        console.error('[orders] e-mail dodavateli neodešel', e);
        emailError = 'E-mail dodavateli se nepodařilo odeslat. Zkontroluj jeho adresu, nebo objednávku pošli jinak.';
      }
    }
  }
  return NextResponse.json({ ok: true, order: shape(row, c.role.opravneni.has('sklad.ceny')), emailed, emailError });
}

// PATCH — receive or cancel: { id, action: 'received'|'cancelled'|'restock', totalCost?, restock?, received? }.
// `restock` = doplnit do skladu, co se při příjmu nepodařilo přičíst (odpověď příjmu to hlásí v `neuplne`).
// Receiving with restock=true adds the ordered quantities to matching stock items.
// `received: [{ i?, itemId, qty, unitCost? }]` (kolo 7) = příjem po položkách: naskladní se, co opravdu
// přišlo, cena za balení se zapíše do inventory_items.unit_cost a do orders.items[i] (received, unitCost).
// Bez `received` je chování beze změny (přišlo vše, co se objednalo).
export async function PATCH(req: NextRequest) {
  const c = await pozaduj('nakup.prijmout');
  if (jeOdpoved(c)) return c;

  const b = await req.json().catch(() => ({}));
  const id = parseInt(b.id);
  const action = b.action === 'received' ? 'received' : b.action === 'cancelled' ? 'cancelled' : null;
  if (Number.isFinite(id) && b.action === 'restock') return dopln(c, id);
  if (!Number.isFinite(id) || !action) return NextResponse.json({ error: 'Neplatný požadavek' }, { status: 400 });

  const [order] = await sql`SELECT * FROM orders WHERE id = ${id} AND team_id = ${c.teamId}`;
  if (!order) return NextResponse.json({ error: 'Objednávka nenalezena' }, { status: 404 });
  if (order.status !== 'ordered') return NextResponse.json({ error: 'Objednávka už je vyřízená.' }, { status: 409 });

  // Cena příjmu smí mít haléře (123,45 €); jen tam, kde je sloupec už NUMERIC
  // (lib/cenaSloupce), jinak se zaokrouhlí na celé jako dřív. Text, který cena
  // není, se odmítne — dřív se z něj tiše stala nula.
  const zadanaCena = action === 'received' ? cenaZFormulare(b.totalCost) : { ok: true as const, hodnota: null };
  if (!zadanaCena.ok) return NextResponse.json({ error: 'Cena musí být číslo, třeba 123,45.' }, { status: 400 });
  const smiCenu = c.role.opravneni.has('sklad.ceny_upravit');
  const totalCost = await cenaKZapisu('orders.total_cost', zadanaCena.hodnota);
  if (totalCost != null && !smiCenu) {
    return NextResponse.json({ error: 'Nákupní cenu zapisuje jen ten, kdo smí měnit ceny. Přijmi zboží bez ní.' }, { status: 403 });
  }

  // Příjem po položkách se ověří celý dřív, než se cokoli zapíše (cizí položka, nesmyslné
  // množství nebo cena bez oprávnění = nic se nepřijme).
  const items: PolozkaObjednavky[] = Array.isArray(order.items) ? order.items : [];
  let poPolozkach: Extract<ReturnType<typeof overPrijem>, { ok: true }> | null = null;
  if (action === 'received' && b.received != null) {
    const o = overPrijem(items, b.received, smiCenu);
    if (!o.ok) return NextResponse.json({ error: o.chyba }, { status: o.status });
    poPolozkach = o;
  }
  // Doklad k příjmu (pro účetní): číslo dodacího listu / faktury a nejvýš 4 fotky. Fotky musí
  // být nahrané v TOMHLE podniku — cizí adresa /api/upload/<id> se odmítne dřív, než se cokoli zapíše.
  const docNumber = action === 'received' ? cisloDokladu(b.docNumber) : null;
  const docPhotos = action === 'received' ? fotkyObjednavky(b.docPhotos) : [];
  if (action === 'received' && Array.isArray(b.docPhotos) && b.docPhotos.length > MAX_FOTEK_PRIJEMKY) {
    return NextResponse.json({ error: `K příjmu jdou přiložit nejvýš ${MAX_FOTEK_PRIJEMKY} fotky dokladu.` }, { status: 400 });
  }
  if (docPhotos.length) {
    const ids = docPhotos.map(u => idUploadu(u)!);
    const nalezene = await sql`SELECT id FROM uploads WHERE team_id = ${c.teamId} AND id = ANY(${ids})` as any[];
    if (nalezene.length !== ids.length) return NextResponse.json({ error: 'Fotka dokladu nepatří k tomuto podniku. Vyfoť ji znovu.' }, { status: 400 });
  }

  // Množství skladu je v DDL INTEGER, dokud někdo nespustí migraci (lib/cenaSloupce):
  // 2,5 kg se pak naskladní zaokrouhleně, jinak by databáze přičtení odmítla.
  const zaokrouhli = await zaokrouhleniSkladu();
  const prislo = (i: number) => zaokrouhli(poPolozkach ? poPolozkach.radky[i].qty : Number(items[i]?.qty) || 0);
  // Do řádků objednávky se uloží, co přišlo a za kolik (historie ukáže „nedodáno 2 ks").
  const noveItems = poPolozkach
    ? items.map((it, i) => ({ ...it, received: poPolozkach!.radky[i].qty, ...(poPolozkach!.radky[i].unitCost != null ? { unitCost: poPolozkach!.radky[i].unitCost } : {}) }))
    : null;

  // Podmínka na stav i tady: dvojklik na Přijmout by jinak zboží přičetl dvakrát.
  const [row] = noveItems
    ? await sql`
      UPDATE orders
      SET status = ${action},
          total_cost = ${totalCost},
          received_at = ${new Date().toISOString()},
          items = ${JSON.stringify(noveItems)}
      WHERE id = ${id} AND team_id = ${c.teamId} AND status = 'ordered'
      RETURNING *`
    : await sql`
      UPDATE orders
      SET status = ${action},
          total_cost = ${totalCost},
          received_at = ${action === 'received' ? new Date().toISOString() : null}
      WHERE id = ${id} AND team_id = ${c.teamId} AND status = 'ordered'
      RETURNING *`;
  if (!row) return NextResponse.json({ error: 'Objednávka už je vyřízená.' }, { status: 409 });

  let radek = row;
  if (action === 'received' && (docNumber || docPhotos.length)) {
    try {
      const [s2] = await sql`
        UPDATE orders SET doc_number = ${docNumber}, doc_photos = ${docPhotos.length ? JSON.stringify(docPhotos) : null}
        WHERE id = ${id} AND team_id = ${c.teamId}
        RETURNING *`;
      if (s2) radek = s2;
    } catch { /* sloupce před migrací — příjem platí i bez dokladu */ }
  }

  // Auto-restock: add received (bez received[] objednané) quantities to matching inventory items.
  // Dřív chybu jedné položky spolkl `catch` a objednávka zůstala „přijatá" s položkou, která se už
  // nikdy nedopočítala (nález N40). Teď se nedoplněné řádky zapíšou k objednávce a jdou doplnit.
  let restocked = 0;
  let neuplne: string[] = [];
  const castecny = poPolozkach?.castecny === true;
  const poznamka = castecny ? `Příjem objednávky #${id} (částečný)` : `Příjem objednávky #${id}`;
  if (action === 'received' && b.restock !== false) {
    const v = await naskladni(c, id, items, items.map((_, i) => i), prislo, i => poPolozkach?.radky[i].unitCost, poznamka);
    restocked = v.restocked;
    if (v.selhalo.length) {
      await zapisNedoplnene(c.teamId, id, v.selhalo);
      neuplne = v.selhalo.map(i => String(items[i]?.name ?? '')).filter(Boolean);
      const [znovu] = await sql`SELECT * FROM orders WHERE id = ${id} AND team_id = ${c.teamId}`.catch(() => []) as any[];
      if (znovu) radek = znovu;
    }
  }

  if (action === 'received') {
    const nedorazilo = poPolozkach ? poPolozkach.radky.filter(r => r.qty < (Number(items[r.i]?.qty) || 0)).length : 0;
    audit(c.teamId, c.meId, castecny ? 'order.receive.partial' : 'order.receive', 'order', id,
      [order.supplier, castecny ? `nedodáno ${nedorazilo} z ${items.length}` : null].filter(Boolean).join(' · ') || undefined); // i18n-ok (detail auditu)
  }

  // Příjem surovin může odblokovat výrobu (vlajky v nákupu zmizí, úkol se přepíše).
  if (restocked > 0) { try { await ensureProductionTasks(c.teamId, c.meId); } catch { /* před migrací */ } }
  return NextResponse.json({ ok: true, order: shape(radek, c.role.opravneni.has('sklad.ceny')), restocked, castecny, neuplne });
}

// DELETE ?id= — remove an order record.
export async function DELETE(req: NextRequest) {
  const c = await pozaduj('nakup.prijmout');
  if (jeOdpoved(c)) return c;
  const id = parseInt(new URL(req.url).searchParams.get('id') ?? '');
  if (!Number.isFinite(id)) return NextResponse.json({ error: 'Neplatné ID' }, { status: 400 });
  await sql`DELETE FROM orders WHERE id = ${id} AND team_id = ${c.teamId}`;
  return NextResponse.json({ ok: true });
}

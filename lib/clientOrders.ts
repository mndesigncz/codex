// Objednávka od stolu: společná logika pro hosta, obsluhu i vedení.
//
// Tok: host pošle objednávku (new) → obsluha ji do pěti minut potvrdí
// (confirmed) nebo odmítne (declined) → připraví a označí hotovou (done).
// Při potvrzení s napojenou pokladnou se objednávka zapíše přes Delivery API
// na stůl, který pokladna zná, takže obsluha markuje z jednoho místa.
// Hotová objednávka připíše body za útratu a razítko za návštěvu (nejvýš
// jedno denně, ať tři čaje nejsou tři návštěvy).

import { pripisUtratu } from './urovneDb';
import { aktivniBonus } from './bonusAkceDb';
import { poznamkaRazitek } from './bonusAkce';
import { sql, award, stampVisit, ensureProfile } from './client';
import { clenoveSOpravnenim } from './opravneniDb';
import { normName } from './menuPos';
import { zdrojTrzeb } from './zdrojTrzeb';
import { getConnection, createTableOrder, confirmTableOrder, tableOrderState, StoryousError } from './storyous';
import { notifyUser, notifyUsers } from './push';
import { pragueToday, pragueDayOf, parseDbTime } from './pragueTime';
import { createHmac } from 'crypto';
import { naHalere } from './cena.ts';
import { menaPodniku } from './menaPodniku';
import { odmenaZUctu, zapisZbytek } from './bodyPravidlaDb';
import { bodyZObjednavky, zdrojeZProfilu } from './bodyZdroje';
import { podpisoveTajemstvi } from './tajemstvi';

// ---- Ochrana: sedí host opravdu u stolu? ------------------------------------
//
// Dvě nezávislé stopy. QR na stole nese tajný kód stolu, který odkaz z domova
// nemá. Poloha z telefonu se porovná s polohou podniku; přesnost bývá 10 až
// 50 m, venku míň, v suterénu hůř — proto se k poloměru přičítá přesnost
// (nejvýš 50 m), ať poctivý host v zadní místnosti neprojde jako podvodník.
// Obě stopy jdou obejít jen s úsilím; proti běžnému „objednám ze zastávky"
// stačí. Ověřená objednávka může jít rovnou do pokladny, neověřenou musí
// potvrdit obsluha.

export interface GeoIn { lat: number; lng: number; accuracy: number }
export type GeoStatus = 'ok' | 'far' | 'none' | 'off';

export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000, toRad = (d: number) => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

/** Účinný režim polohy: bez souřadnic podniku se poloha neověřuje. */
export function geoMode(profile: any): 'off' | 'warn' | 'block' {
  const m = String(profile?.order_geo ?? 'off');
  if (m === 'off' || profile?.lat == null || profile?.lng == null) return 'off';
  return m === 'block' ? 'block' : 'warn';
}

export function checkGeo(profile: any, geo: GeoIn | null): { status: GeoStatus; distance: number | null } {
  if (geoMode(profile) === 'off') return { status: 'off', distance: null };
  if (!geo || !Number.isFinite(geo.lat) || !Number.isFinite(geo.lng)) return { status: 'none', distance: null };
  const d = distanceM(Number(profile.lat), Number(profile.lng), geo.lat, geo.lng);
  const slack = Math.min(50, Math.max(0, Number(geo.accuracy) || 0));
  return { status: d <= (Number(profile.geo_radius_m) || 100) + slack ? 'ok' : 'far', distance: d };
}

export function parseGeo(raw: any): GeoIn | null {
  if (!raw || typeof raw !== 'object') return null;
  const lat = Number(raw.lat), lng = Number(raw.lng), accuracy = Number(raw.accuracy);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng, accuracy: Number.isFinite(accuracy) ? accuracy : 9999 };
}

/** Podpis adresy, na kterou pokladna hlásí stav objednávky. */
export function callbackSig(orderId: number, event: string): string {
  return createHmac('sha256', podpisoveTajemstvi()).update(`${orderId}:${event}`).digest('hex').slice(0, 24);
}
function callbackUrls(orderId: number): { confirm: string; dispatch: string; decline: string } | undefined {
  const origin = process.env.NEXTAUTH_URL?.replace(/\/$/, '');
  if (!origin) return undefined;
  const u = (e: string) => `${origin}/api/client/pos/callback?o=${orderId}&e=${e}&k=${callbackSig(orderId, e)}`;
  return { confirm: u('confirm'), dispatch: u('dispatch'), decline: u('decline') };
}

export interface OrderLineIn { id: number; count: number }
export interface OrderLine { itemId: number; name: string; price: number; count: number; posProductId: string | null }

/** Položky objednávky ověřené proti nabídce podniku — ceny z databáze, ne od hosta. */
export async function buildLines(teamId: number, menuSlug: string | null, lines: OrderLineIn[]): Promise<{ lines: OrderLine[]; total: number; error?: string }> {
  const ids = Array.from(new Set(lines.map(l => Math.trunc(Number(l.id))).filter(n => n > 0))).slice(0, 40);
  if (!ids.length) return { lines: [], total: 0, error: 'Vyber aspoň jednu položku.' };
  const [board] = menuSlug
    ? await sql`SELECT id FROM menu_boards WHERE team_id = ${teamId} AND slug = ${menuSlug} AND enabled IS NOT FALSE ORDER BY id LIMIT 1`
    : await sql`SELECT id FROM menu_boards WHERE team_id = ${teamId} AND enabled IS NOT FALSE ORDER BY id LIMIT 1`;
  if (!board) return { lines: [], total: 0, error: 'Podnik nemá zveřejněnou nabídku.' };
  const rows = await sql`
    SELECT i.id, i.name, i.price, i.sold_out, i.pos_product_id FROM menu_items i
    JOIN menu_sections s ON s.id = i.section_id WHERE s.board_id = ${board.id} AND i.id = ANY(${ids})` as any[];
  const byId = new Map(rows.map(r => [Number(r.id), r]));
  // Položka s velikostmi (Terminál) se přes web objednat nedá: host by zaplatil cenu bez výběru velikosti.
  // Skrytá z menu (on_menu = false) taky ne. Bez migrace Terminálu se nic z toho nehlídá.
  try {
    const zakazane = await sql`
      SELECT i.id FROM menu_items i JOIN menu_sections s ON s.id = i.section_id
      WHERE s.board_id = ${board.id} AND i.id = ANY(${ids})
        AND (i.on_menu = FALSE OR EXISTS (SELECT 1 FROM menu_item_variants v WHERE v.item_id = i.id))` as any[];
    const zakazId = new Set(zakazane.map(r => Number(r.id)));
    for (const l of lines) {
      const r = byId.get(Math.trunc(Number(l.id)));
      if (r && zakazId.has(Number(r.id))) return { lines: [], total: 0, error: `${r.name} se objednává u obsluhy.` };
    }
  } catch { /* sloupce a tabulky Terminálu ještě nejsou */ }
  const out: OrderLine[] = [];
  for (const l of lines) {
    const r = byId.get(Math.trunc(Number(l.id)));
    if (!r) continue;
    if (r.sold_out) return { lines: [], total: 0, error: `${r.name} je vyprodáno.` };
    const count = Math.max(1, Math.min(20, Math.trunc(Number(l.count)) || 1));
    out.push({ itemId: Number(r.id), name: String(r.name), price: Number(r.price) || 0, count, posProductId: r.pos_product_id ? String(r.pos_product_id) : null });
  }
  if (!out.length) return { lines: [], total: 0, error: 'Položky z nabídky nesedí, obnov stránku.' };
  return { lines: out, total: naHalere(out.reduce((a, l) => a + l.price * l.count, 0)) };
}

export const ORDER_FLOW: Record<string, string[]> = { new: ['confirmed', 'declined'], confirmed: ['done', 'declined'] };

/**
 * Odeslání objednávky do pokladny. Vlastní funkce, ne krok uvnitř změny
 * stavu, protože se musí dát zopakovat: když pokladna zrovna neodpoví nebo
 * chybí spárovaný stůl, objednávka nesmí zůstat navždy mimo terminál.
 *
 * Výsledek se VŽDY ukládá k objednávce (`pos_note`). Dokud se zahazoval,
 * viděla obsluha objednávku, která nikdy nedojela na kasu, a neměla jak
 * zjistit proč — a to je přesně ta chvíle, kdy appka ztratí důvěru.
 */
export async function sendToPos(teamId: number, id: number): Promise<{ posOk: boolean; posNote: string | null; posDetail?: string }> {
  const [o] = await sql`
    SELECT o.*, us.name AS customer_name, t.storyous_desk_id
    FROM client_orders o JOIN users us ON us.id = o.customer_id
    LEFT JOIN client_tables t ON t.id = o.table_id
    WHERE o.id = ${id} AND o.team_id = ${teamId}`;
  if (!o) throw new Error('Objednávka nenalezena');
  if (o.storyous_order_id) return { posOk: true, posNote: o.pos_note ?? 'Objednávka už v pokladně je.' };
  if (o.status === 'declined') return { posOk: false, posNote: 'Zamítnutá objednávka se do pokladny neposílá.' };

  const save = async (note: string | null, storyousId: string | null, state: string | null) => {
    await sql`
      UPDATE client_orders
      SET pos_note = ${note}, pos_tried_at = NOW(),
          storyous_order_id = COALESCE(${storyousId}, storyous_order_id),
          pos_state = COALESCE(${state}, pos_state), updated_at = NOW()
      WHERE id = ${id}`;
  };

  // Zdroj tržeb Terminál: objednávka padne na otevřený účet stolu (položky 'guest'), ne do Storyous.
  if ((await zdrojTrzeb(teamId)) === 'terminal') {
    const { pridejObjednavkuNaUcet } = await import('./terminalHost');
    const r = await pridejObjednavkuNaUcet(teamId, o as any);
    await save(r.note, r.ok && r.billId ? `mgr-bill-${r.billId}` : null, r.ok ? 'TERMINAL' : null);
    return { posOk: r.ok, posNote: r.note };
  }

  const conn = await getConnection(teamId);
  if (!conn) {
    const note = 'Pokladna Storyous není připojená. Připoj ji v Nastavení → Pokladna.';
    await save(note, null, null);
    return { posOk: false, posNote: note };
  }
  if (!o.storyous_desk_id) {
    const note = 'Stůl není spárovaný s pokladnou. V Klientu → Stoly dej „Načíst z pokladny", ať se stoly spárují.';
    await save(note, null, null);
    return { posOk: false, posNote: note };
  }
  let lines = (o.items as any[]) ?? [];
  if (lines.some(l => !l.posProductId)) {
    // Nejdřív podle id položky. Když se ale položka v menu mezitím smazala
    // a napsala znovu (běžný způsob, jak si ji člověk „opraví"), má nové id
    // a podle něj by se nenašla — proto se pak hledá i podle názvu, stejným
    // srovnáním jako párování v editoru menu.
    try {
      // Ze stejné nabídky, ze které host objednával — jinak by se vazba
      // dotáhla z menu, které s objednávkou nemá nic společného.
      const [prof] = await sql`SELECT menu_slug FROM client_profiles WHERE team_id = ${teamId}` as any[];
      const slug = prof?.menu_slug ? String(prof.menu_slug) : null;
      const [board] = slug
        ? await sql`SELECT id FROM menu_boards WHERE team_id = ${teamId} AND slug = ${slug} AND enabled IS NOT FALSE ORDER BY id LIMIT 1`
        : await sql`SELECT id FROM menu_boards WHERE team_id = ${teamId} AND enabled IS NOT FALSE ORDER BY id LIMIT 1`;
      const rows = board
        ? await sql`
            SELECT i.id, i.name, i.pos_product_id FROM menu_items i
            JOIN menu_sections s ON s.id = i.section_id
            WHERE s.board_id = ${board.id} AND i.pos_product_id IS NOT NULL AND i.pos_product_id <> ''` as any[]
        : [];
      const podleId = new Map<number, string>();
      const podleNazvu = new Map<string, string[]>();
      for (const r of rows) {
        const pid = String(r.pos_product_id);
        podleId.set(Number(r.id), pid);
        const k = normName(r.name);
        if (k) (podleNazvu.get(k) ?? podleNazvu.set(k, []).get(k)!).push(pid);
      }
      let doplneno = false;
      lines = lines.map(l => {
        if (l.posProductId) return l;
        let pid = podleId.get(Number(l.itemId));
        if (!pid) {
          // Dva různé produkty stejného jména radši nechat být: špatný pár
          // znamená, že na terminálu vyjede něco jiného, než si host objednal.
          const hits = Array.from(new Set(podleNazvu.get(normName(l.name)) ?? []));
          if (hits.length === 1) pid = hits[0];
        }
        if (!pid) return l;
        doplneno = true;
        return { ...l, posProductId: pid };
      });
      // Doplněné vazby se uloží zpátky k objednávce, ať sedí to, co se
      // posílá, s tím, co je vidět v příjmu.
      if (doplneno) await sql`UPDATE client_orders SET items = ${JSON.stringify(lines)}::jsonb WHERE id = ${id}`;
    } catch { /* bez menu se jede s tím, co objednávka drží */ }
  }
  const bez = lines.filter(l => !l.posProductId).map(l => String(l.name));
  if (bez.length) {
    const note = `${bez.slice(0, 4).join(', ')}${bez.length > 4 ? ` a ${bez.length - 4} další` : ''} ${bez.length === 1 ? 'nemá' : 'nemají'} produkt v pokladně, takže kasa neví, co tisknout. Spáruj ${bez.length === 1 ? 'ji' : 'je'} v Menu → Tisk na terminálu a dej „Poslat do kasy".`;
    await save(note, null, null);
    return { posOk: false, posNote: note };
  }
  try {
    const r = await createTableOrder(conn, {
      externalId: o.external_id || `mgr-ord-${o.id}`, deskId: String(o.storyous_desk_id), customerName: String(o.customer_name),
      note: o.note ?? null, items: lines.map(l => ({ itemId: String(l.posProductId), count: Number(l.count), unitPriceWithVat: Number(l.price) })),
      notification: callbackUrls(Number(o.id)),
    });
    let stav = String(r.state);
    let jak: string | null = null;
    if (!/^(CONFIRMED|ACCEPTED|DISPATCHED|DELIVERED)$/i.test(stav)) {
      const c = await confirmTableOrder(conn, String(r.orderId));
      if (c.ok) { stav = c.state || 'CONFIRMED'; jak = c.via; }
      else jak = c.error;
    }
    const prijato = /^(CONFIRMED|ACCEPTED|DISPATCHED|DELIVERED)$/i.test(stav);
    const note = prijato
      ? 'Objednávka je v pokladně přijatá — terminál ji tiskne podle nastavení tiskáren.'
      : `Objednávka je v pokladně, ale čeká na přijetí — dokud ji na terminálu nikdo nepřijme, nevytiskne se a pokladna ji po pár minutách sama odmítne.${jak ? ` (potvrzení odmítnuto: ${jak})` : ''}`;
    await save(note, String(r.orderId), stav);
    // Odpověď pokladny jen pro obsluhu, která na tlačítko klikla — v seznamu
    // by z ní byl nečitelný blok, ale při hledání příčiny je k nezaplacení.
    return { posOk: true, posNote: note, posDetail: prijato ? undefined : `${JSON.stringify(r.raw ?? {}).slice(0, 400)}${jak ? ` | potvrzení: ${jak}` : ''}` };
  } catch (e) {
    // I neznámou chybu je potřeba pojmenovat: „nepovedlo se" se nedá opravit.
    const note = e instanceof StoryousError
      ? `Pokladna objednávku nepřijala: ${e.message}`
      : `Pokladna neodpověděla: ${String((e as any)?.message ?? e).slice(0, 120)}`;
    await save(note, null, null);
    return { posOk: false, posNote: note };
  }
}

/**
 * Změna stavu objednávky obsluhou. Potvrzení pošle objednávku do pokladny,
 * hotovo připíše věrnost. Vrací poznámku o pokladně pro obrazovku.
 */
export async function setOrderStatus(teamId: number, id: number, next: string): Promise<{ status: string; posNote: string | null; posOk: boolean; loyalty: any }> {
  const [o] = await sql`SELECT o.*, us.name AS customer_name, t.storyous_desk_id FROM client_orders o JOIN users us ON us.id = o.customer_id LEFT JOIN client_tables t ON t.id = o.table_id WHERE o.id = ${id} AND o.team_id = ${teamId}`;
  if (!o) throw new Error('Objednávka nenalezena');
  const cur = String(o.status);
  if (!(ORDER_FLOW[cur] ?? []).includes(next)) throw new Error(`Z „${cur}" nejde na „${next}".`);

  let posNote: string | null = o.pos_note ?? null;
  let posOk = !!o.storyous_order_id;
  if (next === 'confirmed' && !posOk) {
    const r = await sendToPos(teamId, id);
    posOk = r.posOk; posNote = r.posNote;
  }
  // Přechod je atomický: dva současné kliky „hotovo" nepřipíšou věrnost ani útratu dvakrát.
  const prechod = await sql`UPDATE client_orders SET status = ${next}, updated_at = NOW() WHERE id = ${id} AND team_id = ${teamId} AND status = ${cur} RETURNING id`;
  if (!prechod.length) throw new Error('Objednávku mezitím změnil někdo jiný. Obnov seznam.');

  let loyalty: any = null;
  if (next === 'done') {
    const profile = await ensureProfile(teamId);
    if (profile.loyalty_on) {
      // Bonusová akce (Happy hour) se uplatní uvnitř téhož připsání, ne jako druhé.
      const bonus = await aktivniBonus(teamId);
      // Body podle pravidel podniku (minimum, vyloučené položky, zaokrouhlení, násobič úrovně, stropy). Objednávka dává body, ne cashback.
      const { odmena: odm, pravidla: prav, poznamka } = await odmenaZUctu(teamId, profile, Number(o.total), { customerId: Number(o.customer_id), bonus });
      // Nastavení „body za objednávky“ (Věrnost → Body): vypnuté objednávky body nedávají, razítko za návštěvu zůstává.
      const pts = bodyZObjednavky(zdrojeZProfilu(profile), odm.points);
      await zapisZbytek(teamId, Number(o.customer_id), prav, odm);
      const points = pts > 0 ? await award(teamId, Number(o.customer_id), pts, 'order', `ord:${o.id}`, `Útrata ${(await menaPodniku(teamId)).price(Number(o.total))}${poznamka}`) : null;
      const [m] = await sql`SELECT last_visit_at FROM client_memberships WHERE customer_id = ${o.customer_id} AND team_id = ${teamId}`;
      // Ovladač vrací TIMESTAMP jako Date, ne text — porovnává se pražský den,
      // ne prvních deset znaků řetězce.
      const last = parseDbTime(m?.last_visit_at);
      const visitedToday = !!last && pragueDayOf(last) === pragueToday();
      const stamp = visitedToday ? null : await stampVisit(teamId, Number(o.customer_id), profile, `ord:${o.id}`, bonus.razitka, poznamkaRazitek(bonus));
      // Útrata pro úrovně podle útraty: hotová objednávka se započte jednou
      // (do „done" se z ORDER_FLOW dá přejít jen jednou).
      await pripisUtratu(teamId, Number(o.customer_id), Number(o.total));
      loyalty = { points, pts, stamp };
    }
  }
  const msg = next === 'confirmed' ? 'Objednávku připravujeme.' : next === 'declined' ? 'Objednávku teď bohužel nezvládneme.' : 'Objednávka je hotová.';
  notifyUser(Number(o.customer_id), { title: msg, body: `${(o.items as any[]).map((l: any) => `${l.count}× ${l.name}`).join(', ')}`, link: '/client/me', type: next === 'declined' ? 'info' : 'success' }).catch(() => {});
  return { status: next, posNote, posOk, loyalty };
}

/** Dotáhne stav z pokladny pro potvrzenou objednávku (pokladna může zamítnout). */
export async function refreshPosState(teamId: number, order: any): Promise<string | null> {
  if (!order?.storyous_order_id || order.status !== 'confirmed') return order?.pos_state ?? null;
  // Objednávka na účtu Terminálu nemá stav v cizí pokladně.
  if (String(order.storyous_order_id).startsWith('mgr-')) return order.pos_state ?? null;
  try {
    const conn = await getConnection(teamId);
    if (!conn) return order.pos_state ?? null;
    const st = await tableOrderState(conn, String(order.storyous_order_id));
    if (st && st !== order.pos_state) await applyPosState(teamId, order, st);
    return st ?? order.pos_state ?? null;
  } catch { return order.pos_state ?? null; }
}

/**
 * Stav z pokladny → stav u nás. Odmítnutí v kase odmítne objednávku i tady,
 * vydání (DISPATCHED) ji uzavře a připíše body — obsluha pak nemusí sahat do
 * Managera vůbec. (Ovladač neumí skládat úryvky SQL, proto dva dotazy.)
 */
export async function applyPosState(teamId: number, order: any, st: string): Promise<void> {
  await sql`UPDATE client_orders SET pos_state = ${st} WHERE id = ${order.id}`;
  const cur = String(order.status);
  if (st === 'DECLINED' && cur === 'confirmed') await setOrderStatus(teamId, Number(order.id), 'declined').catch(() => {});
  if (st === 'DISPATCHED' && cur === 'confirmed') await setOrderStatus(teamId, Number(order.id), 'done').catch(() => {});
}

export async function notifyNewOrder(teamId: number, customerName: string, tableName: string | null, total: number, id: number, posNote?: string | null) {
  // Částka v měně podniku, ne natvrdo v korunách (eurová kavárna).
  const kdo = `${customerName}${tableName ? ` · ${tableName}` : ''} · ${(await menaPodniku(teamId)).price(total)}`;
  // Příjemci = kdo vstoupí do Managero client (klient.prehled), protože
  // odkaz vede tam. Ne objednavky.vyridit: to má i barista a tablet, kteří
  // objednávku vidí v příjmu obsluhy a push na obrazovku vedení by jim
  // k ničemu nebyl. Pro dnešní role je to totéž co dřív (jen Vedení).
  try {
    const ids = await clenoveSOpravnenim(teamId, 'klient.prehled');
    if (ids.length) await notifyUsers(ids, {
      title: posNote ? 'Objednávka není v pokladně' : 'Nová objednávka od stolu',
      body: posNote ? `${kdo} — ${posNote}` : kdo,
      link: '/employer/overview?mode=client&tab=orders', type: posNote ? 'warning' : 'info', category: 'booking',
    });
  } catch { /* oznámení je best-effort */ }
  void id;
}

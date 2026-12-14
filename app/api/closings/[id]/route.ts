import { NextResponse } from 'next/server';
import { audit } from '@/lib/audit';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { neon } from '@neondatabase/serverless';
import { notifyUser } from '@/lib/push';
import { pripojeniTrzeb, zdrojTrzeb } from '@/lib/zdrojTrzeb';
import { naQrPorovnani } from '@/lib/uzaverkaTerminal';
import { menaPodniku } from '@/lib/menaPodniku';
import { daySummaryFor } from '@/lib/posMirror';
import { normalizeHandover, normalizeMovements } from '@/lib/closing';
import { chybejiciPredUzaverkou } from '@/lib/povinnePredUzaverkouDb';
import type { PovinnaPolozka } from '@/lib/povinnePredUzaverkou';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const sql = neon(process.env.DATABASE_URL!);

// GET — jedna uzávěrka se vším, co k ní patří.
//
// Seznam uzávěrek ukazuje shrnutí, protože jich je na obrazovce dvacet. Když
// si ale vedení jednu rozklikne, chce vidět všechno, co do ní kdo vyplnil —
// a hlavně to, co se ten den doopravdy stalo: co říká pokladna, kdo byl
// odpíchnutý, jaké postupy proběhly, jaké účtenky přibyly. Sbírá se to tady na
// serveru, aby si klient nemusel skládat obraz dne z pěti requestů.
//
// Všechno kolem uzávěrky je best-effort: chybějící migrace ani nedostupná
// pokladna nesmí shodit detail. Když se něco nepodaří, řekne se to (`notes`),
// místo aby tam tiše chyběla čísla.
export async function GET(_req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  // Kolo 67: vlastní uzávěrku vidí každý člen, cizí jen s
  // uzaverky.zobrazit_vse. Sdílený tablet historii nečte (typ účtu).
  const ctx = await pozaduj(null);
  if (jeOdpoved(ctx)) return ctx;
  const meId = ctx.meId;
  const ma = (k: string) => ctx.role.opravneni.has(k);
  if (ctx.role.typ === 'kiosk') return NextResponse.json({ error: 'Nedostatečná oprávnění' }, { status: 403 });
  const id = parseInt(params.id);
  if (!Number.isFinite(id)) return NextResponse.json({ error: 'Neplatné ID' }, { status: 400 });

  const u = { team_id: ctx.teamId };

  const [c] = await sql`
    SELECT cc.*, us.name AS author_name, us.avatar AS author_avatar
    FROM cash_closings cc LEFT JOIN users us ON us.id = cc.created_by
    WHERE cc.id = ${id} AND cc.team_id = ${u.team_id}`;
  if (!c) return NextResponse.json({ error: 'Uzávěrka nenalezena' }, { status: 404 });
  // Bez uzaverky.zobrazit_vse jen svoji.
  if (!ma('uzaverky.zobrazit_vse') && c.created_by !== meId) {
    return NextResponse.json({ error: 'Nedostatečná oprávnění' }, { status: 403 });
  }

  const teamId = u.team_id as number;
  const day: string = String(c.shift_date || c.date);
  const notes: string[] = [];
  // Kontext celého dne — docházka týmu, účtenky, postupy — patří k
  // uzaverky.zobrazit_vse; porovnání s tržbou z pokladny navíc k
  // finance.trzby. Ostatním se vrací jejich vlastní uzávěrka a nic navíc.
  const full = ma('uzaverky.zobrazit_vse');
  const sTrzbou = full && ma('finance.trzby');
  // Mzdový snímek: cizí jen s finance.mzdy, vlastní s finance.moje_mzda.
  const sMzdou = ma('finance.mzdy') || (c.created_by === meId && ma('finance.moje_mzda'));
  if (!sMzdou) { delete c.wage_rate; delete c.wage_earned; delete c.worked_ms; }
  // Tržba z kasy cizí uzávěrky jen s finance.trzby (stejně jako kalendář a
  // seznam) — jinak by ji z detailu vyčetla role typu Provozní, které ji
  // katalog slibuje skrýt. Vlastní uzávěrku autor vyplnil sám, vidí ji celou.
  // Vedení má finance.trzby, ostatní dnešní role cizí detail nevidí.
  let trzbaSkryta = false;
  if (!ma('finance.trzby') && Number(c.created_by) !== meId) {
    for (const k of ['cash_revenue', 'card_revenue', 'tips', 'tips_card', 'closing_cash', 'expected', 'event_breakdown']) delete c[k];
    trzbaSkryta = true;
  }

  // --- plánovaná směna a kdo měl ten den službu (surové řádky) ---
  let plannedRows: any[] = [];
  if (full) try {
    plannedRows = await sql`
      SELECT s.employee_id, s.start_time, s.end_time, s.type, s.auto_created
      FROM shifts s WHERE s.team_id = ${teamId} AND s.date = ${day}
      ORDER BY s.start_time` as any[];
  } catch { /* nepodstatné */ }

  // --- docházka: kdo byl doopravdy odpíchnutý (surové řádky) ---
  // Obchodní den končí po půlnoci, takže se berou i záznamy z noci na další den.
  let attendanceRows: any[] = [];
  if (full) try {
    attendanceRows = await sql`
      SELECT te.id, te.employee_id, te.clock_in, te.clock_out, te.source, te.note
      FROM time_entries te
      WHERE te.team_id = ${teamId}
        AND to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') = ${day}
      ORDER BY te.clock_in` as any[];
  } catch { /* nepodstatné */ }

  // --- lidé: kdo na směně byl a kdo uzávěrku pokrývá ---
  // Kolo 62: jména se berou z id v samotné uzávěrce, směnách a docházce, ne
  // ze seznamu členů podniku — člen přepnutý jinam (nebo bývalý) by z osádky
  // historického dne vypadl. Přístup k řádkům už hlídá cc.team_id výš.
  const people = new Map<number, { id: number; name: string; avatar: string | null }>();
  const ids = new Set<number>();
  const pridej = (v: any) => { const n = Number(v); if (Number.isFinite(n) && n > 0) ids.add(n); };
  pridej(c.created_by);
  pridej(c.approved_by);
  for (const x of (Array.isArray(c.shift_employees) ? c.shift_employees : [])) pridej(x);
  for (const s of plannedRows) pridej(s.employee_id);
  for (const t of attendanceRows) pridej(t.employee_id);
  try {
    if (ids.size) for (const p of await sql`SELECT id, name, avatar FROM users WHERE id = ANY(${[...ids]})` as any[]) {
      people.set(Number(p.id), { id: Number(p.id), name: p.name, avatar: p.avatar ?? null });
    }
  } catch { /* nepodstatné */ }
  // Kdo v první dávce nebyl (postup, úkol nebo účtenka od člověka mimo
  // osádku dne), dostane zástupný objekt a jméno se mu doplní jedním dotazem
  // před odpovědí — objekt je tentýž, takže se doplní i v už sestavených
  // sekcích. Dřív se načítal celý podnik a taková jména chyběla po přepisu.
  const chybi = new Map<number, { id: number; name: string; avatar: string | null }[]>();
  const person = (pid: any) => {
    const n = Number(pid);
    if (!Number.isFinite(n) || n <= 0) return null;
    const p = people.get(n);
    if (p) return p;
    const zastupce = { id: n, name: '—', avatar: null as string | null };
    chybi.set(n, [...(chybi.get(n) ?? []), zastupce]);
    return zastupce;
  };
  const doplnJmena = async () => {
    if (!chybi.size) return;
    try {
      for (const p of await sql`SELECT id, name, avatar FROM users WHERE id = ANY(${[...chybi.keys()]})` as any[]) {
        for (const z of chybi.get(Number(p.id)) ?? []) { z.name = p.name; z.avatar = p.avatar ?? null; }
        people.set(Number(p.id), { id: Number(p.id), name: p.name, avatar: p.avatar ?? null });
      }
    } catch { /* nepodstatné */ }
  };

  const crew = (Array.isArray(c.shift_employees) ? c.shift_employees : [])
    .map((x: any) => person(x)).filter(Boolean);
  if (!crew.some((p: any) => p?.id === c.created_by)) {
    const a = person(c.created_by);
    if (a) crew.unshift(a);
  }

  // Uzávěrky kolegů, které tahle pokrývá (stub řádky s covered_by).
  let covered: any[] = [];
  try {
    covered = (await sql`
      SELECT cc.id, cc.created_by, cc.self_payout, us.name AS author_name, us.avatar AS author_avatar
      FROM cash_closings cc LEFT JOIN users us ON us.id = cc.created_by
      WHERE cc.covered_by = ${id}` as any[]).map(r => ({
        id: r.id, employeeId: r.created_by, name: r.author_name, avatar: r.author_avatar,
        selfPayout: Number(r.self_payout) || 0,
      }));
  } catch { /* sloupec ještě není */ }

  const planned: any[] = plannedRows.map(s => ({
    employee: person(s.employee_id), startTime: s.start_time, endTime: s.end_time,
    type: s.type, autoCreated: !!s.auto_created,
  }));

  const attendance: any[] = attendanceRows.map(t => ({
    id: t.id, employee: person(t.employee_id),
    clockIn: t.clock_in, clockOut: t.clock_out, source: t.source, note: t.note,
    minutes: t.clock_out
      ? Math.max(0, Math.round((new Date(t.clock_out).getTime() - new Date(t.clock_in).getTime()) / 60000))
      : null,
  }));

  // --- postupy dokončené ten den ---
  let procedures: any[] = [];
  if (full) try {
    procedures = (await sql`
      SELECT pr.id, pr.user_id, pr.status, pr.completed_at, pr.duration_seconds,
             pr.total_items, pr.checked_items, p.name, p.require_before_closing
      FROM procedure_runs pr JOIN procedures p ON p.id = pr.procedure_id
      WHERE pr.team_id = ${teamId}
        AND to_char((COALESCE(pr.completed_at, pr.started_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') = ${day}
      ORDER BY pr.completed_at NULLS LAST` as any[]).map(p => ({
        id: p.id, name: p.name, employee: person(p.user_id), status: p.status,
        completedAt: p.completed_at, durationSeconds: p.duration_seconds,
        done: Array.isArray(p.checked_items) ? p.checked_items.length : 0,
        total: Number(p.total_items) || 0,
        required: !!p.require_before_closing,
      }));
  } catch { /* nepodstatné */ }

  // Povinné věci, které ten den zůstaly nesplněné — stejná pravidla jako
  // brána uzávěrky (lib/povinnePredUzaverkouDb): obchodní den s nocí, jen
  // schválené postupy, běhy jen tohoto podniku, úkoly osádky té směny.
  // Návody ne: potvrzení čtení je osobní a dnešní stav by o starém dni lhal.
  // `missingProcedures` zůstává kvůli stávajícímu klientovi.
  let missingProcedures: string[] = [];
  let missingRequired: PovinnaPolozka[] = [];
  if (full) {
    const posadka = (Array.isArray(c.shift_employees) ? c.shift_employees : [])
      .map((x: any) => Number(x)).filter((n: number) => Number.isFinite(n) && n > 0);
    if (!posadka.includes(Number(c.created_by))) posadka.push(Number(c.created_by));
    const stav = await chybejiciPredUzaverkou({ teamId, den: day, actorId: null, posadka, typy: ['postup', 'ukol'] });
    missingRequired = stav.polozky;
    missingProcedures = stav.polozky.filter(x => x.typ === 'postup').map(x => x.nazev);
  }

  // --- úkoly odškrtnuté ten den ---
  let tasks: any[] = [];
  if (full) try {
    tasks = (await sql`
      SELECT t.id, t.title, t.completed_by, t.completed_at, t.priority
      FROM tasks t
      WHERE t.completed_at IS NOT NULL
        AND to_char((t.completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') = ${day}
        AND t.team_id = ${teamId}
      ORDER BY t.completed_at` as any[]).map(t => ({
        id: t.id, title: t.title, employee: person(t.completed_by),
        completedAt: t.completed_at, priority: t.priority,
      }));
  } catch { /* nepodstatné */ }

  // --- účtenky vyfocené ten den ---
  let receipts: any[] = [];
  if (full) try {
    receipts = (await sql`
      SELECT r.id, r.user_id, r.photo_url, r.supplier, r.amount, r.note, r.created_at
      FROM receipts r
      WHERE r.team_id = ${teamId}
        AND to_char((r.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') = ${day}
      ORDER BY r.created_at` as any[]).map(r => ({
        id: r.id, employee: person(r.user_id), photoUrl: r.photo_url,
        supplier: r.supplier, amount: Number(r.amount) || 0, note: r.note, createdAt: r.created_at,
      }));
  } catch { /* nepodstatné */ }

  // --- pokladna: co říká Storyous o tomtéž dni ---
  // Tohle je ta nejdůležitější kontrola, takže se nesmí tvářit, že sedí, když
  // nesedí. Buď přijdou čísla, nebo důvod, proč nejsou.
  // Zdroj tržeb: u Terminálu je nehotová tržba QR Platba (ne karta) a porovnává se s QR z pos_bills.
  const zdroj = await zdrojTrzeb(teamId);
  let pos: any = null;
  if (sTrzbou) try {
    const { ma } = await pripojeniTrzeb(teamId);
    if (!ma) {
      notes.push('Pokladna není připojená, takže není s čím tržbu porovnat.');
    } else {
      const sPokladna = await daySummaryFor(teamId, day);
      const s = zdroj === 'terminal' ? naQrPorovnani(sPokladna) : sPokladna;
      // Ostatní uzávěrky téhož dne — porovnávat jednu směnu proti celodenní
      // tržbě by hlásilo rozdíl, který si aplikace vyrobila sama.
      // Uzávěrky akcí (event_id) se do denního součtu nepočítají — stejně jako v
      // /api/pos/daily, widgetu Kasa a přehledu organizace. Jinak by detail říkal
      // „sedí" a widget ten samý den hlásil rozdíl ve výši tržby akce.
      const jeAkce = c.event_id != null;
      let dayCash = jeAkce ? 0 : Number(c.cash_revenue) || 0;
      let dayCard = jeAkce ? 0 : Number(c.card_revenue) || 0;
      let siblings = 0;
      try {
        const rows = await sql`
          SELECT cash_revenue, card_revenue FROM cash_closings
          WHERE team_id = ${teamId} AND COALESCE(shift_date, date) = ${day}
            AND id <> ${id} AND covered_by IS NULL AND event_id IS NULL`;
        for (const r of rows as any[]) {
          siblings++;
          dayCash += Number(r.cash_revenue) || 0;
          dayCard += Number(r.card_revenue) || 0;
        }
      } catch { /* nepodstatné */ }
      pos = {
        bills: s.bills, total: s.total, cash: s.cash, card: s.card, other: s.other,
        tips: s.tips, tipsCash: s.tipsCash, tipsCard: s.tipsCard, tipsOther: s.tipsOther,
        siblingClosings: siblings,
        dayCash, dayCard,
        diffCash: Math.round(dayCash - s.cash),
        diffCard: Math.round(dayCard - s.card),
      };
      if (s.bills === 0) {
        notes.push('Pokladna za tenhle den nevrátila ani jednu účtenku — buď se ten den neprodávalo přes kasu, nebo je jinde nastavená provozovna.');
      }
      if (siblings > 0) {
        notes.push(`K tomuhle dni je uzávěrek ${siblings + 1}, takže se pokladna porovnává proti jejich součtu, ne proti téhle jedné.`);
      }
      if (s.other > 0) {
        notes.push(`${(await menaPodniku(teamId)).money(Math.round(s.other))} z pokladny má jiný způsob platby než hotovost nebo kartu — v uzávěrce pro to není kolonka, takže se to v rozdílu projeví.`);
      }
      if (s.tipsOther > 0) {
        notes.push('U části spropitného se nedá vyčíst, jestli přišlo hotově nebo kartou — počítá se zvlášť, ne odhadem do jedné strany.');
      }
    }
  } catch {
    notes.push('Data z pokladny se teď nepodařilo načíst. Čísla z uzávěrky jsou platná, jen chybí kontrola proti kase.');
  }

  // --- prodané produkty toho dne (z naší tabulky, bez volání kasy) ---
  let products: any[] = [];
  if (sTrzbou) try {
    products = (await sql`
      SELECT product_name AS name, qty::float AS qty FROM pos_sales
      WHERE team_id = ${teamId} AND date = ${day}
      ORDER BY qty DESC LIMIT 40` as any[]).map(p => ({ name: p.name, qty: p.qty }));
  } catch { /* nepodstatné */ }

  await doplnJmena();
  return NextResponse.json({
    closing: {
      ...c,
      shiftEmployees: crew,
      handover: normalizeHandover(c.handover),
      movements: normalizeMovements(c.movements),
      approvedByName: c.approved_by ? (person(c.approved_by)?.name ?? null) : null,
      ...(trzbaSkryta ? { trzbaSkryta: true } : {}),
    },
    crew, covered, planned, attendance, procedures, missingProcedures, missingRequired,
    tasks, receipts, pos, products, notes, day, zdroj,
  });
}

// PATCH — schválení čekající uzávěrky (uzaverky.schvalovat).
export async function PATCH(_req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await pozaduj('uzaverky.schvalovat');
  if (jeOdpoved(ctx)) return ctx;
  const meId = ctx.meId;
  const id = parseInt(params.id);
  if (!Number.isFinite(id)) return NextResponse.json({ error: 'Neplatné ID' }, { status: 400 });

  const u = { team_id: ctx.teamId };
  const [row] = await sql`SELECT created_by, team_id, date FROM cash_closings WHERE id = ${id}`;
  if (!row || Number(row.team_id) !== u.team_id) return NextResponse.json({ error: 'Uzávěrka nenalezena' }, { status: 404 });

  try {
    await sql`UPDATE cash_closings SET approved = TRUE, approved_by = ${meId} WHERE id = ${id}`;
  } catch {
    return NextResponse.json({ error: 'Schválení není dostupné (chybí migrace).' }, { status: 400 });
  }
  try {
    await notifyUser(row.created_by, { title: 'Uzávěrka schválena ✓', body: 'Vedení schválilo tvou uzávěrku.', type: 'info', category: 'closing', link: '/employee/shifts?view=closing' });
  } catch { /* best-effort */ }
  return NextResponse.json({ ok: true });
}

// DELETE — smazat uzávěrku: jakoukoli v podniku s uzaverky.mazat, vlastní
// s uzaverky.mazat_vlastni. Tablet vlastní (tj. jím založené) uzávěrky už
// mazat nesmí — záměrná změna z oponentury (b6), UI mu mazání nenabízí.
export async function DELETE(_req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ctx = await pozaduj(['uzaverky.mazat', 'uzaverky.mazat_vlastni']);
  if (jeOdpoved(ctx)) return ctx;
  const meId = ctx.meId;
  const id = parseInt(params.id);
  if (!Number.isFinite(id)) return NextResponse.json({ error: 'Neplatné ID' }, { status: 400 });

  const teamId = ctx.teamId;
  const [row] = await sql`SELECT created_by, team_id, date FROM cash_closings WHERE id = ${id}`;
  if (!row) return NextResponse.json({ error: 'Uzávěrka nenalezena' }, { status: 404 });

  const isOwnerOfTeam = ctx.role.opravneni.has('uzaverky.mazat') && Number(row.team_id) === teamId;
  // I autor musí být ve stejném týmu jako řádek — jinak by po přesunu uživatele
  // mezi týmy zůstala cesta smazat cizí uzávěrku podle created_by.
  const isAuthor = ctx.role.opravneni.has('uzaverky.mazat_vlastni') && Number(row.created_by) === meId && Number(row.team_id) === teamId;
  if (!isOwnerOfTeam && !isAuthor) return NextResponse.json({ error: 'Nedostatečná oprávnění' }, { status: 403 });

  await sql`DELETE FROM cash_closings WHERE id = ${id}`;
  audit(row.team_id, meId, 'closing.delete', 'closing', id, `uzávěrka ${row?.date ?? ''}`);
  return NextResponse.json({ ok: true });
}

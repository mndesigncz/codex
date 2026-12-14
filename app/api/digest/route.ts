// Evening digest: one message per recipient (notifikace.denni_souhrn) per day — revenue, drawer, who
// worked, procedures, and what's running low. All of it already lives in the
// app; this just serves it without being asked.
// Protected like the other crons: Vercel sends Authorization: Bearer $CRON_SECRET.

import { NextResponse } from 'next/server';
import { checkCron } from '@/lib/cronAuth';
import { neon } from '@neondatabase/serverless';
import { notifyUser, notifyUsers } from '@/lib/push';
import { sendDigestEmail } from '@/lib/email';
import { cashDifference } from '@/lib/closing';
import { menaPodniku } from '@/lib/menaPodniku';
import { pragueToday } from '@/lib/pragueTime';
import { escHtml } from '@/lib/email';
import { tymyCiselnikuHromadne } from '@/lib/tenant';
import { clenoveSOpravnenim, maOpravneni } from '@/lib/opravneniDb';
import { chybejiciPredUzaverkou } from '@/lib/povinnePredUzaverkouDb';
import { poDavkach, type VysledekDavek } from '@/lib/cronDavky';
import { zapisBehCronu } from '@/lib/cronSouhrn';

export const dynamic = 'force-dynamic';
// Digest iteruje přes všechny týmy a u každého sahá na pokladnu — default 10 s
// by nestačilo a souhrn by nedošel nikomu za prvním týmem.
export const maxDuration = 60;

const sql = neon(process.env.DATABASE_URL!);

export async function GET(request: Request) {
  const gate = checkCron(request);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const today = pragueToday();
  const dateLabel = new Date(today + 'T00:00:00').toLocaleDateString('cs-CZ', { weekday: 'long', day: 'numeric', month: 'long' });
  let sent = 0;
  let davky: VysledekDavek | null = null;

  // Záchranná síť pro naplánované zprávy členům: co nestihl provoz, pošle cron.
  try { const { dispatchDueBroadcasts } = await import('@/lib/broadcasts'); await dispatchDueBroadcasts(); } catch { /* nesmí shodit digest */ }
  try { const { obnovVsechnyDynamickeSkupiny } = await import('@/lib/clenoveDb'); await obnovVsechnyDynamickeSkupiny(); } catch { /* nesmí shodit digest */ }

  try {
    const teams = await sql`SELECT id, name FROM teams ORDER BY id`;
    // Které kategorie skladu podnik čte (kolo 60) — pro všechny podniky
    // najednou, ne dotaz na organizaci uvnitř smyčky za každý podnik.
    const tymyKategorii = await tymyCiselnikuHromadne((teams as any[]).map(t => Number(t.id)), 'kategorieSkladu');
    // Podniky po dávkách (lib/cronDavky): čtyři souběžně a s hlídáním času,
    // ať podniky na konci seznamu nepřijdou o souhrn kvůli limitu funkce.
    const zpracujPodnik = async (team: any): Promise<void> => {
      // Příjemci podle oprávnění z členství (kolo 67), ne podle typu účtu —
      // souhrn si podnik může dát i provoznímu. Členství místo zrcadla
      // (kolo 62) platí dál: kdo je přepnutý jinam, souhrn dostane.
      const ids = await clenoveSOpravnenim(Number(team.id), 'notifikace.denni_souhrn');
      if (!ids.length) return;
      // Kdo si denní souhrn osobně vypnul (Nastavení → Notifikace, notif_prefs.digest = false), ho nedostane.
      // Před migrací sloupce notif_prefs dostanou souhrn všichni jako dřív.
      let employers: any[];
      try {
        employers = await sql`SELECT id, email FROM users WHERE id = ANY(${ids}::int[]) AND COALESCE(notif_prefs->>'digest', '') <> 'false'` as any[];
      } catch {
        employers = await sql`SELECT id, email FROM users WHERE id = ANY(${ids}::int[])` as any[];
      }
      if (!employers.length) return;
      // Částky v souhrnu jsou v měně podniku (eurová kavárna nečte koruny).
      const czk = (await menaPodniku(Number(team.id))).money;

      // --- closings today ---
      let closings: any[] = [];
      try {
        // Uzávěrka se váže na obchodní den směny, ne na datum, kdy se vyplnila.
        closings = await sql`
          SELECT * FROM cash_closings
          WHERE team_id = ${team.id} AND COALESCE(shift_date, date) = ${today}`;
      } catch { /* ignore */ }
      // Coworker "stub" rows (covered_by set) carry only a payout — counting
      // them would add a phantom surplus the size of every covered payout.
      const real = closings.filter(c => c.covered_by == null);
      const revenue = real.reduce((s, c) => s + (Number(c.cash_revenue) || 0) + (Number(c.card_revenue) || 0), 0);
      const diff = real.reduce((s, c) => s + cashDifference(c as any), 0);

      // --- who worked (completed entries today) ---
      let worked: { name: string; hours: number }[] = [];
      try {
        const rows = await sql`
          SELECT u.name, SUM(EXTRACT(EPOCH FROM (te.clock_out - te.clock_in))) AS secs
          FROM time_entries te JOIN users u ON u.id = te.employee_id
          WHERE te.team_id = ${team.id} AND te.clock_out IS NOT NULL
            AND to_char((te.clock_in AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Prague', 'YYYY-MM-DD') = ${today}
          GROUP BY u.name ORDER BY u.name`;
        worked = (rows as any[]).map(r => ({ name: r.name, hours: Math.round((Number(r.secs) || 0) / 360) / 10 }));
      } catch { /* ignore */ }

      // Kdo je v půl dvanácté večer pořád píchnutý. Souhrn chodí uprostřed
      // provozu, takže „odpracováno" ještě není konečné číslo — kdyby tu tihle
      // lidé chyběli, vypadalo by to, že se ten večer nepracovalo.
      let stillOn: string[] = [];
      try {
        const rows = await sql`
          SELECT u.name FROM time_entries te JOIN users u ON u.id = te.employee_id
          WHERE te.team_id = ${team.id} AND te.clock_out IS NULL
            AND te.clock_in > NOW() - INTERVAL '20 hours'
          ORDER BY u.name`;
        stillOn = (rows as any[]).map(r => String(r.name));
      } catch { /* ignore */ }

      // --- povinné před uzávěrkou (postupy a úkoly) ---
      // Stejná pravidla jako brána uzávěrky; úkoly bez filtru osádky, protože
      // souhrn je za celý podnik. Návody ne — čtení je osobní, ne denní.
      let procsMissing: string[] = [];
      let ukolyMissing: string[] = [];
      {
        const stav = await chybejiciPredUzaverkou({ teamId: Number(team.id), den: today, actorId: null, posadka: null, typy: ['postup', 'ukol'] });
        procsMissing = stav.polozky.filter(x => x.typ === 'postup').map(x => x.nazev);
        ukolyMissing = stav.polozky.filter(x => x.typ === 'ukol').map(x => x.nazev);
      }

      // Write off today's sales first, so the low-stock count below is honest.
      // Bez force: pokud /api/pos/cron synchronizoval nedávno (5min throttle),
      // digest jen čte zrcadlo a nevynucuje drahý plný re-sync na každý tým —
      // to jinak přetáhne časový limit funkce už u prvního týmu.
      try {
        const { runFullSync } = await import('@/lib/posMirror');
        await runFullSync(Number(team.id), null, { force: false });
      } catch { /* sync is best-effort */ }

      // --- stock running low: same effective measure the stock screens use,
      // so open packages and content-unit thresholds don't fake alarms ---
      let lowCount = 0;
      let makeCount = 0;
      try {
        const { ensureProductionTasks } = await import('@/lib/production');
        makeCount = (await ensureProductionTasks(Number(team.id), null)).open;
      } catch { /* před migrací */ }
      try {
        const items = await sql`
          SELECT id, name, category, category_id, quantity, min_quantity, critical_quantity,
                 package_size, open_amount
          FROM inventory_items
          WHERE team_id = ${team.id} AND archived IS NOT TRUE AND (approved IS DISTINCT FROM FALSE)`;
        let cats: any[] = [];
        try {
          // I kategorie zdrojového podniku organizace (kolo 60) — položka
          // na ně smí ukazovat a balení se dědí z nich.
          const tymy = tymyKategorii.get(Number(team.id)) ?? [Number(team.id)];
          cats = await sql`
            SELECT id, team_id, name, parent_id, tracks_open, content_unit, default_package_size, threshold_unit, scale
            FROM inventory_categories WHERE team_id = ANY(${tymy})`;
        } catch { /* pre-migration */ }
        const { stockStatus, normalizeCategoryPackaging } = await import('@/lib/packaging');
        const { packagingSourceOf } = await import('@/lib/categoryTree');
        const nodes = cats.map((c: any) => ({
          id: Number(c.id), name: String(c.name), position: 0,
          parentId: c.parent_id != null ? Number(c.parent_id) : null,
          tracksOpen: c.tracks_open === true,
          vlastni: Number(c.team_id) === Number(team.id),
        }));
        for (const i of items as any[]) {
          // Podle jména jen z vlastních řádků, ať se položka bez id nechytne
          // na cizí stejnojmennou kategorii.
          const own = i.category_id != null
            ? nodes.find(n => n.id === Number(i.category_id))
            : nodes.find(n => n.vlastni && n.name === i.category);
          const src = own ? packagingSourceOf(nodes, own) : null;
          const packaging = src
            ? normalizeCategoryPackaging(cats.find((c: any) => Number(c.id) === src.id))
            : null;
          const size = i.package_size != null ? Number(i.package_size) : packaging?.defaultPackageSize ?? null;
          const st = stockStatus({
            quantity: Number(i.quantity) || 0,
            packageSize: size,
            openAmount: i.open_amount != null ? Number(i.open_amount) : null,
            minQuantity: Number(i.min_quantity) || 0,
            criticalQuantity: Number(i.critical_quantity) || 0,
          } as any, packaging);
          if (st !== 'ok') lowCount++;
        }
      } catch { /* ignore */ }

      // --- POS (Storyous) real revenue, when connected ---
      let posLine: string | null = null;
      try {
        const { pripojeniTrzeb } = await import('@/lib/zdrojTrzeb');
        const { daySummaryFor } = await import('@/lib/posMirror');
        const { conn, ma } = await pripojeniTrzeb(Number(team.id));
        if (ma) {
          const ps = await daySummaryFor(Number(team.id), today);
          if (ps.bills > 0) posLine = `Pokladna: ${czk(ps.total)} (${ps.bills} účtenek, hotově ${czk(ps.cash)} / ${conn ? 'kartou' : 'QR'} ${czk(ps.card + ps.other)})`;
          // Refunds deserve an eye the same evening, not at the month's end.
          if (conn) try {
            const { listRefunds } = await import('@/lib/storyous');
            const rf = await listRefunds(conn, today);
            if (rf.count > 0) posLine = `${posLine ? posLine + ' · ' : ''}⚠️ ${rf.count}× refundace (${czk(rf.total)})`;
          } catch { /* optional */ }
        }
      } catch { /* POS down — digest still goes out */ }

      // --- tomorrow's events ---
      let tomorrowEvents: any[] = [];
      try {
        const t = new Date(today + 'T12:00:00'); t.setDate(t.getDate() + 1);
        const tomorrow = t.toISOString().slice(0, 10);
        tomorrowEvents = await sql`
          SELECT id, title, start_time, location, public FROM events
          WHERE team_id = ${team.id} AND date = ${tomorrow} AND status <> 'cancelled'`;
        // Hosté, kteří si veřejnou zítřejší akci hlídají, dostanou připomínku
        // — večerní digest je jediný denní budík, žádný nový cron netřeba.
        const pubIds = (tomorrowEvents as any[]).filter(e => e.public === true).map(e => Number(e.id));
        if (pubIds.length) {
          const [prof] = await sql`SELECT slug FROM client_profiles WHERE team_id = ${team.id} AND enabled = TRUE`;
          for (const ev of (tomorrowEvents as any[]).filter(e => e.public === true)) {
            const rows = await sql`SELECT customer_id FROM client_event_follows WHERE event_id = ${ev.id}`;
            const ids = (rows as any[]).map(r => Number(r.customer_id));
            if (!ids.length) continue;
            await notifyUsers(ids, {
              title: `🔔 Zítra: ${ev.title}`,
              body: `${ev.start_time ? `Od ${ev.start_time}` : 'Zítra'}${ev.location ? ` · ${ev.location}` : ''}. Těšíme se na tebe!`,
              type: 'info', category: 'general',
              link: prof?.slug ? `/client/${prof.slug}` : '/client',
              tag: `event-remind-${ev.id}`,
            }).catch(() => {});
          }
        }
      } catch { /* ignore */ }

      // ---- hostovská strana: co dnes udělali hosté ----
      // Objednávky od stolu, hodnocení a noví členové končily dosud jen
      // v Managero client. Vedení je má vidět ve stejném souhrnu jako kasu.
      let guestLine: string | null = null;
      let guestLineBez: string | null = null;
      let reviewLine: string | null = null;
      let offPos = 0;
      try {
        const [go] = await sql`
          SELECT COUNT(*)::int AS n, COALESCE(SUM(total), 0)::int AS total,
                 COUNT(*) FILTER (WHERE storyous_order_id IS NULL)::int AS off_pos
          FROM client_orders WHERE team_id = ${team.id} AND status = 'done' AND created_at::date = ${today}::date` as any[];
        const [gm] = await sql`SELECT COUNT(*)::int AS n FROM client_memberships WHERE team_id = ${team.id} AND joined_at::date = ${today}::date` as any[];
        // Dvě verze: částka objednávek je tržba, takže bez finance.trzby jde
        // jen počet.
        const parts: string[] = [];
        const partsBez: string[] = [];
        if (Number(go?.n) > 0) { parts.push(`${go.n}× objednávka od stolu (${czk(Number(go.total))})`); partsBez.push(`${go.n}× objednávka od stolu`); }
        if (Number(gm?.n) > 0) { parts.push(`${gm.n} nových členů`); partsBez.push(`${gm.n} nových členů`); }
        offPos = Number(go?.off_pos) || 0;
        if (offPos > 0) { parts.push(`⚠️ ${offPos} objednávek nedoteklo do pokladny`); partsBez.push(`⚠️ ${offPos} objednávek nedoteklo do pokladny`); }
        if (parts.length) { guestLine = parts.join(', '); guestLineBez = partsBez.join(', '); }
      } catch { /* hostovská část nemusí být zapnutá */ }
      try {
        const [rv] = await sql`
          SELECT COUNT(*)::int AS n, ROUND(AVG(rating)::numeric, 1)::float AS avg, COUNT(*) FILTER (WHERE rating <= 2)::int AS low
          FROM client_reviews WHERE team_id = ${team.id} AND created_at::date = ${today}::date` as any[];
        if (Number(rv?.n) > 0) reviewLine = `${rv.n}× hodnocení, průměr ${rv.avg}${Number(rv.low) > 0 ? ` ⚠️ ${rv.low} slabé` : ''}`;
      } catch { /* hodnocení nemusí existovat */ }

      // Nothing at all happened and nothing needs eyes — stay silent.
      if (closings.length === 0 && worked.length === 0 && stillOn.length === 0 && procsMissing.length === 0 && ukolyMissing.length === 0 && lowCount === 0 && tomorrowEvents.length === 0 && !guestLine && !reviewLine) return;

      // Tržby a rozdíl v kase jen pro příjemce s finance.trzby (kolo 67):
      // souhrn může dostávat i role, která peníze vidět nemá. Vedení má obojí,
      // takže jeho souhrn je stejný jako dřív.
      const souhrn = (trzby: boolean) => {
        const verdict = real.length === 0
          ? 'uzávěrka chybí'
          : !trzby ? 'uzávěrka hotová ✓'
          : diff === 0 ? 'kasa sedí ✓' : diff > 0 ? `přebytek +${czk(diff)}` : `manko ${czk(diff)}`;
        const guest = trzby ? guestLine : guestLineBez;
        const pushBody = [
          real.length ? (trzby ? `Tržba ${czk(revenue)} · ${verdict}` : verdict) : 'Bez uzávěrky',
          worked.length ? `${worked.length} lidí odpracovalo ${worked.reduce((s, w) => s + w.hours, 0).toFixed(1)} h` + (stillOn.length ? `, ${stillOn.length} ještě na směně` : '') : stillOn.length ? `${stillOn.length} ještě na směně` : null,
          procsMissing.length ? `⚠️ nedokončené postupy: ${procsMissing.join(', ')}` : null,
          ukolyMissing.length ? `⚠️ nesplněné povinné úkoly: ${ukolyMissing.join(', ')}` : null,
          lowCount ? `${lowCount} položek dochází${makeCount ? ` (${makeCount} k výrobě)` : ''}` : null,
          tomorrowEvents.length ? `Zítra: ${tomorrowEvents.map((e: any) => `${e.title}${e.start_time ? ` od ${String(e.start_time).slice(0, 5)}` : ''}`).join(', ')}` : null,
          trzby ? posLine : null,
          guest,
          reviewLine,
        ].filter(Boolean).join(' · ');

        // Jména, postupy a akce píše tým sám; do HTML e-mailu šly bez escapování,
        // takže jméno `<a href=…>` se vedoucímu vykreslilo jako odkaz. Všechny
        // ostatní šablony v lib/email.ts escapují — tahle byla vynechaná.
        const emailHtml = `
          <table style="width:100%; border-collapse: collapse; font-size: 15px;">
            ${trzby ? `<tr><td style="padding:8px 0; color:#666;">Tržba</td><td style="text-align:right; font-weight:700;">${czk(revenue)}</td></tr>` : ''}
            <tr><td style="padding:8px 0; color:#666;">Kasa</td><td style="text-align:right; font-weight:700;">${escHtml(verdict)}</td></tr>
            <tr><td style="padding:8px 0; color:#666;">Na směně</td><td style="text-align:right;">${escHtml([...worked.map(w => `${w.name} (${w.hours} h)`), ...stillOn.map(n => `${n} (ještě pracuje)`)].join(', ') || '—')}</td></tr>
            <tr><td style="padding:8px 0; color:#666;">Povinné postupy</td><td style="text-align:right;">${procsMissing.length ? '⚠️ chybí: ' + escHtml(procsMissing.join(', ')) : 'hotové ✓'}</td></tr>
            ${ukolyMissing.length ? `<tr><td style="padding:8px 0; color:#666;">Povinné úkoly</td><td style="text-align:right;">⚠️ chybí: ${escHtml(ukolyMissing.join(', '))}</td></tr>` : ''}
            <tr><td style="padding:8px 0; color:#666;">Docházející zásoby</td><td style="text-align:right;">${lowCount ? lowCount + ' položek' + (makeCount ? ` (${makeCount} k výrobě)` : '') : 'nic ✓'}</td></tr>
            ${trzby && posLine ? `<tr><td style="padding:8px 0; color:#666;">Pokladna</td><td style="text-align:right;">${escHtml(posLine.replace('Pokladna: ', ''))}</td></tr>` : ''}
            ${guest ? `<tr><td style="padding:8px 0; color:#666;">Hosté</td><td style="text-align:right;">${escHtml(guest)}</td></tr>` : ''}
            ${reviewLine ? `<tr><td style="padding:8px 0; color:#666;">Hodnocení</td><td style="text-align:right;">${escHtml(reviewLine)}</td></tr>` : ''}
            ${tomorrowEvents.length ? `<tr><td style="padding:8px 0; color:#666;">Zítra akce</td><td style="text-align:right;">${escHtml(tomorrowEvents.map((e: any) => `${e.title}${e.start_time ? ' od ' + String(e.start_time).slice(0, 5) : ''}`).join(', '))}</td></tr>` : ''}
          </table>`;
        return { verdict, pushBody, emailHtml, warning: (trzby && diff < 0) || procsMissing.length > 0 || ukolyMissing.length > 0 };
      };
      const sTrzbami = souhrn(true);
      const bezTrzeb = souhrn(false);

      for (const e of employers as any[]) {
        try {
          const { verdict, pushBody, emailHtml, warning } = (await maOpravneni(Number(e.id), Number(team.id), 'finance.trzby')) ? sTrzbami : bezTrzeb;
          await notifyUser(Number(e.id), {
            title: `🌙 Souhrn dne — ${verdict}`,
            body: pushBody,
            type: warning ? 'warning' : 'info',
            link: '/employer/overview?view=reports',
          });
          // Souhrn je „nice to have", ale i tak se nepočítá mezi odeslané,
          // když ho odesílací služba odmítla.
          if (e.email) {
            const mail = await sendDigestEmail(e.email, team.name ?? 'Podnik', dateLabel, emailHtml);
            if (mail.sent) sent++;
          } else sent++;
        } catch { /* best-effort per employer */ }
      }
    };
    davky = await poDavkach(teams as any[], zpracujPodnik, { soubezne: 4, rozpocetMs: 50_000 });
  } catch (err) {
    // Dřív bez záznamu v logu (selhaný souhrn nebyl vidět nikde) a s hláškou
    // Postgresu v odpovědi. Podrobnost patří do logu, ven jen fakt.
    console.error('digest failed', err);
    return NextResponse.json({ ok: false, error: 'Souhrn dne se nepodařilo rozeslat.' }, { status: 500 });
  }
  zapisBehCronu('digest', { ok: true, sent, ...(davky ? { podniku: davky.hotovo, chyby: davky.chyby, nestihnuto: davky.nestihnuto } : {}) });
  return NextResponse.json({ ok: true, sent, date: today, ...(davky ? { podniku: davky.hotovo, chyby: davky.chyby, nestihnuto: davky.nestihnuto } : {}) });
}

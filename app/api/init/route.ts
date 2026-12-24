import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { awardBirthdays } from '@/lib/client';
import { propadniBody } from '@/lib/propadaniBoduDb';
import { pripisAutomatickeBody } from '@/lib/automatickeBodyDb';
import { propadniKredit, oznamPoklesyUrovni } from '@/lib/bodyPravidlaDb';
import { odesliChybisNam } from '@/lib/reaktivace';
import { spustAutomatizaceCron } from '@/lib/automatizaceDb';
import { pripomenPoukazy } from '@/lib/poukazyPrehledDb';
import { checkCron } from '@/lib/cronAuth';
import { hit } from '@/lib/rateLimit';
import { zapisBehCronu } from '@/lib/cronSouhrn';
import { zDashboardConfig } from '@/lib/widgety/migrace';
import bcryptPin from 'bcryptjs';

/**
 * Jednorázový převod dashboard_config → rozlozeni_stranek. Zapnutý ve stejném
 * nasazení, které přepnulo Přehled vedení a Domů zaměstnance na plochu
 * widgetů (kolo 68, krok C): starý editor už neexistuje, takže config se
 * od téhle chvíle nemění a převod nemůže zahodit pozdější úpravy.
 */
const PREVEST_DASHBOARD_CONFIG = true;
import { normalizujRozlozeni } from '@/lib/widgety/rozlozeni';
import { stranka as strankaRozlozeni } from '@/lib/widgety/stranky';
// Spuštění (balík G): převod globálního souhlasu s novinkami na souhlasy po podnicích.
import { prevodSouhlasu } from '@/lib/consentsDb';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  // Endpoint spouští dvě stě příkazů DDL. Volat ho smí migrace při nasazení
  // (hlavičkou s CRON_SECRET), přihlášené vedení, nebo kdokoli — ale pak jen
  // pro zjištění, která verze běží, bez sahání na databázi. Bez toho stačilo
  // pouštět ho ve smyčce a účtovat majiteli výpočetní čas Neonu.
  //
  // Cron běží jednou denně (víc Hobby plán Vercelu nedovolí), takže se po
  // nasazení nečeká na něj: první otevření aplikace vedením migrace provede.
  const version = {
    commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
    deployment: process.env.VERCEL_DEPLOYMENT_ID ?? null,
  };
  // Tajemství se porovnává v konstantním čase (checkCron), ne `===`.
  const zCronu = checkCron(request).ok;
  let allowed = zCronu;
  if (!allowed) {
    try {
      const session = await getServerSession(authOptions);
      allowed = (session?.user as any)?.role === 'employer';
    } catch { /* bez session zůstává zakázáno */ }
    // Vedení migraci spouští po nasazení (MigrationOnLoad), ale je to migrace
    // CELÉ platformy — přes všechny podniky. Vedení se dá registrovat samo,
    // takže bez limitu šla spouštět dokola jako zátěž. Šest spuštění za deset
    // minut po nasazení stačí; cron limit nemá.
    if (allowed) {
      const gate = await hit('init:vedeni', 6, 10 * 60);
      if (!gate.ok) return NextResponse.json({ ok: false, migrated: false, throttled: true, ...version });
    }
  }
  if (!allowed) {
    // Verze ano — ta se dá vyčíst i z hlaviček Vercelu a hodí se pro kontrolu
    // po nasazení. Migrace ne.
    return NextResponse.json({ ok: false, migrated: false, ...version });
  }

  try {
    const sql = neon(process.env.DATABASE_URL!);
    // Každý samostatný krok migrace v vlastním chytu: jeden neúspěch (třeba
    // transientní chyba Neonu) dřív přeskočil celý zbytek schématu. Takhle
    // ostatní kroky doběhnou a co selhalo, je v logu. Přiřazené dotazy (čtení)
    // tímhle neprocházejí — ty se řeší vlastními try tam, kde jsou.
    const migFails: string[] = [];
    const ddl = async (q: Promise<any>) => {
      try { await q; } catch (e) { migFails.push(String((e as any)?.message ?? e).slice(0, 120)); }
    };
    let closingIndex = 'not reached';
    let closingIndexes: string[] = [];
    let closingConstraints: string[] = [];

    // ---- Teams ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS teams (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id INTEGER,
        join_code TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Users ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'employee',
        avatar TEXT DEFAULT '👤',
        phone TEXT,
        job_title TEXT DEFAULT 'Barista',
        shift_preference TEXT DEFAULT 'flexible',
        employer_id INTEGER,
        team_id INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT DEFAULT 'light'`);
    // E-mail účtu se ukládá oříznutý a malými písmeny (lib/emailAdresa.ts).
    // Existující účty se převedou, ale JEN ty, které nemají dvojníka lišícího
    // se velikostí písmen — dva skutečné účty („Jan@x" a „jan@x") se tiše
    // nesloučí ani nepřejmenují, přihlášení si s nimi poradí samo (zkusí oba
    // podle hesla). Krok je idempotentní.
    await ddl(sql`
      UPDATE users u SET email = lower(btrim(u.email))
      WHERE u.email <> lower(btrim(u.email))
        AND NOT EXISTS (
          SELECT 1 FROM users o WHERE o.id <> u.id AND lower(btrim(o.email)) = lower(btrim(u.email))
        )`);
    // Jeden e-mail, dvě strany (lib/dveStrany.ts): tatáž adresa smí mít jeden
    // účet v provozu (podnik, zaměstnanec, kiosk) a jeden hostovský. Unikát
    // proto platí bez ohledu na velikost písmen, ale zvlášť pro každou stranu.
    // Původní celotabulkové pojistky (sloupcový UNIQUE pod jménem z CREATE TABLE
    // i z drizzle-kit, a users_email_lower) se ruší, jinak by druhý řádek nešel
    // založit. Nový index vzniká první; padne jen při dvojnících na téže straně
    // (fail-open jako dřív, hlásí migFailDetail) a pak starý index zůstane stát.
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS users_email_strana ON users (lower(email), (role = 'customer'))`);
    await ddl(sql`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'users_email_strana') THEN
          ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;
          ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_unique;
          DROP INDEX IF EXISTS users_email_lower;
        END IF;
      END $$`);
    // Heslo, které zaměstnanci zadal vedoucí (/api/users), zná i on: takový účet
    // se s hostovskou stranou nepáruje, dokud si heslo neobnoví přes e-mail
    // (lib/dveStrany, lzeParovat). Stávající zaměstnanci i vedení (role
    // employer) se označí všichni kromě majitelů podniků — u nich už nejde
    // poznat, kdo heslo zadal.
    await ddl(sql`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'heslo_od_spravce') THEN
          ALTER TABLE users ADD COLUMN heslo_od_spravce BOOLEAN NOT NULL DEFAULT false;
          UPDATE users SET heslo_od_spravce = true WHERE role NOT IN ('customer', 'kiosk') AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.owner_id = users.id);
        END IF;
      END $$`);
    // Totéž jako prostý ALTER (po bloku výš vždy no-op): check-sql čte schéma z DDL a do bloku DO nevidí.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS heslo_od_spravce BOOLEAN NOT NULL DEFAULT false`);

    // ---- Invitations ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS invitations (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        email TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        job_title TEXT DEFAULT 'Barista',
        invited_by INTEGER NOT NULL,
        status TEXT DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Shifts ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS shifts (
        id SERIAL PRIMARY KEY,
        team_id INTEGER,
        employee_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        type TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE shifts ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    // shift created automatically from a clock-in / added via a closing (not planned)
    await ddl(sql`ALTER TABLE shifts ADD COLUMN IF NOT EXISTS auto_created BOOLEAN DEFAULT FALSE`);
    // Instrukce ke směně od vedení (kolo 7): „Otevíráš sám, klíče u Petry" — vidí ji přiřazený a plánovač.
    await ddl(sql`ALTER TABLE shifts ADD COLUMN IF NOT EXISTS note TEXT`);

    await ddl(sql`
      CREATE TABLE IF NOT EXISTS shift_requests (
        id SERIAL PRIMARY KEY,
        employee_id INTEGER NOT NULL,
        request_type TEXT NOT NULL,
        date TEXT NOT NULL,
        note TEXT,
        status TEXT DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Monthly availability ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS availability_requests (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        month TEXT NOT NULL,
        unavailable_dates JSONB DEFAULT '[]',
        preferred_shift TEXT DEFAULT 'flexible',
        max_shifts INTEGER,
        note TEXT,
        status TEXT DEFAULT 'submitted',
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Inventory ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS inventory_items (
        id SERIAL PRIMARY KEY,
        team_id INTEGER,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 0,
        min_quantity INTEGER NOT NULL DEFAULT 5,
        critical_quantity INTEGER NOT NULL DEFAULT 2,
        max_quantity INTEGER NOT NULL DEFAULT 100,
        unit TEXT NOT NULL DEFAULT 'ks',
        supplier TEXT,
        created_by INTEGER,
        updated_by INTEGER,
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS critical_quantity INTEGER NOT NULL DEFAULT 2`);
    // unit cost → stock valuation (quantity × unit_cost)
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS unit_cost INTEGER`);

    // ---- Shift swap marketplace ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS shift_offers (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        shift_id INTEGER NOT NULL,
        offered_by INTEGER NOT NULL,
        claimed_by INTEGER,
        status TEXT DEFAULT 'open',   -- open | claimed | approved | cancelled
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS created_by INTEGER`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS updated_by INTEGER`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()`);

    await ddl(sql`
      CREATE TABLE IF NOT EXISTS inventory_log (
        id SERIAL PRIMARY KEY,
        item_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        old_quantity INTEGER NOT NULL,
        new_quantity INTEGER NOT NULL,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    await ddl(sql`
      CREATE TABLE IF NOT EXISTS inventory_reports (
        id SERIAL PRIMARY KEY,
        reported_by INTEGER NOT NULL,
        items TEXT NOT NULL,
        note TEXT,
        status TEXT DEFAULT 'new',
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Chat ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS conversations (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        type TEXT NOT NULL DEFAULT 'direct',
        name TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS conversation_members (
        id SERIAL PRIMARY KEY,
        conversation_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        last_read_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id SERIAL PRIMARY KEY,
        conversation_id INTEGER NOT NULL,
        sender_id INTEGER NOT NULL,
        content TEXT,
        attachment_url TEXT,
        attachment_type TEXT,
        attachment_name TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        sender_id INTEGER NOT NULL,
        channel TEXT NOT NULL DEFAULT 'general',
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Guides ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS guide_categories (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        icon TEXT DEFAULT 'book',
        position INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS guides (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        category_id INTEGER,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        checklist JSONB DEFAULT '[]',
        created_by INTEGER NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS checklist JSONB DEFAULT '[]'`);

    // ---- Procedures / checklists ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS procedures (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        icon TEXT DEFAULT 'check',
        color TEXT DEFAULT 'lime',
        items JSONB DEFAULT '[]',
        created_by INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS procedure_runs (
        id SERIAL PRIMARY KEY,
        procedure_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        checked_items JSONB DEFAULT '[]',
        total_items INTEGER DEFAULT 0,
        status TEXT DEFAULT 'running',
        started_at TIMESTAMP DEFAULT NOW(),
        completed_at TIMESTAMP,
        duration_seconds INTEGER
      )`);

    // ---- Inventory categories ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS inventory_categories (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        position INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Tasks / planning / reports / recipes ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS tasks (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT,
        assigned_to INTEGER NOT NULL,
        created_by INTEGER NOT NULL,
        priority TEXT NOT NULL DEFAULT 'medium',
        status TEXT DEFAULT 'pending',
        due_date TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS planning_cards (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT,
        "column" TEXT NOT NULL DEFAULT 'ideas',
        position INTEGER DEFAULT 0,
        created_by INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS daily_reports (
        id SERIAL PRIMARY KEY,
        date TEXT NOT NULL,
        revenue INTEGER NOT NULL DEFAULT 0,
        customers INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_by INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS recipes (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        ingredients TEXT NOT NULL,
        instructions TEXT NOT NULL,
        prep_time INTEGER DEFAULT 5,
        created_by INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Notifications & push ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        body TEXT,
        type TEXT DEFAULT 'info',
        link TEXT,
        is_read BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- v2: shift types, opening hours, scheduling prefs, supplier links, procedure reminders ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS shift_types (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        color TEXT DEFAULT 'lime',
        position INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS fixed_assignments (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        weekday INTEGER NOT NULL,
        shift_type_id INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS opening_hours JSONB DEFAULT '{}'`);
    // shift types can follow opening hours: start at open / end at close (per day)
    await ddl(sql`ALTER TABLE shift_types ADD COLUMN IF NOT EXISTS starts_at_open BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE shift_types ADD COLUMN IF NOT EXISTS ends_at_close BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE procedures ADD COLUMN IF NOT EXISTS remind_at TEXT`);
    await ddl(sql`ALTER TABLE procedures ADD COLUMN IF NOT EXISTS remind_days JSONB DEFAULT '[]'`);
    // reminder can be anchored to opening / closing time instead of a fixed time
    await ddl(sql`ALTER TABLE procedures ADD COLUMN IF NOT EXISTS remind_anchor TEXT DEFAULT 'time'`); // 'time' | 'open' | 'close'
    await ddl(sql`ALTER TABLE availability_requests ADD COLUMN IF NOT EXISTS day_preferences JSONB DEFAULT '{}'`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS supplier_url TEXT`);

    // ---- Cash closings (uzávěrky) ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS cash_closings (
        id SERIAL PRIMARY KEY,
        team_id INTEGER,
        created_by INTEGER NOT NULL,
        date TEXT NOT NULL,
        shift_label TEXT,
        opening_cash INTEGER NOT NULL DEFAULT 0,
        cash_revenue INTEGER NOT NULL DEFAULT 0,
        card_revenue INTEGER NOT NULL DEFAULT 0,
        tips INTEGER NOT NULL DEFAULT 0,
        expenses INTEGER NOT NULL DEFAULT 0,
        cash_removed INTEGER NOT NULL DEFAULT 0,
        self_payout INTEGER NOT NULL DEFAULT 0,
        closing_cash INTEGER NOT NULL DEFAULT 0,
        customers INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        shift_id INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // team payout mode: whether staff are paid daily in cash (enables self_payout field)
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS pay_daily_cash BOOLEAN DEFAULT FALSE`);
    // link a closing to the shift it belongs to
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS shift_id INTEGER`);
    // approval flow for closings submitted by someone who wasn't on shift
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS approved BOOLEAN DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS approved_by INTEGER`);
    // a closing filled by one colleague on behalf of another points to the main one
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS covered_by INTEGER`);

    // ---- Attendance / time tracking (kiosk / tablet) ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS time_entries (
        id SERIAL PRIMARY KEY,
        team_id INTEGER,
        employee_id INTEGER NOT NULL,
        clock_in TIMESTAMP NOT NULL DEFAULT NOW(),
        clock_out TIMESTAMP,
        source TEXT DEFAULT 'kiosk',
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // wages: hourly rate per member (Kc/h)
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS hourly_rate INTEGER DEFAULT 0`);
    // Prémie a srážky k mzdě (kolo 5 UX): + prémie / − srážka v měně podniku, ke dni; `source` 'manual' (vedení)
    // nebo 'reward' (schválená odměna z katalogu s částkou v Kč, source_ref = id žádosti).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS wage_adjustments (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        day TEXT NOT NULL,
        amount INTEGER NOT NULL,
        note TEXT,
        source TEXT DEFAULT 'manual',
        source_ref INTEGER,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS wage_adjustments_team_day ON wage_adjustments (team_id, day)`);
    // Odměna z katalogu může nést i částku k výplatě (bonus v Kč) — schválení ji zapíše jako prémii.
    await ddl(sql`ALTER TABLE rewards_catalog ADD COLUMN IF NOT EXISTS bonus_amount INTEGER`);
    // Pochvaly s body (kolo 5, „lepší odměny"): vedení dá body kdykoli, s důvodem —
    // mimo hodnocení směny (to je jedno na den a nese hvězdy). Počítají se do bodů.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS point_awards (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        points INTEGER NOT NULL,
        reason TEXT,
        given_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS point_awards_team_user ON point_awards (team_id, user_id)`);
    // Scheduling rule: how many days in a row a person may be rostered.
    // Team-wide default on teams, optional per-person override on users;
    // NULL on both means no limit.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS max_consecutive_days INTEGER`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS max_consecutive_days INTEGER`);
    // Fair rotation (NULL = on) + monthly hour caps (team default, per-person override).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS balance_shifts BOOLEAN`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS max_month_hours INTEGER`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS max_month_hours INTEGER`);
    // Uploaded files stored in Postgres when Vercel Blob is unavailable —
    // photos must never silently stop working because a token expired.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS uploads (
        id SERIAL PRIMARY KEY,
        team_id INTEGER,
        user_id INTEGER,
        name TEXT,
        mime TEXT,
        data TEXT,
        blob_path TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE uploads ADD COLUMN IF NOT EXISTS blob_path TEXT`);
    await ddl(sql`ALTER TABLE uploads ALTER COLUMN data DROP NOT NULL`);
    // Desired drawer float: the closing computes the end-of-shift removal so
    // exactly this amount stays for the next shift.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS drawer_float INTEGER`);
    // A closing can belong to an off-site event (venkovní akce) — it lives
    // beside the shop's own closing for that day, never instead of it.
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS event_id INTEGER`);
    // Tips split by how they were paid. Only the cash half ever reaches the
    // drawer; counting card tips towards the expected cash invented a manko.
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS tips_card INTEGER DEFAULT 0`);
    // Receipts snapped on the go (TO GO mode) — photo + amounts, optionally
    // pushed into the stock later.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS receipts (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        user_id INTEGER,
        photo_url TEXT,
        supplier TEXT,
        amount INTEGER,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // Scheduling: may the generator split one shift between two people?
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS allow_split_shifts BOOLEAN`);
    // Per-person opt-out from split shifts (NULL = allowed when the team allows).
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS split_shifts_ok BOOLEAN`);
    // Nastavení generování jako JSON — dnes počet lidí podle tržeb
    // ({ podleTrzeb, prah }), výchozí vypnuto. JSON, ať každé další volitelné
    // pravidlo generátoru nepotřebuje vlastní sloupec (lib/rozvrhGenerator.ts).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS staffing_rules JSONB`);
    // Připomenutí dostupnosti (kolo 7): kdy a na jaký měsíc vedení naposledy připomnělo — jednou za 20 h.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS availability_reminded_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS availability_reminded_month TEXT`);
    // watchdog for forgotten clock-outs: when the person was already reminded
    await ddl(sql`ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS nudged_at TIMESTAMP`);
    // Kolo 7: kdo záznam ručně upravil nebo přidal a kdy (důvod je v note) — hodiny jsou mzda.
    await ddl(sql`ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS updated_by INTEGER`);
    await ddl(sql`ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP`);

    // ---- Announcements (pinned team board) ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS announcements (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        author_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        pinned BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Time off (vacation / sick day) requests ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS time_off_requests (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        from_date TEXT NOT NULL,
        to_date TEXT NOT NULL,
        type TEXT DEFAULT 'vacation',
        note TEXT,
        status TEXT DEFAULT 'pending',
        decided_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // Důvod rozhodnutí pro žadatele (kolo 7): „Málo lidí, zkus jiný týden" — vidí ho u žádosti i v oznámení.
    await ddl(sql`ALTER TABLE time_off_requests ADD COLUMN IF NOT EXISTS decision_note TEXT`);

    // ---- Supplier orders (from the shopping list) ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        created_by INTEGER NOT NULL,
        supplier TEXT,
        items JSONB DEFAULT '[]',
        total_cost INTEGER,
        status TEXT DEFAULT 'ordered',
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        received_at TIMESTAMP
      )`);

    // ---- Improvement suggestions (team idea board) ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS suggestions (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        author_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        content TEXT,
        status TEXT DEFAULT 'new',
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS suggestion_votes (
        suggestion_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        PRIMARY KEY (suggestion_id, user_id)
      )`);

    // invited members may come in with an elevated role
    await ddl(sql`ALTER TABLE invitations ADD COLUMN IF NOT EXISTS role TEXT DEFAULT 'employee'`);
    // Pozvánka s rolí (kolo 6, B3): vlastní role podle id (přednastavená dál jako klíč v role)
    // a čas posledního odeslání — „Poslat znovu" nejvýš jednou za 10 minut.
    await ddl(sql`ALTER TABLE invitations ADD COLUMN IF NOT EXISTS role_id INTEGER`);
    await ddl(sql`ALTER TABLE invitations ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`);
    // optional per-employee PIN for the shared kiosk device
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS pin TEXT`);
    // per-user notification category preferences (server-side, synced across devices)
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS notif_prefs JSONB DEFAULT '{}'`);
    // recurring tasks + per-task checklists
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS recurrence TEXT`);          // null | 'daily' | 'weekdays' | 'weekly'
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS checklist JSONB DEFAULT '[]'`);
    // day-bound tasks (assigned_to NULL = anyone on the team can do it), team
    // scoping, recurring-series grouping, and who actually completed it.
    await ddl(sql`ALTER TABLE tasks ALTER COLUMN assigned_to DROP NOT NULL`);
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS series_id TEXT`);
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_by INTEGER`);
    // whether closings are locked to shifts (default on)
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS closing_requires_shift BOOLEAN DEFAULT TRUE`);
    // whether the daily cash payout is taken FROM the register (true) or from
    // money set aside (false). Drives whether the expected-cash math deducts it.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS payout_from_register BOOLEAN DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS payout_from_register BOOLEAN`);

    // ---- Business/localization settings (make the app fit ANY team) ----
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'CZK'`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS locale TEXT DEFAULT 'cs-CZ'`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS week_start INTEGER DEFAULT 1`); // 1 = Monday, 0 = Sunday
    // ---- Vícejazyčnost a lokalizace podniku (kolo 76) ----
    // Všechno idempotentní a čtené defenzivně: před touhle migrací se aplikace
    // chová jako dřív (čeština, Praha, 24 h). `country` jen předvyplňuje návrhy,
    // nic nezamyká. `vat_rates` a `labor_rules` zatím nic nečte (jen číselníky do
    // budoucna); `nav_config` řídí přizpůsobení navigace (lib/navigace.ts).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS country TEXT`);                      // ISO 3166-1 alfa-2: CZ, SK, DE, AT, PL
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS default_lang TEXT DEFAULT 'cs'`);    // cs|en|de|sk|pl
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT 'Europe/Prague'`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS time_format TEXT DEFAULT '24'`);     // '24' | '12'
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS vat_rates JSONB`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS labor_rules JSONB`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS nav_config JSONB`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS lang TEXT`);                          // null = podle podniku
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS labor_target_pct INTEGER`);      // target labor cost as % of revenue
    // Cílová marže na položku menu v % (kolo 7, Receptury a rady o marži); NULL = výchozí 65 %.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS margin_target_pct INTEGER`);
    // Pevné náklady podniku (kolo 81, Finance): [{ name, amount }], částky za měsíc v celých
    // jednotkách měny. Výsledek měsíce je tržby − nákupy − mzdy − tyhle řádky.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS fixed_costs JSONB`);
    // Účtenka má datum nákupu (RRRR-MM-DD; NULL = den nafocení) a kategorii
    // ('suroviny' | 'napoje' | 'provoz' | 'vybaveni' | 'jine'; NULL = starší účtenka).
    await ddl(sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS purchase_date TEXT`);
    await ddl(sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS category TEXT`);
    // Položky účtenky (nepovinné). client_key = klíč z prohlížeče: opakované odeslání nezaloží
    // druhou účtenku ani druhý řádek. stocked_qty + stocked_item_id = co se z řádku OPRAVDU
    // naskladnilo a kam; úprava a smazání účtenky srovnávají sklad jen o rozdíl proti nim
    // (lib/uctenkyPolozkyDb), takže se nic nepřičte dvakrát. price je cena za celý řádek.
    await ddl(sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS client_key TEXT`);
    await ddl(sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS to_stock BOOLEAN DEFAULT FALSE`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS receipt_items (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        receipt_id INTEGER NOT NULL,
        client_key TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        name TEXT NOT NULL,
        qty NUMERIC(12,3) NOT NULL DEFAULT 1,
        unit TEXT NOT NULL DEFAULT 'ks',
        price NUMERIC(12,2),
        item_id INTEGER,
        stocked_qty NUMERIC(12,3),
        stocked_item_id INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // Stejné příkazy jsou v lib/uctenkySchema.ts (zajistiUctenky) — účtenky s položkami fungují i před spuštěním /api/init.
    // Zámek účtenky (úprava a smazání téže účtenky jdou po sobě) a nákupní cena, kterou řádek zapsal do skladu
    // (cost_set), komu (cost_item_id) a jaká tam byla před ním (cost_prev): smazaná účtenka cenu vrací.
    await ddl(sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS lock_token TEXT`);
    await ddl(sql`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS lock_until TIMESTAMPTZ`);
    await ddl(sql`ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS cost_set NUMERIC(12,2)`);
    await ddl(sql`ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS cost_prev NUMERIC(12,2)`);
    await ddl(sql`ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS cost_item_id INTEGER`);
    // Kolik obsahu (ks, ml) bylo v jedné jednotce řádku v den nákupu: Zdražilo pak nepřepočítává historii dnešním balením.
    await ddl(sql`ALTER TABLE receipt_items ADD COLUMN IF NOT EXISTS content_per_unit NUMERIC(14,6)`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS receipts_client_key ON receipts (team_id, client_key) WHERE client_key IS NOT NULL`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS receipt_items_key ON receipt_items (receipt_id, client_key)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS receipt_items_team ON receipt_items (team_id, receipt_id)`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS low_stock_default INTEGER DEFAULT 5`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS critical_stock_default INTEGER DEFAULT 2`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS business_type TEXT`);
    // Průvodce prvotním nastavením (lib/pruvodce): stav a odpovědi v jednom JSONB,
    // plus adresa a země podniku. NULL = podnik z doby před průvodcem, ten ho neuvidí.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS onboarding JSONB`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS address TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS country TEXT`);
    // per-team dashboard customization: { employer: {widgetId:false}, employee: {...} }
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS dashboard_config JSONB DEFAULT '{}'`);

    // ---- Noisium integration (per-team) ----
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS noisium_token TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS noisium_project_id TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS noisium_base_url TEXT`);
    await ddl(sql`ALTER TABLE planning_cards ADD COLUMN IF NOT EXISTS noisium_task_id TEXT`);

    // ---- Procedure runs: allow skipping steps ----
    await ddl(sql`ALTER TABLE procedure_runs ADD COLUMN IF NOT EXISTS skipped_items JSONB DEFAULT '[]'`);

    // ---- Employee rewards / leveling ----
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS levels_config JSONB DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS points_config JSONB DEFAULT '{}'`);
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS shift_reviews (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        work_date TEXT NOT NULL,
        rating INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        points INTEGER NOT NULL DEFAULT 0,
        reviewed_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (employee_id, work_date)
      )`);
    // Employer review notes attached directly to individual items.
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS review_note TEXT`);
    await ddl(sql`ALTER TABLE procedure_runs ADD COLUMN IF NOT EXISTS review_note TEXT`);
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS review_note TEXT`);

    // ---- Cash tips: do they physically stay in the drawer? ----
    // Team default + per-closing override (mirrors payout_from_register).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS tips_in_drawer BOOLEAN DEFAULT FALSE`);
    // Vidí zaměstnanci rozvrh celého týmu, nebo jen svoje směny? Většina
    // podniků chce první — kdo ví, s kým bude ve službě, se domluví sám.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS show_team_schedule BOOLEAN DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS tips_in_drawer BOOLEAN`);
    // Itemised cash movements behind the aggregate columns, plus why the drawer
    // didn't match when it didn't.
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS movements JSONB`);
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS diff_reason TEXT`);
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS diff_note TEXT`);
    // How the drawer was counted, by denomination — {"500": 3, "100": 7}.
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS denominations JSONB`);
    // Plans & billing prep: stored plan + trial end. Existing teams are
    // grandfathered to Pro (the UPDATE touches only NULL rows, so it's
    // idempotent and never downgrades anyone).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS plan TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMP`);
    // who clicked "Mám zájem o Pro" — demand signal until real billing exists
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS billing_interest (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`UPDATE teams SET plan = 'pro' WHERE plan IS NULL`);

    // ---- Stripe předplatné (lib/billing.ts) ----
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS subscription_status TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS subscription_interval TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS subscription_price TEXT`);      // lookup_key ceny
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS current_period_end TIMESTAMP`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS trial_end TIMESTAMP`);           // trial ve Stripe (s kartou)
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS had_subscription BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS max_offer_until TIMESTAMP`);    // Max −30 % po koupi Pro
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS billing_synced_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS referral_code TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS referred_by_team_id INTEGER`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS referral_rewarded BOOLEAN DEFAULT FALSE`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS teams_referral_code ON teams (referral_code) WHERE referral_code IS NOT NULL`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS teams_stripe_customer ON teams (stripe_customer_id)`);
    // Režim Stripe ('live' | 'test'), do kterého patří uložené stripe_customer_id
    // a stripe_subscription_id. Sandbox a živý účet mají oddělené zákazníky
    // i předplatná; bez značky by po přepnutí klíčů checkout padal na
    // „No such customer" (lib/billing.ts → ensureCustomer). NULL = záznam
    // z doby před značkou, ověří se jedním dotazem na Stripe.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS stripe_mode TEXT`);
    // Týmy z doby před platbami měly Pro se vším (client, pokladna, výroba) —
    // to je dnes Max. Bez předplatného ve Stripe zůstávají na Max napořád.
    await ddl(sql`UPDATE teams SET plan = 'max' WHERE plan = 'pro' AND stripe_subscription_id IS NULL AND had_subscription IS NOT TRUE`);
    // Zpracované události Stripe — webhook je idempotentní.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS billing_events (
        id TEXT PRIMARY KEY,
        type TEXT,
        team_id INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // Událost se nejdřív „zabere" (created_at), po zpracování se označí
    // (done_at). Zabraná a nedokončená událost (funkci mezitím zabil timeout)
    // se po pár minutách zpracuje znovu — bez toho by se navždy přeskočila.
    await ddl(sql`ALTER TABLE billing_events ADD COLUMN IF NOT EXISTS done_at TIMESTAMP`);
    // Události zpracované před zavedením done_at jsou hotové.
    await ddl(sql`UPDATE billing_events SET done_at = created_at WHERE done_at IS NULL AND created_at < NOW() - INTERVAL '1 day'`);
    // Měsíc zdarma za doporučený podnik, který poprvé zaplatil.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS referral_rewards (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        referred_team_id INTEGER NOT NULL,
        month TEXT NOT NULL,
        amount INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (referred_team_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS referral_rewards_team ON referral_rewards (team_id, month)`);
    // end-of-shift removal: cash carried out AFTER the drawer was counted
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS final_removal INTEGER NOT NULL DEFAULT 0`);

    // ---- Public share links (customer-facing menu) ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS share_links (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        token TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL DEFAULT 'inventory',
        category_id INTEGER,
        excluded JSONB DEFAULT '[]',
        title TEXT,
        note TEXT,
        enabled BOOLEAN DEFAULT TRUE,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // Colours and logo for every share page of the team.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS share_theme JSONB`);
    // ---- Správa platformy (superadmin) ----
    // Pozastavení podniku, ruční tarif a interní poznámka. Kdo smí, je
    // v prostředí (SUPERADMIN_USER_IDS), ne tady — viz docs/ADMIN.md.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS blocked_reason TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS plan_override TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS admin_note TEXT`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS admin_audit (
        id SERIAL PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        team_id INTEGER,
        detail TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS admin_audit_time ON admin_audit (created_at DESC)`);
    // Druhý faktor správy platformy (admin.managero.app, lib/spravaDb.ts): klíč TOTP
    // šifrovaně (lib/secretBox), potvrzení prvním kódem a krok posledního přijatého
    // kódu (zákaz opakování). Nouzový reset = smazat řádek (docs/SPUSTENI.md).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS admin_totp (
        user_id INTEGER PRIMARY KEY,
        secret_enc TEXT NOT NULL,
        confirmed_at TIMESTAMP,
        last_step BIGINT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);

    // ---- Zákaznické menu (iPad před podnikem + QR do mobilu hosta) ----
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS menu_boards (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        eyebrow TEXT,
        title TEXT,
        note TEXT,
        wifi_ssid TEXT,
        wifi_password TEXT,
        currency TEXT DEFAULT 'Kč',
        pin_hash TEXT,
        enabled BOOLEAN DEFAULT TRUE,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    // Slug je celá veřejná adresa menu (/api/menu/public/<slug>), takže musí
    // být jedinečný napříč všemi týmy — ne jen uvnitř jednoho. Kdyby si ho
    // dva podniky zabraly, veřejné čtení by nevědělo, čí menu vydat.
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS menu_boards_slug ON menu_boards (slug)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS menu_sections (
        id SERIAL PRIMARY KEY,
        board_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        column_no INTEGER DEFAULT 1,
        position INTEGER DEFAULT 0
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS menu_sections_board ON menu_sections (board_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS menu_items (
        id SERIAL PRIMARY KEY,
        section_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        price INTEGER NOT NULL DEFAULT 0,
        description TEXT,
        sold_out BOOLEAN DEFAULT FALSE,
        pos_product_id TEXT,
        position INTEGER DEFAULT 0
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS menu_items_section ON menu_items (section_id)`);
    // Vzhled menu (barvy, logo, písma, prvky na pozadí). Prázdné = vzhled
    // zapečený ve stránce, takže staré menu vypadá dál stejně.
    await ddl(sql`ALTER TABLE menu_boards ADD COLUMN IF NOT EXISTS theme JSONB`);
    // Jazyky lístku (kolo 76): `langs` = {"vychozi":"cs","nabizet":["cs","en"]},
    // `i18n` = {"en":{"title":…}} u desky, sekce i položky. Alergeny jsou kódy
    // 1–14 podle nařízení EU 1169/2011, `tags` jsou štítky jako 'vegan'.
    await ddl(sql`ALTER TABLE menu_boards ADD COLUMN IF NOT EXISTS langs JSONB`);
    await ddl(sql`ALTER TABLE menu_boards ADD COLUMN IF NOT EXISTS i18n JSONB`);
    await ddl(sql`ALTER TABLE menu_sections ADD COLUMN IF NOT EXISTS i18n JSONB`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS i18n JSONB`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS allergens SMALLINT[]`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS tags TEXT[]`);
    // A closing belongs to the whole shift, not just its author.
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS shift_employees JSONB DEFAULT '[]'`);
    // Business day the closing belongs to. A night shift ending at 02:00 files
    // its closing on the NEXT calendar date — shift_date keeps it attached to
    // the shift that earned it. Older rows simply mirror `date`.
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS shift_date TEXT`);
    try { await sql`UPDATE cash_closings SET shift_date = date WHERE shift_date IS NULL`; } catch { /* best-effort */ }
    // Dva sloupce, dvě pravdy. `date` byl den, kdy se formulář odeslal,
    // `shift_date` den směny — a půlka aplikace četla ten první (chybějící
    // uzávěrky, kalendář, připomínka, přehled vedení), půlka ten druhý
    // (finance, docházka, hodnocení). Sobotní směna zavřená po půlnoci pak
    // v přehledu ležela pod nedělí a sobota se hlásila jako nezavřená.
    // Od teď je `date` obchodní den a tady se to srovná i zpětně — jen tam,
    // kde server obchodní den skutečně spočítal (shift_date není NULL).
    try { await sql`UPDATE cash_closings SET date = shift_date WHERE shift_date IS NOT NULL AND shift_date <> date`; } catch { /* best-effort */ }
    // Snímek mzdy v okamžiku uzávěrky: odpracovaný čas, sazba a výsledek.
    // Sazba se ukládá schválně — kdyby se brala živě z users.hourly_rate,
    // pozdější změna hodinovky by přepsala historii.
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS worked_ms BIGINT`);
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS wage_rate INTEGER`);
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS wage_earned INTEGER`);

    // ---- Shift reviews: whole-shift scope, flags, per-item scoring ----
    await ddl(sql`ALTER TABLE shift_reviews ADD COLUMN IF NOT EXISTS scope TEXT DEFAULT 'individual'`);
    await ddl(sql`ALTER TABLE shift_reviews ADD COLUMN IF NOT EXISTS flagged BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE shift_reviews ADD COLUMN IF NOT EXISTS auto_points INTEGER DEFAULT 0`);
    await ddl(sql`ALTER TABLE shift_reviews ADD COLUMN IF NOT EXISTS seen_at TIMESTAMP`);
    // Points/notes/flags attached to one concrete item of a shift.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS shift_review_items (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        work_date TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref_id INTEGER NOT NULL,
        points INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        flagged BOOLEAN DEFAULT FALSE,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (employee_id, work_date, kind, ref_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS shift_review_items_lookup ON shift_review_items (team_id, employee_id, work_date)`);
    // per-step skip reasons on a run + which procedures are mandatory before the closing
    await ddl(sql`ALTER TABLE procedure_runs ADD COLUMN IF NOT EXISTS skip_reasons JSONB`);
    // Kolo 7: naměřené hodnoty kroků (teplota lednice…) — { index kroku: číslo }, vedle skip_reasons.
    await ddl(sql`ALTER TABLE procedure_runs ADD COLUMN IF NOT EXISTS values JSONB DEFAULT '{}'::jsonb`);
    await ddl(sql`ALTER TABLE procedures ADD COLUMN IF NOT EXISTS require_before_closing BOOLEAN DEFAULT FALSE`);
    // Povinné před uzávěrkou i u úkolů a návodů (kolo 70). Úkol zamyká jen
    // svým výskytem na den uzávěrky; částečný index drží dotaz brány malý,
    // protože povinných úkolů je proti všem úkolům podniku hrstka. Návod
    // zvlášť od require_read: povinné čtení jen připomíná, tohle zamyká.
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS require_before_closing BOOLEAN DEFAULT FALSE`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS tasks_povinne ON tasks (team_id, due_date) WHERE require_before_closing = TRUE`);
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS require_before_closing BOOLEAN DEFAULT FALSE`);
    // items/categories that only show inside their category, not on the "Vše" overview
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS hide_from_overview BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS hide_from_overview BOOLEAN DEFAULT FALSE`);
    // employee submissions await employer approval; NULL/TRUE = approved (legacy rows)
    await ddl(sql`ALTER TABLE procedures ADD COLUMN IF NOT EXISTS approved BOOLEAN DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE procedures ADD COLUMN IF NOT EXISTS submitted_by INTEGER`);
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS approved BOOLEAN DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS submitted_by INTEGER`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS approved BOOLEAN DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS submitted_by INTEGER`);
    // one share link can be pinned to every dashboard (including the kiosk)
    await ddl(sql`ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pinned BOOLEAN DEFAULT FALSE`);
    // customer-facing "novinka / tip" badge on share pages
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS highlight TEXT`);
    // structured shift handover, stored with the closing that ends the shift
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS handover JSONB`);
    // stocktakes: one row per counted inventory session
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS stocktakes (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        created_by INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        data JSONB NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT NOW(),
        completed_at TIMESTAMP
      )`);
    // suppliers as first-class entities; items/orders point at them
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS suppliers (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS supplier_id INTEGER`);
    await ddl(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS supplier_id INTEGER`);
    await ddl(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS email_sent_at TIMESTAMP`);
    // rewards catalog: what points can buy, and who asked for what
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS rewards_catalog (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        icon TEXT,
        cost INTEGER NOT NULL,
        active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS reward_redemptions (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        employee_id INTEGER NOT NULL,
        reward_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        cost INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        decided_at TIMESTAMP
      )`);
    // guides that every employee must read, with read receipts
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS require_read BOOLEAN DEFAULT FALSE`);
    // Návod patří k položce v kase: „takhle se dělá Blue Lagoon". Díky tomu
    // se z jeho kroků dá rovnou složit receptura a naopak z receptury odkázat
    // na postup.
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS product_id TEXT`);
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS product_name TEXT`);
    // Druhá vazba, opačným směrem: návod patří ke skladové položce, kterou si
    // vyrábíme sami. `product_id` říká „tohle se z toho prodává“, `item_id`
    // říká „takhle se to vyrábí“. Postup výroby se do téhle chvíle psal jako
    // holý text do `inventory_items.batch_steps` — bez kategorií, bez
    // schvalování, bez potvrzení o přečtení a neviditelný ze záložky Návody.
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS item_id INTEGER`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS guides_item_idx ON guides (item_id)`);
    // Návod k uzávěrce. Krok „Kontrola kasy“ je jediné místo v aplikaci,
    // kde vzniká manko — tedy nejdražší chyba, kterou obsluha udělá —
    // a odpověď na „co teď, když to nesedí“ ležela v Návodech, kam se
    // z rozdělané uzávěrky nikdo nešel dívat. Příznak je na návodu
    // stejně jako `require_read`, aby na to nemusela vzniknout další
    // obrazovka nastavení.
    await ddl(sql`ALTER TABLE guides ADD COLUMN IF NOT EXISTS for_closing BOOLEAN DEFAULT FALSE`);

    // ---- Organizace nad podniky ----
    // Majitel víc podniků. Do téhle chvíle měl účet právě jeden tým
    // (`users.team_id`) a e-mail byl globálně unikátní, takže druhý podnik
    // znamenal druhý účet. Příslušnost teď drží `team_members` — jeden člověk,
    // víc podniků, v každém vlastní role. `users.team_id` a `users.role`
    // ZŮSTÁVAJÍ jako zrcadlo aktivního členství: 96 míst v API si tým čte
    // odtud a přepisovat je najednou by bylo riskantnější než je nechat
    // a přepínat zrcadlo na serveru po ověření členství (lib/tenant.ts).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS organizations (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id INTEGER NOT NULL,
        settings JSONB DEFAULT '{}',
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS organization_id INTEGER`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS teams_organization ON teams (organization_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS team_members (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        role TEXT NOT NULL DEFAULT 'employee',
        job_title TEXT,
        hourly_rate INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (user_id, team_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS team_members_team ON team_members (team_id)`);
    // Role a oprávnění (kolo 67). Přednastavené role žijí v kódu
    // (lib/opravneniKatalog.ts); tady jsou jen VLASTNÍ role podniku.
    // Člen ukazuje buď na systémovou roli (role_klic), nebo na vlastní
    // (role_id); když nemá ani jedno, platí role odvozená z typu účtu
    // (employer → Vedení, employee → Barista, kiosk → Kiosk) — takže
    // existující podniky po nasazení fungují beze změny a bez přepisu dat.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS roles (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        nazev TEXT NOT NULL,
        popis TEXT,
        typ TEXT NOT NULL DEFAULT 'zamestnanec',
        opravneni JSONB NOT NULL DEFAULT '[]',
        zdroj TEXT,
        verze INTEGER NOT NULL DEFAULT 1,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS roles_team ON roles (team_id)`);
    await ddl(sql`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS role_id INTEGER`);
    await ddl(sql`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS role_klic TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS vychozi_role_id INTEGER`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS vychozi_role_klic TEXT`);
    // Úpravy PŘEDNASTAVENÝCH rolí podnikem (lib/roleUpravy.ts). Bez řádku
    // platí sada z kódu, takže podniky bez úprav se chovají jako dosud.
    // Klíčem je (podnik, klíč role) — jedna úprava na roli; „Obnovit
    // výchozí" řádek smaže. Vedení a Tablet se sem nezapisují a čtení je
    // ignoruje.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS role_upravy (
        team_id INTEGER NOT NULL,
        klic TEXT NOT NULL,
        opravneni JSONB NOT NULL DEFAULT '[]',
        nazev TEXT,
        popis TEXT,
        verze INTEGER NOT NULL DEFAULT 1,
        upraveno_at TIMESTAMP DEFAULT NOW(),
        upravil INTEGER,
        PRIMARY KEY (team_id, klic)
      )`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS active_team_id INTEGER`);
    // Zpětné naplnění: každý, kdo má tým, je jeho členem se svou dnešní rolí.
    // Idempotentní — ON CONFLICT nic nepřepíše, takže pozdější změna role
    // v členství přežije každý další běh initu.
    try {
      await sql`
        INSERT INTO team_members (user_id, team_id, role, job_title, hourly_rate)
        SELECT id, team_id, role, job_title, hourly_rate FROM users
        WHERE team_id IS NOT NULL AND role IN ('employer', 'employee')
        ON CONFLICT (user_id, team_id) DO NOTHING`;
      await sql`UPDATE users SET active_team_id = team_id WHERE active_team_id IS NULL AND team_id IS NOT NULL`;
    } catch { /* best-effort */ }

    // Řádek musí znát svůj podnik SÁM. Do téhle chvíle si ho několik tabulek
    // odvozovalo z `users.team_id` autora — což byla pravda, dokud měl člověk
    // jeden tým. Jakmile umí přepínat, jeho recepty, karty a směny by se
    // stěhovaly s ním do podniku, ve kterém zrovna stojí. Sloupec + jednorázové
    // naplnění z autora; dotazy se přepínají v tomtéž kole (lib/tenant.ts).
    await ddl(sql`ALTER TABLE planning_cards ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    await ddl(sql`ALTER TABLE recipes ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    await ddl(sql`ALTER TABLE shift_requests ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    await ddl(sql`ALTER TABLE inventory_reports ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    await ddl(sql`ALTER TABLE messages ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    await ddl(sql`ALTER TABLE daily_reports ADD COLUMN IF NOT EXISTS team_id INTEGER`);
    try {
      await sql`UPDATE planning_cards p SET team_id = u.team_id FROM users u WHERE p.team_id IS NULL AND u.id = p.created_by`;
      await sql`UPDATE recipes r SET team_id = u.team_id FROM users u WHERE r.team_id IS NULL AND u.id = r.created_by`;
      await sql`UPDATE shift_requests r SET team_id = u.team_id FROM users u WHERE r.team_id IS NULL AND u.id = r.employee_id`;
      await sql`UPDATE inventory_reports r SET team_id = u.team_id FROM users u WHERE r.team_id IS NULL AND u.id = r.reported_by`;
      await sql`UPDATE messages m SET team_id = u.team_id FROM users u WHERE m.team_id IS NULL AND u.id = m.sender_id`;
      await sql`UPDATE daily_reports d SET team_id = u.team_id FROM users u WHERE d.team_id IS NULL AND u.id = d.created_by`;
      // Směny a úkoly sloupec mají, ale starší řádky ho mají prázdný —
      // a dotazy to dosud kryly přes `OR u.team_id`. Ta záplata odchází.
      await sql`UPDATE shifts s SET team_id = u.team_id FROM users u WHERE s.team_id IS NULL AND u.id = s.employee_id`;
      await sql`UPDATE tasks t SET team_id = u.team_id FROM users u WHERE t.team_id IS NULL AND u.id = COALESCE(t.assigned_to, t.created_by)`;
    } catch { /* best-effort */ }
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS guide_reads (
        id SERIAL PRIMARY KEY,
        guide_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        read_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (guide_id, user_id)
      )`);
    // quick polls inside the team chat
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS polls (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        conversation_id INTEGER,
        question TEXT NOT NULL,
        options JSONB NOT NULL,
        created_by INTEGER NOT NULL,
        closed BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS poll_votes (
        id SERIAL PRIMARY KEY,
        poll_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        option_idx INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (poll_id, user_id)
      )`);
    // audit trail of the important writes, for the employer's eyes
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS audit_log (
        id SERIAL PRIMARY KEY,
        team_id INTEGER,
        user_id INTEGER,
        action TEXT NOT NULL,
        entity TEXT,
        entity_id INTEGER,
        detail TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS audit_log_team ON audit_log (team_id, created_at DESC)`);
    // events: concerts, lectures, offsite tea-house trips — with crew,
    // checklist, packing list and a simple money outcome
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS events (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        kind TEXT DEFAULT 'other',
        date TEXT NOT NULL,
        start_time TEXT,
        end_time TEXT,
        location TEXT,
        offsite BOOLEAN DEFAULT FALSE,
        status TEXT DEFAULT 'planned',
        public BOOLEAN DEFAULT FALSE,
        capacity INTEGER,
        checklist JSONB DEFAULT '[]',
        packing JSONB DEFAULT '[]',
        crew JSONB DEFAULT '[]',
        revenue INTEGER,
        costs INTEGER,
        notes TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS events_team_date ON events (team_id, date)`);
    // a shift can belong to an event (created from its crew assignment)
    await ddl(sql`ALTER TABLE shifts ADD COLUMN IF NOT EXISTS event_id INTEGER`);
    // event content for guests: photo gallery and the menu served there
    await ddl(sql`ALTER TABLE events ADD COLUMN IF NOT EXISTS photos JSONB DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE events ADD COLUMN IF NOT EXISTS menu JSONB DEFAULT '[]'`);
    // customers watching a public event: 🔔 follow (reminder push) and ✋ going
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_event_follows (
        event_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        going BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (event_id, customer_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_event_follows_customer ON client_event_follows (customer_id)`);
    // výjezd s vlastním Storyous terminálem: akce může číst jinou provozovnu
    await ddl(sql`ALTER TABLE events ADD COLUMN IF NOT EXISTS pos_place_id TEXT`);
    // denní uzávěrka umí rozepsat okna akcí toho dne (kolik z tržby byla akce)
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS event_breakdown JSONB`);
    // POS connection (Storyous): one per team, credentials live server-side only
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_connections (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL UNIQUE,
        provider TEXT NOT NULL DEFAULT 'storyous',
        client_id TEXT NOT NULL,
        client_secret TEXT NOT NULL,
        merchant_id TEXT NOT NULL,
        place_id TEXT NOT NULL,
        place_name TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMP`);
    // which POS product consumes which stock item (and how much per sale)
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_product_map (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT,
        item_id INTEGER NOT NULL,
        amount_per_sale NUMERIC NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, product_id)
      )`);
    // What sold, per day and product. Kept on our side so the monthly margin
    // analysis reads one table instead of re-downloading a month of bill items
    // from the POS (that would be a request per receipt).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_sales (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT,
        qty NUMERIC NOT NULL DEFAULT 0,
        UNIQUE (team_id, date, product_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS pos_sales_team_date ON pos_sales (team_id, date)`);

    // bills already deducted — a receipt must never be written off twice
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_processed_bills (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        bill_id TEXT NOT NULL,
        processed_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, bill_id)
      )`);
    // recipes: one POS product may consume SEVERAL stock items (wine + spice…)
    await ddl(sql`ALTER TABLE pos_product_map DROP CONSTRAINT IF EXISTS pos_product_map_team_id_product_id_key`);
    await ddl(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS pos_product_map_ingredient
      ON pos_product_map (team_id, product_id, item_id)`);
    // what sold recently without a recipe — the "map me" queue
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_unmapped (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT,
        sold_count NUMERIC NOT NULL DEFAULT 0,
        last_seen TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, product_id)
      )`);

    // ---- Zrcadlo pokladny: účtenky, položky a katalog u nás ----
    // Storyous se ptáme jen na změny (podle _lastModifiedAt); všechno čtení
    // jde z těchto tabulek. Viz lib/posMirror.ts.
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS bills_cursor TIMESTAMP`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS synced_from TEXT`);
    // Kam až má historie sahat. Bez toho by běh, který se do minuty nevejde,
    // nevěděl, kde příště navázat, a začínal by pořád od začátku.
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS backfill_until TEXT`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS sync_lock_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS last_error TEXT`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS last_error_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS menu_modified_at TEXT`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS menu_synced_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS webhook_secret TEXT`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS last_webhook_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS stock_id TEXT`);
    // Verze zrcadla: když se změní, jak se účtenky rozkládají (v2 = storno
    // se zápornou platbou se počítá do hotovosti/karty), stáhne se historie
    // znovu od původního začátku — kurzor pryč, synced_from zůstává.
    await ddl(sql`ALTER TABLE pos_connections ADD COLUMN IF NOT EXISTS mirror_version INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`UPDATE pos_connections SET bills_cursor = NULL, mirror_version = 2 WHERE mirror_version < 2`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_bills (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        bill_id TEXT NOT NULL,
        day TEXT NOT NULL,
        created_at TEXT,
        paid_at TEXT,
        modified_at TEXT,
        final_price NUMERIC NOT NULL DEFAULT 0,
        without_tax NUMERIC,
        tips NUMERIC NOT NULL DEFAULT 0,
        discount NUMERIC NOT NULL DEFAULT 0,
        rounding NUMERIC NOT NULL DEFAULT 0,
        currency TEXT,
        payment_method TEXT,
        cash NUMERIC NOT NULL DEFAULT 0,
        card NUMERIC NOT NULL DEFAULT 0,
        other NUMERIC NOT NULL DEFAULT 0,
        other_methods JSONB,
        refunded BOOLEAN NOT NULL DEFAULT FALSE,
        deleted BOOLEAN NOT NULL DEFAULT FALSE,
        refunded_bill_id TEXT,
        person_count INTEGER,
        desk_id TEXT,
        created_by_id TEXT,
        created_by_name TEXT,
        paid_by_id TEXT,
        paid_by_name TEXT,
        order_provider TEXT,
        tax_summaries JSONB,
        fiscalized BOOLEAN NOT NULL DEFAULT FALSE,
        items_synced BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, bill_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS pos_bills_team_day ON pos_bills (team_id, day)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS pos_bills_team_pending ON pos_bills (team_id, items_synced)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_bill_items (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        bill_id TEXT NOT NULL,
        product_id TEXT,
        name TEXT,
        amount NUMERIC NOT NULL DEFAULT 0,
        price NUMERIC,
        vat_rate NUMERIC,
        category_id TEXT,
        measure TEXT,
        discounts JSONB
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS pos_bill_items_team_bill ON pos_bill_items (team_id, bill_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS pos_bill_items_team_product ON pos_bill_items (team_id, product_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_products (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        product_id TEXT NOT NULL,
        name TEXT NOT NULL,
        category TEXT,
        price NUMERIC,
        vat_rate NUMERIC,
        measure TEXT,
        ean TEXT,
        image_url TEXT,
        show_in_pos BOOLEAN NOT NULL DEFAULT TRUE,
        price_variable BOOLEAN NOT NULL DEFAULT FALSE,
        type TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, product_id)
      )`);

    // ---- Terminál (vlastní pokladna Managera, docs/TERMINAL.md) ----
    // Zdroj tržeb je výlučný přepínač podniku: 'terminal' | 'partner' | 'none' | 'auto'
    // ('auto' = partner, když existuje pos_connections, jinak none).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS pos_mode TEXT NOT NULL DEFAULT 'auto'`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS pay_iban TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS pay_account_name TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS vat_payer BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS receipt_footer TEXT`);
    // Tisk účtenek a bonů (kolo štafety 3): šířka papíru ('80' | '58' | 'a5' | 'a4', NULL = 80 mm) a nabídka tisku bonu po odeslání.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS receipt_width TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS terminal_bon_print BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS eet_enabled BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS eet_provozovna TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS eet_pokladna TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS terminal_board_id INTEGER`);
    // zámek odpisu skladu u podniku bez pos_connections (Terminál)
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS terminal_sync_at TIMESTAMP`);
    // Okno, kdy tržby psal Terminál: od přepnutí na Terminál (terminal_from) do přepnutí pryč (terminal_to, NULL = dosud).
    // Účtenky pokladny partnera z téhle doby se do zrcadla nezapisují, ať se tržba po přepnutí tam a zpět nepočítá dvakrát.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS terminal_from TIMESTAMP`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS terminal_to TIMESTAMP`);
    // zaokrouhlování hotovosti na celé koruny (česká praxe); platí jen pro hotovost
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS cash_rounding TEXT NOT NULL DEFAULT 'nearest'`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS vat_rate NUMERIC(5,2)`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS on_terminal BOOLEAN NOT NULL DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS on_menu BOOLEAN NOT NULL DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS color TEXT`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS menu_item_variants (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        price NUMERIC(12,2) NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        pos_product_id TEXT
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS menu_item_variants_team ON menu_item_variants (team_id, item_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS menu_modifier_groups (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        board_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        min_sel INTEGER NOT NULL DEFAULT 0,
        max_sel INTEGER NOT NULL DEFAULT 1,
        position INTEGER NOT NULL DEFAULT 0,
        i18n JSONB
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS menu_modifier_groups_team ON menu_modifier_groups (team_id, board_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS menu_modifiers (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        group_id INTEGER NOT NULL REFERENCES menu_modifier_groups(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        price NUMERIC(12,2) NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS menu_modifiers_team ON menu_modifiers (team_id, group_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS menu_item_modifier_groups (
        team_id INTEGER NOT NULL,
        item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
        group_id INTEGER NOT NULL REFERENCES menu_modifier_groups(id) ON DELETE CASCADE,
        PRIMARY KEY (item_id, group_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS menu_item_modifier_groups_team ON menu_item_modifier_groups (team_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_bills (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        uid UUID NOT NULL,
        table_id INTEGER,
        name TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        opened_by INTEGER,
        opened_at TIMESTAMP NOT NULL DEFAULT NOW(),
        paid_at TIMESTAMP,
        paid_by INTEGER,
        number INTEGER,
        register TEXT,
        method TEXT,
        cash_amount NUMERIC(12,2),
        qr_amount NUMERIC(12,2),
        tendered NUMERIC(12,2),
        tip NUMERIC(12,2) NOT NULL DEFAULT 0,
        rounding NUMERIC(12,2) NOT NULL DEFAULT 0,
        discount_pct NUMERIC(5,2),
        discount_amount NUMERIC(12,2),
        total NUMERIC(12,2),
        customer_id INTEGER,
        receipt_token TEXT UNIQUE,
        note TEXT,
        split_from INTEGER,
        void_reason TEXT,
        eet_state TEXT,
        eet_payload JSONB,
        eet_code TEXT,
        eet_tries INTEGER NOT NULL DEFAULT 0,
        eet_at TIMESTAMP
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bills_team_status ON terminal_bills (team_id, status)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bills_team_table ON terminal_bills (team_id, table_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bills_team_paid ON terminal_bills (team_id, paid_at)`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS terminal_bills_number ON terminal_bills (team_id, register, number) WHERE number IS NOT NULL`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_bill_items (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        bill_id INTEGER NOT NULL,
        uid UUID NOT NULL,
        menu_item_id INTEGER,
        variant_id INTEGER,
        product_id TEXT,
        name TEXT NOT NULL,
        unit_price NUMERIC(12,2) NOT NULL DEFAULT 0,
        qty NUMERIC(10,3) NOT NULL DEFAULT 1,
        modifiers JSONB NOT NULL DEFAULT '[]',
        note TEXT,
        vat_rate NUMERIC(5,2),
        discount_pct NUMERIC(5,2),
        status TEXT NOT NULL DEFAULT 'active',
        void_reason TEXT,
        void_by INTEGER,
        void_at TIMESTAMP,
        added_by INTEGER,
        added_at TIMESTAMP NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMP,
        source TEXT NOT NULL DEFAULT 'terminal'
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bill_items_team_bill ON terminal_bill_items (team_id, bill_id)`);
    // uid je jedinečné PER PODNIK (ne globálně): cizí podnik si uid nemůže „zabrat" předem a ON CONFLICT (team_id, uid)
    // nikdy nezasáhne řádek jiného podniku. Staré globální UNIQUE se zahodí až po vzniku nových indexů.
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS terminal_bills_team_uid ON terminal_bills (team_id, uid)`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS terminal_bill_items_team_uid ON terminal_bill_items (team_id, uid)`);
    await ddl(sql`ALTER TABLE terminal_bills DROP CONSTRAINT IF EXISTS terminal_bills_uid_key`);
    await ddl(sql`ALTER TABLE terminal_bill_items DROP CONSTRAINT IF EXISTS terminal_bill_items_uid_key`);
    // Verze účtu: každá změna ji zvedne, platba ji hlídá (nezaplatí se jiná částka, než jakou obsluha viděla).
    await ddl(sql`ALTER TABLE terminal_bills ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0`);
    // Stav DPH platný v okamžiku zaplacení (účtenka se po přepnutí plátcovství nemění).
    await ddl(sql`ALTER TABLE terminal_bills ADD COLUMN IF NOT EXISTS vat_payer BOOLEAN`);
    // Záznam přesunů a rozdělení: opakování stejné operace (výpadek, dávka po timeoutu) se nezapíše podruhé.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_ops (
        team_id INTEGER NOT NULL,
        uid UUID NOT NULL,
        kind TEXT NOT NULL,
        token TEXT NOT NULL,
        from_bill_id INTEGER,
        to_bill_id INTEGER,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        PRIMARY KEY (team_id, uid)
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_counters (
        team_id INTEGER NOT NULL,
        register TEXT NOT NULL,
        last_number INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (team_id, register)
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_cash_moves (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        amount NUMERIC(12,2) NOT NULL,
        note TEXT,
        by_user INTEGER,
        at TIMESTAMP NOT NULL DEFAULT NOW(),
        closing_id INTEGER
      )`);
    await ddl(sql`ALTER TABLE terminal_cash_moves ADD COLUMN IF NOT EXISTS uid UUID`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS terminal_cash_moves_team_uid ON terminal_cash_moves (team_id, uid)`);
    await ddl(sql`DROP INDEX IF EXISTS terminal_cash_moves_uid`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_cash_moves_team_at ON terminal_cash_moves (team_id, at)`);
    // F4: stanice (bar, kuchyň), chody a bony. Stanice sekce menu: menu_sections.terminal_station_id (NULL = výchozí podle názvu sekce).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_stations (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        kind TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        active BOOLEAN NOT NULL DEFAULT TRUE
      )`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS terminal_stations_team_name ON terminal_stations (team_id, lower(name))`);
    await ddl(sql`ALTER TABLE menu_sections ADD COLUMN IF NOT EXISTS terminal_station_id INTEGER`);
    await ddl(sql`ALTER TABLE terminal_bill_items ADD COLUMN IF NOT EXISTS course TEXT`);
    // F5: místnosti a plán stolů (tvar stolu `terminal_form` = round|square|rect; `map_shape` zůstává pro veřejný půdorys).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_rooms (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        plan JSONB
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_rooms_team ON terminal_rooms (team_id, position)`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS room_id INTEGER`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS terminal_form TEXT`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS tile_order INTEGER`);
    // Účet na víc stolech (spojené stoly): hlavní stůl je `terminal_bills.table_id`, ostatní tady.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_bill_tables (
        team_id INTEGER NOT NULL,
        bill_id INTEGER NOT NULL,
        table_id INTEGER NOT NULL,
        PRIMARY KEY (bill_id, table_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bill_tables_team ON terminal_bill_tables (team_id, table_id)`);
    // F5: obsluha účtu (kdo stůl obsluhuje) a počet hostů.
    await ddl(sql`ALTER TABLE terminal_bills ADD COLUMN IF NOT EXISTS waiter_id INTEGER`);
    // Znovu otevřený účet: odkaz na původní zaplacený účet; z jednoho původního smí vzniknout nejvýš jedna kopie.
    await ddl(sql`ALTER TABLE terminal_bills ADD COLUMN IF NOT EXISTS reopened_from INTEGER`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS terminal_bills_reopened_from ON terminal_bills (team_id, reopened_from) WHERE reopened_from IS NOT NULL`);
    await ddl(sql`ALTER TABLE terminal_bills ADD COLUMN IF NOT EXISTS guests INTEGER`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_bons (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        bill_id INTEGER NOT NULL,
        station_id INTEGER NOT NULL,
        course TEXT NOT NULL DEFAULT '1',
        sent_at TIMESTAMP NOT NULL DEFAULT NOW(),
        sent_by INTEGER,
        done_at TIMESTAMP,
        done_by INTEGER
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bons_team_station ON terminal_bons (team_id, station_id, sent_at)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bons_team_bill ON terminal_bons (team_id, bill_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_bon_items (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        bon_id INTEGER NOT NULL,
        item_id INTEGER,
        name TEXT NOT NULL,
        qty NUMERIC(10,3) NOT NULL DEFAULT 1,
        modifiers JSONB NOT NULL DEFAULT '[]',
        note TEXT,
        voided BOOLEAN NOT NULL DEFAULT FALSE
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bon_items_team_bon ON terminal_bon_items (team_id, bon_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_bon_items_team_item ON terminal_bon_items (team_id, item_id)`);
    // F7: způsoby platby podniku (hotově, QR, stravenky, převodem, jiné; vlastní názvy), rozpis plateb účtu, uzávěrky směn (Z reporty).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS terminal_pay_methods JSONB`);
    await ddl(sql`ALTER TABLE terminal_bills ADD COLUMN IF NOT EXISTS payments JSONB`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS terminal_shifts (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        uid UUID,
        number INTEGER NOT NULL,
        day TEXT NOT NULL,
        from_at TIMESTAMP,
        closed_at TIMESTAMP NOT NULL DEFAULT NOW(),
        closed_by INTEGER,
        note TEXT,
        counted_cash NUMERIC(12,2),
        report JSONB NOT NULL DEFAULT '{}'
      )`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS terminal_shifts_team_number ON terminal_shifts (team_id, number)`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS terminal_shifts_team_uid ON terminal_shifts (team_id, uid)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS terminal_shifts_team_day ON terminal_shifts (team_id, day)`);
    // F6: oblíbené položky (hvězdička) a obrázek položky na dlaždici.
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS favorite BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS image_url TEXT`);
    // F2: pořadí skupin výběru u položky (víc rozměrů výběru) a varianty jako samostatné dlaždice.
    await ddl(sql`ALTER TABLE menu_item_modifier_groups ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS variants_as_tiles BOOLEAN NOT NULL DEFAULT FALSE`);
    // F1: díl rozdělené položky nese pevnou hrubou částku (haléře, zbytek na prvním dílu) a pořadí dílu.
    await ddl(sql`ALTER TABLE terminal_bill_items ADD COLUMN IF NOT EXISTS line_amount NUMERIC(12,2)`);
    await ddl(sql`ALTER TABLE terminal_bill_items ADD COLUMN IF NOT EXISTS part_no INTEGER`);
    await ddl(sql`ALTER TABLE terminal_bill_items ADD COLUMN IF NOT EXISTS part_count INTEGER`);

    // ---- One closing per person per day, enforced at the database ----
    // (stub rows for covered coworkers are exempt). Guarded: teams with historic
    // duplicates keep working — the index just doesn't materialise for them.
    try {
      // Event closings live BESIDE the shop's daily closing, so the uniqueness
      // guard must ignore them — the old index (without event_id) blocked the
      // shop closing whenever an event closing existed for the same day.
      // …and it is one closing per SHIFT, not per day: covering the morning and
      // then the evening means two closings, both legitimate. Shiftless
      // closings still collapse to one per day (COALESCE), which is what the
      // double-submit guard was really for.
      // The old index lives under its own name; the per-shift one gets a new
      // name so a failed rename can't leave us silently on the old rule. Its
      // outcome is reported in the response — a swallowed migration here means
      // legitimate second closings keep bouncing with a duplicate error.
      // One closing per person per BUSINESS DAY — the day the till is counted
      // for. A Friday shift closed at 00:40 belongs to Friday, so the rule keys
      // on shift_date (falling back to date for rows filed before that column
      // existed), never on the calendar date the form happened to be submitted.
      //
      // Two lessons from production, both paid for:
      //   1. `DROP INDEX IF EXISTS <name>` reported success and left the old
      //      rule standing — it matches nothing when the object is owned by a
      //      constraint or lives in another schema. So old rules are looked up
      //      in the catalogue and removed by their real schema, constraint
      //      first.
      //   2. A bare `CREATE UNIQUE INDEX` also returned without error and left
      //      no index behind, while the same statement inside a DO block took
      //      effect. Creation therefore goes through a DO block too, and the
      //      outcome is read back from the catalogue instead of trusted.
      await ddl(sql`
        DO $do$
        DECLARE r record;
        BEGIN
          FOR r IN
            SELECT schemaname, indexname FROM pg_indexes
            WHERE tablename = 'cash_closings'
              AND indexname IN ('cash_closings_one_per_day', 'cash_closings_one_per_shift')
          LOOP
            BEGIN
              EXECUTE format('ALTER TABLE %I.cash_closings DROP CONSTRAINT IF EXISTS %I',
                             r.schemaname, r.indexname);
            EXCEPTION WHEN others THEN NULL;
            END;
            EXECUTE format('DROP INDEX IF EXISTS %I.%I', r.schemaname, r.indexname);
          END LOOP;
          IF to_regclass('cash_closings_one_per_business_day') IS NULL THEN
            CREATE UNIQUE INDEX cash_closings_one_per_business_day
            ON cash_closings (created_by, (COALESCE(shift_date, date)))
            WHERE covered_by IS NULL AND event_id IS NULL;
          END IF;
        END
        $do$;`);
      // One statement, one snapshot: asking to_regclass and pg_indexes in two
      // separate round trips gave contradictory answers, and a contradiction
      // between two connections tells you nothing. This asks both at once.
      const [after] = await sql`
        SELECT to_regclass('cash_closings_one_per_business_day')::text AS reg,
               (SELECT string_agg(schemaname || '.' || indexname, ', ' ORDER BY indexname)
                  FROM pg_indexes WHERE tablename = 'cash_closings') AS list,
               current_database() AS db, current_schema() AS schema`;
      closingIndex = after?.reg
        ? `one_per_business_day (${after.reg})`
        : `index nevznikl — ${after?.db}/${after?.schema}: ${after?.list ?? 'nic'}`;
    } catch (e) {
      // duplicates exist — SELECT-before-INSERT stays the only guard
      closingIndex = 'failed: ' + String(e).slice(0, 160);
    }
    // What the database actually ends up with. Reported because a migration
    // that reports success while the old rule survives is worse than one that
    // fails loudly — that combination cost a round of blind guessing.
    try {
      const rows = await sql`
        SELECT schemaname, indexname FROM pg_indexes
        WHERE tablename = 'cash_closings' ORDER BY indexname`;
      closingIndexes = (rows as any[]).map(r => `${r.schemaname}.${r.indexname}`);
      const cons = await sql`
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'cash_closings'::regclass AND contype IN ('u', 'p')
        ORDER BY conname`;
      closingConstraints = (cons as any[]).map(r => r.conname);
    } catch { /* diagnostics only */ }

    // ---- Open-package tracking (tobacco tins, bottles, sacks…) ----
    // The category carries the settings; items inherit and only override size.
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS tracks_open BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS content_unit TEXT`);
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS default_package_size NUMERIC`);
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS scale JSONB`);
    // Subcategories: a category may sit under another one (one level deep).
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS parent_id INTEGER`);
    // Whether min/critical are counted in packages or in the content unit.
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS threshold_unit TEXT`);
    // What a new item in this category starts with, so the repeated fields are
    // filled in once on the category instead of on every product.
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS defaults JSONB`);
    // Shown on the item preview without opening it.
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS brand TEXT`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS description TEXT`);
    // Parked items: kept in the catalogue but out of the way until restocked.
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS archived BOOLEAN DEFAULT FALSE`);

    // Items point at their category by id, so two subcategories under different
    // parents may share a name. `category` stays as the display label and as the
    // fallback for rows created before this ran.
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS category_id INTEGER`);
    try {
      await ddl(sql`
        UPDATE inventory_items i
        SET category_id = c.id
        FROM inventory_categories c
        WHERE i.category_id IS NULL
          AND c.name = i.category
          AND c.team_id = i.team_id`);
    } catch { /* nothing to backfill */ }
    // Per item: how big its package is and how much is left in the open one.
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS package_size NUMERIC`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS open_amount NUMERIC`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS content_unit TEXT`);
    // Audit trail covers the open remainder too, so consumption is derivable.
    await ddl(sql`ALTER TABLE inventory_log ADD COLUMN IF NOT EXISTS old_open NUMERIC`);
    await ddl(sql`ALTER TABLE inventory_log ADD COLUMN IF NOT EXISTS new_open NUMERIC`);
    // Noční synchronizace pokladny běží bez přihlášeného člověka. Dokud sloupec
    // vyžadoval uživatele, celý zápis odpisů spadl a sklad se automaticky
    // neodepisoval vůbec — ručně spuštěná synchronizace to maskovala.
    try { await sql`ALTER TABLE inventory_log ALTER COLUMN user_id DROP NOT NULL`; } catch { /* už je */ }
    // A photo of the thing itself — the crew writes new stock in from the floor
    // and the picture is what makes „Sirup Mango" recognizable to the employer.
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS photo_url TEXT`);
    // Pojmenované porce položky: „panák 0,04 l", „do drinku 0,02 l". Definují
    // se jednou u položky a receptury je pak jen vybírají — místo aby se 0,02
    // přepisovalo u každého koktejlu znovu (a někde se spletl řád).
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS portions JSONB DEFAULT '[]'`);

    // ---- Výroba vlastních produktů (lib/production.ts) ----
    // Položka „vyrábíme sami" nejde do nákupu; když dochází, vznikne směně
    // úkol s výrobní recepturou a chybějící suroviny dostanou vlajku do nákupu.
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS made_in_house BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS batch_yield NUMERIC`);      // kolik jednotek vyjde z jedné dávky
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS batch_steps TEXT`);         // postup, řádek = krok
    await ddl(sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS production_label TEXT`);    // název úkolu („Uvař limonádu")
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS item_recipes (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        item_id INTEGER NOT NULL,
        ingredient_id INTEGER NOT NULL,
        amount NUMERIC NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (item_id, ingredient_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS item_recipes_team ON item_recipes (team_id, item_id)`);
    // Surovina, kterou je třeba koupit kvůli výrobě konkrétního produktu.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS purchase_flags (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        item_id INTEGER NOT NULL,
        for_item_id INTEGER NOT NULL,
        amount NUMERIC,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (item_id, for_item_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS purchase_flags_team ON purchase_flags (team_id)`);
    // Odkud úkol vznikl (production → source_ref = položka skladu), aby nikdy nebyl dvakrát.
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source TEXT`);
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_ref INTEGER`);
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_meta JSONB`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS tasks_source ON tasks (team_id, source, source_ref)`);

    // ---- Počítadlo neúspěšných pokusů (heslo, PIN, join kód) ----
    // Bez něj šlo čtyřmístný PIN uhodnout za pár minut a heslo hádat donekonečna.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS auth_attempts (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        window_start TIMESTAMP NOT NULL DEFAULT NOW()
      )`);
    // Staré řádky se nehromadí; okno je krátké, záznam po dni nemá smysl držet.
    try { await sql`DELETE FROM auth_attempts WHERE window_start < NOW() - INTERVAL '1 day'`; } catch { /* nevadí */ }

    // ---- Managero client: host, členství, rezervace, objednávky, věrnost ----
    // Poprvé do aplikace vstupuje zákazník. Má roli „customer" v users (bez
    // týmu) a k podnikům se váže členstvím. Viz lib/client.ts.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_profiles (
        team_id INTEGER PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        tagline TEXT DEFAULT '',
        description TEXT DEFAULT '',
        address TEXT DEFAULT '',
        cover_url TEXT DEFAULT '',
        reservations_on BOOLEAN NOT NULL DEFAULT TRUE,
        ordering_on BOOLEAN NOT NULL DEFAULT FALSE,
        loyalty_on BOOLEAN NOT NULL DEFAULT TRUE,
        points_per_100 INTEGER NOT NULL DEFAULT 5,
        stamp_target INTEGER NOT NULL DEFAULT 10,
        stamp_reward TEXT DEFAULT 'Nápoj zdarma',
        max_party INTEGER NOT NULL DEFAULT 8,
        lead_days INTEGER NOT NULL DEFAULT 30,
        slot_minutes INTEGER NOT NULL DEFAULT 30,
        menu_slug TEXT,
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_tables (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        seats INTEGER NOT NULL DEFAULT 2,
        storyous_desk_id TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        position INTEGER NOT NULL DEFAULT 0
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_tables_team ON client_tables (team_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_memberships (
        id SERIAL PRIMARY KEY,
        customer_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        points INTEGER NOT NULL DEFAULT 0,
        stamps INTEGER NOT NULL DEFAULT 0,
        visits INTEGER NOT NULL DEFAULT 0,
        joined_at TIMESTAMP DEFAULT NOW(),
        last_visit_at TIMESTAMP,
        UNIQUE (customer_id, team_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_memberships_team ON client_memberships (team_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_reservations (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        time TEXT NOT NULL,
        party INTEGER NOT NULL DEFAULT 2,
        note TEXT,
        status TEXT NOT NULL DEFAULT 'requested',
        table_id INTEGER,
        storyous_reservation_id TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_reservations_team_date ON client_reservations (team_id, date)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_reservations_customer ON client_reservations (customer_id)`);
    // Pojistka proti dvojité rezervaci na stejný termín. Nejdřív sloučit
    // existující duplikáty (nechat nejnižší id), jinak by index nešel založit.
    await ddl(sql`
      DELETE FROM client_reservations a USING client_reservations b
      WHERE a.id > b.id AND a.team_id = b.team_id AND a.customer_id = b.customer_id
        AND a.date = b.date AND a.time = b.time
        AND a.status NOT IN ('cancelled','declined') AND b.status NOT IN ('cancelled','declined')`);
    await ddl(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS client_reservations_no_dup
      ON client_reservations (team_id, customer_id, date, time)
      WHERE status NOT IN ('cancelled','declined')`);
    // Kolo 7 (R7-3): rezervaci zapsanou obsluhou (telefon, u dveří) nemusí mít host s účtem —
    // customer_id smí být NULL a jméno a telefon nese rezervace sama; created_by = kdo ji zapsal.
    // Unikátní index no_dup zůstává: NULL se v něm neporovná, duplicitu ručních hlídá POST.
    await ddl(sql`ALTER TABLE client_reservations ALTER COLUMN customer_id DROP NOT NULL`);
    await ddl(sql`ALTER TABLE client_reservations ADD COLUMN IF NOT EXISTS guest_name TEXT`);
    await ddl(sql`ALTER TABLE client_reservations ADD COLUMN IF NOT EXISTS guest_phone TEXT`);
    await ddl(sql`ALTER TABLE client_reservations ADD COLUMN IF NOT EXISTS created_by INTEGER`);
    // Kolo 7 (R7-3): automatické potvrzování rezervací hostů. auto_confirm_max_party =
    // největší skupina, která se potvrdí sama (0 = všechny velikosti); větší čekají na vedení.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS auto_confirm BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS auto_confirm_max_party INTEGER NOT NULL DEFAULT 0`);
    // Kolo 8 (R8-7): stav 'no_show' (host nedorazil) — počet nedorazení hosta se čte podle (team, host, stav);
    // připomínka rezervace hostovi (reminded_at) a jeho odpověď „Potvrdit" (guest_confirmed_at).
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_reservations_customer_status ON client_reservations (team_id, customer_id, status)`);
    await ddl(sql`ALTER TABLE client_reservations ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE client_reservations ADD COLUMN IF NOT EXISTS guest_confirmed_at TIMESTAMP`);

    // --- Výkonové indexy na provozních tabulkách ---------------------------
    // Uzávěrky, docházka a rozvrh filtrují tyhle tabulky podle team_id/date
    // a rostou každou směnou; bez indexu je to po roce provozu plný sken.
    await ddl(sql`CREATE INDEX IF NOT EXISTS shifts_team_date ON shifts (team_id, date)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS shifts_employee_date ON shifts (employee_id, date)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS time_entries_employee_in ON time_entries (employee_id, clock_in)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS time_entries_team ON time_entries (team_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS cash_closings_team_date ON cash_closings (team_id, date)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS tasks_team_status ON tasks (team_id, status)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS procedure_runs_team ON procedure_runs (team_id, procedure_id, status)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, is_read, created_at)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS inventory_items_team ON inventory_items (team_id)`);
    // Chat a nástěnka rostou bez omezení; bez indexu na conversation_id/channel
    // dělá každé načtení konverzací plný sken (4 korelované subselecty na zprávu).
    await ddl(sql`CREATE INDEX IF NOT EXISTS chat_messages_conv ON chat_messages (conversation_id, created_at DESC)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS conversation_members_conv_user ON conversation_members (conversation_id, user_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS messages_channel ON messages (channel, created_at DESC)`);
    // inventory_log přibývá řádek na každou odepsanou surovinu — nejrychleji rostoucí log.
    await ddl(sql`CREATE INDEX IF NOT EXISTS inventory_log_item ON inventory_log (item_id, created_at DESC)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS orders_team ON orders (team_id, created_at DESC)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS receipts_team ON receipts (team_id, created_at DESC)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS reward_redemptions_team_emp ON reward_redemptions (team_id, employee_id)`);
    // Hlídač zapomenutých odchodů skenuje otevřené záznamy — částečný index je drží levné.
    await ddl(sql`CREATE INDEX IF NOT EXISTS time_entries_open ON time_entries (clock_in) WHERE clock_out IS NULL`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_orders (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        table_id INTEGER,
        items JSONB NOT NULL DEFAULT '[]',
        total INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        status TEXT NOT NULL DEFAULT 'new',
        storyous_order_id TEXT,
        external_id TEXT,
        pos_state TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_orders_team_status ON client_orders (team_id, status)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_orders_customer ON client_orders (customer_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_coupons (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        cost_points INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'offer',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        valid_until TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_coupons_team ON client_coupons (team_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_coupon_claims (
        id SERIAL PRIMARY KEY,
        coupon_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        code TEXT NOT NULL UNIQUE,
        claimed_at TIMESTAMP DEFAULT NOW(),
        redeemed_at TIMESTAMP
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_coupon_claims_customer ON client_coupon_claims (customer_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_loyalty_ledger (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        delta INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL,
        ref TEXT,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_ledger_member ON client_loyalty_ledger (team_id, customer_id)`);

    // ---- Věrnost I: razítkové kampaně (po vzoru Kartičky) --------------------
    // Místo jednoho počítadla razítek na podnik běží vedle sebe víc kampaní
    // („10+1 dýmka", „5+1 čaj"), každá s vlastními pravidly: za které položky
    // nabídky se razítko připisuje, kolik jich je potřeba a co je odměna.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_stamp_campaigns (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        conditions TEXT DEFAULT '',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        valid_since TEXT,
        valid_till TEXT,
        required_stamps INTEGER NOT NULL DEFAULT 10,
        rule_type TEXT NOT NULL DEFAULT 'visit',
        stamp_items JSONB NOT NULL DEFAULT '[]',
        min_value INTEGER,
        min_value_multiple BOOLEAN NOT NULL DEFAULT FALSE,
        one_per_order BOOLEAN NOT NULL DEFAULT FALSE,
        reward_title TEXT NOT NULL DEFAULT '',
        reward_items JSONB NOT NULL DEFAULT '[]',
        days_to_finish INTEGER NOT NULL DEFAULT 0,
        days_to_redeem INTEGER NOT NULL DEFAULT 0,
        repeat_mode TEXT NOT NULL DEFAULT 'immediately',
        stack_cards BOOLEAN NOT NULL DEFAULT TRUE,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_stamp_campaigns_team ON client_stamp_campaigns (team_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_stamp_progress (
        campaign_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        stamps INTEGER NOT NULL DEFAULT 0,
        completed INTEGER NOT NULL DEFAULT 0,
        started_at TIMESTAMP DEFAULT NOW(),
        last_stamp_at TIMESTAMP,
        last_completed_at TIMESTAMP,
        PRIMARY KEY (campaign_id, customer_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_stamp_progress_member ON client_stamp_progress (team_id, customer_id)`);
    // Účtenka smí věrnost připsat jen jednou — guard proti dvojímu načtení.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_bill_awards (
        team_id INTEGER NOT NULL,
        bill_id TEXT NOT NULL,
        customer_id INTEGER NOT NULL,
        awarded_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (team_id, bill_id)
      )`);
    // ---- W1 — razítka: stavy kampaní, limity, deník razítek, idempotence u kasy ----
    // Stejné příkazy jsou v lib/stampsSchema.ts (lazy při prvním použití).
    // Kampaň: stav (koncept / běží / pozastaveno / archiv), limity a okna platnosti.
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS max_completions INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS daily_cap INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS days_of_week JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS hour_from TEXT`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS hour_till TEXT`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS excluded_items JSONB NOT NULL DEFAULT '[]'`);
    // Kategorie nabídky (razítko za celou kategorii, vyloučená kategorie), kombinovatelnost a vzhled karty.
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS stamp_sections JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS excluded_sections JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS combinable BOOLEAN NOT NULL DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS card_color TEXT`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS card_icon TEXT`);
    await ddl(sql`ALTER TABLE client_stamp_campaigns ADD COLUMN IF NOT EXISTS card_image TEXT`);
    // Dřív vypnutá kampaň = active FALSE; teď je to stav „pozastaveno". Idempotentní.
    await ddl(sql`UPDATE client_stamp_campaigns SET status = 'paused' WHERE active = FALSE AND status = 'active'`);
    // Průběh hosta: rev hlídá souběžné zápisy, expired_* je zpráva o propadlé kartě.
    await ddl(sql`ALTER TABLE client_stamp_progress ADD COLUMN IF NOT EXISTS rev INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_stamp_progress ADD COLUMN IF NOT EXISTS expired_count INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_stamp_progress ADD COLUMN IF NOT EXISTS expired_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE client_stamp_progress ADD COLUMN IF NOT EXISTS day_of TEXT`);
    await ddl(sql`ALTER TABLE client_stamp_progress ADD COLUMN IF NOT EXISTS day_stamps INTEGER NOT NULL DEFAULT 0`);
    // Deník razítek: každý přírůstek, ruční úprava, storno a propadnutí. Z něj se bere denní strop,
    // statistika, storno poslední akce a idempotence (ref je na kampaň a hosta jedinečný).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_stamp_events (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        campaign_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        delta INTEGER NOT NULL DEFAULT 0,
        completions INTEGER NOT NULL DEFAULT 0,
        before_stamps INTEGER NOT NULL DEFAULT 0,
        before_completed INTEGER NOT NULL DEFAULT 0,
        card_started_at TIMESTAMP,
        before_started_at TIMESTAMP,
        ref TEXT,
        reason TEXT,
        staff_id INTEGER,
        day TEXT NOT NULL,
        undone_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_stamp_events_member ON client_stamp_events (campaign_id, customer_id, id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_stamp_events_day ON client_stamp_events (team_id, campaign_id, day)`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS client_stamp_events_ref ON client_stamp_events (campaign_id, customer_id, ref) WHERE ref IS NOT NULL AND kind = 'earn'`);
    // Kupon za plnou kartu ví, ze které kampaně a z které události vzešel.
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS campaign_id INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS stamp_event_id INTEGER`);
    // Odměna za kartu je jeden řádek kuponu na kampaň; nárok si pamatuje, z které události vznikl (storno).
    await ddl(sql`ALTER TABLE client_coupon_claims ADD COLUMN IF NOT EXISTS stamp_event_id INTEGER`);
    // Deník věrnosti: kdo to u kasy připsal.
    await ddl(sql`ALTER TABLE client_loyalty_ledger ADD COLUMN IF NOT EXISTS staff_id INTEGER`);
    // Guard účtenky: done_at prázdné = připisování se rozběhlo a nedoběhlo; kroky už hotové se při opakování přeskočí.
    // Starým řádkům dá výchozí NOW() hodnotu „hotovo".
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS done_at TIMESTAMP DEFAULT NOW()`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS kroky TEXT NOT NULL DEFAULT ''`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS staff_id INTEGER`);
    // Idempotence akcí u kasy: klíč z UI a pětisekundový otisk stejné akce téhož hosta.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_scan_actions (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        staff_id INTEGER,
        action TEXT NOT NULL,
        idem_key TEXT,
        fingerprint TEXT NOT NULL,
        bucket BIGINT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS client_scan_actions_key ON client_scan_actions (team_id, idem_key) WHERE idem_key IS NOT NULL`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS client_scan_actions_fp ON client_scan_actions (team_id, customer_id, fingerprint, bucket)`);
    // Stejný klíč akce (Idempotency-Key) dvakrát = jedna akce; druhé volání dostane tutéž odpověď (lib/idempotence.ts).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_kasa_idem (
        team_id INTEGER NOT NULL,
        idem_key TEXT NOT NULL,
        response JSONB,
        status INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (team_id, idem_key)
      )`);
    // Storno poslední akce u kasy: vrácená akce se označí, ať ji nejde vrátit podruhé.
    await ddl(sql`ALTER TABLE client_scan_actions ADD COLUMN IF NOT EXISTS undone_at TIMESTAMP`);

    // Migrace jednoduchého razítka: podnik se zapnutým stamp_target dostane
    // výchozí kampaň „za návštěvu" a rozsbíraná razítka členů se přenesou.
    await ddl(sql`
      INSERT INTO client_stamp_campaigns (team_id, name, description, rule_type, required_stamps, reward_title, position)
      SELECT p.team_id, 'Razítko za návštěvu', 'Jedno razítko za každou návštěvu.', 'visit', GREATEST(1, p.stamp_target), COALESCE(NULLIF(p.stamp_reward, ''), 'Odměna za razítka'), 0
      FROM client_profiles p
      WHERE p.stamp_target > 0
        AND NOT EXISTS (SELECT 1 FROM client_stamp_campaigns c WHERE c.team_id = p.team_id)`);
    await ddl(sql`
      INSERT INTO client_stamp_progress (campaign_id, customer_id, team_id, stamps)
      SELECT c.id, m.customer_id, m.team_id, m.stamps
      FROM client_memberships m
      JOIN client_stamp_campaigns c ON c.team_id = m.team_id AND c.rule_type = 'visit'
      WHERE m.stamps > 0
        AND NOT EXISTS (SELECT 1 FROM client_stamp_progress sp WHERE sp.campaign_id = c.id AND sp.customer_id = m.customer_id)`);

    // ---- Věrnost II: kupony v plné síle + skupiny členů + Platina ------------
    // Kupon říká, co host dostane (procenta, koruny, X+Y, nebo volný text),
    // pro koho platí (úrovně, ruční skupiny), kdy (dny, hodiny, od–do) a jak
    // často (limit na hosta, cooldown). Uvítací kupon padá sám novým členům.
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS benefit_kind TEXT NOT NULL DEFAULT 'text'`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS percent_off INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS amount_off INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS xy_buy INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS xy_free INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS min_order_value INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS target_tiers JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS target_groups JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS per_customer INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS cooldown_days INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS days_of_week JSONB`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS hour_from TEXT`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS hour_till TEXT`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS adult_only BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS welcome BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS valid_since TEXT`);
    // Ruční skupiny členů („štamgasti", „firemní akce") — cílení kuponů a zpráv.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_groups (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_groups_team ON client_groups (team_id)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_group_members (
        group_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        added_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (group_id, customer_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_group_members_customer ON client_group_members (team_id, customer_id)`);
    // Kolo 81 (členové a zprávy): popis a barva skupiny, pravidla dynamické skupiny, poznámky k hostovi.
    // Stejné příkazy jsou v lib/clenoveDb.ts (zajistiClenove) — funguje i před spuštěním /api/init.
    await ddl(sql`ALTER TABLE client_groups ADD COLUMN IF NOT EXISTS description TEXT`);
    await ddl(sql`ALTER TABLE client_groups ADD COLUMN IF NOT EXISTS color TEXT`);
    await ddl(sql`ALTER TABLE client_groups ADD COLUMN IF NOT EXISTS rules JSONB`);
    await ddl(sql`ALTER TABLE client_groups ADD COLUMN IF NOT EXISTS rules_refreshed_at TIMESTAMP`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_member_notes (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        body TEXT NOT NULL,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_member_notes_customer ON client_member_notes (team_id, customer_id)`);
    // Kolo 81: archiv skupin, blokace člena, e-mailový kanál zpráv (fronta a počty doručení) a automatizace
    // zpráv s deníkem odeslání. Stejné příkazy jsou v lib/clenoveSchema.ts.
    await ddl(sql`ALTER TABLE client_groups ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE client_memberships ADD COLUMN IF NOT EXISTS blocked BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE client_memberships ADD COLUMN IF NOT EXISTS blocked_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS channels TEXT NOT NULL DEFAULT 'push'`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS audience_ids JSONB`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS prijemci JSONB`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS push_count INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS email_sent INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS email_failed INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS no_consent INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS email_total INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS email_pos INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_automatizace (
        team_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        config JSONB NOT NULL DEFAULT '{}'::jsonb,
        enabled_at TIMESTAMP,
        updated_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (team_id, kind)
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_automatizace_log (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        customer_id INTEGER NOT NULL,
        ref TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'odeslano',
        channels TEXT,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, kind, customer_id, ref)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_automatizace_log_team ON client_automatizace_log (team_id, created_at)`);
    // Koncept a verze pravidel věrnosti. Stejné příkazy jsou v lib/pravidlaVerze.ts.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS loyalty_draft JSONB`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS loyalty_draft_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS rules_version INTEGER NOT NULL DEFAULT 1`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_pravidla_verze (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        version INTEGER NOT NULL,
        changed_by INTEGER,
        source TEXT NOT NULL DEFAULT 'form',
        note TEXT,
        changes JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, version)
      )`);
    // Profil podniku v Nastavení: IČO a DIČ (volitelné).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS ico TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS dic TEXT`);
    // Import členů z jiné aplikace (Kartička a podobné). Stejné příkazy jsou v lib/importKartickaDb.ts
    // (zajistiTabulkyImportu) — import tak funguje i dřív, než někdo po nasazení otevře /api/init.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_importy (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        zdroj TEXT NOT NULL DEFAULT 'karticka',
        soubor TEXT,
        vytvoril INTEGER,
        hash TEXT,
        kampan_id INTEGER,
        pocty JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT NOW(),
        vraceno_at TIMESTAMP
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_import_clenove (
        import_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        novy_ucet BOOLEAN NOT NULL DEFAULT FALSE,
        nove_clenstvi BOOLEAN NOT NULL DEFAULT FALSE,
        pred JSONB,
        PRIMARY KEY (import_id, customer_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_importy_team ON client_importy (team_id, created_at)`);
    // ---- Kolo 74: poukazy (dárkové poukazy s unikátními kódy) ----
    // Peněžní poukaz: hodnota a zůstatek v celých jednotkách měny podniku, kód DP-XXXX-XXXX unikátní v podniku.
    // Stav `expired` se neukládá (vyplývá z valid_until). Stejné příkazy jsou v lib/poukazyDb.ts
    // (zajistiTabulkyPoukazu), takže poukazy fungují i dřív, než někdo po nasazení otevře /api/init.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_vouchers (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        code TEXT NOT NULL,
        value_amount INTEGER NOT NULL,
        balance INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'CZK',
        recipient_name TEXT,
        buyer_name TEXT,
        note TEXT,
        customer_id INTEGER,
        valid_until DATE,
        status TEXT NOT NULL DEFAULT 'active',
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, code)
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_voucher_uses (
        id SERIAL PRIMARY KEY,
        voucher_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        amount INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'use',
        balance_after INTEGER,
        by_user INTEGER,
        note TEXT,
        ref TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_vouchers_team ON client_vouchers (team_id, created_at DESC)`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS client_voucher_uses_ref ON client_voucher_uses (voucher_id, ref) WHERE ref IS NOT NULL`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_voucher_uses_voucher ON client_voucher_uses (voucher_id, created_at)`);
    // Poukazy: e-mail obdarovaného, příznaky poslaných připomenutí konce platnosti a limity uplatnění (lib/poukazyDb.ts).
    await ddl(sql`ALTER TABLE client_vouchers ADD COLUMN IF NOT EXISTS recipient_email TEXT`);
    await ddl(sql`ALTER TABLE client_vouchers ADD COLUMN IF NOT EXISTS sent_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE client_vouchers ADD COLUMN IF NOT EXISTS expiry_notified_at DATE`);
    await ddl(sql`ALTER TABLE client_vouchers ADD COLUMN IF NOT EXISTS expiry_mailed_at DATE`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS voucher_min_use INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS voucher_max_use INTEGER NOT NULL DEFAULT 0`);
    // Úplnost poukazů: šablona vzhledu, vazba na hosta (majitel v aplikaci, kupující s body), nejnižší účet k uplatnění, body za nákup.
    await ddl(sql`ALTER TABLE client_vouchers ADD COLUMN IF NOT EXISTS design TEXT NOT NULL DEFAULT 'klasik'`);
    await ddl(sql`ALTER TABLE client_vouchers ADD COLUMN IF NOT EXISTS buyer_customer_id INTEGER`);
    await ddl(sql`ALTER TABLE client_vouchers ADD COLUMN IF NOT EXISTS points_awarded INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_vouchers ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMP`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_vouchers_customer ON client_vouchers (customer_id) WHERE customer_id IS NOT NULL`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS voucher_min_bill INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS voucher_points_per_100 INTEGER NOT NULL DEFAULT 0`);
    // Body mimo kasu: objednávky od stolu (zapnout/vypnout) a pevný počet bodů za rezervaci, která proběhla.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_orders BOOLEAN NOT NULL DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_per_reservation INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_reservations ADD COLUMN IF NOT EXISTS points_awarded INTEGER NOT NULL DEFAULT 0`);
    // Platina: čtvrtá úroveň nad Zlatým hostem. 0 = vypnuto.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS platinum_at INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS platinum_discount INTEGER NOT NULL DEFAULT 0`);

    // ---- Věrnost III: plánované zprávy, cíl akce, cashback jako body ---------
    // Zpráva členům může počkat na svůj čas (scheduled_at) a nést, kam má
    // hosta vzít (link_kind). Cashback se podle podniku vrací jako kredit,
    // nebo jako body (v Kartičce jde 2 % útraty do bodů).
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'sent'`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS link_kind TEXT`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_broadcasts_due ON client_broadcasts (scheduled_at) WHERE status = 'scheduled'`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS cashback_mode TEXT NOT NULL DEFAULT 'credit'`);

    // ---- Managero client III: kartička, hodnocení, zprávy, promo kódy ----
    // Kartička: jeden kód na hosta pro všechny podniky (jako Kartička nebo
    // karta v peněžence). Obsluha ho načte u kasy a dá razítko či body.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_cards (
        customer_id INTEGER PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // Fyzické kartičky (spuštění, balík C): plastové a papírové karty, které podnik rozdá
    // hostům bez aplikace. Kód je jedinečný napříč platformou; host je NULL, dokud kartu
    // obsluha u kasy nepřiřadí. Čísla starých karet z Kartičky mají klíč T<podnik>:<číslo>.
    // Stejné příkazy spouští lib/kartyFyzickeDb.ts (zajistiTabulkyKaret) při studeném startu.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_card_batches (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        nazev TEXT,
        pocet INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_card_aliases (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        kod TEXT NOT NULL UNIQUE,
        customer_id INTEGER,
        stav TEXT NOT NULL DEFAULT 'nova',
        zdroj TEXT NOT NULL DEFAULT 'davka',
        davka_id INTEGER,
        nahrazuje_id INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        activated_at TIMESTAMP,
        blocked_at TIMESTAMP
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_card_aliases_team ON client_card_aliases (team_id, davka_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_card_aliases_customer ON client_card_aliases (customer_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_card_batches_team ON client_card_batches (team_id, created_at)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_reviews (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        ref TEXT NOT NULL,
        rating INTEGER NOT NULL,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (customer_id, ref)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_reviews_team ON client_reviews (team_id, created_at)`);
    // Kolo 8 (R8-7): odpověď podniku na hodnocení (host ji vidí v Moje stránka) a stav „vyřízeno".
    await ddl(sql`ALTER TABLE client_reviews ADD COLUMN IF NOT EXISTS reply TEXT`);
    await ddl(sql`ALTER TABLE client_reviews ADD COLUMN IF NOT EXISTS replied_by INTEGER`);
    await ddl(sql`ALTER TABLE client_reviews ADD COLUMN IF NOT EXISTS replied_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE client_reviews ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMP`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_broadcasts (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        body TEXT,
        recipients INTEGER NOT NULL DEFAULT 0,
        sent_by INTEGER,
        sent_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_promos (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        code TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        points INTEGER NOT NULL DEFAULT 0,
        coupon_id INTEGER,
        max_uses INTEGER,
        uses INTEGER NOT NULL DEFAULT 0,
        valid_until TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_promo_uses (
        promo_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        used_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (promo_id, customer_id)
      )`);
    // Kupony a promo kódy (W3): limity kusů a denní limit, koncept/archiv, kdo a za kolik kupon uplatnil.
    // `issued` je počítadlo vydaných kusů: rezervuje se jedním UPDATE ... WHERE issued < max_total, takže souběh neprodá kus navíc.
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS max_total INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS issued INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS daily_limit INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS daily_count INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS daily_day TEXT`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS draft BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP`);
    // Kupon vázaný na položku nabídky a vyloučené položky a kategorie (připomínka pro hosta i obsluhu).
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS menu_item_id INTEGER`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS excluded_items JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_coupons ADD COLUMN IF NOT EXISTS excluded_sections JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_coupon_claims ADD COLUMN IF NOT EXISTS redeemed_by INTEGER`);
    await ddl(sql`ALTER TABLE client_coupon_claims ADD COLUMN IF NOT EXISTS order_value NUMERIC(12,2)`);
    await ddl(sql`ALTER TABLE client_coupon_claims ADD COLUMN IF NOT EXISTS source TEXT`);
    await ddl(sql`ALTER TABLE client_coupon_claims ADD COLUMN IF NOT EXISTS redeem_note TEXT`);
    await ddl(sql`ALTER TABLE client_promos ADD COLUMN IF NOT EXISTS batch TEXT`);
    // Počítadlo vydaných kusů u starších kuponů dopočítat z vydaných kódů (jen tam, kde je ještě nula).
    await ddl(sql`
      UPDATE client_coupons c SET issued = (SELECT COUNT(*) FROM client_coupon_claims cl WHERE cl.coupon_id = c.id)
      WHERE c.issued = 0 AND EXISTS (SELECT 1 FROM client_coupon_claims cl WHERE cl.coupon_id = c.id)`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS birthday TEXT`);
    // Ochrana objednávek od stolu: QR na stole nese tajný kód stolu, host
    // posílá polohu, ověřené objednávky můžou jít rovnou do pokladny.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS order_qr_required BOOLEAN NOT NULL DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS order_geo TEXT NOT NULL DEFAULT 'block'`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS geo_radius_m INTEGER NOT NULL DEFAULT 100`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS order_auto_pos BOOLEAN NOT NULL DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS token TEXT`);
    await ddl(sql`UPDATE client_tables SET token = upper(substr(md5(random()::text || id::text), 1, 10)) WHERE token IS NULL`);
    await ddl(sql`ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS via_qr BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS geo_status TEXT`);
    await ddl(sql`ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS geo_distance_m INTEGER`);
    // Co řekla pokladna, když se objednávka posílala. Doteď se ta věta vracela
    // jen do prohlížeče hosta a zahodila — obsluha pak viděla objednávku,
    // která nikdy nedojela na terminál, a neměla jak zjistit proč.
    await ddl(sql`ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS pos_note TEXT`);
    await ddl(sql`ALTER TABLE client_orders ADD COLUMN IF NOT EXISTS pos_tried_at TIMESTAMP`);
    // Mapa stolů (souřadnice v procentech plánku), narozeninová odměna a
    // publikum zpráv členům (všichni / dlouho nebyli / zlatí hosté).
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS map_x DOUBLE PRECISION`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS map_y DOUBLE PRECISION`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS birthday_points INTEGER NOT NULL DEFAULT 0`);
    // Automatické „Chybíš nám“: po kolika dnech bez návštěvy (0 = vypnuto) a kolik bodů k tomu.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS reactivation_days INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS reactivation_points INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'all'`);
    // Kolo 81: ke zprávě lze připojit existující kupon nebo promo kód; `muted` = kolik členů si novinky vypnulo.
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS coupon_id INTEGER`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS promo_id INTEGER`);
    await ddl(sql`ALTER TABLE client_broadcasts ADD COLUMN IF NOT EXISTS muted INTEGER NOT NULL DEFAULT 0`);
    // Pozvi kamaráda: kdo hosta přivedl, a kolik bodů za to podnik dává.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by INTEGER`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS referral_points INTEGER NOT NULL DEFAULT 0`);
    // Půdorys podniku: podklad (očištěné SVG nebo obrázek), nakreslené zdi
    // a plochy. Stoly mají navíc tvar, velikost a natočení.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS floorplan JSONB`);
    // Vlastní tvář podniku: logo, fotky a barva značky. Odkazy míří na
    // /api/client/img/<id>, které je veřejné jen pro zapnuté podniky.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS logo_url TEXT`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS gallery JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS accent TEXT`);
    // Věrnost jako v Kartičce: úrovně s vlastními prahy a slevou, kredit
    // z útraty (cashback). Kredit je v korunách; utratí se u kasy.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS silver_at INTEGER NOT NULL DEFAULT 10`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS gold_at INTEGER NOT NULL DEFAULT 25`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS member_discount INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS silver_discount INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS gold_discount INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS cashback_pct INTEGER NOT NULL DEFAULT 0`);
    // Vzhled QR na stůl: barvy, texty, logo uprostřed, formát archu.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS qr_design JSONB NOT NULL DEFAULT '{}'::jsonb`);
    await ddl(sql`ALTER TABLE client_memberships ADD COLUMN IF NOT EXISTS credit INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_loyalty_ledger ADD COLUMN IF NOT EXISTS credit_delta INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS map_w DOUBLE PRECISION`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS map_h DOUBLE PRECISION`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS map_shape TEXT`);
    await ddl(sql`ALTER TABLE client_tables ADD COLUMN IF NOT EXISTS map_rot INTEGER`);

    // Kolo 74: úrovně podle útraty a slevové skupiny s vlastní slevou.
    // Stejné příkazy jsou v lib/urovneDb.ts (zajistiUrovne) — věrnost funguje i před spuštěním /api/init.
    await ddl(sql`ALTER TABLE client_memberships ADD COLUMN IF NOT EXISTS spend INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS tier_by TEXT NOT NULL DEFAULT 'visits'`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS silver_spend INTEGER NOT NULL DEFAULT 5000`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS gold_spend INTEGER NOT NULL DEFAULT 15000`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS platinum_spend INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_groups ADD COLUMN IF NOT EXISTS discount_pct INTEGER NOT NULL DEFAULT 0`);
    // Body a úrovně (W2): zaokrouhlení bodů, minimální útrata, strop na účtenku, kredit/poukaz bez bodů,
    // vyloučené položky a snížení úrovně po neaktivitě. Stejné příkazy jsou v lib/bodyPravidlaDb.ts
    // (zajistiBodyPravidla) — pravidla fungují i před spuštěním /api/init.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_round TEXT NOT NULL DEFAULT 'sta'`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_min_spend INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_cap_per_bill INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_exclude_prepaid BOOLEAN NOT NULL DEFAULT TRUE`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_exclude_items JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS tier_inactive_months INTEGER NOT NULL DEFAULT 0`);
    // Rozšíření pravidel: strop za den, vyloučené kategorie nabídky, násobič podle úrovně, uvítací body, propadání kreditu,
    // přenesený zbytek útraty, oznámené snížení úrovně a to, co se za účtenku připsalo (storno zrušené nebo vrácené účtenky).
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_cap_per_day INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_exclude_sections JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS mult_silver NUMERIC(4,2) NOT NULL DEFAULT 1`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS mult_gold NUMERIC(4,2) NOT NULL DEFAULT 1`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS mult_platinum NUMERIC(4,2) NOT NULL DEFAULT 1`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS welcome_points INTEGER`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS credit_expire_days INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS credit_expire_since TEXT`);
    await ddl(sql`ALTER TABLE client_memberships ADD COLUMN IF NOT EXISTS spend_rest INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_memberships ADD COLUMN IF NOT EXISTS tier_seen TEXT`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS points INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS credit INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS spend INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS rev_points INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS rev_credit INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS rev_spend INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE client_bill_awards ADD COLUMN IF NOT EXISTS reversed_reason TEXT`);
    // Kolo 74: promo bannery podniku (akce a oznámení nahoře na stránce hosta).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_banners (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL DEFAULT '',
        image_url TEXT,
        link_kind TEXT NOT NULL DEFAULT 'none',
        link_ref TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        valid_since TEXT,
        valid_until TEXT,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_banners_team_idx ON client_banners (team_id, position)`);
    // Bannery: cílení (všem / členům / nečlenům / úroveň / skupina), archiv a denní počítadla bez osobních údajů.
    // Stejné příkazy jsou v lib/clientBanners.ts (zajistiTabulkuBanneru).
    await ddl(sql`ALTER TABLE client_banners ADD COLUMN IF NOT EXISTS target_kind TEXT NOT NULL DEFAULT 'all'`);
    await ddl(sql`ALTER TABLE client_banners ADD COLUMN IF NOT EXISTS target_ref TEXT`);
    await ddl(sql`ALTER TABLE client_banners ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE`);
    // Plán (dny a hodiny, pražský čas) a jazykové mutace nadpisu a textu.
    await ddl(sql`ALTER TABLE client_banners ADD COLUMN IF NOT EXISTS days_of_week JSONB NOT NULL DEFAULT '[]'`);
    await ddl(sql`ALTER TABLE client_banners ADD COLUMN IF NOT EXISTS hour_from TEXT`);
    await ddl(sql`ALTER TABLE client_banners ADD COLUMN IF NOT EXISTS hour_till TEXT`);
    await ddl(sql`ALTER TABLE client_banners ADD COLUMN IF NOT EXISTS i18n JSONB NOT NULL DEFAULT '{}'`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_banner_stats (
        banner_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        day DATE NOT NULL,
        views INTEGER NOT NULL DEFAULT 0,
        clicks INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (banner_id, day)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_banner_stats_team ON client_banner_stats (team_id, day)`);

    // ---- Sdílené číselníky (kolo 60) ----
    // Řádek číselníku patří dál svému podniku; sdílení je jen ve čtení
    // (lib/tenant.ts tymyCiselniku). `origin_id` dostane kopie, která vznikla
    // při VYPNUTÍ sdílení — díky ní se při opětovném zapnutí kopie zase sloučí
    // s originálem místo dvojího „Sirupy". Indexy: čtení má teď v predikátu
    // dva podniky a tyhle tabulky neměly index na team_id vůbec.
    await ddl(sql`ALTER TABLE inventory_categories ADD COLUMN IF NOT EXISTS origin_id INTEGER`);
    await ddl(sql`ALTER TABLE shift_types ADD COLUMN IF NOT EXISTS origin_id INTEGER`);
    await ddl(sql`ALTER TABLE guide_categories ADD COLUMN IF NOT EXISTS origin_id INTEGER`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS inventory_categories_team ON inventory_categories (team_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS suppliers_team ON suppliers (team_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS shift_types_team ON shift_types (team_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS guide_categories_team ON guide_categories (team_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS rewards_catalog_team ON rewards_catalog (team_id)`);

    // ---- Sazba a pozice v členství ----
    // team_members.hourly_rate/job_title se naplnily jednou (kolo 55) a pak
    // se změny psaly jen do users.* — zrcadla AKTIVNÍHO podniku. Pro aktivní
    // podnik je tedy zrcadlo pravda a členství se mu srovná; od kola 61 se
    // píše obojí naráz, takže po prvním běhu už tohle nic nemění.
    await ddl(sql`UPDATE team_members m SET hourly_rate = u.hourly_rate FROM users u
                  WHERE m.user_id = u.id AND m.team_id = u.team_id AND u.hourly_rate IS NOT NULL
                    AND m.hourly_rate IS DISTINCT FROM u.hourly_rate`);
    await ddl(sql`UPDATE team_members m SET job_title = u.job_title FROM users u
                  WHERE m.user_id = u.id AND m.team_id = u.team_id AND u.job_title IS NOT NULL
                    AND m.job_title IS DISTINCT FROM u.job_title`);

    // ---- Řádky bez podniku ----
    // Sklad a uzávěrky z doby před sloupcem team_id měly podnik NULL a dotazy
    // je pouštěly k „team_id = můj OR team_id IS NULL" — tedy KAŽDÉMU podniku
    // na platformě, včetně úprav a mazání. Tým se doplní podle autora;
    // co autora nemá, pochází z doby jediného (referenčního) podniku a patří
    // nejstaršímu týmu. Potom dotazy na NULL přestanou sahat.
    //
    // Tohle běží každý den, ne jednou. Proto k nejstaršímu podniku smí jen
    // řádek STARŠÍ než druhý podnik na platformě — z doby, kdy jiný podnik
    // neexistoval. Novější řádek bez podniku (chyba zápisu) zůstane NULL
    // a tím neviditelný; přiřadit ho cizímu podniku by byl únik dat.
    await ddl(sql`UPDATE inventory_items i SET team_id = u.team_id FROM users u
                  WHERE i.team_id IS NULL AND i.created_by = u.id AND u.team_id IS NOT NULL`);
    await ddl(sql`UPDATE inventory_items SET team_id = (SELECT MIN(id) FROM teams)
                  WHERE team_id IS NULL
                    AND updated_at < (SELECT MIN(created_at) FROM teams WHERE id <> (SELECT MIN(id) FROM teams))`);
    await ddl(sql`UPDATE cash_closings c SET team_id = u.team_id FROM users u
                  WHERE c.team_id IS NULL AND c.created_by = u.id AND u.team_id IS NOT NULL`);
    await ddl(sql`UPDATE cash_closings SET team_id = (SELECT MIN(id) FROM teams)
                  WHERE team_id IS NULL
                    AND created_at < (SELECT MIN(created_at) FROM teams WHERE id <> (SELECT MIN(id) FROM teams))`);

    // ---- Adresy s nebezpečným schématem ----
    // Web dodavatele, fotka položky, příloha v chatu a fotka účtenky se
    // vykreslují jako odkaz. Hodnota `javascript:…` se spustila s relací
    // toho, kdo klikl. Nové zápisy už hlídá lib/bezpecnaUrl; tady se
    // vynulují staré, které mají jiné schéma než http(s). Relativní cesty
    // (/api/upload/…) a holé domény zůstávají.
    const zleSchema = '^\\s*[a-zA-Z][a-zA-Z0-9+.-]*:';
    const dobreSchema = '^\\s*https?:';
    await ddl(sql`UPDATE inventory_items SET supplier_url = NULL WHERE supplier_url ~ ${zleSchema} AND supplier_url !~* ${dobreSchema}`);
    await ddl(sql`UPDATE inventory_items SET photo_url = NULL WHERE photo_url ~ ${zleSchema} AND photo_url !~* ${dobreSchema}`);
    await ddl(sql`UPDATE receipts SET photo_url = NULL WHERE photo_url ~ ${zleSchema} AND photo_url !~* ${dobreSchema}`);
    await ddl(sql`UPDATE chat_messages SET attachment_url = NULL WHERE attachment_url ~ ${zleSchema} AND attachment_url !~* ${dobreSchema}`);

    // ---- PIN na kiosku se ukládá zahašovaný ----
    // Sloupec `pin` nesl čtyři číslice v čitelné podobě: kdo se dostal k výpisu
    // databáze, mohl se odpíchnout za kohokoli. Nový sloupec drží hash;
    // starý se po prvním úspěšném přihlášení sám přepíše a vyprázdní.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash TEXT`);

    // ---- Rozložení stránek (kolo 68) ----
    // Plocha s widgety: osobní rozložení člověka (rozsah osobni:<id>) a výchozí
    // podniku pro typ role nebo konkrétní roli (typ:…, role:…). Rozložení je
    // per člověk, ne per podnik, proto vlastní tabulka a ne JSON v teams:
    // každý řádek má vlastní `verze` na souběh dvou oken (zápis s jinou verzí
    // dostane 409) a nic se nečte a nepřepisuje celé. Řádek vzniká až při
    // první úpravě, takže prázdné účty nic nestojí.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS rozlozeni_stranek (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        stranka TEXT NOT NULL,
        rozsah TEXT NOT NULL,
        user_id INTEGER,
        polozky JSONB NOT NULL DEFAULT '[]',
        zamceno BOOLEAN NOT NULL DEFAULT FALSE,
        verze INTEGER NOT NULL DEFAULT 1,
        zdroj TEXT,
        upravil INTEGER,
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS rozlozeni_stranek_klic ON rozlozeni_stranek (team_id, stranka, rozsah)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS rozlozeni_stranek_clen ON rozlozeni_stranek (team_id, user_id)`);
    // Jednorázový převod starých přehledů z teams.dashboard_config (spec §1.7):
    // kdo si přehled skládal, dostane ho jako výchozí podniku; kdo nic neměnil,
    // dostane nové výchozí z kódu. Příznak migrovano68 se zapíše až po
    // úspěšném vložení a zaručí, že se výchozí, které vedení později smaže,
    // při dalším běhu initu nevrátí. Tým, u kterého selže vložení (databáze),
    // příznak nedostane a zkusí se znovu (ON CONFLICT DO NOTHING nic
    // nezdvojí). Nečitelná část configu je jiný případ: převod je
    // deterministický a dalším během by se nespravila, takže se přeskočí,
    // zaloguje a tým příznak dostane.
    //
    // Převod hlídá PREVEST_DASHBOARD_CONFIG. Dokud přehledy běžely na starém
    // editoru, byl vypnutý: vedení v něm pořád upravovalo dashboard_config
    // a převod by jeho pozdější úpravy při přepnutí na plochu zahodil.
    // Zapnul se ve stejném nasazení, které přehledy přepnulo na plochu
    // widgetů (kolo 68, krok C). Než init proběhne, počítá rozložení převod
    // za běhu (vyresRozlozeni, krok 5).
    if (PREVEST_DASHBOARD_CONFIG) try {
      const tymy = await sql`
        SELECT id, dashboard_config FROM teams
        WHERE dashboard_config IS NOT NULL AND jsonb_typeof(dashboard_config) = 'object'
          AND NOT (dashboard_config ? 'migrovano68')` as any[];
      const prevedene: number[] = [];
      for (const t of tymy) {
        const chyby: string[] = [];
        const prevod = zDashboardConfig(t.dashboard_config, { chyby });
        if (chyby.length) console.warn('init: rozložení — část dashboard_config týmu', t.id, 'nejde převést, přeskočena:', chyby);
        try {
          for (const [s, rozsah, polozky] of prevod) {
            const def = strankaRozlozeni(s);
            const cista = def ? normalizujRozlozeni(def, polozky) : polozky;
            await sql`
              INSERT INTO rozlozeni_stranek (team_id, stranka, rozsah, polozky, zdroj)
              VALUES (${t.id}, ${s}, ${rozsah}, ${JSON.stringify(cista)}::jsonb, 'dashboard_config')
              ON CONFLICT (team_id, stranka, rozsah) DO NOTHING`;
          }
          prevedene.push(Number(t.id));
        } catch (e) { migFails.push(String((e as any)?.message ?? e).slice(0, 120)); }
      }
      if (prevedene.length) {
        await sql`UPDATE teams SET dashboard_config = dashboard_config || '{"migrovano68": true}'::jsonb WHERE id = ANY(${prevedene})`;
      }
    } catch (e) { migFails.push(String((e as any)?.message ?? e).slice(0, 120)); }

    // ---- Kotvy pro kolo 69 ----
    // Balík kola 69 smí do tohohle souboru přidat vlastní DDL JEN mezi svou
    // dvojici kotev (spec §6.2), jinde nic neměnit. Každý balík má vlastní
    // blok oddělený nezměněnými řádky, takže se změny při slučování nepotkají.
    // ---- kolo 69: B1 ----
    // ---- konec B1 ----

    // ---- kolo 69: B2 ----
    // ---- konec B2 ----

    // ---- kolo 69: B3 ----
    // ---- konec B3 ----

    // ---- kolo 69: B4 ----
    // ---- konec B4 ----

    // ---- kolo 69: B5a ----
    // ---- konec B5a ----

    // ---- kolo 69: B5b ----
    // ---- konec B5b ----

    // ---- kolo 69: B6a ----
    // ---- konec B6a ----

    // ---- kolo 69: B6b ----
    // ---- konec B6b ----

    // ---- kolo 69: B7 ----
    // ---- konec B7 ----

    // ---- kolo 69: B8 ----
    // ---- konec B8 ----

    // ---- kolo 69: B9 ----
    // ---- konec B9 ----

    // Narozeninové odměny: init běží denně jako cron, tak se tu po migracích
    // připíšou dárky členům, kteří mají dnes narozeniny. Jednou za rok na
    // člena a podnik (hlídá deník), takže opakované volání nic nerozdá dvakrát.
    let birthdays = 0;
    try { birthdays = await awardBirthdays(); } catch { /* nesmí shodit migrace */ }
    // „Chybíš nám“: hostům, kteří přestali chodit, jednou za odmlku pošle oznámení
    // (a volitelně body). Pravidlo je volitelné (reactivation_days, 0 = vypnuto).
    let reactivations = 0;
    try { reactivations = await odesliChybisNam(); } catch { /* nesmí shodit migrace */ }
    // Automatizace zpráv (uvítací série, narozeninový kupon): denní průchod; ostatní jdou hned při události.
    let automatizace = 0;
    try { automatizace = await spustAutomatizaceCron(); } catch { /* nesmí shodit migrace */ }

    // ---- Kolo 73: propadání bodů a bonusové akce věrnosti ----
    // Propadání: po kolika dnech body propadnou (0 = nikdy) a od kdy se stáří počítá.
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_expire_days INTEGER NOT NULL DEFAULT 0`);
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS points_expire_since TEXT`);
    // Telefon podniku (client_profiles.phone, kolo 92) zakládá jen blok Host níž — zrcadlo lib/klient/schema.ts.
    // Bonusové akce (Happy hour): násobič bodů a razítka navíc podle dne, hodin a data.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_bonus_rules (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        multiplier NUMERIC(5,2) NOT NULL DEFAULT 1,
        stamp_bonus INTEGER NOT NULL DEFAULT 0,
        days_of_week JSONB NOT NULL DEFAULT '[]',
        hour_from INTEGER NOT NULL DEFAULT 0,
        hour_till INTEGER NOT NULL DEFAULT 24,
        valid_since TEXT,
        valid_till TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_bonus_rules_team ON client_bonus_rules (team_id)`);
    // Propadlé body se odepíšou do deníku (kind 'expire', ref exp:<den>) a hosté dostanou upozornění;
    // úloha je idempotentní, opakované volání téhož dne nic nezdvojí.
    let propadleBody = { expired: 0, warned: 0 };
    try { propadleBody = await propadniBody(); } catch { /* nesmí shodit migrace */ }
    // Denně: propadnutí kreditu (s upozorněním týden předem) a oznámení o snížení úrovně po neaktivitě.
    let propadlyKredit = { expired: 0, warned: 0 };
    try { propadlyKredit = await propadniKredit(); } catch { /* nesmí shodit migrace */ }
    let poklesyUrovni = 0;
    try { poklesyUrovni = await oznamPoklesyUrovni(); } catch { /* nesmí shodit migrace */ }
    // Poukazy: připomenutí konce platnosti podniku i obdarovaným (jednou za platnost, idempotentní).
    try { await pripomenPoukazy(); } catch { /* nesmí shodit migrace */ }
    // Automatické body zaměstnancům (kolo 8, R8-3): narozeniny, výročí nástupu a týden bez pozdního
    // příchodu podle points_config.auto; jednou za člověka a událost (auto_key), idempotentní.
    try { const ab = await pripisAutomatickeBody(); if (ab.dochvilnost || ab.vyroci || ab.narozeniny) console.log('init: automatické body', ab); } catch { /* nesmí shodit migrace */ }

    // ---- Kolo 77: nativní obal a obchody (App Store, Google Play) ----
    // Vše idempotentní; kód, který tyhle tabulky čte, je před migrací fail-open.
    // Smazání účtu: anonymizovaný řádek users nese čas smazání, přihlášení ho odmítne.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP`);
    // Souhlas s podmínkami a zásadami při založení účtu (čas, kdy ho člověk dal).
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMP`);
    // Spuštění (balík P): KTERÉ verze podmínek a zásad člověk odsouhlasil (lib/pravni/verze.ts).
    // Bez verze nejde poznat, kdo novou verzi ještě neviděl; brána NovaVerze se podle nich ptá znovu.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version TEXT`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_version TEXT`);
    // Reset hesla: v databázi je jen otisk tokenu, nikdy token sám (únik DB nedá přístup k účtům).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS password_resets (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        used_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets (user_id)`);
    // Žádost o smazání účtu z webu bez přihlášení: potvrdí se odkazem v e-mailu.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS account_delete_requests (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        used_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS account_delete_requests_user ON account_delete_requests (user_id)`);
    // Nativní push (APNs / FCM): token zařízení. Webový push zůstává v push_subscriptions.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS device_tokens (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        app TEXT NOT NULL DEFAULT 'managero',
        platform TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        env TEXT NOT NULL DEFAULT 'production',
        app_version TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        last_seen_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS device_tokens_user ON device_tokens (user_id)`);
    // Moderace uživatelského obsahu (Apple 1.2, Google Play UGC): nahlášení a blokace.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS content_reports (
        id SERIAL PRIMARY KEY,
        team_id INTEGER,
        reporter_id INTEGER NOT NULL,
        reported_user_id INTEGER,
        kind TEXT NOT NULL,
        ref_id INTEGER,
        reason TEXT NOT NULL,
        detail TEXT,
        snapshot TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        resolved_by INTEGER,
        resolved_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS content_reports_team ON content_reports (team_id, status)`);
    // Kdy šlo nahlášení provozovateli platformy (eskalace e-mailem, lib/moderaceDb.ts); NULL = neodešlo.
    await ddl(sql`ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMP`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS user_blocks (
        blocker_id INTEGER NOT NULL,
        blocked_id INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (blocker_id, blocked_id)
      )`);
    // Poznámky k věcem (úkol, návod, postup, receptura z kasy, položka skladu,
    // směna) — jedna tabulka pro všechny, typ drží lib/poznamky.ts
    // (TYPY_POZNAMEK). entity_id je TEXT: receptura z kasy nemá číselný řádek,
    // jen product_id pokladny; ostatní typy ukládají číslo jako text.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS entity_notes (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        text TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS entity_notes_entity ON entity_notes (team_id, entity_type, entity_id)`);

    // Stav publikování rozvrhu (kolo 7, R7-1): jeden řádek na podnik a měsíc, publikování ho
    // přepíše. shifts_hash = otisk směn měsíce stejným výrazem jako `verze` v GET /api/schedule,
    // podle něj plánovač ukáže „Změněno od publikování".
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS schedule_publications (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        month TEXT NOT NULL,
        published_at TIMESTAMP DEFAULT NOW(),
        created_by INTEGER,
        shift_count INTEGER NOT NULL DEFAULT 0,
        shifts_hash TEXT
      )`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS schedule_publications_team_month ON schedule_publications(team_id, month)`);

    // Kolo 7 (R7-4, Úkoly): čas termínu „do 14:00" (HH:MM uvnitř dne due_date,
    // nepovinný; výskyty série ho dědí).
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS due_time TEXT`);
    // Fotka jako důkaz splnění: úkol s require_photo se bez fotky nesplní (vymáhá
    // PATCH /api/tasks), completion_photo = /api/upload/<id>; výskyty série dědí
    // jen require_photo, fotku ne.
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS require_photo BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completion_photo TEXT`);

    // ---- Výplaty (kolo 8, R8-1) ----
    // Pravidla podniku: rozdělení dýška (metoda, váhy pozic, dělit i s vedením, platí od), příplatky za
    // víkend / noc / svátek a hranice odvodů z DPP; zda zaměstnanec vidí svůj podíl na dýšku v Mém výdělku.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS tip_rules JSONB`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS pay_rules JSONB`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS show_tips_to_staff BOOLEAN DEFAULT FALSE`);
    // Typ smlouvy (HPP / DPC / DPP / OSVC) a roční strop hodin (DPP 300 h) patří k členství, ne k osobě.
    await ddl(sql`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS contract_type TEXT`);
    await ddl(sql`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS contract_hours_year INTEGER`);
    // Pauza na směně: záznam po pauze (source 'break') ukazuje na záznam před ní — délka pauzy je mezera.
    await ddl(sql`ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS break_after INTEGER`);
    // Označení „Vyplaceno“ (částka, způsob, den) za období a uzavřená výplatní období.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS payroll_payments (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        period_from TEXT NOT NULL,
        period_to TEXT NOT NULL,
        amount INTEGER NOT NULL,
        method TEXT,
        paid_at TEXT NOT NULL,
        note TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS payroll_payments_team_period ON payroll_payments (team_id, period_from, period_to)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS payroll_locks (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        period_from TEXT NOT NULL,
        period_to TEXT NOT NULL,
        locked_by INTEGER,
        locked_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS payroll_locks_team_period ON payroll_locks (team_id, period_from, period_to)`);

    // ---- Kolo 8 (R8-6): nástěnka s potvrzením přečtení, reakce a odpovědi v chatu ----
    // announcements.require_ack: oznámení chce od každého „Rozumím"; announcement_reads: kdo a kdy potvrdil.
    await ddl(sql`ALTER TABLE announcements ADD COLUMN IF NOT EXISTS require_ack BOOLEAN DEFAULT FALSE`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS announcement_reads (
        announcement_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        read_at TIMESTAMP DEFAULT NOW(),
        acked_at TIMESTAMP,
        PRIMARY KEY (announcement_id, user_id)
      )`);
    // chat_messages.reply_to: citovaná zpráva; chat_reactions: 👍 ✅ ❤️ 😂 po jednom na člověka a emoji.
    await ddl(sql`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to INTEGER`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS chat_reactions (
        id SERIAL PRIMARY KEY,
        message_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        emoji TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (message_id, user_id, emoji)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS chat_reactions_message ON chat_reactions (message_id)`);

    // ---- Záznamy docházky a tablet (kolo 8, R8-2) ----
    // Píchání z telefonu jen u podniku: {zapnuto, lat, lng, polomerM} (lib/geoPichani). Záznam nese, jak poloha
    // dopadla ('ok' | 'far' | 'missing'; NULL = neověřovalo se: tablet, ručně, pravidlo vypnuté) a vzdálenost v metrech.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS clock_geo JSONB`);
    await ddl(sql`ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS geo_status TEXT`);
    await ddl(sql`ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS geo_distance_m INTEGER`);
    // Píchnutí z tabletu bez internetu (fronta v tabletu, POST /api/attendance/sync): čas je z tabletu, ne ze serveru.
    await ddl(sql`ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS offline BOOLEAN DEFAULT FALSE`);

    // ---- Uzávěrky, receptury a poznámky (kolo 8, R8-5) ----
    // Historie receptury: každé uložení zapíše snímek surovin (i s názvy a jednotkami z té doby),
    // náklad porce a kdo. Verze vzniká ve stejné transakci jako výměna řádků pos_product_map.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_recipe_versions (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT,
        ingredients JSONB NOT NULL DEFAULT '[]',
        cost_per_portion NUMERIC,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        note TEXT
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS pos_recipe_versions_product ON pos_recipe_versions (team_id, product_id, created_at)`);
    // Návrh úpravy receptury (receptury.navrhnout): suroviny po změně, snímek původních, proč;
    // vedení (receptury.upravit) schválí (uloží jako verzi) nebo vrátí s poznámkou.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pos_recipe_proposals (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        product_id TEXT NOT NULL,
        product_name TEXT,
        ingredients JSONB NOT NULL DEFAULT '[]',
        original JSONB NOT NULL DEFAULT '[]',
        reason TEXT,
        status TEXT NOT NULL DEFAULT 'ceka',
        author_id INTEGER NOT NULL,
        reviewed_by INTEGER,
        reviewed_at TIMESTAMP,
        review_note TEXT,
        cost_per_portion NUMERIC,
        original_cost NUMERIC,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS pos_recipe_proposals_team ON pos_recipe_proposals (team_id, status, created_at)`);
    // Poznámky: @zmínky (kdo dostal oznámení) a připnutí nahoru autorem; typy navíc closing, event,
    // menu_item (lib/poznamky.ts). Kdo kdy naposled vlákno otevřel — bublina v seznamu je tučná,
    // když od té doby někdo jiný něco napsal.
    // Fotky dokladů k uzávěrce (výpis z terminálu, Z-report, účtenka výdaje): [{ url: /api/upload/<id>, druh, note }].
    await ddl(sql`ALTER TABLE cash_closings ADD COLUMN IF NOT EXISTS photos JSONB`);
    await ddl(sql`ALTER TABLE entity_notes ADD COLUMN IF NOT EXISTS mentions INTEGER[]`);
    await ddl(sql`ALTER TABLE entity_notes ADD COLUMN IF NOT EXISTS pinned BOOLEAN DEFAULT FALSE`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS entity_note_reads (
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        read_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (team_id, user_id, entity_type, entity_id)
      )`);

    // ---- kolo 8: R8-3 (rozvrh, tým a odměny) ----
    // Limity rozvrhu (lib/rozvrhLimity): odpočinek mezi směnami, nejdelší směna,
    // hodiny za týden — v hodinách, NULL = nehlídá se. Plánovač varuje, generátor dodrží.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS min_rest_hours INTEGER`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS max_shift_hours INTEGER`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS max_week_hours INTEGER`);
    // Nárok na dovolenou (dní za kalendářní rok) na členství — i DPP/DPČ mají od 2024 dovolenou.
    await ddl(sql`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS vacation_per_year NUMERIC`);
    // Poděkování mezi kolegy a automatické body: druh pochvaly ('vedeni' | 'kolega' | 'auto'),
    // hodnota podniku (#ochota, #tým…) a klíč automatického připsání (jednou za člověka a událost).
    await ddl(sql`ALTER TABLE point_awards ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'vedeni'`);
    await ddl(sql`ALTER TABLE point_awards ADD COLUMN IF NOT EXISTS value_tag TEXT`);
    await ddl(sql`ALTER TABLE point_awards ADD COLUMN IF NOT EXISTS auto_key TEXT`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS point_awards_auto_key ON point_awards (team_id, user_id, auto_key) WHERE auto_key IS NOT NULL`);
    // Týmová výzva (Odměny): měřítko z hotových čísel, cíl, termín, odměna; splneno_at po dosažení.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS reward_challenges (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        nazev TEXT NOT NULL,
        metrika TEXT NOT NULL,
        cil NUMERIC NOT NULL,
        od TEXT NOT NULL,
        do_dne TEXT NOT NULL,
        odmena_text TEXT,
        odmena_body INTEGER,
        splneno_at TIMESTAMP,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS reward_challenges_team ON reward_challenges (team_id, do_dne)`);
    // ---- konec R8-3 ----

    // ---- Navíc (kolo 9, N1): co člověk na směně udělal nad rámec povinností ----
    // extra_work: zápis (sám / vedení / tablet za vybraného), den, nepovinně směna, uzávěrka,
    // úkol, položka nabídky, fotka; stav ceka → uznano (body → point_awards kind 'navic',
    // prémie → wage_adjustments source 'navic') nebo odmitnuto s důvodem.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS extra_work (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        reported_by INTEGER,
        day TEXT NOT NULL,
        shift_id INTEGER,
        closing_id INTEGER,
        task_id INTEGER,
        offer_id INTEGER,
        text TEXT NOT NULL,
        photo_url TEXT,
        points_proposed INTEGER,
        status TEXT NOT NULL DEFAULT 'ceka',
        points INTEGER,
        bonus_czk INTEGER,
        award_id INTEGER,
        adjustment_id INTEGER,
        decided_by INTEGER,
        decided_at TIMESTAMP,
        decision_note TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS extra_work_team_day ON extra_work (team_id, day)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS extra_work_team_status ON extra_work (team_id, status)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS extra_work_user ON extra_work (team_id, user_id, day)`);
    // extra_offers: nabídka „Co se dá udělat navíc" s body (a volitelně prémií), platností,
    // limitem za den a automatickým uznáním.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS extra_offers (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        points INTEGER NOT NULL DEFAULT 0,
        bonus_czk INTEGER,
        auto_approve BOOLEAN DEFAULT FALSE,
        active BOOLEAN DEFAULT TRUE,
        valid_from TEXT,
        valid_to TEXT,
        max_per_day INTEGER,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        archived_at TIMESTAMP
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS extra_offers_team ON extra_offers (team_id, active)`);
    // ---- konec Navíc ----

    // ---- Tresty (kolo 10): co člověk pokazil a co za to dostal (zrcadlo Navíc) ----
    // penalties: prohřešek a trest. Body dolů → point_awards kind 'trest' (záporné,
    // award_id), krácení prémie → wage_adjustments source 'trest' (záporné,
    // adjustment_id). status plati | zruseno (zrušený vrátí body i krácení, záznam
    // zůstane). seen_at = člověk potvrdil, response/disputed = vyjádření.
    // source_key = klíč návrhu z dat (pozde:<time_entry>, manko:<closing>, vytka:<item>).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS penalties (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        given_by INTEGER,
        day TEXT NOT NULL,
        shift_id INTEGER,
        closing_id INTEGER,
        task_id INTEGER,
        type_id INTEGER,
        type_title TEXT,
        text TEXT NOT NULL,
        photo_url TEXT,
        points INTEGER NOT NULL DEFAULT 0,
        bonus_cut INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'plati',
        source TEXT NOT NULL DEFAULT 'rucne',
        source_key TEXT,
        award_id INTEGER,
        adjustment_id INTEGER,
        seen_at TIMESTAMP,
        response TEXT,
        response_at TIMESTAMP,
        disputed BOOLEAN NOT NULL DEFAULT FALSE,
        dispute_handled_at TIMESTAMP,
        cancelled_by INTEGER,
        cancelled_at TIMESTAMP,
        cancel_note TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS penalties_team_day ON penalties (team_id, day)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS penalties_team_user ON penalties (team_id, user_id, day)`);
    await ddl(sql`CREATE UNIQUE INDEX IF NOT EXISTS penalties_source_key ON penalties (team_id, source_key) WHERE source_key IS NOT NULL`);
    // penalty_types: sazebník typických prohřešků s body a krácením.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS penalty_types (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        points INTEGER NOT NULL DEFAULT 0,
        bonus_cut INTEGER,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        archived_at TIMESTAMP,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS penalty_types_team ON penalty_types (team_id, active)`);
    // penalty_dismissed: návrhy z dat, které vedení zahodilo (už se nenabídnou).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS penalty_dismissed (
        team_id INTEGER NOT NULL,
        source_key TEXT NOT NULL,
        dismissed_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (team_id, source_key)
      )`);
    // ---- Tresty a peníze z výplaty (kolo 96, lib/trestyPenize.ts, docs/TRESTY-PENIZE.md) ----
    // Nenároková složka výplaty člena: typ pct (% ze mzdy) | kc_hod | kc_mesic, hodnota, a jestli je
    // součástí sazby (TRUE = výplata se nezmění, jen se rozdělí) nebo se platí navíc. NULL = žádná.
    await ddl(sql`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS nenarokova_typ TEXT`);
    await ddl(sql`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS nenarokova_hodnota NUMERIC`);
    await ddl(sql`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS nenarokova_v_sazbe BOOLEAN NOT NULL DEFAULT TRUE`);
    // Hromadný trest / odměna: každý člověk má vlastní záznam, společné id dávky.
    await ddl(sql`ALTER TABLE penalties ADD COLUMN IF NOT EXISTS batch_id INTEGER`);
    // Komu přejde stržená částka: podnik | lide | smena; jak se dělí mezi lidi: rovne | castky.
    await ddl(sql`ALTER TABLE penalties ADD COLUMN IF NOT EXISTS zaskok_komu TEXT NOT NULL DEFAULT 'podnik'`);
    await ddl(sql`ALTER TABLE penalties ADD COLUMN IF NOT EXISTS zaskok_zpusob TEXT`);
    // Úpravy mzdy z dávky (hromadná odměna); zdroje 'nahrada', 'srazka', 'zaskok' nesou source_ref
    // (srážka / převod) — index pro přepočet po zrušení nebo souhlasu.
    await ddl(sql`ALTER TABLE wage_adjustments ADD COLUMN IF NOT EXISTS batch_id INTEGER`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS wage_adjustments_source ON wage_adjustments (team_id, source, source_ref)`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS pay_batches (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        text TEXT,
        count INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // wage_deductions: srážka z výplaty k trestu — kind nahrada (náhrada škody, § 250 a násl. ZP, s údaji
    // o škodě a stropem 4,5× průměru) | srazka (přímá srážka). status ceka (čeká na souhlas zaměstnance —
    // u HPP/DPP/DPČ a neznámé smlouvy) | uplatneno | nesouhlas | zruseno. Uplatněná srážka se rozloží do
    // `installments` výplat od `apply_from` jako wage_adjustments (source = kind, source_ref = id).
    // Souhlas (dohoda o srážkách ze mzdy, § 146 písm. b) se ukládá i do `consents` (consent_id).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS wage_deductions (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        penalty_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        amount INTEGER NOT NULL,
        installments INTEGER NOT NULL DEFAULT 1,
        reason TEXT NOT NULL,
        day TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ceka',
        needs_consent BOOLEAN NOT NULL DEFAULT TRUE,
        contract_type TEXT,
        damage_amount INTEGER,
        damage_kind TEXT,
        fault TEXT,
        liability_agreement BOOLEAN NOT NULL DEFAULT FALSE,
        liability_agreement_date TEXT,
        avg_earnings INTEGER,
        cap INTEGER,
        cap_warning TEXT,
        apply_from TEXT,
        consent_text TEXT,
        consent_version TEXT,
        consent_at TIMESTAMP,
        consent_id INTEGER,
        refused_at TIMESTAMP,
        refuse_note TEXT,
        cancelled_by INTEGER,
        cancelled_at TIMESTAMP,
        cancel_note TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS wage_deductions_penalty ON wage_deductions (team_id, penalty_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS wage_deductions_user ON wage_deductions (team_id, user_id, status)`);
    // penalty_transfers: záskok — komu přejde stržená částka trestu (plánovaný podíl `amount` ze základu
    // `base` = krácení + srážky v době zápisu). Skutečně přešlé peníze jsou wage_adjustments source 'zaskok',
    // source_ref = id převodu (poměrně ke strženým kusům; ze srážky čekající na souhlas až s ní).
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS penalty_transfers (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        penalty_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        amount INTEGER NOT NULL,
        base INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'plati',
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS penalty_transfers_penalty ON penalty_transfers (team_id, penalty_id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS penalty_transfers_user ON penalty_transfers (team_id, user_id)`);
    // ---- konec Tresty ----

    // ---- Volitelné úkoly za body (kolo 11): nabídka navíc s opakováním, kapacitou a záborem ----
    // extra_offers: kdy se dá vzít (recurrence kdykoli | jednou | denne | dny | tydne | mesicne |
    // interval, rec_days 1–7, rec_interval N dní od valid_from), kolik lidí v termínu (capacity),
    // fotka povinná, komu je určená (target_users prázdné = všem).
    await ddl(sql`ALTER TABLE extra_offers ADD COLUMN IF NOT EXISTS recurrence TEXT NOT NULL DEFAULT 'kdykoli'`);
    await ddl(sql`ALTER TABLE extra_offers ADD COLUMN IF NOT EXISTS rec_days INTEGER[]`);
    await ddl(sql`ALTER TABLE extra_offers ADD COLUMN IF NOT EXISTS rec_interval INTEGER`);
    await ddl(sql`ALTER TABLE extra_offers ADD COLUMN IF NOT EXISTS capacity INTEGER`);
    await ddl(sql`ALTER TABLE extra_offers ADD COLUMN IF NOT EXISTS require_photo BOOLEAN NOT NULL DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE extra_offers ADD COLUMN IF NOT EXISTS target_users INTEGER[]`);
    // extra_claims: „Beru si" — člověk si úkol v termínu zabral (ať se nedělá dvakrát);
    // po zápisu hotovo s odkazem na zápis, „Vrátit" ho uvolní.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS extra_claims (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        offer_id INTEGER NOT NULL,
        termin TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'vzato',
        work_id INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (offer_id, termin, user_id)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS extra_claims_team_offer ON extra_claims (team_id, offer_id, termin)`);
    // ---- konec Volitelné úkoly ----

    // ---- Párování účtu (spuštění, balík Q): kartička naskenovaná u kasy čeká na zaplacený účet ze Storyous ----
    // Stejné příkazy jsou v lib/vernostZUctu.ts (zajistiParovani, lazy při prvním použití).
    // stav: ceka | paruji (zábor běhu) | sparovano | propadlo (po 6 h) | zruseno; desk_id = stůl v pokladně;
    // waiter_name = jméno obsluhy, podle kterého se hledá číšník účtu; total/points/credit = co se připsalo.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_bill_claims (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        staff_id INTEGER,
        waiter_name TEXT,
        desk_id TEXT,
        scanned_at TIMESTAMP NOT NULL DEFAULT NOW(),
        stav TEXT NOT NULL DEFAULT 'ceka',
        bill_id TEXT,
        total INTEGER NOT NULL DEFAULT 0,
        points INTEGER NOT NULL DEFAULT 0,
        credit INTEGER NOT NULL DEFAULT 0,
        matched_by TEXT,
        matched_at TIMESTAMP,
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_bill_claims_team_stav ON client_bill_claims (team_id, stav, scanned_at)`);
    // Komu účet patří, když ho věrnost spárovala s kartičkou (ručně, sama, nebo později přes Loyalty API).
    await ddl(sql`ALTER TABLE pos_bills ADD COLUMN IF NOT EXISTS customer_id INTEGER`);
    // ---- konec Párování účtu ----

    // ---- Bezpečnost účtů (spuštění, balík S) ----
    // Verze relace: změna/obnovení hesla ji zvýší a starší tokeny se odhlásí
    // (lib/authVerze). Výchozí 0 pro všechny = nasazení nikoho neodhlásí.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0`);
    // PIN tabletu: délka (nové PINy 6 číslic, vedení vidí doporučení u kratších).
    // Otisk délku neprozradí; zapíše se při nastavení a po prvním správném zadání.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_delka SMALLINT`);
    await ddl(sql`UPDATE users SET pin_delka = length(pin) WHERE pin IS NOT NULL AND pin <> '' AND pin_delka IS NULL`);
    // Jednorázový úklid: čitelný PIN pryč všude, kde už je otisk (idempotentní).
    await ddl(sql`UPDATE users SET pin = NULL WHERE pin IS NOT NULL AND pin_hash IS NOT NULL AND pin_hash <> ''`);
    // Zbylé čitelné PINy (nikdo je od převodu nezadal) se zahašují po dávkách,
    // ať migrace nepočítá bcrypt pro stovky lidí najednou; další běh vezme další.
    try {
      const cisteP = await sql`SELECT id, pin FROM users WHERE pin IS NOT NULL AND pin <> '' AND (pin_hash IS NULL OR pin_hash = '') LIMIT 50` as { id: number; pin: string }[];
      for (const r of cisteP) {
        await ddl(sql`UPDATE users SET pin_hash = ${await bcryptPin.hash(String(r.pin), 10)}, pin = NULL WHERE id = ${r.id} AND pin = ${r.pin}`);
      }
    } catch (e) { migFails.push(`pin: ${String((e as any)?.message ?? e).slice(0, 100)}`); }
    // Ověření e-mailu vedení: jen záznam a banner, nic neblokuje (lib/overeniEmailu).
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS email_verifications (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        email TEXT NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        used_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS email_verifications_user ON email_verifications (user_id)`);
    // ---- konec Bezpečnost účtů ----
    // ---- GDPR a DSA pro hosty, retence (spuštění, balík G) ----
    // Souhlasy hosta po podnicích (lib/consents.ts): tabulka se JEN doplňuje, platí poslední řádek
    // pro (uživatel, podnik, typ); team_id NULL = platforma. Stejný příkaz dělá lazy lib/consentsDb.ts.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS consents (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        team_id INTEGER,
        typ TEXT NOT NULL,
        stav TEXT NOT NULL,
        verze TEXT,
        zneni TEXT,
        kanal TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS consents_user ON consents (user_id, team_id, typ, id)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS consents_team ON consents (team_id, typ, user_id)`);
    // DSA čl. 16: oznámení z veřejného formuláře /nahlasit i bez účtu (reporter_id smí chybět),
    // s kontaktem oznamovatele, odkazem na obsah a časem prohlášení o dobré víře; oduvodneni_at = kdy
    // odešlo rozhodnutí / odůvodnění (čl. 16 odst. 5, čl. 17).
    await ddl(sql`ALTER TABLE content_reports ALTER COLUMN reporter_id DROP NOT NULL`);
    await ddl(sql`ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS source TEXT`);
    await ddl(sql`ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS reporter_name TEXT`);
    await ddl(sql`ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS reporter_email TEXT`);
    await ddl(sql`ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS content_url TEXT`);
    await ddl(sql`ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS declaration_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS oduvodneni_at TIMESTAMP`);
    // Retence (lib/retence.ts): kdy šlo hostovi upozornění před anonymizací a kdy klikl „Ponechat účet“.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS retence_upozorneno_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS retence_ponechat_at TIMESTAMP`);
    // Retence podniků (lib/retence.ts rozhodniPodnik): kdy byl člověk naposledy v aplikaci (lib/naposledy.ts)
    // a kdy vlastník a správci předplatného dostali upozornění 30 a 7 dní před smazáním zrušeného podniku.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS naposledy_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS retence_upozorneno30_at TIMESTAMP`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS retence_upozorneno7_at TIMESTAMP`);
    // Souhrny běhů retence (náhled i ostré): jen počty a id, žádné osobní údaje. Správa platformy → Retence.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS retence_behy (
        id SERIAL PRIMARY KEY,
        rezim TEXT NOT NULL,
        souhrn JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    // Jednorázový převod dřívějšího globálního souhlasu s novinkami na souhlasy po podnicích (idempotentní).
    try { const n = await prevodSouhlasu(); if (n) console.log('init: převedeno souhlasů s novinkami', n); } catch { /* nesmí shodit migrace */ }
    // ---- konec GDPR a DSA ----

    // ---- Kolo 91 (body-R): způsob počítání bodů, denní strop, ruční přednost, přepočet zpětně ----
    // srazka = srážková část automatického řádku (≤ 0) — denní strop ji odečte vždy (lib/bodyRezim).
    // rucne = body k položce zadalo vedení (PATCH /api/shift-reviews) — přepočet ani strop se jich netýkají.
    await ddl(sql`ALTER TABLE shift_review_items ADD COLUMN IF NOT EXISTS srazka INTEGER`);
    await ddl(sql`ALTER TABLE shift_review_items ADD COLUMN IF NOT EXISTS rucne BOOLEAN DEFAULT FALSE`);
    // Ruční hodnocení směny nahrazuje automatické body dne (TRUE) / přičítá se k nim (FALSE).
    // Starší hodnocení mají NULL = přičítají se jako dřív (nasazení nemění historii).
    await ddl(sql`ALTER TABLE shift_reviews ADD COLUMN IF NOT EXISTS nahradit_auto BOOLEAN`);
    // Přepsání způsobu počítání u položky: { rezim, bonus, zaklad } (null = dědí z podniku).
    await ddl(sql`ALTER TABLE procedures ADD COLUMN IF NOT EXISTS body_rezim JSONB`);
    await ddl(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS body_rezim JSONB`);
    // Přepočty zpětně: kdo, co, podle jakého pravidla, předchozí nastavení a staré hodnoty
    // řádků (radky: [{ id, p, s, n, novy }]) — ať jde poslední přepočet vrátit.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS body_prepocty (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        kdo INTEGER,
        rozsah JSONB NOT NULL DEFAULT '{}'::jsonb,
        pravidla JSONB NOT NULL DEFAULT '{}'::jsonb,
        predchozi JSONB NOT NULL DEFAULT '{}'::jsonb,
        radky JSONB NOT NULL DEFAULT '[]'::jsonb,
        souhrn JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT NOW(),
        vraceno_at TIMESTAMP,
        vratil INTEGER
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS body_prepocty_team ON body_prepocty (team_id, id)`);
    // ---- konec kola 91 ----

    // ---- Hodnocení směny jako celku (lib/hodnoceniSmeny.ts) ----
    // Směna = den + skupina se stejným začátkem a koncem v rozvrhu (smena_klic 'HH:MM-HH:MM'), nebo celý den ('den').
    // Hvězdy, co bylo dobře, co příště jinak (kritika), štítky {id: 'plus'|'minus'}, k nápravě, fotka. osadka = id lidí,
    // kterým se hodnocení ukáže; videli = kdo z nich ho potvrdil („Beru na vědomí"). Body po lidech jsou ruční řádky
    // shift_review_items (kind 'smena', ref_id = id) — body, ne peníze; nic tady nekrátí mzdu.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS smeny_hodnoceni (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        work_date TEXT NOT NULL,
        smena_klic TEXT NOT NULL DEFAULT 'den',
        nazev TEXT,
        cas_od TEXT,
        cas_do TEXT,
        hvezdy INTEGER NOT NULL DEFAULT 0,
        dobre TEXT,
        kritika TEXT,
        stitky JSONB NOT NULL DEFAULT '{}'::jsonb,
        k_naprave BOOLEAN NOT NULL DEFAULT FALSE,
        foto TEXT,
        osadka JSONB NOT NULL DEFAULT '[]'::jsonb,
        videli JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (team_id, work_date, smena_klic)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS smeny_hodnoceni_den ON smeny_hodnoceni (team_id, work_date)`);
    // Pravidlo „po uzávěrce připomenout ohodnocení směny" — vypnuté výchozí, zapíná vedení v okně hodnocení.
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS smena_hodnoceni_pripominat BOOLEAN DEFAULT FALSE`);
    // ---- konec hodnocení směny ----

    // ---- Host (přestavba Managero client): záměr hosta u kasy, živá odezva, schránka ----
    // Stejné příkazy jsou v lib/klient/schema.ts (lazy při prvním použití). Kontrakt se čtečkou:
    // docs v …/klient/kontrakt-ctecka.md; host si přibalí připravenou odměnu (claim) k příštímu
    // načtení v podniku, čtečka ji ukáže jako hlavní akci a uplatní. Jeden záměr na hosta a podnik.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_host_zamery (
        customer_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        claim_id INTEGER NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMP NOT NULL,
        PRIMARY KEY (customer_id, team_id)
      )`);
    // Živá odezva u kasy a schránka hosta čtou deníky podle hosta a času (napříč podniky).
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_ledger_customer_time ON client_loyalty_ledger (customer_id, created_at DESC)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_coupon_claims_customer_redeemed ON client_coupon_claims (customer_id, redeemed_at)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_stamp_events_customer_time ON client_stamp_events (customer_id, created_at DESC)`);
    // Schránka (Aktivita): kdy host naposledy otevřel schránku — z toho odznak nepřečtených v doku.
    await ddl(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS host_aktivita_videno TIMESTAMP`);
    // Telefon podniku pro akci „Zavolat“ na stránce podniku (vyplňuje správa ve Stránce a vzhledu).
    await ddl(sql`ALTER TABLE client_profiles ADD COLUMN IF NOT EXISTS phone TEXT`);
    // Přihlášení hosta kódem z e-mailu (lib/klient/prihlaseniKodem.ts): v databázi jen otisk kódu.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS client_login_kody (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL,
        hash TEXT NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        pokusy INTEGER NOT NULL DEFAULT 0,
        used_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS client_login_kody_email ON client_login_kody (email, created_at DESC)`);
    // ---- konec Host ----

    // ---- Pro účetní (export podkladů, podepsaný odkaz, měsíční e-mail) ----
    // Účetní podniku: kam chodí podklady, jestli automaticky 3. den v měsíci a jestli s výplatami.
    // accountant_link_ver: verze podepsaných odkazů — zvýšení zneplatní všechny vydané (lib/ucetniOdkaz).
    // accountant_last_sent: „RRRR-MM", za který měsíc automat naposledy poslal (idempotence cronu).
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS accountant_email TEXT`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS accountant_auto BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS accountant_payroll BOOLEAN DEFAULT FALSE`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS accountant_link_ver INTEGER DEFAULT 1`);
    await ddl(sql`ALTER TABLE teams ADD COLUMN IF NOT EXISTS accountant_last_sent TEXT`);
    // Příjemka: číslo dodacího listu / faktury a fotky dokladu (pole adres /api/upload/<id>, nejvýš 4).
    await ddl(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS doc_number TEXT`);
    await ddl(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS doc_photos JSONB`);
    // Řádky objednávky (indexy), které se při příjmu nepodařilo přičíst do skladu a čekají na doplnění.
    await ddl(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS restock_pending JSONB`);


    // ---- EET 2.0 (zákon 180/2026 Sb.): certifikát pokladny a fronta tržeb k odeslání (lib/eet2) ----
    // p12 a heslo jsou zašifrované přes lib/secretBox; prostredi se pozná z certifikátu při nahrání.
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS eet_certificates (
        team_id INTEGER PRIMARY KEY,
        p12 BYTEA NOT NULL,
        password TEXT NOT NULL,
        eic TEXT,
        valid_to TIMESTAMPTZ NOT NULL,
        prostredi TEXT NOT NULL DEFAULT 'playground',
        uploaded_by INTEGER,
        uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
    await ddl(sql`
      CREATE TABLE IF NOT EXISTS eet_records (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL,
        bill_ref TEXT NOT NULL,
        eic TEXT,
        provozovna TEXT,
        pokladna TEXT,
        porad_cis TEXT NOT NULL,
        dat_trzby TIMESTAMPTZ NOT NULL,
        celk_trzba NUMERIC(12,2) NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending',
        pok TEXT,
        tries INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        first_sent_at TIMESTAMPTZ,
        next_try_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (team_id, bill_ref)
      )`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS eet_records_due ON eet_records (state, next_try_at)`);
    await ddl(sql`CREATE INDEX IF NOT EXISTS eet_records_team_state ON eet_records (team_id, state)`);

    // Kroky migrace, které selhaly (a byly zachyceny), ať se to pozná zvenku
    // místo tichého „ok". Prázdné pole = celé schéma prošlo.
    if (migFails.length) console.error('init: kroků selhalo', migFails.length, migFails);
    // Úspěšná noční migrace dřív nezapsala nic — z logu nešlo poznat, jestli vůbec běžela.
    else if (zCronu) zapisBehCronu('init', { ok: true, migFails: 0 });

    // Which build actually ran the migrations. `ok: true` alone is ambiguous —
    // an older deployment still answering during a rollout returns it too, and
    // then the new columns silently never get created.
    return NextResponse.json({
      ok: true,
      migrated: true,
      message: 'Databáze inicializována — všechny tabulky připraveny.',
      commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
      deployment: process.env.VERCEL_DEPLOYMENT_ID ?? null,
      // Počet selhaných kroků vidí každý, kdo migraci spustil. Podrobnosti
      // (hlášky Postgresu, názvy indexů a omezení, jméno databáze) jen cron —
      // vedení kteréhokoli podniku je dřív dostávalo do prohlížeče.
      migFails: migFails.length,
      ...(zCronu ? { closingIndex, closingIndexes, closingConstraints, birthdays, propadleBody, propadlyKredit, poklesyUrovni, reactivations, automatizace, migFailDetail: migFails.slice(0, 10) } : {}),
    });
  } catch (error) {
    console.error('Init error:', error);
    // Hlášky Postgresu prozrazují názvy tabulek a sloupců — ven jde jen fakt,
    // že migrace selhala. Podrobnost je v serverovém logu.
    return NextResponse.json({
      ok: false,
      error: 'Migrace se nezdařila. Podrobnosti jsou v logu serveru.',
      commit: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
    }, { status: 500 });
  }
}

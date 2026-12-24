// Terminál: nastavení podniku (terminal.nastavit).
//   GET
//   PUT { posMode?, payIban?, payAccountName?, vatPayer?, cashRounding?, receiptFooter?, terminalBoardId?,
//         eetEnabled?, eetProvozovna?, eetPokladna?, payMethods?, receiptWidth?, bonPrint? }
// receiptWidth: '80' | '58' | 'a5' | 'a4' — šířka papíru pro tisk účtenek a bonů (výchozí 80 mm); bonPrint: po odeslání objednávky nabídnout tisk bonu.
// payMethods (F7): [{ key: 'cash'|'qr'|'voucher'|'transfer'|'other', label?, enabled }] — zapnuté způsoby platby a jejich vlastní názvy (hotově je zapnuté vždy).
// posMode: 'terminal' | 'partner' | 'none' | 'auto' — zdroj tržeb je výlučný (tržby se nikdy nepočítají dvakrát).
// payIban přijme IBAN i české číslo účtu („19-2000145399/0800"), uloží IBAN.
import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { zdrojTrzeb, POS_MODY, rozhodniZdroj } from '@/lib/zdrojTrzeb';
import { smiPrepnoutZdroj } from '@/lib/terminalPravidla';
import { ibanZVstupu } from '@/lib/spayd';
import { ZAOKROUHLENI, normalizujMetody } from '@/lib/terminalUcet';
import { nastaveniTerminalu } from '@/lib/terminalUctyDb';
import { menuProTerminal, zrcadliKatalog } from '@/lib/terminalKatalog';
import { teloJson } from '@/lib/terminalRoute';
import { SIRKY_TISKU } from '@/lib/terminalTisk';
import { audit } from '@/lib/audit';

export const dynamic = 'force-dynamic';
const sql = neon(process.env.DATABASE_URL!);

async function tvar(teamId: number) {
  const n = await nastaveniTerminalu(teamId);
  const [t] = await sql`SELECT terminal_board_id FROM teams WHERE id = ${teamId}` as any[];
  const board = await menuProTerminal(teamId);
  const [pc] = await sql`SELECT 1 AS x FROM pos_connections WHERE team_id = ${teamId}` as any[];
  return {
    posMode: n.posMode, zdroj: await zdrojTrzeb(teamId), partnerConnected: !!pc,
    payIban: n.payIban, payAccountName: n.payAccountName, vatPayer: n.vatPayer, cashRounding: n.cashRounding,
    receiptFooter: n.receiptFooter, eetEnabled: n.eetEnabled, eetProvozovna: n.eetProvozovna, eetPokladna: n.eetPokladna,
    terminalBoardId: t?.terminal_board_id != null ? Number(t.terminal_board_id) : null, effectiveBoard: board,
    ico: n.ico, dic: n.dic, payMethods: n.payMethods, receiptWidth: n.receiptWidth, bonPrint: n.bonPrint,
  };
}

export async function GET() {
  const c = await pozaduj('terminal.nastavit');
  if (jeOdpoved(c)) return c;
  return NextResponse.json({ settings: await tvar(c.teamId) });
}

const kratky = (v: unknown, max: number): string | null => { const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max); return t || null; };

export async function PUT(req: Request) {
  const c = await pozaduj('terminal.nastavit');
  if (jeOdpoved(c)) return c;
  const tarif = await pozadujTarif(c.teamId, 'pro');
  if (tarif) return tarif;
  const b = await teloJson(req);
  const id = c.teamId;
  const ma = (k: string) => Object.prototype.hasOwnProperty.call(b, k);

  if (ma('posMode')) {
    if (!POS_MODY.includes(b.posMode)) return NextResponse.json({ error: 'Neznámý zdroj tržeb.' }, { status: 400 });
    // Zdroj tržeb se nepřepne, dokud jsou v Terminálu otevřené účty (po přepnutí by nešly zaplatit ani stornovat).
    const [pc] = await sql`SELECT 1 AS x FROM pos_connections WHERE team_id = ${id}` as any[];
    const zdrojTed = await zdrojTrzeb(id);
    const zdrojPo = rozhodniZdroj(b.posMode, !!pc);
    const [otev] = await sql`SELECT COUNT(*)::int AS n FROM terminal_bills WHERE team_id = ${id} AND status = 'open'` as any[];
    const smi = smiPrepnoutZdroj(zdrojTed, zdrojPo, Number(otev?.n) || 0);
    if (!smi.ok) return NextResponse.json({ error: smi.error, code: 'open_bills' }, { status: 409 });
    await sql`UPDATE teams SET pos_mode = ${b.posMode} WHERE id = ${id}`;
    // Okno Terminálu: od přepnutí na Terminál do přepnutí pryč se účtenky pokladny partnera do zrcadla nepřebírají.
    try {
      if (zdrojPo === 'terminal' && zdrojTed !== 'terminal') await sql`UPDATE teams SET terminal_from = NOW(), terminal_to = NULL WHERE id = ${id}`;
      else if (zdrojPo !== 'terminal' && zdrojTed === 'terminal') await sql`UPDATE teams SET terminal_to = NOW() WHERE id = ${id}`;
    } catch { /* před migrací sloupce nejsou */ }
  }
  if (ma('payIban')) {
    const raw = String(b.payIban ?? '').trim();
    const iban = raw ? ibanZVstupu(raw) : null;
    if (raw && !iban) return NextResponse.json({ error: 'Číslo účtu nebo IBAN není platné.' }, { status: 400 });
    await sql`UPDATE teams SET pay_iban = ${iban} WHERE id = ${id}`;
  }
  if (ma('payAccountName')) await sql`UPDATE teams SET pay_account_name = ${kratky(b.payAccountName, 35)} WHERE id = ${id}`;
  if (ma('vatPayer')) await sql`UPDATE teams SET vat_payer = ${b.vatPayer === true} WHERE id = ${id}`;
  if (ma('receiptFooter')) await sql`UPDATE teams SET receipt_footer = ${kratky(b.receiptFooter, 300)} WHERE id = ${id}`;
  if (ma('receiptWidth') || ma('bonPrint')) {
    if (ma('receiptWidth') && !(SIRKY_TISKU as readonly string[]).includes(String(b.receiptWidth))) return NextResponse.json({ error: 'Neznámá šířka papíru.' }, { status: 400 });
    try {
      if (ma('receiptWidth')) await sql`UPDATE teams SET receipt_width = ${String(b.receiptWidth)} WHERE id = ${id}`;
      if (ma('bonPrint')) await sql`UPDATE teams SET terminal_bon_print = ${b.bonPrint === true} WHERE id = ${id}`;
    } catch {
      return NextResponse.json({ error: 'Nastavení tisku se nepodařilo uložit. Zkus to znovu.' }, { status: 500 });
    }
    await audit(id, c.meId, 'terminal.tisk_nastaveni', 'terminal', null, [ma('receiptWidth') ? `papír ${String(b.receiptWidth)}` : '', ma('bonPrint') ? `tisk bonu po odeslání: ${b.bonPrint === true ? 'ano' : 'ne'}` : ''].filter(Boolean).join(', '));
  }
  if (ma('cashRounding')) {
    if (!ZAOKROUHLENI.includes(b.cashRounding)) return NextResponse.json({ error: 'Neznámé zaokrouhlování.' }, { status: 400 });
    await sql`UPDATE teams SET cash_rounding = ${b.cashRounding} WHERE id = ${id}`;
  }
  if (ma('payMethods')) {
    if (!Array.isArray(b.payMethods)) return NextResponse.json({ error: 'Způsoby platby musí být seznam.' }, { status: 400 });
    await sql`UPDATE teams SET terminal_pay_methods = ${JSON.stringify(normalizujMetody(b.payMethods))}::jsonb WHERE id = ${id}`;
  }
  if (ma('terminalBoardId')) {
    const bid = b.terminalBoardId == null || b.terminalBoardId === '' ? null : Number(b.terminalBoardId);
    if (bid != null) {
      const [ok] = Number.isInteger(bid) ? await sql`SELECT id FROM menu_boards WHERE id = ${bid} AND team_id = ${id}` as any[] : [];
      if (!ok) return NextResponse.json({ error: 'Menu nenalezeno' }, { status: 404 });
    }
    await sql`UPDATE teams SET terminal_board_id = ${bid} WHERE id = ${id}`;
  }
  if (ma('eetEnabled')) await sql`UPDATE teams SET eet_enabled = ${b.eetEnabled === true} WHERE id = ${id}`;
  if (ma('eetProvozovna')) await sql`UPDATE teams SET eet_provozovna = ${kratky(b.eetProvozovna, 20)} WHERE id = ${id}`;
  let varovani: string | null = null;
  if (ma('eetPokladna')) {
    // ID pokladny je jen štítek zprávy do EET; číselná řada účtenek je na něm nezávislá (registrCisel), takže jde změnit kdykoli.
    const nova = kratky(b.eetPokladna, 20);
    const [t] = await sql`SELECT eet_pokladna FROM teams WHERE id = ${id}` as any[];
    if ((t?.eet_pokladna ?? null) !== nova && t?.eet_pokladna) {
      try {
        const [odeslane] = await sql`SELECT 1 AS x FROM eet_records WHERE team_id = ${id} AND state = 'sent' LIMIT 1` as any[];
        if (odeslane) varovani = 'ID pokladny je změněné, ale tržby už odeslané do EET šly pod původním ID. Další tržby půjdou pod novým.';
      } catch { /* tabulka před migrací */ }
    }
    await sql`UPDATE teams SET eet_pokladna = ${nova} WHERE id = ${id}`;
  }

  // Zapnutý Terminál (nebo jiné menu) → nativní produkty do pos_products, ať fungují receptury a marže.
  if ((ma('posMode') || ma('terminalBoardId')) && (await zdrojTrzeb(id)) === 'terminal') {
    try { await zrcadliKatalog(id); } catch { /* dorovná se při načtení katalogu */ }
  }
  return NextResponse.json({ settings: await tvar(id), ...(varovani ? { warning: varovani } : {}) });
}

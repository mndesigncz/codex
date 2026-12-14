// Terminál: nastavení podniku (terminal.nastavit).
//   GET
//   PUT { posMode?, payIban?, payAccountName?, vatPayer?, cashRounding?, receiptFooter?, terminalBoardId?,
//         eetEnabled?, eetProvozovna?, eetPokladna? }
// posMode: 'terminal' | 'partner' | 'none' | 'auto' — zdroj tržeb je výlučný (tržby se nikdy nepočítají dvakrát).
// payIban přijme IBAN i české číslo účtu („19-2000145399/0800"), uloží IBAN.
import { NextResponse } from 'next/server';
import { neon } from '@neondatabase/serverless';
import { pozaduj, jeOdpoved } from '@/lib/opravneniDb';
import { pozadujTarif } from '@/lib/tarifServer';
import { zdrojTrzeb, POS_MODY } from '@/lib/zdrojTrzeb';
import { ibanZVstupu } from '@/lib/spayd';
import { ZAOKROUHLENI } from '@/lib/terminalUcet';
import { nastaveniTerminalu } from '@/lib/terminalUctyDb';
import { menuProTerminal, zrcadliKatalog } from '@/lib/terminalKatalog';
import { teloJson } from '@/lib/terminalRoute';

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
    ico: n.ico, dic: n.dic,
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
    await sql`UPDATE teams SET pos_mode = ${b.posMode} WHERE id = ${id}`;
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
  if (ma('cashRounding')) {
    if (!ZAOKROUHLENI.includes(b.cashRounding)) return NextResponse.json({ error: 'Neznámé zaokrouhlování.' }, { status: 400 });
    await sql`UPDATE teams SET cash_rounding = ${b.cashRounding} WHERE id = ${id}`;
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
  if (ma('eetPokladna')) await sql`UPDATE teams SET eet_pokladna = ${kratky(b.eetPokladna, 20)} WHERE id = ${id}`;

  // Zapnutý Terminál (nebo jiné menu) → nativní produkty do pos_products, ať fungují receptury a marže.
  if ((ma('posMode') || ma('terminalBoardId')) && (await zdrojTrzeb(id)) === 'terminal') {
    try { await zrcadliKatalog(id); } catch { /* dorovná se při načtení katalogu */ }
  }
  return NextResponse.json({ settings: await tvar(id) });
}

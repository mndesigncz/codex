# Terminál — vlastní pokladna Managera (specifikace v1)

Zadání (Martin, 2026-12-14): náhrada rozbitého terminálu v Pangee. Toky a rychlost obsluhy jako
gastro POS typu Storyous (stoly → účet → kategorie a dlaždice → zaplatit), vizuální jazyk Managera
(DESIGN.md, kiosk pravidla: nic pod 14 px, terč ≥ 44 px). **Bez karet.** Platba **hotově** nebo
**QR Platbou** (SPAYD). Menu = jeden zdroj pravdy (menu z klientské sekce), editovatelné.

Rozhodnutí Martina:
- **Zdroj tržeb je přepínač v nastavení podniku**: `Integrovaný terminál (Managero)` /
  `Pokladna partnera` → výběr partnera (dnes Storyous) / `Žádná`. Výlučné — tržby se nikdy
  nepočítají dvakrát. Při režimu Terminál se Storyous synchronizace účtů pro podnik nespouští.
- Pangea je **neplátce DPH**; **EET 2.0** (zák. 180/2026 Sb., od 1. 1. 2027) se posílá z Terminálu
  (fáze 2, viz níž; v1 připraví data: DIČ, provozovna, pokladna, souvislé pořadové číslo).
- Položky mají **varianty (velikosti) i příplatky (modifikátory)** + poznámku.
- Účtenky **bez tisku**: na tabletu + QR odkaz / e-mail hostovi.

## Datový model (DDL v `app/api/init/route.ts`, mimo DO bloky, `IF NOT EXISTS`)

`teams` (ALTER):
- `pos_mode TEXT NOT NULL DEFAULT 'auto'` — `'terminal' | 'partner' | 'none' | 'auto'`
  (`auto` = dnešní chování: partner, když existuje `pos_connections`, jinak none).
- `pay_iban TEXT`, `pay_account_name TEXT` (RN v SPAYD), `vat_payer BOOLEAN NOT NULL DEFAULT FALSE`,
  `receipt_footer TEXT`, `eet_enabled BOOLEAN NOT NULL DEFAULT FALSE`, `eet_provozovna TEXT`,
  `eet_pokladna TEXT`, `terminal_board_id INTEGER` (které menu Terminál prodává; null = menu klientské
  sekce `client_profiles.menu_slug`, jinak první board podniku).

Menu (rozšíření, menu zůstává zdrojem pravdy):
- `menu_items` ALTER: `vat_rate NUMERIC(5,2)` (null = podle podniku), `on_terminal BOOLEAN NOT NULL
  DEFAULT TRUE`, `on_menu BOOLEAN NOT NULL DEFAULT TRUE` (skrýt z hostovského menu, prodávat jen na
  terminálu), `color TEXT` (barva dlaždice z palety tokenů, volitelné).
- `menu_item_variants (id SERIAL PK, team_id, item_id → menu_items ON DELETE CASCADE, name, price
  NUMERIC(12,2), position INT, pos_product_id TEXT)` — velikosti; když položka varianty má, cena
  položky je „od“.
- `menu_modifier_groups (id, team_id, board_id, name, min_sel INT DEFAULT 0, max_sel INT DEFAULT 1,
  position, i18n JSONB)`, `menu_modifiers (id, team_id, group_id CASCADE, name, price NUMERIC(12,2)
  DEFAULT 0, position)`, `menu_item_modifier_groups (team_id, item_id, group_id, PK(item_id,group_id))`.

Účty:
- `terminal_bills (id SERIAL, team_id, uid UUID UNIQUE` (z tabletu, idempotence offline)`, table_id
  INT NULL, name TEXT` (rychlý účet / jméno hosta)`, status TEXT 'open'|'paid'|'void', opened_by,
  opened_at, paid_at, paid_by, number INT` (souvislé pořadí per podnik a pokladna, přiděleno při
  zaplacení v transakci)`, method TEXT 'cash'|'qr'|'mixed', cash_amount, qr_amount, tendered,
  discount_pct, discount_amount, total, customer_id` (věrnost)`, receipt_token TEXT UNIQUE, note,
  split_from INT, eet_state TEXT, eet_payload JSONB, eet_code TEXT, eet_tries INT, eet_at)`.
- `terminal_bill_items (id SERIAL, team_id, bill_id, uid UUID UNIQUE, menu_item_id, variant_id,
  product_id TEXT` (stabilní id pro sklad: `m:<item>` nebo `m:<item>:v<variant>`)`, name, unit_price,
  qty NUMERIC, modifiers JSONB [{id,name,price}], note, vat_rate, discount_pct, status 'active'|'void',
  void_reason, void_by, void_at, added_by, added_at, sent_at, source TEXT 'terminal'|'guest')`.
- `terminal_counters (team_id, register TEXT, last_number INT, PK(team_id, register))`.
- `terminal_cash_moves (id, team_id, kind 'in'|'out', amount, note, by, at, closing_id)` — vklad/výběr.

## Zaplacení = zápis do zrcadla pokladny

Při zaplacení se v jedné transakci zapíše `pos_bills` (`bill_id='mgr-<id>'`, `day` podle časové
zóny podniku, `final_price`, `without_tax`, `tax_summaries` jen u plátce DPH, `cash`, `card=0`,
`other` = QR, `other_methods` `{qr: …}`, `tips`, `discount`, `items_synced=TRUE`, `order_provider=
'managero'`) a `pos_bill_items` (`product_id` = stabilní id). Díky tomu bez dalších změn fungují:
uzávěrka (prefill `/api/pos/summary`), živé tržby, přehledy, marže, export pro účetní, odpis skladu
(`runPosSync`) a věrnost (`pripisZUctu` s `billId`). Brány `getConnection` v těchto konzumentech se
rozšíří o helper `zdrojTrzeb(teamId)` → `'terminal' | 'partner' | 'none'` (lib/zdrojTrzeb.ts);
`mirrorCovers` pro terminal vrací pokrytí vždy.

Katalog pro sklad: při každé změně menu (a při startu) se nativní produkty zrcadlí do `pos_products`
(`product_id='m:…'`, `category` = sekce, `price`, `vat_rate`) → receptury, nenamapované produkty a
marže fungují stejně jako se Storyous.

Storyous synchronizace (`/api/pos/cron`, tick, webhook) se pro podnik s `pos_mode='terminal'`
přeskočí. Objednávka od stolu z Managero client (`client_orders`) při `pos_mode='terminal'` po
potvrzení obsluhou spadne na otevřený účet stolu (položky `source='guest'`, ceny z DB) místo
Storyous Delivery API.

## Toky (tablet, záložka „Terminál“ v kiosku)

1. **Stoly**: mapa podle půdorysu (`client_tables` x/y, FloorPlan) nebo seznam; stav stolu (volný /
   otevřený účet + částka + jak dlouho); „Rychlý účet“ bez stolu; seznam otevřených účtů.
2. **Účet**: vlevo kategorie (sekce menu), uprostřed dlaždice (název, cena, vyprodáno), hledání;
   vpravo účet (položky, množství ±, poznámka, příplatky, mezisoučet). Klep = +1; položka s variantou
   nebo povinným příplatkem otevře výběr. Dlouhý stisk dlaždice = rychlá úprava ceny / vyprodáno
   (oprávnění `menu.ceny` / `menu.vyprodano`).
3. **Akce účtu**: přesunout položky na jiný stůl/účet, rozdělit účet (vybrat položky → nový účet),
   sleva (% nebo částka, na položku i účet; oprávnění), storno položky s důvodem (oprávnění; po
   zaplacení jen vrácení), přejmenovat, přiřadit věrnostní kartu hosta (čtečka / QR).
4. **Zaplatit**: hotově (částka k úhradě, rychlé bankovky, zadáno → vrátit), QR Platba (velký QR,
   částka, VS = číslo účtenky, obsluha potvrdí „Zaplaceno“), kombinace hotově + QR. Dýško volitelně.
5. **Účtenka**: obrazovka s QR odkazem `/u/<token>` (veřejná stránka účtenky) a e-mail hostovi.
6. **Pokladna**: vklad / výběr hotovosti, přehled dne (hotově / QR / počet účtů) → uzávěrka (Kasa).

## Offline

Tablet drží stav otevřených účtů lokálně (IndexedDB nebo localStorage, vzor `lib/kioskOffline.ts`)
a každou operaci posílá s `uid` (idempotence na serveru). Při výpadku: přidávání položek, přesuny i
zaplacení hotově jdou dál a fronta se dorovná; QR platba offline funguje (QR se generuje na
klientovi). Pořadové číslo účtenky přidělí server při synchronizaci (offline účet ukazuje dočasné).

## Oprávnění (oblast Pokladna)

`terminal.prodavat` (otevřít účet, přidat položky, přijmout platbu), `terminal.storno`,
`terminal.sleva`, `terminal.presun` (přesun/rozdělení), `terminal.pokladna` (vklad/výběr),
`terminal.nastavit` (režim zdroje tržeb, IBAN, EET). Kiosk role a bílá listina tabletu:
prodavat, presun, pokladna; storno a sleva podle role podniku.

## EET 2.0 (fáze 2)

Po vydání certifikátu v DIS+ (MOJE daně) ho vedení nahraje v nastavení. Každé zaplacení vytvoří
záznam (DIČ, provozovna, pokladna, pořadové číslo, čas, částka), fronta s opakováním a alarmem
48 h. Technický popis: `docs/EET2.md` (doplní se z oficiálního popisu rozhraní).

## Budoucí kroky (návrh)

- Automatické párování QR plateb z banky (Fio API po 30 s podle VS a částky; potvrzení obsluhou zůstane).
- Tisk účtenek (Epson ePOS / Star WebPRNT) a bony na bar.

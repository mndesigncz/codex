// Team-aware money formatting. The app stores money as whole integer units
// (no cents), so we render with zero fraction digits by default.

export type CurrencyConfig = { currency: string; locale: string };

export const DEFAULT_CURRENCY: CurrencyConfig = { currency: 'CZK', locale: 'cs-CZ' };

// Currencies we offer in the settings picker. Symbol is informational only —
// Intl derives the real symbol from the currency code + locale.
export const CURRENCIES: { code: string; label: string; sample: string }[] = [
  { code: 'CZK', label: 'Koruna česká (Kč)', sample: '1 500 Kč' },
  { code: 'EUR', label: 'Euro (€)', sample: '1 500 €' },
  { code: 'USD', label: 'Dolar americký ($)', sample: '$1,500' },
  { code: 'GBP', label: 'Libra (£)', sample: '£1,500' },
  { code: 'PLN', label: 'Zlotý polský (zł)', sample: '1 500 zł' },
  { code: 'HUF', label: 'Forint maďarský (Ft)', sample: '1 500 Ft' },
  { code: 'CHF', label: 'Frank švýcarský (CHF)', sample: 'CHF 1 500' },
  { code: 'RON', label: 'Leu rumunský (lei)', sample: '1 500 lei' },
];

export const LOCALES: { code: string; label: string }[] = [
  { code: 'cs-CZ', label: 'Čeština (1 500,50)' },
  { code: 'sk-SK', label: 'Slovenština' },
  { code: 'en-US', label: 'English (US) — 1,500.50' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'de-DE', label: 'Deutsch — 1.500,50' },
  { code: 'pl-PL', label: 'Polski' },
];

/**
 * Z toho, co je uložené, udělá kód měny, se kterým umí pracovat `Intl`.
 *
 * Starší podniky mají v databázi uložený symbol („Kč"), ne kód („CZK") —
 * výchozí hodnoty se historicky rozešly mezi `app/api/init` a `lib/menu`.
 * `Intl.NumberFormat` na symbol vyhodí výjimku, takže bez tohohle by se
 * hostovská stránka propadla do nouzové větve a tiskla „120 Kč" bez
 * oddělovače tisíců.
 */
export function normalizeCurrency(currency?: string | null): string {
  const raw = String(currency ?? '').trim();
  if (!raw) return 'CZK';
  if (/^[A-Z]{3}$/.test(raw)) return raw;
  const bySymbol: Record<string, string> = {
    'Kč': 'CZK', 'kč': 'CZK', '€': 'EUR', '$': 'USD',
    '£': 'GBP', 'zł': 'PLN', 'Ft': 'HUF', 'lei': 'RON',
  };
  return bySymbol[raw] ?? raw.toUpperCase();
}

/**
 * Záporná částka má všude stejné znaménko: typografické minus „−" (U+2212).
 * `Intl` dává spojovník „-", ručně skládané řádky („−{money(x)}") minus —
 * vedle sebe pak stálo „-3 183 Kč" a „−12 350 Kč" (nález N28).
 */
export function sMinusem(text: string): string {
  return text.replace(/-(?=[^\d]*\d)/, '−');
}

export function formatMoney(n: number, currency = 'CZK', locale = 'cs-CZ', decimals = 0): string {
  const d = Math.max(0, Math.min(4, Math.trunc(decimals) || 0));
  const val = d > 0 ? (Number(n) || 0) : Math.round(Number(n) || 0);
  const code = normalizeCurrency(currency);
  try {
    return sMinusem(new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      maximumFractionDigits: d,
      minimumFractionDigits: d,
    }).format(val));
  } catch {
    // Unknown currency/locale — fall back to a plain grouped number + code.
    return sMinusem(`${val.toLocaleString(locale || 'cs-CZ', { maximumFractionDigits: d, minimumFractionDigits: d })} ${code}`);
  }
}

/**
 * Částka, která je menší než jednotka měny — typicky surovina v receptuře.
 *
 * Aplikace jinak počítá v celých jednotkách a `formatMoney` je na to
 * stavěné. Jenže dvanáct haléřů cukru zaokrouhlené na „0 Kč" v receptuře
 * neznamená nic zadarmo, znamená to chybu v marži. Tady se tedy desetinná
 * místa přidají — ale jen tam, kde bez nich číslo zmizí.
 */
export function formatCost(n: number, currency = 'CZK', locale = 'cs-CZ'): string {
  const v = Math.abs(Number(n) || 0);
  const d = v === 0 || v >= 10 ? 0 : v >= 1 ? 1 : 2;
  return formatMoney(n, currency, locale, d);
}

/**
 * Cena položky (menu, nákupní cena balení): celé jednotky bez desetinných
 * míst, ale s haléři tam, kde je cena má — 4,50 € se nesmí ukázat jako „5 €"
 * ani jako „4,5 €". `formatMoney` zaokrouhluje na celé, protože většina částek
 * v aplikaci jsou součty; ceny zadané člověkem se ale ukazují tak, jak byly
 * zadány.
 */
export function formatPrice(n: number, currency = 'CZK', locale = 'cs-CZ'): string {
  const halere = Math.round((Number(n) || 0) * 100);
  return formatMoney(halere / 100, currency, locale, halere % 100 !== 0 ? 2 : 0);
}

// A bound formatter factory for a given team config.
export function makeMoney(cfg: CurrencyConfig) {
  return (n: number) => formatMoney(n, cfg.currency, cfg.locale);
}

// The bare currency symbol (e.g. "Kč", "€", "$") for input adornments.
export function currencySymbol(currency = 'CZK', locale = 'cs-CZ'): string {
  const code = normalizeCurrency(currency);
  try {
    const parts = new Intl.NumberFormat(locale, { style: 'currency', currency: code, maximumFractionDigits: 0 }).formatToParts(0);
    return parts.find(p => p.type === 'currency')?.value ?? code;
  } catch {
    return code;
  }
}

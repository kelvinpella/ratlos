import type { DefaultCurrency } from '../config';

type PriceCurrency = 'TSh' | 'USD' | 'Kwacha';

type Pattern = {
  currency: PriceCurrency;
  regex: RegExp;
};

/**
 * Amount forms we accept:
 *   25000, 25,000, 25 000, 12.50
 * Ranges ("25,000 - 30,000") are captured as a second group so they stay intact.
 */
const AMOUNT = String.raw`(\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`;
const RANGE = String.raw`${AMOUNT}(?:\s*(?:-|–|—|to)\s*${AMOUNT})?`;

const SHILLING = String.raw`(?:t\s?sh|tsh|tzs|\bshs?\b|\bshilingi\b)`;
const DOLLAR = String.raw`(?:usd|us\$|\$|dollars?)`;
// A bare "K" only counts when it is not the tail of a word ("stock 5000").
const KWACHA = String.raw`(?:kwacha|mwk|zmw|(?<![A-Za-z])k)`;

function makePatterns(defaultCurrency: PriceCurrency): Pattern[] {
  return [
    // "TSh 25,000", "Tsh: 25,000", "TZS 25000"
    { currency: 'TSh', regex: new RegExp(String.raw`${SHILLING}\s*[:=]?\s*${RANGE}`, 'gi') },
    // "25,000 TSh", "25000/="
    { currency: 'TSh', regex: new RegExp(String.raw`${RANGE}\s*(?:${SHILLING}|\/=)`, 'gi') },
    // "Bei: 25,000", "Price 25000" – anchored bare amounts are local currency
    {
      currency: defaultCurrency,
      regex: new RegExp(
        String.raw`(?:bei|price|cost)\s*(?:ya|ni|:|=)?\s*${RANGE}`,
        'gi',
      ),
    },
    // "USD 12", "$ 12.50", "12 USD"
    { currency: 'USD', regex: new RegExp(String.raw`${DOLLAR}\s*${RANGE}`, 'gi') },
    { currency: 'USD', regex: new RegExp(String.raw`${RANGE}\s*(?:${DOLLAR})`, 'gi') },
    // "Kwacha 350", "MWK 350", "350 Kwacha", "K350"
    { currency: 'Kwacha', regex: new RegExp(String.raw`${KWACHA}\s*[:=]?\s*${RANGE}`, 'gi') },
    { currency: 'Kwacha', regex: new RegExp(String.raw`${RANGE}\s*(?:kwacha|mwk|zmw)`, 'gi') },
  ];
}

type Match = {
  index: number;
  currency: PriceCurrency;
  start: number;
  end?: number;
};

export function parseAmount(raw: string): number {
  return Number.parseFloat(raw.replace(/[,\s]/g, ''));
}

function money(value: number, currency: PriceCurrency): string {
  const formatter = new Intl.NumberFormat('en-US', {
    maximumFractionDigits: currency === 'USD' ? 2 : 0,
  });
  return formatter.format(value);
}

function render(match: Match): string {
  const start = money(match.start, match.currency);
  if (match.end === undefined) return `${match.currency} ${start}`;
  return `${match.currency} ${start} - ${money(match.end, match.currency)}`;
}

/**
 * Extracts every price-like amount from a joined supplier message.
 * Currency-anchored prices are always trusted; bare numbers only count when
 * adjacent to "bei"/"price"/"/=". Currencies are never converted.
 */
export function extractPrices(
  text: string,
  defaultCurrency: DefaultCurrency = 'TSh',
): string[] {
  if (!text.trim()) return [];

  const matches: Match[] = [];
  for (const { currency, regex } of makePatterns(defaultCurrency)) {
    regex.lastIndex = 0;
    for (const found of text.matchAll(regex)) {
      const start = parseAmount(found[1] ?? '');
      if (!Number.isFinite(start) || start <= 0) continue;
      const rawEnd = found[2];
      const end = rawEnd ? parseAmount(rawEnd) : undefined;
      matches.push({
        index: found.index ?? 0,
        currency,
        start,
        end: end !== undefined && Number.isFinite(end) && end > 0 ? end : undefined,
      });
    }
  }

  matches.sort((a, b) => a.index - b.index);

  const seen = new Set<string>();
  const prices: string[] = [];
  for (const match of matches) {
    const key = `${match.currency}:${match.start}:${match.end ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    prices.push(render(match));
  }
  return prices;
}

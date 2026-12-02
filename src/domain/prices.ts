import type { DefaultCurrency } from '../config';
import type { ExchangeRates } from './types';

export type PriceCurrency = 'TSh' | 'USD' | 'ZMW' | 'MWK';

export interface PriceAmount {
  index: number;
  currency: PriceCurrency;
  start: number;
  end?: number;
}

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
const ZAMBIAN_KWACHA = String.raw`(?:kwacha|zmw|(?<![A-Za-z])k(?![A-Za-z]))`;

function makePatterns(defaultCurrency: DefaultCurrency): Pattern[] {
  const defaultPriceCurrency: PriceCurrency =
    defaultCurrency === 'Kwacha' ? 'ZMW' : defaultCurrency;
  return [
    // "TSh 25,000", "Tsh: 25,000", "TZS 25000"
    { currency: 'TSh', regex: new RegExp(String.raw`${SHILLING}\s*[:=]?\s*${RANGE}`, 'gi') },
    // "25,000 TSh", "25000/="
    { currency: 'TSh', regex: new RegExp(String.raw`${RANGE}\s*(?:${SHILLING}|\/=)`, 'gi') },
    // "Bei: 25,000", "Price 25000" – anchored bare amounts are local currency
    {
      currency: defaultPriceCurrency,
      regex: new RegExp(
        String.raw`(?:bei|price|cost)\s*(?:ya|ni|:|=)?\s*${RANGE}`,
        'gi',
      ),
    },
    // "USD 12", "$ 12.50", "12 USD"
    { currency: 'USD', regex: new RegExp(String.raw`${DOLLAR}\s*${RANGE}`, 'gi') },
    { currency: 'USD', regex: new RegExp(String.raw`${RANGE}\s*(?:${DOLLAR})`, 'gi') },
    // Explicit MWK remains distinct from seller "Kwacha", which means ZMW.
    { currency: 'MWK', regex: new RegExp(String.raw`mwk\s*[:=]?\s*${RANGE}`, 'gi') },
    { currency: 'MWK', regex: new RegExp(String.raw`${RANGE}\s*mwk`, 'gi') },
    // "Kwacha 350", "ZMW 350", "K350", and "350 K"
    {
      currency: 'ZMW',
      regex: new RegExp(String.raw`${ZAMBIAN_KWACHA}\s*[:=]?\s*${RANGE}`, 'gi'),
    },
    {
      currency: 'ZMW',
      regex: new RegExp(String.raw`${RANGE}\s*${ZAMBIAN_KWACHA}`, 'gi'),
    },
  ];
}

export function parseAmount(raw: string): number {
  return Number.parseFloat(raw.replace(/[,\s]/g, ''));
}

function money(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(value));
}

function render(match: PriceAmount): string {
  const start = money(match.start);
  if (match.end === undefined) return `${match.currency} ${start}`;
  return `${match.currency} ${start} - ${money(match.end)}`;
}

export function extractPriceAmounts(
  text: string,
  defaultCurrency: DefaultCurrency = 'TSh',
): PriceAmount[] {
  if (!text.trim()) return [];

  const matches: PriceAmount[] = [];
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
  const prices: PriceAmount[] = [];
  for (const match of matches) {
    const key = `${match.currency}:${match.start}:${match.end ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    prices.push(match);
  }
  return prices;
}

/** Extracts seller price amounts in their stated currencies without conversion. */
export function extractPrices(
  text: string,
  defaultCurrency: DefaultCurrency = 'TSh',
): string[] {
  return extractPriceAmounts(text, defaultCurrency).map(render);
}

function toUsd(value: number, currency: PriceCurrency, rates: ExchangeRates): number | undefined {
  switch (currency) {
    case 'TSh':
      return rates.tzsPerUsd ? value / rates.tzsPerUsd : undefined;
    case 'USD':
      return value;
    case 'ZMW':
      return rates.zmwPerUsd ? value / rates.zmwPerUsd : undefined;
    case 'MWK':
      return rates.mwkPerUsd ? value / rates.mwkPerUsd : undefined;
  }
}

function fromUsd(value: number, currency: PriceCurrency, rates: ExchangeRates): number | undefined {
  switch (currency) {
    case 'TSh':
      return rates.tzsPerUsd ? value * rates.tzsPerUsd : undefined;
    case 'USD':
      return value;
    case 'ZMW':
      return rates.zmwPerUsd ? value * rates.zmwPerUsd : undefined;
    case 'MWK':
      return rates.mwkPerUsd ? value * rates.mwkPerUsd : undefined;
  }
}

function convertValue(
  value: number,
  from: PriceCurrency,
  to: PriceCurrency,
  rates: ExchangeRates,
): number | undefined {
  const usd = toUsd(value, from, rates);
  if (usd === undefined) return undefined;
  return fromUsd(usd, to, rates);
}

function convertPrice(
  price: PriceAmount,
  currency: PriceCurrency,
  rates: ExchangeRates,
): PriceAmount | undefined {
  const start = convertValue(price.start, price.currency, currency, rates);
  if (start === undefined || !Number.isFinite(start)) return undefined;
  const end =
    price.end === undefined
      ? undefined
      : convertValue(price.end, price.currency, currency, rates);
  if (price.end !== undefined && (end === undefined || !Number.isFinite(end))) return undefined;
  return { ...price, currency, start, end };
}

const CURRENCY_FLAGS: Record<PriceCurrency, string> = {
  TSh: '🇹🇿',
  USD: '🇺🇸',
  ZMW: '🇿🇲',
  MWK: '🇲🇼',
};

const NON_BREAKING_SPACE = '\u00A0';

/**
 * Renders a flag/code/amount (and range) as one non-breaking unit, so WhatsApp
 * can wrap between currencies but never between the three parts of one price.
 */
function renderListingPrice(price: PriceAmount): string {
  const amount = render(price).replaceAll(' ', NON_BREAKING_SPACE);
  return `${CURRENCY_FLAGS[price.currency]}${NON_BREAKING_SPACE}${amount}`;
}

/** Adds equivalents for currencies the seller did not provide. */
export function formatPriceListing(
  text: string,
  defaultCurrency: DefaultCurrency = 'TSh',
  rates?: ExchangeRates,
): string[] {
  const prices = extractPriceAmounts(text, defaultCurrency);
  if (prices.length === 0) return [];

  const suppliedCurrencies = new Set(prices.map((price) => price.currency));
  const anchorCurrency = (['TSh', 'USD', 'ZMW', 'MWK'] as const).find((currency) =>
    suppliedCurrencies.has(currency),
  );
  const listed = prices.map(renderListingPrice);

  if (!rates || !anchorCurrency) return listed;

  const anchorPrices = prices.filter((price) => price.currency === anchorCurrency);
  const equivalents: string[] = [];
  for (const currency of ['TSh', 'USD', 'ZMW', 'MWK'] as const) {
    if (suppliedCurrencies.has(currency)) continue;
    for (const price of anchorPrices) {
      const converted = convertPrice(price, currency, rates);
      if (converted) equivalents.push(renderListingPrice(converted));
    }
  }

  return [...listed, ...equivalents];
}

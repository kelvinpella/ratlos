import type { DefaultCurrency } from '../config';
import type { ExchangeRates } from './types';

export type PriceCurrency = 'TSh' | 'USD' | 'ZMW' | 'MWK';

export interface PriceAmount {
  index: number;
  currency: PriceCurrency;
  start: number;
  end?: number;
}

interface Span {
  start: number;
  end: number;
}

type AnchorSide = 'both' | 'prefix' | 'suffix';

interface Anchor extends Span {
  currency?: PriceCurrency;
  priority: number;
  side: AnchorSide;
}

interface AmountToken extends Span {
  raw: string;
  numericRaw?: string;
  value?: number;
  scale: number;
  hasGrouping: boolean;
  selfAnchored: boolean;
  digitCount: number;
  anchor?: Anchor;
}

interface Candidate extends Span {
  currency: PriceCurrency;
  value: number;
  endValue?: number;
}

interface LineAnalysis {
  tokens: AmountToken[];
  hasContext: boolean;
  headerCue: boolean;
}

const SWAHILI_NUMERALS: Record<string, number> = {
  moja: 1,
  mbili: 2,
  tatu: 3,
  nne: 4,
  tano: 5,
  sita: 6,
  saba: 7,
  nane: 8,
  tisa: 9,
  kumi: 10,
};

const SCALE_MULTIPLIERS: Record<string, number> = {
  milioni: 1_000_000,
  laki: 100_000,
  elfu: 1_000,
  elf: 1_000,
};

const ZERO_DECIMAL: ReadonlySet<PriceCurrency> = new Set(['TSh', 'MWK']);

const NUMERAL_WORD = String.raw`(?:moja|mbili|tatu|nne|tano|sita|saba|nane|tisa|kumi)`;
const SCALE_WORD = String.raw`(?:milioni|laki|elfu|elf)`;
const SCALE_VALUE = String.raw`(?:\d{1,3}|${NUMERAL_WORD})`;

const SCALE_PHRASE = new RegExp(
  String.raw`\b${SCALE_WORD}\s+${SCALE_VALUE}(?:\s+na\s+${SCALE_WORD}\s+${SCALE_VALUE})*`,
  'gi',
);
const SCALE_TERM = new RegExp(String.raw`\b(${SCALE_WORD})\s+(${SCALE_VALUE})\b`, 'gi');

const NUMERIC_BODY = String.raw`(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,2}(?:\s\d{3})+(?:[.,]\d{1,2})?|\d{3}\s000(?:[.,]\d{1,2})?|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d+)?)`;
const NUMERIC_TOKEN = new RegExp(
  String.raw`${NUMERIC_BODY}(?:(?:k|mil)(?![A-Za-z]))?`,
  'gi',
);

const PHONE_COUNTRY = /\+\s*255(?:[\s-]*\d){9}\b/g;
const PHONE_BARE_255 = /\b255(?:[\s-]*\d){9}\b/g;
const PHONE_LOCAL = /\b0[67](?:[\s-]*\d){8}\b/g;
const PERCENT = /\d+(?:[.,]\d+)?\s*%/g;
const SIZE_LIST = /\b(?:sizes?|uk|eu)\b\s*[:=]?\s*\d{1,3}(?:[\s,/-]+\d{1,3})*/gi;
const SPEC = /\b\d+(?:[.,]\d+)?(?:mp|gb|tb|mm|cm|kg|ml)\b/gi;
const QUANTITY_BEFORE = /\b(?:pcs?|pieces?|units?|pairs?)\s*[:=]?\s*\d+(?:[.,]\d+)?\b/gi;
const DATE = /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g;
const TIME = /\b\d{1,2}:\d{2}\b/g;
const FRACTION = /\b\d+\/\d+\b/g;
const MALFORMED_COMMA = /\b\d{1,3}(?:,\d+){2,}\b/g;
const MALFORMED_DOT = /\b\d{1,3}(?:\.\d+){2,}\b/g;

const T_SH_ANCHOR =
  /(?<![A-Za-z])(?:\[\s*@?\s*)?(?:t\s?shs?|tzs|shs|shilingi)(?:\s*\])?(?![A-Za-z])/gi;
const USD_ANCHOR = /(?<![A-Za-z])(?:usd|us\$|dollars?|\$)(?![A-Za-z])/gi;
const KWACHA_ANCHOR = /(?<![A-Za-z])(?:kwacha|zmw)(?![A-Za-z])/gi;
const K_ANCHOR = /(?<![A-Za-z\d])k(?![A-Za-z])/gi;
const MWK_ANCHOR = /(?<![A-Za-z])mwk(?![A-Za-z])/gi;
const CUE_ANCHOR =
  /(?<![A-Za-z])(?:(?:bei|price|cost)(?:\s+(?:ya|ni|yake|yetu|zetu))?|prices|kuanzia|jumla|rejareja)(?![A-Za-z])/gi;
const SLASH_EQ_ANCHOR = /\/=/g;
const SLASH_ANCHOR = /\/(?![A-Za-z0-9/=])/g;
const UNIT_ANCHOR =
  /(?<![A-Za-z])(?:per\s+square\s+meter|kwa\s+mita\s+ya\s+mraba|kila\s+ekari|per\s+acre|kwa\s+moja|each)(?![A-Za-z])/gi;

const YEAR_CUE = /\b(?:model|models|mwaka|year|collection|mfululizo)\b/i;
const NON_PRICE_SUFFIX =
  /^\s*(?:pcs?|pieces?|units?|pairs?|kg|g|mg|ml|l|litres?|liters?|cm|mm|km|meters?|metres?|followers?|likes?|views?|comments?|subscribers?|orders?)\b/i;
const FRACTION_AFTER = /^\s*\/\d/;
const TIME_AFTER = /^\s*:\d{2}\b/;
const FRACTION_BEFORE = /\/\d+\s*$/;

function resolveDefault(defaultCurrency: DefaultCurrency): PriceCurrency {
  return defaultCurrency === 'Kwacha' ? 'ZMW' : defaultCurrency;
}

/** Matching view of the text: underscores are spaces, dashes are ASCII, widths are normalised. */
export function normalizeForMatching(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u00A0\u2007\u2009\u202F]/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/_/g, ' ');
}

function addMatch(spans: Span[], match: RegExpExecArray): void {
  const start = match.index ?? 0;
  spans.push({ start, end: start + match[0].length });
}

function overlaps(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end;
}

function hasThousandsGrouping(raw: string): boolean {
  return (
    /\d{1,3}(?:,\d{3})+/.test(raw) ||
    /\d{1,2}(?:\s\d{3})+/.test(raw) ||
    /\d{3}\s000/.test(raw) ||
    /\d{1,3}(?:\.\d{3})+/.test(raw)
  );
}

function validGrouping(parts: string[]): boolean {
  return /^\d{1,3}$/.test(parts[0] ?? '') && parts.slice(1).every((part) => part.length === 3);
}

function findMasks(text: string): Span[] {
  const spans: Span[] = [];

  for (const regex of [
    PHONE_COUNTRY,
    PHONE_BARE_255,
    PHONE_LOCAL,
    PERCENT,
    SIZE_LIST,
    SPEC,
    QUANTITY_BEFORE,
    DATE,
    TIME,
    FRACTION,
  ]) {
    regex.lastIndex = 0;
    for (const match of text.matchAll(regex)) addMatch(spans, match);
  }

  for (const [regex, separator] of [
    [MALFORMED_COMMA, ','],
    [MALFORMED_DOT, '.'],
  ] as const) {
    regex.lastIndex = 0;
    for (const match of text.matchAll(regex)) {
      const parts = match[0].split(separator);
      if (!validGrouping(parts)) addMatch(spans, match);
    }
  }

  return spans;
}

function parseScalePhrase(raw: string): number | undefined {
  let total = 0;
  SCALE_TERM.lastIndex = 0;
  for (const match of raw.matchAll(SCALE_TERM)) {
    const scaleWord = (match[1] ?? '').toLowerCase();
    const valueRaw = (match[2] ?? '').toLowerCase();
    const scale = SCALE_MULTIPLIERS[scaleWord];
    const value = SWAHILI_NUMERALS[valueRaw] ?? Number.parseInt(valueRaw, 10);
    if (scale === undefined || !Number.isFinite(value) || value <= 0) return undefined;
    total += scale * value;
  }
  return total > 0 ? total : undefined;
}

function findScaleTokens(text: string, masks: Span[]): AmountToken[] {
  const tokens: AmountToken[] = [];
  SCALE_PHRASE.lastIndex = 0;
  for (const match of text.matchAll(SCALE_PHRASE)) {
    const start = match.index ?? 0;
    const span = { start, end: start + match[0].length };
    if (masks.some((mask) => overlaps(span, mask))) continue;
    const value = parseScalePhrase(match[0]);
    if (value === undefined) continue;
    tokens.push({
      ...span,
      raw: match[0],
      value,
      scale: 1,
      hasGrouping: true,
      selfAnchored: true,
      digitCount: 0,
    });
  }
  return tokens;
}

function findNumericTokens(
  text: string,
  masks: Span[],
  scaleTokens: AmountToken[],
): AmountToken[] {
  const tokens: AmountToken[] = [];
  NUMERIC_TOKEN.lastIndex = 0;
  for (const match of text.matchAll(NUMERIC_TOKEN)) {
    const start = match.index ?? 0;
    const span = { start, end: start + match[0].length };
    if (masks.some((mask) => overlaps(span, mask))) continue;
    if (scaleTokens.some((scaleToken) => overlaps(span, scaleToken))) continue;

    const raw = match[0];
    const suffix = /(?:k|mil)$/i.exec(raw);
    const numericRaw = suffix ? raw.slice(0, -suffix[0].length) : raw;
    const scale = suffix ? (suffix[0].toLowerCase() === 'k' ? 1_000 : 1_000_000) : 1;

    tokens.push({
      ...span,
      raw,
      numericRaw,
      scale,
      hasGrouping: hasThousandsGrouping(numericRaw),
      selfAnchored: scale > 1,
      digitCount: numericRaw.replace(/\D/g, '').length,
    });
  }
  return tokens;
}

function findAnchors(text: string): Anchor[] {
  const anchors: Anchor[] = [];

  const add = (
    regex: RegExp,
    currency: PriceCurrency | undefined,
    priority: number,
    side: AnchorSide,
  ): void => {
    regex.lastIndex = 0;
    for (const match of text.matchAll(regex)) {
      const start = match.index ?? 0;
      anchors.push({ start, end: start + match[0].length, currency, priority, side });
    }
  };

  add(T_SH_ANCHOR, 'TSh', 3, 'both');
  add(USD_ANCHOR, 'USD', 3, 'both');
  add(KWACHA_ANCHOR, 'ZMW', 3, 'both');
  add(K_ANCHOR, 'ZMW', 1, 'both');
  add(MWK_ANCHOR, 'MWK', 3, 'both');
  add(CUE_ANCHOR, undefined, 2, 'prefix');
  add(SLASH_EQ_ANCHOR, undefined, 2, 'suffix');
  add(SLASH_ANCHOR, undefined, 2, 'suffix');
  add(UNIT_ANCHOR, undefined, 2, 'suffix');

  return anchors;
}

function isFiller(text: string): boolean {
  return /^[\s:=.,\-]*$/.test(text);
}

function bindAnchor(token: Span, anchors: Anchor[], text: string): Anchor | undefined {
  let best: { anchor: Anchor; gap: number } | undefined;

  for (const anchor of anchors) {
    let gap: number | undefined;

    if (anchor.side !== 'suffix' && anchor.end <= token.start) {
      const between = text.slice(anchor.end, token.start);
      if (isFiller(between)) gap = between.length;
    }

    if (gap === undefined && anchor.side !== 'prefix' && token.end <= anchor.start) {
      const between = text.slice(token.end, anchor.start);
      if (isFiller(between)) gap = between.length;
    }

    if (gap === undefined) continue;

    if (
      !best ||
      anchor.priority > best.anchor.priority ||
      (anchor.priority === best.anchor.priority && gap < best.gap)
    ) {
      best = { anchor, gap };
    }
  }

  return best?.anchor;
}

function analyzeLine(line: string): LineAnalysis {
  const masks = findMasks(line);
  const scaleTokens = findScaleTokens(line, masks);
  const numericTokens = findNumericTokens(line, masks, scaleTokens);
  const tokens = [...scaleTokens, ...numericTokens];
  const anchors = findAnchors(line);

  for (const token of tokens) {
    token.anchor = bindAnchor(token, anchors, line);
  }

  const hasContext = tokens.some(
    (token) =>
      token.selfAnchored ||
      token.hasGrouping ||
      token.anchor?.currency !== undefined ||
      token.anchor !== undefined,
  );

  const headerCue =
    tokens.length === 0 && /^\s*(?:prices?|bei|cost)\b/i.test(line);

  return { tokens, hasContext, headerCue };
}

function isNumericContinuation(line: string): boolean {
  const stripped = line.replace(/\s+/g, ' ').trim();
  if (!stripped) return false;
  return /^(?:[\d.,/=\-:]+|\s|na\b)+$/i.test(stripped);
}

function shouldSkipBare(token: AmountToken, value: number, line: string): boolean {
  if (token.anchor !== undefined || token.selfAnchored) return false;
  if (token.digitCount >= 9) return true;

  const before = line.slice(Math.max(0, token.start - 32), token.start);
  const after = line.slice(token.end, Math.min(line.length, token.end + 32));

  if (value >= 1900 && value <= 2100 && YEAR_CUE.test(`${before} ${after}`)) return true;
  if (NON_PRICE_SUFFIX.test(after)) return true;
  if (FRACTION_AFTER.test(after) || TIME_AFTER.test(after)) return true;
  if (FRACTION_BEFORE.test(before)) return true;

  return false;
}

function resolveNumericAmount(rawInput: string, currency: PriceCurrency): number | undefined {
  let raw = rawInput.trim();
  let scale = 1;

  const suffix = /(?:k|mil)$/i.exec(raw);
  if (suffix) {
    scale = suffix[0].toLowerCase() === 'mil' ? 1_000_000 : 1_000;
    raw = raw.slice(0, -suffix[0].length);
  }

  raw = raw.replace(/[\s\u00A0\u202F]/g, '');
  if (!/^\d[\d.,]*$/.test(raw)) return undefined;

  const dots = (raw.match(/\./g) ?? []).length;
  const commas = (raw.match(/,/g) ?? []).length;
  let decimal: '.' | ',' | undefined;

  if (dots > 0 && commas > 0) {
    decimal = raw.lastIndexOf('.') > raw.lastIndexOf(',') ? '.' : ',';
    const grouping = decimal === '.' ? ',' : '.';
    const groupingPart = raw.slice(0, raw.lastIndexOf(decimal));
    if (!validGrouping(groupingPart.split(grouping))) return undefined;
  } else if (dots > 0 || commas > 0) {
    const separator: '.' | ',' = dots > 0 ? '.' : ',';
    const parts = raw.split(separator);
    if (parts.length > 2) {
      if (!validGrouping(parts)) return undefined;
    } else {
      const tail = parts[1] ?? '';
      if (tail.length <= 2) decimal = separator;
      else if (tail.length !== 3) return undefined;
    }
  }

  const [integerPart, fractionPart = ''] = decimal
    ? [raw.slice(0, raw.lastIndexOf(decimal)), raw.slice(raw.lastIndexOf(decimal) + 1)]
    : [raw, ''];

  const integer = integerPart.replace(/[.,]/g, '');
  const fraction = fractionPart.replace(/[.,]/g, '');
  if (!/^\d+$/.test(integer) || (fraction && !/^\d+$/.test(fraction))) return undefined;
  if (integer.length > 15) return undefined;
  if (integer.length > 1 && integer.startsWith('0')) return undefined;

  const value = Number(`${integer}.${fraction || '0'}`) * scale;
  if (!Number.isFinite(value) || value <= 0) return undefined;

  if (ZERO_DECIMAL.has(currency)) {
    return Math.round(value);
  }
  return value;
}

function acceptLine(
  analysis: LineAnalysis,
  line: string,
  offset: number,
  startingCurrency: PriceCurrency | undefined,
  defaultCurrency: PriceCurrency,
): { candidates: Candidate[]; currency: PriceCurrency | undefined } {
  const candidates: Candidate[] = [];
  let currency = startingCurrency;

  for (const token of analysis.tokens) {
    const explicitCurrency = token.anchor?.currency;
    const resolveCurrency = explicitCurrency ?? currency ?? defaultCurrency;
    const resolved =
      token.value ?? resolveNumericAmount(token.numericRaw ?? token.raw, resolveCurrency);
    const value = resolved === undefined ? undefined : resolved * token.scale;
    if (value === undefined || !Number.isFinite(value) || value <= 0) continue;
    if (shouldSkipBare(token, value, line)) continue;

    if (explicitCurrency) currency = explicitCurrency;

    candidates.push({
      start: offset + token.start,
      end: offset + token.end,
      currency: resolveCurrency,
      value,
    });
  }

  return { candidates, currency };
}

function commaBeforeLeft(
  candidates: Candidate[],
  index: number,
  text: string,
): boolean {
  const left = candidates[index];
  const previous = candidates[index - 1];
  if (!left || !previous) return false;
  return text.slice(previous.end, left.start).includes(',');
}

function mergeRanges(candidates: Candidate[], text: string): Candidate[] {
  const result: Candidate[] = [];
  let index = 0;

  while (index < candidates.length) {
    const left = candidates[index]!;
    const right = candidates[index + 1];

    if (!right) {
      result.push(left);
      index += 1;
      continue;
    }

    const between = text.slice(left.end, right.start);
    const separator = between.includes('\n')
      ? null
      : /^\s*(?:-|to|hadi|mpaka)\s*$/i.exec(between);
    const isHadiOrMpaka = /^\s*(?:hadi|mpaka)\s*$/i.test(between);
    const canJoin =
      separator !== null &&
      left.currency === right.currency &&
      right.value >= left.value &&
      !(isHadiOrMpaka && commaBeforeLeft(candidates, index, text));

    if (canJoin) {
      result.push({ ...left, endValue: right.value });
      index += 2;
    } else {
      result.push(left);
      index += 1;
    }
  }

  return result;
}

export function extractPriceAmounts(
  text: string,
  defaultCurrency: DefaultCurrency = 'TSh',
): PriceAmount[] {
  if (!text.trim()) return [];

  const normalized = normalizeForMatching(text);
  const defaultPriceCurrency = resolveDefault(defaultCurrency);
  const lines = normalized.split('\n');

  const candidates: Candidate[] = [];
  let offset = 0;
  let previousContext: { active: boolean; currency?: PriceCurrency } = { active: false };

  for (const line of lines) {
    const analysis = analyzeLine(line);
    const continuation = previousContext.active && isNumericContinuation(line);

    if (analysis.hasContext || continuation) {
      const accepted = acceptLine(
        analysis,
        line,
        offset,
        continuation ? previousContext.currency : undefined,
        defaultPriceCurrency,
      );
      candidates.push(...accepted.candidates);
      previousContext = {
        active: true,
        currency: accepted.currency ?? (continuation ? previousContext.currency : undefined),
      };
    } else if (analysis.headerCue) {
      previousContext = { active: true, currency: previousContext.currency };
    } else {
      previousContext = { active: false };
    }

    offset += line.length + 1;
  }

  const merged = mergeRanges(candidates, normalized);
  merged.sort((a, b) => a.start - b.start);

  const seen = new Set<string>();
  const prices: PriceAmount[] = [];
  for (const candidate of merged) {
    const key = `${candidate.currency}:${candidate.value}:${candidate.endValue ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    prices.push({
      index: candidate.start,
      currency: candidate.currency,
      start: candidate.value,
      ...(candidate.endValue !== undefined ? { end: candidate.endValue } : {}),
    });
  }

  return prices;
}

/** Parses a seller amount written in its own currency. Returns NaN when invalid. */
export function parseAmount(raw: string, currency: PriceCurrency = 'TSh'): number {
  return resolveNumericAmount(raw, currency) ?? Number.NaN;
}

/** Extracts seller price amounts in their stated currencies without conversion. */
export function extractPrices(
  text: string,
  defaultCurrency: DefaultCurrency = 'TSh',
): string[] {
  return extractPriceAmounts(text, defaultCurrency).map(render);
}

function money(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(value));
}

function render(match: PriceAmount): string {
  const start = money(match.start);
  if (match.end === undefined) return `${match.currency} ${start}`;
  return `${match.currency} ${start} - ${money(match.end)}`;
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

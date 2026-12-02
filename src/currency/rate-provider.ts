import type { Logger } from 'pino';
import type { ExchangeRates } from '../domain/types';

const CACHE_KEY = 'ratlos:currency-rates:v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const REQUEST_TIMEOUT_MS = 10_000;
const USD_COUNTRY_ID = '5e04550a-9406-4a12-b23a-1a10049175e3';
const STREETRATEZ_URL = 'https://guihlemsujqyvgnnpbdu.supabase.co/rest/v1/rates';

export interface RateCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
}

export interface RateProvider {
  getRates(): Promise<ExchangeRates | null>;
}

export interface RateProviderDeps {
  cache: RateCache;
  logger: Pick<Logger, 'warn'>;
  streetRatezAnonKey?: string;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

interface CachedRates {
  checkedAt: number;
  rates: ExchangeRates;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveRate(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseCachedRates(value: unknown): CachedRates | null {
  if (
    !isRecord(value) ||
    typeof value.checkedAt !== 'number' ||
    !Number.isFinite(value.checkedAt) ||
    !isRecord(value.rates)
  ) {
    return null;
  }

  const rates: ExchangeRates = {};
  const tzsPerUsd = positiveRate(value.rates.tzsPerUsd);
  const zmwPerUsd = positiveRate(value.rates.zmwPerUsd);
  const mwkPerUsd = positiveRate(value.rates.mwkPerUsd);
  if (tzsPerUsd) rates.tzsPerUsd = tzsPerUsd;
  if (zmwPerUsd) rates.zmwPerUsd = zmwPerUsd;
  if (mwkPerUsd) rates.mwkPerUsd = mwkPerUsd;
  return { checkedAt: value.checkedAt, rates };
}

function hasRates(rates: ExchangeRates): boolean {
  return (
    rates.tzsPerUsd !== undefined ||
    rates.zmwPerUsd !== undefined ||
    rates.mwkPerUsd !== undefined
  );
}

async function fetchJson(
  fetcher: typeof globalThis.fetch,
  url: string | URL,
  init?: RequestInit,
): Promise<unknown> {
  const response = await fetcher(url, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Exchange-rate request failed with HTTP ${response.status}`);
  }
  return response.json();
}

async function fetchUsdRates(fetcher: typeof globalThis.fetch): Promise<ExchangeRates> {
  const response = await fetchJson(fetcher, 'https://open.er-api.com/v6/latest/USD');
  if (!isRecord(response) || response.result !== 'success' || !isRecord(response.rates)) {
    throw new Error('Exchange-rate API returned an invalid USD response');
  }

  const tzsPerUsd = positiveRate(response.rates.TZS);
  const zmwPerUsd = positiveRate(response.rates.ZMW);
  if (!tzsPerUsd || !zmwPerUsd) {
    throw new Error('Exchange-rate API response is missing TZS or ZMW');
  }

  return { tzsPerUsd, zmwPerUsd };
}

async function fetchMwkRate(
  fetcher: typeof globalThis.fetch,
  anonKey: string | undefined,
): Promise<ExchangeRates> {
  if (!anonKey) {
    throw new Error('STREETRATEZ_SUPABASE_ANON_KEY is not configured');
  }

  const url = new URL(STREETRATEZ_URL);
  url.searchParams.set('select', 'parallel_rate,rate_date');
  url.searchParams.set('country_id', `eq.${USD_COUNTRY_ID}`);
  url.searchParams.set('base_currency', 'eq.MWK');
  url.searchParams.set('order', 'rate_date.desc');
  url.searchParams.set('limit', '1');

  const response = await fetchJson(fetcher, url, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
      Accept: 'application/json',
    },
  });
  if (!Array.isArray(response) || !isRecord(response[0])) {
    throw new Error('StreetRatez returned no USD/MWK parallel rate');
  }

  const usdPerMwk = positiveRate(response[0].parallel_rate);
  if (!usdPerMwk) {
    throw new Error('StreetRatez returned an invalid USD/MWK parallel rate');
  }

  return { mwkPerUsd: 1 / usdPerMwk };
}

export function createRateProvider({
  cache,
  logger,
  streetRatezAnonKey,
  fetch: fetcher = globalThis.fetch,
  now = Date.now,
}: RateProviderDeps): RateProvider {
  return {
    async getRates(): Promise<ExchangeRates | null> {
      const cachedValue = await cache.get(CACHE_KEY);
      let cached: CachedRates | null = null;
      if (cachedValue) {
        try {
          cached = parseCachedRates(JSON.parse(cachedValue) as unknown);
          if (!cached) throw new Error('Cached exchange rates have an invalid shape');
        } catch (error) {
          logger.warn({ err: error }, 'ignoring invalid cached exchange rates');
        }
      }

      const checkedAt = now();
      if (cached && checkedAt >= cached.checkedAt && checkedAt - cached.checkedAt < CACHE_TTL_MS) {
        return hasRates(cached.rates) ? cached.rates : null;
      }

      const [usdResult, mwkResult] = await Promise.allSettled([
        fetchUsdRates(fetcher),
        fetchMwkRate(fetcher, streetRatezAnonKey),
      ]);
      const rates: ExchangeRates = { ...cached?.rates };

      if (usdResult.status === 'fulfilled') {
        Object.assign(rates, usdResult.value);
      } else {
        logger.warn(
          { source: 'exchange-rate-api', err: usdResult.reason },
          'rate refresh failed; keeping cached rates',
        );
      }

      if (mwkResult.status === 'fulfilled') {
        Object.assign(rates, mwkResult.value);
      } else {
        logger.warn(
          { source: 'streetratez', err: mwkResult.reason },
          'rate refresh failed; keeping cached rates',
        );
      }

      await cache.set(CACHE_KEY, JSON.stringify({ checkedAt, rates }));
      return hasRates(rates) ? rates : null;
    },
  };
}

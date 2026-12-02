import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import pino from 'pino';
import { createRateProvider, type RateCache } from '../src/currency/rate-provider';

class MemoryRateCache implements RateCache {
  private readonly values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
}

const logger = pino({ level: 'silent' });

function jsonResponse(body: unknown): Response {
  return Response.json(body);
}

describe('createRateProvider', () => {
  it('fetches both sources once and reuses the cached rates for 24 hours', async () => {
    const cache = new MemoryRateCache();
    const requests: { url: string; apikey?: string }[] = [];
    let now = Date.parse('2026-12-02T12:00:00Z');
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({
        url,
        apikey: new Headers(init?.headers).get('apikey') ?? undefined,
      });
      if (url.startsWith('https://open.er-api.com/')) {
        return jsonResponse({
          result: 'success',
          rates: { TZS: 2679.955766, ZMW: 20.968134 },
        });
      }
      return jsonResponse([{ parallel_rate: '0.00024764', rate_date: '2026-12-02' }]);
    };
    const provider = createRateProvider({
      cache,
      fetch: fetcher,
      logger,
      now: () => now,
      streetRatezAnonKey: 'public-anon-key',
    });

    const first = await provider.getRates();
    now += 23 * 60 * 60 * 1_000;
    const second = await provider.getRates();

    assert.deepEqual(first, {
      tzsPerUsd: 2679.955766,
      zmwPerUsd: 20.968134,
      mwkPerUsd: 1 / 0.00024764,
    });
    assert.deepEqual(second, first);
    assert.equal(requests.length, 2);
    assert.ok(requests.some(({ url }) => url.startsWith('https://open.er-api.com/v6/latest/USD')));
    assert.ok(
      requests.some(
        ({ url, apikey }) =>
          url.startsWith('https://guihlemsujqyvgnnpbdu.supabase.co/rest/v1/rates?') &&
          url.includes('base_currency=eq.MWK') &&
          apikey === 'public-anon-key',
      ),
    );
  });

  it('keeps stale rates after refresh failures and caches cold failures', async () => {
    const cache = new MemoryRateCache();
    let now = Date.parse('2026-12-02T12:00:00Z');
    let fail = false;
    let requests = 0;
    const fetcher: typeof fetch = async (input) => {
      requests += 1;
      if (fail) throw new Error('offline');
      if (String(input).startsWith('https://open.er-api.com/')) {
        return jsonResponse({
          result: 'success',
          rates: { TZS: 2679.955766, ZMW: 20.968134 },
        });
      }
      return jsonResponse([{ parallel_rate: '0.00024764', rate_date: '2026-12-02' }]);
    };
    const provider = createRateProvider({
      cache,
      fetch: fetcher,
      logger,
      now: () => now,
      streetRatezAnonKey: 'public-anon-key',
    });

    const lastGoodRates = await provider.getRates();
    now += 24 * 60 * 60 * 1_000 + 1;
    fail = true;
    assert.deepEqual(await provider.getRates(), lastGoodRates);

    const requestsAfterFailure = requests;
    now += 60 * 60 * 1_000;
    assert.deepEqual(await provider.getRates(), lastGoodRates);
    assert.equal(requests, requestsAfterFailure);

    const coldCacheProvider = createRateProvider({
      cache: new MemoryRateCache(),
      fetch: async () => {
        throw new Error('offline');
      },
      logger,
      now: () => now,
      streetRatezAnonKey: 'public-anon-key',
    });
    assert.equal(await coldCacheProvider.getRates(), null);
  });

  it('returns available reference rates when StreetRatez credentials are absent', async () => {
    const provider = createRateProvider({
      cache: new MemoryRateCache(),
      fetch: async () =>
        jsonResponse({
          result: 'success',
          rates: { TZS: 2679.955766, ZMW: 20.968134 },
        }),
      logger,
      streetRatezAnonKey: undefined,
    });

    assert.deepEqual(await provider.getRates(), {
      tzsPerUsd: 2679.955766,
      zmwPerUsd: 20.968134,
    });
  });
});

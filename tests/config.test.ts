import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../src/config';

const valid = {
  CHANNEL_ID: '120363000000000000@newsletter',
  SUPPLIER_GROUPS: '120363000000000001@g.us, Kariakoo Shoes',
};

describe('loadConfig', () => {
  it('parses the allowlist and defaults', () => {
    const config = loadConfig(valid);
    assert.deepEqual(config.groups, ['120363000000000001@g.us', 'Kariakoo Shoes']);
    assert.equal(config.inactivityMs, 60_000);
    assert.equal(config.albumChunkSize, 10);
    assert.equal(config.role, 'all');
  });

  it('loads the optional StreetRatez public key', () => {
    const config = loadConfig({
      ...valid,
      STREETRATEZ_SUPABASE_ANON_KEY: 'public-anon-key',
    });

    assert.equal(config.streetRatezSupabaseAnonKey, 'public-anon-key');
  });

  it('accepts ZMW as the default currency for bare prices', () => {
    assert.equal(loadConfig({ ...valid, DEFAULT_CURRENCY: 'ZMW' }).defaultCurrency, 'ZMW');
  });

  it('refuses a channel id that is not a channel JID', () => {
    assert.throws(
      () => loadConfig({ ...valid, CHANNEL_ID: 'My Channel' }),
      (error: unknown) => error instanceof ConfigError,
    );
  });

  it('refuses to start without an allowlist', () => {
    assert.throws(
      () => loadConfig({ ...valid, SUPPLIER_GROUPS: ' , ' }),
      (error: unknown) => error instanceof ConfigError,
    );
  });

  it('caps image/video processing chunks at 10', () => {
    assert.equal(loadConfig({ ...valid, ALBUM_CHUNK_SIZE: '25' }).albumChunkSize, 10);
  });
});

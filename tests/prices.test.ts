import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractPrices } from '../src/domain/prices';

describe('extractPrices', () => {
  it('extracts shilling prices with common prefixes and separators', () => {
    assert.deepEqual(extractPrices('Sneakers available TSh 45,000'), ['TSh 45,000']);
    assert.deepEqual(extractPrices('Bei: 25,000/='), ['TSh 25,000']);
    assert.deepEqual(extractPrices('Tsh 12500'), ['TSh 12,500']);
    assert.deepEqual(extractPrices('TZS 8 000'), ['TSh 8,000']);
  });

  it('keeps ranges intact', () => {
    assert.deepEqual(extractPrices('TSh 25,000 - 30,000 kwa pair'), ['TSh 25,000 - 30,000']);
  });

  it('normalizes seller Kwacha to ZMW and preserves explicit MWK', () => {
    assert.deepEqual(extractPrices('USD 12.50 per piece'), ['USD 13']);
    assert.deepEqual(extractPrices('Bei ni $ 8'), ['USD 8']);
    assert.deepEqual(extractPrices('Kwacha 350 each'), ['ZMW 350']);
    assert.deepEqual(extractPrices('MWK 1,200'), ['MWK 1,200']);
    assert.deepEqual(extractPrices('K 500 and 750 K'), ['ZMW 500', 'ZMW 750']);
    assert.deepEqual(extractPrices('Bei 350', 'Kwacha'), ['ZMW 350']);
  });

  it('ignores bare numbers that are not prices', () => {
    assert.deepEqual(extractPrices('Sizes 38 39 40 41, 100% cotton, 2024 model'), []);
    assert.deepEqual(extractPrices('New stock 5000 pieces arrived'), []);
  });

  it('deduplicates the same price written twice', () => {
    assert.deepEqual(extractPrices('Tsh 5000 ... TSh 5,000'), ['TSh 5,000']);
  });

  it('returns nothing for empty text', () => {
    assert.deepEqual(extractPrices('   '), []);
  });
});

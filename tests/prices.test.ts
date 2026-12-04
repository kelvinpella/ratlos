import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DefaultCurrency } from '../src/config';
import { extractPriceAmounts, extractPrices, normalizeForMatching } from '../src/domain/prices';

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

describe('extractPrices Kariakoo seller formats', () => {
  const cases: [name: string, text: string, expected: string[], currency?: DefaultCurrency][] = [
    ['dot after code', 'tzs.30,000', ['TSh 30,000']],
    ['dot after code with shorthand', 'tsh. 100k', ['TSh 100,000']],
    ['plural code and mil shorthand', 'tshs 7mil.', ['TSh 7,000,000']],
    ['plural code with slash-equals', 'TSHS 20,000/= tuu', ['TSh 20,000']],
    ['decimal thousands', 'TZS 600,000.00', ['TSh 600,000']],
    ['bracketed code and trailing slash', '[@tsh] 1,500/', ['TSh 1,500']],
    ['trailing slash-equals', '950,000/= TU', ['TSh 950,000']],
    ['slash-equals after a unit price', '1300/= kwa Kila pc', ['TSh 1,300']],
    ['plain bare price list', '22000, 15000, next to 145,000', ['TSh 22,000', 'TSh 15,000', 'TSh 145,000']],
    ['k and mil shorthand', '130k, 45k, 7mil', ['TSh 130,000', 'TSh 45,000', 'TSh 7,000,000']],
    [
      'Swahili scale words',
      'MILIONI 18, Laki 5, MILIONI 2 na laki tano',
      ['TSh 18,000,000', 'TSh 500,000', 'TSh 2,500,000'],
    ],
    ['underscores and open ended price', 'Bei_kuanzia Tsh 20,000 na kuendelea', ['TSh 20,000']],
    [
      'stray comma keeps tiers separate',
      'kuanzia 145,000 ,160,000 hadi 200,000',
      ['TSh 145,000', 'TSh 160,000', 'TSh 200,000'],
    ],
    [
      'wholesale and retail cues',
      'Bei zetu 22000 kwa bei ya jumla kuanzia pc 10 na rejareja 25000',
      ['TSh 22,000', 'TSh 25,000'],
    ],
    ['per square meter', '18,000 per square meter', ['TSh 18,000']],
    ['each unit', 'BEI NI 250,000/= KWA MOJA', ['TSh 250,000']],
    ['acre unit and laki', 'Kwa Laki 5 kila ekari', ['TSh 500,000']],
    [
      'labelled price list',
      'Prices: Full suit + accessories Tsh 100,000 Suit only Tsh 80,000 Shirt Tsh 25,000 Tie set Tsh 10,000',
      ['TSh 100,000', 'TSh 80,000', 'TSh 25,000', 'TSh 10,000'],
    ],
    ['old, new and discount', 'TZS 600,000.00 570,000.00 -5%', ['TSh 600,000', 'TSh 570,000']],
    [
      'two shorthand prices',
      'kwa 130k unapata decorder na kifurushi cha mwezi (cha 45k)',
      ['TSh 130,000', 'TSh 45,000'],
    ],
    ['dotted thousands', 'TSh 30.000', ['TSh 30,000']],
    ['mixed grouping and decimal', 'TSh 1.000,50', ['TSh 1,001']],
    ['digit-glued k', 'TSh 25k', ['TSh 25,000']],
    ['trailing K is not a second price', 'TSh 25,000 K', ['TSh 25,000']],
    ['slash-equals uses the default currency', '25000/=', ['USD 25,000'], 'USD'],
    ['Swahili range', 'TSh 25,000 hadi 30,000', ['TSh 25,000 - 30,000']],
    ['mpaka range', 'TSh 25,000 mpaka 30,000', ['TSh 25,000 - 30,000']],
    ['Unicode minus range', 'TSh 25,000 \u2212 30,000', ['TSh 25,000 - 30,000']],
    [
      'comma list does not become a hadi range',
      'TSh 25,000, 30,000 hadi 40,000',
      ['TSh 25,000', 'TSh 30,000', 'TSh 40,000'],
    ],
    [
      'price, size list and phone',
      'Bei 25,000 Fullboxed Size 40,41,42,43,44,45 ... Wasiliana nasi +255658875182',
      ['TSh 25,000'],
    ],
    [
      'underscored size list and spaced phone',
      'Mzigo mkali mno Bei_kuanzia Tsh 20,000 na kuendelea Size_40,41,42,43,44,45 ... +255779 306 575',
      ['TSh 20,000'],
    ],
  ];

  for (const [name, text, expected, currency] of cases) {
    it(name, () => {
      assert.deepEqual(extractPrices(text, currency), expected);
    });
  }
});

describe('extractPrices ignores non-price numbers', () => {
  const cases: [name: string, text: string][] = [
    ['size list', 'Size 40,41,42,43,44,45'],
    ['underscored size list', 'Size_40,41,42,43,44,45'],
    ['country-code phone', 'Wasiliana nasi +255658875182'],
    ['spaced country-code phone', '+255779 306 575'],
    ['country-code phone with space after 255', '+255 626 272721'],
    ['local phone', '0754 123 456'],
    ['quantity before the number', 'kuanzia pcs 3'],
    ['short quantity before the number', 'pc 10'],
    ['glued specs', '2MP camera'],
    ['discount percentage', '-5%'],
    ['model year', '2024 model'],
    ['weak bare number', 'Weak bare 500'],
    ['follower count', '5000 followers'],
    ['bare number list without a grouping signal', '5000, 10000, 15000'],
  ];

  for (const [name, text] of cases) {
    it(name, () => {
      assert.deepEqual(extractPrices(text), []);
    });
  }
});

describe('extractPriceAmounts metadata', () => {
  it('inherits the nearest explicit currency within a line', () => {
    assert.deepEqual(
      extractPriceAmounts('TZS 600,000.00 570,000.00').map(({ currency }) => currency),
      ['TSh', 'TSh'],
    );
  });

  it('inherits currency across a numeric continuation line', () => {
    assert.deepEqual(
      extractPriceAmounts('TSh 25,000\n145,000, 160,000').map(({ currency }) => currency),
      ['TSh', 'TSh', 'TSh'],
    );
  });

  it('keeps inherited currency across a grouped continuation under another default', () => {
    assert.deepEqual(
      extractPriceAmounts('TSh 25,000\n145,000, 160,000', 'USD').map(({ currency }) => currency),
      ['TSh', 'TSh', 'TSh'],
    );
  });

  it('lets an explicit currency on a continuation line replace the inherited one', () => {
    assert.deepEqual(
      extractPriceAmounts('TSh 25,000\nUSD 12, 15, 20').map(({ currency }) => currency),
      ['TSh', 'USD', 'USD', 'USD'],
    );
  });

  it('normalizes underscores as spaces for matching only', () => {
    assert.equal(normalizeForMatching('Bei_kuanzia Size_40'), 'Bei kuanzia Size 40');
  });
});

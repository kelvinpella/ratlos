import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatPost, joinMessageText } from '../src/domain/post';
import type { StoredMessage } from '../src/domain/types';

function message(overrides: Partial<StoredMessage> = {}): StoredMessage {
  return {
    id: 'msg-1',
    groupId: '1203@g.us',
    groupName: 'Kariakoo Shoes',
    timestamp: 1_700_000_000_000,
    senderId: '255754123456@c.us',
    senderPhone: '+255754123456',
    type: 'chat',
    text: 'New arrivals available',
    media: null,
    ...overrides,
  };
}

const NBSP = '\u00A0';

/** Makes a flag/code/amount unit non-breaking, as published to the channel. */
function priceUnit(value: string): string {
  return value.replaceAll(' ', NBSP);
}

describe('joinMessageText', () => {
  it('joins texts in order, preserving line breaks and dropping empties', () => {
    const text = joinMessageText([
      message({ text: 'Line one\nLine two' }),
      message({ text: '' }),
      message({ text: 'Second message' }),
    ]);
    assert.equal(text, 'Line one\nLine two\nSecond message');
  });
});

describe('formatPost', () => {
  it('converts TSh ranges and indents each Shop Block field', () => {
    const text = formatPost(
      {
        groupName: 'Kariakoo Shoes',
        messages: [message({ text: 'TSh 27,000 - 54,000' })],
      },
      'TSh',
      { tzsPerUsd: 2_700, zmwPerUsd: 21, mwkPerUsd: 4_000 },
    );

    assert.equal(
      text,
      [
        "*🏪 Shop's name:*",
        '  Kariakoo Shoes',
        '',
        "*📝 Shop's message:*",
        '  TSh 27,000 - 54,000',
        '',
        "*💰 Shop's Price:*",
        `  ${[
          priceUnit('🇹🇿 TSh 27,000 - 54,000'),
          priceUnit('🇺🇸 USD 10 - 20'),
          priceUnit('🇿🇲 ZMW 210 - 420'),
          priceUnit('🇲🇼 MWK 40,000 - 80,000'),
        ].join(' ')}`,
        '  _(mwk uses black market rate; rates refreshed daily when available)_',
        '',
        "*📞 Shop's Phone:*",
        '  +255754123456',
      ].join('\n'),
    );
  });

  it('keeps each flag, currency code and amount in one unbreakable chunk', () => {
    const text = formatPost(
      {
        groupName: 'Kariakoo Shoes',
        messages: [message({ text: 'TSh 27,000, USD 9, ZMW 189' })],
      },
      'TSh',
      { tzsPerUsd: 2_700, zmwPerUsd: 21, mwkPerUsd: 4_000 },
    );

    const priceLine = text.split('\n').find((line) => line.includes('🇹🇿')) ?? '';
    assert.deepEqual(priceLine.trim().split(' '), [
      priceUnit('🇹🇿 TSh 27,000'),
      priceUnit('🇺🇸 USD 9'),
      priceUnit('🇿🇲 ZMW 189'),
      priceUnit('🇲🇼 MWK 40,000'),
    ]);
  });

  it('preserves seller-provided USD and ZMW instead of recalculating them', () => {
    const text = formatPost(
      {
        groupName: 'Kariakoo Shoes',
        messages: [message({ text: 'TSh 27,000, USD 9, ZMW 189' })],
      },
      'TSh',
      { tzsPerUsd: 2_700, zmwPerUsd: 21, mwkPerUsd: 4_000 },
    );

    assert.match(
      text,
      /🇹🇿\sTSh\s27,000.*🇺🇸\sUSD\s9.*🇿🇲\sZMW\s189.*🇲🇼\sMWK\s40,000/,
    );
  });

  it('uses a seller USD price as the conversion basis when no TSh is given', () => {
    const text = formatPost(
      {
        groupName: 'Kariakoo Shoes',
        messages: [message({ text: 'USD 10' })],
      },
      'TSh',
      { tzsPerUsd: 2_700, zmwPerUsd: 21, mwkPerUsd: 4_000 },
    );

    assert.match(
      text,
      /🇺🇸\sUSD\s10 🇹🇿\sTSh\s27,000 🇿🇲\sZMW\s210 🇲🇼\sMWK\s40,000/,
    );
  });

  it('renders bold field headings with separate content and space-separated prices', () => {
    const text = formatPost({
      groupName: 'Kariakoo Shoes',
      messages: [
        message({ text: 'New arrivals available\nSizes 38-44, TSh 45,000' }),
        message({ senderPhone: '+255754999999', text: 'TSh 30,000' }),
      ],
    });

    assert.equal(
      text,
      [
        "*🏪 Shop's name:*",
        '  Kariakoo Shoes',
        '',
        "*📝 Shop's message:*",
        '  New arrivals available',
        '  Sizes 38-44, TSh 45,000',
        '  TSh 30,000',
        '',
        "*💰 Shop's Price:*",
        `  ${priceUnit('🇹🇿 TSh 45,000')} ${priceUnit('🇹🇿 TSh 30,000')}`,
        '  _(mwk uses black market rate; rates refreshed daily when available)_',
        '',
        "*📞 Shop's Phone:*",
        '  +255754999999',
      ].join('\n'),
    );
  });

  it('uses dashes for missing message, prices and phone', () => {
    const text = formatPost({
      groupName: 'Kariakoo Bags',
      messages: [message({ text: '', senderPhone: null })],
    });

    assert.equal(
      text,
      [
        "*🏪 Shop's name:*",
        '  Kariakoo Bags',
        '',
        "*📝 Shop's message:*",
        '  -',
        '',
        "*💰 Shop's Price:*",
        '  -',
        '',
        "*📞 Shop's Phone:*",
        '  -',
      ].join('\n'),
    );
  });

  it('falls back to the last sender that has a phone', () => {
    const text = formatPost({
      groupName: 'Shop',
      messages: [
        message({ senderPhone: '+255754000000', text: 'hello' }),
        message({ senderPhone: null, text: 'photo', type: 'image' }),
      ],
    });
    assert.ok(text.includes("*📞 Shop's Phone:*\n  +255754000000"));
  });
});

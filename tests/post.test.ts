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
        'Kariakoo Shoes',
        '',
        "*📝 Shop's message:*",
        'New arrivals available',
        'Sizes 38-44, TSh 45,000',
        'TSh 30,000',
        '',
        "*💰 Shop's Price:*",
        'TSh 45,000 TSh 30,000',
        '',
        "*📞 Shop's Phone:*",
        '+255754999999',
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
        'Kariakoo Bags',
        '',
        "*📝 Shop's message:*",
        '-',
        '',
        "*💰 Shop's Price:*",
        '-',
        '',
        "*📞 Shop's Phone:*",
        '-',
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
    assert.ok(text.includes("*📞 Shop's Phone:*\n+255754000000"));
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import pino from 'pino';
import WhatsApp from 'whatsapp-web.js';
import { WhatsAppChannelSender } from '../src/publishing/channel-sender';

describe('WhatsAppChannelSender', () => {
  it('sends each media item separately instead of passing an unsupported media array', async () => {
    const calls: unknown[][] = [];
    const client = {
      async sendMessage(...args: unknown[]) {
        calls.push(args);
      },
    } as unknown as WhatsApp.Client;
    const sender = new WhatsAppChannelSender(client, 'channel@newsletter', pino({ level: 'silent' }));

    await sender.sendMediaItems([
      { mimetype: 'image/jpeg', base64: 'aW1hZ2UtMQ==', filename: null },
      { mimetype: 'image/jpeg', base64: 'aW1hZ2UtMg==', filename: null },
    ]);

    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(([chatId]) => chatId), [
      'channel@newsletter',
      'channel@newsletter',
    ]);
    assert.ok(calls.every(([, content]) => content instanceof WhatsApp.MessageMedia));
    assert.ok(calls.every((call) => call.length === 2));
  });
});

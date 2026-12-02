import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import pino from 'pino';
import {
  ingestMessage,
  type IncomingAttachment,
  type IncomingMessage,
  type IngestDeps,
} from '../src/ingest/message-handler';
import type { MediaKind, StoredMessage } from '../src/domain/types';

const logger = pino({ level: 'silent' });
const allowlist = ['Kariakoo Shoes'];

function incoming(overrides: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    id: { _serialized: 'MSG1' },
    from: '1203@g.us',
    fromMe: false,
    author: '255754123456@c.us',
    body: 'New arrivals',
    type: 'chat',
    timestamp: 1_700_000_000,
    hasMedia: false,
    downloadMedia: async () => undefined,
    getChat: async () => ({ name: 'Kariakoo Shoes' }),
    ...overrides,
  };
}

function deps(overrides: Partial<IngestDeps> = {}) {
  const stored: StoredMessage[] = [];
  const saved: { id: string; kind: MediaKind; media: IncomingAttachment }[] = [];
  const base: IngestDeps = {
    markSeen: async () => true,
    addMessage: async (message) => {
      stored.push(message);
    },
    saveMedia: async (id, media, kind) => {
      saved.push({ id, kind, media });
      return {
        path: `media/${id}.jpg`,
        mimetype: media.mimetype,
        filename: media.filename ?? null,
        kind,
      };
    },
    resolvePhoneFromLid: async () => null,
    allowlist,
    logger,
    ...overrides,
  };
  return { base, stored, saved };
}

describe('ingestMessage', () => {
  it('buffers group messages from allowlisted groups', async () => {
    const { base, stored } = deps();
    assert.equal(await ingestMessage(incoming(), base), 'stored');
    assert.equal(stored.length, 1);
    assert.equal(stored[0]!.groupName, 'Kariakoo Shoes');
    assert.equal(stored[0]!.senderPhone, '+255754123456');
    assert.equal(stored[0]!.timestamp, 1_700_000_000_000);
  });

  it('resolves a sender phone number when WhatsApp provides an LID author', async () => {
    const { base, stored } = deps({
      resolvePhoneFromLid: async (lid) => {
        assert.equal(lid, '110737678684312@lid');
        return '255754123456@c.us';
      },
    });
    const outcome = await ingestMessage(
      incoming({ author: '110737678684312@lid' }),
      base,
    );

    assert.equal(outcome, 'stored');
    assert.equal(stored[0]!.senderPhone, '+255754123456');
  });

  it('does not treat the LID identifier itself as the sender phone number', async () => {
    const { base, stored } = deps({
      resolvePhoneFromLid: async (lid) => lid,
    });
    const outcome = await ingestMessage(
      incoming({ author: '110737678684312@lid' }),
      base,
    );

    assert.equal(outcome, 'stored');
    assert.equal(stored[0]!.senderPhone, null);
  });

  it('skips private chats and logs', async () => {
    const { base, stored } = deps();
    assert.equal(
      await ingestMessage(incoming({ from: '255754123456@c.us' }), base),
      'skipped-non-group',
    );
    assert.equal(stored.length, 0);
  });

  it('skips groups outside the allowlist', async () => {
    const { base, stored } = deps();
    assert.equal(
      await ingestMessage(
        incoming({ getChat: async () => ({ name: 'Random Group' }), from: '999@g.us' }),
        base,
      ),
      'skipped-not-monitored',
    );
    assert.equal(stored.length, 0);
  });

  it('skips duplicates without storing twice', async () => {
    const { base, stored } = deps({ markSeen: async () => false });
    assert.equal(await ingestMessage(incoming(), base), 'skipped-duplicate');
    assert.equal(stored.length, 0);
  });

  it('skips stickers and polls', async () => {
    const { base } = deps();
    assert.equal(await ingestMessage(incoming({ type: 'sticker' }), base), 'skipped-type');
    assert.equal(await ingestMessage(incoming({ type: 'poll_creation' }), base), 'skipped-type');
  });

  it('downloads media and keeps the caption as text', async () => {
    const { base, stored, saved } = deps();
    const outcome = await ingestMessage(
      incoming({
        type: 'image',
        hasMedia: true,
        body: 'Sneakers TSh 45,000',
        downloadMedia: async () => ({ mimetype: 'image/jpeg', data: 'AAA' }),
      }),
      base,
    );

    assert.equal(outcome, 'stored');
    assert.equal(saved[0]!.kind, 'image');
    assert.equal(stored[0]!.text, 'Sneakers TSh 45,000');
    assert.equal(stored[0]!.media?.kind, 'image');
  });

  it('stores the normalized parent key for separately delivered album images', async () => {
    const { base, stored } = deps();
    const parentKey = (id: string) => ({
      id,
      remote: '1203@g.us',
      participant: '255754123456@c.us',
      fromMe: false,
    });

    for (const [messageId, albumParentId] of [
      ['image-1', 'album-parent'],
      ['image-2', 'album-parent'],
      ['image-3', 'different-parent'],
    ] as const) {
      await ingestMessage(
        incoming({
          id: { _serialized: messageId },
          type: 'image',
          body: '',
          hasMedia: true,
          rawData: { parentMsgKey: parentKey(albumParentId) },
          downloadMedia: async () => ({ mimetype: 'image/jpeg', data: 'AAA' }),
        }),
        base,
      );
    }

    const albumIds = stored.map((item) => Reflect.get(item, 'albumId'));
    assert.ok(albumIds[0]);
    assert.equal(albumIds[0], albumIds[1]);
    assert.notEqual(albumIds[0], albumIds[2]);
  });

  it('ignores malformed album parent metadata without rejecting the image', async () => {
    const { base, stored } = deps();
    const outcome = await ingestMessage(
      incoming({
        type: 'image',
        body: '',
        hasMedia: true,
        rawData: { parentMsgKey: { id: 'parent-without-remote' } },
        downloadMedia: async () => ({ mimetype: 'image/jpeg', data: 'AAA' }),
      }),
      base,
    );

    assert.equal(outcome, 'stored');
    assert.equal(Reflect.get(stored[0]!, 'albumId'), undefined);
  });

  it('appends a maps link for locations', async () => {
    const { base, stored } = deps();
    await ingestMessage(
      incoming({
        type: 'location',
        body: '',
        location: { latitude: -6.8, longitude: 39.2, description: 'Shop 12' },
      }),
      base,
    );
    assert.match(stored[0]!.text, /Shop 12/);
    assert.match(stored[0]!.text, /maps\.google\.com\/\?q=-6\.8,39\.2/);
  });

  it('drops messages with nothing usable after a failed download', async () => {
    const { base, stored } = deps();
    const outcome = await ingestMessage(
      incoming({ type: 'image', body: '', hasMedia: true }),
      base,
    );
    assert.equal(outcome, 'skipped-empty');
    assert.equal(stored.length, 0);
  });
});

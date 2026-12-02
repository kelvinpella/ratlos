import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import pino from 'pino';
import type { Job } from 'bullmq';
import { createPostProcessor } from '../src/publishing/post-processor';
import { MediaStore } from '../src/media/media-store';
import type {
  ChannelSender,
  MediaKind,
  PublishJobData,
  StoredMessage,
} from '../src/domain/types';

const logger = pino({ level: 'silent' });
const noRates = { async getRates() { return null; } };

function message(overrides: Partial<StoredMessage>): StoredMessage {
  return {
    id: 'm1',
    groupId: '1203@g.us',
    groupName: 'Kariakoo Shoes',
    timestamp: 1,
    senderId: '255754123456@c.us',
    senderPhone: '+255754123456',
    type: 'chat',
    text: '',
    media: null,
    ...overrides,
  };
}

function job(data: PublishJobData): Job<PublishJobData> {
  const fake = {
    data,
    async updateData(next: PublishJobData) {
      fake.data = next;
    },
  };
  return fake as unknown as Job<PublishJobData>;
}

function recorder() {
  const calls: string[] = [];
  const texts: string[] = [];
  const sender: ChannelSender = {
    async sendMediaItems(items) {
      calls.push(`media:${items.length}`);
    },
    async sendFile(_item, kind: MediaKind) {
      calls.push(`file:${kind}`);
    },
    async sendText(text) {
      texts.push(text);
      calls.push(`text:${text.split('\n')[0]}`);
    },
  };
  return { calls, sender, texts };
}

const mediaStore = {
  async read() {
    return Buffer.from('data');
  },
  async remove() {},
};

describe('createPostProcessor', () => {
  it('uses the rate provider when formatting the published Shop Block', async () => {
    const { sender, texts } = recorder();
    const processor = createPostProcessor({
      sender,
      mediaStore,
      logger,
      rateProvider: {
        async getRates() {
          return { tzsPerUsd: 2_700, zmwPerUsd: 21, mwkPerUsd: 4_000 };
        },
      },
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });

    await processor(
      job({
        batchId: 'rates-1',
        groupId: '1203@g.us',
        groupName: 'Shop',
        channelId: '999@newsletter',
        createdAt: 1,
        messages: [message({ text: 'TSh 27,000' })],
      }),
    );

    assert.match(
      texts[0] ?? '',
      /🇹🇿\sTSh\s27,000 🇺🇸\sUSD\s10 🇿🇲\sZMW\s210 🇲🇼\sMWK\s40,000/,
    );
  });

  it('publishes the seller price without conversions when no rates are available', async () => {
    const { sender, texts } = recorder();
    const processor = createPostProcessor({
      sender,
      mediaStore,
      logger,
      rateProvider: noRates,
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });

    await processor(
      job({
        batchId: 'rates-2',
        groupId: '1203@g.us',
        groupName: 'Shop',
        channelId: '999@newsletter',
        createdAt: 1,
        messages: [message({ text: 'TSh 27,000' })],
      }),
    );

    assert.match(texts[0] ?? '', /🇹🇿\sTSh\s27,000/);
    assert.doesNotMatch(texts[0] ?? '', /🇺🇸 USD|🇿🇲 ZMW|🇲🇼 MWK/);
  });

  it('sends album images before other files and the formatted text block', async () => {
    const { calls, sender } = recorder();
    const processor = createPostProcessor({
      sender,
      mediaStore,
      logger,
      rateProvider: noRates,
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });

    const data = job({
      batchId: 'b1',
      groupId: '1203@g.us',
      groupName: 'Kariakoo Shoes',
      channelId: '999@newsletter',
      createdAt: 1,
      messages: [
        message({
          id: 'img1',
          albumId: 'album-1',
          media: { path: 'media/1.jpg', mimetype: 'image/jpeg', filename: null, kind: 'image' },
        }),
        message({
          id: 'img2',
          albumId: 'album-1',
          media: { path: 'media/2.jpg', mimetype: 'image/jpeg', filename: null, kind: 'image' },
        }),
        message({
          id: 'pdf',
          media: {
            path: 'media/doc.pdf',
            mimetype: 'application/pdf',
            filename: 'price-list.pdf',
            kind: 'document',
          },
        }),
        message({ id: 'txt', text: 'TSh 45,000' }),
      ],
    });

    await processor(data);

    assert.deepEqual(calls, ['media:1', 'media:1', 'file:document', "text:*🏪 Shop's name:*"]);
    assert.equal(data.data.mediaDone, true);
    assert.equal(data.data.textDone, true);
  });

  it('skips media on retry when it was already published', async () => {
    const { calls, sender } = recorder();
    const processor = createPostProcessor({
      sender,
      mediaStore,
      logger,
      rateProvider: noRates,
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });

    await processor(
      job({
        batchId: 'b2',
        groupId: '1203@g.us',
        groupName: 'Shop',
        channelId: '999@newsletter',
        createdAt: 1,
        mediaDone: true,
        messages: [
          message({
            id: 'img1',
            media: { path: 'media/1.jpg', mimetype: 'image/jpeg', filename: null, kind: 'image' },
          }),
        ],
      }),
    );

    assert.deepEqual(calls, ["text:*🏪 Shop's name:*"]);
  });

  it('still posts the text block when a media file is missing on disk', async () => {
    const { calls, sender } = recorder();
    const processor = createPostProcessor({
      sender,
      mediaStore: {
        async read() {
          throw new Error('ENOENT');
        },
        async remove() {},
      },
      logger,
      rateProvider: noRates,
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });

    await processor(
      job({
        batchId: 'b3',
        groupId: '1203@g.us',
        groupName: 'Shop',
        channelId: '999@newsletter',
        createdAt: 1,
        messages: [
          message({
            id: 'img1',
            media: { path: 'media/1.jpg', mimetype: 'image/jpeg', filename: null, kind: 'image' },
          }),
        ],
      }),
    );

    assert.deepEqual(calls, ["text:*🏪 Shop's name:*"]);
  });

  it('does not resend the Shop Block when it was already published', async () => {
    const { calls, sender } = recorder();
    const processor = createPostProcessor({
      sender,
      mediaStore,
      logger,
      rateProvider: noRates,
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });

    await processor(
      job({
        batchId: 'b6',
        groupId: '1203@g.us',
        groupName: 'Shop',
        channelId: '999@newsletter',
        createdAt: 1,
        mediaDone: true,
        textDone: true,
        messages: [message({ text: 'already sent' })],
      }),
    );

    assert.deepEqual(calls, []);
  });

  it('deletes media and message contents after successful publishing', async (t) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'ratlos-publisher-'));
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    const store = new MediaStore(dataDir);
    const storedMedia = await store.save(
      'img1',
      { mimetype: 'image/jpeg', data: Buffer.from('image').toString('base64') },
      'image',
    );
    const { sender } = recorder();
    const publishJob = job({
      batchId: 'b4',
      groupId: '1203@g.us',
      groupName: 'Shop',
      channelId: '999@newsletter',
      createdAt: 1,
      messages: [message({ id: 'img1', media: storedMedia })],
    });
    const processor = createPostProcessor({
      sender,
      mediaStore: store,
      logger,
      rateProvider: noRates,
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });

    await processor(publishJob);

    await assert.rejects(store.read(storedMedia.path), { code: 'ENOENT' });
    assert.deepEqual(publishJob.data.messages, []);
    assert.deepEqual(publishJob.data.sentMediaIds, []);
  });

  it('retains media when publishing fails so the job can retry', async (t) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'ratlos-publisher-'));
    t.after(() => rm(dataDir, { recursive: true, force: true }));
    const store = new MediaStore(dataDir);
    const storedMedia = await store.save(
      'img1',
      { mimetype: 'image/jpeg', data: Buffer.from('image').toString('base64') },
      'image',
    );
    const processor = createPostProcessor({
      sender: {
        async sendMediaItems() {
          throw new Error('channel unavailable');
        },
        async sendFile() {},
        async sendText() {},
      },
      mediaStore: store,
      logger,
      rateProvider: noRates,
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });

    await assert.rejects(
      processor(
        job({
          batchId: 'b5',
          groupId: '1203@g.us',
          groupName: 'Shop',
          channelId: '999@newsletter',
          createdAt: 1,
          messages: [message({ id: 'img1', media: storedMedia })],
        }),
      ),
      /channel unavailable/,
    );
    assert.deepEqual(await store.read(storedMedia.path), Buffer.from('image'));
  });

  it('does not resend media items acknowledged before a detached-frame failure', async () => {
    const delivered: string[] = [];
    let failSecondItem = true;
    const sender: ChannelSender = {
      async sendMediaItems(items) {
        for (const item of items) {
          if (item.filename === 'second.jpg' && failSecondItem) {
            failSecondItem = false;
            throw new Error('Attempted to use detached Frame');
          }
          delivered.push(item.filename ?? '');
        }
      },
      async sendFile() {},
      async sendText() {},
    };
    const processor = createPostProcessor({
      sender,
      mediaStore,
      logger,
      rateProvider: noRates,
      defaultCurrency: 'TSh',
      albumChunkSize: 10,
      mediaToTextDelayMs: 0,
      postPaceMs: 0,
      sleep: async () => {},
    });
    const publishJob = job({
      batchId: 'b7',
      groupId: '1203@g.us',
      groupName: 'Shop',
      channelId: '999@newsletter',
      createdAt: 1,
      messages: [
        message({
          id: 'img1',
          media: {
            path: 'media/1.jpg',
            mimetype: 'image/jpeg',
            filename: 'first.jpg',
            kind: 'image',
          },
        }),
        message({
          id: 'img2',
          media: {
            path: 'media/2.jpg',
            mimetype: 'image/jpeg',
            filename: 'second.jpg',
            kind: 'image',
          },
        }),
      ],
    });

    await assert.rejects(processor(publishJob), /Attempted to use detached Frame/);
    await processor(publishJob);

    assert.deepEqual(delivered, ['first.jpg', 'second.jpg']);
  });
});

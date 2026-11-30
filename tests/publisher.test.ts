import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import pino from 'pino';
import type { Job } from 'bullmq';
import { createPostProcessor } from '../src/publishing/post-processor';
import type {
  ChannelSender,
  MediaKind,
  MediaPayload,
  PublishJobData,
  StoredMessage,
} from '../src/domain/types';

const logger = pino({ level: 'silent' });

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
  const albums: MediaPayload[][] = [];
  const sender: ChannelSender = {
    async sendAlbum(items) {
      calls.push(`album:${items.length}`);
      albums.push(items);
    },
    async sendFile(_item, kind: MediaKind) {
      calls.push(`file:${kind}`);
    },
    async sendText(text) {
      calls.push(`text:${text.split('\n')[0]}`);
    },
  };
  return { calls, albums, sender };
}

const mediaStore = {
  async read() {
    return Buffer.from('data');
  },
  async remove() {},
};

describe('createPostProcessor', () => {
  it('sends albums, then other files, then the formatted text block', async () => {
    const { calls, sender } = recorder();
    const processor = createPostProcessor({
      sender,
      mediaStore,
      logger,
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
          media: { path: 'media/1.jpg', mimetype: 'image/jpeg', filename: null, kind: 'image' },
        }),
        message({
          id: 'img2',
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

    assert.deepEqual(calls, ['album:2', 'file:document', "text:🏪 Shop's name: Kariakoo Shoes"]);
    assert.equal(data.data.mediaDone, true);
    assert.equal(data.data.textDone, true);
  });

  it('skips media on retry when the album already went out', async () => {
    const { calls, sender } = recorder();
    const processor = createPostProcessor({
      sender,
      mediaStore,
      logger,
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

    assert.deepEqual(calls, ["text:🏪 Shop's name: Shop"]);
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

    assert.deepEqual(calls, ["text:🏪 Shop's name: Shop"]);
  });
});

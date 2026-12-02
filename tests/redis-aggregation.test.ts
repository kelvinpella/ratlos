import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import Redis from 'ioredis';
import pino from 'pino';
import { runAggregationTick, type PostQueue } from '../src/aggregator/tick';
import type { PostBatch, StoredMessage } from '../src/domain/types';
import { RedisMessageBuffer } from '../src/redis/message-buffer';

const logger = pino({ level: 'silent' });
const hasRedisServer = spawnSync('redis-server', ['--version'], { stdio: 'ignore' }).status === 0;

function message(
  id: string,
  groupId: string,
  timestamp: number,
  text: string = id,
  media: StoredMessage['media'] = null,
): StoredMessage {
  return {
    id,
    groupId,
    groupName: `Shop ${groupId}`,
    timestamp,
    senderId: '255754123456@c.us',
    senderPhone: '+255754123456',
    type: 'chat',
    text,
    media,
  };
}

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Could not allocate a local Redis port');
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

async function waitForRedisServer(port: number, server: ChildProcess): Promise<void> {
  const deadline = Date.now() + 5_000;
  let lastError: Error | undefined;

  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`redis-server exited before becoming ready (${server.exitCode})`);
    }

    const socket = createConnection({ host: '127.0.0.1', port });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
      socket.destroy();
      return;
    } catch (error) {
      socket.destroy();
      lastError = error instanceof Error ? error : new Error(String(error));
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  throw new Error('redis-server did not become ready in time', { cause: lastError });
}

describe(
  'Redis-backed group aggregation',
  { skip: hasRedisServer ? false : 'redis-server is not installed' },
  () => {
    let redis: Redis;
    let redisServer: ChildProcess;
    let now: number;
    let buffer: RedisMessageBuffer;

    before(async () => {
      const port = await unusedPort();
      redisServer = spawn(
        'redis-server',
        ['--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no'],
        { stdio: 'ignore' },
      );
      await waitForRedisServer(port, redisServer);
      redis = new Redis({
        host: '127.0.0.1',
        port,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        retryStrategy: (attempt) => (attempt > 20 ? null : 50),
      });
      await redis.connect();
    });

    after(async () => {
      if (redis) await redis.quit();
      if (redisServer?.exitCode === null) {
        const exited = new Promise<void>((resolve) => {
          redisServer.once('exit', () => resolve());
        });
        redisServer.kill('SIGTERM');
        await exited;
      }
    });

    beforeEach(async () => {
      await redis.flushdb();
      now = 1_000;
      buffer = new RedisMessageBuffer(redis, () => now);
    });

    it('flushes only the idle group and never queues its messages again', async () => {
      const groupA = '1203@g.us';
      const groupB = '1204@g.us';
      const batches: PostBatch[] = [];
      const queue: PostQueue = {
        async enqueue(batch) {
          batches.push(batch);
          return true;
        },
      };

      await buffer.addMessage(message('a1', groupA, now, 'New shoes'));
      now = 11_000;
      await buffer.addMessage(message('a2', groupA, now, 'TSh 20,000'));
      now = 40_000;
      await buffer.addMessage(message('b1', groupB, now, 'New bags'));

      now = 70_999;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );

      now = 71_000;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        1,
      );
      assert.equal(batches[0]!.groupId, groupA);
      assert.deepEqual(
        batches[0]!.messages.map(({ id }) => id),
        ['a1', 'a2'],
      );
      assert.deepEqual(await redis.lrange(`ratlos:group:${groupA}:messages`, 0, -1), []);
      assert.equal(await redis.exists(`ratlos:group:${groupA}:last-activity`), 0);
      assert.deepEqual(await buffer.pendingGroups(), [groupB]);

      now = 80_000;
      await buffer.addMessage(message('b2', groupB, now, 'Price: 12,000'));
      now = 139_999;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );

      now = 140_000;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        1,
      );
      assert.equal(batches[1]!.groupId, groupB);
      assert.deepEqual(
        batches[1]!.messages.map(({ id }) => id),
        ['b1', 'b2'],
      );
      assert.deepEqual(await redis.lrange(`ratlos:group:${groupB}:messages`, 0, -1), []);

      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );
      assert.equal(batches.length, 2);
      assert.deepEqual(await buffer.pendingGroups(), []);
    });

    it('restores a claimed group after enqueue fails and retries it once', async () => {
      const groupId = '1205@g.us';
      const batches: PostBatch[] = [];
      let attempts = 0;
      const queue: PostQueue = {
        async enqueue(batch) {
          attempts += 1;
          if (attempts === 1) throw new Error('temporary queue failure');
          batches.push(batch);
          return true;
        },
      };

      await buffer.addMessage(message('retry-me', groupId, now, 'TSh 25,000'));
      now = 61_000;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );
      assert.equal(
        (await redis.lrange(`ratlos:group:${groupId}:messages`, 0, -1)).length,
        1,
      );

      now = 120_999;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );
      now = 121_000;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        1,
      );
      assert.equal(batches.length, 1);
      assert.deepEqual(await redis.lrange(`ratlos:group:${groupId}:messages`, 0, -1), []);
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );
      assert.equal(batches.length, 1);
    });

    it('holds an unpriced tail across idle windows until a price marker arrives', async () => {
      const groupId = '1206@g.us';
      const batches: PostBatch[] = [];
      const queue: PostQueue = {
        async enqueue(batch) {
          batches.push(batch);
          return true;
        },
      };

      await buffer.addMessage(
        message('photo', groupId, now, '', {
          path: 'media/photo.jpg',
          mimetype: 'image/jpeg',
          filename: null,
          kind: 'image',
        }),
      );
      now = 10_000;
      await buffer.addMessage(message('description', groupId, now, 'Blue cotton shirts'));
      now = 70_000;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );
      assert.equal(batches.length, 0);
      assert.deepEqual(await buffer.pendingGroups(), []);
      assert.equal(await redis.llen(`ratlos:group:${groupId}:pending`), 2);

      now = 80_000;
      await buffer.addMessage(message('price', groupId, now, 'TSh 45,000'));
      now = 90_000;
      await buffer.addMessage(message('delayed-description', groupId, 70_000, 'Extra sizes'));
      now = 149_999;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );
      now = 150_000;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        1,
      );
      assert.deepEqual(
        batches[0]!.messages.map(({ id }) => id),
        ['photo', 'description', 'delayed-description', 'price'],
      );
      assert.equal(batches[0]!.messages[0]!.media?.path, 'media/photo.jpg');
      assert.equal(await redis.llen(`ratlos:group:${groupId}:pending`), 0);
    });

    it('keeps album siblings with their price child across Redis aggregation cycles', async () => {
      const groupId = '1210@g.us';
      const albumId = JSON.stringify([
        groupId,
        'album-parent',
        '255754123456@c.us',
        false,
      ]);
      const batches: PostBatch[] = [];
      const queue: PostQueue = {
        async enqueue(batch) {
          batches.push(batch);
          return true;
        },
      };
      const albumImage = (id: string, timestamp: number, text: string): StoredMessage => ({
        ...message(id, groupId, timestamp, text, {
          path: `media/${id}.jpg`,
          mimetype: 'image/jpeg',
          filename: `${id}.jpg`,
          kind: 'image',
        }),
        type: 'image',
        albumId,
      });

      await buffer.addMessage(albumImage('album-first', now, ''));
      now += 1_000;
      await buffer.addMessage(albumImage('album-caption', now, 'TSh 20,000'));
      now += 1_000;
      await buffer.addMessage(albumImage('album-sibling', now, ''));
      now += 1_000;
      await buffer.addMessage(message('pending-tail', groupId, now, 'More colors'));
      now += 60_000;

      assert.equal(
        await runAggregationTick({
          buffer,
          queue,
          inactivityMs: 60_000,
          logger,
          now: () => now,
        }),
        1,
      );
      assert.deepEqual(
        batches[0]!.messages.map(({ id }) => id),
        ['album-first', 'album-caption', 'album-sibling'],
      );
      assert.deepEqual(
        batches[0]!.messages.map(({ albumId: storedAlbumId }) => storedAlbumId),
        [albumId, albumId, albumId],
      );
      assert.equal(await redis.llen(`ratlos:group:${groupId}:pending`), 1);
      assert.equal(
        await runAggregationTick({
          buffer,
          queue,
          inactivityMs: 60_000,
          logger,
          now: () => now,
        }),
        0,
      );

      now += 1_000;
      await buffer.addMessage(message('tail-price', groupId, now, 'TSh 30,000'));
      now += 60_000;
      assert.equal(
        await runAggregationTick({
          buffer,
          queue,
          inactivityMs: 60_000,
          logger,
          now: () => now,
        }),
        1,
      );
      assert.deepEqual(
        batches.map((batch) => batch.messages.map(({ id }) => id)),
        [
          ['album-first', 'album-caption', 'album-sibling'],
          ['pending-tail', 'tail-price'],
        ],
      );
      assert.equal(await redis.llen(`ratlos:group:${groupId}:pending`), 0);
      assert.equal(
        await runAggregationTick({
          buffer,
          queue,
          inactivityMs: 60_000,
          logger,
          now: () => now,
        }),
        0,
      );
      assert.equal(batches.length, 2);
    });

    it('queues one timestamp-ordered Post for every price marker and leaves the tail pending', async () => {
      const groupId = '1207@g.us';
      const batches: PostBatch[] = [];
      const queue: PostQueue = {
        async enqueue(batch) {
          batches.push(batch);
          return true;
        },
      };

      await buffer.addMessage(message('photo-1', groupId, now, '', {
        path: 'media/1.jpg',
        mimetype: 'image/jpeg',
        filename: null,
        kind: 'image',
      }));
      now += 1_000;
      await buffer.addMessage(message('description-1', groupId, now, 'Blue shirt'));
      now += 1_000;
      await buffer.addMessage(message('price-1', groupId, now, 'TSh 45,000'));
      await buffer.addMessage(message('late-description', groupId, now - 500, 'Cotton fabric'));
      now += 1_000;
      await buffer.addMessage(message('price-only', groupId, now, 'USD 12'));
      now += 1_000;
      await buffer.addMessage(
        message('caption-price', groupId, now, 'USD 18', {
          path: 'media/caption.jpg',
          mimetype: 'image/jpeg',
          filename: null,
          kind: 'image',
        }),
      );
      now += 1_000;
      await buffer.addMessage(message('unpriced-tail', groupId, now, 'More sizes available'));

      now += 60_000;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        3,
      );
      assert.deepEqual(
        batches.map((batch) => batch.messages.map(({ id }) => id)),
        [
          ['photo-1', 'description-1', 'late-description', 'price-1'],
          ['price-only'],
          ['caption-price'],
        ],
      );
      assert.equal(await redis.llen(`ratlos:group:${groupId}:pending`), 1);
      assert.deepEqual(await buffer.pendingGroups(), []);
    });

    it('restores not-yet-enqueued price chunks after a later enqueue fails', async () => {
      const groupId = '1208@g.us';
      const batches: PostBatch[] = [];
      let attempts = 0;
      const queue: PostQueue = {
        async enqueue(batch) {
          attempts += 1;
          if (attempts === 2) throw new Error('temporary queue failure');
          batches.push(batch);
          return true;
        },
      };

      await buffer.addMessage(message('price-1', groupId, now, 'TSh 10,000'));
      now += 1_000;
      await buffer.addMessage(message('price-2', groupId, now, 'TSh 20,000'));
      now += 60_000;

      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        1,
      );
      assert.deepEqual(batches.map(({ messages }) => messages.map(({ id }) => id)), [['price-1']]);
      assert.deepEqual(
        (await redis.lrange(`ratlos:group:${groupId}:messages`, 0, -1)).map(
          (payload) => (JSON.parse(payload) as StoredMessage).id,
        ),
        ['price-2'],
      );

      now += 60_000;
      assert.equal(
        await runAggregationTick({
          buffer,
          queue: {
            async enqueue(batch) {
              batches.push(batch);
              return true;
            },
          },
          inactivityMs: 60_000,
          logger,
          now: () => now,
        }),
        1,
      );
      assert.deepEqual(
        batches.map(({ messages }) => messages.map(({ id }) => id)),
        [['price-1'], ['price-2']],
      );
    });

    it('puts messages delivered after a published marker into the next chunk', async () => {
      const groupId = '1209@g.us';
      const batches: PostBatch[] = [];
      const queue: PostQueue = {
        async enqueue(batch) {
          batches.push(batch);
          return true;
        },
      };

      await buffer.addMessage(message('first-price', groupId, now, 'TSh 10,000'));
      now += 60_000;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        1,
      );
      assert.deepEqual(batches.map(({ messages }) => messages.map(({ id }) => id)), [
        ['first-price'],
      ]);

      now += 1_000;
      await buffer.addMessage(message('late-description', groupId, 500, 'Cotton shirts'));
      now += 1_000;
      await buffer.addMessage(message('next-price', groupId, now, 'TSh 20,000'));
      now += 59_999;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        0,
      );
      now += 1;
      assert.equal(
        await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger, now: () => now }),
        1,
      );
      assert.deepEqual(
        batches.map(({ messages }) => messages.map(({ id }) => id)),
        [['first-price'], ['late-description', 'next-price']],
      );
    });
  },
);

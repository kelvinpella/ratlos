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

function message(id: string, groupId: string, timestamp: number): StoredMessage {
  return {
    id,
    groupId,
    groupName: `Shop ${groupId}`,
    timestamp,
    senderId: '255754123456@c.us',
    senderPhone: '+255754123456',
    type: 'chat',
    text: id,
    media: null,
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

      await buffer.addMessage(message('a1', groupA, now));
      now = 11_000;
      await buffer.addMessage(message('a2', groupA, now));
      now = 40_000;
      await buffer.addMessage(message('b1', groupB, now));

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
      await buffer.addMessage(message('b2', groupB, now));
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

      await buffer.addMessage(message('retry-me', groupId, now));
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
  },
);

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import pino from 'pino';
import { runAggregationTick } from '../src/aggregator/tick';
import type { PostBatch, StoredMessage } from '../src/domain/types';
import type { MessageBuffer } from '../src/redis/message-buffer';
import type { PostQueue } from '../src/aggregator/tick';

const logger = pino({ level: 'silent' });

function message(id: string, timestamp: number, text: string): StoredMessage {
  return {
    id,
    groupId: '1203@g.us',
    groupName: 'Kariakoo Shoes',
    timestamp,
    senderId: '255754123456@c.us',
    senderPhone: '+255754123456',
    type: 'chat',
    text,
    media: null,
  };
}

class FakeBuffer implements MessageBuffer {
  released = new Set<string>();
  restored: { groupId: string; payloads: string[] }[] = [];
  retained: { groupId: string; payloads: string[] }[] = [];

  constructor(
    private readonly groups: string[],
    private readonly claims: Record<string, string[] | null>,
  ) {}

  async pendingGroups(): Promise<string[]> {
    return this.groups;
  }

  async claimIdleGroup(groupId: string): Promise<string[] | null> {
    return this.claims[groupId] ?? null;
  }

  async releaseLock(groupId: string): Promise<void> {
    this.released.add(groupId);
  }

  async restoreMessages(groupId: string, payloads: string[]): Promise<void> {
    this.restored.push({ groupId, payloads });
  }

  async retainPendingMessages(groupId: string, payloads: string[]): Promise<void> {
    this.retained.push({ groupId, payloads });
  }
}

describe('runAggregationTick', () => {
  it('only enqueues groups that were idle, with messages in timestamp order', async () => {
    const buffer = new FakeBuffer(['idle@g.us', 'active@g.us'], {
      'idle@g.us': [
        JSON.stringify(message('b', 2, 'TSh 20,000')),
        JSON.stringify(message('a', 1, 'New shoes')),
      ],
      'active@g.us': null,
    });
    const batches: PostBatch[] = [];
    const queue: PostQueue = {
      async enqueue(batch) {
        batches.push(batch);
        return true;
      },
    };

    const count = await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger });

    assert.equal(count, 1);
    assert.equal(batches.length, 1);
    assert.deepEqual(
      batches[0]!.messages.map((m) => m.id),
      ['a', 'b'],
    );
    assert.equal(batches[0]!.groupName, 'Kariakoo Shoes');
    assert.equal(buffer.released.has('idle@g.us'), true);
    assert.equal(buffer.released.has('active@g.us'), false);
  });

  it('restores messages when enqueueing fails', async () => {
    const payloads = [JSON.stringify(message('a', 1, 'TSh 25,000'))];
    const buffer = new FakeBuffer(['idle@g.us'], { 'idle@g.us': payloads });
    const queue: PostQueue = {
      async enqueue() {
        throw new Error('redis down');
      },
    };

    const count = await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger });

    assert.equal(count, 0);
    assert.deepEqual(buffer.restored, [{ groupId: 'idle@g.us', payloads }]);
    assert.equal(buffer.released.has('idle@g.us'), true);
  });

  it('drops corrupt buffer entries instead of failing the batch', async () => {
    const buffer = new FakeBuffer(['idle@g.us'], {
      'idle@g.us': ['not-json', JSON.stringify(message('a', 1, 'TSh 25,000'))],
    });
    const batches: PostBatch[] = [];
    const queue: PostQueue = {
      async enqueue(batch) {
        batches.push(batch);
        return true;
      },
    };

    await runAggregationTick({ buffer, queue, inactivityMs: 60_000, logger });
    assert.deepEqual(
      batches[0]!.messages.map((m) => m.id),
      ['a'],
    );
  });
});

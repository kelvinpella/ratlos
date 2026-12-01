import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { StoredMessage } from '../domain/types';

const GROUPS_KEY = 'ratlos:groups';
const SEEN_TTL_SECONDS = 24 * 60 * 60;
const LOCK_TTL_MS = 30_000;

const CLAIM_SCRIPT = `
local last = tonumber(redis.call('GET', KEYS[3]) or '0')
if last == 0 then
  if redis.call('LLEN', KEYS[1]) == 0 then
    redis.call('DEL', KEYS[3])
    redis.call('SREM', KEYS[5], ARGV[5])
  end
  return nil
end
if (tonumber(ARGV[1]) - last) < tonumber(ARGV[2]) then return nil end
local lock = redis.call('SET', KEYS[4], ARGV[4], 'NX', 'PX', ARGV[3])
if not lock then return nil end
local items = redis.call('LRANGE', KEYS[2], 0, -1)
local active = redis.call('LRANGE', KEYS[1], 0, -1)
for _, item in ipairs(active) do
  table.insert(items, item)
end
redis.call('DEL', KEYS[1])
redis.call('DEL', KEYS[2])
redis.call('DEL', KEYS[3])
redis.call('SREM', KEYS[5], ARGV[5])
return items
`;

const RETAIN_PENDING_SCRIPT = `
for i = 2, #ARGV do
  redis.call('RPUSH', KEYS[1], ARGV[i])
end
if redis.call('LLEN', KEYS[2]) > 0 then
  redis.call('SADD', KEYS[3], ARGV[1])
else
  redis.call('SREM', KEYS[3], ARGV[1])
  redis.call('DEL', KEYS[4])
end
return 1
`;

function messagesKey(groupId: string): string {
  return `ratlos:group:${groupId}:messages`;
}

function pendingKey(groupId: string): string {
  return `ratlos:group:${groupId}:pending`;
}

function activityKey(groupId: string): string {
  return `ratlos:group:${groupId}:last-activity`;
}

function lockKey(groupId: string): string {
  return `ratlos:group:${groupId}:lock`;
}

/**
 * Hot buffer between WhatsApp ingest and the BullMQ publish queue.
 * Messages are appended per group; the aggregator claims a group only when
 * it has been inactive long enough.
 */
export interface MessageBuffer {
  pendingGroups(): Promise<string[]>;
  claimIdleGroup(groupId: string, inactivityMs: number, now?: number): Promise<string[] | null>;
  releaseLock(groupId: string): Promise<void>;
  restoreMessages(groupId: string, payloads: string[]): Promise<void>;
  retainPendingMessages(groupId: string, payloads: string[]): Promise<void>;
}

export class RedisMessageBuffer implements MessageBuffer {
  constructor(
    private readonly redis: Redis,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns true if this message id has not been seen before. */
  async markSeen(messageId: string): Promise<boolean> {
    const result = await this.redis.set(
      `ratlos:seen:${messageId}`,
      '1',
      'EX',
      SEEN_TTL_SECONDS,
      'NX',
    );
    return result === 'OK';
  }

  async addMessage(message: StoredMessage): Promise<void> {
    const groupKey = messagesKey(message.groupId);
    const results = await this.redis
      .multi()
      .rpush(groupKey, JSON.stringify(message))
      .set(activityKey(message.groupId), String(this.now()))
      .sadd(GROUPS_KEY, message.groupId)
      .exec();

    if (!results) throw new Error('Redis transaction aborted while buffering message');
    for (const [error] of results) {
      if (error) throw error;
    }
  }

  async pendingGroups(): Promise<string[]> {
    return this.redis.smembers(GROUPS_KEY);
  }

  async claimIdleGroup(
    groupId: string,
    inactivityMs: number,
    now: number = Date.now(),
  ): Promise<string[] | null> {
    const result = (await this.redis.eval(
      CLAIM_SCRIPT,
      5,
      messagesKey(groupId),
      pendingKey(groupId),
      activityKey(groupId),
      lockKey(groupId),
      GROUPS_KEY,
      String(now),
      String(inactivityMs),
      String(LOCK_TTL_MS),
      randomUUID(),
      groupId,
    )) as string[] | null;

    if (result === null) return null;
    return result;
  }

  async releaseLock(groupId: string): Promise<void> {
    await this.redis.del(lockKey(groupId));
  }

  async restoreMessages(groupId: string, payloads: string[]): Promise<void> {
    if (payloads.length === 0) return;
    const groupKey = messagesKey(groupId);
    const transaction = this.redis.multi();
    for (let index = payloads.length - 1; index >= 0; index -= 1) {
      transaction.lpush(groupKey, payloads[index]!);
    }
    transaction.set(activityKey(groupId), String(this.now()));
    transaction.sadd(GROUPS_KEY, groupId);
    const results = await transaction.exec();

    if (!results) throw new Error('Redis transaction aborted while restoring messages');
    for (const [error] of results) {
      if (error) throw error;
    }
  }

  async retainPendingMessages(groupId: string, payloads: string[]): Promise<void> {
    if (payloads.length === 0) return;
    await this.redis.eval(
      RETAIN_PENDING_SCRIPT,
      4,
      pendingKey(groupId),
      messagesKey(groupId),
      GROUPS_KEY,
      activityKey(groupId),
      groupId,
      ...payloads,
    );
  }
}

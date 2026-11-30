import { createHash } from 'node:crypto';
import type { PostBatch, StoredMessage } from '../domain/types';

/** Builds the per-group batch that becomes one channel post. */
export function buildBatch(
  groupId: string,
  messages: StoredMessage[],
  now: number = Date.now(),
): PostBatch {
  const ordered = [...messages].sort((a, b) => a.timestamp - b.timestamp);
  const ids = ordered.map((message) => message.id).join('|');
  const batchId = createHash('sha1').update(`${groupId}|${ids}`).digest('hex').slice(0, 16);

  return {
    batchId,
    groupId,
    groupName: [...ordered].reverse().find((message) => message.groupName)?.groupName ?? groupId,
    messages: ordered,
    createdAt: now,
  };
}

export function parseStoredMessages(payloads: readonly string[]): StoredMessage[] {
  const messages: StoredMessage[] = [];
  for (const payload of payloads) {
    try {
      const parsed = JSON.parse(payload) as StoredMessage;
      if (parsed?.id && parsed?.groupId) messages.push(parsed);
    } catch {
      // Ignore corrupt buffer entries rather than losing the whole batch.
    }
  }
  return messages;
}

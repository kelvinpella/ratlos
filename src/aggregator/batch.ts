import { createHash } from 'node:crypto';
import type { PostBatch, StoredMessage } from '../domain/types';
import { extractPrices } from '../domain/prices';

export interface PriceDelimitedChunks {
  chunks: StoredMessage[][];
  tail: StoredMessage[];
}

/**
 * Splits chronologically ordered messages at each price-bearing message.
 * Messages after the last marker remain pending for a later aggregation tick.
 */
export function splitAtPriceMarkers(messages: StoredMessage[]): PriceDelimitedChunks {
  const ordered = [...messages].sort((a, b) => a.timestamp - b.timestamp);
  const chunks: StoredMessage[][] = [];
  let current: StoredMessage[] = [];

  for (const message of ordered) {
    current.push(message);
    if (extractPrices(message.text).length > 0) {
      chunks.push(current);
      current = [];
    }
  }

  return { chunks, tail: current };
}

/** Builds the queue payload for one Product Chunk. */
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

import { createHash } from 'node:crypto';
import type { PostBatch, StoredMessage } from '../domain/types';
import { extractPrices } from '../domain/prices';

export interface PriceDelimitedChunks {
  chunks: StoredMessage[][];
  tail: StoredMessage[];
}

function orderedMessageUnits(messages: StoredMessage[]): StoredMessage[][] {
  const ordered = [...messages].sort((a, b) => a.timestamp - b.timestamp);
  const albumMessages = new Map<string, StoredMessage[]>();

  for (const message of ordered) {
    if (!message.albumId) continue;
    const siblings = albumMessages.get(message.albumId) ?? [];
    siblings.push(message);
    albumMessages.set(message.albumId, siblings);
  }

  const emitted = new Set<StoredMessage>();
  const units: StoredMessage[][] = [];

  for (const message of ordered) {
    if (emitted.has(message)) continue;
    const siblings = message.albumId ? albumMessages.get(message.albumId) : undefined;
    const unit = siblings && siblings.length > 1 ? siblings : [message];
    units.push(unit);
    for (const sibling of unit) emitted.add(sibling);
  }

  return units;
}

/**
 * Splits messages at price markers, closing album units only after all siblings.
 * Messages after the last marker remain pending for a later aggregation tick.
 */
export function splitAtPriceMarkers(messages: StoredMessage[]): PriceDelimitedChunks {
  const chunks: StoredMessage[][] = [];
  let current: StoredMessage[] = [];

  for (const unit of orderedMessageUnits(messages)) {
    current.push(...unit);
    if (unit.some((message) => extractPrices(message.text).length > 0)) {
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

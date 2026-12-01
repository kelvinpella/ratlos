import type { Logger } from 'pino';
import type { PostBatch, StoredMessage } from '../domain/types';
import type { MessageBuffer } from '../redis/message-buffer';
import { buildBatch, splitAtPriceMarkers } from './batch';

export interface PostQueue {
  enqueue(batch: PostBatch): Promise<boolean>;
}

export interface TickDeps {
  buffer: MessageBuffer;
  queue: PostQueue;
  inactivityMs: number;
  logger: Logger;
  now?: () => number;
}

/**
 * Claims every idle group's messages, enqueues a Post for each price-delimited
 * chunk, and retains messages after the final price marker.
 * Returns the number of Posts enqueued.
 */
export async function runAggregationTick(deps: TickDeps): Promise<number> {
  const now = deps.now?.() ?? Date.now();
  const groups = await deps.buffer.pendingGroups();
  let enqueued = 0;

  for (const groupId of groups) {
    let claimed: string[] | null;
    try {
      claimed = await deps.buffer.claimIdleGroup(groupId, deps.inactivityMs, now);
    } catch (error) {
      deps.logger.error({ groupId, error }, 'failed to claim idle group');
      continue;
    }

    if (claimed === null) continue;

    try {
      const payloadById = new Map<string, string>();
      const messages: StoredMessage[] = [];
      for (const payload of claimed) {
        try {
          const message = JSON.parse(payload) as StoredMessage;
          if (message?.id && message?.groupId) {
            messages.push(message);
            payloadById.set(message.id, payload);
          }
        } catch {
          // Ignore corrupt buffer entries rather than losing valid messages.
        }
      }

      const { chunks, tail } = splitAtPriceMarkers(messages);
      let failedAt = chunks.length;

      for (let index = 0; index < chunks.length; index += 1) {
        const batch = buildBatch(groupId, chunks[index]!, now);
        try {
          const accepted = await deps.queue.enqueue(batch);
          if (!accepted) throw new Error('Queue did not accept the price-delimited Post');
          enqueued += 1;
          deps.logger.info(
            {
              groupId,
              groupName: batch.groupName,
              batchId: batch.batchId,
              messages: batch.messages.length,
              media: batch.messages.filter((message) => message.media).length,
            },
            'queued price-delimited group batch',
          );
        } catch (error) {
          failedAt = index;
          deps.logger.error(
            { groupId, batchId: batch.batchId, error },
            'failed to enqueue batch; restoring unqueued messages',
          );
          break;
        }
      }

      if (failedAt < chunks.length) {
        const unqueuedMessages = [...chunks.slice(failedAt).flat(), ...tail];
        await deps.buffer.restoreMessages(
          groupId,
          unqueuedMessages.flatMap((message) => {
            const payload = payloadById.get(message.id);
            return payload ? [payload] : [];
          }),
        );
      } else {
        await deps.buffer.retainPendingMessages(
          groupId,
          tail.flatMap((message) => {
            const payload = payloadById.get(message.id);
            return payload ? [payload] : [];
          }),
        );
      }
    } finally {
      await deps.buffer.releaseLock(groupId);
    }
  }

  return enqueued;
}

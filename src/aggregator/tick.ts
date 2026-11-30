import type { Logger } from 'pino';
import type { PostBatch } from '../domain/types';
import type { MessageBuffer } from '../redis/message-buffer';
import { buildBatch, parseStoredMessages } from './batch';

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
 * Claims every group whose last message is older than the inactivity window,
 * turns its messages into one batch, and enqueues it for publishing.
 * Returns the number of batches enqueued.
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

    const messages = parseStoredMessages(claimed);
    if (messages.length === 0) {
      await deps.buffer.releaseLock(groupId);
      continue;
    }

    const batch = buildBatch(groupId, messages, now);
    try {
      await deps.queue.enqueue(batch);
      enqueued += 1;
      deps.logger.info(
        {
          groupId,
          groupName: batch.groupName,
          batchId: batch.batchId,
          messages: batch.messages.length,
          media: batch.messages.filter((message) => message.media).length,
        },
        'queued group batch for publishing',
      );
    } catch (error) {
      deps.logger.error(
        { groupId, batchId: batch.batchId, error },
        'failed to enqueue batch; restoring messages',
      );
      await deps.buffer.restoreMessages(groupId, claimed);
    } finally {
      await deps.buffer.releaseLock(groupId);
    }
  }

  return enqueued;
}

import { Queue } from 'bullmq';
import type { Logger } from 'pino';
import type { RedisConnectionOptions } from '../redis/connection';
import type { PostBatch, PublishJobData } from '../domain/types';
import type { PostQueue } from '../aggregator/tick';

export const PUBLISH_QUEUE = 'ratlos-publish';

export function createPublishQueue(connection: RedisConnectionOptions): Queue<PublishJobData> {
  return new Queue<PublishJobData>(PUBLISH_QUEUE, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: 7 * 24 * 60 * 60, count: 1_000 },
      removeOnFail: false,
    },
  });
}

export class BullPostQueue implements PostQueue {
  constructor(
    private readonly queue: Queue<PublishJobData>,
    private readonly channelId: string,
    private readonly logger: Logger,
  ) {}

  async enqueue(batch: PostBatch): Promise<boolean> {
    const jobId = `post-${batch.batchId}`;
    await this.queue.add('publish-post', { ...batch, channelId: this.channelId }, { jobId });
    this.logger.debug({ jobId, groupId: batch.groupId }, 'batch added to publish queue');
    return true;
  }
}

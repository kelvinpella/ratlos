import { Worker } from 'bullmq';
import type { Logger } from 'pino';
import type { ChannelSender, PublishJobData } from '../domain/types';
import type { DefaultCurrency } from '../config';
import type { RateProvider } from '../currency/rate-provider';
import type { MediaStore } from '../media/media-store';
import type { RedisConnectionOptions } from '../redis/connection';
import { createPostProcessor, type PostProcessorDeps } from '../publishing/post-processor';
import { PUBLISH_QUEUE } from './publish-queue';

export interface PublisherWorkerOptions {
  connection: RedisConnectionOptions;
  sender: ChannelSender;
  mediaStore: Pick<MediaStore, 'read' | 'remove'>;
  logger: Logger;
  rateProvider: Pick<RateProvider, 'getRates'>;
  defaultCurrency: DefaultCurrency;
  albumChunkSize: number;
  mediaToTextDelayMs: number;
  postPaceMs: number;
  sleep?: PostProcessorDeps['sleep'];
}

export function startPublisherWorker(options: PublisherWorkerOptions): Worker<PublishJobData> {
  const processor = createPostProcessor({
    sender: options.sender,
    mediaStore: options.mediaStore,
    logger: options.logger,
    rateProvider: options.rateProvider,
    defaultCurrency: options.defaultCurrency,
    albumChunkSize: options.albumChunkSize,
    mediaToTextDelayMs: options.mediaToTextDelayMs,
    postPaceMs: options.postPaceMs,
    sleep: options.sleep,
  });

  const worker = new Worker<PublishJobData>(PUBLISH_QUEUE, processor, {
    connection: options.connection,
    concurrency: 1,
  });

  worker.on('completed', (job) => {
    options.logger.info({ jobId: job.id, batchId: job.data.batchId }, 'publish job completed');
  });
  worker.on('failed', (job, error) => {
    options.logger.error(
      { jobId: job?.id, batchId: job?.data.batchId, err: error },
      'publish job failed',
    );
  });
  worker.on('error', (error) => {
    options.logger.error({ err: error }, 'publish worker error');
  });

  return worker;
}

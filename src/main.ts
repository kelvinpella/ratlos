import { Queue } from 'bullmq';
import Redis from 'ioredis';
import type { Worker } from 'bullmq';
import type { Logger } from 'pino';
import { loadConfig, ConfigError } from './config';
import { createLogger } from './logger';
import { startAggregationLoop, type AggregationLoop } from './aggregator/loop';
import { ingestMessage, type IncomingMessage } from './ingest/message-handler';
import { MediaStore } from './media/media-store';
import { createPublishQueue, PUBLISH_QUEUE } from './queue/publish-queue';
import { BullPostQueue } from './queue/publish-queue';
import { startPublisherWorker } from './queue/publisher-worker';
import { redisConnectionOptions } from './redis/connection';
import { RedisMessageBuffer } from './redis/message-buffer';
import { WhatsAppChannelSender } from './publishing/channel-sender';
import { createWhatsAppClient } from './whatsapp/client';
import type { PublishJobData } from './domain/types';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  logger.info(
    {
      role: config.role,
      channelId: config.channelId,
      groups: config.groups,
      inactivityMs: config.inactivityMs,
      tickMs: config.aggregatorIntervalMs,
    },
    'starting Ratlos',
  );

  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  redis.on('error', (error) => logger.error({ error }, 'redis connection error'));

  const buffer = new RedisMessageBuffer(redis);
  const mediaStore = new MediaStore(config.dataDir);
  await mediaStore.init();

  const connection = redisConnectionOptions(config.redisUrl);
  const queue = new Queue<PublishJobData>(PUBLISH_QUEUE, { connection });
  const postQueue = new BullPostQueue(queue, config.channelId, logger);

  let loop: AggregationLoop | undefined;
  let worker: Worker<PublishJobData> | undefined;
  let client: ReturnType<typeof createWhatsAppClient> | undefined;
  let shuttingDown = false;

  if (config.role === 'all' || config.role === 'aggregator') {
    loop = startAggregationLoop({
      intervalMs: config.aggregatorIntervalMs,
      inactivityMs: config.inactivityMs,
      buffer,
      queue: postQueue,
      logger,
      mediaStore,
      mediaTtlMs: config.mediaTtlMs,
    });
    logger.info({ intervalMs: config.aggregatorIntervalMs }, 'aggregation loop started');
  }

  if (config.role === 'all' || config.role === 'bridge') {
    client = createWhatsAppClient(config, logger);

    client.on('message', (message) => {
      void ingestMessage(message as unknown as IncomingMessage, {
        markSeen: (id) => buffer.markSeen(id),
        addMessage: (stored) => buffer.addMessage(stored),
        saveMedia: (id, media, kind) => mediaStore.save(id, media, kind),
        resolvePhoneFromLid: async (lid) => {
          const [mapping] = await client!.getContactLidAndPhone([lid]);
          return mapping?.pn ?? null;
        },
        allowlist: config.groups,
        logger,
      }).catch((error: unknown) => {
        logger.error({ error }, 'failed to ingest incoming message');
      });
    });

    client.once('ready', () => {
      worker = startPublisherWorker({
        connection,
        sender: new WhatsAppChannelSender(client!, config.channelId, logger),
        mediaStore,
        logger,
        defaultCurrency: config.defaultCurrency,
        albumChunkSize: config.albumChunkSize,
        mediaToTextDelayMs: config.mediaToTextDelayMs,
        postPaceMs: config.postPaceMs,
      });
      logger.info('publisher worker started');
    });

    client.initialize().catch((error: unknown) => {
      logger.error({ error }, 'WhatsApp client failed to initialize');
      void shutdown('initialize-failed');
    });
  }

  async function shutdown(reason: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ reason }, 'shutting down');

    const close = async (label: string, action: () => Promise<unknown>): Promise<void> => {
      try {
        await action();
      } catch (error) {
        logger.warn({ label, error }, 'error while shutting down');
      }
    };

    await loop?.stop();
    if (worker) await close('worker', () => worker!.close());
    await close('queue', () => queue.close());
    if (client) await close('client', () => client!.destroy());
    await close('redis', () => redis.quit());

    process.exit(0);
  }

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void shutdown(signal);
    });
  }

  process.on('unhandledRejection', (error) => {
    logger.error({ error }, 'unhandled rejection');
  });
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(`Configuration error: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

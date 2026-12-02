import Redis from 'ioredis';
import type { Worker } from 'bullmq';
import type { Logger } from 'pino';
import { loadConfig, ConfigError } from './config';
import { createRateProvider } from './currency/rate-provider';
import { createLogger, logError } from './logger';
import { startAggregationLoop, type AggregationLoop } from './aggregator/loop';
import { ingestMessage, type IncomingMessage } from './ingest/message-handler';
import { MediaStore } from './media/media-store';
import { BullPostQueue, createPublishQueue } from './queue/publish-queue';
import { startPublisherWorker } from './queue/publisher-worker';
import { redisConnectionOptions } from './redis/connection';
import { RedisMessageBuffer } from './redis/message-buffer';
import { WhatsAppChannelSender } from './publishing/channel-sender';
import { createWhatsAppClient, whatsAppProfileDir } from './whatsapp/client';
import { reclaimWhatsAppProfile } from './whatsapp/session-recovery';
import {
  acquireInstanceLock,
  clearInstanceLock,
  InstanceLockError,
} from './runtime/instance-lock';
import { stopProcessTree } from './runtime/process-tree';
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

  const usesWhatsAppSession = config.role === 'all' || config.role === 'bridge';
  if (usesWhatsAppSession) {
    await acquireInstanceLock({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      sessionDir: config.sessionDir,
    });
    await reclaimWhatsAppProfile(whatsAppProfileDir(config), logger);
  }

  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  redis.on('error', (error) => logger.error({ error }, 'redis connection error'));

  const buffer = new RedisMessageBuffer(redis);
  const mediaStore = new MediaStore(config.dataDir);
  await mediaStore.init();

  const connection = redisConnectionOptions(config.redisUrl);
  const queue = createPublishQueue(connection);
  const postQueue = new BullPostQueue(queue, config.channelId, logger);
  const rateProvider = createRateProvider({
    cache: redis,
    logger,
    streetRatezAnonKey: config.streetRatezSupabaseAnonKey,
  });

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
        rateProvider,
        defaultCurrency: config.defaultCurrency,
        albumChunkSize: config.albumChunkSize,
        mediaToTextDelayMs: config.mediaToTextDelayMs,
        postPaceMs: config.postPaceMs,
      });
      logger.info('publisher worker started');
    });

    client.initialize().catch((error: unknown) => {
      logError(logger, error, 'WhatsApp client failed to initialize');
      void shutdown('initialize-failed', 1);
    });
  }

  async function shutdown(reason: string, exitCode = 0): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ reason }, 'shutting down');

    let cleanupFailed = false;
    const close = async (
      label: string,
      action: () => Promise<unknown>,
      timeoutMs = 3_000,
    ): Promise<boolean> => {
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          action(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error(`timed out after ${timeoutMs}ms`)),
              timeoutMs,
            );
          }),
        ]);
        return true;
      } catch (error) {
        cleanupFailed = true;
        logger.warn({ label, error }, 'error while shutting down');
        return false;
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    };

    if (loop) await close('aggregation loop', () => loop!.stop());
    if (worker) await close('worker', () => worker!.close(true));

    const [clientClosed] = await Promise.all([
      close('client', () => client?.destroy() ?? Promise.resolve(), 3_000),
      close('queue', () => queue.close()),
      close('redis', () => redis.quit()),
    ]);

    const browserPid = client?.pupBrowser?.process()?.pid;
    if (!clientClosed && browserPid) {
      await close(
        'WhatsApp browser process tree',
        () => stopProcessTree(browserPid, { gracePeriodMs: 1_000, killWaitMs: 1_000 }),
        2_500,
      );
    }

    if (usesWhatsAppSession) {
      await close('instance lock', () => clearInstanceLock(config.sessionDir, process.pid));
    }

    process.exit(cleanupFailed ? 1 : exitCode);
  }

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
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
  } else if (error instanceof InstanceLockError) {
    console.error(`Startup error: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

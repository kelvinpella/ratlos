import type { Logger } from 'pino';
import type { MediaStore } from '../media/media-store';
import { runAggregationTick, type PostQueue, type TickDeps } from './tick';

export interface AggregationLoopOptions {
  intervalMs: number;
  inactivityMs: number;
  buffer: TickDeps['buffer'];
  queue: PostQueue;
  logger: Logger;
  mediaStore?: MediaStore;
  mediaTtlMs?: number;
}

export interface AggregationLoop {
  stop(): Promise<void>;
}

/**
 * Ticks every AGGREGATOR_INTERVAL_MS. A group is only flushed once its newest
 * message is at least INACTIVITY_MS old, so suppliers get their full window to
 * finish a post even if it spans multiple ticks.
 */
export function startAggregationLoop(options: AggregationLoopOptions): AggregationLoop {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> | null = null;

  const tick = async (): Promise<void> => {
    try {
      const count = await runAggregationTick({
        buffer: options.buffer,
        queue: options.queue,
        inactivityMs: options.inactivityMs,
        logger: options.logger,
      });
      if (count > 0) {
        options.logger.info({ batches: count }, 'aggregation tick complete');
      }
      if (options.mediaStore && options.mediaTtlMs !== undefined) {
        const removed = await options.mediaStore.sweep(options.mediaTtlMs);
        if (removed > 0) {
          options.logger.info({ removed }, 'swept stale media files');
        }
      }
    } catch (error) {
      options.logger.error({ error }, 'aggregation tick failed');
    } finally {
      if (!stopped) {
        timer = setTimeout(() => {
          inFlight = tick();
        }, options.intervalMs);
      }
    }
  };

  timer = setTimeout(() => {
    inFlight = tick();
  }, options.intervalMs);

  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (inFlight) await inFlight;
    },
  };
}

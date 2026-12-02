import type { Job } from 'bullmq';
import type { Logger } from 'pino';
import type { DefaultCurrency } from '../config';
import type { RateProvider } from '../currency/rate-provider';
import type {
  ChannelSender,
  MediaPayload,
  PublishJobData,
  StoredMessage,
} from '../domain/types';
import { formatPost } from '../domain/post';
import type { MediaStore } from '../media/media-store';

export interface PostProcessorDeps {
  sender: ChannelSender;
  mediaStore: Pick<MediaStore, 'read' | 'remove'>;
  logger: Logger;
  rateProvider: Pick<RateProvider, 'getRates'>;
  defaultCurrency: DefaultCurrency;
  albumChunkSize: number;
  mediaToTextDelayMs: number;
  postPaceMs: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

async function loadPayload(
  message: StoredMessage,
  mediaStore: Pick<MediaStore, 'read'>,
  logger: Logger,
): Promise<MediaPayload | null> {
  const media = message.media;
  if (!media) return null;
  try {
    const file = await mediaStore.read(media.path);
    return {
      mimetype: media.mimetype,
      base64: file.toString('base64'),
      filename: media.filename,
    };
  } catch (error) {
    logger.warn({ messageId: message.id, path: media.path, err: error }, 'media file is missing');
    return null;
  }
}

async function sendMedia(
  job: Job<PublishJobData>,
  deps: PostProcessorDeps,
): Promise<number> {
  const data = job.data;
  const imageVideoMessages = data.messages.filter(
    (message) => message.media?.kind === 'image' || message.media?.kind === 'video',
  );
  const fileMessages = data.messages.filter(
    (message) => message.media?.kind === 'audio' || message.media?.kind === 'document',
  );

  let sent = 0;
  const sentMediaIds = new Set(data.sentMediaIds ?? []);

  for (const group of chunk(imageVideoMessages, deps.albumChunkSize)) {
    for (const message of group) {
      if (sentMediaIds.has(message.id)) continue;
      const payload = await loadPayload(message, deps.mediaStore, deps.logger);
      if (!payload) continue;

      await deps.sender.sendMediaItems([payload]);
      sentMediaIds.add(message.id);
      await job.updateData({ ...job.data, sentMediaIds: [...sentMediaIds] });
      sent += 1;
    }
  }

  for (const message of fileMessages) {
    if (sentMediaIds.has(message.id)) continue;
    const payload = await loadPayload(message, deps.mediaStore, deps.logger);
    if (!payload) continue;
    await deps.sender.sendFile(payload, message.media!.kind);
    sentMediaIds.add(message.id);
    await job.updateData({ ...job.data, sentMediaIds: [...sentMediaIds] });
    sent += 1;
  }

  return sent;
}

async function cleanupMedia(data: PublishJobData, deps: PostProcessorDeps): Promise<void> {
  for (const message of data.messages) {
    if (!message.media) continue;
    try {
      await deps.mediaStore.remove(message.media.path);
    } catch (error) {
      deps.logger.warn({ messageId: message.id, err: error }, 'failed to delete published media');
    }
  }
}

/**
 * One job = one group post. Images/videos go first, then audio/documents, then
 * the formatted shop block. Completion flags make retries skip published content.
 */
export function createPostProcessor(deps: PostProcessorDeps) {
  const sleep = deps.sleep ?? defaultSleep;

  return async (job: Job<PublishJobData>): Promise<{ batchId: string; sentMedia: number }> => {
    const data = job.data;
    const mediaCount = data.messages.filter((message) => message.media).length;
    let sentMedia = 0;

    deps.logger.info(
      {
        batchId: data.batchId,
        messageCount: data.messages.length,
        mediaCount,
        mediaAlreadyDone: data.mediaDone === true,
      },
      'processing publish job',
    );

    if (!data.mediaDone) {
      sentMedia = await sendMedia(job, deps);
      await job.updateData({ ...job.data, mediaDone: true });
      if (sentMedia > 0) {
        await sleep(deps.mediaToTextDelayMs);
      }
    }

    if (!data.textDone) {
      const rates = await deps.rateProvider.getRates();
      const text = formatPost(data, deps.defaultCurrency, rates ?? undefined);
      await deps.sender.sendText(text);
      await job.updateData({ ...job.data, textDone: true });
    }

    await cleanupMedia(data, deps);
    await job.updateData({ ...job.data, messages: [], sentMediaIds: [] });
    await sleep(deps.postPaceMs);

    deps.logger.info(
      {
        batchId: data.batchId,
        groupId: data.groupId,
        groupName: data.groupName,
        mediaCount,
        mediaAlreadyDone: data.mediaDone === true,
        sentMedia,
      },
      'published channel post',
    );

    return { batchId: data.batchId, sentMedia };
  };
}

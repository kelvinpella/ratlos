import type { Job } from 'bullmq';
import type { Logger } from 'pino';
import type { DefaultCurrency } from '../config';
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
    logger.warn({ messageId: message.id, path: media.path, error }, 'media file is missing');
    return null;
  }
}

async function sendMedia(
  data: PublishJobData,
  deps: PostProcessorDeps,
): Promise<number> {
  const albumMessages = data.messages.filter(
    (message) => message.media?.kind === 'image' || message.media?.kind === 'video',
  );
  const fileMessages = data.messages.filter(
    (message) => message.media?.kind === 'audio' || message.media?.kind === 'document',
  );

  let sent = 0;

  for (const group of chunk(albumMessages, deps.albumChunkSize)) {
    const payloads: MediaPayload[] = [];
    for (const message of group) {
      const payload = await loadPayload(message, deps.mediaStore, deps.logger);
      if (payload) payloads.push(payload);
    }
    if (payloads.length > 0) {
      await deps.sender.sendAlbum(payloads);
      sent += payloads.length;
    }
  }

  for (const message of fileMessages) {
    const payload = await loadPayload(message, deps.mediaStore, deps.logger);
    if (!payload) continue;
    await deps.sender.sendFile(payload, message.media!.kind);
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
      deps.logger.warn({ messageId: message.id, error }, 'failed to delete published media');
    }
  }
}

/**
 * One job = one group post. Media goes first (albums for photos/videos, single
 * sends for audio/docs), then the formatted shop block. The mediaDone flag makes
 * retries skip media that was already published.
 */
export function createPostProcessor(deps: PostProcessorDeps) {
  const sleep = deps.sleep ?? defaultSleep;

  return async (job: Job<PublishJobData>): Promise<{ batchId: string; sentMedia: number }> => {
    const data = job.data;
    let sentMedia = 0;

    if (!data.mediaDone) {
      sentMedia = await sendMedia(data, deps);
      await job.updateData({ ...job.data, mediaDone: true });
      if (sentMedia > 0) {
        await sleep(deps.mediaToTextDelayMs);
      }
    }

    const text = formatPost(data, deps.defaultCurrency);
    await deps.sender.sendText(text);
    await job.updateData({ ...job.data, textDone: true });

    await cleanupMedia(data, deps);
    await sleep(deps.postPaceMs);

    deps.logger.info(
      {
        batchId: data.batchId,
        groupId: data.groupId,
        groupName: data.groupName,
        sentMedia,
      },
      'published channel post',
    );

    return { batchId: data.batchId, sentMedia };
  };
}

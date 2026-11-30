import type { Logger } from 'pino';
import type { MediaKind, StoredMessage } from '../domain/types';
import { isMonitoredGroup } from '../domain/allowlist';
import { phoneFromJid } from '../domain/phone';
import { locationText, vCardsText, type LocationLike } from './message-text';

export interface IncomingAttachment {
  mimetype: string;
  data: string;
  filename?: string | null;
}

/** The slice of whatsapp-web.js Message the ingest path depends on. */
export interface IncomingMessage {
  id: { _serialized: string };
  from: string;
  fromMe: boolean;
  author?: string | null;
  body: string;
  type: string;
  timestamp: number;
  hasMedia: boolean;
  location?: LocationLike | null;
  vCards?: string[];
  downloadMedia(): Promise<IncomingAttachment | undefined>;
  getChat(): Promise<{ name?: string | null }>;
}

export type IngestOutcome =
  | 'stored'
  | 'skipped-own'
  | 'skipped-non-group'
  | 'skipped-not-monitored'
  | 'skipped-duplicate'
  | 'skipped-type'
  | 'skipped-empty';

export interface IngestDeps {
  markSeen(messageId: string): Promise<boolean>;
  addMessage(message: StoredMessage): Promise<void>;
  saveMedia(
    messageId: string,
    media: IncomingAttachment,
    kind: MediaKind,
  ): Promise<StoredMessage['media']>;
  resolvePhoneFromLid(lid: string): Promise<string | null>;
  allowlist: readonly string[];
  logger: Logger;
}

const SKIPPED_TYPES = new Set([
  'sticker',
  'poll_creation',
  'poll_update',
  'revoked',
  'call_log',
  'e2e_notification',
  'notification_template',
  'groups_v4_invite',
  'ciphertext',
  'protocol',
]);

function mediaKindForType(type: string): MediaKind | null {
  switch (type) {
    case 'image':
      return 'image';
    case 'video':
    case 'ptv':
      return 'video';
    case 'audio':
    case 'ptt':
      return 'audio';
    case 'document':
      return 'document';
    default:
      return null;
  }
}

export async function ingestMessage(
  message: IncomingMessage,
  deps: IngestDeps,
): Promise<IngestOutcome> {
  const messageId = message.id._serialized;

  if (message.fromMe) {
    deps.logger.debug({ messageId }, 'skipping own message');
    return 'skipped-own';
  }

  if (!message.from.endsWith('@g.us')) {
    deps.logger.info({ messageId, from: message.from }, 'skipping non-group message');
    return 'skipped-non-group';
  }

  if (SKIPPED_TYPES.has(message.type)) {
    deps.logger.info(
      { messageId, groupId: message.from, type: message.type },
      'skipping unsupported message type',
    );
    return 'skipped-type';
  }

  let groupName: string | null = null;
  try {
    groupName = (await message.getChat()).name ?? null;
  } catch (error) {
    deps.logger.warn(
      { messageId, groupId: message.from, error },
      'could not read group name; matching allowlist by JID only',
    );
  }

  if (!isMonitoredGroup(message.from, groupName, deps.allowlist)) {
    deps.logger.info(
      { messageId, groupId: message.from, groupName },
      'skipping message from a group outside the allowlist',
    );
    return 'skipped-not-monitored';
  }

  if (!(await deps.markSeen(messageId))) {
    deps.logger.debug({ messageId }, 'skipping duplicate message');
    return 'skipped-duplicate';
  }

  let senderPhone = phoneFromJid(message.author);
  if (!senderPhone && message.author?.endsWith('@lid')) {
    try {
      senderPhone = phoneFromJid(await deps.resolvePhoneFromLid(message.author));
    } catch (error) {
      deps.logger.warn(
        { messageId, groupId: message.from, senderId: message.author, error },
        'could not resolve sender phone from LID',
      );
    }
  }

  const textParts: string[] = [];
  const body = message.body?.trim();
  if (body) textParts.push(body);

  if (message.type === 'location' && message.location) {
    textParts.push(locationText(message.location));
  }
  if (message.type === 'vcard' || message.type === 'multi_vcard') {
    const contacts = vCardsText(message.vCards ?? []);
    if (contacts) textParts.push(contacts);
  }

  const mediaKind = mediaKindForType(message.type);
  let media: StoredMessage['media'] = null;

  if (message.hasMedia && mediaKind) {
    try {
      const downloaded = await message.downloadMedia();
      if (downloaded) {
        media = await deps.saveMedia(messageId, downloaded, mediaKind);
      } else {
        deps.logger.warn(
          { messageId, groupId: message.from },
          'media could not be downloaded; keeping the message text',
        );
      }
    } catch (error) {
      deps.logger.warn({ messageId, groupId: message.from, error }, 'media download failed');
    }
  }

  const text = textParts.join('\n').trim();
  if (!text && !media) {
    deps.logger.info(
      { messageId, groupId: message.from, type: message.type },
      'skipping message with no usable text or media',
    );
    return 'skipped-empty';
  }

  await deps.addMessage({
    id: messageId,
    groupId: message.from,
    groupName: groupName?.trim() || message.from,
    timestamp: message.timestamp * 1_000,
    senderId: message.author ?? null,
    senderPhone,
    type: message.type,
    text,
    media,
  });

  deps.logger.info(
    { messageId, groupId: message.from, groupName, type: message.type, hasMedia: Boolean(media) },
    'buffered group message',
  );
  return 'stored';
}

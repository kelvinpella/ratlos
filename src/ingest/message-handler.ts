import { createHmac, randomBytes } from 'node:crypto';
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
  rawData?: unknown;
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

const DIAGNOSTIC_HMAC_KEY = randomBytes(32);
const MAX_RAW_FIELDS = 160;
const MAX_RAW_DEPTH = 6;
const MAX_ARRAY_ITEMS = 5;
const RELATION_FIELD =
  /album|group|parent|context|quoted|stanza|message|msg|participant|author|from|to|timestamp/i;
const SENSITIVE_FIELD =
  /body|caption|text|mediaKey|directPath|encKey|cipher|token|phone|url|filename|data/i;
let albumProbeSequence = 0;

interface RawDataSummary {
  fields: string[];
  relationFingerprints: Array<{ path: string; fingerprint: string }>;
}

function fingerprint(value: string): string {
  return createHmac('sha256', DIAGNOSTIC_HMAC_KEY)
    .update(value)
    .digest('hex')
    .slice(0, 16);
}

function summarizeRawData(rawData: unknown): RawDataSummary {
  const fields: string[] = [];
  const relationFingerprints: RawDataSummary['relationFingerprints'] = [];
  const visited = new WeakSet<object>();

  function visit(value: unknown, path: string, depth: number): void {
    if (fields.length >= MAX_RAW_FIELDS) return;

    if (value === null) {
      fields.push(`${path}:null`);
      return;
    }

    if (Array.isArray(value)) {
      fields.push(`${path}:array(${value.length})`);
      value.slice(0, MAX_ARRAY_ITEMS).forEach((item, index) => {
        visit(item, `${path}[${index}]`, depth + 1);
      });
      if (value.length > MAX_ARRAY_ITEMS) {
        fields.push(`${path}[...]:truncated`);
      }
      return;
    }

    if (typeof value === 'object') {
      if (depth >= MAX_RAW_DEPTH) {
        fields.push(`${path}:object(depth-limit)`);
        return;
      }
      if (visited.has(value)) {
        fields.push(`${path}:object(circular)`);
        return;
      }

      visited.add(value);
      const entries = Object.entries(value).sort(([left], [right]) =>
        left.localeCompare(right),
      );
      if (entries.length === 0) fields.push(`${path}:object`);
      for (const [key, child] of entries) {
        const childPath = `${path}.${key}`;
        if (
          (RELATION_FIELD.test(key) ||
            ['id', 'key', 't'].includes(key.toLowerCase())) &&
          !SENSITIVE_FIELD.test(key) &&
          (typeof child === 'string' ||
            typeof child === 'number' ||
            typeof child === 'boolean')
        ) {
          relationFingerprints.push({
            path: childPath,
            fingerprint: fingerprint(String(child)),
          });
        }
        visit(child, childPath, depth + 1);
        if (fields.length >= MAX_RAW_FIELDS) break;
      }
      return;
    }

    fields.push(`${path}:${typeof value}`);
  }

  if (rawData === undefined) {
    fields.push('rawData:unavailable');
  } else {
    visit(rawData, '$', 0);
  }

  return { fields, relationFingerprints };
}

function logAlbumDiagnostic(
  message: IncomingMessage,
  logger: Logger,
  sequence: number,
  receivedAt: number,
): void {
  const summary = summarizeRawData(message.rawData);
  const timestamp = Number.isFinite(message.timestamp)
    ? new Date(message.timestamp * 1_000).toISOString()
    : null;

  logger.debug(
    {
      sequence,
      receivedAt: new Date(receivedAt).toISOString(),
      messageRef: fingerprint(message.id._serialized),
      groupRef: fingerprint(message.from),
      authorRef: message.author ? fingerprint(message.author) : null,
      type: message.type,
      hasMedia: message.hasMedia,
      hasCaption: Boolean(message.body?.trim()),
      timestamp,
      rawDataFields: summary.fields,
      relationFingerprints: summary.relationFingerprints,
      fingerprintScope: 'current process only',
    },
    'album correlation probe',
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : null;
}

function serializedId(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  const id = record(value);
  const serialized = id?._serialized ?? id?.$1;
  return typeof serialized === 'string' && serialized.length > 0 ? serialized : null;
}

function albumParentId(rawData: unknown): string | undefined {
  const parentKey = record(record(rawData)?.parentMsgKey);
  if (!parentKey) return undefined;

  const id = serializedId(parentKey.id);
  const remote = serializedId(parentKey.remote);
  if (id && remote) {
    return JSON.stringify([
      remote,
      id,
      serializedId(parentKey.participant),
      typeof parentKey.fromMe === 'boolean' ? parentKey.fromMe : null,
    ]);
  }

  const serialized = serializedId(parentKey._serialized) ?? serializedId(parentKey.$1);
  return serialized ? JSON.stringify(['serialized', serialized]) : undefined;
}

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
  const receivedAt = Date.now();
  const sequence = ++albumProbeSequence;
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

  if (
    message.type === 'album' ||
    message.type === 'image' ||
    message.type === 'video'
  ) {
    logAlbumDiagnostic(message, deps.logger, sequence, receivedAt);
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
  const albumId =
    mediaKind === 'image' || mediaKind === 'video'
      ? albumParentId(message.rawData)
      : undefined;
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
    ...(albumId ? { albumId } : {}),
  });

  deps.logger.info(
    { messageId, groupId: message.from, groupName, type: message.type, hasMedia: Boolean(media) },
    'buffered group message',
  );
  return 'stored';
}

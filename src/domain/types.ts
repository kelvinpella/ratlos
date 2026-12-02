export type MediaKind = 'image' | 'video' | 'audio' | 'document';

export interface StoredMedia {
  /** Path relative to DATA_DIR, e.g. "media/false_1203@g.us_ABC.jpg". */
  path: string;
  mimetype: string;
  filename: string | null;
  kind: MediaKind;
}

export interface StoredMessage {
  id: string;
  groupId: string;
  groupName: string;
  timestamp: number;
  senderId: string | null;
  senderPhone: string | null;
  type: string;
  text: string;
  media: StoredMedia | null;
  /** Composite WhatsApp message key shared by child media in one album. */
  albumId?: string;
}

export interface PostBatch {
  batchId: string;
  groupId: string;
  groupName: string;
  messages: StoredMessage[];
  createdAt: number;
}

export interface PublishJobData extends PostBatch {
  channelId: string;
  mediaDone?: boolean;
  sentMediaIds?: string[];
  textDone?: boolean;
}

export interface MediaPayload {
  mimetype: string;
  base64: string;
  filename: string | null;
}

export interface ChannelSender {
  sendMediaItems(items: MediaPayload[]): Promise<void>;
  sendFile(item: MediaPayload, kind: MediaKind): Promise<void>;
  sendText(text: string): Promise<void>;
}

export interface ExchangeRates {
  /** Local currency units per USD. */
  tzsPerUsd?: number;
  zmwPerUsd?: number;
  mwkPerUsd?: number;
}

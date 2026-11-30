import WhatsApp from 'whatsapp-web.js';
import type { Logger } from 'pino';
import type { ChannelSender, MediaKind, MediaPayload } from '../domain/types';

const { MessageMedia } = WhatsApp;

/** Publishes through the same linked WhatsApp account that reads the groups. */
export class WhatsAppChannelSender implements ChannelSender {
  constructor(
    private readonly client: WhatsApp.Client,
    private readonly channelId: string,
    private readonly logger: Logger,
  ) {}

  async sendMediaItems(items: MediaPayload[]): Promise<void> {
    if (items.length === 0) return;
    const medias = items.map(
      (item) => new MessageMedia(item.mimetype, item.base64, item.filename ?? undefined),
    );

    if (medias.length > 1) {
      this.logger.info({ count: medias.length }, 'sending media items individually to channel');
    }

    for (const media of medias) {
      await this.client.sendMessage(this.channelId, media);
    }
  }

  async sendFile(item: MediaPayload, kind: MediaKind): Promise<void> {
    const media = new MessageMedia(item.mimetype, item.base64, item.filename ?? undefined);
    const options = kind === 'document' ? { sendMediaAsDocument: true } : {};
    this.logger.info({ kind, mimetype: item.mimetype }, 'sending media file to channel');
    await this.client.sendMessage(this.channelId, media, options);
  }

  async sendText(text: string): Promise<void> {
    await this.client.sendMessage(this.channelId, text);
  }
}

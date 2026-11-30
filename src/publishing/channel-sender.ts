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

  async sendAlbum(items: MediaPayload[]): Promise<void> {
    if (items.length === 0) return;
    const medias = items.map(
      (item) => new MessageMedia(item.mimetype, item.base64, item.filename ?? undefined),
    );

    if (medias.length === 1) {
      await this.client.sendMessage(this.channelId, medias[0]!);
      return;
    }

    this.logger.info({ count: medias.length }, 'sending media album to channel');
    // whatsapp-web.js accepts an array of MessageMedia for albums at runtime,
    // but its typings only declare Contact arrays.
    // sendMediaAsAlbum is supported by the runtime but missing from the typings.
    await this.client.sendMessage(this.channelId, medias as never, {
      sendMediaAsAlbum: true,
    } as never);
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

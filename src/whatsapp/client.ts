import WhatsApp from 'whatsapp-web.js';
import qrcode from 'qrcode-terminal';
import { join, resolve } from 'node:path';
import type { Logger } from 'pino';
import type { Config } from '../config';

const { Client, LocalAuth } = WhatsApp;

/**
 * LocalAuth appends "session" to its dataPath. Keep this in sync with
 * `new LocalAuth({ dataPath: config.sessionDir })` below.
 */
export function whatsAppProfileDir(config: Config): string {
  return join(resolve(config.sessionDir), 'session');
}

export function createWhatsAppClient(config: Config, logger: Logger): WhatsApp.Client {
  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: config.sessionDir }),
    puppeteer: {
      headless: true,
      ...(config.puppeteerExecutablePath
        ? { executablePath: config.puppeteerExecutablePath }
        : {}),
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    },
  });

  client.on('qr', (qr) => {
    logger.info('scan this QR code with the WhatsApp account that should post to the channel');
    qrcode.generate(qr, { small: true });
  });

  client.on('authenticated', () => {
    logger.info('WhatsApp session authenticated');
  });

  client.on('auth_failure', (message) => {
    logger.error({ message }, 'WhatsApp authentication failed');
  });

  client.on('ready', () => {
    logger.info('WhatsApp client ready');
  });

  client.on('disconnected', (reason) => {
    logger.warn({ reason }, 'WhatsApp client disconnected');
  });

  return client;
}

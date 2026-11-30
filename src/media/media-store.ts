import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { MediaKind, StoredMedia } from '../domain/types';

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'video/quicktime': 'mov',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
  'application/pdf': 'pdf',
};

export interface DownloadedMedia {
  mimetype: string;
  data: string;
  filename?: string | null;
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_');
}

function extensionFor(mimetype: string, filename?: string | null): string {
  const fromMime = MIME_EXTENSIONS[mimetype.toLowerCase()];
  if (fromMime) return fromMime;
  const fromName = filename ? extname(filename).replace(/^\./, '') : '';
  return fromName ? safeName(fromName) : 'bin';
}

/** Media lives on disk; Redis and BullMQ only carry the relative path. */
export class MediaStore {
  private readonly mediaDir: string;

  constructor(private readonly dataDir: string) {
    this.mediaDir = resolve(dataDir, 'media');
  }

  async init(): Promise<void> {
    await mkdir(this.mediaDir, { recursive: true });
  }

  async save(messageId: string, media: DownloadedMedia, kind: MediaKind): Promise<StoredMedia> {
    await this.init();
    const extension = extensionFor(media.mimetype, media.filename);
    const fileName = `${safeName(messageId)}.${extension}`;
    await writeFile(join(this.mediaDir, fileName), Buffer.from(media.data, 'base64'));
    return {
      path: join('media', fileName),
      mimetype: media.mimetype,
      filename: media.filename ?? null,
      kind,
    };
  }

  async read(relativePath: string): Promise<Buffer> {
    return readFile(resolve(this.dataDir, relativePath));
  }

  async remove(relativePath: string): Promise<void> {
    await rm(resolve(this.dataDir, relativePath), { force: true });
  }

  /** Removes media files left behind by failed or never-processed batches. */
  async sweep(maxAgeMs: number, now: number = Date.now()): Promise<number> {
    await this.init();
    const entries = await readdir(this.mediaDir);
    let removed = 0;
    for (const entry of entries) {
      const filePath = join(this.mediaDir, entry);
      try {
        const info = await stat(filePath);
        if (info.isFile() && now - info.mtimeMs > maxAgeMs) {
          await rm(filePath, { force: true });
          removed += 1;
        }
      } catch {
        // A file can disappear between readdir and stat; nothing to do.
      }
    }
    return removed;
  }
}

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { config } from '../../config.js';
import { fetchText } from '../../utils/http.js';
import { logger } from '../../utils/logger.js';
import type { ImageCache, IptvListing, IptvProvider } from '../types.js';
import { imageListings, parseAlwanPage, parseImagePosts, type ImageSchedule } from './parser.js';

const run = promisify(execFile);
// src/providers/alwan and dist/providers/alwan are both three levels below backend/.
const SCRIPT = fileURLToPath(new URL('../../../ocr/read_schedule.py', import.meta.url));
const MAX_IMAGES = 8;
const MAX_BYTES = 5_000_000;

async function readImage(url: string): Promise<ImageSchedule> {
  const res = await fetch(url, { signal: AbortSignal.timeout(config.requestTimeoutMs) });
  if (!res.ok) throw new Error(`image HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > MAX_BYTES) throw new Error('image too large');
  const dir = await mkdtemp(path.join(tmpdir(), 'alwan-'));
  try {
    const file = path.join(dir, 'image.jpg');
    await writeFile(file, body);
    const { stdout } = await run(config.ocrPython, [SCRIPT, file], { timeout: 180_000, maxBuffer: 1_000_000, encoding: 'utf8' });
    return JSON.parse(stdout.trim().split('\n').pop()!) as ImageSchedule;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Alwan Sports IPTV schedule from the channel's public Telegram preview: text posts + the latest schedule image. */
export class AlwanProvider implements IptvProvider {
  readonly name = 'alwan';
  complete = true;
  constructor(
    private readonly channel = config.alwanTelegramChannel,
    private readonly read: ((url: string) => Promise<ImageSchedule>) | null = config.ocrPython ? readImage : null,
  ) {}

  async fetchListings(images: ImageCache = {}): Promise<IptvListing[]> {
    const html = await fetchText(`https://t.me/s/${encodeURIComponent(this.channel)}`);
    this.complete = true;
    return [...parseAlwanPage(html), ...(await this.latestImage(html, images))];
  }

  /**
   * Newest image that is a match table; adverts are skipped. Each image is read
   * once: the result (or "not a table") goes into `images`, which the caller
   * persists, so frequent syncs cost one page request. A failed read is retried.
   */
  private async latestImage(html: string, images: ImageCache): Promise<IptvListing[]> {
    if (!this.read) return [];
    try {
      const all = parseImagePosts(html).flatMap((p) => p.urls.map((url, i) => ({ p, url, key: `${p.id}#${i}` })));
      for (const key of Object.keys(images)) if (!all.some((x) => x.key === key)) delete images[key];
      for (const { p, url, key } of all.slice(0, MAX_IMAGES)) {
        if (!(key in images)) {
          const s = await this.read(url);
          images[key] = s.table ? imageListings(p, s) : null;
          if (s.table) logger.info({ post: p.id, seen: s.seen, read: images[key]!.length }, 'alwan schedule image read');
        }
        const listings = images[key];
        if (listings) return listings;
      }
    } catch (err) {
      this.complete = false;
      logger.warn({ err: String(err).slice(0, 400) }, 'alwan schedule image not read');
    }
    return [];
  }
}

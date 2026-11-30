import { config } from '../../config.js';
import { fetchText } from '../../utils/http.js';
import type { IptvListing, IptvProvider } from '../types.js';
import { parseAlwanPage } from './parser.js';

/** Alwan Sports IPTV schedule, read from the channel's public Telegram web preview. */
export class AlwanProvider implements IptvProvider {
  readonly name = 'alwan';
  constructor(private readonly channel = config.alwanTelegramChannel) {}

  async fetchListings(): Promise<IptvListing[]> {
    return parseAlwanPage(await fetchText(`https://t.me/s/${encodeURIComponent(this.channel)}`));
  }
}

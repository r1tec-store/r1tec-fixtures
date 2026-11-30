/**
 * Parser for the public web preview of the Alwan Sports Telegram channel
 * (https://t.me/s/AlwanSports). Each evening the channel posts tomorrow's
 * schedule as text, one match per line:
 *
 *   ⚽️ريال مدريد🆚آيندهوفن⚽️11:00pmالوان1⃣
 *
 * Times are Makkah time (UTC+3). Image-only posts (schedule tables, posters)
 * carry no text and are skipped.
 */
import * as cheerio from 'cheerio';
import type { IptvListing } from '../types.js';

export const SERVICE = 'alwan';
const MAKKAH_OFFSET_H = 3;

export interface TelegramPost {
  id: string;
  /** ISO time the post was published. */
  publishedAt: string | null;
  text: string;
}

/** Posts (text only) from a t.me/s/<channel> page. */
export function parseTelegramPage(html: string): TelegramPost[] {
  const $ = cheerio.load(html);
  const out: TelegramPost[] = [];
  $('.tgme_widget_message').each((_, el) => {
    const node = $(el);
    const id = node.attr('data-post');
    const textEl = node.find('.tgme_widget_message_text').first();
    if (!id || !textEl.length) return;
    textEl.find('br').replaceWith('\n');
    out.push({ id, publishedAt: node.find('time[datetime]').first().attr('datetime') ?? null, text: textEl.text() });
  });
  return out;
}

/** Strip flags/emoji/decoration, keep letters, digits, spaces and dots ("أ.فيلا"). */
const clean = (s: string) => s.replace(/[^\p{L}\p{N}\s.]/gu, '').replace(/\s+/g, ' ').trim();

const LINE_RE = /^(.+?)\u{1F19A}(.+?)(\d{1,2}):(\d{2})\s*([ap])\.?\s*[mn]\.?\s*[اأ]لوان\s*((?:\d️?⃣?)+|\u{1F51F})/u;
const DATE_RE = /(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/;

/** "YYYY-MM-DD" of `iso` in Makkah time, shifted by `days`. */
function makkahDate(iso: string, days = 0): string {
  return new Date(Date.parse(iso) + (MAKKAH_OFFSET_H * 60 + days * 1440) * 60_000).toISOString().slice(0, 10);
}

function toUtc(day: string, hour: number, minute: number, plusDays = 0): string {
  const t = Date.parse(`${day}T00:00:00Z`) + ((plusDays * 24 + hour - MAKKAH_OFFSET_H) * 60 + minute) * 60_000;
  return new Date(t).toISOString();
}

/** Match lines of one schedule post. */
export function parseSchedulePost(post: TelegramPost): IptvListing[] {
  const lines = post.text.split('\n').map((l) => l.trim()).filter(Boolean);
  const header = lines.slice(0, 3).join(' ');
  const date = header.match(DATE_RE);
  let day: string | null = null;
  if (date) day = `${date[3]}-${date[2]!.padStart(2, '0')}-${date[1]!.padStart(2, '0')}`;
  else if (post.publishedAt && /مباريات/.test(header)) day = makkahDate(post.publishedAt, /الغد|غدا/.test(header) ? 1 : 0);
  if (!day) return [];

  const out: IptvListing[] = [];
  let competition: string | null = null;
  for (const line of lines) {
    const m = line.match(LINE_RE);
    if (!m) {
      // Anything that is not the date header or a match line is a league heading.
      if (!DATE_RE.test(line) && !/جدول/.test(line)) competition = clean(line) || competition;
      continue;
    }
    const home = clean(m[1]!);
    const away = clean(m[2]!);
    const num = m[6] === '\u{1F51F}' ? '10' : m[6]!.replace(/\D/g, '');
    if (!home || !away || !num) continue;
    const h12 = Number(m[3]) % 12;
    const hour = h12 + (m[5] === 'p' ? 12 : 0);
    const minute = Number(m[4]);
    // "2:00am" under tomorrow's list is ambiguous (that night or the next): keep both, matching picks the real one.
    const kickoffs = m[5] === 'a' && hour < 6 ? [toUtc(day, hour, minute), toUtc(day, hour, minute, 1)] : [toUtc(day, hour, minute)];
    out.push({ service: SERVICE, postId: post.id, home, away, competition, kickoffs, channel: `ألوان ${num}` });
  }
  return out;
}

export function parseAlwanPage(html: string): IptvListing[] {
  return parseTelegramPage(html).flatMap(parseSchedulePost);
}

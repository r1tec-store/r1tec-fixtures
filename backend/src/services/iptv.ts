/**
 * Attach IPTV channel listings (e.g. Alwan's Telegram schedule) to the matches
 * already known from the fixtures source. A listing only counts when a match
 * exists at the same kickoff (±20 min) with similar team names; listings for
 * matches the source doesn't have are ignored by design.
 */
import type { Channel } from '../models/types.js';
import type { IptvListing } from '../providers/types.js';
import { shortHash } from '../utils/ids.js';
import type { BaseMatch } from './normalize.js';

const WINDOW_MS = 20 * 60_000;
const MIN_SCORE = 1.2; // sum of two name similarities in [0, 1]…
const MIN_STRONG = 0.75; // …and at least one team must match well

/** Arabic-aware normalization: no diacritics/tatweel, unified alef/ta marbuta/ya, no leading "ال", no spaces/dots. */
export function normName(s: string): string {
  return s
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim()
    .replace(/^ال/, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

const words = (s: string) => s.split(/[\s.]+/).map(normName).filter(Boolean);

/**
 * 1 for the same name, or when one is a whole word / the start / the end of the
 * other ("الجوية" in "القوة الجوية", "بيتيس" in "ريال بيتيس"); otherwise
 * 2·LCS/(|a|+|b|). Letters merely inside another word don't count
 * ("آميد" is not "بيراميدز").
 */
export function nameSimilarity(a: string, b: string): number {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const [short, long, longName] = x.length <= y.length ? [x, y, b] : [y, x, a];
  if (short.length >= 3 && (long.startsWith(short) || long.endsWith(short) || words(longName).includes(short))) return 1;
  const prev = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    let diag = 0;
    for (let j = 1; j <= y.length; j++) {
      const up = prev[j]!;
      prev[j] = x[i - 1] === y[j - 1] ? diag + 1 : Math.max(prev[j]!, prev[j - 1]!);
      diag = up;
    }
  }
  return (2 * prev[y.length]!) / (x.length + y.length);
}

export function iptvChannel(service: string, name: string): Channel {
  return {
    id: `c_${shortHash(`iptv|${service}|${name}`)}`,
    name,
    logo: null,
    satellite: null,
    frequency: null,
    polarization: null,
    symbol_rate: null,
    tuning: null,
    quality: null,
    encrypted: null,
    sharing_supported: false,
    kind: 'iptv',
  };
}

/** Best matching match for one listing, or null. */
export function findMatch(l: IptvListing, matches: BaseMatch[]): BaseMatch | null {
  let best: { score: number; m: BaseMatch } | null = null;
  for (const k of l.kickoffs) {
    const t = Date.parse(k);
    for (const m of matches) {
      if (Math.abs(Date.parse(m.kickoff) - t) > WINDOW_MS) continue;
      for (const [h, a] of [
        [m.home_team.name, m.away_team.name],
        [m.away_team.name, m.home_team.name], // listed the other way round
      ] as const) {
        const sh = nameSimilarity(l.home, h);
        const sa = nameSimilarity(l.away, a);
        const score = sh + sa;
        if (score >= MIN_SCORE && Math.max(sh, sa) >= MIN_STRONG && (!best || score > best.score)) best = { score, m };
      }
    }
  }
  return best?.m ?? null;
}

/** match id -> IPTV channels (deduplicated, in announcement order). */
export function attachIptv(listings: IptvListing[], matches: Iterable<BaseMatch>): Map<string, Channel[]> {
  const pool = [...matches];
  const out = new Map<string, Channel[]>();
  for (const l of listings) {
    const m = findMatch(l, pool);
    if (!m) continue;
    const list = out.get(m.id) ?? [];
    const ch = iptvChannel(l.service, l.channel);
    if (!list.some((c) => c.id === ch.id)) list.push(ch);
    out.set(m.id, list);
  }
  return out;
}

/**
 * Merge freshly fetched listings into the kept ones: a newer post for the same
 * match (same day, same teams) replaces the older one; stale listings are dropped.
 */
export function mergeListings(prev: IptvListing[], next: IptvListing[], now: number): IptvListing[] {
  const key = (l: IptvListing) => `${l.service}|${l.kickoffs[0]!.slice(0, 10)}|${normName(l.home)}|${normName(l.away)}`;
  const postNo = (l: IptvListing) => Number(l.postId.split('/').pop()) || 0;
  const byKey = new Map<string, IptvListing[]>();
  for (const l of [...prev, ...next]) {
    if (Math.max(...l.kickoffs.map(Date.parse)) < now - 48 * 3600_000) continue;
    const k = key(l);
    const cur = byKey.get(k);
    if (!cur || postNo(l) > postNo(cur[0]!)) byKey.set(k, [l]);
    else if (postNo(l) === postNo(cur[0]!) && !cur.some((c) => c.channel === l.channel)) cur.push(l);
  }
  return [...byKey.values()].flat();
}

import { describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import { AlwanProvider } from '../src/providers/alwan/index.js';
import { imageListings, parseAlwanPage } from '../src/providers/alwan/parser.js';
import type { FixturesProvider, IptvListing, RawFixture } from '../src/providers/types.js';
import { attachIptv, mergeListings, nameSimilarity } from '../src/services/iptv.js';
import { toBaseMatch } from '../src/services/normalize.js';
import { DataStore } from '../src/services/store.js';

// Same markup as https://t.me/s/AlwanSports (text post + image-only post).
const page = `
<div class="tgme_widget_message" data-post="AlwanSports/777">
  <div class="tgme_widget_message_text js-message_text" dir="auto">📆 جدول مباريات الغد 24-11-2026<br/><br/><br/>دوري أبطال أوروبا 🇪🇺<br/><br/>⚽️غلطةسراي🆚أ.فيلا⚽️8:45pmالوان3⃣<br/><br/>⚽️ريال مدريد🆚آيندهوفن⚽️11:00pmالوان1⃣<br/><br/><br/>دوري أبطال الخليج 🏆<br/><br/>🙏الرفاع🆚الزوراء🇮🇶5:30pmالوان3⃣<br/><br/>مباريات ودية 🌍<br/><br/>🇦🇷الأرجنتين🆚أوروغواي🇺🇾2:00amالوان1⃣</div>
  <a class="tgme_widget_message_date"><time datetime="2026-11-23T20:14:58+00:00">23:14</time></a>
</div>
<div class="tgme_widget_message" data-post="AlwanSports/787">
  <a class="tgme_widget_message_photo_wrap" style="background-image:url('https://cdn.test/x.jpg')"></a>
  <a class="tgme_widget_message_date"><time datetime="2026-11-29T19:35:28+00:00">22:35</time></a>
</div>`;

const fx = (home: string, away: string, kickoff: string): RawFixture => ({
  kickoff,
  home: { name: home, logo: null },
  away: { name: away, logo: null },
  competition: null,
  round: null,
  detailPath: null,
  mainChannelLogo: null,
  scoreRef: null,
});

describe('Alwan Telegram parser', () => {
  const listings = parseAlwanPage(page);

  it('reads every match line of text posts, converting Makkah time to UTC', () => {
    expect(listings.map((l) => [l.home, l.away, l.kickoffs[0], l.channel, l.competition])).toEqual([
      ['غلطةسراي', 'أ.فيلا', '2026-11-24T17:45:00.000Z', 'ALWAN SPORT 3', 'دوري أبطال أوروبا'],
      ['ريال مدريد', 'آيندهوفن', '2026-11-24T20:00:00.000Z', 'ALWAN SPORT 1', 'دوري أبطال أوروبا'],
      ['الرفاع', 'الزوراء', '2026-11-24T14:30:00.000Z', 'ALWAN SPORT 3', 'دوري أبطال الخليج'],
      ['الأرجنتين', 'أوروغواي', '2026-11-23T23:00:00.000Z', 'ALWAN SPORT 1', 'مباريات ودية'],
    ]);
  });

  it('keeps both days for ambiguous after-midnight times', () => {
    expect(listings[3]!.kickoffs).toEqual(['2026-11-23T23:00:00.000Z', '2026-11-24T23:00:00.000Z']);
  });
});

describe('matching listings to known matches', () => {
  it('tolerates abbreviations and spelling variants', () => {
    expect(nameSimilarity('الجوية', 'القوة الجوية')).toBe(1);
    expect(nameSimilarity('الأتحاد', 'الاتحاد')).toBe(1);
    expect(nameSimilarity('غلطةسراي', 'غلطة سراي')).toBe(1);
    expect(nameSimilarity('برشلونة', 'ليفربول')).toBeLessThan(0.5);
  });

  it('attaches channels only to matches already on the list', () => {
    const pub = (p: string) => p;
    const matches = [
      toBaseMatch(fx('غلطة سراي', 'أستون فيلا', '2026-11-24T17:45:00.000Z'), pub),
      toBaseMatch(fx('ريال مدريد', 'أيندهوفن', '2026-11-24T20:00:00.000Z'), pub),
      toBaseMatch(fx('ريال مدريد', 'أيندهوفن', '2026-11-27T20:00:00.000Z'), pub), // other day: no
    ];
    const byMatch = attachIptv(parseAlwanPage(page), matches);
    expect(byMatch.size).toBe(2);
    expect(byMatch.get(matches[0]!.id)!.map((c) => [c.name, c.kind])).toEqual([['ALWAN SPORT 3', 'iptv']]);
    expect(byMatch.get(matches[1]!.id)!.map((c) => c.name)).toEqual(['ALWAN SPORT 1']);
  });

  it('lets a newer post replace the channel announced for the same match', () => {
    const old: IptvListing = { service: 'alwan', postId: 'AlwanSports/10', home: 'أ', away: 'ب', competition: null, kickoffs: ['2026-11-24T20:00:00.000Z'], channel: 'ALWAN SPORT 1' };
    const merged = mergeListings([old], [{ ...old, postId: 'AlwanSports/11', channel: 'ALWAN SPORT 4' }], Date.parse('2026-11-24T10:00:00Z'));
    expect(merged.map((l) => l.channel)).toEqual(['ALWAN SPORT 4']);
    expect(mergeListings([old], [], Date.parse('2026-11-28T10:00:00Z'))).toEqual([]); // stale
  });
});

describe('DataStore IPTV sync', () => {
  it('re-reads the Telegram schedule every IPTV_REFRESH_MINUTES and adds the channels to match details', async () => {
    config.dataDir = '';
    config.iptvRefreshMin = 20;
    let now = Date.parse('2026-11-23T21:30:00Z');
    let calls = 0;
    const provider: FixturesProvider = {
      name: 'test',
      publicUrl: (p) => p,
      fetchSchedule: async () => [fx('ريال مدريد', 'أيندهوفن', '2026-11-24T20:00:00.000Z')],
      fetchCompetitions: async () => [],
      fetchSatellites: async () => [],
      fetchFeeds: async () => [],
      fetchMatchDetails: async () => ({ kickoff: null, competitionName: null, round: null, watchOn: null, commentator: null, channels: [] }),
    };
    const store = new DataStore(provider, null, () => now).useIptv({ name: 'alwan', fetchListings: async () => (calls++, parseAlwanPage(page)) });
    await store.syncSchedule();
    const m = store.allMatches()[0]!;
    expect(m.has_details).toBe(true);
    expect(store.cachedMatchDetails(m.id)!.channels.map((c) => c.name)).toEqual(['ALWAN SPORT 1']);

    now += 10 * 60_000; // too soon
    await store.syncSchedule();
    expect(calls).toBe(1);
    now += 15 * 60_000; // 25 min after the first read
    await store.syncSchedule();
    expect(calls).toBe(2);
  });
});

describe('false positives', () => {
  it('does not treat letters inside another word as the same team', () => {
    expect(nameSimilarity('آميد', 'بيراميدز')).toBeLessThan(0.75);
    const pub = (p: string) => p;
    const pyramids = toBaseMatch(fx('بيراميدز', 'المغرب الفاسي', '2026-11-28T16:00:00.000Z'), pub);
    const listing: IptvListing = { service: 'alwan', postId: 'AlwanSports/1', home: 'غازي', away: 'آميد', competition: 'الدوري التركي', kickoffs: ['2026-11-28T16:00:00.000Z'], channel: 'ALWAN SPORT 9' };
    expect(attachIptv([listing], [pyramids]).size).toBe(0);
  });
});

describe('Alwan schedule images', () => {
  const rows = [{ time: '11:30', ampm: 'p', channel: '1', home: 'برشلونة', away: 'أتلتيكو مدريد' }];

  it('dates the table by the printed weekday, also when posted after midnight Makkah time', () => {
    const before = imageListings({ id: 'A/789', publishedAt: '2026-12-01T20:27:18+00:00' }, { table: true, weekday: 3, rows });
    expect(before[0]).toMatchObject({ kickoffs: ['2026-12-02T20:30:00.000Z'], channel: 'ALWAN SPORT 1' });
    const after = imageListings({ id: 'A/788', publishedAt: '2026-11-30T23:01:02+00:00' }, { table: true, weekday: 2, rows });
    expect(after[0]!.kickoffs).toEqual(['2026-12-01T20:30:00.000Z']);
  });

  it('keeps both days without a weekday and ignores adverts and stale tables', () => {
    const post = { id: 'A/1', publishedAt: '2026-12-01T20:27:18+00:00' };
    expect(imageListings(post, { table: true, weekday: null, rows })[0]!.kickoffs).toHaveLength(2);
    expect(imageListings(post, { table: false })).toEqual([]);
    expect(imageListings(post, { table: true, weekday: 6, rows })).toEqual([]);
  });

  const img = (n: number) =>
    `<div class="tgme_widget_message" data-post="A/${n}"><a class="tgme_widget_message_photo_wrap" style="width:800px;background-image:url('https://cdn4.telesco.pe/file/${n}.jpg')"></a><time datetime="2026-12-01T20:27:18+00:00"></time></div>`;

  it('reads only the newest table, skips adverts, and flags failed reads for retry', async () => {
    vi.stubGlobal('fetch', async () => new Response(img(1) + img(2) + img(3)));
    const seen: string[] = [];
    const ok = new AlwanProvider('A', async (u) => (seen.push(u.slice(-5)), u.includes('/3.') ? { table: false } : { table: true, weekday: 3, rows }));
    expect((await ok.fetchListings()).map((l) => l.postId)).toEqual(['A/2']);
    expect(seen).toEqual(['3.jpg', '2.jpg']);
    // With the results remembered, the next sync reads no image at all.
    const images = {};
    await ok.fetchListings(images);
    seen.length = 0;
    expect((await ok.fetchListings(images)).map((l) => l.postId)).toEqual(['A/2']);
    expect(seen).toEqual([]);
    const bad = new AlwanProvider('A', async () => Promise.reject(new Error('no python')));
    expect(await bad.fetchListings()).toEqual([]);
    expect(bad.complete).toBe(false);
    vi.unstubAllGlobals();
  });
});

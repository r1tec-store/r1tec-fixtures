import { config } from '../../config.js';
import { fetchText, mapLimit } from '../../utils/http.js';
import type { Feed } from '../../models/types.js';
import type { FixturesProvider, RawCompetition, RawFixture, RawMatchDetails, RawSatellite } from '../types.js';
import {
  parseCompetitionIndex,
  parseAppLeaguePages,
  parseCompetitionPage,
  parseFeedsPage,
  parseMatchPage,
  parseSatelliteIndex,
  parseSatellitePage,
  parseSchedulePage,
  type Parsed,
  type ScheduleRow,
} from './parsers.js';

/**
 * Provider for the data behind the Fixtures ONSAT Android app.
 *
 * The APK (on.sat.fixtures, Solodroid "WebDroidX" template) only loads a
 * remote config from https://muntiijuh.com/fixtures/api/api.php whose single
 * menu entry opens https://fixturessat.blogspot.com/p/index_1.html in a
 * WebView. All football data lives in these public Blogger pages.
 */
export const SCHEDULE_PAGES = ['match1', 'match2', 'match3'];
const COMPETITION_INDEX = 'league_7';
const APP_HOME = 'index_1';
const SATELLITE_INDEX = 'satallites_7';
const FEEDS_PAGE = 'feed_7';

export class FixturesOnsatProvider implements FixturesProvider {
  readonly name = 'fixtures-onsat';

  constructor(
    private readonly baseUrl = config.sourceBaseUrl,
    private readonly report: (warning: string) => void = () => {},
  ) {}

  publicUrl(path: string): string {
    return `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  }

  private async page<T>(path: string, parse: (html: string) => Parsed<T>): Promise<T> {
    const { value, warnings } = parse(await fetchText(this.publicUrl(path)));
    for (const w of new Set(warnings)) this.report(`${path}: ${w}`);
    return value;
  }

  async fetchSchedule(): Promise<RawFixture[]> {
    const results = await mapLimit(SCHEDULE_PAGES, config.sourceConcurrency, (p) => this.page(`/p/${p}.html`, parseSchedulePage));
    const failed = results.filter((r) => !r.ok);
    if (failed.length === results.length) throw (failed[0] as { error: unknown }).error;
    for (const f of failed) this.report(`/p/${f.item}.html: ${String((f as { error: unknown }).error)}`);
    const rows = results.flatMap((r) => (r.ok ? r.value : []));
    return this.resolveKickoffs(rows);
  }

  /** Detail path -> kickoff, for finished matches whose list row shows the score instead of the time. */
  private kickoffs = new Map<string, string>();

  private async resolveKickoffs(rows: ScheduleRow[]): Promise<RawFixture[]> {
    const missing = [...new Set(rows.filter((r) => !r.kickoff && r.detailPath && !this.kickoffs.has(r.detailPath)).map((r) => r.detailPath!))];
    const results = await mapLimit(missing, config.sourceConcurrency, (p) => this.fetchMatchDetails(p));
    for (const r of results) {
      if (r.ok && r.value.kickoff) this.kickoffs.set(r.item, r.value.kickoff);
      else this.report(`${r.item}: kickoff of finished match unavailable (${r.ok ? 'no matchDateTime' : String(r.error)})`);
    }
    const out: RawFixture[] = [];
    for (const r of rows) {
      const kickoff = r.kickoff ?? (r.detailPath ? this.kickoffs.get(r.detailPath) : undefined);
      if (kickoff) out.push({ ...r, kickoff, order: out.length });
    }
    return out;
  }

  async fetchCompetitions(): Promise<RawCompetition[]> {
    const index: Array<{ id: string; name: string; logo: string | null; category: string | null }> = await this.page(
      `/p/${COMPETITION_INDEX}.html`,
      parseCompetitionIndex,
    );
    // Pages the app reads but the index doesn't link (yet); their name/logo come from the page itself.
    try {
      const appPages = await this.page(`/p/${APP_HOME}.html`, (html) => ({ value: parseAppLeaguePages(html), warnings: [] }));
      for (const id of appPages) if (!index.some((c) => c.id === id)) index.push({ id, name: '', logo: null, category: null });
    } catch (err) {
      this.report(`/p/${APP_HOME}.html: ${String(err)}`);
    }
    const results = await mapLimit(index, config.sourceConcurrency, (c) =>
      this.page(`/p/${c.id}.html`, (html) => parseCompetitionPage(html, c.id)),
    );
    return results.map((r) => {
      const base = r.item;
      if (!r.ok) {
        this.report(`/p/${base.id}.html: ${String(r.error)}`);
        return { ...base, season: null, fixtures: [], fetchFailed: true };
      }
      // The index card name/logo is the canonical display (page heroes vary).
      return { ...r.value, id: base.id, name: base.name || r.value.name, logo: base.logo ?? r.value.logo, category: base.category };
    })
      // App-only pages with no fixtures yet (off-season cups) are left out until they have some.
      .filter((c) => c.fetchFailed || c.fixtures.length > 0 || c.category !== null);
  }

  async fetchSatellites(): Promise<RawSatellite[]> {
    const index = await this.page(`/p/${SATELLITE_INDEX}.html`, parseSatelliteIndex);
    const results = await mapLimit(index, config.sourceConcurrency, (s) => this.page(`/p/${s.id}.html`, parseSatellitePage));
    return results.map((r) => {
      if (!r.ok) this.report(`/p/${r.item.id}.html: ${String(r.error)}`);
      return r.ok ? { ...r.item, channels: r.value } : { ...r.item, channels: [], fetchFailed: true };
    });
  }

  fetchFeeds(): Promise<Feed[]> {
    return this.page(`/p/${FEEDS_PAGE}.html`, parseFeedsPage);
  }

  fetchMatchDetails(detailPath: string): Promise<RawMatchDetails> {
    return this.page(detailPath, parseMatchPage);
  }
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid numeric env ${name}=${raw}`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

function list(name: string): string[] {
  return (process.env[name] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: num('PORT', 8080),
  logLevel: process.env.LOG_LEVEL ?? 'info',

  sourceBaseUrl: (process.env.SOURCE_BASE_URL ?? 'https://fixturessat.blogspot.com').replace(/\/$/, ''),
  espnBaseUrl: (process.env.ESPN_BASE_URL ?? 'https://site.api.espn.com/apis/site/v2/sports/soccer').replace(/\/$/, ''),
  userAgent: process.env.SOURCE_USER_AGENT ?? 'fixtures-onsat-web-api/1.0',
  requestTimeoutMs: num('SOURCE_TIMEOUT_MS', 15000),
  sourceConcurrency: Math.max(1, num('SOURCE_CONCURRENCY', 4)),
  /** Pause before every upstream request (politeness / shared-IP rate limits, e.g. CI runners). */
  requestDelayMs: num('SOURCE_DELAY_MS', 0),

  /** Schedule (today + next days) refresh interval. */
  scheduleRefreshMin: num('SCHEDULE_REFRESH_MINUTES', 10),
  /** Competitions / satellites / feeds refresh interval. */
  catalogRefreshMin: num('CATALOG_REFRESH_MINUTES', 180),
  /** Match details (channel lists) cache TTL. */
  detailsTtlMin: num('DETAILS_TTL_MINUTES', 30),
  /** Score cache TTL while a match is live / otherwise. */
  liveScoresTtlSec: num('LIVE_SCORES_TTL_SECONDS', 30),
  idleScoresTtlSec: num('IDLE_SCORES_TTL_SECONDS', 300),
  enableScores: bool('ENABLE_SCORES', true),
  /** Fallback live window used when no score feed covers a match (matches the original app). */
  matchDurationMin: num('MATCH_DURATION_MINUTES', 120),

  /** Directory for the last-known-good snapshot (survives source downtime / restarts). Empty = disabled. */
  dataDir: process.env.DATA_DIR ?? './data',
  disableSync: bool('DISABLE_SYNC', false),

  corsOrigins: list('CORS_ORIGINS'), // empty = allow all (public read-only API)
  rateLimitPerMin: num('RATE_LIMIT_PER_MINUTE', 120),
  /** Optional API keys; when set, /api/v1 requires X-API-Key or ?api_key=. */
  apiKeys: list('API_KEYS'),
  serveFrontend: bool('SERVE_FRONTEND', true),
  frontendDist: process.env.FRONTEND_DIST ?? '../frontend/dist',
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? '',

  /** IPTV channel listings (Alwan Sports Telegram schedule) merged into match channel lists. */
  enableIptv: bool('ENABLE_IPTV', true),
  alwanTelegramChannel: process.env.ALWAN_TELEGRAM_CHANNEL ?? 'AlwanSports',
  /** Python with backend/ocr/requirements.txt installed; empty = image schedules are not read. */
  ocrPython: process.env.OCR_PYTHON ?? '',
  /** UTC hours after which the IPTV schedule is re-read (once per slot). Default 00:00 and 12:00 UTC; Alwan posts tomorrow's list ~20:00–21:00 UTC. */
  iptvSyncHoursUtc: list('IPTV_SYNC_HOURS_UTC').map(Number).filter((h) => h >= 0 && h < 24),
};
if (config.iptvSyncHoursUtc.length === 0) config.iptvSyncHoursUtc = [0, 12];

export type Config = typeof config;

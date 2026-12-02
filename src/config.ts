import 'dotenv/config';

export type Role = 'all' | 'bridge' | 'aggregator';
export type DefaultCurrency = 'TSh' | 'USD' | 'Kwacha' | 'ZMW';

export interface Config {
  role: Role;
  channelId: string;
  groups: string[];
  redisUrl: string;
  dataDir: string;
  sessionDir: string;
  aggregatorIntervalMs: number;
  inactivityMs: number;
  albumChunkSize: number;
  mediaToTextDelayMs: number;
  postPaceMs: number;
  mediaTtlMs: number;
  defaultCurrency: DefaultCurrency;
  streetRatezSupabaseAnonKey?: string;
  logLevel: string;
  puppeteerExecutablePath?: string;
}

export class ConfigError extends Error {}

const ROLES: readonly Role[] = ['all', 'bridge', 'aggregator'];
const CURRENCIES: readonly DefaultCurrency[] = ['TSh', 'USD', 'Kwacha', 'ZMW'];

function readString(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function requiredString(env: NodeJS.ProcessEnv, name: string): string {
  const value = readString(env, name);
  if (!value) {
    throw new ConfigError(`${name} is required`);
  }
  return value;
}

function readInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = readString(env, name);
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ConfigError(`${name} must be a non-negative integer, got "${raw}"`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const roleRaw = (env.ROLE ?? 'all').trim().toLowerCase();
  if (!ROLES.includes(roleRaw as Role)) {
    throw new ConfigError(`ROLE must be one of ${ROLES.join(', ')}, got "${roleRaw}"`);
  }

  const channelId = requiredString(env, 'CHANNEL_ID');
  if (!/^\d+@newsletter$/.test(channelId)) {
    throw new ConfigError(
      `CHANNEL_ID must be the channel JID ending in @newsletter (e.g. 120363000000000000@newsletter), got "${channelId}"`,
    );
  }

  const groups = requiredString(env, 'SUPPLIER_GROUPS')
    .split(',')
    .map((group) => group.trim())
    .filter(Boolean);
  if (groups.length === 0) {
    throw new ConfigError(
      'SUPPLIER_GROUPS must list at least one supplier group (JID or exact group name)',
    );
  }

  const dataDir = readString(env, 'DATA_DIR') ?? './data';
  const currencyRaw = (env.DEFAULT_CURRENCY ?? 'TSh').trim();
  if (!CURRENCIES.includes(currencyRaw as DefaultCurrency)) {
    throw new ConfigError(
      `DEFAULT_CURRENCY must be one of ${CURRENCIES.join(', ')}, got "${currencyRaw}"`,
    );
  }

  return {
    role: roleRaw as Role,
    channelId,
    groups,
    redisUrl: readString(env, 'REDIS_URL') ?? 'redis://127.0.0.1:6379',
    dataDir,
    sessionDir: readString(env, 'SESSION_DIR') ?? `${dataDir}/session`,
    aggregatorIntervalMs: readInt(env, 'AGGREGATOR_INTERVAL_MS', 60_000),
    inactivityMs: readInt(env, 'INACTIVITY_MS', 60_000),
    albumChunkSize: Math.min(10, Math.max(1, readInt(env, 'ALBUM_CHUNK_SIZE', 10))),
    mediaToTextDelayMs: readInt(env, 'MEDIA_TO_TEXT_DELAY_MS', 1_500),
    postPaceMs: readInt(env, 'POST_PACE_MS', 3_000),
    mediaTtlMs: readInt(env, 'MEDIA_TTL_MS', 24 * 60 * 60 * 1_000),
    defaultCurrency: currencyRaw as DefaultCurrency,
    streetRatezSupabaseAnonKey: readString(env, 'STREETRATEZ_SUPABASE_ANON_KEY'),
    logLevel: readString(env, 'LOG_LEVEL') ?? 'info',
    puppeteerExecutablePath: readString(env, 'PUPPETEER_EXECUTABLE_PATH'),
  };
}

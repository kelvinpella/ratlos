import 'dotenv/config';
import { spawn, type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const redisUrl = process.env.REDIS_URL?.trim() || 'redis://127.0.0.1:6379';

function redisTarget(url: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'redis:') return null;
    return {
      host: parsed.hostname || '127.0.0.1',
      port: parsed.port ? Number(parsed.port) : 6379,
    };
  } catch {
    return null;
  }
}

function localRedisPort(url: string): number | null {
  try {
    const parsed = new URL(url);
    const isLocal = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
    if (parsed.protocol !== 'redis:' || !isLocal || parsed.username || parsed.password) {
      return null;
    }
    return parsed.port ? Number(parsed.port) : 6379;
  } catch {
    return null;
  }
}

function isRedisReachable(url: string, timeoutMs = 1_000): Promise<boolean> {
  const target = redisTarget(url);
  if (target === null) return Promise.resolve(false);

  return new Promise((resolveReachable) => {
    let settled = false;
    const finish = (reachable: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveReachable(reachable);
    };
    const socket = createConnection(target);
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function waitForRedis(url: string, attempts = 40): Promise<boolean> {
  return new Promise((resolveReady) => {
    let tries = 0;
    const check = async (): Promise<void> => {
      tries += 1;
      if (await isRedisReachable(url)) {
        resolveReady(true);
        return;
      }
      if (tries >= attempts) {
        resolveReady(false);
        return;
      }
      setTimeout(() => void check(), 250);
    };
    void check();
  });
}

async function main(): Promise<void> {
  let redisProcess: ChildProcess | undefined;
  let app: ChildProcess | undefined;
  let stopping = false;

  const stop = (code: number): void => {
    if (stopping) return;
    stopping = true;
    app?.kill('SIGTERM');
    redisProcess?.kill('SIGTERM');
    setTimeout(() => process.exit(code), 500);
  };

  if (await isRedisReachable(redisUrl)) {
    console.log(`[dev] using Redis at ${redisUrl}`);
  } else {
    const port = localRedisPort(redisUrl);
    if (port === null) {
      console.error(
        `[dev] Redis at ${redisUrl} is not reachable and cannot be started automatically.`,
      );
      console.error('[dev] Start it yourself, or point REDIS_URL at a local redis://host:port.');
      process.exit(1);
    }

    console.log(`[dev] starting a local Redis on port ${port}`);
    redisProcess = spawn(
      'redis-server',
      ['--port', String(port), '--save', '', '--appendonly', 'no'],
      { stdio: 'inherit' },
    );

    redisProcess.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        console.error('[dev] redis-server is not installed. Install it with: brew install redis');
      } else {
        console.error('[dev] could not start redis-server:', error.message);
      }
      stop(1);
    });

    if (!(await waitForRedis(redisUrl))) {
      console.error('[dev] Redis did not become ready in time');
      stop(1);
      return;
    }
    console.log('[dev] Redis ready');
  }

  console.log('[dev] starting the app in watch mode (Ctrl+C stops everything)');
  app = spawn(process.execPath, ['--watch', '--import', 'tsx', 'src/main.ts'], {
    cwd: projectRoot,
    stdio: 'inherit',
    env: { ...process.env, ROLE: process.env.ROLE ?? 'all' },
  });

  app.on('exit', (code) => {
    console.log(`[dev] app exited (${code ?? 'signal'}), stopping`);
    stop(code ?? 0);
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      console.log(`\n[dev] ${signal} received, shutting down`);
      stop(0);
    });
  }
}

void main();

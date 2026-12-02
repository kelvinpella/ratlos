import 'dotenv/config';
import { spawn, type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSupervisedApp, type SupervisedApp } from './dev-supervisor';
import {
  clearInstanceLock,
  isInstanceRunning,
  readInstanceLock,
} from '../src/runtime/instance-lock';
import { stopProcessTree } from '../src/runtime/process-tree';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const redisUrl = process.env.REDIS_URL?.trim() || 'redis://127.0.0.1:6379';
const role = (process.env.ROLE?.trim() || 'all').toLowerCase();
const usesWhatsAppSession = role === 'all' || role === 'bridge';
const dataDir = resolve(projectRoot, process.env.DATA_DIR?.trim() || './data');
const sessionDir = resolve(projectRoot, process.env.SESSION_DIR?.trim() || `${dataDir}/session`);

async function stopPreviousInstance(): Promise<void> {
  const record = await readInstanceLock(sessionDir);
  if (!record || record.pid === process.pid) return;

  if (!(await isInstanceRunning(record))) {
    await clearInstanceLock(sessionDir, record.pid);
    return;
  }

  console.log(`[dev] stopping the previous app instance (pid ${record.pid})`);
  await stopProcessTree(record.pid, { gracePeriodMs: 15_000, killWaitMs: 2_000 });
  await clearInstanceLock(sessionDir, record.pid);
}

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
  let app: SupervisedApp | undefined;
  let stopping = false;

  const stop = (code: number): void => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      const stopChild = async (
        label: string,
        stopAction: (() => Promise<void>) | undefined,
      ): Promise<boolean> => {
        if (!stopAction) return true;
        try {
          await stopAction();
          return true;
        } catch (error) {
          console.error(`[dev] failed to stop ${label}:`, error);
          return false;
        }
      };

      const stopped = await Promise.all([
        stopChild('app', app ? () => app!.stop() : undefined),
        stopChild(
          'redis',
          redisProcess?.pid
            ? () =>
                stopProcessTree(redisProcess!.pid!, {
                  gracePeriodMs: 3_000,
                  killWaitMs: 1_000,
                })
            : undefined,
        ),
      ]);
      process.exit(stopped.every(Boolean) ? code : 1);
    })();
  };

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (stopping) return;
      console.log(`\n[dev] ${signal} received, shutting down`);
      stop(0);
    });
  }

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
      { detached: process.platform !== 'win32', stdio: 'inherit' },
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
    if (stopping) return;
    console.log('[dev] Redis ready');
  }

  if (stopping) return;

  try {
    if (usesWhatsAppSession) await stopPreviousInstance();
  } catch (error) {
    console.error('[dev] could not stop the previous app instance:', error);
    stop(1);
    return;
  }

  if (stopping) return;

  console.log('[dev] starting the app with source watching (Ctrl+C stops everything)');
  try {
    app = startSupervisedApp({
      command: process.execPath,
      args: ['--import', 'tsx', resolve(projectRoot, 'src/main.ts')],
      cwd: projectRoot,
      watchPath: resolve(projectRoot, 'src'),
      stdio: 'inherit',
      env: { ...process.env, ROLE: role },
      onError: (error) => console.error('[dev] app supervisor error:', error),
      onExit: (code) => {
        console.log(`[dev] app exited (${code}), stopping`);
        stop(code);
      },
    });
  } catch (error) {
    console.error('[dev] could not watch the source directory:', error);
    stop(1);
  }

  if (!app) {
    return;
  }
}

void main();

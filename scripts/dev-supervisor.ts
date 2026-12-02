import { watch, type FSWatcher } from 'node:fs';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { stopProcessTree } from '../src/runtime/process-tree';

export interface SupervisedAppOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  watchPath: string;
  debounceMs?: number;
  stdio?: SpawnOptions['stdio'];
  onExit(code: number): void;
  onError(error: Error): void;
}

export interface SupervisedApp {
  stop(): Promise<void>;
}

export function startSupervisedApp(options: SupervisedAppOptions): SupervisedApp {
  const watcher: FSWatcher = watch(options.watchPath, { recursive: true }, scheduleRestart);
  let app: ChildProcess | undefined;
  let stopping = false;
  let restarting = false;
  let restartTimer: NodeJS.Timeout | undefined;
  let restartPromise: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;

  watcher.on('error', (error) => {
    void fail(error);
  });

  launch();

  return {
    stop() {
      if (stopPromise) return stopPromise;
      stopping = true;
      closeWatcher();
      stopPromise = stopApp();
      return stopPromise;
    },
  };

  function launch(): void {
    if (stopping) return;
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      detached: process.platform !== 'win32',
      stdio: options.stdio ?? 'inherit',
    });
    app = child;

    child.once('error', (error) => {
      if (app !== child) return;
      options.onError(error);
      void handleExit(child, 1);
    });
    child.once('exit', (code) => {
      void handleExit(child, code ?? 1);
    });
  }

  function scheduleRestart(): void {
    if (stopping) return;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      void restartApp();
    }, options.debounceMs ?? 150);
  }

  function restartApp(): Promise<void> {
    if (stopping || restarting || !app) return Promise.resolve();
    restarting = true;
    const child = app;
    restartPromise = (async () => {
      try {
        if (child.pid) await stopProcessTree(child.pid);
      } catch (error) {
        options.onError(asError(error));
        stopping = true;
        closeWatcher();
        options.onExit(1);
        return;
      }

      if (stopping) return;
      if (app === child) app = undefined;
      launch();
    })().finally(() => {
      restarting = false;
      restartPromise = undefined;
    });
    return restartPromise;
  }

  async function handleExit(child: ChildProcess, code: number): Promise<void> {
    if (app !== child) return;
    app = undefined;
    if (stopping || restarting) return;

    stopping = true;
    closeWatcher();
    try {
      if (child.pid) await stopProcessTree(child.pid);
    } catch (error) {
      options.onError(asError(error));
      code = 1;
    }
    options.onExit(code);
  }

  async function fail(error: Error): Promise<void> {
    if (stopping) return;
    options.onError(error);
    stopping = true;
    closeWatcher();
    try {
      await stopApp();
    } catch (stopError) {
      options.onError(asError(stopError));
    }
    options.onExit(1);
  }

  async function stopApp(): Promise<void> {
    if (restartPromise) await restartPromise;
    const child = app;
    app = undefined;
    if (child?.pid) await stopProcessTree(child.pid);
  }

  function closeWatcher(): void {
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = undefined;
    watcher.close();
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error), { cause: error });
}

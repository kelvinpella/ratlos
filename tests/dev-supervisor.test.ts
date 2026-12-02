import assert from 'node:assert/strict';
import { createConnection, createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { startSupervisedApp } from '../scripts/dev-supervisor';

const serverScript = [
  "const { createServer } = require('node:net');",
  'const server = createServer();',
  "server.listen(Number(process.argv[1]), '127.0.0.1');",
  'setInterval(() => {}, 1000);',
].join('\n');

const appScript = [
  "const { spawn } = require('node:child_process');",
  `spawn(process.execPath, ['-e', ${JSON.stringify(serverScript)}, process.argv[1]], { stdio: 'ignore' });`,
  'setTimeout(() => process.exit(23), 300);',
  'setInterval(() => {}, 1000);',
].join('\n');

const persistentAppScript = [
  "const { spawn } = require('node:child_process');",
  `spawn(process.execPath, ['-e', ${JSON.stringify(serverScript)}, process.argv[1]], { stdio: 'ignore' });`,
  'setInterval(() => {}, 1000);',
].join('\n');

const reloadAppScript = [
  "const fs = require('node:fs');",
  'const marker = process.argv[1];',
  'const count = Number(fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "0");',
  'fs.writeFileSync(marker, String(count + 1));',
  'setInterval(() => {}, 1000);',
].join('\n');

describe('startSupervisedApp', () => {
  it(
    'stops app descendants and releases their ports after the app exits',
    { timeout: 10_000, skip: process.platform === 'win32' },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'ratlos-dev-supervisor-'));
      const port = await getFreePort();
      let resolveExit!: (code: number) => void;
      let rejectExit!: (error: Error) => void;
      const exited = new Promise<number>((resolve, reject) => {
        resolveExit = resolve;
        rejectExit = reject;
      });

      const supervised = startSupervisedApp({
        command: process.execPath,
        args: ['-e', appScript, String(port)],
        cwd: directory,
        watchPath: directory,
        stdio: 'ignore',
        onExit: resolveExit,
        onError: rejectExit,
      });

      try {
        assert.equal(await waitForPortState(port, true), true);
        assert.equal(await exited, 23);
        assert.equal(await waitForPortState(port, false), true);
      } finally {
        await supervised.stop();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it(
    'stops app descendants and releases their ports on explicit shutdown',
    { timeout: 10_000, skip: process.platform === 'win32' },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'ratlos-dev-stop-'));
      const port = await getFreePort();
      let exitCode: number | undefined;
      let supervisorError: Error | undefined;
      const supervised = startSupervisedApp({
        command: process.execPath,
        args: ['-e', persistentAppScript, String(port)],
        cwd: directory,
        watchPath: directory,
        stdio: 'ignore',
        onExit: (code) => {
          exitCode = code;
        },
        onError: (error) => {
          supervisorError = error;
        },
      });

      try {
        assert.equal(await waitForPortState(port, true), true);
        await supervised.stop();
        assert.equal(await waitForPortState(port, false), true);
        assert.equal(exitCode, undefined);
        assert.equal(supervisorError, undefined);
      } finally {
        await supervised.stop();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it('restarts the app when source files change', { timeout: 10_000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ratlos-dev-reload-'));
    const sourceDirectory = join(directory, 'src');
    const marker = join(directory, 'launch-count');
    let unexpectedExit: number | undefined;
    let supervisorError: Error | undefined;
    await mkdir(sourceDirectory);

    const supervised = startSupervisedApp({
      command: process.execPath,
      args: ['-e', reloadAppScript, marker],
      cwd: directory,
      watchPath: sourceDirectory,
      stdio: 'ignore',
      onExit: (code) => {
        unexpectedExit = code;
      },
      onError: (error) => {
        supervisorError = error;
      },
    });

    try {
      assert.equal(await waitForFileContents(marker, '1'), true);
      await writeFile(join(sourceDirectory, 'changed.ts'), 'export {};');
      assert.equal(await waitForFileContents(marker, '2'), true);
      assert.equal(unexpectedExit, undefined);
      assert.equal(supervisorError, undefined);
    } finally {
      await supervised.stop();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

async function getFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

async function waitForPortState(port: number, expectedOpen: boolean): Promise<boolean> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if ((await isPortOpen(port)) === expectedOpen) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

async function waitForFileContents(path: string, expected: string): Promise<boolean> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    try {
      if ((await readFile(path, 'utf8')) === expected) return true;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

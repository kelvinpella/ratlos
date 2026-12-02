import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { describe, it } from 'node:test';
import { stopProcessTree } from '../src/runtime/process-tree';

const childScript = [
  "const { createServer } = require('node:net');",
  'const server = createServer();',
  "server.listen(0, '127.0.0.1', () => console.log(server.address().port));",
  'setInterval(() => {}, 1000);',
].join('\n');

const parentScript = [
  "const { spawn } = require('node:child_process');",
  `spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], { stdio: ['ignore', 'inherit', 'inherit'] });`,
  'setInterval(() => {}, 1000);',
].join('\n');

describe('stopProcessTree', () => {
  it(
    'stops descendants and releases their listening ports',
    { timeout: 10_000, skip: process.platform === 'win32' },
    async () => {
      const parent = spawn(process.execPath, ['-e', parentScript], {
        detached: true,
        stdio: ['ignore', 'pipe', 'inherit'],
      });

      try {
        assert.ok(parent.pid);
        const port = await readPort(parent);

        await stopProcessTree(parent.pid, { gracePeriodMs: 500, killWaitMs: 2_000 });

        assert.equal(await waitForPortState(port, false), true);
        assert.equal(parent.exitCode, null);
        assert.notEqual(parent.signalCode, null);
      } finally {
        if (parent.pid) {
          try {
            process.kill(-parent.pid, 'SIGKILL');
          } catch (error) {
            if (!isMissingProcess(error)) throw error;
          }
          if (parent.exitCode === null && parent.signalCode === null) {
            await once(parent, 'exit');
          }
        }
      }
    },
  );
});

async function readPort(process: ChildProcess): Promise<number> {
  const stdout = process.stdout;
  assert.ok(stdout);
  stdout.setEncoding('utf8');

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('fixture did not open a port')), 5_000);
    let output = '';

    stdout.on('data', (chunk: string) => {
      output += chunk;
      const port = Number(output.trim().split('\n').at(-1));
      if (Number.isInteger(port) && port > 0) {
        clearTimeout(timeout);
        resolve(port);
      }
    });
    process.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    process.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error('fixture parent exited before opening a port'));
    });
  });
}

async function waitForPortState(port: number, expectedOpen: boolean): Promise<boolean> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const open = await isPortOpen(port);
    if (open === expectedOpen) return true;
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

function isMissingProcess(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ESRCH';
}

import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import pino from 'pino';
import { logError } from '../src/logger';

describe('logError', () => {
  it('serializes an Error message and stack into the JSON log', () => {
    const output = new PassThrough();
    let line = '';
    output.on('data', (chunk: Buffer) => {
      line += chunk.toString();
    });

    const logger = pino({ level: 'error' }, output);
    logError(logger, new Error('browser launch failed'), 'WhatsApp client failed to initialize');

    const record = JSON.parse(line) as {
      err?: { message?: string; stack?: string };
      msg?: string;
    };
    assert.equal(record.msg, 'WhatsApp client failed to initialize');
    assert.equal(record.err?.message, 'browser launch failed');
    assert.match(record.err?.stack ?? '', /Error: browser launch failed/);
  });
});

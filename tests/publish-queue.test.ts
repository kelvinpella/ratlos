import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPublishQueue, PUBLISH_QUEUE } from '../src/queue/publish-queue';

describe('createPublishQueue', () => {
  it('configures retries with exponential backoff for transient publish failures', async () => {
    const queue = createPublishQueue({ host: '127.0.0.1', port: 6379 });
    try {
      assert.equal(queue.name, PUBLISH_QUEUE);
      assert.equal(queue.opts.defaultJobOptions?.attempts, 3);
      assert.deepEqual(queue.opts.defaultJobOptions?.backoff, {
        type: 'exponential',
        delay: 5_000,
      });
    } finally {
      await queue.close();
    }
  });
});

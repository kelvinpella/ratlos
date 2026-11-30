import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isMonitoredGroup } from '../src/domain/allowlist';
import { phoneFromJid } from '../src/domain/phone';

describe('isMonitoredGroup', () => {
  it('matches exact JIDs and case-insensitive group names', () => {
    assert.equal(isMonitoredGroup('1203@g.us', 'Other', ['1203@g.us']), true);
    assert.equal(isMonitoredGroup('999@g.us', 'Kariakoo Shoes', ['kariakoo shoes']), true);
    assert.equal(isMonitoredGroup('999@g.us', 'Random', ['kariakoo shoes']), false);
  });
});

describe('phoneFromJid', () => {
  it('formats international numbers and rejects hidden ones', () => {
    assert.equal(phoneFromJid('255754123456@c.us'), '+255754123456');
    assert.equal(phoneFromJid('255754123456@lid'), null);
    assert.equal(phoneFromJid('12345@c.us'), null);
    assert.equal(phoneFromJid(undefined), null);
  });
});

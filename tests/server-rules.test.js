const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { writeFileAtomic } = require('../server/persistence');
const {
  SUBSCRIBE_STATUS_PHRASES,
  isNearbyRecruitingSquad,
  isValidSubscribePhrase
} = require('../server/rules');

test('subscription status phrases satisfy WeChat phrase constraints', () => {
  Object.values(SUBSCRIBE_STATUS_PHRASES).forEach((value) => {
    assert.equal(isValidSubscribePhrase(value), true);
  });
  assert.equal(isValidSubscribePhrase('15分钟后发车'), false);
  assert.equal(isValidSubscribePhrase('超过五个汉字'), false);
});

test('nearby check covers every eligible squad without creator filtering', () => {
  const targetAt = Date.parse('2026-07-25T19:00:00+08:00');
  const base = {
    id: 1,
    departDate: '2026-07-25',
    status: 'recruiting',
    passengers: [{ id: 1 }],
    capacity: 5
  };
  const check = (squad, departAt = targetAt) => isNearbyRecruitingSquad({
    squad,
    excludeId: 0,
    queryDate: '2026-07-25',
    targetAt,
    now: targetAt - 60 * 60 * 1000,
    departAt,
    windowMs: 30 * 60 * 1000
  });

  assert.equal(check({ ...base, creatorOpenid: 'another-user' }), true);
  assert.equal(check(base, targetAt + 30 * 60 * 1000), true);
  assert.equal(check(base, targetAt + 31 * 60 * 1000), false);
  assert.equal(check({ ...base, passengers: Array(5).fill({}) }), false);
  assert.equal(check({ ...base, status: 'cancelled' }), false);
});

test('atomic file writes replace complete content and restrict permissions', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gangwa-persistence-'));
  const filePath = path.join(directory, 'data.json');
  try {
    writeFileAtomic(filePath, JSON.stringify({ version: 1 }));
    writeFileAtomic(filePath, JSON.stringify({ version: 2 }));
    assert.deepEqual(JSON.parse(fs.readFileSync(filePath, 'utf8')), { version: 2 });
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(directory), ['data.json']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

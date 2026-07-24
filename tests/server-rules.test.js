const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { writeFileAtomic } = require('../server/persistence');
const {
  addSubscriptionGrants,
  consumeSubscriptionGrant,
  hasSubscriptionGrant
} = require('../server/subscription-grants');
const {
  SUBSCRIBE_STATUS_PHRASES,
  buildSquadFullMessage,
  clearGroupScopedData,
  isNearbyRecruitingSquad,
  isValidGroupVerification,
  isValidSubscribePhrase,
  shouldNotifySquadFull
} = require('../server/rules');

test('subscription status phrases satisfy WeChat phrase constraints', () => {
  assert.deepEqual(SUBSCRIBE_STATUS_PHRASES, {
    dismissed: '已取消',
    departingSoon: '即将发车'
  });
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

test('each accepted one-time subscription creates and consumes exactly one grant', () => {
  const user = { subscriptionGrants: [] };
  const allowedTemplateIds = new Set(['member-change']);

  assert.equal(addSubscriptionGrants(user, ['member-change'], 10, allowedTemplateIds, 1000), 1);
  assert.equal(addSubscriptionGrants(user, ['member-change'], 10, allowedTemplateIds, 2000), 1);
  assert.equal(user.subscriptionGrants.length, 2);
  assert.equal(hasSubscriptionGrant(user, 'member-change', 10), true);

  assert.equal(consumeSubscriptionGrant(user, 'member-change', 10), true);
  assert.equal(user.subscriptionGrants.length, 1);
  assert.equal(hasSubscriptionGrant(user, 'member-change', 10), true);

  assert.equal(consumeSubscriptionGrant(user, 'member-change', 10), true);
  assert.equal(user.subscriptionGrants.length, 0);
  assert.equal(hasSubscriptionGrant(user, 'member-change', 10), false);
  assert.equal(consumeSubscriptionGrant(user, 'member-change', 10), false);
});

test('unaccepted or unknown subscription templates do not create grants', () => {
  const user = {};
  const allowedTemplateIds = new Set(['known']);

  assert.equal(addSubscriptionGrants(user, ['unknown'], 10, allowedTemplateIds), 0);
  assert.deepEqual(user.subscriptionGrants, []);
});

test('squad full notification only fires when passenger count first reaches capacity', () => {
  assert.equal(shouldNotifySquadFull({ previousCount: 4, nextCount: 5, capacity: 5 }), true);
  assert.equal(shouldNotifySquadFull({ previousCount: 3, nextCount: 4, capacity: 5 }), false);
  assert.equal(shouldNotifySquadFull({ previousCount: 5, nextCount: 6, capacity: 5 }), false);
  assert.equal(shouldNotifySquadFull({ previousCount: 6, nextCount: 5, capacity: 5 }), false);
});

test('squad full notification lists every passenger and current passenger count', () => {
  assert.deepEqual(buildSquadFullMessage({
    passengers: [
      { nickname: 'QQ' },
      { nickname: 'Puppyoo' },
      { nickname: 'q' },
      { nickname: 'youska' }
    ]
  }), {
    passengerNames: 'QQ/Puppyoo/q/youska',
    participantCount: '已有4人加入车队'
  });
});

test('group verification belongs to the current binding cycle and only root admin bypasses it', () => {
  const base = {
    allowedGroupOpenGid: 'group-current',
    allowedGroupBoundAt: 200,
    groupOpenGid: 'group-current',
    groupVerified: true,
    now: 300,
    ttl: 1000
  };
  assert.equal(isValidGroupVerification({ ...base, isRootAdmin: false, groupVerifiedAt: 199 }), false);
  assert.equal(isValidGroupVerification({ ...base, isRootAdmin: false, groupVerifiedAt: 200 }), true);
  assert.equal(isValidGroupVerification({ ...base, isRootAdmin: false, groupOpenGid: 'group-other', groupVerifiedAt: 250 }), false);
  assert.equal(isValidGroupVerification({ ...base, isRootAdmin: true, groupOpenGid: '', groupVerified: false, groupVerifiedAt: 0 }), true);
});

test('group unbind clears every subscription grant including retained root admin grants', () => {
  const data = {
    settings: {
      allowedGroupOpenGid: 'group-1',
      allowedGroupBoundAt: 100,
      allowedGroupBoundBy: 'root'
    },
    squads: [{ id: 1 }],
    users: [
      {
        openid: 'root',
        role: 'admin',
        groupOpenGid: 'group-1',
        groupVerified: true,
        groupVerifiedAt: 100,
        joinedSquadIds: [1],
        createdSquadIds: [1],
        subscribedTemplateIds: ['legacy-template'],
        subscriptionGrants: [{ templateId: 'status', squadId: 1 }]
      },
      {
        openid: 'member',
        role: 'member',
        subscriptionGrants: [{ templateId: 'status', squadId: 1 }]
      }
    ]
  };

  clearGroupScopedData(data, (user) => user.role === 'admin');

  assert.deepEqual(data.settings, {});
  assert.deepEqual(data.squads, []);
  assert.equal(data.users.length, 1);
  assert.equal(data.users[0].openid, 'root');
  assert.deepEqual(data.users[0].subscriptionGrants, []);
  assert.deepEqual(data.users[0].joinedSquadIds, []);
  assert.deepEqual(data.users[0].createdSquadIds, []);
  assert.equal('subscribedTemplateIds' in data.users[0], false);
  assert.equal('groupOpenGid' in data.users[0], false);
});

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
  SUBSTITUTE_CAPACITY,
  appendGroupVerificationAudit,
  buildSquadFullMessage,
  captureDepartedSquadSnapshots,
  clearGroupScopedData,
  getBeijingMonth,
  getMemberMonthlyStats,
  getSquadJoinSeatError,
  getSquadMembers,
  getSquadTitleLength,
  incrementMemberMonthlyStat,
  isNearbyRecruitingSquad,
  isProtectedSquadLeader,
  isValidGroupVerification,
  isValidSubscribePhrase,
  normalizeMemberStatsData,
  normalizeGroupVerificationAudits,
  shouldNotifySquadFull
} = require('../server/rules');

test('subscription status phrases satisfy WeChat phrase constraints', () => {
  assert.deepEqual(SUBSCRIBE_STATUS_PHRASES, {
    dismissed: '车队已解散',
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

test('squad title length counts ASCII as one and non-ASCII as two', () => {
  assert.equal(getSquadTitleLength('abcdefghijabcdefghij'), 20);
  assert.equal(getSquadTitleLength('一二三四五六七八九十'), 20);
  assert.equal(getSquadTitleLength('一二三四五六七八九十一'), 22);
  assert.equal(getSquadTitleLength('排位ABC123'), 10);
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

test('squad substitute seats are independent and fixed at three', () => {
  const squad = {
    capacity: 2,
    passengers: [
      { openid: 'leader' },
      { openid: 'member' }
    ],
    substitutes: [
      { openid: 'sub-1' },
      { openid: 'sub-2' }
    ]
  };

  assert.equal(SUBSTITUTE_CAPACITY, 3);
  assert.equal(getSquadMembers(squad).length, 4);
  assert.equal(getSquadJoinSeatError(squad, 'new-user', 'passenger'), '正常车队已满，请选择加入替补');
  assert.equal(getSquadJoinSeatError(squad, 'new-user', 'substitute'), '');
  assert.equal(getSquadJoinSeatError(squad, 'sub-1', 'passenger'), '你已在车队中');
  squad.substitutes.push({ openid: 'sub-3' });
  assert.equal(getSquadJoinSeatError(squad, 'new-user', 'substitute'), '替补位置已满');
});

test('squad leader cannot be removed by member management', () => {
  const squad = { creatorOpenid: 'leader' };
  assert.equal(isProtectedSquadLeader(squad, { openid: 'leader' }), true);
  assert.equal(isProtectedSquadLeader(squad, { openid: 'legacy', isLeader: true }), true);
  assert.equal(isProtectedSquadLeader(squad, { openid: 'member' }), false);
  assert.equal(isProtectedSquadLeader(squad, { openid: 'substitute' }), false);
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

test('squad full notification adds an ellipsis when passenger names exceed 20 characters', () => {
  const message = buildSquadFullMessage({
    passengers: [
      { nickname: '一二三四五六七八九十' },
      { nickname: '甲乙丙丁戊己庚辛壬癸' }
    ]
  });

  assert.equal(message.passengerNames, '一二三四五六七八九十/甲乙丙丁戊己庚辛…');
  assert.equal(Array.from(message.passengerNames).length, 20);
});

test('member activity statistics persist departed passenger snapshots after squads are removed', () => {
  const data = {
    users: [
      { openid: 'alice', nickname: '小艾' },
      { openid: 'bob', nickname: '小北' },
      { openid: 'carol', nickname: '小陈' }
    ],
    memberMonthlyStats: {},
    memberStatsConfig: {
      substituteStartedAt: Date.parse('2026-08-01T00:00:00+08:00')
    },
    squads: [
      {
        id: 1,
        createdAt: 1001,
        creatorOpenid: 'alice',
        creatorName: '小艾',
        departDate: '2026-07-20',
        departTime: '20:00:00',
        passengers: [
          { openid: 'alice', nickname: '小艾' },
          { openid: 'bob', nickname: '小北' },
          { openid: 'bob', nickname: '重复乘员' }
        ],
        substitutes: [
          { openid: 'carol', nickname: '小陈' },
          { openid: 'carol', nickname: '重复替补' }
        ]
      },
      {
        id: 2,
        createdAt: 1002,
        creatorOpenid: 'bob',
        creatorName: '小北',
        departDate: '2026-08-10',
        departTime: '20:00:00',
        passengers: [{ openid: 'bob', nickname: '小北' }],
        substitutes: [{ openid: 'alice', nickname: '小艾' }]
      },
      {
        id: 3,
        createdAt: 1003,
        creatorOpenid: 'alice',
        creatorName: '小艾',
        departDate: '2026-08-31',
        departTime: '20:00:00',
        passengers: [{ openid: 'alice', nickname: '小艾' }],
        substitutes: []
      },
      {
        id: 4,
        createdAt: 1004,
        creatorOpenid: 'alice',
        creatorName: '小艾',
        departDate: '2026-07-21',
        departTime: '20:00:00',
        status: 'cancelled',
        passengers: [{ openid: 'alice', nickname: '小艾' }],
        substitutes: [{ openid: 'carol', nickname: '小陈' }]
      }
    ]
  };

  incrementMemberMonthlyStat(data, data.users[0], 'dismissed', Date.parse('2026-07-01T00:00:00Z'));

  assert.equal(getBeijingMonth(Date.parse('2026-06-30T15:59:59Z')), '2026-06');
  assert.equal(getBeijingMonth(Date.parse('2026-06-30T16:00:00Z')), '2026-07');
  const snapshotAt = Date.parse('2026-08-15T00:00:00Z');
  assert.equal(captureDepartedSquadSnapshots(data, snapshotAt), true);
  assert.equal(Object.keys(data.departedSquadSnapshots).length, 2);
  assert.equal(data.departedSquadSnapshots['1:1001'].creator.openid, 'alice');
  assert.deepEqual(data.departedSquadSnapshots['1:1001'].substituteMembers, [
    { openid: 'carol', nickname: '小陈' }
  ]);
  assert.equal(captureDepartedSquadSnapshots(data, snapshotAt), false);
  delete data.departedSquadSnapshots['1:1001'].creator;
  data.squads = [];

  assert.deepEqual(getMemberMonthlyStats(data, '2026-07', '2026-08'), [
    {
      openid: 'bob',
      nickname: '小北',
      createdCount: 1,
      joinedCount: 1,
      substituteCount: 0,
      dismissedCount: 0,
      totalCount: 2
    },
    {
      openid: 'alice',
      nickname: '小艾',
      createdCount: 1,
      joinedCount: 0,
      substituteCount: 1,
      dismissedCount: 1,
      totalCount: 1
    },
    {
      openid: 'carol',
      nickname: '小陈',
      createdCount: 0,
      joinedCount: 0,
      substituteCount: 0,
      dismissedCount: 0,
      totalCount: 0
    }
  ]);
});

test('member statistics migration preserves historical creators and starts substitutes from zero', () => {
  const startedAt = Date.parse('2026-07-31T00:00:00+08:00');
  const data = {
    departedSquadSnapshots: {
      '1:1001': {
        departedAt: startedAt - 1000,
        departMonth: '2026-07',
        members: [{ openid: 'leader', nickname: '车头' }],
        substituteMembers: [{ openid: 'substitute', nickname: '旧替补' }]
      }
    }
  };

  assert.equal(normalizeMemberStatsData(data, startedAt), true);
  assert.equal(data.memberStatsConfig.substituteStartedAt, startedAt);
  assert.deepEqual(data.departedSquadSnapshots['1:1001'].creator, {
    openid: 'leader',
    nickname: '车头'
  });
  assert.equal(normalizeMemberStatsData(data, startedAt + 1000), false);
  assert.equal(data.memberStatsConfig.substituteStartedAt, startedAt);
  assert.deepEqual(getMemberMonthlyStats(data, '2026-07', '2026-07'), [
    {
      openid: 'leader',
      nickname: '车头',
      createdCount: 1,
      joinedCount: 0,
      substituteCount: 0,
      dismissedCount: 0,
      totalCount: 1
    }
  ]);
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

test('group verification audits retain bounded recent success and failure records', () => {
  const day = 24 * 60 * 60 * 1000;
  const now = Date.parse('2026-07-28T00:00:00Z');
  const data = {
    groupVerificationAudits: [
      { openid: 'old', nickname: '旧成员', attemptedAt: now - 91 * day, result: 'blocked', reason: 'group_mismatch' }
    ]
  };
  const user = { openid: 'member-1', nickname: '新成员' };

  appendGroupVerificationAudit(data, user, { result: 'blocked', reason: 'group_mismatch' }, now);
  appendGroupVerificationAudit(data, user, { result: 'success', reason: 'verified' }, now + 1);

  assert.deepEqual(data.groupVerificationAudits, [
    {
      openid: 'member-1',
      nickname: '新成员',
      attemptedAt: now,
      result: 'blocked',
      reason: 'group_mismatch'
    },
    {
      openid: 'member-1',
      nickname: '新成员',
      attemptedAt: now + 1,
      result: 'success',
      reason: 'verified'
    }
  ]);
  assert.equal(normalizeGroupVerificationAudits(data, now + 2), false);
});

test('group unbind clears every subscription grant including retained root admin grants', () => {
  const data = {
    groupVerificationAudits: [
      { openid: 'member', nickname: '成员', attemptedAt: 100, result: 'success', reason: 'verified' }
    ],
    memberMonthlyStats: {
      '2026-07': {
        member: { openid: 'member', nickname: '成员', createdCount: 1, joinedCount: 2, dismissedCount: 0 }
      }
    },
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
  assert.equal(data.memberMonthlyStats['2026-07'].member.joinedCount, 2);
  assert.equal(data.groupVerificationAudits.length, 1);
});

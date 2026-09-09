const SUBSCRIBE_STATUS_PHRASES = Object.freeze({
  dismissed: '车队已解散',
  departingSoon: '即将发车'
});
const SUBSTITUTE_CAPACITY = 3;
const MIN_SQUAD_CAPACITY = 2;
const MAX_SQUAD_CAPACITY = 20;

const normalizeSquadCapacity = (value) => {
  const next = Number(value);
  if (!Number.isInteger(next) || next < MIN_SQUAD_CAPACITY || next > MAX_SQUAD_CAPACITY) {
    throw new Error(`队伍人数必须是 ${MIN_SQUAD_CAPACITY} 到 ${MAX_SQUAD_CAPACITY} 的整数`);
  }
  return next;
};

const isValidSubscribePhrase = (value) => (
  typeof value === 'string'
  && /^[\u3400-\u9fff]{1,5}$/.test(value)
);

Object.values(SUBSCRIBE_STATUS_PHRASES).forEach((value) => {
  if (!isValidSubscribePhrase(value)) throw new Error(`订阅消息状态短语不合法：${value}`);
});

const isNearbyRecruitingSquad = ({
  squad,
  excludeId,
  queryDate,
  targetAt,
  now,
  departAt,
  windowMs
}) => (
  squad.id !== excludeId
  && squad.departDate === queryDate
  && squad.status !== 'cancelled'
  && departAt > now
  && squad.passengers.length < squad.capacity
  && Math.abs(departAt - targetAt) <= windowMs
);

const shouldNotifySquadFull = ({ previousCount, nextCount, capacity }) => (
  Number.isInteger(previousCount)
  && Number.isInteger(nextCount)
  && Number.isInteger(capacity)
  && previousCount < capacity
  && nextCount >= capacity
);

const getSquadMembers = (squad) => [
  ...(Array.isArray(squad?.passengers) ? squad.passengers : []),
  ...(Array.isArray(squad?.substitutes) ? squad.substitutes : [])
];

const isRankedSquad = (squad) => Array.isArray(squad?.tags) && squad.tags.includes('排位车');

const getTodayRiderCount = (squads, today) => {
  const riderOpenids = new Set();
  (Array.isArray(squads) ? squads : []).forEach((squad) => {
    if (squad?.departDate !== today || squad.status === 'cancelled') return;
    getSquadMembers(squad).forEach((member) => {
      const openid = String(member?.openid || '').trim();
      if (openid) riderOpenids.add(openid);
    });
  });
  return riderOpenids.size;
};

const getSquadJoinSeatError = (squad, openid, joinAs) => {
  if (getSquadMembers(squad).some((member) => member.openid === openid)) return '你已在车队中';
  if (joinAs === 'substitute') {
    return (squad.substitutes || []).length >= SUBSTITUTE_CAPACITY ? '替补位置已满' : '';
  }
  return squad.passengers.length >= squad.capacity ? '正常车队已满，请选择加入替补' : '';
};

const isProtectedSquadLeader = (squad, member) => Boolean(
  member
  && (member.isLeader || (member.openid && member.openid === squad?.creatorOpenid))
);

const getSquadTitleLength = (value) => Array.from(String(value || ''))
  .reduce((length, character) => length + (/^[\x00-\x7F]$/.test(character) ? 1 : 2), 0);

const truncateWechatThing = (value, maxLength = 20) => {
  const characters = Array.from(String(value || ''));
  if (characters.length <= maxLength) return characters.join('');
  if (maxLength <= 0) return '';
  return `${characters.slice(0, maxLength - 1).join('')}…`;
};

const buildSquadFullMessage = (squad) => ({
  passengerNames: truncateWechatThing(
    squad.passengers
      .map((passenger) => String(passenger.nickname || '').trim())
      .filter(Boolean)
      .join('/')
  ),
  participantCount: truncateWechatThing(`已有${squad.passengers.length}人加入车队`)
});

const MEMBER_ACTIVITY_FIELDS = Object.freeze({
  dismissed: 'dismissedCount'
});
const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
const SQUAD_HISTORY_START_AT = Date.parse('2026-09-01T00:00:00+08:00');
const GROUP_VERIFICATION_AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const GROUP_VERIFICATION_AUDIT_MAX_ENTRIES = 5000;

const getBeijingMonth = (timestamp = Date.now()) => (
  new Date(Number(timestamp) + BEIJING_OFFSET).toISOString().slice(0, 7)
);

const normalizeMemberMonthlyStat = (openid, entry = {}) => ({
  openid,
  nickname: String(entry.nickname || '未命名成员'),
  gameId: String(entry.gameId || ''),
  createdCount: Math.max(0, Number(entry.createdCount || 0)),
  joinedCount: Math.max(0, Number(entry.joinedCount || 0)),
  substituteCount: Math.max(0, Number(entry.substituteCount || 0)),
  dismissedCount: Math.max(0, Number(entry.dismissedCount || 0))
});

const incrementMemberMonthlyStat = (data, user, action, timestamp = Date.now()) => {
  const field = MEMBER_ACTIVITY_FIELDS[action];
  if (!field) throw new Error('未知成员统计动作');
  const month = getBeijingMonth(timestamp);
  data.memberMonthlyStats = data.memberMonthlyStats && typeof data.memberMonthlyStats === 'object'
    ? data.memberMonthlyStats
    : {};
  const monthStats = data.memberMonthlyStats[month] && typeof data.memberMonthlyStats[month] === 'object'
    ? data.memberMonthlyStats[month]
    : {};
  const current = normalizeMemberMonthlyStat(user.openid, monthStats[user.openid]);
  current.nickname = String(user.nickname || current.nickname || '未命名成员');
  current.gameId = String(user.gameId || current.gameId || '');
  current[field] += 1;
  monthStats[user.openid] = current;
  data.memberMonthlyStats[month] = monthStats;
  return current;
};

const getSquadDepartAt = (squad) => {
  const date = String(squad?.departDate || '');
  const time = String(squad?.departTime || '').slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return Number.POSITIVE_INFINITY;
  }
  return new Date(`${date}T${time}:00+08:00`).getTime();
};

const isStatisticsUser = (openid) => (
  openid
  && !String(openid).startsWith('mock_')
  && !String(openid).startsWith('guest_')
);

const collectSnapshotMembers = (members) => {
  const result = [];
  const countedOpenids = new Set();
  (Array.isArray(members) ? members : []).forEach((member) => {
    const openid = String(member?.openid || '');
    if (!isStatisticsUser(openid) || countedOpenids.has(openid)) return;
    countedOpenids.add(openid);
    result.push({
      openid,
      nickname: String(member.nickname || '未命名成员'),
      gameId: String(member.gameId || '')
    });
  });
  return result;
};

const getSquadHistoryKey = (squad) => `${Number(squad?.id)}:${Number(squad?.createdAt)}`;

const isSquadHistoryEligible = (squad) => {
  const createdAt = Number(squad?.createdAt || 0);
  return Number.isFinite(createdAt) && createdAt >= SQUAD_HISTORY_START_AT;
};

const normalizeSquadHistoryData = (data) => {
  if (data.squadHistory && typeof data.squadHistory === 'object' && !Array.isArray(data.squadHistory)) return false;
  data.squadHistory = {};
  return true;
};

const normalizeSquadHistoryMember = (member, seatType) => ({
  id: Number(member?.id || 0),
  openid: String(member?.openid || ''),
  nickname: String(member?.nickname || '未命名成员'),
  gameId: String(member?.gameId || ''),
  role: String(member?.role || ''),
  note: String(member?.note || ''),
  isLeader: member?.isLeader === true,
  seatType
});

const syncSquadHistoryRecord = (data, squad, updatedAt = Date.now()) => {
  if (!isSquadHistoryEligible(squad)) return { record: undefined, changed: false };
  normalizeSquadHistoryData(data);
  const key = getSquadHistoryKey(squad);
  const existing = data.squadHistory[key];
  if (existing && existing.outcome && existing.outcome !== 'pending') {
    return { record: existing, changed: false };
  }

  const passengers = (Array.isArray(squad.passengers) ? squad.passengers : [])
    .map((member) => normalizeSquadHistoryMember(member, 'passenger'));
  const substitutes = (Array.isArray(squad.substitutes) ? squad.substitutes : [])
    .map((member) => normalizeSquadHistoryMember(member, 'substitute'));
  const membersEver = new Map(
    (Array.isArray(existing?.membersEver) ? existing.membersEver : [])
      .map((member) => [String(member.openid || `member:${member.id}`), member])
  );
  [...passengers, ...substitutes].forEach((member) => {
    const memberKey = String(member.openid || `member:${member.id}`);
    const previous = membersEver.get(memberKey);
    membersEver.set(memberKey, {
      ...previous,
      ...member,
      firstSeenAt: Number(previous?.firstSeenAt || updatedAt),
      lastRecordedAt: Number(updatedAt)
    });
  });

  const next = {
    archiveKey: key,
    squadId: Number(squad.id),
    createdAt: Number(squad.createdAt),
    title: String(squad.title || '未命名车队'),
    code: String(squad.code || '自定义车队'),
    creator: {
      openid: String(squad.creatorOpenid || ''),
      nickname: String(squad.creatorName || '未命名成员'),
      gameId: String(squad.creatorGameId || '')
    },
    departDate: String(squad.departDate || ''),
    departTime: String(squad.departTime || ''),
    capacity: Math.max(0, Number(squad.capacity || 0)),
    note: String(squad.note || ''),
    tags: Array.isArray(squad.tags) ? squad.tags.map(String) : [],
    statusAtLastUpdate: String(squad.status || ''),
    passengers,
    substitutes,
    membersEver: Array.from(membersEver.values()),
    outcome: existing?.outcome || 'pending',
    wasDismissed: existing?.wasDismissed ?? null,
    historyCreatedAt: Number(existing?.historyCreatedAt || updatedAt),
    lastUpdatedAt: Number(existing?.lastUpdatedAt || updatedAt)
  };
  const comparable = { ...next, lastUpdatedAt: Number(existing?.lastUpdatedAt || updatedAt) };
  if (existing && JSON.stringify(comparable) === JSON.stringify(existing)) {
    return { record: existing, changed: false };
  }
  next.lastUpdatedAt = Number(updatedAt);
  data.squadHistory[key] = next;
  return { record: next, changed: true };
};

const finalizeSquadHistoryRecord = (data, squad, outcome, finalizedAt = Date.now(), options = {}) => {
  if (!['dismissed', 'not_dismissed'].includes(outcome)) throw new Error('未知车队归档结果');
  const synced = syncSquadHistoryRecord(data, squad, finalizedAt);
  const record = synced.record;
  if (!record || (record.outcome && record.outcome !== 'pending')) return synced;
  record.outcome = outcome;
  record.wasDismissed = outcome === 'dismissed';
  record.finalizedAt = Number(finalizedAt);
  record.finalReason = String(options.reason || (outcome === 'dismissed' ? 'manual_dismissal' : 'departed'));
  record.finalizedByOpenid = String(options.finalizedByOpenid || '');
  record.finalPassengerCount = record.passengers.length;
  record.finalSubstituteCount = record.substitutes.length;
  record.finalMemberCount = record.finalPassengerCount + record.finalSubstituteCount;
  record.lastUpdatedAt = Number(finalizedAt);
  return { record, changed: true };
};

const normalizeMemberStatsData = (data, now = Date.now()) => {
  let changed = false;
  if (!data.memberStatsConfig || typeof data.memberStatsConfig !== 'object' || Array.isArray(data.memberStatsConfig)) {
    data.memberStatsConfig = {};
    changed = true;
  }
  if (!Number.isFinite(Number(data.memberStatsConfig.substituteStartedAt)) || Number(data.memberStatsConfig.substituteStartedAt) <= 0) {
    data.memberStatsConfig.substituteStartedAt = Number(now);
    changed = true;
  }
  Object.values(data.departedSquadSnapshots || {}).forEach((snapshot) => {
    if (snapshot?.creator) return;
    const leader = Array.isArray(snapshot?.members) ? snapshot.members[0] : undefined;
    const openid = String(leader?.openid || '');
    if (!isStatisticsUser(openid)) return;
    snapshot.creator = {
      openid,
      nickname: String(leader.nickname || '未命名成员'),
      gameId: String(leader.gameId || '')
    };
    changed = true;
  });
  return changed;
};

const captureDepartedSquadSnapshots = (data, now = Date.now()) => {
  const hadValidSnapshots = data.departedSquadSnapshots
    && typeof data.departedSquadSnapshots === 'object'
    && !Array.isArray(data.departedSquadSnapshots);
  data.departedSquadSnapshots = hadValidSnapshots ? data.departedSquadSnapshots : {};
  let changed = !hadValidSnapshots;

  (Array.isArray(data.squads) ? data.squads : []).forEach((squad) => {
    if (squad.status === 'cancelled') return;
    const departedAt = getSquadDepartAt(squad);
    if (!Number.isFinite(departedAt) || departedAt > now) return;
    if (finalizeSquadHistoryRecord(data, squad, 'not_dismissed', departedAt, { reason: 'departed' }).changed) {
      changed = true;
    }
    const snapshotKey = `${squad.id}:${squad.createdAt || squad.id}`;
    const members = collectSnapshotMembers(squad.passengers);
    const substituteMembers = collectSnapshotMembers(squad.substitutes);
    const creatorOpenid = String(squad.creatorOpenid || members[0]?.openid || '');
    const creator = isStatisticsUser(creatorOpenid)
      ? {
        openid: creatorOpenid,
        nickname: String(squad.creatorName || members.find((member) => member.openid === creatorOpenid)?.nickname || '未命名成员'),
        gameId: String(squad.creatorGameId || members.find((member) => member.openid === creatorOpenid)?.gameId || '')
      }
      : undefined;
    const existingSnapshot = data.departedSquadSnapshots[snapshotKey];
    if (existingSnapshot) {
      if (!existingSnapshot.creator && creator) {
        existingSnapshot.creator = creator;
        changed = true;
      }
      if (!Array.isArray(existingSnapshot.substituteMembers)) {
        existingSnapshot.substituteMembers = substituteMembers;
        changed = true;
      }
      return;
    }
    data.departedSquadSnapshots[snapshotKey] = {
      squadId: squad.id,
      departedAt,
      departMonth: String(squad.departDate || '').slice(0, 7),
      creator,
      members,
      substituteMembers
    };
    changed = true;
  });

  return changed;
};

const getMemberMonthlyStats = (
  data,
  startMonth = getBeijingMonth(),
  endMonth = startMonth
) => {
  const rows = new Map();
  const substituteStartedAt = Number(data.memberStatsConfig?.substituteStartedAt || Number.POSITIVE_INFINITY);
  (Array.isArray(data.users) ? data.users : []).forEach((user) => {
    if (!isStatisticsUser(user.openid)) return;
    if (!user.nickname || user.nickname === '未命名成员') return;
    if (!String(user.gameId || '').trim()) return;
    rows.set(user.openid, normalizeMemberMonthlyStat(user.openid, {
      nickname: user.nickname,
      gameId: user.gameId
    }));
  });

  Object.entries(data.memberMonthlyStats || {}).forEach(([month, monthStats]) => {
    if (month < startMonth || month > endMonth || !monthStats || typeof monthStats !== 'object') return;
    Object.entries(monthStats).forEach(([openid, entry]) => {
      if (!isStatisticsUser(openid)) return;
      const current = rows.get(openid) || normalizeMemberMonthlyStat(openid, {
        nickname: entry.nickname,
        gameId: entry.gameId
      });
      current.nickname = String(entry.nickname || current.nickname || '未命名成员');
      current.gameId = String(entry.gameId || current.gameId || '');
      current.dismissedCount += Math.max(0, Number(entry.dismissedCount || 0));
      rows.set(openid, current);
    });
  });

  Object.values(data.departedSquadSnapshots || {}).forEach((snapshot) => {
    const departMonth = String(snapshot?.departMonth || '');
    if (departMonth < startMonth || departMonth > endMonth) return;
    const legacyMembers = Array.isArray(snapshot.members) ? snapshot.members : [];
    const creator = snapshot.creator || legacyMembers[0];
    const creatorOpenid = String(creator?.openid || '');
    if (isStatisticsUser(creatorOpenid)) {
      const current = rows.get(creatorOpenid) || normalizeMemberMonthlyStat(creatorOpenid, {
        nickname: creator.nickname,
        gameId: creator.gameId
      });
      current.nickname = String(creator.nickname || current.nickname || '未命名成员');
      current.gameId = String(creator.gameId || current.gameId || '');
      current.createdCount += 1;
      rows.set(creatorOpenid, current);
    }
    (Array.isArray(snapshot.members) ? snapshot.members : []).forEach((member) => {
      const openid = String(member?.openid || '');
      if (!isStatisticsUser(openid) || openid === creatorOpenid) return;
      const current = rows.get(openid) || normalizeMemberMonthlyStat(openid, {
        nickname: member.nickname,
        gameId: member.gameId
      });
      current.gameId = String(member.gameId || current.gameId || '');
      current.joinedCount += 1;
      rows.set(openid, current);
    });
    const shouldCountSubstitutes = Number(snapshot.departedAt || 0) >= substituteStartedAt;
    (shouldCountSubstitutes && Array.isArray(snapshot.substituteMembers) ? snapshot.substituteMembers : []).forEach((member) => {
      const openid = String(member?.openid || '');
      if (!isStatisticsUser(openid)) return;
      const current = rows.get(openid) || normalizeMemberMonthlyStat(openid, {
        nickname: member.nickname,
        gameId: member.gameId
      });
      current.gameId = String(member.gameId || current.gameId || '');
      current.substituteCount += 1;
      rows.set(openid, current);
    });
  });

  return Array.from(rows.values())
    .filter((row) => Boolean(row.gameId.trim()))
    .map((row) => ({
      ...row,
      totalCount: row.createdCount + row.joinedCount
    }))
    .sort((left, right) => (
      right.totalCount - left.totalCount
      || left.nickname.localeCompare(right.nickname, 'zh-CN')
    ));
};

const normalizeGroupVerificationAudits = (data, now = Date.now()) => {
  const source = Array.isArray(data.groupVerificationAudits) ? data.groupVerificationAudits : [];
  const cutoff = Number(now) - GROUP_VERIFICATION_AUDIT_RETENTION_MS;
  const normalized = source
    .filter((entry) => Number(entry?.attemptedAt || 0) >= cutoff)
    .slice(-GROUP_VERIFICATION_AUDIT_MAX_ENTRIES);
  const changed = !Array.isArray(data.groupVerificationAudits) || normalized.length !== source.length;
  data.groupVerificationAudits = normalized;
  return changed;
};

const appendGroupVerificationAudit = (data, user, {
  result,
  reason
}, attemptedAt = Date.now()) => {
  normalizeGroupVerificationAudits(data, attemptedAt);
  const entry = {
    openid: String(user?.openid || ''),
    nickname: String(user?.nickname || '未命名成员'),
    attemptedAt: Number(attemptedAt),
    result: String(result || 'failed'),
    reason: String(reason || 'unknown')
  };
  data.groupVerificationAudits.push(entry);
  if (data.groupVerificationAudits.length > GROUP_VERIFICATION_AUDIT_MAX_ENTRIES) {
    data.groupVerificationAudits = data.groupVerificationAudits.slice(-GROUP_VERIFICATION_AUDIT_MAX_ENTRIES);
  }
  return entry;
};

const isValidGroupVerification = ({
  isRootAdmin,
  allowedGroupOpenGid,
  allowedGroupBoundAt,
  groupOpenGid,
  groupVerified,
  groupVerifiedAt,
  now,
  ttl
}) => {
  if (isRootAdmin) return true;
  if (!allowedGroupOpenGid || groupOpenGid !== allowedGroupOpenGid || groupVerified !== true) return false;
  const verifiedAt = Number(groupVerifiedAt || 0);
  const boundAt = Number(allowedGroupBoundAt || 0);
  return verifiedAt > 0 && verifiedAt >= boundAt && now - verifiedAt <= ttl;
};

const clearGroupScopedData = (data, isAdminUser, clearedAt = Date.now()) => {
  data.settings = data.settings || {};
  delete data.settings.allowedGroupOpenGid;
  delete data.settings.allowedGroupBoundAt;
  delete data.settings.allowedGroupBoundBy;
  (Array.isArray(data.squads) ? data.squads : []).forEach((squad) => {
    finalizeSquadHistoryRecord(data, squad, 'dismissed', clearedAt, { reason: 'group_unbound' });
  });
  data.squads = [];
  data.users = (Array.isArray(data.users) ? data.users : [])
    .filter((user) => isAdminUser(user))
    .map((user) => {
      const {
        groupOpenGid,
        groupVerified,
        groupVerifiedAt,
        subscribedTemplateIds,
        subscriptionGrants,
        ...rest
      } = user;
      return {
        ...rest,
        joinedSquadIds: [],
        createdSquadIds: [],
        subscriptionGrants: []
      };
    });
  return data;
};

module.exports = {
  MAX_SQUAD_CAPACITY,
  MIN_SQUAD_CAPACITY,
  SUBSCRIBE_STATUS_PHRASES,
  SUBSTITUTE_CAPACITY,
  SQUAD_HISTORY_START_AT,
  appendGroupVerificationAudit,
  buildSquadFullMessage,
  captureDepartedSquadSnapshots,
  clearGroupScopedData,
  finalizeSquadHistoryRecord,
  getBeijingMonth,
  getMemberMonthlyStats,
  getSquadHistoryKey,
  getSquadJoinSeatError,
  getSquadMembers,
  getSquadTitleLength,
  getTodayRiderCount,
  incrementMemberMonthlyStat,
  isNearbyRecruitingSquad,
  isProtectedSquadLeader,
  isRankedSquad,
  isSquadHistoryEligible,
  isValidGroupVerification,
  isValidSubscribePhrase,
  normalizeMemberStatsData,
  normalizeSquadCapacity,
  normalizeSquadHistoryData,
  normalizeGroupVerificationAudits,
  syncSquadHistoryRecord,
  shouldNotifySquadFull
};

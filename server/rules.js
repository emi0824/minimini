const SUBSCRIBE_STATUS_PHRASES = Object.freeze({
  dismissed: '已取消',
  departingSoon: '即将发车'
});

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

const truncateWechatThing = (value, maxLength = 20) => Array.from(String(value || '')).slice(0, maxLength).join('');

const buildSquadFullMessage = (squad) => ({
  passengerNames: truncateWechatThing(
    squad.passengers
      .map((passenger) => String(passenger.nickname || '').trim())
      .filter(Boolean)
      .join('/')
  ),
  participantCount: truncateWechatThing(`已有${squad.passengers.length}人加入车队`)
});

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

const clearGroupScopedData = (data, isAdminUser) => {
  data.settings = data.settings || {};
  delete data.settings.allowedGroupOpenGid;
  delete data.settings.allowedGroupBoundAt;
  delete data.settings.allowedGroupBoundBy;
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
  SUBSCRIBE_STATUS_PHRASES,
  buildSquadFullMessage,
  clearGroupScopedData,
  isNearbyRecruitingSquad,
  isValidGroupVerification,
  isValidSubscribePhrase,
  shouldNotifySquadFull
};

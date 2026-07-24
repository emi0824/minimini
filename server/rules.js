const SUBSCRIBE_STATUS_PHRASES = Object.freeze({
  dismissed: '已解散',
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

module.exports = {
  SUBSCRIBE_STATUS_PHRASES,
  isNearbyRecruitingSquad,
  isValidSubscribePhrase
};

import { Passenger, Squad } from '@/types/squad';
import { getSquadStatus, isSquadDeparted } from '@/utils/squad';

const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
const getBeijingSchedule = (offsetMinutes: number) => {
  const date = new Date(Date.now() + BEIJING_OFFSET + offsetMinutes * 60 * 1000);
  return {
    departDate: date.toISOString().slice(0, 10),
    departTime: date.toISOString().slice(11, 16)
  };
};

export const GUEST_DEMO_USER = Object.freeze({
  openid: 'guest_demo_current_user',
  nickname: '游客玩家',
  gameId: 'Guest#0001'
});

const createInitialGuestSquads = (): Squad[] => {
  const firstSchedule = getBeijingSchedule(60);
  const secondSchedule = getBeijingSchedule(120);
  const thirdSchedule = getBeijingSchedule(24 * 60);
  return [
  {
    id: 900001,
    title: '晚间轻松匹配',
    code: '游客演示车队',
    creatorOpenid: 'guest_demo_captain_1',
    creatorName: 'QQ',
    creatorGameId: 'QQ#2026',
    ...firstSchedule,
    capacity: 5,
    note: 'OOPZ语音，需要开麦，请准时上线。',
    tags: ['匹配车', '接受分差'],
    status: 'recruiting',
    passengers: [
      { id: 900011, openid: 'guest_demo_captain_1', nickname: 'QQ', gameId: 'QQ#2026', role: '队长', isLeader: true },
      { id: 900012, openid: 'guest_demo_member_1', nickname: 'Puppyoo', gameId: 'Puppyoo#7788', role: '补位' }
    ],
    substitutes: []
  },
  {
    id: 900002,
    title: '黄金排位练习车',
    code: '游客演示车队',
    creatorOpenid: 'guest_demo_captain_2',
    creatorName: 'youska',
    creatorGameId: 'youska#8899',
    ...secondSchedule,
    capacity: 5,
    note: '排位练习，不接受分差，下车请提前通知。',
    tags: ['排位车', '必须准时', '不接受分差'],
    status: 'recruiting',
    passengers: [
      { id: 900021, openid: 'guest_demo_captain_2', nickname: 'youska', gameId: 'youska#8899', role: '队长', isLeader: true },
      { id: 900022, openid: 'guest_demo_member_2', nickname: 'q', gameId: 'q#0717', role: '输出' },
      { id: 900023, openid: 'guest_demo_member_3', nickname: '小北', gameId: 'north#0821', role: '辅助' }
    ],
    substitutes: [
      { id: 900024, openid: 'guest_demo_substitute_1', nickname: '等风来', gameId: 'wind#0718', role: '替补' }
    ]
  },
  {
    id: 900003,
    title: '明晚欢乐五排',
    code: '游客演示车队',
    creatorOpenid: 'guest_demo_captain_3',
    creatorName: '走走',
    creatorGameId: 'zouzou#0819',
    ...thirdSchedule,
    capacity: 5,
    note: '随便玩玩，使用OOPZ语音，欢迎补位。',
    tags: ['匹配车', '接受分差'],
    status: 'ready',
    passengers: [
      { id: 900031, openid: 'guest_demo_captain_3', nickname: '走走', gameId: 'zouzou#0819', role: '队长', isLeader: true },
      { id: 900032, openid: 'guest_demo_member_4', nickname: '小白', gameId: 'white#5501', role: '补位' },
      { id: 900033, openid: 'guest_demo_member_5', nickname: '石头', gameId: 'stone#1102', role: '输出' },
      { id: 900034, openid: 'guest_demo_member_6', nickname: '十三', gameId: 'thirteen#1313', role: '辅助' },
      { id: 900035, openid: 'guest_demo_member_7', nickname: '老周', gameId: 'zhou#6677', role: '补位' }
    ],
    substitutes: [
      { id: 900036, openid: 'guest_demo_substitute_2', nickname: '阿七', gameId: 'seven#0707', role: '替补' },
      { id: 900037, openid: 'guest_demo_substitute_3', nickname: '小雨', gameId: 'rain#0720', role: '替补' }
    ]
  }
  ];
};

let guestSquads = createInitialGuestSquads();

const normalizeGuestSquad = (squad: Squad): Squad => ({
  ...squad,
  status: getSquadStatus(squad),
  isCreator: squad.creatorOpenid === GUEST_DEMO_USER.openid,
  isJoined: [...squad.passengers, ...(squad.substitutes || [])]
    .some((member) => member.openid === GUEST_DEMO_USER.openid),
  passengers: squad.passengers.map((member) => ({
    ...member,
    isSelf: member.openid === GUEST_DEMO_USER.openid
  })),
  substitutes: (squad.substitutes || []).map((member) => ({
    ...member,
    isSelf: member.openid === GUEST_DEMO_USER.openid
  }))
});

const updateGuestSquad = (squadId: number, updater: (squad: Squad) => Squad): Squad => {
  const squad = guestSquads.find((item) => item.id === squadId);
  if (!squad) throw new Error('演示车队不存在');
  const nextSquad = normalizeGuestSquad(updater(normalizeGuestSquad(squad)));
  guestSquads = guestSquads.map((item) => (item.id === squadId ? nextSquad : item));
  return nextSquad;
};

export const getGuestSquads = (): Squad[] => guestSquads.map(normalizeGuestSquad);

export const getGuestSquadById = (id: number) => getGuestSquads().find((squad) => squad.id === id);

export const createGuestSquad = (): Squad => {
  const schedule = getBeijingSchedule(90);
  const createdAt = Date.now();
  const squadId = Math.max(createdAt, ...guestSquads.map((squad) => squad.id + 1));
  const squad = normalizeGuestSquad({
    id: squadId,
    title: '游客体验车队',
    code: '游客本地体验',
    creatorOpenid: GUEST_DEMO_USER.openid,
    creatorName: GUEST_DEMO_USER.nickname,
    creatorGameId: GUEST_DEMO_USER.gameId,
    ...schedule,
    capacity: 5,
    note: '本车队仅用于游客功能体验，不会写入真实数据。',
    tags: ['匹配车', '接受分差'],
    status: 'recruiting',
    createdAt,
    passengers: [{
      id: createdAt + 1,
      ...GUEST_DEMO_USER,
      role: '队长',
      isLeader: true
    }],
    substitutes: []
  });
  guestSquads = [squad, ...guestSquads];
  return squad;
};

export const joinGuestSquad = (squadId: number, joinAs: 'passenger' | 'substitute'): Squad => (
  updateGuestSquad(squadId, (squad) => {
    if (isSquadDeparted(squad)) throw new Error('车队已发车，不支持加入');
    if ([...squad.passengers, ...squad.substitutes].some((member) => member.openid === GUEST_DEMO_USER.openid)) {
      throw new Error('你已在演示车队中');
    }
    if (joinAs === 'passenger' && squad.passengers.length >= squad.capacity) {
      throw new Error('正常车队已满，请选择加入替补');
    }
    if (joinAs === 'substitute' && squad.substitutes.length >= 3) throw new Error('替补位置已满');
    const member: Passenger = {
      id: Date.now(),
      ...GUEST_DEMO_USER,
      role: joinAs === 'substitute' ? '替补' : '体验成员'
    };
    return joinAs === 'substitute'
      ? { ...squad, substitutes: [...squad.substitutes, member] }
      : { ...squad, passengers: [...squad.passengers, member] };
  })
);

export const leaveGuestSquad = (squadId: number): Squad => (
  updateGuestSquad(squadId, (squad) => {
    if (isSquadDeparted(squad)) throw new Error('车队已发车，不支持退出');
    if (squad.creatorOpenid === GUEST_DEMO_USER.openid) throw new Error('发起人不能退出，请解散车队');
    const isJoined = [...squad.passengers, ...squad.substitutes]
      .some((member) => member.openid === GUEST_DEMO_USER.openid);
    if (!isJoined) throw new Error('你不在该演示车队中');
    return {
      ...squad,
      passengers: squad.passengers.filter((member) => member.openid !== GUEST_DEMO_USER.openid),
      substitutes: squad.substitutes.filter((member) => member.openid !== GUEST_DEMO_USER.openid)
    };
  })
);

export const dismissGuestSquad = (squadId: number): void => {
  const squad = guestSquads.find((item) => item.id === squadId);
  if (!squad) throw new Error('演示车队不存在');
  if (squad.creatorOpenid !== GUEST_DEMO_USER.openid) throw new Error('只能解散自己创建的演示车队');
  if (isSquadDeparted(squad)) throw new Error('已发车车队不支持解散');
  guestSquads = guestSquads.filter((item) => item.id !== squadId);
};

import { Passenger, Squad } from '@/types/squad';
import { formatMonthDay } from '@/utils/date';
import { getSquadDepartAt } from '@/utils/squad';

const formatMember = (passenger: Passenger): string => {
  const identity = passenger.gameId
    ? `${passenger.nickname}/${passenger.gameId}`
    : passenger.nickname;
  const note = passenger.note?.trim();
  return note ? `${identity}（${note}）` : identity;
};

const CIRCLED_SEQUENCE = ['➊', '➋', '➌', '➍', '➎', '➏', '➐', '➑', '➒', '➓'];

const formatCircledSequence = (value: number): string => (
  CIRCLED_SEQUENCE[value - 1] || String(value)
);

export const formatSquadStatusText = (squad: Squad): string => {
  const leader = squad.passengers.find((passenger) => passenger.isLeader);
  const members = squad.passengers.filter((passenger) => passenger !== leader);
  const substitutes = squad.substitutes || [];
  const dateTime = [formatMonthDay(squad.departDate), squad.departTime].filter(Boolean).join(' ');
  const lines = [`「${dateTime}」${squad.title}（已有${squad.passengers.length}人上车）`];

  if (leader) {
    lines.push(`车队队长：${formatMember(leader)}`);
  } else {
    const creator = squad.creatorGameId
      ? `${squad.creatorName}/${squad.creatorGameId}`
      : squad.creatorName;
    lines.push(`车队队长：${creator}`);
  }

  if (members.length > 0) {
    lines.push(`车队成员：${formatMember(members[0])}`);
    members.slice(1).forEach((member) => lines.push(formatMember(member)));
  }

  if (substitutes.length > 0) {
    lines.push(`替补成员：${formatMember(substitutes[0])}`);
    substitutes.slice(1).forEach((member) => lines.push(formatMember(member)));
  }

  const squadNote = squad.note?.trim();
  if (squadNote && squadNote !== '无备注') {
    lines.push('', squadNote);
  }

  return lines.join('\n');
};

export const getIncompleteUpcomingSquads = (squads: Squad[], now = Date.now()): Squad[] => (
  squads
    .filter((squad) => (
      squad.status !== 'cancelled'
      && getSquadDepartAt(squad) > now
      && squad.passengers.length < squad.capacity
    ))
    .sort((left, right) => getSquadDepartAt(left) - getSquadDepartAt(right))
);

export const formatIncompleteSquadsText = (squads: Squad[], now = Date.now()): string => {
  const incompleteSquads = getIncompleteUpcomingSquads(squads, now);
  if (incompleteSquads.length === 0) return '';

  const sections = incompleteSquads.map((squad, index) => {
    const dateTime = [formatMonthDay(squad.departDate), squad.departTime].filter(Boolean).join(' ');
    const tags = (squad.tags || []).filter(Boolean).join(' / ');
    const note = squad.note?.trim() && squad.note !== '无备注' ? squad.note.trim() : '';
    const taggedTitle = tags ? `${squad.title}（${tags}）` : squad.title;
    return [
      `🚗${formatCircledSequence(index + 1)} - ${dateTime}｜${taggedTitle}`,
      `► 发车人：${squad.creatorName}｜人数：${squad.passengers.length}/${squad.capacity}`,
      `► ${note || '无备注'}`
    ].join('\n');
  });

  const body = sections.flatMap((section, index) => (
    index < sections.length - 1 ? [section, ''] : [section]
  )).join('\n');
  return `——今日班车表——\n\n${body}`;
};

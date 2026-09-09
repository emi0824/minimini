import React, { useCallback, useEffect, useState } from 'react';
import { Button, Picker, Text, View } from '@tarojs/components';
import { getAccessState, getMemberMonthlyStats, MemberMonthlyStat } from '@/services/accessControl';
import styles from './index.module.scss';

const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
const getCurrentBeijingMonth = () => new Date(Date.now() + BEIJING_OFFSET).toISOString().slice(0, 7);
const formatMonthLabel = (month: string) => month.replace(/^(\d{4})-(\d{2})$/, '$1年$2月');
const SORT_OPTIONS = [
  { label: '总次数从高到低', field: 'totalCount', direction: 'desc' },
  { label: '总次数从低到高', field: 'totalCount', direction: 'asc' },
  { label: '创建次数从多到少', field: 'createdCount', direction: 'desc' },
  { label: '创建次数从少到多', field: 'createdCount', direction: 'asc' }
] as const;

const AdminStatsPage: React.FC = () => {
  const [startMonth, setStartMonth] = useState(getCurrentBeijingMonth);
  const [endMonth, setEndMonth] = useState(getCurrentBeijingMonth);
  const [members, setMembers] = useState<MemberMonthlyStat[]>([]);
  const [sortOptionIndex, setSortOptionIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const state = await getAccessState();
      if (!state.isAdmin) throw new Error('仅管理员可以访问成员统计');
      const result = await getMemberMonthlyStats(startMonth, endMonth);
      setMembers(result.members);
    } catch (loadError) {
      setMembers([]);
      setError(loadError instanceof Error ? loadError.message : '统计加载失败');
    } finally {
      setLoading(false);
    }
  }, [startMonth, endMonth]);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const totals = members.reduce((result, member) => ({
    created: result.created + member.createdCount,
    joined: result.joined + member.joinedCount,
    substitute: result.substitute + member.substituteCount,
    dismissed: result.dismissed + member.dismissedCount
  }), { created: 0, joined: 0, substitute: 0, dismissed: 0 });
  const sortOption = SORT_OPTIONS[sortOptionIndex] || SORT_OPTIONS[0];
  const sortedMembers = [...members].sort((left, right) => {
    const difference = left[sortOption.field] - right[sortOption.field];
    if (difference !== 0) return sortOption.direction === 'asc' ? difference : -difference;
    return left.nickname.localeCompare(right.nickname, 'zh-CN');
  });

  return (
    <View className={styles.page}>
      <View className={styles.summary}>
        <View className={styles.header}>
          <View>
            <Text className={styles.kicker}>MONTHLY ACTIVITY</Text>
            <Text className={styles.title}>成员月度统计</Text>
          </View>
          <View className={styles.monthRange}>
            <Picker
              mode='date'
              fields='month'
              value={`${startMonth}-01`}
              end={`${getCurrentBeijingMonth()}-31`}
              onChange={(event) => {
                const nextMonth = String(event.detail.value || '').slice(0, 7);
                if (!/^\d{4}-\d{2}$/.test(nextMonth)) return;
                setStartMonth(nextMonth);
                if (nextMonth > endMonth) setEndMonth(nextMonth);
              }}
            >
              <Text className={styles.monthPicker}>{formatMonthLabel(startMonth)}</Text>
            </Picker>
            <Text className={styles.monthSeparator}>至</Text>
            <Picker
              mode='date'
              fields='month'
              value={`${endMonth}-01`}
              end={`${getCurrentBeijingMonth()}-31`}
              onChange={(event) => {
                const nextMonth = String(event.detail.value || '').slice(0, 7);
                if (!/^\d{4}-\d{2}$/.test(nextMonth)) return;
                setEndMonth(nextMonth);
                if (nextMonth < startMonth) setStartMonth(nextMonth);
              }}
            >
              <Text className={styles.monthPicker}>{formatMonthLabel(endMonth)}</Text>
            </Picker>
          </View>
        </View>
        <View className={styles.totalGrid}>
          <View className={styles.totalItem}>
            <Text className={styles.totalValue}>{totals.created}</Text>
            <Text className={styles.totalLabel}>创建</Text>
          </View>
          <View className={styles.totalItem}>
            <Text className={styles.totalValue}>{totals.joined}</Text>
            <Text className={styles.totalLabel}>加入</Text>
          </View>
          <View className={styles.totalItem}>
            <Text className={styles.totalValue}>{totals.substitute}</Text>
            <Text className={styles.totalLabel}>替补</Text>
          </View>
          <View className={styles.totalItem}>
            <Text className={styles.totalValue}>{totals.dismissed}</Text>
            <Text className={styles.totalLabel}>解散</Text>
          </View>
        </View>
        <Picker
          mode='selector'
          range={SORT_OPTIONS.map((option) => option.label)}
          value={sortOptionIndex}
          onChange={(event) => setSortOptionIndex(Number(event.detail.value) || 0)}
        >
          <View className={styles.sortPicker}>
            <Text className={styles.sortLabel}>排序方式</Text>
            <Text className={styles.sortValue}>{sortOption.label} ›</Text>
          </View>
        </Picker>
      </View>

      {loading && <Text className={styles.stateText}>正在加载统计...</Text>}
      {!loading && error && (
        <View className={styles.stateCard}>
          <Text className={styles.errorText}>{error}</Text>
          <Button className={styles.retryButton} onClick={loadStats}>重新加载</Button>
        </View>
      )}
      {!loading && !error && sortedMembers.map((member) => (
        <View className={styles.statCard} key={member.openid}>
          <View className={styles.memberInfo}>
            <Text className={styles.memberName}>{member.nickname}</Text>
            <Text className={styles.memberMeta}>
              创建 {member.createdCount} 次 · 加入 {member.joinedCount} 次 · 替补 {member.substituteCount} 次 · 解散 {member.dismissedCount} 次
            </Text>
          </View>
          <View className={styles.totalBadge}>
            <Text className={styles.badgeValue}>{member.totalCount}</Text>
            <Text className={styles.badgeLabel}>合计</Text>
          </View>
        </View>
      ))}
      {!loading && !error && members.length === 0 && <Text className={styles.stateText}>该月份区间暂无成员记录</Text>}
    </View>
  );
};

export default AdminStatsPage;

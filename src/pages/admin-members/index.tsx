import React, { useCallback, useMemo, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import {
  demoteAdminUser,
  disableUser,
  enableUser,
  getAccessState,
  getAdminUsers,
  promoteUserToAdmin
} from '@/services/accessControl';
import { UserProfile } from '@/types/squad';
import { showSuccessToast } from '@/utils/toast';
import styles from './index.module.scss';

type MemberFilter = 'all' | 'enabled' | 'disabled';

const AdminMembersPage: React.FC = () => {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [currentOpenid, setCurrentOpenid] = useState('');
  const [isRootAdmin, setIsRootAdmin] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<MemberFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const state = await getAccessState();
      if (!state.isAdmin) throw new Error('仅管理员可以访问成员管理');
      const nextUsers = await getAdminUsers();
      setCurrentOpenid(state.user.openid);
      setIsRootAdmin(state.isRootAdmin);
      setUsers(nextUsers);
    } catch (loadError) {
      setUsers([]);
      setError(loadError instanceof Error ? loadError.message : '成员加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useDidShow(() => {
    loadMembers();
  });

  const manageableUsers = useMemo(() => users.filter((user) => (
    user.openid !== currentOpenid && user.nickname !== '未命名成员'
  )), [currentOpenid, users]);

  const visibleUsers = useMemo(() => {
    const normalizedKeyword = keyword.trim().toLocaleLowerCase();
    return manageableUsers.filter((user) => {
      if (filter === 'enabled' && user.disabled) return false;
      if (filter === 'disabled' && !user.disabled) return false;
      if (!normalizedKeyword) return true;
      return `${user.nickname} ${user.gameId || ''}`.toLocaleLowerCase().includes(normalizedKeyword);
    });
  }, [filter, keyword, manageableUsers]);

  const disabledCount = manageableUsers.filter((user) => user.disabled).length;

  const handleRoleAction = async (user: UserProfile) => {
    const isDemote = user.role === 'admin';
    const result = await Taro.showModal({
      title: isDemote ? '取消管理员' : '设置管理员',
      content: isDemote
        ? `确认取消 ${user.nickname} 的管理员身份？取消后该成员将按普通成员准入规则使用。`
        : `确认将 ${user.nickname} 设置为管理员？设置后该成员可管理成员权限和绑定准入微信群。`,
      confirmText: isDemote ? '取消' : '设置'
    });
    if (!result.confirm) return;

    try {
      if (isDemote) {
        await demoteAdminUser(user.openid);
      } else {
        await promoteUserToAdmin(user.openid);
      }
      await loadMembers();
      await showSuccessToast(isDemote ? '已取消管理员' : '已设为管理员');
    } catch (actionError) {
      Taro.showToast({ title: actionError instanceof Error ? actionError.message : '操作失败', icon: 'none' });
    }
  };

  const handleToggleUser = async (user: UserProfile) => {
    const result = await Taro.showModal({
      title: user.disabled ? '恢复成员权限' : '禁用成员权限',
      content: user.disabled ? '确认恢复该成员权限？' : '确认禁用该成员？禁用后该成员将无法创建、加入、退出车队。',
      confirmText: user.disabled ? '确认恢复' : '确认禁用'
    });
    if (!result.confirm) return;

    try {
      if (user.disabled) {
        await enableUser(user.openid);
      } else {
        await disableUser(user.openid, '管理员禁用');
      }
      await loadMembers();
      await showSuccessToast(user.disabled ? '已恢复成员' : '已禁用成员');
    } catch (actionError) {
      Taro.showToast({ title: actionError instanceof Error ? actionError.message : '操作失败', icon: 'none' });
    }
  };

  return (
    <View className={styles.page}>
      <View className={styles.summary}>
        <Text className={styles.kicker}>MEMBER ACCESS</Text>
        <Text className={styles.title}>成员权限管理</Text>
        <Text className={styles.meta}>共 {manageableUsers.length} 名成员 · {disabledCount} 名已禁用</Text>
      </View>

      <View className={styles.toolbar}>
        <Input
          className={styles.searchInput}
          value={keyword}
          placeholder='搜索称呼或游戏ID'
          onInput={(event) => setKeyword(String(event.detail.value))}
        />
        <View className={styles.filters}>
          {([
            ['all', '全部'],
            ['enabled', '可使用'],
            ['disabled', '已禁用']
          ] as Array<[MemberFilter, string]>).map(([value, label]) => (
            <Text
              key={value}
              className={filter === value ? styles.filterActive : styles.filter}
              onClick={() => setFilter(value)}
            >
              {label}
            </Text>
          ))}
        </View>
      </View>

      {loading && <Text className={styles.stateText}>正在加载成员...</Text>}
      {!loading && error && (
        <View className={styles.stateCard}>
          <Text className={styles.errorText}>{error}</Text>
          <Button className={styles.retryButton} onClick={loadMembers}>重新加载</Button>
        </View>
      )}
      {!loading && !error && visibleUsers.map((user) => (
        <View className={styles.memberCard} key={user.openid}>
          <View className={styles.memberInfo}>
            <View className={styles.nameLine}>
              <Text className={styles.memberName}>{user.nickname}</Text>
              <Text className={user.disabled ? styles.statusDisabled : styles.statusEnabled}>
                {user.disabled ? '已禁用' : '可使用'}
              </Text>
            </View>
            <Text className={styles.memberMeta}>
              {user.role === 'admin' ? '管理员' : '普通成员'}{user.gameId ? ` · 游戏ID：${user.gameId}` : ''}
            </Text>
            {user.disabled && <Text className={styles.disabledReason}>原因：{user.disabledReason || '管理员禁用'}</Text>}
          </View>
          <View className={styles.actions}>
            {isRootAdmin && (
              <Button className={styles.actionButton} onClick={() => handleRoleAction(user)}>
                {user.role === 'admin' ? '取消管理员' : '设为管理员'}
              </Button>
            )}
            <Button className={styles.actionButton} onClick={() => handleToggleUser(user)}>
              {user.disabled ? '恢复' : '禁用'}
            </Button>
          </View>
        </View>
      ))}
      {!loading && !error && visibleUsers.length === 0 && (
        <Text className={styles.stateText}>{manageableUsers.length === 0 ? '暂无可管理成员' : '没有符合条件的成员'}</Text>
      )}
    </View>
  );
};

export default AdminMembersPage;

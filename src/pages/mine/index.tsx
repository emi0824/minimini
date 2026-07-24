import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Button, Input } from '@tarojs/components';
import Taro, { useLoad, useShareAppMessage } from '@tarojs/taro';
import shareCommonImage from '@/assets/share-common.jpg';
import { useFocusRefresh } from '@/hooks/useFocusRefresh';
import { ensureAuthenticatedUser, getCurrentUser, hasAuthSession } from '@/services/auth';
import { getSquadsApi, updateProfileApi } from '@/services/squadApi';
import {
  AccessState,
  GroupBindingState,
  bindWechatGroup,
  cacheCurrentShareTicket,
  demoteAdminUser,
  disableUser,
  enableUser,
  getAccessState,
  getAdminUsers,
  getCachedAccessState,
  getGroupBindingState,
  promoteUserToAdmin,
  unbindWechatGroup,
  verifyWechatGroupAccess
} from '@/services/accessControl';
import { Squad, UserProfile } from '@/types/squad';
import { formatMonthDay } from '@/utils/date';
import styles from './index.module.scss';

interface MinePageProps {
  active?: boolean;
  refreshSignal?: number;
}

const MinePage: React.FC<MinePageProps> = ({ active = true, refreshSignal = 0 }) => {
  const { version, refresh } = useFocusRefresh();
  const [currentUser, setCurrentUser] = useState<UserProfile>(() => getCurrentUser());
  const [nickname, setNickname] = useState(currentUser.nickname === '未命名成员' ? '' : currentUser.nickname);
  const [gameId, setGameId] = useState(currentUser.gameId || '');
  const [squads, setSquads] = useState<Squad[]>([]);
  const [isAuthorized, setIsAuthorized] = useState(() => hasAuthSession());
  const [accessState, setAccessState] = useState<AccessState | undefined>(() => (hasAuthSession() ? getCachedAccessState() : undefined));
  const [adminUsers, setAdminUsers] = useState<UserProfile[]>([]);
  const [groupBinding, setGroupBinding] = useState<GroupBindingState | undefined>();
  const refreshSeqRef = useRef(0);

  useLoad((options) => {
    Taro.showShareMenu({ withShareTicket: true }).catch(() => undefined);
    cacheCurrentShareTicket(String(options?.shareTicket || ''));
  });

  const refreshAccessState = useCallback(async () => {
    const refreshSeq = refreshSeqRef.current + 1;
    refreshSeqRef.current = refreshSeq;
    const isLatestRefresh = () => refreshSeqRef.current === refreshSeq;
    try {
      const state = await getAccessState();
      if (!isLatestRefresh()) return;

      setAccessState(state);
      setCurrentUser(state.user);
      setIsAuthorized(true);
      if (state.needsGroupVerify) {
        try {
          const result = await verifyWechatGroupAccess();
          if (!isLatestRefresh()) return;
          setCurrentUser(result.user);
          setAccessState({ ...state, user: result.user, isGroupVerified: true, needsGroupVerify: false, message: '权限正常' });
          const nextSquads = await getSquadsApi();
          if (isLatestRefresh()) setSquads(nextSquads);
        } catch (error) {
          if (isLatestRefresh()) setSquads([]);
        }
      } else if (!state.isDisabled) {
        const nextSquads = await getSquadsApi();
        if (isLatestRefresh()) setSquads(nextSquads);
      } else {
        setSquads([]);
      }
      if (state.isAdmin) {
        const [nextAdminUsers, nextGroupBinding] = await Promise.all([getAdminUsers(), getGroupBindingState()]);
        if (isLatestRefresh()) {
          setAdminUsers(nextAdminUsers);
          setGroupBinding(nextGroupBinding);
        }
      } else {
        setGroupBinding(undefined);
      }
    } catch (error) {
      console.info('[Mine] access state skipped', error);
    }
  }, []);

  useEffect(() => {
    if (!active) return;

    const hasSession = hasAuthSession();
    setIsAuthorized(hasSession);

    if (!hasSession) {
      setAccessState(undefined);
      return;
    }

    const cachedUser = getCurrentUser();
    setCurrentUser(cachedUser);
    setNickname(cachedUser.nickname === '未命名成员' ? '' : cachedUser.nickname);
    setGameId(cachedUser.gameId || '');
    setAccessState(getCachedAccessState());
    refreshAccessState();
  }, [active, refreshAccessState, refreshSignal, version]);

  const created = squads.filter((item) => Boolean(item.isCreator) || item.creatorOpenid === currentUser.openid);
  const joined = squads.filter((item) => {
    const isCreator = Boolean(item.isCreator) || item.creatorOpenid === currentUser.openid;
    const isPassenger = Boolean(item.isJoined) || item.passengers.some((passenger) => passenger.openid === currentUser.openid);
    return isPassenger && !isCreator;
  });
  const accessBlocked = accessState?.isDisabled || accessState?.needsGroupVerify;
  const accessDescription = accessState?.isDisabled
    ? '你的使用权限已被管理员移除。如需恢复，请联系群管理员确认。'
    : '本小程序仅限指定车队群成员使用。请从群内分享的小程序卡片进入，完成成员验证后即可使用。';
  const canViewMine = isAuthorized && accessState && !accessBlocked;
  const accessOverlayTitle = !isAuthorized
    ? '需要授权微信身份'
    : !accessState
      ? '正在验证访问权限'
      : accessState.isDisabled
        ? '使用权限已移除'
        : '需要完成微信群验证';
  const accessOverlayDesc = !isAuthorized
    ? '请先授权微信身份。管理员授权后可直接进入；普通成员需从准入微信群卡片进入完成验证。'
    : !accessState
      ? '正在检查你的登录和准入状态...'
      : accessDescription;
  const accessOverlayButtonText = !isAuthorized ? '授权并继续' : '授权并验证';
  const authenticatedUser = accessState?.user || currentUser;
  const manageableUsers = adminUsers.filter((user) => user.openid !== authenticatedUser.openid && user.nickname !== '未命名成员');
  const canManageAdminRole = accessState?.isRootAdmin === true;

  const openDetail = (id: number) => {
    Taro.navigateTo({ url: `/pages/detail/index?id=${id}` });
  };

  const handleAuthorizeAndCheck = async () => {
    try {
      await ensureAuthenticatedUser(nickname.trim() || currentUser.nickname);
      setIsAuthorized(true);
      await refreshAccessState();
    } catch (error) {
      Taro.showToast({ title: error instanceof Error ? error.message : '授权失败', icon: 'none' });
    }
  };

  const handleSaveProfile = async () => {
    const finalNickname = nickname.trim();
    if (!finalNickname) {
      Taro.showToast({ title: '请输入昵称', icon: 'none' });
      return;
    }
    const finalGameId = gameId.trim();
    if (!finalGameId) {
      Taro.showToast({ title: '请输入游戏ID', icon: 'none' });
      return;
    }
    try {
      const nextUser = await updateProfileApi(finalNickname, finalGameId);
      setCurrentUser(nextUser);
      setIsAuthorized(true);
      setNickname(nextUser.nickname === '未命名成员' ? '' : nextUser.nickname);
      setGameId(nextUser.gameId || '');
      Taro.showToast({ title: '个人资料已保存', icon: 'success' });
      refresh();
    } catch (error) {
      console.error('[Mine] update profile failed', error);
      Taro.showToast({ title: error instanceof Error ? error.message : '保存失败', icon: 'none' });
    }
  };

  const handleBindGroup = async () => {
    try {
      const nextGroupBinding = await bindWechatGroup();
      setGroupBinding(nextGroupBinding);
      await refreshAccessState();
      Taro.showToast({ title: '目标微信群已绑定', icon: 'success' });
    } catch (error) {
      Taro.showToast({ title: error instanceof Error ? error.message : '绑定失败', icon: 'none' });
    }
  };

  const handleUnbindGroup = async () => {
    const showEditableModal = Taro.showModal as unknown as (options: {
      title: string;
      content: string;
      confirmText: string;
      editable: boolean;
      placeholderText: string;
    }) => Promise<{ confirm: boolean; content?: string }>;
    try {
      const result = await showEditableModal({
        title: '解绑准入微信群',
        content: '解绑会清除当前绑定群、全部车队、普通成员账号和所有群验证数据，仅保留管理员账号。请输入“确认解绑”继续。',
        confirmText: '确认解绑',
        editable: true,
        placeholderText: '请输入“确认解绑”'
      });
      if (!result.confirm) return;
      if (String(result.content || '').trim() !== '确认解绑') {
        Taro.showToast({ title: '输入内容不正确，已取消解绑', icon: 'none' });
        return;
      }
      const nextGroupBinding = await unbindWechatGroup();
      setGroupBinding(nextGroupBinding);
      await refreshAccessState();
      Taro.showToast({ title: '已解绑微信群', icon: 'success' });
    } catch (error) {
      Taro.showToast({ title: error instanceof Error ? error.message : '解绑失败', icon: 'none' });
    }
  };

  const handleRoleAction = (user: UserProfile) => {
    const isDemote = user.role === 'admin';
    console.info('[Mine] role action tap', { openid: user.openid, nickname: user.nickname, isDemote });
    Taro.showModal({
      title: isDemote ? '取消管理员' : '设置管理员',
      content: isDemote
        ? `确认取消 ${user.nickname} 的管理员身份？取消后该成员将按普通成员准入规则使用。`
        : `确认将 ${user.nickname} 设置为管理员？设置后该成员可管理成员权限和绑定准入微信群。`,
      confirmText: isDemote ? '取消' : '设置',
      success: async (res) => {
        console.info('[Mine] role modal success', res);
        if (!res.confirm) return;
        try {
          if (isDemote) {
            await demoteAdminUser(user.openid);
          } else {
            await promoteUserToAdmin(user.openid);
          }
          setAdminUsers(await getAdminUsers());
          Taro.showToast({ title: isDemote ? '已取消管理员' : '已设为管理员', icon: 'success' });
        } catch (error) {
          Taro.showToast({ title: error instanceof Error ? error.message : '操作失败', icon: 'none' });
        }
      },
      fail: (error) => {
        console.error('[Mine] role modal failed', error);
        Taro.showToast({ title: '弹窗打开失败', icon: 'none' });
      }
    });
  };

  const handleToggleUser = (user: UserProfile) => {
    Taro.showModal({
      title: user.disabled ? '恢复成员权限' : '禁用成员权限',
      content: user.disabled ? '确认恢复该成员权限？' : '确认禁用该成员？禁用后该成员将无法创建、加入、退出车队。',
      confirmText: user.disabled ? '确认恢复' : '确认禁用',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          if (user.disabled) {
            await enableUser(user.openid);
          } else {
            await disableUser(user.openid, '管理员禁用');
          }
          setAdminUsers(await getAdminUsers());
          Taro.showToast({ title: user.disabled ? '已恢复成员' : '已禁用成员', icon: 'success' });
        } catch (error) {
          Taro.showToast({ title: error instanceof Error ? error.message : '操作失败', icon: 'none' });
        }
      }
    });
  };

  useShareAppMessage(() => ({
    title: '港瓦夕阳红车队集合',
    path: '/pages/index/index',
    imageUrl: shareCommonImage
  }));

  return (
    <View className={styles.page}>
      <View className={canViewMine ? styles.mineContent : styles.mineContentHidden}>
        <View className={styles.profileCard}>
        <Text className={styles.kicker}>我的交通卡</Text>
        <Text className={styles.nickname}>{currentUser.nickname}</Text>
        {currentUser.gameId && <Text className={styles.identity}>游戏ID：{currentUser.gameId}</Text>}
        <Text className={styles.identity}>{isAuthorized ? '微信身份：已授权' : '微信身份：未授权 · 保存资料时将绑定微信身份'}</Text>
        <View className={styles.profileInputGrid}>
          <View className={styles.profileField}>
            <Text className={styles.profileLabel}>称呼<Text className={styles.requiredMark}>*</Text></Text>
            <Input className={styles.nicknameInput} maxlength={20} placeholder='填写称呼' value={nickname} onInput={(event) => setNickname(String(event.detail.value))} />
          </View>
          <View className={styles.profileField}>
            <Text className={styles.profileLabel}>游戏ID<Text className={styles.requiredMark}>*</Text></Text>
            <Input className={styles.nicknameInput} maxlength={40} placeholder='填写游戏ID' value={gameId} onInput={(event) => setGameId(String(event.detail.value))} />
          </View>
        </View>
        <Button className={styles.editButton} onClick={handleSaveProfile}>{isAuthorized ? '保存资料' : '授权并保存资料'}</Button>
      </View>

      <View className={styles.section}>
        <Text className={styles.sectionTitle}>我加入的车队</Text>
        {joined.map((item) => (
          <View className={styles.row} key={item.id} onClick={() => openDetail(item.id)}>
            <View>
              <Text className={styles.rowTitle}>{formatMonthDay(item.departDate)} {item.departTime} {item.title}</Text>
              <Text className={styles.rowMeta}>{item.passengers.length}/{item.capacity} · {item.creatorName} 发起</Text>
            </View>
            <Text className={styles.rowAction}>查看</Text>
          </View>
        ))}
        {joined.length === 0 && <Text className={styles.rowMeta}>暂未加入任何车队</Text>}
      </View>

      <View className={styles.section}>
        <Text className={styles.sectionTitle}>我创建的车队</Text>
        {created.map((item) => (
          <View className={styles.row} key={item.id} onClick={() => openDetail(item.id)}>
            <View>
              <Text className={styles.rowTitle}>{formatMonthDay(item.departDate)} {item.departTime} {item.title}</Text>
              <Text className={styles.rowMeta}>仅发起人可解散车队</Text>
            </View>
            <Text className={styles.rowAction}>管理</Text>
          </View>
        ))}
        {created.length === 0 && <Text className={styles.rowMeta}>暂未创建任何车队</Text>}
      </View>

      <View className={accessBlocked ? styles.accessBlockedCard : styles.section}>
        <Text className={styles.sectionTitle}>准入状态</Text>
        {accessBlocked ? (
          <View>
            {accessState?.isDisabled
              ? <Text className={styles.accessTitle}>使用权限已移除</Text>
              : <Text className={styles.accessTitle}>需要完成微信群验证</Text>}
            <Text className={styles.accessDesc}>{accessDescription}</Text>
            {accessState?.isDisabled && <Text className={styles.accessReason}>禁用原因：{accessState.user.disabledReason || '管理员禁用'}</Text>}
          </View>
        ) : (
          <Text className={styles.rowMeta}>{accessState?.message || '授权后可查看微信群准入状态'}</Text>
        )}
        {accessState?.isAdmin && <Text className={styles.rowMeta}>管理员权限：已开启</Text>}
      </View>

      {accessState?.isAdmin && (
        <View className={styles.section}>
          <View className={styles.messageHeader}>
            <Text className={styles.sectionTitle}>准入微信群绑定</Text>
            <Text className={groupBinding?.isBound ? styles.messageStatusOn : styles.messageStatusOff}>{groupBinding?.isBound ? '已绑定' : '未绑定'}</Text>
          </View>
          {groupBinding?.isBound ? (
            <View>
              <Text className={styles.rowMeta}>当前已有准入微信群。需要更换微信群时，请先解绑，解绑会清除全部车队和普通成员数据。</Text>
              <Text className={styles.groupCode}>绑定标识：{groupBinding.allowedGroupOpenGid}</Text>
              {accessState.isRootAdmin
                ? <Button className={styles.dangerButton} onClick={handleUnbindGroup}>解绑当前微信群</Button>
                : <Text className={styles.rowMeta}>仅根管理员可以解绑当前微信群。</Text>}
            </View>
          ) : (
            <View>
              <Text className={styles.rowMeta}>扫码打开无法获取微信群 shareTicket。请先把小程序分享到目标微信群，再从群里的小程序卡片重新进入本页，最后点击绑定当前微信群。</Text>
              <View className={styles.guideSteps}>
                <Text className={styles.guideStep}>1. 点击分享到准入微信群</Text>
                <Text className={styles.guideStep}>2. 从目标微信群卡片重新进入</Text>
                <Text className={styles.guideStep}>3. 回到我的页点击绑定当前微信群</Text>
              </View>
              <Button className={styles.editButton} openType='share'>分享到准入微信群</Button>
              <Button className={styles.editButton} onClick={handleBindGroup}>绑定当前微信群</Button>
            </View>
          )}
        </View>
      )}

      {accessState?.isAdmin && (
        <View className={styles.section}>
          <Text className={styles.sectionTitle}>成员权限管理</Text>
          {manageableUsers.map((user) => (
            <View className={styles.row} key={user.openid}>
              <View>
                <Text className={styles.rowTitle}>{user.nickname}</Text>
                <Text className={styles.rowMeta}>{user.role === 'admin' ? '管理员' : '普通成员'} · 微信身份：已授权</Text>
                <Text className={styles.rowMeta}>{user.disabled ? `已禁用 · ${user.disabledReason || '无原因'}` : '可使用'}</Text>
              </View>
              <View className={styles.rowActions}>
                {canManageAdminRole && user.openid !== authenticatedUser.openid && (
                  <Button className={styles.rowAction} onClick={() => handleRoleAction(user)}>{user.role === 'admin' ? '取消管理员' : '设为管理员'}</Button>
                )}
                <Button className={styles.rowAction} onClick={() => handleToggleUser(user)}>{user.disabled ? '恢复' : '禁用'}</Button>
              </View>
            </View>
          ))}
          {manageableUsers.length === 0 && <Text className={styles.rowMeta}>暂无可管理成员</Text>}
        </View>
      )}

      </View>

      {!canViewMine && (
        <View className={styles.accessOverlay}>
          <View className={styles.accessModal}>
            <Text className={styles.accessTitle}>{accessOverlayTitle}</Text>
            <Text className={styles.accessDesc}>{accessOverlayDesc}</Text>
            {(!isAuthorized || accessState?.needsGroupVerify) && <Button className={styles.editButton} onClick={handleAuthorizeAndCheck}>{accessOverlayButtonText}</Button>}
          </View>
        </View>
      )}
    </View>
  );
};

export default MinePage;

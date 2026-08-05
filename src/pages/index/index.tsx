import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Button } from '@tarojs/components';
import Taro, { useDidShow, useLoad, usePullDownRefresh, useRouter, useShareAppMessage } from '@tarojs/taro';
import shareCommonImage from '@/assets/share-common.jpg';
import ProfileCompletionModal from '@/components/ProfileCompletionModal';
import SquadCard from '@/components/SquadCard';
import { createGuestSquad, GUEST_DEMO_USER, getGuestSquads } from '@/data/guestSquads';
import MinePage from '@/pages/mine';
import { markPagesNeedRefresh, useFocusRefresh } from '@/hooks/useFocusRefresh';
import { getHomeApi, getSquadsApi } from '@/services/squadApi';
import { ensureAuthenticatedUser, getCurrentUser, hasAuthSession, isUserProfileComplete } from '@/services/auth';
import { cacheCurrentShareTicket, getAccessErrorMessage, getAccessState, getCachedAccessState, verifyWechatGroupAccess } from '@/services/accessControl';
import { Squad } from '@/types/squad';
import { sortSquadsSmart } from '@/utils/squad';
import { formatIncompleteSquadsText, getIncompleteUpcomingSquads } from '@/utils/squadText';
import { showSuccessToast } from '@/utils/toast';
import styles from './index.module.scss';

type DateFilter = 'all' | 'today' | 'tomorrow';
const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
const getBeijingDate = (offsetDays = 0) => new Date(Date.now() + BEIJING_OFFSET + offsetDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

type AccessViewStatus = 'checking' | 'allowed' | 'needAuth' | 'waitingBinding' | 'needGroup' | 'disabled' | 'error';
type HomeTab = 'lobby' | 'mine';
const HOME_CACHE_TTL = 5 * 60 * 1000;

interface HomeSquadCache {
  openid: string;
  cachedAt: number;
  squads: Squad[];
}

const getHomeCacheKey = (openid: string) => `gangwa_home_squads_${openid}`;

const getCachedHomeSquads = () => {
  if (!hasAuthSession()) return [];
  const accessState = getCachedAccessState();
  if (accessState.isDisabled || accessState.needsGroupBinding || accessState.needsGroupVerify) return [];
  const user = getCurrentUser();
  const cached = Taro.getStorageSync<HomeSquadCache>(getHomeCacheKey(user.openid));
  if (!cached || cached.openid !== user.openid || !Array.isArray(cached.squads)) return [];
  if (Date.now() - Number(cached.cachedAt || 0) > HOME_CACHE_TTL) return [];
  return sortSquadsSmart(cached.squads);
};

const saveHomeSquads = (squads: Squad[]) => {
  const user = getCurrentUser();
  Taro.setStorageSync(getHomeCacheKey(user.openid), { openid: user.openid, cachedAt: Date.now(), squads });
};

const clearHomeSquads = () => {
  const user = getCurrentUser();
  Taro.removeStorageSync(getHomeCacheKey(user.openid));
};

const IndexPage: React.FC = () => {
  const router = useRouter();
  const startsOnMine = router.params.tab === 'mine';
  const startsAsGuest = router.params.guest === '1';
  const [activeTab, setActiveTab] = useState<HomeTab>(() => (startsOnMine ? 'mine' : 'lobby'));
  const [isGuestMode, setIsGuestMode] = useState(startsAsGuest);
  const [guestSquads, setGuestSquads] = useState<Squad[]>(getGuestSquads);
  const [hasOpenedMine, setHasOpenedMine] = useState(startsOnMine);
  const [mineRefreshSignal, setMineRefreshSignal] = useState(0);
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const { version } = useFocusRefresh();
  const [profileUser, setProfileUser] = useState(() => getCurrentUser());
  const [squads, setSquads] = useState<Squad[]>(getCachedHomeSquads);
  const [homeRefreshing, setHomeRefreshing] = useState(() => {
    if (!hasAuthSession()) return false;
    const cachedState = getCachedAccessState();
    return !cachedState.isDisabled && !cachedState.needsGroupBinding && !cachedState.needsGroupVerify;
  });
  const [accessStatus, setAccessStatus] = useState<AccessViewStatus>(() => {
    if (!hasAuthSession()) return 'needAuth';
    const cachedState = getCachedAccessState();
    if (cachedState.isDisabled) return 'disabled';
    if (cachedState.needsGroupBinding) return 'waitingBinding';
    return cachedState.needsGroupVerify ? 'needGroup' : 'allowed';
  });
  const [accessMessage, setAccessMessage] = useState(() => {
    if (!hasAuthSession()) return '请先授权微信身份。管理员授权后可直接进入；普通成员需从准入微信群卡片进入完成验证。';
    const cachedState = getCachedAccessState();
    if (cachedState.isDisabled) return '你的使用权限已被管理员移除。如需恢复，请联系群管理员确认。';
    if (cachedState.needsGroupBinding) return '请等待管理页绑定微信群';
    return cachedState.needsGroupVerify ? '本小程序仅限指定车队群成员使用。请从群内分享的小程序卡片进入，完成成员验证后即可使用。' : '权限正常';
  });

  useShareAppMessage(() => ({
    title: '港瓦夕阳红车队集合',
    path: '/pages/index/index',
    imageUrl: shareCommonImage
  }));
  const accessStatusRef = useRef(accessStatus);
  const loadSeqRef = useRef(0);
  const copySquadsLockRef = useRef(false);

  useLoad((options) => {
    Taro.showShareMenu({ withShareTicket: true }).catch(() => undefined);
    cacheCurrentShareTicket(String(options?.shareTicket || ''));
  });

  useDidShow(() => {
    const enterOptions = Taro.getEnterOptionsSync?.();
    const enteredFromGroup = Boolean(enterOptions?.shareTicket);
    const enteredAsGuest = String(enterOptions?.query?.guest || '') === '1';
    if (enteredFromGroup && !enteredAsGuest) {
      setIsGuestMode(false);
      setActiveTab('lobby');
    }
  });

  useEffect(() => {
    accessStatusRef.current = accessStatus;
  }, [accessStatus]);

  const loadHome = useCallback(async (isLatestLoad: () => boolean) => {
    const result = await getHomeApi();
    if (!isLatestLoad()) return;
    const items = sortSquadsSmart(result.squads);
    setProfileUser(result.user);
    setSquads(items);
    saveHomeSquads(items);
    setAccessStatus('allowed');
  }, []);

  const checkAccessAndLoad = useCallback(async () => {
    if (isGuestMode) {
      setGuestSquads(getGuestSquads());
      setHomeRefreshing(false);
      return;
    }
    cacheCurrentShareTicket();
    const loadSeq = loadSeqRef.current + 1;
    loadSeqRef.current = loadSeq;
    const isLatestLoad = () => loadSeqRef.current === loadSeq;
    const wasAllowed = accessStatusRef.current === 'allowed';
    const wasWaitingBinding = accessStatusRef.current === 'waitingBinding';
    setHomeRefreshing(true);
    if (!wasAllowed && !wasWaitingBinding) {
      setAccessStatus('checking');
      setAccessMessage('正在检查微信群准入状态...');
    }
    try {
      if (!hasAuthSession()) {
        if (!wasAllowed) setSquads([]);
        setAccessStatus('needAuth');
        setAccessMessage('请先授权微信身份，随后从准入微信群卡片进入完成成员验证。');
        return;
      }

      const state = await getAccessState();
      if (!isLatestLoad()) return;
      if (state.isDisabled) {
        if (!wasAllowed) setSquads([]);
        setAccessStatus('disabled');
        setAccessMessage('你的使用权限已被管理员移除。如需恢复，请联系群管理员确认。');
        return;
      }

      if (state.needsGroupBinding) {
        clearHomeSquads();
        setSquads([]);
        setAccessStatus('waitingBinding');
        setAccessMessage('请等待管理页绑定微信群');
        return;
      }

      if (state.needsGroupVerify) {
        try {
          await verifyWechatGroupAccess();
          await loadHome(isLatestLoad);
        } catch (error) {
          if (!wasAllowed) setSquads([]);
          const message = getAccessErrorMessage(error, '本小程序仅限指定车队群成员使用。请从群内分享的小程序卡片进入，完成成员验证后即可使用。');
          setAccessStatus('needGroup');
          setAccessMessage(message);
          if (message.includes('当前微信群不是已绑定微信群')) {
            Taro.showToast({ title: message, icon: 'none', duration: 3000 });
          }
        }
        return;
      }

      await loadHome(isLatestLoad);
    } catch (error) {
      console.error('[Lobby] access check failed', error);
      if (!isLatestLoad()) return;
      const message = error instanceof Error ? error.message : '首页刷新失败';
      if (message.includes('请等待管理页绑定微信群')) {
        clearHomeSquads();
        setSquads([]);
        setAccessStatus('waitingBinding');
        setAccessMessage('请等待管理页绑定微信群');
      } else if (message.includes('微信群') || message.includes('群内')) {
        clearHomeSquads();
        setSquads([]);
        setAccessStatus('needGroup');
        setAccessMessage('本小程序仅限指定车队群成员使用。请从群内分享的小程序卡片进入，完成成员验证后即可使用。');
      } else if (message.includes('禁用') || message.includes('权限已被')) {
        clearHomeSquads();
        setSquads([]);
        setAccessStatus('disabled');
        setAccessMessage(message);
      } else if (message.includes('请先登录') || message.includes('登录已失效') || message.includes('登录已过期')) {
        clearHomeSquads();
        setSquads([]);
        setAccessStatus('needAuth');
        setAccessMessage('登录已失效，请重新授权微信身份。');
      } else if (wasAllowed) {
        setAccessStatus('allowed');
        Taro.showToast({ title: '网络较慢，已显示最近车队信息', icon: 'none' });
      } else {
        clearHomeSquads();
        setSquads([]);
        setAccessStatus('error');
        setAccessMessage(message || '准入状态检查失败，请重试');
      }
    } finally {
      if (isLatestLoad()) setHomeRefreshing(false);
    }
  }, [isGuestMode, loadHome]);

  useEffect(() => {
    if (activeTab !== 'lobby') return;
    checkAccessAndLoad();
  }, [activeTab, checkAccessAndLoad, version]);

  const handleRefresh = async () => {
    if (isGuestMode) {
      await showSuccessToast('演示数据已刷新');
      return;
    }
    if (activeTab === 'mine') {
      setMineRefreshSignal((value) => value + 1);
      await showSuccessToast('已刷新');
      return;
    }

    await checkAccessAndLoad();
    await showSuccessToast('已刷新');
  };

  usePullDownRefresh(async () => {
    try {
      await handleRefresh();
    } finally {
      Taro.stopPullDownRefresh();
    }
  });

  const canUseLobby = accessStatus === 'allowed';
  const canBrowseLobby = canUseLobby || isGuestMode;
  const displayedSquads = isGuestMode ? guestSquads : squads;
  const today = getBeijingDate();
  const tomorrow = getBeijingDate(1);
  const visibleSquads = sortSquadsSmart(displayedSquads.filter((item) => {
    const matchesDate = dateFilter === 'all'
      || (dateFilter === 'today' && item.departDate === today)
      || (dateFilter === 'tomorrow' && item.departDate === tomorrow);
    return matchesDate;
  }));
  const accessTitle = accessStatus === 'checking'
    ? '正在验证访问权限'
    : accessStatus === 'disabled'
      ? '使用权限已移除'
      : accessStatus === 'needAuth'
        ? '需要授权微信身份'
        : accessStatus === 'error'
          ? '验证暂时失败'
          : '需要完成微信群验证';
  const accessButtonText = accessStatus === 'needAuth'
    ? '授权并继续'
    : accessStatus === 'error'
      ? '重新验证'
      : '授权并验证';

  const handleAuthorizeAndVerify = async () => {
    try {
      await ensureAuthenticatedUser();
      await checkAccessAndLoad();
    } catch (error) {
      Taro.showToast({ title: error instanceof Error ? error.message : '授权失败', icon: 'none' });
    }
  };

  const handleCreate = async () => {
    if (isGuestMode) {
      try {
        const squad = createGuestSquad();
        setGuestSquads(getGuestSquads());
        markPagesNeedRefresh();
        await showSuccessToast('创建成功');
        Taro.navigateTo({ url: `/pages/detail/index?id=${squad.id}&guest=1` });
      } catch (error) {
        Taro.showToast({ title: error instanceof Error ? error.message : '创建失败', icon: 'none' });
      }
      return;
    }
    if (!canUseLobby) {
      Taro.showToast({ title: '请先完成授权或微信群验证', icon: 'none' });
      return;
    }
    console.info('[Lobby] navigate create');
    Taro.navigateTo({ url: '/pages/create/index' });
  };

  const handleCopyIncompleteSquads = async () => {
    if (copySquadsLockRef.current) return;
    copySquadsLockRef.current = true;
    try {
      let latestSquads: Squad[];
      try {
        latestSquads = sortSquadsSmart(await getSquadsApi());
      } catch (error) {
        console.error('[Lobby] refresh squads before copy failed', error);
        Taro.showToast({ title: '车况刷新失败，请重试', icon: 'none' });
        return;
      }
      setSquads(latestSquads);
      saveHomeSquads(latestSquads);
      const incompleteSquads = getIncompleteUpcomingSquads(latestSquads);
      if (incompleteSquads.length === 0) {
        Taro.showToast({ title: '当前没有未满员车队', icon: 'none' });
        return;
      }
      try {
        await Taro.setClipboardData({ data: formatIncompleteSquadsText(incompleteSquads) });
        Taro.showToast({ title: `已复制${incompleteSquads.length}个车队`, icon: 'success' });
      } catch (error) {
        console.error('[Lobby] copy incomplete squads failed', error);
        Taro.showToast({ title: '复制失败，请重试', icon: 'none' });
      }
    } finally {
      copySquadsLockRef.current = false;
    }
  };

  const handleTabChange = (tab: HomeTab) => {
    if (tab === 'mine') setHasOpenedMine(true);
    setActiveTab(tab);
  };

  const handleGuestAuthorized = () => {
    setProfileUser(getCurrentUser());
    setIsGuestMode(false);
    setMineRefreshSignal((value) => value + 1);
  };

  if (accessStatus === 'waitingBinding' && !isGuestMode) {
    return (
      <View className={styles.bindingPendingPage}>
        <Text className={styles.bindingPendingText}>请等待管理页绑定微信群</Text>
        <Button className={styles.guestEntryButton} onClick={() => setIsGuestMode(true)}>游客体验</Button>
      </View>
    );
  }

  return (
    <View className={styles.page} data-version={version}>
      <View className={activeTab === 'lobby' ? styles.tabPaneActive : styles.tabPaneHidden}>
        <View className={styles.notice}>
          {isGuestMode
            ? `游客模式，固定昵称“${GUEST_DEMO_USER.nickname}”，所有操作均为本地演示数据`
            : '请准时上线并使用OOPZ语音，下车/迟到/解散等特殊情况请提前在微信群通知车队成员。'}
        </View>

        <View className={styles.hero}>
          <View className={styles.heroGrid} />
          <Text className={styles.eyebrow}>近期车队概览</Text>
          <View className={styles.titleRow}>
            <Text className={styles.title}>港瓦夕阳红</Text>
            <Text className={styles.statValue}>{canBrowseLobby ? displayedSquads.length : '--'}</Text>
          </View>
          <View className={styles.subtitleRow}>
            <Text className={styles.subtitle}>预约上车组队大厅</Text>
            <Text className={styles.statLabel}>已有车队</Text>
          </View>
        </View>

        <View className={canBrowseLobby ? styles.lobbyContent : styles.lobbyContentHidden}>
          <View className={styles.commandPanel}>
            <Button className={styles.primaryAction} onClick={handleCreate}>创建车队</Button>
            {!isGuestMode && (
              <Button className={styles.secondaryAction} onClick={handleRefresh}>刷新</Button>
            )}
          </View>

          <View className={styles.filterPanel}>
            <View className={styles.dateFilterGroup}>
              <View className={dateFilter === 'all' ? styles.dateFilterActive : styles.dateFilter} onClick={() => setDateFilter('all')}>
                <Text>全部</Text>
              </View>
              <View className={dateFilter === 'today' ? styles.dateFilterActive : styles.dateFilter} onClick={() => setDateFilter('today')}>
                <Text>今日</Text>
              </View>
              <View className={dateFilter === 'tomorrow' ? styles.dateFilterActive : styles.dateFilter} onClick={() => setDateFilter('tomorrow')}>
                <Text>明日</Text>
              </View>
            </View>
          </View>

          <View className={styles.list}>
            {!isGuestMode && homeRefreshing && <Text className={styles.sectionDesc}>{squads.length > 0 ? '正在同步最新车队...' : '正在加载车队...'}</Text>}
            {visibleSquads.map((squad) => (
              <SquadCard squad={squad} guestMode={isGuestMode} key={squad.id} />
            ))}
            {(!homeRefreshing || isGuestMode) && visibleSquads.length === 0 && <Text className={styles.sectionDesc}>{displayedSquads.length === 0 ? '暂无车队，快来创建第一辆。' : '当前日期暂无车队。'}</Text>}
          </View>
        </View>

        {!canBrowseLobby && (
          <View className={styles.accessOverlay}>
            <View className={`${styles.accessModal} ${accessStatus === 'needAuth' ? styles.authChoiceModal : ''}`}>
              {accessStatus === 'needAuth' ? (
                <>
                  <Button className={styles.guestEntryPrimary} onClick={() => setIsGuestMode(true)}>游客体验</Button>
                  <Button className={styles.authContinueButton} onClick={handleAuthorizeAndVerify}>授权并继续</Button>
                </>
              ) : (
                <>
                  <Text className={styles.accessTitle}>{accessTitle}</Text>
                  <Text className={styles.accessDesc}>{accessMessage}</Text>
                  {accessStatus !== 'checking' && accessStatus !== 'disabled' && (
                    <Button className={styles.primaryAction} onClick={handleAuthorizeAndVerify}>{accessButtonText}</Button>
                  )}
                  {accessStatus !== 'checking' && (
                    <Button className={styles.guestEntryButton} onClick={() => setIsGuestMode(true)}>游客体验</Button>
                  )}
                </>
              )}
            </View>
          </View>
        )}
      </View>

      <View className={activeTab === 'mine' ? styles.tabPaneActive : styles.tabPaneHidden}>
        {hasOpenedMine && (
          <MinePage
            active={activeTab === 'mine'}
            guestMode={isGuestMode}
            refreshSignal={mineRefreshSignal}
            onGuestAuthorized={handleGuestAuthorized}
          />
        )}
      </View>

      <View className={styles.customTabBar}>
        <View className={activeTab === 'lobby' ? styles.customTabActive : styles.customTab} onClick={() => handleTabChange('lobby')}>
          <Text>大厅</Text>
        </View>
        <View className={activeTab === 'mine' ? styles.customTabActive : styles.customTab} onClick={() => handleTabChange('mine')}>
          <Text>我的</Text>
        </View>
      </View>

      {activeTab === 'lobby'
        && !isGuestMode
        && canUseLobby
        && (profileUser.role === 'admin' || profileUser.isRootAdmin) && (
          <Button className={styles.copySquadsFloatButton} onClick={handleCopyIncompleteSquads}>
            <Text className={styles.copyButtonText}>复制</Text>
            <Text className={styles.copyButtonText}>车况</Text>
          </Button>
        )}

      <ProfileCompletionModal
        user={profileUser}
        visible={!isGuestMode && canUseLobby && !isUserProfileComplete(profileUser)}
        onCompleted={(nextUser) => {
          setProfileUser(nextUser);
          setMineRefreshSignal((value) => value + 1);
        }}
      />
    </View>
  );
};

export default IndexPage;

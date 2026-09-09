import { useEffect } from 'react';
import Taro, { useDidShow, useDidHide } from '@tarojs/taro';
// 全局样式
import './app.scss';

const SHARE_TICKET_KEY = 'gangwa_latest_share_ticket';

function App(props) {
  // 可以使用所有的 React Hooks
  useEffect(() => {
    Taro.showShareMenu({ withShareTicket: true }).catch(() => undefined);

    if (Taro.getEnv() !== Taro.ENV_TYPE.WEAPP) return;
    const updateManager = Taro.getUpdateManager();
    updateManager.onCheckForUpdate((result) => {
      console.info('[AppUpdate] check completed', { hasUpdate: result.hasUpdate });
    });
    updateManager.onUpdateReady(() => {
      console.info('[AppUpdate] new version is ready, applying update');
      Taro.showLoading({ title: '正在更新版本', mask: true });
      updateManager.applyUpdate();
    });
    updateManager.onUpdateFailed(() => {
      Taro.showToast({
        title: '新版本下载失败，请重新打开小程序',
        icon: 'none',
        duration: 3000
      });
    });
  }, []);

  // 对应 onShow
  useDidShow(() => {
    Taro.showShareMenu({ withShareTicket: true }).catch(() => undefined);
    const enterOptions = Taro.getEnterOptionsSync?.();
    const shareTicket = enterOptions?.shareTicket;
    if (shareTicket) {
      Taro.setStorageSync(SHARE_TICKET_KEY, { ticket: shareTicket, cachedAt: Date.now() });
    } else {
      Taro.removeStorageSync(SHARE_TICKET_KEY);
    }
  });

  // 对应 onHide
  useDidHide(() => {});

  return props.children;
}

export default App;

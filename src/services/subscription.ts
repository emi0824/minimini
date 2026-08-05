import Taro from '@tarojs/taro';

export const SUBSCRIBE_TEMPLATE_IDS = {
  squadMemberChanged: 'lsmPbz6F-1use0Ej3i5rFucq75PZhWNhJKb2AQdxES0',
  squadStatusChanged: 'm_8t4Gz308eRqgkBF0u1voEpiFkFbgsavi2skoL_FDg'
};

const requestSubscribeMessage = Taro.requestSubscribeMessage as unknown as (
  options: { tmplIds: string[] }
) => Promise<Record<string, string>>;
const SUBSCRIBE_REQUEST_TIMEOUT_MS = 20 * 1000;

export interface SubscriptionRequestResult {
  accepted: string[];
  rejected: string[];
  failed: boolean;
  errorMessage?: string;
}

const getSubscriptionErrorMessage = (error: unknown) => {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'errMsg' in error && typeof error.errMsg === 'string') return error.errMsg;
  return '订阅消息授权窗口未能打开';
};

const withSubscriptionTimeout = <T,>(promise: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('消息提醒授权等待超时')), SUBSCRIBE_REQUEST_TIMEOUT_MS);
  promise.then(
    (result) => {
      clearTimeout(timer);
      resolve(result);
    },
    (error) => {
      clearTimeout(timer);
      reject(error);
    }
  );
});

const requestSubscribe = async (tmplIds: string[]) => {
  if (Taro.getEnv() === Taro.ENV_TYPE.WEB) {
    return {
      accepted: [],
      rejected: tmplIds,
      failed: true,
      errorMessage: 'H5 预览不支持订阅消息授权'
    };
  }

  try {
    const result = await withSubscriptionTimeout(requestSubscribeMessage({ tmplIds }));
    const accepted = tmplIds.filter((id) => result[id] === 'accept');
    const rejected = tmplIds.filter((id) => result[id] !== 'accept');
    console.info('[Subscribe] request completed', {
      requestedCount: tmplIds.length,
      acceptedCount: accepted.length,
      rejectedCount: rejected.length
    });
    return { accepted, rejected, failed: false };
  } catch (error) {
    const errorMessage = getSubscriptionErrorMessage(error);
    console.warn('[Subscribe] request failed', { errorMessage });
    return { accepted: [], rejected: tmplIds, failed: true, errorMessage };
  }
};

export const requestJoinSquadSubscribe = () => (
  requestSubscribe([SUBSCRIBE_TEMPLATE_IDS.squadMemberChanged, SUBSCRIBE_TEMPLATE_IDS.squadStatusChanged])
);

export const requestCreateSquadSubscribes = () => (
  requestSubscribe([SUBSCRIBE_TEMPLATE_IDS.squadMemberChanged, SUBSCRIBE_TEMPLATE_IDS.squadStatusChanged])
);

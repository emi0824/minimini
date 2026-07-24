import Taro from '@tarojs/taro';

export const SUCCESS_TOAST_DURATION = 1600;

const wait = (duration: number) => new Promise((resolve) => setTimeout(resolve, duration));

export const showSuccessToast = async (title: string, duration = SUCCESS_TOAST_DURATION) => {
  Taro.hideLoading();
  Taro.hideToast();
  await Taro.showToast({ title, icon: 'success', duration });
};

export const showSuccessToastAndWait = async (title: string, duration = SUCCESS_TOAST_DURATION) => {
  await showSuccessToast(title, duration);
  await wait(duration);
};

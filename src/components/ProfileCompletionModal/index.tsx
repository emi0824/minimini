import React, { useEffect, useState } from 'react';
import { Button, Input, Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { updateProfileApi } from '@/services/squadApi';
import { UserProfile } from '@/types/squad';
import { showSuccessToast } from '@/utils/toast';
import styles from './index.module.scss';

interface ProfileCompletionModalProps {
  user: UserProfile;
  visible: boolean;
  onCompleted: (user: UserProfile) => void;
}

const ProfileCompletionModal: React.FC<ProfileCompletionModalProps> = ({ user, visible, onCompleted }) => {
  const [nickname, setNickname] = useState(user.nickname === '未命名成员' ? '' : user.nickname);
  const [gameId, setGameId] = useState(user.gameId || '');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setNickname(user.nickname === '未命名成员' ? '' : user.nickname);
    setGameId(user.gameId || '');
  }, [user.gameId, user.nickname, visible]);

  if (!visible) return null;

  const handleSubmit = async () => {
    const finalNickname = nickname.trim();
    const finalGameId = gameId.trim();
    if (!finalNickname) {
      Taro.showToast({ title: '请填写昵称', icon: 'none' });
      return;
    }
    if (!finalGameId) {
      Taro.showToast({ title: '请填写游戏ID', icon: 'none' });
      return;
    }

    setIsSubmitting(true);
    try {
      const nextUser = await updateProfileApi(finalNickname, finalGameId);
      onCompleted(nextUser);
      await showSuccessToast('资料保存成功');
    } catch (error) {
      Taro.showToast({ title: error instanceof Error ? error.message : '资料保存失败', icon: 'none' });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <View className={styles.overlay}>
      <View className={styles.modal}>
        <Text className={styles.title}>完善个人资料</Text>
        <Text className={styles.desc}>首次使用请填写昵称和游戏ID。提交成功后即可正常访问小程序。</Text>

        <View className={styles.field}>
          <Text className={styles.label}>昵称<Text className={styles.required}>*</Text></Text>
          <Input
            className={styles.input}
            maxlength={20}
            placeholder='填写群内常用昵称'
            value={nickname}
            onInput={(event) => setNickname(String(event.detail.value))}
          />
        </View>

        <View className={styles.field}>
          <Text className={styles.label}>游戏ID<Text className={styles.required}>*</Text></Text>
          <Input
            className={styles.input}
            maxlength={40}
            placeholder='填写完整游戏ID'
            value={gameId}
            onInput={(event) => setGameId(String(event.detail.value))}
          />
        </View>

        <Button className={styles.submit} disabled={isSubmitting} onClick={handleSubmit}>
          {isSubmitting ? '正在保存...' : '保存并进入'}
        </Button>
      </View>
    </View>
  );
};

export default ProfileCompletionModal;

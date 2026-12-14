/**
 * AuthCallback — SSO 回调处理
 * 支持 token / access_token / accessToken 多键名
 */
import { useEffect } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Spin, message } from 'antd';
import { saveAuth, consumeAuthReturnPath } from './auth';
import { useUserStore } from '@/store/useUserStore';

export default function AuthCallback() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [messageApi, contextHolder] = message.useMessage();

  useEffect(() => {
    const token =
      searchParams.get('token') ||
      searchParams.get('access_token') ||
      searchParams.get('accessToken');
    const refreshToken = searchParams.get('refresh_token') || undefined;
    const userInfoRaw = searchParams.get('user_info') || undefined;
    const userInfo = userInfoRaw ? safeParse(userInfoRaw) : undefined;
    const returnTo =
      (location.state as { from?: string } | null)?.from ?? consumeAuthReturnPath('/');

    if (token) {
      saveAuth(token, refreshToken, userInfo);
      // 用户资料在模块加载之后才写入 sessionStorage，刷新 store 让顶栏立即显示正确用户
      useUserStore.getState().refresh();
      messageApi.success('登录成功');
      navigate(returnTo, { replace: true });
      return;
    }
    messageApi.error('SSO 回调缺少 token');
    navigate('/auth/login', { replace: true });
  }, [location.state, messageApi, navigate, searchParams]);

  return (
    <>
      {contextHolder}
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
        <Spin size="large" description="正在完成 SSO 登录..." />
      </div>
    </>
  );
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

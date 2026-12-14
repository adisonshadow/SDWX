/**
 * LoginPage — SSO 登录入口
 *
 * 与 EADAF 单点登录联动：
 * - 正常进入本页：自动整页跳 EADAF `/auth/login?app=`。EADAF 已有会话时直接换票回跳，
 *   用户不会看到第二次登录；没有会话时在 EADAF 登录页登录。
 * - 从 EADAF 登出回来（`logged_out=1`）：停在登录卡片，等用户主动点登录。
 * - `auth_error`：显示错误，不自动跳转，避免死循环。
 */
import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Button, Card, Space, Spin, Typography } from 'antd';
import { buildSsoLoginUrl, clearAuth, saveAuthReturnPath } from './auth';
import { useBrandingStore } from '@/store/useBrandingStore';
import { DEFAULT_LOGO_URL } from '@/services/appSettings';

const { Title } = Typography;

export default function LoginPage() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const loggedOut = searchParams.get('logged_out') === '1';
  const authError = searchParams.get('auth_error');
  const returnTo =
    (location.state as { from?: string } | null)?.from || searchParams.get('from') || '';
  const systemName = useBrandingStore((s) => s.systemName);
  const logoUrl = useBrandingStore((s) => s.logoUrl);
  const loadBranding = useBrandingStore((s) => s.load);

  useEffect(() => {
    void loadBranding();
  }, [loadBranding]);

  useEffect(() => {
    document.title = systemName;
  }, [systemName]);

  const goLogin = async () => {
    clearAuth();
    if (returnTo) saveAuthReturnPath(returnTo);
    window.location.assign(await buildSsoLoginUrl());
  };

  useEffect(() => {
    if (loggedOut || authError) return;
    let cancelled = false;
    if (returnTo) saveAuthReturnPath(returnTo);
    void buildSsoLoginUrl().then((url) => {
      if (!cancelled) window.location.replace(url);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loggedOut, authError]);

  if (!loggedOut && !authError) {
    return (
      <div style={pageStyle}>
        <Card style={cardStyle} variant="borderless">
          <Space orientation="vertical" size="large" style={{ width: '100%' }}>
            <Spin size="large" />
            <Title level={4} style={{ margin: 0 }}>
              正在前往统一登录…
            </Title>
          </Space>
        </Card>
      </div>
    );
  }

  return (
    <div style={pageStyle}>
      <Card style={cardStyle} variant="borderless">
        <Space orientation="vertical" size="large" style={{ width: '100%' }}>
          <div>
            <img
              src={logoUrl}
              alt={systemName}
              style={{ display: 'block', width: 180, maxWidth: '100%', margin: '0 auto 16px' }}
              onError={(event) => {
                const img = event.currentTarget;
                if (img.dataset.fallback !== '1') {
                  img.dataset.fallback = '1';
                  img.src = DEFAULT_LOGO_URL;
                }
              }}
            />
            <Title level={2} style={{ marginBottom: 14 }}>
              {systemName}
            </Title>
            <Title level={4} type="secondary" style={{ marginBottom: 14 }}>
              {loggedOut ? '已退出登录（所有应用已一起退出）' : 'Intelligent Production Scheduling'}
            </Title>
          </div>
          {authError ? <Typography.Text type="danger">{authError}</Typography.Text> : null}
          <Button type="primary" size="large" block onClick={goLogin}>
            {loggedOut ? '重新登录' : '登 录'}
          </Button>
        </Space>
      </Card>
    </div>
  );
}

const pageStyle = {
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  height: '100vh',
  backgroundColor: '#0958d9',
  backgroundImage:
    'url(/images/waves-animation_dark2.svg), linear-gradient(135deg, rgb(0 132 216) 0%, rgb(62 40 128) 100%)',
  backgroundRepeat: 'no-repeat, no-repeat',
  backgroundPosition: 'bottom center, center',
  backgroundSize: '100% auto, cover',
} as const;

const cardStyle = {
  width: 520,
  textAlign: 'center',
  padding: '40px',
  backgroundImage: 'linear-gradient(135deg, rgb(197 220 239) 0%, rgb(182 195 231) 100%)',
} as const;

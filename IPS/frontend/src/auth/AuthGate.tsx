/**
 * AuthGate — 路由守卫，保护需登录的页面
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Spin } from 'antd';
import { checkAuth, saveAuthReturnPath } from './auth';

export default function AuthGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [checking, setChecking] = useState(true);
  const [authed, setAuthed] = useState(false);

  useEffect(() => {
    let active = true;
    const verify = () => {
      checkAuth().then((ok) => {
        if (!active) return;
        setAuthed(ok);
        setChecking(false);
      });
    };
    verify();
    // 单点登出：其它应用退出后，本页最多 60 秒内发现并回登录页（切回标签页时立即检查）
    const timer = window.setInterval(verify, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') verify();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  if (checking) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
        <Spin size="large" description="正在验证登录状态..." />
      </div>
    );
  }

  if (!authed) {
    const returnTo = `${location.pathname}${location.search}`;
    saveAuthReturnPath(returnTo);
    return <Navigate to="/auth/login" replace state={{ from: returnTo }} />;
  }

  return <>{children}</>;
}

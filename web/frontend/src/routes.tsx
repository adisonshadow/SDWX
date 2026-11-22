import { Routes, Route, Navigate } from 'react-router-dom';
import LoginPage from './auth/LoginPage';
import AuthCallback from './auth/AuthCallback';
import AuthGate from './auth/AuthGate';
import OPShell from './layout/OPShell';

export function AppRoutes() {
  return (
    <Routes>
      {/* SSO 认证路由 */}
      <Route path="/auth/login" element={<LoginPage />} />
      <Route path="/auth/callback" element={<AuthCallback />} />

      {/*
        工位作业 — 统一用 /OPWeb/* 一条路由包住 OPShell，
        子页面（station / cards / cards/:id / device-register / secondary）
        由 MainScreen / OPShell 按 URL 渲染，切换时不会重挂 AuthGate/OPShell。
      */}
      <Route
        path="/OPWeb/*"
        element={
          <AuthGate>
            <OPShell />
          </AuthGate>
        }
      />

      {/* 默认跳转 */}
      <Route path="/" element={<Navigate to="/OPWeb" replace />} />
      <Route path="*" element={<Navigate to="/OPWeb" replace />} />
    </Routes>
  );
}

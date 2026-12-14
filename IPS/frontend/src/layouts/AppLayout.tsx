/**
 * 应用主布局（ProLayout）
 *
 * - 左侧菜单：来自 buildMenuData()（6 大板块）
 * - 路由出口：仅通过 AnimatedOutlet 渲染子页 [规范 §4.1]
 * - routeMeta 驱动 noContentPadding（FixHeaderPage / 2 列页面去内边距）
 * - 顶部右侧：帮助入口 + 用户名
 */
import { ProLayout } from '@ant-design/pro-components';
import type { MenuDataItem } from '@ant-design/pro-components';
import { QuestionCircleOutlined } from '@ant-design/icons';
import { Avatar, Dropdown, Space, Tooltip, Typography } from 'antd';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Suspense, useEffect, useState } from 'react';
import AnimatedOutlet from '@/components/AnimatedOutlet';
import { buildMenuData, findRouteMeta } from '@/routes/config';
import { resolveMenuIcon } from '@/constants/menu';
import { useUserStore } from '@/store/useUserStore';
import { useBrandingStore } from '@/store/useBrandingStore';
import { logout } from '@/auth/auth';
import { request } from '@/utils/request';
import defaultSettings from '../../config/defaultSettings';

const { Text } = Typography;

/** 递归把 icon 字符串映射为组件 */
function decorateIcons(items: MenuDataItem[]): MenuDataItem[] {
  return items.map((item) => ({
    ...item,
    icon: resolveMenuIcon(item.icon as string | undefined) ?? item.icon,
    children: item.children?.length ? decorateIcons(item.children) : undefined,
  }));
}

export default function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const user = useUserStore((s) => s.user);
  const systemName = useBrandingStore((s) => s.systemName);
  const logoUrl = useBrandingStore((s) => s.logoUrl);
  const loadBranding = useBrandingStore((s) => s.load);

  useEffect(() => {
    void loadBranding();
  }, [loadBranding]);

  useEffect(() => {
    document.title = systemName;
  }, [systemName]);

  const routeMeta = findRouteMeta(location.pathname);
  // 「基础配置 → 组织与用户」仅对具备 ips:user:manage（生产准备技术员/超管）的账号显示；
  // 以实际 BFF 接口判定（与后端同一权限守卫），避免无权限账号看到后可点进报 403。
  const [canManageOrg, setCanManageOrg] = useState(false);
  useEffect(() => {
    request('/api/ips/system/roles')
      .then(() => setCanManageOrg(true))
      .catch(() => setCanManageOrg(false));
  }, []);
  const menuData = decorateIcons(buildMenuData()).map((item) => ({
    ...item,
    children: item.children?.filter((child) => canManageOrg || child.path !== '/master/org'),
  }));

  const handleLogout = () => {
    // 跳 EADAF 单点登出：撤销平台会话，IPS/工位端/通知端一起失效
    void logout();
  };

  return (
    <ProLayout
      {...defaultSettings}
      logo={logoUrl}
      title={systemName}
      location={{ pathname: location.pathname }}
      menuDataRender={() => menuData}
      menuItemRender={(item, dom) => (item.path ? <Link to={item.path}>{dom}</Link> : dom)}
      contentStyle={
        routeMeta?.noContentPadding ? { padding: 0 } : undefined
      }
      actionsRender={() => [
        <Tooltip key="help" title="帮助">
          <QuestionCircleOutlined
            style={{ fontSize: 18, cursor: 'pointer' }}
            onClick={() => navigate('/help')}
          />
        </Tooltip>,
      ]}
      avatarProps={{
        render: () => (
          <Dropdown
            menu={{
              items: [
                {
                  key: 'logout',
                  label: '退出登录',
                  onClick: handleLogout,
                },
              ],
            }}
          >
            <Space size={8} style={{ cursor: 'pointer' }}>
              <Avatar size="small" style={{ backgroundColor: '#0476e7' }}>
                {(user?.name || user?.username || 'U').slice(0, 1)}
              </Avatar>
              <Text>{user?.name || user?.username || '用户'}</Text>
            </Space>
          </Dropdown>
        ),
      }}
    >
      <Suspense fallback={null}>
        <AnimatedOutlet />
      </Suspense>
    </ProLayout>
  );
}

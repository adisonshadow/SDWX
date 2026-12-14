/**
 * Express 应用定义
 */
import express from 'express';
import cors from 'cors';
import { config } from './config/env.js';
import { authRouter } from './routes/auth.routes.js';
import { crudRouter } from './routes/crud.routes.js';
import { materialRouter } from './routes/material.routes.js';
import { craftRouter } from './routes/craft.routes.js';
import { opRouter } from './routes/op.routes.js';
import { sortingGuideRouter } from './advanced-line/sorting-guide.routes.js';
import { callConfigRouter, sessionRouter } from './advanced-line/call.routes.js';
import { screenRouter } from './advanced-line/screen.routes.js';
import { mapRouter } from './advanced-line/map.routes.js';
import { appSettingsRouter } from './routes/appSettings.routes.js';
import { factoryOrderRouter } from './routes/factoryOrder.routes.js';
import { systemRouter } from './routes/system.routes.js';
import { brandingRouter } from './routes/branding.routes.js';

export function createApp(): express.Application {
  const app = express();

  app.use(
    cors({
      origin: config.bff.corsOrigin.split(',').map((s) => s.trim()),
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // 健康检查
  app.get('/health', (_req, res) => {
    res.json({
      code: 200,
      message: 'ok',
      data: { service: 'ips-bff', time: new Date().toISOString() },
    });
  });

  // 鉴权路由（SSO）
  app.use('/auth', authRouter);

  // 刷新访问令牌（无会话）。必须在其它带 authenticate 的 /api/ips 路由之前挂载，
  // 否则会被先挂载的 router.use(authenticate) 拦成 401。
  app.use('/api/ips', sessionRouter);
  // 公开品牌信息（系统名称/Logo，登录页也需要）：必须在带 router.use(authenticate) 的路由之前
  app.use('/api/ips', brandingRouter);
  // 业务路由（全部经 authenticate 保护）
  app.use('/api/ips/crud', crudRouter); // 通用 CRUD 代理（全部实体）
  // 系统管理（组织与用户）：代理 EADAF IAM；需 ips:user:manage；必须在 opRouter 的 router.use(authenticate) 之前
  app.use('/api/ips/system', systemRouter);
  // 工厂令号：管理端走用户 JWT，MES/PCS 同步走 x-sync-token；必须挂在带 router.use(authenticate) 的路由之前
  app.use('/api/ips', factoryOrderRouter);
  app.use('/api/ips', sortingGuideRouter); // 高级产线业务
  app.use('/api/ips', screenRouter); // 生产大屏
  app.use('/api/ips', mapRouter); // 产线地图
  app.use('/api/ips', appSettingsRouter); // 服务端通用配置
  app.use('/api/ips', callConfigRouter);
  app.use('/api/ips', materialRouter); // 物料主数据（标签/族/替代 + 聚合检索）
  app.use('/api/ips', craftRouter); // 工艺管理编排（优先于 op，覆盖聚合 GET）
  app.use('/api/ips', opRouter); // 业务工作流编排

  // 404
  app.use((_req, res) => {
    res.status(404).json({ code: 404, message: '接口不存在', data: null });
  });

  // 全局错误处理
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[BFF] 未捕获错误:', err);
    res.status(500).json({ code: 500, message: err.message ?? '服务器错误', data: null });
  });

  return app;
}

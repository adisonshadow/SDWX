/**
 * 公开品牌信息（无需登录）：
 * - GET /api/ips/branding        系统名称 + 当前 logo 地址（登录页/顶部导航使用）
 * - GET /api/ips/branding/logo   自定义 Logo 图片（代理 EADAF 对象存储；未配置返回 404）
 *
 * 仅暴露系统名称与 Logo，无业务数据；必须挂在带 router.use(authenticate) 的路由之前。
 */
import { Router } from 'express';
import { loadAppSettings, logoUrlOf } from '../lib/appSettings.js';
import { eadafClient } from '../eadaf/EADAFClient.js';
import { fail, ok } from '../lib/response.js';

export const brandingRouter = Router();

brandingRouter.get('/branding', (_req, res) => {
  try {
    const settings = loadAppSettings();
    return ok(res, {
      systemName: settings.systemName,
      logoUrl: logoUrlOf(settings),
      logoFileName: settings.logoFileName ?? null,
    });
  } catch {
    return fail(res, 500, '读取品牌配置失败', null);
  }
});

brandingRouter.get('/branding/logo', async (_req, res) => {
  try {
    const settings = loadAppSettings();
    const objectId = settings.logoObjectId;
    if (!objectId) return fail(res, 404, '未配置自定义 Logo', null);
    let resp = await eadafClient.previewObject(objectId).catch(() => null);
    if (!resp?.ok) {
      resp = await eadafClient.downloadObject(objectId).catch(() => null);
    }
    if (!resp?.ok) return fail(res, 404, 'Logo 文件不存在或读取失败', null);
    const contentType = resp.headers.get('content-type') ?? 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(settings.logoFileName || 'logo')}`,
    );
    // SVG 以图片方式展示：禁用脚本/外部资源，降低直接打开时的风险
    if (/svg/i.test(contentType)) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    }
    return res.send(Buffer.from(await resp.arrayBuffer()));
  } catch {
    return fail(res, 500, '读取 Logo 失败', null);
  }
});

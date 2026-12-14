/**
 * PCS 上报（BFF 侧主动推送；IPS-077）
 *
 * 触发点与载荷约定见 docs/PCS上报触发说明.md。当前 PCS 接口协议/回调地址尚未联调，
 * 因此推送目标做成可配置：
 *   1) 环境变量 PCS_CALLBACK_URL / PCS_CALLBACK_TOKEN（优先）
 *   2) 本地配置文件 data/pcs-callback.json（{ "url": "...", "token": "..." }，便于联调/测试，无需重启）
 * 未配置时静默跳过（不影响业务）；配置后 POST JSON：
 *   { event, occurredAt, data }
 * 成功判定 HTTP 2xx；失败重试 3 次（200ms/600ms 退避），仍失败仅记录日志，不阻塞业务。
 */
import fs from 'node:fs';
import path from 'node:path';

interface PcsConfig {
  url?: string;
  token?: string;
}

function resolvePcsConfig(): PcsConfig {
  const envUrl = process.env.PCS_CALLBACK_URL?.trim();
  if (envUrl) {
    return { url: envUrl, token: process.env.PCS_CALLBACK_TOKEN?.trim() || '' };
  }
  try {
    const file = process.env.PCS_CALLBACK_CONFIG || path.resolve('data', 'pcs-callback.json');
    if (fs.existsSync(file)) {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8')) as { url?: string; token?: string };
      if (cfg?.url?.trim()) return { url: cfg.url.trim(), token: cfg.token?.trim() || '' };
    }
  } catch {
    // 配置读取失败：按未配置处理
  }
  return {};
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 推送一条 PCS 事件；返回是否最终成功（未配置视为成功跳过） */
export async function reportToPcs(event: string, data: Record<string, unknown>): Promise<boolean> {
  const { url, token } = resolvePcsConfig();
  if (!url) return true;
  const payload = { event, occurredAt: new Date().toISOString(), data };
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['x-pcs-token'] = token;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        console.log(`[pcs-report] ${event} 推送成功（attempt ${attempt}）`);
        return true;
      }
      console.warn(`[pcs-report] ${event} 推送失败 HTTP ${res.status}（attempt ${attempt}）`);
    } catch (e) {
      console.warn(`[pcs-report] ${event} 推送异常（attempt ${attempt}）: ${(e as Error).message}`);
    }
    if (attempt < 3) await sleep(attempt === 1 ? 200 : 600);
  }
  console.error(`[pcs-report] ${event} 重试 3 次仍失败，已放弃（不影响业务）`);
  return false;
}

/** 业务侧调用：异步触发，不阻塞请求响应 */
export function firePcsReport(event: string, data: Record<string, unknown>): void {
  void reportToPcs(event, data).catch(() => undefined);
}

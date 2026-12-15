/**
 * HTTP 请求封装（axios）
 *
 * - 请求拦截：注入 Authorization: Bearer ${getToken()}
 * - 响应拦截：解 { code, message, data } 信封；401 → clearAuth + 跳登录；非 2xx 抛错
 *
 * 后端契约：列表 data={items,page,size,total}；写操作 data={item,...}。
 * request() 返回完整信封 { code, message, data }，由 apiResponse 工具按需解包。
 */
import axios, { AxiosError, type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { clearAuth, getToken, refreshAccessToken, saveAuthReturnPath } from '@/auth/auth';

export interface ApiEnvelope<T = unknown> {
  code: number;
  message: string;
  data: T;
}

export class BizError extends Error {
  constructor(
    message: string,
    public readonly code?: number,
    public readonly httpStatus?: number,
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = 'BizError';
  }
}

const instance: AxiosInstance = axios.create({
  timeout: 15000,
});

// 请求拦截：注入 token
instance.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers = config.headers ?? {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

let unauthorizedRedirecting = false;

type RetryableConfig = AxiosRequestConfig & { _retry?: boolean };

// 响应拦截：401 先走刷新令牌并重试原请求；刷新失败才清登录态并跳登录（只跳一次）
instance.interceptors.response.use(
  (response) => response,
  async (error: AxiosError<ApiEnvelope>) => {
    const status = error.response?.status;
    const originalConfig = error.config as RetryableConfig | undefined;
    const url = String(originalConfig?.url ?? '');
    const isAuthUrl = url.includes('/auth/') || url.includes('/session/refresh');
    if (status === 401 && originalConfig && !originalConfig._retry && !isAuthUrl) {
      originalConfig._retry = true;
      const nextToken = await refreshAccessToken();
      if (nextToken) {
        originalConfig.headers = originalConfig.headers ?? {};
        originalConfig.headers.Authorization = `Bearer ${nextToken}`;
        return instance.request(originalConfig);
      }
    }
    // 401 且刷新失败 → 清登录态并跳登录（仅触发一次；保留当前页面，登录后回跳）
    if (status === 401 && !isAuthUrl && !unauthorizedRedirecting) {
      unauthorizedRedirecting = true;
      clearAuth();
      const returnPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      saveAuthReturnPath(returnPath);
      window.location.href = `/auth/login?from=${encodeURIComponent(returnPath)}`;
    }
    return Promise.reject(error);
  },
);

export interface RequestOptions extends AxiosRequestConfig {
  /** 响应类型；默认 unknown */
  responseType?: AxiosRequestConfig['responseType'];
}

/**
 * 发起请求，返回完整信封。
 * 业务失败（code 非 2xx 或 axios 非 2xx）时抛 BizError。
 */
export async function request<T = unknown>(
  url: string,
  options: RequestOptions = {},
): Promise<ApiEnvelope<T>> {
  try {
    const response = await instance.request<ApiEnvelope<T>>({
      url,
      ...options,
    });
    const body = response.data;
    // 信封业务码非 2xx 也视为失败
    if (body && typeof body.code === 'number' && (body.code < 200 || body.code >= 300)) {
      throw new BizError(body.message || '请求失败', body.code, response.status, body.data);
    }
    return body;
  } catch (e) {
    if (e instanceof BizError) throw e;
    const axiosErr = e as AxiosError<ApiEnvelope>;
    const data = axiosErr.response?.data;
    const message =
      (data && typeof data.message === 'string' && data.message) ||
      axiosErr.message ||
      '请求失败';
    throw new BizError(message, data?.code, axiosErr.response?.status, data?.data);
  }
}

export default instance;

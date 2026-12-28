import { getAccessToken, getCurrentApiBaseUrl } from './auth';
import { apiRequest } from './apiTransport';
import { getRequestBaseUrl } from './environment';

const prefix = '/api/v1/business/nari-logistics';

export class ApiRequestError extends Error {
  constructor(message: string, public readonly statusCode: number, public readonly data?: unknown,
    public readonly traceId?: string, public readonly responseBody?: unknown) { super(message); }
}

interface RequestOptions {
  requireHttp200?: boolean;
  validateData?: (data: unknown) => boolean;
}

export function request<T>(path: string, method: 'GET' | 'POST', data: Record<string, unknown>, options?: RequestOptions): Promise<T>;
export function request<T>(path: string, method: 'GET' | 'POST', data: Record<string, unknown>, options: { acceptEmptyOk: true }): Promise<T | null>;
export async function request<T>(path: string, method: 'GET' | 'POST', data: Record<string, unknown>, options?: RequestOptions & { acceptEmptyOk?: true }): Promise<T | null> {
  const token = getAccessToken();
  if (!token) throw new Error('登录已失效，请重新登录');
  const baseUrl = getRequestBaseUrl(getCurrentApiBaseUrl());
  return new Promise((resolve, reject) => {
    apiRequest({
      url: baseUrl + (path.startsWith('/api/v1/') ? path : prefix + path),
      method, data,
      header: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      timeout: 15000,
      success(response) {
        const body = response.data as { code?: number; message?: string; traceId?: string; data?: T } | null;
        const ok = options?.requireHttp200 ? response.statusCode === 200 : response.statusCode >= 200 && response.statusCode < 300;
        if (ok && body?.code === 0 && (options?.validateData ? options.validateData(body.data)
          : body.data != null || (options?.acceptEmptyOk && body.message === 'ok'))) {
          resolve(body.data ?? null);
        } else {
          reject(new ApiRequestError(body?.message || (response.statusCode === 401 ? '登录已失效，请重新登录' : '请求失败，请稍后重试'),
            response.statusCode, body?.data, body?.traceId, response.data));
        }
      },
      fail: () => reject(new Error(options?.requireHttp200 ? '网络异常，未能确认处理结果' : '网络异常，未能确认处理结果，请核实后重试'))
    });
  });
}

export function requestId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  // App WebViews may not expose Web Crypto; this ID is for request correlation, not authentication.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const value = Math.floor(Math.random() * 16);
    return (c === 'x' ? value : (value & 3) | 8).toString(16);
  });
}

import type { AxiosInstance } from 'axios';
import type { Caller, CallerConfig } from '../types';

/** Axios headers as a plain object with lower-case names and string values. */
function plainHeaders(headers: unknown): Record<string, string> | undefined {
  if (headers == null || typeof headers !== 'object') return undefined;
  const withJson = headers as { toJSON?: () => Record<string, unknown> };
  const source = typeof withJson.toJSON === 'function' ? withJson.toJSON() : (headers as Record<string, unknown>);
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value == null) continue;
    out[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return out;
}

/**
 * Wraps an AxiosInstance as a Caller.
 * Called internally when the user provides `axios` in the resource config.
 * Also exported for users who want to configure the caller explicitly.
 * Answers the data, the status and the headers.
 */
export function createAxiosCaller(axios: AxiosInstance): Caller {
  return async (config: CallerConfig) => {
    const response = await axios({
      method: config.method,
      url: config.url,
      headers: config.headers,
      params: config.params,
      data: config.data,
      signal: config.signal,
      // Only when set: axios treats an explicit `validateStatus: undefined`
      // as "every status resolves".
      ...(config.responseType ? { responseType: config.responseType } : {}),
      ...(config.validateStatus ? { validateStatus: config.validateStatus } : {}),
    });
    return { data: response.data, status: response.status, headers: plainHeaders(response.headers) };
  };
}

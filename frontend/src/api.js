// The routing API. The website needs no key.
const TIMEOUT_MS = 10_000;

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status; // 0: the server was not reached
  }
}

export function createApi() {
  return async function api(method, path, body) {
    const headers = body ? { 'Content-Type': 'application/json' } : {};
    let response;
    let payload;
    try {
      response = await fetch(`/v1/nav${path}`, {
        method,
        headers,
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      payload = await response.json();
    } catch {
      throw new ApiError('Cannot reach the server.', response?.status ?? 0);
    }
    if (!response.ok) {
      throw new ApiError(payload?.error?.message ?? 'The request failed.', response.status);
    }
    return payload.data;
  };
}

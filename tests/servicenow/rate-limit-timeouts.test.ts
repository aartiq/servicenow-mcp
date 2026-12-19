/**
 * M3: Retry-After on 429/503 is honoured, and every outbound call has a deadline
 * (OAuth token, attachment download and upload, and a body that stalls after the headers).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ServiceNowClient, parseRetryAfter } from '../../src/servicenow/client.js';

function res(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
/** A fetch that never answers until its signal aborts. */
const hang = (_url: unknown, init: any) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); (globalThis as any).fetch = fetchMock; process.env.NOWAIKIT_SKIP_MANDATORY_CHECK = 'true'; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); delete process.env.NOWAIKIT_SKIP_MANDATORY_CHECK; });

const basic = (extra: Record<string, unknown> = {}) =>
  new ServiceNowClient({ instanceUrl: 'https://x.service-now.com', authMethod: 'basic', basic: { username: 'a', password: 'b' }, retryDelayMs: 1000, ...extra });

describe('parseRetryAfter', () => {
  it('reads delta-seconds and HTTP dates', () => {
    expect(parseRetryAfter('7')).toBe(7000);
    expect(parseRetryAfter(' 0 ')).toBe(0);
    const now = Date.parse('2026-12-19T10:00:00Z');
    expect(parseRetryAfter('Sat, 19 Dec 2026 10:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfter('Sat, 19 Dec 2026 09:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

describe('429 handling', () => {
  it('waits at least as long as Retry-After before the next attempt', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(res(429, { error: { message: 'Rate limit exceeded' } }, { 'retry-after': '7' }))
      .mockResolvedValue(res(200, { result: [{ number: 'INC1' }] }));
    const pending = basic({ maxRetries: 3 }).queryRecords({ table: 'incident' });
    await vi.advanceTimersByTimeAsync(6900); // backoff alone would have retried after 1s
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400); // 7s plus jitter (at most 250ms)
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(pending).resolves.toMatchObject({ count: 1 });
  });

  it('reports RATE_LIMITED, with the pause the instance asked for, once retries run out', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => res(429, { error: { message: 'Rate limit exceeded' } }, { 'retry-after': '2' }));
    const pending = basic({ maxRetries: 2 }).queryRecords({ table: 'incident' }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(20_000);
    const err: any = await pending;
    expect(err.code).toBe('RATE_LIMITED');
    expect(err.message).toMatch(/asked for a 2s pause \(Retry-After\)/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not hit the instance again inside a Retry-After window longer than it is willing to wait', async () => {
    fetchMock.mockResolvedValue(res(429, { error: { message: 'Rate limit exceeded' } }, { 'retry-after': '3600' }));
    const err: any = await basic({ maxRetries: 3 }).queryRecords({ table: 'incident' }).catch((e) => e);
    expect(err.code).toBe('RATE_LIMITED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a rate-limited write is replayed after the pause (the instance did not process it)', async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce(res(429, { error: { message: 'Rate limit exceeded' } }, { 'retry-after': '3' }))
      .mockResolvedValue(res(201, { result: { sys_id: 'a'.repeat(32) } }));
    const pending = basic({ maxRetries: 3 }).createRecord('incident', { short_description: 'x' });
    await vi.advanceTimersByTimeAsync(2900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toMatchObject({ sys_id: 'a'.repeat(32) });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('timeouts', () => {
  it('the OAuth token request has a deadline', async () => {
    fetchMock.mockImplementation(hang);
    const client = new ServiceNowClient({
      instanceUrl: 'https://x.service-now.com', authMethod: 'oauth', requestTimeoutMs: 40, maxRetries: 0,
      oauth: { clientId: 'id', clientSecret: 'secret', username: 'u', password: 'p' },
    });
    const started = Date.now();
    const err: any = await client.queryRecords({ table: 'incident' }).catch((e) => e);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(err.code).toBe('REQUEST_TIMEOUT');
    expect(err.message).toMatch(/No response within/);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/oauth_token.do');
  });

  it('the per-user token refresh has a deadline', async () => {
    fetchMock.mockImplementation(hang);
    const client = new ServiceNowClient({
      instanceUrl: 'https://x.service-now.com', authMethod: 'oauth', authMode: 'per-user', requestTimeoutMs: 40, maxRetries: 0,
      perUserBearerToken: 'old', perUserRefreshToken: 'refresh', perUserTokenExpiry: Date.now() - 1000,
      oauth: { clientId: 'id' },
    });
    const err: any = await client.queryRecords({ table: 'incident' }).catch((e) => e);
    expect(err.code).toBe('REQUEST_TIMEOUT');
  });

  it('attachment download and upload have deadlines', async () => {
    fetchMock.mockImplementation(hang);
    const client = basic({ requestTimeoutMs: 40, writeTimeoutMs: 60, maxRetries: 0 });
    const read: any = await client.readAttachment('a'.repeat(32)).catch((e) => e);
    expect(read.code).toBe('REQUEST_TIMEOUT');
    const upload: any = await client.uploadAttachment('incident', 'a'.repeat(32), 'a.txt', 'text/plain', 'eA==').catch((e) => e);
    expect(upload.code).toBe('REQUEST_TIMEOUT');
  });

  it('a body that stalls after the headers arrive is still cut off', async () => {
    fetchMock.mockImplementation(async (_url: unknown, init: any) => ({
      ok: true, status: 200, statusText: 'OK', headers: new Headers(),
      text: () => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
    }));
    const started = Date.now();
    const err: any = await basic({ requestTimeoutMs: 40, maxRetries: 0 }).queryRecords({ table: 'incident' }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

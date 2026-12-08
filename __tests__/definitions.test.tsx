import React from 'react';
import { QueryClient, QueryClientProvider, isCancelledError } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { AxiosInstance } from 'axios';
import { action, createResource, query } from '../src';
import type { Caller } from '../src';

type Host = { id: string; name: string };
type Check = { ok: boolean; detail: string };
type HistoryParams = { id: string; until?: number };
type History = { events: string[] };

function makeMockAxios(handler: (config: any) => any = () => undefined): jest.Mock & AxiosInstance {
  const fn = jest.fn().mockImplementation(async (config) => {
    const answer = handler(config);
    return answer && typeof answer === 'object' && 'status' in answer ? answer : { data: answer, status: 200, headers: {} };
  });
  return fn as any;
}

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

function wrapperFor(queryClient: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

// -- Typed actions --------------------------------------------------

describe('action<V, R>()', () => {
  it('sends the variables through path and prepare, and answers the result as is', async () => {
    const axios = makeMockAxios(() => ({ ok: true, detail: 'reached' }));
    const hosts = createResource<Host>()({
      name: 'hosts', route: '/hosts', axios,
      customActions: {
        test: action<{ id: string }, Check>({
          method: 'post', path: ({ id }) => `/hosts/${id}/test`, prepare: () => undefined, invalidates: [],
        }),
      },
    });
    const queryClient = makeClient();
    const { result } = renderHook(() => hosts.useTest(), { wrapper: wrapperFor(queryClient) });
    let answer: Check | undefined;
    await act(async () => {
      answer = await result.current.mutateAsync({ id: 'h1' });
    });
    expect(answer).toEqual({ ok: true, detail: 'reached' });
    expect(axios).toHaveBeenCalledWith(expect.objectContaining({ method: 'post', url: '/hosts/h1/test', data: undefined }));
  });

  it('a custom action may take a standard hook name, as in 0.1.x', () => {
    const axios = makeMockAxios();
    const withoutList = createResource<Host>()({
      name: 'hosts', route: '/hosts', axios,
      customActions: { list: { method: 'post', path: '/x' } },
    });
    expect(typeof withoutList.useList).toBe('function');
    expect(() => createResource<Host>()({
      name: 'hosts', route: '/hosts', axios,
      actions: { getList: true },
      customActions: { list: { method: 'post', path: '/x' } },
    })).not.toThrow();
  });

  it('a named read never takes a hook name the resource generates', () => {
    const axios = makeMockAxios();
    expect(() => createResource<Host>()({
      name: 'hosts', route: '/hosts', axios,
      actions: { getList: true },
      queries: { list: { path: '/y' } },
    })).toThrow(/second useList/);
    expect(() => createResource<Host>()({
      name: 'hosts', route: '/hosts', axios,
      customActions: { scan: { method: 'post', path: '/x' } },
      queries: { scan: { path: '/y' } },
    })).toThrow(/second useScan/);
    expect(() => createResource<Host>()({
      name: 'hosts', route: '/hosts', axios,
      queries: { list: { path: '/y' } },
    })).not.toThrow();  // no getList: useList isn't generated
  });
});

// -- Named reads ----------------------------------------------------

describe('named reads', () => {
  const makeSessions = (axios: AxiosInstance) => createResource<Host>()({
    name: 'sessions', route: '/sessions', axios,
    queries: {
      history: query<HistoryParams, History>({
        path: ({ id }) => `/sessions/${id}/history`,
        params: ({ until }) => ({ until }),
        key: (p) => ['sessions', p.id, 'history', p],
        staleTime: Infinity,
      }),
      terminals: query<{ ids: string[] }, string[]>({ method: 'post', path: '/terminals/list' }),
      files: query<{ path: string }, string[]>({ path: '/files' }),
    },
  });

  it('reads with its key, its params and the signal of Query', async () => {
    const axios = makeMockAxios(() => ({ events: ['a'] }));
    const sessions = makeSessions(axios);
    const queryClient = makeClient();
    const { result } = renderHook(() => sessions.useHistory({ id: 's1', until: 5 }), { wrapper: wrapperFor(queryClient) });
    await waitFor(() => expect(result.current.data).toEqual({ events: ['a'] }));
    const config = axios.mock.calls[0][0];
    expect(config).toMatchObject({ method: 'get', url: '/sessions/s1/history', params: { until: 5 } });
    expect(config.signal).toBeInstanceOf(AbortSignal);
    expect(queryClient.getQueryData(['sessions', 's1', 'history', { id: 's1', until: 5 }])).toEqual({ events: ['a'] });
    expect(sessions.keys.query('history', { id: 's1', until: 5 })).toEqual(['sessions', 's1', 'history', { id: 's1', until: 5 }]);
  });

  it('sends the params as the query string of a GET and the body of a POST by default', async () => {
    const axios = makeMockAxios(() => []);
    const sessions = makeSessions(axios);
    await sessions.request.files({ path: '/tmp' });
    await sessions.request.terminals({ ids: ['t1'] });
    expect(axios.mock.calls[0][0]).toMatchObject({ method: 'get', url: '/files', params: { path: '/tmp' }, data: undefined });
    expect(axios.mock.calls[1][0]).toMatchObject({ method: 'post', url: '/terminals/list', params: undefined, data: { ids: ['t1'] } });
    expect(sessions.keys.query('files', { path: '/tmp' })).toEqual(['sessions', 'files', { path: '/tmp' }]);
  });

  it('fetch shares the hook\'s cache entry', async () => {
    const axios = makeMockAxios(() => ({ events: ['a'] }));
    const sessions = makeSessions(axios);
    const queryClient = makeClient();
    await sessions.fetch.history(queryClient, { id: 's1' });
    const { result } = renderHook(() => sessions.useHistory({ id: 's1' }), { wrapper: wrapperFor(queryClient) });
    expect(result.current.data).toEqual({ events: ['a'] });
    expect(axios).toHaveBeenCalledTimes(1);  // staleTime: Infinity, so the hook reads the fetched entry
  });

  it('an aborted fetch rejects with Query\'s cancel error, and an aborted request with the caller\'s', async () => {
    const pending: Caller = ({ signal }) => new Promise((_, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('aborted by the caller')));
    });
    const sessions = createResource<Host>()({
      name: 'sessions', route: '/sessions', caller: pending,
      queries: { history: query<HistoryParams, History>({ path: ({ id }) => `/sessions/${id}/history` }) },
    });
    const queryClient = makeClient();
    const fetching = new AbortController();
    const fetched = sessions.fetch.history(queryClient, { id: 's1' }, { signal: fetching.signal });
    fetching.abort();
    expect(isCancelledError(await fetched.catch((e: unknown) => e))).toBe(true);

    const requesting = new AbortController();
    const requested = sessions.request.history({ id: 's1' }, { signal: requesting.signal });
    requesting.abort();
    await expect(requested).rejects.toThrow('aborted by the caller');
  });
});

// -- run, request: the same definition outside components -----------

describe('run and request', () => {
  const counted = () => {
    const calls = { onMutate: 0, onSuccess: 0, onError: 0, onSettled: 0, resourceOnError: 0 };
    return {
      calls,
      callbacks: {
        onMutate: () => { calls.onMutate += 1; },
        onSuccess: () => { calls.onSuccess += 1; },
        onError: () => { calls.onError += 1; },
        onSettled: () => { calls.onSettled += 1; },
      },
      resourceOnError: () => { calls.resourceOnError += 1; },
    };
  };

  const makeHosts = (axios: AxiosInstance, count: ReturnType<typeof counted>) => createResource<Host>()({
    name: 'hosts', route: '/hosts', axios, onError: count.resourceOnError,
    actions: { getList: true },
    customActions: {
      approve: action<{ id: string }, Host>({
        method: 'post', path: ({ id }) => `/hosts/${id}/approve`, invalidates: ['list'], ...count.callbacks,
      }),
    },
  });

  it.each(['succeeds', 'fails'])('the hook and run fire the same callbacks the same number of times when it %s', async (outcome) => {
    const axios = makeMockAxios((config) => {
      if (outcome === 'fails' && config.method === 'post') throw new Error('refused');
      return config.method === 'get' ? [] : { id: 'h1', name: 'one' };
    });
    const viaHook = counted();
    const viaRun = counted();
    const hookClient = makeClient();
    const runClient = makeClient();
    const hooked = makeHosts(axios, viaHook);
    const ran = makeHosts(axios, viaRun);
    const hookInvalidate = jest.spyOn(hookClient, 'invalidateQueries');
    const runInvalidate = jest.spyOn(runClient, 'invalidateQueries');

    const { result } = renderHook(() => hooked.useApprove(), { wrapper: wrapperFor(hookClient) });
    await act(async () => {
      await result.current.mutateAsync({ id: 'h1' }).catch(() => undefined);
    });
    await ran.run.approve(runClient, { id: 'h1' }).catch(() => undefined);

    expect(viaRun.calls).toEqual(viaHook.calls);
    expect(viaHook.calls.onMutate).toBe(1);
    expect(viaHook.calls.onSettled).toBe(1);
    expect(runInvalidate.mock.calls).toEqual(hookInvalidate.mock.calls);
    expect(hookInvalidate).toHaveBeenCalledTimes(outcome === 'succeeds' ? 1 : 0);
  });

  it('run answers the result and rejects with the error', async () => {
    const axios = makeMockAxios(() => ({ id: 'h1', name: 'one' }));
    const hosts = makeHosts(axios, counted());
    await expect(hosts.run.approve(makeClient(), { id: 'h1' })).resolves.toEqual({ id: 'h1', name: 'one' });
    axios.mockRejectedValueOnce(new Error('refused'));
    await expect(hosts.run.approve(makeClient(), { id: 'h1' })).rejects.toThrow('refused');
  });

  it('request touches neither cache and fires no callback', async () => {
    const axios = makeMockAxios(() => ({ id: 'h1', name: 'one' }));
    const count = counted();
    const hosts = makeHosts(axios, count);
    const queryClient = makeClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    await expect(hosts.request.approve({ id: 'h1' })).resolves.toEqual({ id: 'h1', name: 'one' });
    expect(count.calls).toEqual({ onMutate: 0, onSuccess: 0, onError: 0, onSettled: 0, resourceOnError: 0 });
    expect(invalidate).not.toHaveBeenCalled();
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it('run leaves no mutation behind once it settled', async () => {
    const axios = makeMockAxios(() => ({ id: 'h1', name: 'one' }));
    const hosts = makeHosts(axios, counted());
    const queryClient = new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } });
    await hosts.run.approve(queryClient, { id: 'h1' });
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });
});

// -- Response metadata ------------------------------------------------

describe("response: 'full'", () => {
  it('answers data, status and lower-case headers, sending headers from the variables', async () => {
    const axios = makeMockAxios(() => ({
      data: null, status: 304, headers: { ETag: '"v2"', 'Content-Type': 'text/plain' },
    }));
    const files = createResource<Host>()({
      name: 'files', route: '/files', axios,
      queries: {
        content: query<{ path: string; etag?: string }, string>({
          path: '/files/content',
          params: ({ path }) => ({ path }),
          headers: ({ etag }): Record<string, string> => (etag ? { 'If-None-Match': etag } : {}),
          responseType: 'text',
          validateStatus: (status) => status === 200 || status === 304,
          response: 'full',
        }),
      },
    });
    const answer = await files.request.content({ path: 'a.txt', etag: '"v1"' });
    expect(answer).toEqual({ data: null, status: 304, headers: { etag: '"v2"', 'content-type': 'text/plain' } });
    const config = axios.mock.calls[0][0];
    expect(config).toMatchObject({ headers: { 'If-None-Match': '"v1"' }, params: { path: 'a.txt' }, responseType: 'text' });
    expect(config.validateStatus(304)).toBe(true);
    expect(config.validateStatus(500)).toBe(false);
  });

  it('the axios caller passes no responseType or validateStatus when none is set', async () => {
    const axios = makeMockAxios(() => []);
    const files = createResource<Host>()({ name: 'files', route: '/files', axios, queries: { all: { path: '/files' } } });
    await files.request.all(undefined);
    expect(axios.mock.calls[0][0]).not.toHaveProperty('validateStatus');
    expect(axios.mock.calls[0][0]).not.toHaveProperty('responseType');
  });

  it('rejects with a configuration error when the caller reports no status', async () => {
    const dataOnly: Caller = async () => ({ data: 'text' });
    const files = createResource<Host>()({
      name: 'files', route: '/files', caller: dataOnly,
      customActions: { save: action<{ text: string }, Host>({ method: 'put', path: '/files', response: 'full' }) },
      queries: { content: query<{ path: string }, string>({ path: '/files/content' }) },
    });
    await expect(files.request.save({ text: 'x' })).rejects.toThrow(/files\.save asks for response: 'full'/);
    await expect(files.request.content({ path: 'a' })).resolves.toBe('text');  // no metadata asked: works
  });
});

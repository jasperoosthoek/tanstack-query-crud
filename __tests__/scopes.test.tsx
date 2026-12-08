import React, { useState } from 'react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { AxiosInstance } from 'axios';
import {
  ResourceScopeProvider,
  action,
  createResource,
  getListCache,
  invalidateList,
  query,
  scopedFilters,
  setListCache,
  useResourceUtils,
} from '../src';
import type { ResourceScope } from '../src';

type Task = { id: number; title: string; owner?: string };

function makeMockAxios(handler: (config: any) => any): jest.Mock & AxiosInstance {
  return jest.fn().mockImplementation(async (config) => ({ data: handler(config), status: 200, headers: {} })) as any;
}

const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

function scopedWrapper(queryClient: QueryClient, scope: ResourceScope | undefined) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ResourceScopeProvider scope={scope}>{children}</ResourceScopeProvider>
    </QueryClientProvider>
  );
}

const makeTasks = (axios: AxiosInstance) => createResource<Task>()({
  name: 'tasks', route: '/tasks', axios,
  actions: { getList: true, get: true, getSingle: true, create: true, update: true, delete: true },
  customActions: {
    archive: action<{ id: number }, Task>({ method: 'post', path: ({ id }) => `/tasks/${id}/archive`, invalidates: ['list'] }),
  },
  queries: { search: query<{ text: string }, Task[]>({ path: '/tasks/search' }) },
});

/** A backend whose answers carry the user it was asked as (the `X-User` header stands for a session cookie). */
const perUser = () => makeMockAxios((config) => {
  if (config.method === 'get') return [{ id: 1, title: 'listed' }];
  return { id: 1, title: 'answered' };
});

// -- Keys --------------------------------------------------------------

describe('scoped keys', () => {
  it('without a scope, keys are exactly the unscoped ones', () => {
    const tasks = makeTasks(perUser());
    expect(tasks.keys.all()).toEqual(['tasks']);
    expect(tasks.keys.list()).toEqual(['tasks', 'list', {}]);
    expect(tasks.keys.list({ done: true })).toEqual(['tasks', 'list', { done: true }]);
    expect(tasks.keys.detail(4)).toEqual(['tasks', 'detail', 4]);
    expect(tasks.keys.single()).toEqual(['tasks', 'single']);
    expect(tasks.keys.query('search', { text: 'a' })).toEqual(['tasks', 'search', { text: 'a' }]);
  });

  it('with a scope, every key is prefixed by it', () => {
    const tasks = makeTasks(perUser());
    expect(tasks.keys.all('alice')).toEqual([{ scope: 'alice' }, 'tasks']);
    expect(tasks.keys.list(undefined, 'alice')).toEqual([{ scope: 'alice' }, 'tasks', 'list', {}]);
    expect(tasks.keys.detail(4, 'alice')).toEqual([{ scope: 'alice' }, 'tasks', 'detail', 4]);
    expect(tasks.keys.single({ tenant: 7 })).toEqual([{ scope: { tenant: 7 } }, 'tasks', 'single']);
    expect(tasks.keys.query('search', { text: 'a' }, 'alice')).toEqual([{ scope: 'alice' }, 'tasks', 'search', { text: 'a' }]);
  });

  it('list keys apply the pagination defaults as useList does', () => {
    const paged = createResource<Task>()({
      name: 'paged', route: '/paged', axios: perUser(),
      actions: { getList: { pagination: { defaultLimit: 10, extractItems: (r) => r.results, extractMeta: (r) => ({ count: r.count }) } } },
    });
    expect(paged.keys.list()).toEqual(['paged', 'list', { offset: 0, limit: 10 }]);
  });
});

// -- Two scopes in one client -----------------------------------------

describe('two scopes in one client', () => {
  it('hooks under two providers keep separate entries', async () => {
    const axios = perUser();
    const tasks = makeTasks(axios);
    const queryClient = makeClient();
    const alice = renderHook(() => tasks.useList(), { wrapper: scopedWrapper(queryClient, 'alice') });
    const bob = renderHook(() => tasks.useList(), { wrapper: scopedWrapper(queryClient, 'bob') });
    await waitFor(() => expect(alice.result.current.data).toBeDefined());
    await waitFor(() => expect(bob.result.current.data).toBeDefined());
    expect(axios).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(tasks.keys.list(undefined, 'alice'))).toEqual([{ id: 1, title: 'listed' }]);
    expect(queryClient.getQueryData(tasks.keys.list(undefined, 'bob'))).toEqual([{ id: 1, title: 'listed' }]);
    expect(queryClient.getQueryData(tasks.keys.list())).toBeUndefined();
  });

  it('a mutation hook updates and invalidates only its own scope', async () => {
    const tasks = makeTasks(perUser());
    const queryClient = makeClient();
    queryClient.setQueryData(tasks.keys.list(undefined, 'alice'), [{ id: 1, title: 'old' }]);
    queryClient.setQueryData(tasks.keys.list(undefined, 'bob'), [{ id: 1, title: 'old' }]);
    queryClient.setQueryData(tasks.keys.list(), [{ id: 1, title: 'old' }]);
    const { result } = renderHook(() => tasks.useUpdate(), { wrapper: scopedWrapper(queryClient, 'alice') });
    await act(async () => {
      await result.current.mutateAsync({ id: 1, title: 'answered' });
    });
    expect(queryClient.getQueryData(tasks.keys.list(undefined, 'alice'))).toEqual([{ id: 1, title: 'answered' }]);
    expect(queryClient.getQueryData(tasks.keys.detail(1, 'alice'))).toEqual({ id: 1, title: 'answered' });
    expect(queryClient.getQueryData(tasks.keys.list(undefined, 'bob'))).toEqual([{ id: 1, title: 'old' }]);
    expect(queryClient.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'old' }]);
    expect(queryClient.getQueryData(tasks.keys.detail(1, 'bob'))).toBeUndefined();
  });

  it('run and fetch for scope A never read, write or refetch scope B\'s keys', async () => {
    const axios = perUser();
    const tasks = makeTasks(axios);
    const queryClient = makeClient();
    queryClient.setQueryData(tasks.keys.list(undefined, 'bob'), [{ id: 1, title: 'bob' }]);
    queryClient.setQueryData(tasks.keys.query('search', { text: 'a' }, 'bob'), [{ id: 9, title: 'bob' }]);
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

    await tasks.run.archive(queryClient, { id: 1 }, { scope: 'alice' });
    expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: [{ scope: 'alice' }, 'tasks', 'list'] }));
    expect(queryClient.getQueryState(tasks.keys.list(undefined, 'bob'))?.isInvalidated).toBe(false);

    const found = await tasks.fetch.search(queryClient, { text: 'a' }, { scope: 'alice' });
    expect(found).toEqual([{ id: 1, title: 'listed' }]);
    expect(queryClient.getQueryData(tasks.keys.query('search', { text: 'a' }, 'bob'))).toEqual([{ id: 9, title: 'bob' }]);
  });

  it('the unscoped invalidation of 0.1.x never reaches a scoped entry', () => {
    const tasks = makeTasks(perUser());
    const queryClient = makeClient();
    queryClient.setQueryData(tasks.keys.list(undefined, 'alice'), []);
    queryClient.setQueryData(tasks.keys.list(), []);
    invalidateList(queryClient, 'tasks');
    expect(queryClient.getQueryState(tasks.keys.list())?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(tasks.keys.list(undefined, 'alice'))?.isInvalidated).toBe(false);
  });

  it('an object scope never reaches a scope that merely contains it', async () => {
    const tasks = makeTasks(perUser());
    const queryClient = makeClient();
    const tenant = { tenant: 7 };
    const bob = { tenant: 7, user: 'bob' };
    queryClient.setQueryData(tasks.keys.list(undefined, tenant), [{ id: 1, title: 'old' }]);
    queryClient.setQueryData(tasks.keys.list(undefined, bob), [{ id: 1, title: 'old' }]);
    const { result } = renderHook(() => tasks.useUpdate(), { wrapper: scopedWrapper(queryClient, tenant) });
    await act(async () => {
      await result.current.mutateAsync({ id: 1, title: 'answered' });
    });
    expect(queryClient.getQueryData(tasks.keys.list(undefined, tenant))).toEqual([{ id: 1, title: 'answered' }]);
    expect(queryClient.getQueryData(tasks.keys.list(undefined, bob))).toEqual([{ id: 1, title: 'old' }]);

    invalidateList(queryClient, 'tasks', tenant);
    await tasks.run.archive(queryClient, { id: 1 }, { scope: tenant });
    expect(queryClient.getQueryState(tasks.keys.list(undefined, tenant))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(tasks.keys.list(undefined, bob))?.isInvalidated).toBe(false);
  });

  it('scopedFilters selects exactly one scope across resources, for a consumer\'s own cancel or remove', () => {
    const tasks = makeTasks(perUser());
    const queryClient = makeClient();
    const tenant = { tenant: 7 };
    const bob = { tenant: 7, user: 'bob' };
    queryClient.setQueryData(tasks.keys.list(undefined, tenant), []);
    queryClient.setQueryData(tasks.keys.single(tenant), {});
    queryClient.setQueryData(tasks.keys.list(undefined, bob), []);
    queryClient.setQueryData(tasks.keys.list(), []);
    queryClient.removeQueries(scopedFilters([], tenant));
    expect(queryClient.getQueryData(tasks.keys.list(undefined, tenant))).toBeUndefined();
    expect(queryClient.getQueryData(tasks.keys.single(tenant))).toBeUndefined();
    expect(queryClient.getQueryData(tasks.keys.list(undefined, bob))).toEqual([]);
    expect(queryClient.getQueryData(tasks.keys.list())).toEqual([]);
  });

  it('the cache helpers with a scope stay in it, without one stay unscoped', () => {
    const queryClient = makeClient();
    setListCache(queryClient, 'tasks', [{ id: 1 }], undefined, 'alice');
    setListCache(queryClient, 'tasks', [{ id: 2 }]);
    expect(getListCache(queryClient, 'tasks', undefined, 'alice')).toEqual([{ id: 1 }]);
    expect(getListCache(queryClient, 'tasks')).toEqual([{ id: 2 }]);
    expect(getListCache(queryClient, 'tasks', undefined, 'bob')).toBeUndefined();
  });

  it('useResourceUtils binds the provider\'s scope', () => {
    const tasks = makeTasks(perUser());
    const queryClient = makeClient();
    const { result } = renderHook(() => useResourceUtils<Task>(tasks), { wrapper: scopedWrapper(queryClient, 'alice') });
    act(() => result.current.setListCache([{ id: 3, title: 'mine' }]));
    expect(queryClient.getQueryData(tasks.keys.list(undefined, 'alice'))).toEqual([{ id: 3, title: 'mine' }]);
    expect(queryClient.getQueryData(tasks.keys.list())).toBeUndefined();
  });
});

// -- Scope change -------------------------------------------------------

describe('a scope change', () => {
  type Flow = 'settles' | 'retries' | 'starts paused';

  /** Starts an update under `from`, switches the provider to 'bob' while it is pending, then lets it finish. */
  async function updateAcrossSwitch(flow: Flow, from: string | undefined) {
    const requests: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
    const axios = jest.fn().mockImplementation(() => new Promise((resolve, reject) => {
      requests.push({ resolve, reject });
    })) as unknown as jest.Mock & AxiosInstance;
    const tasks = createResource<Task>()({
      name: 'tasks', route: '/tasks', axios,
      actions: { getList: true, update: true },
      mutationOptions: { retry: 1, retryDelay: 0 },
    });
    const queryClient = new QueryClient();
    queryClient.setQueryData(tasks.keys.list(undefined, from), [{ id: 1, title: 'old' }]);
    queryClient.setQueryData(tasks.keys.list(undefined, 'bob'), [{ id: 1, title: 'old' }]);

    let switchTo: (scope: string) => void = () => undefined;
    const wrapper = ({ children }: { children: React.ReactNode }) => {
      const [scope, setScope] = useState<string | undefined>(from);
      switchTo = setScope;
      return (
        <QueryClientProvider client={queryClient}>
          <ResourceScopeProvider scope={scope}>{children}</ResourceScopeProvider>
        </QueryClientProvider>
      );
    };
    const { result } = renderHook(() => tasks.useUpdate(), { wrapper });
    const answer = { data: { id: 1, title: 'new' }, status: 200, headers: {} };
    let settled: Promise<unknown> = Promise.resolve();
    if (flow === 'starts paused') onlineManager.setOnline(false);
    try {
      act(() => {
        settled = result.current.mutateAsync({ id: 1, title: 'new' });
      });
      if (flow !== 'starts paused') await waitFor(() => expect(requests).toHaveLength(1));  // in flight
      act(() => switchTo('bob'));
      if (flow === 'starts paused') {
        expect(axios).not.toHaveBeenCalled();
        act(() => onlineManager.setOnline(true));
        await waitFor(() => expect(requests).toHaveLength(1));
      }
      if (flow === 'retries') {
        act(() => requests[0].reject(new Error('first attempt failed')));
        await waitFor(() => expect(requests).toHaveLength(2));
      }
      await act(async () => {
        requests[requests.length - 1].resolve(answer);
        await settled;
      });
    } finally {
      onlineManager.setOnline(true);
    }
    return {
      from: queryClient.getQueryData(tasks.keys.list(undefined, from)),
      bob: queryClient.getQueryData(tasks.keys.list(undefined, 'bob')),
    };
  }

  it.each<[Flow, string | undefined]>([
    ['settles', 'alice'],
    ['retries', 'alice'],
    ['starts paused', 'alice'],
    ['settles', undefined],
    ['retries', undefined],
  ])('a mutation that %s after the switch from %s to bob writes its own scope\'s keys only', async (flow, from) => {
    const written = await updateAcrossSwitch(flow, from);
    expect(written.from).toEqual([{ id: 1, title: 'new' }]);
    expect(written.bob).toEqual([{ id: 1, title: 'old' }]);
  });
});

// -- Two clients, no global state -------------------------------------

describe('two QueryClients', () => {
  it('hooks, run and fetch on one never change the other', async () => {
    const tasks = makeTasks(perUser());
    const first = makeClient();
    const second = makeClient();
    second.setQueryData(tasks.keys.list(), [{ id: 1, title: 'second' }]);
    const { result } = renderHook(() => ({ list: tasks.useList(), update: tasks.useUpdate() }), { wrapper: scopedWrapper(first, undefined) });
    await waitFor(() => expect(result.current.list.data).toBeDefined());
    await act(async () => {
      await result.current.update.mutateAsync({ id: 1, title: 'answered' });
    });
    await tasks.run.archive(first, { id: 1 });
    await tasks.fetch.search(first, { text: 'a' });
    expect(second.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'second' }]);
    expect(second.getQueryState(tasks.keys.list())?.isInvalidated).toBe(false);
    expect(second.getQueryCache().getAll()).toHaveLength(1);
  });

  it('creating resources has no side effects: no request and nothing cached', () => {
    const axios = perUser();
    const queryClient = makeClient();
    makeTasks(axios);
    makeTasks(axios);
    expect(axios).not.toHaveBeenCalled();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });
});

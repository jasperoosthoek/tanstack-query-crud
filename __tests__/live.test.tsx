import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { AxiosInstance } from 'axios';
import { ResourceScopeProvider, createResource, scopedFilters } from '../src';
import type { LiveChange, ResourceScope } from '../src';

type Task = { id: number; title: string; done?: boolean };
/** What a consumer's stream sends: a change with an event id, or something else entirely. */
type Message =
  | { kind: 'task'; event: number; task: Task }
  | { kind: 'task_deleted'; event: number; id: number }
  | { kind: 'ping' };

const noHttp = jest.fn().mockImplementation(async () => {
  throw new Error('no request expected');
}) as unknown as AxiosInstance;

const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

const select = (m: Message): LiveChange<Task> | undefined =>
  m.kind === 'task' ? { upsert: m.task } : m.kind === 'task_deleted' ? { remove: m.id } : undefined;

const makeTasks = (live: Record<string, unknown> = {}) => createResource<Task>()({
  name: 'tasks', route: '/tasks', axios: noHttp,
  actions: { getList: true, get: true },
  live: { select, ...live },
});

const changed = (task: Task, event = 1): Message => ({ kind: 'task', event, task });
const deleted = (id: number, event = 1): Message => ({ kind: 'task_deleted', event, id });

const a: Task = { id: 1, title: 'a' };
const b: Task = { id: 2, title: 'b' };

const isInvalidated = (client: QueryClient, key: readonly unknown[]) =>
  client.getQueryState(key)?.isInvalidated ?? false;

// -- Destinations --------------------------------------------------------

describe('live: an unfiltered list and the detail entries', () => {
  it('appends a new entity, replaces one in place, removes one by id', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), [a, b]);
    const binding = tasks.live.bind({ queryClient: client });

    expect(binding.deliver(changed({ id: 3, title: 'c' }))).toBe(true);
    expect(client.getQueryData(tasks.keys.list())).toEqual([a, b, { id: 3, title: 'c' }]);

    binding.deliver(changed({ id: 1, title: 'a2' }));
    expect(client.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'a2' }, b, { id: 3, title: 'c' }]);

    binding.deliver(deleted(2));
    expect(client.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'a2' }, { id: 3, title: 'c' }]);
  });

  it('writes no list that is not there yet', () => {
    const tasks = makeTasks();
    const client = makeClient();
    expect(tasks.live.bind({ queryClient: client }).deliver(changed(a))).toBe(true);
    expect(client.getQueryData(tasks.keys.list())).toBeUndefined();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
  });

  it('replaces and removes a detail entry only if present', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.detail(1), a);
    const binding = tasks.live.bind({ queryClient: client });

    binding.deliver(changed({ id: 1, title: 'a2' }));
    binding.deliver(changed(b));
    expect(client.getQueryData(tasks.keys.detail(1))).toEqual({ id: 1, title: 'a2' });
    expect(client.getQueryData(tasks.keys.detail(2))).toBeUndefined();

    binding.deliver(deleted(1));
    expect(client.getQueryCache().find({ queryKey: tasks.keys.detail(1), exact: true })).toBeUndefined();
  });

  it('writes only the configured destinations', () => {
    const tasks = makeTasks({ destinations: 'list' });
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), [a]);
    client.setQueryData(tasks.keys.detail(1), a);
    tasks.live.bind({ queryClient: client }).deliver(changed({ id: 1, title: 'a2' }));
    expect(client.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'a2' }]);
    expect(client.getQueryData(tasks.keys.detail(1))).toEqual(a);
  });

  it('types the message from select and the context from accept', () => {
    const typed = createResource<Task>()({
      name: 'tasks', route: '/tasks', axios: noHttp,
      actions: { getList: true },
      live: { select, accept: (_change: LiveChange<Task>, context: { mark: number }) => context.mark >= 0 },
    });
    const binding = typed.live.bind({ queryClient: makeClient(), context: () => ({ mark: 0 }) });
    // @ts-expect-error: not a Message
    binding.deliver({ kind: 'other' });
    // @ts-expect-error: not the context accept takes
    typed.live.bind({ queryClient: makeClient(), context: () => ({ epoch: 1 }) });
    // @ts-expect-error: accept needs a context, so bind requires one
    typed.live.bind({ queryClient: makeClient() });
    expect(binding.deliver({ kind: 'ping' })).toBe(false);
  });

  it('context is optional when accept takes none or allows undefined', () => {
    const optional = createResource<Task>()({
      name: 'tasks', route: '/tasks', axios: noHttp,
      actions: { getList: true },
      live: { select, accept: (_change: LiveChange<Task>, context: { mark: number } | undefined) => !context },
    });
    const without = createResource<Task>()({
      name: 'tasks', route: '/tasks', axios: noHttp,
      actions: { getList: true },
      live: { select },
    });
    expect(optional.live.bind({ queryClient: makeClient() }).deliver(changed(a))).toBe(true);
    expect(without.live.bind({ queryClient: makeClient() }).deliver(changed(a))).toBe(true);
  });

  it('a resource without `live` has none', () => {
    const plain = createResource<Task>()({ name: 'tasks', route: '/tasks', axios: noHttp, actions: { getList: true } });
    expect('live' in plain).toBe(false);
  });
});

// -- select and accept ---------------------------------------------------

describe('live: select, then accept, then the write', () => {
  it('a message without a change writes nothing and reports false', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), [a]);
    expect(tasks.live.bind({ queryClient: client }).deliver({ kind: 'ping' })).toBe(false);
    expect(client.getQueryData(tasks.keys.list())).toEqual([a]);
  });

  it('a rejected change writes nothing; accept gets the change, the context at delivery and the message', () => {
    let mark = 5;
    const accept = jest.fn((_change: LiveChange<Task>, context: { mark: number }, message: Message) =>
      message.kind !== 'task' || message.event > context.mark);
    const tasks = makeTasks({ accept });
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), [a]);
    const binding = tasks.live.bind({ queryClient: client, context: () => ({ mark }) });

    expect(binding.deliver(changed({ id: 1, title: 'old' }, 5))).toBe(false);
    expect(client.getQueryData(tasks.keys.list())).toEqual([a]);
    expect(accept).toHaveBeenLastCalledWith({ upsert: { id: 1, title: 'old' } }, { mark: 5 }, changed({ id: 1, title: 'old' }, 5));

    mark = 3;
    expect(binding.deliver(changed({ id: 1, title: 'new' }, 5))).toBe(true);
    expect(client.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'new' }]);
  });

  it('select is not asked for a disposed binding, nor accept', () => {
    const accept = jest.fn(() => true);
    const tasks = makeTasks({ accept });
    const binding = tasks.live.bind({ queryClient: makeClient() });
    binding.dispose();
    expect(binding.deliver(changed(a))).toBe(false);
    expect(accept).not.toHaveBeenCalled();
  });
});

// -- Filtered and paginated lists ------------------------------------------

describe('live: filtered lists', () => {
  it('without matches: invalidated, never written blindly', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list({ done: true }), [a]);
    tasks.live.bind({ queryClient: client }).deliver(changed(b));
    expect(client.getQueryData(tasks.keys.list({ done: true }))).toEqual([a]);
    expect(isInvalidated(client, tasks.keys.list({ done: true }))).toBe(true);
  });

  it('with matches: a matching upsert is written, one that no longer matches leaves', () => {
    const tasks = makeTasks({ matches: (t: Task, p: { done?: boolean }) => !!t.done === !!p.done });
    const client = makeClient();
    const done = tasks.keys.list({ done: true });
    client.setQueryData(done, [{ ...a, done: true }]);
    const binding = tasks.live.bind({ queryClient: client });

    binding.deliver(changed({ ...b, done: false }));
    expect(client.getQueryData(done)).toEqual([{ ...a, done: true }]);
    binding.deliver(changed({ ...b, done: true }));
    expect(client.getQueryData(done)).toEqual([{ ...a, done: true }, { ...b, done: true }]);
    binding.deliver(changed({ ...a, done: false }));
    expect(client.getQueryData(done)).toEqual([{ ...b, done: true }]);
    expect(isInvalidated(client, done)).toBe(false);
  });

  it('updateList keeps an order beyond append', () => {
    const byTitle = (list: Task[], change: LiveChange<Task>) => {
      const rest = list.filter((t) => t.id !== ('remove' in change ? change.remove : change.upsert.id));
      return 'remove' in change ? rest : [...rest, change.upsert].sort((x, y) => x.title.localeCompare(y.title));
    };
    const tasks = makeTasks({ updateList: byTitle });
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), [{ id: 1, title: 'b' }, { id: 2, title: 'd' }]);
    tasks.live.bind({ queryClient: client }).deliver(changed({ id: 3, title: 'c' }));
    expect(client.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'b' }, { id: 3, title: 'c' }, { id: 2, title: 'd' }]);
  });
});

describe('live: paginated lists', () => {
  const pagination = { defaultLimit: 2, extractItems: (r: any) => r.results, extractMeta: (r: any) => ({ count: r.count }) };
  const makePaged = (live: Record<string, unknown> = {}) => createResource<Task>()({
    name: 'tasks', route: '/tasks', axios: noHttp,
    actions: { getList: { pagination } },
    live: { select, matches: () => true, ...live },
  });

  it('invalidated on upsert and removal, even with matches', () => {
    const tasks = makePaged();
    const client = makeClient();
    const page = { results: [a, b], count: 3 };
    client.setQueryData(tasks.keys.list(), page);
    const binding = tasks.live.bind({ queryClient: client });
    binding.deliver(changed({ id: 1, title: 'a2' }));
    expect(client.getQueryData(tasks.keys.list())).toBe(page);
    expect(isInvalidated(client, tasks.keys.list())).toBe(true);
  });

  it('written only through updatePage, which may still invalidate', () => {
    const updatePage = jest.fn((page: any, change: LiveChange<Task>) =>
      'remove' in change ? 'invalidate' : { ...page, results: page.results.map((t: Task) => (t.id === change.upsert.id ? change.upsert : t)) });
    const tasks = makePaged({ updatePage });
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), { results: [a, b], count: 3 });
    const binding = tasks.live.bind({ queryClient: client });

    binding.deliver(changed({ id: 1, title: 'a2' }));
    expect(client.getQueryData(tasks.keys.list())).toEqual({ results: [{ id: 1, title: 'a2' }, b], count: 3 });
    expect(updatePage).toHaveBeenCalledWith({ results: [a, b], count: 3 }, { upsert: { id: 1, title: 'a2' } }, { offset: 0, limit: 2 });
    expect(isInvalidated(client, tasks.keys.list())).toBe(false);

    binding.deliver(deleted(2));
    expect(isInvalidated(client, tasks.keys.list())).toBe(true);
  });
});

// -- Multi-user gates --------------------------------------------------------

describe('live: clients and scopes', () => {
  it('a binding on one client never changes another', () => {
    const tasks = makeTasks();
    const one = makeClient();
    const two = makeClient();
    one.setQueryData(tasks.keys.list(), [a]);
    two.setQueryData(tasks.keys.list(), [a]);
    tasks.live.bind({ queryClient: one }).deliver(changed(b));
    expect(one.getQueryData(tasks.keys.list())).toEqual([a, b]);
    expect(two.getQueryData(tasks.keys.list())).toEqual([a]);
  });

  it("a delivery for one scope writes only that scope's keys, not the unscoped ones", () => {
    const tasks = makeTasks();
    const client = makeClient();
    for (const scope of ['alice', 'bob', undefined]) {
      client.setQueryData(tasks.keys.list(undefined, scope), [a]);
      client.setQueryData(tasks.keys.detail(1, scope), a);
    }
    tasks.live.bind({ queryClient: client, scope: 'alice' }).deliver(changed({ id: 1, title: 'alice' }));
    expect(client.getQueryData(tasks.keys.list(undefined, 'alice'))).toEqual([{ id: 1, title: 'alice' }]);
    expect(client.getQueryData(tasks.keys.detail(1, 'alice'))).toEqual({ id: 1, title: 'alice' });
    for (const scope of ['bob', undefined]) {
      expect(client.getQueryData(tasks.keys.list(undefined, scope))).toEqual([a]);
      expect(client.getQueryData(tasks.keys.detail(1, scope))).toEqual(a);
    }
  });

  it('an unscoped binding writes no scoped keys', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(undefined, 'alice'), [a]);
    tasks.live.bind({ queryClient: client }).deliver(deleted(1));
    expect(client.getQueryData(tasks.keys.list(undefined, 'alice'))).toEqual([a]);
  });

  it('overlapping object scopes: { tenant: 7 } leaves { tenant: 7, user: "bob" } untouched', () => {
    const tasks = makeTasks();
    const client = makeClient();
    const tenant: ResourceScope = { tenant: 7 };
    const bob: ResourceScope = { tenant: 7, user: 'bob' };
    for (const scope of [tenant, bob]) {
      client.setQueryData(tasks.keys.list(undefined, scope), [a]);
      client.setQueryData(tasks.keys.list({ done: true }, scope), [a]);
      client.setQueryData(tasks.keys.detail(1, scope), a);
    }
    const binding = tasks.live.bind({ queryClient: client, scope: tenant });
    binding.deliver(changed({ id: 1, title: 'tenant' }));
    binding.deliver(changed(b));                    // invalidates tenant's filtered list (no matches)

    expect(client.getQueryData(tasks.keys.list(undefined, tenant))).toEqual([{ id: 1, title: 'tenant' }, b]);
    expect(isInvalidated(client, tasks.keys.list({ done: true }, tenant))).toBe(true);
    expect(client.getQueryData(tasks.keys.list(undefined, bob))).toEqual([a]);
    expect(client.getQueryData(tasks.keys.detail(1, bob))).toEqual(a);
    expect(isInvalidated(client, tasks.keys.list({ done: true }, bob))).toBe(false);

    // The consumer's own removal of one scope stays in it too.
    client.removeQueries(scopedFilters([], tenant));
    expect(client.getQueryData(tasks.keys.list(undefined, tenant))).toBeUndefined();
    expect(client.getQueryData(tasks.keys.list(undefined, bob))).toEqual([a]);
  });

  it('scope change: bind A, dispose it, bind B; a late message to A writes nothing, B only B', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(undefined, 'A'), [a]);
    client.setQueryData(tasks.keys.list(undefined, 'B'), [a]);
    const forA = tasks.live.bind({ queryClient: client, scope: 'A' });
    const inFlight = changed({ id: 1, title: 'late' });     // received while A was current, delivered after
    forA.dispose();
    const forB = tasks.live.bind({ queryClient: client, scope: 'B' });

    expect(forA.deliver(inFlight)).toBe(false);
    forB.deliver(changed({ id: 1, title: 'b' }));
    expect(client.getQueryData(tasks.keys.list(undefined, 'A'))).toEqual([a]);
    expect(client.getQueryData(tasks.keys.list(undefined, 'B'))).toEqual([{ id: 1, title: 'b' }]);
  });

  it('binding another scope does not dispose the first: only its own dispose() does', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(undefined, 'A'), [a]);
    const forA = tasks.live.bind({ queryClient: client, scope: 'A' });
    tasks.live.bind({ queryClient: client, scope: 'B' });
    expect(forA.deliver(changed(b))).toBe(true);
    expect(client.getQueryData(tasks.keys.list(undefined, 'A'))).toEqual([a, b]);
  });

  it('a binding disposed by the consumer while accepting (a message in flight) writes nothing', () => {
    let binding: ReturnType<ReturnType<typeof makeTasks>['live']['bind']> | null = null;
    const tasks = makeTasks({ accept: () => { binding?.dispose(); return true; } });
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), [a]);
    binding = tasks.live.bind({ queryClient: client });
    expect(binding.deliver(changed(b))).toBe(false);
    expect(client.getQueryData(tasks.keys.list())).toEqual([a]);
  });

  describe('a binding disposed by a write callback writes nothing after it', () => {
    type Binding = ReturnType<ReturnType<typeof makeTasks>['live']['bind']>;

    it('updateList: neither that list, another list, nor the detail entry', () => {
      let binding: Binding | null = null;
      const updateList = jest.fn((list: Task[], change: LiveChange<Task>) => {
        binding?.dispose();
        return 'upsert' in change ? [...list, change.upsert] : list;
      });
      const tasks = makeTasks({ updateList, matches: () => true });
      const client = makeClient();
      client.setQueryData(tasks.keys.list(), [a]);
      client.setQueryData(tasks.keys.list({ done: true }), [a]);
      client.setQueryData(tasks.keys.detail(2), { id: 2, title: 'old' });
      binding = tasks.live.bind({ queryClient: client });

      expect(binding.deliver(changed(b))).toBe(false);
      expect(updateList).toHaveBeenCalledTimes(1);
      expect(client.getQueryData(tasks.keys.list())).toEqual([a]);
      expect(client.getQueryData(tasks.keys.list({ done: true }))).toEqual([a]);
      expect(client.getQueryData(tasks.keys.detail(2))).toEqual({ id: 2, title: 'old' });
    });

    it('matches: the filtered list is neither written nor invalidated', () => {
      let binding: Binding | null = null;
      const tasks = makeTasks({ matches: () => { binding?.dispose(); return false; } });
      const client = makeClient();
      client.setQueryData(tasks.keys.list({ done: true }), [a]);
      binding = tasks.live.bind({ queryClient: client });
      expect(binding.deliver(changed(a))).toBe(false);
      expect(client.getQueryData(tasks.keys.list({ done: true }))).toEqual([a]);
      expect(isInvalidated(client, tasks.keys.list({ done: true }))).toBe(false);
    });

    it('updatePage: neither its page nor its invalidation', () => {
      let binding: Binding | null = null;
      const pagination = { defaultLimit: 2, extractItems: (r: any) => r.results, extractMeta: (r: any) => ({ count: r.count }) };
      const page = { results: [a], count: 1 };
      for (const answer of [{ results: [b], count: 1 }, 'invalidate']) {
        const tasks = createResource<Task>()({
          name: 'tasks', route: '/tasks', axios: noHttp,
          actions: { getList: { pagination } },
          live: { select, updatePage: () => { binding?.dispose(); return answer; } },
        });
        const client = makeClient();
        client.setQueryData(tasks.keys.list(), page);
        binding = tasks.live.bind({ queryClient: client });
        expect(binding.deliver(changed(b))).toBe(false);
        expect(client.getQueryData(tasks.keys.list())).toBe(page);
        expect(isInvalidated(client, tasks.keys.list())).toBe(false);
      }
    });
  });

  it('two bindings and two hooks on the same resource stay consistent', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(undefined, 'alice'), [a]);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>
        <ResourceScopeProvider scope="alice">{children}</ResourceScopeProvider>
      </QueryClientProvider>
    );
    const first = renderHook(() => tasks.useList(undefined, { enabled: false }), { wrapper });
    const second = renderHook(() => tasks.useList(undefined, { enabled: false }), { wrapper });
    const one = tasks.live.bind({ queryClient: client, scope: 'alice' });
    const two = tasks.live.bind({ queryClient: client, scope: 'alice' });

    act(() => {
      one.deliver(changed(b));
      two.deliver(changed(b));                      // the same change twice: still one entry
      two.deliver(changed({ id: 1, title: 'a2' }));
    });
    const expected = [{ id: 1, title: 'a2' }, b];
    await waitFor(() => expect(first.result.current.data).toEqual(expected));
    expect(second.result.current.data).toEqual(expected);
  });
});

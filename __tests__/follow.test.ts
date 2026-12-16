import { QueryClient, QueryObserver, type QueryKey } from '@tanstack/react-query';
import type { AxiosInstance } from 'axios';
import { createResource, follow, scopedKey, withContext } from '../src';
import type { LiveChange, Reading } from '../src';

type Task = { id: number; title: string; version?: number };
type Message =
  | { kind: 'task.changed'; id: number }
  | { kind: 'resync' }
  | { kind: 'task'; task: Task }
  | { kind: 'ping' };

const noHttp = jest.fn().mockImplementation(async () => {
  throw new Error('no request expected');
}) as unknown as AxiosInstance;

const select = (m: Message): LiveChange<Task> | undefined => (m.kind === 'task' ? { upsert: m.task } : undefined);

const makeTasks = () => createResource<Task>()({
  name: 'tasks', route: '/tasks', axios: noHttp,
  actions: { getList: true, get: true },
  queries: {
    byTitle: { path: '/tasks/by-title' },
    custom: { path: '/custom', key: (params: unknown) => ['elsewhere', params] },
  },
  live: { select },
});
const makeProjects = () => createResource<{ id: number }>()({
  name: 'projects', route: '/projects', axios: noHttp, actions: { getList: true },
});

const read = (m: Message): Reading =>
  m.kind === 'task.changed' ? { invalidate: [['tasks', 'detail', m.id]] }
  : m.kind === 'resync' ? 'resync'
  : undefined;

const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

const invalidated = (client: QueryClient, key: QueryKey) => client.getQueryState(key)?.isInvalidated ?? false;

/** A promise the test resolves by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A queryFn that answers each call with the next deferred, counting calls. */
function controlled<T>() {
  const calls: ReturnType<typeof deferred<T>>[] = [];
  const queryFn = () => {
    const d = deferred<T>();
    calls.push(d);
    return d.promise;
  };
  return { queryFn, calls };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// -- What a refresh covers -------------------------------------------------

describe('follow: what connected() and a resync refresh', () => {
  it('invalidates every key of the given resources, and nothing else', () => {
    const tasks = makeTasks();
    const projects = makeProjects();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    client.setQueryData(tasks.keys.list({ done: true }), []);
    client.setQueryData(tasks.keys.detail(1), { id: 1, title: 'a' });
    client.setQueryData(tasks.keys.query('byTitle', { title: 'a' }), []);
    client.setQueryData(projects.keys.list(), []);
    client.setQueryData(['other'], 1);

    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    follower.connected();

    expect(invalidated(client, tasks.keys.list())).toBe(true);
    expect(invalidated(client, tasks.keys.list({ done: true }))).toBe(true);
    expect(invalidated(client, tasks.keys.detail(1))).toBe(true);
    expect(invalidated(client, tasks.keys.query('byTitle', { title: 'a' }))).toBe(true);
    expect(invalidated(client, projects.keys.list())).toBe(false);
    expect(invalidated(client, ['other'])).toBe(false);
  });

  it('misses a named read with a custom key outside the resource, unless its prefix is given', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(['elsewhere', { a: 1 }], 1);

    follow<Message>({ queryClient: client, resources: [tasks], read }).connected();
    expect(invalidated(client, ['elsewhere', { a: 1 }])).toBe(false);

    follow<Message>({ queryClient: client, resources: [tasks, ['elsewhere']], read }).connected();
    expect(invalidated(client, ['elsewhere', { a: 1 }])).toBe(true);
  });

  it('refreshes the first time and every later time', () => {
    const tasks = makeTasks();
    const client = makeClient();
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    client.setQueryData(tasks.keys.list(), []);
    follower.connected();
    expect(invalidated(client, tasks.keys.list())).toBe(true);

    client.setQueryData(tasks.keys.list(), []);
    expect(invalidated(client, tasks.keys.list())).toBe(false);
    follower.connected();
    expect(invalidated(client, tasks.keys.list())).toBe(true);
  });

  it('a resync refreshes the resources', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    expect(follower.receive({ kind: 'resync' })).toBe(true);
    expect(invalidated(client, tasks.keys.list())).toBe(true);
  });

  it('works in its own scope only', () => {
    const tasks = makeTasks();
    const client = makeClient();
    const mine = { user: 1 };
    client.setQueryData(tasks.keys.list(undefined, mine), []);
    client.setQueryData(tasks.keys.list(undefined, { user: 2 }), []);
    client.setQueryData(tasks.keys.list(undefined, { user: 1, extra: true }), []);
    client.setQueryData(tasks.keys.list(), []);
    client.setQueryData(tasks.keys.detail(5, mine), { id: 5, title: 'e' });
    client.setQueryData(tasks.keys.detail(5), { id: 5, title: 'e' });

    const follower = follow<Message>({ queryClient: client, scope: mine, resources: [tasks], read });
    follower.connected();
    expect(invalidated(client, tasks.keys.list(undefined, mine))).toBe(true);
    expect(invalidated(client, tasks.keys.list(undefined, { user: 2 }))).toBe(false);
    expect(invalidated(client, tasks.keys.list(undefined, { user: 1, extra: true }))).toBe(false);
    expect(invalidated(client, tasks.keys.list())).toBe(false);

    follower.receive({ kind: 'task.changed', id: 5 });
    expect(invalidated(client, scopedKey(['tasks', 'detail', 5], mine))).toBe(true);
    expect(invalidated(client, tasks.keys.detail(5))).toBe(false);
  });
});

// -- Messages --------------------------------------------------------------

describe('follow: receive', () => {
  it('a notice invalidates its keys only', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.detail(1), { id: 1, title: 'a' });
    client.setQueryData(tasks.keys.detail(2), { id: 2, title: 'b' });
    client.setQueryData(tasks.keys.list(), []);
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });

    expect(follower.receive({ kind: 'task.changed', id: 1 })).toBe(true);
    expect(invalidated(client, tasks.keys.detail(1))).toBe(true);
    expect(invalidated(client, tasks.keys.detail(2))).toBe(false);
    expect(invalidated(client, tasks.keys.list())).toBe(false);
  });

  it('a record goes to the live bindings, a notice does not', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), [{ id: 1, title: 'a' }]);
    const follower = follow<Message>({ queryClient: client, resources: [], read, live: [tasks] });

    expect(follower.receive({ kind: 'task', task: { id: 1, title: 'a2' } })).toBe(true);
    expect(client.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'a2' }]);
  });

  it('binds in its own scope and passes the context', () => {
    const accept = jest.fn((_change: unknown, _context: unknown) => true);
    const tasks = createResource<Task>()({
      name: 'tasks', route: '/tasks', axios: noHttp, actions: { getList: true },
      live: { select, accept: (change: LiveChange<Task>, context: { mark: number }) => accept(change, context) },
    });
    const client = makeClient();
    const mine = { user: 1 };
    client.setQueryData(tasks.keys.list(undefined, mine), []);
    client.setQueryData(tasks.keys.list(), []);
    const follower = follow<Message>({
      queryClient: client, scope: mine, resources: [], read,
      live: [withContext(tasks, () => ({ mark: 7 }))],
    });

    follower.receive({ kind: 'task', task: { id: 1, title: 'a' } });
    expect(accept).toHaveBeenCalledWith({ upsert: { id: 1, title: 'a' } }, { mark: 7 });
    expect(client.getQueryData(tasks.keys.list(undefined, mine))).toEqual([{ id: 1, title: 'a' }]);
    expect(client.getQueryData(tasks.keys.list())).toEqual([]);
  });

  it('does not refresh live resources unless they are in resources too', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    follow<Message>({ queryClient: client, resources: [], read, live: [tasks] }).connected();
    expect(invalidated(client, tasks.keys.list())).toBe(false);
    follow<Message>({ queryClient: client, resources: [tasks], read, live: [tasks] }).connected();
    expect(invalidated(client, tasks.keys.list())).toBe(true);
  });

  it("an app's message returns false and touches nothing", () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read, live: [tasks] });
    expect(follower.receive({ kind: 'ping' })).toBe(false);
    expect(invalidated(client, tasks.keys.list())).toBe(false);
  });

  it('works without live', () => {
    const tasks = makeTasks();
    const client = makeClient();
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    expect(follower.receive({ kind: 'task', task: { id: 1, title: 'a' } })).toBe(false);
  });

  it('a throw from read reaches the caller', () => {
    const client = makeClient();
    const follower = follow<Message>({ queryClient: client, resources: [], read: () => { throw new Error('bad'); } });
    expect(() => follower.receive({ kind: 'ping' })).toThrow('bad');
  });
});

describe('follow: dispose', () => {
  it('does nothing afterwards and disposes its bindings', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), [{ id: 1, title: 'a' }]);
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read, live: [tasks] });
    follower.dispose();

    follower.connected();
    expect(invalidated(client, tasks.keys.list())).toBe(false);
    expect(follower.receive({ kind: 'resync' })).toBe(false);
    expect(follower.receive({ kind: 'task', task: { id: 1, title: 'a2' } })).toBe(false);
    expect(client.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'a' }]);
  });

  it('called from read, stops that message', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    let follower: ReturnType<typeof follow<Message>>;
    follower = follow<Message>({
      queryClient: client, resources: [tasks],
      read: () => { follower.dispose(); return 'resync'; },
    });
    expect(follower.receive({ kind: 'resync' })).toBe(false);
    expect(invalidated(client, tasks.keys.list())).toBe(false);
  });
});

// -- The race (rule 1) -----------------------------------------------------

describe('follow: a fetch running at the refresh', () => {
  const key = ['tasks', 'detail', 1];

  it('a first load that read old data is fetched again', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    const { queryFn, calls } = controlled<string>();
    const observer = new QueryObserver(client, { queryKey: key, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    expect(calls).toHaveLength(1);

    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    follower.connected();
    expect(calls).toHaveLength(1);           // TanStack joins the running first load

    calls[0].resolve('old');
    await flush();
    expect(calls).toHaveLength(2);           // the follow-up
    calls[1].resolve('new');
    await flush();
    expect(client.getQueryData(key)).toBe('new');
    unsubscribe();
  });

  it.each([
    ['a notice', { kind: 'task.changed', id: 1 } as Message],
    ['a resync', { kind: 'resync' } as Message],
  ])('the same with %s', async (_, message) => {
    const tasks = makeTasks();
    const client = makeClient();
    const { queryFn, calls } = controlled<string>();
    const unsubscribe = new QueryObserver(client, { queryKey: key, queryFn }).subscribe(() => {});
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    follower.receive(message);
    calls[0].resolve('old');
    await flush();
    calls[1].resolve('new');
    await flush();
    expect(client.getQueryData(key)).toBe('new');
    unsubscribe();
  });

  it('a second notice during the follow-up is not lost', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    const { queryFn, calls } = controlled<string>();
    const unsubscribe = new QueryObserver(client, { queryKey: key, queryFn }).subscribe(() => {});
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    follower.connected();
    calls[0].resolve('old');
    await flush();
    expect(calls).toHaveLength(2);           // the follow-up runs
    follower.receive({ kind: 'task.changed', id: 1 });
    calls[1].resolve('middle');              // read before the second notice
    await flush();
    const last = calls[calls.length - 1];
    expect(calls.length).toBeGreaterThan(2);
    last.resolve('newest');
    await flush();
    expect(client.getQueryData(key)).toBe('newest');
    unsubscribe();
  });

  it('a fetch without an observer is invalidated again; its promise resolves', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    const { queryFn, calls } = controlled<string>();
    const fetched = client.fetchQuery({ queryKey: key, queryFn });
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    follower.connected();
    calls[0].resolve('old');
    await expect(fetched).resolves.toBe('old');
    await flush();
    expect(invalidated(client, key)).toBe(true);   // never "old" and fresh
  });

  it('a failed first fetch still gets the follow-up', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    const { queryFn, calls } = controlled<string>();
    const unsubscribe = new QueryObserver(client, { queryKey: key, queryFn }).subscribe(() => {});
    follow<Message>({ queryClient: client, resources: [tasks], read }).connected();
    calls[0].reject(new Error('down'));
    await flush();
    expect(calls).toHaveLength(2);
    unsubscribe();
  });

  it('an active query with data is restarted once, without a follow-up', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(key, 'cached');
    const { queryFn, calls } = controlled<string>();
    const observer = new QueryObserver(client, { queryKey: key, queryFn, staleTime: 0 });
    const unsubscribe = observer.subscribe(() => {});
    expect(calls).toHaveLength(1);
    follow<Message>({ queryClient: client, resources: [tasks], read }).connected();
    expect(calls).toHaveLength(2);           // TanStack cancelled and restarted it
    calls[1].resolve('new');
    await flush();
    expect(calls).toHaveLength(2);
    expect(client.getQueryData(key)).toBe('new');
    unsubscribe();
  });

  it('an awaited read of a restarted query resolves with the restarted fetch', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(key, 'cached');
    const { queryFn, calls } = controlled<string>();
    const unsubscribe = new QueryObserver(client, { queryKey: key, queryFn, staleTime: Infinity }).subscribe(() => {});
    const awaited = client.fetchQuery({ queryKey: key, queryFn, staleTime: 0 });
    follow<Message>({ queryClient: client, resources: [tasks], read }).connected();
    expect(calls).toHaveLength(2);
    calls[0].resolve('old');
    calls[1].resolve('new');
    await expect(awaited).resolves.toBe('new');
    unsubscribe();
  });

  it('a disabled query is marked stale and not fetched until enabled', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(key, 'cached');
    const { queryFn, calls } = controlled<string>();
    const observer = new QueryObserver(client, { queryKey: key, queryFn, enabled: false });
    const unsubscribe = observer.subscribe(() => {});
    follow<Message>({ queryClient: client, resources: [tasks], read }).connected();
    expect(calls).toHaveLength(0);
    expect(invalidated(client, key)).toBe(true);

    observer.setOptions({ queryKey: key, queryFn, enabled: true });
    expect(calls).toHaveLength(1);
    calls[0].resolve('new');
    await flush();
    expect(client.getQueryData(key)).toBe('new');
    unsubscribe();
  });

  it('a static query is outside the guarantee: not fetched, still fresh', () => {
    const tasks = makeTasks();
    const client = makeClient();
    client.setQueryData(key, 'cached');
    const { queryFn, calls } = controlled<string>();
    const observer = new QueryObserver(client, { queryKey: key, queryFn, staleTime: 'static' });
    const unsubscribe = observer.subscribe(() => {});
    follow<Message>({ queryClient: client, resources: [tasks], read }).connected();
    expect(calls).toHaveLength(0);
    expect(observer.getCurrentResult().isStale).toBe(false);
    unsubscribe();
  });

  it('dispose from a cache subscriber during the invalidation leaves no subscription behind', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    const { queryFn, calls } = controlled<string>();
    const unsubscribeObserver = new QueryObserver(client, { queryKey: key, queryFn }).subscribe(() => {});
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    const cache = client.getQueryCache();
    const listenersBefore = (cache as unknown as { listeners: Set<unknown> }).listeners.size;
    const stopOwn = cache.subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'invalidate') follower.dispose();
    });
    follower.connected();
    stopOwn();
    expect((cache as unknown as { listeners: Set<unknown> }).listeners.size).toBe(listenersBefore);
    calls[0].resolve('old');
    await flush();
    expect(calls).toHaveLength(1);           // and no follow-up
    unsubscribeObserver();
  });

  it('a query removed by a cache subscriber during the invalidation is not watched', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    const { queryFn, calls } = controlled<string>();
    const unsubscribeObserver = new QueryObserver(client, { queryKey: key, queryFn }).subscribe(() => {});
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    const cache = client.getQueryCache();
    const listeners = () => (cache as unknown as { listeners: Set<unknown> }).listeners.size;
    const before = listeners();
    const stopOwn = cache.subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'invalidate') client.removeQueries({ queryKey: key });
    });
    follower.connected();
    stopOwn();
    expect(listeners()).toBe(before);        // nothing left watching the removed query
    calls[0].resolve('old');
    await flush();
    unsubscribeObserver();
  });

  it('dispose before the fetch settles: no follow-up', async () => {
    const tasks = makeTasks();
    const client = makeClient();
    const { queryFn, calls } = controlled<string>();
    const unsubscribe = new QueryObserver(client, { queryKey: key, queryFn }).subscribe(() => {});
    const follower = follow<Message>({ queryClient: client, resources: [tasks], read });
    follower.connected();
    follower.dispose();
    calls[0].resolve('old');
    await flush();
    expect(calls).toHaveLength(1);
    unsubscribe();
  });
});

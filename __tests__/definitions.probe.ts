// Type tests for action<V, R>(), query<P, R>(), run, fetch, request and keys:
// checked by `tsc --noEmit` (types.test.ts). Nothing here runs.
import type { AxiosInstance } from 'axios';
import type { QueryClient, QueryKey, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { action, createResource, query } from '../src';
import type { FullResponse } from '../src';

type Host = { id: string; name: string };
type Check = { ok: boolean };
type History = { events: string[] };

type IsAny<X> = 0 extends 1 & X ? true : false;
type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends (<G>() => G extends B ? 1 : 2) ? true : false;
const assert = <T extends true>() => undefined;

const axios = {} as AxiosInstance;
const queryClient = {} as QueryClient;

const hosts = createResource<Host>()({
  name: 'hosts',
  route: '/hosts',
  axios,
  actions: { getList: true },
  customActions: {
    test: action<{ id: string }, Check>({ method: 'post', path: ({ id }) => `/hosts/${id}/test`, invalidates: [] }),
    refresh: action<void, Host[]>({ method: 'post', path: '/hosts/refresh' }),
    save: action<{ id: string; text: string }, Host>({ method: 'put', path: ({ id }) => `/hosts/${id}`, response: 'full' }),
    legacy: { method: 'post', path: (h: Host) => `/hosts/${h.id}/legacy` },
  },
  queries: {
    history: query<{ id: string; until?: number }, History>({
      path: ({ id }) => `/hosts/${id}/history`,
      key: (p) => ['hosts', p.id, 'history', p],
    }),
    raw: query<{ path: string }, Blob>({ path: '/raw', responseType: 'blob', response: 'full' }),
    all: query<void, Host[]>({ path: '/hosts/all' }),
  },
});

// -- Hooks: variables and result at the call --------------------------

const test = hosts.useTest();
const _test: UseMutationResult<Check, Error, { id: string }> = test;
assert<Equal<Parameters<typeof test.mutate>[0], { id: string }>>();
assert<Equal<NonNullable<typeof test.data>, Check>>();

const refresh = hosts.useRefresh();
refresh.mutate();  // void variables: no argument
assert<Equal<NonNullable<typeof refresh.data>, Host[]>>();

const save = hosts.useSave();
assert<Equal<NonNullable<typeof save.data>, FullResponse<Host>>>();

// An action without action<…>() is typed as in 0.1.x: the entity, variables from path.
const legacy = hosts.useLegacy();
const _legacy: UseMutationResult<Host, Error, Host> = legacy;

const history = hosts.useHistory({ id: 'h1', until: 3 }, { staleTime: 1000 });
const _history: UseQueryResult<History, Error> = history;
assert<IsAny<typeof history.data> extends false ? true : false>();
// @ts-expect-error: params are required and typed
hosts.useHistory();
// @ts-expect-error: a wrong param
hosts.useHistory({ id: 1 });

const all = hosts.useAll();
assert<Equal<NonNullable<typeof all.data>, Host[]>>();

const raw = hosts.useRaw({ path: 'a.png' });
assert<Equal<NonNullable<typeof raw.data>, FullResponse<Blob>>>();

// -- run, fetch, request --------------------------------------------------

const ran = hosts.run.test(queryClient, { id: 'h1' }, { scope: 'alice' });
assert<Equal<typeof ran, Promise<Check>>>();
// @ts-expect-error: run takes the action's variables
hosts.run.test(queryClient, { name: 'x' });

const fetched = hosts.fetch.history(queryClient, { id: 'h1' }, { signal: new AbortController().signal });
assert<Equal<typeof fetched, Promise<History>>>();

const requested = hosts.request.raw({ path: 'a.png' });
assert<Equal<typeof requested, Promise<FullResponse<Blob>>>>();
const requestedAction = hosts.request.save({ id: 'h1', text: 'x' });
assert<Equal<typeof requestedAction, Promise<FullResponse<Host>>>>();

// @ts-expect-error: fetch is for named reads only
hosts.fetch.test;
// @ts-expect-error: no such action
hosts.run.nothing;

// -- keys ------------------------------------------------------------------

const _key: QueryKey = hosts.keys.query('history', { id: 'h1' }, 'alice');
// @ts-expect-error: no such query
hosts.keys.query('nothing', {});

// No `any` leaks out of a typed definition
assert<IsAny<typeof test.data> extends false ? true : false>();
assert<IsAny<Parameters<typeof hosts.run.test>[1]> extends false ? true : false>();
assert<IsAny<Awaited<typeof fetched>> extends false ? true : false>();

export {};

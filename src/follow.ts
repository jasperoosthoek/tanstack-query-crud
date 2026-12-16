import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
import type { Live, LiveBinding } from './live';
import { scopedFilters } from './scope';
import type { ResourceScope } from './types';

/**
 * What a message means to the follower: a notice (these keys changed), a
 * resync (refresh everything the stream feeds), or neither (offered to the
 * live bindings).
 */
export type Reading =
  | { invalidate: readonly QueryKey[] }
  | 'resync'
  | undefined;

/** Anything with the resource's keys: refreshing it covers every key under `keys.all()`. */
export type FollowedResource = { keys: { all: (scope?: ResourceScope) => QueryKey } };

/**
 * A resource with `live` whose `accept` needs no context, or
 * `withContext(resource, context)`. A resource whose `accept` requires a
 * context can't be given bare: its binding's context can't be optional.
 */
export type FollowedLive<M> = {
  live: { bind: (options: { queryClient: QueryClient; scope?: ResourceScope }) => LiveBinding<M> };
};

/** `X`, without inferring it from this position: the context must fit the resource, not widen it. */
type NoInfer<X> = [X][X extends any ? 0 : never];

type BindWithContext<M, X> = (options: {
  queryClient: QueryClient;
  scope?: ResourceScope;
  context: () => X;
}) => LiveBinding<M>;

/**
 * A live resource with the context its `accept` needs, read at each
 * delivery: `live: [withContext(events, () => ({ mark: lastSeq }))]`. The
 * context's type is checked against `accept`.
 */
export function withContext<M, X>(resource: { live: Live<M, X> }, context: () => NoInfer<X>): FollowedLive<M> {
  const bind = resource.live.bind as BindWithContext<M, X>;
  return {
    live: { bind: ({ queryClient, scope }) => bind({ queryClient, scope, context: context as () => X }) },
  };
}

export type FollowOptions<M> = {
  queryClient: QueryClient;
  /** The only scope the follower reads and writes; omitted: unscoped keys. */
  scope?: ResourceScope;
  /**
   * What `connected()` and a resync refresh: resources (every key under
   * `keys.all()`) or unscoped key prefixes, for reads outside the library.
   */
  resources: readonly (FollowedResource | QueryKey)[];
  /** What a message means. Keys are unscoped: the follower adds its scope. */
  read: (message: M) => Reading;
  /**
   * Resources whose records the stream carries. The follower binds them to
   * its own client and scope, and disposes them. They aren't refreshed by
   * `connected()` or a resync: list a resource in `resources` too for that.
   */
  live?: readonly FollowedLive<M>[];
};

export type Follower<M> = {
  /** The server follows this client (the open, or its `ready`): refresh the resources. */
  connected: () => void;
  /**
   * Handles one message. `true` when it invalidated, resynced or delivered a
   * record. Information only: the message may still be the app's too.
   */
  receive: (message: M) => boolean;
  /** Every later call does nothing; disposes the bindings it created. */
  dispose: () => void;
};

const isKey = (entry: FollowedResource | QueryKey): entry is QueryKey => Array.isArray(entry);

/**
 * Keeps one client's cache in line with a server's stream, for any
 * transport: the transport calls `connected()` when the server follows the
 * client and `receive()` for each message. Owns no connection or timer.
 */
export function follow<M>({ queryClient, scope, resources, read, live = [] }: FollowOptions<M>): Follower<M> {
  let disposed = false;

  const bindings: LiveBinding<M>[] = live.map((entry) => entry.live.bind({ queryClient, scope }));

  const resourceKeys = (): QueryKey[] =>
    resources.map((entry) => (isKey(entry) ? entry : entry.keys.all()));

  // Fetches that were running at a refresh and not restarted by it may carry
  // data from before the change: each is invalidated again once it settles.
  const pending = new Set<Query>();
  let unsubscribe: (() => void) | undefined;

  const stopWatching = () => {
    unsubscribe?.();
    unsubscribe = undefined;
  };

  const watch = () => {
    if (unsubscribe) return;
    unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      const query = event.query as Query;
      if (!pending.has(query)) return;
      if (event.type === 'removed') {
        pending.delete(query);
      } else if (query.state.fetchStatus === 'idle') {
        pending.delete(query);
        if (!disposed) void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
      }
      if (pending.size === 0) stopWatching();
    });
  };

  // What `invalidateQueries` cancels and restarts: a running fetch of a query
  // that will be refetched (active, not static) and has data.
  const restarts = (query: Query) =>
    query.isActive() &&
    !query.isDisabled() &&
    !(typeof query.isStatic === 'function' && query.isStatic()) &&
    query.state.data !== undefined;

  const refresh = (keys: readonly QueryKey[]) => {
    for (const key of keys) {
      if (disposed) return;
      const filters = scopedFilters(key, scope);
      const joined = queryClient
        .getQueryCache()
        .findAll(filters)
        .filter((query) => query.state.fetchStatus !== 'idle' && !restarts(query));
      void queryClient.invalidateQueries(filters);
      // invalidateQueries notifies cache subscribers synchronously: one may have
      // disposed us, or removed a query (its 'removed' event came before we watch)
      if (disposed) return;
      const cache = queryClient.getQueryCache();
      for (const query of joined) {
        if (cache.get(query.queryHash) !== query) continue;
        if (query.state.fetchStatus === 'idle') {
          void queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true });
          continue;
        }
        pending.add(query);
      }
      if (pending.size > 0) watch();
    }
  };

  return {
    connected: () => {
      if (!disposed) refresh(resourceKeys());
    },
    receive: (message) => {
      if (disposed) return false;
      const reading = read(message);
      if (disposed) return false;
      if (reading === 'resync') {
        refresh(resourceKeys());
        return true;
      }
      if (reading !== undefined) {
        refresh(reading.invalidate);
        return true;
      }
      let delivered = false;
      for (const binding of bindings) {
        if (disposed) break;
        if (binding.deliver(message)) delivered = true;
      }
      return delivered && !disposed;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const binding of bindings) binding.dispose();
      pending.clear();
      stopWatching();
    },
  };
}

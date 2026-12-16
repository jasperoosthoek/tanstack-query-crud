import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { scopedFilters, scopedKey } from './scope';
import type { ResourceScope } from './types';

/**
 * Live updates: changes the consumer receives (from its own socket or
 * event stream) written into one client's cache, within one scope. The
 * library owns no connection, timer or registry: the consumer binds,
 * delivers each message, and disposes.
 */

/** One entity changed: its new state, or its removal by id. */
export type LiveChange<T> = { upsert: T } | { remove: string | number };

/** Which caches an accepted change writes: the lists, the detail entries, or both (default). */
export type LiveDestination = 'list' | 'detail';

export type LiveConfig<T, TMessage = any, TContext = any> = {
  /** The change a message carries, or `undefined` when it carries none for this resource. */
  select: (message: TMessage) => LiveChange<T> | undefined;
  /**
   * The consumer's rules (ordering, epochs, removed ids): `false` rejects
   * the change and nothing is written. `context` is the binding's
   * `context()` at delivery. Default: every change is accepted.
   */
  accept?: (change: LiveChange<T>, context: TContext, message: TMessage) => boolean;
  /** Default: both. */
  destinations?: LiveDestination | readonly LiveDestination[];
  /**
   * Membership of a filtered list (one with params): without it a filtered
   * list is invalidated, never written blindly. An upsert that no longer
   * matches removes the entity from that list.
   */
  matches?: (entity: T, params: Record<string, any>) => boolean;
  /**
   * The new list for a change, for lists whose order matters beyond
   * "replace in place or append". Gets a filtered list's change after
   * `matches` decided membership. Default: replace in place or append;
   * remove by id.
   */
  updateList?: (list: T[], change: LiveChange<T>, params: Record<string, any>) => T[];
  /**
   * The new page of a paginated list for a change, or `'invalidate'`.
   * Without it, a paginated list is invalidated on every change: page
   * placement, order and totals are the server's.
   */
  updatePage?: (page: unknown, change: LiveChange<T>, params: Record<string, any>) => unknown;
};

export type LiveBindOptions<TContext> = {
  /** The only client this binding writes to. */
  queryClient: QueryClient;
  /** The only scope this binding writes to; omitted: unscoped keys. */
  scope?: ResourceScope;
} & (
  undefined extends TContext
    ? {
        /** Read at each delivery and handed to `accept`. */
        context?: () => TContext;
      }
    : {
        /** Read at each delivery and handed to `accept`: required, since `accept` takes no `undefined`. */
        context: () => TContext;
      }
);

export type LiveBinding<TMessage> = {
  /**
   * Applies one message: `select`, `accept`, then the cache write. `true`
   * when a change was accepted and written; `false` when the message carries
   * none, the change was rejected, or the binding is disposed. A dispose()
   * from one of the consumer's callbacks during the write stops it there:
   * nothing is written or invalidated after it.
   */
  deliver: (message: TMessage) => boolean;
  /** Every later delivery does nothing. Only this makes a binding inactive. */
  dispose: () => void;
};

export type Live<TMessage, TContext> = {
  bind: (options: LiveBindOptions<TContext>) => LiveBinding<TMessage>;
};

type LiveSetup<T> = {
  name: string;
  isPaginated: boolean;
  idOf: (entity: unknown) => string | number | undefined;
  config: LiveConfig<T>;
};

const sameId = (a: string | number | undefined, b: string | number) => a !== undefined && String(a) === String(b);

export function createLive<T>({ name, isPaginated, idOf, config }: LiveSetup<T>): Live<any, any> {
  const destinations = config.destinations === undefined
    ? ['list', 'detail']
    : typeof config.destinations === 'string' ? [config.destinations] : config.destinations;

  const idOfChange = (change: LiveChange<T>) => ('remove' in change ? change.remove : idOf(change.upsert));

  // Replace in place or append; remove by id. The same list back when nothing changes.
  const defaultUpdate = (list: T[], change: LiveChange<T>): T[] => {
    if ('remove' in change) {
      const kept = list.filter((item) => !sameId(idOf(item), change.remove));
      return kept.length === list.length ? list : kept;
    }
    const id = idOf(change.upsert);
    const at = id === undefined ? -1 : list.findIndex((item) => sameId(idOf(item), id));
    if (at === -1) return [...list, change.upsert];
    const next = list.slice();
    next[at] = change.upsert;
    return next;
  };

  // The consumer's callbacks (matches, updateList, updatePage) may dispose the
  // binding: `active` is asked again right before every write or invalidation.
  const writeLists = (
    queryClient: QueryClient,
    scope: ResourceScope | undefined,
    change: LiveChange<T>,
    active: () => boolean,
  ) => {
    const invalidateEntry = (key: QueryKey) => {
      if (active()) void queryClient.invalidateQueries({ queryKey: key, exact: true });
    };
    const setEntry = (key: QueryKey, value: unknown) => {
      if (active()) queryClient.setQueryData(key, value);
    };
    for (const [key, data] of queryClient.getQueriesData(scopedFilters([name, 'list'], scope))) {
      if (!active()) return;
      if (data === undefined) continue;                     // no list yet: nothing to write into
      const params = (key[key.length - 1] ?? {}) as Record<string, any>;
      if (isPaginated) {
        const page = config.updatePage ? config.updatePage(data, change, params) : 'invalidate';
        if (page === 'invalidate') invalidateEntry(key);
        else setEntry(key, page);
        continue;
      }
      if (!Array.isArray(data)) continue;                   // not a list this library made
      let effective = change;
      if (Object.keys(params).length > 0) {
        if (!config.matches) {
          invalidateEntry(key);
          continue;
        }
        if ('upsert' in change && !config.matches(change.upsert, params)) {
          const id = idOf(change.upsert);
          if (id === undefined) continue;
          effective = { remove: id };
        }
      }
      const list = data as T[];
      const next = config.updateList ? config.updateList(list, effective, params) : defaultUpdate(list, effective);
      if (next !== list) setEntry(key, next);
    }
  };

  const writeDetail = (
    queryClient: QueryClient,
    scope: ResourceScope | undefined,
    change: LiveChange<T>,
    active: () => boolean,
  ) => {
    const id = idOfChange(change);
    if (id === undefined || !active()) return;
    const key = scopedKey([name, 'detail', id], scope);
    if (queryClient.getQueryData(key) === undefined) return;   // only an entry that is there
    if ('remove' in change) queryClient.removeQueries({ queryKey: key, exact: true });
    else queryClient.setQueryData(key, change.upsert);
  };

  return {
    bind: ({ queryClient, scope, context }: { queryClient: QueryClient; scope?: ResourceScope; context?: () => unknown }) => {
      let disposed = false;
      const active = () => !disposed;
      return {
        deliver: (message) => {
          if (disposed) return false;
          const change = config.select(message);
          if (change === undefined) return false;
          if (config.accept && !config.accept(change, context?.(), message)) return false;
          if (disposed) return false;                       // disposed by the consumer's own rules meanwhile
          if (destinations.includes('list')) writeLists(queryClient, scope, change, active);
          if (destinations.includes('detail')) writeDetail(queryClient, scope, change, active);
          return !disposed;
        },
        dispose: () => {
          disposed = true;
        },
      };
    },
  };
}

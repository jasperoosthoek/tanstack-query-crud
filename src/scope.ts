import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';
import { hashKey, type Query, type QueryKey } from '@tanstack/react-query';
import type { ResourceScope } from './types';

/**
 * Scopes keep one user's (or tenant's) cache entries apart from another's
 * in the same QueryClient. With a scope `S`, every key of a resource is
 * `[{ scope: S }, ...theUnscopedKey]`; without one, keys are exactly the
 * unscoped ones. Prefix matching on `[name]` therefore never reaches a
 * scoped entry, and `[{ scope: S }, name]` never reaches another scope's.
 */
export function scopedKey(key: QueryKey, scope: ResourceScope | undefined): QueryKey {
  return scope === undefined ? key : [{ scope }, ...key];
}

/**
 * Query filters for every entry under `key` in exactly this scope. Query's
 * prefix matching compares objects partially, so `{ scope: { tenant: 7 } }`
 * alone would also match `{ scope: { tenant: 7, user: 'bob' } }`: the
 * predicate requires the same scope. (Unscoped keys start with the resource
 * name, a string, so they never match a scope's object or the reverse.)
 *
 * Exported for a consumer's own cache work, e.g. before an identity change:
 * `queryClient.cancelQueries(scopedFilters([], oldScope))`. Without a scope
 * the filters are the plain key, so `scopedFilters([])` matches every query.
 */
export function scopedFilters(key: QueryKey, scope: ResourceScope | undefined) {
  if (scope === undefined) return { queryKey: key };
  const wanted = hashKey([{ scope }]);
  return {
    queryKey: scopedKey(key, scope),
    predicate: (query: Query) => hashKey([query.queryKey[0]]) === wanted,
  };
}

/** The scope of a hook, and whether a provider gave it (rather than no provider at all). */
export type ScopeBinding = { scope: ResourceScope | undefined; provided: boolean };

const NO_PROVIDER: ScopeBinding = { scope: undefined, provided: false };

const ScopeContext = createContext<ScopeBinding>(NO_PROVIDER);

export type ResourceScopeProviderProps = {
  /** The scope of every resource hook below; `undefined`: unscoped. */
  scope: ResourceScope | undefined;
  children?: ReactNode;
};

/**
 * The scope for the resource hooks in this tree (queries, mutations,
 * invalidation hooks, `useResourceUtils`). No provider means unscoped.
 *
 * Changing scope (a logout, a tenant switch) is the consumer's job: dispose
 * what belongs to the old scope, then switch this value. Requests still in
 * flight settle into the scope they started in.
 */
export function ResourceScopeProvider({ scope, children }: ResourceScopeProviderProps) {
  const binding = useMemo<ScopeBinding>(() => ({ scope, provided: true }), [scope]);
  return createElement(ScopeContext.Provider, { value: binding }, children);
}

/** The scope of the nearest `ResourceScopeProvider`, or `undefined`. */
export function useResourceScope(): ResourceScope | undefined {
  return useContext(ScopeContext).scope;
}

/** Internal: the scope, and whether it came from a provider (mutation keys need to know). */
export function useScopeBinding(): ScopeBinding {
  return useContext(ScopeContext);
}

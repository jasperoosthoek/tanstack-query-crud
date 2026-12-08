import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { scopedFilters, scopedKey } from './scope';
import type { ResourceScope } from './types';

/**
 * Cache manipulation primitives. All take a `queryClient` explicitly
 * since the library doesn't own one, and an optional `scope` last: with
 * one they act on that scope's keys only, without one on unscoped keys.
 *
 * For an ergonomic React form that binds queryClient (and the scope of
 * the nearest `ResourceScopeProvider`) from context, use
 * `useResourceUtils(resource)`.
 */

// -- Detail cache -------------------------------------------------

export function getDetailCache<T>(
  queryClient: QueryClient,
  resourceName: string,
  id: string | number,
  scope?: ResourceScope,
): T | undefined {
  return queryClient.getQueryData<T>(scopedKey([resourceName, 'detail', id], scope));
}

export function setDetailCache<T>(
  queryClient: QueryClient,
  resourceName: string,
  id: string | number,
  item: T,
  scope?: ResourceScope,
): void {
  queryClient.setQueryData<T>(scopedKey([resourceName, 'detail', id], scope), item);
}

export function removeDetailCache(
  queryClient: QueryClient,
  resourceName: string,
  id: string | number,
  scope?: ResourceScope,
): void {
  queryClient.removeQueries(scopedFilters([resourceName, 'detail', id], scope));
}

// -- List cache ---------------------------------------------------
// These helpers target the common case of non-paginated resources
// (cache holds T[] directly). For paginated resources the cache
// holds the raw response shape - use `queryClient.getQueryData` /
// `setQueryData` directly with the key from `resource.keys.list(params)`,
// or invalidate via `invalidateList`.

function listKey(resourceName: string, params: Record<string, any> | undefined, scope?: ResourceScope): QueryKey {
  return scopedKey([resourceName, 'list', params ?? {}], scope);
}

export function getListCache<T>(
  queryClient: QueryClient,
  resourceName: string,
  params?: Record<string, any>,
  scope?: ResourceScope,
): T[] | undefined {
  return queryClient.getQueryData<T[]>(listKey(resourceName, params, scope));
}

export function setListCache<T>(
  queryClient: QueryClient,
  resourceName: string,
  data: T[],
  params?: Record<string, any>,
  scope?: ResourceScope,
): void {
  queryClient.setQueryData<T[]>(listKey(resourceName, params, scope), data);
}

/**
 * Apply a functional update to every list cache variant for this resource
 * (regardless of params/filters), within one scope.
 *
 * Only operates on cache entries where the value is an array (non-paginated
 * resources). Paginated caches hold complex shapes and are skipped; users
 * of paginated resources should use `invalidateList` instead.
 */
export function updateAllLists<T>(
  queryClient: QueryClient,
  resourceName: string,
  updater: (list: T[]) => T[],
  scope?: ResourceScope,
): void {
  const entries = queryClient.getQueriesData(scopedFilters([resourceName, 'list'], scope));
  for (const [key, value] of entries) {
    if (Array.isArray(value)) {
      queryClient.setQueryData(key, updater(value as T[]));
    }
    // Non-array (paginated) caches are skipped; user should invalidate.
  }
}

/**
 * Apply a functional update to every detail cache entry for this resource,
 * within one scope.
 */
export function updateAllDetails<T>(
  queryClient: QueryClient,
  resourceName: string,
  updater: (item: T) => T,
  scope?: ResourceScope,
): void {
  const entries = queryClient.getQueriesData<T>(scopedFilters([resourceName, 'detail'], scope));
  for (const [key, value] of entries) {
    if (value !== undefined) {
      queryClient.setQueryData<T>(key, updater(value));
    }
  }
}

// -- Invalidation --------------------------------------------------

export function invalidate(
  queryClient: QueryClient,
  resourceName: string,
  scope?: ResourceScope,
): void {
  queryClient.invalidateQueries(scopedFilters([resourceName], scope));
}

export function invalidateList(
  queryClient: QueryClient,
  resourceName: string,
  scope?: ResourceScope,
): void {
  queryClient.invalidateQueries(scopedFilters([resourceName, 'list'], scope));
}

export function invalidateDetail(
  queryClient: QueryClient,
  resourceName: string,
  id?: string | number,
  scope?: ResourceScope,
): void {
  const key: QueryKey = id != null
    ? [resourceName, 'detail', id]
    : [resourceName, 'detail'];
  queryClient.invalidateQueries(scopedFilters(key, scope));
}

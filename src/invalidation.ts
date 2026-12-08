import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { scopedFilters } from './scope';
import type { InvalidatesConfig, InvalidationTarget, ResourceScope } from './types';

/**
 * Runs the declarative invalidation for a mutation, within the scope of
 * the call that caused it (cross-resource targets included).
 *
 * Behavior:
 * - `undefined` or `'all'` -> invalidate everything for this resource
 *   (default: fires when the user doesn't declare `invalidates` in config)
 * - `[]` -> no invalidation (read-only mutation, rare but supported)
 * - Array of targets -> invalidate each specified key
 *
 * Targets:
 * - 'list' | 'detail' | 'single'  -> same-resource specific key
 * - 'all'                          -> same-resource everything
 * - { name: X }                    -> cross-resource, invalidate [X]
 * - [{ name: X }, 'list'|...]      -> cross-resource, specific key
 */
export function runInvalidation(
  queryClient: QueryClient,
  resourceName: string,
  invalidates: InvalidatesConfig | undefined,
  scope?: ResourceScope,
): void {
  const run = (key: QueryKey) => queryClient.invalidateQueries(scopedFilters(key, scope));

  // Default: invalidate everything for this resource.
  if (invalidates === undefined || invalidates === 'all') {
    run([resourceName]);
    return;
  }

  // Empty array: caller opted out of invalidation entirely.
  if (invalidates.length === 0) {
    return;
  }

  for (const target of invalidates) {
    run(targetKey(resourceName, target));
  }
}

function targetKey(resourceName: string, target: InvalidationTarget): QueryKey {
  if (typeof target === 'string') {
    // Same-resource string target
    return target === 'all' ? [resourceName] : [resourceName, target];
  }

  if (Array.isArray(target)) {
    // Cross-resource with specific key: [ResourceRef, StringTarget]
    const [ref, kind] = target;
    return kind === 'all' ? [ref.name] : [ref.name, kind];
  }

  // Bare resource reference: invalidate all its queries
  return [target.name];
}

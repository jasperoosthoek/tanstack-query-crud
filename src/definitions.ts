import type {
  ActionDefinition,
  CustomActionConfig,
  FullResponse,
  NamedQueryConfig,
  QueryDefinition,
} from './types';

/**
 * A custom action with its own variables and result types:
 *
 * ```ts
 * customActions: {
 *   test: action<{ id: string }, SshHostCheck>({ method: 'post', path: ({ id }) => `/ssh-hosts/${id}/test`, invalidates: [] }),
 * }
 * // useTest(): UseMutationResult<SshHostCheck, Error, { id: string }>
 * ```
 *
 * With `response: 'full'` the result is `FullResponse<R>`. A custom action
 * written without `action()` is typed as before (the resource's entity).
 * Returns the config itself: nothing is added at runtime.
 */
export function action<V = void, R = unknown>(
  config: CustomActionConfig<V, FullResponse<R>> & { response: 'full' },
): ActionDefinition<V, FullResponse<R>>;
export function action<V = void, R = unknown>(
  config: CustomActionConfig<V, R> & { response?: 'data' },
): ActionDefinition<V, R>;
export function action(config: CustomActionConfig<any, any>): ActionDefinition<any, any> {
  return config as ActionDefinition<any, any>;
}

/**
 * A read with parameters: `use<Name>(params, options)` is a `useQuery` with
 * the definition's key; `fetch.<name>` and `request.<name>` run it outside
 * components.
 *
 * ```ts
 * queries: {
 *   history: query<HistoryParams, History>({
 *     path: ({ id }) => `/sessions/${id}/history`,
 *     params: ({ until, back }) => ({ until, back }),
 *     key: (p) => ['sessions', p.id, 'history', p],
 *   }),
 * }
 * ```
 *
 * With `response: 'full'` the result is `FullResponse<R>`. Returns the
 * config itself.
 */
export function query<P = void, R = unknown>(
  config: NamedQueryConfig<P, FullResponse<R>> & { response: 'full' },
): QueryDefinition<P, FullResponse<R>>;
export function query<P = void, R = unknown>(
  config: NamedQueryConfig<P, R> & { response?: 'data' },
): QueryDefinition<P, R>;
export function query(config: NamedQueryConfig<any, any>): QueryDefinition<any, any> {
  return config as QueryDefinition<any, any>;
}

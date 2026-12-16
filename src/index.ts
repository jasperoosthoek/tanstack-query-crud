export { createResource } from './createResource';
export type {
  DetailQueryOptions,
  ExecutionOptions,
  FetchOptions,
  FindHelper,
  ListQueryOptions,
  ListResult,
  PaginatedListResult,
  RequestOptions,
  Resource,
  ResourceKeys,
  SingleQueryOptions,
  UsePaginatedListOptions,
  UsePaginatedListResult,
} from './createResource';

// Typed definitions: custom actions with their own result, named reads
export { action, query } from './definitions';

// Scopes: one cache partition per user or tenant
export { ResourceScopeProvider, scopedFilters, scopedKey, useResourceScope } from './scope';
export type { ResourceScopeProviderProps } from './scope';

// Live updates: changes the consumer receives, written to one client and scope
export type { Live, LiveBinding, LiveBindOptions, LiveChange, LiveConfig, LiveDestination } from './live';

// Following a stream: refresh what a server's notices name, for any transport
export { follow, withContext } from './follow';
export type { FollowedLive, FollowedResource, Follower, FollowOptions, Reading } from './follow';

export { createAxiosCaller } from './adapters/axios';

export { runInvalidation } from './invalidation';

// Cache manipulation - standalone functions (take queryClient explicitly)
export {
  getDetailCache,
  getListCache,
  invalidate,
  invalidateDetail,
  invalidateList,
  removeDetailCache,
  setDetailCache,
  setListCache,
  updateAllDetails,
  updateAllLists,
} from './cache';

// React hook wrapper (binds queryClient from context)
export { useResourceUtils } from './useResourceUtils';
export type { ResourceUtils } from './useResourceUtils';

export type {
  ActionDefinition,
  Actions,
  Caller,
  CallerConfig,
  CallerResponse,
  CreateConfig,
  CustomActionConfig,
  CustomActionMethod,
  CustomActions,
  DefinitionTypes,
  DeleteConfig,
  FullResponse,
  GetConfig,
  GetListConfig,
  GetSingleConfig,
  HttpMethod,
  InferActionData,
  InvalidatesConfig,
  InvalidationStringTarget,
  InvalidationTarget,
  NamedQueries,
  NamedQueryConfig,
  Pagination,
  PaginationConfig,
  QueryDefinition,
  QueryMethod,
  RequestShape,
  ResourceCallerConfig,
  ResourceConfig,
  ResourceRef,
  ResourceScope,
  UpdateConfig,
} from './types';

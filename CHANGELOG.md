
##### Version 0.1.0
- Initial version

##### Version 0.1.1
- Fix `repository` url in `package.json`

##### Version 0.1.2
- New `invalidate`, `invalidateDetail` & `invalidateList` functions on resource

##### Version 0.1.3
- The `useGetList` hook returns a `find` function to get an instance from the data

##### Version 0.1.4
- Fix calling `.find()` on list that's not an array

##### Unreleased (0.2.0)
- Scopes: `ResourceScopeProvider` and a `scope` argument keep users or tenants apart in one `QueryClient`;
  unscoped keys are unchanged
- `resource.keys`: `all`, `list`, `detail`, `single` and `query`, scoped or not
- `action<V, R>()`: a custom action with its own variables and result types
- `queries` with `query<P, R>()`: reads with parameters, as `use<Name>(params, options)`
- `resource.run`, `resource.fetch` and `resource.request`: actions and reads outside components
- `response: 'full'`, `headers` from the variables, `responseType` and `validateStatus`; the axios caller answers
  the status and headers
- A mutation keeps the scope it started in, through retries and a paused start: under a provider (or with a
  scope) its `mutationKey` ends with `{ scope }` (default base: `[name, action]`); without one it is unchanged
- Scoped cache operations match the exact scope: `{ tenant: 7 }` never reaches `{ tenant: 7, user: 'bob' }`;
  `scopedFilters(key, scope)` gives a consumer the same filters for its own cancel or remove
- A named read can't take a hook name the resource generates; a custom action still may, as before

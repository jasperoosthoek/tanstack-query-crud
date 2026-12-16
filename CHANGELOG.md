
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

##### Version 0.2.0-rc.1
- Keep cached data separate for different users or tenants with `ResourceScopeProvider` or a `scope` argument
- Add custom actions and queries with their own parameter and result types using `action()` and `query()`
- Run actions and fetch data outside React components with `resource.run`, `resource.fetch` and `resource.request`
- Update cached data from WebSocket messages or other live events with `resource.live`
- Support custom request headers and access to response status and headers with `response: 'full'`
- Keep in-flight mutations tied to the scope they started in, including retries and paused mutations
- Expose cache keys through `resource.keys` for use with TanStack Query
- Fix `npm run build` on Windows

##### Version 0.3.0 (unreleased)
- Follow a server's stream with `follow`: refresh what its notices name, on every connection and on a resync, for any transport (WebSocket, server-sent events)
- A refresh re-fetches a query whose fetch was already running when the change was announced, instead of keeping its possibly older answer
- New `@jasperoosthoek/tanstack-query-crud/socket` subpath: `connectSocket`, a reconnecting WebSocket, and the `useFollowSocket` hook (needs the optional peer dependency `websocket-ts`)

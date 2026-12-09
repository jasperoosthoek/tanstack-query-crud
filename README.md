# @jasperoosthoek/tanstack-query-crud

Declarative CRUD hooks built on top of [TanStack Query](https://tanstack.com/query). Configure your endpoints once, get typed hooks with automatic caching and invalidation.

## Setup

Requires a `QueryClient` and `<QueryClientProvider>` in your app (standard TanStack Query setup).

```tsx
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const queryClient = new QueryClient();

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <YourApp />
    </QueryClientProvider>
  );
}
```

## Usage

```ts
// resources/tasks.ts
import axios from 'axios';
import { createResource } from '@jasperoosthoek/tanstack-query-crud';

type Task = { id: number; title: string; done: boolean };

const api = axios.create({ baseURL: '/api' });

export const tasks = createResource<Task>()({
  name: 'tasks',
  route: '/tasks',
  axios: api,
  actions: { getList: true },
});
```

```tsx
// components/TaskList.tsx
import { tasks } from '../resources/tasks';

export function TaskList() {
  const { data, isLoading, error } = tasks.useList();

  if (isLoading) return <div>Loading…</div>;
  if (error) return <div>Error: {error.message}</div>;
  return (
    <ul>
      {data?.map(task => <li key={task.id}>{task.title}</li>)}
    </ul>
  );
}
```

## Typed actions and named reads

`action<V, R>()` declares a custom action with its own variables and result; `query<P, R>()` declares a read with
parameters, which becomes a `use<Name>(params, options)` hook. With `response: 'full'` the result is the status,
headers and data.

```ts
import { action, createResource, query } from '@jasperoosthoek/tanstack-query-crud';

export const tasks = createResource<Task>()({
  name: 'tasks',
  route: '/tasks',
  axios: api,
  actions: { getList: true, get: true },
  customActions: {
    complete: action<{ id: number }, Task>({
      method: 'post',
      path: ({ id }) => `/tasks/${id}/complete`,
      invalidates: ['list'],
    }),
  },
  queries: {
    search: query<{ text: string }, Task[]>({ path: '/tasks/search' }),
  },
});

const complete = tasks.useComplete();          // complete.mutate({ id: 3 })
const found = tasks.useSearch({ text: 'mail' }); // found.data: Task[] | undefined
```

`tasks.keys` gives every cache key (`all`, `list`, `detail`, `single`, `query`), so no key layout is spelled by hand.

## Outside components

- `run.<action>(queryClient, variables, { scope })`: the action as a mutation, with its callbacks, invalidation and
  cache updates, as the hook has them.
- `fetch.<query>(queryClient, params, { scope, signal })`: the read through `queryClient.fetchQuery`, in the hook's
  cache entry.
- `request.<action or query>(variables, { signal })`: the bare request; no cache, no callbacks. Use it for anything
  carrying a secret (a password, a passphrase): a mutation keeps its variables in the mutation cache.

```ts
await tasks.run.complete(queryClient, { id: 3 });
const found = await tasks.fetch.search(queryClient, { text: 'mail' });
```

## Scopes

A scope keeps one user's or tenant's cache entries apart from another's in one `QueryClient`. Every hook under a
`ResourceScopeProvider` reads and writes that scope's keys; `run`, `fetch`, `keys` and the cache helpers take it as an
argument. Without a scope, keys are as in 0.1.

```tsx
<ResourceScopeProvider scope={{ user: me.id, generation }}>
  <App />
</ResourceScopeProvider>
```

Scoped operations match the exact scope: `{ tenant: 7 }` never reaches `{ tenant: 7, user: 'bob' }`.
`scopedFilters(key, scope)` gives the same filters for a consumer's own `cancelQueries` or `removeQueries`. A
mutation keeps the scope it started in, through retries.

## Live updates

A resource with `live` writes changes the consumer receives (from its own WebSocket or event stream) into one
client's cache, in one scope. The library owns no connection, timer or registry: the consumer binds, delivers each
message, and disposes.

```ts
export const tasks = createResource<Task>()({
  name: 'tasks',
  route: '/tasks',
  axios: api,
  actions: { getList: true, get: true },
  live: {
    // The change a message carries, or undefined.
    select: (message: TaskMessage) =>
      message.type === 'task' ? { upsert: message.task }
      : message.type === 'task_deleted' ? { remove: message.id }
      : undefined,
    // Optional: the consumer's ordering rules; false writes nothing.
    accept: (change, context: { mark: number }, message) => message.seq > context.mark,
  },
});

const binding = tasks.live.bind({ queryClient, scope, context: () => ({ mark: lastSnapshotSeq }) });
socket.onmessage = (e) => binding.deliver(JSON.parse(e.data));
// On close, logout or a scope change:
binding.dispose();
```

- `select`, then `accept`, then the write. `deliver` answers whether a change was written.
- `destinations`: `'list'`, `'detail'` or both (default). A delivery never creates a list or a detail entry; it
  only changes the ones that are there.
- Lists: an upsert replaces in place or appends; a removal drops by id; `updateList` decides the order instead.
  Filtered lists (with params) are written only through `matches`, otherwise invalidated. Paginated lists are
  invalidated unless `updatePage` handles the change.
- `context` is required when `accept` takes a context that can't be `undefined`.
- After `dispose()` nothing is written, also when it is called from one of the consumer's callbacks during a write.
- HTTP writes of the same records (refetches, bootstraps) don't go through `accept`. A consumer that needs "a newer
  event beats an older response" routes those writes through the same rule.

## Security boundary

The library puts data into a cache. It never authenticates, authorizes or owns a connection. A consumer with logins
checks the following.

- **HTTP:** the library calls your axios instance (or caller), so its cookies, credentials and interceptors (CSRF,
  version headers) apply to `run`, `fetch` and `request` as to the hooks. The library handles no tokens.
- **Streams:** a `live` binding only applies the messages it is handed. Your transport must:
  - authenticate each connection with the same session and permission rules as the HTTP API (for a WebSocket,
    check `Origin` too);
  - send each user only what that user may read, never a global broadcast filtered by scope in the browser;
  - end the connection on logout, session expiry or an identity change.
- **Headers on a stream:** native `EventSource` doesn't go through axios and takes only `withCredentials` (cookies).
  Neither it nor a browser `WebSocket` handshake can set request headers. Put a non-secret value (an API version)
  in the URL or a first message, or read the stream with `fetch`. Never put a secret (a token, a CSRF value) in a
  URL: proxies and servers log URLs. A read-only SSE `GET` needs no CSRF token; anything that changes state goes
  through the HTTP API with its usual CSRF handling.
- **Scopes are not authorization.** A scope keeps one identity's entries from another's in the same client; the
  server decides what an identity sees. With impersonation or logins, make the effective identity and a generation
  part of the scope (`{ user, actingAs, generation }`), so a late write from the old identity lands in keys nothing
  reads.
- **Pending work uses the credentials of the moment it is sent.** A mutation that retries, or starts after being
  paused offline, uses the axios instance as it is then. After an identity change that is the new identity, though
  its answer is written to the old scope's keys. TanStack offers no public way to cancel a pending mutation.
  Mutations don't retry by default and pause only while offline, so you meet this only by opting into retries or by
  switching identity while offline.
- **An identity change, in this order:**
  1. `dispose()` the binding and close the old stream;
  2. stop starting new work for the old identity;
  3. wait until nothing old is in flight (below);
  4. change the identity on the server;
  5. switch the provider to the new scope;
  6. bootstrap, and open a new, newly authorized stream.

  Unscoped consumers that clear selected queries instead can see a late answer of the old identity reappear: move to
  scopes before you stream.
- **Reads are cancelled, writes are drained.** Aborting a request only stops the client waiting; the server may
  already have done the work.
  - Reads (queries, read-only `request`s) may be cancelled: `cancelQueries(scopedFilters([], oldScope))`, or a
    `signal`.
  - Writes (mutations, state-changing `request`s) are awaited until they settle, never aborted:
    `queryClient.isMutating() === 0`, and your own write `request`s settled. A paused mutation (offline) blocks the
    switch: refuse or postpone it.
  - A write that ends without an answer (network error, timeout) has an unknown outcome: treat it as possibly done,
    re-read what it touched, and never retry it as the new identity.
- **Identity can change outside this client.** Another tab, the backend (impersonation kept on the user record) or
  session expiry can change the identity while this tab still has requests or a stream running. Detect it (a message
  on your stream, a `BroadcastChannel` or `storage` event, an identity and generation the server returns with its
  answers) and run the same sequence. The server authorizes every request by the identity current at the server,
  never by what the client believes.
- **Ordering:** `accept` is where stale changes are rejected; see Live updates for HTTP writes of the same records.
- **Secrets:** a mutation keeps its variables in the mutation cache, and an axios error keeps the request body. Send
  secrets through `request` only.

Before you stream, your backend has to revoke sessions on logout and authenticate its socket or event endpoint.
That work is yours; the library can't do it.

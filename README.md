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

## Following a stream

Keep the cache in line with a server that announces its changes, over a WebSocket or server-sent events. The
follower refreshes what the server's messages name; the transport is yours, or the library's `/socket` subpath.

### The rules

1. **Refetch once the server follows the client, on every connection, the first included.** A change between the
   page's first fetch and the first connection is otherwise lost. "Follows" means the server has registered the
   client: it registers before the client sees the open (then the open is the moment), or it sends `ready`. Data a
   replayed stream feeds (events from a cursor) is caught up by the replay, not refetched.
2. **A message is a notice** (these keys changed: invalidate them), **a resync** (refresh everything the stream
   feeds), **a record** (written by a `live` binding), **or the app's own**. That says what the library does with
   it, not who owns it: the app still sees every message.
3. **Refresh only what the stream feeds**, not every query on the page.
4. **Reconnect with a growing wait, and start the waits over only when the server says the connection works.**
5. **Close codes 4000–4999 sent after the open are refusals and aren't retried** (configurable). A refusal in the
   WebSocket handshake reaches the browser as 1006, like a network failure, and is retried.
6. **One connection per stream per tab.**

### The follower

```ts
import { follow } from '@jasperoosthoek/tanstack-query-crud';

const follower = follow({
  queryClient,
  scope,                              // optional: the scope every key is matched in
  resources: [tasks, projects],       // refreshed on connected() and on a resync
  read: (message: AppEvent) =>        // what a message means
    message.kind === 'task.changed' ? { invalidate: [tasks.keys.detail(message.id), tasks.keys.list()] }
    : message.kind === 'resync' ? 'resync'
    : undefined,                      // not a notice: offered to the live bindings, if any
});

follower.connected();        // on the open, or on the server's `ready`
follower.receive(message);   // true when it invalidated, resynced or delivered a record
follower.dispose();          // later calls do nothing
```

A follower may live as long as your transport, across reconnects; call `connected()` on each one. The hook
creates one per connection instead, so each open uses the latest `resources` and `live`.

- A notice-only app needs nothing else: no versions, no `live`.
- **What a refresh covers.** A resource covers every key under `resource.keys.all()`: lists with all their
  parameters, details, the single entry, and named reads with the default key. A named read with its own `key()`
  is covered only when that key starts with the resource's name; otherwise add its prefix as a key:
  `resources: [tasks, ['reports']]`. Keys from `read` and key entries are unscoped (`tasks.keys.list()`, no scope
  argument): the follower adds its scope. A key that's already scoped matches nothing.
- **Without `createResource`:** give key prefixes only, `resources: [['studio']]`, and start your `useQuery` keys
  with them.
- **A fetch already running at a refresh** may have read the server before the change. TanStack Query aborts and
  restarts it when the query is active and has data. Otherwise (a first load, or no observer) it joins the
  running fetch, and the follower invalidates that query again once the fetch settles. An awaited read resolves
  either way, with the restarted fetch's data or the joined one's.
- `read`, `select` and `accept` may throw: the follower doesn't catch it, the transport does.

What happens after a refresh is TanStack Query's own behaviour:

- an **active** query (an observer with `enabled` not false) refetches, and is current once that fetch succeeds;
- a **disabled** query (`enabled: false`) is marked stale and fetched when it's enabled: a placeholder id behind
  `enabled: false` is never fetched;
- an **inactive** query (no observers) is marked stale and fetched when it's next read;
- a **static** query (`staleTime: 'static'`) is neither refetched nor marked stale. Data a stream announces
  changes to shouldn't be static.

There's no time bound: a failed or offline fetch leaves the older data, marked stale, until the next successful one.

### Server-sent events

`EventSource` reconnects by itself, so only the follower is needed. Build each message from the event name and a
payload you validate per event kind, and catch in every handler:

```ts
type AppEvent = { kind: 'task.changed'; id: number } | { kind: 'resync' };

const parse = (data: string): unknown => {
  try { return data ? JSON.parse(data) : undefined; } catch { return undefined; }
};
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

// One parser per event kind: the message, or undefined when the payload doesn't fit.
const parsers: Record<AppEvent['kind'], (data: string) => AppEvent | undefined> = {
  'task.changed': (data) => {
    const payload = parse(data);
    const id = typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? (payload as { id?: unknown }).id : undefined;
    return isId(id) ? { kind: 'task.changed', id } : undefined;
  },
  resync: () => ({ kind: 'resync' }),
};

const guarded = (handler: (event: MessageEvent) => void) => (event: MessageEvent) => {
  try { handler(event); } catch (error) { console.error(error); }
};

const source = new EventSource(url);
// or source.onopen, if the server registers before it sends the response headers
source.addEventListener('ready', guarded(() => follower.connected()));
for (const kind of Object.keys(parsers) as AppEvent['kind'][]) {
  source.addEventListener(kind, guarded((event) => {
    const message = parsers[kind](event.data);
    if (message) follower.receive(message);
    else console.warn(`ignored a ${kind} event with an invalid payload`, event.data);
  }));
}
// cleanup: source.close(); follower.dispose();
```

`kind` comes from the event name, never from the payload, so a payload can't change what an event means. A
payload that doesn't fit never reaches `read`.

### WebSocket: `@jasperoosthoek/tanstack-query-crud/socket`

Install the optional peer dependency [websocket-ts](https://github.com/jjxxs/websocket-ts) (`npm i websocket-ts`).
The main entry never imports it.

**The hook** opens a socket and a follower while it's mounted. Mount it once per stream, near the root, under the
`QueryClientProvider` and any `ResourceScopeProvider`:

```tsx
import { useFollowSocket } from '@jasperoosthoek/tanstack-query-crud/socket';

export const LiveUpdates = () => {
  useFollowSocket(socketUrl(), {
    resources: [tasks, projects],
    read: (message: { type?: string } | null) => (message?.type === 'changed' ? 'resync' : undefined),
    waits: [3000],                    // optional; default 1, 2, 5, 10, then 30 s
  });
  return null;
};
```

Its other options: `live` (as for `follow`), `scope` (default: the provider's), `ready` (`(message) => boolean`,
the server's ready message; omitted: the open is the moment), `enabled` (default `true`), `onOpen(send)`,
`onMessage(message, handled)` (every message but `ready`; `handled` says whether the follower did something with
it), `onClose(code) => retry`, `onError`. It reconnects only when `url`, `scope` (by value), the `QueryClient` or
`enabled` changes; new functions or arrays on a render don't reconnect.

**The socket** alone, for streams that start outside React, a protocol of your own, or a stream without a follower:

```ts
import { connectSocket } from '@jasperoosthoek/tanstack-query-crud/socket';

const socket = connectSocket(url, {
  onOpen: (send) => send({ after: cursor }),     // every open
  onMessage: (message) => {                      // parsed JSON; anything else is dropped
    if (isReady(message)) { socket.settled(); follower.connected(); return; }
    const handled = follower.receive(message);
    handleOwn(message, handled);                 // the app still sees every message
  },
  onClose: (code) => code !== 4403,              // retry? default: not for 4000–4999
  onError: (error) => console.error(error),      // a throw from a handler; the socket keeps running
  waits: [500, 1000, 2000, 5000],
});
socket.send({ ping: 1 });   // JSON; false while not open (never queued)
socket.settled();           // the connection works: the next close starts at the first wait again
socket.stop();              // nothing runs or reconnects after this
```

The socket never settles by itself: call `settled()` when your server says the connection works. A protocol that
must not skip a message whose handler threw stops in `onError` and reconnects from its own cursor; move that
cursor only after a message is fully applied, and make replayed effects safe to repeat.

**Tests:** websocket-ts uses the global `WebSocket`, so set `globalThis.WebSocket` to a fake with
`addEventListener`, `removeEventListener`, `send`, `close`, `readyState` and the `OPEN` constants, and drive its
`open`, `message` and `close` events by hand.

### Records: `live`

A resource with `live` writes the records a stream carries into one client's cache, in one scope. Give it to the
follower: `live: [tasks]`, or `live: [withContext(tasks, () => ({ mark: lastSnapshotSeq }))]` when `accept` needs a
context (checked against `accept`'s type, read at each delivery). The follower binds it to its own client and
scope and disposes it. A `live` resource isn't refreshed by `connected()` or a resync unless
it's in `resources` too. Or bind it yourself:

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
nativeSocket.onmessage = (e) => binding.deliver(JSON.parse(e.data));   // a browser WebSocket; or in connectSocket's onMessage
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
- **HTTP and records aren't ordered.** HTTP writes of the same records (refetches, bootstraps) don't go through
  `accept`: a refetch that read the server before a record can land after it and overwrite it, and the older data
  then looks fresh (not invalidated) until the next refresh. The follower doesn't repair this. A consumer that
  needs "a newer event beats an older response" routes those writes through the same rule (epochs, versions,
  deletion memory), as its own policy.

### The server's part

The library can't make a stream current on its own. Your server:

- **is ready when it says so:** it sends `ready` after registering the client, on every connection, or registers
  before the client sees the open. For a WebSocket, register before `accept()`. For SSE, registering inside a
  streaming body doesn't prove it happened before the response headers: send a `ready` event;
- **announces every write,** after its commit, never before: its own writes too, and writes by other processes (a
  CLI, a worker). What isn't announced, no client can follow;
- **merges bursts** (e.g. 200 ms) of interchangeable notices only, never events that carry history;
- **WebSocket:** refuses foreign origins in the handshake, and a missing session or permission after the open with
  a documented 4000–4999 close code;
- **lets itself stop with streams open** (uvicorn: `timeout_graceful_shutdown`), or Ctrl+C and reloads hang.

### Moving an existing stream over

- Keep today's reconnect timing with `waits` (the default grows from 1 to 30 s).
- The default `onClose` stops on 4000–4999: pass your own to keep retrying a code.
- Pass `ready` when your server sends one; otherwise the open counts, and retries start over too early.
- Don't put data a replayed stream or your own policy keeps current in `resources`.
- Handle every message you need in `onMessage`: `handled` is information, not ownership.
- **Local clones:** an alias of the package to this repository's `src/` folder resolves `/socket` by itself; an
  alias to the file `src/index.ts` needs a second one, `@jasperoosthoek/tanstack-query-crud/socket` →
  `src/socket/index.ts`. Resolve the peers (`@tanstack/react-query`, `@tanstack/query-core`, `axios`, React) from
  your app, e.g. with Vite's `dedupe`: two copies of TanStack Query don't share a `QueryClientProvider`.

## Security boundary

The library puts data into a cache. It never authenticates or authorizes. The main entry owns no connection; the
`/socket` subpath owns one WebSocket per stream and its reconnect timer, but the URL, the cookies and the first
message are yours. A consumer with logins checks the following.

- **HTTP:** the library calls your axios instance (or caller), so its cookies, credentials and interceptors (CSRF,
  version headers) apply to `run`, `fetch` and `request` as to the hooks. The library handles no tokens.
- **Streams:** a follower or a `live` binding only applies the messages it is handed. Your transport must:
  - authenticate each connection with the same session and permission rules as the HTTP API (for a WebSocket,
    check `Origin` too);
  - send each user only what that user may read, never a global broadcast filtered by scope in the browser;
  - end the connection on logout, session expiry or an identity change;
  - refuse a missing session or permission after the open, with a close code: a refusal in the WebSocket handshake
    looks like a network failure to the browser, and is retried.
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
  1. `dispose()` the follower or binding and stop the old stream: `follower.dispose()` and `socket.stop()` take
     effect when they return. The hook gives no such moment: unmounting it or `enabled: false` stops it when React
     runs the cleanup, after the commit, and nothing tells you when. When step 4 must not start before the old
     stream is stopped, use `follow` and `connectSocket` directly. Either way the browser finishes closing the
     socket later: ending the old identity's connection on the identity change is the server's job;
  2. stop starting new work for the old identity;
  3. wait until nothing old is in flight (below);
  4. change the identity on the server;
  5. switch the provider to the new scope;
  6. bootstrap, and open a new, newly authorized stream (mount the hook again, or `enabled: true`).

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
- **Ordering:** `accept` is where stale changes are rejected; see Following a stream, Records, for HTTP writes of the same records.
- **Secrets:** a mutation keeps its variables in the mutation cache, and an axios error keeps the request body. Send
  secrets through `request` only.

Before you stream, your backend has to revoke sessions on logout and authenticate its socket or event endpoint.
That work is yours; the library can't do it.

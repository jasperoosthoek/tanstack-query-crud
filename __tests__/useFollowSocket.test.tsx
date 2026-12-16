import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { AxiosInstance } from 'axios';
import { ResourceScopeProvider, createResource } from '../src';
import type { LiveChange, Reading, ResourceScope } from '../src';
import { useFollowSocket, type FollowSocketOptions } from '../src/socket';
import { FakeWebSocket, installFakeWebSocket } from './fakeWebSocket';

type Task = { id: number; title: string };
type Message = { type: 'changed' } | { type: 'ready' } | { type: 'task'; task: Task } | { type: 'log' };

const noHttp = jest.fn().mockImplementation(async () => {
  throw new Error('no request expected');
}) as unknown as AxiosInstance;

const tasks = createResource<Task>()({
  name: 'tasks', route: '/tasks', axios: noHttp, actions: { getList: true },
  live: { select: (m: Message): LiveChange<Task> | undefined => (m.type === 'task' ? { upsert: m.task } : undefined) },
});

const read = (m: Message): Reading => (m.type === 'changed' ? 'resync' : undefined);

const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const invalidated = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated ?? false;

let restore: () => void;
beforeEach(() => {
  restore = installFakeWebSocket();
});
afterEach(() => restore());

const sockets = () => FakeWebSocket.instances;
const latest = () => FakeWebSocket.latest();
/** Sockets the hook hasn't closed. */
const live = () => sockets().filter((s) => s.closeCalls.length === 0);

type Props = { url: string; client: QueryClient; scope?: ResourceScope; options: Partial<FollowSocketOptions<Message>> };

function render(initial: Props, strict = false) {
  return renderHook(
    ({ url, options }: Props) => useFollowSocket<Message>(url, { resources: [tasks], read, ...options }),
    {
      initialProps: initial,
      wrapper: ({ children }) => {
        // the wrapper reads the current props through the hook's rerender
        return (
          <QueryClientProvider client={current.client}>
            <ResourceScopeProvider scope={current.scope}>{children}</ResourceScopeProvider>
          </QueryClientProvider>
        );
      },
      reactStrictMode: strict,
    },
  );
}
let current: Props;
function mount(props: Props, strict = false) {
  current = props;
  const result = render(props, strict);
  return {
    ...result,
    update: (next: Partial<Props>) => {
      current = { ...current, ...next };
      result.rerender(current);
    },
  };
}

describe('useFollowSocket', () => {
  it('one socket on mount, none after unmount', () => {
    const { unmount } = mount({ url: 'ws://x', client: makeClient(), options: {} });
    expect(live()).toHaveLength(1);
    unmount();
    expect(live()).toHaveLength(0);
  });

  it('without ready, the open refreshes the resources', () => {
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    mount({ url: 'ws://x', client, options: {} });
    act(() => latest().open());
    expect(invalidated(client, tasks.keys.list())).toBe(true);
  });

  it('with ready, only the ready message refreshes, and it does not reach onMessage', () => {
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    const onMessage = jest.fn();
    mount({ url: 'ws://x', client, options: { ready: (m) => m.type === 'ready', onMessage } });
    act(() => latest().open());
    expect(invalidated(client, tasks.keys.list())).toBe(false);
    act(() => latest().message({ type: 'ready' }));
    expect(invalidated(client, tasks.keys.list())).toBe(true);
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('onMessage gets every other message, with handled', () => {
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    const onMessage = jest.fn();
    mount({ url: 'ws://x', client, options: { live: [tasks], onMessage } });
    act(() => latest().open());
    act(() => latest().message({ type: 'task', task: { id: 1, title: 'a' } }));
    act(() => latest().message({ type: 'log' }));
    act(() => latest().message({ type: 'changed' }));
    expect(onMessage.mock.calls).toEqual([
      [{ type: 'task', task: { id: 1, title: 'a' } }, true],
      [{ type: 'log' }, false],
      [{ type: 'changed' }, true],
    ]);
    expect(client.getQueryData(tasks.keys.list())).toEqual([{ id: 1, title: 'a' }]);
  });

  it('a re-render with new functions and arrays keeps the socket and uses the new read', () => {
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    const first = jest.fn((): Reading => undefined);
    const { update } = mount({ url: 'ws://x', client, options: { read: first, waits: [100] } });
    const second = jest.fn((): Reading => 'resync');
    update({ options: { read: second, waits: [200], resources: [tasks] } as never });
    expect(sockets()).toHaveLength(1);
    act(() => latest().open());
    act(() => latest().message({ type: 'log' }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalled();
  });

  it('a new url, scope or client replaces the socket; an equal scope does not', () => {
    const client = makeClient();
    const { update } = mount({ url: 'ws://x', client, scope: { user: 1 }, options: {} });
    expect(sockets()).toHaveLength(1);
    update({ scope: { user: 1 } });
    expect(sockets()).toHaveLength(1);
    update({ scope: { user: 2 } });
    expect(sockets()).toHaveLength(2);
    update({ url: 'ws://y' });
    expect(sockets()).toHaveLength(3);
    const next = makeClient();
    update({ client: next });
    expect(sockets()).toHaveLength(4);
    expect(live()).toHaveLength(1);

    next.setQueryData(tasks.keys.list(undefined, { user: 2 }), []);
    client.setQueryData(tasks.keys.list(undefined, { user: 2 }), []);
    act(() => latest().open());
    expect(invalidated(next, tasks.keys.list(undefined, { user: 2 }))).toBe(true);
    expect(invalidated(client, tasks.keys.list(undefined, { user: 2 }))).toBe(false);
  });

  it('a reconnect uses the latest resources and live', () => {
    jest.useFakeTimers();
    try {
      const projects = createResource<{ id: number }>()({
        name: 'projects', route: '/projects', axios: noHttp, actions: { getList: true },
      });
      const client = makeClient();
      const { update } = mount({ url: 'ws://x', client, options: { waits: [100] } });
      update({ options: { waits: [100], resources: [projects] } as never });
      expect(sockets()).toHaveLength(1);    // a new array doesn't reconnect by itself
      act(() => latest().serverClose());
      act(() => { jest.advanceTimersByTime(100); });
      expect(sockets()).toHaveLength(2);

      client.setQueryData(tasks.keys.list(), []);
      client.setQueryData(projects.keys.list(), []);
      act(() => latest().open());
      expect(invalidated(client, projects.keys.list())).toBe(true);
      expect(invalidated(client, tasks.keys.list())).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('enabled: false stops the socket and disposes the follower', () => {
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    const { update } = mount({ url: 'ws://x', client, options: {} });
    const first = latest();
    update({ options: { enabled: false } });
    expect(live()).toHaveLength(0);
    first.open();
    first.message({ type: 'changed' });
    expect(invalidated(client, tasks.keys.list())).toBe(false);
    update({ options: { enabled: true } });
    expect(live()).toHaveLength(1);
  });

  it("StrictMode leaves one socket, and the first mount's follower stays inert", () => {
    const client = makeClient();
    client.setQueryData(tasks.keys.list(), []);
    mount({ url: 'ws://x', client, options: {} }, true);
    expect(sockets()).toHaveLength(2);       // mounted, cleaned up, mounted again
    expect(live()).toHaveLength(1);
    const discarded = sockets().filter((s) => s.closeCalls.length > 0);
    for (const socket of discarded) {
      socket.open();
      socket.message({ type: 'changed' });
    }
    expect(invalidated(client, tasks.keys.list())).toBe(false);
  });
});

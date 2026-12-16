import { QueryClient } from '@tanstack/react-query';
import type { AxiosInstance } from 'axios';
import { createResource, follow, type Follower, type Reading } from '../src';

// -- The README's SSE example, as written there ------------------------------

type AppEvent = { kind: 'task.changed'; id: number } | { kind: 'resync' };

const parse = (data: string): unknown => {
  try { return data ? JSON.parse(data) : undefined; } catch { return undefined; }
};
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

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

function followEvents(url: string, follower: Follower<AppEvent>) {
  const source = new EventSource(url);
  source.addEventListener('ready', guarded(() => follower.connected()));
  for (const kind of Object.keys(parsers) as AppEvent['kind'][]) {
    source.addEventListener(kind, guarded((event) => {
      const message = parsers[kind](event.data);
      if (message) follower.receive(message);
      else console.warn(`ignored a ${kind} event with an invalid payload`, event.data);
    }));
  }
  return () => {
    source.close();
    follower.dispose();
  };
}

// -- A fake EventSource --------------------------------------------------------

class FakeEventSource {
  static latest: FakeEventSource;
  closed = false;
  private listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.latest = this;
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data = '') {
    for (const listener of this.listeners.get(type) ?? []) listener(new MessageEvent(type, { data }));
  }
}

const noHttp = jest.fn() as unknown as AxiosInstance;
const tasks = createResource<{ id: number }>()({ name: 'tasks', route: '/tasks', axios: noHttp, actions: { getList: true, get: true } });

const read = (m: AppEvent): Reading =>
  m.kind === 'task.changed' ? { invalidate: [tasks.keys.detail(m.id), tasks.keys.list()] } : 'resync';

let original: unknown;
let warn: jest.SpyInstance;
let error: jest.SpyInstance;
beforeEach(() => {
  original = (globalThis as any).EventSource;
  (globalThis as any).EventSource = FakeEventSource;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  error = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  (globalThis as any).EventSource = original;
  warn.mockRestore();
  error.mockRestore();
});

function setup(followerRead = read) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(tasks.keys.detail(7), { id: 7 });
  client.setQueryData(tasks.keys.list(), []);
  const receive = jest.fn();
  const follower = follow<AppEvent>({ queryClient: client, resources: [tasks], read: followerRead });
  const spied: Follower<AppEvent> = {
    connected: follower.connected,
    receive: (m) => { receive(m); return follower.receive(m); },
    dispose: follower.dispose,
  };
  const stop = followEvents('/events', spied);
  const invalidated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated ?? false;
  return { client, receive, stop, invalidated, source: FakeEventSource.latest, follower };
}

describe('the SSE adapter example', () => {
  it('a valid task.changed invalidates that detail and the list', () => {
    const { source, receive, invalidated } = setup();
    source.emit('task.changed', '{"id": 7}');
    expect(receive).toHaveBeenCalledWith({ kind: 'task.changed', id: 7 });
    expect(invalidated(tasks.keys.detail(7))).toBe(true);
    expect(invalidated(tasks.keys.list())).toBe(true);
  });

  it('kind comes from the event name; extra fields are not copied', () => {
    const { source, receive } = setup();
    source.emit('task.changed', '{"id": 7, "kind": "resync", "extra": 1}');
    expect(receive).toHaveBeenCalledWith({ kind: 'task.changed', id: 7 });
  });

  it.each([
    ['malformed JSON', '{"id": '],
    ['an empty payload', ''],
    ['null', 'null'],
    ['an array', '[]'],
    ['an empty object', '{}'],
    ['a string', '"7"'],
    ['a number', '7'],
    ['a string id', '{"id": "7"}'],
    ['a null id', '{"id": null}'],
    ['a fractional id', '{"id": 7.5}'],
    ['an object id', '{"id": {}}'],
  ])('rejects %s: nothing invalidated, a warning', (_, data) => {
    const { source, receive, invalidated } = setup();
    source.emit('task.changed', data);
    expect(receive).not.toHaveBeenCalled();
    expect(invalidated(tasks.keys.detail(7))).toBe(false);
    expect(invalidated(tasks.keys.list())).toBe(false);
    expect(warn).toHaveBeenCalled();
  });

  it.each([['no payload', ''], ['any payload', '{"x": [1]}'], ['malformed', '{']])('resync works with %s', (_, data) => {
    const { source, invalidated } = setup();
    source.emit('resync', data);
    expect(invalidated(tasks.keys.list())).toBe(true);
  });

  it('ready calls connected()', () => {
    const { source, invalidated } = setup();
    source.emit('ready');
    expect(invalidated(tasks.keys.list())).toBe(true);
  });

  it('a throw from the follower is caught and logged, in an event handler; later events still work', () => {
    let fail = true;
    const throwing = (m: AppEvent): Reading => {
      if (fail) throw new Error('boom');
      return read(m);
    };
    const { source, invalidated } = setup(throwing);
    source.emit('task.changed', '{"id": 7}');
    expect(error).toHaveBeenCalledWith(new Error('boom'));
    fail = false;
    source.emit('task.changed', '{"id": 7}');
    expect(invalidated(tasks.keys.detail(7))).toBe(true);
  });

  it('a throw in the ready handler is caught', () => {
    const { source } = setup();
    const failing: Follower<AppEvent> = {
      connected: () => { throw new Error('ready failed'); },
      receive: () => false,
      dispose: () => {},
    };
    followEvents('/events', failing);
    expect(() => FakeEventSource.latest.emit('ready')).not.toThrow();
    expect(error).toHaveBeenCalledWith(new Error('ready failed'));
    expect(source).not.toBe(FakeEventSource.latest);
  });

  it('cleanup closes the source and disposes the follower', () => {
    const { source, stop, invalidated } = setup();
    stop();
    expect(source.closed).toBe(true);
    source.emit('resync');
    expect(invalidated(tasks.keys.list())).toBe(false);
  });
});

describe('packaging', () => {
  it('the main entry imports neither the socket subpath nor websocket-ts', () => {
    jest.isolateModules(() => {
      jest.doMock('websocket-ts', () => {
        throw new Error('the main entry imported websocket-ts');
      });
      expect(() => require('../src')).not.toThrow();
    });
  });
});

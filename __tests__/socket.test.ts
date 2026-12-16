import { connectSocket } from '../src/socket';
import { FakeWebSocket, installFakeWebSocket } from './fakeWebSocket';

let restore: () => void;
beforeEach(() => {
  jest.useFakeTimers();
  restore = installFakeWebSocket();
});
afterEach(() => {
  restore();
  jest.useRealTimers();
});

const sockets = () => FakeWebSocket.instances;
const latest = () => FakeWebSocket.latest();
const quiet = { onError: () => {} };

/** Advances by `ms` and says whether a new socket was created then. */
const reconnectsAfter = (ms: number) => {
  const before = sockets().length;
  jest.advanceTimersByTime(ms - 1);
  if (sockets().length !== before) return false;
  jest.advanceTimersByTime(1);
  return sockets().length === before + 1;
};

describe('connectSocket: reconnecting', () => {
  it('waits grow and the last repeats', () => {
    connectSocket('ws://x', { waits: [100, 200, 500] });
    latest().serverClose();
    expect(reconnectsAfter(100)).toBe(true);
    latest().serverClose();
    expect(reconnectsAfter(200)).toBe(true);
    latest().serverClose();
    expect(reconnectsAfter(500)).toBe(true);
    latest().serverClose();
    expect(reconnectsAfter(500)).toBe(true);
  });

  it('a fixed wait repeats', () => {
    connectSocket('ws://x', { waits: [300] });
    for (let i = 0; i < 3; i++) {
      latest().serverClose();
      expect(reconnectsAfter(300)).toBe(true);
    }
  });

  it('a server that opens and closes at once is not retried at the shortest wait until settled()', () => {
    const socket = connectSocket('ws://x', { waits: [100, 200, 500] });
    latest().open();
    latest().serverClose();
    expect(reconnectsAfter(100)).toBe(true);
    latest().open();                         // opens after a retry: websocket-ts would reset here
    latest().serverClose();
    expect(reconnectsAfter(200)).toBe(true); // still growing: the socket never settles by itself
    latest().open();
    latest().message({ hello: true });       // nor on a message
    latest().serverClose();
    expect(reconnectsAfter(500)).toBe(true);

    latest().open();
    socket.settled();
    latest().serverClose();
    expect(reconnectsAfter(100)).toBe(true);
  });

  it('stops on 4000–4999 by default and retries 1006', () => {
    connectSocket('ws://x', { waits: [100] });
    latest().serverClose(1006);
    expect(reconnectsAfter(100)).toBe(true);
    latest().serverClose(4403);
    jest.advanceTimersByTime(10_000);
    expect(sockets()).toHaveLength(2);
  });

  it('onClose decides: false stops, true retries a 4xxx', () => {
    const decide = jest.fn((code: number) => code === 4400);
    connectSocket('ws://x', { waits: [100], onClose: decide });
    latest().serverClose(4400);
    expect(reconnectsAfter(100)).toBe(true);
    latest().serverClose(1006);
    jest.advanceTimersByTime(10_000);
    expect(sockets()).toHaveLength(2);
    expect(decide).toHaveBeenCalledWith(1006);
  });
});

describe('connectSocket: stop', () => {
  it('during a wait opens nothing', () => {
    const socket = connectSocket('ws://x', { waits: [100] });
    latest().serverClose();
    socket.stop();
    jest.advanceTimersByTime(10_000);
    expect(sockets()).toHaveLength(1);
  });

  it('no handler runs after it returns, onClose included', () => {
    const onMessage = jest.fn();
    const onClose = jest.fn(() => true);
    const onOpen = jest.fn();
    const socket = connectSocket('ws://x', { onOpen, onMessage, onClose });
    const ws = latest();
    socket.stop();
    expect(ws.closeCalls).toEqual([1000]);
    ws.open();
    ws.message({ a: 1 });
    ws.serverClose(1000);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    jest.advanceTimersByTime(60_000);
    expect(sockets()).toHaveLength(1);
  });

  it('twice closes once', () => {
    const socket = connectSocket('ws://x');
    socket.stop();
    socket.stop();
    expect(latest().closeCalls).toEqual([1000]);
  });
});

describe('connectSocket: messages', () => {
  it('parses JSON, drops what is not JSON', () => {
    const onMessage = jest.fn();
    connectSocket('ws://x', { onMessage });
    latest().open();
    latest().message({ type: 'changed' });
    latest().message('not json {');
    expect(onMessage.mock.calls).toEqual([[{ type: 'changed' }]]);
  });

  it('send is JSON while open, false otherwise', () => {
    const socket = connectSocket('ws://x');
    expect(socket.send({ a: 1 })).toBe(false);
    expect(socket.isOpen()).toBe(false);
    latest().open();
    expect(socket.isOpen()).toBe(true);
    expect(socket.send({ a: 1 })).toBe(true);
    expect(latest().sent).toEqual(['{"a":1}']);
    socket.stop();
    expect(socket.send({ a: 2 })).toBe(false);
  });

  it('onOpen gets send, on every open', () => {
    const opened: number[] = [];
    connectSocket('ws://x', { waits: [100], onOpen: (send) => { opened.push(1); send({ after: 7 }); } });
    latest().open();
    expect(latest().sent).toEqual(['{"after":7}']);
    latest().serverClose();
    jest.advanceTimersByTime(100);
    latest().open();
    expect(opened).toHaveLength(2);
  });

  it('a throw from a handler goes to onError and the socket keeps running', () => {
    const onError = jest.fn();
    const seen: unknown[] = [];
    connectSocket('ws://x', {
      onError,
      onMessage: (m) => {
        seen.push(m);
        if ((m as { bad?: boolean }).bad) throw new Error('bad');
      },
    });
    latest().open();
    latest().message({ bad: true });
    latest().message({ ok: true });
    expect(onError).toHaveBeenCalledWith(new Error('bad'));
    expect(seen).toEqual([{ bad: true }, { ok: true }]);
  });

  it("a replaced socket's late events reach nothing and schedule nothing", () => {
    const onMessage = jest.fn();
    connectSocket('ws://x', { ...quiet, waits: [100], onMessage });
    const first = latest();
    first.serverClose();
    jest.advanceTimersByTime(100);
    expect(sockets()).toHaveLength(2);
    first.message({ late: true });
    first.serverClose();
    jest.advanceTimersByTime(10_000);
    expect(onMessage).not.toHaveBeenCalled();
    expect(sockets()).toHaveLength(2);
  });
});

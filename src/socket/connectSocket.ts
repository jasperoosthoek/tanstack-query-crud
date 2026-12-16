import { Websocket, WebsocketEvent, type Backoff } from 'websocket-ts';

export type SocketOptions = {
  /** Every open; e.g. send a cursor as the first frame. */
  onOpen?: (send: (value: unknown) => boolean) => void;
  /** Each message, parsed as JSON. A message that isn't JSON is dropped. */
  onMessage?: (message: unknown) => void;
  /** Whether to reconnect after a close. Default: not for 4000–4999 (the app's refusals), else yes. */
  onClose?: (code: number) => boolean;
  /** A throw from onOpen, onMessage or onClose. The socket keeps running. Default: console.error. */
  onError?: (error: unknown) => void;
  /** The waits between reconnects, in ms; the last repeats. Default: 1, 2, 5, 10, then 30 s. */
  waits?: readonly number[];
};

export type Socket = {
  /** Sends `value` as JSON. False while not open or after stop(): dropped, never queued. */
  send: (value: unknown) => boolean;
  isOpen: () => boolean;
  /** The connection works: the next close starts at the first wait again. */
  settled: () => void;
  /** No handler runs again, nothing reconnects, a pending wait is cancelled. */
  stop: () => void;
};

export const DEFAULT_WAITS: readonly number[] = [1000, 2000, 5000, 10000, 30000];

/** The default `onClose`: the app's own close codes (4000–4999) are refusals, not retried. */
export const retriesByDefault = (code: number): boolean => code < 4000 || code > 4999;

const OPEN = 1;

/**
 * The waits, the last repeating. websocket-ts resets its backoff on each open
 * after a retry, which would settle on every open, also for a server that
 * accepts and closes at once: here `reset()` does nothing, and only `settle()`
 * starts the waits over.
 */
class SettledBackoff implements Backoff {
  private index = 0;
  private count = 0;
  private readonly waits: readonly number[];

  constructor(waits: readonly number[]) {
    this.waits = waits;
  }

  get retries() {
    return this.count;
  }

  get current() {
    return this.waits[Math.min(this.index, this.waits.length - 1)];
  }

  next() {
    const wait = this.current;
    this.index += 1;
    this.count += 1;
    return wait;
  }

  reset() {}

  settle() {
    this.index = 0;
  }
}

/**
 * One WebSocket that reconnects with growing waits (websocket-ts). Knows
 * nothing of queries: a follower, or anything else, goes in the handlers.
 */
export function connectSocket(url: string, options: SocketOptions = {}): Socket {
  const { onOpen, onMessage, onClose = retriesByDefault, onError = console.error } = options;
  const waits = options.waits && options.waits.length > 0 ? options.waits : DEFAULT_WAITS;
  const backoff = new SettledBackoff(waits);
  let stopped = false;

  const guarded = (handler: () => void) => {
    try {
      handler();
    } catch (error) {
      onError(error);
    }
  };

  const ws = new Websocket(url, undefined, { retry: { backoff } });

  const isOpen = () => !stopped && ws.readyState === OPEN;
  const send = (value: unknown) => {
    if (!isOpen()) return false;
    ws.send(JSON.stringify(value));
    return true;
  };

  ws.addEventListener(WebsocketEvent.open, () => {
    if (stopped) return;
    guarded(() => onOpen?.(send));
  });

  ws.addEventListener(WebsocketEvent.message, (_, event) => {
    if (stopped) return;
    let message: unknown;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    guarded(() => onMessage?.(message));
  });

  ws.addEventListener(WebsocketEvent.close, (_, event) => {
    if (stopped) return;
    let retry = true;
    guarded(() => {
      retry = onClose(event.code);
    });
    // close() from a close listener prevents websocket-ts's retry and cancels its timer
    if (!retry) ws.close();
  });

  return {
    send,
    isOpen,
    settled: () => backoff.settle(),
    stop: () => {
      if (stopped) return;
      stopped = true;
      ws.close(1000);
    },
  };
}

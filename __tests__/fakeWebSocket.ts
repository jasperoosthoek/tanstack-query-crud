/**
 * A fake browser WebSocket for tests: websocket-ts calls the global
 * `WebSocket`, so tests install this one (`installFakeWebSocket()`) and drive
 * each instance by hand: `open()`, `message()`, `serverClose()`.
 */
export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  binaryType: BinaryType = 'blob';
  sent: string[] = [];
  closeCalls: (number | undefined)[] = [];
  private listeners = new Map<string, Set<(event: Event) => void>>();

  constructor(readonly url: string, readonly protocols?: string | string[]) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
  }

  /** The client's close(): the close event comes later, from `serverClose()` or `closed()`. */
  close(code?: number) {
    this.closeCalls.push(code);
    if (this.readyState !== FakeWebSocket.CLOSED) this.readyState = FakeWebSocket.CLOSING;
  }

  private emit(type: string, event: Event) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.emit('open', new Event('open'));
  }

  message(data: unknown) {
    this.emit('message', new MessageEvent('message', { data: typeof data === 'string' ? data : JSON.stringify(data) }));
  }

  serverClose(code = 1006) {
    this.readyState = FakeWebSocket.CLOSED;
    const event = new Event('close') as Event & { code: number };
    Object.defineProperty(event, 'code', { value: code });
    this.emit('close', event);
  }

  get listenerCount() {
    let count = 0;
    for (const set of this.listeners.values()) count += set.size;
    return count;
  }

  static latest() {
    return FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  }
}

/** Installs the fake as the global `WebSocket`; returns the restore function. */
export function installFakeWebSocket() {
  const original = (globalThis as any).WebSocket;
  FakeWebSocket.instances = [];
  (globalThis as any).WebSocket = FakeWebSocket;
  return () => {
    (globalThis as any).WebSocket = original;
  };
}

// @jasperoosthoek/tanstack-query-crud/socket: a reconnecting WebSocket (websocket-ts)
// and a hook that follows a server's stream with it.
export { connectSocket, DEFAULT_WAITS, retriesByDefault } from './connectSocket';
export type { Socket, SocketOptions } from './connectSocket';
export { useFollowSocket } from './useFollowSocket';
export type { FollowSocketOptions } from './useFollowSocket';

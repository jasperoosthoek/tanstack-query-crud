import { useEffect, useLayoutEffect, useRef } from 'react';
import { hashKey, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { follow, type FollowedLive, type FollowedResource, type Follower, type Reading } from '../follow';
import { useResourceScope } from '../scope';
import type { ResourceScope } from '../types';
import { connectSocket, retriesByDefault, type SocketOptions } from './connectSocket';

export type FollowSocketOptions<M> = {
  /** Refreshed when the server follows this client, and on a resync. */
  resources: readonly (FollowedResource | QueryKey)[];
  /** What a message means (see `follow`). */
  read: (message: M) => Reading;
  live?: readonly FollowedLive<M>[];
  /** Default: the nearest `ResourceScopeProvider`'s scope. */
  scope?: ResourceScope;
  /** The server's `ready` message. Omitted: the open is the moment the server follows. */
  ready?: (message: M) => boolean;
  /** Default true; false stops the socket. */
  enabled?: boolean;
  onOpen?: SocketOptions['onOpen'];
  /** Every message but `ready`, with whether the follower did something with it. */
  onMessage?: (message: M, handled: boolean) => void;
  onClose?: SocketOptions['onClose'];
  onError?: SocketOptions['onError'];
  waits?: readonly number[];
};

/**
 * Follows a server's WebSocket stream while mounted: a socket (reconnecting)
 * and a follower for this component's `QueryClient` and scope. Mount once per
 * stream, near the root. Reconnects only when `url`, `scope`, the client or
 * `enabled` changes; new functions or arrays on a render don't.
 */
export function useFollowSocket<M>(url: string, options: FollowSocketOptions<M>): void {
  const queryClient = useQueryClient();
  const providerScope = useResourceScope();
  const scope = 'scope' in options ? options.scope : providerScope;
  const enabled = options.enabled ?? true;

  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });

  const scopeHash = scope === undefined ? '' : hashKey([scope]);

  useEffect(() => {
    if (!enabled) return;
    // One follower per connection, made at its open from the latest committed
    // `resources` and `live`: a change to them takes effect on the next connection.
    let follower: Follower<M> | undefined;
    const followed = () => {
      socket.settled();
      follower?.connected();
    };
    const socket = connectSocket(url, {
      waits: latest.current.waits,
      onOpen: (send) => {
        follower?.dispose();
        const current = latest.current;
        follower = follow<M>({
          queryClient,
          scope,
          resources: current.resources,
          read: (message) => latest.current.read(message),
          live: current.live,
        });
        current.onOpen?.(send);
        if (!current.ready) followed();
      },
      onMessage: (raw) => {
        const message = raw as M;
        if (latest.current.ready?.(message)) {
          followed();
          return;
        }
        const handled = follower?.receive(message) ?? false;
        latest.current.onMessage?.(message, handled);
      },
      onClose: (code) => (latest.current.onClose ?? retriesByDefault)(code),
      onError: (error) => (latest.current.onError ?? console.error)(error),
    });
    return () => {
      socket.stop();
      follower?.dispose();
    };
    // `scope` is compared by value through its hash; the latest options come from the ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, scopeHash, queryClient, enabled]);
}

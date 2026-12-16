// Type tests for follow()'s live entries: checked by `tsc --noEmit` (types.test.ts). Nothing here runs.
import type { AxiosInstance } from 'axios';
import type { QueryClient } from '@tanstack/react-query';
import { createResource, follow, withContext } from '../src';
import type { LiveChange } from '../src';

type Task = { id: number };
type Message = { task: Task };

declare const axios: AxiosInstance;
declare const queryClient: QueryClient;

const select = (m: Message): LiveChange<Task> => ({ upsert: m.task });

const plain = createResource<Task>()({
  name: 'plain', route: '/plain', axios, actions: { getList: true },
  live: { select },
});

const ordered = createResource<Task>()({
  name: 'ordered', route: '/ordered', axios, actions: { getList: true },
  live: { select, accept: (_change: LiveChange<Task>, context: { mark: number }) => context.mark > 0 },
});

const read = () => undefined;

// No context needed: bare.
follow<Message>({ queryClient, resources: [], read, live: [plain] });

// A required context: with it.
follow<Message>({ queryClient, resources: [], read, live: [withContext(ordered, () => ({ mark: 1 }))] });

// @ts-expect-error: the context's shape must fit accept's
withContext(ordered, () => ({ wrong: true }));

// @ts-expect-error: a field of the wrong type
withContext(ordered, () => ({ mark: 'one' }));

// @ts-expect-error: the old object form is gone
follow<Message>({ queryClient, resources: [], read, live: [{ resource: ordered, context: () => ({ mark: 1 }) }] });

// @ts-expect-error: accept requires a context, so the resource can't be given bare
follow<Message>({ queryClient, resources: [], read, live: [ordered] });

// @ts-expect-error: a resource without live
follow<Message>({ queryClient, resources: [], read, live: [createResource<Task>()({ name: 'x', route: '/x', axios })] });

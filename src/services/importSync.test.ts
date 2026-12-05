/**
 * Import-specific persistence/sync tests. Supabase is mocked to record the
 * batches, and storage runs through the app's localStorage fallback (Node has
 * no IndexedDB), so these tests exercise the real batch and hold code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '../types/calendar';
import {
  applyStoredEventsPatch,
  loadStoredEvents,
  loadCustomCategories,
} from './storage';
import { getPendingSyncCount } from './cloudSync';

interface RecordedCall {
  table: string;
  method: string;
  payload?: unknown;
  options?: { onConflict?: string };
}

const mockState = vi.hoisted(() => {
  const state = {
    calls: [] as RecordedCall[],
    upsertReject: null as unknown,
    eventsRows: [] as Array<Record<string, unknown>>,
  };

  function builder(table: string) {
    const ops: string[] = [];
    let inIds: string[] | null = null;

    const respond = (): Promise<{ data?: unknown; error: unknown }> => {
      if (ops.includes('upsert')) {
        if (state.upsertReject) return Promise.reject(state.upsertReject);
        return Promise.resolve({ data: null, error: null });
      }
      if (table === 'events' && ops.includes('select')) {
        const selectedIds: string[] | null = inIds;
        const rows = selectedIds
          ? state.eventsRows.filter((row) =>
              selectedIds.includes(String(row.id))
            )
          : [...state.eventsRows];
        return Promise.resolve({ data: rows, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    };

    const b: Record<string, unknown> = {};
    const chain = (op: string) => {
      b[op] = (...args: unknown[]) => {
        if (op === 'upsert') {
          state.calls.push({
            table,
            method: op,
            payload: args[0],
            options: args[1] as { onConflict?: string },
          });
        } else if (op === 'in' && args[0] === 'id') {
          inIds = (args[1] as string[]).map(String);
        } else if (op === 'select' || op === 'delete') {
          state.calls.push({ table, method: op });
        }
        ops.push(op);
        return b;
      };
    };
    for (const op of [
      'upsert',
      'insert',
      'select',
      'update',
      'delete',
      'eq',
      'is',
      'in',
    ]) {
      chain(op);
    }
    b.maybeSingle = () => respond();
    b.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown
    ) => respond().then(onFulfilled, onRejected);
    return b;
  }

  const client = {
    from: (table: string) => builder(table),
    storage: {
      from: () => ({
        upload: async () => ({ data: {}, error: null }),
        remove: async () => ({ data: {}, error: null }),
        createSignedUrl: async () => ({
          data: { signedUrl: 'https://example.test/signed' },
          error: null,
        }),
      }),
    },
  };

  return { state, client };
});

vi.mock('./supabase', () => ({
  supabase: mockState.client,
  isSupabaseConfigured: true,
}));

import {
  loadCloudDeletedEventIds,
  persistEventsBatchWithHold,
  syncUpsertEventsBatch,
} from './cloudSync';
import { isSyncHeld } from '../utils/syncHold';

const USER = 'user-1';

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'evt-1',
    title: 'Imported event',
    start: '2026-12-03T09:00',
    end: '2026-12-03T10:00',
    allDay: false,
    category: 'class-sched',
    location: '',
    description: '',
    recurrence: 'none',
    createdAt: '2026-12-03T08:00:00.000Z',
    updatedAt: '2026-12-03T08:00:00.000Z',
    ...overrides,
  };
}

function installLocalStorage(): void {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, String(value));
    },
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  });
}

beforeEach(() => {
  installLocalStorage();
  mockState.state.calls = [];
  mockState.state.upsertReject = null;
  mockState.state.eventsRows = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('import batch sync payloads', () => {
  it('upserts 100-row mapped payloads with user_id,id conflicts and no holds', async () => {
    const events = Array.from({ length: 205 }, (_, index) =>
      makeEvent({
        id: `evt-${index}`,
        title: `Imported ${index}`,
        syncHold: 'device-only',
        holdOwnerId: 'must-not-be-sent',
      })
    );

    const result = await syncUpsertEventsBatch(USER, events, {
      includeCreatedAt: true,
    });

    const upserts = mockState.state.calls.filter(
      (call) => call.method === 'upsert'
    );
    expect(upserts).toHaveLength(3);
    expect(
      upserts.map((call) => (call.payload as unknown[]).length)
    ).toEqual([100, 100, 5]);
    for (const call of upserts) {
      expect(call.options).toEqual({ onConflict: 'user_id,id' });
      for (const payload of call.payload as Array<Record<string, unknown>>) {
        expect(payload.deleted_at).toBeNull();
        expect(payload).not.toHaveProperty('syncHold');
        expect(payload).not.toHaveProperty('holdOwnerId');
        expect(payload).not.toHaveProperty('sync_hold');
        expect(payload).not.toHaveProperty('hold_owner_id');
      }
    }
    expect(result).toHaveLength(205);
  });

  it('sends deleted_at null when restoring a soft-deleted item', async () => {
    await syncUpsertEventsBatch(USER, [makeEvent({ id: 'restore-me' })], {
      includeCreatedAt: true,
    });

    const upsert = mockState.state.calls.find(
      (call) => call.method === 'upsert'
    );
    const payload = (upsert?.payload as Array<Record<string, unknown>>)[0];
    expect(payload.id).toBe('restore-me');
    expect(payload.deleted_at).toBeNull();
  });

  it('reads server tombstones for preview without writing', async () => {
    mockState.state.eventsRows = [
      { id: 'deleted', deleted_at: '2026-12-01T00:00:00.000Z' },
      { id: 'active', deleted_at: null },
    ];

    const deleted = await loadCloudDeletedEventIds(USER, [
      'deleted',
      'active',
      'missing',
    ]);

    expect([...deleted]).toEqual(['deleted']);
    expect(
      mockState.state.calls.filter((call) => call.method === 'upsert')
    ).toHaveLength(0);
  });
});

describe('import creation and offline holds', () => {
  it('uses the normal online creation/sync path for signed-in users', async () => {
    const [stored] = await persistEventsBatchWithHold(
      USER,
      [makeEvent({ id: 'online-new' })],
      {
        online: true,
        includeCreatedAt: true,
        creatingIds: new Set(['online-new']),
      }
    );

    expect(stored.syncHold).toBeUndefined();
    expect(
      mockState.state.calls.filter((call) => call.method === 'upsert')
    ).toHaveLength(1);
    expect(getPendingSyncCount(USER)).toBe(0);
  });

  it('holds newly imported offline items instead of queueing them', async () => {
    const [stored] = await persistEventsBatchWithHold(
      USER,
      [makeEvent({ id: 'offline-new' })],
      {
        online: false,
        creatingIds: new Set(['offline-new']),
      }
    );

    expect(stored.syncHold).toBe('pending');
    expect(stored.holdOwnerId).toBe(USER);
    expect(getPendingSyncCount(USER)).toBe(0);
    expect(
      mockState.state.calls.filter((call) => call.method === 'upsert')
    ).toHaveLength(0);

    const persisted = await loadStoredEvents(loadCustomCategories());
    expect(persisted.find((event) => event.id === 'offline-new')?.syncHold).toBe(
      'pending'
    );
  });

  it('turns a network-failed first upload into the existing offline hold', async () => {
    mockState.state.upsertReject = new TypeError('Failed to fetch');

    const [stored] = await persistEventsBatchWithHold(
      USER,
      [makeEvent({ id: 'network-fail' })],
      {
        online: true,
        creatingIds: new Set(['network-fail']),
      }
    );

    expect(isSyncHeld(stored)).toBe(true);
    expect(stored.syncHold).toBe('pending');
    expect(getPendingSyncCount(USER)).toBe(0);
  });

  it('never deletes local items that are absent from the import', async () => {
    await applyStoredEventsPatch(
      [
        makeEvent({ id: 'keep-a', title: 'A' }),
        makeEvent({ id: 'keep-b', title: 'B' }),
      ],
      []
    );

    await persistEventsBatchWithHold(
      null,
      [
        makeEvent({ id: 'keep-a', title: 'A updated' }),
        makeEvent({ id: 'new-c', title: 'C' }),
      ],
      {
        online: false,
        creatingIds: new Set(['new-c']),
      }
    );

    const persisted = await loadStoredEvents(loadCustomCategories());
    expect(persisted.map((event) => event.id).sort()).toEqual([
      'keep-a',
      'keep-b',
      'new-c',
    ]);
    expect(
      persisted.find((event) => event.id === 'keep-b')?.title
    ).toBe('B');
  });

  it('writes logged-out imports locally without hold or sync queue state', async () => {
    const imported = makeEvent({ id: 'local-only' });
    const [stored] = await persistEventsBatchWithHold(null, [imported], {
      online: false,
      creatingIds: new Set(['local-only']),
    });

    expect(stored).toEqual(imported);
    expect(stored.syncHold).toBeUndefined();
    expect(getPendingSyncCount(null)).toBe(0);
    expect(
      mockState.state.calls.filter((call) => call.method === 'upsert')
    ).toHaveLength(0);

    const persisted = await loadStoredEvents(loadCustomCategories());
    expect(persisted.map((event) => event.id)).toContain('local-only');
  });
});

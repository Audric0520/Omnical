/**
 * Integration tests for the offline-created items hold ("Save offline changes
 * to your account?"). The Supabase client is mocked to record every call and
 * the sync queue runs against an in-memory localStorage shim (Node env).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarEvent } from '../types/calendar';
import { DEFAULT_CATEGORY_TAGS } from '../constants/categories';

interface RecordedCall {
  table: string;
  method: string;
  payload?: Record<string, unknown>;
}

const mockState = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{
      table: string;
      method: string;
      payload?: Record<string, unknown>;
    }>,
    /** Raw rejection for the next events upsert (simulated network failure). */
    upsertReject: null as unknown,
    /** Rows returned by `from('events').select('*')` during a pull. */
    eventsRows: [] as Array<Record<string, unknown>>,
    settingsRow: null as Record<string, unknown> | null,
  };

  function builder(table: string) {
    const ops: string[] = [];
    const respond = (): Promise<{
      data?: unknown;
      error: unknown;
    }> => {
      if (ops.includes('upsert')) {
        if (state.upsertReject) {
          return Promise.reject(state.upsertReject);
        }
        return Promise.resolve({
          data: {
            id: 'row-1',
            created_at: '2026-11-11T08:00:00.000Z',
            updated_at: '2026-11-11T08:00:00.000Z',
          },
          error: null,
        });
      }
      if (table === 'events') {
        return Promise.resolve({ data: [...state.eventsRows], error: null });
      }
      if (table === 'user_settings') {
        return Promise.resolve({ data: state.settingsRow, error: null });
      }
      return Promise.resolve({ data: [], error: null });
    };

    const b: Record<string, unknown> = {};
    const chain = (op: string) => {
      b[op] = (...args: unknown[]) => {
        if (op === 'upsert' || op === 'insert' || op === 'update') {
          state.calls.push({
            table,
            method: op,
            payload: args[0] as Record<string, unknown>,
          });
        } else if (op === 'select' || op === 'delete') {
          state.calls.push({ table, method: op });
        }
        ops.push(op);
        return b;
      };
    };
    for (const op of ['upsert', 'insert', 'select', 'update', 'delete', 'eq', 'is']) {
      chain(op);
    }
    b.maybeSingle = () => respond();
    b.then = (
      onFulfilled?: (v: unknown) => unknown,
      onRejected?: (e: unknown) => unknown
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
  buildEventUpsertPayload,
  flushSyncQueue,
  getPendingSyncCount,
  mapRowToCalendarEvent,
  persistEventWithHold,
  pullAndReconcileCloudState,
  saveHeldItemsToAccount,
  syncSoftDeleteEvent,
} from './cloudSync';
import {
  deleteStoredEvent,
  loadCustomCategories,
  loadStoredEvents,
  putStoredEvent,
} from './storage';
import { isSyncHeld, markCreatedOffline, markDeviceOnly } from '../utils/syncHold';

const USER = 'user-1';

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'ev-1',
    title: 'Offline task',
    start: '2026-11-11T09:00',
    end: '2026-11-11T10:00',
    allDay: false,
    category: 'personal',
    location: '',
    description: '',
    recurrence: 'none',
    createdAt: '2026-11-11T08:00:00.000Z',
    updatedAt: '2026-11-11T08:00:00.000Z',
    ...overrides,
  };
}

let store: Map<string, string>;

function installLocalStorage(): Map<string, string> {
  const map = new Map<string, string>();
  const shim = {
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => {
      map.clear();
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
  vi.stubGlobal('localStorage', shim);
  return map;
}

async function storedEvents(): Promise<CalendarEvent[]> {
  return loadStoredEvents(loadCustomCategories());
}

beforeEach(() => {
  store = installLocalStorage();
  mockState.state.calls = [];
  mockState.state.upsertReject = null;
  mockState.state.eventsRows = [];
  mockState.state.settingsRow = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('offline-created items are held locally (spec 1)', () => {
  it('flags the item pending and never queues or uploads it', async () => {
    const marked = await persistEventWithHold(USER, makeEvent(), {
      includeCreatedAt: false,
      online: false,
    });

    expect(marked.syncHold).toBe('pending');
    expect(marked.holdOwnerId).toBe(USER);

    // Saved locally, shown normally…
    const list = await storedEvents();
    expect(list).toHaveLength(1);
    expect(list[0].syncHold).toBe('pending');

    // …but nothing is queued and Supabase is never touched.
    expect(getPendingSyncCount(USER)).toBe(0);
    expect(mockState.state.calls).toHaveLength(0);
    expect([...store.keys()]).not.toContain(`chronopalette_sync_queue_v1_${USER}`);
  });

  it('edits to the held item stay local too', async () => {
    const marked = await persistEventWithHold(USER, makeEvent(), {
      includeCreatedAt: false,
      online: false,
    });
    mockState.state.calls = [];

    const edited = await persistEventWithHold(
      USER,
      { ...marked, title: 'Edited title', updatedAt: '2026-11-11T09:30:00.000Z' },
      { includeCreatedAt: true, online: true }
    );
    expect(edited.syncHold).toBe('pending');
    expect(getPendingSyncCount(USER)).toBe(0);
    expect(mockState.state.calls).toHaveLength(0);
  });
});

describe('"Save to account" (spec 2)', () => {
  it('sends each item exactly once through the existing upsert, without hold fields', async () => {
    const a = await persistEventWithHold(
      USER,
      makeEvent({ id: 'a', title: 'Item A' }),
      { includeCreatedAt: false, online: false }
    );
    const b = await persistEventWithHold(
      USER,
      makeEvent({ id: 'b', title: 'Item B' }),
      { includeCreatedAt: false, online: false }
    );
    mockState.state.calls = [];

    const saved = await saveHeldItemsToAccount(USER, [a, b], { online: true });

    expect(saved).toHaveLength(2);
    const upserts = mockState.state.calls.filter(
      (c) => c.table === 'events' && c.method === 'upsert'
    );
    expect(upserts).toHaveLength(2);
    expect(upserts.map((c) => c.payload?.title).sort()).toEqual([
      'Item A',
      'Item B',
    ]);
    for (const c of upserts) {
      expect(c.payload).toBeDefined();
      expect(Object.keys(c.payload as object)).not.toContain('syncHold');
      expect(Object.keys(c.payload as object)).not.toContain('holdOwnerId');
      expect(['a', 'b']).toContain(c.payload?.id);
    }

    // Holds are cleared and nothing is left queued.
    expect(getPendingSyncCount(USER)).toBe(0);
    for (const ev of await storedEvents()) {
      expect(ev.syncHold).toBeUndefined();
      expect(ev.holdOwnerId).toBeUndefined();
    }
    for (const ev of saved) {
      expect(ev.syncHold).toBeUndefined();
    }
  });
});

describe('"Keep on this device only" (spec 3)', () => {
  it('marks device-only, never uploads, and survives a pull untouched', async () => {
    const marked = await persistEventWithHold(
      USER,
      makeEvent({ id: 'keep-1' }),
      { includeCreatedAt: false, online: false }
    );
    mockState.state.calls = [];

    // "Keep on this device only"
    const deviceOnly = markDeviceOnly(marked, USER);
    await putStoredEvent(deviceOnly);
    expect(deviceOnly.syncHold).toBe('device-only');
    expect(deviceOnly.holdOwnerId).toBe(USER);

    // Never uploaded / queued / counted as "not synced".
    expect(getPendingSyncCount(USER)).toBe(0);
    expect(mockState.state.calls).toHaveLength(0);

    // A pull with an empty account must not remove or re-offer the item.
    mockState.state.eventsRows = [];
    const pull = await pullAndReconcileCloudState(USER);
    expect(pull.ok).toBe(true);

    const list = await storedEvents();
    expect(list.map((e) => e.id)).toContain('keep-1');
    const kept = list.find((e) => e.id === 'keep-1');
    expect(kept?.syncHold).toBe('device-only');
    expect(kept?.holdOwnerId).toBe(USER);

    // Excluded from the local-upload prompt population.
    const unuploaded = pull.unuploadedLocalEvents ?? [];
    expect(unuploaded.map((e) => e.id)).not.toContain('keep-1');

    // And still never uploaded.
    expect(
      mockState.state.calls.filter(
        (c) => c.table === 'events' && c.method === 'upsert'
      )
    ).toHaveLength(0);
    expect(getPendingSyncCount(USER)).toBe(0);
  });
});

describe('row mapping and payloads never carry hold fields (spec 4)', () => {
  it('buildEventUpsertPayload and mapRowToCalendarEvent exclude them', () => {
    const held = markCreatedOffline(makeEvent(), USER);
    const payload = buildEventUpsertPayload(held, {
      includeCreatedAt: true,
      deletedAt: null,
    }) as unknown as Record<string, unknown>;
    expect(Object.keys(payload)).not.toContain('syncHold');
    expect(Object.keys(payload)).not.toContain('holdOwnerId');

    const row = {
      id: 'ev-1',
      title: 'Row',
      start_local: '2026-11-11T09:00',
      end_local: '2026-11-11T10:00',
      all_day: false,
      category: 'personal',
      location: '',
      description: '',
      recurrence: 'none',
      recurrence_until: null,
      custom_recurrence: null,
      exception_dates: [],
      image_url: null,
      image_path: null,
      image_name: null,
      is_task: false,
      completed: false,
      created_at: '2026-11-11T08:00:00Z',
      updated_at: '2026-11-11T08:00:00Z',
      deleted_at: null,
    };
    const mapped = mapRowToCalendarEvent(
      row as Parameters<typeof mapRowToCalendarEvent>[0]
    ) as unknown as Record<string, unknown>;
    expect(mapped.syncHold).toBeUndefined();
    expect(mapped.holdOwnerId).toBeUndefined();
    expect(Object.keys(mapped)).not.toContain('syncHold');
    expect(Object.keys(mapped)).not.toContain('holdOwnerId');
  });
});

describe('deleting held items makes no Supabase call (spec 5)', () => {
  it('soft-delete on a held item is local-only; a normal item still syncs', async () => {
    const pending = markCreatedOffline(makeEvent({ id: 'p-1' }), USER);
    const deviceOnly = markDeviceOnly(makeEvent({ id: 'd-1' }), USER);
    await putStoredEvent(pending);
    await putStoredEvent(deviceOnly);
    mockState.state.calls = [];

    // Deleting (through the app's delete handlers) is purely local.
    await syncSoftDeleteEvent(USER, pending);
    await syncSoftDeleteEvent(USER, deviceOnly);
    await deleteStoredEvent(pending.id);
    await deleteStoredEvent(deviceOnly.id);

    expect(mockState.state.calls).toHaveLength(0);
    expect(getPendingSyncCount(USER)).toBe(0);
    expect((await storedEvents()).map((e) => e.id)).not.toEqual(
      expect.arrayContaining(['p-1', 'd-1'])
    );

    // Control: deleting a server-bound (non-held) item still calls Supabase.
    const normal = makeEvent({ id: 'n-1' });
    await syncSoftDeleteEvent(USER, normal);
    expect(
      mockState.state.calls.filter(
        (c) => c.table === 'events' && c.method === 'upsert'
      )
    ).toHaveLength(1);
    expect(getPendingSyncCount(USER)).toBe(0);
  });
});

describe('pre-existing queue items are not held (spec 7)', () => {
  it('a queued mutation from before this change flushes automatically', async () => {
    // Simulate an item queued by the old automatic retry path (no hold fields).
    const queued = {
      kind: 'event',
      key: 'event:queued-1',
      id: 'queued-1',
      payload: {
        user_id: USER,
        id: 'queued-1',
        title: 'Queued earlier',
        deleted_at: null,
      },
      needsMediaUpload: false,
      queuedAt: '2026-11-11T07:00:00.000Z',
    };
    store.set(`chronopalette_sync_queue_v1_${USER}`, JSON.stringify([queued]));
    expect(getPendingSyncCount(USER)).toBe(1);

    const ok = await flushSyncQueue(USER);
    expect(ok).toBe(true);
    expect(getPendingSyncCount(USER)).toBe(0);

    const upserts = mockState.state.calls.filter(
      (c) => c.table === 'events' && c.method === 'upsert'
    );
    expect(upserts).toHaveLength(1);
    expect(upserts[0].payload?.title).toBe('Queued earlier');

    // The stored item is never flagged by any of this.
    await putStoredEvent(makeEvent({ id: 'queued-1', title: 'Queued earlier' }));
    for (const ev of await storedEvents()) {
      expect(isSyncHeld(ev)).toBe(false);
    }
  });
});

describe("items with another user's holdOwnerId (spec 8)", () => {
  it('survive a pull but are never offered or uploaded under this account', async () => {
    const foreign = markCreatedOffline(makeEvent({ id: 'foreign-1' }), 'user-2');
    await putStoredEvent(foreign);
    mockState.state.calls = [];

    mockState.state.eventsRows = [];
    const pull = await pullAndReconcileCloudState(USER);

    const list = await storedEvents();
    expect(list.map((e) => e.id)).toContain('foreign-1');
    const unuploaded = pull.unuploadedLocalEvents ?? [];
    expect(unuploaded.map((e) => e.id)).not.toContain('foreign-1');

    // Nothing was uploaded for the foreign item.
    for (const c of mockState.state.calls) {
      if (c.table === 'events' && c.method === 'upsert') {
        expect(c.payload?.id).not.toBe('foreign-1');
      }
    }
  });
});

describe('first upload that fails at the network level is held (spec: network failure)', () => {
  it('marks the item pending instead of queueing it for auto-upload', async () => {
    mockState.state.upsertReject = new TypeError('Failed to fetch');

    const result = await persistEventWithHold(USER, makeEvent({ id: 'nf-1' }), {
      includeCreatedAt: false,
      online: true,
    });

    expect(result.syncHold).toBe('pending');
    expect(result.holdOwnerId).toBe(USER);
    expect(getPendingSyncCount(USER)).toBe(0);
    expect([...store.keys()]).not.toContain(`chronopalette_sync_queue_v1_${USER}`);

    const list = await storedEvents();
    const stored = list.find((e) => e.id === 'nf-1');
    expect(stored?.syncHold).toBe('pending');
  });

  it('an HTTP error (not network) still queues for retry like before', async () => {
    mockState.state.upsertReject = {
      message: 'duplicate key value violates unique constraint',
      details: 'Key (user_id, id) already exists.',
      hint: '',
      code: '23505',
    };

    const result = await persistEventWithHold(USER, makeEvent({ id: 'http-1' }), {
      includeCreatedAt: false,
      online: true,
    });

    expect(result.syncHold).toBeUndefined();
    expect(getPendingSyncCount(USER)).toBe(1);
  });
});

describe('"Save to account" failure behaviour', () => {
  it('a failed item is queued for retry by the existing failure path, never lost', async () => {
    const held = markCreatedOffline(makeEvent({ id: 'fail-1' }), USER);
    await putStoredEvent(held);
    mockState.state.calls = [];
    mockState.state.upsertReject = {
      message: 'quota exceeded',
      details: '',
      hint: '',
      code: '42501',
    };

    const saved = await saveHeldItemsToAccount(USER, [held], { online: true });

    // The local item is never deleted; the existing retry queue takes over.
    expect(saved).toHaveLength(1);
    expect(getPendingSyncCount(USER)).toBe(1);
    const list = await storedEvents();
    expect(list.map((e) => e.id)).toContain('fail-1');
  });
});

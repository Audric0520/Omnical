import { describe, expect, it } from 'vitest';
import { CalendarEvent } from '../types/calendar';
import {
  evaluateLocalOnlyDuringPull,
  isDeviceOnlyEvent,
  isNetworkFetchFailure,
  isSyncHeld,
  listOwnedHeldItems,
  markCreatedOffline,
  markDeviceOnly,
  planEventPersist,
  sanitizeStoredSyncHoldFields,
  sanitizeSyncHold,
  shouldShowPrompt,
  stripSyncHold,
} from './syncHold';

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'ev-1',
    title: 'Offline task',
    start: '2026-11-11T09:00',
    end: '2026-11-11T10:00',
    allDay: false,
    category: 'todo',
    location: '',
    description: '',
    recurrence: 'none',
    createdAt: '2026-11-11T08:00:00.000Z',
    updatedAt: '2026-11-11T08:00:00.000Z',
    ...overrides,
  };
}

describe('sanitizeSyncHold', () => {
  it('accepts only the documented values and ignores anything else', () => {
    expect(sanitizeSyncHold('pending')).toBe('pending');
    expect(sanitizeSyncHold('device-only')).toBe('device-only');
    expect(sanitizeSyncHold('garbage')).toBeUndefined();
    expect(sanitizeSyncHold('PENDING')).toBeUndefined();
    expect(sanitizeSyncHold(42)).toBeUndefined();
    expect(sanitizeSyncHold(undefined)).toBeUndefined();
    expect(sanitizeSyncHold(null)).toBeUndefined();
    expect(sanitizeSyncHold({})).toBeUndefined();
  });
});

describe('sanitizeStoredSyncHoldFields (malformed values on load)', () => {
  it('drops unknown syncHold values without crashing', () => {
    const ev = makeEvent({
      syncHold: 'weird-value' as never,
      holdOwnerId: 'user-1',
    });
    const clean = sanitizeStoredSyncHoldFields(ev);
    expect(clean.syncHold).toBeUndefined();
    expect(clean.holdOwnerId).toBeUndefined();
  });

  it('drops hold fields when the owner is missing or blank', () => {
    for (const holdOwnerId of [undefined, '', '   ']) {
      const ev = makeEvent({ syncHold: 'pending', holdOwnerId });
      const clean = sanitizeStoredSyncHoldFields(ev);
      expect(clean.syncHold).toBeUndefined();
      expect(clean.holdOwnerId).toBeUndefined();
    }
  });

  it('round-trips valid hold data unchanged', () => {
    const ev = makeEvent({ syncHold: 'pending', holdOwnerId: 'user-1' });
    const clean = sanitizeStoredSyncHoldFields(ev);
    expect(clean).toBe(ev);
    expect(clean.syncHold).toBe('pending');
    expect(clean.holdOwnerId).toBe('user-1');

    const dev = makeEvent({ syncHold: 'device-only', holdOwnerId: 'user-1' });
    expect(sanitizeStoredSyncHoldFields(dev)).toBe(dev);
  });

  it('never throws on odd shapes', () => {
    expect(() =>
      sanitizeStoredSyncHoldFields({} as CalendarEvent)
    ).not.toThrow();
  });
});

describe('markCreatedOffline (spec: only signed-in items are flagged)', () => {
  it('flags with pending + owner for a signed-in user', () => {
    const marked = markCreatedOffline(makeEvent(), 'user-1');
    expect(marked.syncHold).toBe('pending');
    expect(marked.holdOwnerId).toBe('user-1');
  });

  it('never flags logged-out items', () => {
    for (const uid of [null, undefined, '']) {
      const ev = makeEvent();
      const marked = markCreatedOffline(ev, uid);
      expect(marked.syncHold).toBeUndefined();
      expect(marked.holdOwnerId).toBeUndefined();
    }
  });
});

describe('planEventPersist (central creation decision)', () => {
  it('marks a signed-in offline creation as pending and refuses to sync', () => {
    const plan = planEventPersist(makeEvent(), {
      userId: 'user-1',
      online: false,
      creating: true,
    });
    expect(plan.shouldSync).toBe(false);
    expect(plan.event.syncHold).toBe('pending');
    expect(plan.event.holdOwnerId).toBe('user-1');
    expect(plan.holdOnNetworkFailure).toBe(false);
  });

  it('keeps logged-out offline creations unflagged and syncing', () => {
    const plan = planEventPersist(makeEvent(), {
      userId: null,
      online: false,
      creating: true,
    });
    expect(plan.shouldSync).toBe(true);
    expect(plan.event.syncHold).toBeUndefined();
  });

  it('online creations sync as before but may hold on network failure', () => {
    const plan = planEventPersist(makeEvent(), {
      userId: 'user-1',
      online: true,
      creating: true,
    });
    expect(plan.shouldSync).toBe(true);
    expect(plan.event.syncHold).toBeUndefined();
    expect(plan.holdOnNetworkFailure).toBe(true);
  });

  it('forceSync (Save to account) never holds and always syncs', () => {
    const plan = planEventPersist(makeEvent(), {
      userId: 'user-1',
      online: true,
      creating: true,
      forceSync: true,
    });
    expect(plan.shouldSync).toBe(true);
    expect(plan.holdOnNetworkFailure).toBe(false);
  });

  it('edits to held items stay local even online', () => {
    const held = markCreatedOffline(makeEvent(), 'user-1');
    const plan = planEventPersist(
      { ...held, title: 'Edited', updatedAt: '2026-11-11T09:00:00.000Z' },
      { userId: 'user-1', online: true, creating: false }
    );
    expect(plan.shouldSync).toBe(false);
    expect(plan.event.syncHold).toBe('pending');
    expect(plan.holdOnNetworkFailure).toBe(false);
  });
});

describe('held-item helpers', () => {
  it('stripSyncHold removes both fields and leaves plain events untouched', () => {
    const marked = markDeviceOnly(makeEvent(), 'user-1');
    const stripped = stripSyncHold(marked);
    expect(stripped.syncHold).toBeUndefined();
    expect(stripped.holdOwnerId).toBeUndefined();
    expect('syncHold' in stripped).toBe(false);
    expect('holdOwnerId' in stripped).toBe(false);

    const plain = makeEvent();
    expect(stripSyncHold(plain)).toBe(plain);
  });

  it('isSyncHeld / isDeviceOnlyEvent recognize valid holds only', () => {
    expect(isSyncHeld(markCreatedOffline(makeEvent(), 'user-1'))).toBe(true);
    expect(isDeviceOnlyEvent(markDeviceOnly(makeEvent(), 'user-1'))).toBe(true);
    expect(isDeviceOnlyEvent(makeEvent({ syncHold: 'pending' }))).toBe(false);
    expect(isSyncHeld(makeEvent({ syncHold: 'bogus' as never }))).toBe(false);
    expect(isSyncHeld(makeEvent())).toBe(false);
  });

  it('items with a different holdOwnerId are never listed for this user (spec 8)', () => {
    const mine = markCreatedOffline(makeEvent({ id: 'a' }), 'user-1');
    const foreign = markCreatedOffline(makeEvent({ id: 'b' }), 'user-2');
    const orphan = markCreatedOffline(makeEvent({ id: 'c' }), 'user-1');

    const items = listOwnedHeldItems([mine, foreign, orphan], 'user-1');
    expect(items.map((e) => e.id)).toEqual(['a', 'c']);

    // Never offered for the recovery link either.
    const withDevice = listOwnedHeldItems(
      [mine, markDeviceOnly(makeEvent({ id: 'd' }), 'user-2')],
      'user-1',
      { includeDeviceOnly: true }
    );
    expect(withDevice.map((e) => e.id)).toEqual(['a']);
    expect(listOwnedHeldItems([foreign], null)).toEqual([]);
  });

  it('listOwnedHeldItems excludes device-only unless requested', () => {
    const pending = markCreatedOffline(makeEvent({ id: 'p' }), 'user-1');
    const device = markDeviceOnly(makeEvent({ id: 'd' }), 'user-1');
    expect(listOwnedHeldItems([pending, device], 'user-1')).toEqual([pending]);
    expect(
      listOwnedHeldItems([pending, device], 'user-1', {
        includeDeviceOnly: true,
      })
    ).toHaveLength(2);
  });
});

describe('isNetworkFetchFailure (first upload failed offline)', () => {
  it('detects raw fetch rejections and aborts', () => {
    expect(isNetworkFetchFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkFetchFailure(new TypeError('Load failed'))).toBe(true);
    expect(
      isNetworkFetchFailure(Object.assign(new Error('x'), { name: 'AbortError' }))
    ).toBe(true);
    expect(
      isNetworkFetchFailure(
        Object.assign(new Error('x'), { name: 'TimeoutError' })
      )
    ).toBe(true);
    expect(isNetworkFetchFailure(new Error('Network request failed'))).toBe(
      true
    );
  });

  it('does not flag structured Supabase HTTP errors', () => {
    expect(
      isNetworkFetchFailure({
        message: 'duplicate key value violates unique constraint',
        details: 'x',
        hint: 'y',
        code: '23505',
      })
    ).toBe(false);
    expect(
      isNetworkFetchFailure({
        message: 'JWT expired',
        details: '',
        hint: '',
        code: 'PGRST301',
      })
    ).toBe(false);
    expect(isNetworkFetchFailure(null)).toBe(false);
    expect(isNetworkFetchFailure('boom')).toBe(false);
    expect(isNetworkFetchFailure(new Error('validation failed'))).toBe(false);
  });
});

describe('evaluateLocalOnlyDuringPull', () => {
  it('keeps held items and never offers them for upload', () => {
    const pending = markCreatedOffline(makeEvent(), 'user-1');
    const device = markDeviceOnly(makeEvent(), 'user-1');
    expect(evaluateLocalOnlyDuringPull(pending, { owned: true })).toEqual({
      keep: true,
      offerUpload: false,
    });
    expect(evaluateLocalOnlyDuringPull(device, { owned: false })).toEqual({
      keep: true,
      offerUpload: false,
    });
  });

  it('keeps unowned plain items (offered) and removes owned stale ones', () => {
    expect(evaluateLocalOnlyDuringPull(makeEvent(), { owned: false })).toEqual({
      keep: true,
      offerUpload: true,
    });
    expect(evaluateLocalOnlyDuringPull(makeEvent(), { owned: true })).toEqual({
      keep: false,
      offerUpload: false,
    });
  });
});

describe('shouldShowPrompt (spec 9)', () => {
  const base = {
    online: true,
    signedIn: true,
    formOpen: false,
    decideLater: false,
    pendingCount: 3,
  };

  it('shows when online, signed in, no form open, no deferral, items pending', () => {
    expect(shouldShowPrompt(base)).toBe(true);
  });

  it('never shows while offline', () => {
    expect(shouldShowPrompt({ ...base, online: false })).toBe(false);
  });

  it('never shows when signed out or without a session', () => {
    expect(shouldShowPrompt({ ...base, signedIn: false })).toBe(false);
  });

  it('never shows while an event/task form is open', () => {
    expect(shouldShowPrompt({ ...base, formOpen: true })).toBe(false);
  });

  it('never shows again this session after decide later', () => {
    expect(shouldShowPrompt({ ...base, decideLater: true })).toBe(false);
  });

  it('never shows without pending items', () => {
    expect(shouldShowPrompt({ ...base, pendingCount: 0 })).toBe(false);
  });
});

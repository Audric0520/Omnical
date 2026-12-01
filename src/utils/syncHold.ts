/**
 * Pure helpers for the local-only sync hold feature.
 *
 * Items created offline by a signed-in user are flagged with
 * `syncHold: 'pending'` (plus `holdOwnerId`) and must not enter the sync retry
 * queue until the user answers "Save these to your account?". Choosing
 * "Keep on this device only" flips the flag to `'device-only'`. Both fields are
 * local-only: they are stripped before any Supabase payload is built.
 *
 * Everything here is a pure decision function so the rules are unit-testable.
 */

import { CalendarEvent, SyncHold } from '../types/calendar';

const VALID_HOLDS = new Set<SyncHold>(['pending', 'device-only']);

/** Validate a raw `syncHold` value; anything unknown becomes `undefined`. */
export function sanitizeSyncHold(raw: unknown): SyncHold | undefined {
  return typeof raw === 'string' && VALID_HOLDS.has(raw as SyncHold)
    ? (raw as SyncHold)
    : undefined;
}

/** Remove the local-only hold fields from an event (returns a copy). */
export function stripSyncHold(event: CalendarEvent): CalendarEvent {
  if (!('syncHold' in event) && !('holdOwnerId' in event)) return event;
  const clone: CalendarEvent = { ...event };
  delete clone.syncHold;
  delete clone.holdOwnerId;
  return clone;
}

/**
 * Validate the hold fields of an event loaded from local storage:
 * unknown `syncHold` values and orphan/blank `holdOwnerId` values are dropped,
 * and an item is never left flagged without a usable owner. Never throws.
 */
export function sanitizeStoredSyncHoldFields(event: CalendarEvent): CalendarEvent {
  const hold = sanitizeSyncHold(event.syncHold);
  const owner =
    typeof event.holdOwnerId === 'string' ? event.holdOwnerId.trim() : '';
  if (!hold || !owner) {
    return stripSyncHold(event);
  }
  if (event.syncHold === hold && event.holdOwnerId === owner) {
    return event;
  }
  return { ...event, syncHold: hold, holdOwnerId: owner };
}

/** True when the event carries a validated hold (pending or device-only). */
export function isSyncHeld(event: CalendarEvent): boolean {
  return sanitizeSyncHold(event.syncHold) !== undefined;
}

export function isDeviceOnlyEvent(event: CalendarEvent): boolean {
  return sanitizeSyncHold(event.syncHold) === 'device-only';
}

/**
 * Flag a freshly created event as "created offline". Returns the event
 * unchanged when there is no signed-in user (logged-out items are never
 * flagged and never prompt).
 */
export function markCreatedOffline(
  event: CalendarEvent,
  userId: string | null | undefined
): CalendarEvent {
  if (!userId) return event;
  return { ...event, syncHold: 'pending', holdOwnerId: userId };
}

/** Flag held items as "Keep on this device only". */
export function markDeviceOnly(
  event: CalendarEvent,
  userId: string | null | undefined
): CalendarEvent {
  if (!userId) return event;
  return { ...event, syncHold: 'device-only', holdOwnerId: userId };
}

/**
 * Held items belonging to `userId`. By default only `'pending'` items are
 * returned (the auto-prompt scope); pass `includeDeviceOnly` for the manual
 * recovery link. Items with a different `holdOwnerId` are never included.
 */
export function listOwnedHeldItems(
  events: CalendarEvent[],
  userId: string | null | undefined,
  options: { includeDeviceOnly?: boolean } = {}
): CalendarEvent[] {
  if (!userId) return [];
  return events.filter((ev) => {
    if (!isSyncHeld(ev)) return false;
    if (ev.holdOwnerId !== userId) return false;
    return options.includeDeviceOnly ? true : !isDeviceOnlyEvent(ev);
  });
}

export interface EventPersistPlan {
  /** Event to persist locally (hold fields already applied). */
  event: CalendarEvent;
  /** Whether the event should enter the existing sync/upload path. */
  shouldSync: boolean;
  /** Whether a network-level first-upload failure should mark the item pending. */
  holdOnNetworkFailure: boolean;
}

/**
 * Central creation/persist decision used by every creation path:
 * - Edits to held items stay local (`shouldSync: false`).
 * - Items created while offline by a signed-in user are marked `pending` and
 *   are never queued or uploaded until the user decides.
 * - Everything else syncs exactly like before.
 */
export function planEventPersist(
  event: CalendarEvent,
  options: {
    userId: string | null | undefined;
    online: boolean;
    creating: boolean;
    forceSync?: boolean;
  }
): EventPersistPlan {
  if (isSyncHeld(event)) {
    return { event, shouldSync: false, holdOnNetworkFailure: false };
  }
  const creatingOffline =
    Boolean(options.userId) &&
    options.creating &&
    !options.online &&
    !options.forceSync;
  if (creatingOffline) {
    return {
      event: markCreatedOffline(event, options.userId),
      shouldSync: false,
      holdOnNetworkFailure: false,
    };
  }
  return {
    event,
    shouldSync: true,
    holdOnNetworkFailure: options.creating && !options.forceSync,
  };
}

/**
 * True for transport-level fetch failures (fetch rejected / aborted), as
 * opposed to structured Supabase HTTP errors (`{ message, details, hint, code }`)
 * which mean the request reached the server.
 */
export function isNetworkFetchFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; message?: unknown };
  if ('code' in err && 'details' in err && 'hint' in err) return false;
  const name = typeof e.name === 'string' ? e.name : '';
  if (
    name === 'TypeError' ||
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    name === 'NetworkError'
  ) {
    return true;
  }
  const message = typeof e.message === 'string' ? e.message : '';
  return /failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(
    message
  );
}

/**
 * Pull/merge decision for a local-only event (no server row, no queued
 * mutation): held items are kept locally and never offered for upload (the
 * offline-changes prompt owns them); owned stale items are removed; unknown
 * items are kept and offered to the existing local-upload flow.
 */
export function evaluateLocalOnlyDuringPull(
  event: CalendarEvent,
  options: { owned: boolean }
): { keep: boolean; offerUpload: boolean } {
  if (isSyncHeld(event)) {
    return { keep: true, offerUpload: false };
  }
  return options.owned
    ? { keep: false, offerUpload: false }
    : { keep: true, offerUpload: true };
}

export interface OfflinePromptConditions {
  online: boolean;
  signedIn: boolean;
  formOpen: boolean;
  decideLater: boolean;
  pendingCount: number;
}

/** Pure gate for the automatic "Save offline changes" prompt. */
export function shouldShowPrompt(c: OfflinePromptConditions): boolean {
  return (
    c.online &&
    c.signedIn &&
    !c.formOpen &&
    !c.decideLater &&
    c.pendingCount > 0
  );
}

import { describe, it, expect, beforeEach } from 'vitest';
import {
  getOnlineState,
  initialOnlineState,
  isOnline,
  reduceOnlineState,
  reportOnlineSignal,
  reportSyncOutcome,
  subscribeOnlineStatus,
  type OnlineState,
} from './onlineStatus';

const ONLINE: OnlineState = { online: true, offlineReason: null };

describe('reduceOnlineState', () => {
  it('starts from the browser status', () => {
    expect(initialOnlineState(true)).toEqual({ online: true, offlineReason: null });
    expect(initialOnlineState(false)).toEqual({ online: false, offlineReason: 'browser' });
  });

  it('an offline event gives offline', () => {
    const next = reduceOnlineState(ONLINE, { type: 'browser-offline' });
    expect(next.online).toBe(false);
    expect(next.offlineReason).toBe('browser');
  });

  it('a sync network error gives offline', () => {
    const next = reduceOnlineState(ONLINE, { type: 'sync-failed' });
    expect(next.online).toBe(false);
    expect(next.offlineReason).toBe('sync');
  });

  it('the next successful sync gives online', () => {
    const offline = reduceOnlineState(ONLINE, { type: 'sync-failed' });
    const next = reduceOnlineState(offline, { type: 'sync-succeeded' });
    expect(next).toEqual({ online: true, offlineReason: null });
  });

  it('browser-online cannot clear a sync-level failure — only a successful sync can', () => {
    const offline = reduceOnlineState(ONLINE, { type: 'sync-failed' });
    const stillOffline = reduceOnlineState(offline, { type: 'browser-online' });
    expect(stillOffline).toBe(offline);
    expect(reduceOnlineState(stillOffline, { type: 'sync-succeeded' }).online).toBe(true);
  });

  it('browser-online recovers a browser-level offline', () => {
    const offline = reduceOnlineState(ONLINE, { type: 'browser-offline' });
    expect(reduceOnlineState(offline, { type: 'browser-online' })).toEqual(ONLINE);
  });

  it('offline signals win over online ones in any order', () => {
    let state = ONLINE;
    state = reduceOnlineState(state, { type: 'browser-online' });
    state = reduceOnlineState(state, { type: 'sync-failed' });
    expect(state.online).toBe(false);
  });
});

describe('online status store', () => {
  beforeEach(() => {
    // Reset to online before each test via a successful sync signal.
    reportSyncOutcome(true);
  });

  it('reportSyncOutcome(false) marks offline and notifies subscribers', () => {
    let notified = 0;
    const unsubscribe = subscribeOnlineStatus(() => {
      notified += 1;
    });
    reportSyncOutcome(false);
    expect(isOnline()).toBe(false);
    expect(notified).toBeGreaterThanOrEqual(1);
    unsubscribe();
  });

  it('reportSyncOutcome(true) marks online again', () => {
    reportSyncOutcome(false);
    expect(isOnline()).toBe(false);
    reportSyncOutcome(true);
    expect(isOnline()).toBe(true);
    expect(getOnlineState().offlineReason).toBeNull();
  });

  it('identical signals do not re-notify subscribers', () => {
    reportSyncOutcome(false);
    let notified = 0;
    const unsubscribe = subscribeOnlineStatus(() => {
      notified += 1;
    });
    reportSyncOutcome(false);
    reportOnlineSignal({ type: 'sync-failed' });
    expect(notified).toBe(0);
    reportSyncOutcome(true);
    expect(notified).toBe(1);
    reportOnlineSignal({ type: 'browser-online' });
    expect(notified).toBe(1);
    unsubscribe();
  });
});

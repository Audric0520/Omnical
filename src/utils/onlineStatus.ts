/**
 * Online/offline status decision logic.
 *
 * `navigator.onLine` can be `true` on Wi-Fi with no internet, so a network-level
 * failure of a sync request also marks the app offline, and only the next
 * successful sync marks it online again. The reducer is a pure function so the
 * rules are unit-testable; the tiny module-level store below lets the hook, the
 * sync caller and the top-bar badge share one status without polling.
 */

export type OnlineSignal =
  | { type: 'browser-offline' }
  | { type: 'browser-online' }
  | { type: 'sync-failed' }
  | { type: 'sync-succeeded' };

export interface OnlineState {
  /** Whether the app currently believes it can reach the network. */
  online: boolean;
  /**
   * What last forced the app offline. `'sync'` means the transport lied about
   * connectivity, so only a successful sync may flip the status back online.
   */
  offlineReason: 'browser' | 'sync' | null;
}

export function initialOnlineState(browserOnline: boolean): OnlineState {
  return browserOnline
    ? { online: true, offlineReason: null }
    : { online: false, offlineReason: 'browser' };
}

export function reduceOnlineState(
  state: OnlineState,
  signal: OnlineSignal
): OnlineState {
  switch (signal.type) {
    case 'browser-offline':
      return state.online === false && state.offlineReason === 'browser'
        ? state
        : { online: false, offlineReason: 'browser' };
    case 'sync-failed':
      // A network-level sync failure overrides navigator.onLine.
      return state.online === false && state.offlineReason === 'sync'
        ? state
        : { online: false, offlineReason: 'sync' };
    case 'sync-succeeded':
      return state.online ? state : { online: true, offlineReason: null };
    case 'browser-online':
      // navigator.onLine flipping true is not proof of internet access; if the
      // last sync request failed at the network level, wait for the next
      // successful sync before showing "online" again.
      if (state.offlineReason === 'sync') return state;
      return state.online ? state : { online: true, offlineReason: null };
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// Tiny shared store (no polling). Browser listeners are registered once per
// page, guarded so importing this module in Node/Vitest is safe.
// ---------------------------------------------------------------------------

type Listener = () => void;

function readBrowserOnline(): boolean {
  return !(typeof navigator !== 'undefined' && navigator.onLine === false);
}

let currentState: OnlineState = initialOnlineState(readBrowserOnline());
const listeners = new Set<Listener>();

export function getOnlineState(): OnlineState {
  return currentState;
}

export function isOnline(): boolean {
  return currentState.online;
}

export function subscribeOnlineStatus(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportOnlineSignal(signal: OnlineSignal): void {
  const next = reduceOnlineState(currentState, signal);
  if (next === currentState) return;
  currentState = next;
  for (const listener of listeners) {
    listener();
  }
}

/** Report the outcome of a network-level sync request. */
export function reportSyncOutcome(ok: boolean): void {
  reportOnlineSignal(ok ? { type: 'sync-succeeded' } : { type: 'sync-failed' });
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => {
    reportOnlineSignal({ type: 'browser-online' });
  });
  window.addEventListener('offline', () => {
    reportOnlineSignal({ type: 'browser-offline' });
  });
}

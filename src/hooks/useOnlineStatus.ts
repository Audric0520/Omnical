import { useEffect, useState } from 'react';
import { isOnline, subscribeOnlineStatus } from '../utils/onlineStatus';

/**
 * Returns `true` while the app believes it has network access.
 *
 * Backed by `navigator.onLine` plus `online`/`offline` events and network-level
 * sync outcomes (see `utils/onlineStatus`). No polling or pings.
 */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(() => isOnline());

  useEffect(() => {
    const update = () => setOnline(isOnline());
    update();
    return subscribeOnlineStatus(update);
  }, []);

  return online;
}

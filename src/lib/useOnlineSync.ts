import { useEffect, useState } from 'react';
import { subscribeQueue, QueuedItem } from './offlineQueue';

/** The connection, and what this business still has waiting on this device. */
export function useOnlineSync() {
  const [online, setOnline] = useState(navigator.onLine);
  const [queue, setQueue] = useState<QueuedItem[]>([]);
  useEffect(() => subscribeQueue(setQueue), []);
  useEffect(() => {
    const change = () => setOnline(navigator.onLine);
    window.addEventListener('online', change);
    window.addEventListener('offline', change);
    return () => { window.removeEventListener('online', change); window.removeEventListener('offline', change); };
  }, []);
  return { online, waitingCount: queue.length, queue };
}

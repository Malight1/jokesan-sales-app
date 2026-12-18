import React, { useEffect, useState } from 'react';
import { X, CheckCircle2 } from 'lucide-react';
import { QueuedItem } from '../lib/offlineQueue';
import Modal from './Modal';
import { sendNow } from './OfflineSender';
import { Busy } from './Skeleton';
import './PendingSync.scss';

const when = (t: number) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`;
};
const sales = (n: number) => `${n} offline ${n === 1 ? 'sale' : 'sales'}`;

// One line under the header while anything is waiting.
export function WaitingNotice({ online, waiting, onOpen }: { online: boolean; waiting: number; onOpen: () => void }) {
  if (waiting === 0) return null;
  return (
    <div className="alert alert-warning waiting-notice" role="status">
      <span>
        <strong>{sales(waiting)} waiting to send.</strong>{' '}
        {online ? 'Sending now.' : `${waiting === 1 ? 'It goes' : 'They go'} by ${waiting === 1 ? 'itself' : 'themselves'} as soon as the internet is back.`} Don't clear this browser's history or data until then.
      </span>
      <button type="button" className="btn-secondary btn-sm" onClick={onOpen}>See list</button>
    </div>
  );
}

// Nothing here can be held back or removed. Send now only hurries it along.
export default function PendingSyncPanel({ queue, online, onClose }: { queue: QueuedItem[]; online: boolean; onClose: () => void }) {
  const [trying, setTrying] = useState(false);
  useEffect(() => {
    if (!trying) return;
    const t = window.setTimeout(() => setTrying(false), 4000);
    return () => window.clearTimeout(t);
  }, [trying]);
  return (
    <Modal onClose={onClose} maxWidth={520}>
      <div className="modal-header">
        <h2>Waiting to send</h2>
        <button className="close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="modal-body">
        {queue.length === 0 ? (
          <div className="waiting-empty">
            <CheckCircle2 size={24} aria-hidden="true" />
            <p>{online ? 'Nothing is waiting. Everything has been sent.' : 'You are offline. Sales you make now are listed here until they are sent.'}</p>
          </div>
        ) : (
          <>
            <p className="waiting-intro">
              These send by themselves as soon as the internet is back, under the name of the person who made them, whoever is signed in.
            </p>
            <ul className="waiting-list">
              {queue.map(q => (
                <li key={q.id}>
                  <div className="waiting-main">
                    <strong>{q.label}</strong>
                    <span>{when(q.createdAt)} by {q.owner?.name ?? 'a colleague'}</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="modal-footer">
        {queue.length > 0 && online && (
          <button type="button" className="btn-secondary" disabled={trying} onClick={() => { setTrying(true); sendNow(); }}>
            {trying ? <><Busy /> Sending</> : 'Send now'}
          </button>
        )}
        <button type="button" className="btn-primary" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

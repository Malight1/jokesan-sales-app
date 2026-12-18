import React from 'react';
import { AlertCircle, Inbox } from 'lucide-react';
import Skeleton, { Shape } from './Skeleton';

export function Loading({ label, shape }: { label?: string; shape?: Shape }) {
  return <Skeleton label={label} shape={shape} />;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="alert alert-danger" style={{ alignItems: 'center' }}>
      <AlertCircle size={18} />
      <div style={{ flex: 1 }}>{message}</div>
      {onRetry && <button className="btn-sm btn-secondary" onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function Empty({ message = 'Nothing here yet.', action }: { message?: string; action?: React.ReactNode }) {
  return (
    <div className="empty-state">
      <Inbox size={28} />
      <p>{message}</p>
      {action}
    </div>
  );
}

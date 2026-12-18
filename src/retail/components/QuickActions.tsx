import React from 'react';
import { Link } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';

export interface QuickAction { to: string; icon: LucideIcon; label: string; hint: string }

// The four things this person does most. The first is the main one.
export default function QuickActions({ items }: { items: QuickAction[] }) {
  return (
    <nav className="rt-do" aria-label="Quick actions">
      {items.map(({ to, icon: Icon, label, hint }) => (
        <Link key={to} to={to}><Icon size={24} aria-hidden="true" /><span><strong>{label}</strong><small>{hint}</small></span></Link>
      ))}
    </nav>
  );
}

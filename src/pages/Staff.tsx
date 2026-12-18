import React from 'react';
import { Link, Navigate } from 'react-router-dom';
import { CalendarDays } from 'lucide-react';
import { useAuth } from '../lib/AuthContext';
import { TeamTab } from './Settings';

// Who works here, what each person may do, and a way into what they did.
// The same list as Settings, Team, where owners didn't think to look.
export default function Staff() {
  const { tenant, profile } = useAuth();
  if (profile && profile.role !== 'admin') return <Navigate to="/dashboard" replace />;
  return (
    <div>
      <div className="page-header">
        <div className="page-title">
          <h1>Staff</h1>
          <p>Add people, choose what each one can open, and see what they did each day.</p>
        </div>
        <Link to="/reports/daily?view=staff" className="btn-secondary"><CalendarDays size={16} /> Today, by staff</Link>
      </div>
      <TeamTab isMultiBranch={tenant?.type === 'multi_branch'} />
    </div>
  );
}

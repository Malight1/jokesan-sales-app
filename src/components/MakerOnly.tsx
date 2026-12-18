import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../lib/AuthContext';
import { isRetail } from '../retail';

// Raw materials and production belong to businesses that make things. A shop
// that follows an old link to them lands on its own inventory instead.
export default function MakerOnly({ children }: { children: React.ReactElement }) {
  const { tenant } = useAuth();
  return isRetail(tenant) ? <Navigate to="/finished-goods" replace /> : children;
}

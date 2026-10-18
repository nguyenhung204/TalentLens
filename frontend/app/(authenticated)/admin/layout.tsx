'use client';

import { AdminGuard } from '@/components/admin-guard';
import { AdminNav } from '@/components/admin/admin-nav';

/** Every /admin/** page is admin-only (pages need not wrap themselves). */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdminGuard>
      <AdminNav />
      {children}
    </AdminGuard>
  );
}

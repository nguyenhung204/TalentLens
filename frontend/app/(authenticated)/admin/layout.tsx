'use client';

import { AdminGuard } from '@/components/admin-guard';

/** Every /admin/** page is admin-only (pages need not wrap themselves). */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminGuard>{children}</AdminGuard>;
}

import { redirect } from 'next/navigation';

/** /admin has no page of its own: land on the system status overview. */
export default function AdminIndexPage() {
  redirect('/admin/system');
}

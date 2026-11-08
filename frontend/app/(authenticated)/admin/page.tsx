import { redirect } from 'next/navigation';

/** /admin has no page of its own: land on the monitoring overview. */
export default function AdminIndexPage() {
  redirect('/admin/monitor');
}

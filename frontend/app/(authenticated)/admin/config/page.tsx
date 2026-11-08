import { redirect } from 'next/navigation';

/** Group root has no page of its own: land on the group's first tab. */
export default function AdminConfigIndexPage() {
  redirect('/admin/config/settings');
}

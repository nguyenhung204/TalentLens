'use client';

import { Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { DeadLettersView } from '@/components/admin/dead-letters-view';

export default function AdminDeadLettersPage() {
  return (
    <Suspense fallback={null}>
      <DeadLetters />
    </Suspense>
  );
}

/** `?id=<dead letter>` (e.g. from the outbox drawer) opens that event's drawer; closing it drops the id from the URL. */
function DeadLetters() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const id = searchParams?.get('id') ?? null;

  function dropId() {
    const rest = new URLSearchParams(searchParams?.toString() ?? '');
    rest.delete('id');
    const qs = rest.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  return <DeadLettersView initialOpenId={id} onCloseDeepLink={dropId} />;
}

'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { DeadLettersView } from '@/components/admin/dead-letters-view';

export default function AdminDeadLettersPage() {
  return (
    <Suspense fallback={null}>
      <DeadLetters />
    </Suspense>
  );
}

/** `?id=<dead letter>` (e.g. from the outbox drawer) opens that event's drawer. */
function DeadLetters() {
  const id = useSearchParams()?.get('id') ?? null;
  return <DeadLettersView key={id ?? ''} initialOpenId={id} />;
}

import { DesktopOnlyGate } from '@/components/desktop-only-gate';

/**
 * Invite links are opened from email, often on a phone: stop there with guidance.
 *
 * <body> is `overflow-hidden`, so every route group owns its scroll container.
 * Without one the device-check step is clipped on short viewports and the
 * "Next" button cannot be reached.
 */
export default function InviteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <DesktopOnlyGate>{children}</DesktopOnlyGate>
    </div>
  );
}

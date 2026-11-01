import { DesktopOnlyGate } from '@/components/desktop-only-gate';

/** Invite links are opened from email, often on a phone: stop there with guidance. */
export default function InviteLayout({ children }: { children: React.ReactNode }) {
  return <DesktopOnlyGate>{children}</DesktopOnlyGate>;
}

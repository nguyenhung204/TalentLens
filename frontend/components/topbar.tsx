'use client';

import { List } from '@phosphor-icons/react';
import { LanguageSwitcher } from './language-switcher';
import { UserMenu } from './user-menu';

interface TopbarProps {
  onMenuToggle?: () => void;
}

export function Topbar({ onMenuToggle }: TopbarProps) {
  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-surface px-4 lg:px-6">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onMenuToggle}
          aria-label="Open navigation menu"
          className="flex items-center justify-center rounded-md p-1.5 text-muted transition-colors hover:bg-surface-raised hover:text-foreground lg:hidden"
        >
          <List size={20} weight="bold" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-accent">
            <span className="text-[10px] font-semibold text-white">AI</span>
          </div>
          <span className="text-sm font-semibold text-foreground">
            TalentLens
          </span>
        </div>
      </div>

      <div className="flex items-center gap-1">
        <LanguageSwitcher />
        <UserMenu />
      </div>
    </header>
  );
}

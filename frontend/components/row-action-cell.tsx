'use client';

import type { ReactNode } from 'react';
import { RowActionsMenu, type RowAction } from '@/components/row-actions-menu';

/**
 * Fixed frame for a table's actions column: a right-aligned primary slot and
 * a ⋯ slot of constant width that is kept (invisible) when the menu is
 * empty, so the ⋯ buttons line up on every row.
 */
export function RowActionCell({
  primary,
  menu,
  ariaLabel,
}: {
  primary?: ReactNode;
  menu: RowAction[];
  ariaLabel: string;
}) {
  return (
    <div className="flex items-center justify-end gap-2" data-row-actions>
      <div className="flex min-w-[10rem] justify-end">{primary}</div>
      <div className="flex w-8 shrink-0 justify-center" data-row-menu>
        {menu.length > 0 ? (
          <RowActionsMenu actions={menu} ariaLabel={ariaLabel} />
        ) : (
          <span className="invisible px-2 py-1 text-sm leading-none" aria-hidden>⋯</span>
        )}
      </div>
    </div>
  );
}

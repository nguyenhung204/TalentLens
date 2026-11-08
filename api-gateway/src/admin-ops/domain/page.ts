/**
 * Server-side pagination shared by every new admin list (pure).
 * Pages start at 1; pageSize defaults to 20 and is capped at 100.
 */
export const ADMIN_PAGE_SIZE_DEFAULT = 20;
export const ADMIN_PAGE_SIZE_MAX = 100;
/**
 * Highest `page` a list accepts (DTO `@Max` -> 400). Without it a huge page
 * overflows the SQL OFFSET (bigint) and the list answers 500.
 */
export const ADMIN_PAGE_MAX = 10_000;

export interface AdminPageRequest {
  page: number;
  pageSize: number;
  offset: number;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function wholeOr(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

export function resolveAdminPage(input: {
  page?: number | string;
  pageSize?: number | string;
}): AdminPageRequest {
  const page = Math.max(1, wholeOr(input.page ?? 1, 1));
  const pageSize = Math.min(
    ADMIN_PAGE_SIZE_MAX,
    Math.max(
      1,
      wholeOr(
        input.pageSize ?? ADMIN_PAGE_SIZE_DEFAULT,
        ADMIN_PAGE_SIZE_DEFAULT,
      ),
    ),
  );
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function toPaginated<T>(
  items: T[],
  total: number,
  page: number,
  pageSize: number,
): Paginated<T> {
  const safeTotal = Math.max(0, Math.floor(total));
  return {
    items,
    total: safeTotal,
    page,
    pageSize,
    totalPages: Math.ceil(safeTotal / pageSize),
  };
}

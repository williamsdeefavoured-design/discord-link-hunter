export const JOBS_PAGE_SIZE = 20;

/** Returns the total number of pages (at least 1, even for 0 items). */
export function getTotalPages(totalItems: number, pageSize = JOBS_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(Math.max(0, totalItems) / Math.max(1, pageSize)));
}

/** Clamps a 1-based page number to the valid range [1, totalPages] for totalItems. */
export function clampPage(currentPage: number, totalItems: number, pageSize = JOBS_PAGE_SIZE): number {
  const totalPages = getTotalPages(totalItems, pageSize);
  if (!Number.isFinite(currentPage) || currentPage < 1) return 1;
  return Math.min(Math.floor(currentPage), totalPages);
}

/** Returns the slice of items for the clamped page along with pagination metadata. */
export function paginateItems<T>(
  items: readonly T[],
  currentPage: number,
  pageSize = JOBS_PAGE_SIZE,
): { pageItems: T[]; page: number; totalPages: number; startItem: number; endItem: number } {
  const page = clampPage(currentPage, items.length, pageSize);
  const totalPages = getTotalPages(items.length, pageSize);
  if (items.length === 0) {
    return { pageItems: [], page: 1, totalPages: 1, startItem: 0, endItem: 0 };
  }
  const start = (page - 1) * pageSize;
  const pageItems = items.slice(start, start + pageSize);
  return {
    pageItems,
    page,
    totalPages,
    startItem: start + 1,
    endItem: Math.min(start + pageSize, items.length),
  };
}

import { describe, it, expect } from 'vitest';
import { JOBS_PAGE_SIZE, clampPage, getTotalPages, paginateItems } from '../apps/web/src/lib/pagination.js';

describe('Jobs page pagination helpers', () => {
  const sampleJobs = Array.from({ length: 45 }, (_, i) => ({ id: `job-${i + 1}` }));

  it('uses a page size of 20 and computes total pages with a minimum of 1', () => {
    expect(JOBS_PAGE_SIZE).toBe(20);
    expect(getTotalPages(0)).toBe(1);
    expect(getTotalPages(1)).toBe(1);
    expect(getTotalPages(20)).toBe(1);
    expect(getTotalPages(21)).toBe(2);
    expect(getTotalPages(45)).toBe(3);
  });

  it('preserves the current page when item count shrinks within valid bounds', () => {
    // 45 jobs = 3 pages; user is on page 2. Deleting down to 40 jobs (2 pages) keeps page 2!
    expect(clampPage(2, 45)).toBe(2);
    expect(clampPage(2, 40)).toBe(2);
    expect(clampPage(2, 21)).toBe(2);
  });

  it('clamps to the last available page only when the current page exceeds total pages', () => {
    // User is on page 3 (of 45 items); shrinking to 40 items (2 pages) moves them to page 2.
    expect(clampPage(3, 40)).toBe(2);
    // Shrinking further to 5 items (1 page) moves them to page 1.
    expect(clampPage(2, 5)).toBe(1);
  });

  it('resets to page 1 when the list becomes empty or page is invalid', () => {
    expect(clampPage(3, 0)).toBe(1);
    expect(clampPage(0, 45)).toBe(1);
    expect(clampPage(-2, 45)).toBe(1);
    expect(clampPage(Number.NaN, 45)).toBe(1);
  });

  it('returns accurate slices and display ranges across first, middle, last, and empty states', () => {
    const empty = paginateItems([], 3);
    expect(empty).toEqual({ pageItems: [], page: 1, totalPages: 1, startItem: 0, endItem: 0 });

    const page1 = paginateItems(sampleJobs, 1);
    expect(page1.page).toBe(1);
    expect(page1.startItem).toBe(1);
    expect(page1.endItem).toBe(20);
    expect(page1.pageItems).toHaveLength(20);
    expect(page1.pageItems[0].id).toBe('job-1');

    const page2 = paginateItems(sampleJobs, 2);
    expect(page2.page).toBe(2);
    expect(page2.startItem).toBe(21);
    expect(page2.endItem).toBe(40);
    expect(page2.pageItems[0].id).toBe('job-21');

    const page3 = paginateItems(sampleJobs, 3);
    expect(page3.page).toBe(3);
    expect(page3.startItem).toBe(41);
    expect(page3.endItem).toBe(45);
    expect(page3.pageItems).toHaveLength(5);
    expect(page3.pageItems[4].id).toBe('job-45');
  });
});

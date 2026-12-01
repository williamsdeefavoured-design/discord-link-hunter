import { describe, it, expect } from 'vitest';
import { ConfigSchema, maskSecret } from '../packages/config/src/index.js';

describe('Environment & Config Validation', () => {
  it('parses valid minimal environment with defaults', () => {
    const parsed = ConfigSchema.safeParse({});
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.SEARCH_MODE).toBe('mock');
      expect(parsed.data.API_PORT).toBe(3001);
      expect(parsed.data.SEARCH_MAX_QUERIES_PER_JOB).toBe(12);
      expect(parsed.data.AI_PROVIDER).toBe('none');
    }
  });

  it('correctly transforms comma-separated allowed discord user ids', () => {
    const parsed = ConfigSchema.safeParse({
      ALLOWED_DISCORD_USER_IDS: '123456, 789101,  ',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.ALLOWED_DISCORD_USER_IDS).toEqual(['123456', '789101']);
    }
  });

  it('masks sensitive secrets safely without leaking values', () => {
    expect(maskSecret('')).toBe('(not configured)');
    expect(maskSecret('secret123')).toBe('secr...t123');
    expect(maskSecret('short')).toBe('********');
  });

  it('parses SEARCH_APPROVED_PAGE_PREFIXES and enforces search config bounds', () => {
    const parsed = ConfigSchema.safeParse({
      SEARCH_APPROVED_PAGE_PREFIXES: 'https://example.com/public/, https://forum.example/threads/ , ',
      SEARCH_MAX_QUERIES_PER_JOB: '24',
      SEARCH_MAX_RESULTS_PER_QUERY: '8',
      SEARCH_MAX_CONCURRENT_REQUESTS: '4',
      SEARCH_DAILY_PROVIDER_REQUEST_CAP: '100',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.SEARCH_APPROVED_PAGE_PREFIXES).toEqual([
        'https://example.com/public/',
        'https://forum.example/threads/',
      ]);
      expect(parsed.data.SEARCH_MAX_QUERIES_PER_JOB).toBe(24);
      expect(parsed.data.SEARCH_MAX_RESULTS_PER_QUERY).toBe(8);
      expect(parsed.data.SEARCH_MAX_CONCURRENT_REQUESTS).toBe(4);
      expect(parsed.data.SEARCH_DAILY_PROVIDER_REQUEST_CAP).toBe(100);
    }

    expect(ConfigSchema.safeParse({ SEARCH_MAX_QUERIES_PER_JOB: '97' }).success).toBe(false);
    expect(ConfigSchema.safeParse({ SEARCH_MAX_RESULTS_PER_QUERY: '11' }).success).toBe(false);
    expect(ConfigSchema.safeParse({ SEARCH_MAX_CONCURRENT_REQUESTS: '9' }).success).toBe(false);
  });

  it('rejects unsafe SEARCH_APPROVED_PAGE_PREFIXES values during config parsing', () => {
    const invalidCases = [
      'http://example.com/public/',
      'https://localhost/public/',
      'https://app.internal/public/',
      'https://service.local/public/',
      'https://127.0.0.1/public/',
      'https://[::1]/public/',
      'https://user:pass@example.com/public/',
      'https://example.com/public/?token=abc',
      'https://example.com/public/#section',
      'https://example.com:8443/public/',
    ];

    for (const prefix of invalidCases) {
      const parsed = ConfigSchema.safeParse({ SEARCH_APPROVED_PAGE_PREFIXES: prefix });
      expect(parsed.success, `Expected rejection for ${prefix}`).toBe(false);
    }

    const valid = ConfigSchema.safeParse({
      SEARCH_APPROVED_PAGE_PREFIXES: 'https://research.example/public/, https://community.example/threads/gold',
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.SEARCH_APPROVED_PAGE_PREFIXES).toEqual([
        'https://research.example/public/',
        'https://community.example/threads/gold',
      ]);
    }
  });
});


import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { expect, it, vi } from 'vitest';
import * as client from '../packages/db/src/client.js';
import { applyMigrations, InMemoryRepository, JobQueueManager, PostgresRepository } from '@discord-link-hunter/db';
import { rankInviteResults, type RankedInviteResult } from '@discord-link-hunter/core';

it.skipIf(!process.env.DLH_TEST_DATABASE_URL)('enforces quota, terminal state, atomic results and historical identity across database connections', async () => {
  const url = new URL(process.env.DLH_TEST_DATABASE_URL!);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/discord_link_hunter_test' || url.search || url.hash) throw new Error('Dedicated loopback test database required');
  const schema = 'lh_' + randomUUID().replaceAll('-', '');
  const admin = postgres(url.href, { max: 1, onnotice: () => {} });
  const pool = postgres(url.href, { max: 6, connection: { search_path: schema }, onnotice: () => {} });
  const db = vi.spyOn(client, 'getDbClient');
  try {
    await admin`create schema ${admin(schema)}`;
    await applyMigrations(pool);
    db.mockReturnValue(client.createDatabase(pool));
    const first = new PostgresRepository(), second = new PostgresRepository();
    await pool`insert into provider_usage(id,provider,request_count,recorded_at) values ('yesterday','serper',50,now()-interval '1 day')`;
    const grants = await Promise.all(Array.from({ length: 12 }, (_, i) => i % 2 ? first.reserveRequest('serper', 1, 3) : second.reserveRequest('tavily', 2, 3)));
    expect(grants.filter(Boolean)).toHaveLength(3);
    const usage = await first.getProviderStats();
    expect(usage.serper.requests + usage.tavily.requests).toBe(3);
    expect(usage.tavily.credits).toBe(2 * usage.tavily.requests);

    await first.deferRequests('search:serper', new Date(Date.now() + 60000));
    expect(await second.reserveRequest('serper', 1, 99)).toBe('cooldown');
    const slots = await Promise.all([first.takeRequestSlot('page:fixture', 60000), second.takeRequestSlot('page:fixture', 60000)]);
    expect(slots.filter(Boolean)).toHaveLength(1);

    const sample = await new JobQueueManager(new InMemoryRepository()).createJob({
      topics: [], languages: [], minMembers: 800, maxMembers: 5000, limit: 3, depth: 1 }, undefined, 'mock');
    await expect(first.saveJob({ ...sample, params: { ...sample.params, minMembers: -1, maxMembers: undefined } })).rejects.toThrow();
    await expect(first.saveJob({ ...sample, params: { ...sample.params, minMembers: undefined, maxMembers: -1 } })).rejects.toThrow();
    await expect(first.saveJob({ ...sample, params: { ...sample.params, minMembers: 5001, maxMembers: 5000 } })).rejects.toThrow();
    await first.saveJob({ ...sample, id: 'open-ended-valid', params: { ...sample.params, minMembers: 800, maxMembers: undefined } });
    expect((await first.getJob('open-ended-valid'))?.params.maxMembers).toBeUndefined();
    const [rlsRow] = await pool`
      SELECT c.relrowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = ${schema} AND c.relname = 'discovery_request_gates'
    `;
    expect(rlsRow?.relrowsecurity).toBe(true);
    await first.saveJob(sample);
    expect((await Promise.all([first.claimJob(sample.id), second.claimJob(sample.id)])).sort()).toEqual([false, true]);
    expect(await second.cancelActive(sample.id)).toBe(true);
    expect(await first.checkpoint(sample.id)).toBe(false);
    expect(await first.finishJob({ ...sample, status: 'completed' })).toBe(false);
    expect((await second.getJob(sample.id))?.status).toBe('cancelled');

    const [row] = rankInviteResults([{ invite: { code: 'original', canonicalUrl: 'https://discord.gg/original', status: 'valid',
      community: { id: 'guild', name: 'Markets', approximateMemberCount: 800 }, lastVerifiedAt: new Date().toISOString() }, sources: [] }], [], []);
    row.alternateInviteCodes = ['alias'];
    row.membershipRange = { minMembers: 800, maxMembers: 5000 };
    const earlier = { ...sample, id: 'earlier', createdAt: '2020-01-01T00:00:00Z' };
    await first.saveJob(earlier);
    await first.claimJob(earlier.id);
    const invalid = { ...row, invite: { ...row.invite, code: 'x'.repeat(65) } };
    await expect(first.finishJob({ ...earlier, status: 'completed', results: [row, invalid] })).rejects.toThrow();
    expect((await first.getJob(earlier.id))?.status).toBe('running');
    expect(await first.getJobResults(earlier.id)).toEqual([]);
    await first.finishJob({ ...earlier, status: 'completed', results: [row] });
    const changed: RankedInviteResult = { ...row, invite: { ...row.invite, code: 'new-code', community: { ...row.invite.community!, approximateMemberCount: 9000 } } };
    await first.saveJob({ ...sample, id: 'later' });
    await first.saveResults('later', [changed]);
    expect((await first.getJobResults('earlier'))[0]).toMatchObject({ alternateInviteCodes: ['alias'], invite: { community: { approximateMemberCount: 800 } } });
    expect(await second.getPreviouslySeen(sample, [changed])).toContain('guild:guild');
    expect(await second.getPreviouslySeen(sample, [{ ...changed, invite: { ...changed.invite, code: 'alias', community: null } }])).toContain('invite:alias');
    expect(await second.getPreviouslySeen(sample, [{ ...changed, invite: { ...changed.invite, code: 'original', community: { id: 'different', name: 'Markets' } } }])).toEqual(new Set());
    const stale = { ...sample, id: 'stale', status: 'running' as const, startedAt: '2020-01-01T00:00:00Z' };
    await first.saveJob(stale);
    expect(await second.expireStaleJobs(new Date(Date.now() - 60000))).toContain('stale');
    expect(await first.finishJob({ ...stale, status: 'completed' })).toBe(false);
  } finally {
    db.mockRestore();
    await pool.end();
    try { await admin`drop schema if exists ${admin(schema)} cascade`; } finally { await admin.end(); }
  }
}, 30000);

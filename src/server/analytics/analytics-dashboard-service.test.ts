import { beforeEach, describe, expect, it, vi } from 'vitest';
const { findMany, transaction } = vi.hoisted(() => ({ findMany: vi.fn(async () => []), transaction: vi.fn() }));
vi.mock('@/server/db/prisma', () => ({ getPrisma: () => ({ $transaction: transaction }) }));
import { getAnalyticsDashboard } from './analytics-service';
import type { CurrentUser } from '@/server/auth/current-user';
const user: CurrentUser = { id: 'u', schoolId: 'school-a', login: 'test', displayName: 'Test', role: 'ADMIN' };
beforeEach(() => {
  vi.clearAllMocks();
  transaction.mockImplementation(async callback => callback(Object.fromEntries(['trainingGroup', 'child', 'invoice', 'payment', 'trialParticipant', 'attendanceRecord', 'task', 'auditLog', 'subscription'].map(name => [name, { findMany }]))));
});
describe('analytics access and query scope', () => {
  it('scopes every source query to the authenticated school in one consistent snapshot', async () => {
    const result = await getAnalyticsDashboard(user, { month: '2026-12' }, new Date('2026-12-20T12:00:00Z'));
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'RepeatableRead' });
    expect(findMany).toHaveBeenCalledTimes(9);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ action: { in: expect.arrayContaining(['INVOICE_CANCELLED_ON_CHILD_ARCHIVE']) } }) }));
    for (const [query] of findMany.mock.calls as unknown as Array<[{ where: Record<string, unknown> }]>) {
      expect(query.where.schoolId === 'school-a' || (query.where.lesson as { schoolId?: string })?.schoolId === 'school-a').toBe(true);
    }
    expect(result.history).toHaveLength(12);
    expect(result.metrics.every(metric => metric.value === 0)).toBe(true);
  });
  it('denies a coach before loading any financial data', async () => {
    await expect(getAnalyticsDashboard({ ...user, role: 'COACH' })).rejects.toThrow();
    expect(transaction).not.toHaveBeenCalled();
  });
});

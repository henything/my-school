import { requireRole } from '@/server/auth/current-user';
import { getAnalyticsDashboard } from '@/server/analytics/analytics-service';
import { ADMIN_ROLES } from '@/server/rbac/rbac';
import { AnalyticsDashboardView } from './analytics-dashboard';
export const dynamic = 'force-dynamic';
export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole(ADMIN_ROLES);
  const params = await searchParams;
  let dashboard;
  try {
    dashboard = await getAnalyticsDashboard(user, params);
  } catch (error) {
    if (error instanceof Error && error.message === 'Выберите существующий месяц, не позже текущего.') return <section className="panel p-6"><h1 className="text-2xl font-bold">Некорректный период</h1><p className="my-4">{error.message}</p><a className="text-[var(--accent)] underline" href="/admin/analytics">Открыть текущий месяц</a></section>;
    throw error;
  }
  return <AnalyticsDashboardView dashboard={dashboard} />;
}

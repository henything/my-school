import { requireApiUser } from '@/server/auth/api-user';
import { ADMIN_ROLES } from '@/server/rbac/rbac';
import { getAnalyticsDashboard } from '@/server/analytics/analytics-service';
import { createAnalyticsWorkbook } from '@/server/analytics/analytics-export';
import { jsonError } from '@/lib/http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const current = await requireApiUser(ADMIN_ROLES);
  if (!current.ok) return jsonError(current.error, current.status);
  try {
    const dashboard = await getAnalyticsDashboard(current.user, Object.fromEntries(new URL(request.url).searchParams));
    const buffer = await createAnalyticsWorkbook(dashboard);
    return new Response(new Uint8Array(buffer), { headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="analytics-${dashboard.month}.xlsx"`,
      'Cache-Control': 'private, no-store'
    } });
  } catch (error) {
    if (error instanceof Error && error.message === 'Выберите существующий месяц, не позже текущего.') return jsonError(error.message, 400);
    console.error('Analytics export failed', error instanceof Error ? error.name : 'UnknownError');
    return jsonError('Не удалось подготовить отчёт. Попробуйте обновить страницу.', 500);
  }
}

import { notFound } from "next/navigation";
import Link from "next/link";
import { requireRole } from "@/server/auth/current-user";
import { ADMIN_ROLES } from "@/server/rbac/rbac";
import { notificationOverview } from "@/server/notifications/reminder-service";
import { NotificationContactForm, NotificationDashboard } from "../../notification-dashboard";
import { ReminderButton } from "@/components/reminder-button";

export default async function ParentNotificationsPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole(ADMIN_ROLES);
  const { id } = await params;
  const overview = await notificationOverview(user, id);
  const parent = overview.parents[0];
  if (!parent) notFound();
  return <div className="grid gap-6">
    <Link href="/admin/notifications" className="text-sm underline">Все уведомления</Link>
    <h1 className="text-2xl font-bold">{parent.fullName ?? "Родитель"}: уведомления</h1>
    <NotificationContactForm parent={parent} />
    <section className="panel grid gap-3 p-5"><h2 className="text-lg font-bold">Напомнить об оплате</h2><p>Просроченных счетов: {parent.overdueCount}</p>{parent.paymentCheckError ? <p role="alert" className="text-sm text-[var(--danger)]">{parent.paymentCheckError}</p> : null}{parent.overdueCount && !parent.paymentCheckError ? <ReminderButton parentId={parent.id} /> : null}</section>
    <NotificationDashboard overview={overview} showParents={false} />
  </div>;
}

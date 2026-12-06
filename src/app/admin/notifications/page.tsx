import { requireRole } from "@/server/auth/current-user";
import { ADMIN_ROLES } from "@/server/rbac/rbac";
import { getNotificationSettings } from "@/server/notifications/settings-service";
import { notificationOverview } from "@/server/notifications/reminder-service";
import { NotificationDashboard } from "./notification-dashboard";
import { NotificationSettingsPanel } from "./settings-form";

export default async function NotificationsPage() {
  const user = await requireRole(ADMIN_ROLES);
  const [settings, overview] = await Promise.all([getNotificationSettings(user), notificationOverview(user)]);
  return <div className="grid gap-6">
    <section>
      <h1 className="text-2xl font-bold">Уведомления</h1>
      <p className="mt-2 text-sm text-[var(--muted)]">Правила напоминаний родителям о просроченных счетах. Время — московское.</p>
    </section>
    <div className="rounded-lg border border-[#ffe08a] bg-[var(--yellow-soft)] p-4 text-sm" role="note">
      {overview.connection.deliveryEnabled ? "Отправка VK включена. Ручные напоминания требуют подтверждения, автоматические работают по сохранённым правилам." : overview.connection.configured ? "Подключение VK настроено, но отправка выключена на сервере. Можно проверять привязки и просматривать тексты." : "VK пока не настроен. Можно подготовить привязки родителей и просмотреть тексты без отправки."}
    </div>
    <NotificationSettingsPanel initialSettings={settings} />
    <NotificationDashboard overview={overview} />
  </div>;
}

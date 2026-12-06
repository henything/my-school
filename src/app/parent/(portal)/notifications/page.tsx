import { requireRole } from "@/server/auth/current-user";
import { getActiveParentAccount } from "@/server/parents/parent-auth-service";
import { getPrisma } from "@/server/db/prisma";
import { formatDateTime } from "@/lib/date-format";
import Link from "next/link";

export default async function ParentNotificationsPage() {
  const user = await requireRole(["PARENT"]);
  const account = await getActiveParentAccount(user);
  const deliveries = await getPrisma().notificationDelivery.findMany({ where: { schoolId: user.schoolId, parentId: account.parentId, status: "SENT" }, orderBy: { sentAt: "desc" }, take: 50 });
  return <div className="grid gap-6">
    <h1 className="text-2xl font-bold">Уведомления</h1>
    <p className="text-sm text-[var(--muted)]">Последние напоминания, отправленные вам через VK.</p>
    {deliveries.map(d => <article key={d.id} className="panel grid gap-3 p-5"><p className="text-xs text-[var(--muted)]">{formatDateTime(d.sentAt)}</p><p className="whitespace-pre-wrap break-words text-sm">{d.message}</p><Link className="font-bold underline" href="/parent/payments">Открыть счета</Link></article>)}
    {!deliveries.length ? <p className="panel p-5 text-sm">Уведомлений пока нет.</p> : null}
  </div>;
}

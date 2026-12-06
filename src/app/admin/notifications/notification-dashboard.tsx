"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { notificationAction, ReminderButton } from "@/components/reminder-button";
import { formatDateTime } from "@/lib/date-format";
import { vkProfileHref } from "@/lib/vk-profile";
import type { notificationOverview } from "@/server/notifications/reminder-service";
import { AutoVkSync } from "./auto-vk-sync";

export const deliveryLabels: Record<string, string> = { SKIPPED: "Не отправлено", PREVIEW: "Предпросмотр", QUEUED: "В очереди", PROCESSING: "Отправляется", RETRY: "Повторная попытка", SENT: "Отправлено", FAILED: "Ошибка", CANCELLED: "Отменено" };
const unsuccessfulStatuses = new Set(["FAILED", "SKIPPED", "CANCELLED", "RETRY"]);
export function deliveryReason(delivery: { status: string; error: string | null }) {
  if (delivery.status === "SENT") return "—";
  if (delivery.error && /\b(900|901|902)\b|родителю недоступны сообщения|VK недоступен.*родител|разрешени[ея] на сообщения/i.test(delivery.error)) {
    return "Не удалось отправить сообщение в VK. Проверьте, что ссылка ведёт на нужного родителя и он разрешил сообщения от сообщества.";
  }
  return delivery.error ?? "—";
}
type Overview = Awaited<ReturnType<typeof notificationOverview>>;

export function NotificationDashboard({ overview, showParents = true }: { overview: Overview; showParents?: boolean }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("ALL");
  const [logQuery, setLogQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const pending = overview.history.some(d => ["QUEUED", "RETRY", "PROCESSING"].includes(d.status));
  useEffect(() => { if (!pending) return; const timer = setInterval(() => router.refresh(), 15000); return () => clearInterval(timer); }, [pending, router]);
  async function synchronize() {
    setBusy(true); setError(""); setSyncMessage("Синхронизируем сохранённые ссылки…");
    let afterId: string | undefined; let synced = 0; let errors = 0;
    try {
      do {
        const batch = await notificationAction({ action: "syncAll", ...(afterId ? { afterId } : {}) });
        synced += batch.results.filter((r: { status: string }) => r.status === "SYNCED").length;
        errors += batch.results.filter((r: { status: string }) => r.status === "ERROR").length;
        if (batch.nextCursor && batch.nextCursor === afterId) throw new Error("Не удалось продолжить синхронизацию.");
        afterId = batch.nextCursor ?? undefined;
        setSyncMessage(`Синхронизировано: ${synced}. Требуют проверки: ${errors}.`);
      } while (afterId);
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Синхронизация не завершена."); router.refresh(); }
    finally { setBusy(false); }
  }
  const parents = overview.parents.filter(p => `${p.fullName ?? ""} ${p.contact?.vkUserId ?? ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <div className="grid gap-6">
    <AutoVkSync configured={overview.connection.configured} sourcesKey={overview.parents.map(p => `${p.id}:${p.vkProfileUrl ?? ""}`).join("|")} />
    {showParents ? <section className="panel grid gap-4 p-5">
      <h2 className="text-lg font-bold">Родители и привязки VK</h2>
      <p className="text-sm text-[var(--muted)]">Ссылки из карточек родителей подхватываются автоматически. Повторно вводить их не нужно. Проверка привязок не отправляет сообщения.</p>
      <div><Button variant="secondary" disabled={busy} onClick={synchronize}>Проверить привязки сейчас</Button></div>
      {syncMessage ? <p role="status" className="text-sm">{syncMessage}</p> : null}
      <label className="grid gap-2 text-sm font-semibold">Найти родителя<input className="field" value={query} onChange={e => setQuery(e.target.value)} placeholder="Имя или ID VK" /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        {parents.map(p => <div key={p.id} className="grid gap-2 rounded-lg border border-[var(--line)] p-4">
          <Link className="font-bold underline" href={`/admin/notifications/parents/${p.id}`}>{p.fullName ?? "Родитель без имени"}</Link>
          {p.vkProfileUrl ? <p className="break-all text-sm">VK: {vkProfileHref(p.vkProfileUrl) ? <a href={vkProfileHref(p.vkProfileUrl)!} target="_blank" rel="noreferrer" className="underline">{p.vkProfileUrl}</a> : p.vkProfileUrl}</p> : null}
          <p className="text-sm">{p.contact ? `${p.contact.vkUserId} · ${permissionLabel(p.contact.permission)}` : p.vkProfileUrl ? "Ссылка сохранена, привязка будет проверена автоматически." : "Ссылка VK не указана в карточке родителя."}</p>
          {p.vkSyncError ? <p className="text-xs text-[var(--danger)]">{p.vkSyncError}</p> : null}
          <p className="text-sm">Просроченных счетов: {p.overdueCount}</p>
          {!p.accountActive ? <p className="text-xs text-[var(--muted)]">Родительский кабинет не активирован</p> : null}
          {p.overdueCount ? <ReminderButton parentId={p.id} /> : null}
        </div>)}
      </div>
      {!parents.length ? <p className="text-sm">Родители не найдены.</p> : null}
    </section> : null}
    <section className="panel grid gap-4 p-5">
      <h2 className="text-lg font-bold">Журнал напоминаний</h2>
      <p className="text-sm text-[var(--muted)]">Последние 50 записей об отправке напоминаний.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-2 text-sm font-semibold">Поиск в журнале<input className="field" value={logQuery} onChange={e => setLogQuery(e.target.value)} placeholder="Родитель или номер счёта" /></label>
        <label className="grid gap-2 text-sm font-semibold">Статус отправки<select className="field" value={status} onChange={e => setStatus(e.target.value)}><option value="ALL">Все</option>{Object.entries(deliveryLabels).filter(([key]) => key !== "PREVIEW").map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      </div>
      {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
      <div className="overflow-x-auto">
        <table className="data-table min-w-[980px]" aria-label="Журнал уведомлений">
          <thead><tr><th>Отправлено</th><th>Родитель и счета</th><th>Канал</th><th>Кем отправлено</th><th>Статус</th><th>Попытки</th><th>Причина</th></tr></thead>
          <tbody>{overview.history.filter(d => (status === "ALL" || d.status === status) && `${d.parentName ?? ""} ${(d.invoiceNumbers ?? []).join(" ")}`.toLocaleLowerCase().includes(logQuery.toLocaleLowerCase())).map(d => <tr key={d.id} className={unsuccessfulStatuses.has(d.status) ? "!bg-[var(--red-soft)]" : undefined}>
            <td className="whitespace-nowrap">{d.sentAt ? formatDateTime(d.sentAt) : "—"}</td>
            <td><Link className="font-semibold underline" href={`/admin/notifications/parents/${d.parentId}`}>{d.parentName ?? "Родитель"}</Link><div className="mt-1 text-xs text-[var(--muted)]">{(d.invoiceNumbers ?? []).join(", ") || "—"}</div></td>
            <td>VK</td>
            <td>{d.automatic ? "Системой" : "Админом"}</td>
            <td><span className="badge">{deliveryLabels[d.status] ?? d.status}</span></td>
            <td>{d.attempts}</td>
            <td className="min-w-64">
              <p className="text-sm">{deliveryReason(d)}</p>
            </td>
          </tr>)}</tbody>
        </table>
      </div>
      {!overview.history.some(d => (status === "ALL" || d.status === status) && `${d.parentName ?? ""} ${(d.invoiceNumbers ?? []).join(" ")}`.toLocaleLowerCase().includes(logQuery.toLocaleLowerCase())) ? <p className="text-sm text-[var(--muted)]">Уведомления по фильтрам не найдены.</p> : null}
    </section>
  </div>;
}

export function permissionLabel(permission: string) { return ({ UNKNOWN: "нужна проверка разрешения", ALLOWED: "сообщения разрешены", DENIED: "сообщения недоступны" } as Record<string,string>)[permission] ?? permission; }

export function NotificationContactForm({ parent }: { parent: Overview["parents"][number] }) {
  const router = useRouter();
  const [vkUserId, setVkUserId] = useState(parent.contact?.vkUserId ?? parent.vkProfileUrl?.match(/\/id(\d+)/)?.[1] ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function action(verify: boolean) {
    setBusy(true); setMessage(""); setError("");
    try {
      const result = await notificationAction(verify ? { action: "verify", parentId: parent.id } : { action: "contact", parentId: parent.id, vkUserId, identityConfirmed: confirmed });
      setMessage(verify ? result.allowed ? "Сообщения разрешены." : "Родитель запретил сообщения сообщества." : "Привязка сохранена. Проверьте разрешение на сообщения.");
      if (!verify) setConfirmed(false);
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Не удалось сохранить привязку."); }
    finally { setBusy(false); }
  }
  async function resolve() {
    setBusy(true); setError(""); setMessage("");
    try { const result = await notificationAction({ action: "resolve", parentId: parent.id }); setVkUserId(result.vkUserId); setConfirmed(false); setMessage("ID найден. Проверьте владельца профиля перед сохранением."); }
    catch (e) { setError(e instanceof Error ? e.message : "Не удалось определить ID."); }
    finally { setBusy(false); }
  }
  return <section className="panel grid gap-4 p-5">
    <h2 className="text-lg font-bold">Привязка VK</h2>
    <VkSourceSyncForm key={parent.vkProfileUrl ?? ""} parent={parent} />
    <p className="text-sm">Текущая привязка: {parent.contact ? `${parent.contact.vkUserId} · ${permissionLabel(parent.contact.permission)}` : "не задана"}</p>
    {parent.vkSyncAttemptedAt ? <p className="text-xs text-[var(--muted)]">Последняя синхронизация: {formatDateTime(parent.vkSyncAttemptedAt)}</p> : null}
    {parent.vkSyncError ? <p className="text-sm text-[var(--danger)]">{parent.vkSyncError}</p> : null}
    <details><summary className="cursor-pointer text-sm font-bold">Ручная привязка и проверка разрешения</summary>
    <form className="mt-4 grid gap-4" onSubmit={e => { e.preventDefault(); void action(false); }}>
    {parent.vkProfileUrl ? <div><Button type="button" variant="secondary" size="sm" disabled={busy} onClick={resolve}>Найти ID по ссылке VK</Button></div> : null}
    <label className="grid gap-2 text-sm font-semibold">Числовой ID личного профиля VK<input className="field" inputMode="numeric" pattern="[1-9][0-9]{0,11}" required value={vkUserId} onChange={e => { setVkUserId(e.target.value); setConfirmed(false); }} disabled={busy} /></label>
    <label className="flex items-start gap-3 text-sm"><input className="mt-1" type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={busy} />Я проверил диалог сообщества: этот профиль принадлежит указанному родителю.</label>
    <p className="text-xs text-[var(--muted)]">Изменение привязки отменит ожидающие напоминания. Совпадение имени само по себе не подтверждает личность.</p>
    <div className="flex flex-wrap gap-3"><Button disabled={busy || !confirmed}>Сохранить привязку</Button><Button type="button" variant="secondary" disabled={busy || !parent.contact} onClick={() => action(true)}>Проверить разрешение VK</Button></div>
    {message ? <p role="status" className="text-sm">{message}</p> : null}{error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
    </form></details>
  </section>;
}

function VkSourceSyncForm({ parent }: { parent: Overview["parents"][number] }) {
  const router = useRouter();
  const [url, setUrl] = useState(parent.vkProfileUrl ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function synchronize(save: boolean) {
    setBusy(true); setMessage(""); setError("");
    try {
      const result = await notificationAction(save ? { action: "saveSource", parentId: parent.id, vkProfileUrl: url } : { action: "sync", parentId: parent.id });
      if (result.status === "ERROR") throw new Error(result.error);
      setMessage(result.status === "SYNCED" ? `Профиль синхронизирован: ${permissionLabel(result.permission)}.` : "Сохранено. Ссылки для синхронизации нет либо запись изменилась.");
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Не удалось синхронизировать VK."); router.refresh(); }
    finally { setBusy(false); }
  }
  const href = vkProfileHref(parent.vkProfileUrl);
  return <form className="grid gap-3" onSubmit={e => { e.preventDefault(); void synchronize(true); }}>
    <p className="text-sm text-[var(--muted)]">Это та же ссылка, что в карточке родителя. Повторно вводить её при просрочке не нужно.</p>
    {href ? <a href={href} target="_blank" rel="noreferrer" className="text-sm underline">Открыть сохранённый профиль VK</a> : null}
    <label className="grid gap-2 text-sm font-semibold">Ссылка VK из карточки родителя<input className="field" value={url} onChange={e => setUrl(e.target.value)} disabled={busy} placeholder="https://vk.ru/имя или @имя" /></label>
    <div className="flex flex-wrap gap-3"><Button disabled={busy}>Сохранить ссылку и синхронизировать</Button><Button type="button" variant="secondary" disabled={busy || !parent.vkProfileUrl} onClick={() => synchronize(false)}>Синхронизировать сохранённую ссылку</Button></div>
    {message ? <p role="status" className="text-sm">{message}</p> : null}{error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
  </form>;
}

"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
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
  const pending = overview.history.some(d => ["QUEUED", "RETRY", "PROCESSING"].includes(d.status));
  useEffect(() => { if (!pending) return; const timer = setInterval(() => router.refresh(), 15000); return () => clearInterval(timer); }, [pending, router]);
  const parents = overview.parents.filter(p => `${p.fullName ?? ""} ${p.contact?.vkUserId ?? ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())).sort((a, b) => Number(b.overdueCount > 0) - Number(a.overdueCount > 0) || (a.fullName ?? "").localeCompare(b.fullName ?? "", "ru"));
  return <div className="grid gap-6">
    <AutoVkSync configured={overview.connection.configured} sourcesKey={overview.parents.map(p => `${p.id}:${p.vkProfileUrl ?? ""}`).join("|")} />
    {showParents ? <section className="panel grid gap-4 p-5">
      <h2 className="text-lg font-bold">Родители и привязки VK</h2>
      <p className="text-sm text-[var(--muted)]">Ссылки из карточек родителей подхватываются автоматически. Повторно вводить их не нужно. Проверка привязок не отправляет сообщения.</p>
      <label className="grid gap-2 text-sm font-semibold">Найти родителя<input className="field" value={query} onChange={e => setQuery(e.target.value)} placeholder="Имя или ID VK" /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        {parents.map(p => <div key={p.id} className="grid gap-2 rounded-lg border border-[var(--line)] p-4">
          <Link className="font-bold underline" href={`/admin/notifications/parents/${p.id}`}>{p.fullName ?? "Родитель без имени"}</Link>
          {p.vkProfileUrl ? <p className="break-all text-sm">VK: {vkProfileHref(p.vkProfileUrl) ? <a href={vkProfileHref(p.vkProfileUrl)!} target="_blank" rel="noreferrer" className="underline">{p.vkProfileUrl}</a> : p.vkProfileUrl}</p> : null}
          <p className="text-sm">{p.contact ? `${p.contact.vkUserId} · ${permissionLabel(p.contact.permission)}` : p.vkProfileUrl ? "Ссылка сохранена, привязка будет проверена автоматически." : "Ссылка VK не указана в карточке родителя."}</p>
          {p.vkSyncError ? <p className="text-xs text-[var(--danger)]">{p.vkSyncError}</p> : null}
          <p className="text-sm">Просроченных счетов: {p.overdueCount}</p>
          {!p.accountActive ? <p className="text-xs text-[var(--muted)]">Родительский кабинет не активирован</p> : null}
          {p.paymentCheckError ? <p role="alert" className="text-sm text-[var(--danger)]">{p.paymentCheckError}</p> : null}
          {p.overdueCount && !p.paymentCheckError ? <ReminderButton parentId={p.id} /> : null}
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
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState(parent.vkProfileUrl ?? "");
  const [pending, setPending] = useState<"save" | "verify" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [dialogError, setDialogError] = useState("");
  const busy = pending !== null;
  const href = vkProfileHref(parent.vkProfileUrl);
  function edit() {
    setUrl(parent.vkProfileUrl ?? ""); setDialogError(""); setNotice(""); setError("");
    dialog.current?.showModal();
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextUrl = url.trim();
    if (!nextUrl) { setDialogError("Введите ссылку на профиль VK."); return; }
    setPending("save"); setDialogError(""); setNotice(""); setError("");
    try {
      const result = await notificationAction({ action: "saveSource", parentId: parent.id, vkProfileUrl: nextUrl });
      setNotice(result.status === "SKIPPED" ? result.error ?? "Данные изменились. Проверьте актуальную ссылку." : result.status === "ERROR" ? "Ссылка сохранена, но привязку пока не удалось проверить." : "Ссылка обновлена.");
      dialog.current?.close(); router.refresh();
    } catch (e) { setDialogError(e instanceof Error ? e.message : "Не удалось сохранить ссылку."); }
    finally { setPending(null); }
  }
  async function verify() {
    setPending("verify"); setNotice(""); setError("");
    try {
      const result = await notificationAction({ action: "verify", parentId: parent.id });
      setNotice(result.allowed ? "Сообщения разрешены." : "Сообщения от сообщества пока не разрешены.");
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Не удалось проверить разрешение VK."); }
    finally { setPending(null); }
  }
  return <section className="panel grid gap-3 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-bold">Привязка VK</h2>
      <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={edit}>Изменить ссылку</Button>
    </div>
    {href ? <a href={href} target="_blank" rel="noreferrer" className="break-all text-sm underline">{parent.vkProfileUrl}</a>
      : <p className="break-all text-sm text-[var(--muted)]">{parent.vkProfileUrl || "Ссылка VK не указана."}</p>}
    {parent.vkSyncError ? <p role="alert" className="text-sm text-[var(--danger)]">{parent.vkSyncError}</p>
      : parent.contact ? <p className="text-sm">{permissionLabel(parent.contact.permission)}</p>
      : parent.vkProfileUrl ? <p className="text-sm text-[var(--muted)]">Привязка ещё не проверена.</p> : null}
    {parent.vkProfileUrl || parent.contact ? <div><Button type="button" variant="secondary" size="sm" disabled={busy} onClick={verify}>{pending === "verify" ? "Проверяем…" : "Проверить разрешение VK"}</Button></div> : null}
    {notice ? <p role="status" className="text-sm">{notice}</p> : null}
    {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
    <dialog ref={dialog} onCancel={e => { if (pending === "save") e.preventDefault(); }} aria-labelledby={"vk-link-title-" + parent.id} className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-lg bg-white p-5 backdrop:bg-black/40">
      <form className="grid gap-4" onSubmit={save}>
        <h2 id={"vk-link-title-" + parent.id} className="text-xl font-bold">Изменить ссылку VK</h2>
        <label className="grid gap-2 text-sm font-semibold">Ссылка на профиль VK
          <input className="field" inputMode="url" autoFocus autoComplete="off" required value={url} onChange={e => { setUrl(e.target.value); setDialogError(""); }} disabled={pending === "save"} placeholder="https://vk.ru/имя или @имя" />
        </label>
        {dialogError ? <p role="alert" className="text-sm text-[var(--danger)]">{dialogError}</p> : null}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={pending === "save"}>{pending === "save" ? "Сохраняем…" : "Сохранить"}</Button>
          <Button type="button" variant="secondary" disabled={pending === "save"} onClick={() => dialog.current?.close()}>Отмена</Button>
        </div>
      </form>
    </dialog>
  </section>;
}

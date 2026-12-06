"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { NotificationSettingsInput } from "@/server/notifications/settings";

export function NotificationSettingsPanel({ initialSettings }: { initialSettings: NotificationSettingsInput }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return <section className="panel flex flex-wrap items-center justify-between gap-4 p-5">
    <div><h2 className="text-lg font-bold">Настройка</h2><p className="mt-1 text-sm text-[var(--muted)]">Первое уведомление, время отправки, повторы и действия при оставшемся долге.</p></div>
    <Button variant="secondary" onClick={() => { setOpen(true); dialog.current?.showModal(); }}>Настроить уведомления</Button>
    <dialog ref={dialog} onClose={() => setOpen(false)} aria-labelledby="notification-settings-title" className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-lg bg-white p-5 backdrop:bg-black/40">
      <div className="mb-5 flex items-start justify-between gap-4"><h2 id="notification-settings-title" className="text-xl font-bold">Настройка уведомлений</h2><Button type="button" variant="secondary" size="sm" onClick={() => dialog.current?.close()}>Закрыть</Button></div>
      {open ? <NotificationSettingsForm initialSettings={initialSettings} /> : null}
    </dialog>
  </section>;
}

export function NotificationSettingsForm({ initialSettings }: { initialSettings: NotificationSettingsInput }) {
  const router = useRouter();
  const [settings, setSettings] = useState(initialSettings);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  function change<K extends keyof NotificationSettingsInput>(key: K, value: NotificationSettingsInput[K]) {
    setSettings((current) => ({ ...current, [key]: value })); setMessage(""); setError("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setMessage(""); setError("");
    try {
      const response = await fetch("/api/admin/notification-settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings)
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "Не удалось сохранить настройки.");
      setSettings(payload.settings); setMessage("Настройки сохранены."); router.refresh();
    } catch (error) { setError(error instanceof Error ? error.message : "Не удалось сохранить настройки."); }
    finally { setSaving(false); }
  }
  return <form className="grid gap-5" onSubmit={submit}>
    <h2 className="text-lg font-bold">Напоминания об оплате</h2>
    <p className="text-sm text-[var(--muted)]">Канал отправки — сообщество VK. При включении учитываются счета со сроком оплаты сегодня и позже. Более старые долги доступны для ручного напоминания.</p>
    <fieldset disabled={saving} className="grid gap-5">
      <label className="flex items-center gap-3 font-semibold">
        <input type="checkbox" checked={settings.enabled} onChange={(e) => change("enabled", e.target.checked)} />
        Автоматические напоминания
      </label>
      <p className="text-sm text-[var(--muted)]">Просрочка начинается на следующий день после срока оплаты, если осталась неоплаченная сумма. День срока оплаты включён полностью.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="grid gap-2 text-sm font-semibold">От чего считать срок первого уведомления
          <select className="field" value={settings.firstReminderBasis} onChange={e => change("firstReminderBasis", e.target.value as NotificationSettingsInput["firstReminderBasis"])}><option value="OVERDUE">От срока оплаты</option><option value="ISSUED">От выставления счёта</option></select>
        </label>
        <label className="grid gap-2 text-sm font-semibold">Первое уведомление через, дней
          <input className="field" type="number" min={1} max={30} required value={settings.firstReminderDays} onChange={(e) => change("firstReminderDays", e.target.valueAsNumber)} />
        </label>
        <label className="grid gap-2 text-sm font-semibold">Время отправки (Москва)
          <input className="field" type="time" required value={settings.sendTime} onChange={(e) => change("sendTime", e.target.value)} />
        </label>
        <label className="grid gap-2 text-sm font-semibold">Интервал между напоминаниями, дней
          <input className="field" type="number" min={1} max={30} required value={settings.repeatAfterDays} onChange={(e) => change("repeatAfterDays", e.target.valueAsNumber)} />
        </label>
        <label className="grid gap-2 text-sm font-semibold">Максимум автоматических напоминаний по счёту
          <input className="field" type="number" min={1} max={10} required value={settings.maxReminders} onChange={(e) => change("maxReminders", e.target.valueAsNumber)} />
        </label>
      </div>
      <p className="rounded-lg bg-[var(--blue-soft)] p-3 text-sm">{settings.firstReminderBasis === "ISSUED" ? `Первое уведомление — через ${settings.firstReminderDays} дн. после выставления, но не раньше первого дня просрочки.` : `Первое уведомление — через ${settings.firstReminderDays} дн. после срока оплаты.`} Если время отправки уже прошло, уведомление будет обработано ближайшим запуском. Оплаченные и отменённые счета исключаются.</p>
      <label className="flex items-center gap-3 text-sm font-semibold">
        <input type="checkbox" checked={settings.createAdminTaskAfterLimit} onChange={(e) => change("createAdminTaskAfterLimit", e.target.checked)} />
        После последнего напоминания создать задачу администратору, если долг остался
      </label>
      <p className="text-sm text-[var(--muted)]">Счета одного родителя объединяются. Интервал действует и для ручных отправок. После достижения лимита автоматические напоминания прекращаются. Изменение настроек отменит ожидающие автоматические сообщения и пересчитает расписание.</p>
      <div><Button type="submit" disabled={saving}>{saving ? "Сохраняем…" : "Сохранить настройки"}</Button></div>
    </fieldset>
    {message ? <p role="status" className="text-sm text-[var(--success)]">{message}</p> : null}
    {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
  </form>;
}

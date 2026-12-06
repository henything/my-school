"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export async function notificationAction(body: unknown) {
  const response = await fetch("/api/admin/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? "Не удалось выполнить действие.");
  return payload;
}

export function ReminderButton({ parentId }: { parentId: string }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<{ id: string | null; message: string; paymentUrl: string; blockedReason: string | null } | null>(null);
  const [isOpen, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  async function prepare() {
    setBusy(true); setError(""); setResult("");
    try { setPreview(await notificationAction({ action: "preview", parentId })); dialog.current?.showModal(); setOpen(true); }
    catch (e) { setError(e instanceof Error ? e.message : "Ошибка подготовки."); }
    finally { setBusy(false); }
  }
  async function confirm() {
    if (!preview?.id) return;
    setBusy(true); setError("");
    try { await notificationAction({ action: "confirm", id: preview.id }); dialog.current?.close(); setResult("В очереди отправки"); router.refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : "Ошибка отправки."); }
    finally { setBusy(false); }
  }
  return <div className="grid gap-2">
    <Button size="sm" variant="secondary" disabled={busy} onClick={prepare}>Напомнить</Button>
    {result ? <span role="status" className="text-xs">{result}</span> : null}
    {error && !isOpen ? <span role="alert" className="text-xs text-[var(--danger)]">{error}</span> : null}
    <dialog ref={dialog} onClose={() => setOpen(false)} aria-label="Предпросмотр напоминания" className="m-auto max-h-[85vh] w-[calc(100%-2rem)] max-w-xl overflow-auto rounded-lg p-5 backdrop:bg-black/40">
      <h2 className="text-lg font-bold">Напоминание родителю</h2>
      <p className="mt-2 text-sm text-[var(--muted)]">В сообщение включены просроченные счета этого родителя. Отправка — от имени сообщества VK.</p>
      <pre className="my-4 whitespace-pre-wrap break-words rounded-lg bg-[var(--blue-soft)] p-4 font-sans text-sm">{preview?.message}</pre>
      <p className="break-all text-sm">Кнопка «Открыть счета»: {preview?.paymentUrl}</p>
      {preview?.blockedReason ? <p role="note" className="mt-3 text-sm text-[var(--danger)]">{preview.blockedReason} <Link className="underline" href={`/admin/notifications/parents/${parentId}`}>Карточка родителя</Link></p> : null}
      {error ? <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p> : null}
      <div className="mt-5 flex flex-wrap gap-3">
        <Button disabled={busy || !preview?.id || Boolean(preview?.blockedReason)} onClick={confirm}>Подтвердить отправку</Button>
        <Button variant="secondary" disabled={busy} onClick={() => dialog.current?.close()}>Закрыть</Button>
      </div>
    </dialog>
  </div>;
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/date-format";
import { EnrollmentStartFields } from "@/components/enrollment-start-fields";
import type { EnrollmentStartSelection } from "@/lib/enrollment-start-date";

export function TrialEnrollmentLink({ trialId, canConfigure = false, preparedDate = null }: { trialId: string; canConfigure?: boolean; preparedDate?: string | null }) {
  const router = useRouter();
  const endpoint = `/api/trials/${trialId}/enrollment-invite`;
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState("");
  const [prepared, setPrepared] = useState(preparedDate);
  const [options, setOptions] = useState<{ trialDate: string; dates: string[] } | null>(null);
  async function loadOptions() {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(endpoint, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Не удалось загрузить расписание.");
      setOptions(body);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось загрузить расписание.");
    } finally { setBusy(false); }
  }

  async function copy(schedule?: EnrollmentStartSelection) {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(endpoint, { method: "POST",
        ...(schedule ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(schedule) } : {})
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Не удалось получить ссылку.");
      const link = new URL(body.path, window.location.origin).toString();
      setPrepared(body.firstPaidDate);
      setUrl(link);
      try { await navigator.clipboard.writeText(link); setMessage("Ссылка скопирована. Отправьте её родителю лично."); }
      catch { setMessage("Скопируйте персональную ссылку и отправьте её родителю лично."); }
      if (schedule) router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Не удалось получить ссылку.");
    } finally { setBusy(false); }
  }

  return <div className="grid min-w-0 gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4">
    <p className="text-sm font-semibold">Зачисление после пробного</p>
    {prepared ? <p className="text-sm">Первое платное занятие · {formatDate(prepared)}</p> : null}
    {!prepared && canConfigure && !options ? <div><Button type="button" size="sm" disabled={busy} onClick={() => void loadOptions()}>Задать график и дату старта</Button></div> : null}
    {!prepared && options ? <>
      <p className="text-sm text-[var(--muted)]">Подтверждение создаст счёт и персональную ссылку. Родитель увидит согласованные условия при оформлении.</p>
      <EnrollmentStartFields trialDate={options.trialDate} dates={options.dates} busy={busy} confirmLabel="Подтвердить и получить ссылку" onConfirm={schedule => void copy(schedule)} />
    </> : null}
    {prepared || !canConfigure ? <div><Button type="button" size="sm" disabled={busy} onClick={() => void copy()}>Скопировать ссылку для родителя</Button></div> : null}
    {url ? <label className="label">Персональная ссылка<input className="field w-full min-w-0" readOnly value={url} onFocus={event => event.target.select()} /></label> : null}
    {message ? <p className="text-sm" role="status">{message}</p> : null}
  </div>;
}

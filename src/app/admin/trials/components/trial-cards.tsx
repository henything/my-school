"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { StatusBadge } from "@/components/badges";
import { Button } from "@/components/ui/button";

type Item = {
  id: string; childName: string | null; parentName: string | null; phone: string | null;
  date: string; group: string; status: string; completed: boolean; detail: ReactNode;
};

export function TrialCards({ items }: { items: Item[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [archive, setArchive] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const selected = items.find(i => i.id === selectedId);
  const openId = selected?.id;
  useEffect(() => {
    if (!openId) return;
    const element = dialog.current!;
    element.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { element.close(); document.body.style.overflow = previous; };
  }, [openId]); // Keep an open form intact when server data refreshes.
  useEffect(() => {
    if (openId) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 30000);
    return () => window.clearInterval(timer);
  }, [openId, router]);
  const needle = query.trim().toLocaleLowerCase("ru");
  const visible = items.filter(i => i.completed === archive &&
    [i.childName, i.parentName, i.phone, i.group].some(v => v?.toLocaleLowerCase("ru").includes(needle) ||
      (needle.replace(/\D/g, "").length >= 5 && v?.replace(/\D/g, "").includes(needle.replace(/\D/g, "")))));
  return <section className="panel min-w-0 p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-bold">Список пробников</h2>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Список заявок">
        <Button variant={archive ? "secondary" : "primary"} aria-pressed={!archive} onClick={() => setArchive(false)}>В работе · {items.filter(i => !i.completed).length}</Button>
        <Button variant={archive ? "primary" : "secondary"} aria-pressed={archive} onClick={() => setArchive(true)}>Завершённые · {items.filter(i => i.completed).length}</Button>
      </div>
    </div>
    <label className="mt-4 grid gap-1 text-sm font-semibold">Поиск по ребёнку, родителю, телефону или группе
      <input type="search" className="field w-full" value={query} onChange={e => setQuery(e.target.value)} />
    </label>
    <p className="mt-3 text-sm text-[var(--muted)]" aria-live="polite">Найдено: {visible.length}</p>
    <div className="mt-3 grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 24rem), 1fr))" }}>
      {visible.map(item => <button key={item.id} type="button" onClick={event => { trigger.current = event.currentTarget; setSelectedId(item.id); }}
        aria-haspopup="dialog" className="min-w-0 rounded-lg border border-[var(--line)] bg-white p-4 text-left transition hover:border-[var(--accent)] hover:bg-[var(--blue-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] [overflow-wrap:anywhere] [&_.badge]:max-w-full [&_.badge]:whitespace-normal">
        <span className="block text-base font-bold">{item.childName || "Пробник без имени"}</span>
        <span className="mt-2 block text-sm text-[var(--muted)]">{item.date} · {item.group}</span>
        <span className="mt-1 block text-sm">{[item.parentName, item.phone].filter(Boolean).join(" · ") || "Контакт пока не указан"}</span>
        <span className="mt-3 flex flex-wrap items-center justify-between gap-2"><StatusBadge status={item.status} /><span className="text-sm font-semibold text-[var(--accent-strong)]">Подробнее</span></span>
      </button>)}
    </div>
    {!visible.length ? <p className="py-6 text-sm text-[var(--muted)]">{query ? "По вашему запросу ничего не найдено." : archive ? "Завершённых заявок пока нет." : "Нет пробников в работе."}</p> : null}
    <dialog ref={dialog} aria-labelledby="trial-details-title" onClose={() => { setSelectedId(null); trigger.current?.focus(); }}
      onClick={e => { if (e.target === e.currentTarget) { const r=e.currentTarget.getBoundingClientRect(); if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.currentTarget.close(); } }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-5xl overflow-y-auto rounded-lg border border-[var(--line)] bg-[var(--panel)] p-4 shadow-xl backdrop:bg-black/40 sm:p-6 [overflow-wrap:anywhere]">
      {selected ? <><div className="sticky top-0 z-10 mb-4 flex flex-wrap items-center justify-between gap-3 bg-[var(--panel)] pb-3"><h2 id="trial-details-title" className="text-xl font-bold">Пробное занятие · {selected.childName || "Без имени"}</h2><Button autoFocus variant="secondary" onClick={() => dialog.current?.close()}>Закрыть</Button></div>{selected.detail}</> : null}
    </dialog>
  </section>;
}

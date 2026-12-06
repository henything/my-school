"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { notificationAction } from "@/components/reminder-button";

export function AutoVkSync({ configured, sourcesKey }: { configured: boolean; sourcesKey: string }) {
  const router = useRouter();
  const refresh = router.refresh;
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!configured) return;
    let stopped = false;
    let running = false;
    async function synchronize() {
      if (running || stopped) return;
      running = true;
      try {
        let afterId: string | undefined;
        do {
          const batch = await notificationAction({ action: "syncAll", onlyStale: true, ...(afterId ? { afterId } : {}) });
          if (stopped) return;
          if (batch.nextCursor && batch.nextCursor === afterId) throw new Error("Cursor did not advance");
          afterId = batch.nextCursor ?? undefined;
        } while (afterId);
        setError(false);
        refresh();
      } catch {
        if (!stopped) setError(true);
      } finally { running = false; }
    }
    // Let Strict Mode clean up its first mount before starting network work.
    const initial = setTimeout(() => { void synchronize(); }, 0);
    const timer = setInterval(() => { void synchronize(); }, 60000);
    return () => { stopped = true; clearTimeout(initial); clearInterval(timer); };
  }, [configured, sourcesKey, refresh]);
  return error ? <p role="status" className="text-sm text-[var(--muted)]">Не удалось автоматически обновить привязки VK. Повторим проверку через минуту.</p> : null;
}

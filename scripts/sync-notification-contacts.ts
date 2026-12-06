import "dotenv/config";
import { getPrisma } from "../src/server/db/prisma";
import { syncSavedVkContactPage } from "../src/server/notifications/contact-sync";
import { vkConfiguration } from "../src/server/notifications/vk";

async function main() {
  const schoolId = process.env.VK_SCHOOL_ID;
  if (!schoolId || !/^[0-9a-f-]{36}$/i.test(schoolId) || !vkConfiguration(schoolId).configured) {
    console.log(JSON.stringify({ configured: false, skipped: true, reason: "VK connection is not configured; saved profile links remain available." }));
    return;
  }
  const totals = { synced: 0, errors: 0, skipped: 0 };
  let afterId: string | undefined;
  do {
    const batch = await syncSavedVkContactPage(schoolId, afterId, { pauseMs: 750 });
    for (const result of batch.results) {
      if (result.status === "SYNCED") totals.synced++;
      else if (result.status === "ERROR") totals.errors++;
      else totals.skipped++;
    }
    if (batch.nextCursor && batch.nextCursor === afterId) throw new Error("Sync cursor did not advance");
    afterId = batch.nextCursor ?? undefined;
  } while (afterId);
  // Bad profiles do not prevent deployment. Their individual reasons stay on parents.
  console.log(JSON.stringify({ configured: true, ...totals }));
}
main().catch(() => {
  console.error("VK contact synchronization failed. Check database connectivity and server logs.");
  process.exitCode = 1;
}).finally(async () => { await getPrisma().$disconnect(); });

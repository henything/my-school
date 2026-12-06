import "dotenv/config";
import { runNotifications } from "../src/server/notifications/queue";
import { getPrisma } from "../src/server/db/prisma";

async function main() {
  const schoolId = process.env.VK_SCHOOL_ID;
  if (!schoolId || !/^[0-9a-f-]{36}$/i.test(schoolId)) throw new Error("Укажите VK_SCHOOL_ID.");
  // Intended for a systemd timer / cron once per minute. No overlapping in-memory loop.
  const result = await runNotifications(schoolId);
  console.log(JSON.stringify(result));
}
main().catch(() => { console.error("Обработчик уведомлений завершился с ошибкой. Проверьте конфигурацию и журнал отправки."); process.exitCode = 1; })
  .finally(async () => { await getPrisma().$disconnect(); });

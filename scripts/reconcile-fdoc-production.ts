import "dotenv/config";
import { getPrisma } from "../src/server/db/prisma";
import { reconcileProductionJourney } from "../src/server/trials/reconcile-production-journey";

if (process.env.FDOC_PROD_ENABLED !== "true") {
  console.log("[fdoc] Рабочий контур выключен; сверка пропущена.");
} else {
  const prisma = getPrisma();
  let errors = 0;
  let checked = 0;
  let lastId: string | undefined;
  try {
    for (;;) {
      const journeys = await prisma.trialTestJourney.findMany({
        where: {
          mode: "PRODUCTION", paidAt: null, id: lastId ? { gt: lastId } : undefined,
          trial: { signingPackage: { is: { status: { in: ["SENT", "WAITING", "SIGNED"] } } } }
        },
        include: { trial: { include: { signingPackage: true } } },
        orderBy: { id: "asc" }, take: 200
      });
      if (!journeys.length) break;
      lastId = journeys.at(-1)!.id;
      for (const journey of journeys) {
        checked += 1;
        try {
          await reconcileProductionJourney(journey);
          if (journey.processingError) await prisma.trialTestJourney.update({ where: { id: journey.id }, data: { processingError: null } });
        } catch (error) {
          errors += 1;
          const message = error instanceof Error ? error.message.slice(0, 500) : "неизвестная ошибка";
          await prisma.trialTestJourney.update({ where: { id: journey.id }, data: { processingError: message } });
          console.error(`[fdoc] Заявка ${journey.id}: ${message}`);
        }
      }
    }
  } finally {
    await prisma.$disconnect();
  }
  console.log(`[fdoc] Проверено заявок: ${checked}; ошибок: ${errors}.`);
  if (errors) process.exitCode = 1;
}

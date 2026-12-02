import { getPrisma } from "@/server/db/prisma";
import { activatePaidProductionJourney, finalizeSignedTestJourneyByTrialId } from "./fdoc-full-cycle-test";
import { syncTrialSigningByPackageId } from "./trial-signing-service";

export async function reconcileProductionJourney(journey: {
  trialId: string;
  trial: { signingPackage: { id: string; status: string; createdAt: Date } | null };
}) {
  const signing = journey.trial.signingPackage;
  if (signing?.status === "SENT" && Date.now() - signing.createdAt.getTime() > 10 * 60_000) {
    throw new Error("Отправка F.Doc не завершилась. Проверьте комплект у поставщика перед повторной отправкой.");
  }
  const latest = signing?.status === "WAITING" ? await syncTrialSigningByPackageId(signing.id) : signing;
  if (latest?.status !== "SIGNED") return;

  // Signed enrollment may already have invoice IDs while checkout remains locked.
  await finalizeSignedTestJourneyByTrialId(journey.trialId);
  const prisma = getPrisma();
  const updated = await prisma.trialTestJourney.findUnique({ where: { trialId: journey.trialId }, select: { invoiceId: true, paidAt: true } });
  if (!updated?.invoiceId || updated.paidAt) return;
  const invoice = await prisma.invoice.findUnique({ where: { id: updated.invoiceId }, select: { status: true } });
  if (invoice?.status === "PAID") await activatePaidProductionJourney(updated.invoiceId);
}

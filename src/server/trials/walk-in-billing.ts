import type { Prisma } from "@/generated/prisma/client";
import type { CurrentUser } from "@/server/auth/current-user";
import { writeAuditLog } from "@/server/audit/audit-service";
import { benefitMonth, benefitPricing } from "@/server/billing/benefit-pricing";
import { applyAvailableCreditsToInvoice } from "@/server/billing/billing-adjustment-service";

/** Bind the original invoices to the verified account, preserving their periods and snapshots. */
export async function attachWalkInBilling(tx: Prisma.TransactionClient, user: CurrentUser, childId: string, draftParentId: string, parentId: string) {
  const invoices = await tx.invoice.findMany({
    where: { schoolId: user.schoolId, childId, parentId: draftParentId },
    orderBy: [{ periodStart: "asc" }, { createdAt: "asc" }],
    include: { subscription: true, _count: { select: { attempts: true, payments: true } },
      billingAdjustmentApplications: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] } }
  });
  if (!invoices.length || invoices.some(invoice => invoice.paidAmountKopeks > 0 || invoice._count.attempts || invoice._count.payments)) {
    throw new Error("Перед привязкой кабинета администратору нужно проверить счета ребёнка.");
  }
  let parent = await tx.parent.findUniqueOrThrow({ where: { id: parentId } });
  const firstBill = invoices.find(invoice => invoice.status !== "CANCELLED" && invoice.periodStart);
  if (firstBill?.periodStart && parent.benefitEvidenceSubmittedAt && parent.benefitProvisionalCategory && !parent.benefitFirstInvoiceMonth) {
    parent = await tx.parent.update({ where: { id: parentId }, data: { benefitFirstInvoiceMonth: benefitMonth(firstBill.periodStart) } });
  }
  await tx.billingAdjustment.updateMany({ where: { schoolId: user.schoolId, childId, parentId: draftParentId }, data: { parentId } });
  for (const invoice of invoices) {
    const subscription = invoice.subscription;
    if (invoice.status === "CANCELLED" || !subscription) {
      await tx.invoice.update({ where: { id: invoice.id }, data: { parentId } });
      continue;
    }
    const makeups = await tx.lessonBalanceTransaction.count({
      where: { subscriptionId: subscription.id, type: "MAKEUP_USED", reason: "INVOICE_DISCOUNT" }
    });
    const pricing = benefitPricing(subscription, parent, false, makeups, subscription.periodStart);
    const discountChange = pricing.discountAmountKopeks - invoice.discountAmountKopeks;
    const amountKopeks = Math.max(0, invoice.amountKopeks - discountChange);
    // If the family discount now covers a part already covered by carry-over credit, free that credit for later.
    let toRestore = Math.max(0, discountChange - invoice.amountKopeks);
    let restoredKopeks = 0;
    for (const application of invoice.billingAdjustmentApplications) {
      if (!toRestore) break;
      const restored = Math.min(application.amountKopeks, toRestore);
      await tx.billingAdjustment.update({ where: { id: application.adjustmentId }, data: { appliedAmountKopeks: { decrement: restored } } });
      if (restored === application.amountKopeks) await tx.billingAdjustmentApplication.delete({ where: { id: application.id } });
      else await tx.billingAdjustmentApplication.update({ where: { id: application.id }, data: { amountKopeks: { decrement: restored } } });
      toRestore -= restored;
      restoredKopeks += restored;
    }
    await tx.invoice.update({ where: { id: invoice.id }, data: {
      parentId, amountKopeks, discountCategory: pricing.discountCategory, discountPercent: pricing.discountPercent,
      discountAmountKopeks: pricing.discountAmountKopeks,
      manualBasisKopeks: invoice.manualBasisKopeks === null ? null : Math.max(0, invoice.manualBasisKopeks - discountChange),
      awaitingTrialSignature: amountKopeks > 0,
      status: amountKopeks === 0 ? "PAID" : "ISSUED",
      paidAt: amountKopeks === 0 ? invoice.paidAt ?? new Date() : null
    } });
    await tx.subscription.update({ where: { id: subscription.id }, data: {
      lessonPriceKopeks: pricing.lessonPriceKopeks, totalAmountKopeks: pricing.totalAmountKopeks,
      discountCategory: pricing.discountCategory, discountPercent: pricing.discountPercent,
      paymentStatus: amountKopeks === 0 ? "PAID" : "INVOICED"
    } });
    if (discountChange) await writeAuditLog({ schoolId: user.schoolId, actorUserId: user.id, action: "TRIAL_INVOICE_BENEFIT_APPLIED",
      entityType: "Invoice", entityId: invoice.id, oldValue: { amountKopeks: invoice.amountKopeks }, newValue: { amountKopeks, discountPercent: pricing.discountPercent, restoredKopeks } }, tx);
    await applyAvailableCreditsToInvoice(tx, invoice.id);
  }
  await tx.parent.update({ where: { id: draftParentId }, data: { mergedIntoParentId: parentId } });
}

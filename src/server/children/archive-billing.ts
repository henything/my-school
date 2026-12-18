import type { Prisma } from "@/generated/prisma/client";
import type { CurrentUser } from "@/server/auth/current-user";
import { writeAuditLog } from "@/server/audit/audit-service";
import { assertRole, ADMIN_ROLES } from "@/server/rbac/rbac";

// Caller holds the child lock. Cancel the receivable, preserving cash and checkout history.
export async function archiveChildBilling(tx: Prisma.TransactionClient, user: CurrentUser, child: { id: string; fullName: string }, reason: string) {
  assertRole(user, ADMIN_ROLES);
  await tx.$queryRaw`SELECT id FROM invoices WHERE child_id=${child.id}::uuid AND school_id=${user.schoolId}::uuid ORDER BY id FOR UPDATE`;
  const invoices = await tx.invoice.findMany({
    where: { schoolId: user.schoolId, childId: child.id, status: { notIn: ["CANCELLED", "PAID"] } }
  });
  const cancelled: string[] = [];
  for (const invoice of invoices) {
    await tx.invoice.update({ where: { id: invoice.id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    cancelled.push(invoice.id);
    await writeAuditLog({ schoolId: user.schoolId, actorUserId: user.id, action: "INVOICE_CANCELLED_ON_CHILD_ARCHIVE", entityType: "Invoice", entityId: invoice.id,
      oldValue: { status: invoice.status, amountKopeks: invoice.amountKopeks, paidAmountKopeks: invoice.paidAmountKopeks },
      newValue: { status: "CANCELLED", amountKopeks: invoice.amountKopeks, paidAmountKopeks: invoice.paidAmountKopeks, cancelledRemainderKopeks: Math.max(0, invoice.amountKopeks - invoice.paidAmountKopeks) }, comment: reason }, tx);
  }
  return { cancelledInvoiceIds: cancelled };
}

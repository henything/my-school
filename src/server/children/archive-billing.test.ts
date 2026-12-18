import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
const mocks = vi.hoisted(() => ({ audit: vi.fn(), task: vi.fn() }));
vi.mock("@/server/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/server/tasks/task-service", () => ({ createTaskIfNotExists: mocks.task }));
import { archiveChildBilling } from "./archive-billing";
const admin = { id: "admin", schoolId: "school", role: "ADMIN", login: "admin", displayName: "Admin" } as const;
const bill = (id: string, status = "ISSUED") => ({ id, number: id, status, subscriptionId: null as string | null, amountKopeks: 360000, paidAmountKopeks: 0, payments: [] as { status: string }[], attempts: [] as { status: string }[], billingAdjustmentApplications: [] as { id: string }[] });
function fixture(invoices: ReturnType<typeof bill>[]) {
  const tx = { $queryRaw: vi.fn(), invoice: {
    findMany: vi.fn(async () => invoices.filter(i => !["CANCELLED", "PAID"].includes(i.status))),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(invoices.find(i => i.id === where.id)!, data))
  }, lessonBalanceTransaction: { findFirst: async ({ where }: { where: { subscriptionId: string } }) => where.subscriptionId === "makeup-sub" ? { id: "used-makeup" } : null }, user: { findFirst: vi.fn(async () => ({ id: "assigned-admin" })) } };
  return { tx, client: tx as unknown as Prisma.TransactionClient };
}
beforeEach(() => vi.clearAllMocks());
describe("archive financial decisions", () => {
  it("cancels every open invoice without erasing amounts or payment history; repeats are harmless", async () => {
    const rows = [bill("draft", "DRAFT"), bill("issued"), bill("late", "OVERDUE"), bill("pending", "PAYMENT_PENDING"), bill("partial", "PARTIALLY_PAID"), bill("credit"), bill("makeup")];
    rows[3].attempts = [{ status: "PENDING" }]; rows[3].payments = [{ status: "PENDING" }];
    rows[4].paidAmountKopeks = 45000; rows[4].payments = [{ status: "SUCCEEDED" }];
    rows[5].billingAdjustmentApplications = [{ id: "application" }]; rows[6].subscriptionId = "makeup-sub";
    const original = structuredClone(rows);
    const { tx, client } = fixture(rows);
    expect((await archiveChildBilling(client, admin, { id: "child", fullName: "Ребёнок" }, "Ушёл")).cancelledInvoiceIds).toHaveLength(7);
    for (const [index, row] of rows.entries()) expect(row).toEqual({ ...original[index], status: "CANCELLED", cancelledAt: expect.any(Date) });
    expect(mocks.task).not.toHaveBeenCalled();
    expect(tx.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { schoolId: "school", childId: "child", status: { notIn: ["CANCELLED", "PAID"] } } }));
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "INVOICE_CANCELLED_ON_CHILD_ARCHIVE", entityId: "partial", newValue: expect.objectContaining({ status: "CANCELLED", paidAmountKopeks: 45000, cancelledRemainderKopeks: 315000 }) }), client);
    await archiveChildBilling(client, admin, { id: "child", fullName: "Ребёнок" }, "Повтор");
    expect(tx.invoice.update).toHaveBeenCalledTimes(7);
    expect(mocks.audit).toHaveBeenCalledTimes(7);
  });
  it("keeps fully paid invoices unchanged and creates no archive review task", async () => {
    const rows = [bill("paid", "PAID"), bill("credit-paid", "PAID"), bill("cancelled", "CANCELLED")];
    rows[0].paidAmountKopeks = 360000; rows[0].payments = [{ status: "SUCCEEDED" }];
    rows[1].amountKopeks = 0; rows[1].billingAdjustmentApplications = [{ id: "application" }];
    const snapshot = structuredClone(rows);
    const { tx, client } = fixture(rows);
    await archiveChildBilling(client, admin, { id: "child", fullName: "Ребёнок" }, "Ушёл");
    expect(rows).toEqual(snapshot); expect(tx.invoice.update).not.toHaveBeenCalled();
    expect(mocks.task).not.toHaveBeenCalled();
  });
  it("denies coaches and parents before reading financial data", async () => {
    const { tx, client } = fixture([]);
    for (const role of ["COACH", "PARENT"] as const) await expect(archiveChildBilling(client, { ...admin, role }, { id: "child", fullName: "X" }, "X")).rejects.toThrow();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/server/auth/current-user";
import type { Prisma } from "@/generated/prisma/client";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), findFirstOrThrow: vi.fn(), account: vi.fn() }));
vi.mock("@/server/db/prisma", () => ({ getPrisma: () => ({ child: { findMany: mocks.findMany, findFirstOrThrow: mocks.findFirstOrThrow } }) }));
vi.mock("./parent-auth-service", () => ({ getActiveParentAccount: mocks.account }));
vi.mock("@/server/medical-certificates/medical-certificate-service", () => ({ serializeMedicalCertificate: vi.fn() }));
vi.mock("@/server/vacation-requests/vacation-request-service", () => ({ serializeVacationRequest: vi.fn() }));
import { getParentDashboard, getParentChildDetail } from "./parent-portal-service";

const user: CurrentUser = { id: "user", schoolId: "school", login: "parent", displayName: "Parent", role: "PARENT" };
const bill = (id: string, status: "PAID" | "CANCELLED" | "ISSUED" | "PARTIALLY_PAID", day: number) => ({
  id, number: id, status, amountKopeks: 364500, paidAmountKopeks: status === "PAID" ? 364500 : status === "PARTIALLY_PAID" ? 100000 : 0,
  dueDate: new Date(Date.UTC(2026, 11, day)), createdAt: new Date(Date.UTC(2026, 10, day))
});
let invoices: ReturnType<typeof bill>[];
// Apply the service's Prisma relation query to a history containing closed and open bills.
function childForQuery(query: Prisma.ChildFindManyArgs) {
  const relation = query.include!.invoices as Prisma.InvoiceFindManyArgs;
  let selected = [...invoices];
  const excluded = (relation.where?.status as Prisma.EnumInvoiceStatusFilter | undefined)?.notIn;
  if (Array.isArray(excluded)) selected = selected.filter(i => !excluded.includes(i.status));
  selected.sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());
  if (relation.take !== undefined) selected = selected.slice(0, relation.take);
  return { id: "child", fullName: "Child", birthDate: null, status: "ACTIVE", admissionStatus: "ADMITTED",
    cachedLessonBalance: 9, cachedMakeupBalance: 0, currentGroup: null, subscriptions: [], invoices: selected,
    attendanceRecords: [], makeupCredits: [], medicalCertificates: [], vacationRequests: [] };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.account.mockResolvedValue({ parentId: "parent", parent: { id: "parent" } });
  mocks.findMany.mockImplementation(query => [childForQuery(query)]);
  mocks.findFirstOrThrow.mockImplementation(childForQuery);
  invoices = [bill("old-1", "PAID", 1), bill("old-2", "PAID", 2), bill("old-3", "PAID", 3), bill("cancelled", "CANCELLED", 4), bill("december", "ISSUED", 10)];
});
for (const page of ["dashboard", "child detail"] as const) {
  const load = async () => page === "dashboard" ? (await getParentDashboard(user)).children[0] : getParentChildDetail(user, "child");
  describe(page, () => {
    it("shows December debt after three older paid invoices", async () => {
      const result = await load();
      expect(result.openInvoices.map(i => i.id)).toEqual(["december"]);
      expect(result.openInvoices[0].remainingAmountKopeks).toBe(364500);
      const query = page === "dashboard" ? mocks.findMany.mock.calls[0][0] : mocks.findFirstOrThrow.mock.calls[0][0];
      expect(query.where).toMatchObject({ schoolId: "school", parentId: "parent", status: { not: "ARCHIVED" } });
    });
    it("keeps all open invoices including partial payments in deadline order", async () => {
      invoices.push(bill("partial", "PARTIALLY_PAID", 5), bill("next-1", "ISSUED", 11), bill("next-2", "ISSUED", 12), bill("next-3", "ISSUED", 13));
      const result = await load();
      expect(result.openInvoices.map(i => i.id)).toEqual(["partial", "december", "next-1", "next-2", "next-3"]);
      expect(result.openInvoices[0].remainingAmountKopeks).toBe(264500);
    });
    it("shows no debt when all invoices are paid or cancelled", async () => {
      invoices = invoices.filter(i => i.status !== "ISSUED");
      expect((await load()).openInvoices).toEqual([]);
    });
  });
}

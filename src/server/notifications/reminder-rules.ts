import { createHash } from "node:crypto";
import { getInvoiceState } from "@/lib/invoice-state";
import type { InvoiceStatus } from "@/generated/prisma/enums";

export type ReminderInvoice = { id: string; number: string; status: InvoiceStatus; dueDate: Date; amountKopeks: number; paidAmountKopeks: number; childId: string; awaitingTrialSignature?: boolean; paymentDeadlineAt?: Date | null; issuedAt?: Date };
export function moscowKey(date: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
export function dayDifference(later: Date, earlier: Date) { return Math.round((Date.parse(moscowKey(later)) - Date.parse(moscowKey(earlier))) / 86400000); }
export function nextMoscowMidnight(now: Date) { return new Date(Date.parse(`${moscowKey(now)}T21:00:00Z`)); }
export function invoicesHash(invoices: ReminderInvoice[]) {
  return createHash("sha256").update(JSON.stringify(invoices.map(i => [i.id, i.number, i.status, i.dueDate.toISOString(), i.amountKopeks, i.paidAmountKopeks, i.awaitingTrialSignature ?? false, i.paymentDeadlineAt?.toISOString() ?? null, i.issuedAt?.toISOString() ?? null]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))))).digest("hex");
}
export function overdueInvoices<T extends ReminderInvoice>(invoices: T[], now: Date) { return invoices.filter(i => getInvoiceState(i, now).isOverdue); }
export function paymentUrl() {
  const url = new URL("/parent/payments", process.env.APP_BASE_URL ?? "https://azbukadvizheniya.ru");
  if (url.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname))) throw new Error("Для кабинета нужен HTTPS-адрес.");
  return url.toString();
}
export function reminderMessage(invoices: ReminderInvoice[]) {
  const rub = (amount: number) => new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", minimumFractionDigits: 2 }).format(amount / 100);
  const lines = invoices.map(i => `Счёт ${i.number}: осталось ${rub(i.amountKopeks - i.paidAmountKopeks)}, срок — ${i.paymentDeadlineAt ? new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "short" }).format(i.paymentDeadlineAt) + " МСК" : i.dueDate.toISOString().slice(0,10).split("-").reverse().join(".")}.`);
  const text = `Напоминаем об оплате занятий.\n${lines.join("\n")}\nИтого к оплате: ${rub(invoices.reduce((sum,i) => sum + i.amountKopeks - i.paidAmountKopeks,0))}.\nПодробности и оплата — в личном кабинете.`;
  if (text.length > 3500) throw new Error("Слишком много счетов для одного сообщения. Нужна проверка администратором.");
  return text;
}

import type { Prisma } from "@/generated/prisma/client";
import { activeBookingGroup } from "./journey-context";
import { reservationDeadline } from "./test-journey-rules";

export async function ensureWalkInInvite(tx: Prisma.TransactionClient, trialId: string, groupId: string) {
  const existing = await tx.trialEnrollmentInvite.findUnique({ where: { trialId } });
  if (existing?.claimedAt) throw new Error("Родитель уже зарегистрировался. Продолжите существующую заявку.");
  if (existing && existing.expiresAt > new Date()) return existing;
  await tx.$queryRaw`SELECT "id" FROM "groups" WHERE "id" = ${groupId}::uuid FOR UPDATE`;
  await tx.trainingGroup.findFirstOrThrow({ where: { id: groupId, ...activeBookingGroup }, select: { id: true } });
  return tx.trialEnrollmentInvite.upsert({ where: { trialId }, create: { trialId, expiresAt: reservationDeadline(new Date()) }, update: { expiresAt: reservationDeadline(new Date()) } });
}


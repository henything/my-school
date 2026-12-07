import { NextResponse } from "next/server";
import { z } from "zod";
import { errorMessage, jsonError } from "@/lib/http";
import { requireApiUser } from "@/server/auth/api-user";
import { ADMIN_ROLES } from "@/server/rbac/rbac";
import { syncParentVkContact, syncSavedVkContactPage, syncVkContactBatch } from "@/server/notifications/contact-sync";
import { updateParent } from "@/server/parents/parent-service";
import { vkProfileKey } from "@/lib/vk-profile";
import { cancelReminder, confirmReminder, notificationOverview, reminderPreview, resolveNotificationContact, saveNotificationContact, verifyNotificationContact } from "@/server/notifications/reminder-service";

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), parentId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("confirm"), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("cancel"), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("contact"), parentId: z.string().uuid(), vkUserId: z.string(), identityConfirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("verify"), parentId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("resolve"), parentId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("sync"), parentId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("syncAll"), afterId: z.string().uuid().optional(), onlyStale: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("saveSource"), parentId: z.string().uuid(), vkProfileUrl: z.string().trim().max(500) }).strict()
]);

export async function GET(request: Request) {
  const current = await requireApiUser(ADMIN_ROLES);
  if (!current.ok) return jsonError(current.error, current.status);
  try {
    const parentId = z.string().uuid().optional().parse(new URL(request.url).searchParams.get("parentId") ?? undefined);
    return NextResponse.json(await notificationOverview(current.user, parentId));
  } catch (error) { return jsonError(errorMessage(error), 400); }
}

export async function POST(request: Request) {
  const current = await requireApiUser(ADMIN_ROLES);
  if (!current.ok) return jsonError(current.error, current.status);
  try {
    const input = actionSchema.parse(await request.json());
    switch (input.action) {
      case "preview": return NextResponse.json(await reminderPreview(current.user, input.parentId));
      case "confirm": return NextResponse.json(await confirmReminder(current.user, input.id));
      case "cancel": await cancelReminder(current.user, input.id); return NextResponse.json({ ok: true });
      case "contact": return NextResponse.json(await saveNotificationContact(current.user, input.parentId, { vkUserId: input.vkUserId, identityConfirmed: input.identityConfirmed }));
      case "verify": return NextResponse.json(await verifyNotificationContact(current.user, input.parentId));
      case "resolve": return NextResponse.json(await resolveNotificationContact(current.user, input.parentId));
      case "sync": return NextResponse.json(await syncParentVkContact(current.user.schoolId, input.parentId, current.user.id));
      case "syncAll": return NextResponse.json(input.onlyStale
        ? await syncSavedVkContactPage(current.user.schoolId, input.afterId, { onlyStale: true, actorUserId: current.user.id })
        : await syncVkContactBatch(current.user, input.afterId));
      case "saveSource": {
        vkProfileKey(input.vkProfileUrl);
        await updateParent(current.user, input.parentId, { vkProfileUrl: input.vkProfileUrl || null });
        return NextResponse.json({ ...await syncParentVkContact(current.user.schoolId, input.parentId, current.user.id, { allowManualRebind: true, expectedProfileUrl: input.vkProfileUrl || null }), vkProfileUrl: input.vkProfileUrl || null });
      }
    }
  } catch (error) { return jsonError(errorMessage(error), 400); }
}

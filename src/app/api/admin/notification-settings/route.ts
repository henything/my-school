import { NextResponse } from "next/server";
import { errorMessage, jsonError } from "@/lib/http";
import { requireApiUser } from "@/server/auth/api-user";
import { ADMIN_ROLES } from "@/server/rbac/rbac";
import { getNotificationSettings, updateNotificationSettings } from "@/server/notifications/settings-service";

export async function GET() {
  const current = await requireApiUser(ADMIN_ROLES);
  if (!current.ok) return jsonError(current.error, current.status);
  return NextResponse.json({ settings: await getNotificationSettings(current.user) });
}

export async function PATCH(request: Request) {
  const current = await requireApiUser(ADMIN_ROLES);
  if (!current.ok) return jsonError(current.error, current.status);
  try {
    const settings = await updateNotificationSettings(current.user, await request.json());
    return NextResponse.json({ settings });
  } catch (error) {
    return jsonError(errorMessage(error), 400);
  }
}

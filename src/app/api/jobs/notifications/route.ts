import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runNotifications } from "@/server/notifications/queue";

export const runtime = "nodejs";
export const maxDuration = 300;
export async function POST(request: Request) {
  const expected = process.env.CRON_SECRET;
  const actual = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!expected || !actual || Buffer.byteLength(actual) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) return NextResponse.json({ error: "Недостаточно прав." }, { status: 401 });
  const schoolId = process.env.VK_SCHOOL_ID;
  if (!schoolId || !/^[0-9a-f-]{36}$/i.test(schoolId)) return NextResponse.json({ error: "Школа VK не настроена." }, { status: 503 });
  return NextResponse.json(await runNotifications(schoolId));
}

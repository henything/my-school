import { NextResponse } from "next/server";
import { requireApiUser } from "@/server/auth/api-user";
import { getWalkInEnrollmentDates, issueEnrollmentInvite } from "@/server/trials/enrollment-invite";
import { errorMessage, jsonError } from "@/lib/http";
import { uuidSchema } from "@/server/shared/schemas";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiUser(["ADMIN", "SUPER_ADMIN"]);
  if (!auth.ok) return jsonError(auth.error, auth.status);
  try { return NextResponse.json(await getWalkInEnrollmentDates(auth.user, uuidSchema.parse((await params).id)), { headers: { "Cache-Control": "private, no-store" } }); }
  catch (error) { return jsonError(errorMessage(error), 400); }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiUser(["ADMIN", "SUPER_ADMIN", "COACH"]);
  if (!auth.ok) return jsonError(auth.error, auth.status);
  try {
    const body = await request.text();
    return NextResponse.json(await issueEnrollmentInvite(auth.user, uuidSchema.parse((await params).id), body ? JSON.parse(body) : undefined), { headers: { "Cache-Control": "private, no-store" } });
  }
  catch (error) { return jsonError(errorMessage(error), 400); }
}

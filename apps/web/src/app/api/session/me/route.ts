import { NextResponse } from "next/server";
import { getSessionToken, getSessionUser } from "@/lib/session";

export async function GET() {
  const token = await getSessionToken();
  const user = await getSessionUser();
  if (!token || !user) {
    return NextResponse.json({ authenticated: false, user: null });
  }
  return NextResponse.json({ authenticated: true, user });
}

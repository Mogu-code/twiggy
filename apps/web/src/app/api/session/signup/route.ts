import { NextResponse } from "next/server";
import { getServerUrl } from "@/lib/config";
import { setSessionCookies, type SessionUser } from "@/lib/session";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const res = await fetch(`${getServerUrl()}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const data = await res.json();
    if (!res.ok) {
      return NextResponse.json(data, { status: res.status });
    }

    await setSessionCookies(data.token, data.user as SessionUser);
    return NextResponse.json({ user: data.user }, { status: 201 });
  } catch (err) {
    console.error("Signup proxy error:", err);
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "Could not reach commerce server." },
      { status: 502 }
    );
  }
}

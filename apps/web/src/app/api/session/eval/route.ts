import { NextResponse } from "next/server";
import { getServerUrl } from "@/lib/config";
import { setSessionCookies, type SessionUser } from "@/lib/session";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const res = await fetch(`${getServerUrl()}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const data = await res.json();
    if (!res.ok) {
      return NextResponse.json(data, { status: res.status });
    }

    const user: SessionUser = {
      email: null,
      diet: body.diet,
      allergens: Array.isArray(body.allergens) ? body.allergens : [],
      city: body.city,
      address: `${body.city} (eval)`,
      budget: typeof body.budget === "number" ? body.budget : null,
    };

    await setSessionCookies(data.token, user);
    return NextResponse.json({ user }, { status: 201 });
  } catch (err) {
    console.error("Eval session proxy error:", err);
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "Could not reach commerce server." },
      { status: 502 }
    );
  }
}

import { NextResponse } from "next/server";
import { getServerUrl } from "@/lib/config";
import { getSessionToken } from "@/lib/session";

export async function GET() {
  const token = await getSessionToken();
  if (!token) {
    return NextResponse.json(
      { code: "UNAUTHORIZED", message: "Not signed in." },
      { status: 401 }
    );
  }

  try {
    const res = await fetch(`${getServerUrl()}/api/cart`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    console.error("Cart proxy error:", err);
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "Could not reach commerce server." },
      { status: 502 }
    );
  }
}

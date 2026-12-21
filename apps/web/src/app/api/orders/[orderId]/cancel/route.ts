import { NextResponse } from "next/server";
import { getServerUrl } from "@/lib/config";
import { getSessionToken } from "@/lib/session";

export async function POST(
  _req: Request,
  context: { params: Promise<{ orderId: string }> }
) {
  const token = await getSessionToken();
  if (!token) {
    return NextResponse.json(
      { code: "UNAUTHORIZED", message: "Not signed in." },
      { status: 401 }
    );
  }

  const { orderId } = await context.params;
  try {
    const res = await fetch(`${getServerUrl()}/api/orders/${orderId}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    console.error("Order cancel proxy error:", err);
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "Could not reach commerce server." },
      { status: 502 }
    );
  }
}

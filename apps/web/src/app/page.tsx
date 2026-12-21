import { AuthView } from "@/components/AuthView";
import { GenieWorkspace } from "@/components/GenieWorkspace";
import { getSessionToken, getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const token = await getSessionToken();
  const user = await getSessionUser();

  if (!token || !user) {
    return <AuthView />;
  }

  return <GenieWorkspace initialUser={user} />;
}

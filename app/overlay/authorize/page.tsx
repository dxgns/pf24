import { auth } from "@/auth";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { overlayGrantCookieName, verifyOverlayGrant } from "@/lib/extensionAuthorization";
import OverlayAuthorizationPanel from "@/components/extension/OverlayAuthorizationPanel";

export const dynamic = "force-dynamic";

export default async function OverlayAuthorizationPage() {
  const session = await auth();
  if (!session) redirect("/login?callbackUrl=%2Foverlay%2Fauthorize");
  const store = await cookies();
  const authorized = await verifyOverlayGrant(store.get(overlayGrantCookieName)?.value, session.user.discordId);
  return <main className="flex min-h-screen items-center justify-center bg-[#0b1117] p-6">
    <OverlayAuthorizationPanel initialAuthorized={authorized} canGrant={Boolean(session.user?.permissions?.canAccessATC)} />
  </main>;
}

import { auth } from "@/auth";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { overlayGrantCookieName, verifyOverlayGrant } from "@/lib/extensionAuthorization";
import OverlayAuthorizationPanel from "@/components/extension/OverlayAuthorizationPanel";

export const dynamic = "force-dynamic";

export default async function OverlayAuthorizationPage() {
  const session = await auth();
  if (!session) redirect("/login?callbackUrl=%2Foverlay%2Fauthorize");
  if (!session.user?.permissions?.canAccessATC) {
    return <main className="flex min-h-screen items-center justify-center bg-[#0b1117] p-6 text-white">
      <section className="max-w-lg rounded-xl border border-slate-700 bg-slate-900 p-6">
        <h1 className="text-xl font-semibold">Acceso ATC requerido</h1>
        <p className="mt-2 text-sm text-slate-300">Tu cuenta no tiene permisos para utilizar PF24 Overlay.</p>
        <a className="mt-4 inline-block text-teal-300 underline" href="/scope">Volver a PF24</a>
      </section>
    </main>;
  }
  const store = await cookies();
  const authorized = await verifyOverlayGrant(store.get(overlayGrantCookieName)?.value, session.user.discordId);
  return <main className="flex min-h-screen items-center justify-center bg-[#0b1117] p-6">
    <OverlayAuthorizationPanel initialAuthorized={authorized} />
  </main>;
}

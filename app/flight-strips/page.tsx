import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import FlightStripsPanel from "@/components/FlightStripsPanel";
import { loadFlightStripData } from "@/app/actions/flightStrips";

export const metadata: Metadata = {
  title: "Flight Strips | PF24",
  description: "Tiras de progreso de vuelo y coordinación ATC en PF24.",
};

export const dynamic = "force-dynamic";

export default async function FlightStripsPage() {
  const session = await auth();
  if (!session) redirect("/login");
  if (!session.user?.permissions?.canAccessATC) redirect("/access-denied");

  const initialData = await loadFlightStripData();
  return <FlightStripsPanel initialData={initialData} />;
}

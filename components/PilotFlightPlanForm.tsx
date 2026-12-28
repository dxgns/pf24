"use client";

import { useRef, useState } from "react";
import { importActivePFBriefPlan } from "@/app/actions/importPFBriefPlan";
import { createFlightPlan } from "@/app/actions/createFlightPlan";
import {
  normalizeAircraftRegistration,
  normalizeCruiseSpeed,
  normalizeGameCallsign,
} from "@/lib/flightPlanGameCallsign";

const AIRCRAFT_TYPES = [
  "A220", "A320", "A330", "A350", "B717", "B727", "B737",
  "B757", "B777", "B787", "MD11", "SW3", "C550",
  "C150", "DH8D", "F100", "HAWK", "EUFI", "TBM9", "BE58", "PA46",
];

const AIRPORTS = [
  "MDPC", "MDST", "MTCA", "MDCR", "MDAB", "LCLK", "LCPH", "LCRA", "PAFA", "EGHC", "X2BH", "EGCK", "EGHJ", "EGFF", "EGLC", "EGKK", "LPMA",
];

function formatFuelDuration(value: string) {
  const digits = value.replace(/\D/g, "").slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}.${digits.slice(2)}`;
}

export default function PilotFlightPlanForm() {
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [callsign, setCallsign] = useState("");
  const [gameCallsign, setGameCallsign] = useState("");
  const [gameCallsignEdited, setGameCallsignEdited] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  function readPlanValue(plan: Record<string, unknown>, keys: string[]) {
    for (const key of keys) {
      const value = plan[key];
      if (typeof value === "string" || typeof value === "number") {
        const text = String(value).trim();
        if (text) return text;
      }
    }
    return "";
  }

  function setImportedField(name: string, value: string) {
    if (!value || !formRef.current) return;
    const field = formRef.current.elements.namedItem(name);
    if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement)) return;
    if (field instanceof HTMLSelectElement && !Array.from(field.options).some((option) => option.value === value)) {
      field.add(new Option(value, value));
    }
    field.value = value;
  }

  async function handlePFBriefImport() {
    setError("");
    setSuccess("");
    setIsImporting(true);
    try {
      const result = await importActivePFBriefPlan();
      if (!result.ok) {
        setError(result.error);
        return;
      }

      const raw = result.plan;
      const nested = raw.flightPlan ?? raw.flight_plan ?? raw.plan;
      const plan = nested && typeof nested === "object"
        ? nested as Record<string, unknown>
        : raw;

      const importedCallsign = readPlanValue(plan, ["callsign", "callSign", "flightCallsign", "aircraftCallsign", "identifier"]).toUpperCase();
      const game = readPlanValue(plan, ["gameCallsign", "game_callsign", "projectFlightCallsign", "simulatorCallsign"]) || importedCallsign;
      const aircraft = readPlanValue(plan, ["aircraftType", "aircraft_type", "aircraft", "aircraftCode", "type"]).toUpperCase();
      const rawRules = readPlanValue(plan, ["flightRules", "flight_rules", "rules", "flightRule", "flight_rules_code"]).toUpperCase();
      const rules = ({ I: "IFR", V: "VFR", Y: "YFR", Z: "ZFR" } as Record<string, string>)[rawRules] || rawRules;
      const departure = readPlanValue(plan, ["departure", "departureIcao", "departure_icao", "origin", "departureAirport"]).toUpperCase();
      const arrival = readPlanValue(plan, ["arrival", "arrivalIcao", "arrival_icao", "destination", "arrivalAirport"]).toUpperCase();
      const alternate = readPlanValue(plan, ["alternate", "alternateIcao", "alternate_icao", "alternateAirport"]).toUpperCase();
      const speedRaw = readPlanValue(plan, ["cruiseSpeed", "cruise_speed", "speed", "cruisingSpeed"]);
      const speed = speedRaw.replace(/[^0-9]/g, "").replace(/^0+(?=\\d)/, "").slice(-3);
      const fuel = readPlanValue(plan, ["fuelDuration", "fuel_duration", "endurance", "fuelTime"]);
      const registration = readPlanValue(plan, ["registration", "aircraftRegistration", "aircraft_registration", "tailNumber"]).toUpperCase();
      const route = readPlanValue(plan, ["route", "routeString", "route_string", "flightRoute"]).toUpperCase();
      const altitudeRaw = readPlanValue(plan, ["flightLevel", "flight_level", "cruiseAltitude", "cruise_altitude", "altitude", "plannedAltitude"]).toUpperCase();
      const altitudeDigits = altitudeRaw.replace(/[^0-9]/g, "");
      const flightLevel = altitudeDigits.length > 3 ? String(Math.round(Number(altitudeDigits) / 100)).slice(0, 3) : altitudeDigits.slice(0, 3);
      const notes = readPlanValue(plan, ["notes", "remarks", "comments", "otherInformation"]);

      setCallsign(importedCallsign);
      setGameCallsign(game);
      setGameCallsignEdited(true);
      setImportedField("gameCallsign", game);
      setImportedField("aircraftType", aircraft);
      setImportedField("flightRules", rules);
      setImportedField("departure", departure);
      setImportedField("arrival", arrival);
      setImportedField("alternate", alternate);
      setImportedField("cruiseSpeed", speed);
      setImportedField("fuelDuration", formatFuelDuration(fuel));
      setImportedField("registration", registration);
      setImportedField("route", route);
      setImportedField("flightLevel", flightLevel);
      setImportedField("notes", notes);
      setSuccess("Plan de PFBrief cargado. Revisa los datos y completa cualquier campo que no venga informado antes de crearlo.");
    } catch (error) {
      console.error("PF24 PFBrief import UI error:", error);
      setError("No se pudo cargar el plan de PFBrief.");
    } finally {
      setIsImporting(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    setError("");
    setSuccess("");
    setIsSubmitting(true);

    const form = event.currentTarget;
    const formData = new FormData(form);

    const result = await createFlightPlan(formData);

    setIsSubmitting(false);

    if (!result.ok) {
      const message = result.error ?? "Ocurrió un error al crear el plan.";
      setError(message);
      return;
    }

    setSuccess("Plan de vuelo creado correctamente.");
    form.reset();
    setCallsign("");
    setGameCallsign("");
    setGameCallsignEdited(false);
  }

  return (
    <div className="panel mt-8 rounded-3xl p-8">
      <h2 className="text-2xl font-bold text-sky-300">
        Nuevo Plan de Vuelo
      </h2>

      <p className="mt-2 text-sm text-slate-400">
        Solo puedes tener un vuelo activo a la vez. Finaliza tu vuelo actual
        antes de crear uno nuevo.
      </p>

      {error && (
        <div className="mt-5 rounded-xl border border-red-400/30 bg-red-400/10 p-4 text-sm text-red-300">
          {error}
        </div>
      )}

      {success && (
        <div className="mt-5 rounded-xl border border-green-400/30 bg-green-400/10 p-4 text-sm text-green-300">
          {success}
        </div>
      )}

      <div className="mt-6">
        <button
          type="button"
          onClick={handlePFBriefImport}
          disabled={isImporting || isSubmitting}
          className="w-full rounded-xl border border-sky-400/40 bg-sky-400/10 p-3 font-semibold text-sky-200 transition hover:bg-sky-400/20 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isImporting ? "Consultando PFBrief..." : "Importar desde PFBrief"}
        </button>
      </div>

      <form ref={formRef} onSubmit={handleSubmit} className="mt-6 grid gap-4">
        <input
          name="callsign"
          placeholder="Callsign"
          value={callsign}
          maxLength={12}
          onChange={(e) => {
            const value = normalizeGameCallsign(e.target.value);
            setCallsign(value);
            if (!gameCallsignEdited) setGameCallsign(value);
          }}
          className="input-control rounded-xl p-3"
          required
        />

        <div>
          <input
            name="gameCallsign"
            placeholder="Callsign en el juego"
            value={gameCallsign}
            maxLength={12}
            onChange={(e) => {
              setGameCallsignEdited(true);
              setGameCallsign(normalizeGameCallsign(e.target.value));
            }}
            className="input-control w-full rounded-xl p-3"
            required
          />
          <p className="mt-1 text-xs text-slate-500">
            Debe coincidir con el callsign que aparece en Project Flight. Si es el mismo que el plan, no necesitas cambiarlo.
          </p>
        </div>

        <select
          name="aircraftType"
          className="input-control rounded-xl p-3"
          required
        >
          <option value="">Seleccionar aeronave</option>
          {AIRCRAFT_TYPES.map((aircraft) => (
            <option key={aircraft} value={aircraft}>
              {aircraft}
            </option>
          ))}
        </select>

        <select
          name="flightRules"
          className="input-control rounded-xl p-3"
          required
        >
          <option value="IFR">IFR</option>
          <option value="VFR">VFR</option>
          <option value="YFR">YFR</option>
          <option value="ZFR">ZFR</option>
        </select>

        <select
          name="departure"
          className="input-control rounded-xl p-3"
          required
        >
          <option value="">Salida</option>
          {AIRPORTS.map((airport) => (
            <option key={airport} value={airport}>
              {airport}
            </option>
          ))}
        </select>

        <select
          name="arrival"
          className="input-control rounded-xl p-3"
          required
        >
          <option value="">Llegada</option>
          {AIRPORTS.map((airport) => (
            <option key={airport} value={airport}>
              {airport}
            </option>
          ))}
        </select>

        <select
          name="alternate"
          className="input-control rounded-xl p-3"
          required
        >
          <option value="">Alternativo</option>
          {AIRPORTS.map((airport) => (
            <option key={airport} value={airport}>
              {airport}
            </option>
          ))}
        </select>

        <div>
          <input
            name="cruiseSpeed"
            placeholder="Velocidad crucero (KT)"
            inputMode="numeric"
            maxLength={3}
            pattern="[0-9]{1,3}"
            onChange={(e) => {
              e.target.value = normalizeCruiseSpeed(e.target.value);
            }}
            className="input-control w-full rounded-xl p-3"
            required
          />
          <p className="mt-1 text-xs text-amber-300/80">
            Recordatorio: por debajo de 10.000 ft la velocidad máxima es 250 kt.
          </p>
        </div>

        <input
          name="fuelDuration"
          placeholder="Duración combustible · opcional"
          inputMode="numeric"
          maxLength={5}
          pattern="[0-9]{2}\.[0-9]{2}"
          onChange={(e) => {
            e.target.value = formatFuelDuration(e.target.value);
          }}
          className="input-control rounded-xl p-3"
        />

        <input
          name="registration"
          placeholder="Matrícula de aeronave · opcional"
          maxLength={10}
          onChange={(e) => {
            e.target.value = normalizeAircraftRegistration(e.target.value);
          }}
          className="input-control rounded-xl p-3"
        />

        <input
          name="route"
          placeholder="Ruta"
          onChange={(e) => {
            e.target.value = e.target.value.toUpperCase();
          }}
          className="input-control rounded-xl p-3"
          required
        />

        <input
          name="flightLevel"
          placeholder="FL"
          inputMode="numeric"
          maxLength={3}
          pattern="[0-9]{1,3}"
          onChange={(e) => {
            e.target.value = e.target.value.replace(/\D/g, "").slice(0, 3);
          }}
          className="input-control rounded-xl p-3"
          required
        />

        <textarea
          name="notes"
          placeholder="Notas adicionales"
          className="input-control rounded-xl p-3"
        />

        <button
          type="submit"
          disabled={isSubmitting}
          className="rounded-xl bg-sky-500 p-3 font-semibold hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? "Creando..." : "Crear Plan de Vuelo"}
        </button>
      </form>
    </div>
  );
}

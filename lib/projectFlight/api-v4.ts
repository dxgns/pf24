/**
 * Project Flight API V4 endpoints.
 *
 * The traffic gateway is exposed as a WebSocket endpoint. The connection
 * protocol and subscription handshake are intentionally kept separate from
 * the V3 traffic decoder until the V4 wire format is verified.
 */
export const PROJECT_FLIGHT_V4_API_URL = "https://api.project-flight.com/v4";
export const PROJECT_FLIGHT_V4_GATEWAY_URL = "wss://api.project-flight.com/v4/traffic/gateway";

// Identifiers supplied with the Project Flight API integration material.
// They are metadata for the V4 connection investigation, not credentials.
export const PROJECT_FLIGHT_V4_JOB_ID = "aff25096-4aae-40fd-aa19-cf32eea98108";
export const PROJECT_FLIGHT_V4_SERVER_ID = "19dd6a62-8d5a-4ee7-a813-e965ed6ebbf6";

export type ProjectFlightV4ConnectionState =
  | "CONNECTING"
  | "CONNECTED"
  | "RECONNECTING"
  | "DISCONNECTED"
  | "ERROR";

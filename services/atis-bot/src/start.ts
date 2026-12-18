const BOT_AIRPORTS = [
  { number: 1, airport: "MDPC" },
  { number: 2, airport: "MDST" },
  { number: 3, airport: "LCLK" },
  { number: 4, airport: "LCPH" },
  { number: 5, airport: "LEMH" },
  { number: 6, airport: "GCLP" },
  { number: 7, airport: "EGKK" },
  // Slot 08 was retired with EGHI. Keep slot 09 unchanged for EFKT.
  { number: 9, airport: "EFKT" },
  { number: 10, airport: "PAFA" },
  { number: 11, airport: "LPMA" },
  { number: 12, airport: "EGLC" },
  { number: 13, airport: "EGHC" },
  { number: 14, airport: "EGFF" },
] as const;

function slot(number: number) {
  return String(number).padStart(2, "0");
}

for (const { number, airport } of BOT_AIRPORTS) {
  const key = slot(number);
  process.env[`ATIS_${key}_AIRPORT`] ??= airport;
}

// EGHI is retired. Clear old slot-08 settings so the previous bot cannot start.
for (const name of ["TOKEN", "CHANNEL_ID", "AIRPORT"]) {
  delete process.env[`ATIS_08_${name}`];
}

await import("./index.js");

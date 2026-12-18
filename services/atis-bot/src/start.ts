const BOT_AIRPORTS = [
  { number: 1, airport: "MDPC" },
  { number: 2, airport: "MDST" },
  { number: 3, airport: "LCLK" },
  { number: 4, airport: "LCPH" },
  { number: 5, airport: "LEMH" },
  { number: 6, airport: "GCLP" },
  { number: 7, airport: "EGKK" },
  { number: 8, airport: "EGLC" },
  // Slot 09 remains assigned to EFKT.
  { number: 9, airport: "EFKT" },
  { number: 10, airport: "PAFA" },
  { number: 11, airport: "LPMA" },
  { number: 12, airport: "EGHC" },
  { number: 13, airport: "EGFF" },
] as const;

function slot(number: number) {
  return String(number).padStart(2, "0");
}

for (const { number, airport } of BOT_AIRPORTS) {
  const key = slot(number);
  process.env[`ATIS_${key}_AIRPORT`] ??= airport;
}


await import("./index.js");

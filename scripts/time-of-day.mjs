// Time of day block: my commits over the last year split into morning, daytime, evening and night.
import { block, title } from "./lib/svg.mjs";

export const TIME_ZONE = "Asia/Tbilisi";
const DAYS = 365;
export const PERIODS = [
  { emoji: "🌞", label: "Morning", from: 6, to: 12 },
  { emoji: "🌆", label: "Daytime", from: 12, to: 18 },
  { emoji: "🌃", label: "Evening", from: 18, to: 24 },
  { emoji: "🌙", label: "Night", from: 0, to: 6 },
];

// Commit counts per period, in PERIODS order, for authored dates within the last year.
export function countPeriods(dates, now = Date.now()) {
  const since = now - DAYS * 86400_000;
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "numeric", hourCycle: "h23" });
  const counts = PERIODS.map(() => 0);
  for (const d of dates) {
    const date = new Date(d);
    if (date.getTime() < since) continue;
    const h = Number(hour.format(date));
    counts[PERIODS.findIndex((p) => h >= p.from && h < p.to)]++;
  }
  return counts;
}

export function renderTimeOfDay(counts) {
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  const early = counts[0] + counts[1] >= counts[2] + counts[3];
  const barX = 222, barW = 180, rowY = 48, step = 22;
  const rows = PERIODS.map((p, i) => {
    const y = rowY + i * step;
    const share = counts[i] / total;
    return `
  <text x="10" y="${y}">${p.emoji} ${p.label}</text>
  <text x="${barX - 12}" y="${y}" class="small" text-anchor="end">${counts[i]} commits</text>
  <rect x="${barX}" y="${y - 8}" width="${barW}" height="8" rx="4" fill="#d1d5da" fill-opacity="0.35"/>
  <rect x="${barX}" y="${y - 8}" width="${Math.max(share * barW, counts[i] ? 8 : 0).toFixed(1)}" height="8" rx="4" fill="#0366d6"/>
  <text x="472" y="${y}" class="small" text-anchor="end">${(share * 100).toFixed(1)}%</text>`;
  }).join("");
  const footerY = rowY + (PERIODS.length - 1) * step + 24;
  return block(footerY + 8, `${title(22, "clock", early ? "I'm an early bird 🐤" : "I'm a night owl 🦉")}
${rows}
  <text x="472" y="${footerY}" class="note" text-anchor="end">commits over the last year, ${TIME_ZONE} time</text>`);
}

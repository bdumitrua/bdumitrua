// Builds metrics/activity.svg for the profile README: the languages block over the time of day block.
// Also writes the same numbers to metrics/activity.json (next to the SVG) for a text history.
// Usage: METRICS_TOKEN=... [METRICS_ORG_TOKEN_1="<org> <token>" ...] \
//          [METRICS_SKIP_UNTIL="<owner>/<name> <hash>"] node scripts/activity.mjs [output.svg]
//        node scripts/activity.mjs --sample [output.svg]   (fake numbers, for previews)
// Actions logs of a public repo are public: progress lines carry no repo or branch names.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { myRepos, myCommits } from "./lib/github.mjs";
import { stack } from "./lib/svg.mjs";
import { LIMIT, loadLinguist, cloneRepo, addRepoLines, renderLanguages } from "./languages.mjs";
import { PERIODS, TIME_ZONE, countPeriods, renderTimeOfDay } from "./time-of-day.mjs";

const args = process.argv.slice(2);
const sample = args.includes("--sample");
const output = args.find((a) => !a.startsWith("--")) ?? "metrics/activity.svg";

function sampleData() {
  const colors = new Map([
    ["PHP", "#4F5D95"],
    ["TypeScript", "#3178c6"],
    ["Go", "#00ADD8"],
    ["Blade", "#f7523f"],
    ["CSS", "#663399"],
    ["Shell", "#89e051"],
  ]);
  const all = new Map([
    ["PHP", 182400],
    ["TypeScript", 120300],
    ["Go", 21800],
    ["Blade", 15200],
    ["CSS", 9100],
    ["Shell", 2100],
  ]);
  const recent = new Map([
    ["TypeScript", 6150],
    ["Go", 1200],
    ["Shell", 300],
  ]);
  return { stats: { all, recent, colors }, periods: [126, 264, 278, 177] };
}

async function collect() {
  const started = Date.now();
  const elapsed = () => `${((Date.now() - started) / 1000).toFixed(0)}s`;
  const resolve = await loadLinguist();
  const repos = await myRepos();
  console.log(`Found ${repos.length} repos (${elapsed()})`);
  const stats = { all: new Map(), recent: new Map(), colors: new Map() };
  const dates = [];
  const tmp = mkdtempSync(join(tmpdir(), "activity-"));
  try {
    // A commit in two of my repos (a mirror, a project moved with its history) counts once.
    const seen = new Set();
    for (const [i, repo] of repos.entries()) {
      const commits = await myCommits(repo);
      for (const oid of [...commits.keys()]) {
        if (seen.has(oid)) commits.delete(oid);
        else seen.add(oid);
      }
      dates.push(...commits.values());
      if (commits.size) {
        const dir = join(tmp, String(i));
        cloneRepo(repo, dir);
        addRepoLines(dir, commits, resolve, stats);
        rmSync(dir, { recursive: true, force: true });
      }
      console.log(`[${i + 1}/${repos.length}] (${elapsed()})`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`${dates.length} commits in total (${elapsed()})`);
  return { stats, periods: countPeriods(dates) };
}

// The same numbers as text, so the git history of this file shows how they changed over time.
// Only the languages the SVG shows: the rest could point to a single private project.
// The date (YYYY-MM-DD) is in the time zone of the time of day block.
function toJson({ all, recent }, periods) {
  const sorted = (lines) => Object.fromEntries([...lines.entries()].sort((a, b) => b[1] - a[1]).slice(0, LIMIT));
  const data = {
    date: new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date()),
    languages: { overall: sorted(all), recent: sorted(recent) },
    timeOfDay: Object.fromEntries(PERIODS.map((p, i) => [p.label, periods[i]])),
  };
  return JSON.stringify(data, null, 2) + "\n";
}

const { stats, periods } = sample ? sampleData() : await collect();
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, stack([renderLanguages(stats), renderTimeOfDay(periods)]));
const jsonOutput = output.replace(/\.svg$/, "") + ".json";
writeFileSync(jsonOutput, toJson(stats, periods));
console.log(`Wrote ${output} and ${jsonOutput}`);

// Counts my commits over the last year by time of day (own repos and forks, see ownRepos) and draws them as an SVG block.
// With --prepend=<svg>, that SVG (the metrics languages render) is stacked above the block in one file.
// Usage: METRICS_TOKEN=... node scripts/time-of-day.mjs [--prepend=languages.svg] [output.svg]
//        node scripts/time-of-day.mjs --sample [--prepend=languages.svg] [output.svg]   (fake numbers, for previews)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const TIME_ZONE = "Asia/Tbilisi";
const DAYS = 365;
const PERIODS = [
  { emoji: "🌞", label: "Morning", from: 6, to: 12 },
  { emoji: "🌆", label: "Daytime", from: 12, to: 18 },
  { emoji: "🌃", label: "Evening", from: 18, to: 24 },
  { emoji: "🌙", label: "Night", from: 0, to: 6 },
];

const args = process.argv.slice(2);
const sample = args.includes("--sample");
const prepend = args.find((a) => a.startsWith("--prepend="))?.slice("--prepend=".length);
const output = args.find((a) => !a.startsWith("--")) ?? "metrics/activity.svg";

async function graphql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${process.env.METRICS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) throw new Error(JSON.stringify(body.errors ?? body));
  return body.data;
}

// Branches counted besides the default one: release and deployment branches.
const EXTRA_BRANCHES = /^(release|releases|production|prod|stage|staging|develop|dev)([/-].*)?$/;

async function branchNames(owner, name) {
  const names = [];
  let cursor = null;
  do {
    const data = await graphql(
      `query($owner: String!, $name: String!, $cursor: String) { repository(owner: $owner, name: $name) {
        refs(refPrefix: "refs/heads/", first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { name } } } }`,
      { owner, name, cursor },
    );
    const refs = data.repository?.refs;
    if (!refs) break;
    names.push(...refs.nodes.map((n) => n.name));
    cursor = refs.pageInfo.hasNextPage ? refs.pageInfo.endCursor : null;
  } while (cursor);
  return names;
}

// My repos with the branches to count: the default branch plus release/deployment ones;
// in forks, also every branch the upstream repo does not have (branches I created there).
async function ownRepos() {
  const repos = [];
  let cursor = null;
  do {
    const data = await graphql(
      `query($cursor: String) { viewer { id repositories(first: 100, after: $cursor, ownerAffiliations: OWNER) {
        pageInfo { hasNextPage endCursor } nodes { nameWithOwner isFork parent { nameWithOwner } defaultBranchRef { name } } } } }`,
      { cursor },
    );
    const page = data.viewer.repositories;
    for (const repo of page.nodes.filter((r) => r.defaultBranchRef)) {
      const [owner, name] = repo.nameWithOwner.split("/");
      const all = await branchNames(owner, name);
      let upstream = null;
      if (repo.isFork && repo.parent) upstream = new Set(await branchNames(...repo.parent.nameWithOwner.split("/")));
      const branches = all.filter(
        (b) => b === repo.defaultBranchRef.name || EXTRA_BRANCHES.test(b) || (upstream && !upstream.has(b)),
      );
      repos.push({ owner, name, nameWithOwner: repo.nameWithOwner, branches, author: data.viewer.id });
    }
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return repos;
}

// My commits in one branch since the given date, as { oid, authoredDate }.
async function branchCommits(repo, branch, since) {
  const commits = [];
  let cursor = null;
  do {
    const data = await graphql(
      `query($owner: String!, $name: String!, $branch: String!, $author: ID!, $since: GitTimestamp!, $cursor: String) {
        repository(owner: $owner, name: $name) { ref(qualifiedName: $branch) { target { ... on Commit {
          history(first: 100, after: $cursor, since: $since, author: { id: $author }) {
            pageInfo { hasNextPage endCursor } nodes { oid authoredDate } } } } } } }`,
      { owner: repo.owner, name: repo.name, branch: `refs/heads/${branch}`, author: repo.author, since, cursor },
    );
    const history = data.repository.ref?.target?.history;
    if (!history) break;
    commits.push(...history.nodes);
    cursor = history.pageInfo.hasNextPage ? history.pageInfo.endCursor : null;
  } while (cursor);
  return commits;
}

async function collect() {
  const since = new Date(Date.now() - DAYS * 86400_000).toISOString();
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "numeric", hourCycle: "h23" });
  const counts = PERIODS.map(() => 0);
  const started = Date.now();
  const repos = await ownRepos();
  console.log(`Found ${repos.length} repos (${((Date.now() - started) / 1000).toFixed(0)}s)`);
  for (const [i, repo] of repos.entries()) {
    // A commit merged into several counted branches is counted once.
    const unique = new Map();
    for (const branch of repo.branches) {
      for (const c of await branchCommits(repo, branch, since)) unique.set(c.oid, c.authoredDate);
    }
    for (const d of unique.values()) {
      const h = Number(hour.format(new Date(d)));
      counts[PERIODS.findIndex((p) => h >= p.from && h < p.to)]++;
    }
    const elapsed = ((Date.now() - started) / 1000).toFixed(0);
    // Actions logs of a public repo are public: no repo or branch names here.
    console.log(`[${i + 1}/${repos.length}] (${elapsed}s)`);
  }
  return counts;
}

function render(counts) {
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  const early = counts[0] + counts[1] >= counts[2] + counts[3];
  const title = early ? "I'm an early bird 🐤" : "I'm a night owl 🦉";
  const barX = 222, barW = 180, rowY = 48, step = 22;
  const rows = PERIODS.map((p, i) => {
    const y = rowY + i * step;
    const share = counts[i] / total;
    return `
  <text x="10" y="${y}" class="label">${p.emoji} ${p.label}</text>
  <text x="${barX - 12}" y="${y}" class="small" text-anchor="end">${counts[i]} commits</text>
  <rect x="${barX}" y="${y - 8}" width="${barW}" height="8" rx="4" fill="#d1d5da" fill-opacity="0.35"/>
  <rect x="${barX}" y="${y - 8}" width="${Math.max(share * barW, counts[i] ? 8 : 0).toFixed(1)}" height="8" rx="4" fill="#0366d6"/>
  <text x="472" y="${y}" class="small" text-anchor="end">${(share * 100).toFixed(1)}%</text>`;
  }).join("");
  const footerY = rowY + (PERIODS.length - 1) * step + 24;
  const height = footerY + 8;
  return { height, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="${height}" viewBox="0 0 480 ${height}">
  <style>
    text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji"; fill: #777; font-size: 14px; }
    .title { fill: #0366d6; font-size: 16px; }
    .small { font-size: 12px; fill: #666; }
    .note { font-size: 11px; fill: #777; fill-opacity: 0.7; }
  </style>
  <path transform="translate(5 9)" fill="#0366d6" d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm7-3.25v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5a.75.75 0 0 1 1.5 0Z"/>
  <text x="29" y="22" class="title">${title}</text>
${rows}
  <text x="472" y="${footerY}" class="note" text-anchor="end">commits over the last year, ${TIME_ZONE} time</text>
</svg>` };
}

// Stacks the top SVG above the block; a nested <svg> keeps each one's own coordinates.
function stack(top, block) {
  const svg = top.replace(/<\?xml[^>]*>/, "").trim();
  const topHeight = Number(svg.match(/<svg[^>]*\sheight="([\d.]+)"/)[1]);
  const height = Math.ceil(topHeight + block.height);
  const nested = block.svg.replace("<svg ", `<svg y="${topHeight}" `);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="${height}" viewBox="0 0 480 ${height}">
${svg}
${nested}
</svg>
`;
}

const counts = sample ? [412, 655, 538, 197] : await collect();
mkdirSync(dirname(output), { recursive: true });
const block = render(counts);
writeFileSync(output, prepend ? stack(readFileSync(prepend, "utf8"), block) : block.svg + "\n");
console.log(`Wrote ${output}: ${counts.join(" / ")}`);

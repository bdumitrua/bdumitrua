// Languages block: lines I added, per language, overall and over the last 30 days.
// Lines come from `git log --numstat` of a bare clone, counted only for my commits;
// file languages and colors come from GitHub's linguist data.
import { execFileSync } from "node:child_process";
import { block, title, esc } from "./lib/svg.mjs";

const LINGUIST = "https://raw.githubusercontent.com/github-linguist/linguist/v9.7.0/lib/linguist/languages.yml";
const RECENT_DAYS = 30;
export const LIMIT = 6;
// Vendored, built and minified files, and hidden folders (.obsidian, .vscode...), are not my code.
const SKIPPED_PATH = /(^|\/)(vendor|node_modules|dist|build|coverage|\.[^/]+)\/|\.min\.(js|css)$/;
// Data and prose languages (JSON, YAML, Markdown...) are left out, as in lowlighter/metrics.
const COUNTED_TYPES = ["programming", "markup"];
// Linguist tells apart languages sharing an extension with content heuristics; we only look at
// the name, so the common language wins: .php is PHP, not Hack; .md is Markdown, not GCC.
const PREFERRED = new Set([
  "PHP", "Markdown", "TypeScript", "JavaScript", "Go", "Rust", "C", "C++", "Python", "SQL",
  "HTML", "CSS", "Vue", "Shell",
]);

// Parses the parts of languages.yml we need: type, color, group, extensions, filenames.
function parseLinguist(text) {
  const langs = {};
  let cur = null, list = null, m;
  for (const line of text.split("\n")) {
    if (/^[^\s#-]/.test(line)) {
      const name = line.replace(/:\s*$/, "").replace(/^"(.*)"$/, "$1");
      cur = langs[name] = { name, extensions: [], filenames: [] };
      list = null;
    } else if (!cur) {
      continue;
    } else if ((m = line.match(/^  (type|color|group): "?([^"]*)"?\s*$/))) {
      cur[m[1]] = m[2];
      list = null;
    } else if ((m = line.match(/^  (extensions|filenames):\s*$/))) {
      list = cur[m[1]];
    } else if (list && (m = line.match(/^  - "?(.*?)"?\s*$/))) {
      list.push(m[1]);
    } else if (/^  \S/.test(line)) {
      list = null;
    }
  }
  return langs;
}

// Returns resolve(path) -> { name, color } | null, with languages merged into their linguist group.
export async function loadLinguist() {
  const res = await fetch(LINGUIST);
  if (!res.ok) throw new Error(`linguist: HTTP ${res.status}`);
  const langs = parseLinguist(await res.text());
  const byExt = new Map(), byFile = new Map();
  // Lower wins: preferred language, then the extension being the language's primary (first) one.
  const score = (lang, ext) => (PREFERRED.has(lang.name) ? 0 : 2) + (lang.extensions[0] === ext ? 0 : 1);
  for (const lang of Object.values(langs)) {
    const group = langs[lang.group] ?? lang;
    const target = {
      name: group.name,
      color: group.color ?? lang.color ?? "#8b949e",
      counted: COUNTED_TYPES.includes(lang.type),
    };
    for (const ext of lang.extensions) {
      const key = ext.toLowerCase(), s = score(lang, ext);
      if (!byExt.has(key) || byExt.get(key).score > s) byExt.set(key, { ...target, score: s });
    }
    for (const file of lang.filenames) if (!byFile.has(file)) byFile.set(file, target);
  }
  const find = (base) => {
    if (byFile.has(base)) return byFile.get(base);
    const lower = base.toLowerCase();
    // Longest extension first: "view.blade.php" is Blade, not PHP.
    for (let i = lower.indexOf("."); i >= 0; i = lower.indexOf(".", i + 1)) {
      if (byExt.has(lower.slice(i))) return byExt.get(lower.slice(i));
    }
    return null;
  };
  return (path) => {
    if (SKIPPED_PATH.test(path)) return null;
    const lang = find(path.slice(path.lastIndexOf("/") + 1));
    return lang?.counted ? lang : null;
  };
}

// Git errors carry the command line and stderr, which name private repos and branches; the logs
// of this public repo get only the step and the exit code.
function git(step, args, options = {}) {
  try {
    return execFileSync("git", args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30, ...options });
  } catch (e) {
    throw new Error(`git ${step} failed (exit ${e.status ?? e.code})`);
  }
}

export function cloneRepo(repo, dir) {
  const auth = Buffer.from(`x-access-token:${repo.cred.token}`).toString("base64");
  // The header goes through the environment, so the token is not in git's process arguments.
  git(`clone with ${repo.cred.name}`, [
    "--config-env=http.extraHeader=METRICS_AUTH_HEADER",
    "clone", "--bare", "--no-tags", "--quiet",
    `https://github.com/${repo.owner}/${repo.name}.git`, dir,
  ], { env: { ...process.env, METRICS_AUTH_HEADER: `Authorization: Basic ${auth}` } });
}

// Adds lines from my commits in the clone to stats = { all: Map, recent: Map, colors: Map }.
// Only my commits are diffed: --no-walk takes exactly the oids given on stdin. A commit the
// clone lacks (a branch force-pushed after the API listed it) is left out first: git log would
// fail on it.
// -M credits a moved file only with the lines that changed; remerge diffs credit a merge only
// with the lines written while resolving it; -z keeps non-ASCII paths unquoted.
export function addRepoLines(dir, commits, resolve, stats, now = Date.now()) {
  const recentSince = now - RECENT_DAYS * 86400_000;
  const stdin = (oids) => ({ encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], input: oids.join("\n") + "\n" });
  const present = git("cat-file", ["--git-dir", dir, "cat-file", "--batch-check=%(objectname) %(objecttype)"],
    stdin([...commits.keys()]))
    .split("\n").filter((line) => line.endsWith(" commit")).map((line) => line.split(" ")[0]);
  if (!present.length) return;
  const log = git("log", [
    "--git-dir", dir, "log", "--no-walk", "--stdin", "--numstat", "-z", "-M", "--diff-merges=remerge",
    "--format=@%H",
  ], stdin(present));
  const tokens = log.split("\0");
  let mine = false, recent = false;
  for (let i = 0; i < tokens.length; i++) {
    // A record may follow a newline, and a commit header may follow a git warning line
    // ("Skipping remerge-diff for octopus merges"): only the last line is the record.
    const token = tokens[i].slice(tokens[i].lastIndexOf("\n") + 1);
    if (token.startsWith("@")) {
      const date = commits.get(token.slice(1));
      mine = date !== undefined;
      recent = mine && new Date(date).getTime() >= recentSince;
      continue;
    }
    if (!token.includes("\t")) continue;
    let [added, , path] = token.split("\t");
    if (path === "") path = tokens[(i += 2)]; // rename: the old path, then the new one
    // Not a listed commit, a binary file, or nothing added (a deletion or a pure move).
    if (!mine || added === "-" || added === "0") continue;
    const lang = resolve(path);
    if (!lang) continue;
    stats.colors.set(lang.name, lang.color);
    stats.all.set(lang.name, (stats.all.get(lang.name) ?? 0) + Number(added));
    if (recent) stats.recent.set(lang.name, (stats.recent.get(lang.name) ?? 0) + Number(added));
  }
}

function formatLines(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

// One section: title, note, a stacked bar and a two-column legend of the top languages.
function section(y, heading, note, lines, colors) {
  const sorted = [...lines.entries()].sort((a, b) => b[1] - a[1]);
  const total = sorted.reduce((sum, [, n]) => sum + n, 0);
  let out = `${title(y, "code", heading)}
  <text x="472" y="${y}" class="note" text-anchor="end">${esc(note)}</text>`;
  if (!total) return { height: 46, svg: `${out}\n  <text x="10" y="${y + 26}" class="small">no commits yet</text>` };
  const top = sorted.slice(0, LIMIT);
  const barY = y + 12;
  let x = 10;
  out += `\n  <clipPath id="bar-${y}"><rect x="10" y="${barY}" width="460" height="8" rx="4"/></clipPath>
  <g clip-path="url(#bar-${y})"><rect x="10" y="${barY}" width="460" height="8" fill="#d1d5da"/>`;
  for (const [name, n] of top) {
    const w = (n / total) * 460;
    out += `<rect x="${x.toFixed(1)}" y="${barY}" width="${w.toFixed(1)}" height="8" fill="${esc(colors.get(name))}"/>`;
    x += w;
  }
  out += "</g>";
  const rows = Math.ceil(top.length / 2);
  top.forEach(([name, n], i) => {
    const colX = i < rows ? 10 : 250;
    const rowY = barY + 30 + (i % rows) * 20;
    out += `
  <circle cx="${colX + 5}" cy="${rowY - 4.5}" r="4" fill="${esc(colors.get(name))}"/>
  <text x="${colX + 16}" y="${rowY}">${esc(name)}</text>
  <text x="${colX + 172}" y="${rowY}" class="small" text-anchor="end">${formatLines(n)} lines</text>
  <text x="${colX + 220}" y="${rowY}" class="small" text-anchor="end">${((n / total) * 100).toFixed(1)}%</text>`;
  });
  return { height: barY - y + 30 + (rows - 1) * 20 + 22, svg: out };
}

export function renderLanguages(stats) {
  const most = section(22, "Most used languages", "lines I added, overall", stats.all, stats.colors);
  const recentY = 22 + most.height + 14;
  const recent = section(recentY, "Recently used languages", `last ${RECENT_DAYS} days`, stats.recent, stats.colors);
  return block(recentY + recent.height - 10, `${most.svg}\n${recent.svg}`);
}

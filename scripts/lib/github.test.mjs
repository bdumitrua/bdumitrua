import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { myCommits, myRepos } from "./github.mjs";

const oid = (c) => c.repeat(40);
const [A1, A2, B1, B2, B3, B4] = ["a", "b", "1", "2", "3", "4"].map(oid);

// A fake GitHub GraphQL API: my account owns every repo in `repos` ("owner/name" -> oids of its
// only branch, main, newest first), and every commit there is mine.
function fakeGitHub(repos) {
  const history = (oids) => ({
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: oids.map((o) => ({ oid: o, authoredDate: "2026-12-01T10:00:00Z" })),
  });
  const respond = (query, v) => {
    const commits = repos[`${v.owner}/${v.name}`];
    if (query.includes("repositories(")) {
      const nodes = Object.keys(repos).map((n) => ({
        nameWithOwner: n,
        parent: null,
        defaultBranchRef: { name: "main" },
      }));
      return { viewer: { repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } };
    }
    if (query.includes("viewer { id }")) return { viewer: { id: "me" } };
    if (query.includes("refs(")) {
      return { repository: { refs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ name: "main" }] } } };
    }
    if (query.includes("qualifiedName")) return { repository: { ref: { target: { history: history(commits) } } } };
    if (query.includes("expression")) {
      const i = commits.findIndex((o) => o.startsWith(v.commit));
      return { repository: { object: i < 0 ? null : { history: history(commits.slice(i)) } } };
    }
    throw new Error(`unexpected query: ${query}`);
  };
  return async (url, { body }) => {
    const { query, variables } = JSON.parse(body);
    return { ok: true, status: 200, json: async () => ({ data: respond(query, variables ?? {}) }) };
  };
}

// The commits counted per repo, as { "owner/name": [oids] }.
async function counted() {
  const result = {};
  for (const repo of await myRepos()) result[`${repo.owner}/${repo.name}`] = [...(await myCommits(repo)).keys()];
  return result;
}

const env = { ...process.env };
beforeEach(() => {
  process.env.METRICS_TOKEN = "token";
  delete process.env.GITHUB_ACTIONS;
  // The old repo; its copy, whose history up to B2 is the old history rewritten; a copy of the copy.
  mock.method(
    globalThis,
    "fetch",
    fakeGitHub({ "me/old": [A2, A1], "org/new": [B3, B2, B1], "org/prod": [B4, B3, B2, B1] }),
  );
});
afterEach(() => {
  process.env = { ...env };
  mock.restoreAll();
});

test("ACT-1 commits up to a listed hash are counted in no repo, later ones are", async () => {
  process.env.METRICS_SKIP_UNTIL = "\n  Org/New 2222222  \n";
  assert.deepEqual(await counted(), { "me/old": [A2, A1], "org/new": [B3], "org/prod": [B4, B3] });
});

test("ACT-2 without the secret every commit is counted", async () => {
  delete process.env.METRICS_SKIP_UNTIL;
  assert.deepEqual(await counted(), { "me/old": [A2, A1], "org/new": [B3, B2, B1], "org/prod": [B4, B3, B2, B1] });
  process.env.METRICS_SKIP_UNTIL = " \n";
  assert.deepEqual(await counted(), { "me/old": [A2, A1], "org/new": [B3, B2, B1], "org/prod": [B4, B3, B2, B1] });
});

test("ACT-3 a line that is not <owner>/<name> <hash> fails the run naming its line only", async () => {
  for (const bad of ["org/new", "org-new 2222222", "org/new 22222", "org/new zzzzzzz", "org/new 2222222 extra"]) {
    process.env.METRICS_SKIP_UNTIL = `org/new 2222222\n${bad}`;
    await assert.rejects(myRepos(), (e) => {
      assert.equal(e.message, 'Secret METRICS_SKIP_UNTIL, line 2: not "<owner>/<name> <commit hash>"');
      return true;
    });
  }
});

test("ACT-4 a repo the run does not read, or a commit its repo lacks, fails the run naming its line only", async () => {
  process.env.METRICS_SKIP_UNTIL = "org/new 2222222\norg/gone 2222222";
  await assert.rejects(counted(), { message: "Secret METRICS_SKIP_UNTIL, line 2: no counted repo has this name" });
  process.env.METRICS_SKIP_UNTIL = "org/new 9999999";
  await assert.rejects(counted(), { message: "Secret METRICS_SKIP_UNTIL, line 1: its repo has no such commit" });
});

test("ACT-5 in Actions the repo name and the hash of every line are masked", async () => {
  process.env.GITHUB_ACTIONS = "true";
  process.env.METRICS_SKIP_UNTIL = "Org/New 2222222";
  const log = mock.method(console, "log", () => {});
  await myRepos();
  const masks = log.mock.calls.map((c) => c.arguments[0]);
  assert.ok(masks.includes("::add-mask::Org/New") && masks.includes("::add-mask::2222222"), masks.join(", "));
});

test("ACT-6 a GitHub API request that fails on the network is retried once, a second failure fails the run", async () => {
  const fake = fakeGitHub({ "me/old": [A2, A1] });
  let failures = 0;
  globalThis.fetch.mock.mockImplementation(async (...args) => {
    if (failures-- > 0) throw new TypeError("fetch failed");
    return fake(...args);
  });
  failures = 1;
  assert.deepEqual(await counted(), { "me/old": [A2, A1] });
  failures = 2;
  await assert.rejects(counted(), { name: "TypeError", message: "fetch failed" });
});

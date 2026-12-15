// GitHub access shared by the activity blocks: my repos and my organizations' repos, the branches
// to count, my commits. Tokens are fine-grained, Contents and Metadata read-only on all repos of
// one owner: METRICS_TOKEN for my account; for each organization, a repository secret
// METRICS_ORG_TOKEN_<n> holding "<organization login> <token>". The workflow passes each slot by
// name (passing all secrets at once looks like a secret dump and can get the workflow held by
// GitHub). A slot without a secret gets METRICS_TOKEN instead, so the step's log shows *** for
// every slot and does not tell how many are in use; such a slot is skipped. Slot names are
// public (the workflow file and the step's log), so <n> is a number, never an organization's name.
//
// A repo copied with rewritten history (new hashes) would count that history twice: in the old
// repo and in the copy. The secret METRICS_SKIP_UNTIL lists such copies, one "<owner>/<name> <hash>"
// per line: the commit <hash> of that repo and its ancestors are not counted, in any repo, so a
// further copy pushed with the same hashes is cut too.

const ORG_TOKEN_PREFIX = "METRICS_ORG_TOKEN_";
const SKIP_UNTIL = "METRICS_SKIP_UNTIL";

// Branches counted besides the default one: release and deployment branches.
const EXTRA_BRANCHES = /^(release|releases|production|prod|stage|staging|develop|dev)([/-].*)?$/;

// cred = { token, name }: name is the secret the token comes from, shown when a call fails.
// ignore(error) marks GraphQL errors the caller can live with: their fields come back null.
export async function graphql(cred, query, variables, ignore = () => false) {
  const request = () =>
    fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `bearer ${cred.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
  // A pooled connection GitHub closed while a long clone kept it idle fails at once ("other side
  // closed"): one retry opens a new one. HTTP errors are not retried; the check below reports them.
  const res = await request().catch(() => request());
  // An error page (HTML 502) is not JSON, nor has data: the status below tells what happened.
  const body = await res.json().catch(() => ({}));
  // GraphQL error messages name the repo; the logs of this public repo get only the error types.
  if (!res.ok || !body.data || (body.errors ?? []).some((e) => !ignore(e))) {
    const types = (body.errors ?? []).map((e) => e.type ?? "unknown").join(", ");
    throw new Error(`GraphQL failed with ${cred.name}: HTTP ${res.status}${types ? `, ${types}` : ""}`);
  }
  return body.data;
}

async function branchNames(cred, owner, name) {
  const names = [];
  let cursor = null;
  do {
    const data = await graphql(
      cred,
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

// The organizations with a token, from the METRICS_ORG_TOKEN_<n> environment variables, as
// [{ login, token, name }]: name is the secret's, so each one is also a cred.
function orgTokens() {
  const orgs = new Map();
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith(ORG_TOKEN_PREFIX)) continue;
    // Not naming the slot: its name may be the organization's.
    if (!/^\d+$/.test(name.slice(ORG_TOKEN_PREFIX.length))) {
      throw new Error(`A ${ORG_TOKEN_PREFIX}* slot is not numbered`);
    }
    // An unused slot: METRICS_TOKEN stands in for it (see the header), or empty outside Actions.
    if (!value.trim() || value === process.env.METRICS_TOKEN) continue;
    const parts = value.trim().split(/\s+/);
    // The value names the organization: only the secret's name goes to the logs.
    if (parts.length !== 2) throw new Error(`Secret ${name} is not "<organization login> <token>"`);
    // Actions masks only the whole value: the login and the token on their own are masked too,
    // in case a later change logs one of them. Outside Actions this would print them.
    if (process.env.GITHUB_ACTIONS === "true") for (const part of parts) console.log(`::add-mask::${part}`);
    orgs.set(parts[0].toLowerCase(), { login: parts[0], token: parts[1], name });
  }
  return [...orgs.values()];
}

// The copies from METRICS_SKIP_UNTIL as [{ repo, hash, line }], repo lowercased. Errors name the
// line, never its value.
function skipUntil() {
  const entries = [];
  for (const [i, text] of (process.env[SKIP_UNTIL] ?? "").split("\n").entries()) {
    const parts = text.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    const line = i + 1;
    if (parts.length !== 2 || !/^[^/]+\/[^/]+$/.test(parts[0]) || !/^[0-9a-f]{7,40}$/i.test(parts[1])) {
      throw new Error(`Secret ${SKIP_UNTIL}, line ${line}: not "<owner>/<name> <commit hash>"`);
    }
    // Actions masks only the whole value: a line of a list is masked on its own.
    if (process.env.GITHUB_ACTIONS === "true") for (const part of parts) console.log(`::add-mask::${part}`);
    entries.push({ repo: parts[0].toLowerCase(), hash: parts[1], line });
  }
  return entries;
}

const REPO_PAGE = `pageInfo { hasNextPage endCursor }
  nodes { nameWithOwner parent { nameWithOwner } defaultBranchRef { name } }`;

// A fork's private upstream of another owner is not readable with the fork owner's token:
// GitHub answers with a FORBIDDEN error on that parent, which comes back as null.
const parentError = (e) => e.type === "FORBIDDEN" && e.path?.includes("parent");

// Non-empty repos owned by the organization (org = login) or, without org, by my account.
async function listRepos(cred, org) {
  const repos = [];
  let cursor = null;
  do {
    const data = org
      ? await graphql(
          cred,
          `query($org: String!, $cursor: String) { organization(login: $org) {
            repositories(first: 100, after: $cursor, ownerAffiliations: OWNER) { ${REPO_PAGE} } } }`,
          { org, cursor },
          parentError,
        )
      : await graphql(
          cred,
          `query($cursor: String) {
            viewer { repositories(first: 100, after: $cursor, ownerAffiliations: OWNER) { ${REPO_PAGE} } } }`,
          { cursor },
          parentError,
        );
    const page = (org ? data.organization : data.viewer).repositories;
    repos.push(...page.nodes.filter((r) => r.defaultBranchRef));
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return repos;
}

// My repos, then my organizations' repos, with the branches to count: the default branch first,
// then release/deployment ones; in forks, also every branch the upstream repo does not have
// (branches I created there). A fork whose upstream is not readable counts only the first two.
// Each repo carries the credential that reads it, and the copied commits (METRICS_SKIP_UNTIL),
// one set shared by all repos.
export async function myRepos() {
  const copies = skipUntil();
  const copied = new Set();
  const own = { token: process.env.METRICS_TOKEN, name: "METRICS_TOKEN" };
  const { viewer } = await graphql(own, "query { viewer { id } }");
  const owners = [{ org: null, cred: own }, ...orgTokens().map((o) => ({ org: o.login, cred: o }))];
  const repos = [];
  for (const { org, cred } of owners) {
    for (const repo of await listRepos(cred, org)) {
      const [owner, name] = repo.nameWithOwner.split("/");
      const all = await branchNames(cred, owner, name);
      const upstream = repo.parent && new Set(await branchNames(cred, ...repo.parent.nameWithOwner.split("/")));
      const main = repo.defaultBranchRef.name;
      const others = all.filter((b) => b !== main && (EXTRA_BRANCHES.test(b) || (upstream && !upstream.has(b))));
      repos.push({ owner, name, branches: [main, ...others], author: viewer.id, cred, copied });
    }
  }
  for (const copy of copies) {
    const repo = repos.find((r) => `${r.owner}/${r.name}`.toLowerCase() === copy.repo);
    if (!repo) throw new Error(`Secret ${SKIP_UNTIL}, line ${copy.line}: no counted repo has this name`);
    for (const oid of await copiedHistory(repo, copy)) copied.add(oid);
  }
  return repos;
}

// All my commits in the repo's counted branches, as Map<oid, authoredDate>.
// A commit merged into several counted branches appears once. History comes newest first, so
// after the default branch, a page of only known commits means the branch has joined history
// already read, and its paging stops there. A commit of mine only on that branch and older
// than the join point is missed: a rare case, traded for not paging through all my history
// once per release branch.
export async function myCommits(repo) {
  const commits = new Map();
  for (const [i, branch] of repo.branches.entries()) {
    let cursor = null;
    do {
      const data = await graphql(
        repo.cred,
        `query($owner: String!, $name: String!, $branch: String!, $author: ID!, $cursor: String) {
          repository(owner: $owner, name: $name) { ref(qualifiedName: $branch) { target { ... on Commit {
            history(first: 100, after: $cursor, author: { id: $author }) {
              pageInfo { hasNextPage endCursor } nodes { oid authoredDate } } } } } } }`,
        { owner: repo.owner, name: repo.name, branch: `refs/heads/${branch}`, author: repo.author, cursor },
      );
      const history = data.repository.ref?.target?.history;
      if (!history) break;
      const known = history.nodes.every((c) => commits.has(c.oid));
      for (const c of history.nodes) commits.set(c.oid, c.authoredDate);
      cursor = history.pageInfo.hasNextPage && !(i > 0 && known) ? history.pageInfo.endCursor : null;
    } while (cursor);
  }
  for (const oid of repo.copied) commits.delete(oid);
  return commits;
}

// My commits in the history of a METRICS_SKIP_UNTIL hash, the commit itself included: the copy.
async function copiedHistory(repo, { hash, line }) {
  const oids = [];
  let cursor = null;
  do {
    const data = await graphql(
      repo.cred,
      `query($owner: String!, $name: String!, $commit: String!, $author: ID!, $cursor: String) {
        repository(owner: $owner, name: $name) { object(expression: $commit) { ... on Commit {
          history(first: 100, after: $cursor, author: { id: $author }) {
            pageInfo { hasNextPage endCursor } nodes { oid } } } } } }`,
      { owner: repo.owner, name: repo.name, commit: hash, author: repo.author, cursor },
    );
    const history = data.repository.object?.history;
    if (!history) throw new Error(`Secret ${SKIP_UNTIL}, line ${line}: its repo has no such commit`);
    oids.push(...history.nodes.map((c) => c.oid));
    cursor = history.pageInfo.hasNextPage ? history.pageInfo.endCursor : null;
  } while (cursor);
  return oids;
}

// GitHub access shared by the activity blocks: my repos and my organizations' repos, the branches
// to count, my commits. Tokens are fine-grained, Contents and Metadata read-only on all repos of
// one owner: METRICS_TOKEN for my account; for each organization, a repository secret
// METRICS_ORG_TOKEN_<anything> holding "<organization login> <token>", which reaches the script
// in METRICS_SECRETS, the JSON of all the repository's secrets.

const ORG_TOKEN_PREFIX = "METRICS_ORG_TOKEN_";

// Branches counted besides the default one: release and deployment branches.
const EXTRA_BRANCHES = /^(release|releases|production|prod|stage|staging|develop|dev)([/-].*)?$/;

export async function graphql(token, query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  // GraphQL error messages name the repo; the logs of this public repo get only the error types.
  if (!res.ok || body.errors) {
    const types = (body.errors ?? []).map((e) => e.type ?? "unknown").join(", ");
    throw new Error(`GraphQL failed: HTTP ${res.status}${types ? `, ${types}` : ""}`);
  }
  return body.data;
}

async function branchNames(token, owner, name) {
  const names = [];
  let cursor = null;
  do {
    const data = await graphql(
      token,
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

// The organizations with a token, as [{ login, token }], from the METRICS_ORG_TOKEN_* secrets.
function orgTokens() {
  const orgs = new Map();
  for (const [name, value] of Object.entries(JSON.parse(process.env.METRICS_SECRETS || "{}"))) {
    if (!name.toUpperCase().startsWith(ORG_TOKEN_PREFIX)) continue;
    const parts = String(value).trim().split(/\s+/);
    // Neither the secret's name nor its value goes to the logs: both may name the organization.
    if (parts.length !== 2) throw new Error(`A ${ORG_TOKEN_PREFIX}* secret is not "<organization login> <token>"`);
    orgs.set(parts[0].toLowerCase(), { login: parts[0], token: parts[1] });
  }
  return [...orgs.values()];
}

const REPO_PAGE = `pageInfo { hasNextPage endCursor }
  nodes { nameWithOwner isFork parent { nameWithOwner } defaultBranchRef { name } }`;

// Non-empty repos owned by the organization (org = login) or, without org, by my account.
async function listRepos(token, org) {
  const repos = [];
  let cursor = null;
  do {
    const data = org
      ? await graphql(
          token,
          `query($org: String!, $cursor: String) {
            organization(login: $org) { repositories(first: 100, after: $cursor) { ${REPO_PAGE} } } }`,
          { org, cursor },
        )
      : await graphql(
          token,
          `query($cursor: String) {
            viewer { repositories(first: 100, after: $cursor, ownerAffiliations: OWNER) { ${REPO_PAGE} } } }`,
          { cursor },
        );
    const page = (org ? data.organization : data.viewer).repositories;
    repos.push(...page.nodes.filter((r) => r.defaultBranchRef));
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return repos;
}

// My repos, then my organizations' repos, with the branches to count: the default branch plus
// release/deployment ones; in forks, also every branch the upstream repo does not have
// (branches I created there). Each repo carries the token that reads it.
export async function myRepos() {
  const token = process.env.METRICS_TOKEN;
  const { viewer } = await graphql(token, "query { viewer { id login } }");
  const owners = [{ login: viewer.login, token, org: null }, ...orgTokens().map((o) => ({ ...o, org: o.login }))];
  // An upstream repo of an owner with a token is read with that token: it may be private.
  const tokens = new Map(owners.map((o) => [o.login.toLowerCase(), o.token]));
  const repos = [];
  for (const owner of owners) {
    for (const repo of await listRepos(owner.token, owner.org)) {
      const [ownerLogin, name] = repo.nameWithOwner.split("/");
      const all = await branchNames(owner.token, ownerLogin, name);
      let upstream = null;
      if (repo.isFork && repo.parent) {
        const [parentOwner, parentName] = repo.parent.nameWithOwner.split("/");
        const parentToken = tokens.get(parentOwner.toLowerCase()) ?? owner.token;
        upstream = new Set(await branchNames(parentToken, parentOwner, parentName));
      }
      const branches = all.filter(
        (b) => b === repo.defaultBranchRef.name || EXTRA_BRANCHES.test(b) || (upstream && !upstream.has(b)),
      );
      repos.push({ owner: ownerLogin, name, branches, author: viewer.id, token: owner.token });
    }
  }
  return repos;
}

// All my commits in the repo's counted branches, as Map<oid, authoredDate>.
// A commit merged into several counted branches appears once.
export async function myCommits(repo) {
  const commits = new Map();
  for (const branch of repo.branches) {
    let cursor = null;
    do {
      const data = await graphql(
        repo.token,
        `query($owner: String!, $name: String!, $branch: String!, $author: ID!, $cursor: String) {
          repository(owner: $owner, name: $name) { ref(qualifiedName: $branch) { target { ... on Commit {
            history(first: 100, after: $cursor, author: { id: $author }) {
              pageInfo { hasNextPage endCursor } nodes { oid authoredDate } } } } } } }`,
        { owner: repo.owner, name: repo.name, branch: `refs/heads/${branch}`, author: repo.author, cursor },
      );
      const history = data.repository.ref?.target?.history;
      if (!history) break;
      for (const c of history.nodes) commits.set(c.oid, c.authoredDate);
      cursor = history.pageInfo.hasNextPage ? history.pageInfo.endCursor : null;
    } while (cursor);
  }
  return commits;
}

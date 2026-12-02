// GitHub access shared by the activity blocks: my repos, the branches to count, my commits.
// Token: METRICS_TOKEN (fine-grained, Contents and Metadata read-only on all my repos).

// Branches counted besides the default one: release and deployment branches.
const EXTRA_BRANCHES = /^(release|releases|production|prod|stage|staging|develop|dev)([/-].*)?$/;

export async function graphql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${process.env.METRICS_TOKEN}`, "Content-Type": "application/json" },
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
export async function ownRepos() {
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
      repos.push({ owner, name, branches, author: data.viewer.id });
    }
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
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

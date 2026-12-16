type PullRequestRef = {
  owner: string;
  repo: string;
  number: number;
  url: string;
};

export type PullRequestDetails = {
  state: "open" | "closed" | "merged";
  author?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
};

/** Keep PR-shaped links out of the automatic generic preview path, even if unsupported:
 * www and trailing-dot hosts, ports, encoded paths and malformed escapes all match. */
export function isGitHubPullRequestLink(value: string | undefined): boolean {
  if (!value) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return /^https?:\/\/(?:[^/?#@]*@)?(?:www\.)?github\.com\.?(?:[:/?#\\]|$)/i.test(value);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || !/^(?:www\.)?github\.com\.?$/i.test(url.hostname)) return false;
  if (/%(?![0-9A-Fa-f]{2})/.test(url.pathname)) {
    return true; // malformed percent escape: path can't be classified, fail closed
  }

  // Decode the valid escapes so percent-encoded pull paths are recognized.
  const path = url.pathname.replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return /^\/+[^/]+\/+[^/]+\/+pull(?:\/|$)/i.test(path);
}

export function githubPullRequest(value: string | undefined): PullRequestRef | undefined {
  if (!value) return;
  const [path] = value.split(/[?#]/, 1);
  const match = /^https:\/\/github\.com\/([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/([\w.-]{1,100})\/pull\/([1-9]\d*)((?:\/[a-z\d_.-]+)*\/?$)/i.exec(path ?? "");
  if (!match) return;
  const [, owner, repo, rawNumber, suffix] = match;
  const number = Number(rawNumber);
  if (repo === "." || repo === ".." || !Number.isSafeInteger(number) ||
      suffix!.split("/").some(segment => segment === "." || segment === "..")) return;
  return { owner: owner!, repo: repo!, number, url: `https://github.com/${owner}/${repo}/pull/${number}` };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function pullRequestTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, 240) || undefined;
}

export function pullRequestDetails(value: unknown): PullRequestDetails | undefined {
  const data = record(value);
  const state = data?.state;
  if (!data || (state !== "open" && state !== "closed" && state !== "merged")) return;
  const details: PullRequestDetails = { state };
  if (typeof data.author === "string" && /^[a-z\d-]{1,39}(?:\[bot\])?$/i.test(data.author)) details.author = data.author;
  for (const key of ["additions", "deletions", "changedFiles"] as const) {
    const count = data[key];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) details[key] = count;
  }
  return details;
}

/** Only the public composer can call this, following an explicit load action. */
export async function fetchPublicPullRequest(ref: PullRequestRef, signal: AbortSignal) {
  const response = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${ref.number}`, {
    headers: { Accept: "application/vnd.github+json" },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    signal,
  });
  if (!response.ok) throw new Error("GitHub details unavailable");
  const data = record(await response.json());
  const repository = record(record(data?.base)?.repo);
  const title = pullRequestTitle(data?.title);
  const details = pullRequestDetails({
    state: data?.merged === true ? "merged" : data?.state,
    author: record(data?.user)?.login,
    additions: data?.additions,
    deletions: data?.deletions,
    changedFiles: data?.changed_files,
  });
  if (!data || data.number !== ref.number || repository?.private !== false ||
      typeof repository.full_name !== "string" ||
      repository.full_name.toLowerCase() !== `${ref.owner}/${ref.repo}`.toLowerCase() || !title || !details) {
    throw new Error("GitHub returned unexpected pull request details");
  }
  return { title, details };
}

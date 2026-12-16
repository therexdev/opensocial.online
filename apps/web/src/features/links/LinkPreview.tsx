import { useEffect, useMemo, useRef, useState } from "react";
import { useServices } from "../../api/services";
import { Icon } from "../../components/Icon";
import { fetchPublicPullRequest, githubPullRequest, isGitHubPullRequestLink, pullRequestDetails, pullRequestTitle, type PullRequestDetails } from "./githubPullRequest";
import { linkCandidates, type LinkCandidate } from "./linkCandidates";
import "./links.css";

export interface LinkMetadata {
  url: string;
  title: string;
  description: string;
  siteName: string;
  image?: string;
  githubPr?: PullRequestDetails;
}

function httpUrl(value: unknown): string | undefined {
  try {
    if (typeof value !== "string" || value.length > 2048) return;
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    url.hash = "";
    return url.href;
  } catch { return; }
}

// Only loose text URLs lose trailing prose punctuation; Markdown destinations are explicit.
function selectLink([first]: LinkCandidate[]): string | undefined {
  return first && httpUrl(first.loose ? first.url.replace(/[),.!?:;]+$/, "") : first.url);
}

export function firstLink(text: string): string | undefined {
  return selectLink(linkCandidates(text));
}

function selectGitHubLink(candidates: LinkCandidate[]): string | undefined {
  for (const { url, loose } of candidates) {
    // Trim closing Markdown delimiters as well as prose punctuation.
    const pr = githubPullRequest(loose ? url.replace(/[),.!?:;*_~`]+$/, "") : url)?.url;
    if (pr) return pr;
  }
}

function bindMetadata(raw: unknown, candidates: LinkCandidate[]): LinkMetadata | undefined {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw as LinkMetadata | null;
    const url = httpUrl(value?.url);
    if (!url || typeof value.title !== "string" || !value.title) return;
    const pr = githubPullRequest(url);
    if (pr ? pr.url !== selectGitHubLink(candidates) : isGitHubPullRequestLink(url) || url !== selectLink(candidates)) return;
    if (pr) {
      const details = pullRequestDetails(value.githubPr);
      return {
        url: pr.url, siteName: "GitHub", description: "",
        title: pullRequestTitle(value.title) ?? `${pr.owner}/${pr.repo} #${pr.number}`,
        ...(details && { githubPr: details }),
      };
    }
    const image = httpUrl(value.image);
    return {
      url, title: value.title.slice(0, 240),
      description: typeof value.description === "string" ? value.description.slice(0, 500) : "",
      siteName: typeof value.siteName === "string" ? value.siteName.slice(0, 80) : new URL(url).hostname,
      ...(image && { image }),
    };
  } catch { return; }
}

export function linkMetadata(raw: unknown, text: string): LinkMetadata | undefined {
  if (raw === undefined || raw === null || raw === "" || raw === "null") return undefined;
  return bindMetadata(raw, linkCandidates(text));
}

export function useLinkPreview(text: string, hasMedia: boolean, initial?: LinkMetadata | null, options?: {
  enabled?: boolean;
  githubPr?: boolean;
  /** Text that `initial` was saved with, when the starting text differs (for example a draft). */
  initialText?: string;
}) {
  const { resolved } = useServices();
  const select = (candidates: LinkCandidate[]) => (options?.githubPr ? selectGitHubLink(candidates) : undefined) ?? selectLink(candidates);
  const candidates = useMemo(() => linkCandidates(text), [text]);
  const url = select(candidates);
  const ref = githubPullRequest(url);
  const isPullRequest = !!ref || isGitHubPullRequestLink(url);
  // The saved preview (bound against the text it was saved with by its own kind) and the link selected
  // for that text, kept apart from session fetches and dismissals.
  const savedState = (next: LinkMetadata | null | undefined, sourceCandidates: LinkCandidate[]) => ({
    value: next === null ? null : next ? bindMetadata(next, sourceCandidates) : undefined,
    url: select(sourceCandidates),
  });
  const [saved, setSaved] = useState(() => savedState(initial, options?.initialText === undefined ? candidates : linkCandidates(options.initialText)));
  const [dismissed, setDismissed] = useState<string | undefined>(initial === null ? saved.url : undefined);
  const [value, setValue] = useState<LinkMetadata | undefined>(initial ?? undefined);
  const [loading, setLoading] = useState(false);
  const [githubLoading, setGithubLoading] = useState<string>();
  const [githubError, setGithubError] = useState<string>();
  const request = useRef<AbortController | undefined>(undefined);
  const enabled = options?.enabled !== false;
  const visible = enabled && !hasMedia && url !== dismissed;
  const showGitHub = visible && !!ref && options?.githubPr === true;
  const current = value?.url === url ? bindMetadata(value, candidates) : undefined;
  const fallback = url && ref ? { url, title: `${ref.owner}/${ref.repo} #${ref.number}`, siteName: "GitHub", description: "" } : undefined;
  const preview = !visible ? undefined : showGitHub ? current ?? fallback : isPullRequest ? undefined : current;

  // When disabled, keep a saved null only for the same selected link, and saved metadata only while it
  // still binds to the current text by its own kind (an ordinary card stays valid while its link is still
  // the first link, even if a later PR link would now be preferred).
  const kept = () => {
    if (saved.value === null) return url && saved.url === url ? null : undefined;
    return hasMedia || !saved.value ? undefined : bindMetadata(saved.value, candidates);
  };

  const restore = (next: LinkMetadata | null | undefined, savedText = text) => {
    const nextSaved = savedState(next, linkCandidates(savedText));
    setValue(next ?? undefined);
    setDismissed(next === null ? nextSaved.url : undefined);
    setSaved(nextSaved);
  };

  useEffect(() => {
    if (!visible || !url || isPullRequest || !resolved.indexerUrl || value?.url === url) {
      setLoading(false);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => void fetch(`${resolved.indexerUrl}/v1/link-preview?${new URLSearchParams({ url })}`, {
      signal: abort.signal, credentials: "omit", referrerPolicy: "no-referrer",
    }).then(async response => response.ok ? linkMetadata(await response.json(), text) : undefined)
      .then(next => { if (!abort.signal.aborted) setValue(next); }).catch(() => {})
      .finally(() => { if (!abort.signal.aborted) setLoading(false); }), 450);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [url, visible, isPullRequest, resolved.indexerUrl, value?.url]);

  useEffect(() => {
    setGithubLoading(undefined);
    setGithubError(undefined);
    return () => {
      const previous = request.current;
      request.current = undefined;
      previous?.abort();
    };
  }, [url, showGitHub]);

  async function loadGitHub() {
    if (!showGitHub || !url || !ref || !fallback || githubLoading === url || current?.githubPr) return;
    request.current?.abort();
    const abort = new AbortController();
    request.current = abort;
    setGithubLoading(url);
    setGithubError(undefined);
    const timer = setTimeout(() => abort.abort(), 6000);
    try {
      const { title, details } = await fetchPublicPullRequest(ref, abort.signal);
      if (!abort.signal.aborted) setValue({ ...fallback, title, githubPr: details });
    } catch {
      if (request.current === abort) setGithubError(url);
    } finally {
      clearTimeout(timer);
      if (request.current === abort) setGithubLoading(undefined);
    }
  }

  return {
    restore, preview,
    stored: !enabled ? kept() : url && url === dismissed ? null : preview,
    loading: visible && (isPullRequest ? githubLoading === url : loading),
    dismiss: () => setDismissed(url),
    github: showGitHub && !current?.githubPr ? {
      load: loadGitHub, loading: githubLoading === url, failed: githubError === url,
    } : undefined,
  };
}

export function LinkPreview({ value, onClose, github }: {
  value: LinkMetadata;
  onClose?: () => void;
  github?: { load: () => void; loading: boolean; failed: boolean };
}) {
  const { resolved } = useServices();
  const [hidden, setHidden] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => { setHidden(false); setImageFailed(false); }, [value.url, value.image]);
  if (hidden) return null;
  const pr = githubPullRequest(value.url);
  if (!pr && isGitHubPullRequestLink(value.url)) return null;
  const details = pr ? value.githubPr : undefined;
  return <div className="social-link-preview" data-post-control>
    <a href={pr?.url ?? value.url} target="_blank" rel="noopener noreferrer">
      {!pr && value.image && !imageFailed && resolved.indexerUrl && <img loading="lazy" src={`${resolved.indexerUrl}/v1/link-preview/image?${new URLSearchParams({ url: value.image })}`} alt="" referrerPolicy="no-referrer" onError={() => setImageFailed(true)}/>}
      <div>
        <small>{pr ? `GitHub · ${pr.owner}/${pr.repo} #${pr.number}` : value.siteName}</small>
        <strong>{pr && !details && value.title === `${pr.owner}/${pr.repo} #${pr.number}` ? "Pull request" : value.title}</strong>
        {details && <span className="github-pr-stats">
          <span className={`github-pr-state github-pr-${details.state}`}>{details.state === "merged" ? "Merged" : details.state === "closed" ? "Closed" : "Open"}</span>
          {details.author && <span>@{details.author}</span>}
          {details.changedFiles !== undefined && <span>{details.changedFiles} {details.changedFiles === 1 ? "file" : "files"}</span>}
          {details.additions !== undefined && <span className="github-pr-additions" aria-label={`${details.additions} lines added`}>+{details.additions}</span>}
          {details.deletions !== undefined && <span className="github-pr-deletions" aria-label={`${details.deletions} lines removed`}>−{details.deletions}</span>}
        </span>}
        {details && !onClose && <small>Snapshot saved by the poster</small>}
        {!pr && value.description && <p>{value.description}</p>}
      </div>
    </a>
    <button type="button" className="icon-button" aria-label="Remove link preview" onClick={() => { setHidden(true); onClose?.(); }}><Icon name="close" size={16}/></button>
    {github && <div className="github-pr-load">
      <button type="button" className="btn btn-ghost" disabled={github.loading} onClick={github.load}>Load details from GitHub</button>
      {github.loading && <span role="status">Loading GitHub details…</span>}
      {github.failed && <span role="status">GitHub details unavailable. The link still works.</span>}
    </div>}
  </div>;
}

export function StoredLinkPreview({ raw, text, hasMedia = false }: { raw: unknown; text: string; hasMedia?: boolean }) {
  const value = hasMedia ? undefined : linkMetadata(raw, text);
  return value ? <LinkPreview value={value}/> : null;
}

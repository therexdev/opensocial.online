import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatContent } from "@osp/sdk";
import { Icon } from "../../components/Icon";
import { LinkPreview, StoredLinkPreview, useLinkPreview } from "../links/LinkPreview";
import { fetchPublicPullRequest, githubPullRequest, isGitHubPullRequestLink, pullRequestDetails, pullRequestTitle, type PullRequestDetails } from "../links/githubPullRequest";
import { linkCandidates } from "../links/linkCandidates";

type PullRequest = NonNullable<ReturnType<typeof githubPullRequest>>;
type Snapshot = NonNullable<ChatContent["linkPreview"]>;

// URL tokens split where another URL starts directly, minus closing punctuation.
function urlTokens(text: string) {
  const starts = Array.from(text.matchAll(/https?:\/\//gi), match => match.index);
  return starts.flatMap((start, index) => {
    const token = /^[^\s<>\]"']+/.exec(text.slice(start, starts[index + 1]))?.[0];
    return token ? [token.replace(/[),.!?:;*_~`]+$/, "")] : [];
  });
}

function chatPullRequest(text: string) {
  // The card uses the first supported PR in a Markdown destination or loose text, never
  // in a link label or code. The generic hook still scans raw text, so raw and parsed
  // PR-shaped URLs, including unsupported GitHub forms, both stay off that service.
  const links = linkCandidates(text).flatMap(({ url, loose }) => loose ? urlTokens(url) : [url]);
  const ref = links.map(url => githubPullRequest(url)).find(found => !!found);
  const suppressGeneric = !!ref || [...urlTokens(text), ...links]
    .some(url => !!githubPullRequest(url) || isGitHubPullRequestLink(url));
  return { ref, suppressGeneric };
}

function linkOnly(ref: PullRequest): Snapshot {
  return { url: ref.url, siteName: "GitHub", title: `${ref.owner}/${ref.repo} #${ref.number}`, description: "" };
}

function snapshotFor(ref: PullRequest, raw: ChatContent["linkPreview"]): Snapshot | undefined {
  if (raw?.url !== ref.url) return;
  const title = pullRequestTitle(raw.title);
  const details = pullRequestDetails(raw.githubPr);
  return details && title ? { ...linkOnly(ref), title, githubPr: details } : linkOnly(ref);
}

type Lookup = { url: string; controller: AbortController };
export function useChatLinkPreview(text: string, hasMedia: boolean) {
  const { ref, suppressGeneric } = useMemo(() => chatPullRequest(text), [text]);
  const generic = useLinkPreview(suppressGeneric ? "" : text, hasMedia);
  const [selected, setSelected] = useState<{ url: string; value: Snapshot | null }>();
  const [loading, setLoading] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const request = useRef<Lookup | undefined>(undefined);
  const same = selected?.url === ref?.url ? selected?.value : undefined;
  const preview = ref && !hasMedia && same !== null ? same ?? linkOnly(ref) : undefined;

  function cancelLookup() {
    const lookup = request.current;
    request.current = undefined;
    lookup?.controller.abort();
    setLoading(undefined);
    setFailed(undefined);
  }
  useEffect(() => () => {
    request.current?.controller.abort();
    request.current = undefined;
  }, []);
  useEffect(() => {
    if (hasMedia) cancelLookup();
  }, [hasMedia]);

  function restore(raw: ChatContent["linkPreview"], savedText: string) {
    const next = chatPullRequest(savedText);
    cancelLookup();
    const value = next.ref && (raw === null ? null : snapshotFor(next.ref, raw));
    setSelected(next.ref && value !== undefined ? { url: next.ref.url, value } : undefined);
    generic.restore(next.suppressGeneric ? undefined : raw, next.suppressGeneric ? "" : savedText);
  }

  function onTextChange(nextText: string) {
    if (chatPullRequest(nextText).ref?.url === ref?.url) return;
    cancelLookup();
    setSelected(undefined);
  }

  async function load() {
    if (!ref || !preview || preview.githubPr || request.current) return;
    // Only the sender's explicit action requests anonymous public GitHub details.
    const lookup = { url: ref.url, controller: new AbortController() };
    request.current = lookup;
    setLoading(ref.url);
    setFailed(undefined);
    const timer = setTimeout(() => lookup.controller.abort(), 6000);
    try {
      const { title, details } = await fetchPublicPullRequest(ref, lookup.controller.signal);
      if (request.current === lookup && !lookup.controller.signal.aborted) {
        setSelected({ url: lookup.url, value: { ...linkOnly(ref), title, githubPr: details } });
      }
    } catch {
      if (request.current === lookup) setFailed(lookup.url);
    } finally {
      clearTimeout(timer);
      if (request.current === lookup) {
        request.current = undefined;
        setLoading(undefined);
      }
    }
  }

  return {
    restore, onTextChange,
    stored: suppressGeneric ? same : generic.stored,
    preview: suppressGeneric ? preview : generic.preview,
    loading: !suppressGeneric && generic.loading,
    card: preview && ref ? {
      pullRequest: ref, value: preview,
      onClose: () => { cancelLookup(); setSelected({ url: ref.url, value: null }); },
      load: preview.githubPr ? undefined : load,
      loading: loading === ref.url, failed: failed === ref.url,
    } : undefined,
    dismiss: generic.dismiss,
  };
}

type CardProps = {
  pullRequest: PullRequest;
  value: Snapshot;
  onClose?: () => void;
  load?: () => void;
  loading?: boolean;
  failed?: boolean;
};
export function ChatPullRequestCard({ pullRequest: pr, value, onClose, load, loading, failed }: CardProps) {
  const details: PullRequestDetails | undefined = value.githubPr;
  return <div className="social-link-preview chat-pr-preview" data-post-control>
    <a href={pr.url} target="_blank" rel="noopener noreferrer">
      <div>
        <small>GitHub · {pr.owner}/{pr.repo} #{pr.number}</small>
        <strong>{details ? value.title : "Pull request"}</strong>
        {details && <small>{details.state === "merged" ? "Merged" : details.state === "closed" ? "Closed" : "Open"}
          {details.author && ` · @${details.author}`}
          {details.changedFiles !== undefined && ` · ${details.changedFiles} ${details.changedFiles === 1 ? "file" : "files"}`}
          {details.additions !== undefined && ` · +${details.additions}`}
          {details.deletions !== undefined && ` · −${details.deletions}`}
        </small>}
        {details && !onClose && <small>Shared snapshot</small>}
      </div>
    </a>
    {onClose && <button type="button" className="icon-button" aria-label="Remove link preview" onClick={onClose}><Icon name="close" size={16}/></button>}
    {load && <div className="chat-pr-lookup">
      <button type="button" className="btn btn-ghost" onClick={load} disabled={loading}>Load details from GitHub</button>
      {loading && <small role="status">Loading GitHub details…</small>}
      {failed && <small role="status">GitHub details unavailable. The link still works.</small>}
    </div>}
  </div>;
}

export function StoredChatLinkPreview({ raw, text, hasMedia }: {
  raw: ChatContent["linkPreview"]; text: string; hasMedia: boolean;
}) {
  if (hasMedia) return null;
  const { ref, suppressGeneric } = chatPullRequest(text);
  if (suppressGeneric) {
    const value = ref && snapshotFor(ref, raw);
    return value && ref ? <ChatPullRequestCard pullRequest={ref} value={value}/> : null;
  }
  return <StoredLinkPreview raw={raw} text={text}/>;
}

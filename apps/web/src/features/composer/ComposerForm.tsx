import { MediaEditor } from "./MediaEditor";
import { MediaSummary } from "./MediaSummary";
import { mediaForVisibility } from "./mediaVisibility";
import {useLinkPreview,LinkPreview} from "../links/LinkPreview";
import { QuotePreview } from "../feed/QuotePreview";
import { markdownText } from "../../util/markdownText";
import { ZoomableImage } from "../../components/ZoomableImage";
import { MediaCapture, readRecording, type CapturedMedia, type ClipKind } from "../media/MediaCapture";
import { ClipPlayer } from "../media/ClipPlayer";
import { uploadKind } from "./uploadSelection";
import { prepareClip, prepareVideoClip } from "../media/clipArchive";
import { uploadHostedRecording } from "../media/hostedRecording";
import { isClipLocation } from "@osp/sdk";
import { createVideoPoster } from "../media/videoPoster";
import { GroupPicker } from "./GroupPicker";
import { AccountPicker } from "../library/AccountPicker";
import { stagePhoto, prepareArchivedPhoto } from "./archivePhoto";
/** Text, audience and attachments, saved to the publishing queue with one action. */
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { AUDIENCE, LIMITS, POST_TEXT_MAX_CHARACTERS, voiceStorageUnits, validatePoll, PHOTO_MAX_BYTES, HOSTED_MEDIA_DEFAULT_MAX_BYTES, HOSTED_FILE_MAX_BYTES, MUSIC_MAX_BYTES, VOICE_MAX_BYTES, photoCost, requirePhotoLibrary } from "@osp/sdk";
import { usesExternalMedia } from "../../api/mediaStorage";
import { Button, Field, Notice } from "../../components/ui";
import { errorMessage } from "../../util/format";
import type { DraftRecord } from "../../vault/store";
import { newDraft } from "./drafts";
import { buildContent, estimateEnvelopeBytes, type MediaAttachment } from "./publish";
import { usePublish } from "./usePublish";
import { useCanAct } from "../session";
import { useVault } from "../../vault/context";
import { bytesOf } from "../../util/bytes";
import { Avatar, Icon } from "../../components/Icon";
import { useServices } from "../../api/services";
import { useVaultStore } from "../../vault/context";
import { preparePhotoWithPreview } from "./preparePhoto";
import { PhotoReadError } from "./preparePhoto";
import { MediaPhoto } from "../../components/MediaPhoto";
import { toBase64url } from "../../util/bytes";
import { RichPostEditor } from "./LazyRichPostEditor";

export interface ComposerFormProps {
  quote?: DraftRecord["quote"];
  onClose?: () => void;
  replyGuard?: { parentHash: string; friendsEpoch?: number };
  /** Existing draft to resume (keeps its attempt id). */
  draft?: DraftRecord;
  replyTo?: string;
  edit?: DraftRecord["edit"] & { text: string; audience: number; media?: MediaAttachment[]; linkPreview?: DraftRecord["linkPreview"] };
  initialMode?: "post" | ClipKind;
  initialFiles?: File[];
  initialText?: string;
  defaultAudience?: number;
  selectedAccounts?: string[];
  collectionId?: string;
  galleryOnly?: boolean;
  audienceLocked?: boolean;
  compact?: boolean;
  dockedReply?: boolean;
  onSubmitted?: (draft: DraftRecord) => void;
  onCancel?: () => void;
}

export function ComposerForm({ draft, quote: initialQuote, onClose, replyTo, replyGuard, edit, initialMode = "post", initialFiles, initialText = "", defaultAudience = AUDIENCE.EVERYONE, selectedAccounts = [], collectionId: fixedCollectionId, galleryOnly = false, audienceLocked = false, compact = false, dockedReply = false, onSubmitted, onCancel }: ComposerFormProps) {
  const account = useVault((s) => s.account) ?? "";
  const session = useVault(s => s.session), vault = useVaultStore();
  const { resolved, protocol, indexer } = useServices();
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | undefined>(undefined);
  const initialSelectionStarted = useRef(false);
  const recordMenu = useRef<HTMLDetailsElement>(null);
  const formattingId = useId();
  const [formattingVisible, setFormattingVisible] = useState(false);
  const [editingMedia, setEditingMedia] = useState(false);
  const previews = useRef(new Map<string,string>());
  const localSources = useRef(new Map<string,Blob>());
  const [uploadStatus,setUploadStatus] = useState("");
  const [fileReadFailed,setFileReadFailed] = useState(false);
  const can = useCanAct();
  const { start, ready } = usePublish();
  const [pollEnabled, setPollEnabled] = useState(!!draft?.poll);
  const [pollOptions, setPollOptions] = useState(draft?.poll?.options ?? ["", ""]);
  const [pollHours, setPollHours] = useState(24);
  const [text, setText] = useState(draft?.text ?? edit?.text ?? initialText);
  const [audience, setAudience] = useState<number>(draft?.audience ?? edit?.audience ?? defaultAudience);
  const [groupAudience, setGroupAudience] = useState(false);
  const [chosenGroup, setChosenGroup] = useState("");
  const collectionId = fixedCollectionId ?? draft?.collectionId ?? (groupAudience ? chosenGroup || undefined : undefined);
  const needsGroup = groupAudience && !collectionId;
  const [selected,setSelected] = useState(draft?.selectedAccounts ?? selectedAccounts);
  const [quote, setQuote] = useState(draft?.quote ?? initialQuote);
  const [alsoPost,setAlsoPost] = useState(!galleryOnly);
  const [media, setMedia] = useState<MediaAttachment[]>(draft?.media?.map(m => ({ ...m, contentHash: bytesOf(m.contentHash) })) ?? edit?.media ?? []);
  const encrypted = audience !== AUDIENCE.EVERYONE;
  const publicPreview = !encrypted && !groupAudience && !collectionId && !replyGuard && !draft?.replyGuard;
  const savedPreview = draft?.linkPreview !== undefined ? draft.linkPreview : edit?.linkPreview;
  // The saved preview belongs to the text it was saved with, which is the draft's when the draft carries one.
  const savedSource = draft?.linkPreview !== undefined ? draft.text : edit?.linkPreview !== undefined ? edit.text : undefined;
  const link = useLinkPreview(text, media.length > 0, savedPreview,
    { enabled: publicPreview && !pollEnabled, githubPr: true, initialText: savedSource });
  // Polls never carry a preview; the hook stays mounted so it resumes if the poll is switched off.
  const storedPreview = pollEnabled ? undefined : link.stored;
  const [recordingKind, setRecordingKind] = useState<ClipKind | undefined>(initialMode === "post" ? undefined : initialMode);
  const [capturing, setCapturing] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const sending = useRef(false);
  const editingPost = !!edit || !!draft?.edit;
  const [visibilityEditable, setVisibilityEditable] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => () => { uploadController.current?.abort(); for (const url of previews.current.values()) URL.revokeObjectURL(url); previews.current.clear(); localSources.current.clear(); },[session]);
  useEffect(() => { setAttaching(false); setUploadStatus(""); setEditingMedia(false); if (!session) { setMedia([]); setRecordingKind(undefined); } },[session]);

  useEffect(() => {
    if (draft) {
      setEditingMedia(false);
      setText(draft.text);
      setPollEnabled(!!draft.poll);
      setPollOptions(draft.poll?.options ?? ["", ""]);
      setAudience(draft.audience);
      setMedia(draft.media?.map(m => ({ ...m, contentHash: bytesOf(m.contentHash) })) ?? []);
    }
  }, [draft]);

  const maxAttachments = replyTo || editingPost && !edit?.mediaItems?.length && !draft?.edit?.mediaItems?.length || galleryOnly ? LIMITS.maxMediaRefs : LIMITS.maxCollectionItems;
  const bytes = useMemo(() => {
    try {
      return estimateEnvelopeBytes(buildContent({ text, media: media.length > 1 && !replyTo && !galleryOnly ? [] : media, linkPreview: storedPreview, createdAt: Date.now() }), encrypted);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }, [text, media, encrypted, storedPreview, replyTo, galleryOnly]);
  const hosted = !!protocol && usesExternalMedia(protocol);
  const photoUnits = hosted ? 0 : media.reduce((sum, m) => sum + (m.archiveBytes && m.url.startsWith("osp-photo://") ? photoCost(m.size) : 0) + (m.videoPoster?.archiveBytes ? photoCost(m.videoPoster.size) : 0), 0);
  const voiceUnits = hosted ? 0 : media.filter(m => m.archiveBytes && m.url.startsWith("osp-clip://") && m.mime.startsWith("audio/")).reduce((sum, m) => sum + voiceStorageUnits(m.size), 0);
  const videoUploads = media.filter(m => m.archiveBytes && m.url.startsWith("osp-clip://") && m.mime.startsWith("video/")).length;
  const tokenFree = resolved.deployment?.economy === "token-free";
  const currency = resolved.network === "mainnet" ? "KOIN" : "tKOIN";
  const remaining = pollEnabled ? 500 - text.length : hosted ? POST_TEXT_MAX_CHARACTERS - text.length : LIMITS.maxEnvelopeBytes - bytes;
  const tooLong = remaining < 0;

  const addUploads = async (files: File[], recording?: CapturedMedia) => {
    if (!can.ok || busy || !session || !protocol || !resolved.deployment || uploadController.current || !files.length) return;
    if (media.length + files.length > maxAttachments) { setError(`Choose at most ${maxAttachments - media.length} more attachments.`); return; }
    const controller = new AbortController(); uploadController.current = controller;
    const check = () => { if (controller.signal.aborted || vault.getState().session !== session) throw Error("Upload cancelled."); };
    setAttaching(true); setError(undefined); setFileReadFailed(false);
    try {
      // Validate every selection before starting a mixed-file upload.
      const kinds = files.map(uploadKind);
      if (galleryOnly && kinds.some(kind => kind !== "image")) throw Error("Choose images for your photo library.");
      for (let i = 0; i < files.length; i++) {
        check();
        const file = files[i]!, kind = kinds[i]!;
        setUploadStatus(`Preparing attachment ${i + 1} of ${files.length}…`);
        let item: MediaAttachment, preview: Blob;
        if (kind === "image") {
          await requirePhotoLibrary(protocol); check();
          const { bytes, thumbnail } = await preparePhotoWithPreview(file, controller.signal, (hosted ? HOSTED_MEDIA_DEFAULT_MAX_BYTES : PHOTO_MAX_BYTES) - (encrypted ? 16 : 0));
          check();
          item = prepareArchivedPhoto(bytes, protocol, encrypted);
          if (thumbnail) {
            const photo = prepareArchivedPhoto(thumbnail, protocol, encrypted);
            localSources.current.set(photo.url,new Blob([new Uint8Array(thumbnail)],{type:"image/jpeg"}));
            item.videoPoster = { ...photo, contentHash: toBase64url(photo.contentHash) };
          }
          preview = new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
        } else {
          const value = recording ?? await readRecording(file, controller.signal, kind, hosted ? HOSTED_FILE_MAX_BYTES : kind === "video" ? MUSIC_MAX_BYTES : VOICE_MAX_BYTES, hosted);
          check();
          if (hosted) item = await uploadHostedRecording(value, { client: protocol, signer: session.identity.signer, payment: resolved.payment }, session.identity.account, encrypted, check,
            (received, total) => setUploadStatus(received < total ? `Uploading attachment ${i + 1} of ${files.length} · ${Math.round(received / total * 100)}%` : "Finishing upload…"), controller.signal);
          else {
            const bytes = new Uint8Array(await value.file.arrayBuffer()); check();
            const source = { bytes, mime: value.mime, durationMs: value.durationMs };
            item = kind === "video" ? await prepareVideoClip(source, protocol, encrypted) : prepareClip(source, kind, protocol, encrypted);
          }
          check();
          if (kind === "video") {
            const poster = await createVideoPoster(value.file, controller.signal); check();
            if (poster) {
              const photo = prepareArchivedPhoto(poster, protocol, encrypted);
              localSources.current.set(photo.url,new Blob([new Uint8Array(poster)],{type:"image/jpeg"}));
              item.videoPoster = { ...photo, contentHash: toBase64url(photo.contentHash) };
            }
          }
          preview = value.file;
        }
        check();
        item.id = crypto.randomUUID().replaceAll("-", "");
        item.followParent = true;
        if (hosted) {
          const context = { client: protocol, signer: session.identity.signer, payment: resolved.payment };
          if (kind === "image") item = await stagePhoto(item, context, session.identity.account, check, controller.signal);
          if (item.videoPoster?.archiveBytes) {
            const staged = await stagePhoto({ ...item.videoPoster, contentHash: bytesOf(item.videoPoster.contentHash) }, context, session.identity.account, check, controller.signal);
            item.videoPoster = { ...staged, contentHash: toBase64url(staged.contentHash) };
          }
        }
        const previous = previews.current.get(item.url); if (previous) URL.revokeObjectURL(previous);
        previews.current.set(item.url, URL.createObjectURL(preview));
        localSources.current.set(item.url,preview);
        setMedia(items => [...items, item]);
      }
      if (recording) setRecordingKind(undefined);
    } catch (error) {
      if (!controller.signal.aborted && vault.getState().session === session) { setError(errorMessage(error)); setFileReadFailed(error instanceof PhotoReadError); }
    } finally {
      if (uploadController.current === controller) {
        uploadController.current = undefined;
        setAttaching(false); setUploadStatus("");
      }
    }
  };
  // Defer until after StrictMode's setup/cleanup probe so a selection uploads once.
  useEffect(() => {
    if (!initialFiles?.length || !can.ok || !session || !protocol || !resolved.deployment || initialSelectionStarted.current) return;
    const timer = window.setTimeout(() => { initialSelectionStarted.current = true; void addUploads(initialFiles); }, 0);
    return () => window.clearTimeout(timer);
  }, [initialFiles, can.ok, session, protocol, resolved.deployment]);

  const removeMedia = (index: number) => {
    const item = media[index], preview = item && previews.current.get(item.url);
    if (preview) { URL.revokeObjectURL(preview); previews.current.delete(item!.url); }
    if(item){localSources.current.delete(item.url);if(item.videoPoster)localSources.current.delete(item.videoPoster.url);}
    setMedia(list => list.filter((_,i) => i !== index));
    if (media.length === 1) setEditingMedia(false);
  };

  const prepare = async () => {
    if (sending.current || busy) return;
    setError(undefined);
    if (!can.ok) {
      setError(can.reason);
      return;
    }
    if (attaching || capturing || needsGroup || link.loading) return;
    if ((galleryOnly || text.trim().length === 0) && !media.length && !quote) {
      setError(galleryOnly ? "Add a photo first." : "Write something or upload a file first.");
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      const record: DraftRecord = draft
        ? { ...draft, text, audience, mediaUrls: media.map((m) => m.url), updatedAt: Date.now() }
        : newDraft(account, { text, audience, mediaUrls: media.map((m) => m.url), ...(replyTo && { replyTo }), ...(edit && { edit: { postId: edit.postId, previousVersion: edit.previousVersion, versionNumber: edit.versionNumber } }) });
      record.linkPreview = storedPreview;
      record.quote = quote;
      record.selectedAccounts = selected;
      record.replyGuard = draft?.replyGuard ?? replyGuard;
      record.collectionId = draft?.collectionId ?? collectionId;
      record.galleryOnly = draft?.galleryOnly ?? (edit ? galleryOnly : galleryOnly && !alsoPost);
      if (pollEnabled) {
        const poll = { question: text.trim(), options: pollOptions.map(o => o.trim()), closes_at: draft?.poll?.closes_at ?? String(Date.now() + pollHours * 3600000) };
        if (!markdownText(poll.question).trim()) throw Error("Write a poll question first.");
        const answers = poll.options.map(option => markdownText(option).normalize("NFC").trim().replace(/\s+/g," ").toLowerCase());
        if (answers.some(answer => !answer)) throw Error("Write text for each answer.");
        if (new Set(answers).size !== answers.length) throw Error("Each answer must read differently.");
        validatePoll(poll);
        record.poll = poll;
      } else delete record.poll;
      const accepted = await start({ draft: record, media });
      setText("");
      setPollEnabled(false);
      setPollOptions(["", ""]);
      setMedia([]);
      setRecordingKind(undefined);
      for (const url of previews.current.values()) URL.revokeObjectURL(url); previews.current.clear();localSources.current.clear();
      onSubmitted?.(accepted);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  useEffect(() => {
    let active = true; setVisibilityEditable(false);
    if (editingPost && protocol) void (async () => {
      try { const support = await protocol.reads.publications.get_library_version({}); if (active) setVisibilityEditable(support?.post_visibility_version === 1); } catch { /* Text editing stays available while the network upgrades. */ }
    })();
    return () => { active = false; };
  }, [editingPost, protocol]);

  const friendsExplanation =
    "Only your friends can read this. It is encrypted on your device with a key shared with your friends; people you add as friends later also receive that key, so they can read all your earlier friends-only posts. Removing or blocking a friend switches to a new key for your later posts but cannot take back copies they already have.";
  const everyoneExplanation = "Anyone on the network, including people without an account, can read this. It is stored in the clear.";
  const Body = dockedReply ? "div" : Fragment;
  const actions = <div className="composer-tools">
    <Button disabled={attaching || capturing || busy || needsGroup || !can.ok || media.length >= maxAttachments || !!edit?.mediaItems?.length || !!draft?.edit?.mediaItems?.length} onClick={() => fileInput.current?.click()}><Icon name="upload" size={18}/>Upload</Button>
    {!galleryOnly && !collectionId && !edit && !draft?.edit && !replyTo && <Button variant={pollEnabled ? "primary" : "default"} disabled={encrypted || busy || attaching || capturing || !!draft?.publication} aria-pressed={pollEnabled} onClick={() => setPollEnabled(v => !v)}><Icon name="poll" size={18}/>Poll</Button>}
    <Button className="composer-submit" type="submit" variant="primary" busy={busy} disabled={link.loading || attaching || capturing || needsGroup || !ready || !can.ok || tooLong || ((galleryOnly || text.trim().length === 0) && !media.length && !quote)}>{busy ? "Saving…" : editingPost ? "Save changes" : "Post"}</Button>
    {onCancel && <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}
  </div>;

  return (
    <form
      className={`composer ${compact ? "composer-compact" : ""}${dockedReply ? " composer-docked-reply" : ""}`.trim()}
      onSubmit={(e) => {
        e.preventDefault();
        void prepare();
      }}
    >
      <Body {...(dockedReply ? { className: "composer-reply-body" } : {})}>
      {onClose && <Button variant="ghost" className="composer-close" aria-label="Close composer" disabled={busy} onClick={onClose}><Icon name="close"/></Button>}
      <div className="composer-identity"><Avatar account={account}/><div className="composer-identity-controls"><div className="composer-author-row"><strong>You</strong><Field label="Who can read it">{id => <select id={id} value={groupAudience || collectionId ? "group" : audience} disabled={audienceLocked || !!fixedCollectionId || !!draft?.collectionId || !!draft?.publication?.operations || draft?.state === "unknown" || draft?.state === "submitting" || pollEnabled || editingPost && !visibilityEditable || attaching || capturing || busy || !editingPost && media.length > 0} onChange={event => {
        const group = event.target.value === "group";
        setGroupAudience(group);
        setAudience(group ? AUDIENCE.CUSTOM : Number(event.target.value));
      }}>
        <option value={AUDIENCE.EVERYONE}>Public</option><option value={AUDIENCE.FRIENDS}>Private · friends</option><option value={AUDIENCE.CUSTOM}>Private · selected people</option>
        {(collectionId || (!galleryOnly && !replyTo && !edit && !draft?.edit)) && <option value="group">Space</option>}
      </select>}</Field></div>
      <div className="composer-modes">
        {!galleryOnly && !edit && !draft?.edit && <details ref={recordMenu} className="composer-record-menu" onKeyDown={event => { if (event.key === "Escape" && recordMenu.current) { recordMenu.current.open = false; recordMenu.current.querySelector("summary")?.focus(); } }}>
          <summary className="btn btn-ghost" aria-label="Record audio or video"><Icon name="mic" size={17}/>Record<Icon name="chevron" size={14}/></summary>
          <div className="composer-record-options" role="group" aria-label="Recording options">
            {(["voice", "video"] as ClipKind[]).map(kind => <Button key={kind} variant="ghost" disabled={attaching || capturing || busy || needsGroup || !can.ok || media.length >= maxAttachments} onClick={() => { setRecordingKind(kind); setError(undefined); if (recordMenu.current) recordMenu.current.open = false; }}><Icon name={kind === "voice" ? "mic" : "camera"} size={18}/>{kind === "voice" ? "Audio" : "Video"}</Button>)}
          </div>
        </details>}
        <Button variant="ghost" className="composer-format-toggle" aria-label="Formatting options" title="Formatting options" aria-expanded={formattingVisible} aria-controls={formattingId} onClick={() => setFormattingVisible(value => !value)}><Icon name="chevron" size={18}/></Button>
      </div>
      </div></div>
      {groupAudience && !fixedCollectionId && !draft?.collectionId && <GroupPicker value={chosenGroup} onChange={setChosenGroup} disabled={attaching || busy || capturing || media.length > 0}/>}
      {audience === AUDIENCE.CUSTOM && !groupAudience && !audienceLocked && !replyGuard && !draft?.replyGuard && !collectionId && !draft?.collectionId && <AccountPicker value={selected} onChange={setSelected} disabled={busy || !!draft?.publication}/>}
      {collectionId && <p className="hint">Only current space members receive this post. Membership is checked again before publishing.</p>}
      {galleryOnly && !edit && <label className="gallery-also-post"><input type="checkbox" checked={alsoPost} onChange={e=>setAlsoPost(e.target.checked)}/>Also share as a post</label>}
      {media.length > 0 && !editingPost && <p className="hint">Remove attachments before changing who can see this post.</p>}
      {editingPost && !audienceLocked && !visibilityEditable && <p className="hint">Changing Public or Private needs the post visibility network upgrade.</p>}
      {editingPost && !audienceLocked && visibilityEditable && <p className="hint">Visibility changes apply to the current version. Attachments are prepared for its new audience. Earlier public versions and saved copies cannot be taken back.</p>}
      {recordingKind && <div className="clip-compose">
        <div className="row row-between"><strong>{recordingKind === "video" ? "Record video" : "Record audio"}</strong><Button variant="ghost" disabled={attaching || capturing} aria-label="Close recording" onClick={() => setRecordingKind(undefined)}><Icon name="close" size={18}/></Button></div>
        <MediaCapture key={`${account}:${session ? "open" : "locked"}:${recordingKind}`} kind={recordingKind} hosted={hosted} recordingOnly onChange={value => { if (value) void addUploads([value.file], value); }} onBusyChange={setCapturing} disabled={!can.ok || needsGroup || attaching || busy}/>
      </div>}
      <div className="composer-content">
      <Field label={dockedReply ? <span className="visually-hidden">Your reply</span> : pollEnabled ? "Your poll question" : edit ? "Edit your post" : replyTo ? "Your reply" : <span className="visually-hidden">Write a post</span>} hint={dockedReply && !tooLong ? undefined : hosted || pollEnabled ? tooLong ? `${(-remaining).toLocaleString()} characters over the limit` : `${remaining.toLocaleString()} characters left` : tooLong ? `${-remaining} bytes over the limit` : `${remaining} bytes left`}>
        {id => <RichPostEditor id={id} account={account} value={text} onValueChange={setText}
          maxLength={pollEnabled ? 500 : hosted ? POST_TEXT_MAX_CHARACTERS : LIMITS.maxEnvelopeBytes} invalid={tooLong}
          label={pollEnabled ? "Your poll question" : edit ? "Edit your post" : replyTo ? "Your reply" : "Write a post"}
          placeholder={pollEnabled ? "Ask a question…" : replyTo ? "Write a reply…" : "Write a post…"}
          media={media.map((m,i) => ({ id: m.id ?? String(i), label: `Media ${i + 1}`, mime: m.mime, preview: previews.current.get(m.url) }))} compact={dockedReply} formattingVisible={formattingVisible} formattingId={formattingId} required={!galleryOnly && !media.length && !quote}/>}
      </Field>
      </div>
      <details className="composer-privacy"><summary><Icon name={encrypted ? "lock" : "globe"} size={16}/>{encrypted ? collectionId || groupAudience ? "Only space members can read this post." : audience === AUDIENCE.CUSTOM ? "Only selected people can read this post." : "Only your friends can read this post." : "Anyone can read this post."}</summary><p>{audience === AUDIENCE.CUSTOM ? "Encrypted for selected accounts. Removing access creates a new version; earlier copies and keys cannot be taken back." : encrypted ? friendsExplanation : everyoneExplanation}</p></details>
      <MediaSummary media={media} previews={previews.current} disabled={busy} onEdit={() => setEditingMedia(true)}/>
      {!dockedReply && actions}
      {quote && <div className="composer-quote"><QuotePreview quote={quote}/>{!edit && !draft?.edit && <Button variant="ghost" onClick={() => setQuote(undefined)}><Icon name="close" size={16}/>Remove shared post</Button>}</div>}
      {link.loading&&!link.preview&&<div className="link-preview-loading" role="status">Loading link preview…<Button variant="ghost" aria-label="Remove link preview" onClick={link.dismiss}><Icon name="close" size={16}/></Button></div>}
      {link.preview&&<LinkPreview value={link.preview} onClose={link.dismiss} github={link.github}/>}
      {pollEnabled && <fieldset className="poll-editor"><legend>Poll answers</legend>
        <p className="hint">Use the post text as your question. Answers are public. Answering adds participation, not an upvote. The question and answers cannot be edited after publishing.</p>
        {pollOptions.map((option, i) => <div className="row" key={i}><Field label={`Answer ${i + 1}`}>{id => <RichPostEditor id={id} account={account} value={option} maxLength={120} compact formattingVisible={formattingVisible} label={`Answer ${i + 1}`} placeholder="Write an answer…" required onValueChange={value => setPollOptions(items => items.map((v,j) => j === i ? value : v))}/>}</Field>
          <Button variant="ghost" disabled={pollOptions.length <= 2} onClick={() => setPollOptions(items => items.filter((_, j) => j !== i))}>Remove answer {i + 1}</Button></div>)}
        <Button disabled={pollOptions.length >= 8} onClick={() => setPollOptions(items => [...items, ""])}>Add answer</Button>
        <Field label="Poll duration">{id => <select id={id} value={pollHours} disabled={!!draft?.poll} onChange={e => setPollHours(Number(e.target.value))}><option value={1}>1 hour</option><option value={24}>1 day</option><option value={72}>3 days</option><option value={168}>7 days</option></select>}</Field>
      </fieldset>}
      <div className={fileReadFailed || uploadStatus ? "photo-tools" : undefined}>

        <input ref={fileInput} className="visually-hidden" tabIndex={-1} type="file" accept={galleryOnly ? "image/*" : "image/*,video/*,audio/*"} multiple aria-label="Choose post attachments" disabled={attaching || capturing || busy || !can.ok} onChange={e => { const input = e.currentTarget; const files = Array.from(input.files ?? []); input.value = ""; void addUploads(files); }}/>
        {fileReadFailed && <Button variant="ghost" disabled={attaching || !can.ok} onClick={() => fileInput.current?.click()}>Choose from files</Button>}
        {uploadStatus && <span role="status">{uploadStatus}</span>}
        {attaching && uploadStatus && <Button variant="ghost" onClick={() => { uploadController.current?.abort(); uploadController.current = undefined; setAttaching(false); setUploadStatus(""); }}>Cancel upload</Button>}

      </div>
      {editingMedia && media.length > 0 && <MediaEditor media={media} previews={previews.current} disabled={busy || attaching} parentAudience={audience} parentSelected={selected} space={!!collectionId}
        onChange={setMedia} onRemove={removeMedia} onClose={() => setEditingMedia(false)} onVisibility={async (index, next) => {
          if (!protocol || !session) return;
          const original = media[index]!;
          const targetAudience = next.followParent === false ? next.audience ?? audience : audience;
          setAttaching(true);setUploadStatus("Preparing media for its new audience…");
          try {
            const converted = (await mediaForVisibility([original], targetAudience !== AUDIENCE.EVERYONE,
              { client: protocol, signer: session.identity.signer, payment: resolved.payment }, indexer, account, () => {}, localSources.current))[0]!;
            let item: MediaAttachment = { ...original, ...converted, ...next, id: original.id };
            if (hosted) item = await stagePhoto(item, { client: protocol, signer: session.identity.signer, payment: resolved.payment }, account, () => {});
            const source=localSources.current.get(original.url);if(source)localSources.current.set(item.url,source);
            if(original.videoPoster&&item.videoPoster){const posterSource=localSources.current.get(original.videoPoster.url);if(posterSource)localSources.current.set(item.videoPoster.url,posterSource);}
            const preview = previews.current.get(original.url); if (preview && item.url !== original.url) { previews.current.delete(original.url); previews.current.set(item.url,preview); }
            setMedia(list => list.map((m,i) => i === index ? item : m));
          } catch (cause) { setError(errorMessage(cause)); } finally { setAttaching(false); setUploadStatus(""); }
        }}/>}
      {!tokenFree && <p className="hint">Publishing uses 1 usage unit.{videoUploads > 0 && ` Video upload fee: ${videoUploads * 100} ${currency}.`}{voiceUnits > 0 && ` Voice storage: ${voiceUnits} usage units.`}{photoUnits > 0 && ` Photo storage: ${photoUnits} usage units.`}</p>}
      {error && <Notice kind="error">{error}</Notice>}
      {!can.ok && <Notice kind="warning">{can.reason}</Notice>}
      </Body>
      {dockedReply && actions}
    </form>
  );
}

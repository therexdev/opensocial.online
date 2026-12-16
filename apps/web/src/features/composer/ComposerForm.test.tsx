import type { Editor } from "@tiptap/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AUDIENCE, encryptContent, newEpochKey, toBase64url } from "@osp/sdk";
import type { DraftRecord } from "../../vault/store";
import type { PublishRequest } from "./usePublish";
import { ComposerForm } from "./ComposerForm";
import { loadRichPostEditor } from "./LazyRichPostEditor";
import { MemoryRouter } from "react-router-dom";
import { Signer } from "@osp/sdk";
import { encodeMention } from "../../util/mentions";

import { HARBINGER_CHAIN_ID } from "../../testing/fixtures";
const transport = vi.hoisted(() => ({ start: vi.fn(), group: vi.fn(), collections: vi.fn(), session: vi.fn(), hosted: false, visibility: 0 }));
vi.mock("../../api/mediaStorage", async original => ({ ...await original<typeof import("../../api/mediaStorage")>(), usesExternalMedia: () => transport.hosted }));
vi.mock("./usePublish", () => ({ usePublish: () => ({ ...transport, ready: true }) }));
vi.mock("../session", () => ({ useCanAct: () => ({ ok: true }), useSession: transport.session }));
vi.mock("../../vault/context", () => ({
  useVault: (selector: (state: { account: string }) => unknown) => selector({ account: "saved-test-account" }),
  useVaultStore: () => ({ getState: () => ({ account: "saved-test-account" }) }),
}));
vi.mock("../../api/services", () => {
  const services = { resolved: { sponsorUrls: [] }, indexer: { configured: false, collections: transport.collections, post: async () => undefined },
    protocol: { get chainId() { return HARBINGER_CHAIN_ID; }, reads: { publications: { get_collection: transport.group, get_library_version: async () => ({ post_visibility_version: transport.visibility }) } } } };
  return { useServices: () => services, useOptionalServices: () => undefined };
});

let root: Root;
let container: HTMLDivElement;
// These cases exercise composing and publishing once the deferred editor is ready.
beforeAll(async () => { await loadRichPostEditor(); });
const dialogMethods = {
  showModal: Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal"),
  close: Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close"),
};

beforeEach(() => {
  transport.hosted = false;
  transport.visibility = 0;
  transport.start.mockReset();
  // jsdom lacks the native dialog methods; keep native close/cancel event behavior.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); } },
  });
});

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  container?.remove();
  vi.restoreAllMocks();
  for (const [name, descriptor] of Object.entries(dialogMethods)) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
  }
});

type RichInput = HTMLElement & { editor: Editor };
const richInput = () => container.querySelector<RichInput>('.tiptap')!;
const setPostText = (element: RichInput, text: string) => element.editor.commands.setContent(text, { contentType: "markdown" });
async function render(audience: number) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const onSubmitted = vi.fn();
  await act(async () => { root.render(<ComposerForm defaultAudience={audience} onSubmitted={onSubmitted} />); });
  const textarea = richInput();
  await act(async () => {
    setPostText(textarea, "A post to test publishing");
  });
  await click("Post");
  return { textarea, onSubmitted };
}

function button(label: string): HTMLButtonElement {
  const element = [...container.querySelectorAll("button")].find((node) => node.textContent === label);
  expect(element).toBeDefined();
  return element!;
}

async function click(label: string) {
  await act(async () => { button(label).click(); });
}

describe("ComposerForm direct publishing", () => {
  it("publishes a docked reply to the exact parent while keeping actions outside its scrolling body", async () => {
    transport.hosted = true;
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
    transport.start.mockImplementation(async (request: PublishRequest) => request.draft);
    const onSubmitted = vi.fn();
    await act(async () => root.render(<ComposerForm replyTo="nested-comment" defaultAudience={AUDIENCE.CUSTOM} selectedAccounts={["reader"]}
      audienceLocked dockedReply replyGuard={{ parentHash: "private-parent-version" }} onSubmitted={onSubmitted} onCancel={() => {}}/>));
    const form = container.querySelector("form")!;
    expect(form.classList.contains("composer-docked-reply")).toBe(true);
    expect(form.querySelector(".composer-reply-body .composer-tools")).toBeNull();
    expect(form.querySelector(":scope > .composer-tools .composer-submit")).not.toBeNull();
    expect(container.textContent).not.toContain("100,000 characters left");
    expect(container.querySelector<HTMLSelectElement>("select")!.disabled).toBe(true);
    await act(async () => setPostText(richInput(), "Reply within the same conversation"));
    await click("Post");
    expect(transport.start.mock.calls[0]![0].draft).toMatchObject({ replyTo: "nested-comment", audience: AUDIENCE.CUSTOM,
      selectedAccounts: ["reader"], replyGuard: { parentHash: "private-parent-version" }, text: "Reply within the same conversation" });
    expect(onSubmitted).toHaveBeenCalledOnce();
  });
  it("opens a shared chat message as editable text and publishes only after Post is selected", async () => {
    transport.hosted = true;
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
    const text = "A chat message\n\nPosted in Builders Chat.";
    transport.start.mockImplementation(async (request: PublishRequest) => request.draft);
    await act(async () => root.render(<ComposerForm initialText={text}/>));
    expect(richInput().textContent).toContain("A chat message");
    expect(richInput().textContent).toContain("Posted in Builders Chat.");
    expect(transport.start).not.toHaveBeenCalled();
    await act(async () => setPostText(richInput(), `My comment\n\n${text}`));
    await click("Post");
    expect(transport.start.mock.calls[0]![0].draft.text).toBe(`My comment\n\n${text}`);
  });
  it("accepts a full short story in a hosted post and keeps all its text through direct publishing", async () => {
    transport.hosted = true;
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
    const text = "A full story, with paragraphs.\n\n".repeat(2000);
    const draft = { id: "story", attemptId: "00".repeat(16), account: "saved-test-account", state: "draft", text, audience: AUDIENCE.EVERYONE, mediaUrls: [], createdAt: Date.now(), updatedAt: Date.now() } as DraftRecord;
    transport.start.mockImplementation(async (r: PublishRequest) => r.draft);
    await act(async () => root.render(<ComposerForm draft={draft}/>));
    const textarea = richInput();
    expect(textarea.getAttribute("data-max-characters")).toBe("100000"); expect(textarea.textContent!.length).toBeGreaterThan(50000);
    expect(container.textContent).toContain("characters left");
    expect(button("Post").disabled).toBe(false);
    await click("Post");
    expect(transport.start.mock.calls[0]![0].draft.text).toBe(text);
  });
  it.each([[AUDIENCE.EVERYONE, "Everyone"], [AUDIENCE.FRIENDS, "Friends"]] as const)("publishes to %s exactly once after local saving, without waiting for network confirmation", async (audience, label) => {
    let finish!: (value: DraftRecord) => void;
    transport.start.mockImplementation(() => new Promise<DraftRecord>((resolve) => { finish = resolve; }));
    const { textarea, onSubmitted } = await render(audience);
    expect(transport.start).toHaveBeenCalledTimes(1);
    expect(transport.start.mock.calls[0]![0].draft.audience).toBe(audience);
    expect(button("Saving…").disabled).toBe(true);
    expect(container.querySelector("dialog")).toBeNull();
    await click("Saving…");
    expect(transport.start).toHaveBeenCalledTimes(1);
    await act(async () => { finish(transport.start.mock.calls[0]![0].draft); });
    expect(onSubmitted).toHaveBeenCalledWith(transport.start.mock.calls[0]![0].draft);
    expect(textarea.editor.getText()).toBe("");
    expect(container.querySelector("dialog")).toBeNull();
    expect(container.querySelector("form form")).toBeNull();
  });

  it.each([[AUDIENCE.EVERYONE, "Everyone"], [AUDIENCE.FRIENDS, "Friends"]] as const)("shows a failed local save to %s and preserves the post text", async (audience, label) => {
    transport.start.mockRejectedValue(new Error("Device storage unavailable"));
    const { textarea, onSubmitted } = await render(audience);
    expect(transport.start).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[role='alert']")?.textContent).toContain("Device storage unavailable");
    expect(textarea.editor.getText()).toBe("A post to test publishing");
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(container.querySelector("dialog")).toBeNull();
  });

  it("does not open a posting confirmation", async () => {
    transport.start.mockImplementation(async (r: PublishRequest) => r.draft);
    await render(AUDIENCE.EVERYONE);
    expect(transport.start).toHaveBeenCalledTimes(1);
    expect(container.querySelector("dialog")).toBeNull();
  });
});


it("preserves the poll definition through direct publishing and background publishing", async () => {
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  const poll = { question: "Which choice?", options: ["First", "Second"], closes_at: String(Date.now() + 3600000) };
  const draft = { id: "poll", attemptId: "00".repeat(16), account: "saved-test-account", state: "draft", text: poll.question, audience: AUDIENCE.EVERYONE, mediaUrls: [], createdAt: Date.now(), updatedAt: Date.now(), poll } as DraftRecord;
  transport.start.mockImplementation(async (r: PublishRequest) => r.draft);
  await act(async () => root.render(<ComposerForm draft={draft}/>));
  expect(container.textContent).toContain("Poll answers");
  await click("Post");
  expect(container.querySelector("dialog")).toBeNull();
  expect(transport.start.mock.calls[0]![0].draft.poll).toEqual(poll);
});

it.each([AUDIENCE.EVERYONE, AUDIENCE.FRIENDS])("preserves a saved mention target when publishing audience %s", async audience => {
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  const target = Signer.fromSeed("composer-mention-target").getAddress();
  const text = `Hello ${encodeMention("Alex Kim", target)}!`;
  const draft = { id: "mention", attemptId: "00".repeat(16), account: "saved-test-account", state: "draft", text, audience, mediaUrls: [], createdAt: Date.now(), updatedAt: Date.now() } as DraftRecord;
  transport.start.mockImplementation(async (r: PublishRequest) => r.draft);
  await act(async () => root.render(<MemoryRouter><ComposerForm draft={draft}/></MemoryRouter>));
  expect(richInput().textContent).toBe("Hello @Alex Kim!");
  await click("Post");
  expect(container.querySelector("dialog")).toBeNull();
  expect(transport.start.mock.calls[0]![0].draft.text).toBe(text);
});

it("puts the poll button below the framed content box and omits the removed prompts", async () => {
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><ComposerForm/></MemoryRouter>));
  expect(container.textContent).not.toContain("What's on your mind?");
  expect(container.textContent).not.toContain("Type @ followed by a name or address to tag someone.");
  const content = container.querySelector(".composer-content")!, tools = container.querySelector(".composer-tools")!;
  expect(content.querySelector("[contenteditable=true]")).toBeTruthy();
  const privacy = container.querySelector(".composer-privacy")!;
  expect(content.compareDocumentPosition(privacy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(privacy.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(tools.querySelector("button[type=submit]")?.textContent).toBe("Post");
  expect(content.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(tools.textContent).toContain("Upload"); expect(tools.textContent).toContain("Poll");
  await click("Poll"); expect(container.querySelector(".poll-editor")).toBeTruthy();
});

it("offers one upload picker for images, video and audio without format tabs", async () => {
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  await act(async () => root.render(<ComposerForm/>));
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Choose post attachments"]')!;
  const chooseFile = vi.spyOn(input, "click");
  await click("Upload");
  expect(chooseFile).toHaveBeenCalledOnce();
  expect(input.accept).toBe("image/*,video/*,audio/*");
  expect(input.multiple).toBe(true);
  expect(richInput()?.getAttribute("spellcheck")).toBe("true");
  expect(container.querySelector('[aria-label="Post format"]')).toBeNull();
  expect(container.querySelector("dialog[open]")).toBeNull();
  expect(transport.start).not.toHaveBeenCalled();
});

it("reveals formatting above the editor and offers audio/video through Record", async () => {
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  await act(async () => root.render(<ComposerForm/>));
  const toolbar = container.querySelector<HTMLElement>('[aria-label="Post formatting"]')!;
  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Formatting options"]')!;
  expect(toolbar.hidden).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await act(async () => toggle.click());
  expect(toolbar.hidden).toBe(false);
  expect(toggle.getAttribute("aria-controls")).toBe(toolbar.id);
  expect(toolbar.compareDocumentPosition(richInput()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => toggle.click());
  expect(toolbar.hidden).toBe(true);
  await click("Audio");
  expect(container.querySelector('[aria-label="Voice attachment"]')).toBeTruthy();
  expect(container.textContent).not.toContain("Choose audio");
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close recording"]')!.click());
  await click("Video");
  expect(container.querySelector('[aria-label="Video attachment"]')).toBeTruthy();
  expect(container.textContent).not.toContain("Choose video");
});

it("selects a verified group from the regular composer and queues the post to that group", async () => {
  const owner = Signer.fromSeed("group-owner").getAddress();
  const groupId = newEpochKey(), epochKey = newEpochKey();
  const group = toBase64url(groupId);
  const groupContent = encryptContent({
    content: { version: 1, mime: "application/vnd.osp.collection+json", text: JSON.stringify({ name: "Film club" }) },
    epochKey,
    aad: { chainId: HARBINGER_CHAIN_ID, author: owner, audience: AUDIENCE.CUSTOM, audienceId: groupId, postId: groupId, epoch: 1, versionNumber: 2 },
  });
  transport.session.mockReturnValue({ identity: { account: "saved-test-account" }, keys: { resolveTrusted: async () => ({entry: {key: epochKey}}) } });
  transport.collections.mockResolvedValue({ items: [{ id: group }] });
  transport.group.mockResolvedValue({ value: { owner, kind: 2, closed: false, members: ["saved-test-account"], revision: 1, audience: AUDIENCE.CUSTOM, envelope: groupContent.bytes } });
  transport.start.mockImplementation(async (r: PublishRequest) => r.draft);
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><ComposerForm/></MemoryRouter>));
  const audience = container.querySelector("select")!;
  await act(async () => { audience.value = "group"; audience.dispatchEvent(new Event("change", { bubbles: true })); });
  const groupSelect = [...container.querySelectorAll("select")].find(select => [...select.options].some(o => o.text === "Film club"));
  expect(groupSelect).toBeDefined();
  const text = richInput();
  await act(async () => {
    setPostText(text, "See you tonight");
  });
  expect(button("Post").disabled).toBe(true);
  await act(async () => { groupSelect!.value = group; groupSelect!.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("Post");
  expect(transport.start.mock.calls[0]![0].draft).toMatchObject({ collectionId: group, audience: AUDIENCE.CUSTOM, text: "See you tonight" });
});

it("opens hosted photo files directly without asking for a chain size budget", async () => {
  transport.hosted = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  await act(async () => root.render(<ComposerForm/>));
  const chooseFile = vi.spyOn(container.querySelector<HTMLInputElement>('input[aria-label="Choose post attachments"]')!, "click");
  await click("Upload");
  expect(chooseFile).toHaveBeenCalledOnce();
  expect(container.textContent).not.toContain("Photo size budget");
});

it("formats the poll question and answer visually and publishes their Markdown intact", async () => {
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  const poll = { question: "Choose?", options: ["First", "Second"], closes_at: String(Date.now()+3600000) };
  const draft = { id: "formatted-poll", attemptId: "00".repeat(16), account: "saved-test-account", state: "draft", text: poll.question, audience: AUDIENCE.EVERYONE, mediaUrls: [], createdAt: Date.now(), updatedAt: Date.now(), poll } as DraftRecord;
  transport.start.mockImplementation(async (r: PublishRequest) => r.draft);
  await act(async () => root.render(<ComposerForm draft={draft}/>));
  const question = container.querySelector<RichInput>('[role="textbox"][aria-label="Your poll question"]')!;
  const first = container.querySelector<RichInput>('[role="textbox"][aria-label="Answer 1"]')!;
  await act(async () => { question.editor.commands.selectAll(); question.editor.commands.toggleBold(); first.editor.commands.selectAll(); first.editor.commands.toggleItalic(); });
  expect(question.querySelector("strong")?.textContent).toBe("Choose?");
  expect(first.querySelector("em")?.textContent).toBe("First");
  await click("Post");
  expect(container.querySelector("dialog")).toBeNull();
  expect(transport.start.mock.calls[0]![0].draft.poll).toEqual({ ...poll, question: "**Choose?**", options: ["*First*", "Second"] });
});

it("publishes a quote without requiring commentary and preserves the reference in the saved draft", async () => {
  transport.hosted=true;
  const quote={postId:toBase64url(new Uint8Array(32).fill(65)),version:toBase64url(new Uint8Array(32).fill(66))};
  container=document.createElement('div'); document.body.appendChild(container);root=createRoot(container);
  transport.start.mockImplementation(async (r:PublishRequest)=>r.draft);
  const onClose=vi.fn();
  await act(async()=>root.render(<MemoryRouter><ComposerForm quote={quote} onClose={onClose}/></MemoryRouter>));
  expect(button('Post').disabled).toBe(false);
  expect(container.querySelector('.composer-author-row strong')?.textContent).toBe('You');
  expect(container.querySelector('.composer-author-row select')).toBeTruthy();expect(container.querySelector('.composer-identity .composer-modes')).toBeTruthy();
  expect(container.textContent).not.toContain('Add media by URL');
  await click('Post');
  expect(transport.start.mock.calls[0]![0].draft.quote).toEqual(quote);
  expect(transport.start.mock.calls[0]![0].draft.text).toBe('');
  await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Close composer"]')!.click());expect(onClose).toHaveBeenCalledOnce();
});

it.each([AUDIENCE.EVERYONE, AUDIENCE.FRIENDS])("saves a visibility change from audience %s directly on the existing post", async original => {
  transport.visibility = 1; transport.start.mockImplementation(async (request: PublishRequest) => request.draft);
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  const edit = { postId: toBase64url(new Uint8Array(32).fill(5)), previousVersion: toBase64url(new Uint8Array(32).fill(6)), versionNumber: 2, text: "Change my readers", audience: original };
  await act(async () => root.render(<ComposerForm edit={edit}/>));
  const audience = container.querySelector("select")!; expect(audience.disabled).toBe(false);
  const next = original === AUDIENCE.EVERYONE ? AUDIENCE.FRIENDS : AUDIENCE.EVERYONE;
  await act(async () => { audience.value = String(next); audience.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("Save changes");
  expect(transport.start.mock.calls[0]![0].draft).toMatchObject({ audience: next, edit: { postId: edit.postId, previousVersion: edit.previousVersion, versionNumber: 2 } });
  expect(container.querySelector("dialog")).toBeNull();
});

describe("link previews in the composer", () => {
  const pr = "https://github.com/example/repo/pull/42";
  const saved = { url: "https://example.com/article", title: "A title", description: "Some information", siteName: "Example" };
  const savedText = "Read https://example.com/article now";
  const baseDraft = (over: Partial<DraftRecord>) => ({ id: "preview", attemptId: "00".repeat(16), account: "saved-test-account", state: "draft", text: "", audience: AUDIENCE.EVERYONE, mediaUrls: [], createdAt: Date.now(), updatedAt: Date.now(), ...over }) as DraftRecord;
  const mount = async (element: ReactElement) => {
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
    transport.start.mockImplementation(async (r: PublishRequest) => r.draft);
    await act(async () => root.render(<MemoryRouter>{element}</MemoryRouter>));
  };
  const sent = () => transport.start.mock.calls[0]![0].draft as DraftRecord;

  it("suppresses previews for polls, saves none, and resumes when the poll is switched off", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const poll = { question: pr, options: ["First", "Second"], closes_at: String(Date.now() + 3600000) };
    await mount(<ComposerForm draft={baseDraft({ text: pr, poll })}/>);
    expect(container.querySelector(".social-link-preview, .github-pr-load, .link-preview-loading")).toBeNull();
    await click("Post");
    expect(sent().poll).toEqual(poll);
    expect(sent().linkPreview).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
    transport.start.mockClear();
    await act(async () => { root.unmount(); });
    container.remove();
    await mount(<ComposerForm draft={baseDraft({ text: pr, poll })}/>);
    await click("Poll");
    const previewLink = `.social-link-preview a[href='${pr}']`;
    expect(container.querySelector(previewLink)).not.toBeNull();
    await click("Poll");
    expect(container.querySelector(".social-link-preview, .github-pr-load, .link-preview-loading")).toBeNull();
    // The editor's ordinary link is separate from the suppressed preview card.
    expect(container.querySelector(`.tiptap a[href='${pr}']`)).not.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps a saved private preview only while the original link is unchanged, and keeps a saved null", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const edit = { postId: toBase64url(new Uint8Array(32).fill(5)), previousVersion: toBase64url(new Uint8Array(32).fill(6)), versionNumber: 2, text: savedText, audience: AUDIENCE.FRIENDS };
    await mount(<ComposerForm edit={{ ...edit, linkPreview: saved }}/>);
    expect(container.querySelector("img, .link-preview-loading")).toBeNull();
    await click("Save changes");
    expect(sent().linkPreview).toEqual(saved);
    transport.start.mockClear();
    await act(async () => { root.unmount(); }); container.remove();
    await mount(<ComposerForm edit={{ ...edit, linkPreview: null }}/>);
    await click("Save changes");
    expect(sent().linkPreview).toBeNull();
    transport.start.mockClear();
    await act(async () => { root.unmount(); }); container.remove();
    await mount(<ComposerForm edit={{ ...edit, linkPreview: saved }}/>);
    await act(async () => setPostText(richInput(), "Read https://different.example/ now"));
    await click("Save changes");
    expect(sent().linkPreview).toBeUndefined();
    transport.start.mockClear();
    await act(async () => { root.unmount(); }); container.remove();
    await mount(<ComposerForm edit={{ ...edit, linkPreview: saved }}/>);
    await act(async () => setPostText(richInput(), "No link any more"));
    await click("Save changes");
    expect(sent().linkPreview).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses the draft text as the original source when a draft overrides the edit text", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const edit = { postId: toBase64url(new Uint8Array(32).fill(5)), previousVersion: toBase64url(new Uint8Array(32).fill(6)), versionNumber: 2, text: "Older text without a link", audience: AUDIENCE.FRIENDS };
    await mount(<ComposerForm edit={edit} draft={baseDraft({ text: savedText, audience: AUDIENCE.FRIENDS, linkPreview: saved, edit })}/>);
    await click("Save changes");
    expect(sent().linkPreview).toEqual(saved);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

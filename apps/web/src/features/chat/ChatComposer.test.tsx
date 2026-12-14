import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { newChatGroup, Signer, type ChatAttachment, type ChatContent, type ChatMessage } from "@osp/sdk";
import { ChatPage } from "./ChatPage";
import { emptyChatSnapshot } from "./service";
import { roomKey } from "./store";

const fixture = vi.hoisted(() => ({ service: undefined as any, snapshot: undefined as any, indexerUrl: "" }));
vi.mock("./ChatProvider", () => ({ useChat: () => fixture }));
vi.mock("../session", () => ({ useMe: () => fixture.service.me }));
vi.mock("../messages/useMessagePeople", () => ({ useMessagePeople: () => ({ name: () => "Alex", friends: [], blocked: [] }) }));
vi.mock("../../api/services", () => ({ useServices: () => ({ resolved: { indexerUrl: fixture.indexerUrl } }) }));
vi.mock("../../components/Icon", () => ({ Icon: () => null, Avatar: () => null }));
vi.mock("../conversation/viewport", () => ({ useConversationViewport: () => {}, keepComposerFocus: () => {} }));
vi.mock("../conversation/sendMotion", () => ({ captureSendOrigin: () => undefined, revealSentMessage: () => () => {} }));

let host: HTMLDivElement, root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); fixture.indexerUrl = ""; });

it.each(["", "A message with two photos"])("adds another attachment without sending the saved message %j", async text => {
  const account = Signer.fromSeed("chat-composer-button-fixture").getAddress(), group = newChatGroup(account, "Builders", []);
  const first = { id: "first", name: "first.png", mime: "image/png", size: 1 } as ChatAttachment;
  const second = { ...first, id: "second", name: "second.png" };
  const send = vi.fn().mockResolvedValue("sent"), upload = vi.fn().mockResolvedValue(second);
  fixture.service = { me: { account }, send, upload, loadDraft: async () => ({ text, attachments: [first] }),
    saveDraft: vi.fn().mockResolvedValue(undefined), open: vi.fn().mockResolvedValue(undefined), closeRoom: vi.fn(), read: vi.fn(), typing: vi.fn() };
  fixture.snapshot = { ...emptyChatSnapshot(), ready: true, groups: [group] };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/chats?group=${group.id}`]}><ChatPage/></MemoryRouter>));
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!, picker = vi.spyOn(input, "click").mockImplementation(() => {});
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Attach photos, videos or files"]')!.click());
  expect(picker).toHaveBeenCalledOnce(); expect(send).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(text);
  expect(host.querySelector('[aria-label="Remove first.png"]')).not.toBeNull();
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "second.png", { type: "image/png" })] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(upload).toHaveBeenCalledOnce(); expect(send).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="Remove second.png"]')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click());
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]![2].content).toMatchObject({ text, attachments: [first, second] });
});

const pull = "https://github.com/example/build/pull/18";
const pullTwo = "https://github.com/example/build/pull/19";
const firstDetails = {
  url: pull, title: "Improve application sizing", description: "", siteName: "GitHub",
  githubPr: { state: "open" as const, author: "builder", additions: 15, deletions: 2 },
};

function githubResponse(number = 18) {
  return new Response(JSON.stringify({
    number, title: "Improve application sizing", state: "open", user: { login: "builder" },
    additions: 15, deletions: 2, base: { repo: { full_name: "example/build", private: false } },
    user_image: "https://image.example.test/tracker",
  }));
}

async function renderChat(draft: { text: string; attachments: ChatAttachment[]; linkPreview?: ChatContent["linkPreview"] } = { text: "", attachments: [] }, existing?: Partial<ChatMessage>, loadDraft = async () => draft) {
  const account = Signer.fromSeed("chat-pr-composer-fixture").getAddress(), group = newChatGroup(account, "Builders", []);
  const send = vi.fn().mockResolvedValue("sent");
  const upload = vi.fn().mockResolvedValue({ id: "attached", name: "notes.txt", mime: "text/plain", size: 5 } as ChatAttachment);
  const saveDraft = vi.fn().mockResolvedValue(undefined);
  fixture.service = { me: { account }, send, upload, loadDraft,
    saveDraft, open: vi.fn().mockResolvedValue(undefined), closeRoom: vi.fn(), read: vi.fn(), typing: vi.fn() };
  const message: ChatMessage = { id: "prior", device: "local", sender: account, createdAt: 100, sequence: 1,
    state: "sent", reactions: {}, text: "", ...existing };
  const key = roomKey(group.id, group.channels[0]!.id);
  fixture.snapshot = { ...emptyChatSnapshot(), ready: true, groups: [group], rooms: existing ?
    { [key]: { messages: [message], cursor: 1, oldest: 1, hasMore: false, events: {} } } : {} };
  fixture.indexerUrl = "https://indexer.example.test";
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/chats?group=${group.id}`]}><ChatPage/></MemoryRouter>));
  return { send, upload, saveDraft };
}

async function typeMessage(text: string) {
  const input = host.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(selector: string, within: ParentNode = host) {
  const button = within.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).not.toBeNull();
  await act(async () => button!.click());
}

const card = () => host.querySelector(".chat-composer-area .chat-pr-preview");
const cardUrl = () => card()?.querySelector("a")?.getAttribute("href");
const loadDetails = () => click(".chat-composer-area .chat-pr-lookup button");
const sendMessage = () => click('[aria-label="Send message"]');

it("shows the PR before network access even after another link and sends the validated canonical snapshot", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockImplementation(async () => githubResponse());
  vi.stubGlobal("fetch", request);
  const { send } = await renderChat();
  expect(card()).toBeNull();
  const text = `Review https://example.test/context and (${pull}/files?tracking=private#discussion).`;
  await typeMessage(text);
  expect(cardUrl()).toBe(pull);
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(request).not.toHaveBeenCalled();
  await loadDetails();
  expect(request).toHaveBeenCalledExactlyOnceWith("https://api.github.com/repos/example/build/pulls/18", {
    credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
    headers: { Accept: "application/vnd.github+json" }, signal: expect.any(AbortSignal),
  });
  expect(card()?.textContent).toContain(firstDetails.title);
  expect(card()?.querySelector("img")).toBeNull();
  await sendMessage();
  expect(send.mock.calls[0]![2].content).toEqual({ text, attachments: [], linkPreview: firstDetails });
  expect(card()).toBeNull();
  await typeMessage(pull);
  expect(card()?.textContent).not.toContain(firstDetails.title);
  expect(request).toHaveBeenCalledOnce();
});

it("leaves ordinary links on the existing generic path and rejects unsupported GitHub PR URLs without handing them off", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockImplementation(async () => new Response('{"title":"Ordinary page","url":"https://example.test/ordinary"}'));
  vi.stubGlobal("fetch", request);
  await renderChat();
  for (const unsupported of ["http://github.com/example/build/pull/18", "https://github.com:443/example/build/pull/18", "https://github.com/example/build/%70ull/18"]) {
    await typeMessage(`https://example.test/ordinary ${unsupported}`);
    expect(card()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(request).not.toHaveBeenCalled();
  }
  await typeMessage("https://example.test/ordinary");
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(request.mock.calls[0]?.[0]).toBe("https://indexer.example.test/v1/link-preview?url=https%3A%2F%2Fexample.test%2Fordinary");
  expect(host.querySelector(".chat-composer-area .social-link-preview")?.textContent).toContain("Ordinary page");
});

it.each(["change", "dismiss", "send"])("discards in-flight details after a %s", async action => {
  let complete!: (response: Response) => void;
  const request = vi.fn().mockImplementation(() => new Promise<Response>(resolve => { complete = resolve; }));
  vi.stubGlobal("fetch", request);
  const { send } = await renderChat({ text: pull, attachments: [] });
  await loadDetails();
  if (action === "change") await typeMessage(pullTwo);
  if (action === "dismiss") await click('.chat-composer-area [aria-label="Remove link preview"]');
  if (action === "send") await sendMessage();
  expect(request.mock.calls[0]![1].signal.aborted).toBe(true);
  await act(async () => complete(githubResponse()));
  expect(cardUrl()).toBe(action === "change" ? pullTwo : undefined);
  expect(card()?.textContent ?? "").not.toContain(firstDetails.title);
  if (action === "send") expect(send.mock.calls[0]![2].content.linkPreview).toMatchObject({ url: pull, title: "example/build #18" });
  if (action === "dismiss") {
    await typeMessage(`Review ${pull}?tab=check`);
    expect(card()).toBeNull();
    await sendMessage();
    expect(send.mock.calls[0]![2].content.linkPreview).toBeNull();
  }
});

it("keeps details through a failed send and temporarily hides the card while media is attached", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const { send, upload } = await renderChat({ text: pull, attachments: [], linkPreview: firstDetails });
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["notes"], "notes.txt", { type: "text/plain" })] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(upload).toHaveBeenCalledOnce();
  expect(card()).toBeNull();
  await click('[aria-label="Remove notes.txt"]');
  expect(card()?.textContent).toContain(firstDetails.title);
  send.mockRejectedValueOnce(new Error("Try sending again"));
  await sendMessage();
  expect(card()?.textContent).toContain(firstDetails.title);
  await sendMessage();
  expect(send.mock.calls[1]![2].content.linkPreview).toEqual(firstDetails);
  expect(card()).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("preserves an unsent snapshot when cancelling or saving a separate edit", async () => {
  const draftSnapshot = { ...firstDetails, url: pullTwo, title: "Draft snapshot" };
  const { send } = await renderChat({ text: pullTwo, attachments: [], linkPreview: draftSnapshot }, { text: pull, linkPreview: firstDetails });
  const edit = async () => {
    await click(".chat-bubble-menu");
    await click('[data-post-action="edit"]', document);
  };
  await edit();
  expect(card()?.textContent).toContain(firstDetails.title);
  await click('[aria-label="Cancel reply or edit"]');
  expect(card()?.textContent).toContain(draftSnapshot.title);
  await edit();
  await typeMessage("New text without the pull request");
  expect(card()).toBeNull();
  await click('[aria-label="Save edit"]');
  expect(send.mock.calls[0]?.slice(2)).toMatchObject([{ content: { linkPreview: null } }, "edit", "prior"]);
  expect(card()?.textContent).toContain(draftSnapshot.title);
});

it("restores a dismissed draft without contacting GitHub", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const { send } = await renderChat({ text: pull, attachments: [], linkPreview: null });
  expect(card()).toBeNull();
  await sendMessage();
  expect(send.mock.calls[0]![2].content.linkPreview).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("retains the URL card when GitHub can't validate a public response", async () => {
  const request = vi.fn().mockImplementation(async () => githubResponse(19));
  vi.stubGlobal("fetch", request);
  await renderChat({ text: pull, attachments: [] });
  await loadDetails();
  expect(cardUrl()).toBe(pull);
  expect(card()?.querySelector('[role="status"]')?.textContent).toContain("GitHub details unavailable");
  expect(card()?.textContent).not.toContain(firstDetails.title);
});

it("picks the Markdown destination over its label, skips code, and sends the loaded destination snapshot", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockImplementation(async () => githubResponse(19));
  vi.stubGlobal("fetch", request);
  const { send } = await renderChat();
  for (const text of [`[PR 18](${pullTwo})`, `[PR 18][ref]\n\n[ref]: ${pullTwo}`, `*[PR 18](${pullTwo})* ~~done~~.`, `\`${pull}\` then ${pullTwo}`, `\`\`\`\n${pull}\n\`\`\`\n${pullTwo}`]) {
    await typeMessage(text);
    expect(cardUrl()).toBe(pullTwo);
  }
  await typeMessage(`\`${pull}\``);
  expect(card()).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(request).not.toHaveBeenCalled();
  const text = `[PR 18](${pullTwo})`;
  await typeMessage(text);
  await loadDetails();
  expect(request.mock.calls[0]![0]).toBe("https://api.github.com/repos/example/build/pulls/19");
  await sendMessage();
  expect(send.mock.calls[0]![2].content).toMatchObject({ text, linkPreview: { url: pullTwo } });
  expect(request).toHaveBeenCalledOnce();
});

it("makes no hidden requests for decoy, unsupported or malformed GitHub PR URLs", async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockImplementation(async () => new Response('{"title":"Ordinary page","url":"https://example.test/ordinary"}'));
  vi.stubGlobal("fetch", request);
  await renderChat();
  for (const decoy of [
    "https://www.github.com/example/build/pull/18", "https://github.com./example/build/pull/18", "https://github.com/example/build/%70ull/18",
    "https://github.com/example/build/pull/18%2", "https://github.com/example/build/pull/%E0%A4%A", "https://github.com/example/build/pu%zzll/18",
  ]) {
    await typeMessage(decoy);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(request, decoy).not.toHaveBeenCalled();
  }
  await typeMessage("https://github.com/example/build/issues/18");
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  expect(request).toHaveBeenCalledOnce();
});

it("detects a PR attached by punctuation to an ordinary URL without automatic previews", async () => {
  vi.useFakeTimers();
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  await renderChat();
  await typeMessage(`https://example.test/context,${pull};`);
  expect(cardUrl()).toBe(pull);
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(request).not.toHaveBeenCalled();
});

it("retains typed text and its card when editing begins before the saved draft loads", async () => {
  type Draft = { text: string; attachments: ChatAttachment[]; linkPreview?: ChatContent["linkPreview"] };
  let load!: (value: Draft) => void;
  const pending = new Promise<Draft>(resolve => { load = resolve; });
  const draft = { text: "Older saved text", attachments: [] };
  await renderChat(draft, { text: pullTwo }, () => pending);
  await typeMessage(`New draft: ${pull}`);
  await click(".chat-bubble-menu");
  await click('[data-post-action="edit"]', document);
  expect(cardUrl()).toBe(pullTwo);
  await act(async () => load(draft));
  await click('[aria-label="Cancel reply or edit"]');
  expect(host.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(`New draft: ${pull}`);
  expect(cardUrl()).toBe(pull);
});

it("flushes the cleared draft on exit before the save timer fires", async () => {
  vi.useFakeTimers();
  const { saveDraft } = await renderChat({ text: pull, attachments: [], linkPreview: firstDetails });
  await sendMessage();
  await act(async () => root?.unmount());
  expect(saveDraft.mock.calls.at(-1)?.[2]).toEqual({ text: "", attachments: [], linkPreview: undefined });
  root = undefined;
});

it.each([false, true])("preserves an unread saved draft unless the user types (typed=%s)", async typed => {
  vi.useFakeTimers();
  const { saveDraft } = await renderChat({ text: "", attachments: [] }, undefined, async () => {
    throw new Error("Temporary draft read failure");
  });
  if (typed) await typeMessage(pull);
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  await act(async () => root?.unmount());
  if (typed) expect(saveDraft.mock.calls.at(-1)?.[2]).toMatchObject({ text: pull });
  else expect(saveDraft).not.toHaveBeenCalled();
  root = undefined;
});

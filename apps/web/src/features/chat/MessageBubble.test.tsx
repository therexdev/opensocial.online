import {act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {Signer} from "koilib";
import {MemoryRouter} from "react-router-dom";
import {newChatGroup,type ChatMessage} from "@osp/sdk";
import {MessageBubble,sameMessageRun} from "./ChatPage";
import type {ChatService} from "./service";
import type {People} from "./ChatSettings";
vi.mock("../../components/Icon",()=>({Icon:()=> <svg/>,Avatar:()=> <span className="avatar"/>}));
let root:Root,box:HTMLDivElement;
const me=Signer.fromSeed("message-ui-me").getAddress(),peer=Signer.fromSeed("message-ui-peer").getAddress(),group=newChatGroup(me,"Builders",[peer]);
const send=vi.fn(),reply=vi.fn(),edit=vi.fn();
const service={me:{account:me},send} as unknown as ChatService;
const people={name:(account:string)=>account===me?"Me":"Alex"} as People;
const message:ChatMessage={id:"one",sender:peer,device:"peer",createdAt:Date.now(),sequence:1,text:"Hello there",state:"sent",reactions:{}};
const view=(m=message,joinedBefore=false,joinedAfter=false)=><MemoryRouter><MessageBubble message={m} group={group} channel={group.channels[0]!} people={people} service={service} onReply={reply} onEdit={edit} pinned={false} joinedBefore={joinedBefore} joinedAfter={joinedAfter}/></MemoryRouter>;
beforeEach(async()=>{vi.clearAllMocks();box=document.createElement("div");document.body.append(box);root=createRoot(box);await act(async()=>root.render(view()));});
afterEach(async()=>{await act(async()=>root.unmount());box.remove();vi.useRealTimers();vi.restoreAllMocks();});
it("opens reaction discs outside the message layout and toggles a reaction",async()=>{
  const article=box.querySelector("article")!,markup=box.querySelector(".chat-bubble")!.innerHTML;
  await act(async()=>box.querySelector<HTMLButtonElement>(".chat-bubble-menu")!.click());
  const menu=document.querySelector('[role="menu"]')!;
  expect(menu.classList.contains("chat-action-orbit")).toBe(true);expect(article.contains(menu)).toBe(false);
  expect(menu.querySelectorAll('[data-action-group="reaction"]')).toHaveLength(6);
  expect(box.querySelector(".chat-bubble")!.innerHTML).toBe(markup);expect(box.querySelector(".chat-message-actions")).toBeNull();
  await act(async()=>menu.querySelector<HTMLButtonElement>('[aria-label="React ❤️"]')!.click());
  expect(send).toHaveBeenCalledExactlyOnceWith(group.id,group.channels[0]!.id,{reaction:"❤️",active:true},"reaction",message.id);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await act(async()=>root.render(view({...message,reactions:{"❤️":[me]}})));
  await act(async()=>box.querySelector<HTMLButtonElement>(".chat-reactions button")!.click());
  expect(send).toHaveBeenLastCalledWith(group.id,group.channels[0]!.id,{reaction:"❤️",active:false},"reaction",message.id);
});
it("shows sender once per run and keeps timestamp inside the text bubble",async()=>{
  await act(async()=>root.render(<>{view(message,false,true)}{view({...message,id:"two",createdAt:message.createdAt+1000},true,false)}</>));
  expect(box.querySelectorAll(".chat-author")).toHaveLength(1);expect(box.querySelectorAll(".avatar")).toHaveLength(1);
  expect(box.querySelectorAll(".chat-avatar-space")).toHaveLength(1);expect(box.querySelectorAll(".chat-message-text time")).toHaveLength(2);
  expect(sameMessageRun(message,{...message,createdAt:message.createdAt+1000})).toBe(true);
  expect(sameMessageRun(message,{...message,sender:me})).toBe(false);
  expect(sameMessageRun(message,{...message,createdAt:message.createdAt+300000})).toBe(false);
  expect(sameMessageRun(message,{...message,deleted:true})).toBe(false);
});
it("supports keyboard dismissal, reply, and closes a menu when its message is removed",async()=>{
  const button=()=>box.querySelector<HTMLButtonElement>(".chat-bubble-menu")!;
  await act(async()=>button().click());
  await act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await act(async()=>button().click());
  await act(async()=>document.querySelector<HTMLButtonElement>('[data-post-action="reply"]')!.click());
  expect(reply).toHaveBeenCalledExactlyOnceWith(message);
  await act(async()=>button().click());await act(async()=>root.render(view({...message,deleted:true})));
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("does not also swipe-reply after a held slide selects a reaction", async () => {
  vi.useFakeTimers(); const text = box.querySelector(".chat-message-text")!;
  const touch = (type: string, x: number, y: number) => {
    const point = { identifier: 11, clientX: x, clientY: y, target: text }, event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { touches: { value: type === "touchend" ? [] : [point] }, changedTouches: { value: [point] } });
    text.dispatchEvent(event);
  };
  await act(async () => { touch("touchstart", 150, 400); vi.advanceTimersByTime(400); });
  const button = document.querySelector<HTMLButtonElement>('[aria-label="React 👀"]')!;
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue({ left: 220, right: 268, top: 360, bottom: 410, width: 48, height: 50 } as DOMRect);
  await act(async () => { touch("touchmove", 244, 385); vi.advanceTimersByTime(17); touch("touchend", 244, 385); });
  expect(send).toHaveBeenCalledOnce(); expect(reply).not.toHaveBeenCalled();
});

it("renders only the saved PR snapshot for recipients and drops dismissed, edited, or deleted cards", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const url = "https://github.com/example/build/pull/18";
  const snapshot = { url, title: "Saved chat pull request", siteName: "GitHub", description: "",
    githubPr: { state: "merged" as const, author: "builder", changedFiles: 2 },
    image: "https://image.example.test/tracker" };
  const saved = { ...message, text: `See https://example.test/context before ${url}?tab=files#notes`, linkPreview: snapshot };
  try {
    await act(async () => root.render(view(saved)));
    const preview = box.querySelector(".chat-pr-preview");
    expect(preview?.textContent).toContain("Saved chat pull request");
    expect(preview?.textContent).toContain("Shared snapshot");
    expect(preview?.querySelector("a")?.getAttribute("href")).toBe(url);
    expect(preview?.querySelector("img, button")).toBeNull();
    await act(async () => root.render(view({ ...saved, text: `https://example.test/context,${url};` })));
    expect(box.querySelector(".chat-pr-preview")?.querySelector("a")?.getAttribute("href")).toBe(url);
    for (const changed of [
      { ...saved, linkPreview: null },
      { ...saved, text: `${url}8`, edited: true },
      { ...saved, deleted: true },
      { ...saved, linkPreview: { ...snapshot, url: "https://example.test/context" } },
    ]) {
      await act(async () => root.render(view(changed)));
      expect(box.querySelector(".social-link-preview")).toBeNull();
    }
    expect(request).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("validates a saved PR snapshot against the Markdown destination and ignores code, without requests or images", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const first = "https://github.com/example/build/pull/18", second = "https://github.com/example/build/pull/19";
  const snapshot = (url: string) => ({ url, title: `Saved ${url.slice(-2)}`, siteName: "GitHub", description: "",
    githubPr: { state: "open" as const, author: "builder" }, image: "https://image.example.test/tracker" });
  const shown = () => box.querySelector(".chat-pr-preview")?.querySelector("a")?.getAttribute("href");
  try {
    const labelled = { ...message, text: `[PR 18](${second}) and *more*, ~~done~~.` };
    // A stale snapshot for the label's number must fail closed.
    await act(async () => root.render(view({ ...labelled, linkPreview: snapshot(first) })));
    expect(box.querySelector(".social-link-preview, .chat-pr-preview")).toBeNull();
    await act(async () => root.render(view({ ...labelled, linkPreview: snapshot(second) })));
    expect(shown()).toBe(second);
    await act(async () => root.render(view({ ...message, text: `[PR 18][ref]\n\n[ref]: ${second}`, linkPreview: snapshot(second) })));
    expect(shown()).toBe(second);
    await act(async () => root.render(view({ ...message, text: `\`${first}\` then ${second}`, linkPreview: snapshot(second) })));
    expect(shown()).toBe(second);
    for (const text of [`\`${first}\``, `\`\`\`\n${first}\n\`\`\``]) {
      await act(async () => root.render(view({ ...message, text, linkPreview: snapshot(first) })));
      expect(box.querySelector(".chat-pr-preview")).toBeNull();
    }
    expect(box.querySelector("img")).toBeNull();
    expect(request).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

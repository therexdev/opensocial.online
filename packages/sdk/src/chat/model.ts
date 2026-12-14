import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalJson, toBase64url, utf8 } from "../encoding.js";
import { randomBytes } from "../crypto/keys.js";
import { verifyPrivateStatement, signPrivateStatement } from "../crypto/privateMessaging.js";
import type { SignerInterface } from "koilib";

export const CHAT_VERSION = 1;
export const CHAT_MAX_MEMBERS = 128;
export const CHAT_MAX_CHANNELS = 32;
export const CHAT_MAX_TAGS = 32;
export const CHAT_MAX_TEXT = 16000;
export const CHAT_PERMISSIONS = ["view", "send", "upload", "react", "moderate", "manage"] as const;
export type ChatPermission = typeof CHAT_PERMISSIONS[number];
export interface ChatRule { everyone: boolean; people: string[]; tags: string[] }
export interface ChatMember { account: string; tags: string[] }
export interface ChatTag { id: string; name: string; color: string }
export interface ChatChannel { id: string; name: string; permissions: Record<ChatPermission, ChatRule> }
export interface ChatGroup {
  id: string; owner: string; name: string; description: string; members: ChatMember[];
  tags: ChatTag[]; channels: ChatChannel[]; createChannels: ChatRule; revision: number;
  discovery?: { listed: boolean; links: boolean; approval: "automatic" | "manual" }; admissionAuthority?: string;
  closed?: boolean; kind: "group" | "direct"; avatar?: ChatAttachment; picture?:string;
}
export interface ChatAttachment { id: string; name: string; mime: string; size: number; key: string; nonce: string; digest: string; width?: number; height?: number }
export interface ChatContent { linkPreview?: {url:string;title:string;description:string;siteName:string;image?:string;githubPr?:{state:"open"|"closed"|"merged";author?:string;additions?:number;deletions?:number;changedFiles?:number}} | null; text: string; attachments?: ChatAttachment[]; replyTo?: string; replyPreview?: string; replyAuthor?: string }
export type ChatAction = "message" | "edit" | "delete" | "reaction" | "pin";
export interface ChatPlainEvent { content?: ChatContent; reaction?: string; active?: boolean }
export interface ChatDevice {
  account: string; id: string; label: string; identityKey: string; createdAt: number;
  signature: string;
}
export interface ChatPrekey { device: string; id: string; key: string; signature: string }
export interface ChatKeyPacket { device: string; account: string; identityKey: string; sessionId: string; type: number; body: string; prekey?: ChatPrekey; deviceProof: ChatDevice }
export interface ChatWireEvent {
  id: string; group: string; channel: string; sender: string; device: string;
  action: ChatAction; target?: string; createdAt: number; epoch: string;
  identityKey: string;
  groupSession: string; ciphertext: string; keys: ChatKeyPacket[]; recipients: string[];
  attachments?: string[];
  signature: string; sequence?: number; receivedAt?: number;
}
export interface ChatMessage extends ChatContent {
  id: string; sender: string; device: string; createdAt: number; sequence: number;
  edited?: boolean; deleted?: boolean; reactions: Record<string, string[]>;
  state: "queued" | "sending" | "sent" | "failed"; error?: string;
}
export interface ChatRecipients { group: ChatGroup; channel: ChatChannel; devices: ChatDevice[]; epoch: string; unavailable: string[]; deliveryVersion?: 2; transition?: { statement: string; signature: string; admissionSignature?: string } }
export const chatRule = (everyone = false): ChatRule => ({ everyone, people: [], tags: [] });
export const chatId = () => toBase64url(randomBytes(32));
export const chatDigest = (v: unknown) => toBase64url(sha256(utf8(canonicalJson(v))));
export const chatDeliveryEpoch = (group:ChatGroup,channel:string,devices:ChatDevice[],version:1|2=1) => chatDigest({group:group.id,channel,...(version===2?{deliveryVersion:2}:{revision:group.revision}),devices:[...devices].sort((a,b)=>a.id.localeCompare(b.id)).map(d=>[d.id,d.account,d.identityKey])});
export const chatScope = (chainId: string) => ({ chainId, contract: "osp.instant-chat.v1" });
export const signChat = (chainId: string, purpose: string, value: unknown, signer: SignerInterface) => signPrivateStatement(chatScope(chainId), purpose, value, signer);
export const verifyChat = (chainId: string, purpose: string, value: unknown, signature: string, account: string) => verifyPrivateStatement(chatScope(chainId), purpose, value, signature, account);
export function unsignedChatEvent(e: ChatWireEvent) { const { signature, sequence, receivedAt, ...value } = e; return value; }
export function unsignedChatDevice(d: ChatDevice) { const { signature, ...value } = d; return value; }
export function chatCan(group: ChatGroup, account: string, rule: ChatRule | undefined): boolean {
  if (group.closed) return false;
  const member = group.members.find(m => m.account === account);
  if (!member) return false;
  return !!rule && (rule.everyone || rule.people.includes(account) || rule.tags.some(t => member.tags.includes(t)));
}
export function channelCan(group: ChatGroup, channel: ChatChannel, account: string, permission: ChatPermission): boolean {
  return chatCan(group, account, channel.permissions.view) && (permission === "view" || chatCan(group, account, channel.permissions[permission]));
}
export function newChatChannel(owner: string, name = "General"): ChatChannel {
  const admin = { everyone: false, people: [owner], tags: [] };
  return { id: chatId(), name, permissions: { view: chatRule(true), send: chatRule(true), upload: chatRule(true), react: chatRule(true), moderate: structuredClone(admin), manage: structuredClone(admin) } };
}
export function newChatGroup(owner: string, name: string, accounts: string[]): ChatGroup {
  return { id: chatId(), owner, name, description: "", members: [...new Set([owner, ...accounts])].map(account => ({ account, tags: [] })), tags: [], channels: [newChatChannel(owner)], createChannels: { everyone: false, people: [owner], tags: [] }, revision: 0, kind: "group" };
}
export function directChatGroup(a: string, b: string): ChatGroup {
  const members = [a, b].sort();
  const id = chatDigest({ domain: "osp/chat-direct/v1", members });
  const group = newChatGroup(members[0]!, "", members);
  group.id = id; group.kind = "direct"; group.revision = 1;
  group.channels[0]!.id = chatDigest({ domain: "osp/chat-direct-room/v1", id });
  group.channels[0]!.permissions.manage = chatRule(false);
  group.channels[0]!.permissions.moderate = chatRule(false);
  group.createChannels = chatRule(false);
  return group;
}
export function validateChatGroup(group: ChatGroup): void {
  const id = (x: unknown) => typeof x === "string" && /^[A-Za-z0-9_-]{43}=$/.test(x);
  const address = (x: unknown) => typeof x === "string" && /^[1-9A-HJ-NP-Za-km-z]{24,40}$/.test(x);
  const unique = (xs: string[]) => new Set(xs).size === xs.length;
  const require = (v: unknown, message: string) => { if (!v) throw new Error(message); };
  require(id(group.id) && address(group.owner), "Invalid group identity");
  require(!group.admissionAuthority || address(group.admissionAuthority), "Invalid join authority");
  if (group.discovery !== undefined) require(group.kind === "group" && group.discovery && typeof group.discovery.listed === "boolean" && typeof group.discovery.links === "boolean" && ["automatic", "manual"].includes(group.discovery.approval), "Invalid group joining settings");
  require(group.kind === "group" || group.kind === "direct", "Invalid group type");
  require(Number.isInteger(group.revision)&&group.revision>=0&&group.revision<0xffffffff&&(group.closed===undefined||typeof group.closed==="boolean"),"Invalid group revision or state");
  require(typeof group.name === "string" && group.name.trim().length > (group.kind === "direct" ? -1 : 0) && group.name.length <= 100, "Enter a group name of 1–100 characters");
  require(typeof group.description === "string" && group.description.length <= 1000, "Description is too long");
  require(!group.picture||(typeof group.picture==="string"&&group.picture.length<=200000&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(group.picture)),"Choose a smaller group image");
  require(Array.isArray(group.members) && group.members.length > 0 && group.members.length <= CHAT_MAX_MEMBERS && unique(group.members.map(m => m.account)), "Invalid or duplicate group members");
  require(group.members.some(m => m.account === group.owner), "The owner must remain a member");
  require(Array.isArray(group.tags) && group.tags.length <= CHAT_MAX_TAGS && unique(group.tags.map(t => t.id)), "Invalid or duplicate member tags");
  for (const t of group.tags) require(id(t.id) && typeof t.name === "string" && t.name.trim() && t.name.length <= 40 && /^#[0-9a-f]{6}$/i.test(t.color), "Invalid member tag");
  for (const m of group.members) require(address(m.account) && Array.isArray(m.tags) && unique(m.tags) && m.tags.every(t => group.tags.some(tag => tag.id === t)), "Invalid member or assigned tags");
  const rule = (r: ChatRule) => {
    require(r && typeof r.everyone === "boolean" && Array.isArray(r.people) && Array.isArray(r.tags) && r.people.length <= CHAT_MAX_MEMBERS && r.tags.length <= CHAT_MAX_TAGS, "Invalid permission selection");
    require(unique(r.people) && unique(r.tags) && r.people.every(address) && r.tags.every(t => group.tags.some(tag => tag.id === t)), "Invalid permission people or tags");
  };
  rule(group.createChannels);
  require(Array.isArray(group.channels) && group.channels.length > 0 && group.channels.length <= CHAT_MAX_CHANNELS && unique(group.channels.map(c => c.id)), "A group needs 1–32 unique channels");
  for (const c of group.channels) {
    require(id(c.id) && typeof c.name === "string" && c.name.trim() && c.name.length <= 80, "Enter a channel name of 1–80 characters");
    for (const p of CHAT_PERMISSIONS) rule(c.permissions[p]);
  }
}
/** Mirrors the contract's authority rules; never grants privileges from tag names. */
export function canChangeChatGroup(before: ChatGroup, next: ChatGroup, actor: string): boolean {
  if (before.closed || before.kind !== "group" || next.kind !== "group" || before.id !== next.id) return false;
  if (before.owner === actor) return true;
  if (!before.members.some(m => m.account === actor)) return false;
  const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
  const except = (g: ChatGroup) => ({ owner: g.owner, discovery:g.discovery, admissionAuthority:g.admissionAuthority, name: g.name, description: g.description, avatar: g.avatar, picture:g.picture, tags: g.tags, createChannels: g.createChannels, closed: !!g.closed });
  if (!equal(except(before), except(next))) return false;
  if (!equal(before.members, next.members)) return equal(before.channels, next.channels) && equal(before.members.filter(m => m.account !== actor), next.members);
  for (const c of before.channels) {
    const replacement = next.channels.find(n => n.id === c.id);
    if (!equal(c, replacement) && !channelCan(before, c, actor, "manage")) return false;
  }
  return !next.channels.some(c => !before.channels.some(old => old.id === c.id)) || chatCan(before, actor, before.createChannels);
}

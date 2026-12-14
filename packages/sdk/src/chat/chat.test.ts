import { describe, it, expect } from "vitest";
import { Signer } from "koilib";
import { newChatGroup, newChatChannel, chatRule, channelCan, chatCan, canChangeChatGroup, chatId, chatDigest, chatDeliveryEpoch, type ChatPlainEvent, type ChatRecipients, type ChatWireEvent } from "./model.js";
import { createChatCrypto, encryptChatEvent, decryptChatEvent, encryptChatFile, decryptChatFile } from "./crypto.js";
import { encodeChatCommand, decodeChatCommand, signChatCommand, chatCommandDigest, chatLedgerState, verifyPreparedChatCommand, verifyChatRecipients, chatAudienceKey } from "./ledger.js";
import { fromBase64url, toBase64url } from "../encoding.js";
const chain = "EiBZK_GGVP0H_fXVAM3j6EAuz3-B-l3ejxRSewi7qIBfSA==";
const a = Signer.fromSeed("chat-alice"), b = Signer.fromSeed("chat-bob"), c = Signer.fromSeed("chat-carol");
describe("custom group permissions", () => {
  it("unions selected members/tags, requires viewing and membership, and never privileges tag names", () => {
    const g = newChatGroup(a.getAddress(), "Test", [b.getAddress(), c.getAddress()]), room = g.channels[0]!;
    const tag = { id: chatId(), name: "Moderator", color: "#087c6c" }; g.tags.push(tag); g.members[1]!.tags = [tag.id];
    room.permissions.view = { everyone: false, people: [c.getAddress()], tags: [tag.id] };
    expect(channelCan(g, room, b.getAddress(), "view")).toBe(true);
    expect(channelCan(g, room, b.getAddress(), "manage")).toBe(false);
    expect(channelCan(g, room, a.getAddress(), "send")).toBe(false);
    g.members[1]!.tags = []; expect(channelCan(g, room, b.getAddress(), "view")).toBe(false);
    room.permissions.view.people.push(b.getAddress()); expect(channelCan(g, room, b.getAddress(), "view")).toBe(true);
    g.members = g.members.filter(m => m.account !== b.getAddress()); expect(channelCan(g, room, b.getAddress(), "view")).toBe(false);
  });
  it("limits a channel manager to their channels and prevents self-assigned tags", () => {
    const g = newChatGroup(a.getAddress(), "Test", [b.getAddress()]);
    g.channels[0]!.permissions.manage = { everyone: false, people: [b.getAddress()], tags: [] };
    let n = structuredClone(g); n.channels[0]!.name = "Renamed"; expect(canChangeChatGroup(g,n,b.getAddress())).toBe(true);
    n.owner=b.getAddress(); expect(canChangeChatGroup(g,n,b.getAddress())).toBe(false);
    n=structuredClone(g); n.members[1]!.tags.push(chatId()); expect(canChangeChatGroup(g,n,b.getAddress())).toBe(false);
    n=structuredClone(g); n.members=n.members.filter(m=>m.account!==b.getAddress()); expect(canChangeChatGroup(g,n,b.getAddress())).toBe(true);
  });
});
describe("encrypted relay messages", () => {
  it("delivers an offline first message, reply, rotation and media without the recipient signing or a chain transaction", async () => {
    const alice=await createChatCrypto(chain,a,"A"), bob=await createChatCrypto(chain,b,"B");
    const g=newChatGroup(a.getAddress(),"Test",[b.getAddress()]);
    let recipients:ChatRecipients={group:g,channel:g.channels[0]!,devices:[alice.device,bob.device],epoch:chatDeliveryEpoch(g,g.channels[0]!.id,[alice.device,bob.device]),unavailable:[]};
    let first:ChatWireEvent|undefined;
    for(let i=0;i<3;i++){
      const e=await encryptChatEvent(alice,chain,a,recipients,{id:chatId(),group:g.id,channel:g.channels[0]!.id,sender:a.getAddress(),device:alice.device.id,action:"message",createdAt:Date.now()},{content:{text:`Hello ${i}`}},async()=>bob.prekeys[0]!);
      first??=e;
      expect((await decryptChatEvent(bob,chain,e,first)).content?.text).toBe(`Hello ${i}`);
      expect((await decryptChatEvent(alice,chain,e)).content?.text).toBe(`Hello ${i}`);
      expect(JSON.stringify(e)).not.toContain(`Hello ${i}`);
    }
    const reply=await encryptChatEvent(bob,chain,b,recipients,{id:chatId(),group:g.id,channel:g.channels[0]!.id,sender:b.getAddress(),device:bob.device.id,action:"message",createdAt:Date.now()},{content:{text:"Reply"}},async()=>alice.prekeys[0]!);
    expect((await decryptChatEvent(alice,chain,reply)).content?.text).toBe("Reply");
    const oldEpoch=recipients.epoch;g.revision++;
    const nextHeader={id:chatId(),group:g.id,channel:g.channels[0]!.id,sender:a.getAddress(),device:alice.device.id,action:"message" as const,createdAt:Date.now()};
    await expect(encryptChatEvent(alice,chain,a,{...recipients,epoch:oldEpoch},nextHeader,{content:{text:"Wrong epoch"}},async()=>bob.prekeys[1]!)).rejects.toThrow("permission version");
    recipients={...recipients,epoch:chatDeliveryEpoch(g,g.channels[0]!.id,recipients.devices)};
    const next=await encryptChatEvent(alice,chain,a,recipients,{id:chatId(),group:g.id,channel:g.channels[0]!.id,sender:a.getAddress(),device:alice.device.id,action:"message",createdAt:Date.now()},{content:{text:"New epoch"}},async()=>bob.prekeys[1]!);
    expect(next.groupSession).not.toBe(first!.groupSession);
    expect((await decryptChatEvent(bob,chain,next)).content?.text).toBe("New epoch");
    await expect(decryptChatEvent(bob,chain,{...next,channel:chatId()})).rejects.toThrow("signature");
    const bytes=new TextEncoder().encode("private image"), encrypted=encryptChatFile(bytes,"test.png","image/png");
    expect(decryptChatFile(encrypted.ciphertext,encrypted.attachment)).toEqual(bytes);
    encrypted.ciphertext[0]=encrypted.ciphertext[0]!^1; expect(()=>decryptChatFile(encrypted.ciphertext,encrypted.attachment)).toThrow("changed");
  });
  it("sends the PR snapshot only as encrypted chat content", async () => {
    const alice = await createChatCrypto(chain, a, "A"), bob = await createChatCrypto(chain, b, "B");
    const group = newChatGroup(a.getAddress(), "Test", [b.getAddress()]), channel = group.channels[0]!;
    const devices = [alice.device, bob.device];
    const recipients = { group, channel, devices, epoch: chatDeliveryEpoch(group, channel.id, devices), unavailable: [] };
    const url = "https://github.com/example/build/pull/18";
    const body: ChatPlainEvent = { content: { text: `See ${url}`, linkPreview: {
      url, title: "Saved pull request title", siteName: "GitHub", description: "",
      githubPr: { state: "merged", author: "example", additions: 3 },
    } } };
    const wire = await encryptChatEvent(alice, chain, a, recipients, {
      id: chatId(), group: group.id, channel: channel.id, sender: a.getAddress(),
      device: alice.device.id, action: "message", createdAt: Date.now(),
    }, body, async () => bob.prekeys[0]!);
    expect(wire).not.toHaveProperty("linkPreview");
    expect(JSON.stringify(wire)).not.toContain(url);
    expect(JSON.stringify(wire)).not.toContain("Saved pull request title");
    await expect(decryptChatEvent(bob, chain, wire)).resolves.toEqual(body);
  });
  it("refuses hidden changes in prepared administration and altered recipient permissions",async()=>{
    const g=newChatGroup(a.getAddress(),"Builders",[b.getAddress()]);g.revision=3;
    const record={revision:g.revision,state:chatLedgerState(g)},room=structuredClone(g.channels[0]!);room.name="Design";
    const next=structuredClone(g);next.channels[0]=room;
    const domain={chainId:chain,contract:c.getAddress(),actor:b.getAddress(),group:g.id};
    const statement=()=>encodeChatCommand(chain,c.getAddress(),b.getAddress(),next,Date.now()+600000);
    await expect(verifyPreparedChatCommand(await statement(),domain,record,{channel:room})).resolves.toBeUndefined();
    next.owner=b.getAddress();await expect(verifyPreparedChatCommand(await statement(),domain,record,{channel:room})).rejects.toThrow("unexpected change");
    next.owner=g.owner;next.members[1]!.tags=[chatId()];await expect(verifyPreparedChatCommand(await statement(),domain,record,{channel:room})).rejects.toThrow("unexpected change");
    const device=(await createChatCrypto(chain,b,"B")).device;
    const recipients:ChatRecipients={group:g,channel:g.channels[0]!,devices:[device],epoch:chatDeliveryEpoch(g,g.channels[0]!.id,[device]),unavailable:[]};
    await expect(verifyChatRecipients(recipients,record)).resolves.toBeUndefined();
    const forged=structuredClone(recipients);forged.channel=structuredClone(forged.channel);forged.channel.permissions.manage=chatRule(true);
    await expect(verifyChatRecipients(forged,record)).rejects.toThrow("delivery channel");
    expect(chatAudienceKey(forged)).not.toBe(chatAudienceKey(recipients));
    const changed=structuredClone(recipients);changed.devices[0]!.account=c.getAddress();
    expect(chatAudienceKey(changed)).not.toBe(chatAudienceKey(recipients));
    await expect(verifyChatRecipients(changed,record)).rejects.toThrow("outside");
  });
  it("round-trips the exact domain-bound administrative statement",async()=>{
    const g=newChatGroup(a.getAddress(),"Private name",[b.getAddress()]);
    const bytes=await encodeChatCommand(chain,c.getAddress(),a.getAddress(),g,Date.now()+600000);
    const decoded=await decodeChatCommand(bytes);
    expect(decoded.actor).toBe(a.getAddress()); expect(decoded.group_id).toBe(g.id);
    expect(new TextDecoder().decode(bytes)).not.toContain("Private name");
    const sig=await signChatCommand(bytes,a); expect(Signer.recoverAddress(chatCommandDigest(bytes),fromBase64url(sig))).toBe(a.getAddress());
  });
  it("keeps confirmed members delivering across a signed addition and rejects premature or forged access",async()=>{
    const g=newChatGroup(a.getAddress(),"Builders",[b.getAddress()]);g.revision=2;
    const alice=await createChatCrypto(chain,a,"A"),carol=await createChatCrypto(chain,c,"C");
    const next=structuredClone(g);next.members.push({account:c.getAddress(),tags:[]});
    const domain={chainId:chain,contract:c.getAddress()};
    const bytes=await encodeChatCommand(chain,domain.contract,a.getAddress(),next,Date.now()+600000);
    const transition={statement:toBase64url(bytes),signature:await signChatCommand(bytes,a)};
    const recipients:ChatRecipients={group:g,channel:g.channels[0]!,devices:[alice.device],epoch:chatDeliveryEpoch(g,g.channels[0]!.id,[alice.device],2),deliveryVersion:2,unavailable:[],transition};
    const before={revision:2,state:chatLedgerState(g)},included={revision:3,state:chatLedgerState(next),command_hash:toBase64url(chatCommandDigest(bytes))};
    await expect(verifyChatRecipients(recipients,before,domain)).resolves.toBeUndefined();
    await expect(verifyChatRecipients(recipients,included,domain)).resolves.toBeUndefined();
    await expect(verifyChatRecipients({...recipients,devices:[carol.device]},before,domain)).rejects.toThrow("outside");
    await expect(verifyChatRecipients({...recipients,devices:[carol.device]},included,domain)).rejects.toThrow("outside");
    await expect(verifyChatRecipients(recipients,before,{...domain,contract:b.getAddress()})).rejects.toThrow("could not be verified");
    await expect(verifyChatRecipients({...recipients,transition:{...transition,signature:await signChatCommand(bytes,b)}},before,domain)).rejects.toThrow("could not be verified");
    await expect(verifyChatRecipients(recipients,{...included,command_hash:"wrong"},domain)).rejects.toThrow("refreshed");
    const unauthorized=await encodeChatCommand(chain,domain.contract,b.getAddress(),next,Date.now()+600000);
    await expect(verifyChatRecipients({...recipients,transition:{statement:toBase64url(unauthorized),signature:await signChatCommand(unauthorized,b)}},before,domain)).rejects.toThrow("not authorized");
  });
  it("applies signed revocations immediately and rotates only when a channel's delivery audience changes",async()=>{
    const g=newChatGroup(a.getAddress(),"Builders",[b.getAddress()]);g.revision=2;
    const alice=await createChatCrypto(chain,a,"A"),bob=await createChatCrypto(chain,b,"B"),devices=[alice.device,bob.device],channel=g.channels[0]!;
    const epoch=chatDeliveryEpoch(g,channel.id,devices,2),renamed=structuredClone(g);renamed.name="New name";renamed.revision++;
    expect(chatDeliveryEpoch(renamed,channel.id,devices,2)).toBe(epoch);
    expect(chatDeliveryEpoch(renamed,channel.id,devices)).not.toBe(chatDeliveryEpoch(g,channel.id,devices));
    const next=structuredClone(g);next.channels[0]!.permissions.view={everyone:false,tags:[],people:[a.getAddress()]};
    const domain={chainId:chain,contract:c.getAddress()},bytes=await encodeChatCommand(chain,domain.contract,a.getAddress(),next,Date.now()+600000);
    const recipients:ChatRecipients={group:g,channel,devices,epoch,deliveryVersion:2,unavailable:[],transition:{statement:toBase64url(bytes),signature:await signChatCommand(bytes,a)}};
    await expect(verifyChatRecipients(recipients,{revision:2,state:chatLedgerState(g)},domain)).rejects.toThrow("removed");
    const restricted={...recipients,devices:[alice.device],epoch:chatDeliveryEpoch(g,channel.id,[alice.device],2)};
    expect(restricted.epoch).not.toBe(epoch);
    await expect(verifyChatRecipients(restricted,{revision:2,state:chatLedgerState(g)},domain)).resolves.toBeUndefined();
    expect(chatAudienceKey(restricted)).not.toBe(chatAudienceKey({...restricted,transition:undefined}));
  });
});

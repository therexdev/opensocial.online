import {
  chatId, chatDigest, createChatCrypto, replenishChatPrekeys, signChat, encryptChatEvent, decryptChatEvent,
  encryptChatFile,decryptChatFile,encodeChatCommand,signChatCommand,toBase64url,fromBase64url,verifyPreparedChatCommand,verifyChatRecipients,verifyChatAdmission,directChatGroup,chatAudienceKey,chatRecordMatches,
  CHAT_MAX_TEXT,type Identity,type ChatGroup,type ChatChannel,type ChatMessage,type ChatWireEvent,type ChatPlainEvent,type ChatAction,type ChatRecipients,type ChatAttachment,type ChatPrekey,
} from "@osp/sdk";
import { ChatLocalStore,roomKey,type ChatFile,type ChatPending,type ChatRoomCache } from "./store";
import {deriveAesKey,encryptJson,decryptJson,type EncryptedRecord} from "../../vault/encryptedStore";
export interface RelayGroup extends ChatGroup {joinRequests?:number;counts?:Record<string,{last:number;unread:number}>;pending?:boolean;updating?:boolean;failure?:string;preferences?:{muted?:boolean;archived?:boolean;pinned?:boolean}}
export interface ChatSnapshot {groups:RelayGroup[];rooms:Record<string,ChatRoomCache>;ready:boolean;connected:boolean;error:string;pending:number;blocked:string[];deviceId?:string}
export const emptyChatSnapshot=():ChatSnapshot=>({groups:[],rooms:{},ready:false,connected:false,error:"",pending:0,blocked:[]});
export class ChatApiError extends Error {constructor(public status:number,public code:string,message:string){super(message);}}
export class ChatService {
  snapshot=emptyChatSnapshot();private alive=true;private token="";private authJob?:Promise<void>;private syncing=false;private again=false;private flushing=false;
  private active?:{group:string;channel:string};private timer?:ReturnType<typeof setInterval>;private stream?:AbortController;
  private roomJobs=new Map<string,Promise<void>>();private roomAgain=new Set<string>();private keysJob?:Promise<void>;
  private health?:{chainId:string;groupContract:string;maxFileBytes:number;groupDiscoveryVersion?:number;admissionAuthority?:string};private typingAt=0;private verifiedEpochs=new Set<string>();
  constructor(readonly me:Identity,readonly chainId:string,readonly base:string,readonly store:ChatLocalStore,readonly onChange:(s:ChatSnapshot)=>void,private readonly fetchFn:typeof fetch=fetch,private readonly chainRecord?:(contract:string,group:string)=>Promise<any>){this.fetchFn=fetchFn.bind(globalThis);}
  check(){this.store.check();if(!this.alive)throw Error("Messaging stopped");}
  private emit(patch:Partial<ChatSnapshot>={}){if(!this.alive)return;this.snapshot={...this.snapshot,...patch};this.onChange(this.snapshot);}
  private async cached(initial=false){await this.store.edit(async data=>{this.emit({...(initial&&{groups:structuredClone(data.groups) as RelayGroup[]}),rooms:structuredClone(data.rooms),pending:data.outbox.length,deviceId:data.crypto?.device.id});});}
  async start(){
    try{
      await this.store.edit(async(data,save)=>{if(!data.crypto)data.crypto=await createChatCrypto(this.chainId,this.me.signer,`${/Mobile|Android|iPhone/i.test(navigator.userAgent)?"Phone":"Browser"} · ${new Date().toLocaleDateString()}`);await save();});
      await this.cached(true);await this.connect();
    }catch(e){this.emit({error:(e as Error).message});}
    if(this.alive)this.timer=setInterval(()=>void this.sync(),5000);
  }
  stop(){this.alive=false;this.stream?.abort();clearInterval(this.timer);this.token="";}
  private async raw(path:string,init:RequestInit={}):Promise<any>{
    this.check();const response=await this.fetchFn(`${this.base}${path}`,{...init,cache:"no-store",headers:{...(init.body&&!(init.body instanceof Uint8Array)?{"Content-Type":"application/json"}:{}),...(this.token?{Authorization:`Bearer ${this.token}`} : {}),...init.headers},credentials:"omit",signal:init.signal??AbortSignal.timeout(25000)});
    if(!response.ok){const data=await response.json().catch(()=>({}));throw new ChatApiError(response.status,data.error??"unavailable",data.message??"Chats are reconnecting. Your draft is safe.");}
    return response.json();
  }
  async api(path:string,body?:unknown,method=body===undefined?"GET":"POST"):Promise<any>{
    if(!this.token&&!path.startsWith("/health"))await this.connect();
    try{return await this.raw(path,{method,...(body!==undefined&&{body:JSON.stringify(body)})});}
    catch(e){if(e instanceof ChatApiError&&e.status===401){this.token="";await this.connect();return this.raw(path,{method,...(body!==undefined&&{body:JSON.stringify(body)})});}throw e;}
  }
  async connect():Promise<void>{
    if(this.authJob)return this.authJob;
    this.authJob=(async()=>{
      this.health=await this.raw("/health");if(this.health!.chainId!==this.chainId)throw Error("The messaging service is connected to a different network.");
      const device=await this.store.edit(async d=>d.crypto!.device);
      const challenge=await this.raw("/challenge",{method:"POST",body:JSON.stringify({account:this.me.account})});
      const signature=await signChat(this.chainId,"login",{nonce:challenge.nonce,device:device.id,expires:challenge.expires},this.me.signer);
      const session=await this.raw("/session",{method:"POST",body:JSON.stringify({nonce:challenge.nonce,device,signature})});
      this.check();this.token=session.token;
      await this.publishKeys();this.emit({ready:true,connected:true,error:""});
      void this.live();
    })().finally(()=>{this.authJob=undefined;});
    await this.authJob;void this.sync();
  }
  private async publishKeys(){
    const keys=await this.store.edit(async d=>d.crypto!.prekeys);
    const response=await this.raw("/prekeys",{method:"POST",body:JSON.stringify({keys})});
    if(response.remaining<16){
      const newKeys=await this.store.edit(async(d,save)=>{await replenishChatPrekeys(d.crypto!,this.chainId,this.me.signer,32-response.remaining);await save();return d.crypto!.prekeys;});
      await this.raw("/prekeys",{method:"POST",body:JSON.stringify({keys:newKeys})});
    }
  }
  private async live(){
    this.stream?.abort();const stream=new AbortController();this.stream=stream;
    try{
      const response=await this.fetchFn(`${this.base}/updates`,{headers:{Authorization:`Bearer ${this.token}`},signal:stream.signal,credentials:"omit",cache:"no-store"});if(!response.ok||!response.body)throw Error("Live connection interrupted");
      const reader=response.body.getReader(),decoder=new TextDecoder();let buffer="";
      while(this.alive&&!stream.signal.aborted){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let boundary;
        while((boundary=buffer.indexOf("\n\n"))>=0){const frame=buffer.slice(0,boundary);buffer=buffer.slice(boundary+2);if(frame.startsWith("data:"))void this.sync();}
      }
    }catch{/* The polling fallback keeps working; retries never discard drafts. */}
    finally{if(this.alive&&this.stream===stream&&!stream.signal.aborted)setTimeout(()=>{if(this.alive)void this.live();},3000);}
  }
  async sync(){
    if(!this.alive)return;if(this.syncing){this.again=true;return;}this.syncing=true;
    try{
      if(!this.token)await this.connect();
      const result=await this.api("/groups");
      this.emit({groups:result.groups,blocked:result.blocked,ready:true,connected:true,error:""});
      await this.store.edit(async d=>{d.groups=result.groups;});
      for(const g of result.groups as RelayGroup[])for(const c of g.channels){
        if(g.pending)continue;
        const cached=this.snapshot.rooms[roomKey(g.id,c.id)],latest=g.counts?.[c.id]?.last??0;
        if((this.active?.group===g.id&&this.active.channel===c.id)||latest>(cached?.cursor??0))void this.refreshRoom(g.id,c.id).catch(()=>{});
      }
      if(!this.keysJob)this.keysJob=this.publishKeys().catch(()=>{}).finally(()=>{this.keysJob=undefined;});
      void this.flush();
    }catch(e){if(this.alive)this.emit({connected:false,error:(e as Error).message});}
    finally{this.syncing=false;if(this.again&&this.alive){this.again=false;queueMicrotask(()=>void this.sync());}}
  }
  private refreshRoom(group:string,channel:string):Promise<void>{
    const key=roomKey(group,channel),running=this.roomJobs.get(key);
    if(running){this.roomAgain.add(key);return running;}
    const job=this.loadRoom(group,channel).finally(()=>{this.roomJobs.delete(key);if(this.alive&&this.roomAgain.delete(key))void this.refreshRoom(group,channel).catch(()=>{});});
    this.roomJobs.set(key,job);return job;
  }
  async open(group:string,channel:string){this.active={group,channel};await this.refreshRoom(group,channel);await this.read(group,channel);}
  closeRoom(){this.active=undefined;}
  async read(group:string,channel:string){const room=this.snapshot.rooms[roomKey(group,channel)];if(room)await this.api(`/groups/${encodeURIComponent(group)}/channels/${encodeURIComponent(channel)}/read`,{sequence:room.cursor}).catch(()=>{});}
  private emptyRoom():ChatRoomCache{return {messages:[],cursor:0,oldest:0,hasMore:false,events:{}};}
  async loadRoom(group:string,channel:string,older=false){
    const key=roomKey(group,channel),cached=this.snapshot.rooms[key];
    const query=older&&cached?.oldest?`?before=${cached.oldest}`:cached?.cursor?`?after=${cached.cursor}`:"";
    const path=`/groups/${encodeURIComponent(group)}/channels/${encodeURIComponent(channel)}`;
    const result=await this.api(`${path}/events${query}`);
    for(const event of result.events as ChatWireEvent[]){
      let grant:ChatWireEvent|undefined;
      const needed=await this.store.edit(async d=>!d.crypto!.incoming[event.groupSession]&&event.recipients.includes(d.crypto!.device.id));
      if(needed&&!event.keys.length){try{grant=(await this.api(`${path}/keys/${encodeURIComponent(event.groupSession)}`)).event;}catch{continue;}}
      await this.store.edit(async d=>{
        if(!event.recipients.includes(d.crypto!.device.id))return;
        const room=d.rooms[key]??=this.emptyRoom();
        // Actions are idempotent; replay them when older target messages enter the cache.
        if(room.events[event.id]&&event.action==="message")return;
        const copy=structuredClone(d.crypto!);
        try{const body=await decryptChatEvent(copy,this.chainId,event,grant);this.apply(room,event,body);d.crypto=copy;room.events[event.id]=true;}
        catch(e){this.emit({error:`A message could not be verified: ${(e as Error).message}`});}
      });
    }
    await this.store.edit(async d=>{
      const room=d.rooms[key]??=this.emptyRoom();room.cursor=Math.max(room.cursor,result.cursor);room.typing=result.typing;
      if(!query.startsWith("?after")){room.oldest=result.oldest;room.hasMore=result.hasMore;}
      // Ciphertext history remains on the relay; cap only the current browser's render cache.
      if(!older&&room.messages.length>600)room.messages=room.messages.slice(-600);
    });await this.cached();
  }
  private apply(room:ChatRoomCache,e:ChatWireEvent,body:ChatPlainEvent){
    const target=room.messages.find(m=>m.id===e.target);
    if(e.action!=="message"&&e.action!=="delete"&&e.sequence){
      const key=e.action==="pin"?"pin":e.action==="reaction"?`react:${e.target}:${e.sender}:${body.reaction}`:`edit:${e.target}`;
      const versions=room.versions??={};if((versions[key]??0)>e.sequence)return;
      if(target||e.action==="pin")versions[key]=e.sequence;
    }
    if(e.action==="message"){
      if(!body.content||typeof body.content.text!=="string"||body.content.text.length>CHAT_MAX_TEXT)throw Error("Invalid message body");
      const found=room.messages.find(m=>m.id===e.id);
      if(found){Object.assign(found,{sequence:e.sequence??0,state:"sent",error:undefined});}
      else room.messages.push({...body.content,id:e.id,sender:e.sender,device:e.device,createdAt:e.createdAt,sequence:e.sequence??0,reactions:{},state:"sent"});
    }else if(e.action==="edit"&&target&&body.content&&e.sender===target.sender&&!target.deleted){Object.assign(target,body.content,{edited:true});}
    else if(e.action==="delete"&&target){target.deleted=true;target.text="";target.linkPreview=null;target.attachments=[];target.reactions={};}
    else if(e.action==="reaction"&&target&&!target.deleted&&typeof body.reaction==="string"&&body.reaction.length<=32){
      const members=(target.reactions[body.reaction]??[]).filter(a=>a!==e.sender);if(body.active)members.push(e.sender);if(members.length)target.reactions[body.reaction]=members;else delete target.reactions[body.reaction];
    }else if(e.action==="pin"){room.pin=body.active?e.target:room.pin===e.target?undefined:room.pin;}
    room.messages.sort((a,b)=>(a.sequence||Number.MAX_SAFE_INTEGER)-(b.sequence||Number.MAX_SAFE_INTEGER)||a.createdAt-b.createdAt);
  }
  async send(group:string,channel:string,body:ChatPlainEvent,action:ChatAction="message",target?:string){
    if((body.content?.text.length??0)>CHAT_MAX_TEXT)throw Error(`Messages can contain up to ${CHAT_MAX_TEXT.toLocaleString()} characters.`);
    const device=this.snapshot.deviceId;if(!device)throw Error("Messaging is initializing. Please keep your draft and try again.");
    const pending:ChatPending={header:{id:chatId(),group,channel,sender:this.me.account,device,action,...(target&&{target}),createdAt:Date.now()},body,attempts:0};
    await this.store.queue(drafts=>drafts.push(pending));
    const key=roomKey(group,channel),room=structuredClone(this.snapshot.rooms[key]??this.emptyRoom());
    if(action==="message"&&body.content)room.messages.push({...body.content,id:pending.header.id,sender:this.me.account,device,createdAt:pending.header.createdAt,sequence:0,state:"queued",reactions:{}});
    else this.apply(room,{...pending.header,epoch:"",identityKey:"",groupSession:"",ciphertext:"",keys:[],recipients:[],signature:""},body);
    this.emit({rooms:{...this.snapshot.rooms,[key]:room},pending:this.snapshot.pending+1});void this.flush();return pending.header.id;
  }
  async flush(){
    if(!this.alive||this.flushing||!this.token)return;this.flushing=true;
    try{
      const drafts=await this.store.queue(ds=>structuredClone(ds));
      if(drafts.length){await this.store.edit(async d=>{for(const p of drafts)if(!d.outbox.some(o=>o.header.id===p.header.id)){
        d.outbox.push(p);const room=d.rooms[roomKey(p.header.group,p.header.channel)]??=this.emptyRoom();
        if(p.header.action==="message"&&p.body.content&&!room.messages.some(m=>m.id===p.header.id))room.messages.push({...p.body.content,id:p.header.id,sender:this.me.account,device:p.header.device,createdAt:p.header.createdAt,sequence:0,reactions:{},state:"queued"});
        else if(p.header.action!=="message")this.apply(room,{...p.header,identityKey:"",epoch:"",groupSession:"",ciphertext:"",keys:[],recipients:[],signature:""},p.body);
      }});await this.store.queue(ds=>{for(let i=ds.length-1;i>=0;i--)if(drafts.some(d=>d.header.id===ds[i]!.header.id))ds.splice(i,1);});}
      const pending=await this.store.edit(async d=>d.outbox.filter(p=>!p.nextAttempt||p.nextAttempt<Date.now()).slice(0,20));
      for(const item of pending){
        if(!this.alive)break;
        try{
          let wire=item.wire;
          if(!wire){
            const recipients:ChatRecipients=await this.api(`/groups/${encodeURIComponent(item.header.group)}/channels/${encodeURIComponent(item.header.channel)}/recipients?delivery=2`);
            const audienceKey=chatAudienceKey(recipients);
            if(!this.verifiedEpochs.has(audienceKey)){
              if(recipients.group.kind==="group"){
                if(!this.chainRecord)throw Error("Group permission verification is unavailable.");
                await verifyChatRecipients(recipients,await this.chainRecord(this.health!.groupContract,item.header.group),{chainId:this.chainId,contract:this.health!.groupContract});
              }else{
                const peers=recipients.group.members.map(m=>m.account),peer=peers.find(a=>a!==this.me.account);
                if(peers.length!==2||!peer||!peers.includes(this.me.account)||directChatGroup(this.me.account,peer).id!==item.header.group||recipients.devices.some(d=>!peers.includes(d.account)))throw Error("The conversation recipients could not be verified.");
              }
              if(this.verifiedEpochs.size>200)this.verifiedEpochs.clear();this.verifiedEpochs.add(audienceKey);
            }
            if(recipients.group.kind==="direct"&&recipients.unavailable.length)throw new ChatApiError(409,"members_not_ready","Waiting for this person to open the updated app once. Your message is queued.");
            // Network key exchange must not hold the device's crypto/storage lock:
            // group updates, incoming messages and drafts need that lock too.
            const missing=await this.store.edit(async d=>recipients.devices.filter(device=>device.id!==d.crypto!.device.id&&d.crypto!.pairs[device.id]?.identityKey!==device.identityKey));
            const claims=new Map<string,ChatPrekey>();
            for(let offset=0;offset<missing.length;offset+=4)await Promise.all(missing.slice(offset,offset+4).map(async device=>{
              const result=await this.api("/claim",{group:item.header.group,channel:item.header.channel,device:device.id,claim:chatDigest([item.header.id,device.id])});claims.set(device.id,result.key);
            }));
            wire=await this.store.edit(async(d,save)=>{
              const current=d.outbox.find(p=>p.header.id===item.header.id);if(!current)throw Error("Message no longer queued");
              if(!current.wire)current.wire=await encryptChatEvent(d.crypto!,this.chainId,this.me.signer,recipients,current.header,current.body,async device=>{const key=claims.get(device.id);if(!key)throw Error("Refreshing this member's encryption key");return key;});
              await save();return current.wire;
            });
          }
          const response=await this.api("/events",wire);
          await this.store.edit(async d=>{const index=d.outbox.findIndex(p=>p.header.id===item.header.id);if(index>=0)d.outbox.splice(index,1);this.apply(d.rooms[roomKey(item.header.group,item.header.channel)]??=this.emptyRoom(),response.event,item.body);});
        }catch(e){
          await this.store.edit(async d=>{
            const p=d.outbox.find(p=>p.header.id===item.header.id);if(!p)return;p.attempts++;p.error=(e as Error).message;
            const permanent=e instanceof ChatApiError&&[400,403,404].includes(e.status);
            if(e instanceof ChatApiError&&e.code==="stale_recipients"){p.wire=undefined;delete d.crypto!.outgoing[roomKey(p.header.group,p.header.channel)];}
            p.nextAttempt=permanent?Number.MAX_SAFE_INTEGER:Date.now()+Math.min(60000,1500*2**Math.min(p.attempts,5));
            const message=d.rooms[roomKey(p.header.group,p.header.channel)]?.messages.find(m=>m.id===p.header.id);if(message){message.state=permanent?"failed":"queued";message.error=p.error;}
          });
        }
        await this.cached();
      }
    }finally{this.flushing=false;if(this.alive){const remaining=await this.store.queue(ds=>ds.length).catch(()=>0);if(remaining)queueMicrotask(()=>void this.flush());}}
  }
  async retry(message:string){await this.store.edit(async d=>{const p=d.outbox.find(p=>p.header.id===message);if(p){p.nextAttempt=0;p.error=undefined;}});void this.flush();}
  async retryGroup(id:string){await this.api(`/groups/${encodeURIComponent(id)}/retry`,{});await this.sync();}
  async direct(peer:string):Promise<RelayGroup>{const result=await this.api("/direct",{peer});await this.sync();return result.group;}
  async adminGroup(id:string):Promise<ChatGroup>{
    const group=(await this.api(`/groups/${encodeURIComponent(id)}/admin`)).group as ChatGroup;
    if(!this.chainRecord||!this.health||!await chatRecordMatches(group,await this.chainRecord(this.health.groupContract,id)))throw Error("These settings do not match the confirmed group record. Refresh before editing.");
    return group;
  }
  get discoveryReady(){return this.health?.groupDiscoveryVersion===1;}
  async saveGroup(group:ChatGroup){
    if(!this.health)await this.connect();
    if(group.discovery){
      if(!this.discoveryReady)throw Error("Group discovery is being updated. Please try again shortly.");
      group={...group,admissionAuthority:group.discovery.approval==="automatic"&&(group.discovery.listed||group.discovery.links)?this.health!.admissionAuthority:undefined};
    }
    const statement=await encodeChatCommand(this.chainId,this.health!.groupContract,this.me.account,group,Date.now()+12*60*60_000);
    const signature=await signChatCommand(statement,this.me.signer);
    await this.api("/groups/propose",{group,statement:toBase64url(statement),signature});await this.sync();
  }
  async joinGroup(id:string,invite?:string):Promise<{state:string;id:string}>{
    const prepared=await this.api(`/groups/${encodeURIComponent(id)}/join`,{invite});
    if(prepared.state!=="prepared")return prepared;
    if(!this.chainRecord||!this.health)throw Error("Group verification is unavailable. Please reconnect.");
    const record=await this.chainRecord(this.health.groupContract,id),bytes=fromBase64url(prepared.statement);
    await verifyPreparedChatCommand(bytes,{chainId:this.chainId,contract:this.health.groupContract,actor:this.me.account,group:id},record,{join:true});
    if(!await verifyChatAdmission(bytes,prepared.admissionSignature,record.state))throw Error("The group invitation could not be verified. Nothing was signed.");
    const result=await this.api(`/groups/${encodeURIComponent(id)}/apply-join`,{proposal:prepared.proposal,signature:await signChatCommand(bytes,this.me.signer)});await this.sync();return result;
  }
  async approveJoin(id:string,account:string){
    const group=await this.adminGroup(id),requests=await this.api(`/groups/${encodeURIComponent(id)}/requests`);
    if(!requests.requests.some((r:any)=>r.account===account&&r.status==="pending"))throw Error("This request is no longer waiting for approval.");
    if(!group.members.some(m=>m.account===account))group.members.push({account,tags:[]});await this.saveGroup(group);
  }
  async saveChannel(group:ChatGroup,channel:ChatChannel){
    if(group.owner===this.me.account){const full=await this.adminGroup(group.id);const index=full.channels.findIndex(c=>c.id===channel.id);if(index>=0)full.channels[index]=channel;else full.channels.push(channel);return this.saveGroup(full);}
    const prepared=await this.api(`/groups/${encodeURIComponent(group.id)}/prepare-channel`,{channel,revision:group.revision});
    await this.verifyPrepared(group.id,prepared.statement,{channel});
    const signature=await signChatCommand(fromBase64url(prepared.statement),this.me.signer);
    await this.api(`/groups/${encodeURIComponent(group.id)}/apply-channel`,{proposal:prepared.proposal,signature});await this.sync();
  }
  async block(peer:string,blocked=true){await this.api("/blocks",{peer,blocked});await this.sync();}
  private async verifyPrepared(group:string,statement:string,change:{channel?:ChatChannel;leave?:boolean}){if(!this.chainRecord||!this.health)throw Error("Group permission verification is unavailable.");await verifyPreparedChatCommand(fromBase64url(statement),{chainId:this.chainId,contract:this.health.groupContract,actor:this.me.account,group},await this.chainRecord(this.health.groupContract,group),change);}
  async leave(group:ChatGroup){const result=await this.api(`/groups/${encodeURIComponent(group.id)}/prepare-leave`,{});await this.verifyPrepared(group.id,result.statement,{leave:true});const signature=await signChatCommand(fromBase64url(result.statement),this.me.signer);await this.api(`/groups/${encodeURIComponent(group.id)}/apply-channel`,{proposal:result.proposal,signature});await this.sync();}
  async preferences(group:string,value:RelayGroup["preferences"]){await this.api(`/groups/${encodeURIComponent(group)}/preferences`,value);await this.sync();}
  async typing(group:string,channel:string){if(Date.now()-this.typingAt<3500)return;this.typingAt=Date.now();await this.api(`/groups/${encodeURIComponent(group)}/channels/${encodeURIComponent(channel)}/typing`,{}).catch(()=>{});}
  async upload(group:string,channel:string,file:File):Promise<ChatAttachment>{
    if(file.size>(this.health?.maxFileBytes??268435456))throw Error("This file exceeds the server's attachment limit.");
    const encrypted=encryptChatFile(new Uint8Array(await file.arrayBuffer()),file.name,file.type||"application/octet-stream");
    await this.fileRequest(`/groups/${encodeURIComponent(group)}/channels/${encodeURIComponent(channel)}/files/${encodeURIComponent(encrypted.attachment.id)}`,{method:"PUT",headers:{"Content-Type":"application/octet-stream","X-Chat-Digest":encrypted.attachment.digest},body:encrypted.ciphertext as BodyInit,signal:AbortSignal.timeout(180000)});
    return encrypted.attachment;
  }
  private async fileRequest(path:string,init:RequestInit={}):Promise<Response>{
    if(!this.token)await this.connect();
    const send=()=>{this.check();return this.fetchFn(`${this.base}${path}`,{...init,headers:{...init.headers,Authorization:`Bearer ${this.token}`},signal:init.signal??AbortSignal.timeout(120000),credentials:"omit"});};
    let response=await send();if(response.status===401){this.token="";await this.connect();response=await send();}
    if(!response.ok){const data=await response.json().catch(()=>({}));throw new ChatApiError(response.status,data.error??"attachment_unavailable",data.message??"Attachment could not be loaded. Please retry.");}
    this.check();return response;
  }
  async attachment(attachment:ChatAttachment):Promise<Blob>{
    const response=await this.fileRequest(`/files/${encodeURIComponent(attachment.id)}`);
    const bytes=decryptChatFile(new Uint8Array(await response.arrayBuffer()),attachment);return new Blob([bytes as BlobPart],{type:attachment.mime});
  }
  async saveDraft(group:string,channel:string,draft:{text:string;attachments:ChatAttachment[];linkPreview?:import("@osp/sdk").ChatContent["linkPreview"]}){await this.store.edit(async d=>{(d.composers??={})[roomKey(group,channel)]=draft;});}
  async loadDraft(group:string,channel:string){return this.store.edit(async d=>d.composers?.[roomKey(group,channel)]);}
  async exportHistory(){
    const contents=await this.store.edit(async d=>({version:1,account:this.me.account,chain:this.chainId,rooms:d.rooms}));
    const key=await deriveAesKey(this.me.seed,`osp.chat.history.v1:${this.chainId}:${this.me.account}`);
    const backup=await encryptJson(key,contents);this.check();
    const url=URL.createObjectURL(new Blob([JSON.stringify({type:"osp-chat-history",version:1,encrypted:backup})],{type:"application/json"}));
    const a=document.createElement("a");a.href=url;a.download=`OpenSocial-Chat-History-${new Date().toISOString().slice(0,10)}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  async importHistory(file:File){
    if(file.size>50*1024*1024)throw Error("The history file is too large.");const envelope=JSON.parse(await file.text());
    if(envelope.type!=="osp-chat-history"||envelope.version!==1)throw Error("Choose an Open Social encrypted chat history file.");
    const key=await deriveAesKey(this.me.seed,`osp.chat.history.v1:${this.chainId}:${this.me.account}`);
    const restored=await decryptJson<{version:number;account:string;chain:string;rooms:Record<string,ChatRoomCache>}>(key,envelope.encrypted as EncryptedRecord);
    if(restored.version!==1||restored.account!==this.me.account||restored.chain!==this.chainId)throw Error("This history belongs to another account or network.");
    await this.store.edit(async d=>{for(const [id,saved]of Object.entries(restored.rooms)){
      if(!Array.isArray(saved.messages))throw Error("Invalid history file");
      const room=d.rooms[id]??=this.emptyRoom();const ids=new Set(room.messages.map(m=>m.id));
      for(const m of saved.messages)if(typeof m.id==="string"&&typeof m.text==="string"&&!ids.has(m.id)){room.messages.push(m);ids.add(m.id);}
      room.messages.sort((a,b)=>a.sequence-b.sequence);room.cursor=Math.max(room.cursor,saved.cursor);room.pin??=saved.pin;
    }});await this.cached();
  }
}

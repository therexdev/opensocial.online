import {LinkPreview} from "../links/LinkPreview";
import {ChatPullRequestCard,StoredChatLinkPreview,useChatLinkPreview} from "./ChatLinkPreview";
import {useEffect,useRef,useState} from "react";
import {Link,useNavigate,useSearchParams} from "react-router-dom";
import {channelCan,chatCan,type ChatAttachment,type ChatChannel,type ChatGroup,type ChatMessage} from "@osp/sdk";
import {Avatar,Icon,type IconName} from "../../components/Icon";
import {useMe} from "../session";
import {useMessagePeople} from "../messages/useMessagePeople";
import {useServices} from "../../api/services";
import {resolveProfileHandle} from "../profile/profileHandle";
import {shortAddress} from "../../util/format";
import {useChat} from "./ChatProvider";
import {DiscoverGroups,GroupAdmissions} from "./Discovery";
import {ChatModal,GroupEditor,ChannelEditor,PickPerson,type People} from "./ChatSettings";
import {roomKey} from "./store";
import type {ChatService,RelayGroup} from "./service";
import {PostActionMenu,POST_CONTROL,type ActionMenuControl,type PostAction} from "../feed/PostActionMenu";
import {ChatAttachmentTray,type UploadPreview} from "./ChatAttachmentTray";
import "./chat.css";
import {useConversationViewport,keepComposerFocus} from "../conversation/viewport";
import {captureSendOrigin,revealSentMessage,type SendOrigin} from "../conversation/sendMotion";
import {canShareChatMessage,prepareChatPost,stageChatPost} from "./shareMessage";

const time=(ms:number)=>new Date(ms).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"});
const date=(ms:number)=>new Date(ms).toLocaleDateString([],{month:"short",day:"numeric"});
function ChatIcon({name,label,onClick,disabled=false}:{name:IconName;label:string;onClick:()=>void;disabled?:boolean}){return <button type="button" className="chat-icon" aria-label={label} title={label} onClick={onClick} disabled={disabled}><Icon name={name}/></button>;}
export function GroupAvatar({group,me,name}:{group:ChatGroup;me:string;name:(a:string)=>string}){
  if(group.kind==="direct"){const peer=group.members.find(m=>m.account!==me)?.account??me;return <Avatar account={peer} name={name(peer)} preview={false}/>;}
  return <span className="chat-group-avatar">{group.picture?<img src={group.picture} alt=""/>:group.name.trim().split(/\s+/).slice(0,2).map(v=>v[0]).join("").toUpperCase()||<Icon name="people"/>}</span>;
}
export function ChatRoomHeader({group,channel,me,people,typing=[],onBack,onInfo,onSearch}:{group:ChatGroup;channel:ChatChannel;me:string;people:Pick<People,"name">;typing?:string[];onBack:()=>void;onInfo:()=>void;onSearch:()=>void}){
  const {protocol}=useServices(),peer=group.kind==="direct"?group.members.find(m=>m.account!==me)?.account:undefined;
  const [verified,setVerified]=useState<{account:string;handle:string}>(),menu=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{let active=true;setVerified(undefined);if(peer&&protocol)void resolveProfileHandle(protocol,peer).then(handle=>{if(active&&handle)setVerified({account:peer,handle});}).catch(()=>{});return()=>{active=false;};},[peer,protocol]);
  useEffect(()=>{const close=(event:PointerEvent)=>{if(menu.current&&!menu.current.contains(event.target as Node))menu.current.open=false;};document.addEventListener("pointerdown",close);return()=>document.removeEventListener("pointerdown",close);},[]);
  const handle=verified&&verified.account===peer?verified.handle:undefined,topics=group.kind==="group"&&group.channels.length>1;
  const title=peer?people.name(peer):topics?channel.name:group.name;
  const secondary=typing.length?`${typing.map(people.name).join(", ")} typing…`:peer?handle?`@${handle}`:shortAddress(peer):`${topics?`${group.name} · `:""}${group.members.length} members`;
  const closeMenu=()=>{if(menu.current)menu.current.open=false;};
  return <header className="chat-room-header">
    <ChatIcon name="back" label="Back to conversations" onClick={onBack}/>
    {peer?<Avatar account={peer} name={title} preview={false}/>:<span className="chat-channel-icon">#</span>}
    <button className="chat-heading-button" onClick={onInfo}><strong>{peer&&handle&&title===shortAddress(peer)?`@${handle}`:title}</strong><small title={peer}>{secondary}</small></button>
    <div className="chat-room-actions"><ChatIcon name="search" label="Search loaded messages" onClick={onSearch}/>
      <details ref={menu} className="chat-conversation-menu" onKeyDown={event=>{if(event.key==="Escape"){closeMenu();menu.current?.querySelector("summary")?.focus();}}}>
        <summary className="chat-icon" aria-label="Conversation options" title="Conversation options"><Icon name="more"/></summary>
        <div className="chat-conversation-options"><button onClick={()=>{closeMenu();onInfo();}}><Icon name={peer?"info":"people"} size={18}/>{peer?"Conversation info":"Group info & members"}</button>{peer&&<Link onClick={closeMenu} to={`/u/${peer}`}><Icon name="profile" size={18}/>View profile</Link>}</div>
      </details>
    </div>
  </header>;
}
function Attachment({attachment,service}:{attachment:ChatAttachment;service:ChatService}){
  const ref=useRef<HTMLDivElement>(null),[url,setUrl]=useState(""),[error,setError]=useState(""),[retry,setRetry]=useState(0),[open,setOpen]=useState(false);
  const media=/^(image|video|audio)\//.test(attachment.mime);
  useEffect(()=>{let alive=true,object="";const load=()=>{void service.attachment(attachment).then(blob=>{object=URL.createObjectURL(blob);if(alive)setUrl(object);else URL.revokeObjectURL(object);}).catch(e=>{if(alive)setError(e.message);});};
    const observer=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){observer.disconnect();load();}},{rootMargin:"150px"});if(ref.current)observer.observe(ref.current);
    return()=>{alive=false;observer.disconnect();if(object)URL.revokeObjectURL(object);};
  },[attachment.id,service,retry]);
  return <div ref={ref} className={`chat-attachment ${media?"chat-media":""}`}>{error?<button onClick={()=>{setError("");setRetry(v=>v+1);}}>Retry {attachment.name}</button>:!url?<span className="chat-muted">Loading {attachment.mime.startsWith("image/")?"image":attachment.name}…</span>:attachment.mime.startsWith("image/")?<button className="chat-image-button" onClick={()=>setOpen(true)}><img src={url} alt={attachment.name} loading="lazy" draggable={false}/></button>:attachment.mime.startsWith("video/")?<video src={url} controls preload="metadata" playsInline/>:attachment.mime.startsWith("audio/")?<audio src={url} controls preload="metadata"/>:<a href={url} download={attachment.name}><Icon name="download"/><span>{attachment.name}<small>{(attachment.size/1024).toFixed(0)} KB</small></span></a>}{open&&<ChatModal title={attachment.name} onClose={()=>setOpen(false)} wide><img className="chat-full-image" src={url} alt={attachment.name}/><a className="btn btn-ghost" download={attachment.name} href={url}>Download image</a></ChatModal>}</div>;
}
function MessageText({text}:{text:string}){
  return <>{text.split(/(https?:\/\/[^\s<>]+)/g).map((part,i)=>/^https?:\/\//.test(part)?<a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a>:part)}</>;
}
export function MessageBubble({message:m,group,channel,people,service,onReply,onEdit,pinned,joinedBefore=false,joinedAfter=false}:{message:ChatMessage;group:ChatGroup;channel:ChatChannel;people:People;service:ChatService;onReply:(m:ChatMessage)=>void;onEdit:(m:ChatMessage)=>void;pinned:boolean;joinedBefore?:boolean;joinedAfter?:boolean}){
  const me=service.me.account,mine=m.sender===me,[menuOpen,setMenuOpen]=useState(false),[error,setError]=useState(""),[confirmDelete,setConfirmDelete]=useState(false),start=useRef<{x:number;y:number}|undefined>(undefined);
  const article=useRef<HTMLElement>(null),menu=useRef<ActionMenuControl>(null);
  const navigate=useNavigate(),[sharing,setSharing]=useState(false),shareBusy=useRef(false),active=useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const share=async()=>{
    if(shareBusy.current)return;shareBusy.current=true;setSharing(true);setError("");
    try{const post=await prepareChatPost(service,group,channel,m,people.name);if(active.current)navigate(`/compose?chatShare=${encodeURIComponent(stageChatPost(me,post))}`);}
    catch(e){if(active.current)setError((e as Error).message);}finally{shareBusy.current=false;if(active.current)setSharing(false);}
  };
  const action=async(kind:"reaction"|"delete"|"pin",body:any)=>{try{await service.send(group.id,channel.id,body,kind,m.id);setConfirmDelete(false);}catch(e){setError((e as Error).message);}};
  const canSend=channelCan(group,channel,me,"send"),canReact=channelCan(group,channel,me,"react"),canModerate=channelCan(group,channel,me,"moderate");
  const actions:PostAction[]=[
    ...(canReact?["❤️","👍","😂","🔥","🎉","👀"].map(emoji=>({id:`reaction-${emoji}`,label:`React ${emoji}`,group:"reaction" as const,content:<span aria-hidden="true">{emoji}</span>,run:()=>void action("reaction",{reaction:emoji,active:!m.reactions[emoji]?.includes(me)})})):[]),
    ...(canSend?[{id:"reply",label:"Reply",icon:"back" as const,run:()=>onReply(m)}]:[]),
    ...(canShareChatMessage(group,channel,m,me)?[{id:"post-open-social",label:"Post to Open Social",shortLabel:"Post",icon:"share" as const,disabled:sharing,run:()=>void share()}]:[]),
    ...(mine&&canSend?[{id:"edit",label:"Edit",icon:"edit" as const,run:()=>onEdit(m)}]:[]),
    ...(canModerate?[{id:"pin",label:pinned?"Unpin":"Pin",icon:"layers" as const,run:()=>void action("pin",{active:!pinned})}]:[]),
    ...(mine||canModerate?[{id:"remove",label:"Remove",icon:"close" as const,run:()=>setConfirmDelete(true)}]:[]),
  ];
  return <article ref={article} tabIndex={-1} id={`chat-message-${m.id}`} className={`chat-message ${mine?"is-mine":""} ${m.deleted?"is-deleted":""} ${joinedBefore?"is-continued":""} ${joinedAfter?"continues":""}`} onTouchStart={e=>{start.current=undefined;if(e.touches.length!==1||e.target instanceof Element&&e.target.closest(`${POST_CONTROL},[data-no-swipe]`))return;start.current={x:e.touches[0]!.clientX,y:e.touches[0]!.clientY};}} onTouchCancel={()=>{start.current=undefined;}} onTouchEnd={e=>{const end=e.changedTouches[0];if(!e.defaultPrevented&&!menuOpen&&start.current&&end&&end.clientX-start.current.x>65&&Math.abs(end.clientY-start.current.y)<35&&canSend&&!m.deleted)onReply(m);start.current=undefined;}}>
    {!mine&&group.kind==="group"&&(joinedAfter?<span className="chat-avatar-space"/>:<Avatar account={m.sender} name={people.name(m.sender)} preview={false}/>)}<div className="chat-bubble-wrap"><div className="chat-bubble">
    {!mine&&group.kind==="group"&&!joinedBefore&&<div className="chat-author"><strong>{people.name(m.sender)}</strong>{group.members.find(v=>v.account===m.sender)?.tags.slice(0,2).map(id=>{const t=group.tags.find(t=>t.id===id);return t?<span className="chat-tag" key={id} style={{color:t.color}}>{t.name}</span>:null;})}</div>}
    {!m.deleted&&m.replyTo&&<button className="chat-reply-quote" onClick={()=>document.getElementById(`chat-message-${m.replyTo}`)?.scrollIntoView({behavior:"smooth",block:"center"})}><strong>{m.replyAuthor?people.name(m.replyAuthor):"Reply"}</strong><span>{m.replyPreview||"Attachment"}</span></button>}
    {!m.deleted&&m.attachments?.map(a=><Attachment key={a.id} attachment={a} service={service}/>)}
    <div className="chat-message-text">{m.deleted?"Message removed":<MessageText text={m.text}/>}<span className="chat-message-meta">{pinned&&<span title="Pinned"><Icon name="layers" size={11}/></span>}{m.edited&&<span>edited</span>}<time dateTime={new Date(m.createdAt).toISOString()}>{time(m.createdAt)}</time>{mine&&<span aria-label={m.state==="sent"?"Sent":m.state==="failed"?"Not sent":"Sending"} title={m.state==="sent"?"Saved and available to recipients":m.error??"Queued on this device"}><Icon name={m.state==="sent"?"check":m.state==="failed"?"info":"clock"} size={13}/></span>}</span></div>
    {!m.deleted&&<StoredChatLinkPreview raw={m.linkPreview} text={m.text} hasMedia={!!m.attachments?.length}/>}
    {!m.deleted&&Object.keys(m.reactions).length>0&&<div className="chat-reactions">{Object.entries(m.reactions).map(([emoji,accounts])=><button key={emoji} className={accounts.includes(me)?"selected":""} disabled={!canReact} title={accounts.map(people.name).join(", ")} onClick={()=>void action("reaction",{reaction:emoji,active:!accounts.includes(me)})}>{emoji}<span>{accounts.length}</span></button>)}</div>}
    </div>{!m.deleted&&actions.length>0&&<button className="chat-bubble-menu" aria-label={`Actions for message from ${people.name(m.sender)}`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={e=>menu.current?.open(e.currentTarget)}><Icon name="more" size={18}/></button>}
    {m.state==="failed"&&<button className="chat-send-status" onClick={()=>void service.retry(m.id)}>Not sent · retry</button>}{sharing&&<p role="status" className="chat-muted">Preparing post…</p>}{error&&<p role="alert" className="chat-error">{error}</p>}</div>
    <PostActionMenu host={article} control={menu} actions={actions} disabled={m.deleted||!actions.length} variant="message" label="Message actions" onOpenChange={setMenuOpen}/>
    {confirmDelete&&<ChatModal title="Remove this message?" onClose={()=>setConfirmDelete(false)}><div className="chat-form"><p>The message will disappear from this conversation. Recipients may already have saved it.</p><footer><button className="btn btn-ghost" onClick={()=>setConfirmDelete(false)}>Cancel</button><button className="btn btn-danger" onClick={()=>void action("delete",{})}>Remove message</button></footer></div></ChatModal>}
  </article>;
}
export const sameMessageRun=(a:ChatMessage|undefined,b:ChatMessage|undefined)=>!!a&&!!b&&!a.deleted&&!b.deleted&&a.sender===b.sender&&b.createdAt>=a.createdAt&&b.createdAt-a.createdAt<300000&&date(a.createdAt)===date(b.createdAt);

function Composer({service,group,channel,reply,edit,clear,people,onSent}:{onSent:(id:string,origin?:SendOrigin)=>void;service:ChatService;group:ChatGroup;channel:ChatChannel;reply?:ChatMessage;edit?:ChatMessage;clear:()=>void;people:People}){
  const [text,setTextValue]=useState(""),[attachments,setAttachments]=useState<ChatAttachment[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(""),[recording,setRecording]=useState(false),[emoji,setEmoji]=useState(false),input=useRef<HTMLTextAreaElement>(null),files=useRef<HTMLInputElement>(null),recorder=useRef<MediaRecorder|undefined>(undefined),[loaded,setLoaded]=useState(false),draft=useRef<{text:string;attachments:ChatAttachment[];linkPreview?:ChatMessage["linkPreview"]}>({text:"",attachments:[]});
  const link=useChatLinkPreview(text,attachments.length>0||busy);
  const dirty=useRef(false),wasEditing=useRef(false),sending=useRef(false),liveText=useRef(""),editView=useRef(edit),draftPending=useRef(false),draftReadable=useRef(false);
  const setText=(value:string)=>{liveText.current=value;setTextValue(value);};
  const restoreDraft=(saved:typeof draft.current)=>{setText(saved.text);setAttachments(saved.attachments);link.restore(saved.linkPreview,saved.text);};
  const changeText=(value:string)=>{if(!edit)dirty.current=true;link.onTextChange(value);setText(value);};
  editView.current=edit;
  const [uploads,setUploads]=useState<UploadPreview[]>([]),sources=useRef(new Map<string,File>()),uploading=useRef(false),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;sources.current.clear();};},[]);
  useEffect(()=>{const retained=new Set(attachments.map(attachment=>attachment.id));for(const id of sources.current.keys())if(!retained.has(id))sources.current.delete(id);},[attachments]);
  const persistDraft=()=>{
    if(!draftPending.current)return;
    draftPending.current=false;
    void service.saveDraft(group.id,channel.id,draft.current).catch(()=>{draftPending.current=true;});
  };
  useEffect(()=>{
    let alive=true;
    void service.loadDraft(group.id,channel.id).then(saved=>{
      if(!alive)return;
      draftReadable.current=true;
      if(saved&&!dirty.current){draft.current=saved;if(!editView.current)restoreDraft(saved);}
    }).catch(()=>{}).finally(()=>{if(alive)setLoaded(true);});
    return()=>{alive=false;persistDraft();};
  },[service,group.id,channel.id]);
  useEffect(()=>{
    if(edit||wasEditing.current||(!draftReadable.current&&!dirty.current))return;
    const previous=draft.current;
    const sameAttachments=previous.attachments===attachments||(!previous.attachments.length&&!attachments.length);
    if(previous.text!==text||!sameAttachments||previous.linkPreview!==link.stored){
      draft.current={text,attachments,linkPreview:link.stored};
      draftPending.current=true;
    }
    if(!loaded||!draftPending.current)return;
    const timer=setTimeout(persistDraft,300);
    return()=>clearTimeout(timer);
  },[text,attachments,link.stored,loaded,edit,service,group.id,channel.id]);
  useEffect(()=>{if(edit){restoreDraft({text:edit.text,attachments:edit.attachments??[],linkPreview:edit.linkPreview});input.current?.focus();}else if(wasEditing.current){restoreDraft(draft.current);}wasEditing.current=!!edit;},[edit?.id]);
  useEffect(()=>{if(reply)input.current?.focus();},[reply?.id]);
  useEffect(()=>{const el=input.current;if(el){el.style.height="auto";el.style.height=`${Math.min(el.scrollHeight,140)}px`;}},[text]);
  useEffect(()=>()=>{if(recorder.current?.state==="recording"){recorder.current.onstop=null;recorder.current.stop();recorder.current.stream.getTracks().forEach(t=>t.stop());}},[]);
  const canSend=channelCan(group,channel,service.me.account,"send"),canUpload=channelCan(group,channel,service.me.account,"upload");
  async function upload(list:File[]){
    if(!list.length||uploading.current)return;
    uploading.current=true;if(!edit)dirty.current=true;setBusy(true);setError("");
    try{
      if(list.length+attachments.length>8)throw Error("Attach up to 8 files at a time.");
      const previews=list.map((file,index)=>({id:`upload-${index}`,file}));setUploads(previews);
      for(const preview of previews){
        const attachment=await service.upload(group.id,channel.id,preview.file);
        if(!mounted.current)return;
        sources.current.set(attachment.id,preview.file);setAttachments(current=>[...current,attachment]);
        setUploads(current=>current.filter(upload=>upload.id!==preview.id));
      }
    }catch(e){if(mounted.current)setError((e as Error).message);}
    finally{uploading.current=false;if(mounted.current){setUploads([]);setBusy(false);}}
  }
  async function send(){
    if((!text.trim()&&!attachments.length)||busy||sending.current||link.loading)return;
    sending.current=true;setError("");const sentText=text,sentAttachments=attachments,origin=captureSendOrigin(input.current);
    try{const id=await service.send(group.id,channel.id,{content:{text:text.trim(),attachments,linkPreview:link.preview??null,...(reply?{replyTo:reply.id,replyPreview:reply.text.slice(0,180)||"Attachment",replyAuthor:reply.sender}:edit?{replyTo:edit.replyTo,replyPreview:edit.replyPreview,replyAuthor:edit.replyAuthor}:{})}},edit?"edit":"message",edit?.id);
      if(!mounted.current||editView.current?.id!==edit?.id)return;
      if(!edit){
        if(liveText.current===sentText){setText("");link.restore(undefined,"");}
        setAttachments(current=>current===sentAttachments?[]:current);
        onSent(id,origin);
      }
      clear();
    }catch(e){if(mounted.current)setError((e as Error).message);}finally{sending.current=false;}
  }
  async function voice(){if(recording){recorder.current?.stop();setRecording(false);return;}try{if(!window.MediaRecorder)throw Error("Voice recording is unavailable in this browser. You can attach an audio file.");const stream=await navigator.mediaDevices.getUserMedia({audio:true}),r=new MediaRecorder(stream),chunks:BlobPart[]=[];recorder.current=r;r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};r.onstop=()=>{stream.getTracks().forEach(t=>t.stop());setRecording(false);const mime=r.mimeType||"audio/webm";void upload([new File(chunks,`Voice message.${mime.includes("mp4")?"m4a":"webm"}`,{type:mime})]);};r.start();setRecording(true);}catch(e){setError((e as Error).message);}}
  if(!canSend)return <div className="chat-read-only"><Icon name="lock" size={16}/>You can read this channel. Sending is limited by its permissions.</div>;
  return <div className="chat-composer-area">{(reply||edit)&&<div className="chat-reply-preview"><Icon name={edit?"edit":"back"} size={18}/><div><strong>{edit?"Editing message":`Reply to ${people.name(reply!.sender)}`}</strong><span>{(edit??reply)!.text||"Attachment"}</span></div><ChatIcon name="close" label="Cancel reply or edit" onClick={clear}/></div>}
    {link.loading&&<div className="link-preview-loading" role="status">Loading link preview…<button type="button" className="icon-button" aria-label="Remove link preview" onClick={link.dismiss}><Icon name="close" size={16}/></button></div>}
    {link.card?<ChatPullRequestCard {...link.card}/>:link.preview&&<LinkPreview value={link.preview} onClose={link.dismiss}/>}
    <ChatAttachmentTray attachments={attachments} uploads={uploads} sources={sources.current} service={service} onRemove={id=>{if(!edit)dirty.current=true;sources.current.delete(id);setAttachments(current=>current.filter(attachment=>attachment.id!==id));}}/>
    {emoji&&<div className="chat-composer-emojis">{["😀","❤️","👍","😂","🔥","🎉","👀","🙏","🚀","💚","😊","🙌"].map(value=><button key={value} onClick={()=>{changeText(liveText.current+value);setEmoji(false);input.current?.focus();}}>{value}</button>)}</div>}
    <form className="chat-composer" onSubmit={e=>{e.preventDefault();void send();}}><input ref={files} type="file" multiple hidden onChange={e=>{void upload([...e.target.files??[]]);e.target.value="";}}/>{canUpload&&<ChatIcon name="plus" label="Attach photos, videos or files" disabled={busy||!!edit} onClick={()=>files.current?.click()}/>}
    <textarea ref={input} aria-label="Message" placeholder={recording?"Recording voice message…":"Message…"} value={text} rows={1} maxLength={16000} onChange={e=>{changeText(e.target.value);void service.typing(group.id,channel.id);e.target.style.height="auto";e.target.style.height=`${Math.min(e.target.scrollHeight,140)}px`;}} onPaste={e=>{const pasted=[...e.clipboardData.files];if(pasted.length&&canUpload){e.preventDefault();void upload(pasted);}}} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.nativeEvent.isComposing&&!window.matchMedia("(max-width:760px)").matches){e.preventDefault();void send();}}}/>
    <button type="button" className="chat-icon chat-smile" aria-label="Choose emoji" onClick={()=>setEmoji(!emoji)}>☺</button>{canUpload&&!text&&!attachments.length&&!edit?<ChatIcon name={recording?"stop":"mic"} label={recording?"Stop recording":"Record voice message"} disabled={busy} onClick={()=>void voice()}/>:null}<button type="submit" onPointerDown={e=>keepComposerFocus(e,input.current)} className="chat-send" aria-label={edit?"Save edit":"Send message"} disabled={link.loading||busy||recording||!text.trim()&&!attachments.length}><Icon name={busy?"clock":edit?"check":"sendUp"}/></button></form>
    {busy&&<p className="chat-muted chat-composer-note">Encrypting and uploading your attachment…</p>}{recording&&<p className="chat-composer-note">● Recording · tap stop to attach</p>}{error&&<p className="chat-error" role="alert">{error}</p>}
  </div>;
}

export function ChatPage(){
  useConversationViewport("chat");
  const flights=useRef(new Set<()=>void>());
  useEffect(()=>()=>{for(const finish of flights.current)finish();flights.current.clear();},[]);
  const me=useMe(),{service,snapshot}=useChat(),[params,setParams]=useSearchParams(),[query,setQuery]=useState(""),[filter,setFilter]=useState("All"),[modal,setModal]=useState<"new"|"group"|"settings"|"channel"|"devices"|"block"|"leave"|"discover"|"admissions"|undefined>(),[channelEdit,setChannelEdit]=useState<ChatChannel>(),[info,setInfo]=useState(false),[reply,setReply]=useState<ChatMessage>(),[edit,setEdit]=useState<ChatMessage>(),[error,setError]=useState(""),[search,setSearch]=useState(false),[messageQuery,setMessageQuery]=useState("");
  const scroll=useRef<HTMLDivElement>(null),bottom=useRef<HTMLDivElement>(null),nearBottom=useRef(true),[more,setMore]=useState(false),[olderBusy,setOlderBusy]=useState(false);
  const people=useMessagePeople(me?.account,snapshot.groups.flatMap(g=>g.members.map(m=>m.account))),gid=params.get("group"),cid=params.get("channel"),group=snapshot.groups.find(g=>g.id===gid),channel=group?.channels.find(c=>c.id===cid)??(group?.channels.length===1?group.channels[0]:undefined),room=group&&channel?snapshot.rooms[roomKey(group.id,channel.id)]:undefined;
  const title=(g:ChatGroup)=>g.kind==="direct"?people.name(g.members.find(m=>m.account!==me?.account)?.account??""):g.name;
  const open=(g:ChatGroup,c?:ChatChannel)=>{setParams({group:g.id,...(c&&{channel:c.id})});setInfo(false);};
  const back=()=>{if(group&&group.channels.length>1&&channel)setParams({group:group.id});else setParams({});setInfo(false);};
  useEffect(()=>{for(const finish of flights.current)finish();flights.current.clear();setReply(undefined);setEdit(undefined);setMessageQuery("");setSearch(false);setMore(false);nearBottom.current=true;
    if(service&&group&&channel&&!group.pending)void service.open(group.id,channel.id).catch(e=>setError(e.message));
    return()=>service?.closeRoom();
  },[service,group?.id,channel?.id,group?.pending]);
  const last=room?.messages.at(-1);
  useEffect(()=>{if(!room)return;if(nearBottom.current||last?.sender===me?.account){requestAnimationFrame(()=>{if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;});setMore(false);if(service&&group&&channel&&document.visibilityState==="visible")void service.read(group.id,channel.id);}else setMore(true);},[last?.id,last?.state,room?.messages.length]);
  useEffect(()=>{const peer=params.get("to");if(peer&&service&&snapshot.ready){void service.direct(peer).then(g=>open(g)).catch(e=>setError(e.message));}},[params.get("to"),service,snapshot.ready]);
  const run=async(work:()=>Promise<unknown>)=>{setError("");try{await work();}catch(e){setError((e as Error).message);}};
  if(!me)return null;
  const selected=!!group,topics=group?.kind==="group"&&group.channels.length>1;
  const lastMessage=(g:ChatGroup)=>g.channels.flatMap(c=>snapshot.rooms[roomKey(g.id,c.id)]?.messages??[]).sort((a,b)=>b.createdAt-a.createdAt)[0];
  const groups=snapshot.groups.filter(g=>(filter==="Archived"?g.preferences?.archived:!g.preferences?.archived)&&(filter!=="Groups"||g.kind==="group")&&(filter!=="People"||g.kind==="direct")&&(filter!=="Unread"||Object.values(g.counts??{}).some(c=>c.unread))&&`${title(g)} ${lastMessage(g)?.text??""}`.toLowerCase().includes(query.toLowerCase())).sort((a,b)=>Number(!!b.preferences?.pinned)-Number(!!a.preferences?.pinned)||Math.max(0,...Object.values(b.counts??{}).map(v=>v.last))-Math.max(0,...Object.values(a.counts??{}).map(v=>v.last)));
  const shown=(room?.messages??[]).filter(m=>!messageQuery||m.text.toLowerCase().includes(messageQuery.toLowerCase()));
  const canCreate=group&&(group.owner===me.account||chatCan(group,me.account,group.createChannels));
  return <div className={`chat-workspace ${selected?"has-group":""} ${channel?"has-conversation":""} ${info?"has-info":""}`}>
    <aside className="chat-inbox"><header className="chat-inbox-header"><div><span className="chat-eyebrow">YOUR PEOPLE, CLOSER</span><h1>Chats<span className="chat-live-dot" title={snapshot.connected?"Connected":"Reconnecting"} data-online={snapshot.connected}/></h1></div><div><ChatIcon name="settings" label="Messaging devices and history" onClick={()=>setModal("devices")}/><ChatIcon name="edit" label="New message or group" onClick={()=>setModal("new")}/></div></header>
    <label className="chat-search"><Icon name="search" size={18}/><input placeholder="Search chats" aria-label="Search chats" value={query} onChange={e=>setQuery(e.target.value)}/></label><div className="chat-filters">{["All","Unread","People","Groups","Archived"].map(v=><button key={v} aria-pressed={filter===v} onClick={()=>setFilter(v)}>{v}</button>)}</div>
    <button className="chat-discover-entry" disabled={!snapshot.ready} onClick={()=>setModal("discover")}><Icon name="search" size={17}/>Discover groups</button>
    <div className="chat-conversation-list">{groups.map(g=>{const message=lastMessage(g),unread=Object.values(g.counts??{}).reduce((n,c)=>n+c.unread,0);return <button key={g.id} className={`chat-list-item ${gid===g.id?"active":""}`} onClick={()=>open(g)}><GroupAvatar group={g} me={me.account} name={people.name}/><span className="chat-list-copy"><span><strong>{title(g)}</strong><time>{message?date(message.createdAt)===date(Date.now())?time(message.createdAt):date(message.createdAt):""}</time></span>{g.kind==="group"&&g.channels.length>1&&<small className="chat-topics-preview">{g.channels.map(c=>`# ${c.name}`).join(" · ")}</small>}<span><span className="chat-list-preview">{g.pending?"Setting up your group…":message?`${message.sender===me.account?"You":people.name(message.sender)}: ${message.deleted?"Message removed":message.text||"Attachment"}`:"Start a conversation"}</span>{unread>0&&<b className="chat-unread">{unread>99?"99+":unread}</b>}{!!g.joinRequests&&<b className="chat-unread" title="Join requests">{g.joinRequests}</b>}{g.preferences?.muted&&<Icon name="bell" size={12}/>}</span></span></button>;})}
    {!groups.length&&<div className="chat-empty-small"><Icon name="message" size={32}/><h3>{query?"No matching chats":"Good conversations start here"}</h3><p>{query?"Try another name.":"Message someone or bring your people into a group."}</p><button className="btn btn-primary" disabled={!snapshot.ready} onClick={()=>setModal("new")}>Start a chat</button></div>}</div></aside>
    {group&&topics&&<aside className="chat-topics"><header><ChatIcon name="back" label="All conversations" onClick={()=>setParams({})}/><GroupAvatar group={group} me={me.account} name={people.name}/><button className="chat-heading-button" onClick={()=>setInfo(!info)}><strong>{title(group)}</strong><small>{group.members.length} members</small></button></header><div className="chat-topic-label"><span>CHANNELS</span>{canCreate&&<ChatIcon name="plus" label="Add a channel" onClick={()=>{setChannelEdit(undefined);setModal("channel");}}/>}</div>{group.channels.map(c=>{const r=snapshot.rooms[roomKey(group.id,c.id)],m=r?.messages.at(-1);return <button key={c.id} className={`chat-topic-row ${c.id===channel?.id?"active":""}`} onClick={()=>open(group,c)}><span className="chat-hash">{c.permissions.view.everyone?"#":<Icon name="lock" size={18}/>}</span><span><strong>{c.name}</strong><small>{m?`${people.name(m.sender)}: ${m.text||"Attachment"}`:"Ready for a conversation"}</small></span>{!!group.counts?.[c.id]?.unread&&<b className="chat-unread">{group.counts[c.id]!.unread}</b>}</button>;})}<button className="chat-topic-info" onClick={()=>setInfo(!info)}><Icon name="people" size={18}/>Members & group info</button></aside>}
    <section className="chat-conversation" aria-label="Conversation">{group&&channel&&service?<>
      <ChatRoomHeader group={group} channel={channel} me={me.account} people={people} typing={room?.typing} onBack={back} onInfo={()=>setInfo(true)} onSearch={()=>setSearch(!search)}/>
      {search&&<label className="chat-search chat-message-search"><Icon name="search" size={18}/><input autoFocus value={messageQuery} placeholder="Search loaded messages" aria-label="Search loaded messages" onChange={e=>setMessageQuery(e.target.value)}/><button className="chat-icon" aria-label="Close search" onClick={()=>{setSearch(false);setMessageQuery("");}}><Icon name="close" size={18}/></button></label>}
      {room?.pin&&<button className="chat-pinned" onClick={()=>document.getElementById(`chat-message-${room.pin}`)?.scrollIntoView({behavior:"smooth",block:"center"})}><Icon name="layers" size={18}/><span><strong>Pinned message</strong><span>{room.messages.find(m=>m.id===room.pin)?.text||"Open the pinned message in history"}</span></span></button>}
      {group.pending&&<div className="chat-warning" role="status">{group.failure?"This group needs attention.":"Setting up your new group…"}{group.failure&&<><span> {group.failure}</span>{group.owner===me.account&&<button className="btn btn-ghost" onClick={()=>void run(()=>service.retryGroup(group.id))}>Retry group update</button>}</>}</div>}
      <div ref={scroll} className="chat-message-scroll" onScroll={()=>{const el=scroll.current;if(el){nearBottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<100;if(nearBottom.current)setMore(false);}}}>
      {room?.hasMore&&<button className="chat-load-more" disabled={olderBusy} onClick={()=>{setOlderBusy(true);const height=scroll.current?.scrollHeight??0;void run(()=>service.loadRoom(group.id,channel.id,true)).finally(()=>{setOlderBusy(false);requestAnimationFrame(()=>{if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight-height;});});}}>{olderBusy?"Loading…":"Load earlier messages"}</button>}
      {!shown.length&&<div className="chat-conversation-empty"><span><Icon name="message" size={38}/></span><h2>{messageQuery?"No matching messages":"Make yourself at home"}</h2><p>{messageQuery?"Search includes messages loaded on this browser.":group.kind==="direct"?`Say hello to ${title(group)}.`:`This is the start of ${channel.name}.`}</p><small><Icon name="lock" size={13}/>Messages and attachments are encrypted.</small></div>}
      {shown.map((m,i)=><div key={m.id}>{(i===0||date(shown[i-1]!.createdAt)!==date(m.createdAt))&&<div className="chat-day"><span>{date(m.createdAt)===date(Date.now())?"Today":date(m.createdAt)}</span></div>}<MessageBubble joinedBefore={sameMessageRun(shown[i-1],m)} joinedAfter={sameMessageRun(m,shown[i+1])} message={m} group={group} channel={channel} service={service} people={people} onReply={m=>{setReply(m);setEdit(undefined);}} onEdit={m=>{setEdit(m);setReply(undefined);}} pinned={room?.pin===m.id}/></div>)}<div ref={bottom}/></div>
      {more&&<button className="chat-jump" onClick={()=>{nearBottom.current=true;scroll.current?.scrollTo({top:scroll.current.scrollHeight,behavior:"smooth"});setMore(false);}}>New messages<Icon name="down" size={16}/></button>}
      <Composer onSent={(id,origin)=>{nearBottom.current=true;const stop=revealSentMessage(scroll.current,id,origin);flights.current.add(stop);setTimeout(()=>flights.current.delete(stop),700);}} key={roomKey(group.id,channel.id)} service={service} group={group} channel={channel} people={people} reply={reply} edit={edit} clear={()=>{setReply(undefined);setEdit(undefined);}}/>
    </>:<div className="chat-welcome"><div className="chat-welcome-symbol"><Icon name={group?"people":"message"} size={44}/></div><span className="chat-eyebrow">OPEN SOCIAL CHATS</span><h2>{group?title(group):"A little closer to your people."}</h2><p>{group?group.channels.length?"Choose a channel to join the conversation.":"You’re in this group. Ask the owner for access to a channel.":"Conversations that move at your pace. One person, a few friends, or your whole community."}</p>{group?<><button className="btn btn-ghost" onClick={()=>setInfo(true)}>Group information</button>{!topics&&<button className="btn btn-ghost" onClick={back}><Icon name="back"/>Back to conversations</button>}</>:<button className="btn btn-primary" disabled={!snapshot.ready} onClick={()=>setModal("new")}><Icon name="plus"/>Start a conversation</button>}<small><Icon name="lock" size={14}/>Encrypted messages · No transaction waits</small></div>}</section>
    {info&&group&&service&&<aside className="chat-info"><header><h2>{group.kind==="group"?"Group info":"Conversation"}</h2><ChatIcon name="close" label="Close information" onClick={()=>setInfo(false)}/></header><div className="chat-info-identity"><GroupAvatar group={group} me={me.account} name={people.name}/><h3>{title(group)}</h3><p>{group.description||`${group.members.length} members`}</p></div><div className="chat-info-actions"><button onClick={()=>void run(()=>service.preferences(group.id,{...group.preferences,muted:!group.preferences?.muted}))}><Icon name="bell"/>{group.preferences?.muted?"Unmute":"Mute"}</button><button onClick={()=>void run(()=>service.preferences(group.id,{...group.preferences,pinned:!group.preferences?.pinned}))}><Icon name="layers"/>{group.preferences?.pinned?"Unpin chat":"Pin chat"}</button><button onClick={()=>void run(async()=>{await service.preferences(group.id,{...group.preferences,archived:!group.preferences?.archived});setParams({});})}><Icon name="download"/>{group.preferences?.archived?"Unarchive":"Archive"}</button></div>
      {group.kind==="group"&&<div className="chat-info-settings">{group.owner===me.account&&<button onClick={()=>setModal("settings")}><Icon name="settings"/>Group, members & tags</button>}{canCreate&&<button onClick={()=>{setChannelEdit(undefined);setModal("channel");}}><Icon name="plus"/>Add a channel</button>}{channel&&(group.owner===me.account||channelCan(group,channel,me.account,"manage"))&&<button onClick={()=>{setChannelEdit(channel);setModal("channel");}}><Icon name="shield"/>Channel permissions</button>}</div>}
      {group.updating&&!group.pending&&group.owner===me.account&&<div className="chat-settings-status" role="status">{group.failure?<>Some settings could not be saved yet. Your conversation can continue.<button className="btn btn-ghost" onClick={()=>void run(()=>service.retryGroup(group.id))}>Retry saving</button></>:"Saving group changes in the background…"}</div>}
      {group.kind==="group"&&group.owner===me.account&&<button className="chat-discover-entry" onClick={()=>setModal("admissions")}><Icon name="people" size={18}/>Join links & requests{!!group.joinRequests&&<b className="chat-unread">{group.joinRequests}</b>}</button>}<h4>MEMBERS · {group.members.length}</h4><div className="chat-info-members">{group.members.map(m=><div className="chat-member" key={m.account}><Avatar account={m.account} name={people.name(m.account)} preview={false}/><div><Link to={`/u/${m.account}`}>{people.name(m.account)}</Link><div>{m.account===group.owner&&group.kind==="group"&&<small>Owner</small>}{m.tags.map(id=>{const t=group.tags.find(t=>t.id===id);return t?<span className="chat-tag" key={id} style={{color:t.color}}>{t.name}</span>:null;})}</div></div>{m.account!==me.account&&<button className="chat-icon" aria-label={`Block ${people.name(m.account)}`} onClick={()=>void run(()=>service.block(m.account))}><Icon name="shield" size={15}/></button>}</div>)}</div>{group.kind==="direct"?<button className="chat-danger" onClick={()=>setModal("block")}>Block this person</button>:group.owner!==me.account?<button className="chat-danger" onClick={()=>setModal("leave")}>Leave group</button>:null}
    </aside>}
    {(error||snapshot.error)&&<div className="chat-connection" role="status"><Icon name="info" size={16}/><span>{error||snapshot.error}</span><button onClick={()=>{setError("");void service?.sync();}}>Retry</button><button aria-label="Dismiss message" onClick={()=>setError("")}>×</button></div>}
    {modal==="new"&&service&&<ChatModal title="Start a conversation" onClose={()=>setModal(undefined)}><div className="chat-form"><button className="chat-new-group" onClick={()=>setModal("group")}><span><Icon name="people"/></span><div><strong>New group chat</strong><small>Bring your people together</small></div><Icon name="arrow"/></button><PickPerson people={people} me={me.account} blocked={[...snapshot.blocked,...people.blocked]} onPick={peer=>void run(async()=>{const g=await service.direct(peer);setModal(undefined);open(g);})}/>{error&&<p className="chat-error" role="alert">{error}</p>}</div></ChatModal>}
    {(modal==="group"||modal==="settings"&&group)&&service&&<GroupEditor group={modal==="settings"?group:undefined} service={service} people={people} blocked={[...snapshot.blocked,...people.blocked]} onClose={()=>setModal(undefined)} onSaved={g=>open(g,g.id===group?.id?g.channels.find(c=>c.id===channel?.id):undefined)}/>}
    {modal==="channel"&&group&&service&&<ChannelEditor group={group} channel={channelEdit} service={service} people={people} onClose={()=>setModal(undefined)}/>}
    {(modal==="discover"||params.has("join"))&&service&&snapshot.ready&&<DiscoverGroups service={service} invite={params.get("join")??undefined} onClose={()=>{setModal(undefined);if(params.has("join"))setParams({});}} onOpen={g=>{setModal(undefined);open(g,g.channels.find(c=>c.id===params.get("channel")));}}/>}
    {modal==="admissions"&&group&&service&&<GroupAdmissions group={group} service={service} people={people} onClose={()=>setModal(undefined)}/>}
    {modal==="devices"&&service&&<DeviceSettings service={service} blocked={snapshot.blocked} people={people} onClose={()=>setModal(undefined)}/>}
    {(modal==="block"||modal==="leave")&&group&&service&&<ChatModal title={modal==="block"?"Block this person?":"Leave this group?"} onClose={()=>setModal(undefined)}><div className="chat-form"><p>{modal==="block"?"They will not be able to send you direct messages or add you to groups. Shared groups remain visible.":"You will stop receiving messages here and cannot be added back automatically."}</p><footer><button className="btn btn-ghost" onClick={()=>setModal(undefined)}>Cancel</button><button className="btn btn-danger" onClick={()=>void run(async()=>{if(modal==="block")await service.block(group.members.find(m=>m.account!==me.account)!.account);else await service.leave(group);setModal(undefined);setParams({});})}>{modal==="block"?"Block":"Leave group"}</button></footer>{error&&<p role="alert" className="chat-error">{error}</p>}</div></ChatModal>}
  </div>;
}
function DeviceSettings({service,blocked,people,onClose}:{service:ChatService;blocked:string[];people:People;onClose:()=>void}){
  const [devices,setDevices]=useState<any[]>([]),[error,setError]=useState(""),[busy,setBusy]=useState(false);const file=useRef<HTMLInputElement>(null);
  const load=()=>service.api("/devices").then(result=>setDevices(result.devices)).catch(e=>setError(e.message));useEffect(()=>{void load();},[service]);
  const run=async(work:()=>Promise<unknown>)=>{setError("");setBusy(true);try{await work();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
  return <ChatModal title="Messaging settings" onClose={onClose}><div className="chat-form"><h3>Your devices</h3><p className="chat-muted">Messages arrive on every initialized browser. A new browser starts receiving new messages immediately; use an encrypted history file for earlier conversations.</p>{devices.map(d=><div className="chat-device" key={d.id}><Icon name="shield"/><div><strong>{d.label}</strong><small>{d.id===service.snapshot.deviceId?"This browser":`Added ${date(d.createdAt)}`}</small></div>{d.id!==service.snapshot.deviceId&&<button className="btn btn-ghost" onClick={()=>void run(async()=>{await service.api(`/devices/${d.id}`,undefined,"DELETE");await load();})}>Remove</button>}</div>)}<h3>Encrypted history</h3><p className="chat-muted">Keep this backup private. It opens only with this Open Social account and includes messages already loaded on this device.</p><div className="chat-inline"><button className="btn btn-ghost" disabled={busy} onClick={()=>void run(()=>service.exportHistory())}><Icon name="download"/>Export history</button><button className="btn btn-ghost" disabled={busy} onClick={()=>file.current?.click()}><Icon name="upload"/>Import history</button><input ref={file} type="file" accept=".json" hidden onChange={e=>{const selected=e.target.files?.[0];if(selected)void run(()=>service.importHistory(selected));}}/></div>{blocked.length>0&&<><h3>Blocked people</h3>{blocked.map(peer=><div className="chat-device" key={peer}><strong>{people.name(peer)}</strong><button className="btn btn-ghost" onClick={()=>void run(()=>service.block(peer,false))}>Unblock</button></div>)}</>}{error&&<p className="chat-error" role="alert">{error}</p>}</div></ChatModal>;
}

// Remove accidental visible escaped-newline fragments left by malformed markup.
function removeEscapedNewlineArtifacts(root=document.body){
  if(!root)return;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const remove=[];
  while(walker.nextNode()){
    const value=walker.currentNode.nodeValue||"";
    if(/^\s*n(?:\s*\n\s*n){1,}\s*\\?\s*$/i.test(value))remove.push(walker.currentNode);
  }
  remove.forEach(node=>node.remove());
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>removeEscapedNewlineArtifacts(),{once:true});
else removeEscapedNewlineArtifacts();

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, getDoc, getDocs, query, where, orderBy, limit, startAfter, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc, arrayUnion, serverTimestamp, Timestamp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import { getMessaging, getToken, isSupported } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-messaging.js";
import { firebaseConfig } from "./firebase-config.js";

const app=initializeApp(firebaseConfig), auth=getAuth(app);
// Enable Firestore IndexedDB persistence: cached reads and queued writes can survive offline periods.
const db=initializeFirestore(app,{localCache:persistentLocalCache({tabManager:persistentMultipleTabManager()})});
// Keep the developer session in a separate Firebase Auth app so it never replaces a regular user session.
const developerApp=initializeApp(firebaseConfig,"bubble-chat-developer"), developerAuth=getAuth(developerApp);
const developerDb=initializeFirestore(developerApp,{localCache:persistentLocalCache({tabManager:persistentMultipleTabManager()})});
let selectedAuthMode=sessionStorage.getItem("bubble-chat-auth-mode")||"user";
const CLOUDINARY_CLOUD_NAME="svigkr4e", CLOUDINARY_UPLOAD_PRESET="chat_upload";
const NOTIFICATION_WORKER_URL="https://bubble-chat-notifications.mainmohammedy.workers.dev";
// Neru is deployed to a separate Cloudflare account. Set this after deploying neru-worker.js.
const NERU_WORKER_URL="https://neru-bot-worker.tukasayed123-039.workers.dev";
const BOT_TIME_ZONE="Africa/Cairo";
function activeBotKind(at=new Date()){
  const hour=Number(new Intl.DateTimeFormat("en-GB",{timeZone:BOT_TIME_ZONE,hour:"2-digit",hourCycle:"h23"}).formatToParts(at).find(p=>p.type==="hour")?.value??0);
  return hour>=12?"neru":"snowball";
}
function neruProfile(){return {id:"neru-bot",username:"neru",displayName:"Neru",photoURL:"./neru-avatar.jpg",bannerURL:"./neru-banner.gif",decoration:"14",color1:"#b7a5d8",color2:"#4a3b62",color:"#b7a5d8",bio:"كلكم حمير",statusText:"سنو بول 🫶🏻",presenceState:"online",isOnline:true};}
function botProfileForId(id){return id==="neru-bot"?neruProfile():snowballProfile();}
function activeBotProfile(){return activeBotKind()==="snowball"?snowballProfile():neruProfile();}
function activeBotWorkerUrl(){return activeBotKind()==="snowball"?NOTIFICATION_WORKER_URL:NERU_WORKER_URL;}
function activeBotName(){return activeBotKind()==="snowball"?"SnowBall 🎀":"Neru";}
function isBotSender(id){return id==="snowball-bot"||id==="neru-bot";}
const VAPID_PUBLIC_KEY="BNntJ7Pft1mjX9eAemavXWmOmjrZj9I-VDyV-zsqFm-otZV0WKadTAcgjUKJOrexkCzmhC2Lmy7tB2tqcQ5PXuI";
const $=id=>document.getElementById(id);
// Broken remote avatar/decorative URLs should fall back cleanly instead of showing a broken-image icon.
document.addEventListener("error",event=>{
  const img=event.target;
  if(!(img instanceof HTMLImageElement))return;
  if(img.classList.contains("message-corner-flower")){img.remove();return;}
  if(img.closest(".avatar,.contact-avatar-wrap,.sidebar-mini-contact,.stories-friend-avatar,.stories-self-avatar,.chat-avatar-decoration,.group-avatar,.message-avatar,.public-profile-avatar")){
    img.remove();
  }
},true); let currentUser=null,currentProfile=null,activeChat=null,stopMessages=null,stopPinnedMessages=null,stopGroupMeta=null,chatOpenVersion=0,replyTarget=null,editingId=null,selectedAvatarFile=null,selectedBannerFile=null;
const unreadStops=new Map(), unreadCounts=new Map();
let sharedStickers=[],stopSharedStickers=null;
let activeMessagesCache=[],activeGroupMeta={name:"S.T.M 🌷",photoURL:"",bannerURL:"",admins:[]};
let snowballGameExpiryTimer=null,snowballGameExpiryKey=null;
let stopContacts=null,presenceHeartbeat=null,presenceUiTimer=null,contactsInitialized=false,stopTypingListener=null,typingTimeout=null,typingWriteAt=0;
const PRESENCE_STALE_MS=65000;
const READ_KEY_PREFIX="bubble-chat-read-";
let lastIncomingSoundAt=0;
const MESSAGE_PAGE_SIZE=100; // Load message history in batches of 100.
let pendingPushMessages=[],loadedMessageDocs=new Map(),oldestMessageCursor=null,loadingOlderMessages=false,hasOlderMessages=true,initialChatPositioning=false,pageLoadToken=0;
let selectedChatMediaFile=null,selectedChatMediaUrl=null,selectedChatMediaFiles=[],selectedChatMediaUrls=[];
let audioUnlocked=false;

function unlockChatSounds(){
  if(audioUnlocked)return;
  const sounds=[$("messageSound"),$("receiveSound")].filter(Boolean);
  if(!sounds.length)return;
  sounds.forEach(audio=>{
    const wasMuted=audio.muted;
    audio.muted=true;
    const attempt=audio.play();
    if(attempt&&typeof attempt.then==="function"){
      attempt.then(()=>{audio.pause();audio.currentTime=0;audio.muted=wasMuted;})
        .catch(error=>{audio.muted=wasMuted;console.warn("تعذر تجهيز الصوت:",audio.id,error);});
    }else{audio.pause();audio.currentTime=0;audio.muted=wasMuted;}
  });
  audioUnlocked=true;
}

["pointerdown","touchstart","keydown"].forEach(eventName=>
  document.addEventListener(eventName,unlockChatSounds,{once:true,capture:true,passive:true})
);

document.addEventListener("contextmenu",event=>{
  if(event.target.closest("input,textarea,[contenteditable='true'],.contact"))return;
  event.preventDefault();
},{capture:true});

document.addEventListener("dragstart",event=>{if(event.target.closest("img"))event.preventDefault();},{capture:true});

function playSound(id){
  const audio=$(id);if(!audio)return;
  try{audio.pause();audio.currentTime=0;const result=audio.play();
    if(result&&typeof result.catch==="function")result.catch(error=>console.warn(`تعذر تشغيل ${id}:`,error));
  }catch(error){console.warn(`خطأ في تشغيل ${id}:`,error);}
}

function playIncomingSound(){
  const now=Date.now();
  if(now-lastIncomingSoundAt<700)return;
  lastIncomingSoundAt=now;
  playSound("receiveSound");
}

function readKey(thread){return `${READ_KEY_PREFIX}${currentUser?.uid||"guest"}-${thread}`;}
function envelopeStorageKey(messageId){return `bubble-envelope-opened:${currentUser?.uid||"guest"}:${messageId}`;}
function envelopeIsOpened(message){return !!message.envelopeOpened || localStorage.getItem(envelopeStorageKey(message.id))==="1";}
function setThreadRead(thread,latestTime=Date.now()){localStorage.setItem(readKey(thread),String(latestTime));unreadCounts.set(thread,0);updateUnreadBadge(thread);}

function updateUnreadBadge(thread){
  const button=[...$("contacts").querySelectorAll(".contact")].find(b=>b.dataset.threadId===thread);
  if(!button){updateCollapsedUnreadIndicator();return;}
  let badge=button.querySelector(".unread-badge");const count=unreadCounts.get(thread)||0;
  if(count>0){
    if(!badge){badge=document.createElement("span");badge.className="unread-badge";badge.setAttribute("aria-label","رسائل غير مقروءة");button.appendChild(badge);}
    badge.textContent=count>99?"99+":String(count);
  } else {
    badge?.remove();
  }
  updateCollapsedUnreadIndicator();
  window.__bubbleSyncMiniDock?.();
}

function updateCollapsedUnreadIndicator(){
  const indicator=$("collapsedUnreadIndicator");if(!indicator)return;
  const collapsed=$("chatView")?.classList.contains("sidebar-collapsed");
  const total=[...unreadCounts.values()].reduce((sum,count)=>sum+count,0);
  $("collapsedUnreadCount").textContent=total>99?"99+":String(total);
  indicator.classList.toggle("hidden",!collapsed||total===0);
}

function stopUnreadListeners(){unreadStops.forEach(stop=>stop());unreadStops.clear();unreadCounts.clear();}

const receiptWriteLocks=new Set();
function receiptRecipients(){
  if(!activeChat||activeChat.kind==="group")return [];
  if(activeChat.kind==="self")return [];
  return activeChat.id?[activeChat.id]:[];
}
function markReceipt(message,field){
  if(!currentUser||!message?.id||message.senderId===currentUser.uid||isGroup())return;
  const lock=`${activeThreadId()}::${message.id}::${field}`;
  const existing=Array.isArray(message[field])?message[field]:[];
  if(existing.includes(currentUser.uid)||receiptWriteLocks.has(lock))return;
  receiptWriteLocks.add(lock);
  updateDoc(doc(db,"threads",activeThreadId(),"messages",message.id),{[field]:arrayUnion(currentUser.uid)})
    .catch(error=>console.warn(`Could not update ${field}:`,error))
    .finally(()=>receiptWriteLocks.delete(lock));
}
function markReceiptForThread(thread,message,field){
  if(!currentUser||!message?.id||message.senderId===currentUser.uid||activeChat?.kind==="group")return;
  const lock=`${thread}::${message.id}::${field}`;
  const existing=Array.isArray(message[field])?message[field]:[];
  if(existing.includes(currentUser.uid)||receiptWriteLocks.has(lock))return;
  receiptWriteLocks.add(lock);
  updateDoc(doc(db,"threads",thread,"messages",message.id),{[field]:arrayUnion(currentUser.uid)})
    .catch(error=>console.warn(`Could not update ${field}:`,error))
    .finally(()=>receiptWriteLocks.delete(lock));
}
function messageReceiptMarkup(message){
  if(message.senderId!==currentUser?.uid||isGroup())return "";
  if(message._pendingWrite)return `<span class="message-receipt pending" aria-label="في انتظار الاتصال">◷</span>`;
  const recipients=receiptRecipients();
  if(!recipients.length)return "";
  const delivered=Array.isArray(message.deliveredBy)?message.deliveredBy:[];
  const read=Array.isArray(message.readBy)?message.readBy:[];
  const allRead=recipients.every(uid=>read.includes(uid));
  const allDelivered=recipients.every(uid=>delivered.includes(uid));
  const state=allRead?"read":allDelivered?"delivered":"sent";
  const glyph=state==="sent"?"✓": "✓✓";
  return `<span class="message-receipt ${state}" aria-label="${state==="read"?"تمت القراءة":state==="delivered"?"تم التسليم":"تم الإرسال"}">${glyph}</span>`;
}

function watchUnreadThread(thread){
  if(unreadStops.has(thread))return;
  const key=readKey(thread);
  let lastRead=Number(localStorage.getItem(key));
  if(!Number.isFinite(lastRead)){
    // First visit: start tracking from now instead of downloading the full chat history.
    lastRead=Date.now();
    localStorage.setItem(key,String(lastRead));
  }
  // Only listen to messages newer than this user's last-read timestamp.
  // This avoids a full-history snapshot for every conversation in the sidebar.
  const qUnread=query(
    collection(db,"threads",thread,"messages"),
    where("createdAt",">",Timestamp.fromMillis(lastRead)),
    orderBy("createdAt","asc")
  );
  const stop=onSnapshot(qUnread,snapshot=>{
    const docs=snapshot.docs;
    docs.forEach(d=>{const m={id:d.id,...d.data()};if(m.senderId!==currentUser.uid)markReceiptForThread(thread,m,"deliveredBy");});
    const latest=docs.at(-1)?.data()?.createdAt;
    const latestTime=latest?.toMillis?.()||lastRead;
    const isOpen=activeChat&&(activeChat.kind==="group"?GROUP_ID:threadId(currentUser.uid,activeChat.id))===thread;
    if(isOpen){
      if(latestTime>lastRead){lastRead=latestTime;setThreadRead(thread,latestTime);}
      else setThreadRead(thread,lastRead);
    }else{
      const currentLastRead=Number(localStorage.getItem(key))||lastRead;
      const unread=docs.filter(d=>{
        const m=d.data(),time=m.createdAt?.toMillis?.()||0;
        return m.senderId!==currentUser.uid&&time>currentLastRead;
      }).length;
      unreadCounts.set(thread,unread);updateUnreadBadge(thread);
    }
  },error=>console.warn("Unread listener failed:",error));
  unreadStops.set(thread,stop);
}

const userProfiles=new Map();
const USERNAMES=["Samaa","Tuqa","Menna"], DEV_USERNAME="dev", GROUP_ID="bubble-chat-three-friends", GROUP={id:GROUP_ID,kind:"group",username:"الجروب",displayName:"S.T.M 🌷",participants:[]};
const STICKERS = [
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/1.jpg", label: "ستيكر 1" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/2.jpg", label: "ستيكر 2" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/3.jpg", label: "ستيكر 3" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/4.jpg", label: "ستيكر 4" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/5.jpg", label: "ستيكر 5" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/6.jpg", label: "ستيكر 6" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/7.jpg", label: "ستيكر 7" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/8.jpg", label: "ستيكر 8" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/9.gif", label: "ستيكر 9" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/10.jpg", label: "ستيكر 10" },
  { src: "https://res.cloudinary.com/svigkr4e/image/upload/11.jpg", label: "ستيكر 11" }
];

const $safe=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const emailFor=name=>name.toLowerCase()==="dev"?"developer@bubblechat.app":`${name.toLowerCase()}@bubblechat.app`;
function threadId(a,b){return [a,b].sort().join("_")}
function isGroup(){return activeChat?.kind==="group"}
function colorOf(p){return p?.color1||p?.color||({Samaa:"#55cbd5",Tuqa:"#ed8fbd",Menna:"#a78be8"}[p?.username]||"#a78be8")}

// Pick the message-corner artwork from the sender's first profile-name color.
// Hue matching supports the eight profile palette colors even if the browser
// stores a slightly different RGB value for the selected swatch.
function messageDecorationColor(value){
  const raw=String(value||"").trim();
  const hex=raw.match(/^#?([0-9a-f]{6})$/i);
  if(!hex)return "blue";
  const n=parseInt(hex[1],16),r=((n>>16)&255)/255,g=((n>>8)&255)/255,b=(n&255)/255;
  const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
  if(delta<0.12)return "blue";
  let h=0;
  if(delta){if(max===r)h=60*(((g-b)/delta)%6);else if(max===g)h=60*((b-r)/delta+2);else h=60*((r-g)/delta+4);}
  if(h<0)h+=360;
  const palette=[
    [0,"rose-red"],[28,"orange"],[88,"lime-green"],[164,"turquoise"],
    [188,"cyan"],[222,"blue"],[265,"purple"],[315,"magenta"]
  ];
  let best=palette[0],distance=999;
  for(const item of palette){const d=Math.abs(h-item[0]);const circular=Math.min(d,360-d);if(circular<distance){distance=circular;best=item;}}
  return best[1];
}
function messageDecorationUrls(color){const key=messageDecorationColor(color);return {topLeft:`./MD/${key}1.png`,bottomRight:`./MD/${key}2.png`};}
function snowballProfile(){return {id:"snowball-bot",username:"snowball",displayName:"SnowBall 🎀",photoURL:"./snowball-avatar.png",decoration:"14",color1:"#ffffff",color2:"#ffffff",color:"#ffffff",bio:"اسمي سنو بول إن شاء الله تنبسطوا معايا، أنا غبية 🙊",statusText:"متصل الآن",presenceState:"online",isOnline:true};}
function profileGradient(p){return `linear-gradient(120deg,${p?.color1||p?.color||colorOf(p)},${p?.color2||p?.color1||p?.color||colorOf(p)})`}
function avatarGradient(p){return "linear-gradient(135deg,#5865f2,#eb459e)"}
function nameMarkup(value,p){
 const raw=String(value||"");
 if(raw.replace(/🎀/g,"").trim().toLowerCase()==="snowball")return `<span class="snowball-name-text" style="color:#fff!important;-webkit-text-fill-color:#fff!important;background:none!important">SnowBall</span><span class="name-emoji">🎀</span>`;
 const parts=raw.split(/((?:\p{Extended_Pictographic}(?:\uFE0F|\u{1F3FB}-\u{1F3FF}|\u200D\p{Extended_Pictographic}|\u{E0020}-\u{E007F})*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3))/gu);
 return parts.map(part=>/^\p{Extended_Pictographic}/u.test(part)?`<span class="name-emoji">${$safe(part)}</span>`:`<span class="gradient-name-text" style="${nameStyle(p)}">${$safe(part)}</span>`).join("");
}
function renderMessageTextMarkup(value){
 const source=String(value||"");
 const codeParts=[];
 const withCode=source.replace(/```([\w#+.-]*)\s*\n?([\s\S]*?)```/g,(match,lang,code)=>{
   const index=codeParts.length;
   codeParts.push({lang:lang||"code",code:code.replace(/^\n|\n$/g,"")});
   return `\u0000BUBBLE_CODE_${index}\u0000`;
 });
 let escaped=$safe(withCode);
 escaped=escaped.replace(/\:ce-([\w-]+)\:/g,(token,id)=>{const item=sharedCustomEmojis.find(e=>e.id===id);return item?`<img class="inline-custom-emoji" src="${$safe(item.url)}" alt="إيموجي" title="${$safe(item.label||'إيموجي')}" loading="lazy">`:token;});
 escaped=escaped.replace(/(^|\s)(https?:\/\/[^\s<]+)/gi,(all,space,url)=>`${space}<a class="message-link" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`).replace(/(^|\s)(@[\w\u0600-\u06FF.]+)/g,(all,space,tag)=>{
   const key=tag.slice(1).toLowerCase();
   if(["snowball","snowball🎀","neru"].includes(key)){
     const bot=key.startsWith("neru")?"neru":"snowball";
     if(bot!==activeBotKind())return `${space}<span class="mention-tag">${tag}</span>`;
     const label=bot==="snowball"?"@SnowBall 🎀":"@Neru";
     return `${space}<button type="button" class="mention-tag snowball-mention-tag" data-bot-profile="${bot}" dir="auto">${label}</button>`;
   }
   const person=[...userProfiles.values()].find(p=>[p.username,p.displayName,activeGroupMeta.nicknames?.[p.id]].some(name=>String(name||"").toLowerCase()===key));
   if(!person)return `${space}<span class="mention-tag" dir="auto">${tag}</span>`;
   const c1=person.color1||person.color||colorOf(person),c2=person.color2||c1;
   return `${space}<button type="button" class="mention-tag mention-profile-link" data-mention-uid="${$safe(person.id)}" style="--mention-color:${c1};--mention-color-2:${c2}"><span class="mention-gradient-text">${tag}</span></button>`;
 });
 escaped=escaped.replace(/\u0000BUBBLE_CODE_(\d+)\u0000/g,(_,rawIndex)=>{
   const item=codeParts[Number(rawIndex)];if(!item)return "";
   return `<section class="message-code-card" dir="ltr"><header class="message-code-head"><span>${$safe(item.lang.toUpperCase())}</span><button type="button" class="message-code-copy" aria-label="نسخ الكود" title="نسخ الكود" data-copy-code="${$safe(item.code)}">⧉ <span>نسخ</span></button></header><pre><code>${$safe(item.code)}</code></pre></section>`;
 });
 return escaped;
}
function notoAnimatedEmojiPath(value){
 const emoji=String(value||"").trim();
 // One emoji grapheme only: plain emoji, flags, keycaps, skin tones and ZWJ sequences.
 const singleEmoji=/^(?:\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3)$/u;
 if(!singleEmoji.test(emoji))return "";
 return [...emoji].map(char=>char.codePointAt(0).toString(16)).join("-");
}
function notoAnimatedEmojiMarkup(value){
 const path=notoAnimatedEmojiPath(value);
 if(!path)return "";
 const base=`https://fonts.gstatic.com/s/e/notoemoji/latest/${path}`;
 return `<img class="noto-animated-emoji" src="${base}/512.webp" data-gif-fallback="${base}/512.gif" alt="${$safe(value)}" title="Animated Noto Emoji by Google · CC BY 4.0" loading="lazy" decoding="async">`;
}
function nameStyle(p){
 const fonts={noto:"'Noto Sans','Noto Sans Arabic','Noto Sans JP','Noto Sans SC','Noto Sans KR',sans-serif",arabic:"'Noto Sans Arabic','Noto Sans',sans-serif",serif:"'Noto Serif','Noto Naskh Arabic',serif","arabic-serif":"'Noto Naskh Arabic','Noto Serif',serif",mono:"'Noto Sans Mono','Noto Sans Arabic',monospace",kufi:"'Noto Kufi Arabic','Noto Sans',sans-serif"};
 return `font-family:${fonts[p?.nameFont]||fonts.noto};font-weight:700;background-image:${profileGradient(p)};background-clip:text;-webkit-background-clip:text;color:transparent`
}
function decorationId(value){
  const raw=String(value??"").trim().replaceAll("\\","/");
  const match=raw.match(/(?:^|\/)0?([1-9]|1[0-4])(?:\.(?:gif|png))?$/i);
  return match?String(Number(match[1])):"";
}
function decorationUrl(value){
  // Use the original animated decoration GIFs (1.gif through 14.gif).
  const id=decorationId(value);
  return id?`./decorations/${id}.gif`:"";
}
function decorationGifUrl(value){
  const id=decorationId(value);
  return id?`./decorations/${id}.gif`:"";
}
function applyMyTheme(){if(currentProfile)document.documentElement.style.setProperty("--theme-color",colorOf(currentProfile))}

function avatarMarkup(p,size=""){
  const color=colorOf(p),photo=p?.photoURL,initial=(p?.displayName||p?.username||"♡").slice(0,1);
  return `<div class="avatar ${size}" style="--user-color:${color};background-image:${avatarGradient(p)}">${photo?`<span class="avatar-fallback">${$safe(initial)}</span><img src="${$safe(photo)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`:$safe(initial)}${p?.decoration?`<span class="chat-avatar-decoration"><img src="${decorationUrl(p.decoration)}" alt="" onerror="this.remove()"></span>`:""}</div>`;
}

function paintAvatar(element,profile){
  if(!element)return;
  const initial=(profile?.displayName||profile?.username||"♡").slice(0,1);
  const photo=profile?.photoURL;
  element.style.setProperty("--user-color",colorOf(profile));
  element.style.backgroundImage=avatarGradient(profile);
  element.textContent="";
  if(photo){
    const fallback=document.createElement("span");fallback.className="avatar-fallback";fallback.textContent=initial;element.appendChild(fallback);
    const img=document.createElement("img");img.alt="";img.loading="eager";img.decoding="async";
    img.onerror=()=>{img.remove();element.classList.add("avatar-photo-failed");};
    img.src=photo;element.appendChild(img);
  }else{
    element.appendChild(document.createTextNode(initial));
  }
  if(profile?.decoration){
    const overlay=document.createElement("span");overlay.className="chat-avatar-decoration";
    const deco=document.createElement("img");deco.alt="";deco.onerror=()=>deco.remove();deco.src=decorationUrl(profile.decoration);
    overlay.appendChild(deco);element.appendChild(overlay);
  }
}

function renderChatAvatar(target){
  const avatar=$("chatAvatar");
  if(!avatar)return;
  if(target.kind==="group"){
    avatar.className="group-avatar large";
    avatar.removeAttribute("style");
    avatar.innerHTML=activeGroupMeta.photoURL?`<img src="${$safe(activeGroupMeta.photoURL)}" alt="">`:'♡<small>3</small>';
    return;
  }
  avatar.className="avatar";
  avatar.style.setProperty("--user-color",colorOf(target));
  avatar.style.backgroundImage=avatarGradient(target);
  const photo=target.photoURL;
  paintAvatar(avatar,target);
}

function isEnglishUi(){return localStorage.getItem("bubble-chat-language")==="en"}
function uiText(ar,en){return isEnglishUi()?en:ar}
function toast(t){
  const el=$("toast");if(!el)return;
  let message=String(t??"");
  if(/firebase|firestore|auth\/|permission-denied|failed-precondition|service.?worker|messaging\/|registration token|indexeddb|network request failed/i.test(message)){
    message=uiText("حصلت مشكلة مؤقتة. جرّب تاني بعد شوية.","Something went wrong temporarily. Please try again.");
  }
  el.textContent=message;el.classList.remove("hidden");clearTimeout(toast.timer);
  toast.timer=setTimeout(()=>el.classList.add("hidden"),3000);
}

if ("serviceWorker" in navigator) {
  const workerUrl = new URL("./firebase-messaging-sw.js", import.meta.url);
  const workerScope = new URL("./", import.meta.url).pathname;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(workerUrl.href, { scope: workerScope, updateViaCache: "none" })
      .then(async registration => {
        // Attach before checking for updates so a fast activation cannot be missed.
        let hadController = !!navigator.serviceWorker.controller, reloadingForUpdate = false;
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          if (!hadController) { hadController = true; return; }
          if (reloadingForUpdate) return;
          reloadingForUpdate = true;
          window.location.reload();
        });
        // Check for a new app shell whenever connectivity returns. Firestore's
        // own listeners reconnect automatically; the service worker refreshes the shell.
        window.addEventListener("online", () => registration.update().catch(()=>{}));
        await registration.update().catch(()=>{});
      })
      .catch(error => console.warn("تعذر تسجيل Service Worker:", error));
  }, { once: true });
}

function timeOf(ts){const locale=localStorage.getItem("bubble-chat-language")==="en"?"en-US":"ar-EG";return ts?.toDate?ts.toDate().toLocaleTimeString(locale,{hour:"2-digit",minute:"2-digit"}):(locale==="en-US"?"Now":"الآن")}
function showLogin(msg=""){$("loginView").classList.remove("hidden");$("chatView").classList.add("hidden");$("developerView")?.classList.add("hidden");document.body.classList.remove("dev-mode");document.documentElement.classList.remove("dev-mode");$("loginError").textContent=msg;}
function showChat(){$("loginView").classList.add("hidden");$("developerView")?.classList.add("hidden");document.body.classList.remove("dev-mode");document.documentElement.classList.remove("dev-mode");$("chatView").classList.remove("hidden");}

function expandSidebarWhenNoChat(){
  if(activeChat)return;
  const layout=$("chatView");
  const toggle=$("sidebarToggle");
  if(!layout)return;
  layout.classList.remove("sidebar-collapsed");
  localStorage.setItem("bubble-chat-sidebar-collapsed","false");
  if(toggle){
    toggle.textContent="‹";
    toggle.setAttribute("aria-expanded","true");
    toggle.setAttribute("aria-label","إخفاء الشريط الجانبي");
    toggle.title="إخفاء الشريط الجانبي";
  }
  updateCollapsedUnreadIndicator();
}

// دالة تفعيل الإشعارات الذكية المحدثة (تتعامل مع WebView والويب وتمنع الأخطاء)
async function enablePushNotifications(){
  if(!currentUser)throw new Error(uiText("سجّلي الدخول أولًا","Please log in first."));
  
  if(!("serviceWorker" in navigator) || !("Notification" in window)){
    throw new Error(uiText("هذا المتصفح لا يدعم إشعارات الويب المطلوبة.","This browser does not support web push notifications."));
  }
  
  if(!(await isSupported()))throw new Error(uiText("إشعارات Firebase غير مدعومة في هذا المتصفح","Firebase notifications are not supported in this browser."));
  const permission=await Notification.requestPermission();
  if(permission!=="granted")throw new Error(uiText("لم يتم السماح بالإشعارات","Notification permission was not granted."));
  const swUrl = new URL("./firebase-messaging-sw.js", import.meta.url);
  const appScope = new URL("./", import.meta.url);
  let registration;
  try {
    registration = await navigator.serviceWorker.register(swUrl.href, { scope: appScope.pathname, updateViaCache: "none" });
    await registration.update();
    await navigator.serviceWorker.ready;
  } catch (error) {
    console.error("Service worker registration failed:", error);
    throw new Error(`${uiText("تعذر تسجيل ملف الإشعارات","Could not register the notifications service worker")} (${error?.message || error})`);
  }
  const messaging=getMessaging(app);
  let token;
  try {
    token=await getToken(messaging,{vapidKey:VAPID_PUBLIC_KEY,serviceWorkerRegistration:registration});
  } catch (error) {
    console.error("Firebase push token failed:", error);
    const code = String(error?.code ?? error?.name ?? "unknown");
    const message = String(error?.message ?? error ?? "حدث خطأ غير معروف");
    throw new Error(`${uiText("فشل إنشاء رمز الإشعارات","Failed to create notification token")} (${code}): ${message}`);
  }
  if(!token)throw new Error(uiText("تعذر إنشاء رمز الإشعارات","Could not create a notification token."));
  await setDoc(doc(db,"users",currentUser.uid,"fcmTokens",token),{
    token, platform:"web", updatedAt:serverTimestamp()
  });
  toast(uiText("تم تفعيل الإشعارات على هذا الجهاز ♡","Notifications enabled on this device ♡"));
}

// Android WebView FCM registration.
// The native app may finish retrieving/saving its token after Firebase Auth
// has already completed, so retry briefly instead of silently missing it.
let androidTokenRetryTimer=null;
const androidTokenRegistrationsInFlight=new Set();

async function registerAndroidWebViewToken(user){
  if(!user?.uid)return;

  // This file also runs in ordinary browsers. Do not start a retry loop there;
  // retry only when the Android app has injected its native JavaScript bridge.
  const nativeBridge=window.BubbleNative;
  if(!nativeBridge||typeof nativeBridge.getFcmToken!=="function")return;

  let token="";
  try{
    token=String(nativeBridge.getFcmToken()||"").trim();
  }catch(error){
    console.warn("Could not read the native Android FCM token:",error);
  }

  if(!token){
    if(!androidTokenRetryTimer){
      const uid=user.uid;
      androidTokenRetryTimer=setTimeout(()=>{
        androidTokenRetryTimer=null;
        if(currentUser?.uid===uid)registerAndroidWebViewToken(currentUser);
      },1500);
    }
    return;
  }

  const registrationKey=`${user.uid}:${token}`;
  if(androidTokenRegistrationsInFlight.has(registrationKey))return;
  androidTokenRegistrationsInFlight.add(registrationKey);

  try{
    const tokenRef=doc(db,"users",user.uid,"fcmTokens",token);

    // Token documents intentionally disallow reads in Firestore rules.
    // Write directly (merge) so registration does not fail on a forbidden getDoc.
    await setDoc(tokenRef,{
      token,
      platform:"android",
      updatedAt:serverTimestamp()
    },{merge:true});

    console.info("Android FCM token registered successfully.");
  }catch(error){
    console.warn("Android FCM token registration failed:",error);
  }finally{
    androidTokenRegistrationsInFlight.delete(registrationKey);
  }
}

// The native app can dispatch this when its token becomes available. The
// short retry above remains as a fallback for builds that do not dispatch it.
window.addEventListener("bubble-native-fcm-token-ready",()=>{
  if(currentUser)registerAndroidWebViewToken(currentUser);
});

async function notifyRecipients(threadIdValue,messageIdValue){
  try{
    const idToken=await currentUser.getIdToken();
    const response=await fetch(NOTIFICATION_WORKER_URL,{
      method:"POST",
      headers:{"Content-Type":"application/json","Authorization":`Bearer ${idToken}`},
      body:JSON.stringify({threadId:threadIdValue,messageId:messageIdValue})
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok || !result.ok){
      console.error("Push notification delivery failed:",response.status,result);
      return;
    }
    if(!result.sent){
      console.warn("No browser notification tokens found for recipient:",result);
      return;
    }
    console.info("Browser push notifications sent:",result);
  }catch(error){console.error("Could not call notification worker:",error)}
}


// Avoid an endless "جاري تسجيل الدخول" state when the network/Auth/Firestore stalls.
function withTimeout(promise,ms,label){
  let timer;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{const error=new Error(label||"انتهت مهلة الاتصال");error.code="app/timeout";reject(error);},ms);});
  return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
}

// زر تسجيل الدخول المباشر (منع تام للريفرش)
const loginBtn = $("loginBtn");
if (loginBtn) {
  loginBtn.addEventListener("click", async () => {
    const usernameInput = $("username");
    const passwordInput = $("password");
    const errorEl = $("loginError");
    
    if (!usernameInput || !passwordInput) return;
    
    const name = usernameInput.value.trim();
    const pass = passwordInput.value;
    
    if (![...USERNAMES,DEV_USERNAME].some(n => n.toLowerCase() === name.toLowerCase())) {
      if (errorEl) errorEl.textContent = "اسم المستخدم غير مسموح به.";
      return;
    }
    
    const authClient=name.toLowerCase()==="dev"?developerAuth:auth;
    const previousMode=selectedAuthMode;
    try {
      selectedAuthMode=name.toLowerCase()==="dev"?"developer":"user";
      sessionStorage.setItem("bubble-chat-auth-mode",selectedAuthMode);
      if (errorEl) errorEl.textContent = "جاري تسجيل الدخول...";
      if(loginBtn){loginBtn.disabled=true;loginBtn.setAttribute("aria-busy","true");}
      const credential=await withTimeout(
        signInWithEmailAndPassword(authClient,emailFor(name),pass),
        18000,
        "تأخر رد خادم تسجيل الدخول"
      );
      // Complete the developer transition here instead of relying only on the
      // asynchronous auth observer; this prevents the login label from being
      // left on "جاري تسجيل الدخول" after Firebase Auth succeeds.
      if(name.toLowerCase()==="dev"){
        const profileSnap=await withTimeout(
          getDoc(doc(developerDb,"users",credential.user.uid)),
          12000,
          "تأخر تحميل ملف المطوّر"
        );
        const profile=profileSnap.exists()?profileSnap.data():null;
        if(!profile||String(profile.username||"").toLowerCase()!=="dev"){
          const profileError=new Error("حساب المطوّر غير مُجهّز بشكل صحيح. تأكد من وجود users/{UID} وبداخله username: dev.");
          profileError.code="dev/profile-not-configured";
          throw profileError;
        }
        showDeveloperDashboard();
        if(errorEl)errorEl.textContent="";
      }
    } catch (err) {
      console.error("Login error:", err);
      selectedAuthMode=previousMode;
      sessionStorage.setItem("bubble-chat-auth-mode",selectedAuthMode);
      if(err.code==="app/timeout"){
        await signOut(authClient).catch(()=>{});
        if(errorEl)errorEl.textContent="تعذر تسجيل الدخول حاليًا. حاول مرة أخرى.";
      }else{
        if(errorEl)errorEl.textContent=err.code==="dev/profile-not-configured"
          ?"تعذر فتح لوحة المطوّر. حاول مرة أخرى."
          :err.code==="permission-denied"
            ?"تعذر تسجيل الدخول حاليًا. حاول مرة أخرى."
            :["auth/invalid-credential","auth/wrong-password","auth/user-not-found","auth/invalid-email"].includes(err.code)
              ?"اسم المستخدم أو كلمة المرور غير صحيحة."
              :"تعذر تسجيل الدخول حاليًا. حاول مرة أخرى.";
      }
    } finally {
      if(loginBtn){loginBtn.disabled=false;loginBtn.removeAttribute("aria-busy");}
    }
  });
}

// دعم الضغط على زر Enter لتسجيل الدخول من الحقول مباشرة من غير ريفرش
["username", "password"].forEach(id => {
  $(id)?.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("loginBtn")?.click();
    }
  });
});



// Community inbox, Question of the Day, and message decorations.
let stopInboxMessages=null,stopInboxUnread=null;
let selectedMessageDecoration="";
function updateDecorationButton(){
  const btn=$("sendBtn");if(btn)btn.dataset.decoration=selectedMessageDecoration||"";
}
function ensureDecorationPicker(){
  let picker=$("messageDecorationPicker");if(picker)return picker;
  picker=document.createElement("section");picker.id="messageDecorationPicker";picker.className="message-decoration-picker hidden";picker.setAttribute("aria-label","ديكورات الرسائل");
  picker.innerHTML=`<header class="message-decoration-heading"><strong>ديكورات الرسائل</strong><span>اختار شكل الرسالة</span></header><div class="message-decoration-grid"><button type="button" data-decoration="envelope" class="deco-envelope"><i class="deco-preview deco-preview-envelope">✉️</i><span>ظرف</span></button><button type="button" data-decoration="heart" class="deco-heart-choice"><i class="deco-preview deco-preview-heart">💗</i><span>قلوب</span></button><button type="button" data-decoration="fire" class="deco-fire-choice"><i class="deco-preview deco-preview-fire">🔥</i><span>نار</span></button><button type="button" data-decoration="sparkles" class="deco-sparkles-choice"><i class="deco-preview deco-preview-sparkles">✨</i><span>نجوم</span></button><button type="button" data-decoration="" class="deco-none-choice"><i class="deco-preview deco-preview-none">✕</i><span>بدون</span></button></div>`;
  document.body.append(picker);
  picker.querySelectorAll("[data-decoration]").forEach(b=>b.addEventListener("click",()=>{selectedMessageDecoration=b.dataset.decoration||"";updateDecorationButton();picker.classList.add("hidden");}));
  return picker;
}
function setupMessageDecorationHold(){
  const btn=document.querySelector(".send-btn");if(!btn)return;
  btn.id="sendBtn";
  let holdTimer=null,held=false;
  const placePicker=()=>{const picker=$("messageDecorationPicker"),chat=$("activeChat");if(!picker||!chat)return;const rect=chat.getBoundingClientRect();const left=Math.max(0,Math.min(window.innerWidth-240,rect.left));const width=Math.max(240,Math.min(rect.width,window.innerWidth-left));const composer=document.querySelector("#messageForm.composer")||document.querySelector(".composer");const composerRect=composer?.getBoundingClientRect();picker.style.setProperty("--decoration-chat-left",`${left}px`);picker.style.setProperty("--decoration-chat-width",`${width}px`);picker.style.left=`${left}px`;picker.style.right="auto";picker.style.width=`${width}px`;picker.style.maxWidth=`${width}px`;if(composerRect&&composerRect.top>0)picker.style.setProperty("--decoration-picker-bottom",`${Math.max(0,window.innerHeight-composerRect.top)}px`);};
  window.addEventListener("resize",placePicker);window.addEventListener("orientationchange",placePicker);
  const start=()=>{held=false;clearTimeout(holdTimer);holdTimer=setTimeout(()=>{held=true;const picker=ensureDecorationPicker();placePicker();picker.classList.remove("hidden");},550)};
  const cancel=()=>clearTimeout(holdTimer);
  btn.addEventListener("pointerdown",start);
  ["pointerup","pointerleave","pointercancel"].forEach(ev=>btn.addEventListener(ev,cancel));
  btn.addEventListener("click",e=>{if(held){e.preventDefault();e.stopPropagation();held=false;}});
  document.addEventListener("click",e=>{const p=$("messageDecorationPicker");if(p&&!p.contains(e.target)&&e.target!==btn)p.classList.add("hidden");});
}
setupMessageDecorationHold();

let stopMemberDailyQuestion=null,stopMemberDailyAnswers=null;
const DAILY_REWARD_DELAY_MS=5*60*1000;
function dailyRewardRevealAt(a){return (a?.createdAt?.toMillis?.()||0)+DAILY_REWARD_DELAY_MS;}
function dailyRewardVisible(a){return Date.now()>=dailyRewardRevealAt(a);}
function renderMemberDailyQuestion(questionDoc){
  const list=$("notificationsContent");if(!list||!currentUser)return;
  let host=$("memberDailyQuestion");
  if(!host){host=document.createElement("section");host.id="memberDailyQuestion";host.className="daily-question-card";list.prepend(host);}
  if(!questionDoc){host.remove();if(stopMemberDailyAnswers){stopMemberDailyAnswers();stopMemberDailyAnswers=null;}return;}
  const {id,...q}=questionDoc;const en=isEnglishUi();
  const date=q.createdAt?.toDate?.();
  const dateLabel=date?date.toLocaleString(en?"en-US":"ar-EG",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}):"";
  const explanation=String(q.explanation||"").trim();
  host.innerHTML=`<small class="daily-kicker">${en?"DAILY QUESTION ✨":"سؤال اليوم ✨"}${dateLabel?` · ${$safe(dateLabel)}`:""}</small><h3>${$safe(q.question||"")}</h3><form id="memberDailyAnswerForm"><textarea id="memberDailyAnswer" maxlength="1000" rows="2" placeholder="${en?"Write your answer…":"اكتب إجابتك هنا..."}" required></textarea><button type="submit">${en?"Send answer":"إرسال الإجابة"}</button><small class="daily-answer-state" id="memberDailyAnswerState"></small></form><div class="daily-member-feedback" id="memberDailyFeedback"></div><div class="daily-answer-wall" id="dailyAnswerWall"><strong>${en?"Members' answers":"إجابات الأعضاء"}</strong><div class="daily-answer-list" id="dailyAnswerList"><small>${en?"Loading answers…":"جاري تحميل الإجابات..."}</small></div></div><div class="daily-explanation-wrap"><button type="button" class="daily-explanation-trigger" id="dailyExplanationTrigger" aria-expanded="false" aria-label="${en?"Question explanation":"توضيح سؤال اليوم"}" ${explanation?"":"disabled"}>!</button><div class="daily-explanation-pop hidden" id="dailyExplanationPop" role="status">${$safe(explanation|| (en?"The explanation will be added soon.":"سيتم إضافة توضيح السؤال قريبًا."))}</div></div>`;
  const form=$("memberDailyAnswerForm"),answerInput=$("memberDailyAnswer"),state=$("memberDailyAnswerState"),feedback=$("memberDailyFeedback"),submit=form.querySelector('button[type="submit"]');
  const answerRef=doc(db,"dailyQuestions",id,"answers",currentUser.uid);
  let feedbackTimer=null;
  const paintFeedback=a=>{
    clearTimeout(feedbackTimer);
    if(!dailyRewardVisible(a)){
      feedback.textContent=en?"Your answer has been recorded ✅ Your result (⭐ or 🙊) will appear 5 minutes after you answered.":"تم تسجيل إجابتك ✅ هتظهر لك النتيجة (⭐ أو 🙊) بعد 5 دقايق من الإجابة.";
      feedbackTimer=setTimeout(()=>{if(host.isConnected)paintFeedback(a);},Math.max(500,dailyRewardRevealAt(a)-Date.now()+300));
      return;
    }
    if(a.developerReaction==="star")feedback.textContent=en?"Correct answer ⭐":"إجابة صحيحة ⭐";
    else if(a.developerReaction==="wrong")feedback.textContent=en?"Incorrect answer 🙊":"إجابة خاطئة 🙊";
    else feedback.textContent=en?"Your answer has been recorded.":"تم تسجيل إجابتك.";
  };
  const showSavedAnswer=a=>{
    a={...a,createdAt:a.createdAt||Timestamp.now()};
    answerInput.value=a.answer||"";answerInput.disabled=true;submit.disabled=true;submit.classList.add("hidden");
    state.textContent=en?"Your answer has been submitted and cannot be edited.":"تم إرسال إجابتك، ومش هتقدر تعدّلها.";
    paintFeedback(a);
  };
  getDoc(answerRef).then(snap=>{if(!host.isConnected||$("memberDailyQuestion")!==host)return;if(snap.exists())showSavedAnswer(snap.data());}).catch(console.warn);
  form.onsubmit=async event=>{
    event.preventDefault();const answer=answerInput.value.trim();if(!answer)return;
    submit.disabled=true;state.textContent=en?"Checking and sending…":"جارٍ فحص الإجابة وإرسالها...";
    const keywords=Array.isArray(q.keywords)&&q.keywords.length?q.keywords:(q.keyword?[q.keyword]:[]);
    const developerReaction=dailyAnswerMatchesKeywords(answer,keywords)?"star":"wrong";
    try{await setDoc(answerRef,{uid:currentUser.uid,displayName:currentProfile?.displayName||currentProfile?.username||currentUser.displayName||"عضو",answer,developerReaction,createdAt:serverTimestamp()});showSavedAnswer({answer,developerReaction,createdAt:Timestamp.now()});}
    catch(error){console.error("Daily question answer:",error);if(error.code==="permission-denied"){state.textContent=en?"An answer was already submitted for this question.":"أنت أرسلت إجابتك قبل كده، ومينفعش تعدّلها.";answerInput.disabled=true;submit.classList.add("hidden");}else{state.textContent=en?"Could not send your answer. Please try again.":"تعذر إرسال الإجابة. حاول مرة تانية.";submit.disabled=false;}}
  };
  const trigger=$("dailyExplanationTrigger"),pop=$("dailyExplanationPop");
  trigger?.addEventListener("click",()=>{const open=pop.classList.toggle("hidden")===false;trigger.setAttribute("aria-expanded",String(open));});
  if(stopMemberDailyAnswers){stopMemberDailyAnswers();stopMemberDailyAnswers=null;}
  const answerList=$("dailyAnswerList");
  let wallTimer=null;
  const paintWall=rows=>{
    clearTimeout(wallTimer);
    rows=rows.map(a=>({...a,createdAt:a.createdAt||Timestamp.now()}));
    answerList.innerHTML=rows.length?rows.map(a=>{const shown=dailyRewardVisible(a);const isStar=a.developerReaction==="star";const reward=isStar?"⭐":"🙊";const label=isStar?(en?"Star":"نجمة"):(en?"Monkey":"قرد");const rewardHtml=shown?`<span class="daily-answer-reward" title="${label}" aria-label="${label}">${reward}</span>`:`<span class="daily-answer-reward is-pending" title="${en?"Result appears 5 minutes after answering":"النتيجة بتظهر بعد 5 دقايق من الإجابة"}" aria-label="${en?"Result pending":"النتيجة قيد الانتظار"}">⏳</span>`;return `<article class="daily-answer-item"><div class="daily-answer-person">${$safe(a.displayName|| (en?"Member":"عضو"))}</div><p>${$safe(a.answer||"")}</p>${rewardHtml}</article>`;}).join(""):`<small>${en?"No answers yet.":"لسه مفيش إجابات."}</small>`;
    const waiting=rows.filter(a=>!dailyRewardVisible(a)).map(dailyRewardRevealAt);
    if(waiting.length)wallTimer=setTimeout(()=>{if(host.isConnected&&$("memberDailyQuestion")===host)paintWall(rows);},Math.max(500,Math.min(...waiting)-Date.now()+300));
  };
  stopMemberDailyAnswers=onSnapshot(collection(db,"dailyQuestions",id,"answers"),snap=>{
    if(!host.isConnected||$("memberDailyQuestion")!==host)return;
    const rows=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(a.createdAt?.toMillis?.()||0)-(b.createdAt?.toMillis?.()||0));
    paintWall(rows);
  },error=>{console.warn("Daily answers visibility:",error);answerList.innerHTML=`<small>${en?"Answers are not available right now.":"تعذر عرض الإجابات حاليًا."}</small>`;});
}
function watchDailyQuestionForMembers(){
  if(!currentUser)return;
  if(stopMemberDailyQuestion){stopMemberDailyQuestion();stopMemberDailyQuestion=null;}
  stopMemberDailyQuestion=onSnapshot(query(collection(db,"dailyQuestions"),orderBy("createdAt","desc"),limit(1)),snap=>{
    const latest=snap.docs[0];renderMemberDailyQuestion(latest?{id:latest.id,...latest.data()}:null);
  },error=>{console.warn("Daily question listener:",error);const host=$("memberDailyQuestion");if(host)host.innerHTML=`<small>${isEnglishUi()?"Unable to load the daily question.":"تعذر تحميل سؤال اليوم."}</small>`;});
}

function inboxSeenStorageKey(){return `bubbleInboxSeenAt:${currentUser?.uid||"guest"}`;}
function markInboxAsSeen(){
  try{localStorage.setItem(inboxSeenStorageKey(),String(Date.now()));}catch(e){}
  $("notificationUnreadDot")?.classList.add("hidden");
}
function watchInboxUnread(){
  if(!currentUser)return;
  if(stopInboxUnread){stopInboxUnread();stopInboxUnread=null;}
  const dot=$("notificationUnreadDot");if(!dot)return;
  stopInboxUnread=onSnapshot(query(collection(db,"developerBroadcasts"),orderBy("createdAt","desc"),limit(1)),snap=>{
    const newest=snap.docs[0]?.data()?.createdAt?.toMillis?.()||0;
    const seen=Number(localStorage.getItem(inboxSeenStorageKey())||0);
    const hasUnread=!!newest&&newest>seen;
    dot.classList.toggle("hidden",!hasUnread);
  },err=>console.warn("Inbox unread indicator:",err));
}

// Bubble Chat branded replacements for the browser's native prompt/confirm dialogs.
function ensureBubbleDialog(){
  let modal=$("bubbleNativeDialog");if(modal)return modal;
  modal=document.createElement("div");modal.id="bubbleNativeDialog";modal.className="bubble-native-dialog hidden";
  modal.innerHTML=`<section class="bubble-native-dialog-card" role="dialog" aria-modal="true" aria-labelledby="bubbleNativeDialogTitle"><div class="bubble-native-dialog-mark">♡</div><h3 id="bubbleNativeDialogTitle"></h3><p id="bubbleNativeDialogMessage"></p><textarea id="bubbleNativeDialogInput" class="hidden" rows="4"></textarea><div class="bubble-native-dialog-actions"><button type="button" class="bubble-native-dialog-cancel" id="bubbleNativeDialogCancel">إلغاء</button><button type="button" class="bubble-native-dialog-ok" id="bubbleNativeDialogOk">موافق</button></div></section>`;
  document.body.append(modal);return modal;
}
function showBubbleDialog({title="تأكيد",message="",mode="confirm",value="",okText="موافق",cancelText="إلغاء"}={}){
  const modal=ensureBubbleDialog(),input=$("bubbleNativeDialogInput"),ok=$("bubbleNativeDialogOk"),cancel=$("bubbleNativeDialogCancel");
  $("bubbleNativeDialogTitle").textContent=title;$("bubbleNativeDialogMessage").textContent=message;
  input.value=value;input.classList.toggle("hidden",mode!=="prompt");input.setAttribute("aria-label",title);
  ok.textContent=okText;cancel.textContent=cancelText;cancel.classList.toggle("hidden",mode==="alert");
  modal.classList.remove("hidden");modal.classList.add("is-visible");
  return new Promise(resolve=>{let settled=false;const finish=result=>{if(settled)return;settled=true;modal.classList.remove("is-visible","is-open");modal.classList.add("hidden");ok.removeEventListener("click",yes);cancel.removeEventListener("click",no);modal.removeEventListener("click",outside);document.removeEventListener("keydown",keys);resolve(result);};
    const yes=()=>finish(mode==="prompt"?input.value:true),no=()=>finish(mode==="prompt"?null:false),outside=e=>{if(e.target===modal)no();},keys=e=>{if(e.key==="Escape"){e.preventDefault();no();}else if(e.key==="Enter"&&mode!=="prompt"){e.preventDefault();yes();}else if(e.key==="Enter"&&mode==="prompt"&&!e.shiftKey){e.preventDefault();yes();}};
    if(mode==="prompt")input.focus({preventScroll:true});else ok.focus({preventScroll:true});ok.addEventListener("click",yes);cancel.addEventListener("click",no);modal.addEventListener("click",outside);document.addEventListener("keydown",keys);
  });
}
function askBubbleConfirm(message,title="تأكيد") { return showBubbleDialog({title,message,mode:"confirm",okText:"تأكيد"}); }
function askBubbleInput(message,value="",title="إدخال") { return showBubbleDialog({title,message,mode:"prompt",value,okText:"حفظ"}); }

function ensureElegantConfirm(){
  let modal=$("elegantConfirmModal");if(modal)return modal;
  modal=document.createElement("div");modal.id="elegantConfirmModal";modal.className="elegant-confirm hidden";
  modal.innerHTML=`<section class="elegant-confirm-card" role="dialog" aria-modal="true" aria-labelledby="elegantConfirmTitle"><span class="elegant-confirm-icon">⌫</span><h3 id="elegantConfirmTitle">تأكيد الحذف</h3><p id="elegantConfirmText"></p><div class="elegant-confirm-actions"><button type="button" class="elegant-confirm-cancel" id="elegantConfirmCancel">إلغاء</button><button type="button" class="elegant-confirm-delete" id="elegantConfirmDelete">حذف</button></div></section>`;
  document.body.append(modal);return modal;
}
function askElegantDelete(message){
  const modal=ensureElegantConfirm();$("elegantConfirmText").textContent=message;
  modal.classList.remove("hidden");modal.classList.add("is-visible");
  return new Promise(resolve=>{
    const finish=value=>{modal.classList.remove("is-visible");modal.classList.add("hidden");$("elegantConfirmCancel").removeEventListener("click",cancel);$("elegantConfirmDelete").removeEventListener("click",yes);modal.removeEventListener("click",outside);document.removeEventListener("keydown",escape);resolve(value);};
    const cancel=()=>finish(false),yes=()=>finish(true),outside=e=>{if(e.target===modal)finish(false)},escape=e=>{if(e.key==="Escape")finish(false)};
    $("elegantConfirmCancel").addEventListener("click",cancel);$("elegantConfirmDelete").addEventListener("click",yes);modal.addEventListener("click",outside);document.addEventListener("keydown",escape);
  });
}
function startMemberInbox(){
  watchInboxUnread();
  watchStoriesUnread();
  watchDailyQuestionForMembers();
  if(stopInboxMessages)stopInboxMessages();
  const list=$("notificationsContent");if(!list||!currentUser)return;
  if(!$("developerBroadcastList"))list.innerHTML=`<div id="developerBroadcastList"></div>`;
  stopInboxMessages=onSnapshot(query(collection(db,"developerBroadcasts"),orderBy("createdAt","desc"),limit(30)),snap=>{
    renderInboxMessages(snap.docs.map(d=>({id:d.id,...d.data()})));
  },err=>{console.warn("Inbox listener:",err);const target=$("developerBroadcastList");if(target)target.innerHTML=`<p class="inbox-empty">${isEnglishUi()?"Unable to load inbox.":"تعذر تحميل البريد."}</p>`;});
}
const inboxReplyStops=new Map();
function renderInboxMessages(items){
  const list=$("notificationsContent");if(!list)return;
  const en=isEnglishUi();
  let target=$("developerBroadcastList");
  if(!target){list.innerHTML=`<div id="developerBroadcastList"></div>`;target=$("developerBroadcastList");}
  const newest=[...items].sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0))[0];
  target.dataset.sortTime=String(newest?.createdAt?.toMillis?.()||0);
  const ordered=[...items].sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
  const categories=[...new Set(ordered.map(m=>m.category||"عام"))];
  target.innerHTML=categories.map(category=>{const group=ordered.filter(m=>(m.category||"عام")===category);return `<section class="inbox-category"><h3 class="inbox-category-title">${$safe(category)}</h3>`+group.map((m,index)=>{const date=m.createdAt?.toDate?.();const dateLabel=date?date.toLocaleString(en?"en-US":"ar-EG",{year:"numeric",month:"long",day:"numeric",hour:"2-digit",minute:"2-digit"}):timeOf(m.createdAt);const media=m.mediaUrl?(m.mediaType==="video"?`<video class="inbox-attachment" src="${$safe(m.mediaUrl)}" controls playsinline preload="metadata"></video>`:`<img class="inbox-attachment" src="${$safe(m.mediaUrl)}" alt="مرفق البريد" loading="lazy">`):"";const poll=Array.isArray(m.choices)&&m.choices.length?`<div class="inbox-poll" data-poll="${$safe(m.id)}"><div class="inbox-poll-options">${m.choices.map((choice,i)=>`<label><input type="radio" name="poll-${$safe(m.id)}" value="${i}"><span>${$safe(choice)}</span></label>`).join("")}</div><button type="button" class="inbox-poll-submit" data-vote="${$safe(m.id)}">${en?"Confirm choice":"تأكيد الاختيار"}</button><small class="inbox-poll-state">${en?"Choose one option only.":"اختار إجابة واحدة بس."}</small></div>`:"";return `<article class="inbox-message ${index>0?'inbox-message-collapsed':''}" data-inbox-message="${$safe(m.id)}" data-inbox-category="${$safe(category)}"><button type="button" class="inbox-collapse-toggle" aria-expanded="${index===0?'true':'false'}"><span>${$safe(m.title||(en?"Inbox message":"رسالة بريد"))}</span><small>${dateLabel}</small><b aria-hidden="true">⌄</b></button><div class="inbox-message-content"><small class="inbox-date">${dateLabel}</small><h3>${$safe(m.title||(en?"Inbox message":"رسالة بريد"))}</h3><p>${$safe(m.body||"")}</p>${media}${poll}</div></article>`}).join("")+`</section>`}).join("")||`<p class="inbox-empty">${en?"No inbox messages yet.":"لا توجد رسائل في البريد حتى الآن."}</p>`;
  target.querySelectorAll(".inbox-collapse-toggle").forEach(btn=>btn.addEventListener("click",()=>{const card=btn.closest(".inbox-message");card.classList.toggle("inbox-message-collapsed");btn.setAttribute("aria-expanded",String(!card.classList.contains("inbox-message-collapsed")));}));

  target.querySelectorAll('[data-vote]').forEach(btn=>{const messageId=btn.dataset.vote,wrap=btn.closest('[data-poll]');const voteRef=doc(db,"developerBroadcasts",messageId,"votes",currentUser.uid);getDoc(voteRef).then(v=>{const state=wrap.querySelector('.inbox-poll-state');if(v.exists()){wrap.querySelectorAll('input').forEach(input=>{input.disabled=true;input.checked=Number(input.value)===v.data().choiceIndex;});btn.disabled=true;state.textContent=en?"Your choice has been recorded.":"تم تسجيل اختيارك ومش هتقدر تصوّت تاني.";}}).catch(console.warn);btn.onclick=async()=>{const selected=wrap.querySelector('input:checked');const state=wrap.querySelector('.inbox-poll-state');if(!selected){state.textContent=en?"Choose one option first.":"اختار إجابة الأول.";return;}btn.disabled=true;try{await setDoc(voteRef,{uid:currentUser.uid,choiceIndex:Number(selected.value),choice:items.find(x=>x.id===messageId).choices[Number(selected.value)],createdAt:serverTimestamp()});wrap.querySelectorAll('input').forEach(input=>input.disabled=true);state.textContent=en?"Your choice has been recorded.":"تم تسجيل اختيارك ومش هتقدر تصوّت تاني.";}catch(err){console.error(err);state.textContent=en?"You have already voted or the vote failed.":"إما إنك صوّت قبل كده أو حصلت مشكلة.";btn.disabled=false;}};});
}
function normalizeDailyAnswerText(value){
  return String(value||"").toLocaleLowerCase("ar")
    .replace(/[\u064B-\u065F\u0670\u0640]/g,"")
    .replace(/[أإآٱ]/g,"ا")
    .replace(/ى/g,"ي")
    .replace(/[ؤئ]/g,"ء")
    .replace(/[ـ.,،؛:!?؟"'`()[\]{}<>]/g," ")
    .replace(/\s+/g," ").trim();
}
const DAILY_KEYWORD_SPELLING_VARIANTS={
  "الله":["اللة","اللاه"],
  "محمد":["محم","محد"],
  "الصلاة":["الصلاه","الصله","صلات"],
  "الزكاة":["الزكاه","الزكا"],
  "رمضان":["رمظان","رمضانن"],
  "القرآن":["القران","القرءان","القرأن"],
  "الوضوء":["الوضو","الوضؤ"],
  "الفجر":["الفجرر"],
  "الجمعة":["الجمعه","الجمع"],
  "الرحمة":["الرحمه","الرحمه"],
  "التوبة":["التوبه","التوبا"],
  "الصدقة":["الصدقه","الصدقه"],
  "مكة":["مكه","مكه"],
  "الكعبة":["الكعبه","الكعب"],
  "الإسلام":["الاسلام","الاسلم"]
};
function dailyAnswerMatchesKeywords(answer,keywords){
  const normalized=normalizeDailyAnswerText(answer);
  return (Array.isArray(keywords)?keywords:[]).some(keyword=>{
    const key=normalizeDailyAnswerText(keyword);
    if(!key)return false;
    const variants=[key,...(DAILY_KEYWORD_SPELLING_VARIANTS[keyword]||[]).map(normalizeDailyAnswerText)];
    return variants.some(v=>v && (` ${normalized} `).includes(` ${v} `));
  });
}

function setupDeveloperCommunity(){
  if($("devPublishQuestion")?.dataset.bound)return;
  const publish=$("devPublishQuestion");if(!publish)return;
  publish.dataset.bound="1";
  publish.addEventListener("click",async()=>{
    const question=$("devDailyQuestion").value.trim(),keywords=$("devDailyKeyword").value.split(/[\n,،]+/).map(x=>x.trim()).filter(Boolean),explanation=$("devDailyExplanation")?.value.trim()||"";if(!question||!keywords.length){$("devQuestionState").textContent="اكتب السؤال وكلمة مفتاحية واحدة على الأقل.";return;}
    publish.disabled=true;
    try{const ref=await addDoc(collection(developerDb,"dailyQuestions"),{question,keywords,keyword:keywords[0],explanation,createdAt:serverTimestamp(),createdBy:developerAuth.currentUser.uid});$("devDailyQuestion").value="";$("devDailyKeyword").value="";if($("devDailyExplanation"))$("devDailyExplanation").value="";$("devQuestionState").textContent="تم نشر سؤال اليوم بنجاح ♡";watchDeveloperAnswers(ref.id);}
    catch(e){console.error(e);$("devQuestionState").textContent="تعذر نشر السؤال. تحقق من قواعد Firestore.";}
    finally{publish.disabled=false;}
  });
  $("devBroadcastMedia")?.addEventListener("change",event=>{const host=$("devBroadcastMediaPreview");if(!host)return;host.replaceChildren();const file=event.target.files?.[0];if(!file)return;const url=URL.createObjectURL(file);const node=document.createElement(file.type.startsWith("video/")?"video":"img");node.src=url;if(node.tagName==="VIDEO"){node.controls=true;node.muted=true;node.playsInline=true;}host.appendChild(node);});
  $("devSendBroadcast")?.addEventListener("click",async()=>{
    const title=$("devBroadcastTitle").value.trim(),body=$("devBroadcastBody").value.trim(),choices=$("devBroadcastChoices").value.split("\n").map(x=>x.trim()).filter(Boolean),category=$("devBroadcastCategory")?.value.trim()||"عام",file=$("devBroadcastMedia")?.files?.[0];
    if(!body||choices.length===1||choices.length>12){$("devBroadcastState").textContent="اكتب نص البريد، واترك الاختيارات فارغة أو أضف اختيارين على الأقل.";return;}
    const btn=$("devSendBroadcast");btn.disabled=true;
    try{
      let mediaUrl="",mediaType="";
      if(file){if(!file.type.startsWith("image/")&&!file.type.startsWith("video/"))throw new Error("اختار صورة أو فيديو فقط");if(file.size>100*1024*1024)throw new Error("حجم الملف أكبر من 100MB");mediaUrl=await uploadChatMedia(file);mediaType=file.type.startsWith("video/")?"video":"image";}
      await addDoc(collection(developerDb,"developerBroadcasts"),{title,body,choices,category,...(mediaUrl?{mediaUrl,mediaType}:{}),createdAt:serverTimestamp(),createdBy:developerAuth.currentUser.uid});
      $("devBroadcastTitle").value="";$("devBroadcastBody").value="";$("devBroadcastChoices").value="";if($("devBroadcastMedia"))$("devBroadcastMedia").value="";
      $("devBroadcastState").textContent=choices.length?"تم إرسال البريد مع الاختيارات ♡":"تم إرسال البريد العادي ♡";
    }catch(e){console.error(e);$("devBroadcastState").textContent=e.message||"تعذر الإرسال. راجع سجل المطوّر.";}
    finally{btn.disabled=false;}
  });
  const latest=query(collection(developerDb,"dailyQuestions"),orderBy("createdAt","desc"),limit(1));
  onSnapshot(latest,s=>{if(s.docs[0])watchDeveloperAnswers(s.docs[0].id);},e=>console.warn(e));
  setupDeveloperContentManagement();
}
const devInboxReplyStops=new Map();
function setupDeveloperContentManagement(){
  const sectionHost=$("devBroadcastManagement");if(!sectionHost||sectionHost.dataset.bound)return;sectionHost.dataset.bound="1";
  onSnapshot(collection(developerDb,"developerBroadcasts"),snap=>{
    const en=isEnglishUi();const section=$("devBroadcastManagement");if(!section)return;
    const orderedDocs=[...snap.docs].sort((a,b)=>(b.data().createdAt?.toMillis?.()||0)-(a.data().createdAt?.toMillis?.()||0));
    const ids=new Set(snap.docs.map(d=>d.id));
    for(const [id,stop] of devInboxReplyStops){if(!ids.has(id)){stop();devInboxReplyStops.delete(id);}}
    section.innerHTML=`<h3>${en?"Inbox messages":"رسائل البريد"} (${snap.size})</h3>`+orderedDocs.map(d=>{const m=d.data();return `<article class="dev-inbox-card"><div class="dev-inbox-message"><b>${$safe(m.title||(en?"Inbox message":"رسالة بريد"))}</b><p>${$safe(m.body||"")}</p><small>${$safe((m.choices||[]).join(" · "))}</small></div><button type="button" class="secondary" data-edit-broadcast="${$safe(d.id)}">تعديل</button><button type="button" class="danger dev-delete-mail" data-delete-broadcast="${$safe(d.id)}">${en?"Delete message":"حذف البريد"}</button></article>`;}).join("")||`<small>${en?"No messages.":"لا توجد رسائل."}</small>`;
    // Show live poll results in the developer controls: voters and non-voters per choice.
    orderedDocs.filter(d=>Array.isArray(d.data().choices)&&d.data().choices.length>0).forEach(d=>{
      const card=section.querySelector(`[data-edit-broadcast="${d.id}"]`)?.closest(".dev-inbox-card");if(!card)return;
      const host=document.createElement("div");host.className="dev-poll-results";host.innerHTML=`<strong>${en?"Poll results":"نتائج الاختيارات"}</strong><small>${en?"Loading…":"جارٍ تحميل النتائج…"}</small>`;card.appendChild(host);
      (async()=>{try{
        const votesSnap=await getDocs(collection(developerDb,"developerBroadcasts",d.id,"votes"));
        let userDocs=[];try{const usersSnap=await getDocs(collection(developerDb,"users"));userDocs=usersSnap.docs.map(u=>({id:u.id,...u.data()}));}catch(_){}
        const votes=votesSnap.docs.map(v=>({uid:v.id,...v.data()}));const userName=uid=>{const u=userDocs.find(x=>x.id===uid);return u?.displayName||u?.username||u?.name||uid;};
        const choices=d.data().choices||[];host.innerHTML=`<strong>${en?"Poll results":"نتائج الاختيارات"}</strong>`+choices.map((choice,i)=>{const voters=votes.filter(v=>Number(v.choiceIndex)===i);const votedIds=new Set(votes.map(v=>v.uid));const nonvoters=userDocs.filter(u=>!votedIds.has(u.id));return `<div class="dev-poll-choice"><b>${$safe(choice)} (${voters.length})</b><small>${en?"Selected":"اختاروا"}: ${voters.map(v=>$safe(userName(v.uid))).join("، ")||"—"}</small><small>${en?"Didn't select":"لم يختاروا"}: ${nonvoters.map(u=>$safe(userName(u.id))).join("، ")||"—"}</small></div>`;}).join("");
      }catch(err){console.warn("Poll results load:",err);host.innerHTML=`<strong>${en?"Poll results":"نتائج الاختيارات"}</strong><small>${en?"Could not load voter details":"تعذر تحميل أسماء المشاركين"}</small>`;}})();
    });
    section.querySelectorAll("[data-edit-broadcast]").forEach(btn=>btn.onclick=async()=>{const id=btn.dataset.editBroadcast;const snap=await getDoc(doc(developerDb,"developerBroadcasts",id));if(!snap.exists())return;const data=snap.data();const title=await askBubbleInput("عنوان البريد",data.title||"","تعديل البريد");if(title===null)return;const body=await askBubbleInput("نص البريد",data.body||"","تعديل البريد");if(body===null)return;const choicesText=await askBubbleInput("الاختيارات (كل اختيار في سطر)",(data.choices||[]).join("\n"),"تعديل الاختيارات");if(choicesText===null)return;const choices=choicesText.split("\n").map(x=>x.trim()).filter(Boolean);if(!body.trim()||choices.length===1||choices.length>12){toast("اترك الاختيارات فارغة أو أضف اختيارين على الأقل.");return;}try{await updateDoc(doc(developerDb,"developerBroadcasts",id),{title:title.trim(),body:body.trim(),choices,updatedAt:serverTimestamp()});toast("تم تعديل البريد ♡");}catch(e){console.error(e);toast("تعذر تعديل البريد.");}});
    section.querySelectorAll("[data-delete-broadcast]").forEach(btn=>btn.onclick=async()=>{const id=btn.dataset.deleteBroadcast;if(!await askElegantDelete(en?"Delete this inbox message and all its replies?":"هل تريد حذف رسالة البريد دي وكل الردود المرتبطة بيها؟"))return;btn.disabled=true;try{const replies=await getDocs(collection(developerDb,"developerBroadcasts",id,"replies"));await Promise.all(replies.docs.map(r=>deleteDoc(r.ref)));await deleteDoc(doc(developerDb,"developerBroadcasts",id));$("devBroadcastState").textContent=en?"Message deleted.":"تم حذف رسالة البريد وردودها.";}catch(err){console.error("Delete inbox message:",err);btn.disabled=false;$("devBroadcastState").textContent=(en?"Delete failed: ":"فشل الحذف: ")+(err.code||err.message||"");}});

  },e=>{console.error("Broadcast management listener:",e);recordDevError("Inbox management listener",e);const section=$("devBroadcastManagement");if(section)section.innerHTML=`<p class="inbox-empty">${isEnglishUi()?"Could not load inbox management: ":"تعذر تحميل إدارة البريد: "}${$safe(e.code||e.message||"")}</p>`;});
  onSnapshot(collection(developerDb,"dailyQuestions"),snap=>{
    const en=isEnglishUi();const section=$("devQuestionManagement");if(!section)return;
    const orderedQuestions=[...snap.docs].sort((a,b)=>(b.data().createdAt?.toMillis?.()||0)-(a.data().createdAt?.toMillis?.()||0));
    section.innerHTML=`<h3>${en?"Published questions":"الأسئلة المنشورة"} (${snap.size})</h3>`+orderedQuestions.map(d=>`<article class="dev-answer-row"><div><b>${$safe(d.data().question||"")}</b></div><button type="button" class="danger" data-delete-question="${$safe(d.id)}">${en?"Delete":"حذف السؤال"}</button></article>`).join("");
    section.querySelectorAll("[data-delete-question]").forEach(btn=>btn.onclick=async()=>{if(!await askElegantDelete(en?"Delete this question and all its answers?":"هل تريد حذف سؤال اليوم وكل الإجابات المرتبطة بيه؟"))return;btn.disabled=true;try{const qid=btn.dataset.deleteQuestion;const answers=await getDocs(collection(developerDb,"dailyQuestions",qid,"answers"));await Promise.all(answers.docs.map(a=>deleteDoc(a.ref)));await deleteDoc(doc(developerDb,"dailyQuestions",qid));$("devQuestionState").textContent=en?"Question and answers deleted.":"تم حذف السؤال وإجاباته.";}catch(err){console.error(err);btn.disabled=false;$("devQuestionState").textContent=(en?"Delete failed: ":"فشل الحذف: ")+(err.code||err.message||"");}});
  },e=>console.warn("Question management:",e));
}
let stopDevAnswers=null;
function watchDeveloperAnswers(questionId){
  if(stopDevAnswers)stopDevAnswers();
  const host=$("devQuestionAnswers");if(!host)return;
  stopDevAnswers=onSnapshot(query(collection(developerDb,"dailyQuestions",questionId,"answers"),orderBy("createdAt","asc")),snap=>{
    const en=isEnglishUi();
    host.innerHTML=`<h3>${en?"Members' answers":"إجابات الأعضاء"} (${snap.size})</h3>`+snap.docs.map(d=>{const a=d.data();const result=a.developerReaction==="star"?"⭐":"🙊";const label=a.developerReaction==="star"?(en?"Correct":"صحيحة"):(en?"Incorrect":"خاطئة");return `<article class="dev-answer-row"><div><b>${$safe(a.displayName||"عضو")}</b><p>${$safe(a.answer||"")}</p></div><div class="dev-answer-result" title="${label}">${result}</div></article>`}).join("");
  },e=>{console.warn(e);host.textContent="تعذر تحميل الإجابات.";});
}
$("notificationsEntry")?.addEventListener("click",()=>{markInboxAsSeen();$("notificationsModal").classList.remove("hidden");startMemberInbox();});
$("closeNotifications")?.addEventListener("click",()=>{$("notificationsModal").classList.add("hidden");});
$("notificationsModal")?.addEventListener("click",e=>{if(e.target===$("notificationsModal"))$("notificationsModal").classList.add("hidden");});

// Developer console: intentionally aggregate-only; it never queries user profiles,
// conversations, message contents, or notification tokens.
let stopMaintenanceWatch=null,maintenanceGuardStop=null,maintenanceNoticeDismissed=false,stopSnowballDiagnostics=null;
function watchSnowballDeveloperInbox(){
  const host=$("devSnowballInbox");if(!host||host.dataset.bound)return;host.dataset.bound="1";
  onSnapshot(query(collection(developerDb,"snowballDeveloperMessages"),orderBy("createdAt","desc"),limit(100)),snap=>{
    const rows=snap.docs.map(d=>{const m=d.data();const when=m.createdAt?.toDate?.()?.toLocaleString("ar-EG")||(m.createdAt?new Date(m.createdAt).toLocaleString("ar-EG"):"وقت غير متاح");return `<article class="dev-answer-row"><div><b>${$safe(m.senderName||"عضوة")}</b><small>${$safe(m.groupName||"جروب")} · ${$safe(when)}</small><p>${$safe(m.text||"")}</p></div></article>`;});
    host.innerHTML=rows.join("")||"<small>لا توجد رسائل جديدة من SnowBall.</small>";
  },error=>{host.textContent="تعذر تحميل رسائل SnowBall: "+(error.code||error.message||"");recordDevError("SnowBall developer inbox",error);});
}
function ensureDeveloperView(){
  let view=$("developerView");if(view)return view;
  view=document.createElement("section");view.id="developerView";view.className="developer-view hidden";
  view.innerHTML=`<div class="dev-card"><header class="dev-header"><div class="dev-mark">●</div><div><p class="dev-kicker">BUBBLE CHAT · CONTROL CENTER</p><h1>لوحة المطوّر</h1><p class="dev-sub">إدارة التشغيل والصيانة ومتابعة حالة التطبيق</p></div><span class="dev-build-tag">DEV CONSOLE</span></header><div class="dev-grid">
  <section class="dev-panel"><h2>وضع الصيانة</h2><label>مدة الفاصل بالدقائق<input id="devMaintenanceMinutes" type="number" min="1" max="10080" value="30"></label><div class="dev-presets"><button type="button" class="secondary" data-dev-minutes="15">15 دقيقة</button><button type="button" class="secondary" data-dev-minutes="60">ساعة</button><button type="button" class="secondary" data-dev-minutes="180">3 ساعات</button><button type="button" class="secondary" data-dev-minutes="1440">يوم</button><button type="button" class="secondary" id="devOpenEnded">وقت مفتوح</button></div><label>رسالة للمستخدمين<input id="devMaintenanceMessage" maxlength="140" value="نعمل على تحسين Bubble Chat لتجربة أفضل ♡"></label><div class="dev-actions"><button id="devStartMaintenance" type="button">تفعيل فاصل الصيانة</button><button id="devStopMaintenance" type="button" class="secondary">إنهاء الصيانة</button></div><p id="devMaintenanceState" class="dev-state">جاري قراءة حالة التشغيل...</p></section>
  <section class="dev-panel"><h2>صحة التطبيق</h2><div class="dev-stats dev-stats-four"><div><b id="devRuntimeStatus">يعمل</b><small>حالة الواجهة</small></div><div><b id="devErrorCount">0</b><small>أخطاء مسجلة</small></div><div><b id="devOnlineState">متصل</b><small>الاتصال</small></div><div><b id="devFirebaseState">غير مفحوص</b><small>Firebase</small></div></div><div class="dev-actions dev-tools"><button id="devCheckFirebase" type="button">فحص اتصال Firebase</button><button id="devCopyReport" type="button" class="secondary">نسخ تقرير تقني</button><button id="devDownloadErrors" type="button" class="secondary">تنزيل سجل الأخطاء</button><button id="devReloadApp" type="button" class="secondary">إعادة تحميل التطبيق</button></div><p id="devHealthState" class="dev-state" aria-live="polite">لم يتم إجراء فحص بعد.</p></section>
  <section class="dev-panel dev-panel-wide"><h2>سجل الأخطاء والتشخيص</h2><p class="dev-state">سجل SnowBall هنا للمطوّر فقط، ولا يظهر للأعضاء.</p><pre id="devErrorLog" class="dev-log">لا توجد أخطاء مسجلة.</pre><pre id="devSnowballRemoteLog" class="dev-log">جاري تحميل تشخيص SnowBall...</pre><h3>رسائل SnowBall للمطوّر</h3><div id="devSnowballInbox" class="dev-question-answers">جاري تحميل الرسائل...</div><div class="dev-actions"><button id="devClearErrors" type="button" class="secondary">مسح السجل المحلي</button></div></section>
  <section class="dev-panel"><h2>معلومات البيئة</h2><div class="dev-info-grid"><span>المتصفح</span><b id="devBrowserInfo">—</b><span>الشاشة</span><b id="devScreenInfo">—</b><span>اللغة</span><b id="devLanguageInfo">—</b><span>الذاكرة التقريبية</span><b id="devMemoryInfo">غير متاحة</b></div></section>
  <section class="dev-panel dev-panel-wide"><h2>سؤال اليوم ✨</h2><label>السؤال<textarea id="devDailyQuestion" maxlength="500" rows="3" placeholder="اكتب سؤال اليوم..."></textarea></label><label>الكلمات المفتاحية (كل كلمة في سطر)<textarea id="devDailyKeyword" maxlength="500" rows="3" placeholder="اكتب كل كلمة مفتاحية في سطر"></textarea></label><label>توضيح / إجابة سؤال اليوم التي تظهر عند الضغط على علامة التعجب<textarea id="devDailyExplanation" maxlength="1200" rows="3" placeholder="اكتب الإجابة الصحيحة أو شرح السؤال هنا..."></textarea></label><button id="devPublishQuestion" type="button">نشر السؤال</button><p id="devQuestionState" class="dev-state"></p><div id="devQuestionAnswers" class="dev-question-answers"></div><div id="devQuestionManagement" class="dev-question-answers"></div></section>
  <section class="dev-panel dev-panel-wide"><h2>رسالة إلى البريد ♡</h2><label>عنوان الرسالة<input id="devBroadcastTitle" maxlength="90" placeholder="عنوان الرسالة"></label><label>نص الرسالة<textarea id="devBroadcastBody" maxlength="2000" rows="4" placeholder="اكتب رسالة للأعضاء..."></textarea></label><label>نوع البريد<input id="devBroadcastCategory" maxlength="40" value="عام" placeholder="مثال: عام، تحديثات، تنبيه"></label><label>اختيارات الأعضاء (اختياري، كل اختيار في سطر)<textarea id="devBroadcastChoices" maxlength="1000" rows="4" placeholder="اتركها فارغة لبريد عادي بلا تصويت"></textarea></label><label>صورة أو فيديو (اختياري)<input id="devBroadcastMedia" type="file" accept="image/*,video/*"></label><div id="devBroadcastMediaPreview" class="dev-broadcast-media-preview"></div><button id="devSendBroadcast" type="button">إرسال الرسالة للأعضاء</button><p id="devBroadcastState" class="dev-state"></p><div id="devBroadcastManagement" class="dev-question-answers"></div></section>
  </div><div class="dev-quickbar"><button id="devScrollTop" type="button" class="dev-top-button">↑ العودة للأعلى</button><button id="devClearLocalErrors" type="button" class="secondary">تنظيف سجل الأخطاء</button></div><button id="devLogout" class="dev-logout" type="button">تسجيل الخروج</button></div>`;
  document.querySelector(".app-shell")?.prepend(view);
  setupDeveloperCommunity();
  watchSnowballDeveloperInbox();
  const errors=[];window.__bubbleDevErrors=errors;
  window.addEventListener("error",e=>{recordDevError("Runtime",e.message||"Runtime error");});
  window.addEventListener("unhandledrejection",e=>{recordDevError("Unhandled rejection",e.reason?.message||e.reason||"Unhandled rejection");});
  let maintenanceOpenEnded=false;
  $("devOpenEnded").onclick=()=>{maintenanceOpenEnded=true;$("devMaintenanceMinutes").value="";document.querySelectorAll("[data-dev-minutes]").forEach(b=>b.classList.remove("active"));$("devOpenEnded").classList.add("active");};
  $("devStartMaintenance").onclick=async()=>{const minutes=Math.max(1,Math.min(10080,Number($("devMaintenanceMinutes").value)||30));const message=$("devMaintenanceMessage").value.trim()||"نعمل على تحسين Bubble Chat ♡";try{const payload={enabled:true,message,startedAt:serverTimestamp(),endsAt:maintenanceOpenEnded?null:Timestamp.fromMillis(Date.now()+minutes*60000),durationMinutes:maintenanceOpenEnded?null:minutes,openEnded:maintenanceOpenEnded,updatedAt:serverTimestamp()};await setDoc(doc(developerDb,"system","maintenance"),payload,{merge:true});$("devMaintenanceState").textContent=maintenanceOpenEnded?"تم تفعيل الصيانة بوقت مفتوح.":`تم تفعيل الصيانة لمدة ${minutes} دقيقة.`;}catch(e){$("devMaintenanceState").textContent="تعذر تفعيل الصيانة. راجع سجل المطوّر.";recordDevError("Maintenance activation",e);}};
  $("devStopMaintenance").onclick=async()=>{try{await setDoc(doc(developerDb,"system","maintenance"),{enabled:false,updatedAt:serverTimestamp()},{merge:true});$("devMaintenanceState").textContent="تم إنهاء الصيانة.";}catch(e){$("devMaintenanceState").textContent="تعذر إنهاء الصيانة: "+(e.message||e);}};
  $("devClearErrors").onclick=()=>{errors.length=0;paintDevErrors();};
  $("devClearLocalErrors").onclick=()=>{errors.length=0;paintDevErrors();$("devHealthState").textContent="تم تنظيف سجل الأخطاء المحلي.";};
  document.querySelectorAll("[data-dev-minutes]").forEach(button=>button.onclick=()=>{maintenanceOpenEnded=false;$("devMaintenanceMinutes").value=button.dataset.devMinutes;$("devOpenEnded").classList.remove("active");});
  $("devCheckFirebase").onclick=async()=>{const out=$("devHealthState");out.textContent="جاري فحص الاتصال...";try{await getDoc(doc(developerDb,"system","maintenance"));$("devFirebaseState").textContent="متصل";out.textContent="اتصال Firebase يعمل بنجاح.";}catch(error){$("devFirebaseState").textContent="فشل";out.textContent="فشل اتصال Firebase: "+(error.code||error.message||"خطأ غير معروف");recordDevError("Firebase health check",error);}};
  $("devCopyReport").onclick=async()=>{const report=buildDevReport();try{await navigator.clipboard.writeText(report);$("devHealthState").textContent="تم نسخ التقرير التقني. لا يتضمن بيانات شخصية أو محادثات.";}catch{$("devHealthState").textContent="تعذر النسخ التلقائي؛ استخدم تنزيل سجل الأخطاء.";}};
  $("devDownloadErrors").onclick=()=>{const blob=new Blob([buildDevReport()+"\n\nسجل الأخطاء:\n"+((window.__bubbleDevErrors||[]).join("\n")||"لا توجد أخطاء")],{type:"text/plain;charset=utf-8"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="bubble-chat-dev-diagnostics.txt";a.click();URL.revokeObjectURL(url);};
  $("devReloadApp").onclick=()=>location.reload();$("devScrollTop").onclick=()=>{const scroller=$("developerView");if(scroller){scroller.scrollTo({top:0,left:0,behavior:"smooth"});scroller.scrollTop=0;}document.scrollingElement?.scrollTo({top:0,behavior:"smooth"});};
  $("devLogout").onclick=async()=>{selectedAuthMode="user";sessionStorage.setItem("bubble-chat-auth-mode","user");await signOut(developerAuth);if(auth.currentUser){showLogin("تم تسجيل الخروج من لوحة المطوّر. سجّل دخولك بحسابك العادي.");}else showLogin();};
  window.addEventListener("online",paintDevErrors);window.addEventListener("offline",paintDevErrors);
  return view;
}
function recordDevError(label,error){const errors=window.__bubbleDevErrors||[];errors.push(`${new Date().toLocaleTimeString()} · ${label}: ${error?.code||error?.message||String(error)}`);if(errors.length>100)errors.splice(0,errors.length-100);paintDevErrors();}
function buildDevReport(){const memory=performance.memory?.usedJSHeapSize?`${Math.round(performance.memory.usedJSHeapSize/1048576)} MB`:"غير متاحة";return [`Bubble Chat diagnostics`,`Time: ${new Date().toISOString()}`,`Online: ${navigator.onLine}`,`Language: ${navigator.language}`,`Screen: ${screen.width}x${screen.height}`,`Viewport: ${innerWidth}x${innerHeight}`,`User agent: ${navigator.userAgent}`,`JS heap: ${memory}`,`Errors: ${(window.__bubbleDevErrors||[]).length}`].join("\n");}
function paintDevErrors(){if(!$("developerView"))return;const errors=window.__bubbleDevErrors||[];$("devErrorCount").textContent=String(errors.length);$("devErrorLog").textContent=errors.slice(-40).join("\n")||"لا توجد أخطاء مسجلة.";$("devOnlineState").textContent=navigator.onLine?"متصل":"غير متصل";$("devBrowserInfo").textContent=navigator.userAgent.includes("Firefox")?"Firefox":navigator.userAgent.includes("Edg")?"Edge":navigator.userAgent.includes("Chrome")?"Chrome":navigator.userAgent.includes("Safari")?"Safari":"متصفح آخر";$("devScreenInfo").textContent=`${screen.width} × ${screen.height}`;$("devLanguageInfo").textContent=navigator.language||"—";$("devMemoryInfo").textContent=performance.memory?.usedJSHeapSize?`${Math.round(performance.memory.usedJSHeapSize/1048576)} MB`:"غير متاحة";}
function watchSnowballDiagnostics(){
  if(stopSnowballDiagnostics){stopSnowballDiagnostics();stopSnowballDiagnostics=null;}
  const host=$("devSnowballRemoteLog");if(!host)return;
  host.textContent="جاري تحميل تشخيص SnowBall...";
  stopSnowballDiagnostics=onSnapshot(query(collection(developerDb,"snowballDiagnostics"),orderBy("createdAt","desc"),limit(40)),snap=>{
    const reasonLabels={
      "not-addressed":"الرسالة لم تحقق شروط مناداة SnowBall أو الرد عليها",
      "cooldown":"فترة انتظار بين ردود SnowBall لم تنتهِ بعد",
      "game-active":"هناك لعبة نشطة في المحادثة",
      "missing-message":"معرّف الرسالة غير موجود في الطلب",
      "message-not-found":"لم يتم العثور على الرسالة في Firebase",
      "not-your-message":"الرسالة ليست مرسلة من العضوة صاحبة الطلب",
      "game-active":"هناك لعبة نشطة في المحادثة"
    };
    const rows=snap.docs.map(d=>{
      const x=d.data()||{};
      const time=x.createdAt?.toDate?.().toLocaleString?.("ar-EG")||x.createdAt||"وقت غير محدد";
      const status=x.status||"unknown";
      const detail=x.message||(x.reason?(reasonLabels[x.reason]||`سبب التجاهل: ${x.reason}`):status==="ignored"?"تم تجاهل الطلب دون تسجيل سبب":"لا توجد رسالة خطأ مسجلة");
      const action=x.action?` · الإجراء: ${x.action}`:"";
      const result=x.replyGenerated?" · تم توليد الرد":"";
      const saved=x.messageSaved?" · تم حفظ الرسالة":"";
      return `${time} · ${x.stage||"SnowBall"} · ${status} · ${detail}${action}${result}${saved}${x.threadId?` · الجروب: ${x.threadId}`:""}`;
    });
    host.textContent=rows.join("\n")||"لا توجد أخطاء من SnowBall مسجلة.";
  },error=>{host.textContent="تعذر تحميل سجل SnowBall: "+(error.code||error.message||error);recordDevError("SnowBall diagnostics listener",error);});
}
function showDeveloperDashboard(){
  $("loginView")?.classList.add("hidden");$("chatView")?.classList.add("hidden");
  document.body.classList.add("dev-mode");document.documentElement.classList.add("dev-mode");
  const view=ensureDeveloperView();
  // Re-run the idempotent bindings after the dashboard is attached to the DOM.
  // This also repairs sessions where the view existed before its management hosts were ready.
  setupDeveloperCommunity();
  view.classList.remove("hidden");paintDevErrors();watchSnowballDiagnostics();
  if(stopMaintenanceWatch)stopMaintenanceWatch();
  stopMaintenanceWatch=onSnapshot(doc(developerDb,"system","maintenance"),snap=>{const d=snap.data()||{};const active=d.enabled&&(!d.endsAt?.toMillis||d.endsAt.toMillis()>Date.now());$("devMaintenanceState").textContent=active?`الصيانة مفعّلة حتى ${d.endsAt?.toDate?.().toLocaleString("ar-EG")||"وقت غير محدد"}`:"التطبيق يعمل دون فاصل صيانة.";},e=>{$("devMaintenanceState").textContent="تعذر قراءة حالة الصيانة: "+e.message;});
}
function showMaintenanceNotice(data){
  if(maintenanceNoticeDismissed)return;
  let box=$("maintenanceNotice");
  if(!box){
    box=document.createElement("div");box.id="maintenanceNotice";box.className="maintenance-overlay";
    box.setAttribute("role","status");box.setAttribute("aria-live","polite");box.setAttribute("aria-labelledby","maintenanceTitle");
    document.body.append(box);
  }
  const end=data.endsAt?.toDate?.();
  const endText=end?end.toLocaleString("ar-EG",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}):"قريبًا";
  box.innerHTML=`<section class="maintenance-dialog"><button class="maintenance-close" type="button" aria-label="إخفاء الرسالة">×</button><div class="maintenance-symbol" aria-hidden="true"><span>✦</span></div><div class="maintenance-kicker">BUBBLE CHAT · SERVICE UPDATE</div><h2 id="maintenanceTitle">نعود إليكم قريبًا</h2><div class="maintenance-message">${$safe(data.message||"نعمل على تحسين الخدمة لتعود إليكم بشكل أفضل ♡")}</div><div class="maintenance-return"><span class="maintenance-clock" aria-hidden="true">◷</span><span><small>العودة المتوقعة</small><strong>${$safe(endText)}</strong></span></div></section>`;
  box.querySelector(".maintenance-close").onclick=()=>{maintenanceNoticeDismissed=true;box.remove();};
}
function startMaintenanceGuard(){
  if(maintenanceGuardStop)maintenanceGuardStop();
  maintenanceGuardStop=onSnapshot(doc(db,"system","maintenance"),async snap=>{
    const d=snap.data()||{};const active=!!d.enabled&&(!d.endsAt?.toMillis||d.endsAt.toMillis()>Date.now());
    if(active&&currentUser&&String(currentProfile?.username||"").toLowerCase()!=="dev"){
      showMaintenanceNotice(d);await signOut(auth);
    }else if(!active)$("maintenanceNotice")?.remove();
  },e=>console.warn("Maintenance status listener failed:",e));
}


// Developer authentication is observed independently from regular chat authentication.
onAuthStateChanged(developerAuth,async user=>{
  if(!user){
    if(stopDevAnswers){stopDevAnswers();stopDevAnswers=null;}
    if(stopMaintenanceWatch){stopMaintenanceWatch();stopMaintenanceWatch=null;}
    if(stopSnowballDiagnostics){stopSnowballDiagnostics();stopSnowballDiagnostics=null;}
    // Developer sign-out must never alter the independent regular-user session or UI.
    if(selectedAuthMode==="developer") showLogin();
    return;
  }
  if(selectedAuthMode!=="developer") return;
  try{
    const profileSnap=await withTimeout(getDoc(doc(developerDb,"users",user.uid)),12000,"تأخر تحميل ملف المطوّر");
    const profile=profileSnap.exists()?profileSnap.data():null;
    if(!profile||String(profile.username||"").toLowerCase()!=="dev"){
      await signOut(developerAuth);
      showLogin("تعذر فتح لوحة المطوّر. حاول مرة أخرى.");
      return;
    }
    showDeveloperDashboard();
  }catch(error){
    console.error("Developer login error:",error);
    showLogin("تعذر فتح لوحة المطوّر حاليًا. حاول مرة أخرى.");
  }
});

onAuthStateChanged(auth,async user=>{
  if(stopInboxMessages){stopInboxMessages();stopInboxMessages=null;}
  chatOpenVersion++;
  if(stopMessages){stopMessages();stopMessages=null}
  if(stopPinnedMessages){stopPinnedMessages();stopPinnedMessages=null}
  stopUnreadListeners();
  if(stopContacts){stopContacts();stopContacts=null}
  if(stopSharedStickers){stopSharedStickers();stopSharedStickers=null}
  sharedStickers=[];
  stopPresence();
  if(maintenanceGuardStop){maintenanceGuardStop();maintenanceGuardStop=null;}
  contactsInitialized=false;
  activeChat=null;
  if(!user){currentUser=currentProfile=null;if(selectedAuthMode==="user")showLogin();return}
  currentUser=user;
  try{
    const s=await withTimeout(getDoc(doc(db,"users",user.uid)),12000,"تأخر تحميل ملف الحساب");
    if(!s.exists()){await signOut(auth);return showLogin("اسم المستخدم أو كلمة المرور غير صحيحة.")}
    currentProfile={id:user.uid,...s.data()};
    registerAndroidWebViewToken(user);
    currentProfile.displayName ||= currentProfile.username;
    if(selectedAuthMode!=="user") return;
    // A missing/inaccessible maintenance document must not prevent normal sign-in.
    const maintenanceSnap=await withTimeout(getDoc(doc(db,"system","maintenance")),8000,"تأخر فحص الصيانة").catch(error=>{console.warn("Maintenance status unavailable:",error.code||error.message);return null;});
    const maintenanceData=maintenanceSnap?.data()||{};
    if(maintenanceData.enabled&&(!maintenanceData.endsAt?.toMillis||maintenanceData.endsAt.toMillis()>Date.now())){
      showMaintenanceNotice(maintenanceData);await signOut(auth);return;
    }
    startMaintenanceGuard();
    renderMe();
    showChat();
    startMemberInbox();
    startPresence();
    startSharedStickerListener();
startSharedCustomEmojiListener();
    await loadContacts();
  }catch(e){
    console.error(e);
    showLogin("تعذر تسجيل الدخول حاليًا. حاول مرة أخرى.");
  }
});

function renderMe(){
  applyMyTheme();
  $("myName").textContent=currentProfile.displayName||currentProfile.username;
  $("myName").style.cssText=nameStyle(currentProfile);
  const ownPresence=$("myAvatar")?.parentElement?.querySelector(".online-dot");
  if(ownPresence){
    ownPresence.classList.toggle("is-idle",currentProfile.presenceState==="idle");
    ownPresence.classList.toggle("is-invisible",currentProfile.presenceState==="invisible");
  }
  paintAvatar($("myAvatar"),currentProfile);
  // Keep the signed-in user's sidebar frame animated continuously; other avatar
  // decorations remain static to avoid decoding many GIFs across the contact list.
  const ownDecoration=$("myAvatar")?.querySelector(".chat-avatar-decoration img");
  if(ownDecoration&&currentProfile.decoration)ownDecoration.src=decorationUrl(currentProfile.decoration);
  paintAvatar($("profileAvatarPreview"),currentProfile);
  $("profileAvatarPreview").style.width=$("profileAvatarPreview").style.height="96px";
  $("myAvatar").style.width=$("myAvatar").style.height="64px";
}

async function writeMyPresence(state){
  if(!currentUser)return;
  const normalized=state===true?"online":state===false?"invisible":state;
  const now=Date.now();
  const patch={presenceState:normalized,isOnline:normalized==="online",lastActiveAt:serverTimestamp()};
  if(normalized!=="online")patch.lastSeenAt=serverTimestamp();
  await updateDoc(doc(db,"users",currentUser.uid),patch);
  if(currentProfile)Object.assign(currentProfile,{presenceState:normalized,isOnline:normalized==="online",lastActiveAt:now,...(normalized!=="online"?{lastSeenAt:now}:{})});
}

function startPresence(){
  stopPresence();
  const sync=()=>{if(!currentUser)return;writeMyPresence(document.visibilityState==="visible"?"online":"idle").catch(e=>console.warn("Presence update failed:",e));};
  sync();
  presenceHeartbeat=setInterval(sync,20000);
  presenceUiTimer=setInterval(refreshPresenceUI,10000);
}

function stopPresence(){
  if(presenceHeartbeat)clearInterval(presenceHeartbeat);
  if(presenceUiTimer)clearInterval(presenceUiTimer);
  presenceHeartbeat=presenceUiTimer=null;
}

document.addEventListener("visibilitychange",()=>{
  if(!currentUser)return;
  if(document.visibilityState==="hidden"){writeMyPresence("idle").catch(()=>{});stopTypingNow();}
  else writeMyPresence("online").catch(e=>console.warn("Presence update failed:",e));
});
window.addEventListener("pagehide",()=>{if(currentUser)writeMyPresence("invisible").catch(()=>{});stopTypingNow();});
window.addEventListener("online",()=>{if(currentUser&&document.visibilityState==="visible")writeMyPresence("online").catch(()=>{});});
window.addEventListener("offline",()=>{if(currentUser)writeMyPresence("invisible").catch(()=>{});});

function timestampMs(value){
  if(!value)return 0;
  if(typeof value.toMillis==="function")return value.toMillis();
  if(value instanceof Date)return value.getTime();
  if(typeof value==="number")return value;
  return 0;
}

function presenceInfo(profile){
  const activeAt=timestampMs(profile?.lastActiveAt),fresh=!!activeAt&&Date.now()-activeAt<PRESENCE_STALE_MS;
  let state=profile?.presenceState||(profile?.isOnline?"online":"invisible");
  if(!fresh)state="invisible";
  if(state==="online")return {state,online:true,text:"متصل الآن",icon:"●"};
  if(state==="idle")return {state,online:false,text:"خامل",icon:"☾"};
  return {state:"invisible",online:false,text:"غير متصل",icon:"●"};
}

function updateContactCard(profile){
  const button=[...$("contacts").querySelectorAll(".contact")].find(b=>b.dataset.userId===profile.id);
  if(!button)return;
  const info=presenceInfo(profile),status=button.querySelector(".contact-status"),dot=button.querySelector(".presence-dot");
  if(status)status.textContent=info.text;
  if(dot){
    dot.classList.toggle("is-online",info.state==="online");
    dot.classList.toggle("is-idle",info.state==="idle");
    dot.classList.toggle("is-invisible",info.state==="invisible");
    dot.title=info.text;
    dot.textContent=info.icon;
  }
}

function updateActiveChatPresence(){
  if(!activeChat||activeChat.kind==="group")return;
  if(activeChat.kind==="self"){$("chatSubtitle").textContent="محادثتك الشخصية";return;}
  const profile=userProfiles.get(activeChat.id)||activeChat,info=presenceInfo(profile);
  $("chatSubtitle").textContent=info.text;
  $("chatHeader").classList.toggle("is-online",info.state==="online");
  $("chatHeader").dataset.presenceState=info.state;
}

function refreshPresenceUI(){userProfiles.forEach(p=>updateContactCard(p));updateActiveChatPresence();}

async function loadContacts(){
  stopUnreadListeners();
  if(stopContacts){stopContacts();stopContacts=null;}
  const publicUsersQuery=query(collection(db,"users"),where("username","in",USERNAMES.slice(0,3)));
  stopContacts=onSnapshot(publicUsersQuery,snapshot=>{
    const users=snapshot.docs.map(d=>({id:d.id,...d.data()}));
    userProfiles.clear();
    users.users?.forEach?.(u=>userProfiles.set(u.id,u))||users.forEach(u=>userProfiles.set(u.id,u));
    if(currentProfile){
      const mine=userProfiles.get(currentUser.uid);
      if(mine)currentProfile={...currentProfile,...mine};
      userProfiles.set(currentUser.uid,currentProfile);
    }
    GROUP.participants=users.filter(u=>USERNAMES.slice(0,3).some(name=>name.toLowerCase()===String(u.username||"").toLowerCase())).map(u=>u.id);
    const selfContact={...currentProfile,id:currentUser.uid,username:"You!",displayName:"You!",kind:"self"};
    const ids=[...users.filter(u=>u.id!==currentUser.uid).map(u=>u.id),currentUser.uid].sort().join("|");
    const oldIds=[...$("contacts").querySelectorAll(".contact[data-user-id]")].map(b=>b.dataset.userId).sort().join("|");
    if(!contactsInitialized||ids!==oldIds){
      const groupBtn=contactButton(GROUP,true);
      contactsElReplace(groupBtn);
      // Expanded sidebar: keep the group pinned at the very top.
      $('contacts').appendChild(groupBtn);
      users.filter(u=>u.id!==currentUser.uid).forEach(p=>$('contacts').appendChild(contactButton(p,false)));
      $('contacts').appendChild(contactButton(selfContact,false));
      if(!contactsInitialized){
        watchUnreadThread(GROUP_ID);
        users.filter(u=>u.id!==currentUser.uid).forEach(p=>watchUnreadThread(threadId(currentUser.uid,p.id)));
        watchUnreadThread(threadId(currentUser.uid,currentUser.uid));
      }
      contactsInitialized=true;
      sortContactCards();
      unreadCounts.forEach((_,thread)=>updateUnreadBadge(thread));
    } else {
      users.filter(u=>u.id!==currentUser.uid).forEach(updateContactCard);
      const selfButton=[...$("contacts").querySelectorAll(".contact")].find(b=>b.dataset.userId===currentUser.uid);
      if(selfButton){const title=selfButton.querySelector("strong");if(title)title.textContent="You!";}
    }
    refreshPresenceUI();
    sortContactCards();
    getDoc(doc(db,"threads",GROUP_ID)).then(groupSnap=>{
      if(groupSnap.exists()){
        const data=groupSnap.data();
        activeGroupMeta={name:data.groupName||"S.T.M 🌷",photoURL:data.groupPhotoURL||"",bannerURL:data.groupBannerURL||"",admins:data.admins||[],nameColor:data.groupNameColor||"#a78be8",nameColor2:data.groupNameColor2||"#ec65c8",description:data.groupDescription||""};
        refreshGroupSidebar();
      }
    }).catch(error=>console.warn("Could not load group settings:",error));
  },error=>{console.error("Contacts listener failed:",error);toast("تعذر تحديث الحالة، حاول مرة أخرى");});
}

function contactsElReplace(groupBtn){$("contacts").innerHTML="";groupBtn.style.order="0";}

const CHAT_PREFS_KEY="bubble-chat-contact-preferences-v1";
function readChatPrefs(){try{return JSON.parse(localStorage.getItem(CHAT_PREFS_KEY)||"{}")}catch(_){return {}}}
function saveChatPrefs(prefs){localStorage.setItem(CHAT_PREFS_KEY,JSON.stringify(prefs))}
function saveMuteUntil(thread,until){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open("bubble-chat-push-state",1);
    request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains("state"))request.result.createObjectStore("state")};
    request.onsuccess=()=>{const db=request.result;const tx=db.transaction("state","readwrite");tx.objectStore("state").put(until,`muted:${thread}`);tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)}};
    request.onerror=()=>reject(request.error);
  });
}
function sortContactCards(){
  const list=$("contacts");if(!list)return;
  const prefs=readChatPrefs();
  [...list.querySelectorAll(".contact")].sort((a,b)=>{
    const at=a.dataset.threadId,bt=b.dataset.threadId;
    if(at===GROUP_ID)return -1;if(bt===GROUP_ID)return 1;
    const ap=prefs[at]||{},bp=prefs[bt]||{};
    return Number(!!bp.pinned)-Number(!!ap.pinned)||Number(!!bp.favorite)-Number(!!ap.favorite);
  }).forEach(card=>list.appendChild(card));
}
let contactMenuOutsideHandler=null,contactMenuKeyHandler=null,contactMenuPopHandler=null,contactMenuHistoryEntry=false,ignoreNextContactMenuPop=false;
function closeContactMenu(fromPopState=false){
  const menu=document.querySelector(".contact-context-menu");
  if(!menu)return;
  menu.remove();
  if(contactMenuOutsideHandler)document.removeEventListener("pointerdown",contactMenuOutsideHandler,true);
  if(contactMenuKeyHandler)document.removeEventListener("keydown",contactMenuKeyHandler,true);
  if(contactMenuPopHandler)window.removeEventListener("popstate",contactMenuPopHandler);
  contactMenuOutsideHandler=contactMenuKeyHandler=contactMenuPopHandler=null;
  if(contactMenuHistoryEntry&&!fromPopState){
    contactMenuHistoryEntry=false;
    ignoreNextContactMenuPop=true;
    try{history.back()}catch(_){ignoreNextContactMenuPop=false}
  }else contactMenuHistoryEntry=false;
}
function showContactMenu(contact){
  const existing=document.querySelector(".contact-context-menu");
  if(existing&&existing.dataset.threadId===contact.dataset.threadId)return;
  if(existing)closeContactMenu();
  const thread=contact.dataset.threadId,prefs=readChatPrefs(),pref=prefs[thread]||{};
  const menu=document.createElement("div");menu.className="contact-context-menu";menu.dataset.threadId=thread;menu.setAttribute("role","menu");
  const add=(label,action,icon="")=>{
    const button=document.createElement("button");button.type="button";button.className="contact-menu-action";button.setAttribute("role","menuitem");
    button.innerHTML=`<span class="contact-menu-icon">${icon}</span><span>${$safe(label)}</span>`;
    button.onclick=async()=>{try{await action()}catch(error){console.error(error);toast("تعذر تنفيذ الإجراء")}};menu.appendChild(button);return button;
  };
  add("✓ قراءة الرسائل الجديدة (حتى 100)",async()=>{
    const previousReadAt=Number(localStorage.getItem(readKey(thread)))||Date.now();
    const unreadQuery=query(collection(db,"threads",thread,"messages"),where("createdAt",">",Timestamp.fromMillis(previousReadAt)),orderBy("createdAt","asc"),limit(100));
    const snapshot=await getDocs(unreadQuery);
    const newest=snapshot.docs.at(-1)?.data()?.createdAt;
    if(!newest){toast("مفيش رسائل جديدة لقراءتها");return;}
    const readThrough=newest.toMillis?.()??Date.now();
    setThreadRead(thread,readThrough);
    const remainingSnapshot=await getDocs(query(collection(db,"threads",thread,"messages"),where("createdAt",">",Timestamp.fromMillis(readThrough)),orderBy("createdAt","asc")));
    const remainingUnread=remainingSnapshot.docs.filter(d=>d.data().senderId!==currentUser.uid&&!d.data().deletedForAll&&!(d.data().deletedFor||[]).includes(currentUser.uid)).length;
    unreadCounts.set(thread,remainingUnread);
    updateUnreadBadge(thread);
    updateCollapsedUnreadIndicator();
    toast(`تم تعليم ${snapshot.size} رسالة جديدة كمقروءة ♡`);
  },"✓");
  add(pref.pinned?"إلغاء التثبيت":"تثبيت المحادثة فوق خالص",()=>{prefs[thread]={...pref,pinned:!pref.pinned};saveChatPrefs(prefs);sortContactCards()},"⌃");
  add(pref.favorite?"إزالة من المفضلة":"إضافة للمفضلة",()=>{prefs[thread]={...pref,favorite:!pref.favorite};saveChatPrefs(prefs);sortContactCards()},"♡");
  const muteWrap=document.createElement("div");muteWrap.className="contact-mute-wrap";
  const muteToggle=document.createElement("button");muteToggle.type="button";muteToggle.className="contact-menu-action contact-mute-toggle";muteToggle.innerHTML='<span class="contact-menu-icon">♧</span><span>كتم الإشعارات</span><span class="contact-menu-chevron">‹</span>';
  const muteOptions=document.createElement("div");muteOptions.className="contact-mute-options";
  [["15 دقيقة",900000],["ساعة واحدة",3600000],["8 ساعات",28800000],["24 ساعة",86400000],["دائمًا",Number.MAX_SAFE_INTEGER]].forEach(([label,duration])=>{
    const option=document.createElement("button");option.type="button";option.textContent=label;
    option.onclick=async()=>{await saveMuteUntil(thread,duration===Number.MAX_SAFE_INTEGER?duration:Date.now()+duration);toast(`تم كتم الإشعارات: ${label}`)};muteOptions.appendChild(option);
  });
  const unmute=document.createElement("button");unmute.type="button";unmute.className="contact-mute-clear";unmute.textContent="إلغاء الكتم";unmute.onclick=async()=>{await saveMuteUntil(thread,0);toast("تم إلغاء كتم الإشعارات")};muteOptions.appendChild(unmute);
  muteToggle.onclick=()=>{
    muteWrap.classList.toggle("is-expanded");menu.classList.toggle("has-expanded-submenu",muteWrap.classList.contains("is-expanded"));
    const nextTop=Math.max(8,Math.min(innerHeight-menu.offsetHeight-8,parseFloat(menu.style.top)||rect.top));menu.style.top=`${nextTop}px`;
  };
  muteWrap.append(muteToggle,muteOptions);menu.appendChild(muteWrap);
  document.body.appendChild(menu);
  const rect=contact.getBoundingClientRect();
  menu.style.top=`${Math.max(8,Math.min(innerHeight-menu.offsetHeight-8,rect.top))}px`;
  menu.style.left=`${Math.max(8,Math.min(innerWidth-menu.offsetWidth-8,rect.left))}px`;
  try{history.pushState({...history.state,bubbleContactMenu:true},"",location.href);contactMenuHistoryEntry=true}catch(_){}
  contactMenuOutsideHandler=e=>{if(!menu.contains(e.target))closeContactMenu()};
  contactMenuKeyHandler=e=>{if(e.key==="Escape"||e.key==="Backspace"){e.preventDefault();closeContactMenu()}};
  contactMenuPopHandler=()=>{if(ignoreNextContactMenuPop){ignoreNextContactMenuPop=false;return;}closeContactMenu(true)};
  document.addEventListener("pointerdown",contactMenuOutsideHandler,true);
  document.addEventListener("keydown",contactMenuKeyHandler,true);
  window.addEventListener("popstate",contactMenuPopHandler);
}
function contactButton(p,group){
  const b=document.createElement("button");b.className="contact";
  b.dataset.threadId=group?GROUP_ID:threadId(currentUser.uid,p.id);
  if(!group)b.dataset.userId=p.id;
  b.style.setProperty("--contact-color",group?"#a78be8":colorOf(p));
  const info=group?{online:false,text:"✨"}:presenceInfo(p);
  b.innerHTML=`${group?`<div class="group-avatar">${activeGroupMeta.photoURL?`<img src="${$safe(activeGroupMeta.photoURL)}" alt="">`:'♡<small>3</small>'}</div>`:`<span class="contact-avatar-wrap">${avatarMarkup(p)}<i class="presence-dot is-${info.state}" title="${$safe(info.text)}">${info.icon}</i></span>`}<div class="contact-details"><strong style="${group?`color:${activeGroupMeta.nameColor||'#a78be8'}`:nameStyle(p)}">${nameMarkup(group?(activeGroupMeta.name||"S.T.M 🌷"):p.displayName||p.username,group?{color1:activeGroupMeta.nameColor,color2:activeGroupMeta.nameColor2}:p)}</strong><small class="contact-status">${$safe(info.text)}</small></div>`;
  b.onclick=()=>openChat(p);
  b.addEventListener("contextmenu",event=>{event.preventDefault();event.stopPropagation();showContactMenu(b)});
  let holdTimer=null,holdTriggered=false;
  b.addEventListener("pointerdown",event=>{
    if(event.pointerType==="mouse")return;
    holdTriggered=false;holdTimer=setTimeout(()=>{holdTriggered=true;showContactMenu(b)},550);
  });
  ["pointerup","pointercancel","pointerleave"].forEach(name=>b.addEventListener(name,()=>clearTimeout(holdTimer)));
  b.addEventListener("click",event=>{if(holdTriggered){event.preventDefault();event.stopImmediatePropagation();holdTriggered=false}},{capture:true});
  return b;
}

function refreshGroupSidebar(){
  const button=[...$("contacts").querySelectorAll(".contact")].find(item=>item.dataset.threadId===GROUP_ID);
  if(!button)return;
  button.style.order="-1";
  const title=button.querySelector("strong");if(title){title.innerHTML=nameMarkup(activeGroupMeta.name||"S.T.M 🌷",{color1:activeGroupMeta.nameColor||"#a78be8",color2:activeGroupMeta.nameColor2||"#ec65c8"});title.style.backgroundImage=`linear-gradient(110deg,${activeGroupMeta.nameColor||"#a78be8"},${activeGroupMeta.nameColor2||"#ec65c8"})`;title.style.backgroundClip="text";title.style.webkitBackgroundClip="text";title.style.color="transparent";}
  const avatar=button.querySelector(".group-avatar");
  if(avatar)avatar.innerHTML=activeGroupMeta.photoURL?`<img src="${$safe(activeGroupMeta.photoURL)}" alt="">`:'♡<small>3</small>';
}

function syncMiniDockAfterChatOpen(){window.__bubbleSyncMiniDock?.();}

async function openChat(target){
  const openVersion=++chatOpenVersion;
  if(target.kind!=="group"&&stopGroupMeta){stopGroupMeta();stopGroupMeta=null;}
  if(stopTypingListener){stopTypingListener();stopTypingListener=null;}
  stopTypingNow();
  activeChat=target;
  const openingThreadId=target.kind==="group"?GROUP_ID:threadId(currentUser.uid,target.id);
  const openingReadAt=Number(localStorage.getItem(readKey(openingThreadId)))||Date.now();
  pageLoadToken++;
  replyTarget=null;
  editingId=null;
  clearSelectedChatMedia();
  $("replyPreview").classList.add("hidden");
  $("stickerTray").classList.add("hidden");
  document.querySelectorAll(".contact").forEach(x=>x.classList.remove("selected"));
  [...$("contacts").children].find(x=>x.dataset.threadId===(target.kind==="group"?GROUP_ID:threadId(currentUser.uid,target.id)))?.classList.add("selected");
  document.querySelectorAll(".sidebar-mini-contact").forEach(button=>button.classList.remove("is-selected"));
  syncMiniDockAfterChatOpen();
  $("emptyState").classList.add("hidden");
  $("activeChat").classList.remove("hidden");
  $("chatName").textContent=target.kind==="group"?(activeGroupMeta.name||"S.T.M 🌷"):(target.kind==="self"?"You!":target.displayName||target.username);if(target.kind==="group")$("chatName").style.cssText=`background-image:linear-gradient(120deg,${activeGroupMeta.nameColor||"#a78be8"},${activeGroupMeta.nameColor||"#a78be8"});background-clip:text;-webkit-background-clip:text;color:transparent`;else $("chatName").style.cssText=nameStyle(target);
  $("chatHeader").style.setProperty("--chat-color",target.kind==="group"?"#a78be8":colorOf(target));
  $("chatSubtitle").textContent=target.kind==="group"?GROUP.participants.map(uid=>{const p=userProfiles.get(uid)||{};return p.displayName||p.username||"عضوة";}).join(" · "):(target.kind==="self"?"محادثتك الشخصية":"");
  $("chatHeader").classList.remove("is-online");
  renderChatAvatar(target);
  updateActiveChatPresence();
  $("pinnedBar").classList.add("hidden");
  if(stopMessages){stopMessages();stopMessages=null;}
  if(stopPinnedMessages){stopPinnedMessages();stopPinnedMessages=null;}

  const id=target.kind==="group"?GROUP_ID:threadId(currentUser.uid,target.id);
  loadedMessageDocs=new Map();oldestMessageCursor=null;loadingOlderMessages=false;hasOlderMessages=true;initialChatPositioning=true;
  previousMessagesScrollTop=0;
  $("messages").innerHTML="";
  const ref=doc(db,"threads",id);
  await loadOfflinePushMessages(id);
  if(openVersion!==chatOpenVersion)return;

  try{
    const snap=await getDoc(ref);
    if(openVersion!==chatOpenVersion)return;

    if(!snap.exists()){
      await setDoc(ref,{
        kind:target.kind||"direct",
        ...(target.kind==="group"?{groupName:"S.T.M 🌷",groupPhotoURL:"",admins:[]}:{}),
        participants:target.kind==="group"?GROUP.participants:(target.kind==="self"?[currentUser.uid]:[currentUser.uid,target.id].sort()),
        participantNames:target.kind==="group"?USERNAMES.slice(0,3):(target.kind==="self"?[currentProfile.username||"You!"]:[currentProfile.username,target.username]),
        createdAt:serverTimestamp(),
        updatedAt:serverTimestamp()
      });
      if(openVersion!==chatOpenVersion)return;
    }
    startTypingListener(id);
    if(target.kind==="group"){
      const fresh=await getDoc(ref);
      activeGroupMeta={name:fresh.data()?.groupName||"S.T.M 🌷",photoURL:fresh.data()?.groupPhotoURL||"",bannerURL:fresh.data()?.groupBannerURL||"",admins:fresh.data()?.admins||[],nameColor:fresh.data()?.groupNameColor||"#a78be8",nameColor2:fresh.data()?.groupNameColor2||"#ec65c8",description:fresh.data()?.groupDescription||"",nicknames:fresh.data()?.snowballNicknames||{},snowballGame:fresh.data()?.snowballGame||null};
      if(stopGroupMeta){stopGroupMeta();stopGroupMeta=null;}
      stopGroupMeta=onSnapshot(ref,snapshot=>{if(!snapshot.exists()||openVersion!==chatOpenVersion)return;const d=snapshot.data()||{};activeGroupMeta={...activeGroupMeta,name:d.groupName||activeGroupMeta.name,admins:d.admins||[],nicknames:d.snowballNicknames||{},snowballGame:d.snowballGame||null,description:d.groupDescription||activeGroupMeta.description};scheduleSnowballGameExpiry(activeGroupMeta.snowballGame,activeThreadId());if(!activeGroupMeta.snowballGame||activeGroupMeta.snowballGame.type!=="xo")document.querySelectorAll(".snowball-xo-board").forEach(board=>board.remove());renderGroupMembers();const sub=$("chatSubtitle");if(sub)sub.textContent=GROUP.participants.map(uid=>{const profile=userProfiles.get(uid)||{};return activeGroupMeta.nicknames?.[uid]||profile.displayName||profile.username||"عضوة";}).join(" · ");});
      if(false && currentProfile?.username?.toLowerCase()==="tuqa"&&!activeGroupMeta.admins.includes(currentUser.uid)){
        activeGroupMeta.admins=[currentUser.uid,...activeGroupMeta.admins];
        await updateDoc(ref,{admins:activeGroupMeta.admins});
      }
      $("chatSubtitle").textContent=GROUP.participants.map(uid=>{const profile=userProfiles.get(uid)||{};return activeGroupMeta.nicknames?.[uid]||profile.displayName||profile.username||"عضوة";}).join(" · ");
      $("chatName").innerHTML=nameMarkup(activeGroupMeta.name,{color1:activeGroupMeta.nameColor||"#a78be8",color2:activeGroupMeta.nameColor2||"#ec65c8"});$("chatName").style.backgroundImage="none";$("chatName").style.color="inherit";renderChatAvatar(target);
      const groupNameNode=$("contacts").querySelector(".contact strong");if(groupNameNode)groupNameNode.textContent=activeGroupMeta.name;
    }

    // Pinned messages are lightweight references in the bar, not eagerly rendered chat rows.
    const pinnedQuery=query(collection(db,"threads",id,"messages"),where("pinned","==",true),limit(100));
    const pinnedUnsubscribe=onSnapshot(pinnedQuery,snapshot=>{
      if(openVersion!==chatOpenVersion)return;
      renderPinnedBar(snapshot.docs.map(d=>({id:d.id,...d.data()})));
    },error=>console.warn("Pinned messages listener failed:",error));
    if(openVersion===chatOpenVersion)stopPinnedMessages=pinnedUnsubscribe;else pinnedUnsubscribe();

    // Keep a live listener only for the newest 40 messages; older history is fetched in chunks on demand.
    const q=query(collection(db,"threads",id,"messages"),orderBy("createdAt","desc"),limit(MESSAGE_PAGE_SIZE));
    let firstMessagesSnapshot=true,initialPositioningStarted=false;
    const unsubscribe=onSnapshot(q,s=>{
      if(openVersion!==chatOpenVersion)return;
      if(!activeChat)return;
      const currentId=activeChat.kind==="group"?GROUP_ID:threadId(currentUser.uid,activeChat.id);
      if(currentId!==id)return;
      const messageChanges=s.docChanges();
      const ownMessageAdded=messageChanges.some(change=>change.type==="added"&&change.doc.data().senderId===currentUser.uid);
      if(!firstMessagesSnapshot && messageChanges.some(change=>change.type==="added"&&change.doc.data().senderId!==currentUser.uid))playIncomingSound();
      firstMessagesSnapshot=false;
      s.docs.forEach(d=>loadedMessageDocs.set(d.id,d));
      const ordered=[...loadedMessageDocs.values()].sort(compareMessageDocs);
      // Cursor belongs to the last document in the server-ordered page, not a locally re-sorted list.
      if(!oldestMessageCursor || s.docs.length){
        const pageOldest=s.docs.at(-1)||null;
        if(pageOldest && (!oldestMessageCursor || compareMessageDocs(pageOldest,oldestMessageCursor)<0))oldestMessageCursor=pageOldest;
      }
      hasOlderMessages=s.size===MESSAGE_PAGE_SIZE;
      renderMessages(ordered,{forceBottom:ownMessageAdded});
      if(firstMessagesSnapshot===false && initialChatPositioning && !initialPositioningStarted){
        initialPositioningStarted=true;
        // On entry, locate the earliest unread incoming message instead of always jumping to the bottom.
        (async()=>{
          let unreadTarget=null,unreadDocs=[];
          const readAt=openingReadAt;
          try{
            const unreadSnap=await getDocs(query(collection(db,"threads",id,"messages"),where("createdAt",">",Timestamp.fromMillis(readAt)),orderBy("createdAt","asc"),limit(60)));
            unreadDocs=unreadSnap.docs;
            unreadTarget=unreadDocs.find(d=>{const m=d.data();return m.senderId!==currentUser.uid&&!m.deletedForAll&&!(m.deletedFor||[]).includes(currentUser.uid);})||null;
          }catch(err){console.warn("Could not locate first unread message:",err);}
          if(openVersion!==chatOpenVersion||!initialChatPositioning)return;
          unreadDocs.forEach(d=>loadedMessageDocs.set(d.id,d));
          if(unreadTarget&&!loadedMessageDocs.has(unreadTarget.id)){
            const full=await getDoc(doc(db,"threads",id,"messages",unreadTarget.id));
            if(full.exists()&&openVersion===chatOpenVersion)loadedMessageDocs.set(full.id,full);
          }
          const orderedNow=[...loadedMessageDocs.values()].sort(compareMessageDocs);
          if(orderedNow.length)oldestMessageCursor=orderedNow[0];
          renderMessages(orderedNow);
          requestAnimationFrame(()=>requestAnimationFrame(()=>{
            if(openVersion!==chatOpenVersion||!initialChatPositioning)return;
            const messageBox=$("messages");
            const target=unreadTarget?document.getElementById(`message-${unreadTarget.id}`):null;
            if(target){messageBox.scrollTop=Math.max(0,messageBox.scrollTop+target.getBoundingClientRect().top-messageBox.getBoundingClientRect().top-10);target.classList.add("message-jump-highlight");setTimeout(()=>target.classList.remove("message-jump-highlight"),2200);}
            else messageBox.scrollTop=messageBox.scrollHeight;
            initialChatPositioning=false;
            const newestVisible=[...loadedMessageDocs.values()].map(d=>d.data().createdAt?.toMillis?.()||0).reduce((a,b)=>Math.max(a,b),Date.now());setThreadRead(id,newestVisible);
          }));
        })();
      }
    },e=>{
      if(openVersion!==chatOpenVersion)return;
      console.error("Messages listener failed:",e);
      if(stopMessages===unsubscribe)stopMessages=null;
      toast("في مشكلة في تحميل الرسائل");
    });
    if(openVersion===chatOpenVersion)stopMessages=unsubscribe;
    else unsubscribe();
  }catch(err){
    if(openVersion!==chatOpenVersion)return;
    console.error("Could not open chat:",err);
    toast(uiText("تعذر فتح المحادثة حاليًا، حاول مرة أخرى","Could not open chat right now. Please try again."));
  }
}

function typingCollection(thread){return collection(db,"threads",thread,"typing");}
function startTypingListenerRefresh(thread){if(stopTypingListener){stopTypingListener();stopTypingListener=null;}startTypingListener(thread);}
function startTypingListener(thread){
  if(stopTypingListener){stopTypingListener();stopTypingListener=null;}
  stopTypingListener=onSnapshot(typingCollection(thread),snapshot=>{
    const writers=snapshot.docs.map(d=>d.data()).filter(v=>v.uid!==currentUser?.uid&&Date.now()-(timestampMs(v.updatedAt)||0)<3000);
    const subtitle=$("chatSubtitle");if(!subtitle)return;
    if(writers.length){subtitle.textContent=writers.length===1?`${writers[0].displayName||"صديق"} تكتب`:`${writers.length} بيكتبوا`;subtitle.classList.add("is-typing");clearTimeout(presenceUiTimer);presenceUiTimer=setTimeout(()=>{if(activeChat&&activeThreadId()===thread){startTypingListenerRefresh(thread);}},3200);}
    else{clearTimeout(presenceUiTimer);subtitle.classList.remove("is-typing");updateActiveChatPresence();}
  },error=>console.warn("Typing listener failed:",error));
}

async function setTypingState(){
  if(!currentUser||!activeChat||!$("messageInput").value.trim())return;
  const now=Date.now();if(now-typingWriteAt<1800)return;typingWriteAt=now;
  const ref=doc(db,"threads",activeThreadId(),"typing",currentUser.uid);
  setDoc(ref,{uid:currentUser.uid,displayName:currentProfile.displayName||currentProfile.username,updatedAt:serverTimestamp()}).catch(e=>console.warn("Typing update failed:",e));
  clearTimeout(typingTimeout);typingTimeout=setTimeout(stopTypingNow,2600);
}

function stopTypingNow(){clearTimeout(typingTimeout);typingTimeout=null;if(!currentUser||!activeChat)return;const id=activeChat.kind==="group"?GROUP_ID:threadId(currentUser.uid,activeChat.id);deleteDoc(doc(db,"threads",id,"typing",currentUser.uid)).catch(()=>{});}

$("messageInput").addEventListener("input",()=>{
  const input=$("messageInput");
  input.style.height="auto";
  input.style.height=Math.min(input.scrollHeight,150)+"px";
  setTypingState();
});
$("messageInput").addEventListener("blur",stopTypingNow);

function activeThreadId(){return isGroup()?GROUP_ID:threadId(currentUser.uid,activeChat.id)}
function pinnedBarHiddenKey(thread=activeThreadId()){return `bubble-pinned-bar-hidden:${thread}`}
function isPinnedBarHidden(thread=activeThreadId()){try{return localStorage.getItem(pinnedBarHiddenKey(thread))==="1"}catch(_){return false}}
function setPinnedBarHidden(hidden,thread=activeThreadId()){try{localStorage.setItem(pinnedBarHiddenKey(thread),hidden?"1":"0")}catch(_){}}

function renderPinnedBar(pinned){
  const bar=$("pinnedBar");if(!bar)return;
  bar.innerHTML="";
  if(!pinned.length||isPinnedBarHidden()){bar.classList.add("hidden");return;}
  bar.classList.remove("hidden");
  const heading=document.createElement("span");heading.className="pinned-heading";heading.textContent="📌 المثبتة";bar.appendChild(heading);
  const list=document.createElement("div");list.className="pinned-items";
  pinned.sort((a,b)=>(timestampMs(b.pinnedAt)||timestampMs(b.createdAt))-(timestampMs(a.pinnedAt)||timestampMs(a.createdAt))).forEach(m=>{
    const button=document.createElement("button");button.type="button";button.className="pinned-item";button.dataset.jump=m.id;
    const who=document.createElement("b");who.textContent=m.senderName||"رسالة";
    const preview=document.createElement("span");const mediaLabel=m.mediaType==="video"?"🎬 فيديو":(m.imageUrl||m.mediaUrl||m.mediaItems?.length)?"📷 صورة":"";preview.textContent=((m.text||"")+(mediaLabel?(m.text?" · ":"")+mediaLabel:"")||(m.sticker?"ملصق":"رسالة مثبتة")).slice(0,55);
    button.append(who,preview);list.appendChild(button);
  });
  bar.appendChild(list);
}

function messageMillis(docSnap){return docSnap?.data?.()?.createdAt?.toMillis?.()||0;}
function compareMessageDocs(a,b){const delta=messageMillis(a)-messageMillis(b);return delta||String(a.id).localeCompare(String(b.id));}

async function loadOfflinePushMessages(thread){
  pendingPushMessages=[];
  if(!("indexedDB" in window))return;
  try{
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open("bubble-chat-push-state",2);
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    if(!db.objectStoreNames.contains("pushMessages")){db.close();return;}
    const records=await new Promise((resolve,reject)=>{
      const tx=db.transaction("pushMessages","readonly");
      const request=tx.objectStore("pushMessages").getAll();
      request.onsuccess=()=>resolve(request.result||[]);
      request.onerror=()=>reject(request.error);
    });
    db.close();
    pendingPushMessages=records.filter(item=>item.threadId===thread&&item.messageId);
  }catch(error){console.warn("Offline notification cache unavailable:",error)}
}
async function removeOfflinePushMessage(thread,messageId){
  try{
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open("bubble-chat-push-state",2);
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    if(db.objectStoreNames.contains("pushMessages")){
      const tx=db.transaction("pushMessages","readwrite");
      tx.objectStore("pushMessages").delete(`${thread}::${messageId}`);
      tx.oncomplete=()=>db.close();tx.onerror=()=>db.close();
    }else db.close();
  }catch(error){console.warn("Could not reconcile offline notification:",error)}
}

function renderMessages(docs,options={}){
  const box=$("messages");
  const wasAtBottom=box.scrollHeight-box.scrollTop-box.clientHeight<120;
  const wasEmpty=box.childElementCount===0;
  const firestoreMessages=docs.map(d=>({id:d.id,...d.data(),_pendingWrite:!!d.metadata?.hasPendingWrites}));
  const firestoreIds=new Set(firestoreMessages.map(m=>m.id));
  const thread=activeThreadId();
  pendingPushMessages.filter(item=>firestoreIds.has(item.messageId)).forEach(item=>removeOfflinePushMessage(thread,item.messageId));
  pendingPushMessages=pendingPushMessages.filter(item=>!firestoreIds.has(item.messageId));
  const offlineMessages=pendingPushMessages.filter(item=>item.threadId===thread&&!firestoreIds.has(item.messageId)).map(item=>({
    id:item.messageId,senderId:item.senderId,senderName:item.senderName,text:item.body,
    createdAt:Timestamp.fromMillis(Number(item.at)||Date.now()),offlinePushPreview:true
  }));
  const messages=[...firestoreMessages,...offlineMessages].sort((a,b)=>(a.createdAt?.toMillis?.()||0)-(b.createdAt?.toMillis?.()||0)).filter(m=>!m.deletedForAll&&!m.botCommand&&!(Array.isArray(m.deletedFor)&&m.deletedFor.includes(currentUser.uid)));
  activeMessagesCache=messages;
  if(document.visibilityState==="visible"&&activeChat){
    messages.forEach(m=>{if(m.senderId!==currentUser.uid&&!isGroup()){markReceiptForThread(thread,m,"deliveredBy");markReceiptForThread(thread,m,"readBy");}});
  }

  // Reuse unchanged message DOM nodes. Rebuilding the whole list on every Firestore
  // snapshot restarts image/GIF decoding and avatar decorations, causing prolonged flicker.
  let floatingDay=box.querySelector(":scope > .floating-day-label");
  if(!floatingDay){
    floatingDay=document.createElement("div");
    floatingDay.className="floating-day-label";
    floatingDay.setAttribute("aria-live","polite");
    floatingDay.innerHTML="<span></span>";
    box.insertBefore(floatingDay,box.firstChild);
  }
  const existing=new Map([...box.children].filter(node=>node.dataset.messageId).map(node=>[node.dataset.messageId,node]));
  const wanted=new Set();
  const en=isEnglishUi();
  const dayKeyFor=value=>{
    const date=value?.toDate?.()|| (value instanceof Date?value:null);
    if(!date||Number.isNaN(date.getTime()))return null;
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
  };
  const dayLabelFor=value=>{
    const date=value?.toDate?.()|| (value instanceof Date?value:null);
    if(!date||Number.isNaN(date.getTime()))return "";
    const now=new Date();
    const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
    const day=new Date(date.getFullYear(),date.getMonth(),date.getDate());
    const diff=Math.round((today-day)/86400000);
    if(diff===0)return en?"Today":"اليوم";
    if(diff===1)return en?"Yesterday":"أمس";
    if(diff>1&&diff<7)return new Intl.DateTimeFormat(en?"en-US":"ar-EG",{weekday:"long"}).format(date);
    return new Intl.DateTimeFormat(en?"en-US":"ar-EG",{year:"numeric",month:"long",day:"numeric"}).format(date);
  };
  const desiredNodes=[];
  let previousDayKey=null;
  messages.forEach(m=>{
    const dayKey=dayKeyFor(m.createdAt);
    if(dayKey&&dayKey!==previousDayKey){
      const date=m.createdAt?.toDate?.()||(m.createdAt instanceof Date?m.createdAt:null);
      const now=new Date();
      const todayKey=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
      // Only today's divider is part of the message history. Older dates are
      // shown in the floating WhatsApp-style indicator while scrolling.
      if(dayKey===todayKey){
        const separatorId=`day-separator-${dayKey}`;
        wanted.add(separatorId);
        let separator=existing.get(separatorId);
        const label=dayLabelFor(m.createdAt);
        if(!separator){
          separator=document.createElement("div");
          separator.className="day-separator";
          separator.dataset.messageId=separatorId;
          separator.setAttribute("role","separator");
          separator.append(document.createElement("span"));
        }
        const labelNode=separator.querySelector("span");
        if(labelNode&&labelNode.textContent!==label)labelNode.textContent=label;
        desiredNodes.push(separator);
        existing.set(separatorId,separator);
      }
      previousDayKey=dayKey;
    }
    wanted.add(m.id);
    const signature=JSON.stringify(m);
    let row=existing.get(m.id);
    if(!row||row.dataset.renderSignature!==signature){
      const fresh=messageNode(m);
      const messageTime=m.createdAt?.toMillis?.() || (m.createdAt instanceof Date ? m.createdAt.getTime() : 0);
      if(!row && !wasEmpty && !initialChatPositioning && messageTime > Date.now()-8000){
        fresh.classList.add("message-enter");
      }
      fresh.dataset.messageId=m.id;
      fresh.dataset.renderSignature=signature;
      if(row){
        // Keep already-loaded media DOM nodes when only message metadata changes.
        // Moving the existing <img> node (rather than cloning/reloading it) keeps
        // animated GIFs at their current frame and prevents image decode flicker.
        const persistentMediaSelectors=[
          ".message-photo", ".sticker-image", ".chat-avatar-decoration img",
          ".message-avatar > img", ".reply-sticker-thumb"
        ];
        persistentMediaSelectors.forEach(selector=>{
          const oldNodes=[...row.querySelectorAll(selector)];
          const newNodes=[...fresh.querySelectorAll(selector)];
          oldNodes.forEach((oldNode,index)=>{
            const newNode=newNodes[index];
            if(!newNode)return;
            const oldSrc=oldNode.currentSrc||oldNode.src;
            const newSrc=newNode.getAttribute("src")||newNode.src;
            if(oldSrc&&newSrc&&new URL(oldSrc,location.href).href===new URL(newSrc,location.href).href){
              newNode.replaceWith(oldNode);
            }
          });
        });
        row.replaceWith(fresh);
        row=fresh;
      }else row=fresh;
      existing.set(m.id,row);
    }
    row.classList.toggle("profile-feature-muted",activeChat?.kind==="self");
    row.dataset.dayKey=dayKey||"";
    row.dataset.senderId=m.senderId||"";
    row.dataset.messageTime=String(m.createdAt?.toMillis?.() || (m.createdAt instanceof Date ? m.createdAt.getTime() : (typeof m.createdAt === "number" ? m.createdAt : 0)));
    row.dataset.dayLabel=dayLabelFor(m.createdAt);
    desiredNodes.push(row);
  });
  existing.forEach((node,id)=>{if(!wanted.has(id)){node.remove();existing.delete(id);}});
  desiredNodes.forEach((node,index)=>{
    const atPosition=box.children[index+1]||null; // index 0 is the sticky date indicator
    if(atPosition!==node)box.insertBefore(node,atPosition);
  });
  // Visually group consecutive messages from the same sender. Keep one avatar
  // on the final bubble in each run, like WhatsApp, without changing message data.
  const messageRows=desiredNodes.filter(node=>node.classList?.contains("message-row"));
  messageRows.forEach((row,index)=>{
    const prev=messageRows[index-1],next=messageRows[index+1];
    const joins=(a,b)=>!!a&&!!b&&a.dataset.senderId===b.dataset.senderId&&
      a.dataset.dayKey===b.dataset.dayKey&&Number(b.dataset.messageTime)-Number(a.dataset.messageTime)>=0&&
      Number(b.dataset.messageTime)-Number(a.dataset.messageTime)<=120000;
    const continuesFromPrev=joins(prev,row),continuesToNext=joins(row,next);
    row.classList.toggle("message-run-start",!continuesFromPrev);
    row.classList.toggle("message-run-middle",continuesFromPrev&&continuesToNext);
    row.classList.toggle("message-run-end",continuesFromPrev&&!continuesToNext);
    row.classList.toggle("message-run-single",!continuesFromPrev&&!continuesToNext);
    const avatar=row.querySelector(".message-avatar");
    if(avatar)avatar.classList.toggle("is-hidden-in-run",continuesToNext);
  });
  updateFloatingDayLabel();
  if(options.forceBottom||wasEmpty||wasAtBottom){
    // A newly-sent message must keep the conversation pinned to the latest message.
    // Run after layout so text wrapping/media sizing cannot pull the viewport upward.
    const stickToBottom=()=>{box.scrollTop=box.scrollHeight;};
    stickToBottom();
    requestAnimationFrame(()=>{if(options.forceBottom||wasEmpty||wasAtBottom)stickToBottom();});
  }
  updateScrollBottomButton();
  if(!$("chatSearchPanel").classList.contains("hidden"))filterChatSearch();
}
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState!=="visible"||!activeChat||!currentUser)return;
  const thread=activeThreadId();
  activeMessagesCache.forEach(m=>{if(m.senderId!==currentUser.uid&&!isGroup())markReceiptForThread(thread,m,"readBy");});
});

async function loadOlderMessages(){
  if(loadingOlderMessages||!hasOlderMessages||!oldestMessageCursor||!activeChat||!currentUser)return;
  const box=$("messages"),id=activeThreadId(),openVersion=chatOpenVersion,token=++pageLoadToken;
  loadingOlderMessages=true;
  const previousHeight=box.scrollHeight,previousTop=box.scrollTop;
  const anchor=[...box.querySelectorAll("[data-message-id]")].find(node=>node.getBoundingClientRect().bottom>box.getBoundingClientRect().top+2);
  const anchorTop=anchor?.getBoundingClientRect().top??null;
  const cursor=oldestMessageCursor;
  try{
    const olderQuery=query(collection(db,"threads",id,"messages"),orderBy("createdAt","desc"),startAfter(cursor),limit(MESSAGE_PAGE_SIZE));
    const snapshot=await getDocs(olderQuery);
    if(openVersion!==chatOpenVersion||token!==pageLoadToken)return;
    snapshot.docs.forEach(d=>loadedMessageDocs.set(d.id,d));
    hasOlderMessages=snapshot.size===MESSAGE_PAGE_SIZE;
    if(snapshot.docs.length)oldestMessageCursor=snapshot.docs.at(-1);
    const ordered=[...loadedMessageDocs.values()].sort(compareMessageDocs);
    renderMessages(ordered);
    const restoreAnchor=()=>{
      if(openVersion!==chatOpenVersion||token!==pageLoadToken)return;
      if(anchor&&anchor.isConnected&&anchorTop!==null){const delta=anchor.getBoundingClientRect().top-anchorTop;if(Math.abs(delta)>0.5)box.scrollTop+=delta;}
      else box.scrollTop=previousTop+(box.scrollHeight-previousHeight);
      previousMessagesScrollTop=box.scrollTop;
    };
    restoreAnchor();requestAnimationFrame(restoreAnchor);
  }catch(error){console.error("Could not load older messages:",error);if(openVersion===chatOpenVersion)toast("تعذر تحميل الرسائل الأقدم");}
  finally{if(token===pageLoadToken)loadingOlderMessages=false;}
}
// Load the next history page whenever the user reaches the top edge.
// Do not depend on wheel/touch gesture timing: on Android those events can be
// delivered separately from the scroll event, which previously blocked paging.
function updateFloatingDayLabel(){
  const box=$("messages");
  if(!box)return;
  const indicator=box.querySelector(":scope > .floating-day-label");
  const labelNode=indicator?.querySelector("span");
  if(!indicator||!labelNode)return;
  // Read only the row crossing the date pill's scan line. The previous
  // implementation measured every message on every scroll event, forcing
  // repeated layout work and making long conversations stutter on WebView.
  const bounds=box.getBoundingClientRect();
  const x=Math.min(bounds.right-8,Math.max(bounds.left+8,bounds.left+bounds.width/2));
  const y=Math.min(bounds.bottom-8,bounds.top+58);
  const hit=document.elementFromPoint(x,y);
  const visible=hit?.closest?.(".message-row[data-day-key]")||null;
  const label=visible?.dataset.dayLabel||"";
  const key=visible?.dataset.dayKey||"";
  const today=new Date();
  const todayKey=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,"0")}-${String(today.getDate()).padStart(2,"0")}`;
  const show=!!label&&key!==todayKey;
  indicator.classList.toggle("is-visible",show);
  if(labelNode.textContent!==label)labelNode.textContent=label;
}
let floatingDayUpdateQueued=false;
function scheduleFloatingDayLabel(){
  if(floatingDayUpdateQueued)return;
  floatingDayUpdateQueued=true;
  requestAnimationFrame(()=>{floatingDayUpdateQueued=false;updateFloatingDayLabel();});
}
let previousMessagesScrollTop=0;
const messagesScroller=$("messages");
let floatingDayIdleTimer=null;
messagesScroller.addEventListener("scroll",()=>{
  messagesScroller.classList.add("is-scrolling");
  clearTimeout(floatingDayIdleTimer);
  floatingDayIdleTimer=setTimeout(()=>messagesScroller.classList.remove("is-scrolling"),850);
  scheduleFloatingDayLabel();
  const box=messagesScroller;
  const currentTop=box.scrollTop;
  const movedTowardTop=currentTop<previousMessagesScrollTop-1;
  previousMessagesScrollTop=currentTop;
  if(!initialChatPositioning&&movedTowardTop&&currentTop<=160&&box.scrollHeight>box.clientHeight+20){
    loadOlderMessages();
  }
},{passive:true});

const scrollBottomButton=$("scrollToBottom");
function updateScrollBottomButton(){const box=$("messages");if(!box||!scrollBottomButton)return;const away=box.scrollHeight-box.scrollTop-box.clientHeight>220;scrollBottomButton.classList.toggle("is-visible",away&&!$("activeChat").classList.contains("hidden"));}
$("messages").addEventListener("scroll",updateScrollBottomButton,{passive:true});
$("messages").addEventListener("scroll",scheduleFloatingDayLabel,{passive:true});
scrollBottomButton?.addEventListener("click",()=>$("messages").scrollTo({top:$("messages").scrollHeight,behavior:"smooth"}));
function syncScrollButtonPosition(){
  const composer=$("messageForm"),active=$("activeChat");
  if(!composer||!active||!scrollBottomButton)return;
  const height=composer.getBoundingClientRect().height||0;
  scrollBottomButton.style.bottom=`${Math.max(12,height+12)}px`;
}
if(window.ResizeObserver&&$("messageForm")){
  const composerResizeObserver=new ResizeObserver(syncScrollButtonPosition);
  composerResizeObserver.observe($("messageForm"));
}
window.addEventListener("resize",syncScrollButtonPosition,{passive:true});
requestAnimationFrame(syncScrollButtonPosition);

async function jumpToMessage(messageId){
  if(!messageId||!activeChat||!currentUser)return;
  let target=document.getElementById(`message-${messageId}`);
  if(!target){
    try{
      const openVersion=chatOpenVersion,id=activeThreadId();
      const snap=await getDoc(doc(db,"threads",id,"messages",messageId));
      if(openVersion!==chatOpenVersion)return;
      if(!snap.exists()||snap.data().deletedForAll||(snap.data().deletedFor||[]).includes(currentUser.uid)){toast("الرسالة دي مش موجودة في المحادثة الحالية");return;}
      loadedMessageDocs.set(snap.id,snap);
      const ordered=[...loadedMessageDocs.values()].sort(compareMessageDocs);
      renderMessages(ordered);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      target=document.getElementById(`message-${messageId}`);
    }catch(error){console.error("Could not open pinned message:",error);toast("تعذر فتح الرسالة المثبتة");return;}
  }
  if(!target)return;
  const box=$("messages"),boxRect=box.getBoundingClientRect(),targetRect=target.getBoundingClientRect();
  box.scrollTo({top:box.scrollTop+targetRect.top-boxRect.top-(box.clientHeight-target.offsetHeight)/2,behavior:"smooth"});
  target.classList.remove("message-jump-highlight");void target.offsetWidth;target.classList.add("message-jump-highlight");
  clearTimeout(target._jumpHighlightTimer);target._jumpHighlightTimer=setTimeout(()=>target.classList.remove("message-jump-highlight"),2000);
}

let contextMessage=null;
let contextLayer=null;
const QUICK_REACTIONS=["👍🏻","🙂","😂","😭","🥰","😡","♥️"];
const EXTRA_REACTIONS=["❤️","😍","😘","🤣","😊","😁","😎","🤔","😮","😢","🙄","😴","🤗","🙏","👏","🔥","✨","💯","🎉","💔","🤍","💜","🫶","😅"];

function closeMessageContext(){
  if(!contextLayer)return;
  contextLayer.remove();contextLayer=null;
  document.querySelectorAll('.message.is-context-selected').forEach(node=>node.classList.remove('is-context-selected'));
  contextMessage=null;
}

function showMessageContext(m,el){
  closeMessageContext();contextMessage=m;el.classList.add('is-context-selected');
  const layer=document.createElement('div');layer.className='message-context-layer';layer.setAttribute('role','dialog');layer.setAttribute('aria-label','خيارات الرسالة');
  const backdrop=document.createElement('button');backdrop.type='button';backdrop.className='message-context-backdrop';backdrop.setAttribute('aria-label','إغلاق الخيارات');backdrop.addEventListener('click',closeMessageContext);
  const panel=document.createElement('div');panel.className='message-context-panel';
  const reactions=document.createElement('div');reactions.className='message-context-reactions';
  QUICK_REACTIONS.forEach(emoji=>{const b=document.createElement('button');b.type='button';b.className='context-emoji';b.textContent=emoji;b.setAttribute('aria-label',`تفاعل ${emoji}`);b.addEventListener('click',async()=>{await reactTo(m,emoji);closeMessageContext()});reactions.appendChild(b)});
  const more=document.createElement('button');more.type='button';more.className='context-emoji context-more-emoji';more.textContent='＋';more.setAttribute('aria-label','المزيد من الإيموجي');
  const extra=document.createElement('div');extra.className='context-extra-emojis hidden';EXTRA_REACTIONS.forEach(emoji=>{const b=document.createElement('button');b.type='button';b.textContent=emoji;b.addEventListener('click',async()=>{await reactTo(m,emoji);closeMessageContext()});extra.appendChild(b)});
  sharedCustomEmojis.forEach(item=>{const b=document.createElement('button');b.type='button';b.className='context-custom-emoji';b.innerHTML=`<img src="${$safe(item.url)}" alt="إيموجي">`;b.addEventListener('click',async()=>{await reactTo(m,item.url);closeMessageContext()});extra.appendChild(b);});
  more.addEventListener('click',()=>extra.classList.toggle('hidden'));reactions.append(more);
  const actions=document.createElement('div');actions.className='message-context-actions';
  const addAction=(label,icon,fn)=>{const b=document.createElement('button');b.type='button';b.className='context-action';b.innerHTML=`<span class="context-action-icon">${icon}</span><span>${label}</span>`;b.addEventListener('click',async()=>{closeMessageContext();await fn()});actions.appendChild(b)};
  addAction('رد','↩',()=>handleMessageAction('reply',m,el));
  addAction('إعادة توجيه','➦',()=>showForwardPicker(m));
  addAction('نسخ','▢',async()=>{const value=m.text||'';if(!value)return toast('مفيش نص لنسخه');try{await navigator.clipboard.writeText(value);toast('تم نسخ الرسالة ♡')}catch(e){toast('تعذر النسخ على هذا المتصفح')}});
  addAction(m.pinned?'إلغاء التثبيت':'تثبيت','📌',()=>handleMessageAction('pin',m,el));
  if(m.senderId===currentUser.uid&&!m.sticker)addAction('تعديل','✎',()=>handleMessageAction('edit',m,el));
  addAction('حذف','⌫',()=>handleMessageAction('delete-choice',m,el));
  panel.append(reactions,extra,actions);layer.append(backdrop,panel);document.body.appendChild(layer);contextLayer=layer;
}

function beginMessageGestures(row,m,el){
  let startX=0,startY=0,lastX=0,lastY=0,pressTimer=null,tracking=false,longPressed=false,swiping=false,suppressContextUntil=0;
  const clearPress=()=>{if(pressTimer){clearTimeout(pressTimer);pressTimer=null}};
  row.addEventListener('pointerdown',event=>{
    if(event.pointerType==='mouse'&&event.button!==0)return;
    if(event.target.closest('button,a,input,textarea,[contenteditable="true"]'))return;
    tracking=true;longPressed=false;swiping=false;
    startX=lastX=event.clientX;startY=lastY=event.clientY;
    try{row.setPointerCapture?.(event.pointerId);window.getSelection()?.removeAllRanges()}catch(_){}
    clearPress();
    pressTimer=setTimeout(()=>{
      if(!tracking||swiping)return;
      longPressed=true;suppressContextUntil=Date.now()+900;
      try{window.getSelection()?.removeAllRanges()}catch(_){}
      showMessageContext(m,el);
    },520);
  });
  row.addEventListener('pointermove',event=>{
    if(!tracking)return;
    lastX=event.clientX;lastY=event.clientY;
    const dx=lastX-startX,dy=lastY-startY;
    // Ignore tiny touch jitter; cancel only after a deliberate move.
    const tolerance=event.pointerType==='touch'?16:9;
    if(Math.abs(dx)>tolerance||Math.abs(dy)>tolerance)clearPress();
    if(dx>0&&Math.abs(dx)>Math.abs(dy)*1.35){swiping=true;el.style.setProperty('--reply-swipe',`${Math.min(dx,76)}px`);el.classList.add('is-swiping-reply')}
  });
  const finish=()=>{
    if(!tracking)return;tracking=false;clearPress();
    const dx=lastX-startX,dy=lastY-startY;
    el.style.removeProperty('--reply-swipe');el.classList.remove('is-swiping-reply');
    if(!longPressed&&dx>64&&Math.abs(dx)>Math.abs(dy)*1.35){handleMessageAction('reply',m,el);el.classList.remove('reply-swipe-done');void el.offsetWidth;el.classList.add('reply-swipe-done');setTimeout(()=>el.classList.remove('reply-swipe-done'),260)}
  };
  row.addEventListener('pointerup',finish);row.addEventListener('pointercancel',finish);row.addEventListener('lostpointercapture',finish);
  row.addEventListener('contextmenu',event=>{
    event.preventDefault();
    if(Date.now()<suppressContextUntil)return;
    try{window.getSelection()?.removeAllRanges()}catch(_){}
    showMessageContext(m,el);
  });
}

function messageNode(m){
  const mine=m.senderId===currentUser.uid,el=document.createElement('article');
  el.className=`message ${mine?'mine':'theirs'} ${isBotSender(m.senderId)||m.bot===true?'snowball-message':''} ${m.senderId==='neru-bot'?'neru-message':m.senderId==='snowball-bot'?'snowball-message':''}`;el.id=`message-${m.id}`;
  const sender=(m.senderId===currentUser.uid?currentProfile:userProfiles.get(m.senderId))||{};
  const isBotMessage=isBotSender(m.senderId)||m.bot===true;
  const botProfile=botProfileForId(m.senderId);
  const senderPhoto=isBotMessage?botProfile.photoURL:(m.senderPhotoURL||sender.photoURL||'');
  const senderColor=isBotMessage?colorOf(botProfile):(sender.id?colorOf(sender):(m.senderColor||colorOf(sender)));
  el.style.setProperty('--sender-color',senderColor);
  const displaySenderName=isGroup()?(activeGroupMeta.nicknames?.[m.senderId]||m.senderName):(m.senderName);
  const senderInitial=(displaySenderName||sender.displayName||sender.username||'♡').slice(0,1);
  const avatar=document.createElement('div');avatar.className='avatar message-avatar';avatar.style.setProperty('--user-color',senderColor);avatar.style.backgroundImage=avatarGradient(sender);
  avatar.innerHTML=(senderPhoto?`<img src="${$safe(senderPhoto)}" alt="">`:$safe(senderInitial))+((isBotMessage||sender.decoration)?`<span class="chat-avatar-decoration"><img src="${decorationUrl(isBotMessage?botProfile.decoration:sender.decoration)}" alt=""></span>`:"");
  // Some older/mention-containing reply snapshots may have an empty text field.
  // Recover the original text from the messages already loaded in this thread so
  // the quoted header never loses the original mention or message body.
  const replyOriginal=m.replyTo?.id?activeMessagesCache.find(item=>item.id===m.replyTo.id):null;
  const replyData=m.replyTo?{...m.replyTo,
    senderName:m.replyTo.senderName||replyOriginal?.senderName||"صديق",
    text:(typeof m.replyTo.text==="string"&&m.replyTo.text.length)?m.replyTo.text:(replyOriginal?.text||"")
  }:null;
  const reply=replyData?`<button class="reply-quote" type="button" data-jump="${$safe(replyData.id||'')}" ${replyData.id?'':'disabled'}><b>${$safe(replyData.senderName)}</b><span dir="auto" style="unicode-bidi:plaintext;text-align:start">${replyData.decoration==="envelope"&&!replyData.envelopeOpened?'رسالة لك 💌':(replyData.imageUrl||replyData.mediaType==="image")?'<span class="reply-media-label">📷 صورة</span>':replyData.mediaType==="video"?'🎬 فيديو':replyData.sticker?'<img class="reply-sticker-thumb" src="'+$safe(replyData.sticker)+'" alt="ملصق">':$safe(replyData.text||"رسالة")}</span></button>`:'';
  const trimmedMessageText=m.text?.trim()||'';
  const soloCustomEmoji=/^(?:\s*:ce-[\w-]+:\s*)+$/i.test(trimmedMessageText);
  const soloEmojiClass=soloCustomEmoji?'solo-custom-emoji-message':(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D|\p{Extended_Pictographic}|\p{Emoji_Modifier})*$/u.test(trimmedMessageText)&&[...trimmedMessageText].length<=8?( /^(?:❤️|♥️|💕|💗|💓|💖|💘|💝|💞|🩷|🧡|💛|💚|💙|💜|🖤|🤍|🤎|🩵|🩶|💟|❣️|❤️‍🔥|❤️‍🩹)+$/u.test(trimmedMessageText)?'solo-emoji-message solo-heart-message':'solo-emoji-message solo-static-emoji'):'' );
  const animatedSoloEmoji=(!soloCustomEmoji&&soloEmojiClass.startsWith("solo-emoji-message"))?notoAnimatedEmojiMarkup(trimmedMessageText):"";
  const messageTextMarkup=m.text?`<p class="${animatedSoloEmoji?"solo-emoji-message solo-static-emoji":soloEmojiClass} message-bidi-text" dir="auto" style="unicode-bidi:plaintext;text-align:start">${animatedSoloEmoji||renderMessageTextMarkup(m.text)}</p>`:"";
  const content=(m.mediaType==="video"&&m.mediaUrl)?`<div class="message-media-content">${messageTextMarkup}<div class="bubble-video-player" data-video-player><video class="message-video" src="${$safe(m.mediaUrl)}" playsinline preload="none"></video><button class="bubble-video-play" type="button" aria-label="تشغيل الفيديو">▶</button><div class="bubble-video-controls"><button class="bubble-video-toggle" type="button" aria-label="تشغيل أو إيقاف">▶</button><span class="bubble-video-current">0:00</span><input class="bubble-video-seek" type="range" min="0" max="1000" value="0" aria-label="موضع الفيديو"><span class="bubble-video-duration">0:00</span><button class="bubble-video-mute" type="button" aria-label="كتم الصوت">🔊</button><button class="bubble-video-speed" type="button" aria-label="سرعة التشغيل">1x</button><button class="bubble-video-fullscreen" type="button" aria-label="تكبير الفيديو" title="تكبير">⛶</button><button class="bubble-video-download" type="button" aria-label="تحميل الفيديو" title="تحميل الفيديو">↓</button></div><div class="bubble-video-error hidden">تعذر تشغيل الفيديو</div></div></div>`:(Array.isArray(m.mediaItems)&&m.mediaItems.length)?`<div class="message-media-content"><div class="message-photo-grid album count-${Math.min(m.mediaItems.length,4)}" data-total="${m.mediaItems.length}" aria-label="مجموعة صور">${m.mediaItems.slice(0,4).map((item,index)=>`<button class="message-image-link" type="button" data-photo-index="${index}" aria-label="فتح الصورة ${index+1} من ${m.mediaItems.length}">${item.type==="video"?`<video class="message-photo message-gallery-video" src="${$safe(item.url)}" playsinline preload="none" controls></video>`:`<img class="message-photo" src="${$safe(item.url)}" alt="صورة مرسلة" loading="lazy" decoding="async">`}${(index===3&&m.mediaItems.length>4)?`<span class="album-more" aria-hidden="true">+${m.mediaItems.length-4}</span>`:""}</button>`).join("")}</div>${messageTextMarkup}</div>`:(m.imageUrl||m.mediaUrl)?`<div class="message-media-content"><button class="message-image-link" type="button" aria-label="فتح الصورة"><img class="message-photo" src="${$safe(m.imageUrl||m.mediaUrl)}" alt="وسائط مرسلة" loading="lazy" decoding="async"></button>${messageTextMarkup}</div>`:m.sticker?`<img class="sticker-image" src="${$safe(m.sticker)}" alt="ملصق">`:messageTextMarkup;
  const reactions=Object.entries(m.reactions||{}).filter(([k,v])=>Array.isArray(v)&&v.length).map(([emoji,uids])=>{
    const people=uids.map(uid=>{
      const person=uid===currentUser.uid?currentProfile:(userProfiles.get(uid)||{});
      const initial=(person.displayName||person.username||"♡").slice(0,1);
      const photo=person.photoURL||"";
      return `<span class="reaction-person ${uid===currentUser.uid?'is-mine':''}" title="${$safe(person.displayName||person.username||'مشارك')}">${photo?`<img src="${$safe(photo)}" alt="" loading="lazy">`:$safe(initial)}</span>`;
    }).join('');
    const mine=uids.includes(currentUser.uid);
    const isImageReaction=/^https?:\/\//i.test(emoji);return `<button class="reaction-chip ${mine?'reacted-by-me':''}" data-emoji="${$safe(emoji)}" type="button" aria-label="تفاعل ${uids.length}"><span class="reaction-emoji">${isImageReaction?`<img class=\"custom-reaction-image\" src=\"${$safe(emoji)}\" alt=\"إيموجي\">`:$safe(emoji)}</span><span class="reaction-people">${people}</span><span class="reaction-count">${uids.length}</span></button>`;
  }).join('');
  const storyReply=m.storyReply?`<div class="story-reply-context"><strong>↩ رد على حالتك</strong><span>${$safe(m.storyReply.caption|| (m.storyReply.mediaType==='image'?'📷 صورة حالة':m.storyReply.mediaType==='video'?'🎬 فيديو حالة':'حالة'))}</span></div>`:'';
  const decorated=m.decoration==="envelope"?(envelopeIsOpened(m)?`<div class="envelope-opened-content">${content}</div>`:`<div class="envelope-wrap"><button class="message-envelope" type="button" aria-label="${isEnglishUi()?"Open message":"افتح الرسالة"}"><span class="envelope-art" aria-hidden="true"><i></i><em class="envelope-ribbon"></em><em class="envelope-bow"></em></span><b>${isEnglishUi()?"A letter for you":"رسالة لك"}</b></button><div class="envelope-hidden-content message-decor-content hidden">${content}</div></div>`):m.decoration?`<div class="message-decorated decor-${$safe(m.decoration)}"><span class="message-decor-art" aria-hidden="true"></span><span class="message-decor-emoji" aria-hidden="true"></span><div class="message-decor-content">${content}</div></div>`:content;
  const liveXo=activeGroupMeta.snowballGame?.type==="xo"&&Number(activeGroupMeta.snowballGame.expiresAt||0)>Date.now();
  const snowballGameMarkup=m.botGame?.type==="xo"&&liveXo?`<div class="snowball-xo-board" data-xo-turn="${$safe(m.botGame.turn||'')}">${(m.botGame.board||[]).map((cell,index)=>`<button type="button" data-xo-cell="${index}" ${cell||m.botGame.turn!==currentUser.uid?'disabled':''}>${$safe(cell||'')}</button>`).join('')}</div>`:'';
  const messageDecorations=isBotMessage
    ? (m.senderId==='snowball-bot'
        ? {topLeft:'./MD/snow1.png',bottomRight:'./MD/snow2.png'}
        : m.senderId==='neru-bot'
          ? {topLeft:'./MD/neru1.png',bottomRight:'./MD/neru2.png'}
          : messageDecorationUrls(senderColor))
    : messageDecorationUrls(senderColor);
  el.innerHTML=`<img class="message-corner-flower c1" src="${messageDecorations.topLeft}" alt="" aria-hidden="true" loading="lazy" decoding="async"><img class="message-corner-flower c2" src="${messageDecorations.bottomRight}" alt="" aria-hidden="true" loading="lazy" decoding="async">${!mine?`<small class="sender-name">${nameMarkup(displaySenderName||'صديق',sender.id?sender:{color1:senderColor,color2:senderColor})}</small>`:''}${m.pinned?'<div class="pin-mark">📌 مثبتة</div>':''}${m.forwarded?'<div class="forwarded-label">➦ رسالة معاد توجيهها!</div>':''}${storyReply}${reply}${decorated}${snowballGameMarkup}<div class="message-meta"><time>${timeOf(m.createdAt)}</time>${m.edited?'<span>تم التعديل</span>':''}${mine?messageReceiptMarkup(m):''}</div><div class="reaction-list">${reactions}</div>`;
  const row=document.createElement('div');row.className=`message-row ${mine?'mine':'theirs'}`;row.append(avatar,el);
  row.querySelectorAll('[data-mention-uid]').forEach(button=>button.addEventListener('click',()=>{const profile=userProfiles.get(button.dataset.mentionUid);if(profile)openPublicProfile(profile);}));
  row.querySelectorAll('[data-bot-profile]').forEach(button=>button.addEventListener('click',()=>openPublicProfile(button.dataset.botProfile==='neru'?neruProfile():snowballProfile())));
  row.querySelectorAll('[data-xo-cell]').forEach(button=>button.addEventListener('click',()=>{const board=m.botGame;if(!board||board.turn!==currentUser.uid||button.disabled)return;button.disabled=true;sendSnowballCommand(`/xo ${Number(button.dataset.xoCell)+1}`,activeThreadId()).catch(error=>{console.error(error);toast(error.message||'تعذر تنفيذ الحركة');button.disabled=false;});}));
  if(isBotMessage||(sender.id||m.senderId)){avatar.classList.add("clickable-message-avatar");avatar.setAttribute("role","button");avatar.setAttribute("tabindex","0");const openSender=()=>openPublicProfile(isBotMessage?botProfile:(sender.id?sender:(userProfiles.get(m.senderId)||{id:m.senderId,displayName:m.senderName,photoURL:senderPhoto})));avatar.addEventListener("click",openSender);avatar.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();openSender()}})}
  row.querySelectorAll('.reaction-chip').forEach(btn=>btn.onclick=()=>reactTo(m,btn.dataset.emoji));
  row.querySelector(".message-envelope")?.addEventListener("click",e=>{
    const button=e.currentTarget,wrap=button.closest(".envelope-wrap"),hidden=wrap?.querySelector(".envelope-hidden-content");
    if(button.dataset.opened==="true"||button.classList.contains("opening"))return;
    button.dataset.opened="true";button.classList.add("opening");m.envelopeOpened=true;try{localStorage.setItem(envelopeStorageKey(m.id),"1")}catch(storageError){console.warn("Envelope local state unavailable:",storageError)}
    // Reveal the payload only after the flap animation completes; never remove the
    // button node (removal caused a brief close/reopen flash on message snapshots).
    window.setTimeout(()=>{
      button.classList.remove("opening");button.classList.add("is-gone");button.setAttribute("aria-hidden","true");
      if(hidden){hidden.classList.remove("hidden");hidden.classList.add("revealed");}
      button.style.display="none";
    },520);
    updateDoc(doc(db,"threads",activeThreadId(),"messages",m.id),{envelopeOpened:true})
      .catch(err=>console.warn("Envelope state update failed:",err));
  });

  row.querySelectorAll('.message-image-link').forEach((button,index)=>button.addEventListener('click',()=>{if(Array.isArray(m.mediaItems)&&m.mediaItems.length){const item=m.mediaItems[index];if(!item||item.type==="video")return;const images=m.mediaItems.filter(x=>x&&x.type!=="video").map(x=>x.url);openImageLightbox(item.url,images,Math.max(0,images.indexOf(item.url)));return;}openImageLightbox(m.imageUrl||m.mediaUrl);}));
  const videoPlayer=row.querySelector('[data-video-player]');
  if(videoPlayer){const video=videoPlayer.querySelector('video'),play=videoPlayer.querySelector('.bubble-video-play'),toggle=videoPlayer.querySelector('.bubble-video-toggle'),seek=videoPlayer.querySelector('.bubble-video-seek'),current=videoPlayer.querySelector('.bubble-video-current'),duration=videoPlayer.querySelector('.bubble-video-duration'),full=videoPlayer.querySelector('.bubble-video-fullscreen'),mute=videoPlayer.querySelector('.bubble-video-mute'),speed=videoPlayer.querySelector('.bubble-video-speed'),error=videoPlayer.querySelector('.bubble-video-error');const download=videoPlayer.querySelector('.bubble-video-download');
    const fmt=t=>{if(!Number.isFinite(t))return '0:00';const mm=Math.floor(t/60),ss=Math.floor(t%60);return `${mm}:${String(ss).padStart(2,'0')}`};
    const sync=()=>{const playing=!video.paused;play.classList.toggle('hidden',playing);toggle.textContent=playing?'Ⅱ':'▶';current.textContent=fmt(video.currentTime);duration.textContent=fmt(video.duration);seek.value=video.duration?String(Math.round(video.currentTime/video.duration*1000)):'0';seek.style.setProperty('--video-progress',`${video.duration?video.currentTime/video.duration*100:0}%`);mute.textContent=video.muted?'🔇':'🔊';};
    const start=()=>{error.classList.add('hidden');video.play().catch(()=>{error.textContent='تعذر تشغيل الفيديو';error.classList.remove('hidden')})};
    play.addEventListener('click',start);toggle.addEventListener('click',()=>video.paused?start():video.pause());video.addEventListener('click',()=>video.paused?start():video.pause());video.addEventListener('play',sync);video.addEventListener('pause',sync);video.addEventListener('timeupdate',sync);video.addEventListener('loadedmetadata',()=>{if(video.videoWidth&&video.videoHeight){videoPlayer.style.setProperty('--video-ratio',`${video.videoWidth} / ${video.videoHeight}`);videoPlayer.dataset.orientation=video.videoWidth>video.videoHeight?'landscape':video.videoWidth<video.videoHeight?'portrait':'square'}sync()});video.addEventListener('error',()=>{error.textContent='تعذر تحميل الفيديو';error.classList.remove('hidden')});seek.addEventListener('input',()=>{if(video.duration)video.currentTime=video.duration*(Number(seek.value)/1000)});mute.addEventListener('click',()=>{video.muted=!video.muted;sync()});speed.addEventListener('click',()=>{const rates=[1,1.25,1.5,2,0.75];const next=rates[(rates.indexOf(video.playbackRate)+1)%rates.length];video.playbackRate=next;speed.textContent=`${next}x`});full.addEventListener('click',()=>{if(videoPlayer.requestFullscreen)videoPlayer.requestFullscreen().catch(()=>videoPlayer.classList.toggle('video-expanded'));else if(video.webkitEnterFullscreen)video.webkitEnterFullscreen();else videoPlayer.classList.toggle('video-expanded')});download?.addEventListener('click',async()=>{try{download.disabled=true;const response=await fetch(video.currentSrc||video.src);if(!response.ok)throw new Error('download failed');const blob=await response.blob();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`bubble-video-${Date.now()}.mp4`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}catch(e){console.error('Video download failed:',e);toast('تعذر تحميل الفيديو، جرب فتحه ثم حفظه من المتصفح')}finally{download.disabled=false}});video.addEventListener('ended',sync);sync();}

  row.querySelectorAll('.noto-animated-emoji').forEach(image=>image.addEventListener('error',()=>{
    const fallback=image.dataset.gifFallback;
    if(fallback){image.dataset.gifFallback="";image.src=fallback;return;}
    image.replaceWith(document.createTextNode(image.alt||""));
  }));
  row.querySelectorAll('[data-jump]').forEach(btn=>btn.addEventListener('click',()=>jumpToMessage(btn.dataset.jump)));
  beginMessageGestures(row,m,el);
  return row;
}

function closeForwardPicker(){document.querySelector('.forward-picker-layer')?.remove();}
function showForwardPicker(message){
  if(message.deletedForAll||Array.isArray(message.deletedFor)&&message.deletedFor.includes(currentUser.uid))return toast('الرسالة دي مش متاحة لإعادة التوجيه');
  closeForwardPicker();
  const layer=document.createElement('div');layer.className='forward-picker-layer';
  const backdrop=document.createElement('button');backdrop.type='button';backdrop.className='forward-picker-backdrop';backdrop.setAttribute('aria-label','إغلاق');backdrop.onclick=closeForwardPicker;
  const panel=document.createElement('section');panel.className='forward-picker-panel';
  const head=document.createElement('div');head.className='forward-picker-head';head.innerHTML='<strong>إعادة توجيه الرسالة</strong><button type="button" aria-label="إغلاق">✕</button>';head.querySelector('button').onclick=closeForwardPicker;
  const hint=document.createElement('p');hint.className='forward-picker-hint';hint.textContent='اختار المحادثة اللي هتبعت لها الرسالة';
  const list=document.createElement('div');list.className='forward-picker-list';
  const addTarget=(target,label,subtitle,avatar,photoURL)=>{
    const b=document.createElement('button');b.type='button';b.className='forward-picker-target';
    const pic=document.createElement('span');pic.className='forward-picker-avatar';if(photoURL){const image=document.createElement('img');image.src=photoURL;image.alt='';pic.appendChild(image)}else pic.textContent=avatar||'♡';
    const names=document.createElement('span');names.className='forward-picker-names';const strong=document.createElement('strong');strong.textContent=label;const small=document.createElement('small');small.textContent=subtitle;names.append(strong,small);
    const arrow=document.createElement('span');arrow.className='forward-picker-arrow';arrow.textContent='➜';b.append(pic,names,arrow);
    b.onclick=async()=>{b.disabled=true;try{await forwardMessageTo(message,target);closeForwardPicker();toast('تمت إعادة توجيه الرسالة ♡')}catch(error){console.error('Forward message failed:',error);toast('تعذر إعادة توجيه الرسالة')}finally{b.disabled=false}};
    list.appendChild(b);
  };
  addTarget(GROUP,activeGroupMeta.name||'S.T.M 🌷','جروب','👥');
  addTarget({...currentProfile,id:currentUser.uid,kind:'self'},'رسائلي','محادثتك الشخصية','♡');
  [...userProfiles.values()].filter(person=>person.id&&person.id!==currentUser.uid).sort((a,b)=>(a.displayName||a.username||'').localeCompare(b.displayName||b.username||'','ar')).forEach(person=>{
    const name=person.displayName||person.username||'صديق';
    addTarget({...person,kind:'direct'},name,'محادثة خاصة',(name||'♡').slice(0,1),person.photoURL||person.avatarURL||'');
  });
  panel.append(head,hint,list);layer.append(backdrop,panel);document.body.appendChild(layer);
}
async function forwardMessageTo(message,target){
  const destinationId=target.kind==='group'?GROUP_ID:threadId(currentUser.uid,target.id);
  const mediaUrl=message.mediaUrl||message.imageUrl||'';
  const mediaType=message.mediaType||(message.imageUrl?'image':'');
  if(target.kind==='self'){const selfRef=doc(db,'threads',destinationId);const selfSnap=await getDoc(selfRef);if(!selfSnap.exists())await setDoc(selfRef,{kind:'self',participants:[currentUser.uid],createdAt:serverTimestamp(),updatedAt:serverTimestamp()});}
  const payload={senderId:currentUser.uid,senderName:currentProfile.displayName||currentProfile.username,senderColor:colorOf(currentProfile),senderPhotoURL:currentProfile.photoURL||'',createdAt:serverTimestamp(),forwarded:true};
  if(message.text)payload.text=message.text;
  if(mediaUrl)payload.mediaUrl=mediaUrl;
  if(mediaType)payload.mediaType=mediaType;
  if(Array.isArray(message.mediaItems)&&message.mediaItems.length){payload.mediaItems=message.mediaItems;payload.mediaGroup=true;if(!payload.mediaUrl){payload.mediaUrl=message.mediaItems[0].url;payload.mediaType='image';}}
  if(message.sticker)payload.sticker=message.sticker;
  if(message.decoration){payload.decoration=message.decoration;if(message.decoration==='envelope')payload.envelopeOpened=!!message.envelopeOpened;}
  const sent=await addDoc(collection(db,'threads',destinationId,'messages'),payload);
  await updateDoc(doc(db,'threads',destinationId),{updatedAt:serverTimestamp()});
  notifyRecipients(destinationId,sent.id);
}


let sharedCustomEmojis=[];
let stopSharedCustomEmojis=null;
let pendingCustomReactionUrl=null;
const SHARED_EMOJI_ADMINS=['akY0uToWRiOIC6cibQO2rx4nt3f2','SuDvLXCHiFaDcml1iLPaUI5Erst1','XJraxZTPXvdKDk2iJpytPdZpySj2'];
function showMessageDeleteConfirm(m,canDeleteAll,en){
 const modal=ensureElegantConfirm(),title=modal.querySelector('h3'),msg=$('elegantConfirmText'),actions=modal.querySelector('.elegant-confirm-actions');
 title.textContent=en?'Delete message':'حذف الرسالة';msg.textContent=en?'Are you sure you want to delete this message?':'هل انت متأكد انك عايز تحذف الرسالة دي؟';
 actions.innerHTML=`<button type="button" class="elegant-confirm-cancel" id="elegantConfirmCancel">${en?'Cancel':'إلغاء'}</button>${canDeleteAll?`<label class="delete-for-all-choice"><input type="checkbox" id="deleteForAllCheck"> ${en?'Also delete for everyone':'حذف كمان عند الطرف التاني'}</label>`:''}<button type="button" class="elegant-confirm-delete" id="elegantConfirmDelete">${en?'Delete':'حذف'}</button>`;
 modal.classList.remove('hidden');requestAnimationFrame(()=>modal.classList.add('is-visible'));
 return new Promise(resolve=>{const finish=v=>{modal.classList.remove('is-visible');setTimeout(()=>modal.classList.add('hidden'),180);modal.removeEventListener('click',outside);document.removeEventListener('keydown',esc);resolve(v)};const cancel=()=>finish(null),yes=()=>finish(canDeleteAll&&$('deleteForAllCheck')?.checked?'all':'me'),outside=e=>{if(e.target===modal)cancel()},esc=e=>{if(e.key==='Escape')cancel()};$('elegantConfirmCancel').onclick=cancel;$('elegantConfirmDelete').onclick=yes;modal.addEventListener('click',outside);document.addEventListener('keydown',esc);});
}
async function handleMessageAction(action,m,el){
  if(action==='reply'){replyTarget=m;editingId=null;$('replyText').textContent=`رد على ${m.senderName}: ${m.decoration==='envelope'&&!m.envelopeOpened?'رسالة لك 💌':((m.imageUrl||m.mediaType==='image')?'📷 صورة':m.mediaType==='video'?'🎬 فيديو':m.sticker?'ملصق':m.text||'رسالة').slice(0,90)}`;$('replyPreview').classList.remove('hidden');$('messageInput').focus()}
  if(action==='edit'){if(m.senderId!==currentUser.uid)return;editingId=m.id;replyTarget=null;$('messageInput').value=m.text||'';$('messageInput').focus();toast('عدّل الرسالة ثم اضغط إرسال')}
  if(action==='pin'){try{await updateDoc(doc(db,'threads',activeThreadId(),'messages',m.id),{pinned:!m.pinned,pinnedAt:!m.pinned?serverTimestamp():null});toast(m.pinned?'تم إلغاء التثبيت':'تم تثبيت الرسالة')}catch(error){console.error('Pin message failed:',error);toast('تعذر تغيير تثبيت الرسالة')}}
  if(action==='delete-choice'){const canDeleteAll=m.senderId===currentUser.uid||((m.senderId==='snowball-bot'||m.senderId==='neru-bot')&&isCurrentGroupAdmin());const choice=await showMessageDeleteConfirm(m,canDeleteAll,isEnglishUi());if(choice==='all'&&canDeleteAll)action='delete-all';else if(choice==='me')action='delete-me';else return;}
  if(action==='delete-me'){try{await updateDoc(doc(db,'threads',activeThreadId(),'messages',m.id),{deletedFor:arrayUnion(currentUser.uid)});toast('تم حذف الرسالة من عندك')}catch(error){console.error(error);toast('تعذر حذف الرسالة')}}
  if(action==='delete-all'){if(m.senderId!==currentUser.uid&&!((m.senderId==='snowball-bot'||m.senderId==='neru-bot')&&isCurrentGroupAdmin()))return toast('حذف لدى الجميع غير مسموح');try{await updateDoc(doc(db,'threads',activeThreadId(),'messages',m.id),{deletedForAll:true,text:'',deletedAt:serverTimestamp()});toast('تم حذف الرسالة لدى الجميع')}catch(error){console.error(error);toast('تعذر حذف الرسالة لدى الجميع')}}
}

$("pinnedBar").addEventListener("click",event=>{const item=event.target.closest("[data-jump]");if(item)jumpToMessage(item.dataset.jump)});
document.addEventListener("keydown",event=>{if(event.key==="Escape")closeMessageContext()});
$("messages")?.addEventListener("click",async event=>{
 const button=event.target.closest("[data-copy-code]");if(!button)return;
 const code=button.getAttribute("data-copy-code")||"";
 try{await navigator.clipboard.writeText(code);button.classList.add("copied");button.querySelector("span").textContent="اتنسخ";setTimeout(()=>{button.classList.remove("copied");const label=button.querySelector("span");if(label)label.textContent="نسخ";},1300);}
 catch(error){const area=document.createElement("textarea");area.value=code;area.style.position="fixed";area.style.opacity="0";document.body.append(area);area.select();const ok=document.execCommand("copy");area.remove();if(ok){button.classList.add("copied");button.querySelector("span").textContent="اتنسخ";setTimeout(()=>{button.classList.remove("copied");const label=button.querySelector("span");if(label)label.textContent="نسخ";},1300);}else toast("تعذر نسخ الكود على الجهاز ده");}
});


async function reactTo(m,emoji){
  const r=doc(db,"threads",activeThreadId(),"messages",m.id),snap=await getDoc(r),data=snap.data()||{},reactions={...(data.reactions||{})},arr=[...(reactions[emoji]||[])];
  reactions[emoji]=arr.includes(currentUser.uid)?arr.filter(x=>x!==currentUser.uid):[...arr,currentUser.uid];
  await updateDoc(r,{reactions});
}

// @mentions in group chat.
function mentionCandidates(kind){
  if(kind==="group")return [
    ...(GROUP.participants||[]).map(id=>userProfiles.get(id)).filter(Boolean),
    {...activeBotProfile(),isSnowBall:activeBotKind()==="snowball",isNeru:activeBotKind()==="neru"}
  ];
  return [];
}
function attachMentionPicker(input,menu,getKind){
  if(!input||!menu||input.dataset.mentionReady)return;input.dataset.mentionReady="1";
  // Keep the popup outside transformed chat/sidebar containers so fixed viewport coordinates stay correct.
  if(menu.parentElement!==document.body)document.body.appendChild(menu);
  let active=[];
  const close=()=>{menu.classList.add("hidden");menu.innerHTML="";active=[];};
  input.addEventListener("input",()=>{
    const caret=input.selectionStart??input.value.length, before=input.value.slice(0,caret);if(/^\/(?:nick|unnick|compliment|roast|love|hug|rate|slap|tod|xo|pick|ship)\s+@?[\w\u0600-\u06FF.-]*$/i.test(before)){close();return;}const match=before.match(/(?:^|[\s([{،,:؛])@([\w\u0600-\u06FF.]*)$/);
    if(!match){close();return;}
    const queryText=match[1].toLowerCase();
    active=mentionCandidates(getKind()).filter(p=>[p.username,p.displayName,activeGroupMeta?.nicknames?.[p.id]].some(n=>String(n||"").toLowerCase().includes(queryText))).slice(0,4);
    menu.innerHTML="";
    const special=getKind()==="group"?[{token:"everyone",label:"Everyone",hint:"إشعار لكل أعضاء الجروب"},{token:"here",label:"Here",hint:"إشعار للمتصلين والخاملين فقط"}].filter(x=>x.token.includes(queryText)):[];
    if(!active.length&&!special.length){close();return;}
    active.forEach(person=>{const b=document.createElement("button");b.type="button";b.className="mention-option";b.style.setProperty("--mention-color",person.isSnowBall?"#ec65c8":colorOf(person));const photo=person.photoURL||"";const label=person.displayName||person.username||"عضو";const avatar=document.createElement("span");avatar.className="mention-option-avatar";avatar.style.backgroundImage=avatarGradient(person);if(photo){const img=document.createElement("img");img.src=photo;img.alt="";avatar.appendChild(img)}else avatar.textContent=label.slice(0,1);const names=document.createElement("span");names.className="mention-option-names";const display=document.createElement("strong");display.textContent=person.isSnowBall?"SnowBall":person.isNeru?"Neru":label;display.style.cssText=person.isSnowBall?"color:#fff!important;-webkit-text-fill-color:#fff!important;font-weight:800":nameStyle(person);const username=document.createElement("small");username.textContent=`@${person.username||person.displayName||"user"}`;names.append(display,username);const swatch=document.createElement("i");swatch.className="mention-option-color";swatch.style.background=person.isSnowBall?"#a78be8":colorOf(person);if(person.isSnowBall){const bow=document.createElement("span");bow.textContent=" 🎀";bow.style.color="inherit";display.appendChild(bow);}b.append(avatar,names,swatch);b.addEventListener("mousedown",e=>e.preventDefault());b.addEventListener("click",()=>{
      const start=caret-match[1].length-1,token=person.isSnowBall?"@SnowBall ":person.isNeru?"@Neru ":`@${person.displayName||person.username} `;
      input.value=input.value.slice(0,start)+token+input.value.slice(caret);const next=start+token.length;input.focus();input.setSelectionRange(next,next);close();
    });menu.appendChild(b);});
    // Broadcast mentions intentionally stay at the bottom of the picker.
    special.forEach(item=>{const b=document.createElement("button");b.type="button";b.className="mention-option mention-broadcast-option";b.innerHTML=`<span class="mention-option-avatar">＠</span><span class="mention-option-names"><strong>${item.label}</strong><small>${item.hint}</small></span>`;b.addEventListener("mousedown",e=>e.preventDefault());b.onclick=()=>{const start=caret-match[1].length-1,token=`@${item.token} `;input.value=input.value.slice(0,start)+token+input.value.slice(caret);const next=start+token.length;input.focus();input.setSelectionRange(next,next);close();};menu.appendChild(b);});
    menu.classList.remove("hidden");
    menu.scrollTop=0;
    requestAnimationFrame(()=>{
      const form=document.getElementById("messageForm");
      if(!form)return;
      const formRect=form.getBoundingClientRect();
      const viewportW=document.documentElement.clientWidth||window.innerWidth;
      const viewportH=window.visualViewport?.height||window.innerHeight;
      const gap=8,pad=10;
      // Anchor to the actual composer in the conversation column (not the page/sidebar).
      const width=Math.max(180,Math.min(460,formRect.width-pad*2,viewportW-pad*2));
      const left=Math.max(pad,Math.min(viewportW-pad-width,formRect.right-width-pad));
      const maxHeight=Math.max(112,Math.min(270,formRect.top-gap-pad));
      menu.style.position="fixed";
      menu.style.left=`${left}px`;
      menu.style.right="auto";
      menu.style.width=`${width}px`;
      menu.style.maxWidth=`calc(100vw - ${pad*2}px)`;
      menu.style.maxHeight=`${maxHeight}px`;
      menu.style.bottom="auto";
      menu.style.top=`${Math.max(pad,Math.min(viewportH-maxHeight-pad,formRect.top-maxHeight-gap))}px`;
      menu.style.overflowY="auto";
    });
  });
  const repositionMentionMenu=()=>{if(!menu.classList.contains("hidden")){input.dispatchEvent(new Event("input"));}};
  window.addEventListener("resize",repositionMentionMenu,{passive:true});
  window.visualViewport?.addEventListener("resize",repositionMentionMenu,{passive:true});
  input.addEventListener("keydown",e=>{if(e.key==="Escape")close();});
  input.addEventListener("blur",()=>setTimeout(close,140));
}
attachMentionPicker($("messageInput"),$("chatMentionMenu"),()=>isGroup()?"group":"none");

const SNOWBALL_COMMANDS=[
 ['/help','General','قائمة الأوامر','Show all available commands'],
 ['/learn','Learning','تعليم البرمجة خطوة بخطوة','Teach beginner web programming step by step'],
 ['/programming','Learning','بدء تعليم HTML وCSS وJavaScript','Start beginner programming lessons'],
 ['/remember','Memory','حفظ معلومة في ذاكرة SnowBall','Save a fact in SnowBall memory'], ['/forget','Memory','نسيان معلومة محفوظة','Forget a saved fact'], ['/remind','Reminders','تذكير برسالة في وقت لاحق','Remind someone about a replied-to message'],
 ['/members','General','عرض عضوات الجروب','List group members'], ['/group','General','معلومات الجروب','Show group information'],
 ['/joke','Fun','نكتة سريعة','Tell a quick joke'], ['/meme','Fun','تعليق مضحك','Drop a funny comment'],
 ['/fact','Fun','معلومة غريبة','Share a fun fact'], ['/quote','Fun','اقتباس لطيف','Share a quote'],
 ['/compliment','Fun','مجاملة','Send a compliment to a member','member'], ['/roast','Fun','هزار خفيف','Playfully tease a member','member'],
 ['/ship','Fun','اختيار ثنائي مضحك','Pair two members for fun','two'], ['/love','Fun','رسالة لطيفة','Send a sweet message','member'],
 ['/hug','Fun','حضن افتراضي','Send a virtual hug','member'], ['/slap','Fun','كف خفيف','A harmless playful slap','member'], ['/rate','Fun','تقييم عشوائي','Give a random rating','member'],
 ['/كت','Games','لعبة الكت والأسئلة','Start the chat question game'], ['/coin','Games','رمي عملة','Flip a coin'], ['/roll','Games','رمي نرد','Roll a dice'], ['/guess','Games','تخمين رقم','Guess a number'],
 ['/riddle','Games','لغز','Start a riddle'], ['/quiz','Games','سؤال معلومات','Start a quick quiz'],
 ['/wouldyourather','Games','اختاري بين حاجتين','Choose between two options'], ['/pick','Games','اختيار عضو عشوائيًا','Pick a random member'],
 ['/xo','Games','تحدي XO','Start XO with a member','member'], ['/truth','Games','سؤال صراحة','Ask a truth question'],
 ['/dare','Games','تحدي جرأة','Give a dare'], ['/tod','Games','تحدي بين عضوين','Start a truth-or-dare match','member'],
 ['/wordgame','Games','لعبة الكلمات','Start a word game'], ['/emojiquiz','Games','خمني بالإيموجي','Guess the movie from emojis'],
 ['/memory','Games','لعبة الذاكرة','Start a memory challenge'], ['/fastanswer','Games','إجابة سريعة','Start a speed round'],
 ['/hangman','Games','تخمين كلمة','Start hangman'], ['/math','Games','حساب سريع','Start a math challenge'],
 ['/cancelgame','Games','إلغاء اللعبة الحالية','Cancel the current game'],
 ['/nick','Group Admin','تغيير الاسم داخل الجروب','Set a member nickname','member-admin'],
 ['/unnick','Group Admin','استعادة الاسم الأصلي','Restore a member original name','member-admin'],
 ['/nicknames','Group Admin','عرض الأسماء المستعارة','List custom member names'],
 ['/delete','Group Admin','حذف رسائل للجميع','Delete recent messages for everyone']
];
function activeBotCommands(){
 const neru=activeBotKind()==='neru';
 const prefix=neru?'/نيرو':'/سنو';
 const hugLabel=neru?'نيرو تحضن عضوة':'سنو بول تحضن عضوة';
 const slapLabel=neru?'نيرو تدي عضوة كف':'سنو بول تدي عضوة كف';
 const hugEnglish=neru?'Neru hugs a member':'SnowBall hugs a member';
 const slapEnglish=neru?'Neru gives a playful slap':'SnowBall gives a playful slap';
 return [...SNOWBALL_COMMANDS, [prefix+' حضن','Fun',hugLabel,hugEnglish,'member'], [prefix+' كف','Fun',slapLabel,slapEnglish,'member']];
}
const commandInput=$("messageInput"),commandMenu=$("snowballCommandMenu");
function positionSnowballCommandMenu(){
 if(!commandMenu||commandMenu.classList.contains('hidden'))return;
 const conversation=document.querySelector('.chat-view > .conversation')||document.querySelector('.conversation');
 const composer=document.getElementById('messageForm');
 if(!conversation||!composer)return;
 const area=conversation.getBoundingClientRect(),form=composer.getBoundingClientRect();
 const gutter=12,width=Math.max(180,Math.min(460,area.width-gutter*2));
 const left=Math.max(gutter,Math.min(area.right-gutter-width,area.left+gutter));
 const maxHeight=Math.max(112,Math.min(204,form.top-area.top-24));
 commandMenu.style.position='fixed';
 commandMenu.style.setProperty('left',`${left}px`,'important');
 commandMenu.style.setProperty('right','auto','important');
 commandMenu.style.setProperty('width',`${width}px`,'important');
 commandMenu.style.setProperty('max-width',`${Math.max(180,area.width-gutter*2)}px`,'important');
 commandMenu.style.bottom='auto';
 commandMenu.style.setProperty('max-height',`${maxHeight}px`,'important');
 const menuHeight=Math.min(commandMenu.scrollHeight,maxHeight);
 commandMenu.style.top=`${Math.max(area.top+gutter,form.top-menuHeight-8)}px`;
}
window.addEventListener('resize',positionSnowballCommandMenu,{passive:true});
window.visualViewport?.addEventListener('resize',positionSnowballCommandMenu,{passive:true});
const snowballLayoutObserver=new MutationObserver(()=>requestAnimationFrame(positionSnowballCommandMenu));
const chatLayoutRoot=document.querySelector('.chat-view');
if(chatLayoutRoot)snowballLayoutObserver.observe(chatLayoutRoot,{attributes:true,attributeFilter:['class','style']});
function commandMemberOptions(query,includeSnowBall=false){
 return mentionCandidates("group").filter(p=>(includeSnowBall||!p.isSnowBall)&&[p.username,p.displayName,activeGroupMeta?.nicknames?.[p.id]].some(n=>String(n||"").toLowerCase().includes(query.toLowerCase()))).slice(0,12);
}
function renderSnowballCommands(){
 if(!commandInput||!commandMenu||!isGroup())return;
 const value=commandInput.value,caret=commandInput.selectionStart??value.length,before=value.slice(0,caret);
 const deleteCount=before.match(/^\/delete\s*(\d*)$/i);
 if(deleteCount){
   const chosen=Number(deleteCount[1]);if([5,10,20,30,50,100].includes(chosen)){commandMenu.classList.add('hidden');return;}
   const options=[5,10,20,30,50,100].filter(n=>!deleteCount[1]||String(n).startsWith(deleteCount[1]));
   commandMenu.dataset.menuMode='delete-count';
   commandMenu.innerHTML=`<div class=\"snowball-picker-heading\">${isEnglishUi()?'Choose how many messages':'اختاري عدد الرسائل المراد حذفها'}</div>`+options.map(n=>`<button type=\"button\" class=\"snowball-command-option\" data-delete-count=\"${n}\"><span class=\"snowball-command-icon\">🗑️</span><span><b>${n}</b><small>${isEnglishUi()?'messages for everyone':'رسالة لدى الجميع'}</small></span></button>`).join('');
   commandMenu.classList.remove('hidden');requestAnimationFrame(positionSnowballCommandMenu);
   commandMenu.querySelectorAll('[data-delete-count]').forEach(btn=>{btn.addEventListener('mousedown',e=>e.preventDefault());btn.onclick=()=>{commandInput.value='/delete '+btn.dataset.deleteCount;commandInput.focus();commandInput.setSelectionRange(commandInput.value.length,commandInput.value.length);commandMenu.classList.add('hidden');};});
   return;
 }
 const snowAction=before.match(/^\/سنو\s+(حضن|كف)\s+@?([\w\u0600-\u06FF.-]*)$/u);
 if(snowAction){
   const action=snowAction[1],query=snowAction[2]||'',people=commandMemberOptions(query,true);
   if(!people.length){commandMenu.classList.add('hidden');return;}
   commandMenu.dataset.menuMode='members';
   commandMenu.innerHTML=`<div class=\"snowball-picker-heading\">اختيار عضو</div>`+people.map(person=>{const label=person.displayName||person.username||'عضو',username=person.username||person.displayName||'member',photo=person.photoURL||'';return `<button type=\"button\" class=\"snowball-command-option snowball-member-option\" data-member-username=\"${$safe(username)}\"><span class=\"snowball-command-icon snowball-member-avatar\">${photo?`<img src=\"${$safe(photo)}\" alt=\"\" loading=\"lazy\">`:$safe(label.slice(0,1))}</span><span><b>${$safe(label)}</b><small>@${$safe(username)}</small></span></button>`;}).join('');
   commandMenu.classList.remove('hidden');requestAnimationFrame(positionSnowballCommandMenu);
   commandMenu.querySelectorAll('[data-member-username]').forEach(btn=>{btn.addEventListener('mousedown',e=>e.preventDefault());btn.onclick=()=>{const at=before.lastIndexOf('@'),start=at>=0?at:before.length,token='@'+btn.dataset.memberUsername+' ';commandInput.value=value.slice(0,start)+token+value.slice(caret);const next=start+token.length;commandInput.focus();commandInput.setSelectionRange(next,next);commandMenu.classList.add('hidden');};});
   return;
 }
 const parameter=before.match(/^\/(nick|unnick|compliment|roast|love|hug|سنو|rate|slap|tod|xo|pick|ship)\s+@?([\w\u0600-\u06FF.-]*)$/i);
 if(parameter){
   const cmd='/'+parameter[1].toLowerCase(),query=parameter[2]||'',people=commandMemberOptions(query);
   if(!people.length){commandMenu.classList.add('hidden');return;}
   commandMenu.dataset.menuMode='members';
   commandMenu.innerHTML=`<div class="snowball-picker-heading">${isEnglishUi()?'Choose a member':'اختيار عضو'}</div>`+people.map(person=>{
     const label=person.displayName||person.username||'عضو',username=person.username||person.displayName||'member';
     const photo=person.photoURL||'';return `<button type="button" class="snowball-command-option snowball-member-option" data-member-username="${$safe(username)}"><span class="snowball-command-icon snowball-member-avatar">${photo?`<img src="${$safe(photo)}" alt="" loading="lazy">`:$safe(label.slice(0,1))}</span><span><b>${$safe(label)}</b><small>@${$safe(username)}</small></span></button>`;
   }).join('');
   commandMenu.classList.remove('hidden');
   requestAnimationFrame(positionSnowballCommandMenu);
   commandMenu.querySelectorAll('[data-member-username]').forEach(btn=>{
     btn.addEventListener('mousedown',e=>e.preventDefault());
     btn.onclick=()=>{
       const at=before.lastIndexOf('@'),start=at>=0?at:before.length,token='@'+btn.dataset.memberUsername+' ';
       commandInput.value=value.slice(0,start)+token+value.slice(caret);
       const next=start+token.length;commandInput.focus();commandInput.setSelectionRange(next,next);
       commandMenu.classList.add('hidden');
       
     };
   });
   return;
 }
 const match=value.match(/^\/([\p{L}]*)$/u);
 if(!match){commandMenu.classList.add('hidden');return;}
 const q=match[1].toLowerCase(),commands=activeBotCommands(),found=commands.filter(x=>x[0].slice(1).toLowerCase().startsWith(q));
 if(!found.length){commandMenu.classList.add('hidden');return;}
 commandMenu.dataset.menuMode='commands';
 const botCommandIcon=activeBotKind()==="snowball"?"🎀":"🖤";
 commandMenu.innerHTML=found.map(x=>`<button type="button" class="snowball-command-option" data-command="${x[0]}"><span class="snowball-command-icon">${botCommandIcon}</span><span><b>${x[0]}</b><small>${isEnglishUi()?x[3]:x[2]}</small></span><span class="snowball-command-category">${x[1]}</span></button>`).join('');
 commandMenu.classList.remove('hidden');
 requestAnimationFrame(positionSnowballCommandMenu);
 commandMenu.querySelectorAll('[data-command]').forEach(btn=>{
   btn.addEventListener('mousedown',e=>e.preventDefault());
   btn.onclick=()=>{
     const def=activeBotCommands().find(x=>x[0]===btn.dataset.command);
     commandInput.value=btn.dataset.command+(def?.[4]?' @':'');
     commandInput.focus();commandInput.setSelectionRange(commandInput.value.length,commandInput.value.length);
     commandMenu.classList.add('hidden');
     commandMenu.innerHTML='';
   };
 });
}
commandInput?.addEventListener('input',renderSnowballCommands);
commandInput?.addEventListener('keydown',e=>{if(e.key==='Escape')commandMenu?.classList.add('hidden');if(e.key==='Tab'&&!commandMenu?.classList.contains('hidden')){const first=commandMenu.querySelector('[data-command], [data-member-username]');if(first){e.preventDefault();first.click();}}});
async function sendSnowballCommand(text,threadId){const sent=await addDoc(collection(db,'threads',threadId,'messages'),{text,botCommand:true,senderId:currentUser.uid,senderName:currentProfile.displayName||currentProfile.username,senderColor:colorOf(currentProfile),senderPhotoURL:currentProfile.photoURL||'',deliveredBy:[],readBy:[],createdAt:serverTimestamp(),...(replyTarget?{replyTo:buildReplyReference(replyTarget)}:{})});const token=await currentUser.getIdToken();const response=await fetch(activeBotWorkerUrl(),{method:'POST',headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({action:'snowball',threadId,text,messageId:sent.id})});const data=await response.json().catch(()=>({}));if(!response.ok||!data.ok)throw new Error(data.error||data.detail||'تعذر تشغيل SnowBall');return data;}
async function sendSnowballExpireGame(threadId){const token=await currentUser.getIdToken();const response=await fetch(activeBotWorkerUrl(),{method:'POST',headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({action:'snowballExpireGame',threadId})});const data=await response.json().catch(()=>({}));if(!response.ok||!data.ok)throw new Error(data.error||data.detail||'تعذر إنهاء لعبة XO');return data;}
async function sendSnowballAnswer(text,threadId,messageId){const token=await currentUser.getIdToken();const response=await fetch(activeBotWorkerUrl(),{method:'POST',headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({action:'snowballAnswer',threadId,text,messageId})});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||data.detail||'تعذر التحقق من إجابة اللعبة');return data;}
async function sendSnowballMention(text,threadId,messageId){const token=await currentUser.getIdToken();const response=await fetch(activeBotWorkerUrl(),{method:'POST',headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({action:'snowballMention',threadId,text,messageId})});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||data.detail||'تعذر مناداة SnowBall');return data;}
async function sendSnowballChat(text,messageId,threadId){if(!currentUser)return;const token=await currentUser.getIdToken();const response=await fetch(activeBotWorkerUrl(),{method:'POST',headers:{'Authorization':`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({action:'snowballChat',threadId,messageId,text})});const data=await response.json().catch(()=>({}));if(!response.ok||!data.ok)throw new Error(data.detail||data.error||`SnowBall HTTP ${response.status}`);if(data.ignored){return data;}return data;}


$("messageForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const input=$("messageInput"),text=input.value.trim();
  const files=[...selectedChatMediaFiles];
  if((!text&&!files.length&&!selectedChatMediaFile)||!activeChat)return;
  const tid=activeThreadId(),file=files[0]||selectedChatMediaFile;
  // A lone slash opens the picker but is not a message or bot request.
  if(text==='/'&&!files.length&&!selectedChatMediaFile){commandMenu?.classList.remove('hidden');return;}
  let lockedOut=false,ownsLock=false;
  if(files.length||selectedChatMediaFile){if(window.__bubbleMediaSending)lockedOut=true;else{window.__bubbleMediaSending=true;ownsLock=true;}}
  try{
    if(lockedOut)return;
    if(!editingId && isGroup() && (/^\//.test(text) || /^\.كت(?:\s|$)/u.test(text) || /^\.?(?:سنو|نيرو)\s+(?:حضن|كف)(?:\s|$)/u.test(text)) && !files.length && !selectedChatMediaFile){
      const sendButton=$("messageForm").querySelector('.send-btn');sendButton.disabled=true;sendButton.textContent="…";
      await sendSnowballCommand(text.replace(/^\.كت/u,'/كت').replace(/^\.(سنو|نيرو)\s+/u,'/$1 ').replace(/^سنو\s+/u,'/سنو ').replace(/^نيرو\s+/u,'/نيرو '),tid);input.value="";input.style.height="auto";commandMenu?.classList.add('hidden');playSound("messageSound");return;
    }
    if(editingId){
      if(!text)return toast("اكتب نص الرسالة الأول");
      await updateDoc(doc(db,"threads",tid,"messages",editingId),{text,edited:true,editedAt:serverTimestamp()});editingId=null;
    }else{
      let mediaUrl=null,mediaType=null,mediaItems=[];
      if(files.length>1){const sendButton=$("messageForm").querySelector('.send-btn');sendButton.disabled=true;sendButton.textContent="…";mediaItems=await uploadSelectedMediaBatch(files);}
      else if(file){const sendButton=$("messageForm").querySelector('.send-btn');sendButton.disabled=true;sendButton.textContent="…";mediaUrl=(await uploadSelectedMediaBatch([file]))[0].url;mediaType=file.type.startsWith("video/")?"video":"image";}
      const mentionMode=isGroup()?( /(^|\s)@everyone\b/i.test(text)?"everyone":/(^|\s)@here\b/i.test(text)?"here":""):"";const payload={...(text?{text}:{}),...(mediaUrl?{mediaUrl,mediaType}:{}),...(mediaItems.length?{mediaItems,mediaUrl:mediaItems[0].url,mediaType:mediaItems[0].type==="video"?"video":"image",mediaGroup:true}:{}),...(mentionMode?{mentionMode}:{}),...(isGroup()?{mentionTargets:(GROUP.participants||[]).filter(id=>{const p=userProfiles.get(id);if(mentionMode==="everyone")return true;if(mentionMode==="here")return !!p&&presenceInfo(p).online;return !!p&&text.toLowerCase().includes("@"+String(p.displayName||p.username||"").toLowerCase());})}:{}),senderId:currentUser.uid,senderName:currentProfile.displayName||currentProfile.username,senderColor:colorOf(currentProfile),senderPhotoURL:currentProfile.photoURL||"",deliveredBy:[],readBy:[],createdAt:serverTimestamp()};
      if(selectedMessageDecoration)payload.decoration=selectedMessageDecoration;
      if(replyTarget)payload.replyTo=buildReplyReference(replyTarget);
      const repliedToSnowBall=!!(replyTarget&&(replyTarget.senderId==="snowball-bot"||replyTarget.bot===true));
      const casualSnowBallTrigger=/(?:صباح(?:و|\s+الخير|\s+الفل|\s+العسل)?|مساء\s+الخير|السلام\s+عليكم|سلام\s+عليكم|وعليكم\s+السلام)/iu.test(text);
      const activeBotAddressed=activeBotKind()==='snowball'?/(?:^|[\s@])(?:snow\s*ball|سنو\s*بول|سنو)(?:🎀)?(?=$|[\s،,:.!؟!?])/iu.test(text):/(?:^|[\s@])(?:neru|نيرو)(?=$|[\s،,:.!؟!?])/iu.test(text);
      const shouldAskSnowBall=repliedToSnowBall||casualSnowBallTrigger||activeBotAddressed||(isGroup()&&/(?:مين|حد|ايه رأيكم|إيه رأيكم|ما رأيكم|اقترحوا|ساعدوني|ساعدونا|سؤال للجروب|يا جماعة|صباح(?: الخير)?|مساء الخير)/iu.test(text)&&!text.startsWith('/')&&!files.length&&!selectedChatMediaFile);
      // Let SnowBall participate in ordinary group conversation too; the Worker applies a group-wide cooldown.
      playSound("messageSound");const sendPromise=addDoc(collection(db,"threads",tid,"messages"),payload);sendPromise.then(sent=>{notifyRecipients(tid,sent.id);if(isGroup()&&text){if(!text.startsWith('/')&&activeGroupMeta.snowballGame&& !["xo","ket"].includes(activeGroupMeta.snowballGame.type))sendSnowballAnswer(text,tid,sent.id).catch(error=>console.warn('Active bot game answer check failed:',error));if(shouldAskSnowBall&&!text.startsWith('/'))sendSnowballChat(text,sent.id,tid).catch(error=>{console.warn('Active bot chat failed (developer diagnostics only):',error);});}}).catch(error=>{console.error("Message sync failed:",error);toast("تعذر إرسال الرسالة بعد عودة الاتصال");});
    }
    input.value="";input.style.height="auto";selectedMessageDecoration="";updateDecorationButton();replyTarget=null;$("replyPreview").classList.add("hidden");clearSelectedChatMedia();
    updateDoc(doc(db,"threads",tid),{updatedAt:serverTimestamp()}).catch(error=>console.warn("Thread timestamp sync pending:",error));
  }catch(err){console.error(err);toast(err.message||"تعذر حفظ الرسالة. راجع قواعد Firestore");}
  finally{if(ownsLock)window.__bubbleMediaSending=false;if(!lockedOut){const sendButton=$("messageForm").querySelector('.send-btn');sendButton.disabled=false;sendButton.textContent="➤";}}
});
function buildReplyReference(m){const isEnvelope=m.decoration==="envelope";return {id:m.id,text:isEnvelope&&!m.envelopeOpened?"":(m.text||""),sticker:m.sticker||"",imageUrl:m.imageUrl||(m.mediaType==="image"?m.mediaUrl||"":"")||(Array.isArray(m.mediaItems)?(m.mediaItems.find(x=>x?.type!=="video")?.url||""):""),mediaType:m.mediaType||(m.imageUrl?"image":""),decoration:m.decoration||"",envelopeOpened:!!m.envelopeOpened,senderName:m.senderName||"صديق",mentionTargets:Array.isArray(m.mentionTargets)?m.mentionTargets:[],mentionMode:m.mentionMode||""};}
$("chatSearchToggle")?.addEventListener("click",()=>{
  const panel=$("chatSearchPanel");const opening=panel.classList.contains("hidden");
  panel.classList.toggle("hidden",!opening);closeChatToolsMenu();
  if(opening){requestAnimationFrame(()=>$("chatSearchInput").focus());}else{$("chatSearchInput").value="";filterChatSearch();}
});
$("chatSearchClose")?.addEventListener("click",()=>{$("chatSearchPanel").classList.add("hidden");$("chatSearchInput").value="";filterChatSearch();$("chatSearchToggle")?.focus();});
const fullHistorySearchCache=new Map();
let fullHistorySearchBusy=false,fullHistorySearchThread="";
async function ensureFullHistoryForSearch(){
 const tid=activeThreadId();if(!tid||fullHistorySearchCache.has(tid))return fullHistorySearchCache.get(tid)||[];
 if(fullHistorySearchBusy&&fullHistorySearchThread===tid)return [];
 fullHistorySearchBusy=true;fullHistorySearchThread=tid;
 const status=$("chatSearchCount");if(status)status.textContent=isEnglishUi()?"Searching history…":"بيبحث في تاريخ الشات…";
 try{
  const col=collection(db,"threads",tid,"messages");let cursor=null,all=[],pageSize=150;
  while(true){
   const qx=cursor?query(col,orderBy("createdAt","desc"),startAfter(cursor),limit(pageSize)):query(col,orderBy("createdAt","desc"),limit(pageSize));
   const snap=await getDocs(qx);if(snap.empty)break;
   all.push(...snap.docs.map(d=>({id:d.id,...d.data()})));cursor=snap.docs[snap.docs.length-1];
   if(snap.size<pageSize)break;
   if(status)status.textContent=isEnglishUi()?`Searching… ${all.length}`:`بيبحث… ${all.length} رسالة`;
  }
  fullHistorySearchCache.set(tid,all);return all;
 }catch(err){console.warn("Full history search failed",err);toast(isEnglishUi()?"Could not search full history":"تعذر البحث في تاريخ الشات كله");return activeMessagesCache;}
 finally{fullHistorySearchBusy=false;fullHistorySearchThread="";}
}
async function filterChatSearch(){
 const q=$("chatSearchInput")?.value.trim().toLocaleLowerCase("ar")||"";
 if(!q){$("chatSearchCount").textContent="";document.querySelectorAll("#messages .message-row").forEach(row=>row.classList.remove("search-hidden"));return;}
 const all=await ensureFullHistoryForSearch();if($("chatSearchInput")?.value.trim().toLocaleLowerCase("ar")!==q)return;
 const matches=all.filter(m=>(m.text||"").toLocaleLowerCase("ar").includes(q));
 let resultBox=document.getElementById("chatSearchResults");if(!resultBox){resultBox=document.createElement("div");resultBox.id="chatSearchResults";resultBox.className="chat-search-results";$("chatSearchPanel").appendChild(resultBox);}
 resultBox.innerHTML=matches.slice(0,100).map(m=>`<button type="button" class="chat-search-result" data-search-jump="${$safe(m.id)}"><small>${$safe(m.senderName||"")}</small><div>${$safe(String(m.text||"[وسائط]").slice(0,180))}</div><span class="chat-search-jump-label">انتقال للرسالة ↗</span></button>`).join("")||`<small>${isEnglishUi()?"No matches":"لا توجد نتائج"}</small>`;
 resultBox.querySelectorAll("[data-search-jump]").forEach(btn=>btn.addEventListener("click",()=>jumpToMessage(btn.dataset.searchJump)));
 $("chatSearchCount").textContent=`${matches.length}`;const ids=new Set(matches.map(m=>m.id));
 document.querySelectorAll("#messages .message-row").forEach(row=>row.classList.toggle("search-hidden",!!q&&!ids.has(row.querySelector(".message")?.id.replace("message-",""))));
}
$("chatSearchRun")?.addEventListener("click",()=>filterChatSearch());
$("chatSearchInput")?.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();filterChatSearch();}});
// Put the reply banner in the composer flow so it always sits above the input.
const replyPreviewNode=$("replyPreview"),messageFormNode=$("messageForm");
if(replyPreviewNode&&messageFormNode&&replyPreviewNode.parentElement!==messageFormNode)messageFormNode.prepend(replyPreviewNode);
$("cancelReply").onclick=()=>{replyTarget=null;$("replyPreview").classList.add("hidden")};
$("stickerBtn").onclick=()=>{const tray=$("stickerTray");const opening=tray.classList.contains("hidden");tray.classList.toggle("hidden",!opening);if(opening)renderStickerTray();$("composerMediaMenu")?.classList.add("hidden");$("composerMediaToggle")?.setAttribute("aria-expanded","false")};
const composerMediaToggle=$("composerMediaToggle"),composerMediaMenu=$("composerMediaMenu");
composerMediaToggle?.addEventListener("click",()=>{const opening=composerMediaMenu.classList.contains("hidden");composerMediaMenu.classList.toggle("hidden",!opening);composerMediaToggle.setAttribute("aria-expanded",String(opening));});
document.addEventListener("click",e=>{if(composerMediaMenu&&!composerMediaMenu.classList.contains("hidden")&&!e.target.closest(".composer-media-wrap")){composerMediaMenu.classList.add("hidden");composerMediaToggle?.setAttribute("aria-expanded","false");}});


const customEmojiTray=$('customEmojiTray');
$('customEmojiMenuBtn')?.addEventListener('click',e=>{
 e.preventDefault();e.stopPropagation();const tray=$('customEmojiTray');if(!tray)return;
 const opening=tray.classList.contains('hidden');$('stickerTray')?.classList.add('hidden');composerMediaMenu?.classList.add('hidden');
 composerMediaToggle?.setAttribute('aria-expanded','false');
 tray.classList.toggle('hidden',!opening);if(opening){renderCustomEmojiTray();positionCustomEmojiTray();}
});
function insertCustomEmojiToken(id){
 const input=$('messageInput');if(!input)return;
 const token=`:ce-${id}:`,start=input.selectionStart??input.value.length,end=input.selectionEnd??input.value.length;
 // Insert without focusing the textarea, so mobile keyboard stays closed.
 input.setRangeText(token,start,end,'end');
 input.dispatchEvent(new Event('input',{bubbles:true}));
}
function startSharedCustomEmojiListener(){
 if(stopSharedCustomEmojis)stopSharedCustomEmojis();
 stopSharedCustomEmojis=onSnapshot(query(collection(db,'customEmojis'),orderBy('createdAt','asc')),snap=>{
  sharedCustomEmojis=snap.docs.map(d=>({id:d.id,...d.data()}));
  if(!$('customEmojiTray').classList.contains('hidden'))renderCustomEmojiTray();
 },err=>{console.warn('Custom emojis listener failed:',err);toast('تعذر تحميل الإيموجيات المخصصة')});
}
function positionCustomEmojiTray(){
 // Positions BOTH the emoji and sticker trays inside the actual chat pane (works with the sidebar open or collapsed).
 const composer=$('messageForm');if(!composer)return;
 const trays=[$('customEmojiTray'),$('stickerTray')].filter(t=>t&&!t.classList.contains('hidden'));
 if(!trays.length)return;
 const rect=composer.getBoundingClientRect();
 if(!rect.width)return;
 const vw=document.documentElement.clientWidth||window.innerWidth;
 const vh=window.visualViewport?.height||window.innerHeight;
 const pane=($('activeChat')||composer).getBoundingClientRect();
 const gap=8;
 const left=Math.max(6,rect.left+6);
 const width=Math.max(220,Math.min(rect.width-12,vw-left-6));
 const bottom=Math.max(gap,vh-rect.top+gap);
 const room=rect.top-Math.max(pane.top,0)-72;
 const maxH=Math.max(150,Math.min(room,460));
 trays.forEach(tray=>{
  const st=tray.style,imp=(k,v)=>st.setProperty(k,v,'important');
  // An ancestor with transform/filter/contain makes position:fixed relative to IT, not the screen.
  // Measure the real origin (left:0 / bottom:0) and offset from there so the tray lands inside the chat pane.
  imp('transform','none');imp('animation','none');
  imp('right','auto');imp('top','auto');imp('left','0px');imp('bottom','0px');
  imp('width',`${Math.round(width)}px`);imp('max-width',`${Math.round(vw-gap*2)}px`);imp('max-height',`${Math.round(maxH)}px`);imp('overflow-x','hidden');
  const origin=tray.getBoundingClientRect();
  imp('left',`${Math.round(left-origin.left)}px`);
  imp('bottom',`${Math.round(origin.bottom-(rect.top-gap))}px`);
  st.removeProperty('transform');st.removeProperty('animation');
 });
 $('customEmojiTray')?.style.setProperty('--custom-emoji-tray-bottom',`${bottom}px`);
}
window.addEventListener('resize',positionCustomEmojiTray);
window.visualViewport?.addEventListener('resize',positionCustomEmojiTray);
$('messageInput')?.addEventListener('input',()=>{if(!$('customEmojiTray')?.classList.contains('hidden'))positionCustomEmojiTray();});
(()=>{const schedule=()=>requestAnimationFrame(positionCustomEmojiTray);
 const composer=$('messageForm');
 if(window.ResizeObserver){const ro=new ResizeObserver(schedule);if(composer)ro.observe(composer);const pane=$('activeChat');if(pane)ro.observe(pane);}
 if(window.MutationObserver)[$('customEmojiTray'),$('stickerTray')].forEach(t=>{if(t)new MutationObserver(schedule).observe(t,{attributes:true,attributeFilter:['class']});});
 document.querySelector('.chat-view')?.addEventListener('transitionend',e=>{if(e.target===e.currentTarget)schedule();});
 window.addEventListener('orientationchange',()=>setTimeout(schedule,250));
})();
function renderCustomEmojiTray(){
 const tray=$('customEmojiTray');if(!tray)return;
 const canDelete=SHARED_EMOJI_ADMINS.includes(currentUser?.uid);
 const deleteMode=canDelete&&tray.dataset.deleteMode==='true';
 tray.innerHTML=`<div class="custom-emoji-library"><div class="custom-emoji-heading"><b>${isEnglishUi()?'Emojis':'الإيموجيات'}</b><button id="customEmojiClose" class="tray-close" type="button" aria-label="إغلاق">×</button></div><div class="custom-emoji-add-row"><button id="customEmojiAdd" type="button">＋ ${isEnglishUi()?'Add':'إضافة'}</button>${canDelete?`<button id="customEmojiDeleteMode" type="button" aria-pressed="${deleteMode}">${deleteMode?(isEnglishUi()?'Cancel deletion':'إلغاء الحذف'):(isEnglishUi()?'Delete':'حذف')}</button>`:''}</div><div class="custom-emoji-grid">${sharedCustomEmojis.map(e=>`<div class="custom-emoji-item"><button type="button" data-custom-emoji="${$safe(e.id)}" title="${$safe(e.label||'إيموجي')}"><img src="${$safe(e.url)}" alt="${$safe(e.label||'إيموجي')}" loading="lazy"></button>${deleteMode?`<button class="custom-emoji-delete" data-delete-custom-emoji="${$safe(e.id)}" title="حذف">×</button>`:''}</div>`).join('')||`<small>${isEnglishUi()?'No custom emojis yet':'لا توجد إيموجيات مخصصة بعد'}</small>`}</div></div>`;
 tray.querySelector('#customEmojiClose')?.addEventListener('click',()=>tray.classList.add('hidden'));
 tray.querySelector('#customEmojiAdd')?.addEventListener('click',()=>{$('customEmojiUploadInput').value='';$('customEmojiUploadInput').click()});
 tray.querySelector('#customEmojiDeleteMode')?.addEventListener('click',()=>{
  tray.dataset.deleteMode=deleteMode?'false':'true';renderCustomEmojiTray();positionCustomEmojiTray();
 });
 tray.querySelectorAll('[data-custom-emoji]').forEach(b=>b.onclick=()=>insertCustomEmojiToken(b.dataset.customEmoji));
 tray.querySelectorAll('[data-delete-custom-emoji]').forEach(b=>b.onclick=async()=>{
  if(!SHARED_EMOJI_ADMINS.includes(currentUser?.uid))return;
  const id=b.dataset.deleteCustomEmoji;
  if(!await askElegantDelete(isEnglishUi()?'Delete this custom emoji for everyone?':'تحذف الإيموجي دي من عند الكل؟'))return;
  try{await deleteDoc(doc(db,'customEmojis',id));toast('تم حذف الإيموجي');renderCustomEmojiTray();positionCustomEmojiTray();}
  catch(err){console.error(err);toast('تعذر حذف الإيموجي')}
 });
}
document.addEventListener('pointerdown',e=>{
 const tray=$('customEmojiTray');
 if(!tray||tray.classList.contains('hidden'))return;
 if(e.target.closest('#customEmojiTray')||e.target.closest('#customEmojiMenuBtn'))return;
 tray.classList.add('hidden');
});
document.addEventListener('click',async e=>{
 if(!pendingCustomReactionUrl)return;const messageEl=e.target.closest('.message');if(!messageEl)return;
 const m=activeMessagesCache.find(x=>x.id===messageEl.id.replace('message-',''));if(!m)return;
 const url=pendingCustomReactionUrl;pendingCustomReactionUrl=null;document.querySelectorAll('.message').forEach(x=>x.classList.remove('custom-reaction-target'));
 try{await reactTo(m,url)}catch(err){console.error(err);toast('تعذر إضافة التفاعل')}
});
$('customEmojiUploadInput')?.addEventListener('change',async e=>{
 const file=e.target.files?.[0];if(!file)return;if(!file.type.startsWith('image/')&&!/\.gif$/i.test(file.name)){toast('اختاري صورة أو GIF فقط');return;}if(file.size>5*1024*1024){toast('حجم الإيموجي لازم يكون 5MB أو أقل');return;}
 try{const url=await uploadStickerToCloudinary(file);await addDoc(collection(db,'customEmojis'),{url,label:file.name.replace(/\.[^.]+$/,'').slice(0,40)||'إيموجي',mediaType:(file.type==='image/gif'||/\.gif$/i.test(file.name))?'gif':'image',uid:currentUser.uid,createdAt:serverTimestamp()});toast('اتضاف الإيموجي عند الكل ♡');renderCustomEmojiTray();positionCustomEmojiTray();}catch(err){console.error(err);toast(err.message||'تعذر إضافة الإيموجي');}
});

function startSharedStickerListener(){
  if(stopSharedStickers)stopSharedStickers();
  stopSharedStickers=onSnapshot(query(collection(db,"stickers"),orderBy("createdAt","asc")),snapshot=>{
    sharedStickers=snapshot.docs.map(d=>({id:d.id,...d.data()}));
    if(!$("stickerTray").classList.contains("hidden"))renderStickerTray();
  },error=>{console.warn("Shared stickers listener failed:",error);toast("تعذر تحميل الستيكرات المشتركة")});
}

function renderStickerTray(){
 const tray=$("stickerTray"),allStickers=[...STICKERS,...sharedStickers.map(s=>({src:s.url,label:s.label||"ستيكر جديد",id:s.id,uid:s.uid,shared:true}))];
 const canDelete=SHARED_EMOJI_ADMINS.includes(currentUser?.uid);
 const deleteMode=canDelete&&tray.dataset.deleteMode==='true';
 tray.innerHTML=`<div class="sticker-only-library"><div class="sticker-tray-heading"><b>${isEnglishUi()?'Stickers':'الستيكرات'}</b><button id="stickerTrayClose" class="tray-close" type="button" aria-label="إغلاق">×</button></div><div class="sticker-add-row"><button class="sticker-add-tile" id="addStickerTile" type="button" aria-label="إضافة ستيكر"><span>＋</span><small>${isEnglishUi()?"Add":"إضافة"}</small></button>${canDelete?`<button class="sticker-delete-mode" id="stickerDeleteMode" type="button" aria-pressed="${deleteMode}">${deleteMode?(isEnglishUi()?'Cancel deletion':'إلغاء الحذف'):(isEnglishUi()?'Delete':'حذف')}</button>`:''}</div><div class="sticker-grid">${allStickers.map((st,i)=>`<div class="sticker-library-item"><button class="sticker-pick-tile" data-sticker="${i}" type="button" aria-label="${$safe(st.label||"ستيكر")}"><img src="${$safe(st.src)}" alt="${$safe(st.label||"ستيكر")}" loading="lazy"></button>${deleteMode&&st.shared&&canDelete?`<button class="sticker-delete" data-delete-sticker="${$safe(st.id)}" type="button" title="حذف">×</button>`:""}</div>`).join("")}</div></div>`;
 tray.querySelector('#stickerTrayClose')?.addEventListener('click',()=>tray.classList.add('hidden'));
 tray.querySelector('#addStickerTile').onclick=()=>{$('stickerUploadInput').value='';$('stickerUploadInput').click()};
 tray.querySelector('#stickerDeleteMode')?.addEventListener('click',()=>{
  tray.dataset.deleteMode=deleteMode?'false':'true';renderStickerTray();
 });
 tray.querySelectorAll('[data-delete-sticker]').forEach(btn=>btn.onclick=async()=>{
  if(!SHARED_EMOJI_ADMINS.includes(currentUser?.uid))return;
  const sid=btn.dataset.deleteSticker;
  if(!await askElegantDelete(isEnglishUi()?'Delete this shared sticker?':'تحذف الستيكر ده من عند الكل؟'))return;
  try{await deleteDoc(doc(db,'stickers',sid));toast(isEnglishUi()?'Sticker removed':'تم حذف الستيكر');renderStickerTray();}
  catch(e){console.error(e);toast('تعذر حذف الستيكر');}
 });
 tray.querySelectorAll('[data-sticker]').forEach(b=>b.onclick=async()=>{
   const sticker=allStickers[Number(b.dataset.sticker)].src;
   try{
     const tid=activeThreadId();
     const sent=await addDoc(collection(db,'threads',tid,'messages'),{sticker,senderId:currentUser.uid,senderName:currentProfile.displayName||currentProfile.username,senderColor:colorOf(currentProfile),senderPhotoURL:currentProfile.photoURL||"",deliveredBy:[],readBy:[],createdAt:serverTimestamp(),...(replyTarget?{replyTo:buildReplyReference(replyTarget)}:{})});
     notifyRecipients(tid,sent.id);tray.classList.add('hidden');
     // Sending a sticker completes the reply just like sending a text message.
     replyTarget=null;$('replyPreview')?.classList.add('hidden');
   }catch(e){console.error(e);toast('تعذر إرسال الملصق')}
 });
}
document.addEventListener('pointerdown',e=>{
 const tray=$('stickerTray');
 if(!tray||tray.classList.contains('hidden'))return;
 if(e.target.closest('#stickerTray')||e.target.closest('#stickerBtn'))return;
 tray.classList.add('hidden');
});
$("stickerUploadInput").addEventListener("change",async e=>{
 const file=e.target.files?.[0];if(!file)return;
 if(!file.type.startsWith("image/")&&!/\.gif$/i.test(file.name)){toast("اختاري صورة أو GIF فقط");return;}
 if(file.size>5*1024*1024){toast("حجم الستيكر لازم يكون 5MB أو أقل");return;}
 const addButton=$("addStickerTile");if(addButton){addButton.disabled=true;addButton.innerHTML="<span>…</span><small>جاري الرفع</small>";}
 try{
   const url=await uploadStickerToCloudinary(file);
   await addDoc(collection(db,"stickers"),{url,label:file.name.replace(/\.[^.]+$/,"").slice(0,40)||"ستيكر",mediaType:(file.type==="image/gif"||/\.gif$/i.test(file.name))?"gif":"image",uid:currentUser.uid,createdAt:serverTimestamp()});
   toast("اتضاف الستيكر عند الكل ♡");renderStickerTray();
 }catch(err){
   console.error(err);toast(err.message||"تعذر إضافة الستيكر");
   if(addButton){addButton.disabled=false;addButton.innerHTML="<span>＋</span><small>إضافة</small>";}
 }
});

async function uploadStickerToCloudinary(file){
  const fd=new FormData();fd.append("file",file);fd.append("upload_preset",CLOUDINARY_UPLOAD_PRESET);fd.append("folder","chat-assets/stickers");
  const response=await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,{method:"POST",body:fd});
  const data=await response.json();if(!response.ok||!data.secure_url)throw new Error(data?.error?.message||"فشل رفع الستيكر");return data.secure_url;
}

$("pinnedToggle").onclick=()=>{const bar=$("pinnedBar"),hide=!bar.classList.contains("hidden");bar.classList.toggle("hidden",hide);setPinnedBarHidden(hide);closeChatToolsMenu()};
function closeChatToolsMenu(){const menu=$("chatToolsMenu"),toggle=$("chatToolsToggle");menu?.classList.add("hidden");toggle?.setAttribute("aria-expanded","false")}
$("chatToolsToggle")?.addEventListener("click",event=>{event.stopPropagation();const menu=$("chatToolsMenu"),opening=menu.classList.contains("hidden");menu.classList.toggle("hidden",!opening);$("chatToolsToggle").setAttribute("aria-expanded",String(opening))});
document.addEventListener("click",event=>{if(!event.target.closest(".chat-tools-wrap"))closeChatToolsMenu()});
document.addEventListener("keydown",event=>{if(event.key==="Escape")closeChatToolsMenu()});

function isCurrentGroupAdmin(){
  return !!currentUser && (currentUser.uid==="akY0uToWRiOIC6cibQO2rx4nt3f2" || activeGroupMeta.admins.includes(currentUser.uid));
}
function syncGroupAdminFields(){
  const admin=isCurrentGroupAdmin(),tools=$("groupAdminTools"),save=$("saveGroupSettings");
  if(tools)tools.classList.toggle("hidden",!admin);
  if(save)save.classList.toggle("hidden",!admin);
  ["groupNameInput","groupDescriptionInput","groupNameColorInput","groupNameColor2Input","groupPhotoInput","groupBannerInput"].forEach(id=>{const el=$(id);if(el)el.disabled=!admin;});
  document.querySelectorAll(".group-banner-edit,.group-photo-edit").forEach(el=>el.classList.toggle("hidden",!admin));
}
function openGroupSettings(){
  if(!activeChat||activeChat.kind!=="group")return;
  $("groupNameInput").value=activeGroupMeta.name||"S.T.M 🌷";const colorPicker=$("groupNameColorInput");if(colorPicker)colorPicker.value=activeGroupMeta.nameColor||"#a78be8";const color2Picker=$("groupNameColor2Input");if(color2Picker)color2Picker.value=activeGroupMeta.nameColor2||"#ec65c8";const descInput=$("groupDescriptionInput");if(descInput)descInput.value=activeGroupMeta.description||"";const gradientPreview=$("groupGradientPreview");if(gradientPreview){const text=gradientPreview.querySelector(".group-gradient-preview-text");const c1=activeGroupMeta.nameColor||"#a78be8",c2=activeGroupMeta.nameColor2||"#ec65c8";if(text)text.innerHTML=nameMarkup(activeGroupMeta.name||"S.T.M 🌷",{color1:c1,color2:c2});}$("groupPhotoInput").value="";$("groupBannerInput").value="";
  const photoPreview=$("groupPhotoPreview");photoPreview.innerHTML=activeGroupMeta.photoURL?`<img src="${$safe(activeGroupMeta.photoURL)}" alt="">`:'♡';
  const bannerPreview=$("groupBannerPreview");bannerPreview.style.backgroundImage=activeGroupMeta.bannerURL?`url("${$safe(activeGroupMeta.bannerURL)}")`:"none";bannerPreview.innerHTML=activeGroupMeta.bannerURL?"":"<span>غلاف الجروب</span>";
  $("groupSettingsError").textContent="";renderGroupMembers();syncGroupAdminFields();$("groupSettingsModal").classList.remove("hidden");
}

document.addEventListener("click",event=>{if(event.target.closest("[data-open-active-bot-profile]"))openPublicProfile(activeBotProfile());const botBtn=event.target.closest("[data-open-bot-profile]");if(botBtn)openPublicProfile(botBtn.dataset.openBotProfile==="neru"?neruProfile():snowballProfile());});
let lastRenderedBotKind=activeBotKind();
setInterval(()=>{const next=activeBotKind();if(next!==lastRenderedBotKind){lastRenderedBotKind=next;if(isGroup())renderGroupMembers();if(commandMenu)commandMenu.classList.add("hidden");}},15000);
function renderGroupMembers(){
  const list=$("groupMembersList");if(!list)return;
  const isAdmin=isCurrentGroupAdmin();
  const activeBot=activeBotProfile(),botKind=activeBotKind();
  list.innerHTML=GROUP.participants.map(uid=>{const person=userProfiles.get(uid)||{id:uid},admin=activeGroupMeta.admins.includes(uid),label=activeGroupMeta.nicknames?.[uid]||person.displayName||person.username||"عضو",photo=person.photoURL;return `<div class="group-member-row group-member-profile-target" data-open-member-profile="${$safe(uid)}" role="button" tabindex="0" aria-label="فتح الملف الشخصي لـ ${$safe(label)}"><span class="group-member-avatar">${photo?`<img src="${$safe(photo)}" alt="">`:$safe(label.slice(0,1))}</span><span class="group-member-identity"><strong>${nameMarkup(label,person)}</strong><small>${admin?"مسؤول المجموعة":"عضو"}</small></span>${isAdmin&&uid!==currentUser.uid&&uid!=="akY0uToWRiOIC6cibQO2rx4nt3f2"?`<button type="button" data-role-uid="${$safe(uid)}">${admin?"إزالة المسؤول":"تعيين مسؤول"}</button>`:`<small class="group-role-pill">${admin?"مسؤول":"عضو"}</small>`}</div>`}).join("")+[snowballProfile(),neruProfile()].map(bot=>`<button type="button" class="group-member-row snowball-member-row" data-open-bot-profile="${bot.id==="neru-bot"?"neru":"snowball"}"><span class="group-member-avatar"><img src="${$safe(bot.photoURL)}" alt=""></span><span class="group-member-identity"><strong>${$safe(bot.displayName)}</strong><small>متصل الآن</small></span><small class="group-role-pill">روبوت</small></button>`).join("");
  list.querySelectorAll("[data-role-uid]").forEach(button=>button.addEventListener("click",event=>{event.stopPropagation();const uid=button.dataset.roleUid;if(uid==="akY0uToWRiOIC6cibQO2rx4nt3f2")return;activeGroupMeta.admins=activeGroupMeta.admins.includes(uid)?activeGroupMeta.admins.filter(x=>x!==uid):[...activeGroupMeta.admins,uid];renderGroupMembers();}));
  list.querySelectorAll("[data-open-member-profile]").forEach(row=>{const open=()=>{const uid=row.dataset.openMemberProfile,person=userProfiles.get(uid)||{id:uid,displayName:row.querySelector(".group-member-identity strong")?.textContent||"عضو"};openPublicProfile({...person,id:person.id||uid});};row.addEventListener("click",event=>{if(event.target.closest("button[data-role-uid]"))return;open();});row.addEventListener("keydown",event=>{if(event.target!==row)return;if(event.key==="Enter"||event.key===" "){event.preventDefault();open();}});});
}

$("closeGroupSettings")?.addEventListener("click",()=>$("groupSettingsModal").classList.add("hidden"));
$("saveGroupSettings")?.addEventListener("click",async()=>{
  const isAdmin=isCurrentGroupAdmin();
  if(!isAdmin){$("groupSettingsError").textContent="إعدادات الجروب متاحة للأدمن فقط.";return;}
  const name=$("groupNameInput").value.trim();if(!name){$("groupSettingsError").textContent="اكتب اسمًا للجروب.";return;}
  const button=$("saveGroupSettings");button.disabled=true;
  try{
    const admins=[...new Set([...activeGroupMeta.admins,"akY0uToWRiOIC6cibQO2rx4nt3f2"])],nameColor=$("groupNameColorInput")?.value||"#a78be8",nameColor2=$("groupNameColor2Input")?.value||"#ec65c8",description=$("groupDescriptionInput")?.value.trim()||"",photoFile=$("groupPhotoInput").files?.[0],bannerFile=$("groupBannerInput").files?.[0];
    if(photoFile&&(!photoFile.type.startsWith("image/")||photoFile.size>5*1024*1024))throw new Error("صورة الجروب لازم تكون صورة وأقل من 5MB");
    if(bannerFile&&(!bannerFile.type.startsWith("image/")||bannerFile.size>5*1024*1024))throw new Error("بنر الجروب لازم يكون صورة وأقل من 5MB");
    const photoURL=photoFile?await uploadAvatarToCloudinary(photoFile):activeGroupMeta.photoURL||"";
    const bannerURL=bannerFile?await uploadAvatarToCloudinary(bannerFile):activeGroupMeta.bannerURL||"";
    await updateDoc(doc(db,"threads",GROUP_ID),{groupName:name,groupDescription:description,groupPhotoURL:photoURL,groupBannerURL:bannerURL,groupNameColor:nameColor,groupNameColor2:nameColor2,groupGradient:[nameColor,nameColor2],admins,updatedAt:serverTimestamp()});
    activeGroupMeta={...activeGroupMeta,name,description,photoURL,bannerURL,admins,nameColor,nameColor2};$("chatName").innerHTML=nameMarkup(name,{color1:nameColor,color2:nameColor2});$("chatName").style.backgroundImage="none";$("chatName").style.color="inherit";renderChatAvatar(activeChat);refreshGroupSidebar();
    $("groupSettingsModal").classList.add("hidden");toast("تم حفظ تفاصيل الجروب ♡");
  }catch(error){console.error(error);$("groupSettingsError").textContent="تعذر الحفظ. تأكد من تحديث قواعد Firestore.";}
  finally{button.disabled=false;}
});

function renderDecorationGallery(){
  const gallery=$("decorationGallery");if(!gallery)return;
  const selected=String($("decorationSelect").value||"");
  const en=localStorage.getItem('bubble-chat-language')==='en';
  gallery.innerHTML=[{id:"",label:en?"None":"بدون"},...[...Array(14)].map((_,i)=>({id:String(i+1),label:`${i+1}`}))].map(item=>
    `<button type="button" class="decoration-choice ${selected===item.id?'is-selected':''}" data-decoration="${item.id}" aria-label="${item.id?`اختيار الديكوريشن ${item.id}`:'بدون ديكوريشن'}">${item.id?`<img src="${decorationGifUrl(item.id)}" alt="">`:'<span class="no-decoration-icon">＋</span>'}<small>${item.label}</small></button>`
  ).join('');
  gallery.querySelectorAll('img').forEach(image=>image.addEventListener('error',()=>{
    const fallback=document.createElement('span');fallback.className='decoration-missing';fallback.textContent=image.closest('[data-decoration]')?.dataset.decoration||'';image.replaceWith(fallback);
  },{once:true}));
  gallery.querySelectorAll('[data-decoration]').forEach(button=>button.addEventListener('click',()=>{
    $("decorationSelect").value=button.dataset.decoration;
    updateProfileCustomizationPreview();
  }));
}
renderDecorationGallery();

// Profile editor and chat use the same optimized static PNG frame assets.

function updateProfileCustomizationPreview(){
  const name=$("displayNameInput"),c1=$("profileColor").value,c2=$("profileColor2").value;
  if(name){
    const p={color1:c1,color2:c2,nameFont:$("nameFontSelect").value};
    const preview=$("profileNamePreview");
    preview.replaceChildren();
    const sample=document.createElement("span");
    sample.textContent=name.value.trim()||"Cute";
    sample.style.cssText=`font-family:${({noto:"Noto Sans",arabic:"Noto Sans Arabic",serif:"Noto Serif","arabic-serif":"Noto Naskh Arabic",mono:"Noto Sans Mono",kufi:"Noto Kufi Arabic"})[$("nameFontSelect").value]||"sans-serif"};font-weight:900;display:inline-block;background-image:${profileGradient(p)};background-clip:text;-webkit-background-clip:text;color:transparent;-webkit-text-fill-color:transparent;`;
    preview.appendChild(sample);
    preview.style.cssText="display:grid;place-items:center;min-height:48px;opacity:1;visibility:visible;";
  }
  const deco=$("decorationSelect").value;
  $("profileAvatarPreview").style.backgroundImage=avatarGradient();
  const preview=$("editorDecoration"),src=deco?decorationGifUrl(deco):"";
  const current=preview.querySelector("img");
  if(!src){
    if(current)current.remove();
  }else if(!current||current.getAttribute("src")!==src){
    preview.innerHTML=`<img src="${src}" alt="">`;
  }
  $("profileAvatarPreview").classList.toggle('has-decoration',!!deco);
  $("decorationGallery")?.querySelectorAll("[data-decoration]").forEach(button=>
    button.classList.toggle("is-selected",button.dataset.decoration===deco)
  );
}

function applyColorPair(c1,c2){$("profileColor").value=c1;$("profileColor2").value=c2;updateProfileCustomizationPreview();}
["profileColor","profileColor2","nameFontSelect","decorationSelect","displayNameInput"].forEach(id=>$(id)?.addEventListener("input",updateProfileCustomizationPreview));
document.querySelectorAll(".preset-colors [data-pair]").forEach(btn=>{
  const [a,b]=btn.dataset.pair.split(",");
  btn.style.setProperty("background",`linear-gradient(135deg,${a} 50%,${b} 50%)`,"important");
  btn.addEventListener("click",()=>applyColorPair(a,b));
});

(()=>{
  const select=$("nameFontSelect");if(!select||select.dataset.customized)return;
  select.dataset.customized="1";select.classList.add("font-native-hidden");
  const wrap=document.createElement("div");wrap.className="font-menu-wrap";
  const trigger=document.createElement("button");trigger.type="button";trigger.className="font-menu-trigger";trigger.setAttribute("aria-expanded","false");
  const panel=document.createElement("div");panel.className="font-menu-panel hidden";
  const refresh=()=>{const opt=select.options[select.selectedIndex];trigger.innerHTML=`<span>${$safe(opt?.text||"واضح")}</span><i>⌄</i>`;panel.querySelectorAll("button").forEach(b=>b.classList.toggle("selected",b.dataset.value===select.value));};
  [...select.options].forEach(opt=>{
    const b=document.createElement("button");b.type="button";b.dataset.value=opt.value;b.textContent=opt.text;
    b.style.fontFamily=({noto:"Noto Sans",arabic:"Noto Sans Arabic",serif:"Noto Serif","arabic-serif":"Noto Naskh Arabic",mono:"Noto Sans Mono",kufi:"Noto Kufi Arabic"})[opt.value]||"inherit";
    b.onclick=()=>{select.value=opt.value;select.dispatchEvent(new Event("input",{bubbles:true}));refresh();panel.classList.add("hidden");trigger.setAttribute("aria-expanded","false")};
    panel.appendChild(b);
  });
  trigger.onclick=()=>{const opening=panel.classList.contains("hidden");panel.classList.toggle("hidden",!opening);trigger.setAttribute("aria-expanded",String(opening))};
  wrap.append(trigger,panel);select.insertAdjacentElement("afterend",wrap);refresh();
})();

function scheduleSnowballGameExpiry(game,threadId){
  if(!game||game.type!=="xo"||!game.expiresAt||!threadId){if(snowballGameExpiryTimer)clearTimeout(snowballGameExpiryTimer);snowballGameExpiryTimer=null;snowballGameExpiryKey=null;return;}
  const key=`${threadId}:${game.expiresAt}`;if(snowballGameExpiryKey===key)return;
  if(snowballGameExpiryTimer){clearTimeout(snowballGameExpiryTimer);snowballGameExpiryTimer=null;}snowballGameExpiryKey=key;
  const delay=Math.max(0,Number(game.expiresAt)-Date.now());
  snowballGameExpiryTimer=setTimeout(()=>{
    if(activeThreadId()!==threadId)return;
    sendSnowballExpireGame(threadId).catch(error=>console.warn('SnowBall XO expiry failed:',error));
  },delay+150);
}

function storiesSeenStorageKey(){return `bubbleStoriesSeenAt:${currentUser?.uid||"guest"}`;}
function markStoriesAsSeen(){
  try{localStorage.setItem(storiesSeenStorageKey(),String(Date.now()));}catch(e){}
  $("storiesUnreadDot")?.classList.add("hidden");
}
let stopStoriesUnread=null;
function watchStoriesUnread(){
  if(!currentUser)return;
  if(stopStoriesUnread){stopStoriesUnread();stopStoriesUnread=null;}
  const dot=$("storiesUnreadDot");if(!dot)return;
  stopStoriesUnread=onSnapshot(query(collection(db,"stories"),orderBy("createdAt","desc"),limit(50)),snap=>{
    const newest=snap.docs.map(d=>d.data()).filter(x=>x.uid!==currentUser.uid).reduce((max,x)=>Math.max(max,x.createdAt?.toMillis?.()||0),0);
    const seen=Number(localStorage.getItem(storiesSeenStorageKey())||0);
    dot.classList.toggle("hidden",!(newest&&newest>seen));
  },err=>console.warn("Stories unread indicator:",err));
}
function openStoriesPage(){
  markStoriesAsSeen();
  const page=$("storiesHubModal");page.classList.remove("hidden");document.body.classList.add("stories-page-open");
  loadMyStories();loadFriendsStories();
}
function closeStoriesPage(){$("storiesHubModal").classList.add("hidden");document.body.classList.remove("stories-page-open")}
$("sidebarStoriesBtn")?.addEventListener("click",openStoriesPage);
$("closeStoriesHub")?.addEventListener("click",closeStoriesPage);
async function loadFriendsStories(){
 const host=$("storiesFriendsList");if(!host||!currentUser)return;const en=isEnglishUi();host.innerHTML=`<span class="profile-hint">${en?"Loading people...":"جاري تحميل الأشخاص..."}</span>`;
 try{
  const snap=await getDocs(collection(db,"stories"));
  const active=snap.docs.map(d=>({id:d.id,...d.data()})).filter(x=>x.uid!==currentUser.uid&&Number(x.expiresAt||0)>Date.now()).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
  const grouped=new Map();active.forEach(x=>{if(!grouped.has(x.uid))grouped.set(x.uid,[]);grouped.get(x.uid).push(x)});
  const people=new Map();if(userProfiles instanceof Map)userProfiles.forEach((v,k)=>{if(k!==currentUser.uid)people.set(k,v)});
  // Both bot profiles stay pinned in the Stories hub, even when their shift is inactive.
  people.set("snowball-bot",{id:"snowball-bot",displayName:"SnowBall 🎀",photoURL:"./snowball-avatar.png",decoration:"14",isSnowBall:true});
  people.set("neru-bot",neruProfile());
  grouped.forEach((items,uid)=>{if(!people.has(uid))people.set(uid,{id:uid,displayName:items[0].displayName||(en?"Friend":"صديق")})});
  host.innerHTML="";if(!people.size){host.innerHTML=`<div class="stories-empty-state"><span>♡</span><b>${en?"No people to show yet":"لا يوجد أشخاص لعرضهم حاليًا"}</b></div>`;return;}
  people.forEach((person,uid)=>{const isSnowBall=uid==="snowball-bot",isNeru=uid==="neru-bot";const items=grouped.get(uid)||[];const has=isSnowBall||isNeru||items.length>0;const card=document.createElement("button");card.type="button";card.className=`stories-friend-card ${has?"has-story":"no-story"}`;card.disabled=!has;card.setAttribute("aria-label",`${person.displayName||person.username||""}${has?(en?", has a story":", لديه حالة"):(en?", no story":", بدون حالة")}`);
   const avatar=document.createElement("span");avatar.className="stories-friend-avatar";if(person.photoURL){const img=document.createElement("img");img.src=person.photoURL;img.alt="";avatar.append(img)}else avatar.textContent=(person.displayName||person.username||"♡").slice(0,1);
   const info=document.createElement("span");info.className="stories-friend-info";const name=document.createElement("b");name.textContent=person.displayName||person.username||(en?"Friend":"صديق");name.style.cssText=nameStyle(person);const count=document.createElement("small");count.textContent=isSnowBall?"نيرو 🫶🏻":isNeru?neruProfile().statusText:(has?(items[0]?.mediaType==="text"?(items[0].caption||"").slice(0,42):(en?`${items.length} ${items.length===1?"story":"stories"}`:`${items.length} حالة`)):(en?"No story":"لا توجد حالة"));info.append(name,count);card.append(avatar,info);
   if(isSnowBall)card.onclick=()=>showStory({id:"snowball-permanent-status",uid:"snowball-bot",displayName:"SnowBall 🎀",mediaType:"text",caption:"نيرو 🫶🏻",permanent:true});
   else if(isNeru)card.onclick=()=>showStory({id:"neru-permanent-status",uid:"neru-bot",displayName:"Neru",mediaType:"text",caption:neruProfile().statusText,permanent:true});
   else if(has)card.onclick=()=>{let i=0;const play=()=>{if(i<items.length)showStory(items[i++]);};play()};host.append(card);
  });
 }catch(e){console.error(e);host.innerHTML=`<span class="profile-hint">${en?"Could not load people.":"تعذر تحميل الأشخاص."}</span>`}
}

$("profileBtn").onclick=()=>{
  $("displayNameInput").value=currentProfile.displayName||currentProfile.username;
  $("profileBioInput").value=currentProfile.bio||"";
  renderProfileBannerPreview(currentProfile.bannerURL);
  $("profileColor").value=currentProfile.color1||currentProfile.color||colorOf(currentProfile);
  $("profileColor2").value=currentProfile.color2||currentProfile.color1||currentProfile.color||colorOf(currentProfile);
  $("nameFontSelect").value=currentProfile.nameFont||"default";$("decorationSelect").value=String(currentProfile.decoration||"");
  const avatar=$("profileAvatarPreview");avatar.innerHTML=currentProfile.photoURL?`<img src="${$safe(currentProfile.photoURL)}" alt="">`:(currentProfile.displayName||currentProfile.username||"♡").slice(0,1);
  updateProfileCustomizationPreview();selectedBannerFile=null;selectedAvatarFile=null;
  $("profileModal").classList.remove("hidden");
};
$("closeProfile").onclick=()=>$("profileModal").classList.add("hidden");
$("avatarFile").onchange=e=>{selectedAvatarFile=e.target.files[0];if(selectedAvatarFile){const url=URL.createObjectURL(selectedAvatarFile);$("profileAvatarPreview").innerHTML=`<img src="${url}" alt="">`}};

async function uploadAvatarToCloudinary(file){
  const formData=new FormData();formData.append("file",file);formData.append("upload_preset",CLOUDINARY_UPLOAD_PRESET);formData.append("folder","chat-assets/avatars");
  const response=await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,{method:"POST",body:formData});
  const result=await response.json();if(!response.ok)throw new Error(result?.error?.message||"فشل رفع الصورة إلى Cloudinary");
  if(!result.secure_url)throw new Error("Cloudinary لم يرجع رابط الصورة");return result.secure_url;
}

function renderProfileBannerPreview(url){
  const preview=$("profileBannerStage");if(!preview)return;
  preview.style.backgroundImage="none";preview.innerHTML="";
  if(!url){preview.innerHTML="<span>غلاف ملفك الشخصي</span>";return;}
  const img=document.createElement("img");img.className="profile-banner-preview-image";img.alt="";img.loading="eager";img.decoding="async";
  img.onerror=()=>{img.remove();if(!preview.querySelector("span")){const fallback=document.createElement("span");fallback.textContent="تعذر تحميل البنر — جرّب اختيار الصورة مرة أخرى";preview.appendChild(fallback);}};
  img.onload=()=>preview.classList.add("banner-loaded");
  preview.classList.remove("banner-loaded");img.src=String(url);preview.appendChild(img);
}

$("profileForm").onsubmit=async e=>{
  e.preventDefault();const displayName=$("displayNameInput").value.trim();if(!displayName)return;
  const saveButton=$("profileForm").querySelector('button[type="submit"]');const oldButtonText=saveButton.textContent;saveButton.disabled=true;saveButton.textContent="جاري الحفظ...";$("profileError").textContent="";
  try{
    let photoURL=currentProfile.photoURL||"",bannerURL=currentProfile.bannerURL||"";
    if(selectedAvatarFile){if(selectedAvatarFile.size>3*1024*1024)throw new Error("حجم الصورة أكبر من 3MB");if(!selectedAvatarFile.type.startsWith("image/"))throw new Error("اختاري ملف صورة صالح");photoURL=await uploadAvatarToCloudinary(selectedAvatarFile);}
    if(selectedBannerFile){if(selectedBannerFile.size>5*1024*1024||!selectedBannerFile.type.startsWith("image/"))throw new Error("البنر لازم يكون صورة أقل من 5MB");bannerURL=await uploadAvatarToCloudinary(selectedBannerFile);}
    const patch={displayName,color:$("profileColor").value,color1:$("profileColor").value,color2:$("profileColor2").value,nameFont:$("nameFontSelect").value,decoration:$("decorationSelect").value,photoURL,bannerURL,bio:$("profileBioInput").value.trim()};
    await updateDoc(doc(db,"users",currentUser.uid),patch);
    currentProfile={...currentProfile,...patch};userProfiles.set(currentUser.uid,currentProfile);renderMe();await loadContacts();
    $("profileModal").classList.add("hidden");selectedAvatarFile=null;selectedBannerFile=null;toast("اتحفظ ملفك الشخصي ♡");
  }catch(err){console.error(err);$("profileError").textContent=err.message||"تعذر حفظ الملف";}
  finally{saveButton.disabled=false;saveButton.textContent=oldButtonText;}
};

$("chatAvatar").style.cursor="pointer";$("chatName").style.cursor="pointer";
$("chatAvatar").addEventListener("click",()=>{if(!activeChat)return;if(activeChat.kind==="group")openGroupSettings();else openPublicProfile(userProfiles.get(activeChat.id)||activeChat)});
$("chatName").addEventListener("click",()=>{if(!activeChat)return;if(activeChat.kind==="group")openGroupSettings();else openPublicProfile(userProfiles.get(activeChat.id)||activeChat)});
function updateGroupSettingsPreview(){
  const p=$("groupGradientPreview");if(!p)return;
  const text=p.querySelector(".group-gradient-preview-text");if(!text)return;
  const name=$("groupNameInput")?.value.trim()||"اسم الجروب";
  const c1=$("groupNameColorInput")?.value||"#a78be8";
  const c2=$("groupNameColor2Input")?.value||"#ec65c8";
  text.innerHTML=nameMarkup(name,{color1:c1,color2:c2});
}
$("groupNameInput")?.addEventListener("input",updateGroupSettingsPreview);
["groupNameColorInput","groupNameColor2Input"].forEach(id=>$(id)?.addEventListener("input",updateGroupSettingsPreview));
$("groupPhotoInput")?.addEventListener("change",e=>{const file=e.target.files?.[0];if(file){const url=URL.createObjectURL(file);$("groupPhotoPreview").innerHTML=`<img src="${url}" alt="">`}});
$("groupBannerInput")?.addEventListener("change",e=>{const file=e.target.files?.[0];if(file){const url=URL.createObjectURL(file);const preview=$("groupBannerPreview");preview.style.backgroundImage=`url("${url}")`;preview.innerHTML=""}});
$("closePublicProfile").onclick=()=>$("publicProfileModal").classList.add("hidden");

let viewedStory=null;
async function loadMyStories(){
  const list=$("myStoriesList");if(!list||!currentUser)return;const en=localStorage.getItem("bubble-chat-language")==="en";list.innerHTML=`<small>${en?"Loading your stories...":"جاري تحميل حالاتك..."}</small>`;
  try{
    const snap=await getDocs(collection(db,"stories"));
    const stories=snap.docs.map(d=>({id:d.id,...d.data()})).filter(x=>x.uid===currentUser.uid&&Number(x.expiresAt||0)>Date.now()).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
    list.innerHTML="";if(!stories.length){list.innerHTML=`<small class="profile-hint">${en?"You don’t have any active stories yet.":"مفيش حالات نشطة عندك حاليًا."}</small>`;return;}
    stories.forEach(story=>{
      const wrap=document.createElement("div");wrap.className="my-story-item";
      const open=document.createElement("button");open.type="button";open.className="my-story-open";open.textContent=story.mediaType==="image"?(en?"📷 Photo":"📷 صورة"):story.mediaType==="video"?(en?"▶ Video":"▶ فيديو"):(story.caption||(en?"Text story":"حالة نصية")).slice(0,32);open.onclick=()=>showStory(story);
      const del=document.createElement("button");del.type="button";del.className="my-story-delete";del.textContent=en?"Delete":"حذف";del.onclick=async()=>{if(!await askBubbleConfirm(en?"Delete this story?":"تمسح الحالة دي؟",en?"Delete story":"حذف الحالة"))return;try{await deleteDoc(doc(db,"stories",story.id));toast(en?"Story deleted":"اتمسحت الحالة");loadMyStories();}catch(e){console.error(e);toast(en?"Could not delete story":"تعذر حذف الحالة")}};
      wrap.append(open,del);list.appendChild(wrap);
    });
  }catch(e){console.error(e);list.innerHTML=`<small>${en?"Could not load your stories.":"تعذر تحميل حالاتك."}</small>`;}
}

async function openPublicProfile(profile){
  if(!profile)return;const isSnowBall=profile.id==="snowball-bot",isNeru=profile.id==="neru-bot";if(isSnowBall)profile=snowballProfile();if(isNeru)profile=neruProfile();const isPermanentBot=isSnowBall||isNeru;const modal=$("publicProfileModal"),en=localStorage.getItem("bubble-chat-language")==="en";
  $("publicProfileName").textContent=profile.displayName||profile.username||(en?"User":"مستخدم");$("publicProfileName").style.cssText=isSnowBall?"color:#fff!important;-webkit-text-fill-color:#fff!important;background:none!important":nameStyle(profile);$("publicProfileDecoration").innerHTML=profile.decoration?`<img src="${decorationUrl(isSnowBall?"14":profile.decoration)}" alt="">`:"";
  $("publicProfileStatus").textContent=isPermanentBot?"متصل الآن":presenceInfo(profile).text;$("publicProfileBio").textContent=profile.bio||(en?"No bio yet.":"لا توجد نبذة تعريفية بعد.");
  const banner=$("publicProfileBanner");banner.style.height="150px";banner.style.backgroundImage=isSnowBall?'url("./snowbanner.gif")':(profile.bannerURL?`url("${profile.bannerURL.replaceAll('"','').replaceAll("\\",'')}")`:profileGradient(profile));
  const avatar=$("publicProfileAvatar");avatar.innerHTML=profile.photoURL?`<img src="${$safe(profile.photoURL)}" alt="">`:$safe((profile.displayName||profile.username||"♡").slice(0,1));avatar.style.width=avatar.style.height="104px";avatar.style.backgroundImage=avatarGradient(profile);avatar.classList.toggle('has-decoration',!!profile.decoration);
  const list=$("publicStoriesItems"),mediaSection=document.querySelector("#publicProfileMediaItems")?.closest(".public-profile-media");if(list)list.innerHTML="";if(mediaSection)mediaSection.style.display=isPermanentBot?"none":"";
  if(isPermanentBot){
    const caption=isSnowBall?"نيرو 🫶🏻":neruProfile().statusText;
    const status=document.createElement("button");status.type="button";status.className=`story-thumb snowball-permanent-status ${isNeru?"neru-permanent-status":""}`;status.textContent=caption;
    status.onclick=()=>showStory({id:isSnowBall?"snowball-permanent-status":"neru-permanent-status",uid:profile.id,displayName:profile.displayName,mediaType:"text",caption,permanent:true});
    list.append(status);modal.classList.remove("hidden");return;
  }
  list.innerHTML=`<span class="profile-hint">${en?"Loading stories...":"جاري تحميل الحالات..."}</span>`;
  const mediaHost=$("publicProfileMediaItems");if(mediaHost)mediaHost.innerHTML=`<span class="profile-hint">${en?"Loading shared media...":"جاري تحميل الميديا..."}</span>`;
  modal.classList.remove("hidden");
  loadPublicProfileMedia(profile).catch(error=>{console.warn("Profile media load failed",error);if(mediaHost)mediaHost.innerHTML=`<span class="profile-hint">${en?"Could not load media.":"تعذر تحميل الميديا."}</span>`});
  try{
    const snap=await getDocs(collection(db,"stories"));
    const stories=snap.docs.map(d=>({id:d.id,...d.data()})).filter(x=>x.uid===profile.id&&Number(x.expiresAt||0)>Date.now()).sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
    list.innerHTML="";if(!stories.length){list.innerHTML=`<span class="profile-hint">${en?"No active stories yet.":"لا توجد حالات نشطة حاليًا."}</span>`;return;}
    stories.forEach(story=>{
      const b=document.createElement("button");b.type="button";b.className="story-thumb";
      b.innerHTML=story.mediaType==="video"?`<span>${en?"▶ Video":"▶ فيديو"}</span>`:story.mediaType==="image"?`<img src="${$safe(story.mediaUrl)}" alt="${en?"Story":"حالة"}">`:`<span>${$safe((story.caption||"").slice(0,42)|| (en?"Text story":"حالة نصية"))}</span>`;
      b.onclick=()=>showStory(story);list.appendChild(b);
    });
  }catch(e){console.warn("Stories load failed",e);list.innerHTML=`<span class="profile-hint">${en?"Could not load stories.":"تعذر تحميل الحالات."}</span>`;}
}

async function loadPublicProfileMedia(profile){
  const host=$("publicProfileMediaItems");if(!host||!currentUser||!profile?.id)return;
  const en=localStorage.getItem("bubble-chat-language")==="en";
  host.style.setProperty("--media-accent",colorOf(currentProfile)||"#9b83d7");
  host.innerHTML=`<span class="profile-hint">${en?"Loading shared media...":"جاري تحميل الميديا..."}</span>`;
  const tid=threadId(currentUser.uid,profile.id);
  // Only media documents are queried; text messages are not downloaded.
  const mediaQuery=query(collection(db,"threads",tid,"messages"),where("mediaType","in",["image","video"]),orderBy("createdAt","desc"),limit(40));
  const snap=await getDocs(mediaQuery);
  const items=snap.docs.map(d=>({id:d.id,...d.data()})).filter(item=>item.mediaUrl||item.imageUrl)
    .sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
  host.innerHTML="";
  if(!items.length){host.innerHTML=`<span class="profile-hint">${en?"No shared photos or videos yet.":"مفيش صور أو فيديوهات متبادلة لسه."}</span>`;return;}
  const videos=items.filter(x=>x.mediaType==="video"), images=items.filter(x=>x.mediaType!=="video");
  const makeCard=(item)=>{
    const url=item.mediaUrl||item.imageUrl,type=item.mediaType||(item.imageUrl?"image":"image");
    const card=document.createElement("button");card.type="button";card.className="profile-media-item";
    card.setAttribute("aria-label",type==="video"?(en?"Open shared video":"فتح فيديو متبادل"):(en?"Open shared photo":"فتح صورة متبادلة"));
    if(type==="video")card.innerHTML=`<video src="${$safe(url)}" muted playsinline preload="metadata"></video><span class="profile-media-play">▶</span>`;
    else card.innerHTML=`<img src="${$safe(url)}" alt="${en?"Shared photo":"صورة متبادلة"}" loading="lazy" decoding="async">`;
    const date=item.createdAt?.toDate?.();if(date){const tag=document.createElement("small");tag.textContent=date.toLocaleDateString(en?"en-US":"ar-EG",{day:"numeric",month:"short"});card.appendChild(tag);}
    card.onclick=()=>type==="video"?openSharedVideo(item):openImageLightbox(url);
    return card;
  };
  // Preserve the actual newest-first order, regardless of media type.
  items.slice(0,2).forEach(item=>host.appendChild(makeCard(item)));
  if(items.length>2){
    const more=document.createElement("button");more.type="button";more.className="profile-media-more";
    more.innerHTML=`<span class="profile-media-more-arrow">↗</span><b>+${items.length-2}</b><small>${en?"View all":"عرض الكل"}</small>`;
    more.setAttribute("aria-label",en?"Open all shared media":"فتح كل الميديا المتبادلة");
    more.onclick=()=>openSharedMediaSheet(items,en);host.appendChild(more);
  }

  const note=document.createElement("small");note.className="profile-media-note";note.textContent=en?`${images.length} photos · ${videos.length} videos`:`${images.length} صور · ${videos.length} فيديو`;host.appendChild(note);
}

function openSharedVideo(item){
  const url=item.mediaUrl||item.imageUrl;const viewer=document.createElement("div");viewer.className="shared-media-viewer";
  viewer.innerHTML=`<button class="shared-media-close" aria-label="إغلاق">×</button><video src="${$safe(url)}" controls autoplay playsinline></video>`;
  viewer.addEventListener("click",e=>{if(e.target===viewer||e.target.closest(".shared-media-close")){viewer.querySelector("video")?.pause();viewer.remove();}});
  document.body.appendChild(viewer);
}
function openSharedMediaSheet(items,en){
  const overlay=document.createElement("div");overlay.className="shared-media-sheet ios-media-fullscreen";overlay.style.setProperty("--media-accent",document.querySelector("#publicProfileMediaItems")?.style.getPropertyValue("--media-accent")||colorOf(currentProfile)||"var(--theme-color,#9b83d7)");overlay.setAttribute("role","dialog");overlay.setAttribute("aria-modal","true");
  const photos=items.filter(item=>item.mediaType!=="video"),videos=items.filter(item=>item.mediaType==="video");
  overlay.innerHTML=`<section class="shared-media-sheet-card"><header class="ios-media-header"><button class="shared-media-sheet-close" aria-label="${en?"Back":"رجوع"}"><span aria-hidden="true">‹</span></button><div><small>BUBBLE CHAT</small><h3>${en?"Shared media":"الميديا بينكم"}</h3></div><span class="ios-media-header-spacer"></span></header><div class="ios-media-columns"><section class="ios-media-column"><h4><span>▧</span>${en?"Photos":"الصور"}<small>${photos.length}</small></h4><div class="ios-media-grid"></div></section><section class="ios-media-column"><h4><span>▶</span>${en?"Videos":"الفيديوهات"}<small>${videos.length}</small></h4><div class="ios-media-grid"></div></section></div></section>`;
  const columns=overlay.querySelectorAll(".ios-media-grid");
  [[photos,columns[0],false],[videos,columns[1],true]].forEach(([group,grid,isVideo])=>{
    if(!group.length){grid.innerHTML=`<div class="ios-media-empty">${en?"Nothing here yet":"مفيش محتوى هنا لسه"}</div>`;return;}
    group.forEach((item,index)=>{
      const url=item.mediaUrl||item.imageUrl,cell=document.createElement("button");cell.type="button";cell.className="ios-media-cell";
      cell.innerHTML=isVideo?`<video src="${$safe(url)}#t=0.1" muted playsinline preload="metadata"></video><span class="ios-media-video-mark">▶</span>`:`<img src="${$safe(url)}" loading="lazy" decoding="async" alt="">`;
      const date=item.createdAt?.toDate?.();if(date){const stamp=document.createElement("small");stamp.textContent=date.toLocaleDateString(en?"en-US":"ar-EG",{day:"numeric",month:"short"});cell.appendChild(stamp);}
      cell.setAttribute("aria-label",`${isVideo?(en?"Video":"فيديو"):(en?"Photo":"صورة")} ${index+1}`);
      cell.onclick=()=>{overlay.remove();isVideo?openSharedVideo(item):openImageLightbox(url);};grid.appendChild(cell);
    });
  });
  const close=()=>overlay.remove();overlay.querySelector(".shared-media-sheet-close").onclick=close;
  overlay.addEventListener("click",e=>{if(e.target===overlay)close();});
  const onKey=e=>{if(e.key==="Escape"){close();document.removeEventListener("keydown",onKey);}};document.addEventListener("keydown",onKey);
  document.body.appendChild(overlay);
}

function showStory(story){
  viewedStory=story;const isSnowBall=story.uid==="snowball-bot",isNeru=story.uid==="neru-bot",isPermanentBot=isSnowBall||isNeru;
  $("deleteViewedStory").classList.toggle("hidden",story.uid!==currentUser.uid||isPermanentBot);
  const holder=$("storyViewerMedia");holder.innerHTML=story.mediaType==="video"?`<video src="${$safe(story.mediaUrl)}" controls autoplay playsinline></video>`:story.mediaType==="image"?`<img src="${$safe(story.mediaUrl)}" alt="الحالة">`:`<div class="story-text-card">${$safe(story.caption||"")}</div>`;
  $("storyViewerCaption").textContent=story.mediaType==="text"?"":(story.caption||"");
  let reply=$("storyPrivateReply");
  if(!reply){
    reply=document.createElement("form");reply.id="storyPrivateReply";reply.className="story-private-reply";
    reply.innerHTML='<input id="storyReplyInput" maxlength="1000" placeholder="أرسل شيئًا..."><button type="submit">إرسال</button>';
    $("storyViewer").querySelector(".story-viewer-card").appendChild(reply);
    reply.addEventListener("submit",sendStoryPrivateReply);
  }
  reply.classList.toggle("hidden",story.uid===currentUser.uid&&!isPermanentBot);$("storyReplyInput").value="";
  if(isSnowBall||isNeru){reply.classList.remove("hidden");const input=$("storyReplyInput");if(input)input.placeholder=isNeru?"ردّي على حالة Neru...":"علّقي على حالة SnowBall...";}
  const viewer=$("storyViewer");
  if(viewer.parentElement!==document.body)document.body.appendChild(viewer);
  viewer.classList.remove("hidden");viewer.style.zIndex="2147483000";viewer.style.position="fixed";viewer.style.inset="0";
}

async function sendStoryPrivateReply(event){
  event.preventDefault();if(!viewedStory||(!viewedStory.permanent&&viewedStory.uid===currentUser.uid))return;
  const input=$("storyReplyInput"),text=input.value.trim();if(!text)return;
  try{
    if(viewedStory.uid==="snowball-bot"){
      const tid=GROUP_ID,threadRef=doc(db,"threads",tid);
      const groupSnap=await getDoc(threadRef);
      if(!groupSnap.exists())throw new Error("الجروب غير متاح حاليًا");
      const groupData=groupSnap.data()||{};
      if(!(groupData.participants||[]).includes(currentUser.uid))throw new Error("لازم تكوني عضوة في الجروب عشان تردّي على الحالة");
      const sent=await addDoc(collection(db,"threads",tid,"messages"),{text,senderId:currentUser.uid,senderName:currentProfile.displayName||currentProfile.username,senderColor:colorOf(currentProfile),senderPhotoURL:currentProfile.photoURL||"",deliveredBy:[],readBy:[],createdAt:serverTimestamp(),storyReply:{storyId:viewedStory.id,caption:viewedStory.caption||"نيرو 🫶🏻",mediaType:"text"}});
      await updateDoc(threadRef,{updatedAt:serverTimestamp()});
      const token=await currentUser.getIdToken();
      const response=await fetch(NOTIFICATION_WORKER_URL,{method:"POST",headers:{"Authorization":`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({action:"snowballStoryReply",threadId:tid,text,storyId:viewedStory.id,messageId:sent.id,storyCaption:viewedStory.caption||"نيرو 🫶🏻"})});
      const data=await response.json().catch(()=>({}));if(!response.ok||!data.ok)throw new Error(data.error||"تعذر رد SnowBall");
      input.value="";notifyRecipients(tid,sent.id);toast("SnowBall ردّت عليكِ في الجروب 🎀");return;
    }
    if(viewedStory.uid==="neru-bot"){
      const tid=GROUP_ID,threadRef=doc(db,"threads",tid);
      const groupSnap=await getDoc(threadRef);if(!groupSnap.exists())throw new Error("الجروب غير متاح حاليًا");
      const groupData=groupSnap.data()||{};if(!(groupData.participants||[]).includes(currentUser.uid))throw new Error("لازم تكوني عضوة في الجروب عشان تردّي على الحالة");
      const caption=viewedStory.caption||neruProfile().statusText;
      const sent=await addDoc(collection(db,"threads",tid,"messages"),{text,senderId:currentUser.uid,senderName:currentProfile.displayName||currentProfile.username,senderColor:colorOf(currentProfile),senderPhotoURL:currentProfile.photoURL||"",deliveredBy:[],readBy:[],createdAt:serverTimestamp(),storyReply:{storyId:viewedStory.id,caption,mediaType:"text"}});
      await updateDoc(threadRef,{updatedAt:serverTimestamp()});
      const token=await currentUser.getIdToken();
      const response=await fetch(NERU_WORKER_URL,{method:"POST",headers:{"Authorization":`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({action:"neruStoryReply",threadId:tid,text,storyId:viewedStory.id,messageId:sent.id,storyCaption:caption})});
      const data=await response.json().catch(()=>({}));if(!response.ok||!data.ok)throw new Error(data.error||"تعذر رد Neru");
      input.value="";notifyRecipients(tid,sent.id);toast("Neru ردّت على تعليقك 🖤");return;
    }
    let owner=userProfiles.get(viewedStory.uid);
    if(!owner){const ownerSnap=await getDoc(doc(db,"users",viewedStory.uid));if(ownerSnap.exists()){owner={id:viewedStory.uid,...ownerSnap.data()};userProfiles.set(viewedStory.uid,owner);}}
    if(!owner)throw new Error("تعذر العثور على صاحب الحالة");
    const tid=threadId(currentUser.uid,viewedStory.uid);const threadRef=doc(db,"threads",tid);
    await setDoc(threadRef,{kind:"direct",participants:[currentUser.uid,viewedStory.uid].sort(),participantNames:[currentProfile.username,owner.username],createdAt:serverTimestamp(),updatedAt:serverTimestamp()},{merge:true});
    const sent=await addDoc(collection(db,"threads",tid,"messages"),{text,senderId:currentUser.uid,senderName:currentProfile.displayName||currentProfile.username,senderColor:colorOf(currentProfile),senderPhotoURL:currentProfile.photoURL||"",deliveredBy:[],readBy:[],createdAt:serverTimestamp(),storyReply:{storyId:viewedStory.id,caption:viewedStory.caption||"",mediaType:viewedStory.mediaType||"text"}});
    await updateDoc(threadRef,{updatedAt:serverTimestamp()});notifyRecipients(tid,sent.id);input.value="";toast("اترسل تعليقك في الخاص لصاحب الحالة ♡");
  }catch(error){console.error(error);toast("تعذر إرسال التعليق")}
}

$("closeStoryViewer").onclick=()=>{$("storyViewerMedia").innerHTML="";$("storyViewer").classList.add("hidden");viewedStory=null;};
$("deleteViewedStory").onclick=async()=>{
  if(!viewedStory||viewedStory.uid!==currentUser.uid)return;if(!await askBubbleConfirm("متأكد إنك عايز تمسح الحالة؟","حذف الحالة"))return;
  try{await deleteDoc(doc(db,"stories",viewedStory.id));$("storyViewer").classList.add("hidden");$("storyViewerMedia").innerHTML="";viewedStory=null;toast("تم حذف الحالة");loadMyStories();}catch(e){console.error(e);toast(en?"Could not delete story":"تعذر حذف الحالة")}
};

let cropSource=null,cropScale=1,cropX=0,cropY=0,cropDrag=null,cropBaseW=0,cropBaseH=0;
function layoutBannerCrop(){if(!cropSource)return;const box=$("bannerCropViewport"),img=$("bannerCropImage"),w=box.clientWidth,h=box.clientHeight;const fit=Math.max(w/cropSource.width,h/cropSource.height);cropBaseW=cropSource.width*fit;cropBaseH=cropSource.height*fit;cropScale=Number($("bannerCropZoom").value)||1;cropX=0;cropY=0;drawBannerCrop();}
function drawBannerCrop(){const img=$("bannerCropImage"),box=$("bannerCropViewport");if(!img||!box)return;const w=cropBaseW*cropScale,h=cropBaseH*cropScale;const maxX=Math.max(0,(w-box.clientWidth)/2),maxY=Math.max(0,(h-box.clientHeight)/2);cropX=Math.max(-maxX,Math.min(maxX,cropX));cropY=Math.max(-maxY,Math.min(maxY,cropY));img.style.width=`${w}px`;img.style.height=`${h}px`;img.style.left=`50%`;img.style.top=`50%`;img.style.transform=`translate(calc(-50% + ${cropX}px),calc(-50% + ${cropY}px))`;}
function openBannerCrop(file){if(!file||!file.type.startsWith('image/'))return toast('اختار صورة صالحة للبنر');const url=URL.createObjectURL(file),img=new Image();img.onload=()=>{cropSource=img;$("bannerCropImage").src=url;$("bannerCropZoom").value='1';$("bannerCropModal").classList.remove('hidden');requestAnimationFrame(layoutBannerCrop)};img.onerror=()=>{URL.revokeObjectURL(url);toast('تعذر فتح الصورة')};img.src=url;}
function closeBannerCrop(){ $("bannerCropModal").classList.add('hidden');if(cropSource?.src?.startsWith('blob:'))URL.revokeObjectURL(cropSource.src);cropSource=null;$("bannerFile").value=''; }
$("bannerFile").onchange=e=>{const file=e.target.files?.[0];if(file)openBannerCrop(file)};
$("bannerCropZoom").addEventListener('input',()=>{const old=cropScale;cropScale=Number($("bannerCropZoom").value)||1;if(old) {cropX*=cropScale/old;cropY*=cropScale/old}drawBannerCrop()});
$("bannerCropViewport").addEventListener('pointerdown',e=>{if(!cropSource)return;cropDrag={x:e.clientX,y:e.clientY,ox:cropX,oy:cropY};e.currentTarget.setPointerCapture(e.pointerId)});
$("bannerCropViewport").addEventListener('pointermove',e=>{if(!cropDrag)return;cropX=cropDrag.ox+(e.clientX-cropDrag.x);cropY=cropDrag.oy+(e.clientY-cropDrag.y);drawBannerCrop()});
["pointerup","pointercancel","lostpointercapture"].forEach(n=>$("bannerCropViewport").addEventListener(n,()=>cropDrag=null));
["cancelBannerCrop","cancelBannerCrop2"].forEach(id=>$(id).addEventListener('click',closeBannerCrop));
$("confirmBannerCrop").addEventListener('click',()=>{if(!cropSource)return;const box=$("bannerCropViewport"),out=document.createElement('canvas'),ctx=out.getContext('2d'),vw=box.clientWidth,vh=box.clientHeight;out.width=1500;out.height=500;const scale=cropBaseW*cropScale/vw,sourcePerScreen=cropSource.width/(cropBaseW*cropScale);const sw=vw*sourcePerScreen,sh=vh*sourcePerScreen,sx=(cropSource.width-sw)/2-cropX*sourcePerScreen,sy=(cropSource.height-sh)/2-cropY*sourcePerScreen;ctx.drawImage(cropSource,Math.max(0,sx),Math.max(0,sy),Math.min(sw,cropSource.width),Math.min(sh,cropSource.height),0,0,out.width,out.height);out.toBlob(blob=>{if(!blob)return toast('تعذر تجهيز صورة البنر');selectedBannerFile=new File([blob],'bubble-banner.jpg',{type:'image/jpeg'});renderProfileBannerPreview(URL.createObjectURL(selectedBannerFile));$("bannerCropModal").classList.add('hidden');if(cropSource?.src?.startsWith('blob:'))URL.revokeObjectURL(cropSource.src);cropSource=null;toast('تم تحديد صورة البنر ♡')},'image/jpeg',.9)});
window.addEventListener('resize',()=>{if(cropSource&&!$("bannerCropModal").classList.contains('hidden'))layoutBannerCrop()});

$("addStoryBtn").onclick=()=>$("storyCompose").classList.toggle("hidden");
document.querySelectorAll("[data-story-type]").forEach(button=>button.addEventListener("click",()=>{const type=button.dataset.storyType;$("storyFile").value="";if(type==="text"){ $("storyFileName").textContent="حالة نصية";$("storyCaptionInput").focus();return;}$("storyFile").accept=type==="image"?"image/*":"video/*";$("storyFile").click();}));
$("storyFile").onchange=e=>{const f=e.target.files?.[0];$("storyFileName").textContent=f?f.name:"لم يتم اختيار ملف";};

$("publishStoryBtn").onclick=async()=>{
 const file=$("storyFile").files?.[0]||null,caption=$("storyCaptionInput").value.trim();
 if(!file&&!caption)return toast("اكتب نص الحالة أو اختار صورة / فيديو");
 const button=$("publishStoryBtn");button.disabled=true;button.textContent="جاري النشر...";
 try{
  let mediaUrl="",mediaType="text";
  if(file){const isVideo=file.type.startsWith("video/");if(!file.type.startsWith("image/")&&!isVideo)throw new Error("اختار صورة أو فيديو صالح");if(file.size>(isVideo?25:8)*1024*1024)throw new Error("حجم الملف أكبر من المسموح");if(isVideo&&await getVideoDuration(file)>30)throw new Error("مدة الفيديو لازم تكون 30 ثانية أو أقل");mediaUrl=await uploadStoryToCloudinary(file,isVideo);mediaType=isVideo?"video":"image";}
  await addDoc(collection(db,"stories"),{uid:currentUser.uid,displayName:currentProfile.displayName||currentProfile.username,mediaUrl,mediaType,caption,createdAt:serverTimestamp(),expiresAt:Date.now()+24*60*60*1000});
  toast("تم نشر حالتك بنجاح ♡");loadMyStories();loadFriendsStories();$("storyCaptionInput").value="";$("storyFile").value="";$("storyFileName").textContent="لم يتم اختيار ملف";
 }catch(err){console.error(err);toast(err.message||"تعذر نشر الحالة");}finally{button.disabled=false;button.textContent="نشر الحالة";}
};

function getVideoDuration(file){return new Promise((resolve,reject)=>{const video=document.createElement("video"),url=URL.createObjectURL(file);video.preload="metadata";video.onloadedmetadata=()=>{const duration=video.duration;URL.revokeObjectURL(url);resolve(duration);};video.onerror=()=>{URL.revokeObjectURL(url);reject(new Error("تعذر قراءة مدة الفيديو"));};video.src=url;});}
async function uploadStoryToCloudinary(file,isVideo){const fd=new FormData();fd.append("file",file);fd.append("upload_preset",CLOUDINARY_UPLOAD_PRESET);fd.append("folder","chat-assets/stories");const endpoint=isVideo?"video":"image";const response=await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${endpoint}/upload`,{method:"POST",body:fd});const data=await response.json();if(!response.ok||!data.secure_url)throw new Error(data?.error?.message||"فشل رفع الحالة");return data.secure_url;}

// Reply preview is opt-in: never show an empty banner on initial render.
const initialReplyPreview = document.getElementById("replyPreview");
if (initialReplyPreview) initialReplyPreview.classList.add("hidden");

const THEME_KEY = "bubble-chat-theme";
function applyTheme(mode){
  document.documentElement.classList.add("theme-switching");
  document.body.classList.toggle("dark-mode", mode === "dark" || mode === "amoled");
  document.body.classList.toggle("amoled-mode", mode === "amoled");
  const toggle = $("themeToggle");
  const labels={light:"🌙 الوضع الليلي",dark:"⚫ الوضع الأسود",amoled:"☀️ الوضع الفاتح"};
  if(toggle){toggle.textContent=labels[mode]||labels.light;toggle.title="تغيير المظهر";toggle.setAttribute("aria-label",toggle.title);}
  const themeColor=mode==="amoled"?"#000000":mode==="dark"?"#11121a":"#f7f5ff";
  const meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.content=themeColor;
  // Keep modal entrance animations intact: cancelling every animation here
  // briefly removes the settings card's visible animation state in WebView.
  requestAnimationFrame(()=>requestAnimationFrame(()=>document.documentElement.classList.remove("theme-switching")));

  // Sync Android's bottom navigation bar with the active Bubble Chat theme.
  // This remains harmless in ordinary browsers where BubbleNative is unavailable.
  try {
    if (window.BubbleNative && typeof window.BubbleNative.setNavigationBar === "function") {
      window.BubbleNative.setNavigationBar(themeColor, mode === "light");
    }
  } catch (error) {
    console.warn("Native navigation bar sync unavailable:", error);
  }
}
applyTheme(localStorage.getItem(THEME_KEY)||"light");
$("themeToggle")?.addEventListener("click",()=>{
  const current=localStorage.getItem(THEME_KEY)||"light";
  const next=current==="light"?"dark":current==="dark"?"amoled":"light";
  localStorage.setItem(THEME_KEY,next);applyTheme(next);
});

// إعدادات موحدة: الوضع الليلي، الإشعارات، الدعم، وتسجيل الخروج.
// عارض الصور داخل الموقع بدل فتح تبويب خارجي.
let lightboxScale=1,lightboxX=0,lightboxY=0,lightboxPointers=new Map(),lightboxGesture=null;
function paintLightbox(){const image=$("lightboxImage");if(!image)return;image.style.transform=`translate3d(${lightboxX}px,${lightboxY}px,0) scale(${lightboxScale})`;image.classList.toggle("is-zoomed",lightboxScale>1.02);}
function resetLightboxZoom(){lightboxScale=1;lightboxX=0;lightboxY=0;lightboxPointers.clear();lightboxGesture=null;paintLightbox();}
let lightboxList=[],lightboxIndex=0;
function paintLightboxNav(){const many=lightboxList.length>1;$("lightboxPrev")?.classList.toggle("hidden",!many||lightboxIndex<=0);$("lightboxNext")?.classList.toggle("hidden",!many||lightboxIndex>=lightboxList.length-1);const c=$("lightboxCounter");if(c){c.classList.toggle("hidden",!many);c.textContent=`${lightboxIndex+1} / ${lightboxList.length}`;}}
function showLightboxAt(index){const url=lightboxList[index];if(!url)return;lightboxIndex=index;resetLightboxZoom();const image=$("lightboxImage"),card=document.querySelector(".image-lightbox-card");image.onload=()=>{card?.classList.toggle("is-portrait",image.naturalHeight>image.naturalWidth*1.15);};image.src=url;$("downloadLightboxImage").href=url.includes("res.cloudinary.com")?url.replace("/upload/","/upload/fl_attachment/"):url;[index-1,index+1].forEach(n=>{if(lightboxList[n]){const pre=new Image();pre.decoding="async";pre.src=lightboxList[n];}});paintLightboxNav();}
function stepLightbox(delta){const next=lightboxIndex+delta;if(next<0||next>=lightboxList.length)return;showLightboxAt(next);}
function openImageLightbox(url,list,index){if(!url)return;lightboxList=Array.isArray(list)&&list.length?list.slice():[url];const start=Number.isInteger(index)&&index>=0&&index<lightboxList.length?index:Math.max(0,lightboxList.indexOf(url));$("imageLightbox").classList.remove("hidden");showLightboxAt(start);}
function closeImageLightbox(){$("imageLightbox").classList.add("hidden");$("lightboxImage").removeAttribute("src");lightboxList=[];lightboxIndex=0;paintLightboxNav();resetLightboxZoom();}
$("lightboxPrev")?.addEventListener("click",()=>stepLightbox(-1));
$("lightboxNext")?.addEventListener("click",()=>stepLightbox(1));
document.addEventListener("keydown",e=>{const modal=$("imageLightbox");if(!modal||modal.classList.contains("hidden"))return;if(e.key==="Escape")closeImageLightbox();else if(e.key==="ArrowLeft")stepLightbox(1);else if(e.key==="ArrowRight")stepLightbox(-1);});
(()=>{const image=$("lightboxImage");if(!image)return;let start=null;image.addEventListener("pointerdown",e=>{start=lightboxPointers.size<=1?{x:e.clientX,y:e.clientY}:null;});image.addEventListener("pointermove",()=>{if(lightboxPointers.size>1)start=null;});image.addEventListener("pointerup",e=>{if(!start)return;const dx=e.clientX-start.x,dy=e.clientY-start.y;start=null;if(lightboxScale>1.02||lightboxList.length<2)return;if(Math.abs(dx)>60&&Math.abs(dx)>Math.abs(dy)*1.5)stepLightbox(dx<0?1:-1);});image.addEventListener("pointercancel",()=>{start=null;});})();
$("closeImageLightbox")?.addEventListener("click",closeImageLightbox);
$("imageLightbox")?.addEventListener("click",e=>{if(e.target===$("imageLightbox"))closeImageLightbox()});
(()=>{
 const image=$("lightboxImage"),frame=document.querySelector(".image-lightbox-card");if(!image||!frame)return;
 const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
 const clampPan=()=>{const maxX=Math.max(0,(image.clientWidth*lightboxScale-frame.clientWidth)/2),maxY=Math.max(0,(image.clientHeight*lightboxScale-frame.clientHeight)/2);lightboxX=clamp(lightboxX,-maxX,maxX);lightboxY=clamp(lightboxY,-maxY,maxY);};
 const zoomAt=(nextScale)=>{lightboxScale=clamp(nextScale,1,4);if(lightboxScale===1){lightboxX=0;lightboxY=0;}clampPan();paintLightbox();};
 image.addEventListener("dblclick",e=>{e.preventDefault();zoomAt(lightboxScale>1.05?1:2);});
 image.addEventListener("wheel",e=>{e.preventDefault();zoomAt(lightboxScale*(e.deltaY<0?1.12:.89));},{passive:false});
 const distance=points=>Math.hypot(points[0].x-points[1].x,points[0].y-points[1].y);
 const midpoint=points=>({x:(points[0].x+points[1].x)/2,y:(points[0].y+points[1].y)/2});
 image.addEventListener("pointerdown",e=>{
  if(e.pointerType==="mouse"&&e.button!==0)return;
  image.setPointerCapture?.(e.pointerId);lightboxPointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(lightboxPointers.size===2){const pts=[...lightboxPointers.values()];lightboxGesture={kind:"pinch",distance:distance(pts),scale:lightboxScale,mid:midpoint(pts),x:lightboxX,y:lightboxY};}
  else lightboxGesture={kind:"pan",x:e.clientX,y:e.clientY,tx:lightboxX,ty:lightboxY};
 });
 image.addEventListener("pointermove",e=>{
  if(!lightboxPointers.has(e.pointerId))return;lightboxPointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(lightboxPointers.size===2){const pts=[...lightboxPointers.values()],mid=midpoint(pts);if(!lightboxGesture||lightboxGesture.kind!=="pinch")lightboxGesture={kind:"pinch",distance:distance(pts),scale:lightboxScale,mid,x:lightboxX,y:lightboxY};
   lightboxScale=clamp(lightboxGesture.scale*(distance(pts)/Math.max(1,lightboxGesture.distance)),1,4);lightboxX=lightboxGesture.x+(mid.x-lightboxGesture.mid.x);lightboxY=lightboxGesture.y+(mid.y-lightboxGesture.mid.y);if(lightboxScale===1){lightboxX=0;lightboxY=0;}clampPan();paintLightbox();
  }else if(lightboxScale>1.02&&lightboxGesture?.kind==="pan"){
   lightboxX=lightboxGesture.tx+(e.clientX-lightboxGesture.x);lightboxY=lightboxGesture.ty+(e.clientY-lightboxGesture.y);clampPan();paintLightbox();
  }
 });
 const end=e=>{lightboxPointers.delete(e.pointerId);if(lightboxPointers.size===1){const [point]=lightboxPointers.values();lightboxGesture={kind:"pan",x:point.x,y:point.y,tx:lightboxX,ty:lightboxY};}else if(!lightboxPointers.size)lightboxGesture=null;};
 image.addEventListener("pointerup",end);image.addEventListener("pointercancel",end);image.addEventListener("lostpointercapture",end);
})();

// تبديل نصوص الواجهة فقط؛ يظل اتجاه التطبيق RTL كما هو حتى في الإنجليزية.
const uiTranslations={
 'settingsTitle':['الإعدادات ⚙','Settings ⚙'],'night':['🌙 الوضع الليلي','🌙 Dark mode'],'notifications':['🔔 تفعيل الإشعارات','🔔 Enable notifications'],'logout':['↪ تسجيل الخروج','↪ Log out'],'language':['🌐 English','🌐 العربية'],
 'conversations':['المحادثات','Chats'],'usernameLabel':['اسم المستخدم','Username'],'passwordLabel':['كلمة المرور','Password'],'login':['تسجيل الدخول','Log in'],'sidebarHide':['إخفاء الشريط الجانبي','Hide sidebar'],'sidebarShow':['إظهار الشريط الجانبي','Show sidebar'],'newMessages':['رسائل جديدة','New messages'],'chatSearch':['بحث في المحادثة','Search chat'],'pinnedMessages':['الرسائل المثبتة','Pinned messages'],'profileEdit':['تعديل الملف الشخصي ✎','Edit profile ✎'],'welcome':['أهلًا بيكم في بابل شات ♡','Welcome to Bubble Chat ♡'],'sendImage':['إرسال وسائط','Send media'],'sticker':['الملصقات','Stickers'],'messagePlaceholder':['اكتب رسالة...','Write a message...'],'settingsAria':['الإعدادات','Settings']
};
function setUiLanguage(lang){const en=lang==='en';document.documentElement.lang=en?'en':'ar';document.documentElement.dir='rtl';document.querySelectorAll('#storiesHubModal [data-ar][data-en]').forEach(n=>n.textContent=n.getAttribute(en?'data-en':'data-ar'));const storyCompose=$('storyCompose');if(storyCompose){const types=[['text','حالة نصية','Text story'],['image','صورة','Photo'],['video','فيديو','Video']];types.forEach(([type,ar,enText])=>{const b=storyCompose.querySelector(`[data-story-type="${type}"]`);if(b)b.textContent=en?enText:ar;});const pub=$('publishStoryBtn');if(pub)pub.textContent=en?'Publish story':'نشر الحالة';const file=$('storyFileName');if(file&&!$('storyFile').files.length)file.textContent=en?'No file selected':'لم يتم اختيار ملف';}document.querySelectorAll('[data-ar][data-en]').forEach(node=>node.textContent=node.getAttribute(en?'data-en':'data-ar'));
 const set=(selector,key,attr)=>{const el=document.querySelector(selector);if(el){const pair=uiTranslations[key];if(pair){if(attr)el.setAttribute(attr,pair[en?1:0]);else el.textContent=pair[en?1:0];}}};
 set('#settingsModal h2','settingsTitle');set('#settingsToggle','settingsTitle');set('#themeToggle','night');set('#enableNotificationsBtn','notifications');set('#logoutBtn','logout');set('#languageToggle','language');const sectionLabel=document.querySelector('.section-label');if(sectionLabel?.firstChild)sectionLabel.firstChild.nodeValue=uiTranslations.conversations[en?1:0]+' '; set('.me-card small','profileEdit');set('.side-header small','welcome');set('label[for=username]','usernameLabel');set('label[for=password]','passwordLabel');set('#sidebarToggle','sidebarHide','title');set('#sidebarToggle','sidebarHide','aria-label');set('#sidebarDockToggle','sidebarShow','title');set('#sidebarDockToggle','sidebarShow','aria-label');set('#stickerBtn','sticker','title');set('#messageInput','messagePlaceholder','placeholder');
 const labels=[['.empty-state h2','أهلًا بيكم في Bubble Chat','Welcome to Bubble Chat'],['#chatSearchInput','بحث في الرسائل','Search messages','placeholder'],['#supportMessage','اكتب رسالتك بالتفصيل...','Describe your message...','placeholder'],['#supportReplyInput','اكتب ردك...','Write a reply...','placeholder'],['#profileBioInput','اكتب نبذة بسيطة عنك...','Write a short bio...','placeholder'],['#displayNameInput','الاسم الظاهر','Display name','aria-label'],['#username','اكتب اسم المستخدم','Enter username','placeholder'],['#password','كلمة المرور','Password','aria-label'],['#messageInput','اكتب رسالة...','Write a message...','placeholder']];
 labels.forEach(([selector,ar,enText,attr])=>{const node=document.querySelector(selector);if(node){const value=en?enText:ar;if(attr)node.setAttribute(attr,value);else if(node.matches('input,textarea'))node.placeholder=value;else node.textContent=value;}});
 const setLeading=(selector,value)=>{const node=document.querySelector(selector);if(!node)return;const textNode=[...node.childNodes].find(n=>n.nodeType===Node.TEXT_NODE&&n.nodeValue.trim());if(textNode)textNode.nodeValue=' '+value+' ';};
 setLeading('#loginBtn',en?'Log in':'تسجيل الدخول');setLeading('#chatSearchToggle',en?'Search chat':'بحث في المحادثة');setLeading('#pinnedToggle',en?'Pinned messages':'الرسائل المثبتة');setLeading('#collapsedUnreadIndicator',en?'New messages':'رسائل جديدة');set('#settingsToggle','settingsTitle','title');
 const leadTranslations=[['#groupSettingsModal h2','تفاصيل الجروب','Group details'],['#groupBannerPreview span','غلاف الجروب','Group cover'],['.group-name-field','اسم الجروب','Group name'],['.group-members-heading','الأعضاء والصلاحيات','Members & permissions'],['#saveGroupSettings','حفظ التعديلات','Save changes'],['#profileModal .profile-editor-banner span','غلاف الملف الشخصي','Profile cover'],['#profileModal .profile-editor-caption','صورتك الشخصية','Your profile photo'],['#profileModal label[for=bannerFile]','تغيير البنر','Change banner'],['#profileModal .profile-customization h3','ألوان الاسم','Name colors'],['#profileModal .dual-color-row label:first-child','اللون الأول','First color'],['#profileModal .dual-color-row label:last-child','اللون الثاني','Second color'],['#profileModal .font-picker-label:first-of-type','خط الاسم','Name font'],['#profileModal .font-picker-label:last-of-type','إطار الصورة الشخصية','Profile frame'],['#profileModal .compact-media-settings h3','الحالات','Stories'],['#storyCaptionInput','اكتب كلام الحالة...','Write your story...'],['#publishStoryBtn','نشر الحالة','Publish story'],['#profileForm > button[type=submit]','حفظ التغييرات','Save changes'],['#bannerCropModal h3','ظبّط صورة البنر','Adjust banner image'],['#bannerCropModal p','حرّك الصورة وحدد الجزء اللي تحب يظهر في البروفايل','Move the image and choose the part to show on your profile'],['.crop-zoom-label','تكبير الصورة','Zoom image'],['#cancelBannerCrop2','إلغاء','Cancel'],['#confirmBannerCrop','استخدام الصورة','Use image'],['#publicProfileModal h2','الملف الشخصي','Profile'],['#publicProfileModal .stories-strip h3','الحالة','Story'],];

 leadTranslations.forEach(([selector,ar,enText])=>setLeading(selector,en?enText:ar));
 const staticTextPairs={
  'كل':'Every','صبرٍ':'patience','جبر':'healing','اسمك':'Your name','إخفاء الشريط الجانبي':'Hide sidebar','إظهار الشريط الجانبي':'Show sidebar','إرسال':'Send','إرسال صورة':'Send image','الملصقات':'Stickers','المزيد من خيارات المحادثة':'More chat options','المزيد':'More','خيارات المحادثة':'Chat options','بحث في المحادثة':'Search chat','الرسائل المثبتة':'Pinned messages','الانتقال لآخر الشات':'Go to latest message','قائمة الملصقات':'Stickers','تفاصيل الجروب':'Group details','غلاف الجروب':'Group cover','تغيير البنر':'Change banner','تغيير صورة الجروب':'Change group photo','اسم الجروب':'Group name','الأعضاء والصلاحيات':'Members & permissions','حفظ التعديلات':'Save changes','ملفك الشخصي ✨':'Your profile ✨','غلاف الملف الشخصي':'Profile cover','تغيير الصورة':'Change photo','صورتك الشخصية':'Your profile photo','الاسم الظاهر':'Display name','نبذة تعريفية':'Bio','اكتب نبذة بسيطة عنك...':'Write a short bio...','ألوان الاسم':'Name colors','اللون الأول':'First color','اللون الثاني':'Second color','خط الاسم':'Name font','إطار الصورة الشخصية':'Profile frame','بدون إطار':'No frame','الإطار 1':'Frame 1','الإطار 2':'Frame 2','الإطار 3':'Frame 3','الإطار 4':'Frame 4','اختيار ديكوريشن الصورة':'Choose profile decoration','الحالات':'Stories','إضافة حالة':'Add story','حالة نصية':'Text story','صورة':'Photo','فيديو':'Video','اكتب كلام الحالة...':'Write your story...','لم يتم اختيار ملف':'No file selected','نشر الحالة':'Publish story','حالاتك النشطة هتظهر هنا وتقدر تفتحها أو تمسحها.':'Your active stories will appear here. You can view or delete them.','لا توجد حالة نشطة عندك بعد':'You don’t have any active stories yet.','لا توجد حالات نشطة حاليًا.':'No active stories yet.','مفيش حالات نشطة عندك حاليًا.':'You don’t have any active stories yet.','حفظ التغييرات':'Save changes','تحديد صورة البنر':'Crop banner image','ظبّط صورة البنر':'Adjust banner image','حرّك الصورة وحدد الجزء اللي تحب يظهر في البروفايل':'Move the image and choose what appears on your profile','تكبير الصورة':'Zoom image','إلغاء':'Cancel','استخدام الصورة':'Use image','الملف الشخصي':'Profile','الحالة':'Story','حذف حالتي':'Delete my story','عرض الصورة':'Image viewer','الصورة بحجم كبير':'Full-size image'
 };
 const staticRoots=['#loginView','.sidebar','.chat-header','.composer','#groupSettingsModal','#profileModal','#bannerCropModal','#publicProfileModal','#storyViewer','#settingsModal',];
 staticRoots.forEach(root=>document.querySelectorAll(root).forEach(scope=>scope.querySelectorAll('*').forEach(node=>node.childNodes.forEach(child=>{if(child.nodeType!==Node.TEXT_NODE)return;const key=child.nodeValue.trim();if(!key)return;const translated=en?staticTextPairs[key]:Object.keys(staticTextPairs).find(ar=>staticTextPairs[ar]===key);if(translated){const leading=child.nodeValue.match(/^\s*/)?.[0]||'';const trailing=child.nodeValue.match(/\s*$/)?.[0]||'';child.nodeValue=leading+(en?staticTextPairs[key]:translated)+trailing;}}))));

 const staticTranslations=[['#profileModal h2','ملفك الشخصي ✨','Your profile ✨'],['#profileModal .profile-editor-caption','صورتك الشخصية','Your profile photo'],['#profileModal .profile-customization h3','ألوان الاسم','Name colors'],['#profileModal .compact-media-settings h3','الحالات','Stories'],['#publicProfileModal .stories-strip h3','الحالة','Story'],];
 staticTranslations.forEach(([selector,ar,enText])=>{const node=document.querySelector(selector);if(node)node.textContent=en?enText:ar;});
 $("settingsToggle")?.setAttribute('aria-label',uiTranslations.settingsAria[en?1:0]);$("settingsToggle")?.setAttribute('title',uiTranslations.settingsAria[en?1:0]);$("imageLightbox")?.setAttribute('aria-label',en?'Image viewer':'عرض الصورة');$("lightboxImage")?.setAttribute('alt',en?'Full-size image':'الصورة بحجم كبير');$("closeImageLightbox")?.setAttribute('aria-label',en?'Close':'إغلاق');
 localStorage.setItem('bubble-chat-language',en?'en':'ar');$("languageToggle")?.setAttribute('aria-pressed',String(en));
 renderDecorationGallery();
}
$("languageToggle")?.addEventListener('click',()=>setUiLanguage(localStorage.getItem('bubble-chat-language')==='en'?'ar':'en'));
if(localStorage.getItem('bubble-chat-language')==='en')setUiLanguage('en');

const settingsModal=$("settingsModal");
$("settingsToggle")?.addEventListener("click",()=>{settingsModal?.classList.remove("hidden");$("settingsToggle").setAttribute("aria-expanded","true")});
function closeSettings(){settingsModal?.classList.add("hidden");$("settingsToggle")?.setAttribute("aria-expanded","false")}
$("closeSettings")?.addEventListener("click",closeSettings);
settingsModal?.addEventListener("click",e=>{if(e.target===settingsModal)closeSettings()});
$("enableNotificationsBtn")?.addEventListener("click",async()=>{
 const button=$("enableNotificationsBtn");button.disabled=true;
 try{await enablePushNotifications()}catch(error){console.error("Push notification setup failed:",error);toast(uiText("تعذر تفعيل الإشعارات حاليًا. راجع اتصالك وحاول مرة أخرى.","Could not enable notifications right now. Check your connection and try again."));}
 finally{button.disabled=false}
});
$("logoutBtn")?.addEventListener("click",async()=>{closeSettings();try{await writeMyPresence(false)}catch(e){console.warn(e)}stopPresence();await signOut(auth)});
// مرفقات المحادثات: صور وفيديوهات عبر Cloudinary.
async function uploadChatMedia(file){
 const isVideo=file?.type?.startsWith("video/");
 if(!file?.type?.startsWith("image/")&&!isVideo)throw new Error("اختار صورة أو فيديو صالح");
 if(file.size>(isVideo?100:8)*1024*1024)throw new Error(isVideo?"حجم الفيديو لازم يكون 100MB أو أقل حسب حد الرفع الحالي":"حجم الصورة لازم يكون 8MB أو أقل");
 if(isVideo&&await getVideoDuration(file)>60)throw new Error("مدة الفيديو لازم تكون 60 ثانية أو أقل");
 const fd=new FormData();fd.append("file",file);fd.append("upload_preset",CLOUDINARY_UPLOAD_PRESET);fd.append("folder","chat-assets/messages");
 const endpoint=isVideo?"video":"image";const response=await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${endpoint}/upload`,{method:"POST",body:fd});
 const data=await response.json();if(!response.ok||!data.secure_url)throw new Error(data?.error?.message||"فشل رفع الوسائط");return data.secure_url;
}
// ===== Bubble: tracked media uploads (progress / cancel / retry / light compression) =====
const chatUploadState=new WeakMap();
const chatUploadCtl={cancelled:false,xhrs:new Set(),active:false};
function chatUploadInfo(file){let st=chatUploadState.get(file);if(!st){st={status:"idle",progress:0,url:"",error:""};chatUploadState.set(file,st);}return st;}
function paintChatUploadTile(file){const host=$("chatAttachmentPreview");if(!host)return;const idx=selectedChatMediaFiles.indexOf(file);if(idx<0)return;const tile=host.querySelectorAll(".chat-attachment-tile")[idx];if(!tile)return;const st=chatUploadInfo(file);tile.dataset.upload=st.status;let badge=tile.querySelector(".chat-upload-badge");if(!badge){badge=document.createElement("div");badge.className="chat-upload-badge";badge.innerHTML='<span class="chat-upload-text"></span><i class="chat-upload-bar"><b></b></i>';tile.append(badge);}badge.querySelector(".chat-upload-text").textContent=st.status==="uploading"?`${Math.round(st.progress)}%`:st.status==="done"?"✓":st.status==="failed"?"↻ فشل":"";badge.querySelector(".chat-upload-bar b").style.width=`${st.status==="done"?100:st.progress}%`;}
function updateChatUploadControls(){const b=$("chatAttachmentPreview")?.querySelector(".chat-upload-cancel");if(b)b.classList.toggle("hidden",!chatUploadCtl.active);}
function cancelChatUploads(){chatUploadCtl.cancelled=true;[...chatUploadCtl.xhrs].forEach(x=>{try{x.abort()}catch(_){}});}
async function maybeCompressChatImage(file){try{if(!/^image\/jpeg$/i.test(file.type)||file.size<900*1024)return file;const bmp=await createImageBitmap(file);const scale=Math.min(1,2560/Math.max(bmp.width,bmp.height));if(scale===1&&file.size<2.5*1024*1024){bmp.close?.();return file;}const canvas=document.createElement("canvas");canvas.width=Math.round(bmp.width*scale);canvas.height=Math.round(bmp.height*scale);canvas.getContext("2d").drawImage(bmp,0,0,canvas.width,canvas.height);bmp.close?.();const blob=await new Promise(r=>canvas.toBlob(r,"image/jpeg",.88));canvas.width=canvas.height=0;if(!blob||blob.size>=file.size)return file;return new File([blob],file.name.replace(/\.[^.]+$/,"")+".jpg",{type:"image/jpeg",lastModified:file.lastModified});}catch(_){return file;}}
function cloudinaryXhrUpload(file,isVideo,onProgress){return new Promise((resolve,reject)=>{const fd=new FormData();fd.append("file",file);fd.append("upload_preset",CLOUDINARY_UPLOAD_PRESET);fd.append("folder","chat-assets/messages");const xhr=new XMLHttpRequest();chatUploadCtl.xhrs.add(xhr);xhr.open("POST",`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${isVideo?"video":"image"}/upload`);xhr.upload.onprogress=e=>{if(e.lengthComputable)onProgress?.(e.loaded/e.total*100);};const fail=(message,extra)=>{chatUploadCtl.xhrs.delete(xhr);const err=new Error(message);Object.assign(err,extra);reject(err);};xhr.onload=()=>{chatUploadCtl.xhrs.delete(xhr);let data={};try{data=JSON.parse(xhr.responseText||"{}")}catch(_){}if(xhr.status>=200&&xhr.status<300&&data.secure_url)resolve(data.secure_url);else fail(data?.error?.message||"فشل رفع الوسائط",{retryable:xhr.status>=500||xhr.status===0});};xhr.onerror=()=>fail("تعذر الاتصال أثناء الرفع",{retryable:true});xhr.ontimeout=()=>fail("انتهت مهلة الرفع",{retryable:true});xhr.onabort=()=>fail("تم إلغاء الرفع",{cancelled:true});xhr.send(fd);});}
async function uploadSelectedMediaBatch(files){chatUploadCtl.cancelled=false;chatUploadCtl.active=true;updateChatUploadControls();const results=new Array(files.length);let next=0,failed=0;
 const worker=async()=>{while(!chatUploadCtl.cancelled){const i=next++;if(i>=files.length)return;const file=files[i],st=chatUploadInfo(file),isVideo=file.type.startsWith("video/");
  if(st.status==="done"&&st.url){results[i]={url:st.url,type:isVideo?"video":"image",name:file.name};continue;}
  try{st.status="uploading";st.progress=0;st.error="";paintChatUploadTile(file);
   if(isVideo&&await getVideoDuration(file)>60)throw new Error("مدة الفيديو لازم تكون 60 ثانية أو أقل");
   const toSend=isVideo?file:await maybeCompressChatImage(file);let url;
   for(let attempt=0;;attempt++){try{url=await cloudinaryXhrUpload(toSend,isVideo,p=>{st.progress=p;paintChatUploadTile(file);});break;}catch(err){if(err.cancelled||!err.retryable||attempt>=1)throw err;st.progress=0;}}
   st.status="done";st.url=url;st.progress=100;paintChatUploadTile(file);results[i]={url,type:isVideo?"video":"image",name:file.name};
  }catch(err){if(err.cancelled){st.status="idle";st.progress=0;}else{st.status="failed";st.error=err.message;failed++;}paintChatUploadTile(file);}
 }};
 try{await Promise.all(Array.from({length:Math.min(3,files.length)},worker));}finally{chatUploadCtl.active=false;chatUploadCtl.xhrs.clear();updateChatUploadControls();}
 if(chatUploadCtl.cancelled){const e=new Error("تم إلغاء الرفع");e.cancelled=true;throw e;}
 if(failed)throw new Error(failed===files.length?"فشل رفع الصور. تأكد من الاتصال واضغط إرسال للمحاولة مرة أخرى":`فشل رفع ${failed} من ${files.length}. اضغط إرسال لإعادة محاولة الفاشل فقط`);
 return results;}
$("imageMessageBtn")?.addEventListener("click",()=>{$("composerMediaMenu")?.classList.add("hidden");$("composerMediaToggle")?.setAttribute("aria-expanded","false");$("imageMessageInput").click()});
function clearSelectedChatMedia(){selectedChatMediaFile=null;selectedChatMediaFiles=[];selectedChatMediaUrls.forEach(url=>URL.revokeObjectURL(url));selectedChatMediaUrls=[];selectedChatMediaUrl=null;const host=$("chatAttachmentPreview");if(host){host.classList.add("hidden");host.innerHTML="";}const input=$("imageMessageInput");if(input)input.value="";}
function showSelectedChatMedia(files){selectedChatMediaFiles=files.slice();selectedChatMediaFile=files[0]||null;selectedChatMediaUrls.forEach(url=>URL.revokeObjectURL(url));selectedChatMediaUrls=files.map(file=>URL.createObjectURL(file));selectedChatMediaUrl=selectedChatMediaUrls[0]||null;const host=$("chatAttachmentPreview");if(!host)return;host.innerHTML="";const gallery=document.createElement("div");gallery.className="chat-attachment-gallery";files.forEach((file,index)=>{const tile=document.createElement("div");tile.className="chat-attachment-tile";const media=file.type.startsWith("video/")?document.createElement("video"):document.createElement("img");media.src=selectedChatMediaUrls[index];media.className="chat-attachment-thumb";if(media.tagName==="VIDEO"){media.muted=true;media.playsInline=true;media.preload="metadata";}tile.append(media);const remove=document.createElement("button");remove.type="button";remove.className="chat-attachment-remove";remove.textContent="×";remove.setAttribute("aria-label","إزالة هذه الصورة");remove.addEventListener("click",ev=>{ev.stopPropagation();if(chatUploadCtl.active)return toast("انتظر انتهاء الرفع أو ألغِه");const next=selectedChatMediaFiles.filter((_,i)=>i!==index);if(!next.length){clearSelectedChatMedia();return;}showSelectedChatMedia(next);});tile.append(remove);if(index===0)tile.classList.add("is-active");tile.addEventListener("click",ev=>{if(ev.target===remove)return;gallery.querySelectorAll(".is-active").forEach(n=>n.classList.remove("is-active"));tile.classList.add("is-active");});gallery.append(tile);});host.append(gallery);if(!files.some(f=>f.type.startsWith("video/"))&&files.length<10){const add=document.createElement("button");add.type="button";add.className="chat-attachment-add";add.setAttribute("aria-label","إضافة صور أخرى");add.innerHTML="<b>+</b><small>إضافة</small>";add.addEventListener("click",()=>{if(chatUploadCtl.active)return toast("انتظر انتهاء الرفع أو ألغِه");$("imageMessageInput").click();});gallery.append(add);}const bar=document.createElement("div");bar.className="chat-attachment-heading";bar.innerHTML=`<span class="chat-attachment-count">${files.length}/10</span><button type="button" class="chat-upload-cancel hidden">إلغاء الرفع</button>`;bar.querySelector(".chat-upload-cancel").addEventListener("click",cancelChatUploads);host.append(bar);files.forEach(f=>{if(chatUploadInfo(f).status!=="idle")paintChatUploadTile(f);});updateChatUploadControls();host.classList.remove("hidden");}
async function addTextToSelectedPhoto(index){
  const file=selectedChatMediaFiles[index];if(!file||!file.type.startsWith("image/"))return;
  const text=await askBubbleInput("اكتب النص الذي تريد إضافته على الصورة:","","إضافة نص للصورة");if(!text?.trim())return;
  try{
    const image=await createImageBitmap(file),scale=Math.min(1,1600/Math.max(image.width,image.height));
    const canvas=document.createElement("canvas");canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
    const ctx=canvas.getContext("2d");ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const fontSize=Math.max(22,Math.round(canvas.width*.045));ctx.font=`700 ${fontSize}px Tahoma, Arial, sans-serif`;ctx.textAlign="right";ctx.textBaseline="middle";ctx.direction="rtl";
    const padding=Math.round(fontSize*.65),maxWidth=canvas.width-padding*2;const words=text.trim().split(/\s+/);const lines=[];let line="";
    for(const word of words){const test=line?line+" "+word:word;if(ctx.measureText(test).width>maxWidth&&line){lines.push(line);line=word;}else line=test;}if(line)lines.push(line);
    const lineHeight=Math.round(fontSize*1.35),bandHeight=lines.length*lineHeight+padding*2,y=canvas.height-bandHeight;
    ctx.fillStyle="rgba(0,0,0,.58)";ctx.fillRect(0,y,canvas.width,bandHeight);ctx.fillStyle="#fff";ctx.shadowColor="rgba(0,0,0,.55)";ctx.shadowBlur=3;
    lines.forEach((line,i)=>ctx.fillText(line,canvas.width-padding,y+padding+lineHeight*(i+.5),maxWidth));
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.9));if(!blob)throw new Error("تعذر تعديل الصورة");
    const edited=new File([blob],file.name.replace(/\.[^.]+$/,"")+"_edited.jpg",{type:"image/jpeg",lastModified:Date.now()});
    const next=[...selectedChatMediaFiles];next[index]=edited;showSelectedChatMedia(next);
  }catch(error){console.warn(error);toast("تعذر تعديل الصورة على هذا الجهاز");}
}
$("imageMessageInput")?.setAttribute("multiple","");
$("imageMessageInput")?.addEventListener("change",e=>{const picked=[...(e.target.files||[])];if(!picked.length)return;if(!activeChat){toast("افتح محادثة الأول");e.target.value="";return;}if(chatUploadCtl.active){toast("انتظر انتهاء الرفع أو ألغِه");e.target.value="";return;}const keyOf=f=>`${f.name}|${f.size}|${f.lastModified}`;const have=new Set(selectedChatMediaFiles.map(keyOf));const fresh=picked.filter(f=>!have.has(keyOf(f)));if(!fresh.length){toast("الصور دي مضافة بالفعل");e.target.value="";return;}const all=[...selectedChatMediaFiles,...fresh];if(all.length>10){toast("يمكنك اختيار 10 صور كحد أقصى");e.target.value="";return;}for(const file of fresh){const isVideo=file.type.startsWith("video/");if(!file.type.startsWith("image/")&&!isVideo){toast("اختار صورًا أو فيديو صالحًا");e.target.value="";return;}if(file.size>(isVideo?100:8)*1024*1024){toast(isVideo?"حجم الفيديو لازم يكون 100MB أو أقل":"حجم الصورة لازم يكون 8MB أو أقل");e.target.value="";return;}}if(all.length>1&&all.some(f=>f.type.startsWith("video/"))){toast("الفيديو يُرسل منفردًا، ويمكنك اختيار عدة صور معًا");e.target.value="";return;}showSelectedChatMedia(all);e.target.value="";$("messageInput").focus();});


const sidebarToggle = document.getElementById("sidebarToggle");
const chatLayout = document.querySelector(".chat-view");
if (sidebarToggle && chatLayout) {
  const collapsed = localStorage.getItem("bubble-chat-sidebar-collapsed") === "true";
  const dockItems = $("sidebarMiniItems");
  const syncSidebarMiniDock = () => {
    if (!dockItems) return;
    const contactsRoot = $("contacts");
    if (!contactsRoot) return;
    // Collapsed dock: show friends plus the group (never the personal "You!" chat).
    // Put the group last in DOM order so it stays at the far right of the horizontal dock.
    const contacts = [...contactsRoot.querySelectorAll(".contact")]
      .filter(contact => contact.dataset.threadId === GROUP_ID || contact.dataset.userId !== currentUser?.uid)
      .sort((a,b) => (a.dataset.threadId === GROUP_ID ? 1 : 0) - (b.dataset.threadId === GROUP_ID ? 1 : 0))
      .slice(0, 3);
    dockItems.innerHTML = "";
    contacts.forEach(contact => {
      const shortcut = document.createElement("button");
      shortcut.type = "button";
      shortcut.className = "sidebar-mini-contact";
      const name = contact.querySelector("strong")?.textContent?.trim() || "فتح المحادثة";
      const thread = contact.dataset.threadId || "";
      const unread = unreadCounts.get(thread) || 0;
      const presence = contact.querySelector(".presence-dot");
      const presenceText = presence?.title || contact.querySelector(".contact-status")?.textContent?.trim() || "جروب";
      shortcut.title = unread ? `${name} · ${unread} رسالة جديدة · ${presenceText}` : `${name} · ${presenceText}`;
      shortcut.setAttribute("aria-label", shortcut.title);
      // Build a compact, reliable avatar-only shortcut. Cloning the whole contact
      // copied hidden/layout-dependent markup and sometimes left the collapsed dock empty.
      const avatarSource = contact.querySelector(".avatar, .contact-avatar-wrap, .group-avatar, img");
      const avatarWrap = document.createElement("span");
      avatarWrap.className = "mini-avatar-wrap";
      if (avatarSource) {
        const cloned = avatarSource.cloneNode(true);
        cloned.removeAttribute?.("id");
        cloned.classList?.remove("hidden");
        cloned.style.display = "grid";
        avatarWrap.appendChild(cloned);
        const originalImg = avatarSource.matches?.("img") ? avatarSource : avatarSource.querySelector?.("img");
        const clonedImg = cloned.matches?.("img") ? cloned : cloned.querySelector?.("img");
        if (originalImg?.currentSrc || originalImg?.src) {
          const src = originalImg.currentSrc || originalImg.src;
          if (clonedImg) { clonedImg.loading = "eager"; clonedImg.src = src; }
        }
      } else {
        avatarWrap.textContent = (name || "♡").slice(0,1);
      }
      shortcut.appendChild(avatarWrap);
      if (contact.classList.contains("selected")) shortcut.classList.add("is-selected");
      if (unread > 0) {
        const unreadDot = document.createElement("span");
        unreadDot.className = "mini-message-dot";
        unreadDot.textContent = unread > 9 ? "9+" : String(unread);
        unreadDot.setAttribute("aria-label", `${unread} رسالة جديدة`);
        shortcut.appendChild(unreadDot);
        shortcut.classList.add("has-new-message");
      }
      shortcut.addEventListener("click", () => contact.click());
      dockItems.appendChild(shortcut);
    });
  };
  const contactsDockObserver = new MutationObserver(syncSidebarMiniDock);
  const contactsDockRoot = $("contacts");
  if (contactsDockRoot) contactsDockObserver.observe(contactsDockRoot, {childList:true,subtree:true,attributes:true,attributeFilter:["class"]});
  syncSidebarMiniDock();
  const applySidebarState = (isCollapsed) => {
    const messageBox=$("messages");
    const wasAtBottom=!!messageBox&&messageBox.scrollHeight-messageBox.scrollTop-messageBox.clientHeight<180;
    chatLayout.classList.toggle("sidebar-collapsed", isCollapsed);
    updateCollapsedUnreadIndicator();
    syncSidebarMiniDock();
    window.__bubbleSyncMiniDock = syncSidebarMiniDock;
    sidebarToggle.textContent = isCollapsed ? "›" : "‹";
    sidebarToggle.setAttribute("aria-expanded", String(!isCollapsed));
    sidebarToggle.setAttribute("aria-label", isCollapsed ? "إظهار الشريط الجانبي" : "إخفاء الشريط الجانبي");
    sidebarToggle.title = isCollapsed ? "إظهار الشريط الجانبي" : "إخفاء الشريط الجانبي";
    localStorage.setItem("bubble-chat-sidebar-collapsed", String(isCollapsed));
    if(wasAtBottom){requestAnimationFrame(()=>requestAnimationFrame(()=>{if(messageBox){messageBox.scrollTop=messageBox.scrollHeight;window.__bubbleKeepChatPinned?.();}}));}
  };
  applySidebarState(collapsed);
  sidebarToggle.addEventListener("click", () => {
    applySidebarState(!chatLayout.classList.contains("sidebar-collapsed"));
  });
$("collapsedUnreadIndicator")?.addEventListener("click",()=>applySidebarState(false));
  $("sidebarDockToggle")?.addEventListener("click",()=>applySidebarState(false));
}

(function setupKeyboardViewport(){
  const vv=window.visualViewport;let keepPinned=false,updateFrame=0;
  const box=$("messages");
  const pinIfNeeded=()=>{
    if(!box||!keepPinned||!activeChat)return;
    cancelAnimationFrame(updateFrame);
    updateFrame=requestAnimationFrame(()=>{box.scrollTop=box.scrollHeight;requestAnimationFrame(()=>{if(keepPinned)box.scrollTop=box.scrollHeight;});});
  };
  box?.addEventListener("scroll",()=>{keepPinned=box.scrollHeight-box.scrollTop-box.clientHeight<150;},{passive:true});
  const update=()=>{
    const keyboard=vv?Math.max(0,window.innerHeight-vv.height-vv.offsetTop):0;
    document.documentElement.style.setProperty("--keyboard-inset",keyboard+"px");
    document.body.classList.toggle("keyboard-open",keyboard>120);
    pinIfNeeded();
  };
  vv?.addEventListener("resize",update);vv?.addEventListener("scroll",update);
  window.addEventListener("resize",update,{passive:true});
  window.addEventListener("orientationchange",()=>setTimeout(update,250));
  const composer=$("messageForm");
  if(window.ResizeObserver&&composer){const observer=new ResizeObserver(()=>{if(keepPinned)pinIfNeeded();});observer.observe(composer);}
  const input=$("messageInput");
  input?.addEventListener("focus",()=>{keepPinned=!!box&&box.scrollHeight-box.scrollTop-box.clientHeight<180;setTimeout(pinIfNeeded,80);setTimeout(pinIfNeeded,240);});
  input?.addEventListener("blur",()=>{if(keepPinned){setTimeout(pinIfNeeded,100);setTimeout(pinIfNeeded,260);}});
  window.__bubbleKeepChatPinned=pinIfNeeded;
  update();
})();

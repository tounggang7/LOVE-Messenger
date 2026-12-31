(() => {
"use strict";
const VOICE_BUCKET = "voice-messages", MEDIA_BUCKET = "chat-media";
const config=window.LOVE_MESSENGER_CONFIG||{};
const db=window.supabase&&config.supabaseUrl&&config.supabasePublishableKey
 ?window.supabase.createClient(config.supabaseUrl,config.supabasePublishableKey)
 :null;
const $ = id => document.getElementById(id);
const PAGE_IDS=["homePage","chatsPage","contactsPage","profilePage","settingsPage","helpPage","legalPage"];
const SEEN_KEY="love-messenger-seen";
let currentUser=null,myProfile=null,activeConversation=null;
let messageChannel=null,readChannel=null,reactionChannel=null,recorder=null,recordingStream=null,audioChunks=[],pendingAudio=null;
let contactsCache=[],convCache=[],loadingMessages=false,refreshQueued=false,presenceChannel=null,typingChannel=null,typingTimer=null,typingHideTimer=null;
let onlineUserIds=new Set(),reactionSchemaWarningShown=false;
let savedContacts=new Set(),showArchived=false,isGroupChat=false,recoveryPending=location.hash.includes("type=recovery");
const bubbleCache=new Map(),urlCache=new Map();
const PUSH_FUNCTION="smooth-processor";
const FILE_TYPES={jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",gif:"image/gif",mp4:"video/mp4",webm:"video/webm","3gp":"video/3gpp",mov:"video/quicktime",mp3:"audio/mpeg",m4a:"audio/mp4",pdf:"application/pdf",txt:"text/plain",csv:"text/csv",zip:"application/zip",doc:"application/msword",docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",xls:"application/vnd.ms-excel",xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",ppt:"application/vnd.ms-powerpoint",pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation",odt:"application/vnd.oasis.opendocument.text"};
const REACTIONS=["❤️","😂","👍","😮","😢"];

function escapeHtml(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function cleanUsername(raw){return String(raw??"").normalize("NFKC").replace(/\p{Cf}/gu,"").trim().replace(/^@/,"");}
function notify(message,type=""){const el=$("notice"),item=document.createElement("div");item.className="status "+type;item.textContent=message;el.replaceChildren(item);setTimeout(()=>{if(el.firstChild===item)el.replaceChildren();},5000);}
function toMs(s){return Date.parse(String(s||"").replace(/(\.\d{3})\d+/,"$1"));}
function initial(name){return (String(name||"").trim().slice(0,1).toUpperCase())||"♥";}

// Présence et état de connexion
function setPresenceBadge(id,text,on){const el=$(id);if(!el)return;el.textContent=text;el.classList.toggle("on",on);}
function setConnected(on){
 const c=$("connectionState");c.textContent=on?"Connecté":"Hors ligne";c.style.color=on?"var(--green-dark)":"var(--muted)";
 setPresenceBadge("homePresence",on?"● En ligne":"● Hors ligne",on);
 setPresenceBadge("profileStatus",on?"● En ligne":"● Hors ligne",on);
}
function showPage(page){
 PAGE_IDS.forEach(id=>$(id).classList.toggle("hidden",id!==page));
 $("chatPanel").classList.add("hidden");
 $("bottomNav").classList.remove("hidden");
 document.querySelectorAll(".navbtn").forEach(b=>b.classList.toggle("active",b.dataset.page===page));
 window.scrollTo(0,0);
}
function showApp(){$("authView").classList.add("hidden");$("appView").classList.remove("hidden");showPage("homePage");}
function showAuth(){$("authView").classList.remove("hidden");$("appView").classList.add("hidden");$("bottomNav").classList.add("hidden");$("chatPanel").classList.add("hidden");}
async function cleanRealtime(){resetRecording();bubbleCache.clear();$("messages").replaceChildren();for(const ch of [messageChannel,readChannel,reactionChannel,typingChannel])if(ch)await db.removeChannel(ch);messageChannel=null;readChannel=null;reactionChannel=null;typingChannel=null;$("typingHint").textContent="";}
function updatePresenceDisplay(){
 filterContacts();renderConversations();
 const otherId=activeConversation?$("chatPanel").dataset.otherUserId:null;
 if($("chatPresence"))$("chatPresence").textContent=otherId?(onlineUserIds.has(otherId)?"En ligne":"Hors ligne"):"BARODA MESSENGER";
}
async function startPresence(){
 if(!currentUser)return;
 if(!getSettings().privacyPresence){
  if(presenceChannel){await db.removeChannel(presenceChannel);presenceChannel=null;}
  onlineUserIds.clear();updatePresenceDisplay();setConnected(true);return;
 }
 if(presenceChannel)return;
 presenceChannel=db.channel("love-presence",{config:{presence:{key:currentUser.id}}});
 presenceChannel.on("presence",{event:"sync"},()=>{
  onlineUserIds=new Set(Object.values(presenceChannel.presenceState()).flat().map(state=>state.user_id).filter(id=>id&&id!==currentUser?.id));
  updatePresenceDisplay();
 });
 presenceChannel.subscribe(async status=>{
  if(status==="SUBSCRIBED"&&currentUser)try{await presenceChannel.track({user_id:currentUser.id,online_at:new Date().toISOString()});}catch(e){console.warn(e);}
 });
}
function stopTracks(){if(recordingStream){recordingStream.getTracks().forEach(t=>t.stop());recordingStream=null;}}

// Avatars : photo ou initiale, avec point vert si la personne est en ligne
function setAvatar(el,url,name){
 el.replaceChildren();
 if(url){const img=document.createElement("img");img.alt="";img.src=url;img.onerror=()=>{img.remove();el.textContent=initial(name);};el.appendChild(img);}
 else el.textContent=initial(name);
}
function makeAvatar(url,name,online){
 const wrap=document.createElement("div");wrap.className="avatar-wrap";
 const av=document.createElement("div");av.className="avatar";setAvatar(av,url,name);wrap.appendChild(av);
 if(online){const dot=document.createElement("span");dot.className="dot";dot.setAttribute("aria-label","En ligne");wrap.appendChild(dot);}
 return wrap;
}

async function ensureProfile(user){
 const {data,error}=await db.from("profiles").select("*").eq("id",user.id).maybeSingle();if(error)throw error;if(data)return data;
 const meta=user.user_metadata||{},raw=(meta.username||user.email?.split("@")[0]||"membre").toLowerCase().replace(/[^a-z0-9_]/g,"").slice(0,20)||"membre";
 const username=raw+"_"+user.id.replace(/-/g,"").slice(0,6);
 const {data:created,error:insertError}=await db.from("profiles").insert({id:user.id,username,full_name:meta.full_name||user.email?.split("@")[0]||"Membre"}).select("*").single();if(insertError)throw insertError;return created;
}
async function loadMyProfile(){
 myProfile=await ensureProfile(currentUser);
 const name=myProfile.full_name||myProfile.username||"membre";
 $("welcomeName").textContent="Bonjour, "+name;$("myUsername").textContent="@"+(myProfile.username||"");
 $("profileFullName").value=myProfile.full_name||"";$("profileUsername").value=myProfile.username||"";$("profileAvatarUrl").value=myProfile.avatar_url||"";
 $("profileDisplayName").textContent=myProfile.full_name||"Membre";$("profileDisplayUsername").textContent="@"+(myProfile.username||"");
 setAvatar($("profileAvatarPreview"),myProfile.avatar_url,name);setAvatar($("homeAvatar"),myProfile.avatar_url,name);
 renderHome();
}
async function enterApp(user){currentUser=user;try{await loadMyProfile();showApp();await loadContacts();await loadConversations();await startPresence();startInbox();startCallInbox();setConnected(true);recordEvent("Connexion réussie");
 if(recoveryPending)showRecovery();else await openFromLink(location.href);
 if(getSettings().notificationsEnabled&&window.Notification?.permission==="granted")enablePush().catch(e=>console.warn(e.message));}catch(e){notify("Erreur de chargement : "+e.message,"error");}}
function showRecovery(){recoveryPending=false;showPage("profilePage");$("newPassword").focus();notify("Choisis ton nouveau mot de passe ci-dessous.","ok");}
async function openFromLink(href){
 const id=new URL(href,location.href).searchParams.get("conversation");if(!id)return;history.replaceState(null,"",location.pathname);
 const {data:conv}=await db.from("conversations").select("id,name,is_group").eq("id",id).maybeSingle();if(!conv)return;
 if(!conv.is_group){const {data:m}=await db.from("conversation_members").select("user_id").eq("conversation_id",id).neq("user_id",currentUser.id).limit(1);const p=contactsCache.find(c=>c.id===m?.[0]?.user_id);conv._otherUserId=m?.[0]?.user_id;conv._title=p?.full_name||p?.username||"Discussion privée";conv._avatar=p?.avatar_url||null;}
 await openConversationFromList(conv);
}

// Contacts
async function loadContacts(){
 const [{data,error},saved]=await Promise.all([db.from("profiles").select("id,username,full_name,avatar_url").neq("id",currentUser.id).order("username"),db.from("contacts").select("contact_id").eq("user_id",currentUser.id)]);
 if(error){$("contactList").textContent="Erreur : "+error.message;return;}
 contactsCache=data||[];savedContacts=new Set((saved.data||[]).map(x=>x.contact_id));
 const n=savedContacts.size;$("contactCount").textContent=n+" contact"+(n>1?"s":"")+" enregistré"+(n>1?"s":"");
 filterContacts();renderHome();
}
function filterContacts(){const q=$("contactSearch").value.toLowerCase().trim().replace(/^@/,"");renderContacts(contactsCache.filter(p=>(p.username||"").toLowerCase().includes(q)||(p.full_name||"").toLowerCase().includes(q)));}
function smallButton(label,title,action){const b=document.createElement("button");b.type="button";b.className="mini";b.textContent=label;b.title=title;b.setAttribute("aria-label",title);b.addEventListener("click",e=>{e.stopPropagation();action();});return b;}
async function toggleContact(id){
 const {error}=savedContacts.has(id)?await db.from("contacts").delete().eq("user_id",currentUser.id).eq("contact_id",id):await db.from("contacts").insert({user_id:currentUser.id,contact_id:id});
 if(error){notify("Contact non modifié : "+error.message,"error");return;}notify("Contacts mis à jour.","ok");await loadContacts();
}
function renderContacts(items){
 const box=$("contactList");box.replaceChildren();if(!items.length){box.innerHTML='<div class="empty">Aucun autre utilisateur trouvé.</div>';return;}
 [...items].sort((a,b)=>savedContacts.has(b.id)-savedContacts.has(a.id)).forEach(p=>{
  const row=document.createElement("div");row.className="user";
  const online=onlineUserIds.has(p.id);
  const info=document.createElement("div");info.className="user-info";
  const name=document.createElement("strong");name.textContent=p.full_name||p.username||"Utilisateur";
  const uname=document.createElement("small");uname.textContent="@"+(p.username||"")+" · "+(online?"En ligne":"Hors ligne");
  info.append(name,uname);
  const saved=savedContacts.has(p.id);
  row.append(makeAvatar(p.avatar_url,p.full_name||p.username,online),info,smallButton(saved?"★":"☆",saved?"Retirer des contacts":"Ajouter aux contacts",()=>toggleContact(p.id)));
  row.addEventListener("click",()=>openProfileSheet(p));box.appendChild(row);
 });
}
function openProfileSheet(p){
 const saved=savedContacts.has(p.id);
 openSheet(p.full_name||p.username||"Utilisateur",[
  {label:"💬 Ouvrir la discussion",run:()=>openPrivateChat(p)},
  {label:saved?"★ Retirer des contacts":"☆ Ajouter aux contacts",run:()=>toggleContact(p.id)}
 ],"@"+(p.username||"")+" · "+(onlineUserIds.has(p.id)?"En ligne":"Hors ligne"));
}
async function openPrivateChat(profile){
 notify("Ouverture de la discussion…");const {data,error}=await db.rpc("create_private_conversation",{target_user_id:profile.id});if(error){notify("Impossible d'ouvrir la discussion : "+error.message,"error");return;}if(!data){notify("La discussion n'a pas été créée.","error");return;}
 await openConversationFromList({id:data,name:profile.full_name||profile.username||"Discussion privée",is_group:false,_otherUserId:profile.id,_title:profile.full_name||profile.username||"Discussion privée",_avatar:profile.avatar_url||null});
}

// Préférences et sourdine
async function setPreference(conversationId,current,changes){
 const {error}=await db.from("conversation_preferences").upsert({user_id:currentUser.id,conversation_id:conversationId,pinned:Boolean(current.pinned),archived:Boolean(current.archived),...changes},{onConflict:"user_id,conversation_id"});
 if(error){notify("Réglage non enregistré : "+error.message,"error");return;}notify("Discussion mise à jour.","ok");await loadConversations();
}
async function toggleMute(conversationId,muted){
 const {error}=muted?await db.from("push_mutes").delete().eq("user_id",currentUser.id).eq("conversation_id",conversationId):await db.from("push_mutes").insert({user_id:currentUser.id,conversation_id:conversationId});
 if(error){notify("Sourdine non modifiée : "+error.message,"error");return;}notify(muted?"Notifications réactivées.":"Discussion en sourdine.","ok");await loadConversations();
}

// Non lus : suivis localement. Une discussion ouverte est marquée comme lue.
function readSeen(){try{return JSON.parse(localStorage.getItem(SEEN_KEY)||"{}");}catch(e){return {};}}
function markSeen(conversationId){try{const seen=readSeen();seen[conversationId]=new Date().toISOString();localStorage.setItem(SEEN_KEY,JSON.stringify(seen));}catch(e){console.warn("Lecture locale non enregistrée",e);}}
function previewText(last){
 if(!last)return "Aucun message";
 if(last.deleted_at)return "Message supprimé";
 const mine=last.sender_id===currentUser?.id;
 const body=last.message_type==="audio"?"🎙️ Vocal":last.message_type==="image"?"📷 Photo":last.message_type==="file"?"📎 Fichier":(last.content||"");
 return (mine?"Vous : ":"")+body.slice(0,60);
}
function formatWhen(iso){
 if(!iso)return "";const d=new Date(toMs(iso)),now=new Date();
 return d.toDateString()===now.toDateString()?d.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}):d.toLocaleDateString("fr-FR",{day:"2-digit",month:"2-digit"});
}
async function loadConversations(){
 const list=$("chatList");if(!convCache.length)list.textContent="Chargement des discussions…";
 const {data:members,error}=await db.from("conversation_members").select("conversation_id").eq("user_id",currentUser.id);if(error){list.textContent="Erreur : "+error.message;return;}
 const ids=[...new Set((members||[]).map(x=>x.conversation_id))];
 if(!ids.length){convCache=[];renderConversations();renderHome();return;}
 const [{data:convs,error:convError},others,prefs,mutes,recent]=await Promise.all([
  db.from("conversations").select("id,name,is_group,created_at").in("id",ids),
  db.from("conversation_members").select("conversation_id,user_id").in("conversation_id",ids).neq("user_id",currentUser.id),
  db.from("conversation_preferences").select("conversation_id,pinned,archived").eq("user_id",currentUser.id),
  db.from("push_mutes").select("conversation_id").eq("user_id",currentUser.id),
  db.from("messages").select("id,conversation_id,sender_id,content,message_type,created_at,deleted_at").in("conversation_id",ids).order("created_at",{ascending:false}).limit(300)]);
 if(convError){list.textContent="Erreur : "+convError.message;return;}
 const otherByConv=new Map((others.data||[]).map(m=>[m.conversation_id,m.user_id]));
 const otherIds=[...new Set(otherByConv.values())];
 const {data:people}=otherIds.length?await db.from("profiles").select("id,full_name,username,avatar_url").in("id",otherIds):{data:[]};
 const peopleMap=new Map((people||[]).map(p=>[p.id,p]));
 const prefMap=new Map((prefs.data||[]).map(p=>[p.conversation_id,p])),muted=new Set((mutes.data||[]).map(m=>m.conversation_id));
 const messages=recent.data||[],lastByConv=new Map();
 for(const m of messages)if(!lastByConv.has(m.conversation_id))lastByConv.set(m.conversation_id,m);
 // Première ouverture de l'application : l'historique existant n'est pas compté comme non lu.
 const seen=readSeen(),now=new Date().toISOString();let seenChanged=false;
 for(const id of ids)if(!seen[id]){seen[id]=now;seenChanged=true;}
 if(seenChanged)try{localStorage.setItem(SEEN_KEY,JSON.stringify(seen));}catch(e){console.warn(e);}
 const unreadByConv=new Map();
 for(const m of messages)if(m.sender_id!==currentUser.id&&!m.deleted_at&&toMs(m.created_at)>toMs(seen[m.conversation_id]))unreadByConv.set(m.conversation_id,(unreadByConv.get(m.conversation_id)||0)+1);
 convCache=(convs||[]).map(c=>{
  const p=prefMap.get(c.id)||{},otherUserId=c.is_group?null:otherByConv.get(c.id)||null,person=otherUserId?peopleMap.get(otherUserId):null;
  const title=c.is_group?(c.name||"Groupe"):(person?.full_name||person?.username||"Discussion privée");
  const last=lastByConv.get(c.id)||null;
  return {id:c.id,name:c.name,title,isGroup:Boolean(c.is_group),otherUserId,avatar:person?.avatar_url||null,
   pinned:Boolean(p.pinned),archived:Boolean(p.archived),muted:muted.has(c.id),last,unread:unreadByConv.get(c.id)||0,
   lastAt:toMs(last?.created_at||c.created_at)};
 }).sort((a,b)=>(b.pinned-a.pinned)||(b.lastAt-a.lastAt));
 renderConversations();renderHome();
}
function convRow(c){
 const row=document.createElement("div");row.className="conv"+(c.unread?" unread":"");
 const online=Boolean(c.otherUserId&&onlineUserIds.has(c.otherUserId));
 const info=document.createElement("div");info.className="conv-info";
 const top=document.createElement("div");top.className="conv-top";
 const name=document.createElement("span");name.className="conv-name";name.textContent=(c.pinned?"📌 ":"")+c.title;
 top.appendChild(name);
 // Compteur rouge à côté du nom, comme « tounggang7 🔴 3 »
 if(c.unread){const b=document.createElement("span");b.className="badge";b.textContent=c.unread>99?"99+":String(c.unread);b.setAttribute("aria-label",c.unread+" non lu(s)");top.appendChild(b);}
 const time=document.createElement("span");time.className="conv-time";time.textContent=formatWhen(c.last?.created_at||null);
 top.appendChild(time);
 const bottom=document.createElement("div");bottom.className="conv-bottom";
 const preview=document.createElement("span");preview.className="conv-preview";preview.textContent=previewText(c.last);
 bottom.appendChild(preview);
 if(c.muted){const m=document.createElement("span");m.className="small";m.textContent="🔕";m.setAttribute("aria-label","En sourdine");bottom.appendChild(m);}
 info.append(top,bottom);
 const more=document.createElement("button");more.type="button";more.className="icon-btn";more.textContent="⋮";more.setAttribute("aria-label","Options de la discussion");
 more.addEventListener("click",e=>{e.stopPropagation();openConvSheet(c);});
 row.append(makeAvatar(c.avatar,c.title,online),info,more);
 row.addEventListener("click",()=>openConversationFromList(c));
 return row;
}
function renderConversations(){
 const box=$("chatList");if(!box)return;
 const q=($("chatSearch").value||"").toLowerCase().trim();
 const list=convCache.filter(c=>c.archived===showArchived&&(!q||c.title.toLowerCase().includes(q)));
 box.replaceChildren();
 if(!list.length){box.innerHTML='<div class="empty">'+(q?"Aucun résultat pour cette recherche.":showArchived?"Aucune discussion archivée.":"Aucune discussion. Ouvre Contacts pour commencer.")+'</div>';return;}
 list.forEach(c=>box.appendChild(convRow(c)));
}
function renderHome(){
 const active=convCache.filter(c=>!c.archived);
 const unread=active.reduce((sum,c)=>sum+c.unread,0);
 $("statUnread").textContent=unread;$("statContacts").textContent=savedContacts.size;
 const nav=$("navUnread");nav.textContent=unread>99?"99+":String(unread);nav.classList.toggle("hidden",!unread);
 const box=$("recentList");box.replaceChildren();
 const recent=active.filter(c=>c.last).slice(0,5);
 if(!recent.length){box.innerHTML='<div class="empty">Aucune activité pour le moment. Ouvre Contacts pour commencer une discussion.</div>';return;}
 recent.forEach(c=>box.appendChild(convRow(c)));
}
function openSheet(title,actions,subtitle=""){
 $("sheetTitle").textContent=title;$("sheetSubtitle").textContent=subtitle;$("sheetSubtitle").classList.toggle("hidden",!subtitle);
 const body=$("sheetBody");body.replaceChildren();
 for(const a of actions){
  const b=document.createElement("button");b.type="button";b.className="sheet-action"+(a.danger?" danger":"");b.textContent=a.label;
  b.addEventListener("click",async()=>{closeSheet();try{await a.run();}catch(e){notify(e.message,"error");}});
  body.appendChild(b);
 }
 $("sheet").showModal();
}
function closeSheet(){const d=$("sheet");if(d.open)d.close();}
function openConvSheet(c){
 openSheet(c.title,[
  {label:c.pinned?"📌 Désépingler":"📌 Épingler",run:()=>setPreference(c.id,c,{pinned:!c.pinned})},
  {label:c.muted?"🔔 Réactiver le son":"🔕 Mettre en sourdine",run:()=>toggleMute(c.id,c.muted)},
  {label:c.archived?"📤 Désarchiver":"🗄 Archiver",run:()=>setPreference(c.id,c,{archived:!c.archived})},
  {label:"💬 Ouvrir la discussion",run:()=>openConversationFromList(c)}
 ],c.isGroup?"Groupe":"Discussion privée");
}
function openChatMenu(){
 const c=convCache.find(x=>x.id===activeConversation)||{id:activeConversation,pinned:false,archived:false,muted:false,isGroup:isGroupChat};
 openSheet($("chatTitle").textContent,[
  {label:c.pinned?"📌 Désépingler":"📌 Épingler",run:()=>setPreference(c.id,c,{pinned:!c.pinned})},
  {label:c.muted?"🔔 Réactiver le son":"🔕 Mettre en sourdine",run:()=>toggleMute(c.id,c.muted)},
  {label:c.archived?"📤 Désarchiver":"🗄 Archiver",run:async()=>{await setPreference(c.id,c,{archived:!c.archived});await goPage("chatsPage");}},
  {label:"🔄 Actualiser les messages",run:()=>loadMessages()}
 ],c.isGroup?"Groupe":"Discussion privée");
}
async function createGroup(){
 const raw=prompt("Entre les identifiants des membres, séparés par des virgules (sans @).");if(raw===null)return;const usernames=[...new Set(raw.split(",").map(x=>cleanUsername(x)).filter(Boolean))];if(!usernames.length){notify("Ajoute au moins un membre.","error");return;}
 const groupName=prompt("Nom du groupe :");if(!groupName?.trim()){notify("Le nom du groupe est obligatoire.","error");return;}
 const {data:people,error:peopleError}=await db.from("profiles").select("id,username").in("username",usernames);if(peopleError){notify("Recherche des membres impossible : "+peopleError.message,"error");return;}
 const found=new Set((people||[]).map(p=>p.username));const missing=usernames.filter(u=>!found.has(u));if(missing.length){notify("Identifiants introuvables : "+missing.join(", "),"error");return;}
 const {data,error}=await db.rpc("create_group_conversation",{group_name:groupName.trim(),member_ids:(people||[]).map(p=>p.id)});if(error){notify("Création du groupe impossible : "+error.message,"error");return;}
 notify("Groupe créé.","ok");await loadConversations();await openConversationFromList({id:data,name:groupName.trim(),is_group:true});
}
async function openConversationFromList(conv){
 const title=conv._title||conv.title||conv.name||"Discussion";
 const isGroup=Boolean(conv.is_group??conv.isGroup);
 const otherId=conv._otherUserId??conv.otherUserId??null;
 const avatar=conv._avatar??conv.avatar??null;
 await cleanRealtime();activeConversation=conv.id;isGroupChat=isGroup;
 $("chatPanel").dataset.otherUserId=otherId||"";$("chatPanel").dataset.otherAvatar=isGroup?"":(avatar||"");
 $("chatTitle").textContent=title;$("callAudioBtn").classList.toggle("hidden",isGroup);$("callVideoBtn").classList.toggle("hidden",isGroup);setAvatar($("chatAvatar"),isGroup?null:avatar,title);
 PAGE_IDS.forEach(id=>$(id).classList.add("hidden"));
 $("bottomNav").classList.add("hidden");$("chatPanel").classList.remove("hidden");
 updatePresenceDisplay();await loadMessages();subscribeMessages();
}
async function insertMessage(row){
 const {data,error}=await db.from("messages").insert(row).select("id").single();
 if(!error&&data)db.functions.invoke(PUSH_FUNCTION,{body:{message_id:data.id}}).catch(e=>console.warn("Push:",e.message));
 return {error};
}
async function sendMedia(file){
 if(!file||!activeConversation)return;const conversationId=activeConversation;
 if(file.size>10*1024*1024){notify("Fichier trop volumineux : maximum 10 Mo.","error");return;}
 const ext=(file.name.split(".").pop()||"").toLowerCase(),mime=FILE_TYPES[ext];
 if(!mime){notify("Format non pris en charge : photo, vidéo, audio, PDF, document Office, texte ou ZIP.","error");return;}
 const safeName=file.name.replace(/[^a-zA-Z0-9._-]/g,"_").slice(-80)||"fichier",path=conversationId+"/"+currentUser.id+"/"+Date.now()+"_"+safeName;notify("Envoi du fichier…");
 const {error:uploadError}=await db.storage.from(MEDIA_BUCKET).upload(path,file,{contentType:mime,upsert:false});if(uploadError){notify("Échec de l'envoi : "+uploadError.message,"error");return;}
 const {error}=await insertMessage({conversation_id:conversationId,sender_id:currentUser.id,content:path,message_type:mime.startsWith("image/")?"image":"file"});if(error){notify("Fichier envoyé, mais message non enregistré : "+error.message,"error");return;}notify("Fichier envoyé.","ok");await loadMessages();
}
async function markMessagesRead(messages){
 if(!getSettings().privacyReadReceipts)return;
 const ids=(messages||[]).filter(m=>m.sender_id!==currentUser.id).map(m=>m.id);if(!ids.length)return;
 const {data:existing,error}=await db.from("message_reads").select("message_id").eq("user_id",currentUser.id).in("message_id",ids);if(error){console.warn("Lecture des accusés:",error.message);return;}
 const seen=new Set((existing||[]).map(x=>x.message_id)),rows=ids.filter(id=>!seen.has(id)).map(message_id=>({message_id,user_id:currentUser.id}));if(rows.length){const {error:insertError}=await db.from("message_reads").insert(rows);if(insertError)console.warn("Accusé non enregistré:",insertError.message);}
}
function subscribeMessages(){
 if(!activeConversation)return;messageChannel=db.channel("love-chat-"+activeConversation).on("postgres_changes",{event:"*",schema:"public",table:"messages",filter:"conversation_id=eq."+activeConversation},()=>queueMessageRefresh()).subscribe(status=>{if(status==="CHANNEL_ERROR")notify("Connexion temps réel interrompue. Actualise la discussion.","error");});
 readChannel=db.channel("love-reads-"+activeConversation).on("postgres_changes",{event:"INSERT",schema:"public",table:"message_reads"},()=>queueMessageRefresh()).subscribe();
 reactionChannel=db.channel("love-reactions-"+activeConversation).on("postgres_changes",{event:"*",schema:"public",table:"message_reactions"},()=>queueMessageRefresh()).subscribe();
 if(getSettings().chatTyping) typingChannel=db.channel("love-typing-"+activeConversation).on("broadcast",{event:"typing"},({payload})=>{if(payload?.user_id!==currentUser.id){$("typingHint").textContent=payload?.typing?"Votre contact écrit…":"";clearTimeout(typingHideTimer);typingHideTimer=setTimeout(()=>$("typingHint").textContent="",2500);}}).subscribe();
}
function queueMessageRefresh(){if(refreshQueued)return;refreshQueued=true;setTimeout(async()=>{refreshQueued=false;await loadMessages();},300);}
async function loadMessages(){
 if(!activeConversation)return;if(loadingMessages){refreshQueued=true;return;}loadingMessages=true;const box=$("messages");
 try{
  const conversationAtStart=activeConversation;const {data,error}=await db.from("messages").select("*").eq("conversation_id",conversationAtStart).order("created_at",{ascending:true});if(error)throw error;if(activeConversation!==conversationAtStart)return;
  const messageIds=(data||[]).map(m=>m.id);let reactionsByMessage=new Map();
  if(messageIds.length){
   const {data:reactions,error:reactionError}=await db.from("message_reactions").select("message_id,user_id,reaction").in("message_id",messageIds);
   if(reactionError){if(!reactionSchemaWarningShown){notify("Les réactions ne sont pas configurées. Appliquez la migration Supabase indiquée dans README.md.","error");reactionSchemaWarningShown=true;}}
   else for(const reaction of reactions||[]){const rows=reactionsByMessage.get(reaction.message_id)||[];rows.push(reaction);reactionsByMessage.set(reaction.message_id,rows);}
  }
  if(activeConversation!==conversationAtStart)return;
  await markMessagesRead(data||[]);const ownIds=(data||[]).filter(m=>m.sender_id===currentUser.id).map(m=>m.id);let readSet=new Set();
  if(ownIds.length){const {data:reads,error:readError}=await db.from("message_reads").select("message_id").in("message_id",ownIds);if(!readError)readSet=new Set((reads||[]).map(r=>r.message_id));}
  const nodes=[];
  for(const msg of data||[]){
   const reactions=reactionsByMessage.get(msg.id)||[];
   const signature=JSON.stringify([msg.content,msg.edited_at,msg.deleted_at,readSet.has(msg.id),reactions.map(r=>r.user_id+r.reaction).sort()]);
   let cached=bubbleCache.get(msg.id);
   if(!cached||cached.signature!==signature){cached={signature,node:await buildBubble(msg,readSet.has(msg.id),reactions)};bubbleCache.set(msg.id,cached);}
   nodes.push(cached.node);
  }
  if(activeConversation!==conversationAtStart)return;
  markSeen(conversationAtStart);
  const atBottom=box.scrollHeight-box.scrollTop-box.clientHeight<80,before=box.childElementCount;
  // Ne déplace que ce qui a changé, pour ne pas couper un vocal en cours de lecture.
  nodes.forEach((node,i)=>{if(box.children[i]!==node){if(box.children[i]&&!nodes.includes(box.children[i]))box.children[i].replaceWith(node);else box.insertBefore(node,box.children[i]||null);}});
  while(box.childElementCount>nodes.length)box.lastElementChild.remove();
  if(atBottom||before!==nodes.length)box.scrollTop=box.scrollHeight;
 }catch(e){box.textContent="Erreur de lecture : "+e.message;}finally{loadingMessages=false;if(refreshQueued){refreshQueued=false;queueMessageRefresh();}}
}
async function signedUrl(bucket,path){
 const key=bucket+"/"+path,hit=urlCache.get(key);if(hit&&hit.expires>Date.now())return hit.url;
 const {data,error}=await db.storage.from(bucket).createSignedUrl(path,3600);if(error||!data?.signedUrl)return null;
 urlCache.set(key,{url:data.signedUrl,expires:Date.now()+3000000});return data.signedUrl;
}
async function buildBubble(msg,isRead,reactions){
 const mine=msg.sender_id===currentUser.id,bubble=document.createElement("div");bubble.className="bubble"+(mine?" mine":"");
 const add=(tag,props)=>{const el=Object.assign(document.createElement(tag),props);bubble.appendChild(el);return el;};
 if(isGroupChat&&!mine){const p=contactsCache.find(c=>c.id===msg.sender_id);add("strong",{className:"sender",textContent:p?.full_name||p?.username||"Membre"});}
 if(msg.deleted_at)add("em",{className:"muted",textContent:"Message supprimé"});
 else if(msg.message_type==="audio"){add("div",{textContent:"🎙️ Message vocal"});const url=await signedUrl(VOICE_BUCKET,msg.content);if(url)add("audio",{controls:true,preload:"metadata",src:url});else add("small",{textContent:"Vocal indisponible"});}
 else if(msg.message_type==="image"||msg.message_type==="file"){
  const url=await signedUrl(MEDIA_BUCKET,msg.content),name=msg.content.split("/").pop().replace(/^\d+_/,""),ext=name.split(".").pop().toLowerCase();
  if(!url)add("small",{textContent:"Fichier indisponible"});
  else{
   if(msg.message_type==="image")add("img",{src:url,alt:name});
   else if((FILE_TYPES[ext]||"").startsWith("video/"))add("video",{controls:true,preload:"metadata",src:url,playsInline:true});
   else if((FILE_TYPES[ext]||"").startsWith("audio/"))add("audio",{controls:true,preload:"metadata",src:url});
   add("a",{href:url+"&download="+encodeURIComponent(name),target:"_blank",rel:"noopener",textContent:"📎 Télécharger "+name});
  }
 }else add("div",{textContent:msg.content||""});
 const meta=add("div",{className:"message-meta"});const time=document.createElement("small");time.textContent=(msg.edited_at&&!msg.deleted_at?"modifié · ":"")+new Date(msg.created_at).toLocaleString("fr-FR",{hour:"2-digit",minute:"2-digit",day:"2-digit",month:"2-digit"});meta.appendChild(time);
 if(mine){const tick=document.createElement("span");tick.className="readmark";tick.textContent=isRead?"✓✓":"✓";tick.title=isRead?"Lu":"Envoyé";meta.appendChild(tick);
  if(!msg.deleted_at){if(msg.message_type==="text")meta.appendChild(smallButton("✏️","Modifier",()=>editMessage(msg)));{const del=smallButton("🗑","Supprimer",()=>deleteMessage(msg.id));del.classList.add("danger-mini");meta.appendChild(del);}}}
 if(!msg.deleted_at)renderMessageReactions(bubble,msg,reactions);
 return bubble;
}
async function editMessage(msg){
 const text=prompt("Modifier le message :",msg.content);if(text===null||!text.trim()||text.trim()===msg.content)return;
 const {error}=await db.rpc("edit_message",{p_message_id:msg.id,p_content:text});if(error){notify("Modification impossible : "+error.message,"error");return;}queueMessageRefresh();
}
async function deleteMessage(id){
 if(!confirm("Supprimer ce message pour tous ?"))return;
 const {error}=await db.rpc("delete_message",{p_message_id:id});if(error){notify("Suppression impossible : "+error.message,"error");return;}queueMessageRefresh();
}
function renderMessageReactions(bubble,message,reactions){
 const counts=new Map();
 for(const item of reactions){const entry=counts.get(item.reaction)||{count:0,mine:false};entry.count++;entry.mine ||= item.user_id===currentUser.id;counts.set(item.reaction,entry);}
 const bar=document.createElement("div");bar.className="message-reactions";
 for(const [reaction,entry] of counts){
  const button=document.createElement("button");button.type="button";button.className="reaction"+(entry.mine?" mine":"");button.textContent=reaction+" "+entry.count;button.setAttribute("aria-pressed",String(entry.mine));button.title="Ajouter ou retirer "+reaction;
  button.addEventListener("click",()=>toggleMessageReaction(message.id,reaction));bar.appendChild(button);
 }
 const add=document.createElement("button");add.type="button";add.className="reaction-add";add.textContent="＋";add.setAttribute("aria-label","Ajouter une réaction");add.addEventListener("click",()=>chooseMessageReaction(message.id));bar.appendChild(add);
 bubble.appendChild(bar);
}
async function chooseMessageReaction(messageId){
 const choice=prompt("Choisis une réaction :\n"+REACTIONS.map((emoji,index)=>(index+1)+". "+emoji).join("\n"));
 if(choice===null)return;
 const value=choice.trim(),reaction=REACTIONS[Number(value)-1]||value;
 if(!REACTIONS.includes(reaction)){notify("Choisis une réaction proposée (1 à 5 ou l’emoji).","error");return;}
 await toggleMessageReaction(messageId,reaction);
}
async function toggleMessageReaction(messageId,reaction){
 try{
  const {data:existing,error:selectError}=await db.from("message_reactions").select("reaction").eq("message_id",messageId).eq("user_id",currentUser.id).maybeSingle();
  if(selectError)throw selectError;
  if(existing?.reaction===reaction){
   const {error}=await db.from("message_reactions").delete().eq("message_id",messageId).eq("user_id",currentUser.id);if(error)throw error;
  }else{
   const {error}=await db.from("message_reactions").upsert({message_id:messageId,user_id:currentUser.id,reaction},{onConflict:"message_id,user_id"});if(error)throw error;
  }
  queueMessageRefresh();
 }catch(e){notify("Impossible d’enregistrer la réaction : "+e.message,"error");}
}
async function sendText(){
 const input=$("messageInput"),content=input.value.trim();if(!content||!activeConversation||!currentUser)return;$("sendBtn").disabled=true;
 try{const {error}=await insertMessage({conversation_id:activeConversation,sender_id:currentUser.id,content,message_type:"text"});if(error)throw error;input.value="";await loadMessages();}
 catch(e){notify("Erreur d'envoi : "+e.message,"error");}finally{$("sendBtn").disabled=false;}
}
// Vocal façon WhatsApp : Enregistrer → Pause/Reprendre → Arrêter → Écouter → Envoyer ou Supprimer.
let voiceStartedAt=0,voiceElapsed=0,voiceTimer=null,voiceConversation=null,inboxChannel=null;
const fmtTime=s=>String(Math.floor(s/60)).padStart(2,"0")+":"+String(Math.floor(s%60)).padStart(2,"0");
function voiceNow(){return voiceElapsed+(recorder?.state==="recording"?(Date.now()-voiceStartedAt)/1000:0);}
function tickVoice(){$("voiceTimer").textContent=fmtTime(voiceNow());}
function startVoiceTimer(){stopVoiceTimer();voiceStartedAt=Date.now();voiceTimer=setInterval(tickVoice,250);tickVoice();}
function stopVoiceTimer(){if(voiceTimer){clearInterval(voiceTimer);voiceTimer=null;}}
function showVoice(view,hint){
 $("voicePanel").classList.remove("hidden");
 $("voiceRecord").classList.toggle("hidden",view!=="record");
 $("voiceReview").classList.toggle("hidden",view!=="review");
 $("voiceBusy").classList.toggle("hidden",view!=="busy");
 $("voiceHint").textContent=hint||"";
}
function setPaused(paused){$("voicePauseBtn").textContent=paused?"▶️ Reprendre":"⏸️ Pause";$("voiceWave").classList.toggle("paused",paused);}
// Libère toujours le micro et supprime le brouillon : aucun envoi.
function resetRecording(hint){
 if(recorder){recorder.onstop=null;recorder.ondataavailable=null;recorder.onerror=null;if(recorder.state!=="inactive")recorder.stop();recorder=null;}
 stopVoiceTimer();stopTracks();audioChunks=[];pendingAudio=null;voiceElapsed=0;voiceConversation=null;
 const player=$("voicePlayer");player.pause();if(player.src){URL.revokeObjectURL(player.src);player.removeAttribute("src");player.load();}
 $("voicePlayBtn").textContent="▶️";$("voiceTimer").textContent="00:00";$("voiceDuration").textContent="00:00";setPaused(false);
 $("voicePanel").classList.add("hidden");$("voiceHint").textContent=hint||"";
}
async function toggleRecording(){
 if(recorder){stopVoice();return;}
 if(pendingAudio){notify("Termine le vocal en cours : envoie-le ou supprime-le.","error");return;}
 if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){notify("Enregistrement vocal non pris en charge. Ouvre BARODA MESSENGER en HTTPS avec Chrome.","error");return;}
 if(!activeConversation||!currentUser){notify("Ouvre d'abord une discussion.","error");return;}
 const conversationAtStart=activeConversation;
 let stream;
 try{stream=await navigator.mediaDevices.getUserMedia({audio:true});}
 catch(e){notify("Microphone inaccessible : "+e.message,"error");return;}
 if(activeConversation!==conversationAtStart){stream.getTracks().forEach(t=>t.stop());return;}
 recordingStream=stream;audioChunks=[];voiceElapsed=0;voiceConversation=conversationAtStart;
 const mimeType=["audio/webm;codecs=opus","audio/webm","audio/mp4"].find(t=>MediaRecorder.isTypeSupported(t));
 const active=new MediaRecorder(stream,mimeType?{mimeType}:{});recorder=active;
 active.ondataavailable=e=>{if(e.data?.size)audioChunks.push(e.data);};
 active.onerror=()=>resetRecording("Erreur d'enregistrement. Réessaie.");
 active.onstop=()=>{
  stopVoiceTimer();
  const blob=new Blob(audioChunks,{type:active.mimeType||"audio/webm"});
  stopTracks();recorder=null;
  if(!blob.size){resetRecording("Aucun son enregistré.");return;}
  pendingAudio=blob;
  const player=$("voicePlayer");player.src=URL.createObjectURL(blob);
  $("voiceDuration").textContent=fmtTime(voiceElapsed);
  showVoice("review","Écoute ton vocal, puis envoie-le ou supprime-le.");
 };
 active.start(1000);
 setPaused(false);showVoice("record","Enregistrement en cours…");startVoiceTimer();
}
// « Arrêter » termine l'enregistrement et garde le fichier : rien n'est envoyé.
function stopVoice(){
 if(!recorder)return;
 voiceElapsed=voiceNow();stopVoiceTimer();
 $("voiceHint").textContent="Finalisation…";
 recorder.stop();
}
function togglePause(){
 if(recorder?.state==="recording"){voiceElapsed=voiceNow();stopVoiceTimer();recorder.pause();setPaused(true);$("voiceHint").textContent="En pause.";}
 else if(recorder?.state==="paused"){recorder.resume();setPaused(false);$("voiceHint").textContent="Enregistrement en cours…";startVoiceTimer();}
}
function togglePreview(){const p=$("voicePlayer");if(!p.src)return;if(p.paused)p.play();else p.pause();}
// « Envoyer » : seul bouton qui transmet le fichier au destinataire.
async function sendAudio(){
 if(!pendingAudio||!voiceConversation||!currentUser)return;
 const blob=pendingAudio,conversationId=voiceConversation;
 showVoice("busy","");
 const path=conversationId+"/"+currentUser.id+"/"+Date.now()+"."+(blob.type.includes("mp4")?"m4a":"webm");
 try{
  const {error:uploadError}=await db.storage.from(VOICE_BUCKET).upload(path,blob,{contentType:blob.type.split(";")[0],upsert:false});
  if(uploadError)throw uploadError;
  const {error}=await insertMessage({conversation_id:conversationId,sender_id:currentUser.id,content:path,message_type:"audio"});
  if(error){await db.storage.from(VOICE_BUCKET).remove([path]);throw error;}
  resetRecording();notify("Vocal envoyé.","ok");
  if(activeConversation===conversationId)await loadMessages();
 }catch(e){
  if(pendingAudio===blob)showVoice("review","Échec de l'envoi : "+e.message+". Le vocal est conservé, réessaie.");
  else notify("Erreur d'envoi audio : "+e.message,"error");
 }
}
// Notifications dans l'application ouverte : message d'une autre discussion, sans doublon avec le push.
function previewOf(m){return m.message_type==="audio"?"🎙️ Vocal":m.message_type==="image"?"📷 Photo":m.message_type==="file"?"📎 Fichier":(m.content||"").slice(0,60);}
function startInbox(){
 if(inboxChannel||!currentUser)return;
 inboxChannel=db.channel("love-inbox-"+currentUser.id).on("postgres_changes",{event:"INSERT",schema:"public",table:"messages"},async(payload)=>{
  const m=payload.new;if(!m||m.sender_id===currentUser.id)return;
  if(m.conversation_id===activeConversation&&!document.hidden)return;
  const {data:p}=await db.from("profiles").select("full_name,username").eq("id",m.sender_id).maybeSingle();
  notify("💬 "+(p?.full_name||p?.username||"Nouveau message")+" : "+previewOf(m),"ok");
  loadConversations().catch(()=>{});
 }).subscribe();
}
async function saveProfile(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 const full_name=$("profileFullName").value.trim(),username=cleanUsername($("profileUsername").value),avatar_url=$("profileAvatarUrl").value.trim(),file=$("profileAvatarFile").files?.[0];
 if(!full_name||!username){notify("Le nom et l'identifiant sont obligatoires.","error");return;}if(!/^[a-zA-Z0-9_]{3,30}$/.test(username)){notify("Identifiant : 3 à 30 caractères, lettres, chiffres ou _.","error");return;}if(avatar_url&&!/^https:\/\/.+/i.test(avatar_url)){notify("Le lien de photo doit commencer par https://.","error");return;}
 if(file&&(!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>5*1024*1024)){notify("Photo invalide : JPG, PNG ou WebP de 5 Mo maximum.","error");return;}
 $("saveProfileBtn").disabled=true;try{
  let finalAvatar=avatar_url||null;
  if(file){const ext=file.type==="image/png"?"png":file.type==="image/webp"?"webp":"jpg",path=currentUser.id+"/avatar-"+Date.now()+"."+ext;const {error:uploadError}=await db.storage.from("avatars").upload(path,file,{contentType:file.type,upsert:false});if(uploadError)throw uploadError;const {data:publicData}=db.storage.from("avatars").getPublicUrl(path);finalAvatar=publicData.publicUrl;}
  const {data,error}=await db.from("profiles").update({full_name,username,avatar_url:finalAvatar}).eq("id",currentUser.id).select("*").single();if(error)throw error;myProfile=data;$("profileAvatarFile").value="";await loadMyProfile();notify("Profil enregistré.","ok");
 }catch(e){notify("Impossible d'enregistrer : "+e.message,"error");}finally{$("saveProfileBtn").disabled=false;}
}
async function resetPassword(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 const email=$("loginEmail").value.trim();if(!email){notify("Saisis d'abord ton adresse e-mail dans le champ Connexion.","error");return;}
 $("forgotPasswordBtn").disabled=true;try{const {error}=await db.auth.resetPasswordForEmail(email,{redirectTo:location.origin+location.pathname});if(error)throw error;notify("E-mail de réinitialisation envoyé si cette adresse existe. Vérifie ta boîte de réception.","ok");}catch(e){notify("Impossible d'envoyer le lien : "+e.message,"error");}finally{$("forgotPasswordBtn").disabled=false;}
}
async function changePassword(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 const password=$("newPassword").value;if(password.length<6){notify("Le nouveau mot de passe doit contenir au moins 6 caractères.","error");return;}
 $("changePasswordBtn").disabled=true;try{const {error}=await db.auth.updateUser({password});if(error)throw error;$("newPassword").value="";notify("Mot de passe modifié.","ok");}catch(e){notify("Modification impossible : "+e.message,"error");}finally{$("changePasswordBtn").disabled=false;}
}
async function changeEmail(){
 if(!db||!currentUser){notify("Connectez-vous pour modifier l’adresse e-mail.","error");return;}
 const email=$("newEmail").value.trim();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){notify("Saisissez une adresse e-mail valide.","error");return;}
 if(email.toLowerCase()===currentUser.email?.toLowerCase()){notify("Cette adresse est déjà utilisée par votre compte.","error");return;}
 $("changeEmailBtn").disabled=true;
 try{
  const {error}=await db.auth.updateUser({email});if(error)throw error;
  $("newEmail").value="";recordEvent("Changement d’adresse e-mail demandé");renderEvents();
  notify("Demande envoyée. Suivez les liens de confirmation reçus par e-mail pour valider le changement.","ok");
 }catch(e){notify("Impossible de demander le changement d’e-mail : "+e.message,"error");}
 finally{$("changeEmailBtn").disabled=false;}
}
async function signup(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 const full_name=$("signupName").value.trim(),username=cleanUsername($("signupUsername").value),email=$("signupEmail").value.trim(),password=$("signupPassword").value;
 if(!full_name||!username||!email||!password){notify("Remplis tous les champs.","error");return;}if(!/^[a-zA-Z0-9_]{3,30}$/.test(username)){notify("Identifiant : 3 à 30 caractères, lettres, chiffres ou _.","error");return;}if(password.length<6){notify("Le mot de passe doit contenir au moins 6 caractères.","error");return;}
 $("signupBtn").disabled=true;try{const {data,error}=await db.auth.signUp({email,password,options:{data:{full_name,username},emailRedirectTo:location.origin+location.pathname}});if(error)throw error;if(data.session&&data.user)await enterApp(data.user);else notify("Compte créé. Vérifie ta boîte e-mail et confirme ton inscription avant de te connecter.","ok");}catch(e){notify(e.message,"error");}finally{$("signupBtn").disabled=false;}
}
async function login(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 const email=$("loginEmail").value.trim(),password=$("loginPassword").value;if(!email||!password){notify("Saisis ton e-mail et ton mot de passe.","error");return;}
 $("loginBtn").disabled=true;try{const {data,error}=await db.auth.signInWithPassword({email,password});if(error)throw error;await enterApp(data.user);}catch(e){notify(e.message,"error");}finally{$("loginBtn").disabled=false;}
}
async function currentPushSubscription(){
 if(!("serviceWorker" in navigator)||!("PushManager" in window))return null;
 const registration=await navigator.serviceWorker.getRegistration();return registration?registration.pushManager.getSubscription():null;
}
async function enablePush(){
 if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))throw new Error("Notifications push non prises en charge. Utilise Chrome.");
 if(await Notification.requestPermission()!=="granted")throw new Error("Autorisation de notification refusée.");
 const {data,error}=await db.functions.invoke(PUSH_FUNCTION,{body:{action:"public-key"}});
 if(error||!data?.publicKey)throw new Error("Le serveur push n'est pas configuré (secrets VAPID).");
 const key=Uint8Array.from(atob(data.publicKey.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
 const registration=await navigator.serviceWorker.ready;
 let sub=await registration.pushManager.getSubscription();
 const old=sub?.options?.applicationServerKey;
 if(old&&new Uint8Array(old).join()!==key.join()){await sub.unsubscribe();sub=null;}
 sub=sub||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
 const json=sub.toJSON();
 const {error:saveError}=await db.rpc("register_push_subscription",{p_endpoint:sub.endpoint,p_p256dh:json.keys.p256dh,p_auth:json.keys.auth,p_user_agent:navigator.userAgent.slice(0,200)});
 if(saveError)throw saveError;
}
async function disablePush(){
 const sub=await currentPushSubscription();if(!sub)return;
 await db.from("push_subscriptions").delete().eq("endpoint",sub.endpoint);await sub.unsubscribe();
}
async function logout(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 await cleanRealtime();endCall("",{notifyPeer:false,silent:true});if(callInbox){await db.removeChannel(callInbox);callInbox=null;}if(inboxChannel){await db.removeChannel(inboxChannel);inboxChannel=null;}endCall("",{notifyPeer:false,silent:true});if(callInbox){await db.removeChannel(callInbox);callInbox=null;}if(presenceChannel){await db.removeChannel(presenceChannel);presenceChannel=null;}onlineUserIds.clear();
 try{await disablePush();}catch(e){console.warn(e);}
 const {error}=await db.auth.signOut();if(error){notify("Erreur de déconnexion : "+error.message,"error");return;}currentUser=null;myProfile=null;activeConversation=null;urlCache.clear();convCache=[];$("chatList").replaceChildren();$("chatPanel").dataset.otherUserId="";setConnected(false);showAuth();
}
const SETTINGS_KEY="love-messenger-settings",EVENTS_KEY="love-messenger-events";
function getSettings(){
 const defaults={privacyHideEmail:true,privacyPresence:true,privacyReadReceipts:true,chatEnterToSend:true,chatTyping:true,appearanceTextSize:"normal",notificationsEnabled:false};
 try{return {...defaults,...JSON.parse(localStorage.getItem(SETTINGS_KEY)||"{}")};}catch(e){return defaults;}
}
function applySettings(){
 document.documentElement.dataset.text=getSettings().appearanceTextSize||"normal";
}
function recordEvent(label){
 try{const events=JSON.parse(localStorage.getItem(EVENTS_KEY)||"[]");events.unshift({label,time:new Date().toISOString()});localStorage.setItem(EVENTS_KEY,JSON.stringify(events.slice(0,30)));}catch(e){console.warn("Événement local non enregistré",e);}
}
function renderEvents(){
 const box=$("settingsEvents");if(!box)return;
 let events=[];try{events=JSON.parse(localStorage.getItem(EVENTS_KEY)||"[]");}catch(e){events=[];}
 box.replaceChildren();
 if(!events.length){box.textContent="Aucun événement enregistré.";return;}
 events.forEach(event=>{const item=document.createElement("div");item.className="event-item";item.textContent=event.label+" — "+new Date(event.time).toLocaleString("fr-FR");box.appendChild(item);});
}
function loadSettings(){
 const s=getSettings();
 $("settingsEmail").textContent=currentUser?.email||"Non disponible";
 $("privacyHideEmail").checked=Boolean(s.privacyHideEmail);
 $("privacyPresence").checked=Boolean(s.privacyPresence);
 $("privacyReadReceipts").checked=Boolean(s.privacyReadReceipts);
 $("chatEnterToSend").checked=Boolean(s.chatEnterToSend);
 $("chatTyping").checked=Boolean(s.chatTyping);
 $("appearanceTextSize").value=s.appearanceTextSize||"normal";
 $("notificationsEnabled").checked=Boolean(s.notificationsEnabled)&&"Notification" in window&&Notification.permission==="granted";
 $("deviceName").textContent=navigator.userAgentData?.platform||navigator.platform||"Cet appareil";
 $("deviceDetails").textContent=navigator.userAgent.slice(0,100);
 renderEvents();
 applySettings();
}
async function saveSettings(){
 const s={
  privacyHideEmail:$("privacyHideEmail").checked,privacyPresence:$("privacyPresence").checked,privacyReadReceipts:$("privacyReadReceipts").checked,
  chatEnterToSend:$("chatEnterToSend").checked,chatTyping:$("chatTyping").checked,
  appearanceTextSize:$("appearanceTextSize").value,notificationsEnabled:$("notificationsEnabled").checked
 };
 try{if(s.notificationsEnabled)await enablePush();else await disablePush();}
 catch(e){s.notificationsEnabled=false;notify(e.message,"error");$("notificationsEnabled").checked=false;localStorage.setItem(SETTINGS_KEY,JSON.stringify(s));return;}
 try{localStorage.setItem(SETTINGS_KEY,JSON.stringify(s));applySettings();await startPresence();recordEvent("Paramètres enregistrés");renderEvents();notify("Paramètres enregistrés.","ok");}
 catch(e){notify("Impossible d'enregistrer les paramètres : "+e.message,"error");}
}
// Navigation : une seule fonction pour la barre du bas et les raccourcis.
async function goPage(page){
 if(!currentUser)return;
 await cleanRealtime();activeConversation=null;showPage(page);
 if(page==="homePage"||page==="chatsPage")await loadConversations();
 if(page==="contactsPage")await loadContacts();
 if(page==="profilePage")await loadMyProfile();
 if(page==="settingsPage")loadSettings();
}
function bindNavigation(){
 document.querySelectorAll(".navbtn").forEach(btn=>btn.addEventListener("click",()=>goPage(btn.dataset.page)));
}
$("loginBtn").addEventListener("click",login);$("forgotPasswordBtn").addEventListener("click",resetPassword);$("changePasswordBtn").addEventListener("click",changePassword);$("signupBtn").addEventListener("click",signup);$("logoutBtn").addEventListener("click",logout);$("saveProfileBtn").addEventListener("click",saveProfile);
$("changeEmailBtn").addEventListener("click",changeEmail);
$("showSignupBtn").addEventListener("click",()=>{$("signupFields").classList.toggle("hidden");$("showSignupBtn").textContent=$("signupFields").classList.contains("hidden")?"Créer un compte":"Masquer le formulaire";});
$("saveSettingsBtn").addEventListener("click",saveSettings);
$("voicePauseBtn").addEventListener("click",togglePause);$("voiceCancelBtn").addEventListener("click",()=>resetRecording("Vocal annulé."));$("voiceStopBtn").addEventListener("click",stopVoice);$("voicePlayBtn").addEventListener("click",togglePreview);$("voiceDiscardBtn").addEventListener("click",()=>resetRecording("Vocal supprimé."));$("voiceSendBtn").addEventListener("click",sendAudio);
const vp=$("voicePlayer");vp.addEventListener("play",()=>$("voicePlayBtn").textContent="⏸️");vp.addEventListener("pause",()=>$("voicePlayBtn").textContent="▶️");vp.addEventListener("ended",()=>$("voicePlayBtn").textContent="▶️");vp.addEventListener("loadedmetadata",()=>{if(isFinite(vp.duration))$("voiceDuration").textContent=fmtTime(vp.duration);});
$("archivedBtn").addEventListener("click",()=>{showArchived=!showArchived;$("archivedBtn").textContent=showArchived?"Discussions":"Archives";renderConversations();});
$("openArchivesBtn").addEventListener("click",async()=>{showArchived=true;$("archivedBtn").textContent="Discussions";await goPage("chatsPage");});
$("quickChats").addEventListener("click",()=>goPage("chatsPage"));$("quickContacts").addEventListener("click",()=>goPage("contactsPage"));
$("manageAccountBtn").addEventListener("click",()=>goPage("settingsPage"));
$("settingsChangePasswordBtn").addEventListener("click",async()=>{await goPage("profilePage");$("newPassword").focus();});
$("signOutGlobalBtn").addEventListener("click",async()=>{if(!confirm("Déconnecter BARODA MESSENGER sur tous les appareils ?"))return;try{await db.auth.signOut({scope:"global"});recordEvent("Déconnexion globale demandée");}catch(e){notify("Déconnexion globale impossible : "+e.message,"error");}});
$("clearEventsBtn").addEventListener("click",()=>{try{localStorage.removeItem(EVENTS_KEY);renderEvents();notify("Historique local effacé.","ok");}catch(e){notify("Effacement impossible : "+e.message,"error");}});
$("testNotificationBtn").addEventListener("click",async()=>{if(!("Notification" in window)){notify("Notifications non prises en charge par ce navigateur.","error");return;}if(Notification.permission==="default"){await Notification.requestPermission();}if(Notification.permission!=="granted"){notify("Autorisation de notification refusée.","error");return;}try{const registration=await navigator.serviceWorker.ready;await registration.showNotification("BARODA MESSENGER",{body:"Test de notification réussi."});}catch(e){notify("Test impossible : "+e.message,"error");return;}recordEvent("Notification locale testée");renderEvents();});
$("refreshChatsBtn").addEventListener("click",loadConversations);$("refreshContactsBtn").addEventListener("click",loadContacts);$("sendBtn").addEventListener("click",sendText);
$("chatSearch").addEventListener("input",renderConversations);
$("messageInput").addEventListener("input",()=>{if(getSettings().chatTyping&&typingChannel&&currentUser){typingChannel.send({type:"broadcast",event:"typing",payload:{user_id:currentUser.id,typing:true}});clearTimeout(typingTimer);typingTimer=setTimeout(()=>typingChannel?.send({type:"broadcast",event:"typing",payload:{user_id:currentUser.id,typing:false}}),1200);}});
$("messageInput").addEventListener("keydown",e=>{if(e.key==="Enter"&&getSettings().chatEnterToSend){e.preventDefault();sendText();}});
$("recordBtn").addEventListener("click",toggleRecording);$("createGroupBtn").addEventListener("click",createGroup);
$("attachBtn").addEventListener("click",()=>$("mediaInput").click());$("mediaInput").addEventListener("change",async e=>{const file=e.target.files?.[0];if(file)await sendMedia(file);e.target.value="";});
$("backBtn").addEventListener("click",()=>goPage("chatsPage"));
$("chatMenuBtn").addEventListener("click",openChatMenu);
function openSubpage(id){
 PAGE_IDS.forEach(p=>$(p).classList.toggle("hidden",p!==id));
 $("chatPanel").classList.add("hidden");$("bottomNav").classList.remove("hidden");
 document.querySelectorAll(".navbtn").forEach(b=>b.classList.toggle("active",b.dataset.page==="settingsPage"));
 window.scrollTo(0,0);
}
$("openHelpBtn").addEventListener("click",()=>openSubpage("helpPage"));
$("openLegalBtn").addEventListener("click",()=>openSubpage("legalPage"));
document.querySelectorAll("[data-back]").forEach(b=>b.addEventListener("click",()=>goPage(b.dataset.back)));

// ===== Appels audio et vidéo (WebRTC, signalisation Supabase Realtime) =====
// Boîte d'appel privée par utilisateur (protégée par RLS) : invitations, refus, annulations.
// Chaque appel a un canal aléatoire (UUID) pour l'offre, la réponse et les candidats ICE.
const CALL_RING_MS=45000,CALL_INVITE_MAX_AGE_MS=60000;
let callInbox=null,callChannel=null,call=null,callPc=null,callLocalStream=null,callRemoteSet=false,callPendingRemoteIce=[],callTimer=null,callStartedAt=0,callRingTimer=null;
function startCallInbox(){
 if(callInbox||!currentUser)return;
 callInbox=db.channel("call-inbox:"+currentUser.id,{config:{private:true}}).on("broadcast",{event:"signal"},({payload})=>onInboxSignal(payload)).subscribe(status=>{if(status==="CHANNEL_ERROR"||status==="TIMED_OUT")notify("Appels : signalisation interrompue. Reconnecte-toi.","error");});
}
// Envoi à la boîte d'appel d'un contact (REST, sans s'abonner à sa boîte).
async function sendInbox(userId,payload){
 const ch=db.channel("call-inbox:"+userId,{config:{private:true}});
 try{const status=await ch.send({type:"broadcast",event:"signal",payload});if(status!=="ok")throw new Error("envoi refusé ("+status+")");}
 finally{db.removeChannel(ch);}
}
function openCallChannel(callId){
 return new Promise((resolve,reject)=>{
  const ch=db.channel("call-"+callId).on("broadcast",{event:"signal"},({payload})=>onCallSignal(payload));
  ch.subscribe(status=>{if(status==="SUBSCRIBED")resolve(ch);else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT")reject(new Error("signalisation interrompue"));});
 });
}
function sendCall(payload){if(callChannel&&call)callChannel.send({type:"broadcast",event:"signal",payload:{callId:call.id,...payload}});}
async function fetchIceServers(){
 const {data,error}=await db.functions.invoke("turn-credentials",{body:{}});
 if(error||!data?.iceServers)throw new Error("serveur TURN indisponible ("+(data?.error||error?.message||"réponse vide")+")");
 return data.iceServers;
}
async function acquireMedia(video){
 callLocalStream=await navigator.mediaDevices.getUserMedia({audio:true,video:video?{facingMode:"user"}:false});
 $("callLocal").srcObject=callLocalStream;
}
function callErrorMessage(e,video){
 const n=e?.name||"";
 if(n==="NotAllowedError"||n==="PermissionDeniedError")return "Autorisation refusée : autorise le micro"+(video?" et la caméra":"")+" dans Chrome pour ce site.";
 if(n==="NotFoundError"||n==="DevicesNotFoundError")return "Micro"+(video?" ou caméra":"")+" introuvable sur cet appareil.";
 if(n==="NotReadableError"||n==="TrackStartError")return "Micro ou caméra déjà utilisé par une autre application.";
 return "Appel impossible : "+(e?.message||"erreur inconnue");
}
function createPeer(iceServers){
 const pc=new RTCPeerConnection({iceServers,bundlePolicy:"max-bundle"});
 pc.onicecandidate=e=>{if(!e.candidate||!call)return;const c=e.candidate.toJSON();if(call.remoteAnswered)sendCall({t:"ice",c});else call.pendingIce.push(c);};
 pc.ontrack=e=>{const v=$("callRemote");v.srcObject=e.streams[0]||new MediaStream([e.track]);v.play().catch(()=>{});};
 pc.onconnectionstatechange=()=>{
  if(!call||pc!==callPc)return;
  if(pc.connectionState==="connected")onCallConnected();
  else if(pc.connectionState==="failed")endCall("Connexion impossible : le réseau bloque l'appel.");
  else if(pc.connectionState==="disconnected")setCallStatus("Connexion instable…");
 };
 return pc;
}
function onCallConnected(){
 if(!call||call.state==="connected")return;
 call.state="connected";clearTimeout(callRingTimer);
 setCallStatus("Connecté");callStartedAt=Date.now();
 callTimer=setInterval(()=>$("callTimer").textContent=fmtTime((Date.now()-callStartedAt)/1000),500);
}
// Appelant : lance l'appel vers un contact de la discussion ouverte.
async function startCall(video){
 if(call){notify("Un appel est déjà en cours.","error");return;}
 const peerId=$("chatPanel").dataset.otherUserId;
 if(!activeConversation||isGroupChat||!peerId){notify("Les appels sont disponibles dans une discussion privée.","error");return;}
 if(!navigator.mediaDevices?.getUserMedia||!window.RTCPeerConnection){notify("Appels non pris en charge par ce navigateur. Utilise Chrome.","error");return;}
 call={id:crypto.randomUUID(),role:"caller",state:"preparing",video,peerId,peerName:$("chatTitle").textContent,peerAvatar:$("chatPanel").dataset.otherAvatar||null,remoteAnswered:false,pendingIce:[]};
 showCallScreen();setCallStatus("Préparation de l'appel…");
 try{
  const iceServers=await fetchIceServers();
  await acquireMedia(video);
  callPc=createPeer(iceServers);
  callLocalStream.getTracks().forEach(t=>callPc.addTrack(t,callLocalStream));
  callChannel=await openCallChannel(call.id);
  await callPc.setLocalDescription(await callPc.createOffer());
  await sendInbox(peerId,{t:"invite",callId:call.id,from:{id:currentUser.id,name:myProfile?.full_name||myProfile?.username||"Membre",avatar:myProfile?.avatar_url||null},video,offer:callPc.localDescription,sentAt:Date.now()});
  call.state="ringing";setCallStatus("Appel en cours…");
  callRingTimer=setTimeout(()=>{if(call?.state==="ringing")endCall("Pas de réponse.");},CALL_RING_MS);
 }catch(e){endCall(callErrorMessage(e,video));}
}
// Destinataire : affiche l'invitation.
function onInboxSignal(p){
 if(!p||!currentUser)return;
 if(p.t==="invite"){
  if(call){sendInbox(p.from.id,{t:"decline",callId:p.callId,reason:"busy"}).catch(()=>{});return;}
  if(Date.now()-p.sentAt>CALL_INVITE_MAX_AGE_MS)return;
  call={id:p.callId,role:"callee",state:"ringing",video:Boolean(p.video),peerId:p.from.id,peerName:p.from.name||"Membre",peerAvatar:p.from.avatar||null,offer:p.offer,remoteAnswered:true,pendingIce:[]};
  showIncoming();
  callRingTimer=setTimeout(()=>{if(call?.state==="ringing"&&call.role==="callee"){sendInbox(call.peerId,{t:"decline",callId:call.id,reason:"missed"}).catch(()=>{});hideIncoming();call=null;notify("Appel manqué.","error");}},CALL_RING_MS);
  return;
 }
 if(!call||p.callId!==call.id)return;
 if(p.t==="cancel"&&call.role==="callee"&&call.state==="ringing"){clearTimeout(callRingTimer);hideIncoming();call=null;notify("Appel manqué.","error");}
 if(p.t==="decline"&&call.role==="caller")endCall(p.reason==="busy"?"Occupé, réessaie plus tard.":"Appel refusé.",{notifyPeer:false});
}
// Destinataire : accepte, ouvre le canal, puis répond.
async function acceptCall(){
 const c=call;if(!c||c.role!=="callee"||c.state!=="ringing")return;
 clearTimeout(callRingTimer);hideIncoming();showCallScreen();setCallStatus("Connexion…");c.state="connecting";
 try{
  const iceServers=await fetchIceServers();
  await acquireMedia(c.video);
  callPc=createPeer(iceServers);
  callLocalStream.getTracks().forEach(t=>callPc.addTrack(t,callLocalStream));
  await callPc.setRemoteDescription(c.offer);callRemoteSet=true;
  callChannel=await openCallChannel(c.id);
  await callPc.setLocalDescription(await callPc.createAnswer());
  sendCall({t:"answer",sdp:callPc.localDescription});
  for(const cand of callPendingRemoteIce.splice(0))await callPc.addIceCandidate(cand).catch(()=>{});
 }catch(e){endCall(callErrorMessage(e,c.video));}
}
function declineIncoming(){
 const c=call;if(!c||c.role!=="callee"||c.state!=="ringing")return;
 clearTimeout(callRingTimer);hideIncoming();call=null;
 sendInbox(c.peerId,{t:"decline",callId:c.id,reason:"declined"}).catch(()=>{});
}
// Canal d'appel : réponse, candidats ICE et fin d'appel.
async function onCallSignal(p){
 if(!call||!p||p.callId!==call.id)return;
 if(p.t==="answer"&&call.role==="caller"&&!call.remoteAnswered){
  try{
   await callPc.setRemoteDescription(p.sdp);callRemoteSet=true;call.remoteAnswered=true;clearTimeout(callRingTimer);setCallStatus("Connexion…");
   for(const c of call.pendingIce.splice(0))sendCall({t:"ice",c});
   for(const cand of callPendingRemoteIce.splice(0))await callPc.addIceCandidate(cand).catch(()=>{});
  }catch(e){endCall("Réponse invalide : "+e.message);}
 }else if(p.t==="ice"&&callPc){
  if(callRemoteSet)await callPc.addIceCandidate(p.c).catch(()=>{});else callPendingRemoteIce.push(p.c);
 }else if(p.t==="end")endCall("L'autre personne a terminé l'appel.",{notifyPeer:false});
}
function hideIncoming(){$("incoming").classList.add("hidden");}
function showIncoming(){
 $("incomingKind").textContent=call.video?"Appel vidéo entrant":"Appel audio entrant";$("incomingName").textContent=call.peerName;
 setAvatar($("incomingAvatar"),call.peerAvatar,call.peerName);$("incoming").classList.remove("hidden");
}
function showCallScreen(){
 $("callScreen").classList.remove("hidden");$("callName").textContent=call.peerName;setAvatar($("callAvatar"),call.peerAvatar,call.peerName);
 $("callRemote").classList.toggle("hidden",!call.video);$("callLocal").classList.toggle("hidden",!call.video);$("callCamBtn").classList.toggle("hidden",!call.video);
 $("callTimer").textContent="00:00";$("callMicBtn").textContent="🎙️";$("callCamBtn").textContent="📷";
}
function setCallStatus(t){$("callStatus").textContent=t;}
// Fin d'appel : prévient l'autre personne, libère micro et caméra, ferme la connexion.
function endCall(reason="",opts={}){
 const {notifyPeer=true,silent=false}=opts;const c=call;
 if(c&&notifyPeer){
  if(c.role==="caller"&&c.state==="ringing")sendInbox(c.peerId,{t:"cancel",callId:c.id}).catch(()=>{});
  else if(c.role==="caller"||c.state==="connected"||c.state==="connecting")sendCall({t:"end"});
 }
 clearTimeout(callRingTimer);clearInterval(callTimer);callTimer=null;
 if(callPc){callPc.onicecandidate=null;callPc.ontrack=null;callPc.onconnectionstatechange=null;callPc.close();callPc=null;}
 if(callLocalStream){callLocalStream.getTracks().forEach(t=>t.stop());callLocalStream=null;}
 if(callChannel){db.removeChannel(callChannel);callChannel=null;}
 if(c&&c.state==="connected"&&callStartedAt){const min=Math.max(1,Math.round((Date.now()-callStartedAt)/60000));recordEvent("Appel "+(c.video?"vidéo":"audio")+" terminé ("+min+" min)");}
 callStartedAt=0;callRemoteSet=false;callPendingRemoteIce=[];call=null;
 $("callScreen").classList.add("hidden");hideIncoming();$("callRemote").srcObject=null;$("callLocal").srcObject=null;
 if(reason&&!silent)notify(reason,reason.startsWith("Appel")||reason.startsWith("Autorisation")||reason.startsWith("Connexion")||reason.startsWith("Micro")?"error":"ok");
}
function toggleMic(){const t=callLocalStream?.getAudioTracks()[0];if(!t)return;t.enabled=!t.enabled;$("callMicBtn").textContent=t.enabled?"🎙️":"🔇";$("callMicBtn").setAttribute("aria-label",t.enabled?"Couper le micro":"Activer le micro");}
function toggleCam(){const t=callLocalStream?.getVideoTracks()[0];if(!t)return;t.enabled=!t.enabled;$("callCamBtn").textContent=t.enabled?"📷":"🚫";$("callCamBtn").setAttribute("aria-label",t.enabled?"Désactiver la caméra":"Activer la caméra");}
$("callAudioBtn").addEventListener("click",()=>startCall(false));
$("callVideoBtn").addEventListener("click",()=>startCall(true));
$("callEndBtn").addEventListener("click",()=>endCall(call?.state==="ringing"&&call.role==="caller"?"Appel annulé.":"Appel terminé."));
$("callMicBtn").addEventListener("click",toggleMic);$("callCamBtn").addEventListener("click",toggleCam);
$("incomingAccept").addEventListener("click",acceptCall);$("incomingDecline").addEventListener("click",declineIncoming);
$("sheetClose").addEventListener("click",closeSheet);
$("contactSearch").addEventListener("input",filterContacts);
bindNavigation();
applySettings();
if(!db){
 notify("Supabase est indisponible. Vérifie la connexion au CDN Supabase.","error");
 showAuth();
}else{
 (async()=>{const {data,error}=await db.auth.getSession();if(error){notify("Session impossible à charger : "+error.message,"error");return;}if(data.session?.user)await enterApp(data.session.user);else showAuth();})();
 navigator.serviceWorker?.addEventListener("message",e=>{if(e.data?.type==="open"&&currentUser)openFromLink(e.data.url);});
 db.auth.onAuthStateChange((event)=>{if(event==="PASSWORD_RECOVERY"){if(currentUser)showRecovery();else recoveryPending=true;}if(event==="SIGNED_OUT"){if(presenceChannel){db.removeChannel(presenceChannel);presenceChannel=null;}currentUser=null;myProfile=null;activeConversation=null;convCache=[];setConnected(false);showAuth();}});
}
})();

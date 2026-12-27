(() => {
"use strict";
const VOICE_BUCKET = "voice-messages", MEDIA_BUCKET = "chat-media";
const config=window.LOVE_MESSENGER_CONFIG||{};
const db=window.supabase&&config.supabaseUrl&&config.supabasePublishableKey
 ?window.supabase.createClient(config.supabaseUrl,config.supabasePublishableKey)
 :null;
const $ = id => document.getElementById(id);
let currentUser=null,myProfile=null,activeConversation=null;
let messageChannel=null,readChannel=null,reactionChannel=null,recorder=null,recordingStream=null,audioChunks=[],pendingAudio=null;
let contactsCache=[],loadingMessages=false,refreshQueued=false,presenceChannel=null,typingChannel=null,typingTimer=null,typingHideTimer=null;
let onlineUserIds=new Set(),reactionSchemaWarningShown=false;
const REACTIONS=["❤️","😂","👍","😮","😢"];

function escapeHtml(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function notify(message,type=""){const el=$("notice"),item=document.createElement("div");item.className="status "+type;item.textContent=message;el.replaceChildren(item);setTimeout(()=>{if(el.firstChild===item)el.replaceChildren();},5000);}
function setConnected(on){$("connectionState").textContent=on?"Connecté":"Hors ligne";$("connectionState").style.color=on?"#b8f0c2":"#aaa";}
function showPage(page){["chatsPage","contactsPage","profilePage","settingsPage"].forEach(id=>$(id).classList.toggle("hidden",id!==page));$("chatPanel").classList.add("hidden");document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.page===page));}
function showApp(){$("authView").classList.add("hidden");$("appView").classList.remove("hidden");$("bottomNav").classList.remove("hidden");showPage("chatsPage");}
function showAuth(){$("authView").classList.remove("hidden");$("appView").classList.add("hidden");$("bottomNav").classList.add("hidden");$("chatPanel").classList.add("hidden");}
async function cleanRealtime(){for(const ch of [messageChannel,readChannel,reactionChannel,typingChannel])if(ch)await db.removeChannel(ch);messageChannel=null;readChannel=null;reactionChannel=null;typingChannel=null;$("typingHint").textContent="";}
function updatePresenceDisplay(){
 renderContacts(contactsCache);
 const otherId=activeConversation?$("chatPanel").dataset.otherUserId:null;
 if($("chatPresence"))$("chatPresence").textContent=otherId?(onlineUserIds.has(otherId)?"En ligne":"Hors ligne"):"LOVE Messenger";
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
async function ensureProfile(user){
 const {data,error}=await db.from("profiles").select("*").eq("id",user.id).maybeSingle();if(error)throw error;if(data)return data;
 const meta=user.user_metadata||{},raw=(meta.username||user.email?.split("@")[0]||"membre").toLowerCase().replace(/[^a-z0-9_]/g,"").slice(0,20)||"membre";
 const username=raw+"_"+user.id.replace(/-/g,"").slice(0,6);
 const {data:created,error:insertError}=await db.from("profiles").insert({id:user.id,username,full_name:meta.full_name||user.email?.split("@")[0]||"Membre"}).select("*").single();if(insertError)throw insertError;return created;
}
async function loadMyProfile(){
 myProfile=await ensureProfile(currentUser);$("welcomeName").textContent="Bonjour, "+(myProfile.full_name||myProfile.username||"membre");$("myUsername").textContent="@"+(myProfile.username||"");
 $("profileFullName").value=myProfile.full_name||"";$("profileUsername").value=myProfile.username||"";$("profileAvatarUrl").value=myProfile.avatar_url||"";
 $("profileDisplayName").textContent=myProfile.full_name||"Membre";$("profileDisplayUsername").textContent="@"+(myProfile.username||"");
 const preview=$("profileAvatarPreview");preview.replaceChildren();if(myProfile.avatar_url){const img=document.createElement("img");img.className="avatar";img.src=myProfile.avatar_url;img.alt="Photo de profil";img.onerror=()=>{preview.textContent="♥";};preview.appendChild(img);}else preview.textContent=(myProfile.full_name||myProfile.username||"♥").slice(0,1).toUpperCase();
}
async function enterApp(user){currentUser=user;try{await loadMyProfile();showApp();await loadContacts();await loadConversations();await startPresence();setConnected(true);recordEvent("Connexion réussie");}catch(e){notify("Erreur de chargement : "+e.message,"error");}}
async function loadContacts(){
 const {data,error}=await db.from("profiles").select("id,username,full_name,avatar_url").neq("id",currentUser.id).order("username");if(error){$("contactList").textContent="Erreur : "+error.message;return;}contactsCache=data||[];renderContacts(contactsCache);
}
function renderContacts(items){
 const box=$("contactList");box.replaceChildren();if(!items.length){box.innerHTML='<div class="empty">Aucun autre utilisateur trouvé.</div>';return;}
 items.forEach(p=>{ const row=document.createElement("div");row.className="user";const av=document.createElement("div");av.className="avatar";av.textContent=(p.full_name||p.username||"?").slice(0,1).toUpperCase();
 if(p.avatar_url){const img=document.createElement("img");img.className="avatar";img.src=p.avatar_url;img.alt="";img.onerror=()=>img.replaceWith(av);row.appendChild(img);}else row.appendChild(av);
 const info=document.createElement("div");info.className="user-info";const name=document.createElement("strong");name.textContent=p.full_name||p.username||"Utilisateur";const uname=document.createElement("small");uname.textContent="@"+(p.username||"");info.append(name,uname);const pill=document.createElement("span");pill.className="pill";pill.textContent=onlineUserIds.has(p.id)?"En ligne":"Écrire";row.append(info,pill);row.addEventListener("click",()=>openPrivateChat(p));box.appendChild(row);});
}
async function openPrivateChat(profile){
 notify("Ouverture de la discussion…");const {data,error}=await db.rpc("create_private_conversation",{target_user_id:profile.id});if(error){notify("Impossible d'ouvrir la discussion : "+error.message,"error");return;}if(!data){notify("La discussion n'a pas été créée.","error");return;}
 await openConversationFromList({id:data,name:profile.full_name||profile.username||"Discussion privée",is_group:false,_otherUserId:profile.id});
}
async function loadConversations(){
 const box=$("chatList");box.textContent="Chargement des discussions…";const {data:members,error}=await db.from("conversation_members").select("conversation_id").eq("user_id",currentUser.id);if(error){box.textContent="Erreur : "+error.message;return;}
 const ids=[...new Set((members||[]).map(x=>x.conversation_id))];if(!ids.length){box.innerHTML='<div class="empty">Aucune discussion. Ouvre Contacts pour commencer.</div>';return;}
 const {data:convs,error:convError}=await db.from("conversations").select("id,name,is_group,created_at").in("id",ids).order("created_at",{ascending:false});if(convError){box.textContent="Erreur : "+convError.message;return;}box.replaceChildren();
 for(const conv of convs||[]){let title=conv.name||(conv.is_group?"Groupe":"Discussion privée"),otherUserId=null;
  if(!conv.is_group){const {data:others}=await db.from("conversation_members").select("user_id").eq("conversation_id",conv.id).neq("user_id",currentUser.id).limit(1);otherUserId=others?.[0]?.user_id||null;if(otherUserId){const {data:p}=await db.from("profiles").select("full_name,username").eq("id",otherUserId).maybeSingle();if(p)title=p.full_name||p.username||title;}}
  const row=document.createElement("div");row.className="user";const av=document.createElement("div");av.className="avatar";av.textContent=conv.is_group?"G":"♥";const info=document.createElement("div");info.className="user-info";const name=document.createElement("strong");name.textContent=title;const sub=document.createElement("small");sub.textContent=conv.is_group?"Groupe":"Discussion privée";info.append(name,sub);const pill=document.createElement("span");pill.className="pill";pill.textContent="Ouvrir";row.append(av,info,pill);row.addEventListener("click",()=>openConversationFromList({...conv,_title:title,_otherUserId:otherUserId}));box.appendChild(row);
 }
}
async function createGroup(){
 const raw=prompt("Entre les identifiants des membres, séparés par des virgules (sans @).");if(raw===null)return;const usernames=[...new Set(raw.split(",").map(x=>x.trim().replace(/^@/,"")).filter(Boolean))];if(!usernames.length){notify("Ajoute au moins un membre.","error");return;}
 const groupName=prompt("Nom du groupe :");if(!groupName?.trim()){notify("Le nom du groupe est obligatoire.","error");return;}
 const {data:people,error:peopleError}=await db.from("profiles").select("id,username").in("username",usernames);if(peopleError){notify("Recherche des membres impossible : "+peopleError.message,"error");return;}
 const found=new Set((people||[]).map(p=>p.username));const missing=usernames.filter(u=>!found.has(u));if(missing.length){notify("Identifiants introuvables : "+missing.join(", "),"error");return;}
 const {data,error}=await db.rpc("create_group_conversation",{group_name:groupName.trim(),member_ids:(people||[]).map(p=>p.id)});if(error){notify("Création du groupe impossible : "+error.message,"error");return;}
 notify("Groupe créé.","ok");await loadConversations();await openConversationFromList({id:data,name:groupName.trim(),is_group:true});
}
async function openConversationFromList(conv){
 await cleanRealtime();activeConversation=conv.id;$("chatPanel").dataset.otherUserId=conv._otherUserId||"";$("chatTitle").textContent=conv._title||conv.name||"Groupe";["chatsPage","contactsPage","profilePage"].forEach(id=>$(id).classList.add("hidden"));$("chatPanel").classList.remove("hidden");updatePresenceDisplay();await loadMessages();subscribeMessages();
}
async function sendMedia(file){
 if(!file||!activeConversation)return;if(file.size>10*1024*1024){notify("Fichier trop volumineux : maximum 10 Mo.","error");return;}
 const allowed=["image/jpeg","image/png","image/webp","image/gif","application/pdf","text/plain","application/zip"];if(!allowed.includes(file.type)){notify("Format non pris en charge. Utilise une image, un PDF, un fichier texte ou ZIP.","error");return;}
 const safeName=file.name.replace(/[^a-zA-Z0-9._-]/g,"_").slice(-80)||"fichier",path=activeConversation+"/"+currentUser.id+"/"+Date.now()+"_"+safeName;notify("Envoi du fichier…");
 const {error:uploadError}=await db.storage.from(MEDIA_BUCKET).upload(path,file,{contentType:file.type,upsert:false});if(uploadError){notify("Échec de l'envoi : "+uploadError.message,"error");return;}
 const type=file.type.startsWith("image/")?"image":"file";const {error}=await db.from("messages").insert({conversation_id:activeConversation,sender_id:currentUser.id,content:path,message_type:type});if(error){notify("Fichier envoyé, mais message non enregistré : "+error.message,"error");return;}notify("Fichier envoyé.","ok");await loadMessages();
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
  box.replaceChildren();
  for(const msg of data||[]){const bubble=document.createElement("div");bubble.className="bubble"+(msg.sender_id===currentUser.id?" mine":"");
   if(msg.message_type==="audio"){const caption=document.createElement("div");caption.textContent="🎙️ Message vocal";bubble.appendChild(caption);const {data:audioData,error:audioError}=await db.storage.from(VOICE_BUCKET).createSignedUrl(msg.content,3600);if(!audioError&&audioData?.signedUrl){const audio=document.createElement("audio");audio.controls=true;audio.preload="none";audio.src=audioData.signedUrl;bubble.appendChild(audio);}else{const u=document.createElement("small");u.textContent="Vocal indisponible";bubble.appendChild(u);}}
   else if(msg.message_type==="image"||msg.message_type==="file"){const {data:fileData,error:fileError}=await db.storage.from(MEDIA_BUCKET).createSignedUrl(msg.content,3600);if(!fileError&&fileData?.signedUrl){if(msg.message_type==="image"){const img=document.createElement("img");img.src=fileData.signedUrl;img.alt="Image reçue";img.loading="lazy";bubble.appendChild(img);}else{const a=document.createElement("a");a.href=fileData.signedUrl;a.target="_blank";a.rel="noopener";a.textContent="📎 Ouvrir le fichier";bubble.appendChild(a);}}else{const u=document.createElement("small");u.textContent="Fichier indisponible";bubble.appendChild(u);}}
   else{const content=document.createElement("div");content.textContent=msg.content||"";bubble.appendChild(content);}
   const meta=document.createElement("div");meta.className="message-meta";const time=document.createElement("small");time.textContent=new Date(msg.created_at).toLocaleString("fr-FR",{hour:"2-digit",minute:"2-digit",day:"2-digit",month:"2-digit"});meta.appendChild(time);
   if(msg.sender_id===currentUser.id){const tick=document.createElement("span");tick.className="readmark";tick.textContent=readSet.has(msg.id)?"✓✓":"✓";tick.title=readSet.has(msg.id)?"Lu":"Envoyé";meta.appendChild(tick);}bubble.appendChild(meta);renderMessageReactions(bubble,msg,reactionsByMessage.get(msg.id)||[]);box.appendChild(bubble);
  }
  box.scrollTop=box.scrollHeight;
 }catch(e){box.textContent="Erreur de lecture : "+e.message;}finally{loadingMessages=false;if(refreshQueued){refreshQueued=false;queueMessageRefresh();}}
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
 try{const {error}=await db.from("messages").insert({conversation_id:activeConversation,sender_id:currentUser.id,content,message_type:"text"});if(error)throw error;input.value="";await loadMessages();}
 catch(e){notify("Erreur d'envoi : "+e.message,"error");}finally{$("sendBtn").disabled=false;}
}
async function toggleRecording(){
 const button=$("recordBtn"),hint=$("recordHint");
 // Un seul bouton : Enregistrer → Pause → Envoyer. En cas d'échec, il devient Réessayer.
 if(pendingAudio&&!recorder){await sendAudio();return;}
 if(recorder&&recorder.state==="recording"){
  recorder.pause();button.disabled=false;button.className="primary";button.textContent="➤ Envoyer le vocal";hint.textContent="Pause. Appuie encore une fois pour envoyer le vocal.";return;
 }
 if(recorder&&recorder.state==="paused"){
  button.disabled=true;button.textContent="Préparation…";hint.textContent="Préparation du vocal…";recorder.stop();return;
 }
 if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){notify("Enregistrement vocal non pris en charge. Ouvre LOVE Messenger en HTTPS avec Chrome.","error");return;}
 if(!activeConversation||!currentUser){notify("Ouvre d'abord une discussion.","error");return;}
 try{
  recordingStream=await navigator.mediaDevices.getUserMedia({audio:true});audioChunks=[];pendingAudio=null;
  let opts={};if(MediaRecorder.isTypeSupported("audio/webm;codecs=opus"))opts.mimeType="audio/webm;codecs=opus";else if(MediaRecorder.isTypeSupported("audio/webm"))opts.mimeType="audio/webm";
  recorder=new MediaRecorder(recordingStream,opts);
  const activeRecorder=recorder;
  activeRecorder.ondataavailable=e=>{if(e.data?.size)audioChunks.push(e.data);};
  activeRecorder.onerror=()=>{stopTracks();recorder=null;button.disabled=false;button.className="secondary";button.textContent="🎙️ Enregistrer un vocal";hint.textContent="Erreur d'enregistrement. Réessaie.";};
  activeRecorder.onstop=async()=>{
   const mime=activeRecorder.mimeType||"audio/webm";pendingAudio=new Blob(audioChunks,{type:mime});stopTracks();recorder=null;
   if(pendingAudio.size){await sendAudio();}
   else{button.disabled=false;button.className="secondary";button.textContent="🎙️ Enregistrer un vocal";hint.textContent="Aucun son enregistré.";}
  };
  activeRecorder.start();button.className="secondary";button.textContent="⏸ Pause";hint.textContent="Enregistrement en cours… Appuie pour mettre en pause, puis encore une fois pour envoyer.";
 }catch(e){stopTracks();recorder=null;button.disabled=false;button.className="secondary";button.textContent="🎙️ Enregistrer un vocal";notify("Microphone inaccessible : "+e.message,"error");}
}
async function sendAudio(){
 if(!pendingAudio||!activeConversation||!currentUser)return;const button=$("recordBtn");button.disabled=true;button.className="secondary";button.textContent="Envoi…";$("recordHint").textContent="Envoi du vocal…";
 const path=activeConversation+"/"+currentUser.id+"/"+Date.now()+"."+(pendingAudio.type.includes("mp4")?"m4a":"webm");
 try{
  const {error:uploadError}=await db.storage.from(VOICE_BUCKET).upload(path,pendingAudio,{contentType:pendingAudio.type||"audio/webm",upsert:false});if(uploadError)throw uploadError;
  const {error}=await db.from("messages").insert({conversation_id:activeConversation,sender_id:currentUser.id,content:path,message_type:"audio"});if(error){await db.storage.from(VOICE_BUCKET).remove([path]);throw error;}
  pendingAudio=null;button.disabled=false;button.className="secondary";button.textContent="🎙️ Enregistrer un vocal";$("recordHint").textContent="Vocal envoyé !";await loadMessages();
 }catch(e){notify("Erreur d'envoi audio : "+e.message,"error");button.disabled=false;button.className="primary";button.textContent="↻ Réessayer l'envoi";$("recordHint").textContent="Le vocal est conservé. Appuie sur Réessayer pour le renvoyer.";}
}
async function saveProfile(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 const full_name=$("profileFullName").value.trim(),username=$("profileUsername").value.trim().replace(/^@/,""),avatar_url=$("profileAvatarUrl").value.trim(),file=$("profileAvatarFile").files?.[0];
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
 $("forgotPasswordBtn").disabled=true;try{const {error}=await db.auth.resetPasswordForEmail(email,{redirectTo:location.href});if(error)throw error;notify("E-mail de réinitialisation envoyé si cette adresse existe. Vérifie ta boîte de réception.","ok");}catch(e){notify("Impossible d'envoyer le lien : "+e.message,"error");}finally{$("forgotPasswordBtn").disabled=false;}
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
 const full_name=$("signupName").value.trim(),username=$("signupUsername").value.trim().replace(/^@/,""),email=$("signupEmail").value.trim(),password=$("signupPassword").value;
 if(!full_name||!username||!email||!password){notify("Remplis tous les champs.","error");return;}if(!/^[a-zA-Z0-9_]{3,30}$/.test(username)){notify("Identifiant : 3 à 30 caractères, lettres, chiffres ou _.","error");return;}if(password.length<6){notify("Le mot de passe doit contenir au moins 6 caractères.","error");return;}
 $("signupBtn").disabled=true;try{const {data,error}=await db.auth.signUp({email,password,options:{data:{full_name,username},emailRedirectTo:location.href}});if(error)throw error;if(data.session&&data.user)await enterApp(data.user);else notify("Compte créé. Vérifie ta boîte e-mail et confirme ton inscription avant de te connecter.","ok");}catch(e){notify(e.message,"error");}finally{$("signupBtn").disabled=false;}
}
async function login(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 const email=$("loginEmail").value.trim(),password=$("loginPassword").value;if(!email||!password){notify("Saisis ton e-mail et ton mot de passe.","error");return;}
 $("loginBtn").disabled=true;try{const {data,error}=await db.auth.signInWithPassword({email,password});if(error)throw error;await enterApp(data.user);}catch(e){notify(e.message,"error");}finally{$("loginBtn").disabled=false;}
}
async function logout(){
 if(!db){notify("Supabase est indisponible.","error");return;}
 await cleanRealtime();if(presenceChannel){await db.removeChannel(presenceChannel);presenceChannel=null;}onlineUserIds.clear();stopTracks();const {error}=await db.auth.signOut();if(error){notify("Erreur de déconnexion : "+error.message,"error");return;}currentUser=null;myProfile=null;activeConversation=null;$("chatPanel").dataset.otherUserId="";setConnected(false);showAuth();
}
const SETTINGS_KEY="love-messenger-settings",EVENTS_KEY="love-messenger-events";
function getSettings(){
 const defaults={privacyHideEmail:true,privacyPresence:true,privacyReadReceipts:true,mutedConversationIds:"",chatEnterToSend:true,chatTyping:true,appearanceTheme:"dark",appearanceCompact:false,notificationsEnabled:false};
 try{return {...defaults,...JSON.parse(localStorage.getItem(SETTINGS_KEY)||"{}")};}catch(e){return defaults;}
}
function applySettings(){
 const s=getSettings();
 document.body.classList.toggle("theme-night",s.appearanceTheme==="night");
 document.body.classList.toggle("compact",Boolean(s.appearanceCompact));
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
 $("mutedConversationIds").value=s.mutedConversationIds||"";
 $("chatEnterToSend").checked=Boolean(s.chatEnterToSend);
 $("chatTyping").checked=Boolean(s.chatTyping);
 $("appearanceTheme").value=s.appearanceTheme||"dark";
 $("appearanceCompact").checked=Boolean(s.appearanceCompact);
 $("notificationsEnabled").checked=Boolean(s.notificationsEnabled)&&"Notification" in window&&Notification.permission==="granted";
 $("deviceName").textContent=navigator.userAgentData?.platform||navigator.platform||"Cet appareil";
 $("deviceDetails").textContent=navigator.userAgent.slice(0,100);
 renderEvents();
 applySettings();
}
async function saveSettings(){
 const s={
  privacyHideEmail:$("privacyHideEmail").checked,privacyPresence:$("privacyPresence").checked,privacyReadReceipts:$("privacyReadReceipts").checked,
  mutedConversationIds:$("mutedConversationIds").value.trim(),chatEnterToSend:$("chatEnterToSend").checked,chatTyping:$("chatTyping").checked,
  appearanceTheme:$("appearanceTheme").value,appearanceCompact:$("appearanceCompact").checked,notificationsEnabled:$("notificationsEnabled").checked
 };
 if(s.notificationsEnabled&&"Notification" in window&&Notification.permission==="default"){
  try{await Notification.requestPermission();}catch(e){s.notificationsEnabled=false;}
 }
 if(s.notificationsEnabled&&"Notification" in window&&Notification.permission!=="granted")s.notificationsEnabled=false;
 $("notificationsEnabled").checked=s.notificationsEnabled;
 try{localStorage.setItem(SETTINGS_KEY,JSON.stringify(s));applySettings();await startPresence();recordEvent("Paramètres enregistrés");renderEvents();notify("Paramètres enregistrés.","ok");}
 catch(e){notify("Impossible d'enregistrer les paramètres : "+e.message,"error");}
}
function bindNavigation(){
 document.querySelectorAll("[data-page]").forEach(btn=>btn.addEventListener("click",async()=>{if(!currentUser)return;await cleanRealtime();activeConversation=null;showPage(btn.dataset.page);if(btn.dataset.page==="chatsPage")await loadConversations();if(btn.dataset.page==="contactsPage")await loadContacts();if(btn.dataset.page==="profilePage")await loadMyProfile();if(btn.dataset.page==="settingsPage")loadSettings();}));
}
$("loginBtn").addEventListener("click",login);$("forgotPasswordBtn").addEventListener("click",resetPassword);$("changePasswordBtn").addEventListener("click",changePassword);$("signupBtn").addEventListener("click",signup);$("logoutBtn").addEventListener("click",logout);$("saveProfileBtn").addEventListener("click",saveProfile);
$("changeEmailBtn").addEventListener("click",changeEmail);
$("showSignupBtn").addEventListener("click",()=>{$("signupFields").classList.toggle("hidden");$("showSignupBtn").textContent=$("signupFields").classList.contains("hidden")?"Créer un compte":"Masquer le formulaire";});
$("saveSettingsBtn").addEventListener("click",saveSettings);
$("saveListsBtn").addEventListener("click",saveSettings);
$("settingsChangePasswordBtn").addEventListener("click",()=>{showPage("profilePage");document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.page==="profilePage"));$("newPassword").focus();});
$("signOutGlobalBtn").addEventListener("click",async()=>{if(!confirm("Déconnecter LOVE Messenger sur tous les appareils ?"))return;try{await db.auth.signOut({scope:"global"});recordEvent("Déconnexion globale demandée");}catch(e){notify("Déconnexion globale impossible : "+e.message,"error");}});
$("clearEventsBtn").addEventListener("click",()=>{try{localStorage.removeItem(EVENTS_KEY);renderEvents();notify("Historique local effacé.","ok");}catch(e){notify("Effacement impossible : "+e.message,"error");}});
$("testNotificationBtn").addEventListener("click",async()=>{if(!("Notification" in window)){notify("Notifications non prises en charge par ce navigateur.","error");return;}if(Notification.permission==="default"){await Notification.requestPermission();}if(Notification.permission!=="granted"){notify("Autorisation de notification refusée.","error");return;}new Notification("LOVE Messenger",{body:"Test de notification réussi."});recordEvent("Notification locale testée");renderEvents();});
$("refreshChatsBtn").addEventListener("click",loadConversations);$("sendBtn").addEventListener("click",sendText);
$("messageInput").addEventListener("input",()=>{if(getSettings().chatTyping&&typingChannel&&currentUser){typingChannel.send({type:"broadcast",event:"typing",payload:{user_id:currentUser.id,typing:true}});clearTimeout(typingTimer);typingTimer=setTimeout(()=>typingChannel?.send({type:"broadcast",event:"typing",payload:{user_id:currentUser.id,typing:false}}),1200);}});
$("messageInput").addEventListener("keydown",e=>{if(e.key==="Enter"&&getSettings().chatEnterToSend){e.preventDefault();sendText();}});
$("recordBtn").addEventListener("click",toggleRecording);$("createGroupBtn").addEventListener("click",createGroup);
$("attachBtn").addEventListener("click",()=>$("mediaInput").click());$("mediaInput").addEventListener("change",async e=>{const file=e.target.files?.[0];if(file)await sendMedia(file);e.target.value="";});
$("backBtn").addEventListener("click",async()=>{await cleanRealtime();activeConversation=null;showPage("chatsPage");await loadConversations();});
$("contactSearch").addEventListener("input",()=>{const q=$("contactSearch").value.toLowerCase().trim();renderContacts(contactsCache.filter(p=>(p.username||"").toLowerCase().includes(q)||(p.full_name||"").toLowerCase().includes(q)));});
bindNavigation();
applySettings();
if(!db){
 notify("Supabase est indisponible. Vérifie la connexion au CDN Supabase.","error");
 showAuth();
}else{
 (async()=>{const {data,error}=await db.auth.getSession();if(error){notify("Session impossible à charger : "+error.message,"error");return;}if(data.session?.user)await enterApp(data.session.user);else showAuth();})();
 db.auth.onAuthStateChange((event)=>{if(event==="SIGNED_OUT"){if(presenceChannel){db.removeChannel(presenceChannel);presenceChannel=null;}currentUser=null;myProfile=null;activeConversation=null;setConnected(false);showAuth();}});
}
})();

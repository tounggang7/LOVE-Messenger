// Test de l'interface avec un Supabase simulé (aucun réseau).
const {chromium}=require('/opt/npm-tools/node_modules/playwright');const fs=require('fs'),path=require('path');
const mock=`window.__log=[];(()=>{const U=new URLSearchParams(location.search).get('u')||'u1';const me=U==='u2'?{id:'u2',email:'bob@test.io'}:{id:'u1',email:'alice@test.io'};
const T={profiles:[{id:'u1',username:'alice',full_name:'Alice'},{id:'u2',username:'bob',full_name:'Bob'}],conversations:[{id:'c1',is_group:false,created_at:'2026-01-01'}],conversation_members:[{conversation_id:'c1',user_id:'u1'},{conversation_id:'c1',user_id:'u2'}],
messages:[{id:'m1',conversation_id:'c1',sender_id:'u2',content:'Salut',message_type:'text',created_at:'2026-01-02'},{id:'m2',conversation_id:'c1',sender_id:'u1',content:'Coucou',message_type:'text',created_at:'2026-01-03'}],message_reads:[],message_reactions:[],conversation_preferences:[],push_mutes:[],contacts:[],push_subscriptions:[]};
let n=10;const q=t=>{let rows=()=>T[t].filter(r=>f.every(x=>x(r))),f=[],op='select',val,one=false;const o={select(){return o},eq(k,v){f.push(r=>r[k]===v);return o},neq(k,v){f.push(r=>r[k]!==v);return o},in(k,v){f.push(r=>v.includes(r[k]));return o},order(){return o},limit(){return o},single(){one=true;return o},maybeSingle(){one=true;return o},
insert(v){op='insert';val=[].concat(v).map(x=>({id:'x'+n++,created_at:new Date().toISOString(),...x}));return o},upsert(v){op='upsert';val=v;return o},update(v){op='update';val=v;return o},delete(){op='delete';return o},
then(res){let data;if(op==='insert'){T[t].push(...val);data=val}else if(op==='upsert'){const i=T[t].findIndex(r=>['user_id','conversation_id','message_id'].every(k=>r[k]===val[k]));i<0?T[t].push(val):Object.assign(T[t][i],val);data=[val]}else if(op==='delete'){data=rows();T[t]=T[t].filter(r=>!data.includes(r))}else{data=rows();if(op==='update')data.forEach(r=>Object.assign(r,val))}res({data:one?data[0]||null:data,error:null})}};return o};
const bc=new BroadcastChannel('barodaSim');const ch=(name)=>{const hs=[];const c={on(type,filter,cb){hs.push({type,filter,cb});return c},subscribe(cb){bc.addEventListener('message',e=>{if(e.data.topic!==name)return;for(const h of hs)if(h.type==='broadcast'&&(!h.filter||h.filter.event===e.data.event))h.cb({payload:e.data.payload});});setTimeout(()=>cb&&cb('SUBSCRIBED'),0);return c},track:async()=>{},presenceState:()=>({}),send(msg){bc.postMessage({topic:name,event:msg.event,payload:JSON.parse(JSON.stringify(msg.payload))});return Promise.resolve('ok')}};return c};
window.supabase={createClient:()=>({from:q,channel:ch,removeChannel:async()=>{},rpc:async(f,a)=>{__log.push(f);if(f==='edit_message')Object.assign(T.messages.find(m=>m.id===a.p_message_id),{content:a.p_content,edited_at:'x'});if(f==='delete_message')Object.assign(T.messages.find(m=>m.id===a.p_message_id),{content:'',deleted_at:'x'});return{data:'c1',error:null}},functions:{invoke:async(name)=>{__log.push(name);if(name==='turn-credentials'){if(window.__turnFail)return{data:null,error:{message:'Failed to send'}};return{data:{iceServers:[{urls:'stun:stun.l.google.com:19302'}]},error:null};}return{data:{},error:null}}},
storage:{from:()=>({upload:async(p)=>{__log.push('upload '+p.split('.').pop());return{error:null}},createSignedUrl:async()=>({data:{signedUrl:'data:,x?t=1'}})})},
auth:{getSession:async()=>({data:{session:{user:me}}}),onAuthStateChange(){},signOut:async()=>({})}})};})();`;

(async()=>{const b=await chromium.launch({args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--disable-features=WebRtcHideLocalIpsWithMdns']});
const ctx=await b.newContext({viewport:{width:360,height:780},permissions:['microphone','camera'],serviceWorkers:'block'});
const routeFor=async(page)=>{await page.route('**/*',r=>{const u=new URL(r.request().url());if(u.host==='cdn.jsdelivr.net')return r.fulfill({body:mock,contentType:'application/javascript'});if(u.host!=='app.test')return r.abort();const f=u.pathname.slice(1)||'index.html';if(!fs.existsSync(f))return r.fulfill({status:404});r.fulfill({body:fs.readFileSync(f),contentType:{'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml'}[path.extname(f)]})});};
const A=await ctx.newPage(),B=await ctx.newPage();const errsA=[],errsB=[];A.on('pageerror',e=>errsA.push(e.message));B.on('pageerror',e=>errsB.push(e.message));
await routeFor(A);await routeFor(B);
const results=[];const ok=(c,l)=>{results.push(!!c);console.log((c?'OK ':'ECHEC ')+l);};
await A.goto('https://app.test/?u=u1');await B.goto('https://app.test/?u=u2');
await A.waitForSelector('#recentList .conv');await B.waitForSelector('#recentList .conv');
await A.locator('#recentList .conv').first().click();await A.waitForSelector('#chatPanel:not(.hidden)');
ok(await A.isVisible('#callAudioBtn')&&await A.isVisible('#callVideoBtn'),'boutons d\'appel visibles dans une discussion privée');
// 1. Appel audio entre deux pages
await A.click('#callAudioBtn');
await B.waitForSelector('#incoming:not(.hidden)',{timeout:15000});ok(true,'invitation reçue par le destinataire (boîte d\'appel)');
ok((await B.textContent('#incomingName'))==='Alice','nom de l\'appelant affiché');
await B.click('#incomingAccept');
await A.waitForFunction(()=>document.querySelector('#callStatus').textContent==='Connecté',null,{timeout:30000});
await B.waitForFunction(()=>document.querySelector('#callStatus').textContent==='Connecté',null,{timeout:30000});ok(true,'appel audio connecté (WebRTC) des deux côtés');
await A.waitForTimeout(2500);ok((await A.textContent('#callTimer'))!=='00:00','chronomètre d\'appel qui avance');
ok(await A.evaluate(()=>!!document.querySelector('#callRemote').srcObject),'flux distant reçu côté appelant');
await B.click('#callMicBtn');ok((await B.getAttribute('#callMicBtn','aria-label'))==='Activer le micro','micro coupé et bouton mis à jour');await B.click('#callMicBtn');
await A.click('#callEndBtn');
await B.waitForFunction(()=>document.getElementById('callScreen').classList.contains('hidden'),null,{timeout:10000});ok(true,'fin d\'appel : l\'autre côté se ferme');
ok(await A.isHidden('#callScreen'),'fin d\'appel : appelant fermé, micro libéré');
// 2. Refus
await A.click('#callVideoBtn');await B.waitForSelector('#incoming:not(.hidden)',{timeout:15000});
ok(await B.textContent('#incomingKind')==='Appel vidéo entrant','appel vidéo entrant identifié');
await B.click('#incomingDecline');await A.waitForSelector('#notice >> text=Appel refusé.',{timeout:10000});ok(true,'refus signalé à l\'appelant');
ok(await A.isHidden('#callScreen'),'refus : écran d\'appel fermé');
// 2b. Appel vidéo accepté : vidéo locale et distante
await A.click('#callVideoBtn');await B.waitForSelector('#incoming:not(.hidden)',{timeout:15000});await B.click('#incomingAccept');
await A.waitForFunction(()=>document.querySelector('#callStatus').textContent==='Connecté',null,{timeout:30000});
await B.waitForFunction(()=>document.querySelector('#callStatus').textContent==='Connecté',null,{timeout:30000});ok(true,'appel vidéo connecté des deux côtés');
ok(await A.evaluate(()=>document.querySelector('#callLocal').srcObject.getVideoTracks().length===1),'caméra locale active (piste vidéo)');
ok(await A.evaluate(()=>!document.querySelector('#callRemote').classList.contains('hidden')&&!!document.querySelector('#callRemote').srcObject),'vidéo distante affichée');
await B.click('#callCamBtn');ok((await B.getAttribute('#callCamBtn','aria-label'))==='Activer la caméra','caméra désactivée et bouton mis à jour');await B.click('#callCamBtn');
await B.click('#callEndBtn');await A.waitForFunction(()=>document.getElementById('callScreen').classList.contains('hidden'),null,{timeout:10000});ok(true,'fin d\'appel vidéo côté distant');
await A.waitForSelector('#notice >> text=L\'autre personne a terminé',{timeout:10000}).catch(()=>{});
// 3. Erreur TURN : aucun appel lancé, message explicite
await A.evaluate(()=>{window.__turnFail=true;});await A.click('#callAudioBtn');
await A.waitForSelector('#notice >> text=TURN',{timeout:10000});ok(true,'erreur TURN affichée clairement');
ok(await A.isHidden('#callScreen'),'pas d\'écran d\'appel fantôme après erreur TURN');
await A.evaluate(()=>{window.__turnFail=false;});
console.log('erreurs JS A:',errsA.join('|')||'aucune','| B:',errsB.join('|')||'aucune');
console.log('TOTAL',results.filter(Boolean).length+'/'+results.length);await b.close();})();

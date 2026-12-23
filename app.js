// Security: never run inside another website's frame (protects against clicks being hijacked).
if (window.top !== window.self) { document.body.textContent = "Abra o site diretamente, fora de outra página."; throw new Error("framed"); }
const CFG = window.PENDENTES_CONFIG || {};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function toast(m){ const t=$("#toast"); t.textContent=m; t.hidden=false; clearTimeout(toast.h); toast.h=setTimeout(()=>t.hidden=true,2400); }

/* ---------- storage: Supabase when configured, otherwise this browser only ---------- */
const DEMO = !(CFG.supabaseUrl && CFG.supabaseAnonKey);
let sb = null, items = [], onChange = () => {};
const store = DEMO ? {
  key:"pendentes-demo",
  read(){ try{ return JSON.parse(localStorage.getItem(this.key)||"[]"); }catch(e){ return []; } },
  write(a){ try{ localStorage.setItem(this.key, JSON.stringify(a)); }catch(e){} },
  async load(){ items = this.read(); onChange(); },
  async add(d){ const a=this.read(); a.push({...d, id:crypto.randomUUID(), created_at:new Date().toISOString()}); this.write(a); items=a; onChange(); },
  async update(id,d){ const a=this.read().map(x=>x.id===id?{...x,...d}:x); this.write(a); items=a; onChange(); },
  async remove(id){ const a=this.read().filter(x=>x.id!==id); this.write(a); items=a; onChange(); },
  subscribe(){}
} : {
  async load(){ const { data, error } = await sb.from("reminders").select("*"); if (error) throw error; items = data; onChange(); },
  async add(d){ const { error } = await sb.from("reminders").insert(d); if (error) throw error; await this.load(); },
  async update(id,d){ const { error } = await sb.from("reminders").update(d).eq("id",id); if (error) throw error; await this.load(); },
  async remove(id){ const { error } = await sb.from("reminders").delete().eq("id",id); if (error) throw error; await this.load(); },
  subscribe(){ sb.channel("reminders").on("postgres_changes",{event:"*",schema:"public",table:"reminders"},()=>this.load()).subscribe(); }
};
/* Saved spots, dated updates and photos (need novidades-dezembro.sql in Supabase; in demo mode they stay in this browser). */
let places = [], updates = [], photos = [];
const TBL = { places:"places", updates:"reminder_updates", photos:"reminder_photos" };
const extra = DEMO ? {
  key:"pendentes-demo-extra",
  read(){ try{ return Object.assign({places:[],updates:[],photos:[]}, JSON.parse(localStorage.getItem(this.key)||"{}")); }catch(e){ return {places:[],updates:[],photos:[]}; } },
  async load(){ const x=this.read(); places=x.places; updates=x.updates; photos=x.photos; },
  async add(t,row){ const x=this.read(); x[t].push({...row,id:crypto.randomUUID(),created_at:new Date().toISOString()}); try{ localStorage.setItem(this.key, JSON.stringify(x)); }catch(e){ throw new Error("sem espaço no navegador"); } await this.load(); onChange(); },
  async remove(t,id){ const x=this.read(); x[t]=x[t].filter(r=>r.id!==id); localStorage.setItem(this.key, JSON.stringify(x)); await this.load(); onChange(); },
  async upload(rid, blob){ return await new Promise(res=>{ const f=new FileReader(); f.onload=()=>res(f.result); f.readAsDataURL(blob); }); },
  async urls(paths){ return Object.fromEntries(paths.map(p=>[p,p])); },
  async removeFiles(){},
  subscribe(){}
} : {
  async load(){
    const [a,b,c] = await Promise.all(Object.values(TBL).map(t=>sb.from(t).select("*")));
    if (a.error||b.error||c.error) throw (a.error||b.error||c.error);
    places=a.data; updates=b.data; photos=c.data;
  },
  async add(t,row){ const { error } = await sb.from(TBL[t]).insert(row); if (error) throw error; await this.load(); onChange(); },
  async remove(t,id){ const { error } = await sb.from(TBL[t]).delete().eq("id",id); if (error) throw error; await this.load(); onChange(); },
  async upload(rid, blob){ const path = `${rid}/${Date.now()}-${Math.random().toString(36).slice(2,8)}.jpg`;
    const { error } = await sb.storage.from("fotos").upload(path, blob, {contentType: blob.type || "image/jpeg"}); if (error) throw error; return path; },
  async urls(paths){ const { data, error } = await sb.storage.from("fotos").createSignedUrls(paths, 3600); if (error) throw error;
    return Object.fromEntries(data.filter(d=>d.signedUrl).map(d=>[d.path, d.signedUrl])); },
  async removeFiles(paths){ if (paths.length) await sb.storage.from("fotos").remove(paths); },
  subscribe(){ for (const t of Object.values(TBL)) sb.channel("x-"+t).on("postgres_changes",{event:"*",schema:"public",table:t},async()=>{ await this.load().catch(()=>{}); onChange(); }).subscribe(); }
};
const updsOf = id => updates.filter(u=>u.reminder_id===id).sort((a,b)=>String(b.day).localeCompare(String(a.day)) || String(b.created_at).localeCompare(String(a.created_at)));
const lastUpd = id => V4 ? updsOf(id)[0] : null;
const photosOf = id => photos.filter(p=>p.reminder_id===id).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)));
const fmtDay = s => new Date(s+"T00:00:00").toLocaleDateString("pt-PT",{weekday:"short",day:"numeric",month:"short",year:"numeric"});
// Photos are made smaller (max 1600 px) before uploading, so they load fast and the free storage lasts.
function shrink(file){
  return new Promise(res=>{
    const img=new Image(), u=URL.createObjectURL(file);
    img.onload=()=>{ const k=Math.min(1, 1600/Math.max(img.width,img.height)); const c=document.createElement("canvas");
      c.width=Math.round(img.width*k); c.height=Math.round(img.height*k); c.getContext("2d").drawImage(img,0,0,c.width,c.height);
      URL.revokeObjectURL(u); c.toBlob(b=>res(b||file),"image/jpeg",.82); };
    img.onerror=()=>{ URL.revokeObjectURL(u); res(file); };
    img.src=u;
  });
}
const photoUrls = new Map();
async function fillPhotoUrls(){
  const imgs=[...document.querySelectorAll("#list img[data-path], #mBody img[data-path]")];
  const need=[...new Set(imgs.map(i=>i.dataset.path).filter(p=>!photoUrls.has(p)))];
  if (need.length){ try { const m = await extra.urls(need); for (const [k,v] of Object.entries(m)) photoUrls.set(k,v); setTimeout(()=>need.forEach(p=>photoUrls.delete(p)), 50*60*1000); } catch(e){ console.error(e); } }
  imgs.forEach(i=>{ const u=photoUrls.get(i.dataset.path); if (u && i.src!==u) i.src=u; });
}
async function save(fn, ok){
  try { await fn(); if (ok) toast(ok); return true; }
  catch(e){ console.error(e); toast(/reminders_flag_check/.test(e.message||"") ? "Este tipo ainda não está ativo: falta correr no Supabase o ficheiro tipo-gestao-viaturas.sql." : "Não foi possível guardar: " + (e.message || "verifique a ligação")); return false; }
}

/* ---------- dates ---------- */
const todayStr = () => { const d=new Date(); return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); };
const dueState = i => (i.done || !i.due) ? "" : i.due < todayStr() ? "over" : i.due === todayStr() ? "today" : "later";
function fmtDue(s){
  const d=new Date(s+"T00:00:00"), t=new Date(todayStr()+"T00:00:00"), diff=Math.round((d-t)/864e5);
  const base=d.toLocaleDateString("pt-PT",{weekday:"short",day:"numeric",month:"short"});
  if(diff===0) return "Hoje"; if(diff===1) return "Amanhã";
  if(diff<0) return base+" · "+(-diff)+(diff===-1?" dia":" dias")+" de atraso";
  return diff<7 ? base+" · daqui a "+diff+" dias" : base;
}

/* ---------- map ---------- */
const map = L.map("map",{zoomControl:true}).setView(CFG.mapCenter || [39.5,-8.0], CFG.mapZoom || 7);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(map);
const pinLayer = L.layerGroup().addTo(map);
let draftPin = null, fitted = false, markers = new Map();
// Types: fill colour and (optional) border colour. Late reminders use their own pin (big red with "!").
const FLAGS = { Espectro:{c:"#8340c8"}, RED:{c:"#f2c200"}, ITED:{c:"#2e9e44",b:"#ffffff"}, Postal:{c:"#ffffff",b:"#d32f2f"}, IAs:{c:"#4fc3f7"},
  "Gestão de Edifício":{c:"#8d5524",v4:true}, "Gestão de Equipamentos":{c:"#ef6c00",v4:true}, "Gestão de Viaturas":{c:"#c2185b",v4:true}, Outro:{c:"#4a5260"} };
// Types the database accepts right now (the two "Gestão" types need novidades-dezembro.sql).
const flagKeys = () => Object.keys(FLAGS).filter(k => V4 || !FLAGS[k].v4);
const flagStyle = f => FLAGS[f] ? `--f:${FLAGS[f].c};--b:${FLAGS[f].b||FLAGS[f].c}` : "--f:#999";
const flagLabel = i => i.flag==="Outro" && i.flag_other ? "Outro: "+i.flag_other : i.flag;
const flagTag = i => i.flag ? `<span class="tag flag" style="${flagStyle(i.flag)}">${esc(flagLabel(i))}</span>` : "";
const pinColor = i => { const s=dueState(i); return i.done ? "#8a94a3" : (i.flag && FLAGS[i.flag]) ? FLAGS[i.flag].c : s==="today" ? "#d08a00" : "#2f5bd3"; };
function fillFlagOptions(){
  $("#fFlag").innerHTML = `<option value="">Escolher…</option>` + flagKeys().map(k=>`<option value="${k}">${k==="Outro"?"Outro (escrever)":k}</option>`).join("");
  $("#flagFilter").innerHTML = `<option value="">Todos os tipos</option>` + flagKeys().map(k=>`<option>${k}</option>`).join("") + `<option value="__none">Sem tipo</option>`;
}
$("#fFlag").onchange = () => { const o = $("#fFlag").value==="Outro"; $("#otherField").hidden = !o; $("#fOther").required = o; if (o) $("#fOther").focus(); };
// The 4 people. Each signed-in email is matched to its name (config.js teamNames can set it explicitly).
const TEAM = ["Francisco Graterol","Duarte Pita","Ricardo Henriques","Nelson Melim"];
const plain = s => String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
function nameForEmail(email){
  if (!email) return "";
  const fixed = (CFG.teamNames||{})[plain(email)]; if (fixed) return fixed;
  const local = plain(email.split("@")[0]);
  return TEAM.find(n => { const [f,...r]=plain(n).split(" "), l=r[r.length-1];
    return (local.includes(f) && local.includes(l)) || local===f[0]+l || local===f+l[0] || local===f+"."+l[0] || local===f[0]+"."+l; })
    || (m => m.length===1 ? m[0] : "")(TEAM.filter(n => local.split(/[^a-z]+/).includes(plain(n).split(" ").pop())));
}
let me = "";
// "Quem" can hold several people. They are saved together in one text, separated by commas: "Duarte Pita, Nelson Melim".
const whoList = w => String(w||"").split(",").map(x=>x.trim()).filter(Boolean);
function fillWho(value){
  const chosen = whoList(value), names = [...TEAM, ...chosen.filter(n=>!TEAM.includes(n))];
  $("#fWho").innerHTML = names.map(n=>`<label><input type="checkbox" value="${esc(n)}" ${chosen.includes(n)?"checked":""}>${esc(n)}</label>`).join("");
}
const readWho = () => [...document.querySelectorAll("#fWho input:checked")].map(x=>x.value).join(", ");
fillWho("");
// V2 = the database has the new columns (flag, private, owner); V3 = it also has the new types (flag_other).
// Until the database is updated, the matching features stay hidden and everything else works as before.
let V2 = DEMO, V3 = DEMO, V4 = DEMO;
fillFlagOptions();
const legend = L.control({position:"bottomleft"});
legend.onAdd = () => { const d=L.DomUtil.create("div","legend");
  const row=(c,t)=>`<div><i style="background:${c}"></i>${t}</div>`;
  const row2=(f,t)=>`<div><i style="background:${FLAGS[f].c};--b:${FLAGS[f].b||"#fff"}"></i>${t}</div>`;
  d.innerHTML = `<div><span class="late">!</span>Atrasado</div>` + (V3 ? flagKeys().map(k=>row2(k,k)).join("") : "") + row("#d08a00","Para hoje") + row("#2f5bd3", V3?"Sem tipo":"Pendente") + row("#8a94a3","Feito");
  return d; };
function popupHtml(i){
  return `<b>${esc(i.title)}</b>${i.flag?flagTag(i)+"<br>":""}${dueState(i)==="over"?`<span class="tag over">Atrasado</span><br>`:""}${i.place?esc(i.place)+"<br>":""}${i.who?"Quem: "+esc(whoList(i.who).join(", "))+"<br>":""}${i.due?"Prazo: "+esc(fmtDue(i.due))+"<br>":""}${i.notes?`<div class="pnotes">${esc(i.notes)}</div>`:""}${lastUpd(i.id)?`<div class="pnotes"><b>Última atualização (${esc(fmtDay(lastUpd(i.id).day))})</b>${esc(lastUpd(i.id).text)}</div>`:""}${i.lat!=null?`<a href="https://www.google.com/maps/dir/?api=1&destination=${i.lat},${i.lng}" target="_blank" rel="noopener">Direções</a>`:""}`;
}
// Tasks on exactly the same spot share one pin. Its popup lists them all; pick one to see it, or expand it into a large window.
const spotKey = i => (+i.lat).toFixed(5)+","+(+i.lng).toFixed(5);
const spotGroups = new Map();   // spot -> tasks there (in the current filters)
const detailPopup = (i, many) => popupHtml(i) + `<div class="pbtns"><button type="button" data-expand="${i.id}">⤢ Expandir</button>${many?`<button type="button" class="sec" data-back="${i.id}">← Todas neste local (${many})</button>`:""}</div>`;
function listPopup(g){
  const late = g.filter(i=>dueState(i)==="over").length;
  return `<b>${g.length} tarefas neste local</b>${g[0].place?esc(g[0].place):""}${late?` · <span style="color:#c23b2e;font-weight:600">${late} atrasada${late>1?"s":""}</span>`:""}
    <div class="plist">${g.map(i=>{ const ds=dueState(i);
      return `<button type="button" data-pick="${i.id}"><span class="dot" style="${i.flag?flagStyle(i.flag):"--f:#2f5bd3"}"></span><span>${esc(i.title)}
        <small class="${ds==="over"?"late":""}">${[i.flag?flagLabel(i):"", whoList(i.who).join(", "), i.due?fmtDue(i.due):"", i.done?"Feito":""].filter(Boolean).map(esc).join(" · ")}</small></span></button>`; }).join("")}</div>`;
}
function highlight(id){ document.querySelectorAll("li.hl").forEach(x=>x.classList.remove("hl")); const li=document.getElementById("it-"+id); if(li){ li.classList.add("hl"); li.scrollIntoView({behavior:"smooth",block:"center"}); } }
function showInPopup(i){
  const m = markers.get(i.id); if (!m) return false;
  const g = spotGroups.get(spotKey(i)) || [i];
  m.setPopupContent(detailPopup(i, g.length>1 ? g.length : 0));
  if (!m.isPopupOpen()) m.openPopup();
  return true;
}
// Show a reminder's full text in a popup on the map (on its pin if it has one, otherwise in the middle of the map).
function openOnMap(i){
  if (window.matchMedia("(max-width:860px)").matches) $("#map").scrollIntoView({behavior:"smooth"});
  const m = markers.get(i.id);
  if (m){ map.setView(m.getLatLng(), Math.max(map.getZoom(), 15)); showInPopup(i); }
  else L.popup({maxWidth:380,minWidth:260}).setLatLng(map.getCenter()).setContent(detailPopup(i,0)).openOn(map);
}
// Clicks inside map popups: pick a task from the list, go back to the list, or expand.
$("#map").addEventListener("click", e => {
  const b = e.target.closest("[data-pick],[data-back],[data-expand]"); if (!b) return;
  L.DomEvent.stop(e);
  const id = b.dataset.pick || b.dataset.back || b.dataset.expand, it = items.find(x=>String(x.id)===id); if (!it) return;
  if (b.dataset.pick){ showInPopup(it); highlight(it.id); }
  else if (b.dataset.back){ const m=markers.get(it.id), g=spotGroups.get(spotKey(it)); if (m && g) m.setPopupContent(listPopup(g)); }
  else openModal(it.id);
});

/* ---------- UI state ---------- */
let view="open", who="", flagF="", scope="team", q="", editingId=null, confirmDel=null, draft={place:"",lat:null,lng:null}, picking=false;
try { view = localStorage.getItem("pendentes-view") || "open"; scope = localStorage.getItem("pendentes-scope")==="mine" ? "mine" : "team"; } catch(e){}
const inScope = i => scope==="mine" ? !!i.private : !i.private;

function setDraftPlace(place, lat, lng){
  draft = {place, lat, lng};
  $("#results").innerHTML = "";
  if (draftPin){ map.removeLayer(draftPin); draftPin=null; }
  if (lat!=null){
    draftPin = L.circleMarker([lat,lng],{radius:10,color:"#2f5bd3",weight:3,fillOpacity:.15,dashArray:"4 3"}).addTo(map);
    $("#placeInfo").innerHTML = `Pin definido${place?": "+esc(place):""} <button type="button" class="ghost" id="clearPlace">Remover pin</button>`;
  } else $("#placeInfo").innerHTML = "";
  if (typeof syncSavedButtons==="function" && $("#savedRow")) try{ syncSavedButtons(); }catch(_){}
}
function fillSaved(){
  const cur=$("#fSaved").value;
  $("#fSaved").innerHTML = `<option value="">⭐ Locais guardados (${places.length})…</option>` + [...places].sort((a,b)=>a.name.localeCompare(b.name,"pt")).map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("");
  if (places.some(p=>p.id===cur)) $("#fSaved").value=cur;
  syncSavedButtons();
}
function syncSavedButtons(){
  const sel = places.find(p=>p.id===$("#fSaved").value);
  const same = draft.lat!=null && places.some(p=>Math.abs(p.lat-draft.lat)<1e-5 && Math.abs(p.lng-draft.lng)<1e-5);
  $("#saveSpotBtn").hidden = !(V4 && draft.lat!=null && !same);
  $("#delSpotBtn").hidden = !sel; $("#delSpotBtn").textContent = "Remover dos guardados"; delete $("#delSpotBtn").dataset.sure;
}
$("#fSaved").onchange = () => { const p = places.find(x=>x.id===$("#fSaved").value); if (p){ $("#fPlace").value=p.name; setDraftPlace(p.name,p.lat,p.lng); map.setView([p.lat,p.lng],16); } syncSavedButtons(); };
$("#saveSpotBtn").onclick = async () => {
  const name = $("#fPlace").value.trim() || draft.place;
  if (!name){ toast("Escreva o nome do local no campo Local (ex.: ANACOM S. Gonçalo) e carregue outra vez."); $("#fPlace").focus(); return; }
  if (await save(()=>extra.add("places",{name, lat:draft.lat, lng:draft.lng}), "Local guardado: "+name)){ fillSaved(); }
};
$("#delSpotBtn").onclick = async () => {
  const b=$("#delSpotBtn"); if (!b.dataset.sure){ b.dataset.sure="1"; b.textContent="Confirmar remoção"; return; }
  const id=$("#fSaved").value; $("#fSaved").value="";
  if (await save(()=>extra.remove("places",id), "Local removido dos guardados")) fillSaved();
};
$("#placeInfo").addEventListener("click", e => { if (e.target.id==="clearPlace") { setDraftPlace("",null,null); $("#fPlace").value=""; } });

async function searchPlace(){
  const qv = $("#fPlace").value.trim(); if (!qv) { toast("Escreva primeiro uma morada ou local."); return; }
  $("#results").innerHTML = `<span class="placeinfo">A pesquisar…</span>`;
  try{
    const r = await fetch("https://nominatim.openstreetmap.org/search?format=json&limit=5&q="+encodeURIComponent(qv)+(CFG.searchCountry?"&countrycodes="+CFG.searchCountry:""), {headers:{"Accept-Language":"pt-PT"}});
    const res = await r.json();
    if (!res.length){ $("#results").innerHTML = `<span class="placeinfo">Sem resultados. Tente uma morada mais completa ou use Escolher no mapa.</span>`; return; }
    $("#results").innerHTML = res.map((x,k)=>`<button type="button" data-k="${k}">${esc(x.display_name)}</button>`).join("");
    $("#results").onclick = e => { const b=e.target.closest("button[data-k]"); if(!b) return; const x=res[+b.dataset.k];
      const short = x.display_name.split(",").slice(0,3).join(",").trim();
      $("#fPlace").value = short; setDraftPlace(short, +x.lat, +x.lon); map.setView([+x.lat,+x.lon], 16); };
  }catch(e){ $("#results").innerHTML = `<span class="placeinfo">A pesquisa de moradas não está disponível agora. Use Escolher no mapa.</span>`; }
}
$("#searchBtn").onclick = searchPlace;
$("#fPlace").addEventListener("keydown", e => { if (e.key==="Enter"){ e.preventDefault(); searchPlace(); } });
function setPicking(on){ picking=on; document.body.classList.toggle("picking",on); $("#pickHint").hidden=!on; }
$("#pickBtn").onclick = () => setPicking(!picking);
document.addEventListener("keydown", e => { if (e.key==="Escape"){ if (picking) setPicking(false); document.querySelectorAll(".viewer").forEach(v=>v.remove()); } });
map.on("click", e => {
  if (!picking) return;
  setPicking(false);
  setDraftPlace($("#fPlace").value.trim(), +e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6));
});

function resetForm(){
  editingId=null; $("#addForm").reset(); setDraftPlace("",null,null); fillWho(me); $("#fSaved").value=""; syncSavedButtons(); $("#otherField").hidden=true; $("#fOther").required=false;
  $("#saveBtn").textContent = scope==="mine" ? "Adicionar aos privados" : "Adicionar"; showForm(false);
}
// The form stays closed until "Novo" (or Editar) opens it.
function showForm(on){ $("#addForm").hidden = !on; $("#newBtn").hidden = on; }
$("#newBtn").onclick = () => { showForm(true); $("#fTitle").focus(); };
$("#cancelEdit").onclick = () => { resetForm(); render(); };
$("#addForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  const isPriv = editingId ? !!(items.find(x=>x.id===editingId)||{}).private : (V2 && scope==="mine");
  const d = { title:$("#fTitle").value.trim(), who: isPriv ? "" : readWho(), due:$("#fDue").value||null, notes:$("#fNotes").value.trim(),
              place:$("#fPlace").value.trim() || draft.place || "", lat:draft.lat, lng:draft.lng };
  if (!d.title) return;
  if (!isPriv && !d.who){ toast("Escolha pelo menos uma pessoa em Quem."); return; }
  if (V3){ d.flag = $("#fFlag").value || null; d.flag_other = d.flag==="Outro" ? $("#fOther").value.trim() : null;
    if (!d.flag || (d.flag==="Outro" && !d.flag_other)) { toast("Escolha o tipo."); return; } }
  const extra = (V2 && scope==="mine") ? {private:true} : {};
  $("#saveBtn").disabled = true;
  const ok = editingId ? await save(()=>store.update(editingId,d),"Guardado") : await save(()=>store.add({...d, ...extra, done:false}), scope==="mine"?"Adicionado aos seus privados":"Adicionado");
  $("#saveBtn").disabled = false;
  if (ok){ resetForm(); $("#fTitle").focus(); }
});
function startEdit(i){
  editingId=i.id; confirmDel=null; $("#whoField").hidden = !!i.private; $("#fSaved").value="";
  $("#fTitle").value=i.title||""; fillWho(i.who||""); $("#fDue").value=i.due||""; $("#fNotes").value=i.notes||""; $("#fPlace").value=i.place||""; $("#fFlag").value=i.flag||""; $("#fOther").value=i.flag_other||""; $("#fFlag").onchange();
  setDraftPlace(i.place||"", i.lat, i.lng);
  $("#saveBtn").textContent="Guardar alterações"; showForm(true);
  $("#addForm").scrollIntoView({behavior:"smooth",block:"start"}); $("#fTitle").focus();
  render();
}

document.querySelector(".seg").onclick = e => { const b=e.target.closest("button"); if(!b) return; view=b.dataset.view; try{localStorage.setItem("pendentes-view",view);}catch(_){} render(); };
$("#whoFilter").onchange = e => { who=e.target.value; render(); };
$("#flagFilter").onchange = e => { flagF=e.target.value; render(); };
$("#tabs").onclick = e => { const b=e.target.closest("button[data-scope]"); if(!b || b.dataset.scope===scope) return;
  scope=b.dataset.scope; try{localStorage.setItem("pendentes-scope",scope);}catch(_){}
  who=""; confirmDel=null; map.closePopup(); if (editingId) resetForm(); render(); };
$("#q").oninput = e => { q=e.target.value.trim().toLowerCase(); render(); };

function visible(){
  return items.filter(i=>{
    if (!inScope(i)) return false;
    if (view==="open" && i.done) return false;
    if (view==="done" && !i.done) return false;
    if (view==="over" && dueState(i)!=="over") return false;
    if (scope!=="mine" && who==="__none" && whoList(i.who).length) return false;
    if (scope!=="mine" && who && who!=="__none" && !whoList(i.who).includes(who)) return false;
    if (flagF==="__none" && i.flag) return false;
    if (flagF && flagF!=="__none" && i.flag!==flagF) return false;
    if (q && !`${i.title} ${i.notes||""} ${i.who||""} ${i.place||""} ${i.flag||""} ${i.flag_other||""} ${updsOf(i.id).map(u=>u.text).join(" ")}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

function render(){
  const all=items.filter(inScope);
  const nOpen = f => items.filter(i=>f(i) && !i.done).length;
  $("#nTeam").textContent = nOpen(i=>!i.private); $("#nMine").textContent = nOpen(i=>!!i.private);
  document.querySelectorAll("#tabs button").forEach(b=>b.setAttribute("aria-pressed", b.dataset.scope===scope));
  $("#privNote").hidden = !(V2 && scope==="mine");
  const editPriv = editingId && (items.find(x=>x.id===editingId)||{}).private;
  $("#whoField").hidden = editingId ? !!editPriv : (V2 && scope==="mine");
  $("#whoFilter").hidden = V2 && scope==="mine";
  $("#saveBtn").textContent = editingId ? "Guardar alterações" : scope==="mine" ? "Adicionar aos privados" : "Adicionar";
  const open=all.filter(i=>!i.done), over=open.filter(i=>dueState(i)==="over"), tod=open.filter(i=>dueState(i)==="today");
  $("#counts").innerHTML = `<span class="chip">${open.length} ${open.length===1?"pendente":"pendentes"}</span>`+(over.length?`<span class="chip over">${over.length} ${over.length===1?"atrasado":"atrasados"}</span>`:"")+(tod.length?`<span class="chip today">${tod.length} para hoje</span>`:"");
  const people=[...new Set(all.flatMap(i=>whoList(i.who)))].sort((a,b)=>a.localeCompare(b));
  $("#people").innerHTML = people.map(p=>`<option value="${esc(p)}">`).join("");
  $("#whoFilter").innerHTML = `<option value="">Todas as pessoas</option>`+TEAM.map(p=>`<option ${p===who?"selected":""}>${esc(p)}</option>`).join("")+`<option value="__none" ${who==="__none"?"selected":""}>Sem responsável</option>`;
  document.querySelectorAll(".seg button").forEach(b=>b.setAttribute("aria-pressed", b.dataset.view===view));

  const keep = {}; document.querySelectorAll("#list .updform").forEach(f=>{ keep[f.dataset.id] = {day:f.day.value, text:f.text.value, focus:document.activeElement===f.text}; });
  const list = visible();
  const groups=[["over","Atrasados",i=>dueState(i)==="over"],["today","Para hoje",i=>dueState(i)==="today"],["later","Próximos",i=>dueState(i)==="later"],["nodate","Sem prazo",i=>!i.done&&!i.due],["done","Feitos",i=>i.done]];
  let html="";
  for (const [k,label,fn] of groups){
    let g=list.filter(fn); if(!g.length) continue;
    g.sort((a,b)=> k==="done" ? String(b.done_at||"").localeCompare(String(a.done_at||"")) : String(a.due||"9999").localeCompare(String(b.due||"9999")) || String(a.created_at).localeCompare(String(b.created_at)));
    html+=`<section class="group ${k}"><h2>${label} <span class="n">${g.length}</span></h2><ul>${g.map(itemHtml).join("")}</ul></section>`;
  }
  $("#list").innerHTML = html ? `<div style="display:flex;flex-direction:column;gap:14px">${html}</div>`
    : `<div class="empty">${all.length ? "Nada aqui com estes filtros." : scope==="mine" ? "Ainda não tem lembretes privados. Os que adicionar aqui só são visíveis para si." : "Ainda não há lembretes. Adicione o primeiro acima e indique um local para ver o pin no mapa."}</div>`;
  // Mark notes that are cut off, so they can be opened in full.
  document.querySelectorAll("#list .notes").forEach(n=>n.classList.toggle("long", n.scrollHeight > n.clientHeight + 2));
  for (const [id,k] of Object.entries(keep)){ const f=document.querySelector(`#list .updform[data-id="${id}"]`); if (f){ f.day.value=k.day; f.text.value=k.text; if (k.focus) f.text.focus(); } }
  fillPhotoUrls();

  // pins
  pinLayer.clearLayers(); markers.clear();
  const pinned = list.filter(i=>i.lat!=null && i.lng!=null);
  $("#pinCount").textContent = list.length ? `${pinned.length} de ${list.length} no mapa` : "";
  spotGroups.clear();
  pinned.forEach(i=>{ const k=spotKey(i); if (!spotGroups.has(k)) spotGroups.set(k,[]); spotGroups.get(k).push(i); });
  for (const g of spotGroups.values()){
    g.sort((a,b)=> (a.done-b.done) || String(a.due||"9999").localeCompare(String(b.due||"9999")) || String(a.created_at).localeCompare(String(b.created_at)));
    const i = g[0];
    let m;
    if (g.length > 1){
      const late = g.some(x=>dueState(x)==="over");
      m = L.marker([i.lat,i.lng],{icon:L.divIcon({className:"",html:`<div class="stack-pin ${late?"late":""}">${g.length}</div>`,iconSize:[28,28],iconAnchor:[14,14],popupAnchor:[0,-13]}),zIndexOffset:late?1100:900,title:g.length+" tarefas neste local"}).addTo(pinLayer);
      m.bindPopup(listPopup(g),{maxWidth:380,minWidth:280});
      m.on("click",()=>m.setPopupContent(listPopup(g)));
    } else {
      const st = dueState(i), F = !i.done && i.flag && FLAGS[i.flag], todayRing = st==="today" && F;
      m = st==="over"
        ? L.marker([i.lat,i.lng],{icon:L.divIcon({className:"",html:'<div class="late-pin">!</div>',iconSize:[26,26],iconAnchor:[13,13],popupAnchor:[0,-12]}),zIndexOffset:1000,title:"Atrasado"}).addTo(pinLayer)
        : L.circleMarker([i.lat,i.lng],{radius:9,color:todayRing?"#d08a00":(F&&F.b)?F.b:"#fff",weight:todayRing||(F&&F.b)?3:2,fillColor:pinColor(i),fillOpacity:1}).addTo(pinLayer);
      m.bindPopup(detailPopup(i,0),{maxWidth:380,minWidth:260});
      m.on("click",()=>highlight(i.id));
    }
    g.forEach(x=>markers.set(x.id, m));
  }
  if (!fitted && pinned.length){ fitted=true; map.fitBounds(L.latLngBounds(pinned.map(i=>[i.lat,i.lng])).pad(.3),{maxZoom:15}); }
}

function itemHtml(i){
  const ds=dueState(i);
  const del = confirmDel===i.id ? `<button class="danger" data-act="del" data-id="${i.id}">Confirmar eliminação</button><button class="ghost" data-act="nodel">Manter</button>`
                                : `<button class="ghost" data-act="edit" data-id="${i.id}">Editar</button><button class="ghost" data-act="askdel" data-id="${i.id}">Eliminar</button>`;
  const placeTag = (i.lat!=null) ? `<button class="tag" data-act="fly" data-id="${i.id}" title="Ver no mapa">📍 ${esc(i.place||"No mapa")}</button>` : (i.place?`<span class="tag">${esc(i.place)}</span>`:"");
  return `<li class="item ${i.done?"done":""} ${ds==="over"?"is-over":ds==="today"?"is-today":""} ${editingId===i.id?"hl":""}" id="it-${i.id}">
    <input type="checkbox" class="check" data-act="toggle" data-id="${i.id}" ${i.done?"checked":""} aria-label="Marcar como feito">
    <div style="min-width:0"><div class="t">${esc(i.title)}</div>
      ${i.notes?`<div class="notes" data-act="notes" data-id="${i.id}" title="Clique para ver a nota completa no mapa">${esc(i.notes)}</div><button class="more" data-act="notes" data-id="${i.id}">Ver nota completa</button>`:""}
      <div class="meta">${flagTag(i)}${i.private?"":whoList(i.who).map(n=>`<span class="tag who">${esc(n)}</span>`).join("")}${i.due?`<span class="tag ${ds==="over"?"over":ds==="today"?"today":""}">${esc(fmtDue(i.due))}</span>`:""}${placeTag}</div>
      <div class="actions">${del}<button class="ghost" data-act="expand" data-id="${i.id}" title="Abrir em grande">⤢ Abrir</button>${V4?`<button class="ghost" data-act="hist" data-id="${i.id}" aria-expanded="${openHist.has(i.id)}">🕒 Histórico${updsOf(i.id).length?" ("+updsOf(i.id).length+")":""} · 📷${photosOf(i.id).length?" "+photosOf(i.id).length:""}</button>`:""}</div>
      ${V4 && openHist.has(i.id) ? histHtml(i) : ""}
    </div></li>`;
}

const openHist = new Set();
function histHtml(i){
  const ups = updsOf(i.id), ps = photosOf(i.id);
  return `<div class="hist">
    <h3>Atualizações</h3>
    ${ups.length ? ups.map(u=>`<div class="upd"><span class="d">${esc(fmtDay(u.day))}</span><div><div class="tx">${esc(u.text)}</div>${u.author?`<div class="by">${esc(u.author)}</div>`:""}</div><button class="ghost" data-act="delupd" data-id="${u.id}" title="Apagar esta atualização">×</button></div>`).join("") : `<div class="by" style="color:var(--muted);font-size:.84rem">Ainda sem atualizações. Registe abaixo o que foi feito e em que dia.</div>`}
    <form class="updform" data-id="${i.id}">
      <input type="date" name="day" value="${todayStr()}" required aria-label="Dia">
      <textarea name="text" rows="1" maxlength="2000" required placeholder="O que foi feito / ponto de situação…" aria-label="Atualização"></textarea>
      <button class="primary" type="submit">Registar</button>
    </form>
    <h3>Fotos</h3>
    <div class="photos">
      ${ps.map(p=>`<div class="ph"><img data-path="${esc(p.path)}" alt="Foto" data-act="zoom"><button data-act="delphoto" data-id="${p.id}" title="Apagar foto">×</button></div>`).join("")}
      <label class="upbtn">📷 Anexar fotos<input type="file" accept="image/*" multiple hidden data-upload="${i.id}"></label>
    </div>
  </div>`;
}
function listen(ev, fn){ $("#list").addEventListener(ev, fn); $("#mBody").addEventListener(ev, fn); }
listen("submit", async e=>{
  const f=e.target.closest(".updform"); if (!f) return; e.preventDefault(); const box=e.currentTarget;
  const text=f.text.value.trim(); if (!text) return;
  const b=f.querySelector("button"); b.disabled=true;
  const author = me || (sb ? ((await sb.auth.getUser()).data.user||{}).email : "") || "";
  const ok = await save(()=>extra.add("updates",{reminder_id:f.dataset.id, day:f.day.value||todayStr(), text, author}), "Atualização registada");
  b.disabled=false; if (ok){ const nf=box.querySelector(`.updform[data-id="${f.dataset.id}"]`); if (nf){ nf.text.value=""; nf.day.value=todayStr(); } }
});
listen("change", async e=>{
  const inp=e.target.closest("input[data-upload]"); if (!inp || !inp.files.length) return;
  const rid=inp.dataset.upload, files=[...inp.files]; inp.value="";
  toast(files.length>1 ? `A enviar ${files.length} fotos…` : "A enviar a foto…");
  let n=0;
  for (const f of files){
    const ok = await save(async()=>{ const blob=await shrink(f); const path=await extra.upload(rid, blob); await extra.add("photos",{reminder_id:rid, path}); });
    if (ok) n++;
  }
  if (n) toast(n===1 ? "Foto anexada" : n+" fotos anexadas");
});
listen("click", async e=>{
  const el=e.target.closest("[data-act]"); if(!el) return;
  const id=el.dataset.id, act=el.dataset.act, it=items.find(x=>String(x.id)===id);
  if (["toggle","edit","askdel","del","fly","notes"].includes(act) && !it) return;
  if (act==="toggle") await save(()=>store.update(it.id,{done:el.checked, done_at:el.checked?new Date().toISOString():null}), el.checked?"Marcado como feito":"Reaberto");
  else if (act==="edit") startEdit(it);
  else if (act==="askdel"){ confirmDel=id; render(); }
  else if (act==="nodel"){ confirmDel=null; render(); }
  else if (act==="del"){ confirmDel=null; if (editingId===it.id) resetForm(); const paths=photosOf(it.id).map(p=>p.path); if (await save(()=>store.remove(it.id),"Eliminado")) { extra.removeFiles(paths).catch(()=>{}); if (V4) extra.load().then(onChange).catch(()=>{}); } }
  else if (act==="hist"){ openHist.has(id) ? openHist.delete(id) : openHist.add(id); render(); }
  else if (act==="delupd"){ if (el.dataset.sure){ await save(()=>extra.remove("updates",id),"Atualização apagada"); } else { el.dataset.sure="1"; el.textContent="Apagar?"; } }
  else if (act==="delphoto"){ if (el.dataset.sure){ const p=photos.find(x=>x.id===id); await save(async()=>{ await extra.remove("photos",id); if (p) await extra.removeFiles([p.path]); },"Foto apagada"); } else { el.dataset.sure="1"; el.textContent="Apagar?"; } }
  else if (act==="zoom"){ if (!el.src) return; const v=document.createElement("div"); v.className="viewer"; v.innerHTML=`<img src="${esc(el.src)}" alt="Foto">`; v.onclick=()=>v.remove(); document.body.appendChild(v); }
  else if (act==="fly"){ map.setView([it.lat,it.lng],17); showInPopup(it); }
  else if (act==="expand"){ openModal(it.id); }
  else if (act==="notes"){ if (el.classList.contains("notes") && !el.classList.contains("long")) return; openOnMap(it); }
});
/* ---------- large window for one task ---------- */
let modalId = null;
function openModal(id){ modalId = id; map.closePopup(); $("#taskModal").hidden = false; renderModal(); $("#mClose").focus(); }
function closeModal(){ modalId = null; $("#taskModal").hidden = true; $("#mBody").innerHTML = ""; }
$("#mClose").onclick = closeModal;
$("#taskModal").addEventListener("click", e => { if (e.target.id === "taskModal") closeModal(); });
document.addEventListener("keydown", e => { if (e.key==="Escape" && modalId && !document.querySelector(".viewer")) closeModal(); });
// Edit and delete happen in the main list, so the window closes for them.
$("#mBody").addEventListener("click", e => { const b=e.target.closest("[data-act]"); if (b && ["edit","fly"].includes(b.dataset.act)) closeModal(); }, true);
function renderModal(){
  if (!modalId) return;
  const i = items.find(x=>String(x.id)===modalId); if (!i){ closeModal(); return; }
  const box=$("#mBody"), f=box.querySelector(".updform"), keep = f ? {day:f.day.value, text:f.text.value, focus:document.activeElement===f.text} : null;
  const ds = dueState(i);
  box.innerHTML = `<h2>${esc(i.title)}</h2>
    <div class="meta" style="margin:0">${flagTag(i)}${i.private?`<span class="tag">🔒 Privado</span>`:whoList(i.who).map(n=>`<span class="tag who">${esc(n)}</span>`).join("")}${i.due?`<span class="tag ${ds==="over"?"over":ds==="today"?"today":""}">${esc(fmtDue(i.due))}</span>`:""}${i.done?`<span class="tag">✓ Feito</span>`:""}${i.place?`<span class="tag">📍 ${esc(i.place)}</span>`:""}</div>
    <div class="by" style="color:var(--muted);font-size:.85rem">${i.created_by?`Criado por <b>${esc(nameForEmail(i.created_by)||i.created_by)}</b>`:"Criado"}${i.created_at?` em ${esc(new Date(i.created_at).toLocaleString("pt-PT",{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"}))}`:""}</div>
    ${i.notes?`<div class="mnotes">${esc(i.notes)}</div>`:""}
    <div class="mact">
      <label class="ghost" style="flex-direction:row;align-items:center;gap:6px;border:1px solid var(--line);border-radius:8px;padding:5px 10px;text-transform:none;letter-spacing:0;font-size:.88rem;color:var(--fg);cursor:pointer"><input type="checkbox" class="check" data-act="toggle" data-id="${i.id}" ${i.done?"checked":""} style="margin:0">Feito</label>
      <button class="ghost" data-act="edit" data-id="${i.id}">Editar</button>
      ${i.lat!=null?`<button class="ghost" data-act="fly" data-id="${i.id}">Ver no mapa</button><a href="https://www.google.com/maps/dir/?api=1&destination=${i.lat},${i.lng}" target="_blank" rel="noopener">Direções</a>`:""}
    </div>
    ${V4 ? histHtml(i) : ""}`;
  const nf = box.querySelector(".updform");
  if (keep && nf){ nf.day.value=keep.day; nf.text.value=keep.text; if (keep.focus) nf.text.focus(); }
  fillPhotoUrls();
}
setInterval(render, 5*60*1000);

/* ---------- start ---------- */
onChange = () => { render(); renderModal(); if ($("#savedRow") && !$("#savedRow").hidden) fillSaved(); };
async function showApp(email){
  $("#loginBox").hidden=true; $("#app").hidden=false; map.invalidateSize();
  $("#whoAmI").innerHTML = email ? `Sessão iniciada como <b>${esc(nameForEmail(email)||email)}</b> <button class="ghost" id="logout" style="padding:2px 8px;font-size:.78rem">Sair</button>` : "";
  const lo=$("#logout"); if (lo) lo.onclick = async()=>{ await sb.auth.signOut(); location.reload(); };
  if (!DEMO){ const { error } = await sb.from("reminders").select("flag,private,owner").limit(1); V2 = !error;
    if (V2){ const r = await sb.from("reminders").select("flag_other").limit(1); V3 = !r.error; }
    if (V3){ const r = await sb.from("reminder_updates").select("id").limit(1); V4 = !r.error; } }
  fillFlagOptions();
  me = nameForEmail(email); fillWho(me);
  $("#tabs").hidden = !V2; $("#flagField").hidden = !V3; $("#flagFilter").hidden = !V3; $("#v2Banner").hidden = V3; $("#v4Banner").hidden = !V3 || V4; $("#savedRow").hidden = !V4;
  $("#fFlag").required = V3;
  if (!V2) scope = "team";
  legend.addTo(map);
  if (V4){ try { await extra.load(); extra.subscribe(); fillSaved(); } catch(e){ console.error(e); } }
  try { await store.load(); store.subscribe(); }
  catch(e){ $("#list").innerHTML = `<div class="empty">Não foi possível carregar a lista. O seu email pode ainda não estar na lista da equipa. Peça a quem configurou o site para o adicionar.</div>`; }
}
(async()=>{
  if (DEMO){ $("#demoBanner").hidden=false; showApp(null); return; }
  sb = supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
  const creds = () => ({ email:$("#loginEmail").value.trim(), password:$("#loginPass").value });
  const msg = t => $("#loginMsg").textContent = t;
  // Only team emails may use the site: the server answers, and anyone else is signed out at once.
  let checking = false;
  async function enter(s){
    if (checking || !$("#app").hidden) return;
    checking = true;
    const { data:{ session:cur } } = await sb.auth.getSession();
    if (!cur) { checking = false; return; }
    const { data:ok, error } = await sb.rpc("is_team_member");
    checking = false;
    if (!error && ok === true) return showApp(s.user.email);
    await sb.auth.signOut();
    $("#loginBox").hidden=false; $("#app").hidden=true;
    msg(error ? "Não foi possível confirmar o acesso: "+error.message : "Este email não tem acesso. Só os emails da equipa podem entrar.");
  }
  const { data:{ session } } = await sb.auth.getSession();
  $("#loginBox").hidden=false;
  if (session) await enter(session);
  sb.auth.onAuthStateChange((_ev, s)=>{ if (s) setTimeout(()=>enter(s), 0); });
  $("#loginForm").onsubmit = async e=>{
    e.preventDefault();
    const { error } = await sb.auth.signInWithPassword(creds());
    if (error) msg(error.message.includes("Invalid") ? "Email ou palavra-passe errados. É a primeira vez? Use Criar conta." : "Não foi possível entrar: "+error.message);
  };
  $("#signupBtn").onclick = async ()=>{
    if (!$("#loginForm").reportValidity()) return;
    const { data, error } = await sb.auth.signUp(creds());
    if (error) return msg(/database error/i.test(error.message) ? "Não foi possível criar a conta: este email não está na lista da equipa. Peça a quem gere o site para o adicionar (no Supabase, tabela team_members)." : "Não foi possível criar a conta: "+error.message);
    if (!data.session) msg("Conta criada. Confirme-a no seu email e depois entre.");
  };
})();

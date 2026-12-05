import { analyze, sizes } from './analyze.js';
import { demo } from './demo.js';
import { extractEditing } from './editing.js';
import { compareProjects, hookTemplates } from './comparison.js';

const glyphs = {
  plus:'<path d="M12 5v14M5 12h14"/>', grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  folder:'<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  film:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4m-4 6h4m10-6h4m-4 6h4"/>',
  chevron:'<path d="m9 6 6 6-6 6"/>', arrow:'<path d="M19 12H5m7-7-7 7 7 7"/>', upload:'<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  download:'<path d="M12 4v12m-5-5 5 5 5-5M4 17v3h16v-3"/>', more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  play:'<path d="m8 5 11 7-11 7z"/>', pause:'<path d="M9 5v14m6-14v14"/>', back:'<path d="M5 5v14m13-13-9 6 9 6z"/>', next:'<path d="M19 5v14M6 6l9 6-9 6z"/>',
  fullscreen:'<path d="M9 3H3v6m12-6h6v6m0 6v6h-6m-12-6v6h6"/>',
  sound:'<path d="M4 10v4h4l4 4V6l-4 4zm11-1a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/>', muted:'<path d="M4 10v4h4l4 4V6l-4 4zm12 0 4 4m0-4-4 4"/>',
  text:'<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>', layers:'<path d="m12 3 9 5-9 5-9-5zm-9 9 9 5 9-5m-18 4 9 5 9-5"/>',
  image:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m3 17 6-5 4 3 3-4 5 5"/>',
  bolt:'<path d="m13 2-9 12h7l-1 8 10-12h-7z"/>', link:'<path d="m10 13 4-4m-6 7-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 10a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1" transform="translate(1 0) scale(.9)"/>',
  settings:'<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="var(--side)"/><circle cx="15" cy="17" r="2" fill="var(--side)"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>', menu:'<path d="M4 6h16M4 12h16M4 18h16"/>', edit:'<path d="m14 5 5 5m-9 9-5 1 1-5L17 4l4 4z"/>',
  check:'<path d="m4 12 5 5L20 6"/>', info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8v.1"/>',
};
const icon = key => `<svg viewBox="0 0 24 24" aria-hidden="true">${glyphs[key]}</svg>`;
const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $ = id => document.getElementById(id);
const btn = (label, action, glyph, className = 'btn', extra = '') => `<button type="button" class="${className}" data-act="${action}" ${extra}>${glyph ? icon(glyph) : ''}${e(label)}</button>`;
const ib = (label, action, glyph, extra = '') => btn('', action, glyph, 'icon-btn', `title="${e(label)}" aria-label="${e(label)}" ${extra}`);
const time = (seconds, tenths = false) => {
  const s = Math.max(0, tenths ? Math.round(seconds*10)/10 : Math.floor(seconds || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}${tenths ? '.' + (Math.round(s*10)%10) : ''}`;
};
const span = s => `${time(s.start, true)}–${time(s.end, true)}`;
const uid = () => crypto.randomUUID();
const dialog = $('dialog');
const localMode = ['127.0.0.1', 'localhost'].includes(location.hostname);
const sidebarPreference = 'shot-notes-sidebar-collapsed';
let sidebarCollapsed = false;
try { sidebarCollapsed = localStorage.getItem(sidebarPreference)==='true'; } catch {}
$('sidebar').parentElement.classList.toggle('sidebar-collapsed',sidebarCollapsed);
let state, mobileOpen = false, playingIndex = -1, currentLine = null;
let videoURL, audioURL, playerToken = 0, toastTimer, busy = false, range = null, selectedTime = 0;
let activeLayer = 'content', contentView = 'shots', followShots = false, autoScrollTop = null;
let draftOpen = false;
const draftSessions = new Map();
let navigation, writeQueue = Promise.resolve();
let evidenceOrigin = null;
const librarySearches = new Map();
const viewMemory = new Map();
let panelPositions = {};
const extracting = new Set();
const demoVideos = new Map();

const db = localMode ? null : new Promise((resolve, reject) => {
  const request = indexedDB.open('shot-notes-v1', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('workspace');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function read() {
  if (localMode) return localRequest('/api/state');
  const store = (await db).transaction('workspace').objectStore('workspace');
  return new Promise((resolve, reject) => {
    const request = store.get('data');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function localRequest(path, options) {
  const response = await fetch(path, options);
  const payload = await response.json().catch(()=>null);
  if (!response.ok || !payload) {
    const error = new Error(payload?.error || '无法访问本地服务，请检查薯角拉片室是否已启动。');
    error.status = response.status;
    throw error;
  }
  return payload;
}

function saveLocal(path, body, keepalive=false) {
  return localRequest(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),keepalive});
}
function change(mutate) {
  const write = writeQueue.then(()=>writeState(mutate));
  writeQueue = write.catch(()=>{});
  return write;
}

async function writeState(mutate) {
  const next = structuredClone(state);
  mutate(next);
  if (localMode) {
    const {revision,folders,selected,viewFolder} = next;
    const projects = next.projects.map(({id,asset,name,folder,created})=>({id,asset,name,folder,created}));
    state = await saveLocal('/api/library',{revision,folders,projects,selected,viewFolder});
    return;
  }
  const tx = (await db).transaction('workspace', 'readwrite');
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    tx.objectStore('workspace').put(next, 'data');
  });
  state = next;
}
const active = () => state.projects.find(p => p.id === navigation?.project);
const folder = id => state.folders.find(f => f.id === id);
const projectsIn = id => state.projects.filter(p => p.folder === id);
const knownSizes = p => [...new Set(p.shots.map(s => s.size).filter(x => x !== '待确认'))];

function readNavigation() {
  const query = new URLSearchParams(location.hash.slice(1));
  const folderId = query.get('folder');
  const projectId = query.get('project');
  return {folder:folder(folderId)?.id ?? '', project:state.projects.find(p=>p.id===projectId)?.id ?? '',
    view:localMode && query.get('view')==='compare' ? 'compare' : 'projects'};
}

function navigationKey(view) {
  const query = new URLSearchParams();
  if (view.folder) query.set('folder',view.folder);
  if (view.view==='compare') query.set('view','compare');
  if (view.project) query.set('project',view.project);
  return query.toString();
}

const mobileLayout = () => matchMedia('(max-width:640px)').matches;
const panelKey = () => draftOpen ? 'draft' : activeLayer==='editing' ? 'editing' : contentView;
const panelPosition = () => mobileLayout()&&!draftOpen ? window.scrollY : $('layer-body')?.scrollTop ?? 0;
function setPanelPosition(top) {
  if (mobileLayout()&&!draftOpen) window.scrollTo(0,top);
  else if ($('layer-body')) $('layer-body').scrollTop=top;
}

function rememberView() {
  if (!navigation) return;
  const player=$('video');
  const origin=document.activeElement?.closest('[data-act="open"]');
  if (player) panelPositions[panelKey()]=panelPosition();
  viewMemory.set(navigationKey(navigation), {
    top:window.scrollY, scrolls:Object.fromEntries([...document.querySelectorAll('[data-scroll]')].map(node=>[node.dataset.scroll,node.scrollLeft])),
    origin:origin?{id:origin.dataset.id,scope:origin.closest('[data-focus-scope]')?.dataset.focusScope}:null,
    details:[...document.querySelectorAll('[data-remember][open]')].map(node=>node.dataset.remember),
    time:player?.currentTime ?? selectedTime, activeLayer, contentView, draftOpen, panelPositions:{...panelPositions},
  });
}

function restoreView() {
  const memory=viewMemory.get(navigationKey(navigation));
  const player=$('video');
  for (const node of document.querySelectorAll('[data-remember]')) node.open=memory?.details.includes(node.dataset.remember) ?? false;
  for (const node of document.querySelectorAll('[data-scroll]')) node.scrollLeft=memory?.scrolls[node.dataset.scroll] ?? 0;
  window.scrollTo(0,memory?.top ?? 0);
  if (player) {
    setPanelPosition(panelPositions[panelKey()] ?? 0);
    if (draftOpen&&panelPositions.draft===undefined) showLatestDraft();
    if (draftOpen&&mobileLayout()&&!memory) $('draft-header').scrollIntoView({block:'start'});
    updateSectionLocation();
  }
  else if (memory?.origin) {
    const {id,scope}=memory.origin;
    const area=scope?document.querySelector(`[data-focus-scope="${CSS.escape(scope)}"]`):$('main');
    area?.querySelector(`[data-act="open"][data-id="${CSS.escape(id)}"]`)?.focus({preventScroll:true});
  }
}

function applyNavigation() {
  navigation=readNavigation();
  const memory=viewMemory.get(navigationKey(navigation));
  selectedTime=memory?.time ?? 0;
  activeLayer=memory?.activeLayer ?? 'content';
  contentView=memory?.contentView ?? 'shots';
  const writingLink=new URLSearchParams(location.hash.slice(1)).get('draft')==='1';
  draftOpen=localMode&&active()?.analysisStatus?.state==='ready'&&(writingLink||Boolean(memory?.draftOpen));
  panelPositions={...memory?.panelPositions};
  range=null; followShots=false; autoScrollTop=null; mobileOpen=false; evidenceOrigin=null;
  render(); restoreView();
}

function navigate(next, replace=false) {
  const key=navigationKey(next);
  if (key===navigationKey(navigation)) {
    if (mobileOpen) setMobileMenu(false,true);
    return;
  }
  rememberView();
  const query=key ? `#${key}` : `${location.pathname}${location.search}`;
  if (replace) history.replaceState(null,'',query);
  else history.pushState({from:navigationKey(navigation)},'',query);
  applyNavigation();
}

function toast(message) {
  clearTimeout(toastTimer);
  const status = dialog.open ? $('form-status') : $('toast');
  status.textContent = message; status.hidden = false;
  toastTimer = setTimeout(() => { status.hidden = true; }, 4600);
}

function renderSide() {
  const sidebar=$('sidebar');
  const scroll=$('sidebar-navigation')?.scrollTop ?? 0;
  const toggleLabel=sidebarCollapsed?'展开侧栏':'收起侧栏';
  sidebar.classList.toggle('open',mobileOpen);
  sidebar.innerHTML = `<div class="sidebar-heading"><div class="brand"><span class="brand-mark"><img src="media/shujiao-avatar.webp" alt="" width="26" height="26"></span><strong>薯角拉片室</strong></div>
    ${btn('','toggle-sidebar','chevron','icon-btn sidebar-toggle',`id="sidebar-toggle" title="${toggleLabel}" aria-label="${toggleLabel}" aria-controls="sidebar-navigation" aria-expanded="${!sidebarCollapsed}"`)}</div>
    <div class="sidebar-navigation" id="sidebar-navigation">
    <button type="button" class="nav ${!navigation.folder ? 'on' : ''}" data-act="all" title="全部项目" aria-label="全部项目" ${!navigation.folder?'aria-current="location"':''}>${icon('grid')}<span>全部项目</span><small class="count">${state.projects.length}</small></button>
    <div class="nav-title"><span class="folder-caption">文件夹</span>${ib('新建文件夹','new-folder','plus')}</div>
    ${state.folders.map(f => `<div class="side-row"><button type="button" class="nav ${navigation.folder === f.id ? 'on' : ''}" data-act="folder" data-id="${f.id}" title="${e(f.name)}" aria-label="${e(f.name)}" ${navigation.folder===f.id?'aria-current="location"':''}>${icon('folder')}<span>${e(f.name)}</span><small class="count">${projectsIn(f.id).length}</small></button>${ib('管理文件夹','folder-menu','more',`data-id="${f.id}"`)}</div>`).join('')}
    </div>`;
  $('sidebar-navigation').scrollTop=scroll;
}

function toggleSidebar() {
  sidebarCollapsed=!sidebarCollapsed;
  $('sidebar').parentElement.classList.toggle('sidebar-collapsed',sidebarCollapsed);
  try { localStorage.setItem(sidebarPreference,String(sidebarCollapsed)); } catch {}
  renderSide();
  $('sidebar-toggle').focus({preventScroll:true});
  updateSectionLocation();
}

function setMobileMenu(open, returnFocus=false) {
  mobileOpen=open;
  renderSide();
  const toggle=$('mobile-menu');
  toggle?.setAttribute('aria-expanded',String(open));
  if (open) $('sidebar').querySelector('button[data-act="all"]')?.focus({preventScroll:true});
  else if (returnFocus) toggle?.focus({preventScroll:true});
}

function renderTop() {
  const back = active() ? btn(navigation.view==='compare'?'返回横向对比':'返回项目列表','back','arrow','btn ghost') : '';
  const context = active() && navigation.folder ? `<span>${e(folder(navigation.folder)?.name)}</span>` : '';
  const inProject=Boolean(active());
  const menu=btn('','toggle-menu','menu','icon-btn mobile-menu',
    'id="mobile-menu" aria-label="打开导航" aria-controls="sidebar" aria-expanded="false"');
  $('topbar').classList.toggle('library-topbar',!inProject);
  $('topbar').innerHTML = `<div class="crumb">${menu}${back}${context}${inProject?'':'<strong class="mobile-brand">薯角拉片室</strong>'}</div>
    ${inProject?btn(localMode?'导入':'上传视频','upload','upload','btn ghost'):''}`;
}

function player(p) {
  return `<section class="panel player-panel"><header class="panel-head"><h2>${icon('film')} 原片</h2><span id="clip-range" class="stamp" role="status" hidden></span></header>
    <div class="screen"><video id="video" controls controlslist="nodownload noremoteplayback" disablepictureinpicture playsinline preload="metadata" aria-label="原片播放器" poster="${e(p.shots[0]?.image)}"></video><div id="media-error" class="media-error" hidden>原片无法播放</div></div>${btn('返回分析位置','return-evidence','arrow','btn ghost player-return','id="player-return" hidden')}</section>`;
}

function projectJumps(chapters) {
  const links=chapters.filter(([key])=>['opening','structure','reuse'].includes(key));
  if (!links.length) return '';
  return `<nav class="project-jumps" aria-label="拉片速览"><span>快速查看</span>
    ${links.map(([key,title,glyph])=>btn(key==='opening'?'开场钩子':title,'jump-report',glyph,'btn ghost',`data-id="report-${key}"`)).join('')}
  </nav>`;
}

function shotsView(p, chapters) {
  if (localMode && p.analysisStatus?.state!=='ready') return analysisProgress(p);
  const stats = sizes.filter(size=>p.shots.some(s=>s.size===size)).map(size=>`${size} ${p.shots.filter(s=>s.size===size).length}`).join(' · ');
  const ratio=Number.isFinite(p.width)&&Number.isFinite(p.height)&&p.width>0&&p.height>0?` style="--shot-aspect:${p.width}/${p.height}"`:'';
  return `<div id="project-jumps">${projectJumps(chapters)}</div><div class="shot-summary">${p.shots.length} 个镜头 · ${knownSizes(p).length} 种景别${stats?`<span>${e(stats)}</span>`:''}</div><div class="shots" id="shot-list"${ratio}>${p.shots.map(shotCard).join('')}</div>`;
}

function reportChapters(p) {
  if (localMode && p.analysisStatus?.state!=='ready') return [];
  const h = p.hook;
  const {review,spoken}=p;
  const observations = p.observations?.length ? `<section class="observations"><h3>脚本结构</h3>${reviewRows(p.observations)}</section>` : '';
  const hook = review?.hook ? reviewQuote(review.hook,'开场钩子',h) : h ? `<section class="hook"><div class="hook-head">开场钩子<span class="spacer"></span>${evidenceButton(h)}</div><blockquote>${h.text ? `“${e(h.text)}”` : '未识别'}</blockquote>${h.text && h.why ? `<p>${e(h.why)}</p>` : ''}</section>` : '';
  const trust=spoken?.trust;
  const anchors=trust?.anchors ?? [];
  const reuse=spoken?.reuse?.length ? spoken.reuse : review?.reuse ?? [];
  const structure = `${spoken?`<section class="review-copy report-lead"><h3>${e(spoken.structureName||(spoken.structure==='其他'?'其他结构':spoken.structure))}</h3><p>${e(spoken.core)}</p></section>`:''}
    ${review?reviewStructure(review):observations}${spoken?.usefulWindows.length?`<details class="review-subsection" data-remember="useful"><summary>干货区间</summary>${reviewRows(spoken.usefulWindows)}</details>`:''}`;
  return [
    ['opening','选题与开场','bolt',spoken?openingReport(spoken):hook],
    ['trust','人设与信任','check',trust?`<section class="observations"><h3>${e(trust.style)}</h3>${trust.memory?`<p class="spoken-memory">${e(trust.memory)}</p>`:''}${reviewRows(anchors)}</section>`:''],
    ['structure','叙事结构','layers',spoken||review||observations?structure:''],
    ['copy','文案','text',review?copyDetails(p):''],
    ['reuse','可复用做法','check',reuse.length||spoken?.limits?`${reviewRows(reuse)}${spoken?.limits?`<section class="report-caution"><h3>不适合照搬的点</h3><p>${e(spoken.limits)}</p></section>`:''}
      ${localMode?btn('用这个对标写稿','draft-toggle','edit','btn primary report-write'):''}`:''],
  ].filter(([, , ,body])=>body);
}

function reportIndex(chapters) {
  return chapters.map(([key,title])=>btn(title,'section','','view-control',`data-id="report-${key}" aria-controls="report-${key}"`)).join('');
}

function analysisView(p, chapters) {
  if (localMode && p.analysisStatus?.state!=='ready') return '<p class="notice">等待逐镜头分析</p>';
  const status=p.spokenStatus;
  const progress=!p.spoken&&status&&status.state!=='ready'?`<div class="notice" role="status"><span data-progress="spokenStatus">${e(status.message)}</span>${status.state==='failed'?btn('重试','retry','','btn'):''}</div>`:'';
  return `${p.warning?`<div class="notice">${e(p.warning)}</div>`:''}${chapters.map(([key,title,glyph,body])=>`<section id="report-${key}" class="report-chapter ${key}" aria-labelledby="report-heading-${key}">
    <header class="report-chapter-head">${icon(glyph)}<h2 id="report-heading-${key}">${e(title)}</h2></header><div class="report-chapter-body">${body}</div></section>`).join('')}${progress}${reviewProgress(p)}`;
}

function openingReport(spoken) {
  const {first}=spoken;
  const frameCards = spoken.opening.map(row=>`<button class="opening-frame" type="button" data-act="evidence" data-start="${row.start}" data-end="${row.end}">${row.image?`<img src="${e(row.image)}" alt="">`:''}<span>${e(row.title)} <span class="stamp">播放 ${span(row)}</span></span></button>`).join('');
  return `<section class="review-copy report-lead"><h3>${e(spoken.direction)}</h3><p>${e(spoken.angle)}</p></section>
    <section class="hook"><div class="hook-head">开场钩子${spoken.hook&&spoken.hook!=='其他'?` · ${e(spoken.hook)}`:''}<span class="spacer"></span>${first?evidenceButton(first):''}</div>${first?`<blockquote>${e(first.text)}</blockquote>${first.source==='screen'?'<p>原片开场文字</p>':''}`:''}${spoken.hookReason?`<p>${e(spoken.hookReason)}</p>`:''}</section>
    ${frameCards?`<section class="review-copy"><h3>前 3 秒画面</h3><div class="opening-frames">${frameCards}</div></section>`:''}
    ${spoken.origin||spoken.series?`<section class="review-copy"><h3>选题来源</h3>${spoken.origin?`<p>${e(spoken.origin)}</p>`:''}${spoken.series?`<p>${e(spoken.series)}</p>`:''}</section>`:''}`;
}

function evidenceButton(row, label=span(row)) {
  return btn(`播放 ${label}`,'evidence','play','stamp evidence-play',`data-start="${row.start}" data-end="${row.end}"`);
}

function reviewRows(rows) {
  return rows.map(row=>`<article class="observation"><span><strong>${e(row.title)}</strong>${evidenceButton(row)}</span>${row.detail?`<p>${e(row.detail)}</p>`:''}</article>`).join('');
}

function reviewQuote(item, label, fallback) {
  if (!item) return '';
  const {quotes} = item;
  const range = quotes.length ? {start:quotes[0].start,end:Math.max(...quotes.map(row=>row.end))} : fallback;
  const speech = [...new Set(quotes.filter(row=>row.source==='speech').map(row=>row.text))];
  const plain = text=>text.replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
  const transcript = plain(speech.join(''));
  const screen = [...new Set(quotes.filter(row=>row.source==='screen').map(row=>row.text))].filter(text=>!transcript.includes(plain(text)));
  const text = (speech.length?speech:screen).map(e).join(' / ');
  return `<section class="hook"><div class="hook-head">${[label,item.type].filter(Boolean).map(e).join(' · ')}<span class="spacer"></span>${range?evidenceButton(range):''}</div>${text?`<blockquote>${text}</blockquote>`:''}${speech.length&&screen.length?`<p>画面文字 ${screen.map(e).join(' / ')}</p>`:''}${item.detail?`<p>${e(item.detail)}</p>`:''}</section>`;
}

function reviewStructure(review) {
  return `<section class="observations"><h3>叙事分段</h3>${reviewRows(review.segments)}</section>
    <details class="review-subsection" data-remember="points"><summary>有效信息 ${review.points.length} 个 · ${review.density} 个/分钟</summary>${reviewRows(review.points)}</details>
    ${review.pacing.length?`<details class="review-subsection" data-remember="pacing"><summary>节奏细节</summary>${reviewRows(review.pacing)}</details>`:''}
    ${reviewQuote(review.cta,'结尾引导')}`;
}

function copyDetails(p) {
  const {title,copyMarks,transcript}=p.review;
  if (!title && !copyMarks.length && !transcript.length) return '';
  return `${title?`<section class="review-copy">
    <h3>标题</h3>${p.note.title!==p.name?`<p>${e(p.note.title)}</p>`:''}${title.keywords.length?`<p>${title.keywords.map(e).join(' · ')}</p>`:''}<p>${e(title.detail)}</p></section>`:''}
    ${copyMarks.map(item=>reviewQuote(item,'')).join('')}
    ${transcript.length?`<details class="review-subsection" data-remember="transcript"><summary>完整口播转录</summary>${reviewRows(transcript.map(row=>({...row,title:row.text})))}</details>`:''}`;
}

function reviewProgress(p) {
  if (!p.reviewStatus || p.reviewStatus.state==='ready') return '';
  return `<div class="notice" role="status"><span data-progress="reviewStatus">${e(p.reviewStatus.message)}</span>${p.reviewStatus.state==='failed'?btn('重试','retry','','btn'):''}</div>`;
}

const noteDate = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', year:'numeric', month:'numeric', day:'numeric', weekday:'short', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
const noteCount = new Intl.NumberFormat('zh-CN');
const noteMetrics = [['likes','赞'],['saves','收藏'],['comments','评论'],['shares','分享']];

function noteComment(comment) {
  return `<li>${comment.author?'<strong>作者 </strong>':''}${e(comment.text)}${comment.replies?.length?`<ul>${comment.replies.map(noteComment).join('')}</ul>`:''}</li>`;
}

function noteDetails(p) {
  const {note,review}=p;
  if (!note) return '';
  const metrics = note.metrics ?? {};
  const counters = noteMetrics
    .filter(([key])=>Number.isInteger(metrics[key]))
    .map(([key,label])=>`<span>${label} <b>${noteCount.format(metrics[key])}</b></span>`);
  if (metrics.likes > 0 && Number.isInteger(metrics.saves)) counters.push(`<span>收藏 / 点赞 <b>${(100*metrics.saves/metrics.likes).toFixed(1)}%</b></span>`);
  const details = [note.author, note.followerBand?`${note.followerBand} 粉丝`:'粉丝量级待核对',Number.isFinite(note.publishedAt)?noteDate.format(note.publishedAt):''].filter(Boolean).map(e).join(' · ');
  const description = note.description?.replace(/#[^#\n]+\[话题\]#/g,'').trim();
  const history = note.metricsHistory ?? [{time:note.fetchedAt,metrics}];
  const latest = Date.parse(history.at(-1)?.time);
  const snapshots = history.length > 1 ? `<details class="note-metrics-history"><summary>互动记录</summary><table><thead><tr><th scope="col">采集时间</th>${noteMetrics.map(([,label])=>`<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${history.slice(-7).reverse().map(item=>`<tr><td>${e(noteDate.format(Date.parse(item.time)))}</td>${noteMetrics.map(([key])=>`<td>${Number.isInteger(item.metrics[key])?noteCount.format(item.metrics[key]):'—'}</td>`).join('')}</tr>`).join('')}</tbody></table></details>` : '';
  return `<section class="note-overview">
    <div class="note-info">${note.cover?`<img src="${e(note.cover)}" alt="笔记封面" loading="lazy">`:''}
      <div><a href="${e(note.url)}" target="_blank" rel="noopener noreferrer">查看原笔记 ↗</a>${details?`<p>${details}</p>`:''}
      ${counters.length?`<div class="note-counts">${counters.join('')}</div>`:''}
      <div class="note-data-actions">${Number.isFinite(latest)?`<span>采集于 ${e(noteDate.format(latest))}</span>`:''}${btn('更新数据','refresh-metrics','','btn ghost')}</div></div></div>
    ${snapshots}
    ${description?`<p class="note-description">${e(description)}</p>`:''}
    ${note.tags?.length?`<p class="note-tags">${note.tags.map(tag=>`<span>#${e(tag)}</span>`).join('')}</p>`:''}
    ${note.comments?.length?`<details class="note-comments"><summary>公开评论${note.hasMoreComments?'（部分）':''}</summary>${review?.comments?`<p>${e(review.comments)}</p>`:''}<ul>${note.comments.map(noteComment).join('')}</ul></details>`:''}</section>`;
}

function analysisProgress(p) {
  const status = p.analysisStatus;
  const failed=status?.state==='failed';
  return `<div class="analysis-state${failed?' failed':''}">
    <div class="analysis-state-head"${failed?'':' role="status"'}>${icon(failed?'info':'film')}
      <div><strong>${failed?'分析遇到问题':status?.state==='queued'?'已加入分析队列':'正在分析原片'}</strong>
        <p data-progress="analysisStatus">${e(status?.message ?? '等待分析…')}</p></div>
    </div>
    ${failed?btn('重试','retry','','btn primary'):'<p class="analysis-state-help">分析会在后台继续，你可以先返回项目库。</p>'}
  </div>`;
}

function shotCard(shot,i) {
  const lines = shot.lines ?? [];
  const captions = shot.captions ?? [];
  const display = captions.length ? captions : lines;
  const copy = display.length ? display.map(line=>{
    const uncertain = line.confidence==='uncertain' && !line.text.includes('〔待核对〕');
    return `<span data-line="${line.start}" data-end="${line.end}">${e(line.text)}${uncertain?'〔待核对〕':''}</span>`;
  }).join(localMode?' ': '') : e(shot.copy);
  const label = localMode && copy ? `<small class="copy-source">${captions.length?'原片字幕':'口播转录'}</small>` : '';
  const full = localMode ? lines.filter(line=>line.end>shot.end+.08).map(line=>`<button class="stamp full-sentence" data-act="evidence" data-start="${line.start}" data-end="${line.end}" type="button">整句回放 ${span(line)}</button>`).join('') : '';
  return `<article class="shot-entry"><button type="button" class="shot" data-act="jump" data-i="${i}" aria-label="播放镜头 ${i+1}，${span(shot)}"><span class="thumb"><img alt="" src="${e(shot.image)}" ${i>6?'loading="lazy"':''}></span><span class="text"><span class="shot-head"><strong><span class="tag">${e(shot.size)}</span>${shot.title && !shot.copy.startsWith(shot.title) ? e(shot.title) : ''}</strong><span class="stamp shot-time">${icon('play')} ${span(shot)} · ${(shot.end-shot.start).toFixed(1)}s</span></span>${copy ? `<span class="shot-copy">${label}${copy}</span>` : ''}</span></button>${full}</article>`;
}

const editParts = [['subtitles','未提取到字幕'],['bgm','未找到可试听的音频'],['effects','未识别到可核对的特效']];
const editSections = [['edit-visual','画面'],['edit-caption','字幕'],['edit-sound','声音'],['edit-effect','特效']];
const editSlot = name => `<div id="edit-${name}" class="edit-result" role="status"></div>`;

function editingReview(p) {
  const {cover,visualShots,sound}=p.review ?? {};
  const visual = Object.entries(visualShots ?? {}).map(([index,item])=>{
    const shot=p.shots[Number(index)-1];
    return {...shot,detail:[item.composition,item.movement,item.material].filter(Boolean).join(' · ')};
  });
  const coverDetails = cover ? `<section class="note-info"><img src="${e(p.note.cover)}" alt="笔记封面" loading="lazy"><div><h3>${e(cover.text||'封面')}</h3>${[cover.palette,cover.typography,cover.composition].filter(Boolean).map(text=>`<p>${e(text)}</p>`).join('')}</div></section>` : '';
  const spoken = p.spoken;
  const broll = spoken?.broll.map(row=>({...row,title:`${row.type} · ${p.shots[row.shot-1].title}`})) ?? [];
  const rhythm = spoken?`<section class="review-copy"><h3>剪辑节奏</h3><p>${broll.length?`${broll.length} 段补充素材 · 约每 ${spoken.brollEvery} 秒一段`:'未见补充素材'}</p></section>${broll.length?`<details class="review-subsection" data-remember="broll"><summary>B-roll 明细</summary>${reviewRows(broll)}</details>`:''}<section class="observations">${reviewRows(spoken.rhythm)}</section>`:'';
  return `<section class="edit-part" id="edit-visual"><h2>画面</h2>${coverDetails}${rhythm}${visual.length?`<details class="review-subsection" data-remember="visual"><summary>构图与镜头运动</summary>${reviewRows(visual)}</details>`:''}${!p.review?reviewProgress(p):''}</section>
    <section class="edit-part" id="edit-caption"><h2>字幕样式</h2>${spoken?`<p class="caption-strategy">${e(spoken.subtitleStrategy)}</p>`:''}${editSlot('subtitles')}</section>
    <section class="edit-part" id="edit-sound"><h2>声音</h2>${editSlot('bgm')}${sound?soundReview(sound):''}</section>
    <section class="edit-part" id="edit-effect"><h2>特效</h2>${editSlot('effects')}</section>`;
}

async function copyFieldText(field) {
  try {
    await navigator.clipboard.writeText(field.value);
    return true;
  } catch {
    field.focus();
    field.select();
    return document.execCommand('copy');
  }
}

function openEditingReference(project) {
  const {name, duration, shots, hook, observations, review, spoken, editing} = project;
  const reference = {name, duration, hook, observations, shots, review, spoken, editing};
  const analysis = JSON.stringify(reference, (key, value) =>
    ['image', 'audioPath'].includes(key) || typeof value === 'string' && value.startsWith('blob:') ? undefined : value);
  const instruction = [
    '参考以下视频拆解，与我讨论自己的选题、脚本或剪辑。先确认我想写稿还是剪片。',
    '写稿时保留适用的结构，使用我提供的经历和事实。剪片时将参考时间段对应到我提供的实拍素材，说明剪点、字幕和声音。若已配置剪辑 Skill，可按我的偏好制作可编辑草稿；若只能处理文字，请给出逐段剪辑清单。',
    '参考分析中的时间单位为秒。需要核对画面或原声时，请向我要对应片段。',
    analysis
  ].join('\n\n');
  modal('剪辑参考', `<p>复制完整拆解，粘贴到你常用的智能体，再附上自己的选题或素材。</p>
    <label class="field">给智能体的任务<textarea id="edit-reference-task" rows="9" readonly>${e(instruction)}</textarea></label>`, async () => {
    if (await copyFieldText($('edit-reference-task'))) { close(); toast('剪辑任务已复制'); }
    else { const status=$('form-status'); status.textContent='任务已选中，可以按 Ctrl+C 复制。'; status.hidden=false; }
  }, '复制剪辑任务');
}

function soundReview(sound) {
  const voice=sound.voice;
  const music = sound.music.length ? `<div class="review-audio-times">${sound.music.map(row=>evidenceButton(row)).join('')}</div>` : '';
  return `<section class="review-copy sound-review">
      <h3>配乐区间</h3>${sound.styles.length?`<p>风格线索 ${sound.styles.map(e).join(' · ')}</p>`:sound.music.length?'<p>风格待核对</p>':''}${music||`<p>${sound.status==='unavailable'?'音频分类模型不可用':'暂无可确认的配乐区间'}</p>`}
      <h3>音效与环境音</h3>${sound.events.length?`<div class="review-audio-times">${sound.events.map(row=>evidenceButton(row,`疑似${row.title} ${span(row)}`)).join('')}</div>`:`<p>${sound.status==='unavailable'?'音频分类模型不可用':'暂无可确认的落点'}</p>`}
      ${voice?`<h3>人声</h3>${voice.rate?`<p>约 ${voice.rate} 字词/分钟</p>`:''}${sound.delivery?`<p>${e(sound.delivery)}</p>`:''}${voice.pauses.length?`<div class="review-audio-times">${voice.pauses.map(row=>evidenceButton(row,`停顿 ${span(row)}`)).join('')}</div>`:''}`:''}
    </section>`;
}

function renderEditPart(p, name) {
  const slot = $(`edit-${name}`);
  if (!slot) return;
  const result = p.editing?.[name];
  if (name==='bgm' && audioURL) { URL.revokeObjectURL(audioURL); audioURL=null; }
  const empty = editParts.find(([key])=>key===name)[1];
  if (result?.failed) { slot.textContent='提取失败'; return; }
  if (localMode && p.analysisStatus?.state==='failed') { slot.textContent='分析失败'; return; }
  if (result===undefined && !p.demo) { slot.textContent='提取中…'; return; }
  if (!result || (Array.isArray(result) && !result.length)) { slot.textContent=empty; return; }
  if (name==='bgm') {
    if (result.audio) audioURL=URL.createObjectURL(result.audio);
    const source=result.audioPath ?? audioURL;
    const status=result.voice==='detected' ? ' · 含人声' : result.voice==='unknown' ? ' · 人声未确认' : '';
    slot.innerHTML=`<h3>BGM 试听</h3><div class="audio-preview"><audio id="bgm-audio" controls controlslist="noremoteplayback" preload="metadata" src="${e(source)}" aria-label="原声音频片段"></audio><span class="num">${span(result)}${status}</span></div>`;
    $('bgm-audio').addEventListener('play', ()=>$('video')?.pause());
    return;
  }
  slot.innerHTML=`<div class="edit-images ${name}">${result.map((item,index)=>{
    const img=`<img src="${e(item.image)}" alt="${e(item.text || item.type)}" loading="lazy">`;
    const evidence=localMode?`<button class="evidence-image" type="button" data-act="evidence" data-start="${Math.max(0,item.time-.35)}" data-end="${Math.min(p.duration,item.time+1.4)}" aria-label="回看 ${e(item.text || item.type)}">${img}</button>`:img;
    const style = name==='subtitles' && p.review?.subtitleStyles?.[index+1];
    return `<figure>${evidence}${item.type || style ? `<figcaption>${e(item.type||style)} <span class="num">${time(item.time,true)}</span></figcaption>` : ''}</figure>`;
  }).join('')}</div>`;
}

function fillEditing(p) {
  for (const [name] of editParts) renderEditPart(p,name);
  if (p.demo || !p.video || extracting.has(p.id) || editParts.every(([name])=>Object.hasOwn(p.editing ?? {},name))) return;
  extracting.add(p.id);
  extractEditing(p, async (name,value)=>{
    await change(s=>{
      const item=s.projects.find(project=>project.id===p.id);
      if (item) (item.editing ??= {})[name]=value;
    });
    if (active()?.id===p.id) renderEditPart(active(),name);
  }).catch(()=>{
    if (active()?.id!==p.id) return;
    for(const [name] of editParts) if(active().editing?.[name]===undefined) $(`edit-${name}`).textContent='保存失败';
  }).finally(()=>extracting.delete(p.id));
}

function setLayer(layer) {
  if (activeLayer===layer) return;
  panelPositions[panelKey()]=panelPosition();
  activeLayer=layer;
  followShots=false;
  autoScrollTop=null;
  $('content-layer').hidden=layer!=='content';
  $('editing-layer').hidden=layer!=='editing';
  $('content-controls').hidden=layer!=='content';
  $('editing-controls').hidden=layer!=='editing';
  document.querySelectorAll('[data-act="layer"]').forEach(button=>{
    const selected=button.dataset.id===layer;
    button.classList.toggle('active',selected);
    button.setAttribute('aria-selected',String(selected));
    button.tabIndex=selected?0:-1;
  });
  syncReportIndex();
  restorePanelPosition();
  updateSectionLocation();
  if (layer==='content') { $('bgm-audio')?.pause(); updatePlayer(); }
  else if (!localMode && active() && !extracting.has(active().id)) fillEditing(active());
}

function setContentView(view) {
  if (contentView===view) return;
  panelPositions[panelKey()]=panelPosition();
  contentView=view;
  followShots=false;
  $('shots-view').hidden=view!=='shots';
  $('report-view').hidden=view!=='report';
  for (const button of document.querySelectorAll('[data-act="content-view"]')) button.setAttribute('aria-pressed',String(button.dataset.id===view));
  syncReportIndex();
  restorePanelPosition();
  updateSectionLocation();
  updatePlayer();
}

function restorePanelPosition() {
  const start=mobileLayout()?window.scrollY+$('analysis').getBoundingClientRect().top:0;
  setPanelPosition(panelPositions[panelKey()] ?? start);
}

function scrollToSection(id) {
  const section=$(id);
  if (!section) return;
  if (active() && !mobileLayout()) {
    const panel=$('layer-body');
    panel.scrollTop+=section.getBoundingClientRect().top-panel.getBoundingClientRect().top-10;
  } else section.scrollIntoView({block:'start'});
  updateSectionLocation();
}

function syncReportIndex() {
  const index=$('report-nav');
  if (!index) return;
  index.hidden=draftOpen||activeLayer!=='content'||contentView!=='report'||!index.childElementCount;
  updateSectionLocation();
}

function updateSectionLocation() {
  const index=activeLayer==='editing'?$('editing-controls'):$('report-nav');
  const panel=$('layer-body');
  if (!index||index.hidden||!panel) return;
  const items=[...index.querySelectorAll('[data-act="section"]')];
  if (!items.length) return;
  const top=mobileLayout()?Math.max(0,index.getBoundingClientRect().bottom):panel.getBoundingClientRect().top;
  const atBottom=!mobileLayout()&&panel.scrollHeight>panel.clientHeight&&panel.scrollHeight-panel.scrollTop-panel.clientHeight<3;
  const current=atBottom?items.at(-1):items.findLast(item=>$(item.dataset.id)?.getBoundingClientRect().top<=top+24)??items[0];
  const previous=index.querySelector('[aria-current="location"]');
  if (previous===current) return;
  previous?.removeAttribute('aria-current');
  current.setAttribute('aria-current','location');
  const bounds=index.getBoundingClientRect();
  const rect=current.getBoundingClientRect();
  if (rect.right>bounds.right) index.scrollLeft+=rect.right-bounds.right+8;
  else if (rect.left<bounds.left) index.scrollLeft+=rect.left-bounds.left-8;
}

function libraryProjects() {
  return (navigation.folder ? projectsIn(navigation.folder) : state.projects).slice().sort((a,b)=>b.created-a.created);
}

function renderLibraryProjects() {
  const area=$('library-results');
  if (!area) return;
  const projects=libraryProjects();
  const query=$('library-search')?.value.trim().toLocaleLowerCase() ?? '';
  const matches=query ? projects.filter(p=>[p.name,p.fileName,p.note?.title,p.note?.author,...(p.note?.tags??[])]
    .some(value=>String(value??'').toLocaleLowerCase().includes(query))) : projects;
  $('library-count').textContent=query?`${matches.length} / ${projects.length} 个项目`:`${projects.length} 个项目`;
  area.innerHTML=query&&!matches.length
    ? `<div class="empty"><p>没有找到匹配的项目</p>${btn('清除搜索','clear-library-search','','btn ghost')}</div>`
    : projectList(matches);
}

function renderList() {
  const f = folder(navigation.folder);
  const list = libraryProjects();
  const oldSearch=$('library-search');
  const keepFocus=oldSearch&&oldSearch===document.activeElement;
  const query=librarySearches.get(navigation.folder) ?? '';
  const comparing=navigation.view==='compare';
  const tabs=localMode?`<nav class="view-controls library-controls" aria-label="项目库视图">${[['projects','项目'],['compare','横向对比']].map(([id,label])=>btn(label,'library-view','','view-control',`data-id="${id}" aria-pressed="${navigation.view===id}"`)).join('')}</nav>`:'';
  $('main').innerHTML = `<div class="main-wrap library-wrap"><header class="library-hero${comparing?' compact':''}">
    <div class="library-heading"><h1>${e(f?.name ?? '项目库')}</h1>
      <div class="library-import">${btn(localMode?'导入视频':'上传视频','upload','upload','btn primary')}
        <span>${localMode?'小红书链接或本地视频':'从设备选择视频'}</span></div>
    </div>
    <div class="library-art" aria-hidden="true">
      <img class="library-ip" src="media/shujiao-star.webp" alt="" width="1254" height="1254" decoding="async">
      <img class="library-camera" src="media/camcorder-sticker.png" alt="" decoding="async">
    </div>
    </header>
    <div class="library-toolbar">${tabs}
      ${comparing?'':`<div class="library-filter" role="search" aria-label="搜索项目">
        <span id="library-count" role="status"></span>
        <input id="library-search" type="search" aria-label="搜索项目" placeholder="搜索标题、作者或话题" value="${e(query)}" autocomplete="off">
      </div>`}
    </div>
    ${comparing?comparisonView(compareProjects(list),list):'<div id="library-results"></div>'}</div>`;
  if (!comparing) renderLibraryProjects();
  if (keepFocus) $('library-search')?.focus({preventScroll:true});
}

function projectList(projects) {
  if (!projects.length) return '<div class="empty"><p>导入视频后，原片和拉片结果会保存在这里。</p></div>';
  return `<div class="project-list" data-focus-scope="list">${projects.map(p=>{
    const thumb=p.note?.cover ?? p.shots[0]?.image;
    const status=p.analysisStatus?.state==='ready' ? p.spokenStatus ?? p.reviewStatus ?? p.analysisStatus : p.analysisStatus;
    const phase=status?.state==='failed'?'failed':status&&status.state!=='ready'?'pending':'ready';
    const stateLabel=phase==='ready'?'已完成':phase==='failed'?'分析失败':
      p.analysisStatus?.state==='queued'?'排队中':p.analysisStatus?.state!=='ready'?'镜头分析中':
      p.reviewStatus?.state!=='ready'?'内容与剪辑分析中':'口播分析中';
    const metadata=[p.note?'小红书':'本地视频',Number.isFinite(p.duration)?time(p.duration):''].filter(Boolean).join(' · ');
    return `<article class="project-list-item"><button type="button" class="library-project" data-act="open" data-id="${p.id}">
      <span class="project-cover">${thumb?`<img src="${e(thumb)}" alt="" loading="lazy">`:`<span class="project-placeholder" aria-hidden="true">${icon('film')}</span>`}</span>
      <strong>${e(p.name)}</strong><span class="project-card-meta">${e(metadata)}</span></button><div class="project-card-footer"><span class="project-status ${phase}">${stateLabel}</span>${ib('管理项目','project-menu','more',`data-id="${p.id}"`)}</div></article>`;
  }).join('')}</div>`;
}

function libraryTable(projects) {
  const rows = projects.map(p=>{
    const {review,note,spoken}=p;
    const stats = note?.metrics ?? {};
    const metrics = [['likes','赞'],['saves','藏'],['comments','评'],['shares','分享']].filter(([key])=>Number.isInteger(stats[key])).map(([key,label])=>`${label} ${noteCount.format(stats[key])}`).join(' · ');
    const ratio = stats.likes>0 && Number.isInteger(stats.saves) ? `${(stats.saves/stats.likes*100).toFixed(1)}%` : '';
    const mark = review?.copyMarks.find(item=>item.type==='金句') ?? review?.copyMarks[0];
    const thumb = note?.cover ?? p.shots[0]?.image;
    const basis=[note?.author,note?.followerBand,Number.isFinite(note?.publishedAt)?noteDate.format(note.publishedAt):'',p.duration?time(p.duration):''].filter(Boolean).map(e).join(' · ');
    const structure=review?.segments.map(s=>`${time(s.end)} ${s.title}`).join(' → ');
    return `<tr><th scope="row"><button type="button" class="library-project" data-act="open" data-id="${p.id}">${thumb?`<img src="${e(thumb)}" alt="" loading="lazy">`:''}<span>${e(p.name)}${basis?`<span>${basis}</span>`:''}</span></button>
      ${note?.url?`<a href="${e(note.url)}" target="_blank" rel="noopener noreferrer">原笔记 ↗</a>`:''}</th>
      <td>${e(spoken?.direction||'—')}</td><td><strong>${e(spoken?.hook || review?.hook?.type || '—')}</strong>${spoken?.first?`<div>${e(spoken.first.text)}</div>`:''}</td>
      <td><strong>${e(spoken?.structureName||spoken?.structure||'')}</strong>${e(structure||'—')}</td><td>${e(mark?.quotes[0]?.text || '—')}</td>
      <td>${spoken?spoken.brollEvery?`约 ${spoken.brollEvery}s / 段`:'无':'—'}</td><td>${e(metrics||'—')}${ratio?`<div>藏/赞 ${ratio}</div>`:''}</td>
      <td>${e(spoken?.reuse[0]?.title || review?.reuse[0]?.title || '—')}</td><td>${ib('管理项目','project-menu','more',`data-id="${p.id}"`)}</td></tr>`;
  });
  return `<div class="library-scroll project-comparison" role="region" aria-label="项目对比表" tabindex="0" data-scroll="details" data-focus-scope="details"><table class="library-table"><thead><tr><th>项目</th><th>选题</th><th>钩子</th><th>结构</th><th>文案亮点</th><th>B-roll</th><th>互动</th><th>可复用做法</th><th aria-label="管理"></th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function distributionTable(title, rows, size) {
  return `<section><h3>${e(title)}</h3><table><thead><tr><th scope="col">类型</th><th scope="col">条数</th><th scope="col">占比</th></tr></thead>
    <tbody>${rows.map(row=>`<tr><th scope="row">${e(row.label)}</th><td>${row.count}</td><td>${(row.count*100/size).toFixed(0)}%</td></tr>`).join('')}</tbody></table></section>`;
}

function comparisonView(cohort, projects) {
  if (!cohort.analysed) return '<div class="empty">暂无已完成的分析</div>';
  const {analysed,total,metrics,ranked,hooks,structures,topics,useful,broll,duration,questions,authors,fallbackReuse}=cohort;
  const names=(items,count=2)=>items.slice(0,count).map(row=>`${row.label}（${row.count} 条）`).join('、');
  const snapshotRows = metrics.map(row=>`<tr><th scope="row">${btn(row.project.name,'open','','cohort-link',`data-id="${row.project.id}"`)}</th>
    ${noteMetrics.map(([key])=>`<td>${Number.isInteger(row.project.note.metrics[key])?noteCount.format(row.project.note.metrics[key]):'—'}</td>`).join('')}
    <td>${row.ratio===null?'—':`${(row.ratio*100).toFixed(1)}%`}</td><td>${row.age===null?'—':`${row.age.toFixed(1)} 天`}</td><td>${row.growth?`观察期间收藏 +${row.growth} · 来源待确认`:'来源待确认'}</td></tr>`).join('');
  const stats = `<section class="cohort"><header class="cohort-header"><h2>横向统计 <span>${analysed} / ${total} 条已拆解</span></h2>${btn('赛道说明书','section','','btn ghost','data-id="playbook"')}</header><div class="cohort-grid">
    ${distributionTable('钩子类型',hooks,analysed)}${distributionTable('结构模型',structures,analysed)}${distributionTable('选题切口',topics,analysed)}
    <section class="cohort-metrics"><h3>数据表现</h3>${snapshotRows?`<div class="library-scroll" data-scroll="metrics" data-focus-scope="metrics"><table><thead><tr><th>笔记</th>${noteMetrics.map(([,label])=>`<th>${label}</th>`).join('')}<th>藏/赞</th><th>发布后</th><th>流量线索</th></tr></thead><tbody>${snapshotRows}</tbody></table></div>`:'<p>暂无公开互动数据。</p>'}</section></div></section>`;
  const speed=[duration?`时长中位数 ${time(duration)}`:'',useful?`干货起止中位数 ${time(useful.start)}–${time(useful.end)}（${useful.count} 条）`:'',broll?`B-roll 约每 ${broll.median} 秒一段，范围 ${broll.min}–${broll.max} 秒（${broll.count} 条）`:''].filter(Boolean).join(' · ');
  const top = ranked.slice(0,3).map(({project,ratio})=>`<li>${btn(project.name,'open','','cohort-link',`data-id="${project.id}"`)} <b>${(ratio*100).toFixed(1)}%</b>
    ${project.spoken?`<p>${[project.spoken.direction,project.spoken.hook,project.spoken.structure,project.spoken.coverStyles.join('＋'),project.review?.title?.keywords.join('、')].filter(Boolean).map(e).join(' · ')}</p>`:''}</li>`).join('');
  const gaps=questions.slice(0,4).map(row=>`<li>${e(row.text)} ${btn(row.title,'open','','cohort-link',`data-id="${row.id}"`)}</li>`).join('');
  const leading=hooks.find(row=>hookTemplates[row.label]);
  const book=`<section class="cohort" id="playbook" data-focus-scope="playbook"><header class="cohort-header"><h2>赛道说明书</h2></header><div class="cohort-book">
    ${analysed<10?`<p>当前 ${analysed} 条样本，先记录观察，满 10 条再判断是否形成规律。</p>`:''}
    <section><h3>主流钩子</h3><p>${e(names(hooks))}</p></section>
    <section><h3>主流结构</h3><p>${e(names(structures))}</p>${speed?`<p>${e(speed)}</p>`:''}</section>
    <section><h3>选题地图</h3><p>${e(names(topics,4))}</p>${gaps?`<p>公开评论里未见回复的问题</p><ul>${gaps}</ul>`:''}</section>
    <section><h3>我的打法</h3><p>${leading?`${e(leading.label)} · ${e(hookTemplates[leading.label])}`:fallbackReuse?e(fallbackReuse.detail):'选一个能从原片核对的开场方式做小样。'}</p>
    ${topics[0]?`<p>从「${e(topics[0].label)}」收窄到一个明确人群和使用场景。${structures[0]?.label==='其他'?'按问题、方案和操作步骤排结构。':`用「${e(structures[0]?.label)}」排结构。`}对比两种开场时，尽量保持结构、时长和采集窗口一致。</p>`:''}</section>
    ${top?`<section><h3>收藏 / 点赞靠前的笔记</h3><ul>${top}</ul></section>`:''}</div></section>`;
  const account = authors.length ? `<details class="cohort" data-remember="accounts"><summary>同账号对比</summary><div class="cohort-book">${authors.map(group=>{
    const {earlier,recent}=group;
    const nearAges=earlier.age!==null&&recent.age!==null&&Math.abs(earlier.age-recent.age)<=Math.max(1,Math.min(earlier.age,recent.age)*.15);
    return `<section><h3>${e(group.name)} · ${group.items.length} 条已导入</h3>
    <p>已导入笔记的发布间隔中位数 ${group.gap.toFixed(1)} 天 · 内容配比 ${e(names(group.content,4))} · 封面 ${e(names(group.covers,4))}</p>
    <p>较早钩子 ${e(names(earlier.hook))} · 较近钩子 ${e(names(recent.hook))}</p>
    <p>较早结构 ${e(names(earlier.structure))} · 较近结构 ${e(names(recent.structure))}</p>
    <p>${nearAges?`相近采集年龄的藏/赞中位数 ${(earlier.ratio*100).toFixed(1)}% → ${(recent.ratio*100).toFixed(1)}%`:'等两组有相近发布后时点的快照再对比互动。'}</p></section>`;
  }).join('')}</div></details>` : '';
  const templates = `<details class="cohort" data-remember="templates"><summary>七类钩子模板</summary><dl class="cohort-templates">${Object.entries(hookTemplates).map(([label,template])=>`<dt>${e(label)}</dt><dd>${e(template)}</dd>`).join('')}</dl></details>`;
  return `<section class="cohort"><header class="cohort-header"><h2>逐条对比</h2></header>
    <p class="comparison-scroll-hint">左右滑动查看各维度</p>${libraryTable(projects)}</section>${stats}${book}${account}${templates}`;
}

const draftWorking = p => p?.draft?.state==='working';
function draftSession(id) {
  if (!draftSessions.has(id)) draftSessions.set(id,{changes:{}});
  return draftSessions.get(id);
}

function draftTurn(role, body, extraClass='') {
  const user=role==='user';
  const sender=user?'你':'薯角';
  return `<li class="draft-turn ${user?'from-user':'from-assistant'} ${extraClass}">
    ${user?'':`<span class="draft-avatar"><img src="media/shujiao-avatar.webp" alt="" width="32" height="32"></span>`}
    <div class="draft-turn-body"><span class="draft-sender">${sender}</span>
      <div class="draft-bubble">${body}</div>
    </div>
  </li>`;
}

function renderDraft(p) {
  const session=draftSession(p.id);
  const draft={...p.draft,...session.changes};
  const working=draftWorking(p)||session.sending;
  const messages=draft.messages??[];
  const panel=$('draft-panel');
  const opened=[...panel.querySelectorAll('.draft-turn details[data-turn][open]')].map(node=>node.dataset.turn);
  const referenceOpen=Boolean(panel.querySelector('#draft-reference[open]'));
  const openingOpen=Boolean(panel.querySelector('#draft-opening[open]'));
  const coverageOpen=Boolean(panel.querySelector('#draft-coverage[open]'));
  const decision=!working&&draft.state==='question'&&draft.pendingDecision;
  const choices=decision?`<p>${e(decision.reason)}</p>
    <div class="draft-decision-links">${decision.points.map(point=>point.end>point.start?evidenceButton(point):e(point.title)).join(' ')}</div>
    <div class="draft-decision-options" aria-label="选择这组要点的写法">${decision.options.map(option=>
      btn(option.label,'draft-decision','','btn ghost',`data-choice="${e(option.action)}"`)).join('')}</div>`:'';
  const turns=messages.map((item,index)=>{
    const outline=item.outline?.length?`<details class="draft-reference" data-turn="${index}"
      ${opened.includes(String(index))||(draft.state==='outline'&&index===messages.length-1)?'open':''}>
      <summary>先看提纲</summary><ol>${item.outline.map(point=>`<li>${e(point)}</li>`).join('')}</ol></details>`:'';
    const currentChoices=decision&&index===messages.length-1&&item.role==='assistant'?choices:'';
    return draftTurn(item.role,`${item.text?`<p>${e(item.text)}</p>`:''}${currentChoices}${outline}`);
  });
  if (draft.text!==undefined) {
    if (draft.state==='ready') session.manuscriptAfter=messages.length;
    const coverage=session.changes.text!==undefined?[]:draft.coverage??[];
    const coverageRows=coverage.map(point=>`<li class="draft-source-section">
      <strong>${e(point.kind)} · ${e(point.title)}</strong>
      <p>${e(point.detail||point.original)}</p>
      ${point.original&&point.detail?`<p><b>原句</b> ${e(point.original)}</p>`:''}
      ${point.action==='reference'?`<p><b>你已选为仅作参考</b></p><p>${e(point.effect)}</p>`:
        `<p><b>${point.channel==='shot'?'后期画面':'新稿'}${point.action==='cite'?' · 标明来源':''}</b> ${e(point.excerpt)}</p>
          ${point.effect?`<p><b>保留的作用</b> ${e(point.effect)}</p>`:''}`}
      ${point.end>point.start?evidenceButton(point):''}
    </li>`).join('');
    const opening=draft.opening??[];
    const openingMatches=opening.length&&draft.text.split('\n\n',1)[0]===opening.map(move=>move.speech).join(' ');
    const openingRows=openingMatches?opening.map(move=>`<li class="draft-source-section">
      <strong>${e(move.title)}</strong>
      <p><b>原片</b> ${e(move.original)}</p>
      <p><b>新稿</b> ${e(move.speech)}</p>
      ${move.end>move.start?evidenceButton(move):''}
    </li>`).join(''):'';
    const sourceSections=draft.sections?.map(section=>`<li class="draft-source-section">
      <strong>${e(section.title)}</strong>
      ${section.leadIn&&draft.text.includes(section.leadIn)?`<p><b>接上段</b> ${e(section.leadIn)}</p>`:''}
      ${section.shoot?`<p><b>拍法</b> ${e(section.shoot)}</p>`:''}
      ${section.learned?`<p>${e(section.learned)}</p>`:''}
      ${(section.sources??[]).map(row=>evidenceButton(row)).join(' ')}
    </li>`).join('')??'';
    turns.splice(session.manuscriptAfter??0,0,draftTurn('assistant',`
      <section class="draft-manuscript" aria-labelledby="draft-text-title">
        <div class="draft-text-head"><h3 id="draft-text-title">口播稿${draft.minutes?` · 约 ${e(draft.minutes)} 分钟`:''}</h3>${btn('复制稿子','draft-copy','','btn ghost')}</div>
        <textarea id="draft-text" data-draft="text" maxlength="15000" aria-labelledby="draft-text-title" ${working?'readonly':''}></textarea>
        ${openingRows?`<details class="draft-reference" id="draft-opening" ${openingOpen?'open':''}>
          <summary>原片开头和新稿对照</summary>
          <ol class="draft-sources">${openingRows}</ol>
        </details>`:''}
        ${coverageRows?`<details class="draft-reference" id="draft-coverage" ${coverageOpen?'open':''}>
          <summary>逐项对照 · ${coverage.length} 个要点</summary>
          <ol class="draft-sources">${coverageRows}</ol>
        </details>`:''}
        ${draft.reference||sourceSections?`<details class="draft-reference" id="draft-reference" ${referenceOpen?'open':''}>
          <summary>${sourceSections?'对标结构与拍法':'对标结构'}</summary>
          ${draft.reference?`<p>${e(draft.reference)}</p>`:''}
          ${sourceSections?`<ol class="draft-sources">${sourceSections}</ol>`:''}
        </details>`:''}
      </section>`, 'draft-document'));
  }
  if (session.sending&&session.pendingText) turns.push(draftTurn('user',`<p>${e(session.pendingText)}</p>`));
  if (working) {
    turns.push(draftTurn('assistant',`<div class="draft-typing" role="status">
      <span>正在回复…</span><span class="draft-dots" aria-hidden="true"><i></i><i></i><i></i></span>
    </div>`, 'draft-pending'));
  } else if (session.sendError||draft.state==='failed') {
    const retry=session.sendError ? Boolean(draft.input?.trim())||messages.at(-1)?.role==='user' : messages.at(-1)?.role==='user';
    turns.push(draftTurn('assistant',`<p role="alert">${e(session.sendError||draft.message||'这条回复没生成，试试再发一次。')}</p>
      ${retry?btn('重试','draft-retry','','btn ghost'):''}`, 'draft-error'));
  }
  if (!turns.length) {
    turns.push(draftTurn('assistant',`<h3>先说说你想讲什么</h3>
      <p>只有一个选题也可以。我们先聊观众想看什么，再用这条对标的讲法一起写。</p>
      ${$('report-structure')?btn('查看对标结构','jump-report','layers','btn ghost','data-id="report-structure"'):''}`, 'draft-greeting'));
  }
  panel.innerHTML=`<ol class="draft-conversation" aria-label="写稿对话">${turns.join('')}</ol>`;
  if ($('draft-text')) $('draft-text').value=draft.text;
  $('draft-see').hidden=draft.text===undefined;
  const composer=$('draft-input');
  composer.value=session.sending?'':draft.input??'';
  composer.placeholder=working?'':decision?'也可以补充你的案例或想法……':draft.question?'说说你的经历……':draft.text!==undefined?'你想怎么改这一版？':'我想拍一条关于……的视频';
  composer.readOnly=working;
  updateDraftSend(p);
}

function updateDraftSend(p) {
  const send=$('draft-send');
  const session=draftSession(p.id);
  const hasInput=Boolean($('draft-input').value.trim());
  const retry=$('draft-panel').querySelector('[data-act="draft-retry"]');
  send.disabled=draftWorking(p)||Boolean(session.sending)||!hasInput;
  if (retry) retry.disabled=session.sendError?!hasInput&&p.draft?.state!=='failed':hasInput;
}

function showLatestDraft() {
  const scroll=$('layer-body');
  const latest=$('draft-panel').querySelector('.draft-turn:last-child');
  if (!latest) return;
  if (latest.offsetHeight+24>scroll.clientHeight) {
    scroll.scrollTop+=latest.getBoundingClientRect().top-scroll.getBoundingClientRect().top-12;
  } else scroll.scrollTop=scroll.scrollHeight;
}

async function sendDraft(p, choice=null) {
  const session=draftSession(p.id);
  const input=$('draft-input').value.trim();
  const option=p.draft?.pendingDecision?.options.find(item=>item.action===choice);
  const retry=p.draft?.state==='failed'&&p.draft.messages?.at(-1)?.role==='user';
  if (session.sending||draftWorking(p)||(choice&&!option)||(!input&&!retry&&!option)) return;
  session.sendError='';
  session.sending=true;
  session.pendingText=option?[option.label,input].filter(Boolean).join('\n'):input;
  renderDraft(p);
  showLatestDraft();
  try {
    await persistDraft(p.id,true,option?.action);
  } catch (error) {
    session.sendError=error?.message||'消息没发出去，可以再试一次。';
  } finally {
    session.sending=false;
    session.pendingText='';
    const current=active();
    if (current?.id===p.id&&draftOpen) {
      renderDraft(current);
      showLatestDraft();
    }
  }
}

function syncDraftView() {
  const button=$('draft-toggle');
  if (!button) return;
  button.textContent=draftOpen?'返回分析':'写我的稿子';
  button.classList.toggle('primary',!draftOpen);
  button.classList.toggle('ghost',draftOpen);
  button.setAttribute('aria-expanded',String(draftOpen));
  $('analysis-tabs').hidden=draftOpen;
  $('content-controls').hidden=draftOpen||activeLayer==='editing';
  $('editing-controls').hidden=draftOpen||activeLayer!=='editing';
  $('content-layer').hidden=draftOpen||activeLayer!=='content';
  $('editing-layer').hidden=draftOpen||activeLayer!=='editing';
  $('draft-header').hidden=!draftOpen;
  $('draft-panel').hidden=!draftOpen;
  $('draft-composer').hidden=!draftOpen;
  $('analysis').classList.toggle('draft-mode',draftOpen);
  syncReportIndex();
}

function toggleDraft(p) {
  if (p.analysisStatus?.state!=='ready') return;
  panelPositions[panelKey()]=panelPosition();
  draftOpen=!draftOpen;
  const query=new URLSearchParams(location.hash.slice(1));
  if (draftOpen) query.set('draft','1');
  else query.delete('draft');
  history.replaceState(history.state,'',`#${query}`);
  followShots=false;
  if (draftOpen) renderDraft(p);
  syncDraftView();
  setPanelPosition(panelPositions[panelKey()]??0);
  if (draftOpen) {
    if (panelPositions.draft===undefined) showLatestDraft();
    if (mobileLayout()) $('draft-header').scrollIntoView({block:'start'});
    else $('draft-input').focus({preventScroll:true});
  }
  updateSectionLocation();
}

async function persistDraft(id, send=false, decisionChoice=null) {
  const session=draftSession(id);
  clearTimeout(session.timer);
  while (session.saving) await session.saving;
  const p=state.projects.find(item=>item.id===id);
  const changes={...session.changes};
  if (!p || (!send&&!Object.keys(changes).length)) return;
  session.saving=saveLocal(send?'/api/draft/generate':'/api/draft/save',
    {id,revision:p.draft?.revision??0,...changes,...(decisionChoice?{decisionChoice}:{})},!send).then(saved=>{
    const current=state.projects.find(item=>item.id===id);
    if (current && saved.revision>=(current.draft?.revision??0)) current.draft=saved;
    for (const [key,value] of Object.entries(changes)) {
      if (session.changes[key]===value) delete session.changes[key];
    }
  }).finally(()=>{session.saving=null;});
  await session.saving;
}

function render() {
  const old = $('video');
  if (old) { old.pause(); old.removeAttribute('src'); old.load(); }
  $('bgm-audio')?.pause();
  if (videoURL) { URL.revokeObjectURL(videoURL); videoURL = null; }
  if (audioURL) { URL.revokeObjectURL(audioURL); audioURL = null; }
  playerToken++;
  renderSide(); renderTop();
  const p = active();
  if (!p) { renderList(); return; }
  const chapters=reportChapters(p);
  const analysisReady=p.analysisStatus?.state==='ready';
  $('main').innerHTML = `<div class="main-wrap"><div class="title-row project-title"><div class="project-heading"><h1 id="project-heading" tabindex="-1">${e(p.name)}</h1>
    <p>${e([p.note?'小红书':'本地视频',p.note?.author,Number.isFinite(p.duration)?time(p.duration):''].filter(Boolean).join(' · '))}</p></div><div class="project-actions">
    ${localMode?btn('写我的稿子','draft-toggle','','btn primary',`id="draft-toggle" aria-controls="draft-panel" aria-expanded="false" ${analysisReady?'':'disabled'}`):''}
    ${(localMode||p.shots?.length)?btn('剪辑参考','edit-reference','film','btn ghost',`id="edit-reference" ${(!localMode||analysisReady)?'':'disabled'}`):''}
    ${p.note?btn('笔记数据','note-data','','btn ghost'):''}${ib('管理项目','project-menu','more',`data-id="${p.id}"`)}</div></div><div class="board">${player(p)}<section class="panel" id="analysis" aria-label="拉片分析">
    <div class="tabs" id="analysis-tabs" role="tablist" aria-label="拆解层面">${[['content','内容层'],['editing','剪辑层']].map(([id,label])=>btn(label,'layer','',`tab ${activeLayer===id?'active':''}`,`data-id="${id}" id="tab-${id}" role="tab" aria-selected="${activeLayer===id}" tabindex="${activeLayer===id?0:-1}" aria-controls="${id}-layer"`)).join('')}</div>
    <nav class="view-controls" id="content-controls" aria-label="内容视图" ${activeLayer==='editing'?'hidden':''}>${[['shots','逐镜头'],['report','口播分析']].map(([id,label])=>btn(label,'content-view','','view-control',`data-id="${id}" aria-pressed="${contentView===id}" aria-controls="${id}-view"`)).join('')}</nav>
    <nav class="view-controls section-index report-nav" id="report-nav" aria-label="口播分析目录" hidden>${reportIndex(chapters)}</nav>
    <nav class="view-controls section-index" id="editing-controls" aria-label="剪辑层分类" ${activeLayer==='content'?'hidden':''}>${editSections.map(([id,label])=>btn(label,'section','','view-control',`data-id="${id}" aria-controls="${id}"`)).join('')}</nav>
    <header class="panel-head draft-header" id="draft-header" hidden><h2 id="draft-heading">写稿</h2><div class="draft-header-actions">
      ${btn('查看口播稿','draft-see','text','btn ghost','id="draft-see" hidden')}
      ${btn('返回分析','draft-toggle','arrow','btn ghost draft-mobile-back')}</div></header>
    <div class="tab-content" id="layer-body"><div id="content-layer" role="tabpanel" aria-labelledby="tab-content" ${activeLayer==='editing'?'hidden':''}><div id="shots-view" ${contentView!=='shots'?'hidden':''}>${shotsView(p,chapters)}</div><div id="report-view" ${contentView!=='report'?'hidden':''}>${analysisView(p,chapters)}</div></div><div id="editing-layer" role="tabpanel" aria-labelledby="tab-editing" ${activeLayer==='content'?'hidden':''}>${editingReview(p)}</div><section id="draft-panel" aria-labelledby="draft-heading" hidden></section></div>
    <div class="draft-composer" id="draft-composer" hidden>
      <div class="draft-input-row"><textarea id="draft-input" data-draft="input" rows="2" maxlength="4000" aria-label="给薯角拉片室发消息"></textarea>
      ${btn('发送','draft-generate','','btn primary','id="draft-send" disabled')}</div>
    </div>
    </section></div></div>`;
  playingIndex = -1; currentLine = null;
  attachPlayer(p); updatePlayer();
  for (const event of ['wheel','touchmove']) $('layer-body').addEventListener(event,()=>{followShots=false;}, {passive:true});
  for (const [name] of editParts) renderEditPart(p,name);
  if (activeLayer==='editing'&&!localMode) fillEditing(p);
  if (draftOpen) renderDraft(p);
  syncDraftView();
  syncReportIndex();
}

function refreshResults(previous) {
  const p=active();
  if (!p) {
    rememberView(); renderSide(); renderTop(); renderList(); restoreView();
    return;
  }
  const top=panelPosition();
  const details=[...$('layer-body').querySelectorAll('[data-remember][open]')].map(node=>node.dataset.remember);
  const baseChanged=p.analysisStatus?.state!==previous?.analysisStatus?.state;
  const chapters=reportChapters(p);
  const audioSlot=!baseChanged&&$('bgm-audio') ? $('edit-bgm') : null;
  if (baseChanged) {
    if ($('draft-toggle')) $('draft-toggle').disabled=p.analysisStatus?.state!=='ready';
    if ($('edit-reference')) $('edit-reference').disabled=p.analysisStatus?.state!=='ready';
    $('shots-view').innerHTML=shotsView(p,chapters);
    playingIndex=-1; currentLine=null;
  } else if ($('project-jumps')) {
    $('project-jumps').innerHTML=projectJumps(chapters);
  }
  if (baseChanged&&Number.isFinite(p.duration)) {
    document.querySelector('.project-heading p').textContent=[p.note?'小红书':'本地视频',p.note?.author,time(p.duration)].filter(Boolean).join(' · ');
  }
  $('report-nav').innerHTML=reportIndex(chapters);
  $('report-view').innerHTML=analysisView(p,chapters);
  $('editing-layer').innerHTML=editingReview(p);
  if (audioSlot) $('edit-bgm').replaceWith(audioSlot);
  for (const [name] of editParts) if (name!=='bgm'||!audioSlot) renderEditPart(p,name);
  for (const node of $('layer-body').querySelectorAll('[data-remember]')) node.open=details.includes(node.dataset.remember);
  syncReportIndex();
  setPanelPosition(top);
  updateSectionLocation();
  updatePlayer();
}

function attachPlayer(p) {
  const v = $('video');
  const token = playerToken;
  let watcher;
  const stopAtEnd = () => {
    if (!range || v.seeking || v.currentTime < Math.max(range.start,range.end-.012)) return;
    const lastFrame = Math.max(range.start,range.end-.022);
    range=null;
    v.pause();
    v.currentTime=lastFrame;
    const label=$('clip-range');
    if (label) label.textContent='片段已播完';
  };
  const watch = () => {
    watcher=null;
    if (token!==playerToken || v.paused || !range) return;
    stopAtEnd();
    if (range) watcher=requestAnimationFrame(watch);
  };
  for (const event of ['timeupdate','seeked','playing','pause','ended']) v.addEventListener(event, () => {
    if (token !== playerToken) return;
    stopAtEnd();
    if (range && !v.paused && watcher==null) watcher=requestAnimationFrame(watch);
    updatePlayer();
  });
  v.addEventListener('play', () => {
    $('bgm-audio')?.pause();
    if (!range) {
      $('clip-range').hidden=true;
      followShots=!draftOpen&&activeLayer==='content'&&contentView==='shots';
      autoScrollTop=null;
      updatePlayer();
    }
  });
  v.addEventListener('seeking', ()=>{
    if (token===playerToken && range && (v.currentTime < range.start-.04 || v.currentTime > range.end)) {
      range=null;
      $('clip-range').hidden=true;
    }
  });
  v.addEventListener('loadedmetadata', () => {
    if (token !== playerToken) return;
    if (v.videoWidth&&v.videoHeight) v.parentElement.style.aspectRatio=`${v.videoWidth} / ${v.videoHeight}`;
    v.currentTime = Math.min(selectedTime, v.duration || 0);
    const subtitles = [...v.textTracks].find(track => ['subtitles', 'captions'].includes(track.kind));
    if (subtitles) subtitles.mode = 'showing';
    if (range) playVideo(v);
  });
  v.addEventListener('error', () => {
    if (token === playerToken) $('media-error').hidden = false;
  });
  const setSource = blob => {
    if (token !== playerToken) return;
    videoURL = URL.createObjectURL(blob);
    v.src = videoURL;
  };
  if (localMode) v.src=p.source;
  else if (p.demo) {
    const source=p.source ?? 'media/coffee.mp4';
    if (!demoVideos.has(source)) {
      demoVideos.set(source,fetch(source).then(r=>{
        if (!r.ok) throw new Error('视频加载失败');
        return r.blob();
      }).catch(error=>{demoVideos.delete(source); throw error;}));
    }
    demoVideos.get(source).then(setSource).catch(()=>{ if (token===playerToken) $('media-error').hidden=false; });
  } else setSource(p.video);
}

function updatePlayer() {
  const p = active(), v = $('video');
  if (!p || !v) return;
  const t = v.readyState > 0 ? v.currentTime : selectedTime;
  const index = p.shots.findLastIndex(s => s.start <= t + .008);
  const list = $('shot-list');
  const shot = list?.children[index];
  if (!shot) return;
  const syncScroll = node => {
    if (v.paused || range || !followShots || !node || activeLayer!=='content' || contentView!=='shots') return;
    const panel=$('layer-body');
    const viewport = mobileLayout() ? {top:0,bottom:window.innerHeight} : panel.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    if (rect.top < viewport.top || rect.bottom > viewport.bottom) {
      setPanelPosition(Math.max(0,panelPosition()+rect.top-viewport.top-8));
      autoScrollTop=panelPosition();
    }
  };
  if (playingIndex !== index) {
    const previous = list.children[playingIndex];
    previous?.querySelector('.shot').classList.remove('active');
    previous?.querySelectorAll('.line-active').forEach(line=>line.classList.remove('line-active'));
    shot.querySelector('.shot').classList.add('active');
    playingIndex = index;
    syncScroll(shot);
  }
  let line;
  for (const node of shot.querySelectorAll('[data-line]')) {
    const visible = Number(node.dataset.line) <= t && Number(node.dataset.end) > t;
    node.classList.toggle('line-active',visible);
    if (visible) line ??= node;
  }
  if (line !== currentLine) {
    currentLine = line;
    syncScroll(line);
  }
}

function playVideo(v) {
  v.play().catch(error=>{
    if (error.name!=='AbortError' && $('video')===v) toast('请点击播放器开始播放。');
  });
}

function locate(t, end, origin) {
  if (!Number.isFinite(t)||!Number.isFinite(end)||end<=t) return;
  followShots=false;
  selectedTime = t; range={start:t,end};
  const v = $('video');
  if (!v) return;
  const panel=v.closest('.player-panel');
  const bounds=panel.getBoundingClientRect();
  if (mobileLayout()&&origin&&(bounds.top<0||bounds.bottom>innerHeight)) {
    evidenceOrigin=origin;
    $('player-return').hidden=false;
    panel.scrollIntoView({block:'start'});
    $('player-return').focus({preventScroll:true});
  }
  const label=$('clip-range');
  label.textContent=`播放 ${span(range)}`;
  label.hidden=false;
  if (v.readyState > 0) {
    v.currentTime = t;
    playVideo(v);
  }
  updatePlayer();
}

function modal(title, html, onSubmit, label='保存') {
  dialog.innerHTML = `<div class="dialog-body"><div class="dialog-title"><h2 id="modal-title">${e(title)}</h2>${ib('关闭','close','close')}</div><form id="modal-form">${html}<div class="form-status" id="form-status" role="status" hidden></div>${onSubmit ? `<div class="dialog-actions">${btn('取消','close','','btn ghost')}<button type="submit" class="btn primary">${e(label)}</button></div>` : ''}</form></div>`;
  if (!dialog.open) dialog.showModal();
  $('modal-form').onsubmit = async event => {
    event.preventDefault();
    if (!onSubmit) return;
    const submit = event.target.querySelector('[type=submit]');
    submit.disabled = true;
    try { await onSubmit(new FormData(event.target)); }
    catch (error) { toast(error?.message || '操作失败，请重试。'); }
    finally { submit.disabled = false; }
  };
}

const field = (label, name, value='', type='text', attrs='') => `<label class="field">${e(label)}<input name="${name}" type="${type}" value="${e(value)}" ${attrs}></label>`;
const opt = (value, label, selected = '') => `<option value="${e(value)}" ${value===selected?'selected':''}>${e(label)}</option>`;
const select = (label, name, options) => `<label class="field">${e(label)}<select name="${name}">${options}</select></label>`;
const folderOpts = (selected, exclude) => opt('', '未归档', selected) + state.folders.filter(f=>f.id!==exclude).map(f=>opt(f.id, f.name, selected)).join('');
const close = () => { if (dialog.open) dialog.close(); };
async function save(mutate, message) {
  await change(mutate); close();
  const resolved=readNavigation();
  if (navigationKey(resolved)!==navigationKey(navigation)) navigate(resolved,true);
  else if (active()) {
    $('main').querySelector('h1').textContent=active().name;
    renderSide(); renderTop();
  } else refreshResults();
  if (message) toast(message);
}

function backToList() {
  const next={...navigation,project:''};
  if (history.state?.from===navigationKey(next)) history.back();
  else navigate(next,true);
}

function upload() {
  if (busy) return;
  let file;
  const methods=localMode?`<fieldset class="import-methods"><legend>视频来源</legend>
    <label><input type="radio" name="source" value="link" checked><span>小红书链接</span></label>
    <label><input type="radio" name="source" value="file"><span>本地视频</span></label>
  </fieldset>`:'';
  const linkField=localMode?`<div id="import-link">
    <label class="field">小红书分享内容
      <textarea name="share" rows="3" placeholder="粘贴视频链接或整段分享文案" maxlength="6000" aria-describedby="import-link-help" spellcheck="false"></textarea>
    </label>
    <p id="import-link-help" class="import-help">打开小红书视频笔记，选择「分享」里的「复制链接」。</p>
  </div>`:'';
  const localLimits=localMode?'MP4、MOV、WebM 或 M4V，250 MB 和 45 分钟以内':'文件大小上限为 250 MB';
  modal('导入视频', `<fieldset class="import-fields" id="import-fields" aria-label="视频导入选项">${methods}${linkField}
    <div id="import-file" ${localMode?'hidden':''}>
      <label class="drop" id="drop">${icon('upload')}<strong id="filename" class="file-label">选择或拖入视频</strong>
        <small id="file-size" hidden></small>
        <input type="file" id="file" accept="${localMode?'.mp4,.mov,.webm,.m4v':'video/*'}" aria-label="选择视频" aria-describedby="import-file-help">
      </label>
      <p id="import-file-help" class="import-help">${localLimits}</p>
    </div>
    ${select('保存到', 'folder', folderOpts(navigation.folder||active()?.folder))}
  </fieldset>`, async form => {
    const byLink=localMode&&form.get('source')==='link';
    const share=byLink?form.get('share').trim():'';
    if (byLink&&!share) { showStatus('请粘贴小红书视频链接或分享文案。','error'); link.focus(); return; }
    if (!byLink&&!file) { showStatus('请先选择一个视频。','error'); $('file').focus(); return; }
    if (!byLink&&(!file.size||file.size>250*1024*1024)) {
      showStatus(file.size?'视频超过 250 MB，请选择更小的文件。':'这个视频文件是空的，请重新选择。','error');
      return;
    }
    if (!byLink&&localMode&&!/\.(mp4|mov|webm|m4v)$/i.test(file.name)) {
      showStatus('请选择 MP4、MOV、WebM 或 M4V 视频。','error');
      return;
    }
    const destination=form.get('folder');
    const existing=new Set(state.projects.map(p=>p.id));
    busy=true;
    fields.disabled=true;
    for (const button of closers) button.disabled=true;
    showStatus(byLink?'正在读取小红书笔记并下载原片…':'正在读取本地视频…','pending');
    try {
      let imported;
      if (localMode) {
        if (byLink) state=await saveLocal('/api/import-note',{share,folder:destination});
        else {
          const query=new URLSearchParams({name:file.name,folder:destination});
          state=await localRequest(`/api/import?${query}`,{method:'POST',body:file});
        }
        const recent=state.projects.filter(p=>!existing.has(p.id));
        if (recent.length===1) imported=recent[0];
      } else {
        const result=await analyze(file,(percent,message)=>showStatus(`${message} ${Math.round(percent)}%`,'pending'));
        imported={...result,id:uid(),name:file.name.replace(/\.[^.]+$/,'').trim()||'未命名拉片',
          folder:destination,fileName:file.name,video:file,created:Date.now()};
        await change(s=>{s.projects.push(imported);});
      }
      close();
      if (imported) {
        navigate({project:imported.id,folder:imported.folder,view:'projects'});
        $('project-heading').focus({preventScroll:true});
      } else if (active()) renderSide();
      else refreshResults();
      toast(localMode?'已导入，分析会在后台继续':'已完成拉片');
    } catch (error) {
      showStatus(error?.message||'导入失败，请重试。','error');
    } finally {
      busy=false;
      fields.disabled=false;
      for (const button of closers) button.disabled=false;
    }
  }, '导入并分析');
  const fields=$('import-fields');
  const link=fields.querySelector('[name="share"]');
  const status=$('form-status');
  const closers=[...dialog.querySelectorAll('[data-act="close"]')];
  const showStatus=(message,kind)=>{
    status.hidden=!message;
    status.dataset.kind=kind;
    status.textContent=message;
  };
  if (link) {
    fields.addEventListener('change',event=>{
      if (event.target.name!=='source') return;
      const byLink=event.target.value==='link';
      $('import-link').hidden=!byLink;
      $('import-file').hidden=byLink;
      showStatus('');
    });
    link.addEventListener('input',()=>showStatus(''));
  }
  const setFile=f=>{
    file=f;
    $('filename').textContent=f?f.name:'选择或拖入视频';
    const size=$('file-size');
    size.hidden=!f;
    size.textContent=f?`${(f.size/(1024*1024)).toFixed(1)} MB`:'';
    showStatus('');
  };
  $('file').onchange=event=>setFile(event.target.files[0]);
  const drop=$('drop');
  drop.ondragover=event=>{event.preventDefault(); if (!busy) drop.classList.add('drag');};
  drop.ondragleave=()=>drop.classList.remove('drag');
  drop.ondrop=event=>{
    event.preventDefault();
    drop.classList.remove('drag');
    if (!busy&&event.dataTransfer.files.length) setFile(event.dataTransfer.files[0]);
  };
  (link ?? $('file')).focus();
}

function manageMenu(kind, id) {
  const isFolder = kind==='folder';
  const target = isFolder ? folder(id) : state.projects.find(p=>p.id===id);
  if (!target) return;
  modal(target.name, `<div class="menu-list">${[[`重命名`, 'rename','edit'],[isFolder?'合并到其他文件夹':'移动到文件夹','move','folder'],['复制','duplicate','plus'],['删除','delete','close']].map(([label,act,g]) => btn(label,`${kind}-${act}`,g,`btn ghost ${act==='delete'?'danger':''}`,`data-id="${id}"`)).join('')}</div>`);
}

function manage(kind, action, id) {
  const isFolder = kind === 'folder';
  const type = isFolder ? '文件夹' : '项目';
  const getList = s => isFolder ? s.folders : s.projects;
  const item = getList(state).find(x => x.id===id);
  if (!item && action!=='new') return;
  if (action === 'new' || action === 'rename') {
    modal(action==='new'?'新建文件夹':`重命名${type}`,field('名称','name',item?.name ?? '','text','required maxlength="100"'), async f => {
      const name = f.get('name').trim();
      if (!name) { toast('请输入名称。'); return; }
      await save(s => {
        if (action==='new') s.folders.push({id:uid(),name});
        else getList(s).find(x=>x.id===id).name = name;
      }, '已保存');
    });
  } else if (action === 'move') {
    const options = isFolder ? state.folders.filter(f=>f.id!==id).map(f=>opt(f.id,f.name)).join('') : folderOpts(item.folder);
    if (!options) { modal('合并文件夹','<p>先创建另一个文件夹，即可把项目合并过去。</p>'); return; }
    modal(isFolder?'合并文件夹':'移动项目', `${isFolder?`<p>将「${e(item.name)}」内的所有项目移入目标文件夹，然后删除原文件夹。</p>`:''}${select('目标位置','destination',options)}`, async f => {
      const destination = f.get('destination');
      await save(s => {
        if (isFolder) {
          s.projects.filter(p=>p.folder===id).forEach(p=>{p.folder=destination;});
          s.folders = s.folders.filter(x=>x.id!==id);
          if (s.viewFolder===id) s.viewFolder=destination;
        } else s.projects.find(p=>p.id===id).folder=destination;
      }, isFolder?'文件夹已合并':'项目已移动');
    }, isFolder?'合并':'移动');
  } else if (action === 'duplicate') {
    modal(`复制${type}`, `${isFolder?'<p>同时复制文件夹内的所有拉片项目。</p>':''}${field('副本名称','name',`${item.name} 副本`,'text','required maxlength="100"')}`, async f => {
      const name = f.get('name').trim();
      if (!name) { toast('请输入名称。'); return; }
      await save(s => {
        const newId = uid();
        getList(s).push({...structuredClone(item), id:newId, name, created:Date.now()});
        if (isFolder) s.projects.push(...projectsIn(id).map(p=>({...structuredClone(p),id:uid(),folder:newId,created:Date.now()})));
      }, '已创建副本');
    }, '复制');
  } else if (action === 'delete') {
    modal(`删除${type}`, `<p>删除「${e(item.name)}」？${isFolder ? '其中的项目将移至未归档。' : localMode ? '项目会从项目库移除。' : '项目的原片和拉片文档将从当前浏览器删除。'}</p>`, async () => {
      await save(s => {
        if (isFolder) {
          s.folders=s.folders.filter(f=>f.id!==id);
          s.projects.filter(p=>p.folder===id).forEach(p=>{p.folder='';});
          if (s.viewFolder===id) s.viewFolder='';
        } else {
          s.projects=s.projects.filter(p=>p.id!==id);
          if (s.selected===id) s.selected='';
        }
      }, '已删除');
    }, '删除');
  }
}

dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
window.addEventListener('popstate', () => {
  if (!state) return;
  rememberView();
  if (!busy) close();
  applyNavigation();
});
document.addEventListener('scroll', event => {
  if (event.target!==$('layer-body') && !(mobileLayout()&&event.target===document)) return;
  updateSectionLocation();
  if (!followShots) return;
  if (autoScrollTop!==null && Math.abs(panelPosition()-autoScrollTop)<1) autoScrollTop=null;
  else followShots=false;
},true);
window.addEventListener('resize',updateSectionLocation);
document.addEventListener('input',event=>{
  if (event.target.id==='library-search') {
    librarySearches.set(navigation.folder,event.target.value);
    renderLibraryProjects();
    return;
  }
  const field=event.target.dataset?.draft;
  if (!field) return;
  const p=active();
  const session=draftSession(p.id);
  session.changes[field]=event.target.value;
  if (field==='input') updateDraftSend(p);
  if (field==='text'&&event.target.value!==p.draft?.text) $('draft-coverage')?.remove();
  clearTimeout(session.timer);
  session.timer=setTimeout(()=>persistDraft(p.id).catch(error=>toast(error.message)),350);
});
document.addEventListener('visibilitychange',()=>{
  if (document.visibilityState!=='hidden') return;
  for (const [id,session] of draftSessions) {
    if (Object.keys(session.changes).length) persistDraft(id).catch(()=>{});
  }
});
document.addEventListener('keydown',event=>{
  if (event.key==='Escape'&&mobileOpen&&!dialog.open) setMobileMenu(false,true);
  const tab=event.target.closest?.('#analysis-tabs [role="tab"]');
  if (tab&&['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) {
    event.preventDefault();
    const next=event.key==='Home'?'content':event.key==='End'?'editing':tab.dataset.id==='content'?'editing':'content';
    setLayer(next);
    $(`tab-${next}`).focus();
    return;
  }
  if (event.target.id!=='draft-input'||event.key!=='Enter'||event.shiftKey||event.isComposing||event.keyCode===229) return;
  const send=$('draft-send');
  if (send.disabled) return;
  event.preventDefault();
  send.click();
});
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-act]');
  if (busy) return;
  if (mobileOpen&&!event.target.closest('.sidebar')&&button?.dataset.act!=='toggle-menu') {
    setMobileMenu(false,true);
    return;
  }
  if (!button) return;
  const act=button.dataset.act, id=button.dataset.id, i=Number(button.dataset.i);
  const p=active();
  try {
    if (act==='upload') upload();
    else if (act==='close') close();
    else if (act==='all') navigate({project:'',folder:'',view:'projects'});
    else if (act==='folder') navigate({project:'',folder:id,view:'projects'});
    else if (act==='open') navigate({...navigation,project:id});
    else if (act==='back') backToList();
    else if (act==='library-view') navigate({...navigation,view:id});
    else if (act==='toggle-sidebar') toggleSidebar();
    else if (act==='toggle-menu') setMobileMenu(!mobileOpen,mobileOpen);
    else if (act==='clear-library-search') {
      const search=$('library-search');
      search.value='';
      librarySearches.delete(navigation.folder);
      renderLibraryProjects();
      search.focus();
    }
    else if (act==='new-folder') manage('folder','new');
    else if (act==='folder-menu'||act==='project-menu') manageMenu(act.split('-')[0],id);
    else if (/^(folder|project)-/.test(act)) manage(...act.split('-'),id);
    else if (act==='layer') setLayer(id);
    else if (act==='content-view') setContentView(id);
    else if (act==='section') scrollToSection(id);
    else if (act==='jump-report') {
      if (draftOpen) toggleDraft(p);
      setLayer('content');
      setContentView('report');
      scrollToSection(id);
    }
    else if (act==='draft-toggle') toggleDraft(p);
    else if (act==='edit-reference') await openEditingReference(p);
    else if (act==='draft-copy') {
      const field=$('draft-text');
      if (!await copyFieldText(field)) throw new Error('稿子已选中，可手动复制。');
      toast('稿子已复制');
    }
    else if (act==='draft-generate'||act==='draft-retry') await sendDraft(p);
    else if (act==='draft-decision') await sendDraft(p,button.dataset.choice);
    else if (act==='draft-see') {
      const scroll=$('layer-body');
      const manuscript=$('draft-text-title')?.closest('.draft-turn');
      if (manuscript) scroll.scrollTop+=manuscript.getBoundingClientRect().top-scroll.getBoundingClientRect().top-10;
    }
    else if (act==='note-data') modal('笔记数据',noteDetails(p));
    else if (act==='jump') locate(p.shots[i].start,p.shots[i].end,button);
    else if (act==='evidence') locate(Number(button.dataset.start),Number(button.dataset.end),button);
    else if (act==='return-evidence') {
      const target=evidenceOrigin?.isConnected?evidenceOrigin:$('analysis');
      evidenceOrigin=null;
      button.hidden=true;
      target?.scrollIntoView({block:'center'});
      if (target instanceof HTMLButtonElement) target.focus({preventScroll:true});
    }
    else if (act==='retry') {
      const fresh=await saveLocal('/api/retry',{id:p.id});
      if (fresh.revision<state.revision) return;
      state=fresh;
      if (active()?.id===p.id) refreshResults(p);
    }
    else if (act==='refresh-metrics') {
      button.disabled=true;
      try {
        const updated = await saveLocal('/api/refresh-metrics',{id:p.id});
        if (state.revision>updated.revision) return;
        state=updated;
        const note=dialog.querySelector('.note-overview');
        if (active()?.id!==p.id || !dialog.open || !note) return;
        const open=[...note.querySelectorAll('details')].map(node=>node.open);
        const top=dialog.scrollTop;
        note.outerHTML=noteDetails(active());
        dialog.querySelectorAll('.note-overview details').forEach((node,index)=>{node.open=open[index]??false;});
        dialog.scrollTop=top;
      } finally { button.disabled=false; }
    }
  } catch (error) { toast(error?.message || '操作失败，请重试。'); }
});

try {
  state = await read();
  state ??= { folders:[{id:'samples',name:'示例项目'}], projects:[structuredClone(demo)], selected:demo.id, viewFolder:'' };
  const needsSampleUpdate = p => p.demo && (p.id==='coffee-demo' || (p.id===demo.id && p.sampleRevision!==demo.sampleRevision));
  if (state.projects.some(needsSampleUpdate)) {
    await change(s=>{
      const index=s.projects.findIndex(needsSampleUpdate);
      const previous=s.projects[index];
      const name=previous.name==='一杯好喝的手冲咖啡' ? demo.name : previous.name;
      s.projects[index]={...structuredClone(demo),folder:previous.folder,created:previous.created,name};
      if (s.selected===previous.id) s.selected=demo.id;
    });
  }
  history.scrollRestoration='manual';
  applyNavigation();
  if (localMode) {
    monitorLocal();
    monitorDraft();
  }
} catch {
  const error=localMode?'无法打开本地项目库，请启动薯角拉片室本地服务。':'无法打开浏览器存储。请允许站点存储后刷新页面。';
  $('main').innerHTML = `<div class="main-wrap"><div class="notice">${error}</div></div>`;
}

async function monitorLocal() {
  try {
    const pending = status=>['queued','working'].includes(status?.state);
    if (busy || dialog.open || !state.projects.some(p=>pending(p.analysisStatus)||pending(p.reviewStatus)||pending(p.spokenStatus))) return;
    const previous = state;
    const fresh = await read();
    if (state!==previous || fresh.revision<state.revision) return;
    const current=active();
    const nextProject = fresh.projects.find(p=>p.id===navigation.project);
    for (const next of fresh.projects) {
      const previousDraft=previous.projects.find(p=>p.id===next.id)?.draft;
      if ((draftOpen&&next.id===current?.id)||(previousDraft?.revision??0)>(next.draft?.revision??0)) {
        next.draft=previousDraft;
      }
    }
    const changed = previous.projects.some(p=>{
      if (nextProject && p.id!==nextProject.id) return false;
      const next=fresh.projects.find(item=>item.id===p.id);
      return ['analysisStatus','reviewStatus','spokenStatus'].some(key=>p[key]?.state!==next?.[key]?.state);
    });
    state=fresh;
    if (navigationKey(readNavigation())!==navigationKey(navigation)) {
      navigate(readNavigation(),true);
    } else if (changed) {
      if (!nextProject&&navigation.view==='projects'&&fresh.revision===previous.revision) renderLibraryProjects();
      else refreshResults(current);
    } else if (!nextProject && fresh.revision!==previous.revision) {
      refreshResults();
    } else if (nextProject) {
      for (const node of document.querySelectorAll('[data-progress]')) {
        const status=nextProject[node.dataset.progress];
        if (status) node.textContent=status.message;
      }
    }
  } catch {
    const message=document.querySelector('[data-progress="analysisStatus"]');
    if (message) message.textContent='正在连接本地服务…';
  } finally { setTimeout(monitorLocal,1600); }
}

async function monitorDraft() {
  try {
    const project=active();
    if (!draftOpen||project?.analysisStatus?.state!=='ready') return;
    const session=draftSession(project.id);
    if (session.saving||session.sending||Object.hasOwn(session.changes,'text')) return;
    const saved=await localRequest('/api/draft?'+new URLSearchParams({id:project.id}));
    const current=active();
    if (current?.id!==project.id||!draftOpen||session.saving||session.sending||Object.hasOwn(session.changes,'text')) return;
    const previous=current.draft;
    if (saved.revision<=(previous?.revision??0)) return;
    current.draft=saved;
    const composer=$('draft-input');
    const selection=composer===document.activeElement?[composer.selectionStart,composer.selectionEnd]:null;
    const newTurn=saved.text!==previous?.text||saved.messages.length!==(previous?.messages?.length??0)
      ||saved.state!==previous?.state;
    if (!newTurn&&saved.input===previous?.input) return;
    const scroll=$('layer-body');
    const top=panelPosition();
    const following=scroll.scrollHeight-top-scroll.clientHeight<72;
    if (newTurn) {
      if (session.sendError&&saved.messages.at(-1)?.role==='user'&&saved.messages.length>(previous?.messages?.length??0)
          &&session.changes.input?.trim()===saved.messages.at(-1).text) delete session.changes.input;
      session.sendError='';
    }
    renderDraft(current);
    if (selection) composer.setSelectionRange(...selection);
    if (newTurn&&following) showLatestDraft();
    else setPanelPosition(top);
  } catch {
    // Keep the current draft visible during a temporary connection failure.
  } finally { setTimeout(monitorDraft,1600); }
}

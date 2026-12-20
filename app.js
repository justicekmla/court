import {directoryPanel,filterDirectory} from './directory.js?v=20261114-1';
import * as CM from './court-meta.js?v=titles-20261108-4';
import * as Roster from './roster.js?v=semester-20261107-1';
import {verifyChiefPassword,parseChiefSetup,validChiefVerifier} from './chief-auth.js?v=semester-20261107-1';
import { sourceStamp, rowsForGroup, combinedRows, currentStamps as stampsForGroups, reviewSnapshotMatches, memberReviewStage, canonicalString, ownedRows, scopedPosts, planPostUpload } from './review.js?v=post-routing-20261122';
import * as E from './engine.js?v=any-post-date-20261220';
import * as M from './manual.js?v=morning-day-20261122';
import { createVersion2 } from './version2.js?v=excel-export-20261125';
import * as IO from './io.js?v=morning-day-20261122';
import { firebaseStore, localStore } from './store.js?v=uploads-20261101-1';

// ================================================================ 공통
const app = document.getElementById('app');
const H = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const UPLOAD_GROUPS = ['여사감', '남사감', '인트라넷', '아침기'];
const GKEY = { '남사감': 'm', '여사감': 'f', '인트라넷': 'i', '아침기': 'a' };
const GDESC = Object.fromEntries(UPLOAD_GROUPS.map(g => [g, '작성자 제한 없이 등록할 수 있습니다. 이 칸에 넣은 글은 ' + g + ' 업무로 전달됩니다.']));
const MEMBER_ROLES = { member: '1학년', member2: '2학년' };
const MEMBER_STAGES = { member: 'first', member2: 'second' };
const FLAG_CLS = { name: 'f-name', ambig: 'f-ambig', date: 'f-date', pts: 'f-pts' };
const LOCAL = new URLSearchParams(location.search).has('test');
const todayIso = () => { const t = new Date(); return E.iso(t.getFullYear(), t.getMonth() + 1, t.getDate()); };
const uid = () => 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clone = o => JSON.parse(JSON.stringify(o));

let store = null;
let version2;
let chiefVersion = '';
let reviewOpen = new Set();
let pendingChiefSetup=parseChiefSetup(location.hash);
if(pendingChiefSetup)history.replaceState(null,'',location.pathname+location.search);
const S = {
  councilDraft: null, councilBase: null, chiefUnlocked: false, metaResetKeep: false, rosterDraft: null, user: null, role: sessionStorage.getItem('cl-role') || '', group: sessionStorage.getItem('cl-group') || '',
  docs: { refs: undefined, state: undefined, posts: undefined, g_m: undefined, g_f: undefined, g_i: undefined, g_a: undefined, final: undefined, extras: undefined },
  view: '', emptyUpload: null, modal: null, toast: '', saving: 0, showColors: true, unsub: [], pendingRender: false, openPosts: new Set()
};
function setRole(r, g) { S.emptyUpload=null; S.chiefUnlocked=false; S.councilDraft=null; S.view=''; chiefVersion=''; S.role = r || ''; S.group = g || ''; sessionStorage.setItem('cl-role', S.role); sessionStorage.setItem('cl-group', S.group); render(); }
function toast(msg, ms = 2600) { S.toast = msg; renderToast(); clearTimeout(toast.t); toast.t = setTimeout(() => { S.toast = ''; renderToast(); }, ms); }
function renderToast() { let t = document.getElementById('toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); } t.textContent = S.toast; t.className = S.toast ? 'show' : ''; }
async function save(fn, okMsg) {
  S.saving++; renderSaving();
  try { await fn(); if (okMsg) toast(okMsg); return true; }
  catch (e) { console.error(e); toast('저장하지 못했습니다: ' + store.errorText(e), 6000); return false; }
  finally { S.saving--; renderSaving(); }
}
function renderSaving() {
  const el = document.getElementById('saving');
  if (el) el.textContent = S.saving ? '저장 중…' : '저장됨';
  for (const button of app.querySelectorAll('[data-act="reviewApprove"], [data-act="organize"], [data-act="emptyGroup"]')) button.disabled = S.saving > 0;
  for(const button of app.querySelectorAll('#court-meta-form button[type="submit"], [data-act="rosterApply"], [data-act="councilSave"], [data-act="councilAdd"], [data-act="councilRemove"]'))button.disabled=S.saving>0;
  for (const button of app.querySelectorAll('[data-act="toExtras"]')) button.disabled = S.saving > 0 || !chiefApproved();
}

// ================================================================ 데이터 꺼내기
const st = () => S.docs.state || {};
const refsReady = () => !!(S.docs.refs && S.docs.refs.roster && S.docs.refs.roster.length);
function sundayOf() { return st().sunday || E.lastSunday(todayIso()); }
let ctxCache = { key: '', C: null };
function ctx() {
  const key = (st().courtMeta?.courtDate || '') + '|' + (S.docs.refs ? S.docs.refs.updatedAt || 'x' : '') + '|' + sundayOf();
  if (ctxCache.key !== key) ctxCache = { key, C: Object.assign(E.makeCtx(S.docs.refs || {}, sundayOf()), {femaleDefaultDate: st().courtMeta?.courtDate || sundayOf()}) };
  ctxCache.C.sourcePosts = scopedPosts(S.docs.posts?.posts || [], E.GROUPS.map(gdoc));
  return ctxCache.C;
}
const gdoc = g => S.docs['g_' + GKEY[g]];
const draftBuffers = new Map(), groupWrites = new Map();
const working = g => { const d = gdoc(g), buffer = draftBuffers.get(g); return ownedRows(buffer && buffer.revision === (d?.revision || '') ? buffer.rows : d?.draft || d?.rows || [], g); };
const committed = g => ownedRows(gdoc(g)?.rows || [], g);
const reviewComplete = d => memberReviewStage(d) === 'complete';
const memberCanEdit = (d, role, phase) => phase === 'review' && memberReviewStage(d) === MEMBER_STAGES[role];
function postsByKey() { return new Map(ctx().sourcePosts.map(p => [E.postKey(p.id, p.uploadGroup), p])); }
function extrasRows() {
  const items = ((S.docs.extras && S.docs.extras.items) || []).filter(x => !x.deleted);
  const C = ctx(); const out = [];
  items.forEach(it => {
    const { rows } = E.mentionsToRows(C, E.extraMentions(C, [it]));
    for (const x of rows) {
      if (it.src === '직접 입력') { x.name = it.name; x.added = true; }
      out.push({ ...x, mid: 'x-' + it.id, id: 'x-' + it.id + '-' + out.length, order: 1, seq: out.length, extraId: it.id });
    }
  });
  return out;
}
function computeFor(rows) { return E.compute(ctx(), rows); }
function statusMap(result) { const m = new Map(); for (const r of result.rows) if (r.id) m.set(r.id, r); return m; }

// ================================================================ 시작
async function boot() {
  try { store = LOCAL ? localStore() : await firebaseStore(); }
  catch (e) { app.innerHTML = '<div class="center-box"><h2>연결하지 못했습니다</h2><p>인터넷 연결을 확인하고 새로고침하세요.</p><pre>' + H(e.message || e) + '</pre></div>'; return; }
  if (LOCAL) document.body.classList.add('test-mode');
  store.onAuth(u => {
    S.user = u;
    S.unsub.forEach(f => f()); S.unsub = [];
    if (u) {
      const paths = { refs: 'cfg/refs', state: 'cfg/state', posts: 'cur/posts', g_m: 'cur/g_m', g_f: 'cur/g_f', g_i: 'cur/g_i', g_a: 'cur/g_a', final: 'cur/final', extras: 'cur/extras' };
      for (const [k, p] of Object.entries(paths)) {
        S.docs[k] = undefined;
        S.unsub.push(store.watch(p, v => { if(k==='state' && JSON.stringify(S.docs.state?.courtMeta)!==JSON.stringify(v?.courtMeta))version2?.metadataChanged(); S.docs[k] = v; scheduleRender(); }, e => toast('불러오지 못했습니다: ' + store.errorText(e), 8000)));
      }
    }
    render();
  });
}
function loaded() { return Object.values(S.docs).every(v => v !== undefined); }
function scheduleRender() {
  const a = document.activeElement;
  if (isTyping(a)) { S.pendingRender = true; return; }
  render();
}
function isTyping(a) { return !!(a && app.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(file|checkbox|radio|button|submit)$/.test(a.type)))); }
let laterT = 0;
function renderLater() { clearTimeout(laterT); laterT = setTimeout(() => scheduleRender(), 220); }
app.addEventListener('focusout', () => { if (S.pendingRender) setTimeout(() => { if (S.pendingRender && !isTyping(document.activeElement)) render(); }, 50); });

// ================================================================ 화면 그리기
function render() {
  S.pendingRender = false;
  const y = window.scrollY;
  const openUploads = [...app.querySelectorAll('details[data-upload]')].filter(el => el.open).map(el => el.dataset.upload);
  const keep = {};
  for (const el of app.querySelectorAll('[data-keep]')) keep[el.dataset.keep] = el.type === 'checkbox' ? el.checked : el.value;
  let body;
  if (!S.user) body = viewLogin();
  else if (!loaded()) body = '<div class="center-box"><div class="spinner"></div><p>불러오는 중…</p></div>';
  else if (!S.role) body = viewHome();
  else if (S.role === 'chief') body = viewChief();
  else body = viewMember();
  app.innerHTML = topbar() + '<main id="main">' + body + '</main>' + (S.modal ? '<div class="modal-bg"><div class="modal">' + S.modal + '</div></div>' : '');
  for (const el of app.querySelectorAll('[data-keep]')) if (el.dataset.keep in keep && !S.resetKeep && !(S.metaResetKeep && el.dataset.keep.startsWith('meta-'))) { if (el.type === 'checkbox') el.checked = keep[el.dataset.keep]; else el.value = keep[el.dataset.keep]; }
  for (const table of app.querySelectorAll('[data-bulk-table]')) updateBulkControls(table);
  for (const key of openUploads) { const el = app.querySelector('details[data-upload="' + key + '"]'); if (el) el.open = true; }
  for (const prefix of ['v1','v2']) M.updatePicker(prefix, ctx(), true);
  for(const prefix of ['v1','v2']) { const el=document.getElementById(prefix+'-person'); if(el && keep[prefix+'-person'] && !S.resetKeep) el.value=keep[prefix+'-person']; }
  S.resetKeep = false; S.metaResetKeep=false;
  filterDirectory(app,document.getElementById('directory-search')?.value||'');
  window.scrollTo(0, y);
}
function topbar() {
  if (!S.user) return '';
  const role = S.role === 'chief' ? '법무부장' : MEMBER_ROLES[S.role] ? '법무부원(' + MEMBER_ROLES[S.role] + ')' + (S.group ? ' · ' + S.group : '') : '';
  return '<header class="top"><button class="brand" data-act="home">법정리스트</button>' +
    (st().listNo ? '<span class="pill">Court List ' + H(st().listNo) + '</span>' : '') +
    (role ? '<span class="pill role">' + H(role) + '</span>' : '') +
    '<span class="grow"></span>' + (S.role ? '<span id="saving" class="muted small">' + (S.saving ? '저장 중…' : '') + '</span>' : '') +
    (S.role === 'chief' && S.chiefUnlocked ? '<button class="ghost small" data-act="councilView">학생회 명단 보기·수정</button><button class="ghost small" data-act="rosterView">재학생 명단 보기</button><button class="ghost small" data-act="settings">설정</button>' : '') +
    '<button class="ghost small" data-act="home">처음 화면</button></header>';
}

// ---------------------------------------------------------------- 로그인
function viewLogin() {
  const em = localStorage.getItem('cl-email') || '';
  return '<div class="center-box login"><h1>법정리스트</h1><p class="muted">법무부 공용 계정으로 로그인하세요.</p>' +
    '<form id="login"><label>이메일<input name="email" type="email" autocomplete="username" value="' + H(em) + '" required></label>' +
    '<label>비밀번호<input name="pw" type="password" autocomplete="current-password" required></label>' +
    '<button class="primary big" type="submit">로그인</button><p id="loginErr" class="err"></p></form></div>';
}
// ---------------------------------------------------------------- 첫 화면
function viewHome() {
  const sun = sundayOf(), mon = E.addDays(sun, -6);
  return '<div class="center-box home"><h1>법정리스트</h1>' +
    '<div class="home-btns"><button class="primary huge" data-act="role" data-role="chief">법무부장</button><button class="outline huge" data-act="seat-arranger">법무부차장</button><button class="outline huge" data-act="role" data-role="member">법무부원(1학년)</button><button class="outline huge" data-act="role" data-role="member2">법무부원(2학년)</button><button class="outline huge" data-act="ledger">누계</button></div>' +
    '<p class="muted">' + (st().phase && st().phase !== 'idle' ? '진행 중: ' + E.fmtMD(mon) + '(월) ~ ' + E.fmtMD(sun) + '(일) · ' + phaseText() : '이번 주 정리를 아직 시작하지 않았습니다') + '</p>' +
    (LOCAL ? '<p class="test-note">시험 모드입니다. 이 브라우저에만 저장되며 다른 사람과 공유되지 않습니다.</p>' : '') + '</div>';
}
function phaseText() { return { review: '크로스체크 단계', extras: '추가 기소 단계', list: '리스트 완성' }[st().phase] || ''; }

// ================================================================ 법무부장
function viewChief() {
  if(!validChiefVerifier(st().chiefPasswordVerifier))return '<div class="panel narrow"><h2>법무부장용 비밀번호 최초 설정</h2>'+(pendingChiefSetup?'<p>전달된 설정을 등록한 뒤 지정한 비밀번호로 입장합니다.</p><button class="primary" data-act="initializeChiefPassword">전용 비밀번호 설정 적용</button>':'<p>비공개 비밀번호 설정 링크로 이 사이트를 열어 주세요. 최초 한 번만 등록하면 됩니다.</p>')+'</div>';
  if(!S.chiefUnlocked) return '<div class="center-box login"><h2>법무부장 비밀번호 확인</h2><p class="muted">법무부장 화면에 들어갈 때마다 전용 비밀번호를 입력해 주세요.</p><form id="chief-unlock"><label>법무부장용 비밀번호<input name="chiefPassword" type="password" autocomplete="off" required></label><button class="primary" type="submit">확인하고 들어가기</button><p class="err" id="chief-password-error" role="alert"></p></form></div>';
  if(S.view==='directoryRoster'||S.view==='council')return directoryPanel(S.docs.refs||{},{council:S.view==='council',draft:S.councilDraft,saving:S.saving>0});
  if(S.view==='roster')return viewRoster();
  if (S.view === 'settings') return viewSettings();
  if (!chiefVersion) return '<div class="center-box home"><h1>법무부장용</h1><div class="home-btns"><button class="primary huge" data-act="version" data-version="1">버전1</button><button class="outline huge" data-act="version" data-version="2">버전2</button></div><p class="muted">버전1: 업무별 크로스체크 · 버전2: 법정리스트 파일 추가·삭제</p></div>';
  if (chiefVersion === '2') return courtMetadataPanel()+version2.view();
  return courtMetadataPanel()+viewChiefVersion1();
}
async function initializeChiefPassword(){
 if(!validChiefVerifier(pendingChiefSetup)||S.saving)return;
 let saved;const ok=await save(()=>store.transaction(async tx=>{
  const latest=await tx.get('cfg/state')||{};
  if(latest.chiefPasswordVerifier)throw Error('이미 비밀번호가 등록되어 있습니다. 기존 비밀번호로 입장해 주세요.');
  saved={...latest,chiefPasswordVerifier:pendingChiefSetup};tx.set('cfg/state',saved);
 }),'법무부장용 비밀번호를 등록했습니다');
 if(ok){pendingChiefSetup=null;S.docs.state=saved;S.chiefUnlocked=false;render();}
}
function outputInfo(requireDate=false){return CM.outputMetadata(S.docs.refs||{},st(),sundayOf(),{requireDate});}
function courtMetadataPanel(){return CM.metadataPanel(CM.readMetadata(S.docs.refs||{},st(),sundayOf()),{version:chiefVersion,rosterCount:S.docs.refs?.roster?.length||0,saving:S.saving>0});}
function updateMetadataPreview(){const form=document.getElementById('court-meta-form');if(!form)return;const m=Object.fromEntries(new FormData(form));const pre=document.getElementById('meta-notice');if(pre)pre.textContent=(m.courtDate?CM.dateLabel(m.courtDate)+'\n':'')+CM.buildNotice(m);}
async function saveCourtMetadata(patch,reset=false){
 if(!S.chiefUnlocked)return;
 let clean;try{clean=Object.fromEntries(Object.entries(patch).map(([k,v])=>[k,CM.validateMetadataField(k,v)]));}catch(e){const el=document.getElementById('meta-error');if(el)el.textContent=e.message;return;}
 let saved;
 const ok=await save(()=>store.transaction(async tx=>{
  const latest=await tx.get('cfg/state')||{};
  const prior=CM.readMetadata(S.docs.refs||{},latest,sundayOf());delete prior.listNo;
  const {listNo,...fields}=clean;
  saved={...latest,courtMeta:{...(reset?CM.emptyMetadata():prior),...fields}};
  if(listNo!==undefined)saved.listNo=listNo;
  tx.set('cfg/state',saved);
 }),reset?'학기 입력 정보를 초기화했습니다':null);
 if(ok){S.docs.state=saved;S.metaResetKeep=reset;version2.metadataChanged();scheduleRender();}
}
function viewRoster(){
 const draft=S.rosterDraft;
 return '<section class="panel"><div class="head-row"><h2>재학생 리스트 교체</h2><span class="grow"></span><button class="ghost" data-act="rosterCancel">돌아가기</button></div><p class="muted">이름과 학년 또는 기수를 넣어 주세요. 같은 이름의 다른 기수는 자동으로 구분합니다. 새 명단을 저장하기 전까지 기존 명단이 유지됩니다.</p>'+dropZone('roster','재학생 명단 엑셀 또는 텍스트 파일 선택')+'<h3>텍스트 붙여넣기</h3><textarea id="roster-text" class="paste small-ta" data-keep="roster-text" placeholder="이름    학년\n박민서29    3\n박민서31    1"></textarea><button class="outline" data-act="rosterParse">명단 읽기·미리보기</button>'+
 (draft?'<h3>새 명단 '+draft.roster.length+'명'+(draft.duplicates?' · 같은 행 '+draft.duplicates+'건 중복 제외':'')+'</h3><div class="tablewrap roster-preview"><table class="grid"><thead><tr><th>이름</th><th>학년</th><th>학번</th></tr></thead><tbody>'+draft.roster.map(r=>'<tr><td>'+H(r.name)+'</td><td>'+r.grade+'</td><td>'+H(r.no)+'</td></tr>').join('')+'</tbody></table></div><button class="primary" data-act="rosterApply">이 명단으로 재학생 리스트 저장</button>':'')+'</section>';
}
function parseRosterDraft(){try{S.rosterDraft=Roster.parseRosterText(document.getElementById('roster-text').value,sundayOf());render();}catch(e){toast(e.message,8000);}}
async function applyRosterDraft(){
 if(!S.rosterDraft||S.saving)return;const roster=clone(S.rosterDraft.roster);
 const ok=await save(()=>store.transaction(async tx=>{const refs=await tx.get('cfg/refs')||{};tx.set('cfg/refs',{...refs,roster,updatedAt:new Date().toISOString()});}),'재학생 '+roster.length+'명 명단을 저장했습니다');
 if(ok){S.view='';S.rosterDraft=null;render();}
}
async function saveCouncil(){
 if(S.role!=='chief'||!S.chiefUnlocked||!S.councilDraft||S.saving)return;
 const reps=clone(S.councilDraft),base=clone(S.councilBase);let saved;
 const ok=await save(()=>store.transaction(async tx=>{
  const refs=await tx.get('cfg/refs')||{};
  if(JSON.stringify(refs.reps||[])!==JSON.stringify(base))throw Error('다른 곳에서 학생회 명단이 변경되었습니다. 수정 취소 후 다시 열어 주세요.');
  const added=reps.filter(n=>!base.includes(n));
  if(added.some(n=>!(refs.roster||[]).some(r=>r.name===n)))throw Error('재학생 명단이 변경되었습니다. 수정 취소 후 다시 선택해 주세요.');
  saved={...refs,reps,updatedAt:new Date().toISOString()};tx.set('cfg/refs',saved);
 }),'학생회 명단을 저장했습니다');
 if(ok){S.docs.refs=saved;ctxCache.key='';S.councilDraft=null;version2?.metadataChanged();render();}
}
function viewChiefVersion1() {
  if (!refsReady()) return viewNeedRefs();
  const ph = st().phase || 'idle';
  if (ph === 'idle') return viewPaste();
  if (ph === 'review') return viewPaste() + viewWaiting() + (E.GROUPS.some(g => reviewComplete(gdoc(g))) ? viewFinal() : '');
  if (ph === 'extras') return viewWaiting(false) + viewExtras();
  if (ph === 'list') return viewWaiting(false) + viewList();
  return viewPaste();
}
function steps(n) {
  const t = ['붙여넣기', '크로스체크', '추가 기소', '법정리스트'];
  return '<ol class="steps">' + t.map((x, i) => '<li class="' + (i + 1 === n ? 'on' : i + 1 < n ? 'done' : '') + '">' + (i + 1) + ' ' + x + '</li>').join('') + '</ol>';
}
function viewNeedRefs() {
  return '<div class="panel narrow"><h2>기준자료를 먼저 올려 주세요</h2><p>재학생 명단, 벌점표, 표현사전, 오타교정, 학생대표, 리스트 머리말이 든 <b>기준자료.xlsx</b> 파일을 한 번 올리면 모든 사람이 함께 씁니다.</p>' +
    (st().listNo ? '' : '<p><label>다음에 만들 리스트 번호 <input id="firstNo" data-keep="firstNo" type="number" value="25" size="4"></label></p>') +
    dropZone('refs', '기준자료.xlsx를 여기에 끌어다 놓거나 눌러서 고르세요') + '</div>';
}
function dropZone(kind, label, multiple) {
  return '<label class="drop" data-drop="' + kind + '"><input type="file" accept="' + (kind==='roster'?'.xlsx,.xlsm,.txt,.csv':'.xlsx,.xlsm') + '" ' + (multiple ? 'multiple ' : '') + 'data-file="' + kind + '" hidden><span>' + H(label) + '</span></label>';
}
// ---------------------------------------------------------------- 1) 붙여넣기
function copyInstructions() {
  return '<p><a class="outline install-link" href="help.html" target="_blank" rel="noopener">법정글 복사 설치·사용법</a></p>' +
    '<p class="muted">인트라넷 법정게시판에서 즐겨찾기 <b>법정글 복사</b>를 실행하세요. 담당 글에 체크한 뒤 <b>선택한 글 가져오기 → 복사하기</b>를 누르고 이 사이트의 담당 업무 칸에 붙여넣으세요.</p>';
}
function memberPasteFields(group, hasUpload) {
  const id = 'paste-' + GKEY[group];
  return '<label>' + H(group) + ' 글 붙여넣기<textarea id="' + id + '" class="paste" placeholder="복사한 법정글을 여기에 붙여넣으세요" data-keep="member-' + id + '"></textarea></label>' +
    '<div class="row-inline"><button class="primary" data-act="organize" data-g="' + group + '"' + (S.saving ? ' disabled' : '') + '>등록하고 크로스체크</button>' +
    (hasUpload ? '' : '<button class="outline" data-act="emptyGroup" data-g="' + group + '"' + (S.saving ? ' disabled' : '') + '>이번 주 해당 글 없음</button>') + '</div>';
}
function viewPaste() {
  const sun = sundayOf();
  return steps(1) + '<div class="panel"><h2>업무별 글 붙여넣기</h2>' +
    '<p class="muted">업무를 고르고 복사한 글을 붙여넣으세요. 정리한 업무는 담당 부원이 바로 크로스체크할 수 있습니다. 같은 업무에 나중에 올라온 글도 추가할 수 있습니다. <a href="help.html" target="_blank">즐겨찾기 설치·사용법</a></p>' +
    '<label>기준 일요일 <input type="date" id="sunday" value="' + H(sun) + '" ' + (st().phase === 'review' ? 'disabled' : '') + ' data-keep="sunday"></label>' +
    '<p class="muted" id="weekInfo">정리 기준 주간: ' + E.fmtMD(E.addDays(sun, -6)) + '(월) ~ ' + E.fmtMD(sun) + '(일) · 게시일 제한 없음</p>' +
    UPLOAD_GROUPS.map(g => {
      const k = GKEY[g], d = gdoc(g);
      return '<details class="panel" data-upload="' + k + '"><summary><b>' + g + '</b> · ' + (d ? d.noPosts ? '해당 글 없음' : reviewComplete(d) ? '두 학년 검토 완료' : '크로스체크 가능' : '업로드 대기') + '</summary>' +
        '<p class="muted">' + GDESC[g] + '</p><textarea id="paste-' + k + '" class="paste" placeholder="' + g + ' 글 붙여넣기" data-keep="paste-' + k + '"></textarea>' +
        '<button class="primary" data-act="organize" data-g="' + g + '"' + (S.saving ? ' disabled' : '') + '>이 업무 글 정리·추가</button>' +
        '<button class="ghost" data-act="emptyGroup" data-g="' + g + '">이번 주 해당 글 없음</button></details>';
    }).join('') + '</div>';
}
function describePostLocations(details) {
  const statusLabels = { included: '전체 글 포함', excluded: '전체 글 제외', partial: '일부 행 제외' };
  return details.map(({ id, title, locations }) =>
    '글 ' + id + (title ? ' ' + title : '') + ' · ' + locations.map(({ group, status }) =>
      group + ' (' + statusLabels[status] + ')').join(', '));
}
async function doOrganize(group, empty = false, approval) {
  const member = S.role === 'member';
  if (S.saving || !Object.hasOwn(GKEY, group) ||
      !(member ? group === S.group : S.role === 'chief' && S.chiefUnlocked)) return;
  const input = document.getElementById('paste-' + GKEY[group]);
  if (!empty && !input) return;
  const submitted = input?.value;
  if (member && empty && submitted?.trim()) {
    toast('붙여넣은 글이 있어요. 글을 등록하거나 입력 칸을 비워 주세요.', 5000);
    return;
  }
  const sunday = (member ? '' : document.getElementById('sunday')?.value) || sundayOf();
  if (approval && (approval.submitted !== submitted || approval.sunday !== sunday)) {
    toast('붙여넣은 글 또는 기준 주간이 바뀌었습니다. 다시 등록해 주세요.');
    return;
  }
  const posts = empty ? [] : E.parsePasted(submitted).map(post => ({ ...post, uploadGroup: group }));
  if (!empty && !posts.length) { toast('붙여넣은 글을 읽지 못했습니다.', 5000); return; }
  const monday = E.addDays(sunday, -6);
  const wk = E.extractWeek(Object.assign(E.makeCtx(S.docs.refs, sunday), {femaleDefaultDate: st().courtMeta?.courtDate || sunday}), posts, monday, sunday);
  let plan, uploaded;
  const ok = await save(async () => {
    if (member && !empty) {
      const pending = groupWrites.get(group);
      if (pending?.revision === (gdoc(group)?.revision || '') && !(await pending.task)) {
        throw Error('이전 수정 내용을 저장한 뒤 글을 추가해 주세요.');
      }
    }
    await store.transaction(async tx => {
      uploaded = false;
      const path = 'cur/g_' + GKEY[group];
      const [stateDoc, previousDoc, groups, final] = await Promise.all([
        tx.get('cfg/state'), tx.get('cur/posts'),
        Promise.all(E.GROUPS.map(g => tx.get('cur/g_' + GKEY[g]))), tx.get('cur/final'),
      ]);
      const state = stateDoc || {}, previous = previousDoc || {};
      const d = groups[E.GROUPS.indexOf(group)];
      if (state.phase && !['idle', 'review'].includes(state.phase)) throw Error('크로스체크 단계에서 글을 추가해 주세요.');
      if ((state.phase === 'review' && state.sunday !== sunday) || (member && state.sunday && state.sunday !== sunday)) {
        throw Error('진행 중인 주의 날짜가 변경되었습니다. 새로고침해 주세요.');
      }
      if (member && d && memberReviewStage(d) !== 'first' && !(d.noPosts && !empty)) throw Error('이미 1학년 검토를 마친 업무입니다.');
      if (empty && d) throw Error('이미 자료가 등록된 업무입니다.');
      const existing = previous.posts || [];
      plan = planPostUpload(wk.posts, group, existing, groups, final);
      if (!empty && (!plan.added.length ||
          (plan.conflicts.length && canonicalString(plan.conflicts) !== approval?.signature))) return;
      const added = plan.added.map(p => ({ ...p, uploadGroup: group }));
      const addedIds = new Set(added.map(p => String(p.id)));
      const now = new Date().toISOString(), revision = uid();
      const newRows = wk.rows.filter(r => addedIds.has(String(r.post))).map(r => ({ ...r, uploadGroup: group, id: revision + '-' + r.id, mid: revision + '-' + r.mid }));
      const rows = ownedRows(d?.draft || d?.rows || [], group).concat(newRows);
      tx.set(path, { ...(d || {}), rows, draft: null, done: empty, doneAt: empty ? now : null, noPosts: empty, firstDoneAt: null, revision, createdAt: d && d.createdAt || now, updatedAt: now });
      tx.set('cur/posts', { ...previous, posts: existing.concat(added), monday, sunday, createdAt: previous.createdAt || now });
      tx.set('cfg/state', { ...state, phase: 'review', sunday, monday, startedAt: state.startedAt || now, listNo: state.listNo || 1 });
      if (final) {
        const key = GKEY[group];
        const reviewed = { ...final.reviewed };
        delete reviewed[key];
        tx.set('cur/final', { ...final, reviewed, sourceStamps: { ...final.sourceStamps, [key]: 'v2:pending' } });
      }
      uploaded = true;
    });
  });
  if (!ok) return;
  if (!uploaded) {
    const existing = describePostLocations(plan.duplicates);
    if (plan.conflicts.length) {
      const details = describePostLocations(plan.conflicts);
      const html = details.map(H).join('<br>') + (existing.length ? '<br><br>이미 이 업무에 등록된 글<br>' + existing.map(H).join('<br>') : '') +
        '<br><br>다른 업무에 등록된 글을 <b>' + H(group) + '</b>에도 넣을까요?';
      confirmBox('다른 업무에 이미 등록된 글', html, group + '에도 넣기', () =>
        doOrganize(group, empty, { submitted, sunday, signature: canonicalString(plan.conflicts) }));
    } else {
      confirmBox('이미 등록된 글', existing.map(H).join('<br>'), '확인');
    }
    return;
  }
  if (input && input.value === submitted) input.value = '';
  const currentInput = document.getElementById('paste-' + GKEY[group]);
  if (currentInput && currentInput.value === submitted) currentInput.value = '';
  if (empty) toast(group + ' · 이번 주 해당 글 없음으로 등록했습니다.');
  else if (plan.duplicates.length && !plan.conflicts.length) {
    confirmBox(group + '에 ' + plan.added.length + '개 등록', '이미 등록된 글<br>' + describePostLocations(plan.duplicates).map(H).join('<br>'), '확인');
  } else toast(group + ' · ' + plan.added.length + '개 글을 등록했습니다.');
}
// ---------------------------------------------------------------- 2) 크로스체크 대기
function gradeStatus(d, grade, active = true) {
  const stage = memberReviewStage(d);
  if (!stage) return '<span class="muted">업로드 대기</span>';
  if (d.noPosts) return '<span class="muted">해당 글 없음</span>';
  if (stage === 'complete' || (grade === 'first' && stage === 'second')) return '<span class="ok">완료</span>';
  if (grade === 'second' && stage === 'first') return '<span class="muted">1학년 완료 대기</span>';
  if (!active) return '<span class="muted">이전 방식으로 취합</span>';
  return d.draft ? '<span class="warn">수정 중</span>' : '<span class="muted">검토 대기</span>';
}
function viewWaiting(active = true) {
  const rows = E.GROUPS.map(g => {
    const d = gdoc(g);
    const list = (d?.draft || d?.rows || []).filter(r => !r.placeholder);
    return '<tr><td><b>' + g + '</b></td><td class="num">' + list.length + '</td><td>' + gradeStatus(d, 'first', active) + '</td><td>' + gradeStatus(d, 'second', active) + '</td>' +
      (active ? '<td>' + (d && memberReviewStage(d) !== 'first' ? '<button class="ghost small" data-act="reopen" data-g="' + g + '">다시 열기</button>' : '') + '</td>' : '') + '</tr>';
  }).join('');
  const n = E.GROUPS.filter(g => reviewComplete(gdoc(g))).length;
  return (active ? steps(2) : '') + '<div class="panel narrow center"><h2>학년별 크로스체크 현황</h2>' +
    (active ? '<div class="progress"><div style="width:' + (n * 100 / E.GROUPS.length) + '%"></div></div><p class="muted">부장 검토 가능 ' + n + ' / ' + E.GROUPS.length + '개 업무</p>' : '') +
    '<table class="grid compact"><thead><tr><th>담당</th><th>항목 수</th><th>1학년</th><th>2학년</th>' + (active ? '<th></th>' : '') + '</tr></thead><tbody>' + rows + '</tbody></table>' +
    '<p class="muted small">' + weekLine() + '</p></div>';
}
function weekLine() { const p = S.docs.posts || {}; return (p.posts ? p.posts.length + '개 글 · ' : '') + E.fmtMD(p.monday || '') + ' ~ ' + E.fmtMD(p.sunday || ''); }
// ---------------------------------------------------------------- 3) 완성 정리본
function finalRows() { return combinedRows(S.docs.final,E.GROUPS.map(gdoc)); }
function currentStamps(groups=E.GROUPS.map(gdoc)){return stampsForGroups(groups);}

function chiefApproved() { return E.GROUPS.every(g => reviewComplete(gdoc(g)) && S.docs.final?.reviewed?.[GKEY[g]] === sourceStamp(gdoc(g))); }
function viewFinal() {
  const rows = finalRows(), res=computeFor(rows), sm=statusMap(res);
  return steps(2) + '<div class="panel"><div class="head-row"><h2>부장 최종 검토</h2><span class="grow"></span>' +
    '<button class="primary" data-act="toExtras" '+(!chiefApproved() || S.saving ? 'disabled' : '')+'>최종 검토 완료 · 추가 기소로 →</button></div><p class="muted">업무별 검토를 열어 원문과 부원 수정 결과를 확인하고 최종 확인을 눌러 주세요. 부장이 수정하면 확인 상태가 해제됩니다.</p>'+summaryChips(counts(res.rows))+
    E.GROUPS.filter(g=>reviewComplete(gdoc(g))).map(g=>{
      const approved=S.docs.final?.reviewed?.[GKEY[g]]===sourceStamp(gdoc(g));
      return '<section class="panel"><div class="head-row"><h3>'+g+'</h3><span class="'+(approved?'ok':'warn')+'">'+(approved?'최종 확인 완료':'부장 확인 대기')+'</span><span class="grow"></span><button class="outline" data-act="reviewOpen" data-g="'+g+'">'+(reviewOpen.has(g)?'검토 닫기':'검토 열기')+'</button></div>'+
      (reviewOpen.has(g) ? rowsTable(rowsForGroup(rows,g),sm,{scope:'final'})+'<button class="primary" data-act="reviewApprove" data-g="'+g+'" '+(S.saving?'disabled':'')+'>이 업무 최종 확인</button><button class="ghost" data-act="reopen" data-g="'+g+'">부원에게 다시 열기</button>' : '')+'</section>';
    }).join('')+'</div>';
}
async function approveReview(group) {
 const shown=rowsForGroup(clone(finalRows()),group), stamp=sourceStamp(gdoc(group));
 await save(()=>store.transaction(async tx=>{
   const final=await tx.get('cur/final');
   const groups=await Promise.all(E.GROUPS.map(g=>tx.get('cur/g_'+GKEY[g])));
   const currentRows=combinedRows(final,groups);
   if(!reviewComplete(groups[E.GROUPS.indexOf(group)]) || !reviewSnapshotMatches(group,shown,stamp,final,groups)) throw Error('검토 중 자료가 변경되었습니다. 새로고침 후 다시 확인해 주세요.');
   tx.set('cur/final',{...(final||{}),rows:currentRows,sourceStamps:currentStamps(groups),reviewed:{...(final?.reviewed||{}),[GKEY[group]]:stamp},updatedAt:new Date().toISOString()});
 }),group+' 최종 확인을 기록했습니다');
}
async function goToExtras(phase='extras') {
 await save(()=>store.transaction(async tx=>{
   const state=await tx.get('cfg/state'), final=await tx.get('cur/final');
   const groups=await Promise.all(E.GROUPS.map(g=>tx.get('cur/g_'+GKEY[g])));
   const alreadyInFinalSteps = ['extras', 'list'].includes(state?.phase);
   if(!E.GROUPS.every((g,i)=>(reviewComplete(groups[i]) || (alreadyInFinalSteps && groups[i]?.done)) && final?.reviewed?.[GKEY[g]]===sourceStamp(groups[i]))) throw Error('모든 업무의 부장 최종 확인을 완료해 주세요.');
   tx.set('cfg/state',{...state,phase});
 }));
}

function counts(rows) {
  const c = { ok: 0, dup: 0, withdrawn: 0, wdreq: 0, unassigned: 0, excluded: 0, flag: 0, deleted: 0 };
  for (const r of rows) { if (r.placeholder) continue; c[r.status] = (c[r.status] || 0) + 1; if (r.status === 'ok' && r.flags.length) c.flag++; }
  return c;
}
function summaryChips(c) {
  return '<div class="chips"><span class="chip">반영 <b>' + c.ok + '</b></span><span class="chip warnc">확인 표시 <b>' + c.flag + '</b></span>' +
    '<span class="chip">중복 <b>' + c.dup + '</b></span><span class="chip">취하됨 <b>' + c.withdrawn + '</b></span>' +
    (c.unassigned ? '<span class="chip errc">항목 없음 <b>' + c.unassigned + '</b></span>' : '') + (c.deleted ? '<span class="chip">지움 <b>' + c.deleted + '</b></span>' : '') + '</div>';
}
// ---------------------------------------------------------------- 4) 추가 기소
function viewExtras() {
  const ex = S.docs.extras || {}; const items = ex.items || [];
  const files = ex.files || [];
  const C = ctx();
  const live = items.filter(x => !x.deleted);
  const tr = items.map((x, i) => {
    if (x.deleted) return '';
    const nm = E.lookup(C, C.nameFix.get(x.name) || x.name, x.grade || 0);
    const nameCls = nm.length === 1 ? '' : nm.length > 1 ? 'f-ambig' : 'f-name';
    const artCls = C.artPoints.has(E.resolveArticle(C, x.art, x.acc)) ? '' : 'f-pts';
    return '<tr data-xid="' + H(x.id) + '"><td><input class="cell ' + nameCls + '" data-xf="name" value="' + H(x.name) + '"></td>' +
      '<td><input class="cell" data-xf="grade" value="' + H(x.grade || '') + '" size="2"></td>' +
      '<td><input class="cell" data-xf="date" value="' + H(x.date ? E.fmtDate(x.date) : '') + '" placeholder="날짜" size="6"></td>' +
      '<td><input class="cell" data-xf="acc" value="' + H(x.acc) + '" size="8"></td>' +
      '<td>' + artSelect(x.art, 'data-xf="art"', artCls, x.acc) + '</td>' +
      '<td><input class="cell num" data-xf="pts" value="' + H(x.pts ?? '') + '" size="3" placeholder="자동"></td>' +
      '<td class="muted small src">' + H(x.src) + '</td><td><button class="icon" data-act="xdel" title="빼기">✕</button></td></tr>';
  }).join('');
  return steps(3) + '<div class="panel"><div class="head-row"><h2>추가 기소</h2><span class="muted">선도부·법무부·식품영양부 등에서 받은 파일, 메신저·종이로 받은 기소를 넣습니다</span><span class="grow"></span>' +
    '<button class="ghost" data-act="backFinal">← 완성 정리본</button><button class="primary" data-act="toList">추가 기소 반영 완료 →</button></div>' +
    '<div class="two"><div><h3>부서 엑셀 파일</h3>' + dropZone('dept', '엑셀 파일(.xlsx)을 여기에 끌어다 놓거나 눌러서 고르세요 · 여러 개 가능', true) +
    '<p class="muted small">국침기, 선도부, 식영부, 태권도 파일, 법정 Violation 첨부</p>' +
    '<p class="muted small">노란색으로 칠한 줄이 있는 파일(법정 좌석표)은 노란 줄만, 없으면 모든 줄을 가져옵니다.</p>' +
    (files.length ? '<ul class="files">' + files.map((f, i) => '<li><b>' + H(f.name) + '</b> · ' + f.count + '건' + (f.yellowOnly ? ' (노란 줄만)' : '') + ' <button class="icon" data-act="fdel" data-i="' + i + '" title="이 파일 빼기">✕</button></li>').join('') + '</ul>' : '') + '</div>' +
    '<div><h3>직접 입력</h3>' + M.form('v1') + '</div></div>' +
    '<h3>추가될 기소 <span class="muted small">' + live.length + '건 · 칸을 눌러 고칠 수 있습니다 (분홍=명단에 없는 이름, 주황=동명이인, 노랑=벌점표에 없는 항목)</span></h3>' +
    (live.length ? '<div class="tablewrap"><table class="grid"><thead><tr><th>이름</th><th>학년</th><th>날짜</th><th>기소자</th><th>기소 항목</th><th>점수</th><th>출처</th><th></th></tr></thead><tbody>' + tr + '</tbody></table></div>' : '<p class="muted">아직 없습니다. 추가 기소가 없으면 바로 [추가 기소 반영 완료]를 누르세요.</p>') + '</div>';
}
// ---------------------------------------------------------------- 5) 법정리스트
function listResult() { const rows = finalRows().concat(extrasRows()); return E.compute({...ctx(),restoreMissingNames:true}, rows); }
function viewList() {
  const res = listResult(); const list = res.list;
  const info=outputInfo(); const h=info.header;
  const sun = st().sunday; const no = st().listNo;
  const issues = issueList(res);
  let body = ''; let i = 0;
  while (i < list.length) {
    let j = i; while (j + 1 < list.length && list[j + 1].disp === list[i].disp) j++;
    for (let k = i; k <= j; k++) {
      const r = list[k]; const fl = kinds(r);
      const nameFlag = list.slice(i, j + 1).flatMap(x => x.flags).find(f => f[0] === 'name' || f[0] === 'ambig');
      body += '<tr><td></td><td>' + (r.grade || '') + '</td>' +
        (k === i ? '<td rowspan="' + (j - i + 1) + '" class="' + (S.showColors && nameFlag ? FLAG_CLS[nameFlag[0]] : '') + '" title="' + H(nameFlag ? nameFlag[1] : '') + '">' + H(r.disp) + '</td>' : '') +
        '<td class="' + (S.showColors && fl.date ? 'f-date' : '') + '" title="' + H(fl.date || '') + '">' + E.fmtDate(r.date) + '</td><td>' + H(r.accuser) + '</td><td>' + H(r.art) + '</td>' +
        '<td class="' + (S.showColors && fl.pts ? 'f-pts' : '') + '" title="' + H([fl.pts, r.repBonus ? '학생대표 +1점' : ''].filter(Boolean).join(' / ')) + '">' + r.finalPts + '</td><td></td></tr>';
    }
    i = j + 1;
  }
  const sheet = '<div class="court" id="court"><table class="court-t"><colgroup><col style="width:4%"><col style="width:6.7%"><col style="width:10.3%"><col style="width:9.7%"><col style="width:10.7%"><col style="width:38%"><col style="width:10.2%"><col style="width:10.3%"></colgroup>' +
    '<tr class="tr-title"><td colspan="6" rowspan="3" class="title">Court List ' + H(no) + ' Ver.1</td><td class="hb">' + H(h.labels[0]) + '</td><td class="hb">' + H(h.names[0]) + '</td></tr>' +
    '<tr class="tr-title"><td class="hb">' + H(h.labels[1]) + '</td><td class="hb">' + H(h.names[1]) + '</td></tr><tr class="tr-title"><td class="hb">' + H(h.labels[2]) + '</td><td class="hb">' + H(h.names[2]) + '</td></tr>' +
    '<tr><td colspan="8" class="notice">' + H(CM.dateLabel(info.courtDate) + '\n' + h.notice) + '</td></tr>' +
    '<tr class="th"><td>No</td><td>Grade</td><td>Name</td><td>Date</td><td>Accused by</td><td>Violated Article</td><td>Points</td><td>Sum</td></tr>' + body + '</table></div>';
  return steps(4) + '<div class="panel"><div class="head-row"><h2>Court List ' + H(no) + ' Ver.1</h2><span class="muted">' + list.length + '건 · ' + E.fmtMD(E.addDays(sun, -6)) + '~' + E.fmtMD(sun) + ' · 날짜 ' + CM.dateLabel(info.courtDate) + '</span><span class="grow"></span>' +
    '<button class="ghost" data-act="backExtras">← 추가 기소</button><button class="primary" data-act="dlx">엑셀 다운로드</button><button class="outline" data-act="pdf">PDF 저장</button></div>' +
    '<div class="head-row"><label class="small"><input type="checkbox" data-act="colors" ' + (S.showColors ? 'checked' : '') + '> 확인할 칸 색 표시 (다운로드 파일에는 색이 없습니다)</label><span class="grow"></span><button class="danger ghost small" data-act="newWeek">새로 시작 (다음 주)</button></div>' +
    (issues.length ? '<details class="issues" open><summary>확인 필요 ' + issues.length + '건</summary><div class="tablewrap"><table class="grid compact"><thead><tr><th>이름</th><th>날짜</th><th>항목</th><th>칸</th><th>사유</th><th>출처</th></tr></thead><tbody>' +
      issues.map(x => '<tr><td>' + H(x.name) + '</td><td>' + H(x.date) + '</td><td>' + H(x.art) + '</td><td><span class="tag ' + (x.cls || '') + '">' + H(x.kind) + '</span></td><td>' + H(x.msg) + '</td><td class="muted small">' + H(x.src) + '</td></tr>').join('') +
      '</tbody></table></div><p class="muted small">고칠 것이 있으면 [← 추가 기소] → [← 완성 정리본]으로 돌아가 칸을 고치면 리스트가 바로 다시 만들어집니다.</p></details>' : '') + sheet + '</div>';
}
function kinds(r) { const o = {}; for (const [k, m] of r.flags) o[k] = o[k] ? o[k] + ' / ' + m : m; return o; }
function issueList(res) {
  const out = [];
  for (const r of res.list) for (const [k, m] of r.flags) out.push({ name: r.disp, date: E.fmtDate(r.date), art: r.art, kind: { name: '이름', ambig: '이름', date: '날짜', pts: '점수' }[k], cls: FLAG_CLS[k], msg: m, src: E.sourceLabel(r) });
  for (const r of res.rows) if (r.status === 'unassigned' && !r.wd) out.push({ name: r.tok || r.name, date: '', art: '', kind: '항목 없음', cls: 'f-name', msg: '기소 항목을 찾지 못해 리스트에 넣지 않음', src: E.sourceLabel(r) + ' ' + (r.line || '') });
  for (const r of res.rows) if (r.status === 'invalidName') out.push({ name: r.name, date: E.fmtDate(r.date), art: r.art, kind: '이름', cls: 'f-name', msg: r.note, src: E.sourceLabel(r) });
  for (const w of res.wdLog) if (w.kind !== 'done') out.push({ name: w.name, date: w.date, art: w.art, kind: '취하', cls: w.kind === 'past' ? 'f-date' : 'f-pts', msg: w.res, src: '글 ' + w.post + '(' + w.user + ')' });
  return out;
}
// ---------------------------------------------------------------- 설정
function viewSettings() {
  const r = S.docs.refs || {}; const h = r.header || { labels: ['담당교사', '법무부장', '사법위원장'], names: ['', '', ''], notice: '' };
  const s = st();
  return '<div class="panel narrow"><div class="head-row"><h2>설정</h2><span class="grow"></span><button class="ghost" data-act="closeSettings">← 돌아가기</button></div>' +
    '<h3>리스트</h3><div class="form"><label>다음 리스트 번호 <input id="setNo" data-keep="setNo" type="number" value="' + H(s.listNo || 1) + '"></label>' +
    '<label>기준 일요일 <input id="setSun" data-keep="setSun" type="date" value="' + H(s.sunday || '') + '"><span class="muted small">비우면 오늘 기준 지난 일요일</span></label></div>' +
    '<h3>리스트 머리말</h3><div class="form">' + [0, 1, 2].map(i => '<label><input class="hl" data-keep="hl' + i + '" data-i="' + i + '" value="' + H(h.labels[i] || '') + '" size="8"> <input class="hn" data-keep="hn' + i + '" data-i="' + i + '" value="' + H(h.names[i] || '') + '" size="10"></label>').join('') +
    '<label class="wide">안내문 (날짜 다음 줄부터)<textarea id="setNotice" data-keep="setNotice" rows="8">' + H(h.notice || '') + '</textarea></label></div>' +
    '<button class="primary" data-act="saveSettings">저장</button>' +
    '<h3>기준자료</h3><p class="muted">학생 ' + ((r.roster || []).length) + '명 · 벌점표 ' + ((r.articles || []).length) + '개 · 표현 ' + ((r.dict || []).length) + '개' + (r.updatedAt ? ' · ' + H(r.updatedAt.slice(0, 10)) + ' 올림' : '') + '</p>' +
    '<p>학기·학년이 바뀌거나 표현을 추가하려면 [내려받기] → 엑셀에서 고치기 → 다시 올리기.</p><div class="row-inline"><button class="outline" data-act="dlRefs">현재 기준자료 내려받기</button></div>' + dropZone('refs', '고친 기준자료.xlsx를 여기에 끌어다 놓거나 눌러서 고르세요') +
    '<h3>이번 주 자료</h3><p class="muted">' + (s.phase && s.phase !== 'idle' ? weekLine() + ' · ' + phaseText() : '진행 중인 정리가 없습니다') + '</p>' +
    '<div class="row-inline">' + (s.phase && s.phase !== 'idle' ? E.GROUPS.map(g => gdoc(g) && memberReviewStage(gdoc(g)) !== 'first' ? '<button class="ghost small" data-act="reopen" data-g="' + g + '">' + g + ' 다시 열기</button>' : '').join('') +
      '<button class="danger ghost" data-act="resetWeek">이번 주 정리 지우고 처음부터</button>' : '') + '</div>' +
    '<h3>계정</h3><p class="muted">' + H(S.user && S.user.email) + '</p><button class="ghost" data-act="logout">로그아웃</button></div>';
}

// ================================================================ 법무부원
function viewMember() {
  if (!refsReady()) return '<div class="center-box"><h2>아직 정리된 글이 없습니다</h2><p class="muted">법무부장이 글을 정리하면 여기에 나타납니다.</p></div>';
  const role = S.role, grade = MEMBER_STAGES[role], active = st().phase === 'review';
  const back = '<button class="ghost" data-act="role" data-role="' + role + '">담당 다시 고르기</button>';
  if (!S.group) return '<div class="center-box"><h2>담당을 고르세요</h2>' +
    (grade === 'first' ? copyInstructions() : '') + '<div class="grid4">' + E.GROUPS.map(g =>
    '<button class="primary huge g" data-act="pick" data-g="' + g + '">' + g + '<small>' + gradeStatus(gdoc(g), grade, active) + '</small></button>'
  ).join('') + '</div><p class="muted small">' + weekLine() + '</p></div>';
  const d = gdoc(S.group), stage = memberReviewStage(d);
  const canCorrectEmpty = grade === 'first' && active && !!d?.noPosts;
  const canUpload = grade === 'first' && (active || !st().phase || st().phase === 'idle') && (!d || stage === 'first' || (canCorrectEmpty && S.emptyUpload === (d.revision || '')));
  const sun = sundayOf();
  const upload = canUpload ? '<section class="panel"><div class="head-row"><h2>' + H(S.group) + ' 글 등록</h2><span class="grow"></span>' +
    (!d || d.noPosts ? back : '') + '</div>' + copyInstructions() +
    '<p class="muted">정리 기준 주간: ' + E.fmtMD(E.addDays(sun, -6)) + '(월) ~ ' + E.fmtMD(sun) + '(일) · 게시일 제한 없음</p>' + memberPasteFields(S.group, !!d) + '</section>' : '';
  if (!memberCanEdit(d, role, st().phase)) {
    if (upload) return upload;
    const message = !d ? '1학년이 담당 글을 등록하고 크로스체크를 완료하면 여기에 표시됩니다.' :
      d.noPosts ? '이번 주에는 검토할 글이 없습니다.' :
      stage === 'complete' ? '두 학년의 크로스체크가 완료되었습니다.' :
      !active ? '이 업무는 최종 검토 이후 단계로 넘어갔습니다.' :
      grade === 'first' ? '1학년 검토가 완료되었습니다. 2학년이 수정 내용을 이어서 검토합니다.' :
      '1학년이 크로스체크를 완료하면 수정한 정리본이 여기에 표시됩니다.';
    const add = canCorrectEmpty ? '<button class="primary" data-act="addMissingPosts">담당 글 넣기</button>' : '';
    return '<div class="center-box"><h2>' + H(S.group) + '</h2><p>' + message + '</p><div class="row-inline">' + add + back + '</div></div>';
  }
  S.editRevision = d.revision || '';
  const next = grade === 'first' ? '완료하면 2학년이 수정 내용을 이어서 검토합니다.' : '1학년이 검토한 내용을 바탕으로 확인해 주세요. 완료하면 법무부장이 최종 검토할 수 있습니다.';
  const mine = working(S.group);
  const others = E.GROUPS.filter(g => g !== S.group).flatMap(g => committed(g));
  const res = computeFor(mine.concat(others)); const sm = statusMap(res);
  const cnt = counts(rowsForGroup(res.rows,S.group));
  return upload + '<div class="panel"><div class="head-row"><h2>' + H(S.group) + ' 크로스체크</h2><span class="grow"></span>' +
    back + '<button class="outline" data-act="saveDraft">임시저장</button><button class="primary" data-act="memberDone">' + MEMBER_ROLES[role] + ' 크로스체킹 완료</button></div>' +
    '<p class="muted">' + next + ' 원문과 나란히 보며 이름·날짜·항목·점수를 고치세요. 수정 내용은 자동 저장됩니다.</p>' + summaryChips(cnt) + legend() +
    rowsTable(mine, sm, { scope: 'group' }) + '<div class="foot-row"><button class="outline big" data-act="saveDraft">임시저장</button><button class="primary big" data-act="memberDone">' + MEMBER_ROLES[role] + ' 크로스체킹 완료</button></div></div>';
}
function legend() { return '<p class="legend"><span class="f-name">명단에 없는 이름</span><span class="f-ambig">동명이인 추정</span><span class="f-date">날짜 없음·오타 의심</span><span class="f-pts">점수 미기재·벌점표에 없음</span><span class="st-dup">중복·취하(회색)</span></p>'; }

// ================================================================ 표 (원문 줄 | 이름 | 날짜 | 항목 | 점수 | 상태)
function artSelect(val, attr, cls, poster) {
  const C = ctx(); const list = [...new Set([...C.articleList, ...M.ARTICLES])]; let v = val || '';
  if (v && !list.includes(v)) { const r = E.resolveArticle(C, v, poster || ''); if (list.includes(r)) v = r; }
  return '<select class="cell ' + (cls || '') + '" ' + attr + '><option value="">(항목 선택)</option>' + list.map(a => '<option' + (a === v ? ' selected' : '') + '>' + H(a) + '</option>').join('') +
    (v && !list.includes(v) ? '<option selected>' + H(v) + '</option>' : '') + '</select>';
}
function statusBadge(r) {
  switch (r.status) {
    case 'ok': return r.wd ? '' : '<span class="b ok">' + (r.keepDuplicate ? '중복 예외 반영' : '반영') + '</span>';
    case 'dup': return '<span class="b gray" title="' + H(r.note) + '">' + H(r.note) + '</span>';
    case 'withdrawn': return '<span class="b gray">' + H(r.note) + '</span>';
    case 'wdreq': return '<span class="b wd">취하 요청</span> <span class="small">' + H(r.note) + '</span>';
    case 'unassigned': return '<span class="b err">' + (r.wd ? H(r.note) : '항목 없음 → 항목을 고르면 반영') + '</span>';
    case 'excluded': return '<span class="b gray">' + H(r.sourceSuppressed ? r.note : '제외된 글') + '</span>';
    case 'invalidName': return '<span class="b err">' + H(r.note) + '</span>';
    case 'deleted': return '<span class="b gray">지움</span>';
    default: return '';
  }
}
function rosterSelect(C, name, attrs) {
  const placeholder = name && !C.rosterFull.has(name) ? name + ' · 재학생 다시 선택' : '재학생 선택';
  return '<select ' + attrs + '><option value="" disabled' + (C.rosterFull.has(name) ? '' : ' selected') + '>' + H(placeholder) + '</option>' +
    [...C.rosterFull].map(([n, grade]) => '<option value="' + H(n) + '"' + (n === name ? ' selected' : '') + '>' + H(M.personLabel(C, n, grade)) + '</option>').join('') + '</select>';
}
function rowsTable(rows, sm, opt) {
  rows = E.expandSourceRows(ctx(), rows);
  const P = postsByKey(); const C = ctx();
  const by = new Map();
  for (const r of rows) {
    const key = E.postKey(r.post, E.uploadGroupOf(r));
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(r);
  }
  if (!by.size) return '<p class="muted">이 담당에 해당하는 글이 없습니다.</p>';
  const order = [...by].sort(([, a], [, b]) => Number(a[0].post) - Number(b[0].post));
  const bulkKey = opt.scope + '-' + rows[0].id;
  return '<div data-bulk-table="' + opt.scope + '">' +
    '<div class="bulk-tools row-inline"><label><input type="checkbox" data-bulk-all> 전체 선택</label>' +
    '<span class="muted small" data-bulk-count aria-live="polite">0건 선택</span>' +
    '<label>날짜 <input type="date" data-bulk-date data-keep="' + H(bulkKey) + '-date"></label>' +
    '<label>기소 항목 ' + artSelect('', 'data-bulk-art data-keep="' + H(bulkKey) + '-art"') + '</label>' +
    '<button class="outline small" data-act="bulkApply" disabled>선택한 행에 적용</button></div>' + order.map(([key, entries]) => {
    const first = entries[0], pid = first.post, group = E.uploadGroupOf(first);
    const p = P.get(key) || { id: pid, title: first.title || '', user: first.user || '', date: '', text: '' };
    const list = entries.slice().sort((a, b) => (a.lineNo || 0) - (b.lineNo || 0) || (a.seq || 0) - (b.seq || 0));
    const excl = list.every(r => r.excluded);
    const real = list.filter(r => !r.placeholder);
    const dateCounts = new Map();
    let needsReview = 0, lastLine = null;
    const trs = real.map(saved => {
      const c = sm.get(saved.id) || saved; const r = c; const fl = kinds(c);
      const gray = ['dup', 'withdrawn', 'excluded', 'deleted'].includes(c.status);
      const selectable = !['deleted', 'excluded', 'withdrawn'].includes(c.status);
      const missing = !r.date || !r.art || !!fl.date || c.status === 'invalidName';
      if (selectable) {
        dateCounts.set(r.date, (dateCounts.get(r.date) || 0) + 1);
        if (missing) needsReview++;
      }
      const showLine = r.lineNo !== lastLine; lastLine = r.lineNo;
      const nameVal = r.edited && r.edited.includes('name') ? r.name : (C.rosterFull.has(r.name) ? E.displayName(C, r.name) : (r.name || r.tok));
      const ptsVal = r.art || (r.edited && r.edited.includes('pts')) ? r.pts : '';
      const nf = fl.name ? 'f-name' : fl.ambig ? 'f-ambig' : '';
      return '<tr data-id="' + H(r.id) + '" data-scope="' + opt.scope + '" class="' + (gray ? 'st-dup' : '') + (c.status === 'deleted' ? ' st-del' : '') + '">' +
        '<td>' + (selectable ? '<input type="checkbox" data-bulk-row data-date="' + H(r.date || '') + '" data-needs-review="' + Number(missing) + '" data-keep="bulk-' + opt.scope + '-' + H(r.id) + '" aria-label="' + H((nameVal || '이 행') + ' 선택') + '">' : '') + '</td>' +
        '<td class="src-line">' + (showLine ? H(r.line) : '') + '</td>' +
        '<td>' + (r.added
          ? rosterSelect(C, r.name, 'class="cell ' + (S.showColors ? nf : '') + '" data-f="name" aria-label="재학생 선택"')
          : '<input class="cell ' + (S.showColors ? nf : '') + '" data-f="name" value="' + H(nameVal) + '" title="' + H(fl.name || fl.ambig || '') + '">') + '</td>' +
        '<td><input class="cell ' + (fl.date ? 'f-date' : '') + '" data-f="date" value="' + H(r.date ? E.fmtMD(r.date) : '') + '" placeholder="날짜" size="5" title="' + H(fl.date || '') + '"></td>' +
        '<td>' + (r.added ? '<input class="cell" data-f="accuser" aria-label="기소자" placeholder="기소자" value="' + H(r.accuser) + '">' : H(r.accuser)) + '</td>' +
        '<td>' + artSelect(r.art, 'data-f="art"', fl.pts ? 'f-pts' : '', r.user) + '</td>' +
        '<td><input class="cell num ' + (fl.pts ? 'f-pts' : '') + '" data-f="pts" value="' + H(ptsVal) + '" size="2" title="' + H(fl.pts || '') + '">' + (C.reps.has(E.baseName(c.name || '')) && c.art ? '<span class="rep" title="학생대표: 리스트에서 +1점">+1</span>' : '') + '</td>' +
        '<td class="stat">' + statusBadge(c) + ((c.status === 'dup' || r.keepDuplicate) ? '<button class="outline small" data-act="toggleDuplicate">' + (r.keepDuplicate ? '중복 자동 처리로 되돌리기' : '중복이어도 반영') + '</button>' : '') + '</td>' +
        '<td>' + (c.status === 'deleted' ? '<button class="icon" data-act="undel" title="되살리기">↺</button>' : '<button class="icon" data-act="del" title="이 줄 지우기">✕</button>') + '</td></tr>';
    }).join('');
    const open = S.openPosts.has(key);
    const dateButtons = [...dateCounts].filter(([date]) => date).map(([date, count]) =>
      '<button class="outline small" data-act="bulkSelect" data-date="' + H(date) + '" title="' + H(E.fmtMD(date) + ' 날짜의 행 선택') + '">' + H(E.fmtMD(date)) + ' · ' + count + '건</button>');
    if (needsReview) dateButtons.push('<button class="outline small" data-act="bulkSelect" data-review>확인 필요 · ' + needsReview + '건</button>');
    return '<section class="post' + (excl ? ' excl' : '') + '"><div class="post-h"><span class="pid">글 ' + H(p.id) + '</span><b>' + H(p.title) + '</b><span class="muted small">' + H(p.user) + ' · ' + E.fmtMD(p.date) + ' ' + H((p.time || '').slice(0, 5)) + '</span>' +
      (excl ? '<span class="b gray">전체 글 제외' + (p.markNote ? ' · ' + H(p.markNote) : '') + '</span>' : '') + '<span class="grow"></span>' +
      '<button class="ghost small" data-act="toggleText" data-post-key="' + H(key) + '">' + (open ? '원문 닫기' : '원문 전체') + '</button>' +
      '<button class="ghost small" data-act="' + (excl ? 'incl' : 'excl') + '" data-pid="' + H(pid) + '" data-post-group="' + H(group) + '" data-scope="' + opt.scope + '">' + (excl ? '이 글 넣기' : '이 글 빼기') + '</button></div>' +
      (open ? '<pre class="fulltext">' + H(E.normalize(p.text || '')) + '</pre>' : '') +
      (dateButtons.length ? '<div class="row-inline bulk-dates">' + dateButtons.join('') + '</div>' : '') +
      (real.length ? '<div class="tablewrap"><table class="grid edit"><colgroup><col style="width:36px"><col class="c-line"><col class="c-name"><col class="c-date"><col class="c-accuser"><col class="c-art"><col class="c-pts"><col class="c-st"><col class="c-x"></colgroup><thead><tr><th>선택</th><th>원문 줄</th><th>이름</th><th>날짜</th><th>기소자</th><th>기소 항목</th><th>점수</th><th>상태</th><th></th></tr></thead><tbody>' + trs + '</tbody></table></div>' : '<p class="muted small none">(뽑힌 항목 없음 — 원문 전체를 확인하세요)</p>') +
      '<button class="ghost small add" data-act="addRow" data-pid="' + H(pid) + '" data-post-group="' + H(group) + '" data-scope="' + opt.scope + '">+ 줄 추가</button></section>';
  }).join('') + '</div>';
}

// ================================================================ 고치기 (부원: 내 담당 draft / 부장: final)
function scopeRows(scope) { return scope === 'final' ? clone(E.expandSourceRows(ctx(), finalRows())) : clone(E.expandSourceRows(ctx(), working(S.group))); }
function saveScope(scope, rows) {
  if (scope === 'final') { S.docs.final = { ...(S.docs.final || {}), rows, sourceStamps: currentStamps(), reviewed: {} }; return save(() => store.set('cur/final', { rows, sourceStamps: currentStamps(), reviewed: {}, updatedAt: new Date().toISOString() })); }
  const group = S.group, role = S.role, k = 'cur/g_' + GKEY[group];
  if (!memberCanEdit(gdoc(group), role, st().phase)) return false;
  const revision = S.editRevision;
  const buffer = {rows, revision}; draftBuffers.set(group, buffer);
  const previous = groupWrites.get(group)?.task || Promise.resolve(true);
  const task = previous.then(() => save(() => store.transaction(async tx => {
    const latest = await tx.get(k);
    const state = await tx.get('cfg/state');
    if (!memberCanEdit(latest, role, state?.phase) || (latest.revision || '') !== revision) throw Error('자료가 갱신되었습니다. 새로고침 후 다시 수정해 주세요.');
    tx.set(k, { ...latest, draft: rows, savedAt: new Date().toISOString() });
  }))).then(ok => {
    if (ok && draftBuffers.get(group) === buffer) {
      if (memberCanEdit(gdoc(group), role, st().phase) && (gdoc(group).revision || '') === revision) {
        S.docs['g_' + GKEY[group]] = {...gdoc(group), draft: rows};
      }
      draftBuffers.delete(group);
    }
    return ok;
  });
  groupWrites.set(group, { revision, task });
  return task;
}
async function finishMemberReview() {
  const group = S.group, role = S.role, revision = S.editRevision;
  if (!memberCanEdit(gdoc(group), role, st().phase)) return;
  const pending = groupWrites.get(group);
  if (pending?.revision === revision && !(await pending.task)) return;
  const d = gdoc(group);
  if (!memberCanEdit(d, role, st().phase) || (d.revision || '') !== revision) {
    toast('자료가 변경되었습니다. 내용을 다시 확인해 주세요.');
    return;
  }
  const shown = canonicalString(working(group)), second = role === 'member2';
  confirmBox(MEMBER_ROLES[role] + ' 크로스체킹을 마칠까요?', '<b>' + H(group) + '</b> 검토 결과를 ' +
    (second ? '법무부장에게 전달합니다.' : '2학년 법무부원에게 전달합니다.'), '완료', async () => {
    const path = 'cur/g_' + GKEY[group];
    await save(() => store.transaction(async tx => {
      const state = await tx.get('cfg/state'), latest = await tx.get(path);
      const rows = ownedRows(latest?.draft || latest?.rows || [], group);
      if (!memberCanEdit(latest, role, state?.phase) || (latest.revision || '') !== revision || canonicalString(rows) !== shown) {
        throw Error('자료가 변경되었습니다. 내용을 다시 확인해 주세요.');
      }
      const now = new Date().toISOString();
      tx.set(path, { ...latest, rows: E.expandSourceRows(ctx(), rows), draft: null, revision: uid(),
        firstDoneAt: second ? latest.firstDoneAt || latest.doneAt || now : now,
        done: second, doneAt: second ? now : null });
    }), MEMBER_ROLES[role] + ' 크로스체크를 완료했습니다.');
  });
}
async function saveDraft() {
  if (!memberCanEdit(gdoc(S.group), S.role, st().phase)) return;
  // Clicking blurs the active cell first, so its change handler joins the queue.
  const rows = scopeRows('group');
  const ok = await saveScope('group', rows);
  if (ok) { toast('임시저장 완료 · 다시 들어와 이어서 할 수 있습니다', 4500); render(); }
}
function defaultPts(art) {
  const C = ctx(); const b = C.artPoints.get(art);
  if (b === undefined) return '';
  if (typeof b === 'string') { const d = C.artDefault.get(art); return E.cellText(d) !== '' ? Number(d) : Number(b.split(',')[0]); }
  return Number(b);
}
function markEdited(r, f) { r.edited = Array.from(new Set([...(r.edited || []), f])); }
function setArticle(r, value) {
  r.art = value;
  markEdited(r, 'art');
  if (!(r.edited || []).includes('pts')) r.pts = defaultPts(value);
  r.unassigned = !value;
}
function updateBulkControls(table) {
  const boxes = [...table.querySelectorAll('[data-bulk-row]')];
  const checked = boxes.filter(box => box.checked).length;
  const all = table.querySelector('[data-bulk-all]');
  all.disabled = boxes.length === 0;
  all.checked = checked > 0 && checked === boxes.length;
  all.indeterminate = checked > 0 && checked < boxes.length;
  table.querySelector('[data-bulk-count]').textContent = checked + '건 선택';
  table.querySelector('[data-act="bulkApply"]').disabled = checked === 0;
}
function selectBulkRows(root, predicate) {
  const boxes = [...root.querySelectorAll('[data-bulk-row]')].filter(predicate);
  const select = boxes.some(box => !box.checked);
  for (const box of boxes) box.checked = select;
  updateBulkControls(root.closest('[data-bulk-table]'));
}
async function applyBulkEdits(table) {
  if (S.saving) return;
  const scope = table.dataset.bulkTable;
  const dateInput = table.querySelector('[data-bulk-date]');
  const date = dateInput.value, art = table.querySelector('[data-bulk-art]').value;
  if (!dateInput.validity.valid || (!date && !art)) {
    toast('적용할 날짜나 기소 항목을 입력해 주세요.');
    return;
  }
  const boxes = [...table.querySelectorAll('[data-bulk-row]:checked')];
  const ids = new Set(boxes.map(box => box.closest('tr').dataset.id));
  const rows = scopeRows(scope);
  const selected = rows.filter(r => ids.has(r.id) && !r.deleted && !r.excluded && !r.sourceSuppressed);
  if (selected.length !== ids.size || !selected.length) {
    toast('자료가 변경되었습니다. 행을 다시 선택해 주세요.');
    render();
    return;
  }
  for (const r of selected) {
    if (date) { r.date = date; markEdited(r, 'date'); }
    if (art) setArticle(r, art);
  }
  if (await saveScope(scope, rows)) {
    for (const box of app.querySelectorAll('[data-bulk-row]:checked')) {
      const row = box.closest('tr');
      if (row.dataset.scope === scope && ids.has(row.dataset.id)) box.checked = false;
    }
    toast(selected.length + '건을 수정했습니다.');
  }
  render();
}
function editField(scope, id, f, value) {
  const rows = scopeRows(scope); const r = rows.find(x => x.id === id); if (!r) return;
  if (f === 'name') {
    if (r.added && !ctx().rosterFull.has(value)) {
      toast('재학생 명단에서 학생을 선택해 주세요.');
      render();
      return;
    }
    r.name = value.trim();
    markEdited(r, 'name');
  }
  else if (f === 'date') { const d = value.trim() ? E.toDate(value, sundayOf()) : ''; if (value.trim() && !d) { toast('날짜를 10/23 처럼 적어 주세요'); render(); return; } r.date = d; markEdited(r, 'date'); }
  else if (f === 'accuser' && r.added) { r.accuser = value.trim(); markEdited(r, 'accuser'); }
  else if (f === 'art') setArticle(r, value);
  else if (f === 'pts') { r.pts = value === '' ? 0 : Number(value); markEdited(r, 'pts'); }
  saveScope(scope, rows); renderLater();
}
function rowAction(scope, id, act) {
  const rows = scopeRows(scope); const r = rows.find(x => x.id === id); if (!r) return;
  if (act === 'del') { if (r.added) rows.splice(rows.indexOf(r), 1); else r.deleted = true; }
  if (act === 'undel') delete r.deleted;
  if (act === 'toggleDuplicate') r.keepDuplicate = !r.keepDuplicate;
  saveScope(scope, rows); render();
}
function openAddRow(scope, pid, group) {
  const C = ctx();
  if (!C.rosterFull.size) { toast('재학생 명단을 먼저 등록해 주세요.'); return; }
  S.modal = '<h3>기소 줄 추가</h3><form data-add-row data-scope="' + H(scope) + '" data-pid="' + H(pid) + '" data-group="' + H(group) + '">' +
    '<label>피기소자' + rosterSelect(C, '', 'name="student" required data-keep="add-row-student"') + '</label>' +
    '<p class="err" role="alert"></p><div class="foot-row"><button class="ghost" type="button" data-act="mcancel">취소</button>' +
    '<button class="primary" type="submit">줄 추가</button></div></form>';
  render();
}
function postAction(scope, pid, group, act, student) {
  const rows = scopeRows(scope);
  const key = E.postKey(pid, group);
  const same = rows.filter(r => E.postKey(r.post, E.uploadGroupOf(r)) === key);
  if (!same.length) { render(); return; }
  if (act === 'addRow') {
    const base = same[same.length - 1];
    const nid = uid();
    const r = { id: nid, post: String(pid), uploadGroup: group, user: base.user, title: base.title, line: '(직접 추가)', lineNo: 99999, mid: 'add-' + nid, name: student, tok: '',
      date: '', art: '', pts: '', flags: [], accuser: E.accuser(base.user), group: 'add|' + nid, wd: false, src: '', added: true, edited: [],
      order: base.order || 0, seq: (base.seq || 0) + 0.001, unassigned: true, excluded: same.every(row => row.excluded) };
    rows.splice(rows.indexOf(base) + 1, 0, r);
  } else for (const r of same) r.excluded = act === 'excl';
  saveScope(scope, rows); render();
}

// ================================================================ 버튼
app.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'); if (!b || b.tagName === 'INPUT') return;
  const act = b.dataset.act;
  if(S.role==='chief' && !S.chiefUnlocked && !['home','role','logout','initializeChiefPassword'].includes(act))return;
  if (act.startsWith('v2')) { await version2.action(act,b); return; }
  const tr = b.closest('tr[data-id]');
  switch (act) {
    case 'rosterView': case 'councilView': if(S.role==='chief'&&S.chiefUnlocked){S.view=act==='rosterView'?'directoryRoster':'council';S.councilDraft=null;render();} break;
    case 'directoryClose': if(S.councilDraft)confirmBox('수정을 취소할까요?','저장하지 않은 학생회 명단 수정 내용은 사라집니다.','수정 취소',()=>{S.councilDraft=null;S.view='';render();});else{S.view='';render();}break;
    case 'councilEdit': S.councilDraft=clone(S.docs.refs?.reps||[]);S.councilBase=clone(S.councilDraft);render();break;
    case 'councilCancel': S.councilDraft=null;render();break;
    case 'councilAdd': {const name=document.getElementById('council-person')?.value;if(S.councilDraft&&name&&!S.councilDraft.includes(name)&&(S.docs.refs?.roster||[]).some(r=>r.name===name)){S.councilDraft.push(name);render();}break;}
    case 'councilRemove': if(S.councilDraft){S.councilDraft.splice(Number(b.dataset.index),1);render();}break;
    case 'councilSave': await saveCouncil();break;
    case 'version': chiefVersion=b.dataset.version; S.view=''; render(); break;
    case 'reviewOpen': reviewOpen.has(b.dataset.g)?reviewOpen.delete(b.dataset.g):reviewOpen.add(b.dataset.g); render(); break;
    case 'reviewApprove': await approveReview(b.dataset.g); break;
    case 'home': chiefVersion=''; S.view = ''; setRole('', ''); break;
    case 'role': chiefVersion=''; setRole(b.dataset.role, ''); break;
    case 'ledger': { const url = new URL('./ledger/', import.meta.url); if (LOCAL) url.searchParams.set('test', ''); window.location.assign(url.href); break; }
    case 'seat-arranger': window.location.assign(new URL('./seats/', import.meta.url).href); break;
    case 'pick': setRole(S.role, b.dataset.g); break;
    case 'rosterStart': confirmBox('정말 초기화하시겠습니까?', '새 명단을 확인하고 저장하면 재학생 리스트가 교체됩니다.', '계속', ()=>{S.view='roster';S.rosterDraft=null;render();}); break;
    case 'rosterCancel': S.view='';S.rosterDraft=null;render();break;
    case 'rosterParse': parseRosterDraft();break;
    case 'rosterApply': await applyRosterDraft();break;
    case 'resetCourtMeta': confirmBox('학기 입력 정보를 초기화할까요?', '법정 회차·날짜·담당자·안내문 연락처를 비웁니다. 재학생 명단과 기소 자료는 유지됩니다.', '입력 정보 초기화',()=>saveCourtMetadata({listNo:1,...CM.emptyMetadata()},true));break;
    case 'initializeChiefPassword': await initializeChiefPassword(); break;
    case 'settings': S.view = 'settings'; render(); break;
    case 'closeSettings': S.view = ''; render(); break;
    case 'organize': await doOrganize(b.dataset.g); break;
    case 'emptyGroup': await doOrganize(b.dataset.g, true); break;
    case 'addMissingPosts': {
      const d = gdoc(S.group);
      if (S.role === 'member' && st().phase === 'review' && d?.noPosts) {
        S.emptyUpload = d.revision || '';
        render();
        document.getElementById('paste-' + GKEY[S.group])?.focus();
      }
      break;
    }
    case 'del': case 'undel': case 'toggleDuplicate': rowAction(tr.dataset.scope, tr.dataset.id, act); break;
    case 'addRow': openAddRow(b.dataset.scope, b.dataset.pid, b.dataset.postGroup); break;
    case 'excl': case 'incl': postAction(b.dataset.scope, b.dataset.pid, b.dataset.postGroup, act); break;
    case 'toggleText': { const k = b.dataset.postKey; S.openPosts.has(k) ? S.openPosts.delete(k) : S.openPosts.add(k); render(); break; }
    case 'bulkSelect': selectBulkRows(b.closest('.post'), box => b.hasAttribute('data-review') ? box.dataset.needsReview === '1' : box.dataset.date === b.dataset.date); break;
    case 'bulkApply': await applyBulkEdits(b.closest('[data-bulk-table]')); break;
    case 'saveDraft': await saveDraft(); break;
    case 'memberDone': await finishMemberReview(); break;
    case 'reopen': confirmBox(b.dataset.g + ' 다시 열기', '이 업무를 1학년 검토 단계로 돌립니다. 1학년과 2학년이 다시 검토해야 하며, <b>완성 정리본에서 법무부장이 직접 고친 내용은 지워집니다.</b>', '다시 열기', async () => {
      const g = b.dataset.g, path = 'cur/g_' + GKEY[g];
      await save(() => store.transaction(async tx => {
        const d = await tx.get(path), state = await tx.get('cfg/state');
        if (!d || memberReviewStage(d) === 'first') return;
        tx.set(path, { ...d, rows: d.draft || d.rows, draft: null, noPosts: false, firstDoneAt: null, done: false, doneAt: null, revision: uid() });
        tx.del('cur/final');
        tx.set('cfg/state', { ...state, phase: 'review' });
      }));
    }); break;
    case 'toExtras': await goToExtras(); break;
    case 'backFinal': await save(() => store.merge('cfg/state', { phase: 'review' })); break;
    case 'toList': await goToExtras('list'); window.scrollTo(0, 0); break;
    case 'backExtras': await save(() => store.merge('cfg/state', { phase: 'extras' })); break;
    case 'xadd': addPasted(); break;
    case 'xdel': { const id = b.closest('tr').dataset.xid; const ex = clone(S.docs.extras); ex.items = ex.items.filter(x => x.id !== id); await save(() => store.set('cur/extras', ex)); break; }
    case 'fdel': { const ex = clone(S.docs.extras); const f = ex.files[+b.dataset.i]; ex.files.splice(+b.dataset.i, 1); ex.items = ex.items.filter(x => x.file !== f.name); await save(() => store.set('cur/extras', ex)); break; }
    case 'dlx': await downloadList(); break;
    case 'pdf': printList(); break;
    case 'newWeek': confirmBox('새로 시작할까요?', '이번 주 자료(붙여넣은 글, 크로스체크, 추가 기소)를 지우고 리스트 번호를 ' + ((+st().listNo || 0) + 1) + '(으)로 올립니다. <b>엑셀·PDF를 먼저 내려받았는지 확인하세요.</b>', '새로 시작', () => resetWeek(true)); break;
    case 'resetWeek': confirmBox('이번 주 정리를 지울까요?', '붙여넣은 글과 크로스체크·추가 기소 내용이 모두 지워집니다. 리스트 번호는 그대로입니다.', '지우기', () => resetWeek(false)); break;
    case 'saveSettings': saveSettings(); break;
    case 'dlRefs': { const blob = await IO.writeRefsFile(S.docs.refs); downloadBlob(blob, '기준자료.xlsx'); break; }
    case 'logout': await store.signOut(); setRole('', ''); break;
    case 'mok': { const f = S.modalOk; S.modal = null; S.modalOk = null; render(); if (f) await f(); break; }
    case 'mcancel': S.modal = null; S.modalOk = null; render(); break;
  }
});
app.addEventListener('change', ev => {
  const t = ev.target;
  if(t.closest('#court-meta-form')) { saveCourtMetadata({[t.name]:t.value}); return; }
  if(t.name==='date' && t.closest('[data-manual]')) { const d=/^202\d\.\d{1,2}\.\d{1,2}$/.test(t.value.trim())?E.toDate(t.value,sundayOf()):''; if(d)t.value=E.fmtDate(d); }
  if (t.matches('[data-bulk-all]')) {
    const table = t.closest('[data-bulk-table]');
    for (const box of table.querySelectorAll('[data-bulk-row]')) box.checked = t.checked;
    updateBulkControls(table);
    return;
  }
  if (t.matches('[data-bulk-row]')) { updateBulkControls(t.closest('[data-bulk-table]')); return; }
  if (t.dataset.f) { const tr = t.closest('tr[data-id]'); editField(tr.dataset.scope, tr.dataset.id, t.dataset.f, t.value); return; }
  if (t.dataset.xf) { editExtra(t.closest('tr').dataset.xid, t.dataset.xf, t.value); return; }
  if (t.dataset.file) { handleFiles(t.dataset.file, t.files); t.value = ''; return; }
  if (t.dataset.act === 'colors') { S.showColors = t.checked; render(); return; }
  if (t.id === 'sunday') { const v = t.value; const el = document.getElementById('weekInfo'); if (el && v) el.textContent = '정리 기준 주간: ' + E.fmtMD(E.addDays(v, -6)) + '(월) ~ ' + E.fmtMD(v) + '(일) · 게시일 제한 없음'; }
});
app.addEventListener('input', ev => {
  if(ev.target.id==='directory-search')filterDirectory(app,ev.target.value);
  if(ev.target.closest('#court-meta-form'))updateMetadataPreview();
  if(ev.target.dataset.manualQuery) M.updatePicker(ev.target.dataset.manualQuery,ctx());
  if(ev.target.id==='v2-search') version2.search(ev.target.value);
  if (ev.target.id === 'paste') { const n = E.parsePasted(ev.target.value).length; const el = document.getElementById('pasteInfo'); if (el) el.textContent = n ? n + '개 글을 읽었습니다' : (ev.target.value.trim() ? '글을 읽지 못했습니다 — 즐겨찾기로 복사한 내용인지 확인하세요' : ''); }
});
app.addEventListener('submit', async ev => {
  if(ev.target.id==='chief-unlock') {
    ev.preventDefault();const input=ev.target.elements.chiefPassword,button=ev.target.querySelector('button'),error=document.getElementById('chief-password-error');
    button.disabled=true;error.textContent='확인 중…';const password=input.value;input.value='';
    try {if(!await verifyChiefPassword(password,st().chiefPasswordVerifier))throw Error('법무부장용 비밀번호가 맞지 않습니다.');S.chiefUnlocked=true;S.view='';chiefVersion='';render();}catch(e){error.textContent=e.message;button.disabled=false;}return;
  }
  if(S.role==='chief'&&!S.chiefUnlocked){ev.preventDefault();return;}
  if(ev.target.id==='court-meta-form'){ev.preventDefault();await saveCourtMetadata(Object.fromEntries(new FormData(ev.target)));return;}

  if (ev.target.hasAttribute('data-add-row')) {
    ev.preventDefault();
    const form = ev.target, student = form.elements.student.value;
    if (!ctx().rosterFull.has(student)) {
      form.querySelector('[role="alert"]').textContent = '현재 재학생 명단에서 학생을 선택해 주세요.';
      return;
    }
    const {scope, pid, group} = form.dataset;
    S.modal = null;
    postAction(scope, pid, group, 'addRow', student);
    return;
  }
  if (ev.target.dataset.manual) {
    ev.preventDefault();
    if (S.saving) return;
    const form = ev.target, prefix = form.dataset.manual;
    try {
      const item = M.readForm(prefix, ctx());
      form.elements.date.value = E.fmtDate(item.date);
      if (prefix === 'v2') await version2.add(item);
      else await save(() => store.transaction(async tx => {
        const refs = await tx.get('cfg/refs'), ex = await tx.get('cur/extras') || {items: [], files: []};
        const roster = E.makeCtx(refs || {}, sundayOf()).rosterFull;
        if (!roster.has(item.name)) throw Error('현재 재학생 명단에서 학생을 선택해 주세요.');
        tx.set('cur/extras', {...ex, items: [...(ex.items || []), {...item, id: uid(), grade: roster.get(item.name)}]});
      }), '기소를 추가했습니다');
    } catch (e) {
      const error = document.getElementById(prefix + '-error');
      if (error) error.textContent = e.message;
    }
    return;
  }
  if (ev.target.id !== 'login') return; ev.preventDefault();
  const f = new FormData(ev.target); const err = document.getElementById('loginErr');
  localStorage.setItem('cl-email', f.get('email'));
  try { err.textContent = '로그인 중…'; await store.signIn(f.get('email'), f.get('pw')); }
  catch (e) { err.textContent = store.errorText(e); }
});
for (const evn of ['dragover', 'dragenter']) app.addEventListener(evn, ev => { const d = ev.target.closest('[data-drop]'); if (d) { ev.preventDefault(); d.classList.add('over'); } });
app.addEventListener('dragleave', ev => { const d = ev.target.closest('[data-drop]'); if (d) d.classList.remove('over'); });
app.addEventListener('drop', ev => { const d = ev.target.closest('[data-drop]'); if (!d) return; ev.preventDefault(); d.classList.remove('over'); handleFiles(d.dataset.drop, ev.dataTransfer.files); });
document.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.classList && ev.target.classList.contains('cell') && ev.target.tagName === 'INPUT') ev.target.blur(); });

function confirmBox(title, html, okText, fn) {
  S.modal = '<h3>' + H(title) + '</h3><p>' + html + '</p><div class="foot-row">' + (fn ? '<button class="ghost" data-act="mcancel">취소</button>' : '') + '<button class="primary" data-act="mok">' + H(okText) + '</button></div>';
  S.modalOk = fn; render();
}
function afterRender() {}

// ================================================================ 파일
async function handleFiles(kind, files) {
  if (!files || !files.length || (S.role==='chief'&&!S.chiefUnlocked)) return;
  if(kind==='roster'){try {const f=files[0];S.rosterDraft=/\.(txt|csv)$/i.test(f.name)?Roster.parseRosterText(await f.text(),sundayOf()):await Roster.readRosterFile(await f.arrayBuffer(),sundayOf());render();}catch(e){toast(e.message,8000);}return;}
  if(kind==='v2') { await version2.upload(files[0]); return; }
  if (kind === 'refs') {
    try {
      const { refs, missing } = await IO.readRefsFile(await files[0].arrayBuffer());
      if (missing.length) toast('없는 시트: ' + missing.join(', ') + ' (빈 채로 올립니다)', 5000);
      refs.updatedAt = new Date().toISOString();
      if (!refs.header && S.docs.refs && S.docs.refs.header) refs.header = S.docs.refs.header;
      await save(() => store.set('cfg/refs', refs), '기준자료를 올렸습니다 (학생 ' + refs.roster.length + '명)');
      if (!st().listNo) { const el = document.getElementById('firstNo'); await store.merge('cfg/state', { listNo: (el && +el.value) || 1, phase: st().phase || 'idle' }); }
    } catch (e) { toast('기준자료를 읽지 못했습니다: ' + (e.message || e), 6000); }
    return;
  }
  // 부서 파일
  const ex = clone(S.docs.extras || { items: [], files: [] }); ex.items = ex.items || []; ex.files = ex.files || [];
  const msgs = [];
  for (const f of files) {
    if (ex.files.some(x => x.name === f.name)) { msgs.push(f.name + ': 이미 넣음'); continue; }
    try {
      const r = await IO.importDeptFile(await f.arrayBuffer(), f.name, sundayOf());
      if (!r.sheets.length) { msgs.push(f.name + ': 머리글(Name / Violated Article)을 찾지 못함'); continue; }
      for (const it of r.items) ex.items.push({ ...it, id: uid() });
      ex.files.push({ name: f.name, count: r.items.length, yellowOnly: r.yellowOnly, sheets: r.sheets });
      msgs.push(f.name + ': ' + r.items.length + '건' + (r.yellowOnly ? ' (노란 줄만)' : ''));
    } catch (e) { msgs.push(f.name + ': 읽지 못함 (' + (e.message || e) + ')'); }
  }
  await save(() => store.set('cur/extras', ex));
  toast(msgs.join(' · '), 6000);
}
async function addPasted() {
  const text = document.getElementById('xpaste').value; const acc = document.getElementById('xacc').value.trim();
  const info = document.getElementById('xinfo');
  if (!text.trim()) { info.textContent = '붙여넣은 내용이 없습니다.'; return; }
  const isTable = text.split('\n').filter(l => l.includes('\t')).length >= 2;
  if (!acc && !isTable) { info.textContent = '기소자(예: 식품영양부, 선도부, 홍길동)를 적어 주세요.'; return; }
  const ex = clone(S.docs.extras || { items: [], files: [] }); ex.items = ex.items || []; ex.files = ex.files || [];
  const label = '직접 입력' + (acc ? '(' + acc + ')' : '');
  const r = IO.parseExtraPaste(ctx(), text, acc, sundayOf(), label);
  if (!r.items.length) { info.textContent = '기소 항목을 찾지 못했습니다. "10/23 외부음식 홍길동"처럼 날짜·항목·이름을 적어 주세요.'; return; }
  for (const it of r.items) ex.items.push({ ...it, id: uid() });
  document.getElementById('xpaste').value = ''; info.textContent = '';
  await save(() => store.set('cur/extras', ex), r.items.length + '건 추가했습니다' + (r.missing.length ? ' · 항목을 못 찾은 이름: ' + r.missing.join(', ') : ''));
}
function editExtra(id, f, v) {
  const ex = clone(S.docs.extras); const it = ex.items.find(x => x.id === id); if (!it) return;
  if (f === 'date') { const d = v.trim() ? E.toDate(v, sundayOf()) : ''; if (v.trim() && !d) { toast('날짜를 10/23 처럼 적어 주세요'); render(); return; } it.date = d; }
  else if (it.src === '직접 입력' && (f === 'name' || f === 'grade')) {
    const roster = ctx().rosterFull;
    const name = f === 'name' ? v.trim() : it.name;
    if (!roster.has(name) || (f === 'grade' && Number(v) !== roster.get(name))) {
      toast('재학생 명단에 있는 이름과 학년을 입력해 주세요.');
      render();
      return;
    }
    it.name = name;
    it.grade = roster.get(name);
  }
  else if (f === 'grade') it.grade = Number(v) || 0;
  else if (f === 'pts') it.pts = v.trim() === '' ? null : Number(v);
  else it[f] = v.trim();
  save(() => store.set('cur/extras', ex));
}
function downloadBlob(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
async function downloadList() {
  if(!chiefApproved()) { toast('부장 최종 확인을 완료한 뒤 다운로드해 주세요.'); return; }
  if(S.saving){toast('입력 내용 저장이 끝난 뒤 다시 눌러 주세요.');return;}
  const res = listResult();
  let info;try{info=outputInfo(true);}catch(e){toast(e.message);return;}
  const blob = await IO.writeCourtList(res.list, info);
  downloadBlob(blob, IO.courtListFileName(st().listNo, st().sunday));
}
function printList() {
  if(S.saving){toast('입력 내용 저장이 끝난 뒤 다시 눌러 주세요.');return;}
  try{outputInfo(true);}catch(e){toast(e.message);return;}
  if(!chiefApproved()) { toast('부장 최종 확인을 완료한 뒤 저장해 주세요.'); return; }
  const was = S.showColors; S.showColors = false; render();
  const title = document.title; document.title = IO.courtListFileName(st().listNo, st().sunday).replace(/\.xlsx$/, '');
  document.body.classList.add('printing');
  setTimeout(() => { window.print(); document.body.classList.remove('printing'); document.title = title; S.showColors = was; render(); }, 100);
}
async function resetWeek(bump) {
  const ops = ['cur/posts', 'cur/g_m', 'cur/g_f', 'cur/g_i', 'cur/g_a', 'cur/final', 'cur/extras'].map(p => [p, null]);
  const s = { ...st(), phase: 'idle' }; delete s.sunday; delete s.monday;
  if (bump) { s.listNo = (+st().listNo || 0) + 1; s.lastDone = new Date().toISOString(); }
  ops.push(['cfg/state', s]);
  await save(() => store.batch(ops), bump ? 'Court List ' + s.listNo + ' 준비 완료' : '이번 주 정리를 지웠습니다');
  S.view = ''; render();
}
async function saveSettings() {
  const no = +document.getElementById('setNo').value || 1; const sun = document.getElementById('setSun').value;
  if (sun && E.weekday(sun) !== 0) { toast('기준 일요일은 일요일 날짜여야 합니다'); return; }
  const header = { labels: [...document.querySelectorAll('.hl')].map(x => x.value), names: [...document.querySelectorAll('.hn')].map(x => x.value), notice: document.getElementById('setNotice').value };
  const s = { ...st(), listNo: no }; if (sun) s.sunday = sun; else if (!st().phase || st().phase === 'idle') delete s.sunday;
  await save(async () => { await store.set('cfg/state', s); await store.merge('cfg/refs', { header }); }, '저장했습니다');
}

version2=createVersion2({outputInfo:()=>st().courtMeta?outputInfo(true):null,isSaving:()=>S.saving>0,refs:()=>S.docs.refs||{},sunday:sundayOf,render,toast,downloadBlob,dropZone,uid,confirmBox});
boot();

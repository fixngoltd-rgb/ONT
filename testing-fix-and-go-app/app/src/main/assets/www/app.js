/* Fix and Go Board - phone app prototype.
   Same Supabase project/data as the desktop board. This is a separate, phone-native
   front end: swipeable column pages, tap-through job cards, pull to refresh,
   camera-attached comments. Full field editing still lives on the desktop board -
   this app covers the day-to-day: check the list, call someone, move a job along,
   post a comment/photo from site.
*/

const SUPABASE_URL = 'https://ojxqplxgyfokhkoyacic.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9qeHFwbHhneWZva2hrb3lhY2ljIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgxMzg4MDcsImV4cCI6MjA5MzcxNDgwN30.G1m4yBF3MDMmpScVj9GQRDzZdy5TR38MxBowPHROlNY';
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

let JOBS = [];
let CURRENT_USER = null;
let currentDetailId = null;
let activeTabIndex = 1; // opens on "Needs a Date"
let pendingPhoto = null;
let detailOpenedFromColumn = null;
let teamMembers = [];
let technicians = [];
let activeAssignedFilter = '';
let activeTechFilter = '';
let editMode = false;
let QUOTE_DATES = {};
let EMAIL_LINK;

function can(permKey){
  if(!CURRENT_USER) return false;
  if(CURRENT_USER.role === 'admin') return true;
  return !!(CURRENT_USER.permissions && CURRENT_USER.permissions[permKey]);
}

const COLUMNS = [
  {
    key: 'appointments_today',
    title: 'Today',
    filter: j => !j.quote_needed && j.scheduled_at && isDueToday(j.scheduled_at) && j.status !== 'completed' && j.status !== 'cancelled'
  },
  {
    key: 'awaiting_start',
    title: 'Needs a Date',
    filter: j => !j.quote_needed && ['active', 'contacted'].includes(j.status) && !j.scheduled_at
  },
  {
    // missed appointments (date passed, not done) sit here first, in red
    key: 'awaiting_completion',
    title: 'Booked',
    filter: j => !j.quote_needed && (j.status === 'booked' || (j.scheduled_at && j.status !== 'completed' && j.status !== 'cancelled')) && !isDueToday(j.scheduled_at)
  },
  {
    key: 'awaiting_invoice',
    title: 'Awaiting Invoice',
    filter: j => !j.quote_needed && j.status === 'completed' && !j.invoiced
  },
  {
    key: 'completed_invoiced',
    title: 'Done',
    filter: j => !j.quote_needed && j.status === 'completed' && j.invoiced
  },
  {
    key: 'revisit',
    title: 'Revisit',
    filter: j => !j.quote_needed && j.status === 'revisit'
  },
  {
    key: 'quote_needed',
    title: 'Quotes',
    filter: j => j.quote_needed === true && j.status !== 'cancelled'
  },
  {
    key: 'cancelled',
    title: 'Cancelled',
    filter: j => j.status === 'cancelled'
  }
];

/* ===== UK TIME (same rules as the desktop board) =====
   Appointments are always shown/entered in UK time, whatever the phone's timezone is.
   A value at exactly 00:00 UTC means "date only, no time set". */
const UK_TZ = 'Europe/London';
const _ukFmt = new Intl.DateTimeFormat('en-GB', { timeZone: UK_TZ, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
function _toDate(iso){
  if(iso instanceof Date) return iso;
  let t = String(iso).replace(' ', 'T');
  if(!/(Z|[+-]\d\d(:?\d\d)?)$/.test(t)) t += (t.length <= 10 ? 'T00:00:00Z' : 'Z');
  return new Date(t);
}
function ukParts(iso){
  if(!iso) return null;
  const d = _toDate(iso);
  if(isNaN(d)) return null;
  const o = {};
  _ukFmt.formatToParts(d).forEach(p => { o[p.type] = p.value; });
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}`,
           hasTime: !(d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0), ms: d.getTime() };
}
function ukDate(iso){ const p = ukParts(iso); return p ? p.date : ''; }
// time picker: half-hour steps only (value stays HH:MM); an existing off-grid time is kept as an extra option
function timeOptsHtml(cur){ const vals = []; for(let i = 12; i < 44; i++) vals.push(String(Math.floor(i / 2)).padStart(2, '0') + ':' + (i % 2 ? '30' : '00')); if(cur && !vals.includes(cur)){ vals.push(cur); vals.sort(); } return '<option value="">--:--</option>' + vals.map(v => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + v + '</option>').join(''); }
function ukTime(iso){ const p = ukParts(iso); return (p && p.hasTime) ? p.time : ''; }
function ukToIso(dateStr, timeStr){
  if(!dateStr) return null;
  if(!timeStr) return dateStr;
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  const wallMs = Date.UTC(y, mo-1, d, h, mi);
  const offsetAt = ms => { const p = ukParts(new Date(ms)); const [yy,mm,dd] = p.date.split('-').map(Number); const [hh,mn] = p.time.split(':').map(Number); return Date.UTC(yy,mm-1,dd,hh,mn) - ms; };
  let utc = wallMs - offsetAt(wallMs);
  utc = wallMs - offsetAt(utc);
  return new Date(utc).toISOString();
}
function apptSortKey(j){
  const p = ukParts(j.scheduled_at);
  if(!p) return '9999-99-99 99:99';
  return p.date + ' ' + (p.hasTime ? p.time : '99:99');
}
function todayDateStr(){ return ukDate(new Date()); }
function isDueToday(scheduledAt){ return !!scheduledAt && ukDate(scheduledAt) === todayDateStr(); }

// "New" tag: a job counts as new for 24h, and on a UK Monday back to Friday 00:00 so the weekend's jobs all show.
function isNewJob(j){
  const ca = j && j.created_at;
  if(!ca || String(ca).length <= 10) return false;
  const t = new Date(ca);
  if(isNaN(t)) return false;
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/London', weekday:'short', hour:'2-digit', minute:'2-digit', hour12:false }).formatToParts(now);
  const g = k => (parts.find(p => p.type === k) || {}).value;
  const hrs = (parseInt(g('hour'), 10) % 24) + parseInt(g('minute'), 10) / 60;
  const lookbackH = g('weekday') === 'Mon' ? hrs + 72 : 24;
  return (now - t) <= lookbackH * 3600000;
}
function newTagHtml(j){ return isNewJob(j) ? '<span class="new-tag" title="New - came in recently">new</span>' : ''; }

function daysSince(dateStr){
  if(!dateStr) return 0;
  return Math.max(0, Math.floor((new Date() - new Date(dateStr)) / 86400000));
}
function badgeColor(days){ return days <= 2 ? 'green' : (days <= 5 ? 'amber' : 'red'); }
function formatShortDate(dateStr){
  if(!dateStr) return '';
  return _toDate(dateStr).toLocaleDateString('en-GB', { timeZone: UK_TZ, day:'2-digit', month:'short' });
}
function formatApptFull(iso){
  if(!iso) return 'Not set';
  const t = ukTime(iso);
  return formatShortDate(iso) + (t ? ' at ' + t + ' UK' : '');
}
// newest job first: by the day it was added, then the exact time, then job number
function newestFirst(a, b){
  const d = (b.created || '').localeCompare(a.created || '');
  if(d !== 0) return d;
  const t = (b.created_at || '').localeCompare(a.created_at || '');
  if(t !== 0) return t;
  const n = r => { const m = (r || '').match(/(\d+)/); return m ? parseInt(m[1], 10) : 0; };
  return n(b.ref) - n(a.ref);
}
function escHtml(s){ return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

function showToast(msg){
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ===== AUTH ===== */

async function doLogin(){
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const errEl = document.getElementById('login-error');
  const btn = document.getElementById('login-btn');
  errEl.textContent = '';
  if(!email || !password){ errEl.textContent = 'Enter your email and password.'; return; }
  btn.disabled = true; btn.textContent = 'Signing in...';
  const { error } = await sb.auth.signInWithPassword({ email, password });
  btn.disabled = false; btn.textContent = 'Sign In';
  if(error){ errEl.textContent = error.message; return; }
  await boot();
}

async function doLogout(){
  await sb.auth.signOut();
  location.reload();
}

async function loadProfile(userId){
  const { data, error } = await sb.from('profiles').select('*').eq('id', userId).maybeSingle();
  if(error || !data || !data.active) return null;
  return data;
}

async function boot(){
  const { data: { session } } = await sb.auth.getSession();
  if(!session){ return; }
  const profile = await loadProfile(session.user.id);
  if(!profile){
    document.getElementById('login-error').textContent = 'Account not set up or deactivated.';
    await sb.auth.signOut();
    return;
  }
  CURRENT_USER = profile;
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app').classList.add('visible');
  const nm = profile.name || '';
  document.getElementById('sb-name').textContent = nm;
  document.getElementById('sb-role').textContent = profile.role === 'admin' ? 'Admin' : 'Team member';
  document.getElementById('sb-avatar').textContent = (nm.trim().split(/\s+/).map(w => w[0]).join('').slice(0,2) || '?').toUpperCase();
  applyRoleUI();
  await Promise.all([fetchAllJobs(), fetchTeamAndTechnicians()]);
  initNotifications();
}

function applyRoleUI(){
  const isAdmin = CURRENT_USER.role === 'admin';
  // Employees only ever see their own jobs - team/filter/add-job are admin surfaces.
  ['sb-newjob','sb-team','sb-tech','sb-people-label','sb-desk'].forEach(id => {
    const el = document.getElementById(id);
    if(el) el.style.display = isAdmin ? '' : 'none';
  });
  document.getElementById('filter-btn').style.display = isAdmin ? '' : 'none';
  document.getElementById('fab').style.display = isAdmin ? '' : 'none';
  document.getElementById('bn-plan-lbl').textContent = isAdmin ? 'Today' : 'My day';
  document.getElementById('plan-title').textContent = isAdmin ? 'Today' : 'My day';
  document.getElementById('plan-add').style.display = isAdmin ? '' : 'none';
}

/* ===== SIDEBAR ===== */

function openSidebar(){
  document.getElementById('sidebar').classList.add('open');
  document.getElementById('sidebar-backdrop').classList.add('show');
}
function closeSidebar(){
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebar-backdrop').classList.remove('show');
}
async function sbAction(what){
  closeSidebar();
  if(what === 'newjob') openNewJobScreen();
  else if(what === 'team') openTeamSheet('team');
  else if(what === 'tech') openTeamSheet('tech');
  else if(what === 'desk') openActionDesk();
  else if(what === 'notes') navNotes();
  else if(what === 'theme') toggleTheme();
  else if(what === 'refresh'){
    showToast('Updating...');
    await Promise.all([fetchAllJobs(), fetchTeamAndTechnicians()]);
    showToast('Up to date');
  }
}

/* ===== DATA ===== */

async function fetchAllJobs(){
  const { data, error } = await sb.from('jobs').select('*').is('archived_at', null).order('created_at', { ascending: false });
  if(error){ showToast('Failed to load jobs'); return; }
  JOBS = (data || []).map(j => ({
    id: j.id, ref: j.ref, title: j.title, address: j.address, external_job_id: j.external_job_id,
    tenant: j.tenant, tenant_phone: j.tenant_phone, extra_tenants: Array.isArray(j.extra_tenants) ? j.extra_tenants : [],
    description: j.description, status: j.status, scheduled_at: j.scheduled_at, tech: j.tech, tech_phone: j.tech_phone,
    assigned_to: j.assigned_to, co_ids: [], budget: j.budget, cost_to_us: j.cost_to_us, invoiced: !!j.invoiced,
    quote_needed: !!j.quote_needed, quoted: !!j.quoted, category: j.category, created: j.created,
    created_at: j.created_at || j.created,
    updated_at: j.updated_at, date_completed: j.date_completed, parent_job_id: j.parent_job_id
  }));
  await loadJobAssignees();
  renderTabs();
  renderPager();
  fetchQuoteDates();
}

async function fetchQuoteDates(){
  try {
    const { data, error } = await sb.from('board_comments').select('job_id,created_at')
      .or('message.ilike.QUOTATION%,message.ilike.%total cost%').order('created_at', { ascending: false }).limit(2000);
    if(error || !data) return;
    const m = {};
    data.forEach(r => { if(!m[r.job_id]) m[r.job_id] = r.created_at; });
    QUOTE_DATES = m;
    renderPager();
  } catch(e){}
}

function getVisibleJobs(){
  const q = (document.getElementById('search-input').value || '').toLowerCase().trim();
  return JOBS.filter(j => {
    if(CURRENT_USER.role !== 'admin' && !isMyJob(j)) return false;
    if(activeAssignedFilter && (j.assigned_to||'') !== activeAssignedFilter && coNames(j).indexOf(activeAssignedFilter) < 0) return false;
    if(activeTechFilter && (j.tech||'').trim().toLowerCase() !== activeTechFilter.trim().toLowerCase()) return false;
    if(q){
      const hay = [j.ref, j.address, j.tenant, j.tenant_phone, (j.extra_tenants || []).map(t => (t.name || '') + ' ' + (t.phone || '')).join(' '), j.tech, j.tech_phone, j.assigned_to, j.title, j.description, j.external_job_id, j.category].filter(Boolean).join(' ').toLowerCase();
      if(!hay.includes(q)) return false;
    }
    return true;
  });
}

function updateFilterDot(){
  const dot = document.getElementById('filter-dot');
  if(dot) dot.classList.toggle('on', !!(activeAssignedFilter || activeTechFilter));
}
function applyFilters(){
  updateFilterDot();
  renderTabs();
  renderPager();
}

/* ===== TEAM ===== */

async function fetchTeamAndTechnicians(){
  const [tm, tech] = await Promise.all([
    sb.from('team_members').select('*').is('archived_at', null).order('name'),
    sb.from('technicians').select('*').is('archived_at', null).order('name')
  ]);
  teamMembers = tm.data || [];
  technicians = tech.data || [];

  const dl = document.getElementById('tech-names-list');
  if(dl) dl.innerHTML = technicians.map(t => `<option value="${escHtml(t.name)}">`).join('');
}

function countFor(kind, name){
  const jobs = getVisibleJobsIgnoringFilters();
  const n = (name||'').trim().toLowerCase();
  return jobs.filter(j => ((kind === 'team' ? j.assigned_to : j.tech)||'').trim().toLowerCase() === n || (kind === 'team' && coNames(j).some(x => x.trim().toLowerCase() === n))).length;
}
function getVisibleJobsIgnoringFilters(){
  const a = activeAssignedFilter, t = activeTechFilter;
  activeAssignedFilter = ''; activeTechFilter = '';
  const jobs = getVisibleJobs();
  activeAssignedFilter = a; activeTechFilter = t;
  return jobs;
}
function personRow(kind, p){
  const active = kind === 'team' ? activeAssignedFilter === p.name : activeTechFilter === p.name;
  const phone = p.phone ? `<a class="tr-phone" href="${telLink(p.phone)}" onclick="event.stopPropagation()">${escHtml(p.phone)}</a>` : '';
  const isAdmin = CURRENT_USER && CURRENT_USER.role === 'admin';
  const extra = kind === 'tech' ? `
        ${p.specialty ? `<span class="tr-chip">${escHtml(p.specialty)}</span>` : ''}
        ${p.areas ? `<div class="tr-sub">&#128205; ${escHtml(p.areas)}</div>` : ''}
        ${p.notes ? `<div class="tr-notes">${escHtml(p.notes)}</div>` : ''}` : '';
  return `
    <div class="team-row ${active?'active':''}" onclick="pickPerson('${kind}','${escHtml(p.name).replace(/'/g,"\\'")}')">
      <div style="min-width:0;flex:1;">
        <div class="tr-name">${escHtml(p.name)}</div>
        ${phone}${extra}
      </div>
      ${(kind === 'tech' && isAdmin) ? `<button class="tr-edit" onclick="event.stopPropagation();openTechForm('${p.id}')" aria-label="Edit technician">&#9998;</button>` : ''}
      <div class="tr-count">${countFor(kind, p.name)}</div>
    </div>`;
}
let sheetMode = 'team';
function sheetMatch(kind, p, q){
  if(!q) return true;
  const fields = kind === 'tech' ? [p.name, p.phone, p.specialty, p.areas, p.notes] : [p.name, p.phone];
  return fields.some(v => (v || '').toLowerCase().includes(q));
}
function renderSheetList(){
  const mode = sheetMode;
  const q = ((document.getElementById('sheet-search') || {}).value || '').toLowerCase().trim();
  const list = document.getElementById('team-list');
  const isAdmin = CURRENT_USER && CURRENT_USER.role === 'admin';
  const byName = (a, b) => (a.name || '').localeCompare(b.name || '');
  const teams = teamMembers.filter(t => sheetMatch('team', t, q)).sort(byName);
  const techs = technicians.filter(t => sheetMatch('tech', t, q)).sort(byName);
  let html = '';
  if(mode === 'filter'){
    document.getElementById('sheet-title').textContent = 'Filter';
    html += `<div class="sheet-section">Team member</div>`;
    html += `<div class="team-row-all" onclick="pickPerson('team','')">Everyone (${getVisibleJobsIgnoringFilters().length})</div>`;
    html += teams.map(t => personRow('team', t)).join('');
    html += `<div class="sheet-section">Technician</div>`;
    html += `<div class="team-row-all" onclick="pickPerson('tech','')">All technicians</div>`;
    html += techs.map(t => personRow('tech', t)).join('');
    if(activeAssignedFilter || activeTechFilter) html += `<button class="clear-filters" onclick="clearFilters()">Clear filters</button>`;
  } else if(mode === 'tech'){
    document.getElementById('sheet-title').textContent = 'Technicians';
    html += `<div class="team-row-all" onclick="pickPerson('tech','')">All technicians</div>`;
    html += techs.map(t => personRow('tech', t)).join('');
    if(!techs.length) html += `<div class="empty-state">${q ? 'No technicians match "' + escHtml(q) + '"' : 'No technicians added yet'}</div>`;
    if(isAdmin) html += `<button class="clear-filters" onclick="openTechForm('')">+ Add technician</button>`;
  } else {
    document.getElementById('sheet-title').textContent = 'Team';
    html += `<div class="team-row-all" onclick="pickPerson('team','')">Everyone (${getVisibleJobsIgnoringFilters().length})</div>`;
    html += teams.map(t => personRow('team', t)).join('');
    if(!teams.length) html += `<div class="empty-state">${q ? 'No team members match "' + escHtml(q) + '"' : 'No team members added yet'}</div>`;
  }
  list.innerHTML = html;
}
function openTeamSheet(mode){
  sheetMode = mode || 'team';
  const s = document.getElementById('sheet-search'); if(s) s.value = '';
  renderSheetList();
  document.getElementById('team-sheet').classList.add('open');
  document.getElementById('team-backdrop').classList.add('show');
}
function openFilterSheet(){ openTeamSheet('filter'); }
function closeTeamSheet(){
  document.getElementById('team-sheet').classList.remove('open');
  document.getElementById('team-backdrop').classList.remove('show');
}
function pickPerson(kind, name){
  if(kind === 'team') activeAssignedFilter = name; else activeTechFilter = name;
  closeTeamSheet();
  applyFilters();
}
function clearFilters(){
  activeAssignedFilter = ''; activeTechFilter = '';
  closeTeamSheet();
  applyFilters();
}

/* ---- extra tenants (the "+ Add tenant" rows) ---- */
function extraTenantRowHtml(name, phone){
  return '<div class="extra-tenant-row"><div class="info-field"><label>Tenant</label><input class="field-input et-name" placeholder="Tenant name" value="' + escHtml(name || '') + '"></div>'
    + '<div class="info-field"><label>Tenant Phone</label><div style="display:flex;gap:6px;"><input class="field-input et-phone" placeholder="Tenant phone" value="' + escHtml(phone || '') + '"><button type="button" class="et-remove" onclick="this.closest(\'.extra-tenant-row\').remove()">&times;</button></div></div></div>';
}
function addExtraTenantRow(boxId){
  const box = document.getElementById(boxId); if(!box) return;
  box.insertAdjacentHTML('beforeend', extraTenantRowHtml('', ''));
  const r = box.querySelectorAll('.et-name'); if(r.length) r[r.length - 1].focus();
}
function readExtraTenants(boxId){
  const box = document.getElementById(boxId); if(!box) return [];
  return [...box.querySelectorAll('.extra-tenant-row')].map(r => ({
    name: r.querySelector('.et-name').value.trim(),
    phone: r.querySelector('.et-phone').value.trim() || null
  })).filter(t => t.name || t.phone);
}

/* ===== NEW JOB ===== */

function openNewJobScreen(){
  ['nj-title','nj-address','nj-ticket-id','nj-tenant','nj-tenant-phone','nj-description','nj-category'].forEach(id => {
    document.getElementById(id).value = '';
  });
  document.getElementById('nj-extra-tenants').innerHTML = '';
  document.getElementById('nj-status').value = 'active';
  document.getElementById('nj-quote-needed').checked = false;
  document.getElementById('newjob-screen').classList.add('open');
}
function closeNewJobScreen(){
  document.getElementById('newjob-screen').classList.remove('open');
}
async function nextRef(prefix){
  // ask the database (archived jobs included) so a number is never reused
  const { data } = await sb.from('jobs').select('ref').like('ref', prefix + '-%');
  let max = 0;
  (data || []).forEach(r => {
    const m = (r.ref || '').match(new RegExp('^' + prefix + '-(\\d+)$'));
    if(m) max = Math.max(max, parseInt(m[1], 10));
  });
  return prefix + '-' + String(max + 1).padStart(3, '0');
}

async function submitNewJob(){
  const title = document.getElementById('nj-title').value.trim();
  const address = document.getElementById('nj-address').value.trim();
  if(!title || !address){ showToast('Please enter at least a title and address'); return; }

  const newJob = {
    title, address,
    external_job_id: document.getElementById('nj-ticket-id').value.trim() || null,
    tenant: document.getElementById('nj-tenant').value.trim() || 'Not provided',
    tenant_phone: document.getElementById('nj-tenant-phone').value.trim() || null,
    extra_tenants: readExtraTenants('nj-extra-tenants'),
    description: document.getElementById('nj-description').value.trim() || null,
    status: document.getElementById('nj-status').value,
    priority: 'normal',
    category: document.getElementById('nj-category').value.trim() || null,
    quote_needed: document.getElementById('nj-quote-needed').checked,
    created: new Date().toISOString().split('T')[0]
  };

  newJob.ref = await nextRef(newJob.quote_needed ? 'QUO' : 'JOB');
  let { error } = await sb.from('jobs').insert([newJob]);
  if(error && error.code === '23505'){
    // someone else took that number a moment ago: take the next one
    newJob.ref = await nextRef(newJob.quote_needed ? 'QUO' : 'JOB');
    ({ error } = await sb.from('jobs').insert([newJob]));
  }
  if(error){ showToast('Failed to create job: ' + error.message); return; }

  closeNewJobScreen();
  showToast('Job created');
  await fetchAllJobs();
}

/* ===== TABS + PAGER ===== */

function renderTabs(){
  const visible = getVisibleJobs();
  const bar = document.getElementById('tab-bar');
  bar.innerHTML = COLUMNS.map((col, i) => {
    const count = visible.filter(col.filter).length;
    return `<button class="tab-pill ${i===activeTabIndex?'active':''}" data-idx="${i}" onclick="goToTab(${i})">${col.title} <span class="count">${count}</span></button>`;
  }).join('');
}

function goToTab(i){
  activeTabIndex = i;
  const pager = document.getElementById('pager');
  pager.scrollTo({ left: i * pager.clientWidth, behavior: 'smooth' });
  renderTabs();
}

function quotedAgeTag(dateStr){
  const d = daysSince(dateStr);
  let cls = 'qa-ok', txt = d === 0 ? 'quoted today' : 'quoted ' + d + 'd ago';
  if(d >= 14){ cls = 'qa-chase'; txt += ' - chase?'; }
  else if(d >= 7){ cls = 'qa-follow'; txt += ' - follow up?'; }
  return `<div class="job-tag ${cls}">${txt}</div>`;
}

function renderPager(){
  const visible = getVisibleJobs();
  const pager = document.getElementById('pager');
  const todayStr = todayDateStr();
  pager.innerHTML = COLUMNS.map((col, idx) => {
    const jobs = visible.filter(col.filter);
    // every column: newest on top. Quotes: still-to-quote first. Today/Booked: by appointment.
    jobs.sort((a, b) => {
      if(col.key === 'quote_needed' && !!a.quoted !== !!b.quoted) return a.quoted ? 1 : -1;
      return newestFirst(a, b);
    });
    const isMissed = j => col.key === 'awaiting_completion' && j.scheduled_at && ukDate(j.scheduled_at) < todayStr;
    if(col.key === 'appointments_today'){
      jobs.sort((a, b) => apptSortKey(a).localeCompare(apptSortKey(b)));
    } else if(col.key === 'awaiting_completion'){
      const missedJobs = jobs.filter(isMissed).sort((a, b) => apptSortKey(a).localeCompare(apptSortKey(b)));
      const restJobs = jobs.filter(j => !isMissed(j)).sort((a, b) => apptSortKey(a).localeCompare(apptSortKey(b)));
      jobs.splice(0, jobs.length, ...missedJobs, ...restJobs);
    }
    let missedDone = false, upcomingDone = false, quotedDone = false;
    const cards = jobs.map(j => {
      let badge;
      if(col.key === 'completed_invoiced' || (col.key === 'quote_needed' && j.quoted)){
        badge = `<div class="badge green">&#10003;</div>`;
      } else if(col.key === 'appointments_today' && j.scheduled_at){
        badge = `<div class="badge date">${ukTime(j.scheduled_at) || 'Today'}</div>`;
      } else if(col.key === 'awaiting_completion' && j.scheduled_at){
        badge = `<div class="badge ${isMissed(j) ? 'red' : 'date'}">${formatShortDate(j.scheduled_at)}${ukTime(j.scheduled_at) ? '<br>' + ukTime(j.scheduled_at) : ''}</div>`;
      } else {
        const d = daysSince(j.created_at || j.created);
        badge = `<div class="badge ${badgeColor(d)}">${d}</div>`;
      }
      let divider = '';
      if(col.key === 'awaiting_completion'){
        if(isMissed(j) && !missedDone){ missedDone = true; divider = `<div class="list-divider red">Missed - needs a new date</div>`; }
        else if(!isMissed(j) && missedDone && !upcomingDone){ upcomingDone = true; divider = `<div class="list-divider">Booked</div>`; }
      }
      if(col.key === 'quote_needed' && j.quoted && !quotedDone){ quotedDone = true; divider = `<div class="list-divider green">Quoted</div>`; }
      let tag = '';
      if(col.key === 'quote_needed' && j.quoted && QUOTE_DATES[j.id]) tag = quotedAgeTag(QUOTE_DATES[j.id]);
      if(col.key === 'awaiting_start' && daysSince(j.created_at || j.created) >= 2) tag = `<div class="job-tag qa-follow">${daysSince(j.created_at || j.created)}d with no date - update the agent?</div>`;
      return `${divider}
        <div class="job-card${isMissed(j) ? ' missed' : ''}" onclick="openDetail('${j.id}','${col.key}')">
          <div class="job-main">
            <div class="job-ref">${escHtml(j.ref)}${col.key === 'awaiting_start' ? newTagHtml(j) : ''}</div>
            <div class="job-title">${escHtml(j.title || 'Untitled')}</div>
            <div class="job-address">${escHtml(j.address || '')}</div>
            ${tag}
          </div>
          ${badge}
        </div>`;
    }).join('') || `<div class="empty-state">No jobs here</div>`;
    return `<div class="page" data-idx="${idx}" ontouchstart="onPageTouchStart(event)" ontouchmove="onPageTouchMove(event)" ontouchend="onPageTouchEnd(event)">${cards}</div>`;
  }).join('');
  pager.onscroll = onPagerScroll;
  pager.scrollLeft = activeTabIndex * pager.clientWidth;
}

let pagerScrollTimer = null;
function onPagerScroll(){
  clearTimeout(pagerScrollTimer);
  pagerScrollTimer = setTimeout(() => {
    const pager = document.getElementById('pager');
    const idx = Math.round(pager.scrollLeft / pager.clientWidth);
    if(idx !== activeTabIndex){ activeTabIndex = idx; renderTabs(); }
  }, 80);
}

let searchDebounce = null;
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('search-input').addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => { renderTabs(); renderPager(); }, 200);
  });
});

/* ===== PULL TO REFRESH =====
   Lives alongside the horizontally-swiping pager, so every gesture must be
   axis-locked: a diagonal thumb movement must not let a stray vertical delta
   trigger (or leave stuck) the pull indicator while the pager is actually
   being swiped sideways. State is always reset on touchstart/touchend so a
   gesture that bails out early (e.g. scrollTop was > 0, or the axis turned
   out to be horizontal) never leaves the indicator showing. */

let pullStartX = null, pullStartY = null, pullActive = null, pullAxisLocked = false, isRefreshing = false;

function resetPullIndicator(){
  document.getElementById('pull-indicator').classList.remove('show');
}

function onPageTouchStart(e){
  resetPullIndicator();
  pullAxisLocked = false;
  const page = e.currentTarget;
  const t = e.touches[0];
  pullStartX = t.clientX;
  pullStartY = t.clientY;
  pullActive = (page.scrollTop <= 0) && !isRefreshing;
}
function onPageTouchMove(e){
  if(!pullActive || isRefreshing) return;
  const t = e.touches[0];
  const dx = t.clientX - pullStartX;
  const dy = t.clientY - pullStartY;

  if(!pullAxisLocked){
    // Wait until the gesture is clearly one direction or the other before acting.
    if(Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
    pullAxisLocked = true;
    if(Math.abs(dx) >= Math.abs(dy)){
      // Horizontal swipe - this is the pager's gesture, not ours. Stand down.
      pullActive = false;
      resetPullIndicator();
      return;
    }
  }

  const ind = document.getElementById('pull-indicator');
  ind.classList.toggle('show', dy > 30);
}
async function onPageTouchEnd(e){
  const ind = document.getElementById('pull-indicator');
  if(!pullActive || isRefreshing){ pullActive = false; resetPullIndicator(); return; }

  const dy = (e.changedTouches[0].clientY - pullStartY);
  pullActive = false;

  if(pullAxisLocked && dy > 70){
    isRefreshing = true;
    ind.classList.add('show');
    ind.textContent = 'Refreshing...';
    try {
      await fetchAllJobs();
    } finally {
      isRefreshing = false;
      resetPullIndicator();
    }
  } else {
    resetPullIndicator();
  }
}

/* ===== DETAIL SCREEN ===== */

function telLink(num){ return num ? `tel:${num.replace(/\s+/g,'')}` : null; }

function openDetail(jobId, columnKey){
  const j = JOBS.find(x => x.id === jobId);
  if(!j) return;
  currentDetailId = jobId;
  EMAIL_LINK = undefined;
  if(columnKey === 'desk'){ const c = COLUMNS.find(c => c.filter(j)); columnKey = c ? c.key : null; }
  detailOpenedFromColumn = columnKey;
  editMode = false;

  document.getElementById('d-ref').textContent = j.ref;
  document.getElementById('d-title').textContent = j.title || 'Untitled Job';
  document.getElementById('d-edit-btn').style.display = '';
  document.getElementById('d-save-btn').style.display = 'none';
  document.getElementById('d-cancel-btn').style.display = 'none';

  renderInfoView(j, columnKey);
  switchDetailTab('info');
  loadComments(jobId);
  document.getElementById('detail-screen').classList.add('open');
  loadEmailLink(jobId);
}

function renderInfoView(j, columnKey){
  const tenantCall = telLink(j.tenant_phone);
  const techCall = telLink(j.tech_phone);
  const isAdmin = CURRENT_USER.role === 'admin';

  let actionBoxHtml = '';
  if(j.quote_needed){
    if(!j.quoted){
      actionBoxHtml += `<div class="action-box purple"><p>Quote needed - have you sent it yet?</p><button style="background:#7c3aed;" onclick="markQuoted()">Mark as Quoted</button></div>`;
    } else {
      actionBoxHtml += `<div class="action-box amber"><p>This is marked as quoted. Marked by mistake?</p><button style="background:#d97706;" onclick="unmarkQuoted()">Mark as Not Quoted</button></div>`;
    }
    actionBoxHtml += `<div class="action-box teal"><p>Has the client approved this quote?</p><button style="background:#059669;" onclick="markQuoteApproved()">Quote Approved - Make it a Job</button></div>`;
  } else {
    const inAwaitingCompletion = (columnKey === 'awaiting_completion' || columnKey === 'appointments_today');
    if(inAwaitingCompletion){
      actionBoxHtml += `<div class="action-box"><p>Job finished on site, but no invoice sent yet?</p><button style="background:var(--green);" onclick="markCompletedAwaitingInvoice()">Mark Completed - Awaiting Invoice</button></div>`;
    }
    if(isAdmin && columnKey === 'awaiting_invoice'){
      actionBoxHtml += `<div class="action-box blue"><p>Completed - have you invoiced this yet?</p><button style="background:var(--accent);" onclick="markInvoiced()">Mark Invoiced</button></div>`;
    }
  }

  document.getElementById('panel-info').innerHTML = `
    <div class="call-row">
      <a class="call-btn ${tenantCall?'':'disabled'}" href="${tenantCall||'javascript:void(0)'}">&#128222; Tenant${j.tenant ? ' - '+escHtml(j.tenant) : ''}</a>
      ${(j.extra_tenants || []).filter(t => telLink(t.phone)).map(t => `<a class="call-btn" href="${telLink(t.phone)}">&#128222; Tenant${t.name ? ' - '+escHtml(t.name) : ''}</a>`).join('')}
      <a class="call-btn ${techCall?'':'disabled'}" href="${techCall||'javascript:void(0)'}">&#128222; Tech${j.tech ? ' - '+escHtml(j.tech) : ''}</a>
    </div>
    ${actionBoxHtml}
    ${isAdmin ? `<button class="wr-open" onclick="openWorkReport()">&#128196; Work Report PDF</button>
    <button class="wr-open" style="background:#0f766e;" onclick="openQuoteLinks()">&#128279; Quote link</button>
    <div class="info-field"><label>Email thread (admin)</label><div class="val" id="email-link-box">Loading...</div></div>` : ''}
    <div class="info-field"><label>Status</label><div class="val"><span class="status-pill status-${j.status}">${escHtml(j.status)}</span></div></div>
    <div class="info-field"><label>Address</label><div class="val">${escHtml(j.address || '—')}</div></div>
    <div class="info-field"><label>Ticket ID</label><div class="val">${escHtml(j.external_job_id || '—')}</div></div>
    <div class="info-field"><label>Tenant</label><div class="val">${escHtml(j.tenant || '—')}${j.tenant_phone ? ' · '+escHtml(j.tenant_phone) : ''}${(j.extra_tenants || []).map(t => '<br>'+escHtml(t.name || '')+(t.phone ? ' · '+escHtml(t.phone) : '')).join('')}</div></div>
    <div class="info-field"><label>Description</label><div class="val">${escHtml(j.description || '—')}</div></div>
    <div class="info-field"><label>Photos &amp; Files <span id="pf-count"></span></label>
      <div id="pf-grid" class="pf-grid"><div class="pf-none">Loading...</div></div>
      <div class="pf-upload"><input type="file" id="pf-input" multiple accept="image/*,video/*,.pdf" style="display:none;" onchange="uploadJobFiles(event)">
        <button class="mini-btn primary" id="pf-upload-btn" onclick="document.getElementById('pf-input').click()">+ Add photos / files</button></div></div>
    <div class="info-field"><label>Received</label><div class="val">${j.created ? formatShortDate(j.created) : '—'}</div></div>
    <div class="info-field"><label>Appointment</label><div class="val">${formatApptFull(j.scheduled_at)}</div></div>
    <div class="info-field"><label>Technician</label><div class="val">${escHtml(j.tech || '—')}${j.tech_phone ? ' · '+escHtml(j.tech_phone) : ''}</div></div>
    <div class="info-field"><label>Assigned To</label><div class="val">${escHtml(teamLabel(j))}</div></div>
    <div class="info-field"><label>Category</label><div class="val">${escHtml(j.category || '—')}</div></div>
    ${isAdmin ? `
    <div class="info-field"><label>Budget</label><div class="val">${j.budget != null ? '£'+Number(j.budget).toFixed(2) : '—'}</div></div>
    <div class="info-field"><label>Cost to Us</label><div class="val">${j.cost_to_us != null ? '£'+Number(j.cost_to_us).toFixed(2) : '—'}</div></div>
    <div class="info-field"><label>Invoiced</label><div class="val">${j.invoiced ? 'Yes' : 'No'}</div></div>
    ` : ''}
    <div class="info-field"><label>Linked jobs</label><div id="linked-list"></div>
      ${isAdmin ? `<div class="mini-row" style="margin-top:8px;"><input class="field-input" id="link-job-input" placeholder="Link a job (e.g. JOB-120)"><button class="mini-btn primary" onclick="linkJobFromInput()">Link</button></div>` : ''}</div>
    ${can('can_delete_jobs') ? `<button id="delete-job-btn" style="width:100%;padding:12px;border-radius:9px;border:1px solid #fecaca;background:#fef2f2;color:var(--red);font-weight:700;margin-top:10px;" onclick="deleteJob()">Delete Job</button>` : ''}
  `;
  if(isAdmin && EMAIL_LINK !== undefined) renderEmailLink();
  loadJobFiles(j.id);
  renderLinkedJobs(j);
}

function renderInfoEdit(j){
  const isAdmin = CURRENT_USER.role === 'admin';
  const lockIdentity = !isAdmin; // title/address/ticket id/cost-to-us are locked for non-admins
  const canReassign = can('can_reassign_jobs');

  const assignedOptions = ['<option value="">Unassigned</option>'].concat(
    teamMembers.map(t => `<option value="${escHtml(t.name)}" ${j.assigned_to===t.name?'selected':''}>${escHtml(t.name)}</option>`)
  ).join('');

  document.getElementById('panel-info').innerHTML = `
    <div class="info-field"><label>Title</label><input class="field-input" id="d-title-input" value="${escHtml(j.title||'')}"></div>
    <div class="info-field"><label>Address</label><input class="field-input" id="d-address-input" value="${escHtml(j.address||'')}" ${lockIdentity?'readonly':''}></div>
    <div class="info-field"><label>Ticket ID</label><input class="field-input" id="d-ticket-id-input" value="${escHtml(j.external_job_id||'')}" ${lockIdentity?'readonly':''}></div>
    <div class="info-field"><label>Tenant</label><input class="field-input" id="d-tenant-input" value="${escHtml(j.tenant||'')}"></div>
    <div class="info-field"><label>Tenant Phone</label><input class="field-input" id="d-tenant-phone-input" value="${escHtml(j.tenant_phone||'')}"></div>
    <div id="d-extra-tenants">${(j.extra_tenants || []).map(t => extraTenantRowHtml(t.name, t.phone)).join('')}</div>
    <button type="button" class="add-tenant-btn" onclick="addExtraTenantRow('d-extra-tenants')">+ Add tenant</button>
    <div class="info-field"><label>Description</label><textarea class="field-input" id="d-desc-input" rows="4">${escHtml(j.description||'')}</textarea></div>
    <div class="info-field"><label>Status</label>
      <select class="field-input" id="d-status-input">
        ${['active','contacted','booked','completed','revisit','cancelled'].map(s => `<option value="${s}" ${j.status===s?'selected':''}>${s.charAt(0).toUpperCase()+s.slice(1)}</option>`).join('')}
      </select>
    </div>
    <div class="info-field"><label>Appointment Date</label><input class="field-input" type="date" id="d-scheduled-input" value="${j.scheduled_at ? ukDate(j.scheduled_at) : ''}"></div>
    <div class="info-field"><label>Appointment Time (UK, optional)</label><select class="field-input" id="d-scheduled-time-input">${timeOptsHtml(j.scheduled_at ? ukTime(j.scheduled_at) : '')}</select></div>
    <div class="info-field"><label>Technician</label><input class="field-input" id="d-tech-input" list="tech-names-list" value="${escHtml(j.tech||'')}" placeholder="Start typing a technician name..."></div>
    <div class="info-field"><label>Technician Phone</label><input class="field-input" id="d-tech-phone-input" value="${escHtml(j.tech_phone||'')}"></div>
    <div class="info-field" id="d-assigned-wrap">
      ${canReassign
        ? `<label>Assigned To (Team)</label><select class="field-input" id="d-assigned-input">${assignedOptions}</select>`
        : `<label>Assigned To (Team)</label><div class="val">${escHtml(j.assigned_to || 'Unassigned')}</div>`}
    </div>
    <div class="info-field" id="d-coassign-wrap"><label>Also working on this (shared job)</label><div id="d-coassign-list" style="display:flex;flex-wrap:wrap;gap:8px 16px;padding:6px 0;"></div></div>
    <div class="info-field"><label>Category</label><input class="field-input" id="d-category-input" value="${escHtml(j.category||'')}"></div>
    ${isAdmin ? `
    <div class="info-field"><label>Budget</label><input class="field-input" type="number" step="0.01" id="d-budget" value="${j.budget != null ? j.budget : ''}"></div>
    <div class="info-field"><label>Cost to Us</label><input class="field-input" type="number" step="0.01" id="d-cost" value="${j.cost_to_us != null ? j.cost_to_us : ''}"></div>
    <div class="info-field checkbox-field"><label><input type="checkbox" id="d-invoiced" ${j.invoiced?'checked':''}> Invoiced</label></div>
    ` : (lockIdentity ? `<input type="hidden" id="d-cost" value="${j.cost_to_us != null ? j.cost_to_us : ''}">` : '')}
  `;
  renderCoAssign(j);
}

function enterEditMode(){
  const j = JOBS.find(x => x.id === currentDetailId);
  if(!j) return;
  editMode = true;
  renderInfoEdit(j);
  document.getElementById('d-edit-btn').style.display = 'none';
  document.getElementById('d-save-btn').style.display = '';
  document.getElementById('d-cancel-btn').style.display = '';
}

function cancelEditMode(){
  const j = JOBS.find(x => x.id === currentDetailId);
  if(!j) return;
  editMode = false;
  renderInfoView(j, detailOpenedFromColumn);
  document.getElementById('d-edit-btn').style.display = '';
  document.getElementById('d-save-btn').style.display = 'none';
  document.getElementById('d-cancel-btn').style.display = 'none';
}

async function saveJobEdits(){
  if(!currentDetailId) return;
  const scheduledVal = document.getElementById('d-scheduled-input').value;
  const budgetEl = document.getElementById('d-budget');
  const costEl = document.getElementById('d-cost');
  const invoicedEl = document.getElementById('d-invoiced');

  const updates = {
    title: document.getElementById('d-title-input').value.trim() || 'Untitled Job',
    address: document.getElementById('d-address-input').value.trim(),
    external_job_id: document.getElementById('d-ticket-id-input').value.trim() || null,
    tenant: document.getElementById('d-tenant-input').value.trim() || null,
    tenant_phone: document.getElementById('d-tenant-phone-input').value.trim() || null,
    extra_tenants: readExtraTenants('d-extra-tenants'),
    description: document.getElementById('d-desc-input').value.trim() || null,
    status: document.getElementById('d-status-input').value,
    scheduled_at: ukToIso(scheduledVal, (document.getElementById('d-scheduled-time-input') || {}).value || ''),
    tech: document.getElementById('d-tech-input').value.trim() || null,
    tech_phone: document.getElementById('d-tech-phone-input').value.trim() || null,
    category: document.getElementById('d-category-input').value.trim() || null
  };
  if(budgetEl) updates.budget = budgetEl.value !== '' ? parseFloat(budgetEl.value) : 200;
  if(costEl) updates.cost_to_us = costEl.value !== '' ? parseFloat(costEl.value) : null;
  if(invoicedEl) updates.invoiced = invoicedEl.checked;

  const assignSel = document.getElementById('d-assigned-input');
  if(assignSel) updates.assigned_to = assignSel.value.trim() || null;

  const prevJob = JOBS.find(x => x.id === currentDetailId);
  const prevAssigned = prevJob ? (prevJob.assigned_to || '') : '';
  const { error } = await sb.from('jobs').update(updates).eq('id', currentDetailId);
  if(error){ showToast('Failed to save: ' + error.message); return; }
  if(updates.assigned_to && updates.assigned_to !== prevAssigned && prevJob) notifyAssigned(Object.assign({}, prevJob, updates), updates.assigned_to);
  await saveCoAssign(currentDetailId, updates.assigned_to !== undefined ? updates.assigned_to : (prevJob && prevJob.assigned_to));

  await autoAddTechnicianIfNew(updates.tech, updates.tech_phone);

  const j = JOBS.find(x => x.id === currentDetailId);
  if(j) Object.assign(j, updates);

  editMode = false;
  showToast('Saved');
  document.getElementById('d-title').textContent = updates.title;
  document.getElementById('d-edit-btn').style.display = '';
  document.getElementById('d-save-btn').style.display = 'none';
  document.getElementById('d-cancel-btn').style.display = 'none';
  renderInfoView(j, detailOpenedFromColumn);
  renderTabs();
  renderPager();
}

async function autoAddTechnicianIfNew(techName, techPhone){
  if(!techName) return;
  const alreadyExists = technicians.some(t => (t.name || '').trim().toLowerCase() === techName.trim().toLowerCase());
  if(alreadyExists) return;
  const { error } = await sb.from('technicians').insert([{ name: techName, phone: techPhone || null }]);
  if(error){ console.error('Failed to auto-add technician:', error.message); return; }
  await fetchTeamAndTechnicians();
}

async function deleteJob(){
  if(!currentDetailId) return;
  if(!can('can_delete_jobs')){ showToast('You do not have permission to delete jobs'); return; }
  if(!confirm('Delete this job? It will be archived, not permanently erased, and will disappear from the board.')) return;

  const { error } = await sb.from('jobs').update({ archived_at: new Date().toISOString() }).eq('id', currentDetailId);
  if(error){ showToast('Failed to delete: ' + error.message); return; }

  JOBS = JOBS.filter(j => j.id !== currentDetailId);
  closeDetail();
  renderTabs();
  renderPager();
}

function closeDetail(){
  document.getElementById('detail-screen').classList.remove('open');
  if(document.getElementById('desk-screen').classList.contains('open')) renderActionDesk();
  currentDetailId = null;
  editMode = false;
  pendingPhoto = null;
  renderPhotoPreview();
}

function switchDetailTab(tab){
  document.querySelectorAll('.detail-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.detail-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('panel-' + tab).classList.add('active');
  document.getElementById('comment-compose').style.display = tab === 'comments' ? 'flex' : 'none';
}

window.onBack = function(){
  if(document.getElementById('tech-form-screen').classList.contains('open')){ closeTechForm(); return 'false'; }
  if(document.getElementById('viewer-screen').classList.contains('open')){ closeViewer(); return 'false'; }
  if(document.getElementById('ql-pick-screen').classList.contains('open')){ qlClosePick(); return 'false'; }
  if(document.getElementById('ql-view-screen').classList.contains('open')){ qlViewClose(); return 'false'; }
  if(document.getElementById('ql-screen').classList.contains('open')){ closeQuoteLinks(); return 'false'; }
  if(document.getElementById('wr-preview-screen').classList.contains('open')){ closeWrPreview(); return 'false'; }
  if(document.getElementById('wr-screen').classList.contains('open')){ closeWorkReport(); return 'false'; }
  if(document.getElementById('newjob-screen').classList.contains('open')){
    closeNewJobScreen();
    return 'false';
  }
  if(document.getElementById('desk-screen').classList.contains('open') && !document.getElementById('detail-screen').classList.contains('open')){ closeActionDesk(); return 'false'; }
  if(document.getElementById('team-sheet').classList.contains('open')){
    closeTeamSheet();
    return 'false';
  }
  if(document.getElementById('detail-screen').classList.contains('open')){
    if(editMode){ cancelEditMode(); return 'false'; }
    closeDetail();
    return 'false';
  }
  if(document.getElementById('plan-screen').classList.contains('open') || document.getElementById('notif-screen').classList.contains('open') || document.getElementById('notes-screen').classList.contains('open')){ navBoard(); return 'false'; }
  return 'true';
};

/* ===== JOB ACTIONS ===== */

async function refreshAfterAction(updates){
  const j = JOBS.find(x => x.id === currentDetailId);
  if(j) Object.assign(j, updates);
  closeDetail();
  renderTabs();
  renderPager();
}

async function markCompletedAwaitingInvoice(){
  const { error } = await sb.from('jobs').update({ status: 'completed', invoiced: false }).eq('id', currentDetailId);
  if(error){ showToast('Failed: ' + error.message); return; }
  showToast('Marked completed');
  refreshAfterAction({ status: 'completed', invoiced: false });
}
async function markInvoiced(){
  const { error } = await sb.from('jobs').update({ invoiced: true }).eq('id', currentDetailId);
  if(error){ showToast('Failed: ' + error.message); return; }
  showToast('Marked invoiced');
  refreshAfterAction({ invoiced: true });
}
async function markQuoted(){
  const { error } = await sb.from('jobs').update({ quoted: true }).eq('id', currentDetailId);
  if(error){ showToast('Failed: ' + error.message); return; }
  showToast('Marked quoted');
  refreshAfterAction({ quoted: true });
}
async function unmarkQuoted(){
  const { error } = await sb.from('jobs').update({ quoted: false }).eq('id', currentDetailId);
  if(error){ showToast('Failed: ' + error.message); return; }
  showToast('Unmarked quoted');
  refreshAfterAction({ quoted: false });
}
async function markQuoteApproved(){
  const updates = { quote_needed: false, quoted: false, status: 'active', scheduled_at: null };
  const cur = JOBS.find(x => x.id === currentDetailId);
  if(cur && cur.quote_needed) updates.ref = await nextRef('JOB');   // approved quote becomes a real job number
  const { error } = await sb.from('jobs').update(updates).eq('id', currentDetailId);
  if(error){ showToast('Failed: ' + error.message); return; }
  showToast('Quote approved - now ' + (updates.ref || 'a job'));
  refreshAfterAction(updates);
}

/* ===== COMMENTS ===== */

let LAST_COMMENTS = [];
let REPLY_TO = null;
function replyToComment(id){
  const c = LAST_COMMENTS.find(x => x.id === id);
  if(!c) return;
  REPLY_TO = { id: c.id, author: c.author };
  const bar = document.getElementById('reply-bar');
  document.getElementById('reply-txt').textContent = 'Replying to ' + c.author + ': ' + String(c.message).slice(0, 50);
  bar.style.display = 'flex';
  const ta = document.getElementById('comment-input');
  const tag = '@' + String(c.author).trim() + ' ';
  if(ta.value.indexOf(tag) < 0) ta.value = tag + ta.value;
  ta.focus();
}
function clearReply(){ REPLY_TO = null; const b = document.getElementById('reply-bar'); if(b) b.style.display = 'none'; }

const CHAT_COLORS = [['#fde8e8','#b91c1c'],['#dcf5e7','#047857'],['#fef3c7','#92400e'],['#ede9fe','#6d28d9'],['#cffafe','#0e7490'],['#fce7f3','#be185d'],['#e0e7ff','#3730a3'],['#ffedd5','#c2410c']];
function chatColor(name){
  let h = 0; const n = String(name || '').trim().toLowerCase();
  for(let i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
  return CHAT_COLORS[h % CHAT_COLORS.length];
}
const CHAT_EMOJIS = ['\u{1F44D}','\u2705','\u2764\uFE0F','\u{1F602}'];
let LAST_REACTIONS = {};
let CHAT_LAST_JOB = null;
let PENDING_COMMENT_FOCUS = null;
function chatDayLabel(d){
  const a = new Date(d); a.setHours(0,0,0,0);
  const t = new Date(); t.setHours(0,0,0,0);
  const diff = Math.round((t - a) / 86400000);
  if(diff === 0) return 'Today';
  if(diff === 1) return 'Yesterday';
  return new Date(d).toLocaleDateString('en-GB', { timeZone: UK_TZ, weekday:'short', day:'numeric', month:'short' });
}
function toggleChatActions(id){
  const row = document.getElementById('comment-' + id);
  if(!row) return;
  const was = row.classList.contains('open');
  document.querySelectorAll('.chat-row.open').forEach(r => r.classList.remove('open'));
  if(!was) row.classList.add('open');
}
async function toggleReaction(commentId, emoji){
  if(!CURRENT_USER) return;
  const mine = (LAST_REACTIONS[commentId] || []).some(r => r.user_id === CURRENT_USER.id && r.emoji === emoji);
  let error;
  if(mine){
    ({ error } = await sb.from('comment_reactions').delete().eq('comment_id', commentId).eq('user_id', CURRENT_USER.id).eq('emoji', emoji));
  } else {
    ({ error } = await sb.from('comment_reactions').insert({ comment_id: commentId, user_id: CURRENT_USER.id, emoji }));
  }
  if(error){ showToast('Could not react: ' + error.message); return; }
  loadComments(currentDetailId);
}

async function loadComments(jobId, toBottom){
  const list = document.getElementById('comment-list');
  const { data, error } = await sb.from('board_comments').select('*').eq('job_id', jobId).order('created_at', { ascending: false });
  if(error){ list.innerHTML = '<div class="no-comments">Failed to load comments.</div>'; return; }
  if(!data || !data.length){ list.innerHTML = '<div class="no-comments">No comments yet.</div>'; return; }

  LAST_COMMENTS = data;
  const ids = data.map(c => c.id);
  const [{ data: attachData }, { data: reactData }] = await Promise.all([
    sb.from('comment_attachments').select('*').in('comment_id', ids),
    sb.from('comment_reactions').select('*').in('comment_id', ids)
  ]);
  const byComment = {};
  (attachData || []).forEach(a => { (byComment[a.comment_id] = byComment[a.comment_id] || []).push(a); });
  LAST_REACTIONS = {};
  (reactData || []).forEach(r => { (LAST_REACTIONS[r.comment_id] = LAST_REACTIONS[r.comment_id] || []).push(r); });

  const myName = CURRENT_USER ? String(CURRENT_USER.name || '').trim().toLowerCase() : '';
  let lastDay = '', prev = null;
  list.innerHTML = data.map(c => {
    const dt = new Date(c.created_at);
    const time = dt.toLocaleTimeString('en-GB', { timeZone: UK_TZ, hour:'2-digit', minute:'2-digit' });
    const dayKey = dt.toLocaleDateString('en-GB', { timeZone: UK_TZ });
    const newDay = dayKey !== lastDay;
    const dayHtml = newDay ? `<div class="chat-day">${escHtml(chatDayLabel(dt))}</div>` : '';
    lastDay = dayKey;
    let attachments = byComment[c.id] || [];
    if(c.file_url && !attachments.length) attachments = [{ file_url: c.file_url, file_name: c.file_name }];
    const photos = attachments.filter(a => /\.(jpe?g|png|webp|gif)$/i.test(a.file_name||'')).map(a =>
      `<img class="comment-photo" src="${escHtml(a.file_url)}" onclick="openViewer('${escHtml(a.file_url)}','${escHtml(a.file_name||'')}','image/jpeg')">`
    ).join('');
    const docs = attachments.filter(a => /\.pdf$/i.test(a.file_name||'')).map(a =>
      `<div class="comment-doc" onclick="openViewer('${escHtml(a.file_url)}','${escHtml(a.file_name||'')}','application/pdf')">&#128196; ${escHtml(a.file_name)} <span>tap to open</span></div>`
    ).join('');
    const canEdit = CURRENT_USER && (CURRENT_USER.role === 'admin' || c.author_user_id === CURRENT_USER.id);
    const isMe = CURRENT_USER && (c.author_user_id ? c.author_user_id === CURRENT_USER.id : String(c.author || '').trim().toLowerCase() === myName);
    const col = chatColor(c.author);
    const sameAuthor = prev && String(prev.author || '').trim().toLowerCase() === String(c.author || '').trim().toLowerCase();
    const cont = !newDay && sameAuthor && !c.reply_to && (dt - new Date(prev.created_at)) < 5 * 60000;
    prev = c;
    const initials = String(c.author || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
    const pc = c.reply_to ? data.find(x => x.id === c.reply_to) : null;
    const reacts = LAST_REACTIONS[c.id] || [];
    const chips = CHAT_EMOJIS.map(e => {
      const rs = reacts.filter(r => r.emoji === e);
      if(!rs.length) return '';
      const mine = CURRENT_USER && rs.some(r => r.user_id === CURRENT_USER.id);
      return `<button class="chat-react${mine ? ' mine' : ''}" onclick="toggleReaction('${c.id}','${e}')">${e} ${rs.length}</button>`;
    }).join('');
    const quick = CHAT_EMOJIS.map(e => `<button class="comment-edit-btn" onclick="toggleReaction('${c.id}','${e}')" aria-label="React">${e}</button>`).join('');
    const head = cont ? '' : `<div class="chat-head">${isMe ? '' : `<b>${escHtml(c.author)}</b>`}${time}</div>`;
    const avatar = isMe ? '' : `<div class="chat-av${cont ? ' ghost' : ''}" style="--cb:${col[0]};--cf:${col[1]}" aria-hidden="true">${escHtml(initials)}</div>`;
    return `${dayHtml}
      <div class="chat-row ${isMe ? 'me' : 'other'}${cont ? ' cont' : ''}" id="comment-${c.id}">
        ${avatar}
        <div class="chat-col">
          ${head}
          <div class="chat-bubble" onclick="toggleChatActions('${c.id}')">
            ${pc ? `<div class="chat-quote">&#8617; ${escHtml(pc.author)}: ${escHtml(String(pc.message).slice(0,80))}</div>` : ''}
            <div class="comment-text" id="comment-text-${c.id}">${mentionHtml(c.message)}</div>
            ${photos}${docs}
          </div>
          ${chips ? `<div class="chat-reacts">${chips}</div>` : ''}
          <div class="chat-actions">${quick}<button class="comment-edit-btn" onclick="replyToComment('${c.id}')" aria-label="Reply">&#8617;</button>${canEdit ? `<button class="comment-edit-btn" onclick="startEditComment('${c.id}')" aria-label="Edit comment">&#9998;</button>` : ''}</div>
        </div>
      </div>`;
  }).join('');
  CHAT_LAST_JOB = jobId;
  if(PENDING_COMMENT_FOCUS){
    const el = document.getElementById('comment-' + PENDING_COMMENT_FOCUS);
    PENDING_COMMENT_FOCUS = null;
    if(el){ setTimeout(() => { el.scrollIntoView({ block:'center', behavior:'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 2600); }, 80); }
  } else {
    const body = document.getElementById('detail-body'); if(body) body.scrollTop = 0;
  }
}

function startEditComment(id){
  const box = document.getElementById('comment-text-' + id);
  if(!box) return;
  const current = box.textContent;
  box.innerHTML = `<textarea id="comment-edit-${id}" class="field-input" rows="7"></textarea>
    <div class="edit-actions"><button class="save-btn" onclick="saveEditComment('${id}', this)">Save</button>
    <button class="cancel-btn" onclick="loadComments(currentDetailId)">Cancel</button></div>`;
  const ta = document.getElementById('comment-edit-' + id);
  ta.value = current; ta.focus();
}
async function saveEditComment(id, btn){
  const ta = document.getElementById('comment-edit-' + id);
  if(!ta) return;
  const message = ta.value.trim();
  if(!message){ showToast('A comment cannot be empty'); return; }
  if(btn){ btn.disabled = true; btn.textContent = 'Saving...'; }
  let q = sb.from('board_comments').update({ message }).eq('id', id);
  if(CURRENT_USER.role !== 'admin') q = q.eq('author_user_id', CURRENT_USER.id);
  const { data, error } = await q.select();
  if(error){ showToast('Failed to save: ' + error.message); if(btn){ btn.disabled = false; btn.textContent = 'Save'; } return; }
  if(!data || !data.length){ showToast('You can only edit your own comments'); }
  loadComments(currentDetailId);
}

function onPhotoChosen(e){
  const file = e.target.files[0];
  if(!file) return;
  pendingPhoto = file; e.target.value = '';
  renderPhotoPreview();
}

function renderPhotoPreview(){
  const wrap = document.getElementById('photo-preview');
  if(!pendingPhoto){ wrap.style.display = 'none'; wrap.innerHTML = ''; return; }
  const url = URL.createObjectURL(pendingPhoto);
  wrap.style.display = 'flex';
  wrap.innerHTML = (pendingPhoto.type||'').startsWith('image/') ? `<img src="${url}">` : `<div style="padding:10px 14px;font-weight:700;">&#128196; ${String(pendingPhoto.name||'file').replace(/</g,'&lt;')}</div>`;
}

async function postComment(){
  const input = document.getElementById('comment-input');
  const message = input.value.trim();
  if(!message && !pendingPhoto){ showToast('Write something or attach a photo'); return; }
  if(!currentDetailId) return;

  const author = CURRENT_USER.name;
  let uploaded = null;

  if(pendingPhoto){
    const fileName = `${Date.now()}_${pendingPhoto.name || 'photo.jpg'}`;
    const filePath = `${currentDetailId}/${fileName}`;
    const { error: upErr } = await sb.storage.from('job-files').upload(filePath, pendingPhoto);
    if(upErr){ showToast('Photo upload failed: ' + upErr.message); return; }
    const { data: urlData } = sb.storage.from('job-files').getPublicUrl(filePath);
    await sb.from('job_files').insert([{ job_id: currentDetailId, file_name: pendingPhoto.name || fileName, file_url: urlData.publicUrl, mime_type: pendingPhoto.type || null }]);
    uploaded = { file_url: urlData.publicUrl, file_name: pendingPhoto.name || fileName, mime_type: pendingPhoto.type || null };
  }

  const fullMessage = message || ((pendingPhoto.type||'').startsWith('image/') ? '[Photo attached]' : '[File attached]');
  const { data: newComment, error } = await sb.from('board_comments').insert([{
    job_id: currentDetailId, author, message: fullMessage, author_user_id: CURRENT_USER.id,
    reply_to: REPLY_TO ? REPLY_TO.id : null
  }]).select().single();
  if(error){ showToast('Failed to post: ' + error.message); return; }

  if(uploaded){
    await sb.from('comment_attachments').insert([{ comment_id: newComment.id, file_url: uploaded.file_url, file_name: uploaded.file_name, mime_type: uploaded.mime_type }]);
  }

  const now = new Date();
  await sb.from('notes').insert([{
    job_id: currentDetailId, note_date: now.toISOString().split('T')[0],
    note_time: now.toTimeString().split(' ')[0].slice(0,5), text: fullMessage, author
  }]);

  // mentions, replies and push are now created by the database as soon as the comment is saved
  clearReply();
  input.value = '';
  pendingPhoto = null;
  renderPhotoPreview();
  loadComments(currentDetailId, true);
}

/* ===== ACTION DESK (admin) =====
   Everything that needs a nudge, in one scrolling list. The normal tabs still show everything. */
function openActionDesk(){
  renderActionDesk();
  document.getElementById('desk-screen').classList.add('open');
}
function closeActionDesk(){ document.getElementById('desk-screen').classList.remove('open'); }

function renderActionDesk(){
  const el = document.getElementById('desk-body');
  const jobs = JOBS;
  const today = todayDateStr();
  const norm = a => (a || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const sev = (d, warn, bad) => d >= bad ? 'bad' : (d >= warn ? 'warn' : '');
  const byAgeDesc = (a, b) => b.days - a.days;
  const sections = [];

  const sent = jobs.filter(j => j.quote_needed && j.quoted && j.status !== 'cancelled')
    .map(j => ({ j, days: QUOTE_DATES[j.id] ? daysSince(QUOTE_DATES[j.id]) : daysSince(j.created_at) })).sort(byAgeDesc);
  sections.push({ title: 'Quotes sent, waiting on a reply', hint: 'chase after 7 days',
    rows: sent.map(x => ({ j: x.j, note: 'quoted ' + (x.days === 0 ? 'today' : x.days + 'd ago'), cls: sev(x.days, 7, 14) })) });

  const toQuote = jobs.filter(j => j.quote_needed && !j.quoted && j.status !== 'cancelled')
    .map(j => ({ j, days: daysSince(j.created_at) })).sort(byAgeDesc);
  sections.push({ title: 'Quotes still to send', hint: 'waiting since the request came in',
    rows: toQuote.map(x => ({ j: x.j, note: 'asked ' + (x.days === 0 ? 'today' : x.days + 'd ago'), cls: sev(x.days, 2, 5) })) });

  const missed = jobs.filter(j => !j.quote_needed && j.scheduled_at && ukDate(j.scheduled_at) < today && j.status !== 'completed' && j.status !== 'cancelled')
    .map(j => ({ j, days: daysSince(j.scheduled_at) })).sort(byAgeDesc);
  sections.push({ title: 'Missed appointments', hint: 'rebook or close off',
    rows: missed.map(x => ({ j: x.j, note: 'was ' + formatShortDate(x.j.scheduled_at) + (x.j.tech ? ' - ' + x.j.tech : ''), cls: 'bad' })) });

  const noDate = jobs.filter(j => !j.quote_needed && ['active','contacted'].includes(j.status) && !j.scheduled_at && daysSince(j.created_at) >= 2)
    .map(j => ({ j, days: daysSince(j.created_at) })).sort(byAgeDesc);
  sections.push({ title: 'No start date yet', hint: 'update the agent',
    rows: noDate.map(x => ({ j: x.j, note: x.days + 'd with no date', cls: sev(x.days, 3, 6) })) });

  const toInvoice = jobs.filter(j => !j.quote_needed && j.status === 'completed' && !j.invoiced)
    .map(j => ({ j, days: daysSince(j.date_completed || j.updated_at || j.created_at) })).sort(byAgeDesc);
  sections.push({ title: 'Completed, not invoiced', hint: 'oldest first',
    rows: toInvoice.map(x => ({ j: x.j, note: 'done ' + (x.days === 0 ? 'today' : x.days + 'd ago'), cls: sev(x.days, 3, 7) })) });

  const doneAt = {};
  jobs.filter(j => !j.quote_needed && j.status === 'completed').forEach(j => { const k = norm(j.address); if(k) (doneAt[k] = doneAt[k] || []).push(j); });
  const upsell = jobs.filter(j => j.quote_needed && j.status !== 'cancelled' && doneAt[norm(j.address)]);
  sections.push({ title: 'Upsell: open quotes where we already worked', hint: 'not yet approved',
    rows: upsell.map(j => ({ j, note: (j.quoted ? 'quoted' : 'not quoted yet') + ' - ' + doneAt[norm(j.address)].length + ' done', cls: '' })) });

  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  el.innerHTML = `<div class="desk-sub">${total} item${total === 1 ? '' : 's'} that need a nudge. The tabs still show everything.</div>` +
    sections.map(s => `
    <div class="desk-section">
      <h3>${escHtml(s.title)} <span class="desk-count">${s.rows.length}</span></h3>
      <div class="desk-hint">${escHtml(s.hint)}</div>
      ${s.rows.length ? s.rows.map(r => `
        <div class="desk-row" onclick="openDetail('${r.j.id}','desk')">
          <div class="desk-main"><div class="job-ref">${escHtml(r.j.ref)}</div><div class="job-title">${escHtml(r.j.title || 'Untitled')}</div><div class="job-address">${escHtml(r.j.address || '')}</div></div>
          <div class="desk-note ${r.cls}">${escHtml(r.note)}</div>
        </div>`).join('') : '<div class="desk-empty">Nothing here.</div>'}
    </div>`).join('');
}

/* ===== EMAIL THREAD LINK (admin only; stored in job_email_links) =====
   The phone app cannot open Gmail itself, so the link is copied for pasting into Gmail/Chrome. */
function copyText(txt){
  try {
    if(navigator.clipboard && navigator.clipboard.writeText){ return navigator.clipboard.writeText(txt).then(() => true).catch(() => legacyCopy(txt)); }
  } catch(e){}
  return Promise.resolve(legacyCopy(txt));
}
function legacyCopy(txt){
  try {
    const ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch(e){ return false; }
}

async function loadEmailLink(jobId){
  const box = document.getElementById('email-link-box');
  if(!box || !(CURRENT_USER && CURRENT_USER.role === 'admin')) return;
  const { data } = await sb.from('job_email_links').select('*').eq('job_id', jobId).maybeSingle();
  if(currentDetailId !== jobId) return;
  EMAIL_LINK = data || null;
  renderEmailLink();
}
function renderEmailLink(){
  const box = document.getElementById('email-link-box');
  if(!box) return;
  if(EMAIL_LINK){
    box.innerHTML = `<button class="mini-btn" onclick="copyEmailLink()">Copy Gmail link</button> <button class="mini-btn danger" onclick="removeEmailLink()">Remove</button>`;
  } else {
    box.innerHTML = `<div class="mini-row"><input class="field-input" id="email-link-input" placeholder="Paste Gmail link or thread id"><button class="mini-btn primary" onclick="saveEmailLink()">Save</button></div>`;
  }
}
async function copyEmailLink(){
  if(!EMAIL_LINK) return;
  const ok = await copyText(EMAIL_LINK.gmail_url);
  showToast(ok ? 'Link copied - paste it in Chrome or Gmail' : 'Could not copy the link');
}
async function saveEmailLink(){
  if(!currentDetailId) return;
  const raw = (document.getElementById('email-link-input').value || '').trim();
  if(!raw) return;
  const m = raw.match(/([0-9a-f]{16})(?![0-9a-f])/i);
  if(!m){ showToast('Could not find a Gmail thread id in that link'); return; }
  const threadId = m[1].toLowerCase();
  const url = 'https://mail.google.com/mail/?authuser=fixngoltd@gmail.com#all/' + threadId;
  const { error } = await sb.from('job_email_links').upsert({ job_id: currentDetailId, thread_id: threadId, gmail_url: url }, { onConflict: 'job_id' });
  if(error){ showToast('Failed to save link: ' + error.message); return; }
  EMAIL_LINK = { job_id: currentDetailId, thread_id: threadId, gmail_url: url };
  renderEmailLink();
}
async function removeEmailLink(){
  if(!currentDetailId || !confirm('Remove the email thread link from this job?')) return;
  const { error } = await sb.from('job_email_links').delete().eq('job_id', currentDetailId);
  if(error){ showToast('Failed to remove link: ' + error.message); return; }
  EMAIL_LINK = null; renderEmailLink();
}

/* ===== WORK REPORT PDF (admin) =====
   Same report maker as the desktop board. The PDF code and fonts are downloaded the first time
   it is needed (not at app start), so the rest of the app never depends on them. The PDF is
   attached to the job, since a phone WebView cannot save files directly. */
const WR_REMOTE_BASE = 'https://raw.githubusercontent.com/fixngoltd-rgb/ont/main/testing-fix-and-go-app/app/src/main/assets/www/wr/';
let WR_PHOTOS = [], WR_LAST_SAVED = '', WR_LOADING = null, WR_LAST_URL = '', WR_LABELS = {};

function loadWrLib(){
  if(window.WorkReport && window.WorkReport2 && window.jspdf) return Promise.resolve();
  if(WR_LOADING) return WR_LOADING;
  window.WR_BASE = window.WR_BASE_OVERRIDE || WR_REMOTE_BASE;
  const inject = async name => {
    const r = await fetch(window.WR_BASE + name);
    if(!r.ok) throw new Error('Could not download the report tools (' + r.status + ')');
    const s = document.createElement('script'); s.textContent = await r.text(); document.head.appendChild(s);
  };
  WR_LOADING = (async () => { await inject('jspdf.umd.min.js'); await inject('workreport.js'); await inject('workreport2.js'); })();
  WR_LOADING.catch(() => { WR_LOADING = null; });
  return WR_LOADING;
}

async function openWorkReport(){
  if(!currentDetailId || !(CURRENT_USER && CURRENT_USER.role === 'admin')) return;
  const j = JOBS.find(x => x.id === currentDetailId); if(!j) return;
  document.getElementById('wr-addr').textContent = (j.ref || '') + ' - ' + (j.address || '');
  const st = document.getElementById('wr-status'); st.textContent = ''; st.className = 'wr-status';
  document.getElementById('wr-screen').classList.add('open');
  document.getElementById('wr-link-row').style.display = 'none';
  const ta = document.getElementById('wr-text'); ta.value = '';
  const { data: saved } = await sb.from('job_work_reports').select('body').eq('job_id', j.id).maybeSingle();
  WR_LAST_SAVED = (saved && saved.body) || '';
  ta.value = WR_LAST_SAVED;
  const { data: files } = await sb.from('job_files').select('file_url,file_name,mime_type,uploaded_at').eq('job_id', j.id).order('uploaded_at', { ascending: true });
  const seen = new Set(); WR_PHOTOS = [];
  (files || []).filter(f => (f.mime_type || '').startsWith('image/') || (f.mime_type || '').startsWith('video/') || /\.(mp4|mov|webm)$/i.test(f.file_name || '')).forEach(f => {
    if(seen.has(f.file_url)) return; seen.add(f.file_url);
    WR_PHOTOS.push({ url: f.file_url, name: f.file_name, video: (f.mime_type || '').startsWith('video/') || /\.(mp4|mov|webm)$/i.test(f.file_name || ''), selected: true, _t: wrPhotoTime(f), _u: f.uploaded_at || '' });
  });
  // oldest first, newest last (capture time from the file name first, then upload time)
  WR_PHOTOS.sort((a, b) => (a._t - b._t) || String(a._u).localeCompare(String(b._u)));
  WR_PHOTOS.forEach((p, i) => { p._n = i + 1; });
  WR_LABELS = {};
  try {
    const { data: lb, error: le } = await sb.from('job_photo_labels').select('file_url,section,tag,caption').eq('job_id', j.id);
    if(!le) (lb || []).forEach(r => { WR_LABELS[r.file_url] = r; });
  } catch(e){}
  { const d = document.getElementById('wr-date'); if(d && !d.value) d.value = new Date().toLocaleDateString('en-CA', { timeZone: UK_TZ }); }
  renderWrPhotos();
}
function wrPhotoTime(f){
  const n = f.file_name || '';
  let m = n.match(/(\d{4})-(\d{2})-(\d{2}) at (\d{1,2})\.(\d{2})\.(\d{2})\s*([AP]M)?(?:\s*\((\d+)\))?/i);
  if(m){
    let h = parseInt(m[4], 10); const ap = (m[7] || '').toUpperCase();
    if(ap === 'PM' && h < 12) h += 12; if(ap === 'AM' && h === 12) h = 0;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], h, +m[5], +m[6]) + (m[8] ? parseInt(m[8], 10) : 0);
  }
  m = n.match(/(\d{4})-(\d{2})-(\d{2})[ _-]?(\d{2})(\d{2})(\d{2})/);
  if(m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  m = n.match(/(\d{4})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/);
  if(m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return f.uploaded_at ? Date.parse(f.uploaded_at) : 0;
}
function toggleAllWrPhotos(){
  const all = WR_PHOTOS.length && WR_PHOTOS.every(p => p.selected);
  if(all){ WR_PHOTOS.forEach(p => p.selected = false); }
  else {
    WR_PHOTOS.forEach(p => p.selected = true);
    WR_PHOTOS.sort((a, b) => ((a._t || 0) - (b._t || 0)) || String(a._u || '').localeCompare(String(b._u || '')));
  }
  renderWrPhotos();
}
async function saveWorkReportText(){
  if(!currentDetailId) return;
  const v = document.getElementById('wr-text').value;
  if(v === WR_LAST_SAVED || !v.trim()) return;
  const { error } = await sb.from('job_work_reports').upsert({ job_id: currentDetailId, body: v, updated_at: new Date().toISOString(), updated_by: CURRENT_USER ? CURRENT_USER.name : null });
  if(!error) WR_LAST_SAVED = v;
}
async function closeWorkReport(){ await saveWorkReportText(); document.getElementById('wr-screen').classList.remove('open'); }
function renderWrPhotos(){
  const g = document.getElementById('wr-photos');
  const order = WR_PHOTOS.filter(p => p.selected);
  const nLab = WR_PHOTOS.filter(p => WR_LABELS[p.url] && WR_LABELS[p.url].caption).length;
  document.getElementById('wr-photo-count').textContent = '(' + order.length + ' selected' + (nLab ? ', ' + nLab + ' labelled' : '') + ', in the order you tick them)';
  const allBtn = document.getElementById('wr-all-btn');
  if(allBtn){ allBtn.textContent = (WR_PHOTOS.length && order.length === WR_PHOTOS.length) ? 'Deselect all' : 'Select all'; allBtn.style.display = WR_PHOTOS.length ? '' : 'none'; }
  if(!WR_PHOTOS.length){ g.innerHTML = '<div class="empty-state" style="padding:16px;">No photos yet. Use Add photos.</div>'; return; }
  g.innerHTML = WR_PHOTOS.map((p, i) => {
    const n = p.selected ? order.indexOf(p) + 1 : 0;
    const lab = WR_LABELS[p.url] && WR_LABELS[p.url].caption ? ' ' + escHtml(WR_LABELS[p.url].caption) : '';
    return `<div class="wr-photo${p.selected ? ' on' : ''}" onclick="toggleWrPhoto(${i})">${p.video ? `<video src="${escHtml(p.url)}#t=0.5" preload="metadata" muted playsinline style="width:100%;height:100%;object-fit:cover;display:block;background:#0f172a;pointer-events:none;"></video><b style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:30px;height:30px;border-radius:50%;background:rgba(15,23,42,.7);color:#fff;font-size:14px;line-height:30px;text-align:center;border:2px solid #fff;">&#9654;</b>` : `<img src="${escHtml(p.url)}">`}${p.selected ? `<span>${n}</span>` : ''}<em class="wr-cap"><b>#${p._n || ''}</b>${lab}</em></div>`;
  }).join('');
}
async function addWrPhotos(e){
  const files = Array.from(e.target.files || []); e.target.value = '';
  if(!files.length || !currentDetailId) return;
  const jobId = currentDetailId, btn = document.getElementById('wr-add-btn'); let ok = 0;
  for(let i = 0; i < files.length; i++){
    const f = files[i];
    if(btn){ btn.disabled = true; btn.textContent = 'Uploading ' + (i + 1) + ' of ' + files.length + '...'; }
    const path = `${jobId}/${Date.now()}_${i}_${f.name}`;
    const { error: ue } = await sb.storage.from('job-files').upload(path, f);
    if(ue){ showToast('Upload failed: ' + ue.message); continue; }
    const url = sb.storage.from('job-files').getPublicUrl(path).data.publicUrl;
    const isVid = (f.type || '').startsWith('video/') || /\.(mp4|mov|webm)$/i.test(f.name || '');
    const isImg = (f.type || '').startsWith('image/') || isVid;
    const { error: de } = await sb.from('job_files').insert([{ job_id: jobId, file_name: f.name, file_url: url, mime_type: f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : isVid ? 'video/mp4' : 'image/jpeg') }]);
    if(de){ showToast('Saved the photo but not its record: ' + de.message); continue; }
    if(!isImg){ ok++; continue; }
    WR_PHOTOS.push({ url, name: f.name, video: isVid, selected: true, _n: WR_PHOTOS.reduce((m, q) => Math.max(m, q._n || 0), 0) + 1, _t: wrPhotoTime({ file_name: f.name, uploaded_at: new Date().toISOString() }), _u: new Date().toISOString() }); ok++; renderWrPhotos();
  }
  if(btn){ btn.disabled = false; btn.textContent = '+ Add photos / videos / PDFs'; }
  if(ok){ showToast(ok + ' file' + (ok > 1 ? 's' : '') + ' added to the job'); loadJobFiles(jobId); }
}
function toggleWrPhoto(i){
  const p = WR_PHOTOS[i]; p.selected = !p.selected;
  if(p.selected){ WR_PHOTOS.splice(i, 1); WR_PHOTOS.push(p); }
  renderWrPhotos();
}
let WR_BLOB = null, WR_BLOB_NAME = '';
/* Work report file name: "<ticket ID, or first words of the address> <what the job was> Work Report.pdf" */
function wrFileName(j){
  let what = String(j.title || '').split(/\s+[-–—]\s+|,|\(|:/)[0]
    .replace(/^\s*(quotation|quote)( needed)?\s*/i, '').replace(/\b(approved|follow-?up)\b/ig, '').replace(/&/g, ' ');
  what = what.split(/\s+/).filter(Boolean).slice(0, 3).join(' ');
  const t = String(j.external_job_id || '').trim();
  const lead = t || String(j.address || '').split(',')[0].trim() || j.ref;
  return [lead, what, 'Work Report'].filter(Boolean).join(' ').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim() + '.pdf';
}

/* A PDF cannot play video, so a video goes into the report as a still frame with a play button; tapping it opens the video. */
async function wrVideoPoster(url){
  const W = 1280, H = 720;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d'); g.fillStyle = '#0f172a'; g.fillRect(0, 0, W, H);
  try {
    const v = document.createElement('video'); v.crossOrigin = 'anonymous'; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('video load failed')); setTimeout(() => rej(new Error('video timeout')), 15000); });
    await new Promise(res => { v.onseeked = res; v.currentTime = Math.min(0.5, (v.duration || 1) / 2); setTimeout(res, 4000); });
    const vw = v.videoWidth || W, vh = v.videoHeight || H;
    cv.width = vw; cv.height = vh; g.drawImage(v, 0, 0, vw, vh);
  } catch(e){ /* keep the dark tile */ }
  const r = Math.min(cv.width, cv.height) * 0.11, cx = cv.width / 2, cy = cv.height / 2;
  g.fillStyle = 'rgba(15,23,42,0.68)'; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
  g.lineWidth = Math.max(3, r * 0.07); g.strokeStyle = 'rgba(255,255,255,0.95)'; g.stroke();
  g.fillStyle = '#fff'; g.beginPath(); g.moveTo(cx - r * 0.28, cy - r * 0.45); g.lineTo(cx - r * 0.28, cy + r * 0.45); g.lineTo(cx + r * 0.5, cy); g.closePath(); g.fill();
  const blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', 0.88));
  return URL.createObjectURL(blob);
}
async function buildWrBlob(){
  const j = JOBS.find(x => x.id === currentDetailId); if(!j) throw new Error('No job open');
  await saveWorkReportText();
  await loadWrLib();
  const text = document.getElementById('wr-text').value;
  {
    const dv = document.getElementById('wr-date').value;
    const date = dv ? new Date(dv + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
    const sel = WR_PHOTOS.filter(p => p.selected); const srcs = [];
    for(const p of sel) srcs.push(p.video ? await wrVideoPoster(p.url) : p.url);
    WR_BLOB = await window.WorkReport2.makePdf({ address: j.address, text, date, photos: sel.map((p, ix) => Object.assign({ url: srcs[ix], link: p.video ? p.url : undefined }, WR_LABELS[p.url] ? { section: WR_LABELS[p.url].section || undefined, tag: WR_LABELS[p.url].tag || undefined, caption: WR_LABELS[p.url].caption || undefined } : {})) });
  }
  WR_BLOB_NAME = wrFileName(j);
  return WR_BLOB;
}

/* In-app preview: a phone WebView cannot show a PDF, so each page is drawn as a picture (pdf.js). */
async function loadPdfJs(){
  if(window.pdfjsLib) return;
  const base = window.WR_BASE || WR_REMOTE_BASE;
  const get = async n => { const r = await fetch(base + n); if(!r.ok) throw new Error('Could not download the preview tools (' + r.status + ')'); return r.text(); };
  const lib = await get('pdf.min.js');
  const s = document.createElement('script'); s.textContent = lib; document.head.appendChild(s);
  const worker = await get('pdf.worker.min.js');
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([worker], { type: 'application/javascript' }));
}
async function previewWorkReport(){
  const st = document.getElementById('wr-status'); const btns = ['wr-preview-btn','wr-make-btn'].map(i => document.getElementById(i));
  btns.forEach(b => b.disabled = true); st.className = 'wr-status'; st.textContent = 'Building the preview...';
  try {
    const blob = await buildWrBlob();
    await loadPdfJs();
    const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    const holder = document.getElementById('wr-pages'); holder.innerHTML = '';
    const targetW = Math.min(window.innerWidth, 900) * Math.min(window.devicePixelRatio || 2, 2.5);
    for(let n = 1; n <= pdf.numPages; n++){
      const page = await pdf.getPage(n);
      const vp0 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: targetW / vp0.width });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      const img = document.createElement('img'); img.src = c.toDataURL('image/jpeg', 0.88); img.className = 'wr-page-img';
      holder.appendChild(img);
    }
    document.getElementById('wr-preview-screen').classList.add('open');
    st.textContent = '';
  } catch(e){ st.className = 'wr-status err'; st.textContent = e.message || String(e); }
  btns.forEach(b => b.disabled = false);
}
function closeWrPreview(){ document.getElementById('wr-preview-screen').classList.remove('open'); }

async function makeWorkReport(){
  const j = JOBS.find(x => x.id === currentDetailId); if(!j) return;
  const st = document.getElementById('wr-status'); const btns = ['wr-preview-btn','wr-make-btn','wr-attach-btn'].map(i => document.getElementById(i));
  btns.forEach(b => b && (b.disabled = true)); st.className = 'wr-status'; st.textContent = 'Building the PDF...';
  try {
    const blob = await buildWrBlob();
    const fname = WR_BLOB_NAME;
    const filePath = `${j.id}/${Date.now()}_${fname}`;
    const { error: upErr } = await sb.storage.from('job-files').upload(filePath, blob, { contentType: 'application/pdf' });
    if(upErr) throw new Error('Upload failed: ' + upErr.message);
    const { data: urlData } = sb.storage.from('job-files').getPublicUrl(filePath);
    await sb.from('job_files').insert([{ job_id: j.id, file_name: fname, file_url: urlData.publicUrl, mime_type: 'application/pdf' }]);
    /* no board comment any more: the PDF is saved to the job's files only */
    WR_LAST_URL = urlData.publicUrl;
    closeWrPreview();
    document.getElementById('wr-link-row').style.display = '';
    st.className = 'wr-status ok'; st.textContent = 'Done - attached to the job as "' + fname + '".';
    loadComments(j.id);
  } catch(e){ st.className = 'wr-status err'; st.textContent = e.message || String(e); }
  btns.forEach(b => b && (b.disabled = false));
}
async function copyWrLink(){
  const ok = await copyText(WR_LAST_URL);
  showToast(ok ? 'PDF link copied' : 'Could not copy the link');
}

/* ===== THEME (light / dark, remembered) ===== */
function applyTheme(){
  let t = 'light';
  try { t = localStorage.getItem('fg-theme') || 'light'; } catch(e){}
  document.documentElement.setAttribute('data-theme', t);
  const lbl = document.getElementById('theme-label');
  if(lbl) lbl.textContent = t === 'dark' ? 'Light mode' : 'Dark mode';
}
function toggleTheme(){
  let t = 'light';
  try { t = localStorage.getItem('fg-theme') || 'light'; } catch(e){}
  t = t === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('fg-theme', t); } catch(e){}
  applyTheme();
}
applyTheme();

/* ===== UK CLOCK ===== */
function tickUkClock(){
  const el = document.getElementById('uk-clock'); if(!el) return;
  const now = new Date();
  const t = now.toLocaleTimeString('en-GB', { timeZone: UK_TZ, hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
  const d = now.toLocaleDateString('en-GB', { timeZone: UK_TZ, weekday: 'short', day: 'numeric', month: 'short' });
  el.innerHTML = `<b>${t}</b> <span>UK</span><br><small>${d}</small>`;
}
tickUkClock(); setInterval(tickUkClock, 15000);

/* ===== PHOTOS & FILES (on the job's Info page) ===== */
let JOB_FILES = [];
async function loadJobFiles(jobId){
  const grid = document.getElementById('pf-grid'); if(!grid) return;
  const { data, error } = await sb.from('job_files').select('*').eq('job_id', jobId).order('uploaded_at', { ascending: false });
  if(currentDetailId !== jobId) return;
  const g = document.getElementById('pf-grid'); if(!g) return;
  if(error){ g.innerHTML = '<div class="pf-none">Failed to load files.</div>'; return; }
  const all = data || [];
  const cnt = document.getElementById('pf-count'); if(cnt) cnt.textContent = all.length ? '(' + all.length + ')' : '';
  if(!all.length){ JOB_FILES = []; g.innerHTML = '<div class="pf-none">No files uploaded yet.</div>'; return; }
  const isAdmin = CURRENT_USER && CURRENT_USER.role === 'admin';
  const isImg = f => (f.mime_type || '').startsWith('image/'), isVid = f => (f.mime_type || '').startsWith('video/');
  const docs = all.filter(f => !isImg(f) && !isVid(f)), vids = all.filter(isVid);
  // photos oldest first, same order and numbers as the work report picker
  const imgs = all.filter(isImg).sort((a, b) => (wrPhotoTime(a) - wrPhotoTime(b)) || String(a.uploaded_at || '').localeCompare(String(b.uploaded_at || '')));
  JOB_FILES = docs.concat(imgs, vids);
  const idx = f => JOB_FILES.indexOf(f);
  const del = f => isAdmin ? `<button class="pf-del" onclick="event.stopPropagation();deleteJobFile('${f.id}')" aria-label="Delete">&times;</button>` : '';
  const head = (label, n) => `<div class="pf-head">${label}<span>${n}</span></div>`;
  const tile = (f, inner) => `<div class="pf-thumb" onclick="openViewerFile(${idx(f)})">${inner}<div class="pf-name">${escHtml(f.file_name || '')}</div>${del(f)}</div>`;
  let html = '';
  if(docs.length) html += head('Documents', docs.length) + docs.map(f => {
    const when = f.uploaded_at ? new Date(f.uploaded_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    return `<div class="pf-doc" onclick="openViewerFile(${idx(f)})"><span class="pf-doc-ic">${f.mime_type === 'application/pdf' ? '&#128196;' : '&#128206;'}</span><span class="pf-doc-n">${escHtml(f.file_name || '')}</span><span class="pf-doc-d">${when}</span>${isAdmin ? `<button class="pf-doc-x" onclick="event.stopPropagation();deleteJobFile('${f.id}')" aria-label="Delete">&times;</button>` : ''}</div>`;
  }).join('');
  if(imgs.length) html += head('Photos', imgs.length) + '<div class="pf-sub">' + imgs.map(f => tile(f, `<img src="${escHtml(f.file_url)}" loading="lazy">`)).join('') + '</div>';
  if(vids.length) html += head('Videos', vids.length) + '<div class="pf-sub">' + vids.map(f => tile(f, '<span class="pf-icon">&#127916;</span>')).join('') + '</div>';
  g.innerHTML = html;
}
function openViewerFile(i){ const f = JOB_FILES[i]; if(f) openViewer(f.file_url, f.file_name || '', f.mime_type || ''); }

async function uploadJobFiles(e){
  const files = Array.from(e.target.files || []); e.target.value = '';
  if(!files.length || !currentDetailId) return;
  const btn = document.getElementById('pf-upload-btn'); const jobId = currentDetailId;
  const allowed = ['jpg','jpeg','png','webp','gif','pdf','mp4','mov','webm'];
  let done = 0;
  for(const file of files){
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if(!allowed.includes(ext)){ showToast('Skipped ' + file.name + ' (type not allowed)'); continue; }
    if(btn){ btn.disabled = true; btn.textContent = 'Uploading ' + (done + 1) + ' of ' + files.length + '...'; }
    const filePath = `${jobId}/${Date.now()}_${file.name}`;
    const { error: upErr } = await sb.storage.from('job-files').upload(filePath, file);
    if(upErr){ showToast('Upload failed: ' + upErr.message); continue; }
    const { data: urlData } = sb.storage.from('job-files').getPublicUrl(filePath);
    const { error: dbErr } = await sb.from('job_files').insert([{ job_id: jobId, file_name: file.name, file_url: urlData.publicUrl, mime_type: file.type || null }]);
    if(dbErr){ showToast('Saved the file but not its record: ' + dbErr.message); continue; }
    done++;
  }
  if(btn){ btn.disabled = false; btn.textContent = '+ Add photos / files'; }
  if(done) showToast(done + ' file' + (done > 1 ? 's' : '') + ' added');
  loadJobFiles(jobId);
}
async function deleteJobFile(fileId){
  if(!confirm('Delete this file from the job?')) return;
  const { error } = await sb.from('job_files').delete().eq('id', fileId);
  if(error){ showToast('Failed to delete: ' + error.message); return; }
  loadJobFiles(currentDetailId);
}

/* ===== FILE VIEWER (photos with pinch-zoom, videos, PDFs drawn as pages) ===== */
let VW = { s: 1, x: 0, y: 0 };
function closeViewer(){
  const v = document.getElementById('viewer-screen'); v.classList.remove('open');
  const body = document.getElementById('viewer-body'); const vid = body.querySelector('video'); if(vid) vid.pause();
  body.innerHTML = '';
}
async function openViewer(url, name, mime){
  const v = document.getElementById('viewer-screen'); const body = document.getElementById('viewer-body');
  document.getElementById('viewer-title').textContent = name || '';
  body.innerHTML = ''; body.style.touchAction = ''; v.classList.add('open');
  const isPdf = mime === 'application/pdf' || /\.pdf$/i.test(name || '');
  const isVideo = (mime || '').startsWith('video/') || /\.(mp4|mov|webm)$/i.test(name || '');
  const isImage = (mime || '').startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(name || '');
  if(isImage){
    const img = document.createElement('img'); img.src = url; img.className = 'viewer-img'; img.draggable = false;
    body.style.touchAction = 'none'; body.appendChild(img); VW = { s: 1, x: 0, y: 0 }; attachPinch(body, img);
  } else if(isVideo){
    body.innerHTML = `<video src="${escHtml(url)}" controls playsinline autoplay class="viewer-video"></video>`;
  } else if(isPdf){
    body.innerHTML = '<div class="viewer-msg">Opening PDF...</div>';
    try {
      await loadPdfJs();
      const r = await fetch(url); if(!r.ok) throw new Error('Could not download the PDF (' + r.status + ')');
      const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(await r.arrayBuffer()) }).promise;
      const holder = document.createElement('div'); holder.className = 'viewer-pdf';
      const targetW = Math.min(window.innerWidth, 900) * Math.min(window.devicePixelRatio || 2, 2.5);
      for(let n = 1; n <= pdf.numPages; n++){
        const page = await pdf.getPage(n); const vp0 = page.getViewport({ scale: 1 }); const vp = page.getViewport({ scale: targetW / vp0.width });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        const im = document.createElement('img'); im.src = c.toDataURL('image/jpeg', 0.88); im.className = 'wr-page-img'; holder.appendChild(im);
      }
      if(!v.classList.contains('open')) return;
      body.innerHTML = ''; body.appendChild(holder);
    } catch(e){ body.innerHTML = `<div class="viewer-msg">${escHtml(e.message || 'Could not open this PDF')}<br><button class="mini-btn" onclick="copyViewerLink('${escHtml(url)}')">Copy link</button></div>`; }
  } else {
    body.innerHTML = `<div class="viewer-msg">This file type cannot be shown in the app.<br><button class="mini-btn" onclick="copyViewerLink('${escHtml(url)}')">Copy link</button></div>`;
  }
}
async function copyViewerLink(url){ showToast((await copyText(url)) ? 'Link copied' : 'Could not copy the link'); }

function attachPinch(box, img){
  const apply = () => { img.style.transform = `translate(${VW.x}px, ${VW.y}px) scale(${VW.s})`; };
  let t0 = null, lastTap = 0;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  box.ontouchstart = e => {
    if(e.touches.length === 2){ t0 = { d: dist(e.touches), s: VW.s }; }
    else if(e.touches.length === 1){
      t0 = { px: e.touches[0].clientX, py: e.touches[0].clientY, x: VW.x, y: VW.y };
      const now = Date.now();
      if(now - lastTap < 280){ VW = VW.s > 1 ? { s: 1, x: 0, y: 0 } : { s: 2.5, x: 0, y: 0 }; apply(); }
      lastTap = now;
    }
  };
  box.ontouchmove = e => {
    if(!t0) return;
    if(e.touches.length === 2 && t0.d){ VW.s = Math.min(6, Math.max(1, t0.s * dist(e.touches) / t0.d)); if(VW.s === 1){ VW.x = 0; VW.y = 0; } apply(); e.preventDefault(); }
    else if(e.touches.length === 1 && VW.s > 1 && t0.px !== undefined){ VW.x = t0.x + (e.touches[0].clientX - t0.px); VW.y = t0.y + (e.touches[0].clientY - t0.py); apply(); e.preventDefault(); }
  };
  box.ontouchend = () => { if(VW.s <= 1){ VW.s = 1; VW.x = 0; VW.y = 0; apply(); } };
}

/* ===== LINKED JOBS (same rules as the board) ===== */
function renderLinkedJobs(j){
  const listEl = document.getElementById('linked-list'); if(!listEl) return;
  const isAdmin = CURRENT_USER && CURRENT_USER.role === 'admin';
  const visibleToMe = job => isAdmin || isMyJob(job);
  const seen = new Set([j.id]); const links = [];
  const add = (job, rel, unlinkFrom) => { if(!job || seen.has(job.id) || !visibleToMe(job)) return; seen.add(job.id); links.push({ job, rel, unlinkFrom }); };
  const parent = j.parent_job_id ? JOBS.find(x => x.id === j.parent_job_id) : null;
  add(parent, 'Parent', j.id);
  JOBS.filter(x => x.parent_job_id === j.id).forEach(c => add(c, 'Follow-up', c.id));
  if(j.parent_job_id) JOBS.filter(x => x.parent_job_id === j.parent_job_id).forEach(s => add(s, 'Related', null));
  if(j.external_job_id) JOBS.filter(x => x.external_job_id && x.external_job_id === j.external_job_id).forEach(s => add(s, 'Same ticket', null));
  if(!links.length){ listEl.innerHTML = '<div class="pf-none">No linked jobs</div>'; return; }
  listEl.innerHTML = links.map(l => `
    <div class="link-item" onclick="openDetail('${l.job.id}')">
      <div class="link-main"><div class="link-rel">${escHtml(l.rel)}</div>
        <div class="job-title">${escHtml(l.job.title || 'Untitled Job')}</div>
        <div class="job-ref">${escHtml(l.job.ref)} &middot; ${escHtml(l.job.status)}</div></div>
      ${(isAdmin && l.unlinkFrom) ? `<button class="pf-del static" onclick="event.stopPropagation();unlinkJob('${l.unlinkFrom}')" aria-label="Unlink">&times;</button>` : ''}
    </div>`).join('');
}
async function linkJobFromInput(){
  const input = document.getElementById('link-job-input'); const raw = (input.value || '').trim().toUpperCase();
  if(!raw) return;
  const ref = /^\d+$/.test(raw) ? 'JOB-' + raw : raw;
  const j = JOBS.find(x => x.id === currentDetailId); const target = JOBS.find(x => (x.ref || '').toUpperCase() === ref);
  if(!j) return;
  if(!target){ showToast('No job found with reference ' + ref); return; }
  if(target.id === j.id){ showToast('A job cannot be linked to itself'); return; }
  let cursor = target, guard = 0;
  while(cursor && cursor.parent_job_id && guard++ < 50){
    if(cursor.parent_job_id === j.id){ showToast(target.ref + ' is already a follow-up of this job'); return; }
    cursor = JOBS.find(x => x.id === cursor.parent_job_id);
  }
  if(j.parent_job_id && j.parent_job_id !== target.id){
    const cur = JOBS.find(x => x.id === j.parent_job_id);
    if(!confirm('This job is already linked to ' + (cur ? cur.ref : 'another job') + '. Replace that link with ' + target.ref + '?')) return;
  }
  const { error } = await sb.from('jobs').update({ parent_job_id: target.id }).eq('id', j.id);
  if(error){ showToast('Failed to link: ' + error.message); return; }
  j.parent_job_id = target.id; input.value = ''; renderLinkedJobs(j);
}
async function unlinkJob(childId){
  const child = JOBS.find(x => x.id === childId); if(!child) return;
  if(!confirm('Remove the link on ' + child.ref + '?')) return;
  const { error } = await sb.from('jobs').update({ parent_job_id: null }).eq('id', childId);
  if(error){ showToast('Failed to unlink: ' + error.message); return; }
  child.parent_job_id = null;
  const j = JOBS.find(x => x.id === currentDetailId); if(j) renderLinkedJobs(j);
}

/* ===== TECHNICIAN ADD / EDIT (admin) ===== */
let editingTechId = null;
function openTechForm(id){
  const t = id ? technicians.find(x => x.id === id) : null;
  editingTechId = t ? t.id : null;
  document.getElementById('tf-title').textContent = t ? 'Edit Technician' : 'New Technician';
  document.getElementById('tf-name').value = (t && t.name) || '';
  document.getElementById('tf-phone').value = (t && t.phone) || '';
  document.getElementById('tf-specialty').value = (t && t.specialty) || '';
  document.getElementById('tf-areas').value = (t && t.areas) || '';
  document.getElementById('tf-notes').value = (t && t.notes) || '';
  document.getElementById('tf-remove').style.display = t ? '' : 'none';
  document.getElementById('tech-form-screen').classList.add('open');
}
function closeTechForm(){ document.getElementById('tech-form-screen').classList.remove('open'); editingTechId = null; }
async function saveTechForm(){
  const name = document.getElementById('tf-name').value.trim();
  if(!name){ showToast('Please enter a name'); return; }
  const row = { name,
    phone: document.getElementById('tf-phone').value.trim() || null,
    specialty: document.getElementById('tf-specialty').value.trim() || null,
    areas: document.getElementById('tf-areas').value.trim() || null,
    notes: document.getElementById('tf-notes').value.trim() || null };
  const q = editingTechId ? sb.from('technicians').update(row).eq('id', editingTechId) : sb.from('technicians').insert([row]);
  const { error } = await q;
  if(error){ showToast('Failed to save: ' + error.message); return; }
  closeTechForm(); showToast('Saved');
  await fetchTeamAndTechnicians(); renderSheetList();
}
async function removeTechForm(){
  if(!editingTechId || !confirm('Remove this technician from the list?')) return;
  const { error } = await sb.from('technicians').update({ archived_at: new Date().toISOString() }).eq('id', editingTechId);
  if(error){ showToast('Failed: ' + error.message); return; }
  closeTechForm(); showToast('Removed');
  await fetchTeamAndTechnicians(); renderSheetList();
}

/* ===== INIT ===== */
boot();


/* ===== PHONE UPDATE: alerts, @mentions, My day / Today, light phone layout =====
   Same Supabase tables as the desktop board (notifications, board_todos, user_directory). */
let NOTIFS = [], USER_DIR = [], TODOS = [], NOTIF_TIMER = null, TODAY_SHOW_DONE = false, LAST_JOBS_REFRESH = Date.now();
const isAdminUser = () => !!CURRENT_USER && CURRENT_USER.role === 'admin';
const canSeeJob = j => isAdminUser() || isMyJob(j);

async function loadUserDirectory(){
  const { data } = await sb.from('user_directory').select('id,name,role');
  USER_DIR = data || [];
}

function mentionHtml(msg){
  let h = escHtml(msg);
  const names = USER_DIR.map(u => (u.name || '').trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  names.forEach(n => {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    h = h.replace(new RegExp('@' + esc.replace(/ /g, ' '), 'gi'), m => '<span class="mention">' + m + '</span>');
  });
  return h;
}

/* ---- bottom navigation ---- */
function setNav(id){
  ['bn-board', 'bn-plan', 'bn-alerts'].forEach(x => document.getElementById(x).classList.toggle('active', x === id));
}
function closeTabViews(){
  try{ notesFlush(); }catch(e){}
  ['plan-screen', 'notif-screen', 'notes-screen'].forEach(id => document.getElementById(id).classList.remove('open'));
}
function navBoard(){ closeTabViews(); setNav('bn-board'); }
function navPlan(){
  closeTabViews();
  document.getElementById('plan-screen').classList.add('open');
  setNav('bn-plan');
  if(isAdminUser()) loadTodos().then(renderPlan); else renderPlan();
}

/* ===== PERSONAL NOTES (board_notes: one private row per user, admin can read all) ===== */
let NOTES_VIEW_ID = null, NOTES_TIMER = null, NOTES_DIRTY = false, NOTES_SAVING = false;
function notesStatus(t){ const el = document.getElementById('notes-status'); if(el) el.textContent = t; }
async function navNotes(){
  closeTabViews();
  document.getElementById('notes-screen').classList.add('open');
  setNav('');
  document.getElementById('nts-date').textContent = new Date().toLocaleDateString('en-GB', { timeZone: UK_TZ, weekday: 'long', day: 'numeric', month: 'long' });
  const sel = document.getElementById('notes-who');
  if(isAdminUser()){
    if(!USER_DIR.length) await loadUserDirectory();
    const users = USER_DIR.filter(u => u.id !== CURRENT_USER.id);
    sel.innerHTML = '<option value="' + CURRENT_USER.id + '">My notes</option>' + users.map(u => '<option value="' + u.id + '">' + escHtml(u.name || 'User') + ' (' + escHtml(u.role || '') + ')</option>').join('');
    sel.style.display = users.length ? '' : 'none';
  } else { sel.style.display = 'none'; }
  sel.value = CURRENT_USER.id;
  await notesPickUser(CURRENT_USER.id);
}
function notesSummary(){
  const jobs = JOBS.filter(j => canSeeJob(j) && j.status !== 'completed' && j.status !== 'cancelled');
  const today = todayDateStr(), d = j => j.scheduled_at ? ukDate(j.scheduled_at) : null;
  const n = [
    ['Today', jobs.filter(j => !j.quote_needed && d(j) === today).length],
    ['Coming up', jobs.filter(j => !j.quote_needed && d(j) && d(j) > today).length],
    ['Missed', jobs.filter(j => !j.quote_needed && d(j) && d(j) < today).length],
    ['Needs booking', jobs.filter(j => !j.quote_needed && !j.scheduled_at && ['active', 'contacted'].includes(j.status)).length],
    ['Prices to give', jobs.filter(j => j.quote_needed && !j.quoted).length]
  ];
  document.getElementById('nts-chips').innerHTML = n.map(x => '<span style="background:var(--card);border:1px solid var(--border);border-radius:999px;padding:5px 11px;font-size:0.8rem;font-weight:700;"><b style="color:#2563eb;margin-right:4px;">' + x[1] + '</b>' + x[0] + '</span>').join('');
  document.getElementById('nts-prog').textContent = jobs.length ? jobs.length + ' job' + (jobs.length === 1 ? '' : 's') + ' on your plate' : 'Nothing assigned to you right now';
}
async function notesPickUser(id){
  await notesFlush();
  const want = id || CURRENT_USER.id;
  NOTES_VIEW_ID = want;
  const own = want === CURRENT_USER.id;
  const pad = document.getElementById('notes-pad');
  notesSummary();
  pad.value = ''; pad.readOnly = true; notesStatus('Loading...');
  const { data, error } = await sb.from('board_notes').select('body,updated_at').eq('user_id', want).maybeSingle();
  if(NOTES_VIEW_ID !== want) return;
  if(error){ notesStatus('Could not load notes: ' + error.message); return; }
  pad.value = (data && data.body) || '';
  pad.readOnly = !own;
  notesStatus(own ? (data ? 'Saved' : 'Nothing saved yet') : 'Read only (you are viewing someone else\'s notes)');
}
function notesTyped(){
  if(NOTES_VIEW_ID !== CURRENT_USER.id) return;
  NOTES_DIRTY = true; notesStatus('Typing...');
  clearTimeout(NOTES_TIMER); NOTES_TIMER = setTimeout(notesFlush, 800);
}
async function notesFlush(){
  clearTimeout(NOTES_TIMER);
  if(!NOTES_DIRTY || NOTES_SAVING || !CURRENT_USER) return;
  const pad = document.getElementById('notes-pad'); if(!pad) return;
  NOTES_DIRTY = false; NOTES_SAVING = true; notesStatus('Saving...');
  const { error } = await sb.from('board_notes').upsert({ user_id: CURRENT_USER.id, body: pad.value, updated_at: new Date().toISOString() });
  NOTES_SAVING = false;
  if(error){ NOTES_DIRTY = true; notesStatus('Could not save: ' + error.message); return; }
  notesStatus(NOTES_DIRTY ? 'Typing...' : 'Saved');
  if(NOTES_DIRTY) NOTES_TIMER = setTimeout(notesFlush, 800);
}
document.addEventListener('visibilitychange', () => { if(document.hidden) notesFlush(); });

function navAlerts(){
  closeTabViews();
  document.getElementById('notif-screen').classList.add('open');
  setNav('bn-alerts');
  loadNotifs().then(renderNotifs);
  renderNotifs();
}
function setBadge(id, n){
  const el = document.getElementById(id);
  if(el){ el.textContent = n > 99 ? '99+' : n; el.style.display = n ? 'flex' : 'none'; }
}
function setAlertBadges(n){ setBadge('bell-badge', n); setBadge('bn-alerts-badge', n); }

/* ---- alerts ---- */
async function loadNotifs(quiet){
  if(!CURRENT_USER) return;
  const { data, error } = await sb.from('notifications').select('*')
    .eq('user_id', CURRENT_USER.id).order('created_at', { ascending: false }).limit(50);
  if(error) return;
  const oldIds = new Set(NOTIFS.map(n => n.id));
  const fresh = (data || []).filter(n => !n.read && !oldIds.has(n.id));
  NOTIFS = data || [];
  setAlertBadges(NOTIFS.filter(n => !n.read).length);
  if(quiet && fresh.length){
    showToast(fresh[0].title + (fresh.length > 1 ? ' (+' + (fresh.length - 1) + ' more)' : ''));
    try { if(navigator.vibrate) navigator.vibrate([120, 60, 120]); } catch(e){}
  }
  if(document.getElementById('notif-screen').classList.contains('open')) renderNotifs();
}
function timeAgo(iso){
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if(m < 1) return 'just now';
  if(m < 60) return m + ' min ago';
  const h = Math.floor(m / 60);
  if(h < 24) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
}
function renderNotifs(){
  const body = document.getElementById('notif-body');
  const unread = NOTIFS.filter(n => !n.read).length;
  document.getElementById('nt-sub').textContent = unread ? unread + ' unread' : 'All caught up';
  body.innerHTML = NOTIFS.length ? NOTIFS.map(n => `
    <div class="nt-item ${n.read ? '' : 'unread'}" onclick="openNotif('${n.id}')">
      <div class="nt-ico">${(n.kind === 'mention' || n.kind === 'comment') ? '&#128172;' : n.kind === 'reply' ? '&#8617;' : n.kind === 'quote' ? '&#128183;' : '&#128204;'}</div>
      <div class="nt-main"><div class="nt-t">${escHtml(n.title)}</div>${n.body ? `<div class="nt-b">${escHtml(n.body)}</div>` : ''}<div class="nt-when">${timeAgo(n.created_at)}</div></div>
    </div>`).join('') : '<div class="empty-state">Nothing yet. You will see a message here when a job is assigned to you or someone mentions you.</div>';
}
async function openNotif(id){
  const n = NOTIFS.find(x => x.id === id);
  if(!n) return;
  if(!n.read){
    n.read = true;
    setAlertBadges(NOTIFS.filter(x => !x.read).length);
    sb.from('notifications').update({ read: true }).eq('id', id).then(() => {});
    renderNotifs();
  }
  if(n.job_id && JOBS.find(j => j.id === n.job_id)){
    if(n.comment_id) PENDING_COMMENT_FOCUS = n.comment_id;
    openDetail(n.job_id, null);
    if(n.kind === 'mention' || n.kind === 'reply' || n.kind === 'comment') switchDetailTab('comments');
    if(n.kind === 'quote' && isAdminUser()) openQuoteLinks().then(() => { const r = QL && QL.reqs.filter(x => x.status === 'submitted').sort((x, y) => String(y.submitted_at).localeCompare(String(x.submitted_at)))[0]; if(r) qlView(r.id); });
  } else if(n.job_id){ showToast('That job is no longer on the board'); }
}
async function markAllNotifsRead(){
  if(!CURRENT_USER) return;
  await sb.from('notifications').update({ read: true }).eq('user_id', CURRENT_USER.id).eq('read', false);
  NOTIFS.forEach(n => n.read = true);
  setAlertBadges(0);
  renderNotifs();
}
async function createNotifications(rows){
  if(!rows.length || !CURRENT_USER) return;
  const { error } = await sb.from('notifications').insert(rows.map(r => Object.assign({ from_name: CURRENT_USER.name }, r)));
  if(error){ console.error('notify failed:', error.message); return; }
}
async function notifyAssigned(job, assigneeName){
  if(!job || !assigneeName) return;
  if(!USER_DIR.length) await loadUserDirectory();
  const want = assigneeName.trim().toLowerCase();
  const people = USER_DIR.filter(u => (u.name || '').trim().toLowerCase() === want && u.id !== CURRENT_USER.id);
  await createNotifications(people.map(u => ({
    user_id: u.id, kind: 'assigned', job_id: job.id,
    title: 'New job assigned: ' + (job.ref || ''),
    body: (job.title || '') + (job.address ? ' - ' + job.address : '')
  })));
}
async function notifyMentions(jobId, message, authorName){
  if(!message || message.indexOf('@') < 0) return;
  if(!USER_DIR.length) await loadUserDirectory();
  const low = message.toLowerCase();
  const job = JOBS.find(j => j.id === jobId);
  const people = USER_DIR.filter(u => u.id !== CURRENT_USER.id && low.indexOf('@' + (u.name || '').trim().toLowerCase()) >= 0);
  await createNotifications(people.map(u => ({
    user_id: u.id, kind: 'mention', job_id: jobId,
    title: (authorName || 'Someone') + ' mentioned you' + (job ? ' on ' + job.ref : ''),
    body: message.slice(0, 200)
  })));
}

/* ---- @mention picker in the comment box ---- */
let MENTION_MATCHES = [];
function mentionContext(ta){
  const upto = ta.value.slice(0, ta.selectionStart);
  const m = upto.match(/(^|\s)@([A-Za-z][A-Za-z ]{0,20})?$/);
  return m ? { start: upto.length - (m[2] ? m[2].length : 0) - 1, query: (m[2] || '').toLowerCase() } : null;
}
function hideMentionPop(){ document.getElementById('mention-pop').style.display = 'none'; }
function updateMentionPop(ta){
  const ctx = mentionContext(ta);
  if(!ctx){ hideMentionPop(); return; }
  const seen = new Set();
  MENTION_MATCHES = USER_DIR.filter(u => u.id !== (CURRENT_USER && CURRENT_USER.id))
    .map(u => (u.name || '').trim()).filter(n => { const k = n.toLowerCase(); if(!n || seen.has(k)) return false; seen.add(k); return k.startsWith(ctx.query); });
  if(!MENTION_MATCHES.length){ hideMentionPop(); return; }
  const pop = document.getElementById('mention-pop');
  const r = document.getElementById('comment-compose').getBoundingClientRect();
  pop.innerHTML = MENTION_MATCHES.map((n, i) => `<div onpointerdown="event.preventDefault();pickMention(${i})">@${escHtml(n)}</div>`).join('');
  pop.style.bottom = (window.innerHeight - r.top + 6) + 'px';
  pop.style.display = 'block';
}
function pickMention(i){
  const ta = document.getElementById('comment-input');
  const ctx = mentionContext(ta);
  if(!ctx || !MENTION_MATCHES[i]) return;
  const before = ta.value.slice(0, ctx.start), after = ta.value.slice(ta.selectionStart);
  const ins = '@' + MENTION_MATCHES[i] + ' ';
  ta.value = before + ins + after;
  ta.selectionStart = ta.selectionEnd = (before + ins).length;
  hideMentionPop();
  ta.focus();
}
document.addEventListener('DOMContentLoaded', () => {
  const ta = document.getElementById('comment-input');
  ta.addEventListener('input', () => updateMentionPop(ta));
  ta.addEventListener('blur', () => setTimeout(hideMentionPop, 200));
});

/* ---- Today (admin: tasks + what needs a nudge) / My day (everyone else) ---- */
async function loadTodos(){
  if(!isAdminUser()) return;
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data, error } = await sb.from('board_todos').select('*').or('done.eq.false,done_at.gte.' + since).order('created_at', { ascending: true });
  if(!error) TODOS = data || [];
}
const TD_ICON = { call: '&#128222;', email: '&#9993;&#65039;', quote: '&#128183;', visit: '&#128295;', invoice: '&#129534;', other: '&#128204;' };
function planRow(icon, j, title, sub, cls){
  return `<div class="pl-item ${cls}" onclick="openDetail('${j.id}', null)">
    <div class="pl-ico">${icon}</div>
    <div class="pl-main"><div class="pl-t"><span class="pl-ref">${escHtml(j.ref)}</span>${escHtml(title || 'Untitled')}</div><div class="pl-s">${escHtml(sub)}${j.address ? ' - ' + escHtml(j.address) : ''}</div></div>
  </div>`;
}
function todoRow(t){
  const j = t.job_ref ? JOBS.find(x => (x.ref || '').toUpperCase() === t.job_ref.toUpperCase()) : null;
  return `<div class="pl-item ${t.priority} ${t.done ? 'isdone' : ''}">
    <input type="checkbox" class="pl-chk" ${t.done ? 'checked' : ''} onchange="setTodoDone('${t.id}', this.checked)">
    <div class="pl-main" ${j ? `onclick="openDetail('${j.id}', null)"` : ''}><div class="pl-t">${t.job_ref ? `<span class="pl-ref">${escHtml(t.job_ref)}</span>` : ''}${escHtml(t.title)}</div>${t.note ? `<div class="pl-s">${escHtml(t.note)}</div>` : ''}</div>
    <button class="pl-x" onclick="deleteTodo('${t.id}')" aria-label="Remove">&times;</button>
  </div>`;
}
function adminAuto(){
  const jobs = JOBS.filter(canSeeJob), today = todayDateStr();
  const open = j => j.status !== 'completed' && j.status !== 'cancelled';
  const age = d => d === 0 ? 'today' : d + 'd ago';
  const byAge = (a, b) => b.days - a.days;
  const out = { urgent: [], today: [], chase: [], later: [] };
  jobs.filter(j => !j.quote_needed && j.scheduled_at && ukDate(j.scheduled_at) < today && open(j)).map(j => ({ j, days: daysSince(j.scheduled_at) })).sort(byAge)
    .forEach(x => out.urgent.push({ j: x.j, ico: '&#128197;', s: 'Missed appointment, was ' + ukDate(x.j.scheduled_at) + ' - rebook or close' }));
  jobs.filter(j => j.quote_needed && !j.quoted && open(j)).map(j => ({ j, days: daysSince(j.created_at) })).sort(byAge).filter(x => x.days >= 5)
    .forEach(x => out.urgent.push({ j: x.j, ico: '&#128183;', s: 'Price still owed, asked ' + age(x.days) }));
  jobs.filter(j => !j.quote_needed && j.scheduled_at && ukDate(j.scheduled_at) === today && open(j))
    .forEach(j => out.today.push({ j, ico: '&#128295;', s: 'Visit today' + (j.tech ? ' - ' + j.tech : '') }));
  jobs.filter(j => j.quote_needed && !j.quoted && open(j)).map(j => ({ j, days: daysSince(j.created_at) })).sort(byAge).filter(x => x.days < 5)
    .forEach(x => out.today.push({ j: x.j, ico: '&#128183;', s: 'Give a price, asked ' + age(x.days) }));
  jobs.filter(j => !j.quote_needed && j.status === 'completed' && !j.invoiced).map(j => ({ j, days: daysSince(j.date_completed || j.updated_at || j.created_at) })).sort(byAge)
    .forEach(x => out.today.push({ j: x.j, ico: '&#129534;', s: 'Raise invoice, done ' + age(x.days) }));
  jobs.filter(j => j.quote_needed && j.quoted && open(j)).map(j => ({ j, days: QUOTE_DATES[j.id] ? daysSince(QUOTE_DATES[j.id]) : daysSince(j.created_at) })).sort(byAge).filter(x => x.days >= 7)
    .forEach(x => out.chase.push({ j: x.j, ico: '&#128276;', s: 'Quoted ' + age(x.days) + ' - polite chase' }));
  const noDate = jobs.filter(j => !j.quote_needed && ['active', 'contacted'].includes(j.status) && !j.scheduled_at && daysSince(j.created_at) >= 2).length;
  return { out, noDate };
}
function renderPlan(){
  const body = document.getElementById('plan-body');
  document.getElementById('plan-date').textContent = new Date().toLocaleDateString('en-GB', { timeZone: UK_TZ, weekday: 'long', day: 'numeric', month: 'long' });
  let html = '', badge = 0;
  if(isAdminUser()){
    const { out, noDate } = adminAuto();
    const manualOpen = p => TODOS.filter(t => !t.done && t.priority === p);
    const doneT = TODOS.filter(t => t.done);
    const taken = new Set(TODOS.filter(t => !t.done && t.job_ref).map(t => t.job_ref.toUpperCase()));
    const groups = [['urgent', 'Do first', 'urgent'], ['today', 'Today', 'today'], ['chase', 'Chase', 'chase'], ['later', 'Later', 'later']];
    groups.forEach(([key, label, cls]) => {
      const man = key === 'chase' ? [] : manualOpen(key);
      const auto = (out[key] || []).filter(a => !taken.has((a.j.ref || '').toUpperCase()));
      const shown = auto.slice(0, 4), hidden = auto.length - shown.length;
      if(!man.length && !auto.length && !(key === 'later' && noDate)) return;
      html += `<div class="pl-group"><div class="pl-gh ${cls}">${label}<span class="n">${man.length + auto.length}</span></div>`;
      html += man.map(todoRow).join('') + shown.map(a => planRow(a.ico, a.j, a.j.title, a.s, cls)).join('');
      if(hidden > 0) html += `<div class="pl-more" onclick="openActionDesk()">+ ${hidden} more in the Action Desk</div>`;
      if(key === 'later' && noDate) html += `<div class="pl-item later" onclick="openActionDesk()"><div class="pl-ico">&#128467;&#65039;</div><div class="pl-main"><div class="pl-t">${noDate} active job${noDate === 1 ? '' : 's'} with no start date</div><div class="pl-s">Open the Action Desk to go through them</div></div></div>`;
      html += '</div>';
    });
    if(doneT.length){
      html += `<div class="pl-group"><div class="pl-doneh" onclick="TODAY_SHOW_DONE=!TODAY_SHOW_DONE;renderPlan()">${TODAY_SHOW_DONE ? '&#9662;' : '&#9656;'} Done (${doneT.length})</div>${TODAY_SHOW_DONE ? doneT.map(todoRow).join('') : ''}</div>`;
    }
    badge = manualOpen('urgent').length + manualOpen('today').length + out.urgent.length;
    const total = TODOS.length;
    document.getElementById('plan-sub').textContent = total ? doneT.length + ' of ' + total + ' tasks done' + (out.urgent.length ? ' - ' + out.urgent.length + ' urgent from the board' : '') : (out.urgent.length ? out.urgent.length + ' urgent from the board' : 'Add your first task above');
    const bar = document.getElementById('plan-bar'); bar.style.display = total ? '' : 'none';
    document.getElementById('plan-bar-fill').style.width = (total ? Math.round(100 * doneT.length / total) : 0) + '%';
    body.innerHTML = html || '<div class="empty-state">Nothing here.</div>';
  } else {
    const jobs = JOBS.filter(j => canSeeJob(j) && j.status !== 'completed' && j.status !== 'cancelled');
    const today = todayDateStr();
    const sched = j => j.scheduled_at ? ukDate(j.scheduled_at) : null;
    const nice = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    const tm = j => { const p = ukParts(j.scheduled_at); return p && p.hasTime ? p.time : ''; };
    const byTime = (a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at);
    const groups = [
      ['Today', 'today', jobs.filter(j => !j.quote_needed && sched(j) === today).sort(byTime).map(j => ({ j, s: (tm(j) ? tm(j) + ' - ' : '') + 'visit today' }))],
      ['Missed, needs rebooking', 'urgent', jobs.filter(j => !j.quote_needed && sched(j) && sched(j) < today).map(j => ({ j, s: 'Was ' + nice(sched(j)) }))],
      ['Coming up', 'chase', jobs.filter(j => !j.quote_needed && sched(j) && sched(j) > today).sort(byTime).map(j => ({ j, s: nice(sched(j)) + (tm(j) ? ' at ' + tm(j) : '') }))],
      ['Needs booking in', 'today', jobs.filter(j => !j.quote_needed && !j.scheduled_at && ['active', 'contacted'].includes(j.status)).map(j => ({ j, s: 'No date yet' }))],
      ['Prices to give', 'later', jobs.filter(j => j.quote_needed && !j.quoted).map(j => ({ j, s: 'Price still to give' }))]
    ];
    const total = groups.reduce((n, g) => n + g[2].length, 0);
    html = groups.filter(g => g[2].length).map(g => `<div class="pl-group"><div class="pl-gh ${g[1]}">${g[0]}<span class="n">${g[2].length}</span></div>${g[2].map(r => planRow(g[0] === 'Prices to give' ? '&#128183;' : '&#128295;', r.j, r.j.title, r.s, g[1])).join('')}</div>`).join('');
    badge = groups[0][2].length + groups[1][2].length;
    document.getElementById('plan-sub').textContent = total ? total + ' job' + (total === 1 ? '' : 's') + ' on your plate' : 'Nothing assigned to you right now';
    document.getElementById('plan-bar').style.display = 'none';
    body.innerHTML = html || '<div class="empty-state">You are all clear. New jobs assigned to you will show up here.</div>';
  }
  setBadge('bn-plan-badge', badge);
}
async function addTodo(){
  const titleEl = document.getElementById('pa-title');
  const title = (titleEl.value || '').trim();
  if(!title) return;
  const refRaw = (document.getElementById('pa-ref').value || '').trim().toUpperCase();
  const job_ref = refRaw ? (/^\d+$/.test(refRaw) ? 'JOB-' + refRaw.padStart(3, '0') : refRaw) : null;
  const { error } = await sb.from('board_todos').insert({ title, priority: document.getElementById('pa-pri').value, kind: 'other', job_ref });
  if(error){ showToast('Could not add task: ' + error.message); return; }
  titleEl.value = ''; document.getElementById('pa-ref').value = '';
  await loadTodos(); renderPlan();
}
async function setTodoDone(id, done){
  const { error } = await sb.from('board_todos').update({ done, done_at: done ? new Date().toISOString() : null }).eq('id', id);
  if(error) showToast('Could not update task');
  await loadTodos(); renderPlan();
}
async function deleteTodo(id){
  const { error } = await sb.from('board_todos').delete().eq('id', id);
  if(error) showToast('Could not remove task');
  await loadTodos(); renderPlan();
}

let NOTIF_CH = null;
let AUDIO_CTX = null;
function playChime(){
  try {
    if(localStorage.getItem('notif-sound') === 'off') return;
    const AC = window.AudioContext || window.webkitAudioContext; if(!AC) return;
    if(!AUDIO_CTX) AUDIO_CTX = new AC();
    if(AUDIO_CTX.state === 'suspended') AUDIO_CTX.resume();
    const t0 = AUDIO_CTX.currentTime;
    [[880, 0], [1318.5, 0.14]].forEach(([f, d]) => {
      const o = AUDIO_CTX.createOscillator(), g = AUDIO_CTX.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.35);
      o.connect(g); g.connect(AUDIO_CTX.destination);
      o.start(t0 + d); o.stop(t0 + d + 0.4);
    });
  } catch(e){}
}
['click','touchstart'].forEach(ev => document.addEventListener(ev, () => {
  try { const AC = window.AudioContext || window.webkitAudioContext; if(AC && !AUDIO_CTX) AUDIO_CTX = new AC(); if(AUDIO_CTX && AUDIO_CTX.state === 'suspended') AUDIO_CTX.resume(); } catch(e){}
}, { once: true, passive: true }));
function startNotifRealtime(){
  try {
    if(!CURRENT_USER || NOTIF_CH) return;
    NOTIF_CH = sb.channel('notifs-' + CURRENT_USER.id)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + CURRENT_USER.id }, payload => {
        const n = payload.new; if(!n) return;
        if(!NOTIFS.find(x => x.id === n.id)) NOTIFS.unshift(n);
        setAlertBadges(NOTIFS.filter(x => !x.read).length);
        try { renderNotifs(); } catch(e){}
        playChime();
        showToast(n.title);
      })
      .subscribe(status => { if(status === 'SUBSCRIBED') loadNotifs(true); });
  } catch(e){ console.error('realtime failed:', e); }
}

async function initNotifications(){
  await loadUserDirectory();
  await loadNotifs();
  startNotifRealtime();
  if(isAdminUser()) await loadTodos();
  renderPlan();
  if(NOTIF_TIMER) clearInterval(NOTIF_TIMER);
  NOTIF_TIMER = setInterval(() => { if(!document.hidden) loadNotifs(true); }, 20000);
  document.addEventListener('visibilitychange', async () => {
    if(document.hidden) return;
    loadNotifs(true);
    if(Date.now() - LAST_JOBS_REFRESH > 60000){ LAST_JOBS_REFRESH = Date.now(); await fetchAllJobs(); renderPlan(); }
  });
}
// keep the day list and its badge in step whenever the job list reloads
(function(){
  const orig = fetchAllJobs;
  fetchAllJobs = async function(){ await orig.apply(this, arguments); LAST_JOBS_REFRESH = Date.now(); if(CURRENT_USER) try { renderPlan(); } catch(e){} };
})();


/* ===== QUOTE LINK (admin) =====
   Same system as the desktop board: one editable scope per job, one private link per technician
   (quote.html on the board site), a one-time price submission, and the received quotes. */
const QL_PAGE = 'https://fixngoltd-rgb.github.io/job-tracker/quote.html';
let QL = null, QL_PICK = null, QL_PICK_ITEM = -1, QL_UPLOAD_ITEM = -1;
const qlAttr = s => escHtml(s).replace(/"/g, '&quot;');
function qlToken(){ const b = new Uint8Array(16); crypto.getRandomValues(b); return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join(''); }
function qlLinkFor(tok){ return QL_PAGE + '?t=' + tok; }
function qlMoney(n){ return '£' + (Math.round(Number(n) * 100) / 100).toFixed(2).replace(/\.00$/, ''); }
function qlTitleOf(t){
  let s = String(t || '').trim();
  const c = s.search(/:|\s-\s|–/);
  if(c > 8 && c < 60) s = s.slice(0, c).trim();
  if(s.length > 60){ s = s.slice(0, 60).replace(/\s+\S*$/, '') + '…'; }
  return s;
}
function qlParseScope(desc){
  desc = String(desc || '');
  const clean = x => x.replace(/^\s*(?:[-•*·]|\d+[.)])\s*/, '').replace(/^QUOTE[^:]{0,30}:\s*/i, '').trim();
  const isHead = x => /^[^-•*·\d][^]*:\s*$/.test(x.trim()) && x.trim().length < 70;
  let body = null;
  const m = desc.match(/WORK REQUIRED:?\s*([\s\S]*?)(?:\n\s*NOTES?\s*:|\n\s*LINKED TO\s*:|\n\s*REQUESTED BY\s*:|\n\s*UPDATE[^\n]*:|$)/i);
  if(m) body = m[1];
  else body = desc.split('\n').filter(l => !/^\s*(REQUESTED BY|LINKED TO|NOTES?)\b/i.test(l)).join('\n');
  const items = [];
  body.split('\n').forEach(l => {
    if(!l.trim() || isHead(l)) return;
    const t = clean(l);
    if(t) items.push({ title: qlTitleOf(t), text: t, photos: [], videos: [] });
  });
  return items.slice(0, 40);
}
function qlDefaults(j){
  const pc = (j.address || '').match(/[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}/i);
  return { location: pc ? pc[0].toUpperCase() : (j.address || ''), title: (j.title || '').replace(/^Quotation Needed\s*-\s*/i, ''), scope: qlParseScope(j.description) };
}
async function qlReload(){
  if(!QL) return;
  if(!confirm('Replace the items below with the scope from the job description? Photos added to items here will be removed.')) return;
  const f = await sb.from('jobs').select('ref,title,address,description').eq('id', QL.job.id).maybeSingle();
  const d = qlDefaults(Object.assign({}, QL.job, f.data || {}));
  QL.loc = d.location; QL.title = d.title; QL.scope = d.scope; QL.dirty = true; QL.msg = ''; qlRender();
}
async function openQuoteLinks(){
  if(!isAdminUser() || !currentDetailId) return;
  const j = JOBS.find(x => x.id === currentDetailId); if(!j) return;
  document.getElementById('ql-addr').textContent = (j.ref || '') + ' - ' + (j.address || '');
  document.getElementById('ql-body').innerHTML = '<div class="ql-note">Loading...</div>';
  document.getElementById('ql-screen').classList.add('open');
  const [sc, fresh, rq, files] = await Promise.all([
    sb.from('quote_scopes').select('*').eq('job_id', j.id).maybeSingle(),
    sb.from('jobs').select('ref,title,address,description').eq('id', j.id).maybeSingle(),
    sb.from('quote_requests').select('*').eq('job_id', j.id).order('created_at', { ascending: false }),
    sb.from('job_files').select('file_url,file_name,mime_type').eq('job_id', j.id).order('uploaded_at', { ascending: true })
  ]);
  const base = sc.data ? { location: sc.data.location, title: sc.data.title, scope: sc.data.scope || [] } : qlDefaults(Object.assign({}, j, fresh.data || {}));
  const isVid = f => (f.mime_type || '').startsWith('video/') || /\.(mp4|mov|webm)$/i.test(f.file_name || '');
  QL = { job: j, loc: base.location, title: base.title, scope: JSON.parse(JSON.stringify(base.scope)), saved: !!sc.data, dirty: !sc.data, reqs: rq.data || [], msg: '',
    media: (files.data || []).filter(f => (f.mime_type || '').startsWith('image/') || isVid(f) || /\.(jpe?g|png|webp)$/i.test(f.file_name || '')).map(f => ({ url: f.file_url, video: isVid(f) })) };
  qlRender();
}
function closeQuoteLinks(){
  if(QL && QL.dirty && !confirm('You have unsaved changes to this quote. Close without saving?')) return;
  document.getElementById('ql-screen').classList.remove('open'); QL = null;
}
function qlRender(){
  if(!QL) return;
  const body = document.getElementById('ql-body'); const keep = body.scrollTop;
  const items = QL.scope.map((it, i) => `
    <div class="ql-item">
      <div class="ql-item-top"><b>${i + 1}</b><input class="ql-in" value="${qlAttr(it.title)}" placeholder="Item heading" oninput="qlSet(${i},'title',this.value)">
        <button class="ql-sq" onclick="qlMove(${i},-1)">&uarr;</button><button class="ql-sq" onclick="qlMove(${i},1)">&darr;</button><button class="ql-sq" style="color:#dc2626" onclick="qlDelItem(${i})">&times;</button></div>
      <textarea class="ql-in" rows="3" placeholder="What needs doing" oninput="qlSet(${i},'text',this.value)">${escHtml(it.text)}</textarea>
      <div class="ql-media">
        ${(it.photos || []).map((u, k) => `<span class="ql-thumb"><img src="${qlAttr(u)}"><button onclick="qlDelMedia(${i},'photos',${k})">&times;</button></span>`).join('')}
        ${(it.videos || []).map((u, k) => `<span class="ql-thumb"><video src="${qlAttr(u)}#t=0.5" preload="metadata" muted playsinline></video><span class="ql-tag">Video</span><button onclick="qlDelMedia(${i},'videos',${k})">&times;</button></span>`).join('')}
      </div>
      <div class="ql-row"><button class="mini-btn" onclick="qlPickOpen(${i})">+ From job</button><button class="mini-btn" onclick="qlUploadOpen(${i})">+ Upload</button></div>
    </div>`).join('');
  const submitted = QL.reqs.filter(r => r.status === 'submitted' && r.price != null);
  const lowest = submitted.length > 1 ? Math.min.apply(null, submitted.map(r => Number(r.price))) : null;
  const reqs = QL.reqs.length ? QL.reqs.map(r => {
    const when = r.submitted_at || r.created_at; let inner = '';
    const reopened = r.status === 'open' && r.price != null;
    if(r.status === 'submitted'){
      inner = `<div style="margin-top:6px;"><span class="ql-price">${qlMoney(r.price)}</span>${lowest !== null && Number(r.price) === lowest ? '<span class="ql-low">Lowest</span>' : ''}</div>
        ${r.note ? `<div style="font-size:0.86rem;margin-top:2px;">${escHtml(r.note)}</div>` : ''}
        <div class="ql-row"><button class="ql-btn" onclick="qlView('${r.id}')">View full quote</button><button class="ql-btn teal" onclick="qlUsePrice('${r.id}')">Use as our cost</button><button class="ql-btn light" onclick="qlReopen('${r.id}')">Reopen for more</button></div>`;
    } else if(r.status === 'open'){
      inner = `${reopened ? `<div style="font-size:0.84rem;margin-top:6px;">Reopened. Their last quote of <b>${qlMoney(r.price)}</b> is kept and filled in on their page. <button class="mini-btn" onclick="qlView('${r.id}')">View last quote</button></div>` : ''}
        <div class="ql-row"><button class="ql-btn teal" onclick="qlCopy('${r.token}')">Copy link</button><button class="ql-btn light" onclick="qlSetStatus('${r.id}','closed')">Switch off</button></div>`;
    } else {
      inner = `<div class="ql-row"><button class="ql-btn light" onclick="qlSetStatus('${r.id}','open')">Switch back on</button></div>`;
    }
    const badge = r.status === 'submitted' ? ['Submitted', '#16a34a'] : r.status === 'open' ? [reopened ? 'Reopened' : 'Waiting', '#d97706'] : ['Switched off', '#6b7280'];
    return `<div class="ql-req"><div class="ql-req-top"><b>${escHtml(r.technician)}</b><span><span class="ql-badge" style="background:${badge[1]}">${badge[0]}</span> <button class="ql-btn red" onclick="qlDelete('${r.id}')">Delete</button></span></div>
      <div style="font-size:0.74rem;color:var(--muted);">${r.status === 'submitted' ? 'Submitted ' : 'Created '}${timeAgo(when)}</div>${inner}</div>`;
  }).join('') : '<div class="ql-note">No links yet. Save the quote above, then type a technician name and tap Create link.</div>';
  body.innerHTML = `
    <div class="ql-note">This is what the technician sees. They can only read it and enter prices. Saved changes show on open links straight away.</div>
    <label class="ql-lbl">Where (postcode or full address, shown as typed)</label>
    <input class="ql-in" value="${qlAttr(QL.loc)}" placeholder="e.g. BL3 5PH" oninput="QL.loc=this.value;qlDirty()">
    <label class="ql-lbl">Short title (optional)</label>
    <input class="ql-in" value="${qlAttr(QL.title)}" placeholder="e.g. Flat repairs and inspection" oninput="QL.title=this.value;qlDirty()">
    <label class="ql-lbl">Scope of works</label>
    ${items || '<div class="ql-note">No items yet.</div>'}
    <div class="ql-row" style="align-items:center;"><button class="mini-btn" onclick="qlAddItem()">+ Add item</button><button class="mini-btn" onclick="qlReload()">Reload from job</button><button class="ql-btn" onclick="qlSave()">Save</button><span id="ql-msg" style="font-size:0.8rem;color:${QL.dirty ? '#d97706' : 'var(--muted)'};">${QL.msg || (QL.dirty ? 'Not saved yet' : 'Saved')}</span></div>
    <div style="border-top:1px solid var(--border);margin-top:18px;padding-top:12px;">
      <label class="ql-lbl" style="margin-top:0;">Links and quotes received</label>
      <div class="ql-row" style="margin:0 0 12px;"><input class="ql-in" id="ql-tech" placeholder="Technician name, e.g. Catalin" style="flex:1;width:auto;"><button class="ql-btn teal" onclick="qlCreate()">Create link</button></div>
      ${reqs}
    </div>`;
  body.scrollTop = keep;
}
function qlDirty(){ QL.dirty = true; QL.msg = ''; const m = document.getElementById('ql-msg'); if(m){ m.textContent = 'Not saved yet'; m.style.color = '#d97706'; } }
function qlSet(i, k, v){ QL.scope[i][k] = v; qlDirty(); }
function qlAddItem(){ QL.scope.push({ title: '', text: '', photos: [], videos: [] }); QL.dirty = true; QL.msg = ''; qlRender(); }
function qlDelItem(i){ if(!confirm('Delete this item?')) return; QL.scope.splice(i, 1); QL.dirty = true; QL.msg = ''; qlRender(); }
function qlMove(i, d){ const k = i + d; if(k < 0 || k >= QL.scope.length) return; const t = QL.scope[i]; QL.scope[i] = QL.scope[k]; QL.scope[k] = t; QL.dirty = true; QL.msg = ''; qlRender(); }
function qlDelMedia(i, kind, k){ QL.scope[i][kind].splice(k, 1); QL.dirty = true; QL.msg = ''; qlRender(); }
async function qlSave(){
  if(!QL) return true;
  const row = { job_id: QL.job.id, location: (QL.loc || '').trim(), title: (QL.title || '').trim(),
    scope: QL.scope.filter(x => (x.title || '').trim() || (x.text || '').trim()), updated_at: new Date().toISOString(), updated_by: CURRENT_USER ? CURRENT_USER.name : null };
  const { error } = await sb.from('quote_scopes').upsert(row, { onConflict: 'job_id' });
  if(error){ QL.msg = 'Save failed: ' + error.message; qlRender(); return false; }
  QL.scope = JSON.parse(JSON.stringify(row.scope)); QL.dirty = false; QL.saved = true; QL.msg = 'Saved. Open links now show this.'; qlRender(); return true;
}
async function qlCreate(){
  const inp = document.getElementById('ql-tech'); const name = (inp.value || '').trim();
  if(!name){ inp.focus(); return; }
  if(!(QL.loc || '').trim()){ alert('Type the postcode or address first.'); return; }
  if(!QL.scope.length){ alert('Add at least one scope item first.'); return; }
  if(QL.dirty || !QL.saved){ if(!(await qlSave())) return; }
  const tok = qlToken();
  const { data, error } = await sb.from('quote_requests').insert([{ job_id: QL.job.id, token: tok, technician: name, postcode: QL.loc.trim(), title: QL.title || null, scope: QL.scope }]).select().single();
  if(error){ alert('Could not create the link: ' + error.message); return; }
  QL.reqs.unshift(data); QL.msg = ''; qlRender(); qlCopy(tok);
}
async function qlCopy(tok){ const ok = await copyText(qlLinkFor(tok)); showToast(ok ? 'Link copied. Paste it to the technician.' : 'Could not copy the link'); }
async function qlSetStatus(id, status){
  const { error } = await sb.from('quote_requests').update({ status }).eq('id', id).neq('status', 'submitted');
  if(error){ alert('Failed: ' + error.message); return; }
  const r = QL.reqs.find(x => x.id === id); if(r) r.status = status; qlRender();
}
async function qlReopen(id){
  const r = QL.reqs.find(x => x.id === id); if(!r) return;
  if(!confirm('Reopen the link for ' + r.technician + '? They can open it again, see their last quote filled in, and submit a new one. Until they do, the quote you have now stays here.')) return;
  const { error } = await sb.from('quote_requests').update({ status: 'open' }).eq('id', id);
  if(error){ alert('Failed: ' + error.message); return; }
  r.status = 'open'; qlRender(); qlCopy(r.token);
}
async function qlDelete(id){
  const r = QL.reqs.find(x => x.id === id); if(!r) return;
  const msg = r.status === 'submitted' ? 'Delete the quote from ' + r.technician + ' (' + qlMoney(r.price) + ')? It is removed from the list for good. The comment on the job stays.' : 'Delete the link for ' + r.technician + '?';
  if(!confirm(msg)) return;
  const { error } = await sb.from('quote_requests').delete().eq('id', id);
  if(error){ alert('Failed: ' + error.message); return; }
  QL.reqs = QL.reqs.filter(x => x.id !== id); qlRender();
}
async function qlUsePrice(id){
  const r = QL.reqs.find(x => x.id === id); if(!r) return;
  if(!confirm('Set our cost on this job to ' + qlMoney(r.price) + '?')) return;
  const { error } = await sb.from('jobs').update({ cost_to_us: Number(r.price) }).eq('id', QL.job.id);
  if(error){ alert('Failed: ' + error.message); return; }
  const j = JOBS.find(x => x.id === QL.job.id); if(j) j.cost_to_us = Number(r.price);
  showToast('Our cost is now ' + qlMoney(r.price));
}
/* photos and videos: pick from the job, or upload new (kept out of the job's own file list) */
function qlPickOpen(i){
  if(!QL.media.length){ alert('This job has no photos or videos yet. Use Upload instead.'); return; }
  QL_PICK_ITEM = i; QL_PICK = new Set();
  document.getElementById('ql-pick-grid').innerHTML = QL.media.map((m, k) => `<button type="button" class="ql-pick" id="qlp${k}" onclick="qlPickToggle(${k})">${m.video ? `<video src="${qlAttr(m.url)}#t=0.5" preload="metadata" muted playsinline></video><span class="ql-tag">Video</span>` : `<img src="${qlAttr(m.url)}">`}</button>`).join('');
  document.getElementById('ql-pick-screen').classList.add('open');
}
function qlPickToggle(k){ const b = document.getElementById('qlp' + k); if(QL_PICK.has(k)){ QL_PICK.delete(k); b.classList.remove('on'); } else { QL_PICK.add(k); b.classList.add('on'); } }
function qlClosePick(){ document.getElementById('ql-pick-screen').classList.remove('open'); }
function qlPickDone(){
  const it = QL.scope[QL_PICK_ITEM]; it.photos = it.photos || []; it.videos = it.videos || [];
  Array.from(QL_PICK).sort((a, b) => a - b).forEach(k => { const m = QL.media[k]; const arr = m.video ? it.videos : it.photos; if(arr.indexOf(m.url) < 0) arr.push(m.url); });
  QL.dirty = true; QL.msg = ''; qlClosePick(); qlRender();
}
function qlUploadOpen(i){ QL_UPLOAD_ITEM = i; const inp = document.getElementById('ql-upload-input'); inp.value = ''; inp.click(); }
async function qlUploadPicked(inp){
  const files = Array.from(inp.files || []); inp.value = '';
  if(!files.length || QL_UPLOAD_ITEM < 0) return;
  const it = QL.scope[QL_UPLOAD_ITEM]; const m = document.getElementById('ql-msg');
  for(let n = 0; n < files.length; n++){
    const f = files[n]; if(m){ m.style.color = 'var(--muted)'; m.textContent = 'Uploading ' + (n + 1) + ' of ' + files.length + '...'; }
    const path = `quote/${QL.job.id}/${Date.now()}_${n}_${(f.name || 'file').replace(/[^\w.\-]+/g, '_')}`;
    const { error } = await sb.storage.from('job-files').upload(path, f);
    if(error){ if(m){ m.style.color = '#dc2626'; m.textContent = 'Upload failed: ' + error.message; } continue; }
    const pub = sb.storage.from('job-files').getPublicUrl(path).data.publicUrl;
    if(/^video\//.test(f.type || '') || /\.(mp4|mov|webm)$/i.test(f.name || '')){ it.videos = it.videos || []; it.videos.push(pub); } else { it.photos = it.photos || []; it.photos.push(pub); }
  }
  QL.dirty = true; QL.msg = ''; qlRender();
}
/* read-only full view of a received quote */
async function qlPdfImg(url){
  try {
    const r = await fetch(url); if(!r.ok) return null;
    const bm = await createImageBitmap(await r.blob());
    const k = Math.min(1, 700 / Math.max(bm.width, bm.height));
    const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(bm.width * k)); cv.height = Math.max(1, Math.round(bm.height * k));
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(bm, 0, 0, cv.width, cv.height);
    return { data: cv.toDataURL('image/jpeg', 0.82), w: cv.width, h: cv.height };
  } catch(e){ return null; }
}
async function qlViewPdf(id){
  const r = QL && QL.reqs.find(x => x.id === id); if(!r) return;
  const btn = document.getElementById('ql-pdf-btn'); if(btn){ btn.disabled = true; btn.textContent = 'Building...'; }
  try {
    await loadWrLib();
    const J = window.jspdf && window.jspdf.jsPDF; if(!J) throw new Error('PDF library not loaded');
    const ip = Array.isArray(r.item_prices) ? r.item_prices : [];
    const sc = Array.isArray(r.scope) ? r.scope : [];
    const when = r.submitted_at ? new Date(r.submitted_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    const doc = new J({ unit: 'pt', format: 'a4', orientation: 'portrait', compress: true });
    const W = 595, H = 842, M = 36, CW = W - 2 * M, TXT = [20, 24, 31], GREY = [107, 114, 128], LINE = [223, 227, 233], BLUE = [31, 111, 235];
    const font = (b, sz, c) => { doc.setFont('helvetica', b ? 'bold' : 'normal'); doc.setFontSize(sz); const cc = c || TXT; doc.setTextColor(cc[0], cc[1], cc[2]); };
    const wrap = (t, w) => doc.splitTextToSize(String(t || ''), w);
    let y = M;
    // header
    font(true, 8, GREY); doc.text('QUOTE FROM', M, y + 7);
    font(true, 22, TXT); doc.text(String(r.responder_name || r.technician || ''), M, y + 30);
    const subTxt = (r.postcode || '') + (r.title ? ' - ' + r.title : '') + (when ? ' - submitted ' + when : '');
    font(false, 9.5, GREY); wrap(subTxt, CW).forEach((l, i) => doc.text(l, M, y + 46 + i * 12));
    y += 46 + wrap(subTxt, CW).length * 12 + 10;
    // total card
    const noteLines = r.note ? wrap(r.note, CW - 190) : [];
    const totH = Math.max(52, 30 + noteLines.length * 12 + 14);
    doc.setDrawColor(LINE[0], LINE[1], LINE[2]); doc.setLineWidth(0.8); doc.roundedRect(M, y, CW, totH, 7, 7, 'S');
    font(true, 7.5, GREY); doc.text('TOTAL QUOTED', M + 14, y + 17);
    font(true, 24, TXT); doc.text(qlMoney(r.price), M + 14, y + 42);
    if(noteLines.length){ font(true, 7.5, GREY); doc.text('THEIR NOTES', M + 180, y + 17); font(false, 10, TXT); noteLines.forEach((l, i) => doc.text(l, M + 180, y + 31 + i * 12)); }
    y += totH + 14;
    // items
    const LW = 330, RX = M + LW + 24, RW = CW - LW - 24 - 14;
    for(let n = 0; n < sc.length; n++){
      const it = sc[n], p = ip[n] || {};
      const titleL = wrap(it.title || '', LW - 44), textL = wrap(it.text || '', LW - 14);
      const media = [];
      for(const u of (it.photos || [])){ const im = await qlPdfImg(u); if(im) media.push({ im, w: 58, h: 76 }); }
      for(const u of (it.videos || [])){ let im = null; try { im = await qlPdfImg(await wrVideoPoster(u)); } catch(e){} if(im) media.push({ im, w: 98, h: 74 }); }
      // lay media out in rows inside the left column
      const rows = []; let row = [], rw = 0;
      media.forEach(m => { if(row.length && rw + m.w + 6 > LW - 14){ rows.push(row); row = []; rw = 0; } row.push(m); rw += m.w + 6; });
      if(row.length) rows.push(row);
      const mediaH = rows.reduce((a, rr) => a + Math.max.apply(null, rr.map(m => m.h)) + 6, 0);
      const planL = wrap(p.plan || 'Nothing written', RW);
      const leftH = 14 + titleL.length * 14 + (textL.length ? 6 + textL.length * 12.5 : 0) + (mediaH ? 8 + mediaH : 0) + 8;
      const rightH = 14 + 10 + 22 + 10 + 12 + planL.length * 12.5 + 8;
      const cardH = Math.max(leftH, rightH, 60);
      if(y + cardH > H - M - 14){ doc.addPage(); y = M; }
      doc.setDrawColor(LINE[0], LINE[1], LINE[2]); doc.setLineWidth(0.8); doc.roundedRect(M, y, CW, cardH, 7, 7, 'S');
      doc.line(M + LW + 12, y + 8, M + LW + 12, y + cardH - 8);
      // left
      let ly = y + 14;
      doc.setFillColor(BLUE[0], BLUE[1], BLUE[2]); doc.circle(M + 21, ly + 4, 8.5, 'F');
      font(true, 8.5, [255, 255, 255]); doc.text(String(n + 1), M + 21, ly + 7, { align: 'center' });
      font(true, 11, TXT); titleL.forEach((l, i) => doc.text(l, M + 36, ly + 8 + i * 14));
      ly += titleL.length * 14 + 6;
      if(textL.length){ font(false, 9.5, [55, 65, 81]); textL.forEach((l, i) => doc.text(l, M + 14, ly + 8 + i * 12.5)); ly += textL.length * 12.5 + 8; }
      rows.forEach(rr => {
        let x = M + 14; const rh = Math.max.apply(null, rr.map(m => m.h));
        rr.forEach(m => {
          const sc2 = Math.max(m.w / m.im.w, m.h / m.im.h), iw = m.im.w * sc2, ih = m.im.h * sc2;
          doc.saveGraphicsState(); doc.roundedRect(x, ly, m.w, m.h, 5, 5, null); doc.clip(); doc.discardPath();
          doc.addImage(m.im.data, 'JPEG', x + (m.w - iw) / 2, ly + (m.h - ih) / 2, iw, ih, undefined, 'FAST'); doc.restoreGraphicsState();
          x += m.w + 6;
        });
        ly += rh + 6;
      });
      // right
      let ry = y + 14;
      font(true, 7.5, GREY); doc.text('THEIR PRICE', RX, ry + 6);
      font(true, 16, TXT); if(p.price != null) doc.text(qlMoney(p.price), RX, ry + 26); else { font(false, 10, [156, 163, 175]); doc.text('not priced', RX, ry + 24); }
      ry += 42;
      font(true, 7.5, GREY); doc.text('WHAT THEY WILL DO', RX, ry + 6);
      font(false, 9.5, p.plan ? TXT : [156, 163, 175]); planL.forEach((l, i) => doc.text(l, RX, ry + 20 + i * 12.5));
      y += cardH + 10;
    }
    if(!sc.length){ font(false, 10, GREY); doc.text('No scope items.', M, y + 10); }
    const pages = doc.getNumberOfPages();
    for(let i = 1; i <= pages; i++){ doc.setPage(i); font(false, 8, GREY); doc.text('Fix & Go Ltd  |  ' + i + ' / ' + pages, W / 2, H - 18, { align: 'center' }); }
    const j = QL.job || {};
    const lead = String(j.external_job_id || '').trim() || String(j.address || '').split(',')[0].trim() || j.ref || 'Job';
    const fname = (lead + ' ' + (r.responder_name || r.technician || 'Technician') + ' Quote.pdf').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();
    const blob = doc.output('blob');
    const filePath = `${j.id}/${Date.now()}_${fname}`;
    const { error: upErr } = await sb.storage.from('job-files').upload(filePath, blob, { contentType: 'application/pdf' });
    if(upErr) throw new Error('Upload failed: ' + upErr.message);
    const { data: urlData } = sb.storage.from('job-files').getPublicUrl(filePath);
    await sb.from('job_files').insert([{ job_id: j.id, file_name: fname, file_url: urlData.publicUrl, mime_type: 'application/pdf' }]);
    WR_LAST_URL = urlData.publicUrl;
    const ok = await copyText(WR_LAST_URL);
    showToast('Quote PDF attached to the job' + (ok ? ' and link copied' : ''));
    openViewer(urlData.publicUrl, fname, 'application/pdf');
  } catch(e){ showToast('Could not build the PDF: ' + (e.message || e)); }
  if(btn){ btn.disabled = false; btn.textContent = 'Download PDF'; }
}
function qlViewClose(){ document.getElementById('ql-view-screen').classList.remove('open'); }
function qlView(id){
  if(!QL) return;
  const r = QL.reqs.find(x => x.id === id); if(!r) return;
  const ip = Array.isArray(r.item_prices) ? r.item_prices : []; const sc = Array.isArray(r.scope) ? r.scope : [];
  const when = r.submitted_at ? new Date(r.submitted_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  document.getElementById('ql-view-sub').textContent = (QL.job.ref || '') + ' - ' + (r.responder_name || r.technician);
  const rows = sc.map((it, n) => {
    const p = ip[n] || {};
    const ph = (it.photos || []).map(u => `<span class="ql-thumb" onclick="openViewer('${qlAttr(u)}','','image/jpeg')"><img src="${qlAttr(u)}"></span>`).join('');
    const vd = (it.videos || []).map(u => `<span class="ql-thumb" onclick="openViewer('${qlAttr(u)}','video.mp4','video/mp4')"><video src="${qlAttr(u)}#t=0.5" preload="metadata" muted playsinline></video><span class="ql-tag">Video</span></span>`).join('');
    return `<div class="ql-vcard"><div style="font-weight:800;">${n + 1}. ${escHtml(it.title || '')}</div>
      ${it.text ? `<div style="font-size:0.88rem;margin-top:4px;color:var(--muted);">${escHtml(it.text)}</div>` : ''}
      ${(ph || vd) ? `<div class="ql-media">${ph}${vd}</div>` : ''}
      <label class="ql-lbl">Their price</label><div class="ql-vprice ${p.price != null ? '' : 'none'}">${p.price != null ? qlMoney(p.price) : 'not priced'}</div>
      <label class="ql-lbl">What they will do</label><div class="ql-vplan ${p.plan ? '' : 'none'}">${p.plan ? escHtml(p.plan) : 'Nothing written'}</div></div>`;
  }).join('');
  document.getElementById('ql-view-body').innerHTML = `
    <div class="ql-vcard"><div style="font-size:0.72rem;font-weight:800;text-transform:uppercase;color:var(--muted);">Total quoted</div><div class="ql-price" style="font-size:2rem;">${qlMoney(r.price)}</div>
      <div style="font-size:0.8rem;color:var(--muted);">${escHtml(r.postcode || '')}${when ? ' - submitted ' + when : ''}</div>
      ${r.note ? `<label class="ql-lbl">Their notes</label><div style="font-size:0.92rem;">${escHtml(r.note)}</div>` : ''}
      <div class="ql-row"><button class="ql-btn teal" onclick="qlUsePrice('${r.id}')">Use as our cost</button><button class="ql-btn" id="ql-pdf-btn" onclick="qlViewPdf('${r.id}')">Download PDF</button></div></div>
    ${rows || '<div class="ql-note">No scope items.</div>'}`;
  document.getElementById('ql-view-screen').classList.add('open');
}


/* ===== SHARED JOBS: more than one person on the same job (table job_assignees) ===== */
async function loadJobAssignees(){
  const { data, error } = await sb.from('job_assignees').select('job_id,user_id');
  if(error) return;
  const map = {};
  (data || []).forEach(r => { (map[r.job_id] = map[r.job_id] || []).push(r.user_id); });
  JOBS.forEach(j => { j.co_ids = map[j.id] || []; });
  if(!USER_DIR.length) await loadUserDirectory();
}
function isMyJob(j){
  if(!CURRENT_USER) return false;
  if((j.assigned_to || '').trim().toLowerCase() === (CURRENT_USER.name || '').trim().toLowerCase()) return true;
  return (j.co_ids || []).indexOf(CURRENT_USER.id) >= 0;
}
function coNames(j){
  return (j.co_ids || []).map(id => { const u = (USER_DIR || []).find(x => x.id === id); return u ? u.name : ''; }).filter(Boolean);
}
function teamLabel(j){
  const co = coNames(j);
  return (j.assigned_to || 'Unassigned') + (co.length ? ' + ' + co.join(', ') : '');
}
async function renderCoAssign(j){
  const box = document.getElementById('d-coassign-list');
  const wrap = document.getElementById('d-coassign-wrap');
  if(!box || !wrap) return;
  if(!USER_DIR.length) await loadUserDirectory();
  box.dataset.job = j.id;
  const main = (j.assigned_to || '').trim().toLowerCase();
  const pool = USER_DIR.filter(u => u.role !== 'admin' && (u.name || '').trim().toLowerCase() !== main);
  if(can('can_reassign_jobs')){
    wrap.style.display = '';
    box.innerHTML = pool.length ? pool.map(u =>
      '<label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" value="' + u.id + '"' +
      ((j.co_ids || []).indexOf(u.id) >= 0 ? ' checked' : '') + '> ' + escHtml(u.name) + '</label>').join('')
      : '<span>No one else to add</span>';
  } else {
    const names = coNames(j);
    wrap.style.display = names.length ? '' : 'none';
    box.textContent = names.join(', ');
  }
}
async function saveCoAssign(jobId, primaryName){
  if(!can('can_reassign_jobs')) return;
  const box = document.getElementById('d-coassign-list');
  if(!box || box.dataset.job !== jobId) return;
  const j = JOBS.find(x => x.id === jobId); if(!j) return;
  const prim = (primaryName || '').trim().toLowerCase();
  const want = Array.prototype.slice.call(box.querySelectorAll('input:checked')).map(i => i.value)
    .filter(id => { const u = USER_DIR.find(x => x.id === id); return u && (u.name || '').trim().toLowerCase() !== prim; });
  const have = j.co_ids || [];
  const add = want.filter(id => have.indexOf(id) < 0);
  const drop = have.filter(id => want.indexOf(id) < 0);
  if(add.length){
    const { error } = await sb.from('job_assignees').insert(add.map(id => ({ job_id: jobId, user_id: id })));
    if(error){ showToast('Could not add the extra people: ' + error.message); return; }
    await createNotifications(add.filter(id => id !== CURRENT_USER.id).map(id => ({
      user_id: id, kind: 'assigned', job_id: jobId,
      title: 'You were added to a job: ' + (j.ref || ''),
      body: (j.title || '') + (j.address ? ' - ' + j.address : '')
    })));
  }
  if(drop.length){
    const { error } = await sb.from('job_assignees').delete().eq('job_id', jobId).in('user_id', drop);
    if(error){ showToast('Could not remove people: ' + error.message); return; }
  }
  j.co_ids = have.filter(id => drop.indexOf(id) < 0).concat(add);
}

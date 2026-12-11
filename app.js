/* ============================================================
 * RLS Uploader — PWA app logic (Cloudflare Pages)
 * Uploads files into the SAME Drive structure as the RLS GAS app:
 *   Root/Grade/Subject[/subfolder]         (school files)
 *   Root/GradeL/Subject[/subfolder]        (language branch)
 *   Root/Print Request/<name>              (print requests)
 * Talks to Google Apps Script (doPost JSON API) + Drive resumable
 * uploads directly from the browser (chunked, resumable, retried).
 * ============================================================ */

'use strict';

let GAS_URL = 'https://script.google.com/macros/s/AKfycbxzKydDsUXY3rpNPCQZ7bLOlHTP8PVLGoSwWFMGuwRGqiiahCQsDDu1RZj98vUm_Yo62w/exec';
/* ── LAN (PC bridge) destinations: TeacherFiles + SchoolFiles ─────────── */
const GAS_URL_DEFAULT = GAS_URL;
const LS_GASURL  = 'rls_pwa_gasurl_v1';
const LS_SERVERS = 'rls_pwa_servers_v1';
const LS_TOKEN   = 'rls_pwa_token_v1';
const LS_ACTSRV  = 'rls_pwa_actsrv_v1';
const DEFAULT_TOKEN = 'RLS-MUIB-2026';
const LS_OTA = 'rls-ota-codes';
const SRV_DEF_TF = 'teacherfiles';
const SRV_DEF_SF = 'schoolfiles';
function defaultServers() {
  if (location.protocol !== 'https:' && location.origin.indexOf('http') === 0 && location.port) {
    return [{ name: 'This PC', url: location.origin, teacherFolder: SRV_DEF_TF, schoolFolder: SRV_DEF_SF }];
  }
  /* v1.4.2 — the default PC is the school bridge's REAL address.
   * rls.local needs mDNS, which many Android phones cannot resolve —
   * the plain IP just works. */
  return [{ name: 'School PC', url: 'http://192.168.1.220:8080', teacherFolder: SRV_DEF_TF, schoolFolder: SRV_DEF_SF }];
}
function loadServers() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_SERVERS) || 'null');
    if (Array.isArray(v) && v.length) {
      return v.filter((s) => s && s.url)
        .map((s) => ({
          name: String(s.name || 'PC').slice(0, 30),
          url: String(s.url).replace(/\/+$/, ''),
          teacherFolder: String(s.teacherFolder || SRV_DEF_TF).replace(/[\\/:*?"<>|]/g, '').trim() || SRV_DEF_TF,
          schoolFolder: String(s.schoolFolder || SRV_DEF_SF).replace(/[\\/:*?"<>|]/g, '').trim() || SRV_DEF_SF
        }));
    }
  } catch (e) {}
  return defaultServers();
}
function folderForServer(url, root) {
  const s = SERVERS.find((x) => x.url === url) || SERVERS.find((x) => x.url === ACTIVE_SERVER) || {};
  const v = root === 'school' ? s.schoolFolder : s.teacherFolder;
  return (v || '').replace(/[\\/:*?"<>|]/g, '').trim() || (root === 'school' ? SRV_DEF_SF : SRV_DEF_TF);
}
function saveServers(arr) { try { localStorage.setItem(LS_SERVERS, JSON.stringify(arr.slice(0, 8))); } catch (e) {} }
let SERVERS = loadServers();
let ACTIVE_SERVER = (function () {
  try {
    const v = localStorage.getItem(LS_ACTSRV);
    if (v && SERVERS.some((s) => s.url === v)) return v;
  } catch (e) {}
  return SERVERS[0] ? SERVERS[0].url : '';
})();
function loadToken() { try { return localStorage.getItem(LS_TOKEN) || DEFAULT_TOKEN; } catch (e) { return DEFAULT_TOKEN; } }
function saveToken(v) { try { localStorage.setItem(LS_TOKEN, v || DEFAULT_TOKEN); } catch (e) {} }
let TOKEN = loadToken();
function loadGasUrl() {
  try {
    const v = localStorage.getItem(LS_GASURL);
    return (v && /^https:\/\/script\.google\.com\//.test(v)) ? v : GAS_URL_DEFAULT;
  } catch (e) { return GAS_URL_DEFAULT; }
}
function saveGasUrl(v) { try { localStorage.setItem(LS_GASURL, v || ''); } catch (e) {} }
function loadTeacher() {
  try { return localStorage.getItem(LS_TEACHER) || localStorage.getItem(LS_PRINTER) || ''; } catch (e) { return ''; }
}
function saveTeacher(v) {
  try { localStorage.setItem(LS_TEACHER, v); localStorage.setItem(LS_PRINTER, v); } catch (e) {}
}
function activeServer() {
  return SERVERS.find((s) => s.url === ACTIVE_SERVER) || SERVERS[0] || { name: '?', url: '' };
}


const CHUNK_SIZE      = 5 * 1024 * 1024;   // 5 MB per chunk
const MAX_RETRY       = 4;
const FALLBACK_MAX    = 15 * 1024 * 1024;  // base64 fallback for files up to 15 MB
const EXAMPLE_FILENAME = 'myfile.pdf';
const DEFAULT_SUBFOLDERS = ['Homework', 'Exams', 'Quizzes', 'Notes', 'Projects'];
const RECENT_MAX = 8;

const LS_LASTPICK   = 'rls_pwa_lastpick_v1';
const LS_RECENT     = 'rls_pwa_recent_v1';
const LS_SUBFOLDERS = 'rls_pwa_subfolders_v1';
const LS_SUFFIX     = 'rls_pwa_suffix_v1';
const LS_LANG       = 'rls_pwa_lang_v1';
const LS_THEME      = 'rls_pwa_theme_v1';
const LS_MODE       = 'rls_pwa_mode_v1';
const LS_TEACHER    = 'rls_pwa_teacher_v1';   /* was missing: saveTeacher() silently threw and never saved */
const LS_PRINTER    = 'rls_pwa_printer_v1';
const LS_BANNERS    = 'rls_pwa_banners_v1';
const LS_SORT       = 'rls_pwa_sort_v1';      /* 'desc' (newest first) | 'asc' */
const LS_SECTIONS   = 'rls_pwa_sections_v1';  /* remembered open/closed file lists */
const LS_DONE       = 'rls_done_uploads_v1';  /* recent successful uploads (dup guard) */
const APP_VERSION   = '2.0.0';
const LS_PORTAL     = 'rls_pwa_portal_v1';
const PORTAL_URL_DEFAULT = 'https://script.google.com/macros/s/AKfycbxoZNksqNVsTboElZpMpdEDBo07Z-qI7bw0r99HELSzr37xHp3eOvvPP_aZs5F3MIbx/exec?view=theteacherportal';
function portalUrl() {
  try {
    const v = localStorage.getItem(LS_PORTAL);
    if (v && /^https:\/\/script\.google\.com\//.test(v)) return v;
  } catch (e) {}
  return PORTAL_URL_DEFAULT;
}
/* Convert a Drive "view" URL to a direct download URL. */
function driveDlUrl(u) {
  const s = String(u || '');
  try {
    const m = s.match(/\/file\/d\/([^/?#]+)/) || s.match(/[?&]id=([^&]+)/);
    if (m) return 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(m[1]);
  } catch (e) {}
  return s;
}
/* ── v1.5 — BULLETPROOF DOWNLOAD ("make sure it downloads") ──
   Old behaviour: a bare anchor click. For cross-origin links (Drive) the
   `download` attribute is IGNORED by browsers, so a PDF opened in-tab
   instead of saving — the "download button does not work" complaint.

   New strategy, three layers so something ALWAYS saves:
     1) FETCH → BLOB → a[download]. Works for the school PC bridge
        (same-origin) and any CORS-friendly source. A blob: URL always
        honours `download`, even cross-origin — a guaranteed real save
        with the exact filename, zero navigation.
     2) ANCHOR with target=_blank. For Drive (uc?export=download answers
        with Content-Disposition: attachment) the click opens a NEW
        browser tab / external browser — Android hands it to the system
        download manager, iPhone shows the download sheet. The user sees
        the file save in "another app".
     3) LAST RESORT — window.open, else navigate this tab.
   Toasts narrate every step so the teacher knows what just happened. */
async function downloadFile(url, filename) {
  const u = driveDlUrl(url);
  const nm = String(filename || '').trim();
  /* 1 — blob path (best: a real save, correct name, nothing navigates) */
  try {
    const res = await fetch(u, { mode: 'cors', credentials: 'omit', cache: 'no-store' });
    if (res && res.ok) {
      const blob = await res.blob();
      if (blob && blob.size > 0) {
        const obj = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = obj;
        if (nm) { try { a.download = nm; } catch (e0) {} }
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { try { a.remove(); URL.revokeObjectURL(obj); } catch (e1) {} }, 30000);
        toast(nm ? t('dlSaved', { n: nm }) : t('dlStartedGeneric'), 'ok');
        appLog('info', 'download: saved via blob — ' + (nm || u));
        return true;
      }
    }
  } catch (e) { /* cross-origin without CORS → layer 2 */ }
  /* 2 — open in a NEW tab / another app: the system download manager or
     the external browser takes over and the file actually saves */
  try {
    const a = document.createElement('a');
    a.href = u;
    if (nm) { try { a.download = nm; } catch (e2) {} }
    a.target = '_blank';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { a.remove(); } catch (e3) {} }, 4000);
    toast(nm ? t('dlStarted', { n: nm }) : t('dlStartedGeneric'), 'ok');
    appLog('info', 'download: opened in a new tab — ' + (nm || u));
    return true;
  } catch (e4) { /* fall through to layer 3 */ }
  /* 3 — last resort */
  const win = window.open(u, '_blank');
  if (!win) location.href = u;
  toast(t('dlTabHint'), 'warn');
  appLog('warn', 'download: fallback navigation — ' + (nm || u));
  return true;
}
function openPortal() {
  /* v1.3 — THE identity moment. The first time a teacher opens the portal
   * from the app they are asked for their teacher code (كود المعلم) ONCE.
   * It is checked against the Teacher sheet on the server, saved on this
   * phone, and from then on the portal, the notifications and "My classes"
   * all link automatically — everyday use never sees this dialog again. */
  if (!notifTeacherId()) { teacherCodeDialog(() => openPortal()); return; }
  /* v1.2: link the portal session to this teacher (portal login ID only —
   * the name is extra info, never used for matching).
   * v1.2.1: the URL now ALSO carries osid = OneSignal USER id and
   * push = push subscription id. Code.gs can read them and bind the
   * OneSignal object to the real logged-in teacher FROM THE PORTAL side
   * (notifyPortalLogin_), without trusting the PWA at all. */
  let u = portalUrl();
  const id = notifTeacherId();
  const nm = notifCurrentName();
  let osid = '', push = '';
  try {
    if (window.OneSignal && window.OneSignal.User) {
      osid = String(window.OneSignal.User.onesignalId || '');
      push = String((window.OneSignal.User.pushSubscription && window.OneSignal.User.pushSubscription.id) || '');
    }
  } catch (e0) {}
  if (!window.OneSignal) { try { loadOneSignal(); } catch (e1) {} }  /* ready for next open */
  const extra = [];
  if (osid) extra.push('osid=' + encodeURIComponent(osid));
  if (push) extra.push('push=' + encodeURIComponent(push));
  if (id) extra.push('teacher=' + encodeURIComponent(id));
  if (nm) extra.push('name=' + encodeURIComponent(nm));
  extra.push('src=rlsapp');
  u += (u.indexOf('?') === -1 ? '?' : '&') + extra.join('&');
  const win = window.open(u, '_blank');
  if (!win) location.href = u;
}
document.addEventListener('click', (e) => {
  const p = e.target.closest && e.target.closest('#portalBtn');
  if (p) { e.preventDefault(); openPortal(); return; }
  const b = e.target.closest && e.target.closest('.tree-file .dlbtn');
  if (b) {
    const row = b.closest('.tree-file');
    const u = row && (row.getAttribute('data-href') || row.getAttribute('href'));
    if (u) {
      e.preventDefault(); e.stopPropagation();
      const nm = row.querySelector('.fname');
      downloadFile(u, nm ? nm.textContent : '');
    }
    return;                                  /* local rows: no data-href -> anchor download runs */
  }
}, true);
function sortPref() { try { return localStorage.getItem(LS_SORT) === 'asc' ? 'asc' : 'desc'; } catch (e) { return 'desc'; } }
function sortTs(arr, getTs) {
  const p = sortPref() === 'asc' ? 1 : -1;
  return arr.slice().sort((a, b) => ((getTs(a) || 0) - (getTs(b) || 0)) * p ||
    String(a.name || '').localeCompare(String(b.name || '')) * p);
}
function fmtTs(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return d.toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short' }) +
      ' ' + d.toLocaleTimeString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  } catch (e) { return ''; }
}
function renderAllLists() {
  if (MODE === 'tfiles') { refreshBrowse(true); return; }
  if (MODE === 'print') {
    const nm = sanitizePrinterName($('printerName').value);
    if (nm && printFilesCache[nm]) renderPrintList(nm, printFilesCache[nm], 'cached');
    return;
  }
  const g = $('grade').value;
  if (g && gradeFileCache[g]) renderExistingList(gradeFileCache[g], 'cached');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('.sortbtn');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  try { localStorage.setItem(LS_SORT, sortPref() === 'asc' ? 'desc' : 'asc'); } catch (err) {}
  renderAllLists();
});
function restoreSections() {
  try {
    const s = JSON.parse(localStorage.getItem(LS_SECTIONS) || 'null');
    if (!s) return;
    if (s.e === false) $('existingSection').removeAttribute('open');
    if (s.b === false) $('browseSection').removeAttribute('open');
    if (s.p === false) $('printFilesSection').removeAttribute('open');
  } catch (e) {}
}
restoreSections();
setTimeout(restoreSections, 400);           /* Chrome re-opens <details> after reload — re-assert */
window.addEventListener('pageshow', restoreSections);
function saveSections() {
  try {
    localStorage.setItem(LS_SECTIONS, JSON.stringify({
      e: $('existingSection').open, b: $('browseSection').open, p: $('printFilesSection').open
    }));
  } catch (e) {}
}
['existingSection', 'browseSection', 'printFilesSection'].forEach((id) => {
  const el = document.getElementById(id);
  if (el) el.addEventListener('toggle', saveSections);
});
/* stall watchdog: abort uploads with no progress for 45s so they can be retried/removed */
setInterval(() => {
  const now = Date.now();
  files.forEach((f) => {
    if (f.status === 'up' && f.lastSpeedTime && now - f.lastSpeedTime > 45000) {
      f.lastSpeedTime = 0;
      try { if (f.xhr && f.xhr.readyState !== 4) f.xhr.abort(); } catch (e) {}
    }
  });
}, 10000);
function updateVerLine() {
  const el = document.getElementById('verLine');
  if (!el) return;
  const d = (typeof CFG !== 'undefined' && CFG && CFG.version) ? String(CFG.version) : '?';
  el.textContent = t('verLineTxt', { v: APP_VERSION, d: d });
}

const QUEUE_DB_NAME = 'rls-queue-db';
const QUEUE_STORE   = 'pendingFiles';

/* share-target DB (same names as previous PWA version → pending shares survive updates) */
const SHARE_DB_NAME = 'watodrive-share-db';
const SHARE_STORE   = 'pending-files';

/* ───────── i18n ───────── */
const T = {
  en: {
    appTitle: 'RLS Uploader',
    appSub: 'Send files to the school Drive folders',
    quickPicks: 'Quick picks',
    clearAll: 'Clear all',
    clearAllConfirm: 'Clear all quick picks?',
    step1: '1 · Choose where to upload',
    step2: '2 · Add your files',
    step3: 'Tap "Start Upload" below',
    grade: 'Grade',
    subject: 'Subject',
    subfolder: 'Sub-folder (optional)',
    subfolderHint: 'Leave blank to upload to the subject folder directly.',
    type: 'Where should it go?',
    notes: 'Notes (optional)',
    notesPlaceholder: 'Any note for the teacher',
    optChoose: '— Please choose —',
    optLevel: 'Level only',
    optLanguage: 'Language only',
    optBoth: 'Both Level & Language',
    recommended: 'Recommended',
    subjectRoot: '— Subject root —',
    addNew: 'Add new…',
    newSubfolderPrompt: 'New sub-folder name:',
    destHdr: 'Upload destination — saved for next time',
    fullPathLbl: 'Full file path',
    fullPathPending: 'Choose a destination above to see the full path.',
    autoTagTitle: 'Auto-tag filenames',
    autoTagDesc: 'Adds a location code so files are easy to spot on Drive.',
    autoTagPreview: 'Preview:',
    dropTitle: 'Tap here to add your files',
    dropDesc: 'or drag & drop · any size · any type',
    startUpload: 'Start Upload',
    startUploadN: 'Start Upload ({n})',
    cancelAll: '✕ Cancel All Uploads',
    cancelAllConfirm: 'Cancel all uploads and remove pending files?',
    filesHere: 'Files already here',
    loadingFiles: 'loading…',
    badgeLive: 'live',
    badgeCached: 'cached',
    noFilesYet: 'No files here yet — be the first to upload!',
    filesIn: '{s} in {g}',
    filesInCount: '{s} in {g} ({n})',
    level: 'Level',
    language: 'Language',
    waiting: 'Waiting',
    uploadingSt: 'Uploading',
    uploaded: '✓ Uploaded',
    failed: 'Failed',
    cancelled: '✕ Cancelled',
    alreadyThere: '✓ Already on Drive',
    configError: 'Could not reach the school server: {e}',
    gradeRequired: 'Please pick a grade first',
    subjectRequired: 'Please pick a subject first',
    typeRequired: 'Please choose where it should go (Level / Language / Both)',
    printNameRequired: 'Please enter your name first',
    uploadingTo: 'Uploading to: {paths}',
    uploadSuccess: '{n} file(s) uploaded successfully',
    uploadPartial: '{n} ok, {m} failed',
    uploadCancelled: 'Uploads cancelled',
    failedOne: '{n} — {e}',
    subjectRecommended: '{s} is usually uploaded to both Level and Language. You can change this below if needed.',
    subjectMustPick: 'Please choose where to upload {s} below (Level / Language / Both).',
    subjectName_ar: 'Arabic',
    subjectName_en: 'English',
    subjectName_fr: 'French',
    subjectName_ma: 'Math',
    subjectName_qu: 'Quran',
    subjectName_re: 'Religion',
    subjectName_sc: 'Science',
    subjectName_ic: 'ICT',
    subjectName_ss: 'Social Studies',
    pickFirst: 'Pick a destination first',
    willGoTo: 'Will go to',
    modeSubDrive: 'Google Drive · internet',
    modeSubPc: 'PC · school Wi-Fi',
    restoredN: 'Restored {n} pending file(s) — tap Start Upload to send them.',
    sharedReceived: 'Received {n} shared file(s)! Pick a destination above, then tap Start Upload.',
    shareFailed: 'Sorry — the shared file(s) could not be received. Please open the app and add them manually.',
    iosBanner: 'iPhone / iPad: iOS cannot show this app in the share sheet. Open RLS Upload and use "Add files" — it works with Photos, Files and everything else.',
    modeSchool: 'School Data',
    modePrint: 'Print',
    modeTfiles: 'Teacher Files',
    modeSfiles: 'School Files',
    tfilesFolderLabel: 'Teacher Files',
    sfilesFolderLabel: 'School Files (PC)',
    lblServer: 'Send to PC / server',
    serverHint: 'Pick which PC on the school Wi-Fi gets the files — edit the list in Settings.',
    browseTitle: 'Files on the PC',
    scopeMine: 'My folder',
    otaHint: 'Your key — type it on any device in Teacher Files to open your folder',
    codePlaceholder: 'Enter a code (e.g. K7QM2P)',
    codeGo: 'Open',
    codeOk: 'Opened folder: {n}',
    codeBad: 'Code not found on this PC',
    otaCopied: 'Code copied',
    scopeSchool: 'School files',
    noServer: 'No PC server configured — add one in Settings.',
    srvDown: 'PC not reachable — the file is queued and will send automatically when the PC is back on the Wi-Fi.',
    srvDownHttp: 'From this online (https) app, phones block direct sends to http:// PCs. Your file is queued. On school Wi-Fi: open the PC app (button below), or allow "Insecure content" for this site (Chrome → ⋮ → Site settings) — queued files then send by themselves.',
    openServerApp: 'Open PC app',
    queuedShort: 'queued',
    browseEmpty: 'Nothing here yet.',
    browseErr: 'Could not reach the PC.',
    pairBtn: 'Pair a phone', pairBtnT: 'Open the QR pairing screen on this PC',
    srvSwitched: 'PC address not reachable — switched to This PC. Send again.',
    sentBefore: 'sent before',
    selOne: 'Select', bulkN: '{n} selected',
    selMove: 'Move to…', selDelete: 'Delete to _trash',
    delConfirm: 'Move {n} file(s) to the _trash folder? (recoverable)',
    movedN: 'Moved {n} file(s)', delN: 'Deleted {n} file(s) → _trash',
    moveTitle: 'Move {n} file(s) — choose a folder', moveHereBtn: 'Move here',
    noSubFolders: 'No subfolders here',
    searchPh: 'Search in this folder and its subfolders…',
    searching: 'Searching…', noResults: 'No matching files',
    resultsN: '{n} file(s) found',
    setSrvHd: 'PCs / servers on the school Wi-Fi',
    srvAddLbl: 'Add PC / server',
    srvNote: 'Phones reach these over the school Wi-Fi — use the address the bridge prints when it starts, e.g. <b>http://192.168.1.50:8080</b>. The PC must run <b>Start-RLS-Bridge.bat</b>. Opening the app from a PC (http://…:8080) adds that PC automatically.',
    setNameHd: 'Your name (Teacher Files & Print)',
    setNameNote: 'Teacher Files uploads go into your own folder with this name. Saved on this phone only.',
    setTokHd: 'PC bridge token',
    setTokNote: 'Must match the token written at the top of bridge.ps1 on the PC.',
    setGasHd: 'School Data — Apps Script URL (advanced)',
    setGasNote: 'Used for School Data and Print (Drive). Only change it if you deploy a new Apps Script.',
    setSaveLbl: 'Save settings',
    setCancelLbl: 'Close',
    setSaved: 'Settings saved ✓',
    notifHd: 'Notifications',
    notifEnableLbl: 'Enable notifications',
    notifDisableLbl: 'Turn off',
    notifTestLbl: 'Send me a test',
    notifAdminLbl: 'Admin — send & schedule',
    notifUrlLbl: 'Notifications server (Apps Script URL)',
    notifTokenLbl: 'Admin token',
    notifAudLbl: 'Send to',
    notifAudAll: 'Everyone',
    notifModeAll: 'Everyone',
    notifModeGrades: 'Grades',
    notifModeClasses: 'Classes',
    notifModeNames: 'People',
    notifModeSegs: 'Segment',
    notifNoGrades: 'No grades yet — they appear here once teachers register from the app',
    notifNoClasses: 'No classes yet — they appear here once teachers register from the app',
    notifNoSegs: 'No segments found — build one in the OneSignal dashboard (Audience → Segments)',
    notifRegEmpty: 'Nobody registered yet — teachers appear here after they enable notifications in the app',
    notifRegInfo: '{n} teacher(s) enabled · grades: {g} · classes: {c}',
    notifNeedGroup: 'Pick at least one chip for the target you chose',
    notifTitlePh: 'Title — e.g. Science session tomorrow 10 AM',
    notifMsgPh: 'Message — e.g. Bring your lab notebook. Room 4.',
    notifWhenLbl: 'Schedule for (empty = send now)',
    notifSendLbl: 'Send now',
    notifSchedLbl: 'Schedule',
    notifQueueLbl: 'Refresh queue',
    notifQueueEmpty: 'Nothing scheduled or sent yet',
    notifStatusOn: 'On — this phone will receive notifications ✓',
    notifStatusBlocked: 'Blocked in the browser — Android: tap the icon left of the address bar → Site settings → Notifications → Allow, then press Enable again. iPhone: re-add the app to the Home Screen and allow.',
    notifStatusOff: 'Off — turn on to get session reminders and announcements',
    notifStatusHttp: 'Push works in the installed app over HTTPS — not on this Wi-Fi preview',
    notifStatusStale: 'Enabled — but this browser lost its push subscription. Press "Enable notifications" once to repair it (silent, one second).',
    notifNote: 'Get session reminders and school announcements here — even when the app is closed. iPhone: install the app to the Home screen first, then enable.',
    notifOnToast: 'Notifications are ON ✓',
    notifOffToast: 'Notifications turned off',
    notifWaitToast: 'Saved — you will get notifications once the browser confirms',
    notifFail: 'Could not enable',
    notifTestSent: 'Test notification sent — check your phone',
    notifZeroHint: 'No device answered — press "Enable notifications" first, wait for the ✓, then test again.',
    notifTestOldBackend: 'The server still runs the OLD backend, where the test wrongly asked for the admin token. Replace BOTH backend files (WeekSchedule.gs + Notifications.gs from SETUP-v1.4.3) and deploy a new version — then the test needs NO token at all.',
    notifMgrLbl: 'Open the message manager',
    notifNeedToken: 'Enter the admin token first',
    notifNeedText: 'Write a title or a message first',
    notifNeedDate: 'Pick the date & time to schedule',
    notifBadDate: 'Pick a time in the future',
    notifSentTo: 'Delivered to {n} device(s) — see OneSignal dashboard for details',
    notifScheduled: 'Scheduled ✓ OneSignal will fire it at the chosen time — no PC, no internet needed at school',
    notifCancelDone: 'Canceled ✓',
    notifPendLbl: 'waiting',
    notifAudHint: 'Pick Everyone, or tap names for a targeted send',
    notifSending: 'Sending…',
    notifDiagLbl: 'Diagnose',
    diagHd: 'Diagnostics — every line must be ✓:',
    diagHttpsOk: 'HTTPS secure connection',
    diagHttpsBad: 'Not HTTPS — open the app at https://rlsschools.github.io',
    diagPermGranted: 'Browser permission: allowed',
    diagPermDefault: 'Browser permission: not asked yet — press Allow on the browser prompt',
    diagPermDenied: 'Browser permission: BLOCKED — Android: tap the icon left of the address bar → Site settings → Notifications → Allow; iPhone: remove the app from the Home Screen and re-add it, then allow notifications',
    diagIosHint: 'iPhone: open the app from the Home screen icon (Add to Home Screen first) — push does not work from a normal Safari tab',
    diagSdkNotLoaded: 'OneSignal SDK did not load — check internet, then reload the app',
    diagOsNoId: 'OneSignal: not registered yet — press Enable once',
    diagSubOk: 'Push subscription: active ({id})',
    diagSubNo: 'Push subscription: not found — tap Enable notifications and press Allow, then Diagnose again',
    diagSwOk: 'Service worker: {n} registered ({urls})',
    diagSwMissing: 'Service worker: none — open the app once with internet',
    diagBackendOk: 'Apps Script server: v{v} · app id {app} · REST key {rk}',
    diagBackendErr: 'Apps Script server error: {e}',
    diagNoRestKey: 'OneSignal REST key is MISSING on the server — paste it in Notifications.gs (ONE_SIGNAL_REST_KEY), then Deploy → Manage deployments → New version',
    diagOldBackend: 'OLD backend — in the Apps Script editor make sure doPost routes view=notify to notifyDoPost (NOT notifyDoGet), then Save, then Deploy → Manage deployments → New version',
    diagLocalOn: 'App switch',
    diagSwitchHint: 'press Enable notifications to subscribe',
    diagSheetOk: 'NotifyUsers sheet: row saved ✓ OneSignal ID stored (last seen {d})',
    diagSheetNoOsid: 'NotifyUsers sheet: row exists but the OneSignal ID is missing — press Enable, then Diagnose again',
    diagSheetNone: 'NotifyUsers sheet: no row for you yet — press Enable notifications once, then Diagnose again',
    diagSheetErr: 'NotifyUsers sheet check failed: {e}',
    diagAlias: 'Send key (external ID): {a}{fb}',
    diagTtLinked: 'Timetable: linked to teacher {id} — {n} sessions/week',
    diagTtNone: 'Timetable: no teacher matched — the portal login ID must equal an ID in the Teacher sheet',
    diagTtNext: 'Next class: {x}',
    notifBlkTitle: 'Notifications are blocked',
    dlgOk: 'OK',
    notifRemindLbl: 'Schedule class reminders (tomorrow)',
    myClHd: 'My classes — this week',
    myClToday: 'Today',
    myClNeedName: 'Type your name in Settings first.',
    myClNeedId: 'Add your teacher code first — open the portal from the app or press Enable notifications; it is asked once and saved.',
    myClNone: 'No classes found for this ID — make sure it matches the Teacher sheet at school.',
    myClTestLbl: 'Test my class reminder (school server)',
    myClTestSent: 'TEST reminder sent — check your phone',
    mySchedLbl: 'My schedule',
    mySchedSub: 'This week’s classes',
    mySchedTitle: 'My schedule — this week',
    /* v1.5 — clear timetable + local saved copy */
    myClSaved: 'Saved on this phone · updated {d}',
    myClOffline: 'Offline — showing your saved timetable · updated {d}',
    myClNow: 'NOW',
    myClNext: 'NEXT',
    /* v1.5 — notification status card titles */
    notifStateOn: 'Notifications are ON',
    notifStateOff: 'Notifications are OFF',
    notifStateStale: 'Needs a one-tap repair',
    notifStateBlocked: 'Blocked by the browser',
    notifStateHttp: 'Preview mode — no push here',
    /* v1.5.1 — settings top bar + phone-side offline reminders */
    setTopTitle: 'Settings',
    remTrig: '{n} class reminder(s) armed — the browser alarm, this app and the phone’s background worker all fire them at class time, with or without internet. For an alarm that rings even with the app fully closed, add them to your phone calendar (button below).',
    remOpen: '{n} class reminder(s) armed — they fire while the app is open or running in the background, with or without internet. For an alarm that rings even with the app fully closed, add them to your phone calendar (button below).',
    remOff: 'Phone reminders are off — they are armed automatically once notifications are allowed',
    remNone: 'No upcoming classes left to arm right now',
    remNotifTitle: 'Class reminder',
    /* v1.5.2 — offline reminder self-test + dual channel */
    remTestHd: 'Test the offline reminder',
    remTestInLbl: 'Fire after',
    remTestLbl: 'Arm test reminder',
    remTestCancelLbl: 'Cancel test',
    remTestArmed: '<b>Test armed ✓</b> — the notification fires at {t} (in {s}).',
    remTestChanTrig: 'Channel: browser alarm — fires even offline, even with the app closed (as long as the browser is on).',
    remTestChanTimer: 'Channel: in-app timer — fires even offline while the app is open on this phone.',
    remTestFired: '<b>Fired at {t} ✓</b> — if a notification appeared just now, offline reminders work on this phone. No internet was used.',
    remTestNeedPerm: 'Turn notifications on first (press “Enable notifications”), then arm the test.',
    remTestArmedToast: 'Test armed — the notification pops in {s}',
    remTestNotifTitle: 'Test — offline reminder',
    remTestNotifBody: 'It works! This phone fires its own reminders even without internet.',
    remDualNote: 'Two channels team up: the school server pushes reminders over the internet (OneSignal), and this phone fires its own offline reminders from the saved timetable — so reminders arrive with or without internet.',
    remMissedBody: 'Missed class reminder',
    /* v2.0.0 — DIRECT-TO-CALENDAR ONLY: one small file → ALL classes →
     * the calendar app itself. The old per-class quick-add links are
     * GONE on purpose: Google puts its DEFAULT alert there (often 10
     * or 30 minutes), never the school's rule — the “30 before” the
     * school kept seeing came from exactly that path. */
    gcalBtn: 'Calendar options — add all / remove all',
    gcalHd: 'My classes → phone calendar',
    gcalCount: '{n} weekly classes in your saved timetable:',
    gcalNone: 'No saved classes yet — open “My schedule” once while the internet is on, then come back here.',
    gcalIcsBtn: 'One file — all classes (.ics)',
    gcalIcsHintIos: 'iPhone: the share sheet opens — scroll to CALENDAR → “Add All”. If you saved it in Files instead: open Files → tap the file → “Add All”.',
    gcalIcsHintAnd: 'Android: the file downloads — open it from the notification (or Files app) and Google Calendar imports ALL classes in one step.',
    gcalIcsHintPc: 'PC: open the downloaded file — it imports into Google Calendar / Outlook / Apple Calendar.',
    gcalIosNoShare: 'Saved: rls-class-alarms.ics — open the Files app, tap the file → “Add All”',
    gcalAfterChange: 'Timetable changed? Add the classes again — same classes are UPDATED, not duplicated.',
    /* v1.6.0 */
    icsHd: 'Guaranteed phone alarm',
    icsNote: 'A website cannot wake a phone at an exact minute — your phone’s CALENDAR can, with no internet and no app open. Add your classes once: each one repeats every week until the term end, with YOUR reminder times (Settings → Reminder before class), and rings even when this app is closed. Do it again after a timetable change.',
    icsLbl: 'One file — all classes (.ics)',
    icsNone: 'Open “My schedule” once while online first — then the alarms can be built from the saved timetable.',
    icsDone: 'Saved {n} weekly classes — open the file to add them to your calendar',
    icsFail: 'Could not create the calendar file',
    /* v1.8.0 — the EASY manual way: one file, no accounts, no approvals */
    calEasyBtn: 'Add ALL my classes at once — opens the calendar app',
    calEasyNote: 'One tap: the calendar app opens with EVERY class already filled in — all weeks until term end, each with its own reminder time. Press Save / Add-all there once and you are done. No account, no approval, works offline.',
    calAddShort: 'Add ALL to calendar',
    calRemoveShort: 'Remove all',
    calRemoveBtn: 'Remove all my class alarms',
    calRemoveNote: 'Makes a remove-file with the SAME classes — importing it deletes them from your calendar. iPhone tip: if you added them into their own “RLS classes” calendar, just delete that calendar instead.',
    calRemoveDone: 'Remove-file saved — open it (Files → tap the file → Add/Import) and the classes will be deleted from your calendar',
    calRemoveNone: 'No class alarms were exported from this phone yet — nothing to remove',
    calUpdBanner: 'Your timetable changed — the alarms you added to your calendar are outdated.',
    calUpdBtn: 'Update calendar alarms',
    calUpdDone: 'Update file saved — open it to refresh your calendar: changed classes are UPDATED, removed ones are deleted — nothing duplicates',
    calToastChanged: 'Timetable changed — update your calendar alarms (Settings → My classes)',
    icsRemind: 'alarm {n} min before (school rule)',
    icsTerm: 'repeats weekly until {d} — term end from the school settings',
    icsTermNoCfg: 'repeats weekly for {n} weeks',
    breakBefore: 'break before this class',
    comeEarly: 'come {n} min early',
    actCall: 'Call',
    actCopy: 'Copy',
    copied: 'Phone number copied ✓',
    calling: 'Opening the dialer…',
    phLbl: 'My phone number (so the school can reach me)',
    phNote: 'Asked once together with your teacher code. The school keeps it to call you — your own number is never shown inside your reminders; only a special teacher sees the class teachers’ numbers.',
    phPh: 'e.g. 01001234567',
    phSaved: 'Phone number saved ✓',
    phBad: 'Enter a valid number — 7 to 15 digits, “+” allowed',
    phBtn: 'Save number',
    phonesBtn: 'Teachers’ phone numbers',
    phonesTitle: 'Teachers’ phone numbers — tap a number to call, long-press to copy',
    phonesNone: 'No numbers saved yet — teachers are asked for theirs when they enter their code',
    phonesErr: 'Could not load the numbers — check the server URL and token',
    /* v1.9.0 — reminder times the teacher controls (3 min normal / 10 min after a break) */
    remLeadHd: 'Reminder before class',
    remLeadNLbl: 'Normal class (min before)',
    remLeadBLbl: 'After a break (min before)',
    remLeadSave: 'Save reminder times',
    remLeadSaved: 'Saved ✓ — the calendar file and this phone’s offline reminders now use these times. Already added your classes to the calendar? Tap “Add all” once more to refresh the alarms.',
    remLeadNote: 'You choose how early the alarm comes: normal classes {n} min before; right after a break (like the prayer break) {b} min before — or the school’s “come early” minutes when the school sets more.',
    remLeadBad: 'Enter whole minutes from 0 to 120',
    /* v1.9.0 — special teachers (responsible for several classes) */
    spHd: 'Special teacher — my classes',
    spNote: 'You are responsible for these classes. Tap a number to CALL the class teacher, or copy it — handy when a student is late or you need the class fast.',
    spContact: 'Class teacher',
    spSessions: '{n} sessions/week',
    spNoPhone: 'no number yet',
    spErr: 'Could not load your classes — will retry on the next open',
    admSpecialLbl: 'Special teachers — assign classes',
    admSpecialHd: 'Special teachers — responsible for classes',
    admSpecialIntro: 'Enter a teacher code and the classes that teacher is responsible for (up to 3). That teacher gets one reminder per class at each class’s time, each carrying the class teacher’s name and phone — ready to call or copy. Leave the classes empty to remove.',
    admSpecialPh: 'Teacher code — e.g. T-1023',
    admSpecialClsPh: 'Classes — comma separated, e.g. G7A, G7B, G8C',
    admSpecialSave: 'Save',
    admSpecialSaved: 'Saved: {id} → {c}',
    admSpecialCleared: 'Removed: {id}',
    admSpecialNone: 'No special teachers yet — enter a code and its classes above, then Save',
    admSpecialErr: 'Could not save — check the admin token and the notifications server URL',
    admSpecialRow: '{id} → {c}',
    calRules: 'Reminder rule: normal {r} min before{brk} · weekly until {d}',
    calWeeks: 'Covers {n} weeks — every school week until {d} (term end). After that: add once more for the new term.',
    calPushWeeks: 'Push reminders: the school server re-schedules EVERY school week by itself — nothing for you to manage; the calendar file covers the whole term at once.',
    diagIcsState: 'Calendar alarms: {n} exported from this phone · built from {f}',
    diagIcsFresh: 'the CURRENT timetable',
    diagIcsStale: 'an OLDER timetable — press “Update calendar alarms”',
    diagIcsNone: 'Calendar alarms: not exported from this phone yet',
    diagRefreshLbl: 'Refresh',
    diagSubOffByUser: 'Notifications are switched OFF in the app — press Enable notifications',
    diagSubRepaired: 'Push subscription was lost — repaired just now ✓',
    diagSubBrowser: 'Push subscription: active in the browser ({h}); OneSignal is still syncing — reminders work',
    diagSubWait: 'Push subscription: waiting for you to press Allow on the browser prompt',
    diagRemArmed: 'Offline reminders: {n} armed from the saved timetable · next {x}',
    diagRemNoneUp: 'Offline reminders: nothing upcoming in the saved timetable',
    diagRemNoCache: 'Offline reminders: no saved timetable yet — open “My schedule” once while online',
    diagPeriodic: 'Background wake-ups: {s}',
    diagCal: 'Guaranteed offline alarm: add your classes to the phone calendar (Settings → My classes). It is the only alarm that rings with the app fully closed.',
    /* v1.5.3 — guaranteed-visible fire + capability line */
    remTestEvenHidden: 'When it fires you get ALL of: the notification (if the OS allows), a big alarm banner inside the app, a vibration and a chime — so you always see something.',
    capsThis: 'This device:',
    capsTrig: 'browser alarm — fires offline, app closed OK',
    capsTimer: 'in-app timer — fires offline while the app is open (keep the screen on for the test)',
    capsPush: 'server push — fires when online, even app closed',
    capsNone: 'This browser cannot show notifications at all — allow notifications or install the app first.',
    capsIosTab: 'iPhone: install the app first — tap for the steps',
    /* v1.5.3 — iPhone install dialog */
    iosInstTitle: 'Install on iPhone / iPad',
    iosInstWhy: 'iOS shows no “Install” button and blocks notifications inside a normal Safari tab. The fix takes 30 seconds — add the app to the Home Screen, then everything (notifications, offline reminders, the test) works inside the installed app (iOS 16.4 or newer):',
    iosInstS1: 'Open this site in Safari: rlsschools.github.io (not in the Chrome or Gmail in-app browser).',
    iosInstS2: 'Tap the Share button — the square with the arrow pointing UP, in Safari’s bottom toolbar.',
    iosInstS3: 'Scroll down the share sheet and tap “Add to Home Screen”.',
    iosInstS4: 'Tap “Add”. The RLS icon now sits on your Home Screen like a real app.',
    iosInstS5: 'Always open the app from THAT icon. Inside it: Settings → Enable notifications. Done — reminders now work.',
    /* v1.5.3 — enable flow feedback */
    notifEnabling: 'Enabling…',
    notifOsTimeout: 'OneSignal did not load within 15 s — check the internet (or the school Wi-Fi blocking cdn.onesignal.com), then press Enable again.',
    /* v1.5 — bulletproof download toasts */
    dlSaved: 'Saved: {n} — check your Downloads',
    dlStarted: 'Downloading: {n} — opened in a new tab so it saves for sure',
    dlStartedGeneric: 'Download started — opened in a new tab so it saves for sure',
    dlTabHint: 'If nothing saved, allow pop-ups for this site or check your Downloads folder',
    ftPriv: 'Privacy Policy',
    ftTerms: 'Terms of Service',
    notifIdLbl: 'Teacher code',
    notifIdPh: 'e.g. T-1023',
    notifIdNote: 'Your code from the school — the same one you log into the teacher portal with. Asked once on this phone; after that notifications, your classes and the portal link automatically. The real name comes from the school sheet.',
    tcTitle: 'Teacher code',
    tcNote: 'Enter your teacher code from the school — the same code you log into the teacher portal with. You do this once on this phone.',
    tcPh: 'Teacher code…',
    tcSave: 'Save',
    tcCancel: 'Cancel',
    tcChecking: 'Checking the code…',
    tcOk: 'Saved ✓ {n}',
    tcBad: 'Wrong code — ask the school admin for your teacher code.',
    tcOffline: 'No internet — the code was saved and will be checked automatically on the next open.',
    tcOldBackend: 'The server is still on the old version — update Notifications.gs to v1.3, then try again.',
    tcEmpty: 'Type your teacher code first.',
    tcStatOk: 'Verified ✓ {n} — linked to the school sheet.',
    tcStatUnver: 'Saved — not verified yet (checked automatically when internet is available).',
    notifPreviewLbl: 'Preview messages for a day',
    notifPreviewDateLbl: 'Preview date — pick any day to see its exact messages (empty = tomorrow)',
    notifForceLbl: 'Force schedule now (today)',
    notifPreviewNone: 'No class reminders for {d}.',
    notifPreviewCount: '{n} reminders would be sent for {d} — {min} min before each class:',
    wsLbl: 'Week engine — whole week auto-scheduled',
    wsStatusBtn: 'Week status',
    wsBuildBtn: 'Build week now',
    wsBuildStarted: 'Week {w}: build started ✓ — the engine schedules every batch by itself (a few minutes). Check Week status or the Events tab.',
    wsBuildNextBtn: 'Build NEXT week',
    wsPlanCount: '{n} message(s) scheduled for week {w} — the exact texts OneSignal will fire:',
    wsPlanNone: 'Nothing scheduled for week {w} yet — the build may still be batching; press Week status again in a minute.',
    wsPlanFetching: '<span style="opacity:.75">Checking what was created…</span>',
    wsDisabledNote: 'The week engine owns scheduling now — this button is not needed. Use the Week engine buttons (or nothing at all: it runs itself).',
    diagNoTid: 'No teacher code saved yet — open the portal from the app (or press Enable notifications) and you will be asked once.',
    myClLoading: 'Loading your timetable…',
    myClErr: 'Could not load the timetable',
    myClRefresh: 'Refresh',
    myClNote: 'Your weekly sessions from the school timetable. A reminder arrives before each class — at the school’s own alert rule.',
    myClSched: 'Scheduled {n} class reminders for {t} teacher(s) — {d}',
    myClAlready: 'Reminders for {d} were already scheduled — nothing duplicated.',
    notifOldBackend: ' → fix: Apps Script editor, doPost must call notifyDoPost for view=notify, then Deploy → Manage deployments → New version → Deploy',
    notifBlockedHow: 'Notifications are blocked in the browser. Android: tap the icon left of the address bar → Site settings → Notifications → Allow, then press Enable again. iPhone: open the app from the Home screen icon.',

    teacherRequired: 'Please enter your name first',
    printFolderLabel: 'Print',
    printHelloBack: 'Welcome back, {n}',
    printHelloNew: 'What should we call you?',
    printNamePlaceholder: 'Your name',
    printNameHint: 'Saved in this browser — you only type it once.',
    printPathLbl: 'Will save to:',
    printPathPlaceholder: '(your name)',
    printDropTitle: 'Tap to add files to print',
    printDropDesc: 'or drag & drop · any size · any type',
    dropTitleTf: 'Tap here to add your files',
    step2Tf: 'Add your files',
    printFilesHere: "Files in {n}'s folder",
    printFilesIn: "Files in {n}'s folder ({c})",
    noPrintFiles: 'Nothing here yet — upload something!',
    switchModeConfirm: 'Switch modes? Your current file queue will be cleared.',
    switchWhileUploading: 'Please wait for uploads to finish or cancel them first.',
    step2Print: 'Add files to print',
    step3Print: 'Tap "Start Upload" below',
    cancelOne: 'Cancel',
    removeOne: '✕',
    pickFiles: 'Choose files',
    wizDest: 'Destination',
    clearDone: 'Clear finished',
    /* v2.9 */
    pcNotThere: 'The PC ({u}) is not answering. Check that the bridge window is open on the PC, then try again.',
    stallErr: 'Upload stalled — the PC stopped responding. Everything was reset; please try again.',
    diagEmpty: 'Nothing logged yet — actions will appear here.',
    diagCopied: 'Log copied',
    diagTitle: 'Diagnostics log',
    diagCopy: 'Copy',
    diagClear: 'Clear',
    diagNote: 'Every step is recorded here — server checks, uploads, notifications, reminders, errors — with the date and time. Lines are cleared automatically after 7 days. If something "doesn\'t work", copy this log and read the last lines.',
    newFolder: 'New folder',
    dlBtn: 'Download',
    nfPh: 'Folder name',
    nfCreated: 'Folder created',
    nfExists: 'A folder with this name already exists (or it was rejected)',
    nfAskName: 'Type a folder name first',
    dlStarting: 'Downloading {n} file(s)… check your Downloads folder',
    dlTooMany: 'Select up to 12 files to download at once',
    instApp: 'Install app',
    instA2hs: 'Install: use your browser menu → "Add to Home screen".',
    nothingDone: 'Nothing to clear',
    srvTestLbl: 'Test the PCs',
    gasTestLbl: 'Test Drive',
    srvColNm: 'Name',
    srvColUrl: 'Address',
    srvColFld: 'Folders',
    srvTesting: 'Testing…',
    srvTestOk: '{n} — bridge {v}, folders ready',
    srvTestPart: '{n} — reachable, folder missing (teacher: {t} · school: {s})',
    srvTestFail: '{n} — not reachable (bridge running?)',
    srvTestBad: '{n} — wrong token',
    gasTesting: 'Testing Drive…',
    gasTestOk: 'Drive connected — "{n}" · {c} grades',
    gasTestFail: 'Drive not reachable — check the Apps Script URL',
    gasTestNeedsUpdate: 'Server reachable, but the Code.gs there is outdated — paste the new gas/Code.gs and deploy a new version.',
    linksNeedUpdate: 'File links appear after you update Code.gs on the server (gas/Code.gs in the kit) — until then names and sizes still show.',
    dlFile: 'Download',
    sortNew: 'Newest first',
    sortOld: 'Oldest first',
    verLineTxt: 'RLS Uploader v{v} — Drive script v{d}',
    rlsLocalHint: 'Tip: the PC bridge also answers at http://rls.local:8080 — see the guide (rls.local section).',
    portalLbl: 'School Portal',
    portalSub: 'Teachers portal — opens in your browser',
    qrLogin: 'QR login — connecting…',
    nameHint: 'Use Firstname Lastname — e.g. Ahmed Ali',
    nameTwoWords: 'Please use your full name: Firstname Lastname (two words)',
    retryFailed: 'Retry failed',
    retryOne: 'Retry',
    resumeAsk: '{n} file(s) from last time are still pending. Upload them now?',
    resumeYes: 'Upload now',
    resumeNo: 'Not now',
    resumeKept: 'Kept in the list — tap Start Upload whenever you are ready.',
    dupInQueue: '{n} file(s) are already in the list. Add them again?',
    dupDone: '{n} file(s) were already uploaded before. Add them again?',
    pairFbMsg: 'This browser cannot reach the school PC directly (mixed-content block). Open the school copy of the app — you stay logged in.',
    pairFbBtn: 'Open the school copy →',
    fbTrying: 'retrying another way…',
    fbDone: '✓ Uploaded (fallback method)',
    gasNoDoPost: 'The school server is missing the upload API (doPost). Open Apps Script → paste the new Code.gs → Save → Deploy → Manage deployments → New version → Deploy.',
    gasHtml: 'Unexpected response from Apps Script. Please re-deploy the latest Code.gs as a new version.',
    netOffline: 'You appear to be offline. Check your connection and try again.',
    ftNote: 'This app uploads into the same Drive folders as',
    gasLink: 'the RLS web app',
    langToggle: 'ع',
    sessionExpired: 'Upload session expired — restarting upload of {n}.',
    unknownErr: 'Something went wrong: {e}',
    /* v21: focus mode + pair modal */
    focusTitle: 'Focus mode',
    focusOn: 'Focus on send & download',
    focusOff: 'Focus off',
    focusHint: 'Focus mode — only Send and Download are shown. Your files go to the folder shown above.',
    focusExit: 'Exit focus',
    focusAuto: 'Focus mode is on — only Send & Download are shown.',
    pairTtl: 'Link your phone',
    pairSub: 'Scan with the RLS app — you are logged in',
    pairS1: 'Open the RLS app on your phone and scan this QR',
    pairS2: 'It opens straight on your own Teacher Files folder',
    pairS3: 'Send files from WhatsApp or the app — they land in your folder on this PC',
    pairFoot: 'No teacher names here. Each teacher scans with their own phone and lands in their own folder.',
    pairAdvBtn: 'Settings',
    pairLblToken: 'Bridge token',
    pairLblPwa: 'App URL (the PWA)',
    pairLblLan: 'PC address — just the IP is fine (e.g. 192.168.1.220)',
    pairSaved: 'Saved on this PC automatically.',
    pairPcOpen: 'Open the PC copy',
    pairPcShow: 'Phone connects to: {u}',
    pairWarnLocal: 'This PC address is localhost — phones cannot use it. Type the PC IP in Settings below.',
    pairNoBridge: 'Cannot detect the PC address — type the PC IP in Settings below.',
    pairFollow: '✓ Connected: {n} — opening the folder here…',
    pairTip: 'Tip (Chrome): open the app on the phone → menu ⋮ → <b>Add to Home screen</b> → install. Then every scan opens the installed app itself — not a browser tab.',
    showPc: 'Show PC (Wi-Fi) options',
    hidePc: 'Hide PC (Wi-Fi) options'
  },
  ar: {
    appTitle: 'RLS Uploader',
    appSub: 'أرسل الملفات إلى مجلدات المدرسة',
    quickPicks: 'اختيارات سريعة',
    clearAll: 'مسح الكل',
    clearAllConfirm: 'مسح كل الاختيارات السريعة؟',
    step1: '1 · اختر مكان الرفع',
    step2: '2 · أضف ملفاتك',
    step3: 'اضغط "ابدأ الرفع" بالأسفل',
    grade: 'الصف',
    subject: 'المادة',
    subfolder: 'مجلد فرعي (اختياري)',
    subfolderHint: 'اتركه فارغًا للرفع إلى مجلد المادة مباشرة.',
    type: 'أين يتم الرفع؟',
    notes: 'ملاحظات (اختياري)',
    notesPlaceholder: 'أي ملاحظة للمعلم',
    optChoose: '— الرجاء الاختيار —',
    optLevel: 'المستوى فقط',
    optLanguage: 'اللغات فقط',
    optBoth: 'المستوى واللغات',
    recommended: 'موصى به',
    subjectRoot: '— المجلد الرئيسي —',
    addNew: 'إضافة جديد…',
    newSubfolderPrompt: 'اسم المجلد الفرعي الجديد:',
    destHdr: 'مكان الرفع — محفوظ للمرة القادمة',
    fullPathLbl: 'مسار الملف الكامل',
    fullPathPending: 'اختر الوجهة بالأعلى لرؤية المسار الكامل.',
    autoTagTitle: 'إضافة وسم للملفات',
    autoTagDesc: 'يضيف رمز الموقع حتى يسهل التمييز على Drive.',
    autoTagPreview: 'معاينة:',
    dropTitle: 'اضغط هنا لإضافة ملفاتك',
    dropDesc: 'أو اسحب وأفلت · أي حجم · أي نوع',
    startUpload: 'ابدأ الرفع',
    startUploadN: 'ابدأ الرفع ({n})',
    cancelAll: '✕ إلغاء الكل',
    cancelAllConfirm: 'إلغاء كل عمليات الرفع ومسح الملفات المعلقة؟',
    filesHere: 'الملفات الموجودة',
    loadingFiles: 'جارٍ التحميل…',
    badgeLive: 'مباشر',
    badgeCached: 'محفوظ',
    noFilesYet: 'لا توجد ملفات بعد — كن أول من يرفع!',
    filesIn: '{s} في {g}',
    filesInCount: '{s} في {g} ({n})',
    level: 'المستوى',
    language: 'اللغات',
    waiting: 'في الانتظار',
    uploadingSt: 'جارٍ الرفع',
    pickFiles: 'اختر الملفات',
    wizDest: 'الوجهة',
    clearDone: 'مسح المكتمل',
    /* v2.9 */
    pcNotThere: 'الجهاز ({u}) لا يستجيب. تأكد أن نافذة الجسر مفتوحة على الجهاز ثم حاول مرة أخرى.',
    stallErr: 'توقف الإرسال — الجهاز لم يعد يستجيب. تمت إعادة التهيئة؛ حاول مرة أخرى.',
    diagEmpty: 'لا يوجد سجل بعد — ستظهر الإجراءات هنا.',
    diagCopied: 'تم نسخ السجل',
    diagTitle: 'سجل التشخيص',
    diagCopy: 'نسخ',
    diagClear: 'مسح',
    diagNote: 'يُسجَّل هنا كل خطوة — فحوصات الخادم، الرفع، الإشعارات، التذكيرات، الأخطاء — مع التاريخ والوقت. تُمسح الأسطر تلقائيًا بعد 7 أيام. إذا لم يعمل شيء فانسخ هذا السجل واقرأ آخر الأسطر.',
    newFolder: 'مجلد جديد',
    dlBtn: 'تنزيل',
    nfPh: 'اسم المجلد',
    nfCreated: 'تم إنشاء المجلد',
    nfExists: 'يوجد بالفعل مجلد بهذا الاسم (أو تم الرفض)',
    nfAskName: 'اكتب اسم المجلد أولًا',
    dlStarting: 'جارٍ تنزيل {n} ملف/ملفات… تحقق من مجلد التنزيلات',
    dlTooMany: 'حدد 12 ملفًا كحد أقصى للتنزيل دفعة واحدة',
    instApp: 'تثبيت التطبيق',
    instA2hs: 'التثبيت: من قائمة المتصفح ← "إضافة إلى الشاشة الرئيسية".',
    nothingDone: 'لا يوجد ما يُمسح',
    srvTestLbl: 'اختبار الأجهزة',
    gasTestLbl: 'اختبار درايف',
    srvColNm: 'الاسم',
    srvColUrl: 'العنوان',
    srvColFld: 'المجلدات',
    srvTesting: 'جارٍ الاختبار…',
    srvTestOk: '{n} — البريدج {v}، المجلدات جاهزة',
    srvTestPart: '{n} — متصل لكن مجلد ناقص (المعلم: {t} · المدرسة: {s})',
    srvTestFail: '{n} — غير متاح (هل البريدج شغّال؟)',
    srvTestBad: '{n} — رمز خاطئ',
    gasTesting: 'جارٍ اختبار درايف…',
    gasTestOk: 'درايف متصل — "{n}" · {c} صفوف',
    gasTestFail: 'درايف غير متاح — تحقق من رابط Apps Script',
    gasTestNeedsUpdate: 'السيرفر متصل لكن Code.gs فيه قديم — الصق ملف gas/Code.gs الجديد ثم اعمل Deploy بنسخة جديدة.',
    linksNeedUpdate: 'روابط الملفات تظهر بعد تحديث Code.gs على السيرفر (ملف gas/Code.gs في الحزمة) — حتى ذلك الوقت تظهر الأسماء والأحجام فقط.',
    dlFile: 'تنزيل',
    sortNew: 'الأحدث أولاً',
    sortOld: 'الأقدم أولاً',
    verLineTxt: 'RLS Uploader إصدار {v} — سكربت الدرايف إصدار {d}',
    rlsLocalHint: 'ملاحظة: الجهاز يستجيب أيضًا على العنوان http://rls.local:8080 — الشرح في قسم rls.local داخل الدليل.',
    portalLbl: 'بوابة المدرسة',
    portalSub: 'بوابة المعلمين — تفتح في المتصفح',
    qrLogin: 'دخول بالرمز — جارٍ الاتصال…',
    nameHint: 'اكتب الاسم واللقب — مثال: أحمد علي',
    nameTwoWords: 'من فضلك اكتب الاسم الكامل: الاسم واللقب (كلمتين)',
    retryFailed: 'إعادة المحاولة للفاشل',
    retryOne: 'إعادة',
    resumeAsk: 'لديك {n} ملف معلق من المرة السابقة. هل تريد رفعها الآن؟',
    resumeYes: 'ارفع الآن',
    resumeNo: 'لاحقًا',
    resumeKept: 'بقيت في القائمة — اضغط "ابدأ الرفع" وقتما تريد.',
    dupInQueue: '{n} ملف موجودة بالفعل في القائمة. هل تريد إضافتها مرة أخرى؟',
    dupDone: '{n} ملف تم رفعها سابقًا. هل تريد إضافتها مرة أخرى؟',
    pairFbMsg: 'هذا المتصفح لا يستطيع الوصول لجهاز المدرسة مباشرة. افتح نسخة التطبيق من جهاز المدرسة — ستبقى مسجلًا في مجلدك.',
    pairFbBtn: 'افتح نسخة المدرسة ←',
    uploaded: '✓ تم الرفع',
    failed: 'فشل',
    cancelled: '✕ ملغى',
    alreadyThere: '✓ موجود مسبقًا',
    configError: 'تعذر الوصول لسيرفر المدرسة: {e}',
    gradeRequired: 'الرجاء اختيار الصف أولاً',
    subjectRequired: 'الرجاء اختيار المادة أولاً',
    typeRequired: 'الرجاء اختيار مكان الرفع (المستوى / اللغات / كلاهما)',
    printNameRequired: 'الرجاء إدخال اسمك أولاً',
    uploadingTo: 'رفع إلى: {paths}',
    uploadSuccess: 'تم رفع {n} ملف بنجاح',
    uploadPartial: '{n} نجح، {m} فشل',
    uploadCancelled: 'تم إلغاء الرفع',
    failedOne: '{n} — {e}',
    subjectRecommended: '{s} عادةً يُرفع للمستوى واللغات. يمكنك تغييره بالأسفل.',
    subjectMustPick: 'الرجاء اختيار مكان رفع {s} بالأسفل (المستوى / اللغات / كلاهما).',
    subjectName_ar: 'العربية',
    subjectName_en: 'الإنجليزية',
    subjectName_fr: 'الفرنسية',
    subjectName_ma: 'الرياضيات',
    subjectName_qu: 'القرآن',
    subjectName_re: 'التربية الدينية',
    subjectName_sc: 'العلوم',
    subjectName_ic: 'الحاسوب',
    subjectName_ss: 'الدراسات الاجتماعية',
    pickFirst: 'اختر الوجهة أولاً',
    willGoTo: 'سيتم الرفع إلى',
    modeSubDrive: 'جوجل درايف · إنترنت',
    modeSubPc: 'الجهاز · شبكة المدرسة',
    restoredN: 'تم استرجاع {n} ملف — اضغط "ابدأ الرفع" لإرسالها.',
    sharedReceived: 'تم استلام {n} ملف من المشاركة! اختر الوجهة بالأعلى ثم اضغط "ابدأ الرفع".',
    shareFailed: 'عذرًا — لم يتم استلام الملفات المشتركة. افتح التطبيق وأضفها يدويًا.',
    iosBanner: 'آيفون / آيباد: نظام iOS لا يسمح بظهور التطبيق في قائمة المشاركة. افتح RLS Upload واستخدم زر "إضافة ملفات" — يعمل مع الصور والملفات وكل شيء.',
    modeSchool: 'بيانات المدرسة',
    modePrint: 'طباعة',
    modeTfiles: 'ملفات المعلم',
    modeSfiles: 'ملفات المدرسة',
    tfilesFolderLabel: 'ملفات المعلمين',
    sfilesFolderLabel: 'ملفات المدرسة (PC)',
    lblServer: 'إرسال إلى جهاز / سيرفر',
    serverHint: 'اختر الجهاز على شبكة المدرسة الذي يستلم الملفات — عدّل القائمة من الإعدادات.',
    browseTitle: 'الملفات على الجهاز',
    scopeMine: 'مجلدي',
    otaHint: 'مفتاحك — اكتبه على أي جهاز في تبويب ملفات المعلم لفتح مجلدك',
    codePlaceholder: 'أدخل المفتاح (مثل K7QM2P)',
    codeGo: 'فتح',
    codeOk: 'تم فتح مجلد: {n}',
    codeBad: 'المفتاح غير موجود على هذا الجهاز',
    otaCopied: 'تم نسخ المفتاح',
    scopeSchool: 'ملفات المدرسة',
    noServer: 'لا يوجد جهاز محفوظ — أضف واحدًا من الإعدادات.',
    srvDown: 'الجهاز غير متصل — تم حفظ الملف في قائمة الانتظار وسيُرسل تلقائيًا عند عودة الاتصال.',
    srvDownHttp: 'من تطبيق الإنترنت (https) يمنع الهاتف الإرسال المباشر لأجهزة http://. تم حفظ الملف في قائمة الانتظار. على شبكة المدرسة: افتح تطبيق الجهاز (الزر بالأسفل)، أو اسمح بـ "Insecure content" لهذا الموقع (كروم → ⋮ → إعدادات الموقع) وسيتم الإرسال تلقائيًا.',
    openServerApp: 'فتح تطبيق الجهاز',
    queuedShort: 'مؤجل',
    browseEmpty: 'لا توجد ملفات بعد.',
    browseErr: 'تعذر الوصول إلى الجهاز.',
    pairBtn: 'اقتران هاتف', pairBtnT: 'افتح شاشة رمز QR للاقتران على هذا الجهاز',
    srvSwitched: 'عنوان الجهاز غير متاح — تم التحويل إلى هذا الجهاز. أعد الإرسال.',
    sentBefore: 'أُرسلت من قبل',
    selOne: 'تحديد', bulkN: 'تم تحديد {n}',
    selMove: 'نقل إلى…', selDelete: 'حذف إلى _trash',
    delConfirm: 'نقل {n} ملف إلى مجلد _trash؟ (قابل للاستعادة)',
    movedN: 'تم نقل {n} ملف', delN: 'تم حذف {n} ملف → _trash',
    moveTitle: 'نقل {n} ملف — اختر مجلدًا', moveHereBtn: 'نقل إلى هنا',
    noSubFolders: 'لا توجد مجلدات فرعية هنا',
    searchPh: 'ابحث في هذا المجلد ومجلداته الفرعية…',
    searching: 'جارٍ البحث…', noResults: 'لا توجد ملفات مطابقة',
    resultsN: 'تم العثور على {n} ملف',
    setSrvHd: 'الأجهزة / السيرفرات على شبكة المدرسة',
    srvAddLbl: 'إضافة جهاز / سيرفر',
    srvNote: 'تصل الهواتف إلى هذه الأجهزة عبر شبكة المدرسة — استخدم العنوان الذي يظهر عند تشغيل البرنامج على الجهاز مثل <b>http://192.168.1.50:8080</b>. يجب تشغيل <b>Start-RLS-Bridge.bat</b> على الجهاز. فتح التطبيق من جهاز (http://…:8080) يضيفه تلقائيًا.',
    setNameHd: 'اسمك (ملفات المعلم والطباعة)',
    setNameNote: 'ملفات Teacher Files تُحفظ في مجلدك الخاص بهذا الاسم. محفوظة على هاتفك فقط.',
    setTokHd: 'رمز الاتصال بالجهاز',
    setTokNote: 'يجب أن يطابق الرمز المكتوب في أعلى bridge.ps1 على الجهاز.',
    setGasHd: 'بيانات المدرسة — رابط Apps Script (متقدم)',
    setGasNote: 'يُستخدم لبيانات المدرسة والطباعة (Drive). غيّره فقط إذا نشرت Apps Script جديدًا.',
    setSaveLbl: 'حفظ الإعدادات',
    setCancelLbl: 'إغلاق',
    setSaved: 'تم حفظ الإعدادات ✓',
    notifHd: 'الإشعارات',
    notifEnableLbl: 'تشغيل الإشعارات',
    notifDisableLbl: 'إيقاف',
    notifTestLbl: 'أرسل لي تجربة',
    notifAdminLbl: 'الإدارة — إرسال وجدولة',
    notifUrlLbl: 'سيرفر الإشعارات (رابط Apps Script)',
    notifTokenLbl: 'رمز الإدارة',
    notifAudLbl: 'إرسال إلى',
    notifAudAll: 'الجميع',
    notifModeAll: 'الجميع',
    notifModeGrades: 'المراحل',
    notifModeClasses: 'الفصول',
    notifModeNames: 'الأسماء',
    notifModeSegs: 'مجموعة Segment',
    notifNoGrades: 'لا توجد مراحل بعد — تظهر هنا بعد تسجيل المعلمين من التطبيق',
    notifNoClasses: 'لا توجد فصول بعد — تظهر هنا بعد تسجيل المعلمين من التطبيق',
    notifNoSegs: 'لا توجد مجموعات — أنشئ واحدة في لوحة OneSignal (Audience ← Segments)',
    notifRegEmpty: 'لا أحد مسجَّل بعد — يظهر المعلمون هنا بعد تشغيل الإشعارات من التطبيق',
    notifRegInfo: '{n} معلم مُشغّل · المراحل: {g} · الفصول: {c}',
    notifNeedGroup: 'اختر عنصرًا واحدًا على الأقل من المجموعة التي حددتها',
    notifTitlePh: 'العنوان — مثال: حصة العلوم غدًا ١٠ صباحًا',
    notifMsgPh: 'الرسالة — مثال: أحضروا دفتر المختبر. القاعة ٤.',
    notifWhenLbl: 'الجدولة في (اتركه فارغًا للإرسال الآن)',
    notifSendLbl: 'إرسال الآن',
    notifSchedLbl: 'جدولة',
    notifQueueLbl: 'تحديث القائمة',
    notifQueueEmpty: 'لا شيء مجدول أو مُرسل بعد',
    notifStatusOn: 'مُشغّلة — سيستلم هذا الهاتف الإشعارات ✓',
    notifStatusBlocked: 'محجوبة من المتصفح — أندرويد: اضغط الأيقونة بجوار شريط العنوان ← إعدادات الموقع ← الإشعارات ← اسمح ثم اضغط تشغيل مرة أخرى. آيفون: أعد إضافة التطبيق للشاشة الرئيسية واسمح بالإشعارات.',
    notifStatusOff: 'مُغلقة — شغّلها لتصلك تذكيرات الحصص والتعاميم',
    notifStatusHttp: 'الإشعارات تعمل في التطبيق المثبَّت عبر HTTPS — لا في معاينة الواي فاي',
    notifStatusStale: 'مُشغّلة — لكن هذا المتصفح فقد اشتراك الإشعارات. اضغط «تشغيل الإشعارات» مرة واحدة للإصلاح (صامت وسريع).',
    notifNote: 'توصلك هنا تذكيرات الحصص والتعاميم المدرسية — حتى والتطبيق مغلق. آيفون: ثبّت التطبيق على الشاشة الرئيسية أولاً ثم شغّل الإشعارات.',
    notifOnToast: 'الإشعارات مُشغّلة ✓',
    notifOffToast: 'تم إيقاف الإشعارات',
    notifWaitToast: 'تم الحفظ — ستصلك الإشعارات عندما يؤكدها المتصفح',
    notifFail: 'تعذر التشغيل',
    notifTestSent: 'أُرسل إشعار تجربة — تحقق من هاتفك',
    notifZeroHint: 'لم يستجب أي جهاز — اضغط «تشغيل الإشعارات» أولاً وانتظر علامة ✓ ثم أعد المحاولة.',
    notifTestOldBackend: 'السيرفر ما زال على النسخة القديمة التي تطلب رمز الإدارة للتجربة خطأً. استبدل ملفي الباكند (WeekSchedule.gs + Notifications.gs من SETUP-v1.4.3) وانشر نسخة جديدة — بعدها التجربة بدون أي رمز نهائيًا.',
    notifMgrLbl: 'فتح مدير الرسائل',
    notifNeedToken: 'أدخل رمز الإدارة أولاً',
    notifNeedText: 'اكتب عنوانًا أو رسالة أولاً',
    notifNeedDate: 'اختر التاريخ والوقت للجدولة',
    notifBadDate: 'اختر وقتًا في المستقبل',
    notifSentTo: 'وصلت إلى {n} جهاز — التفاصيل في لوحة OneSignal',
    notifScheduled: 'تمت الجدولة ✓ OneSignal ستُرسله في الوقت المحدد — بدون نت في المدرسة وبدون جهازك',
    notifCancelDone: 'أُلغيت ✓',
    notifPendLbl: 'بالانتظار',
    notifAudHint: 'اختر الجميع، أو اضغط أسماء للإرسال لمجموعة محددة',
    notifSending: 'جارٍ الإرسال…',
    notifDiagLbl: 'تشخيص',
    diagHd: 'التشخيص — كل البنود يجب أن تكون ✓:',
    diagHttpsOk: 'اتصال HTTPS آمن',
    diagHttpsBad: 'ليس HTTPS — افتح التطبيق من https://rlsschools.github.io',
    diagPermGranted: 'إذن المتصفح: مسموح',
    diagPermDefault: 'إذن المتصفح: لم يُطلب بعد — اضغط «السماح» في نافذة المتصفح',
    diagPermDenied: 'إذن المتصفح: محجوب — أندرويد: اضغط الأيقونة بجوار شريط العنوان ← إعدادات الموقع ← الإشعارات ← اسمح؛ آيفون: أعد إضافة التطبيق إلى الشاشة الرئيسية ثم اسمح بالإشعارات',
    diagIosHint: 'آيفون: افتح التطبيق من أيقونة الشاشة الرئيسية (أضفه للشاشة الرئيسية أولاً) — الإشعارات لا تعمل من تبويب سفاري عادي',
    diagSdkNotLoaded: 'لم يُحمَّل OneSignal — تأكد من الإنترنت ثم أعد فتح التطبيق',
    diagOsNoId: 'OneSignal: غير مسجل بعد — اضغط تشغيل مرة واحدة',
    diagSubOk: 'اشتراك الإشعارات: مُفعّل ({id})',
    diagSubNo: 'اشتراك الإشعارات: غير موجود — اضغط تشغيل الإشعارات ثم «السماح»، وبعدها أعد التشخيص',
    diagSwOk: 'Service Worker: {n} مسجل ({urls})',
    diagSwMissing: 'Service Worker: لا يوجد — افتح التطبيق مرة مع الإنترنت',
    diagBackendOk: 'سيرفر Apps Script: الإصدار {v} · معرّف التطبيق {app} · مفتاح REST {rk}',
    diagBackendErr: 'خطأ سيرفر Apps Script: {e}',
    diagNoRestKey: 'مفتاح OneSignal REST غير موجود على السيرفر — ضعه في Notifications.gs (ONE_SIGNAL_REST_KEY) ثم انشر إصدارًا جديدًا',
    diagOldBackend: 'السيرفر قديم — تأكد أن doPost في Apps Script يستدعي notifyDoPost لـ view=notify (وليس notifyDoGet)، احفظ ثم انشر إصدارًا جديدًا',
    diagLocalOn: 'مفتاح التطبيق',
    diagSwitchHint: 'اضغط تشغيل الإشعارات للاشتراك',
    diagSheetOk: 'ورقة NotifyUsers: الصف محفوظ ✓ ومعرّف OneSignal محفوظ (آخر ظهور {d})',
    diagSheetNoOsid: 'ورقة NotifyUsers: الصف موجود لكن معرّف OneSignal ناقص — اضغط تشغيل الإشعارات ثم Diagnose مرة أخرى',
    diagSheetNone: 'ورقة NotifyUsers: لا يوجد صف لك بعد — اضغط تشغيل الإشعارات مرة واحدة ثم Diagnose',
    diagSheetErr: 'فشل التحقق من ورقة NotifyUsers: {e}',
    diagAlias: 'مفتاح الإرسال (external ID): {a}{fb}',
    diagTtLinked: 'الجدول: مرتبط بالمعلم {id} — {n} حصة في الأسبوع',
    diagTtNone: 'الجدول: لم يتم مطابقة معلم — معرّف البوابة يجب أن يساوي معرّفًا في ورقة Teacher',
    diagTtNext: 'الحصة القادمة: {x}',
    notifBlkTitle: 'الإشعارات محظورة',
    dlgOk: 'حسناً',
    notifRemindLbl: 'جدولة تنبيهات الحصص (غداً)',
    myClHd: 'حصصي — هذا الأسبوع',
    myClToday: 'اليوم',
    myClNeedName: 'اكتب اسمك في الإعدادات أولاً.',
    myClNeedId: 'أضف كود المعلم أولاً — افتح البوابة من التطبيق أو اضغط «تشغيل الإشعارات»؛ سيُطلب مرة واحدة ويُحفظ.',
    myClNone: 'لا توجد حصص لهذا المعرّف — تأكد أنه يطابق المعرّف في شيت المدرسة.',
    myClTestLbl: 'تجربة تنبيه الحصة (من خادم المدرسة)',
    myClTestSent: 'تم إرسال تنبيه تجريبي — تحقق من هاتفك',
    mySchedLbl: 'جدولي',
    mySchedSub: 'حصص هذا الأسبوع',
    mySchedTitle: 'جدولي — هذا الأسبوع',
    /* v1.5 — الجدول الواضح + النسخة المحفوظة */
    myClSaved: 'محفوظ على هذا الهاتف · تحديث {d}',
    myClOffline: 'بدون إنترنت — يُعرض الجدول المحفوظ · تحديث {d}',
    myClNow: 'الآن',
    myClNext: 'التالية',
    /* v1.5 — عناوين بطاقة حالة الإشعارات */
    notifStateOn: 'الإشعارات مُشغّلة',
    notifStateOff: 'الإشعارات مُغلقة',
    notifStateStale: 'تحتاج إصلاحًا بضغطة واحدة',
    notifStateBlocked: 'محجوبة من المتصفح',
    notifStateHttp: 'وضع المعاينة — لا إشعارات هنا',
    /* v1.5.1 — شريط الإعدادات + تذكيرات الهاتف دون إنترنت */
    setTopTitle: 'الإعدادات',
    remTrig: '{n} تذكير حصة مُبرمَج — منبّه المتصفح والتطبيق وعامل الخلفية كلها تطلقه وقت الحصة بإنترنت أو بدونه. وللمنبّه الذي يرنّ حتى والتطبيق مغلق تمامًا أضِفها إلى تقويم هاتفك (الزر بالأسفل).',
    remOpen: '{n} تذكير حصة مُبرمَج — يصل أثناء فتح التطبيق أو بقائه في الخلفية، بإنترنت أو بدونه. وللمنبّه الذي يرنّ حتى والتطبيق مغلق تمامًا أضِفها إلى تقويم هاتفك (الزر بالأسفل).',
    remOff: 'تذكيرات الهاتف مغلقة — تُبرمَج تلقائيًا فور السماح بالإشعارات',
    remNone: 'لا توجد حصص قادمة لبرمجة تذكيراتها الآن',
    remNotifTitle: 'تذكير بحصة',
    /* v1.5.2 — تجربة التذكير دون إنترنت + القناة المزدوجة */
    remTestHd: 'تجربة التذكير دون إنترنت',
    remTestInLbl: 'يظهر التنبيه بعد',
    remTestLbl: 'تشغيل التنبيه التجريبي',
    remTestCancelLbl: 'إلغاء التجربة',
    remTestArmed: '<b>التجربة مُبرمَجة ✓</b> — يظهر الإشعار الساعة {t} (بعد {s}).',
    remTestChanTrig: 'القناة: منبّه المتصفح — يظهر بدون إنترنت وحتى مع التطبيق مغلقًا (طالما المتصفح شغّال).',
    remTestChanTimer: 'القناة: مؤقّت داخل التطبيق — يظهر بدون إنترنت أثناء فتح التطبيق على هذا الهاتف.',
    remTestFired: '<b>ظهر الإشعار الساعة {t} ✓</b> — إن ظهرت رسالة الإشعار الآن فتذكيرات هذا الهاتف تعمل حتى بدون إنترنت، ولم يُستخدم النت أصلًا.',
    remTestNeedPerm: 'شغّل الإشعارات أولاً (اضغط «تشغيل الإشعارات») ثم شغّل التجربة.',
    remTestArmedToast: 'التجربة مُبرمَجة — يظهر الإشعار بعد {s}',
    remTestNotifTitle: 'تجربة — تذكير دون إنترنت',
    remTestNotifBody: 'تعمل! هذا الهاتف يُطلق تذكيراته بنفسه حتى بدون إنترنت.',
    remDualNote: 'قناتان تعملان معًا: خادم المدرسة يرسل التذكيرات عبر الإنترنت (OneSignal)، وهذا الهاتف يُطلق تذكيراته المحلية من الجدول المحفوظ — فتصل التذكيرات بالإنترنت أو بدونه.',
    remMissedBody: 'تذكير حصة فات',
    /* v1.7.0 — تكامل حقيقي مع تقويم Google */
    gcalBtn: 'خيارات التقويم — أضف الكل / أزل الكل',
    gcalHd: 'حصصي ← تقويم الهاتف',
    gcalCount: '{n} حصة أسبوعية في الجدول المحفوظ:',
    gcalNone: 'لا توجد حصص محفوظة بعد — افتح «جدولي» مرة واحدة والإنترنت يعمل، ثم ارجع هنا.',
    gcalIcsBtn: 'ملف واحد بكل الحصص (.ics)',
    gcalIcsHintIos: 'آيفون: تُفتح قائمة المشاركة — انزل إلى «التقويم» ← «إضافة الكل». إن حفظته في «الملفات»: افتح الملفات ← اضغط الملف ← «إضافة الكل».',
    gcalIcsHintAnd: 'أندرويد: يُنزَّل الملف — افتحه من الإشعار (أو تطبيق الملفات) ويستورده تقويم Google دفعة واحدة.',
    gcalIcsHintPc: 'الكمبيوتر: افتح الملف الذي نُزّل — يُستورد إلى تقويم Google / Outlook / Apple.',
    gcalIosNoShare: 'تم الحفظ: rls-class-alarms.ics — افتح تطبيق «الملفات»، اضغط الملف ← «إضافة الكل»',
    gcalAfterChange: 'تغيّر الجدول؟ أضف الحصص من جديد — الحصص نفسها تُحدَّث ولا تتكرر.',
    /* v1.6.0 */
    icsHd: 'منبّه مضمون على الهاتف',
    icsNote: 'الموقع لا يستطيع إيقاظ الهاتف في دقيقة محددة — أما تقويم هاتفك فيستطيع، بدون إنترنت وبدون فتح التطبيق. أضف حصصك مرة واحدة: كل حصة تتكرر أسبوعيًا حتى نهاية الفصل، بأوقات التذكير التي تختارها (الإعدادات ← التذكير قبل الحصة)، ويرنّ حتى والتطبيق مغلق. أعد ذلك بعد أي تعديل في الجدول.',
    icsLbl: 'ملف واحد بكل الحصص (.ics)',
    icsNone: 'افتح «جدولي» مرة واحدة أثناء وجود الإنترنت أولًا — ثم تُبنى المنبّهات من الجدول المحفوظ.',
    icsDone: 'تم حفظ {n} حصة أسبوعية — افتح الملف لإضافتها إلى تقويمك',
    icsFail: 'تعذّر إنشاء ملف التقويم',
    /* v1.8.0 — الطريقة اليدوية السهلة: ملف واحد بلا حسابات وبلا موافقات */
    calEasyBtn: 'أضف كل حصصي مرة واحدة — يفتح تطبيق التقويم',
    calEasyNote: 'بضغطة واحدة: يفتح تطبيق التقويم وكل حصصك جاهزة فيه — كل الأسابيع حتى نهاية الفصل، ولكل حصة وقت تذكيرها. اضغط «حفظ / إضافة الكل» هناك مرة واحدة وينتهي الأمر. بلا حساب، وبلا موافقات، ويعمل بدون إنترنت.',
    calAddShort: 'أضف الكل إلى التقويم',
    calRemoveShort: 'أزل الكل',
    calRemoveBtn: 'أزل كل منبّهات حصصي',
    calRemoveNote: 'يُنشئ ملف إزالة بنفس الحصص — استورده فتُحذف من التقويم. ملاحظة آيفون: إن أضفتها في تقويم «حصص RLS» الخاص، احذف ذلك التقويم كله بضغطة واحدة.',
    calRemoveDone: 'تم حفظ ملف الإزالة — افتحه (الملفات ← اضغط الملف ← إضافة/استيراد) فتُحذف الحصص من تقويمك',
    calRemoveNone: 'لم يُصدَّر أي ملف منبّهات من هذا الهاتف بعد — لا يوجد ما يُزال',
    calUpdBanner: 'تغيّر جدولك — المنبّهات التي أضفتها إلى التقويم أصبحت قديمة.',
    calUpdBtn: 'حدّث منبّهات التقويم',
    calUpdDone: 'تم حفظ ملف التحديث — افتحه لتحديث التقويم: الحصص المتغيّرة تُحدَّث والمحذوفة تُزال — بلا تكرار',
    calToastChanged: 'تغيّر الجدول — حدّث منبّهات التقويم (الإعدادات ← حصصي)',
    icsRemind: 'تنبيه قبلها بـ {n} دقيقة (قاعدة المدرسة)',
    icsTerm: 'تتكرر أسبوعيًا حتى {d} — نهاية الفصل حسب إعدادات المدرسة',
    icsTermNoCfg: 'تتكرر أسبوعيًا لمدة {n} أسبوعًا',
    breakBefore: 'فسحة قبل هذه الحصة',
    comeEarly: 'احضر قبلها بـ {n} دقيقة',
    actCall: 'اتصال',
    actCopy: 'نسخ',
    copied: 'تم نسخ رقم الهاتف ✓',
    calling: 'جارٍ فتح الاتصال…',
    phLbl: 'رقم هاتفي (ليتواصل معي قسم المدرسة)',
    phNote: 'يُطلب مرة واحدة مع كود المعلم. المدرسة تحفظه للاتصال بك — رقمك لا يظهر أبدًا داخل تذكيراتك؛ أرقام معلمي الصفوف تظهر للمعلم الخاص فقط.',
    phPh: 'مثال: 01001234567',
    phSaved: 'تم حفظ رقم الهاتف ✓',
    phBad: 'أدخل رقمًا صحيحًا — من 7 إلى 15 رقمًا ويُسمح بـ «+»',
    phBtn: 'حفظ الرقم',
    phonesBtn: 'أرقام هواتف المعلمين',
    phonesTitle: 'أرقام هواتف المعلمين — اضغط الرقم للاتصال، اضغط مطولًا للنسخ',
    phonesNone: 'لا توجد أرقام محفوظة بعد — يُطلب الرقم من كل معلم عند إدخال كوده',
    phonesErr: 'تعذّر تحميل الأرقام — تحقق من رابط السيرفر ورمز الإدارة',
    /* v1.9.0 — أوقات التذكير يتحكم فيها المعلم (3 دقائق / 10 بعد الفسحة) */
    remLeadHd: 'التذكير قبل الحصة',
    remLeadNLbl: 'حصة عادية (بالدقائق)',
    remLeadBLbl: 'بعد فسحة (بالدقائق)',
    remLeadSave: 'حفظ أوقات التذكير',
    remLeadSaved: 'تم الحفظ ✓ — ملف التقويم والتذكيرات دون إنترنت على هذا الهاتف تستخدم هذه الأوقات الآن. أضفت حصصك للتقويم من قبل؟ اضغط «أضف الكل» مرة أخرى لتحديث المنبّهات.',
    remLeadNote: 'أنت تختار مدى التبكير: الحصص العادية {n} دقيقة قبل الحصة؛ ما بعد الفسحة (كسفسحة الصلاة) {b} دقائق — أو دقائق «التبكير» التي تضعها المدرسة إن كانت أكثر.',
    remLeadBad: 'أدخل دقائق صحيحة من 0 إلى 120',
    /* v1.9.0 — المعلم الخاص (المسؤول عن عدة صفوف) */
    spHd: 'معلم خاص — صفوفي',
    spNote: 'أنت المسؤول عن هذه الصفوف. اضغط الرقم للاتصال بمعلم الصف، أو انسخه — مفيد عند تأخر طالب أو حاجتك للصف سريعًا.',
    spContact: 'معلم الصف',
    spSessions: '{n} حصة / أسبوع',
    spNoPhone: 'لا رقم بعد',
    spErr: 'تعذّر تحميل صفوفك — سنعيد المحاولة عند الفتح القادم',
    admSpecialLbl: 'المعلمون الخاصون — تعيين الصفوف',
    admSpecialHd: 'المعلمون الخاصون — المسؤولون عن الصفوف',
    admSpecialIntro: 'أدخل كود المعلم والصفوف التي يكون مسؤولًا عنها (حتى 3 صفوف). يحصل على تذكير لكل صف في وقت حصته، وكل تذكير يحمل اسم معلم الصف ورقمه — جاهز للاتصال أو النسخ. اترك الصفوف فارغة للإزالة.',
    admSpecialPh: 'كود المعلم — مثال: T-1023',
    admSpecialClsPh: 'الصفوف — مفصولة بفاصلة، مثال: G7A, G7B, G8C',
    admSpecialSave: 'حفظ',
    admSpecialSaved: 'تم الحفظ: {id} ← {c}',
    admSpecialCleared: 'تمت الإزالة: {id}',
    admSpecialNone: 'لا يوجد معلمون خاصون بعد — أدخل كودًا وصفوفه بالأعلى ثم احفظ',
    admSpecialErr: 'تعذّر الحفظ — تحقق من رمز الإدارة ورابط سيرفر الإشعارات',
    admSpecialRow: '{id} ← {c}',
    calRules: 'قاعدة التذكير: عادي {r} دقيقة قبل الحصة{brk} · أسبوعي حتى {d}',
    calWeeks: 'يغطي {n} أسبوعًا — كل أسبوع دراسي حتى {d} (نهاية الفصل). بعدها: أضف مرة واحدة من جديد للفصل الجديد.',
    calPushWeeks: 'إشعارات المدرسة: السيرفر يعيد جدولة كل أسبوع دراسي تلقائيًا — لا شيء تديره أنت؛ ملف التقويم يغطي الفصل كله دفعة واحدة.',
    diagIcsState: 'منبّهات التقويم: صُدِّر منها {n} من هذا الهاتف · مبنية على {f}',
    diagIcsFresh: 'الجدول الحالي',
    diagIcsStale: 'جدول أقدم — اضغط «حدّث منبّهات التقويم»',
    diagIcsNone: 'منبّهات التقويم: لم تُصدَّر بعد من هذا الهاتف',
    diagRefreshLbl: 'تحديث',
    diagSubOffByUser: 'الإشعارات مُغلقة من داخل التطبيق — اضغط «تشغيل الإشعارات»',
    diagSubRepaired: 'كان اشتراك الإشعارات مفقودًا — تم إصلاحه الآن ✓',
    diagSubBrowser: 'اشتراك الإشعارات: مُفعّل في المتصفح ({h}); OneSignal ما زال يتزامن — التذكيرات تعمل',
    diagSubWait: 'اشتراك الإشعارات: بانتظار ضغطك على «السماح» في نافذة المتصفح',
    diagRemArmed: 'تذكيرات بدون إنترنت: {n} مُبرمَجة من الجدول المحفوظ · التالي {x}',
    diagRemNoneUp: 'تذكيرات بدون إنترنت: لا توجد حصص قادمة في الجدول المحفوظ',
    diagRemNoCache: 'تذكيرات بدون إنترنت: لا يوجد جدول محفوظ — افتح «جدولي» مرة واحدة أثناء وجود الإنترنت',
    diagPeriodic: 'الاستيقاظ في الخلفية: {s}',
    diagCal: 'المنبّه المضمون بدون إنترنت: أضف حصصك إلى تقويم الهاتف (الإعدادات ← حصصي). هو الوحيد الذي يرنّ والتطبيق مغلق تمامًا.',
    /* v1.5.3 — إطلاق مضمون الظهور + سطر إمكانات الجهاز */
    remTestEvenHidden: 'عندما يظهر التنبيه ستحصل على كل شيء معًا: الإشعار نفسه (إن سمح النظام)، شريط تنبيه كبير داخل التطبيق، اهتزاز، ونغمة — فلا يمكن ألا ترى شيئًا.',
    capsThis: 'هذا الجهاز:',
    capsTrig: 'منبّه المتصفح — يعمل بدون إنترنت ومع التطبيق مغلقًا',
    capsTimer: 'مؤقّت داخل التطبيق — يعمل بدون إنترنت أثناء فتح التطبيق (اترك الشاشة تعمل أثناء التجربة)',
    capsPush: 'إشعار الخادم — يعمل عند وجود الإنترنت حتى مع التطبيق مغلقًا',
    capsNone: 'هذا المتصفح لا يستطيع إظهار الإشعارات إطلاقًا — اسمح بالإشعارات أو ثبّت التطبيق أولاً.',
    capsIosTab: 'آيفون: ثبّت التطبيق أولاً — اضغط لعرض الخطوات',
    /* v1.5.3 — خطوات تثبيت الآيفون */
    iosInstTitle: 'التثبيت على آيفون / آيباد',
    iosInstWhy: 'iOS لا يعرض زر «تثبيت» ويمنع الإشعارات داخل تبويب سفاري العادي. الحل يأخذ 30 ثانية — أضف التطبيق إلى الشاشة الرئيسية، ويعمل كل شيء (الإشعارات، التذكيرات دون إنترنت، التجربة) داخل التطبيق المثبّت (iOS 16.4 أو أحدث):',
    iosInstS1: 'افتح الموقع في سفاري: rlsschools.github.io (وليس من متصفح كروم أو Gmail المدمج).',
    iosInstS2: 'اضغط زر المشاركة — المربع مع السهم لأعلى في شريط سفاري السفلي.',
    iosInstS3: 'انزل للأسفل في قائمة المشاركة واضغط «إضافة إلى الشاشة الرئيسية» (Add to Home Screen).',
    iosInstS4: 'اضغط «إضافة» (Add). ستظهر أيقونة RLS على الشاشة الرئيسية مثل أي تطبيق.',
    iosInstS5: 'افتح التطبيق دائمًا من تلك الأيقونة. من داخله: الإعدادات → تشغيل الإشعارات. انتهى — التذكيرات ستعمل.',
    /* v1.5.3 — تغذية راجعة أثناء التشغيل */
    notifEnabling: 'جارٍ التشغيل…',
    notifOsTimeout: 'لم يُحمَّل OneSignal خلال 15 ثانية — تحقق من الإنترنت (أو أن شبكة المدرسة تحجب cdn.onesignal.com) ثم اضغط «تشغيل الإشعارات» مرة أخرى.',
    /* v1.5 — رسائل التنزيل المضمون */
    dlSaved: 'تم الحفظ: {n} — تحقق من مجلد التنزيلات',
    dlStarted: 'جارٍ التنزيل: {n} — فُتحت في تبويب جديد لضمان الحفظ',
    dlStartedGeneric: 'بدأ التنزيل — فُتحت في تبويب جديد لضمان الحفظ',
    dlTabHint: 'إن لم يُحفظ شيء، اسمح بالنوافذ المنبثقة لهذا الموقع أو تحقق من مجلد التنزيلات',
    ftPriv: 'سياسة الخصوصية',
    ftTerms: 'شروط الاستخدام',
    notifIdLbl: 'كود المعلم',
    notifIdPh: 'مثال: T-1023',
    notifIdNote: 'كودك من المدرسة — نفس الكود الذي تدخل به بوابة المعلم. يُطلب مرة واحدة على هذا الجهاز؛ بعدها تُربط الإشعارات وحصصك والبوابة تلقائيًا. الاسم الحقيقي يأتي من شيت المدرسة.',
    tcTitle: 'كود المعلم',
    tcNote: 'أدخل كود المعلم من المدرسة — نفس الكود الذي تدخل به بوابة المعلم. تُفعل ذلك مرة واحدة على هذا الجهاز فقط.',
    tcPh: 'كود المعلم…',
    tcSave: 'حفظ',
    tcCancel: 'إلغاء',
    tcChecking: 'جارٍ التحقق من الكود…',
    tcOk: 'تم الحفظ ✓ {n}',
    tcBad: 'الكود غير صحيح — تأكد من كود المعلم من إدارة المدرسة.',
    tcOffline: 'لا يوجد إنترنت — تم حفظ الكود وسيتم التحقق تلقائيًا عند الفتح القادم.',
    tcOldBackend: 'السيرفر ما زال على الإصدار القديم — حدّث Notifications.gs إلى v1.3 ثم أعد المحاولة.',
    tcEmpty: 'اكتب كود المعلم أولاً.',
    tcStatOk: 'تم التحقق ✓ {n} — مرتبط بشيت المدرسة.',
    tcStatUnver: 'محفوظ — لم يُتحقق منه بعد (سيتم التحقق تلقائيًا عند توفر الإنترنت).',
    notifPreviewLbl: 'معاينة رسائل يوم محدد',
    notifPreviewDateLbl: 'تاريخ المعاينة — اختر أي يوم لرؤية رسائله بالتفصيل (فارغ = الغد)',
    notifForceLbl: 'جدولة اليوم الآن (إجباري)',
    notifPreviewNone: 'لا توجد تنبيهات حصص لـ {d}.',
    notifPreviewCount: '{n} تنبيه سيتم إرساله لـ {d} — قبل كل حصة بـ {min} دقيقة:',
    wsLbl: 'محرك الأسبوع — جدولة الأسبوع بالكامل تلقائيًا',
    wsStatusBtn: 'حالة الأسبوع',
    wsBuildBtn: 'بناء الأسبوع الآن',
    wsBuildStarted: 'أسبوع {w}: بدأ البناء ✓ — المحرك يكمل كل الدفعات تلقائيًا خلال دقائق. تحقق من «حالة الأسبوع» أو تبويب Events.',
    wsBuildNextBtn: 'بناء الأسبوع القادم',
    wsPlanCount: '{n} رسالة مجدولة للأسبوع {w} — نفس النصوص التي سترسلها OneSignal:',
    wsPlanNone: 'لا توجد رسائل مجدولة للأسبوع {w} بعد — قد يكون البناء ما زال يعمل؛ اضغط «حالة الأسبوع» بعد قليل.',
    wsPlanFetching: '<span style="opacity:.75">جارٍ التحقق مما تم إنشاؤه…</span>',
    wsDisabledNote: 'محرك الأسبوع يتولى الجدولة الآن — هذا الزر لم يعد ضروريًا. استخدم أزرار «محرك الأسبوع» بالأسفل (والتطبيق يعمل تلقائيًا).',
    diagNoTid: 'لم يُحفظ كود المعلم بعد — افتح البوابة من التطبيق أو اضغط «تشغيل الإشعارات» وسيُطلب مرة واحدة.',
    myClLoading: 'جارٍ تحميل الجدول…',
    myClErr: 'تعذر تحميل الجدول',
    myClRefresh: 'تحديث',
    myClNote: 'حصصك الأسبوعية من جدول المدرسة. يصلك تنبيه قبل كل حصة — حسب قاعدة التنبيه الخاصة بالمدرسة.',
    myClSched: 'تم جدولة {n} تنبيه حصص لـ {t} معلم — {d}',
    myClAlready: 'تنبيهات {d} مجدولة بالفعل — لن يتكرر شيء.',
    notifOldBackend: ' ← الإصلاح: doPost في Apps Script يجب أن يستدعي notifyDoPost لـ view=notify، ثم Deploy ← Manage deployments ← New version ← Deploy',
    notifBlockedHow: 'الإشعارات محجوبة من المتصفح. أندرويد: اضغط الأيقونة بجوار شريط العنوان ← إعدادات الموقع ← الإشعارات ← اسمح ثم اضغط تشغيل مرة أخرى. آيفون: افتح التطبيق من أيقونة الشاشة الرئيسية.',

    teacherRequired: 'الرجاء إدخال اسمك أولاً',
    printFolderLabel: 'الطباعة',
    printHelloBack: 'أهلاً بعودتك، {n}',
    printHelloNew: 'بماذا نناديك؟',
    printNamePlaceholder: 'اسمك',
    printNameHint: 'محفوظ في هذا المتصفح — تكتبه مرة واحدة فقط.',
    printPathLbl: 'سيتم الحفظ في:',
    printPathPlaceholder: '(اسمك)',
    printDropTitle: 'اضغط لإضافة ملفات للطباعة',
    printDropDesc: 'أو اسحب وأفلت · أي حجم · أي نوع',
    dropTitleTf: 'اضغط هنا لإضافة ملفاتك',
    step2Tf: 'أضف ملفاتك',
    printFilesHere: 'ملفات {n}',
    printFilesIn: 'ملفات {n} ({c})',
    noPrintFiles: 'لا توجد ملفات بعد — ابدأ بالرفع!',
    switchModeConfirm: 'تغيير الوضع؟ سيتم مسح قائمة الملفات الحالية.',
    switchWhileUploading: 'الرجاء الانتظار حتى ينتهي الرفع أو إلغاؤه أولاً.',
    step2Print: 'أضف ملفات للطباعة',
    step3Print: 'اضغط "ابدأ الرفع" بالأسفل',
    cancelOne: 'إلغاء',
    removeOne: '✕',
    fbTrying: 'جارٍ المحاولة بطريقة أخرى…',
    fbDone: '✓ تم الرفع (طريقة بديلة)',
    gasNoDoPost: 'سيرفر المدرسة لا يزال ينقصه واجهة الرفع (doPost). افتح Apps Script ← الصق ملف Code.gs الجديد ← حفظ ← Deploy ← Manage deployments ← New version ← Deploy.',
    gasHtml: 'استجابة غير متوقعة من Apps Script. الرجاء نشر أحدث نسخة من Code.gs كإصدار جديد.',
    netOffline: 'يبدو أنك غير متصل بالإنترنت. تحقق من الاتصال وحاول مرة أخرى.',
    ftNote: 'هذا التطبيق يرفع إلى نفس مجلدات Drive مثل',
    gasLink: 'تطبيق RLS على الويب',
    langToggle: 'EN',
    sessionExpired: 'انتهت جلسة الرفع — إعادة رفع {n}.',
    unknownErr: 'حدث خطأ ما: {e}',
    /* v21: وضع التركيز + نافذة الاقتران */
    focusTitle: 'وضع التركيز',
    focusOn: 'التركيز على الإرسال والتنزيل',
    focusOff: 'إيقاف التركيز',
    focusHint: 'وضع التركيز — يظهر الإرسال والتنزيل فقط. ملفاتك تذهب إلى المجلد الموضح بالأعلى.',
    focusExit: 'إيقاف',
    focusAuto: 'وضع التركيز مفعّل — الإرسال والتنزيل فقط.',
    pairTtl: 'ربط الهاتف',
    pairSub: 'امسح بتطبيق RLS — تدخل تلقائيًا',
    pairS1: 'افتح تطبيق RLS على هاتفك وامسح هذا الرمز',
    pairS2: 'يفتح مباشرة على مجلد ملفات المعلم الخاص بك',
    pairS3: 'أرسل الملفات من واتساب أو التطبيق — تصل إلى مجلدك على هذا الجهاز',
    pairFoot: 'لا حاجة لكتابة أسماء هنا. كل معلم يمسح بهاتفه ويدخل مجلده.',
    pairAdvBtn: 'الإعدادات',
    pairLblToken: 'رمز الجسر (Token)',
    pairLblPwa: 'رابط التطبيق (PWA)',
    pairLblLan: 'عنوان الجهاز — يكفي الـ IP (مثل 192.168.1.220)',
    pairSaved: 'يُحفظ تلقائيًا على هذا الجهاز.',
    pairPcOpen: 'افتح نسخة الجهاز',
    pairPcShow: 'الهاتف يتصل بـ: {u}',
    pairWarnLocal: 'عنوان الجهاز localhost — الهواتف لا تستطيع استخدامه. اكتب IP الجهاز في الإعدادات بالأسفل.',
    pairNoBridge: 'تعذر معرفة عنوان الجهاز — اكتب IP الجهاز في الإعدادات بالأسفل.',
    pairFollow: '✓ تم الاتصال: {n} — جارٍ فتح المجلد هنا…',
    pairTip: 'نصيحة (كروم): افتح التطبيق على الهاتف ← القائمة ⋮ ← <b>إضافة إلى الشاشة الرئيسية</b> ← تثبيت. عندها كل مسح للرمز يفتح التطبيق المثبَّت نفسه — لا المتصفح.',
    showPc: 'إظهار خيارات الجهاز (واي فاي)',
    hidePc: 'إخفاء خيارات الجهاز (واي فاي)'
  }
};

const SUBJECT_KEY = {
  'Arabic': 'ar', 'English': 'en', 'French': 'fr', 'Math': 'ma',
  'Quran': 'qu', 'Religion': 're', 'Science': 'sc', 'ICT': 'ic',
  'Social_Studies': 'ss'
};
function subjTKey(subj) {
  const k = SUBJECT_KEY[subj];
  return k ? ('subjectName_' + k) : null;
}

/* ───────── state ───────── */
let LANG = 'en';
let THEME = 'dark';
let MODE = 'school';
let CFG = null;
let files = [];            // queue entries
let uploading = false;
let cancelAllRequested = false;

const gradeFileCache = {};
const gradeInFlight = {};
let printFilesCache = {};
let printInFlight = null;

/* ───────── helpers ───────── */
const $ = (id) => document.getElementById(id);
const t = (key, vars) => {
  let s = (T[LANG] && T[LANG][key]) || T.en[key] || key;
  if (vars) Object.keys(vars).forEach((k) => { s = s.split('{' + k + '}').join(vars[k]); });
  return s;
};
const subjectLabel = (name) => {
  const k = subjTKey(name);
  return k ? t(k) : name;
};
const fmtSize = (b) => b < 1024 ? b + ' B'
  : b < 1048576 ? (b / 1024).toFixed(1) + ' KB'
  : b < 1073741824 ? (b / 1048576).toFixed(2) + ' MB'
  : (b / 1073741824).toFixed(2) + ' GB';
const fmtSpeed = (bps) => bps > 1048576 ? (bps / 1048576).toFixed(1) + ' MB/s'
  : bps > 1024 ? (bps / 1024).toFixed(0) + ' KB/s'
  : Math.round(bps) + ' B/s';
const getExt = (n) => ((n.split('.').pop() || 'bin').toLowerCase().slice(0, 4));
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sanitizePrinterName = (name) => String(name || '').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 60);
/* person name: trim, single spaces, capitalise Latin words (Ahmed Ali) */
const normPersonName = (name) => {
  const s = sanitizePrinterName(name).replace(/\s+/g, ' ').trim();
  return s.split(' ').map((wd) => (/^[a-z\u00e0-\u024f]/.test(wd) ? wd.charAt(0).toUpperCase() + wd.slice(1) : wd)).join(' ');
};
/* rule: Firstname Lastname (at least two words) */
const nameOk = (name) => { const s = sanitizePrinterName(name); return !!s && s.replace(/\s+/g, ' ').trim().split(' ').length >= 2; };

function toast(msg, type) {
  const c = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + (type || '');
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .3s';
    setTimeout(() => el.remove(), 300);
  }, 5000);
}

function applySuffixToName(name, suffix) {
  if (!suffix) return name;
  const dot = name.lastIndexOf('.');
  if (dot > 0) return name.slice(0, dot) + '-' + suffix + name.slice(dot);
  return name + '-' + suffix;
}

function subjectCode(subj) {
  if (CFG && CFG.subjectCodes && CFG.subjectCodes[subj]) return CFG.subjectCodes[subj];
  return String(subj).toLowerCase().slice(0, 2);
}
function computeSuffix() {
  const grade = $('grade').value;
  const subj = $('subject').value;
  if ((MODE !== 'school' && MODE !== 'sfiles') || !grade || !subj) return '';
  return grade + '-' + subjectCode(subj);
}
function isSuffixOn() { return $('autoSuffix').checked; }

/* ───────── theme / lang / mode ───────── */
function applyTheme() {
  document.body.classList.toggle('theme-light', THEME === 'light');
  $('themeBtn').innerHTML = ico(THEME === 'light' ? 'moon' : 'sun');
  try { localStorage.setItem(LS_THEME, THEME); } catch (e) {}
}
function loadTheme() {
  try {
    const v = localStorage.getItem(LS_THEME);
    if (v === 'light' || v === 'dark') THEME = v;
  } catch (e) {}
  applyTheme();
}
$('themeBtn').addEventListener('click', () => {
  THEME = THEME === 'light' ? 'dark' : 'light';
  applyTheme();
});

function loadLang() {
  try {
    const v = localStorage.getItem(LS_LANG);
    if (v === 'ar' || v === 'en') LANG = v;
  } catch (e) {}
  document.documentElement.dir = LANG === 'ar' ? 'rtl' : 'ltr';
  document.documentElement.lang = LANG;
}
$('langBtn').addEventListener('click', () => {
  LANG = LANG === 'ar' ? 'en' : 'ar';
  document.documentElement.dir = LANG === 'ar' ? 'rtl' : 'ltr';
  document.documentElement.lang = LANG;
  try { localStorage.setItem(LS_LANG, LANG); } catch (e) {}
  applyStaticTranslations();
  if (CFG) {
    autoSetTypeForSubject({ keepSel: true });
    refreshSubjects(true);
    buildSubfolderOptions(currentSubfolder());
    updateDestination();
    renderRecent();
    renderList();
    applyMode();
    const grade = $('grade').value;
    if (MODE === 'school' && grade && gradeFileCache[grade]) {
      renderExistingList(gradeFileCache[grade], 'cached');
    }
    if (MODE === 'print') refreshPrintFiles(false);
    if (MODE === 'tfiles') refreshBrowse(false);
  }
  renderServerChips();
  refreshLanBanner();
});

function applyStaticTranslations() {
  $('hTitle').innerHTML = '<span class="logo-mark"><img src="/icon.svg" alt="" width="32" height="32" decoding="async"></span>' + t('appTitle');
  $('otaHint').textContent = t('otaHint');
  $('codeEntry').placeholder = t('codePlaceholder');
  { const nh = document.getElementById('nameHint'); if (nh) nh.textContent = t('nameHint'); }
  $('codeGo').textContent = t('codeGo');
  $('pickBtn').innerHTML = ico('upload') + '<span>' + t('pickFiles') + '</span>';
  { const pb = document.getElementById('pairBtn'); if (pb) pb.title = t('pairBtnT');
    const pl = document.getElementById('pairBtnLbl'); if (pl) pl.textContent = t('pairBtn'); }
  { const si = document.getElementById('browseSearch'); if (si) si.placeholder = t('searchPh');
    const bmL = document.getElementById('bulkMoveLbl'); if (bmL) bmL.textContent = t('selMove');
    const bdL = document.getElementById('bulkDelLbl'); if (bdL) bdL.textContent = t('selDelete');
    const bdl = document.getElementById('bulkDlLbl'); if (bdl) bdl.textContent = t('dlBtn');
    const nfb = document.getElementById('nfBtnLbl'); if (nfb) nfb.textContent = t('newFolder');
    const nfn = document.getElementById('nfName'); if (nfn) nfn.placeholder = t('nfPh'); }
  { const dt = document.getElementById('diagTitle'); if (dt) dt.textContent = t('diagTitle');
    const dc = document.getElementById('diagCopyLbl'); if (dc) dc.textContent = t('diagCopy');
    const dcl = document.getElementById('diagClearLbl'); if (dcl) dcl.textContent = t('diagClear');
    const dn = document.getElementById('diagNote'); if (dn) dn.textContent = t('diagNote'); }
  { const ip = document.getElementById('installPillLbl'); if (ip) ip.textContent = t('instApp'); }
  $('modeSubSchool').textContent = t('modeSubDrive');
  $('modeSubPrint').textContent = t('modeSubDrive');
  $('modeSubTfiles').textContent = t('modeSubPc');
  $('modeSubSfiles').textContent = t('modeSubPc');
  applyShowPc();
  renderChipGroups();
  $('wizDestLbl').textContent = t('wizDest');
  $('clearDoneLbl').textContent = t('clearDone');
  { const rlb = document.getElementById('retryAllLbl'); if (rlb) rlb.textContent = t('retryFailed'); }
  $('srvTestLbl').textContent = t('srvTestLbl');
  $('gasTestLbl').textContent = t('gasTestLbl');
  $('srvColNm').textContent = t('srvColNm');
  $('srvColUrl').textContent = t('srvColUrl');
  $('srvColFld').textContent = t('srvColFld');
  $('hSub').textContent = t('appSub');
  { const el = document.getElementById('portalLbl'); if (el) el.textContent = t('portalLbl');
    const es = document.getElementById('portalSub'); if (es) es.textContent = t('portalSub'); }
  $('quickPicksLbl').textContent = t('quickPicks');
  $('clearRecentBtn').innerHTML = ico('trash') + ' ' + t('clearAll');
  $('step1Lbl').textContent = t('step1');
  $('lblGrade').textContent = t('grade');
  $('lblSubject').textContent = t('subject');
  $('lblSubfolder').textContent = t('subfolder');
  $('subfolderHint').textContent = t('subfolderHint');
  $('lblType').textContent = t('type');
  $('lblNotes').textContent = t('notes');
  $('notes').placeholder = t('notesPlaceholder');
  $('optChoose').textContent = t('optChoose');
  $('optLevel').textContent = t('optLevel');
  $('optLanguage').textContent = t('optLanguage');
  $('destHdrText').textContent = t('destHdr');
  $('fullPathLbl').textContent = t('fullPathLbl');
  $('autoTagTitle').textContent = t('autoTagTitle');
  $('autoTagDesc').textContent = t('autoTagDesc');
  $('autoTagPreview').textContent = t('autoTagPreview');
  $('existingSummary').textContent = t('filesHere');
  $('langBtn').textContent = t('langToggle');
  $('modeSchoolLbl').textContent = t('modeSchool');
  $('modePrintLbl').textContent = t('modePrint');
  $('modeTfilesLbl').textContent = t('modeTfiles');
  $('modeSfilesLbl').textContent = t('modeSfiles');
  $('lblServer').textContent = t('lblServer');
  $('serverHint').textContent = t('serverHint');
  $('browseSummary').textContent = t('browseTitle');
  $('scopeMine').innerHTML = ico('user') + ' ' + t('scopeMine');
  $('scopeSchool').innerHTML = ico('folder') + ' ' + t('scopeSchool');
  $('setSrvHd').textContent = t('setSrvHd');
  $('srvAddLbl').textContent = t('srvAddLbl');
  $('srvNote').innerHTML = t('srvNote');
  $('setNameHd').textContent = t('setNameHd');
  $('setName').placeholder = t('printNamePlaceholder');
  $('setNameNote').textContent = t('setNameNote');
  $('setTokHd').textContent = t('setTokHd');
  $('setTokNote').textContent = t('setTokNote');
  $('setGasHd').textContent = t('setGasHd');
  $('setGasNote').textContent = t('setGasNote');
  notifApplyTexts();
  $('setSaveLbl').textContent = t('setSaveLbl');
  $('setCancelLbl').textContent = t('setCancelLbl');
  try { $('setTopTitle').textContent = t('setTopTitle'); } catch (eS1) {}
  $('printerName').placeholder = t('printNamePlaceholder');
  $('ncHint').textContent = t('printNameHint');
  $('uploadBtn').textContent = uploading ? t('uploadingSt') : uploadBtnLabel();
  $('cancelAllBtn').textContent = t('cancelAll');
  $('ftNote').textContent = t('ftNote');
  $('gasLink').textContent = t('gasLink');
  /* v1.5: legal footer — localised labels for the privacy / terms links */
  try { $('ftPriv').textContent = t('ftPriv'); } catch (e0) {}
  try { $('ftTerms').textContent = t('ftTerms'); } catch (e1) {}
  updateNameUI();
  updatePathPreview();
}

/* ───────── v21: header folder chip — always shows WHERE files go ───────── */
function updateFolderChip() {
  const el = $('folderName');
  if (!el) return;
  const nm = sanitizePrinterName($('printerName').value);
  const srv = activeServer();
  const host = srv && srv.url ? hostOf(srv.url) : '';
  if (MODE === 'school') {
    if (CFG) el.innerHTML = ico('cloud') + escapeHtml(CFG.folderName);
  } else if (MODE === 'sfiles') {
    el.innerHTML = ico('folder') + escapeHtml(t('sfilesFolderLabel') + (host ? ' · ' + host : ''));
  } else if (MODE === 'print') {
    el.innerHTML = ico('printer') + escapeHtml(t('printFolderLabel') + (nm ? ' · ' + nm : ''));
  } else if (MODE === 'tfiles') {
    el.innerHTML = ico('user') + escapeHtml(t('tfilesFolderLabel') + (nm ? ' · ' + nm : '') + (host ? ' · ' + host : ''));
  }
}

/* ───────── v21: focus mode — upload/download only, distractions hidden ─────────
   Teachers land in their own folder from a QR scan and only ever send or
   download files; everything else (destination pickers, portal, quick picks,
   code entry…) collapses away. Exit with the target button or the Exit pill. */
const LS_FOCUS = 'rls_pwa_focus_v1';
let FOCUS = false;
function loadFocus() {
  try { FOCUS = localStorage.getItem(LS_FOCUS) === '1'; } catch (e) {}
  applyFocus();
}
function applyFocus() {
  document.body.classList.toggle('focus-mode', FOCUS);
  const fb = $('focusBtn');
  if (fb) {
    fb.classList.toggle('on', FOCUS);
    fb.title = FOCUS ? t('focusOff') : t('focusOn');
  }
  const hint = $('focusHint');
  if (hint) hint.textContent = t('focusHint');
  const ex = $('focusExit');
  if (ex) ex.textContent = t('focusExit');
}
function setFocus(on, quiet) {
  FOCUS = !!on;
  try { localStorage.setItem(LS_FOCUS, FOCUS ? '1' : '0'); } catch (e) {}
  applyFocus();
  if (!quiet) toast(FOCUS ? t('focusOn') : t('focusOff'), FOCUS ? 'ok' : '');
}
$('focusBtn').addEventListener('click', () => setFocus(!FOCUS));
$('focusExit').addEventListener('click', () => setFocus(false));

/* ───────── v22: PC (Wi-Fi) destinations hidden by default ─────────
   Internet-only users see just School Data + Print; Teacher/School Files
   appear behind a "Show PC options" toggle. Pairing or landing in a PC mode
   switches it on automatically, and the choice is remembered. */
const LS_SHOWPC = 'rls_pwa_showpc_v1';
let SHOW_PC = false;
function loadShowPc() {
  try { SHOW_PC = localStorage.getItem(LS_SHOWPC) === '1'; } catch (e) {}
  if (MODE === 'tfiles' || MODE === 'sfiles') SHOW_PC = true;   // never trap a PC mode
  applyShowPc();
}
function applyShowPc() {
  document.body.classList.toggle('pc-hidden', !SHOW_PC);
  const lbl = $('pcToggleLbl');
  if (lbl) lbl.textContent = t(SHOW_PC ? 'hidePc' : 'showPc');
}
function setShowPc(on) {
  SHOW_PC = !!on;
  try { localStorage.setItem(LS_SHOWPC, SHOW_PC ? '1' : '0'); } catch (e) {}
  applyShowPc();
}
$('pcToggleBtn').addEventListener('click', () => setShowPc(!SHOW_PC));

/* ───────── mode ───────── */
function loadMode() {
  try {
    let v = localStorage.getItem(LS_MODE);
    if (v === 'printings') v = 'print';   // old stored name
    if (v === 'school' || v === 'print' || v === 'tfiles' || v === 'sfiles') MODE = v;
  } catch (e) {}
}
function saveMode() { try { localStorage.setItem(LS_MODE, MODE); } catch (e) {} }

function applyMode() {
  if (MODE !== 'tfiles') showOta(null);
  const schoolUi = (MODE === 'school' || MODE === 'sfiles');
  const nameUi = (MODE === 'print' || MODE === 'tfiles');
  $('schoolView').classList.toggle('hidden', !schoolUi);
  $('printView').classList.toggle('hidden', !nameUi);
  document.querySelectorAll('.mode-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === MODE);
  });

  if (MODE === 'school') {
    updateFolderChip();
    $('existingSection').style.display = (CFG && CFG.showExisting) ? 'block' : 'none';
    $('dropIco').innerHTML = ico('book');
    $('dropTitle').textContent = t('dropTitle');
    $('dropDesc').textContent = t('dropDesc');
    $('step2Lbl').textContent = t('step2');
    $('step3Lbl').textContent = t('step3');
    refreshExisting(false);
  } else if (MODE === 'sfiles') {
    updateFolderChip();
    $('existingSection').style.display = 'none';
    $('dropIco').innerHTML = ico('folder');
    $('dropTitle').textContent = t('dropTitle');
    $('dropDesc').textContent = t('dropDesc');
    $('step2Lbl').textContent = t('step2');
    $('step3Lbl').textContent = t('step3');
  } else if (MODE === 'print') {
    updateFolderChip();
    $('dropIco').innerHTML = ico('printer');
    $('dropTitle').textContent = t('printDropTitle');
    $('dropDesc').textContent = t('printDropDesc');
    $('step2Lbl').textContent = t('step2Print');
    $('step3Lbl').textContent = t('step3Print');
    refreshPrintFiles(false);
  } else if (MODE === 'tfiles') {
    updateFolderChip();
    $('dropIco').innerHTML = ico('user');
    $('dropTitle').textContent = t('dropTitleTf');
    $('dropDesc').textContent = t('dropDesc');
    $('step2Lbl').textContent = t('step2Tf');
    $('step3Lbl').textContent = t('step3Print');
    $('printFilesSection').style.display = 'none';
    refreshBrowse(false);
    issueOta();
  }

  $('serverGroup').style.display = (MODE === 'tfiles' || MODE === 'sfiles') ? 'flex' : 'none';
  $('browseSection').style.display = (MODE === 'tfiles') ? 'block' : 'none';

  updatePathPreview();
  updateDestination();
  updateUploadBtn();
  renderList();
}

function trySwitchMode(newMode) {
  if (newMode === MODE) { closeSettings(); return; }
  if (uploading) { toast(t('switchWhileUploading'), 'er'); return; }
  MODE = newMode;
  saveMode();
  closeSettings();
  applyMode();
  updateDestination();
  refreshLanBanner();
}
document.querySelectorAll('.mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => trySwitchMode(btn.dataset.mode));
});

/* ───────── GAS communication ───────── */
async function gasGet(params) {
  const url = GAS_URL + (GAS_URL.includes('?') ? '&' : '?') + params + '&_ts=' + Date.now();
  let res;
  try {
    res = await fetch(url, { method: 'GET', cache: 'no-store', redirect: 'follow' });
  } catch (e) {
    throw new Error(!navigator.onLine ? t('netOffline') : ('HTTP GET failed: ' + e.message));
  }
  const txt = await res.text();
  let data = null;
  try { data = JSON.parse(txt); } catch (e) {}
  if (!data) {
    if (txt.includes('doPost')) throw new Error(t('gasNoDoPost'));
    if (txt.indexOf('<') === 0) throw new Error(t('gasHtml'));
    throw new Error('HTTP ' + res.status);
  }
  return data;
}

async function gasPost(payload) {
  let res;
  try {
    res = await fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      redirect: 'follow'
    });
  } catch (e) {
    /* "Failed to fetch" on POST while GET works usually means the deployed
     * script still has no doPost (GAS answers with a CORS-less HTML error
     * page, which the browser hides as a network error). Give actionable hint. */
    if (!navigator.onLine) throw new Error(t('netOffline'));
    let doPostHint = false;
    try {
      const probe = await fetch(GAS_URL + '?action=config&_ts=' + Date.now(), { cache: 'no-store' });
      if (probe.ok) doPostHint = true;
    } catch (e2) { /* GET also fails → plain network problem */ }
    throw new Error(doPostHint ? t('gasNoDoPost') : ('HTTP POST failed: ' + e.message));
  }
  const txt = await res.text();
  let data = null;
  try { data = JSON.parse(txt); } catch (e) {}
  if (!data) {
    if (txt.includes('doPost')) throw new Error(t('gasNoDoPost'));
    if (txt.indexOf('<') === 0) throw new Error(t('gasHtml'));
    throw new Error('HTTP ' + res.status);
  }
  return data;
}

/* ───────── config & dropdowns ───────── */
function currentSubfolder() {
  const v = $('subfolder').value;
  if (!v || v === '__custom__') return '';
  return v;
}

function loadCustomSubfolders() {
  try { return JSON.parse(localStorage.getItem(LS_SUBFOLDERS)) || []; } catch (e) { return []; }
}
function saveCustomSubfolders(arr) {
  try { localStorage.setItem(LS_SUBFOLDERS, JSON.stringify(arr.slice(0, 20))); } catch (e) {}
}
function buildSubfolderOptions(selectedValue) {
  const customs = loadCustomSubfolders();
  const all = [...DEFAULT_SUBFOLDERS, ...customs];
  const unique = [...new Set(all)];
  const sel = $('subfolder');
  sel.innerHTML = '<option value="">' + t('subjectRoot') + '</option>';
  unique.forEach((name) => {
    const o = document.createElement('option');
    o.value = name; o.textContent = name;
    sel.appendChild(o);
  });
  const customOpt = document.createElement('option');
  customOpt.value = '__custom__';
  customOpt.textContent = t('addNew');
  sel.appendChild(customOpt);
  sel.value = (selectedValue && unique.includes(selectedValue)) ? selectedValue : '';
  renderChipGroups();
}

function refreshSubjects(preserveType) {
  const grade = $('grade').value;
  const g = (CFG.grades || []).find((x) => x.id === grade);
  const subjects = g ? g.subjects : [];
  const currentSubj = $('subject').value;
  const sSel = $('subject');
  sSel.innerHTML = '';
  subjects.forEach((s) => {
    const o = document.createElement('option');
    o.value = s;
    o.textContent = subjectLabel(s);
    sSel.appendChild(o);
  });
  if (subjects.includes(currentSubj)) {
    sSel.value = currentSubj;
  } else if (subjects.length) {
    sSel.value = subjects[0];
  }
  renderChipGroups();
  if (!preserveType) autoSetTypeForSubject();
}

function isBothSubject(subj) {
  return (CFG && CFG.bothSubjects) ? CFG.bothSubjects.includes(subj) : false;
}

function autoSetTypeForSubject(opts) {
  opts = opts || {};
  const subj = $('subject').value;
  const hint = $('subjectHint');
  const typeSel = $('type');
  const bothOpt = typeSel.querySelector('option[value="both"]');

  if (isBothSubject(subj)) {
    if (bothOpt) bothOpt.textContent = t('optBoth') + '  ⭐ ' + t('recommended');
    typeSel.value = 'both';
    typeSel.classList.remove('warn');
    hint.style.display = 'flex';
    $('subjectHintText').textContent = t('subjectRecommended', { s: subjectLabel(subj) });
  } else {
    if (bothOpt) bothOpt.textContent = t('optBoth');
    if (opts.keepSel && typeSel.value) {
      hint.style.display = 'none';
    } else {
      typeSel.value = '';
      hint.style.display = 'flex';
      $('subjectHintText').textContent = t('subjectMustPick', { s: subjectLabel(subj) });
    }
  }
}

/* ───────── destination card ───────── */
function flashDestination() {
  const card = $('destinationCard');
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 900);
}

function updateDestination() {
  const card = $('destinationCard');
  if (MODE === 'print') {
    card.classList.remove('warn');
    const nm = sanitizePrinterName($('printerName').value) || t('printPathPlaceholder');
    $('destMain').textContent = t('printFolderLabel') + ' · ' + nm;
    $('fullPathLines').innerHTML =
      '<div class="fp-line"><span class="fp-ico">' + ico('file') + '</span><span class="fp-path">' +
      escapeHtml(t('printFolderLabel')) + '<span class="fp-sep"> / </span><span class="fp-file">' +
      escapeHtml(sanitizePrinterName($('printerName').value) || EXAMPLE_FILENAME) +
      '</span></span></div>';
    saveLastPick();
    return;
  }

  if (MODE === 'tfiles') {
    const nm = sanitizePrinterName($('printerName').value);
    const srv = activeServer();
    if (!nm) {
      card.classList.add('warn');
      $('destMain').textContent = t('tfilesFolderLabel') + ' · ' + t('printPathPlaceholder');
      $('fullPathLines').innerHTML = '<div class="fp-empty">' + t('fullPathPending') + '</div>';
    } else {
      card.classList.remove('warn');
      $('destMain').textContent = t('tfilesFolderLabel') + ' · ' + nm + (srv && srv.url ? ' · ' + srv.name : '');
      const host = srv && srv.url ? hostOf(srv.url) : 'PC';
      const fn = (isSuffixOn() && computeSuffix()) ? applySuffixToName(EXAMPLE_FILENAME, computeSuffix()) : EXAMPLE_FILENAME;
      const tfold = folderForServer(srv && srv.url, 'teacher');
      $('fullPathLines').innerHTML =
        '<div class="fp-line"><span class="fp-ico">' + ico('file') + '</span><span class="fp-path">\\\\' +
        escapeHtml(host) + '<span class="fp-sep">\\</span>' + escapeHtml(tfold) + '<span class="fp-sep">\\</span><span class="fp-file">' +
        escapeHtml(nm) + '</span><span class="fp-sep">\\</span>' +
        escapeHtml(fn) + '</span></div>';
    }
    return;
  }

  const grade = $('grade').value || '?';
  const subj = $('subject').value || '?';
  const type = $('type').value || '';
  const sub = currentSubfolder();
  const subjL = subjectLabel(subj);
  const suffix = computeSuffix();
  const autoTag = isSuffixOn();
  const exampleOut = autoTag && suffix ? applySuffixToName(EXAMPLE_FILENAME, suffix) : EXAMPLE_FILENAME;
  const typeSel = $('type');
  const isLocal = (MODE === 'sfiles');
  const srv = activeServer();
  const host = srv && srv.url ? hostOf(srv.url) : 'PC';
  const sfold = folderForServer(srv && srv.url, 'school');
  const prefix = isLocal ? '\\\\' + host + '<span class="fp-sep">\\</span>' + escapeHtml(sfold) + '<span class="fp-sep">\\</span>' : '';
  const joiner = isLocal ? '\\' : ' / ';
  const mkPath = (g) => [g, subj].concat(sub ? [sub] : []).join(isLocal ? '\\' : ' / ');

  if (!type) {
    card.classList.add('warn');
    typeSel.classList.add('warn');
    const pkT = document.getElementById('pickType'); if (pkT) pkT.classList.add('warn');
    $('destMain').textContent = grade + ' · ' + subjL + ' · ' + t('pickFirst');
    $('fullPathLines').innerHTML = '<div class="fp-empty">' + t('fullPathPending') + '</div>';
  } else {
    card.classList.remove('warn');
    typeSel.classList.remove('warn');
    const pkT = document.getElementById('pickType'); if (pkT) pkT.classList.remove('warn');
    const typeLabel = type === 'both' ? t('optBoth') : type === 'level' ? t('optLevel') : t('optLanguage');
    const subLabel = sub ? ' · ' + sub : '';
    $('destMain').textContent = grade + ' · ' + subjL + subLabel + ' · ' + typeLabel + (isLocal ? ' · PC' : '');

    const lines = [];
    if (type === 'level' || type === 'both') lines.push(mkPath(grade));
    if (type === 'language' || type === 'both') lines.push(mkPath(grade + 'L'));
    $('fullPathLines').innerHTML = lines.map((folder) =>
      '<div class="fp-line"><span class="fp-ico">' + ico('file') + '</span><span class="fp-path">' + prefix +
      escapeHtml(folder) + '<span class="fp-sep">' + joiner + '</span><span class="fp-file">' +
      escapeHtml(exampleOut) + '</span></span></div>'
    ).join('');
  }

  $('suffixExample').textContent = EXAMPLE_FILENAME + ' → ' + exampleOut;
  saveLastPick();
}

/* ───────── last pick & recent ───────── */
function saveLastPick() {
  if (MODE !== 'school' && MODE !== 'sfiles') return;
  const p = {
    grade: $('grade').value,
    subject: $('subject').value,
    type: $('type').value,
    subfolder: currentSubfolder()
  };
  try { localStorage.setItem(LS_LASTPICK, JSON.stringify(p)); } catch (e) {}
}
function loadLastPick() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_LASTPICK));
    if (v && v.grade && v.subject) return v;
  } catch (e) {}
  return null;
}
function loadRecent() {
  try { return JSON.parse(localStorage.getItem(LS_RECENT)) || []; } catch (e) { return []; }
}
function saveRecent(arr) {
  try { localStorage.setItem(LS_RECENT, JSON.stringify(arr.slice(0, RECENT_MAX))); } catch (e) {}
}
function addRecentChoice(grade, subject, type) {
  if (!grade || !subject || !type) return;
  let arr = loadRecent();
  arr = arr.filter((x) => !(x.grade === grade && x.subject === subject && x.type === type));
  arr.unshift({ grade, subject, type, ts: Date.now() });
  saveRecent(arr.slice(0, RECENT_MAX));
  renderRecent();
}
function removeRecentChoice(idx) {
  const arr = loadRecent();
  arr.splice(idx, 1);
  saveRecent(arr);
  renderRecent();
}
function renderRecent() {
  const arr = loadRecent();
  const box = $('recentBox');
  if (!arr.length) { box.style.display = 'none'; return; }
  box.style.display = 'block';
  const typeLabel = (ty) => ty === 'both' ? t('optBoth').split(' ')[0] : ty === 'level' ? t('level') : t('language');
  $('recentChips').innerHTML = arr.map((c, i) =>
    '<button class="chip" data-i="' + i + '">' +
    '<span class="lbl2">' + escapeHtml(c.grade) + ' · ' + escapeHtml(subjectLabel(c.subject)) + '</span>' +
    '<span class="ty">' + typeLabel(c.type) + '</span>' +
    '<span class="chip-x" data-del="' + i + '">✕</span>' +
    '</button>'
  ).join('');
  $('recentChips').querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      if (e.target.classList.contains('chip-x')) return;
      const c = loadRecent()[parseInt(btn.dataset.i, 10)];
      if (c) applyChoice(c);
    });
  });
  $('recentChips').querySelectorAll('.chip-x').forEach((x) => {
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      removeRecentChoice(parseInt(x.dataset.del, 10));
    });
  });
}
function applyChoice(c) {
  $('grade').value = c.grade;
  refreshSubjects(true);
  $('subject').value = c.subject;
  if (isBothSubject(c.subject)) $('type').value = 'both';
  else if (c.type) $('type').value = c.type;
  else $('type').value = '';
  autoSetTypeForSubject({ keepSel: true });
  buildSubfolderOptions(c.subfolder || '');
  updateDestination();
  refreshExisting(false);
  saveLastPick();
  flashDestination();
}

/* ───────── printer name (print mode) ───────── */
function loadPrinterName() {
  try { return localStorage.getItem(LS_PRINTER) || ''; } catch (e) { return ''; }
}
function savePrinterName(v) {
  try { localStorage.setItem(LS_PRINTER, v); } catch (e) {}
}
function updateNameUI() {
  const raw = $('printerName').value;
  const clean = normPersonName(raw);
  const initial = clean ? clean.charAt(0) : '?';
  $('ncAvatar').textContent = initial;
  $('ncAvatar').style.opacity = clean ? '1' : '.55';
  $('printHello').textContent = clean ? t('printHelloBack', { n: clean }) : t('printHelloNew');
  $('printerName').classList.toggle('warn', raw.length > 0 && (!clean || !nameOk(raw)));
  const nh = document.getElementById('nameHint');
  if (nh) nh.style.display = (raw.length > 0 && !nameOk(raw)) ? 'flex' : 'none';
  updateFolderChip();
}
function updatePathPreview() {
  const clean = sanitizePrinterName($('printerName').value);
  const folder = (MODE === 'tfiles') ? t('tfilesFolderLabel') : t('printFolderLabel');
  if (clean) {
    $('ncPath').innerHTML = escapeHtml(folder) + '<span class="fp-sep"> / </span><span class="pp-name">' +
      escapeHtml(clean) + '</span><span class="fp-sep"> / </span><span class="pp-name">' + escapeHtml(EXAMPLE_FILENAME) + '</span>';
  } else {
    $('ncPath').innerHTML = escapeHtml(folder) + '<span class="fp-sep"> / </span><span class="pp-placeholder">' +
      escapeHtml(t('printPathPlaceholder')) + '</span><span class="fp-sep"> / </span><span class="pp-placeholder">' + escapeHtml(EXAMPLE_FILENAME) + '</span>';
  }
}
let nameDebounceTimer = null;
$('printerName').addEventListener('input', () => {
  updateNameUI();
  updateDestination();
  const clean = sanitizePrinterName($('printerName').value);
  savePrinterName(clean);
  if (nameDebounceTimer) clearTimeout(nameDebounceTimer);
  if (!clean) { $('printFilesSection').style.display = 'none'; showOta(null); return; }
  nameDebounceTimer = setTimeout(() => { if (MODE === 'tfiles') { refreshBrowse(false); issueOta(); } else refreshPrintFiles(false); }, 700);
});
$('printerName').addEventListener('blur', () => {
  const clean = normPersonName($('printerName').value);
  if ($('printerName').value !== clean) $('printerName').value = clean;
  if (clean && !nameOk(clean)) toast(t('nameTwoWords'), 'er');
  savePrinterName(clean);
  updateNameUI();
  updateDestination();
  if (nameDebounceTimer) clearTimeout(nameDebounceTimer);
  if (MODE === 'tfiles') { refreshBrowse(true); issueOta(); } else refreshPrintFiles(false);
});

/* ───────── dropdown change handlers ───────── */
$('grade').addEventListener('change', () => {
  refreshSubjects();
  updateDestination();
  refreshExisting(false);
  flashDestination();
});
$('type').addEventListener('change', () => {
  updateDestination();
  refreshExisting(false);
  flashDestination();
});
$('subject').addEventListener('change', () => {
  autoSetTypeForSubject();
  updateDestination();
  refreshExisting(false);
  flashDestination();
});
$('subfolder').addEventListener('change', () => {
  if ($('subfolder').value === '__custom__') {
    const raw = prompt(t('newSubfolderPrompt'));
    if (raw && raw.trim()) {
      const clean = raw.trim().replace(/[\\/:*?"<>|]/g, '_').slice(0, 50);
      const customs = loadCustomSubfolders();
      if (!customs.includes(clean) && !DEFAULT_SUBFOLDERS.includes(clean)) {
        customs.unshift(clean);
        saveCustomSubfolders(customs);
      }
      buildSubfolderOptions(clean);
    } else {
      $('subfolder').value = '';
    }
  }
  updateDestination();
  flashDestination();
});
$('autoSuffix').addEventListener('change', () => {
  try { localStorage.setItem(LS_SUFFIX, $('autoSuffix').checked ? '1' : '0'); } catch (e) {}
  updateDestination();
  renderList();
});
function loadSuffixPref() {
  try {
    const v = localStorage.getItem(LS_SUFFIX);
    if (v !== null) $('autoSuffix').checked = (v === '1');
  } catch (e) {}
}
$('clearRecentBtn').addEventListener('click', () => {
  if (!loadRecent().length) return;
  if (confirm(t('clearAllConfirm'))) {
    try { localStorage.removeItem(LS_RECENT); } catch (e) {}
    renderRecent();
  }
});
$('existingRefresh').addEventListener('click', (e) => {
  e.preventDefault(); e.stopPropagation();
  const g = $('grade').value;
  if (g) delete gradeFileCache[g];
  refreshExisting(true);
});
$('printFilesRefresh').addEventListener('click', (e) => {
  e.preventDefault(); e.stopPropagation();
  const nm = sanitizePrinterName($('printerName').value);
  if (nm) delete printFilesCache[nm];
  refreshPrintFiles(true);
});

/* ───────── context ───────── */
function getContext() {
  if (MODE === 'print') {
    return { dest: 'print', mode: 'printings', printerName: normPersonName($('printerName').value) };
  }
  if (MODE === 'tfiles') {
    const srv = activeServer();
    return {
      dest: 'tfiles', mode: 'tfiles',
      printerName: normPersonName($('printerName').value),
      server: srv ? srv.url : '', serverName: srv ? srv.name : '', root: 'teacher'
    };
  }
  if (MODE === 'sfiles') {
    const srv = activeServer();
    return {
      dest: 'sfiles', mode: 'sfiles',
      grade: $('grade').value, subject: $('subject').value, type: $('type').value,
      subfolder: currentSubfolder(), notes: $('notes').value.trim(),
      suffix: isSuffixOn() ? computeSuffix() : '',
      server: srv ? srv.url : '', serverName: srv ? srv.name : '', root: 'school'
    };
  }
  return {
    dest: 'school', mode: 'school',
    grade: $('grade').value, subject: $('subject').value, type: $('type').value,
    subfolder: currentSubfolder(), notes: $('notes').value.trim(),
    suffix: isSuffixOn() ? computeSuffix() : ''
  };
}
function removeEntry(entry) {
  /* drop the persisted queue record too — otherwise the file comes back
     as "pending" on the next visit and uploads a second time */
  if (entry.qid) {
    removedQids.add(entry.qid);
    try { idbDel(entry.qid); } catch (e) {}
  }
  const i = files.indexOf(entry);
  if (i >= 0) {
    files.splice(i, 1);
    renderList();
    updateUploadBtn();
  }
}
/* qids explicitly removed this session — restorePending must never resurrect them */
const removedQids = new Set();
/* ── OTA key: short code bound to your Teacher Files folder on this PC ── */
function otaMap() {
  try { return JSON.parse(localStorage.getItem(LS_OTA) || '{}'); } catch (e) { return {}; }
}
function otaSave(m) {
  try { localStorage.setItem(LS_OTA, JSON.stringify(m)); } catch (e) {}
}
function otaKey() {
  return browseBase() + '|' + sanitizePrinterName($('printerName').value);
}
function showOta(code) {
  const chip = $('otaChip');
  if (!chip) return;
  if (MODE !== 'tfiles' || !code) { chip.style.display = 'none'; return; }
  $('otaCode').textContent = code;
  $('otaHint').textContent = t('otaHint');
  chip.style.display = 'flex';
}
async function issueOta() {
  if (pairOpen) return;   /* pairing modal is up: this page must not record pair events */
  const nm = sanitizePrinterName($('printerName').value);
  const base = browseBase();
  if (MODE !== 'tfiles' || !nm || !base) { showOta(null); return; }
  const m = otaMap();
  const hit = m[otaKey()];
  if (hit && hit.code) { showOta(hit.code); return; }
  try {
    const r = await fetch(base + '/code?token=' + encodeURIComponent(TOKEN) +
      '&name=' + encodeURIComponent(nm) + '&_ts=' + Date.now());
    const j = await r.json();
    if (j && j.ok && j.code) {
      m[otaKey()] = { code: j.code, name: nm };
      otaSave(m);
      showOta(j.code);
    } else { showOta(null); }
  } catch (e) { showOta(null); }
}
async function resolveOta() {
  const base = browseBase();
  const code = ($('codeEntry').value || '').trim().toUpperCase();
  if (!code) return;
  if (!base) { toast(t('srvDownHttp'), 'er'); return; }
  try {
    const nn = window.__pairNonce || '';
    const r = await fetch(base + '/resolve?token=' + encodeURIComponent(TOKEN) +
      '&code=' + encodeURIComponent(code) +
      (nn ? '&nonce=' + encodeURIComponent(nn) : '') + '&_ts=' + Date.now());
    const j = await r.json();
    if (j && j.ok && j.name) {
      $('printerName').value = j.name;
      savePrinterName(j.name);
      updateNameUI();
      updateDestination();
      browseRoot = 'teacher';
      browsePath = '';
      $('scopeMine').classList.add('on');
      $('scopeSchool').classList.remove('on');
      $('codeEntry').value = '';
      issueOta();
      await refreshBrowse(true);
      toast(t('codeOk', { n: j.name }), 'ok');
    } else {
      toast(t('codeBad'), 'er');
    }
  } catch (e) { toast(t('codeBad'), 'er'); }
}
$('codeGo').addEventListener('click', resolveOta);
$('codeEntry').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); resolveOta(); } });

/* ── QR login — three accepted formats, all land in the paired Teacher Files folder:
   1) path (new QR):  https://rlsschools.github.io/192.168.1.220_YKMLOL
   2) hash (older QRs): /#tf=CODE&nt=NONCE&srv=http://192.168.1.220:8080
   3) PC follow link from pair.html: /#srv=...&tk=...&tn=NAME&tp=SUB/PATH
      (the PC browser that showed the QR redirects itself here, into the same
       folder the phone opened after scanning)                             ── */
/* bare "192.168.1.220" or "192.168.1.220:8080" or full http://… -> http://host:8080 (always http, default port 8080) */
function normalizeServer(v) {
  v = String(v || '').trim().replace(/\/+$/, '');
  if (!v) return '';
  v = v.replace(/^https?:\/\//i, '');
  if (!/:\d{2,5}$/.test(v)) v += ':8080';
  return 'http://' + v;
}
function pairToApp(code, base, nonce, token) {
  code = String(code || '').toUpperCase();
  window.__pairNonce = String(nonce || '').toUpperCase();
  /* clean the URL so a refresh does not re-run the pairing */
  try { history.replaceState(null, '', '/'); } catch (e) {}
  base = normalizeServer(base);
  if (token) { TOKEN = token; saveToken(token); }
  if (!base && location.protocol === 'http:' && location.port) base = location.origin;
  if (base && !SERVERS.some((s) => s.url === base)) {
    SERVERS.unshift({ name: 'School PC', url: base, teacherFolder: SRV_DEF_TF, schoolFolder: SRV_DEF_SF });
    SERVERS = SERVERS.slice(0, 8);
    saveServers(SERVERS);
  }
  if (base) {
    ACTIVE_SERVER = base;
    try { localStorage.setItem(LS_ACTSRV, ACTIVE_SERVER); } catch (e) {}
  }
  const crossHttp = location.protocol === 'https:' && base && base.indexOf('http://') === 0;
  MODE = 'tfiles';
  saveMode();
  setShowPc(true);
  setTimeout(async () => {
    try {
      /* PC "follow" link (tn/tp from pair.html): put this browser in the same
         teacher folder the phone opened after scanning the QR */
      const pt = window.__pairTeacher || null;
      if (pt && pt.name) {
        $('printerName').value = sanitizePrinterName(pt.name);
        savePrinterName(pt.name);
        window.__pairTeacher = null;
      }
      applyMode();
      renderServerChips();
      /* a scanned teacher only ever sends/downloads — start in focus mode */
      setFocus(true, true);
      /* https app -> http PC: test it. Works if the browser allows it; otherwise offer the school copy */
      if (crossHttp) {
        let reach = false;
        try { const r = await fetchTimeout(base + '/health?token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now(), 3500); reach = !!(r && r.ok); } catch (e) {}
        if (!reach) { showPairFallback(base, code, token); toast(t('qrLogin'), 'ok'); return; }
      }
      toast(t('qrLogin'), 'ok');
      if (code) {                       /* old QR with a teacher code */
        $('codeEntry').value = code;
        await resolveOta();
      } else {                          /* new QR: server + token only -> use THIS phone's teacher key */
        browseRoot = 'teacher';
        browsePath = (pt && pt.path) ? String(pt.path).replace(/^\/+|\/+$/g, '') : '';
        $('scopeMine').classList.add('on');
        $('scopeSchool').classList.remove('on');
        updateNameUI();
        updateDestination();
        issueOta();
        await refreshBrowse(true);
      }
    } catch (e) {}
  }, 650);
}
function handlePairPath() {
  /* /192.168.1.220_YKMLOL  ·  /rls.local_ABC123  ·  /192.168.1.220:8080_XYZ789 */
  const seg = decodeURIComponent(location.pathname || '').replace(/^\/+/, '').replace(/\/+$/, '');
  const m = seg.match(/^([0-9A-Za-z.\-]+(?::\d{2,5})?)_([A-Za-z0-9]{4,12})$/);
  if (!m) return false;
  pairToApp(m[2], 'http://' + m[1], '');
  return true;
}
function handlePairHash() {
  const hsh = location.hash || '';
  if (!hsh || hsh.length < 6) return false;
  const get = (k) => { const m = hsh.match(new RegExp('[#&?]' + k + '=([^&]+)')); return m ? decodeURIComponent(m[1]) : ''; };
  const sv = get('srv');
  const tk = get('tk');
  const code = (get('tf') || get('pair')).toUpperCase();
  /* tn/tp: PC "follow" link from pair.html — land on the same teacher folder the phone opened */
  const tn = get('tn');
  const tp = get('tp');
  if (!sv && !code && !tn) return false;
  pairToApp(code, sv, get('nt'), tk);
  if (tn) window.__pairTeacher = { name: tn, path: tp || '' };
  return true;
}
/* one-tap hop to the school copy when the https app cannot touch the LAN PC */
function showPairFallback(base, code, token) {
  if (document.getElementById('pairFb')) return;
  const d = document.createElement('div');
  d.id = 'pairFb';
  d.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:60;' +
    'background:var(--b3);border:1px solid rgba(59,130,246,.55);border-radius:16px;padding:14px;' +
    'box-shadow:0 12px 34px rgba(0,0,0,.5);display:flex;flex-direction:column;gap:10px;max-width:560px;margin:0 auto';
  const msg = document.createElement('div');
  msg.style.cssText = 'font-size:13.5px;color:var(--t1);line-height:1.55';
  msg.textContent = t('pairFbMsg');
  const b = document.createElement('a');
  b.href = base + '/#srv=' + encodeURIComponent(base) +
    (token ? '&tk=' + encodeURIComponent(token) : '') +
    (code ? '&tf=' + encodeURIComponent(code) : '') +
    (window.__pairNonce ? '&nt=' + encodeURIComponent(window.__pairNonce) : '');
  b.style.cssText = 'display:flex;align-items:center;justify-content:center;background:var(--bl);color:#fff;' +
    'border-radius:12px;padding:13px;font-weight:700;font-size:15px;text-decoration:none';
  b.textContent = t('pairFbBtn');
  d.appendChild(msg);
  d.appendChild(b);
  document.body.appendChild(d);
}
$('otaCopy').addEventListener('click', () => {
  const v = $('otaCode').textContent;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(v).then(() => toast(t('otaCopied'), 'ok')).catch(() => {});
  }
});
/* ── files header (retry failed / clear finished) + pick button ── */
function updateWiz() {
  const anyErr = files.some((f) => f.status === 'err');
  const done = files.some((f) => f.status === 'ok' || f.status === 'err' || f.status === 'cancelled');
  const hd = $('filesHd');
  if (hd) hd.style.display = done ? 'flex' : 'none';
  const rb = document.getElementById('retryAllBtn');
  if (rb) rb.style.display = anyErr ? 'inline-flex' : 'none';
}
$('pickBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('fileInput').click();
});
$('clearDoneBtn').addEventListener('click', async () => {
  const done = files.filter((f) => f.status === 'ok' || f.status === 'err' || f.status === 'cancelled');
  if (!done.length) { toast(t('nothingDone'), 'er'); return; }
  for (const f of done) {
    if (f.qid) { try { await idbDel(f.qid); } catch (e) {} }
    const i = files.indexOf(f);
    if (i >= 0) files.splice(i, 1);
  }
  renderList();
});
/* ── settings: test PCs / test Drive ── */
async function fetchTimeout(url, ms) {
  const ac = new AbortController();
  const tm = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { cache: 'no-store', signal: ac.signal }); }
  finally { clearTimeout(tm); }
}
$('srvTestBtn').addEventListener('click', async () => {
  const out = $('srvTestOut');
  out.style.display = 'block';
  out.textContent = t('srvTesting');
  const lines = [];
  for (const sv of SERVERS) {
    if (!sv.url) { lines.push((sv.name || '?') + ' — ' + t('noServer')); continue; }
    try {
      const r = await fetchTimeout(sv.url.replace(/\/+$/, '') + '/health?token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now(), 4000);
      let j = null;
      try { j = await r.json(); } catch (e) {}
      if (j && j.ok && j.teacherReady && j.schoolReady) lines.push(t('srvTestOk', { n: sv.name, v: j.version || '?' }));
      else if (j && j.ok) lines.push(t('srvTestPart', { n: sv.name, t: j.teacherReady ? '✓' : '✕', s: j.schoolReady ? '✓' : '✕' }));
      else if (r.status === 403) lines.push(t('srvTestBad', { n: sv.name }));
      else lines.push(t('srvTestFail', { n: sv.name }));
    } catch (e) { lines.push(t('srvTestFail', { n: sv.name })); }
  }
  out.textContent = lines.join('\n') || t('noServer');
});
$('gasTestBtn').addEventListener('click', async () => {
  const out = $('gasTestOut');
  out.style.display = 'block';
  out.classList.remove('good');
  out.innerHTML = escapeHtml(t('gasTesting'));
  try {
    const r = await fetchTimeout(GAS_URL + '?action=config&_ts=' + Date.now(), 8000);
    const txt = await r.text();
    let raw = null;
    try { raw = JSON.parse(txt); } catch (e) {}
    const cfg = raw && raw.config ? raw.config : raw;
    if (cfg && (cfg.folderName || cfg.grades)) {
      out.classList.add('good');
      out.innerHTML = ico('check') + '<span>' + escapeHtml(t('gasTestOk', { n: cfg.folderName || 'Drive', c: (cfg.grades || []).length })) + '</span>';
    } else if (raw && raw.ok) {
      out.innerHTML = ico('alert') + '<span>' + escapeHtml(t('gasTestNeedsUpdate')) + '</span>';
    } else {
      out.innerHTML = ico('alert') + '<span>' + escapeHtml(t('gasTestFail')) + '</span>';
    }
  } catch (e) {
    out.innerHTML = ico('alert') + '<span>' + escapeHtml(t('gasTestFail')) + '</span>';
  }
});
function metaFor(entry) {
  return {
    filename: entry.finalName || entry.name,
    originalName: entry.name,
    mimeType: (entry.file && entry.file.type) || entry.mimeType || 'application/octet-stream',
    size: entry.size,
    mode: entry.mode || 'school',
    dest: entry.dest || 'school',
    printerName: entry.printerName || '',
    grade: entry.grade || '',
    type: entry.type || '',
    subject: entry.subject || '',
    subfolder: entry.subfolder || '',
    notes: entry.notes || '',
    suffix: entry.suffix || '',
    uploadId: entry.uploadId
  };
}
function ctxComplete(entry) {
  if (entry.dest === 'tfiles') return !!(entry.printerName && entry.server);
  if (entry.dest === 'sfiles') return !!(entry.grade && entry.subject && entry.type && entry.server);
  if (entry.mode === 'printings') return !!entry.printerName;
  return !!(entry.grade && entry.subject && entry.type);
}
/* ───────── queue IndexedDB ───────── */
function openQueueDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(QUEUE_DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        db.createObjectStore(QUEUE_STORE, { keyPath: 'qid' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbPut(rec) {
  const db = await openQueueDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(QUEUE_STORE, 'readwrite');
    tx.objectStore(QUEUE_STORE).put(rec);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
async function idbAll() {
  const db = await openQueueDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(QUEUE_STORE, 'readonly');
    const r = tx.objectStore(QUEUE_STORE).getAll();
    r.onsuccess = () => res(r.result || []);
    r.onerror = () => rej(r.error);
  });
}
async function idbDel(qid) {
  const db = await openQueueDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(QUEUE_STORE, 'readwrite');
    tx.objectStore(QUEUE_STORE).delete(qid);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

/* share-target pickup DB */
function openShareDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function shareDBAll() {
  const db = await openShareDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(SHARE_STORE, 'readonly');
    const r = tx.objectStore(SHARE_STORE).getAll();
    r.onsuccess = () => res(r.result || []);
    r.onerror = () => rej(r.error);
  });
}
async function shareDBClear() {
  const db = await openShareDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(SHARE_STORE, 'readwrite');
    tx.objectStore(SHARE_STORE).clear();
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

/* ───────── uploadId ───────── */
/* FNV-1a fallback for insecure origins (http://LAN-IP): crypto.subtle is
   hidden there, and a missing uploadId used to KILL the whole start handler
   — the "Waiting forever, nothing happens" bug. Deterministic, good enough
   for the was-done-before dedupe. */
function fnv1aHex(bytes) {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x9dc5811c;   /* two independent lanes */
  const step = Math.max(1, Math.floor(bytes.length / 32768));  /* sample big buffers */
  for (let i = 0; i < bytes.length; i += step) {
    h1 ^= bytes[i]; h1 = Math.imul(h1, 16777619) >>> 0;
    h2 ^= bytes[bytes.length - 1 - i]; h2 = Math.imul(h2, 16777619) >>> 0;
  }
  return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
}
async function computeUploadId(file, context) {
  const slice = file.slice(0, 65536);
  const buf = await slice.arrayBuffer();
  const ctxStr = [
    file.name, file.size,
    context.mode || 'school',
    context.dest || '',
    context.server || '',
    context.grade || '',
    context.subject || '',
    context.type || '',
    context.subfolder || '',
    context.printerName || ''
  ].join('|');
  const nameBytes = new TextEncoder().encode(ctxStr);
  const combined = new Uint8Array(buf.byteLength + nameBytes.byteLength);
  combined.set(new Uint8Array(buf), 0);
  combined.set(nameBytes, buf.byteLength);
  /* crypto.subtle exists only on secure origins (https / localhost) — the PC
     bridge is plain http on a LAN IP, so always fall back gracefully */
  if (window.crypto && crypto.subtle && crypto.subtle.digest) {
    try {
      const hash = await crypto.subtle.digest('SHA-256', combined);
      return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
    } catch (e) { /* fall through to FNV */ }
  }
  return ('fnv' + fnv1aHex(combined) + fnv1aHex(nameBytes)).slice(0, 32);
}

/* ───────── adding files ───────── */
function newQid() {
  return 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

const drop = $('dropZone'), input = $('fileInput');
drop.addEventListener('click', () => input.click());
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault(); drop.classList.remove('over');
  addFiles(Array.from(e.dataTransfer.files));
});
input.addEventListener('change', (e) => { addFiles(Array.from(e.target.files)); input.value = ''; });

async function addFiles(list) {
  if (!list || !list.length) return;
  if (uploading) {
    appLog('warn', 'addFiles rejected — uploader busy (' + files.filter((f) => f.status === 'up').length + ' in flight)');
    toast(t('switchWhileUploading'), 'er');
    return;
  }
  appLog('info', 'added ' + list.length + ' file(s): ' + list.slice(0, 3).map((f) => f.name).join(', ') + (list.length > 3 ? '…' : ''));

  /* no "was uploaded before?" popups — they annoyed every time; the queue row
     simply shows a small note for files that were already sent previously */
  for (const f of list) {
    const entry = {
      qid: newQid(),
      file: f,
      name: f.name,
      size: f.size,
      mimeType: f.type || 'application/octet-stream',
      lastModified: f.lastModified || Date.now(),
      status: 'wait',
      progress: 0,
      error: null,
      url: null,
      speed: 0,
      lastBytes: 0,
      lastSpeedTime: 0,
      uploadId: null,
      fileId: null,
      copyFolderIds: [],
      xhr: null,
      cancelled: false,
      restored: false,
      usedFallback: false,
      mode: null, dest: null, printerName: '', grade: '', type: '', subject: '',
      subfolder: '', notes: '', suffix: '', ctxComplete: false,
      server: '', serverName: '', root: '', localTargets: null, finalName: null
    };
    files.push(entry);
    renderList();

    try {
      await idbPut({
        qid: entry.qid,
        name: f.name, size: f.size, mimeType: entry.mimeType, lastModified: entry.lastModified,
        blob: f,
        addedAt: Date.now()
      });
    } catch (e) { /* queue persistence is best-effort */ }
  }
  updateUploadBtn();
}

async function restorePending() {
  try {
    const pending = await idbAll();
    let cnt = 0;
    for (const rec of pending) {
      if (removedQids.has(rec.qid)) continue;          /* removed this session — stay gone */
      if (files.some((x) => x.qid === rec.qid)) continue;
      const file = new File([rec.blob], rec.name, { type: rec.mimeType, lastModified: rec.lastModified });
      const hasCtx = !!(rec.ctxComplete);
      files.push({
        qid: rec.qid,
        file: file,
        name: rec.name, size: rec.size, mimeType: rec.mimeType, lastModified: rec.lastModified,
        status: 'wait',
        progress: 0, error: null, url: null,
        speed: 0, lastBytes: 0, lastSpeedTime: 0,
        uploadId: rec.uploadId || null,
        fileId: null, copyFolderIds: rec.copyFolderIds || [],
        xhr: null, cancelled: false, restored: true, usedFallback: false,
        hold: true,                  /* never send again on its own — the user must confirm */
        mode: rec.mode || null,
        dest: rec.dest || null,
        printerName: rec.printerName || '',
        grade: rec.grade || '', type: rec.type || '', subject: rec.subject || '',
        subfolder: rec.subfolder || '', notes: rec.notes || '', suffix: rec.suffix || '',
        server: rec.server || '', serverName: rec.serverName || '', root: rec.root || '',
        finalName: rec.finalName || null,
        localTargets: null,
        ctxComplete: hasCtx
      });
      cnt++;
    }
    if (cnt) {
      renderList();
      showResumeAsk(cnt);
    }
  } catch (e) {
    console.warn('Restore failed', e);
  }
}

/* refresh can bring the queue back — ask before sending anything again */
function showResumeAsk(n) {
  const el = $('resumeBanner');
  if (!el) return;
  el.className = 'banner info';
  el.innerHTML = '<span class="ico">' + ico('info') + '</span><span>' + escapeHtml(t('resumeAsk', { n: n })) + '</span>' +
    '<span class="bgroup"><button class="bbtn yes" id="rbYes" type="button">' + escapeHtml(t('resumeYes')) + '</button>' +
    '<button class="bbtn no" id="rbNo" type="button">' + escapeHtml(t('resumeNo')) + '</button></span>';
  el.classList.remove('hidden');
  const yes = document.getElementById('rbYes');
  const no = document.getElementById('rbNo');
  if (yes) yes.addEventListener('click', () => { el.classList.add('hidden'); resumeNow(); });
  if (no) no.addEventListener('click', () => { el.classList.add('hidden'); toast(t('resumeKept'), 'ok'); });
}
function resumeNow() {
  files.forEach((f) => { f.hold = false; });
  if (files.some((f) => f.status === 'queued')) lanQueueTick();
  if (!uploading && files.some((f) => f.status === 'wait' && f.ctxComplete)) {
    const btn = $('uploadBtn');
    if (btn && !btn.disabled) btn.click();
  }
}

async function pickupSharedFiles() {
  const params = new URLSearchParams(location.search);
  let picked = [];
  try {
    const recs = await shareDBAll();
    if (recs && recs.length) {
      picked = recs.map((r) => r.file).filter(Boolean);
      await shareDBClear();
    }
  } catch (e) { /* no share DB yet */ }

  if (params.get('error') === 'share_failed') {
    toast(t('shareFailed'), 'er');
    history.replaceState(null, '', location.pathname);
    return;
  }

  if (picked.length) {
    await addFiles(picked);
    window.__shareBannerShown = true;
    showBanner('shareBanner', 'ok', t('sharedReceived', { n: picked.length }));
  } else if (params.get('shared')) {
    window.__shareBannerShown = true;
    showBanner('shareBanner', 'ok', t('sharedReceived', { n: 0 }));
  }
  if (params.get('shared') || params.get('error')) {
    history.replaceState(null, '', location.pathname);
  }
}

/* ── chip pickers: visual layer over the (hidden) selects ── */
function renderChipGroups() {
  ['grade', 'subject', 'type', 'subfolder'].forEach((id) => {
    const sel = document.getElementById(id);
    const host = document.getElementById('pick' + id.charAt(0).toUpperCase() + id.slice(1));
    if (!sel || !host) return;
    let opts = Array.prototype.slice.call(sel.options);
    let extra = '';
    if (id === 'type') opts = opts.filter((o) => o.value !== '');
    if (id === 'subfolder') {
      opts = opts.filter((o) => o.value !== '__custom__');
      extra = '<button type="button" class="pchip add" data-v="__custom__">' + ico('plus') + '<span>' + escapeHtml(t('addNew')) + '</span></button>';
    }
    host.innerHTML = opts.map((o) =>
      '<button type="button" class="pchip' + (o.value === sel.value ? ' on' : '') +
      '" data-v="' + escapeHtml(o.value) + '">' + escapeHtml(o.textContent) + '</button>').join('') + extra;
    host.querySelectorAll('.pchip').forEach((b) => {
      b.addEventListener('click', () => {
        if (sel.value === b.dataset.v) return;
        sel.value = b.dataset.v;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
    });
    host.classList.toggle('warn', sel.classList.contains('warn'));
  });
}
['grade', 'subject', 'type', 'subfolder'].forEach((id) => {
  const sel = document.getElementById(id);
  if (sel) sel.addEventListener('change', renderChipGroups);
});

function ico(name) {
  return '<svg class="ic" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
}
function showBanner(id, kind, msg) {
  const el = $(id);
  el.className = 'banner ' + kind;
  el.innerHTML = '<span class="ico">' + (kind === 'ok' ? ico('check') : kind === 'warn' ? ico('alert') : ico('info')) + '</span><span>' + escapeHtml(msg) + '</span>' +
    '<button class="bclose" data-b="' + id + '">✕</button>';
  el.classList.remove('hidden');
  el.querySelector('.bclose').addEventListener('click', () => el.classList.add('hidden'));
}

function detectIOS() {
  const ua = navigator.userAgent || '';
  const iOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return iOS;
}
/* v1.7.0 — Android (any browser; the Calendar app deep-links from Google Calendar URLs) */
function detectAndroid() {
  return /Android/i.test(navigator.userAgent || '');
}

/* ───────── file list rendering ───────── */
function destLineHtml(entry) {
  let folder = '', fnal = entry.name;
  if (entry.dest === 'tfiles') {
    folder = '\\\\' + hostOf(entry.server || '') + '\\' + folderForServer(entry.server, 'teacher') + '\\' + (entry.printerName || '?');
    if (entry.finalName) fnal = entry.finalName;
    return '<div class="dest-line"><span class="dl-ico">' + ico('monitor') + '</span><span class="dl-path">' +
      escapeHtml(folder) + '<span class="fp-sep">\\</span><span class="dl-file">' + escapeHtml(fnal) + '</span></span></div>';
  }
  if (entry.dest === 'sfiles') {
    const host = hostOf(entry.server || '');
    const sfold = folderForServer(entry.server, 'school');
    const sub = entry.subfolder ? [entry.subfolder] : [];
    const seg = (g) => [g, entry.subject].concat(sub).join('\\');
    const parts = [];
    if (entry.type === 'level' || entry.type === 'both') parts.push(seg(entry.grade));
    if (entry.type === 'language' || entry.type === 'both') parts.push(seg(entry.grade + 'L'));
    folder = '\\\\' + host + '\\' + sfold + '\\' + parts.join('  +  ');
    if (entry.finalName) fnal = entry.finalName;
    return '<div class="dest-line"><span class="dl-ico">' + ico('monitor') + '</span><span class="dl-path">' +
      escapeHtml(folder) + '<span class="fp-sep">\\</span><span class="dl-file">' + escapeHtml(fnal) + '</span></span></div>';
  }
  if (entry.mode === 'printings') {
    folder = [t('printFolderLabel'), entry.printerName].filter(Boolean).join(' / ');
    if (entry.finalName) fnal = entry.finalName;
  } else {
    const sub = entry.subfolder ? [entry.subfolder] : [];
    if (entry.type === 'level' || entry.type === 'both') {
      folder = [entry.grade, entry.subject].concat(sub).join(' / ');
    } else if (entry.type === 'language' || entry.type === 'both') {
      folder = [entry.grade + 'L', entry.subject].concat(sub).join(' / ');
    } else {
      folder = [entry.grade, entry.subject].filter(Boolean).join(' / ') || '—';
    }
    if (entry.finalName) fnal = entry.finalName;
  }
  return '<div class="dest-line"><span class="dl-ico">' + ico('pin') + '</span><span class="dl-path">' +
    escapeHtml(folder) + '<span class="fp-sep"> / </span><span class="dl-file">' + escapeHtml(fnal) + '</span></span></div>';
}

function renderList() {
  const list = $('fileList');
  if (!files.length) {
    list.innerHTML = '';
    updateUploadBtn();
    updateWiz();
    return;
  }
  list.innerHTML = files.map((f, i) => {
    const ext = getExt(f.name).toUpperCase() || 'BIN';
    const stMap = {
      wait: ['wait', t('waiting')],
      up: ['up', t('uploadingSt')],
      ok: ['ok', f.usedFallback ? t('fbDone') : (f.alreadyThere ? t('alreadyThere') : t('uploaded'))],
      err: ['err', t('failed')],
      queued: ['qd', t('queuedShort')],
      cancelled: ['err', t('cancelled')]
    };
    const [cls, txt] = stMap[f.status] || stMap.wait;
    const sentTag = (f.status === 'wait' && wasDoneBefore(null, f.name, f.size))
      ? '<span class="st-note">' + escapeHtml(t('sentBefore')) + '</span>' : '';
    const pct = f.size ? Math.round((f.progress / f.size) * 100) : 0;
    const canRemove = true;
    const canCancel = f.status === 'up' && uploading;
    const showBar = f.status === 'up' || (f.status === 'err' && f.progress > 0) || (f.status === 'wait' && f.restored && f.progress > 0);

    let html = '<div class="file ' + (f.status === 'err' ? 'err' : '') + '" data-i="' + i + '">' +
      '<div class="top">' +
      '<div class="ft">' + escapeHtml(ext) + '</div>' +
      '<div class="fn"><div class="nm">' + escapeHtml(f.name) + '</div>' +
      '<div class="sz">' + fmtSize(f.size) + '</div></div>' +
      '<div class="st ' + cls + '">' + txt + sentTag + '</div>' +
      (canCancel ? '<button class="cancel" data-cancel="' + i + '">' + t('cancelOne') + '</button>' : '') +
      (canRemove ? '<button class="rm" data-rm="' + i + '">' + t('removeOne') + '</button>' : '') +
      '</div>';

    if (f.ctxComplete || f.status !== 'wait') html += destLineHtml(f);
    if (f.status === 'err') {
      html += '<div class="erow"><button class="rt" data-retry="' + i + '" type="button">' +
        ico('refresh') + '<span>' + escapeHtml(t('retryOne')) + '</span></button></div>';
    }
    if (showBar) {
      html += '<div class="bar on"><div class="fill" style="width:' + pct + '%"></div></div>';
      if (f.status === 'up') {
        html += '<div class="meta on"><span>' + fmtSize(f.progress) + ' / ' + fmtSize(f.size) + '</span>' +
          '<span class="spd">' + fmtSpeed(f.speed) + '</span></div>';
      }
    }
    if (f.status === 'err' && f.error) html += '<div class="em">' + escapeHtml(f.error) + '</div>';
    html += '</div>';
    return html;
  }).join('');

/* row tap = open the file (browse rows are plain anchors; nothing else needed) */

  list.querySelectorAll('[data-rm]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const entry = files[parseInt(btn.dataset.rm, 10)];
      if (entry) removeEntry(entry);
    });
  });
  list.querySelectorAll('[data-cancel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = files[parseInt(btn.dataset.cancel, 10)];
      if (entry) {
        entry.cancelled = true;
        if (entry.xhr && entry.xhr.readyState !== 4) { try { entry.xhr.abort(); } catch (e) {} }
      }
    });
  });
  list.querySelectorAll('[data-retry]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = files[parseInt(btn.dataset.retry, 10)];
      if (entry) runRetry(entry);
    });
  });
  updateUploadBtn();
  updateWiz();
}

function updateFileProgress(idx) {
  const el = $('fileList').querySelector('.file[data-i="' + idx + '"]');
  if (!el) { renderList(); return; }
  const f = files[idx];
  if (!f) return;
  const pct = f.size ? Math.round((f.progress / f.size) * 100) : 0;
  const bar = el.querySelector('.bar');
  if (bar) {
    bar.classList.add('on');
    const fill = bar.querySelector('.fill');
    if (fill) fill.style.width = pct + '%';
  }
  const meta = el.querySelector('.meta');
  if (meta) {
    meta.classList.add('on');
    const bytes = meta.querySelector('span');
    const spd = meta.querySelector('.spd');
    if (bytes) bytes.textContent = fmtSize(f.progress) + ' / ' + fmtSize(f.size);
    if (spd) spd.textContent = fmtSpeed(f.speed);
  }
  const st = el.querySelector('.st');
  if (st && f.status === 'up') st.textContent = t('uploadingSt') + ' ' + pct + '%';
}

function uploadBtnLabel() {
  const n = files.filter((f) => f.status === 'wait').length;
  return n > 0 ? t('startUploadN', { n: n }) : t('startUpload');
}
function updateUploadBtn() {
  const anyWait = files.some((f) => f.status === 'wait');
  const anyUp = files.some((f) => f.status === 'up');
  $('uploadBtn').disabled = !anyWait || uploading;
  $('uploadBtn').textContent = uploading ? t('uploadingSt') : uploadBtnLabel();
  /* Cancel All is also the way out of stuck rows: waiting (incl. restored),
     queued (LAN down) or cancelled — anything that is not currently uploading
     and not finished must be removable with one button */
  const stuck = files.some((f) => f.status === 'wait' || f.status === 'queued' || f.status === 'cancelled');
  $('cancelAllBtn').style.display = (uploading || stuck) ? 'block' : 'none';
  if (anyUp && !uploading) { /* stale state fix */ }
}

/* ───────── existing files (school) ───────── */
function setBadge(id, kind) {
  const badge = $(id);
  badge.className = 'badge';
  if (kind === 'loading') { badge.classList.add('loading'); badge.textContent = t('loadingFiles'); }
  else if (kind === 'live') { badge.classList.add('live'); badge.textContent = '· ' + t('badgeLive'); }
  else if (kind === 'cached') { badge.classList.add('cached'); badge.textContent = '· ' + t('badgeCached'); }
  else { badge.textContent = ''; }
}

function renderFileRow(f) {
  const ext = getExt(f.name).toUpperCase() || 'BIN';
  const u = f.dl || f.url;
  const linkOpen = u ? ' href="' + escapeHtml(u) + '" target="_blank" rel="noopener" data-href="' + escapeHtml(u) + '"' : '';
  const when = f.ts ? fmtTs(f.ts) : (f.modified || '');
  return '<a class="tree-file"' + linkOpen + '>' +
    '<span class="fext">' + escapeHtml(ext) + '</span>' +
    '<span class="fname">' + escapeHtml(f.name) + '</span>' +
    (when ? '<span class="fdate">' + escapeHtml(when) + '</span>' : '') +
    '<span class="fsize">' + fmtSize(f.size || 0) + '</span>' +
    (u ? '<span class="dlbtn"><svg class="ic"><use href="#i-download"/></svg></span>' : '') +
    '</a>';
}

function buildFolderHtml(label, folderData) {
  const fs = sortTs((folderData && folderData.files) || [], (x) => x.ts || 0);
  const subs = (folderData && folderData.subs) || [];
  const total = fs.length + subs.reduce((s, x) => s + x.files.length, 0);
  if (total === 0) return { html: '', total: 0 };
  const arrowChar = LANG === 'ar' ? '◀' : '▶';
  let h = '<div class="tree-section">' +
    '<div class="tree-header expanded" data-hdr>' +
    '<span class="arrow">' + arrowChar + '</span>' +
    '<span class="ficon">' + ico('folder') + '</span>' +
    '<span class="tname">' + escapeHtml(label) + '</span>' +
    '<span class="tcount">' + total + '</span></div>' +
    '<div class="tree-children expanded">';
  fs.forEach((f) => { h += renderFileRow(f); });
  subs.forEach((sub) => {
    h += '<div class="tree-section">' +
      '<div class="tree-header" data-hdr>' +
      '<span class="arrow">' + arrowChar + '</span>' +
      '<span class="ficon">' + ico('folder') + '</span>' +
      '<span class="tname">' + escapeHtml(sub.name) + '</span>' +
      '<span class="tcount">' + sub.files.length + '</span></div>' +
      '<div class="tree-children">';
    sortTs(sub.files, (x) => x.ts || 0).forEach((f) => { h += renderFileRow(f); });
    h += '</div></div>';
  });
  h += '</div></div>';
  return { html: h, total: total };
}

function renderExistingList(data, sourceKind) {
  const currentSubj = $('subject').value;
  const currentType = $('type').value;
  const lvl = data[currentSubj + '|level'] || { files: [], subs: [] };
  const lng = data[currentSubj + '|language'] || { files: [], subs: [] };
  const showLevel = (currentType === 'level' || currentType === 'both' || !currentType);
  const showLanguage = (currentType === 'language' || currentType === 'both' || !currentType);

  let html = '', total = 0;
  if (showLevel) {
    const r = buildFolderHtml(t('level'), lvl);
    html += r.html; total += r.total;
  }
  if (showLanguage) {
    const r = buildFolderHtml(t('language'), lng);
    html += r.html; total += r.total;
  }

  const grade = $('grade').value;
  $('existingSummary').textContent = total > 0
    ? t('filesInCount', { s: subjectLabel(currentSubj), g: grade, n: total })
    : t('filesIn', { s: subjectLabel(currentSubj), g: grade });
  setBadge('existingBadge', sourceKind || 'live');

  if (!total) {
    $('existingList').innerHTML = '<div class="empty">' + t('noFilesYet') + '</div>';
    return;
  }
  let pool = (lvl.files || []).concat(lng.files || []);
  (lvl.subs || []).forEach((s) => { pool = pool.concat(s.files || []); });
  (lng.subs || []).forEach((s) => { pool = pool.concat(s.files || []); });
  const noLinks = pool.length > 0 && !pool.some((f) => f.url || f.dl);
  if (noLinks) html = '<div class="server-note">' + t('linksNeedUpdate') + '</div>' + html;
  $('existingList').innerHTML = html;
  $('existingList').querySelectorAll('[data-hdr]').forEach((hdr) => {
    hdr.addEventListener('click', (e) => {
      e.stopPropagation();
      hdr.classList.toggle('expanded');
      const next = hdr.nextElementSibling;
      if (next) next.classList.toggle('expanded');
    });
  });
}

async function fetchGradeFiles(grade, force) {
  if (!force && gradeFileCache[grade]) return gradeFileCache[grade];
  if (!force && gradeInFlight[grade]) return gradeInFlight[grade];
  const p = (async () => {
    const res = await gasGet('action=listgrade&grade=' + encodeURIComponent(grade));
    if (!res || !res.ok || !res.data) throw new Error((res && res.error) || 'list failed');
    gradeFileCache[grade] = res.data;
    return res.data;
  })();
  gradeInFlight[grade] = p;
  try {
    const d = await p;
    delete gradeInFlight[grade];
    return d;
  } catch (e) {
    delete gradeInFlight[grade];
    throw e;
  }
}

function refreshExisting(force) {
  if (!CFG || !CFG.showExisting) return;
  if (MODE !== 'school') return;
  const grade = $('grade').value;
  if (!grade) return;

  if (!force && gradeFileCache[grade]) {
    renderExistingList(gradeFileCache[grade], 'cached');
    return;
  }
  setBadge('existingBadge', 'loading');
  fetchGradeFiles(grade, force)
    .then((d) => {
      if ($('grade').value === grade) renderExistingList(d, 'live');
    })
    .catch(() => {
      if ($('grade').value === grade) {
        setBadge('existingBadge', null);
        $('existingList').innerHTML = '<div class="empty">' + t('noFilesYet') + '</div>';
      }
    });
}

/* ───────── existing files (print) ───────── */
function renderPrintList(name, data, sourceKind) {
  const files = sortTs((data && data.files) || (data && data.data && data.data.files) || [], (f) => f.ts || 0);
  const subs = (data && data.subs) || (data && data.data && data.data.subs) || [];
  const total = files.length + subs.reduce((s, x) => s + (x.files || []).length, 0);
  const noLinks = total > 0 &&
    !files.concat.apply(files, subs.map((s) => s.files || [])).some((f) => f.url || f.dl);
  $('printFilesSummary').textContent =
    (total ? t('printFilesIn', { n: name, c: total }) : t('printFilesHere', { n: name }));
  setBadge('printFilesBadge', sourceKind || 'live');
  if (!total) {
    $('printFilesList').innerHTML = '<div class="empty">' + t('noPrintFiles') + '</div>';
    return;
  }
  let html = noLinks ? '<div class="server-note">' + t('linksNeedUpdate') + '</div>' : '';
  if (subs.length) {
    /* the "Print Requests" account: tree of every teacher folder, expandable */
    const arrowChar = LANG === 'ar' ? '◀' : '▶';
    html += '<div class="tree-section">' +
      '<div class="tree-header expanded" data-hdr>' +
      '<span class="arrow">' + arrowChar + '</span>' +
      '<span class="ficon">' + ico('folder') + '</span>' +
      '<span class="tname">' + escapeHtml(name) + '</span>' +
      '<span class="tcount">' + total + '</span></div>' +
      '<div class="tree-children expanded">';
    files.forEach((f) => { html += renderFileRow(f); });
    subs.forEach((sub) => {
      const sf = sortTs(sub.files || [], (x) => x.ts || 0);
      html += '<div class="tree-section">' +
        '<div class="tree-header" data-hdr>' +
        '<span class="arrow">' + arrowChar + '</span>' +
        '<span class="ficon">' + ico('user') + '</span>' +
        '<span class="tname">' + escapeHtml(sub.name) + '</span>' +
        '<span class="tcount">' + sf.length + '</span></div>' +
        '<div class="tree-children">';
      sf.forEach((f) => { html += renderFileRow(f); });
      html += '</div></div>';
    });
    html += '</div></div>';
  } else {
    html += files.map((f) => renderFileRow(f)).join('');
  }
  $('printFilesList').innerHTML = html;
  $('printFilesList').querySelectorAll('[data-hdr]').forEach((hdr) => {
    hdr.addEventListener('click', (e) => {
      e.stopPropagation();
      hdr.classList.toggle('expanded');
      const next = hdr.nextElementSibling;
      if (next) next.classList.toggle('expanded');
    });
  });
}

function refreshPrintFiles(force) {
  const name = sanitizePrinterName($('printerName').value);
  if (MODE !== 'print' || !name) {
    $('printFilesSection').style.display = 'none';
    return;
  }
  $('printFilesSection').style.display = 'block';
  if (!force && printFilesCache[name]) {
    renderPrintList(name, printFilesCache[name], 'cached');
    return;
  }
  setBadge('printFilesBadge', 'loading');
  (async () => {
    if (printInFlight) return printInFlight;
    printInFlight = (async () => {
      const res = await gasGet('action=listprint&name=' + encodeURIComponent(name));
      printInFlight = null;
      if (!res || !res.ok) throw new Error((res && res.error) || 'list failed');
      return res;
    })().catch((e) => { printInFlight = null; throw e; });
    return printInFlight;
  })()
    .then((res) => {
      printFilesCache[name] = { files: res.files || [], subs: res.subs || [], exists: !!res.exists };
      if (sanitizePrinterName($('printerName').value) === name) renderPrintList(name, printFilesCache[name], 'live');
    })
    .catch(() => {
      if (sanitizePrinterName($('printerName').value) === name) {
        setBadge('printFilesBadge', null);
        $('printFilesList').innerHTML = '<div class="empty">' + t('noPrintFiles') + '</div>';
      }
    });
}

/* ───────── upload engine ───────── */
function xhrPut(url, headers, body, onProgress, entry) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (entry) { entry.xhr = xhr; entry.lastSpeedTime = Date.now(); }
    xhr.open('PUT', url, true);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.timeout = 300000;
    if (onProgress) {
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded); };
    }
    xhr.onload = () => {
      let json = null;
      try { if (xhr.responseText && xhr.responseText.charAt(0) === '{') json = JSON.parse(xhr.responseText); } catch (e) {}
      resolve({
        status: xhr.status,
        text: xhr.responseText,
        json: json,
        range: xhr.getResponseHeader('Range') || xhr.getResponseHeader('range')
      });
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.ontimeout = () => reject(new Error('Chunk timed out'));
    xhr.onabort = () => reject(new Error('CANCELLED'));
    xhr.send(body);
  });
}

async function queryOffset(sessionUri, totalSize) {
  try {
    const res = await xhrPut(sessionUri, { 'Content-Range': 'bytes */' + totalSize }, null, null, null);
    if (res.status === 200 || res.status === 201) return totalSize;
    if (res.status === 308) {
      if (res.range) {
        const m = res.range.match(/bytes=0-(\d+)/);
        if (m) return parseInt(m[1], 10) + 1;
      }
      return -1;
    }
    return -1;
  } catch (e) { return -1; }
}

async function checkUploadOnServer(uploadId, meta) {
  try {
    const body = meta ? { action: 'check', uploadId: uploadId, meta: meta } : { action: 'check', uploadId: uploadId };
    const r = await gasPost(body);
    return r && r.ok ? r : { exists: false };
  } catch (e) {
    return { exists: false };
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

async function fallbackSmall(entry, originalErr) {
  if (entry.cancelled || cancelAllRequested) throw new Error('CANCELLED');
  if (entry.size > FALLBACK_MAX) throw originalErr;

  try {
    const idx = files.indexOf(entry);
    if (idx >= 0) {
      const st = $('fileList').querySelector('.file[data-i="' + idx + '"] .st');
      if (st) { st.className = 'st up'; st.textContent = t('fbTrying'); }
    }
    const b64 = await fileToBase64(entry.file);
    const r = await gasPost({ action: 'base64', meta: metaFor(entry), base64: b64 });
    if (!r || !r.ok) throw new Error((r && r.error) || 'fallback failed');
    entry.progress = entry.size;
    entry.fileId = r.fileId || null;
    entry.url = r.url || null;
    entry.usedFallback = true;
    if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
    return;
  } catch (e2) {
    if (e2 && e2.message === 'CANCELLED') throw e2;
    throw new Error((originalErr && originalErr.message ? originalErr.message + ' | ' : '') + (e2.message || e2));
  }
}

async function finalizeCopies(entry) {
  if (!entry.copyFolderIds || !entry.copyFolderIds.length) return;
  try {
    await gasPost({
      action: 'finalize',
      uploadId: entry.uploadId,
      fileId: entry.fileId || null,
      copyFolderIds: entry.copyFolderIds,
      meta: metaFor(entry)
    });
  } catch (e) { /* copies are best-effort; primary file is already on Drive */ }
}

async function uploadFile(entry, entryIndex) {
  const { file } = entry;
  const totalSize = file.size;

  if (entry.cancelled || cancelAllRequested) throw new Error('CANCELLED');

  /* 0-byte files cannot go through resumable sessions — use the GAS path */
  if (totalSize === 0) {
    return await fallbackSmall(entry, new Error('empty file'));
  }

  /* 0) dedupe: same file + same destination already uploaded? */
  const pre = await checkUploadOnServer(entry.uploadId, metaFor(entry));
  if (entry.cancelled) throw new Error('CANCELLED');
  if (pre && pre.exists) {
    entry.progress = totalSize;
    entry.fileId = pre.fileId;
    entry.url = pre.url;
    entry.alreadyThere = true;
    entry.copyFolderIds = entry.copyFolderIds || [];
    if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
    await finalizeCopies(entry);
    return;
  }

  /* 1) create resumable session on Drive (via GAS) */
  let sess;
  try {
    sess = await gasPost({ action: 'create', meta: metaFor(entry) });
  } catch (err) {
    return await fallbackSmall(entry, err);
  }
  if (entry.cancelled) throw new Error('CANCELLED');
  if (!sess || !sess.ok) {
    return await fallbackSmall(entry, new Error((sess && sess.error) || 'Session failed'));
  }

  entry.copyFolderIds = sess.copyFolderIds || [];
  if (sess.finalName) entry.finalName = sess.finalName;

  if (sess.alreadyDone) {
    entry.progress = totalSize;
    entry.fileId = sess.fileId;
    entry.alreadyThere = true;
    if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
    await finalizeCopies(entry);
    return;
  }

  if (!sess.sessionUri) throw new Error('No upload session URI from server');

  /* 2) upload bytes in chunks directly to Drive */
  let offset = 0;
  const serverOffset = await queryOffset(sess.sessionUri, totalSize);
  if (entry.cancelled) throw new Error('CANCELLED');
  if (serverOffset === totalSize) {
    entry.progress = totalSize;
    if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
    await finalizeCopies(entry);
    return;
  }
  if (serverOffset > 0) offset = serverOffset;

  entry.progress = offset;
  entry.lastSpeedTime = Date.now();
  entry.lastBytes = offset;
  updateFileProgress(entryIndex);

  try {
    while (offset < totalSize) {
      if (entry.cancelled || cancelAllRequested) throw new Error('CANCELLED');
      const end = Math.min(offset + CHUNK_SIZE, totalSize) - 1;
      const chunk = file.slice(offset, end + 1);
      let attempt = 0, advanced = false, lastErr = null;

      while (attempt < MAX_RETRY && !advanced) {
        if (entry.cancelled || cancelAllRequested) throw new Error('CANCELLED');
        attempt++;
        try {
          const res = await xhrPut(
            sess.sessionUri,
            { 'Content-Range': 'bytes ' + offset + '-' + end + '/' + totalSize },
            chunk,
            (loaded) => {
              const absolute = offset + loaded;
              entry.progress = absolute;
              const now = Date.now(), dt = (now - entry.lastSpeedTime) / 1000;
              if (dt >= 0.4) {
                entry.speed = (absolute - entry.lastBytes) / dt;
                entry.lastBytes = absolute;
                entry.lastSpeedTime = now;
              }
              updateFileProgress(entryIndex);
            },
            entry
          );
          if (res.status === 308) {
            offset = end + 1;
            entry.progress = offset;
            advanced = true;
          } else if (res.status === 200 || res.status === 201) {
            entry.progress = totalSize;
            entry.speed = 0;
            if (res.json && res.json.id) entry.fileId = res.json.id;
            if (res.json && res.json.webViewLink) entry.url = res.json.webViewLink;
            updateFileProgress(entryIndex);
            if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
            await finalizeCopies(entry);
            return;
          } else {
            throw new Error('HTTP ' + res.status);
          }
        } catch (e) {
          if (e.message === 'CANCELLED') throw e;
          lastErr = e;
          if (entry.cancelled || cancelAllRequested) throw new Error('CANCELLED');

          const check = await checkUploadOnServer(entry.uploadId, metaFor(entry));
          if (check && check.exists) {
            entry.progress = totalSize;
            entry.fileId = check.fileId;
            entry.alreadyThere = true;
            if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
            await finalizeCopies(entry);
            return;
          }
          const q = await queryOffset(sess.sessionUri, totalSize);
          if (q === totalSize) {
            entry.progress = totalSize;
            if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
            await finalizeCopies(entry);
            return;
          }
          if (q >= 0 && q > offset) { offset = q; entry.progress = q; advanced = true; }
          else await new Promise((r) => setTimeout(r, 700 * attempt));
        }
      }
      if (!advanced && lastErr) throw lastErr;
    }
  } catch (err) {
    if (err.message === 'CANCELLED') throw err;
    /* last chance: did it actually finish? */
    const check = await checkUploadOnServer(entry.uploadId, metaFor(entry));
    if (check && check.exists) {
      entry.progress = totalSize;
      entry.fileId = check.fileId;
      entry.alreadyThere = true;
      if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
      await finalizeCopies(entry);
      return;
    }
    const q2 = await queryOffset(sess.sessionUri, totalSize);
    if (q2 === totalSize) {
      entry.progress = totalSize;
      if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
      await finalizeCopies(entry);
      return;
    }
    return await fallbackSmall(entry, err);
  }

  /* loop ended exactly at boundary */
  const finalCheck = await checkUploadOnServer(entry.uploadId, metaFor(entry));
  if (finalCheck && finalCheck.exists) {
    entry.progress = totalSize;
    entry.fileId = finalCheck.fileId;
    entry.alreadyThere = true;
    if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
    await finalizeCopies(entry);
    return;
  }
  const q3 = await queryOffset(sess.sessionUri, totalSize);
  if (q3 === totalSize) {
    entry.progress = totalSize;
    if (entry.qid) { try { await idbDel(entry.qid); } catch (e) {} }
    await finalizeCopies(entry);
    return;
  }
  throw new Error('Upload incomplete (' + q3 + '/' + totalSize + ')');
}

/* ───────── LAN engine: bridge upload, auto-retry, browse, settings ───────── */
function hostOf(u) {
  try { return new URL(u).hostname; } catch (e) { return String(u || ''); }
}
function localTargetSubs(entry) {
  if (entry.dest === 'tfiles') return [sanitizePrinterName(entry.printerName)];
  const sub = entry.subfolder ? [entry.subfolder] : [];
  const seg = (g) => [g, entry.subject].concat(sub).join('/');
  if (entry.type === 'both') return [seg(entry.grade), seg(entry.grade + 'L')];
  if (entry.type === 'language') return [seg(entry.grade + 'L')];
  return [seg(entry.grade)];
}
function localUploadUrl(server) {
  return String(server || '').replace(/\/+$/, '') + '/upload';
}
/* ══ diagnostics log: every meaningful step is recorded and viewable in
   Settings → Diagnostics, so "nothing happened" always has a trace ══ */
const APPLOG_KEY = 'rls_applog_v1';
/* v1.6.0: the log now AUTO-CLEARS — every line carries a full timestamp and
 * anything older than 7 days is dropped (on every write, every open and every
 * time the log is shown). Identical repeated lines are folded into "×N". */
const APPLOG_KEEP_MS = 7 * 86400000;
const APPLOG_MAX = 600;
function appLogRead() {
  let arr = [];
  try { arr = JSON.parse(localStorage.getItem(APPLOG_KEY) || '[]'); } catch (e) { arr = []; }
  if (!Array.isArray(arr)) arr = [];
  const now = Date.now();
  /* lines written by older versions have no timestamp: stamp them now so they too age out */
  arr.forEach((l) => { if (l && !l.ts) l.ts = now; });
  return arr.filter((l) => l && l.ts && now - l.ts <= APPLOG_KEEP_MS);
}
function appLogWrite(arr) {
  try { localStorage.setItem(APPLOG_KEY, JSON.stringify(arr.slice(-APPLOG_MAX))); }
  catch (e) { try { localStorage.setItem(APPLOG_KEY, JSON.stringify(arr.slice(-120))); } catch (e2) {} }
}
function appLog(kind, msg) {
  const now = Date.now();
  const line = { ts: now, k: kind, m: String(msg).slice(0, 300) };
  try {
    const arr = appLogRead();
    const last = arr[arr.length - 1];
    if (last && last.k === line.k && last.m === line.m && now - (last.te || last.ts) < 600000) {
      last.n = (last.n || 1) + 1; last.te = now;
    } else arr.push(line);
    appLogWrite(arr);
  } catch (e) {}
  if (kind === 'err' || kind === 'warn') console.warn('[RLS]', msg);
  else console.log('[RLS]', msg);
}
/* safety net: any uncaught error / rejected promise goes into the diagnostics
   log instead of dying silently (this is how the crypto.subtle crash hid) */
window.addEventListener('unhandledrejection', (ev) => {
  try {
    const r = ev && ev.reason;
    appLog('err', 'uncaught error: ' + String((r && (r.stack || r.message)) || r || ev).slice(0, 260));
  } catch (e) {}
});
window.addEventListener('error', (ev) => {
  try {
    appLog('err', 'uncaught error: ' + (ev.message || 'unknown') +
      ' @ ' + String(ev.filename || '').split('/').pop() + ':' + (ev.lineno || '?'));
  } catch (e) {}
});
/* the service worker keeps its own tiny event log (push received, reminder
 * shown, wake-ups, taps) in IndexedDB — merge it into this log with the
 * ORIGINAL times so the story reads in order */
async function swLogDrain() {
  try {
    if (!window.indexedDB) return;
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('rls-sw-state', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('log')) d.createObjectStore('log', { autoIncrement: true });
      };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    const items = await new Promise((res) => {
      const out = [];
      const tx = db.transaction('log', 'readwrite');
      const st = tx.objectStore('log');
      const c = st.openCursor();
      c.onsuccess = () => { const cur = c.result; if (cur) { out.push(cur.value); cur.delete(); cur.continue(); } };
      tx.oncomplete = () => res(out); tx.onerror = () => res([]); tx.onabort = () => res([]);
    });
    try { db.close(); } catch (eC) {}
    if (items.length) {
      const arr = appLogRead();
      items.forEach((i) => { if (i && i.ts) arr.push({ ts: i.ts, k: i.k || 'info', m: String(i.m || '') }); });
      arr.sort((a, b) => a.ts - b.ts);
      appLogWrite(arr);
    }
  } catch (e) {}
}
/* post a message to our service worker (reminder list, shown ledger) */
async function swPost(msg) {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const w = reg && (reg.active || reg.waiting || reg.installing);
    if (w) w.postMessage(msg);
  } catch (e) {}
}
function diagFmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => (n < 10 ? '0' : '') + n;
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function renderDiagLog() {
  const pre = document.getElementById('diagLog');
  if (!pre) return;
  const arr = appLogRead();
  /* write back the pruned list so expired lines are really gone */
  try { appLogWrite(arr); } catch (e) {}
  pre.textContent = arr.length
    ? arr.map((l) => diagFmtTime(l.ts) + '  ' + (l.k === 'err' ? '✗ ' : l.k === 'warn' ? '▲ ' : '· ') + l.m + (l.n > 1 ? '  ×' + l.n : '')).join('\n')
    : t('diagEmpty');
  pre.scrollTop = pre.scrollHeight;     /* newest line in view */
}
async function diagRefresh() { await swLogDrain(); renderDiagLog(); }
function initDiagButtons() {
  const copyBtn = document.getElementById('diagCopy');
  const clrBtn = document.getElementById('diagClear');
  const refBtn = document.getElementById('diagRefresh');
  if (refBtn) refBtn.addEventListener('click', () => { diagRefresh(); });
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    const txt = (document.getElementById('diagLog') || {}).textContent || '';
    try { await navigator.clipboard.writeText(txt); toast(t('diagCopied'), 'ok'); }
    catch (e) {
      const ta = document.createElement('textarea');
      ta.value = txt; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); toast(t('diagCopied'), 'ok'); } catch (e2) {}
      ta.remove();
    }
  });
  if (clrBtn) clrBtn.addEventListener('click', () => {
    try { localStorage.removeItem(APPLOG_KEY); } catch (e) {}
    renderDiagLog();
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initDiagButtons);
else initDiagButtons();
/* prune expired lines at every start, even if the log is never opened */
try { appLogWrite(appLogRead()); } catch (ePr) {}

function xhrPostForm(url, fd, onProgress, entry) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (entry) { entry.xhr = xhr; entry.lastSpeedTime = Date.now(); entry.lastActivity = Date.now(); }
    uploadActivity = Date.now();
    xhr.open('POST', url, true);
    /* no hard xhr.timeout (a big file over slow Wi-Fi may legally take minutes);
       the stall watchdog below aborts requests that make NO progress for 45s */
    xhr.timeout = 0;
    if (onProgress) xhr.upload.onprogress = (e) => {
      uploadActivity = Date.now();
      if (entry) entry.lastActivity = uploadActivity;
      if (e.lengthComputable) onProgress(e.loaded);
    };
    xhr.onload = () => {
      uploadActivity = Date.now();
      if (entry) entry.lastActivity = uploadActivity;
      let json = null;
      try { if (xhr.responseText && xhr.responseText.charAt(0) === '{') json = JSON.parse(xhr.responseText); } catch (e) {}
      resolve({ status: xhr.status, json: json });
    };
    xhr.onerror = () => reject(new Error('LAN_DOWN'));
    xhr.ontimeout = () => reject(new Error('LAN_DOWN'));
    xhr.onabort = () => reject(new Error('CANCELLED'));
    xhr.send(fd);
  });
}
/* ── upload watchdog: the queue must NEVER wedge silently ──
   A host that accepts the connection but never answers (wrong address,
   firewall drop) used to hang `uploading = true` forever: every new file
   then said "Please wait for uploads to finish…" and Start Upload stayed
   disabled. Now: 45s without any progress/response → abort that transfer
   (→ LAN_DOWN → failover); 100s with no activity at all → force-reset. */
let uploadActivity = 0;
let uploadStallSince = 0;
setInterval(() => {
  if (!uploading) { uploadStallSince = 0; return; }
  const now = Date.now();
  const act = files.reduce((m, f) => Math.max(m, f.lastActivity || 0), uploadActivity || now);
  if (now - act > 45000) {
    const stuck = files.filter((f) => f.status === 'up' && f.xhr && f.xhr.readyState !== 4);
    if (stuck.length) {
      appLog('warn', 'watchdog: no progress for 45s — aborting ' + stuck.length + ' stuck transfer(s)');
      stuck.forEach((f) => { try { f.xhr.abort(); } catch (e) {} });
      uploadActivity = now;
    }
  }
  if (now - act > 100000) {
    if (!uploadStallSince) uploadStallSince = now;
    else if (now - uploadStallSince > 8000) {
      appLog('warn', 'watchdog: uploader wedged — force-recovering');
      uploading = false;
      uploadStallSince = 0;
      files.forEach((f) => {
        if (f.status === 'up') { f.status = 'err'; f.error = t('stallErr'); }
        if (f.xhr && f.xhr.readyState !== 4) { try { f.xhr.abort(); } catch (e) {} }
      });
      renderList();
      updateUploadBtn();
      toast(t('stallErr'), 'er');
    }
  } else uploadStallSince = 0;
}, 4000);
async function uploadLocal(entry, idx) {
  if (!entry.localTargets || !entry.localTargets.length) entry.localTargets = localTargetSubs(entry);
  while (entry.localTargets.length) {
    if (entry.cancelled || cancelAllRequested) throw new Error('CANCELLED');
    const sub = entry.localTargets[0];
    const fd = new FormData();
    fd.append('token', TOKEN);
    fd.append('root', entry.root || 'teacher');
    fd.append('sub', folderForServer(entry.server, entry.root || 'teacher'));
    fd.append('path', sub);
    fd.append('filename', entry.finalName || entry.name);
    fd.append('file', entry.file, entry.name);
    const res = await xhrPostForm(localUploadUrl(entry.server), fd, (loaded) => {
      entry.progress = Math.min(loaded, entry.size);
      const now = Date.now(), dt = (now - entry.lastSpeedTime) / 1000;
      if (dt >= 0.4) {
        entry.speed = (loaded - entry.lastBytes) / dt;
        entry.lastBytes = loaded;
        entry.lastSpeedTime = now;
      }
      updateFileProgress(idx);
    }, entry);
    if (res.status >= 200 && res.status < 300 && res.json && res.json.ok) {
      entry.localTargets.shift();
      entry.progress = entry.size;
      entry.speed = 0;
      updateFileProgress(idx);
    } else if (res.status === 403) {
      throw new Error(t('setTokNote'));
    } else {
      throw new Error((res.json && res.json.error) ? String(res.json.error) : ('HTTP ' + res.status));
    }
  }
}
let lanRetrying = false;
async function lanQueueTick() {
  if (lanRetrying || uploading || settingsOpen) return;
  const q = files.filter((f) => f.status === 'queued' && !f.cancelled && !f.hold);
  if (!q.length) return;
  lanRetrying = true;
  try {
    for (const entry of q) {
      if (uploading || cancelAllRequested) break;
      const idx = files.indexOf(entry);
      if (idx < 0) continue;
      entry.status = 'up';
      entry.progress = 0;
      entry.speed = 0;
      entry.lastBytes = 0;
      entry.lastSpeedTime = Date.now();
      renderList();
      try {
        await uploadLocal(entry, idx);
        entry.status = 'ok';
        entry.error = null;
        markDoneLocal(entry);
        if (entry.qid) { try { await idbDel(entry.qid); } catch (e2) {} }
        setTimeout(() => removeEntry(entry), 1500);
      } catch (e) {
        if (e.message === 'CANCELLED') entry.status = 'cancelled';
        else if (e.message === 'LAN_DOWN') {
          entry.status = 'queued';
          /* PC: the stamped server may be unreachable (e.g. rls.local) —
             fail over to This PC so the retry can actually send */
          if (entry.dest === 'tfiles' || entry.dest === 'sfiles') {
            ensureBridgeServer(true).then(() => {
              if (ACTIVE_SERVER && ACTIVE_SERVER !== entry.server &&
                  SERVERS.some((s) => s.url === ACTIVE_SERVER)) entry.server = ACTIVE_SERVER;
            });
          }
        }
        else { entry.status = 'err'; entry.error = e.message || String(e); }
      }
      renderList();
    }
  } finally {
    lanRetrying = false;
    refreshLanBanner();
  }
}
setInterval(lanQueueTick, 15000);
window.addEventListener('online', lanQueueTick);
document.addEventListener('visibilitychange', () => { if (!document.hidden) lanQueueTick(); });
let lanHintTimer = null;
function refreshLanBanner() {
  const el = $('lanBanner');
  if (!el) return;
  const hasQ = files.some((f) => f.status === 'queued');
  const localMode = (MODE === 'tfiles' || MODE === 'sfiles');
  const httpsHint = (localMode && location.protocol === 'https:' && !hasQ);

  /* the "open the LAN app" hint: show ONCE per device, never nag again */
  if (httpsHint) {
    let seen = false;
    try { seen = !!localStorage.getItem('rls_lan_hint_v1'); } catch (e) {}
    if (seen) { el.classList.add('hidden'); return; }
    try { localStorage.setItem('rls_lan_hint_v1', '1'); } catch (e) {}
    el.className = 'banner info';
    el.innerHTML = '<span class="ico">' + ico('info') + '</span><span>' + escapeHtml(t('srvDownHttp')) +
      ' <a class="lan-link" href="' + escapeHtml(activeServer().url) + '" target="_blank" rel="noopener">' + escapeHtml(t('openServerApp')) + ' →</a>' +
      '<button class="bclose" data-b="lanBanner">✕</button>';
    el.classList.remove('hidden');
    el.querySelector('.bclose').addEventListener('click', () => el.classList.add('hidden'));
    if (lanHintTimer) clearTimeout(lanHintTimer);
    lanHintTimer = setTimeout(() => el.classList.add('hidden'), 10000);
    return;
  }

  if (!hasQ) { el.classList.add('hidden'); return; }
  const srv = activeServer();
  el.className = 'banner warn';
  el.innerHTML = '<span class="ico">' + ico('pause') + '</span><span>' + escapeHtml(t('srvDown')) +
    (location.protocol === 'https:' && srv.url ? ' <a class="lan-link" href="' + escapeHtml(srv.url) + '" target="_blank" rel="noopener">' + escapeHtml(t('openServerApp')) + ' →</a>' : '') +
    '<button class="bclose" data-b="lanBanner">✕</button>';
  el.classList.remove('hidden');
  el.querySelector('.bclose').addEventListener('click', () => el.classList.add('hidden'));
}
/* server chips */
function renderServerChips() {
  const host = $('serverChips');
  if (!host) return;
  if (!SERVERS.length) { host.innerHTML = '<div class="empty">' + t('noServer') + '</div>'; return; }
  if (!SERVERS.some((s) => s.url === ACTIVE_SERVER)) ACTIVE_SERVER = SERVERS[0].url;
  host.innerHTML = SERVERS.map((s, i) =>
    '<button class="chip' + (s.url === ACTIVE_SERVER ? ' on' : '') + '" data-srv="' + i + '" type="button">' +
    escapeHtml(s.name) + '<span class="sub">' + escapeHtml(hostOf(s.url)) + '</span></button>'
  ).join('');
  host.querySelectorAll('[data-srv]').forEach((b) => {
    b.addEventListener('click', () => {
      const s = SERVERS[parseInt(b.dataset.srv, 10)];
      if (!s) return;
      ACTIVE_SERVER = s.url;
      try { localStorage.setItem(LS_ACTSRV, ACTIVE_SERVER); } catch (e) {}
      Object.keys(browseCache).forEach((k) => delete browseCache[k]);
      renderServerChips();
      updateDestination();
      if (MODE === 'tfiles') { refreshBrowse(true); issueOta(); }
    });
  });
}
/* Teacher Files browse */
const browseCache = {};
let browseInFlight = null;
let browseRoot = 'teacher';
let browsePath = '';
function browseBase() {
  const srv = activeServer();
  return srv && srv.url ? srv.url.replace(/\/+$/, '') : '';
}
function browseQueryPath() {
  if (browseRoot === 'teacher') {
    const nm = sanitizePrinterName($('printerName').value);
    return nm ? (browsePath ? nm + '/' + browsePath : nm) : '';
  }
  return browsePath;
}
function browseStateKey() { return browseBase() + '|' + browseRoot + '|' + browseQueryPath(); }
function browseSub() {
  return folderForServer(browseBase(), browseRoot === 'school' ? 'school' : 'teacher');
}
function browseListUrl(bg) {
  return browseBase() + '/list?root=' + encodeURIComponent(browseRoot) +
    '&sub=' + encodeURIComponent(browseSub()) +
    '&path=' + encodeURIComponent(browseQueryPath()) + '&token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now() +
    ((bg || pairOpen) ? '&bg=1' : '');
}
function browseFileUrl(name) {
  return browseBase() + '/file?root=' + encodeURIComponent(browseRoot) +
    '&sub=' + encodeURIComponent(browseSub()) +
    '&path=' + encodeURIComponent(browseQueryPath()) + '&name=' + encodeURIComponent(name) +
    '&token=' + encodeURIComponent(TOKEN);
}
async function fetchListing(force) {
  const key = browseStateKey();
  if (!force && browseCache[key]) return { data: browseCache[key], cached: true };
  if (browseInFlight) return browseInFlight;
  browseInFlight = (async () => {
    if (!browseBase()) throw new Error('noserver');
    const res = await fetch(browseListUrl(), { cache: 'no-store' });
    const txt = await res.text();
    let json = null;
    try { json = JSON.parse(txt); } catch (e) {}
    if (!json) throw new Error('HTTP ' + res.status);
    if (!json.ok) throw new Error(json.error || ('HTTP ' + res.status));
    return json;
  })().then((json) => {
    browseInFlight = null;
    browseCache[key] = json;
    return { data: json, cached: false };
  }).catch((e) => { browseInFlight = null; throw e; });
  return browseInFlight;
}
function renderCrumbs() {
  const box = $('browseCrumbs');
  const host = browseBase() ? hostOf(browseBase()) : 'PC';
  const rootLbl = browseRoot === 'teacher' ? t('tfilesFolderLabel') : t('sfilesFolderLabel');
  const segs = browsePath ? browsePath.split('/') : [];
  let html = '<button class="crumb' + (segs.length ? '' : ' cur') + '" data-cp="-1" type="button">' +
    escapeHtml(host + ' / ' + rootLbl) + '</button>';
  segs.forEach((s, i) => {
    html += '<button class="crumb' + (i === segs.length - 1 ? ' cur' : '') + '" data-cp="' + i + '" type="button">' +
      escapeHtml(s) + '</button>';
  });
  box.innerHTML = html;
  box.querySelectorAll('.crumb').forEach((b) => {
    b.addEventListener('click', () => {
      const i = parseInt(b.dataset.cp, 10);
      browsePath = i < 0 ? '' : segs.slice(0, i + 1).join('/');
      refreshBrowse(true);
    });
  });
}
function renderBrowse(data) {
  const folders = (data && data.folders) || [];
  const flist = sortTs((data && data.files) || [], (f) => f.mtime || Date.parse(String(f.modified || '').replace(' ', 'T')) || 0);
  /* drop selections for files that are no longer in this folder */
  const present = new Set(flist.map((f) => f.name));
  [...selFiles].forEach((n) => { if (!present.has(n)) selFiles.delete(n); });
  const arrowChar = LANG === 'ar' ? '◀' : '▶';
  let html = '';
  folders.forEach((d) => {
    html += '<div class="tree-header" data-dir="' + escapeHtml(d.name) + '">' +
      '<span class="arrow">' + arrowChar + '</span><span class="ficon">' + ico('folder') + '</span>' +
      '<span class="tname">' + escapeHtml(d.name) + '</span>' +
      (d.count ? '<span class="tcount">' + d.count + '</span>' : '') +
      '<span class="drop-hint">' + ico('download') + '</span></div>';
  });
  flist.forEach((f) => {
    const ext = getExt(f.name).toUpperCase() || 'BIN';
    const sel = selFiles.has(f.name);
    html += '<a class="tree-file' + (sel ? ' selected' : '') + '" href="' + escapeHtml(browseFileUrl(f.name)) +
      '" download draggable="true" data-fn="' + escapeHtml(f.name) + '">' +
      '<button class="fsel' + (sel ? ' on' : '') + '" data-sel="' + escapeHtml(f.name) +
      '" type="button" title="' + escapeHtml(t('selOne')) + '"><svg class="ic"><use href="#i-check"/></svg></button>' +
      '<span class="fext">' + escapeHtml(ext) + '</span>' +
      '<span class="fname">' + escapeHtml(f.name) + '</span>' +
      (f.modified ? '<span class="fdate">' + escapeHtml(f.modified) + '</span>' : '') +
      '<span class="fsize">' + fmtSize(f.size || 0) + '</span>' +
      '<span class="dlbtn"><svg class="ic"><use href="#i-download"/></svg></span></a>';
  });
  $('browseList').innerHTML = html || '<div class="empty">' + t('browseEmpty') + '</div>';
  $('browseList').querySelectorAll('[data-dir]').forEach((h) => {
    h.addEventListener('click', () => {
      browsePath = browsePath ? browsePath + '/' + h.dataset.dir : h.dataset.dir;
      refreshBrowse(true);
    });
    /* drop a dragged file on the folder = move it there */
    h.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; h.classList.add('dropok'); });
    h.addEventListener('dragleave', () => h.classList.remove('dropok'));
    h.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation(); h.classList.remove('dropok');
      const names = namesFromDrag(e);
      if (!names.length) return;
      const dest = browseQueryPath() ? browseQueryPath() + '/' + h.dataset.dir : h.dataset.dir;
      moveFiles(names, dest);
    });
  });
  $('browseList').querySelectorAll('.fsel').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      const n = b.dataset.sel;
      if (selFiles.has(n)) selFiles.delete(n); else selFiles.add(n);
      renderBrowse(lastBrowseData);
    });
  });
  $('browseList').querySelectorAll('.tree-file').forEach((a) => {
    a.addEventListener('dragstart', (e) => {
      const n = a.dataset.fn;
      const names = selFiles.size && selFiles.has(n) ? [...selFiles] : [n];
      e.dataTransfer.setData('text/plain', JSON.stringify({ names: names }));
      e.dataTransfer.effectAllowed = 'move';
      a.classList.add('dragging');
    });
    a.addEventListener('dragend', () => a.classList.remove('dragging'));
  });
  renderCrumbs();
  updateBulkBar();
}
function namesFromDrag(e) {
  try {
    const raw = e.dataTransfer.getData('text/plain');
    if (!raw) return [];
    const j = JSON.parse(raw);
    return Array.isArray(j.names) ? j.names.filter((n) => typeof n === 'string' && n) : [];
  } catch (err) { return []; }
}
async function refreshBrowse(force) {
  if (MODE !== 'tfiles') return;
  if (searchMode) {
    if (!force) return;
    searchMode = false;
    const si = $('browseSearch');
    if (si) si.value = '';
    const sc = $('searchClear');
    if (sc) sc.style.display = 'none';
    updateBulkBar();
  }
  if (!browseBase()) {
    setBadge('browseBadge', null);
    $('browseList').innerHTML = '<div class="empty">' + t('noServer') + '</div>';
    renderCrumbs();
    return;
  }
  if (browseRoot === 'teacher' && !sanitizePrinterName($('printerName').value)) {
    setBadge('browseBadge', null);
    $('browseList').innerHTML = '<div class="empty">' + t('teacherRequired') + '</div>';
    renderCrumbs();
    return;
  }
  setBadge('browseBadge', 'loading');
  try {
    const r = await fetchListing(force);
    if (MODE !== 'tfiles') return;
    lastBrowseData = r.data;
    renderBrowse(r.data);
    setBadge('browseBadge', r.cached ? 'cached' : 'live');
  } catch (e) {
    if (MODE !== 'tfiles') return;
    setBadge('browseBadge', null);
    $('browseList').innerHTML = '<div class="empty">' + t('browseErr') + '</div>';
    renderCrumbs();
  }
}
$('browseRefresh').addEventListener('click', (e) => {
  e.preventDefault(); e.stopPropagation();
  refreshBrowse(true);
});
$('scopeMine').addEventListener('click', () => {
  browseRoot = 'teacher'; browsePath = '';
  $('scopeMine').classList.add('on'); $('scopeSchool').classList.remove('on');
  refreshBrowse(true);
});
$('scopeSchool').addEventListener('click', () => {
  browseRoot = 'school'; browsePath = '';
  $('scopeSchool').classList.add('on'); $('scopeMine').classList.remove('on');
  refreshBrowse(true);
});
/* ── auto-refresh: the listing re-renders by itself when a file/folder appears
   (e.g. the phone just uploaded) — phone and PC both, no manual reload ── */
let lastAutoList = '';
async function autoRefreshTick() {
  if (MODE !== 'tfiles' || document.hidden || settingsOpen || uploading || browseInFlight || searchMode) return;
  const sec = $('browseSection');
  if (!sec || sec.style.display === 'none') return;
  if (browseRoot === 'teacher' && !sanitizePrinterName($('printerName').value)) return;
  const key = browseStateKey();           /* captured before the fetch — the user may navigate meanwhile */
  try {
    const res = await fetch(browseListUrl(true), { cache: 'no-store' });
    const j = await res.json();
    if (!j || !j.ok || MODE !== 'tfiles') return;
    if (browseStateKey() !== key) return; /* moved to another folder while listing */
    const sig = key + '|' + JSON.stringify([j.folders || [], j.files || []]);
    if (sig !== lastAutoList || !browseCache[key]) {
      lastAutoList = sig;
      browseCache[key] = j;
      lastBrowseData = j;
      renderBrowse(j);
      setBadge('browseBadge', 'live');
    }
  } catch (e) { /* bridge busy or gone — try again next tick */ }
}
setInterval(autoRefreshTick, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) autoRefreshTick(); });
/* ── v21: QR pairing modal — the old pair.html page is now a modal inside
   the app. Shows the QR for the phone, polls /pairstatus, and when a phone
   pairs it applies the pairing right here (no page hop, no redirect). ── */
const PAIR_DEF_PWA = 'https://rlsschools.github.io';
const LS_PAIR_TOKEN = 'rls_pair_token', LS_PAIR_PWA = 'rls_pair_pwa', LS_PAIR_LAN = 'rls_pair_lan';
let pairOpen = false, pairServer = '', pairTimer = null, pairSince = 0, pairFollowed = false;
function pairLs(k, v) {
  try {
    if (v === undefined) return localStorage.getItem(k) || '';
    localStorage.setItem(k, v);
  } catch (e) {}
  return '';
}
function pairApplyText() {
  $('pairTtl').textContent = t('pairTtl');
  $('pairSub').textContent = t('pairSub');
  $('pairS1').textContent = t('pairS1');
  $('pairS2').textContent = t('pairS2');
  $('pairS3').textContent = t('pairS3');
  $('pairFoot').textContent = t('pairFoot');
  $('pairAdvBtnLbl').textContent = t('pairAdvBtn');
  $('pairLblToken').textContent = t('pairLblToken');
  $('pairLblPwa').textContent = t('pairLblPwa');
  $('pairLblLan').textContent = t('pairLblLan');
  $('pairAdvNote').textContent = t('pairSaved');
  $('pcOpenLbl').textContent = t('pairPcOpen');
  $('pairTip').innerHTML = t('pairTip');
}
/* v23: NO accounts in the QR and no account list in the modal. The phone owns
   its own account: it logs in with the name already saved on that phone (the
   owner typed it there once). Nobody can pick someone else's account from a
   list, so nobody can open another teacher's folder by scanning a QR. */
function pairPwaBase() {
  const b = ($('pairPwa').value || '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(b) ? b : PAIR_DEF_PWA;
}
function pairQrLink() {
  return pairPwaBase() + '/#srv=' + encodeURIComponent(pairServer) +
    '&tk=' + encodeURIComponent(($('pairTk').value || DEFAULT_TOKEN).trim());
}
function paintPairQr() {
  const ll = $('pairLanLine'), svgHost = $('qrsvg'), msg = $('pairMsg');
  if (!pairServer) {
    svgHost.innerHTML = '';
    ll.textContent = t('pairNoBridge');
    ll.classList.add('warn');
    $('pcOpen').style.display = 'none';
    return;
  }
  msg.textContent = '';
  msg.classList.remove('err');
  $('pcOpen').style.display = 'inline-flex';
  try {
    const qr = qrcode(0, 'M');
    qr.addData(pairQrLink()); qr.make();
    svgHost.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 0 });
    const w = $('pairQrWrap');
    w.classList.remove('fade'); void w.offsetWidth; w.classList.add('fade');
  } catch (e) { svgHost.innerHTML = ''; }
  if (/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(pairServer)) {
    ll.textContent = t('pairWarnLocal');
    ll.classList.add('warn');
  } else {
    ll.textContent = t('pairPcShow', { u: pairServer });
    ll.classList.remove('warn');
  }
  $('pcOpen').href = pairServer + '/';
}
async function resolvePairServer() {
  const typed = normalizeServer($('pairLanIn').value);
  if (typed) {
    pairServer = typed;
    pairLs(LS_PAIR_LAN, $('pairLanIn').value.trim());
    paintPairQr();
    startPairPoll();
    return;
  }
  const saved = pairLs(LS_PAIR_LAN);
  if (saved) { pairServer = normalizeServer(saved); paintPairQr(); }
  /* ask the bridge it knows (when the app runs on the PC itself) for the real
     LAN address, so the QR always carries an IP phones can actually reach */
  const base = browseBase();
  let found = '';
  if (base) {
    try {
      const r = await fetchTimeout(base + '/health?token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now(), 2500);
      const j = await r.json();
      if (j && j.ok && j.lanUrl) found = normalizeServer(j.lanUrl);
    } catch (e) {}
  }
  if (!found && location.protocol === 'http:' && location.port) found = normalizeServer(location.host);
  if (found) {
    pairServer = found;
    pairLs(LS_PAIR_LAN, found);
    paintPairQr();
  }
  startPairPoll();
}
function startPairPoll() {
  stopPairPoll();
  pairSince = Date.now();
  pairFollowed = false;
  pairTimer = setInterval(pollPairStatus, 1500);
}
function stopPairPoll() {
  if (pairTimer) { clearInterval(pairTimer); pairTimer = null; }
}
async function pollPairStatus() {
  if (pairFollowed || !pairServer || !pairOpen) return;
  if (Date.now() - pairSince > 30 * 60 * 1000) { stopPairPoll(); return; }
  try {
    const r = await fetchTimeout(pairServer + '/pairstatus?token=' +
      encodeURIComponent(($('pairTk').value || DEFAULT_TOKEN).trim()) +
      '&since=' + pairSince + '&_ts=' + Date.now(), 4000);
    const j = await r.json();
    if (j && j.ok && j.paired && j.name) followPair(j.name, j.sub || '');
  } catch (e) { /* bridge busy or gone — try again next tick */ }
}
function followPair(name, sub) {
  if (pairFollowed) return;
  pairFollowed = true;
  stopPairPoll();
  const msg = $('pairMsg');
  msg.textContent = t('pairFollow', { n: name });
  msg.classList.remove('err');
  const tk = ($('pairTk').value || DEFAULT_TOKEN).trim();
  setTimeout(() => {
    closePairModal();
    window.__pairTeacher = { name: name, path: sub };
    pairToApp('', pairServer, '', tk);
    setFocus(true, true);
    toast(t('pairFollow', { n: name }) + ' ' + t('focusAuto'), 'ok');
  }, 900);
}
async function openPairModal() {
  if (pairOpen) { closePairModal(); return; }
  pairOpen = true;
  pairFollowed = false;
  pairSince = Date.now();   /* only follow events that happen AFTER the user opened the modal */
  pairApplyText();
  $('pairTk').value = pairLs(LS_PAIR_TOKEN) || TOKEN;
  $('pairPwa').value = pairLs(LS_PAIR_PWA) || PAIR_DEF_PWA;
  $('pairLanIn').value = pairLs(LS_PAIR_LAN);
  $('pairAdv').style.display = 'none';
  $('pairMsg').textContent = '';
  $('pairMsg').classList.remove('err');
  $('pairModal').classList.add('open');
  paintPairQr();
  await resolvePairServer();
}
function closePairModal() {
  pairOpen = false;
  stopPairPoll();
  $('pairModal').classList.remove('open');
}
$('pairBtn').addEventListener('click', openPairModal);
$('pairClose').addEventListener('click', closePairModal);
$('pairModal').addEventListener('click', (e) => { if (e.target === $('pairModal')) closePairModal(); });
$('pairAdvBtn').addEventListener('click', () => {
  const a = $('pairAdv');
  a.style.display = (a.style.display === 'none') ? 'flex' : 'none';
});
['pairTk', 'pairPwa', 'pairLanIn'].forEach((id) => {
  $(id).addEventListener('change', () => {
    pairLs(LS_PAIR_TOKEN, ($('pairTk').value || '').trim());
    pairLs(LS_PAIR_PWA, ($('pairPwa').value || '').trim());
    pairLs(LS_PAIR_LAN, ($('pairLanIn').value || '').trim());
    resolvePairServer();
  });
});
/* ── PC failover: if this browser IS the bridge app (http://…:8080) but the
   active server points somewhere unreachable (e.g. rls.local from an earlier
   https visit), switch to This PC so uploads work from this browser too ── */
let srvCheckDone = false;
async function ensureBridgeServer(force) {
  if (settingsOpen) return;
  if (!force && srvCheckDone) return;
  srvCheckDone = true;
  if (location.protocol !== 'http:' || !location.port) return;
  const origin = location.origin;
  if (ACTIVE_SERVER === origin) { srvCheckDone = true; return; }
  if (!SERVERS.some((s) => s.url === origin)) {
    SERVERS.unshift({ name: 'This PC', url: origin, teacherFolder: SRV_DEF_TF, schoolFolder: SRV_DEF_SF });
    saveServers(SERVERS);
  }
  srvCheckDone = true;
  const tryHealth = async (url) => {
    try {
      const r = await fetchTimeout(url + '/health?token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now(), 2000);
      return !!(r && r.ok);
    } catch (e) { return false; }
  };
  const curOk = await tryHealth(ACTIVE_SERVER);
  if (curOk) {
    appLog('info', 'server ok: ' + hostOf(ACTIVE_SERVER));
    renderServerChips();
    return;
  }
  appLog('warn', 'active server UNREACHABLE: ' + ACTIVE_SERVER + ' — trying this PC ' + origin);
  if (await tryHealth(origin)) {
    ACTIVE_SERVER = origin;
    try { localStorage.setItem(LS_ACTSRV, ACTIVE_SERVER); } catch (e) {}
    Object.keys(browseCache).forEach((k) => delete browseCache[k]);
    renderServerChips();
    if (MODE === 'tfiles') refreshBrowse(true);
    appLog('warn', 'switched active server → ' + origin);
    toast(t('srvSwitched'), 'ok');
  } else {
    appLog('err', 'failover failed too: ' + origin + ' /health unreachable');
  }
}
setTimeout(ensureBridgeServer, 400);
/* ══ selection · bulk move/delete · drag between folders · search ══ */
const selFiles = new Set();
let lastBrowseData = null;
let searchMode = false;
let searchTimer = null;
let searchCtrl = null;
let moveModalOpen = false;
let moveModalPath = '';

function updateBulkBar() {
  const bar = $('bulkBar');
  if (!bar) return;
  const n = selFiles.size;
  bar.style.display = (n && MODE === 'tfiles' && !searchMode) ? 'flex' : 'none';
  if (n) $('bulkCount').textContent = t('bulkN', { n: n });
}

function moveUrl(name, dest) {
  return browseBase() + '/move?root=' + encodeURIComponent(browseRoot) +
    '&sub=' + encodeURIComponent(browseSub()) +
    '&path=' + encodeURIComponent(browseQueryPath()) +
    '&dest=' + encodeURIComponent(dest) +
    '&name=' + encodeURIComponent(name) +
    '&token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now();
}
async function bridgeOp(url, errs, name) {
  try {
    const r = await fetch(url, { cache: 'no-store' });
    const j = await r.json();
    if (j && j.ok) return true;
    errs.push(name + ': ' + ((j && j.error) ? j.error : ('HTTP ' + r.status)));
  } catch (e) { errs.push(name + ': ' + t('browseErr')); }
  return false;
}
async function moveFiles(names, destRel) {
  if (!names || !names.length) return;
  const errs = [];
  let okCnt = 0;
  for (const n of names) { if (await bridgeOp(moveUrl(n, destRel), errs, n)) okCnt++; }
  selFiles.clear();
  if (okCnt) toast(t('movedN', { n: okCnt }), 'ok');
  if (errs.length) toast(errs.join(' · ').slice(0, 180), 'er');
  refreshBrowse(true);
}
async function deleteSelected() {
  const names = [...selFiles];
  if (!names.length) return;
  if (!confirm(t('delConfirm', { n: names.length }))) return;
  const errs = [];
  let okCnt = 0;
  for (const n of names) {
    const u = browseBase() + '/delete?root=' + encodeURIComponent(browseRoot) +
      '&sub=' + encodeURIComponent(browseSub()) +
      '&path=' + encodeURIComponent(browseQueryPath()) +
      '&name=' + encodeURIComponent(n) +
      '&token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now();
    if (await bridgeOp(u, errs, n)) okCnt++;
  }
  selFiles.clear();
  if (okCnt) toast(t('delN', { n: okCnt }), 'ok');
  if (errs.length) toast(errs.join(' · ').slice(0, 180), 'er');
  refreshBrowse(true);
}
/* ── move modal: pick a destination folder, then "Move here" ── */
function openMoveModal() {
  if (!selFiles.size) return;
  moveModalPath = browseQueryPath();
  moveModalOpen = true;
  $('moveModal').style.display = 'flex';
  $('moveTitle').textContent = t('moveTitle', { n: selFiles.size });
  renderMoveModal();
}
function closeMoveModal() {
  moveModalOpen = false;
  $('moveModal').style.display = 'none';
}
function renderMoveCrumbs() {
  const box = $('moveCrumbs');
  const host = browseBase() ? hostOf(browseBase()) : 'PC';
  const rootLbl = browseRoot === 'teacher' ? t('tfilesFolderLabel') : t('sfilesFolderLabel');
  let disp = moveModalPath || '';
  if (browseRoot === 'teacher') { const p = disp.split('/'); p.shift(); disp = p.join('/'); }
  const segs = disp ? disp.split('/') : [];
  let html = '<button class="crumb' + (segs.length ? '' : ' cur') + '" data-cp="-1" type="button">' +
    escapeHtml(host + ' / ' + rootLbl) + '</button>';
  segs.forEach((s, i) => {
    html += '<button class="crumb' + (i === segs.length - 1 ? ' cur' : '') + '" data-cp="' + i + '" type="button">' +
      escapeHtml(s) + '</button>';
  });
  box.innerHTML = html;
  box.querySelectorAll('.crumb').forEach((b) => {
    b.addEventListener('click', () => {
      const i = parseInt(b.dataset.cp, 10);
      if (browseRoot === 'teacher') {
        const tn = sanitizePrinterName($('printerName').value);
        const parts = (moveModalPath || '').split('/');
        moveModalPath = i < 0 ? tn : [tn].concat(parts.slice(1, i + 2)).join('/');
      } else {
        moveModalPath = i < 0 ? '' : moveModalPath.split('/').slice(0, i + 1).join('/');
      }
      renderMoveModal();
    });
  });
}
async function renderMoveModal() {
  renderMoveCrumbs();
  const box = $('moveFolders');
  box.innerHTML = '<div class="empty">' + t('loadingFiles') + '</div>';
  try {
    const res = await fetch(browseBase() + '/list?root=' + encodeURIComponent(browseRoot) +
      '&sub=' + encodeURIComponent(browseSub()) +
      '&path=' + encodeURIComponent(moveModalPath) +
      '&token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now() + '&bg=1', { cache: 'no-store' });
    const j = await res.json();
    if (!moveModalOpen) return;
    if (!j || !j.ok) throw new Error('list');
    box.innerHTML = '';
    const here = document.createElement('button');
    here.className = 'mm-here'; here.type = 'button';
    here.textContent = t('moveHereBtn');
    here.disabled = (moveModalPath === browseQueryPath());
    here.addEventListener('click', () => {
      const names = [...selFiles];
      closeMoveModal();
      moveFiles(names, moveModalPath);
    });
    box.appendChild(here);
    const dirs = (j.folders || []);
    if (!dirs.length) box.insertAdjacentHTML('beforeend', '<div class="empty">' + t('noSubFolders') + '</div>');
    dirs.forEach((d) => {
      const b = document.createElement('button');
      b.className = 'mm-folder'; b.type = 'button';
      b.innerHTML = ico('folder') + '<span>' + escapeHtml(d.name) + '</span>' +
        (d.count ? '<small>' + d.count + '</small>' : '');
      b.addEventListener('click', () => {
        moveModalPath = moveModalPath ? moveModalPath + '/' + d.name : d.name;
        renderMoveModal();
      });
      box.appendChild(b);
    });
  } catch (e) {
    box.innerHTML = '<div class="empty">' + t('browseErr') + '</div>';
  }
}
$('bulkMove').addEventListener('click', openMoveModal);
$('bulkDelete').addEventListener('click', deleteSelected);
$('bulkClear').addEventListener('click', () => { selFiles.clear(); renderBrowse(lastBrowseData); });

/* ── multi-download: each selected file starts as a real download ──
   v1.5: routed through the bulletproof downloadFile() (blob → new tab →
   fallback). Staggered 450 ms so the browser doesn't swallow them. */
$('bulkDownload').addEventListener('click', () => {
  const names = Array.from(selFiles);
  if (!names.length) return;
  if (names.length > 12) { toast(t('dlTooMany'), 'er'); return; }
  appLog('info', 'download: ' + names.length + ' file(s) from ' + (browseBase() || 'PC'));
  toast(t('dlStarting', { n: names.length }), 'ok');
  names.forEach((n, i) => setTimeout(() => {
    try { downloadFile(browseFileUrl(n), n); }
    catch (e) { appLog('err', 'download failed: ' + n + ' — ' + e.message); }
  }, i * 450));
  selFiles.clear();
  renderBrowse(lastBrowseData);
});

/* ── new folder inside the current browse folder ── */
async function browseMkdir(name) {
  const base = browseBase();
  if (!base) { toast(t('noServer'), 'er'); return false; }
  const url = base + '/mkdir?token=' + encodeURIComponent(TOKEN) +
    '&root=' + encodeURIComponent(browseRoot) +
    '&sub=' + encodeURIComponent(browseSub()) +
    '&path=' + encodeURIComponent(browseQueryPath()) +
    '&name=' + encodeURIComponent(name) + '&_ts=' + Date.now();
  const res = await fetch(url, { cache: 'no-store' });
  const txt = await res.text();
  let json = null;
  try { json = JSON.parse(txt); } catch (e) {}
  return !!(json && json.ok);
}
function nfOpen() { $('nfRow').style.display = 'flex'; $('nfName').focus(); }
function nfClose() { $('nfRow').style.display = 'none'; $('nfName').value = ''; }
$('nfBtn').addEventListener('click', nfOpen);
$('nfCancel').addEventListener('click', nfClose);
$('nfOk').addEventListener('click', async () => {
  const nm = ($('nfName').value || '').trim();
  if (!nm) { appLog('warn', 'mkdir: empty folder name'); toast(t('nfAskName'), 'er'); return; }
  const ok = await browseMkdir(nm);
  if (ok) {
    appLog('info', 'new folder created: ' + browseQueryPath() + '/' + nm);
    toast(t('nfCreated'), 'ok');
    nfClose();
    refreshBrowse(true);
  } else {
    appLog('warn', 'mkdir rejected/failed for: ' + nm + ' (already exists or no permission)');
    toast(t('nfExists'), 'er');
  }
});
$('nfName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('nfOk').click(); });

/* ── accordion: opening one section folds the others ("pro" behaviour) ── */
document.querySelectorAll('details.existing').forEach((d) => {
  d.addEventListener('toggle', () => {
    if (!d.open) return;
    document.querySelectorAll('details.existing').forEach((o) => {
      if (o !== d && o.open) o.open = false;
    });
  });
});
$('moveCancel').addEventListener('click', closeMoveModal);
$('moveModal').addEventListener('click', (e) => { if (e.target === $('moveModal')) closeMoveModal(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (pairOpen) { closePairModal(); return; }
    if (moveModalOpen) { closeMoveModal(); return; }
    if (selFiles.size) { selFiles.clear(); renderBrowse(lastBrowseData); }
  }
});
/* ── search: recursive name search under the current folder ── */
function renderSearchResults(results) {
  const host = $('browseList');
  if (!results.length) {
    host.innerHTML = '<div class="empty">' + t('noResults') + '</div>';
    renderCrumbs();
    return;
  }
  const qp = browseQueryPath();
  let html = '<div class="sr-head">' + escapeHtml(t('resultsN', { n: results.length })) + '</div>';
  results.forEach((f) => {
    const dirPart = f.rel.indexOf('/') >= 0 ? f.rel.slice(0, f.rel.lastIndexOf('/')) : '';
    const fullPath = dirPart ? (qp ? qp + '/' + dirPart : dirPart) : qp;
    const u = browseBase() + '/file?root=' + encodeURIComponent(browseRoot) +
      '&sub=' + encodeURIComponent(browseSub()) +
      '&path=' + encodeURIComponent(fullPath) +
      '&name=' + encodeURIComponent(f.name) + '&token=' + encodeURIComponent(TOKEN);
    const ext = getExt(f.name).toUpperCase() || 'BIN';
    html += '<a class="tree-file sr" href="' + escapeHtml(u) + '" download>' +
      '<span class="fext">' + escapeHtml(ext) + '</span>' +
      '<span class="fname">' + escapeHtml(f.name) + '</span>' +
      (dirPart ? '<span class="fdir">' + escapeHtml(dirPart) + '</span>' : '') +
      (f.modified ? '<span class="fdate">' + escapeHtml(f.modified) + '</span>' : '') +
      '<span class="fsize">' + fmtSize(f.size || 0) + '</span>' +
      '<span class="dlbtn"><svg class="ic"><use href="#i-download"/></svg></span></a>';
  });
  host.innerHTML = html;
  renderCrumbs();
}
function runSearch(q) {
  if (searchCtrl) { try { searchCtrl.abort(); } catch (e) {} }
  $('browseList').innerHTML = '<div class="empty">' + t('searching') + '</div>';
  searchCtrl = new AbortController();
  fetch(browseBase() + '/find?root=' + encodeURIComponent(browseRoot) +
    '&sub=' + encodeURIComponent(browseSub()) +
    '&path=' + encodeURIComponent(browseQueryPath()) +
    '&q=' + encodeURIComponent(q) + '&token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now(),
    { cache: 'no-store', signal: searchCtrl.signal })
    .then((r) => r.json())
    .then((j) => { if (j && j.ok) { setBadge('browseBadge', 'live'); renderSearchResults(j.results || []); } })
    .catch(() => {});
}
{
  const inp = document.getElementById('browseSearch');
  const clr = document.getElementById('searchClear');
  if (inp) {
    inp.addEventListener('input', () => {
      const q = inp.value.trim();
      if (clr) clr.style.display = q ? 'inline-flex' : 'none';
      if (searchTimer) clearTimeout(searchTimer);
      if (q.length < 2) {
        if (searchMode) { searchMode = false; updateBulkBar(); refreshBrowse(false); }
        return;
      }
      searchTimer = setTimeout(() => { searchMode = true; updateBulkBar(); runSearch(q); }, 350);
    });
  }
  if (clr) clr.addEventListener('click', () => {
    inp.value = '';
    clr.style.display = 'none';
    if (searchMode) { searchMode = false; updateBulkBar(); refreshBrowse(true); }
    inp.focus();
  });
}
/* settings */
let settingsOpen = false;
let editServers = [];
function renderSettings() {
  const rows = $('srvRows');
  rows.innerHTML = '';
  if (!editServers.length) rows.innerHTML = '<div class="empty">' + t('noServer') + '</div>';
  editServers.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'srv-row';
    row.innerHTML = '<input class="srv-nm" type="text" placeholder="PC name">' +
      '<input class="srv-url" type="text" placeholder="http://192.168.1.50:8080">' +
      '<button class="del" type="button" title="Remove">✕</button>' +
      '<input class="srv-tf" type="text" placeholder="teacherfiles">' +
      '<input class="srv-sf" type="text" placeholder="schoolfiles">';
    row.querySelector('.srv-nm').value = s.name;
    row.querySelector('.srv-url').value = s.url;
    row.querySelector('.srv-tf').value = s.teacherFolder || SRV_DEF_TF;
    row.querySelector('.srv-sf').value = s.schoolFolder || SRV_DEF_SF;
    row.querySelector('.del').addEventListener('click', () => { editServers.splice(i, 1); renderSettings(); });
    rows.appendChild(row);
  });
  $('setName').value = sanitizePrinterName($('printerName').value) || loadTeacher();
  $('setToken').value = TOKEN;
  $('setGas').value = GAS_URL;
}
function openSettings() {
  updateVerLine();
  renderDiagLog();
  swLogDrain().then(renderDiagLog);
  try { notifRefreshLive(); } catch (eNL) {}
  const hnt = document.getElementById('rlsLocalHint');
  if (hnt) hnt.textContent = t('rlsLocalHint');
  if (settingsOpen) { closeSettings(); return; }
  settingsOpen = true;
  editServers = loadServers().slice(0, 8);
  $('mask').style.display = 'block';
  $('settingsView').classList.add('open');
  try { buildSettingsHub(); } catch(e){ console.warn('settings hub', e); }
  renderSettings();
}
function closeSettings() {
  if (!settingsOpen) return;
  settingsOpen = false;
  $('mask').style.display = 'none';
  $('settingsView').classList.remove('open');
  applyMode();
  updateDestination();
}

let _settingsHubBuilt = false;
function buildSettingsHub(){
  const view = $('settingsView'); if(!view) return;
  const cards = Array.from(view.querySelectorAll(':scope > .set-card'));
  if(!cards.length) return;
  // create hub container once
  let hub = view.querySelector('#setHubAuto');
  if(!hub){
    hub = document.createElement('div');
    hub.id='setHubAuto';
    hub.className='set-card';
    hub.innerHTML = '<div class="set-hd"><svg class="ic"><use href="#i-gear"/></svg><span>'+(LANG==='ar'?'الإعدادات':'Settings')+'</span></div>'
      + '<div class="set-note" style="margin-top:0">'+(LANG==='ar'?'اختر قسمًا. كل قسم يفتح في نافذة منفصلة بدون تمرير طويل.':'Choose a section. Each opens in its own window (no long scrolling).')+'</div>'
       + '<div id="setHubGrid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-top:10px"></div>';
    const top = view.querySelector('.set-top');
    if(top && top.nextSibling) view.insertBefore(hub, top.nextSibling); else view.prepend(hub);
  }
  const grid = hub.querySelector('#setHubGrid'); if(!grid) return;
  grid.innerHTML = '';

  const titleFor = (card, idx) => {
    const h = card.querySelector('.set-hd span, .set-hd'); 
    let txt = h ? (h.textContent||'').trim() : '';
    if(!txt) txt = (LANG==='ar'?('قسم '+(idx+1)):('Section '+(idx+1)));
    return txt.replace(/\s+/g,' ').trim();
  };
  const iconFor = (card) => {
    const use = card.querySelector('.set-hd use');
    return use ? (use.getAttribute('href')||'#i-gear') : '#i-gear';
  };

  const openCardModal = (card, title) => {
    // Move card into modal and back on close
    const ph = document.createElement('div'); ph.style.display='none'; card.parentNode.insertBefore(ph, card);
    const ov = document.createElement('div'); ov.className='ms-ov';
    const modal = document.createElement('div'); modal.className='ms-card'; modal.style.maxWidth='760px';
    const head = document.createElement('div'); head.className='ms-hd';
    head.innerHTML = '<b style="flex:1">'+escapeHtml(title)+'</b><button class="bclose" type="button" aria-label="Close">✕</button>';
    const body = document.createElement('div'); body.className='ms-list set-modal-body'; body.style.maxHeight='min(78dvh,760px)'; body.style.overflowY='auto';
    card.style.display='block';
    body.appendChild(card);
    modal.append(head,body); ov.appendChild(modal); document.body.appendChild(ov);
    const close = ()=>{
      try{ ph.parentNode.insertBefore(card, ph); ph.remove(); }catch(e){}
      card.style.display='none';
      try{ ov.remove(); }catch(e){}
      try{ renderSettings(); }catch(e){}
      try{ remLeadUiLoad(); }catch(e){}
    };
    head.querySelector('button').addEventListener('click', close);
    ov.addEventListener('click', (e)=>{ if(e.target===ov) close(); });
    try{ remLeadUiLoad(); }catch(e){}
  };

  cards.forEach((card, idx)=>{
    if(card.id === 'setHubAuto') return;
    // hide cards in the main sheet (they will be opened via modal)
    card.style.display='none';
    const title = titleFor(card, idx);
    const btn = document.createElement('button');
    btn.type='button'; btn.className='btn2'; btn.style.justifyContent='flex-start'; btn.style.minHeight='52px'; btn.style.textAlign='start';
    btn.innerHTML = '<svg class="ic"><use href="'+iconFor(card)+'"/></svg><span style="font-weight:800">'+escapeHtml(title)+'</span>';
    btn.addEventListener('click', ()=> openCardModal(card, title));
    grid.appendChild(btn);
  });

  // also add quick actions for admin phone/special (own modals) even if their cards hidden
  const extra = [
    {id:'hubPhonesAuto', icon:'#i-call', ar:'أرقام هواتف المعلمين (مشرف)', en:'Teachers’ Phones (Admin)', fn:()=>{ try{ $('notifPhonesBtn').click(); }catch(e){ try{ notifPhonesView(); }catch(_){}} }},
    {id:'hubSpecialAuto', icon:'#i-user', ar:'المعلمون الخاصون (مشرف)', en:'Special Teachers (Admin)', fn:()=>{ try{ $('notifSpecialBtn').click(); }catch(e){ try{ notifSpecialAdmin(); }catch(_){}} }}
  ];
  extra.forEach(x=>{
    if(grid.querySelector('#'+x.id)) return;
    const btn=document.createElement('button'); btn.id=x.id; btn.type='button'; btn.className='btn2'; btn.style.justifyContent='flex-start'; btn.style.minHeight='52px';
    btn.innerHTML='<svg class="ic"><use href="'+x.icon+'"/></svg><span style="font-weight:800">'+escapeHtml(LANG==='ar'?x.ar:x.en)+'</span>';
    btn.addEventListener('click', ()=>{ 
      // open admin output in focused modal
      openAdminQuickModal(LANG==='ar'?x.ar:x.en, x.fn);
    });
    // avoid duplicate if a same-titled button exists
    grid.appendChild(btn);
  });

  _settingsHubBuilt = true;
}

function openAdminQuickModal(title, runFn){
  const ov=document.createElement('div'); ov.className='ms-ov';
  const card=document.createElement('div'); card.className='ms-card'; card.style.maxWidth='760px';
  const head=document.createElement('div'); head.className='ms-hd';
  head.innerHTML='<b style="flex:1">'+escapeHtml(title)+'</b><button class="bclose" type="button">✕</button>';
  const body=document.createElement('div'); body.className='ms-list set-modal-body'; body.style.maxHeight='min(78dvh,760px)'; body.style.overflowY='auto';
  // token field
  const tok=document.createElement('div'); tok.style.marginBottom='10px';
  tok.innerHTML='<label class="nf-lbl" style="display:block;margin-bottom:6px">'+escapeHtml(LANG==='ar'?'رمز المشرف':'Admin token')+'</label><input type="text" id="adminQuickToken" dir="ltr" autocomplete="off" spellcheck="false" placeholder="Admin token" style="width:100%">';
  body.appendChild(tok);
  const mount=document.createElement('div'); body.appendChild(mount);
  card.append(head,body); ov.appendChild(card); document.body.appendChild(ov);
  const out=$('notifOut'); const home = out? {p:out.parentNode,n:out.nextSibling}:null;
  if(out){ mount.appendChild(out); out.style.display='block'; out.innerHTML=''; }
  const srcTok=$('notifToken'); const inp=tok.querySelector('#adminQuickToken'); if(srcTok&&inp) inp.value=srcTok.value||'';
  if(inp&&srcTok) inp.addEventListener('input', ()=>{ srcTok.value = inp.value; });
  const close=()=>{ if(inp&&srcTok) srcTok.value=inp.value; if(out&&home&&home.p){ try{home.p.insertBefore(out,home.n);}catch(e){} out.style.display='none'; out.innerHTML=''; } try{ov.remove();}catch(e){} };
  head.querySelector('button').addEventListener('click', close);
  ov.addEventListener('click',(e)=>{ if(e.target===ov) close(); });
  try{ runFn(); }catch(e){ if(out) out.innerHTML='<div style="color:#b3261e">'+escapeHtml(String(e&&e.message||e))+'</div>'; }
}
$('settingsBtn').addEventListener('click', openSettings);
$('mask').addEventListener('click', closeSettings);
$('setCancel').addEventListener('click', closeSettings);
/* v1.5.1: the X button pinned at the top of the settings sheet */
try { $('setCloseTop').addEventListener('click', closeSettings); } catch (eS0) {}
$('srvAdd').addEventListener('click', () => {
  if (editServers.length >= 8) return;
  editServers.push({
    name: 'PC ' + (editServers.length + 1),
    url: 'http://192.168.1.' + (50 + editServers.length) + ':8080',
    teacherFolder: SRV_DEF_TF,
    schoolFolder: SRV_DEF_SF
  });
  renderSettings();
});
$('setSave').addEventListener('click', () => {
  const srvs = [];
  document.querySelectorAll('#srvRows .srv-row').forEach((row) => {
    const name = row.querySelector('.srv-nm').value.trim().slice(0, 30) || 'PC';
    let url = row.querySelector('.srv-url').value.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//i.test(url)) url = 'http://' + url;
    if (!url || url === 'http://') return;
    const cleanFold = (v, d) => String(v || '').replace(/[\\/:*?"<>|]/g, '').trim() || d;
    srvs.push({
      name: name, url: url,
      teacherFolder: cleanFold(row.querySelector('.srv-tf').value, SRV_DEF_TF),
      schoolFolder: cleanFold(row.querySelector('.srv-sf').value, SRV_DEF_SF)
    });
  });
  SERVERS = srvs.length ? srvs : defaultServers();
  saveServers(SERVERS);
  /* keep the PC the user actually selected — the old code always reset to the
     first row, which silently switched uploads to a different PC */
  ACTIVE_SERVER = SERVERS.some((s) => s.url === ACTIVE_SERVER)
    ? ACTIVE_SERVER : SERVERS[0].url;
  try { localStorage.setItem(LS_ACTSRV, ACTIVE_SERVER); } catch (e) {}
  TOKEN = $('setToken').value.trim() || DEFAULT_TOKEN;
  saveToken(TOKEN);
  const tn = sanitizePrinterName($('setName').value);
  saveTeacher(tn);
  $('printerName').value = tn;
  updateNameUI();
  notifSyncIdentity();
  const gu = $('setGas').value.trim();
  if (/^https:\/\/script\.google\.com\//.test(gu) || gu === GAS_URL_DEFAULT) {
    GAS_URL = gu || GAS_URL_DEFAULT;
    saveGasUrl(GAS_URL === GAS_URL_DEFAULT ? '' : GAS_URL);
  }
  const nu = $('notifUrl').value.trim().replace(/\/+$/, '');
  if (/^https:\/\/script\.google\.com\//.test(nu)) {
    try { localStorage.setItem(LS_NOTIF_GAS, nu); } catch (e) {}
  }
  Object.keys(browseCache).forEach((k) => delete browseCache[k]);
  printFilesCache = {};
  closeSettings();
  renderServerChips();
  refreshLanBanner();
  updateDestination();
  toast(t('setSaved'), 'ok');
});


/* ───────── notifications — OneSignal web push (v1.1) ─────────
 * Teachers opt in once in Settings. The phone registers with OneSignal as
 * external_id = teacher name + tags {role:teacher, name, grade, class}, so
 * the notifications Apps Script can target "everyone" (role tag), specific
 * teachers (aliases), a GRADE or a CLASS (tags set server-side on
 * registration) or an OneSignal Segment — no lists are kept on the phone.
 * Scheduled sends are stored AT OneSignal (send_after) and fired by
 * OneSignal's own servers, so nothing has to stay online for them to go
 * out — no internet at school, no PC, nothing. */
const ONESIGNAL_APP_ID = '0e11e5a5-8047-4d56-932d-87155d07e0dd';
const LS_NOTIF_GAS   = 'rls_pwa_notify_gas_v1';
const LS_NOTIF_ADMIN = 'rls_pwa_notify_admin_v1';
const LS_NOTIF_ON    = 'rls_pwa_notify_on_v1';
const LS_NOTIF_REG   = 'rls_pwa_notify_reg_v1';   /* last silent-register time */
const LS_NOTIF_DIS   = 'rls_pwa_notify_dis_v1';  /* teacher explicitly turned it off */
const LS_NOTIF_OSID  = 'rls_pwa_notify_osid_v1'; /* v1.2.1: last OneSignal user id registered */
const LS_NOTIF_LOGIN = 'rls_pwa_notify_login_v1';/* v1.2.1: last external_id used for OneSignal.login */
const LS_TEACHER_ID   = 'rls_pwa_teacher_id_v1';  /* v1.2/1.3: teacher code (كود المعلم) — the real identity */
const LS_TEACHER_NAME = 'rls_pwa_teacher_name_v1';/* v1.3: real name the server returned for that code */
const LS_TEACHER_VER  = 'rls_pwa_teacher_ver_v1'; /* v1.3: '1' once the code passed server verification */
let notifMode   = 'all';     /* 'all' | 'names' | 'grades' | 'classes' | 'segments' */
let notifValues = [];        /* selected chips for the current mode */
let notifAdminOpen = false;
let notifOsSdk = null;       /* in-flight OneSignal SDK load */
let notifGroups = null;      /* {grades:[], classes:[], total, items} from registry */
let notifSegs = null;        /* [{id,name}] from OneSignal segments */

function notifSecure() {
  return location.protocol === 'https:' ||
         location.hostname === 'localhost' || location.hostname === '127.0.0.1';
}
function notifGasUrl() {
  let u = '';
  try { u = (localStorage.getItem(LS_NOTIF_GAS) || '').trim(); } catch (e) {}
  if (!/^https:\/\/script\.google\.com\//.test(u)) u = PORTAL_URL_DEFAULT.split('?')[0];
  return u.replace(/\/+$/, '');
}
async function notifyGet(params) {
  const res = await fetch(notifGasUrl() + '?view=notify&noCache=' + Date.now() + '&' + params);
  return res.json();
}
async function notifyPost(body) {
  /* text/plain → simple request → no CORS preflight (same trick as the Drive bridge) */
  const res = await fetch(notifGasUrl() + '?view=notify', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body)
  });
  return res.json();
}
function loadOneSignal() {
  if (window.OneSignal && window.OneSignal.User) return Promise.resolve(window.OneSignal);
  if (notifOsSdk) return notifOsSdk;
  notifOsSdk = new Promise((resolve, reject) => {
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    const s = document.createElement('script');
    s.src = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
    s.async = true;
    s.onload = () => {
      window.OneSignalDeferred.push(async (OneSignal) => {
        try {
          await OneSignal.init({
            appId: ONESIGNAL_APP_ID,
            serviceWorkerPath: 'sw.js',     /* our PWA worker already imports OneSignalSDK.sw.js */
            serviceWorkerParam: { scope: '/' }
          });
          resolve(OneSignal);
        }
        catch (err) { notifOsSdk = null; reject(err); }
      });
    };
    s.onerror = () => { notifOsSdk = null; reject(new Error('SDK load failed')); };
    document.head.appendChild(s);
  });
  return notifOsSdk;
}
/* keep the OneSignal identity in sync with the PORTAL LOGIN ID.
 * v1.2: the identity is the ID the teacher logs into the portal with —
 * NOT the name. The name is only a display tag. The ID must have no
 * spaces (OneSignal rejects alias values with spaces), so it is
 * slugified exactly like the backend does (notifySlug_). */
function notifSlug(s) {
  s = String(s || '').toLowerCase().trim();
  s = s.replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return (s || 'teacher').slice(0, 64);
}
/* the teacher code saved on this phone (same code as the portal login) */
function notifTeacherId() {
  try { return String(localStorage.getItem(LS_TEACHER_ID) || '').trim(); } catch (e) { return ''; }
}
/* ── v1.8.0 — TEACHER PHONE NUMBER ────────────────────────────────────
 * Asked ONCE, together with the teacher code. The school keeps it (the
 * TeacherPhones sheet on the server, written by the WeekSchedule backend)
 * so it can CALL teachers about their classes — and every class reminder
 * on this phone shows it with a Call / Copy action. Never blocks:
 * saving is local first, the server copy is best-effort with an
 * automatic retry on the next open when offline. ── */
const LS_TEACHER_PHONE      = 'rls_pwa_phone_v1';
const LS_TEACHER_PHONE_DIRTY = 'rls_pwa_phone_dirty_v1';
function phoneValid(p) {
  const s = String(p || '').replace(/[\s\-().]/g, '').trim();
  return /^\+?\d{7,15}$/.test(s);
}
function phoneGet() {
  try { return String(localStorage.getItem(LS_TEACHER_PHONE) || '').trim(); } catch (e) { return ''; }
}
function phoneSet(p) {
  try { localStorage.setItem(LS_TEACHER_PHONE, String(p || '').trim()); } catch (e) {}
}
function phoneClearIfTeacher(changedId) {
  /* the code changed to another teacher → the old phone belongs to the old code */
  try { if (changedId !== undefined) localStorage.removeItem(LS_TEACHER_PHONE_DIRTY); } catch (e) {}
}
function phoneSyncServer(reason) {
  /* fire-and-forget; a dirty flag retries on every open until the server has it */
  try {
    const id = notifTeacherId(), ph = phoneGet();
    if (!id || !phoneValid(ph)) return;
    const url = notifGasUrl() + '?view=notify&noCache=' + Date.now() +
                '&action=saveteacherphone&id=' + encodeURIComponent(id) + '&phone=' + encodeURIComponent(ph);
    fetch(url, { cache: 'no-store' }).then((r) => {
      if (r && r.ok) { try { localStorage.setItem(LS_TEACHER_PHONE_DIRTY, ''); } catch (e) {}
                       try { appLog('info', 'phone saved on server (' + (reason || 'save') + ')'); } catch (e2) {} }
      else { try { localStorage.setItem(LS_TEACHER_PHONE_DIRTY, '1'); } catch (e) {} }
    }).catch(() => { try { localStorage.setItem(LS_TEACHER_PHONE_DIRTY, '1'); } catch (e) {} });
  } catch (e) {}
}
function phoneRetryIfDirty() {
  let dirty = false;
  try { dirty = localStorage.getItem(LS_TEACHER_PHONE_DIRTY) === '1'; } catch (e) {}
  if (dirty) phoneSyncServer('retry');
}
function phoneTagOneSignal() {
  try { const ph = phoneGet(); if (ph && window.OneSignal && window.OneSignal.User) window.OneSignal.User.addTag('phone', ph); } catch (e) {}
}
/* v1.3: the REAL name the server returned for that code (Teacher sheet) */
function notifVerifiedName() {
  try { return normPersonName(sanitizePrinterName(String(localStorage.getItem(LS_TEACHER_NAME) || ''))); } catch (e) { return ''; }
}
/* identity used for notifications: teacher code first, name fallback */
function notifIdentity() {
  return notifTeacherId() || notifCurrentName();
}
/* v1.3: save a verified code + its real name and re-link everything at once */
function notifSaveCode(code, name, verified) {
  const c = String(code || '').trim();
  /* v1.8.0: the phone belongs to ONE teacher — a different code clears it,
   * so the school never gets a number attached to the wrong teacher */
  try {
    const prev = localStorage.getItem(LS_TEACHER_ID);
    if (prev && prev !== c) {
      localStorage.removeItem(LS_TEACHER_PHONE);
      localStorage.removeItem(LS_TEACHER_PHONE_DIRTY);
    }
  } catch (ePh) {}
  try { localStorage.setItem(LS_TEACHER_ID, c); } catch (e) {}
  try { localStorage.setItem(LS_TEACHER_NAME, String(name || '')); } catch (e2) {}
  try { localStorage.setItem(LS_TEACHER_VER, verified ? '1' : ''); } catch (e3) {}
  try { ttCacheClearIfTeacher(c); } catch (e3b) {}   /* v1.5: drop the old teacher's saved timetable */
  try { notifSyncIdentity(); } catch (e4) {}
  try { notifRegister(); } catch (e5) {}        /* immediate, unthrottled */
  try { notifHeartbeat(); } catch (e5b) {}      /* v1.4: kick the week engine */
  try { notifMyClassesLoad(true); } catch (e6) {}
  try { if ($('notifTeacherId')) $('notifTeacherId').value = c; } catch (e7) {}
}
/* v1.3: remove the saved code (used when the field is cleared) */
function notifClearCode() {
  try { localStorage.removeItem(LS_TEACHER_ID); } catch (e) {}
  try { localStorage.removeItem(LS_TEACHER_NAME); } catch (e2) {}
  try { localStorage.removeItem(LS_TEACHER_VER); } catch (e3) {}
  try { localStorage.removeItem(LS_NOTIF_LOGIN); } catch (e4) {}
  try { ttCacheClearIfTeacher(''); } catch (e5) {}   /* v1.5: code cleared → no saved timetable for "nobody" */
}
/* v1.3: ask the server if this teacher code exists in the Teacher sheet.
 * ok:true + verified:true + id + name  → valid code, real name attached
 * ok:false + oldBackend:true           → Notifications.gs not updated yet
 * ok:false + offline:true              → no internet right now            */
async function notifVerifyCode(code) {
  const c = String(code || '').trim();
  if (!c) return { ok: false, error: 'empty' };
  try {
    const r = await notifyGet('action=verifyteacher&code=' + encodeURIComponent(c));
    if (r && r.ok && r.verified) return r;
    const err = (r && r.error) || 'not verified';
    return { ok: false, error: err,
             oldBackend: String(err).indexOf('Unknown action') !== -1 };
  } catch (e) {
    return { ok: false, offline: true, error: (e && e.message) || 'network error' };
  }
}
/* v1.3: the small status line under the teacher-code field in Settings */
function notifIdStatShow(kind, msg) {
  const el = $('notifIdStat');
  if (!el) return;
  const id = notifTeacherId();
  if (!id) { el.style.display = 'none'; return; }
  let ver = false;
  try { ver = localStorage.getItem(LS_TEACHER_VER) === '1'; } catch (e) {}
  const nm = notifVerifiedName();
  if (msg) {
    el.textContent = msg;
    el.style.color = kind === 'ok' ? 'var(--gn)' : kind === 'er' ? 'var(--rd)' : 'var(--t1)';
  } else if (ver && nm) {
    el.textContent = t('tcStatOk', { n: nm });
    el.style.color = 'var(--gn)';
  } else {
    el.textContent = t('tcStatUnver');
    el.style.color = 'var(--t1)';
  }
  el.style.display = 'block';
}
/* ── v1.3: the ONE-TIME teacher-code dialog (كود المعلم).
 * Shown when a phone without a saved code opens the portal or enables
 * notifications. The code is checked against the Teacher sheet on the
 * server; the real name comes back and is saved — the app never asks
 * for (or trusts) a typed name again.
 * v1.4.3 — the dialog now follows the app theme (dlg-ov / dlg-card in
 * index.html). The old one was a hardcoded WHITE card: in the dark
 * theme the page's input style painted the code input near-BLACK —
 * a black input box on a white card. Now it looks like every other
 * card in both themes. ── */
function teacherCodeDialog(after) {
  if ($('tcOv')) return;
  const ov = document.createElement('div');
  ov.id = 'tcOv';
  ov.className = 'dlg-ov';
  const card = document.createElement('div');
  card.className = 'dlg-card';
  card.innerHTML =
    '<div class="dlg-title"><svg class="ic"><use href="#i-key"/></svg>' + escapeHtml(t('tcTitle')) + '</div>' +
    '<div class="dlg-note">' + escapeHtml(t('tcNote')) + '</div>' +
    '<input id="tcInput" type="text" autocomplete="off" spellcheck="false" dir="ltr" placeholder="' + escapeHtml(t('tcPh')) + '">' +
    /* v1.8.0: the phone number is asked HERE, with the code — the school
       keeps it to call the teacher; saving is optional but recommended */
    '<label class="dlg-note" for="tcPhone" style="margin-top:10px;display:flex;align-items:center;gap:6px"><svg class="ic"><use href="#i-call"/></svg>' + escapeHtml(t('phLbl')) + '</label>' +
    '<input id="tcPhone" type="tel" inputmode="tel" autocomplete="tel" spellcheck="false" dir="ltr" placeholder="' + escapeHtml(t('phPh')) + '" value="' + escapeHtml(phoneGet()) + '">' +
    '<div class="dlg-note" style="margin-top:4px">' + escapeHtml(t('phNote')) + '</div>' +
    '<div id="tcStat" class="dlg-stat"></div>' +
    '<div class="dlg-actions">' +
    '<button id="tcSave" class="btn2 primary" type="button" style="flex:1">' + escapeHtml(t('tcSave')) + '</button>' +
    '<button id="tcCancel" class="btn2" type="button">' + escapeHtml(t('tcCancel')) + '</button>' +
    '</div>';
  ov.appendChild(card);
  document.body.appendChild(ov);
  const inp = $('tcInput'), phIn = $('tcPhone'), stat = $('tcStat'), save = $('tcSave');
  const close = () => { try { ov.remove(); } catch (e) {} };
  const showStat = (txt, kind) => {
    stat.style.display = 'block';
    stat.style.color = kind === 'ok' ? 'var(--gn)' : kind === 'er' ? 'var(--rd)' : 'var(--t1)';
    stat.textContent = txt;
  };
  const grabPhone = () => {
    const p = String(phIn.value || '').trim();
    if (!p) return '';                                  /* empty = skip */
    if (!phoneValid(p)) return null;                    /* filled but bad */
    return p.replace(/[\s\-().]/g, '');
  };
  const done = async () => {
    const v = String(inp.value || '').trim();
    if (!v) { showStat(t('tcEmpty'), 'er'); return; }
    const ph = grabPhone();
    if (ph === null) { showStat(t('phBad'), 'er'); try { phIn.focus(); } catch (eP) {} return; }
    save.disabled = true; inp.disabled = true; phIn.disabled = true;
    showStat(t('tcChecking'), '');
    const r = await notifVerifyCode(v);
    inp.disabled = false; phIn.disabled = false; save.disabled = false;
    if (r && r.ok && r.verified) {
      notifSaveCode(r.id || v, r.name || '', true);
      if (ph) {                                   /* local first — never blocks */
        phoneSet(ph);
        phoneSyncServer('code dialog');
        phoneTagOneSignal();
      }
      try { notifIdStatShow('ok'); } catch (e2) {}
      showStat(t('tcOk', { n: r.name || v }) + (ph ? ' · ' + t('phSaved') : ''), 'ok');
      try { specialRefresh(); } catch (eSp) {}      /* v1.9.0: is this code a SPECIAL teacher? */
      setTimeout(() => { close(); if (typeof after === 'function') after(); }, 650);
      return;
    }
    if (r && r.offline) {
      /* no internet: keep the code (unverified) — it will be checked on
         the next open by notifVerifySaved() */
      notifSaveCode(v, '', false);
      if (ph) { phoneSet(ph); try { localStorage.setItem(LS_TEACHER_PHONE_DIRTY, '1'); } catch (eD) {} }
      showStat(t('tcOffline'), '');
      setTimeout(() => { close(); if (typeof after === 'function') after(); }, 1200);
      return;
    }
    showStat(r && r.oldBackend ? t('tcOldBackend') : t('tcBad'), 'er');
  };
  save.addEventListener('click', done);
  inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); try { phIn.focus(); } catch (eF) {} } });
  phIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); done(); } });
  $('tcCancel').addEventListener('click', close);
  ov.addEventListener('click', (e2) => { if (e2.target === ov) close(); });
  setTimeout(() => { try { inp.focus(); } catch (e) {} }, 150);
}
/* v1.3: quiet check for phones that saved a code while offline (or that
 * upgraded from v1.2 with an unverified ID): once the server confirms it,
 * the real name is stored and every row/tag/link refreshes itself. */
async function notifVerifySaved() {
  try {
    const id = notifTeacherId();
    if (!id) return;
    let ver = false;
    try { ver = localStorage.getItem(LS_TEACHER_VER) === '1'; } catch (e0) {}
    if (ver) return;
    const r = await notifVerifyCode(id);
    if (r && r.ok && r.verified) {
      notifSaveCode(r.id || id, r.name || '', true);
      appLog('info', 'notify: teacher code verified (' + (r.name || id) + ')');
      try { notifHeartbeat(); } catch (e1b) {}
      try { specialRefresh(); } catch (eSpV) {}    /* v1.9.0: refresh special classes too */
    }
  } catch (e) { /* quiet — never disturb app open */ }
}
/* ── v1.4: THE HEARTBEAT — every app open pings the week engine.
 * Fire-and-forget: the first login of a week (or the first login after
 * any timetable change) makes the backend schedule that week for ALL
 * subscribed teachers; when everything is already set the backend just
 * tops-up THIS teacher. Costs the app nothing — never awaited. ── */
async function notifHeartbeat() {
  const id = notifTeacherId();
  if (!id || !notifSecure()) return;
  try { notifyGet('action=heartbeat&id=' + encodeURIComponent(id)).catch(() => {}); } catch (e) {}
}
async function notifSyncIdentity() {
  try {
    if (!window.OneSignal || !window.OneSignal.User) return;
    const id = notifTeacherId();
    const nm = normPersonName(sanitizePrinterName($('printerName').value || ''));
    /* v1.2.1: the external_id is ONLY the portal login ID — the name is
     * never an identity any more (it stays a display tag). If no ID is
     * saved yet we leave the alias alone: the backend binds external_id
     * = slug(ID) server-side from the sheet / portal login, and every
     * reminder ALSO matches by the server-set tags (tid / name) as a
     * fallback, so old phones keep working while the ID is missing. */
    if (id && window.OneSignal.login) {
      const cur = notifSlug(id);
      let prev = '';
      try { prev = localStorage.getItem(LS_NOTIF_LOGIN) || ''; } catch (e0) {}
      if (prev !== cur) {
        await window.OneSignal.login(cur);
        try { localStorage.setItem(LS_NOTIF_LOGIN, cur); } catch (e1) {}
      }
    }
    window.OneSignal.User.addTag('role', 'teacher');
    if (id) window.OneSignal.User.addTag('tid', id);
    if (nm) window.OneSignal.User.addTag('name', nm);
  } catch (e) { /* best effort */ }
}

/* ── registration: writes the teacher into the NotifyUsers sheet on the
 *    Apps Script side (name / role / grade / class / OneSignal ID / last
 *    seen). Called when notifications are enabled and silently on every
 *    app open — the admin can then group-send by grade or class. ── */
function notifCurrentName() {
  /* v1.3: the server-verified name (from the Teacher sheet) wins — it is
   * stored when the teacher code is checked, so the notification name is
   * never something a phone made up. The printer-name field is only the
   * fallback. */
  const v = notifVerifiedName();
  if (v) return v;
  return normPersonName(sanitizePrinterName($('printerName').value || ''));
}
async function notifRegister() {
  let osid = '';
  try { if (window.OneSignal && window.OneSignal.User) osid = String(window.OneSignal.User.onesignalId || ''); } catch (e0) {}
  if (!osid && window.OneSignal && window.OneSignal.User) {
    /* the user id appears right after init — give it a moment so the
       NotifyUsers sheet never keeps an empty OneSignalID column */
    for (let i = 0; i < 10 && !osid; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try { osid = String(window.OneSignal.User.onesignalId || ''); } catch (e1) {}
    }
  }
  const r = await notifyPost({
    action: 'register',
    id: notifTeacherId(),
    name: notifCurrentName(),
    role: 'teacher',
    oneSignalId: osid
  });
  try { if (r && r.ok && osid) localStorage.setItem(LS_NOTIF_OSID, osid); } catch (e2) {}
  return r;
}
async function notifRegisterSilent() {
  /* fire-and-forget; at most once per 30 minutes per phone — EXCEPT when
   * the OneSignal user id changed (subscription repaired / rotated): then
   * the sheet row is refreshed immediately so the backend always sends to
   * the right OneSignal object. */
  try {
    let on = false;
    try { on = localStorage.getItem(LS_NOTIF_ON) === '1'; } catch (e0) {}
    let liveOptedIn = false;
    try { liveOptedIn = !!(window.OneSignal && window.OneSignal.User && window.OneSignal.User.pushSubscription && window.OneSignal.User.pushSubscription.optedIn); } catch (e1) {}
    if (!on && !liveOptedIn) return;
    const ident = notifIdentity();
    if (!ident) return;
    let osid = '';
    try { osid = String((window.OneSignal && window.OneSignal.User && window.OneSignal.User.onesignalId) || ''); } catch (e2) {}
    let lastOsid = '';
    try { lastOsid = localStorage.getItem(LS_NOTIF_OSID) || ''; } catch (e3) {}
    const changed = !!osid && osid !== lastOsid;
    let last = 0;
    try { last = Number(localStorage.getItem(LS_NOTIF_REG) || 0); } catch (e4) {}
    if (!changed && Date.now() - last < 30 * 60 * 1000) return;
    try { localStorage.setItem(LS_NOTIF_REG, String(Date.now())); } catch (e5) {}
    const r = await notifRegister();
    if (r && r.ok) appLog('info', 'notify: registered on sheet (' + (r.registered || 'ok') + ')' + (changed ? ' — OneSignal id updated' : ''));
  } catch (e) { /* never disturb the user for this */ }
}
/* v1.5 — notification STATUS CARD: one colored state (green ON / amber
 * repair / red blocked / grey off) with a short title and a clear hint,
 * instead of the old single line of text. */
/* v1.6.0 — THE TRUTH about notifications.
 * The old status trusted one localStorage flag. If that flag said "0" while
 * the browser really was subscribed (cleared flag, interrupted enable, an
 * old install) Settings showed "OFF" forever. Now the state is READ from the
 * browser itself: permission + the real push subscription + OneSignal. */
let notifLive = { checked: false, active: false, perm: 'unsupported', browserSub: false, osOpted: false, disabledByUser: false };
async function notifRealState() {
  const s = { checked: true, secure: notifSecure(), perm: 'unsupported', sw: false, browserSub: false, endpoint: '',
              osLoaded: false, osOpted: false, osSubId: '', osId: '', disabledByUser: false, active: false };
  try { s.perm = window.Notification ? Notification.permission : 'unsupported'; } catch (e) {}
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    s.sw = !!reg;
    if (reg && reg.pushManager) {
      const sub = await reg.pushManager.getSubscription();
      if (sub) { s.browserSub = true; try { s.endpoint = new URL(sub.endpoint).host; } catch (e1) {} }
    }
  } catch (e2) {}
  try {
    const OS = window.OneSignal;
    if (OS && OS.User) {
      s.osLoaded = true;
      const ps = OS.User.pushSubscription;
      s.osOpted = !!(ps && ps.optedIn);
      s.osSubId = (ps && ps.id) || '';
      s.osId = String(OS.User.onesignalId || '');
    }
  } catch (e3) {}
  try { s.disabledByUser = localStorage.getItem(LS_NOTIF_DIS) === '1'; } catch (e4) {}
  s.active = s.perm === 'granted' && (s.browserSub || s.osOpted) && !s.disabledByUser;
  return s;
}
function notifIsOn() {
  let perm = 'unsupported', flag = false, dis = false;
  try { perm = window.Notification ? Notification.permission : 'unsupported'; } catch (e) {}
  try { flag = localStorage.getItem(LS_NOTIF_ON) === '1'; } catch (e1) {}
  try { dis = localStorage.getItem(LS_NOTIF_DIS) === '1'; } catch (e2) {}
  if (perm !== 'granted' || dis) return false;
  return flag || !!notifLive.active;
}
async function notifRefreshLive() {
  try {
    const wasOn = notifIsOn();
    notifLive = await notifRealState();
    if (notifLive.active) {
      try {
        if (localStorage.getItem(LS_NOTIF_ON) !== '1') {
          localStorage.setItem(LS_NOTIF_ON, '1');
          appLog('info', 'notify: an active push subscription was found — app switch corrected to ON');
        }
      } catch (e) {}
    }
    renderNotifStatus();
    if (!wasOn && notifIsOn()) { try { ttScheduleLocalReminders(); } catch (e2) {} }
  } catch (e) {}
}
function renderNotifStatus() {
  let perm = 'unsupported', flag = false;
  try { perm = window.Notification ? Notification.permission : 'unsupported'; } catch (e) {}
  try { flag = localStorage.getItem(LS_NOTIF_ON) === '1'; } catch (e1) {}
  const on = notifIsOn();
  /* "stale" = we believed it was on, but the browser really has no subscription */
  const stale = flag && perm === 'granted' && notifLive.checked && !notifLive.active &&
                !notifLive.disabledByUser && !notifLive.browserSub && !notifLive.osOpted;
  let key = 'notifStatusOff';
  if (!notifSecure()) key = 'notifStatusHttp';
  else if (perm === 'denied') key = 'notifStatusBlocked';
  else if (stale) key = 'notifStatusStale';
  else if (on) key = 'notifStatusOn';
  const map = {
    notifStatusOn:      { cls: 'ok',   state: 'notifStateOn' },
    notifStatusStale:   { cls: 'warn', state: 'notifStateStale' },
    notifStatusBlocked: { cls: 'err',  state: 'notifStateBlocked' },
    notifStatusHttp:    { cls: 'warn', state: 'notifStateHttp' },
    notifStatusOff:     { cls: 'idle', state: 'notifStateOff' }
  };
  const st = map[key];
  /* v1.6.0: the status card is shown ONLY when something needs attention —
   * when everything works there is nothing to look at (it used to sit there
   * permanently, often wrongly saying "off"). Never on the home screen. */
  const box = $('notifStatus');
  if (box) {
    if (key === 'notifStatusOn') { box.innerHTML = ''; box.style.display = 'none'; }
    else {
      box.innerHTML =
        '<div class="nstat ' + st.cls + '">' +
          '<span class="nstat-dot"></span>' +
          '<div style="min-width:0">' +
            '<div class="nstat-t">' + escapeHtml(t(st.state)) + '</div>' +
            '<div class="nstat-h">' + escapeHtml(t(key)) + '</div>' +
          '</div>' +
        '</div>';
      box.style.display = 'block';
    }
  }
  const showEn = (!on || stale) && notifSecure();
  const bEn = $('notifEnable'), bDis = $('notifDisable');
  if (bEn) bEn.style.display = showEn ? '' : 'none';
  if (bDis) bDis.style.display = (on && !stale) ? '' : 'none';
  try { ttRenderRemindLine(); } catch (eR1) {}
}
async function notifEnable() {
  /* v1.5.3: iPhone / iPad — a normal Safari tab can never receive push
   * (iOS only allows notifications inside an installed Home-Screen web
   * app, iOS 16.4+). Instead of running a flow that silently "does
   * nothing", show the exact install steps right away. */
  if (detectIOS() && !isStandaloneLike()) { iosInstallDialog(); return; }
  /* v1.3: no teacher code on this phone yet → ask for it ONCE; the rest
   * of the enable flow continues by itself right after it is saved. */
  if (!notifTeacherId()) { teacherCodeDialog(() => notifEnable()); return; }
  try { localStorage.removeItem(LS_NOTIF_DIS); } catch (eD0) {}   /* the person wants it ON again */
  const btn = $('notifEnable');
  const lbl = $('notifEnableLbl');
  try { if (btn) btn.disabled = true; } catch (eB0) {}
  /* v1.5.3: visible progress — the buttons say what is happening instead
   * of looking dead while OneSignal loads on a slow connection */
  try {
    if (lbl) { lbl.dataset.orig = lbl.textContent; lbl.textContent = t('notifEnabling'); }
  } catch (eL0) {}
  try {
    /* v1.5.3: 15 s timeout with a human answer — before this, a blocked
     * CDN left the button spinning forever with zero feedback */
    const OS = await Promise.race([
      loadOneSignal(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('ONESIGNAL_TIMEOUT')), 15000))
    ]);
    if (OS.Notifications && OS.Notifications.permission === false) {
      if (window.Notification && Notification.permission === 'denied') {
        throw new Error('BLOCKED_IN_BROWSER');
      }
      const ok = await OS.Notifications.requestPermission();
      if (!ok) {
        if (window.Notification && Notification.permission === 'denied') {
          throw new Error('BLOCKED_IN_BROWSER');
        }
        throw new Error('permission denied');
      }
    }
    const opted = await notifFinishEnable();
    toast(opted ? t('notifOnToast') : t('notifWaitToast'), opted ? 'ok' : 'warn');
    /* v1.5.1: arm the offline phone reminders right away */
    try { ttScheduleLocalReminders(); } catch (eL1) {}
  } catch (e) {
    const m = e && e.message ? e.message : String(e || '');
    if (m === 'BLOCKED_IN_BROWSER') { toast(t('notifBlockedHow'), 'er'); notifBlockedDialog(); }
    else if (m === 'ONESIGNAL_TIMEOUT') toast(t('notifOsTimeout'), 'er');
    else toast(t('notifFail') + ' — ' + m, 'er');
    renderNotifStatus();
  }
  try { if (btn) btn.disabled = false; } catch (eB9) {}
  /* v1.5.3: restore the button label whatever happened */
  try { if (lbl) lbl.textContent = lbl.dataset.orig || t('notifEnableLbl'); } catch (eL9) {}
}
async function notifDisable() {
  try {
    if (window.OneSignal && window.OneSignal.User && window.OneSignal.User.pushSubscription) {
      await window.OneSignal.User.pushSubscription.optOut();
    }
  } catch (e) { /* still flip the local flag */ }
  try { localStorage.setItem(LS_NOTIF_ON, '0'); } catch (e) {}
  try { localStorage.setItem(LS_NOTIF_DIS, '1'); } catch (e7) {}
  appLog('info', 'notify: turned OFF by the person');
  await notifRefreshLive();
  toast(t('notifOffToast'), 'ok');
  /* v1.5.1: disarm the phone reminders too */
  try { ttScheduleLocalReminders(); } catch (eL2) {}
}

/* ── v1.2: shared finish-enable flow (used by the Enable button AND the
 *    automatic prompt on app open) ── */
async function notifFinishEnable() {
  const OS = window.OneSignal;
  await notifSyncIdentity();
  const sub = OS.User.pushSubscription;
  try { if (sub && !sub.optedIn) sub.optIn(); } catch (eOp) {}
  let opted = !!(sub && sub.optedIn), subId = (sub && sub.id) || '';
  for (let i = 0; i < 12 && (!opted || !subId); i++) {
    await new Promise((r) => setTimeout(r, 500));
    try { opted = !!(sub && sub.optedIn); subId = (sub && sub.id) || ''; } catch (eP) {}
  }
  try { localStorage.setItem(LS_NOTIF_ON, opted ? '1' : '0'); } catch (e) {}
  if (opted) { try { localStorage.removeItem(LS_NOTIF_DIS); } catch (eDs) {} }
  if (opted) {
    /* register this teacher on the NotifyUsers sheet (name + OneSignal ID) */
    try {
      const rr = await notifRegister();
      try { localStorage.setItem(LS_NOTIF_REG, String(Date.now())); } catch (e2) {}
      if (rr && rr.ok) appLog('info', 'notify: registered on sheet');
      try { notifHeartbeat(); } catch (e2b) {}    /* v1.4: kick the week engine */
    } catch (e3) { /* best effort */ }
    try { notifMyClassesLoad(true); } catch (e4) {}
    notifWatchSubscription();
  }
  await notifRefreshLive();
  return opted;
}

/* v1.2.1 — re-register whenever OneSignal rotates the subscription id */
let notifWatched = false;
function notifWatchSubscription() {
  if (notifWatched || !window.OneSignal || !window.OneSignal.User || !window.OneSignal.User.pushSubscription) return;
  try {
    window.OneSignal.User.pushSubscription.addEventListener('change', () => {
      try {
        const cur = window.OneSignal.User.pushSubscription;
        if (cur && cur.optedIn && cur.id) notifRegister();
      } catch (e) {}
    });
    notifWatched = true;
  } catch (e) { /* older SDK build without the listener */ }
}

/* v1.2.1 — THE "Push subscription MISSING" killer.
 * Runs on EVERY app open, even when the app flag says ON. If the browser
 * lost its web-push subscription (cleared site data, iOS re-install of
 * the PWA, subscription rotation), permission is still granted, so we
 * opt-in again SILENTLY (no prompt), wait for the subscription id, and
 * re-register. OneSignal then always has a live subscription to deliver
 * to — the sheet and the alias never go stale. */
let notifHealBusy = false;
async function notifHealthCheck() {
  if (notifHealBusy || !notifSecure()) return;
  if (!(window.Notification && Notification.permission === 'granted')) return;
  notifHealBusy = true;
  try {
    try { if (localStorage.getItem(LS_NOTIF_DIS) === '1') { notifHealBusy = false; notifRefreshLive(); return; } } catch (eD) {}
    const OS = await loadOneSignal();
    await notifSyncIdentity();
    const sub = OS.User && OS.User.pushSubscription;
    let opted = !!(sub && sub.optedIn), subId = (sub && sub.id) || '';
    if (!opted || !subId) {
      try { if (sub && !sub.optedIn) sub.optIn(); } catch (e0) {}
      for (let i = 0; i < 16 && (!opted || !subId); i++) {
        await new Promise((r) => setTimeout(r, 500));
        try {
          opted = !!(OS.User.pushSubscription && OS.User.pushSubscription.optedIn);
          subId = (OS.User.pushSubscription && OS.User.pushSubscription.id) || '';
        } catch (e1) {}
      }
      if (opted && subId) appLog('info', 'notify: lost subscription repaired on open');
    }
    try {
      const prev = localStorage.getItem(LS_NOTIF_ON);
      localStorage.setItem(LS_NOTIF_ON, opted ? '1' : (prev || '0'));
    } catch (e2) {}
    if (opted) {
      notifRegisterSilent();          /* throttled, or instant if the id changed */
      try { notifMyClassesLoad(); } catch (e3) {}
    }
    await notifRefreshLive();
  } catch (e4) { /* quiet — the Settings card still offers Enable */ }
  finally { notifHealBusy = false; }
}
/* ── v1.2: ask for the notification permission automatically on app open.
 *    permission 'default' → the browser prompt shows by itself.
 *    permission 'granted' → finish the opt-in silently (old installs that
 *                           never got a subscription).
 *    permission 'denied'  → browsers NEVER re-show the native prompt after
 *                           a refusal, so show our own instructions dialog. ── */
let notifAutoBusy = false;
async function notifAutoPrompt() {
  if (notifAutoBusy || !notifSecure()) return;
  try { if (localStorage.getItem(LS_NOTIF_ON) === '1') return; } catch (e) { return; }
  try { if (localStorage.getItem(LS_NOTIF_DIS) === '1') return; } catch (e9) {}
  let perm = 'unsupported';
  try { perm = window.Notification ? Notification.permission : 'unsupported'; } catch (e0) { return; }
  if (perm === 'unsupported') return;
  notifAutoBusy = true;
  try {
    if (perm === 'denied') { notifBlockedDialogOnce(); return; }
    if (perm === 'granted') {
      const opted = await notifFinishEnable();
      if (opted) appLog('info', 'notify: auto-subscribed on open');
      return;
    }
    const OS = await loadOneSignal();
    if (OS.Notifications && OS.Notifications.permission === false) {
      const ok = await OS.Notifications.requestPermission();
      if (ok) {
        const opted = await notifFinishEnable();
        toast(opted ? t('notifOnToast') : t('notifWaitToast'), opted ? 'ok' : 'warn');
      } else {
        renderNotifStatus();
        if (window.Notification && Notification.permission === 'denied') notifBlockedDialogOnce();
      }
    }
  } catch (e) { /* quiet — the Settings card still offers Enable */ }
  finally { notifAutoBusy = false; }
}
/* ── v1.2: in-app dialog with the un-block steps. Shows again on every
 *    open while notifications are denied (the browser cannot re-ask). ── */
function notifBlockedDialogOnce() {
  /* the browser can never re-ask, so this dialog used to pop up on EVERY app
   * open while blocked — now at most once per 24 hours */
  let last = 0;
  try { last = Number(localStorage.getItem('rls_blk_shown_v1') || 0); } catch (e) {}
  if (Date.now() - last < 24 * 3600000) return;
  try { localStorage.setItem('rls_blk_shown_v1', String(Date.now())); } catch (e2) {}
  notifBlockedDialog();
}
function notifBlockedDialog() {
  if ($('notifBlockedOv')) return;
  const ov = document.createElement('div');
  ov.id = 'notifBlockedOv';
  ov.className = 'dlg-ov';
  const card = document.createElement('div');
  card.className = 'dlg-card';
  card.innerHTML =
    '<div class="dlg-title"><svg class="ic"><use href="#i-bell"/></svg>' + escapeHtml(t('notifBlkTitle')) + '</div>' +
    '<div class="dlg-body" style="margin-top:8px">' + escapeHtml(t('notifBlockedHow')) + '</div>' +
    '<button id="notifBlkOk" class="btn2 primary" type="button" style="margin-top:12px;width:100%">' + escapeHtml(t('dlgOk')) + '</button>';
  ov.appendChild(card);
  document.body.appendChild(ov);
  $('notifBlkOk').addEventListener('click', () => ov.remove());
  ov.addEventListener('click', (e2) => { if (e2.target === ov) ov.remove(); });
}
/* ── v1.5.3: iPhone / iPad INSTALL dialog — iOS has NO "Install app"
 * button and never fires the PWA prompt; the only way in is Safari's
 * "Add to Home Screen". Shown from: the Enable button on iOS Safari
 * tabs, the capability line in the offline-reminder test, and the
 * "Install on iPhone" pill on the home screen. ── */
function iosInstallDialog() {
  if ($('iosInstallOv')) return;
  const ov = document.createElement('div');
  ov.id = 'iosInstallOv';
  ov.className = 'dlg-ov';
  const card = document.createElement('div');
  card.className = 'dlg-card';
  const step = (n, s) => '<li><span class="ios-n">' + n + '</span><span>' + s + '</span></li>';
  card.innerHTML =
    '<div class="dlg-title">' + ico('download') + ' ' + escapeHtml(t('iosInstTitle')) + '</div>' +
    '<div class="dlg-body" style="margin-top:8px">' + escapeHtml(t('iosInstWhy')) + '</div>' +
    '<ol class="ios-steps">' +
      step(1, escapeHtml(t('iosInstS1'))) +
      step(2, escapeHtml(t('iosInstS2'))) +
      step(3, escapeHtml(t('iosInstS3'))) +
      step(4, escapeHtml(t('iosInstS4'))) +
      step(5, escapeHtml(t('iosInstS5'))) +
    '</ol>' +
    '<button id="iosInstOk" class="btn2 primary" type="button" style="margin-top:12px;width:100%">' + escapeHtml(t('dlgOk')) + '</button>';
  ov.appendChild(card);
  document.body.appendChild(ov);
  $('iosInstOk').addEventListener('click', () => ov.remove());
  ov.addEventListener('click', (e2) => { if (e2.target === ov) ov.remove(); });
}
/* ── v1.2: my classes — the teacher's weekly timetable from the school,
 *    matched by the PORTAL LOGIN ID (name fallback only) ── */
/* v1.4.1: shared pieces used by BOTH the Settings card and the home-screen
 * modal — one renderer, one fetch.
 * v1.4.2 — 12-hour clock everywhere: "07:30" → "7:30 ص" (Arabic UI) or
 * "7:30 AM" (English UI) — matches the push texts the backend now sends. */
function fmtTime12(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim());
  if (!m) return String(v || '');
  const h = Number(m[1]);
  const h12 = h % 12 || 12;
  return h12 + ':' + m[2] + ' ' + (h >= 12 ? (LANG === 'ar' ? 'م' : 'PM') : (LANG === 'ar' ? 'ص' : 'AM'));
}
const TT_DAY_NAMES = {
  ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
};
/* ── v1.5 — CLEAR TIMETABLE + LOCAL SAVE ─────────────────────────────
 * The old renderer was a 3-column grid of 10.5px chips — unreadable.
 * The new one is a set of day CARDS with:
 *   • the real calendar date of the current week next to each day name
 *   • one BIG row per class: 13.5px time · bold subject · class chip
 *   • TODAY first, its current class marked NOW, its next class NEXT
 *   • a saved-copy line: the whole timetable is kept in localStorage, so
 *     the app shows it INSTANTLY on every open — even offline — until a
 *     fresh fetch from the school succeeds and replaces it.
 * Both the Settings card and the home-screen modal render from the same
 * function and the same cache, so they always agree. */
const LS_TT_CACHE = 'rls_pwa_ttcache_v1';
function ttCacheGet() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_TT_CACHE) || 'null');
    if (v && Array.isArray(v.days) && v.days.length) return v;
  } catch (e) {}
  return null;
}
function ttCacheSet(id, days) {
  /* v1.8.0: the fingerprint rides IN the cache, and the moment the school's
   * timetable differs from the one the calendar alarms were built from, the
   * teacher is told ONCE — banner + toast — with a one-tap update file. */
  const fp = ttFingerprint(days, id);
  try { localStorage.setItem(LS_TT_CACHE, JSON.stringify({ ts: Date.now(), id: String(id || ''), fp: fp, days: days })); } catch (e) {}
  try {
    const st = icsStateGet();
    if (st && st.fp && st.uids && st.uids.length &&
        (String(st.fp) !== fp || String(st.id || '') !== String(id || ''))) {
      let key = 'rls_pwa_toastchg_';
      let seen = '';
      try { seen = localStorage.getItem(key + st.fp) || ''; } catch (e1) {}
      if (seen !== fp) {
        try { localStorage.setItem(key + st.fp, fp); } catch (e2) {}
        setTimeout(() => { try { toast(t('calToastChanged'), 'info'); } catch (e3) {} }, 1200);
      }
    }
  } catch (e) {}
  try { renderCalUpdBanner(); } catch (e3b) {}
}
function ttCacheClearIfTeacher(id) {
  try {
    const v = ttCacheGet();
    if (v && v.id && String(v.id) !== String(id || '')) localStorage.removeItem(LS_TT_CACHE);
  } catch (e) {}
}
/* ── v1.5.1 — PHONE-SIDE OFFLINE CLASS REMINDERS ─────────────────────
 * A web/PWA has NO alarm API, so this does the best the platform can:
 *   • Notification Triggers supported (showTrigger, Chrome desktop):
 *     reminders are handed to the service worker with an exact
 *     timestamp — they fire even when every app tab is closed and with
 *     no internet (as long as the browser itself is running).
 *   • Everywhere else (Android Chrome, iPhone): in-page timers — they
 *     fire while the app is open on the phone, even completely offline.
 * Everything is built from the timetable SAVED ON THIS PHONE
 * (localStorage) — no network involved. The school server still sends
 * its own pushes when the phone is online; these phone reminders are
 * the OFFLINE backup. Re-armed on: app open, app foreground, timetable
 * refresh, notifications enabled/disabled. */
const LS_TT_REM = 'rls_pwa_ttreminders_v1';
let ttRemindTimers = [];

function ttTriggersSupported() {
  try {
    return ('showTrigger' in ServiceWorkerRegistration.prototype) &&
           (typeof window.TimestampTrigger === 'function');
  } catch (e) { return false; }
}
function ttRemSave(list) {
  try { localStorage.setItem(LS_TT_REM, JSON.stringify({ ts: Date.now(), list: list })); } catch (e) {}
}
function ttRemGet() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_TT_REM) || 'null');
    if (v && Array.isArray(v.list)) return v;
  } catch (e) {}
  return null;
}
/* the upcoming classes, built ONLY from the saved timetable (offline) —
 * v1.8.0: every class carries the SCHOOL'S alert rule (default reminder
 * minutes; a class right after a break uses that break's early minutes,
 * e.g. prayer break → 10 min before), the teacher's name and phone
 * number, and the break note when there is one. */
const TT_GRACE = 20 * 60000;   /* a reminder up to 20 min late is still worth showing */
function ttBreakShort(a) {
  if (!a || !a.afterBreak) return '';
  const bits = [t('breakBefore')];
  if (Number(a.breakEarlyMin) > 0) bits.push(t('comeEarly', { n: String(a.breakEarlyMin) }));
  return bits.join(' — ');
}
function ttBuildReminders() {
  const cache = ttCacheGet();
  /* v2.0.0: a SPECIAL teacher may have no own timetable at all — their
   * duty classes must still remind. An empty cache no longer stops the
   * build; only "no own days AND no duty classes" does. */
  const ownDays = (cache && Array.isArray(cache.days)) ? cache.days : [];
  if (!ownDays.length && !specialDutyList().length) return [];
  const now = Date.now();
  const base = new Date(); base.setHours(0, 0, 0, 0);
  const list = [];
  /* v1.9.0: own reminders carry NO phone any more — the teacher's own
   * number in their own reminders made no sense. A phone (with Call /
   * Copy buttons) rides ONLY on special-teacher duty reminders, and it
   * is the CLASS teacher's number. Same class+time the teacher teaches
   * is enriched, never doubled. */
  const ownKey = {};
  const push = (dayNum, s, matched, contact, contactPhone, ctx) => {
    const tm = /^(\d{1,2}):(\d{2})$/.exec(String(s.time || ''));
    if (!tm) return;
    dayNum = Number(dayNum);
    if (isNaN(dayNum)) return;
    const shift = calShiftFor(matched, ctx);
    const shiftMin = shift * 60000;
    const brk = ttBreakShort(matched) || (matched && matched.postBreakNote ? String(matched.postBreakNote) : '');
    const off0 = (dayNum - base.getDay() + 7) % 7;
    [0, 7, 14].forEach((extra) => {
      const cls = new Date(base.getFullYear(), base.getMonth(), base.getDate() + off0 + extra,
                           Number(tm[1]), Number(tm[2]), 0, 0);
      const ts = cls.getTime() - shiftMin;
      if (ts < now - TT_GRACE) return;
      list.push({
        ts: ts,
        time: s.time,
        subject: (LANG === 'ar') ? (s.subjectAr || s.subject || '') : (s.subject || s.subjectAr || ''),
        cls: s['class'] || s.cls || '',
        name: contact || '',
        phone: contactPhone || '',
        brk: brk || '',
        shift: shift
      });
    });
  };
  ownDays.forEach((d) => {
    const dayNum = Number(d.dayNum);
    if (isNaN(dayNum)) return;
    const sess = (d.sessions || []).slice().sort((a,b)=>_ttMin(a.time)-_ttMin(b.time));
    sess.forEach((s, idx) => {
      const matched = calMatchForSession(s, dayNum);
      const next = sess[idx + 1];
      const nextMatched = next ? calMatchForSession(next, dayNum) : null;
      const beforeBreak = !!(nextMatched && nextMatched.afterBreak);
      const ctx = { beforeBreak: beforeBreak };
      ownKey[dayNum + '|' + String(s.time) + '|' + String(s['class'] || '')] = true;
      push(dayNum, s, matched, '', '', ctx);
    });
  });
  /* special teachers: one reminder per duty class */
  const duty = specialDutyList();
  const dutyByDay = {};
  duty.forEach((s)=>{ const k=Number(s.dayNum); (dutyByDay[k]=dutyByDay[k]||[]).push(s); });
  Object.keys(dutyByDay).forEach(k=>dutyByDay[k].sort((a,b)=>_ttMin(a.time)-_ttMin(b.time)));
  duty.forEach((s) => {
    if (ownKey[s.dayNum + '|' + s.time + '|' + s.cls]) {
      list.forEach((r) => {
        if (r.time === s.time && r.cls === s.cls && !r.phone) {
          if (s.teacherName) r.name = s.teacherName;
          if (s.phone) r.phone = s.phone;
        }
      });
      return;
    }
    const arr = dutyByDay[Number(s.dayNum)] || [];
    const idx = arr.findIndex(x => x.time===s.time && x.cls===s.cls && x.subject===s.subject);
    const next = idx >= 0 ? arr[idx+1] : null;
    const beforeBreak = !!(next && next.afterBreak);
    push(s.dayNum, s, { afterBreak: s.afterBreak, breakEarlyMin: s.breakEarlyMin, postBreakNote: s.postBreakNote }, s.teacherName, s.phone, { beforeBreak });
  });
  return list.sort((a, b) => a.ts - b.ts).slice(0, 40);
}
function ttRemindBody(r) {
  const bits = [r.subject, r.cls, fmtTime12(r.time)];
  if (r.brk) bits.push(r.brk);
  if (r.name) bits.push((LANG === 'ar' ? 'المعلم: ' : 'Teacher: ') + r.name);
  if (r.phone) bits.push('📞 ' + r.phone);
  return bits.filter(Boolean).join(' · ');
}
/* v1.6.0 — THE TICK. Page timers (setTimeout) die when a phone throttles or
 * freezes the page, and then the reminder vanished. Now one 10-second tick
 * compares the SAVED list with the clock: whenever the page is awake it fires
 * anything due (and anything missed in the last 20 min, labelled), exactly
 * once — a "shown" ledger stops double fires and is shared with the worker. */
function ttRemTick() {
  if (!notifIsOn()) return;
  const rem = ttRemGet();
  if (!rem || !Array.isArray(rem.list) || !rem.list.length) return;
  const now = Date.now();
  const shown = ttRemShownGet();
  const due = rem.list.filter((r) => r && r.ts <= now && r.ts >= now - TT_GRACE && shown.indexOf(r.ts) === -1);
  if (!due.length) return;
  due.forEach((d) => { ttRemShownAdd(d.ts); swPost({ type: 'rem-shown', ts: d.ts }); });
  /* v1.8.0: EVERY class gets its OWN notification — a teacher responsible
   * for 3 classes gets 3 notifications, one per class, staggered ~1.2 s
   * apart so the phone shows them separately, never merged into one. */
  due.slice(0, 6).forEach((r, i) => {
    const late = now - r.ts > 90000;
    setTimeout(() => {
      try {
        remFireNow(t('remNotifTitle'), (late ? t('remMissedBody') + ' — ' : '') + ttRemindBody(r),
                   'rls-class-' + r.ts, { phone: r.phone || '' });
      } catch (eN) {}
      appLog('info', 'class reminder fired ' + (late ? 'LATE by ' + Math.round((now - r.ts) / 60000) + ' min' : 'on time') + ': ' + ttRemindBody(r));
    }, i * 1200);
  });
}
async function ttRegisterPeriodicSync() {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || !reg.periodicSync) return 'unsupported';
    let st = 'granted';
    try { const q = await navigator.permissions.query({ name: 'periodic-background-sync' }); st = q.state; } catch (e0) {}
    if (st !== 'granted') return st;
    await reg.periodicSync.register('rls-reminders', { minInterval: 15 * 60000 });
    return 'ok';
  } catch (e) { return 'error'; }
}
let ttPeriodicState = '';
async function ttScheduleLocalReminders() {
  ttRemindTimers.forEach((id) => { try { clearTimeout(id); } catch (eT) {} });
  ttRemindTimers = [];
  if (!notifIsOn() || !(window.Notification && Notification.permission === 'granted')) {
    ttRemSave([]);
    swPost({ type: 'rem-sync', list: [] });
    ttRenderRemindLine();
    return;
  }
  /* fire anything due BEFORE the list is rebuilt, so nothing is lost */
  ttRemTick();
  const items = ttBuildReminders();
  ttRemSave(items);
  const upcoming = items.filter((r) => r.ts > Date.now() + 5000);
  /* channel 1 — browser alarm (Notification Triggers, where it exists) */
  if (ttTriggersSupported()) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        try {
          const old = await reg.getNotifications({ includeTriggered: true });
          const now = Date.now();
          old.forEach((n) => {
            if (!n.tag || String(n.tag).indexOf('rls-class-') !== 0) return;
            const ts = Number(String(n.tag).slice(10));
            if (isNaN(ts)) { n.close(); return; }
            if (ts <= now + 30000 && now - ts <= 120000) return;
            n.close();
          });
        } catch (eC) {}
        upcoming.forEach((r) => {
          try {
            reg.showNotification(t('remNotifTitle'), {
              body: ttRemindBody(r),
              tag: 'rls-class-' + r.ts,
              icon: '/icon-192.png',
              showTrigger: new TimestampTrigger(r.ts)
            });
          } catch (eS) {}
        });
      }
    } catch (e1) {}
  }
  /* channel 2 — the service worker keeps its own copy and fires whatever is
   * due the moment it wakes (push, background sync, app open, notification tap) */
  swPost({
    type: 'rem-sync',
    list: upcoming.map((r) => ({ ts: r.ts, title: t('remNotifTitle'), body: ttRemindBody(r), late: t('remMissedBody'), phone: r.phone || '' }))
  });
  /* channel 3 — the page tick (ttRemTick, every 10 s while the app is alive) */
  /* channel 4 — periodic background sync where the OS grants it */
  if (!ttPeriodicState) {
    ttPeriodicState = 'pending';
    ttRegisterPeriodicSync().then((r) => { ttPeriodicState = r; appLog('info', 'background wake-ups (periodic sync): ' + r); });
  }
  ttRenderRemindLine();
}
setInterval(() => { try { ttRemTick(); } catch (eTk) {} }, 10000);
/* v1.5.2 — catch-up for reminders that fired while the app was closed */
const LS_REM_SHOWN = 'rls_pwa_remshown_v1';
function ttRemShownGet() {
  try { const v = JSON.parse(localStorage.getItem(LS_REM_SHOWN) || '[]'); return Array.isArray(v) ? v : []; }
  catch (e) { return []; }
}
function ttRemShownAdd(ts) {
  const a = ttRemShownGet();
  a.push(ts);
  try { localStorage.setItem(LS_REM_SHOWN, JSON.stringify(a.slice(-50))); } catch (e) {}
}
function ttCatchUp() { ttRemTick(); }   /* kept for older call sites — the tick does the work */
/* ── v1.8.0 — THE GUARANTEED OFFLINE ALARM, rebuilt on THE SCHOOL'S OWN RULES
 * A website cannot wake a phone at an exact minute (no alarm API), but the
 * calendar app can — no internet, no browser, no app open. The EASY MANUAL
 * WAY stays the default and the ONLY required step:
 *     one tap → one small .ics file → open it → ALL classes are in the
 *     calendar, repeating every week. No account, no approval, no GAS trip.
 * What changed under the hood — the file now follows the SCHOOL'S RULES
 * (the same engine the school's own ICS server uses):
 *   • the weekly repeat runs until the TERM end (semesterStartDate +
 *     semesterWeeks from the school settings) — not a fixed 26 weeks;
 *   • each class carries the school's alert rule: default reminder minutes,
 *     and a class right after a break (e.g. the prayer break) uses that
 *     break's early-minutes rule — "come 10 min early" becomes the alarm;
 *   • double periods get their real length; the break note goes into the
 *     event description;
 *   • stable UIDs (same format the school server uses) → re-importing
 *     after a timetable change UPDATES the same events, never duplicates;
 *   • "Remove all class alarms" exports a cancel-file that deletes them;
 *   • when the school changes the timetable the app says so and offers a
 *     one-file update (updates changed classes + deletes removed ones).
 * The rules arrive ONCE from the school server (calmeta) and are cached on
 * the phone — everything after that is built locally and works offline. */
const LS_CALMETA   = 'rls_pwa_calmeta_v1';
const LS_ICS_STATE = 'rls_pwa_icsstate_v1';
let calMetaLive = null;

function calMetaGet() {                       /* cache-first, offline-safe */
  if (calMetaLive) return calMetaLive;
  try {
    const v = JSON.parse(localStorage.getItem(LS_CALMETA) || 'null');
    if (v && v.ok && Array.isArray(v.sessions)) { calMetaLive = v; return v; }
  } catch (e) {}
  return null;
}
function calMetaCacheSet(m) {
  try { localStorage.setItem(LS_CALMETA, JSON.stringify(m)); } catch (e) {}
  calMetaLive = m || null;
}
/* best-effort fetch of the school rules — NEVER blocks, NEVER errors the UI.
 * Old backends (no calmeta action) simply keep the cached rules. */
async function calMetaRefresh() {
  const id = notifTeacherId();
  if (!id) return null;
  try {
    const r = await Promise.race([
      notifyGet('action=calmeta&id=' + encodeURIComponent(id)),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 9000))
    ]);
    if (r && r.ok && Array.isArray(r.sessions)) {
      r._ts = Date.now();
      calMetaCacheSet(r);
      appLog('info', 'school rules loaded: ' + r.sessions.length + ' sessions · reminder ' +
        (Number(r.reminderMinutes) || 0) + ' min' +
        (r.semesterStartDate ? ' · term from ' + r.semesterStartDate + ' · ' + (Number(r.semesterWeeks) || 16) + ' weeks' : '') +
        ' · breaks ' + (Array.isArray(r.breaks) ? r.breaks.length : 0));
      try { renderCalUpdBanner(); } catch (eB) {}
      return r;
    }
    if (r && r.error) appLog('info', 'school rules: server answered without data (' + String(r.error).slice(0, 80) + ') — keeping cached rules');
  } catch (e) { /* offline or old backend — cached rules keep working */ }
  return null;
}
/* ── v1.9.0 — SPECIAL TEACHERS (responsible for several classes) ──
 * The admin marks a teacher code as responsible for up to 3 classes
 * (backend sheet SpecialTeachers, action setspecial). That teacher's
 * phone then shows a “Special teacher — my classes” card: every class
 * with the class teacher's name + phone (tap = call, one tap = copy),
 * the class's sessions ride in the calendar file, and its reminders
 * fire per class at the class time with the contact phone attached —
 * so a late student costs one tap, not a search. A normal teacher gets
 * none of this; nobody's own number is ever shown in their reminders. */
const LS_SPECIAL = 'rls_pwa_special_v1';
let specialLive = null;
function specialGet() {                       /* cache-first, offline-safe */
  if (specialLive) return specialLive;
  try {
    const v = JSON.parse(localStorage.getItem(LS_SPECIAL) || 'null');
    if (v && v.ok) { specialLive = v; return v; }
  } catch (e) {}
  return null;
}
function specialCacheSet(sp) {
  try { localStorage.setItem(LS_SPECIAL, JSON.stringify(sp || { ok: true, special: false, id: notifTeacherId() })); } catch (e) {}
  specialLive = sp || null;
}
/* best-effort fetch — old backends (no myspecial) just keep “not special” */
async function specialRefresh() {
  const id = notifTeacherId();
  if (!id) return null;
  try {
    const r = await Promise.race([
      notifyGet('action=myspecial&id=' + encodeURIComponent(id)),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 9000))
    ]);
    if (r && r.ok) {
      r._ts = Date.now();
      specialCacheSet(r);
      appLog('info', 'special classes: ' + (r.special ? (r.classes || []).length + ' class(es)' : 'not a special teacher'));
      try { renderSpecialCard(); } catch (eS0) {}
      try { ttScheduleLocalReminders(); } catch (eS1) {}
      try { ttRepaintScheduleBoxes(); } catch (eS2) {}   /* v2.0.0: the merged schedule re-renders with the fresh duty list */
      return r;
    }
    if (r && r.error) appLog('info', 'special classes: server answered without data (' + String(r.error).slice(0, 80) + ')');
  } catch (e) { /* offline — the cached list keeps working */ }
  return null;
}
/* flat list of the special teacher's DUTY sessions (one entry per class
 * session, contact name + phone riding on each) */
function specialDutyList() {
  const sp = specialGet();
  if (!sp || !sp.special || !Array.isArray(sp.classes)) return [];
  const out = [];
  sp.classes.forEach((c) => {
    const cls = String(c.cls || c.classId || '');
    if (!cls) return;
    (c.sessions || []).forEach((s) => {
      out.push({
        dayNum: Number(s.dayNum), time: String(s.time || ''),
        subject: String(s.subject || s.subjectName || ''),
        subjectAr: String(s.subjectAr || s.subjectName || ''),
        cls: cls,
        teacherName: String(c.teacherName || ''),
        phone: String(c.phone || ''),
        afterBreak: !!s.afterBreak, breakEarlyMin: Number(s.breakEarlyMin) || 0,
        postBreakNote: String(s.postBreakNote || ''),
        durationMinutes: Number(s.durationMinutes) || 45
      });
    });
  });
  return out;
}
/* v2.0.0 — THE SPECIAL TEACHER'S OWN SCHEDULE VIEW: the duty classes are
 * merged INTO the weekly schedule they see, exactly like a class
 * teacher's list — same rows, same order — but every duty row carries
 * the class teacher's name + phone (call / copy) under it. When two of
 * their classes run in parallel the slot shows both, each with its own
 * contact — "like a teacher with 3 sessions at the same time". A
 * class+time the teacher ALSO teaches personally stays theirs. */
function ttDaysWithDuty(days) {
  const duty = specialDutyList();
  const out = (days || []).map((d) => ({ dayNum: Number(d.dayNum) || 0, day: d.day || '',
    sessions: (d.sessions || []).slice() }));
  if (!duty.length) return out;
  const idx = {};
  out.forEach((d) => { idx[Number(d.dayNum)] = d; });
  duty.forEach((s) => {
    let d = idx[s.dayNum];
    if (!d) { d = { dayNum: s.dayNum, day: '', sessions: [] }; idx[s.dayNum] = d; out.push(d); }
    const key = String(s.time) + '|' + String(s.cls);
    const dup = d.sessions.some((x) => String(x.time) + '|' + String(x['class'] || x.cls || '') === key);
    if (dup) return;                       /* own session covers it */
    /* the break rule rides ON the duty session (myspecial carries
     * afterBreak / breakEarlyMin) — calmeta only lists the teacher's own
     * classes, so the merged view must be self-sufficient */
    d.sessions.push({ time: s.time, subject: s.subject, subjectAr: s.subjectAr || s.subject,
      'class': s.cls, duty: { name: s.teacherName, phone: s.phone },
      afterBreak: !!s.afterBreak, breakEarlyMin: Number(s.breakEarlyMin) || 0,
      postBreakNote: String(s.postBreakNote || ''),
      durationMinutes: Number(s.durationMinutes) || 45 });
  });
  out.forEach((d) => { d.sessions.sort((a, b) => _ttMin(a.time) - _ttMin(b.time)); });
  out.sort((a, b) => a.dayNum - b.dayNum);
  return out;
}
/* re-paint the two schedule surfaces (home modal + settings card) from
 * the saved copy — called after the duty list refreshes. v2.0.0: a
 * special teacher whose duty list just arrived but who has NO own
 * timetable gets their duty schedule SAVED + shown right here — no
 * manual refresh needed. */
function ttRepaintScheduleBoxes() {
  let c = ttCacheGet();
  const id = notifTeacherId();
  if ((!c || !Array.isArray(c.days) || !c.days.length || String(c.id || '') !== String(id || '')) && id) {
    const dutyDays = ttDaysWithDuty([]);
    if (dutyDays.length) {
      ttCacheSet(id, dutyDays);
      try { ttScheduleLocalReminders(); } catch (eR0) {}
      c = ttCacheGet();
    }
  }
  const paint = (el) => {
    if (!el || !c || !Array.isArray(c.days) || !c.days.length) return;
    el.innerHTML = myScheduleHtml(ttDaysWithDuty(c.days), { savedTs: c.ts });
  };
  try { paint($('msList')); } catch (e1) {}
  try { paint($('myClList')); } catch (e2) {}
}
/* the special-teacher card — hidden for normal teachers, one row per
 * class with CALL (tel:) and COPY buttons next to the class teacher */
function renderSpecialCard() {
  const card = $('spCard');
  if (!card) return;
  const sp = specialGet();
  const on = !!(sp && sp.special && Array.isArray(sp.classes) && sp.classes.length);
  card.style.display = on ? 'block' : 'none';
  if (!on) return;
  const rowsEl = $('spRows');
  const rows = sp.classes.map((c) => {
    const cls = String(c.cls || c.classId || '');
    const tn = String(c.teacherName || '');
    const ph = String(c.phone || '').replace(/[^+\d]/g, '');
    const n = (c.sessions || []).length;
    return '<div class="sp-row">' +
             '<div class="sp-cls"><svg class="ic"><use href="#i-user"/></svg><b>' + escapeHtml(cls) + '</b>' +
               '<span class="sp-n">' + escapeHtml(n ? t('spSessions', { n: String(n) }) : '') + '</span></div>' +
             '<div class="sp-t">' + escapeHtml(t('spContact')) + (tn ? ': <b>' + escapeHtml(tn) + '</b>' : '') + '</div>' +
             '<div class="sp-p">' +
               (ph
                 ? '<a href="tel:' + escapeHtml(ph) + '" class="sp-tel" dir="ltr">📞 ' + escapeHtml(c.phone || ph) + '</a>' +
                   '<button class="btn2" data-spcopy="' + escapeHtml(ph) + '" type="button">⧉ ' + escapeHtml(t('actCopy')) + '</button>'
                 : '<span style="opacity:.7">' + escapeHtml(t('spNoPhone')) + '</span>') +
             '</div>' +
           '</div>';
  }).join('');
  rowsEl.innerHTML = rows + '<div class="set-note" style="margin-top:6px">' + escapeHtml(t('spNote')) + '</div>';
  /* v2.0.0: copy buttons (here AND in the merged schedule rows) ride on
   * ONE global delegated listener below — no per-render rebinding */
}
/* v2.0.0 — ONE delegated listener for every [data-spcopy] button on the
 * page (special card + merged schedule rows): survives re-renders */
document.addEventListener('click', (eSpCopy) => {
  const bSp = eSpCopy.target && eSpCopy.target.closest ? eSpCopy.target.closest('[data-spcopy]') : null;
  if (!bSp) return;
  eSpCopy.preventDefault();
  copyPhone(bSp.getAttribute('data-spcopy') || '');
});
/* term end: local override (Settings > Reminders & Calendar) wins.
 * Default is 2027-01-25 (editable). Fallback mirrors school calmeta. */
function calTermEnd() {
  const m = calMetaGet();
  const now = new Date();
  const o = termEndGet();
  const om = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$/.exec(String(o || '').trim());
  if (om) {
    let end = new Date(+om[1], +om[2] - 1, +om[3]);
    end.setHours(0, 0, 0, 0);
    if (!isNaN(end.getTime())) {
      const base = new Date(); base.setHours(0,0,0,0);
      let weeks = Math.max(1, Math.round((end.getTime() - base.getTime()) / (7 * 86400000)));
      if (weeks > 60) weeks = 60;
      return { start: null, end: end, weeks: weeks, source: 'local' };
    }
  }
  let weeks = m ? (Number(m.semesterWeeks) || 16) : 16;
  if (!(weeks >= 1) || weeks > 52) weeks = 16;
  let start = null;
  const raw = m ? String(m.semesterStartDate || '').trim() : '';
  const mm = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$/.exec(raw);
  if (mm) { start = new Date(+mm[1], +mm[2] - 1, +mm[3]); start.setHours(0, 0, 0, 0); if (isNaN(start.getTime())) start = null; }
  let end;
  if (start) { end = new Date(start.getTime() + weeks * 7 * 86400000); if (end.getTime() <= now.getTime()) end = new Date(now.getTime() + weeks * 7 * 86400000); }
  else end = new Date(now.getTime() + weeks * 7 * 86400000);
  end = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  return { start: start, end: end, weeks: weeks, source: 'school' };
}
/* ── v1.9.0 — REMINDER TIMES THE TEACHER CONTROLS ──
 * "3 minutes before a normal class, 10 minutes when there is a break
 * right before it" — and the teacher can change BOTH numbers in
 * Settings → My classes. Stored on this phone; the calendar file and
 * the offline reminders both use them. After a break the SCHOOL's
 * "come early" minutes still win when the school sets more. */
const LS_REMLEAD = 'rls_pwa_remlead_v1';
const LS_TERM_END = 'rls_pwa_term_end_v1';
function defaultTermEndIso() { return '2027-01-25'; }
function remLeadGet() {
  let n = 3, b = 3, p = 10;
  try {
    const v = JSON.parse(localStorage.getItem(LS_REMLEAD) || 'null');
    if (v && isFinite(Number(v.normal)) && Number(v.normal) >= 0 && Number(v.normal) <= 120) n = Math.round(Number(v.normal));
    if (v && isFinite(Number(v.brk)) && Number(v.brk) >= 0 && Number(v.brk) <= 120) b = Math.round(Number(v.brk));
    if (v && isFinite(Number(v.beforeBreak)) && Number(v.beforeBreak) >= 0 && Number(v.beforeBreak) <= 120) p = Math.round(Number(v.beforeBreak));
    // migrate old 2-value setting (default was normal 3 / after-break 10) to new 3-value defaults
    if (v && v.beforeBreak === undefined && b === 10 && n === 3) { b = 3; p = 10; }
  } catch (e) {}
  return { normal: n, brk: b, beforeBreak: p };
}
function remLeadSet(normal, brk, beforeBreak) {
  try { localStorage.setItem(LS_REMLEAD, JSON.stringify({ normal: Math.round(Number(normal) || 0), brk: Math.round(Number(brk) || 0), beforeBreak: Math.round(Number(beforeBreak) || 0), ts: Date.now() })); } catch (e) {}
}
function termEndGet() {
  try {
    const v = String(localStorage.getItem(LS_TERM_END) || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  } catch (e) {}
  return defaultTermEndIso();
}
function termEndSet(iso) {
  try {
    const v = String(iso || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) localStorage.setItem(LS_TERM_END, v);
    else localStorage.removeItem(LS_TERM_END);
  } catch (e) {}
}
function remLeadUiLoad() {
  try {
    const L = remLeadGet();
    const a = $('remLeadNormal'), b = $('remLeadBrk'), c = $('remLeadBeforeBreak');
    if (a) a.value = String(L.normal);
    if (b) b.value = String(L.brk);
    if (c) c.value = String(L.beforeBreak);
    const te = $('remTermEnd');
    if (te) te.value = termEndGet();
  } catch (e) {}
}
/* Alert rule for one class (teacher-controlled, saved on this phone):
 * - normal class: 3 min before (default)
 * - session after break: 3 min before (default)
 * - session before prayer/break: 10 min before (default)
 * School "come early" minutes win when larger. */
function calShiftFor(matched, ctx) {
  const L = remLeadGet();
  ctx = ctx || {};
  let sh = Number(L.normal);
  if (ctx.beforeBreak) sh = Math.max(sh, Number(L.beforeBreak));
  if (matched && matched.afterBreak) {
    const early = Number(matched.breakEarlyMin) || 0;
    if (Number(L.brk) > sh) sh = Number(L.brk);
    if (early > sh) sh = early;
  }
  if (!isFinite(sh) || sh < 0) sh = 0;
  if (sh > 120) sh = 120;
  return Math.round(sh);
}
function calShiftReason(matched, ctx) {
  ctx = ctx || {};
  if (matched && matched.afterBreak) return 'after_break';
  if (ctx.beforeBreak) return 'before_break';
  return 'normal';
}
/* match a saved-timetable session to the school's rule session (day + time,
 * prefer the same class) — this is how breaks / real durations ride along */
function calMatchFor(dayNum, time, cls) {
  const m = calMetaGet();
  if (!m || !Array.isArray(m.sessions)) return null;
  let hit = null;
  for (const s of m.sessions) {
    if (Number(s.dayNum) !== Number(dayNum)) continue;
    if (('0' + Number(s.hour)).slice(-2) + ':' + ('0' + Number(s.minute || 0)).slice(-2) !== String(time)) continue;
    if (cls && s.classId === cls) return s;
    if (!hit) hit = s;
  }
  return hit;
}
/* v2.0.0 — the rule-session for ONE displayed session. calmeta covers the
 * teacher's OWN classes; a merged DUTY session (saved with duty contact)
 * carries the school's break rule itself — so the 3/10 rule works for
 * duty classes too, online and offline. */
function calMatchForSession(s, dayNum) {
  const m = calMatchFor(dayNum, s.time, s['class'] || '');
  if (m) {
    if (s && s.beforeBreak) return Object.assign({}, m, { beforeBreak: true });
    return m;
  }
  if (!s || (!s.duty && s.afterBreak === undefined && s.beforeBreak === undefined)) return m;
  return { afterBreak: !!s.afterBreak, beforeBreak: !!s.beforeBreak, breakEarlyMin: Number(s.breakEarlyMin) || 0,
           postBreakNote: String(s.postBreakNote || ''),
           durationMinutes: Number(s.durationMinutes) || 45 };
}
/* stable fingerprint of the alarm-relevant timetable (id + every slot) */
function ttFingerprint(days, id) {
  const parts = [];
  (days || []).slice().forEach((d) => {
    (d.sessions || []).slice().sort((a, b) => _ttMin(a.time) - _ttMin(b.time)).forEach((s) => {
      parts.push(d.dayNum + '|' + s.time + '|' + (s['class'] || '') + '|' + (s.subject || '') + '/' + (s.subjectAr || ''));
    });
  });
  const str = String(id || '') + '\n' + parts.sort().join('\n');
  let h = 5381;
  for (let i = 0; i < str.length; i++) { h = ((h * 33) ^ str.charCodeAt(i)) >>> 0; }
  return h.toString(36);
}
/* what was exported, so "remove" and "outdated" know exactly what exists */
function icsStateGet() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_ICS_STATE) || 'null');
    if (v && Array.isArray(v.uids)) return v;
  } catch (e) {}
  return null;
}
function icsStateSet(uids, fp, id) {
  try { localStorage.setItem(LS_ICS_STATE, JSON.stringify({ uids: (uids || []).slice(0, 400), fp: String(fp || ''), id: String(id || ''), ts: Date.now() })); } catch (e) {}
}
function icsStale() {
  const st = icsStateGet();
  if (!st || !st.fp || !st.uids.length) return false;
  const c = ttCacheGet();
  if (!c) return false;
  return String(st.fp) !== ttFingerprint(c.days, c.id) || String(st.id || '') !== String(c.id || '');
}
function renderCalUpdBanner() {
  const b = $('calUpdBanner');
  if (!b) return;
  const show = icsStale();
  b.style.display = show ? 'flex' : 'none';
  if (show) { const x = $('calUpdTxt'); if (x) x.textContent = t('calUpdBanner'); }
}
const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];   /* RRULE BYDAY codes, Sunday-first */
/* ── the alarm sessions, built from the SAVED timetable (what the teacher
 *    sees in “My schedule”) and enriched with the school's rule set ── */
function ttAlarmSessions() {
  const cache = ttCacheGet();
  /* no saved timetable is no longer a hard stop — a special teacher with only duty classes still gets their calendar file. */
  const ttId = String((cache ? cache.id : notifTeacherId()) || '');
  const now = new Date();
  const base = new Date(); base.setHours(0, 0, 0, 0);
  const term = calTermEnd();
  const list = [];
  ((cache && cache.days) || []).forEach((d) => {
    const dayNum = Number(d.dayNum);
    if (isNaN(dayNum) || dayNum < 0 || dayNum > 6) return;
    const sess = (d.sessions || []).slice().sort((a,b)=>_ttMin(a.time)-_ttMin(b.time));
    sess.forEach((s, idx) => {
      const mm = /^(\d{1,2}):(\d{2})$/.exec(String(s.time || ''));
      if (!mm) return;
      const off = (dayNum - base.getDay() + 7) % 7;
      let start = new Date(base.getFullYear(), base.getMonth(), base.getDate() + off, Number(mm[1]), Number(mm[2]), 0, 0);
      if (start.getTime() <= now.getTime()) start = new Date(base.getFullYear(), base.getMonth(), base.getDate() + off + 7, Number(mm[1]), Number(mm[2]), 0, 0);
      const matched = calMatchForSession(s, dayNum);
      const next = sess[idx + 1];
      const nextMatched = next ? calMatchForSession(next, dayNum) : null;
      const beforeBreak = !!(nextMatched && nextMatched.afterBreak);
      const ctx = { beforeBreak };
      const shift = calShiftFor(matched, ctx);
      const dur = matched && Number(matched.durationMinutes) > 0 ? Number(matched.durationMinutes) : 45;
      const subj = (LANG === 'ar') ? (s.subjectAr || s.subject || (matched ? matched.subjectName : '') || '') : (s.subject || (matched ? matched.subjectName : '') || s.subjectAr || '');
      const cls = s['class'] || (matched ? matched.classId : '') || '';
      const breakNote = (matched && matched.afterBreak && matched.postBreakNote) ? String(matched.postBreakNote) : '';
      const dayCode = ICS_DAYS[dayNum];
      const uid = 'tt-' + (ttId.replace(/[^A-Za-z0-9_-]/g, '') || 't') + '-' +
                  String(cls || 'x').replace(/[^A-Za-z0-9_-]/g, '') + '-' + dayCode + '-' +
                  Number(mm[1]) + '-' + Number(mm[2]) + '@rls-uploader';
      const exportStart = new Date(start.getTime() - (shift * 60000));
      list.push({ dayNum, time: s.time, actualTime: s.time, subj, cls, shift, dur,
                  breakNote, breakEarly: matched && matched.afterBreak ? Number(matched.breakEarlyMin) || 0 : 0,
                  start, exportStart, uid, contact: '', contactPhone: '', beforeBreak, afterBreak: !!(matched && matched.afterBreak) });
    });
  });
  /* special teacher duty classes: same rules, class teacher contact in description */
  const ownIdx = {};
  list.forEach((a) => { ownIdx[a.dayNum + '|' + a.time + '|' + a.cls] = a; });
  const duty = specialDutyList();
  const dutyByDay = {};
  duty.forEach((s)=>{ const k=Number(s.dayNum); (dutyByDay[k]=dutyByDay[k]||[]).push(s); });
  Object.keys(dutyByDay).forEach(k=>dutyByDay[k].sort((a,b)=>_ttMin(a.time)-_ttMin(b.time)));
  duty.forEach((s) => {
    const hit = ownIdx[s.dayNum + '|' + s.time + '|' + s.cls];
    if (hit) {
      if (s.teacherName && !hit.contact) hit.contact = s.teacherName;
      if (s.phone && !hit.contactPhone) hit.contactPhone = s.phone;
      return;
    }
    const mm = /^(\d{1,2}):(\d{2})$/.exec(s.time);
    if (!mm || s.dayNum < 0 || s.dayNum > 6) return;
    const off = (s.dayNum - base.getDay() + 7) % 7;
    let start = new Date(base.getFullYear(), base.getMonth(), base.getDate() + off, Number(mm[1]), Number(mm[2]), 0, 0);
    if (start.getTime() <= now.getTime()) start = new Date(base.getFullYear(), base.getMonth(), base.getDate() + off + 7, Number(mm[1]), Number(mm[2]), 0, 0);
    const uid = 'sp-' + (ttId.replace(/[^A-Za-z0-9_-]/g, '') || 't') + '-' +
                String(s.cls || 'x').replace(/[^A-Za-z0-9_-]/g, '') + '-' + ICS_DAYS[s.dayNum] + '-' +
                Number(mm[1]) + '-' + Number(mm[2]) + '@rls-uploader';
    const arr = dutyByDay[Number(s.dayNum)] || [];
    const idx = arr.findIndex(x => x.time===s.time && x.cls===s.cls && x.subject===s.subject);
    const next = idx >= 0 ? arr[idx+1] : null;
    const beforeBreak = !!(next && next.afterBreak);
    const shift = calShiftFor({ afterBreak: s.afterBreak, breakEarlyMin: s.breakEarlyMin }, { beforeBreak });
    const exportStart = new Date(start.getTime() - (shift * 60000));
    const a = { dayNum: s.dayNum, time: s.time, actualTime: s.time,
                subj: (LANG === 'ar') ? (s.subjectAr || s.subject || '') : (s.subject || s.subjectAr || ''),
                cls: s.cls,
                shift,
                dur: s.durationMinutes || 45,
                breakNote: s.postBreakNote || '', breakEarly: s.afterBreak ? (s.breakEarlyMin || 0) : 0,
                start, exportStart, uid,
                contact: s.teacherName || '', contactPhone: s.phone || '', beforeBreak, afterBreak: !!s.afterBreak };
    list.push(a);
    ownIdx[s.dayNum + '|' + s.time + '|' + s.cls] = a;
  });
  list.sort((a, b) => a.dayNum - b.dayNum || _ttMin(a.time) - _ttMin(b.time));
  return list;
}
function icsEsc(v) {
  return String(v || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function icsFold(line) {
  const enc = new TextEncoder();
  let out = '', cur = '', bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > 74) { out += cur + '\r\n '; cur = ch; bytes = 1 + b; }
    else { cur += ch; bytes += b; }
  }
  return out + cur;
}
function icsStamp(d) {
  const p = (n) => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + 'T' + p(d.getHours()) + p(d.getMinutes()) + '00';
}
function icsUtc(d) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}$/, '');
}
/* cancelled stubs — importing a file that carries these DELETES the matching
 * events (same UIDs): this is what makes "remove" and "update" one-tap jobs */
function calCancelStubs(uids) {
  const now = new Date();
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RLS Schools//Uploader//EN', 'CALSCALE:GREGORIAN', 'METHOD:CANCEL',
               'X-WR-CALNAME:' + icsEsc(LANG === 'ar' ? 'حصص RLS' : 'RLS classes')];
  let n = 0;
  (uids || []).forEach((u) => {
    const base = new Date(); base.setHours(0, 0, 0, 0);
    [
      'BEGIN:VEVENT', 'UID:' + u, 'DTSTAMP:' + icsUtc(now),
      'DTSTART:' + icsStamp(base), 'DTEND:' + icsStamp(new Date(base.getTime() + 60000)),
      'SUMMARY:' + icsEsc(LANG === 'ar' ? 'حصة RLS (ملغاة)' : 'RLS class (cancelled)'), 'STATUS:CANCELLED', 'TRANSP:TRANSPARENT',
      'END:VEVENT'
    ].forEach((l) => out.push(l)); n++;
  });
  out.push('END:VCALENDAR');
  return n ? out.map(icsFold).join('\r\n') + '\r\n' : '';
}
function ttBuildIcsFrom(list) {
  if (!list || !list.length) return '';
  const now = new Date();
  const term = calTermEnd();
  /* UNTIL = term end, 23:59 local - clean UTC */
  const until = icsUtc(new Date(term.end.getTime() + (23 * 60 + 59) * 60000));
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RLS Schools//Uploader//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
               'X-WR-CALNAME:' + icsEsc(LANG === 'ar' ? 'حصص RLS' : 'RLS classes'),
               'X-WR-TIMEZONE:Africa/Cairo'];
  list.forEach((a) => {
    // WORKAROUND: Google Calendar often ignores VALARM / applies default 30-min.
    // Export the event shifted earlier by `shift` minutes (NO VALARM).
    // Real class time is shown in title/description.
    const start = a.exportStart || new Date(a.start.getTime() - ((a.shift||0) * 60000));
    const end = new Date(start.getTime() + (a.dur || 45) * 60000);
    const actual = a.actualTime || a.time;
    const actualDt = a.start;
    const title = [a.subj, a.cls, '(' + fmtTime12(actual) + ')'].filter(Boolean).join(' · ') || 'RLS class';
    const reason = a.beforeBreak
      ? (LANG === 'ar' ? 'قبل الفسحة/الصلاة' : 'before break/prayer')
      : (a.afterBreak ? (LANG === 'ar' ? 'بعد فسحة' : 'after break') : (LANG === 'ar' ? 'عادي' : 'normal'));
    const desc = [
      (LANG === 'ar' ? 'وقت الحصة الفعلي: ' : 'Actual class time: ') + fmtTime12(actualDt || actual) + (a.cls ? ' · ' + a.cls : ''),
      (LANG === 'ar' ? 'وقت حدث التقويم المُصدَّر (حل Google): ' : 'Exported calendar event time (Google workaround): ') + fmtTime12(start) + (LANG === 'ar' ? ` (قبل ${a.shift||0} دقيقة — ${reason})` : ` (${a.shift||0} min before — ${reason})`),
      (LANG === 'ar' ? 'ملاحظة: قد يضيف Google تنبيه 30 دقيقة افتراضيًا. عطّله من إعدادات إشعارات هذا التقويم إن ظهر.' : 'Note: Google Calendar may add its own default 30-min notification. Turn it off in this calendar\'s notification settings if it appears.'),
      a.breakNote ? '⚠ ' + a.breakNote : '',
      a.contact ? ((LANG === 'ar' ? 'معلم الفصل: ' : 'Class teacher: ') + a.contact) : '',
      a.contactPhone ? '☎ ' + a.contactPhone : '',
      t('icsTerm', { d: term.end.toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) })
    ].filter(Boolean);
    [
      'BEGIN:VEVENT',
      'UID:' + a.uid,
      'DTSTAMP:' + icsUtc(now),
      'DTSTART:' + icsStamp(start),
      'DTEND:' + icsStamp(end),
      'RRULE:FREQ=WEEKLY;BYDAY=' + ICS_DAYS[a.dayNum] + ';UNTIL=' + until,
      'SUMMARY:' + icsEsc(title),
      'DESCRIPTION:' + icsEsc(desc.join('\\n')),
      a.cls ? 'LOCATION:' + icsEsc(a.cls) : '',
      'STATUS:CONFIRMED',
      'END:VEVENT'
    ].forEach((l) => { if (l) out.push(l); });
  });
  out.push('END:VCALENDAR');
  return out.map(icsFold).join('\r\n') + '\r\n';
}
function ttBuildIcs() { return ttBuildIcsFrom(ttAlarmSessions()); }   /* compat wrapper */
/* share-or-download: iPhone gets the share sheet (Calendar → Add All),
 * everything else downloads the file — the teacher just OPENS it */
async function icsDeliver(text, filename, okMsg) {
  try {
    const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
    const file = new File([blob], filename, { type: 'text/calendar' });
    if (detectIOS() && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); appLog('info', 'calendar file shared: ' + filename); return; }
      catch (eSh) {
        if (eSh && eSh.name === 'AbortError') { appLog('info', 'share sheet closed by user'); return; }
        appLog('warn', 'share failed (' + ((eSh && eSh.name) || '?') + ') — falling back to download');
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast(okMsg, 'ok');
  } catch (e) {
    toast(t('icsFail'), 'er');
    appLog('err', 'calendar file failed: ' + (e && e.message));
  }
}
function _calRuleSummary() {
  const L = remLeadGet();
  const term = calTermEnd();
  const end = term.end.toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return { L, term, end };
}

function calExportPreviewModal(kind) {
  if ($('calPrevOv')) return;
  const list = ttAlarmSessions();
  const st = icsStateGet();
  const { L, term, end } = _calRuleSummary();
  const newUids = list.map((a) => a.uid);
  const gone = (st && Array.isArray(st.uids)) ? st.uids.filter((u) => newUids.indexOf(u) === -1) : [];
  const removeUids = (kind === 'remove')
    ? ((st && st.uids && st.uids.length) ? st.uids.slice() : newUids)
    : gone;
  const count = (kind === 'remove') ? removeUids.length : list.length;
  if (kind !== 'remove' && !list.length) { toast(t('icsNone'), 'warn'); appLog('warn', 'calendar alarms: no saved timetable yet'); return; }
  if (kind === 'remove' && !removeUids.length) { toast(t('calRemoveNone'), 'warn'); return; }

  const ov = document.createElement('div'); ov.id = 'calPrevOv'; ov.className = 'ms-ov';
  const card = document.createElement('div'); card.className = 'ms-card'; card.style.maxWidth = '640px';
  const h = document.createElement('div'); h.className = 'ms-h';
  h.textContent = kind === 'remove' ? t('calRemoveBtn') : (kind === 'update' ? t('calUpdBtn') : (LANG === 'ar' ? 'تأكيد إضافة المنبهات للتقويم' : 'Confirm calendar reminders'));
  const body = document.createElement('div'); body.className = 'ms-body';

  const ex = list[0] || null;
  const exText = ex
    ? ((LANG === 'ar' ? 'مثال: وقت الحصة الفعلي ' : 'Example: actual class time ') + fmtTime12(ex.actualTime || ex.time) +
       (LANG === 'ar' ? ' ← وقت حدث التقويم المُصدَّر ' : ' -> exported calendar event time ') +
       fmtTime12(ex.exportStart || new Date(ex.start.getTime() - ((ex.shift||0)*60000))) +
       (LANG === 'ar' ? ` (قبل ${ex.shift} دقيقة)` : ` (${ex.shift} min before)`))
    : '';

  const note = (kind === 'remove')
    ? (LANG === 'ar'
        ? `سيتم تنزيل ملف إزالة يحذف منبهات حصصك (${count}) من التقويم (بنفس المعرفات).`
        : `This will download a removal file that cancels ${count} class reminder event(s) (same IDs).`)
    : (LANG === 'ar'
        ? 'حل مشكلة Google: يتم تصدير وقت الحدث أبكر حسب دقائق التنبيه (بدون VALARM) لأن Google قد يتجاهل VALARM ويضيف 30 دقيقة افتراضيًا. وقت الحصة الحقيقي يظهر في العنوان والوصف.'
        : 'Google workaround: event time is exported earlier by reminder minutes (no VALARM) because Google may ignore VALARM and apply its own 30-min default. Real class time is shown in title/description.');

  const rows = [];
  rows.push(`<div class="m-note" style="margin-top:0"><b>${escapeHtml(note)}</b></div>`);
  rows.push(`<div class="m-kv"><span>${escapeHtml(LANG==='ar'?'عدد الحصص الأسبوعية':'Weekly classes')}</span><b>${count}</b></div>`);
  rows.push(`<div class="m-kv"><span>${escapeHtml(LANG==='ar'?'نهاية الترم (حتى)':'Term end (UNTIL)')}</span><b>${escapeHtml(end)}</b></div>`);
  rows.push(`<div class="m-kv"><span>${escapeHtml(LANG==='ar'?'قبل الحصة العادية':'Before normal class')}</span><b>${L.normal} ${escapeHtml(LANG==='ar'?'دقيقة':'min')}</b></div>`);
  rows.push(`<div class="m-kv"><span>${escapeHtml(LANG==='ar'?'قبل حصة بعد الفسحة':'Before class after break')}</span><b>${L.brk} ${escapeHtml(LANG==='ar'?'دقيقة':'min')}</b></div>`);
  rows.push(`<div class="m-kv"><span>${escapeHtml(LANG==='ar'?'قبل حصة قبل الفسحة/الصلاة':'Before class before prayer/break')}</span><b>${L.beforeBreak} ${escapeHtml(LANG==='ar'?'دقيقة':'min')}</b></div>`);
  if (exText) rows.push(`<div class="set-note" style="margin-top:10px">${escapeHtml(exText)}</div>`);
  if (kind === 'update' && gone.length) rows.push(`<div class="set-note" style="margin-top:8px">${escapeHtml(LANG==='ar'?`سيتم أيضًا إزالة ${gone.length} حصة قديمة لم تعد في جدولك.`:`This will also remove ${gone.length} old class(es) no longer in your timetable.`)}</div>`);
  rows.push(`<div class="set-note" style="margin-top:8px">${escapeHtml(LANG==='ar'?'لو ظهر تنبيه 30 دقيقة من Google: افتح إعدادات إشعارات هذا التقويم وأوقف الافتراضي.':'If Google shows a 30-min alert: open that calendar\'s notification settings and turn off the default.')}</div>`);

  body.innerHTML = rows.join('');
  const ok = document.createElement('button'); ok.className = 'm-btn send'; ok.type = 'button';
  ok.textContent = kind === 'remove' ? t('calRemoveBtn') : (kind === 'update' ? t('calUpdBtn') : (LANG==='ar'?'تأكيد وتنزيل ملف التقويم':'Confirm & export calendar file'));
  const cancel = document.createElement('button'); cancel.className = 'm-btn cancel'; cancel.type = 'button'; cancel.textContent = t('cancel');
  const actions = document.createElement('div'); actions.className = 'm-act'; actions.append(ok, cancel);
  card.append(h, body, actions); ov.appendChild(card); document.body.appendChild(ov);
  const close = () => { try{ov.remove();}catch(e){} };
  cancel.addEventListener('click', close);
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  ok.addEventListener('click', () => {
    close();
    if (kind === 'remove') _ttExportIcsRemoveConfirmed(removeUids);
    else if (kind === 'update') _ttExportIcsUpdateConfirmed(list, gone);
    else _ttExportIcsConfirmed(list);
  });
}

/* THE EASY WAY — one file, all classes, no VALARM, shifted-time workaround */
function ttExportIcs() { calExportPreviewModal('add'); }
function ttExportIcsUpdate() { calExportPreviewModal('update'); }
function ttExportIcsRemove() { calExportPreviewModal('remove'); }

function _ttExportIcsConfirmed(list) {
  const ics = ttBuildIcsFrom(list);
  const n = list.length;
  const cache = ttCacheGet();
  icsStateSet(list.map((a) => a.uid),
              cache ? ttFingerprint(cache.days, cache.id) : '',
              cache ? cache.id : notifTeacherId());
  appLog('info', 'calendar alarms: file built (' + n + ' weekly classes, shifted-time workaround, no VALARM, until term end)');
  try { renderCalUpdBanner(); } catch (eB) {}
  icsDeliver(ics, 'rls-class-alarms.ics', detectIOS() ? t('gcalIosNoShare') : t('icsDone', { n: String(n) }));
}
function _ttExportIcsUpdateConfirmed(list, gone) {
  if (!list.length) { toast(t('icsNone'), 'warn'); return; }
  const cache = ttCacheGet();
  const newUids = list.map((a) => a.uid);
  const head = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RLS Schools//Uploader//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
                'X-WR-CALNAME:' + icsEsc(LANG === 'ar' ? 'حصص RLS' : 'RLS classes'), 'X-WR-TIMEZONE:Africa/Cairo'];
  let ics = ttBuildIcsFrom(list);
  if (gone && gone.length) {
    const evLines = ttBuildIcsFrom(list).split('\r\n');
    const evOnly = evLines.slice(evLines.indexOf('BEGIN:VEVENT'), evLines.lastIndexOf('END:VCALENDAR'));
    const ccLines = calCancelStubs(gone).split('\r\n');
    const ccOnly = ccLines.slice(ccLines.indexOf('BEGIN:VEVENT'), ccLines.lastIndexOf('END:VCALENDAR'));
    ics = head.concat(evOnly, ccOnly, ['END:VCALENDAR']).join('\r\n') + '\r\n';
  }
  icsStateSet(newUids,
              cache ? ttFingerprint(cache.days, cache.id) : '',
              cache ? cache.id : notifTeacherId());
  appLog('info', 'calendar alarms UPDATED: ' + list.length + ' classes' + ((gone && gone.length) ? ' + ' + gone.length + ' removed' : ''));
  try { renderCalUpdBanner(); } catch (eB) {}
  icsDeliver(ics, 'rls-class-alarms-update.ics', t('calUpdDone'));
}
function _ttExportIcsRemoveConfirmed(uids) {
  if (!uids || !uids.length) { toast(t('calRemoveNone'), 'warn'); return; }
  const ics = calCancelStubs(uids);
  icsStateSet([], '', '');
  appLog('info', 'calendar alarms REMOVE file: ' + uids.length + ' class(es)');
  try { renderCalUpdBanner(); } catch (eB) {}
  icsDeliver(ics, 'rls-class-alarms-remove.ics', t('calRemoveDone'));
}

/* ── v2.0.0 — THE CALENDAR MODAL: direct-to-calendar only ──
 * Everything here opens the PHONE'S calendar app (no accounts, no web
 * import paths, no per-class quick-add):
 *   1) ONE small file → every class, the school's alert rule (3 min /
 *      10 min after a break), every week until term end — the calendar
 *      app opens it with "Add All";
 *   2) the "how many weeks" answer, in plain text;
 *   3) REMOVE — one cancel-file deletes every alarm this phone exported;
 *   4) an update banner when the timetable changed. ── */
function gcalModal() {
  if ($('gcOv')) return;
  const ov = document.createElement('div');
  ov.id = 'gcOv'; ov.className = 'ms-ov';
  const card = document.createElement('div');
  card.className = 'ms-card';
  const alarm = ttAlarmSessions();
  const n = alarm.length;
  const shifts = alarm.map((a) => a.shift);
  const baseShift = shifts.length ? Math.min.apply(null, shifts) : remLeadGet().normal;
  const hasBreakShift = shifts.some((s) => s !== baseShift);
  const term = calTermEnd();
  const rulesLine = n ? t('calRules', {
    r: String(baseShift),
    brk: hasBreakShift ? ' + ' + t('breakBefore') : '',
    d: term.end.toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  }) : '';
  const weeksLine = n ? t('calWeeks', { n: String(term.weeks), d: term.end.toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) }) : '';
  const hintKey = detectIOS() ? 'gcalIcsHintIos' : (detectAndroid() ? 'gcalIcsHintAnd' : 'gcalIcsHintPc');
  const stale = icsStale();
  card.innerHTML =
    '<div class="ms-hd">' +
      '<svg class="ic"><use href="#i-cal"/></svg>' +
      '<b style="flex:1">' + escapeHtml(t('gcalHd')) + '</b>' +
      '<button id="gcClose" class="bclose" type="button">✕</button>' +
    '</div>' +
    '<div class="ms-list">' +
      (n
        ? '<div class="gc-count">' + escapeHtml(t('gcalCount', { n: String(n) })) + '</div>' +
          '<button id="gcEasy" class="btn2 primary" type="button" style="width:100%"><svg class="ic"><use href="#i-download"/></svg> ' + escapeHtml(t('calEasyBtn')) + '</button>' +
          '<div class="set-note">' + escapeHtml(t('calEasyNote')) + '</div>' +
          '<div class="set-note" style="font-weight:700">' + escapeHtml(rulesLine) + '</div>' +
          '<div class="set-note">' + escapeHtml(weeksLine) + '</div>' +
          '<div class="set-note">' + escapeHtml(t('calPushWeeks')) + '</div>' +
          (stale
            ? '<div id="gcUpdBanner" class="rb" style="display:flex;flex-direction:column;gap:8px;background:#92400e">' +
              '<div class="rb-t">⏰ ' + escapeHtml(t('calUpdBanner')) + '</div>' +
              '<button id="gcUpd" class="btn2" type="button">' + escapeHtml(t('calUpdBtn')) + '</button>' +
              '</div>'
            : '') +
          '<div class="gc-or">—</div>' +
          '<button id="gcRemove" class="btn2" type="button" style="width:100%"><svg class="ic"><use href="#i-trash"/></svg> ' + escapeHtml(t('calRemoveBtn')) + '</button>' +
          '<div class="set-note">' + escapeHtml(t('calRemoveNote')) + '</div>' +
          '<div class="set-note" id="gcIcsHint">' + escapeHtml(t(hintKey)) + '</div>'
        : '<div class="empty">' + escapeHtml(t('gcalNone')) + '</div>'
      ) +
    '</div>';
  ov.appendChild(card);
  document.body.appendChild(ov);
  $('gcClose').addEventListener('click', () => { try { ov.remove(); } catch (e) {} });
  ov.addEventListener('click', (eO) => { if (eO.target === ov) { try { ov.remove(); } catch (e) {} } });
  const easyBtn = $('gcEasy');
  if (easyBtn) easyBtn.addEventListener('click', () => { try { ttExportIcs(); } catch (eIc) {} });
  const updBtn = $('gcUpd');
  if (updBtn) updBtn.addEventListener('click', () => { try { ttExportIcsUpdate(); } catch (eUd) {} });
  const rmBtn = $('gcRemove');
  if (rmBtn) rmBtn.addEventListener('click', () => { try { ttExportIcsRemove(); } catch (eRm) {} });
}


function ttRemindText() {
  const rem = ttRemGet();
  const n = rem && rem.list ? rem.list.length : 0;
  if (!n) {
    return notifIsOn() ? t('remNone') : t('remOff');
  }
  return t(ttTriggersSupported() ? 'remTrig' : 'remOpen', { n: String(n) });
}
function ttRenderRemindLine() {
  const txt = ttRemindText();
  const h = $('notifRemindLine');
  if (h) {
    h.innerHTML = '<svg class="ic"><use href="#i-clock"/></svg><span>' + escapeHtml(txt) + '</span>';
    h.style.display = 'flex';
  }
  const s = $('ttRemindLineS');
  if (s) { s.textContent = txt; s.style.display = 'block'; }
}
/* re-arm whenever the app comes back to the foreground (times moved on) */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    try { ttRemTick(); } catch (eV0) {}
    try { ttScheduleLocalReminders(); } catch (eV) {}
    try { notifRefreshLive(); } catch (eV1) {}
    try { remTestRestore(); } catch (eV2) {}
    /* v1.5.3: the browser drops the wake lock when the app hides —
     * re-request it while a self-test is still pending */
    try { const rt = remTestGet(); if (rt && rt.ts > Date.now()) remWakeOn(); } catch (eV3) {}
  }
});
/* v1.5.2: keep BOTH channels armed without user help — re-arm when the
 * internet comes back (OneSignal may need a fresh identity sync) and
 * every 10 minutes while the app is open (crossed midnight, timetable
 * edited, timers throttled by the OS…). All local work, no network. */
window.addEventListener('online', () => {
  try { ttScheduleLocalReminders(); } catch (eO1) {}
});
setInterval(() => {
  try { ttScheduleLocalReminders(); } catch (eI1) {}
}, 10 * 60000);

/* ── v1.5.3 — GUARANTEED-VISIBLE REMINDER FIRE ────────────────────────
 * The old timer only called `new Notification()` and silently gave up on
 * any device where the constructor is missing or the OS swallowed it
 * (iPhone Safari tabs, frozen Android tabs, permission edge cases) — that
 * is the "nothing happens" the user saw. Now every fire goes through
 * remFireNow(), which escalates through THREE layers:
 *   1. page-level Notification (all normal browsers),
 *   2. service-worker showNotification (installed iOS web app, Android
 *      edge cases — the SW path works wherever a registration exists),
 *   3. ALWAYS: an in-app alarm banner + vibration (+ chime for the test)
 *      — something the user physically SEES even when the OS delivered
 *      nothing. */
let remAudioCtx = null;
function remAudioUnlock() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!remAudioCtx) remAudioCtx = new AC();
    if (remAudioCtx.state === 'suspended') remAudioCtx.resume().catch(() => {});
  } catch (eA) {}
}
function remBeep() {
  try {
    remAudioUnlock();
    if (!remAudioCtx) return;
    const t0 = remAudioCtx.currentTime;
    [[880, 0], [1175, 0.3]].forEach((p) => {
      const o = remAudioCtx.createOscillator();
      const g = remAudioCtx.createGain();
      o.type = 'sine';
      o.frequency.value = p[0];
      g.gain.setValueAtTime(0.0001, t0 + p[1]);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + p[1] + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + p[1] + 0.3);
      o.connect(g); g.connect(remAudioCtx.destination);
      o.start(t0 + p[1]); o.stop(t0 + p[1] + 0.34);
    });
  } catch (eB) {}
}
function remBuzz(ms) {
  try { if (navigator.vibrate) navigator.vibrate(ms || [280, 120, 280]); } catch (eV) {}
}
function remBanner(title, body) {
  let box = $('remBannerBox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'remBannerBox';
    box.addEventListener('click', () => box.classList.remove('show'));
    document.body.appendChild(box);
  }
  box.innerHTML =
    '<div class="rb"><div class="rb-t">' + escapeHtml(title) + '</div>' +
    '<div class="rb-b">' + escapeHtml(body) + '</div></div>';
  box.classList.add('show');
  clearTimeout(box._t);
  box._t = setTimeout(() => box.classList.remove('show'), 12000);
}
async function remFireNow(title, body, tag, opts) {
  opts = opts || {};
  let shown = 'none';
  const actions = opts.phone ? [
    { action: 'call', title: '📞 ' + t('actCall') },
    { action: 'copy', title: '⧉ ' + t('actCopy') }
  ] : null;
  /* layer 1 — page-level notification (no action buttons here — the page
   * Notification constructor cannot show them; the SW layer below can) */
  try {
    if (window.Notification && Notification.permission === 'granted') {
      new Notification(title, { body: body, tag: tag });
      shown = 'page';
    }
  } catch (eN) {}
  /* layer 2 — service-worker notification (constructor missing / threw).
   * v1.8.0: with a phone number it carries CALL and COPY buttons and the
   * number in notification.data, so a tap calls, a long-press copy works. */
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        await reg.showNotification(title, Object.assign(
          { body: body, tag: tag, icon: '/icon-192.png', badge: '/icon-192.png',
            vibrate: [280, 120, 280], data: { phone: opts.phone || '', tag: tag } },
          actions ? { actions: actions } : {}
        ));
        shown = shown === 'page' ? 'page+sw' : 'sw';
      }
    } catch (eS) {}
  }
  /* layer 3 — in-app banner + vibration: ALWAYS happens while the app is open */
  remBanner(title, body);
  remBuzz();
  if (opts.beep) remBeep();
  try { appLog('info', 'reminder fire: ' + shown + ' + banner (' + tag + ')'); } catch (eL) {}
  return shown;
}
/* screen wake lock while the TEST is pending — a screen-off phone freezes
 * page timers, so keeping the screen on makes the short test reliable */
let remWakeLock = null;
async function remWakeOn() {
  try {
    if (navigator.wakeLock && navigator.wakeLock.request && !remWakeLock) {
      remWakeLock = await navigator.wakeLock.request('screen').catch(() => null);
    }
  } catch (eW) {}
}
function remWakeOff() {
  try { if (remWakeLock && remWakeLock.release) remWakeLock.release(); } catch (eW) {}
  remWakeLock = null;
}

/* ── v1.5.2 — OFFLINE REMINDER SELF-TEST (Settings → Notifications) ────
 * Proves that THIS phone can fire its own reminders, using exactly the
 * same two channels the real class reminders use:
 *   • TimestampTrigger in the service worker (where supported) — exact
 *     timing, fires even with every tab closed and with no internet;
 *   • in-page timer — fires while the app is open, even offline.
 * Pick a delay (15 s … 5 min), arm it, and a live countdown shows when
 * it should appear; when the time passes the line flips to
 * “Fired ✓ — did the notification appear?”. Nothing here touches the
 * network: the school server plays no part, so the test proves the
 * OFFLINE half of the dual-channel reminder system. */
const LS_REM_TEST = 'rls_pwa_testrem_v1';
const REM_TEST_TAG = 'rls-test';
const REM_TEST_DELAYS = [[15, '15 s'], [30, '30 s'], [60, '1 min'], [120, '2 min'], [300, '5 min']];
let remTestDelaySec = 30;
let remTestFireTs = 0;
let remTestTimerIds = [];
let remTestTickId = null;

function remTestGet() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_REM_TEST) || 'null');
    if (v && Number(v.ts) > 0) return v;
  } catch (e) {}
  return null;
}
function remTestSave(ts) {
  try { localStorage.setItem(LS_REM_TEST, JSON.stringify({ ts: ts })); } catch (e) {}
}
function remTestClearStorage() {
  try { localStorage.removeItem(LS_REM_TEST); } catch (e) {}
}
function remTestFmtIn(s) {
  if (s >= 60) {
    const m = Math.floor(s / 60), r = s % 60;
    return r ? m + ' min ' + r + ' s' : m + ' min';
  }
  return s + ' s';
}
function remTestHhmmss(ts) {
  return new Date(ts).toLocaleTimeString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function remTestChipsRender() {
  const box = $('remTestChips');
  if (!box) return;
  box.innerHTML = REM_TEST_DELAYS.map((d) =>
    '<button class="chip' + (remTestDelaySec === d[0] ? ' on' : '') + '" data-sec="' + d[0] + '" type="button" dir="ltr">' +
    escapeHtml(d[1]) + '</button>'
  ).join('');
  box.querySelectorAll('.chip').forEach((b) => {
    b.addEventListener('click', () => {
      remTestDelaySec = Number(b.dataset.sec) || 30;
      remTestChipsRender();
    });
  });
}
/* paints the countdown / result line under the buttons; state comes from
 * the stored fire time (survives reloads — no fake “it works”) */
function remTestRender() {
  const box = $('remTestOut');
  const cancel = $('remTestCancel');
  if (!box) return;
  const rem = remTestGet();
  remTestFireTs = rem ? rem.ts : 0;
  if (cancel) cancel.style.display = (rem && remTestFireTs > Date.now()) ? '' : 'none';
  if (!rem) { box.style.display = 'none'; box.innerHTML = ''; return; }
  const trig = ttTriggersSupported();
  const at = remTestHhmmss(rem.ts);
  let html;
  if (remTestFireTs > Date.now()) {
    html = t('remTestArmed', { t: escapeHtml(at), s: escapeHtml(remTestFmtIn(Math.max(0, Math.ceil((remTestFireTs - Date.now()) / 1000)))) }) +
           '<div class="set-note" style="margin-top:5px">' + escapeHtml(t(trig ? 'remTestChanTrig' : 'remTestChanTimer')) + '</div>' +
           '<div class="set-note" style="margin-top:3px;opacity:.85">' + escapeHtml(t('remTestEvenHidden')) + '</div>';
  } else {
    html = t('remTestFired', { t: escapeHtml(at) });
  }
  box.innerHTML = html;
  box.style.display = 'block';
}
function remTestTickStart() {
  if (remTestTickId) { clearInterval(remTestTickId); remTestTickId = null; }
  remTestTickId = setInterval(() => {
    const rem = remTestGet();
    if (!rem) { clearInterval(remTestTickId); remTestTickId = null; return; }
    if (rem.ts > Date.now()) remTestRender();
    else { clearInterval(remTestTickId); remTestTickId = null; remTestRender(); }
  }, 1000);
}
async function remTestArm() {
  /* v1.5.3: iPhone/iPad in a normal Safari tab can NEVER show local
   * notifications — the app must be installed to the Home Screen first.
   * Opening the install steps is far more useful than a dead test. */
  if (detectIOS() && !isStandaloneLike()) { iosInstallDialog(); return; }
  if (!(window.Notification && Notification.permission === 'granted')) {
    toast(t('remTestNeedPerm'), 'warn');
    return;
  }
  const ts = Date.now() + remTestDelaySec * 1000;
  remTestSave(ts);
  remTestFireTs = ts;
  let chan = 'timer';
  /* channel 1 — SW trigger: exact, survives closed tabs, offline OK */
  try {
    if (ttTriggersSupported()) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        try {
          const old = await reg.getNotifications({ includeTriggered: true });
          old.forEach((n) => { if (n.tag === REM_TEST_TAG) n.close(); });
        } catch (eC) {}
        reg.showNotification(t('remTestNotifTitle'), {
          body: t('remTestNotifBody'),
          tag: REM_TEST_TAG,
          showTrigger: new TimestampTrigger(ts)
        });
        chan = 'trigger';
      }
    }
  } catch (e1) {}
  /* channel 2 — page timer as well: identical tag → de-duplicated where
   * the trigger also fired; it IS the channel on Android / iPhone.
   * v1.5.3: fires through remFireNow (notification + banner + vibration
   * + chime), so the test is ALWAYS visible even when the OS swallowed
   * the notification — “nothing happens” is no longer possible while
   * the app is open. */
  remAudioUnlock();                       /* unlock the chime inside this tap */
  remWakeOn();                            /* keep the screen on until it fires */
  remTestTimerIds.forEach((id) => { try { clearTimeout(id); } catch (eT) {} });
  remTestTimerIds = [
    setTimeout(() => {
      try { remFireNow(t('remTestNotifTitle'), t('remTestNotifBody'), REM_TEST_TAG, { beep: true }); } catch (eN) {}
      remWakeOff();
      remTestRender();
    }, Math.max(1000, ts - Date.now()))
  ];
  remTestRender();
  remTestTickStart();
  toast(t('remTestArmedToast', { s: remTestFmtIn(remTestDelaySec) }), 'ok');
  appLog('info', 'offline-reminder test armed +' + remTestDelaySec + ' s · channel=' + chan);
}
function remTestCancel() {
  remTestTimerIds.forEach((id) => { try { clearTimeout(id); } catch (eT) {} });
  remTestTimerIds = [];
  if (remTestTickId) { clearInterval(remTestTickId); remTestTickId = null; }
  remTestClearStorage();
  remTestFireTs = 0;
  remWakeOff();
  try {
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (!reg) return;
      reg.getNotifications({ includeTriggered: true }).then((ns) => {
        ns.forEach((n) => { if (n.tag === REM_TEST_TAG) n.close(); });
      }).catch(() => {});
    }).catch(() => {});
  } catch (eS) {}
  remTestRender();
}
/* reload / re-open: a pending test keeps counting, a past one shows the
 * result — the test NEVER silently pretends it fired */
function remTestRestore() {
  const rem = remTestGet();
  remTestTimerIds.forEach((id) => { try { clearTimeout(id); } catch (eT) {} });
  remTestTimerIds = [];
  if (!rem) { remTestRender(); return; }
  remTestFireTs = rem.ts;
  if (rem.ts > Date.now() + 500) {
    /* still pending: the SW trigger (if any) survived on its own; the
     * page timer must be re-created because the page was reloaded */
    remTestTimerIds = [
      setTimeout(() => {
        try { remFireNow(t('remTestNotifTitle'), t('remTestNotifBody'), REM_TEST_TAG, { beep: true }); } catch (eN) {}
        remWakeOff();
        remTestRender();
      }, Math.max(1000, rem.ts - Date.now()))
    ];
    remTestTickStart();
  } else if (rem.ts < Date.now() - 24 * 3600000) {
    remTestClearStorage();
  }
  remTestRender();
}
/* v1.5.3: what can THIS device actually do? Rendered under the test chips
 * so “nothing happens” is never a mystery — the line says exactly why. */
function isStandaloneLike() {
  return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
}
function remCapsRender() {
  const box = $('remTestCaps');
  if (!box) return;
  const ios = detectIOS();
  const standalone = isStandaloneLike();
  const notif = !!(window.Notification);
  const trig = ttTriggersSupported();
  const sw = 'serviceWorker' in navigator;
  let html = '';
  if (ios && !standalone) {
    /* Safari tab on iPhone/iPad: the platform blocks everything — the
     * ONLY fix is installing the app; make the line a tappable button */
    html = '<button class="chip" id="remCapsIosBtn" type="button">' + ico('alert') + escapeHtml(t('capsIosTab')) + '</button>';
    box.innerHTML = html;
    box.style.display = 'block';
    const b = $('remCapsIosBtn');
    if (b) b.addEventListener('click', iosInstallDialog);
    return;
  }
  if (!notif && !trig) {
    html = escapeHtml(t('capsNone'));
  } else {
    const bits = [];
    if (trig) bits.push(t('capsTrig'));
    else bits.push(t('capsTimer'));
    if (sw) bits.push(t('capsPush'));
    html = '<b>' + escapeHtml(t('capsThis')) + '</b> ' + bits.map(escapeHtml).join(' · ');
  }
  box.innerHTML = html;
  box.style.display = 'block';
}
$('remTestBtn').addEventListener('click', () => { try { remTestArm(); } catch (eB1) {} });
$('remTestCancel').addEventListener('click', () => { try { remTestCancel(); } catch (eB2) {} });
function _ttMin(v) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim());
  return m ? (Number(m[1]) * 60 + Number(m[2])) : -1;
}
function ttSavedLine(opts) {
  if (!opts || !opts.savedTs) return '';
  const d = new Date(opts.savedTs);
  const when = d.toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short' }) + ' ' +
               d.toLocaleTimeString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const txt = opts.offline ? t('myClOffline', { d: when }) : t('myClSaved', { d: when });
  return '<div class="tt-meta ' + (opts.offline ? 'off' : 'saved') + '">' +
         '<svg class="ic"><use href="#i-save"/></svg>' + escapeHtml(txt) + '</div>';
}
function myScheduleHtml(days, opts) {
  opts = opts || {};
  const todayNum = new Date().getDay();
  const names = TT_DAY_NAMES[LANG === 'ar' ? 'ar' : 'en'];
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
  /* v1.5.3: order days by their NEXT OCCURRENCE from today — today first,
   * then tomorrow, then the following days of the school week. The old
   * comparator sorted by raw day number, so on a Wednesday the list ran
   * Wed → Sun → Mon → Tue → Thu (jumping to Sunday right after today).
   * Now it runs Wed → Thu → Sun → Mon → Tue — a real calendar sequence. */
  const dayOff = (d) => (((Number(d.dayNum) || 0) - todayNum) + 7) % 7;
  const ordered = days.slice().sort((a, b) => dayOff(a) - dayOff(b));
  const out = ordered.map((d) => {
    const dayNum = Number(d.dayNum) || 0;
    const isToday = dayNum === todayNum;
    /* date label = the NEXT occurrence of that weekday (matches the order
     * above and the reminder arming logic): today → today, Thursday →
     * tomorrow, Sunday → NEXT week's Sunday when today is Wednesday */
    const base0 = new Date(); base0.setHours(0, 0, 0, 0);
    const dt = new Date(base0.getTime() + dayOff(d) * 86400000);
    const ddate = dt.toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short' });
    const sessions = (d.sessions || []).slice().sort((a, b) => _ttMin(a.time) - _ttMin(b.time));
    /* today: mark the class happening NOW and the NEXT one to start */
    let nowIdx = -1, nextIdx = -1;
    if (isToday) {
      sessions.forEach((s, i) => {
        const m = _ttMin(s.time);
        if (m >= 0 && m <= nowMin && nowMin < m + 45 && nowIdx === -1) nowIdx = i;
        if (m > nowMin && nextIdx === -1) nextIdx = i;
      });
    }
    const rows = sessions.map((s, i) => {
      const subj = (LANG === 'ar') ? (s.subjectAr || s.subject || '') : (s.subject || s.subjectAr || '');
      const badge = i === nowIdx ? '<span class="now">' + escapeHtml(t('myClNow')) + '</span>'
                  : i === nextIdx ? '<span class="next">' + escapeHtml(t('myClNext')) + '</span>' : '';
      /* v2.0.0 — special-teacher DUTY row: under the class line, the class
       * teacher's name + phone — one tap to CALL, one tap to COPY */
      let dutyHtml = '';
      if (s.duty) {
        const dph = String(s.duty.phone || '').replace(/[^+\d]/g, '');
        dutyHtml = '<div class="tt-duty">' +
          (dph
            ? '<a href="tel:' + escapeHtml(dph) + '" class="sp-tel" dir="ltr">📞 ' + escapeHtml(s.duty.phone) + '</a>' +
              '<button class="btn2" data-spcopy="' + escapeHtml(dph) + '" type="button">⧉ ' + escapeHtml(t('actCopy')) + '</button>'
            : '') +
          (s.duty.name ? '<span class="subtext">' + escapeHtml(t('spContact')) + ': <b>' + escapeHtml(s.duty.name) + '</b></span>' : '') +
          (!dph && !s.duty.name ? '<span class="subtext">' + escapeHtml(t('spNoPhone')) + '</span>' : '') +
          '</div>';
      }
      return '<div class="tt-row' + (i === nowIdx ? ' is-now' : i === nextIdx ? ' is-next' : '') + '">' +
             '<span class="tm">' + escapeHtml(fmtTime12(s.time)) + '</span>' +
             '<span class="sb">' + escapeHtml(subj) + '</span>' +
             badge +
             (s['class'] ? '<span class="cl">' + escapeHtml(s['class']) + '</span>' : '') +
             '</div>' + dutyHtml;
    }).join('');
    return '<div class="tt-day' + (isToday ? ' today' : '') + '">' +
           '<div class="tt-day-hd"><span class="dname">' + escapeHtml(names[dayNum] || d.day || '') + '</span>' +
           '<span class="ddate">' + escapeHtml(ddate) + '</span>' +
           (isToday ? '<span class="tdy">' + escapeHtml(t('myClToday')) + '</span>' : '') +
           '<span class="cnt">' + sessions.length + '</span></div>' +
           '<div class="tt-rows">' + (rows || '<div class="tt-empty">' + escapeHtml(t('myClNone')) + '</div>') + '</div></div>';
  }).join('');
  return ttSavedLine(opts) + out;
}
async function fetchMyTimetable() {
  const id = notifTeacherId();
  const nm = notifCurrentName();
  return notifyGet('action=mytimetable&id=' + encodeURIComponent(id) + '&name=' + encodeURIComponent(nm));
}
/* v1.5: ONE shared loader for the Settings card (#myClList) and the
 * home-screen modal (#msList) — cache-first:
 *   1) if this phone already saved a copy for THIS teacher → paint it
 *      instantly (with the "saved on this phone · updated …" line). It
 *      opens with zero waiting and works fully OFFLINE.
 *   2) then fetch fresh from the school in the background; on success the
 *      saved copy is replaced (and re-saved with a new timestamp).
 *   3) on failure the saved copy stays visible with an
 *      "offline — showing your saved timetable" note instead of an error. */
async function ttLoadInto(box, force) {
  if (!box) return;
  const id = notifTeacherId();
  const nm = notifCurrentName();
  if (!id && !nm) { box.innerHTML = '<div class="empty">' + escapeHtml(t('myClNeedId')) + '</div>'; return; }
  const who = id + '|' + nm;
  if (!force && box.dataset.who === who && box.dataset.done === '1') return;
  box.dataset.who = who;
  ttCacheClearIfTeacher(id);
  const cache = ttCacheGet();
  const cacheMine = !!(cache && String(cache.id || '') === String(id || ''));
  if (cacheMine) {
    /* v2.0.0: the DUTY classes ride in the shown schedule */
    box.innerHTML = myScheduleHtml(ttDaysWithDuty(cache.days), { savedTs: cache.ts });
    box.dataset.done = '1';
  } else {
    box.innerHTML = '<div class="empty">' + escapeHtml(t('myClLoading')) + '</div>';
  }
  try {
    /* 12 s race: if the school server is unreachable the saved copy keeps
     * the screen useful quickly, instead of a spinner hanging forever. */
    const r = await Promise.race([
      fetchMyTimetable(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 12000))
    ]);
    if (!r || !r.ok) throw new Error((r && r.error) || 'bad response');
    const days = (r && r.days) || [];
    if (!days.length) {
      /* v2.0.0 — a special teacher with NO own timetable sees their duty
       * classes AS their schedule (saved like any timetable, so the
       * offline reminders and the calendar file work the same way). */
      const dutyDays = ttDaysWithDuty([]);
      if (dutyDays.length) {
        ttCacheSet(id, dutyDays);
        try { ttScheduleLocalReminders(); } catch (eDS1) {}
        try { calMetaRefresh(); } catch (eDS2) {}
        box.innerHTML = myScheduleHtml(dutyDays, { savedTs: Date.now() });
        box.dataset.done = '1';
      } else if (!cacheMine) {
        box.innerHTML = '<div class="empty">' + escapeHtml(t('myClNone') + ((r && r.note) ? ' — ' + r.note : '')) + '</div>';
      }
      return;
    }
    ttCacheSet(id, days);
    /* v1.5.1: the saved copy changed → re-arm the offline reminders */
    try { ttScheduleLocalReminders(); } catch (eTT1) {}
    /* v1.8.0: refresh the school rules too (term/breaks may have moved with
       the timetable) — best-effort, never blocks the schedule painting */
    try { calMetaRefresh(); } catch (eTT2) {}
    /* v2.0.0: the DUTY classes ride in the shown schedule */
    box.innerHTML = myScheduleHtml(ttDaysWithDuty(days), { savedTs: Date.now() });
    box.dataset.done = '1';
  } catch (e) {
    if (!cacheMine) {
      box.innerHTML = '<div class="empty">' + escapeHtml(t('myClErr') + ((e && e.message) ? ' — ' + e.message : '')) + '</div>';
    } else if (force) {
      /* an explicit refresh failed → keep showing the saved copy, marked offline */
      box.innerHTML = myScheduleHtml(cache.days, { savedTs: cache.ts, offline: true });
    }
  }
}
async function notifMyClassesLoad(force) {
  await ttLoadInto($('myClList'), !!force);
}
/* ── v1.4.1: “My schedule” on the HOME screen — one tap, no settings.
 *    v1.4.2: fully theme-aware (uses the app's CSS variables — works in
 *    dark AND light themes), compact chip grid, 12-hour times. Same data
 *    as the Settings card, plus Refresh and the self-test button (no
 *    admin token — it only ever reaches this phone). ── */
function myScheduleModal() {
  if ($('msOv')) return;
  const ov = document.createElement('div');
  ov.id = 'msOv';
  ov.className = 'ms-ov';
  const card = document.createElement('div');
  card.className = 'ms-card';
  card.innerHTML =
    '<div class="ms-hd">' +
      '<svg class="ic"><use href="#i-clock"/></svg>' +
      '<b style="flex:1">' + escapeHtml(t('mySchedTitle')) + '</b>' +
      '<button id="msClose" class="bclose" type="button">✕</button>' +
    '</div>' +
    '<div id="msList" class="ms-list"><div class="empty">' + escapeHtml(t('myClLoading')) + '</div></div>' +
    /* v2.0.0: the two calendar buttons EVERY teacher asked to SEE —
     * add-all and remove-all, one tap each, right on the schedule */
    '<div class="ms-foot" style="margin-bottom:6px;display:flex;gap:8px">' +
      '<button id="msAddAll" class="btn2 primary" type="button" style="flex:1.4"><svg class="ic"><use href="#i-cal"/></svg> ' + escapeHtml(t('calAddShort')) + '</button>' +
      '<button id="msRemoveAll" class="btn2" type="button" style="flex:1"><svg class="ic"><use href="#i-trash"/></svg> ' + escapeHtml(t('calRemoveShort')) + '</button>' +
    '</div>' +
    '<div class="ms-foot">' +
      '<button id="msRefresh" class="btn2" type="button" style="flex:1"><svg class="ic"><use href="#i-refresh"/></svg> ' + escapeHtml(t('myClRefresh')) + '</button>' +
      '<button id="msTest" class="btn2" type="button" style="flex:1"><svg class="ic"><use href="#i-flask"/></svg> ' + escapeHtml(t('myClTestLbl')) + '</button>' +
    '</div>';
  ov.appendChild(card);
  document.body.appendChild(ov);
  $('msClose').addEventListener('click', () => { try { ov.remove(); } catch (e) {} });
  ov.addEventListener('click', (e2) => { if (e2.target === ov) { try { ov.remove(); } catch (e) {} } });
  $('msRefresh').addEventListener('click', () => loadMyScheduleBox(true));
  $('msTest').addEventListener('click', () => notifTestReminder('msTest'));
  /* v2.0.0: add-all / remove-all straight from the schedule — the same
   * one-file engine the settings card and the calendar modal use */
  $('msAddAll').addEventListener('click', () => { try { ttExportIcs(); } catch (eAa) {} });
  $('msRemoveAll').addEventListener('click', () => { try { ttExportIcsRemove(); } catch (eRa) {} });
  loadMyScheduleBox(true);
}
/* home-screen button — one tap from the main view; asks for the teacher
 * code once if this phone has none yet */
$('mySchedBtn').addEventListener('click', () => {
  if (!notifTeacherId() && !notifCurrentName()) { teacherCodeDialog(() => myScheduleModal()); return; }
  myScheduleModal();
});
/* v1.5: the modal now uses the SAME cache-first loader as the settings
 * card — opens instantly from the saved copy, refreshes in background. */
async function loadMyScheduleBox(force) {
  await ttLoadInto($('msList'), !!force);
}
/* ── v1.2 admin: schedule tomorrow's class reminders for everyone ── */
async function notifScheduleReminders() {
  const btn = $('notifRemindBtn');
  const token = $('notifToken').value.trim();
  if (!token) return notifOutMsg(t('notifNeedToken'));
  btn.disabled = true;
  notifOutMsg(t('notifSending'));
  try {
    const r = await notifyPost({ action: 'sendclassreminders', token: token });
    if (r && r.disabled) return notifOutMsg(t('wsDisabledNote'));
    if (!r || !r.ok) return notifOutMsg(notifErrHint((r && r.error) || t('notifFail')));
    if (r.already) notifOutMsg(t('myClAlready', { d: r.date || '' }));
    else notifOutMsg(t('myClSched', { n: String(r.scheduled || 0), t: String(r.teachers || 0), d: r.date || '' }));
  } catch (e) {
    notifOutMsg(t('notifFail') + ' — ' + (e && e.message ? e.message : e));
  }
  btn.disabled = false;
}
$('notifRemindBtn').addEventListener('click', notifScheduleReminders);
$('myClRefresh').addEventListener('click', () => { notifMyClassesLoad(true); try { specialRefresh(); } catch (eSpR) {} });

/* ── v1.2: teacher-facing test — sends the REAL class-reminder message
 *    for their next upcoming lesson right now. Works even on a day with
 *    no classes (Friday): it previews exactly what next week looks like. ── */
async function notifTestReminder(btnId) {
  const btn = btnId ? $(btnId) : $('myClTestBtn');
  if (!btn) return;
  btn.disabled = true;
  try {
    const r = await notifyPost({ action: 'testreminder', id: notifTeacherId(), name: notifCurrentName() });
    if (!r || !r.ok) throw new Error((r && r.error) || 'bad response');
    toast(t('myClTestSent'), 'ok');
    appLog('info', 'notify: test reminder sent' + (r.next ? ' (next lesson ' + r.next + ')' : ''));
  } catch (e) {
    /* v1.4.3 — clear, actionable hints: no device answered / old backend
       still asking for the admin token on tests */
    const m = String((e && e.message) || e);
    toast(m.indexOf('0 recipients') !== -1 ? t('notifZeroHint')
      : /token/i.test(m) ? t('notifTestOldBackend')
      : t('notifFail') + ' — ' + m, 'er');
  }
  btn.disabled = false;
}
$('myClTestBtn').addEventListener('click', () => notifTestReminder());

/* ── v1.2 admin: preview the exact messages that WOULD be scheduled ── */
function notifTodayIso() {
  const d = new Date();
  return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
}
async function notifPreviewReminders() {
  const btn = $('notifPreviewBtn');
  const token = $('notifToken').value.trim();
  if (!token) return notifOutMsg(t('notifNeedToken'));
  btn.disabled = true;
  notifOutMsg(t('notifSending'));
  try {
    let pv = '';
    try { pv = String($('notifPreviewDate').value || ''); } catch (e0) {}
    const r = await notifyGet('action=previewreminders&token=' + encodeURIComponent(token) +
                              (/^\d{4}-\d{2}-\d{2}$/.test(pv) ? '&date=' + encodeURIComponent(pv) : ''));
    if (!r || !r.ok) return notifOutMsg(notifErrHint((r && r.error) || t('notifFail')));
    const items = r.items || [];
    if (!items.length) notifOutMsg(t('notifPreviewNone', { d: r.date || '' }));
    else {
      const rows = items.slice(0, 60).map((it) =>
        '<div class="nq-row"><b>' + escapeHtml(fmtTime12(it.time || '')) + '</b> — ' + escapeHtml(it.message || '') +
        ' <span style="opacity:.65">· ' + escapeHtml(it.teacher || '') +
        (it.id ? ' (' + escapeHtml(it.id) + ')' : '') + '</span></div>').join('');
      const more = items.length > 60 ? '<div class="nq-row" style="opacity:.65">… +' + (items.length - 60) + '</div>' : '';
      notifOutMsg('<b>' + escapeHtml(t('notifPreviewCount', { n: String(items.length), d: r.date || '', min: String(r.minutes || 3) })) + '</b>' + rows + more);
    }
  } catch (e) {
    notifOutMsg(t('notifFail') + ' — ' + (e && e.message ? e.message : e));
  }
  btn.disabled = false;
}
/* ── v1.2 admin: force-schedule TODAY's remaining classes right now
 *    (ignores the done-map — the "push my schedule to OneSignal" test) ── */
async function notifForceReminders() {
  const btn = $('notifForceBtn');
  const token = $('notifToken').value.trim();
  if (!token) return notifOutMsg(t('notifNeedToken'));
  btn.disabled = true;
  notifOutMsg(t('notifSending'));
  try {
    const r = await notifyPost({ action: 'sendclassreminders', token: token, date: notifTodayIso(), force: true });
    if (r && r.disabled) return notifOutMsg(t('wsDisabledNote'));
    if (!r || !r.ok) return notifOutMsg(notifErrHint((r && r.error) || t('notifFail')));
    notifOutMsg(t('myClSched', { n: String(r.scheduled || 0), t: String(r.teachers || 0), d: r.date || '' }));
  } catch (e) {
    notifOutMsg(t('notifFail') + ' — ' + (e && e.message ? e.message : e));
  }
  btn.disabled = false;
}
$('notifPreviewBtn').addEventListener('click', notifPreviewReminders);
$('notifForceBtn').addEventListener('click', notifForceReminders);

/* ── v1.4 admin: the WEEK ENGINE — see what is scheduled, build/rebuild ── */
async function notifWeekStatus() {
  const btn = $('wsStatusBtn');
  const token = $('notifToken').value.trim();
  if (!token) return notifOutMsg(t('notifNeedToken'));
  btn.disabled = true;
  notifOutMsg(t('notifSending'));
  try {
    const r = await notifyGet('action=weekstatus&token=' + encodeURIComponent(token));
    if (!r || !r.ok) return notifOutMsg(notifErrHint((r && r.error) || t('notifFail')));
    const st = r.state || {};
    const pw = r.perWeek || {};
    const cnt = (w) => String(pw[w] || 0);
    const lines = [
      '<b>Week ' + escapeHtml(r.week || '') + '</b> · engine ' + escapeHtml(r.engine || '') +
        (r.tickInstalled ? '' : ' — ⚠ wsTick trigger NOT installed (run setupWeekScheduleTriggers once)'),
      'active week: <b>' + escapeHtml(r.activeWeek || r.week || '') + '</b> · next: <b>' + escapeHtml(r.nextWeek || '') + '</b>',
      'subscribed: <b>' + String(r.subscribed || 0) + '</b> · digest ' + escapeHtml(fmtTime12(r.digestTime)) +
        ' · reminder −' + String(r.reminderMinutes || 0) + ' min',
      'this week ' + escapeHtml(r.week || '') + ': <b>' + cnt(r.week) + '</b> scheduled · next week ' +
        escapeHtml(r.nextWeek || '') + ': <b>' + cnt(r.nextWeek) + '</b>',
      'failed ' + String((r.counts && r.counts.failed) || 0) + ' · sent ' + String((r.counts && r.counts.sent) || 0) +
        ' · canceled ' + String((r.counts && r.counts.canceled) || 0),
      'state: ' + escapeHtml(String(st.status || '')) +
        (String(st.status) === 'building' ? ' (' + String(st.cursor || 0) + '/' + String(r.subscribed || 0) + ' teachers)' : '') +
        (st.builtAt ? ' · built ' + escapeHtml(String(st.builtAt).slice(0, 16).replace('T', ' ')) : '')
    ];
    (r.events || []).slice(0, 8).forEach((e1) => lines.push('<span style="opacity:.7">' + escapeHtml(e1) + '</span>'));
    notifOutMsg(lines.map((l) => '<div class="nq-row">' + l + '</div>').join(''));
  } catch (e) {
    notifOutMsg(t('notifFail') + ' — ' + (e && e.message ? e.message : e));
  }
  btn.disabled = false;
}
async function notifWeekBuild(next) {
  const btn = $('wsBuildBtn');
  const btn2 = $('wsBuildNextBtn');
  const token = $('notifToken').value.trim();
  if (!token) return notifOutMsg(t('notifNeedToken'));
  if (btn) btn.disabled = true;
  if (btn2) btn2.disabled = true;
  notifOutMsg(t('notifSending'));
  try {
    /* v1.4.1: next=1 works on ANY day — it always means the COMING
     * Sunday-start week, and the build finishes by itself. */
    const r = await notifyPost({ action: 'buildweek', token: token, next: next ? '1' : '', force: '1' });
    if (!r || !r.ok) return notifOutMsg(notifErrHint((r && r.error) || t('notifFail')));
    const wk = r.week || '';
    const head = t('wsBuildStarted', { w: wk });
    notifOutMsg(head + '<div class="nq-row">' + t('wsPlanFetching') + '</div>');
    /* v1.4.2: SHOW the created messages right here — twice, so the
     * batches that finish a few seconds apart are both visible. No
     * OneSignal dashboard needed; the same list is in the Scheduled tab. */
    const pull = async () => {
      try {
        const pl = await notifyGet('action=weekplan&token=' + encodeURIComponent(token) +
                                   '&week=' + encodeURIComponent(wk));
        if (pl && pl.ok) notifOutMsg(head + notifWeekPlanHtml(pl));
      } catch (e) { /* keep the build-started message */ }
    };
    setTimeout(pull, 6000);
    setTimeout(pull, 30000);
  } catch (e) {
    notifOutMsg(t('notifFail') + ' — ' + (e && e.message ? e.message : e));
  }
  if (btn) btn.disabled = false;
  if (btn2) btn2.disabled = false;
}
/* v1.4.2: render one week's scheduled pushes (12-hour times) — what the
 * Week engine created, exactly as OneSignal will fire it. */
function notifWeekPlanHtml(pl) {
  const items = pl.items || [];
  if (!items.length) return '<div class="nq-row">' + escapeHtml(t('wsPlanNone', { w: pl.week || '' })) + '</div>';
  const rows = items.slice(0, 40).map((it) =>
    '<div class="nq-row"><b>' + escapeHtml(fmtTime12(it.time || '')) + '</b> · ' + escapeHtml(it.date || '') +
    ' — ' + escapeHtml(it.message || '') +
    ' <span style="opacity:.65">· ' + escapeHtml(it.name || it.teacher || '') +
    ' (' + escapeHtml(it.type || '') + (it.status ? ' · ' + it.status : '') + ')</span></div>').join('');
  const more = items.length > 40 ? '<div class="nq-row" style="opacity:.65">… +' + (items.length - 40) + '</div>' : '';
  return '<b>' + escapeHtml(t('wsPlanCount', { n: String(pl.count || items.length), w: pl.week || '' })) + '</b>' + rows + more;
}
/* the one-line summary of the school rules currently applied to the file */
function calRulesText() {
  const alarm = ttAlarmSessions();
  if (!alarm.length) return '';
  const shifts = alarm.map((a) => a.shift);
  const baseShift = Math.min.apply(null, shifts);
  const hasBreakShift = shifts.some((s) => s !== baseShift);
  const term = calTermEnd();
  return t('calRules', {
    r: String(baseShift),
    brk: hasBreakShift ? ' + ' + t('breakBefore') : '',
    d: term.end.toLocaleDateString(LANG === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  });
}
$('wsStatusBtn').addEventListener('click', notifWeekStatus);
$('wsBuildBtn').addEventListener('click', () => notifWeekBuild(false));
$('wsBuildNextBtn').addEventListener('click', () => notifWeekBuild(true));

/* ── v1.3: teacher-code input in Settings — the code is VERIFIED against
 *    the Teacher sheet before it is saved; wrong codes are rejected here
 *    instead of silently breaking the classes/reminders later ── */
let notifIdBusy = false;
async function notifIdSave() {
  if (notifIdBusy) return;
  let v = '';
  try { v = String($('notifTeacherId').value || '').trim(); } catch (e) {}
  const cur = notifTeacherId();
  if (!v) {
    if (cur) notifClearCode();
    notifIdStatShow();
    notifSyncIdentity();
    return;
  }
  if (cur && v.toLowerCase() === cur.toLowerCase()) { notifIdStatShow(); return; }
  notifIdBusy = true;
  notifIdStatShow('', t('tcChecking'));
  const r = await notifVerifyCode(v);
  notifIdBusy = false;
  if (r && r.ok && r.verified) {
    notifSaveCode(r.id || v, r.name || '', true);
    notifIdStatShow('ok');
    return;
  }
  if (r && r.offline) {
    notifSaveCode(v, '', false);
    notifIdStatShow('', t('tcOffline'));
    return;
  }
  /* wrong code (or old backend) → keep the previous value on the phone */
  try { $('notifTeacherId').value = cur; } catch (e2) {}
  notifIdStatShow('er', r && r.oldBackend ? t('tcOldBackend') : t('tcBad'));
}
$('notifTeacherId').addEventListener('change', notifIdSave);
$('notifTeacherId').addEventListener('blur', notifIdSave);

/* ── v1.8.0: copy helper — shared by notification actions, the admin
 *    phone list and the deep link the worker opens when no window existed ── */
function copyPhone(p) {
  const num = String(p || '').trim();
  if (!num) return;
  const done = () => { try { toast(t('copied'), 'ok'); } catch (e) {} };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(num).then(done).catch(() => copyPhoneFallback(num, done));
      return;
    }
  } catch (e) {}
  copyPhoneFallback(num, done);
}
function copyPhoneFallback(num, done) {
  try {
    const ta = document.createElement('textarea');
    ta.value = num; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
    if (typeof done === 'function') done();
  } catch (e) {}
}
/* worker → page: the “Copy” button on a class-reminder notification */
try {
  navigator.serviceWorker.addEventListener('message', (ev) => {
    const d = ev && ev.data;
    if (d && d.type === 'copy-phone' && d.phone) copyPhone(d.phone);
  });
} catch (eSw) {}
/* deep link the worker opens when no window was open: /#copy=<number> */
(function () {
  try {
    const m = /^#copy=(.+)$/.exec(location.hash || '');
    if (m) { copyPhone(decodeURIComponent(m[1])); history.replaceState(null, '', location.pathname + location.search); }
  } catch (e) {}
})();

/* ── v1.8.0: the teacher's phone number — Settings row ── */
function notifPhoneSave() {
  const el = $('notifPhone');
  if (!el) return;
  const st = $('notifPhoneStat');
  const show = (txt, kind) => {
    if (!st) return;
    st.style.display = txt ? 'block' : 'none';
    st.textContent = txt;
    st.style.color = kind === 'ok' ? 'var(--gn)' : kind === 'er' ? 'var(--rd)' : 'var(--t1)';
  };
  const p = String(el.value || '').trim();
  if (!p) { phoneSet(''); show('', ''); return; }
  if (!phoneValid(p)) { show(t('phBad'), 'er'); return; }
  phoneSet(p.replace(/[\s\-().]/g, ''));
  phoneSyncServer('settings');
  phoneTagOneSignal();
  try { ttScheduleLocalReminders(); } catch (eR) {}   /* reminders now carry the number */
  show(t('phSaved'), 'ok');
  appLog('info', 'phone number saved on this phone');
}
$('notifPhoneSave').addEventListener('click', notifPhoneSave);
$('notifPhone').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); notifPhoneSave(); } });

/* ── v1.9.0: reminder times — the teacher manages the 3 / 10 minutes ── */
$('remLeadSave').addEventListener('click', () => {
  const a = $('remLeadNormal'), b = $('remLeadBrk'), c = $('remLeadBeforeBreak'), st = $('remLeadStat');
  const termEl = $('remTermEnd');
  const show = (txt, ok) => { if (!st) return; st.style.display = 'block'; st.textContent = txt; st.style.color = ok ? 'var(--gn)' : 'var(--rd)'; };
  const n = Math.round(Number(a && a.value));
  const brk = Math.round(Number(b && b.value));
  const before = Math.round(Number(c && c.value));
  const termVal = termEl ? String(termEl.value || '').trim() : '';
  if (!isFinite(n) || n < 0 || n > 120 || !isFinite(brk) || brk < 0 || brk > 120 || !isFinite(before) || before < 0 || before > 120) {
    show(LANG === 'ar' ? 'أدخل أرقامًا بين 0 و 120 دقيقة.' : 'Enter minutes between 0 and 120.', false);
    return;
  }
  if (termVal && !/^\d{4}-\d{2}-\d{2}$/.test(termVal)) {
    show(LANG === 'ar' ? 'تاريخ نهاية الترم غير صحيح.' : 'Invalid term end date.', false);
    return;
  }
  remLeadSet(n, brk, before);
  termEndSet(termVal || defaultTermEndIso());
  try { localStorage.removeItem(LS_TT_ICS); localStorage.removeItem(LS_TT_ICS_ST); } catch (eX) {}
  try { remLeadUiLoad(); } catch (eL) {}
  try { ttRender(); } catch (eR) {}
  try { ttScheduleLocalReminders(); } catch (eS) {}
  try { renderCalUpdBanner(); } catch (eB) {}
  show((LANG === 'ar'
    ? `تم الحفظ ✓ — العادي ${n} د، بعد الفسحة ${brk} د، قبل الفسحة/الصلاة ${before} د. نهاية الترم: ${termEndGet()}. أعد تصدير ملف التقويم لتطبيق التغيير.`
    : `Saved ✓ — Normal ${n} min, after break ${brk} min, before prayer/break ${before} min. Term end: ${termEndGet()}. Re-export the calendar file to apply.`), true);
  appLog('info', 'reminder lead saved: normal=' + n + ' min, after-break=' + brk + ' min, before-break=' + before + ' min, termEnd=' + termEndGet());
});

$('calUpdBtn').addEventListener('click', () => { try { ttExportIcsUpdate(); } catch (eU) {} });
$('calRemoveBtn').addEventListener('click', () => { try { ttExportIcsRemove(); } catch (eR) {} });

/* ── v1.8.0: admin — teachers' phone numbers (tap to call, one tap to copy) ── */
function notifPhonesView() {
  const out = $('notifOut');
  const token = String(($('notifToken') && $('notifToken').value) || '').trim();
  out.style.display = 'block';
  out.innerHTML = '<b>' + escapeHtml(t('phonesTitle')) + '</b><div style="opacity:.7">…</div>';
  notifyGet('action=phonelist&token=' + encodeURIComponent(token)).then((r) => {
    if (!r || !r.ok || !Array.isArray(r.items)) {
      out.innerHTML = '<div style="color:#b3261e">' + escapeHtml(t('phonesErr')) + '</div>';
      return;
    }
    if (!r.items.length) {
      out.innerHTML = '<div style="opacity:.75">' + escapeHtml(t('phonesNone')) + '</div>';
      return;
    }
    const rows = r.items.map((it) => {
      const ph = String(it.phone || '').replace(/[^+\d]/g, '');
      return '<div class="nq-row" style="display:flex;gap:10px;align-items:center">' +
        '<span style="flex:1">' + escapeHtml(it.name || it.id || '') + '</span>' +
        '<a href="tel:' + escapeHtml(ph) + '" style="font-weight:800;direction:ltr">' + escapeHtml(it.phone || '') + '</a>' +
        '<button class="btn2" data-copy="' + escapeHtml(ph) + '" style="padding:4px 12px">⧉</button>' +
        '</div>';
    }).join('');
    out.innerHTML = '<b>' + escapeHtml(t('phonesTitle')) + '</b>' + rows;
    Array.prototype.forEach.call(out.querySelectorAll('[data-copy]'), (b) => {
      b.addEventListener('click', () => copyPhone(b.getAttribute('data-copy') || ''));
    });
  }).catch(() => { out.innerHTML = '<div style="color:#b3261e">' + escapeHtml(t('phonesErr')) + '</div>'; });
}
$('notifPhonesBtn').addEventListener('click', notifPhonesView);

/* ── v1.9.0: admin — designate SPECIAL teachers by their code ──
 * A special teacher is responsible for up to 3 classes. Their phone shows
 * the classes with each class teacher's name + phone (call / copy), their
 * reminders fire per class at the class time with the contact attached,
 * and the calendar file includes the duty classes. Leave the classes
 * empty to remove the designation. */
function notifSpecialListHtml(items) {
  if (items && items.length) {
    return items.map((it) => {
      return '<div class="nq-row" style="display:flex;gap:10px;align-items:center">' +
        '<span style="flex:1">' + escapeHtml(t('admSpecialRow', { id: String(it.id || ''), c: String((it.classes || []).join(', ')) })) + '</span>' +
        '</div>';
    }).join('');
  }
  return '<div class="set-note" style="opacity:.8">' + escapeHtml(t('admSpecialNone')) + '</div>';
}
function notifSpecialAdmin() {
  const out = $('notifOut');
  const token = String(($('notifToken') && $('notifToken').value) || '').trim();
  out.style.display = 'block';
  out.innerHTML = '<b>' + escapeHtml(t('admSpecialHd')) + '</b><div style="opacity:.7">…</div>';
  notifyGet('action=speciallist&token=' + encodeURIComponent(token)).then((r) => {
    out.innerHTML = '<b>' + escapeHtml(t('admSpecialHd')) + '</b>' +
      '<div class="set-note" style="margin-top:4px">' + escapeHtml(t('admSpecialIntro')) + '</div>' +
      '<input type="text" id="spAdmId" placeholder="' + escapeHtml(t('admSpecialPh')) + '" autocomplete="off" spellcheck="false" dir="ltr">' +
      '<input type="text" id="spAdmCls" placeholder="' + escapeHtml(t('admSpecialClsPh')) + '" autocomplete="off" spellcheck="false" dir="ltr" style="margin-top:6px">' +
      '<div class="set-actions" style="margin-top:6px"><button class="btn2 primary" id="spAdmSave" type="button"><svg class="ic"><use href="#i-check"/></svg> ' + escapeHtml(t('admSpecialSave')) + '</button></div>' +
      '<div id="spAdmStat" class="set-note" style="display:none;margin-top:5px;font-weight:600"></div>' +
      '<div id="spAdmList" style="margin-top:8px">' + notifSpecialListHtml(r && r.ok ? r.items : null) + '</div>';
    const stat = $('spAdmStat');
    const show = (txt, ok) => {
      stat.style.display = 'block';
      stat.textContent = txt;
      stat.style.color = ok ? 'var(--gn)' : 'var(--rd)';
    };
    $('spAdmSave').addEventListener('click', () => {
      const id = String($('spAdmId').value || '').trim();
      const classes = String($('spAdmCls').value || '').trim();
      if (!id) { show(t('admSpecialPh'), false); return; }
      const clsArr = classes.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 6);
      notifyGet('action=setspecial&token=' + encodeURIComponent(token) + '&id=' + encodeURIComponent(id) +
                '&classes=' + encodeURIComponent(clsArr.join(','))).then((r2) => {
        if (r2 && r2.ok) {
          show(clsArr.length ? t('admSpecialSaved', { id: id, c: clsArr.join(', ') }) : t('admSpecialCleared', { id: id }), true);
          appLog('info', 'special teacher saved: ' + id + ' → ' + (clsArr.join(', ') || '(none)'));
          try { $('spAdmList').innerHTML = notifSpecialListHtml(r2.items); } catch (eL) {}
          try { specialRefresh(); } catch (eS) {}   /* this phone may BE that teacher */
        } else {
          show(t('admSpecialErr'), false);
        }
      }).catch(() => show(t('admSpecialErr'), false));
    });
  }).catch(() => {
    out.innerHTML = '<b>' + escapeHtml(t('admSpecialHd')) + '</b><div style="color:#b3261e">' + escapeHtml(t('admSpecialErr')) + '</div>';
  });
}
$('notifSpecialBtn').addEventListener('click', notifSpecialAdmin);

/* v1.1.2 — diagnose: runs every check that can block notifications and
 * prints the report right on the phone, so nothing stays hidden. */
function notifErrHint(msg) {
  const s = String(msg || '');
  return s + (s.indexOf('Unknown action') !== -1 ? ' ·' + t('notifOldBackend') : '');
}
async function notifDiag() {
  const box = $('notifDiagOut');
  box.style.display = 'block';
  box.innerHTML = '<b>' + escapeHtml(t('diagHd')) + '</b><div style="opacity:.75">…</div>';
  const lines = []; const errs = []; let nOk = 0, nErr = 0;
  const add = (kind, txt) => {
    const mark = kind === 'ok' ? '✓ ' : kind === 'er' ? '✗ ' : '· ';
    const col = kind === 'er' ? ' style="color:#b3261e"' : kind === 'ok' ? '' : ' style="opacity:.75"';
    lines.push('<div' + col + '><b>' + mark + '</b>' + escapeHtml(txt) + '</div>');
    if (kind === 'ok') nOk++;
    if (kind === 'er') { nErr++; errs.push(String(txt).slice(0, 90)); }
  };
  const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));
  const isIos = detectIOS();
  const standalone = isStandaloneLike();
  add(notifSecure() ? 'ok' : 'er', notifSecure() ? t('diagHttpsOk') : t('diagHttpsBad'));
  let perm = 'unsupported';
  try { perm = window.Notification ? Notification.permission : 'unsupported'; } catch (e1) { perm = 'unsupported'; }
  /* v1.6.0: the permission was never "asked" by Diagnose — so the same
   * "subscription MISSING — press Allow" line came back forever. Diagnose is
   * a tap, which is exactly what the browser needs to show the Allow
   * prompt, so it asks right here when permission has never been decided. */
  if (perm === 'default' && notifSecure() && !(isIos && !standalone)) {
    try {
      const OSx = await Promise.race([loadOneSignal(), timeout(12000)]);
      await OSx.Notifications.requestPermission();
    } catch (eAsk) {}
    try { perm = window.Notification ? Notification.permission : 'unsupported'; } catch (e1b) {}
    appLog('info', 'diagnose: permission asked from the tap → ' + perm);
  }
  if (perm === 'granted') add('ok', t('diagPermGranted'));
  else if (perm === 'default') add('na', t('diagPermDefault'));
  else add('er', t('diagPermDenied'));
  if (isIos && !standalone) add('er', t('diagIosHint'));
  const tid = notifTeacherId();
  const tidNm = notifVerifiedName();
  add(tid ? 'ok' : 'na', tid ? ('Teacher code: ' + tid + (tidNm ? ' · ' + tidNm : ' · ' + t('tcStatUnver'))) : t('diagNoTid'));

  /* ── push subscription: read the REAL browser state, repair if lost ── */
  let st = await notifRealState();
  let sdkFailed = false;
  if (perm !== 'denied' && notifSecure() && !st.osLoaded && !(isIos && !standalone)) {
    try { await Promise.race([loadOneSignal(), timeout(12000)]); }
    catch (eL) { sdkFailed = true; add('er', t('diagSdkNotLoaded')); }
    st = await notifRealState();
  }
  let repaired = false;
  if (perm === 'granted' && st.osLoaded && !st.disabledByUser && (!st.osOpted || !st.osSubId)) {
    try {
      await notifSyncIdentity();
      const ps = window.OneSignal.User.pushSubscription;
      try { if (ps && !ps.optedIn) ps.optIn(); } catch (eO) {}
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const p2 = window.OneSignal.User.pushSubscription;
        if (p2 && p2.optedIn && p2.id) break;
      }
    } catch (eR) {}
    st = await notifRealState();
    repaired = st.osOpted && !!st.osSubId;
  }
  if (!st.osLoaded && !sdkFailed && perm !== 'denied') add('na', t('diagSdkNotLoaded'));
  if (st.osLoaded) add(st.osId ? 'ok' : 'na', st.osId ? ('OneSignal ID: ' + st.osId) : t('diagOsNoId'));
  if (st.disabledByUser) add('na', t('diagSubOffByUser'));
  else if (st.osOpted && st.osSubId) {
    add('ok', repaired ? t('diagSubRepaired') : t('diagSubOk', { id: st.osSubId }));
  } else if (st.browserSub && perm === 'granted') {
    add('ok', t('diagSubBrowser', { h: st.endpoint || 'push service' }));
  } else if (perm === 'default') {
    add('na', t('diagSubWait'));
  } else {
    add('er', t('diagSubNo'));
  }
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    const urls = regs.map((r) => (((r.active || r.installing || r.waiting || {}).scriptURL || '?').split('/').pop()));
    add(regs.length ? 'ok' : 'er', t('diagSwOk', { n: String(regs.length), urls: urls.join(', ') || '—' }));
  } catch (e4) { add('er', t('diagSwMissing')); }
  try {
    const cfg = await Promise.race([notifyGet('action=config'), timeout(15000)]);
    if (cfg && cfg.ok) {
      add('ok', t('diagBackendOk', { v: cfg.version || '?', app: cfg.appIdSet ? '✓' : '✗', rk: cfg.restKeySet ? '✓' : '✗' }));
      if (!cfg.restKeySet) add('er', t('diagNoRestKey'));
    } else {
      add('er', notifErrHint((cfg && cfg.error) || 'bad response'));
    }
  } catch (e5) { add('er', t('diagBackendErr', { e: (e5 && e5.message) || 'network error' })); }
  /* v1.2.1: prove the FULL chain on the server */
  try {
    const wr = await Promise.race([notifyGet('action=whoami&id=' + encodeURIComponent(tid) + '&name=' + encodeURIComponent(notifCurrentName())), timeout(15000)]);
    if (wr && wr.ok) {
      if (!wr.found) add('er', t('diagSheetNone'));
      else {
        add(wr.oneSignalIdSaved ? 'ok' : 'er',
            wr.oneSignalIdSaved ? t('diagSheetOk', { d: String(wr.lastSeen || '').replace('T', ' ').slice(0, 16) || '?' }) : t('diagSheetNoOsid'));
        add('na', t('diagAlias', { a: wr.alias || '', fb: wr.aliasLegacy ? (' + ' + wr.aliasLegacy) : '' }));
        const tt = wr.timetable || {};
        add(tt.linked ? 'ok' : 'er', tt.linked ? t('diagTtLinked', { id: tt.teacherId || '?', n: String(tt.sessions || 0) }) : t('diagTtNone'));
        if (tt.next) add('ok', t('diagTtNext', { x: tt.next }));
      }
    }
  } catch (e7) { add('er', t('diagSheetErr', { e: (e7 && e7.message) || 'network error' })); }
  /* ── offline reminders (the phone side) ── */
  try { await ttScheduleLocalReminders(); } catch (eT0) {}
  const rem = ttRemGet();
  const upc = rem && rem.list ? rem.list.filter((r) => r.ts > Date.now()) : [];
  if (upc.length) {
    const nx = upc[0];
    add('ok', t('diagRemArmed', { n: String(upc.length), x: diagFmtTime(nx.ts).slice(0, 11) + ' · ' + ttRemindBody(nx) }));
  } else {
    add(ttCacheGet() ? 'na' : 'er', t(ttCacheGet() ? 'diagRemNoneUp' : 'diagRemNoCache'));
  }
  add('na', t('diagPeriodic', { s: ttPeriodicState || (('periodicSync' in ServiceWorkerRegistration.prototype) ? 'ready' : 'not supported on this browser') }));
  add('na', t('diagCal'));
  /* v1.8.0: what the calendar-alarms state is on this phone */
  try {
    const stIcs = icsStateGet();
    if (stIcs && stIcs.uids && stIcs.uids.length) {
      add('na', t('diagIcsState', { n: String(stIcs.uids.length), f: icsStale() ? t('diagIcsStale') : t('diagIcsFresh') }));
    } else {
      add('na', t('diagIcsNone'));
    }
  } catch (eDI) {}
  add(notifIsOn() ? 'ok' : 'na', t('diagLocalOn') + ': ' + (notifIsOn() ? 'ON' : 'OFF') + (notifIsOn() ? '' : ' — ' + t('diagSwitchHint')));
  box.innerHTML = '<b>' + escapeHtml(t('diagHd')) + '</b>' + lines.join('');
  appLog(nErr ? 'warn' : 'info', 'diagnose: ' + nOk + ' ✓ / ' + nErr + ' problem(s)' + (errs.length ? ' — ' + errs.join(' | ') : '') + (repaired ? ' · subscription repaired' : ''));
  await notifRefreshLive();
  renderDiagLog();
}
async function notifTest() {
  const btn = $('notifTest');
  btn.disabled = true;
  try {
    /* v1.4.1: the self test is targeted by TEACHER CODE (the real
     * identity) — no typed name needed, no admin token, self-only.
     * The old name-only test was why "send me a test" sometimes failed. */
    const r = await notifyPost({ action: 'testreminder', id: notifTeacherId(), name: notifCurrentName() });
    if (r && r.ok) {
      toast(t('notifTestSent') + (r.delivered ? ' · ' + r.delivered + ' ✓' : ''), 'ok');
      appLog('info', 'notify: test sent' + (r.next ? ' — next lesson ' + r.next : ''));
    } else {
      /* v1.4.3 — clear, actionable hints: no device answered / old
         backend still asking for the admin token on tests */
      const er = String((r && r.error) || t('notifFail'));
      toast(er.indexOf('0 recipients') !== -1 ? t('notifZeroHint')
        : /token/i.test(er) ? t('notifTestOldBackend')
        : notifErrHint(er), 'er');
    }
  } catch (e) {
    toast(t('notifFail') + ' — ' + (e && e.message ? e.message : e), 'er');
  }
  btn.disabled = false;
}
/* ── admin panel (token-protected on the Apps Script side) ── */
function notifApplyTexts() {
  $('notifHd').textContent = t('notifHd');
  $('notifEnableLbl').textContent = t('notifEnableLbl');
  $('notifDisableLbl').textContent = t('notifDisableLbl');
  try { $('icsHd').textContent = t('icsHd'); $('icsNote').textContent = t('icsNote'); } catch (eIcs) {}
  /* v1.8.0 — the easy-way calendar card labels */
  try { $('icsLbl').textContent = t('calEasyBtn'); } catch (eC0) {}
  try { $('calEasyNote').textContent = t('calEasyNote'); } catch (eC1) {}
  try { $('calRulesNote').textContent = calRulesText(); } catch (eC2) {}
  try { $('calRemoveLbl').textContent = t('calRemoveBtn'); } catch (eC3) {}
  try { $('calRemoveNote').textContent = t('calRemoveNote'); } catch (eC4) {}
  try { $('gcalLbl').textContent = t('gcalBtn'); } catch (eGc0) {}
  try { $('diagRefreshLbl').textContent = t('diagRefreshLbl'); } catch (eDr) {}
  $('notifTestLbl').textContent = t('notifTestLbl');
  $('notifDiagLbl').textContent = t('notifDiagLbl');
  $('notifAdminLbl').textContent = t('notifAdminLbl');
  try { $('notifMgrLbl').textContent = t('notifMgrLbl'); } catch (eM0) {}
  $('myClHd').textContent = t('myClHd');
  $('myClRefreshLbl').textContent = t('myClRefresh');
  $('myClTestLbl').textContent = t('myClTestLbl');
  $('myClNote').textContent = t('myClNote');
  /* v1.5.2: offline-reminder self-test labels + state line + dual-channel note */
  try { $('remTestHd').textContent = t('remTestHd'); } catch (eRT0) {}
  try { $('remTestInLbl').textContent = t('remTestInLbl'); } catch (eRT1) {}
  try { $('remTestLbl').textContent = t('remTestLbl'); } catch (eRT2) {}
  try { $('remTestCancelLbl').textContent = t('remTestCancelLbl'); } catch (eRT3) {}
  try { $('remDualNote').textContent = t('remDualNote'); } catch (eRT4) {}
  try { remTestChipsRender(); remTestRestore(); } catch (eRT5) {}
  try { remCapsRender(); } catch (eRT6) {}
  $('notifIdLbl').textContent = t('notifIdLbl');
  $('notifIdNote').textContent = t('notifIdNote');
  /* v1.8.0 — the phone-number row */
  try {
    $('phLbl').textContent = t('phLbl');
    $('phNote').textContent = t('phNote');
    $('phBtnLbl').textContent = t('phBtn');
    $('notifPhone').placeholder = t('phPh');
    if (!$('notifPhone').value) $('notifPhone').value = phoneGet();
  } catch (ePh) {}
  try { $('phonesLbl').textContent = t('phonesBtn'); } catch (ePh2) {}
  try { $('admSpecialLbl').textContent = t('admSpecialLbl'); } catch (eSp2) {}
  /* v1.9.0 — reminder times + the special-teacher card */
  try {
    $('remLeadHdEl').textContent = t('remLeadHd');
    $('remLeadNLbl').textContent = t('remLeadNLbl');
    $('remLeadBLbl').textContent = t('remLeadBLbl');
    $('remLeadSaveLbl').textContent = t('remLeadSave');
    $('remLeadNote').textContent = t('remLeadNote', { n: String(remLeadGet().normal), b: String(remLeadGet().brk) });
    remLeadUiLoad();
  } catch (eRL) {}
  try { $('spHd').textContent = t('spHd'); } catch (eSp0) {}
  try { renderSpecialCard(); } catch (eSp1) {}
  try { $('notifTeacherId').placeholder = t('notifIdPh'); } catch (e7a) {}
  try { if (!$('notifTeacherId').value) $('notifTeacherId').value = notifTeacherId(); } catch (e7b) {}
  try { notifIdStatShow(); } catch (e7c) {}
  try { notifMyClassesLoad(); } catch (e8) {}
  $('notifUrlLbl').textContent = t('notifUrlLbl');
  $('notifTokenLbl').textContent = t('notifTokenLbl');
  $('notifToken').placeholder = t('notifTokenLbl');
  $('notifAudLbl').textContent = t('notifAudLbl');
  $('notifTitle').placeholder = t('notifTitlePh');
  $('notifMsg').placeholder = t('notifMsgPh');
  $('notifWhenLbl').textContent = t('notifWhenLbl');
  $('notifSendLbl').textContent = t('notifSendLbl');
  $('notifSchedLbl').textContent = t('notifSchedLbl');
  $('notifQueueLbl').textContent = t('notifQueueLbl');
  $('notifRemindLbl').textContent = t('notifRemindLbl');
  $('notifPreviewLbl').textContent = t('notifPreviewLbl');
  try { $('notifPreviewDateLbl').textContent = t('notifPreviewDateLbl'); } catch (eX) {}
  $('notifForceLbl').textContent = t('notifForceLbl');
  try { $('wsLbl').textContent = t('wsLbl'); } catch (eW0) {}
  try { $('wsStatusLblBtn').textContent = t('wsStatusBtn'); } catch (eW1) {}
  try { $('wsBuildLbl').textContent = t('wsBuildBtn'); } catch (eW2) {}
  try { $('wsBuildNextLbl').textContent = t('wsBuildNextBtn'); } catch (eW3) {}
  try { $('mySchedLbl').textContent = t('mySchedLbl'); } catch (eMS1) {}
  try { $('mySchedSub').textContent = t('mySchedSub'); } catch (eMS2) {}
  $('notifNote').textContent = t('notifNote');
  renderNotifModes();
  renderNotifValues();
  renderNotifStatus();
}
function notifNames() {
  const names = [];
  const cur = notifCurrentName();
  if (cur) names.push(cur);
  try {
    const m = otaMap();
    Object.keys(m).forEach((k) => {
      const nm = normPersonName(sanitizePrinterName((m[k] && m[k].name) || ''));
      if (nm && !names.includes(nm)) names.push(nm);
    });
  } catch (e) { /* ota map is optional here */ }
  return names.slice(0, 10);
}
/* fetch the registry (grades/classes seen on the sheet) + OneSignal segments */
async function notifLoadGroups() {
  const token = $('notifToken').value.trim();
  if (!token) return;
  try {
    const [reg, seg] = await Promise.all([
      notifyGet('action=registry&token=' + encodeURIComponent(token)),
      notifyGet('action=segments&token=' + encodeURIComponent(token))
    ]);
    if (reg && reg.ok) notifGroups = reg; else notifGroups = null;
    if (seg && seg.ok && Array.isArray(seg.items)) notifSegs = seg.items; else notifSegs = null;
    const info = $('notifRegInfo');
    if (info) {
      if (notifGroups && notifGroups.total) {
        info.textContent = t('notifRegInfo', {
          n: notifGroups.total,
          g: (notifGroups.grades || []).join(', ') || '—',
          c: (notifGroups.classes || []).join(', ') || '—'
        });
        info.style.display = 'block';
      } else {
        info.textContent = t('notifRegEmpty');
        info.style.display = 'block';
      }
    }
  } catch (e) { /* chips just stay empty */ }
  renderNotifValues();
}
/* row 1: target mode chips */
function renderNotifModes() {
  const box = $('notifModeChips');
  const modes = [
    ['all', 'notifModeAll', 'globe'],
    ['grades', 'notifModeGrades', 'folder'],
    ['classes', 'notifModeClasses', 'folder'],
    ['names', 'notifModeNames', 'user'],
    ['segments', 'notifModeSegs', 'tag']
  ];
  box.innerHTML = modes.map(([m, key, ic]) =>
    '<button class="chip' + (notifMode === m ? ' on' : '') + '" data-mode="' + m + '" type="button">' +
    ico(ic) + escapeHtml(t(key)) + '</button>'
  ).join('');
  box.querySelectorAll('.chip').forEach((b) => {
    b.addEventListener('click', () => {
      notifMode = b.dataset.mode;
      notifValues = [];
      renderNotifModes();
      renderNotifValues();
    });
  });
}
/* row 2: value chips for the picked mode */
function renderNotifValues() {
  const box = $('notifAudChips');
  let vals = [], emptyKey = '';
  if (notifMode === 'grades')   { vals = (notifGroups && notifGroups.grades) || []; emptyKey = 'notifNoGrades'; }
  if (notifMode === 'classes')  { vals = (notifGroups && notifGroups.classes) || []; emptyKey = 'notifNoClasses'; }
  if (notifMode === 'names')    { vals = notifNames(); }
  if (notifMode === 'segments') { vals = (notifSegs || []).map((s) => s.name); emptyKey = 'notifNoSegs'; }
  if (notifMode === 'all') {
    box.innerHTML = '<div class="subtext">' + escapeHtml(t('notifAudHint')) + '</div>';
    return;
  }
  if (!vals.length) {
    box.innerHTML = '<div class="subtext">' + escapeHtml(t(emptyKey || 'notifAudHint')) + '</div>';
    return;
  }
  box.innerHTML = vals.map((v) => {
    const on = notifValues.includes(v);
    return '<button class="chip' + (on ? ' on' : '') + '" data-val="' + escapeHtml(v) + '" type="button">' +
           ico('check') + escapeHtml(v) + '</button>';
  }).join('');
  box.querySelectorAll('.chip').forEach((b) => {
    b.addEventListener('click', () => {
      const v = b.dataset.val;
      if (notifValues.includes(v)) notifValues = notifValues.filter((x) => x !== v);
      else notifValues.push(v);
      renderNotifValues();
    });
  });
}
function notifOutMsg(html) {
  const box = $('notifOut');
  box.innerHTML = html;
  box.style.display = html ? 'block' : 'none';
}
async function notifSendOrSchedule(sched) {
  const token = $('notifToken').value.trim();
  const title = $('notifTitle').value.trim();
  const msg   = $('notifMsg').value.trim();
  if (!token) return notifOutMsg(t('notifNeedToken'));
  if (!title && !msg) return notifOutMsg(t('notifNeedText'));
  if (notifMode !== 'all' && !notifValues.length) return notifOutMsg(t('notifNeedGroup'));
  let at = '';
  if (sched) {
    const v = $('notifAt').value;
    if (!v) return notifOutMsg(t('notifNeedDate'));
    const d = new Date(v);
    if (isNaN(d.getTime()) || d.getTime() < Date.now() - 60000) return notifOutMsg(t('notifBadDate'));
    at = d.toISOString();
  }
  notifOutMsg(t('notifSending'));
  try {
    const r = await notifyPost({
      action: 'send', token: token,
      title: title, message: msg,
      /* mode 'all' → server-side "role=teacher" tag (all teachers only) */
      target: notifMode === 'all'
        ? { mode: 'everyone' }
        : { mode: notifMode, values: notifValues },
      url: location.origin,
      at: at
    });
    if (!r || !r.ok) return notifOutMsg(notifErrHint((r && r.error) || t('notifFail')));
    notifOutMsg(at ? t('notifScheduled') : t('notifSentTo', { n: (r.delivered != null ? r.delivered : '?') }));
    if (at) $('notifAt').value = '';
    notifLoadQueue();
  } catch (e) {
    notifOutMsg(t('notifFail') + ' — ' + (e && e.message ? e.message : e));
  }
}
async function notifLoadQueue() {
  const token = $('notifToken').value.trim();
  if (!token) { notifOutMsg(t('notifNeedToken')); return; }
  const box = $('notifQueue');
  try {
    const r = await notifyGet('action=list&token=' + encodeURIComponent(token));
    const items = (r && r.items) || [];
    if (!items.length) { box.innerHTML = '<div class="empty">' + t('notifQueueEmpty') + '</div>'; return; }
    box.innerHTML = items.map((it) => {
      const when = it.at ? new Date(it.at).toLocaleString() : '';
      const st = it.status === 'scheduled' ? t('notifPendLbl')
               : it.status === 'pending' ? t('notifPendLbl') : (it.status || '');
      const tgt = it.targetLabel || '';
      const cancel = (it.status === 'scheduled' || it.status === 'pending')
        ? ' <button class="chip" data-cancel="' + escapeHtml(it.id) + '" type="button">✕</button>' : '';
      return '<div class="nq-row"><b>' + escapeHtml(it.title || '') + '</b>' + cancel +
             '<div class="subtext">' + escapeHtml((it.message || '').slice(0, 90)) +
             (tgt ? ' · ' + escapeHtml(tgt) : '') +
             (when ? ' · ' + escapeHtml(when) : '') + ' · ' + escapeHtml(st) + '</div></div>';
    }).join('');
    box.querySelectorAll('[data-cancel]').forEach((b) => {
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          await notifyPost({ action: 'cancel', token: token, id: b.dataset.cancel });
          toast(t('notifCancelDone'), 'ok');
          notifLoadQueue();
        } catch (e) { b.disabled = false; }
      });
    });
  } catch (e) {
    box.innerHTML = '<div class="empty">' + escapeHtml((e && e.message) || 'error') + '</div>';
  }
}
function notifAdminToggle() {
  notifAdminOpen = !notifAdminOpen;
  $('notifAdmin').style.display = notifAdminOpen ? 'block' : 'none';
  if (notifAdminOpen) {
    $('notifUrl').value = notifGasUrl();
    try { $('notifToken').value = localStorage.getItem(LS_NOTIF_ADMIN) || ''; } catch (e) {}
    renderNotifModes();
    renderNotifValues();
    notifLoadGroups();
    notifLoadQueue();
  }
}
$('notifEnable').addEventListener('click', notifEnable);
$('notifDisable').addEventListener('click', notifDisable);
$('icsBtn').addEventListener('click', () => { try { ttExportIcs(); } catch (eIc) {} });
/* v1.7.0 — the REAL calendar integration (Settings card button) */
$('gcalBtn').addEventListener('click', () => { try { gcalModal(); } catch (eGc) { appLog('err', 'gcal modal failed: ' + (eGc && eGc.message)); } });
$('notifTest').addEventListener('click', notifTest);
$('notifDiagBtn').addEventListener('click', notifDiag);
$('notifAdminBtn').addEventListener('click', notifAdminToggle);
/* v1.4.3 — the full MESSAGE MANAGER is served by the Apps Script backend
 * itself (backend/Manager.html at <gas-url>?view=manager), so it works
 * from ANY browser — this button just opens it in a new tab. Add / edit /
 * remove / bulk / filter every scheduled message + JSON import-export. */
$('notifMgrBtn').addEventListener('click', () => {
  window.open(notifGasUrl() + '?view=manager', '_blank');
});
$('notifSend').addEventListener('click', () => notifSendOrSchedule(false));
$('notifSched').addEventListener('click', () => notifSendOrSchedule(true));
$('notifQueueBtn').addEventListener('click', notifLoadQueue);
$('notifToken').addEventListener('change', () => {
  try { localStorage.setItem(LS_NOTIF_ADMIN, $('notifToken').value.trim()); } catch (e) {}
});
$('notifUrl').addEventListener('change', () => {
  const v = $('notifUrl').value.trim().replace(/\/+$/, '');
  if (/^https:\/\/script\.google\.com\//.test(v)) {
    try { localStorage.setItem(LS_NOTIF_GAS, v); } catch (e) {}
  }
});

/* ───────── start upload ───────── */
$('cancelAllBtn').addEventListener('click', () => {
  const hasStuck = files.some((f) => f.status === 'wait' || f.status === 'queued' || f.status === 'cancelled');
  if (!uploading && !hasStuck) { appLog('warn', 'cancel all clicked but nothing to cancel'); return; }
  if (!confirm(t('cancelAllConfirm'))) return;
  const before = files.length;
  if (uploading) cancelAllRequested = true;
  appLog('warn', 'cancel all' + (uploading ? ' (uploads aborted)' : '') + ' — clearing queue');
  files.forEach((f) => {
    if (f.xhr && f.xhr.readyState !== 4) { try { f.xhr.abort(); } catch (e) {} }
  });
  /* Cancel All means EVERYTHING: waiting + queued rows are removed too,
     not just the active uploads */
  setTimeout(() => {
    for (let i = files.length - 1; i >= 0; i--) {
      const f = files[i];
      if (f.status === 'wait' || f.status === 'queued' || f.status === 'cancelled') {
        if (f.qid) { removedQids.add(f.qid); try { idbDel(f.qid); } catch (e) {} }
        files.splice(i, 1);
      }
    }
    appLog('info', 'cancel all done: removed ' + (before - files.length) + ' row(s)');
    renderList();
    updateUploadBtn();
    refreshLanBanner();
    cancelAllRequested = false;   /* don't block future auto-retries */
  }, 400);
});

/* ── manual retry: failed uploads stay "Failed" until the user presses Retry ── */
function markDoneLocal(entry) {
  if (!entry || !entry.uploadId) return;
  try {
    const arr = JSON.parse(localStorage.getItem(LS_DONE) || '[]');
    arr.push({ id: entry.uploadId, name: entry.name, size: entry.size, at: Date.now() });
    localStorage.setItem(LS_DONE, JSON.stringify(arr.slice(-200)));
  } catch (e) {}
}
function wasDoneBefore(uploadId, name, size) {
  try {
    const arr = JSON.parse(localStorage.getItem(LS_DONE) || '[]');
    return arr.some((x) => (uploadId && x.id === uploadId) ||
      (name !== undefined && x.name === name && x.size === size));
  } catch (e) { return false; }
}
function retryTouchCaches(entry) {
  if (entry.dest === 'print') {
    if (entry.printerName) delete printFilesCache[entry.printerName];
  } else if (entry.grade) {
    delete gradeFileCache[entry.grade];
  }
}
async function runRetry(entry) {
  if (uploading) { toast(t('switchWhileUploading'), 'er'); return; }
  const idx = files.indexOf(entry);
  if (idx < 0 || entry.status !== 'err') return;
  entry.status = 'up';
  entry.progress = 0;
  entry.speed = 0;
  entry.lastBytes = 0;
  entry.lastSpeedTime = Date.now();
  entry.error = null;
  renderList();
  try {
    if (entry.dest === 'tfiles' || entry.dest === 'sfiles') {
      await uploadLocal(entry, idx);
    } else {
      await uploadFile(entry, idx);
    }
    entry.status = 'ok';
    entry.error = null;
    markDoneLocal(entry);
    retryTouchCaches(entry);
    setTimeout(() => removeEntry(entry), 1500);
    if (MODE === 'print') refreshPrintFiles(true);
    if (MODE === 'tfiles') refreshBrowse(true);
    if (MODE === 'school') refreshExisting(true);
    toast(t('uploadSuccess', { n: 1 }), 'ok');
  } catch (e) {
    if (e.message === 'CANCELLED') {
      entry.status = 'cancelled';
    } else if (e.message === 'LAN_DOWN') {
      entry.status = 'queued';
      entry.hold = false;
      entry.error = null;
      refreshLanBanner();
      lanQueueTick();
    } else {
      entry.status = 'err';
      entry.error = e.message || String(e);
    }
  }
  renderList();
}
function retryAllFailed() {
  const bad = files.filter((f) => f.status === 'err');
  if (!bad.length) return;
  (async () => {
    for (const en of bad) {
      if (files.indexOf(en) >= 0 && en.status === 'err') await runRetry(en);
    }
  })();
}
$('retryAllBtn').addEventListener('click', retryAllFailed);

$('uploadBtn').addEventListener('click', async () => {
  if (uploading) { appLog('warn', 'start clicked but an upload is already running'); return; }

  if (MODE === 'print' || MODE === 'tfiles') {
    const nm = sanitizePrinterName($('printerName').value);
    if (!nm) {
      appLog('warn', 'start blocked: ' + (MODE === 'tfiles' ? 'teacher name empty' : 'printer name empty'));
      toast(t(MODE === 'tfiles' ? 'teacherRequired' : 'printNameRequired'), 'er');
      $('printerName').classList.add('warn');
      $('printerName').focus();
      return;
    }
    if (!nameOk(nm)) {
      appLog('warn', 'start blocked: name must be two words — ' + nm);
      toast(t('nameTwoWords'), 'er');
      $('printerName').classList.add('warn');
      $('printerName').focus();
      return;
    }
    if (MODE === 'tfiles' && (!SERVERS.length || !activeServer().url)) {
      appLog('err', 'start blocked: no PC server configured (Teachers Files)');
      toast(t('noServer'), 'er');
      openSettings();
      return;
    }
  } else {
    if (!$('grade').value) { toast(t('gradeRequired'), 'er'); return; }
    if (!$('subject').value) { toast(t('subjectRequired'), 'er'); return; }
    if (!$('type').value) {
      toast(t('typeRequired'), 'er');
      $('type').classList.add('warn');
      const pkT = document.getElementById('pickType'); if (pkT) pkT.classList.add('warn');
      const cardT = document.getElementById('destCard'); if (cardT) cardT.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
  }
  if (!files.some((f) => f.status === 'wait')) {
    appLog('warn', 'start clicked but nothing is waiting' +
      (files.some((f) => f.status === 'queued') ? ' — retrying queued files' : ''));
    if (files.some((f) => f.status === 'queued')) lanQueueTick();
    return;
  }

  cancelAllRequested = false;
  uploading = true;
  uploadActivity = Date.now();
  updateUploadBtn();
  appLog('info', 'upload start: ' + files.filter((f) => f.status === 'wait').length + ' file(s) → server ' + hostOf(activeServer().url || '') + ' · display=' + (window.matchMedia && matchMedia('(display-mode: standalone)').matches ? 'standalone' : 'browser'));

  /* a manual tap is explicit consent: release any held (restored) files */
  files.forEach((f) => { f.hold = false; });

  /* stamp destination on all waiting entries */
  for (const f of files) {
    if (f.status !== 'wait') continue;
    if (!(f.restored && f.ctxComplete)) {
      const ctx = getContext();
      Object.assign(f, {
        dest: ctx.dest,
        mode: ctx.mode,
        printerName: ctx.printerName || '',
        grade: ctx.grade || '', type: ctx.type || '', subject: ctx.subject || '',
        subfolder: ctx.subfolder || '', notes: ctx.notes || '', suffix: ctx.suffix || '',
        server: ctx.server || '', serverName: ctx.serverName || '', root: ctx.root || ''
      });
      f.ctxComplete = true;
    }
    if ((f.dest === 'tfiles' || f.dest === 'sfiles') && f.suffix && !f.finalName) {
      f.finalName = applySuffixToName(f.name, f.suffix);
    }
    if (!f.uploadId) {
      f.uploadId = await computeUploadId(f.file, f);
    }
    try {
      await idbPut({
        qid: f.qid,
        name: f.name, size: f.size, mimeType: f.mimeType, lastModified: f.lastModified,
        blob: f.file,
        uploadId: f.uploadId,
        ctxComplete: true,
        dest: f.dest, mode: f.mode, printerName: f.printerName || '',
        grade: f.grade || '', type: f.type || '', subject: f.subject || '',
        subfolder: f.subfolder || '', notes: f.notes || '', suffix: f.suffix || '',
        server: f.server || '', serverName: f.serverName || '', root: f.root || '',
        finalName: f.finalName || '',
        copyFolderIds: [],
        addedAt: Date.now()
      });
    } catch (e) { /* best-effort */ }
  }
  renderList();

  /* ── pre-flight: is the PC actually reachable? Fail fast with a clear
     message instead of a silent hang that leaves rows on "Waiting". ── */
  {
    const firstWait = files.find((f) => f.status === 'wait');
    if (firstWait && (firstWait.dest === 'tfiles' || firstWait.dest === 'sfiles')) {
      const tgt = activeServer().url;
      let alive = false;
      try {
        const r = await fetchTimeout(tgt + '/health?token=' + encodeURIComponent(TOKEN) + '&_ts=' + Date.now(), 2500);
        alive = !!(r && r.ok);
      } catch (e) {}
      if (!alive) {
        appLog('err', 'pre-flight FAILED: ' + tgt + ' did not answer /health in 2.5 s — requeueing, trying failover');
        toast(t('pcNotThere', { u: hostOf(tgt) }), 'er');
        files.forEach((f) => { if (f.status === 'up') f.status = 'queued'; });
        uploading = false;
        updateUploadBtn();
        renderList();
        refreshLanBanner();
        ensureBridgeServer(true);
        lanQueueTick();
        return;
      }
      appLog('info', 'pre-flight ok: ' + hostOf(tgt) + ' answered /health');
    }
  }

  /* destination preview toast */
  let pathStr = '';
  if (MODE === 'print') {
    pathStr = t('printFolderLabel') + ' / ' + sanitizePrinterName($('printerName').value);
  } else if (MODE === 'tfiles') {
    const sUrl = activeServer().url;
    pathStr = '\\\\' + hostOf(sUrl) + '\\' + folderForServer(sUrl, 'teacher') + '\\' + sanitizePrinterName($('printerName').value);
  } else if (MODE === 'sfiles') {
    const sUrl = activeServer().url;
    const sfold = folderForServer(sUrl, 'school');
    const ty = $('type').value;
    const sub = currentSubfolder();
    const subPath = sub ? '\\' + sub : '';
    const paths = [];
    if (ty === 'level' || ty === 'both') paths.push('\\\\' + hostOf(sUrl) + '\\' + sfold + '\\' + $('grade').value + '\\' + $('subject').value + subPath);
    if (ty === 'language' || ty === 'both') paths.push('\\\\' + hostOf(sUrl) + '\\' + sfold + '\\' + $('grade').value + 'L\\' + $('subject').value + subPath);
    pathStr = paths.join('  +  ');
  } else {
    const ty = $('type').value;
    const sub = currentSubfolder();
    const subPath = sub ? '/' + sub : '';
    const paths = [];
    if (ty === 'level' || ty === 'both') paths.push($('grade').value + '/' + $('subject').value + subPath);
    if (ty === 'language' || ty === 'both') paths.push($('grade').value + 'L/' + $('subject').value + subPath);
    pathStr = paths.join('  +  ');
  }
  toast(t('uploadingTo', { paths: pathStr }), 'ok');

  const queue = files.filter((f) => f.status === 'wait');
  let ok = 0, fail = 0, cancelledCount = 0;
  const savedCombos = new Set();
  const touchedGrades = new Set();
  const touchedPrintNames = new Set();

  /* no "was uploaded before?" popup — it fired on every re-send and annoyed
     everyone; the queue row already shows a small "sent before" note */

  for (const entry of queue) {
    if (cancelAllRequested) break;
    if (entry.cancelled) continue;
    if (entry.status !== 'wait') continue;
    const idx = files.indexOf(entry);
    if (idx === -1) continue;
    entry.status = 'up';
    entry.progress = entry.progress || 0;
    entry.speed = 0;
    entry.lastBytes = 0;
    entry.lastSpeedTime = Date.now();
    renderList();

    try {
      if (entry.dest === 'tfiles' || entry.dest === 'sfiles') {
        await uploadLocal(entry, idx);
      } else {
        await uploadFile(entry, idx);
      }
      entry.status = 'ok';
      entry.error = null;
      ok++;
      appLog('info', '✓ uploaded: ' + entry.name + ' (' + fmtSize(entry.size) + ') → ' + (entry.serverName || hostOf(entry.server || '') || 'server'));
      markDoneLocal(entry);
      if (entry.dest === 'print') {
        if (entry.printerName) {
          delete printFilesCache[entry.printerName];
          touchedPrintNames.add(entry.printerName);
        }
      } else if (entry.grade) {
        touchedGrades.add(entry.grade);
        const combo = entry.grade + '|' + entry.subject + '|' + entry.type;
        if (!savedCombos.has(combo)) {
          savedCombos.add(combo);
          addRecentChoice(entry.grade, entry.subject, entry.type);
        }
      }
      setTimeout(() => removeEntry(entry), 1500);
    } catch (e) {
      if (e.message === 'CANCELLED') {
        entry.status = 'cancelled';
        cancelledCount++;
        appLog('warn', 'cancelled: ' + entry.name);
        renderList();
        continue;
      }
      if (e.message === 'LAN_DOWN') {
        entry.status = 'queued';
        entry.error = null;
        appLog('warn', 'LAN down / unreachable — requeued: ' + entry.name + ' (failover will retry)');
        renderList();
        refreshLanBanner();
        lanQueueTick();
        continue;
      }
      const check = (entry.dest === 'tfiles' || entry.dest === 'sfiles')
        ? { exists: false }
        : await checkUploadOnServer(entry.uploadId, metaFor(entry));
      if (check && check.exists) {
        entry.status = 'ok';
        entry.fileId = check.fileId;
        entry.url = check.url;
        entry.progress = entry.size;
        entry.alreadyThere = true;
        ok++;
        markDoneLocal(entry);
        if (entry.dest === 'print') {
          if (entry.printerName) {
            delete printFilesCache[entry.printerName];
            touchedPrintNames.add(entry.printerName);
          }
        } else if (entry.grade) {
          touchedGrades.add(entry.grade);
          const combo = entry.grade + '|' + entry.subject + '|' + entry.type;
          if (!savedCombos.has(combo)) {
            savedCombos.add(combo);
            addRecentChoice(entry.grade, entry.subject, entry.type);
          }
        }
        if (entry.qid) { try { await idbDel(entry.qid); } catch (e2) {} }
        await finalizeCopies(entry);
        setTimeout(() => removeEntry(entry), 1500);
      } else {
        entry.status = 'err';
        entry.error = e.message || String(e);
        fail++;
        appLog('err', '✗ upload failed: ' + entry.name + ' — ' + entry.error);
        toast(t('failedOne', { n: entry.name, e: entry.error }), 'er');
      }
    }
    renderList();
  }

  uploading = false;
  cancelAllRequested = false;
  uploadActivity = Date.now();
  updateUploadBtn();
  appLog('info', 'upload batch done: ' + ok + ' ok, ' + fail + ' failed, ' + cancelledCount + ' cancelled');

  touchedGrades.forEach((g) => { delete gradeFileCache[g]; });
  if (MODE === 'school' && touchedGrades.has($('grade').value)) refreshExisting(true);
  if (MODE === 'print') {
    const currentName = sanitizePrinterName($('printerName').value);
    if (touchedPrintNames.has(currentName)) delete printFilesCache[currentName];
    refreshPrintFiles(true);
  }
  if (MODE === 'tfiles') refreshBrowse(true);

  refreshLanBanner();

  if (cancelledCount > 0 && ok === 0 && fail === 0) {
    toast(t('uploadCancelled'), 'er');
  } else if (fail === 0 && cancelledCount === 0) {
    toast(t('uploadSuccess', { n: ok }), 'ok');
  } else if (fail === 0) {
    toast(t('uploadPartial', { n: ok, m: cancelledCount }), 'er');
  } else {
    toast(t('uploadPartial', { n: ok, m: fail }), 'er');
  }
});

/* ───────── init ───────── */
(async function init() {
  loadTheme();
  loadLang();
  loadMode();
  loadSuffixPref();
  loadShowPc();
  loadFocus();
  /* #pair=1 — old /pair bookmarks are forwarded here by the pair.html stub:
     open the pairing modal instead of navigating away. MUST be checked before
     handlePairHash, which would read the legacy "pair" param as a code. */
  if (/(^|[&;])pair=1(&|;|$)/.test((location.hash || '').slice(1))) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    setTimeout(openPairModal, 350);
  } else if (!handlePairPath()) {
    handlePairHash();
  }
  GAS_URL = loadGasUrl();
  $('printerName').value = loadPrinterName();
  applyStaticTranslations();
  updateDestination();
  renderRecent();

  $('gasLink').href = GAS_URL;

  if (detectIOS()) {
    let dismissed = false;
    try { dismissed = JSON.parse(localStorage.getItem(LS_BANNERS) || '{}').ios === true; } catch (e) {}
    if (!dismissed) {
      showBanner('iosBanner', 'info', t('iosBanner'));
      const b = $('iosBanner');
      b.querySelector('.bclose').addEventListener('click', () => {
        b.classList.add('hidden');
        try {
          const v = JSON.parse(localStorage.getItem(LS_BANNERS) || '{}');
          v.ios = true;
          localStorage.setItem(LS_BANNERS, JSON.stringify(v));
        } catch (e) {}
      });
    }
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('SW registration failed:', err);
    });
  }

  /* ── boot diagnostics: the first line of every session ── */
  appLog('info', 'app opened v' + APP_VERSION + ' · mode=' + MODE +
    ' · display=' + (window.matchMedia && matchMedia('(display-mode: standalone)').matches ? 'standalone (installed PWA)' : 'browser tab') +
    ' · lang=' + (document.documentElement.lang || 'en') +
    ' · server=' + hostOf(ACTIVE_SERVER || ''));

  /* v1.5.1: arm the offline class reminders from the SAVED timetable —
     slightly delayed so OneSignal and the service worker settle first */
  setTimeout(() => { try { ttScheduleLocalReminders(); } catch (eRR) {} }, 3000);
  /* v1.5.2: render the offline-reminder test chips + restore any pending
     or finished self-test from a previous visit */
  setTimeout(() => { try { remTestChipsRender(); remTestRestore(); } catch (eRT) {} }, 3200);
  /* v1.8.0: phone-number retry (offline saves), OneSignal tag, calendar
     banner freshness, and a best-effort refresh of the SCHOOL RULES that
     drive the calendar file and the reminder timing — never blocking */
  setTimeout(() => { try { phoneRetryIfDirty(); phoneTagOneSignal(); } catch (ePh0) {} }, 3400);
  setTimeout(() => { try { calMetaRefresh(); } catch (ePh1) {} }, 3600);
  setTimeout(() => { try { specialRefresh(); } catch (ePh2) {} }, 3800);   /* v1.9.0 */
  setTimeout(() => { try { renderCalUpdBanner(); } catch (ePh2) {} }, 1200);

  /* ── PWA install pill: captures the native install prompt. Once the app is
     installed, every QR scan / link opens straight in the app (standalone). ── */
  {
    let deferredInstall = null;
    const pill = document.getElementById('installPill');
    const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstall = e;
      appLog('info', 'PWA install prompt available');
      if (pill && !isStandalone()) pill.style.display = 'flex';
    });
    window.addEventListener('appinstalled', () => {
      appLog('info', 'PWA installed ✓ — QR scans now open the app itself');
      if (pill) pill.style.display = 'none';
      deferredInstall = null;
    });
    if (pill) {
      pill.addEventListener('click', async () => {
        if (!deferredInstall) { toast(t('instA2hs'), 'ok'); return; }
        deferredInstall.prompt();
        try {
          const choice = await deferredInstall.userChoice;
          appLog('info', 'PWA install choice: ' + (choice && choice.outcome));
        } catch (e) {}
        deferredInstall = null;
        pill.style.display = 'none';
      });
      if (isStandalone()) pill.style.display = 'none';
    }
  }

  /* v1.5.3: iOS has NO install prompt and never fires beforeinstallprompt —
   * the only door is Safari's "Add to Home Screen". So iPhone/iPad users
   * get their own always-visible pill that opens the step-by-step dialog. */
  try {
    if (detectIOS() && !isStandaloneLike()) {
      const ip = $('iosInstallPill');
      if (ip) {
        ip.style.display = 'flex';
        ip.addEventListener('click', iosInstallDialog);
      }
      /* and the capability line under the offline test explains why */
      setTimeout(() => { try { remCapsRender(); } catch (eRC) {} }, 3300);
    }
  } catch (eIOS) {}

  /* pick up files shared from Android (share target) */
  await pickupSharedFiles();

  /* restore interrupted queue */
  await restorePending();
  renderServerChips();
  refreshLanBanner();
  lanQueueTick();

  /* notifications: silently refresh this teacher's row on the NotifyUsers
     sheet (name + last seen) — v1.1 "register on login" */
  notifRegisterSilent();

  /* v1.3: a code saved while offline (or upgraded from v1.2 unverified)
     gets checked quietly on open — the real name arrives and every
     row / tag / link refreshes itself, still with zero user work */
  setTimeout(() => { notifVerifySaved(); notifHeartbeat(); }, 2500);

  /* v1.2: ask for permission automatically when the app opens.
   * v1.2.1: notifHealthCheck() runs FIRST and repairs a lost push
   * subscription on every open (permission already granted -> silent). */
  setTimeout(() => { notifHealthCheck(); notifAutoPrompt(); }, 1200);
  setTimeout(() => { swLogDrain().then(renderDiagLog); notifRefreshLive(); }, 800);
  /* v1.6.0: one line per session about the state that matters for reminders */
  setTimeout(async () => {
    try {
      const s2 = await notifRealState();
      const rem = ttRemGet();
      appLog('info', 'state: permission=' + s2.perm + ' · push-sub=' + (s2.browserSub ? 'yes' : 'no') + ' · onesignal=' + (s2.osOpted ? 'opted-in' : 'not opted-in') +
        ' · reminders armed=' + (rem && rem.list ? rem.list.filter((r) => r.ts > Date.now()).length : 0));
    } catch (eSt) {}
  }, 4000);

  /* load config from GAS */
  try {
    const res = await gasGet('action=config');
    if (!res || !res.ok || !res.config) throw new Error((res && res.error) || 'bad config');
    CFG = res.config;
    $('folderName').textContent = MODE === 'print'
      ? ico('printer') + t('printFolderLabel')
      : (MODE === 'sfiles' ? ico('folder') + t('sfilesFolderLabel')
        : (MODE === 'tfiles' ? ico('user') + t('tfilesFolderLabel') : ico('folder') + CFG.folderName));

    const gSel = $('grade');
    CFG.grades.forEach((g) => {
      const o = document.createElement('option');
      o.value = g.id; o.textContent = g.label;
      gSel.appendChild(o);
    });

    /* restore last destination */
    const lastPick = loadLastPick();
    const recent = loadRecent();
    let chosen = null;
    if (lastPick && CFG.grades.some((g) => g.id === lastPick.grade)) {
      const g = CFG.grades.find((x) => x.id === lastPick.grade);
      if (g.subjects.includes(lastPick.subject)) chosen = lastPick;
    }
    if (!chosen && recent.length && CFG.grades.some((g) => g.id === recent[0].grade)) {
      const g = CFG.grades.find((x) => x.id === recent[0].grade);
      if (g.subjects.includes(recent[0].subject)) chosen = recent[0];
    }
    if (!chosen) chosen = { grade: CFG.grades[0] ? CFG.grades[0].id : 'J1', subject: CFG.grades[0] ? CFG.grades[0].subjects[0] : 'Arabic', type: '', subfolder: '' };

    gSel.value = chosen.grade;
    refreshSubjects(true);
    $('subject').value = chosen.subject;
    if (isBothSubject(chosen.subject)) $('type').value = 'both';
    else if (chosen.type) $('type').value = chosen.type;
    else $('type').value = '';
    autoSetTypeForSubject({ keepSel: true });
    buildSubfolderOptions(chosen.subfolder || '');
    renderChipGroups();

    applyMode();
    updateDestination();
    renderList();

    const waitCount = files.filter((f) => f.status === 'wait').length;
    if (waitCount > 0 && !window.__shareBannerShown) {
      showBanner('shareBanner', 'ok', t('restoredN', { n: waitCount }));
    }
  } catch (err) {
    const msg = (err && err.message) || t('unknownErr', { e: '' });
    showBanner('errBanner', 'warn', t('configError', { e: msg }));
    $('folderName').innerHTML = ico('alert') + t('configError', { e: '' }).replace(': ', '').trim();
    applyMode();
  }
})();

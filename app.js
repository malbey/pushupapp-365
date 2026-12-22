(() => {
  'use strict';

  // Optional: paste your free Firebase Realtime Database URL here once so every phone
  // syncs automatically without typing it in Settings (example: "https://my-app-default-rtdb.firebaseio.com")
  const DEFAULT_SERVER_DB_URL = 'https://pushupapp-cc926-default-rtdb.europe-west1.firebasedatabase.app/';

  // ---- Config & Constants ----
  const CHALLENGE_YEAR = 2027;
  const STORAGE_KEY = 'pushup365_v1';
  const PROFILE_KEY = 'pushup365_profile_v1';
  const SETTINGS_KEY = 'pushup365_settings_v3';
  const DEVICE_ID_KEY = 'pushup365_device_id_v1';
  const PRE_SEASON_TARGET = 10;

  // Pushup angle & strict anti-false-positive posture thresholds
  const DOWN_THRESHOLD = 100;
  const UP_THRESHOLD = 152;
  const MIN_CONF = 0.35;
  const HOLD_FRAMES = 2;
  const ARM_SWITCH_MARGIN = 0.15;
  const MIN_REP_INTERVAL_MS = 500;
  const AUTO_STOP_DELAY_MS = 850;
  const MAX_SIDE_TORSO_ANGLE_DEG = 46;
  const MIN_SIDE_HIP_ANGLE_DEG = 125;
  const MAX_FRONT_TORSO_RATIO = 1.05;
  const MIN_SHOULDER_DROP_FACTOR = 0.15;
  const FACE_MATCH_THRESHOLD = 0.68;
  const FACE_MATCH_FRAMES_REQUIRED = 3;
  const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const SERVER_CODE_RE = /^[A-Z0-9]{6}$/;

  // IndexedDB for proof video blobs
  const MEDIA_DB_NAME = 'pushup365_media_v1';
  const MEDIA_STORE_NAME = 'proofs';

  const SKELETON_EDGES = [
    ['left_shoulder', 'right_shoulder'],
    ['left_shoulder', 'left_elbow'],
    ['left_elbow', 'left_wrist'],
    ['right_shoulder', 'right_elbow'],
    ['right_elbow', 'right_wrist'],
    ['left_shoulder', 'left_hip'],
    ['right_shoulder', 'right_hip'],
    ['left_hip', 'right_hip'],
    ['left_hip', 'left_knee'],
    ['left_knee', 'left_ankle'],
    ['right_hip', 'right_knee'],
    ['right_knee', 'right_ankle']
  ];

  // ---- Persistent State ----
  const deviceId = getOrCreateDeviceId();
  let data = loadData();
  let settings = loadSettings();
  let profile = loadProfile();
  let lastKnownDateKey = toDateKey(new Date());

  // Navigation & Test Mode
  let currentView = 'counter';
  let isTestMode = false;
  let testTarget = 3;
  let testDone = 0;

  // MoveNet / AI
  let detector = null;
  let detectorLoading = false;
  let aiStatus = 'Loading AI…';
  let aiFallbackTried = false;
  let aiErrorCount = 0;
  let aiDisabled = false;
  let lastKeypoints = [];

  // Main Camera & Verification
  let stream = null;
  let isRunning = false;
  let isStartingCamera = false;
  let isDetecting = false;
  let cameraSessionId = 0;
  let rafId = null;
  let facingMode = 'user';
  let wakeLock = null;
  let audioCtx = null;

  let sessionVerified = false;
  let verifyMatchFrames = 0;
  let sessionTorsoHist = null;
  let bodyMismatchFrames = 0;
  let bodyMismatchActive = false;

  // Rep Counter & Posture Anchor
  let liveSetReps = 0;
  let phase = 'up';
  let smoothedAngle = 180;
  let candidateFrames = 0;
  let lastRepTime = -MIN_REP_INTERVAL_MS;
  let activeArmSide = null;
  let lastRepFlashUntil = 0;
  let upShoulderY = null;
  let upWristY = null;
  let maxShoulderDropInRep = 0;
  let maxWristDriftInRep = 0;

  // Auto-stop & Auto-recording
  let goalStopTriggered = false;
  let goalStopTimer = null;
  let mediaRecorder = null;
  let recordCanvas = null;
  let recordCtx = null;
  let recordStream = null;
  let isRecording = false;
  let activeRecordingMeta = null;
  let lastProofObjectUrl = null;
  let modalObjectUrl = null;

  // Onboarding state
  let obDraftName = '';
  let obDraftFace = null;
  let obDraftFaceThumb = '';
  let obDraftBody = null;
  let obStream = null;
  let obRafId = null;
  let obScanMode = null; // 'face' | 'body'
  let obSamples = [];
  let obSessionId = 0;
  let obDetecting = false;

  // Reusable hidden canvas for biometric sampling
  const sampleCanvas = document.createElement('canvas');
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  // ---- DOM ----
  const el = {
    onboardingScreen: document.getElementById('onboardingScreen'),
    obDot1: document.getElementById('obDot1'),
    obDot2: document.getElementById('obDot2'),
    obDot3: document.getElementById('obDot3'),
    obStep1: document.getElementById('obStep1'),
    obStep2: document.getElementById('obStep2'),
    obStep3: document.getElementById('obStep3'),
    obNameInput: document.getElementById('obNameInput'),
    obStep1Err: document.getElementById('obStep1Err'),
    obNextToFaceBtn: document.getElementById('obNextToFaceBtn'),
    obFaceVideo: document.getElementById('obFaceVideo'),
    obFaceCanvas: document.getElementById('obFaceCanvas'),
    obFacePill: document.getElementById('obFacePill'),
    obBackToNameBtn: document.getElementById('obBackToNameBtn'),
    obStartFaceScanBtn: document.getElementById('obStartFaceScanBtn'),
    obFaceHint: document.getElementById('obFaceHint'),
    obBodyVideo: document.getElementById('obBodyVideo'),
    obBodyCanvas: document.getElementById('obBodyCanvas'),
    obBodyPill: document.getElementById('obBodyPill'),
    obBackToFaceBtn: document.getElementById('obBackToFaceBtn'),
    obStartBodyScanBtn: document.getElementById('obStartBodyScanBtn'),
    obBodyHint: document.getElementById('obBodyHint'),

    videoModal: document.getElementById('videoModal'),
    videoModalTitle: document.getElementById('videoModalTitle'),
    closeVideoModalBtn: document.getElementById('closeVideoModalBtn'),
    modalVideoPlayer: document.getElementById('modalVideoPlayer'),
    videoModalMeta: document.getElementById('videoModalMeta'),
    videoModalActions: document.getElementById('videoModalActions'),

    menuToggleBtn: document.getElementById('menuToggleBtn'),
    dropdownMenu: document.getElementById('dropdownMenu'),
    menuHistoryBadge: document.getElementById('menuHistoryBadge'),
    menuFriendsBtn: document.getElementById('menuFriendsBtn'),
    menuFriendsBadge: document.getElementById('menuFriendsBadge'),
    userChipName: document.getElementById('userChipName'),

    viewCounter: document.getElementById('viewCounter'),
    viewHistory: document.getElementById('viewHistory'),
    viewJoin: document.getElementById('viewJoin'),
    viewFriends: document.getElementById('viewFriends'),
    viewSettings: document.getElementById('viewSettings'),

    seasonBadge: document.getElementById('seasonBadge'),
    dateLabel: document.getElementById('dateLabel'),
    statsCard: document.getElementById('statsCard'),
    statsGoalLabel: document.getElementById('statsGoalLabel'),
    doneDisplay: document.getElementById('doneDisplay'),
    targetDisplay: document.getElementById('targetDisplay'),
    remainingDisplay: document.getElementById('remainingDisplay'),
    todayProgressFill: document.getElementById('todayProgressFill'),
    testModeNote: document.getElementById('testModeNote'),
    subMetricsRow: document.getElementById('subMetricsRow'),
    streakDisplay: document.getElementById('streakDisplay'),
    yearTotalDisplay: document.getElementById('yearTotalDisplay'),
    yearPctDisplay: document.getElementById('yearPctDisplay'),
    yearProgressTrack: document.getElementById('yearProgressTrack'),
    yearProgressFill: document.getElementById('yearProgressFill'),

    video: document.getElementById('video'),
    canvas: document.getElementById('canvas'),
    cameraOverlayHint: document.getElementById('cameraOverlayHint'),
    statusText: document.getElementById('statusText'),
    postureBanner: document.getElementById('postureBanner'),
    liveSetReps: document.getElementById('liveSetReps'),
    liveLeft: document.getElementById('liveLeft'),
    livePhase: document.getElementById('livePhase'),
    startCamBtn: document.getElementById('startCamBtn'),
    flipCamBtn: document.getElementById('flipCamBtn'),
    saveSetBtn: document.getElementById('saveSetBtn'),
    resetSetBtn: document.getElementById('resetSetBtn'),
    proofCardBtn: document.getElementById('proofCardBtn'),
    noticeBanner: document.getElementById('noticeBanner'),
    proofResultArea: document.getElementById('proofResultArea'),

    setsCardTitle: document.getElementById('setsCardTitle'),
    setsCardSubtitle: document.getElementById('setsCardSubtitle'),
    manualEntryWrap: document.getElementById('manualEntryWrap'),
    manualRepsInput: document.getElementById('manualRepsInput'),
    addManualBtn: document.getElementById('addManualBtn'),
    todaySetsList: document.getElementById('todaySetsList'),

    testModeSection: document.getElementById('testModeSection'),
    testModeToggleBtn: document.getElementById('testModeToggleBtn'),
    testModeDesc: document.getElementById('testModeDesc'),
    testModeControls: document.getElementById('testModeControls'),
    testTargetInput: document.getElementById('testTargetInput'),
    applyTestTargetBtn: document.getElementById('applyTestTargetBtn'),
    resetTestBtn: document.getElementById('resetTestBtn'),

    historyStorageInfo: document.getElementById('historyStorageInfo'),
    historyList: document.getElementById('historyList'),
    backFromHistoryBtn: document.getElementById('backFromHistoryBtn'),

    syncStatusBox: document.getElementById('syncStatusBox'),
    activeServerBox: document.getElementById('activeServerBox'),
    activeServerCodeText: document.getElementById('activeServerCodeText'),
    copyServerCodeBtn: document.getElementById('copyServerCodeBtn'),
    goToFriendsFromJoinBtn: document.getElementById('goToFriendsFromJoinBtn'),
    leaveServerBtn: document.getElementById('leaveServerBtn'),
    serverCodeInput: document.getElementById('serverCodeInput'),
    joinServerBtn: document.getElementById('joinServerBtn'),
    createServerBtn: document.getElementById('createServerBtn'),
    joinFeedback: document.getElementById('joinFeedback'),
    backFromJoinBtn: document.getElementById('backFromJoinBtn'),

    friendsSubtitle: document.getElementById('friendsSubtitle'),
    refreshFriendsBtn: document.getElementById('refreshFriendsBtn'),
    backFromFriendsBtn: document.getElementById('backFromFriendsBtn'),
    friendsNoServer: document.getElementById('friendsNoServer'),
    openJoinFromFriendsBtn: document.getElementById('openJoinFromFriendsBtn'),
    friendsContent: document.getElementById('friendsContent'),
    friendsSyncWarn: document.getElementById('friendsSyncWarn'),
    friendsCodePill: document.getElementById('friendsCodePill'),
    friendsDoneSummary: document.getElementById('friendsDoneSummary'),
    friendsList: document.getElementById('friendsList'),

    backFromSettingsBtn: document.getElementById('backFromSettingsBtn'),
    soundToggleBtn: document.getElementById('soundToggleBtn'),
    profileThumbImg: document.getElementById('profileThumbImg'),
    settingsProfileName: document.getElementById('settingsProfileName'),
    settingsDeviceId: document.getElementById('settingsDeviceId'),
    rescanProfileBtn: document.getElementById('rescanProfileBtn'),
    dbUrlInput: document.getElementById('dbUrlInput'),
    saveDbUrlBtn: document.getElementById('saveDbUrlBtn'),
    clearDbUrlBtn: document.getElementById('clearDbUrlBtn'),
    exportBtn: document.getElementById('exportBtn'),
    importFileInput: document.getElementById('importFileInput'),
    clearTodayBtn: document.getElementById('clearTodayBtn'),
    settingsFeedback: document.getElementById('settingsFeedback')
  };

  const ctx = el.canvas.getContext('2d');
  const obFaceCtx = el.obFaceCanvas.getContext('2d');
  const obBodyCtx = el.obBodyCanvas.getContext('2d');

  // ---- Identity & Storage Helpers ----
  function getOrCreateDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_ID_KEY);
      if (id && id.length >= 8) return id;
      id = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(DEVICE_ID_KEY, id);
      return id;
    } catch (_) {
      return `dev_${Date.now()}`;
    }
  }

  function loadData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.logs === 'object' && parsed.logs !== null && !Array.isArray(parsed.logs)) {
          return parsed;
        }
      }
    } catch (_) {}
    return { logs: {} };
  }

  function saveData() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      return true;
    } catch (_) {
      showNotice('Could not save data on device (storage full or blocked). Export a JSON backup.', true);
      return false;
    }
  }

  function loadSettings() {
    const defaults = { muted: false, serverCode: '', dbUrl: DEFAULT_SERVER_DB_URL };
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          muted: Boolean(p && p.muted),
          serverCode: (p && typeof p.serverCode === 'string' && SERVER_CODE_RE.test(p.serverCode)) ? p.serverCode : '',
          dbUrl: (p && typeof p.dbUrl === 'string' && p.dbUrl.startsWith('https://')) ? sanitizeDbUrl(p.dbUrl) : DEFAULT_SERVER_DB_URL
        };
      }
    } catch (_) {}
    return defaults;
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {}
  }

  function sanitizeDbUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw.trim().replace(/\/+$/, '');
  }

  function getActiveDbUrl() {
    return sanitizeDbUrl(settings.dbUrl || DEFAULT_SERVER_DB_URL);
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && typeof p.name === 'string' && p.name.trim() && p.face && p.body) {
          return p;
        }
      }
    } catch (_) {}
    return null;
  }

  function saveProfile(p) {
    profile = p;
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
      return true;
    } catch (_) {
      return false;
    }
  }

  // ---- IndexedDB (Saved Proof Videos for History) ----
  let mediaDbPromise = null;
  function openMediaDB() {
    if (mediaDbPromise) return mediaDbPromise;
    mediaDbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(MEDIA_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MEDIA_STORE_NAME)) {
          const store = db.createObjectStore(MEDIA_STORE_NAME, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Failed to open video storage'));
    });
    return mediaDbPromise;
  }

  async function saveProofVideo(record) {
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
      const db = await openMediaDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(MEDIA_STORE_NAME, 'readwrite');
        tx.objectStore(MEDIA_STORE_NAME).put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('Save failed'));
      });
    } catch (_) {
      return false;
    }
  }

  async function listProofVideos() {
    try {
      const db = await openMediaDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(MEDIA_STORE_NAME, 'readonly');
        const req = tx.objectStore(MEDIA_STORE_NAME).getAll();
        req.onsuccess = () => {
          const items = (req.result || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          resolve(items);
        };
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return [];
    }
  }

  async function deleteProofVideo(id) {
    try {
      const db = await openMediaDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(MEDIA_STORE_NAME, 'readwrite');
        tx.objectStore(MEDIA_STORE_NAME).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  async function updateHistoryBadge() {
    const items = await listProofVideos();
    el.menuHistoryBadge.textContent = String(items.length);
  }

  // ---- Local Date Helpers ----
  function toDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getDayOfYear(date) {
    const start = Date.UTC(date.getFullYear(), 0, 0);
    const current = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.round((current - start) / 86400000);
  }

  function getDaysInYear(year) {
    const start = Date.UTC(year, 0, 0);
    const end = Date.UTC(year + 1, 0, 0);
    return Math.round((end - start) / 86400000);
  }

  function getYearTotalTarget(year) {
    const n = getDaysInYear(year);
    return (n * (n + 1)) / 2;
  }

  function isPreSeason(date) {
    return date.getFullYear() < CHALLENGE_YEAR;
  }

  function getDailyTargetForDate(date) {
    if (isPreSeason(date)) return PRE_SEASON_TARGET;
    if (date.getFullYear() === CHALLENGE_YEAR) return getDayOfYear(date);
    return getDaysInYear(CHALLENGE_YEAR);
  }

  function getActiveGoalState() {
    const today = new Date();
    if (isTestMode) {
      return { isTest: true, target: testTarget, done: testDone, today, key: toDateKey(today) };
    }
    const key = toDateKey(today);
    return { isTest: false, target: getDailyTargetForDate(today), done: getTotalForKey(key), today, key };
  }

  function getDayTitleLabel(date, isTestFlag) {
    const key = toDateKey(date);
    if (isTestFlag) return `TEST · ${key}`;
    if (isPreSeason(date)) return `Pre-2027 · ${key}`;
    return `Day ${getDayOfYear(date)} · ${key}`;
  }

  function getTotalForKey(key) {
    const list = data.logs[key] || [];
    return list.reduce((sum, entry) => sum + (Number(entry.reps) || 0), 0);
  }

  function getYearTotalDone() {
    const prefix = `${CHALLENGE_YEAR}-`;
    return Object.keys(data.logs)
      .filter((k) => k.startsWith(prefix))
      .reduce((sum, k) => sum + getTotalForKey(k), 0);
  }

  function getStreak(today) {
    if (isPreSeason(today)) return 0;
    const startOfYear = new Date(CHALLENGE_YEAR, 0, 1);
    const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    if (cursor.getFullYear() > CHALLENGE_YEAR) {
      cursor.setFullYear(CHALLENGE_YEAR, 11, 31);
    }
    if (getTotalForKey(toDateKey(cursor)) < getDailyTargetForDate(cursor)) {
      cursor.setDate(cursor.getDate() - 1);
    }
    let streak = 0;
    while (cursor >= startOfYear) {
      if (getTotalForKey(toDateKey(cursor)) >= getDailyTargetForDate(cursor)) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  // ---- Audio ----
  function initAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
    } catch (_) {}
  }

  function playTone(freq, durationMs, delayMs = 0, type = 'sine', gainVal = 0.14) {
    if (settings.muted || !audioCtx) return;
    try {
      if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
      const now = audioCtx.currentTime + delayMs / 1000;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + durationMs / 1000);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + durationMs / 1000 + 0.02);
    } catch (_) {}
  }

  function playVerifiedSound() {
    playTone(587.33, 90, 0, 'sine', 0.12);
    playTone(880, 140, 85, 'sine', 0.14);
  }

  function playRepSound(isTargetReached) {
    if (isTargetReached) {
      playTone(523.25, 130, 0, 'triangle', 0.18);
      playTone(659.25, 130, 110, 'triangle', 0.18);
      playTone(783.99, 280, 220, 'triangle', 0.22);
    } else {
      playTone(720, 90, 0, 'sine', 0.14);
    }
  }

  // ---- Wake Lock ----
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch (_) {}
  }
  async function releaseWakeLock() {
    try {
      if (wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (_) {}
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const currentKey = toDateKey(new Date());
      if (currentKey !== lastKnownDateKey) {
        lastKnownDateKey = currentKey;
        renderStats();
      }
      if (isRunning) requestWakeLock();
    }
  });

  // ---- UI Notice & Posture Helpers ----
  function showNotice(message, isError = false) {
    el.noticeBanner.textContent = message;
    el.noticeBanner.classList.toggle('error', isError);
    el.noticeBanner.classList.remove('hidden');
  }

  function clearNotice() {
    el.noticeBanner.textContent = '';
    el.noticeBanner.classList.remove('error');
    el.noticeBanner.classList.add('hidden');
  }

  function setStatus(text, style = '') {
    el.statusText.textContent = text;
    el.statusText.classList.remove('recording', 'complete', 'warning');
    if (style) el.statusText.classList.add(style);
  }

  function setPostureBanner(text, mode = '') {
    if (!text) {
      el.postureBanner.classList.add('hidden');
      return;
    }
    el.postureBanner.textContent = text;
    el.postureBanner.classList.remove('hidden', 'ok', 'danger');
    if (mode) el.postureBanner.classList.add(mode);
  }

  // ---- Navigation & Dropdown Menu ----
  function closeMenu() {
    el.dropdownMenu.classList.add('hidden');
    el.menuToggleBtn.setAttribute('aria-expanded', 'false');
  }

  function switchView(viewName) {
    closeMenu();
    if (viewName !== 'counter' && isRunning) {
      stopCamera(false);
    }
    currentView = viewName;

    el.viewCounter.classList.toggle('hidden', viewName !== 'counter');
    el.viewHistory.classList.toggle('hidden', viewName !== 'history');
    el.viewJoin.classList.toggle('hidden', viewName !== 'join');
    el.viewFriends.classList.toggle('hidden', viewName !== 'friends');
    el.viewSettings.classList.toggle('hidden', viewName !== 'settings');

    document.querySelectorAll('.menu-item[data-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewName);
    });

    if (viewName === 'history') renderHistoryView();
    if (viewName === 'join') renderJoinView();
    if (viewName === 'friends') renderFriendsView();
    if (viewName === 'settings') renderSettingsView();
    if (viewName === 'counter') renderStats();
  }

  // ---- Biometric Helpers (Face + Body + Pose) ----
  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function computeAngle(a, b, c) {
    const baX = a.x - b.x;
    const baY = a.y - b.y;
    const bcX = c.x - b.x;
    const bcY = c.y - b.y;
    const magBA = Math.hypot(baX, baY);
    const magBC = Math.hypot(bcX, bcY);
    if (magBA < 1e-6 || magBC < 1e-6) return 180;
    const cos = Math.max(-1, Math.min(1, (baX * bcX + baY * bcY) / (magBA * magBC)));
    return (Math.acos(cos) * 180) / Math.PI;
  }

  function avgVectors(vectors) {
    const len = vectors[0].length;
    const out = new Array(len).fill(0);
    for (const v of vectors) {
      for (let i = 0; i < len; i += 1) out[i] += v[i];
    }
    for (let i = 0; i < len; i += 1) out[i] /= vectors.length;
    return out;
  }

  function normalizeZeroMean(vec) {
    let mean = 0;
    for (let i = 0; i < vec.length; i += 1) mean += vec[i];
    mean /= vec.length;
    let normSq = 0;
    const centered = vec.map((v) => {
      const c = v - mean;
      normSq += c * c;
      return c;
    });
    const norm = Math.sqrt(normSq);
    if (norm < 1e-5) return centered.map(() => 0);
    return centered.map((v) => v / norm);
  }

  function dotProduct(a, b) {
    let s = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i += 1) s += a[i] * b[i];
    return s;
  }

  function kpMap(keypoints) {
    const m = {};
    for (const kp of keypoints) m[kp.name] = kp;
    return m;
  }

  function isValidKp(kp, conf = MIN_CONF) {
    return Boolean(kp && (kp.score || 0) >= conf);
  }

  function extractFaceSample(videoEl, keypoints) {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return { ok: false, reason: 'Waiting for camera…' };
    const m = kpMap(keypoints);
    const nose = m.nose;
    const le = m.left_eye;
    const re = m.right_eye;

    if (!isValidKp(nose, 0.42) || !isValidKp(le, 0.42) || !isValidKp(re, 0.42)) {
      return { ok: false, reason: 'Face not clearly visible' };
    }

    const eyeDist = dist(le, re);
    if (eyeDist < videoEl.videoWidth * 0.065) {
      return { ok: false, reason: 'Move closer to camera' };
    }

    const midEyeX = (le.x + re.x) / 2;
    const midEyeY = (le.y + re.y) / 2;
    const boxSize = Math.round(eyeDist * 2.7);
    const sx = Math.max(0, Math.round(midEyeX - boxSize / 2));
    const sy = Math.max(0, Math.round(midEyeY - boxSize * 0.38));
    const sw = Math.min(videoEl.videoWidth - sx, boxSize);
    const sh = Math.min(videoEl.videoHeight - sy, boxSize);

    if (sw < 30 || sh < 30) {
      return { ok: false, reason: 'Center face inside oval' };
    }

    // 8x8 grayscale normalized shading vector
    sampleCanvas.width = 8;
    sampleCanvas.height = 8;
    sampleCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 8, 8);
    const grayRaw = sampleCtx.getImageData(0, 0, 8, 8).data;
    const luma = [];
    for (let i = 0; i < grayRaw.length; i += 4) {
      luma.push(0.299 * grayRaw[i] + 0.587 * grayRaw[i + 1] + 0.114 * grayRaw[i + 2]);
    }
    const lumaVec = normalizeZeroMean(luma);

    // 3 horizontal RGB bands (hair/forehead, eyes/midface, mouth/chin)
    const bands = new Array(9).fill(0);
    const bandCounts = [0, 0, 0];
    sampleCanvas.width = 12;
    sampleCanvas.height = 12;
    sampleCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 12, 12);
    const rgbRaw = sampleCtx.getImageData(0, 0, 12, 12).data;
    for (let y = 0; y < 12; y += 1) {
      const b = Math.min(2, Math.floor(y / 4));
      for (let x = 0; x < 12; x += 1) {
        const idx = (y * 12 + x) * 4;
        bands[b * 3] += rgbRaw[idx] / 255;
        bands[b * 3 + 1] += rgbRaw[idx + 1] / 255;
        bands[b * 3 + 2] += rgbRaw[idx + 2] / 255;
        bandCounts[b] += 1;
      }
    }
    for (let b = 0; b < 3; b += 1) {
      bands[b * 3] /= bandCounts[b];
      bands[b * 3 + 1] /= bandCounts[b];
      bands[b * 3 + 2] /= bandCounts[b];
    }

    const noseDropRatio = (nose.y - midEyeY) / eyeDist;
    const noseYawRatio = Math.abs(nose.x - midEyeX) / eyeDist;
    if (noseYawRatio > 0.45) {
      return { ok: false, reason: 'Look straight ahead' };
    }

    let earToEyeRatio = null;
    if (isValidKp(m.left_ear, 0.35) && isValidKp(m.right_ear, 0.35)) {
      earToEyeRatio = dist(m.left_ear, m.right_ear) / eyeDist;
    }

    // Small thumbnail for Settings display
    sampleCanvas.width = 96;
    sampleCanvas.height = 96;
    sampleCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 96, 96);
    const thumb = sampleCanvas.toDataURL('image/jpeg', 0.65);

    return {
      ok: true,
      sample: { lumaVec, bands, noseDropRatio, earToEyeRatio, thumb }
    };
  }

  function compareFaceToProfile(sample, savedFace) {
    if (!sample || !savedFace) return 0;
    const corr = dotProduct(sample.lumaVec, savedFace.lumaVec); // -1..1
    const lumaSim = Math.max(0, Math.min(1, (corr + 0.1) / 0.95));

    const dropDiff = Math.abs(sample.noseDropRatio - savedFace.noseDropRatio);
    let geomSim = Math.max(0, 1 - dropDiff / 0.65);
    if (sample.earToEyeRatio !== null && savedFace.earToEyeRatio !== null) {
      const earDiff = Math.abs(sample.earToEyeRatio - savedFace.earToEyeRatio);
      const earSim = Math.max(0, 1 - earDiff / 1.1);
      geomSim = geomSim * 0.55 + earSim * 0.45;
    }

    let sq = 0;
    for (let i = 0; i < 9; i += 1) {
      const d = sample.bands[i] - savedFace.bands[i];
      sq += d * d;
    }
    const colorDist = Math.sqrt(sq / 9);
    const colorSim = Math.max(0, 1 - colorDist / 0.45);

    return lumaSim * 0.48 + geomSim * 0.32 + colorSim * 0.2;
  }

  function extractTorsoHistogram(videoEl, keypoints) {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return null;
    const m = kpMap(keypoints);
    const ls = m.left_shoulder, rs = m.right_shoulder, lh = m.left_hip, rh = m.right_hip;
    if (!isValidKp(ls, 0.3) || !isValidKp(rs, 0.3) || !isValidKp(lh, 0.3) || !isValidKp(rh, 0.3)) {
      return null;
    }
    const minX = Math.min(ls.x, rs.x, lh.x, rh.x);
    const maxX = Math.max(ls.x, rs.x, lh.x, rh.x);
    const minY = Math.min(ls.y, rs.y, lh.y, rh.y);
    const maxY = Math.max(ls.y, rs.y, lh.y, rh.y);
    const w = maxX - minX;
    const h = maxY - minY;
    if (w < 16 || h < 16) return null;

    const sx = Math.max(0, Math.round(minX + w * 0.2));
    const sy = Math.max(0, Math.round(minY + h * 0.15));
    const sw = Math.min(videoEl.videoWidth - sx, Math.max(8, Math.round(w * 0.6)));
    const sh = Math.min(videoEl.videoHeight - sy, Math.max(8, Math.round(h * 0.7)));

    sampleCanvas.width = 12;
    sampleCanvas.height = 12;
    sampleCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 12, 12);
    const px = sampleCtx.getImageData(0, 0, 12, 12).data;
    const bins = new Array(24).fill(0); // 8 R + 8 G + 8 B coarse histogram
    const total = px.length / 4;
    for (let i = 0; i < px.length; i += 4) {
      bins[Math.min(7, px[i] >> 5)] += 1;
      bins[8 + Math.min(7, px[i + 1] >> 5)] += 1;
      bins[16 + Math.min(7, px[i + 2] >> 5)] += 1;
    }
    return bins.map((c) => c / total);
  }

  function histogramSimilarity(h1, h2) {
    if (!h1 || !h2) return 1;
    let inter = 0;
    for (let i = 0; i < h1.length; i += 1) {
      inter += Math.min(h1[i], h2[i]);
    }
    return inter / 3; // 0..1 across R,G,B histograms
  }

  function extractBodySample(videoEl, keypoints) {
    const m = kpMap(keypoints);
    const req = ['left_shoulder', 'right_shoulder', 'left_hip', 'right_hip', 'left_knee', 'right_knee'];
    if (!req.every((n) => isValidKp(m[n], 0.35))) {
      return { ok: false, reason: 'Show shoulders, hips & knees' };
    }

    const shoulderW = dist(m.left_shoulder, m.right_shoulder);
    const midS = { x: (m.left_shoulder.x + m.right_shoulder.x) / 2, y: (m.left_shoulder.y + m.right_shoulder.y) / 2 };
    const midH = { x: (m.left_hip.x + m.right_hip.x) / 2, y: (m.left_hip.y + m.right_hip.y) / 2 };
    const midK = { x: (m.left_knee.x + m.right_knee.x) / 2, y: (m.left_knee.y + m.right_knee.y) / 2 };

    const torsoLen = dist(midS, midH);
    const thighLen = dist(midH, midK);
    if (torsoLen < 25 || thighLen < 20 || shoulderW < 15) {
      return { ok: false, reason: 'Move back slightly' };
    }

    const ratios = {
      shoulderToTorso: shoulderW / torsoLen,
      torsoToThigh: torsoLen / thighLen,
      upperToForearm: null,
      thighToShin: null
    };

    if (isValidKp(m.left_ankle, 0.35) && isValidKp(m.right_ankle, 0.35)) {
      const midA = { x: (m.left_ankle.x + m.right_ankle.x) / 2, y: (m.left_ankle.y + m.right_ankle.y) / 2 };
      const shinLen = dist(midK, midA);
      if (shinLen > 15) ratios.thighToShin = thighLen / shinLen;
    }

    const ls = [m.left_shoulder, m.left_elbow, m.left_wrist];
    const rs = [m.right_shoulder, m.right_elbow, m.right_wrist];
    if (ls.every((p) => isValidKp(p, 0.35))) {
      const f = dist(ls[1], ls[2]);
      if (f > 10) ratios.upperToForearm = dist(ls[0], ls[1]) / f;
    } else if (rs.every((p) => isValidKp(p, 0.35))) {
      const f = dist(rs[1], rs[2]);
      if (f > 10) ratios.upperToForearm = dist(rs[0], rs[1]) / f;
    }

    return { ok: true, sample: ratios };
  }

  function checkLiveBodyConsistency(keypoints) {
    if (!profile || !profile.body) return true;
    const m = kpMap(keypoints);
    let checks = 0;
    let passed = 0;

    // Check visible upper-to-forearm proportion
    const best = pickBestArm(keypoints);
    if (best && profile.body.upperToForearm) {
      const upper = dist(best.points[0], best.points[1]);
      const fore = dist(best.points[1], best.points[2]);
      if (fore > 12 && upper > 12) {
        const liveRatio = upper / fore;
        const err = Math.abs(liveRatio - profile.body.upperToForearm) / profile.body.upperToForearm;
        checks += 1;
        if (err <= 0.48) passed += 1;
      }
    }

    // Check thigh-to-shin if side legs are visible
    if (profile.body.thighToShin && isValidKp(m.left_hip, 0.35) && isValidKp(m.left_knee, 0.35) && isValidKp(m.left_ankle, 0.35)) {
      const thigh = dist(m.left_hip, m.left_knee);
      const shin = dist(m.left_knee, m.left_ankle);
      if (shin > 12 && thigh > 12) {
        const err = Math.abs((thigh / shin) - profile.body.thighToShin) / profile.body.thighToShin;
        checks += 1;
        if (err <= 0.45) passed += 1;
      }
    }

    // Check torso appearance stays consistent with the person who just passed Face Check
    if (sessionTorsoHist) {
      const liveHist = extractTorsoHistogram(el.video, keypoints);
      if (liveHist) {
        checks += 1;
        const sim = histogramSimilarity(sessionTorsoHist, liveHist);
        if (sim >= 0.42) passed += 1;
      }
    }

    if (checks === 0) return true;
    return passed >= Math.ceil(checks * 0.5);
  }

  // ---- STRICT Anti-False-Positive Plank & Pushup Validator ----
  function checkPushupPosture(keypoints) {
    const m = kpMap(keypoints);
    const hasLH = isValidKp(m.left_hip, 0.3);
    const hasRH = isValidKp(m.right_hip, 0.3);
    const hasLS = isValidKp(m.left_shoulder, 0.32);
    const hasRS = isValidKp(m.right_shoulder, 0.32);

    // 1. Must see at least one shoulder AND one hip (kills chest-up laptop sitting/standing)
    if ((!hasLS && !hasRS) || (!hasLH && !hasRH)) {
      return { ok: false, reason: 'Step back — full body & hips must be visible' };
    }

    const midS = hasLS && hasRS
      ? { x: (m.left_shoulder.x + m.right_shoulder.x) / 2, y: (m.left_shoulder.y + m.right_shoulder.y) / 2 }
      : (hasLS ? m.left_shoulder : m.right_shoulder);
    const midH = hasLH && hasRH
      ? { x: (m.left_hip.x + m.right_hip.x) / 2, y: (m.left_hip.y + m.right_hip.y) / 2 }
      : (hasLH ? m.left_hip : m.right_hip);

    const torsoDX = Math.abs(midH.x - midS.x);
    const torsoDY = Math.abs(midH.y - midS.y);
    const torsoAngleFromHorizontal = (Math.atan2(torsoDY, torsoDX) * 180) / Math.PI;
    const isSideHorizontal = torsoAngleFromHorizontal <= MAX_SIDE_TORSO_ANGLE_DEG;

    let isFrontPlank = false;
    let shoulderWidth = 0;
    if (hasLS && hasRS) {
      shoulderWidth = dist(m.left_shoulder, m.right_shoulder);
      const hipBelowShoulderY = midH.y - midS.y;
      // Front-facing plank foreshortens torso height significantly relative to shoulder width
      // Standing upright has hipBelowShoulderY around 1.7–2.6 * shoulderWidth
      const legsSpreadVertical = (() => {
        const legPts = [m.left_knee, m.right_knee, m.left_ankle, m.right_ankle].filter((p) => isValidKp(p, 0.35));
        if (legPts.length === 0) return false;
        const maxLegY = Math.max(...legPts.map((p) => p.y));
        return (maxLegY - midS.y) > shoulderWidth * 2.75;
      })();

      if (shoulderWidth > 18 && hipBelowShoulderY <= shoulderWidth * MAX_FRONT_TORSO_RATIO && hipBelowShoulderY >= -shoulderWidth * 0.4 && !legsSpreadVertical) {
        isFrontPlank = true;
      }
    }

    if (!isSideHorizontal && !isFrontPlank) {
      return { ok: false, reason: 'Get in plank position (standing ignored)' };
    }

    // 2. Side-view straight-body check (rejects bending over / sitting at a desk)
    if (isSideHorizontal) {
      const kneePairs = [
        [m.left_shoulder, m.left_hip, m.left_knee],
        [m.right_shoulder, m.right_hip, m.right_knee]
      ];
      for (const [s, h, k] of kneePairs) {
        if (isValidKp(s, 0.35) && isValidKp(h, 0.35) && isValidKp(k, 0.35)) {
          const hipAngle = computeAngle(s, h, k);
          if (hipAngle < MIN_SIDE_HIP_ANGLE_DEG) {
            return { ok: false, reason: 'Keep body straight in plank' };
          }
          break;
        }
      }
    }

    return { ok: true, mode: isSideHorizontal ? 'side' : 'front' };
  }

  function pickBestArm(keypoints) {
    const m = kpMap(keypoints);
    const left = [m.left_shoulder, m.left_elbow, m.left_wrist];
    const right = [m.right_shoulder, m.right_elbow, m.right_wrist];

    const leftValid = left.every((k) => isValidKp(k, MIN_CONF));
    const rightValid = right.every((k) => isValidKp(k, MIN_CONF));

    const leftScore = leftValid ? (left[0].score + left[1].score + left[2].score) / 3 : -1;
    const rightScore = rightValid ? (right[0].score + right[1].score + right[2].score) / 3 : -1;

    if (leftScore < 0 && rightScore < 0) return null;

    if (activeArmSide === 'L' && leftValid && (!rightValid || rightScore < leftScore + ARM_SWITCH_MARGIN)) {
      return { side: 'L', points: left };
    }
    if (activeArmSide === 'R' && rightValid && (!leftValid || leftScore < rightScore + ARM_SWITCH_MARGIN)) {
      return { side: 'R', points: right };
    }
    return leftScore >= rightScore
      ? { side: 'L', points: left }
      : { side: 'R', points: right };
  }

  function resetRepAnchor() {
    upShoulderY = null;
    upWristY = null;
    maxShoulderDropInRep = 0;
    maxWristDriftInRep = 0;
  }

  function processMainFrame(keypoints, sessionToken) {
    if (goalStopTriggered || !isRunning || sessionToken !== cameraSessionId) return;

    // Phase A: Face Verification Gate before any rep counting or recording starts
    if (!sessionVerified) {
      const sampleRes = extractFaceSample(el.video, keypoints);
      if (!sampleRes.ok) {
        verifyMatchFrames = 0;
        setPostureBanner(`Face Check: ${sampleRes.reason}`, '');
        return;
      }
      const sim = compareFaceToProfile(sampleRes.sample, profile.face);
      if (sim >= FACE_MATCH_THRESHOLD) {
        verifyMatchFrames += 1;
        setPostureBanner(`Verifying ${profile.name}… (${verifyMatchFrames}/${FACE_MATCH_FRAMES_REQUIRED})`, 'ok');
        if (verifyMatchFrames >= FACE_MATCH_FRAMES_REQUIRED) {
          sessionVerified = true;
          sessionTorsoHist = extractTorsoHistogram(el.video, keypoints);
          bodyMismatchFrames = 0;
          bodyMismatchActive = false;
          playVerifiedSound();
          setPostureBanner(`Verified ${profile.name} — get in plank!`, 'ok');
          // Auto-start recording now that the right person is verified
          if (typeof MediaRecorder !== 'undefined' && !isRecording) {
            startAutoRecording();
          }
          setStatus(isRecording ? 'REC' : 'Verified', isRecording ? 'recording' : 'complete');
        }
      } else {
        verifyMatchFrames = 0;
        setPostureBanner(`Face mismatch — only ${profile.name} can count reps`, 'danger');
        setStatus('Locked', 'warning');
      }
      return;
    }

    // Phase B: Continuous identity sanity check while counting
    if (!checkLiveBodyConsistency(keypoints)) {
      bodyMismatchFrames += 1;
      if (bodyMismatchFrames >= 6) {
        bodyMismatchActive = true;
        candidateFrames = 0;
        setPostureBanner(`Different person detected — counting paused`, 'danger');
        return;
      }
    } else {
      bodyMismatchFrames = Math.max(0, bodyMismatchFrames - 1);
      if (bodyMismatchActive && bodyMismatchFrames === 0) {
        bodyMismatchActive = false;
      }
      // Lock torso appearance baseline on first valid plank frames if missed during close-up face check
      if (!sessionTorsoHist) {
        sessionTorsoHist = extractTorsoHistogram(el.video, keypoints);
      }
    }
    if (bodyMismatchActive) return;

    // Phase C: Strict Plank Posture Gate (stops standing / air waving completely)
    const posture = checkPushupPosture(keypoints);
    if (!posture.ok) {
      candidateFrames = 0;
      if (phase === 'down') {
        phase = 'up';
        el.livePhase.textContent = 'UP';
        resetRepAnchor();
      }
      setPostureBanner(posture.reason, '');
      return;
    }

    const best = pickBestArm(keypoints);
    if (!best) {
      candidateFrames = 0;
      activeArmSide = null;
      setPostureBanner('Keep at least one arm clearly visible', '');
      return;
    }

    const [shoulder, elbow, wrist] = best.points;
    const armLen = dist(shoulder, elbow) + dist(elbow, wrist);

    // Hands must be anchored below shoulders (blocks raising hands in the air)
    if (wrist.y < shoulder.y - armLen * 0.14) {
      candidateFrames = 0;
      setPostureBanner('Hands must stay down on the floor', '');
      return;
    }

    setPostureBanner('Plank locked — ready to count', 'ok');

    if (activeArmSide !== best.side) {
      activeArmSide = best.side;
      candidateFrames = 0;
      smoothedAngle = computeAngle(shoulder, elbow, wrist);
      resetRepAnchor();
    } else {
      const rawAngle = computeAngle(shoulder, elbow, wrist);
      smoothedAngle = smoothedAngle * 0.6 + rawAngle * 0.4;
    }

    // Track anchor position while UP so we confirm shoulder drops while wrist stays planted
    if (phase === 'up') {
      if (upShoulderY === null || shoulder.y < upShoulderY) upShoulderY = shoulder.y;
      if (upWristY === null) upWristY = wrist.y;
      else upWristY = upWristY * 0.85 + wrist.y * 0.15;

      if (smoothedAngle <= DOWN_THRESHOLD) {
        candidateFrames += 1;
        if (candidateFrames >= HOLD_FRAMES) {
          phase = 'down';
          candidateFrames = 0;
          maxShoulderDropInRep = Math.max(0, shoulder.y - upShoulderY);
          maxWristDriftInRep = Math.abs(wrist.y - upWristY);
          el.livePhase.textContent = 'DOWN';
        }
      } else {
        candidateFrames = 0;
      }
    } else if (phase === 'down') {
      if (upShoulderY !== null) {
        maxShoulderDropInRep = Math.max(maxShoulderDropInRep, shoulder.y - upShoulderY);
      }
      if (upWristY !== null) {
        maxWristDriftInRep = Math.max(maxWristDriftInRep, Math.abs(wrist.y - upWristY));
      }

      const now = performance.now();
      if (smoothedAngle >= UP_THRESHOLD && now - lastRepTime >= MIN_REP_INTERVAL_MS) {
        candidateFrames += 1;
        if (candidateFrames >= HOLD_FRAMES) {
          const minDropRequired = Math.max(6, armLen * MIN_SHOULDER_DROP_FACTOR);
          const wristPlantedOk = maxWristDriftInRep <= Math.max(maxShoulderDropInRep * 0.95, armLen * 0.28);

          phase = 'up';
          candidateFrames = 0;

          if (maxShoulderDropInRep >= minDropRequired && wristPlantedOk) {
            lastRepTime = now;
            const goal = getActiveGoalState();
            const prevTotal = goal.done + liveSetReps;
            liveSetReps += 1;
            const newTotal = goal.done + liveSetReps;
            const crossedGoal = prevTotal < goal.target && newTotal >= goal.target;

            lastRepFlashUntil = now + 500;
            el.liveSetReps.textContent = String(liveSetReps);
            el.livePhase.textContent = 'UP';
            updateLiveLeftReadout();
            playRepSound(crossedGoal);

            if (crossedGoal) {
              triggerGoalAutoStop(sessionToken);
            }
          } else {
            el.livePhase.textContent = 'UP';
            setPostureBanner('Rep ignored — lower your chest with hands planted', '');
          }
          resetRepAnchor();
        }
      } else {
        candidateFrames = 0;
      }
    }
  }

  // ---- Auto-Stop on Daily/Test Goal ----
  function triggerGoalAutoStop(sessionToken) {
    if (goalStopTriggered) return;
    goalStopTriggered = true;

    const goal = getActiveGoalState();
    el.livePhase.textContent = 'DONE';
    setStatus('Goal hit! Saving…', 'complete');
    setPostureBanner('GOAL COMPLETE!', 'ok');

    goalStopTimer = setTimeout(() => {
      goalStopTimer = null;
      if (!isRunning || sessionToken !== cameraSessionId) return;

      const finalReps = liveSetReps;
      if (finalReps > 0) {
        if (isTestMode) {
          testDone += finalReps;
        } else {
          logReps(finalReps, 'camera');
        }
      }

      stopCamera(finalReps > 0, finalReps);
      resetCounterState();
      renderStats();

      showNotice(
        isTestMode
          ? `Test goal hit (${testDone}/${testTarget})! Auto-stopped camera & saved clip to History.`
          : `Daily goal hit! Saved ${finalReps} ${finalReps === 1 ? 'rep' : 'reps'} & clip to History.`
      );
    }, AUTO_STOP_DELAY_MS);
  }

  // ---- Overlay Drawing ----
  function drawSkeletonOn(targetCtx, width, height, keypoints, mirrorFlag, strokeOverride = null) {
    const m = kpMap(keypoints);
    const sx = (x) => (mirrorFlag ? width - x : x);
    const strokeColor = strokeOverride || (goalStopTriggered || performance.now() < lastRepFlashUntil
      ? '#22c55e'
      : phase === 'down'
        ? '#f59e0b'
        : '#38bdf8');

    targetCtx.lineWidth = Math.max(3, width * 0.008);
    targetCtx.strokeStyle = strokeColor;
    targetCtx.lineCap = 'round';

    for (const [aName, bName] of SKELETON_EDGES) {
      const a = m[aName];
      const b = m[bName];
      if (!isValidKp(a, MIN_CONF) || !isValidKp(b, MIN_CONF)) continue;
      targetCtx.beginPath();
      targetCtx.moveTo(sx(a.x), a.y);
      targetCtx.lineTo(sx(b.x), b.y);
      targetCtx.stroke();
    }

    for (const kp of keypoints) {
      if (!isValidKp(kp, MIN_CONF)) continue;
      targetCtx.beginPath();
      targetCtx.arc(sx(kp.x), kp.y, Math.max(5, width * 0.012), 0, Math.PI * 2);
      targetCtx.fillStyle = '#ffffff';
      targetCtx.fill();
      targetCtx.lineWidth = 2;
      targetCtx.strokeStyle = strokeColor;
      targetCtx.stroke();
    }
  }

  function roundRect(context, x, y, width, height, radius) {
    context.beginPath();
    context.moveTo(x + radius, y);
    context.lineTo(x + width - radius, y);
    context.quadraticCurveTo(x + width, y, x + width, y + radius);
    context.lineTo(x + width, y + height - radius);
    context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    context.lineTo(x + radius, y + height);
    context.quadraticCurveTo(x, y + height, x, y + height - radius);
    context.lineTo(x, y + radius);
    context.quadraticCurveTo(x, y, x + radius, y);
    context.closePath();
  }

  function drawCanvasHUD() {
    const w = el.canvas.width;
    const h = el.canvas.height;
    const pad = Math.round(w * 0.03);
    const goal = getActiveGoalState();
    const doneWithLive = goal.done + liveSetReps;

    const boxW = Math.min(w * 0.72, 320);
    const boxH = Math.round(Math.max(58, h * 0.1));
    ctx.save();
    ctx.fillStyle = goalStopTriggered ? 'rgba(22, 101, 52, 0.88)' : 'rgba(11, 15, 23, 0.76)';
    roundRect(ctx, pad, pad, boxW, boxH, 12);
    ctx.fill();

    let headerText = getDayTitleLabel(goal.today, goal.isTest);
    if (!sessionVerified) headerText = `VERIFYING ${profile ? profile.name.toUpperCase() : ''}`;
    if (goalStopTriggered) headerText = 'GOAL COMPLETE!';

    ctx.fillStyle = goalStopTriggered ? '#bbf7d0' : goal.isTest ? '#fcd34d' : '#38bdf8';
    ctx.font = `700 ${Math.round(boxH * 0.24)}px -apple-system, sans-serif`;
    ctx.fillText(headerText, pad + 12, pad + boxH * 0.36, boxW - 24);

    ctx.fillStyle = '#eef2ff';
    ctx.font = `800 ${Math.round(boxH * 0.4)}px -apple-system, sans-serif`;
    ctx.fillText(`SET ${liveSetReps}  |  ${doneWithLive}/${goal.target}`, pad + 12, pad + boxH * 0.82, boxW - 24);

    if (isRecording) {
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(w - pad - 14, pad + 18, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = '700 13px -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('REC', w - pad - 28, pad + 22);
    }
    ctx.restore();
  }

  // ---- MoveNet & Camera Helpers ----
  async function getCameraStream(preferredFacing) {
    const attempts = [
      { video: { facingMode: { ideal: preferredFacing }, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
      { video: { facingMode: preferredFacing }, audio: false },
      { video: true, audio: false }
    ];
    let lastErr = null;
    for (const c of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(c);
      } catch (err) {
        lastErr = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) throw err;
      }
    }
    throw lastErr || new Error('Camera unavailable');
  }

  function waitForVideoReady(videoEl, timeoutMs = 3000) {
    if (videoEl.readyState >= 1 && videoEl.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        videoEl.removeEventListener('loadedmetadata', done);
        videoEl.removeEventListener('loadeddata', done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      videoEl.addEventListener('loadedmetadata', done);
      videoEl.addEventListener('loadeddata', done);
    });
  }

  function waitForTfScripts(timeoutMs = 7000) {
    if (typeof tf !== 'undefined' && typeof poseDetection !== 'undefined') return Promise.resolve(true);
    return new Promise((resolve) => {
      const start = Date.now();
      const iv = setInterval(() => {
        if (typeof tf !== 'undefined' && typeof poseDetection !== 'undefined') {
          clearInterval(iv);
          resolve(true);
        } else if (Date.now() - start >= timeoutMs) {
          clearInterval(iv);
          resolve(false);
        }
      }, 200);
    });
  }

  async function ensureDetector() {
    if (detector) {
      aiStatus = 'Live';
      return detector;
    }
    if (detectorLoading || aiDisabled) return null;
    detectorLoading = true;
    aiStatus = 'Loading AI…';
    try {
      const ok = await waitForTfScripts(7000);
      if (!ok) {
        aiStatus = 'AI scripts failed';
        return null;
      }
      await tf.ready();
      try { await tf.setBackend('webgl'); } catch (_) { await tf.setBackend('cpu'); }
      detector = await poseDetection.createDetector(
        poseDetection.SupportedModels.MoveNet,
        { modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING }
      );
      aiStatus = 'Live';
      aiErrorCount = 0;
      return detector;
    } catch (err) {
      aiStatus = `AI error: ${(err && err.message ? err.message : String(err)).slice(0, 48)}`;
      return null;
    } finally {
      detectorLoading = false;
    }
  }

  // ---- Main Camera Loop ----
  async function startCamera() {
    if (isStartingCamera || isRunning || !profile) return;
    initAudio();
    clearNotice();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showNotice('Camera requires HTTPS in Safari or a modern desktop browser.', true);
      return;
    }

    if (isTestMode && testDone >= testTarget) {
      testDone = 0;
      resetCounterState();
      renderStats();
    }

    sessionVerified = false;
    verifyMatchFrames = 0;
    sessionTorsoHist = null;
    bodyMismatchFrames = 0;
    bodyMismatchActive = false;
    resetRepAnchor();

    isStartingCamera = true;
    const sessionToken = ++cameraSessionId;
    el.startCamBtn.disabled = true;
    el.flipCamBtn.disabled = true;
    setStatus('Opening camera…');

    try {
      const acquired = await getCameraStream(facingMode);
      if (sessionToken !== cameraSessionId) {
        acquired.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = acquired;
      el.video.setAttribute('playsinline', '');
      el.video.setAttribute('webkit-playsinline', '');
      el.video.playsInline = true;
      el.video.muted = true;
      el.video.autoplay = true;
      el.video.classList.toggle('mirrored', facingMode === 'user');
      el.video.srcObject = stream;

      await waitForVideoReady(el.video, 3000);
      if (sessionToken !== cameraSessionId) return;
      try { await el.video.play(); } catch (_) {}
      if (sessionToken !== cameraSessionId) return;

      el.canvas.width = el.video.videoWidth || 640;
      el.canvas.height = el.video.videoHeight || 480;
      el.cameraOverlayHint.classList.add('hidden');
      isRunning = true;
      el.startCamBtn.textContent = 'Stop Camera';
      setStatus('Loading AI…');
      setPostureBanner(`Step 1: Look at camera to verify ${profile.name}`, '');
      requestWakeLock();
      loop(sessionToken);

      ensureDetector().then(() => {
        if (isRunning && sessionToken === cameraSessionId && !sessionVerified) {
          setStatus(detector ? 'Face Check' : aiStatus, detector ? 'warning' : '');
        }
      });
    } catch (err) {
      if (sessionToken === cameraSessionId) {
        stopCamera(false);
        const msg = (err && err.name) ? `${err.name}: ${err.message || ''}` : String(err);
        setStatus('Cam error');
        showNotice(`Could not start camera (${msg}). Allow camera permission in browser settings.`, true);
      }
    } finally {
      isStartingCamera = false;
      el.startCamBtn.disabled = false;
      el.flipCamBtn.disabled = false;
    }
  }

  function stopCamera(saveClipIfPositive = true, repsOverride = null) {
    cameraSessionId += 1;
    clearGoalStopTimer();
    const repsToUse = repsOverride !== null ? repsOverride : liveSetReps;
    const shouldSave = saveClipIfPositive && repsToUse > 0;

    isRunning = false;
    lastKeypoints = [];

    if (isRecording) {
      stopRecording(shouldSave, repsToUse);
    }
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    el.video.srcObject = null;
    ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
    el.startCamBtn.textContent = 'Start Camera';
    el.cameraOverlayHint.classList.remove('hidden');
    setStatus('Idle');
    setPostureBanner('', '');
    releaseWakeLock();
  }

  async function runPoseDetection(sessionToken) {
    if (!detector || isDetecting || aiDisabled || goalStopTriggered) return;
    if (el.video.readyState < 2 || el.video.videoWidth === 0) return;

    isDetecting = true;
    try {
      const poses = await detector.estimatePoses(el.video, { flipHorizontal: false });
      if (!isRunning || sessionToken !== cameraSessionId || goalStopTriggered) return;

      lastKeypoints = poses[0]?.keypoints || [];
      aiErrorCount = 0;
      if (lastKeypoints.length > 0) {
        processMainFrame(lastKeypoints, sessionToken);
      } else {
        candidateFrames = 0;
        verifyMatchFrames = 0;
      }
    } catch (err) {
      if (!isRunning || sessionToken !== cameraSessionId) return;
      aiErrorCount += 1;
      if (!aiFallbackTried && typeof tf !== 'undefined') {
        aiFallbackTried = true;
        try { await tf.setBackend('cpu'); await tf.ready(); } catch (_) {}
      } else if (aiErrorCount >= 3) {
        aiDisabled = true;
        setStatus('AI stopped', 'warning');
      }
    } finally {
      isDetecting = false;
    }
  }

  function compositeRecordingFrame() {
    if (!recordCanvas || !recordCtx || el.video.readyState < 2) return;
    const w = recordCanvas.width;
    const h = recordCanvas.height;
    recordCtx.fillStyle = '#06090f';
    recordCtx.fillRect(0, 0, w, h);
    recordCtx.save();
    if (facingMode === 'user') {
      recordCtx.translate(w, 0);
      recordCtx.scale(-1, 1);
    }
    recordCtx.drawImage(el.video, 0, 0, w, h);
    recordCtx.restore();
    recordCtx.drawImage(el.canvas, 0, 0, w, h);
  }

  function loop(sessionToken) {
    if (!isRunning || sessionToken !== cameraSessionId) return;

    if (el.video.readyState >= 2 && el.video.videoWidth > 0) {
      if (el.canvas.width !== el.video.videoWidth || el.canvas.height !== el.video.videoHeight) {
        el.canvas.width = el.video.videoWidth;
        el.canvas.height = el.video.videoHeight;
      }
      runPoseDetection(sessionToken);
    }

    ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
    if (lastKeypoints.length > 0 && sessionVerified) {
      drawSkeletonOn(ctx, el.canvas.width, el.canvas.height, lastKeypoints, facingMode === 'user');
    }
    drawCanvasHUD();

    if (isRecording) compositeRecordingFrame();
    rafId = requestAnimationFrame(() => loop(sessionToken));
  }

  // ---- Auto Recording & Save to IndexedDB History ----
  function pickMimeType() {
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    const candidates = [
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm'
    ];
    for (const type of candidates) {
      try { if (MediaRecorder.isTypeSupported(type)) return type; } catch (_) {}
    }
    return '';
  }

  function createRecorderWithFallback(targetStream, preferredMime) {
    const attempts = [];
    if (preferredMime) {
      attempts.push({ mimeType: preferredMime, videoBitsPerSecond: 1100000 });
      attempts.push({ mimeType: preferredMime });
    }
    attempts.push({});
    let lastErr = null;
    for (const opts of attempts) {
      try { return new MediaRecorder(targetStream, opts); } catch (err) { lastErr = err; }
    }
    throw lastErr || new Error('MediaRecorder unavailable');
  }

  function cleanupRecorderStream(recStream) {
    if (recStream) recStream.getTracks().forEach((t) => t.stop());
    if (recordStream === recStream) {
      recordStream = null;
      recordCanvas = null;
      recordCtx = null;
    }
  }

  function startAutoRecording() {
    if (!isRunning || isRecording || typeof MediaRecorder === 'undefined') return;
    try {
      const localCanvas = document.createElement('canvas');
      localCanvas.width = el.canvas.width || 640;
      localCanvas.height = el.canvas.height || 480;
      recordCanvas = localCanvas;
      recordCtx = localCanvas.getContext('2d');
      compositeRecordingFrame();

      const localStream = localCanvas.captureStream(24);
      recordStream = localStream;

      const preferredMime = pickMimeType();
      const recorder = createRecorderWithFallback(localStream, preferredMime);
      const chunks = [];
      const nowDate = new Date();
      const meta = {
        dateKey: toDateKey(nowDate),
        dayLabel: getDayTitleLabel(nowDate, isTestMode),
        isTest: isTestMode,
        saveClip: false,
        finalReps: 0
      };
      activeRecordingMeta = meta;
      mediaRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onerror = () => {
        cleanupRecorderStream(localStream);
        if (mediaRecorder === recorder) {
          mediaRecorder = null;
          isRecording = false;
          activeRecordingMeta = null;
        }
      };

      recorder.onstop = async () => {
        cleanupRecorderStream(localStream);
        if (!meta.saveClip || meta.finalReps <= 0) return;

        const mime = preferredMime || recorder.mimeType || 'video/mp4';
        const ext = mime.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(chunks, { type: mime });
        if (blob.size === 0) return;

        const ts = Date.now();
        const record = {
          id: `vid_${ts}_${Math.random().toString(36).slice(2, 6)}`,
          dateKey: meta.dateKey,
          dayLabel: meta.dayLabel,
          reps: meta.finalReps,
          isTest: meta.isTest,
          mimeType: mime,
          ext,
          sizeBytes: blob.size,
          createdAt: ts,
          blob
        };

        const saved = await saveProofVideo(record);
        updateHistoryBadge();
        if (currentView === 'history') renderHistoryView();

        if (saved) {
          const repWord = meta.finalReps === 1 ? 'rep' : 'reps';
          showNotice(`Saved video proof to History: ${meta.dayLabel} — ${meta.finalReps} ${repWord}`);
        } else {
          const fileName = `pushup-${meta.dateKey}-${meta.finalReps}reps.${ext}`;
          showProofActions(blob, fileName, `History full — save clip manually (${(blob.size / 1024 / 1024).toFixed(1)} MB)`);
        }
      };

      recorder.start(250);
      isRecording = true;
    } catch (_) {
      cleanupRecorderStream(recordStream);
    }
  }

  function stopRecording(saveClip = false, repsOverride = null) {
    const recorder = mediaRecorder;
    if (!recorder) return;

    if (activeRecordingMeta) {
      activeRecordingMeta.saveClip = Boolean(saveClip);
      activeRecordingMeta.finalReps = repsOverride !== null ? repsOverride : liveSetReps;
    }
    isRecording = false;
    mediaRecorder = null;
    activeRecordingMeta = null;

    try {
      if (recorder.state !== 'inactive') recorder.stop();
      else cleanupRecorderStream(recordStream);
    } catch (_) {
      cleanupRecorderStream(recordStream);
    }
  }

  // ---- Share / Download Helper ----
  function showProofActions(blob, fileName, summaryText) {
    if (lastProofObjectUrl) {
      URL.revokeObjectURL(lastProofObjectUrl);
      lastProofObjectUrl = null;
    }
    const url = URL.createObjectURL(blob);
    lastProofObjectUrl = url;

    el.proofResultArea.innerHTML = '';
    el.proofResultArea.classList.remove('hidden');

    const text = document.createElement('span');
    text.textContent = summaryText;

    const actions = document.createElement('div');
    actions.className = 'proof-actions';

    let file = null;
    try { file = new File([blob], fileName, { type: blob.type }); } catch (_) {}
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = 'btn btn-primary small';
      shareBtn.textContent = 'Share';
      shareBtn.addEventListener('click', async () => {
        try { await navigator.share({ files: [file], title: 'Pushup 365 Proof' }); } catch (_) {}
      });
      actions.appendChild(shareBtn);
    }

    const dl = document.createElement('a');
    dl.href = url;
    dl.download = fileName;
    dl.className = 'btn btn-secondary small';
    dl.style.textDecoration = 'none';
    dl.textContent = 'Save';
    actions.appendChild(dl);

    el.proofResultArea.appendChild(text);
    el.proofResultArea.appendChild(actions);
  }

  // ---- History View Rendering & Playback Modal ----
  async function renderHistoryView() {
    const items = await listProofVideos();
    el.menuHistoryBadge.textContent = String(items.length);

    const totalBytes = items.reduce((s, it) => s + (it.sizeBytes || 0), 0);
    el.historyStorageInfo.textContent = `${items.length} ${items.length === 1 ? 'video' : 'videos'} · ${(totalBytes / 1024 / 1024).toFixed(1)} MB on this device`;

    el.historyList.innerHTML = '';
    if (items.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-item';
      p.textContent = 'No video proofs saved yet. Complete a camera set and it will save here labeled by day and rep count.';
      el.historyList.appendChild(p);
      return;
    }

    items.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'history-item';

      const top = document.createElement('div');
      top.className = 'history-item-top';

      const info = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'history-title';
      const repText = `${item.reps} ${item.reps === 1 ? 'rep' : 'reps'}`;
      title.textContent = `${item.dayLabel} — ${repText}`;

      const sub = document.createElement('div');
      sub.className = 'history-sub';
      const t = new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      sub.textContent = `${t} · ${(item.sizeBytes / 1024 / 1024).toFixed(2)} MB`;

      info.appendChild(title);
      info.appendChild(sub);

      const badge = document.createElement('span');
      badge.className = item.isTest ? 'badge test-mode' : 'badge';
      badge.textContent = item.isTest ? 'TEST' : repText;

      top.appendChild(info);
      top.appendChild(badge);

      const actions = document.createElement('div');
      actions.className = 'proof-actions';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-primary small';
      playBtn.textContent = 'Play';
      playBtn.addEventListener('click', () => openVideoModal(item));

      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = 'btn btn-secondary small';
      shareBtn.textContent = 'Share / Save';
      shareBtn.addEventListener('click', () => shareOrDownloadRecord(item));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger-outline small';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        if (!confirm(`Delete proof video "${item.dayLabel} — ${repText}"?`)) return;
        await deleteProofVideo(item.id);
        renderHistoryView();
      });

      actions.appendChild(playBtn);
      actions.appendChild(shareBtn);
      actions.appendChild(delBtn);

      card.appendChild(top);
      card.appendChild(actions);
      el.historyList.appendChild(card);
    });
  }

  async function shareOrDownloadRecord(item) {
    const fileName = `${item.dayLabel.replace(/[^a-zA-Z0-9-]+/g, '-')}-${item.reps}reps.${item.ext || 'mp4'}`;
    let file = null;
    try { file = new File([item.blob], fileName, { type: item.mimeType || item.blob.type }); } catch (_) {}
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: `${item.dayLabel} — ${item.reps} reps` });
        return;
      } catch (_) {}
    }
    const url = URL.createObjectURL(item.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function openVideoModal(item) {
    closeVideoModal();
    modalObjectUrl = URL.createObjectURL(item.blob);
    const repText = `${item.reps} ${item.reps === 1 ? 'rep' : 'reps'}`;
    el.videoModalTitle.textContent = `${item.dayLabel} — ${repText}`;
    el.videoModalMeta.textContent = `${(item.sizeBytes / 1024 / 1024).toFixed(2)} MB`;
    el.modalVideoPlayer.src = modalObjectUrl;

    el.videoModalActions.innerHTML = '';
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn btn-primary small';
    dlBtn.textContent = 'Share / Save';
    dlBtn.addEventListener('click', () => shareOrDownloadRecord(item));
    el.videoModalActions.appendChild(dlBtn);

    el.videoModal.classList.remove('hidden');
  }

  function closeVideoModal() {
    el.modalVideoPlayer.pause();
    el.modalVideoPlayer.removeAttribute('src');
    el.modalVideoPlayer.load();
    if (modalObjectUrl) {
      URL.revokeObjectURL(modalObjectUrl);
      modalObjectUrl = null;
    }
    el.videoModal.classList.add('hidden');
  }

  // ---- Server Sync ("Join via Code" + "Friends" via Firebase RTDB REST) ----
  function generateRandomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 6; i += 1) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }

  function buildMemberPayload() {
    const today = new Date();
    const key = toDateKey(today);
    const target = getDailyTargetForDate(today);
    const done = getTotalForKey(key);
    return {
      deviceId,
      name: profile ? profile.name : 'Unknown',
      dateKey: key,
      done,
      target,
      completedToday: done >= target,
      streak: getStreak(today),
      yearTotal: getYearTotalDone(),
      updatedAt: Date.now()
    };
  }

  async function syncMemberToServer() {
    const code = settings.serverCode;
    const dbUrl = getActiveDbUrl();
    if (!code || !dbUrl || !profile) return false;
    try {
      const res = await fetch(`${dbUrl}/servers/${code}/members/${deviceId}.json`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildMemberPayload())
      });
      return res.ok;
    } catch (_) {
      return false;
    }
  }

  function renderJoinView() {
    const dbUrl = getActiveDbUrl();
    if (!dbUrl) {
      el.syncStatusBox.textContent = 'Live cross-phone sync is not connected yet. Paste your free Firebase Realtime Database URL in Settings to sync across friends\' phones.';
      el.syncStatusBox.classList.remove('hidden');
    } else {
      el.syncStatusBox.classList.add('hidden');
    }

    if (settings.serverCode) {
      el.activeServerBox.classList.remove('hidden');
      el.activeServerCodeText.textContent = settings.serverCode;
      el.menuFriendsBadge.textContent = settings.serverCode;
      el.menuFriendsBadge.classList.remove('hidden');
    } else {
      el.activeServerBox.classList.add('hidden');
      el.menuFriendsBadge.classList.add('hidden');
    }
  }

  async function handleCreateServer() {
    const dbUrl = getActiveDbUrl();
    const rawTyped = el.serverCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const code = rawTyped.length === 6 ? rawTyped : generateRandomCode();
    el.serverCodeInput.value = code;
    el.joinFeedback.textContent = 'Creating server…';

    if (dbUrl) {
      try {
        const check = await fetch(`${dbUrl}/servers/${code}.json`);
        if (check.ok && (await check.json()) !== null && rawTyped.length === 6) {
          el.joinFeedback.textContent = `Server ${code} already exists — tap Join Server or clear the box to generate a random code.`;
          return;
        }
        const payload = {
          createdAt: Date.now(),
          createdBy: profile ? profile.name : 'Unknown',
          members: { [deviceId]: buildMemberPayload() }
        };
        const res = await fetch(`${dbUrl}/servers/${code}.json`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        el.joinFeedback.textContent = `Could not reach server URL (${err.message}). Check your Firebase URL and database rules.`;
        return;
      }
    }

    settings.serverCode = code;
    saveSettings();
    renderJoinView();
    el.joinFeedback.textContent = dbUrl
      ? `Server ${code} created! Share this 6-character code with your friends.`
      : `Saved code ${code} locally. Add a Firebase URL in Settings to sync across phones.`;
  }

  async function handleJoinServer() {
    const code = el.serverCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    el.serverCodeInput.value = code;
    if (!SERVER_CODE_RE.test(code)) {
      el.joinFeedback.textContent = 'Code must be exactly 6 letters or numbers (no special characters).';
      return;
    }

    const dbUrl = getActiveDbUrl();
    el.joinFeedback.textContent = 'Joining server…';
    if (dbUrl) {
      try {
        const check = await fetch(`${dbUrl}/servers/${code}.json`);
        if (!check.ok) throw new Error(`HTTP ${check.status}`);
        const exists = await check.json();
        if (!exists) {
          el.joinFeedback.textContent = `No server found with code ${code}. Double-check it or tap Create New Server.`;
          return;
        }
        const res = await fetch(`${dbUrl}/servers/${code}/members/${deviceId}.json`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildMemberPayload())
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        el.joinFeedback.textContent = `Could not join server (${err.message}).`;
        return;
      }
    }

    settings.serverCode = code;
    saveSettings();
    renderJoinView();
    el.joinFeedback.textContent = dbUrl
      ? `Joined server ${code}! Open Friends in the menu to see everyone's progress.`
      : `Joined ${code} locally. Add a Firebase URL in Settings for live syncing.`;
  }

  async function renderFriendsView() {
    if (!settings.serverCode) {
      el.friendsNoServer.classList.remove('hidden');
      el.friendsContent.classList.add('hidden');
      return;
    }

    el.friendsNoServer.classList.add('hidden');
    el.friendsContent.classList.remove('hidden');
    el.friendsCodePill.textContent = settings.serverCode;

    const dbUrl = getActiveDbUrl();
    const today = new Date();
    const todayKey = toDateKey(today);
    const todayTarget = getDailyTargetForDate(today);
    let members = [];

    if (!dbUrl) {
      el.friendsSyncWarn.textContent = 'Showing your device only. Paste a free Firebase URL in Settings to see friends live.';
      el.friendsSyncWarn.classList.remove('hidden');
      members = [buildMemberPayload()];
    } else {
      el.friendsSyncWarn.classList.add('hidden');
      await syncMemberToServer();
      try {
        const res = await fetch(`${dbUrl}/servers/${settings.serverCode}/members.json`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const obj = await res.json();
        members = obj && typeof obj === 'object' ? Object.values(obj) : [buildMemberPayload()];
      } catch (err) {
        el.friendsSyncWarn.textContent = `Sync error (${err.message}). Showing your local progress.`;
        el.friendsSyncWarn.classList.remove('hidden');
        members = [buildMemberPayload()];
      }
    }

    const normalized = members.map((m) => {
      const isSameDay = m.dateKey === todayKey;
      const doneToday = isSameDay ? Number(m.done) || 0 : 0;
      const targetToday = isSameDay ? (Number(m.target) || todayTarget) : todayTarget;
      return {
        deviceId: m.deviceId || '',
        name: m.name || 'Friend',
        doneToday,
        targetToday,
        completedToday: doneToday >= targetToday,
        streak: Number(m.streak) || 0,
        yearTotal: Number(m.yearTotal) || 0,
        updatedAt: Number(m.updatedAt) || 0,
        staleDate: !isSameDay
      };
    });

    normalized.sort((a, b) => {
      if (a.completedToday !== b.completedToday) return a.completedToday ? -1 : 1;
      return b.doneToday - a.doneToday;
    });

    const doneCount = normalized.filter((x) => x.completedToday).length;
    el.friendsDoneSummary.textContent = `${doneCount} / ${normalized.length} done today`;
    el.friendsSubtitle.textContent = `Server ${settings.serverCode} · ${todayKey}`;

    el.friendsList.innerHTML = '';
    normalized.forEach((m) => {
      const card = document.createElement('div');
      card.className = `friend-card${m.completedToday ? ' done' : ''}`;

      const top = document.createElement('div');
      top.className = 'friend-top';
      const nameEl = document.createElement('span');
      nameEl.className = 'friend-name';
      nameEl.textContent = m.deviceId === deviceId ? `${m.name} (You)` : m.name;

      const statusEl = document.createElement('span');
      statusEl.className = `friend-status ${m.completedToday ? 'done' : 'pending'}`;
      statusEl.textContent = m.completedToday ? 'DONE' : 'NOT YET';

      top.appendChild(nameEl);
      top.appendChild(statusEl);

      const track = document.createElement('div');
      track.className = 'progress-track thin';
      const fill = document.createElement('div');
      fill.className = 'progress-fill';
      fill.style.width = `${Math.min(100, (m.doneToday / Math.max(1, m.targetToday)) * 100)}%`;
      track.appendChild(fill);

      const meta = document.createElement('div');
      meta.className = 'friend-meta';
      const leftMeta = document.createElement('span');
      leftMeta.textContent = `${m.doneToday} / ${m.targetToday} reps · ${m.streak}d streak`;
      const rightMeta = document.createElement('span');
      if (m.staleDate) {
        rightMeta.textContent = 'Not active today';
      } else if (m.updatedAt) {
        rightMeta.textContent = new Date(m.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
      meta.appendChild(leftMeta);
      meta.appendChild(rightMeta);

      card.appendChild(top);
      card.appendChild(track);
      card.appendChild(meta);
      el.friendsList.appendChild(card);
    });
  }

  // ---- Stats, Sets, Settings & Proof Card ----
  function updateLiveLeftReadout() {
    const goal = getActiveGoalState();
    el.liveLeft.textContent = String(Math.max(0, goal.target - (goal.done + liveSetReps)));
  }

  function renderStats() {
    const today = new Date();
    lastKnownDateKey = toDateKey(today);
    const goal = getActiveGoalState();
    const remaining = Math.max(0, goal.target - goal.done);
    const pre = isPreSeason(today);
    const totalYearTarget = getYearTotalTarget(CHALLENGE_YEAR);
    const yearDone = getYearTotalDone();
    const yearPct = (yearDone / totalYearTarget) * 100;

    el.userChipName.textContent = profile ? profile.name : 'Setup';
    if (settings.serverCode) {
      el.menuFriendsBadge.textContent = settings.serverCode;
      el.menuFriendsBadge.classList.remove('hidden');
    } else {
      el.menuFriendsBadge.classList.add('hidden');
    }

    el.seasonBadge.classList.remove('preseason', 'test-mode');
    el.statsCard.classList.toggle('test-active', isTestMode);
    el.todayProgressFill.classList.toggle('warning', isTestMode);
    el.testModeNote.classList.toggle('hidden', !isTestMode);
    el.subMetricsRow.classList.toggle('hidden', isTestMode);
    el.yearProgressTrack.classList.toggle('hidden', isTestMode);
    el.setsCardSubtitle.classList.toggle('hidden', !isTestMode);
    el.manualEntryWrap.classList.toggle('hidden', isTestMode);

    if (isTestMode) {
      el.seasonBadge.textContent = 'TEST MODE';
      el.seasonBadge.classList.add('test-mode');
      el.statsGoalLabel.textContent = 'TEST PROGRESS';
      el.dateLabel.textContent = `Custom target: ${testTarget} ${testTarget === 1 ? 'rep' : 'reps'} · Auto-record & stop`;
    } else if (pre) {
      el.seasonBadge.textContent = 'Pre-2027';
      el.seasonBadge.classList.add('preseason');
      el.statsGoalLabel.textContent = 'WARM-UP TODAY';
      el.dateLabel.textContent = `${today.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · Starts Jan 1, ${CHALLENGE_YEAR}`;
    } else {
      el.seasonBadge.textContent = `${CHALLENGE_YEAR}`;
      el.statsGoalLabel.textContent = 'TODAY';
      el.dateLabel.textContent = `${today.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · Day ${Math.min(getDayOfYear(today), getDaysInYear(CHALLENGE_YEAR))} of ${getDaysInYear(CHALLENGE_YEAR)}`;
    }

    el.doneDisplay.textContent = String(goal.done);
    el.targetDisplay.textContent = String(goal.target);
    el.remainingDisplay.textContent = String(remaining);
    el.todayProgressFill.style.width = `${Math.min(100, (goal.done / Math.max(1, goal.target)) * 100)}%`;

    el.streakDisplay.textContent = String(getStreak(today));
    el.yearTotalDisplay.textContent = yearDone.toLocaleString();
    el.yearPctDisplay.textContent = `${yearPct.toFixed(1)}%`;
    el.yearProgressFill.style.width = `${Math.min(100, yearPct)}%`;

    el.testModeSection.classList.toggle('active', isTestMode);
    el.testModeToggleBtn.classList.toggle('active', isTestMode);
    el.testModeToggleBtn.textContent = isTestMode ? 'Exit Test Mode' : 'Test Mode (Custom Goal)';
    el.testModeControls.classList.toggle('hidden', !isTestMode);
    el.testModeDesc.classList.toggle('hidden', isTestMode);

    updateLiveLeftReadout();
    renderSetsList(toDateKey(today));
  }

  function renderSetsList(todayKey) {
    const sets = data.logs[todayKey] || [];
    el.todaySetsList.innerHTML = '';
    if (sets.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-item';
      li.textContent = 'No sets logged yet today.';
      el.todaySetsList.appendChild(li);
      return;
    }

    sets.forEach((entry, idx) => {
      const li = document.createElement('li');
      li.className = 'set-item';
      const timeStr = new Date(entry.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const left = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = `${Number(entry.reps)} reps`;
      const meta = document.createElement('span');
      meta.className = 'set-meta';
      meta.textContent = `Set ${idx + 1} · ${entry.mode === 'manual' ? 'manual' : 'camera'} · ${timeStr}`;
      left.appendChild(strong);
      left.appendChild(meta);

      const del = document.createElement('button');
      del.className = 'delete-btn';
      del.type = 'button';
      del.textContent = '✕';
      del.addEventListener('click', () => {
        if (!confirm(`Delete Set ${idx + 1} (${entry.reps} reps)?`)) return;
        data.logs[todayKey].splice(idx, 1);
        saveData();
        renderStats();
        syncMemberToServer();
      });

      li.appendChild(left);
      li.appendChild(del);
      el.todaySetsList.appendChild(li);
    });
  }

  function renderSettingsView() {
    el.soundToggleBtn.textContent = settings.muted ? 'Sound: OFF' : 'Sound: ON';
    el.settingsProfileName.textContent = profile ? profile.name : 'Not enrolled';
    el.settingsDeviceId.textContent = `Device ID: ${deviceId.slice(0, 12)}…`;
    if (profile && profile.faceThumb) {
      el.profileThumbImg.src = profile.faceThumb;
      el.profileThumbImg.classList.remove('hidden');
    } else {
      el.profileThumbImg.classList.add('hidden');
    }
    el.dbUrlInput.value = settings.dbUrl || '';
    el.settingsFeedback.textContent = '';
  }

  function clearGoalStopTimer() {
    if (goalStopTimer) {
      clearTimeout(goalStopTimer);
      goalStopTimer = null;
    }
    goalStopTriggered = false;
  }

  function resetCounterState() {
    clearGoalStopTimer();
    liveSetReps = 0;
    phase = 'up';
    smoothedAngle = 180;
    candidateFrames = 0;
    lastRepTime = -MIN_REP_INTERVAL_MS;
    activeArmSide = null;
    resetRepAnchor();
    el.liveSetReps.textContent = '0';
    el.livePhase.textContent = 'UP';
    updateLiveLeftReadout();
  }

  function logReps(reps, mode) {
    const clean = Math.floor(Number(reps));
    if (!Number.isFinite(clean) || clean <= 0 || clean > 5000) return false;
    const key = toDateKey(new Date());
    if (!data.logs[key]) data.logs[key] = [];
    data.logs[key].push({ reps: clean, ts: Date.now(), mode: mode === 'manual' ? 'manual' : 'camera' });
    const ok = saveData();
    renderStats();
    syncMemberToServer();
    return ok;
  }

  function generateProofCard() {
    const card = document.createElement('canvas');
    card.width = 1080;
    card.height = 1350;
    const c = card.getContext('2d');
    const goal = getActiveGoalState();
    const sets = goal.isTest ? [] : (data.logs[goal.key] || []);
    const streak = getStreak(goal.today);
    const yearDone = getYearTotalDone();
    const yearTotal = getYearTotalTarget(CHALLENGE_YEAR);
    const pct = Math.min(100, (goal.done / Math.max(1, goal.target)) * 100);

    const grad = c.createLinearGradient(0, 0, 1080, 1350);
    grad.addColorStop(0, '#0b0f17');
    grad.addColorStop(1, '#16233d');
    c.fillStyle = grad;
    c.fillRect(0, 0, 1080, 1350);

    c.strokeStyle = goal.isTest ? 'rgba(245, 158, 11, 0.45)' : 'rgba(56, 189, 248, 0.35)';
    c.lineWidth = 4;
    roundRect(c, 70, 80, 940, 1190, 40);
    c.stroke();

    c.fillStyle = goal.isTest ? '#f59e0b' : '#38bdf8';
    c.font = '800 44px -apple-system, sans-serif';
    c.fillText(goal.isTest ? 'PUSHUP 365 · TEST MODE' : 'PUSHUP 365', 130, 185);

    c.fillStyle = '#94a3b8';
    c.font = '600 36px -apple-system, sans-serif';
    c.fillText(`${profile ? profile.name + ' · ' : ''}${getDayTitleLabel(goal.today, goal.isTest)}`, 130, 245, 820);

    c.fillStyle = '#eef2ff';
    c.font = '800 180px -apple-system, sans-serif';
    c.fillText(`${goal.done}`, 130, 480);

    c.fillStyle = '#94a3b8';
    c.font = '700 64px -apple-system, sans-serif';
    c.fillText(`/ ${goal.target} reps`, 130, 560, 820);

    c.save();
    roundRect(c, 130, 620, 820, 36, 18);
    c.fillStyle = '#1f2b42';
    c.fill();
    c.clip();
    if (pct > 0) {
      const fillGrad = c.createLinearGradient(130, 0, 950, 0);
      fillGrad.addColorStop(0, goal.isTest ? '#f59e0b' : '#38bdf8');
      fillGrad.addColorStop(1, '#22c55e');
      c.fillStyle = fillGrad;
      c.fillRect(130, 620, 820 * (pct / 100), 36);
    }
    c.restore();

    c.fillStyle = goal.done >= goal.target ? '#22c55e' : '#f59e0b';
    c.font = '800 42px -apple-system, sans-serif';
    c.fillText(goal.done >= goal.target ? 'TARGET COMPLETE' : `${goal.target - goal.done} REPS TO GO`, 130, 725, 820);

    if (!goal.isTest) {
      c.fillStyle = '#1c2538';
      roundRect(c, 130, 790, 390, 170, 24);
      c.fill();
      roundRect(c, 560, 790, 390, 170, 24);
      c.fill();

      c.fillStyle = '#94a3b8';
      c.font = '700 28px -apple-system, sans-serif';
      c.fillText('STREAK', 165, 850);
      c.fillText('2027 TOTAL', 595, 850);

      c.fillStyle = '#eef2ff';
      c.font = '800 58px -apple-system, sans-serif';
      c.fillText(`${streak} days`, 165, 920, 330);
      c.fillText(`${yearDone.toLocaleString()}`, 595, 920, 330);

      c.fillStyle = '#94a3b8';
      c.font = '700 28px -apple-system, sans-serif';
      c.fillText(`SETS LOGGED (${sets.length})`, 130, 1050);

      c.fillStyle = '#cbd5e1';
      c.font = '600 32px -apple-system, sans-serif';
      const breakdown = sets.length
        ? sets.slice(0, 14).map((s) => s.reps).join(' + ') + (sets.length > 14 ? ' + …' : '')
        : 'None yet';
      c.fillText(breakdown, 130, 1110, 820);

      c.fillStyle = '#64748b';
      c.font = '600 26px -apple-system, sans-serif';
      c.fillText(`${((yearDone / yearTotal) * 100).toFixed(2)}% toward 66,795`, 130, 1210, 820);
    }

    card.toBlob((blob) => {
      if (!blob) return;
      showProofActions(blob, `pushup-card-${goal.key}.png`, `Proof card ready (${goal.done}/${goal.target})`);
    }, 'image/png');
  }

  // ---- First-Use Onboarding (Name -> Face Scan -> Body & Pose Scan) ----
  function showOnboarding() {
    if (isRunning) stopCamera(false);
    stopOnboardingCamera();
    el.onboardingScreen.classList.remove('hidden');
    showOnboardingStep(1);
  }

  function showOnboardingStep(step) {
    stopOnboardingCamera();
    el.obStep1.classList.toggle('hidden', step !== 1);
    el.obStep2.classList.toggle('hidden', step !== 2);
    el.obStep3.classList.toggle('hidden', step !== 3);

    [el.obDot1, el.obDot2, el.obDot3].forEach((dot, idx) => {
      dot.classList.remove('active', 'done');
      if (idx + 1 < step) dot.classList.add('done');
      if (idx + 1 === step) dot.classList.add('active');
    });
  }

  function stopOnboardingCamera() {
    obSessionId += 1;
    obScanMode = null;
    if (obRafId) {
      cancelAnimationFrame(obRafId);
      obRafId = null;
    }
    if (obStream) {
      obStream.getTracks().forEach((t) => t.stop());
      obStream = null;
    }
    el.obFaceVideo.srcObject = null;
    el.obBodyVideo.srcObject = null;
    obFaceCtx.clearRect(0, 0, el.obFaceCanvas.width, el.obFaceCanvas.height);
    obBodyCtx.clearRect(0, 0, el.obBodyCanvas.width, el.obBodyCanvas.height);
  }

  async function startOnboardingScan(mode) {
    initAudio();
    stopOnboardingCamera();
    obScanMode = mode;
    obSamples = [];
    const token = ++obSessionId;

    const videoEl = mode === 'face' ? el.obFaceVideo : el.obBodyVideo;
    const canvasEl = mode === 'face' ? el.obFaceCanvas : el.obBodyCanvas;
    const ctxEl = mode === 'face' ? obFaceCtx : obBodyCtx;
    const pillEl = mode === 'face' ? el.obFacePill : el.obBodyPill;
    const hintEl = mode === 'face' ? el.obFaceHint : el.obBodyHint;

    pillEl.textContent = 'Opening camera…';
    hintEl.textContent = 'Loading on-device AI…';

    try {
      const s = await getCameraStream('user');
      if (token !== obSessionId) { s.getTracks().forEach((t) => t.stop()); return; }
      obStream = s;
      videoEl.srcObject = s;
      videoEl.playsInline = true;
      videoEl.muted = true;
      await waitForVideoReady(videoEl, 3000);
      try { await videoEl.play(); } catch (_) {}
      canvasEl.width = videoEl.videoWidth || 640;
      canvasEl.height = videoEl.videoHeight || 480;

      const det = await ensureDetector();
      if (token !== obSessionId) return;
      if (!det) {
        pillEl.textContent = aiStatus;
        hintEl.textContent = 'AI model failed to load. Check internet connection and try again.';
        return;
      }

      const needed = 5;
      const tick = async () => {
        if (token !== obSessionId || !obScanMode) return;
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && !obDetecting) {
          if (canvasEl.width !== videoEl.videoWidth || canvasEl.height !== videoEl.videoHeight) {
            canvasEl.width = videoEl.videoWidth;
            canvasEl.height = videoEl.videoHeight;
          }
          obDetecting = true;
          try {
            const poses = await det.estimatePoses(videoEl, { flipHorizontal: false });
            if (token !== obSessionId) return;
            const kps = poses[0]?.keypoints || [];
            ctxEl.clearRect(0, 0, canvasEl.width, canvasEl.height);

            if (mode === 'face') {
              const res = extractFaceSample(videoEl, kps);
              if (res.ok) {
                obSamples.push(res.sample);
                pillEl.textContent = `Scanning ${obSamples.length}/${needed}`;
                hintEl.textContent = 'Hold still…';
                if (obSamples.length >= needed) {
                  obDraftFace = {
                    lumaVec: normalizeZeroMean(avgVectors(obSamples.map((x) => x.lumaVec))),
                    bands: avgVectors(obSamples.map((x) => x.bands)),
                    noseDropRatio: obSamples.reduce((a, b) => a + b.noseDropRatio, 0) / obSamples.length,
                    earToEyeRatio: (() => {
                      const ears = obSamples.map((x) => x.earToEyeRatio).filter((v) => v !== null);
                      return ears.length ? ears.reduce((a, b) => a + b, 0) / ears.length : null;
                    })()
                  };
                  obDraftFaceThumb = obSamples[obSamples.length - 1].thumb;
                  playVerifiedSound();
                  showOnboardingStep(3);
                  return;
                }
              } else {
                pillEl.textContent = 'Align face';
                hintEl.textContent = res.reason;
              }
            } else {
              const res = extractBodySample(videoEl, kps);
              drawSkeletonOn(ctxEl, canvasEl.width, canvasEl.height, kps, true, res.ok ? '#22c55e' : '#f59e0b');
              if (res.ok) {
                obSamples.push(res.sample);
                pillEl.textContent = `Scanning ${obSamples.length}/${needed}`;
                hintEl.textContent = 'Hold pose…';
                if (obSamples.length >= needed) {
                  const avgField = (key) => {
                    const vals = obSamples.map((x) => x[key]).filter((v) => v !== null);
                    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
                  };
                  obDraftBody = {
                    shoulderToTorso: avgField('shoulderToTorso'),
                    torsoToThigh: avgField('torsoToThigh'),
                    upperToForearm: avgField('upperToForearm'),
                    thighToShin: avgField('thighToShin')
                  };

                  saveProfile({
                    name: obDraftName,
                    face: obDraftFace,
                    faceThumb: obDraftFaceThumb,
                    body: obDraftBody,
                    enrolledAt: Date.now()
                  });
                  playVerifiedSound();
                  stopOnboardingCamera();
                  el.onboardingScreen.classList.add('hidden');
                  renderStats();
                  syncMemberToServer();
                  showNotice(`Profile saved for ${obDraftName}. You're ready to start!`);
                  return;
                }
              } else {
                pillEl.textContent = 'Step back';
                hintEl.textContent = res.reason;
              }
            }
          } catch (_) {
          } finally {
            obDetecting = false;
          }
        }
        obRafId = requestAnimationFrame(tick);
      };
      obRafId = requestAnimationFrame(tick);
    } catch (err) {
      pillEl.textContent = 'Cam error';
      hintEl.textContent = `Could not open camera (${err.name || err.message}). Allow camera permission and retry.`;
    }
  }

  // ---- Event Listeners ----
  el.menuToggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = el.dropdownMenu.classList.toggle('hidden');
    el.menuToggleBtn.setAttribute('aria-expanded', String(!isHidden));
  });

  document.addEventListener('click', (e) => {
    if (!el.dropdownMenu.classList.contains('hidden') && !el.dropdownMenu.contains(e.target) && e.target !== el.menuToggleBtn) {
      closeMenu();
    }
  });

  document.querySelectorAll('.menu-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
  });

  el.backFromHistoryBtn.addEventListener('click', () => switchView('counter'));
  el.backFromJoinBtn.addEventListener('click', () => switchView('counter'));
  el.backFromFriendsBtn.addEventListener('click', () => switchView('counter'));
  el.backFromSettingsBtn.addEventListener('click', () => switchView('counter'));
  el.openJoinFromFriendsBtn.addEventListener('click', () => switchView('join'));
  el.goToFriendsFromJoinBtn.addEventListener('click', () => switchView('friends'));

  el.closeVideoModalBtn.addEventListener('click', closeVideoModal);
  el.videoModal.addEventListener('click', (e) => {
    if (e.target === el.videoModal) closeVideoModal();
  });

  // Onboarding
  el.obNextToFaceBtn.addEventListener('click', () => {
    const clean = el.obNameInput.value.trim();
    if (!clean) {
      el.obStep1Err.textContent = 'Please enter your name to continue.';
      el.obStep1Err.classList.remove('hidden');
      return;
    }
    el.obStep1Err.classList.add('hidden');
    obDraftName = clean;
    showOnboardingStep(2);
  });
  el.obBackToNameBtn.addEventListener('click', () => showOnboardingStep(1));
  el.obBackToFaceBtn.addEventListener('click', () => showOnboardingStep(2));
  el.obStartFaceScanBtn.addEventListener('click', () => startOnboardingScan('face'));
  el.obStartBodyScanBtn.addEventListener('click', () => startOnboardingScan('body'));

  // Counter camera buttons
  el.startCamBtn.addEventListener('click', () => {
    if (isRunning) stopCamera(liveSetReps > 0, liveSetReps);
    else startCamera();
  });

  el.flipCamBtn.addEventListener('click', async () => {
    if (isStartingCamera) return;
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    if (isRunning) {
      stopCamera(false);
      await startCamera();
    }
  });

  el.saveSetBtn.addEventListener('click', () => {
    if (liveSetReps <= 0) {
      showNotice('No reps counted in this set yet.', true);
      return;
    }
    const savedReps = liveSetReps;
    if (isTestMode) {
      testDone += savedReps;
      showNotice(`Saved ${savedReps} test ${savedReps === 1 ? 'rep' : 'reps'} (${testDone}/${testTarget}).`);
    } else {
      logReps(savedReps, 'camera');
      showNotice(`Saved ${savedReps} ${savedReps === 1 ? 'rep' : 'reps'} to today's log.`);
    }
    if (isRecording) stopRecording(true, savedReps);
    resetCounterState();
    renderStats();
    // Restart auto-recording for the next set if camera stays open
    if (isRunning && sessionVerified && typeof MediaRecorder !== 'undefined') {
      startAutoRecording();
    }
  });

  el.resetSetBtn.addEventListener('click', () => {
    if (liveSetReps > 0 && !confirm(`Reset current set (${liveSetReps} reps)?`)) return;
    clearNotice();
    if (isRecording) stopRecording(false, 0);
    resetCounterState();
    if (isRunning && sessionVerified && typeof MediaRecorder !== 'undefined') {
      startAutoRecording();
    }
  });

  el.proofCardBtn.addEventListener('click', generateProofCard);

  // Manual reps
  function handleManualAdd() {
    if (isTestMode) return;
    initAudio();
    const clean = Math.floor(Number(el.manualRepsInput.value));
    if (!Number.isFinite(clean) || clean < 1 || clean > 1000) {
      showNotice('Enter a whole number between 1 and 1000.', true);
      return;
    }
    const today = new Date();
    const prevDone = getTotalForKey(toDateKey(today));
    const target = getDailyTargetForDate(today);
    if (logReps(clean, 'manual')) {
      el.manualRepsInput.value = '';
      if (prevDone < target && prevDone + clean >= target) {
        playRepSound(true);
        showNotice(`Daily goal complete (${prevDone + clean}/${target})!`);
      }
    }
  }
  el.addManualBtn.addEventListener('click', handleManualAdd);
  el.manualRepsInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') handleManualAdd(); });

  // Test mode
  function applyTestTargetValue(rawVal) {
    const clean = Math.floor(Number(rawVal));
    if (!Number.isFinite(clean) || clean < 1 || clean > 500) {
      showNotice('Enter a whole number between 1 and 500 for Test Mode.', true);
      return;
    }
    testTarget = clean;
    testDone = 0;
    el.testTargetInput.value = String(clean);
    resetCounterState();
    clearNotice();
    renderStats();
    showNotice(`Test Mode set to ${clean} ${clean === 1 ? 'rep' : 'reps'}. Tap Start Camera to test.`);
  }

  el.testModeToggleBtn.addEventListener('click', () => {
    if (isRunning) stopCamera(false);
    resetCounterState();
    clearNotice();
    isTestMode = !isTestMode;
    if (isTestMode) {
      testDone = 0;
      const val = Math.floor(Number(el.testTargetInput.value));
      testTarget = Number.isFinite(val) && val >= 1 && val <= 500 ? val : 3;
      el.testTargetInput.value = String(testTarget);
      showNotice(`Test Mode active (target: ${testTarget}). Real 2027 stats are untouched.`);
    }
    renderStats();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  el.applyTestTargetBtn.addEventListener('click', () => applyTestTargetValue(el.testTargetInput.value));
  el.testTargetInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyTestTargetValue(el.testTargetInput.value); });
  document.querySelectorAll('.quick-target-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyTestTargetValue(btn.getAttribute('data-target')));
  });
  el.resetTestBtn.addEventListener('click', () => {
    if (isRunning) stopCamera(false);
    testDone = 0;
    resetCounterState();
    clearNotice();
    renderStats();
  });

  // Join via Code
  el.serverCodeInput.addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  });
  el.createServerBtn.addEventListener('click', handleCreateServer);
  el.joinServerBtn.addEventListener('click', handleJoinServer);
  el.copyServerCodeBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(settings.serverCode);
      el.joinFeedback.textContent = `Copied ${settings.serverCode}!`;
    } catch (_) {
      el.joinFeedback.textContent = `Share code: ${settings.serverCode}`;
    }
  });
  el.leaveServerBtn.addEventListener('click', () => {
    if (!confirm(`Leave server ${settings.serverCode}? Your personal logs and History videos stay saved.`)) return;
    settings.serverCode = '';
    saveSettings();
    renderJoinView();
    renderStats();
    el.joinFeedback.textContent = 'Left server.';
  });

  el.refreshFriendsBtn.addEventListener('click', renderFriendsView);

  // Settings
  el.soundToggleBtn.addEventListener('click', () => {
    initAudio();
    settings.muted = !settings.muted;
    saveSettings();
    renderSettingsView();
  });

  el.rescanProfileBtn.addEventListener('click', () => {
    if (!confirm('Re-scan your name, face, and body? Your pushup logs and History videos will NOT be deleted.')) return;
    localStorage.removeItem(PROFILE_KEY);
    profile = null;
    obDraftName = '';
    obDraftFace = null;
    obDraftFaceThumb = '';
    obDraftBody = null;
    el.obNameInput.value = '';
    switchView('counter');
    showOnboarding();
  });

  el.saveDbUrlBtn.addEventListener('click', () => {
    const clean = sanitizeDbUrl(el.dbUrlInput.value);
    if (!clean.startsWith('https://')) {
      el.settingsFeedback.textContent = 'Enter a valid https:// Firebase Realtime Database URL.';
      return;
    }
    settings.dbUrl = clean;
    saveSettings();
    el.settingsFeedback.textContent = 'Server Sync URL saved! Join/create a 6-character code to sync live.';
    syncMemberToServer();
  });

  el.clearDbUrlBtn.addEventListener('click', () => {
    settings.dbUrl = '';
    el.dbUrlInput.value = '';
    saveSettings();
    el.settingsFeedback.textContent = 'Server Sync URL cleared.';
  });

  el.exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pushup365-backup-${toDateKey(new Date())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });

  el.importFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed.logs !== 'object' || parsed.logs === null || Array.isArray(parsed.logs)) {
        throw new Error('Invalid backup format');
      }
      let importedCount = 0;
      for (const [k, entries] of Object.entries(parsed.logs)) {
        if (!DATE_KEY_RE.test(k) || !Array.isArray(entries)) continue;
        const existing = data.logs[k] || [];
        const seenTs = new Set(existing.map((x) => x.ts));
        for (const item of entries) {
          if (!item || typeof item !== 'object') continue;
          const reps = Math.floor(Number(item.reps));
          const ts = Number(item.ts);
          if (!Number.isFinite(reps) || reps < 1 || reps > 5000) continue;
          if (!Number.isFinite(ts) || ts <= 0 || seenTs.has(ts)) continue;
          existing.push({ reps, ts, mode: item.mode === 'manual' ? 'manual' : 'camera' });
          seenTs.add(ts);
          importedCount += 1;
        }
        existing.sort((a, b) => a.ts - b.ts);
        data.logs[k] = existing;
      }
      saveData();
      renderStats();
      syncMemberToServer();
      el.settingsFeedback.textContent = `Imported ${importedCount} new ${importedCount === 1 ? 'set' : 'sets'}.`;
    } catch (err) {
      el.settingsFeedback.textContent = `Import failed: ${err.message || err}`;
    } finally {
      e.target.value = '';
    }
  });

  el.clearTodayBtn.addEventListener('click', () => {
    const key = toDateKey(new Date());
    if (!(data.logs[key]?.length)) return;
    if (!confirm(`Clear all real sets logged for ${key}?`)) return;
    delete data.logs[key];
    saveData();
    renderStats();
    syncMemberToServer();
    el.settingsFeedback.textContent = `Cleared sets for ${key}.`;
  });

  // ---- Service Worker Registration ----
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // ---- Init ----
  renderStats();
  updateHistoryBadge();
  if (!profile) {
    showOnboarding();
  } else {
    syncMemberToServer();
  }
})();

(() => {
  'use strict';

  // ---- Firebase Config ----
  // Paste your Firebase Realtime Database URL below (required for online registration & friends sync).
  const DEFAULT_SERVER_DB_URL = 'https://pushupapp-cc926-default-rtdb.europe-west1.firebasedatabase.app/';
  // Optional: Paste your Firebase Web API Key below to enable Email + Password Firebase Auth.
  // Leave blank to register usernames directly in Realtime Database (with a salted SHA-256 recovery PIN).
  const DEFAULT_FIREBASE_API_KEY = '';

  const FACE_API_MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model';

  // ---- Config & Constants ----
  const CHALLENGE_YEAR = 2027;
  const STORAGE_KEY = 'pushup365_v1';
  const OLD_PROFILE_V1_KEY = 'pushup365_profile_v1';
  const OLD_PROFILE_V2_KEY = 'pushup365_profile_v2';
  const PROFILE_KEY = 'pushup365_profile_v3';
  const SETTINGS_KEY = 'pushup365_settings_v3';
  const DEVICE_ID_KEY = 'pushup365_device_id_v1';
  const PRE_SEASON_TARGET = 10;

  // Rep & Posture Thresholds (Front-view knees-free + Side-view)
  const SIDE_DOWN_ANGLE = 105;
  const SIDE_UP_ANGLE = 148;
  const FRONT_DOWN_ANGLE = 114;
  const FRONT_UP_ANGLE = 136;
  const MIN_CONF = 0.30;
  const HOLD_FRAMES = 2;
  const ARM_SWITCH_MARGIN = 0.15;
  const MIN_REP_INTERVAL_MS = 450;
  const AUTO_STOP_DELAY_MS = 1200;
  const POSTURE_GRACE_FRAMES = 8;
  const MAX_SIDE_TORSO_ANGLE_DEG = 52;
  const MIN_SIDE_HIP_ANGLE_DEG = 115;
  const MAX_FRONT_STANDING_RATIO = 1.48;
  const FRONT_SHOULDER_DROP_FACTOR = 0.14;
  const SIDE_SHOULDER_DROP_FACTOR = 0.12;
  const COUNTDOWN_SECONDS = 3;

  // Face Verification Thresholds
  // 128-D face-api Euclidean distance (<= 0.54 is a strong same-person match)
  const FACE_API_MAX_DIST = 0.54;
  const FACE_API_ENROLL_STRAIGHT = 2;
  const FACE_API_ENROLL_TURN = 1;
  const FACE_API_MATCH_FRAMES = 2;

  // Offline / Fallback MoveNet Face Matching Thresholds
  const FALLBACK_ENROLL_STRAIGHT = 5;
  const FALLBACK_ENROLL_TURN = 2;
  const FALLBACK_MATCH_THRESHOLD = 0.68;
  const FALLBACK_LUMA_MIN_SIM = 0.45;
  const FALLBACK_MATCH_FRAMES = 3;

  const BODY_ENROLL_FRAMES = 6;
  const MAX_AVATAR_BYTES_DATA = 45000;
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

  // AI Engines (shared promises prevent race conditions!)
  let poseDetector = null;
  let poseDetectorPromise = null;
  let poseStatus = 'Loading AI…';
  let poseFallbackTried = false;
  let poseErrorCount = 0;
  let poseCooldownUntil = 0;

  let faceApiReady = false;
  let faceApiPromise = null;
  let faceEngineMode = 'loading'; // 'faceapi' | 'fallback' | 'loading'
  let lastFaceBox = null;
  let lastFaceBoxColor = '#f59e0b';
  let lastKeypoints = [];

  // Main Camera, Countdown & Verification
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
  let countdownActive = false;
  let countdownDone = false;
  let countdownTimer = null;
  let sessionTorsoHist = null;
  let bodyMismatchFrames = 0;
  let bodyMismatchActive = false;

  // Rep Counter & Anchor
  let liveSetReps = 0;
  let phase = 'up';
  let smoothedAngle = 180;
  let candidateFrames = 0;
  let lastRepTime = -MIN_REP_INTERVAL_MS;
  let activeArmSide = null;
  let lastRepFlashUntil = 0;
  let postureGraceCount = 0;

  let upShoulderY = null;
  let upWristY = null;
  let upGap = null;
  let maxShoulderDropInRep = 0;
  let maxWristDriftInRep = 0;
  let minGapInRep = null;
  let currentPostureMode = 'front';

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

  // Onboarding draft state
  let obAuthMode = 'register'; // 'register' | 'login'
  let obDraftUid = '';
  let obDraftName = '';
  let obDraftEmail = '';
  let obDraftAvatar = '';
  let obDraftAuth = null; // { idToken, refreshToken, expiresAt } when Firebase Auth API key used
  let obDraftFirebaseSynced = false;
  let obDraftFaceDescriptors = [];
  let obDraftFaceFallback = null;
  let obDraftFaceThumb = '';
  let obDraftBody = null;

  let obStream = null;
  let obRafId = null;
  let obScanMode = null; // 'face' | 'body'
  let obFaceSubPhase = 'straight'; // 'straight' | 'turn'
  let obFaceBaseYaw = 0;
  let obTurnFrames = 0;
  let obSamples = [];
  let obSessionId = 0;
  let obDetecting = false;

  // Reusable hidden canvas for image/biometric sampling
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
    obStep1Subtitle: document.getElementById('obStep1Subtitle'),
    obTabRegister: document.getElementById('obTabRegister'),
    obTabLogin: document.getElementById('obTabLogin'),
    obAvatarPickerRow: document.getElementById('obAvatarPickerRow'),
    obAvatarPreview: document.getElementById('obAvatarPreview'),
    obAvatarPlaceholder: document.getElementById('obAvatarPlaceholder'),
    obAvatarInput: document.getElementById('obAvatarInput'),
    obPickAvatarBtn: document.getElementById('obPickAvatarBtn'),
    obNameWrap: document.getElementById('obNameWrap'),
    obNameInput: document.getElementById('obNameInput'),
    obEmailWrap: document.getElementById('obEmailWrap'),
    obEmailInput: document.getElementById('obEmailInput'),
    obPassLabel: document.getElementById('obPassLabel'),
    obPassInput: document.getElementById('obPassInput'),
    obFirebaseDetails: document.getElementById('obFirebaseDetails'),
    obFbDbUrlInput: document.getElementById('obFbDbUrlInput'),
    obFbApiKeyInput: document.getElementById('obFbApiKeyInput'),
    obSaveFbCfgBtn: document.getElementById('obSaveFbCfgBtn'),
    obFbCfgStatus: document.getElementById('obFbCfgStatus'),
    obStep1Err: document.getElementById('obStep1Err'),
    obNextToFaceBtn: document.getElementById('obNextToFaceBtn'),
    obSkipFirebaseBtn: document.getElementById('obSkipFirebaseBtn'),

    obFaceEngineTag: document.getElementById('obFaceEngineTag'),
    obFaceVideo: document.getElementById('obFaceVideo'),
    obFaceCanvas: document.getElementById('obFaceCanvas'),
    obFacePill: document.getElementById('obFacePill'),
    obFaceInstructions: document.getElementById('obFaceInstructions'),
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
    menuFriendsBadge: document.getElementById('menuFriendsBadge'),
    userChip: document.getElementById('userChip'),
    userChipAvatar: document.getElementById('userChipAvatar'),
    userChipInitial: document.getElementById('userChipInitial'),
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

    cameraStage: document.getElementById('cameraStage'),
    video: document.getElementById('video'),
    canvas: document.getElementById('canvas'),
    cameraOverlayHint: document.getElementById('cameraOverlayHint'),
    idleStatusPill: document.getElementById('idleStatusPill'),
    fsTopHud: document.getElementById('fsTopHud'),
    fsHudLabel: document.getElementById('fsHudLabel'),
    fsHudSetReps: document.getElementById('fsHudSetReps'),
    fsHudTotal: document.getElementById('fsHudTotal'),
    fsHudPhase: document.getElementById('fsHudPhase'),
    statusText: document.getElementById('statusText'),
    countdownOverlay: document.getElementById('countdownOverlay'),
    countdownNumber: document.getElementById('countdownNumber'),
    repFlashNumber: document.getElementById('repFlashNumber'),
    postureBanner: document.getElementById('postureBanner'),
    fsControls: document.getElementById('fsControls'),
    fsFlipBtn: document.getElementById('fsFlipBtn'),
    fsSaveBtn: document.getElementById('fsSaveBtn'),
    fsResetBtn: document.getElementById('fsResetBtn'),
    fsStopBtn: document.getElementById('fsStopBtn'),

    autoSaveVideosCheckbox: document.getElementById('autoSaveVideosCheckbox'),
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
    profileInitialFallback: document.getElementById('profileInitialFallback'),
    settingsProfileName: document.getElementById('settingsProfileName'),
    settingsProfileEmail: document.getElementById('settingsProfileEmail'),
    settingsDeviceId: document.getElementById('settingsDeviceId'),
    changeAvatarBtn: document.getElementById('changeAvatarBtn'),
    avatarFileInput: document.getElementById('avatarFileInput'),
    useFacePhotoBtn: document.getElementById('useFacePhotoBtn'),
    removeAvatarBtn: document.getElementById('removeAvatarBtn'),
    rescanProfileBtn: document.getElementById('rescanProfileBtn'),
    signOutBtn: document.getElementById('signOutBtn'),
    dbUrlInput: document.getElementById('dbUrlInput'),
    apiKeyInput: document.getElementById('apiKeyInput'),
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

  // ---- Identity, Avatar & Storage Helpers ----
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

  function safeAvatarUrl(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > MAX_AVATAR_BYTES_DATA) return '';
    if (
      raw.startsWith('data:image/jpeg;base64,') ||
      raw.startsWith('data:image/png;base64,') ||
      raw.startsWith('data:image/webp;base64,')
    ) {
      return raw;
    }
    return '';
  }

  function getActiveAvatar(p = profile) {
    if (!p) return '';
    return safeAvatarUrl(p.avatar) || safeAvatarUrl(p.faceThumb);
  }

  function getInitial(name) {
    const clean = String(name || '').trim();
    return clean ? clean[0].toUpperCase() : 'U';
  }

  function renderAvatarNode(imgEl, initialEl, avatarUrl, name) {
    if (avatarUrl) {
      imgEl.src = avatarUrl;
      imgEl.classList.remove('hidden');
      initialEl.classList.add('hidden');
    } else {
      imgEl.removeAttribute('src');
      imgEl.classList.add('hidden');
      initialEl.textContent = getInitial(name);
      initialEl.classList.remove('hidden');
    }
  }

  async function processAvatarFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      throw new Error('Please choose a valid image file.');
    }
    const imgUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Could not read that image.'));
        image.src = imgUrl;
      });
      const size = 160;
      const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
      const sx = Math.round(((img.naturalWidth || img.width) - side) / 2);
      const sy = Math.round(((img.naturalHeight || img.height) - side) / 2);
      sampleCanvas.width = size;
      sampleCanvas.height = size;
      sampleCtx.clearRect(0, 0, size, size);
      sampleCtx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
      let dataUrl = sampleCanvas.toDataURL('image/jpeg', 0.78);
      if (dataUrl.length > MAX_AVATAR_BYTES_DATA) {
        dataUrl = sampleCanvas.toDataURL('image/jpeg', 0.55);
      }
      return dataUrl;
    } finally {
      URL.revokeObjectURL(imgUrl);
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
    const defaults = {
      muted: false,
      autoSaveVideos: true,
      serverCode: '',
      dbUrl: DEFAULT_SERVER_DB_URL,
      firebaseApiKey: DEFAULT_FIREBASE_API_KEY
    };
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          muted: Boolean(p && p.muted),
          autoSaveVideos: p && typeof p.autoSaveVideos === 'boolean' ? p.autoSaveVideos : true,
          serverCode: (p && typeof p.serverCode === 'string' && SERVER_CODE_RE.test(p.serverCode)) ? p.serverCode : '',
          dbUrl: (p && typeof p.dbUrl === 'string' && p.dbUrl.startsWith('https://')) ? sanitizeDbUrl(p.dbUrl) : DEFAULT_SERVER_DB_URL,
          firebaseApiKey: (p && typeof p.firebaseApiKey === 'string' && p.firebaseApiKey.trim()) ? p.firebaseApiKey.trim() : DEFAULT_FIREBASE_API_KEY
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

  function getActiveApiKey() {
    return (settings.firebaseApiKey || DEFAULT_FIREBASE_API_KEY || '').trim();
  }

  function getUserKey() {
    return (profile && profile.uid) ? profile.uid : deviceId;
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        const hasDescriptors = Array.isArray(p?.faceDescriptors) && p.faceDescriptors.length > 0 && Array.isArray(p.faceDescriptors[0]) && p.faceDescriptors[0].length === 128;
        const hasFallback = p?.face && Array.isArray(p.face.lumaVec) && p.face.lumaVec.length === 144;
        if (p && p.version === 3 && typeof p.name === 'string' && p.name.trim() && (hasDescriptors || hasFallback) && p.body) {
          return p;
        }
      }
    } catch (_) {}
    return null;
  }

  function getLegacyProfileInfo() {
    for (const key of [OLD_PROFILE_V2_KEY, OLD_PROFILE_V1_KEY]) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const p = JSON.parse(raw);
          if (p && typeof p.name === 'string' && p.name.trim()) {
            return { name: p.name.trim(), avatar: safeAvatarUrl(p.faceThumb || '') };
          }
        }
      } catch (_) {}
    }
    return { name: '', avatar: '' };
  }

  function saveProfile(p) {
    profile = p;
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
      return true;
    } catch (_) {
      showNotice('Could not save profile on device (storage full).', true);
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

  // ---- Firebase Auth & RTDB Helpers ----
  function slugifyUsername(name) {
    return name.toLowerCase().trim().replace(/[^a-z0-9_]/g, '').slice(0, 24);
  }

  async function sha256Hex(text) {
    const enc = new TextEncoder().encode(text);
    const buf = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function randomHex(len = 16) {
    const arr = new Uint8Array(len);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
    else for (let i = 0; i < len; i += 1) arr[i] = Math.floor(Math.random() * 256);
    return Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function getValidIdToken() {
    const apiKey = getActiveApiKey();
    if (!apiKey || !profile || !profile.auth || !profile.auth.refreshToken) return '';
    if (profile.auth.idToken && profile.auth.expiresAt && Date.now() < profile.auth.expiresAt - 60000) {
      return profile.auth.idToken;
    }
    try {
      const res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(profile.auth.refreshToken)}`
      });
      if (!res.ok) return '';
      const j = await res.json();
      profile.auth = {
        idToken: j.id_token,
        refreshToken: j.refresh_token || profile.auth.refreshToken,
        expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000
      };
      saveProfile(profile);
      return profile.auth.idToken;
    } catch (_) {
      return '';
    }
  }

  async function rtdbFetch(path, options = {}, explicitToken = null) {
    const dbUrl = getActiveDbUrl();
    if (!dbUrl) throw new Error('Firebase Database URL is not set.');
    let token = explicitToken;
    if (token === null) token = await getValidIdToken();
    const qs = token ? `?auth=${encodeURIComponent(token)}` : '';
    const res = await fetch(`${dbUrl}${path}.json${qs}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) {}
    if (!res.ok) {
      const detail = (json && json.error) ? (typeof json.error === 'string' ? json.error : json.error.message) : `HTTP ${res.status}`;
      throw new Error(detail);
    }
    return json;
  }

  function mapFirebaseAuthError(msg) {
    const m = String(msg || '').toUpperCase();
    if (m.includes('EMAIL_EXISTS')) return 'That email is already registered. Switch to Sign In.';
    if (m.includes('INVALID_LOGIN_CREDENTIALS') || m.includes('INVALID_PASSWORD') || m.includes('EMAIL_NOT_FOUND')) {
      return 'Incorrect email or password.';
    }
    if (m.includes('WEAK_PASSWORD')) return 'Password must be at least 6 characters.';
    if (m.includes('INVALID_EMAIL')) return 'Enter a valid email address.';
    if (m.includes('OPERATION_NOT_ALLOWED')) return 'Enable Email/Password sign-in in Firebase Console → Authentication.';
    if (m.includes('API_KEY_INVALID')) return 'Invalid Firebase Web API Key.';
    return msg || 'Authentication failed.';
  }

  async function firebaseAuthCall(endpoint, email, password) {
    const apiKey = getActiveApiKey();
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${endpoint}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(mapFirebaseAuthError(json?.error?.message || `HTTP ${res.status}`));
    }
    return json;
  }

  async function syncProfileRecordToFirebase() {
    if (!profile || !getActiveDbUrl()) return false;
    try {
      const uid = getUserKey();
      const payload = {
        uid,
        name: profile.name,
        nameLower: slugifyUsername(profile.name),
        avatar: safeAvatarUrl(profile.avatar || ''),
        serverCode: settings.serverCode || '',
        updatedAt: Date.now()
      };
      if (profile.email) payload.email = profile.email;
      await rtdbFetch(`/users/${uid}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
      profile.firebaseSynced = true;
      saveProfile(profile);
      return true;
    } catch (_) {
      return false;
    }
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
    if (cursor.getFullYear() > CHALLENGE_YEAR) cursor.setFullYear(CHALLENGE_YEAR, 11, 31);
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

  function playTickSound(isGo = false) {
    if (isGo) playTone(880, 220, 0, 'triangle', 0.18);
    else playTone(520, 95, 0, 'sine', 0.13);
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

  // ---- Wake Lock & iOS WebKit Black-Preview Recovery ----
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
      if (isRunning) {
        requestWakeLock();
        // Workaround for iOS WebKit black camera preview after returning from background
        if (stream && el.video.srcObject === stream) {
          const track = stream.getVideoTracks()[0];
          if (track && track.readyState === 'live') {
            el.video.srcObject = null;
            el.video.srcObject = stream;
            el.video.play().catch(() => {});
          }
        }
      }
    }
  });

  // ---- UI Fullscreen / HUD / Flash Helpers ----
  function enterFullscreenCamera() {
    document.body.classList.add('no-scroll');
    el.cameraStage.classList.add('fullscreen-active');
    el.cameraOverlayHint.classList.add('hidden');
    el.idleStatusPill.classList.add('hidden');
    el.fsTopHud.classList.remove('hidden');
    el.fsControls.classList.remove('hidden');
    updateFullscreenHud();
  }

  function exitFullscreenCamera() {
    document.body.classList.remove('no-scroll');
    el.cameraStage.classList.remove('fullscreen-active');
    el.cameraOverlayHint.classList.remove('hidden');
    el.idleStatusPill.classList.remove('hidden');
    el.fsTopHud.classList.add('hidden');
    el.fsControls.classList.add('hidden');
    el.countdownOverlay.classList.add('hidden');
    el.countdownNumber.classList.remove('pop', 'go');
    el.repFlashNumber.classList.remove('animate');
  }

  function updatePhaseDisplay(label, isLocked = false) {
    el.livePhase.textContent = label;
    el.fsHudPhase.textContent = label;
    el.fsHudPhase.classList.toggle('locked', isLocked);
  }

  function updateFullscreenHud() {
    const goal = getActiveGoalState();
    const doneWithLive = goal.done + liveSetReps;
    el.fsHudLabel.textContent = goal.isTest ? 'TEST MODE' : isPreSeason(goal.today) ? 'WARM-UP' : `DAY ${getDayOfYear(goal.today)}`;
    el.fsHudSetReps.textContent = String(liveSetReps);
    el.fsHudTotal.textContent = `${doneWithLive} / ${goal.target}`;
    el.fsHudPhase.textContent = el.livePhase.textContent;
  }

  function triggerBigRepFlash(repNum) {
    el.repFlashNumber.textContent = String(repNum);
    el.repFlashNumber.classList.remove('animate');
    void el.repFlashNumber.offsetWidth;
    el.repFlashNumber.classList.add('animate');
  }

  function clearCountdown() {
    if (countdownTimer) {
      clearTimeout(countdownTimer);
      countdownTimer = null;
    }
    countdownActive = false;
    el.countdownOverlay.classList.add('hidden');
    el.countdownNumber.classList.remove('pop', 'go');
  }

  function startCountdownAndUnlock(sessionToken) {
    clearCountdown();
    countdownActive = true;
    countdownDone = false;
    lastFaceBox = null;
    updatePhaseDisplay('READY', true);
    el.countdownOverlay.classList.remove('hidden');
    setStatus('Get ready', 'warning');
    setPostureBanner('Get into pushup position!', 'ok');

    let remaining = COUNTDOWN_SECONDS;
    const step = () => {
      if (!isRunning || sessionToken !== cameraSessionId) {
        clearCountdown();
        return;
      }

      if (remaining > 0) {
        el.countdownNumber.textContent = String(remaining);
        el.countdownNumber.classList.remove('pop', 'go');
        void el.countdownNumber.offsetWidth;
        el.countdownNumber.classList.add('pop');
        playTickSound(false);
        remaining -= 1;
        countdownTimer = setTimeout(step, 950);
      } else {
        el.countdownNumber.textContent = 'GO!';
        el.countdownNumber.classList.remove('pop');
        void el.countdownNumber.offsetWidth;
        el.countdownNumber.classList.add('go', 'pop');
        playTickSound(true);

        countdownTimer = setTimeout(() => {
          countdownTimer = null;
          if (!isRunning || sessionToken !== cameraSessionId) return;
          countdownActive = false;
          countdownDone = true;
          el.countdownOverlay.classList.add('hidden');
          el.countdownNumber.classList.remove('pop', 'go');

          resetRepAnchor();
          phase = 'up';
          updatePhaseDisplay('UP', false);
          updateFullscreenHud();
          if (settings.autoSaveVideos && typeof MediaRecorder !== 'undefined' && !isRecording) {
            startAutoRecording();
          }
          setStatus(isRecording ? 'REC' : 'Live', isRecording ? 'recording' : 'complete');
          setPostureBanner('Go! Front or side pushups ready', 'ok');
        }, 550);
      }
    };
    step();
  }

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
    [el.statusText, el.idleStatusPill].forEach((node) => {
      node.textContent = text;
      node.classList.remove('recording', 'complete', 'warning');
      if (style) node.classList.add(style);
    });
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
    if (viewName !== 'counter' && isRunning) stopCamera(false);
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

  // ---- Geometry & Biometric Helpers ----
  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function euclideanDist(a, b) {
    let s = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i += 1) {
      const d = a[i] - b[i];
      s += d * d;
    }
    return Math.sqrt(s);
  }

  function minDescriptorDistance(liveDesc, savedDescriptors) {
    if (!Array.isArray(savedDescriptors) || savedDescriptors.length === 0) return Infinity;
    let best = Infinity;
    for (const ref of savedDescriptors) {
      const d = euclideanDist(liveDesc, ref);
      if (d < best) best = d;
    }
    return best;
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

  function normalizeUnit(vec) {
    let normSq = 0;
    for (let i = 0; i < vec.length; i += 1) normSq += vec[i] * vec[i];
    const norm = Math.sqrt(normSq);
    if (norm < 1e-5) return vec.map(() => 0);
    return vec.map((v) => v / norm);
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

  function captureFaceThumbFromBox(videoEl, box) {
    const pad = Math.round(Math.max(box.width, box.height) * 0.2);
    const sx = Math.max(0, Math.round(box.x - pad));
    const sy = Math.max(0, Math.round(box.y - pad));
    const sw = Math.min(videoEl.videoWidth - sx, Math.round(box.width + pad * 2));
    const sh = Math.min(videoEl.videoHeight - sy, Math.round(box.height + pad * 2));
    if (sw < 20 || sh < 20) return '';
    sampleCanvas.width = 160;
    sampleCanvas.height = 160;
    sampleCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 160, 160);
    return sampleCanvas.toDataURL('image/jpeg', 0.72);
  }

  function estimateYawFromLandmarks68(landmarks) {
    const nose = landmarks.getNose()[3] || landmarks.getNose()[0];
    const leftEyePts = landmarks.getLeftEye();
    const rightEyePts = landmarks.getRightEye();
    if (!nose || !leftEyePts.length || !rightEyePts.length) return 0;
    const le = {
      x: leftEyePts.reduce((s, p) => s + p.x, 0) / leftEyePts.length,
      y: leftEyePts.reduce((s, p) => s + p.y, 0) / leftEyePts.length
    };
    const re = {
      x: rightEyePts.reduce((s, p) => s + p.x, 0) / rightEyePts.length,
      y: rightEyePts.reduce((s, p) => s + p.y, 0) / rightEyePts.length
    };
    const eyeDist = Math.max(1, dist(le, re));
    const midX = (le.x + re.x) / 2;
    return (nose.x - midX) / eyeDist;
  }

  function extractFallbackFaceSample(videoEl, keypoints, allowTurnedYaw = false) {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return { ok: false, reason: 'Waiting for camera…' };
    const m = kpMap(keypoints);
    const nose = m.nose;
    const le = m.left_eye;
    const re = m.right_eye;

    if (!isValidKp(nose, 0.38) || !isValidKp(le, 0.38) || !isValidKp(re, 0.38)) {
      return { ok: false, reason: 'Face not clearly visible' };
    }

    const eyeDist = dist(le, re);
    if (eyeDist < videoEl.videoWidth * 0.06) {
      return { ok: false, reason: 'Move closer to camera' };
    }

    const midEyeX = (le.x + re.x) / 2;
    const midEyeY = (le.y + re.y) / 2;
    const signedYaw = (nose.x - midEyeX) / eyeDist;
    if (!allowTurnedYaw && Math.abs(signedYaw) > 0.36) {
      return { ok: false, reason: 'Look straight at camera' };
    }

    const eyeAngle = Math.atan2(re.y - le.y, re.x - le.x);
    const boxSize = Math.round(eyeDist * 2.6);

    // Rotation-aligned crop improves fallback matching drastically when head tilts slightly
    sampleCanvas.width = 12;
    sampleCanvas.height = 12;
    sampleCtx.save();
    sampleCtx.clearRect(0, 0, 12, 12);
    sampleCtx.translate(6, 4.5);
    sampleCtx.rotate(-eyeAngle);
    const scale = 12 / boxSize;
    sampleCtx.scale(scale, scale);
    sampleCtx.drawImage(videoEl, -midEyeX, -midEyeY);
    sampleCtx.restore();

    const px = sampleCtx.getImageData(0, 0, 12, 12).data;
    const gray = [];
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) {
      const g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      gray.push(g);
      sum += g;
    }
    const mean = sum / gray.length;
    if (mean < 25) return { ok: false, reason: 'Too dark — add light on your face' };
    if (mean > 238) return { ok: false, reason: 'Too bright — reduce glare' };

    let varSum = 0;
    for (let i = 0; i < gray.length; i += 1) {
      const d = gray[i] - mean;
      varSum += d * d;
    }
    if (Math.sqrt(varSum / gray.length) < 8) return { ok: false, reason: 'Low contrast — adjust light' };

    const lumaVec = normalizeZeroMean(gray);
    const gradRaw = [];
    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const y0 = gy * 2;
        const x0 = gx * 2;
        const c = gray[y0 * 12 + x0];
        const rx = gray[y0 * 12 + Math.min(11, x0 + 1)];
        const dy = gray[Math.min(11, y0 + 1) * 12 + x0];
        gradRaw.push(rx - c, dy - c);
      }
    }
    const gradVec = normalizeUnit(gradRaw);

    const bands = new Array(9).fill(0);
    const counts = [0, 0, 0];
    for (let y = 0; y < 12; y += 1) {
      const b = Math.min(2, Math.floor(y / 4));
      for (let x = 0; x < 12; x += 1) {
        const idx = (y * 12 + x) * 4;
        bands[b * 3] += px[idx] / 255;
        bands[b * 3 + 1] += px[idx + 1] / 255;
        bands[b * 3 + 2] += px[idx + 2] / 255;
        counts[b] += 1;
      }
    }
    for (let b = 0; b < 3; b += 1) {
      bands[b * 3] /= counts[b];
      bands[b * 3 + 1] /= counts[b];
      bands[b * 3 + 2] /= counts[b];
    }

    const noseDropRatio = (nose.y - midEyeY) / eyeDist;
    let earToEyeRatio = null;
    if (isValidKp(m.left_ear, 0.35) && isValidKp(m.right_ear, 0.35)) {
      earToEyeRatio = dist(m.left_ear, m.right_ear) / eyeDist;
    }

    const thumbBox = { x: midEyeX - boxSize / 2, y: midEyeY - boxSize * 0.38, width: boxSize, height: boxSize };
    const thumb = captureFaceThumbFromBox(videoEl, thumbBox);

    return {
      ok: true,
      sample: { lumaVec, gradVec, bands, noseDropRatio, earToEyeRatio, signedYaw, thumb }
    };
  }

  function compareFallbackFace(sample, savedFace) {
    if (!sample || !savedFace) return { total: 0, lumaSim: 0 };
    const lumaSim = Math.max(0, Math.min(1, (dotProduct(sample.lumaVec, savedFace.lumaVec) + 0.05) / 0.92));
    const gradSim = Math.max(0, Math.min(1, (dotProduct(sample.gradVec, savedFace.gradVec) + 0.05) / 0.90));
    const dropDiff = Math.abs(sample.noseDropRatio - savedFace.noseDropRatio);
    let geomSim = Math.max(0, 1 - dropDiff / 0.55);
    if (sample.earToEyeRatio !== null && savedFace.earToEyeRatio !== null) {
      const earSim = Math.max(0, 1 - Math.abs(sample.earToEyeRatio - savedFace.earToEyeRatio) / 0.95);
      geomSim = geomSim * 0.55 + earSim * 0.45;
    }
    let sq = 0;
    for (let i = 0; i < 9; i += 1) {
      const d = sample.bands[i] - savedFace.bands[i];
      sq += d * d;
    }
    const colorSim = Math.max(0, 1 - Math.sqrt(sq / 9) / 0.42);
    const total = lumaSim * 0.48 + gradSim * 0.24 + geomSim * 0.18 + colorSim * 0.10;
    return { total, lumaSim };
  }

  function extractTorsoHistogram(videoEl, keypoints) {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return null;
    const m = kpMap(keypoints);
    const ls = m.left_shoulder, rs = m.right_shoulder, lh = m.left_hip, rh = m.right_hip;
    if (!isValidKp(ls, 0.3) || !isValidKp(rs, 0.3) || !isValidKp(lh, 0.3) || !isValidKp(rh, 0.3)) return null;
    const minX = Math.min(ls.x, rs.x, lh.x, rh.x);
    const maxX = Math.max(ls.x, rs.x, lh.x, rh.x);
    const minY = Math.min(ls.y, rs.y, lh.y, rh.y);
    const maxY = Math.max(ls.y, rs.y, lh.y, rh.y);
    const w = maxX - minX, h = maxY - minY;
    if (w < 16 || h < 16) return null;

    const sx = Math.max(0, Math.round(minX + w * 0.2));
    const sy = Math.max(0, Math.round(minY + h * 0.15));
    const sw = Math.min(videoEl.videoWidth - sx, Math.max(8, Math.round(w * 0.6)));
    const sh = Math.min(videoEl.videoHeight - sy, Math.max(8, Math.round(h * 0.7)));

    sampleCanvas.width = 12;
    sampleCanvas.height = 12;
    sampleCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 12, 12);
    const px = sampleCtx.getImageData(0, 0, 12, 12).data;
    const bins = new Array(24).fill(0);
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
    for (let i = 0; i < h1.length; i += 1) inter += Math.min(h1[i], h2[i]);
    return inter / 3;
  }

  function extractBodySample(keypoints) {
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
    let checks = 0, passed = 0;

    const best = pickBestArm(keypoints);
    if (best && profile.body.upperToForearm) {
      const upper = dist(best.points[0], best.points[1]);
      const fore = dist(best.points[1], best.points[2]);
      if (fore > 12 && upper > 12) {
        const err = Math.abs((upper / fore) - profile.body.upperToForearm) / profile.body.upperToForearm;
        checks += 1;
        if (err <= 0.55) passed += 1;
      }
    }

    if (profile.body.thighToShin && isValidKp(m.left_hip, 0.4) && isValidKp(m.left_knee, 0.4) && isValidKp(m.left_ankle, 0.4)) {
      const thigh = dist(m.left_hip, m.left_knee);
      const shin = dist(m.left_knee, m.left_ankle);
      if (shin > 12 && thigh > 12) {
        const err = Math.abs((thigh / shin) - profile.body.thighToShin) / profile.body.thighToShin;
        checks += 1;
        if (err <= 0.48) passed += 1;
      }
    }

    if (sessionTorsoHist) {
      const liveHist = extractTorsoHistogram(el.video, keypoints);
      if (liveHist) {
        checks += 1;
        if (histogramSimilarity(sessionTorsoHist, liveHist) >= 0.42) passed += 1;
      }
    }

    if (checks === 0) return true;
    return passed >= Math.ceil(checks * 0.5);
  }

  // ---- Flexible Pushup Posture Validator ----
  function checkPushupPosture(keypoints) {
    const m = kpMap(keypoints);
    const hasLS = isValidKp(m.left_shoulder, 0.30);
    const hasRS = isValidKp(m.right_shoulder, 0.30);
    const hasLH = isValidKp(m.left_hip, 0.35);
    const hasRH = isValidKp(m.right_hip, 0.35);

    if (!hasLS && !hasRS) {
      return { ok: false, reason: 'Keep your shoulders in view' };
    }

    const midS = hasLS && hasRS
      ? { x: (m.left_shoulder.x + m.right_shoulder.x) / 2, y: (m.left_shoulder.y + m.right_shoulder.y) / 2 }
      : (hasLS ? m.left_shoulder : m.right_shoulder);

    if (hasLH || hasRH) {
      const midH = hasLH && hasRH
        ? { x: (m.left_hip.x + m.right_hip.x) / 2, y: (m.left_hip.y + m.right_hip.y) / 2 }
        : (hasLH ? m.left_hip : m.right_hip);
      const torsoAngle = (Math.atan2(Math.abs(midH.y - midS.y), Math.abs(midH.x - midS.x)) * 180) / Math.PI;
      if (torsoAngle <= MAX_SIDE_TORSO_ANGLE_DEG) {
        const kneePairs = [
          [m.left_shoulder, m.left_hip, m.left_knee],
          [m.right_shoulder, m.right_hip, m.right_knee]
        ];
        for (const [s, h, k] of kneePairs) {
          if (isValidKp(s, 0.4) && isValidKp(h, 0.4) && isValidKp(k, 0.45)) {
            if (computeAngle(s, h, k) < MIN_SIDE_HIP_ANGLE_DEG) {
              return { ok: false, reason: 'Keep your body straight' };
            }
            break;
          }
        }
        return { ok: true, mode: 'side', midS };
      }

      if (hasLS && hasRS) {
        const shoulderW = dist(m.left_shoulder, m.right_shoulder);
        const hipBelowShoulderY = midH.y - midS.y;
        if (shoulderW > 18 && hipBelowShoulderY > shoulderW * MAX_FRONT_STANDING_RATIO) {
          return { ok: false, reason: 'Get in pushup position (standing ignored)' };
        }
      }
    }

    if (hasLS && hasRS) {
      return { ok: true, mode: 'front', midS, shoulderW: dist(m.left_shoulder, m.right_shoulder) };
    }

    return { ok: false, reason: 'Show both shoulders (front) or hips (side)' };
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
    return leftScore >= rightScore ? { side: 'L', points: left } : { side: 'R', points: right };
  }

  function getStableWristY(keypoints, fallbackWrist) {
    const m = kpMap(keypoints);
    const lw = isValidKp(m.left_wrist, MIN_CONF) ? m.left_wrist.y : null;
    const rw = isValidKp(m.right_wrist, MIN_CONF) ? m.right_wrist.y : null;
    if (lw !== null && rw !== null) return (lw + rw) / 2;
    if (lw !== null) return lw;
    if (rw !== null) return rw;
    return fallbackWrist ? fallbackWrist.y : null;
  }

  function resetRepAnchor() {
    upShoulderY = null;
    upWristY = null;
    upGap = null;
    maxShoulderDropInRep = 0;
    maxWristDriftInRep = 0;
    minGapInRep = null;
  }

  function handlePostureLost(reason) {
    postureGraceCount += 1;
    if (postureGraceCount >= POSTURE_GRACE_FRAMES) {
      candidateFrames = 0;
      if (phase === 'down') {
        phase = 'up';
        updatePhaseDisplay('UP', false);
        updateFullscreenHud();
        resetRepAnchor();
      }
    }
    setPostureBanner(reason, '');
  }

  // ---- Pose Frame Handler (STRICTLY ONLY RUNS AFTER FACE CHECK + COUNTDOWN) ----
  function processPoseCountingFrame(keypoints, sessionToken) {
    if (goalStopTriggered || !isRunning || sessionToken !== cameraSessionId) return;
    if (!sessionVerified || !countdownDone || countdownActive) return;

    // Continuous lightweight body/clothing check
    if (!checkLiveBodyConsistency(keypoints)) {
      bodyMismatchFrames += 1;
      if (bodyMismatchFrames >= 7) {
        bodyMismatchActive = true;
        candidateFrames = 0;
        setPostureBanner('Different person detected — counting paused', 'danger');
        return;
      }
    } else {
      bodyMismatchFrames = Math.max(0, bodyMismatchFrames - 1);
      if (bodyMismatchActive && bodyMismatchFrames === 0) bodyMismatchActive = false;
      if (!sessionTorsoHist) sessionTorsoHist = extractTorsoHistogram(el.video, keypoints);
    }
    if (bodyMismatchActive) return;

    const posture = checkPushupPosture(keypoints);
    if (!posture.ok) {
      handlePostureLost(posture.reason);
      return;
    }

    const best = pickBestArm(keypoints);
    if (!best) {
      handlePostureLost('Keep hands & elbows in frame');
      return;
    }

    postureGraceCount = 0;
    currentPostureMode = posture.mode;

    const [shoulder, elbow, wrist] = best.points;
    const armLen = Math.max(10, dist(shoulder, elbow) + dist(elbow, wrist));
    const scale = posture.mode === 'front' ? Math.max(armLen * 0.85, posture.shoulderW || 40) : armLen;
    const trackedShoulderY = posture.mode === 'front' ? posture.midS.y : shoulder.y;
    const trackedWristY = posture.mode === 'front' ? getStableWristY(keypoints, wrist) : wrist.y;

    if (trackedWristY < trackedShoulderY - scale * 0.30) {
      handlePostureLost('Keep your hands planted down');
      return;
    }

    setPostureBanner(posture.mode === 'front' ? 'Front view locked' : 'Side view locked', 'ok');

    if (activeArmSide !== best.side) {
      activeArmSide = best.side;
      candidateFrames = 0;
      smoothedAngle = computeAngle(shoulder, elbow, wrist);
      resetRepAnchor();
    } else {
      const rawAngle = computeAngle(shoulder, elbow, wrist);
      smoothedAngle = smoothedAngle * 0.58 + rawAngle * 0.42;
    }

    const downAngleLimit = posture.mode === 'front' ? FRONT_DOWN_ANGLE : SIDE_DOWN_ANGLE;
    const upAngleLimit = posture.mode === 'front' ? FRONT_UP_ANGLE : SIDE_UP_ANGLE;
    const gap = trackedWristY - trackedShoulderY;

    if (phase === 'up') {
      if (upShoulderY === null || trackedShoulderY < upShoulderY) upShoulderY = trackedShoulderY;
      if (upWristY === null) upWristY = trackedWristY;
      else upWristY = upWristY * 0.86 + trackedWristY * 0.14;
      if (upGap === null || gap > upGap) upGap = gap;

      const dropSoFar = trackedShoulderY - upShoulderY;
      const compressedFront = posture.mode === 'front' && upGap > scale * 0.18 && gap <= upGap * 0.68 && dropSoFar >= Math.max(8, scale * 0.10);
      const bentElbow = smoothedAngle <= downAngleLimit && (posture.mode === 'side' || dropSoFar >= Math.max(5, scale * 0.06));

      if (bentElbow || compressedFront) {
        candidateFrames += 1;
        if (candidateFrames >= HOLD_FRAMES) {
          phase = 'down';
          candidateFrames = 0;
          maxShoulderDropInRep = Math.max(0, dropSoFar);
          maxWristDriftInRep = Math.abs(trackedWristY - upWristY);
          minGapInRep = gap;
          updatePhaseDisplay('DOWN', false);
          updateFullscreenHud();
        }
      } else {
        candidateFrames = 0;
      }
    } else if (phase === 'down') {
      const dropSoFar = upShoulderY !== null ? trackedShoulderY - upShoulderY : 0;
      maxShoulderDropInRep = Math.max(maxShoulderDropInRep, dropSoFar);
      if (upWristY !== null) {
        maxWristDriftInRep = Math.max(maxWristDriftInRep, Math.abs(trackedWristY - upWristY));
      }
      minGapInRep = minGapInRep === null ? gap : Math.min(minGapInRep, gap);

      const now = performance.now();
      const shoulderRoseBack = upShoulderY === null || trackedShoulderY <= upShoulderY + maxShoulderDropInRep * 0.58;
      const extendedBack = smoothedAngle >= upAngleLimit || (posture.mode === 'front' && upGap !== null && gap >= upGap * 0.82 && shoulderRoseBack);

      if (extendedBack && shoulderRoseBack && now - lastRepTime >= MIN_REP_INTERVAL_MS) {
        candidateFrames += 1;
        if (candidateFrames >= HOLD_FRAMES) {
          const minDropRequired = Math.max(8, scale * (posture.mode === 'front' ? FRONT_SHOULDER_DROP_FACTOR : SIDE_SHOULDER_DROP_FACTOR));
          const wristPlantedOk = maxWristDriftInRep <= Math.max(maxShoulderDropInRep * 0.82, scale * 0.24);

          phase = 'up';
          candidateFrames = 0;

          if (maxShoulderDropInRep >= minDropRequired && wristPlantedOk) {
            lastRepTime = now;
            const goal = getActiveGoalState();
            const prevTotal = goal.done + liveSetReps;
            liveSetReps += 1;
            const newTotal = goal.done + liveSetReps;
            const crossedGoal = prevTotal < goal.target && newTotal >= goal.target;

            lastRepFlashUntil = now + 450;
            el.liveSetReps.textContent = String(liveSetReps);
            updatePhaseDisplay('UP', false);
            updateLiveLeftReadout();
            updateFullscreenHud();

            triggerBigRepFlash(liveSetReps);
            playRepSound(crossedGoal);

            if (crossedGoal) {
              triggerGoalAutoStop(sessionToken);
            }
          } else {
            updatePhaseDisplay('UP', false);
            updateFullscreenHud();
            setPostureBanner('Rep ignored — drop chest with hands planted', '');
          }
          resetRepAnchor();
        }
      } else {
        candidateFrames = 0;
      }
    }
  }

  // ---- Auto-Stop on Daily / Test Goal ----
  function triggerGoalAutoStop(sessionToken) {
    if (goalStopTriggered) return;
    goalStopTriggered = true;

    updatePhaseDisplay('DONE', false);
    updateFullscreenHud();
    setStatus('Goal hit!', 'complete');
    setPostureBanner('GOAL COMPLETE!', 'ok');

    goalStopTimer = setTimeout(() => {
      goalStopTimer = null;
      if (!isRunning || sessionToken !== cameraSessionId) return;

      const finalReps = liveSetReps;
      if (finalReps > 0) {
        if (isTestMode) testDone += finalReps;
        else logReps(finalReps, 'camera');
      }

      const savedVideo = settings.autoSaveVideos && isRecording && finalReps > 0;
      stopCamera(savedVideo, finalReps);
      resetCounterState();
      renderStats();

      showNotice(
        isTestMode
          ? `Test goal hit (${testDone}/${testTarget})! Auto-stopped${savedVideo ? ' & saved clip to History' : ''}.`
          : `Daily goal hit! Saved ${finalReps} ${finalReps === 1 ? 'rep' : 'reps'}${savedVideo ? ' & clip to History' : ''}.`
      );
    }, AUTO_STOP_DELAY_MS);
  }

  // ---- Overlay Drawing ----
  function drawFaceBoxOn(targetCtx, width, box, mirrorFlag, strokeColor) {
    if (!box) return;
    const x = mirrorFlag ? width - (box.x + box.width) : box.x;
    targetCtx.save();
    targetCtx.strokeStyle = strokeColor;
    targetCtx.lineWidth = Math.max(2.5, width * 0.005);
    roundRect(targetCtx, x, box.y, box.width, box.height, 14);
    targetCtx.stroke();
    targetCtx.restore();
  }

  function drawSkeletonOn(targetCtx, width, height, keypoints, mirrorFlag, strokeOverride = null) {
    const m = kpMap(keypoints);
    const sx = (x) => (mirrorFlag ? width - x : x);
    const strokeColor = strokeOverride || (goalStopTriggered || performance.now() < lastRepFlashUntil
      ? 'rgba(56, 189, 248, 0.9)'
      : phase === 'down'
        ? 'rgba(245, 158, 11, 0.78)'
        : 'rgba(56, 189, 248, 0.62)');

    targetCtx.lineWidth = Math.max(2.5, width * 0.006);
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
      targetCtx.arc(sx(kp.x), kp.y, Math.max(4, width * 0.01), 0, Math.PI * 2);
      targetCtx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      targetCtx.fill();
      targetCtx.lineWidth = 1.5;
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

  function drawRecordingStamp(targetCtx, w, h) {
    const pad = Math.round(w * 0.03);
    const goal = getActiveGoalState();
    const doneWithLive = goal.done + liveSetReps;
    const boxW = Math.min(w * 0.68, 300);
    const boxH = Math.round(Math.max(54, h * 0.095));

    targetCtx.save();
    targetCtx.fillStyle = goalStopTriggered ? 'rgba(22, 101, 52, 0.78)' : 'rgba(11, 15, 23, 0.64)';
    roundRect(targetCtx, pad, pad, boxW, boxH, 12);
    targetCtx.fill();

    targetCtx.fillStyle = goalStopTriggered ? '#bbf7d0' : goal.isTest ? '#fcd34d' : '#38bdf8';
    targetCtx.font = `700 ${Math.round(boxH * 0.25)}px -apple-system, sans-serif`;
    targetCtx.fillText(goalStopTriggered ? 'GOAL COMPLETE!' : getDayTitleLabel(goal.today, goal.isTest), pad + 12, pad + boxH * 0.36, boxW - 24);

    targetCtx.fillStyle = '#eef2ff';
    targetCtx.font = `800 ${Math.round(boxH * 0.42)}px -apple-system, sans-serif`;
    targetCtx.fillText(`SET ${liveSetReps}  |  ${doneWithLive}/${goal.target}`, pad + 12, pad + boxH * 0.82, boxW - 24);

    targetCtx.fillStyle = '#ef4444';
    targetCtx.beginPath();
    targetCtx.arc(w - pad - 14, pad + 18, 7, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.fillStyle = '#fff';
    targetCtx.font = '700 12px -apple-system, sans-serif';
    targetCtx.textAlign = 'right';
    targetCtx.fillText('REC', w - pad - 26, pad + 22);
    targetCtx.restore();
  }

  // ---- Reliable Camera Stream Helpers ----
  function formatCameraError(err) {
    if (!window.isSecureContext) {
      return 'Camera blocked: open this app over HTTPS (or localhost).';
    }
    const name = err && err.name ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Camera permission denied. Allow camera access in your browser settings and reload.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Camera is busy or used by another app. Close other camera apps and retry.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No camera found on this device.';
    }
    if (name === 'OverconstrainedError') {
      return 'Requested camera lens unavailable. Tap Flip or retry.';
    }
    return (err && err.message) ? `${name || 'Camera error'}: ${err.message}` : String(err);
  }

  async function getCameraStream(preferredFacing) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(window.isSecureContext ? 'Browser does not support camera access.' : 'HTTPS required for camera access.');
    }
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

  function prepareVideoElement(videoEl, mediaStream, mirrored) {
    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('webkit-playsinline', '');
    videoEl.setAttribute('muted', '');
    videoEl.setAttribute('autoplay', '');
    videoEl.playsInline = true;
    videoEl.muted = true;
    videoEl.autoplay = true;
    videoEl.classList.toggle('mirrored', mirrored);
    videoEl.srcObject = mediaStream;
  }

  function waitForVideoReady(videoEl, timeoutMs = 6000) {
    if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        videoEl.removeEventListener('loadedmetadata', done);
        videoEl.removeEventListener('loadeddata', done);
        videoEl.removeEventListener('canplay', done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      videoEl.addEventListener('loadedmetadata', done);
      videoEl.addEventListener('loadeddata', done);
      videoEl.addEventListener('canplay', done);
    });
  }

  function releaseVideoElement(videoEl) {
    try { videoEl.pause(); } catch (_) {}
    videoEl.srcObject = null;
  }

  function waitForGlobal(checkFn, timeoutMs = 10000) {
    if (checkFn()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const start = Date.now();
      const iv = setInterval(() => {
        if (checkFn()) {
          clearInterval(iv);
          resolve(true);
        } else if (Date.now() - start >= timeoutMs) {
          clearInterval(iv);
          resolve(false);
        }
      }, 180);
    });
  }

  // Shared Promise loaders eliminate v6's race bug where concurrent calls returned null
  function ensureFaceApi() {
    if (faceApiReady) return Promise.resolve(true);
    if (faceApiPromise) return faceApiPromise;

    faceApiPromise = (async () => {
      try {
        const ok = await waitForGlobal(() => typeof faceapi !== 'undefined', 9000);
        if (!ok) {
          faceEngineMode = 'fallback';
          return false;
        }
        if (faceapi.tf) {
          try { await faceapi.tf.setBackend('webgl'); } catch (_) { try { await faceapi.tf.setBackend('cpu'); } catch (__) {} }
          await faceapi.tf.ready();
        }
        await Promise.all([
          faceapi.nets.tinyFaceDetector.loadFromUri(FACE_API_MODEL_URL),
          faceapi.nets.faceLandmark68TinyNet.loadFromUri(FACE_API_MODEL_URL),
          faceapi.nets.faceRecognitionNet.loadFromUri(FACE_API_MODEL_URL)
        ]);
        faceApiReady = true;
        faceEngineMode = 'faceapi';
        return true;
      } catch (_) {
        faceEngineMode = 'fallback';
        faceApiPromise = null;
        return false;
      }
    })();

    return faceApiPromise;
  }

  function ensurePoseDetector() {
    if (poseDetector) return Promise.resolve(poseDetector);
    if (poseDetectorPromise) return poseDetectorPromise;

    poseStatus = 'Loading AI…';
    poseDetectorPromise = (async () => {
      try {
        const ok = await waitForGlobal(() => typeof tf !== 'undefined' && typeof poseDetection !== 'undefined', 10000);
        if (!ok) {
          poseStatus = 'AI scripts failed';
          poseDetectorPromise = null;
          return null;
        }
        await tf.ready();
        try { await tf.setBackend('webgl'); } catch (_) { await tf.setBackend('cpu'); }
        poseDetector = await poseDetection.createDetector(
          poseDetection.SupportedModels.MoveNet,
          { modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING }
        );
        poseStatus = 'Live';
        poseErrorCount = 0;
        return poseDetector;
      } catch (err) {
        poseStatus = `AI error: ${(err && err.message ? err.message : String(err)).slice(0, 42)}`;
        poseDetectorPromise = null;
        return null;
      }
    })();

    return poseDetectorPromise;
  }

  async function detectSingleFaceDescriptor(videoEl) {
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 });
    return faceapi.detectSingleFace(videoEl, opts).withFaceLandmarks(true).withFaceDescriptor();
  }

  // ---- Main Camera Lifecycle ----
  async function startCamera(keepVerified = false) {
    if (isStartingCamera || isRunning) return;
    if (!profile) {
      showOnboarding();
      return;
    }
    initAudio();
    clearNotice();

    if (!window.isSecureContext) {
      const msg = formatCameraError(null);
      setStatus('HTTPS required', 'warning');
      showNotice(msg, true);
      return;
    }

    if (isTestMode && testDone >= testTarget) {
      testDone = 0;
      resetCounterState();
      renderStats();
    }

    if (!keepVerified) {
      sessionVerified = false;
      verifyMatchFrames = 0;
      sessionTorsoHist = null;
      bodyMismatchFrames = 0;
      bodyMismatchActive = false;
      updatePhaseDisplay('LOCKED', true);
    }
    countdownActive = false;
    countdownDone = false;
    lastFaceBox = null;
    lastKeypoints = [];
    postureGraceCount = 0;
    poseErrorCount = 0;
    poseCooldownUntil = 0;
    resetRepAnchor();

    isStartingCamera = true;
    const sessionToken = ++cameraSessionId;
    el.startCamBtn.disabled = true;
    enterFullscreenCamera();
    setStatus('Opening…');
    setPostureBanner('Starting camera…', '');

    try {
      const acquired = await getCameraStream(facingMode);
      if (sessionToken !== cameraSessionId) {
        acquired.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = acquired;
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          if (isRunning && sessionToken === cameraSessionId) {
            stopCamera(false);
            showNotice('Camera stream ended unexpectedly. Tap Start Camera to retry.', true);
          }
        };
      }

      prepareVideoElement(el.video, stream, facingMode === 'user');
      await waitForVideoReady(el.video, 6000);
      if (sessionToken !== cameraSessionId) return;

      try {
        await el.video.play();
      } catch (playErr) {
        throw new Error(`Video playback blocked (${playErr.message || playErr.name}). Tap Start Camera again.`);
      }
      if (sessionToken !== cameraSessionId) return;

      el.canvas.width = el.video.videoWidth || 640;
      el.canvas.height = el.video.videoHeight || 480;
      isRunning = true;
      el.startCamBtn.textContent = 'Stop Camera';
      setStatus('Loading AI…');
      setPostureBanner(sessionVerified ? 'Starting countdown…' : `Look at camera to verify ${profile.name}`, '');
      requestWakeLock();
      loop(sessionToken);

      // Load needed model(s) cleanly without blocking camera preview!
      const useFaceApiProfile = Array.isArray(profile.faceDescriptors) && profile.faceDescriptors.length > 0;
      if (sessionVerified) {
        const det = await ensurePoseDetector();
        if (!isRunning || sessionToken !== cameraSessionId) return;
        if (!det) {
          setStatus(poseStatus, 'warning');
          setPostureBanner('Pose AI failed to load — check connection & retry', 'danger');
          return;
        }
        startCountdownAndUnlock(sessionToken);
      } else {
        setStatus('Face Check', 'warning');
        if (useFaceApiProfile) {
          const loaded = await ensureFaceApi();
          if (!isRunning || sessionToken !== cameraSessionId) return;
          if (!loaded) {
            if (profile.face) {
              setPostureBanner('Using fallback face check…', '');
              await ensurePoseDetector();
            } else {
              setStatus('Face AI error', 'warning');
              setPostureBanner('Could not load face recognition model. Check internet & retry.', 'danger');
            }
          }
        } else {
          await ensurePoseDetector();
        }
        // Pre-warm MoveNet in background after face check starts
        ensurePoseDetector();
      }
    } catch (err) {
      if (sessionToken === cameraSessionId) {
        const msg = formatCameraError(err);
        stopCamera(false);
        setStatus('Cam error', 'warning');
        showNotice(msg, true);
      }
    } finally {
      isStartingCamera = false;
      el.startCamBtn.disabled = false;
    }
  }

  function stopCamera(saveClipIfPositive = true, repsOverride = null) {
    cameraSessionId += 1;
    clearGoalStopTimer();
    clearCountdown();
    const repsToUse = repsOverride !== null ? repsOverride : liveSetReps;
    const shouldSave = saveClipIfPositive && settings.autoSaveVideos && repsToUse > 0;

    isRunning = false;
    countdownDone = false;
    lastKeypoints = [];
    lastFaceBox = null;

    if (isRecording) stopRecording(shouldSave, repsToUse);
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    releaseVideoElement(el.video);
    ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
    el.startCamBtn.textContent = 'Start Camera';
    exitFullscreenCamera();
    setStatus('Idle');
    setPostureBanner('', '');
    releaseWakeLock();
  }

  async function runVerificationFrame(sessionToken) {
    if (isDetecting || sessionVerified || !isRunning || sessionToken !== cameraSessionId) return;
    if (el.video.readyState < 2 || el.video.videoWidth === 0) return;

    const useFaceApi = faceApiReady && Array.isArray(profile.faceDescriptors) && profile.faceDescriptors.length > 0;
    const useFallback = Boolean(profile.face && poseDetector);

    isDetecting = true;
    try {
      if (useFaceApi) {
        const res = await detectSingleFaceDescriptor(el.video);
        if (!isRunning || sessionToken !== cameraSessionId || sessionVerified) return;

        if (!res || !res.descriptor) {
          verifyMatchFrames = 0;
          lastFaceBox = null;
          setPostureBanner(`Face Check: center ${profile.name}'s face in frame`, '');
          setStatus('Face Check', 'warning');
          return;
        }

        lastFaceBox = res.detection.box;
        const d = minDescriptorDistance(Array.from(res.descriptor), profile.faceDescriptors);
        const pct = Math.max(0, Math.min(100, Math.round((1 - d) * 100)));

        if (d <= FACE_API_MAX_DIST) {
          verifyMatchFrames += 1;
          lastFaceBoxColor = '#22c55e';
          setPostureBanner(`Verified ${profile.name} (${pct}%) — ${verifyMatchFrames}/${FACE_API_MATCH_FRAMES}`, 'ok');
          if (verifyMatchFrames >= FACE_API_MATCH_FRAMES) {
            sessionVerified = true;
            lastFaceBox = null;
            bodyMismatchFrames = 0;
            bodyMismatchActive = false;
            playVerifiedSound();
            const det = await ensurePoseDetector();
            if (!isRunning || sessionToken !== cameraSessionId) return;
            if (!det) {
              setStatus(poseStatus, 'warning');
              setPostureBanner('Pose AI failed to load — check connection & retry', 'danger');
              return;
            }
            startCountdownAndUnlock(sessionToken);
          }
        } else {
          verifyMatchFrames = 0;
          lastFaceBoxColor = '#ef4444';
          setPostureBanner(`Face mismatch (${pct}%) — only ${profile.name} can unlock counter`, 'danger');
          setStatus('Locked', 'warning');
        }
      } else if (useFallback) {
        const poses = await poseDetector.estimatePoses(el.video, { flipHorizontal: false });
        if (!isRunning || sessionToken !== cameraSessionId || sessionVerified) return;
        const kps = poses[0]?.keypoints || [];
        const sampleRes = extractFallbackFaceSample(el.video, kps, false);
        if (!sampleRes.ok) {
          verifyMatchFrames = 0;
          setPostureBanner(`Face Check: ${sampleRes.reason}`, '');
          return;
        }
        const { total, lumaSim } = compareFallbackFace(sampleRes.sample, profile.face);
        if (total >= FALLBACK_MATCH_THRESHOLD && lumaSim >= FALLBACK_LUMA_MIN_SIM) {
          verifyMatchFrames += 1;
          setPostureBanner(`Verifying ${profile.name}… (${verifyMatchFrames}/${FALLBACK_MATCH_FRAMES})`, 'ok');
          if (verifyMatchFrames >= FALLBACK_MATCH_FRAMES) {
            sessionVerified = true;
            sessionTorsoHist = extractTorsoHistogram(el.video, kps);
            bodyMismatchFrames = 0;
            bodyMismatchActive = false;
            playVerifiedSound();
            startCountdownAndUnlock(sessionToken);
          }
        } else {
          verifyMatchFrames = 0;
          setPostureBanner(`Face mismatch — only ${profile.name} can unlock counter`, 'danger');
          setStatus('Locked', 'warning');
        }
      }
    } catch (_) {
      // Transient inference error — allow next frame to retry cleanly
    } finally {
      isDetecting = false;
    }
  }

  async function runPoseDetection(sessionToken) {
    if (!poseDetector || isDetecting || goalStopTriggered || countdownActive || !countdownDone) return;
    if (Date.now() < poseCooldownUntil) return;
    if (el.video.readyState < 2 || el.video.videoWidth === 0) return;

    isDetecting = true;
    try {
      const poses = await poseDetector.estimatePoses(el.video, { flipHorizontal: false });
      if (!isRunning || sessionToken !== cameraSessionId || goalStopTriggered) return;

      lastKeypoints = poses[0]?.keypoints || [];
      poseErrorCount = 0;
      if (lastKeypoints.length > 0) {
        processPoseCountingFrame(lastKeypoints, sessionToken);
      } else {
        handlePostureLost('No body detected in frame');
      }
    } catch (_) {
      if (!isRunning || sessionToken !== cameraSessionId) return;
      poseErrorCount += 1;
      if (!poseFallbackTried && typeof tf !== 'undefined') {
        poseFallbackTried = true;
        try { await tf.setBackend('cpu'); await tf.ready(); } catch (__) {}
      } else if (poseErrorCount >= 5) {
        poseCooldownUntil = Date.now() + 2000;
        poseErrorCount = 0;
        setStatus('Retrying AI…', 'warning');
      }
    } finally {
      isDetecting = false;
    }
  }

  function compositeRecordingFrame() {
    if (!recordCanvas || !recordCtx || el.video.readyState < 2) return;
    const w = recordCanvas.width, h = recordCanvas.height;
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
    drawRecordingStamp(recordCtx, w, h);
  }

  function loop(sessionToken) {
    if (!isRunning || sessionToken !== cameraSessionId) return;

    if (el.video.readyState >= 2 && el.video.videoWidth > 0) {
      if (el.canvas.width !== el.video.videoWidth || el.canvas.height !== el.video.videoHeight) {
        el.canvas.width = el.video.videoWidth;
        el.canvas.height = el.video.videoHeight;
      }
      if (!sessionVerified) {
        runVerificationFrame(sessionToken);
      } else if (countdownDone && !countdownActive) {
        runPoseDetection(sessionToken);
      }
    }

    ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
    if (!sessionVerified && lastFaceBox) {
      drawFaceBoxOn(ctx, el.canvas.width, lastFaceBox, facingMode === 'user', lastFaceBoxColor);
    } else if (lastKeypoints.length > 0 && countdownDone) {
      drawSkeletonOn(ctx, el.canvas.width, el.canvas.height, lastKeypoints, facingMode === 'user');
    }

    if (isRecording) compositeRecordingFrame();
    rafId = requestAnimationFrame(() => loop(sessionToken));
  }

  // ---- Auto Recording & Save to IndexedDB History ----
  function pickMimeType() {
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    const candidates = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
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
    if (!settings.autoSaveVideos || !isRunning || isRecording || typeof MediaRecorder === 'undefined') return;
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

  // ---- History View & Playback Modal ----
  async function renderHistoryView() {
    const items = await listProofVideos();
    el.menuHistoryBadge.textContent = String(items.length);
    const totalBytes = items.reduce((s, it) => s + (it.sizeBytes || 0), 0);
    el.historyStorageInfo.textContent = `${items.length} ${items.length === 1 ? 'video' : 'videos'} · ${(totalBytes / 1024 / 1024).toFixed(1)} MB on this device`;

    el.historyList.innerHTML = '';
    if (items.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-item';
      p.textContent = 'No video proofs saved yet. Complete a camera set with auto-save enabled and it will appear here.';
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
      sub.textContent = `${new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${(item.sizeBytes / 1024 / 1024).toFixed(2)} MB`;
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
      try { await navigator.share({ files: [file], title: `${item.dayLabel} — ${item.reps} reps` }); return; } catch (_) {}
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
    if (modalObjectUrl) { URL.revokeObjectURL(modalObjectUrl); modalObjectUrl = null; }
    el.videoModal.classList.add('hidden');
  }

  // ---- Server Sync ("Join via Code" + "Friends") ----
  function generateRandomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 6; i += 1) out += chars.charAt(Math.floor(Math.random() * chars.length));
    return out;
  }

  function buildMemberPayload() {
    const today = new Date();
    const key = toDateKey(today);
    const target = getDailyTargetForDate(today);
    const done = getTotalForKey(key);
    return {
      deviceId: getUserKey(),
      name: profile ? profile.name : 'Unknown',
      avatar: getActiveAvatar(profile),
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
    if (!code || !getActiveDbUrl() || !profile) return false;
    try {
      await rtdbFetch(`/servers/${code}/members/${getUserKey()}`, {
        method: 'PATCH',
        body: JSON.stringify(buildMemberPayload())
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  function renderJoinView() {
    if (!getActiveDbUrl()) {
      el.syncStatusBox.textContent = 'Live cross-phone sync is not connected yet. Add your Firebase Database URL in Settings to sync across friends\' phones.';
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
        const existing = await rtdbFetch(`/servers/${code}`);
        if (existing !== null && rawTyped.length === 6) {
          el.joinFeedback.textContent = `Server ${code} already exists — tap Join Server or clear the box to generate a random code.`;
          return;
        }
        await rtdbFetch(`/servers/${code}`, {
          method: 'PUT',
          body: JSON.stringify({
            createdAt: Date.now(),
            createdBy: profile ? profile.name : 'Unknown',
            members: { [getUserKey()]: buildMemberPayload() }
          })
        });
      } catch (err) {
        el.joinFeedback.textContent = `Could not reach Firebase (${err.message}).`;
        return;
      }
    }

    settings.serverCode = code;
    saveSettings();
    syncProfileRecordToFirebase();
    renderJoinView();
    el.joinFeedback.textContent = dbUrl
      ? `Server ${code} created! Share this 6-character code with your friends.`
      : `Saved code ${code} locally. Add a Firebase URL in Settings to sync across phones.`;
  }

  async function handleJoinServer() {
    const code = el.serverCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    el.serverCodeInput.value = code;
    if (!SERVER_CODE_RE.test(code)) {
      el.joinFeedback.textContent = 'Code must be exactly 6 letters or numbers.';
      return;
    }

    const dbUrl = getActiveDbUrl();
    el.joinFeedback.textContent = 'Joining server…';
    if (dbUrl) {
      try {
        const exists = await rtdbFetch(`/servers/${code}`);
        if (!exists) {
          el.joinFeedback.textContent = `No server found with code ${code}. Double-check it or tap Create New Server.`;
          return;
        }
        await rtdbFetch(`/servers/${code}/members/${getUserKey()}`, {
          method: 'PATCH',
          body: JSON.stringify(buildMemberPayload())
        });
      } catch (err) {
        el.joinFeedback.textContent = `Could not join server (${err.message}).`;
        return;
      }
    }

    settings.serverCode = code;
    saveSettings();
    syncProfileRecordToFirebase();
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

    const today = new Date();
    const todayKey = toDateKey(today);
    const todayTarget = getDailyTargetForDate(today);
    const myKey = getUserKey();
    let members = [];

    if (!getActiveDbUrl()) {
      el.friendsSyncWarn.textContent = 'Showing your device only. Add your Firebase URL in Settings to see friends live.';
      el.friendsSyncWarn.classList.remove('hidden');
      members = [buildMemberPayload()];
    } else {
      el.friendsSyncWarn.classList.add('hidden');
      await syncMemberToServer();
      try {
        const obj = await rtdbFetch(`/servers/${settings.serverCode}/members`);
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
        avatar: safeAvatarUrl(m.avatar || ''),
        doneToday,
        targetToday,
        completedToday: doneToday >= targetToday,
        streak: Number(m.streak) || 0,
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

      const idWrap = document.createElement('div');
      idWrap.className = 'friend-identity';
      const avCircle = document.createElement('span');
      avCircle.className = 'avatar-circle friend';
      const avImg = document.createElement('img');
      avImg.className = 'avatar-img hidden';
      avImg.alt = '';
      const avInit = document.createElement('span');
      avInit.className = 'avatar-initial';
      avCircle.appendChild(avImg);
      avCircle.appendChild(avInit);
      renderAvatarNode(avImg, avInit, m.avatar, m.name);

      const nameEl = document.createElement('span');
      nameEl.className = 'friend-name';
      nameEl.textContent = m.deviceId === myKey ? `${m.name} (You)` : m.name;
      idWrap.appendChild(avCircle);
      idWrap.appendChild(nameEl);

      const statusEl = document.createElement('span');
      statusEl.className = `friend-status ${m.completedToday ? 'done' : 'pending'}`;
      statusEl.textContent = m.completedToday ? 'DONE' : 'NOT YET';
      top.appendChild(idWrap);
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
      rightMeta.textContent = m.staleDate ? 'Not active today' : (m.updatedAt ? new Date(m.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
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

    el.autoSaveVideosCheckbox.checked = Boolean(settings.autoSaveVideos);

    el.userChipName.textContent = profile ? profile.name : 'Setup';
    renderAvatarNode(el.userChipAvatar, el.userChipInitial, getActiveAvatar(profile), profile ? profile.name : 'Setup');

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
      el.dateLabel.textContent = `Custom target: ${testTarget} ${testTarget === 1 ? 'rep' : 'reps'} · Auto-stop`;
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
    updateFullscreenHud();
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
    if (profile && profile.email) {
      el.settingsProfileEmail.textContent = profile.email;
      el.settingsProfileEmail.classList.remove('hidden');
    } else {
      el.settingsProfileEmail.classList.add('hidden');
    }
    const syncLabel = profile && profile.firebaseSynced ? ' · Firebase synced' : ' · Local only';
    el.settingsDeviceId.textContent = `ID: ${getUserKey().slice(0, 12)}…${syncLabel}`;
    renderAvatarNode(el.profileThumbImg, el.profileInitialFallback, getActiveAvatar(profile), profile ? profile.name : '?');

    el.useFacePhotoBtn.disabled = !(profile && safeAvatarUrl(profile.faceThumb || ''));
    el.removeAvatarBtn.disabled = !(profile && safeAvatarUrl(profile.avatar || ''));
    el.dbUrlInput.value = settings.dbUrl || '';
    el.apiKeyInput.value = settings.firebaseApiKey || '';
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
    postureGraceCount = 0;
    resetRepAnchor();
    el.liveSetReps.textContent = '0';
    updatePhaseDisplay(isRunning && countdownDone ? 'UP' : 'LOCKED', !(isRunning && countdownDone));
    updateLiveLeftReadout();
    updateFullscreenHud();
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

  // ---- Onboarding Step 1: Firebase Account Registration / Sign In ----
  function refreshOnboardingAuthUI() {
    const dbUrl = getActiveDbUrl();
    const apiKey = getActiveApiKey();
    const emailMode = Boolean(apiKey);
    const isReg = obAuthMode === 'register';

    el.obTabRegister.classList.toggle('active', isReg);
    el.obTabRegister.setAttribute('aria-selected', String(isReg));
    el.obTabLogin.classList.toggle('active', !isReg);
    el.obTabLogin.setAttribute('aria-selected', String(!isReg));

    el.obAvatarPickerRow.classList.toggle('hidden', !isReg);
    el.obNameWrap.classList.toggle('hidden', emailMode && !isReg);
    el.obEmailWrap.classList.toggle('hidden', !emailMode);

    if (emailMode) {
      el.obPassLabel.textContent = 'PASSWORD (6+ CHARS)';
      el.obPassInput.setAttribute('inputmode', 'text');
      el.obPassInput.placeholder = isReg ? 'Create a password' : 'Your password';
      el.obPassInput.autocomplete = isReg ? 'new-password' : 'current-password';
    } else {
      el.obPassLabel.textContent = isReg ? 'RECOVERY PIN (4–8 DIGITS, FOR SIGN IN)' : 'RECOVERY PIN';
      el.obPassInput.setAttribute('inputmode', 'numeric');
      el.obPassInput.placeholder = 'e.g. 4821';
      el.obPassInput.autocomplete = isReg ? 'new-password' : 'current-password';
    }

    el.obFbDbUrlInput.value = settings.dbUrl || '';
    el.obFbApiKeyInput.value = settings.firebaseApiKey || '';

    if (dbUrl) {
      el.obStep1Subtitle.textContent = emailMode
        ? (isReg ? 'Register with Firebase Auth before scanning your face.' : 'Sign in with your Firebase account.')
        : (isReg ? 'Register your username on Firebase before scanning your face.' : 'Sign in with your username and recovery PIN.');
      el.obNextToFaceBtn.textContent = isReg ? 'Register & Continue' : 'Sign In & Continue';
      el.obSkipFirebaseBtn.classList.add('hidden');
      el.obFbCfgStatus.textContent = emailMode ? 'Connected: Firebase Auth + RTDB' : 'Connected: Firebase Realtime Database';
    } else {
      el.obStep1Subtitle.textContent = 'Add your Firebase URL below to register online, or continue offline for now.';
      el.obNextToFaceBtn.textContent = 'Continue to Face Scan';
      el.obSkipFirebaseBtn.classList.remove('hidden');
      el.obFbCfgStatus.textContent = 'Not connected yet — open Firebase connection above to paste your URL.';
    }
    el.obStep1Err.classList.add('hidden');
    renderAvatarNode(el.obAvatarPreview, el.obAvatarPlaceholder, obDraftAvatar, el.obNameInput.value || '?');
  }

  function showOnboarding(startStep = 1) {
    if (isRunning) stopCamera(false);
    stopOnboardingCamera();
    const legacy = getLegacyProfileInfo();
    if (!el.obNameInput.value.trim() && legacy.name) el.obNameInput.value = legacy.name;
    if (!obDraftAvatar && legacy.avatar) obDraftAvatar = legacy.avatar;

    el.onboardingScreen.classList.remove('hidden');
    refreshOnboardingAuthUI();
    showOnboardingStep(startStep);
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

  async function handleStep1Submit() {
    el.obStep1Err.classList.add('hidden');
    const dbUrl = getActiveDbUrl();
    const apiKey = getActiveApiKey();
    const emailMode = Boolean(apiKey);
    const isReg = obAuthMode === 'register';

    const name = el.obNameInput.value.trim();
    const slug = slugifyUsername(name);
    const email = el.obEmailInput.value.trim().toLowerCase();
    const pass = el.obPassInput.value;

    if (!dbUrl) {
      el.obStep1Err.textContent = 'Paste your Firebase Realtime Database URL under "Firebase connection" above, or tap "Continue offline for now".';
      el.obStep1Err.classList.remove('hidden');
      el.obFirebaseDetails.open = true;
      return;
    }

    if (emailMode) {
      if (isReg && slug.length < 2) {
        el.obStep1Err.textContent = 'Enter a username (at least 2 letters or numbers).';
        el.obStep1Err.classList.remove('hidden');
        return;
      }
      if (!email || !email.includes('@')) {
        el.obStep1Err.textContent = 'Enter a valid email address.';
        el.obStep1Err.classList.remove('hidden');
        return;
      }

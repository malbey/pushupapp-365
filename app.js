(() => {
  'use strict';

  // If you already added your Firebase Realtime Database URL, paste it back inside the quotes below:
  const DEFAULT_SERVER_DB_URL = 'https://pushupapp-cc926-default-rtdb.europe-west1.firebasedatabase.app/';

  // ---- Config & Constants ----
  const CHALLENGE_YEAR = 2027;
  const STORAGE_KEY = 'pushup365_v1';
  const OLD_PROFILE_KEY_V1 = 'pushup365_profile_v1';
  const OLD_PROFILE_KEY_V2 = 'pushup365_profile_v2';
  const PROFILE_KEY = 'pushup365_profile_v3';
  const SETTINGS_KEY = 'pushup365_settings_v3';
  const DEVICE_ID_KEY = 'pushup365_device_id_v1';
  const PRE_SEASON_TARGET = 10;

  // Rep & Posture Thresholds (Fast front/side tracking, leg-independent, dual-speed smoothed)
  const SIDE_DOWN_ANGLE = 112;
  const SIDE_UP_ANGLE = 142;
  const FRONT_DOWN_ANGLE = 120;
  const FRONT_UP_ANGLE = 132;
  const FAST_DOWN_ANGLE_MARGIN = 8;
  const FAST_UP_ANGLE_MARGIN = 8;
  const MIN_CONF = 0.27;
  const SKELETON_MIN_CONF = 0.35;
  const SKELETON_LEG_MIN_CONF = 0.42;
  const HOLD_FRAMES = 2;
  const ARM_SWITCH_MARGIN = 0.20;
  const MIN_REP_INTERVAL_MS = 340;
  const AUTO_STOP_DELAY_MS = 1200;
  const POSTURE_GRACE_FRAMES = 14;
  const MAX_SIDE_TORSO_ANGLE_DEG = 56;
  const MAX_FRONT_STANDING_RATIO = 1.56; // hipBelowShoulder / shoulderWidth (> ~1.56 is upright standing)
  const FRONT_SHOULDER_DROP_FACTOR = 0.10;
  const SIDE_SHOULDER_DROP_FACTOR = 0.09;
  const FRONT_GAP_DOWN_RATIO = 0.74;
  const FRONT_GAP_UP_RATIO = 0.80;
  const TOP_BASELINE_DRIFT_FRAMES = 10;
  const COUNTDOWN_SECONDS = 3;

  // Dual-speed keypoint & angle smoothing
  const KP_SMOOTH_DEADBAND = 0.006;
  const KP_FAST_SPEED_THRESHOLD = 0.022;
  const KP_SMOOTH_SLOW = 0.22;
  const KP_SMOOTH_FAST = 0.82;
  const KP_FAST_TRACK_MIN = 0.58;
  const KP_FAST_TRACK_MAX = 0.90;
  const ANGLE_SMOOTH_SLOW = 0.36;
  const ANGLE_SMOOTH_MID = 0.62;
  const ANGLE_SMOOTH_FAST = 0.84;

  // Face Feature Dimensions (32x32 roll-aligned canonical patch)
  const FACE_PATCH_SIZE = 32;
  const FACE_DOG_DIM = 134;
  const FACE_LUMA_DIM = 72;
  const FACE_HOG_DIM = 128;
  const FACE_LBP_DIM = 144;

  // Forgiving & Smooth Face Enrollment / Verification Thresholds
  const FACE_ENROLL_STRAIGHT_FRAMES = 5;
  const FACE_ENROLL_TURN_FRAMES = 2;
  const FACE_ENROLL_ANGLE_FRAMES = 2;
  const FACE_MAX_CONSEC_SKIPS = 4;
  const FACE_BLUR_MIN_ENROLL = 28;
  const FACE_BLUR_MIN_LIVE = 12;
  const FACE_LUMA_MIN = 20;
  const FACE_LUMA_MAX = 244;
  const FACE_CONTRAST_MIN = 7;
  const FACE_MATCH_THRESHOLD = 0.63;
  const FACE_MATCH_THRESHOLD_MIN = 0.56;
  const FACE_STRONG_BONUS = 0.14;
  const FACE_WINDOW_SIZE = 5;
  const FACE_WINDOW_PASSES = 3;
  const FACE_STRONG_CONSECUTIVE = 2;
  const FACE_MISSING_RESET_MS = 1800;

  // Forgiving & Smooth Body Enrollment / Consistency Thresholds
  const BODY_ENROLL_FRAMES = 5;
  const BODY_ENROLL_OUTLIER_TOL = 0.36;
  const BODY_ENROLL_UPPER_FALLBACK_MS = 4500;
  const BODY_MISMATCH_LIMIT = 14;

  const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const SERVER_CODE_RE = /^[A-Z0-9]{6}$/;

  // IndexedDB for proof video blobs
  const MEDIA_DB_NAME = 'pushup365_media_v1';
  const MEDIA_STORE_NAME = 'proofs';

  const SKELETON_UPPER_EDGES = [
    ['left_shoulder', 'right_shoulder'],
    ['left_shoulder', 'left_elbow'],
    ['left_elbow', 'left_wrist'],
    ['right_shoulder', 'right_elbow'],
    ['right_elbow', 'right_wrist'],
    ['left_shoulder', 'left_hip'],
    ['right_shoulder', 'right_hip'],
    ['left_hip', 'right_hip']
  ];

  const SKELETON_LEG_EDGES = [
    ['left_hip', 'left_knee'],
    ['left_knee', 'left_ankle'],
    ['right_hip', 'right_knee'],
    ['right_knee', 'right_ankle']
  ];

  const SKELETON_UPPER_JOINTS = new Set([
    'left_shoulder', 'right_shoulder',
    'left_elbow', 'right_elbow',
    'left_wrist', 'right_wrist',
    'left_hip', 'right_hip'
  ]);

  const SKELETON_LEG_JOINTS = new Set([
    'left_knee', 'right_knee',
    'left_ankle', 'right_ankle'
  ]);

  // Precomputed elliptical face masks (matches 32x32 canonical patch and 12x12 coarse luma grid)
  const FACE_MASK_32 = new Uint8Array(FACE_PATCH_SIZE * FACE_PATCH_SIZE);
  for (let y = 0; y < FACE_PATCH_SIZE; y += 1) {
    for (let x = 0; x < FACE_PATCH_SIZE; x += 1) {
      const dx = (x - 15.5) / 11.8;
      const dy = (y - 15.8) / 13.8;
      FACE_MASK_32[y * FACE_PATCH_SIZE + x] = (dx * dx + dy * dy <= 1.0) ? 1 : 0;
    }
  }

  const FACE_MASK_12 = new Uint8Array(144);
  for (let y = 0; y < 12; y += 1) {
    for (let x = 0; x < 12; x += 1) {
      const dx = (x - 5.5) / 4.5;
      const dy = (y - 5.8) / 5.2;
      FACE_MASK_12[y * 12 + x] = (dx * dx + dy * dy <= 1.0) ? 1 : 0;
    }
  }

  const DOG_CELL_MASK = new Uint8Array(256);
  for (let by = 0; by < 16; by += 1) {
    for (let bx = 0; bx < 16; bx += 1) {
      let c = 0;
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          c += FACE_MASK_32[(by * 2 + dy) * FACE_PATCH_SIZE + (bx * 2 + dx)];
        }
      }
      DOG_CELL_MASK[by * 16 + bx] = c >= 2 ? 1 : 0;
    }
  }

  // Reusable scratch buffers for fast DoG blur
  const blurTmpBuf = new Float32Array(FACE_PATCH_SIZE * FACE_PATCH_SIZE);

  // Dual-speed velocity-aware keypoint smoother:
  // x/y stay steady when still and ramp up smoothly during motion;
  // fx/fy track rapidly with minimal lag for snappy pushup rep counting.
  function createKeypointSmoother() {
    const map = {};
    return {
      reset() {
        for (const k of Object.keys(map)) delete map[k];
      },
      update(rawKeypoints, frameW, frameH) {
        const now = performance.now();
        const diag = Math.max(100, Math.hypot(frameW || 640, frameH || 480));
        const maxJump = Math.max(frameW || 640, frameH || 480) * 0.35;
        const out = [];

        for (const kp of rawKeypoints) {
          const score = kp.score || 0;
          const prev = map[kp.name];
          if (!prev || now - prev.ts > 480 || Math.hypot(kp.x - prev.x, kp.y - prev.y) > maxJump) {
            const fresh = {
              name: kp.name,
              x: kp.x,
              y: kp.y,
              fx: kp.x,
              fy: kp.y,
              score,
              ts: now
            };
            map[kp.name] = fresh;
            out.push({ name: fresh.name, x: fresh.x, y: fresh.y, fx: fresh.fx, fy: fresh.fy, score: fresh.score });
          } else {
            const speed = Math.hypot(kp.x - prev.x, kp.y - prev.y) / diag;
            const confFactor = score >= 0.45 ? 1.0 : Math.max(0.45, score / 0.45);
            const t = Math.max(
              0,
              Math.min(1, (speed - KP_SMOOTH_DEADBAND) / Math.max(0.001, KP_FAST_SPEED_THRESHOLD - KP_SMOOTH_DEADBAND))
            );
            const baseAlpha = (KP_SMOOTH_SLOW + (KP_SMOOTH_FAST - KP_SMOOTH_SLOW) * t) * confFactor;
            const fastAlpha = Math.max(KP_FAST_TRACK_MIN, Math.min(KP_FAST_TRACK_MAX, 0.58 + speed * 8.0)) * confFactor;

            prev.x += (kp.x - prev.x) * baseAlpha;
            prev.y += (kp.y - prev.y) * baseAlpha;
            prev.fx += (kp.x - prev.fx) * fastAlpha;
            prev.fy += (kp.y - prev.fy) * fastAlpha;
            prev.score = prev.score * 0.55 + score * 0.45;
            prev.ts = now;
            out.push({ name: prev.name, x: prev.x, y: prev.y, fx: prev.fx, fy: prev.fy, score: prev.score });
          }
        }
        return out;
      }
    };
  }

  function fastPt(kp) {
    return kp && typeof kp.fx === 'number' && typeof kp.fy === 'number'
      ? { x: kp.fx, y: kp.fy, score: kp.score || 0 }
      : kp;
  }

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

  // PushupAgent (trained model counter)
  let pushupAgent = null;
  let pushupAgentPromise = null;
  let pushupAgentReady = false;
  let agentBaseReps = 0;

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

  const mainSmoother = createKeypointSmoother();
  let sessionVerified = false;
  let verifyWindow = [];
  let verifyStrongStreak = 0;
  let verifyMissingSince = 0;
  let verifyTargetProgress = 0;
  let verifyDisplayProgress = 0;
  let verifyTone = 'info'; // 'info' | 'ok' | 'warn'
  let smoothedFaceScore = 0;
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
  let topRestFrames = 0;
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

  // Onboarding state
  const obSmoother = createKeypointSmoother();
  let obDraftName = '';
  let obDraftFace = null;
  let obDraftFaceThumb = '';
  let obDraftBody = null;
  let obStream = null;
  let obRafId = null;
  let obScanMode = null; // 'face' | 'body'
  let obFaceSubPhase = 'straight'; // 'straight' | 'turn1' | 'turn2' | 'angle'
  let obFaceBaseYaw = 0;
  let obFaceBaseDrop = 0;
  let obFaceBaseEyeDist = 0;
  let obFaceTurn1RawDir = 0;
  let obFaceTemplates = [];
  let obFaceStageStartMs = 0;
  let obFaceConsecutiveSkips = 0;
  let obFaceTargetProgress = 0;
  let obFaceDisplayProgress = 0;
  let obFaceGuideTone = 'info';
  let obFaceGuideArrow = null; // 'left' | 'right' | 'down' | null
  let obBodyStageStartMs = 0;
  let obBodyConsecutiveSkips = 0;
  let obBodyTargetProgress = 0;
  let obBodyDisplayProgress = 0;
  let obSamples = [];
  let obSessionId = 0;
  let obDetecting = false;

  // Dedicated fixed-size canvases for crisp biometric crops & torso histogram (zero resizing GC)
  const patchCanvas = document.createElement('canvas');
  patchCanvas.width = FACE_PATCH_SIZE;
  patchCanvas.height = FACE_PATCH_SIZE;
  const patchCtx = patchCanvas.getContext('2d', { willReadFrequently: true });

  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = 96;
  thumbCanvas.height = 96;
  const thumbCtx = thumbCanvas.getContext('2d');

  const histCanvas = document.createElement('canvas');
  histCanvas.width = 12;
  histCanvas.height = 12;
  const histCtx = histCanvas.getContext('2d', { willReadFrequently: true });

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

  function isValidFaceTemplate(tpl) {
    return Boolean(
      tpl &&
      Array.isArray(tpl.dogVec) && tpl.dogVec.length === FACE_DOG_DIM &&
      Array.isArray(tpl.hogVec) && tpl.hogVec.length === FACE_HOG_DIM &&
      Array.isArray(tpl.lbpVec) && tpl.lbpVec.length === FACE_LBP_DIM &&
      Array.isArray(tpl.lumaVec) && tpl.lumaVec.length === FACE_LUMA_DIM &&
      typeof tpl.noseDropRatio === 'number'
    );
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (
          p &&
          p.version === 3 &&
          typeof p.name === 'string' &&
          p.name.trim() &&
          p.face &&
          Array.isArray(p.face.templates) &&
          p.face.templates.length > 0 &&
          p.face.templates.every(isValidFaceTemplate) &&
          p.body
        ) {
          return p;
        }
      }
    } catch (_) {}
    return null;
  }

  function getOldProfileName() {
    for (const key of [OLD_PROFILE_KEY_V2, OLD_PROFILE_KEY_V1]) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const p = JSON.parse(raw);
          if (p && typeof p.name === 'string' && p.name.trim()) return p.name.trim();
        }
      } catch (_) {}
    }
    return '';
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

  function playStepChime() {
    playTone(622.25, 85, 0, 'sine', 0.11);
    playTone(783.99, 100, 65, 'sine', 0.11);
  }

  function playTickSound(isGo = false) {
    if (isGo) {
      playTone(880, 220, 0, 'triangle', 0.18);
    } else {
      playTone(520, 95, 0, 'sine', 0.13);
    }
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
        countdownTimer = setTimeout(step, 920);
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

          resetRepAnchor(false);
          agentBaseReps = liveSetReps;
          if (pushupAgent) pushupAgent.reset();
          phase = 'up';
          el.livePhase.textContent = 'UP';
          updateFullscreenHud();
          if (typeof MediaRecorder !== 'undefined' && !isRecording) {
            startAutoRecording();
          }
          setStatus(isRecording ? 'REC' : 'Live', isRecording ? 'recording' : 'complete');
          setPostureBanner('Go! Front or side pushups ready', 'ok');
        }, 520);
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

  // ---- Math & Vector Helpers ----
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

  function round4(v) {
    return Math.round(v * 10000) / 10000;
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
    const out = new Array(vec.length);
    for (let i = 0; i < vec.length; i += 1) {
      const c = vec[i] - mean;
      out[i] = c;
      normSq += c * c;
    }
    const norm = Math.sqrt(normSq);
    if (norm < 1e-6) return out.map(() => 0);
    for (let i = 0; i < out.length; i += 1) out[i] /= norm;
    return out;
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

  // Separable clamped box blur for fast illumination-invariant DoG filtering
  function boxBlurSep(src, out, w, h, r) {
    for (let y = 0; y < h; y += 1) {
      const row = y * w;
      for (let x = 0; x < w; x += 1) {
        const x0 = x - r > 0 ? x - r : 0;
        const x1 = x + r < w - 1 ? x + r : w - 1;
        let sum = 0;
        for (let ix = x0; ix <= x1; ix += 1) sum += src[row + ix];
        blurTmpBuf[row + x] = sum / (x1 - x0 + 1);
      }
    }
    for (let y = 0; y < h; y += 1) {
      const y0 = y - r > 0 ? y - r : 0;
      const y1 = y + r < h - 1 ? y + r : h - 1;
      const denom = y1 - y0 + 1;
      for (let x = 0; x < w; x += 1) {
        let sum = 0;
        for (let iy = y0; iy <= y1; iy += 1) sum += blurTmpBuf[iy * w + x];
        out[y * w + x] = sum / denom;
      }
    }
  }

  function computeLaplacianVariance(gray, w, h, mask) {
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (let y = 1; y < h - 1; y += 1) {
      const row = y * w;
      for (let x = 1; x < w - 1; x += 1) {
        const idx = row + x;
        if (!mask[idx]) continue;
        const lap = gray[idx - 1] + gray[idx + 1] + gray[idx - w] + gray[idx + w] - 4 * gray[idx];
        sum += lap;
        sumSq += lap * lap;
        count += 1;
      }
    }
    if (count < 16) return 0;
    const mean = sum / count;
    return (sumSq / count) - mean * mean;
  }

  // ---- Roll-Aligned Canonical 32x32 Face Biometrics (Shadow-Resistant & Forgiving) ----
  function extractFaceSample(videoEl, keypoints, opts = {}) {
    const allowTurnedYaw = Boolean(opts.allowTurnedYaw);
    const maxRollDeg = typeof opts.maxRollDeg === 'number' ? opts.maxRollDeg : 48;
    const blurMin = typeof opts.blurMin === 'number' ? opts.blurMin : FACE_BLUR_MIN_LIVE;
    const checkCenter = Boolean(opts.checkCenter);
    const generateThumb = Boolean(opts.generateThumb);

    if (!videoEl.videoWidth || !videoEl.videoHeight) {
      return { ok: false, reason: 'Waiting for camera…' };
    }

    const m = kpMap(keypoints);
    const nose = m.nose;
    const le = m.left_eye;
    const re = m.right_eye;

    if (!isValidKp(nose, 0.36) || !isValidKp(le, 0.36) || !isValidKp(re, 0.36)) {
      return { ok: false, reason: 'Keep your eyes & nose visible' };
    }

    // Order eyes left-to-right in raw image space so roll stays within [-90, +90] deg
    const imgLeft = le.x <= re.x ? le : re;
    const imgRight = le.x <= re.x ? re : le;
    const dxEye = imgRight.x - imgLeft.x;
    const dyEye = imgRight.y - imgLeft.y;
    const eyeDist = Math.hypot(dxEye, dyEye);

    const minEyeDist = videoEl.videoWidth * (checkCenter ? 0.056 : 0.048);
    if (eyeDist < minEyeDist) {
      return { ok: false, reason: 'Move a little closer to camera' };
    }
    if (eyeDist > videoEl.videoWidth * 0.42) {
      return { ok: false, reason: 'Move slightly back from camera' };
    }

    const roll = Math.atan2(dyEye, dxEye);
    const rollDeg = (Math.abs(roll) * 180) / Math.PI;
    if (rollDeg > maxRollDeg) {
      return { ok: false, reason: 'Straighten your head slightly' };
    }

    const midEyeX = (imgLeft.x + imgRight.x) * 0.5;
    const midEyeY = (imgLeft.y + imgRight.y) * 0.5;

    if (checkCenter) {
      if (
        midEyeX < videoEl.videoWidth * 0.14 ||
        midEyeX > videoEl.videoWidth * 0.86 ||
        midEyeY < videoEl.videoHeight * 0.12 ||
        midEyeY > videoEl.videoHeight * 0.80
      ) {
        return { ok: false, reason: 'Center your face inside the oval' };
      }
    }

    // Rotate nose into the canonical eye-axis frame so yaw/drop stay accurate even with head tilt
    const relNX = nose.x - midEyeX;
    const relNY = nose.y - midEyeY;
    const cosR = Math.cos(roll);
    const sinR = Math.sin(roll);
    const rotNoseX = cosR * relNX + sinR * relNY;
    const rotNoseY = -sinR * relNX + cosR * relNY;

    const signedYaw = rotNoseX / eyeDist;
    const noseDropRatio = rotNoseY / eyeDist;

    if (!allowTurnedYaw && Math.abs(signedYaw) > 0.36) {
      return { ok: false, reason: 'Look gently toward the camera' };
    }

    // Warp canonical roll-aligned 32x32 crop (eyes pinned to (9.5, 11.5) & (22.5, 11.5))
    const scale = 13.0 / eyeDist;
    patchCtx.setTransform(1, 0, 0, 1, 0, 0);
    patchCtx.imageSmoothingEnabled = true;
    try { patchCtx.imageSmoothingQuality = 'high'; } catch (_) {}
    patchCtx.fillStyle = '#808080';
    patchCtx.fillRect(0, 0, FACE_PATCH_SIZE, FACE_PATCH_SIZE);
    patchCtx.translate(16.0, 11.5);
    patchCtx.scale(scale, scale);
    patchCtx.rotate(-roll);
    patchCtx.translate(-midEyeX, -midEyeY);
    patchCtx.drawImage(videoEl, 0, 0);
    patchCtx.setTransform(1, 0, 0, 1, 0, 0);

    const px = patchCtx.getImageData(0, 0, FACE_PATCH_SIZE, FACE_PATCH_SIZE).data;
    const N = FACE_PATCH_SIZE * FACE_PATCH_SIZE;
    const gray = new Float32Array(N);
    const gammaGray = new Float32Array(N);

    let sum = 0;
    let sumSq = 0;
    let leftSum = 0;
    let rightSum = 0;
    let maskCount = 0;
    let halfCount = 0;

    for (let y = 0; y < FACE_PATCH_SIZE; y += 1) {
      const row = y * FACE_PATCH_SIZE;
      for (let x = 0; x < FACE_PATCH_SIZE; x += 1) {
        const idx = row + x;
        const p = idx * 4;
        const g = 0.299 * px[p] + 0.587 * px[p + 1] + 0.114 * px[p + 2];
        gray[idx] = g;
        const gg = Math.sqrt(Math.max(0, Math.min(1, g / 255))) * 255;
        gammaGray[idx] = gg;
        if (FACE_MASK_32[idx]) {
          sum += g;
          sumSq += g * g;
          maskCount += 1;
          if (x < 16) leftSum += gg;
          else rightSum += gg;
          if (x < 16) halfCount += 1;
        }
      }
    }

    const mean = sum / Math.max(1, maskCount);
    if (mean < FACE_LUMA_MIN) return { ok: false, reason: 'Too dark — add light on your face' };
    if (mean > FACE_LUMA_MAX) return { ok: false, reason: 'Too bright — turn slightly from glare' };

    const std = Math.sqrt(Math.max(0, sumSq / Math.max(1, maskCount) - mean * mean));
    if (std < FACE_CONTRAST_MIN) return { ok: false, reason: 'Low face contrast — adjust lighting' };

    const blurVar = computeLaplacianVariance(gray, FACE_PATCH_SIZE, FACE_PATCH_SIZE, FACE_MASK_32);
    if (blurVar < blurMin) return { ok: false, reason: 'Hold steady — image looks blurry' };

    let lightWarning = '';
    if (halfCount > 0 && Math.abs((leftSum / halfCount) - (rightSum / halfCount)) > 52) {
      lightWarning = 'Tip: facing softer light improves accuracy';
    }

    // Separable DoG normalization (handles side shadows, dim rooms & bright walls)
    const low = new Float32Array(N);
    boxBlurSep(gammaGray, low, FACE_PATCH_SIZE, FACE_PATCH_SIZE, 4);
    const dogRaw = new Float32Array(N);
    let dSum = 0;
    let dSq = 0;
    for (let i = 0; i < N; i += 1) {
      const d = gammaGray[i] - low[i];
      dogRaw[i] = d;
      if (FACE_MASK_32[i]) {
        dSum += d;
        dSq += d * d;
      }
    }
    const dMean = dSum / Math.max(1, maskCount);
    const dStd = Math.sqrt(Math.max(0, dSq / Math.max(1, maskCount) - dMean * dMean)) + 1e-6;
    const dogN = new Float32Array(N);
    for (let i = 0; i < N; i += 1) {
      dogN[i] = Math.max(-3.0, Math.min(3.0, dogRaw[i] / dStd));
    }

    // 1) Masked 16x16 downsampled DoG vector (134 dims)
    const dog16 = [];
    for (let by = 0; by < 16; by += 1) {
      for (let bx = 0; bx < 16; bx += 1) {
        if (!DOG_CELL_MASK[by * 16 + bx]) continue;
        const y0 = by * 2;
        const x0 = bx * 2;
        const v = (
          dogN[y0 * 32 + x0] +
          dogN[y0 * 32 + x0 + 1] +
          dogN[(y0 + 1) * 32 + x0] +
          dogN[(y0 + 1) * 32 + x0 + 1]
        ) * 0.25;
        dog16.push(v);
      }
    }
    const dogVec = normalizeZeroMean(dog16);

    // 2) Masked 12x12 coarse gamma luma vector (72 dims)
    const luma12 = [];
    for (let by = 0; by < 12; by += 1) {
      const y0 = Math.round((by * 32) / 12);
      const y1 = Math.round(((by + 1) * 32) / 12);
      for (let bx = 0; bx < 12; bx += 1) {
        if (!FACE_MASK_12[by * 12 + bx]) continue;
        const x0 = Math.round((bx * 32) / 12);
        const x1 = Math.round(((bx + 1) * 32) / 12);
        let s = 0;
        let c = 0;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            s += gammaGray[y * 32 + x];
            c += 1;
          }
        }
        luma12.push(s / Math.max(1, c));
      }
    }
    const lumaVec = normalizeZeroMean(luma12);

    // 3) Signed 4x4x8 orientation HOG on normalized DoG (128 dims)
    const hogRaw = new Array(FACE_HOG_DIM).fill(0);
    for (let cy = 0; cy < 4; cy += 1) {
      for (let cx = 0; cx < 4; cx += 1) {
        const cellOffset = (cy * 4 + cx) * 8;
        const bins = new Float32Array(8);
        for (let y = cy * 8; y < (cy + 1) * 8; y += 1) {
          for (let x = cx * 8; x < (cx + 1) * 8; x += 1) {
            if (x === 0 || x === 31 || y === 0 || y === 31) continue;
            const idx = y * 32 + x;
            if (!FACE_MASK_32[idx]) continue;
            const gx = dogN[idx + 1] - dogN[idx - 1];
            const gy = dogN[idx + 32] - dogN[idx - 32];
            const mag = Math.hypot(gx, gy);
            if (mag < 0.08) continue;
            const pos = ((Math.atan2(gy, gx) + Math.PI) / (2 * Math.PI)) * 8.0;
            const b0 = Math.floor(pos) & 7;
            const frac = pos - Math.floor(pos);
            bins[b0] += mag * (1 - frac);
            bins[(b0 + 1) & 7] += mag * frac;
          }
        }
        let cNormSq = 0;
        for (let b = 0; b < 8; b += 1) cNormSq += bins[b] * bins[b];
        const cNorm = Math.sqrt(cNormSq) + 1e-6;
        for (let b = 0; b < 8; b += 1) {
          hogRaw[cellOffset + b] = Math.sqrt(bins[b] / cNorm + 1e-6);
        }
      }
    }
    const hogVec = normalizeZeroMean(hogRaw);

    // 4) CS-LBP micro-texture on gently smoothed DoG (3x3 overlapping cells x 16 bins = 144 dims)
    const smDog = new Float32Array(N);
    boxBlurSep(dogN, smDog, FACE_PATCH_SIZE, FACE_PATCH_SIZE, 1);
    const lbpMap = new Uint8Array(N);
    for (let y = 2; y < 30; y += 1) {
      for (let x = 2; x < 30; x += 1) {
        let code = 0;
        if (smDog[(y + 2) * 32 + x] > smDog[(y - 2) * 32 + x] + 0.05) code |= 1;
        if (smDog[(y + 2) * 32 + (x + 2)] > smDog[(y - 2) * 32 + (x - 2)] + 0.05) code |= 2;
        if (smDog[y * 32 + (x + 2)] > smDog[y * 32 + (x - 2)] + 0.05) code |= 4;
        if (smDog[(y - 2) * 32 + (x + 2)] > smDog[(y + 2) * 32 + (x - 2)] + 0.05) code |= 8;
        lbpMap[y * 32 + x] = code;
      }
    }
    const cellBounds = [[2, 12], [10, 22], [20, 30]];
    const lbpVec = [];
    for (const [y0, y1] of cellBounds) {
      for (const [x0, x1] of cellBounds) {
        const bins = new Float32Array(16);
        let total = 0;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            const idx = y * 32 + x;
            if (!FACE_MASK_32[idx]) continue;
            bins[lbpMap[idx]] += 1;
            total += 1;
          }
        }
        const denom = (total + 1e-6) * 9.0;
        for (let b = 0; b < 16; b += 1) lbpVec.push(bins[b] / denom);
      }
    }

    let earToEyeRatio = null;
    if (isValidKp(m.left_ear, 0.30) && isValidKp(m.right_ear, 0.30)) {
      earToEyeRatio = dist(m.left_ear, m.right_ear) / eyeDist;
    }

    let thumb = '';
    if (generateThumb) {
      const thumbScale = 30.0 / eyeDist;
      thumbCtx.setTransform(1, 0, 0, 1, 0, 0);
      thumbCtx.fillStyle = '#0f172a';
      thumbCtx.fillRect(0, 0, 96, 96);
      thumbCtx.translate(48, 38);
      thumbCtx.scale(thumbScale, thumbScale);
      thumbCtx.rotate(-roll);
      thumbCtx.translate(-midEyeX, -midEyeY);
      thumbCtx.drawImage(videoEl, 0, 0);
      thumbCtx.setTransform(1, 0, 0, 1, 0, 0);
      thumb = thumbCanvas.toDataURL('image/jpeg', 0.68);
    }

    return {
      ok: true,
      lightWarning,
      sample: {
        dogVec,
        hogVec,
        lbpVec,
        lumaVec,
        noseDropRatio,
        earToEyeRatio,
        signedYaw,
        eyeDist,
        thumb
      }
    };
  }

  function buildFaceTemplate(samples, label) {
    const ears = samples.map((s) => s.earToEyeRatio).filter((v) => typeof v === 'number');
    return {
      label,
      dogVec: normalizeZeroMean(avgVectors(samples.map((s) => s.dogVec))).map(round4),
      hogVec: normalizeZeroMean(avgVectors(samples.map((s) => s.hogVec))).map(round4),
      lbpVec: avgVectors(samples.map((s) => s.lbpVec)).map(round4),
      lumaVec: normalizeZeroMean(avgVectors(samples.map((s) => s.lumaVec))).map(round4),
      noseDropRatio: round4(samples.reduce((a, b) => a + b.noseDropRatio, 0) / samples.length),
      earToEyeRatio: ears.length ? round4(ears.reduce((a, b) => a + b, 0) / ears.length) : null
    };
  }

  function compareFaceToTemplate(sample, tpl) {
    if (!sample || !tpl) return { total: 0, dogCorr: 0, hogCorr: 0, lbpInter: 0, lumaCorr: 0 };

    const dogCorr = dotProduct(sample.dogVec, tpl.dogVec);
    const hogCorr = dotProduct(sample.hogVec, tpl.hogVec);
    const lumaCorr = dotProduct(sample.lumaVec, tpl.lumaVec);
    let lbpInter = 0;
    const nLbp = Math.min(sample.lbpVec.length, tpl.lbpVec.length);
    for (let i = 0; i < nLbp; i += 1) {
      lbpInter += sample.lbpVec[i] < tpl.lbpVec[i] ? sample.lbpVec[i] : tpl.lbpVec[i];
    }

    const dogS = Math.max(0, Math.min(1, (dogCorr - 0.25) / 0.67));
    const hogS = Math.max(0, Math.min(1, (hogCorr - 0.30) / 0.62));
    const lbpS = Math.max(0, Math.min(1, (lbpInter - 0.32) / 0.55));
    const lumaS = Math.max(0, Math.min(1, (lumaCorr - 0.20) / 0.70));

    let geomS = Math.max(0, 1 - Math.abs(sample.noseDropRatio - tpl.noseDropRatio) / 0.52);
    if (sample.earToEyeRatio !== null && tpl.earToEyeRatio !== null) {
      const earS = Math.max(0, 1 - Math.abs(sample.earToEyeRatio - tpl.earToEyeRatio) / 0.88);
      geomS = geomS * 0.55 + earS * 0.45;
    }

    let total = dogS * 0.34 + hogS * 0.22 + lbpS * 0.16 + lumaS * 0.16 + geomS * 0.12;
    // Gentle structural guard so blank/mismatched textures can't pass via lighting alone
    if (dogCorr < 0.34 || hogCorr < 0.34 || lumaCorr < 0.22) {
      total *= 0.74;
    }

    return { total, dogCorr, hogCorr, lbpInter, lumaCorr };
  }

  function compareFaceToProfile(sample, savedFace) {
    if (!sample || !savedFace || !Array.isArray(savedFace.templates) || savedFace.templates.length === 0) {
      return { total: 0, dogCorr: 0, hogCorr: 0, lumaCorr: 0 };
    }
    const results = savedFace.templates.map((tpl) => compareFaceToTemplate(sample, tpl));
    results.sort((a, b) => b.total - a.total);
    const best = results[0];
    const blended = results.length >= 2
      ? Math.min(1, best.total * 0.88 + results[1].total * 0.12)
      : best.total;
    return {
      total: blended,
      rawBest: best.total,
      dogCorr: best.dogCorr,
      hogCorr: best.hogCorr,
      lumaCorr: best.lumaCorr
    };
  }

  function getFaceMatchThreshold(savedFace) {
    if (savedFace && typeof savedFace.selfMean === 'number' && savedFace.selfMean < 0.88) {
      return Math.max(FACE_MATCH_THRESHOLD_MIN, Math.min(FACE_MATCH_THRESHOLD, savedFace.selfMean - 0.24));
    }
    return FACE_MATCH_THRESHOLD;
  }

  // ---- Lighting-Tolerant Torso Histogram (Normalized R/G Chroma + Coarse Luma) ----
  function extractTorsoHistogram(videoEl, keypoints) {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return null;
    const m = kpMap(keypoints);
    const ls = m.left_shoulder, rs = m.right_shoulder, lh = m.left_hip, rh = m.right_hip;
    if (!isValidKp(ls, 0.28) || !isValidKp(rs, 0.28) || !isValidKp(lh, 0.28) || !isValidKp(rh, 0.28)) return null;
    const minX = Math.min(ls.x, rs.x, lh.x, rh.x);
    const maxX = Math.max(ls.x, rs.x, lh.x, rh.x);
    const minY = Math.min(ls.y, rs.y, lh.y, rh.y);
    const maxY = Math.max(ls.y, rs.y, lh.y, rh.y);
    const w = maxX - minX, h = maxY - minY;
    if (w < 16 || h < 16) return null;

    const sx = Math.max(0, Math.round(minX + w * 0.20));
    const sy = Math.max(0, Math.round(minY + h * 0.15));
    const sw = Math.min(videoEl.videoWidth - sx, Math.max(8, Math.round(w * 0.60)));
    const sh = Math.min(videoEl.videoHeight - sy, Math.max(8, Math.round(h * 0.70)));

    histCtx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, 12, 12);
    const px = histCtx.getImageData(0, 0, 12, 12).data;
    const bins = new Array(24).fill(0);
    const total = px.length / 4;

    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      const chromaSum = r + g + b + 1;
      const rn = r / chromaSum;
      const gn = g / chromaSum;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 256;
      bins[Math.min(7, Math.floor(rn * 8))] += 1;
      bins[8 + Math.min(7, Math.floor(gn * 8))] += 1;
      bins[16 + Math.min(7, Math.floor(lum * 8))] += 1;
    }
    return bins.map((c) => c / total);
  }

  function histogramSimilarity(h1, h2) {
    if (!h1 || !h2) return 1;
    let inter = 0;
    for (let i = 0; i < h1.length; i += 1) inter += Math.min(h1[i], h2[i]);
    return inter / 3;
  }

  // ---- Upgraded View-Aware Body Proportions ----
  function extractBodySample(keypoints, allowUpperFallback = false) {
    const m = kpMap(keypoints);
    const coreReq = ['left_shoulder', 'right_shoulder', 'left_hip', 'right_hip'];
    if (!coreReq.every((n) => isValidKp(m[n], 0.28))) {
      return { ok: false, reason: 'Step back to show shoulders & hips' };
    }

    const shoulderW = dist(m.left_shoulder, m.right_shoulder);
    const hipW = dist(m.left_hip, m.right_hip);
    const midS = { x: (m.left_shoulder.x + m.right_shoulder.x) / 2, y: (m.left_shoulder.y + m.right_shoulder.y) / 2 };
    const midH = { x: (m.left_hip.x + m.right_hip.x) / 2, y: (m.left_hip.y + m.right_hip.y) / 2 };
    const torsoLen = dist(midS, midH);

    if (torsoLen < 22 || shoulderW < 14) {
      return { ok: false, reason: 'Move back slightly' };
    }

    const hasKnees = isValidKp(m.left_knee, 0.26) && isValidKp(m.right_knee, 0.26);
    if (!hasKnees && !allowUpperFallback) {
      return { ok: false, reason: 'Show shoulders, hips & knees' };
    }

    const ratios = {
      fullBody: hasKnees,
      shoulderToTorso: shoulderW / torsoLen,
      hipToShoulder: shoulderW > 12 ? hipW / shoulderW : null,
      torsoToThigh: null,
      upperToForearm: null,
      armToTorso: null,
      thighToShin: null
    };

    if (hasKnees) {
      const midK = { x: (m.left_knee.x + m.right_knee.x) / 2, y: (m.left_knee.y + m.right_knee.y) / 2 };
      const thighLen = dist(midH, midK);
      if (thighLen >= 18) {
        ratios.torsoToThigh = torsoLen / thighLen;
        if (isValidKp(m.left_ankle, 0.26) && isValidKp(m.right_ankle, 0.26)) {
          const midA = { x: (m.left_ankle.x + m.right_ankle.x) / 2, y: (m.left_ankle.y + m.right_ankle.y) / 2 };
          const shinLen = dist(midK, midA);
          if (shinLen > 14) ratios.thighToShin = thighLen / shinLen;
        }
      }
    }

    // Average both arms when visible for rock-steady upper/forearm and arm/torso ratios
    const upperToForeVals = [];
    const armToTorsoVals = [];
    const armPairs = [
      [m.left_shoulder, m.left_elbow, m.left_wrist],
      [m.right_shoulder, m.right_elbow, m.right_wrist]
    ];
    for (const [s, e, w] of armPairs) {
      if (isValidKp(s, 0.30) && isValidKp(e, 0.30) && isValidKp(w, 0.30)) {
        const u = dist(s, e);
        const f = dist(e, w);
        if (u > 10 && f > 10) {
          upperToForeVals.push(u / f);
          armToTorsoVals.push((u + f) / torsoLen);
        }
      }
    }

    if (upperToForeVals.length === 0 && !hasKnees) {
      return { ok: false, reason: 'Show your knees or full arms' };
    }

    if (upperToForeVals.length > 0) {
      ratios.upperToForearm = upperToForeVals.reduce((a, b) => a + b, 0) / upperToForeVals.length;
      ratios.armToTorso = armToTorsoVals.reduce((a, b) => a + b, 0) / armToTorsoVals.length;
    }

    return { ok: true, sample: ratios };
  }

  function checkLiveBodyConsistency(keypoints, postureMode) {
    if (!profile || !profile.body) return true;
    const m = kpMap(keypoints);
    let checks = 0;
    let passed = 0;

    const best = pickBestArm(keypoints);
    if (best && profile.body.upperToForearm) {
      const upper = dist(best.points[0], best.points[1]);
      const fore = dist(best.points[1], best.points[2]);
      const angle = computeAngle(best.points[0], best.points[1], best.points[2]);
      if (fore > 12 && upper > 12) {
        if (postureMode === 'side') {
          const err = Math.abs((upper / fore) - profile.body.upperToForearm) / profile.body.upperToForearm;
          checks += 1;
          if (err <= 0.62) passed += 1;

          // Sagittal arm-to-torso ratio when hip is clearly visible
          const hip = best.side === 'L' ? m.left_hip : m.right_hip;
          if (profile.body.armToTorso && isValidKp(hip, 0.35)) {
            const torsoLen = dist(best.points[0], hip);
            if (torsoLen > 18) {
              const tErr = Math.abs(((upper + fore) / torsoLen) - profile.body.armToTorso) / profile.body.armToTorso;
              checks += 1;
              if (tErr <= 0.58) passed += 1;
            }
          }
        } else if (phase === 'up' && angle >= 128) {
          // Front view foreshortens sharply when bent, so check generously only near top
          const err = Math.abs((upper / fore) - profile.body.upperToForearm) / profile.body.upperToForearm;
          checks += 1;
          if (err <= 0.72) passed += 1;
        }
      }
    }

    // Front-view shoulder-to-hip ratio (forgiving tolerance)
    if (
      postureMode === 'front' &&
      profile.body.hipToShoulder &&
      isValidKp(m.left_shoulder, 0.35) && isValidKp(m.right_shoulder, 0.35) &&
      isValidKp(m.left_hip, 0.35) && isValidKp(m.right_hip, 0.35)
    ) {
      const sW = dist(m.left_shoulder, m.right_shoulder);
      const hW = dist(m.left_hip, m.right_hip);
      if (sW > 20 && hW > 12) {
        const err = Math.abs((hW / sW) - profile.body.hipToShoulder) / profile.body.hipToShoulder;
        checks += 1;
        if (err <= 0.55) passed += 1;
      }
    }

    // Check thigh-to-shin on whichever side has the clearest joints
    if (profile.body.thighToShin) {
      const legSides = [
        [m.left_hip, m.left_knee, m.left_ankle],
        [m.right_hip, m.right_knee, m.right_ankle]
      ].filter((tri) => tri.every((kp) => isValidKp(kp, 0.36)));
      if (legSides.length > 0) {
        legSides.sort((a, b) => (b[0].score + b[1].score + b[2].score) - (a[0].score + a[1].score + a[2].score));
        const [h, k, a] = legSides[0];
        const thigh = dist(h, k);
        const shin = dist(k, a);
        if (thigh > 12 && shin > 12) {
          const err = Math.abs((thigh / shin) - profile.body.thighToShin) / profile.body.thighToShin;
          checks += 1;
          if (err <= 0.55) passed += 1;
        }
      }
    }

    let liveHist = null;
    if (sessionTorsoHist) {
      liveHist = extractTorsoHistogram(el.video, keypoints);
      if (liveHist) {
        checks += 1;
        if (histogramSimilarity(sessionTorsoHist, liveHist) >= 0.36) passed += 1;
      }
    }

    if (checks === 0) return true;
    const ok = passed >= Math.ceil(checks * 0.5);

    // Gently adapt torso histogram on confident matches to stay smooth through gradual lighting drift
    if (ok && passed === checks && sessionTorsoHist && liveHist) {
      for (let i = 0; i < sessionTorsoHist.length; i += 1) {
        sessionTorsoHist[i] = sessionTorsoHist[i] * 0.96 + liveHist[i] * 0.04;
      }
    }
    return ok;
  }

  // ---- Smooth Face Guide Oval & Progress Arc Overlay ----
  function drawFaceGuide(targetCtx, width, height, opts = {}) {
    const progress = Math.max(0, Math.min(1, opts.progress || 0));
    const tone = opts.tone || 'info'; // 'info' | 'ok' | 'warn'
    const arrow = opts.arrow || null; // 'left' | 'right' | 'down' | null

    const cx = width * 0.5;
    const cy = height * 0.45;
    const rx = Math.min(width, height) * 0.25;
    const ry = Math.min(width, height) * 0.33;

    const accent = tone === 'ok'
      ? '#22c55e'
      : tone === 'warn'
        ? '#f59e0b'
        : '#38bdf8';

    targetCtx.save();

    // Base soft oval ring
    targetCtx.beginPath();
    targetCtx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    targetCtx.lineWidth = Math.max(3, width * 0.006);
    targetCtx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    targetCtx.stroke();

    // Animated progress arc around the oval
    if (progress > 0.01) {
      targetCtx.beginPath();
      targetCtx.ellipse(cx, cy, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
      targetCtx.lineWidth = Math.max(5, width * 0.011);
      targetCtx.lineCap = 'round';
      targetCtx.strokeStyle = accent;
      targetCtx.shadowColor = accent;
      targetCtx.shadowBlur = 10;
      targetCtx.stroke();
      targetCtx.shadowBlur = 0;
    }

    // Subtle mirror-accurate directional arrow hint
    if (arrow) {
      const symbol = arrow === 'left' ? '←' : arrow === 'right' ? '→' : '↓';
      const ax = arrow === 'left' ? cx - rx - Math.min(34, width * 0.07)
        : arrow === 'right' ? cx + rx + Math.min(34, width * 0.07)
          : cx;
      const ay = arrow === 'down' ? cy + ry + Math.min(28, height * 0.06) : cy;
      targetCtx.fillStyle = accent;
      targetCtx.font = `800 ${Math.round(Math.min(width, height) * 0.11)}px -apple-system, sans-serif`;
      targetCtx.textAlign = 'center';
      targetCtx.textBaseline = 'middle';
      targetCtx.fillText(symbol, ax, ay);
    }

    targetCtx.restore();
  }

  function drawBottomProgressBar(targetCtx, width, height, progress, color = '#22c55e') {
    const p = Math.max(0, Math.min(1, progress));
    if (p <= 0.005) return;
    const barW = Math.min(width * 0.68, 320);
    const barH = 8;
    const x = (width - barW) / 2;
    const y = height - 24;
    targetCtx.save();
    targetCtx.fillStyle = 'rgba(15, 23, 42, 0.68)';
    roundRect(targetCtx, x, y, barW, barH, 4);
    targetCtx.fill();
    targetCtx.fillStyle = color;
    roundRect(targetCtx, x, y, Math.max(8, barW * p), barH, 4);
    targetCtx.fill();
    targetCtx.restore();
  }

  // ---- Leg-Independent Pushup Posture Validator (Front View & Side View) ----
  // Evaluates shoulders/hips only — never depends on knees or ankles being visible or straight.
  function checkPushupPosture(keypoints) {
    const m = kpMap(keypoints);
    const hasLS = isValidKp(m.left_shoulder, MIN_CONF);
    const hasRS = isValidKp(m.right_shoulder, MIN_CONF);
    const hasLH = isValidKp(m.left_hip, 0.30);
    const hasRH = isValidKp(m.right_hip, 0.30);

    if (!hasLS && !hasRS) {
      return { ok: false, reason: 'Keep your shoulders in view' };
    }

    const midS = hasLS && hasRS
      ? { x: (m.left_shoulder.x + m.right_shoulder.x) / 2, y: (m.left_shoulder.y + m.right_shoulder.y) / 2 }
      : (hasLS ? m.left_shoulder : m.right_shoulder);
    const shoulderW = hasLS && hasRS ? dist(m.left_shoulder, m.right_shoulder) : null;

    // Evaluate torso orientation from shoulders & hips only (no knee/ankle requirement)
    if (hasLH || hasRH) {
      const midH = hasLH && hasRH
        ? { x: (m.left_hip.x + m.right_hip.x) / 2, y: (m.left_hip.y + m.right_hip.y) / 2 }
        : (hasLH ? m.left_hip : m.right_hip);
      const torsoAngle = (Math.atan2(Math.abs(midH.y - midS.y), Math.abs(midH.x - midS.x)) * 180) / Math.PI;
      if (torsoAngle <= MAX_SIDE_TORSO_ANGLE_DEG) {
        return { ok: true, mode: 'side', midS, shoulderW };
      }

      // Guard against upright standing when facing the camera with hips clearly below shoulders
      if (
        hasLS && hasRS && shoulderW > 18 &&
        ((hasLH && hasRH) || isValidKp(hasLH ? m.left_hip : m.right_hip, 0.38))
      ) {
        const hipBelowShoulderY = midH.y - midS.y;
        if (hipBelowShoulderY > shoulderW * MAX_FRONT_STANDING_RATIO) {
          return { ok: false, reason: 'Get in pushup position (standing ignored)' };
        }
      }
    }

    // Front view (completely independent of hips, knees, and ankles)
    if (hasLS && hasRS) {
      return { ok: true, mode: 'front', midS, shoulderW };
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

  function getStableWristY(keypoints, fallbackWrist, useFast = false) {
    const m = kpMap(keypoints);
    const getY = (kp) => (useFast && typeof kp.fy === 'number' ? kp.fy : kp.y);
    const lw = isValidKp(m.left_wrist, MIN_CONF) ? getY(m.left_wrist) : null;
    const rw = isValidKp(m.right_wrist, MIN_CONF) ? getY(m.right_wrist) : null;
    if (lw !== null && rw !== null) return (lw + rw) / 2;
    if (lw !== null) return lw;
    if (rw !== null) return rw;
    return fallbackWrist ? getY(fallbackWrist) : null;
  }

  // Preserves upShoulderY / upWristY / upGap between consecutive reps so fast
  // back-to-back pushups don't re-anchor mid-descent. Pass false for a hard reset.
  function resetRepAnchor(preserveBaseline = false) {
    if (!preserveBaseline) {
      upShoulderY = null;
      upWristY = null;
      upGap = null;
      topRestFrames = 0;
    }
    maxShoulderDropInRep = 0;
    maxWristDriftInRep = 0;
    minGapInRep = null;
  }

  function handlePostureLost(reason) {
    postureGraceCount += 1;
    // Soft decay instead of harsh frame-1 reset
    if (postureGraceCount < POSTURE_GRACE_FRAMES) {
      candidateFrames = Math.max(0, candidateFrames - 1);
      return;
    }
    candidateFrames = 0;
    if (phase === 'down') {
      phase = 'up';
      el.livePhase.textContent = 'UP';
      updateFullscreenHud();
    }
    resetRepAnchor(false);
    setPostureBanner(reason, '');
  }

  function processMainFrame(keypoints, sessionToken, rawKeypoints = null) {
    if (goalStopTriggered || !isRunning || sessionToken !== cameraSessionId) return;

    // Phase A: Smooth Forgiving Multi-Template Face Verification
    if (!sessionVerified) {
      const sampleRes = extractFaceSample(el.video, keypoints, {
        allowTurnedYaw: false,
        maxRollDeg: 48,
        blurMin: FACE_BLUR_MIN_LIVE,
        checkCenter: false,
        generateThumb: false
      });

      if (!sampleRes.ok) {
        if (!verifyMissingSince) verifyMissingSince = performance.now();
        if (performance.now() - verifyMissingSince > FACE_MISSING_RESET_MS) {
          verifyWindow = [];
          verifyStrongStreak = 0;
          verifyTargetProgress = 0;
        }
        verifyTone = 'info';
        setPostureBanner(`Face Check: ${sampleRes.reason}`, '');
        return;
      }

      verifyMissingSince = 0;
      const match = compareFaceToProfile(sampleRes.sample, profile.face);
      const threshold = getFaceMatchThreshold(profile.face);
      smoothedFaceScore = smoothedFaceScore === 0
        ? match.total
        : smoothedFaceScore * 0.60 + match.total * 0.40;
      const pct = Math.round(smoothedFaceScore * 100);
      const passed = match.total >= threshold;
      const strong = match.total >= threshold + FACE_STRONG_BONUS;

      verifyWindow.push(passed);
      if (verifyWindow.length > FACE_WINDOW_SIZE) verifyWindow.shift();
      const passCount = verifyWindow.filter(Boolean).length;
      verifyStrongStreak = strong ? verifyStrongStreak + 1 : 0;

      verifyTargetProgress = Math.max(
        passCount / FACE_WINDOW_PASSES,
        verifyStrongStreak / FACE_STRONG_CONSECUTIVE
      );
      verifyTargetProgress = Math.min(1, verifyTargetProgress);

      if (passCount >= FACE_WINDOW_PASSES || verifyStrongStreak >= FACE_STRONG_CONSECUTIVE) {
        sessionVerified = true;
        verifyTargetProgress = 1;
        verifyTone = 'ok';
        sessionTorsoHist = extractTorsoHistogram(el.video, keypoints);
        bodyMismatchFrames = 0;
        bodyMismatchActive = false;
        playVerifiedSound();
        startCountdownAndUnlock(sessionToken);
      } else if (passed) {
        verifyTone = 'ok';
        setStatus('Verifying…', 'warning');
        setPostureBanner(`Verifying ${profile.name}… ${pct}%${sampleRes.lightWarning ? ' · ' + sampleRes.lightWarning : ''}`, 'ok');
      } else {
        verifyTone = passCount > 0 ? 'info' : 'warn';
        setStatus('Face Check', 'warning');
        setPostureBanner(
          passCount > 0
            ? `Hold steady to confirm ${profile.name} (${pct}%)`
            : `Not matching ${profile.name} (${pct}%) — face camera evenly`,
          passCount > 0 ? '' : 'danger'
        );
      }
      return;
    }

    // Phase B: Hold during the 3-2-1 countdown (counting unlocks only after!)
    if (!countdownDone || countdownActive) {
      return;
    }

    // Phase C: Posture check first so body consistency knows front vs side mode
    const posture = checkPushupPosture(keypoints);
    if (!posture.ok) {
      handlePostureLost(posture.reason);
      return;
    }

    // Phase D: View-aware, lighting-tolerant body consistency (gentle debouncing)
    if (!checkLiveBodyConsistency(keypoints, posture.mode)) {
      bodyMismatchFrames += 1;
      if (bodyMismatchFrames >= BODY_MISMATCH_LIMIT) {
        bodyMismatchActive = true;
        candidateFrames = 0;
        setPostureBanner('Different person detected — counting paused', 'danger');
        return;
      }
    } else {
      bodyMismatchFrames = Math.max(0, bodyMismatchFrames - 2);
      if (bodyMismatchActive && bodyMismatchFrames === 0) bodyMismatchActive = false;
      if (!sessionTorsoHist) sessionTorsoHist = extractTorsoHistogram(el.video, keypoints);
    }
    if (bodyMismatchActive) return;

    if (pushupAgentReady && pushupAgent) {
      postureGraceCount = 0;
      currentPostureMode = posture.mode;

      const sourceKps = rawKeypoints && rawKeypoints.length > 0 ? rawKeypoints : keypoints;
      const res = pushupAgent.update(normalizeKeypoints(sourceKps, el.video), performance.now() / 1000);

      const agentState = res && res.state === 'down' ? 'down' : 'up';
      const agentPct = res && typeof res.phase === 'number' ? Math.round(res.phase * 100) : null;
      phase = agentState;
      el.livePhase.textContent = agentState === 'down' ? 'DOWN' : 'UP';
      setPostureBanner(
        `${posture.mode === 'front' ? 'Front' : 'Side'} · AI Agent${agentPct !== null ? ` (${agentPct}%)` : ''}`,
        'ok'
      );

      const nextReps = agentBaseReps + (Number(res && res.count) || 0);
      if (nextReps > liveSetReps) {
        const goal = getActiveGoalState();
        const prevTotal = goal.done + liveSetReps;
        liveSetReps = nextReps;
        const newTotal = goal.done + liveSetReps;
        const crossedGoal = prevTotal < goal.target && newTotal >= goal.target;

        lastRepTime = performance.now();
        lastRepFlashUntil = lastRepTime + 450;
        el.liveSetReps.textContent = String(liveSetReps);
        updateLiveLeftReadout();
        updateFullscreenHud();

        triggerBigRepFlash(liveSetReps);
        playRepSound(crossedGoal);

        if (crossedGoal) {
          triggerGoalAutoStop(sessionToken);
        }
      } else {
        updateFullscreenHud();
      }
      return;
    }

    const best = pickBestArm(keypoints);
    if (!best) {
      handlePostureLost('Keep hands & elbows in frame');
      return;
    }

    const modeChanged = posture.mode !== currentPostureMode;
    postureGraceCount = 0;
    currentPostureMode = posture.mode;

    const kpDict = kpMap(keypoints);
    const [shoulder, elbow, wrist] = best.points;
    const fShoulder = fastPt(shoulder);
    const fElbow = fastPt(elbow);
    const fWrist = fastPt(wrist);

    const armLen = Math.max(10, dist(fShoulder, fElbow) + dist(fElbow, fWrist));
    const scale = posture.mode === 'front' ? Math.max(armLen * 0.85, posture.shoulderW || 40) : armLen;

    const fLS = isValidKp(kpDict.left_shoulder, MIN_CONF) ? fastPt(kpDict.left_shoulder) : null;
    const fRS = isValidKp(kpDict.right_shoulder, MIN_CONF) ? fastPt(kpDict.right_shoulder) : null;
    const trackedShoulderY = posture.mode === 'front'
      ? (fLS && fRS ? (fLS.y + fRS.y) * 0.5 : posture.midS.y)
      : fShoulder.y;
    const trackedWristY = posture.mode === 'front'
      ? getStableWristY(keypoints, wrist, true)
      : fWrist.y;

    // Reject hands clearly raised high in the air
    if (trackedWristY < trackedShoulderY - scale * 0.36) {
      handlePostureLost('Keep your hands planted down');
      return;
    }

    setPostureBanner(posture.mode === 'front' ? 'Front view locked' : 'Side view locked', 'ok');

    // In front view, blend both arms when both are confident for steadier fast tracking
    let rawAngle = computeAngle(fShoulder, fElbow, fWrist);
    if (posture.mode === 'front') {
      const lArm = [kpDict.left_shoulder, kpDict.left_elbow, kpDict.left_wrist];
      const rArm = [kpDict.right_shoulder, kpDict.right_elbow, kpDict.right_wrist];
      if (lArm.every((k) => isValidKp(k, MIN_CONF)) && rArm.every((k) => isValidKp(k, MIN_CONF))) {
        rawAngle = (
          computeAngle(fastPt(lArm[0]), fastPt(lArm[1]), fastPt(lArm[2])) +
          computeAngle(fastPt(rArm[0]), fastPt(rArm[1]), fastPt(rArm[2]))
        ) * 0.5;
      }
    }

    if (modeChanged) {
      activeArmSide = best.side;
      candidateFrames = 0;
      smoothedAngle = rawAngle;
      resetRepAnchor(false);
    } else if (activeArmSide !== best.side) {
      activeArmSide = best.side;
      candidateFrames = 0;
      smoothedAngle = rawAngle;
      // Preserve baseline across momentary dominant-arm switches within the same view
      resetRepAnchor(true);
    } else {
      const angleDelta = Math.abs(rawAngle - smoothedAngle);
      const angleAlpha = angleDelta > 12 ? ANGLE_SMOOTH_FAST : angleDelta > 5 ? ANGLE_SMOOTH_MID : ANGLE_SMOOTH_SLOW;
      smoothedAngle += (rawAngle - smoothedAngle) * angleAlpha;
    }

    const downAngleLimit = posture.mode === 'front' ? FRONT_DOWN_ANGLE : SIDE_DOWN_ANGLE;
    const upAngleLimit = posture.mode === 'front' ? FRONT_UP_ANGLE : SIDE_UP_ANGLE;
    const gap = trackedWristY - trackedShoulderY;

    if (phase === 'up') {
      if (upShoulderY === null) {
        upShoulderY = trackedShoulderY;
      } else if (trackedShoulderY < upShoulderY) {
        // Track higher top lockout promptly while clamping single-frame upward spikes
        upShoulderY = Math.max(trackedShoulderY, upShoulderY - scale * 0.25);
        topRestFrames = 0;
      }
      if (upWristY === null) upWristY = trackedWristY;
      else upWristY = upWristY * 0.82 + trackedWristY * 0.18;
      if (upGap === null) {
        upGap = gap;
      } else if (gap > upGap) {
        upGap = Math.min(gap, upGap + scale * 0.25);
      }

      // Gently re-center baseline only while clearly resting extended at the top
      const isRestingAtTop = rawAngle >= upAngleLimit + 4 && upGap !== null && upGap > 0 && gap >= upGap * 0.92;
      if (isRestingAtTop && Math.abs(trackedShoulderY - upShoulderY) < scale * 0.16) {
        topRestFrames += 1;
        if (topRestFrames >= TOP_BASELINE_DRIFT_FRAMES) {
          upShoulderY += (trackedShoulderY - upShoulderY) * 0.08;
          upGap += (gap - upGap) * 0.08;
        }
      } else {
        topRestFrames = 0;
      }

      const dropSoFar = trackedShoulderY - upShoulderY;
      const validPositiveGap = upGap !== null && upGap > scale * 0.14;
      const compressedFront = posture.mode === 'front'
        && validPositiveGap
        && gap <= upGap * FRONT_GAP_DOWN_RATIO
        && dropSoFar >= Math.max(5, scale * 0.06);
      const bentElbow = smoothedAngle <= downAngleLimit
        && (posture.mode === 'side' || dropSoFar >= Math.max(4, scale * 0.04));
      const fastDrop = validPositiveGap
        && gap <= upGap * 0.72
        && dropSoFar >= Math.max(8, scale * (posture.mode === 'front' ? FRONT_SHOULDER_DROP_FACTOR : SIDE_SHOULDER_DROP_FACTOR))
        && rawAngle <= downAngleLimit + 10;

      if (bentElbow || compressedFront || fastDrop) {
        const strongDown = smoothedAngle <= downAngleLimit - FAST_DOWN_ANGLE_MARGIN
          || (validPositiveGap && gap <= upGap * 0.64 && dropSoFar >= Math.max(6, scale * 0.08));
        const neededFrames = strongDown ? 1 : HOLD_FRAMES;
        candidateFrames += 1;
        if (candidateFrames >= neededFrames) {
          phase = 'down';
          candidateFrames = 0;
          topRestFrames = 0;
          maxShoulderDropInRep = Math.max(0, dropSoFar);
          maxWristDriftInRep = Math.abs(trackedWristY - upWristY);
          minGapInRep = gap;
          el.livePhase.textContent = 'DOWN';
          updateFullscreenHud();
        }
      } else {
        candidateFrames = Math.max(0, candidateFrames - 1);
      }
    } else if (phase === 'down') {
      const dropSoFar = upShoulderY !== null ? trackedShoulderY - upShoulderY : 0;
      maxShoulderDropInRep = Math.max(maxShoulderDropInRep, dropSoFar);
      if (upWristY !== null) {
        maxWristDriftInRep = Math.max(maxWristDriftInRep, Math.abs(trackedWristY - upWristY));
      }
      minGapInRep = minGapInRep === null ? gap : Math.min(minGapInRep, gap);

      const now = performance.now();
      const validPositiveGap = upGap !== null && upGap > scale * 0.14;
      const shoulderRoseBack = upShoulderY === null
        || trackedShoulderY <= upShoulderY + Math.max(maxShoulderDropInRep * 0.58, 6);
      const extendedBack = smoothedAngle >= upAngleLimit
        || (posture.mode === 'front' && validPositiveGap && gap >= upGap * FRONT_GAP_UP_RATIO && shoulderRoseBack);

      if (extendedBack && shoulderRoseBack && now - lastRepTime >= MIN_REP_INTERVAL_MS) {
        const strongUp = smoothedAngle >= upAngleLimit + FAST_UP_ANGLE_MARGIN
          || (posture.mode === 'front' && validPositiveGap && gap >= upGap * 0.88);
        const neededFrames = strongUp ? 1 : HOLD_FRAMES;
        candidateFrames += 1;
        if (candidateFrames >= neededFrames) {
          const minDropRequired = Math.max(
            7,
            scale * (posture.mode === 'front' ? FRONT_SHOULDER_DROP_FACTOR : SIDE_SHOULDER_DROP_FACTOR)
          );
          const wristPlantedOk = maxWristDriftInRep <= Math.max(maxShoulderDropInRep * 0.95, scale * 0.30);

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
            el.livePhase.textContent = 'UP';
            updateLiveLeftReadout();
            updateFullscreenHud();

            triggerBigRepFlash(liveSetReps);
            playRepSound(crossedGoal);

            if (crossedGoal) {
              triggerGoalAutoStop(sessionToken);
            }
          } else {
            el.livePhase.textContent = 'UP';
            updateFullscreenHud();
            if (!wristPlantedOk) {
              setPostureBanner('Keep hands planted on the floor', '');
            } else if (maxShoulderDropInRep >= minDropRequired * 0.55) {
              setPostureBanner('Go a little lower next rep', '');
            } else {
              setPostureBanner('Drop chest deeper to count rep', '');
            }
          }
          // Preserve baseline across consecutive reps so fast Rep 2+ never loses its anchor
          resetRepAnchor(true);
        }
      } else {
        candidateFrames = Math.max(0, candidateFrames - 1);
      }
    }
  }

  // ---- Auto-Stop on Daily / Test Goal ----
  function triggerGoalAutoStop(sessionToken) {
    if (goalStopTriggered) return;
    goalStopTriggered = true;

    el.livePhase.textContent = 'DONE';
    updateFullscreenHud();
    setStatus('Goal hit!', 'complete');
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
  // Filtered skeleton overlay: upper body/arms/hips only during live pushups (no face dots or noisy leg flicker).
  // Pass opts.showLegs = true during body enrollment to display high-confidence leg joints as well.
  function drawSkeletonOn(targetCtx, width, height, keypoints, mirrorFlag, strokeOverride = null, opts = {}) {
    const m = kpMap(keypoints);
    const sx = (x) => (mirrorFlag ? width - x : x);
    const minConf = typeof opts.minConf === 'number' ? opts.minConf : SKELETON_MIN_CONF;
    const showLegs = Boolean(opts.showLegs);
    const legMinConf = Math.max(minConf, SKELETON_LEG_MIN_CONF);
    const pad = Math.max(12, width * 0.03);
    const maxEdgeLen = Math.hypot(width, height) * 0.72;

    const inBounds = (kp) => kp.x >= -pad && kp.x <= width + pad && kp.y >= -pad && kp.y <= height + pad;

    const strokeColor = strokeOverride || (goalStopTriggered || performance.now() < lastRepFlashUntil
      ? 'rgba(56, 189, 248, 0.92)'
      : phase === 'down'
        ? 'rgba(245, 158, 11, 0.80)'
        : 'rgba(56, 189, 248, 0.65)');

    targetCtx.lineWidth = Math.max(2.5, width * 0.006);
    targetCtx.strokeStyle = strokeColor;
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';

    const drawEdges = (edges, confLimit) => {
      for (const [aName, bName] of edges) {
        const a = m[aName];
        const b = m[bName];
        if (!isValidKp(a, confLimit) || !isValidKp(b, confLimit)) continue;
        if (!inBounds(a) || !inBounds(b)) continue;
        if (dist(a, b) > maxEdgeLen) continue;
        targetCtx.beginPath();
        targetCtx.moveTo(sx(a.x), a.y);
        targetCtx.lineTo(sx(b.x), b.y);
        targetCtx.stroke();
      }
    };

    drawEdges(SKELETON_UPPER_EDGES, minConf);
    if (showLegs) {
      drawEdges(SKELETON_LEG_EDGES, legMinConf);
    }

    const jointRadius = Math.max(4, width * 0.01);
    for (const kp of keypoints) {
      const isUpper = SKELETON_UPPER_JOINTS.has(kp.name);
      const isLeg = showLegs && SKELETON_LEG_JOINTS.has(kp.name);
      if (!isUpper && !isLeg) continue;
      if (!isValidKp(kp, isLeg ? legMinConf : minConf) || !inBounds(kp)) continue;
      targetCtx.beginPath();
      targetCtx.arc(sx(kp.x), kp.y, jointRadius, 0, Math.PI * 2);
      targetCtx.fillStyle = 'rgba(255, 255, 255, 0.88)';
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

  // Burned-in stamp drawn ONLY onto the recorded proof video canvas (live UI uses frosted HTML HUD)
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

  // ---- MoveNet & Camera Helpers ----
  async function getCameraStream(preferredFacing) {
    const attempts = [
      { video: { facingMode: { ideal: preferredFacing }, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
      { video: { facingMode: preferredFacing }, audio: false },
      { video: true, audio: false }
    ];
    let lastErr = null;
    for (const c of attempts) {
      try { return await navigator.mediaDevices.getUserMedia(c); } catch (err) {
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

  async function ensurePushupAgent() {
    if (pushupAgentReady && pushupAgent) return pushupAgent;
    if (pushupAgentPromise) return pushupAgentPromise;
    pushupAgentPromise = (async () => {
      try {
        const { PushupAgent } = await import('./pushup-agent.js');
        const agent = new PushupAgent('./models/pushup_agent.json');
        await agent.load();
        agentBaseReps = liveSetReps;
        agent.reset();
        pushupAgent = agent;
        pushupAgentReady = true;
        return pushupAgent;
      } catch (err) {
        pushupAgentReady = false;
        console.warn('PushupAgent unavailable, using built-in angle counter:', err);
        return null;
      } finally {
        pushupAgentPromise = null;
      }
    })();
    return pushupAgentPromise;
  }

  function normalizeKeypoints(keypoints, videoEl) {
    const w = Math.max(1, videoEl.videoWidth || el.canvas.width || 640);
    const h = Math.max(1, videoEl.videoHeight || el.canvas.height || 480);
    return keypoints.map((kp) => ({
      name: kp.name,
      x: kp.x / w,
      y: kp.y / h,
      score: kp.score || 0
    }));
  }

  // ---- Main Camera Lifecycle ----
  async function startCamera(keepVerified = false) {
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

    mainSmoother.reset();
    if (!keepVerified) {
      sessionVerified = false;
      verifyWindow = [];
      verifyStrongStreak = 0;
      verifyMissingSince = 0;
      verifyTargetProgress = 0;
      verifyDisplayProgress = 0;
      verifyTone = 'info';
      smoothedFaceScore = 0;
      sessionTorsoHist = null;
      bodyMismatchFrames = 0;
      bodyMismatchActive = false;
    }
    countdownActive = false;
    countdownDone = false;
    postureGraceCount = 0;
    resetRepAnchor(false);
    agentBaseReps = liveSetReps;
    if (pushupAgent) pushupAgent.reset();
    ensurePushupAgent();

    isStartingCamera = true;
    const sessionToken = ++cameraSessionId;
    el.startCamBtn.disabled = true;
    enterFullscreenCamera();
    setStatus('Opening…');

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
      isRunning = true;
      el.startCamBtn.textContent = 'Stop Camera';
      setStatus('Loading AI…');
      setPostureBanner(sessionVerified ? 'Starting countdown…' : `Look at camera to verify ${profile.name}`, '');
      requestWakeLock();
      loop(sessionToken);

      ensureDetector().then(() => {
        if (!isRunning || sessionToken !== cameraSessionId) return;
        if (!detector) {
          setStatus(aiStatus, 'warning');
          setPostureBanner('AI failed to load — check internet & retry', 'danger');
          return;
        }
        if (sessionVerified) {
          startCountdownAndUnlock(sessionToken);
        } else {
          setStatus('Face Check', 'warning');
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
    }
  }

  function stopCamera(saveClipIfPositive = true, repsOverride = null) {
    cameraSessionId += 1;
    clearGoalStopTimer();
    clearCountdown();
    const repsToUse = repsOverride !== null ? repsOverride : liveSetReps;
    const shouldSave = saveClipIfPositive && repsToUse > 0;

    isRunning = false;
    countdownDone = false;
    lastKeypoints = [];
    mainSmoother.reset();
    verifyWindow = [];
    verifyStrongStreak = 0;
    verifyMissingSince = 0;
    verifyTargetProgress = 0;
    verifyDisplayProgress = 0;
    smoothedFaceScore = 0;

    if (isRecording) stopRecording(shouldSave, repsToUse);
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
    exitFullscreenCamera();
    setStatus('Idle');
    setPostureBanner('', '');
    releaseWakeLock();
  }

  async function runPoseDetection(sessionToken) {
    if (!detector || isDetecting || aiDisabled || goalStopTriggered || countdownActive) return;
    if (el.video.readyState < 2 || el.video.videoWidth === 0) return;

    isDetecting = true;
    try {
      const poses = await detector.estimatePoses(el.video, { flipHorizontal: false });
      if (!isRunning || sessionToken !== cameraSessionId || goalStopTriggered) return;

      const rawKps = poses[0]?.keypoints || [];
      aiErrorCount = 0;
      if (rawKps.length > 0) {
        lastKeypoints = mainSmoother.update(rawKps, el.video.videoWidth, el.video.videoHeight);
        processMainFrame(lastKeypoints, sessionToken, rawKps);
      } else {
        lastKeypoints = [];
        if (!sessionVerified) {
          if (!verifyMissingSince) verifyMissingSince = performance.now();
          if (performance.now() - verifyMissingSince > FACE_MISSING_RESET_MS) {
            verifyWindow = [];
            verifyStrongStreak = 0;
            verifyTargetProgress = 0;
          }
          setPostureBanner('Face Check: Move into view', '');
        } else if (countdownDone) {
          handlePostureLost('No body detected in frame');
        }
      }
    } catch (_) {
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
    const w = recordCanvas.width, h = recordCanvas.height;
    recordCtx.fillStyle = '#06090f';
    recordCtx.fillRect(0, 0, w, h);
    recordCtx.drawImage(el.canvas, 0, 0, w, h);
    drawRecordingStamp(recordCtx, w, h);
  }

  function loop(sessionToken) {
    if (!isRunning || sessionToken !== cameraSessionId) return;

    const mirror = facingMode === 'user';
    if (el.video.readyState >= 2 && el.video.videoWidth > 0) {
      if (el.canvas.width !== el.video.videoWidth || el.canvas.height !== el.video.videoHeight) {
        el.canvas.width = el.video.videoWidth;
        el.canvas.height = el.video.videoHeight;
      }

      ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
      ctx.save();
      if (mirror) {
        ctx.translate(el.canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(el.video, 0, 0, el.canvas.width, el.canvas.height);
      ctx.restore();

      if (!sessionVerified && detector) {
        verifyDisplayProgress += (verifyTargetProgress - verifyDisplayProgress) * 0.16;
        drawFaceGuide(ctx, el.canvas.width, el.canvas.height, {
          progress: verifyDisplayProgress,
          tone: verifyTone
        });
      } else if (lastKeypoints.length > 0 && (countdownActive || countdownDone)) {
        drawSkeletonOn(ctx, el.canvas.width, el.canvas.height, lastKeypoints, mirror);
      }

      runPoseDetection(sessionToken);
    } else {
      ctx.clearRect(0, 0, el.canvas.width, el.canvas.height);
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

  // ---- Server Sync ("Join via Code" + "Friends" via Firebase RTDB REST) ----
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
    agentBaseReps = 0;
    if (pushupAgent) pushupAgent.reset();
    phase = 'up';
    smoothedAngle = 180;
    candidateFrames = 0;
    lastRepTime = -MIN_REP_INTERVAL_MS;
    activeArmSide = null;
    postureGraceCount = 0;
    resetRepAnchor(false);
    el.liveSetReps.textContent = '0';
    el.livePhase.textContent = 'UP';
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

  // ---- Smooth 4-Stage Guided Onboarding (Name -> Multi-Angle Face -> View-Aware Body) ----
  function showOnboarding() {
    if (isRunning) stopCamera(false);
    stopOnboardingCamera();
    if (!el.obNameInput.value.trim()) {
      const oldName = getOldProfileName();
      if (oldName) el.obNameInput.value = oldName;
    }
    el.onboardingScreen.classList.remove('hidden');
    showOnboardingStep(1);
  }

  function showOnboardingStep(step) {
    stopOnboardingCamera();
    el.obStep1.classList.toggle('hidden', step !== 1);
    el.obStep2.classList.toggle('hidden', step !== 2);
    el.obStep3.classList.toggle('hidden', step !== 3);

    if (step === 2) {
      el.obFaceInstructions.textContent = 'Center your face in the oval and look straight at the camera.';
      el.obFacePill.textContent = 'Ready';
    }
    if (step === 3) {
      el.obBodyPill.textContent = 'Ready';
    }

    [el.obDot1, el.obDot2, el.obDot3].forEach((dot, idx) => {
      dot.classList.remove('active', 'done');
      if (idx + 1 < step) dot.classList.add('done');
      if (idx + 1 === step) dot.classList.add('active');
    });
  }

  function stopOnboardingCamera() {
    obSessionId += 1;
    obScanMode = null;
    obFaceSubPhase = 'straight';
    obFaceConsecutiveSkips = 0;
    obBodyConsecutiveSkips = 0;
    obFaceTargetProgress = 0;
    obFaceDisplayProgress = 0;
    obBodyTargetProgress = 0;
    obBodyDisplayProgress = 0;
    obFaceGuideArrow = null;
    obFaceGuideTone = 'info';
    obSmoother.reset();
    if (obRafId) { cancelAnimationFrame(obRafId); obRafId = null; }
    if (obStream) { obStream.getTracks().forEach((t) => t.stop()); obStream = null; }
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
    obFaceTemplates = [];
    obFaceSubPhase = 'straight';
    obFaceBaseYaw = 0;
    obFaceBaseDrop = 0;
    obFaceBaseEyeDist = 0;
    obFaceTurn1RawDir = 0;
    obFaceStageStartMs = performance.now();
    obBodyStageStartMs = performance.now();
    obFaceConsecutiveSkips = 0;
    obBodyConsecutiveSkips = 0;
    obFaceTargetProgress = 0;
    obFaceDisplayProgress = 0;
    obBodyTargetProgress = 0;
    obBodyDisplayProgress = 0;
    obFaceGuideTone = 'info';
    obFaceGuideArrow = null;

    if (mode === 'face') {
      el.obFaceInstructions.textContent = 'Center your face in the oval and look straight at the camera.';
    }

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
      videoEl.setAttribute('playsinline', '');
      videoEl.setAttribute('webkit-playsinline', '');
      videoEl.playsInline = true;
      videoEl.muted = true;
      videoEl.autoplay = true;
      videoEl.classList.add('mirrored');
      videoEl.srcObject = s;
      await waitForVideoReady(videoEl, 3000);
      if (token !== obSessionId) return;
      try { await videoEl.play(); } catch (_) {}
      if (token !== obSessionId) return;
      canvasEl.width = videoEl.videoWidth || 640;
      canvasEl.height = videoEl.videoHeight || 480;

      let obDet = null;
      let lastObKeypoints = [];
      let lastObBodyOk = false;

      const runObDetection = async () => {
        if (!obDet || obDetecting || token !== obSessionId || !obScanMode) return;
        if (videoEl.readyState < 2 || videoEl.videoWidth === 0) return;

        obDetecting = true;
        try {
          const poses = await obDet.estimatePoses(videoEl, { flipHorizontal: false });
          if (token !== obSessionId || !obScanMode) return;
          const rawKps = poses[0]?.keypoints || [];
          const kps = rawKps.length > 0 ? obSmoother.update(rawKps, videoEl.videoWidth, videoEl.videoHeight) : [];
          lastObKeypoints = kps;

          if (mode === 'face') {
            const elapsed = performance.now() - obFaceStageStartMs;

            if (obFaceSubPhase === 'straight') {
              const res = extractFaceSample(videoEl, kps, {
                allowTurnedYaw: false,
                maxRollDeg: 38,
                blurMin: FACE_BLUR_MIN_ENROLL,
                checkCenter: true,
                generateThumb: true
              });
              if (res.ok) {
                if (obSamples.length > 0) {
                  const prevTpl = buildFaceTemplate(obSamples, 'straight_tmp');
                  if (compareFaceToTemplate(res.sample, prevTpl).total < 0.56) {
                    obFaceConsecutiveSkips += 1;
                    obFaceGuideTone = 'warn';
                    if (obFaceConsecutiveSkips >= FACE_MAX_CONSEC_SKIPS) {
                      obSamples = [];
                      obFaceConsecutiveSkips = 0;
                      obFaceTargetProgress = 0;
                      hintEl.textContent = 'Face shifted — hold steady inside the oval.';
                    } else {
                      hintEl.textContent = 'Hold still for a quick steady scan…';
                    }
                    return;
                  }
                }
                obFaceConsecutiveSkips = 0;
                obFaceGuideTone = 'ok';
                obSamples.push(res.sample);
                obFaceTargetProgress = 0.40 * (obSamples.length / FACE_ENROLL_STRAIGHT_FRAMES);
                pillEl.textContent = `Straight ${obSamples.length}/${FACE_ENROLL_STRAIGHT_FRAMES}`;
                hintEl.textContent = res.lightWarning || 'Hold still — looking great…';

                if (obSamples.length >= FACE_ENROLL_STRAIGHT_FRAMES) {
                  const straightTpl = buildFaceTemplate(obSamples, 'straight');
                  const selfScores = obSamples.map((smp) => compareFaceToTemplate(smp, straightTpl).total);
                  const selfMean = round4(selfScores.reduce((a, b) => a + b, 0) / selfScores.length);
                  const selfMin = round4(Math.min(...selfScores));

                  obFaceTemplates = [straightTpl];
                  obDraftFaceThumb = obSamples[obSamples.length - 1].thumb;
                  obFaceBaseYaw = obSamples.reduce((a, b) => a + b.signedYaw, 0) / obSamples.length;
                  obFaceBaseDrop = obSamples.reduce((a, b) => a + b.noseDropRatio, 0) / obSamples.length;
                  obFaceBaseEyeDist = obSamples.reduce((a, b) => a + b.eyeDist, 0) / obSamples.length;
                  obDraftFace = {
                    version: 3,
                    templates: obFaceTemplates,
                    baseYaw: round4(obFaceBaseYaw),
                    selfMean,
                    selfMin
                  };

                  obSamples = [];
                  obFaceSubPhase = 'turn1';
                  obFaceStageStartMs = performance.now();
                  obFaceConsecutiveSkips = 0;
                  obFaceGuideTone = 'info';
                  obFaceGuideArrow = 'left';
                  obFaceTargetProgress = 0.40;
                  playStepChime();
                  pillEl.textContent = 'Turn slightly';
                  hintEl.textContent = 'Gently turn your head a little left or right.';
                  el.obFaceInstructions.textContent = 'Angle 2/4: Turn your head slightly left or right.';
                }
              } else {
                obFaceGuideTone = 'info';
                pillEl.textContent = 'Align face';
                hintEl.textContent = res.reason;
              }
            } else if (obFaceSubPhase === 'turn1') {
              const res = extractFaceSample(videoEl, kps, {
                allowTurnedYaw: true,
                maxRollDeg: 45,
                blurMin: FACE_BLUR_MIN_LIVE,
                checkCenter: false,
                generateThumb: false
              });
              if (res.ok) {
                const rawDelta = res.sample.signedYaw - obFaceBaseYaw;
                const minYaw = elapsed > 5000 ? 0.11 : 0.16;
                const cmp = compareFaceToTemplate(res.sample, obFaceTemplates[0]);
                const samePerson = cmp.lumaCorr >= 0.24 || cmp.dogCorr >= 0.28 || cmp.total >= 0.36;

                if (Math.abs(rawDelta) >= minYaw && samePerson) {
                  if (obSamples.length === 0) obFaceTurn1RawDir = rawDelta >= 0 ? 1 : -1;
                  obSamples.push(res.sample);
                  obFaceGuideTone = 'ok';
                  obFaceTargetProgress = 0.40 + 0.22 * (obSamples.length / FACE_ENROLL_TURN_FRAMES);
                  pillEl.textContent = `Angle 1 ${obSamples.length}/${FACE_ENROLL_TURN_FRAMES}`;
                  hintEl.textContent = 'Hold that gentle angle…';

                  if (obSamples.length >= FACE_ENROLL_TURN_FRAMES) {
                    obFaceTemplates.push(buildFaceTemplate(obSamples, 'turn1'));
                    obSamples = [];
                    obFaceSubPhase = 'turn2';
                    obFaceStageStartMs = performance.now();
                    obFaceGuideTone = 'info';
                    // On mirrored selfie canvas, raw +dx appears visually leftward, so opposite turn points right
                    obFaceGuideArrow = obFaceTurn1RawDir > 0 ? 'right' : 'left';
                    obFaceTargetProgress = 0.62;
                    playStepChime();
                    pillEl.textContent = 'Other side';
                    hintEl.textContent = obFaceGuideArrow === 'right'
                      ? 'Nice! Now turn slightly to your right →'
                      : 'Nice! Now turn slightly to your left ←';
                    el.obFaceInstructions.textContent = 'Angle 3/4: Gently turn your head the opposite way.';
                  }
                } else if (!samePerson) {
                  obFaceGuideTone = 'warn';
                  hintEl.textContent = 'Keep the same person inside the oval.';
                } else {
                  obFaceGuideTone = 'info';
                  hintEl.textContent = 'Turn your head gently a bit left or right.';
                }
              } else {
                hintEl.textContent = res.reason;
              }
            } else if (obFaceSubPhase === 'turn2') {
              const res = extractFaceSample(videoEl, kps, {
                allowTurnedYaw: true,
                maxRollDeg: 45,
                blurMin: FACE_BLUR_MIN_LIVE,
                checkCenter: false,
                generateThumb: false
              });
              if (res.ok) {
                const rawDelta = res.sample.signedYaw - obFaceBaseYaw;
                const oppDelta = rawDelta * (-obFaceTurn1RawDir);
                const minOppYaw = elapsed > 5000 ? 0.08 : 0.13;
                const autoFallback = elapsed > 9000;
                const cmp = compareFaceToTemplate(res.sample, obFaceTemplates[0]);
                const samePerson = cmp.lumaCorr >= 0.24 || cmp.dogCorr >= 0.28 || cmp.total >= 0.36;

                if ((oppDelta >= minOppYaw || autoFallback) && samePerson) {
                  obSamples.push(res.sample);
                  obFaceGuideTone = 'ok';
                  obFaceTargetProgress = 0.62 + 0.22 * (obSamples.length / FACE_ENROLL_TURN_FRAMES);
                  pillEl.textContent = `Angle 2 ${obSamples.length}/${FACE_ENROLL_TURN_FRAMES}`;
                  hintEl.textContent = 'Awesome — almost done…';

                  if (obSamples.length >= FACE_ENROLL_TURN_FRAMES) {
                    obFaceTemplates.push(buildFaceTemplate(obSamples, 'turn2'));
                    obSamples = [];
                    obFaceSubPhase = 'angle';
                    obFaceStageStartMs = performance.now();
                    obFaceGuideTone = 'info';
                    obFaceGuideArrow = 'down';
                    obFaceTargetProgress = 0.84;
                    playStepChime();
                    pillEl.textContent = 'Tilt slightly';
                    hintEl.textContent = 'Tilt chin slightly down (or just hold steady).';
                    el.obFaceInstructions.textContent = 'Angle 4/4: Tilt slightly down like your pushup view.';
                  }
                } else if (!samePerson) {
                  obFaceGuideTone = 'warn';
                  hintEl.textContent = 'Stay inside the oval and turn gently.';
                } else {
                  obFaceGuideTone = 'info';
                  hintEl.textContent = obFaceGuideArrow === 'right'
                    ? 'Turn slightly the other way (→)'
                    : 'Turn slightly the other way (←)';
                }
              } else {
                hintEl.textContent = res.reason;
              }
            } else {
              // angle sub-phase: slight chin tilt down OR slight distance change OR 3.5s auto-hold fallback
              const res = extractFaceSample(videoEl, kps, {
                allowTurnedYaw: true,
                maxRollDeg: 48,
                blurMin: FACE_BLUR_MIN_LIVE,
                checkCenter: false,
                generateThumb: false
              });
              if (res.ok) {
                const cmp = compareFaceToTemplate(res.sample, obFaceTemplates[0]);
                const samePerson = cmp.lumaCorr >= 0.25 || cmp.dogCorr >= 0.30 || cmp.total >= 0.38;
                const dropShift = Math.abs(res.sample.noseDropRatio - obFaceBaseDrop);
                const distShift = Math.abs(res.sample.eyeDist - obFaceBaseEyeDist) / Math.max(1, obFaceBaseEyeDist);
                const angleGood = dropShift >= 0.035 || distShift >= 0.08 || elapsed > 3500;

                if (samePerson && angleGood) {
                  obSamples.push(res.sample);
                  obFaceGuideTone = 'ok';
                  obFaceTargetProgress = 0.84 + 0.16 * (obSamples.length / FACE_ENROLL_ANGLE_FRAMES);
                  pillEl.textContent = `Final ${obSamples.length}/${FACE_ENROLL_ANGLE_FRAMES}`;
                  hintEl.textContent = 'Saving face profile…';

                  if (obSamples.length >= FACE_ENROLL_ANGLE_FRAMES) {
                    obFaceTemplates.push(buildFaceTemplate(obSamples, 'angle'));
                    obDraftFace.templates = obFaceTemplates;
                    obFaceDisplayProgress = 1;
                    playVerifiedSound();
                    showOnboardingStep(3);
                    return;
                  }
                } else {
                  hintEl.textContent = samePerson
                    ? 'Tilt chin slightly down (or just hold steady).'
                    : 'Keep the same face inside the oval.';
                }
              } else {
                hintEl.textContent = res.reason;
              }
            }
          } else {
            // Body onboarding scan (smooth, forgiving outlier skip, upper-body fallback after 4.5s)
            const allowUpperFallback = (performance.now() - obBodyStageStartMs) > BODY_ENROLL_UPPER_FALLBACK_MS;
            const res = extractBodySample(kps, allowUpperFallback);
            lastObBodyOk = res.ok;

            if (res.ok) {
              if (obSamples.length > 0) {
                const ref = obSamples[0];
                const sDiff = Math.abs(res.sample.shoulderToTorso - ref.shoulderToTorso) / Math.max(0.01, ref.shoulderToTorso);
                const tDiff = (res.sample.torsoToThigh && ref.torsoToThigh)
                  ? Math.abs(res.sample.torsoToThigh - ref.torsoToThigh) / Math.max(0.01, ref.torsoToThigh)
                  : 0;

                if (sDiff > BODY_ENROLL_OUTLIER_TOL || tDiff > BODY_ENROLL_OUTLIER_TOL) {
                  obBodyConsecutiveSkips += 1;
                  if (obBodyConsecutiveSkips >= 4) {
                    obSamples.shift();
                    obBodyConsecutiveSkips = 0;
                    obBodyTargetProgress = obSamples.length / BODY_ENROLL_FRAMES;
                    hintEl.textContent = 'Hold steady in frame for a clean scan…';
                  }
                  return;
                }
              }

              obBodyConsecutiveSkips = 0;
              obSamples.push(res.sample);
              obBodyTargetProgress = obSamples.length / BODY_ENROLL_FRAMES;
              pillEl.textContent = `Scanning ${obSamples.length}/${BODY_ENROLL_FRAMES}`;
              hintEl.textContent = res.sample.fullBody
                ? 'Full body locked — hold steady…'
                : 'Upper body locked — hold steady…';

              if (obSamples.length >= BODY_ENROLL_FRAMES) {
                const avgField = (key) => {
                  const vals = obSamples.map((x) => x[key]).filter((v) => typeof v === 'number');
                  return vals.length ? round4(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
                };
                obDraftBody = {
                  fullBody: obSamples.some((x) => x.fullBody),
                  shoulderToTorso: avgField('shoulderToTorso'),
                  hipToShoulder: avgField('hipToShoulder'),
                  torsoToThigh: avgField('torsoToThigh'),
                  upperToForearm: avgField('upperToForearm'),
                  armToTorso: avgField('armToTorso'),
                  thighToShin: avgField('thighToShin')
                };
                saveProfile({
                  version: 3,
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
                showNotice(`Security profile saved for ${obDraftName}. You're ready to start!`);
                return;
              }
            } else {
              pillEl.textContent = allowUpperFallback ? 'Align body' : 'Step back';
              hintEl.textContent = res.reason;
            }
          }
        } catch (_) {
        } finally {
          obDetecting = false;
        }
      };

      const tick = () => {
        if (token !== obSessionId || !obScanMode) return;
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          if (canvasEl.width !== videoEl.videoWidth || canvasEl.height !== videoEl.videoHeight) {
            canvasEl.width = videoEl.videoWidth;
            canvasEl.height = videoEl.videoHeight;
          }
          ctxEl.clearRect(0, 0, canvasEl.width, canvasEl.height);
          ctxEl.save();
          ctxEl.translate(canvasEl.width, 0);
          ctxEl.scale(-1, 1);
          ctxEl.drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);
          ctxEl.restore();

          if (mode === 'face') {
            obFaceDisplayProgress += (obFaceTargetProgress - obFaceDisplayProgress) * 0.16;
            drawFaceGuide(ctxEl, canvasEl.width, canvasEl.height, {
              progress: obFaceDisplayProgress,
              tone: obFaceGuideTone,
              arrow: obFaceGuideArrow
            });
          } else {
            obBodyDisplayProgress += (obBodyTargetProgress - obBodyDisplayProgress) * 0.16;
            if (lastObKeypoints.length > 0) {
              drawSkeletonOn(
                ctxEl,
                canvasEl.width,
                canvasEl.height,
                lastObKeypoints,
                true,
                lastObBodyOk ? 'rgba(34, 197, 94, 0.85)' : 'rgba(56, 189, 248, 0.72)',
                { showLegs: true, minConf: 0.32 }
              );
            }
            drawBottomProgressBar(ctxEl, canvasEl.width, canvasEl.height, obBodyDisplayProgress, '#22c55e');
          }

          runObDetection();
        }
        obRafId = requestAnimationFrame(tick);
      };

      obRafId = requestAnimationFrame(tick);

      const det = await ensureDetector();
      if (token !== obSessionId || !obScanMode) return;
      if (!det) {
        pillEl.textContent = aiStatus;
        hintEl.textContent = 'AI model failed to load. Check internet connection and try again.';
        return;
      }
      obDet = det;
      if (mode === 'face') {
        pillEl.textContent = 'Align face';
        hintEl.textContent = 'Center your face inside the oval.';
      } else {
        pillEl.textContent = 'Step back';
        hintEl.textContent = 'Show shoulders, hips & knees (or hold for upper-body scan).';
      }
    } catch (err) {
      pillEl.textContent = 'Cam error';
      hintEl.textContent = `Could not open camera (${err.name || err.message}). Allow camera permission and retry.`;
    }
  }

  // ---- Shared Action Handlers (Regular & Fullscreen Buttons) ----
  async function handleFlipCamera() {
    if (isStartingCamera) return;
    const preserveVerified = isRunning && sessionVerified;
    const preserveReps = liveSetReps;
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    if (isRunning) {
      stopCamera(false);
      liveSetReps = preserveReps;
      el.liveSetReps.textContent = String(liveSetReps);
      updateLiveLeftReadout();
      await startCamera(preserveVerified);
    }
  }

  function handleSaveSet() {
    if (liveSetReps <= 0) {
      if (!isRunning) showNotice('No reps counted in this set yet.', true);
      else setPostureBanner('No reps to save yet', '');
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
    if (isRunning && countdownDone && typeof MediaRecorder !== 'undefined') {
      startAutoRecording();
    }
  }

  function handleResetSet() {
    if (liveSetReps > 0 && !confirm(`Reset current set (${liveSetReps} reps)?`)) return;
    clearNotice();
    if (isRecording) stopRecording(false, 0);
    resetCounterState();
    if (isRunning && countdownDone && typeof MediaRecorder !== 'undefined') {
      startAutoRecording();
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
  el.videoModal.addEventListener('click', (e) => { if (e.target === el.videoModal) closeVideoModal(); });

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

  // Counter camera buttons (both main view & fullscreen bar)
  el.startCamBtn.addEventListener('click', () => {
    if (isRunning) stopCamera(liveSetReps > 0, liveSetReps);
    else startCamera(false);
  });
  el.flipCamBtn.addEventListener('click', handleFlipCamera);
  el.fsFlipBtn.addEventListener('click', handleFlipCamera);
  el.saveSetBtn.addEventListener('click', handleSaveSet);
  el.fsSaveBtn.addEventListener('click', handleSaveSet);
  el.resetSetBtn.addEventListener('click', handleResetSet);
  el.fsResetBtn.addEventListener('click', handleResetSet);
  el.fsStopBtn.addEventListener('click', () => {
    const reps = liveSetReps;
    if (reps > 0) {
      if (isTestMode) testDone += reps;
      else logReps(reps, 'camera');
    }
    stopCamera(reps > 0, reps);
    resetCounterState();
    renderStats();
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
    try { await navigator.clipboard.writeText(settings.serverCode); el.joinFeedback.textContent = `Copied ${settings.serverCode}!`; }
    catch (_) { el.joinFeedback.textContent = `Share code: ${settings.serverCode}`; }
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
    const prevName = profile ? profile.name : getOldProfileName();
    localStorage.removeItem(PROFILE_KEY);
    profile = null;
    obDraftName = '';
    obDraftFace = null;
    obDraftFaceThumb = '';
    obDraftBody = null;
    el.obNameInput.value = prevName || '';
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
    el.settingsFeedback.textContent = 'Server Sync URL saved!';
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
  ensurePushupAgent();
  if (!profile) {
    showOnboarding();
  } else {
    syncMemberToServer();
  }
})();

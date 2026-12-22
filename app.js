(() => {
  'use strict';

  // Paste your Firebase Realtime Database URL here (no trailing slash).
  // Kept strictly inside code so it is never visible in the Settings menu.
  const FIREBASE_DB_URL = 'https://YOUR-PROJECT-ID-default-rtdb.YOUR-REGION.firebasedatabase.app';

  const KEYS = {
    PROFILE: 'pushup365_profile_v3',
    OLD_PROFILES: ['pushup365_profile_v2', 'pushup365_profile_v1'],
    STATS: 'pushup365_stats_v2',
    SERVERS: 'pushup365_servers_v2',
    AUTOSAVE: 'pushup365_autosave_v1',
    DEVICE_ID: 'pushup365_device_id'
  };

  const IDB_NAME = 'pushup365_videos_db';
  const IDB_STORE = 'sets';

  const FACE_CHECK_MAX_MS = 12000;
  const FACE_MATCH_THRESHOLD = 0.56;
  const BODY_HOLD_MS = 1100;

  const $ = (id) => document.getElementById(id);

  const el = {
    onboardingScreen: $('onboardingScreen'),
    obDot1: $('obDot1'), obDot2: $('obDot2'), obDot3: $('obDot3'),
    obStep1: $('obStep1'), obNameInput: $('obNameInput'), obStep1Err: $('obStep1Err'), obNextToFaceBtn: $('obNextToFaceBtn'),
    obStep2: $('obStep2'), obFaceVideo: $('obFaceVideo'), obFaceCanvas: $('obFaceCanvas'),
    obFacePill: $('obFacePill'), obFaceInstructions: $('obFaceInstructions'), obFaceBarFill: $('obFaceBarFill'),
    obFaceBadges: [$('obFaceBadge0'), $('obFaceBadge1'), $('obFaceBadge2')],
    obBackToNameBtn: $('obBackToNameBtn'), obStartFaceScanBtn: $('obStartFaceScanBtn'),
    obStep3: $('obStep3'), obBodyVideo: $('obBodyVideo'), obBodyCanvas: $('obBodyCanvas'),
    obBodyPill: $('obBodyPill'), obBodyInstructions: $('obBodyInstructions'), obBodyBarFill: $('obBodyBarFill'),
    obZoneChips: {
      head: $('obZoneHead'), shoulders: $('obZoneShoulders'), arms: $('obZoneArms'),
      hips: $('obZoneHips'), knees: $('obZoneKnees'), ankles: $('obZoneAnkles')
    },
    obBackToFaceBtn: $('obBackToFaceBtn'), obStartBodyScanBtn: $('obStartBodyScanBtn'),

    videoModal: $('videoModal'), videoModalTitle: $('videoModalTitle'), closeVideoModalBtn: $('closeVideoModalBtn'),
    modalVideoPlayer: $('modalVideoPlayer'), videoModalMeta: $('videoModalMeta'), videoModalActions: $('videoModalActions'),

    brandHomeBtn: $('brandHomeBtn'), userChipBtn: $('userChipBtn'), userChipAvatar: $('userChipAvatar'),
    userChipName: $('userChipName'), menuToggleBtn: $('menuToggleBtn'), dropdownMenu: $('dropdownMenu'),
    menuHistoryBadge: $('menuHistoryBadge'), menuFriendsBadge: $('menuFriendsBadge'),

    viewCounter: $('viewCounter'), viewHistory: $('viewHistory'), viewJoin: $('viewJoin'),
    viewFriends: $('viewFriends'), viewSettings: $('viewSettings'),

    todayCount: $('todayCount'), setCountIdle: $('setCountIdle'), yearCount: $('yearCount'),
    cameraStage: $('cameraStage'), video: $('video'), canvas: $('canvas'),
    idleOverlay: $('idleOverlay'), startCamBtn: $('startCamBtn'),
    cameraErrorBox: $('cameraErrorBox'), cameraErrorText: $('cameraErrorText'), cameraErrorRetryBtn: $('cameraErrorRetryBtn'),
    fsTopHud: $('fsTopHud'), fsHudPhase: $('fsHudPhase'), fsHudSetReps: $('fsHudSetReps'), fsHudTotal: $('fsHudTotal'),
    statusText: $('statusText'), verifyBarWrap: $('verifyBarWrap'), verifyBarFill: $('verifyBarFill'),
    bodyZoneHud: $('bodyZoneHud'),
    hzChips: {
      head: $('hzHead'), shoulders: $('hzShoulders'), arms: $('hzArms'),
      hips: $('hzHips'), knees: $('hzKnees'), ankles: $('hzAnkles')
    },
    retryCheckBtn: $('retryCheckBtn'),
    postureBanner: $('postureBanner'), countdownOverlay: $('countdownOverlay'), countdownNumber: $('countdownNumber'),
    repFlashOverlay: $('repFlashOverlay'), repFlashNumber: $('repFlashNumber'),
    fsControls: $('fsControls'), fsFlipBtn: $('fsFlipBtn'), fsSaveBtn: $('fsSaveBtn'), fsResetBtn: $('fsResetBtn'), fsStopBtn: $('fsStopBtn'),
    autoSaveToggle: $('autoSaveToggle'), saveStatusText: $('saveStatusText'),

    historyList: $('historyList'), historyEmpty: $('historyEmpty'), clearHistoryBtn: $('clearHistoryBtn'),
    joinCodeInput: $('joinCodeInput'), joinServerBtn: $('joinServerBtn'), joinStatusMsg: $('joinStatusMsg'),
    createServerNameInput: $('createServerNameInput'), createServerBtn: $('createServerBtn'), createServerMsg: $('createServerMsg'),
    friendsServerList: $('friendsServerList'), friendsEmpty: $('friendsEmpty'), refreshFriendsBtn: $('refreshFriendsBtn'),

    settingsAvatarPreview: $('settingsAvatarPreview'), changeAvatarBtn: $('changeAvatarBtn'),
    removeAvatarBtn: $('removeAvatarBtn'), avatarFileInput: $('avatarFileInput'), avatarStatus: $('avatarStatus'),
    settingsNameInput: $('settingsNameInput'), saveNameBtn: $('saveNameBtn'), settingsNameStatus: $('settingsNameStatus'),
    settingsGoalInput: $('settingsGoalInput'), saveGoalBtn: $('saveGoalBtn'), settingsGoalStatus: $('settingsGoalStatus'),
    settingsCloudBadge: $('settingsCloudBadge'), recalibrateFaceBtn: $('recalibrateFaceBtn'),
    recalibrateBodyBtn: $('recalibrateBodyBtn'), resetProfileBtn: $('resetProfileBtn')
  };

  // Offscreen sampling canvas for lighting-normalized face descriptors
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = 48;
  sampleCanvas.height = 48;
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  // App state
  let deviceId = getOrCreateDeviceId();
  let profile = loadProfile();
  let stats = loadStats();
  let servers = loadJSON(KEYS.SERVERS, []);
  let autoSave = localStorage.getItem(KEYS.AUTOSAVE) !== '0';

  let detector = null;
  let detectorPromise = null;
  let activeStream = null;
  let obStream = null;
  let preferredFacing = 'user';
  let isStartingCamera = false;
  let isRunning = false;
  let cameraSessionId = 0;
  let rafId = 0;
  let wakeLock = null;
  let currentView = 'counter';
  let activeModalBlobUrl = '';

  // MediaRecorder state
  let mediaRecorder = null;
  let recordedChunks = [];
  let setStartTime = 0;

  // Main workout phases: 'face_check' -> 'body_check' -> 'countdown' -> 'counting'
  let phase = 'idle';
  let faceLockedVerified = false;
  let faceCheckStartMs = 0;
  let faceMatchHits = 0;
  let bodyHoldStartMs = 0;
  let sessionBodyCal = null;
  let currentSetReps = 0;
  let repState = 'up';
  let repMinElbow = 180;
  let repBaseShoulderY = null;
  let countdownTimer = null;
  let repFlashTimer = null;

  // Onboarding scan state
  let obMode = null; // 'face' | 'body'
  let obRunning = false;
  let obSessionId = 0;
  let obFaceStage = 0; // 0: straight, 1: left, 2: right
  let obFaceBuffers = [[], [], []];
  let obBodySamples = [];
  let obBodyHoldStart = 0;
  let draftName = '';
  let draftFaceTemplates = null;
  let draftBodyBaseline = null;
  let obRecalibrateOnly = null; // 'face' | 'body' | null

  // ---------------- Utilities ----------------
  function getDbUrl() {
    const raw = (FIREBASE_DB_URL || '').trim().replace(/\/+$/, '');
    if (!raw || raw.includes('YOUR-PROJECT-ID')) return '';
    return raw;
  }

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  }

  function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  }

  function getOrCreateDeviceId() {
    let id = localStorage.getItem(KEYS.DEVICE_ID);
    if (!id) {
      id = 'u_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      localStorage.setItem(KEYS.DEVICE_ID, id);
    }
    return id;
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function loadStats() {
    const s = loadJSON(KEYS.STATS, { totalReps: 0, daily: {}, dailyGoal: 50 });
    if (!s.daily) s.daily = {};
    if (!s.dailyGoal) s.dailyGoal = 50;
    return s;
  }

  function saveStats() {
    saveJSON(KEYS.STATS, stats);
    updateStatsUI();
  }

  function loadProfile() {
    const p = loadJSON(KEYS.PROFILE, null);
    if (p && p.name) return p;
    // Soft migrate name/avatar from older schema; require v3 face+body calibration once
    for (const oldKey of KEYS.OLD_PROFILES) {
      const old = loadJSON(oldKey, null);
      if (old && old.name) {
        draftName = old.name;
        return {
          name: old.name,
          avatar: old.avatar || '',
          faceTemplates: null,
          bodyBaseline: null,
          registeredRemote: Boolean(old.registeredRemote)
        };
      }
    }
    return null;
  }

  function saveProfile() {
    saveJSON(KEYS.PROFILE, profile);
    renderProfileUI();
  }

  function initials(name) {
    const parts = (name || 'A').trim().split(/\s+/);
    return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'A';
  }

  function renderAvatarInto(target, name, avatarUrl) {
    if (!target) return;
    target.innerHTML = '';
    if (avatarUrl) {
      const img = document.createElement('img');
      img.src = avatarUrl;
      img.alt = name || 'Avatar';
      target.appendChild(img);
    } else {
      target.textContent = initials(name);
    }
  }

  function renderProfileUI() {
    const name = profile?.name || 'Athlete';
    const av = profile?.avatar || '';
    if (el.userChipName) el.userChipName.textContent = name;
    renderAvatarInto(el.userChipAvatar, name, av);
    renderAvatarInto(el.settingsAvatarPreview, name, av);
    if (el.settingsNameInput) el.settingsNameInput.value = name;
    if (el.settingsGoalInput) el.settingsGoalInput.value = stats.dailyGoal || 50;
    if (el.removeAvatarBtn) el.removeAvatarBtn.classList.toggle('hidden', !av);
    if (el.settingsCloudBadge) {
      const dbUrl = getDbUrl();
      if (!dbUrl) {
        el.settingsCloudBadge.textContent = 'Not set up';
        el.settingsCloudBadge.className = 'badge badge-lg badge-muted';
      } else if (profile?.registeredRemote) {
        el.settingsCloudBadge.textContent = 'Connected';
        el.settingsCloudBadge.className = 'badge badge-lg';
      } else {
        el.settingsCloudBadge.textContent = 'Pending sync';
        el.settingsCloudBadge.className = 'badge badge-lg badge-muted';
      }
    }
  }

  function updateStatsUI() {
    const todayReps = stats.daily[todayStr()] || 0;
    if (el.todayCount) el.todayCount.textContent = String(todayReps);
    if (el.setCountIdle) el.setCountIdle.textContent = String(currentSetReps);
    if (el.yearCount) el.yearCount.textContent = String(stats.totalReps || 0);
    if (el.fsHudSetReps) el.fsHudSetReps.textContent = String(currentSetReps);
    if (el.fsHudTotal) el.fsHudTotal.textContent = String(todayReps);
    if (el.menuFriendsBadge) el.menuFriendsBadge.textContent = String(servers.length);
  }

  function setStatusText(msg) {
    if (el.statusText) el.statusText.textContent = msg;
  }

  function setProgressBar(barEl, pct) {
    if (barEl) barEl.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  // ---------------- Firebase Registration & Sync ----------------
  async function registerUserInFirebase(isProfileUpdate = false) {
    const dbUrl = getDbUrl();
    if (!dbUrl || !profile?.name) return false;

    try {
      const regUrl = `${dbUrl}/registrations/${encodeURIComponent(deviceId)}.json`;
      const checkRes = await fetch(regUrl, { cache: 'no-store' });
      const existing = checkRes.ok ? await checkRes.json() : null;

      const payload = {
        name: profile.name,
        avatar: profile.avatar || '',
        totalReps: stats.totalReps || 0,
        lastSeenAt: { '.sv': 'timestamp' },
        appVersion: '7.0'
      };
      if (!existing) {
        payload.registeredAt = { '.sv': 'timestamp' };
      }

      const writeRes = await fetch(regUrl, {
        method: existing ? 'PATCH' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!writeRes.ok) return false;

      // Increment total registered users count EXACTLY ONCE per deviceId
      if (!existing && !profile.registeredRemote && !isProfileUpdate) {
        await fetch(`${dbUrl}/stats/registeredUsers.json`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ '.sv': { increment: 1 } })
        });
      }

      profile.registeredRemote = true;
      saveProfile();
      return true;
    } catch {
      return false;
    }
  }

  async function syncUserToServers() {
    const dbUrl = getDbUrl();
    if (!dbUrl || !profile?.name || !servers.length) return;
    const todayReps = stats.daily[todayStr()] || 0;
    const memberPayload = {
      name: profile.name,
      avatar: profile.avatar || '',
      todayReps,
      totalReps: stats.totalReps || 0,
      updatedAt: { '.sv': 'timestamp' }
    };
    await Promise.allSettled(
      servers.map((s) =>
        fetch(`${dbUrl}/servers/${encodeURIComponent(s.code)}/members/${encodeURIComponent(deviceId)}.json`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(memberPayload)
        })
      )
    );
  }

  // ---------------- IndexedDB Video History ----------------
  function openIDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPutSet(record) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbGetAllSets() {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.createdAt - a.createdAt));
      req.onerror = () => reject(req.error);
    });
  }

  async function idbDeleteSet(id) {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbClearSets() {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function refreshHistoryBadge() {
    try {
      const sets = await idbGetAllSets();
      if (el.menuHistoryBadge) el.menuHistoryBadge.textContent = String(sets.length);
    } catch {}
  }

  async function renderHistoryView() {
    if (!el.historyList) return;
    const sets = await idbGetAllSets().catch(() => []);
    if (el.menuHistoryBadge) el.menuHistoryBadge.textContent = String(sets.length);
    el.historyList.innerHTML = '';
    el.historyEmpty.classList.toggle('hidden', sets.length > 0);
    sets.forEach((s) => {
      const card = document.createElement('div');
      card.className = 'card-item';
      const meta = document.createElement('div');
      meta.className = 'card-meta';
      const d = new Date(s.createdAt);
      meta.innerHTML = `<strong>${s.reps} push-ups</strong><span>${d.toLocaleString()} · ${s.durationSec || 0}s</span>`;
      const actions = document.createElement('div');
      actions.className = 'card-actions';

      if (s.videoBlob) {
        const playBtn = document.createElement('button');
        playBtn.className = 'btn btn-primary btn-sm';
        playBtn.type = 'button';
        playBtn.textContent = 'Watch';
        playBtn.onclick = () => openVideoModal(s);
        actions.appendChild(playBtn);
      }
      const delBtn = document.createElement('button');
      delBtn.className = 'btn btn-ghost btn-sm';
      delBtn.type = 'button';
      delBtn.textContent = 'Delete';
      delBtn.onclick = async () => { await idbDeleteSet(s.id); renderHistoryView(); };
      actions.appendChild(delBtn);

      card.append(meta, actions);
      el.historyList.appendChild(card);
    });
  }

  function openVideoModal(setRec) {
    if (activeModalBlobUrl) URL.revokeObjectURL(activeModalBlobUrl);
    activeModalBlobUrl = URL.createObjectURL(setRec.videoBlob);
    el.videoModalTitle.textContent = `${setRec.reps} Push-ups`;
    el.modalVideoPlayer.src = activeModalBlobUrl;
    el.videoModalMeta.textContent = `${new Date(setRec.createdAt).toLocaleString()} · ${setRec.durationSec || 0}s`;
    el.videoModalActions.innerHTML = '';
    const dl = document.createElement('a');
    dl.href = activeModalBlobUrl;
    dl.download = `pushup365-${setRec.reps}reps.webm`;
    dl.className = 'btn btn-primary btn-sm';
    dl.textContent = 'Download';
    el.videoModalActions.appendChild(dl);
    el.videoModal.classList.remove('hidden');
    el.modalVideoPlayer.play().catch(() => {});
  }

  function closeVideoModal() {
    el.modalVideoPlayer.pause();
    el.modalVideoPlayer.removeAttribute('src');
    if (activeModalBlobUrl) { URL.revokeObjectURL(activeModalBlobUrl); activeModalBlobUrl = ''; }
    el.videoModal.classList.add('hidden');
  }

  // ---------------- Camera Helper (Reliable across Safari, Chrome, Brave) ----------------
  function stopTracks(stream) {
    if (!stream) return;
    stream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
  }

  async function acquireCamera(facing = 'user') {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Camera API unavailable. Make sure this site is opened over HTTPS.');
    }
    const attempts = [
      { video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
      { video: { facingMode: facing }, audio: false },
      { video: true, audio: false }
    ];
    let lastErr = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
          break; // Don't keep retrying when permission itself was denied
        }
      }
    }
    throw lastErr || new Error('Could not open camera.');
  }

  function formatCameraError(err) {
    if (!err) return 'Unable to access the camera.';
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return 'Camera permission was blocked. Allow camera access in your browser site settings, then tap Retry.';
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return 'Camera is currently busy in another app or browser tab. Close it and tap Retry.';
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return 'No camera was found on this device.';
    }
    return err.message || 'Camera failed to start. Check permissions and tap Retry.';
  }

  async function attachStreamToVideo(videoEl, stream) {
    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('webkit-playsinline', '');
    videoEl.setAttribute('muted', '');
    videoEl.setAttribute('autoplay', '');
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.srcObject = stream;

    await new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (!done) { done = true; resolve(); }
      }, 2500);
      videoEl.onloadedmetadata = () => {
        if (!done) { done = true; clearTimeout(timer); resolve(); }
      };
      videoEl.onerror = () => {
        if (!done) { done = true; clearTimeout(timer); reject(new Error('Video stream error')); }
      };
    });

    try { await videoEl.play(); } catch {}
  }

  function drawVideoCover(ctx, videoEl, cw, ch, mirror) {
    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 480;
    const scale = Math.max(cw / vw, ch / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const ox = (cw - dw) / 2;
    const oy = (ch - dh) / 2;

    ctx.save();
    ctx.clearRect(0, 0, cw, ch);
    if (mirror) {
      ctx.translate(cw, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(videoEl, ox, oy, dw, dh);
    } else {
      ctx.drawImage(videoEl, ox, oy, dw, dh);
    }
    ctx.restore();

    return {
      vw, vh, scale, ox, oy, mirror, cw, ch,
      mapPoint(x, y) {
        const cx = ox + x * scale;
        return { x: mirror ? cw - cx : cx, y: oy + y * scale };
      }
    };
  }

  function syncCanvasSize(canvasEl) {
    const rect = canvasEl.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(rect.width * dpr));
    const h = Math.max(2, Math.round(rect.height * dpr));
    if (canvasEl.width !== w || canvasEl.height !== h) {
      canvasEl.width = w;
      canvasEl.height = h;
    }
    return { w, h, dpr };
  }

  // ---------------- TensorFlow MoveNet Loader ----------------
  async function ensureDetector() {
    if (detector) return detector;
    if (detectorPromise) return detectorPromise;
    detectorPromise = (async () => {
      if (!window.tf || !window.poseDetection) {
        throw new Error('Pose AI scripts did not load. Check your internet connection.');
      }
      try {
        await window.tf.setBackend('webgl');
      } catch {
        await window.tf.setBackend('cpu');
      }
      await window.tf.ready();
      const det = await window.poseDetection.createDetector(
        window.poseDetection.SupportedModels.MoveNet,
        {
          modelType: window.poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
          enableSmoothing: true
        }
      );
      detector = det;
      return det;
    })();
    try {
      return await detectorPromise;
    } catch (err) {
      detectorPromise = null;
      throw err;
    }
  }

  // ---------------- Lighting-Tolerant Face Descriptor ----------------
  function kpMap(pose) {
    const map = {};
    if (!pose || !pose.keypoints) return map;
    for (const kp of pose.keypoints) map[kp.name] = kp;
    return map;
  }

  function analyzeFacePoseAndLight(videoEl, map, mirror) {
    const nose = map.nose;
    const lEye = map.left_eye;
    const rEye = map.right_eye;
    if (!nose || !lEye || !rEye || nose.score < 0.35 || lEye.score < 0.35 || rEye.score < 0.35) {
      return { ok: false, msg: 'Look into the camera so your eyes and nose are clearly visible.' };
    }

    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 480;
    const eyeCenterX = (lEye.x + rEye.x) / 2;
    const eyeCenterY = (lEye.y + rEye.y) / 2;
    const dx = lEye.x - rEye.x;
    const dy = lEye.y - rEye.y;
    const eyeDist = Math.hypot(dx, dy);
    if (eyeDist < 10) return { ok: false, msg: 'Move closer to the camera.' };

    const minDim = Math.min(vw, vh);
    const sizeRatio = eyeDist / minDim;
    if (sizeRatio < 0.085) return { ok: false, msg: 'Move closer so your face fills more of the oval.' };
    if (sizeRatio > 0.36) return { ok: false, msg: 'Move back slightly so your full head fits in the oval.' };

    // On-screen centering (so left/right instructions always match what the user sees)
    const nxRatio = mirror ? 1 - nose.x / vw : nose.x / vw;
    const nyRatio = nose.y / vh;
    if (nxRatio < 0.28) return { ok: false, msg: 'Move slightly right to center your face.' };
    if (nxRatio > 0.72) return { ok: false, msg: 'Move slightly left to center your face.' };
    if (nyRatio < 0.20) return { ok: false, msg: 'Lower your head slightly or tilt the camera up.' };
    if (nyRatio > 0.74) return { ok: false, msg: 'Raise your head slightly or tilt the camera down.' };

    // Eye-level rotated ROI crop into 48x48 sample canvas
    const cropSize = eyeDist * 2.35;
    const angle = Math.atan2(dy, dx);
    sampleCtx.save();
    sampleCtx.clearRect(0, 0, 48, 48);
    sampleCtx.translate(24, 24);
    sampleCtx.rotate(-angle);
    sampleCtx.scale(48 / cropSize, 48 / cropSize);
    sampleCtx.translate(-eyeCenterX, -(eyeCenterY + eyeDist * 0.3));
    sampleCtx.drawImage(videoEl, 0, 0, vw, vh);
    sampleCtx.restore();

    const img = sampleCtx.getImageData(0, 0, 48, 48).data;
    const gray = new Float32Array(48 * 48);
    let sum = 0, leftSum = 0, rightSum = 0, overExp = 0;
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 48; x++) {
        const i = (y * 48 + x) * 4;
        const g = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
        gray[y * 48 + x] = g;
        sum += g;
        if (x < 24) leftSum += g; else rightSum += g;
        if (g > 245) overExp++;
      }
    }
    const mean = sum / (48 * 48);
    const leftMean = leftSum / (24 * 48);
    const rightMean = rightSum / (24 * 48);
    const overFrac = overExp / (48 * 48);

    // Exact lighting diagnostics
    if (mean < 42) {
      return { ok: false, msg: 'Too dark — turn on a light or face a window.' };
    }
    if (mean > 220 || overFrac > 0.38) {
      return { ok: false, msg: 'Too bright — step away from direct glare or lower screen brightness.' };
    }
    if (Math.abs(leftMean - rightMean) > 56) {
      return { ok: false, msg: 'Uneven light on one side — turn so light hits your whole face evenly.' };
    }

    // Compute screen-space yaw for straight/left/right steps
    const screenNoseOff = (mirror ? (eyeCenterX - nose.x) : (nose.x - eyeCenterX)) / eyeDist;

    // Illumination-invariant descriptor (local contrast + 6x6 gradient orientation histogram)
    const descriptor = computeLightingInvariantDescriptor(gray, eyeDist, lEye, rEye, nose);
    return { ok: true, screenYaw: screenNoseOff, descriptor, lightMean: mean };
  }

  function computeLightingInvariantDescriptor(gray, eyeDist, lEye, rEye, nose) {
    const N = 48;
    // 1. Box-blur local shading (radius 4) and subtract to cancel room lighting color/intensity
    const norm = new Float32Array(N * N);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let s = 0, c = 0;
        const y0 = Math.max(0, y - 4), y1 = Math.min(N - 1, y + 4);
        const x0 = Math.max(0, x - 4), x1 = Math.min(N - 1, x + 4);
        for (let yy = y0; yy <= y1; yy += 2) {
          for (let xx = x0; xx <= x1; xx += 2) {
            s += gray[yy * N + xx];
            c++;
          }
        }
        norm[y * N + x] = gray[y * N + x] - s / c;
      }
    }

    // 2. Pooled 12x12 local-contrast grid (resists Brave pixel noise)
    const luma = [];
    for (let by = 0; by < 12; by++) {
      for (let bx = 0; bx < 12; bx++) {
        let s = 0;
        for (let dy = 0; dy < 4; dy++) {
          for (let dx = 0; dx < 4; dx++) {
            s += norm[(by * 4 + dy) * N + (bx * 4 + dx)];
          }
        }
        luma.push(s / 16);
      }
    }
    l2Normalize(luma);

    // 3. 6x6 spatial grid x 8 orientation bins gradient histogram
    const grad = new Array(6 * 6 * 8).fill(0);
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const gx = norm[y * N + (x + 1)] - norm[y * N + (x - 1)];
        const gy = norm[(y + 1) * N + x] - norm[(y - 1) * N + x];
        const mag = Math.hypot(gx, gy);
        if (mag < 1e-3) continue;
        let ang = Math.atan2(gy, gx) + Math.PI; // 0 .. 2pi
        const bin = Math.min(7, Math.floor((ang / (2 * Math.PI)) * 8));
        const cellX = Math.min(5, Math.floor(x / 8));
        const cellY = Math.min(5, Math.floor(y / 8));
        grad[(cellY * 6 + cellX) * 8 + bin] += mag;
      }
    }
    l2Normalize(grad);

    // 4. Eye-to-nose geometry ratio
    const eyeMidY = (lEye.y + rEye.y) / 2;
    const noseDrop = Math.max(0.05, Math.min(1.6, (nose.y - eyeMidY) / eyeDist));

    return { luma, grad, geo: [noseDrop] };
  }

  function l2Normalize(arr) {
    let ss = 0;
    for (let i = 0; i < arr.length; i++) ss += arr[i] * arr[i];
    const inv = ss > 1e-9 ? 1 / Math.sqrt(ss) : 0;
    for (let i = 0; i < arr.length; i++) arr[i] *= inv;
  }

  function cosine(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let d = 0;
    for (let i = 0; i < a.length; i++) d += a[i] * b[i];
    return d;
  }

  function averageDescriptors(list) {
    const luma = new Array(list[0].luma.length).fill(0);
    const grad = new Array(list[0].grad.length).fill(0);
    let geo0 = 0;
    for (const d of list) {
      for (let i = 0; i < luma.length; i++) luma[i] += d.luma[i];
      for (let i = 0; i < grad.length; i++) grad[i] += d.grad[i];
      geo0 += d.geo[0];
    }
    l2Normalize(luma);
    l2Normalize(grad);
    return { luma, grad, geo: [geo0 / list.length] };
  }

  function compareFaceToTemplates(desc, templates) {
    if (!templates || !templates.length) return 0;
    let best = 0;
    for (const tpl of templates) {
      const gradSim = Math.max(0, cosine(desc.grad, tpl.grad));
      const lumaSim = Math.max(0, cosine(desc.luma, tpl.luma));
      const geoDiff = Math.abs((desc.geo?.[0] || 0.6) - (tpl.geo?.[0] || 0.6));
      const geoSim = Math.max(0, 1 - geoDiff * 2.2);
      const score = 0.56 * gradSim + 0.32 * lumaSim + 0.12 * geoSim;
      if (score > best) best = score;
    }
    return best;
  }

  // ---------------- Full-Body Detection & Calibration ----------------
  function checkFullBody(map, vw, vh) {
    const good = (name, min = 0.28) => map[name] && map[name].score >= min;
    const zones = {
      head: good('nose', 0.25) || good('left_eye', 0.25) || good('right_eye', 0.25),
      shoulders: good('left_shoulder', 0.28) && good('right_shoulder', 0.28),
      arms: (good('left_elbow', 0.25) && good('left_wrist', 0.22)) || (good('right_elbow', 0.25) && good('right_wrist', 0.22)),
      hips: good('left_hip', 0.26) || good('right_hip', 0.26),
      knees: good('left_knee', 0.25) || good('right_knee', 0.25),
      ankles: good('left_ankle', 0.24) || good('right_ankle', 0.24)
    };

    const missing = [];
    if (!zones.head) missing.push('head');
    if (!zones.shoulders) missing.push('shoulders');
    if (!zones.arms) missing.push('arms');
    if (!zones.hips) missing.push('hips');
    if (!zones.knees) missing.push('knees');
    if (!zones.ankles) missing.push('ankles');

    // Also verify head & ankles aren't right against the clipped frame edge
    let edgeHint = '';
    if (zones.head && map.nose && map.nose.y < vh * 0.04) edgeHint = 'Move camera slightly back — head is touching top edge.';
    if (zones.ankles) {
      const ay = Math.max(map.left_ankle?.y || 0, map.right_ankle?.y || 0);
      if (ay > vh * 0.96) edgeHint = 'Step back slightly so your feet stay clearly inside the frame.';
    }

    const allOk = missing.length === 0 && !edgeHint;
    let msg = '';
    if (allOk) {
      msg = 'Full body locked — hold still!';
    } else if (edgeHint) {
      msg = edgeHint;
    } else {
      msg = `Step back — can't see your ${missing.slice(0, 3).join(', ')}.`;
    }

    let metrics = null;
    if (allOk) {
      const dist = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0);
      const torsoL = dist(map.left_shoulder, map.left_hip);
      const torsoR = dist(map.right_shoulder, map.right_hip);
      const upperL = dist(map.left_shoulder, map.left_elbow);
      const upperR = dist(map.right_shoulder, map.right_elbow);
      metrics = {
        torsoLen: Math.max(24, (torsoL + torsoR) / (torsoL && torsoR ? 2 : 1)),
        upperArmLen: Math.max(16, (upperL + upperR) / (upperL && upperR ? 2 : 1))
      };
    }

    return { allOk, zones, missing, msg, metrics };
  }

  function updateZoneChips(chipMap, zones) {
    Object.keys(chipMap).forEach((k) => {
      if (chipMap[k]) chipMap[k].classList.toggle('ok', Boolean(zones && zones[k]));
    });
  }

  function jointAngle(a, b, c) {
    if (!a || !b || !c) return 180;
    const abx = a.x - b.x, aby = a.y - b.y;
    const cbx = c.x - b.x, cby = c.y - b.y;
    const mag = Math.hypot(abx, aby) * Math.hypot(cbx, cby);
    if (mag < 1e-6) return 180;
    const cos = Math.max(-1, Math.min(1, (abx * cbx + aby * cby) / mag));
    return (Math.acos(cos) * 180) / Math.PI;
  }

  // ---------------- Canvas Overlays ----------------
  function drawFaceGuide(ctx, cw, ch, color = 'rgba(56,211,159,0.75)', arrowDir = 0) {
    const cx = cw / 2;
    const cy = ch * 0.48;
    const rx = Math.min(cw, ch) * 0.27;
    const ry = rx * 1.28;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3, cw * 0.007);
    ctx.setLineDash([12, 8]);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    if (arrowDir !== 0) {
      const ax = cx + arrowDir * (rx + 28);
      ctx.fillStyle = '#38d39f';
      ctx.beginPath();
      ctx.moveTo(ax + arrowDir * 24, cy);
      ctx.lineTo(ax - arrowDir * 6, cy - 18);
      ctx.lineTo(ax - arrowDir * 6, cy + 18);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  function drawSkeleton(ctx, pose, mapping, color = '#38d39f') {
    if (!pose || !pose.keypoints) return;
    const pairs = [
      ['left_shoulder', 'right_shoulder'], ['left_shoulder', 'left_elbow'], ['left_elbow', 'left_wrist'],
      ['right_shoulder', 'right_elbow'], ['right_elbow', 'right_wrist'],
      ['left_shoulder', 'left_hip'], ['right_shoulder', 'right_hip'], ['left_hip', 'right_hip'],
      ['left_hip', 'left_knee'], ['left_knee', 'left_ankle'], ['right_hip', 'right_knee'], ['right_knee', 'right_ankle']
    ];
    const map = kpMap(pose);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    for (const [a, b] of pairs) {
      if (map[a]?.score >= 0.25 && map[b]?.score >= 0.25) {
        const p1 = mapping.mapPoint(map[a].x, map[a].y);
        const p2 = mapping.mapPoint(map[b].x, map[b].y);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }
    }
    ctx.fillStyle = '#fff';
    for (const kp of pose.keypoints) {
      if (kp.score >= 0.25) {
        const p = mapping.mapPoint(kp.x, kp.y);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  function drawFullBodyFrame(ctx, cw, ch, ok) {
    ctx.save();
    ctx.strokeStyle = ok ? '#38d39f' : 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 4;
    ctx.setLineDash([14, 10]);
    ctx.strokeRect(cw * 0.08, ch * 0.14, cw * 0.84, ch * 0.72);
    ctx.restore();
  }

  // ---------------- Onboarding Flow ----------------
  function showOnboarding(recalibrateMode = null) {
    stopMainCamera();
    obRecalibrateOnly = recalibrateMode;
    el.onboardingScreen.classList.remove('hidden');
    if (recalibrateMode === 'face') {
      draftName = profile.name;
      showOnboardingStep(2);
    } else if (recalibrateMode === 'body') {
      draftName = profile.name;
      draftFaceTemplates = profile.faceTemplates;
      showOnboardingStep(3);
    } else {
      el.obNameInput.value = draftName || profile?.name || '';
      showOnboardingStep(1);
    }
  }

  function showOnboardingStep(step) {
    stopOnboardingScan();
    el.obStep1.classList.toggle('hidden', step !== 1);
    el.obStep2.classList.toggle('hidden', step !== 2);
    el.obStep3.classList.toggle('hidden', step !== 3);
    el.obDot1.classList.toggle('active', step === 1);
    el.obDot2.classList.toggle('active', step === 2);
    el.obDot3.classList.toggle('active', step === 3);

    if (step === 2) {
      obFaceStage = 0;
      obFaceBuffers = [[], [], []];
      updateFaceStepBadges();
      setProgressBar(el.obFaceBarFill, 0);
      el.obFacePill.textContent = 'Tap Start Face Scan';
      el.obFaceInstructions.textContent = 'Step 1 of 3: Look straight at the camera in even light.';
      el.obStartFaceScanBtn.textContent = 'Start Face Scan';
    }
    if (step === 3) {
      obBodySamples = [];
      obBodyHoldStart = 0;
      updateZoneChips(el.obZoneChips, null);
      setProgressBar(el.obBodyBarFill, 0);
      el.obBodyPill.textContent = 'Tap Start Body Scan';
      el.obBodyInstructions.textContent = 'Step back so your whole body from head to ankles fits in the box.';
      el.obStartBodyScanBtn.textContent = 'Start Body Scan';
    }
  }

  function updateFaceStepBadges() {
    el.obFaceBadges.forEach((b, i) => {
      b.classList.toggle('done', i < obFaceStage);
      b.classList.toggle('active', i === obFaceStage);
    });
  }

  function stopOnboardingScan() {
    obRunning = false;
    obSessionId++;
    obMode = null;
    stopTracks(obStream);
    obStream = null;
    if (el.obFaceVideo) el.obFaceVideo.srcObject = null;
    if (el.obBodyVideo) el.obBodyVideo.srcObject = null;
  }

  async function startOnboardingScan(mode) {
    stopOnboardingScan();
    await sleep(150);
    const session = ++obSessionId;
    obMode = mode;
    obRunning = true;

    const videoEl = mode === 'face' ? el.obFaceVideo : el.obBodyVideo;
    const canvasEl = mode === 'face' ? el.obFaceCanvas : el.obBodyCanvas;
    const pillEl = mode === 'face' ? el.obFacePill : el.obBodyPill;
    const guideEl = mode === 'face' ? el.obFaceInstructions : el.obBodyInstructions;

    pillEl.textContent = 'Opening camera...';
    try {
      const stream = await acquireCamera('user');
      if (session !== obSessionId || !obRunning) { stopTracks(stream); return; }
      obStream = stream;
      await attachStreamToVideo(videoEl, stream);
      pillEl.textContent = 'Loading AI...';
      // Start drawing live frames immediately while detector finishes loading
      const drawLoop = async () => {
        if (session !== obSessionId || !obRunning) return;
        const { w, h } = syncCanvasSize(canvasEl);
        const ctx = canvasEl.getContext('2d');
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          const mapping = drawVideoCover(ctx, videoEl, w, h, true);
          let pose = null;
          if (detector) {
            try {
              const poses = await detector.estimatePoses(videoEl, { flipHorizontal: false });
              pose = poses[0] || null;
            } catch {}
          }
          if (mode === 'face') {
            handleObFaceFrame(ctx, w, h, videoEl, pose, mapping);
          } else {
            handleObBodyFrame(ctx, w, h, videoEl, pose, mapping);
          }
        }
        if (session === obSessionId && obRunning) requestAnimationFrame(drawLoop);
      };
      requestAnimationFrame(drawLoop);

      await ensureDetector();
      if (session === obSessionId && obRunning) {
        pillEl.textContent = mode === 'face' ? 'Look at camera' : 'Step back fully';
      }
    } catch (err) {
      if (session !== obSessionId) return;
      pillEl.textContent = 'Camera error';
      guideEl.textContent = formatCameraError(err);
      stopOnboardingScan();
    }
  }

  function handleObFaceFrame(ctx, w, h, videoEl, pose) {
    const targetPrompts = [
      'Step 1 of 3: Look straight at the camera.',
      'Step 2 of 3: Slowly turn your head slightly LEFT.',
      'Step 3 of 3: Slowly turn your head slightly RIGHT.'
    ];
    const arrowDir = obFaceStage === 1 ? -1 : obFaceStage === 2 ? 1 : 0;

    if (!detector || !pose) {
      drawFaceGuide(ctx, w, h, 'rgba(255,255,255,0.45)', arrowDir);
      return;
    }

    const res = analyzeFacePoseAndLight(videoEl, kpMap(pose), true);
    if (!res.ok) {
      drawFaceGuide(ctx, w, h, '#f59e0b', arrowDir);
      el.obFacePill.textContent = 'Adjust position / light';
      el.obFaceInstructions.textContent = res.msg;
      return;
    }

    // Check head angle matches current stage
    const yaw = res.screenYaw;
    let angleOk = false;
    let hint = '';
    if (obFaceStage === 0) {
      angleOk = Math.abs(yaw) <= 0.16;
      if (!angleOk) hint = yaw < 0 ? 'Turn slightly back right to face straight ahead.' : 'Turn slightly back left to face straight ahead.';
    } else if (obFaceStage === 1) {
      angleOk = yaw <= -0.14 && yaw >= -0.62;
      if (!angleOk) hint = yaw > -0.14 ? 'Turn your head a bit more to the LEFT.' : 'Too far — turn slightly back toward center.';
    } else {
      angleOk = yaw >= 0.14 && yaw <= 0.62;
      if (!angleOk) hint = yaw < 0.14 ? 'Turn your head a bit more to the RIGHT.' : 'Too far — turn slightly back toward center.';
    }

    if (!angleOk) {
      drawFaceGuide(ctx, w, h, '#f59e0b', arrowDir);
      el.obFacePill.textContent = targetPrompts[obFaceStage].split(':')[0];
      el.obFaceInstructions.textContent = hint;
      return;
    }

    drawFaceGuide(ctx, w, h, '#38d39f', 0);
    obFaceBuffers[obFaceStage].push(res.descriptor);
    const needed = 6;
    const doneSteps = obFaceStage + Math.min(1, obFaceBuffers[obFaceStage].length / needed);
    setProgressBar(el.obFaceBarFill, (doneSteps / 3) * 100);
    el.obFacePill.textContent = `Capturing... ${Math.round((obFaceBuffers[obFaceStage].length / needed) * 100)}%`;
    el.obFaceInstructions.textContent = 'Great light and angle — hold still!';

    if (obFaceBuffers[obFaceStage].length >= needed) {
      obFaceStage++;
      updateFaceStepBadges();
      if (obFaceStage >= 3) {
        draftFaceTemplates = obFaceBuffers.map(averageDescriptors);
        stopOnboardingScan();
        if (obRecalibrateOnly === 'face') {
          profile.faceTemplates = draftFaceTemplates;
          saveProfile();
          el.onboardingScreen.classList.add('hidden');
          obRecalibrateOnly = null;
        } else {
          showOnboardingStep(3);
        }
      } else {
        el.obFaceInstructions.textContent = targetPrompts[obFaceStage];
      }
    }
  }

  function handleObBodyFrame(ctx, w, h, videoEl, pose, mapping) {
    if (!detector || !pose) {
      drawFullBodyFrame(ctx, w, h, false);
      return;
    }
    const res = checkFullBody(kpMap(pose), videoEl.videoWidth || 640, videoEl.videoHeight || 480);
    updateZoneChips(el.obZoneChips, res.zones);
    drawFullBodyFrame(ctx, w, h, res.allOk);
    drawSkeleton(ctx, pose, mapping, res.allOk ? '#38d39f' : '#f59e0b');
    el.obBodyInstructions.textContent = res.msg;

    if (!res.allOk) {
      obBodyHoldStart = 0;
      setProgressBar(el.obBodyBarFill, 0);
      el.obBodyPill.textContent = `Missing: ${res.missing.length || 'framing'}`;
      return;
    }

    if (!obBodyHoldStart) obBodyHoldStart = performance.now();
    if (res.metrics) obBodySamples.push(res.metrics);
    const pct = Math.min(100, ((performance.now() - obBodyHoldStart) / 1500) * 100);
    setProgressBar(el.obBodyBarFill, pct);
    el.obBodyPill.textContent = `Hold still... ${Math.round(pct)}%`;

    if (pct >= 100) {
      const avg = (k) => obBodySamples.reduce((a, b) => a + b[k], 0) / Math.max(1, obBodySamples.length);
      draftBodyBaseline = { torsoLen: avg('torsoLen'), upperArmLen: avg('upperArmLen') };
      stopOnboardingScan();

      if (obRecalibrateOnly === 'body') {
        profile.bodyBaseline = draftBodyBaseline;
        saveProfile();
        el.onboardingScreen.classList.add('hidden');
        obRecalibrateOnly = null;
        return;
      }

      // Complete Registration
      profile = {
        name: draftName.trim(),
        avatar: profile?.avatar || '',
        faceTemplates: draftFaceTemplates || profile?.faceTemplates || null,
        bodyBaseline: draftBodyBaseline,
        registeredRemote: Boolean(profile?.registeredRemote)
      };
      saveProfile();
      el.onboardingScreen.classList.add('hidden');
      registerUserInFirebase(false);
    }
  }

  // ---------------- Main Workout Camera Flow ----------------
  function enterFullscreen() {
    el.cameraStage.classList.add('fullscreen-active');
    document.body.classList.add('no-scroll');
    el.idleOverlay.classList.add('hidden');
    el.cameraErrorBox.classList.add('hidden');
    el.fsTopHud.classList.remove('hidden');
    el.fsControls.classList.remove('hidden');
  }

  function exitFullscreen() {
    el.cameraStage.classList.remove('fullscreen-active');
    document.body.classList.remove('no-scroll');
    el.idleOverlay.classList.remove('hidden');
    el.fsTopHud.classList.add('hidden');
    el.fsControls.classList.add('hidden');
    el.postureBanner.classList.add('hidden');
    el.countdownOverlay.classList.add('hidden');
    el.repFlashOverlay.classList.add('hidden');
    el.retryCheckBtn.classList.add('hidden');
    el.bodyZoneHud.classList.add('hidden');
  }

  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    } catch {}
  }

  function releaseWakeLock() {
    if (wakeLock) { try { wakeLock.release(); } catch {} wakeLock = null; }
  }

  function startRecording(stream) {
    recordedChunks = [];
    setStartTime = Date.now();
    try {
      const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
        .find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
      mediaRecorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) recordedChunks.push(e.data); };
      mediaRecorder.start(500);
    } catch {
      mediaRecorder = null;
    }
  }

  function stopRecordingBlob() {
    return new Promise((resolve) => {
      if (!mediaRecorder || mediaRecorder.state === 'inactive') {
        resolve(recordedChunks.length ? new Blob(recordedChunks, { type: 'video/webm' }) : null);
        return;
      }
      mediaRecorder.onstop = () => {
        const blob = recordedChunks.length ? new Blob(recordedChunks, { type: mediaRecorder.mimeType || 'video/webm' }) : null;
        mediaRecorder = null;
        resolve(blob);
      };
      try { mediaRecorder.stop(); } catch { resolve(null); }
    });
  }

  async function startMainCamera(keepVerified = false) {
    if (isStartingCamera || isRunning) return;
    if (!profile || !profile.faceTemplates || !profile.bodyBaseline) {
      showOnboarding();
      return;
    }

    isStartingCamera = true;
    const session = ++cameraSessionId;

    try {
      stopOnboardingScan();
      stopTracks(activeStream);
      activeStream = null;
      await sleep(150);

      enterFullscreen();
      el.fsHudPhase.textContent = keepVerified ? 'Full-Body Check' : 'Face Check';
      setStatusText('Starting camera...');
      el.retryCheckBtn.classList.add('hidden');
      setProgressBar(el.verifyBarFill, 0);

      const stream = await acquireCamera(preferredFacing);
      if (session !== cameraSessionId) { stopTracks(stream); return; }

      activeStream = stream;
      await attachStreamToVideo(el.video, stream);
      if (session !== cameraSessionId) return;

      isRunning = true;
      currentSetReps = 0;
      repState = 'up';
      repMinElbow = 180;
      repBaseShoulderY = null;
      faceMatchHits = 0;
      bodyHoldStartMs = 0;
      sessionBodyCal = null;
      updateStatsUI();

      if (keepVerified && faceLockedVerified) {
        enterBodyCheckPhase();
      } else {
        faceLockedVerified = false;
        phase = 'face_check';
        faceCheckStartMs = performance.now();
        el.verifyBarWrap.classList.remove('hidden');
        el.bodyZoneHud.classList.add('hidden');
        setStatusText('Look straight at the camera');
      }

      if (autoSave) startRecording(stream);
      requestWakeLock();

      // Render live video immediately on canvas even while MoveNet loads
      loopMain(session);

      ensureDetector().catch((err) => {
        if (session === cameraSessionId && isRunning) {
          setStatusText(err.message || 'Could not load AI detector.');
          el.retryCheckBtn.classList.remove('hidden');
        }
      });
    } catch (err) {
      if (session !== cameraSessionId) return;
      el.fsTopHud.classList.add('hidden');
      el.fsControls.classList.remove('hidden');
      el.cameraErrorText.textContent = formatCameraError(err);
      el.cameraErrorBox.classList.remove('hidden');
    } finally {
      isStartingCamera = false;
    }
  }

  function enterBodyCheckPhase() {
    phase = 'body_check';
    bodyHoldStartMs = 0;
    el.fsHudPhase.textContent = 'Full-Body Check';
    el.verifyBarWrap.classList.remove('hidden');
    el.bodyZoneHud.classList.remove('hidden');
    el.retryCheckBtn.classList.add('hidden');
    setProgressBar(el.verifyBarFill, 0);
    setStatusText('Step back so your full body fits in frame');
  }

  function startCountdownPhase() {
    phase = 'countdown';
    el.fsHudPhase.textContent = 'Get Ready';
    el.verifyBarWrap.classList.add('hidden');
    el.bodyZoneHud.classList.add('hidden');
    el.countdownOverlay.classList.remove('hidden');
    let n = 3;
    el.countdownNumber.textContent = String(n);
    setStatusText('Get in push-up position');

    clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      n--;
      if (n > 0) {
        el.countdownNumber.textContent = String(n);
      } else if (n === 0) {
        el.countdownNumber.textContent = 'GO!';
      } else {
        clearInterval(countdownTimer);
        el.countdownOverlay.classList.add('hidden');
        phase = 'counting';
        el.fsHudPhase.textContent = 'Counting';
        setStatusText('Start push-ups');
      }
    }, 850);
  }

  function flashRep(num) {
    clearTimeout(repFlashTimer);
    el.repFlashNumber.textContent = String(num);
    el.repFlashOverlay.classList.remove('hidden');
    repFlashTimer = setTimeout(() => el.repFlashOverlay.classList.add('hidden'), 650);
  }

  async function loopMain(session) {
    if (!isRunning || session !== cameraSessionId) return;
    const { w, h } = syncCanvasSize(el.canvas);
    const ctx = el.canvas.getContext('2d');
    const mirror = preferredFacing === 'user';

    if (el.video.readyState >= 2 && el.video.videoWidth > 0) {
      const mapping = drawVideoCover(ctx, el.video, w, h, mirror);
      let pose = null;
      if (detector) {
        try {
          const poses = await detector.estimatePoses(el.video, { flipHorizontal: false });
          pose = poses[0] || null;
        } catch {}
      }

      if (!detector) {
        setStatusText('Loading pose AI...');
        if (phase === 'face_check') drawFaceGuide(ctx, w, h, 'rgba(255,255,255,0.4)');
      } else if (phase === 'face_check') {
        handleMainFaceCheck(ctx, w, h, pose, mirror);
      } else if (phase === 'body_check') {
        handleMainBodyCheck(ctx, w, h, pose, mapping);
      } else if (phase === 'countdown') {
        drawSkeleton(ctx, pose, mapping, '#38d39f');
      } else if (phase === 'counting') {
        handlePushupCounting(ctx, pose, mapping);
      }
    }

    if (isRunning && session === cameraSessionId) {
      rafId = requestAnimationFrame(() => loopMain(session));
    }
  }

  // Face check ONLY runs during the first few seconds after starting video
  function handleMainFaceCheck(ctx, w, h, pose, mirror) {
    const elapsed = performance.now() - faceCheckStartMs;
    if (elapsed > FACE_CHECK_MAX_MS && faceMatchHits < 3) {
      phase = 'face_timeout';
      drawFaceGuide(ctx, w, h, '#ef4444');
      setStatusText('Could not verify face in time. Adjust lighting & try again.');
      el.retryCheckBtn.classList.remove('hidden');
      return;
    }

    if (!pose) {
      drawFaceGuide(ctx, w, h, 'rgba(255,255,255,0.45)');
      setStatusText('Look straight at the camera');
      return;
    }

    const res = analyzeFacePoseAndLight(el.video, kpMap(pose), mirror);
    if (!res.ok) {
      drawFaceGuide(ctx, w, h, '#f59e0b');
      setStatusText(res.msg);
      return;
    }

    const score = compareFaceToTemplates(res.descriptor, profile.faceTemplates);
    const pct = Math.min(100, (faceMatchHits / 3) * 100);
    setProgressBar(el.verifyBarFill, pct);

    if (score >= FACE_MATCH_THRESHOLD) {
      faceMatchHits++;
      drawFaceGuide(ctx, w, h, '#38d39f');
      setStatusText('Verifying face... hold still');
      if (faceMatchHits >= 3) {
        // Verified! Face recognition stops for the rest of this workout session.
        faceLockedVerified = true;
        setProgressBar(el.verifyBarFill, 100);
        setStatusText('Face verified! Now step back...');
        phase = 'face_done';
        setTimeout(() => {
          if (isRunning && phase === 'face_done') enterBodyCheckPhase();
        }, 650);
      }
    } else {
      faceMatchHits = Math.max(0, faceMatchHits - 1);
      drawFaceGuide(ctx, w, h, '#f59e0b');
      setStatusText('Face not matched — look straight ahead in even light');
    }
  }

  function handleMainBodyCheck(ctx, w, h, pose, mapping) {
    if (!pose) {
      drawFullBodyFrame(ctx, w, h, false);
      return;
    }
    const res = checkFullBody(kpMap(pose), el.video.videoWidth || 640, el.video.videoHeight || 480);
    updateZoneChips(el.hzChips, res.zones);
    drawFullBodyFrame(ctx, w, h, res.allOk);
    drawSkeleton(ctx, pose, mapping, res.allOk ? '#38d39f' : '#f59e0b');
    setStatusText(res.msg);

    if (!res.allOk) {
      bodyHoldStartMs = 0;
      setProgressBar(el.verifyBarFill, 0);
      return;
    }

    if (!bodyHoldStartMs) bodyHoldStartMs = performance.now();
    const pct = Math.min(100, ((performance.now() - bodyHoldStartMs) / BODY_HOLD_MS) * 100);
    setProgressBar(el.verifyBarFill, pct);

    if (pct >= 100) {
      sessionBodyCal = res.metrics || profile.bodyBaseline;
      startCountdownPhase();
    }
  }

  function handlePushupCounting(ctx, pose, mapping) {
    if (!pose) {
      el.postureBanner.textContent = 'Body lost — stay fully in frame';
      el.postureBanner.classList.remove('hidden');
      return;
    }

    const map = kpMap(pose);
    // Pick the better-visible side (left or right) for side/diagonal views
    const leftConf = (map.left_shoulder?.score || 0) + (map.left_elbow?.score || 0) + (map.left_wrist?.score || 0);
    const rightConf = (map.right_shoulder?.score || 0) + (map.right_elbow?.score || 0) + (map.right_wrist?.score || 0);
    const side = leftConf >= rightConf ? 'left' : 'right';

    const sh = map[`${side}_shoulder`];
    const elB = map[`${side}_elbow`];
    const wr = map[`${side}_wrist`];
    const hip = map[`${side}_hip`];
    const knee = map[`${side}_knee`];

    drawSkeleton(ctx, pose, mapping, repState === 'down' ? '#22c55e' : '#38d39f');

    if (!sh || !elB || !wr || sh.score < 0.28 || elB.score < 0.25 || wr.score < 0.22) {
      el.postureBanner.textContent = 'Keep shoulders, elbows, and hands visible';
      el.postureBanner.classList.remove('hidden');
      return;
    }

    const elbowAng = jointAngle(sh, elB, wr);
    const torsoLen = sessionBodyCal?.torsoLen || profile?.bodyBaseline?.torsoLen || 90;

    // Optional plank form hint
    if (hip?.score > 0.25 && knee?.score > 0.25) {
      const bodyLine = jointAngle(sh, hip, knee);
      if (bodyLine < 138) {
        el.postureBanner.textContent = 'Keep your back and hips straighter';
        el.postureBanner.classList.remove('hidden');
      } else {
        el.postureBanner.classList.add('hidden');
      }
    } else {
      el.postureBanner.classList.add('hidden');
    }

    if (repBaseShoulderY === null || (repState === 'up' && elbowAng > 154)) {
      repBaseShoulderY = sh.y;
    }
    const drop = sh.y - repBaseShoulderY;

    if (repState === 'up') {
      if (elbowAng < 108 && drop > torsoLen * 0.14) {
        repState = 'down';
        repMinElbow = elbowAng;
        setStatusText('Down — push back up!');
      } else {
        repMinElbow = Math.min(repMinElbow, elbowAng);
        setStatusText(`Lower down (${Math.round(elbowAng)}°)`);
      }
    } else {
      repMinElbow = Math.min(repMinElbow, elbowAng);
      if (elbowAng > 148 && drop < torsoLen * 0.12) {
        currentSetReps++;
        repState = 'up';
        repMinElbow = 180;
        repBaseShoulderY = sh.y;
        updateStatsUI();
        flashRep(currentSetReps);
        setStatusText(`Rep ${currentSetReps}!`);
      }
    }
  }

  async function saveCurrentSet(stopAfter = false) {
    const reps = currentSetReps;
    const durationSec = Math.max(1, Math.round((Date.now() - setStartTime) / 1000));
    const blob = autoSave ? await stopRecordingBlob() : null;

    if (reps > 0) {
      const d = todayStr();
      stats.daily[d] = (stats.daily[d] || 0) + reps;
      stats.totalReps = (stats.totalReps || 0) + reps;
      saveStats();

      if (autoSave) {
        await idbPutSet({
          id: 'set_' + Date.now(),
          reps,
          durationSec,
          createdAt: Date.now(),
          videoBlob: blob
        }).catch(() => {});
        await refreshHistoryBadge();
      }
      registerUserInFirebase(true);
      syncUserToServers();
      currentSetReps = 0;
      updateStatsUI();
    }

    if (stopAfter) {
      stopMainCamera();
    } else if (isRunning && activeStream && autoSave) {
      startRecording(activeStream);
      setStatusText(`Saved ${reps} reps!`);
    }
  }

  function stopMainCamera() {
    isRunning = false;
    isStartingCamera = false;
    cameraSessionId++;
    phase = 'idle';
    faceLockedVerified = false;
    clearInterval(countdownTimer);
    clearTimeout(repFlashTimer);
    cancelAnimationFrame(rafId);
    stopTracks(activeStream);
    activeStream = null;
    if (el.video) el.video.srcObject = null;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try { mediaRecorder.stop(); } catch {}
    }
    mediaRecorder = null;
    releaseWakeLock();
    exitFullscreen();
    updateStatsUI();
  }

  // ---------------- Servers / Friends ----------------
  function genCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  async function createServer() {
    const dbUrl = getDbUrl();
    const name = el.createServerNameInput.value.trim();
    if (!dbUrl) { el.createServerMsg.textContent = 'Cloud sync is not configured yet.'; return; }
    if (!name) { el.createServerMsg.textContent = 'Enter a group name.'; return; }
    const code = genCode();
    try {
      await fetch(`${dbUrl}/servers/${code}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, createdAt: { '.sv': 'timestamp' }, createdBy: deviceId })
      });
      servers.push({ code, name });
      saveJSON(KEYS.SERVERS, servers);
      await syncUserToServers();
      el.createServerNameInput.value = '';
      el.createServerMsg.textContent = `Created! Share code: ${code}`;
      updateStatsUI();
    } catch {
      el.createServerMsg.textContent = 'Could not create server. Try again.';
    }
  }

  async function joinServer() {
    const dbUrl = getDbUrl();
    const code = el.joinCodeInput.value.trim().toUpperCase();
    if (!dbUrl) { el.joinStatusMsg.textContent = 'Cloud sync is not configured yet.'; return; }
    if (!code) { el.joinStatusMsg.textContent = 'Enter a code.'; return; }
    try {
      const res = await fetch(`${dbUrl}/servers/${encodeURIComponent(code)}.json`, { cache: 'no-store' });
      const data = await res.json();
      if (!data) { el.joinStatusMsg.textContent = 'Server not found.'; return; }
      if (!servers.some((s) => s.code === code)) {
        servers.push({ code, name: data.name || code });
        saveJSON(KEYS.SERVERS, servers);
      }
      await syncUserToServers();
      el.joinCodeInput.value = '';
      el.joinStatusMsg.textContent = `Joined ${data.name || code}!`;
      updateStatsUI();
    } catch {
      el.joinStatusMsg.textContent = 'Could not join server.';
    }
  }

  async function renderFriendsView() {
    el.friendsServerList.innerHTML = '';
    if (!servers.length) {
      el.friendsEmpty.classList.remove('hidden');
      return;
    }
    el.friendsEmpty.classList.add('hidden');
    const dbUrl = getDbUrl();

    for (const s of servers) {
      const card = document.createElement('div');
      card.className = 'server-card';
      const head = document.createElement('div');
      head.className = 'server-head';
      head.innerHTML = `<strong>${s.name}</strong><span class="badge">${s.code}</span>`;
      card.appendChild(head);

      if (dbUrl) {
        try {
          const res = await fetch(`${dbUrl}/servers/${encodeURIComponent(s.code)}/members.json`, { cache: 'no-store' });
          const membersObj = (await res.json()) || {};
          const rows = Object.values(membersObj).sort((a, b) => (b.todayReps || 0) - (a.todayReps || 0));
          rows.forEach((m) => {
            const row = document.createElement('div');
            row.className = 'member-row';
            const left = document.createElement('div');
            left.className = 'member-left';
            const av = document.createElement('span');
            av.className = 'avatar avatar-md';
            renderAvatarInto(av, m.name, m.avatar);
            const nm = document.createElement('strong');
            nm.textContent = m.name || 'Athlete';
            left.append(av, nm);
            const score = document.createElement('span');
            score.className = 'muted';
            score.textContent = `${m.todayReps || 0} today · ${m.totalReps || 0} total`;
            row.append(left, score);
            card.appendChild(row);
          });
        } catch {}
      }
      el.friendsServerList.appendChild(card);
    }
  }

  // ---------------- Profile Picture Upload (resized 160x160 JPEG) ----------------
  function processAvatarFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 160;
        c.height = 160;
        const ctx = c.getContext('2d');
        const size = Math.min(img.width, img.height);
        const sx = (img.width - size) / 2;
        const sy = (img.height - size) / 2;
        ctx.drawImage(img, sx, sy, size, size, 0, 0, 160, 160);
        const dataUrl = c.toDataURL('image/jpeg', 0.78);
        if (!profile) return;
        profile.avatar = dataUrl;
        saveProfile();
        registerUserInFirebase(true);
        syncUserToServers();
        el.avatarStatus.textContent = 'Profile picture updated!';
      };
      img.onerror = () => { el.avatarStatus.textContent = 'Could not read image.'; };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  // ---------------- Navigation ----------------
  function switchView(viewName) {
    currentView = viewName;
    el.dropdownMenu.classList.add('hidden');
    if (isRunning && viewName !== 'counter') stopMainCamera();

    el.viewCounter.classList.toggle('hidden', viewName !== 'counter');
    el.viewHistory.classList.toggle('hidden', viewName !== 'history');
    el.viewJoin.classList.toggle('hidden', viewName !== 'join');
    el.viewFriends.classList.toggle('hidden', viewName !== 'friends');
    el.viewSettings.classList.toggle('hidden', viewName !== 'settings');

    if (viewName === 'history') renderHistoryView();
    if (viewName === 'friends') renderFriendsView();
    if (viewName === 'settings') renderProfileUI();
  }

  // ---------------- Events ----------------
  function bindEvents() {
    el.brandHomeBtn?.addEventListener('click', () => switchView('counter'));
    el.userChipBtn?.addEventListener('click', () => switchView('settings'));
    el.menuToggleBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      el.dropdownMenu.classList.toggle('hidden');
    });
    document.addEventListener('click', () => el.dropdownMenu?.classList.add('hidden'));
    el.dropdownMenu?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-view]');
      if (btn) switchView(btn.dataset.view);
    });

    // Main Camera
    el.startCamBtn?.addEventListener('click', () => startMainCamera(false));
    el.cameraErrorRetryBtn?.addEventListener('click', () => startMainCamera(faceLockedVerified));
    el.retryCheckBtn?.addEventListener('click', () => {
      faceMatchHits = 0;
      faceCheckStartMs = performance.now();
      phase = 'face_check';
      el.retryCheckBtn.classList.add('hidden');
      setStatusText('Look straight at the camera');
    });
    el.fsFlipBtn?.addEventListener('click', async () => {
      preferredFacing = preferredFacing === 'user' ? 'environment' : 'user';
      const keep = faceLockedVerified;
      stopMainCamera();
      await sleep(180);
      startMainCamera(keep);
    });
    el.fsSaveBtn?.addEventListener('click', () => saveCurrentSet(false));
    el.fsResetBtn?.addEventListener('click', () => {
      currentSetReps = 0;
      repState = 'up';
      repBaseShoulderY = null;
      updateStatsUI();
      setStatusText('Set reset to 0');
    });
    el.fsStopBtn?.addEventListener('click', () => saveCurrentSet(true));

    // Auto-save toggle
    if (el.autoSaveToggle) {
      el.autoSaveToggle.checked = autoSave;
      el.saveStatusText.textContent = autoSave
        ? 'Auto-save on · Saves sets to History'
        : 'Auto-save off · Reps still count today';
      el.autoSaveToggle.addEventListener('change', () => {
        autoSave = el.autoSaveToggle.checked;
        localStorage.setItem(KEYS.AUTOSAVE, autoSave ? '1' : '0');
        el.saveStatusText.textContent = autoSave
          ? 'Auto-save on · Saves sets to History'
          : 'Auto-save off · Reps still count today';
      });
    }

    // Onboarding
    el.obNextToFaceBtn?.addEventListener('click', () => {
      const name = el.obNameInput.value.trim();
      if (name.length < 2) { el.obStep1Err.textContent = 'Enter at least 2 characters.'; return; }
      el.obStep1Err.textContent = '';
      draftName = name;
      showOnboardingStep(2);
    });
    el.obBackToNameBtn?.addEventListener('click', () => {
      if (obRecalibrateOnly === 'face') { stopOnboardingScan(); el.onboardingScreen.classList.add('hidden'); }
      else showOnboardingStep(1);
    });
    el.obStartFaceScanBtn?.addEventListener('click', () => startOnboardingScan('face'));
    el.obBackToFaceBtn?.addEventListener('click', () => {
      if (obRecalibrateOnly === 'body') { stopOnboardingScan(); el.onboardingScreen.classList.add('hidden'); }
      else showOnboardingStep(2);
    });
    el.obStartBodyScanBtn?.addEventListener('click', () => startOnboardingScan('body'));

    // Video modal & History
    el.closeVideoModalBtn?.addEventListener('click', closeVideoModal);
    el.clearHistoryBtn?.addEventListener('click', async () => {
      if (!confirm('Delete all saved videos and history?')) return;
      await idbClearSets();
      renderHistoryView();
    });

    // Servers & Friends
    el.createServerBtn?.addEventListener('click', createServer);
    el.joinServerBtn?.addEventListener('click', joinServer);
    el.refreshFriendsBtn?.addEventListener('click', renderFriendsView);

    // Settings
    el.changeAvatarBtn?.addEventListener('click', () => el.avatarFileInput?.click());
    el.avatarFileInput?.addEventListener('change', (e) => {
      processAvatarFile(e.target.files?.[0]);
      e.target.value = '';
    });
    el.removeAvatarBtn?.addEventListener('click', () => {
      if (!profile) return;
      profile.avatar = '';
      saveProfile();
      registerUserInFirebase(true);
      syncUserToServers();
      el.avatarStatus.textContent = 'Picture removed.';
    });
    el.saveNameBtn?.addEventListener('click', () => {
      const name = el.settingsNameInput.value.trim();
      if (name.length < 2 || !profile) { el.settingsNameStatus.textContent = 'Enter at least 2 characters.'; return; }
      profile.name = name;
      saveProfile();
      registerUserInFirebase(true);
      syncUserToServers();
      el.settingsNameStatus.textContent = 'Name saved!';
    });
    el.saveGoalBtn?.addEventListener('click', () => {
      const val = Math.max(5, Math.min(1000, Number(el.settingsGoalInput.value) || 50));
      stats.dailyGoal = val;
      saveStats();
      el.settingsGoalStatus.textContent = 'Goal saved!';
    });
    el.recalibrateFaceBtn?.addEventListener('click', () => showOnboarding('face'));
    el.recalibrateBodyBtn?.addEventListener('click', () => showOnboarding('body'));
    el.resetProfileBtn?.addEventListener('click', () => {
      if (!confirm('Reset your local profile and re-scan face and body?')) return;
      localStorage.removeItem(KEYS.PROFILE);
      profile = null;
      showOnboarding();
    });
  }

  // ---------------- Boot ----------------
  async function boot() {
    bindEvents();
    renderProfileUI();
    updateStatsUI();
    refreshHistoryBadge();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js?v=7').catch(() => {});
    }

    if (!profile || !profile.faceTemplates || !profile.bodyBaseline) {
      showOnboarding();
    } else if (getDbUrl() && !profile.registeredRemote) {
      registerUserInFirebase(false);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

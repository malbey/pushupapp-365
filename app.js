(() => {
  'use strict';

  // ---- Config & Constants ----
  const CHALLENGE_YEAR = 2027;
  const STORAGE_KEY = 'pushup365_v1';
  const SETTINGS_KEY = 'pushup365_settings_v1';
  const PRE_SEASON_TARGET = 10;
  const MIN_REP_INTERVAL_MS = 350;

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

  // ---- State ----
  let data = loadData();
  let settings = loadSettings();

  let detector = null;
  let stream = null;
  let isRunning = false;
  let isDetecting = false;
  let rafId = null;
  let facingMode = 'user'; // 'user' = front cam, 'environment' = rear cam
  let wakeLock = null;
  let audioCtx = null;

  // Rep counter state machine
  let liveSetReps = 0;
  let phase = 'up';
  let smoothedAngle = 180;
  let candidateFrames = 0;
  let lastRepTime = 0;
  let activeArm = '--';
  let lastRepFlashUntil = 0;

  // Video proof recording state
  let mediaRecorder = null;
  let recordedChunks = [];
  let isRecording = false;
  let activeMimeType = '';

  // ---- DOM ----
  const el = {
    seasonBadge: document.getElementById('seasonBadge'),
    dateLabel: document.getElementById('dateLabel'),
    doneDisplay: document.getElementById('doneDisplay'),
    targetDisplay: document.getElementById('targetDisplay'),
    remainingDisplay: document.getElementById('remainingDisplay'),
    todayProgressFill: document.getElementById('todayProgressFill'),
    streakDisplay: document.getElementById('streakDisplay'),
    yearTotalDisplay: document.getElementById('yearTotalDisplay'),
    yearPctDisplay: document.getElementById('yearPctDisplay'),
    yearProgressFill: document.getElementById('yearProgressFill'),
    video: document.getElementById('video'),
    canvas: document.getElementById('canvas'),
    cameraOverlayHint: document.getElementById('cameraOverlayHint'),
    statusText: document.getElementById('statusText'),
    liveSetReps: document.getElementById('liveSetReps'),
    liveAngle: document.getElementById('liveAngle'),
    livePhase: document.getElementById('livePhase'),
    armBadge: document.getElementById('armBadge'),
    startCamBtn: document.getElementById('startCamBtn'),
    flipCamBtn: document.getElementById('flipCamBtn'),
    recordBtn: document.getElementById('recordBtn'),
    saveSetBtn: document.getElementById('saveSetBtn'),
    resetSetBtn: document.getElementById('resetSetBtn'),
    muteBtn: document.getElementById('muteBtn'),
    proofCardBtn: document.getElementById('proofCardBtn'),
    proofResultArea: document.getElementById('proofResultArea'),
    manualRepsInput: document.getElementById('manualRepsInput'),
    addManualBtn: document.getElementById('addManualBtn'),
    todaySetsList: document.getElementById('todaySetsList'),
    settingsToggleBtn: document.getElementById('settingsToggleBtn'),
    settingsPanel: document.getElementById('settingsPanel'),
    downThresholdInput: document.getElementById('downThresholdInput'),
    downThresholdVal: document.getElementById('downThresholdVal'),
    upThresholdInput: document.getElementById('upThresholdInput'),
    upThresholdVal: document.getElementById('upThresholdVal'),
    minConfInput: document.getElementById('minConfInput'),
    minConfVal: document.getElementById('minConfVal'),
    holdFramesInput: document.getElementById('holdFramesInput'),
    holdFramesVal: document.getElementById('holdFramesVal'),
    exportBtn: document.getElementById('exportBtn'),
    importFileInput: document.getElementById('importFileInput'),
    clearTodayBtn: document.getElementById('clearTodayBtn')
  };

  const ctx = el.canvas.getContext('2d');

  // ---- Local Date Helpers (avoids UTC offset bugs) ----
  function toDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getDayOfYear(date) {
    const start = Date.UTC(date.getFullYear(), 0, 0);
    const current = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.floor((current - start) / 86400000);
  }

  function getDaysInYear(year) {
    const start = Date.UTC(year, 0, 0);
    const end = Date.UTC(year + 1, 0, 0);
    return Math.floor((end - start) / 86400000);
  }

  function getYearTotalTarget(year) {
    const n = getDaysInYear(year);
    return (n * (n + 1)) / 2;
  }

  function isPreSeason(date) {
    return date.getFullYear() < CHALLENGE_YEAR;
  }

  function getTargetForDate(date) {
    if (isPreSeason(date)) return PRE_SEASON_TARGET;
    if (date.getFullYear() === CHALLENGE_YEAR) return getDayOfYear(date);
    return getDaysInYear(CHALLENGE_YEAR);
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

    const todayKey = toDateKey(cursor);
    const todayDone = getTotalForKey(todayKey) >= getTargetForDate(cursor);
    if (!todayDone) {
      cursor.setDate(cursor.getDate() - 1);
    }

    let streak = 0;
    while (cursor >= startOfYear) {
      const k = toDateKey(cursor);
      if (getTotalForKey(k) >= getTargetForDate(cursor)) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  // ---- Storage ----
  function loadData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.logs === 'object' && parsed.logs !== null) {
          return parsed;
        }
      }
    } catch (_) {}
    return { logs: {} };
  }

  function saveData() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (_) {}
  }

  function loadSettings() {
    const defaults = {
      downThreshold: 95,
      upThreshold: 155,
      minConf: 0.35,
      holdFrames: 2,
      muted: false
    };
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        return { ...defaults, ...JSON.parse(raw) };
      }
    } catch (_) {}
    return defaults;
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {}
  }

  // ---- Audio (unlocked on user tap for iOS Safari) ----
  function initAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (_) {}
  }

  function playTone(freq, durationMs, delayMs = 0, type = 'sine', gainVal = 0.14) {
    if (settings.muted || !audioCtx) return;
    try {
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

  function playRepSound(isTargetReached) {
    if (isTargetReached) {
      playTone(523.25, 130, 0, 'triangle', 0.18);
      playTone(659.25, 130, 110, 'triangle', 0.18);
      playTone(783.99, 260, 220, 'triangle', 0.2);
    } else {
      playTone(720, 90, 0, 'sine', 0.14);
    }
  }

  // ---- Wake Lock ----
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
    } catch (_) {}
  }

  async function releaseWakeLock() {
    try {
      if (wakeLock) {
        await wakeLock.release();
        wakeLock = null;
      }
    } catch (_) {}
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isRunning) {
      requestWakeLock();
    }
  });

  // ---- UI Rendering ----
  function renderStats() {
    const today = new Date();
    const todayKey = toDateKey(today);
    const target = getTargetForDate(today);
    const done = getTotalForKey(todayKey);
    const remaining = Math.max(0, target - done);
    const pre = isPreSeason(today);
    const totalYearTarget = getYearTotalTarget(CHALLENGE_YEAR);
    const yearDone = getYearTotalDone();
    const yearPct = (yearDone / totalYearTarget) * 100;

    if (pre) {
      el.seasonBadge.textContent = 'Test Mode';
      el.seasonBadge.classList.add('test-mode');
      el.dateLabel.textContent = `${today.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · Starts Jan 1, ${CHALLENGE_YEAR}`;
    } else {
      el.seasonBadge.textContent = `${CHALLENGE_YEAR}`;
      el.seasonBadge.classList.remove('test-mode');
      const dayNum = Math.min(getDayOfYear(today), getDaysInYear(CHALLENGE_YEAR));
      el.dateLabel.textContent = `${today.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · Day ${dayNum} of ${getDaysInYear(CHALLENGE_YEAR)}`;
    }

    el.doneDisplay.textContent = String(done);
    el.targetDisplay.textContent = String(target);
    el.remainingDisplay.textContent = String(remaining);
    el.todayProgressFill.style.width = `${Math.min(100, (done / Math.max(1, target)) * 100)}%`;

    el.streakDisplay.textContent = String(getStreak(today));
    el.yearTotalDisplay.textContent = yearDone.toLocaleString();
    el.yearPctDisplay.textContent = `${yearPct.toFixed(1)}%`;
    el.yearProgressFill.style.width = `${Math.min(100, yearPct)}%`;

    el.muteBtn.textContent = settings.muted ? '🔇' : '🔊';
    renderSetsList(todayKey);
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
      left.innerHTML = `<strong>${Number(entry.reps)} reps</strong><span class="set-meta">Set ${idx + 1} · ${entry.mode} · ${timeStr}</span>`;

      const del = document.createElement('button');
      del.className = 'delete-btn';
      del.type = 'button';
      del.textContent = '✕';
      del.setAttribute('aria-label', 'Delete set');
      del.addEventListener('click', () => {
        if (!confirm(`Delete Set ${idx + 1} (${entry.reps} reps)?`)) return;
        data.logs[todayKey].splice(idx, 1);
        saveData();
        renderStats();
      });

      li.appendChild(left);
      li.appendChild(del);
      el.todaySetsList.appendChild(li);
    });
  }

  function syncSettingsUI() {
    el.downThresholdInput.value = settings.downThreshold;
    el.downThresholdVal.textContent = settings.downThreshold;
    el.upThresholdInput.value = settings.upThreshold;
    el.upThresholdVal.textContent = settings.upThreshold;
    el.minConfInput.value = settings.minConf;
    el.minConfVal.textContent = Number(settings.minConf).toFixed(2);
    el.holdFramesInput.value = settings.holdFrames;
    el.holdFramesVal.textContent = settings.holdFrames;
  }

  function setStatus(text, isRec = false) {
    el.statusText.textContent = text;
    el.statusText.classList.toggle('recording', isRec);
  }

  function resetCounterState() {
    liveSetReps = 0;
    phase = 'up';
    smoothedAngle = 180;
    candidateFrames = 0;
    lastRepTime = 0;
    el.liveSetReps.textContent = '0';
    el.livePhase.textContent = 'UP';
    el.liveAngle.textContent = '--';
    el.armBadge.textContent = '--';
  }

  // ---- Geometry & Rep Logic ----
  function computeAngle(a, b, c) {
    const baX = a.x - b.x;
    const baY = a.y - b.y;
    const bcX = c.x - b.x;
    const bcY = c.y - b.y;
    const magBA = Math.hypot(baX, baY);
    const magBC = Math.hypot(bcX, bcY);
    if (magBA < 1e-6 || magBC < 1e-6) return smoothedAngle;
    const cosine = Math.max(-1, Math.min(1, (baX * bcX + baY * bcY) / (magBA * magBC)));
    return (Math.acos(cosine) * 180) / Math.PI;
  }

  function pickBestArm(keypoints) {
    const map = {};
    for (const kp of keypoints) {
      map[kp.name] = kp;
    }

    const left = [map.left_shoulder, map.left_elbow, map.left_wrist];
    const right = [map.right_shoulder, map.right_elbow, map.right_wrist];

    const leftValid = left.every((k) => k && (k.score || 0) >= settings.minConf);
    const rightValid = right.every((k) => k && (k.score || 0) >= settings.minConf);

    const leftScore = leftValid ? (left[0].score + left[1].score + left[2].score) / 3 : -1;
    const rightScore = rightValid ? (right[0].score + right[1].score + right[2].score) / 3 : -1;

    if (leftScore < 0 && rightScore < 0) return null;
    if (leftScore >= rightScore) return { side: 'L', points: left };
    return { side: 'R', points: right };
  }

  function processPose(keypoints) {
    const best = pickBestArm(keypoints);
    if (!best) {
      activeArm = '--';
      el.armBadge.textContent = '--';
      return;
    }

    activeArm = best.side;
    el.armBadge.textContent = best.side;

    const rawAngle = computeAngle(best.points[0], best.points[1], best.points[2]);
    smoothedAngle = smoothedAngle * 0.6 + rawAngle * 0.4;
    el.liveAngle.textContent = String(Math.round(smoothedAngle));

    const now = performance.now();
    if (phase === 'up') {
      if (smoothedAngle <= settings.downThreshold) {
        candidateFrames += 1;
        if (candidateFrames >= settings.holdFrames) {
          phase = 'down';
          candidateFrames = 0;
          el.livePhase.textContent = 'DOWN';
        }
      } else {
        candidateFrames = 0;
      }
    } else if (phase === 'down') {
      if (smoothedAngle >= settings.upThreshold && now - lastRepTime >= MIN_REP_INTERVAL_MS) {
        candidateFrames += 1;
        if (candidateFrames >= settings.holdFrames) {
          phase = 'up';
          candidateFrames = 0;
          lastRepTime = now;
          liveSetReps += 1;
          lastRepFlashUntil = now + 450;
          el.liveSetReps.textContent = String(liveSetReps);
          el.livePhase.textContent = 'UP';

          const today = new Date();
          const alreadyDone = getTotalForKey(toDateKey(today));
          const target = getTargetForDate(today);
          playRepSound(alreadyDone + liveSetReps === target);
        }
      } else {
        candidateFrames = 0;
      }
    }
  }

  // ---- Drawing (Video + Skeleton + Unmirrored Burned-in Proof HUD) ----
  function drawSkeleton(keypoints) {
    const map = {};
    for (const kp of keypoints) map[kp.name] = kp;

    const isFlash = performance.now() < lastRepFlashUntil;
    const strokeColor = isFlash ? '#22c55e' : phase === 'down' ? '#f59e0b' : '#38bdf8';

    ctx.lineWidth = Math.max(3, el.canvas.width * 0.008);
    ctx.strokeStyle = strokeColor;
    ctx.lineCap = 'round';

    for (const [aName, bName] of SKELETON_EDGES) {
      const a = map[aName];
      const b = map[bName];
      if (!a || !b) continue;
      if ((a.score || 0) < settings.minConf || (b.score || 0) < settings.minConf) continue;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    for (const kp of keypoints) {
      if ((kp.score || 0) < settings.minConf) continue;
      ctx.beginPath();
      ctx.arc(kp.x, kp.y, Math.max(5, el.canvas.width * 0.012), 0, Math.PI * 2);
      ctx.fillStyle = isFlash ? '#86efac' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = strokeColor;
      ctx.stroke();
    }
  }

  function drawCanvasHUD() {
    const w = el.canvas.width;
    const h = el.canvas.height;
    const pad = Math.round(w * 0.03);
    const today = new Date();
    const key = toDateKey(today);
    const target = getTargetForDate(today);
    const doneWithLive = getTotalForKey(key) + liveSetReps;

    // Top-left burned-in pill (reads cleanly in recorded proof video)
    const boxW = Math.min(w * 0.68, 300);
    const boxH = Math.round(Math.max(58, h * 0.095));
    ctx.save();
    ctx.fillStyle = 'rgba(11, 15, 23, 0.72)';
    roundRect(ctx, pad, pad, boxW, boxH, 12);
    ctx.fill();

    ctx.fillStyle = '#38bdf8';
    ctx.font = `700 ${Math.round(boxH * 0.24)}px -apple-system, sans-serif`;
    ctx.fillText(isPreSeason(today) ? `${key} (TEST)` : `${key} · DAY ${getDayOfYear(today)}`, pad + 12, pad + boxH * 0.36);

    ctx.fillStyle = '#eef2ff';
    ctx.font = `800 ${Math.round(boxH * 0.42)}px -apple-system, sans-serif`;
    ctx.fillText(`SET ${liveSetReps}  |  ${doneWithLive}/${target}`, pad + 12, pad + boxH * 0.82);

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

  // ---- Camera & MoveNet Loop ----
  async function ensureDetector() {
    if (detector) return detector;
    setStatus('Loading AI model…');
    await tf.ready();
    try {
      await tf.setBackend('webgl');
    } catch (_) {
      await tf.setBackend('cpu');
    }
    detector = await poseDetection.createDetector(
      poseDetection.SupportedModels.MoveNet,
      { modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING }
    );
    return detector;
  }

  async function startCamera() {
    initAudio();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert('Camera requires HTTPS and a modern browser like Safari.');
      return;
    }

    el.startCamBtn.disabled = true;
    setStatus('Starting camera…');

    try {
      await ensureDetector();

      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 640 },
          height: { ideal: 480 }
        },
        audio: false
      });

      el.video.srcObject = stream;
      await new Promise((resolve) => {
        el.video.onloadedmetadata = () => resolve();
      });
      await el.video.play();

      el.canvas.width = el.video.videoWidth || 640;
      el.canvas.height = el.video.videoHeight || 480;
      el.cameraOverlayHint.classList.add('hidden');
      isRunning = true;
      el.startCamBtn.textContent = 'Stop Camera';
      el.startCamBtn.disabled = false;
      el.recordBtn.disabled = typeof MediaRecorder === 'undefined';
      setStatus('Live');
      await requestWakeLock();
      loop();
    } catch (err) {
      stopCamera();
      el.startCamBtn.disabled = false;
      setStatus('Camera error');
      alert(`Could not start camera: ${err.message || err}`);
    }
  }

  function stopCamera() {
    isRunning = false;
    if (isRecording) stopRecording();
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    el.video.srcObject = null;
    el.startCamBtn.textContent = 'Start Camera';
    el.recordBtn.disabled = true;
    el.cameraOverlayHint.classList.remove('hidden');
    setStatus('Idle');
    releaseWakeLock();
  }

  async function loop() {
    if (!isRunning) return;

    if (el.video.readyState >= 2) {
      if (el.canvas.width !== el.video.videoWidth || el.canvas.height !== el.video.videoHeight) {
        el.canvas.width = el.video.videoWidth;
        el.canvas.height = el.video.videoHeight;
      }

      let poses = [];
      if (!isDetecting && detector) {
        isDetecting = true;
        try {
          poses = await detector.estimatePoses(el.video, { flipHorizontal: false });
        } catch (_) {}
        isDetecting = false;
      }

      const keypoints = poses[0]?.keypoints || [];
      if (keypoints.length > 0) {
        processPose(keypoints);
      }

      // Draw video + skeleton (mirrored only on front cam)
      ctx.save();
      if (facingMode === 'user') {
        ctx.translate(el.canvas.width, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(el.video, 0, 0, el.canvas.width, el.canvas.height);
      if (keypoints.length > 0) {
        drawSkeleton(keypoints);
      }
      ctx.restore();

      // Burned-in text always unmirrored
      drawCanvasHUD();
    }

    rafId = requestAnimationFrame(loop);
  }

  // ---- Proof Video Recording ----
  function pickMimeType() {
    const candidates = [
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm'
    ];
    for (const type of candidates) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(type)) return type;
    }
    return '';
  }

  function startRecording() {
    if (!isRunning || typeof MediaRecorder === 'undefined') return;
    try {
      const canvasStream = el.canvas.captureStream(24);
      activeMimeType = pickMimeType();
      const options = activeMimeType ? { mimeType: activeMimeType, videoBitsPerSecond: 1200000 } : {};
      recordedChunks = [];
      mediaRecorder = new MediaRecorder(canvasStream, options);

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recordedChunks.push(e.data);
      };

      mediaRecorder.onstop = () => {
        const mime = activeMimeType || mediaRecorder.mimeType || 'video/mp4';
        const ext = mime.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(recordedChunks, { type: mime });
        const fileName = `pushup-${toDateKey(new Date())}-set-${liveSetReps}reps.${ext}`;
        showProofActions(blob, fileName, `Proof clip ready (${(blob.size / 1024 / 1024).toFixed(1)} MB)`);
      };

      mediaRecorder.start(250);
      isRecording = true;
      el.recordBtn.textContent = 'Stop Rec';
      el.recordBtn.classList.remove('btn-secondary');
      el.recordBtn.classList.add('btn-danger');
      setStatus('REC', true);
    } catch (err) {
      alert(`Recording not supported in this browser: ${err.message || err}`);
    }
  }

  function stopRecording() {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
    mediaRecorder.stop();
    isRecording = false;
    el.recordBtn.textContent = 'Record Proof';
    el.recordBtn.classList.remove('btn-danger');
    el.recordBtn.classList.add('btn-secondary');
    setStatus(isRunning ? 'Live' : 'Idle', false);
  }

  function showProofActions(blob, fileName, summaryText) {
    const file = new File([blob], fileName, { type: blob.type });
    const url = URL.createObjectURL(blob);

    el.proofResultArea.innerHTML = '';
    el.proofResultArea.classList.remove('hidden');

    const text = document.createElement('span');
    text.textContent = summaryText;

    const actions = document.createElement('div');
    actions.className = 'proof-actions';

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = 'btn btn-primary small';
      shareBtn.textContent = 'Share';
      shareBtn.addEventListener('click', async () => {
        try {
          await navigator.share({ files: [file], title: 'Pushup 365 Proof' });
        } catch (_) {}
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

  // ---- Shareable Daily Proof Card (PNG) ----
  function generateProofCard() {
    const card = document.createElement('canvas');
    card.width = 1080;
    card.height = 1350;
    const c = card.getContext('2d');

    const today = new Date();
    const key = toDateKey(today);
    const target = getTargetForDate(today);
    const done = getTotalForKey(key);
    const sets = data.logs[key] || [];
    const streak = getStreak(today);
    const yearDone = getYearTotalDone();
    const yearTotal = getYearTotalTarget(CHALLENGE_YEAR);
    const pct = Math.min(100, (done / Math.max(1, target)) * 100);

    // Background gradient
    const grad = c.createLinearGradient(0, 0, 1080, 1350);
    grad.addColorStop(0, '#0b0f17');
    grad.addColorStop(1, '#16233d');
    c.fillStyle = grad;
    c.fillRect(0, 0, 1080, 1350);

    // Accent border card
    c.strokeStyle = 'rgba(56, 189, 248, 0.35)';
    c.lineWidth = 4;
    roundRect(c, 70, 80, 940, 1190, 40);
    c.stroke();

    c.fillStyle = '#38bdf8';
    c.font = '800 44px -apple-system, sans-serif';
    c.fillText('PUSHUP 365', 130, 185);

    c.fillStyle = '#94a3b8';
    c.font = '600 36px -apple-system, sans-serif';
    c.fillText(isPreSeason(today) ? `${key} · PRE-SEASON TEST` : `${key} · DAY ${getDayOfYear(today)} OF ${getDaysInYear(CHALLENGE_YEAR)}`, 130, 245);

    c.fillStyle = '#eef2ff';
    c.font = '800 180px -apple-system, sans-serif';
    c.fillText(`${done}`, 130, 480);

    c.fillStyle = '#94a3b8';
    c.font = '700 64px -apple-system, sans-serif';
    c.fillText(`/ ${target} reps today`, 130, 560);

    // Progress bar
    c.fillStyle = '#1f2b42';
    roundRect(c, 130, 620, 820, 36, 18);
    c.fill();
    const fillGrad = c.createLinearGradient(130, 0, 950, 0);
    fillGrad.addColorStop(0, '#38bdf8');
    fillGrad.addColorStop(1, '#22c55e');
    c.fillStyle = fillGrad;
    roundRect(c, 130, 620, Math.max(36, 820 * (pct / 100)), 36, 18);
    c.fill();

    // Status line
    c.fillStyle = done >= target ? '#22c55e' : '#f59e0b';
    c.font = '800 42px -apple-system, sans-serif';
    c.fillText(done >= target ? 'DAILY TARGET COMPLETE' : `${target - done} REPS TO GO`, 130, 725);

    // Stats row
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
    c.fillText(`${streak} days`, 165, 920);
    c.fillText(`${yearDone.toLocaleString()}`, 595, 920);

    // Sets breakdown
    c.fillStyle = '#94a3b8';
    c.font = '700 28px -apple-system, sans-serif';
    c.fillText(`SETS LOGGED (${sets.length})`, 130, 1050);

    c.fillStyle = '#cbd5e1';
    c.font = '600 32px -apple-system, sans-serif';
    const breakdown = sets.length
      ? sets.slice(0, 12).map((s) => s.reps).join(' + ') + (sets.length > 12 ? ' + …' : '')
      : 'None yet';
    c.fillText(breakdown, 130, 1110);

    c.fillStyle = '#64748b';
    c.font = '600 26px -apple-system, sans-serif';
    c.fillText(`${((yearDone / yearTotal) * 100).toFixed(2)}% toward 66,795`, 130, 1210);

    card.toBlob((blob) => {
      if (!blob) return;
      showProofActions(blob, `pushup-card-${key}.png`, `Proof card ready (${done}/${target})`);
    }, 'image/png');
  }

  // ---- Log Set Helpers ----
  function logReps(reps, mode) {
    const clean = Math.floor(Number(reps));
    if (!clean || clean <= 0) return;
    const key = toDateKey(new Date());
    if (!data.logs[key]) data.logs[key] = [];
    data.logs[key].push({ reps: clean, ts: Date.now(), mode });
    saveData();
    renderStats();
  }

  // ---- Event Wiring ----
  el.startCamBtn.addEventListener('click', () => {
    if (isRunning) stopCamera();
    else startCamera();
  });

  el.flipCamBtn.addEventListener('click', async () => {
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    if (isRunning) {
      stopCamera();
      await startCamera();
    }
  });

  el.recordBtn.addEventListener('click', () => {
    if (!isRecording) startRecording();
    else stopRecording();
  });

  el.saveSetBtn.addEventListener('click', () => {
    if (liveSetReps <= 0) {
      alert('No reps counted in this set yet.');
      return;
    }
    logReps(liveSetReps, 'camera');
    resetCounterState();
  });

  el.resetSetBtn.addEventListener('click', () => {
    if (liveSetReps > 0 && !confirm(`Reset current set (${liveSetReps} reps)?`)) return;
    resetCounterState();
  });

  el.muteBtn.addEventListener('click', () => {
    initAudio();
    settings.muted = !settings.muted;
    saveSettings();
    renderStats();
  });

  el.proofCardBtn.addEventListener('click', generateProofCard);

  el.addManualBtn.addEventListener('click', () => {
    const val = Number(el.manualRepsInput.value);
    if (!val || val <= 0) return;
    logReps(val, 'manual');
    el.manualRepsInput.value = '';
  });

  el.settingsToggleBtn.addEventListener('click', () => {
    el.settingsPanel.classList.toggle('hidden');
  });

  el.downThresholdInput.addEventListener('input', (e) => {
    settings.downThreshold = Number(e.target.value);
    el.downThresholdVal.textContent = settings.downThreshold;
    saveSettings();
  });

  el.upThresholdInput.addEventListener('input', (e) => {
    settings.upThreshold = Number(e.target.value);
    el.upThresholdVal.textContent = settings.upThreshold;
    saveSettings();
  });

  el.minConfInput.addEventListener('input', (e) => {
    settings.minConf = Number(e.target.value);
    el.minConfVal.textContent = settings.minConf.toFixed(2);
    saveSettings();
  });

  el.holdFramesInput.addEventListener('input', (e) => {
    settings.holdFrames = Number(e.target.value);
    el.holdFramesVal.textContent = settings.holdFrames;
    saveSettings();
  });

  el.exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pushup365-backup-${toDateKey(new Date())}.json`;
    a.click();
  });

  el.importFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed.logs !== 'object') throw new Error('Invalid backup format');

      // Merge without duplicating entries sharing the exact same timestamp
      for (const [k, entries] of Object.entries(parsed.logs)) {
        if (!Array.isArray(entries)) continue;
        const existing = data.logs[k] || [];
        const seenTs = new Set(existing.map((x) => x.ts));
        for (const item of entries) {
          if (item && item.reps > 0 && !seenTs.has(item.ts)) {
            existing.push(item);
            seenTs.add(item.ts);
          }
        }
        existing.sort((a, b) => a.ts - b.ts);
        data.logs[k] = existing;
      }
      saveData();
      renderStats();
      alert('Backup imported!');
    } catch (err) {
      alert(`Import failed: ${err.message || err}`);
    } finally {
      e.target.value = '';
    }
  });

  el.clearTodayBtn.addEventListener('click', () => {
    const key = toDateKey(new Date());
    if (!(data.logs[key]?.length)) return;
    if (!confirm(`Clear all sets logged for ${key}?`)) return;
    delete data.logs[key];
    saveData();
    renderStats();
  });

  // ---- Service Worker Registration ----
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // ---- Init ----
  syncSettingsUI();
  renderStats();
})();
(() => {
  'use strict';

  // ---- Config & Fixed Counting Thresholds ----
  const CHALLENGE_YEAR = 2027;
  const STORAGE_KEY = 'pushup365_v1';
  const SETTINGS_KEY = 'pushup365_settings_v2';
  const PRE_SEASON_TARGET = 10;

  const DOWN_THRESHOLD = 95;
  const UP_THRESHOLD = 155;
  const MIN_CONF = 0.35;
  const HOLD_FRAMES = 2;
  const ARM_SWITCH_MARGIN = 0.15;
  const MIN_REP_INTERVAL_MS = 450;
  const AUTO_STOP_DELAY_MS = 750;
  const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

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
  let lastKnownDateKey = toDateKey(new Date());

  // Custom Test Mode (never modifies real 2027 stats or localStorage logs)
  let isTestMode = false;
  let testTarget = 3;
  let testDone = 0;

  // AI / MoveNet state
  let detector = null;
  let detectorLoading = false;
  let aiStatus = 'Cam live · Loading AI…';
  let aiFallbackTried = false;
  let aiErrorCount = 0;
  let aiDisabled = false;
  let lastKeypoints = [];

  // Camera session state
  let stream = null;
  let isRunning = false;
  let isStartingCamera = false;
  let isDetecting = false;
  let cameraSessionId = 0;
  let rafId = null;
  let facingMode = 'user';
  let wakeLock = null;
  let audioCtx = null;

  // Rep counter state machine
  let liveSetReps = 0;
  let phase = 'up';
  let smoothedAngle = 180;
  let candidateFrames = 0;
  let lastRepTime = -MIN_REP_INTERVAL_MS;
  let activeArmSide = null;
  let lastRepFlashUntil = 0;

  // Auto-stop state
  let goalStopTriggered = false;
  let goalStopTimer = null;

  // Video proof recording state
  let mediaRecorder = null;
  let recordCanvas = null;
  let recordCtx = null;
  let recordStream = null;
  let isRecording = false;
  let activeRecordingMeta = null;
  let lastProofObjectUrl = null;

  // ---- DOM ----
  const el = {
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
    liveSetReps: document.getElementById('liveSetReps'),
    liveLeft: document.getElementById('liveLeft'),
    livePhase: document.getElementById('livePhase'),
    startCamBtn: document.getElementById('startCamBtn'),
    flipCamBtn: document.getElementById('flipCamBtn'),
    recordBtn: document.getElementById('recordBtn'),
    saveSetBtn: document.getElementById('saveSetBtn'),
    resetSetBtn: document.getElementById('resetSetBtn'),
    muteBtn: document.getElementById('muteBtn'),
    proofCardBtn: document.getElementById('proofCardBtn'),
    noticeBanner: document.getElementById('noticeBanner'),
    proofResultArea: document.getElementById('proofResultArea'),
    setsCardTitle: document.getElementById('setsCardTitle'),
    setsCardSubtitle: document.getElementById('setsCardSubtitle'),
    manualEntryWrap: document.getElementById('manualEntryWrap'),
    manualRepsInput: document.getElementById('manualRepsInput'),
    addManualBtn: document.getElementById('addManualBtn'),
    todaySetsList: document.getElementById('todaySetsList'),
    settingsToggleBtn: document.getElementById('settingsToggleBtn'),
    settingsPanel: document.getElementById('settingsPanel'),
    exportBtn: document.getElementById('exportBtn'),
    importFileInput: document.getElementById('importFileInput'),
    clearTodayBtn: document.getElementById('clearTodayBtn'),
    testModeSection: document.getElementById('testModeSection'),
    testModeToggleBtn: document.getElementById('testModeToggleBtn'),
    testModeDesc: document.getElementById('testModeDesc'),
    testModeControls: document.getElementById('testModeControls'),
    testTargetInput: document.getElementById('testTargetInput'),
    applyTestTargetBtn: document.getElementById('applyTestTargetBtn'),
    resetTestBtn: document.getElementById('resetTestBtn')
  };

  const ctx = el.canvas.getContext('2d');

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
      return {
        isTest: true,
        target: testTarget,
        done: testDone,
        today,
        key: toDateKey(today)
      };
    }
    const key = toDateKey(today);
    return {
      isTest: false,
      target: getDailyTargetForDate(today),
      done: getTotalForKey(key),
      today,
      key
    };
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
    if (getTotalForKey(todayKey) < getDailyTargetForDate(cursor)) {
      cursor.setDate(cursor.getDate() - 1);
    }

    let streak = 0;
    while (cursor >= startOfYear) {
      const k = toDateKey(cursor);
      if (getTotalForKey(k) >= getDailyTargetForDate(cursor)) {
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
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return { muted: Boolean(parsed && parsed.muted) };
      }
    } catch (_) {}
    return { muted: false };
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ muted: settings.muted }));
    } catch (_) {}
  }

  // ---- Notice Banner ----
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

  // ---- Audio ----
  function initAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state !== 'running') {
        audioCtx.resume().catch(() => {});
      }
    } catch (_) {}
  }

  function playTone(freq, durationMs, delayMs = 0, type = 'sine', gainVal = 0.14) {
    if (settings.muted || !audioCtx) return;
    try {
      if (audioCtx.state !== 'running') {
        audioCtx.resume().catch(() => {});
      }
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
      playTone(783.99, 280, 220, 'triangle', 0.22);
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
    if (document.visibilityState === 'visible') {
      const currentKey = toDateKey(new Date());
      if (currentKey !== lastKnownDateKey) {
        lastKnownDateKey = currentKey;
        renderStats();
      }
      if (isRunning) requestWakeLock();
    }
  });

  // ---- UI Rendering ----
  function updateLiveLeftReadout() {
    const goal = getActiveGoalState();
    const left = Math.max(0, goal.target - (goal.done + liveSetReps));
    el.liveLeft.textContent = String(left);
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
      el.dateLabel.textContent = `Custom target: ${testTarget} ${testTarget === 1 ? 'rep' : 'reps'} · Auto-stop enabled`;
    } else if (pre) {
      el.seasonBadge.textContent = 'Pre-2027';
      el.seasonBadge.classList.add('preseason');
      el.statsGoalLabel.textContent = 'WARM-UP TODAY';
      el.dateLabel.textContent = `${today.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · Starts Jan 1, ${CHALLENGE_YEAR}`;
    } else {
      el.seasonBadge.textContent = `${CHALLENGE_YEAR}`;
      el.statsGoalLabel.textContent = 'TODAY';
      const dayNum = Math.min(getDayOfYear(today), getDaysInYear(CHALLENGE_YEAR));
      el.dateLabel.textContent = `${today.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} · Day ${dayNum} of ${getDaysInYear(CHALLENGE_YEAR)}`;
    }

    el.doneDisplay.textContent = String(goal.done);
    el.targetDisplay.textContent = String(goal.target);
    el.remainingDisplay.textContent = String(remaining);
    el.todayProgressFill.style.width = `${Math.min(100, (goal.done / Math.max(1, goal.target)) * 100)}%`;

    el.streakDisplay.textContent = String(getStreak(today));
    el.yearTotalDisplay.textContent = yearDone.toLocaleString();
    el.yearPctDisplay.textContent = `${yearPct.toFixed(1)}%`;
    el.yearProgressFill.style.width = `${Math.min(100, yearPct)}%`;

    el.muteBtn.textContent = settings.muted ? '🔇' : '🔊';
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
      const modeLabel = entry.mode === 'manual' ? 'manual' : 'camera';
      meta.textContent = `Set ${idx + 1} · ${modeLabel} · ${timeStr}`;
      left.appendChild(strong);
      left.appendChild(meta);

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

  function setStatus(text, style = '') {
    el.statusText.textContent = text;
    el.statusText.classList.remove('recording', 'complete');
    if (style) el.statusText.classList.add(style);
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
    el.liveSetReps.textContent = '0';
    el.livePhase.textContent = 'UP';
    updateLiveLeftReadout();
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
    for (const kp of keypoints) map[kp.name] = kp;

    const left = [map.left_shoulder, map.left_elbow, map.left_wrist];
    const right = [map.right_shoulder, map.right_elbow, map.right_wrist];

    const leftValid = left.every((k) => k && (k.score || 0) >= MIN_CONF);
    const rightValid = right.every((k) => k && (k.score || 0) >= MIN_CONF);

    const leftScore = leftValid ? (left[0].score + left[1].score + left[2].score) / 3 : -1;
    const rightScore = rightValid ? (right[0].score + right[1].score + right[2].score) / 3 : -1;

    if (leftScore < 0 && rightScore < 0) return null;

    // Hysteresis prevents mid-rep angle jumps when both arms have similar confidence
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

  function triggerGoalAutoStop(sessionToken) {
    if (goalStopTriggered) return;
    goalStopTriggered = true;

    const goal = getActiveGoalState();
    const wasRecording = isRecording;
    el.livePhase.textContent = 'DONE';
    setStatus('Goal hit! Stopping…', 'complete');
    showNotice(
      goal.isTest
        ? `Test goal hit (${goal.target}/${goal.target})! Stopping camera…`
        : `Goal hit (${goal.target}/${goal.target})! Saving reps & stopping camera…`
    );

    goalStopTimer = setTimeout(() => {
      goalStopTimer = null;
      if (!isRunning || sessionToken !== cameraSessionId) return;

      const finalReps = liveSetReps;
      const recordedBeforeStop = isRecording;

      if (finalReps > 0) {
        if (isTestMode) {
          testDone += finalReps;
        } else {
          logReps(finalReps, 'camera');
        }
      }

      if (recordedBeforeStop) {
        stopRecording(finalReps);
      }

      stopCamera();
      resetCounterState();
      renderStats();

      const stopWhat = (wasRecording || recordedBeforeStop) ? 'recording & camera' : 'camera';
      showNotice(
        isTestMode
          ? `Test goal hit (${testDone}/${testTarget})! Auto-stopped ${stopWhat}.`
          : `Daily goal hit! Auto-saved ${finalReps} ${finalReps === 1 ? 'rep' : 'reps'} and stopped ${stopWhat}.`
      );
    }, AUTO_STOP_DELAY_MS);
  }

  function processPose(keypoints, sessionToken) {
    if (goalStopTriggered || !isRunning || sessionToken !== cameraSessionId) return;

    const best = pickBestArm(keypoints);
    if (!best) {
      candidateFrames = 0;
      activeArmSide = null;
      return;
    }

    if (activeArmSide !== best.side) {
      activeArmSide = best.side;
      candidateFrames = 0;
      smoothedAngle = computeAngle(best.points[0], best.points[1], best.points[2]);
    } else {
      const rawAngle = computeAngle(best.points[0], best.points[1], best.points[2]);
      smoothedAngle = smoothedAngle * 0.6 + rawAngle * 0.4;
    }

    const now = performance.now();
    if (phase === 'up') {
      if (smoothedAngle <= DOWN_THRESHOLD) {
        candidateFrames += 1;
        if (candidateFrames >= HOLD_FRAMES) {
          phase = 'down';
          candidateFrames = 0;
          el.livePhase.textContent = 'DOWN';
        }
      } else {
        candidateFrames = 0;
      }
    } else if (phase === 'down') {
      if (smoothedAngle >= UP_THRESHOLD && now - lastRepTime >= MIN_REP_INTERVAL_MS) {
        candidateFrames += 1;
        if (candidateFrames >= HOLD_FRAMES) {
          phase = 'up';
          candidateFrames = 0;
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
        }
      } else {
        candidateFrames = 0;
      }
    }
  }

  // ---- Transparent Overlay Drawing (Video shows directly underneath) ----
  function mirrorX(x) {
    return facingMode === 'user' ? el.canvas.width - x : x;
  }

  function drawSkeleton(keypoints) {
    const map = {};
    for (const kp of keypoints) map[kp.name] = kp;

    const isFlash = goalStopTriggered || performance.now() < lastRepFlashUntil;
    const strokeColor = isFlash ? '#22c55e' : phase === 'down' ? '#f59e0b' : '#38bdf8';

    ctx.lineWidth = Math.max(3, el.canvas.width * 0.008);
    ctx.strokeStyle = strokeColor;
    ctx.lineCap = 'round';

    for (const [aName, bName] of SKELETON_EDGES) {
      const a = map[aName];
      const b = map[bName];
      if (!a || !b) continue;
      if ((a.score || 0) < MIN_CONF || (b.score || 0) < MIN_CONF) continue;
      ctx.beginPath();
      ctx.moveTo(mirrorX(a.x), a.y);
      ctx.lineTo(mirrorX(b.x), b.y);
      ctx.stroke();
    }

    for (const kp of keypoints) {
      if ((kp.score || 0) < MIN_CONF) continue;
      ctx.beginPath();
      ctx.arc(mirrorX(kp.x), kp.y, Math.max(5, el.canvas.width * 0.012), 0, Math.PI * 2);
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
    const goal = getActiveGoalState();
    const doneWithLive = goal.done + liveSetReps;

    const boxW = Math.min(w * 0.72, 320);
    const boxH = Math.round(Math.max(58, h * 0.095));
    ctx.save();
    ctx.fillStyle = goalStopTriggered ? 'rgba(22, 101, 52, 0.88)' : 'rgba(11, 15, 23, 0.74)';
    roundRect(ctx, pad, pad, boxW, boxH, 12);
    ctx.fill();

    let headerText = `${goal.key} · DAY ${getDayOfYear(goal.today)}`;
    if (goal.isTest) {
      headerText = `${goal.key} · TEST MODE`;
    } else if (isPreSeason(goal.today)) {
      headerText = `${goal.key} · PRE-2027`;
    }

    ctx.fillStyle = goalStopTriggered ? '#bbf7d0' : goal.isTest ? '#fcd34d' : '#38bdf8';
    ctx.font = `700 ${Math.round(boxH * 0.24)}px -apple-system, sans-serif`;
    ctx.fillText(goalStopTriggered ? 'GOAL COMPLETE!' : headerText, pad + 12, pad + boxH * 0.36);

    ctx.fillStyle = '#eef2ff';
    ctx.font = `800 ${Math.round(boxH * 0.41)}px -apple-system, sans-serif`;
    ctx.fillText(`SET ${liveSetReps}  |  ${doneWithLive}/${goal.target}`, pad + 12, pad + boxH * 0.82);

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

  // ---- Camera & AI Loading ----
  async function getCameraStream() {
    const attempts = [
      {
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 640 },
          height: { ideal: 480 }
        },
        audio: false
      },
      { video: { facingMode }, audio: false },
      { video: true, audio: false }
    ];

    let lastErr = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
          throw err;
        }
      }
    }
    throw lastErr || new Error('Camera unavailable');
  }

  function waitForVideoReady(video, timeoutMs = 3000) {
    if (video.readyState >= 1 && video.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        video.removeEventListener('loadedmetadata', done);
        video.removeEventListener('loadeddata', done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      video.addEventListener('loadedmetadata', done);
      video.addEventListener('loadeddata', done);
    });
  }

  function waitForTfScripts(timeoutMs = 6000) {
    if (typeof tf !== 'undefined' && typeof poseDetection !== 'undefined') {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const start = Date.now();
      const interval = setInterval(() => {
        if (typeof tf !== 'undefined' && typeof poseDetection !== 'undefined') {
          clearInterval(interval);
          resolve(true);
        } else if (Date.now() - start >= timeoutMs) {
          clearInterval(interval);
          resolve(false);
        }
      }, 200);
    });
  }

  async function loadDetectorInBackground() {
    if (detector) {
      aiStatus = 'Live';
      if (isRunning && !isRecording && !goalStopTriggered) setStatus(aiStatus);
      return;
    }
    if (detectorLoading || aiDisabled) {
      if (isRunning && !isRecording && !goalStopTriggered) setStatus(aiStatus);
      return;
    }

    detectorLoading = true;
    aiStatus = 'Cam live · Loading AI…';
    if (isRunning && !isRecording && !goalStopTriggered) setStatus(aiStatus);

    try {
      const scriptsReady = await waitForTfScripts(6000);
      if (!scriptsReady) {
        aiStatus = 'Cam live · AI scripts failed';
        return;
      }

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
      aiStatus = 'Live';
      aiErrorCount = 0;
    } catch (err) {
      const msg = (err && err.message) ? err.message.slice(0, 60) : String(err).slice(0, 60);
      aiStatus = `Cam live · AI error: ${msg}`;
    } finally {
      detectorLoading = false;
      if (isRunning && !isRecording && !goalStopTriggered) setStatus(aiStatus);
    }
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
        processPose(lastKeypoints, sessionToken);
      } else {
        candidateFrames = 0;
      }
    } catch (err) {
      if (!isRunning || sessionToken !== cameraSessionId) return;
      aiErrorCount += 1;
      if (!aiFallbackTried && typeof tf !== 'undefined') {
        aiFallbackTried = true;
        try {
          await tf.setBackend('cpu');
          await tf.ready();
          aiStatus = 'Live (CPU)';
          if (isRunning && !isRecording && !goalStopTriggered) setStatus(aiStatus);
        } catch (_) {}
      } else if (aiErrorCount >= 3) {
        aiDisabled = true;
        const msg = (err && err.message) ? err.message.slice(0, 60) : 'inference failed';
        aiStatus = `Cam live · AI stopped: ${msg}`;
        if (isRunning && !isRecording && !goalStopTriggered) setStatus(aiStatus);
      }
    } finally {
      isDetecting = false;
    }
  }

  async function startCamera() {
    if (isStartingCamera || isRunning) return;
    initAudio();
    clearNotice();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showNotice('Camera requires HTTPS in Safari (not an in-app browser).', true);
      return;
    }

    // In Test Mode, automatically start fresh if the last test already finished
    if (isTestMode && testDone >= testTarget) {
      testDone = 0;
      resetCounterState();
      renderStats();
    }

    isStartingCamera = true;
    const sessionToken = ++cameraSessionId;
    el.startCamBtn.disabled = true;
    el.flipCamBtn.disabled = true;
    setStatus('Opening camera…');

    try {
      const acquiredStream = await getCameraStream();
      if (sessionToken !== cameraSessionId) {
        acquiredStream.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = acquiredStream;

      el.video.setAttribute('playsinline', '');
      el.video.setAttribute('webkit-playsinline', '');
      el.video.playsInline = true;
      el.video.muted = true;
      el.video.autoplay = true;
      el.video.classList.toggle('mirrored', facingMode === 'user');
      el.video.srcObject = stream;

      await waitForVideoReady(el.video, 3000);
      if (sessionToken !== cameraSessionId) return;

      try {
        await el.video.play();
      } catch (_) {}
      if (sessionToken !== cameraSessionId) return;

      el.canvas.width = el.video.videoWidth || 640;
      el.canvas.height = el.video.videoHeight || 480;
      el.cameraOverlayHint.classList.add('hidden');
      isRunning = true;
      el.startCamBtn.textContent = 'Stop Camera';
      el.startCamBtn.disabled = false;
      el.flipCamBtn.disabled = false;
      el.recordBtn.disabled = typeof MediaRecorder === 'undefined';

      setStatus(detector ? 'Live' : aiStatus);
      requestWakeLock();
      loop(sessionToken);
      loadDetectorInBackground();
    } catch (err) {
      if (sessionToken === cameraSessionId) {
        stopCamera();
        const msg = (err && err.name) ? `${err.name}: ${err.message || ''}` : String(err);
        setStatus('Cam error');
        showNotice(`Could not start camera (${msg}). Allow camera access in Safari Settings.`, true);
      }
    } finally {
      isStartingCamera = false;
      el.startCamBtn.disabled = false;
      el.flipCamBtn.disabled = false;
    }
  }

  function stopCamera() {
    cameraSessionId += 1;
    clearGoalStopTimer();
    isRunning = false;
    lastKeypoints = [];

    if (isRecording) {
      stopRecording(liveSetReps);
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
    el.recordBtn.disabled = true;
    el.cameraOverlayHint.classList.remove('hidden');
    setStatus('Idle');
    releaseWakeLock();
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
    if (lastKeypoints.length > 0) {
      drawSkeleton(lastKeypoints);
    }
    drawCanvasHUD();

    if (isRecording) {
      compositeRecordingFrame();
    }

    rafId = requestAnimationFrame(() => loop(sessionToken));
  }

  // ---- Proof Video Recording ----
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
      try {
        if (MediaRecorder.isTypeSupported(type)) return type;
      } catch (_) {}
    }
    return '';
  }

  function createRecorderWithFallback(targetStream, preferredMime) {
    const attempts = [];
    if (preferredMime) {
      attempts.push({ mimeType: preferredMime, videoBitsPerSecond: 1200000 });
      attempts.push({ mimeType: preferredMime });
    }
    attempts.push({});

    let lastErr = null;
    for (const opts of attempts) {
      try {
        return new MediaRecorder(targetStream, opts);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('MediaRecorder unavailable');
  }

  function cleanupRecorderStream(recStream) {
    if (recStream) {
      recStream.getTracks().forEach((t) => t.stop());
    }
    if (recordStream === recStream) {
      recordStream = null;
      recordCanvas = null;
      recordCtx = null;
    }
  }

  function startRecording() {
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
      const meta = {
        dateKey: toDateKey(new Date()),
        isTest: isTestMode,
        finalReps: null
      };
      activeRecordingMeta = meta;
      mediaRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onerror = (e) => {
        cleanupRecorderStream(localStream);
        if (mediaRecorder === recorder) {
          mediaRecorder = null;
          isRecording = false;
          activeRecordingMeta = null;
          el.recordBtn.textContent = 'Record Proof';
          el.recordBtn.classList.remove('btn-danger');
          el.recordBtn.classList.add('btn-secondary');
          if (isRunning && !goalStopTriggered) setStatus(aiStatus);
        }
        showNotice(`Recording failed: ${(e.error && e.error.message) || 'unknown error'}`, true);
      };

      recorder.onstop = () => {
        cleanupRecorderStream(localStream);
        const mime = preferredMime || recorder.mimeType || 'video/mp4';
        const ext = mime.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(chunks, { type: mime });
        if (blob.size === 0) {
          showNotice('Recording finished empty. Try again or use Proof Card.', true);
          return;
        }
        const repsUsed = meta.finalReps !== null ? meta.finalReps : liveSetReps;
        const prefix = meta.isTest ? 'pushup-TEST' : 'pushup';
        const fileName = `${prefix}-${meta.dateKey}-${repsUsed}reps.${ext}`;
        showProofActions(blob, fileName, `Proof clip ready (${repsUsed} reps · ${(blob.size / 1024 / 1024).toFixed(1)} MB)`);
      };

      recorder.start(250);
      isRecording = true;
      el.recordBtn.textContent = 'Stop Rec';
      el.recordBtn.classList.remove('btn-secondary');
      el.recordBtn.classList.add('btn-danger');
      setStatus('REC', 'recording');
    } catch (err) {
      cleanupRecorderStream(recordStream);
      showNotice(`Recording not supported here: ${err.message || err}`, true);
    }
  }

  function stopRecording(repsOverride = null) {
    const recorder = mediaRecorder;
    if (!recorder) return;

    if (activeRecordingMeta) {
      activeRecordingMeta.finalReps = repsOverride !== null ? repsOverride : liveSetReps;
    }

    isRecording = false;
    mediaRecorder = null;
    activeRecordingMeta = null;
    el.recordBtn.textContent = 'Record Proof';
    el.recordBtn.classList.remove('btn-danger');
    el.recordBtn.classList.add('btn-secondary');

    try {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      } else {
        cleanupRecorderStream(recordStream);
      }
    } catch (_) {
      cleanupRecorderStream(recordStream);
    }

    if (isRunning && !goalStopTriggered) {
      setStatus(aiStatus);
    }
  }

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
    try {
      file = new File([blob], fileName, { type: blob.type });
    } catch (_) {}

    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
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

  // ---- Shareable Proof Card (PNG) ----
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
    const subLine = goal.isTest
      ? `${goal.key} · CUSTOM TARGET TEST`
      : isPreSeason(goal.today)
        ? `${goal.key} · PRE-2027 WARM-UP`
        : `${goal.key} · DAY ${getDayOfYear(goal.today)} OF ${getDaysInYear(CHALLENGE_YEAR)}`;
    c.fillText(subLine, 130, 245, 820);

    c.fillStyle = '#eef2ff';
    c.font = '800 180px -apple-system, sans-serif';
    c.fillText(`${goal.done}`, 130, 480);

    c.fillStyle = '#94a3b8';
    c.font = '700 64px -apple-system, sans-serif';
    c.fillText(`/ ${goal.target} reps`, 130, 560, 820);

    // Track + clipped fill (shows empty cleanly at 0%)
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
    c.fillText(
      goal.done >= goal.target ? 'TARGET COMPLETE' : `${goal.target - goal.done} REPS TO GO`,
      130,
      725,
      820
    );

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
    } else {
      c.fillStyle = '#94a3b8';
      c.font = '600 32px -apple-system, sans-serif';
      c.fillText('Practice run — not saved to 2027 logs.', 130, 860, 820);
    }

    card.toBlob((blob) => {
      if (!blob) {
        showNotice('Could not generate proof card image.', true);
        return;
      }
      const prefix = goal.isTest ? 'pushup-TEST-card' : 'pushup-card';
      showProofActions(blob, `${prefix}-${goal.key}.png`, `Proof card ready (${goal.done}/${goal.target})`);
    }, 'image/png');
  }

  // ---- Log Set Helpers ----
  function logReps(reps, mode) {
    const clean = Math.floor(Number(reps));
    if (!Number.isFinite(clean) || clean <= 0 || clean > 5000) return false;
    const key = toDateKey(new Date());
    if (!data.logs[key]) data.logs[key] = [];
    data.logs[key].push({ reps: clean, ts: Date.now(), mode: mode === 'manual' ? 'manual' : 'camera' });
    const ok = saveData();
    renderStats();
    return ok;
  }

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

  function handleManualAdd() {
    if (isTestMode) return;
    initAudio();
    const clean = Math.floor(Number(el.manualRepsInput.value));
    if (!Number.isFinite(clean) || clean < 1 || clean > 1000) {
      showNotice('Enter a whole number between 1 and 1000.', true);
      return;
    }
    const today = new Date();
    const key = toDateKey(today);
    const prevDone = getTotalForKey(key);
    const target = getDailyTargetForDate(today);

    if (logReps(clean, 'manual')) {
      el.manualRepsInput.value = '';
      if (prevDone < target && prevDone + clean >= target) {
        playRepSound(true);
        showNotice(`Daily goal complete (${prevDone + clean}/${target})!`);
      }
    }
  }

  // ---- Event Wiring ----
  el.startCamBtn.addEventListener('click', () => {
    if (isRunning) stopCamera();
    else startCamera();
  });

  el.flipCamBtn.addEventListener('click', async () => {
    if (isStartingCamera) return;
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    if (isRunning) {
      stopCamera();
      await startCamera();
    }
  });

  el.recordBtn.addEventListener('click', () => {
    if (!isRecording) startRecording();
    else stopRecording(liveSetReps);
  });

  el.saveSetBtn.addEventListener('click', () => {
    if (liveSetReps <= 0) {
      showNotice('No reps counted in this set yet.', true);
      return;
    }
    if (isTestMode) {
      testDone += liveSetReps;
      showNotice(`Saved ${liveSetReps} test ${liveSetReps === 1 ? 'rep' : 'reps'} (${testDone}/${testTarget}).`);
    } else {
      logReps(liveSetReps, 'camera');
      showNotice(`Saved ${liveSetReps} ${liveSetReps === 1 ? 'rep' : 'reps'} to today's log.`);
    }
    resetCounterState();
    renderStats();
  });

  el.resetSetBtn.addEventListener('click', () => {
    if (liveSetReps > 0 && !confirm(`Reset current set (${liveSetReps} reps)?`)) return;
    clearNotice();
    resetCounterState();
  });

  el.muteBtn.addEventListener('click', () => {
    initAudio();
    settings.muted = !settings.muted;
    saveSettings();
    renderStats();
  });

  el.proofCardBtn.addEventListener('click', generateProofCard);

  el.addManualBtn.addEventListener('click', handleManualAdd);
  el.manualRepsInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleManualAdd();
  });

  el.settingsToggleBtn.addEventListener('click', () => {
    el.settingsPanel.classList.toggle('hidden');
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
          const mode = item.mode === 'manual' ? 'manual' : 'camera';
          existing.push({ reps, ts, mode });
          seenTs.add(ts);
          importedCount += 1;
        }
        existing.sort((a, b) => a.ts - b.ts);
        data.logs[k] = existing;
      }
      saveData();
      renderStats();
      showNotice(`Backup imported (${importedCount} new ${importedCount === 1 ? 'set' : 'sets'}).`);
    } catch (err) {
      showNotice(`Import failed: ${err.message || err}`, true);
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
    showNotice(`Cleared sets for ${key}.`);
  });

  // ---- Test Mode Wiring ----
  el.testModeToggleBtn.addEventListener('click', () => {
    if (isRunning) stopCamera();
    resetCounterState();
    clearNotice();

    isTestMode = !isTestMode;
    if (isTestMode) {
      testDone = 0;
      const val = Math.floor(Number(el.testTargetInput.value));
      testTarget = Number.isFinite(val) && val >= 1 && val <= 500 ? val : 3;
      el.testTargetInput.value = String(testTarget);
      showNotice(`Test Mode active (target: ${testTarget}). Real 2027 stats are safe.`);
    }
    renderStats();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  el.applyTestTargetBtn.addEventListener('click', () => {
    applyTestTargetValue(el.testTargetInput.value);
  });

  el.testTargetInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyTestTargetValue(el.testTargetInput.value);
  });

  document.querySelectorAll('.quick-target-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyTestTargetValue(btn.getAttribute('data-target'));
    });
  });

  el.resetTestBtn.addEventListener('click', () => {
    if (isRunning) stopCamera();
    testDone = 0;
    resetCounterState();
    clearNotice();
    renderStats();
  });

  // ---- Service Worker Registration ----
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // ---- Init ----
  renderStats();
})();
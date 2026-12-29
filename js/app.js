/*
 * 拍刻 · 界面与交互
 * 数据模型在 model.js，音频调度在 audio.js；本文件只负责状态、渲染与输入。
 */
(function () {
  'use strict';

  const M = window.PaikeModel;
  const Audio = window.PaikeAudio;
  if (!M || !Audio) {
    console.error('拍刻：模型或音频模块加载失败。');
    return;
  }

  const ICON_PATHS = {
    play: '<path d="M8 5.2v13.6L19 12z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="7" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none"/>',
    bell: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6"/><path d="M10 19a2.2 2.2 0 0 0 4 0"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/>',
    copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    pencil: '<path d="M4 20h4l11-11-4-4L4 16zM13.5 6.5l4 4"/>',
  };

  const state = {
    draft: null,
    modes: [],
    activeModeId: null,
    storageOK: true,
    storageLoad: 'fresh',
    storageRecovery: null,
    storageSavedAt: null,
    storageEventSavedAt: null,
    playing: false,
    paused: false,
    pauseBusy: false,
    starting: false,
    awaitingFirstBeat: false,
    completedLoops: 0,
    live: null,
    tapTimes: [],
    nameContext: null,
    confirmResolver: null,
  };

  let engine = null;
  let rafId = null;
  let toastTimer = null;
  let pointerDown = false;
  let deferredRender = false;
  let deferredToast = null;
  let deferredTimer = null;
  let wakeLockSentinel = null;
  let wakeLockPending = false;
  let wakeLockFailed = false;
  const reduceMotion = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function icon(name, size) {
    const px = size || 15;
    return `<svg viewBox="0 0 24 24" width="${px}" height="${px}" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name] || ''}</svg>`;
  }

  // ---------------------------------------------------------------------------
  // 基础辅助
  // ---------------------------------------------------------------------------

  function previewLive(pattern, loopIndex) {
    const segment = pattern.segments[0];
    const reminder = segment.reminders.includes(1);
    const loop = Number.isInteger(loopIndex) && loopIndex >= 0 ? loopIndex : 0;
    return {
      time: 0,
      isCountIn: false,
      countInIndex: 0,
      countInTotal: 0,
      segmentIndex: 0,
      groupInSegment: 1,
      segmentGroups: segment.groups,
      absGroupIndex: 0,
      beatIndex: 0,
      beatInGroup: 1,
      beatsPerGroup: pattern.beatsPerGroup,
      beatStrength: pattern.accents[0] || 'accent',
      isReminder: reminder,
      alertNow: false,
      roundAlertNow: false,
      loop: loop,
      final: false,
    };
  }

  function activeMode() {
    return state.modes.find(function (mode) { return mode.id === state.activeModeId; }) || null;
  }

  function isDirty() {
    const active = activeMode();
    if (!active) return true;
    return !M.patternsEqual(state.draft, active.pattern);
  }

  function formatDuration(seconds) {
    const rounded = Math.max(1, Math.round(seconds));
    if (rounded < 60) return `${rounded} 秒`;
    const minutes = Math.floor(rounded / 60);
    const rest = rounded % 60;
    return rest === 0 ? `${minutes} 分钟` : `${minutes} 分 ${rest} 秒`;
  }

  function fillRange(input) {
    if (!input) return;
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    const value = M.clamp(Number(input.value || 0), min, max);
    const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--fill', `${percent.toFixed(2)}%`);
  }

  function showToast(message, type, duration) {
    const node = $('toast');
    if (!node) return;
    if (toastTimer) clearTimeout(toastTimer);
    node.textContent = message;
    node.dataset.type = type || 'info';
    node.classList.add('is-visible');
    toastTimer = setTimeout(function () {
      node.classList.remove('is-visible');
      toastTimer = null;
    }, duration || 3400);
  }

  // ---------------------------------------------------------------------------
  // 屏幕常亮锁：只在练习播放期间保持亮屏，停止或完成后释放
  // ---------------------------------------------------------------------------

  function updateWakeLockUI() {
    const chip = $('wakeChip');
    if (!chip) return;
    if (!state.playing || state.paused) {
      chip.hidden = true;
      chip.dataset.state = 'idle';
      return;
    }
    const supported = Boolean(navigator.wakeLock && typeof navigator.wakeLock.request === 'function');
    let chipState = 'inactive';
    let label = '轻触保持亮屏';
    if (wakeLockSentinel) {
      chipState = 'active';
      label = '亮屏保持中';
    } else if (!supported) {
      chipState = 'unsupported';
      label = '请调长锁屏时间';
    } else if (wakeLockPending) {
      chipState = 'pending';
      label = '开启亮屏…';
    } else if (wakeLockFailed) {
      chipState = 'failed';
      label = '亮屏保持不可用';
    }
    chip.hidden = false;
    chip.dataset.state = chipState;
    $('wakeChipText').textContent = label;
    chip.title = chipState === 'active'
      ? '屏幕常亮已开启：播放期间系统不会自动熄屏；停止或完成后自动释放。'
      : chipState === 'pending'
        ? '正在请求保持屏幕常亮…'
        : chipState === 'unsupported'
          ? '当前浏览器不支持屏幕常亮锁。请在系统设置里临时延长自动熄屏时间，或使用新版 Safari / Chrome 打开 HTTPS 页面。'
          : chipState === 'failed'
            ? '屏幕常亮请求未成功。请轻触页面重试，或在系统设置里延长自动熄屏时间。'
            : '轻触页面可重新请求保持屏幕常亮。';
  }

  async function acquireWakeLock() {
    if (!state.playing || state.paused || document.visibilityState !== 'visible') {
      updateWakeLockUI();
      return;
    }
    if (wakeLockSentinel || wakeLockPending) {
      updateWakeLockUI();
      return;
    }
    if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
      wakeLockFailed = false;
      updateWakeLockUI();
      return;
    }
    wakeLockPending = true;
    wakeLockFailed = false;
    updateWakeLockUI();
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLockPending = false;
      if (!state.playing || state.paused || document.visibilityState !== 'visible' || wakeLockSentinel) {
        try { await sentinel.release(); } catch (_error) {}
        updateWakeLockUI();
        return;
      }
      wakeLockSentinel = sentinel;
      sentinel.addEventListener('release', function () {
        if (wakeLockSentinel === sentinel) {
          wakeLockSentinel = null;
          updateWakeLockUI();
        }
      });
      updateWakeLockUI();
    } catch (_error) {
      wakeLockPending = false;
      wakeLockFailed = true;
      updateWakeLockUI();
    }
  }

  function releaseWakeLock() {
    const sentinel = wakeLockSentinel;
    wakeLockSentinel = null;
    wakeLockPending = false;
    if (sentinel) {
      try {
        const result = sentinel.release();
        if (result && typeof result.catch === 'function') result.catch(function () {});
      } catch (_error) {
        // 浏览器可能已自动释放（例如页面进入后台）；无需额外处理。
      }
    }
    updateWakeLockUI();
  }

  function handleWakeVisibilityChange() {
    if (!state.playing) return;
    if (state.paused) return;
    if (document.visibilityState === 'visible') acquireWakeLock();
    else updateWakeLockUI();
  }

  function focusAfterRender(selector, fallbackSelector) {
    if (!selector) return;
    let target = null;
    try {
      target = document.querySelector(selector);
    } catch (_error) {
      target = null;
    }
    if (!target || target.disabled) {
      try {
        target = fallbackSelector ? document.querySelector(fallbackSelector) : null;
      } catch (_error) {
        target = null;
      }
    }
    if (target && !target.disabled && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
    }
  }

  // ---------------------------------------------------------------------------
  // 持久化
  // ---------------------------------------------------------------------------

  function applyDefaultState() {
    const initial = M.createInitialData();
    state.draft = initial.draft;
    state.modes = initial.modes;
    state.activeModeId = initial.activeModeId;
  }

  function preserveRescue(raw, source) {
    if (!raw) return;
    try {
      const record = JSON.stringify({
        preservedAt: new Date().toISOString(),
        source: source,
        raw: raw,
      });
      if (window.localStorage.getItem(M.RESCUE_STORAGE_KEY) !== record) {
        window.localStorage.setItem(M.RESCUE_STORAGE_KEY, record);
      }
    } catch (_error) {
      // 恢复副本写不进去时仍保留原来的存储内容，不做覆盖。
    }
  }

  function collectStoredCandidates() {
    let storageOK = true;
    let primaryRaw = null;
    let backupRaw = null;
    let legacyRaw = null;
    try {
      primaryRaw = window.localStorage.getItem(M.STORAGE_KEY);
      backupRaw = window.localStorage.getItem(M.STORAGE_BACKUP_KEY);
      legacyRaw = window.localStorage.getItem(M.LEGACY_STORAGE_KEY);
    } catch (_error) {
      storageOK = false;
    }
    if (!storageOK) {
      return { storageOK: false, candidates: [], hadRaw: false };
    }
    const candidates = [];
    const sources = [
      ['primary', primaryRaw],
      ['backup', backupRaw],
      ['legacy', legacyRaw],
    ];
    sources.forEach(function (entry) {
      const source = entry[0];
      const raw = entry[1];
      if (!raw) return;
      let parsed = null;
      try {
        parsed = M.parseStoredState(raw);
      } catch (_error) {
        parsed = null;
      }
      if (parsed) candidates.push({ source: source, raw: raw, parsed: parsed });
      else preserveRescue(raw, source);
    });
    const sourceRank = { primary: 0, backup: 1, legacy: 2 };
    candidates.sort(function (a, b) {
      const ta = a.parsed.savedAt ? Date.parse(a.parsed.savedAt) : 0;
      const tb = b.parsed.savedAt ? Date.parse(b.parsed.savedAt) : 0;
      const safeA = Number.isFinite(ta) ? ta : 0;
      const safeB = Number.isFinite(tb) ? tb : 0;
      if (safeB !== safeA) return safeB - safeA;
      return sourceRank[a.source] - sourceRank[b.source];
    });
    return {
      storageOK: true,
      candidates: candidates,
      hadRaw: Boolean(primaryRaw || backupRaw || legacyRaw),
    };
  }

  function loadState() {
    const collected = collectStoredCandidates();
    state.storageOK = collected.storageOK;
    if (!collected.storageOK) {
      state.storageLoad = 'unavailable';
      applyDefaultState();
      return;
    }
    if (collected.candidates.length === 0) {
      state.storageLoad = collected.hadRaw ? 'unreadable' : 'fresh';
      applyDefaultState();
      return;
    }
    const chosen = collected.candidates[0];
    let parsed = chosen.parsed;
    if (parsed.storedVersion === 1) parsed = M.migrateStoredState(parsed);
    const warnings = Boolean(parsed.draftRecovered || parsed.skippedModes > 0);
    if (warnings) preserveRescue(chosen.raw, chosen.source);
    state.draft = parsed.draft;
    state.modes = parsed.modes;
    state.activeModeId = parsed.activeModeId;
    state.storageSavedAt = parsed.savedAt || null;
    state.storageEventSavedAt = parsed.savedAt || null;
    state.storageRecovery = {
      source: chosen.source,
      draftRecovered: Boolean(parsed.draftRecovered),
      skippedModes: parsed.skippedModes || 0,
    };
    if (warnings) state.storageLoad = 'recovered';
    else if (chosen.source === 'primary') state.storageLoad = 'loaded';
    else if (chosen.source === 'backup') state.storageLoad = 'backup';
    else state.storageLoad = 'legacy';
  }

  function mergeModesFromRemote(remoteModes) {
    let changed = false;
    (Array.isArray(remoteModes) ? remoteModes : []).forEach(function (remote) {
      const local = state.modes.find(function (mode) { return mode.id === remote.id; });
      if (!local) {
        state.modes.push(M.clone(remote));
        changed = true;
        return;
      }
      if (typeof remote.updatedAt === 'string' && (!local.updatedAt || remote.updatedAt > local.updatedAt)) {
        const before = JSON.stringify({ name: local.name, pattern: local.pattern, updatedAt: local.updatedAt });
        local.name = remote.name;
        local.pattern = M.clone(remote.pattern);
        local.updatedAt = remote.updatedAt;
        if (JSON.stringify({ name: local.name, pattern: local.pattern, updatedAt: local.updatedAt }) !== before) changed = true;
      }
    });
    return changed;
  }

  function latestStoredParsedState() {
    if (!state.storageOK || state.storageLoad === 'unreadable') return null;
    const collected = collectStoredCandidates();
    if (!collected.storageOK || collected.candidates.length === 0) return null;
    return collected.candidates[0].parsed;
  }

  function refreshModesFromStorageBeforeChange() {
    // 另一个标签页/窗口可能保存过新模式。在本窗口写入前先把对方新增或更新的模式合并进来，避免旧内存把新保存的模式覆盖掉。
    const parsed = latestStoredParsedState();
    if (!parsed) return;
    if (mergeModesFromRemote(parsed.modes)) {
      renderLibrary();
      updateIndicators();
    }
  }

  function handleStorageEvent(event) {
    if (event.key !== M.STORAGE_KEY && event.key !== M.STORAGE_BACKUP_KEY) return;
    if (!event.newValue || state.storageLoad === 'unreadable' || !state.storageOK) return;
    let parsed = null;
    try {
      parsed = M.parseStoredState(event.newValue);
    } catch (_error) {
      parsed = null;
    }
    if (!parsed || parsed.draftRecovered || parsed.skippedModes > 0) return;
    if (parsed.savedAt && state.storageEventSavedAt === parsed.savedAt) return;
    state.storageEventSavedAt = parsed.savedAt || null;
    const dialogsOpen = $('nameDialog').open || $('confirmDialog').open;
    const remoteActive = parsed.activeModeId
      ? parsed.modes.find(function (mode) { return mode.id === parsed.activeModeId; })
      : null;
    // 其它窗口的未保存草稿变化（例如拖动 BPM 滑块）不自动搬进本窗口，避免把本窗口变成“已修改”并妨碍后续同步；
    // 只同步已经保存成模式的完整状态。其它情况下仍会把对方新增/更新的模式合并进模式库。
    const remoteIsClean = Boolean(remoteActive) && M.patternsEqual(parsed.draft, remoteActive.pattern);
    if (!state.playing && !isDirty() && !dialogsOpen && remoteIsClean) {
      state.draft = parsed.draft;
      state.modes = parsed.modes;
      state.activeModeId = parsed.activeModeId;
      state.storageSavedAt = parsed.savedAt || null;
      state.completedLoops = 0;
      state.live = previewLive(state.draft);
      engine.updateConfig(state.draft);
      renderAll();
      showToast('已同步其他窗口保存的更改。', 'info', 3000);
      return;
    }
    if (mergeModesFromRemote(parsed.modes)) {
      renderLibrary();
      updateIndicators();
      showToast('已同步其他窗口保存的新模式；当前播放或草稿保持不变。', 'info', 3600);
    }
  }

  function persist(options) {
    const opt = options || {};
    if (!state.storageOK) return false;
    const savedAt = new Date().toISOString();
    let text = '';
    try {
      text = JSON.stringify({
        version: M.STORAGE_VERSION,
        savedAt: savedAt,
        draft: state.draft,
        modes: state.modes,
        activeModeId: state.activeModeId,
      });
    } catch (_error) {
      state.storageOK = false;
      updateIndicators();
      if (!opt.silent) showToast('本地存储写入失败，当前更改可能无法保留；请用「导出备份」保存模式。', 'error', 5200);
      return false;
    }
    let primaryOK = false;
    let backupOK = false;
    try {
      window.localStorage.setItem(M.STORAGE_KEY, text);
      primaryOK = true;
    } catch (_error) {
      // 继续尝试备份键，两个键都失败才算写入失败。
    }
    try {
      window.localStorage.setItem(M.STORAGE_BACKUP_KEY, text);
      backupOK = true;
    } catch (_error) {
      // 主键已成功时，备份写入失败不视为整体失败。
    }
    if (primaryOK || backupOK) {
      state.storageSavedAt = savedAt;
      state.storageLoad = 'loaded';
      return true;
    }
    state.storageOK = false;
    updateIndicators();
    if (!opt.silent) {
      showToast('浏览器未能把更改写入本机存储（可能是空间不足或隐私模式）。当前更改只在本次页面中有效；请立即用「导出备份」保存 JSON。', 'error', 7000);
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // 静态控件初始化
  // ---------------------------------------------------------------------------

  function buildStaticControls() {
    $('meterPresets').innerHTML = M.TIME_SIG_PRESETS.map(function (preset) {
      return `<button type="button" class="meter-chip" data-meter="${escapeHtml(preset.id)}" aria-pressed="false" title="套用 ${escapeHtml(preset.id)} 拍与常用强弱">${escapeHtml(preset.id)}</button>`;
    }).join('');

    const glyphPositions = {
      quarter: [50],
      eighths: [22, 78],
      triplets: [16, 50, 84],
      sixteenths: [12, 37, 63, 88],
      swing: [20, 72],
    };
    $('feelOptions').innerHTML = M.SUBDIVISIONS.map(function (def) {
      const positions = glyphPositions[def.id] || [50];
      const glyph = positions.map(function (left) {
        return `<i style="left:${left}%"></i>`;
      }).join('');
      return `<button type="button" class="feel-btn" data-subdivision="${escapeHtml(def.id)}" aria-pressed="false" title="${escapeHtml(def.description)}"><span class="feel-glyph" aria-hidden="true">${glyph}</span><span>${escapeHtml(def.short)}</span></button>`;
    }).join('');

    $('countInControl').innerHTML = [0, 1, 2].map(function (count) {
      return `<button type="button" class="seg-btn" data-count-in="${count}" aria-pressed="false">${count === 0 ? '关闭' : `${count} 组`}</button>`;
    }).join('');

    $('beatSoundSelect').innerHTML = M.BEAT_SOUNDS.map(function (sound) {
      return `<option value="${escapeHtml(sound.id)}">${escapeHtml(sound.label)} · ${escapeHtml(sound.hint)}</option>`;
    }).join('');
    $('alertSoundSelect').innerHTML = M.ALERT_SOUNDS.map(function (sound) {
      return `<option value="${escapeHtml(sound.id)}">${escapeHtml(sound.label)} · ${escapeHtml(sound.hint)}</option>`;
    }).join('');
  }

  function applyBeatColumns() {
    if (!state.draft) return;
    const grid = $('beatGrid');
    if (!grid) return;
    const beats = state.draft.beatsPerGroup;
    const width = window.innerWidth || document.documentElement.clientWidth || 1200;
    const columns = width <= 560 ? (beats <= 4 ? beats : 4) : Math.min(beats, 8);
    grid.style.setProperty('--beat-cols', String(Math.max(1, columns)));
  }

  // ---------------------------------------------------------------------------
  // 渲染：速度与节拍
  // ---------------------------------------------------------------------------

  function renderTransportMeta() {
    const stats = M.getStats(state.draft);
    const loopCount = state.draft.loopCount;
    if (loopCount > 0) {
      $('transportMeta').textContent = `整轮 ${stats.totalGroups} 组 × ${loopCount} 轮 · 约 ${formatDuration(stats.cycleSeconds * loopCount)}`;
    } else {
      $('transportMeta').textContent = `整轮 ${stats.totalGroups} 组 · 每轮约 ${formatDuration(stats.cycleSeconds)} · 循环不限`;
    }
  }

  function renderTempo() {
    const pattern = state.draft;
    const input = $('bpmInput');
    if (document.activeElement !== input) {
      input.value = String(pattern.bpm);
    }
    const slider = $('bpmSlider');
    slider.value = String(pattern.bpm);
    slider.setAttribute('aria-valuetext', `${pattern.bpm} BPM`);
    fillRange(slider);
    $('tempoTerm').textContent = M.tempoTerm(pattern.bpm);
    renderTransportMeta();
  }

  function renderPlanHeader() {
    const pattern = state.draft;
    const stats = M.getStats(pattern);
    $('planStats').textContent = `${stats.segmentCount} 段 · ${stats.totalGroups} 组 · ${stats.totalReminders} 个组提醒`;
    $('planExplain').textContent = M.explainCycle(pattern);
    const addButton = $('addSegmentBtn');
    addButton.disabled = pattern.segments.length >= M.SEGMENTS_MAX;
    addButton.title = addButton.disabled ? `最多 ${M.SEGMENTS_MAX} 段` : '在当前模式末尾添加一段';
  }

  function renderLoopControl() {
    const pattern = state.draft;
    const loopCount = pattern.loopCount;
    $('loopPresets').querySelectorAll('[data-loop-count]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.loopCount) === loopCount));
    });
    const input = $('loopCountInput');
    if (document.activeElement !== input) {
      input.value = loopCount > 0 ? String(loopCount) : '';
    }
    input.setAttribute('aria-valuetext', loopCount > 0 ? `整轮循环 ${loopCount} 次` : '整轮循环不限次数');
    const roundDuration = formatDuration(M.getStats(pattern).cycleSeconds);
    const hint = loopCount > 0
      ? `完成 ${loopCount} 轮后自动停止`
      : '循环不限次数，需要手动停止';
    $('loopHint').textContent = `${hint} · 每轮约 ${roundDuration}`;
  }

  function renderRoundAlertControl() {
    const enabled = state.draft.roundAlert;
    $('roundAlertToggle').checked = enabled;
    $('roundAlertHint').textContent = enabled
      ? '每轮第 1 拍响一次独立双铃；若第 1 组也是提醒组，两种提醒会叠加'
      : '已关闭：每轮开始不再响轮提醒';
  }

  function renderBeatChips() {
    const pattern = state.draft;
    $('beatGrid').innerHTML = pattern.accents.map(function (beatState, index) {
      const label = M.BEAT_LABELS[beatState] || '弱读';
      const nextLabel = M.BEAT_LABELS[M.BEAT_STATES[(M.BEAT_STATES.indexOf(beatState) + 1) % M.BEAT_STATES.length]];
      return `<button type="button" class="beat-chip" data-action="cycle-beat" data-beat-index="${index}" data-state="${beatState}" aria-label="第 ${index + 1} 拍，${label}。点击切换为${nextLabel}" title="点击切换：${label} → ${nextLabel}"><span class="beat-chip-index" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><span class="beat-chip-state" aria-hidden="true">${label}</span></button>`;
    }).join('');
    applyBeatColumns();
  }

  function renderRhythm() {
    const pattern = state.draft;
    $('meterBeatsDisplay').textContent = String(pattern.beatsPerGroup);
    $('meterUnitDisplay').textContent = String(pattern.beatUnit);
    const currentMeter = `${pattern.beatsPerGroup}/${pattern.beatUnit}`;
    $('meterPresets').querySelectorAll('.meter-chip').forEach(function (chip) {
      chip.setAttribute('aria-pressed', String(chip.dataset.meter === currentMeter));
    });
    $('beatsInput').value = String(pattern.beatsPerGroup);
    $('beatsDown').disabled = pattern.beatsPerGroup <= M.BEATS_MIN;
    $('beatsUp').disabled = pattern.beatsPerGroup >= M.BEATS_MAX;
    $('beatUnitSelect').value = String(pattern.beatUnit);
    renderBeatChips();
  }

  function renderBeatSteps() {
    const pattern = state.draft;
    let html = '';
    for (let i = 0; i < pattern.beatsPerGroup; i += 1) {
      html += `<span class="step-mark" data-strength="${pattern.accents[i]}" data-beat-index="${i}"></span>`;
    }
    $('beatSteps').innerHTML = html;
  }

  function syncPlayButton() {
    const button = $('playBtn');
    const playing = state.playing;
    const paused = playing && state.paused;
    button.classList.toggle('is-playing', playing);
    button.classList.toggle('is-paused', paused);
    button.setAttribute('aria-pressed', String(playing));
    button.disabled = !engine.supported || state.pauseBusy || (playing && state.starting);
    $('playBtnText').textContent = playing ? (paused ? '继续练习' : '暂停练习') : '开始练习';
    $('playIcon').innerHTML = playing && !paused ? icon('pause', 18) : icon('play', 18);
    const endButton = $('endBtn');
    if (endButton) endButton.disabled = !playing;
    document.querySelectorAll('[data-preview]').forEach(function (previewButton) {
      previewButton.disabled = !engine.supported || paused || state.pauseBusy;
    });
  }

  function syncNextRoundButton() {
    const button = $('nextRoundBtn');
    if (!button) return;
    const live = state.live;
    const total = state.draft.loopCount;
    const canSkip = Boolean(state.playing && !state.paused && !state.starting && !state.awaitingFirstBeat
      && live && !live.isCountIn);
    const isLastRound = canSkip && total > 0 && live.loop >= total - 1;
    const label = isLastRound ? '完成练习' : '下一轮';
    button.disabled = !canSkip;
    $('nextRoundBtnText').textContent = label;
    button.setAttribute('aria-label', label);
    button.title = canSkip
      ? (isLastRound
        ? '这是最后一轮：点击直接结束整轮练习'
        : '跳过当前轮剩余步骤，从下一轮第 1 步第 1 组第 1 拍开始')
      : state.playing && state.paused
        ? '已暂停：继续练习后才能跳到下一轮'
        : '开始练习后可用';
  }

  // ---------------------------------------------------------------------------
  // 渲染：循环、拍号、细分、声音
  // ---------------------------------------------------------------------------

  function updateStepDurations() {
    const pattern = state.draft;
    const secondsPerGroup = pattern.beatsPerGroup * 60 / pattern.bpm;
    document.querySelectorAll('.step-name-duration').forEach(function (node) {
      const groups = Number(node.dataset.stepGroups) || 0;
      node.textContent = `约 ${formatDuration(groups * secondsPerGroup)}`;
    });
  }

  function renderSegments() {
    const pattern = state.draft;
    const stepCounts = pattern.segments.map(function (segment) {
      return M.segmentStepRanges(segment).length;
    });
    $('segmentsContainer').innerHTML = pattern.segments.map(function (segment, segmentIndex) {
      const reminders = new Set(segment.reminders);
      let cells = '';
      for (let i = 0; i < segment.groups; i += 1) {
        const group = i + 1;
        const isReminder = reminders.has(group);
        const bell = isReminder ? `<span class="group-bell" aria-hidden="true">${icon('bell', 11)}</span>` : '';
        const description = isReminder ? '提醒组，点击取消提醒' : '普通组，点击设为提醒组';
        cells += `<button type="button" class="group-cell${isReminder ? ' is-reminder' : ''}" data-action="toggle-reminder" data-group="${group}" aria-pressed="${isReminder}" aria-label="第 ${segmentIndex + 1} 段第 ${group} 组，${description}" title="${isReminder ? '提醒组：点击取消' : '点击设为提醒组'}">${bell}<span aria-hidden="true">${group}</span></button>`;
      }
      const canMoveUp = segmentIndex > 0;
      const canMoveDown = segmentIndex < pattern.segments.length - 1;
      const canRemove = pattern.segments.length > 1;
      let stepsBefore = 0;
      for (let i = 0; i < segmentIndex; i += 1) stepsBefore += stepCounts[i];
      const steps = M.segmentStepRanges(segment);
      const stepNames = Array.isArray(pattern.stepNames) && Array.isArray(pattern.stepNames[segmentIndex])
        ? pattern.stepNames[segmentIndex]
        : [];
      const stepRows = steps.map(function (step, stepIndex) {
        const globalNumber = stepsBefore + stepIndex + 1;
        const groupCount = step.end - step.start + 1;
        const rangeText = step.start === step.end ? `第 ${step.start} 组` : `第 ${step.start}–${step.end} 组`;
        const duration = groupCount * pattern.beatsPerGroup * 60 / pattern.bpm;
        const nameValue = typeof stepNames[stepIndex] === 'string' ? stepNames[stepIndex] : '';
        return `<label class="step-name-item">
          <span class="step-name-info">
            <span class="step-name-index">第 ${globalNumber} 步</span>
            <span class="step-name-meta"><span class="step-name-range">${rangeText}</span><span class="step-name-duration" data-step-groups="${groupCount}">约 ${formatDuration(duration)}</span></span>
          </span>
          <input type="text" class="step-name-input" data-step-name="${stepIndex}" maxlength="${M.STEP_NAME_MAX}" placeholder="可选" value="${escapeHtml(nameValue)}" aria-label="第 ${globalNumber} 步名称（可选）" autocomplete="off" spellcheck="false">
        </label>`;
      }).join('');
      return `<section class="segment-block" data-segment-index="${segmentIndex}" aria-label="第 ${segmentIndex + 1} 段">
        <div class="segment-head">
          <div class="segment-title">
            <span class="seg-index" aria-hidden="true">${String(segmentIndex + 1).padStart(2, '0')}</span>
            <h3>第 ${segmentIndex + 1} 段</h3>
            <span class="seg-meta">${segment.groups} 组 · ${segment.reminders.length} 个组提醒</span>
          </div>
          <div class="segment-actions">
            <div class="stepper" role="group" aria-label="第 ${segmentIndex + 1} 段组数">
              <button type="button" data-action="group-dec" aria-label="第 ${segmentIndex + 1} 段减少 1 组" ${segment.groups <= M.GROUPS_MIN ? 'disabled' : ''}>−</button>
              <input type="number" data-role="group-input" min="${M.GROUPS_MIN}" max="${M.GROUPS_MAX}" step="1" inputmode="numeric" value="${segment.groups}" aria-label="第 ${segmentIndex + 1} 段组数，${M.GROUPS_MIN} 到 ${M.GROUPS_MAX}">
              <button type="button" data-action="group-inc" aria-label="第 ${segmentIndex + 1} 段增加 1 组" ${segment.groups >= M.GROUPS_MAX ? 'disabled' : ''}>+</button>
            </div>
            <div class="segment-tools">
              <button type="button" class="icon-btn" data-action="segment-up" aria-label="上移第 ${segmentIndex + 1} 段" title="上移分段" ${canMoveUp ? '' : 'disabled'}>${icon('up', 15)}</button>
              <button type="button" class="icon-btn" data-action="segment-down" aria-label="下移第 ${segmentIndex + 1} 段" title="下移分段" ${canMoveDown ? '' : 'disabled'}>${icon('down', 15)}</button>
              <button type="button" class="icon-btn icon-danger" data-action="segment-remove" aria-label="移除第 ${segmentIndex + 1} 段" title="移除分段" ${canRemove ? '' : 'disabled'}>${icon('trash', 15)}</button>
            </div>
          </div>
        </div>
        <div class="group-grid" role="group" aria-label="第 ${segmentIndex + 1} 段提醒组，点击组号切换提醒">${cells}</div>
        <div class="step-names">
          <div class="step-names-head">
            <span class="step-names-title">步骤名称</span>
            <span class="step-names-note">从第 1 组和每个提醒组开始划分步骤；名称可不填，留空显示“第 N 步”</span>
          </div>
          <div class="step-name-list">${stepRows}</div>
        </div>
      </section>`;
    }).join('');
    applyLiveHighlights();
  }

  function renderFeel() {
    const pattern = state.draft;
    $('feelOptions').querySelectorAll('.feel-btn').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.dataset.subdivision === pattern.subdivision));
    });
    const def = M.findSubdivision(pattern.subdivision);
    $('subdivisionDesc').textContent = def ? def.description : '';

    const swingActive = pattern.subdivision === 'swing';
    const swingSlider = $('swingSlider');
    swingSlider.value = String(pattern.swing);
    swingSlider.disabled = !swingActive;
    swingSlider.setAttribute('aria-valuetext', `${pattern.swing}% 摇摆`);
    fillRange(swingSlider);
    $('swingValue').textContent = `${pattern.swing}%`;
    $('swingBlock').classList.toggle('is-disabled', !swingActive);
    $('swingHint').textContent = swingActive
      ? `反拍落在本拍的 ${pattern.swing}% 处：数值越大，摇摆感越明显；67% 接近三连音。`
      : '当前细分不使用 Swing。选择「Swing」细分后可调整反拍位置。';

    $('countInControl').querySelectorAll('.seg-btn').forEach(function (button) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.countIn) === pattern.countInGroups));
    });
    $('leadinDesc').textContent = pattern.countInGroups === 0
      ? '直接进入循环'
      : `开始前 ${pattern.countInGroups} 组`;
  }

  function renderSound() {
    const pattern = state.draft;
    $('beatSoundSelect').value = pattern.beatSound;
    $('alertSoundSelect').value = pattern.alertSound;
    ['masterVolume', 'subVolume', 'alertVolume'].forEach(function (key) {
      const input = $(key);
      input.value = String(pattern[key]);
      input.setAttribute('aria-valuetext', `${pattern[key]}%`);
      fillRange(input);
      $(`${key}Out`).textContent = `${pattern[key]}%`;
    });
  }

  // ---------------------------------------------------------------------------
  // 渲染：模式库与状态指示
  // ---------------------------------------------------------------------------

  function renderLibrary() {
    $('modeCountTop').textContent = String(state.modes.length);
    $('exportBtn').disabled = state.modes.length === 0;
    $('modesEmpty').hidden = state.modes.length > 0;
    $('modesList').hidden = state.modes.length === 0;
    $('modesList').innerHTML = state.modes.map(function (mode) {
      const active = mode.id === state.activeModeId;
      const activeDirty = active && isDirty();
      const stateLabel = active
        ? `<span class="mode-state-label${activeDirty ? ' is-dirty' : ''}">${activeDirty ? '当前 · 已修改' : '当前'}</span>`
        : '';
      const detail = mode.pattern.segments.length > 1
        ? `<p class="mode-detail">${escapeHtml(M.describeSections(mode.pattern))}</p>`
        : '';
      return `<article class="mode-card${active ? ' is-active' : ''}${activeDirty ? ' is-dirty' : ''}" data-mode-id="${escapeHtml(mode.id)}">
        <div class="mode-main">
          <div class="mode-title-row"><h3 class="mode-name">${escapeHtml(mode.name)}</h3>${stateLabel}</div>
          <p class="mode-desc">${escapeHtml(M.summarizePattern(mode.pattern))}</p>${detail}
        </div>
        <div class="mode-actions">
          <button type="button" class="btn btn-load" data-mode-action="load" aria-label="载入模式：${escapeHtml(mode.name)}">载入</button>
          <button type="button" class="icon-btn" data-mode-action="duplicate" aria-label="复制模式：${escapeHtml(mode.name)}" title="复制模式">${icon('copy', 15)}</button>
          <button type="button" class="icon-btn" data-mode-action="rename" aria-label="重命名模式：${escapeHtml(mode.name)}" title="重命名模式">${icon('pencil', 15)}</button>
          <button type="button" class="icon-btn icon-danger" data-mode-action="delete" aria-label="删除模式：${escapeHtml(mode.name)}" title="删除模式">${icon('trash', 15)}</button>
        </div>
      </article>`;
    }).join('');
  }

  function updateIndicators() {
    const active = activeMode();
    const dirty = isDirty();

    const pill = $('storageStatus');
    if (!state.storageOK) {
      pill.dataset.state = 'error';
      $('storageStatusText').textContent = '本地存储不可用';
      pill.title = '浏览器未允许本地存储。请使用「导出备份」保留模式。';
    } else if (state.storageLoad === 'unreadable') {
      pill.dataset.state = 'error';
      $('storageStatusText').textContent = '旧数据读取失败 · 已保留原副本';
      pill.title = '检测到本机原有数据无法读取，原始内容已另存到恢复副本且暂未被覆盖。可先导出当前备份；不要清除浏览器站点数据。';
    } else if (dirty) {
      pill.dataset.state = 'dirty';
      $('storageStatusText').textContent = active ? '草稿已自动保存' : '未保存的草稿';
      pill.title = '当前配置已自动保存为草稿（双副本）；点击「保存模式」后才会写入模式库。';
    } else {
      pill.dataset.state = 'ok';
      $('storageStatusText').textContent = '已保存在本机';
      pill.title = '当前配置与模式库会自动保存在这台设备的浏览器中，并保留一份备用副本。';
    }

    $('activeModeName').textContent = active ? active.name : M.autoModeName(state.draft);
    const stateTag = $('activeModeState');
    if (!active) {
      stateTag.textContent = '未保存的草稿';
      stateTag.className = 'state-tag is-new';
    } else if (dirty) {
      stateTag.textContent = '已修改，未保存';
      stateTag.className = 'state-tag is-dirty';
    } else {
      stateTag.textContent = '已保存';
      stateTag.className = 'state-tag is-clean';
    }

    if (active) {
      const cards = $('modesList').querySelectorAll('.mode-card');
      for (let i = 0; i < cards.length; i += 1) {
        const card = cards[i];
        if (card.dataset.modeId !== state.activeModeId) continue;
        card.classList.add('is-active');
        card.classList.toggle('is-dirty', dirty);
        const label = card.querySelector('.mode-state-label');
        if (label) {
          label.classList.toggle('is-dirty', dirty);
          label.textContent = dirty ? '当前 · 已修改' : '当前';
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 渲染：实时节拍
  // ---------------------------------------------------------------------------

  function animatePulse() {
    if (reduceMotion.matches) return;
    const ring = $('pulseRing');
    const dial = $('pulseDial');
    if (!ring || !dial || typeof ring.animate !== 'function') return;
    try {
      ring.getAnimations().forEach(function (animation) { animation.cancel(); });
      ring.animate([
        { transform: 'scale(0.93)', opacity: 0.82 },
        { transform: 'scale(1.22)', opacity: 0.14 },
      ], {
        duration: 520,
        easing: 'cubic-bezier(0.16, 0.7, 0.25, 1)',
      });
      dial.getAnimations().forEach(function (animation) { animation.cancel(); });
      dial.animate([
        { transform: 'scale(1.025)' },
        { transform: 'scale(1)' },
      ], { duration: 190, easing: 'ease-out' });
    } catch (_error) {
      // 不支持 Web Animations 时保持纯静态的视觉节拍。
    }
  }

  function applyLiveHighlights() {
    const pattern = state.draft;
    const live = state.live || previewLive(pattern);
    document.querySelectorAll('.group-cell.is-current').forEach(function (node) {
      node.classList.remove('is-current');
      node.removeAttribute('aria-current');
    });
    document.querySelectorAll('.segment-block.is-active').forEach(function (node) {
      node.classList.remove('is-active');
    });
    document.querySelectorAll('.beat-chip.is-live').forEach(function (node) {
      node.classList.remove('is-live');
    });
    document.querySelectorAll('#beatSteps .step-mark.is-current').forEach(function (node) {
      node.classList.remove('is-current');
    });

    const showingBeat = state.playing && !state.starting && !state.awaitingFirstBeat;
    if (showingBeat && !live.isCountIn) {
      const segment = document.querySelector(`#segmentsContainer .segment-block[data-segment-index="${live.segmentIndex}"]`);
      if (segment) {
        segment.classList.add('is-active');
        const cell = segment.querySelector(`.group-cell[data-group="${live.groupInSegment}"]`);
        if (cell) {
          cell.classList.add('is-current');
          cell.setAttribute('aria-current', 'true');
        }
      }
    }
    if (showingBeat) {
      const chip = document.querySelector(`#beatGrid .beat-chip[data-beat-index="${live.beatIndex}"]`);
      if (chip) chip.classList.add('is-live');
    }
    const mark = document.querySelector(`#beatSteps .step-mark[data-beat-index="${live.beatIndex}"]`);
    if (mark) mark.classList.add('is-current');
  }

  function renderLive(options) {
    const opt = options || {};
    const pattern = state.draft;
    const live = state.live || previewLive(pattern);
    const panel = $('livePanel');
    const beatNumber = live.beatInGroup || 1;
    const loopTotal = pattern.loopCount;
    const loopIndex = Number.isInteger(live.loop) ? live.loop : 0;
    const showingBeat = state.playing && !state.starting && !state.awaitingFirstBeat;
    const alertNow = showingBeat && !state.paused && !live.isCountIn && live.isReminder && beatNumber === 1;
    const roundAlertNow = showingBeat && !state.paused && !live.isCountIn && live.roundAlertNow === true;
    const loopProgress = loopTotal > 0
      ? `第 ${loopIndex + 1} / ${loopTotal} 轮`
      : `第 ${loopIndex + 1} 轮`;
    const completedLoops = !state.playing ? state.completedLoops : 0;

    let uiState = 'idle';
    let statusText = '准备就绪';
    let positionText = `第 1 段 · 第 1 / ${pattern.segments[0].groups} 组 · ${loopProgress}`;
    let cueKind = 'idle';
    let cueText = '点击「开始练习」或按空格键';
    let cueHidden = false;

    if (state.playing && state.paused) {
      uiState = 'paused';
      statusText = '已暂停';
      if (state.awaitingFirstBeat) {
        positionText = `第 1 段 · 第 1 / ${pattern.segments[0].groups} 组 · ${loopProgress}`;
      } else if (live.isCountIn) {
        positionText = `预备拍 · 第 ${live.countInIndex} / ${live.countInTotal} 组`;
      } else {
        positionText = `第 ${live.segmentIndex + 1} 段 · 第 ${live.groupInSegment} / ${live.segmentGroups} 组 · ${loopProgress}`;
      }
      cueKind = 'paused';
      cueText = '已暂停 · 点击「继续练习」从当前位置继续';
    } else if (state.playing) {
      if (state.starting || state.awaitingFirstBeat) {
        uiState = 'starting';
        statusText = state.starting ? '正在启动音频…' : '准备第一拍…';
        cueHidden = true;
      } else if (live.isCountIn) {
        uiState = 'countin';
        statusText = '预备拍';
        positionText = `预备拍 · 第 ${live.countInIndex} / ${live.countInTotal} 组`;
        cueKind = 'countin';
        cueText = '预备拍 · 只数主拍，不触发提醒';
      } else {
        uiState = 'playing';
        statusText = '正在练习';
        positionText = `第 ${live.segmentIndex + 1} 段 · 第 ${live.groupInSegment} / ${live.segmentGroups} 组 · ${loopProgress}`;
        if (roundAlertNow) {
          cueKind = 'alert';
          cueText = alertNow
            ? `第 ${loopIndex + 1} 轮开始 · 轮提醒 + 组提醒`
            : `第 ${loopIndex + 1} 轮开始 · 轮提醒`;
        } else if (alertNow) {
          cueKind = 'alert';
          cueText = `组提醒叠加 · 第 ${live.groupInSegment} 组第 1 拍`;
        } else if (live.beatStrength === 'mute') {
          cueKind = 'muted';
          cueText = '静音拍 · 在心里延续律动';
        } else {
          cueHidden = true;
          cueText = '';
        }
      }
    } else if (completedLoops > 0) {
      uiState = 'complete';
      statusText = '练习完成';
      positionText = `已完成 ${completedLoops} / ${completedLoops} 轮`;
      cueKind = 'complete';
      cueText = `整轮 ${completedLoops} 次已完成 · 点击「开始练习」可重新开始`;
    }

    panel.dataset.state = uiState;
    panel.dataset.tone = live.beatStrength || 'accent';
    panel.dataset.alert = String(alertNow || roundAlertNow);
    $('liveStatusText').textContent = statusText;
    $('livePosition').textContent = positionText;
    $('liveBeatLabel').textContent = `第 ${beatNumber} 拍`;
    $('liveBeatNumber').textContent = String(beatNumber);
    $('liveBeatsTotal').textContent = String(pattern.beatsPerGroup);
    $('liveStrength').textContent = M.BEAT_LABELS[live.beatStrength] || '重读';
    const cue = $('liveCue');
    cue.dataset.kind = cueKind;
    cue.classList.toggle('is-hidden', cueHidden);
    $('liveCueText').textContent = cueText;

    const stepInfo = M.getStepInfo(
      pattern,
      Number.isInteger(live.segmentIndex) ? live.segmentIndex : 0,
      Number.isInteger(live.groupInSegment) ? live.groupInSegment : 1
    );
    const showStep = Boolean(stepInfo) && uiState !== 'complete' && uiState !== 'countin' && !live.isCountIn;
    $('liveStep').hidden = !showStep;
    if (showStep) {
      $('liveStepKicker').textContent = `当前步骤 · 第 ${stepInfo.globalNumber} / ${stepInfo.totalCount} 步`;
      $('liveStepName').textContent = stepInfo.name;
    }

    applyLiveHighlights();
    if (opt.animate) animatePulse();
    syncNextRoundButton();
    updateWakeLockUI();
  }

  function renderAll(options) {
    const opt = options || {};
    deferredRender = false;
    renderTempo();
    renderLoopControl();
    renderRoundAlertControl();
    renderPlanHeader();
    renderSegments();
    renderRhythm();
    renderFeel();
    renderSound();
    renderLibrary();
    renderBeatSteps();
    renderLive();
    syncPlayButton();
    updateIndicators();
    if (opt.focusSelector) focusAfterRender(opt.focusSelector, opt.fallbackSelector);
  }

  // ---------------------------------------------------------------------------
  // 播放与调度
  // ---------------------------------------------------------------------------

  function visualFrame() {
    rafId = null;
    if (!engine || !engine.isScheduling() || engine.isPaused()) return;
    engine.drainVisual();
    if (engine.isScheduling() && !engine.isPaused()) rafId = window.requestAnimationFrame(visualFrame);
  }

  function ensureRaf() {
    if (rafId === null && engine && !engine.isPaused()) rafId = window.requestAnimationFrame(visualFrame);
  }

  function stopRaf() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function handleEngineBeat(event) {
    state.live = event;
    state.starting = false;
    state.awaitingFirstBeat = false;
    renderLive({ animate: true });
  }

  function handleEngineStart() {
    state.starting = false;
    state.awaitingFirstBeat = true;
    syncPlayButton();
    renderLive();
    ensureRaf();
  }

  function handleEngineStop() {
    stopRaf();
    state.starting = false;
    state.playing = false;
    state.paused = false;
    state.pauseBusy = false;
    state.awaitingFirstBeat = false;
    state.completedLoops = 0;
    state.live = previewLive(state.draft);
    releaseWakeLock();
    syncPlayButton();
    renderLive();
  }

  function handleEngineComplete(finalEvent) {
    stopRaf();
    state.starting = false;
    state.playing = false;
    state.paused = false;
    state.pauseBusy = false;
    state.awaitingFirstBeat = false;
    state.completedLoops = finalEvent && Number.isInteger(finalEvent.loop)
      ? finalEvent.loop + 1
      : state.draft.loopCount;
    state.live = previewLive(state.draft);
    releaseWakeLock();
    syncPlayButton();
    renderLive();
    if (state.completedLoops > 0) {
      showToast(`已完成 ${state.completedLoops} 轮循环，练习已自动停止。`, 'success', 4200);
    }
  }

  async function startPlayback() {
    if (state.playing) return;
    state.completedLoops = 0;
    state.playing = true;
    state.paused = false;
    state.pauseBusy = false;
    state.starting = true;
    state.awaitingFirstBeat = true;
    state.live = previewLive(state.draft);
    acquireWakeLock();
    syncPlayButton();
    renderLive();
    try {
      await engine.start();
    } catch (error) {
      if (state.playing) handleEngineStop();
      showToast(`无法启动音频：${error && error.message ? error.message : '未知错误'}`, 'error', 5200);
    }
  }

  async function pausePlayback() {
    if (!state.playing || state.paused || state.pauseBusy || state.starting) return;
    state.paused = true;
    state.pauseBusy = true;
    stopRaf();
    releaseWakeLock();
    syncPlayButton();
    renderLive();
    try {
      const paused = await engine.pause();
      if (!paused && state.playing) {
        state.paused = false;
        state.pauseBusy = false;
        acquireWakeLock();
        ensureRaf();
        syncPlayButton();
        renderLive();
        return;
      }
    } catch (error) {
      if (state.playing) {
        state.paused = false;
        state.pauseBusy = false;
        acquireWakeLock();
        ensureRaf();
        syncPlayButton();
        renderLive();
        showToast(`暂停失败：${error && error.message ? error.message : '未知错误'}`, 'error', 4800);
      }
      return;
    }
    state.pauseBusy = false;
    if (state.playing) {
      syncPlayButton();
      renderLive();
    }
  }

  async function resumePlayback() {
    if (!state.playing || !state.paused || state.pauseBusy) return;
    state.pauseBusy = true;
    syncPlayButton();
    renderLive();
    try {
      const resumed = await engine.resume();
      if (!resumed) {
        state.pauseBusy = false;
        if (state.playing) {
          syncPlayButton();
          renderLive();
        }
        return;
      }
    } catch (error) {
      state.pauseBusy = false;
      syncPlayButton();
      renderLive();
      if (state.playing) showToast(`继续失败：${error && error.message ? error.message : '未知错误'}`, 'error', 4800);
      return;
    }
    if (!state.playing) {
      state.pauseBusy = false;
      return;
    }
    state.paused = false;
    state.pauseBusy = false;
    acquireWakeLock();
    ensureRaf();
    syncPlayButton();
    renderLive();
  }

  function endPlayback() {
    if (!state.playing) return;
    if (engine.isRunning() || engine.isScheduling()) engine.stop();
    else handleEngineStop();
    showToast('已结束本次练习。', 'info', 2400);
  }

  function togglePlayback() {
    if (state.playing) {
      if (state.paused) resumePlayback();
      else pausePlayback();
    } else {
      startPlayback();
    }
  }

  function goToNextRound() {
    if (!state.playing || state.paused || state.starting || state.awaitingFirstBeat) return;
    const live = state.live;
    if (!live || live.isCountIn || !engine.isScheduling()) return;
    const currentLoop = Number.isInteger(live.loop) ? live.loop : 0;
    const targetLoop = currentLoop + 1;
    const totalLoops = state.draft.loopCount;
    if (totalLoops > 0 && targetLoop >= totalLoops) {
      engine.finishNow(currentLoop);
      return;
    }
    if (engine.jumpToLoop(targetLoop)) {
      state.awaitingFirstBeat = true;
      state.starting = false;
      state.completedLoops = 0;
      state.live = previewLive(state.draft, targetLoop);
      renderLive();
      ensureRaf();
      showToast(`已跳到第 ${targetLoop + 1} 轮。`, 'info', 2000);
    }
  }

  // ---------------------------------------------------------------------------
  // 修改草稿：实时类与结构类
  // ---------------------------------------------------------------------------

  function setBpm(value, options) {
    const opt = options || {};
    const bpm = M.clampInt(value, M.BPM_MIN, M.BPM_MAX, state.draft.bpm);
    if (bpm === state.draft.bpm) {
      if (opt.syncInput) $('bpmInput').value = String(state.draft.bpm);
      return;
    }
    state.draft = { ...state.draft, bpm: bpm };
    state.completedLoops = 0;
    engine.updateConfig(state.draft);
    persist();
    renderTempo();
    renderLoopControl();
    updateStepDurations();
    renderPlanHeader();
    renderLive();
    updateIndicators();
  }

  function nudgeBpm(delta, event) {
    const amount = event && event.shiftKey ? delta * 5 : delta;
    setBpm(state.draft.bpm + amount);
  }

  /**
   * 结构性修改（拍数 / 强弱 / 分段 / 提醒）会让引擎从头重排。
   * 若修改发生在数字输入框失焦时，先更新状态、暂缓重绘 DOM，
   * 避免吞掉用户紧接着点击的按钮；click 结束后再补上重绘。
   */
  function applyStructuralChange(next, options) {
    const opt = options || {};
    const previous = state.draft;
    const signatureChanged = M.structuralSignature(previous) !== M.structuralSignature(next);
    state.draft = next;
    state.completedLoops = 0;
    const result = engine.updateConfig(next);
    persist();

    if (signatureChanged) {
      state.live = previewLive(next);
      if (state.playing) state.awaitingFirstBeat = true;
    }

    if (opt.deferRenderIfPointerDown && pointerDown) {
      deferredRender = true;
      deferredToast = result === 'restarted'
        ? (state.paused ? '循环结构已更新，继续练习后会从头开始。' : '循环结构已更新，播放已从头开始。')
        : null;
      return;
    }
    renderAll({ focusSelector: opt.focusSelector, fallbackSelector: opt.fallbackSelector });
    if (result === 'restarted') {
      showToast(state.paused ? '循环结构已更新，继续练习后会从头开始。' : '循环结构已更新，播放已从头开始。', 'info', 2600);
      ensureRaf();
    }
  }

  function flushDeferredRender() {
    if (!deferredRender) return;
    const message = deferredToast;
    deferredToast = null;
    renderAll();
    if (message) showToast(message, 'info', 2600);
  }

  function scheduleDeferredFlush() {
    if (deferredTimer !== null) clearTimeout(deferredTimer);
    deferredTimer = setTimeout(function () {
      deferredTimer = null;
      flushDeferredRender();
    }, 0);
  }

  function handleTap() {
    const result = M.addTap(state.tapTimes, performance.now());
    state.tapTimes = result.taps;
    if (!reduceMotion.matches && typeof $('tapBtn').animate === 'function') {
      try {
        $('tapBtn').getAnimations().forEach(function (animation) { animation.cancel(); });
        $('tapBtn').animate([
          { transform: 'scale(1)' },
          { transform: 'scale(0.94)' },
          { transform: 'scale(1)' },
        ], { duration: 170, easing: 'ease-out' });
      } catch (_error) {
        // 忽略动画错误。
      }
    }
    if (result.bpm !== null) setBpm(result.bpm);
  }

  // ---------------------------------------------------------------------------
  // 保存 / 重命名 / 确认弹窗
  // ---------------------------------------------------------------------------

  function openNameDialog(context) {
    refreshModesFromStorageBeforeChange();
    state.nameContext = context;
    const input = $('modeNameInput');
    $('nameError').textContent = '';
    if (context.type === 'save') {
      const active = activeMode();
      const dirty = active && isDirty();
      $('nameDialogEyebrow').textContent = 'SAVE MODE';
      $('nameDialogTitle').textContent = dirty ? '保存当前修改' : '保存为模式';
      $('nameDialogDesc').textContent = dirty
        ? '保持同名会更新当前模式；换成新名称会另存为一个新模式。'
        : '给这套循环起个名字，以后可以一键载入。';
      $('nameSubmitBtn').textContent = dirty ? '保存修改' : '保存模式';
      input.value = active ? active.name : M.autoModeName(state.draft);
    } else {
      const mode = state.modes.find(function (item) { return item.id === context.modeId; });
      if (!mode) {
        state.nameContext = null;
        return;
      }
      $('nameDialogEyebrow').textContent = 'RENAME MODE';
      $('nameDialogTitle').textContent = '重命名模式';
      $('nameDialogDesc').textContent = '只修改模式名称，不会改变它的速度、分段或音色设置。';
      $('nameSubmitBtn').textContent = '保存名称';
      input.value = mode.name;
    }
    updateNameHint();
    const dialog = $('nameDialog');
    if (!dialog.open) dialog.showModal();
    input.focus();
    input.select();
  }

  function updateNameHint() {
    const context = state.nameContext;
    const hint = $('nameHint');
    if (!context) {
      hint.textContent = '';
      hint.classList.remove('is-warning');
      return;
    }
    let normalized;
    try {
      normalized = M.validateModeName($('modeNameInput').value);
    } catch (_error) {
      hint.textContent = '';
      hint.classList.remove('is-warning');
      return;
    }
    if (context.type === 'save') {
      const existing = state.modes.find(function (mode) { return mode.name === normalized; });
      if (!existing) {
        hint.textContent = `将创建新模式「${normalized}」。`;
        hint.classList.remove('is-warning');
      } else if (existing.id === state.activeModeId) {
        hint.textContent = isDirty()
          ? `将把当前改动保存到「${existing.name}」。`
          : `「${existing.name}」已经是最新状态；换个名称可另存为新模式。`;
        hint.classList.remove('is-warning');
      } else {
        hint.textContent = `已有同名模式：保存会覆盖「${existing.name}」的原有配置。`;
        hint.classList.add('is-warning');
      }
      return;
    }
    const mode = state.modes.find(function (item) { return item.id === context.modeId; });
    if (!mode) return;
    if (normalized === mode.name) {
      hint.textContent = '名称没有变化。';
      hint.classList.remove('is-warning');
    } else if (state.modes.some(function (item) { return item.id !== mode.id && item.name === normalized; })) {
      hint.textContent = '已有同名模式，请换一个名称。';
      hint.classList.add('is-warning');
    } else {
      hint.textContent = '将只修改模式名称，不改变设置。';
      hint.classList.remove('is-warning');
    }
  }

  function closeNameDialog() {
    const dialog = $('nameDialog');
    if (dialog.open) dialog.close();
    state.nameContext = null;
  }

  function submitNameDialog(event) {
    event.preventDefault();
    const context = state.nameContext;
    if (!context) return;
    refreshModesFromStorageBeforeChange();
    let normalized;
    try {
      normalized = M.validateModeName($('modeNameInput').value);
    } catch (error) {
      $('nameError').textContent = error.message;
      $('modeNameInput').focus();
      return;
    }
    const now = new Date().toISOString();
    if (context.type === 'save') {
      const existing = state.modes.find(function (mode) { return mode.name === normalized; });
      if (existing) {
        existing.pattern = M.clone(state.draft);
        existing.updatedAt = now;
        state.activeModeId = existing.id;
        closeNameDialog();
        const saved = persist();
        renderAll();
        if (saved) showToast(`已保存到模式「${existing.name}」。`, 'success');
        else showToast('写入本机失败：模式仍保留在当前页面中，请立即点「导出备份」保存 JSON，不要刷新或关闭页面。', 'error', 8500);
      } else {
        const mode = M.makeMode(normalized, state.draft, now);
        state.modes.push(mode);
        state.activeModeId = mode.id;
        closeNameDialog();
        const saved = persist();
        renderAll();
        if (saved) showToast(`已创建模式「${mode.name}」。`, 'success');
        else showToast('写入本机失败：新模式仍保留在当前页面中，请立即点「导出备份」保存 JSON，不要刷新或关闭页面。', 'error', 8500);
      }
      return;
    }
    if (context.type === 'rename') {
      const mode = state.modes.find(function (item) { return item.id === context.modeId; });
      if (!mode) {
        closeNameDialog();
        return;
      }
      if (mode.name === normalized) {
        closeNameDialog();
        return;
      }
      if (state.modes.some(function (item) { return item.id !== mode.id && item.name === normalized; })) {
        $('nameError').textContent = '已有同名模式，请换一个名称。';
        $('modeNameInput').focus();
        return;
      }
      mode.name = normalized;
      mode.updatedAt = now;
      closeNameDialog();
      const saved = persist();
      renderAll();
      if (saved) showToast('已重命名模式。', 'success');
      else showToast('写入本机失败：重命名只在当前页面生效，请立即点「导出备份」保存 JSON。', 'error', 7600);
    }
  }

  function confirmAction(options) {
    return new Promise(function (resolve) {
      if (state.confirmResolver) settleConfirm(false);
      state.confirmResolver = resolve;
      $('confirmTitle').textContent = options.title || '请确认';
      $('confirmMessage').textContent = options.message || '';
      $('confirmOkBtn').textContent = options.confirmLabel || '确认';
      $('confirmOkBtn').className = `btn ${options.danger ? 'btn-danger' : 'btn-dark'}`;
      const dialog = $('confirmDialog');
      if (!dialog.open) dialog.showModal();
      $('confirmCancelBtn').focus();
    });
  }

  function settleConfirm(result) {
    const resolve = state.confirmResolver;
    state.confirmResolver = null;
    const dialog = $('confirmDialog');
    if (dialog.open) dialog.close();
    if (resolve) resolve(result);
  }

  async function loadModeFlow(modeId) {
    const mode = state.modes.find(function (item) { return item.id === modeId; });
    if (!mode) return;
    if (state.activeModeId === mode.id && !isDirty()) {
      showToast(`「${mode.name}」已经在使用中。`, 'info', 2600);
      return;
    }
    if (isDirty()) {
      const confirmed = await confirmAction({
        title: `载入模式「${mode.name}」？`,
        message: '当前配置有尚未保存为模式的修改，继续载入会替换它。已保存的模式库不会受影响。',
        confirmLabel: '继续载入',
        danger: false,
      });
      if (!confirmed) return;
    }
    loadModeNow(mode);
  }

  function loadModeNow(mode) {
    if (state.playing) engine.stop();
    state.draft = M.clone(mode.pattern);
    state.activeModeId = mode.id;
    state.live = previewLive(state.draft);
    state.awaitingFirstBeat = false;
    state.starting = false;
    state.tapTimes = [];
    state.completedLoops = 0;
    engine.updateConfig(state.draft);
    const saved = persist();
    renderAll();
    if (saved) showToast(`已载入模式「${mode.name}」。`, 'success');
    else showToast('已载入模式，但浏览器未能把当前选择写入本机；请用「导出备份」留存模式。', 'error', 6200);
  }

  function duplicateMode(modeId) {
    refreshModesFromStorageBeforeChange();
    const mode = state.modes.find(function (item) { return item.id === modeId; });
    if (!mode) return;
    if (state.modes.length >= M.MODES_MAX) {
      showToast(`最多保存 ${M.MODES_MAX} 个模式，请先删除部分模式。`, 'info', 3600);
      return;
    }
    const now = new Date().toISOString();
    const name = M.uniqueModeName(`${mode.name} 副本`, state.modes.map(function (item) { return item.name; }));
    const copy = {
      id: M.createId('mode'),
      name: name,
      pattern: M.clone(mode.pattern),
      createdAt: now,
      updatedAt: now,
    };
    const index = state.modes.indexOf(mode);
    state.modes.splice(index + 1, 0, copy);
    const saved = persist();
    renderLibrary();
    updateIndicators();
    if (saved) showToast(`已复制为「${name}」。`, 'success');
    else showToast('复制未写入本机：请立即点「导出备份」保存 JSON，不要刷新或关闭页面。', 'error', 7600);
  }

  async function deleteModeFlow(modeId) {
    refreshModesFromStorageBeforeChange();
    const mode = state.modes.find(function (item) { return item.id === modeId; });
    if (!mode) return;
    const active = mode.id === state.activeModeId;
    const confirmed = await confirmAction({
      title: `删除模式「${mode.name}」？`,
      message: active
        ? '这个模式会从本机模式库移除。当前配置会保留为未保存的草稿，不会丢失。'
        : '这个模式会从本机模式库移除，此操作无法撤销。',
      confirmLabel: '删除模式',
      danger: true,
    });
    if (!confirmed) return;
    state.modes = state.modes.filter(function (item) { return item.id !== modeId; });
    if (state.activeModeId === modeId) state.activeModeId = null;
    const saved = persist();
    renderAll();
    if (saved) showToast(`已删除模式「${mode.name}」。`, 'info');
    else showToast('删除未写入本机，刷新后该模式可能仍在；请检查本地存储是否可用。', 'error', 7000);
  }

  // ---------------------------------------------------------------------------
  // 导入 / 导出
  // ---------------------------------------------------------------------------

  function exportModes() {
    if (state.modes.length === 0) {
      showToast('还没有已保存的模式，请先点击「保存模式」。', 'info');
      return;
    }
    try {
      const bundle = M.buildExportBundle(state.modes);
      const blob = new Blob([`${JSON.stringify(bundle, null, 2)}\n`], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const now = new Date();
      const pad = function (value) { return String(value).padStart(2, '0'); };
      anchor.href = url;
      anchor.download = `拍刻-模式备份-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1200);
      showToast(`已导出 ${state.modes.length} 个模式。`, 'success');
    } catch (error) {
      showToast(`导出失败：${error && error.message ? error.message : '未知错误'}`, 'error');
    }
  }

  async function importFromFile(file) {
    if (!file) return;
    refreshModesFromStorageBeforeChange();
    if (file.size > 2 * 1024 * 1024) {
      showToast('文件超过 2 MB，暂时无法导入。', 'error', 4200);
      return;
    }
    let parsed;
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '');
      parsed = JSON.parse(text);
    } catch (_error) {
      showToast('导入失败：文件不是有效的 JSON。', 'error', 5200);
      return;
    }
    try {
      const incoming = M.parseImport(parsed);
      if (state.modes.length + incoming.length > M.MODES_MAX) {
        throw new Error(`导入后将超过 ${M.MODES_MAX} 个模式，请先删除部分模式`);
      }
      const names = state.modes.map(function (mode) { return mode.name; });
      const now = new Date().toISOString();
      const added = incoming.map(function (item) {
        const name = M.uniqueModeName(item.name, names);
        names.push(name);
        return {
          id: M.createId('mode'),
          name: name,
          pattern: item.pattern,
          createdAt: now,
          updatedAt: now,
        };
      });
      state.modes.push(...added);
      const saved = persist({ silent: true });
      renderLibrary();
      updateIndicators();
      if (saved) showToast(`已导入 ${added.length} 个模式，已合并到模式库。`, 'success', 3800);
      else showToast('模式已加入当前页面，但浏览器未能保存到本地；请导出备份。', 'error', 5500);
    } catch (error) {
      showToast(`导入失败：${error && error.message ? error.message : '文件内容无效'}`, 'error', 5600);
    }
  }

  // ---------------------------------------------------------------------------
  // 事件绑定
  // ---------------------------------------------------------------------------

  function bindEvents() {
    // ---- 播放、速度、打拍 ----
    $('playBtn').addEventListener('click', togglePlayback);
    $('nextRoundBtn').addEventListener('click', goToNextRound);
    $('endBtn').addEventListener('click', endPlayback);
    $('bpmDown').addEventListener('click', function (event) { nudgeBpm(-1, event); });
    $('bpmUp').addEventListener('click', function (event) { nudgeBpm(1, event); });
    $('bpmSlider').addEventListener('input', function (event) { setBpm(Number(event.target.value)); });
    $('bpmInput').addEventListener('change', function (event) {
      const raw = event.target.value.trim();
      if (raw === '') {
        event.target.value = String(state.draft.bpm);
        return;
      }
      setBpm(Number(raw), { syncInput: true });
      event.target.value = String(state.draft.bpm);
    });
    $('bpmInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.target.blur();
      } else if (event.key === 'Escape') {
        event.target.value = String(state.draft.bpm);
        event.target.blur();
      }
    });
    $('tapBtn').addEventListener('click', handleTap);

    // ---- 循环设计 ----
    const segments = $('segmentsContainer');
    segments.addEventListener('click', function (event) {
      const button = event.target.closest('button[data-action]');
      if (!button || !segments.contains(button)) return;
      const block = button.closest('.segment-block');
      if (!block) return;
      const segmentIndex = Number(block.dataset.segmentIndex);
      const action = button.dataset.action;
      const prefix = `#segmentsContainer .segment-block[data-segment-index="${segmentIndex}"]`;
      const segment = state.draft.segments[segmentIndex];
      if (!segment) return;

      if (action === 'toggle-reminder') {
        const group = Number(button.dataset.group);
        const next = M.withReminderToggled(state.draft, segmentIndex, group);
        applyStructuralChange(next, { focusSelector: `${prefix} .group-cell[data-group="${group}"]` });
        return;
      }
      if (action === 'group-inc' || action === 'group-dec') {
        const delta = action === 'group-inc' ? 1 : -1;
        const target = M.clampInt(segment.groups + delta, M.GROUPS_MIN, M.GROUPS_MAX, segment.groups);
        if (target === segment.groups) return;
        const next = M.withSegmentGroups(state.draft, segmentIndex, target);
        applyStructuralChange(next, {
          focusSelector: `${prefix} [data-action="${action}"]`,
          fallbackSelector: `${prefix} input[data-role="group-input"]`,
        });
        return;
      }
      if (action === 'segment-up' || action === 'segment-down') {
        const delta = action === 'segment-up' ? -1 : 1;
        const target = segmentIndex + delta;
        if (target < 0 || target >= state.draft.segments.length) return;
        const next = M.withMovedSegment(state.draft, segmentIndex, delta);
        applyStructuralChange(next, {
          focusSelector: `#segmentsContainer .segment-block[data-segment-index="${target}"] [data-action="${action}"]`,
          fallbackSelector: `#segmentsContainer .segment-block[data-segment-index="${target}"] input[data-role="group-input"]`,
        });
        return;
      }
      if (action === 'segment-remove') {
        if (state.draft.segments.length <= 1) return;
        const next = M.withRemovedSegment(state.draft, segmentIndex);
        applyStructuralChange(next, { focusSelector: '#addSegmentBtn' });
      }
    });

    segments.addEventListener('change', function (event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.dataset.role !== 'group-input') return;
      const block = input.closest('.segment-block');
      if (!block) return;
      const segmentIndex = Number(block.dataset.segmentIndex);
      const segment = state.draft.segments[segmentIndex];
      if (!segment) return;
      const raw = input.value.trim();
      if (raw === '') {
        input.value = String(segment.groups);
        return;
      }
      const count = M.clampInt(Number(raw), M.GROUPS_MIN, M.GROUPS_MAX, segment.groups);
      input.value = String(count);
      if (count === segment.groups) return;
      const next = M.withSegmentGroups(state.draft, segmentIndex, count);
      applyStructuralChange(next, { deferRenderIfPointerDown: true });
    });

    segments.addEventListener('keydown', function (event) {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.dataset.role !== 'group-input') return;
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        if (event.key === 'Escape') {
          const block = target.closest('.segment-block');
          const segment = block ? state.draft.segments[Number(block.dataset.segmentIndex)] : null;
          if (segment) target.value = String(segment.groups);
        }
        target.blur();
      }
    });

    $('addSegmentBtn').addEventListener('click', function () {
      if (state.draft.segments.length >= M.SEGMENTS_MAX) {
        showToast(`最多 ${M.SEGMENTS_MAX} 段，请先合并或移除部分分段。`, 'info', 3200);
        return;
      }
      const next = M.withAddedSegment(state.draft);
      const newIndex = next.segments.length - 1;
      applyStructuralChange(next, {
        focusSelector: `#segmentsContainer .segment-block[data-segment-index="${newIndex}"] input[data-role="group-input"]`,
      });
    });

    // ---- 步骤名称（可选；留空显示“第 N 步”）----
    segments.addEventListener('input', function (event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.dataset.stepName === undefined) return;
      const block = input.closest('.segment-block');
      if (!block) return;
      const segmentIndex = Number(block.dataset.segmentIndex);
      const stepIndex = Number(input.dataset.stepName);
      state.draft = M.withStepName(state.draft, segmentIndex, stepIndex, input.value);
      persist();
      renderLive();
      updateIndicators();
    });
    segments.addEventListener('change', function (event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.dataset.stepName === undefined) return;
      const block = input.closest('.segment-block');
      if (!block) return;
      const trimmed = input.value.replace(/\s+/g, ' ').trim();
      if (trimmed === input.value) return;
      const segmentIndex = Number(block.dataset.segmentIndex);
      const stepIndex = Number(input.dataset.stepName);
      input.value = trimmed;
      state.draft = M.withStepName(state.draft, segmentIndex, stepIndex, trimmed);
      persist();
      renderLive();
      updateIndicators();
    });

    // ---- 整轮循环次数 ----
    $('loopPresets').addEventListener('click', function (event) {
      const button = event.target.closest('[data-loop-count]');
      if (!button) return;
      const count = Number(button.dataset.loopCount);
      if (count === state.draft.loopCount) return;
      const next = M.withLoopCount(state.draft, count);
      applyStructuralChange(next, { focusSelector: `#loopPresets [data-loop-count="${count}"]` });
    });
    $('loopCountInput').addEventListener('change', function (event) {
      const raw = event.target.value.trim();
      if (raw === '') {
        event.target.value = state.draft.loopCount > 0 ? String(state.draft.loopCount) : '';
        return;
      }
      const count = M.clampInt(Number(raw), M.LOOP_MIN, M.LOOP_MAX, state.draft.loopCount || 20);
      event.target.value = String(count);
      if (count === state.draft.loopCount) return;
      applyStructuralChange(M.withLoopCount(state.draft, count), { deferRenderIfPointerDown: true });
    });
    $('loopCountInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.target.blur();
      } else if (event.key === 'Escape') {
        event.target.value = state.draft.loopCount > 0 ? String(state.draft.loopCount) : '';
        event.target.blur();
      }
    });
    $('roundAlertToggle').addEventListener('change', function (event) {
      const enabled = event.target.checked;
      if (enabled === state.draft.roundAlert) return;
      state.draft = { ...state.draft, roundAlert: enabled };
      state.completedLoops = 0;
      engine.updateConfig(state.draft);
      persist();
      renderRoundAlertControl();
      renderPlanHeader();
      renderLive();
      updateIndicators();
    });

    // ---- 拍号与强弱 ----
    $('meterPresets').addEventListener('click', function (event) {
      const chip = event.target.closest('.meter-chip');
      if (!chip) return;
      const meter = chip.dataset.meter;
      if (`${state.draft.beatsPerGroup}/${state.draft.beatUnit}` === meter) return;
      const next = M.withMeterPreset(state.draft, meter);
      applyStructuralChange(next, { focusSelector: `#meterPresets [data-meter="${meter}"]` });
    });
    $('beatsDown').addEventListener('click', function () {
      const next = M.withBeats(state.draft, state.draft.beatsPerGroup - 1);
      if (next.beatsPerGroup === state.draft.beatsPerGroup) return;
      applyStructuralChange(next, { focusSelector: '#beatsDown', fallbackSelector: '#beatsInput' });
    });
    $('beatsUp').addEventListener('click', function () {
      const next = M.withBeats(state.draft, state.draft.beatsPerGroup + 1);
      if (next.beatsPerGroup === state.draft.beatsPerGroup) return;
      applyStructuralChange(next, { focusSelector: '#beatsUp', fallbackSelector: '#beatsInput' });
    });
    $('beatsInput').addEventListener('change', function (event) {
      const raw = event.target.value.trim();
      if (raw === '') {
        event.target.value = String(state.draft.beatsPerGroup);
        return;
      }
      const count = M.clampInt(Number(raw), M.BEATS_MIN, M.BEATS_MAX, state.draft.beatsPerGroup);
      event.target.value = String(count);
      if (count === state.draft.beatsPerGroup) return;
      applyStructuralChange(M.withBeats(state.draft, count), { deferRenderIfPointerDown: true });
    });
    $('beatsInput').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.target.blur();
      } else if (event.key === 'Escape') {
        event.target.value = String(state.draft.beatsPerGroup);
        event.target.blur();
      }
    });
    $('beatUnitSelect').addEventListener('change', function (event) {
      const next = M.withBeatUnit(state.draft, Number(event.target.value));
      if (next.beatUnit === state.draft.beatUnit) return;
      applyStructuralChange(next, { deferRenderIfPointerDown: true });
    });
    $('beatGrid').addEventListener('click', function (event) {
      const chip = event.target.closest('.beat-chip[data-action="cycle-beat"]');
      if (!chip) return;
      const index = Number(chip.dataset.beatIndex);
      const next = M.withBeatStateCycled(state.draft, index);
      applyStructuralChange(next, { focusSelector: `#beatGrid .beat-chip[data-beat-index="${index}"]` });
    });
    $('resetAccentsBtn').addEventListener('click', function () {
      applyStructuralChange(M.withResetAccents(state.draft), { focusSelector: '#resetAccentsBtn' });
    });

    // ---- 细分、Swing、预备拍 ----
    $('feelOptions').addEventListener('click', function (event) {
      const button = event.target.closest('.feel-btn');
      if (!button) return;
      const subdivision = button.dataset.subdivision;
      if (!subdivision || subdivision === state.draft.subdivision) return;
      state.draft = { ...state.draft, subdivision: subdivision };
      state.completedLoops = 0;
      engine.updateConfig(state.draft);
      persist();
      renderFeel();
      renderLive();
      updateIndicators();
    });
    $('swingSlider').addEventListener('input', function (event) {
      const swing = M.clampInt(event.target.value, M.SWING_MIN, M.SWING_MAX, state.draft.swing);
      if (swing === state.draft.swing) return;
      state.draft = { ...state.draft, swing: swing };
      const wasCompleted = state.completedLoops > 0;
      state.completedLoops = 0;
      engine.updateConfig(state.draft);
      persist();
      event.target.setAttribute('aria-valuetext', `${swing}% 摇摆`);
      $('swingValue').textContent = `${swing}%`;
      fillRange(event.target);
      $('swingHint').textContent = state.draft.subdivision === 'swing'
        ? `反拍落在本拍的 ${swing}% 处：数值越大，摇摆感越明显；67% 接近三连音。`
        : '当前细分不使用 Swing。选择「Swing」细分后可调整反拍位置。';
      if (wasCompleted) renderLive();
      updateIndicators();
    });
    $('countInControl').addEventListener('click', function (event) {
      const button = event.target.closest('.seg-btn');
      if (!button) return;
      const count = Number(button.dataset.countIn);
      if (count === state.draft.countInGroups) return;
      state.draft = M.withCountIn(state.draft, count);
      const wasCompleted = state.completedLoops > 0;
      state.completedLoops = 0;
      engine.updateConfig(state.draft);
      persist();
      renderFeel();
      renderPlanHeader();
      if (wasCompleted) renderLive();
      updateIndicators();
      if (state.playing) showToast('预备拍设置会在下一次点击「开始练习」时生效。', 'info', 3000);
    });

    // ---- 音色与音量 ----
    $('beatSoundSelect').addEventListener('change', function (event) {
      if (event.target.value === state.draft.beatSound) return;
      state.draft = { ...state.draft, beatSound: event.target.value };
      const wasCompleted = state.completedLoops > 0;
      state.completedLoops = 0;
      engine.updateConfig(state.draft);
      persist();
      if (wasCompleted) renderLive();
      updateIndicators();
    });
    $('alertSoundSelect').addEventListener('change', function (event) {
      if (event.target.value === state.draft.alertSound) return;
      state.draft = { ...state.draft, alertSound: event.target.value };
      const wasCompleted = state.completedLoops > 0;
      state.completedLoops = 0;
      engine.updateConfig(state.draft);
      persist();
      if (wasCompleted) renderLive();
      updateIndicators();
    });
    document.querySelectorAll('input[data-volume]').forEach(function (input) {
      input.addEventListener('input', function (event) {
        const key = event.target.dataset.volume;
        const value = M.clampInt(event.target.value, M.VOLUME_MIN, M.VOLUME_MAX, state.draft[key]);
        if (value === state.draft[key]) return;
        state.draft = { ...state.draft, [key]: value };
        const wasCompleted = state.completedLoops > 0;
        state.completedLoops = 0;
        engine.updateConfig(state.draft);
        persist();
        event.target.setAttribute('aria-valuetext', `${value}%`);
        fillRange(event.target);
        $(`${key}Out`).textContent = `${value}%`;
        if (wasCompleted) renderLive();
        updateIndicators();
      });
    });
    document.querySelectorAll('[data-preview]').forEach(function (button) {
      button.addEventListener('click', async function () {
        try {
          await engine.preview(button.dataset.preview);
        } catch (error) {
          showToast(`无法试听：${error && error.message ? error.message : '音频不可用'}`, 'error', 4200);
        }
      });
    });

    // ---- 模式库 ----
    $('topSaveBtn').addEventListener('click', function () { openNameDialog({ type: 'save' }); });
    $('saveModeBtn').addEventListener('click', function () { openNameDialog({ type: 'save' }); });
    $('modesList').addEventListener('click', function (event) {
      const button = event.target.closest('[data-mode-action]');
      if (!button) return;
      const card = button.closest('.mode-card');
      if (!card) return;
      const modeId = card.dataset.modeId;
      const action = button.dataset.modeAction;
      if (action === 'load') loadModeFlow(modeId);
      else if (action === 'duplicate') duplicateMode(modeId);
      else if (action === 'rename') openNameDialog({ type: 'rename', modeId: modeId });
      else if (action === 'delete') deleteModeFlow(modeId);
    });
    $('importBtn').addEventListener('click', function () { $('importFile').click(); });
    $('exportBtn').addEventListener('click', exportModes);
    $('importFile').addEventListener('change', async function (event) {
      const input = event.target;
      const file = input.files && input.files[0];
      input.value = '';
      await importFromFile(file);
    });

    // ---- 保存 / 重命名弹窗 ----
    $('nameForm').addEventListener('submit', submitNameDialog);
    $('modeNameInput').addEventListener('input', function () {
      $('nameError').textContent = '';
      updateNameHint();
    });
    $('nameCancelBtn').addEventListener('click', closeNameDialog);
    $('nameDialog').addEventListener('cancel', function () { state.nameContext = null; });
    $('nameDialog').addEventListener('close', function () { state.nameContext = null; });

    // ---- 确认弹窗 ----
    $('confirmCancelBtn').addEventListener('click', function () { settleConfirm(false); });
    $('confirmOkBtn').addEventListener('click', function () { settleConfirm(true); });
    $('confirmDialog').addEventListener('cancel', function (event) {
      event.preventDefault();
      settleConfirm(false);
    });
    $('confirmDialog').addEventListener('close', function () {
      if (state.confirmResolver) {
        const resolve = state.confirmResolver;
        state.confirmResolver = null;
        resolve(false);
      }
    });

    // ---- 键盘快捷键 ----
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && $('nameDialog').open) return;
      if ($('nameDialog').open || $('confirmDialog').open) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const isTextInput = target.matches('textarea, select, input:not([type="range"]):not([type="checkbox"]):not([type="radio"])') || target.isContentEditable;
      if (event.code === 'Space') {
        // Space 是全局的开始 / 暂停 / 继续键：即使焦点停在滑杆或按钮上，也能直接控制播放。
        // 文本类输入框与下拉框保留原生的空格输入行为，按钮仍可用 Enter 激活。
        if (isTextInput) return;
        if (event.repeat) return;
        event.preventDefault();
        togglePlayback();
        return;
      }
      if (isTextInput) return;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (target.matches('input[type="range"]')) return;
        event.preventDefault();
        nudgeBpm(event.key === 'ArrowUp' ? 1 : -1, event);
        return;
      }
      if (event.key === 't' || event.key === 'T') {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.repeat) return;
        event.preventDefault();
        handleTap();
      }
    });

    // 避免数字输入框失焦重绘时吞掉随后的按钮点击。
    document.addEventListener('pointerdown', function () {
      pointerDown = true;
      if (state.playing) acquireWakeLock();
      if (deferredRender) flushDeferredRender();
    }, true);
    document.addEventListener('pointerup', function () {
      pointerDown = false;
      if (deferredRender) scheduleDeferredFlush();
    }, true);
    document.addEventListener('pointercancel', function () {
      pointerDown = false;
      if (deferredRender) scheduleDeferredFlush();
    }, true);
    window.addEventListener('blur', function () {
      pointerDown = false;
      if (deferredRender) scheduleDeferredFlush();
    });
    window.addEventListener('resize', applyBeatColumns);
    document.addEventListener('visibilitychange', handleWakeVisibilityChange);
    window.addEventListener('storage', handleStorageEvent);
  }

  // ---------------------------------------------------------------------------
  // 启动
  // ---------------------------------------------------------------------------

  function init() {
    buildStaticControls();
    loadState();
    const loadStatus = state.storageLoad;
    const recovery = state.storageRecovery;
    state.live = previewLive(state.draft);
    engine = new Audio.AudioEngine({
      config: state.draft,
      onBeat: handleEngineBeat,
      onStart: handleEngineStart,
      onStop: handleEngineStop,
      onComplete: handleEngineComplete,
    });
    window.PaikeDebug = { state: state, engine: engine };
    bindEvents();
    renderAll();
    if (loadStatus === 'unreadable') {
      // 原始内容已经另存到恢复键；在用户明确改动前，不用默认数据覆盖原存储。
      showToast('发现本机保存的数据无法读取。原始内容已留存为恢复副本，没有被覆盖；当前暂时以默认配置运行，请先不要清除浏览器数据。', 'error', 9000);
    } else {
      const stored = persist({ silent: true });
      if (!stored) {
        renderAll();
        showToast('浏览器未允许本地存储，设置不会跨刷新保留；请用「导出备份」留存模式。', 'error', 6200);
      } else if (loadStatus === 'recovered') {
        showToast(`检测到本机数据部分损坏：已恢复可读取的模式${recovery && recovery.skippedModes ? `（跳过 ${recovery.skippedModes} 个损坏模式）` : ''}，原始内容已留存为恢复副本。`, 'error', 7600);
      } else if (loadStatus === 'backup') {
        showToast('主存储副本异常，已从备用副本恢复本机模式。', 'info', 4600);
      } else if (loadStatus === 'legacy') {
        showToast('已把本机旧版保存的位置升级为双副本存储，原有模式已保留。', 'info', 4200);
      }
    }
    if (!engine.supported) {
      document.querySelectorAll('[data-preview]').forEach(function (button) { button.disabled = true; });
      showToast('当前浏览器不支持 Web Audio API，声音无法播放。请换用新版 Chrome、Edge、Firefox 或 Safari。', 'error', 8000);
    }
    registerOfflineCache();
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      try {
        const persistentRequest = navigator.storage.persist();
        if (persistentRequest && typeof persistentRequest.catch === 'function') persistentRequest.catch(function () {});
      } catch (_error) {
        // 浏览器不支持或拒绝持久化申请时，本地存储仍可正常使用。
      }
    }
  }

  function registerOfflineCache() {
    // Service Worker 只在 HTTPS 或 localhost 等安全上下文中可用；
    // 直接双击文件或局域网 HTTP 访问时跳过，不影响网页其它功能。
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    if (window.location.protocol !== 'https:' && window.location.protocol !== 'http:') return;
    navigator.serviceWorker.register('./sw.js').catch(function (error) {
      console.warn('拍刻：离线缓存注册失败，网页仍可正常使用。', error);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

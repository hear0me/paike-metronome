/*
 * 拍刻 · Web Audio 调度与音色合成
 * - 提前约 120ms 用音频时钟排程（后台标签页扩大到 1.25s）
 * - 声音不依赖任何外部素材，全部由振荡器与噪声实时合成
 * - 重读 / 弱读 / 细分 / 提醒分别走独立音色与增益
 */
(function (root, factory) {
  const model = root && root.PaikeModel
    ? root.PaikeModel
    : (typeof require === 'function' ? require('./model.js') : null);
  const api = factory(model, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PaikeAudio = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (model, root) {
  'use strict';

  const LOOKAHEAD_VISIBLE = 0.12;
  const LOOKAHEAD_HIDDEN = 1.25;
  const START_DELAY = 0.055;
  const SCHEDULE_INTERVAL_MS = 25;

  class AudioEngine {
    constructor(options) {
      const opts = options || {};
      this.onBeat = opts.onBeat || function () {};
      this.onStart = opts.onStart || function () {};
      this.onStop = opts.onStop || function () {};
      this.onComplete = opts.onComplete || function () {};
      this.AudioContextClass = opts.AudioContextClass
        || (root && (root.AudioContext || root.webkitAudioContext))
        || null;
      this.config = opts.config ? model.validatePattern(opts.config) : model.defaultPattern();
      this.ctx = null;
      this.masterGain = null;
      this.subBus = null;
      this.alertBus = null;
      this.compressor = null;
      this._noiseBuffer = null;

      this._running = false;
      this._scheduling = false;
      this._paused = false;
      this._timer = null;
      this._groups = [];
      this._patternStart = 0;
      this._groupPos = 0;
      this._beatIndex = 0;
      this._nextBeatTime = 0;
      this._lastScheduledBeatTime = null;
      this._visualQueue = [];
      this._scheduled = new Set();
      this._loopCount = 0;
      this._sequenceExhausted = false;
      this._visibilityListener = null;
    }

    get supported() {
      return Boolean(this.AudioContextClass);
    }

    isRunning() {
      return this._running;
    }

    isScheduling() {
      return this._scheduling;
    }

    isPaused() {
      return this._paused;
    }

    _ensureContext() {
      if (this.ctx) return this.ctx;
      if (!this.AudioContextClass) {
        throw new Error('当前浏览器不支持网页音频（Web Audio API）');
      }
      let ctx;
      try {
        ctx = new this.AudioContextClass({ latencyHint: 'interactive' });
      } catch (_error) {
        ctx = new this.AudioContextClass();
      }
      this.ctx = ctx;

      this.masterGain = ctx.createGain();
      this.subBus = ctx.createGain();
      this.alertBus = ctx.createGain();
      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -8;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 5;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.2;

      this.subBus.connect(this.masterGain);
      this.alertBus.connect(this.masterGain);
      this.masterGain.connect(this.compressor);
      this.compressor.connect(ctx.destination);
      this._applyVolumes(true);
      this._noiseBuffer = this._makeNoiseBuffer();

      if (typeof document !== 'undefined' && !this._visibilityListener) {
        this._visibilityListener = () => {
          if (this._scheduling) this._schedule();
        };
        document.addEventListener('visibilitychange', this._visibilityListener);
      }
      return ctx;
    }

    _applyVolumes(immediate) {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const set = (param, value) => {
        const target = value;
        if (immediate) {
          param.value = target;
        } else {
          param.setTargetAtTime(target, now, 0.015);
        }
      };
      set(this.masterGain.gain, this.config.masterVolume / 100);
      set(this.subBus.gain, this.config.subVolume / 100);
      set(this.alertBus.gain, this.config.alertVolume / 100);
    }

    _makeNoiseBuffer() {
      const length = Math.max(1, Math.floor(this.ctx.sampleRate * 0.5));
      const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
      return buffer;
    }

    /**
     * 更新配置。返回 'restarted' | 'tempo' | 'none'，便于界面同步提示。
     * 结构性修改（拍数 / 强弱 / 分段）在播放中会让循环从头开始；
     * BPM 改变会重排尚未排程的下一拍，保持现有拍点相位。
     */
    updateConfig(config) {
      const previous = this.config;
      this.config = config;
      if (!this.ctx) return 'none';
      this._applyVolumes(false);
      if (!this._scheduling) return 'none';

      if (previous && model.structuralSignature(previous) !== model.structuralSignature(config)) {
        this._restartSequence();
        return 'restarted';
      }
      if (previous && previous.bpm !== config.bpm && this._lastScheduledBeatTime !== null) {
        const candidate = this._lastScheduledBeatTime + 60 / config.bpm;
        this._nextBeatTime = Math.max(candidate, this.ctx.currentTime + 0.012);
        this._schedule();
        return 'tempo';
      }
      this._schedule();
      return 'none';
    }

    _resetSequence() {
      const built = model.buildGroups(this.config, true);
      this._groups = built.groups;
      this._patternStart = built.patternStart;
      this._groupPos = 0;
      this._beatIndex = 0;
      this._loopCount = 0;
      this._sequenceExhausted = false;
    }

    _clearScheduleTimer() {
      if (this._timer !== null) {
        clearInterval(this._timer);
        this._timer = null;
      }
    }

    _ensureScheduleTimer() {
      if (!this._scheduling || this._paused || this._sequenceExhausted || this._timer !== null) return;
      this._timer = setInterval(() => {
        this._schedule();
      }, SCHEDULE_INTERVAL_MS);
    }

    _beginScheduling() {
      this._clearScheduleTimer();
      this._cancelScheduledNodes();
      this._visualQueue = [];
      this._resetSequence();
      this._nextBeatTime = this.ctx.currentTime + START_DELAY;
      this._lastScheduledBeatTime = null;
      this._scheduling = true;
      this._schedule();
      this._ensureScheduleTimer();
    }

    _restartSequence() {
      if (!this.ctx || !this._scheduling) return;
      this._cancelScheduledNodes();
      this._visualQueue = [];
      this._resetSequence();
      this._nextBeatTime = this.ctx.currentTime + START_DELAY;
      this._lastScheduledBeatTime = null;
      this._schedule();
      this._ensureScheduleTimer();
    }

    async start() {
      if (this._running) return this._scheduling;
      this._running = true;
      this._paused = false;
      try {
        const ctx = this._ensureContext();
        if (ctx.state !== 'running') await ctx.resume();
        if (!this._running) return false;
        this._beginScheduling();
        this.onStart();
        return true;
      } catch (error) {
        this._running = false;
        this._stopScheduling();
        this.onStop();
        throw error;
      }
    }

    stop() {
      if (!this._running && !this._scheduling) return;
      this._running = false;
      this._paused = false;
      this._stopScheduling();
      this._visualQueue = [];
      this._groups = [];
      this._patternStart = 0;
      this._groupPos = 0;
      this._beatIndex = 0;
      this._nextBeatTime = 0;
      this._lastScheduledBeatTime = null;
      this._loopCount = 0;
      this._sequenceExhausted = false;
      this.onStop();
    }

    /**
     * 暂停：冻结音频时钟，保留已经排程的拍点与视觉队列。
     * 继续时从同一个音频时钟位置恢复，因此不会重头开始或丢掉轮次/组/拍位置。
     */
    async pause() {
      if (!this.ctx || !this._running || !this._scheduling) return false;
      if (this._paused) return true;
      this._paused = true;
      this._clearScheduleTimer();
      try {
        await this.ctx.suspend();
      } catch (error) {
        this._paused = false;
        if (this._running && this._scheduling) this._ensureScheduleTimer();
        throw error;
      }
      // 如果挂起期间用户已经点了“结束练习”，保持上下文挂起，由下一次 start() 唤醒。
      if (!this._running || !this._scheduling) return false;
      return true;
    }

    async resume() {
      if (!this.ctx || !this._paused) return false;
      await this.ctx.resume();
      if (!this._running || !this._scheduling) {
        this._paused = false;
        return false;
      }
      this._paused = false;
      if (this._nextBeatTime > 0 && this._nextBeatTime < this.ctx.currentTime + 0.005) {
        this._nextBeatTime = this.ctx.currentTime + START_DELAY;
      }
      this._schedule();
      this._ensureScheduleTimer();
      return true;
    }

    _stopScheduling() {
      this._clearScheduleTimer();
      this._scheduling = false;
      this._sequenceExhausted = false;
      this._cancelScheduledNodes();
    }

    _schedule() {
      if (!this._scheduling || this._paused || this._sequenceExhausted || !this.ctx || this._groups.length === 0) return;
      const now = this.ctx.currentTime;
      const hidden = typeof document !== 'undefined' && document.hidden;
      const horizon = now + (hidden ? LOOKAHEAD_HIDDEN : LOOKAHEAD_VISIBLE);
      let guard = 0;
      while (this._nextBeatTime < horizon && guard < 400) {
        const time = this._nextBeatTime;
        this._scheduleBeatAt(time);
        if (this._sequenceExhausted) break;
        this._nextBeatTime = time + 60 / this.config.bpm;
        guard += 1;
      }
    }

    _scheduleBeatAt(time) {
      const config = this.config;
      const group = this._groups[this._groupPos];
      if (!group) return;
      const beatIndex = this._beatIndex;
      const strength = config.accents[beatIndex] || 'normal';
      const beatDuration = 60 / config.bpm;
      const alertNow = !group.isCountIn && group.isReminder && beatIndex === 0;
      const roundAlertNow = !group.isCountIn
        && config.roundAlert
        && beatIndex === 0
        && group.segmentIndex === 0
        && group.groupInSegment === 1;
      const finalBeat = !group.isCountIn
        && config.loopCount > 0
        && this._loopCount === config.loopCount - 1
        && group.segmentIndex === config.segments.length - 1
        && group.groupInSegment === group.segmentGroups
        && beatIndex === config.beatsPerGroup - 1;

      if (strength !== 'mute') {
        this._playBeat(time, strength, config);
      }

      if (!group.isCountIn) {
        if (config.subdivision !== 'quarter' && config.subVolume > 0) {
          const offsets = model.subdivisionOffsets(config.subdivision, config.swing);
          for (let i = 1; i < offsets.length; i += 1) {
            this._playSub(time + offsets[i] * beatDuration, config);
          }
        }
        // 提醒独立叠加在组首第一拍上：即使这一拍是静音，提醒仍然会响。
        if (alertNow && config.alertVolume > 0) {
          this._playAlert(time, config);
        }
        if (roundAlertNow && config.alertVolume > 0) {
          this._playRoundAlert(time, config);
        }
      }

      this._visualQueue.push({
        time: time,
        isCountIn: group.isCountIn,
        countInIndex: group.countInIndex,
        countInTotal: group.countInTotal,
        segmentIndex: group.segmentIndex,
        groupInSegment: group.groupInSegment,
        segmentGroups: group.segmentGroups,
        absGroupIndex: group.absGroupIndex,
        beatIndex: beatIndex,
        beatInGroup: beatIndex + 1,
        beatsPerGroup: config.beatsPerGroup,
        beatStrength: strength,
        isReminder: group.isReminder,
        alertNow: alertNow,
        roundAlertNow: roundAlertNow,
        loop: this._loopCount,
        final: finalBeat,
      });
      if (this._visualQueue.length > 1024) {
        this._visualQueue.splice(0, this._visualQueue.length - 512);
      }

      this._lastScheduledBeatTime = time;
      this._beatIndex += 1;
      if (this._beatIndex >= config.beatsPerGroup) {
        this._beatIndex = 0;
        this._groupPos += 1;
        if (this._groupPos >= this._groups.length) {
          this._groupPos = this._patternStart;
          this._loopCount += 1;
          if (config.loopCount > 0 && this._loopCount >= config.loopCount) {
            this._sequenceExhausted = true;
            this._clearScheduleTimer();
          }
        }
      }
    }

    _currentVisualTime() {
      if (!this.ctx) return 0;
      try {
        if (typeof this.ctx.getOutputTimestamp === 'function' && typeof performance !== 'undefined') {
          const stamp = this.ctx.getOutputTimestamp();
          if (stamp && stamp.contextTime > 0 && stamp.performanceTime > 0) {
            const elapsed = Math.max(0, (performance.now() - stamp.performanceTime) / 1000);
            return stamp.contextTime + elapsed;
          }
        }
      } catch (_error) {
        // 某些浏览器版本无此 API 或尚未就绪，退回 currentTime。
      }
      return this.ctx.currentTime;
    }

    /** 每帧调用：按输出时钟触发视觉节拍，返回本次到期的最后一个事件。 */
    drainVisual() {
      if (!this.ctx || this._visualQueue.length === 0) return null;
      const now = this._currentVisualTime();
      let due = null;
      while (this._visualQueue.length > 0 && this._visualQueue[0].time <= now) {
        due = this._visualQueue.shift();
      }
      if (due) {
        this.onBeat(due);
        if (due.final) {
          const finalEvent = due;
          this._finishExhaustedSequence();
          this.onComplete(finalEvent);
        }
      }
      return due;
    }

    _finishExhaustedSequence() {
      this._clearScheduleTimer();
      this._running = false;
      this._scheduling = false;
      this._paused = false;
      this._sequenceExhausted = false;
      this._visualQueue = [];
      this._groups = [];
      this._patternStart = 0;
      this._groupPos = 0;
      this._beatIndex = 0;
      this._nextBeatTime = 0;
      this._lastScheduledBeatTime = null;
      this._loopCount = 0;
    }

    /** 手动跳到指定轮（loopIndex 从 0 起算），跳过当前轮剩余内容。 */
    jumpToLoop(loopIndex) {
      if (!this.ctx || !this._scheduling || this._paused || !Number.isInteger(loopIndex) || loopIndex < 0) return false;
      if (this.config.loopCount > 0 && loopIndex >= this.config.loopCount) return false;
      this._cancelScheduledNodes();
      this._visualQueue = [];
      this._resetSequence();
      this._groupPos = this._patternStart;
      this._loopCount = loopIndex;
      this._nextBeatTime = this.ctx.currentTime + START_DELAY;
      this._lastScheduledBeatTime = null;
      this._schedule();
      this._ensureScheduleTimer();
      return true;
    }

    /** “下一轮”按钮用在最后一轮时：立即结束并进入完成状态。 */
    finishNow(lastLoopIndex) {
      if (!this._running && !this._scheduling) return false;
      const finalIndex = Number.isInteger(lastLoopIndex) ? lastLoopIndex : Math.max(0, this._loopCount - 1);
      const time = this.ctx ? this.ctx.currentTime : 0;
      this._clearScheduleTimer();
      this._cancelScheduledNodes();
      this._visualQueue = [];
      this._running = false;
      this._scheduling = false;
      this._paused = false;
      this._sequenceExhausted = false;
      this._groups = [];
      this._patternStart = 0;
      this._groupPos = 0;
      this._beatIndex = 0;
      this._nextBeatTime = 0;
      this._lastScheduledBeatTime = null;
      this._loopCount = 0;
      this.onComplete({ final: true, loop: finalIndex, time: time });
      return true;
    }

    getDebugInfo() {
      const queue = this._visualQueue.map((event) => ({
        time: event.time,
        isCountIn: event.isCountIn,
        countInIndex: event.countInIndex,
        countInTotal: event.countInTotal,
        segmentIndex: event.segmentIndex,
        groupInSegment: event.groupInSegment,
        absGroupIndex: event.absGroupIndex,
        beatInGroup: event.beatInGroup,
        beatStrength: event.beatStrength,
        isReminder: event.isReminder,
        alertNow: event.alertNow,
        roundAlertNow: event.roundAlertNow,
        loop: event.loop,
        final: event.final,
      }));
      return {
        supported: this.supported,
        running: this._running,
        scheduling: this._scheduling,
        paused: this._paused,
        contextState: this.ctx ? this.ctx.state : null,
        contextTime: this.ctx ? this.ctx.currentTime : null,
        nextBeatTime: this._nextBeatTime,
        lastScheduledBeatTime: this._lastScheduledBeatTime,
        groupPos: this._groupPos,
        beatIndex: this._beatIndex,
        loopCount: this._loopCount,
        loopLimit: this.config.loopCount,
        sequenceExhausted: this._sequenceExhausted,
        scheduledNodes: this._scheduled.size,
        queuedVisual: queue,
      };
    }

    async preview(kind) {
      const ctx = this._ensureContext();
      if (ctx.state !== 'running') await ctx.resume();
      const time = ctx.currentTime + 0.025;
      if (kind === 'alert') {
        this._playAlert(time, this.config);
      } else if (kind === 'round') {
        this._playRoundAlert(time, this.config);
      } else if (kind === 'sub') {
        this._playSub(time, this.config);
      } else {
        this._playBeat(time, kind === 'accent' ? 'accent' : 'normal', this.config);
      }
      return true;
    }

    dispose() {
      this.stop();
      if (this._visibilityListener && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this._visibilityListener);
        this._visibilityListener = null;
      }
      if (this.ctx) {
        try {
          if (this.ctx.state !== 'closed') this.ctx.close();
        } catch (_error) {
          // 忽略关闭时的异常。
        }
        this.ctx = null;
      }
    }

    // ---------------------------------------------------------------------
    // 声音合成
    // ---------------------------------------------------------------------

    _track(source, gainNode, endTime) {
      const entry = { source: source, gain: gainNode, endTime: endTime };
      this._scheduled.add(entry);
      source.addEventListener('ended', () => {
        this._scheduled.delete(entry);
        try { source.disconnect(); } catch (_error) {}
        try { gainNode.disconnect(); } catch (_error) {}
      }, { once: true });
    }

    _cancelScheduledNodes() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      for (const entry of Array.from(this._scheduled)) {
        this._scheduled.delete(entry);
        if (entry.endTime <= now) continue;
        try {
          const param = entry.gain.gain;
          if (typeof param.cancelAndHoldAtTime === 'function') {
            param.cancelAndHoldAtTime(now);
            param.exponentialRampToValueAtTime(0.0001, now + 0.018);
          } else {
            param.cancelScheduledValues(now);
            param.setValueAtTime(Math.max(0.0001, param.value || 0.0001), now);
            param.exponentialRampToValueAtTime(0.0001, now + 0.018);
          }
          entry.source.stop(Math.min(entry.endTime, now + 0.024));
        } catch (_error) {
          try { entry.source.stop(now); } catch (_ignored) {}
        }
      }
    }

    _tone(time, options) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      const attack = Math.max(0.0006, options.attack == null ? 0.002 : options.attack);
      const decay = Math.max(0.008, options.decay);
      const peak = Math.max(0.0002, options.gain);
      osc.type = options.type || 'sine';
      osc.frequency.setValueAtTime(options.freq, time);
      if (options.endFreq) {
        const glide = Math.min(options.glide == null ? 0.04 : options.glide, attack + decay);
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, options.endFreq), time + Math.max(0.006, glide));
      }
      if (options.detune) osc.detune.setValueAtTime(options.detune, time);

      env.gain.setValueAtTime(0.0001, time);
      env.gain.exponentialRampToValueAtTime(peak, time + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, time + attack + decay);

      osc.connect(env);
      env.connect(options.dest || this.masterGain);
      const stopAt = time + attack + decay + 0.03;
      osc.start(time);
      osc.stop(stopAt);
      this._track(osc, env, stopAt);
    }

    _noise(time, options) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = options.filterType || 'bandpass';
      filter.frequency.setValueAtTime(options.freq, time);
      if (options.freqEnd) {
        filter.frequency.exponentialRampToValueAtTime(Math.max(20, options.freqEnd), time + options.duration);
      }
      filter.Q.value = options.Q == null ? 0.8 : options.Q;
      const env = ctx.createGain();
      const peak = Math.max(0.0002, options.gain);
      const attack = Math.min(0.0012, options.duration * 0.25);
      env.gain.setValueAtTime(0.0001, time);
      env.gain.exponentialRampToValueAtTime(peak, time + attack);
      env.gain.exponentialRampToValueAtTime(0.0001, time + options.duration);
      src.connect(filter);
      filter.connect(env);
      env.connect(options.dest || this.masterGain);
      const stopAt = time + options.duration + 0.03;
      src.start(time);
      src.stop(stopAt);
      this._track(src, env, stopAt);
    }

    _playBeat(time, strength, config) {
      const dest = this.masterGain;
      const accent = strength === 'accent';
      if (config.beatSound === 'wood') {
        if (accent) {
          this._tone(time, { freq: 1180, endFreq: 820, glide: 0.045, type: 'sine', gain: 0.62, attack: 0.0015, decay: 0.085, dest: dest });
          this._tone(time, { freq: 2360, endFreq: 1640, glide: 0.03, type: 'triangle', gain: 0.13, attack: 0.001, decay: 0.026, dest: dest });
          this._tone(time, { freq: 420, endFreq: 330, glide: 0.05, type: 'sine', gain: 0.11, attack: 0.002, decay: 0.055, dest: dest });
          this._noise(time, { duration: 0.018, gain: 0.1, filterType: 'bandpass', freq: 2600, Q: 1.2, dest: dest });
        } else {
          this._tone(time, { freq: 780, endFreq: 620, glide: 0.04, type: 'sine', gain: 0.38, attack: 0.002, decay: 0.06, dest: dest });
          this._tone(time, { freq: 1560, endFreq: 1240, glide: 0.025, type: 'triangle', gain: 0.07, attack: 0.001, decay: 0.022, dest: dest });
          this._tone(time, { freq: 300, endFreq: 250, glide: 0.04, type: 'sine', gain: 0.06, attack: 0.002, decay: 0.04, dest: dest });
        }
      } else if (config.beatSound === 'electronic') {
        if (accent) {
          this._tone(time, { freq: 1760, type: 'sine', gain: 0.56, attack: 0.001, decay: 0.075, dest: dest });
          this._tone(time, { freq: 880, type: 'triangle', gain: 0.16, attack: 0.001, decay: 0.055, dest: dest });
          this._tone(time, { freq: 3520, type: 'sine', gain: 0.07, attack: 0.001, decay: 0.018, dest: dest });
        } else {
          this._tone(time, { freq: 1175, type: 'sine', gain: 0.35, attack: 0.0015, decay: 0.055, dest: dest });
          this._tone(time, { freq: 587.5, type: 'triangle', gain: 0.08, attack: 0.0015, decay: 0.04, dest: dest });
        }
      } else {
        // 鼓点
        if (accent) {
          this._tone(time, { freq: 165, endFreq: 62, glide: 0.075, type: 'sine', gain: 0.82, attack: 0.002, decay: 0.15, dest: dest });
          this._tone(time, { freq: 320, endFreq: 170, glide: 0.03, type: 'triangle', gain: 0.18, attack: 0.001, decay: 0.045, dest: dest });
          this._noise(time, { duration: 0.025, gain: 0.13, filterType: 'lowpass', freq: 700, Q: 0.7, dest: dest });
        } else {
          this._tone(time, { freq: 215, endFreq: 170, glide: 0.035, type: 'triangle', gain: 0.32, attack: 0.0015, decay: 0.05, dest: dest });
          this._noise(time, { duration: 0.048, gain: 0.22, filterType: 'bandpass', freq: 1700, Q: 0.9, dest: dest });
          this._tone(time, { freq: 390, type: 'sine', gain: 0.08, attack: 0.001, decay: 0.035, dest: dest });
        }
      }
    }

    _playSub(time, config) {
      const dest = this.subBus;
      if (config.beatSound === 'wood') {
        this._tone(time, { freq: 1480, endFreq: 1180, glide: 0.02, type: 'triangle', gain: 0.26, attack: 0.001, decay: 0.024, dest: dest });
        this._noise(time, { duration: 0.012, gain: 0.05, filterType: 'highpass', freq: 2200, Q: 0.7, dest: dest });
      } else if (config.beatSound === 'electronic') {
        this._tone(time, { freq: 2349, type: 'sine', gain: 0.22, attack: 0.001, decay: 0.022, dest: dest });
      } else {
        this._noise(time, { duration: 0.02, gain: 0.14, filterType: 'highpass', freq: 5200, Q: 0.7, dest: dest });
        this._tone(time, { freq: 3100, type: 'triangle', gain: 0.06, attack: 0.0008, decay: 0.014, dest: dest });
      }
    }

    _bellNote(time, freq, gain, decay, dest) {
      this._tone(time, { freq: freq, type: 'sine', gain: gain, attack: 0.003, decay: decay, dest: dest });
      this._tone(time, { freq: freq * 2.01, type: 'sine', gain: gain * 0.25, attack: 0.003, decay: decay * 0.62, dest: dest });
      this._tone(time, { freq: freq * 3.01, type: 'sine', gain: gain * 0.085, attack: 0.002, decay: decay * 0.36, dest: dest });
      this._tone(time, { freq: freq * 4.17, type: 'sine', gain: gain * 0.032, attack: 0.001, decay: decay * 0.22, dest: dest });
    }

    _playAlert(time, config) {
      const dest = this.alertBus;
      if (config.alertSound === 'wind') {
        this._bellNote(time, 2093, 0.3, 0.25, dest);
        this._bellNote(time + 0.065, 2637, 0.28, 0.24, dest);
        this._bellNote(time + 0.13, 3136, 0.26, 0.24, dest);
      } else if (config.alertSound === 'bell') {
        this._bellNote(time, 784, 0.34, 0.48, dest);
        this._bellNote(time, 1174.7, 0.14, 0.36, dest);
      } else {
        // 清铃：G6 → D7，上行纯五度两音铃，与拍点音色明显区分。
        this._bellNote(time, 1568, 0.42, 0.34, dest);
        this._bellNote(time + 0.088, 2349.3, 0.46, 0.36, dest);
      }
    }

    _playRoundAlert(time, config) {
      const dest = this.alertBus;
      // 轮铃：E6 → B5 下行两音，再叠一个低八度作厚度；
      // 与组提醒的清铃（上行）、风铃（三音）、钟声（长鸣）都能明显区分。
      this._bellNote(time, 1318.51, 0.32, 0.2, dest);
      this._bellNote(time + 0.115, 987.77, 0.4, 0.3, dest);
      this._bellNote(time + 0.115, 493.88, 0.08, 0.22, dest);
    }
  }

  return {
    AudioEngine: AudioEngine,
    LOOKAHEAD_VISIBLE: LOOKAHEAD_VISIBLE,
    LOOKAHEAD_HIDDEN: LOOKAHEAD_HIDDEN,
    START_DELAY: START_DELAY,
  };
});

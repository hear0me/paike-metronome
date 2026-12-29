/*
 * 拍刻 · 数据模型与纯逻辑
 * 使用传统脚本（非 ES Module），这样直接双击 index.html 也能运行。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PaikeModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const APP_NAME = '拍刻';
  // 新版本使用独立的存储键：旧缓存中的旧 JS 只会读写旧键，不会覆盖这里的数据。
  const STORAGE_KEY = 'paike.metronome.state';
  const STORAGE_BACKUP_KEY = 'paike.metronome.state.backup';
  const LEGACY_STORAGE_KEY = 'paike.metronome.v1';
  const RESCUE_STORAGE_KEY = 'paike.metronome.rescue';
  const STORAGE_VERSION = 3;
  const EXPORT_FORMAT = 'paike.metronome';
  const EXPORT_VERSION = 3;

  const BPM_MIN = 20;
  const BPM_MAX = 300;
  const BEATS_MIN = 1;
  const BEATS_MAX = 16;
  const GROUPS_MIN = 1;
  const GROUPS_MAX = 64;
  const SEGMENTS_MAX = 8;
  const MODES_MAX = 100;
  const NAME_MAX = 40;
  const SWING_MIN = 50;
  const SWING_MAX = 75;
  const COUNT_IN_MAX = 2;
  const VOLUME_MIN = 0;
  const VOLUME_MAX = 100;
  const LOOP_MIN = 1;
  const LOOP_MAX = 99;
  const STEP_NAME_MAX = 24;

  const STARTER_20_NAME = '14 组提醒 · 循环 20 次';
  const STARTER_10_NAME = '14 组提醒 · 循环 10 次';
  const LEGACY_STARTER_NAME = '48 BPM · 14 组提醒练习';

  const BEAT_STATES = ['accent', 'normal', 'mute'];
  const BEAT_LABELS = { accent: '重读', normal: '弱读', mute: '静音' };
  const BEAT_SHORT = { accent: '重', normal: '弱', mute: '静' };

  const SUBDIVISIONS = [
    { id: 'quarter', label: '无细分', short: '无', offsets: [0], description: '每拍一个主拍点' },
    { id: 'eighths', label: '八分', short: '八分', offsets: [0, 0.5], description: '每拍均分为 2 个点' },
    { id: 'triplets', label: '三连音', short: '三连音', offsets: [0, 1 / 3, 2 / 3], description: '每拍均分为 3 个点' },
    { id: 'sixteenths', label: '十六分', short: '十六分', offsets: [0, 0.25, 0.5, 0.75], description: '每拍均分为 4 个点' },
    { id: 'swing', label: 'Swing', short: 'Swing', offsets: null, description: '反拍延后，形成摇摆感' },
  ];

  const BEAT_SOUNDS = [
    { id: 'wood', label: '木鱼', hint: '温润、自然' },
    { id: 'electronic', label: '电子', hint: '清晰、明亮' },
    { id: 'drum', label: '鼓点', hint: '低频、有冲击力' },
  ];

  const ALERT_SOUNDS = [
    { id: 'chime', label: '清铃', hint: '两音上行铃' },
    { id: 'wind', label: '风铃', hint: '三音轻响' },
    { id: 'bell', label: '钟声', hint: '低沉钟鸣' },
  ];

  // 常见拍号预设。应用预设时会同时套用对应的常见强弱。
  const TIME_SIG_PRESETS = [
    { id: '2/4', beats: 2, unit: 4, accents: ['accent', 'normal'] },
    { id: '3/4', beats: 3, unit: 4, accents: ['accent', 'normal', 'normal'] },
    { id: '4/4', beats: 4, unit: 4, accents: ['accent', 'normal', 'normal', 'normal'] },
    { id: '6/8', beats: 6, unit: 8, accents: ['accent', 'normal', 'normal', 'accent', 'normal', 'normal'] },
    { id: '7/8', beats: 7, unit: 8, accents: ['accent', 'normal', 'accent', 'normal', 'accent', 'normal', 'normal'] },
  ];

  const TEMPO_TERMS = [
    { max: 59, name: 'Largo', zh: '广板' },
    { max: 75, name: 'Adagio', zh: '柔板' },
    { max: 107, name: 'Andante', zh: '行板' },
    { max: 119, name: 'Moderato', zh: '中板' },
    { max: 155, name: 'Allegro', zh: '快板' },
    { max: 179, name: 'Vivace', zh: '活泼地' },
    { max: 300, name: 'Presto', zh: '急板' },
  ];

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function isIntegerInRange(value, min, max) {
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return clamp(Math.round(n), min, max);
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function createId(prefix) {
    const stamp = Date.now().toString(36);
    const random = Math.random().toString(36).slice(2, 8);
    return `${prefix || 'id'}-${stamp}-${random}`;
  }

  function findSubdivision(id) {
    return SUBDIVISIONS.find(function (item) { return item.id === id; }) || null;
  }

  function subdivisionOffsets(subdivision, swingPercent) {
    const def = findSubdivision(subdivision);
    if (!def) return [0];
    if (def.id === 'swing') {
      const raw = Number(swingPercent);
      const ratio = Number.isFinite(raw) ? clamp(raw, SWING_MIN, SWING_MAX) / 100 : 0.67;
      return [0, ratio];
    }
    return def.offsets.slice();
  }

  function makeSegment(groups, reminders) {
    return { groups: groups, reminders: reminders ? reminders.slice() : [] };
  }

  /**
   * 一个分段内的“步骤”由提醒组划分：
   * 第 1 组总是第 1 步的起点，每个提醒组（大于 1）再开启一个新步骤。
   * 例如 14 组、提醒 1/7/9/12 → 步骤范围为 1–6、7–8、9–11、12–14。
   */
  function segmentStepRanges(segment) {
    if (!segment || !Number.isInteger(segment.groups) || segment.groups < 1) return [];
    const starts = [1];
    const reminders = Array.isArray(segment.reminders) ? segment.reminders : [];
    reminders.forEach(function (value) {
      if (Number.isInteger(value) && value > 1 && value <= segment.groups && !starts.includes(value)) {
        starts.push(value);
      }
    });
    starts.sort(function (a, b) { return a - b; });
    return starts.map(function (start, index) {
      return {
        index: index,
        start: start,
        end: index + 1 < starts.length ? starts[index + 1] - 1 : segment.groups,
      };
    });
  }

  function defaultPattern() {
    return {
      bpm: 48,
      loopCount: 20,
      roundAlert: true,
      beatsPerGroup: 4,
      beatUnit: 4,
      accents: ['accent', 'normal', 'normal', 'normal'],
      subdivision: 'quarter',
      swing: 67,
      beatSound: 'wood',
      alertSound: 'chime',
      masterVolume: 80,
      subVolume: 55,
      alertVolume: 85,
      countInGroups: 0,
      segments: [makeSegment(14, [1, 7, 9, 12])],
    };
  }

  function loopTenPattern() {
    const pattern = defaultPattern();
    pattern.loopCount = 10;
    return pattern;
  }

  function alternateStarterPattern() {
    const base = defaultPattern();
    base.bpm = 72;
    base.loopCount = 0;
    base.subdivision = 'eighths';
    base.subVolume = 45;
    base.segments = [makeSegment(8, [4, 8]), makeSegment(4, [2, 4])];
    return base;
  }

  function legacyStarterPattern() {
    const pattern = defaultPattern();
    pattern.loopCount = 0;
    pattern.segments = [makeSegment(14, [6, 8, 12, 14])];
    return pattern;
  }

  function createStarterModes(nowIso) {
    const now = nowIso || new Date().toISOString();
    return [
      {
        id: createId('mode'),
        name: STARTER_20_NAME,
        pattern: defaultPattern(),
        createdAt: now,
        updatedAt: now,
      },
      {
        id: createId('mode'),
        name: STARTER_10_NAME,
        pattern: loopTenPattern(),
        createdAt: now,
        updatedAt: now,
      },
      {
        id: createId('mode'),
        name: '两段循环 · 72 BPM',
        pattern: alternateStarterPattern(),
        createdAt: now,
        updatedAt: now,
      },
    ];
  }

  function createInitialData(nowIso) {
    const modes = createStarterModes(nowIso);
    return {
      draft: clone(modes[0].pattern),
      modes: modes,
      activeModeId: modes[0].id,
    };
  }

  function defaultAccentsForMeter(beats, unit) {
    const preset = TIME_SIG_PRESETS.find(function (item) {
      return item.beats === beats && item.unit === unit;
    });
    if (preset) return preset.accents.slice();
    const accents = [];
    for (let i = 0; i < beats; i += 1) accents.push(i === 0 ? 'accent' : 'normal');
    return accents;
  }

  function resizeAccents(accents, beats) {
    const next = accents.slice(0, beats);
    while (next.length < beats) next.push('normal');
    return next;
  }

  function validatePattern(input) {
    if (!isPlainObject(input)) throw new Error('模式数据必须是一个对象');
    const errors = [];
    const loopCount = input.loopCount === undefined ? 0 : input.loopCount;
    const roundAlert = input.roundAlert === undefined ? true : input.roundAlert;

    if (!isIntegerInRange(input.bpm, BPM_MIN, BPM_MAX)) errors.push('BPM 必须是 20–300 的整数');
    if (!(loopCount === 0 || isIntegerInRange(loopCount, LOOP_MIN, LOOP_MAX))) {
      errors.push(`整轮循环次数只能是 0（不限）或 ${LOOP_MIN}–${LOOP_MAX} 的整数`);
    }
    if (typeof roundAlert !== 'boolean') errors.push('每轮开始提醒只能是开启或关闭');
    if (!isIntegerInRange(input.beatsPerGroup, BEATS_MIN, BEATS_MAX)) {
      errors.push(`每组拍数必须是 ${BEATS_MIN}–${BEATS_MAX} 的整数`);
    }
    if (![2, 4, 8, 16].includes(input.beatUnit)) errors.push('拍号单位只能是 2、4、8 或 16');

    const accents = Array.isArray(input.accents) ? input.accents.slice() : null;
    if (!accents || accents.length !== input.beatsPerGroup) {
      errors.push('强弱拍数量必须与每组拍数一致');
    } else if (accents.some(function (state) { return !BEAT_STATES.includes(state); })) {
      errors.push('每一拍只能是重读、弱读或静音');
    }

    if (!findSubdivision(input.subdivision)) errors.push('未知的细分类型');
    if (!isIntegerInRange(input.swing, SWING_MIN, SWING_MAX)) errors.push('Swing 必须是 50–75 的整数');
    if (!BEAT_SOUNDS.some(function (item) { return item.id === input.beatSound; })) errors.push('未知的拍点音色');
    if (!ALERT_SOUNDS.some(function (item) { return item.id === input.alertSound; })) errors.push('未知的提醒音色');
    if (!isIntegerInRange(input.masterVolume, VOLUME_MIN, VOLUME_MAX)) errors.push('总音量必须是 0–100 的整数');
    if (!isIntegerInRange(input.subVolume, VOLUME_MIN, VOLUME_MAX)) errors.push('细分音量必须是 0–100 的整数');
    if (!isIntegerInRange(input.alertVolume, VOLUME_MIN, VOLUME_MAX)) errors.push('提醒音量必须是 0–100 的整数');
    if (!isIntegerInRange(input.countInGroups, 0, COUNT_IN_MAX)) errors.push('预备拍只能是 0、1 或 2 组');

    const segments = [];
    if (!Array.isArray(input.segments) || input.segments.length < 1 || input.segments.length > SEGMENTS_MAX) {
      errors.push(`分段数量必须在 1–${SEGMENTS_MAX} 之间`);
    } else {
      input.segments.forEach(function (segment, index) {
        const label = `第 ${index + 1} 段`;
        if (!isPlainObject(segment)) {
          errors.push(`${label}数据无效`);
          return;
        }
        if (!isIntegerInRange(segment.groups, GROUPS_MIN, GROUPS_MAX)) {
          errors.push(`${label}的组数必须是 ${GROUPS_MIN}–${GROUPS_MAX} 的整数`);
        }
        if (!Array.isArray(segment.reminders)) {
          errors.push(`${label}的提醒组数据无效`);
          return;
        }
        if (segment.reminders.some(function (value) { return !Number.isInteger(value); })) {
          errors.push(`${label}的提醒组号必须是整数`);
          return;
        }
        if (isIntegerInRange(segment.groups, GROUPS_MIN, GROUPS_MAX)) {
          const outOfRange = segment.reminders.some(function (value) {
            return value < 1 || value > segment.groups;
          });
          if (outOfRange) errors.push(`${label}的提醒组号超出了本段组数范围`);
        }
        segments.push({
          groups: segment.groups,
          reminders: Array.from(new Set(segment.reminders)).sort(function (a, b) { return a - b; }),
        });
      });
    }

    if (errors.length > 0) {
      const error = new Error(errors[0]);
      error.details = errors;
      throw error;
    }

    const result = {
      bpm: input.bpm,
      loopCount: loopCount,
      roundAlert: roundAlert,
      beatsPerGroup: input.beatsPerGroup,
      beatUnit: input.beatUnit,
      accents: accents,
      subdivision: input.subdivision,
      swing: input.swing,
      beatSound: input.beatSound,
      alertSound: input.alertSound,
      masterVolume: input.masterVolume,
      subVolume: input.subVolume,
      alertVolume: input.alertVolume,
      countInGroups: input.countInGroups,
      segments: segments,
    };

    const rawStepNames = Array.isArray(input.stepNames) ? input.stepNames : [];
    let hasStepNames = false;
    const normalizedStepNames = segments.map(function (segment, segmentIndex) {
      const ranges = segmentStepRanges(segment);
      const rawRow = Array.isArray(rawStepNames[segmentIndex]) ? rawStepNames[segmentIndex] : [];
      const row = ranges.map(function (_range, stepIndex) {
        let name = typeof rawRow[stepIndex] === 'string'
          ? rawRow[stepIndex].replace(/\s+/g, ' ').trim()
          : '';
        name = Array.from(name).slice(0, STEP_NAME_MAX).join('');
        if (name) hasStepNames = true;
        return name;
      });
      return row;
    });
    if (hasStepNames) result.stepNames = normalizedStepNames;
    return result;
  }

  function patternsEqual(a, b) {
    try {
      return JSON.stringify(validatePattern(a)) === JSON.stringify(validatePattern(b));
    } catch (_error) {
      return false;
    }
  }

  function structuralSignature(pattern) {
    return JSON.stringify({
      loopCount: pattern.loopCount,
      beatsPerGroup: pattern.beatsPerGroup,
      accents: pattern.accents,
      segments: pattern.segments.map(function (segment) {
        return { groups: segment.groups, reminders: segment.reminders };
      }),
    });
  }

  function normalizeName(name) {
    return String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
  }

  function charLength(text) {
    return Array.from(text).length;
  }

  function sliceChars(text, maxLength) {
    return Array.from(text).slice(0, maxLength).join('');
  }

  function validateModeName(name) {
    const normalized = normalizeName(name);
    if (!normalized) throw new Error('模式名称不能为空');
    if (charLength(normalized) > NAME_MAX) throw new Error(`模式名称不能超过 ${NAME_MAX} 个字符`);
    return normalized;
  }

  function uniqueModeName(base, existingNames) {
    const taken = new Set((existingNames || []).map(normalizeName));
    const cleanBase = sliceChars(normalizeName(base) || '未命名模式', NAME_MAX);
    if (!taken.has(cleanBase)) return cleanBase;
    let counter = 2;
    while (counter < 10000) {
      const suffix = `（${counter}）`;
      const room = NAME_MAX - charLength(suffix);
      const candidate = sliceChars(cleanBase, room) + suffix;
      if (!taken.has(candidate)) return candidate;
      counter += 1;
    }
    return `${sliceChars(cleanBase, NAME_MAX - 9)}（${Date.now()}）`;
  }

  function makeMode(name, pattern, nowIso) {
    const now = nowIso || new Date().toISOString();
    return {
      id: createId('mode'),
      name: validateModeName(name),
      pattern: validatePattern(pattern),
      createdAt: now,
      updatedAt: now,
    };
  }

  function parseStoredState(raw) {
    let obj = raw;
    if (typeof raw === 'string') {
      try {
        obj = JSON.parse(raw);
      } catch (_error) {
        return null;
      }
    }
    if (!isPlainObject(obj) || ![1, 2, STORAGE_VERSION].includes(obj.version)) return null;
    let draft = null;
    let draftRecovered = false;
    try {
      draft = validatePattern(obj.draft);
    } catch (_error) {
      draftRecovered = true;
    }
    const modes = [];
    const seenIds = new Set();
    const seenNames = new Set();
    let skippedModes = 0;
    if (Array.isArray(obj.modes)) {
      obj.modes.slice(0, MODES_MAX).forEach(function (entry) {
        if (!isPlainObject(entry)) { skippedModes += 1; return; }
        let name;
        let pattern;
        try {
          name = validateModeName(entry.name);
          pattern = validatePattern(entry.pattern);
        } catch (_error) {
          skippedModes += 1;
          return;
        }
        if (seenNames.has(name)) return;
        let id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : createId('mode');
        if (seenIds.has(id)) id = createId('mode');
        seenIds.add(id);
        seenNames.add(name);
        const mode = { id: id, name: name, pattern: pattern };
        if (typeof entry.createdAt === 'string') mode.createdAt = entry.createdAt;
        if (typeof entry.updatedAt === 'string') mode.updatedAt = entry.updatedAt;
        modes.push(mode);
      });
    }
    let activeModeId = null;
    if (typeof obj.activeModeId === 'string' && modes.some(function (mode) { return mode.id === obj.activeModeId; })) {
      activeModeId = obj.activeModeId;
    }
    // 草稿损坏时优先从当前模式或其它有效模式恢复，不连累整个模式库。
    if (!draft) {
      draftRecovered = true;
      const active = activeModeId ? modes.find(function (mode) { return mode.id === activeModeId; }) : null;
      if (active) draft = clone(active.pattern);
      else if (modes.length > 0) draft = clone(modes[0].pattern);
      else draft = defaultPattern();
    }
    return {
      draft: draft,
      modes: modes,
      activeModeId: activeModeId,
      storedVersion: obj.version,
      savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : null,
      draftRecovered: draftRecovered,
      skippedModes: skippedModes,
    };
  }

  /**
   * 把 v1 的本地状态迁移到 v2：
   * - 原封不动的旧示例「48 BPM · 14 组提醒练习」升级为新的 20 次循环示例；
   * - 新增 10 次循环示例；
   * - 自定义模式、草稿与当前选择全部保留。
   */
  function migrateStoredState(parsed) {
    const next = clone({
      draft: parsed.draft,
      modes: parsed.modes,
      activeModeId: parsed.activeModeId,
    });
    const now = new Date().toISOString();
    const legacy = legacyStarterPattern();
    const target20 = defaultPattern();
    const target10 = loopTenPattern();
    const legacyIndex = next.modes.findIndex(function (mode) {
      return mode.name === LEGACY_STARTER_NAME && patternsEqual(mode.pattern, legacy);
    });
    const draftWasLegacyDefault = patternsEqual(next.draft, legacy);
    const activeMissing = !next.activeModeId || !next.modes.some(function (mode) { return mode.id === next.activeModeId; });

    if (legacyIndex >= 0) {
      const legacyMode = next.modes[legacyIndex];
      const wasActive = legacyMode.id === next.activeModeId;
      const otherNames = next.modes
        .filter(function (_mode, index) { return index !== legacyIndex; })
        .map(function (mode) { return mode.name; });
      legacyMode.name = uniqueModeName(STARTER_20_NAME, otherNames);
      legacyMode.pattern = target20;
      legacyMode.updatedAt = now;
      if (draftWasLegacyDefault && (wasActive || activeMissing)) next.draft = clone(target20);

      if (next.modes.length < MODES_MAX) {
        const tenName = uniqueModeName(STARTER_10_NAME, next.modes.map(function (mode) { return mode.name; }));
        next.modes.splice(legacyIndex + 1, 0, {
          id: createId('mode'),
          name: tenName,
          pattern: target10,
          createdAt: now,
          updatedAt: now,
        });
      }
      return next;
    }

    if (draftWasLegacyDefault && activeMissing) next.draft = clone(target20);
    const names = next.modes.map(function (mode) { return mode.name; });
    const starters = [];
    if (next.modes.length + 2 <= MODES_MAX) {
      const name20 = uniqueModeName(STARTER_20_NAME, names);
      names.push(name20);
      const name10 = uniqueModeName(STARTER_10_NAME, names);
      starters.push({ id: createId('mode'), name: name20, pattern: target20, createdAt: now, updatedAt: now });
      starters.push({ id: createId('mode'), name: name10, pattern: target10, createdAt: now, updatedAt: now });
    } else if (next.modes.length < MODES_MAX) {
      const name20 = uniqueModeName(STARTER_20_NAME, names);
      starters.push({ id: createId('mode'), name: name20, pattern: target20, createdAt: now, updatedAt: now });
    }
    if (starters.length > 0) next.modes.unshift(...starters);
    return next;
  }

  function buildExportBundle(modes, exportedAt) {
    if (!Array.isArray(modes)) throw new Error('没有可导出的模式');
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: exportedAt || new Date().toISOString(),
      modes: modes.map(function (mode) {
        return {
          name: validateModeName(mode.name),
          pattern: validatePattern(mode.pattern),
        };
      }),
    };
  }

  function parseImport(input) {
    if (!isPlainObject(input)) throw new Error('文件内容不是有效的 JSON 对象');

    if (input.format === EXPORT_FORMAT) {
      if (![1, 2, EXPORT_VERSION].includes(input.version)) throw new Error('无法识别该备份的版本');
      if (!Array.isArray(input.modes) || input.modes.length === 0) throw new Error('备份文件中没有可导入的模式');
      if (input.modes.length > MODES_MAX) throw new Error(`一次最多导入 ${MODES_MAX} 个模式`);
      return input.modes.map(function (entry, index) {
        if (!isPlainObject(entry)) throw new Error(`第 ${index + 1} 个模式格式无效`);
        try {
          return { name: validateModeName(entry.name), pattern: validatePattern(entry.pattern) };
        } catch (error) {
          throw new Error(`第 ${index + 1} 个模式无效：${error.message}`);
        }
      });
    }

    if (isPlainObject(input.pattern)) {
      try {
        return [{ name: validateModeName(input.name || '导入的模式'), pattern: validatePattern(input.pattern) }];
      } catch (error) {
        throw new Error(`模式数据无效：${error.message}`);
      }
    }

    if ('bpm' in input && 'segments' in input) {
      try {
        return [{ name: '导入的模式', pattern: validatePattern(input) }];
      } catch (error) {
        throw new Error(`模式数据无效：${error.message}`);
      }
    }

    throw new Error('无法识别该文件，请选择由「拍刻」导出的模式备份 JSON');
  }

  function getStats(pattern) {
    const totalGroups = pattern.segments.reduce(function (sum, segment) { return sum + segment.groups; }, 0);
    const totalReminders = pattern.segments.reduce(function (sum, segment) { return sum + segment.reminders.length; }, 0);
    const totalBeats = totalGroups * pattern.beatsPerGroup;
    return {
      segmentCount: pattern.segments.length,
      totalGroups: totalGroups,
      totalReminders: totalReminders,
      totalBeats: totalBeats,
      cycleSeconds: totalBeats * 60 / pattern.bpm,
    };
  }

  function joinNumbers(numbers) {
    return numbers.join('、');
  }

  function explainCycle(pattern) {
    const stats = getStats(pattern);
    let text = `${pattern.bpm} BPM，每组 ${pattern.beatsPerGroup} 拍，`;
    text += pattern.segments.length > 1 ? `${pattern.segments.length} 段共 ${stats.totalGroups} 组；` : `共 ${stats.totalGroups} 组；`;

    if (stats.totalReminders === 0) {
      text += '尚未指定提醒组。';
    } else if (pattern.segments.length === 1) {
      text += `第 ${joinNumbers(pattern.segments[0].reminders)} 组的第一拍会叠加提醒音。`;
    } else {
      const parts = pattern.segments.map(function (segment, index) {
        if (segment.reminders.length === 0) return '';
        return `第 ${index + 1} 段的第 ${joinNumbers(segment.reminders)} 组`;
      }).filter(Boolean);
      text += `${parts.join('、')}的第一拍会叠加提醒音。`;
    }
    if (pattern.loopCount > 0) {
      text += `整轮循环 ${pattern.loopCount} 次，完成最后一轮后自动停止。`;
    } else {
      text += '整轮循环不限次数，需要手动停止。';
    }
    if (pattern.roundAlert) {
      text += '每轮开始时另有一次独立的轮提醒。';
    }
    if (pattern.countInGroups > 0) {
      text += `开始前另有 ${pattern.countInGroups} 组预备拍，只数主拍。`;
    }
    return text;
  }

  function summarizePattern(pattern) {
    const stats = getStats(pattern);
    const meter = `${pattern.beatsPerGroup}/${pattern.beatUnit}`;
    const loopText = pattern.loopCount > 0 ? `循环 ${pattern.loopCount} 次` : '循环不限';
    const roundText = pattern.roundAlert ? ' · 每轮提醒' : '';
    if (pattern.segments.length === 1) {
      const reminders = pattern.segments[0].reminders;
      return `${pattern.bpm} BPM · ${meter} · ${stats.totalGroups} 组 · ${reminders.length ? `组提醒 ${reminders.join('/')}` : '无组提醒'} · ${loopText}${roundText}`;
    }
    return `${pattern.bpm} BPM · ${meter} · ${stats.segmentCount} 段 / ${stats.totalGroups} 组 · ${stats.totalReminders} 次组提醒 · ${loopText}${roundText}`;
  }

  function describeSections(pattern) {
    return pattern.segments.map(function (segment, index) {
      const reminders = segment.reminders.length ? `提醒 ${segment.reminders.join('/')}` : '无提醒';
      return `第 ${index + 1} 段 ${segment.groups} 组 · ${reminders}`;
    }).join(' ｜ ');
  }

  function autoModeName(pattern) {
    const stats = getStats(pattern);
    let name = `${pattern.bpm} BPM · ${pattern.beatsPerGroup}/${pattern.beatUnit} · ${stats.totalGroups} 组`;
    if (pattern.segments.length > 1) name += ` · ${pattern.segments.length} 段`;
    return `${name} · ${pattern.loopCount > 0 ? `循环 ${pattern.loopCount} 次` : '循环不限'}`;
  }

  function tempoTerm(bpm) {
    const term = TEMPO_TERMS.find(function (item) { return bpm <= item.max; }) || TEMPO_TERMS[TEMPO_TERMS.length - 1];
    return `${term.name} · ${term.zh}`;
  }

  function remapSegmentStepNames(next, segmentIndex, previousSegment) {
    if (!Array.isArray(next.stepNames)) return;
    const previousRanges = segmentStepRanges(previousSegment);
    const previousRow = Array.isArray(next.stepNames[segmentIndex]) ? next.stepNames[segmentIndex] : [];
    const nameByStart = new Map();
    previousRanges.forEach(function (range, index) {
      const value = typeof previousRow[index] === 'string'
        ? previousRow[index].replace(/\s+/g, ' ').trim()
        : '';
      if (value) nameByStart.set(range.start, value);
    });
    next.stepNames[segmentIndex] = segmentStepRanges(next.segments[segmentIndex]).map(function (range) {
      return nameByStart.get(range.start) || '';
    });
  }

  function getStepInfo(pattern, segmentIndex, groupNumber) {
    if (!pattern || !pattern.segments[segmentIndex]) return null;
    const allRanges = pattern.segments.map(function (segment) { return segmentStepRanges(segment); });
    const totalCount = allRanges.reduce(function (sum, ranges) { return sum + ranges.length; }, 0);
    let globalBefore = 0;
    for (let i = 0; i < segmentIndex; i += 1) globalBefore += allRanges[i].length;
    const ranges = allRanges[segmentIndex];
    if (ranges.length === 0) return null;
    const group = Number.isFinite(Number(groupNumber)) ? Number(groupNumber) : 1;
    let localIndex = ranges.findIndex(function (range) { return group >= range.start && group <= range.end; });
    if (localIndex < 0) localIndex = 0;
    const range = ranges[localIndex];
    const row = Array.isArray(pattern.stepNames) && Array.isArray(pattern.stepNames[segmentIndex])
      ? pattern.stepNames[segmentIndex]
      : [];
    const customName = typeof row[localIndex] === 'string'
      ? row[localIndex].replace(/\s+/g, ' ').trim()
      : '';
    const globalNumber = globalBefore + localIndex + 1;
    return {
      segmentIndex: segmentIndex,
      localIndex: localIndex,
      localNumber: localIndex + 1,
      localCount: ranges.length,
      globalNumber: globalNumber,
      totalCount: totalCount,
      start: range.start,
      end: range.end,
      groupCount: range.end - range.start + 1,
      groupOffset: Math.min(Math.max(group, range.start), range.end) - range.start + 1,
      customName: customName,
      name: customName || `第 ${globalNumber} 步`,
    };
  }

  function withStepName(pattern, segmentIndex, stepIndex, rawName) {
    const next = clone(pattern);
    const segment = next.segments[segmentIndex];
    if (!segment) return next;
    const ranges = segmentStepRanges(segment);
    if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= ranges.length) return next;
    const oldStepNames = Array.isArray(next.stepNames) ? next.stepNames : [];
    const rows = next.segments.map(function (seg, index) {
      const oldRow = Array.isArray(oldStepNames[index]) ? oldStepNames[index] : [];
      return segmentStepRanges(seg).map(function (_range, i) {
        return typeof oldRow[i] === 'string' ? oldRow[i] : '';
      });
    });
    let value = String(rawName == null ? '' : rawName).replace(/[\r\n]+/g, ' ');
    rows[segmentIndex][stepIndex] = Array.from(value).slice(0, STEP_NAME_MAX).join('');
    next.stepNames = rows;
    return next;
  }

  function withSegmentGroups(pattern, segmentIndex, groups) {
    const next = clone(pattern);
    const segment = next.segments[segmentIndex];
    if (!segment) return next;
    const previousSegment = { groups: segment.groups, reminders: segment.reminders.slice() };
    const count = clampInt(groups, GROUPS_MIN, GROUPS_MAX, segment.groups);
    segment.groups = count;
    segment.reminders = segment.reminders.filter(function (value) { return value <= count; });
    remapSegmentStepNames(next, segmentIndex, previousSegment);
    return next;
  }

  function withReminderToggled(pattern, segmentIndex, groupNumber, forceOn) {
    const next = clone(pattern);
    const segment = next.segments[segmentIndex];
    if (!segment) return next;
    const number = Math.round(Number(groupNumber));
    if (!Number.isFinite(number) || number < 1 || number > segment.groups) return next;
    const exists = segment.reminders.includes(number);
    const shouldAdd = typeof forceOn === 'boolean' ? forceOn : !exists;
    if (shouldAdd === exists) return next;
    const previousSegment = { groups: segment.groups, reminders: segment.reminders.slice() };
    if (shouldAdd && !exists) segment.reminders.push(number);
    if (!shouldAdd && exists) segment.reminders = segment.reminders.filter(function (value) { return value !== number; });
    segment.reminders.sort(function (a, b) { return a - b; });
    remapSegmentStepNames(next, segmentIndex, previousSegment);
    return next;
  }

  function withAddedSegment(pattern, groups) {
    const next = clone(pattern);
    if (next.segments.length >= SEGMENTS_MAX) return next;
    const count = clampInt(groups == null ? 4 : groups, GROUPS_MIN, GROUPS_MAX, 4);
    next.segments.push(makeSegment(count, []));
    if (Array.isArray(next.stepNames)) {
      next.stepNames.push(segmentStepRanges(next.segments[next.segments.length - 1]).map(function () { return ''; }));
    }
    return next;
  }

  function withRemovedSegment(pattern, segmentIndex) {
    const next = clone(pattern);
    if (next.segments.length <= 1 || !next.segments[segmentIndex]) return next;
    next.segments.splice(segmentIndex, 1);
    if (Array.isArray(next.stepNames)) next.stepNames.splice(segmentIndex, 1);
    return next;
  }

  function withMovedSegment(pattern, segmentIndex, delta) {
    const next = clone(pattern);
    const target = segmentIndex + delta;
    if (!next.segments[segmentIndex] || !next.segments[target]) return next;
    const moved = next.segments.splice(segmentIndex, 1)[0];
    next.segments.splice(target, 0, moved);
    if (Array.isArray(next.stepNames)) {
      const movedNames = next.stepNames.splice(segmentIndex, 1)[0];
      next.stepNames.splice(target, 0, Array.isArray(movedNames) ? movedNames : []);
    }
    return next;
  }

  function withBeats(pattern, beats) {
    const next = clone(pattern);
    const count = clampInt(beats, BEATS_MIN, BEATS_MAX, next.beatsPerGroup);
    next.beatsPerGroup = count;
    next.accents = resizeAccents(next.accents, count);
    return next;
  }

  function withBeatUnit(pattern, unit) {
    const next = clone(pattern);
    if ([2, 4, 8, 16].includes(Number(unit))) next.beatUnit = Number(unit);
    return next;
  }

  function withMeterPreset(pattern, presetId) {
    const preset = TIME_SIG_PRESETS.find(function (item) { return item.id === presetId; });
    if (!preset) return clone(pattern);
    const next = clone(pattern);
    next.beatsPerGroup = preset.beats;
    next.beatUnit = preset.unit;
    next.accents = preset.accents.slice();
    return next;
  }

  function withResetAccents(pattern) {
    const next = clone(pattern);
    next.accents = defaultAccentsForMeter(next.beatsPerGroup, next.beatUnit);
    return next;
  }

  function withBeatStateCycled(pattern, beatIndex) {
    const next = clone(pattern);
    if (!Number.isInteger(beatIndex) || beatIndex < 0 || beatIndex >= next.accents.length) return next;
    const current = BEAT_STATES.indexOf(next.accents[beatIndex]);
    next.accents[beatIndex] = BEAT_STATES[(current + 1) % BEAT_STATES.length];
    return next;
  }

  function withCountIn(pattern, groups) {
    const next = clone(pattern);
    next.countInGroups = clampInt(groups, 0, COUNT_IN_MAX, next.countInGroups);
    return next;
  }

  function withLoopCount(pattern, count) {
    const next = clone(pattern);
    const raw = Number(count);
    if (!Number.isFinite(raw)) return next;
    if (raw === 0) next.loopCount = 0;
    else next.loopCount = clampInt(raw, LOOP_MIN, LOOP_MAX, next.loopCount || 20);
    return next;
  }

  function addTap(taps, now, resetMs) {
    const threshold = resetMs == null ? 3500 : resetMs;
    const history = Array.isArray(taps) ? taps.filter(Number.isFinite) : [];
    const previous = history[history.length - 1];
    let next;
    if (previous === undefined || now - previous > threshold || now < previous) {
      next = [now];
    } else {
      next = history.slice(-4);
      next.push(now);
    }
    let bpm = null;
    if (next.length >= 2) {
      let total = 0;
      for (let i = 1; i < next.length; i += 1) total += next[i] - next[i - 1];
      const average = total / (next.length - 1);
      if (average > 0) bpm = clamp(Math.round(60000 / average), BPM_MIN, BPM_MAX);
    }
    return { taps: next, bpm: bpm };
  }

  function buildGroups(pattern, includeCountIn) {
    const groups = [];
    const countInTotal = includeCountIn === false ? 0 : pattern.countInGroups;
    for (let i = 0; i < countInTotal; i += 1) {
      groups.push({
        key: `countin-${i}`,
        isCountIn: true,
        countInIndex: i + 1,
        countInTotal: countInTotal,
        segmentIndex: 0,
        groupInSegment: 1,
        segmentGroups: pattern.segments[0].groups,
        isReminder: false,
        absGroupIndex: -1,
      });
    }
    const patternStart = groups.length;
    pattern.segments.forEach(function (segment, segmentIndex) {
      for (let g = 0; g < segment.groups; g += 1) {
        const groupInSegment = g + 1;
        groups.push({
          key: `s${segmentIndex}-g${g}`,
          isCountIn: false,
          countInIndex: 0,
          countInTotal: 0,
          segmentIndex: segmentIndex,
          groupInSegment: groupInSegment,
          segmentGroups: segment.groups,
          isReminder: segment.reminders.includes(groupInSegment),
          absGroupIndex: groups.length - patternStart,
        });
      }
    });
    return { groups: groups, patternStart: patternStart };
  }

  return {
    APP_NAME: APP_NAME,
    STORAGE_KEY: STORAGE_KEY,
    STORAGE_BACKUP_KEY: STORAGE_BACKUP_KEY,
    LEGACY_STORAGE_KEY: LEGACY_STORAGE_KEY,
    RESCUE_STORAGE_KEY: RESCUE_STORAGE_KEY,
    STORAGE_VERSION: STORAGE_VERSION,
    EXPORT_FORMAT: EXPORT_FORMAT,
    EXPORT_VERSION: EXPORT_VERSION,
    STARTER_20_NAME: STARTER_20_NAME,
    STARTER_10_NAME: STARTER_10_NAME,
    LEGACY_STARTER_NAME: LEGACY_STARTER_NAME,
    BPM_MIN: BPM_MIN,
    BPM_MAX: BPM_MAX,
    BEATS_MIN: BEATS_MIN,
    BEATS_MAX: BEATS_MAX,
    GROUPS_MIN: GROUPS_MIN,
    GROUPS_MAX: GROUPS_MAX,
    SEGMENTS_MAX: SEGMENTS_MAX,
    MODES_MAX: MODES_MAX,
    NAME_MAX: NAME_MAX,
    SWING_MIN: SWING_MIN,
    SWING_MAX: SWING_MAX,
    COUNT_IN_MAX: COUNT_IN_MAX,
    LOOP_MIN: LOOP_MIN,
    LOOP_MAX: LOOP_MAX,
    STEP_NAME_MAX: STEP_NAME_MAX,
    VOLUME_MIN: VOLUME_MIN,
    VOLUME_MAX: VOLUME_MAX,
    BEAT_STATES: BEAT_STATES,
    BEAT_LABELS: BEAT_LABELS,
    BEAT_SHORT: BEAT_SHORT,
    SUBDIVISIONS: SUBDIVISIONS,
    BEAT_SOUNDS: BEAT_SOUNDS,
    ALERT_SOUNDS: ALERT_SOUNDS,
    TIME_SIG_PRESETS: TIME_SIG_PRESETS,
    clone: clone,
    clamp: clamp,
    clampInt: clampInt,
    findSubdivision: findSubdivision,
    subdivisionOffsets: subdivisionOffsets,
    defaultPattern: defaultPattern,
    loopTenPattern: loopTenPattern,
    alternateStarterPattern: alternateStarterPattern,
    legacyStarterPattern: legacyStarterPattern,
    createStarterModes: createStarterModes,
    createInitialData: createInitialData,
    createId: createId,
    defaultAccentsForMeter: defaultAccentsForMeter,
    resizeAccents: resizeAccents,
    segmentStepRanges: segmentStepRanges,
    validatePattern: validatePattern,
    patternsEqual: patternsEqual,
    structuralSignature: structuralSignature,
    normalizeName: normalizeName,
    validateModeName: validateModeName,
    uniqueModeName: uniqueModeName,
    makeMode: makeMode,
    parseStoredState: parseStoredState,
    migrateStoredState: migrateStoredState,
    buildExportBundle: buildExportBundle,
    parseImport: parseImport,
    getStats: getStats,
    explainCycle: explainCycle,
    summarizePattern: summarizePattern,
    describeSections: describeSections,
    autoModeName: autoModeName,
    tempoTerm: tempoTerm,
    withSegmentGroups: withSegmentGroups,
    withReminderToggled: withReminderToggled,
    withAddedSegment: withAddedSegment,
    withRemovedSegment: withRemovedSegment,
    withMovedSegment: withMovedSegment,
    withBeats: withBeats,
    withBeatUnit: withBeatUnit,
    withMeterPreset: withMeterPreset,
    withResetAccents: withResetAccents,
    withBeatStateCycled: withBeatStateCycled,
    withCountIn: withCountIn,
    withLoopCount: withLoopCount,
    getStepInfo: getStepInfo,
    withStepName: withStepName,
    addTap: addTap,
    buildGroups: buildGroups,
  };
});

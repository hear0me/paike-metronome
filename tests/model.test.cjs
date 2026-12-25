'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/model.js');

test('默认模式就是需求中的 48 BPM、四拍一组、十四组循环', () => {
  const pattern = M.defaultPattern();
  assert.equal(pattern.bpm, 48);
  assert.equal(pattern.beatsPerGroup, 4);
  assert.equal(pattern.beatUnit, 4);
  assert.deepEqual(pattern.accents, ['accent', 'normal', 'normal', 'normal']);
  assert.deepEqual(pattern.segments, [{ groups: 14, reminders: [6, 8, 12, 14] }]);
  assert.deepEqual(M.validatePattern(pattern), pattern);

  const text = M.explainCycle(pattern);
  assert.match(text, /48 BPM/);
  assert.match(text, /每组 4 拍/);
  assert.match(text, /共 14 组/);
  assert.match(text, /第 6、8、12、14 组的第一拍会叠加提醒音/);
  assert.equal(M.explainCycle(pattern).includes('速度渐进'), false);
});

test('循环序列：提醒只出现在段内指定组，跨段顺序正确', () => {
  const pattern = M.defaultPattern();
  const built = M.buildGroups(pattern);
  assert.equal(built.patternStart, 0);
  assert.equal(built.groups.length, 14);
  assert.deepEqual(
    built.groups.filter((g) => g.isReminder).map((g) => g.groupInSegment),
    [6, 8, 12, 14],
  );
  assert.equal(built.groups[5].segmentIndex, 0);
  assert.equal(built.groups[5].absGroupIndex, 5);
  assert.equal(built.groups[0].isReminder, false);

  const multi = M.withAddedSegment(pattern, 3);
  const withSecondReminder = M.withReminderToggled(multi, 1, 2);
  const withThird = M.withAddedSegment(withSecondReminder, 2);
  const finalPattern = M.withReminderToggled(withThird, 2, 2);
  const multiBuilt = M.buildGroups(finalPattern);
  assert.equal(multiBuilt.groups.length, 14 + 3 + 2);
  assert.deepEqual(
    multiBuilt.groups.map((g) => [g.segmentIndex, g.groupInSegment]),
    [
      ...Array.from({ length: 14 }, (_, i) => [0, i + 1]),
      [1, 1], [1, 2], [1, 3],
      [2, 1], [2, 2],
    ],
  );
  assert.equal(multiBuilt.groups[14 + 1].isReminder, true);
  assert.equal(multiBuilt.groups[14 + 3 + 1].isReminder, true);
  assert.equal(multiBuilt.groups[14 + 3 + 0].isReminder, false);
  assert.equal(M.getStats(finalPattern).totalReminders, 6);
});

test('预备拍位于整轮最前，且不属于正式循环的组', () => {
  const pattern = M.withCountIn(M.defaultPattern(), 2);
  const built = M.buildGroups(pattern);
  assert.equal(built.patternStart, 2);
  assert.equal(built.groups.length, 16);
  assert.deepEqual(built.groups.slice(0, 2).map((g) => [g.isCountIn, g.countInIndex, g.countInTotal]), [
    [true, 1, 2],
    [true, 2, 2],
  ]);
  assert.equal(built.groups[2].isCountIn, false);
  assert.equal(built.groups[2].isReminder, false);
  assert.equal(built.groups[7].groupInSegment, 6);
  assert.equal(built.groups[7].isReminder, true);

  const noCountIn = M.buildGroups(pattern, false);
  assert.equal(noCountIn.groups.length, 14);
  assert.equal(noCountIn.patternStart, 0);
});

test('结构签名：只对拍数、强弱、分段和提醒敏感', () => {
  const base = M.defaultPattern();
  const sig = M.structuralSignature(base);
  const liveOnly = {
    ...base,
    bpm: 123,
    beatUnit: 8,
    subdivision: 'triplets',
    swing: 60,
    beatSound: 'electronic',
    alertSound: 'bell',
    masterVolume: 10,
    subVolume: 0,
    alertVolume: 100,
    countInGroups: 2,
  };
  assert.equal(M.structuralSignature(liveOnly), sig);

  assert.notEqual(M.structuralSignature(M.withBeats(base, 3)), sig);
  assert.notEqual(M.structuralSignature(M.withBeatStateCycled(base, 1)), sig);
  assert.notEqual(M.structuralSignature(M.withSegmentGroups(base, 0, 12)), sig);
  assert.notEqual(M.structuralSignature(M.withReminderToggled(base, 0, 1)), sig);
  assert.notEqual(M.structuralSignature(M.withAddedSegment(base)), sig);
});

test('导入校验会拒绝越界、错配与未知数据，并规范化提醒组', () => {
  const valid = M.defaultPattern();
  assert.throws(() => M.validatePattern({ ...valid, bpm: 301 }), /BPM/);
  assert.throws(() => M.validatePattern({ ...valid, bpm: '48' }), /BPM/);
  assert.throws(() => M.validatePattern({ ...valid, accents: ['accent', 'normal'] }), /强弱拍数量/);
  assert.throws(() => M.validatePattern({ ...valid, accents: ['accent', 'loud', 'normal', 'normal'] }), /重读、弱读或静音/);
  assert.throws(() => M.validatePattern({ ...valid, swing: 75.5 }), /Swing/);
  assert.throws(() => M.validatePattern({ ...valid, segments: [{ groups: 14, reminders: [15] }] }), /超出/);
  assert.throws(() => M.validatePattern({ ...valid, segments: [] }), /分段数量/);
  assert.throws(() => M.validatePattern({ ...valid, segments: new Array(9).fill({ groups: 1, reminders: [] }) }), /分段数量/);

  const normalized = M.validatePattern({
    ...valid,
    extra: 'ignored',
    segments: [{ groups: 6, reminders: [6, 2, 6, 1], extra: true }],
  });
  assert.deepEqual(normalized.segments, [{ groups: 6, reminders: [1, 2, 6] }]);
  assert.equal('extra' in normalized, false);
  assert.equal(M.patternsEqual(valid, { ...valid, segments: [{ groups: 14, reminders: [14, 12, 8, 6] }] }), true);
  assert.equal(M.patternsEqual(valid, { ...valid, masterVolume: 81 }), false);
});

test('分段操作：组数边界、清理失效提醒、排序、增删都在副本上进行', () => {
  const original = M.defaultPattern();
  const snapshot = JSON.stringify(original);

  const shortened = M.withSegmentGroups(original, 0, 10);
  assert.deepEqual(shortened.segments[0], { groups: 10, reminders: [6, 8] });
  assert.equal(JSON.stringify(original), snapshot);
  assert.equal(M.withSegmentGroups(original, 0, 0).segments[0].groups, 1);
  assert.equal(M.withSegmentGroups(original, 0, 999).segments[0].groups, 64);
  assert.deepEqual(M.withSegmentGroups(original, 0, 'abc').segments, original.segments);

  const toggledOff = M.withReminderToggled(original, 0, 8);
  assert.deepEqual(toggledOff.segments[0].reminders, [6, 12, 14]);
  const toggledOn = M.withReminderToggled(original, 0, 2);
  assert.deepEqual(toggledOn.segments[0].reminders, [2, 6, 8, 12, 14]);
  assert.equal(M.withReminderToggled(original, 0, 2, true).segments[0].reminders[0], 2);
  assert.equal(M.withReminderToggled(original, 0, 1, true).segments[0].reminders[0], 1);
  assert.deepEqual(M.withReminderToggled(original, 0, 99).segments, original.segments);
  assert.deepEqual(M.withReminderToggled(original, 0, 2, false).segments, original.segments);

  const added = M.withAddedSegment(original);
  assert.deepEqual(added.segments.at(-1), { groups: 4, reminders: [] });
  assert.equal(M.withAddedSegment(added, 3).segments.at(-1).groups, 3);
  const maxed = { ...original, segments: Array.from({ length: 8 }, () => ({ groups: 2, reminders: [] })) };
  assert.equal(M.withAddedSegment(maxed).segments.length, 8);
  assert.equal(M.withRemovedSegment(original, 0).segments.length, 1);
  assert.equal(M.withRemovedSegment(maxed, 0).segments.length, 7);
  assert.equal(JSON.stringify(original), snapshot);
});

test('分段移动与拍号：换位、扩展强弱、应用常见预设', () => {
  const base = M.defaultPattern();
  const withTwo = M.withAddedSegment(M.withSegmentGroups(base, 0, 4), 3);
  withTwo.segments[1].reminders = [2];
  const moved = M.withMovedSegment(withTwo, 1, -1);
  assert.deepEqual(moved.segments, [
    { groups: 3, reminders: [2] },
    { groups: 4, reminders: [] },
  ]);
  assert.deepEqual(M.withMovedSegment(withTwo, 0, -1).segments, withTwo.segments);
  assert.deepEqual(M.withMovedSegment(withTwo, 1, 1).segments, withTwo.segments);

  const fewer = M.withBeats(base, 2);
  assert.equal(fewer.beatsPerGroup, 2);
  assert.deepEqual(fewer.accents, ['accent', 'normal']);
  const more = M.withBeats(fewer, 6);
  assert.deepEqual(more.accents, ['accent', 'normal', 'normal', 'normal', 'normal', 'normal']);
  assert.equal(M.withBeats(base, 99).beatsPerGroup, 16);
  assert.equal(M.withBeats(base, 0).beatsPerGroup, 1);

  const sixEight = M.withMeterPreset(base, '6/8');
  assert.equal(sixEight.beatsPerGroup, 6);
  assert.equal(sixEight.beatUnit, 8);
  assert.deepEqual(sixEight.accents, ['accent', 'normal', 'normal', 'accent', 'normal', 'normal']);
  assert.deepEqual(M.withResetAccents({ ...sixEight, accents: ['normal', 'normal', 'normal', 'normal', 'normal', 'normal'] }).accents, sixEight.accents);
  const sevenEight = M.withMeterPreset(base, '7/8');
  assert.deepEqual(sevenEight.accents, ['accent', 'normal', 'accent', 'normal', 'accent', 'normal', 'normal']);
  assert.equal(M.withMeterPreset(base, 'unknown').beatsPerGroup, 4);
  assert.equal(M.withBeatUnit(base, 8).beatUnit, 8);
  assert.equal(M.withBeatUnit(base, 5).beatUnit, 4);
});

test('逐拍强弱按 重读 → 弱读 → 静音 循环；预备拍范围 0–2', () => {
  let pattern = M.defaultPattern();
  pattern = M.withBeatStateCycled(pattern, 1);
  assert.equal(pattern.accents[1], 'mute');
  pattern = M.withBeatStateCycled(pattern, 1);
  assert.equal(pattern.accents[1], 'accent');
  pattern = M.withBeatStateCycled(pattern, 1);
  assert.equal(pattern.accents[1], 'normal');
  assert.deepEqual(M.withBeatStateCycled(pattern, 99).accents, pattern.accents);
  assert.equal(M.withCountIn(pattern, 1).countInGroups, 1);
  assert.equal(M.withCountIn(pattern, 9).countInGroups, 2);
  assert.equal(M.withCountIn(pattern, -3).countInGroups, 0);
});

test('拍间细分与 Swing 偏移量', () => {
  assert.deepEqual(M.subdivisionOffsets('quarter', 67), [0]);
  assert.deepEqual(M.subdivisionOffsets('eighths', 67), [0, 0.5]);
  assert.deepEqual(M.subdivisionOffsets('triplets', 67), [0, 1 / 3, 2 / 3]);
  assert.deepEqual(M.subdivisionOffsets('sixteenths', 67), [0, 0.25, 0.5, 0.75]);
  assert.deepEqual(M.subdivisionOffsets('swing', 50), [0, 0.5]);
  assert.deepEqual(M.subdivisionOffsets('swing', 67), [0, 0.67]);
  assert.deepEqual(M.subdivisionOffsets('swing', 75), [0, 0.75]);
  assert.deepEqual(M.subdivisionOffsets('swing', 999), [0, 0.75]);
  assert.deepEqual(M.subdivisionOffsets('swing', 'nope'), [0, 0.67]);
  assert.deepEqual(M.subdivisionOffsets('unknown', 67), [0]);
  assert.equal(M.findSubdivision('triplets').label, '三连音');
});

test('打拍定速：平均最近几下、超时重置并限制在 20–300 BPM', () => {
  assert.deepEqual(M.addTap([], 0), { taps: [0], bpm: null });
  assert.deepEqual(M.addTap([0], 1250), { taps: [0, 1250], bpm: 48 });
  assert.equal(M.addTap([0, 1250], 2500).bpm, 48);
  assert.equal(M.addTap([0, 500], 1000).bpm, 120);
  assert.equal(M.addTap([0, 600, 1200], 1800).bpm, 100);
  assert.deepEqual(M.addTap([0, 1250], 5000), { taps: [5000], bpm: null });
  assert.equal(M.addTap([0, 100], 200).bpm, 300);
  assert.equal(M.addTap([0, 3000], 6000).bpm, 20);
  const history = M.addTap([0, 250, 500, 750, 1000], 1250);
  assert.equal(history.taps.length, 5);
  assert.equal(history.bpm, 240);
});

test('速度术语覆盖 20–300 BPM 的分界', () => {
  assert.equal(M.tempoTerm(48), 'Largo · 广板');
  assert.equal(M.tempoTerm(59), 'Largo · 广板');
  assert.equal(M.tempoTerm(60), 'Adagio · 柔板');
  assert.equal(M.tempoTerm(75), 'Adagio · 柔板');
  assert.equal(M.tempoTerm(76), 'Andante · 行板');
  assert.equal(M.tempoTerm(107), 'Andante · 行板');
  assert.equal(M.tempoTerm(108), 'Moderato · 中板');
  assert.equal(M.tempoTerm(119), 'Moderato · 中板');
  assert.equal(M.tempoTerm(120), 'Allegro · 快板');
  assert.equal(M.tempoTerm(155), 'Allegro · 快板');
  assert.equal(M.tempoTerm(156), 'Vivace · 活泼地');
  assert.equal(M.tempoTerm(179), 'Vivace · 活泼地');
  assert.equal(M.tempoTerm(180), 'Presto · 急板');
  assert.equal(M.tempoTerm(300), 'Presto · 急板');
});

test('统计与说明：轮长、提醒次数、无提醒、多段与预备拍', () => {
  const base = M.defaultPattern();
  const stats = M.getStats(base);
  assert.equal(stats.segmentCount, 1);
  assert.equal(stats.totalGroups, 14);
  assert.equal(stats.totalReminders, 4);
  assert.equal(stats.totalBeats, 56);
  assert.equal(stats.cycleSeconds, 70);
  assert.equal(M.summarizePattern(base), '48 BPM · 4/4 · 14 组 · 提醒 6/8/12/14');
  assert.match(M.describeSections(base), /第 1 段 14 组 · 提醒 6\/8\/12\/14/);
  assert.match(M.autoModeName(base), /48 BPM · 4\/4 · 14 组/);

  const noReminders = { ...base, segments: [{ groups: 8, reminders: [] }] };
  assert.match(M.explainCycle(noReminders), /尚未指定提醒组/);
  assert.equal(M.summarizePattern(noReminders), '48 BPM · 4/4 · 8 组 · 无提醒');

  const multi = M.alternateStarterPattern();
  const multiStats = M.getStats(multi);
  assert.equal(multiStats.segmentCount, 2);
  assert.equal(multiStats.totalGroups, 12);
  assert.equal(multiStats.totalReminders, 4);
  assert.match(M.explainCycle(multi), /2 段共 12 组/);
  assert.match(M.explainCycle(multi), /第 1 段的第 4、8 组、第 2 段的第 2、4 组/);
  assert.equal(M.summarizePattern(multi), '72 BPM · 4/4 · 2 段 / 12 组 · 4 次提醒');
  assert.equal(M.describeSections(multi), '第 1 段 8 组 · 提醒 4/8 ｜ 第 2 段 4 组 · 提醒 2/4');

  const withCountIn = M.withCountIn(base, 2);
  assert.match(M.explainCycle(withCountIn), /开始前另有 2 组预备拍，只数主拍/);
});

test('模式名称：去空白、限制 40 字、同名自动编号', () => {
  assert.equal(M.validateModeName('  晨间   练习  '), '晨间 练习');
  assert.throws(() => M.validateModeName('   '), /不能为空/);
  assert.throws(() => M.validateModeName('一'.repeat(41)), /不能超过 40/);
  assert.equal(Array.from(M.uniqueModeName('一'.repeat(40), ['一'.repeat(40)])).length, 40);
  assert.equal(M.uniqueModeName('晨练', ['晨练']), '晨练（2）');
  assert.equal(M.uniqueModeName('晨练', ['晨练', '晨练（2）']), '晨练（3）');
  assert.equal(M.uniqueModeName('新名字', ['晨练']), '新名字');
  assert.equal(M.uniqueModeName('', []), '未命名模式');
});

test('初始数据有两个示例模式，草稿与示例互不影响', () => {
  const data = M.createInitialData('2026-01-01T00:00:00.000Z');
  assert.equal(data.modes.length, 2);
  assert.equal(data.activeModeId, data.modes[0].id);
  assert.equal(data.modes[0].name, '48 BPM · 14 组提醒练习');
  assert.equal(data.modes[1].name, '两段循环 · 72 BPM');
  assert.deepEqual(data.draft, data.modes[0].pattern);
  assert.notEqual(data.draft, data.modes[0].pattern);
  data.draft.bpm = 99;
  assert.equal(data.modes[0].pattern.bpm, 48);
  assert.equal(data.modes[1].pattern.segments.length, 2);
  assert.equal(data.modes[1].pattern.bpm, 72);
});

test('本地存储：读取有效状态，损坏状态返回 null，跳过坏模式', () => {
  const initial = M.createInitialData('2026-01-01T00:00:00.000Z');
  const raw = JSON.stringify({ version: 1, ...initial });
  const parsed = M.parseStoredState(raw);
  assert.equal(parsed.modes.length, 2);
  assert.equal(parsed.activeModeId, initial.activeModeId);
  assert.deepEqual(parsed.draft, initial.draft);
  assert.equal(M.parseStoredState('{bad json'), null);
  assert.equal(M.parseStoredState({ version: 99, ...initial }), null);
  assert.equal(M.parseStoredState({ version: 1, draft: { bpm: 1 }, modes: [] }), null);

  const stateWithBadModes = M.parseStoredState({
    version: 1,
    draft: M.defaultPattern(),
    activeModeId: 'missing',
    modes: [
      { id: 'ok', name: '有效', pattern: M.defaultPattern() },
      { id: 'bad', name: '损坏', pattern: { ...M.defaultPattern(), bpm: 0 } },
      { id: 'ok2', name: '有效', pattern: M.defaultPattern() },
      'nonsense',
    ],
  });
  assert.equal(stateWithBadModes.modes.length, 1);
  assert.equal(stateWithBadModes.modes[0].name, '有效');
  assert.equal(stateWithBadModes.activeModeId, null);
  assert.deepEqual(M.parseStoredState({ version: 1, draft: M.defaultPattern(), modes: 'bad' }).modes, []);
});

test('导出备份与导入解析：支持整包、单模式、原始模式并给出明确错误', () => {
  const initial = M.createInitialData('2026-01-01T00:00:00.000Z');
  const bundle = M.buildExportBundle(initial.modes, '2026-02-02T00:00:00.000Z');
  assert.equal(bundle.format, 'paike.metronome');
  assert.equal(bundle.version, 1);
  assert.equal(bundle.exportedAt, '2026-02-02T00:00:00.000Z');
  assert.equal(bundle.modes.length, 2);
  assert.deepEqual(Object.keys(bundle.modes[0]).sort(), ['name', 'pattern']);
  const imported = M.parseImport(JSON.parse(JSON.stringify(bundle)));
  assert.equal(imported.length, 2);
  assert.equal(imported[1].name, '两段循环 · 72 BPM');
  assert.deepEqual(imported[0].pattern, initial.modes[0].pattern);

  const single = M.parseImport({ name: '单个模式', pattern: M.defaultPattern() });
  assert.equal(single[0].name, '单个模式');
  const raw = M.parseImport(M.defaultPattern());
  assert.equal(raw[0].name, '导入的模式');

  assert.throws(() => M.parseImport('text'), /对象/);
  assert.throws(() => M.parseImport({ format: 'other', modes: [] }), /无法识别/);
  assert.throws(() => M.parseImport({ format: 'paike.metronome', version: 99, modes: [] }), /版本/);
  assert.throws(() => M.parseImport({ format: 'paike.metronome', version: 1, modes: [] }), /没有可导入/);
  assert.throws(() => M.parseImport({
    format: 'paike.metronome',
    version: 1,
    modes: [bundle.modes[0], { name: '坏的', pattern: { ...M.defaultPattern(), bpm: 999 } }],
  }), /第 2 个模式无效：.*BPM/);
  assert.throws(() => M.parseImport({ name: 'x', pattern: { ...M.defaultPattern(), segments: [] } }), /模式数据无效/);
});

test('makeMode 生成带名称与时间戳的规范模式，不共享引用', () => {
  const pattern = M.defaultPattern();
  const mode = M.makeMode('  新练习  ', pattern, '2026-03-03T00:00:00.000Z');
  assert.equal(mode.name, '新练习');
  assert.equal(mode.createdAt, '2026-03-03T00:00:00.000Z');
  assert.equal(mode.updatedAt, '2026-03-03T00:00:00.000Z');
  assert.match(mode.id, /^mode-/);
  assert.deepEqual(mode.pattern, pattern);
  assert.notEqual(mode.pattern, pattern);
  pattern.bpm = 100;
  assert.equal(mode.pattern.bpm, 48);
  assert.throws(() => M.makeMode('', M.defaultPattern()), /不能为空/);
});

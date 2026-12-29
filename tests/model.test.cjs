'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/model.js');

test('默认模式：48 BPM、四拍一组、14 组，第 1/7/9/12 组提醒，循环 20 次', () => {
  const pattern = M.defaultPattern();
  assert.equal(pattern.bpm, 48);
  assert.equal(pattern.loopCount, 20);
  assert.equal(pattern.beatsPerGroup, 4);
  assert.equal(pattern.beatUnit, 4);
  assert.deepEqual(pattern.accents, ['accent', 'normal', 'normal', 'normal']);
  assert.deepEqual(pattern.segments, [{ groups: 14, reminders: [1, 7, 9, 12] }]);
  assert.deepEqual(M.validatePattern(pattern), pattern);

  const text = M.explainCycle(pattern);
  assert.match(text, /48 BPM/);
  assert.match(text, /每组 4 拍/);
  assert.match(text, /共 14 组/);
  assert.match(text, /第 1、7、9、12 组的第一拍会叠加提醒音/);
  assert.match(text, /整轮循环 20 次，完成最后一轮后自动停止/);
  assert.match(text, /每轮开始时另有一次独立的轮提醒/);
  assert.equal(pattern.roundAlert, true);
  assert.equal(text.includes('速度渐进'), false);
});

test('每轮开始提醒：默认开启，可关闭，兼容缺失字段与结构签名', () => {
  const base = M.defaultPattern();
  assert.equal(base.roundAlert, true);
  const legacy = { ...base };
  delete legacy.roundAlert;
  assert.equal(M.validatePattern(legacy).roundAlert, true, '旧模式缺少字段时默认开启轮提醒');
  assert.equal(M.validatePattern({ ...base, roundAlert: false }).roundAlert, false);
  assert.equal(M.validatePattern({ ...base, roundAlert: true }).roundAlert, true);
  assert.throws(() => M.validatePattern({ ...base, roundAlert: 'yes' }), /每轮开始提醒/);
  assert.equal(M.structuralSignature({ ...base, roundAlert: false }), M.structuralSignature(base), '开关轮提醒不应重排拍点');
  assert.equal(M.patternsEqual(base, { ...base, roundAlert: false }), false);
  assert.match(M.explainCycle({ ...base, roundAlert: false }), /整轮循环 20 次，完成最后一轮后自动停止/);
  assert.equal(M.explainCycle({ ...base, roundAlert: false }).includes('轮提醒'), false);
});

test('初始数据：20 次与 10 次循环两个新示例，加上两段示例', () => {
  const ten = M.loopTenPattern();
  assert.equal(ten.loopCount, 10);
  assert.deepEqual(ten.segments, [{ groups: 14, reminders: [1, 7, 9, 12] }]);

  const data = M.createInitialData('2026-01-01T00:00:00.000Z');
  assert.equal(data.modes.length, 3);
  assert.deepEqual(data.modes.map((mode) => mode.name), [
    '14 组提醒 · 循环 20 次',
    '14 组提醒 · 循环 10 次',
    '两段循环 · 72 BPM',
  ]);
  assert.equal(data.activeModeId, data.modes[0].id);
  assert.deepEqual(data.draft, data.modes[0].pattern);
  assert.notEqual(data.draft, data.modes[0].pattern);
  assert.equal(data.modes[0].pattern.loopCount, 20);
  assert.equal(data.modes[1].pattern.loopCount, 10);
  assert.equal(data.modes[2].pattern.loopCount, 0);
  assert.equal(data.modes[2].pattern.segments.length, 2);
  data.draft.loopCount = 5;
  assert.equal(data.modes[0].pattern.loopCount, 20);
});

test('循环序列：提醒只出现在段内指定组，跨段顺序正确', () => {
  const pattern = M.defaultPattern();
  const built = M.buildGroups(pattern);
  assert.equal(built.patternStart, 0);
  assert.equal(built.groups.length, 14);
  assert.deepEqual(
    built.groups.filter((g) => g.isReminder).map((g) => g.groupInSegment),
    [1, 7, 9, 12],
  );
  assert.equal(built.groups[0].isReminder, true);
  assert.equal(built.groups[5].isReminder, false);
  assert.equal(built.groups[6].isReminder, true);
  assert.equal(built.groups[8].isReminder, true);
  assert.equal(built.groups[11].isReminder, true);
  assert.equal(built.groups[13].isReminder, false);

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
  assert.equal(M.getStats(finalPattern).totalReminders, 4 + 1 + 1);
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
  assert.equal(built.groups[2].isReminder, true, '正式循环的第 1 组本身就是提醒组');
  assert.equal(built.groups[8].groupInSegment, 7);
  assert.equal(built.groups[8].isReminder, true);
  assert.equal(built.groups[13].groupInSegment, 12);
  assert.equal(built.groups[13].isReminder, true);

  const noCountIn = M.buildGroups(pattern, false);
  assert.equal(noCountIn.groups.length, 14);
  assert.equal(noCountIn.patternStart, 0);
});

test('结构签名：包含循环次数；只对拍数、强弱、分段、提醒和轮数敏感', () => {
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

  assert.notEqual(M.structuralSignature(M.withLoopCount(base, 10)), sig);
  assert.notEqual(M.structuralSignature(M.withLoopCount(base, 0)), sig);
  assert.notEqual(M.structuralSignature(M.withBeats(base, 3)), sig);
  assert.notEqual(M.structuralSignature(M.withBeatStateCycled(base, 1)), sig);
  assert.notEqual(M.structuralSignature(M.withSegmentGroups(base, 0, 12)), sig);
  assert.notEqual(M.structuralSignature(M.withReminderToggled(base, 0, 2)), sig);
  assert.notEqual(M.structuralSignature(M.withAddedSegment(base)), sig);
});

test('导入校验：循环次数、提醒组、数值类型与旧数据默认值', () => {
  const valid = M.defaultPattern();
  assert.equal(M.validatePattern({ ...valid, loopCount: 0 }).loopCount, 0);
  assert.equal(M.validatePattern({ ...valid, loopCount: 1 }).loopCount, 1);
  assert.equal(M.validatePattern({ ...valid, loopCount: 99 }).loopCount, 99);
  const legacyWithoutLoop = { ...valid };
  delete legacyWithoutLoop.loopCount;
  assert.equal(M.validatePattern(legacyWithoutLoop).loopCount, 0, 'v1 旧数据缺少循环次数时按不限处理');

  for (const bad of [-1, 100, 1.5, '20', null]) {
    assert.throws(() => M.validatePattern({ ...valid, loopCount: bad }), /整轮循环次数/);
  }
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
    segments: [{ groups: 14, reminders: [12, 7, 9, 1, 7, 2], extra: true }],
  });
  assert.deepEqual(normalized.segments, [{ groups: 14, reminders: [1, 2, 7, 9, 12] }]);
  assert.equal('extra' in normalized, false);
  assert.equal(M.patternsEqual(valid, { ...valid, segments: [{ groups: 14, reminders: [12, 9, 7, 1] }] }), true);
  assert.equal(M.patternsEqual(valid, { ...valid, loopCount: 10 }), false);
  assert.equal(M.patternsEqual(valid, { ...valid, masterVolume: 81 }), false);
});

test('分段操作：组数边界、清理失效提醒、排序、增删都在副本上进行', () => {
  const original = M.defaultPattern();
  const snapshot = JSON.stringify(original);

  const shortened = M.withSegmentGroups(original, 0, 10);
  assert.deepEqual(shortened.segments[0], { groups: 10, reminders: [1, 7, 9] });
  assert.equal(JSON.stringify(original), snapshot);
  assert.equal(M.withSegmentGroups(original, 0, 0).segments[0].groups, 1);
  assert.deepEqual(M.withSegmentGroups(original, 0, 0).segments[0].reminders, [1]);
  assert.equal(M.withSegmentGroups(original, 0, 999).segments[0].groups, 64);
  assert.deepEqual(M.withSegmentGroups(original, 0, 'abc').segments, original.segments);

  const toggledOff = M.withReminderToggled(original, 0, 7);
  assert.deepEqual(toggledOff.segments[0].reminders, [1, 9, 12]);
  const toggledOn = M.withReminderToggled(original, 0, 2);
  assert.deepEqual(toggledOn.segments[0].reminders, [1, 2, 7, 9, 12]);
  assert.equal(M.withReminderToggled(original, 0, 2, true).segments[0].reminders[1], 2);
  assert.deepEqual(M.withReminderToggled(original, 0, 1, true).segments[0].reminders, [1, 7, 9, 12]);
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
    { groups: 4, reminders: [1, 7, 9, 12].filter((n) => n <= 4) },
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

test('整轮循环次数：10/20 预设与 0、1–99 的边界', () => {
  const base = M.defaultPattern();
  assert.equal(M.withLoopCount(base, 10).loopCount, 10);
  assert.equal(M.withLoopCount(base, 20).loopCount, 20);
  assert.equal(M.withLoopCount(base, 0).loopCount, 0);
  assert.equal(M.withLoopCount(base, 1).loopCount, 1);
  assert.equal(M.withLoopCount(base, 999).loopCount, 99);
  assert.equal(M.withLoopCount(base, -5).loopCount, 1);
  assert.equal(M.withLoopCount(base, 'abc').loopCount, 20);
  assert.equal(M.withLoopCount(base, '15').loopCount, 15);
  assert.equal(base.loopCount, 20, 'withLoopCount 不应修改原对象');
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

test('统计与说明：轮长、提醒、有限/不限循环、多段与预备拍', () => {
  const base = M.defaultPattern();
  const stats = M.getStats(base);
  assert.equal(stats.segmentCount, 1);
  assert.equal(stats.totalGroups, 14);
  assert.equal(stats.totalReminders, 4);
  assert.equal(stats.totalBeats, 56);
  assert.equal(stats.cycleSeconds, 70);
  assert.equal(M.summarizePattern(base), '48 BPM · 4/4 · 14 组 · 组提醒 1/7/9/12 · 循环 20 次 · 每轮提醒');
  assert.match(M.describeSections(base), /第 1 段 14 组 · 提醒 1\/7\/9\/12/);
  assert.equal(M.autoModeName(base), '48 BPM · 4/4 · 14 组 · 循环 20 次');
  assert.equal(M.summarizePattern(M.withLoopCount(base, 10)), '48 BPM · 4/4 · 14 组 · 组提醒 1/7/9/12 · 循环 10 次 · 每轮提醒');

  const noReminders = { ...base, loopCount: 0, roundAlert: false, segments: [{ groups: 8, reminders: [] }] };
  assert.match(M.explainCycle(noReminders), /尚未指定提醒组/);
  assert.match(M.explainCycle(noReminders), /整轮循环不限次数，需要手动停止/);
  assert.equal(M.summarizePattern(noReminders), '48 BPM · 4/4 · 8 组 · 无组提醒 · 循环不限');
  assert.equal(M.autoModeName(noReminders), '48 BPM · 4/4 · 8 组 · 循环不限');

  const multi = M.alternateStarterPattern();
  const multiStats = M.getStats(multi);
  assert.equal(multiStats.segmentCount, 2);
  assert.equal(multiStats.totalGroups, 12);
  assert.equal(multiStats.totalReminders, 4);
  assert.equal(multi.loopCount, 0);
  assert.match(M.explainCycle(multi), /2 段共 12 组/);
  assert.match(M.explainCycle(multi), /第 1 段的第 4、8 组、第 2 段的第 2、4 组/);
  assert.match(M.explainCycle(multi), /整轮循环不限次数/);
  assert.equal(M.summarizePattern(multi), '72 BPM · 4/4 · 2 段 / 12 组 · 4 次组提醒 · 循环不限 · 每轮提醒');
  assert.equal(M.describeSections(multi), '第 1 段 8 组 · 提醒 4/8 ｜ 第 2 段 4 组 · 提醒 2/4');
  assert.equal(M.autoModeName(multi), '72 BPM · 4/4 · 12 组 · 2 段 · 循环不限');

  const withCountIn = M.withCountIn(base, 2);
  assert.match(M.explainCycle(withCountIn), /开始前另有 2 组预备拍，只数主拍/);

  const longest = {
    ...base,
    bpm: 300,
    loopCount: 99,
    beatsPerGroup: 16,
    beatUnit: 16,
    accents: new Array(16).fill('normal'),
    segments: Array.from({ length: 8 }, () => ({ groups: 64, reminders: [] })),
  };
  assert.ok(M.autoModeName(longest).length <= M.NAME_MAX, `autoModeName too long: ${M.autoModeName(longest)}`);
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

test('本地存储 v2：读取有效状态，非法版本返回 null，跳过坏模式', () => {
  const initial = M.createInitialData('2026-01-01T00:00:00.000Z');
  const raw = JSON.stringify({ version: 2, ...initial });
  const parsed = M.parseStoredState(raw);
  assert.equal(parsed.storedVersion, 2);
  assert.equal(parsed.modes.length, 3);
  assert.equal(parsed.activeModeId, initial.activeModeId);
  assert.deepEqual(parsed.draft, initial.draft);
  assert.equal(M.parseStoredState('{bad json'), null);
  assert.equal(M.parseStoredState({ version: 99, ...initial }), null);
  const recoveredDraft = M.parseStoredState({ version: 2, draft: { bpm: 1 }, modes: [] });
  assert.ok(recoveredDraft, '草稿损坏时仍返回可用的状态，而不是丢弃整个模式库');
  assert.equal(recoveredDraft.draftRecovered, true);
  assert.deepEqual(recoveredDraft.draft, M.defaultPattern());

  const stateWithBadModes = M.parseStoredState({
    version: 2,
    draft: M.defaultPattern(),
    activeModeId: 'missing',
    modes: [
      { id: 'ok', name: '有效', pattern: M.defaultPattern() },
      { id: 'bad', name: '损坏', pattern: { ...M.defaultPattern(), loopCount: 500 } },
      { id: 'ok2', name: '有效', pattern: M.defaultPattern() },
      'nonsense',
    ],
  });
  assert.equal(stateWithBadModes.modes.length, 1);
  assert.equal(stateWithBadModes.modes[0].name, '有效');
  assert.equal(stateWithBadModes.activeModeId, null);
  assert.equal(stateWithBadModes.storedVersion, 2);
  assert.equal(stateWithBadModes.skippedModes, 2);
  assert.equal(stateWithBadModes.draftRecovered, false);
  assert.deepEqual(M.parseStoredState({ version: 2, draft: M.defaultPattern(), modes: 'bad' }).modes, []);
});

test('存储隔离与草稿恢复：新键独立于旧键，草稿损坏时优先取当前模式', () => {
  assert.equal(M.STORAGE_KEY, 'paike.metronome.state');
  assert.equal(M.STORAGE_BACKUP_KEY, 'paike.metronome.state.backup');
  assert.equal(M.LEGACY_STORAGE_KEY, 'paike.metronome.v1');
  assert.notEqual(M.STORAGE_KEY, M.LEGACY_STORAGE_KEY);
  const custom = M.defaultPattern();
  custom.bpm = 66;
  custom.loopCount = 7;
  const raw = {
    version: 3,
    savedAt: '2026-12-29T04:00:00.000Z',
    draft: { bpm: 1, segments: 'broken' },
    activeModeId: 'mine',
    modes: [
      { id: 'mine', name: '我的阅读模式', pattern: custom, updatedAt: '2026-12-29T03:00:00.000Z' },
      { id: 'bad', name: '损坏模式', pattern: { ...custom, segments: [] } },
    ],
  };
  const parsed = M.parseStoredState(raw);
  assert.equal(parsed.draftRecovered, true);
  assert.equal(parsed.skippedModes, 1);
  assert.equal(parsed.savedAt, '2026-12-29T04:00:00.000Z');
  assert.equal(parsed.modes.length, 1);
  assert.equal(parsed.modes[0].name, '我的阅读模式');
  assert.equal(parsed.draft.bpm, 66);
  assert.equal(parsed.draft.loopCount, 7);
  assert.equal(parsed.activeModeId, 'mine');

  const noDraft = { ...raw };
  delete noDraft.draft;
  const recovered = M.parseStoredState(noDraft);
  assert.equal(recovered.draftRecovered, true);
  assert.equal(recovered.draft.bpm, 66);
  assert.equal(recovered.modes.length, 1);
});

test('v1 旧状态读取：缺少 loopCount 视为不限，并标记 storedVersion', () => {
  const legacy = M.legacyStarterPattern();
  const v1 = {
    version: 1,
    draft: legacy,
    modes: [{ id: 'old', name: M.LEGACY_STARTER_NAME, pattern: legacy }],
    activeModeId: 'old',
  };
  const parsed = M.parseStoredState(JSON.stringify(v1));
  assert.equal(parsed.storedVersion, 1);
  assert.equal(parsed.draft.loopCount, 0);
  assert.deepEqual(parsed.draft.segments[0].reminders, [6, 8, 12, 14]);
  assert.equal(parsed.modes[0].pattern.loopCount, 0);
});

test('v1 → v2 迁移：未改动的旧示例升级，新增 10 次示例，保留三段结构与当前模式', () => {
  const legacy = M.legacyStarterPattern();
  const oldTwo = M.alternateStarterPattern();
  const parsed = M.parseStoredState({
    version: 1,
    draft: legacy,
    modes: [
      { id: 'old-starter', name: M.LEGACY_STARTER_NAME, pattern: legacy },
      { id: 'old-two', name: '两段循环 · 72 BPM', pattern: oldTwo },
    ],
    activeModeId: 'old-starter',
  });
  const migrated = M.migrateStoredState(parsed);
  assert.equal(migrated.modes.length, 3);
  assert.deepEqual(migrated.modes.map((m) => m.name), [
    '14 组提醒 · 循环 20 次',
    '14 组提醒 · 循环 10 次',
    '两段循环 · 72 BPM',
  ]);
  assert.equal(migrated.modes[0].id, 'old-starter');
  assert.equal(migrated.modes[0].pattern.loopCount, 20);
  assert.deepEqual(migrated.modes[0].pattern.segments, [{ groups: 14, reminders: [1, 7, 9, 12] }]);
  assert.equal(migrated.modes[1].pattern.loopCount, 10);
  assert.equal(migrated.modes[2].id, 'old-two');
  assert.deepEqual(migrated.modes[2].pattern, oldTwo);
  assert.equal(migrated.activeModeId, 'old-starter');
  assert.deepEqual(migrated.draft, migrated.modes[0].pattern);
  assert.deepEqual(parsed.draft.segments[0].reminders, [6, 8, 12, 14], '原对象不能被修改');
});

test('v1 → v2 迁移：自定义模式、草稿、当前模式完整保留', () => {
  const custom = M.defaultPattern();
  custom.bpm = 66;
  custom.loopCount = 7;
  custom.segments = [{ groups: 5, reminders: [2, 5] }];
  const v1Draft = M.clone(custom);
  const v1ModePattern = M.clone(custom);
  delete v1Draft.loopCount;
  delete v1ModePattern.loopCount;
  const parsed = M.parseStoredState({
    version: 1,
    draft: v1Draft,
    modes: [{ id: 'mine', name: '我的慢练', pattern: v1ModePattern }],
    activeModeId: 'mine',
  });
  const migrated = M.migrateStoredState(parsed);
  assert.equal(migrated.activeModeId, 'mine');
  assert.equal(migrated.draft.bpm, 66);
  assert.equal(migrated.draft.loopCount, 0);
  assert.deepEqual(migrated.draft.segments, [{ groups: 5, reminders: [2, 5] }]);
  assert.equal(migrated.modes.length, 3);
  const mine = migrated.modes.find((m) => m.id === 'mine');
  assert.equal(mine.name, '我的慢练');
  assert.equal(mine.pattern.bpm, 66);
  assert.equal(migrated.modes.filter((m) => m.name === '14 组提醒 · 循环 20 次').length, 1);
  assert.equal(migrated.modes.filter((m) => m.name === '14 组提醒 · 循环 10 次').length, 1);
  assert.equal(migrated.draft.loopCount, 0, '有自定义草稿时不应被默认模式覆盖');
});

test('v1 → v2 迁移：同名自定义模式不被覆盖；修改过的旧示例按用户内容保留', () => {
  const renamedCustom = M.defaultPattern();
  renamedCustom.bpm = 77;
  renamedCustom.segments = [{ groups: 4, reminders: [] }];
  const editedLegacy = M.legacyStarterPattern();
  editedLegacy.bpm = 55;
  const parsed = {
    draft: editedLegacy,
    modes: [
      { id: 'custom-same-name', name: '14 组提醒 · 循环 20 次', pattern: renamedCustom },
      { id: 'edited-legacy', name: M.LEGACY_STARTER_NAME, pattern: editedLegacy },
    ],
    activeModeId: 'edited-legacy',
  };
  const migrated = M.migrateStoredState(parsed);
  const sameName = migrated.modes.find((m) => m.id === 'custom-same-name');
  assert.equal(sameName.name, '14 组提醒 · 循环 20 次');
  assert.equal(sameName.pattern.bpm, 77);
  const edited = migrated.modes.find((m) => m.id === 'edited-legacy');
  assert.equal(edited.name, M.LEGACY_STARTER_NAME);
  assert.equal(edited.pattern.bpm, 55);
  assert.equal(migrated.modes.filter((m) => m.id !== 'custom-same-name' && m.name === '14 组提醒 · 循环 20 次').length, 0);
  assert.ok(migrated.modes.some((m) => m.name === '14 组提醒 · 循环 20 次（2）'));
  assert.equal(migrated.modes.filter((m) => m.name === '14 组提醒 · 循环 10 次').length, 1);
  assert.equal(migrated.activeModeId, 'edited-legacy');
  assert.equal(migrated.draft.bpm, 55);
});

test('v2 状态读取：缺少轮提醒字段时默认开启，模式与草稿保留', () => {
  const initial = M.createInitialData('2026-01-01T00:00:00.000Z');
  const v2 = {
    version: 2,
    draft: { ...initial.draft },
    modes: initial.modes.map(function (mode) { return { ...mode, pattern: { ...mode.pattern } }; }),
    activeModeId: initial.activeModeId,
  };
  delete v2.draft.roundAlert;
  delete v2.modes[0].pattern.roundAlert;
  const parsed = M.parseStoredState(v2);
  assert.equal(parsed.storedVersion, 2);
  assert.equal(parsed.modes.length, 3);
  assert.deepEqual(parsed.modes.map(function (m) { return m.name; }), initial.modes.map(function (m) { return m.name; }));
  assert.equal(parsed.draft.roundAlert, true);
  assert.equal(parsed.modes[0].pattern.roundAlert, true);
  assert.deepEqual(parsed.draft.segments, [{ groups: 14, reminders: [1, 7, 9, 12] }]);
});

test('步骤由提醒组划分：范围、全局编号与无名称时的回退', () => {
  const base = M.defaultPattern();
  assert.deepEqual(M.segmentStepRanges(base.segments[0]), [
    { index: 0, start: 1, end: 6 },
    { index: 1, start: 7, end: 8 },
    { index: 2, start: 9, end: 11 },
    { index: 3, start: 12, end: 14 },
  ]);
  assert.deepEqual(M.segmentStepRanges({ groups: 14, reminders: [6, 8, 12, 14] }).map((r) => [r.start, r.end]), [[1, 5], [6, 7], [8, 11], [12, 13], [14, 14]]);
  assert.deepEqual(M.segmentStepRanges({ groups: 5, reminders: [] }).map((r) => [r.start, r.end]), [[1, 5]]);
  assert.deepEqual(M.segmentStepRanges({ groups: 4, reminders: [1, 4] }).map((r) => [r.start, r.end]), [[1, 3], [4, 4]]);
  assert.deepEqual(M.segmentStepRanges({ groups: 1, reminders: [1] }).map((r) => [r.start, r.end]), [[1, 1]]);

  assert.deepEqual(M.getStepInfo(base, 0, 2), {
    segmentIndex: 0,
    localIndex: 0,
    localNumber: 1,
    localCount: 4,
    globalNumber: 1,
    totalCount: 4,
    start: 1,
    end: 6,
    groupCount: 6,
    groupOffset: 2,
    customName: '',
    name: '第 1 步',
  });
  assert.equal(M.getStepInfo(base, 0, 7).globalNumber, 2);
  assert.equal(M.getStepInfo(base, 0, 7).groupOffset, 1);
  assert.equal(M.getStepInfo(base, 0, 9).name, '第 3 步');
  assert.equal(M.getStepInfo(base, 0, 14).globalNumber, 4);
  assert.equal(M.getStepInfo(base, 0, 14).groupOffset, 3);

  const multi = M.alternateStarterPattern();
  assert.equal(M.getStepInfo(multi, 0, 1).totalCount, 6);
  assert.equal(M.getStepInfo(multi, 1, 2).globalNumber, 5);
  assert.equal(M.getStepInfo(multi, 1, 2).localNumber, 2);
  assert.equal(M.getStepInfo(multi, 1, 2).name, '第 5 步');
});

test('步骤名称可选、可自定义：规范化为 24 字，并按步骤起点在结构变化时保留', () => {
  const base = M.defaultPattern();
  assert.equal('stepNames' in M.validatePattern(base), false, '未命名时不写入额外字段');
  let named = M.withStepName(base, 0, 0, '读题干');
  named = M.withStepName(named, 0, 2, '二选一对比并回归原文');
  assert.deepEqual(M.validatePattern(named).stepNames, [['读题干', '', '二选一对比并回归原文', '']]);
  assert.equal(M.structuralSignature(named), M.structuralSignature(base), '步骤名称不应导致节拍重排');
  assert.equal(M.patternsEqual(base, named), false);
  assert.equal(M.getStepInfo(named, 0, 9).name, '二选一对比并回归原文');
  assert.equal(M.getStepInfo(named, 0, 9).customName, '二选一对比并回归原文');

  const weird = M.validatePattern({ ...base, stepNames: [['  a   b  ', 3, 'x'.repeat(30), '']] });
  assert.equal(weird.stepNames[0][0], 'a b');
  assert.equal(weird.stepNames[0][1], '');
  assert.equal(weird.stepNames[0][2], 'x'.repeat(24));
  assert.equal(weird.stepNames[0][3], '');
  assert.equal(Array.from(M.withStepName(base, 0, 0, '字'.repeat(30)).stepNames[0][0]).length, 24);

  const removed = M.withReminderToggled(named, 0, 7);
  assert.deepEqual(removed.stepNames[0], ['读题干', '二选一对比并回归原文', '']);
  assert.deepEqual(M.segmentStepRanges(removed.segments[0]).map((r) => [r.start, r.end]), [[1, 8], [9, 11], [12, 14]]);
  const added = M.withReminderToggled(named, 0, 3);
  assert.deepEqual(added.stepNames[0], ['读题干', '', '', '二选一对比并回归原文', '']);
  assert.deepEqual(M.segmentStepRanges(added.segments[0]).map((r) => [r.start, r.end]), [[1, 2], [3, 6], [7, 8], [9, 11], [12, 14]]);

  const shorter = M.withSegmentGroups(named, 0, 10);
  assert.deepEqual(shorter.stepNames[0], ['读题干', '', '二选一对比并回归原文']);
  const withExtra = M.withAddedSegment(named);
  assert.equal(withExtra.stepNames.length, 2);
  assert.deepEqual(withExtra.stepNames[1], ['']);
  const moved = M.withMovedSegment(withExtra, 1, -1);
  assert.deepEqual(moved.stepNames[0], ['']);
  assert.equal(moved.stepNames[1][0], '读题干');
  const removedSegment = M.withRemovedSegment(moved, 0);
  assert.equal(removedSegment.stepNames.length, 1);
  assert.equal(removedSegment.stepNames[0][0], '读题干');
});

test('导出备份 v3 与导入解析：兼容 v1/v2 备份、单模式与原始模式', () => {
  const initial = M.createInitialData('2026-01-01T00:00:00.000Z');
  const bundle = M.buildExportBundle(initial.modes, '2026-02-02T00:00:00.000Z');
  assert.equal(bundle.format, 'paike.metronome');
  assert.equal(bundle.version, M.EXPORT_VERSION);
  assert.equal(bundle.version, 3);
  assert.equal(bundle.exportedAt, '2026-02-02T00:00:00.000Z');
  assert.equal(bundle.modes.length, 3);
  assert.deepEqual(Object.keys(bundle.modes[0]).sort(), ['name', 'pattern']);
  assert.equal(bundle.modes[0].pattern.loopCount, 20);
  assert.equal(bundle.modes[1].pattern.loopCount, 10);
  assert.equal(bundle.modes[0].pattern.roundAlert, true);
  const imported = M.parseImport(JSON.parse(JSON.stringify(bundle)));
  assert.equal(imported.length, 3);
  assert.equal(imported[2].name, '两段循环 · 72 BPM');
  assert.deepEqual(imported[0].pattern, initial.modes[0].pattern);

  const legacyPattern = M.legacyStarterPattern();
  delete legacyPattern.loopCount;
  const v1Bundle = {
    format: 'paike.metronome',
    version: 1,
    exportedAt: '2025-01-01T00:00:00.000Z',
    modes: [{ name: '旧备份模式', pattern: legacyPattern }],
  };
  const importedV1 = M.parseImport(v1Bundle);
  assert.equal(importedV1.length, 1);
  assert.equal(importedV1[0].name, '旧备份模式');
  assert.equal(importedV1[0].pattern.loopCount, 0);
  assert.equal(importedV1[0].pattern.roundAlert, true);
  assert.deepEqual(importedV1[0].pattern.segments[0].reminders, [6, 8, 12, 14]);

  const v2Pattern = M.defaultPattern();
  delete v2Pattern.roundAlert;
  const v2Bundle = {
    format: 'paike.metronome',
    version: 2,
    exportedAt: '2026-01-01T00:00:00.000Z',
    modes: [{ name: 'v2 旧备份', pattern: v2Pattern }],
  };
  const importedV2 = M.parseImport(v2Bundle);
  assert.equal(importedV2[0].name, 'v2 旧备份');
  assert.equal(importedV2[0].pattern.roundAlert, true);

  const single = M.parseImport({ name: '单个模式', pattern: M.defaultPattern() });
  assert.equal(single[0].name, '单个模式');
  assert.equal(single[0].pattern.loopCount, 20);
  const raw = M.parseImport(M.defaultPattern());
  assert.equal(raw[0].name, '导入的模式');
  assert.equal(raw[0].pattern.loopCount, 20);

  assert.throws(() => M.parseImport('text'), /对象/);
  assert.throws(() => M.parseImport({ format: 'other', modes: [] }), /无法识别/);
  assert.throws(() => M.parseImport({ format: 'paike.metronome', version: 99, modes: [] }), /版本/);
  assert.throws(() => M.parseImport({ format: 'paike.metronome', version: 3, modes: [] }), /没有可导入/);
  assert.throws(() => M.parseImport({
    format: 'paike.metronome',
    version: 3,
    modes: [bundle.modes[0], { name: '坏的', pattern: { ...M.defaultPattern(), bpm: 999 } }],
  }), /第 2 个模式无效：.*BPM/);
  assert.throws(() => M.parseImport({
    format: 'paike.metronome',
    version: 3,
    modes: [{ name: '坏的循环', pattern: { ...M.defaultPattern(), loopCount: 100 } }],
  }), /整轮循环次数/);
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
  pattern.loopCount = 1;
  assert.equal(mode.pattern.bpm, 48);
  assert.equal(mode.pattern.loopCount, 20);
  assert.throws(() => M.makeMode('', M.defaultPattern()), /不能为空/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildXiaohongshuNote, renderReviewPoster, renderReviewSlideCards, summarizeReviewJourney } from '../../src/lib/reviewNote.js';

test('buildXiaohongshuNote generates guide and vibe travelogues from real check-ins without exclamation or banned terms', () => {
  const routebook = {
    city: '杭州',
    title: '西湖南线与茶山两日漫游'
  };
  const stops = [
    { id: 's1', day: 'Day 1', time: '09:30', stay: '90 分钟', name: '柳浪闻莺', area: '西湖南线' },
    { id: 's2', day: 'Day 1', time: '11:30', stay: '90 分钟', name: '南宋御街', area: '上城' },
    { id: 's3', day: 'Day 2', time: '09:00', stay: '90 分钟', name: '法喜寺', area: '天竺山' }
  ];
  const latestByStop = new Map([
    [
      's1',
      {
        stopId: 's1',
        status: 'visited',
        worth: '值得',
        crowd: '清净',
        queue: '0 分钟',
        cost: '免费',
        comment: '早上湖风很舒服！'
      }
    ],
    [
      's2',
      {
        stopId: 's2',
        status: 'skipped',
        worth: '跳过'
      }
    ],
    [
      's3',
      {
        stopId: 's3',
        status: 'visited',
        worth: '值得',
        crowd: '适中',
        queue: '15 分钟',
        cost: '35 元',
        comment: '斋饭味道不错',
        pitfall: '周末公交等车稍久'
      }
    ]
  ]);

  const summary = summarizeReviewJourney(routebook, stops, latestByStop);
  assert.equal(summary.visitedCount, 2);
  assert.equal(summary.isComplete, true);
  assert.equal(summary.totalCostText, '约 35 元');
  assert.deepEqual(summary.skippedNames, ['南宋御街']);
  assert.equal(summary.pitfalls.length, 1);

  const guide = buildXiaohongshuNote(routebook, stops, latestByStop, 'guide');
  assert.equal(guide.fallbackPreview, false);
  assert.match(guide.headline, /杭州 2 天行程｜我去了这 2 个地方/);
  assert.match(guide.fullText, /柳浪闻莺/);
  assert.match(guide.fullText, /不用排队/);
  assert.match(guide.fullText, /周末公交等车稍久/);
  assert.match(guide.fullText, /#杭州旅行/);
  assert.equal(/！|您|核验|校验/.test(guide.fullText), false);

  const vibe = buildXiaohongshuNote(routebook, stops, latestByStop, 'vibe');
  assert.match(vibe.headline, /柳浪闻莺和法喜寺值得去/);
  assert.match(vibe.fullText, /这趟怎么走：柳浪闻莺 → 法喜寺/);
  assert.equal(/！|您|核验|校验/.test(vibe.fullText), false);
});

test('buildXiaohongshuNote provides a clean preview draft before check-ins exist', () => {
  const routebook = { city: '苏州', title: '平江路园林一日游' };
  const stops = [
    { id: '1', day: 'Day 1', time: '09:30', name: '拙政园', cost: '80 元' },
    { id: '2', day: 'Day 1', time: '13:30', name: '平江路', cost: '免费' }
  ];
  for (const style of /** @type {const} */ (['guide', 'vibe'])) {
    const note = buildXiaohongshuNote(routebook, stops, new Map(), style);
    assert.equal(note.fallbackPreview, true);
    assert.match(note.headline, /行程计划/);
    assert.match(note.fullText, /拙政园/);
    assert.match(note.fullText, /#苏州一日游/);
    assert.doesNotMatch(note.fullText, /走完|实测|亲测|80 元|免费|体验很舒服|顺路过来走走/);
  }
});

test('buildXiaohongshuNote uses mid-trip wording when fewer than half of stops are checked in', () => {
  const routebook = { city: '南京', title: '博物院与秦淮两日漫游' };
  const stops = [
    { id: '1', day: 'Day 1', time: '09:30', name: '南京博物院' },
    { id: '2', day: 'Day 1', time: '14:30', name: '鸡鸣寺' },
    { id: '3', day: 'Day 2', time: '15:30', name: '老门东' },
    { id: '4', day: 'Day 2', time: '19:00', name: '夫子庙秦淮风光带' }
  ];
  const latestByStop = new Map([['1', { stopId: '1', status: 'visited', worth: '值得', queue: '10 分钟', cost: '免费' }]]);
  const guide = buildXiaohongshuNote(routebook, stops, latestByStop, 'guide');
  assert.equal(guide.isPartialProgress, true);
  assert.match(guide.headline, /已打卡 1\/4 站/);
  assert.equal(/走完/.test(guide.fullText), false);

  const vibe = buildXiaohongshuNote(routebook, stops, latestByStop, 'vibe');
  assert.equal(vibe.isPartialProgress, true);
  assert.match(vibe.fullText, /还在南京，先写写去过的地方/);
  assert.equal(/刚走完/.test(vibe.fullText), false);
});

test('two visits out of four remain partial and sum recorded decimal prices in cents', () => {
  const stops = ['一', '二', '三', '四'].map((name) => ({ id: name, name, cost: '80 元' }));
  const records = new Map([
    ['一', { status: 'visited', cost: '12.50 元' }],
    ['二', { status: 'visited', cost: '19.9 元' }],
    ['三', { status: 'replaced', cost: '80 元' }]
  ]);
  const summary = summarizeReviewJourney({}, stops, records);
  assert.equal(summary.visitedCount, 2);
  assert.equal(summary.isPartialProgress, true);
  assert.equal(summary.totalCostCents, 3240);
  assert.equal(summary.totalCostText, '约 32.40 元');
  for (const style of /** @type {const} */ (['guide', 'vibe'])) {
    const note = buildXiaohongshuNote({}, stops, records, style);
    assert.match(note.headline, /旅行中｜已打卡 2\/4 站/);
    assert.doesNotMatch(note.headline, /旅行旅行中/);
    assert.doesNotMatch(note.fullText, /走完|1250 元|199 元|80 元/);
  }
  const replaced = [{ ...stops[0], tripStatus: 'replaced' }];
  assert.equal(summarizeReviewJourney({}, replaced, records).totalCostText, '约 12.50 元');
  assert.equal(
    summarizeReviewJourney(
      {},
      stops,
      new Map([
        ['一', { status: 'skipped' }],
        ['二', { status: 'replaced' }]
      ])
    ).fallbackPreview,
    true
  );
});

test('poster and slide captions distinguish private home links, plans and partial records', async (t) => {
  const labels = [];
  const ctx = new Proxy(
    {
      fillText: (label) => labels.push(label),
      measureText: (text) => ({ width: text.length * 10 }),
      createLinearGradient: () => ({ addColorStop() {} })
    },
    { get: (target, key) => target[key] ?? (() => {}) }
  );
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => ({ getContext: () => ctx, toDataURL: () => 'data:image/png,' })
    }
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  const stops = [
    { id: '1', name: '甲馆', cost: '80 元' },
    { id: '2', name: '乙馆' }
  ];
  for (const render of [renderReviewPoster, renderReviewSlideCards]) {
    for (const visited of [false, true]) {
      labels.length = 0;
      const checkins = visited ? new Map([['1', { status: 'visited' }]]) : new Map();
      await render({ city: '上海' }, stops, checkins, { shareUrl: 'https://example.com/', isFallbackHome: true });
      assert.ok(labels.includes('扫码访问可信路书'));
      assert.match(labels.join(' '), visited ? /旅行中 · 已打卡 1\/2 站/ : /行程计划/);
      assert.doesNotMatch(labels.join(' '), /同款|走完|亲测|实测|80 元|实记花费/);
    }
  }
});

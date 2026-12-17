import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildEvidence, guardRoutebookFacts, isSupported } from '../../server/ai/factGuard.mjs';
import { formatUnitCost } from '../../admin/src/costDisplay.js';
import { productCards } from '../../src/lib/seedProducts.js';
import { exactProductForStop, productMatchesStop, productsForPoiDetail, productsForRoutebook } from '../../src/lib/products.js';
import { canonicalTelemetryRouteId } from '../../src/lib/productTelemetry.js';
import { collectRouteConfirmEntries } from '../../src/lib/confirmChecklist.js';
import {
  analyzePreTripReadiness,
  analyzeTransitWindow,
  detectClosedWeekdays,
  extractReservationLeadInfo,
  parseStayMinutesSimple,
  parseStopTimeRange,
  summarizeCostByCategory
} from '../../src/lib/preTripAdvisor.js';
import { calculateExpenseSplit, formatYuan, mergeTravelerRoster, parseExpenseAmount } from '../../src/lib/expenseSplit.js';
import { buildPrintableItineraryHtml, buildQrSvgMarkup, stopNavigationUrl } from '../../src/lib/printItinerary.js';
import { generationEtaText } from '../../src/lib/generationJob.js';
import { parseAdjustIntent } from '../../src/lib/adjustIntents.js';
import { curatedRoutes, getCityPhotos } from '../../src/lib/content.js';

const dataDir = mkdtempSync(join(tmpdir(), 'routebook-polish-'));
process.env.ROUTEBOOK_DATA_DIR = dataDir;
process.env.AI_RUNTIME_FROM_CODEX = 'false';
after(() => rmSync(dataDir, { recursive: true, force: true }));
const { normalizeProductConfig, resolveProductAttribution } = await import('../../server/content/cms.mjs');
const { costPerGeneratedBook, dashboard, generationCostToday, projectDashboardProductAnalytics } = await import('../../server/admin/dashboard.mjs');

test('CMS keeps allowed matching fields and attributes by ID before a unique active title', async () => {
  const [first, second] = normalizeProductConfig({
    products: [
      { title: '同名', id: 'p1', matchScope: 'city', areaKeywords: [null, {}, ...Array(25).fill('长'.repeat(50))], isFreeReservation: false },
      { title: '同名', id: 'p2', matchScope: 'other', isFreeReservation: 'true' }
    ]
  }).products;
  assert.equal(first.areaKeywords.length, 20);
  assert.equal(first.areaKeywords[0].length, 40);
  assert.equal(first.isFreeReservation, false);
  assert.equal(second.matchScope, undefined);
  assert.equal(second.isFreeReservation, undefined);
  writeFileSync(
    join(dataDir, 'product-config.json'),
    JSON.stringify({ products: [first, second, { title: '唯一', id: 'p3' }, { title: '唯一', id: 'p4', status: 'paused' }] })
  );
  assert.equal((await resolveProductAttribution({ productId: 'p2', title: '同名' })).product.id, 'p2');
  assert.equal((await resolveProductAttribution({ productId: 'p1', title: '唯一' })).product.id, 'p1');
  assert.equal((await resolveProductAttribution({ productId: 'stale', title: '唯一' })).product.id, 'p3');
  await assert.rejects(resolveProductAttribution({ title: '同名' }), { code: 'UNKNOWN_PRODUCT' });
  assert.equal((await resolveProductAttribution({ productId: 'seed-old', linkType: 'seed-search' })).seedFallback, true);
});

test('route cards rank POI before area before at most two city links and deduplicate by either ID or URL', () => {
  const stop = { name: '拙政园', area: '姑苏', id: 0, day: 'Day 2' };
  const ticket = { ...productCards[7], priority: 1, areaKeywords: ['姑苏'] };
  const hotel = { ...productCards[10], priority: 100 };
  const more = [1, 2, 3].map((i) => ({ id: `c${i}`, url: `https://example.org/${i}`, city: '苏州', type: '本地玩乐', matchScope: 'city', priority: i + 100 }));
  const products = [
    hotel,
    ...more,
    ticket,
    { ...ticket, priority: 0, url: 'https://example.org/other' },
    { ...hotel, id: 'same-url', url: hotel.url + '/#map', priority: 1 },
    { ...ticket, id: 'invalid', url: 'javascript:void(0)', priority: 120 },
    { ...ticket, id: 'paused', status: 'paused', priority: 120 },
    { ...ticket, id: 'different-city', city: '上海', priority: 120 }
  ];
  assert.equal(exactProductForStop(products, stop, '苏州')?.id, ticket.id);
  assert.equal(productMatchesStop(ticket, { name: '留园', area: '姑苏' }, { allowArea: true }), false);
  assert.equal(productMatchesStop(ticket, '园'), false);
  const route = productsForRoutebook(products, { city: '苏州', stops: [stop] }, 10);
  assert.deepEqual(
    route.map((p) => p.id),
    [ticket.id, hotel.id, 'c3', 'c2']
  );
  assert.deepEqual(
    route.map((p) => p.matchLevel),
    ['route-poi', 'area', 'city-generic', 'city-generic']
  );
  assert.equal(route[0].matchedStopId, 0);
  assert.deepEqual(
    productsForPoiDetail(products, stop, '苏州', 10).map((p) => p.id),
    [ticket.id, hotel.id]
  );
  assert.deepEqual(productsForPoiDetail(products, { name: '留园' }, '苏州'), []);
  assert.equal(canonicalTelemetryRouteId({ publicId: ' r1 ', id: 'r2', title: '标题' }), 'r1');
  assert.equal(canonicalTelemetryRouteId({ id: 'r2' }), 'r2');
  assert.equal(canonicalTelemetryRouteId({ title: '标题' }), '');
});

test('unsupported prices cannot borrow digits, decimal fragments or prices belonging to another stop', () => {
  const supported = (text, guide) => isSupported({ kind: 'price', text }, buildEvidence({ guide }));
  for (const [price, guide] of [
    ['80元', '180元'],
    ['80块', '180块'],
    ['¥80', '¥180'],
    ['¥18', '¥180'],
    ['¥18', '¥18.50'],
    ['¥18', '2¥18'],
    ['5元', '18.5元'],
    ['1.5元', '1x5元']
  ]) {
    assert.equal(supported(price, guide), false, guide);
  }
  assert.ok(supported('80-120元', '门票 80–120 元'));
  assert.ok(supported('¥18.50', '¥18.50'));
  const guard = (guide, cost, importedSources = []) =>
    guardRoutebookFacts(
      {
        stops: [
          { name: 'A馆', cost: '180元' },
          { name: 'B馆', cost, costInfo: { text: cost, free: cost === '免费', known: true, source: 'model' } }
        ]
      },
      { guide, importedSources }
    ).routebook.stops;
  const [a, b] = guard('A馆180元，B馆票价未知', '80元');
  assert.equal(a.cost, '180元');
  assert.equal(b.cost, '价格待确认');
  assert.equal(guard('A馆180元', '180元')[1].cost, '价格待确认');
  assert.equal(guard('A馆180元 B馆票价未知', '180元')[1].cost, '价格待确认');
  assert.equal(guard('B馆很好逛', '180元', [{ text: 'A馆180元' }])[1].cost, '价格待确认');
  const free = guard('A馆免费，B馆很好逛', '免费')[1];
  assert.equal(free.cost, '价格待确认');
  assert.equal(free.costInfo.free, false);
  assert.equal(free.costInfo.basis, 'model');
  assert.equal(guard('A馆180元。B馆免费', '免费')[1].costInfo.basis, 'guide');
  assert.equal(guard('A馆180元；门票80元', '80元')[1].cost, '80元');
  for (const cost of ['免费', '180元']) {
    const { routebook } = guardRoutebookFacts({ stops: [{ name: 'B馆', cost }] }, { guide: `A馆${cost}，B馆很好逛` });
    assert.equal(routebook.stops[0].cost, '价格待确认');
  }
});

test('pending and contested facts stay in the checklist including the public reported flag', () => {
  const stop = { id: 0, name: '甲馆', cost: '价格待确认', verify: '开放时间待确认' };
  for (const flag of [{ status: 'reported' }, { status: 'disputed' }, { status: 'pending' }, { reported: true }]) {
    const entries = collectRouteConfirmEntries({ stops: [stop] }, { claimsForStop: () => [null, { field: 'price', ...flag }, { field: 'hours', ...flag }] });
    assert.deepEqual(
      entries.filter((e) => e.item.kind !== 'position').map((e) => e.item.kind),
      ['price', 'hours']
    );
    assert.ok(entries.every((e) => e.stopId === 0));
  }
});

test('transit uses start and explicit end times, or hours plus minutes for an open-ended stay', () => {
  for (const separator of ['-', '–', '~']) assert.deepEqual(parseStopTimeRange(`09:05${separator}10:30`), { startMin: 545, endMin: 630 });
  assert.deepEqual(parseStopTimeRange('09:05'), { startMin: 545, endMin: null });
  assert.deepEqual(['1小时30分', '1.5小时', '2h15m', '90分钟'].map(parseStayMinutesSimple), [90, 90, 135, 90]);
  const transit = analyzeTransitWindow(
    [
      { name: '首馆', time: '09:05-10:30' },
      { name: '末馆', time: '16:30-17:50', stay: '10分钟' }
    ],
    ['Day 1'],
    { arrivalTime: '09:00', departureTime: '18:30' }
  );
  assert.match(transit.arrivalConflict, /首馆/);
  assert.match(transit.departureConflict, /17:50/);
  assert.match(analyzeTransitWindow([{ name: '末馆', time: '16:30', stay: '1小时30分' }], [], { departureTime: '18:30' }).departureConflict, /18:00/);
});

test('reservation window follows each stop date and hours coverage excludes disputed and assumed information', () => {
  const book = {
    travelDate: '2026-12-20',
    days: ['Day 1', 'Day 2'],
    stops: [
      { id: 1, day: 'Day 1', name: '公园', verify: '全天开放' },
      { id: 2, day: 'Day 2', name: '甲博物馆', verify: '提前 1 天预约，开放时间待确认' },
      { id: 3, day: 'Day 2', name: '乙馆', verifiedPrice: { costInfo: { known: true } } },
      { id: 4, day: 'Day 2', name: '丙馆' },
      { id: 5, day: 'Day 2', name: '丁馆', openHours: { alwaysOpen: true } }
    ]
  };
  const claimsForStop = (stop) =>
    ({
      2: [{ field: 'hours', status: 'reported', value: '全年无休' }],
      3: [{ field: 'hours', status: 'disputed', value: '周一闭馆' }],
      4: [
        { field: 'hours', status: 'filled', value: '9:00-17:00' },
        { field: 'price', status: 'filled', value: '免费' }
      ],
      5: [{ field: 'price', method: 'ops-verified', value: '免费' }]
    })[stop.id] || [];
  const check = (day) => analyzePreTripReadiness(book, { clock: new Date(2026, 11, day), claimsForStop });
  const report = check(18);
  assert.equal(report.unknownHoursCount, 2);
  assert.equal(report.checkedFactStopCount, 3);
  assert.equal(report.closureConflicts.length, 1);
  assert.equal(report.closureConflicts[0].isRuleDefault, true);
  assert.equal(report.closureConflicts[0].reason, '按常规规则周一可能闭馆（节假日以官方公告为准）');
  assert.deepEqual(detectClosedWeekdays({ name: '甲馆' }, [{ reported: true, value: '周一闭馆' }]).weekdays, []);
  assert.deepEqual(extractReservationLeadInfo(book.stops[1]), { hint: '建议提前 1 天预约', leadDays: 1 });
  assert.equal(report.reservationPlans[0].hint, '距该站还有 3 天 · 建议提前 1 天预约');
  assert.match(check(20).reservationPlans[0].hint, /距该站还有 1 天 · 已进入参考预约窗口/);
  assert.match(check(21).reservationPlans[0].hint, /今天游览/);
});

test('cost categories exclude pending AI prices and infer only simple attraction tickets', () => {
  const editorial = { provenance: { origin: 'editorial' } };
  const stops = [
    { name: '鸡鸣寺', cost: '10 元', ...editorial },
    { name: '某景区', cost: '100 元', costInfo: { source: 'model', amount: 100, text: '100 元' } }
  ];
  assert.equal(summarizeCostByCategory(stops).text, '门票 约 10 元');
  const mixed = summarizeCostByCategory([
    { name: '某寺', cost: '门票 10 元 + 午餐 20 元', ...editorial },
    { name: '街心公园', cost: '10 元', ...editorial }
  ]);
  assert.equal(mixed.categories[0].unit, 'other');
  assert.equal(mixed.categories[0].count, 2);
  const curated = curatedRoutes.find((r) => r.id === 'nanjing-museum-qinhuai');
  assert.equal(curated.stops.find((s) => s.name === '鸡鸣寺').cost, '门票 10 元');
  const tea = curatedRoutes.find((r) => r.id === 'hangzhou-westlake-tea');
  assert.ok(!getCityPhotos('杭州').some((p) => p.image === tea.image));
});

test('friend-side ledgers use the supplied roster, with exact rounding down to the last cent', () => {
  assert.deepEqual(['12.0 元', '12.50 元', '0 元', '0.00元'].map(parseExpenseAmount), [12, 12.5, 0, 0]);
  assert.equal(formatYuan(1250), '12.50');
  assert.equal(formatYuan(8500), '85');
  const travelers = ['发起人', '朋友'];
  assert.deepEqual(mergeTravelerRoster(travelers), ['我', ...travelers]);
  assert.deepEqual(mergeTravelerRoster(travelers, [], { includeDefaultSelf: false }), travelers);
  const result = calculateExpenseSplit({ travelers, includeDefaultSelf: false, extraExpenses: [{ amount: 120, paidBy: '发起人' }] });
  assert.deepEqual(result.travelers, travelers);
  assert.deepEqual(
    result.balances.map((b) => b.shareYuan),
    ['60', '60']
  );
  const three = calculateExpenseSplit({ travelers: ['我', '甲', '乙'], extraExpenses: [{ amount: 100 }] });
  assert.equal(
    three.balances.reduce((sum, b) => sum + Math.round(Number(b.shareYuan) * 100), 0),
    10000
  );
});

test('long print links shorten a marker or show a clean prompt while keeping the full itinerary text', () => {
  const name = '上海'.repeat(20) + '展览中心';
  for (const stop of [{ name }, { name, geoConfidence: 92, lat: 31.2, lng: 121.4 }]) {
    const svg = buildQrSvgMarkup(stopNavigationUrl(stop, '上海'));
    assert.match(svg, /<svg/);
    assert.match(svg, stop.lat ? /高德导航二维码/ : /地址较长，请在高德搜站名/);
    const html = buildPrintableItineraryHtml({ city: '上海', stops: [stop] });
    assert.ok(html.includes(name));
    assert.doesNotMatch(html, /null<\/div>/);
  }
  assert.match(buildQrSvgMarkup('x'.repeat(400)), /地址较长/);
});

test('ETA accepts a pending job mode and shift defaults only to the active day', () => {
  assert.equal(generationEtaText(null, 0, 'fast').typical, '大约 20–45 秒');
  assert.equal(generationEtaText({ mode: 'deep' }, 0, 'fast').typical, '大约 2–3 分钟');
  const ctx = { activeDay: 'Day 1', days: ['Day 1', 'Day 2'] };
  assert.equal(parseAdjustIntent('晚点出发', ctx).params.day, 'Day 1');
  assert.equal(parseAdjustIntent('第二天早点出发', ctx).params.day, 'Day 2');
  for (const text of ['每天晚点出发', '全部早点出发']) assert.equal(parseAdjustIntent(text, ctx).params.day, undefined);
});

test('dashboard splits currency totals and per-book means and counts only non-duplicate successes', async () => {
  const now = Date.parse('2026-12-18T02:00:00Z');
  const base = { kind: 'generate-routebook', status: 'ok', createdAt: new Date(now - 1000).toISOString() };
  const usd = { ...base, costEstimate: { status: 'estimated', amount: 0.004, currency: 'USD' } };
  const cny = { ...base, observability: { costEstimate: { status: 'estimated', amount: 2, currency: 'CNY' } } };
  const rows = [
    usd,
    cny,
    base,
    { ...usd, createdAt: '2026-12-17T15:59:00Z', costEstimate: { status: 'estimated', amount: 0.006 } },
    { ...usd, deduplicated: true },
    { ...usd, status: 'error' },
    { ...usd, kind: 'admin-test-run' },
    { ...usd, kind: 'patch-routebook' },
    { ...usd, createdAt: '2026-12-10T00:00:00Z' },
    { ...usd, createdAt: '2026-12-19T00:00:00Z' }
  ];
  const today = generationCostToday([usd, cny, base, { ...usd, kind: 'admin-test-run' }], now);
  assert.equal(today.generationUsd, 0.004);
  assert.equal(today.testRunUsd, 0.004);
  assert.equal(today.unknownCostCount, 1);
  assert.equal(today.mixedCurrency, true);
  assert.deepEqual(today.byModel, { unknown: 0.008 });
  assert.deepEqual(today.byCurrency, { USD: 0.008, CNY: 2 });
  const week = costPerGeneratedBook(rows, now);
  assert.deepEqual(week, {
    totalOk: 4,
    pricedCount: 3,
    unpricedCount: 1,
    byCurrency: { USD: { total: 0.01, average: 0.005, count: 2 }, CNY: { total: 2, average: 2, count: 1 } },
    includesEnrichment: false
  });
  assert.deepEqual(costPerGeneratedBook([], now), { totalOk: 0, pricedCount: 0, unpricedCount: 0, byCurrency: {}, includesEnrichment: false });
  assert.equal(formatUnitCost(null), '—');
  assert.equal(formatUnitCost(0.0042), '$0.0042');
  assert.equal(formatUnitCost(0.00001), '< $0.001');
  assert.equal(formatUnitCost(2, 'CNY'), '¥2.00');
  writeFileSync(join(dataDir, 'ai-logs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const actual = await dashboard(now);
  assert.deepEqual(actual.cost.perBookWeek, week);
  assert.equal(actual.cost.perBookToday.totalOk, 3);
  assert.equal(actual.productAnalyticsError, false);
  assert.equal(actual.productAnalytics.totalExposures, 0);
});

test('dashboard projects aggregates only and never turns failed data reads into zero activity', async (t) => {
  const analytics = projectDashboardProductAnalytics({
    totalExposures: 2,
    totalClicks: 1,
    overallCtr: 50,
    ctrByProduct: [{ key: 'p1', clickCount: 1, profileId: 'hidden' }],
    byProfile: [{}],
    recentClicks: [{}],
    rawRecentClicks: [{}]
  });
  assert.equal(analytics.totalClicks, 1);
  assert.equal(analytics.ctrByProduct[0].clickCount, 1);
  assert.ok(!('profileId' in analytics.ctrByProduct[0]));
  for (const key of ['byProfile', 'recentClicks', 'rawRecentClicks']) assert.ok(!(key in analytics));
  const { enrichStore } = await import('../../server/enrich/store.mjs');
  t.mock.method(enrichStore(), 'getSpend', async () => {
    throw new Error('unavailable');
  });
  for (const file of ['funnel-events.jsonl', 'clicks.jsonl']) mkdirSync(join(dataDir, file));
  const result = await dashboard();
  assert.equal(result.journeyFunnelError, true);
  assert.equal(result.journeyFunnel, null);
  assert.equal(result.productAnalyticsError, true);
  assert.equal(result.productAnalytics, null);
  assert.equal(result.enrichSpendError, true);
  assert.equal(result.cost.enrichUsd, null);
  assert.equal(result.cost.totalUsd, null);
});

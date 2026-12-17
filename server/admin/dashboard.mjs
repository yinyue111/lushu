// Admin overview. Keep individual product events and identities out of this response.
import { AI_LOG_PATH, FUNNEL_LOG_PATH } from '../config/index.mjs';
import { buildJourneyBehavior } from '../analytics/funnelEvents.mjs';
import { buildProductAnalytics } from '../analytics/dashboard.mjs';
import { currentSnapshot, getConfig } from '../config/runtime.mjs';
import { readMatchingJsonLines } from '../storage/jsonl.mjs';
import { enrichStore } from '../enrich/store.mjs';
import { getSavedRoutebook } from '../storage/records.mjs';
import { stopKeyOf } from '../enrich/engine.mjs';
import { costCapState } from './costCap.mjs';
import { registrationState } from '../ops/systemInfo.mjs';
import { proxyMisconfigMonitor } from '../ops/proxyMisconfig.mjs';

const DAY = 86400000;
const TZ_OFFSET_MS = 8 * 3600000; // "today" = Asia/Shanghai calendar day (UTC+8), same as the team's day
export const startOfTodayMs = (now = Date.now()) => Math.floor((now + TZ_OFFSET_MS) / DAY) * DAY - TZ_OFFSET_MS;

const rowModel = (row) => row?.model ?? row?.observability?.model ?? row?.provider?.model ?? '';
const rowCurrency = (row) =>
  String(row?.costEstimate?.currency || row?.observability?.costEstimate?.currency || 'USD')
    .trim()
    .toUpperCase();
const rowCost = (row) => {
  const c = row?.costEstimate ?? row?.observability?.costEstimate;
  return c?.status === 'estimated' && Number.isFinite(c.amount) ? c.amount : null;
};

/** 1) Generation success rate: ok / (ok + error), cancelled + dedup + admin test-runs excluded; by mode, today + 7 days. */
export function successRate(rows, now = Date.now()) {
  const today = startOfTodayMs(now);
  const week = now - 7 * DAY;
  const buckets = {};
  for (const row of rows) {
    if (row.kind !== 'generate-routebook' || row.status === 'cancelled' || row.deduplicated === true) continue;
    if (row.status !== 'ok' && row.status !== 'error') continue;
    const at = Date.parse(row.createdAt ?? '');
    if (!(at >= week)) continue;
    for (const period of at >= today ? ['today', 'week'] : ['week']) {
      for (const mode of ['all', row.mode === 'deep' ? 'deep' : 'fast']) {
        const b = (buckets[`${period}.${mode}`] ??= { ok: 0, total: 0 });
        b.total += 1;
        if (row.status === 'ok') b.ok += 1;
      }
    }
  }
  const pick = (k) => ({ ok: buckets[k]?.ok ?? 0, total: buckets[k]?.total ?? 0, rate: buckets[k]?.total ? buckets[k].ok / buckets[k].total : null });
  return {
    today: { all: pick('today.all'), fast: pick('today.fast'), deep: pick('today.deep') },
    week: { all: pick('week.all'), fast: pick('week.fast'), deep: pick('week.deep') }
  };
}

/**
 * 2) 待确认 ratio, per stop: among stops of routebooks created in the last 7 days whose enrichment FINISHED (job done),
 * a stop counts as 待确认 when any of its looked-up fields did not end up filled. Stops that were never looked up
 * (restaurants, no wanted field) are not in the denominator.
 */
export async function pendingRatio(now = Date.now(), store = enrichStore()) {
  const jobs = (await store.listJobs({ since: now - 7 * DAY })).filter((j) => j.status === 'done');
  let stops = 0;
  let pending = 0;
  for (const job of jobs) {
    const result = await store.getResult(job.routebookId);
    const routebook = await getSavedRoutebook(job.routebookId).catch(() => null);
    if (!result || !routebook) continue;
    const keys = new Set((routebook.stops ?? []).map((s, i) => stopKeyOf(s, i)));
    const byStop = new Map();
    for (const c of result.claims ?? []) {
      if (!keys.has(c.stopKey)) continue;
      const entry = byStop.get(c.stopKey) ?? { any: false, unfilled: false };
      entry.any = true;
      if (c.status !== 'filled') entry.unfilled = true;
      byStop.set(c.stopKey, entry);
    }
    for (const entry of byStop.values()) {
      stops += 1;
      if (entry.unfilled) pending += 1;
    }
  }
  return { routebooks: jobs.length, stops, pending, ratio: stops ? pending / stops : null };
}

/** 3) Today's cost vs limit: generation (incl. admin test-runs, shown separately) + enrichment. Unknown costs counted, not guessed. */
export function generationCostToday(rows, now = Date.now()) {
  const today = startOfTodayMs(now);
  const totals = new Map();
  const out = { generationUsd: 0, testRunUsd: 0, unknownCostCount: 0, byModel: {} };
  for (const row of rows) {
    if (!['generate-routebook', 'patch-routebook', 'admin-test-run'].includes(row.kind)) continue;
    const at = Date.parse(row.createdAt ?? '');
    if (!(at >= today && at <= now)) continue;
    const cost = rowCost(row);
    if (cost == null) {
      // Every model call without a price is counted (successful or failed alike: both are billed by token).
      if (row.status !== 'cancelled' && row.deduplicated !== true) out.unknownCostCount += 1;
      continue;
    }
    const currency = rowCurrency(row);
    totals.set(currency, (totals.get(currency) ?? 0) + cost);
    if (currency !== 'USD') continue;
    if (row.kind === 'admin-test-run') out.testRunUsd += cost;
    else out.generationUsd += cost;
    const model = rowModel(row) || 'unknown';
    out.byModel[model] = (out.byModel[model] ?? 0) + cost;
  }
  return { ...out, byCurrency: Object.fromEntries(totals), mixedCurrency: totals.size > 1 };
}

export function costPerGeneratedBook(rows, now = Date.now(), since = now - 7 * DAY) {
  const buckets = new Map();
  let totalOk = 0;
  let pricedCount = 0;
  for (const row of rows) {
    if (row?.kind !== 'generate-routebook' || row.status !== 'ok' || row.deduplicated === true) continue;
    const at = Date.parse(row.createdAt ?? '');
    if (!(at >= since && at <= now)) continue;
    totalOk++;
    const amount = rowCost(row);
    if (amount == null) continue;
    pricedCount++;
    const currency = rowCurrency(row);
    const bucket = buckets.get(currency) ?? { total: 0, count: 0 };
    bucket.total += amount;
    bucket.count++;
    buckets.set(currency, bucket);
  }
  const byCurrency = Object.fromEntries([...buckets].map(([currency, bucket]) => [currency, { ...bucket, average: bucket.total / bucket.count }]));
  return { totalOk, pricedCount, unpricedCount: totalOk - pricedCount, byCurrency, includesEnrichment: false };
}

export function projectDashboardProductAnalytics(raw) {
  if (!raw) return null;
  return {
    totalExposures: raw.totalExposures,
    rawExposureCount: raw.rawExposureCount,
    unattributedExposureCount: raw.unattributedExposureCount,
    totalClicks: raw.totalClicks,
    rawClickCount: raw.rawClickCount,
    duplicateClickCount: raw.duplicateClickCount,
    unattributedClickCount: raw.unattributedClickCount,
    overallCtr: raw.overallCtr,
    ctrByProduct: (raw.ctrByProduct ?? []).map(({ key, label, exposureCount, clickCount, ctr }) => ({ key, label, exposureCount, clickCount, ctr })),
    sampleScope: raw.sampleScope,
    metricDefinition: raw.metricDefinition
  };
}

export async function dashboard(now = Date.now()) {
  const [rows, funnelRows, productAnalytics, enrichSpend] = await Promise.all([
    readMatchingJsonLines(AI_LOG_PATH, (row) => Date.parse(row?.createdAt ?? '') >= now - 7 * DAY, 200000, 200000),
    readMatchingJsonLines(FUNNEL_LOG_PATH, (row) => Date.parse(row?.createdAt ?? '') >= now - 7 * DAY, 100000, 100000).catch(() => null),
    buildProductAnalytics(500)
      .then(projectDashboardProductAnalytics)
      .catch(() => null),
    enrichStore()
      .getSpend(now)
      .catch(() => null)
  ]);
  const gen = generationCostToday(rows, now);
  const limit = getConfig('cost.dailyLimitUsd');
  const enrichUsd = enrichSpend == null ? null : Number(enrichSpend.usd || 0);
  const total = enrichUsd == null ? null : gen.generationUsd + gen.testRunUsd + enrichUsd;
  return {
    generatedAt: new Date(now).toISOString(),
    warnings: dashboardWarnings(),
    proxyMisconfig: proxyMisconfigMonitor().state(),
    successRate: successRate(rows, now),
    pendingRatio: await pendingRatio(now),
    journeyFunnel: funnelRows == null ? null : buildJourneyBehavior(funnelRows, { sinceMs: now - 7 * DAY }),
    journeyFunnelError: funnelRows == null,
    productAnalytics,
    productAnalyticsError: productAnalytics == null,
    enrichSpendError: enrichSpend == null,
    cost: {
      ...gen,
      perBookWeek: costPerGeneratedBook(rows, now),
      perBookToday: costPerGeneratedBook(rows, now, startOfTodayMs(now)),
      enrichUsd,
      enrichDay: enrichSpend?.day ?? null,
      enrichBudgetUsd: getConfig('enrich.dailyBudgetUsd'),
      totalUsd: total,
      // Ops estimate: 「估算 $X」 or 「估算 $X，另有 N 次没有单价」 (not invoice reconciliation).
      lowerBound: gen.unknownCostCount > 0,
      dailyLimitUsd: limit || null,
      ratio: limit && total != null ? total / limit : null,
      cap: total == null ? null : costCapState({ knownUsd: total, unknownCostCount: gen.unknownCostCount })
    }
  };
}

/** Things an operator should see first on the overview. */
export function dashboardWarnings(snapshot = currentSnapshot(), env = process.env, proxy = proxyMisconfigMonitor().state()) {
  const warnings = [];
  if (proxy?.shared?.tripped) {
    warnings.push({
      key: 'proxy-shared-address',
      tone: 'error',
      lastSeenAt: proxy.shared.lastSeenAt,
      processLocal: true,
      text: '疑似所有用户被识别成同一个地址，可能共用限流额度，请联系 SRE。',
      detail: `近 ${Math.round(proxy.windowMs / 60000)} 分钟 ${proxy.shared.samples} 个经代理的请求里，${proxy.shared.gatewayHits} 个（${Math.round(proxy.shared.ratio * 100)}%）的来源被识别为网关 ${proxy.shared.gateway}（阈值 ${Math.round(proxy.shared.threshold * 100)}%、至少 ${proxy.shared.minSample} 个，仅本进程计数）。常见原因：容器 Caddy 的流量经 docker-proxy（IPv6、回环、iptables:false）。见 docs/deploy.md「运行时检测」。`
    });
  }
  if (proxy?.tripped) {
    warnings.push({
      key: 'proxy-misconfig',
      tone: 'error',
      lastSeenAt: proxy.lastSeenAt,
      processLocal: true,
      text: '代理配置疑似有误，所有用户可能共用限流额度，请联系 SRE。',
      detail: `近 ${Math.round(proxy.windowMs / 60000)} 分钟有 ${proxy.count} 个请求带 X-Forwarded-For/Proto，但来自不在 TRUSTED_PROXY_CIDRS 里的地址 ${proxy.lastPeer || 'unknown'}（阈值 ${proxy.threshold}，仅本进程计数）。见 docs/deploy.md「Caddy 两种部署方式」。`
    });
  }
  const { mode, explicitlySet } = registrationState(snapshot, env);
  if (mode === 'open') {
    warnings.push({
      key: 'registration-open',
      tone: 'error',
      text: explicitlySet
        ? '注册当前对所有人开放：任何人都能注册并消耗模型额度。'
        : '注册当前对所有人开放，这是没有设置时的默认值（REGISTRATION_MODE 未设，后台也没改过）。确认这是有意的；否则到「配置 → 注册」改成邀请制或关闭。'
    });
  }
  return warnings;
}

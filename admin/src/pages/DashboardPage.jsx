import { adminGet } from '../api';
import { COST_ESTIMATE_BIAS_HINT, formatCostHeadline, formatCostUnknownNote, formatUnitCost } from '../costDisplay.js';
import { Button, Card, Notice, Page, formatTime, percent, usd, useLoad } from '../ui';

const JOURNEY_LABELS = [
  ['time_window_set', '调整到达或返程时间'],
  ['ai_adjust_apply', '重排或 AI 微调'],
  ['companion_submit', '提交同行反馈'],
  ['trip_start', '打开行中模式'],
  ['checkin_submit', '提交行中打卡'],
  ['expense_add', '记录 AA 账单'],
  ['review_export', '导出游记长图/卡片'],
  ['itinerary_print', '导出打印单/日历']
];

function OverviewCard({ title, scope, children }) {
  return (
    <Card title={title} className={`relative min-w-0 ${scope.length > 5 ? '[&>h2]:pr-32' : '[&>h2]:pr-16'}`}>
      <span className="absolute right-4 top-4 rounded-full bg-canvas px-2 py-1 text-xs font-medium text-ink-2">{scope}</span>
      {children}
    </Card>
  );
}

function ProductMetrics({ analytics }) {
  const metrics = [
    ['可归因曝光', analytics.totalExposures],
    ['去重归因点击', analytics.totalClicks],
    ['严格匹配 CTR', analytics.overallCtr == null ? '—' : `${analytics.overallCtr}%`],
    ['未归因点击', analytics.unattributedClickCount],
    ['原始点击 / 重复', analytics.rawClickCount, `重复 ${analytics.duplicateClickCount ?? 0} 次未计入 CTR`]
  ];
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {metrics.map(([label, value, note]) => (
          <div key={label} className="rounded bg-canvas p-3 last:col-span-2 lg:last:col-span-1">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">
              {value ?? '—'}
              {note && <span className="mt-1 block text-xs font-normal text-muted">{note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-sm text-muted">同一次曝光最多计一次归因点击（不等于独立用户）；当前统计至同程商品跳转，后续订单与净收入需接入订单归因后核算。</p>
      {analytics.ctrByProduct?.length ? (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm" aria-label="商品转化明细">
            <thead>
              <tr className="border-b border-line text-xs text-muted">
                <th className="py-1.5 pr-3 font-semibold">商品</th>
                <th className="py-1.5 pr-3 font-semibold">曝光</th>
                <th className="py-1.5 pr-3 font-semibold">去重点击</th>
                <th className="py-1.5 font-semibold">CTR</th>
              </tr>
            </thead>
            <tbody>
              {analytics.ctrByProduct.slice(0, 8).map((row, idx) => (
                <tr key={row.key || `${row.label}-${idx}`} className="border-b border-line/60 last:border-0">
                  <td className="py-1.5 pr-3 font-medium text-ink">{row.label || row.key}</td>
                  <td className="py-1.5 pr-3">{row.exposureCount ?? 0}</td>
                  <td className="py-1.5 pr-3">{row.clickCount ?? 0}</td>
                  <td className="py-1.5">{row.ctr != null && Number.isFinite(Number(row.ctr)) ? `${Number(row.ctr)}%` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-3 rounded border border-dashed border-line p-3 text-sm text-muted">
          暂无可归因的商品曝光。有曝光后就会显示商品明细，按去重归因点击数从高到低排列。
        </p>
      )}
    </>
  );
}

function BookCosts({ week }) {
  const entries = Object.entries(week?.byCurrency ?? {});
  return (
    <div className="mt-3 border-t border-line pt-3 text-sm">
      <h3 className="font-semibold">近 7 天单本生成估算成本（不含联网核对）</h3>
      {entries.length ? (
        entries.map(([currency, { average, count }]) => (
          <p key={currency} className="mt-1 tabular-nums">
            <strong>{formatUnitCost(average, currency)}/本</strong>
            {entries.length > 1 ? `（${currency} 计价 ${count} 本）` : `（已计价 ${count}/${week.totalOk} 本）`}
          </p>
        ))
      ) : (
        <p className="mt-1">—</p>
      )}
      {entries.length > 1 && (
        <p className="mt-1 text-xs text-muted">
          按币种分别计算，已计价 {week.pricedCount}/{week.totalOk} 本。
        </p>
      )}
      {week?.unpricedCount > 0 && <p className="mt-1 text-xs text-warn-ink">另有 {week.unpricedCount} 本未计价，未纳入均值。</p>}
    </div>
  );
}

export default function DashboardPage() {
  const { data, error, loading, reload } = useLoad(() => adminGet('/dashboard'));
  const d = data;
  return (
    <Page
      title="概览"
      description="查看商品导流、路书生成质量和成本。"
      actions={
        <Button onClick={reload} disabled={loading}>
          刷新
        </Button>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      {(d?.warnings ?? []).map((w) => (
        <Notice key={w.key} tone={w.tone}>
          <strong>注意：</strong>
          {w.text}
          {(w.lastSeenAt || w.processLocal) && (
            <span className="mt-1 block text-xs">
              {w.lastSeenAt && `最近一次出现：${formatTime(w.lastSeenAt, { hhmm: true })}`}
              {w.lastSeenAt && w.processLocal && ' · '}
              {w.processLocal && '仅当前进程统计，重启后清零'}
            </span>
          )}
          {w.detail && <span className="mt-1 block text-xs opacity-80">{w.detail}</span>}
          {(w.key === 'open-registration' || /注册当前对所有人开放/.test(String(w.text || ''))) && (
            <a href="/admin/config" className="mt-1 block text-sm font-semibold text-sky-ink underline">
              去设置注册方式或日上限 →
            </a>
          )}
        </Notice>
      ))}
      {d && (
        <OverviewCard title="商品导流归因（曝光 → 去重点击 → 匹配 CTR）" scope="累计留存数据">
          {d.productAnalyticsError || !d.productAnalytics ? (
            <Notice tone="warn">商品统计暂时未加载，请稍后点右上角「刷新」重试。</Notice>
          ) : (
            <ProductMetrics analytics={d.productAnalytics} />
          )}
        </OverviewCard>
      )}
      {d?.successRate && (
        <div className="grid gap-4 md:grid-cols-3">
          <OverviewCard title="生成成功率（今天）" scope="今天">
            <p className="text-3xl font-semibold">{percent(d.successRate.today.all.rate)}</p>
            <p className="mt-1 text-sm text-muted">
              {d.successRate.today.all.ok}/{d.successRate.today.all.total} 次 · 轻快 {percent(d.successRate.today.fast.rate)} · 细品{' '}
              {percent(d.successRate.today.deep.rate)}
            </p>
            <p className="mt-1 text-sm text-muted">近 7 天 {percent(d.successRate.week.all.rate)}（不含取消、去重和后台试跑）</p>
          </OverviewCard>
          <OverviewCard title="待确认占比（近 7 天）" scope="近 7 天">
            <p className="text-3xl font-semibold">{percent(d.pendingRatio.ratio)}</p>
            <p className="mt-1 text-sm text-muted">
              {d.pendingRatio.pending}/{d.pendingRatio.stops} 个站点 · {d.pendingRatio.routebooks} 本已核对完的路书
            </p>
          </OverviewCard>
          <OverviewCard title="今日花费（美元）" scope="今天">
            <p className="text-3xl font-semibold">{formatCostHeadline(d.cost)}</p>
            {formatCostUnknownNote(d.cost) ? <p className="mt-1 text-xs text-muted">{formatCostUnknownNote(d.cost)}</p> : null}
            {d.enrichSpendError && <Notice tone="warn">联网核对花费暂未加载，请稍后刷新重试。</Notice>}
            {(d.cost.mixedCurrency || Object.keys(d.cost.byCurrency ?? {}).some((currency) => currency !== 'USD')) && (
              <p className="mt-1 text-xs text-warn-ink">今日含非美元费用，美元合计未计入其他币种。</p>
            )}
            <p className="mt-1 text-xs text-muted">{COST_ESTIMATE_BIAS_HINT}</p>
            <p className="mt-1 text-sm text-muted">
              生成 {usd(d.cost.generationUsd)} · 试跑 {usd(d.cost.testRunUsd)} · 联网核对 {usd(d.cost.enrichUsd)}
            </p>
            <p className="mt-1 text-sm text-muted">
              {d.cost.dailyLimitUsd ? `日上限：${usd(d.cost.dailyLimitUsd)}${d.cost.ratio == null ? '' : `（已用 ${percent(d.cost.ratio)}）`}` : '日上限：未设'}
            </p>
            <BookCosts week={d.cost.perBookWeek} />
          </OverviewCard>
        </div>
      )}
      {(d?.journeyFunnel || d?.journeyFunnelError) && (
        <OverviewCard title="核心动作触达（行前 → 行中 → 行后）" scope="近 7 天 · 独立触达">
          <p className="mb-3 text-sm text-muted">各项为近 7 天独立动作触达人数与次数，非严格顺序转化漏斗。</p>
          {d.journeyFunnelError ? (
            <Notice tone="warn">动作触达统计暂时未加载，请稍后刷新重试。</Notice>
          ) : (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {JOURNEY_LABELS.map(([key, label]) => {
                const item = d.journeyFunnel[key] || { people: 0, count: 0 };
                return (
                  <div key={key} className="rounded bg-canvas p-2.5">
                    <dt className="text-xs text-muted">{label}</dt>
                    <dd className="mt-0.5 text-lg font-semibold">
                      {item.count} 次 <span className="text-xs font-normal text-muted">（{item.people} 人）</span>
                    </dd>
                  </div>
                );
              })}
            </dl>
          )}
        </OverviewCard>
      )}
      {d?.generatedAt && <p className="text-xs text-muted">统计于 {formatTime(d.generatedAt)}</p>}
    </Page>
  );
}

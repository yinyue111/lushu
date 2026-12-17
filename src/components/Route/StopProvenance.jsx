import { BadgeCheck, NotebookPen, Link2, PenLine, Sparkles, CircleHelp, CheckCircle2 } from 'lucide-react';
import { STOP_ORIGINS, coordinateVerificationLevel, normalizeStopOrigin } from '../../lib/trustSignals';
import { Chip } from '../ui/chip';
import { cn } from '../ui/cn';
import { isUsableClaim } from './routebookModel';

const ORIGIN_UI = {
  'user-guide': { icon: NotebookPen, tone: 'ok' },
  'imported-source': { icon: Link2, tone: 'sky' },
  editorial: { icon: BadgeCheck, tone: 'ok' },
  'user-added': { icon: PenLine, tone: 'neutral' },
  model: { icon: Sparkles, tone: 'warn' },
  unknown: { icon: CircleHelp, tone: 'neutral' }
};

/**
 * Where this stop came from (code-derived, see src/lib/trustSignals.js). The
 * chip text carries the meaning; colour is only a secondary cue.
 * @param {{ stop: any, size?: 'sm' | 'md', className?: string }} props
 */
export function StopProvenanceChips({ stop, size = 'sm', className }) {
  const origin = normalizeStopOrigin(stop?.provenance?.origin);
  const { icon: Icon, tone } = ORIGIN_UI[origin];
  const reviewed = stop?.provenance?.reviewedPoi === true;
  return (
    <>
      <Chip size={size} tone={/** @type {any} */ (tone)} className={className} title={STOP_ORIGINS[origin].detail}>
        <Icon aria-hidden="true" /> {STOP_ORIGINS[origin].label}
      </Chip>
      {reviewed && (
        <Chip size={size} tone="ok" className={className} title="名称和平台已核对的地点对得上">
          <BadgeCheck aria-hidden="true" /> 地点已核对
        </Chip>
      )}
    </>
  );
}

/**
 * Full provenance explanation for the POI detail sheet.
 * @param {{ stop: any, enrichedClaims?: any[] }} props
 */
export function StopProvenanceDetail({ stop, enrichedClaims = [] }) {
  const origin = normalizeStopOrigin(stop?.provenance?.origin);
  const coordinate = coordinateVerificationLevel(stop);
  const facts = Math.max(0, Number(stop?.provenance?.verifiedFactCount) || 0);
  const validEnriched = enrichedClaims.filter(isUsableClaim);
  const factCount = Math.max(facts, validEnriched.length);
  const reported = enrichedClaims.some((c) => c?.reported || c?.status === 'reported');
  const matched = String(stop?.provenance?.matchedText ?? '');
  const rows = [
    ['来源', `${STOP_ORIGINS[origin].label}${matched && origin !== 'model' ? `（匹配到“${matched}”）` : ''}。${STOP_ORIGINS[origin].detail}`],
    ['平台地点', stop?.provenance?.reviewedPoi ? '地点已对上。' : '暂未匹配到平台已核对的地点。'],
    [
      '坐标',
      coordinate === 'verified' ? '位置来自平台核对或地图精确定位。' : coordinate === 'approximate' ? '位置是估的，还没用地图精确定位。' : '没有可用坐标。'
    ],
    ['已核对事实', factCount ? `${factCount} 条有来源的近期核对记录。` : '票价与开放时间暂无带来源的近期核对记录，出发前请留意确认。']
  ];
  return (
    <section aria-labelledby="stop-provenance-title" className="mt-4 rounded-tile bg-canvas p-4">
      <h3 id="stop-provenance-title" className="text-copy font-extrabold">
        这一站的依据
      </h3>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <StopProvenanceChips stop={stop} />
      </div>
      <dl className="mt-3 grid gap-1.5 text-sm">
        {rows.map(([term, detail]) => (
          <div key={term} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
            <dt className="font-semibold text-muted">{term}</dt>
            <dd className="m-0 text-ink-2">{detail}</dd>
          </div>
        ))}
      </dl>
      {reported && <p className="mt-2 text-meta font-semibold text-warn-ink">有 1 条以上信息已反馈有误，待重新确认。</p>}
    </section>
  );
}

const DOT = { ok: 'bg-success', warn: 'bg-warn', info: 'bg-info', neutral: 'bg-line-strong' };

/**
 * One calm line that carries a stop's trust + provenance (polish pass): text holds the
 * meaning, a small dot is a secondary cue. Details stay in the 「这一站的依据」 sheet.
 * @param {{ stop: any, trust: { tone: string, verified?: boolean, label?: string }, verifiedCount?: number, approximate?: boolean, className?: string }} props
 */
export function StopTrustLine({ stop, trust, verifiedCount = 0, approximate = false, className }) {
  const origin = normalizeStopOrigin(stop?.provenance?.origin);
  const placeOk = stop?.provenance?.reviewedPoi === true && !approximate;
  const coordOk = !placeOk && !approximate && coordinateVerificationLevel(stop) === 'verified';
  const rawItems = [
    trust.tone === 'verified'
      ? { tone: 'ok', text: verifiedCount ? `${verifiedCount} 人到达核对` : trust.label }
      : trust.tone === 'trial'
        ? { tone: 'warn', text: '未实地确认' }
        : null, // 内测期大多是 0：没人打卡就不占一格，评分区已有统一说明。
    placeOk
      ? { tone: 'ok', text: '地点已核对', title: '名称和平台已核对的地点对得上' }
      : coordOk
        ? { tone: 'ok', text: '定位已核对', title: '地图坐标已精确定位，具体出入口出发前再看一眼' }
        : { tone: 'warn', text: '位置待确认', title: approximate ? '位置还没精确定位' : '还没和平台地点核对上' },
    origin !== 'unknown'
      ? {
          tone: origin === 'model' ? 'warn' : origin === 'user-guide' || origin === 'imported-source' || origin === 'editorial' ? 'ok' : 'neutral',
          text: STOP_ORIGINS[origin].label,
          title: STOP_ORIGINS[origin].detail
        }
      : null
  ].filter(Boolean);
  const seenTexts = new Set();
  const items = rawItems.filter((item) => {
    if (!item?.text || seenTexts.has(item.text)) return false;
    seenTexts.add(item.text);
    return true;
  });
  return (
    <p className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-meta font-semibold text-muted', className)}>
      {items.map((item) => (
        <span key={item.text} className="inline-flex items-center gap-1.5" title={item.title}>
          {/* V-U25: shape, not only colour — ✓ for checked, ? for still-to-confirm. */}
          {item.tone === 'ok' ? (
            <CheckCircle2 className="size-3 shrink-0 text-success" aria-hidden="true" />
          ) : item.tone === 'warn' ? (
            <CircleHelp className="size-3 shrink-0 text-warn" aria-hidden="true" />
          ) : (
            <i className={cn('size-1.5 shrink-0 rounded-full', DOT[item.tone])} aria-hidden="true" />
          )}
          {item.text}
        </span>
      ))}
    </p>
  );
}

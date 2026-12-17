import { CircleCheckBig, PenLine, ShieldCheck, ThumbsUp } from 'lucide-react';
import { formatVerifiedDate } from '../../lib/trust';
import { cn } from '../ui/cn';
import { trustedCities } from '../../lib/content';

export const UNVERIFIED_CITY_NOTE = '这座城市暂无核实资料，地点本身也可能不准。';
export const isUnverifiedCity = (city) => Boolean(city) && !trustedCities.includes(String(city));

/** Trust summary: verified routes get four tiles; trial routes get one calm strip (quieter cognitive load). */
export default function RouteStats({ routebook, trust, trustState }) {
  const feedback = routebook.feedbackSummary ?? {};
  const trial = trustState.tone === 'trial';
  const samples = trust.sampleCount;
  const aiWeight = Math.round((routebook.trustMeta?.aiWeight ?? 1) * 100);
  const feedbackWeight = Math.round((routebook.trustMeta?.feedbackWeight ?? 0) * 100);
  const corrections = Number(feedback.correctionCount) || 0;
  const countsVisits = routebook.trustMeta?.sampleCount == null && feedback.validArrivalCount != null;
  const checkins = countsVisits ? `到场打卡 ${samples} 次` : `已有 ${samples} 人到场打卡`;
  const latest = formatVerifiedDate(trust.latestVerifiedAt);

  if (trial || trustState.tone !== 'verified') {
    return (
      <section aria-label="路线可信度" className="mt-6 lg:mt-7">
        <details className="group rounded-card border border-line bg-canvas/80 px-3.5 py-1 text-meta leading-snug text-ink-2 sm:px-4">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-sm font-bold text-ink [&::-webkit-details-marker]:hidden">
            <span>{trial ? 'AI 草稿 · 出发前请确认' : '暂无评分 · 满 3 人到场打卡后显示'}</span>
            <span className="shrink-0 text-meta font-semibold text-muted group-open:hidden">展开说明</span>
            <span className="hidden shrink-0 text-meta font-semibold text-muted group-open:inline">收起</span>
          </summary>
          <div className="pb-2.5 text-meta leading-relaxed text-ink-2">
            <p>
              {trial
                ? '地点、营业时间和路线还需确认。出发前请再看一眼标黄的地方。'
                : `${samples ? checkins : '还没有人到场打卡'}。收到 ${corrections} 条纠错反馈。`}
            </p>
          </div>
        </details>
        {isUnverifiedCity(routebook.city) && (
          <p className="mt-2 rounded-tile bg-lemon-soft px-3 py-2 text-meta font-bold text-lemon-ink" data-testid="unverified-city">
            {UNVERIFIED_CITY_NOTE}
          </p>
        )}
      </section>
    );
  }

  return (
    <div tabIndex={0} className="grid grid-cols-2 gap-2.5 sm:grid-cols-[1.25fr_1fr_1fr_1fr] sm:gap-3" aria-label="路线可信度" role="region">
      <Tile className="border-primary/15 bg-primary-soft/60 text-primary-strong" icon={ShieldCheck}>
        <span className="num block text-display-sm leading-tight sm:text-display">
          {trust.score}
          <small className="ml-0.5 text-copy">/100</small>
        </span>
        <span className="text-sm font-semibold">可信分</span>
        <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-white" aria-hidden="true">
          <i className="block h-full bg-[#f6b2a6]" style={{ width: `${aiWeight}%` }} />
          <i className="block h-full bg-primary" style={{ width: `${feedbackWeight}%` }} />
        </div>
        <small className="mt-1 block text-meta text-muted">
          资料核对 {aiWeight}% + 真实打卡 {feedbackWeight}%
        </small>
      </Tile>
      <Tile className="text-success-ink" icon={CircleCheckBig}>
        <span className="num block text-display-sm leading-tight sm:text-display">
          {samples}
          {countsVisits && <small className="text-copy"> 次</small>}
        </span>
        <span className="text-sm font-semibold">{countsVisits ? '到场打卡' : '人到场打卡'}</span>
        <small className="mt-0.5 block text-meta text-muted">{trust.latestVerifiedAt ? `最近 ${latest}` : '最近打卡时间待确认'}</small>
      </Tile>
      <Tile className="text-info-ink" icon={ThumbsUp}>
        {samples ? (
          <span className="num block text-display-sm leading-tight sm:text-display">{`${Math.round(Number(feedback.pitfallRate) || 0)}%`}</span>
        ) : (
          <Empty />
        )}
        <span className="text-sm font-semibold">踩坑率</span>
        <small className="mt-0.5 block text-meta text-muted">{samples ? `${Number(feedback.pitfallCount) || 0} 次踩坑反馈` : '有人走过后显示'}</small>
      </Tile>
      <Tile className="text-warn-ink" icon={PenLine}>
        <span className="num block text-display-sm leading-tight sm:text-display">
          <span className="sr-only">收到 </span>
          {corrections}
        </span>
        <span className="text-sm font-semibold">条纠错反馈</span>
        <small className="mt-0.5 block text-meta text-muted">发现不对可以纠错</small>
      </Tile>
    </div>
  );
}

/** @param {Record<string, any>} props */
function Tile({ className, icon: Icon, children }) {
  return (
    <div className={cn('relative min-w-0 overflow-hidden rounded-tile border border-line bg-white px-3.5 py-3 sm:px-4 sm:py-3.5', className)}>
      <Icon className="absolute top-3 right-3 size-5 opacity-70" aria-hidden="true" />
      {children}
    </div>
  );
}

function Empty() {
  return <span className="block pt-1.5 pb-1 text-title-xs leading-tight font-extrabold text-muted sm:pt-2.5 sm:pb-1.5">暂无</span>;
}

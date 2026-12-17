import { routeEvidenceScore } from '../../lib/trustSignals';
import { getRouteTrustBadgeState } from '../../lib/trust';

/**
 * "可信分怎么算" with the actual numbers behind this route's evidence score.
 * Native <details> keeps it keyboard/screen-reader accessible without JS state.
 * @param {{ routebook: any }} props
 */
export default function TrustExplanation({ routebook }) {
  const computed = routeEvidenceScore(routebook?.stops ?? []);
  const breakdown = routebook?.trustMeta?.evidenceBreakdown ?? computed.breakdown;
  const { score: verifiedScore } = getRouteTrustBadgeState(routebook);
  const origins = breakdown?.origins ?? {};
  const parts = [
    ['来自你的攻略', origins['user-guide']],
    ['来自导入的攻略', origins['imported-source']],
    ['编辑推荐', origins.editorial],
    ['手动添加', origins['user-added']],
    ['AI 补充', origins.model],
    ['来源未记录', origins.unknown]
  ].filter(([, count]) => Number(count) > 0);
  return (
    <details className="mt-8 rounded-tile bg-canvas p-4 text-meta leading-relaxed text-muted">
      <summary className="cursor-pointer font-bold text-ink-2">可信分怎么算{verifiedScore != null ? `（当前 ${verifiedScore} 分）` : ''}</summary>
      <p className="mt-2">
        每站的资料分由三部分组成。地点来源和核对情况最多 40 分，位置准确度最多 40 分，有出处且仍有效的信息最多 20 分。整条路线取各站平均分。满 3
        人到场打卡后才显示可信分，打卡反馈最多占 75%。AI 自评分不计入。
      </p>
      {breakdown?.stopCount > 0 && (
        <ul className="mt-2 grid gap-1 pl-4">
          <li>站点来源：{parts.map(([label, count]) => `${label} ${count} 站`).join('，') || '—'}</li>
          <li>
            地点已核对 {breakdown.reviewedPoiCount}/{breakdown.stopCount} 站，定位已核对 {breakdown.verifiedCoordinateCount}/{breakdown.stopCount} 站
          </li>
          <li>{breakdown.verifiedFactStopCount} 站有已核对且仍有效的信息</li>
        </ul>
      )}
      <p className="mt-2">AI 提示会单独标出，供你参考。</p>
    </details>
  );
}

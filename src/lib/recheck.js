// Plain-Chinese summary of POST /api/routebooks/:id/recheck.
import { isNetworkFailure, NETWORK_ERROR_TEXT } from './networkCopy.js';

/**
 * @param {{ geocoded?: string[], unresolved?: string[], geocodingConfigured?: boolean, routingConfigured?: boolean, routing?: { verifiedLegs?: number, expectedLegs?: number } } | null} result
 * @param {(Error & { status?: number, code?: string, retryAfterSeconds?: number }) | null} [error]
 */
export function recheckSummaryText(result, error = null) {
  if (error) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') return '核对太频繁了，请等 1 分钟再试。';
    if (error.code === 'ROUTEBOOK_RECHECK_DRAFT_ONLY') return '这条路书已申请公开或已经公开，暂时不能自行重新核对路线。';
    if (isNetworkFailure(error)) return NETWORK_ERROR_TEXT;
    return '这次没查完路线，原来的路书还在。请稍后再试。';
  }
  const geocoded = result?.geocoded ?? [];
  const unresolved = result?.unresolved ?? [];
  const parts = [];
  if (geocoded.length) parts.push(`已重新定位 ${geocoded.length} 个站点（${geocoded.slice(0, 3).join('、')}${geocoded.length > 3 ? ' 等' : ''}）`);
  if (unresolved.length) {
    parts.push(
      result?.geocodingConfigured === false
        ? `还有 ${unresolved.length} 站的位置待确认`
        : `没找到${unresolved.slice(0, 3).join('、')}${unresolved.length > 3 ? '等地点' : ''}的准确位置，请在地图上核对`
    );
  }
  const routing = result?.routing;
  if (routing?.expectedLegs && result?.routingConfigured === false) parts.push('目前只能按直线距离估算，出发前请再看看导航');
  else if (routing?.expectedLegs) parts.push(`${routing.verifiedLegs ?? 0}/${routing.expectedLegs} 段路线已查过`);
  return parts.length ? `${parts.join('；')}。` : '核对完成，没有需要重新定位的站点。';
}

// Pure routebook helpers used by the route page (editing, metrics, trust state).
// Extracted verbatim from the former monolithic RouteView.jsx.
import { cityCenters, isValidCoordinate } from '../../lib/coordinates';
import { clickStorageKey, safeWriteJsonStorage } from '../../lib/storage';
import { getProfile } from '../../lib/profile';
import { isExternalSearchEntry, isTicketProduct, isTongchengProduct } from '../../lib/products';
import { PUBLIC_TRUST_SAMPLE_THRESHOLD, formatVerifiedDate, getRouteTrustBadgeState, getRouteTrustPresentation } from '../../lib/trust';
import { coordinateVerificationLevel, routeEvidenceScore } from '../../lib/trustSignals';
import { sumStopCosts } from '../../lib/cost';

export {
  adoptNewerServerVersionScalars,
  currentRoutebookVersion,
  hasRoutebookContentDifference,
  hasUnsyncedLocalEdits,
  routebookRefreshConflictKey,
  routebookRefreshDecision,
  routebookRemoteAdvanced,
  selectLatestLocalRoutebook
} from '../../lib/routebookRefresh';

// 变体保存成功后只合并服务端派生字段，保留本地 stops/days/validations/metrics，
// 防止服务端返回的旧 stops 覆盖用户本地未保存的删除/拖拽/替换编辑。
export function mergeServerDerivedRoutebookFields(base, serverRoutebook) {
  if (!serverRoutebook) return base;
  const merged = { ...base };
  const derivedFields = [
    'variants',
    'activeVariantId',
    'version',
    'currentVersion',
    'parentVersion',
    'schemaVersion',
    'revision',
    'trustScore',
    'trustMeta',
    'feedbackSummary',
    'sourceSummary',
    'copyCount',
    'editToken',
    'updatedAt',
    'changeReason',
    'actorType'
  ];
  for (const field of derivedFields) {
    if (serverRoutebook[field] !== undefined) merged[field] = serverRoutebook[field];
  }
  return merged;
}

// 把服务端返回的 click 行（含 id/createdAt/productTitle）回写本地存储，
// 使“我的页”本地/服务端点击去重键能对上；profileId 保持本地口径以便按用户过滤。
export function mergeServerClickIntoLocal(localPayload, serverClick, profileId) {
  const merged = { ...localPayload, ...serverClick, profileId: localPayload?.profileId ?? profileId };
  const rest = safeReadClicks().filter(
    (row) => row?.id !== serverClick?.id && !(row?.clickedAt === localPayload?.clickedAt && row?.productId === localPayload?.productId)
  );
  safeWriteJsonStorage(clickStorageKey(profileId), [merged, ...rest].slice(0, 100));
}

export function isUsableClaim(c) {
  return c && !c.reported && c.status !== 'reported' && c.status !== 'disputed' && c.status !== 'pending';
}

export function productCategoryKind(item) {
  const type = String(item?.type || '');
  if (/船票|游船|画舫/.test(type)) return 'boat';
  if (/酒店|住宿/.test(type)) return 'hotel';
  if (/玩乐|度假/.test(type)) return 'play';
  if (isTicketProduct(item) || item?.isFreeReservation) return 'ticket';
  return 'other';
}

const TONGCHENG_LABELS = {
  ticket: ['同程门票', '去同程看门票'],
  boat: ['同程船票', '去同程看船票'],
  hotel: ['同程酒店', '去同程看酒店'],
  play: ['同程玩乐', '去同程逛玩乐'],
  other: ['同程旅行', '去同程查看']
};

function isSearchLink(item) {
  return isExternalSearchEntry(item) || item.matchLevel === 'generic' || item.linkKind === 'search';
}

export function productLinkLabel(item) {
  if (isSearchLink(item)) return item.provider ? `${item.provider}搜索` : '去搜索';
  if (isTongchengProduct(item)) return TONGCHENG_LABELS[productCategoryKind(item)][0];
  return item.provider || '预订入口';
}

export function productCtaLabel(item, reservationLabel = '去同程看预约') {
  if (!item.url) return '暂无链接';
  if (isSearchLink(item)) return '去搜一搜';
  if (isTongchengProduct(item)) return item.isFreeReservation ? reservationLabel : TONGCHENG_LABELS[productCategoryKind(item)][1];
  return '查看详情';
}

export function predictionAverage(summary) {
  const value = summary?.averagePredictionScore ?? summary?.averagePrediction ?? summary?.averageTrust;
  return value !== null && value !== '' && Number.isFinite(Number(value)) ? Math.round(Number(value)) : '待计算';
}

export function sourceEvidencePrediction(item) {
  const value = item?.predictionScore ?? item?.trustScore;
  return value !== null && value !== '' && Number.isFinite(Number(value)) ? Math.round(Number(value)) : '待计算';
}

export function safeReadClicks() {
  try {
    const profile = getProfile();
    const rows = JSON.parse(localStorage.getItem(clickStorageKey(profile.id)) ?? '[]');
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export function shareTrustText(routebook) {
  const trust = getRouteTrustBadgeState(routebook);
  if (trust.verified) return `可信分 ${trust.score} · 来自到场打卡和资料核对`;
  return trust.tone === 'trial' ? trust.text : '暂无评分';
}

export function buildTrustMetrics(routebook) {
  const trust = getRouteTrustPresentation(routebook);
  const feedback = routebook.feedbackSummary ?? {};
  const unit = routebook.trustMeta?.sampleCount == null && feedback.validArrivalCount != null ? '次' : '人';
  return [
    { label: '到场打卡', value: trust.sampleCount ? `${trust.sampleCount} ${unit}` : '待核对' },
    { label: '完成率', value: trust.sampleCount ? `${Math.round(Number(feedback.completionRate) || 0)}%` : '待核对' },
    { label: '踩坑反馈', value: trust.sampleCount ? `${Math.round(Number(feedback.pitfallRate) || 0)}%` : '待核对' },
    { label: '最近核对', value: formatVerifiedDate(trust.latestVerifiedAt) }
  ];
}

export function buildRouteTrustState(trust, isTrustedCity) {
  if (!isTrustedCity) {
    return {
      tone: 'trial',
      badgeClass: 'badge-orange',
      label: 'AI 草稿 · 地点、营业时间和导航都未实地确认',
      shortLabel: 'AI 草稿',
      value: '待人工复核',
      note: '这座城市还没开放可信评分，先不打分。'
    };
  }
  if (trust.verified) {
    return {
      tone: 'verified',
      badgeClass: 'badge-green',
      label: trust.label,
      shortLabel: '真实打卡核对',
      value: trust.scoreText,
      note: `${trust.sampleCount} 人到场打卡`
    };
  }
  return {
    tone: 'prediction',
    badgeClass: 'badge-blue',
    label: trust.label,
    shortLabel: '资料核对',
    value: '待核对',
    note: `暂无评分 · 满 ${PUBLIC_TRUST_SAMPLE_THRESHOLD} 人到场打卡后显示`
  };
}

export function canEditRoutebook(routebook, profileId) {
  if (!routebook || !profileId) return false;
  const owned = routebook.profileId === profileId || routebook.creator?.id === profileId;
  const isDraft = (routebook.publishStatus || 'draft') === 'draft';
  const isUnsavedGeneratedDraft = Boolean(routebook.provider?.generatedAt) && !routebook.editToken;
  return owned && isDraft && (Boolean(routebook.editToken) || routebook.ownerAccessVerified === true || isUnsavedGeneratedDraft);
}

export function createDraftStop(routebook, activeDay) {
  const center = cityCenters[routebook.city] ?? { lat: 35.8617, lng: 104.1954 };
  return {
    id: makeStopId(),
    day: activeDay || routebook.days?.[0] || 'Day 1',
    time: '14:00',
    name: '',
    area: '',
    stay: '60 分钟',
    cost: '待估算',
    verify: '新增站点，需真实打卡核对',
    risk: '需复核营业时间和交通',
    provenance: { origin: 'user-added', name: '' },
    lat: center.lat,
    lng: center.lng,
    geoConfidence: 45,
    coordinateSystem: 'WGS84',
    coordinateSource: 'user-edit',
    coordinatePrecision: 'approximate',
    coordinateRadiusMeters: 1500,
    navigationDisabled: true
  };
}

export function coordinatesChanged(previous, next) {
  if (!previous) return true;
  return Number(previous.lat) !== Number(next?.lat) || Number(previous.lng) !== Number(next?.lng);
}

export function makeStopId() {
  if (globalThis.crypto?.randomUUID) return `stop-${globalThis.crypto.randomUUID()}`;
  return `stop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function stableStopId(value) {
  const text = String(value ?? '').trim();
  return text || makeStopId();
}

export function stopKey(value) {
  return String(value ?? '').trim();
}

function allAdjacentLegsVerified(stops, routeLegs = []) {
  if (!Array.isArray(stops) || stops.length < 2) return true;
  const verifiedPairs = new Set(
    (Array.isArray(routeLegs) ? routeLegs : [])
      .filter((leg) => leg?.status === 'verified')
      .map((leg) => `${String(leg.fromStopId)}\u0000${String(leg.toStopId)}`)
  );
  let sameDayPairs = 0;
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    if ((a?.day || 'Day 1') !== (b?.day || 'Day 1')) continue;
    sameDayPairs += 1;
    if (!verifiedPairs.has(`${String(a.id)}\u0000${String(b.id)}`)) return false;
  }
  return sameDayPairs > 0;
}

export function buildEditedMetrics(stops, existingMetrics = [], routeLegs = []) {
  const evidence = routeEvidenceScore(stops);
  const lowGeo = stops.filter((stop) => coordinateVerificationLevel(stop) !== 'verified').length;
  const budget = sumStopCosts(stops);
  const legsIntact = allAdjacentLegsVerified(stops, routeLegs);
  const totalMeters = legsIntact ? (routeLegs ?? []).reduce((sum, leg) => sum + (Number(leg?.distanceMeters) || 0), 0) : 0;
  const totalSeconds = legsIntact ? (routeLegs ?? []).reduce((sum, leg) => sum + (Number(leg?.durationSeconds) || 0), 0) : 0;
  const budgetText = !budget.knownCount
    ? '待补充'
    : `约 ${budget.min === budget.max ? budget.min : `${budget.min}–${budget.max}`} 元${budget.unknownCount ? `（另有 ${budget.unknownCount} 处待补充）` : ''}`;
  const calculated = [
    { label: '路线已查', value: legsIntact ? '全部已核对' : '改动的路段还没重新查' },
    { label: '道路距离', value: legsIntact && totalMeters > 0 ? `约 ${(totalMeters / 1000).toFixed(1)} km` : '路线还没查' },
    { label: '道路耗时', value: legsIntact && totalSeconds > 0 ? `约 ${Math.max(1, Math.round(totalSeconds / 60))} 分钟` : '路线还没查' },
    { label: '资料核对分', value: evidence.score == null ? '—' : `${evidence.score}` },
    { label: '定位待复核', value: lowGeo ? `${lowGeo} 处` : '0 处' },
    { label: '预算估算', value: budgetText }
  ];
  return [...calculated, ...(existingMetrics ?? []).filter((item) => !calculated.some((next) => next.label === item.label))].slice(0, 6);
}

export function buildEditedValidations(stops, existingValidations = [], reason = '编辑', routeLegs = []) {
  const dayCounts = stops.reduce((acc, stop) => {
    const day = stop.day || 'Day 1';
    acc[day] = (acc[day] ?? 0) + 1;
    return acc;
  }, {});
  const dense = Object.entries(dayCounts).find(([, count]) => count > 6);
  const lowGeo = stops.filter((stop) => Number(stop.geoConfidence ?? 0) < 60).length;
  const longestLeg = longestRouteLeg(stops);
  const legsIntact = allAdjacentLegsVerified(stops, routeLegs);
  const calculated = [
    { id: 'client-edit-route', label: `${reason || '编辑'}后动线`, state: '已更新', detail: '已重新计算站点顺序、天数分组和地图连线。' },
    {
      id: 'client-edit-density',
      label: '节奏密度',
      state: dense ? '偏紧' : legsIntact ? '适中' : '路线还没查',
      detail: dense
        ? `${dense[0]} 有 ${dense[1]} 站，建议继续删减或拆天。`
        : legsIntact
          ? '各天站点密度与已测算的站间车程衔接正常。'
          : '站点密度正常；改动路段的车程待重新核对。'
    },
    {
      id: 'client-edit-geo',
      label: '定位复核',
      state: lowGeo ? '需复核' : '通过',
      detail: lowGeo ? `${lowGeo} 个站点坐标置信度偏低。` : '当前站点坐标可用于地图展示。'
    },
    {
      id: 'client-edit-leg',
      label: '转场距离',
      state: legsIntact ? '已查路线' : '路线还没查',
      detail: legsIntact
        ? '相邻同日站点的真实交通距离与耗时均已保留。'
        : longestLeg
          ? `最长相邻直线约 ${(longestLeg / 1000).toFixed(1)} km，不代表真实道路距离或耗时。`
          : '站点距离信息不足，建议补充坐标。'
    },
    ...(legsIntact
      ? []
      : [
          {
            id: 'client-edit-ai-stale',
            label: '核对状态',
            state: '需复核',
            detail: '路线改过了，之前的核对只作参考；分享前建议重新保存，并按实际日期复核开放时间。'
          }
        ])
  ];
  const staleIds = new Set(['hours', 'walk', 'budget', 'crowd', 'edit-routing', 'edit-tempo', 'edit-detour']);
  return [...calculated, ...(existingValidations ?? []).filter((item) => !calculated.some((next) => next.id === item.id) && !staleIds.has(item.id))].slice(
    0,
    8
  );
}

export function longestRouteLeg(stops) {
  let longest = 0;
  for (let index = 0; index < stops.length - 1; index += 1) {
    const current = stops[index];
    const next = stops[index + 1];
    if (current.day !== next.day) continue;
    const distance = distanceMeters(current, next);
    if (distance > longest) longest = distance;
  }
  return longest;
}

export function distanceMeters(a, b) {
  const lat1 = Number(a?.lat);
  const lng1 = Number(a?.lng);
  const lat2 = Number(b?.lat);
  const lng2 = Number(b?.lng);
  if (!isValidCoordinate(lat1, lng1) || !isValidCoordinate(lat2, lng2)) return 0;
  const toRad = (value) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Local (pre-save) evidence score; the server recomputes it from the catalog on save. */
export function calculateLocalTrustScore(stops) {
  return routeEvidenceScore(stops).score ?? 0;
}

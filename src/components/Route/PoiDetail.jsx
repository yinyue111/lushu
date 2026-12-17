import { costDisplay } from '../../lib/cost';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Clock, Wallet, Users, AlertTriangle, ShieldCheck, ExternalLink, Ticket, Flag, FileSearch } from 'lucide-react';
import { createPoiCorrection, getPoiKnowledge } from '../../lib/api';
import { canonicalTelemetryRouteId, recordProductClick, recordProductExposure } from '../../lib/productTelemetry';
import { useVisibleOnce } from '../../lib/useVisibleOnce';
import { getProfile } from '../../lib/profile';
import { isTongchengProduct, productsForPoiDetail, useProductCards } from '../../lib/products';
import { isNetworkFailure, NETWORK_ERROR_TEXT } from '../../lib/networkCopy.js';
import { clickStorageKey, safeWriteJsonStorage } from '../../lib/storage';
import { amapNameSearchUrl, coordinateReviewLabel, isNavigableCoordinate } from '../../lib/coordinates';
import { trustedCities } from '../../lib/content';
import { PUBLIC_TRUST_SAMPLE_THRESHOLD, evaluatePoiTrustSample } from '../../lib/trust';
import { coordinateVerificationLevel } from '../../lib/trustSignals';
import { Sheet } from '../ui/sheet';
import { StopProvenanceDetail } from './StopProvenance';
import { ProductCardButton } from './RoutePreflight';
import { Button } from '../ui/button';
import { Field, inputClass } from '../ui/field';
import { cn } from '../ui/cn';
import { buildPoiRealFeedback } from './poiFeedbackModel';
import { formatStayText } from '../../lib/routeMeta.js';

/** @param {Record<string, any>} props */
export default function PoiDetail({ stop, routebook, onClose, products = undefined, focusProducts = false, enrichedClaims = [] }) {
  const profile = useMemo(() => getProfile(), []);
  const [showCorrection, setShowCorrection] = useState(false);
  const correctionFormRef = useRef(/** @type {HTMLFormElement | null} */ (null));
  const [correction, setCorrection] = useState({ field: '开放时间', suggestedValue: '', reason: '' });
  const [message, setMessage] = useState('');
  const [knowledge, setKnowledge] = useState([]);
  const productCards = useProductCards(products);
  const didFocusProducts = useRef(false);
  // Wait for the sheet portal and its focus guard, even when products arrive after opening.
  const productsRef = useCallback(
    (node) => {
      if (!node || !focusProducts || didFocusProducts.current) return;
      const frame = window.requestAnimationFrame(() => {
        if (!node.isConnected || didFocusProducts.current) return;
        didFocusProducts.current = true;
        node.focus({ preventScroll: true });
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return () => window.cancelAnimationFrame(frame);
    },
    [focusProducts]
  );
  const stopName = stop?.name ?? '';
  const stopArea = stop?.area ?? '';
  const lat = Number(stop?.lat);
  const lng = Number(stop?.lng);
  const canNavigate = isNavigableCoordinate(stop);
  const coordLevel = coordinateVerificationLevel(stop);
  const positionLabel = !canNavigate ? coordinateReviewLabel(stop) : stopArea || (coordLevel === 'verified' ? '已对准具体位置' : '大致位置可导航');
  const positionHint = !canNavigate ? '只知道大概范围，建议在地图按店名搜' : coordLevel === 'verified' ? '可直接打开地图导航' : '打开地图后请留意核对门牌';

  const routeCity = routebook?.city;
  const poiTrustState = buildPoiTrustState(stop, routeCity);
  const realFeedback = useMemo(() => buildPoiRealFeedback(stop), [stop]);
  const PoiTrustIcon = poiTrustState.tone === 'trial' ? AlertTriangle : ShieldCheck;
  const relatedProducts = useMemo(() => productsForPoiDetail(productCards, stop, routeCity, 2), [productCards, stop, routeCity]);
  const evidence = useMemo(() => buildEvidence(stop, routebook), [stop, routebook]);
  const approvedKnowledge = [...(stop?.approvedCorrections ?? []), ...knowledge]
    .filter((item, index, list) => list.findIndex((next) => (next.correctionId || next.id) === (item.correctionId || item.id)) === index)
    .slice(0, 5);

  useEffect(() => {
    if (!stopName) return undefined;
    const controller = new AbortController();
    getPoiKnowledge({ city: routebook?.city, stopName, limit: 10 }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setKnowledge(data.knowledge ?? []);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [routebook?.city, stopName]);

  if (!stop) return null;

  function handleProductClick(item) {
    if (!item.url) return;
    const payload = {
      ...item,
      productId: item.id || `${item.provider}-${item.title}`,
      profileId: profile.id,
      routeId: canonicalTelemetryRouteId(routebook),
      routeTitle: routebook?.title,
      city: routebook?.city,
      stopId: stop.id,
      stopName: stop.name,
      creatorId: routebook?.creator?.id,
      source: 'poi',
      surface: 'poi-detail',
      sourcePosition: 'poi-detail',
      clickedAt: new Date().toISOString()
    };
    const existing = safeReadClicks();
    safeWriteJsonStorage(clickStorageKey(profile.id), [payload, ...existing].slice(0, 100));
    setMessage(isTongchengProduct(item) ? '正在打开同程…' : '');
    recordProductClick(payload).catch(() => {});
    window.open(item.url, '_blank', 'noopener,noreferrer');
  }

  function openInMap() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setMessage(NETWORK_ERROR_TEXT);
      return;
    }
    if (!canNavigate) {
      window.open(amapNameSearchUrl(stop, routeCity), '_blank', 'noopener,noreferrer');
      return;
    }
    window.open(
      `https://uri.amap.com/marker?position=${lng},${lat}&name=${encodeURIComponent(stop.name)}&src=trusted-routebook&coordinate=wgs84&callnative=1`,
      '_blank',
      'noopener,noreferrer'
    );
  }

  async function submitCorrection(event) {
    event.preventDefault();
    setMessage('提交中…');
    try {
      await createPoiCorrection({
        routeTitle: routebook?.title,
        city: routebook?.city,
        stopId: stop.id,
        stopName: stop.name,
        currentValue: `${stop.verify}；${stop.risk}`,
        ...correction
      });
      setMessage('已收到你的纠错反馈，核对后再决定是否更新。');
      setShowCorrection(false);
      setCorrection({ field: '开放时间', suggestedValue: '', reason: '' });
    } catch (error) {
      setMessage(isNetworkFailure(error) ? NETWORK_ERROR_TEXT : '没提交成功。你填的内容还在，请稍后再试。');
    }
  }

  const trustTone = poiTrustState.tone === 'trial' ? 'warn' : poiTrustState.tone === 'verified' ? 'ok' : 'sky';

  return (
    <Sheet title={stop.name} description={stop.area || routebook?.city} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={trustTone}>
          <PoiTrustIcon aria-hidden="true" /> {poiTrustState.label}
        </Pill>
        {!canNavigate && <Pill tone="warn">定位待复核</Pill>}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <InfoTile icon={Clock} iconClass="text-sky-ink bg-sky-soft" label="建议停留" value={formatStayText(stop.stay) || '—'} />
        {stop.verifiedPrice?.text ? (
          <InfoTile
            icon={Wallet}
            iconClass="text-success-ink bg-success-soft"
            label="已核对费用"
            value={stop.verifiedPrice.text}
            hint={verifiedPriceHint(stop.verifiedPrice)}
          />
        ) : (
          <InfoTile icon={Wallet} iconClass="text-success-ink bg-success-soft" label="价格" value={costDisplay(stop).text || '—'} />
        )}
        <InfoTile icon={MapPin} iconClass="text-primary-strong bg-primary-soft" label="位置" value={positionLabel} hint={positionHint} />
        {realFeedback.audienceText && <InfoTile icon={Users} iconClass="text-lemon-ink bg-lemon-soft" label="适合人群" value={realFeedback.audienceText} />}
      </div>

      {(realFeedback.hasData || realFeedback.correctionCount > 0) && (
        <Section title="游客最近怎么说">
          {realFeedback.hasData && (
            <ul className="grid gap-2 rounded-tile bg-canvas p-3.5 text-sm text-ink-2">
              {realFeedback.audienceText && (
                <Line icon={Users}>
                  适合人群{realFeedback.feedbackCount > 0 ? `（近 30 天 ${realFeedback.feedbackCount} 份真实反馈）` : ''}：{realFeedback.audienceText}
                </Line>
              )}
              {(realFeedback.queueMinutes != null || realFeedback.costMedian != null) && (
                <Line icon={Clock}>
                  {[
                    realFeedback.queueMinutes != null ? `实测排队约 ${realFeedback.queueMinutes} 分钟` : '',
                    realFeedback.costMedian != null ? `人均约 ${realFeedback.costMedian} 元` : ''
                  ]
                    .filter(Boolean)
                    .join(' / ')}
                </Line>
              )}
              {realFeedback.crowdLabel && <Line icon={Users}>实测拥挤程度：{realFeedback.crowdLabel}</Line>}
              {realFeedback.latestDaysAgo != null && (
                <Line icon={Clock}>
                  {realFeedback.latestDaysAgo === 0 ? '今天有人反馈过这里的情况' : `${realFeedback.latestDaysAgo} 天前有人反馈过这里的情况`}
                </Line>
              )}
            </ul>
          )}
          {realFeedback.correctionCount > 0 && (
            <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold text-lemon-ink">
              <AlertTriangle className="size-4" aria-hidden="true" /> 近期有 {realFeedback.correctionCount} 条营业信息纠错，出发前请再确认
            </p>
          )}
        </Section>
      )}

      <Section title={/^编辑建议[:：]/.test(String(stop.verify ?? '')) ? '游玩与行前提示' : '出发前确认'}>
        <ul className="grid gap-2 rounded-tile bg-lemon-soft/60 p-3.5 text-sm text-ink-2">
          <Line icon={ShieldCheck} iconClass="text-sky-ink">
            {String(stop.verify || '出发前核对开放时间与现场条件').replace(/^编辑建议[:：]\s*/, '')}
          </Line>
          {stop.risk && (
            <Line icon={AlertTriangle} iconClass="text-lemon-ink">
              {stop.risk}
            </Line>
          )}
        </ul>
      </Section>

      {(evidence.length > 0 || approvedKnowledge.length > 0) && (
        <Section title="信息来源与纠错记录" icon={FileSearch}>
          <div className="grid gap-2 sm:grid-cols-2">
            {evidence.slice(0, 4).map((item) => (
              <EvidenceCard
                key={item.id || item.url || item.label}
                href={item.url}
                tag={item.platform || (item.type === 'matched-source' ? '来源提到' : '路线来源')}
                title={item.label}
                detail={item.detail || '攻略内容只用于安排路线，出发前请再确认。'}
              />
            ))}
            {approvedKnowledge.map((item) => (
              <EvidenceCard
                key={item.correctionId || item.id}
                approved
                tag="已核对"
                title={item.field || '综合信息'}
                detail={`${item.value || item.suggestedValue || ''}${item.reason ? `；依据：${item.reason}` : ''}`}
              />
            ))}
          </div>
        </Section>
      )}

      {stop.facts?.length > 0 && (
        <Section title="站点信息明细" icon={FileSearch}>
          <ul className="divide-y divide-line overflow-hidden rounded-tile border border-line">
            {stop.facts.slice(0, 6).map((fact) => {
              const isEditorialStop = stop?.provenance?.origin === 'editorial';
              const verifiedFact = /已核对|运营|官方|编辑部/.test(String(fact.status ?? ''));
              const displaySource = isEditorialStop && /^AI\s/.test(String(fact.sourceLabel ?? '')) ? '编辑部整理' : fact.sourceLabel;
              const displayValue =
                fact.field === '费用' && costDisplay(stop).pending && fact.value && !/待确认|未核对/.test(String(fact.value))
                  ? `${fact.value}（AI 估算，待确认）`
                  : fact.field === '建议停留'
                    ? formatStayText(fact.value) || fact.value
                    : fact.value;
              const body = (
                <>
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-2 py-0.5 text-xs font-bold',
                      verifiedFact ? 'bg-success-soft text-success-ink' : 'bg-canvas text-ink-2'
                    )}
                  >
                    {verifiedFact ? '已核对' : '参考'}
                  </span>
                  <span className="min-w-0">
                    <strong className="block text-sm font-bold">{fact.field}</strong>
                    <span className="block text-sm text-ink-2">{displayValue}</span>
                    {displaySource && <span className="block text-xs text-muted">{displaySource}</span>}
                  </span>
                </>
              );
              return (
                <li key={fact.id || `${fact.field}-${fact.value}`}>
                  {fact.sourceUrl ? (
                    <a className="flex items-start gap-3 p-3 hover:bg-canvas" href={fact.sourceUrl} target="_blank" rel="noreferrer">
                      {body}
                    </a>
                  ) : (
                    <div className="flex items-start gap-3 p-3">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      <Section title="可信度">
        <div className={cn('rounded-tile border p-3.5', poiTrustState.verified ? 'border-success/30 bg-success-soft/60' : 'border-line bg-white')}>
          <div className="flex items-center justify-between gap-3">
            <strong className="text-sm font-extrabold">{poiTrustState.detailLabel}</strong>
            <Pill tone={trustTone}>{poiTrustState.verified ? `可信分 ${poiTrustState.value}` : poiTrustState.value}</Pill>
          </div>
          <p className="mt-1 text-meta text-muted">{poiTrustState.detail}</p>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-canvas" aria-hidden="true">
            <div
              className={cn('h-full rounded-full', poiTrustState.tone === 'trial' ? 'bg-lemon' : poiTrustState.verified ? 'bg-success' : 'bg-sky')}
              style={{ width: poiTrustState.verified ? `${poiTrustState.score}%` : '0%' }}
            />
          </div>
          <div className="mt-2 flex justify-between text-xs text-muted">
            <span>
              坐标
              {{ verified: '已精确定位', approximate: '为近似位置', none: '缺失' }[coordinateVerificationLevel(stop)]}
            </span>
            <span>{canNavigate ? '高德地图可直接导航' : '建议在地图按店名搜索'}</span>
          </div>
        </div>
        <StopProvenanceDetail stop={stop} enrichedClaims={enrichedClaims} />
      </Section>

      {relatedProducts.length > 0 && (
        <section id="poi-products" ref={productsRef} tabIndex={-1} aria-labelledby="poi-products-title" className="mt-5 outline-none">
          <h3 id="poi-products-title" className="flex items-center gap-1.5 text-copy font-extrabold">
            <Ticket className="size-4 text-muted" aria-hidden="true" /> 相关门票与商品
          </h3>
          <p className="mt-1 mb-3 text-meta text-muted">
            {relatedProducts.every(isTongchengProduct) ? '价格和余量以同程页面为准。' : '价格和余量以预订页面为准。'}
          </p>
          <div className={cn('grid grid-cols-1 gap-3', relatedProducts.length > 1 && 'sm:grid-cols-2')}>
            {relatedProducts.map((item, index) => (
              <PoiProductCard
                key={item.id || item.url || `${item.provider}-${item.title}-${index}`}
                item={item}
                index={index}
                profileId={profile.id}
                routebook={routebook}
                stop={stop}
                onClick={() => handleProductClick(item)}
              />
            ))}
          </div>
        </section>
      )}

      {showCorrection && (
        <form
          ref={(node) => {
            correctionFormRef.current = node;
            if (node) node.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
          }}
          className="mt-4 grid gap-3 rounded-tile bg-canvas p-4"
          onSubmit={submitCorrection}
        >
          <Field label="哪里不对">
            <select className={inputClass} value={correction.field} onChange={(event) => setCorrection((prev) => ({ ...prev, field: event.target.value }))}>
              {['开放时间', '价格', '闭店/暂停', '位置坐标', '排队/拥挤', '适合人群', '其他'].map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </Field>
          <Field label="正确的是">
            <textarea
              className={cn(inputClass, 'min-h-20')}
              value={correction.suggestedValue}
              onChange={(event) => setCorrection((prev) => ({ ...prev, suggestedValue: event.target.value }))}
              placeholder="例如：门票已涨到 15 元，周一闭馆…"
            />
          </Field>
          <Field label="依据">
            <input
              className={inputClass}
              value={correction.reason}
              onChange={(event) => setCorrection((prev) => ({ ...prev, reason: event.target.value }))}
              placeholder="现场打卡、官方公告、地图信息…"
            />
          </Field>
          <Button type="submit" variant="primary" size="sm" className="justify-self-start">
            提交纠错
          </Button>
        </form>
      )}
      {message && (
        <p role="status" className="mt-3 text-sm font-semibold text-ink-2">
          {message}
        </p>
      )}

      <div className="sticky bottom-0 -mx-6 -mb-6 mt-6 grid grid-cols-2 gap-2 border-t border-line bg-white/95 px-6 py-3 backdrop-blur max-md:-mx-5 max-md:-mb-5 max-md:px-5">
        <Button variant="dark" className="w-full" onClick={openInMap}>
          <ExternalLink /> {canNavigate ? '在地图中查看' : '在高德按名字搜'}
        </Button>
        <Button variant="outline" className="w-full" aria-expanded={showCorrection} onClick={() => setShowCorrection((value) => !value)}>
          <Flag /> 信息有误？纠错
        </Button>
      </div>
    </Sheet>
  );
}

/** @param {Record<string, any>} props */
function PoiProductCard({ item, index, profileId, routebook, stop, onClick }) {
  const ref = useVisibleOnce(() => {
    if (!item.analyticsReady) return;
    const productId = item.id || `${item.provider}-${item.title}`;
    recordProductExposure({
      profileId,
      surface: 'poi-detail',
      itemType: 'product',
      itemId: productId,
      productId,
      productTitle: item.title,
      routeId: canonicalTelemetryRouteId(routebook),
      routeTitle: routebook?.title,
      city: routebook?.city,
      stopId: stop.id,
      stopName: stop.name,
      creatorId: routebook?.creator?.id,
      sourcePosition: `poi-product-${index + 1}`
    }).catch(() => {});
  });
  return <ProductCardButton ref={ref} item={item} onClick={onClick} />;
}

/** @param {Record<string, any>} props */
function Pill({ tone = 'sky', children }) {
  const tones = {
    sky: 'bg-sky-soft text-sky-ink',
    ok: 'bg-success-soft text-success-ink',
    warn: 'bg-lemon-soft text-lemon-ink'
  };
  return <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold [&_svg]:size-3.5', tones[tone])}>{children}</span>;
}

/** @param {any} price */
function verifiedPriceHint(price) {
  const day = (value) => (value ? String(value).slice(0, 10) : '');
  return [price.source?.label || '运营核对', price.verifiedAt ? `核对于 ${day(price.verifiedAt)}` : '', price.expiresAt ? `有效至 ${day(price.expiresAt)}` : '']
    .filter(Boolean)
    .join(' · ');
}

/** @param {Record<string, any>} props */
function InfoTile({ icon: Icon, iconClass, label, value, hint = '' }) {
  return (
    <div className="flex gap-2.5 rounded-tile bg-canvas p-3">
      <span className={cn('grid size-8 shrink-0 place-items-center rounded-full', iconClass)}>
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="text-xs font-semibold text-muted">{label}</p>
        <p className="num text-sm font-extrabold break-words">{value}</p>
        {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
      </div>
    </div>
  );
}

/** @param {Record<string, any>} props */
function Section({ title, icon: Icon, children }) {
  return (
    <section className="mt-5">
      <h3 className="mb-2 flex items-center gap-1.5 text-copy font-extrabold">
        {Icon && <Icon className="size-4 text-muted" aria-hidden="true" />}
        {title}
      </h3>
      {children}
    </section>
  );
}

/** @param {Record<string, any>} props */
function Line({ icon: Icon, iconClass = 'text-muted', children }) {
  return (
    <li className="flex items-start gap-2">
      <Icon className={cn('mt-0.5 size-4 shrink-0', iconClass)} aria-hidden="true" />
      <span>{children}</span>
    </li>
  );
}

/** @param {Record<string, any>} props */
function EvidenceCard({ href, tag, title, detail, approved = false }) {
  const body = (
    <>
      <span className={cn('self-start rounded-full px-2 py-0.5 text-xs font-bold', approved ? 'bg-success-soft text-success-ink' : 'bg-sky-soft text-sky-ink')}>
        {tag}
      </span>
      <strong className="text-sm font-bold">{title}</strong>
      <span className="line-clamp-3 text-xs text-muted">{detail}</span>
    </>
  );
  const cls = cn('flex flex-col gap-1 rounded-tile border p-3', approved ? 'border-success/30 bg-success-soft/40' : 'border-line bg-white');
  return href ? (
    <a className={cn(cls, 'hover:border-line-strong hover:shadow-card')} href={href} target="_blank" rel="noreferrer">
      {body}
    </a>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function safeReadClicks() {
  try {
    const profile = getProfile();
    const rows = JSON.parse(localStorage.getItem(clickStorageKey(profile.id)) ?? '[]');
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function buildEvidence(stop, routebook) {
  const explicit = Array.isArray(stop?.sourceEvidence) ? stop.sourceEvidence : [];
  if (explicit.length) return explicit;
  const sources = Array.isArray(routebook?.importedSources) ? routebook.importedSources : [];
  if (!sources.length) return [];
  const stopName = String(stop?.name ?? '');
  const area = String(stop?.area ?? '');
  const matched = sources.filter((source) => {
    const text = `${source.title ?? ''} ${source.description ?? ''} ${source.excerpt ?? ''}`;
    return (stopName && text.includes(stopName)) || (area && text.includes(area));
  });
  const selected = matched.length ? matched : sources.slice(0, 1);
  return selected.slice(0, 3).map((source, index) => ({
    id: `${source.platform || 'source'}-${index}`,
    type: matched.length ? 'matched-source' : 'route-source',
    label: `${source.platform || '导入的攻略'}｜攻略参考分 ${sourcePredictionLabel(source)}`,
    detail: matched.length
      ? source.title || source.description || source.excerpt || '来源里提到了这一站。'
      : `这条来源讲的是整条路线，摘要里没直接提到「${stopName}」。${source.title || source.description || ''}`,
    platform: source.platform,
    predictionScore: source.predictionScore ?? source.trustScore,
    trustScore: source.trustScore,
    url: source.url
  }));
}

function sourcePredictionLabel(source) {
  const value = source?.predictionScore ?? source?.trustScore;
  return value !== null && value !== '' && Number.isFinite(Number(value)) ? Math.round(Number(value)) : '待计算';
}

function buildPoiTrustState(stop, city) {
  const trust = stop?.poiTrust;
  // verified 判定收敛到 trust.js 唯一出口，禁止在组件内重复实现阈值判断。
  const { sampleCount, score, verified } = evaluatePoiTrustSample(trust);
  const validArrivals = Math.max(0, Number(trust?.validArrivals) || 0);

  if (!trustedCities.includes(city)) {
    return {
      tone: 'trial',
      badgeClass: 'badge-orange',
      verified: false,
      value: '待复核',
      label: 'AI 草稿 · 未实地确认',
      detailLabel: '这座城市还没开放可信评分',
      detail: '地点、营业信息和导航还要人工复核，先不打分。',
      score: null
    };
  }

  if (verified) {
    const pitfallRate =
      trust?.pitfallRate == null || !Number.isFinite(Number(trust.pitfallRate)) ? null : Math.max(0, Math.min(100, Number(trust.pitfallRate)));
    return {
      tone: 'verified',
      badgeClass: 'badge-green',
      verified: true,
      value: String(Math.round(score)),
      label: `可信分 ${Math.round(score)}`,
      detailLabel: '游客打卡',
      detail: [
        trust?.freshnessLabel,
        validArrivals ? `${sampleCount} 人到场，共打卡 ${validArrivals} 次` : `${sampleCount} 人到场打卡`,
        pitfallRate == null ? '' : `踩坑率 ${pitfallRate}%`
      ]
        .filter(Boolean)
        .join(' · '),
      score
    };
  }

  const placeChecked = stop?.provenance?.reviewedPoi === true || stop?.provenance?.origin === 'editorial';
  const coordVerified = coordinateVerificationLevel(stop) === 'verified';

  const checked = placeChecked || coordVerified;
  const label = placeChecked ? '地点已核对' : coordVerified ? '定位已核对' : '地点待核对';
  const detail =
    sampleCount >= PUBLIC_TRUST_SAMPLE_THRESHOLD
      ? `已有 ${sampleCount} 人到场打卡，暂时还没有可信分。`
      : sampleCount
        ? `已有 ${sampleCount} 人到场打卡，满 ${PUBLIC_TRUST_SAMPLE_THRESHOLD} 人才显示可信分。`
        : validArrivals
          ? `到场打卡 ${validArrivals} 次，满 ${PUBLIC_TRUST_SAMPLE_THRESHOLD} 人才显示可信分。`
          : `还没有人到场打卡，满 ${PUBLIC_TRUST_SAMPLE_THRESHOLD} 人后显示可信分。`;
  return {
    tone: checked ? 'verified' : 'prediction',
    badgeClass: checked ? 'badge-green' : 'badge-blue',
    verified: false,
    value: checked ? label : '待核对',
    label,
    detailLabel: '暂无评分',
    detail,
    score: null
  };
}

// stop.poiTrust 真实反哺契约（服务端同波落地，字段可能暂缺，必须防御渲染）：
// audienceBreakdown:[{label,count,share}] / queueMinutesMedian / costMedian
// / crowdLevel / latestFeedbackAt / recentCorrectionCount。
// share 契约固定为 0-100 的整数百分比，这里只做 clamp，不再做小数/百分比启发式换算。
// 无反馈数据时 hasData=false，页面不展示占比。

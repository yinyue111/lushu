import { trackRouteOpen } from '../../lib/betaTelemetry.js';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Copy, CloudUpload, List, Map as MapIcon, Navigation, RefreshCw } from 'lucide-react';
import { canonicalTelemetryRouteId, recordProductExposure } from '../../lib/productTelemetry';
import { amapNameSearchUrl, isNavigableCoordinate } from '../../lib/coordinates';
import EnrichmentStatus from './EnrichmentStatus';
import { PreTripConciergeCard, useConfirmAcks } from './ConfirmChecklist';
import { collectRouteConfirmEntries } from '../../lib/confirmChecklist';
import { summarizeCompanionResponses } from '../../lib/companionFeedback';
import { getProfile } from '../../lib/profile';
import { generationModeLabel } from '../../lib/generationModes.js';
import { NETWORK_ERROR_TEXT } from '../../lib/networkCopy.js';
import { getStoredFavorites } from '../../lib/storage';
import { productsForRoutebook, useProductCards } from '../../lib/products';
import { getRouteTrustPresentation, getStopTrustBadge } from '../../lib/trust';
import { curatedRoutes, trustedCities } from '../../lib/content';
import { Button } from '../ui/button';
import { roadbookDocumentTitle, useDocumentTitle } from '../../lib/useDocumentTitle.js';
import { cn } from '../ui/cn';
import { Toast } from '../ui/toast';
import { useMediaQuery } from '../ui/useMediaQuery';
import { dayNumber, dayTheme } from '../visual/theme';
import { roadSummary } from '../../lib/routeRoads';
import RouteHero, { MoreMenu } from './RouteHero';
import RouteStats from './RouteStats';
import DayStrip from './DayStrip';
import StopList, { MiniStopCard } from './StopList';
import { EditToolbar, RoutePreflight, RouteProducts } from './RoutePreflight';
import TrustExplanation from './TrustExplanation';
import { adoptNewerServerVersionScalars, buildRouteTrustState, canEditRoutebook, createDraftStop, isUsableClaim, stopKey } from './routebookModel';
import { useRoutebookActions } from './useRoutebookActions';
import { useRoutebookEnrichment } from '../../lib/useRoutebookEnrichment';
import OfflineBanner from './OfflineBanner';
import ReplaceStopDialog from './ReplaceStopDialog';
import AdjustChatSheet from './AdjustChatSheet';
import PatchProposalDialog from './PatchProposalDialog';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { DayActionsMenu } from './DayActionsMenu';
import { useAccount } from '../Account/AccountProvider';

// Overlays and Leaflet map load on demand so mobile list mode stays off Leaflet's critical path.
const RouteMap = lazy(() => import('./RouteMap'));
const SharePreview = lazy(() => import('./SharePreview'));
const PrintItineraryDialog = lazy(() => import('./PrintItineraryDialog'));
const PoiDetail = lazy(() => import('./PoiDetail'));
const StopEditor = lazy(() => import('./StopEditor'));

/** @param {Record<string, any>} props */
export default function RouteView({ routebook, setRoutebook, onSaved, onCustomize, onRegenerate = undefined, onStartTrip, onOpenReview = undefined, onBack }) {
  const { emailDelivery } = useAccount();
  const profile = useMemo(() => getProfile(), []);
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const [activeDay, setActiveDay] = useState(routebook.days?.[0] ?? 'Day 1');
  const [selectedId, setSelectedId] = useState(null);
  const [showShare, setShowShare] = useState(false);
  const [showPrintSheet, setShowPrintSheet] = useState(false);
  const [poiDetailStop, setPoiDetailStop] = useState(null);
  const [poiFocusProducts, setPoiFocusProducts] = useState(false);
  const [refreshingCompanions, setRefreshingCompanions] = useState(false);
  const [editingStop, setEditingStop] = useState(null);
  const [replacingStop, setReplacingStop] = useState(null);
  const [showAdjustChat, setShowAdjustChat] = useState(false);
  const [dayAction, setDayAction] = useState(null);
  const [draggedStopId, setDraggedStopId] = useState(null);
  const [mobileView, setMobileView] = useState('list');
  const routeId = routebook.publicId || routebook.id;
  const [liked, setLiked] = useState(() => Boolean(routeId) && getStoredFavorites(profile.id).some((item) => item?.routeId === routeId));
  const exposureRef = useRef(new Set());
  const dayHeadingRef = useRef(/** @type {HTMLHeadingElement | null} */ (null));
  const productCards = useProductCards();

  const stops = useMemo(() => routebook.stops ?? [], [routebook.stops]);
  const enrichment = useRoutebookEnrichment(routebook);
  const days = useMemo(() => (routebook.days?.length ? routebook.days : ['Day 1']), [routebook.days]);
  const routeProducts = useMemo(() => productsForRoutebook(productCards, routebook, 4), [routebook, productCards]);
  const trust = getRouteTrustPresentation(routebook);
  const canEdit = canEditRoutebook(routebook, profile.id);
  const isOwner = routebook.profileId === profile.id || routebook.creator?.id === profile.id;
  const isCuratedTemplate = useMemo(() => curatedRoutes.some((r) => r.id === routeId), [routeId]);
  const canSyncConfirm = Boolean(isOwner && routeId && !isCuratedTemplate);
  const { acks: confirmAcks, toggle: toggleConfirm } = useConfirmAcks(routeId || '', {
    serverAcks: routebook?.confirmAcks,
    canSync: canSyncConfirm,
    syncPayload: { profileId: profile.id, editToken: routebook?.editToken },
    onLocalChange: (nextList) => {
      if (routebook) routebook.confirmAcks = nextList;
    },
    onSynced: (res) => {
      if (Array.isArray(res?.confirmAcks) && routebook) routebook.confirmAcks = res.confirmAcks;
      if (res?.version != null) adoptNewerServerVersionScalars(routebook, res);
    }
  });
  const trustState = buildRouteTrustState(trust, trustedCities.includes(routebook.city));
  const routeTransport = routebook?.transport || routebook?.constraints?.transport || '';
  const verifiedStopCount = useMemo(
    () =>
      stops.filter(
        (stop) =>
          getStopTrustBadge(stop, trustState.tone)?.verified ||
          stop?.provenance?.reviewedPoi === true ||
          Number(stop?.provenance?.verifiedFactCount) > 0 ||
          enrichment.claimsFor(stop).some(isUsableClaim)
      ).length,
    [stops, trustState.tone, enrichment]
  );

  const dayEntries = useMemo(
    () =>
      days.map((day, index) => {
        const dayStops = stops.filter((stop) => stop.day === day);
        const road = roadSummary(dayStops, routebook.routeLegs);
        const km = road.complete ? road.distanceKm : null;
        return {
          day,
          index,
          number: dayNumber(day, index),
          theme: dayTheme(index),
          stops: dayStops,
          label: dayLabel(dayStops, routebook.city, index),
          distanceKm: km,
          summary:
            dayStops.length === 0 ? '还没安排站点' : `${dayStops.length} 站${road.complete ? ` · 约 ${km.toFixed(1)} km · ${road.durationMinutes} 分钟` : ''}`
        };
      }),
    [days, stops, routebook.city, routebook.routeLegs]
  );
  const activeEntry = dayEntries.find((entry) => entry.day === activeDay) ?? dayEntries[0];
  const dayStops = useMemo(() => activeEntry?.stops ?? [], [activeEntry]);
  const confirm = useMemo(() => ({ city: routebook?.city || '', acks: confirmAcks, toggle: toggleConfirm }), [routebook?.city, confirmAcks, toggleConfirm]);
  const routeConfirmEntries = useMemo(
    () => collectRouteConfirmEntries(routebook, { claimsForStop: (stop) => enrichment.claimsFor(stop) }),
    [routebook, enrichment]
  );

  const actions = useRoutebookActions({
    routebook,
    setRoutebook,
    onSaved,
    profile,
    canEdit,
    activeDay,
    setActiveDay,
    setSelectedId,
    setEditingStop,
    setDraggedStopId
  });
  const { shareState, setShareState } = actions;
  // V-U21: tab title = roadbook title (same as the server-rendered title for public roadbooks).
  useDocumentTitle(roadbookDocumentTitle(routebook?.title));
  const dismissToast = useCallback(() => setShareState(''), [setShareState]);
  // V-U27: the model placed the stops in another city; ask, never change the city on our own.
  const [cityPromptDismissed, setCityPromptDismissed] = useState(false);
  const cityPrompt = !cityPromptDismissed && routebook?.suggestedCity && routebook.suggestedCity !== routebook.city ? routebook.suggestedCity : '';
  const dismissCityPrompt = useCallback(() => setCityPromptDismissed(true), []);
  // V-U13: deleting a stop is instant; an 8s toast offers 「撤销」 (the undo in 改路线 stays too).
  const [deletedStop, setDeletedStop] = useState(null);
  const dismissDeleted = useCallback(() => setDeletedStop(null), []);
  const removeStopWithUndo = (stopId) => {
    const stop = stops.find((item) => stopKey(item.id) === stopKey(stopId));
    const willDelete = Boolean(stop && stops.length - 1 >= 2);
    const dayIdx = willDelete ? dayStops.findIndex((item) => stopKey(item.id) === stopKey(stopId)) : -1;
    const nextTargetStop = dayIdx >= 0 ? (dayStops[dayIdx + 1] ?? dayStops[dayIdx - 1] ?? null) : null;
    actions.removeStop(stopId);
    // removeStop refuses to go below 2 stops; only offer undo when something was actually removed.
    if (willDelete) {
      setDeletedStop({ id: stop.id, name: stop.name || '这一站' });
      const focusAfterDelete = () => {
        if (nextTargetStop) {
          const card = document.querySelector(`[data-stop-card="${CSS.escape(String(nextTargetStop.id))}"]`);
          const candidates = card ? Array.from(card.querySelectorAll('h3 button, button:not([disabled]), a[href]')) : [];
          const focusable = /** @type {HTMLElement|null} */ (candidates.find((el) => el.getClientRects().length > 0) ?? null);
          if (focusable) {
            focusable.focus();
            return;
          }
        }
        dayHeadingRef.current?.focus?.();
      };
      window.requestAnimationFrame(focusAfterDelete);
      window.setTimeout(focusAfterDelete, 50);
    }
  };
  const undoDeletedStop = () => {
    const target = deletedStop;
    setDeletedStop(null);
    actions.undoEdit();
    // Return focus to where the deleted stop was: its restored card's first control.
    window.setTimeout(() => {
      const card = target && document.querySelector(`[data-stop-card="${CSS.escape(String(target.id))}"]`);
      const candidates = card ? Array.from(card.querySelectorAll('h3 button, button:not([disabled]), a[href]')) : [];
      const focusable = /** @type {HTMLElement|null} */ (candidates.find((el) => el.getClientRects().length > 0) ?? null);
      (focusable || /** @type {HTMLElement|null} */ (card))?.focus?.();
    }, 60);
  };

  useEffect(() => {
    if (isDesktop || mobileView !== 'map') return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setMobileView('list');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDesktop, mobileView]);

  const openedRouteId = routebook?.publicId || routebook?.id || '';
  useEffect(() => trackRouteOpen(openedRouteId), [openedRouteId]);
  useEffect(() => {
    if (dayStops.length && !dayStops.find((s) => stopKey(s.id) === stopKey(selectedId))) {
      setSelectedId(dayStops[0]?.id ?? null);
    }
  }, [dayStops, selectedId]);

  useEffect(() => {
    if (!days.includes(activeDay)) {
      setActiveDay(days[0]);
      const firstStop = stops.find((stop) => stop.day === days[0]);
      setSelectedId(firstStop?.id ?? null);
    }
  }, [activeDay, days, stops]);

  // F19: exposure is recorded when a product card is actually on screen, once per session/route/product.
  const recordProductVisible = useCallback(
    (item, index) => {
      if (!item.analyticsReady) return;
      const exposureRouteId = canonicalTelemetryRouteId(routebook);
      const productId = item.id || `${item.provider}-${item.title}`;
      const key = `${exposureRouteId}:${productId}`;
      if (exposureRef.current.has(key)) return;
      exposureRef.current.add(key);
      recordProductExposure({
        profileId: profile.id,
        surface: 'route-products',
        itemType: 'product',
        itemId: productId,
        productId,
        productTitle: item.title,
        routeId: exposureRouteId,
        routeTitle: routebook.title,
        city: routebook.city,
        creatorId: routebook.creator?.id,
        sourcePosition: `product-${index + 1}`
      }).catch(() => {});
    },
    [profile.id, routebook]
  );

  // Full-screen map on phones locks page scroll; leaving desktop width resets it.
  const mapMode = !isDesktop && mobileView === 'map';
  useEffect(() => {
    if (!mapMode) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [mapMode]);

  // Keep the selected stop visible in the phone map drawer carousel.
  const carouselRef = useRef(null);
  useEffect(() => {
    if (!mapMode || selectedId == null) return;
    const card = carouselRef.current?.querySelector(`[data-stop-id="${CSS.escape(String(selectedId))}"]`);
    card?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [mapMode, selectedId]);

  const selectDay = useCallback(
    (day) => {
      setActiveDay(day);
      const first = stops.find((stop) => stop.day === day);
      setSelectedId(first?.id ?? null);
    },
    [stops]
  );

  const favorite = useCallback(() => {
    setLiked(true);
    actions.favoriteRoute();
  }, [actions]);
  const heroActions = useMemo(
    () => ({
      ...actions,
      favoriteRoute: favorite,
      openPrintSheet: () => setShowPrintSheet(true),
      openReview: !isCuratedTemplate && onOpenReview ? onOpenReview : undefined
    }),
    [actions, favorite, isCuratedTemplate, onOpenReview]
  );

  const navigateToStop = useCallback(
    (stop) => {
      if (!stop) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setShareState(NETWORK_ERROR_TEXT);
        return;
      }
      if (!isNavigableCoordinate(stop)) {
        window.open(amapNameSearchUrl(stop, routebook.city), '_blank', 'noopener,noreferrer');
        return;
      }
      window.open(
        `https://uri.amap.com/marker?position=${Number(stop.lng)},${Number(stop.lat)}&name=${encodeURIComponent(stop.name)}&src=trusted-routebook&coordinate=wgs84&callnative=1`,
        '_blank',
        'noopener,noreferrer'
      );
    },
    [routebook.city, setShareState]
  );

  function openPoiDetail(stop) {
    setPoiFocusProducts(false);
    setPoiDetailStop(stop);
  }

  function handleInspectStopProduct(stopId, stopName) {
    const id = stopKey(stopId);
    const stop = (id && stops.find((item) => stopKey(item.id) === id)) || stops.find((item) => item.name === stopName);
    if (!stop) return;
    setPoiFocusProducts(true);
    setPoiDetailStop(stop);
  }

  function handleMapSelect(id) {
    setSelectedId(id);
    if (!isDesktop) return;
    document.querySelector(`[data-stop-card="${CSS.escape(String(id))}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function refreshCompanions() {
    if (refreshingCompanions) return;
    setRefreshingCompanions(true);
    try {
      await actions.refreshCompanionFeedback();
    } finally {
      setRefreshingCompanions(false);
    }
  }

  const handlers = {
    select: setSelectedId,
    openCard: (stop) => {
      setSelectedId(stop.id);
      if (!isDesktop) openPoiDetail(stop);
    },
    navigateStop: navigateToStop,
    detail: openPoiDetail,
    edit: (stop) => setEditingStop({ stop, isNew: false }),
    replace: (stop) => setReplacingStop(stop),
    moveStop: actions.moveStop,
    shiftDayTimesFrom: actions.shiftDayTimesFrom,
    removeStop: removeStopWithUndo,
    moveStopBefore: actions.moveStopBefore,
    moveStopToDayEnd: actions.moveStopToDayEnd,
    setDraggedStopId,
    setLegTransport: actions.setLegTransport,
    legTransportOptions: actions.legTransportOptions
  };

  const customize = () => onCustomize(routebook);
  const regenerate = onRegenerate ? () => onRegenerate(routebook) : customize;
  const openShare = () => setShowShare(true);
  const requested = generationModeLabel(routebook.provider?.fellBackFrom);
  const actual = generationModeLabel(routebook.provider?.mode);

  return (
    <div className="min-h-dvh bg-white pb-[calc(84px+env(safe-area-inset-bottom))] text-ink lg:pb-0">
      <OfflineBanner routebook={routebook} />
      {routebook?.provider?.fellBackFrom && (
        <p role="note" className="bg-sky-soft px-4 py-2 text-center text-sm text-sky-ink">
          {requested && actual ? `「${requested}」暂时用不了，这次自动换了「${actual}」帮你排路线。` : '原来的模式暂时用不了，这次自动换了其他模式帮你排路线。'}
        </p>
      )}
      {canEdit && cityPrompt && (
        <div
          role="note"
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-lemon-soft px-4 py-2 text-center text-sm text-ink"
          data-testid="city-suggestion"
        >
          <span>这些地点好像在「{cityPrompt}」，城市要改成它吗？</span>
          <span className="flex gap-2">
            <Button size="sm" variant="dark" onClick={() => actions.setCity(cityPrompt)}>
              改成{cityPrompt}
            </Button>
            <Button size="sm" variant="ghost" onClick={dismissCityPrompt}>
              不用
            </Button>
          </span>
        </div>
      )}
      <RouteHero
        routebook={routebook}
        dayCount={days.length}
        stopCount={stops.length}
        verifiedStopCount={verifiedStopCount}
        trustState={trustState}
        isOwner={isOwner}
        liked={liked}
        canEdit={canEdit}
        saving={actions.saving}
        actions={heroActions}
        onBack={onBack}
        onStartTrip={onStartTrip}
        onCustomize={customize}
        onRegenerate={regenerate}
        onShare={openShare}
      />

      <div className="mx-auto max-w-[1376px] items-start lg:grid lg:grid-cols-[minmax(0,1.25fr)_minmax(340px,42%)] xl:grid-cols-[minmax(0,1fr)_minmax(440px,540px)] lg:gap-8 lg:px-8 lg:pt-7 lg:pb-20">
        <div
          aria-hidden={mapMode || undefined}
          className={cn(
            'relative z-[3] -mt-[26px] min-w-0 rounded-t-[26px] bg-white px-4 pt-[18px] pb-10 lg:mt-0 lg:rounded-none lg:p-0',
            mapMode && 'pointer-events-none select-none'
          )}
        >
          {trustState.tone === 'verified' && <RouteStats routebook={routebook} trust={trust} trustState={trustState} />}

          {canEdit && (
            <EditToolbar
              routebook={routebook}
              saving={actions.saving}
              variantState={actions.variantState}
              syncLabel={actions.syncLabel}
              canUndo={actions.canUndo}
              canRedo={actions.canRedo}
              activeDay={activeDay}
              onMode={actions.applyModeReorder}
              onShiftLater={() => actions.shiftDayStart(60, activeDay)}
              adjustFeedback={actions.adjustFeedback}
              onDismissAdjustFeedback={actions.clearAdjustFeedback}
              onAddStop={() => setEditingStop({ stop: createDraftStop(routebook, activeDay), isNew: true })}
              onApplyVariant={actions.applyVariant}
              onUndo={actions.undoEdit}
              onRedo={actions.redoEdit}
              onStripModel={actions.stripModelStops}
              onOpenChat={() => setShowAdjustChat(true)}
              onPatchDay={(day) => actions.proposePatch({ day: day || activeDay })}
              onTransportPref={actions.applyTransportPreference}
            />
          )}
          <PreTripConciergeCard
            routebook={routebook}
            products={productCards}
            productCount={routeProducts.length}
            onInspectStopProduct={handleInspectStopProduct}
            onJumpToProducts={
              routeProducts.length ? () => document.getElementById('route-products-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) : undefined
            }
            claimsForStop={(stop) => enrichment.claimsFor(stop)}
            verifiedStopCount={verifiedStopCount}
            canEdit={canEdit}
            recheckState={actions.recheckState}
            onRecheck={() => actions.recheckRoute()}
            onSelectDate={actions.setTravelDate}
            onSwapDays={actions.swapWholeDays}
            onSaveReminder={actions.saveTripReminder}
            onSendEmailReminder={emailDelivery ? actions.sendEmailReminder : undefined}
            onApplyMode={actions.applyModeReorder}
            entries={routeConfirmEntries}
            acks={confirmAcks}
            onToggleAck={toggleConfirm}
            multiDay={days.length > 1}
            canSync={canSyncConfirm}
          />

          {canEdit &&
            Boolean(routeId) &&
            Boolean(routebook.companions?.length || routebook.visibility === 'unlisted' || routebook.shareUrl || routebook.friendShareUrl) &&
            (() => {
              const comp = summarizeCompanionResponses(routebook, routebook.companions, routeConfirmEntries);
              return (
                <section
                  data-testid="owner-companion-card"
                  aria-label="同行伙伴表态汇总"
                  className="mt-3 rounded-card border border-line bg-sky-soft/50 px-3.5 py-3 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="min-w-0 font-extrabold text-ink [overflow-wrap:anywhere]">
                      同行伙伴表态{comp.memberCount ? ` · ${comp.memberNames.join('、')}` : ' · 暂无反馈'}
                    </strong>
                    <Button size="sm" variant="light" onClick={refreshCompanions} disabled={refreshingCompanions} aria-busy={refreshingCompanions}>
                      <RefreshCw className={cn(refreshingCompanions && 'motion-safe:animate-spin')} aria-hidden="true" />
                      {refreshingCompanions ? '刷新中…' : '刷新同行反馈'}
                    </Button>
                  </div>
                  {comp.claimedSummary.length > 0 && (
                    <p className="mt-1.5 text-xs text-ink-2">
                      分工认领：{comp.claimedSummary.map((c) => `${c.owners.join('、')}办「${c.stopName}${c.label}」`).join('；')}
                    </p>
                  )}
                  {comp.skipSuggestions.length > 0 ? (
                    <ul className="mt-2 grid gap-1.5">
                      {comp.skipSuggestions.map((row) => (
                        <li
                          key={row.key}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-tile border border-line bg-white px-3 py-2 text-xs"
                        >
                          <span className="font-semibold text-ink-2">
                            「<b className="text-ink">{row.stop.name}</b>」：{row.skipNames.join('、')}选了先不去
                            {row.want > 0 ? `（另有 ${row.want} 人想去）` : ''}
                          </span>
                          <span className="flex flex-wrap gap-1.5">
                            <Button size="sm" variant="outline" onClick={() => setReplacingStop(row.stop)} data-testid="companion-replace-stop-btn">
                              换附近替代点
                            </Button>
                            <Button size="sm" variant="dark" onClick={() => removeStopWithUndo(row.stop.id)} data-testid="companion-remove-stop-btn">
                              移出这站
                            </Button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : comp.memberCount > 0 ? (
                    <p className="mt-1 text-xs text-muted">{comp.memberCount} 人参与，暂无需要调整的站点建议。</p>
                  ) : null}
                </section>
              );
            })()}

          <DayStrip city={routebook.city} dayEntries={dayEntries} activeDay={activeEntry?.day} onSelectDay={selectDay} />

          <div className="sticky top-0 z-30 -mx-4 mt-4 mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-line bg-white/95 px-4 py-2 backdrop-blur lg:relative lg:mx-0 lg:mt-7 lg:border-0 lg:bg-transparent lg:px-0 lg:py-0 lg:backdrop-blur-none">
            {/* V-U30: one level under 「每天怎么玩」. */}
            <h3
              ref={dayHeadingRef}
              tabIndex={-1}
              className="text-lg font-extrabold tracking-tight outline-none focus-visible:outline-2 focus-visible:outline-sky lg:text-xl"
            >
              第 {activeEntry?.number} 天 · {activeEntry?.label}
            </h3>
            <span className="flex flex-wrap items-center gap-1.5">
              {dayEntries.length > 1 && (
                <span className="flex items-center gap-1 lg:hidden" role="group" aria-label="快捷切天">
                  {dayEntries.map((entry) => {
                    const active = entry.day === activeEntry?.day;
                    return (
                      <button
                        key={entry.day}
                        type="button"
                        aria-pressed={active}
                        onClick={() => selectDay(entry.day)}
                        className={cn(
                          'num inline-flex min-h-11 min-w-11 items-center justify-center rounded-full px-2.5 text-xs font-extrabold',
                          active ? 'bg-ink text-white' : 'bg-canvas text-ink-2'
                        )}
                      >
                        第 {entry.number} 天
                      </button>
                    );
                  })}
                </span>
              )}
              <span className="hidden text-meta text-muted sm:inline lg:text-copy">{activeEntry?.summary}</span>
              {canEdit && days.length > 1 && (
                <DayActionsMenu
                  dayNumber={activeEntry?.number || 1}
                  onMerge={() => setDayAction({ type: 'merge', fromDay: activeDay, toDay: days.find((d) => d !== activeDay) || days[0] })}
                  onDelete={() => setDayAction({ type: 'delete', day: activeDay })}
                />
              )}
            </span>
          </div>
          <EnrichmentStatus enrichment={enrichment} />
          {dayStops.length ? (
            <StopList
              enrichment={enrichment}
              products={productCards}
              onInspectStopProduct={handleInspectStopProduct}
              confirm={confirm}
              stops={dayStops}
              routeLegs={routebook.routeLegs}
              transport={routeTransport}
              theme={activeEntry.theme}
              selectedId={selectedId}
              routeTrustTone={trustState.tone}
              canEdit={canEdit}
              draggedStopId={draggedStopId}
              activeDay={activeEntry.day}
              handlers={handlers}
            />
          ) : (
            <p className="rounded-card bg-canvas p-6 text-center text-muted">这一天还没有安排站点。</p>
          )}

          {trustState.tone !== 'verified' && <RouteStats routebook={routebook} trust={trust} trustState={trustState} />}
          <RoutePreflight routebook={routebook} />
          <RouteProducts products={routeProducts} onClick={actions.recordProductClick} onVisible={recordProductVisible} />

          <TrustExplanation routebook={routebook} />
        </div>

        {(isDesktop || mapMode) && (
          <aside className={cn(mapMode ? 'fixed inset-0 z-[1100]' : 'sticky top-[84px] h-[calc(100dvh-104px)] min-h-[520px]')} aria-label="地图">
            <div className={cn('relative isolate h-full overflow-hidden bg-[#dfeaf2]', !mapMode && 'rounded-panel shadow-pop')}>
              <Suspense fallback={<div className="grid h-full place-items-center text-sm text-muted">地图加载中…</div>}>
                <RouteMap
                  city={routebook.city}
                  routeLegs={routebook.routeLegs}
                  days={dayEntries}
                  activeDay={activeEntry?.day}
                  selectedId={selectedId}
                  onSelect={handleMapSelect}
                  fitPadding={mapMode ? { topLeft: [30, 80], bottomRight: [30, 300] } : { topLeft: [64, 120], bottomRight: [80, 104] }}
                />
              </Suspense>
              <div
                className={cn(
                  'no-scrollbar absolute top-3.5 right-3.5 z-[600] flex gap-2 overflow-x-auto',
                  mapMode ? 'left-16 top-[calc(12px+env(safe-area-inset-top))]' : 'left-3.5'
                )}
              >
                {dayEntries.map((entry) => {
                  const pressed = entry.day === activeEntry?.day;
                  return (
                    <button
                      key={entry.day}
                      type="button"
                      aria-pressed={pressed}
                      onClick={() => selectDay(entry.day)}
                      className={cn(
                        'inline-flex h-11 max-w-[180px] shrink-0 items-center gap-2 rounded-full pr-3.5 pl-1.5 text-sm font-bold whitespace-nowrap shadow-pop sm:h-[38px] sm:max-w-[210px]',
                        pressed ? 'bg-ink text-white' : 'bg-white text-ink'
                      )}
                    >
                      <i
                        className="num grid size-[26px] shrink-0 place-items-center rounded-full text-meta text-white not-italic"
                        style={{ background: entry.theme.ink }}
                      >
                        {entry.number}
                      </i>
                      <span className="min-w-0 truncate">{entry.label}</span>
                    </button>
                  );
                })}
              </div>
              {mapMode && (
                <Button
                  variant="light"
                  size="icon"
                  className="absolute top-[calc(12px+env(safe-area-inset-top))] left-3 z-[700] shadow-pop"
                  onClick={() => setMobileView('list')}
                  aria-label="返回列表"
                >
                  <ArrowLeft />
                </Button>
              )}
              {!mapMode && activeEntry && (
                <div className="absolute bottom-3.5 left-3.5 z-[600] flex items-center gap-3.5 rounded-2xl bg-white/95 px-3.5 py-2.5 text-sm shadow-pop">
                  <span>
                    <b className="num">{activeEntry.stops.length}</b> 站
                    {activeEntry.distanceKm >= 0.1 && (
                      <>
                        {' · '}
                        <b className="num">{activeEntry.distanceKm.toFixed(1)}</b> km
                      </>
                    )}
                  </span>
                  <span className="text-xs text-muted">
                    实线：路线已查过
                    <br />
                    虚线：直线示意
                  </span>
                  {activeEntry.stops.some((stop) => !isNavigableCoordinate(stop)) && (
                    <span className="inline-flex items-center gap-1.5 text-lemon-ink">
                      <i className="inline-block w-5 border-t-[3px] border-dashed border-lemon-ink" aria-hidden="true" />
                      位置待确认
                    </span>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {mapMode && activeEntry && (
        <div className="fixed inset-x-0 bottom-0 z-[1250] rounded-t-[26px] bg-white pt-2 pb-[calc(84px+env(safe-area-inset-bottom))] shadow-[0_-10px_30px_rgba(22,24,29,.16)]">
          <span className="mx-auto mb-2.5 block h-[5px] w-[42px] rounded-full bg-line-strong" aria-hidden="true" />
          <div className="flex items-baseline justify-between px-4 pb-2.5">
            <b className="text-lg font-extrabold">
              第 {activeEntry.number} 天 · {activeEntry.label}
            </b>
            <span className="text-meta text-muted">{activeEntry.summary}</span>
          </div>
          <p className="px-4 pb-2 text-xs text-muted">实线是查过的真实路线；虚线只是直线示意，不代表实际距离和时间。</p>
          <div ref={carouselRef} className="no-scrollbar flex snap-x snap-mandatory scroll-px-4 gap-2.5 overflow-x-auto px-4 pt-0.5 pb-1.5">
            {dayStops.map((stop, index) => (
              <MiniStopCard
                key={stop.id ?? index}
                stop={stop}
                index={index}
                theme={activeEntry.theme}
                selected={stopKey(selectedId) === stopKey(stop.id)}
                routeTrustTone={trustState.tone}
                onSelect={() => setSelectedId(stop.id)}
              />
            ))}
          </div>
        </div>
      )}

      {/* Phone: list ↔ map pill + single bottom action bar */}
      {!isDesktop && (
        <>
          {/* @container: with large system text the bar is under 21rem (also 320px phones); the CTA then reads 出发 (icon hidden) instead of clipping. */}
          <div className="@container fixed inset-x-0 bottom-0 z-[1300] flex items-center gap-2.5 border-t border-line bg-white/96 px-4 pt-2.5 pb-[calc(10px+env(safe-area-inset-bottom))] backdrop-blur-md">
            {/* 地图切换放进底栏，不再浮在内容上方；收藏在顶部已有，底栏不重复。 */}
            <Button className="h-[50px] shrink-0 flex-col gap-0 px-3 text-xs" onClick={() => setMobileView(mapMode ? 'list' : 'map')} aria-pressed={mapMode}>
              {mapMode ? <List size={18} /> : <MapIcon size={18} />}
              {mapMode ? '列表' : '地图'}
            </Button>
            {canEdit ? (
              (() => {
                const alreadySaved =
                  !actions.saving && Number.isInteger(routebook.version) && routebook.version >= 1 && !/未保存/.test(actions?.syncLabel || '');
                return (
                  <Button
                    className="h-[50px] shrink-0 flex-col gap-0 px-3 text-xs"
                    onClick={actions.saveCurrentRoutebook}
                    disabled={actions.saving || alreadySaved}
                    aria-label={alreadySaved ? '已保存' : '保存到我的路书'}
                  >
                    <CloudUpload size={18} />
                    {actions.saving ? '保存中' : alreadySaved ? '已保存' : '保存'}
                  </Button>
                );
              })()
            ) : (
              <Button className="h-[50px] shrink-0 flex-col gap-0 px-3 text-xs" onClick={customize} aria-label="改成我的">
                <Copy size={18} />
                改成我的
              </Button>
            )}
            <MoreMenu
              actions={heroActions}
              onShare={openShare}
              onCustomize={customize}
              onRegenerate={regenerate}
              canEdit={canEdit}
              triggerClassName="h-[50px] w-auto flex-col gap-0 bg-canvas px-3 text-xs shadow-none [&_svg]:size-[18px]"
              triggerLabel="更多"
            />
            <Button
              variant="primary"
              size="lg"
              className="h-auto min-h-[54px] min-w-0 flex-1 leading-tight whitespace-normal @max-[21rem]:px-2 @max-[21rem]:[&_svg]:hidden"
              onClick={onStartTrip}
            >
              <Navigation /> <span className="@max-[21rem]:sr-only">开始出行</span>
              <span aria-hidden="true" className="hidden @max-[21rem]:inline">
                出发
              </span>
            </Button>
          </div>
        </>
      )}

      {replacingStop && (
        <ReplaceStopDialog
          stop={replacingStop}
          city={routebook.city}
          onSearch={actions.searchPlaceCandidates}
          onPick={async (poi) => {
            const id = replacingStop.id;
            setReplacingStop(null);
            await actions.replaceStopFromSearch(id, poi);
          }}
          onClose={() => setReplacingStop(null)}
        />
      )}
      {showAdjustChat && (
        <AdjustChatSheet
          routebook={routebook}
          activeDay={activeEntry?.day || activeDay}
          onClose={() => setShowAdjustChat(false)}
          handlers={{
            ...actions,
            openReplaceByName: (name, query) => {
              const stop = stops.find((s) => s.name === name);
              if (stop) setReplacingStop({ ...stop, _query: query });
            },
            removeStopByName: (name) => {
              const stop = stops.find((s) => s.name === name);
              if (stop) actions.removeStop(stop.id);
            },
            moveStopToDayByName: (name, targetDay) => {
              const stop = stops.find((s) => s.name === name);
              if (stop && targetDay) actions.moveStopToDayEnd(stop.id, targetDay);
            },
            onCustomize: regenerate
          }}
        />
      )}
      <PatchProposalDialog
        patchState={actions.patchState}
        onApply={(proposal) => actions.applyPatchProposal(proposal)}
        onDismiss={actions.clearPatchProposal}
      />
      <ConfirmDialog
        open={Boolean(dayAction)}
        title={dayAction?.type === 'merge' ? '合并行程日' : '删除这一天'}
        description={
          dayAction?.type === 'merge'
            ? `把 ${dayAction.fromDay} 的站点并进 ${dayAction.toDay}，并重排时间。`
            : deleteDayConfirmCopy(dayAction, dayEntries, stops)
        }
        confirmLabel={dayAction?.type === 'merge' ? '合并' : '删除'}
        danger={dayAction?.type === 'delete'}
        {
          /** @type {any} */ ...{ fallbackFocus: dayHeadingRef }
        }
        onCancel={() => setDayAction(null)}
        onConfirm={() => {
          const willCollapseMenu = days.length <= 2;
          if (dayAction?.type === 'delete') actions.deleteDay(dayAction.day);
          if (dayAction?.type === 'merge') actions.mergeDayInto(dayAction.fromDay, dayAction.toDay);
          setDayAction(null);
          if (willCollapseMenu) {
            const ensureFocus = () => {
              if (!document.activeElement || document.activeElement === document.body) {
                dayHeadingRef.current?.focus?.();
              }
            };
            window.requestAnimationFrame(ensureFocus);
            window.setTimeout(ensureFocus, 50);
          }
        }}
      />
      <Toast message={shareState} onDismiss={dismissToast} className="bottom-[calc(150px+env(safe-area-inset-bottom))] lg:bottom-8" />
      <Toast
        message={deletedStop ? `已删掉「${deletedStop.name}」` : ''}
        onDismiss={dismissDeleted}
        duration={8000}
        action={{ label: '撤销', onClick: undoDeletedStop }}
        className="bottom-[calc(88px+env(safe-area-inset-bottom))] lg:bottom-24"
      />

      <Suspense fallback={null}>
        {showShare && (
          <SharePreview
            routebook={{ ...routebook, confirmAcks: [...confirmAcks] }}
            onClose={() => setShowShare(false)}
            onShared={actions.handleShared}
            onConflictDraftSaved={() => onSaved?.()}
          />
        )}
        {showPrintSheet && <PrintItineraryDialog routebook={routebook} onClose={() => setShowPrintSheet(false)} />}
        {poiDetailStop && (
          <PoiDetail
            stop={poiDetailStop}
            routebook={routebook}
            products={productCards}
            onInspectStopProduct={handleInspectStopProduct}
            focusProducts={poiFocusProducts}
            enrichedClaims={enrichment.claimsFor(poiDetailStop)}
            onClose={() => {
              setPoiDetailStop(null);
              setPoiFocusProducts(false);
            }}
          />
        )}
        {editingStop && (
          <StopEditor
            stop={editingStop.stop}
            isNew={Boolean(editingStop.isNew)}
            routebook={routebook}
            onClose={() => setEditingStop(null)}
            onSave={actions.upsertStop}
          />
        )}
      </Suspense>
    </div>
  );
}

function dayLabel(stops, city, index) {
  const areas = [];
  stops.forEach((stop) => {
    const area = String(stop.area ?? '').trim();
    if (area && area !== city && !areas.includes(area)) areas.push(area);
  });
  if (areas.length) return areas.slice(0, 2).join(' · ');
  if (stops[0]?.name) return stops.length > 1 ? `${stops[0].name} 出发` : stops[0].name;
  return `第 ${index + 1} 天`;
}

function deleteDayConfirmCopy(dayAction, dayEntries, stops) {
  if (!dayAction?.day) return '';
  const entry = dayEntries?.find((item) => item.day === dayAction.day);
  const number = entry?.number || Number(String(dayAction.day).replace(/\D/g, '')) || 1;
  const count = (stops || []).filter((stop) => stop.day === dayAction.day).length;
  return `删掉第 ${number} 天的 ${count} 站？可以撤销。`;
}

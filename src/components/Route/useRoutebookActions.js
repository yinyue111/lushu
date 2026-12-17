import { useRef, useState } from 'react';
import { compactDays } from '../../lib/dayRepair.js';
import { curatedRoutes } from '../../lib/content.js';
import { coordinateForName, cityCenters, isValidCoordinate } from '../../lib/coordinates';
import { formatStayText } from '../../lib/routeMeta.js';
import { clickStorageKey, getStoredRoutebookById, saveFavorite, saveRoutebook, safeWriteJsonStorage } from '../../lib/storage';
import {
  copyRoutebookRemote,
  createFavorite,
  getJson,
  getRoutebookRemote,
  recheckOwnRoutebook,
  recordJourneyEvent,
  saveProfileAssets,
  saveRoutebookRemote,
  saveRoutebookVariant,
  sendRoutebookReminderEmail
} from '../../lib/api';
import { recheckSummaryText } from '../../lib/recheck';
import { profileRoutebookFields } from '../../lib/profile';
import { canonicalTelemetryRouteId, recordProductClick as recordProductClickTelemetry } from '../../lib/productTelemetry';
import { trackEvent } from '../../lib/betaTelemetry.js';
import { downloadTripIcs, readTripReminders, requestTripNotification } from '../../lib/reminders';
import { preserveRoutebookConflictDraft } from '../../lib/routebookConflict';
import { modeSlug, orderedDays, reorderStopsByMode, variantSummary } from '../../lib/routeModes';
import { retimeReorderedDays, shiftSubsequentDayTimes } from '../../lib/stopTiming';
import {
  adoptNewerServerVersionScalars,
  buildEditedMetrics,
  buildEditedValidations,
  calculateLocalTrustScore,
  coordinatesChanged,
  currentRoutebookVersion,
  hasUnsyncedLocalEdits,
  mergeServerClickIntoLocal,
  mergeServerDerivedRoutebookFields,
  safeReadClicks,
  stableStopId,
  stopKey
} from './routebookModel';
import { preserveUnaffectedRouteLegs } from '../../lib/routeLegEdits';
import {
  deleteDayStops,
  mergeDays,
  stripModelSupplementStops,
  replaceStopWithPoi,
  setStopTransportMode,
  snapshotStops,
  LEG_TRANSPORT_OPTIONS
} from '../../lib/routebookAdjust.js';
import { searchPois, proposeRoutebookPatch, applyRoutebookPatch } from '../../lib/api';

const LOCAL_ADJUST_NOTE = '本次未调用生成模型（0 Token）';

function editSnapshot(book) {
  return { ...snapshotStops(book), transportPreference: book.transportPreference };
}

function dayText(day) {
  return String(day).replace(/^Day\s*(\d+)$/i, '第 $1 天');
}

// 时间分隔符或前导零的变化不计入实际调整站数。
function timeKey(time) {
  return String(time ?? '')
    .match(/\d{1,2}:\d{2}/g)
    ?.map((clock) => clock.padStart(5, '0'))
    .join('-');
}

/**
 * All routebook mutations of the route page (edit, reorder, variants, save, copy,
 * favourite, reminders, product clicks, conflict recovery). Behaviour is unchanged
 * from the former RouteView; only the presentation moved out.
 */
export function useRoutebookActions({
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
}) {
  const [shareState, setShareState] = useState('');
  const [saving, setSaving] = useState(false);
  const [variantState, setVariantState] = useState('');
  const [adjustFeedback, setAdjustFeedback] = useState(/** @type {{ title: string, lines: string[], changed: boolean } | null} */ (null));
  const clearAdjustFeedback = () => setAdjustFeedback(null);
  const [recheckState, setRecheckState] = useState({ busy: false, message: '' });
  const routebookSyncSequenceRef = useRef(0);
  const cloudMutationQueueRef = useRef(Promise.resolve());
  // 本地是否有尚未同步到服务端的编辑（删除/拖拽/替换等只写 localStorage 的操作）。
  const localEditsDirtyRef = useRef(hasUnsyncedLocalEdits(routebook));
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const [syncLabel, setSyncLabel] = useState(() => (hasUnsyncedLocalEdits(routebook) ? '有改动未保存到云端' : '已保存'));
  const [undoEpoch, setUndoEpoch] = useState(0);
  const patchAbortRef = useRef(/** @type {AbortController | null} */ (null));
  const [patchState, setPatchState] = useState(
    /** @type {{ busy: boolean, message: string, proposal: any, beforeStops?: any[], scopeType?: string, peek?: any, failed?: boolean, startedAt?: number }} */ ({
      busy: false,
      message: '',
      proposal: null
    })
  );
  const latestRoutebookRef = useRef(routebook);
  latestRoutebookRef.current = routebook;
  const stops = routebook.stops ?? [];

  // base 默认取渲染闭包里的 routebook；异步回调（如改名坐标重校验）应显式传
  // latestRoutebookRef.current，避免用过期闭包覆盖用户后续编辑。
  function pushUndo(base = latestRoutebookRef.current) {
    clearAdjustFeedback();
    undoStackRef.current = [...undoStackRef.current.slice(-29), editSnapshot(base)];
    redoStackRef.current = [];
    setUndoEpoch((n) => n + 1);
  }

  function withDayNote(validations, note) {
    const list = (validations ?? []).filter((item) => item?.id !== 'day-count-compacted');
    return note ? [note, ...list].slice(0, 8) : list;
  }

  function updateRoutebook(nextStops, extra = {}, base = routebook, { recordUndo = true } = {}) {
    if (!canEdit) {
      setShareState('公开路线为只读，请先生成定制版再编辑');
      return;
    }
    if (recordUndo) pushUndo(latestRoutebookRef.current);
    // 删除/合并一天、AI 局部调整等都可能留下空的一天：统一收缩并顺延编号，不补站。
    const compacted = compactDays(
      nextStops.map((stop) => ({ ...stop, id: stableStopId(stop.id) })),
      extra.days ?? base.days
    );
    const normalizedStops = compacted.stops;
    const preservedLegs = extra.routeLegs ?? preserveUnaffectedRouteLegs(base.stops ?? [], normalizedStops, base.routeLegs ?? []);
    const next = {
      ...base,
      ...extra,
      stops: normalizedStops,
      // F12: only legs touched by this edit lose their road verification.
      routeLegs: preservedLegs,
      days: compacted.days,
      trustScore: calculateLocalTrustScore(normalizedStops),
      trustMeta: {
        predictionScore: calculateLocalTrustScore(normalizedStops),
        displayScore: null,
        source: 'prediction',
        label: '资料核对',
        sampleCount: base.trustMeta?.sampleCount ?? 0,
        aiWeight: 1,
        feedbackWeight: 0
      },
      metrics: buildEditedMetrics(normalizedStops, base.metrics, preservedLegs),
      validations: withDayNote(
        buildEditedValidations(normalizedStops, extra.validations ?? base.validations, extra.editReason, preservedLegs),
        compacted.validation
      ),
      provider: {
        ...(base.provider ?? {}),
        editedAt: new Date().toISOString()
      }
    };
    routebookSyncSequenceRef.current += 1;
    latestRoutebookRef.current = next;
    localEditsDirtyRef.current = true;
    setSyncLabel('有改动未保存到云端');
    setRoutebook(next);
    const localSaved = saveRoutebook(next);
    if (!localSaved) setShareState('本地存储失败，请保持当前页面并尽快重试保存');
    onSaved?.(next);
  }

  function removeStop(stopId) {
    const nextStops = stops.filter((stop) => stopKey(stop.id) !== stopKey(stopId));
    if (nextStops.length < 2) {
      setShareState('路书至少需要保留 2 个站点，无法继续删除');
      return;
    }
    updateRoutebook(nextStops);
  }

  /** V-U27: user-confirmed city change from the 「地点好像在 X」 prompt. Undoable like any edit. */
  function setCity(city) {
    const nextCity = String(city ?? '').trim();
    if (!nextCity) return;
    updateRoutebook(stops, { city: nextCity, suggestedCity: null, editReason: '改城市' });
    setShareState(`城市已改成「${nextCity}」`);
  }

  function setTravelDate(ymd) {
    const clean = String(ymd ?? '').trim();
    updateRoutebook(stops, {
      travelDate: clean,
      constraints: { ...(routebook.constraints ?? {}), date: clean },
      editReason: clean ? '设置出行日期' : '清空出行日期'
    });
    setShareState(clean ? `已按 ${clean} 自动排查闭馆与预约提醒` : '已清空出行日期');
  }

  function swapWholeDays(dayA, dayB) {
    if (!dayA || !dayB || dayA === dayB) return;
    const swapped = stops.map((stop) => {
      const day = stop.day || 'Day 1';
      if (day === dayA) return { ...stop, day: dayB };
      if (day === dayB) return { ...stop, day: dayA };
      return stop;
    });
    const dayOrder = routebook.days?.length ? routebook.days : [...new Set(stops.map((s) => s.day || 'Day 1'))];
    const ordered = dayOrder.flatMap((day) => swapped.filter((s) => (s.day || 'Day 1') === day));
    updateRoutebook(ordered, { editReason: `对调${dayA}与${dayB}` });
    setShareState(`已把 ${dayA} 与 ${dayB} 整天对调，避开闭馆日且保持同区顺路`);
  }

  function shiftDayTimesFrom(stopId, minStartMinutes) {
    const target = stops.find((item) => stopKey(item.id) === stopKey(stopId));
    const day = target?.day || activeDay || 'Day 1';
    const nextStops = shiftSubsequentDayTimes(stops, day, stopId, minStartMinutes);
    if (nextStops.every((item, idx) => item === stops[idx])) return;
    updateRoutebook(nextStops, { editReason: '顺延时间' });
    setShareState('已顺延后续站点时间');
  }

  function moveStop(stopId, direction) {
    const dayIndexes = stops.reduce((indexes, stop, index) => (stop.day === activeDay ? [...indexes, index] : indexes), []);
    const dayPosition = dayIndexes.findIndex((index) => stopKey(stops[index].id) === stopKey(stopId));
    const targetPosition = dayPosition + direction;
    if (dayPosition < 0 || targetPosition < 0 || targetPosition >= dayIndexes.length) return;
    const index = dayIndexes[dayPosition];
    const target = dayIndexes[targetPosition];
    const nextStops = [...stops];
    [nextStops[index], nextStops[target]] = [nextStops[target], nextStops[index]];
    updateRoutebook(retimeReorderedDays(nextStops, [activeDay]));
  }

  function moveStopBefore(sourceId, targetId) {
    if (!sourceId || !targetId || stopKey(sourceId) === stopKey(targetId)) return;
    const sourceIndex = stops.findIndex((stop) => stopKey(stop.id) === stopKey(sourceId));
    const targetIndex = stops.findIndex((stop) => stopKey(stop.id) === stopKey(targetId));
    if (sourceIndex < 0 || targetIndex < 0) return;
    const nextStops = [...stops];
    const [moved] = nextStops.splice(sourceIndex, 1);
    const nextTargetIndex = nextStops.findIndex((stop) => stopKey(stop.id) === stopKey(targetId));
    nextStops.splice(nextTargetIndex, 0, moved);
    setDraggedStopId(null);
    const sameDay = (moved.day || 'Day 1') === (nextStops[nextTargetIndex + 1]?.day || 'Day 1');
    updateRoutebook(sameDay ? retimeReorderedDays(nextStops, [moved.day || 'Day 1']) : nextStops, { editReason: '拖拽排序' });
  }

  function moveStopToDayEnd(sourceId, day) {
    if (!sourceId) return;
    const sourceIndex = stops.findIndex((stop) => stopKey(stop.id) === stopKey(sourceId));
    if (sourceIndex < 0) return;
    const lastDayIndex = stops.reduce((last, stop, index) => ((stop.day || 'Day 1') === day ? index : last), -1);
    setDraggedStopId(null);
    if (sourceIndex === lastDayIndex) return;
    const nextStops = [...stops];
    const [moved] = nextStops.splice(sourceIndex, 1);
    const insertIndex = nextStops.reduce((last, stop, index) => ((stop.day || 'Day 1') === day ? index : last), -1) + 1;
    nextStops.splice(insertIndex, 0, { ...moved, day });
    updateRoutebook(nextStops, { editReason: '拖拽排序' });
  }

  function upsertStop(nextStop) {
    const preparedId = stableStopId(nextStop.id);
    const existingStop = stops.find((stop) => stableStopId(stop.id) === preparedId);
    const isNew = !existingStop;
    const coordinatesEdited = isNew || coordinatesChanged(existingStop, nextStop);
    // 站点换名但坐标未被手动改动时，旧坐标不再可信：先乐观降级并暂停导航，
    // 随即异步调服务端 /pois/resolve 重校验；前端本地目录只作离线兜底提示，不再据此开导航。
    const renamed = !coordinatesEdited && String(existingStop?.name ?? '').trim() !== String(nextStop?.name ?? '').trim();
    const prepared = {
      ...nextStop,
      id: preparedId,
      // A stop the user adds or renames is theirs; the server keeps this unless it is renamed again.
      ...(isNew || renamed ? { provenance: { origin: 'user-added', name: String(nextStop?.name ?? '').trim() } } : {}),
      lat: Number(nextStop.lat) || cityCenters[routebook.city]?.lat || 35.8617,
      lng: Number(nextStop.lng) || cityCenters[routebook.city]?.lng || 104.1954,
      geoConfidence: coordinatesEdited ? 45 : Number(nextStop.geoConfidence) || 55,
      coordinateSystem: 'WGS84',
      ...(coordinatesEdited || renamed
        ? {
            coordinateSource: 'user-edit',
            coordinatePrecision: 'approximate',
            coordinateRadiusMeters: 1500,
            navigationDisabled: true
          }
        : {}),
      ...(renamed ? { geoConfidence: 30 } : {})
    };
    if (renamed) {
      setShareState(
        coordinateForName(prepared.name, routebook.city)
          ? `「${prepared.name}」位置待确认，导航先暂停；正在核对坐标`
          : `「${prepared.name}」位置待确认，导航先暂停；正在匹配可信坐标`
      );
    }
    const nextStops = isNew ? [...stops, prepared] : stops.map((stop) => (stableStopId(stop.id) === prepared.id ? prepared : stop));
    updateRoutebook(nextStops, { editReason: isNew ? '添加站点' : '替换站点' });
    setActiveDay(prepared.day || activeDay);
    setSelectedId(prepared.id);
    setEditingStop(null);
    // A replaced or added stop is re-located with AMap POI search on the server and only the
    // legs touching it are re-verified; offline/failure falls back to the local POI catalog.
    if (renamed || isNew) {
      recheckRoute({ auto: true, stopIds: [prepared.id] }).then((result) => {
        if (renamed && result !== 'done') resolveRenamedStopCoordinate(prepared);
      });
    }
  }

  /**
   * @param {{ auto?: boolean, stopIds?: string[] }} [options]
   * @returns {Promise<'done' | 'skipped' | 'failed'>}
   */
  async function recheckRoute({ auto = false, stopIds } = {}) {
    const start = latestRoutebookRef.current;
    if (!canEdit || (start?.publishStatus || 'draft') !== 'draft') {
      if (!auto) setRecheckState({ busy: false, message: '已提交或已公开的路书由运营重新核对道路' });
      return 'skipped';
    }
    setRecheckState({ busy: true, message: auto ? '正在为新站点重新定位并核对相关道路…' : '正在重新定位待确认站点并核对道路…' });
    // The server re-checks its own copy, so local edits are synced first.
    if (localEditsDirtyRef.current || !Number.isInteger(currentRoutebookVersion(start))) {
      const saved = await saveCurrentRoutebook();
      if (saved?.status !== 'saved') {
        setRecheckState({ busy: false, message: '路书还没同步到云端，暂时无法核对道路；同步后可再试' });
        return 'failed';
      }
    }
    const current = latestRoutebookRef.current;
    const operationSequence = ++routebookSyncSequenceRef.current;
    const expectedVersion = currentRoutebookVersion(current);
    try {
      const data = await recheckOwnRoutebook(current.publicId || current.id, {
        ...profileRoutebookFields(profile),
        editToken: current.editToken,
        ...(stopIds?.length ? { stopIds } : {}),
        ...(expectedVersion != null ? { expectedVersion } : {})
      });
      if (routebookSyncSequenceRef.current !== operationSequence) {
        adoptNewerServerVersionScalars(latestRoutebookRef.current, data.routebook);
        setRecheckState({ busy: false, message: '道路已核对，但页面已有新的编辑；保存后可再次核对' });
        return 'failed';
      }
      const next = { ...data.routebook, ...profileRoutebookFields(profile), editToken: data.routebook.editToken || current.editToken };
      latestRoutebookRef.current = next;
      localEditsDirtyRef.current = false;
      setRoutebook(next);
      saveRoutebook(next);
      onSaved?.(next);
      setRecheckState({ busy: false, message: recheckSummaryText(data.recheck) });
      return 'done';
    } catch (error) {
      if (error?.status === 409 && error?.code !== 'ROUTEBOOK_RECHECK_DRAFT_ONLY') {
        setRecheckState({ busy: false, message: await refreshAfterVersionConflict(error, '路线没查成', current, operationSequence) });
      } else {
        setRecheckState({ busy: false, message: recheckSummaryText(null, error) });
      }
      return 'failed';
    }
  }

  // 改名站点走服务端可信 POI 目录（seed + 运营 approved）重校验：
  // 命中则升级为服务端坐标并恢复导航；请求失败或未命中时静默保持降级。
  async function resolveRenamedStopCoordinate(stop) {
    const stopId = stopKey(stop?.id);
    const name = String(stop?.name ?? '').trim();
    const city = String(latestRoutebookRef.current?.city ?? routebook.city ?? '').trim();
    if (!stopId || !name) return;
    try {
      const data = await getJson(`/pois/resolve?city=${encodeURIComponent(city)}&name=${encodeURIComponent(name)}`);
      const poi = data?.poi;
      if (!poi?.matched || !isValidCoordinate(Number(poi.lat), Number(poi.lng))) return;
      const current = latestRoutebookRef.current;
      const currentStops = Array.isArray(current?.stops) ? current.stops : [];
      const target = currentStops.find((item) => stopKey(item.id) === stopId);
      // 等待期间站点被删除、再次改名或手动改过坐标时放弃升级，避免覆盖后续编辑。
      if (!target || String(target.name ?? '').trim() !== name || target.coordinateSource !== 'user-edit' || target.navigationDisabled !== true) return;
      const upgradedStops = currentStops.map((item) =>
        stopKey(item.id) === stopId
          ? {
              ...item,
              lat: Number(poi.lat),
              lng: Number(poi.lng),
              geoConfidence: Number(poi.geoConfidence) || 88,
              coordinateSource: String(poi.coordinateSource || 'known-poi'),
              coordinatePrecision: 'exact',
              coordinateRadiusMeters: 0,
              navigationDisabled: false
            }
          : item
      );
      updateRoutebook(upgradedStops, { editReason: '坐标重新核对' }, current);
      setShareState(`「${name}」已匹配平台可信坐标，已更新定位并恢复导航`);
    } catch {
      // 解析失败静默保持降级：站点仍标记「坐标待确认」，用户可手动修正坐标。
    }
  }

  // 一键重排：先本地即时重排（离线可用、不会被服务端旧数据覆盖），再后台保存为服务端变体。
  function applyModeReorder(mode) {
    if (!canEdit) {
      setShareState('公开路线为只读，请先生成定制版再编辑');
      return;
    }
    const nextStops = reorderByMode(mode);
    if (!nextStops?.length) return;
    trackEvent('ai_adjust_apply', modeSlug(mode));
    createVariantByMode(mode, nextStops);
  }

  function updateTransitWindow(patch = {}) {
    const nextConstraints = {
      ...(routebook.constraints ?? {}),
      ...(patch.arrivalTime !== undefined ? { arrivalTime: patch.arrivalTime } : {}),
      ...(patch.arrivalHub !== undefined ? { arrivalHub: patch.arrivalHub } : {}),
      ...(patch.departureTime !== undefined ? { departureTime: patch.departureTime } : {}),
      ...(patch.departureHub !== undefined ? { departureHub: patch.departureHub } : {})
    };
    let nextStops = stops;
    if (patch.arrivalTime) {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(patch.arrivalTime));
      const arrMin = m ? Number(m[1]) * 60 + Number(m[2]) : null;
      const firstDay = (routebook.days ?? ['Day 1'])[0] || 'Day 1';
      const firstDayStop = stops.find((s) => (s.day || 'Day 1') === firstDay);
      if (arrMin != null && firstDayStop) {
        nextStops = shiftSubsequentDayTimes(stops, firstDay, firstDayStop.id, arrMin + 45);
      }
    }
    updateRoutebook(nextStops, { constraints: nextConstraints, editReason: '更新时间窗' });
    trackEvent('time_window_set', 'adjust');
    setShareState('已更新首末日车次时间窗，并同步核对站点时间');
  }

  function shiftDayStart(deltaMinutes = 60, targetDay = undefined) {
    if (!canEdit) return;
    setShareState('');
    const title = deltaMinutes >= 0 ? '晚点出发' : '早点出发';
    const dayList = targetDay
      ? [targetDay]
      : Array.isArray(routebook.days) && routebook.days.length
        ? routebook.days
        : [...new Set(stops.map((s) => s.day || 'Day 1'))];
    let working = stops;
    const lines = [];
    for (const day of dayList) {
      const firstIndex = working.findIndex((s) => (s.day || 'Day 1') === day);
      const firstStop = working[firstIndex];
      if (!firstStop) continue;
      const m = /^(\d{1,2}):(\d{2})/.exec(String(firstStop.time ?? '').trim());
      if (!m || Number(m[1]) >= 24 || Number(m[2]) >= 60) continue;
      const curMin = Number(m[1]) * 60 + Number(m[2]);
      const nextMin = Math.max(7 * 60, Math.min(14 * 60, curMin + deltaMinutes));
      if (!deltaMinutes || (deltaMinutes > 0 ? nextMin <= curMin : nextMin >= curMin)) continue;
      let shifted;
      if (deltaMinutes >= 0) {
        shifted = shiftSubsequentDayTimes(working, day, firstStop.id, nextMin);
      } else {
        const diff = nextMin - curMin;
        shifted = working.map((s) => {
          if ((s.day || 'Day 1') !== day) return s;
          const shiftedTime = String(s.time ?? '').replace(/(\d{1,2}):(\d{2})/g, (_all, hh, mm) => {
            const total = Math.max(6 * 60, Math.min(23 * 60 + 30, Number(hh) * 60 + Number(mm) + diff));
            return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
          });
          return shiftedTime !== s.time ? { ...s, time: shiftedTime } : s;
        });
      }
      const firstAfter = shifted[firstIndex];
      if (timeKey(firstAfter.time) === timeKey(firstStop.time)) continue;
      let affected = 0;
      working = shifted.map((stop, index) => {
        if (stop === working[index] || timeKey(stop.time) === timeKey(working[index].time)) return working[index];
        affected++;
        return stop;
      });
      lines.push(`${dayText(day)}首站 ${firstStop.time} → ${firstAfter.time}，共调整 ${affected} 站`);
    }
    if (!lines.length) {
      setAdjustFeedback({ title, lines: ['首站时间暂时无法继续调整，未改动路线与时间'], changed: false });
      return;
    }
    updateRoutebook(working, { editReason: title });
    setAdjustFeedback({ title, lines: [...lines, LOCAL_ADJUST_NOTE], changed: true });
  }

  function reorderByMode(mode) {
    const reordered = reorderStopsByMode(stops, mode, {
      preferredDays: routebook.days,
      constraints: routebook.constraints,
      city: routebook.city
    });
    const days = orderedDays(reordered, routebook.days);
    let movedCount = 0;
    let firstMove = '';
    const changedDays = [];
    for (const day of days) {
      const before = stops.filter((s) => (s.day || 'Day 1') === day);
      const after = reordered.filter((s) => (s.day || 'Day 1') === day);
      const previousCount = movedCount;
      after.forEach((stop, index) => {
        const prev = before[index];
        if (stop === prev || (prev && stopKey(stop.id) && stopKey(stop.id) === stopKey(prev.id))) return;
        if (!firstMove) firstMove = prev ? `${dayText(day)}第 ${index + 1} 站：${prev.name} → ${stop.name}` : `${dayText(day)}新增：${stop.name}`;
        movedCount++;
      });
      if (movedCount > previousCount || before.length !== after.length) changedDays.push(day);
    }
    if (changedDays.length === 0) {
      const message = '当前顺序已符合该偏好，未改动路线与时间';
      setAdjustFeedback({ title: mode, lines: [message], changed: false });
      setShareState(message);
      return null;
    }
    const nextStops = retimeReorderedDays(reordered, changedDays, {
      constraints: routebook.constraints,
      allDays: routebook.days
    });
    updateRoutebook(nextStops, {
      editReason: `${mode}重排`,
      validations: [
        {
          id: `mode-${Date.now()}`,
          label: `${mode}重排`,
          state: '已应用',
          detail: `已按${mode}偏好重排（保留正餐时段与首末日车站衔接），仍需出发前复核营业时间和交通。`
        },
        ...(routebook.validations ?? []).slice(0, 5)
      ]
    });
    setAdjustFeedback({
      title: `${mode} · 已调整 ${changedDays.length} 天，移动 ${movedCount} 站`,
      lines: [firstMove, LOCAL_ADJUST_NOTE],
      changed: true
    });
    return nextStops;
  }

  /**
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  function enqueueCloudMutation(fn) {
    const task = cloudMutationQueueRef.current.catch(() => {}).then(fn);
    cloudMutationQueueRef.current = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  async function createVariantByMode(mode, presetStops = null) {
    const enqueuedSeq = routebookSyncSequenceRef.current;
    setVariantState('正在保存变体…');
    return enqueueCloudMutation(async () => {
      // 若排队期间用户又点了另一个重排模式，跳过中间过期变体请求，只提交最后一次。
      if (routebookSyncSequenceRef.current > enqueuedSeq) return;
      if (localEditsDirtyRef.current) {
        const saveResult = await saveCurrentRoutebookInternal();
        if (saveResult?.status !== 'saved') {
          const reason =
            saveResult?.status === 'conflict'
              ? '云端版本冲突，待提交内容已按保存提示保留'
              : saveResult?.status === 'stale'
                ? '保存响应已过期（页面已有后续操作）'
                : '改动还没同步到云端';
          setVariantState(`${mode}版已在本机重排生效；${reason}，同步成功后可再试云端变体`);
          return;
        }
      }
      const base = latestRoutebookRef.current;
      const operationSequence = ++routebookSyncSequenceRef.current;
      const reordered =
        Array.isArray(presetStops) && presetStops.length
          ? presetStops
          : reorderStopsByMode(base.stops ?? [], mode, {
              preferredDays: base.days,
              constraints: base.constraints,
              city: base.city
            });
      const days = orderedDays(reordered, base.days);
      const changedDays = days.filter((day) => {
        const beforeIds = (base.stops ?? []).filter((s) => (s.day || 'Day 1') === day).map((s) => stopKey(s.id));
        const afterIds = reordered.filter((s) => (s.day || 'Day 1') === day).map((s) => stopKey(s.id));
        return beforeIds.length !== afterIds.length || beforeIds.some((id, idx) => id !== afterIds[idx]);
      });
      const nextStops = changedDays.length
        ? retimeReorderedDays(reordered, changedDays, {
            constraints: base.constraints,
            allDays: base.days
          })
        : reordered;
      const preservedLegs = preserveUnaffectedRouteLegs(base.stops ?? [], nextStops, base.routeLegs ?? []);
      const variant = {
        id: `${modeSlug(mode)}-${Date.now()}`,
        mode,
        label: `${mode}版`,
        summary: variantSummary(mode),
        stops: nextStops,
        metrics: buildEditedMetrics(nextStops, base.metrics, preservedLegs),
        validations: buildEditedValidations(nextStops, base.validations, `${mode}变体`, preservedLegs),
        createdAt: new Date().toISOString()
      };
      const localNext = {
        ...base,
        variants: [variant, ...(base.variants ?? []).filter((item) => item.mode !== mode)].slice(0, 8),
        activeVariantId: variant.id
      };
      try {
        const routeId = base.publicId || base.id;
        if (!routeId) throw new Error('当前路书还没有 publicId，请先保存路书');
        const expectedVersion = currentRoutebookVersion(base);
        const data = await saveRoutebookVariant(routeId, {
          variant,
          editToken: base.editToken,
          ...profileRoutebookFields(profile),
          ...(expectedVersion != null ? { expectedVersion } : {})
        });
        if (routebookSyncSequenceRef.current !== operationSequence) {
          adoptNewerServerVersionScalars(latestRoutebookRef.current, data.routebook);
          setVariantState(`${data.variant.label}已存到云端；你后来的改动没有被覆盖。`);
          return;
        }
        const merged = mergeServerDerivedRoutebookFields(latestRoutebookRef.current, data.routebook);
        latestRoutebookRef.current = merged;
        setRoutebook(merged);
        const localSaved = saveRoutebook(merged);
        onSaved?.(merged);
        setVariantState(localSaved ? `已保存 ${data.variant.label}` : '已存到云端，但这台设备没存上');
      } catch (error) {
        if (error?.status === 409) {
          // 同一账号连续快速操作引发版本号滞后时，先拉一次最新版本号静默重试一次，避免误生「冲突副本」。
          const routeId = base.publicId || base.id;
          const refreshedRemote = routeId ? await getRoutebookRemote(routeId).catch(() => null) : null;
          const remoteRb = refreshedRemote?.routebook;
          const nextVer = currentRoutebookVersion(remoteRb);
          if (remoteRb && nextVer != null && (remoteRb.profileId === profile.id || remoteRb.ownerAccessVerified)) {
            try {
              const retried = await saveRoutebookVariant(routeId, {
                variant,
                editToken: remoteRb.editToken || base.editToken,
                ...profileRoutebookFields(profile),
                expectedVersion: nextVer
              });
              const merged = mergeServerDerivedRoutebookFields(latestRoutebookRef.current, retried.routebook);
              latestRoutebookRef.current = merged;
              setRoutebook(merged);
              saveRoutebook(merged);
              onSaved?.(merged);
              setVariantState(`已保存 ${retried.variant.label}`);
              return;
            } catch {
              // 重试仍冲突才走冲突副本保护
            }
          }
          setVariantState(await refreshAfterVersionConflict(error, `${variant.label}未保存`, localNext, operationSequence));
          return;
        }
        if (routebookSyncSequenceRef.current !== operationSequence) return;
        latestRoutebookRef.current = localNext;
        localEditsDirtyRef.current = true;
        setRoutebook(localNext);
        const localSaved = saveRoutebook(localNext);
        if (localSaved) onSaved?.(localNext);
        setVariantState(
          localSaved ? `${variant.label}只存在这台设备上，云端同步失败：${error.message}` : `${variant.label}没存上（这台设备和云端都失败）：${error.message}`
        );
      }
    });
  }

  function applyVariant(variant) {
    if (!variant?.stops?.length) return;
    updateRoutebook(variant.stops, {
      activeVariantId: variant.id,
      editReason: `应用${variant.label}`,
      variants: routebook.variants,
      validations: [
        { id: `variant-apply-${variant.id}`, label: '路线变体', state: '已应用', detail: `${variant.label}已成为当前主路线，可继续编辑、保存和分享。` },
        ...(variant.validations ?? routebook.validations ?? []).slice(0, 6)
      ]
    });
    setVariantState(`已应用 ${variant.label}`);
  }

  function saveCurrentRoutebook() {
    return enqueueCloudMutation(() => saveCurrentRoutebookInternal());
  }

  // 返回结构化结果 { status: 'saved'|'conflict'|'stale'|'error', routebook }，
  // 供 createVariantByMode 等后续动作按真实保存结果决定是否继续。
  async function saveCurrentRoutebookInternal() {
    const operationSequence = ++routebookSyncSequenceRef.current;
    // 用最新引用而非渲染闭包，保证同一事件里“先本地重排、再保存”能提交刚更新的 stops。
    const current = latestRoutebookRef.current;
    setSaving(true);
    setShareState('');
    try {
      let data;
      try {
        data = await saveRoutebookRemote({ ...current, ...profileRoutebookFields(profile) });
      } catch (firstError) {
        const routeId = current?.publicId || current?.id;
        if (firstError?.status === 409 && routeId) {
          const remoteRes = await getRoutebookRemote(routeId).catch(() => null);
          const remoteRb = remoteRes?.routebook;
          const remoteVer = currentRoutebookVersion(remoteRb);
          if (remoteRb && remoteVer != null && (remoteRb.profileId === profile.id || remoteRb.ownerAccessVerified)) {
            data = await saveRoutebookRemote({
              ...latestRoutebookRef.current,
              ...profileRoutebookFields(profile),
              editToken: remoteRb.editToken || current.editToken,
              version: remoteVer,
              expectedVersion: remoteVer
            });
          } else {
            throw firstError;
          }
        } else {
          throw firstError;
        }
      }
      // 保留本地所有权与凭证：未注册用户被服务端匿名化时，本机存档不被洗掉所有权。
      const next = {
        ...data.routebook,
        ...profileRoutebookFields(profile),
        editToken: data.routebook.editToken || current.editToken,
        shareUrl: data.shareUrl
      };
      if (routebookSyncSequenceRef.current !== operationSequence) {
        // seq 不匹配丢弃整份响应，但把单调版本标量合入最新引用，避免后续保存必 409。
        adoptNewerServerVersionScalars(latestRoutebookRef.current, data.routebook);
        setShareState('已存到云端；你后来的改动没有被覆盖。');
        return { status: 'stale', routebook: next };
      }
      latestRoutebookRef.current = next;
      localEditsDirtyRef.current = false;
      setSyncLabel('已保存到云端');
      setRoutebook(next);
      const localSaved = saveRoutebook(next);
      onSaved?.(next);
      recordJourneyEvent('routebook-save', next, profile.id).catch(() => {});
      const anonymousNote = data.routebook?.profileId === 'anonymous' ? '；云端暂存为匿名草稿，同步身份后可关联到你的账号' : '';
      setShareState(
        localSaved
          ? data.shareUrl
            ? `已保存并发布，H5 分享页：${new URL(data.shareUrl, window.location.origin).toString()}${anonymousNote}`
            : `已保存为草稿，点「分享」可以申请公开${anonymousNote}`
          : `已存到云端，但这台设备没存上${anonymousNote}`
      );
      return { status: 'saved', routebook: next };
    } catch (error) {
      if (error?.status === 409) {
        setShareState(await refreshAfterVersionConflict(error, '本次保存未提交', current, operationSequence));
        return { status: 'conflict', routebook: current };
      }
      if (routebookSyncSequenceRef.current !== operationSequence) return { status: 'stale', routebook: current };
      const localSaved = saveRoutebook(current);
      if (localSaved) onSaved?.(current);
      setShareState(localSaved ? `已存在这台设备上，云端没存上：${error.message}` : `没存上（这台设备和云端都失败）：${error.message}`);
      return { status: 'error', routebook: current };
    } finally {
      setSaving(false);
    }
  }

  async function copyRoute() {
    const dayOrder = Array.isArray(routebook.days) && routebook.days.length ? routebook.days : [...new Set(stops.map((s) => s.day || 'Day 1'))];
    const multiDay = dayOrder.length > 1;
    const stopBlocks = dayOrder
      .map((day) => {
        const dayStops = stops.filter((s) => (s.day || 'Day 1') === day);
        if (!dayStops.length) return '';
        const lines = dayStops.map((stop, idx) => {
          const stay = formatStayText(stop.stay);
          const parts = [`${idx + 1}. ${stop.time ? `${stop.time} ` : ''}${stop.name}`, stay, stop.cost].filter(Boolean);
          return parts.join('｜');
        });
        return multiDay ? `【${day}】\n${lines.join('\n')}` : lines.join('\n');
      })
      .filter(Boolean)
      .join('\n\n');
    const text = [routebook.title, routebook.summary, '', stopBlocks]
      .filter((v) => v !== undefined)
      .join('\n')
      .trim();
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
    } catch {
      setShareState('浏览器未允许自动复制，请在分享预览中选择路线摘要手动复制');
      return;
    }
    const routeId = routebook.publicId || routebook.id;
    const isPubliclyListed = Boolean(routeId) && (['published', 'featured'].includes(routebook.publishStatus) || curatedRoutes.some((r) => r.id === routeId));
    if (!isPubliclyListed) {
      setShareState('已复制路线文本');
      return;
    }
    try {
      const data = await copyRoutebookRemote(routeId, {
        profileId: profile.id,
        surface: 'route-copy-button',
        routeTitle: routebook.title,
        city: routebook.city,
        creatorId: routebook.creator?.id
      });
      const copied = data.routebook || {};
      const next = {
        ...routebook,
        copyCount: copied.copyCount ?? data.copyCount ?? routebook.copyCount ?? 0,
        provider: {
          ...(routebook.provider ?? {}),
          copiedAt: copied.provider?.copiedAt ?? new Date().toISOString()
        }
      };
      setRoutebook(next);
      // 与 App handleOpenBook 同口径：浏览他人公开路线且本地无存档时只展示不落库，
      // 避免复制计数把别人的路书写进「我的路书」。
      const ownedByProfile = next.profileId === profile.id || next.creator?.id === profile.id;
      const storedLocally = Boolean(getStoredRoutebookById(routeId));
      if (ownedByProfile || storedLocally) {
        saveRoutebook(next);
        onSaved?.(next);
      }
      setShareState(`已复制路线文本，并记录第 ${next.copyCount ?? 1} 次复制`);
    } catch {
      setShareState('已复制路线文本');
    }
  }

  function recordProductClick(item) {
    if (!item?.url) return;
    const isSeedCard = !item.analyticsReady;
    const payload = {
      ...item,
      productId: item.id || `${item.provider}-${item.title}`,
      profileId: profile.id,
      routeId: canonicalTelemetryRouteId(routebook),
      routeTitle: routebook.title,
      city: routebook.city,
      creatorId: routebook.creator?.id,
      source: 'route',
      surface: 'route-products',
      sourcePosition: 'route-products',
      ...(isSeedCard ? { linkType: 'seed-search' } : {}),
      clickedAt: new Date().toISOString()
    };
    if (isSeedCard) {
      // 种子/兜底卡也上报点击归因（linkType 标记 seed-search），失败静默；打开链接行为不变。
      setShareState('已打开外部搜索');
      recordProductClickTelemetry(payload)
        .then((data) => {
          if (data?.click) mergeServerClickIntoLocal(payload, data.click, profile.id);
        })
        .catch(() => {});
      window.open(item.url, '_blank', 'noopener,noreferrer');
      return;
    }
    const existing = safeReadClicks();
    const localStored = safeWriteJsonStorage(clickStorageKey(profile.id), [payload, ...existing].slice(0, 100));
    setShareState(localStored ? `已打开${item.type}链接` : `已打开${item.type}链接，正在记录这次点击`);
    recordProductClickTelemetry(payload)
      .then((data) => {
        // 把服务端 click 行（含 id/createdAt）回写本地，保证“我的页”本地/服务端去重键一致。
        if (data?.click) mergeServerClickIntoLocal(payload, data.click, profile.id);
        if (!localStored) setShareState(`已打开${item.type}链接`);
      })
      .catch(() => {
        if (!localStored) setShareState('链接已打开，但这次点击没记下来');
      });
    window.open(item.url, '_blank', 'noopener,noreferrer');
  }

  async function refreshCompanionFeedback() {
    const routeId = routebook.publicId || routebook.id;
    if (!canEdit || !routeId) return false;
    try {
      const { routebook: remote, offlineCache } = await getRoutebookRemote(routeId);
      const latest = latestRoutebookRef.current;
      if ((latest?.publicId || latest?.id) !== routeId) return false;
      if (offlineCache) {
        setShareState('当前只能读取离线记录，联网后再刷新同行反馈');
        return false;
      }
      const hasCompanions = Array.isArray(remote?.companions);
      const hasLedger = remote?.expenseLedger != null && typeof remote.expenseLedger === 'object';
      if (!hasCompanions && !hasLedger) {
        setShareState('暂时没有新的同行反馈，已保留当前内容');
        return false;
      }
      // 读取期间可能有新的本地编辑。只在同一本路书的最新状态上合并同行字段。
      setRoutebook((current) => {
        if (!current || (current.publicId || current.id) !== routeId) return current;
        return {
          ...current,
          ...(hasCompanions ? { companions: remote.companions } : {}),
          ...(hasLedger ? { expenseLedger: remote.expenseLedger } : {})
        };
      });
      setShareState(hasCompanions ? `已刷新同行反馈，当前 ${remote.companions.length} 人参与` : '已刷新同行账单');
      return true;
    } catch {
      setShareState('暂时没能刷新同行反馈，已保留当前内容，稍后再试');
      return false;
    }
  }

  async function favoriteRoute() {
    const payload = {
      profileId: profile.id,
      routeId: routebook.publicId || routebook.id,
      routeTitle: routebook.title,
      city: routebook.city,
      creatorId: routebook.creator?.id,
      source: 'route-view'
    };
    const localFavorite = saveFavorite(payload, profile.id);
    try {
      const data = await createFavorite(payload);
      saveFavorite(data.favorite || localFavorite, profile.id);
      setShareState('已收藏到我的资产');
    } catch (error) {
      setShareState(`已收藏在这台设备上，云端同步失败：${error.message}`);
    }
  }

  async function saveTripReminder() {
    const result = await requestTripNotification(routebook);
    if (!result.ok) {
      setShareState(result.reason);
      return;
    }
    if (profile?.profileAccessToken || profile?.accountUserId) {
      saveProfileAssets(profile.id, { tripReminders: readTripReminders() }).catch(() => {});
    }
    const ics = downloadTripIcs(routebook);
    setShareState(ics.ok ? `${result.reason || '已保存提醒'}，并已下载日历文件` : result.reason || ics.reason);
  }

  async function sendEmailReminder() {
    const routeId = routebook?.publicId || routebook?.id;
    if (!routeId) {
      setShareState('请先保存路书再发送邮件备忘');
      return;
    }
    try {
      const res = await sendRoutebookReminderEmail(routeId);
      setShareState(`已将出发准备备忘发送至 ${res?.sentTo || '绑定邮箱'}`);
    } catch (error) {
      setShareState(error?.message || '邮件发送失败，可使用日历提醒');
    }
  }

  function handleShared(nextRoutebook) {
    // 保留本地所有权与凭证，防止服务端匿名化响应洗掉本机存档的归属。
    const next = {
      ...nextRoutebook,
      ...profileRoutebookFields(profile),
      editToken: nextRoutebook?.editToken || latestRoutebookRef.current?.editToken
    };
    routebookSyncSequenceRef.current += 1;
    latestRoutebookRef.current = next;
    localEditsDirtyRef.current = false;
    setRoutebook(next);
    if (!saveRoutebook(next)) {
      setShareState(['published', 'featured'].includes(next.publishStatus) ? '路书已发布，但这台设备没存上' : '已读取云端最新版本，但这台设备没存上');
    }
    onSaved?.(next);
  }

  async function refreshAfterVersionConflict(error, actionLabel, pendingSnapshot, operationSequence) {
    const conflictCopy = preserveRoutebookConflictDraft(pendingSnapshot, actionLabel);
    if (conflictCopy.saved) onSaved?.(conflictCopy.draft);
    const recoveryText = conflictCopy.saved
      ? `待提交内容已保留为“${conflictCopy.draft.title}”，可在“我的”中继续编辑。`
      : '冲突副本未能写入本地存储，请暂时不要关闭当前页面。';
    if (routebookSyncSequenceRef.current !== operationSequence) {
      return `${actionLabel}：当前页面已有后续操作，未启动旧版本刷新。${recoveryText}`;
    }
    const routeId = pendingSnapshot?.publicId || pendingSnapshot?.id;
    const fallbackVersion = Number.isInteger(error?.currentVersion) ? error.currentVersion : null;
    if (!routeId) return `${actionLabel}：版本已变化，请重新打开路书后再试。${recoveryText}`;
    const refreshSequence = ++routebookSyncSequenceRef.current;
    const routebookBeforeRefresh = latestRoutebookRef.current;
    try {
      const data = await getRoutebookRemote(routeId);
      if (!data?.routebook) throw new Error('云端没有返回路书');
      if (routebookSyncSequenceRef.current !== refreshSequence || latestRoutebookRef.current !== routebookBeforeRefresh) {
        return `${actionLabel}：刷新时你又改了内容，已保留你的改动。${recoveryText}`;
      }
      // 应用服务端版本时保留本地所有权与凭证，避免匿名化响应洗掉本机归属。
      const refreshed = {
        ...data.routebook,
        ...profileRoutebookFields(profile),
        editToken: data.routebook.editToken || routebookBeforeRefresh?.editToken
      };
      latestRoutebookRef.current = refreshed;
      localEditsDirtyRef.current = false;
      setRoutebook(refreshed);
      const localSaved = saveRoutebook(refreshed);
      onSaved?.(refreshed);
      const latestVersion = currentRoutebookVersion(refreshed) ?? fallbackVersion;
      return `${actionLabel}：云端${latestVersion != null ? `已更新到 v${latestVersion}` : '版本已更新'}，${localSaved ? '已刷新为最新内容' : '最新内容已读取但本地存储失败'}。${recoveryText}`;
    } catch (refreshError) {
      return `${actionLabel}：云端${fallbackVersion != null ? `已更新到 v${fallbackVersion}` : '版本已更新'}，自动刷新失败（${refreshError.message}）。${recoveryText}`;
    }
  }

  function undoEdit() {
    clearAdjustFeedback();
    const prev = undoStackRef.current.pop();
    if (!prev) {
      setShareState('没有可撤销的步骤');
      return;
    }
    redoStackRef.current.push(editSnapshot(latestRoutebookRef.current));
    setUndoEpoch((n) => n + 1);
    updateRoutebook(
      prev.stops,
      {
        days: prev.days,
        routeLegs: prev.routeLegs,
        validations: prev.validations,
        activeVariantId: prev.activeVariantId,
        transportPreference: prev.transportPreference,
        editReason: '撤销'
      },
      latestRoutebookRef.current,
      { recordUndo: false }
    );
    setShareState('已撤销上一步');
  }

  function redoEdit() {
    clearAdjustFeedback();
    const next = redoStackRef.current.pop();
    if (!next) {
      setShareState('没有可重做的步骤');
      return;
    }
    pushUndo(latestRoutebookRef.current);
    setUndoEpoch((n) => n + 1);
    updateRoutebook(
      next.stops,
      {
        days: next.days,
        routeLegs: next.routeLegs,
        validations: next.validations,
        activeVariantId: next.activeVariantId,
        transportPreference: next.transportPreference,
        editReason: '重做'
      },
      latestRoutebookRef.current,
      { recordUndo: false }
    );
    setShareState('已重做');
  }

  function deleteDay(day) {
    const result = deleteDayStops(stops, day);
    if (!result.ok) {
      setShareState(result.reason === 'min-stops' ? '路书至少保留 2 个站点，无法删除这一天' : '这一天没有站点可删');
      return;
    }
    updateRoutebook(result.stops, { editReason: `删除${day}` });
    setShareState(`已删除 ${day}（${result.removed} 站）`);
    if (activeDay === day) setActiveDay(result.stops[0]?.day || 'Day 1');
  }

  function mergeDayInto(fromDay, toDay) {
    const result = mergeDays(stops, fromDay, toDay);
    if (!result.ok) {
      setShareState('无法合并这两天');
      return;
    }
    updateRoutebook(result.stops, { editReason: `合并${fromDay}到${toDay}` });
    setShareState(`已把 ${fromDay} 的 ${result.moved} 站并进 ${toDay}`);
    setActiveDay(toDay);
  }

  function stripModelStops() {
    const result = stripModelSupplementStops(stops);
    if (result.skipped) {
      setShareState(result.reason === 'no-guide-anchor' ? '整条路线都是 AI 排的，没有可保留的攻略站' : '去掉后少于 2 站，请手动删');
      return;
    }
    updateRoutebook(result.stops, { editReason: '去掉 AI 加的站' });
    setShareState(`已去掉 ${result.removed} 个 AI 加的站，可撤销`);
  }

  async function replaceStopFromSearch(stopId, poi) {
    const result = replaceStopWithPoi(stops, stopId, poi, { city: routebook.city });
    if (!result.ok) {
      setShareState('替换失败');
      return;
    }
    updateRoutebook(result.stops, { editReason: `替换为${poi.name}` });
    setSelectedId(result.stop.id);
    setShareState(
      result.stop.navigationDisabled
        ? `已换成「${poi.name}」。地图上没找到它的准确位置，价格和营业时间也待确认，出发前请自己查一下`
        : `已换成「${poi.name}」，价格、营业时间待确认（保存后会自动去查），正在核对道路…`
    );
    await recheckRoute({ auto: true, stopIds: [result.stop.id] });
  }

  function setLegTransport(stopId, mode) {
    const result = setStopTransportMode(stops, stopId, mode);
    if (!result.ok) return;
    updateRoutebook(result.stops, { editReason: '修改交通方式' });
    setShareState(`已改交通为${LEG_TRANSPORT_OPTIONS.find((o) => o.value === mode)?.label || mode}，建议再核对道路`);
    recheckRoute({ auto: true, stopIds: [stopId] });
  }

  function applyTransportPreference(mode) {
    if (!canEdit) return;
    const label = LEG_TRANSPORT_OPTIONS.find((option) => option.value === mode)?.label || mode;
    const affected = stops.filter((stop) => stop.transportMode !== mode).length;
    if (!affected) {
      setAdjustFeedback({ title: '交通偏好', lines: [`当前已使用${label}，未改动路线与时间`], changed: false });
      return;
    }
    const next = stops.map((stop) => ({ ...stop, transportMode: mode }));
    updateRoutebook(next, { editReason: '交通偏好', transportPreference: mode });
    setAdjustFeedback({
      title: `交通偏好已切换为${label}`,
      lines: [`已更新 ${affected} 站的交通偏好，站点顺序与时间不变`, LOCAL_ADJUST_NOTE],
      changed: true
    });
    recheckRoute({ auto: true });
  }

  async function searchPlaceCandidates(query) {
    try {
      const data = await searchPois(routebook.city, query);
      const pois = data?.pois ?? [];
      if (data?.reason === 'search-failed') pois.searchFailed = true;
      return pois;
    } catch (error) {
      setShareState(`地点搜索失败：${error.message}`);
      return Object.assign([], { searchFailed: true });
    }
  }

  async function proposePatch({ scopeType = undefined, day = undefined, instruction = '', stopIds = undefined } = {}) {
    const routeId = routebook.publicId || routebook.id;
    if (!routeId) {
      setShareState('请先保存路书再做 AI 调整');
      return null;
    }
    const effectiveType = stopIds?.length ? 'window' : scopeType === 'all' ? 'all' : 'day';
    const beforeSnapshot = [...(latestRoutebookRef.current?.stops ?? [])];
    patchAbortRef.current?.abort();
    const ctrl = new AbortController();
    patchAbortRef.current = ctrl;
    setPatchState({
      busy: true,
      startedAt: Date.now(),
      scopeType: effectiveType,
      beforeStops: beforeSnapshot,
      message: effectiveType === 'all' ? '正在按你的要求调整整本路线…' : '正在局部重排这一天…',
      proposal: null
    });
    try {
      if (localEditsDirtyRef.current) {
        const saveResult = await saveCurrentRoutebook();
        if (saveResult?.status !== 'saved') {
          setPatchState({ busy: false, message: '请先同步云端再做 AI 调整', proposal: null });
          return null;
        }
      }
      const scope =
        effectiveType === 'window' ? { type: 'window', stopIds, day } : effectiveType === 'all' ? { type: 'all' } : { type: 'day', day: day || activeDay };
      const data = await proposeRoutebookPatch(
        routeId,
        {
          profileId: profile.id,
          editToken: latestRoutebookRef.current.editToken,
          scope,
          instruction
        },
        ctrl.signal
      );
      if (ctrl.signal.aborted) return null;
      setPatchState({
        busy: false,
        scopeType: effectiveType,
        beforeStops: beforeSnapshot,
        message: data.proposal?.summary || '方案已就绪，请先看对比再确认',
        proposal: data.proposal,
        peek: data.patchQuota
      });
      setShareState(data.proposal?.summary || '调整方案已出，请确认后应用');
      return data.proposal;
    } catch (error) {
      if (ctrl.signal.aborted || error?.name === 'AbortError') {
        setPatchState({ busy: false, message: '', proposal: null });
        setShareState('已取消本次 AI 调整');
        return null;
      }
      setPatchState({ busy: false, message: error.message || 'AI 调整失败', proposal: null });
      setShareState(error.message || 'AI 调整失败');
      return null;
    } finally {
      if (patchAbortRef.current === ctrl) patchAbortRef.current = null;
    }
  }

  async function applyPatchProposal(proposal) {
    const routeId = routebook.publicId || routebook.id;
    if (!proposal?.stops?.length || !routeId) return;
    setPatchState((s) => ({ ...s, busy: true, message: '正在应用…' }));
    pushUndo(latestRoutebookRef.current);
    try {
      const appliedOnVersion = currentRoutebookVersion(latestRoutebookRef.current);
      const data = await applyRoutebookPatch(routeId, {
        profileId: profile.id,
        editToken: latestRoutebookRef.current.editToken,
        ...(appliedOnVersion != null ? { expectedVersion: appliedOnVersion } : {}),
        proposal,
        title: routebook.title,
        summary: routebook.summary,
        city: routebook.city,
        provider: routebook.provider
      });
      const next = { ...data.routebook, ...profileRoutebookFields(profile), editToken: data.routebook.editToken || latestRoutebookRef.current.editToken };
      latestRoutebookRef.current = next;
      localEditsDirtyRef.current = false;
      setSyncLabel('已保存到云端');
      setRoutebook(next);
      saveRoutebook(next);
      onSaved?.(next);
      setPatchState({ busy: false, message: '已应用局部调整', proposal: null });
      trackEvent('ai_adjust_apply', 'patch');
      setShareState('局部调整已写入路书');
    } catch (error) {
      const status = Number(error?.status) || 0;
      // 只有断网 / 服务端故障才落本机；被拒（限流、没登录、无权限、版本冲突）直接说明，不偷偷改本机。
      if (status && status < 500) {
        undoStackRef.current.pop();
        const why =
          status === 429
            ? '今天调整次数用完了或操作太快'
            : status === 401
              ? '登录已过期，请重新登录'
              : status === 403
                ? '没有这条路书的编辑权限'
                : status === 409
                  ? '路书在别处改过了，请刷新后再试'
                  : error.message;
        setPatchState((s) => ({ ...s, busy: false, message: `没有应用：${why}。路书没有改动。`, failed: true }));
        setShareState(`局部调整没有应用：${why}`);
        return;
      }
      updateRoutebook(proposal.stops, { days: proposal.days, routeLegs: proposal.routeLegs, editReason: '局部调整(本机)' }, latestRoutebookRef.current, {
        recordUndo: false
      });
      localEditsDirtyRef.current = true;
      setSyncLabel('只存在本机 · 未保存到云端');
      setPatchState({ busy: false, message: `云端没保存成功，改动只在这台设备上（${error.message}）。联网后点「保存」同步。`, proposal: null, failed: true });
      setShareState('改动只在本机，未同步到云端，联网后请点保存');
    }
  }

  function adoptTripStops(tripStops) {
    if (!Array.isArray(tripStops) || tripStops.length < 2) {
      setShareState('行中路线站数不够，无法写回');
      return;
    }
    updateRoutebook(tripStops, { editReason: '行中采纳' });
    setShareState('已把行中顺序写回路书（本机）；需要的话再点保存同步云端');
  }

  return {
    shareState,
    setShareState,
    adjustFeedback,
    clearAdjustFeedback,
    refreshCompanionFeedback,
    saving,
    variantState,
    syncLabel,
    canUndo: undoEpoch >= 0 && undoStackRef.current.length > 0,
    canRedo: undoEpoch >= 0 && redoStackRef.current.length > 0,
    undoEpoch,
    patchState,
    removeStop,
    setCity,
    setTravelDate,
    updateTransitWindow,
    swapWholeDays,
    shiftDayTimesFrom,
    shiftDayStart,
    moveStop,
    moveStopBefore,
    moveStopToDayEnd,
    upsertStop,
    applyModeReorder,
    applyVariant,
    saveCurrentRoutebook,
    recheckRoute,
    recheckState,
    copyRoute,
    recordProductClick,
    favoriteRoute,
    saveTripReminder,
    sendEmailReminder,
    handleShared,
    undoEdit,
    redoEdit,
    deleteDay,
    mergeDayInto,
    stripModelStops,
    replaceStopFromSearch,
    setLegTransport,
    applyTransportPreference,
    searchPlaceCandidates,
    proposePatch,
    applyPatchProposal,
    adoptTripStops,
    clearPatchProposal: () => {
      patchAbortRef.current?.abort();
      patchAbortRef.current = null;
      setPatchState({ busy: false, message: '', proposal: null });
    },
    legTransportOptions: LEG_TRANSPORT_OPTIONS
  };
}

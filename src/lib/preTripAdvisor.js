// 「替你查好」行前助手：根据出行日期自动推算每天星期几、排查闭馆日冲突、提炼预约提前量与系统已自动核对项。
import { roadSummary } from './routeRoads.js';
import { COST_UNITS, costDisplay, stopCostInfo } from './cost.js';

export function summarizeCostByCategory(stops = []) {
  const buckets = new Map();
  for (const stop of Array.isArray(stops) ? stops : []) {
    if (costDisplay(stop).pending) continue;
    const info = stop?.verifiedPrice?.costInfo?.known ? stop.verifiedPrice.costInfo : stopCostInfo(stop);
    if (!info?.known || info.free || !(info.max > 0)) continue;
    let unitKey = Object.hasOwn(COST_UNITS, info.unit) ? info.unit : 'other';
    const name = String(stop?.name ?? '').trim();
    if (
      (!info.unit || info.unit === 'other') &&
      !(info.items?.length > 1) &&
      /(寺|庙|塔|园|院|博物馆|博物院|美术馆|纪念馆|展览中心|总统府|府|陵|宫|景区|游船|画舫|楼)$/.test(name) &&
      !/餐|饭|面|咖啡|茶馆|街|路|巷|广场|书店/.test(name)
    ) {
      unitKey = 'ticket';
    }
    const prev = buckets.get(unitKey) || { unit: unitKey, label: COST_UNITS[unitKey] || '其他', min: 0, max: 0, count: 0 };
    buckets.set(unitKey, {
      ...prev,
      min: Math.round((prev.min + (info.min ?? 0)) * 100) / 100,
      max: Math.round((prev.max + (info.max ?? 0)) * 100) / 100,
      count: prev.count + 1
    });
  }
  const order = ['ticket', 'meal', 'transport', 'experience', 'other'];
  const categories = order.filter((k) => buckets.has(k)).map((k) => buckets.get(k));
  const text = categories.map((c) => `${c.label} ${c.min === c.max ? `约 ${c.min} 元` : `${c.min}–${c.max} 元`}`).join(' · ');
  return { categories, text };
}

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const CN_WEEKDAY_TO_INDEX = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };

// 常见博物馆/展馆及重点历史场馆在未写明时的默认周一闭馆特征（仅对明确属于公立场馆且未写全年无休的站点补充提示）。
const KNOWN_MONDAY_CLOSED_RE = /(博物院|博物馆|美术馆|纪念馆|科技馆|艺术馆)$/;
const KNOWN_MONDAY_CLOSED_NAMES = new Set(['南京总统府', '总统府', '中山陵', '侵华日军南京大屠杀遇难同胞纪念馆', '中共一大会址', '四行仓库抗战纪念馆']);
const KNOWN_RESERVATION_LEAD_DAYS = new Map([
  ['南京博物院', 7],
  ['苏州博物馆', 7],
  ['上海博物馆', 7],
  ['拙政园', 7],
  ['留园', 7],
  ['中山陵', 7],
  ['总统府', 7],
  ['侵华日军南京大屠杀遇难同胞纪念馆', 7],
  ['浙江美术馆', 3],
  ['中国丝绸博物馆', 5],
  ['扬州中国大运河博物馆', 7]
]);
const ALWAYS_OPEN_OVERRIDE_RE = /(全年无休|周一正常开放|每周一开放|不闭馆)/;

function usableClaim(c) {
  return c && !c.reported && !['reported', 'disputed', 'pending'].includes(c.status);
}

function claimNotes(claims) {
  return (Array.isArray(claims) ? claims : [])
    .filter(usableClaim)
    .map((c) => [c.value, c.display, c.note].filter(Boolean).join(' '))
    .join('；');
}

function hasHoursDescription(stop) {
  return [stop.verify, stop.risk]
    .join('；')
    .split(/[；;。，,\n]/)
    .some(
      (text) =>
        !/待确认|未知|不详|是否|待核实/.test(text) &&
        /全天开放|全年无休|开放至|闭馆|闭园|不开放|(?:周|星期)[一二三四五六日天].*(?:开放|休息|公休)|(?:开放|营业|开门|关门).*\d|\d.*(?:开放|营业|开门|关门)/.test(
          text
        )
    );
}

function formatYmdLocal(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseYmdLocal(ymd) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(ymd ?? '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
}

function addDaysLocal(baseDate, offsetDays) {
  const d = new Date(baseDate.getTime());
  d.setDate(d.getDate() + offsetDays);
  return d;
}

function monthDay(date) {
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/**
 * 生成快捷出行日期（明天和接下来的两个周六）。
 * @param {Date} [clock]
 */
export function quickTripDatePresets(clock = new Date()) {
  const today = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate(), 12, 0, 0, 0);
  const tomorrow = addDaysLocal(today, 1);
  const dow = today.getDay();
  const daysToSat = dow === 6 ? 0 : (6 - dow + 7) % 7;
  const thisSat = addDaysLocal(today, daysToSat === 0 ? 7 : daysToSat);
  const nextSat = addDaysLocal(thisSat, 7);
  const saturdayPreset = (key, date) => {
    const label = `${monthDay(date)}（周六）`;
    return { key, label, shortLabel: label, ymd: formatYmdLocal(date) };
  };

  const items = [
    {
      key: 'tomorrow',
      label: `明天（${monthDay(tomorrow)} ${WEEKDAY_NAMES[tomorrow.getDay()]}）`,
      shortLabel: '明天',
      ymd: formatYmdLocal(tomorrow)
    },
    saturdayPreset('this-sat', thisSat),
    saturdayPreset('next-sat', nextSat)
  ];
  const seen = new Set();
  return items.filter((item) => {
    if (seen.has(item.ymd)) return false;
    seen.add(item.ymd);
    return true;
  });
}

/**
 * 从站点说明或已知场馆类型中提取闭馆星期集合（0=周日 .. 6=周六）。
 * @param {any} stop
 * @param {any[]} [claims]
 */
export function detectClosedWeekdays(stop, claims = []) {
  const claimText = claimNotes(claims);
  const combined = `${stop?.verify ?? ''}；${stop?.risk ?? ''}；${stop?.openHours?.note ?? ''}；${claimText}`;
  if (ALWAYS_OPEN_OVERRIDE_RE.test(combined) || stop?.openHours?.alwaysOpen) return { weekdays: [], reason: '' };

  const closed = new Set(Array.isArray(stop?.openHours?.closedWeekdays) ? stop.openHours.closedWeekdays : []);
  let matchedPhrase = '';

  const regex = /(?:每?周|星期)([一二三四五六日天])(?:上午|12点前|半天)?(?:例行)?(?:闭馆|闭园|休息|不开放|公休)/g;
  let match;
  while ((match = regex.exec(combined)) !== null) {
    const idx = CN_WEEKDAY_TO_INDEX[match[1]];
    if (idx !== undefined) {
      closed.add(idx);
      if (!matchedPhrase) matchedPhrase = match[0];
    }
  }

  const name = String(stop?.name ?? '').trim();
  if (!closed.size && (KNOWN_MONDAY_CLOSED_RE.test(name) || KNOWN_MONDAY_CLOSED_NAMES.has(name))) {
    return { weekdays: [1], reason: '按常规规则周一可能闭馆（节假日以官方公告为准）', isRuleDefault: true };
  }

  return {
    weekdays: [...closed],
    reason: matchedPhrase || (closed.size ? `周${['日', '一', '二', '三', '四', '五', '六'][[...closed][0]]}闭馆` : '')
  };
}

/**
 * 提取预约提前天数建议（如「提前 3 天预约」）。
 * @param {any} stop
 * @param {any[]} [claims]
 */
export function extractReservationLeadInfo(stop, claims = []) {
  const claimText = claimNotes(claims);
  const combined = `${stop?.verify ?? ''}；${stop?.risk ?? ''}；${stop?.costInfo?.note ?? ''}；${claimText}`;
  if (/(不需|无需|不用|免)(?:要)?(?:提前)?(?:实名)?预约/.test(combined)) return { hint: '', leadDays: null };
  const name = String(stop?.name ?? '').trim();
  const knownLead = KNOWN_RESERVATION_LEAD_DAYS.get(name);
  if (!/预约/.test(combined) && !stop?.costInfo?.reservationRequired && !knownLead) return { hint: '', leadDays: null };

  const leadMatch = /提前\s*(\d+)\s*(?:[-~至到]\s*(\d+)\s*)?(天|日|小时)/.exec(combined);
  if (leadMatch) {
    const maxLead = Number(leadMatch[2] || leadMatch[1]);
    const unit = leadMatch[3] === '小时' ? '小时' : '天';
    return { hint: `建议提前 ${maxLead} ${unit}预约`, leadDays: unit === '小时' ? maxLead / 24 : maxLead };
  }
  if (knownLead) return { hint: `热门场馆建议提前 ${knownLead} 天关注官方放票`, leadDays: knownLead };
  return { hint: /公众号/.test(combined) ? '建议出发前在官方公众号预约' : '建议提前查好官方预约放票时间', leadDays: null };
}

export function extractReservationLeadHint(stop, claims = []) {
  return extractReservationLeadInfo(stop, claims).hint;
}

/**
 * 全行程「替你查好」自动诊断汇总。
 * @param {any} routebook
 * @param {{ claimsForStop?: (stop: any) => any[], verifiedStopCount?: number, clock?: Date }} [opts]
 */
export function analyzePreTripReadiness(routebook, { claimsForStop = () => [], verifiedStopCount = 0, clock = new Date() } = {}) {
  const stops = Array.isArray(routebook?.stops) ? routebook.stops : [];
  const days = Array.isArray(routebook?.days) && routebook.days.length ? routebook.days : [...new Set(stops.map((s) => s.day || 'Day 1'))];
  const rawDate = String(routebook?.constraints?.date || routebook?.travelDate || '').trim();
  const startDate = parseYmdLocal(rawDate);
  const today = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate(), 12, 0, 0, 0);
  const daysUntilDeparture = startDate ? Math.round((startDate.getTime() - today.getTime()) / 86_400_000) : null;

  const daySchedules = days.map((day, index) => {
    if (!startDate) return { day, index, dateYmd: '', dateShort: '', weekdayIndex: null, weekdayLabel: '' };
    const dateObj = addDaysLocal(startDate, index);
    const weekdayIndex = dateObj.getDay();
    return {
      day,
      index,
      dateYmd: formatYmdLocal(dateObj),
      dateShort: monthDay(dateObj),
      weekdayIndex,
      weekdayLabel: WEEKDAY_NAMES[weekdayIndex]
    };
  });
  const scheduleByDay = new Map(daySchedules.map((d) => [d.day, d]));

  const closureConflicts = [];
  const reservationPlans = [];
  let unknownHoursCount = 0;
  let checkedFactStopCount = 0;

  for (const stop of stops) {
    const claims = claimsForStop(stop) || [];
    // 公开接口会省略 filled 状态，只保留事实内容及已反馈标记。
    const filled = claims.filter(
      (c) =>
        usableClaim(c) && (c.status === 'filled' || c.status === 'ops-verified' || (!c.status && (c.method === 'ops-verified' || c.value != null || c.display)))
    );
    if (filled.length || usableClaim(stop.verifiedPrice)) checkedFactStopCount++;
    if (!stop.openHours && !hasHoursDescription(stop) && !filled.some((c) => c.field === 'hours')) unknownHoursCount++;
    const dayKey = stop.day || days[0] || 'Day 1';
    const sched = scheduleByDay.get(dayKey);
    const closedInfo = detectClosedWeekdays(stop, claims);

    if (sched && sched.weekdayIndex !== null && closedInfo.weekdays.includes(sched.weekdayIndex)) {
      const altDayEntry = daySchedules.find((d) => d.day !== dayKey && d.weekdayIndex !== null && !closedInfo.weekdays.includes(d.weekdayIndex));
      closureConflicts.push({
        stopId: stop.id,
        stopName: stop.name,
        day: dayKey,
        dateShort: sched.dateShort,
        weekdayLabel: sched.weekdayLabel,
        reason: closedInfo.reason,
        isRuleDefault: Boolean(closedInfo.isRuleDefault),
        suggestedDay: altDayEntry?.day || '',
        suggestedWeekday: altDayEntry?.weekdayLabel || ''
      });
    }

    const { hint: resHint, leadDays } = extractReservationLeadInfo(stop, claims);
    if (resHint) {
      const daysUntilStop = daysUntilDeparture !== null && sched ? daysUntilDeparture + sched.index : null;
      let timingNote = resHint;
      if (daysUntilStop != null && daysUntilStop >= 0) {
        const visit = daysUntilStop === 0 ? '今天到访' : daysUntilStop === 1 ? '明天到访' : `${daysUntilStop} 天后到访`;
        const leadHint = Number.isInteger(leadDays) ? `建议提前 ${leadDays} 天预约` : resHint;
        const reminder = leadDays && daysUntilStop <= leadDays ? `现在可以去看看能不能约（${leadHint}）` : resHint;
        timingNote = `${visit} · ${reminder}`;
      }
      reservationPlans.push({
        stopId: stop.id,
        stopName: stop.name,
        day: dayKey,
        hint: timingNote
      });
    }
  }

  const road = roadSummary(stops, routebook?.routeLegs ?? []);
  const pendingCoords = stops.filter((stop) => stop.navigationDisabled === true || stop.coordinateSource === 'user-edit').length;
  const transitWindow = analyzeTransitWindow(stops, days, routebook?.constraints);
  const costBreakdown = summarizeCostByCategory(stops);

  return {
    travelDate: startDate ? formatYmdLocal(startDate) : '',
    daysUntilDeparture,
    daySchedules,
    closureConflicts,
    reservationPlans,
    unknownHoursCount,
    checkedFactStopCount,
    transitWindow,
    costBreakdown,
    roadComplete: road.expectedLegs > 0 && road.verifiedLegs >= road.expectedLegs && pendingCoords === 0,
    roadExpectedLegs: road.expectedLegs,
    roadVerifiedLegs: road.verifiedLegs,
    pendingCoords,
    verifiedStopCount,
    totalStops: stops.length
  };
}

function parseClockMinutes(clock) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(clock ?? '').trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 ? hh * 60 + mm : null;
}

function formatClockMinutes(totalMinutes) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function parseStopTimeRange(timeText) {
  const [start, end] = String(timeText ?? '').split(/[-–—~～]/);
  return { startMin: parseClockMinutes(start), endMin: parseClockMinutes(end) };
}

export function parseStayMinutesSimple(stay) {
  const text = String(stay ?? '');
  const hm = /(\d+(?:\.\d+)?)\s*(?:个?小时|h)/i.exec(text);
  const mm = /(\d+)\s*(?:分钟?|m)/i.exec(text);
  return hm || mm ? Math.round(Number(hm?.[1] ?? 0) * 60 + Number(mm?.[1] ?? 0)) : 60;
}

export function analyzeTransitWindow(stops = [], days = [], constraints = {}) {
  const arrivalTime = String(constraints?.arrivalTime ?? '').trim();
  const arrivalHub = String(constraints?.arrivalHub ?? '').trim();
  const departureTime = String(constraints?.departureTime ?? '').trim();
  const departureHub = String(constraints?.departureHub ?? '').trim();
  const hasWindow = Boolean(arrivalTime || arrivalHub || departureTime || departureHub);
  if (!hasWindow) {
    return {
      hasWindow: false,
      summaryText: '',
      leaveByClock: '',
      arrivalConflict: '',
      departureConflict: ''
    };
  }

  const firstDay = days[0] || 'Day 1';
  const lastDay = days.at(-1) || firstDay;
  const dayLabel = (day) => String(day).replace(/^Day\s*(\d+)$/i, '第 $1 天');
  const firstDayStops = stops.filter((s) => (s.day || 'Day 1') === firstDay);
  const lastDayStops = stops.filter((s) => (s.day || 'Day 1') === lastDay);

  const arrMin = parseClockMinutes(arrivalTime);
  const depMin = parseClockMinutes(departureTime);
  const leaveByClock = depMin != null ? formatClockMinutes(depMin - 75) : '';

  let arrivalConflict = '';
  if (arrMin != null && firstDayStops.length) {
    const withStart = firstDayStops
      .map((s) => ({ stop: s, startMin: parseStopTimeRange(s?.time).startMin }))
      .filter((x) => x.startMin != null)
      .sort((a, b) => a.startMin - b.startMin);
    if (withStart.length && withStart[0].startMin < arrMin + 25) {
      const { startMin, stop } = withStart[0];
      const gap = startMin - arrMin;
      arrivalConflict =
        gap < 0
          ? `${dayLabel(firstDay)} ${arrivalTime} 才到，第一站排在 ${formatClockMinutes(startMin)}，建议往后挪一挪。`
          : `${dayLabel(firstDay)}首站「${stop.name}」排在 ${formatClockMinutes(startMin)}，距 ${arrivalTime} 到达只留了 ${gap} 分钟赶路。`;
    }
  }

  let departureConflict = '';
  if (depMin != null && lastDayStops.length) {
    const withEnd = lastDayStops
      .map((s) => {
        const { startMin, endMin } = parseStopTimeRange(s?.time);
        return startMin == null ? null : { stop: s, endMin: endMin ?? startMin + parseStayMinutesSimple(s?.stay) };
      })
      .filter(Boolean)
      .sort((a, b) => b.endMin - a.endMin);
    if (withEnd.length && withEnd[0].endMin > depMin - 50) {
      const { endMin, stop } = withEnd[0];
      const gap = depMin - endMin;
      departureConflict =
        gap < 0
          ? `${dayLabel(lastDay)} ${departureTime} 返程，按计划要逛到 ${formatClockMinutes(endMin)}，建议提前离开「${stop.name}」。`
          : `${dayLabel(lastDay)}末站「${stop.name}」预计逛到 ${formatClockMinutes(endMin)}，距 ${departureTime} 返程只留了 ${gap} 分钟赶路。`;
    }
  }

  const parts = [];
  if (arrivalTime || arrivalHub) parts.push(`第 1 天${arrivalTime ? ` ${arrivalTime} ` : ''}${arrivalHub ? `到${arrivalHub}` : '到达'}`);
  if (departureTime || departureHub) {
    parts.push(`最后一天${departureTime ? ` ${departureTime} ` : ''}${departureHub ? `从${departureHub}` : ''}返程（请提前确认路程，留出候车或安检时间）`);
  }

  return {
    hasWindow: true,
    arrivalTime,
    arrivalHub,
    departureTime,
    departureHub,
    leaveByClock,
    summaryText: parts.join(' · '),
    arrivalConflict,
    departureConflict
  };
}

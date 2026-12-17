import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { cityCenters, isNavigableCoordinate, isValidCoordinate } from '../../lib/coordinates';
import { roadLegForStops, roadLegLabel } from '../../lib/routeRoads';
import { addBasemap, currentBasemapConfig, escapeHtml, MAP_LOADING_MESSAGE, toMapLatLng } from '../map/basemap';
import { stopPhoto } from '../visual/theme';
import { stopKey } from './routebookModel';

const EMPTY_LEGS = [];
const CLUSTER_OFFSETS = [-16, 16, -32, 32];

function roadTooltip(road) {
  if (!road) return '直线示意：实际距离和时间还没查';
  const label = roadLegLabel(road);
  const date = new Date(road.queriedAt || '');
  if (Number.isNaN(date.getTime())) return label;
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${label} · ${date.getMonth() + 1} 月 ${date.getDate()} 日 ${hours}:${minutes} 查询`;
}

/**
 * Direction-B route map. The active day is a thick white-outlined gradient ribbon
 * with numbered pins (photo bubbles only when the stop carries a real photo);
 * other days are faint dotted lines. Approximate coordinates get dashed pins and
 * are excluded from the ribbon and from fitBounds.
 *
 * @param {{
 *   city: string,
 *   routeLegs?: any[],
 *   days: { day: string, label: string, stops: any[], theme: { solid: string, ink: string, from: string, to: string } }[],
 *   activeDay: string,
 *   selectedId: any,
 *   onSelect: (id: any) => void,
 *   onTileStatus?: (message: string) => void,
 *   fitPadding?: { topLeft: [number, number], bottomRight: [number, number] },
 *   className?: string
 * }} props
 */
export default function RouteMap({ city, days, activeDay, selectedId, onSelect, onTileStatus, fitPadding, routeLegs = EMPTY_LEGS, className = '' }) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layerGroupRef = useRef(null);
  const pinsRef = useRef(new Map());
  const [basemap, setBasemap] = useState(currentBasemapConfig);
  const [tileWarning, setTileWarning] = useState('');
  const retryRef = useRef(/** @type {(() => void) | null} */ (null));
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const padTopLeft = fitPadding?.topLeft ?? [64, 120];
  const padBottomRight = fitPadding?.bottomRight ?? [80, 104];
  const paddingKey = `${padTopLeft.join(',')}|${padBottomRight.join(',')}`;

  useEffect(() => {
    if (!containerRef.current) return undefined;
    const center = cityCenters[city] ?? { lat: 35.8617, lng: 104.1954, zoom: 4 };
    const map = L.map(containerRef.current, { zoomControl: false, attributionControl: true, zoomSnap: 0.5 }).setView(
      [center.lat, center.lng],
      center.zoom ?? 12
    );
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>');
    L.control.zoom({ position: 'bottomright', zoomInTitle: '放大', zoomOutTitle: '缩小' }).addTo(map);
    const removeBasemap = addBasemap(map, { onStatus: onTileStatus ?? setTileWarning, onConfig: setBasemap });
    retryRef.current = removeBasemap.retry;
    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    // The map lives in containers that change size (sticky column, mobile full-screen view).
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => map.invalidateSize()) : null;
    observer?.observe(containerRef.current);
    return () => {
      observer?.disconnect();
      retryRef.current = null;
      removeBasemap();
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, [city, onTileStatus]);

  // Rebuild layers when the stops / active day change.
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;
    group.clearLayers();
    pinsRef.current = new Map();
    const toLatLng = (stop) => toMapLatLng(Number(stop.lat), Number(stop.lng), basemap);
    let focus = [];
    let fallbackFocus = [];

    days.forEach((entry) => {
      const located = entry.stops.filter((stop) => isValidCoordinate(Number(stop.lat), Number(stop.lng)));
      const navigable = located.filter(isNavigableCoordinate);
      const isActive = entry.day === activeDay;
      for (let index = 0; index < entry.stops.length - 1; index += 1) {
        const from = entry.stops[index];
        const to = entry.stops[index + 1];
        if (!isNavigableCoordinate(from) || !isNavigableCoordinate(to)) continue;
        const road = roadLegForStops(routeLegs, from, to);
        const points = road ? road.geometry.map(([lat, lng]) => toMapLatLng(lat, lng, basemap)) : [toLatLng(from), toLatLng(to)];
        // Active day: white casing under every leg so the ribbon reads on the muted basemap.
        if (isActive) L.polyline(points, { color: '#ffffff', weight: road ? 11 : 7, opacity: 0.95, interactive: false, lineCap: 'round' }).addTo(group);
        L.polyline(points, {
          color: entry.theme.solid,
          weight: road ? (isActive ? 6 : 3.5) : isActive ? 3.5 : 2.5,
          opacity: isActive ? 1 : 0.45,
          dashArray: road ? undefined : '5 8',
          lineCap: 'round',
          lineJoin: 'round'
        })
          .bindTooltip(escapeHtml(roadTooltip(road)))
          .addTo(group);
      }
      if (!isActive) {
        navigable.forEach((stop) => {
          L.marker(toLatLng(stop), {
            title: `${entry.label} · ${stop.name}`,
            keyboard: false,
            icon: L.divIcon({ className: '', iconSize: [14, 14], html: `<div class="rb-dot" style="--c:${entry.theme.solid}"></div>` })
          }).addTo(group);
        });
        return;
      }
      // Nudge pins whose coordinates sit within ~450m of an earlier stop on the same day (e.g. 拙政园 & 苏州博物馆)
      // so numbered markers never stack directly on top of each other.
      const nudges = entry.stops.map((stop, index) => {
        const lat = Number(stop?.lat);
        const lng = Number(stop?.lng);
        if (!isValidCoordinate(lat, lng)) return null;
        let clusterPos = 0;
        for (let prevIdx = 0; prevIdx < index; prevIdx += 1) {
          const prev = entry.stops[prevIdx];
          if (isValidCoordinate(Number(prev?.lat), Number(prev?.lng)) && Math.hypot(lat - Number(prev.lat), lng - Number(prev.lng)) < 0.0045) {
            clusterPos += 1;
          }
        }
        if (clusterPos === 0) {
          const hasCloseLater = entry.stops
            .slice(index + 1)
            .some((next) => isValidCoordinate(Number(next?.lat), Number(next?.lng)) && Math.hypot(lat - Number(next.lat), lng - Number(next.lng)) < 0.0045);
          if (!hasCloseLater) return null;
        }
        return { x: CLUSTER_OFFSETS[clusterPos % CLUSTER_OFFSETS.length], y: Math.floor(clusterPos / 2) * 32 };
      });

      entry.stops.forEach((stop, index) => {
        if (!isValidCoordinate(Number(stop.lat), Number(stop.lng))) return;
        const approximate = !isNavigableCoordinate(stop);
        const nudge = nudges[index];
        const marker = L.marker(toLatLng(stop), {
          title: approximate ? `${stop.name}（位置待确认）` : stop.name,
          alt: stop.name,
          riseOnHover: true,
          icon: pinIcon(stop, index, entry.theme.ink, false, approximate, nudge)
        });
        marker.on('click', () => onSelectRef.current?.(stop.id));
        marker.addTo(group);
        pinsRef.current.set(stopKey(stop.id), { marker, stop, index, color: entry.theme.ink, approximate, nudge });
      });
      focus = navigable.map(toLatLng);
      fallbackFocus = located.map(toLatLng);
    });

    const bounds = focus.length ? focus : fallbackFocus;
    if (bounds.length) {
      const llBounds = L.latLngBounds(bounds);
      const latSpan = Math.abs(llBounds.getNorth() - llBounds.getSouth());
      const lngSpan = Math.abs(llBounds.getEast() - llBounds.getWest());
      const compactSpan = Math.max(latSpan, lngSpan) < 0.03;
      const fitDay = () =>
        map.fitBounds(llBounds, {
          animate: false,
          paddingTopLeft: padTopLeft,
          paddingBottomRight: padBottomRight,
          maxZoom: focus.length ? (compactSpan ? 16 : 15) : 13
        });
      fitDay();
      map.on('resize', fitDay);
      return () => {
        map.off('resize', fitDay);
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- padding is tracked through paddingKey
  }, [days, activeDay, basemap, paddingKey, routeLegs, city]);

  // Selection only restyles pins; it never resets the user's pan/zoom.
  useEffect(() => {
    pinsRef.current.forEach((entry, key) => {
      const active = key === stopKey(selectedId);
      entry.marker.setIcon(pinIcon(entry.stop, entry.index, entry.color, active, entry.approximate, entry.nudge));
      entry.marker.setZIndexOffset(active ? 1000 : 0);
    });
  }, [selectedId, days, activeDay, basemap, paddingKey, routeLegs, city]);

  return (
    <div className="relative size-full">
      <div ref={containerRef} className={`rb-map size-full ${className}`} role="region" aria-label="路线地图" />
      {tileWarning && (
        <div
          role="status"
          className="absolute top-[calc(64px+env(safe-area-inset-top))] right-3.5 z-[600] flex max-w-[min(320px,90%)] items-center gap-2 rounded-xl bg-white/95 px-3 py-2 text-meta text-ink-2 shadow-card"
        >
          <span>{tileWarning}</span>
          {tileWarning !== MAP_LOADING_MESSAGE && (
            <button
              type="button"
              className="min-h-11 shrink-0 rounded-full bg-sky-soft px-3 text-sm font-bold text-sky-ink hover:underline sm:min-h-9"
              onClick={() => retryRef.current?.()}
            >
              重试
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function pinIcon(stop, index, color, active, approximate, nudge) {
  const photo = stopPhoto(stop);
  // The name truncates; the 位置待确认 note never does.
  const label = active
    ? `<span class="rb-pin-label" title="${escapeHtml(stop.name)}"><span class="rb-pin-name">${escapeHtml(stop.name)}</span>${approximate ? '<span>&nbsp;· 位置待确认</span>' : ''}</span>`
    : '';
  const classes = ['rb-pin', active ? 'active' : '', approximate ? 'approx' : '', photo ? 'has-photo' : ''].filter(Boolean).join(' ');
  const dot = photo
    ? `<span class="rb-pin-dot" style="background-image:url('${escapeHtml(photo)}')"></span><b class="rb-pin-badge">${index + 1}</b>`
    : `<span class="rb-pin-dot">${index + 1}</span>`;
  const size = photo ? [52, 62] : [36, 44];
  return L.divIcon({
    className: '',
    iconSize: size,
    iconAnchor: [size[0] / 2 - (nudge?.x ?? 0), size[1] + (nudge?.y ?? 0)],
    html: `<div class="${classes}" style="--c:${color}">${dot}${label}</div>`
  });
}

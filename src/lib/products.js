import { useSyncExternalStore } from 'react';
import { getProducts } from './api.js';

const subscribers = new Set();
let cachedProducts = [];
let cachedAt = 0;
let inflightPromise = null;

export function __resetProductCardsCacheForTests() {
  cachedProducts = [];
  cachedAt = 0;
  inflightPromise = null;
}

function subscribeProducts(update) {
  subscribers.add(update);
  if (!inflightPromise && (!cachedAt || Date.now() - cachedAt >= 60_000)) {
    const request = getProducts()
      .then((data) => {
        if (inflightPromise !== request || !Array.isArray(data?.products)) return;
        cachedProducts = data.products.filter((item) => item && item.status !== 'paused').map((item) => ({ ...item, analyticsReady: true }));
        cachedAt = Date.now();
        subscribers.forEach((notify) => notify());
      })
      .catch(() => {
        // 只保留上一次成功响应，空列表也可能是运营主动下架。
      })
      .finally(() => {
        if (inflightPromise === request) inflightPromise = null;
      });
    inflightPromise = request;
  }
  return () => subscribers.delete(update);
}

const skipSubscription = () => () => {};
const snapshot = () => cachedProducts;

export function useProductCards(overrideProducts = undefined) {
  const override = Array.isArray(overrideProducts);
  const products = useSyncExternalStore(override ? skipSubscription : subscribeProducts, snapshot, snapshot);
  return override ? overrideProducts : products;
}

export function isExternalSearchEntry(product) {
  const linkType = String(product?.linkType ?? '').trim();
  if (linkType === 'seed-search' || linkType === 'search') return true;
  const deepLinkStatus = String(product?.deepLinkStatus ?? '').trim();
  return Boolean(deepLinkStatus) && !['ready', 'verified'].includes(deepLinkStatus);
}

export function isTongchengProduct(product) {
  return /同程/.test(product?.provider || '') && /^https:\/\/(?:www|m)\.ly\.com\//i.test(product?.url || '');
}

export function isTicketProduct(product) {
  return product?.matchScope === 'poi' || /门票|船票|游船/.test(product?.type || '');
}

const normalize = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·•()【】]+/g, '');
const words = (value) => (Array.isArray(value) ? value : String(value ?? '').split(/[、,，;；\s]+/));

export function productMatchesStop(product, stopName, { allowArea = false } = {}) {
  if (!product || !stopName) return false;
  const ticket = isTicketProduct(product);
  const area = allowArea && !ticket;
  if (!ticket && !area && (['area', 'city'].includes(product.matchScope) || /酒店|住宿/.test(product.type))) return false;
  const names = [normalize(stopName?.name ?? stopName)];
  if (area) names.push(normalize(stopName?.area));
  const aliases = [product.poi, product.targetPoi, ...words(product.keywords)];
  if (area) aliases.push(...words(product.areaKeywords));
  // 只让站名包含完整别名，避免用「博物馆」等片段反查某家场馆。
  return aliases.some((alias) => {
    const key = normalize(alias);
    if (!key || key === '目的地' || key === normalize(product.city)) return false;
    return names.some((name) => name === key || (key.length >= 2 && name.includes(key)));
  });
}

function byPriorityDesc(a, b) {
  return Number(b.priority ?? 0) - Number(a.priority ?? 0);
}

export function productsForStop(products, stopName) {
  return (Array.isArray(products) ? products : [])
    .filter((item) => item && item.status !== 'paused' && productMatchesStop(item, stopName))
    .sort(byPriorityDesc);
}

function productUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/, '');
    url.searchParams.sort();
    return url.href;
  } catch {
    return '';
  }
}

function availableProducts(products, city) {
  return (Array.isArray(products) ? products : [])
    .filter((item) => item && item.status !== 'paused' && (!city || !item.city || item.city === city) && productUrl(item.url))
    .sort(byPriorityDesc);
}

export function exactProductForStop(products, stop, city = '') {
  return availableProducts(products, city).find((item) => productMatchesStop(item, stop?.name)) ?? null;
}

function rankedProducts(products, stops, city, limit, detail) {
  const exact = [];
  const area = [];
  const generic = [];
  const max = Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : detail ? 2 : 4;
  const canSuggestCity =
    !detail &&
    city &&
    stops.some((stop) => {
      const name = String(stop.name ?? '').trim();
      return name && !/站$|机场|码头/.test(name);
    });
  for (const item of availableProducts(products, city)) {
    const hit = stops.find((stop) => productMatchesStop(item, stop.name));
    if (hit) {
      const day = hit.day || 'Day 1';
      const label = String(day).replace(/^Day\s*(\d+)$/i, '第 $1 天');
      exact.push({
        ...item,
        matchLevel: 'route-poi',
        matchedStopId: hit.id ?? '',
        matchedStopName: hit.name,
        matchedDay: day,
        matchReason: detail ? '与这站相关' : `与${label}的「${hit.name}」相关`
      });
    } else if (!isTicketProduct(item)) {
      const near = stops.find((stop) => productMatchesStop(item, stop, { allowArea: true }));
      const cityReason = /酒店|住宿/.test(item.type) ? '同城酒店' : '同城玩乐';
      if (near) {
        const areaName = String(near.area ?? '').trim();
        const hasArea = areaName && areaName !== (city || item.city) && !/(?:核对点位|待确认片区|待确认)$/.test(areaName);
        area.push({ ...item, matchLevel: 'area', matchReason: hasArea ? `${areaName}周边` : cityReason });
      } else if (canSuggestCity && item.city === city && /酒店|住宿|玩乐/.test(item.type)) {
        generic.push({ ...item, matchLevel: 'city-generic', matchReason: cityReason });
      }
    }
  }
  const ids = new Set();
  const urls = new Set();
  const result = [];
  let cityCount = 0;
  for (const item of [...exact, ...area, ...generic]) {
    if (result.length >= max || cityCount >= 2) break;
    const url = productUrl(item.url);
    if ((item.id && ids.has(item.id)) || urls.has(url)) continue;
    if (item.id) ids.add(item.id);
    urls.add(url);
    if (item.matchLevel === 'city-generic') cityCount++;
    result.push(item);
  }
  return result;
}

export function productsForPoiDetail(products, stop, city = '', limit = 2) {
  return stop ? rankedProducts(products, [stop], city, limit, true) : [];
}

export function productsForRoutebook(products, routebook, limit = 4) {
  const stops = (Array.isArray(routebook?.stops) ? routebook.stops : []).filter(Boolean);
  return rankedProducts(products, stops, String(routebook?.city ?? '').trim(), limit, false);
}

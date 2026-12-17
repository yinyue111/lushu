import React, { Suspense, useState, useEffect, useCallback, useRef } from 'react';
import {
  ErrorBoundary,
  GenerationRunningBanner,
  PageLoadingFallback,
  RouteLoadFallback,
  StorageNoticeBanner,
  TripReminderBanner
} from './components/Layout/AppFallbacks';
import TopNav from './components/Layout/TopNav';
import { AccountProvider } from './components/Account/AccountProvider';
import HomePage from './components/HomePage';
import { checkDeletedRoutebooks, checkHealth, copyRoutebookRemote, getMyRoutebooks, getRoutebookRemote, saveProfile, saveRoutebookRemote } from './lib/api';
import { ROUTEBOOK_DELETED_EVENT, dropDeletedLocalCopy, pruneDeletedLocalRoutebooks } from './lib/routebookTombstones';
import { flushAllCheckinQueues } from './lib/checkinQueue';
import { getProfile, profileRoutebookFields } from './lib/profile';
import { isNetworkFailure, NETWORK_ERROR_TEXT } from './lib/networkCopy.js';
import { createPrivateRoutebookDraft, normalizeSavedPrivateDraft } from './lib/privateDraft';
import { adoptServerProfile } from './lib/profileSync';
import { dismissTripReminder, dueTripReminders } from './lib/reminders';
import { readActiveGenerationJob } from './lib/generationJob';
import { getStoredRoutebookById, getStoredRoutebooks, saveRoutebook as persistRoutebook } from './lib/storage';
import { preserveRoutebookConflictDraft } from './lib/routebookConflict';
import { pullAccountRoutebooks } from './lib/accountRoutebookPull';
import { uploadLocalOnlyRoutebooks } from './lib/localRoutebookSync';
import { routebookRefreshConflictKey, routebookRefreshDecision, selectLatestLocalRoutebook } from './lib/routebookRefresh';

const VIEWS = {
  home: 'home',
  destination: 'destination',
  builder: 'builder',
  route: 'route',
  trip: 'trip',
  review: 'review',
  my: 'my',
  share: 'share',
  creator: 'creator',
  publicReview: 'publicReview',
  privacy: 'privacy',
  notFound: 'notFound'
};
const PUBLIC_VIEWS = new Set([VIEWS.share, VIEWS.publicReview]);
// Crowd data aggregated from other travellers' check-ins: a local snapshot is never
// authoritative for these, so remote always wins. validations/metrics stay out of the
// list on purpose — they are pure functions of stops and must follow the winning stops.
const SERVER_DERIVED_FIELDS = ['feedbackSummary', 'poiTrust', 'trustMeta', 'trustScore', 'copyCount', 'companions', 'expenseLedger'];
const BuilderFlow = React.lazy(() => import('./components/Builder/BuilderFlow'));
const DestinationPage = React.lazy(() => import('./components/Destination/DestinationPage'));
const RouteView = React.lazy(() => import('./components/Route/RouteView'));
const PublicSharePage = React.lazy(() => import('./components/Route/PublicSharePage'));
const TripView = React.lazy(() => import('./components/Trip/TripView'));
const ReviewPage = React.lazy(() => import('./components/Trip/ReviewPage'));
const PublicReviewPage = React.lazy(() => import('./components/Trip/PublicReviewPage'));
const MyPage = React.lazy(() => import('./components/My/MyPage'));
const CreatorPage = React.lazy(() => import('./components/Creator/CreatorPage'));
const PrivacyPage = React.lazy(() => import('./components/Legal/PrivacyPage'));

function initialRouteState() {
  const decodePathParam = (value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return '';
    }
  };
  const shareMatch = window.location.pathname.match(/^\/share\/([^/]+)\/?$/);
  if (shareMatch) return { view: VIEWS.share, publicId: decodePathParam(shareMatch[1]) };
  const reviewMatch = window.location.pathname.match(/^\/review\/([^/]+)\/?$/);
  if (reviewMatch) return { view: VIEWS.publicReview, publicId: decodePathParam(reviewMatch[1]) };
  const creatorMatch = window.location.pathname.match(/^\/creator\/([^/]+)\/?$/);
  if (creatorMatch) return { view: VIEWS.creator, publicId: decodePathParam(creatorMatch[1]) };
  const destinationMatch = window.location.pathname.match(/^\/destination(?:\/(.*))?$/);
  if (destinationMatch) {
    let rawSeg = destinationMatch[1] ?? '';
    if (rawSeg.length > 1 && rawSeg.endsWith('/')) rawSeg = rawSeg.slice(0, -1);
    if (!rawSeg || rawSeg.includes('/')) return { view: VIEWS.destination, publicId: '', city: '' };
    return { view: VIEWS.destination, publicId: '', city: decodePathParam(rawSeg) };
  }
  const routeMatch = window.location.pathname.match(/^\/route\/([^/]+)\/?$/);
  if (routeMatch) return { view: VIEWS.route, publicId: decodePathParam(routeMatch[1]) };
  const routeReviewMatch = window.location.pathname.match(/^\/route\/([^/]+)\/review\/?$/);
  if (routeReviewMatch) return { view: VIEWS.review, publicId: decodePathParam(routeReviewMatch[1]) };
  const tripMatch = window.location.pathname.match(/^\/trip\/([^/]+)\/?$/);
  if (tripMatch) return { view: VIEWS.trip, publicId: decodePathParam(tripMatch[1]) };
  const directView = window.location.pathname.replace(/^\/+|\/+$/g, '');
  if (!directView) {
    return { view: VIEWS.home, publicId: '', city: '' };
  }
  if (directView === 'new') {
    return { view: VIEWS.builder, publicId: '', city: '' };
  }
  if ([VIEWS.my, VIEWS.builder, VIEWS.privacy].includes(directView)) {
    return { view: directView, publicId: '' };
  }
  return { view: VIEWS.notFound, publicId: '', city: '' };
}

export default function App() {
  const initial = initialRouteState();
  const [view, setView] = useState(initial.view);
  const [sharePublicId, setSharePublicId] = useState(initial.publicId);
  const [modelHealth, setModelHealth] = useState(null);
  const [routebook, setRoutebook] = useState(null);
  const [routeLoadState, setRouteLoadState] = useState(/** @type {{ loading: boolean, error: string, retryable?: boolean }} */ ({ loading: false, error: '' }));
  const [routeRetryNonce, setRouteRetryNonce] = useState(0);
  const [profile, setProfile] = useState(() => getProfile());
  const [savedBooks, setSavedBooks] = useState(() => getStoredRoutebooks(profile.id));
  const [builderDefaults, setBuilderDefaults] = useState({});
  const [destinationCity, setDestinationCity] = useState(initial.view === VIEWS.destination ? (initial.city ?? '') : initial.city || '杭州');
  const [creatorId, setCreatorId] = useState(initial.view === VIEWS.creator ? initial.publicId : '');
  const [dueReminder, setDueReminder] = useState(null);
  const [storageNotice, setStorageNotice] = useState('');
  const [routebookRefreshNotice, setRoutebookRefreshNotice] = useState('');
  const [activeGeneration, setActiveGeneration] = useState(() => readActiveGenerationJob());
  const routebookRef = useRef(null);
  const profileRef = useRef(profile);
  const routebookRefreshConflictsRef = useRef(new Map());
  const inAppHistoryDepthRef = useRef(0);

  useEffect(() => {
    routebookRef.current = routebook;
  }, [routebook]);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    const ctrl = new AbortController();
    checkHealth(ctrl.signal)
      .then(setModelHealth)
      .catch(() => setModelHealth({ ok: false, ready: false }));
    return () => ctrl.abort();
  }, []);

  // Guest copies saved before cloud sync was enabled are uploaded once the profile has a
  // cloud token (and again whenever the network comes back); conflicts keep a 冲突副本.
  // Deleted from the account somewhere: drop the local copy here too, and never re-upload it.
  useEffect(() => {
    const onDeleted = (/** @type {any} */ event) => {
      const id = String(event?.detail?.id ?? '');
      if (!id) return;
      dropDeletedLocalCopy(id);
      setSavedBooks(getStoredRoutebooks(getProfile().id));
      setRoutebook((current) => (current && (current.publicId === id || current.id === id) ? null : current));
      // If this page is that routebook, say why it is gone (and offer no 重试).
      if (decodeURIComponent(window.location.pathname).split('/').includes(id)) {
        setRouteLoadState({ loading: false, error: '这份路书已经删除了，打不开，也不能再保存。', retryable: false });
      }
      setStorageNotice('这份路书已经从账号里删除了（可能是在别的设备上删的），本机的副本也已移除。');
    };
    window.addEventListener(ROUTEBOOK_DELETED_EVENT, onDeleted);
    return () => window.removeEventListener(ROUTEBOOK_DELETED_EVENT, onDeleted);
  }, []);

  const localUploadRef = useRef(false);
  useEffect(() => {
    if (!profile.profileAccessToken && !profile.accountUserId) return undefined;
    const upload = () => {
      if (localUploadRef.current) return;
      localUploadRef.current = true;
      const activeProfile = getProfile();
      // Pull cloud drafts first so a fresh login (empty localStorage) still fills Home / 我的.
      const pull = activeProfile.accountUserId
        ? pullAccountRoutebooks({
            profile: activeProfile,
            list: getMyRoutebooks,
            getLocal: getStoredRoutebooks,
            persist: (book) => persistRoutebook(book, { claimOwnership: true }),
            profileFields: profileRoutebookFields
          }).then((result) => {
            if (result.pulled.length) setSavedBooks(getStoredRoutebooks(activeProfile.id));
            return result;
          })
        : Promise.resolve({ pulled: [] });
      pull
        .catch(() => ({ pulled: [] }))
        .then(() => pruneDeletedLocalRoutebooks(getStoredRoutebooks(activeProfile.id), (ids) => checkDeletedRoutebooks(ids)))
        .catch(() => [])
        .then((removed) => {
          if (removed.length) {
            setSavedBooks(getStoredRoutebooks(activeProfile.id));
            setStorageNotice(`有 ${removed.length} 份路书已经从账号里删除了，本机的副本也已移除。`);
          }
          return uploadLocalOnlyRoutebooks({
            profile: activeProfile,
            books: getStoredRoutebooks(activeProfile.id),
            profileFields: profileRoutebookFields,
            save: (book) => saveRoutebookRemote(book),
            fetchRemote: (id) => getRoutebookRemote(id),
            persist: (book) => persistRoutebook(book, { claimOwnership: true }),
            preserveConflict: (book, label) => preserveRoutebookConflictDraft(book, label)
          });
        })
        .then((result) => {
          for (const id of result.deleted ?? []) dropDeletedLocalCopy(id);
          if (result.deleted?.length) setSavedBooks(getStoredRoutebooks(activeProfile.id));
          if (result.uploaded.length || result.conflicts.length) setSavedBooks(getStoredRoutebooks(activeProfile.id));
          if (result.conflicts.length) setStorageNotice(`有 ${result.conflicts.length} 份本机路书和云端版本冲突。请到「我的」确认要保留的内容。`);
        })
        .catch(() => {})
        .finally(() => {
          localUploadRef.current = false;
        });
    };
    upload();
    // Coming back to the tab also re-checks: a routebook may have been deleted on another device meanwhile.
    const onVisible = () => document.visibilityState === 'visible' && upload();
    window.addEventListener('online', upload);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', upload);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [profile.profileAccessToken, profile.accountUserId]);

  useEffect(() => {
    // rank7①：挂载与网络恢复时补传离线打卡队列；flush 幂等、离线自动跳过，失败保持静默。
    const flushQueues = () => {
      try {
        if (typeof flushAllCheckinQueues !== 'function') return;
        Promise.resolve(flushAllCheckinQueues({ profile: getProfile() }))
          .then(() => {
            // flush 内可能触发后台注册迁移（profile id 换新）：与当前状态不一致时
            // 刷新 profile 与本机存档，避免首页存档暂时清空。
            const latest = getProfile();
            if (latest?.id && latest.id !== profileRef.current?.id) handleProfileChanged(latest);
          })
          .catch(() => {});
      } catch {
        // 补传失败保持静默，队列会在下一次上线或打开打卡页时重试。
      }
    };
    flushQueues();
    window.addEventListener('online', flushQueues);
    return () => window.removeEventListener('online', flushQueues);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- register the online listener once; profile changes are read through profileRef.
  }, []);

  useEffect(() => {
    // rank25④：仅在切回首页/我的页时全量重读本机路书，编辑过程中走轻量就地替换。
    if (view === VIEWS.home || view === VIEWS.my) setSavedBooks(getStoredRoutebooks(profile.id));
  }, [profile.id, view]);

  useEffect(() => {
    // The builder clears the stored job when it finishes; re-read it on every view change.
    setActiveGeneration(readActiveGenerationJob());
  }, [view]);

  useEffect(() => {
    const base = '可信路书';
    if (view === VIEWS.home) document.title = `${base}｜把收藏攻略排成可核对的出行路书`;
    else if (view === VIEWS.builder) document.title = `导入攻略与生成｜${base}`;
    else if (view === VIEWS.my) document.title = `我的路书与打卡｜${base}`;
    else if (view === VIEWS.privacy) document.title = `隐私与数据说明｜${base}`;
    else if (view === VIEWS.destination && destinationCity) document.title = `${destinationCity}｜${base}`;
    else if ((view === VIEWS.route || view === VIEWS.trip || view === VIEWS.review) && routebook?.title) {
      const prefix = view === VIEWS.trip ? '行中导航 · ' : view === VIEWS.review ? '旅程回顾 · ' : '';
      document.title = `${prefix}${routebook.title}｜${base}`;
    } else if (view === VIEWS.notFound) document.title = `页面不存在｜${base}`;
  }, [view, destinationCity, routebook?.title]);

  useEffect(() => {
    if (PUBLIC_VIEWS.has(view)) return;
    const due = dueTripReminders(savedBooks)[0];
    setDueReminder(due ?? null);
  }, [savedBooks, view]);

  const replaceSavedBook = useCallback(
    (book) => {
      // rank25④：已有存档就地替换，避免每次保存都全量重读 localStorage；
      // 新增的自有路书才触发一次全量重读，浏览他人路线不进「我的路书」。
      if (!book?.city || !Array.isArray(book.stops) || !book.stops.length) return;
      const bookId = book.publicId || book.id;
      if (!bookId) return;
      setSavedBooks((prev) => {
        const index = prev.findIndex((item) => (item.publicId || item.id) === bookId);
        if (index >= 0) {
          const next = [...prev];
          next[index] = book;
          return next;
        }
        const owned = book.profileId === profile.id || book.creator?.id === profile.id;
        return owned ? getStoredRoutebooks(profile.id) : prev;
      });
    },
    [profile.id]
  );

  useEffect(() => {
    const routeId = sharePublicId;
    if (![VIEWS.route, VIEWS.trip, VIEWS.review].includes(view) || !routeId) return undefined;
    const cached = getStoredRoutebookById(routeId);
    // rank6：浏览他人路线时不落库，路书只存在内存里；只要 id 匹配就继续展示，别清成 null。
    const inMemory = routebookRef.current && (routebookRef.current.publicId || routebookRef.current.id) === routeId ? routebookRef.current : null;
    const fallbackBook = cached ?? inMemory;
    setRoutebook(fallbackBook ?? null);
    if (fallbackBook) {
      setRouteLoadState({ loading: false, error: '' });
    }
    setRoutebookRefreshNotice('');
    const ctrl = new AbortController();
    setRouteLoadState({ loading: !fallbackBook, error: '' });
    // Guest drafts have no cloud profile: the stored edit token lets the owner read the private copy (incl. warnings).
    getRoutebookRemote(routeId, ctrl.signal, { editToken: fallbackBook?.editToken })
      .then((data) => {
        if (ctrl.signal.aborted) return;
        // 不使用请求发起时的 cached：用户可能在 GET 等待期间已经保存了编辑。
        // localStorage 失败时再用 routebookRef 兜底，避免回调拿旧快照覆盖内存状态。
        const latestCached = getStoredRoutebookById(routeId);
        const latestInMemory = routebookRef.current && (routebookRef.current.publicId || routebookRef.current.id) === routeId ? routebookRef.current : null;
        const latestLocal = selectLatestLocalRoutebook([latestCached, latestInMemory, cached], profile.id, routeId);
        const refreshDecision = routebookRefreshDecision(data.routebook, latestLocal, profile.id, { remoteFromCache: Boolean(data.offlineCache) });
        // 离线兜底的旧缓存不是云端现状：有本机副本就照本机显示，不比对、不提示。
        if (data.offlineCache && latestLocal) {
          setRoutebook(latestLocal);
          setRouteLoadState({ loading: false, error: '' });
          return;
        }
        // 只有本机改了（云端没前进）：继续显示本机编辑，不算冲突。
        if (refreshDecision.preserveLocal && !refreshDecision.conflict) {
          setRoutebook(latestLocal);
          replaceSavedBook(latestLocal);
          setRouteLoadState({ loading: false, error: '' });
          return;
        }
        if (refreshDecision.conflict) {
          const conflictKey = routebookRefreshConflictKey(data.routebook, latestLocal);
          if (!routebookRefreshConflictsRef.current.has(conflictKey)) {
            const localSnapshot = preserveRoutebookConflictDraft(latestLocal, '自动刷新发现本机编辑分叉');
            const remoteSnapshot = preserveRoutebookConflictDraft(
              { ...data.routebook, ...profileRoutebookFields(profile) },
              `自动刷新发现云端版本${refreshDecision.remoteVersion ?? '更新'}`
            );
            routebookRefreshConflictsRef.current.set(conflictKey, localSnapshot.saved && remoteSnapshot.saved);
            if (localSnapshot.saved && localSnapshot.draft) replaceSavedBook(localSnapshot.draft);
            if (remoteSnapshot.saved && remoteSnapshot.draft) replaceSavedBook(remoteSnapshot.draft);
          }
          // 同一冲突只保存一次，再次显示时沿用实际保存结果。
          setRoutebook(latestLocal);
          replaceSavedBook(latestLocal);
          setRoutebookRefreshNotice(
            routebookRefreshConflictsRef.current.get(conflictKey)
              ? '两个版本都保存在「我的」里。当前显示的是这台设备上的版本，你可以选一份继续改。'
              : '两个版本没能全部保存。当前显示的是这台设备上的版本，请先确认要保留的内容。'
          );
          setRouteLoadState({ loading: false, error: '' });
          return;
        }
        const next = mergeRemoteRoutebook(data.routebook, latestLocal ?? latestCached ?? cached, profile.id);
        setRoutebook(next);
        // rank6：浏览他人路线只展示不落库（内存路书兜底展示）；与 handleOpenBook 同一守卫：
        // 本人的书或本地已有同 id 存档的才写回本机缓存。
        const ownedByProfile = next?.profileId === profile.id || next?.creator?.id === profile.id;
        if (ownedByProfile || Boolean(latestCached ?? cached)) {
          persistRoutebook(next);
          replaceSavedBook(next);
        }
        setRouteLoadState({ loading: false, error: '' });
      })
      .catch((error) => {
        if (ctrl.signal.aborted) return;
        // Deleted from the account: never fall back to the (already dropped) local copy.
        if (Number(error?.status) === 410) {
          setRoutebook(null);
          setRouteLoadState({ loading: false, error: routeLoadErrorMessage(error), retryable: false });
          return;
        }
        if (fallbackBook) {
          setRouteLoadState({
            loading: false,
            error: cached && [403, 404].includes(error.status) ? '云端还没有这份草稿，先用这台设备上的版本；保存或发布后会同步上去。' : ''
          });
          return;
        }
        setRoutebook(null);
        // Retrying cannot bring back a deleted (410) or missing (404) routebook.
        setRouteLoadState({ loading: false, error: routeLoadErrorMessage(error), retryable: ![404, 410].includes(Number(error?.status)) });
      });
    return () => ctrl.abort();
  }, [profile, replaceSavedBook, routeRetryNonce, sharePublicId, view]);

  const retryRouteLoad = useCallback(() => setRouteRetryNonce((value) => value + 1), []);

  const navigate = useCallback((nextView, options = {}) => {
    setView(nextView);
    if (!PUBLIC_VIEWS.has(nextView)) setSharePublicId('');
    if (options.city !== undefined) setDestinationCity(options.city);
    if (options.creatorId) setCreatorId(options.creatorId);
    if (options.routeId) setSharePublicId(options.routeId);
    if (options.replacePath !== false && !PUBLIC_VIEWS.has(nextView)) {
      const nextPath = publicPathForView(nextView, options);
      if (window.location.pathname !== nextPath) {
        window.history.pushState({}, '', nextPath);
        inAppHistoryDepthRef.current += 1;
      }
    }
    // F21: in-app navigation starts the next page at the top (back/forward keeps the browser's restoration).
    if (options.preserveScroll !== true && typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  }, []);

  const handleGenerated = useCallback(
    (book) => {
      setRoutebook(book);
      const saved = persistRoutebook(book, { claimOwnership: true });
      setStorageNotice(saved ? '' : '这台设备存不下更多路书了，这份还没存进本机。去「我的」删掉几份不需要的，再保存一次。');
      setSavedBooks(getStoredRoutebooks(profile.id));
      navigate(VIEWS.route, { routeId: book.publicId || book.id });
    },
    [navigate, profile.id]
  );

  const handleOpenBook = useCallback(
    (book) => {
      const routeId = book?.publicId || book?.id;
      if (!routeId) return;
      const completeBook = Array.isArray(book?.stops) && book.stops.length > 0 ? book : null;
      setRoutebook(completeBook);
      if (completeBook) {
        // rank6：浏览他人路线只展示不落库，避免污染「我的路书」；本地已有同 id 存档的照旧更新。
        const ownedByProfile = completeBook.profileId === profile.id || completeBook.creator?.id === profile.id;
        const storedLocally = Boolean(getStoredRoutebookById(routeId));
        if (ownedByProfile || storedLocally) {
          persistRoutebook(completeBook);
          replaceSavedBook(completeBook);
        }
      }
      navigate(VIEWS.route, { routeId });
    },
    [navigate, profile.id, replaceSavedBook]
  );

  const handleNewBook = useCallback(
    (defaults = {}) => {
      setBuilderDefaults(defaults);
      navigate(VIEWS.builder);
    },
    [navigate]
  );

  const handleOpenDestination = useCallback(
    (city) => {
      navigate(VIEWS.destination, { city: city || '杭州' });
    },
    [navigate]
  );

  const handleProfileChanged = useCallback((nextProfile) => {
    const next = nextProfile ?? getProfile();
    setProfile(next);
    setSavedBooks(getStoredRoutebooks(next.id));
  }, []);

  const handleLocalBooksChanged = useCallback(
    (removedBook) => {
      // My 页删除本机存档后就地移除该书，让 TripReminderBanner 等派生状态立即失效；
      // 拿不到 id 时兜底全量重读。
      const removedId = removedBook?.publicId || removedBook?.id;
      if (!removedId) {
        setSavedBooks(getStoredRoutebooks(profile.id));
        return;
      }
      setSavedBooks((prev) => prev.filter((item) => (item.publicId || item.id) !== removedId));
    },
    [profile.id]
  );

  // §2.6 & §10: 「改成我的」 only copies into a private draft and opens it on /route — never triggers generation.
  const handleCustomize = useCallback(
    async (book, meta = {}) => {
      if (!book) return null;
      const activeProfile = getProfile();
      const draft = createPrivateRoutebookDraft(book, activeProfile);
      if (!persistRoutebook(draft, { claimOwnership: true })) {
        setStorageNotice('这台设备存不下更多路书了，去「我的」删掉几份不需要的再试。');
        return null;
      }
      /** @type {any} */
      let activeDraft = draft;
      if (activeProfile.profileAccessToken || activeProfile.accountUserId) {
        try {
          const data = await saveRoutebookRemote(draft);
          activeDraft = normalizeSavedPrivateDraft(data.routebook, draft, activeProfile);
          persistRoutebook(activeDraft, { claimOwnership: true });
        } catch {
          /* keep local draft when offline or cloud save fails */
        }
      }
      setRoutebook(activeDraft);
      setSavedBooks(getStoredRoutebooks(activeProfile.id));
      navigate(VIEWS.route, { routeId: activeDraft.publicId || activeDraft.id });

      if (meta.recordCopy !== false) {
        recordSharedRoutebookCopy(book, activeProfile, meta.surface || 'customize').catch(() => {
          /* 401 in login mode opens LoginSheet via api.js; local copy stays intact */
        });
      }
      return activeDraft;
    },
    [navigate]
  );

  // L4 full regeneration entry (MoreMenu 「整本重生成（耗 1 次）」).
  const handleRegenerate = useCallback(
    async (book) => {
      const sourceBook = book;
      setBuilderDefaults({
        city: sourceBook?.city,
        duration: sourceBook?.days?.length ? `${sourceBook.days.length} 天` : '2 天 1 晚',
        theme: sourceBook?.assets?.map((asset) => asset.label).slice(0, 3) ?? [],
        guide: [sourceBook?.title, sourceBook?.summary, ...(sourceBook?.stops ?? []).map((stop) => `${stop.time} ${stop.name} ${stop.verify ?? ''}`)]
          .filter(Boolean)
          .join('\n'),
        customizeFrom: sourceBook?.title || sourceBook?.city || '',
        quotaWarning: '重新生成整本路书会用掉 1 次生成机会。只想挪动或删掉几站？回到路书点「用一句话改」就行。'
      });
      navigate(VIEWS.builder);
    },
    [navigate]
  );

  const handleSaveSharedRoutebook = useCallback(
    async (book, meta = {}) => {
      let activeProfile = getProfile();
      let draft = createPrivateRoutebookDraft(book, activeProfile);
      if (!persistRoutebook(draft, { claimOwnership: true })) {
        throw new Error('浏览器本地存储已满或不可用，暂时无法保存这份路书');
      }

      setRoutebook(draft);
      setSavedBooks(getStoredRoutebooks(activeProfile.id));
      if (meta.startTrip) {
        navigate(VIEWS.trip, { routeId: draft.id });
      }

      let profileSyncError = null;
      try {
        const profileData = await saveProfile(activeProfile);
        activeProfile = adoptServerProfile(profileData.profile, activeProfile).profile;
        draft = { ...draft, ...profileRoutebookFields(activeProfile) };
        persistRoutebook(draft, { claimOwnership: true });
        setProfile(activeProfile);
        setRoutebook(draft);
        setSavedBooks(getStoredRoutebooks(activeProfile.id));
      } catch (error) {
        profileSyncError = error;
      }

      const attributionPromise = recordSharedRoutebookCopy(book, activeProfile, meta.surface)
        .then(() => null)
        .catch((error) => error);
      let savedDraft = draft;
      let syncError = null;
      if (activeProfile.profileAccessToken || activeProfile.accountUserId || !profileSyncError) {
        try {
          const data = await saveRoutebookRemote(draft);
          savedDraft = normalizeSavedPrivateDraft(data.routebook, draft, activeProfile);
          persistRoutebook(savedDraft, { claimOwnership: true });
          setRoutebook(savedDraft);
          setSavedBooks(getStoredRoutebooks(activeProfile.id));
        } catch (error) {
          syncError = error;
        }
      } else {
        syncError = profileSyncError;
      }
      const attributionError = await attributionPromise;
      return {
        routebook: savedDraft,
        synced: !syncError,
        syncError: syncError ? (isNetworkFailure(syncError) ? NETWORK_ERROR_TEXT : '暂时没能同步路书，请稍后再试。') : '',
        attributionSynced: !attributionError
      };
    },
    [navigate]
  );

  const handleUseSharedRoutebook = useCallback(
    (book, meta = {}) => {
      const savedDraft = meta.savedRoutebook;
      if (savedDraft?.id || savedDraft?.publicId) {
        const activeProfile = getProfile();
        setRoutebook(savedDraft);
        persistRoutebook(savedDraft, { claimOwnership: true });
        setSavedBooks(getStoredRoutebooks(activeProfile.id));
        navigate(VIEWS.trip, { routeId: savedDraft.publicId || savedDraft.id });
        return Promise.resolve({ routebook: savedDraft, synced: meta.synced !== false });
      }
      return handleSaveSharedRoutebook(book, { ...meta, startTrip: true });
    },
    [handleSaveSharedRoutebook, navigate]
  );

  const handleRouteViewSaved = useCallback(
    (book) => {
      // RouteView 保存回调携带最新 book 时就地替换，仅在拿不到 book 时才全量重读。
      if (book && (book.publicId || book.id)) replaceSavedBook(book);
      else setSavedBooks(getStoredRoutebooks(profile.id));
    },
    [profile.id, replaceSavedBook]
  );

  const handleStartTrip = useCallback(
    (maybeBook = undefined) => {
      const target = maybeBook?.stops ? maybeBook : routebook;
      if (target && target !== routebook) setRoutebook(target);
      navigate(VIEWS.trip, { routeId: target?.publicId || target?.id });
    },
    [navigate, routebook]
  );
  const handleShowReview = useCallback(
    () => navigate(VIEWS.review, { routeId: routebook?.publicId || routebook?.id }),
    [navigate, routebook?.id, routebook?.publicId]
  );
  const handleBack = useCallback(() => {
    if (inAppHistoryDepthRef.current > 0) {
      window.history.back();
      return;
    }
    navigate(VIEWS.home);
  }, [navigate]);

  useEffect(() => {
    const onPopState = () => {
      inAppHistoryDepthRef.current = Math.max(0, inAppHistoryDepthRef.current - 1);
      const next = initialRouteState();
      setSharePublicId(next.publicId);
      setCreatorId(next.view === VIEWS.creator ? next.publicId : '');
      if (next.view === VIEWS.destination) setDestinationCity(next.city ?? '');
      else if (next.city) setDestinationCity(next.city);
      setView(next.view);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const activeRouteId = routebook?.publicId || routebook?.id || '';
  const routebookMatchesLocation = Boolean(routebook && sharePublicId && activeRouteId === sharePublicId);

  const navHidden = PUBLIC_VIEWS.has(view) || view === VIEWS.trip;
  const showTabBar = !navHidden && view !== VIEWS.route && view !== VIEWS.builder;

  const handleAccountProfileChanged = (nextProfile) => {
    handleProfileChanged(nextProfile);
    checkHealth()
      .then(setModelHealth)
      .catch(() => {});
  };

  return (
    <AccountProvider onProfileChanged={handleAccountProfileChanged}>
      <div className={`app-root view-${view}`}>
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[2000] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2.5 focus:text-white"
        >
          跳到正文
        </a>
        <TopNav view={view} onNavigate={navigate} modelHealth={modelHealth} hidden={navHidden} />
        <main id="main" tabIndex={-1} className={`app-main outline-none ${showTabBar ? 'max-md:pb-[calc(56px+env(safe-area-inset-bottom))]' : ''}`}>
          {dueReminder && !PUBLIC_VIEWS.has(view) && (
            <TripReminderBanner
              reminder={dueReminder}
              onOpen={() => {
                const book = dueReminder.routebook || getStoredRoutebookById(dueReminder.routeId);
                if (book) {
                  setRoutebook(book);
                  navigate(VIEWS.trip, { routeId: book.publicId || book.id });
                }
                dismissTripReminder(dueReminder.routeId);
                setDueReminder(null);
              }}
              onDismiss={() => {
                dismissTripReminder(dueReminder.routeId);
                setDueReminder(null);
              }}
            />
          )}
          {activeGeneration && view !== VIEWS.builder && !PUBLIC_VIEWS.has(view) && view !== VIEWS.trip && (
            <GenerationRunningBanner job={activeGeneration} onOpen={() => navigate(VIEWS.builder)} />
          )}
          {storageNotice && !PUBLIC_VIEWS.has(view) && (
            <StorageNoticeBanner
              text={storageNotice}
              title={/已经从账号里删除了/.test(storageNotice) ? '路书已删除' : /冲突/.test(storageNotice) ? '有路书和云端不一致' : undefined}
              onDismiss={() => setStorageNotice('')}
            />
          )}
          {routebookRefreshNotice && !PUBLIC_VIEWS.has(view) && (
            <StorageNoticeBanner title="这台设备上的改动和云端不一致" text={routebookRefreshNotice} onDismiss={() => setRoutebookRefreshNotice('')} />
          )}
          <ErrorBoundary onReset={() => navigate(VIEWS.home)}>
            <Suspense fallback={<PageLoadingFallback />}>
              {view === VIEWS.home && (
                <HomePage
                  books={savedBooks}
                  onNewBook={handleNewBook}
                  onOpenBook={handleOpenBook}
                  onCustomize={handleCustomize}
                  onOpenDestination={handleOpenDestination}
                  onRefresh={() => setSavedBooks(getStoredRoutebooks(profile.id))}
                />
              )}
              {view === VIEWS.destination && (
                <DestinationPage
                  city={destinationCity}
                  onBack={handleBack}
                  onOpenBook={handleOpenBook}
                  onNewBook={handleNewBook}
                  onOpenDestination={handleOpenDestination}
                />
              )}
              {view === VIEWS.builder && (
                <BuilderFlow
                  modelHealth={modelHealth}
                  defaults={builderDefaults}
                  onGenerated={handleGenerated}
                  onOpenBook={handleOpenBook}
                  onProfileChanged={handleProfileChanged}
                  onModelHealth={setModelHealth}
                  onBack={handleBack}
                />
              )}
              {view === VIEWS.route && routebookMatchesLocation && (
                <RouteView
                  routebook={routebook}
                  setRoutebook={setRoutebook}
                  onSaved={handleRouteViewSaved}
                  onCustomize={handleCustomize}
                  onRegenerate={handleRegenerate}
                  onStartTrip={handleStartTrip}
                  onOpenReview={handleShowReview}
                  onBack={handleBack}
                />
              )}
              {view === VIEWS.route && !routebookMatchesLocation && <RouteLoadFallback state={routeLoadState} onBack={handleBack} onRetry={retryRouteLoad} />}
              {view === VIEWS.share && sharePublicId && (
                <PublicSharePage
                  publicId={sharePublicId}
                  onBack={handleBack}
                  onSave={handleSaveSharedRoutebook}
                  onUse={handleUseSharedRoutebook}
                  onCustomize={handleCustomize}
                  onOpenCreator={(id) => navigate(VIEWS.creator, { creatorId: id })}
                />
              )}
              {view === VIEWS.publicReview && sharePublicId && <PublicReviewPage publicId={sharePublicId} onBack={handleBack} />}
              {view === VIEWS.trip && routebookMatchesLocation && (
                <TripView
                  key={activeRouteId}
                  routebook={routebook}
                  onBack={() => navigate(VIEWS.route, { routeId: routebook.publicId || routebook.id })}
                  onReview={handleShowReview}
                />
              )}
              {view === VIEWS.trip && !routebookMatchesLocation && <RouteLoadFallback state={routeLoadState} onBack={handleBack} onRetry={retryRouteLoad} />}
              {view === VIEWS.review && routebookMatchesLocation && (
                <ReviewPage routebook={routebook} onBack={() => navigate(VIEWS.route, { routeId: routebook.publicId || routebook.id })} />
              )}
              {view === VIEWS.review && !routebookMatchesLocation && <RouteLoadFallback state={routeLoadState} onBack={handleBack} onRetry={retryRouteLoad} />}
              {view === VIEWS.my && (
                <MyPage
                  onOpenBook={handleOpenBook}
                  onStartTrip={handleStartTrip}
                  onNewBook={handleNewBook}
                  onOpenCreator={(id) => navigate(VIEWS.creator, { creatorId: id })}
                  onProfileChanged={handleProfileChanged}
                  onLocalBooksChanged={handleLocalBooksChanged}
                />
              )}
              {view === VIEWS.creator && creatorId && (
                <CreatorPage
                  creatorId={creatorId}
                  viewerProfileId={profile.id}
                  onBack={handleBack}
                  onOpenBook={handleOpenBook}
                  onCustomize={(book) => handleCustomize(book, { surface: 'creator-profile' })}
                />
              )}
              {view === VIEWS.privacy && <PrivacyPage onBack={() => navigate(VIEWS.home)} />}
              {view === VIEWS.notFound && (
                <section className="mx-auto max-w-lg px-4 py-16 text-center" aria-labelledby="not-found-title">
                  <p className="text-xs font-extrabold tracking-widest text-primary-strong">404</p>
                  <h1 id="not-found-title" className="mt-2 text-2xl font-extrabold tracking-tight text-ink">
                    这个页面不存在或链接已变更
                  </h1>
                  <p className="mt-2 text-copy text-muted">回首页看看精选路线，或粘贴攻略，排一条自己的路线。</p>
                  <div className="mt-6 flex flex-wrap justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => navigate(VIEWS.home)}
                      className="inline-flex min-h-11 items-center rounded-full bg-ink px-5 py-2.5 text-sm font-bold text-white hover:opacity-90"
                    >
                      返回首页
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(VIEWS.builder)}
                      className="inline-flex min-h-11 items-center rounded-full border border-line-strong bg-white px-5 py-2.5 text-sm font-bold text-ink hover:bg-canvas"
                    >
                      导入攻略排路线
                    </button>
                  </div>
                </section>
              )}
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </AccountProvider>
  );
}

function mergeRemoteRoutebook(remote, local, profileId) {
  if (!remote || !local) return remote;
  const remoteId = remote.publicId || remote.id;
  const localId = local.publicId || local.id;
  const localOwned = local.profileId === profileId || local.creator?.id === profileId;
  const localEditToken = validEditToken(local.editToken);
  if (remoteId !== localId) return remote;
  if (!localOwned) {
    // The server only verifies owner access when our edit token matched: keep the token so a guest stays the owner.
    return remote.ownerAccessVerified === true && localEditToken && !validEditToken(remote.editToken) ? { ...remote, editToken: localEditToken } : remote;
  }
  // Guest drafts are stored server-side as "anonymous"; the local copy keeps this device's profile as owner.
  if (remote.ownerAccessVerified === true && (!remote.profileId || remote.profileId === 'anonymous')) remote = { ...remote, profileId: local.profileId };
  const remoteVersion = routebookVersion(remote);
  const localVersion = routebookVersion(local);
  const localIsNewer =
    remoteVersion != null
      ? localVersion != null && (localVersion > remoteVersion || (localVersion === remoteVersion && routebookTimestamp(local) > routebookTimestamp(remote)))
      : localVersion != null || routebookTimestamp(local) > routebookTimestamp(remote);
  const merged = localIsNewer ? mergeLocalRoutebookEdits(remote, local) : remote;
  return validEditToken(merged.editToken) || !localEditToken ? merged : { ...merged, editToken: localEditToken };
}

function mergeLocalRoutebookEdits(remote, local) {
  const stops = Array.isArray(local.stops) ? local.stops : remote.stops;
  const variants = Array.isArray(local.variants) ? local.variants : remote.variants;
  return {
    ...remote,
    ...local,
    ...serverDerivedRoutebookFields(remote),
    stops: applyRemoteStopTrust(stops, remote.stops),
    variants: applyRemoteVariantTrust(variants, remote.variants),
    provider: { ...(remote.provider ?? {}), ...(local.provider ?? {}) }
  };
}

function serverDerivedRoutebookFields(remote) {
  return Object.fromEntries(SERVER_DERIVED_FIELDS.map((field) => [field, remote?.[field]]));
}

function applyRemoteStopTrust(stops, remoteStops) {
  if (!Array.isArray(stops) || !Array.isArray(remoteStops)) return stops;
  const byId = new Map();
  const byName = new Map();
  for (const stop of remoteStops) {
    const id = stopMatchKey(stop?.id);
    const name = stopMatchKey(stop?.name);
    if (id && !byId.has(id)) byId.set(id, stop);
    if (name && !byName.has(name)) byName.set(name, stop);
  }
  return stops.map((stop) => {
    const matched = byId.get(stopMatchKey(stop?.id)) ?? byName.get(stopMatchKey(stop?.name));
    return matched ? { ...stop, poiTrust: matched.poiTrust } : stop;
  });
}

function applyRemoteVariantTrust(variants, remoteVariants) {
  if (!Array.isArray(variants) || !Array.isArray(remoteVariants)) return variants;
  return variants.map((variant) => {
    const variantId = stopMatchKey(variant?.id);
    const matched = variantId ? remoteVariants.find((item) => stopMatchKey(item?.id) === variantId) : null;
    return matched ? { ...variant, stops: applyRemoteStopTrust(variant.stops, matched.stops) } : variant;
  });
}

function stopMatchKey(value) {
  return String(value ?? '').trim();
}

async function recordSharedRoutebookCopy(routebook, profile, surface = 'public-share-save') {
  const routeId = routebook?.publicId || routebook?.id;
  if (!routeId) return;
  await copyRoutebookRemote(routeId, {
    profileId: profile.id,
    ...(routebook?.shareKey ? { friendKey: routebook.shareKey } : {}),
    surface: surface || 'public-share-save',
    routeTitle: routebook?.title,
    city: routebook?.city,
    creatorId: routebook?.creator?.id
  });
}

function validEditToken(value) {
  const token = String(value ?? '').trim();
  return token && token.length <= 96 && /^[A-Za-z0-9_-]+$/.test(token) ? token : '';
}

function routebookTimestamp(book) {
  return Math.max(0, ...[book?.provider?.editedAt, book?.updatedAt, book?.provider?.generatedAt, book?.createdAt].map((value) => Date.parse(value ?? '') || 0));
}

function routebookVersion(book) {
  const value = Number(book?.version ?? book?.currentVersion ?? book?.revision);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function publicPathForView(view, options = {}) {
  if ([VIEWS.my, VIEWS.builder, VIEWS.privacy].includes(view)) return `/${view}`;
  if (view === VIEWS.destination) return `/destination/${encodeURIComponent(options.city || '杭州')}`;
  if (view === VIEWS.creator) return `/creator/${encodeURIComponent(options.creatorId || '')}`;
  if (view === VIEWS.route && options.routeId) return `/route/${encodeURIComponent(options.routeId)}`;
  if (view === VIEWS.review && options.routeId) return `/route/${encodeURIComponent(options.routeId)}/review`;
  if (view === VIEWS.trip && options.routeId) return `/trip/${encodeURIComponent(options.routeId)}`;
  return '/';
}

function routeLoadErrorMessage(error) {
  const status = Number(error?.status) || 0;
  if (status === 404) return '链接可能不完整，或者路书已经删了。';
  if (status === 410 || error?.code === 'ROUTEBOOK_DELETED') return '这份路书已经删除了，打不开，也不能再保存。';
  if (status === 403) return '没有权限查看这份路书，可能作者尚未公开。';
  return isNetworkFailure(error) ? NETWORK_ERROR_TEXT : '暂时没能加载这份路书，请稍后重试。';
}

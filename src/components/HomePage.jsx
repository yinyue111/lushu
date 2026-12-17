import { useEffect, useMemo, useRef, useState } from 'react';
import { trackFunnel } from '../lib/betaTelemetry.js';
import { ArrowRight, Bell, Compass, Link2, MapPin, Route, ShieldCheck, Sparkles, Ticket } from 'lucide-react';
import { Button } from './ui/button';
import { Chip } from './ui/chip';
import { cn } from './ui/cn';
import { inputClass } from './ui/field';
import { RouteCard } from './cards/RouteCard';
import { routebookCardMeta } from '../lib/routebookCardMeta';
import { SectionHeading } from './ui/section-heading';
import { CityBackdrop } from './visual/CityBackdrop';
import { hasCityPhotos, smallImage } from './visual/theme';
import { curatedRouteToRoutebook, getCityPhotos, getCityRoutes, getCityStory, trustedCities } from '../lib/content';
import { JZH_CITIES } from '../lib/chinaCities.js';
import { isJzhCity } from '../lib/openCities.js';
import { getCmsConfig, getRoutebooksByCity } from '../lib/api';
import { getProfile } from '../lib/profile';
import { useAccount } from './Account/AccountProvider';
import { useMediaQuery } from './ui/useMediaQuery';

const themes = ['Citywalk', '美食拍照', '寺院茶山', '亲子慢游', '雨天备选'];
const durations = ['1 日', '2 天 1 晚', '3 天 2 晚'];
// 同一会话内记住用户已选/输入的目的地，路由往返首页后恢复，优先于 CMS defaultCity。
const HOME_CITY_STORAGE_KEY = 'trusted-routebook:home-city';

const guideExamples = [
  {
    city: '苏州',
    shortLabel: '苏州两日',
    label: '苏州两日游',
    text: '苏州两日游，第一天逛拙政园和苏州博物馆，傍晚去平江路。第二天去留园、山塘街，想留点时间听评弹。'
  },
  {
    city: '杭州',
    shortLabel: '杭州周末',
    label: '杭州周末游',
    text: '周末想去杭州玩两天，第一天从柳浪闻莺走到南宋御街，傍晚去西湖看日落。第二天去灵隐寺和龙井村，想留点时间喝茶。'
  },
  {
    city: '南京',
    shortLabel: '南京两日',
    label: '南京人文两日',
    text: '南京两日游，第一天逛南京博物院，傍晚去老门东和夫子庙。第二天去明孝陵、中山陵，想多留些时间看建筑。'
  }
];

/** @param {{ guide: string, onChange: (text: string, city?: string) => void, compact?: boolean, disabled?: boolean }} props */
export function GuideExamples({ guide, onChange, compact = false, disabled = false }) {
  const [showHint, setShowHint] = useState(false);
  const hasOwnText = guide.trim() && !guideExamples.some((item) => item.text === guide);
  const title = compact ? '试试示例' : '试试示例攻略';

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1 text-xs font-semibold text-ink-2 sm:gap-1.5" role="group" aria-label={title}>
      <span className="mr-0.5">{title}</span>
      {guideExamples.map((item) => (
        <button
          key={item.city}
          type="button"
          disabled={disabled}
          className={cn(
            'min-h-11 rounded-full px-1.5 disabled:opacity-50 sm:min-h-8 sm:px-2.5',
            guide === item.text ? 'bg-sky-soft text-sky-ink' : 'bg-canvas hover:bg-line'
          )}
          onClick={() => {
            if (hasOwnText) {
              setShowHint(true);
              return;
            }
            setShowHint(false);
            onChange(item.text, item.city);
          }}
        >
          {compact ? item.shortLabel : item.label}
        </button>
      ))}
      {guide.trim() && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setShowHint(false);
            onChange('');
          }}
          className="min-h-11 min-w-11 rounded-full px-2 hover:bg-canvas disabled:opacity-50 sm:min-h-8"
        >
          清空
        </button>
      )}
      {showHint && hasOwnText && (
        <span className="w-full text-sky-ink" role="status">
          已保留你的正文。清空后就能试用示例。
        </span>
      )}
    </div>
  );
}

/** @param {Record<string, any>} props */
export default function HomePage({ books, onNewBook, onOpenBook, onCustomize = undefined, onOpenDestination, onRefresh }) {
  // V-U34: on desktop the gallery is a static grid, so it needs no tab stop (it made focus jump back up).
  const galleryIsGrid = useMediaQuery('(min-width: 1024px)');
  useEffect(() => trackFunnel('home_view'), []);
  const { required: loginRequired, account, requireLogin } = useAccount();
  const [profile] = useState(() => getProfile());
  const [storedCity] = useState(() => readStoredHomeCity());
  const [cmsConfig, setCmsConfig] = useState(null);
  const [featuredBooks, setFeaturedBooks] = useState(/** @type {any[]} */ ([]));
  const [city, setCity] = useState(() => storedCity || (profile.preferredCities?.[0] ?? profile.homeCity ?? '杭州'));
  const [duration, setDuration] = useState('2 天 1 晚');
  const [theme, setTheme] = useState(profile.themes?.[0] ?? 'Citywalk');
  const [guideSeed, setGuideSeed] = useState('');
  const [cityQuery, setCityQuery] = useState(() => storedCity || (profile.preferredCities?.[0] ?? profile.homeCity ?? '杭州'));
  const [cityTouched, setCityTouched] = useState(false);
  // CMS defaultCity 是异步返回的：用户开始输入后（即使还没提交）就不能再被覆盖；
  // 会话内已恢复过用户选择的城市时同样不覆盖。
  const cityDirtyRef = useRef(Boolean(storedCity));
  const cityInputRef = useRef(null);
  const refreshRef = useRef(onRefresh);
  const story = getCityStory(city);
  const cityRoutes = useMemo(() => getCityRoutes(city), [city]);
  const cityPhotos = useMemo(() => getCityPhotos(city), [city]);
  const visibleThemes = useMemo(() => [...new Set([...(profile.themes ?? []), ...themes])].slice(0, 8), [profile.themes]);
  const isTrustedCity = trustedCities.includes(city);
  const cityOpen = isJzhCity(city);
  const cityHint = cityOpen
    ? `可以先生成一份${city}的 AI 草稿。地点、营业时间和导航位置，出发前请再核对。`
    : `目前先开放江浙沪城市（上海、江苏、浙江），${city}暂时还不能生成路书。`;

  useEffect(() => {
    const ctrl = new AbortController();
    getCmsConfig(ctrl.signal)
      .then((data) => {
        const config = data.config ?? null;
        setCmsConfig(config);
        if (!cityTouched && !cityDirtyRef.current && config?.defaultCity) {
          const configuredCity = String(config.defaultCity).trim().replace(/市$/, '');
          const nextCity = trustedCities.includes(configuredCity) ? configuredCity : '杭州';
          setCity(nextCity);
          setCityQuery(nextCity);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [cityTouched]);

  useEffect(() => {
    const ctrl = new AbortController();
    getRoutebooksByCity(city, 12, ctrl.signal)
      .then((data) => {
        if (ctrl.signal.aborted) return;
        const featured = (data?.routebooks ?? []).filter((rb) => rb?.publishStatus === 'featured');
        setFeaturedBooks(featured);
      })
      .catch(() => setFeaturedBooks([]));
    return () => ctrl.abort();
  }, [city]);

  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    const refresh = () => refreshRef.current?.();
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, []);

  function commitCity(nextCity = cityQuery) {
    const normalized = String(nextCity ?? '')
      .trim()
      .replace(/市$/, '');
    if (!normalized) return;
    cityDirtyRef.current = true;
    setCityTouched(true);
    setCity(normalized);
    setCityQuery(normalized);
    persistHomeCity(normalized);
  }

  function startFromHero() {
    const launch = () =>
      onNewBook({
        city,
        duration,
        theme: [theme],
        initialStep: 2,
        guide: `想去${city}玩 ${duration}${theme ? `，喜欢${theme}` : ''}，希望少绕路。`
      });
    if (loginRequired && !account) {
      requireLogin('登录后就能排路线。', launch);
      return;
    }
    launch();
  }

  function startFromImport() {
    const guide = guideSeed.trim();
    if (!guide) return;
    let targetCity = city;
    if (!guide.includes(city)) {
      const candidates = [...trustedCities, ...JZH_CITIES.filter((c) => !trustedCities.includes(c))];
      const detected = candidates.find((name) => name !== city && name.length >= 2 && guide.includes(name));
      if (detected) {
        targetCity = detected;
        commitCity(detected);
      }
    }
    onNewBook({ city: targetCity, duration, theme: [theme], guide, initialStep: 1, autoImport: true });
  }

  const quickCities = ['杭州', '上海', '苏州', '南京'];

  return (
    <div className="bg-white pb-16 text-ink">
      {/* Hero: city photo + import composer */}
      <section className="relative isolate overflow-hidden">
        <CityBackdrop city={city} />
        <div
          className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,rgba(10,12,16,.58)_0%,rgba(10,12,16,.52)_45%,rgba(10,12,16,.84)_100%)]"
          aria-hidden="true"
        />
        <div className="mx-auto grid max-w-[1376px] grid-cols-[minmax(0,1fr)] gap-8 px-4 pt-10 pb-8 lg:grid-cols-[minmax(0,1fr)_480px] lg:items-end lg:px-8 lg:pt-20 lg:pb-14 xl:grid-cols-[minmax(0,1fr)_520px]">
          <div className="text-white">
            <Chip tone="lemon" wrap>
              <MapPin /> {story.kicker.startsWith(city) ? story.kicker : `${city} · ${story.kicker}`}
            </Chip>
            <h1 className="mt-4 text-display-md max-[359px]:text-display-sm leading-[1.15] font-extrabold tracking-tight [text-shadow:0_2px_18px_rgba(0,0,0,.25)] lg:text-display-lg xl:text-display-xl">
              把收藏的攻略，
              <br />
              变成能照着走的路书
            </h1>
            <p className="mt-4 max-w-[36em] text-lead leading-relaxed text-white lg:text-lg">
              {cmsConfig?.heroSubtitle?.trim() || '粘贴攻略，AI 帮你把每天的路线排顺。出发前可以核对闭馆日和预约要求，还能在同程看沿途的门票和酒店。'}
            </p>
            <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="路书功能">
              <Chip tone="glass" wrap>
                <Link2 /> 攻略直接导入
              </Chip>
              <Chip tone="glass" wrap>
                <ShieldCheck /> 出发前核对
              </Chip>
              <Chip tone="glass" wrap>
                <Ticket /> 顺路看门票和酒店
              </Chip>
            </div>
            {cmsConfig?.announcements?.length > 0 && (
              <div className="mt-4 flex flex-col gap-2" aria-label="运营公告">
                {cmsConfig.announcements.slice(0, 2).map((item) => (
                  <span key={item} className="inline-flex items-center gap-2 self-start rounded-full bg-lemon px-3 py-1.5 text-sm font-semibold text-ink">
                    <Bell className="size-4" /> {item}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-panel bg-white p-4 text-ink shadow-pop sm:p-5" aria-label="导入并生成可信路书" role="group">
            <label className="block">
              <span className="text-meta font-semibold text-ink-2">攻略链接或正文</span>
              <textarea
                value={guideSeed}
                onChange={(event) => setGuideSeed(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    startFromImport();
                  }
                }}
                rows={2}
                placeholder="粘贴小红书 / 抖音链接，或写下想去的地方"
                aria-label="粘贴攻略链接或正文"
                className={`${inputClass} mt-1.5 min-h-[76px] resize-none`}
              />
            </label>
            <GuideExamples
              compact
              guide={guideSeed}
              onChange={(text, exampleCity) => {
                setGuideSeed(text);
                if (exampleCity) commitCity(exampleCity);
              }}
            />
            {!account && guideSeed.trim() && (
              <p className="mt-2 text-meta font-semibold leading-snug text-ink-2" role="status">
                {loginRequired ? '下一步会请你登录，攻略会留着。' : '登录后路书会同步到账号，换设备也能看。'}
              </p>
            )}
            <Button
              variant="primary"
              size="lg"
              className="mt-3 h-[52px] w-full text-lead"
              disabled={!cityOpen}
              onClick={guideSeed.trim() ? startFromImport : startFromHero}
            >
              {guideSeed.trim() ? <Link2 /> : <Sparkles />} {guideSeed.trim() ? '用这篇攻略排路线' : '排一条路线'}
            </Button>
            {!guideSeed.trim() && (
              <p className="mt-2.5 text-center text-meta font-medium text-ink-2">
                {loginRequired && !account ? (
                  <>
                    登录后就能排路线。
                    <button
                      type="button"
                      className="inline-flex min-h-11 items-center px-1 font-bold text-primary-strong underline underline-offset-2 sm:min-h-0"
                      onClick={() => {
                        if (cityRoutes[0]) onOpenBook(curatedRouteToRoutebook(cityRoutes[0]));
                        else document.getElementById('home-curated-title')?.scrollIntoView({ behavior: 'smooth' });
                      }}
                    >
                      先看{cityRoutes[0] ? city : '精选'}路书
                    </button>
                  </>
                ) : (
                  '没有攻略也行，按下面选的城市和玩法直接排。'
                )}
              </p>
            )}

            <div className="mt-4 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
              <label className="block min-w-0">
                <span className="text-meta font-semibold text-ink-2">目的地</span>
                <input
                  ref={cityInputRef}
                  value={cityQuery}
                  onChange={(event) => {
                    const raw = event.target.value;
                    cityDirtyRef.current = true;
                    setCityQuery(raw);
                    const clean = raw.trim().replace(/市$/, '');
                    if (trustedCities.includes(clean) || JZH_CITIES.includes(clean)) {
                      setCityTouched(true);
                      setCity(clean);
                      persistHomeCity(clean);
                    }
                  }}
                  onBlur={() => commitCity()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') commitCity();
                  }}
                  placeholder="输入目的地城市"
                  aria-label="输入目的地城市"
                  className={`${inputClass} mt-1.5`}
                />
              </label>
              <label className="block">
                <span className="text-meta font-semibold text-ink-2">天数</span>
                <select value={duration} onChange={(event) => setDuration(event.target.value)} className={`${inputClass} mt-1.5 min-w-[7.25rem]`}>
                  {durations.map((item) => (
                    <option key={item}>{item}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-2" aria-label="首批可信城市快捷选择">
              {quickCities.map((item) => {
                const active = item === city && cityQuery.trim().replace(/市$/, '') === item;
                return (
                  <button
                    type="button"
                    key={item}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => commitCity(item)}
                    aria-pressed={active}
                    className={cn(
                      'h-11 min-w-11 rounded-full px-4 text-sm font-bold sm:h-9',
                      active ? 'bg-lemon text-ink' : 'bg-canvas text-ink-2 hover:bg-line'
                    )}
                  >
                    {item}
                  </button>
                );
              })}
            </div>
            {!isTrustedCity && (
              <p
                role="status"
                className={cn('mt-2.5 rounded-tile px-3 py-2 text-meta font-semibold', cityOpen ? 'bg-sky-soft text-sky-ink' : 'bg-lemon-soft text-lemon-ink')}
              >
                {cityHint}
              </p>
            )}
            <div className="mt-4">
              <span className="text-meta font-semibold text-ink-2">想怎么玩</span>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {visibleThemes.map((item) => (
                  <button
                    type="button"
                    key={item}
                    aria-pressed={theme === item}
                    onClick={() => setTheme(item)}
                    className={cn(
                      'h-11 min-w-11 rounded-full px-4 text-sm font-semibold sm:h-9',
                      theme === item ? 'bg-ink text-white' : 'bg-canvas text-ink-2 hover:bg-line'
                    )}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-[1376px] px-4 lg:px-8">
        {/* Curated routes */}
        <section className="mt-10" aria-labelledby="home-curated-title">
          <SectionHeading id="home-curated-title" kicker={`${city} · 精选路线`} title="照着走就行的路线" />
          {cityRoutes.length + featuredBooks.length > 0 ? (
            <div
              className={cn(
                'grid grid-cols-1 gap-4',
                cityRoutes.length + featuredBooks.length > 1 && 'sm:grid-cols-2',
                cityRoutes.length + featuredBooks.length > 2 && 'lg:grid-cols-3'
              )}
            >
              {cityRoutes.map((route) => {
                const book = curatedRouteToRoutebook(route);
                return (
                  <RouteCard
                    key={route.id}
                    routebook={book}
                    image={route.image}
                    tags={route.tags}
                    curated
                    layout={cityRoutes.length + featuredBooks.length === 1 ? 'feature' : 'tall'}
                    meta={route.subtitle}
                    onOpen={() => onOpenBook(book)}
                    actions={
                      <>
                        <Button size="sm" variant="dark" onClick={() => onOpenBook(book)}>
                          <Route /> 看路书
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-sky-ink"
                          onClick={() => (onCustomize ?? onOpenBook)(book, { surface: 'home-curated' })}
                        >
                          改成我的 <ArrowRight />
                        </Button>
                      </>
                    }
                  />
                );
              })}
              {featuredBooks
                .filter((fb) => !cityRoutes.some((r) => r.id === (fb.publicId || fb.id)))
                .map((fb) => (
                  <RouteCard
                    key={fb.publicId || fb.id}
                    routebook={fb}
                    curated
                    layout={cityRoutes.length + featuredBooks.length === 1 ? 'feature' : 'tall'}
                    meta={routebookCardMeta(fb)}
                    onOpen={() => onOpenBook(fb)}
                    actions={
                      <>
                        <Button size="sm" variant="dark" onClick={() => onOpenBook(fb)}>
                          <Route /> 看路书
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-sky-ink"
                          onClick={() => (onCustomize ?? onOpenBook)(fb, { surface: 'home-featured' })}
                        >
                          改成我的 <ArrowRight />
                        </Button>
                      </>
                    }
                  />
                ))}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 rounded-panel bg-canvas px-6 py-10 text-center">
              <span className="grid size-14 place-items-center rounded-full bg-white text-primary-strong shadow-card">
                <MapPin className="size-7" />
              </span>
              <h3 className="text-lg font-extrabold">{city}还没有精选路线</h3>
              <p className="max-w-md text-copy leading-relaxed text-muted">{cityHint}</p>
              {cityOpen ? (
                <Button variant="primary" onClick={startFromHero}>
                  <Sparkles /> 生成{city}路书
                </Button>
              ) : (
                <Button variant="primary" onClick={() => cityInputRef.current?.focus()}>
                  换个城市
                </Button>
              )}
            </div>
          )}
        </section>

        {/* Destination feature */}
        <section
          className={cn(
            'mt-10 grid gap-4 overflow-hidden rounded-panel bg-ink p-5 text-white lg:mt-14 lg:p-8',
            hasCityPhotos(city) && 'lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]'
          )}
          aria-labelledby="home-destination-title"
        >
          <div className="flex flex-col justify-center">
            <span className="text-meta font-semibold tracking-wide text-lemon">目的地专题</span>
            <h2 id="home-destination-title" className="mt-2 text-title leading-tight font-extrabold lg:text-display-md">
              {city}，这个季节怎么玩
            </h2>
            <p className="mt-3 text-copy text-white/85">{story.summary}</p>
            <ul className="mt-4 flex flex-col gap-2 text-sm text-white/90">
              <li className="flex items-center gap-2">
                <Compass className="size-4 text-lemon" /> 首批可信城市：杭州 · 上海 · 苏州 · 南京
              </li>
            </ul>
            <Button variant="light" size="sm" className="mt-5 self-start" onClick={() => onOpenDestination(city)}>
              <MapPin /> 打开{city}专题
            </Button>
          </div>
          <div
            tabIndex={galleryIsGrid ? undefined : 0}
            role="region"
            className="no-scrollbar -mx-5 flex snap-x gap-3 overflow-x-auto px-5 lg:mx-0 lg:grid lg:grid-cols-2 lg:px-0"
            aria-label={`${city} 美图灵感`}
          >
            {(hasCityPhotos(city) ? cityPhotos : []).slice(0, 4).map((photo) => (
              <figure
                key={`${photo.city}-${photo.poi}-${photo.title}`}
                className="relative isolate aspect-[4/5] w-56 shrink-0 snap-start overflow-hidden rounded-card bg-white/10 lg:aspect-[4/3] lg:w-auto"
              >
                <img
                  key={photo.image}
                  src={smallImage(photo.image)}
                  alt={`${photo.poi} ${photo.title}`}
                  loading="eager"
                  className="absolute inset-0 -z-10 size-full object-cover"
                />
                <figcaption className="absolute inset-x-0 bottom-0 bg-[linear-gradient(180deg,rgba(10,12,16,0)_0%,rgba(10,12,16,.72)_42%,rgba(10,12,16,.9)_100%)] p-3 pt-10 text-white">
                  <strong className="block text-base">{photo.title}</strong>
                  <span className="flex items-center gap-1 text-xs text-white">
                    <MapPin className="size-3" /> {photo.poi}
                  </span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>

        {/* My routebooks — hide empty state on home (U12) */}
        {books.length > 0 && (
          <section className="mt-10 lg:mt-14" aria-labelledby="home-my-title">
            <SectionHeading id="home-my-title" kicker="我的路书" title="接着改，或者直接出发" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {books.map((book, idx) => (
                <RouteCard
                  key={`${book.publicId || book.id || book.city}-${idx}`}
                  routebook={book}
                  layout="row"
                  meta={routebookCardMeta(book)}
                  onOpen={() => onOpenBook(book)}
                />
              ))}
            </div>
          </section>
        )}

        <footer className="mt-12 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6 text-xs text-muted">
          <span>开放时间有依据才标为「已核对」。同一条路线满 3 人有效到场打卡，才会显示可信分。</span>
          <a href="/privacy" className="font-semibold text-ink-2 underline underline-offset-2 hover:text-ink">
            隐私与数据说明
          </a>
        </footer>
      </div>
    </div>
  );
}

function readStoredHomeCity() {
  try {
    return String(sessionStorage.getItem(HOME_CITY_STORAGE_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

function persistHomeCity(city) {
  try {
    sessionStorage.setItem(HOME_CITY_STORAGE_KEY, city);
  } catch {
    // sessionStorage 不可用（隐私模式等）时静默降级，城市仅保留内存态。
  }
}

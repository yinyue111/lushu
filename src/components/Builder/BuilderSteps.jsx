import { useEffect, useState } from 'react';
import { GENERATION_MODES } from '../../lib/generationModes';
import { AlertCircle, Check, Home, ImageUp, Link, Loader2, MapPin, Plus, Train, X } from 'lucide-react';
import { trustedCities } from '../../lib/content';
import { cities as allCities } from '../../lib/chinaCities.js';
import { Button } from '../ui/button';
import { Field, inputClass } from '../ui/field';
import { cn } from '../ui/cn';
import { cityCover, smallImage } from '../visual/theme';
import {
  averageSourcePrediction,
  budgetHint,
  budgetValueForLabel,
  DEFAULT_MEAL_PLAN,
  formatTransitWindowSummary,
  importStatusLabel,
  MEAL_PLAN_OPTIONS,
  sourcePredictionTone,
  sourcePredictionValue,
  transitHubsForCity
} from './builderModel';
import { MAX_CANDIDATE_PLACES } from '../../lib/placeCandidates.js';
import { cleanShareCommandForEditor, hasShareCommandWrapper } from '../../lib/shareCommand.js';
import { dayOptionsForMonth, isPastTripDate, parseYmd, resolveTripDate } from '../../lib/tripDate.js';
import { quickTripDatePresets } from '../../lib/preTripAdvisor.js';
import { TAP_TARGET } from '../ui/tap-target.js';
import { GuideExamples } from '../HomePage';

const TONES = {
  sky: 'bg-sky-soft text-sky-ink',
  warn: 'bg-lemon-soft text-lemon-ink',
  bad: 'bg-primary-soft text-primary-strong',
  ok: 'bg-success-soft text-success-ink'
};

/** @param {Record<string, any>} props */
export function Stepper({ labels, step, onSelectStep = undefined }) {
  return (
    <ol className="grid grid-cols-4 gap-2" aria-label="创建路书进度">
      {labels.map((label, i) => {
        const state = i === step ? 'current' : i < step ? 'done' : 'todo';
        const clickable = Boolean(onSelectStep && step < 3 && i < step);
        const content = (
          <>
            <span className={cn('block h-1.5 rounded-full', state === 'todo' ? 'bg-line' : 'bg-primary')} aria-hidden="true" />
            <span className={cn('mt-2 flex h-5 items-center gap-1 truncate text-xs font-bold', state === 'todo' ? 'text-muted' : 'text-ink')}>
              {state === 'done' && <Check className="size-3.5 shrink-0 text-success-ink" aria-hidden="true" />}
              <span className="sm:hidden">{i + 1} </span>
              <span className={cn(state !== 'current' && 'max-sm:sr-only')}>{label}</span>
              <span className="sr-only">{state === 'current' ? '，当前步骤' : state === 'done' ? '，已完成，点击返回此步' : '，未开始'}</span>
            </span>
          </>
        );
        return (
          <li key={label} aria-current={state === 'current' ? 'step' : undefined} className="min-w-0">
            {clickable ? (
              <button type="button" onClick={() => onSelectStep(i)} className="block min-h-11 w-full text-left">
                {content}
              </button>
            ) : (
              content
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** @param {Record<string, any>} props */
export function Notice({ tone = 'warn', role = 'status', children, className, ...props }) {
  return (
    <div {...props} role={role} className={cn('flex items-start gap-2 rounded-tile px-3.5 py-3 text-sm font-semibold', TONES[tone], className)}>
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

/** @param {Record<string, any>} props */
function StepTitle({ title, sub }) {
  return (
    <div className="mb-6">
      <h1 className="text-title font-extrabold tracking-tight lg:text-display-sm">{title}</h1>
      {sub && <p className="mt-1.5 max-w-[40rem] text-copy leading-relaxed text-muted">{sub}</p>}
    </div>
  );
}

/** @param {Record<string, any>} props */
export function StepCity({ cityQuery, setCityQuery, citySuggestions, commitCity, city, isTrustedCity, cityClosed = false }) {
  return (
    <section>
      <StepTitle title="想去哪座城市？" sub="杭州、上海、苏州、南京的地点资料与精选路线已整理好；其他江浙沪城市可生成 AI 草稿。" />
      <Field label="目的地城市">
        <input
          id="builder-city"
          className={cn(inputClass, 'h-14 text-lg font-semibold')}
          value={cityQuery}
          list="builder-city-options"
          onChange={(event) => {
            const value = event.target.value;
            setCityQuery(value);
            if (citySuggestions.includes(value.trim())) commitCity(value);
          }}
          onBlur={() => commitCity()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commitCity();
          }}
          placeholder="例如：杭州、上海、苏州、南京，或输入其他城市"
        />
      </Field>
      <datalist id="builder-city-options">
        {citySuggestions.map((item) => (
          <option key={item} value={item} />
        ))}
      </datalist>
      {/* Trusted cities as photo cards: the step's focal point, and the photos are the bundled city shots. */}
      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3" role="group" aria-label="首批可信城市">
        {trustedCities.map((item) => {
          const cover = cityCover(item);
          const active =
            item === city &&
            String(cityQuery ?? '')
              .trim()
              .replace(/市$/, '') === item;
          return (
            <button
              key={item}
              type="button"
              aria-pressed={active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => commitCity(item)}
              className={cn(
                'group relative isolate flex h-24 items-end overflow-hidden rounded-tile p-2.5 text-left text-white ring-offset-2 transition-shadow sm:h-32 sm:p-3',
                active ? 'ring-[3px] ring-ink' : 'ring-1 ring-line hover:ring-ink/40'
              )}
            >
              {cover && <img src={smallImage(cover)} alt="" loading="lazy" className="absolute inset-0 -z-20 size-full object-cover" />}
              <span
                className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,rgba(10,12,16,.2)_0%,rgba(10,12,16,.66)_55%,rgba(10,12,16,.88)_100%)]"
                aria-hidden="true"
              />
              {active && (
                <span className="absolute top-2 right-2 grid size-6 place-items-center rounded-full bg-white text-ink shadow-card" aria-hidden="true">
                  <Check className="size-4" />
                </span>
              )}
              <span className="min-w-0">
                <span className="flex items-center gap-1 text-copy font-extrabold sm:text-lead">
                  <MapPin className="size-4 shrink-0" aria-hidden="true" /> {item}
                </span>
                <span className="mt-0.5 block truncate text-xs font-semibold text-white max-sm:hidden">精选路线已整理</span>
              </span>
            </button>
          );
        })}
      </div>
      {cityClosed ? (
        <Notice className="mt-5" tone="warn" role="status">
          目前先开放江浙沪城市（上海、江苏、浙江），{cityQuery.trim()}暂时还不能生成路书。
        </Notice>
      ) : (
        !isTrustedCity && <Notice className="mt-5">可以先生成一份{city}的 AI 草稿。地点、营业时间和导航位置，出发前请再核对。</Notice>
      )}
    </section>
  );
}

/** 攻略里提到别的城市、却没提所选城市：提示一下，可能选错了城市。 */
export function otherCityMentioned(guide, city) {
  const text = String(guide ?? '');
  if (!text.trim() || !city || text.includes(city)) return '';
  return allCities.find((name) => name !== city && name.length >= 2 && text.includes(name)) || '';
}

/** @param {Record<string, any>} props */
export function StepGuide(props) {
  const {
    city,
    guide,
    setGuide,
    handleScreenshotFiles,
    urlsPendingImport,
    failedImportUrls,
    importState,
    importNotice,
    hasUrls,
    handleImportLinks,
    candidatePlaces,
    setCandidatePlaces,
    manualPlace,
    setManualPlace,
    addManualPlace,
    updateCandidate,
    ocrState
  } = props;
  const average = averageSourcePrediction(importState.sources);
  const includedCount = candidatePlaces.filter((place) => place.included).length;
  const hasWrapperNoise = hasShareCommandWrapper(guide);
  return (
    <section>
      <StepTitle title="导入攻略和收藏" sub={`写下在${city}想去的地方，也可以上传攻略截图。`} />
      <label className="sr-only" htmlFor="builder-guide">
        攻略链接、正文摘要或收藏地点
      </label>
      <textarea
        id="builder-guide"
        className={cn(inputClass, 'min-h-36')}
        placeholder="粘贴小红书、抖音分享口令、链接或正文，可以贴多条"
        value={guide}
        onChange={(e) => setGuide(e.target.value)}
        onPaste={(e) => {
          const pasted = e.clipboardData?.getData('text/plain') || '';
          if (!pasted || !hasShareCommandWrapper(pasted)) return;
          e.preventDefault();
          const cleaned = cleanShareCommandForEditor(pasted);
          const target = e.currentTarget;
          const start = target.selectionStart ?? guide.length;
          const end = target.selectionEnd ?? guide.length;
          const before = guide.slice(0, start);
          const after = guide.slice(end);
          const separatorBefore = before && !/\n\s*$/.test(before) ? '\n\n' : '';
          const separatorAfter = after && !/^\s*\n/.test(after) ? '\n\n' : '';
          setGuide(`${before}${separatorBefore}${cleaned}${separatorAfter}${after}`);
        }}
      />
      <GuideExamples guide={guide} onChange={setGuide} disabled={importState.loading || ocrState.loading} />
      {(hasWrapperNoise || guide.trim()) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {hasWrapperNoise && (
            <Button type="button" size="sm" variant="outline" onClick={() => setGuide(cleanShareCommandForEditor(guide))}>
              清理分享口令杂字
            </Button>
          )}
          {guide.trim() && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                const base = cleanShareCommandForEditor(guide).trim();
                const next = `${base}\n\n`;
                setGuide(next);
                const el = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('builder-guide'));
                if (el) {
                  el.focus();
                  window.requestAnimationFrame(() => el.setSelectionRange(next.length, next.length));
                }
              }}
            >
              <Plus /> 再贴一条口令或攻略
            </Button>
          )}
        </div>
      )}
      {(() => {
        const mentioned = otherCityMentioned(guide, city);
        if (!mentioned) return null;
        return (
          <p role="status" className="mt-2 flex flex-wrap items-center gap-2 text-meta font-semibold text-ink">
            <span className="inline-flex items-start gap-1.5">
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-lemon-ink" aria-hidden="true" />
              攻略里写的是{mentioned}，你选的城市是{city}。
            </span>
            {props.onSwitchCity && (
              <button
                type="button"
                onClick={() => props.onSwitchCity(mentioned)}
                className="inline-flex min-h-9 items-center rounded-full bg-ink px-3 py-1 text-xs font-bold text-white hover:opacity-90 sm:min-h-0"
              >
                切换到{mentioned}
              </button>
            )}
          </p>
        );
      })()}

      <div className={cn('mt-3 grid gap-3', hasUrls && 'sm:grid-cols-2')}>
        <label
          htmlFor="builder-screenshots"
          className="group flex cursor-pointer items-center gap-3 rounded-card border-2 border-dashed border-line-strong bg-white p-4 transition-colors hover:border-sky focus-within:border-sky"
        >
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-sky-soft text-sky-ink">
            <ImageUp className="size-5" aria-hidden="true" />
          </span>
          <span>
            <strong className="block text-copy font-extrabold">上传攻略截图（选填）</strong>
            <span id="builder-screenshot-formats" className="block text-xs text-muted">
              JPG/PNG/WebP，最多 4 张，单张 ≤ 2 MB
            </span>
          </span>
          <input
            id="builder-screenshots"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            aria-describedby="builder-screenshot-formats builder-upload-privacy"
            onChange={handleScreenshotFiles}
            className="sr-only"
          />
        </label>
        {hasUrls && (
          <div className="flex items-center gap-3 rounded-card border border-line bg-canvas p-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-white text-muted">
              <Link className="size-5" aria-hidden="true" />
            </span>
            <span>
              <strong className="block text-copy font-extrabold">公开链接分析</strong>
              <span className="text-xs text-muted">只读取公开内容</span>
            </span>
          </div>
        )}
      </div>
      <p id="builder-upload-privacy" className="mt-2 text-xs leading-relaxed text-muted">
        隐私提示：截图会上传到第三方 AI 服务做文字识别。请先裁掉姓名、手机号、订单号、证件、精确定位等敏感信息；选择文件即表示同意。
      </p>

      {(urlsPendingImport.length > 0 || failedImportUrls.length > 0 || (importState.error && hasUrls)) && (
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => handleImportLinks({ retryFailed: failedImportUrls.length > 0 })}
          disabled={importState.loading}
        >
          {importState.loading ? <Loader2 className="animate-spin" /> : <Link />}
          {importState.loading ? '导入中…' : failedImportUrls.length > 0 ? '重试失败的链接' : '分析新加的链接'}
        </Button>
      )}
      {importState.error && (
        <Notice role="alert" className="mt-3">
          {importState.error}
        </Notice>
      )}
      {importNotice && (
        <Notice tone="sky" className="mt-3">
          {importNotice}
        </Notice>
      )}
      {importState.sources.length > 0 && (
        <div className="mt-4 rounded-card border border-line bg-white p-4">
          <div role="status" aria-live="polite" aria-atomic="true">
            <div className="flex items-center justify-between gap-2">
              <strong className="text-copy font-extrabold">已查看 {importState.sources.length} 条链接</strong>
              <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-bold', TONES[sourcePredictionTone(average)])}>攻略参考分 {average}</span>
            </div>
            <p className="mt-1 text-xs text-muted">按攻略内容估算，和到场打卡的可信分分开算。</p>
          </div>
          <ul className="mt-2 divide-y divide-line">
            {importState.sources.map((s, i) => {
              const score = sourcePredictionValue(s);
              const warning = sourceWarningCopy(s.warnings?.[0], s.status === 'fetched');
              return (
                <li key={i} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <span className={cn('rounded-full px-2 py-0.5 text-xs font-bold', TONES[sourcePredictionTone(score)])}>攻略参考分 {score ?? '待计算'}</span>
                  <span className="min-w-0 flex-1 text-ink-2">
                    {s.platform || '公开链接'} · {importStatusLabel(s.status, s.unavailableReason)} · {s.title?.slice(0, 30) || '标题待补充'}
                  </span>
                  {s.status === 'fetched' && warning && <small className="w-full text-xs text-lemon-ink">{warning}</small>}
                  {s.status !== 'fetched' && (
                    <div
                      data-testid="source-restricted-fallback"
                      className="mt-1 flex w-full flex-wrap items-center justify-between gap-2 rounded-tile bg-sky-soft/70 px-3 py-2 text-xs text-ink"
                    >
                      <span className="font-semibold text-sky-ink">{warning || '没读到攻略正文。可以上传截图、粘贴正文，或直接填写地点。'}</span>
                      <span className="flex flex-wrap gap-2">
                        <label
                          htmlFor="builder-screenshots"
                          className={cn(
                            TAP_TARGET,
                            'inline-flex cursor-pointer items-center gap-1 rounded-full bg-ink px-3 py-1.5 text-xs font-bold text-white hover:opacity-90'
                          )}
                        >
                          <ImageUp className="size-3.5" aria-hidden="true" /> 上传截图
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            const el = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('builder-guide'));
                            if (el) {
                              el.focus();
                              el.setSelectionRange(el.value.length, el.value.length);
                            }
                          }}
                          className={cn(
                            TAP_TARGET,
                            'inline-flex items-center gap-1 rounded-full border border-line-strong bg-white px-3 py-1.5 text-xs font-bold text-ink hover:bg-canvas'
                          )}
                        >
                          粘贴笔记正文
                        </button>
                        <button
                          type="button"
                          onClick={() => document.getElementById('builder-manual-place')?.focus()}
                          className={cn(
                            TAP_TARGET,
                            'inline-flex items-center gap-1 rounded-full border border-line-strong bg-white px-3 py-1.5 text-xs font-bold text-ink hover:bg-canvas'
                          )}
                        >
                          <Plus className="size-3.5" aria-hidden="true" /> 手填地点
                        </button>
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="mt-6 rounded-panel border border-line bg-white p-4 shadow-card lg:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-extrabold">确认要去的地点</h2>
          <span className="rounded-full bg-sky-soft px-2.5 py-0.5 text-xs font-bold text-sky-ink" role="status" aria-live="polite">
            {includedCount > 0 ? `已选 ${includedCount} 个地点` : candidatePlaces.length > 0 ? `识别到 ${candidatePlaces.length} 个地点` : '可手动补充'}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted">默认标记为「顺路去」；点「必去」优先排入，点「不去」跳过该地点。</p>
        <div className="mt-3 flex gap-2">
          <label className="sr-only" htmlFor="builder-manual-place">
            手动补充地点
          </label>
          <input
            id="builder-manual-place"
            className={inputClass}
            value={manualPlace}
            onChange={(event) => setManualPlace(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addManualPlace();
              }
            }}
            placeholder="例如「法喜寺」"
          />
          <Button variant="dark" className="shrink-0" onClick={addManualPlace}>
            <Plus /> 添加
          </Button>
        </div>
        {candidatePlaces.length ? (
          <ul className="mt-3 grid grid-cols-1 gap-2" data-testid="candidate-place-list">
            {candidatePlaces.map((place, index) => {
              const isExplicitSkip = place.decided === true && !place.included;
              const mode = place.mustGo ? 'must' : isExplicitSkip ? 'skip' : 'optional';
              return (
                <li
                  key={`${place.name}-${index}`}
                  className={cn(
                    'flex flex-wrap items-center justify-between gap-2 rounded-tile border border-line p-2.5 pl-3',
                    !isExplicitSkip ? 'bg-white' : 'border-dashed bg-canvas'
                  )}
                >
                  <span className="min-w-0 flex-1 basis-36">
                    <strong className={cn('block truncate text-copy font-bold', isExplicitSkip && 'text-muted line-through')}>{place.name}</strong>
                    <span className="block truncate text-xs text-muted">{candidatePlaceHint(place)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1" role="group" aria-label={`${place.name} 排入方式`}>
                    <button
                      type="button"
                      aria-pressed={mode === 'must'}
                      onClick={() => updateCandidate(index, { included: true, mustGo: true, decided: true })}
                      className={cn(
                        'inline-flex min-h-11 items-center rounded-full px-2.5 text-xs font-bold transition-colors sm:min-h-8',
                        mode === 'must' ? 'bg-primary-strong text-white' : 'border border-line-strong bg-white text-ink-2 hover:bg-canvas'
                      )}
                    >
                      必去
                    </button>
                    <button
                      type="button"
                      aria-pressed={mode === 'optional'}
                      onClick={() => updateCandidate(index, { included: true, mustGo: false, decided: true })}
                      className={cn(
                        'inline-flex min-h-11 items-center rounded-full px-2.5 text-xs font-bold transition-colors sm:min-h-8',
                        mode === 'optional' ? 'bg-ink text-white' : 'border border-line-strong bg-white text-ink-2 hover:bg-canvas'
                      )}
                    >
                      顺路去
                    </button>
                    <button
                      type="button"
                      aria-pressed={mode === 'skip'}
                      onClick={() => updateCandidate(index, { included: false, mustGo: false, decided: true })}
                      className={cn(
                        'inline-flex min-h-11 items-center rounded-full px-2.5 text-xs font-bold transition-colors sm:min-h-8',
                        mode === 'skip' ? 'border border-ink-2 bg-ink-2 text-white' : 'border border-line-strong bg-white text-muted hover:bg-canvas'
                      )}
                    >
                      不去
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setCandidatePlaces((prev) => prev.filter((_, currentIndex) => currentIndex !== index))}
                      aria-label={`删除${place.name}`}
                    >
                      <X />
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-muted">粘贴攻略、导入链接、上传截图或手动添加后，识别出的地点会列在这里，方便勾选重点或删掉不想去的。</p>
        )}
        {candidatePlaces.length >= MAX_CANDIDATE_PLACES && (
          <p className="mt-2 text-meta font-semibold text-lemon-ink" role="status" data-testid="candidate-cap-hint">
            最多保留 {MAX_CANDIDATE_PLACES} 个候选地点；删掉不需要的就能继续加。
          </p>
        )}
        {(includedCount === 1 || (includedCount === 0 && candidatePlaces.length === 1)) && (
          <p className="mt-2 text-meta text-ink-2" data-testid="single-place-hint">
            只有 1 个地点，加一两个会排得更顺。
          </p>
        )}
      </div>

      {(ocrState.loading || ocrState.places.length > 0 || ocrState.warnings.length > 0) && (
        <div className="mt-4 rounded-card border border-line bg-white p-4" role="status" aria-live="polite" aria-atomic="true">
          {ocrState.loading ? (
            <p className="flex items-center gap-2 text-sm font-bold">
              <Loader2 className="size-4 animate-spin text-sky-ink" aria-hidden="true" />
              正在识别截图里的地点、时间和价格…
            </p>
          ) : (
            ocrState.places.length > 0 && (
              <>
                <p className="text-sm font-bold">从截图中识别到 {ocrState.places.length} 个地点</p>
                <ul className="mt-2 grid gap-1.5">
                  {ocrState.places.slice(0, 6).map((place, i) => (
                    <li key={`${place.name}-${i}`} className="flex items-center gap-2 text-sm text-ink-2">
                      <span className={cn('rounded-full px-2 py-0.5 text-xs font-bold', TONES.warn)}>待核对</span>
                      {place.name} · {place.time || '时间待核对'} · {place.price || '价格待核对'}
                    </li>
                  ))}
                </ul>
              </>
            )
          )}
          {ocrState.warnings.map((warning, i) => (
            <p key={i} className="mt-1.5 text-sm font-semibold text-lemon-ink">
              {warning}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

/** @param {Record<string, any>} props */
function ToggleChips({ legend, icon: Icon, options, isActive, onToggle }) {
  return (
    <fieldset>
      <legend className="mb-2 flex items-center gap-1.5 text-sm font-bold text-ink-2">
        {Icon && <Icon className="size-4 text-muted" aria-hidden="true" />}
        {legend}
      </legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const active = isActive(option);
          return (
            <button
              key={option}
              type="button"
              aria-pressed={active}
              onClick={() => onToggle(option)}
              className={cn(
                'inline-flex h-11 items-center gap-1 rounded-full border px-4 text-sm font-bold transition-colors sm:h-10',
                active ? 'border-ink bg-ink text-white' : 'border-line-strong bg-white text-ink hover:border-ink/40'
              )}
            >
              {active && <Check className="size-3.5" aria-hidden="true" />}
              {option}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** @param {Record<string, any>} props */
export function StepPrefs({
  city = '',
  constraints,
  candidateMustGo = '',
  setConstraints,
  toggleTheme,
  options,
  mode = 'fast',
  setMode = () => {},
  generation = null
}) {
  const pick = (key) => ({ isActive: (v) => constraints[key] === v, onToggle: (v) => setConstraints((p) => ({ ...p, [key]: v })) });
  const hubs = transitHubsForCity(city);
  const windowSummary = formatTransitWindowSummary(constraints);
  return (
    <section>
      <StepTitle title="你想怎么玩？" sub="先勾偏好，AI 按你的选择排路线；生成后还能改。" />
      <GenerationModePicker mode={mode} setMode={setMode} generation={generation} />
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <TripDateFields value={constraints.date} onChange={(next) => setConstraints((p) => ({ ...p, date: next }))} />
        <Field label="住宿 / 出发地">
          <span className="relative">
            <Home className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
            <input
              id="builder-base"
              className={cn(inputClass, 'pl-9')}
              value={constraints.base}
              onChange={(e) => setConstraints((p) => ({ ...p, base: e.target.value }))}
              placeholder="湖滨银泰、新街口…"
            />
          </span>
        </Field>
      </div>

      <div
        data-testid="builder-transit-window"
        className="mt-4 rounded-card border border-line bg-canvas/60 p-4"
        role="group"
        aria-labelledby="builder-transit-window-title"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 id="builder-transit-window-title" className="flex items-center gap-1.5 text-sm font-extrabold text-ink">
              <Train className="size-4 text-primary" aria-hidden="true" />
              到达和返程（选填）
            </h3>
            <p className="mt-0.5 text-meta text-muted">填好车次或航班的到达、返程时间，排路线时会尽量留出往返车站或机场的时间。</p>
          </div>
          {windowSummary && (
            <button
              type="button"
              onClick={() => setConstraints((p) => ({ ...p, arrivalTime: '', arrivalHub: '', departureTime: '', departureHub: '' }))}
              className="min-h-11 text-xs font-bold text-muted underline underline-offset-2 hover:text-ink sm:min-h-0"
            >
              清空到发信息
            </button>
          )}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="rounded-tile border border-line bg-white p-3">
            <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2">
              <Field label="第一天几点到">
                <input
                  id="builder-arrival-time"
                  type="time"
                  className={inputClass}
                  value={constraints.arrivalTime ?? ''}
                  onChange={(e) => setConstraints((p) => ({ ...p, arrivalTime: e.target.value }))}
                />
              </Field>
              <Field label="到达车站 / 机场">
                <input
                  id="builder-arrival-hub"
                  className={inputClass}
                  value={constraints.arrivalHub ?? ''}
                  onChange={(e) => setConstraints((p) => ({ ...p, arrivalHub: e.target.value }))}
                  onBlur={() =>
                    setConstraints((p) => {
                      const arr = String(p.arrivalHub ?? '').trim();
                      return arr && !String(p.departureHub ?? '').trim() ? { ...p, departureHub: arr } : p;
                    })
                  }
                  placeholder={hubs[0] || '如杭州东站'}
                />
              </Field>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="常用到达车站">
              {hubs.map((hub) => {
                const active = constraints.arrivalHub === hub;
                return (
                  <button
                    key={`arr-${hub}`}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setConstraints((p) => ({
                        ...p,
                        arrivalHub: active ? '' : hub,
                        departureHub: !active && !p.departureHub ? hub : p.departureHub
                      }))
                    }
                    className={cn(
                      'min-h-11 rounded-full border px-3 text-xs font-bold sm:min-h-8',
                      active ? 'border-ink bg-ink text-white' : 'border-line-strong bg-canvas text-ink-2 hover:bg-line'
                    )}
                  >
                    {hub}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-tile border border-line bg-white p-3">
            <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2">
              <Field label="最后一天几点走">
                <input
                  id="builder-departure-time"
                  type="time"
                  className={inputClass}
                  value={constraints.departureTime ?? ''}
                  onChange={(e) => setConstraints((p) => ({ ...p, departureTime: e.target.value }))}
                />
              </Field>
              <Field label="返程车站 / 机场">
                <input
                  id="builder-departure-hub"
                  className={inputClass}
                  value={constraints.departureHub ?? ''}
                  onChange={(e) => setConstraints((p) => ({ ...p, departureHub: e.target.value }))}
                  placeholder={hubs[0] || '如杭州东站'}
                />
              </Field>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="常用返程车站">
              {hubs.map((hub) => {
                const active = constraints.departureHub === hub;
                return (
                  <button
                    key={`dep-${hub}`}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setConstraints((p) => ({ ...p, departureHub: active ? '' : hub }))}
                    className={cn(
                      'min-h-11 rounded-full border px-3 text-xs font-bold sm:min-h-8',
                      active ? 'border-ink bg-ink text-white' : 'border-line-strong bg-canvas text-ink-2 hover:bg-line'
                    )}
                  >
                    {hub}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6 grid gap-5">
        <ToggleChips legend="玩几天" options={options.durations} {...pick('duration')} />
        <div>
          <ToggleChips
            legend="预算（每人）"
            options={options.budgets}
            isActive={(label) => budgetValueForLabel(label) === (constraints.budget ?? '')}
            onToggle={(label) => setConstraints((p) => ({ ...p, budget: budgetValueForLabel(label) }))}
          />
          <p className="mt-1.5 text-meta text-muted">{budgetHint(constraints.budget)}</p>
        </div>
        <ToggleChips legend="节奏" options={options.tempos} {...pick('tempo')} />
        <div>
          <ToggleChips
            legend="吃饭安排"
            options={options.mealPlans ?? MEAL_PLAN_OPTIONS}
            isActive={(v) => (constraints.mealPlan || DEFAULT_MEAL_PLAN) === v}
            onToggle={(v) => setConstraints((p) => ({ ...p, mealPlan: v }))}
          />
          <p className="mt-1.5 text-meta text-muted">
            {(constraints.mealPlan || DEFAULT_MEAL_PLAN) === '留出正餐时段'
              ? '默认在 11:30–13:00 与 17:30–19:00 留出午晚餐缓冲，不跨饭点硬赶路。'
              : constraints.mealPlan === '顺路简餐'
                ? '沿途吃点小吃、喝杯咖啡，给游玩多留些时间。'
                : '只排游览景点，正餐时间由你现场自由安排。'}
          </p>
        </div>
        <ToggleChips legend="和谁一起" options={options.companions} {...pick('companion')} />
        <ToggleChips legend="交通偏好" icon={Train} options={options.transports} {...pick('transport')} />
        <ToggleChips legend="主题（可多选）" options={options.themes} isActive={(v) => constraints.theme.includes(v)} onToggle={toggleTheme} />
      </div>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <Field label="必去地点" hint={candidateMustGo ? `上一步已选${candidateMustGo}，这里可以补充其他地点。` : undefined}>
          <input
            id="builder-must-go"
            className={inputClass}
            value={constraints.mustGo}
            onChange={(e) => setConstraints((p) => ({ ...p, mustGo: e.target.value }))}
            placeholder={{ 南京: '南京博物院、老门东', 上海: '武康路、外滩', 苏州: '拙政园、平江路', 杭州: '西湖、法喜寺' }[city] || `${city || ''}想去的地方`}
          />
        </Field>
        <Field label="想避开">
          <input
            id="builder-avoid"
            className={inputClass}
            value={constraints.avoid}
            onChange={(e) => setConstraints((p) => ({ ...p, avoid: e.target.value }))}
            placeholder="排队过久、商业街同质化"
          />
        </Field>
      </div>
    </section>
  );
}

/** Month/day selects (U10): no year picker; year = next upcoming on/after today. */
export function TripDateFields({ value = '', onChange, now = undefined }) {
  const clock = now ?? new Date();
  const parsed = parseYmd(value);
  const [draft, setDraft] = useState(() => (parsed ? { month: String(parsed.month), day: String(parsed.day) } : { month: '', day: '' }));

  useEffect(() => {
    const next = parseYmd(value);
    if (next) setDraft({ month: String(next.month), day: String(next.day) });
    else if (!String(value ?? '').trim()) setDraft({ month: '', day: '' });
  }, [value]);

  const days = draft.month ? dayOptionsForMonth(Number(draft.month), clock) : [];
  const past = isPastTripDate(value, clock);
  const presets = quickTripDatePresets(clock);

  function commit(month, day) {
    setDraft({ month, day });
    if (!month || !day) {
      onChange('');
      return;
    }
    const resolved = resolveTripDate(Number(month), Number(day), clock);
    onChange(resolved || '');
  }

  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-meta font-semibold text-ink-2">出行日期</legend>
      <p className="text-meta leading-snug text-muted">选好日期后，可以查看哪些场馆可能闭馆、哪些地方要提前预约。</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="快捷出行日期">
        {presets.map((preset) => {
          const active = value === preset.ymd;
          return (
            <button
              key={preset.key}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(active ? '' : preset.ymd)}
              className={cn(
                'inline-flex min-h-11 items-center rounded-full border px-3 text-xs font-bold sm:min-h-8',
                active ? 'border-ink bg-ink text-white' : 'border-line-strong bg-white text-ink-2 hover:bg-canvas'
              )}
            >
              {preset.shortLabel}
            </button>
          );
        })}
        {value && (
          <button
            type="button"
            onClick={() => commit('', '')}
            className="inline-flex min-h-11 items-center rounded-full border border-dashed border-line-strong px-2.5 text-xs font-semibold text-muted hover:bg-canvas sm:min-h-8"
          >
            暂未定
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[6rem] flex-1 flex-col gap-1">
          <span className="text-meta text-muted">月</span>
          <select
            className={inputClass}
            value={draft.month}
            aria-label="出行月份"
            onChange={(e) => {
              const month = e.target.value;
              if (!month) {
                commit('', '');
                return;
              }
              const allowed = dayOptionsForMonth(Number(month), clock);
              const day = draft.day && allowed.includes(Number(draft.day)) ? draft.day : '';
              commit(month, day);
            }}
          >
            <option value="">不填</option>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={m}>
                {m} 月
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[6rem] flex-1 flex-col gap-1">
          <span className="text-meta text-muted">日</span>
          <select
            className={inputClass}
            value={draft.day && days.includes(Number(draft.day)) ? draft.day : ''}
            aria-label="出行日"
            disabled={!draft.month}
            onChange={(e) => commit(draft.month, e.target.value)}
          >
            <option value="">不填</option>
            {days.map((d) => (
              <option key={d} value={d}>
                {d} 日
              </option>
            ))}
          </select>
        </label>
      </div>
      {past && (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-meta text-lemon-ink" role="status">
          这个日期已经过了，重新选一下
          <button
            type="button"
            className={`${TAP_TARGET} font-semibold underline underline-offset-2`}
            data-testid="past-date-clear"
            onClick={() => commit('', '')}
          >
            清空
          </button>
        </p>
      )}
    </fieldset>
  );
}

export function GenerationModePicker({ mode, setMode, generation = null }) {
  const remaining = generation && typeof generation.remaining === 'number' ? generation.remaining : null;
  const windowHours = generation?.windowHours || 24;
  return (
    <fieldset className="mt-2">
      <legend className="text-copy font-extrabold text-ink">生成方式</legend>
      {generation && remaining != null && (
        <p className={cn('mt-1.5 text-meta leading-snug', generation.limited ? 'font-semibold text-danger' : 'text-muted')} role="status">
          {generation.limited
            ? `这轮次数用完了（每 ${windowHours} 小时 ${generation.quota} 次），稍后再试`
            : `这轮还能生成 ${remaining} 次（共 ${generation.quota} 次 / ${windowHours} 小时）`}
        </p>
      )}
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {GENERATION_MODES.map((item) => {
          const active = mode === item.key;
          return (
            <label
              key={item.key}
              className={cn(
                'flex cursor-pointer gap-3 rounded-card border p-3.5 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary',
                active ? 'border-primary bg-primary-soft/60' : 'border-line bg-white hover:border-ink-2/40',
                generation?.limited && 'opacity-60'
              )}
            >
              <input
                type="radio"
                name="generation-mode"
                value={item.key}
                checked={active}
                disabled={Boolean(generation?.limited)}
                onChange={() => setMode(item.key)}
                className="mt-1 size-4 accent-[var(--color-primary,#e8553d)]"
              />
              <span className="min-w-0">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-copy font-extrabold text-ink">{item.label}</span>
                  <span className="text-meta font-semibold text-ink-2">{item.time}</span>
                </span>
                <span className="mt-1 block text-meta leading-snug text-ink-2">{item.hint}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function sourceWarningCopy(warning, fetched) {
  if (!warning) return '';
  if (/推广|广告|赞助|降低采信权重/.test(warning)) return '这篇攻略可能含有推广内容，价格和体验建议再核对。';
  if (/HTTP|抓取|404|超时|没有响应/i.test(warning)) return '没能打开这个链接，可以粘贴正文或上传截图。';
  if (/截断/.test(warning)) return '只读到了部分内容，可以把剩下的正文贴进来。';
  return fetched ? '出发前，建议再核对地点、营业时间和价格。' : '';
}

function candidatePlaceHint(place) {
  if (place?.origin === 'manual' || place?.source === '手动补充') return '你手动添加的';
  const reason = String(place?.reason || '').trim();
  if (reason === '来自你的攻略' || reason === '不太确定，确认一下？') return reason;
  if (place?.origin === 'guide-text' || place?.source === '攻略原文') return '来自你的攻略';
  if (Number(place?.confidence) >= 70) return '来自你的攻略';
  return '不太确定，确认一下？';
}

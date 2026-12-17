import { isNetworkFailure, NETWORK_ERROR_KEPT_TEXT } from './networkCopy.js';
// Client side of async routebook generation (server: server/ai/generationJobs.mjs).
// Keeps the running job id in localStorage so a reload or leaving the builder
// resumes the same job instead of starting (and paying for) a new one.
import { cancelGenerationJob, getGenerationJob } from './api.js';

const ACTIVE_JOB_KEY = 'trusted-routebook:generation-job:v1';
// Matches the server's default retention for finished jobs.
const ACTIVE_JOB_MAX_AGE_MS = 30 * 60 * 1000;

export const GENERATION_STAGE_LABELS = Object.freeze({
  parse: '解析攻略',
  match: '匹配地点',
  model: '排路线',
  geocode: '地点定位',
  route: '查路线',
  save: '保存路书'
});

/** @typedef {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>} JobStorage */

/**
 * @param {{ jobId: string, profileId?: string, city?: string, duration?: string, startedAt?: string }} job
 * @param {JobStorage | null} [storage]
 */
export function saveActiveGenerationJob(job, storage = safeLocalStorage()) {
  if (!storage || !job?.jobId) return;
  try {
    storage.setItem(ACTIVE_JOB_KEY, JSON.stringify({ ...job, startedAt: job.startedAt || new Date().toISOString() }));
  } catch {
    // Best effort: without storage the job still finishes, it just cannot be resumed.
  }
}

/** @param {JobStorage | null} [storage] */
export function readActiveGenerationJob(nowMs = Date.now(), storage = safeLocalStorage()) {
  if (!storage) return null;
  try {
    const job = JSON.parse(storage.getItem(ACTIVE_JOB_KEY) ?? 'null');
    if (!job || typeof job !== 'object' || !/^gen_[a-f0-9]{32}$/.test(String(job.jobId ?? ''))) return null;
    const startedAt = Date.parse(job.startedAt ?? '');
    if (!Number.isFinite(startedAt) || nowMs - startedAt > ACTIVE_JOB_MAX_AGE_MS) {
      storage.removeItem(ACTIVE_JOB_KEY);
      return null;
    }
    return job;
  } catch {
    return null;
  }
}

/** @param {JobStorage | null} [storage] */
export function clearActiveGenerationJob(jobId = '', storage = safeLocalStorage()) {
  if (!storage) return;
  try {
    const current = JSON.parse(storage.getItem(ACTIVE_JOB_KEY) ?? 'null');
    if (!jobId || current?.jobId === jobId) storage.removeItem(ACTIVE_JOB_KEY);
  } catch {
    storage.removeItem(ACTIVE_JOB_KEY);
  }
}

/** @returns {JobStorage | null} */
function safeLocalStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

/**
 * Follows a job until it finishes. Network hiccups retry with backoff; a 404 means
 * the server no longer knows the job (restart / expiry) and is surfaced to the caller.
 * @param {string} jobId
 * @param {{ profileId?: string, after?: number, signal?: AbortSignal, onUpdate?: (job: any) => void, fetchJob?: (jobId: string, options: { after?: number, profileId?: string }, signal?: AbortSignal) => Promise<any>, sleep?: (ms: number) => Promise<void> }} options
 */
export async function followGenerationJob(
  jobId,
  { profileId, after = 0, signal, onUpdate = () => {}, fetchJob = getGenerationJob, sleep = defaultSleep } = {}
) {
  let seq = after;
  let failures = 0;
  for (;;) {
    if (signal?.aborted) throw abortError();
    let job;
    try {
      ({ job } = await fetchJob(jobId, { after: seq, profileId }, signal));
      failures = 0;
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (error?.status === 404 || error?.status === 403) throw error;
      failures += 1;
      if (failures > 20) throw error;
      await sleep(Math.min(10000, 1000 * 2 ** Math.min(failures, 4)));
      continue;
    }
    seq = job.seq;
    onUpdate(job);
    if (TERMINAL.has(job.status)) return job;
  }
}

export function cancelActiveGeneration(jobId, profileId) {
  return cancelGenerationJob(jobId, profileId);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError() {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

/** 1:05 / 12 秒 style elapsed time. */
export function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(Number(ms) / 1000) || 0);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分钟`;
}

/**
 * One ETA line per mode (轻快 ~20–45s / 细品 ~2–3 min). Avoids contradicting
 * 「通常需要…」 with a separate 「预计还需 1 分钟」 on the same screen.
 * @returns {{ typical: string, remaining: string }}
 */
export function generationEtaText(job, elapsedMs, fallbackMode = '') {
  const estimate = job?.estimate ?? {};
  const resolvedMode = job?.mode || fallbackMode;
  const mode = resolvedMode === 'deep' ? 'deep' : 'fast';
  const fallbackRange = mode === 'fast' ? '20–45 秒' : '2–3 分钟';
  const range = String(estimate.typicalRange || fallbackRange).trim() || fallbackRange;
  const p50 = Number(estimate.p50Ms) || 0;
  const typical = `大约 ${range}`;
  // Mid of the typical band: used only to decide "still on track" vs "slower than usual".
  const reference = p50 || (mode === 'fast' ? 32000 : 135000);
  let remaining = '';
  if (elapsedMs < reference * 0.85) remaining = '正在排路线…';
  else if (elapsedMs < reference * 1.25) remaining = '还在排路线…';
  else remaining = '这次比平时慢一点，还在排路线，可以先去看看别的，稍后再回来。';
  return { typical, remaining };
}

/**
 * 「最后一次尝试：10月14日 00:41」 from the job's real failedAt; '' when the server sent none (never guessed).
 * @param {string | undefined} iso
 */
export function lastAttemptText(iso) {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `最后一次尝试：${at.getMonth() + 1}月${at.getDate()}日 ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function quotaDetail({ message = '', retryAfterSeconds, details }) {
  // 当前接口把次数和时间窗口写在错误描述里，只取该格式的数字。
  const limit = /每\s*(\d+)\s*小时\s*(\d+)\s*次/.exec(message);
  const deep = /^「细品」/.test(message);
  const quota = limit ? `${deep ? '「细品」' : ''}每 ${limit[1]} 小时最多生成 ${limit[2]} 次。` : `${deep ? '「细品」' : ''}当前生成次数已达上限，`;
  const seconds = Number(retryAfterSeconds ?? details?.retryAfterSeconds);
  const retry = Number.isFinite(seconds) && seconds > 0 ? `请等 ${formatDuration(seconds * 1000)}再试。` : '请稍后再试。';
  return quota + retry + (deep ? '也可以先用「轻快」。' : '');
}

/** Friendly copy for a failed job / request error. */
export function generationFailureCopy(error) {
  const code = String(error?.code ?? '');
  if (isNetworkFailure(error)) return { title: '没连上网络', detail: NETWORK_ERROR_KEPT_TEXT };
  if (error?.suggestFast === true) {
    return {
      title: '「细品」这次没排出来',
      detail:
        error?.fallbackTried?.mode === 'fast'
          ? '已经自动换「轻快」试过一次，也没排出来。你填的内容还在，过一会儿再试吧。'
          : '你填的内容都还在。可以换「轻快」再试一次，通常不到 1 分钟。'
    };
  }
  switch (code) {
    case 'MODEL_ERROR':
      return { title: '这次没排出来', detail: 'AI 这次没响应，路书没生成，你填的都还在。' };
    case 'MODEL_STALLED':
    case 'MODEL_TIMEOUT':
      return { title: '这次没能生成路书', detail: '等得太久，已自动停止。你填的内容还在，可以再试一次，或减少几处必去地点。' };
    case 'MODEL_BAD_OUTPUT':
    case 'MODEL_OUTPUT_TRUNCATED':
    case 'MODEL_OUTPUT_INCOMPLETE':
      return { title: '这次没排出来', detail: '这次排出来的路线缺了内容，没有保存，你填的都还在。再试一次通常就好。' };
    case 'MODEL_NOT_READY':
    case 'MODEL_FETCH_FAILED':
      return { title: '这次没排出来', detail: 'AI 这次没响应，路书没生成，你填的都还在。' };
    case 'GENERATION_QUOTA_EXCEEDED':
      return { title: '生成次数已达上限', detail: quotaDetail(error) };
    case 'GENERATION_JOBS_BUSY':
      return { title: '已有路书正在生成', detail: '你填的内容还在，这次没有开始生成新的路书。' };
    case 'GENERATION_JOB_NOT_FOUND':
      return { title: '生成进度已失效', detail: '这次的生成进度没有保留下来。你的攻略和偏好都还在，重新生成就行。' };
    case 'ACCESS_CODE_REQUIRED':
      return { title: '需要访问码', detail: '请在右上角「高级设置」里填写访问码后再生成。你填的攻略和偏好都还在。' };
    case 'ACCESS_CODE_INVALID':
      return { title: '访问码不对', detail: '请在右上角「高级设置」里检查访问码后重试。你填的攻略和偏好都还在。' };
    case 'LOCAL_ONLY':
      return { title: '暂未开放在线生成', detail: '可以先看看现成的路书。' };
    case 'RATE_LIMITED':
      return { title: '操作有点频繁', detail: '你填的内容还在。' };
    default:
      return { title: '这次没能生成路书', detail: '你填的内容还在，请稍后重试。' };
  }
}

/** True for the 403 codes that mean "fill in / fix the access code". */
export function isAccessCodeError(error) {
  return ['ACCESS_CODE_REQUIRED', 'ACCESS_CODE_INVALID'].includes(error?.code);
}

/** One hint line under the failure detail; mentions 细品 only when switching is actually offered. */
export function retryHintText(failure, mode) {
  if (failure?.code === 'GENERATION_QUOTA_EXCEEDED') return '';
  if (failure?.code === 'GENERATION_JOBS_BUSY') return '等这份路书生成完，或取消后再试。';
  if (failure?.code === 'RATE_LIMITED') return '请稍等 1 分钟再试。';
  return failure?.suggestDeep && mode === 'fast' ? '可以马上再试一次，或者换「细品」慢慢排（大约 2–3 分钟）。' : '可以马上再试一次。';
}

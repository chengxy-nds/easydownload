'use strict';
/**
 * POST /api/transcribe  { url: "<视频直链 https>" }
 * 提取字幕：双通道，优先硅基流动（国内，SenseVoiceSmall 免费模型），
 * 没有硅基流动 key 时回退 Groq Whisper；两个 key 都没配明确返回
 * transcribe_not_configured，不假成功。key 只从环境变量读，代码里不写死：
 *   SILICONFLOW_API_KEY（主） / GROQ_API_KEY（备）
 * 硅基流动不支持传 URL：服务端先把视频直链下载下来（走 _cdn.safeFetch 的
 * 平台域名白名单 + Referer，防 SSRF；上限 50MB）再 multipart 上传。
 * 它只返回纯文本、没有时间戳，segments 按标点切句、start/end 为 null，
 * 不编造时间戳。Groq 通道传 url 直链，返回带时间戳的 segments。
 * 响应带 provider 字段标明走了哪家。
 * 这是公开站点、烧的是站长的免费额度，所以两道防滥用：
 * 1) Origin/Referer 必须属于本站域名或本地开发地址，直接调接口拒绝；
 * 2) 内存 IP 限流，每 IP 每小时 20 次（Serverless 多实例下是近似限流，
 *    够挡住随手刷接口的人，不承诺精确）。
 * 返回 { ok, provider, text, segments: [{start, end, text}], duration }，
 * 失败 { ok:false, errorCode, error }，前端按 errorCode 显示人话。
 */
const { safeFetch } = require('./_cdn');

const SILICONFLOW_URL = 'https://api.siliconflow.cn/v1/audio/transcriptions';
const SILICONFLOW_MODEL = 'FunAudioLLM/SenseVoiceSmall';
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_MODEL = 'whisper-large-v3';
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024; // 硅基流动文件上限约 50MB
const DOWNLOAD_TIMEOUT_MS = 20000;
const SILICONFLOW_TIMEOUT_MS = 35000; // 下载 20s + 转写 35s，压在 Vercel 60s 内
const GROQ_TIMEOUT_MS = 55000;
const RATE_LIMIT_PER_HOUR = 20;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const ALLOWED_HOSTS = new Set(['easydownload.xiaofucode.com', 'localhost', '127.0.0.1']);

// ip -> 最近一小时的请求时间戳数组（进程内存，实例回收即清零）
const rateBuckets = new Map();

function isAllowedOrigin(req) {
  const headers = req.headers || {};
  const raw = headers.origin || headers.referer || headers.referrer || '';
  if (!raw) return false;
  try {
    return ALLOWED_HOSTS.has(new URL(raw).hostname.toLowerCase());
  } catch (e) {
    return false;
  }
}

function clientIp(req) {
  const headers = req.headers || {};
  const xff = headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function rateLimited(ip, now) {
  const cutoff = now - RATE_WINDOW_MS;
  const bucket = (rateBuckets.get(ip) || []).filter((t) => t > cutoff);
  if (bucket.length >= RATE_LIMIT_PER_HOUR) {
    rateBuckets.set(ip, bucket);
    return true;
  }
  bucket.push(now);
  rateBuckets.set(ip, bucket);
  return false;
}

async function readJsonBody(req) {
  // Vercel 会把 JSON body 解析进 req.body；本地直调时可能是字符串或流。
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      try { return JSON.parse(req.body); } catch (e) { return null; }
    }
    return req.body;
  }
  if (typeof req.on !== 'function') return null;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (e) {
    return null;
  }
}

function fail(res, status, errorCode, error) {
  return res.status(status).json({ ok: false, errorCode, error });
}

function normalizeSegments(data) {
  const segs = Array.isArray(data && data.segments) ? data.segments : [];
  return segs
    .map((s) => ({
      start: Number(s && s.start) || 0,
      end: Number(s && s.end) || 0,
      text: String((s && s.text) || '').trim(),
    }))
    .filter((s) => s.text);
}

/** SenseVoice 返回文本可能带 <|zh|><|HAPPY|> 这类语言/情绪标签，清洗掉。 */
function cleanSenseVoiceText(text) {
  return String(text || '')
    .replace(/<\|[^|]*\|>/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** 无时间戳时按标点切句，start/end 为 null，不估算时间戳。 */
function splitSentences(text) {
  const parts = String(text || '').match(/[^。！？；…\n]+[。！？；…]*/g) || [];
  return parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((t) => ({ start: null, end: null, text: t }));
}

async function fetchWithTimeout(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 下载视频直链（硅基流动要上传文件）。走 safeFetch 的平台 CDN 白名单，
 * 超过 50MB 抛 code=TOO_LARGE；其余失败抛普通错误，调用方映射。
 * 返回 { buffer, contentType }。
 */
async function downloadVideo(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT_MS);
  let upstream;
  try {
    upstream = await safeFetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok) {
    const err = new Error('视频直链下载失败 HTTP ' + upstream.status);
    err.code = 'DOWNLOAD_FAILED';
    throw err;
  }
  const declared = Number(
    upstream.headers && upstream.headers.get && upstream.headers.get('content-length')
  );
  if (declared > MAX_DOWNLOAD_BYTES) {
    const err = new Error('视频超过 50MB');
    err.code = 'TOO_LARGE';
    throw err;
  }
  const contentType =
    (upstream.headers && upstream.headers.get && upstream.headers.get('content-type')) ||
    'video/mp4';
  let buffer;
  if (upstream.body && typeof upstream.body.getReader === 'function') {
    // 流式读，边读边查上限，避免大文件先吃满内存
    const reader = upstream.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_DOWNLOAD_BYTES) {
        try { await reader.cancel(); } catch (e) { /* 忽略 */ }
        const err = new Error('视频超过 50MB');
        err.code = 'TOO_LARGE';
        throw err;
      }
      chunks.push(Buffer.from(value));
    }
    buffer = Buffer.concat(chunks);
  } else {
    buffer = Buffer.from(await upstream.arrayBuffer());
    if (buffer.byteLength > MAX_DOWNLOAD_BYTES) {
      const err = new Error('视频超过 50MB');
      err.code = 'TOO_LARGE';
      throw err;
    }
  }
  return { buffer, contentType: String(contentType).split(';')[0].trim() || 'video/mp4' };
}

async function transcribeSiliconFlow(res, url, apiKey) {
  let file;
  try {
    file = await downloadVideo(url);
  } catch (e) {
    if (e && e.code === 'TOO_LARGE') {
      return fail(res, 413, 'transcribe_too_large', '这个视频太大了（超过 50MB），转写不了。');
    }
    const timedOut = e && e.name === 'AbortError';
    return fail(
      res, 502, 'transcribe_fetch_failed',
      timedOut
        ? '视频下载超时了，稍后再试。'
        : '视频拉不下来，链接可能过期了，重新解析再试。'
    );
  }

  const form = new FormData();
  form.append('file', new Blob([file.buffer], { type: file.contentType }), 'video.mp4');
  form.append('model', SILICONFLOW_MODEL);

  let sfRes;
  try {
    sfRes = await fetchWithTimeout(SILICONFLOW_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    }, SILICONFLOW_TIMEOUT_MS);
  } catch (e) {
    const timedOut = e && e.name === 'AbortError';
    return fail(
      res, 502, 'transcribe_failed',
      timedOut ? '转写超时了，长视频可能要分段或稍后再试。' : '转写服务连不上，稍后再试。'
    );
  }

  if (!sfRes.ok) {
    // 只读状态码映射错误，不把上游响应原文透传给前端
    try { await sfRes.text(); } catch (e) { /* 忽略 */ }
    if (sfRes.status === 401 || sfRes.status === 403) {
      return fail(res, 503, 'transcribe_not_configured', '字幕功能还没开通（key 或实名可能没配好）。');
    }
    if (sfRes.status === 429) {
      return fail(res, 429, 'transcribe_quota', '今天的免费转写额度用完了，明天再试。');
    }
    if (sfRes.status === 400 || sfRes.status === 413 || sfRes.status === 415) {
      // 格式不支持（mp4 容器接受度待真 key 验证）或文件问题都落这里
      return fail(res, 502, 'transcribe_fetch_failed', '这个视频的格式转写服务不接受，换一条试试。');
    }
    return fail(res, 502, 'transcribe_failed', '转写失败了，稍后再试。');
  }

  let data = null;
  try {
    data = await sfRes.json();
  } catch (e) {
    data = null;
  }
  if (!data || typeof data.text !== 'string') {
    return fail(res, 502, 'transcribe_failed', '转写结果读不出来，稍后再试。');
  }
  const text = cleanSenseVoiceText(data.text);
  return res.status(200).json({
    ok: true,
    provider: 'siliconflow',
    text,
    segments: splitSentences(text),
    duration: Number(data.duration) || null,
  });
}

async function transcribeGroq(res, url, apiKey) {
  const form = new FormData();
  form.append('url', url);
  form.append('model', GROQ_MODEL);
  form.append('language', 'zh');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  form.append('temperature', '0');

  let groqRes;
  try {
    groqRes = await fetchWithTimeout(GROQ_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    }, GROQ_TIMEOUT_MS);
  } catch (e) {
    const timedOut = e && e.name === 'AbortError';
    return fail(
      res, 502, 'transcribe_failed',
      timedOut ? '转写超时了，长视频可能要分段或稍后再试。' : '转写服务连不上，稍后再试。'
    );
  }

  if (!groqRes.ok) {
    try { await groqRes.text(); } catch (e) { /* 忽略 */ }
    if (groqRes.status === 401 || groqRes.status === 403) {
      return fail(res, 503, 'transcribe_not_configured', '字幕功能还没开通。');
    }
    if (groqRes.status === 429) {
      return fail(res, 429, 'transcribe_quota', '今天的免费转写额度用完了，明天再试。');
    }
    if (groqRes.status === 400) {
      return fail(res, 502, 'transcribe_fetch_failed', '转写服务拉不到这个视频，链接可能过期了，重新解析再试。');
    }
    return fail(res, 502, 'transcribe_failed', '转写失败了，稍后再试。');
  }

  let data = null;
  try {
    data = await groqRes.json();
  } catch (e) {
    data = null;
  }
  if (!data || typeof data.text !== 'string') {
    return fail(res, 502, 'transcribe_failed', '转写结果读不出来，稍后再试。');
  }
  return res.status(200).json({
    ok: true,
    provider: 'groq',
    text: data.text.trim(),
    segments: normalizeSegments(data),
    duration: Number(data.duration) || null,
  });
}

async function handler(req, res) {
  if (req.method !== 'POST') {
    return fail(res, 405, 'method_not_allowed', '仅支持 POST。');
  }
  if (!isAllowedOrigin(req)) {
    return fail(res, 403, 'forbidden_origin', '请在 EasyDownload 页面里使用提取字幕。');
  }
  const body = await readJsonBody(req);
  const url = body && typeof body.url === 'string' ? body.url.trim() : '';
  let parsed = null;
  try { parsed = new URL(url); } catch (e) { parsed = null; }
  if (!parsed || parsed.protocol !== 'https:') {
    return fail(res, 400, 'bad_params', '视频链接不对，重新解析一次再试。');
  }
  if (rateLimited(clientIp(req), Date.now())) {
    return fail(res, 429, 'rate_limited', '这一小时提取太多次了，过会儿再试。');
  }
  // 双通道：硅基流动优先（国内），Groq 备用，都没有明确报未开通
  const sfKey = process.env.SILICONFLOW_API_KEY;
  if (sfKey) return transcribeSiliconFlow(res, url, sfKey);
  const groqKey = process.env.GROQ_API_KEY;
  if (groqKey) return transcribeGroq(res, url, groqKey);
  return fail(res, 503, 'transcribe_not_configured', '字幕功能还没开通。');
}

module.exports = handler;
// 单测用：清掉限流桶，避免用例之间互相影响；纯函数一并导出方便单测
module.exports._resetRateLimit = () => rateBuckets.clear();
module.exports._cleanSenseVoiceText = cleanSenseVoiceText;
module.exports._splitSentences = splitSentences;

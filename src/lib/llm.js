import { requestOptions, resolveEndpoint, resolveExtraBody, resolveModel } from './providers.js';

const ANTHROPIC_VERSION = '2023-06-01';

export class LlmError extends Error {
  // code: NO_KEY | AUTH | NOT_FOUND | QUOTA | HTTP | NETWORK | CONFIG | ABORT | TIMEOUT | EMPTY
  constructor(message, code = 'HTTP') {
    super(message);
    this.name = 'LlmError';
    this.code = code;
  }
}

function authHeaders(def, apiKey) {
  if (def.api === 'anthropic') {
    return {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      // 请求带着扩展的 Origin，没有这个头 Anthropic 会按「浏览器直连」拒绝
      'anthropic-dangerous-direct-browser-access': 'true',
    };
  }
  return { authorization: `Bearer ${apiKey}` };
}

function checkBase(def, base) {
  if (!base) throw new LlmError(`${def.name} 的接口地址为空，请在设置里填写`, 'CONFIG');
  if (!/^https?:\/\//i.test(base)) throw new LlmError(`${def.name} 的接口地址需要以 http:// 或 https:// 开头`, 'CONFIG');
}

function maxTokensOf(def, cfg) {
  const custom = Number(cfg.maxTokens);
  return custom > 0 ? Math.floor(custom) : def.defaultMaxTokens;
}

function buildChatRequest(def, cfg, { system, user }, stream) {
  const base = resolveEndpoint(def, cfg);
  checkBase(def, base);
  const model = resolveModel(def, cfg);
  const headers = { 'content-type': 'application/json', ...authHeaders(def, cfg.apiKey.trim()) };
  const limit = maxTokensOf(def, cfg);
  let extra;
  try {
    extra = resolveExtraBody(def, cfg);
  } catch (error) {
    throw new LlmError(`${def.name} 的附加参数不是有效的 JSON 对象：${error.message}`, 'CONFIG');
  }
  // 思考预算、Fast 模式对应的字段；附加参数放在它们后面，同名字段以附加参数为准。
  // 附加参数里自己写了控制思考的字段时，思考预算不生成字段
  const options = requestOptions(def, cfg, extra);

  if (def.api === 'anthropic') {
    return {
      url: `${base}/messages`,
      headers,
      body: { model, max_tokens: limit || 16000, ...options, ...extra, system, messages: [{ role: 'user', content: user }], stream },
    };
  }
  // 除了思考、Fast 和附加参数外只发最少的字段：不同服务 / 模型对 temperature 等参数的支持不一样，发了反而容易报错
  const body = { model, ...options, ...extra, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], stream };
  if (limit) body[def.maxTokensField ?? 'max_tokens'] = limit;
  return { url: `${base}/chat/completions`, headers, body };
}

const STATUS_HINTS = {
  400: '请求参数有误，常见原因是模型名称不对，或这个模型不支持所选的思考预算 / Fast 模式（可以把思考预算改成「不指定」试试）',
  401: 'API Key 无效或已过期',
  402: '账户余额不足',
  403: '没有权限，检查 Key 的权限或所在地区',
  404: '接口地址或模型名称不存在',
  429: '请求太频繁或额度已用完',
  500: '服务端出错',
  502: '网关错误',
  503: '服务暂时不可用',
};

// 各家错误体的格式都不一样，尽量取出可读的说明
function errorDetail(body) {
  if (!body) return '';
  const obj = Array.isArray(body) ? body[0] : body;
  const err = obj?.error;
  return (typeof err === 'string' ? err : err?.message || err?.msg)
    || obj?.message || obj?.msg || obj?.base_resp?.status_msg || '';
}

async function errorFromResponse(def, res) {
  const raw = await res.text().catch(() => '');
  let detail;
  try {
    detail = errorDetail(JSON.parse(raw));
  } catch {
    detail = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  }
  const hint = STATUS_HINTS[res.status];
  // 这几种是配置问题，重试没用（整页翻译据此停下来）；400 不算：有的服务对单条内容审核不过也回 400
  const code = { 401: 'AUTH', 403: 'AUTH', 402: 'QUOTA', 404: 'NOT_FOUND' }[res.status] ?? 'HTTP';
  return new LlmError(`${def.name} 返回 ${res.status}${hint ? `（${hint}）` : ''}${detail ? `：${detail}` : ''}`, code);
}

// 有的服务出错时仍返回 200：MiniMax 把错误放在 base_resp 里，OpenAI 兼容接口在流里夹 error
function throwIfBodyError(def, json) {
  if (!json || typeof json !== 'object') return;
  if (json.error) throw new LlmError(`${def.name} 返回错误：${errorDetail(json) || JSON.stringify(json.error)}`);
  if (json.type === 'error') throw new LlmError(`${def.name} 返回错误：${json.error?.message ?? '未知错误'}`);
  const status = json.base_resp?.status_code;
  if (status !== undefined && status !== 0) {
    const code = status === 1004 || status === 2049 ? 'AUTH' : status === 1008 ? 'QUOTA' : 'HTTP';
    throw new LlmError(`${def.name} 返回错误 ${status}：${json.base_resp.status_msg ?? ''}`, code);
  }
}

function deltaOf(def, json) {
  if (def.api === 'anthropic') {
    return json.type === 'content_block_delta' && json.delta?.type === 'text_delta' ? json.delta.text : '';
  }
  // 推理模型的思考过程在 reasoning_content 里，这里只取正文
  const content = json.choices?.[0]?.delta?.content;
  return typeof content === 'string' ? content : '';
}

function fullTextOf(def, json) {
  if (def.api === 'anthropic') {
    return (json.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
  const content = json.choices?.[0]?.message?.content;
  if (Array.isArray(content)) return content.map((c) => c.text ?? '').join('');
  return typeof content === 'string' ? content : '';
}

// 逐行读取 SSE，产出每个 data: 后面的内容
async function* readSse(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (line.startsWith('data:')) yield line.slice(5).trimStart();
      }
    }
    if (buffer.startsWith('data:')) yield buffer.slice(5).trimStart();
    finished = true;
  } finally {
    // 提前结束（[DONE] 或出错）时关掉连接
    if (!finished) reader.cancel().catch(() => {});
  }
}

// 中止有两种：用户取消（ABORT，界面上不提示）和 AbortSignal.timeout 超时（TIMEOUT，要报错）
function abortError(signal) {
  return signal?.reason?.name === 'TimeoutError'
    ? new LlmError('请求超时，检查网络或接口地址', 'TIMEOUT')
    : new LlmError('已取消', 'ABORT');
}

async function send(def, url, init, signal) {
  try {
    return await fetch(url, { ...init, signal });
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    const host = (() => { try { return new URL(url).host; } catch { return url; } })();
    throw new LlmError(`无法连接 ${def.name}（${host}）：${error.message}。检查网络、代理或接口地址`, 'NETWORK');
  }
}

// 流式对话。onText 每收到一段就拿到「到目前为止的完整原文」，返回最终原文；
// onActivity 每收到一条数据都调用（包括还没有正文的思考阶段），后台用它保持 Service Worker 活动
export async function streamChat(def, cfg, prompt, { signal, onText, onActivity } = {}) {
  if (!cfg?.apiKey?.trim()) throw new LlmError(`还没有填写 ${def.name} 的 API Key`, 'NO_KEY');
  const req = buildChatRequest(def, cfg, prompt, true);
  const res = await send(def, req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body) }, signal);
  if (!res.ok) throw await errorFromResponse(def, res);

  let text = '';
  // 处理一条 SSE 数据，返回 true 表示流结束了
  const consume = (data) => {
    onActivity?.();
    if (data === '[DONE]') return true;
    let json;
    try {
      json = JSON.parse(data);
    } catch {
      return false;
    }
    throwIfBodyError(def, json);
    const piece = deltaOf(def, json);
    if (piece) {
      text += piece;
      onText?.(text);
    }
    return def.api === 'anthropic' && json.type === 'message_stop';
  };

  try {
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('text/event-stream')) {
      // 有的服务或中转忽略 stream 参数直接返回整段 JSON；MiniMax 出错时也是 200 + JSON；
      // 也有中转照样发 SSE，只是 content-type 写错了
      const raw = await res.text();
      let json = null;
      try {
        json = JSON.parse(raw);
      } catch {
        for (const line of raw.split(/\r?\n/)) {
          if (line.startsWith('data:') && consume(line.slice(5).trimStart())) break;
        }
        if (text) return text;
      }
      throwIfBodyError(def, json);
      text = json ? fullTextOf(def, json) : '';
      if (!text) throw new LlmError(`${def.name} 返回了空结果`, 'EMPTY');
      onText?.(text);
      return text;
    }

    for await (const data of readSse(res.body)) {
      if (consume(data)) break;
    }
    return text;
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    if (error instanceof LlmError) throw error;
    throw new LlmError(`读取 ${def.name} 的回复时出错：${error.message}`, 'NETWORK');
  }
}

// 拉取模型列表（OpenAI 兼容接口和 Anthropic 都提供 GET /models）
export async function listModels(def, cfg, { signal } = {}) {
  if (!cfg?.apiKey?.trim()) throw new LlmError(`还没有填写 ${def.name} 的 API Key`, 'NO_KEY');
  const base = resolveEndpoint(def, cfg);
  checkBase(def, base);
  const url = def.api === 'anthropic' ? `${base}/models?limit=1000` : `${base}/models`;
  const res = await send(def, url, { headers: authHeaders(def, cfg.apiKey.trim()) }, signal ?? AbortSignal.timeout(20000));
  if (!res.ok) throw await errorFromResponse(def, res);
  const json = await res.json().catch(() => null);
  throwIfBodyError(def, json);
  const list = json?.data ?? json?.models ?? [];
  // Gemini 的 OpenAI 兼容接口返回的 id 带 models/ 前缀，对话接口不需要
  const ids = list.map((m) => String(m.id ?? m.name ?? '').replace(/^models\//, '')).filter(Boolean);
  if (!ids.length) throw new LlmError(`${def.name} 没有返回模型列表`, 'EMPTY');
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

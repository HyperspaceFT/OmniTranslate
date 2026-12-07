// 支持的模型服务。Anthropic 走自家的 Messages API，其余都走 OpenAI 兼容的 Chat Completions 接口。
// endpoints 里的 url 是接口前缀：OpenAI 兼容的拼上 /chat/completions、/models，Anthropic 拼上 /messages、/models。
// models 只是设置页输入框的候选项，模型名可以随便填，也可以点「获取模型列表」从服务端拉取。
// 默认模型和参数按 2026 年 12 月各家官方文档选的：翻译要快，所以默认挑便宜的快速模型，并把思考关掉或调到最低。
//
// extraBody：默认附加到请求体里的参数（设置页可以改）。各家关闭 / 降低思考的写法都不一样：
//   OpenAI、Gemini、Kimi 用 reasoning_effort；DeepSeek 用 thinking；通义千问用 enable_thinking；
//   MiniMax 的 reasoning_split 让思考过程单独放进 reasoning_content，不混在正文里
// maxTokensField / defaultMaxTokens：输出上限用哪个参数名、默认传多少（0 表示不传，由服务端决定）。
//   思考型模型的思考也算在上限里，上限给小了正文会被截断，所以除非必须，都不传
export const PROVIDERS = [
  {
    id: 'openai',
    name: 'OpenAI',
    api: 'openai',
    endpoints: [{ id: 'default', label: '官方', url: 'https://api.openai.com/v1' }],
    defaultModel: 'gpt-6-luna',
    models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
    extraBody: { reasoning_effort: 'low' },
    // 推理模型不接受 max_tokens
    maxTokensField: 'max_completion_tokens',
    defaultMaxTokens: 0,
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    api: 'anthropic',
    endpoints: [{ id: 'default', label: '官方', url: 'https://api.anthropic.com/v1' }],
    defaultModel: 'claude-sonnet-5-5',
    models: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-fable-5-2'],
    extraBody: {},
    // Messages API 必须带 max_tokens；自适应思考默认开着，也算在里面，所以留足余量
    maxTokensField: 'max_tokens',
    defaultMaxTokens: 16000,
    keyUrl: 'https://platform.claude.com/settings/keys',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    api: 'openai',
    endpoints: [{ id: 'default', label: '官方', url: 'https://generativelanguage.googleapis.com/v1beta/openai' }],
    defaultModel: 'gemini-3.5-flash-lite',
    models: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'],
    // Gemini 3 / 4 的思考关不掉；gemini-3.8-flash 不接受 minimal，low 各型号都认
    extraBody: { reasoning_effort: 'low' },
    maxTokensField: 'max_tokens',
    defaultMaxTokens: 0,
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'grok',
    name: 'xAI Grok',
    api: 'openai',
    endpoints: [{ id: 'default', label: '官方', url: 'https://api.x.ai/v1' }],
    defaultModel: 'grok-4.20-0309-non-reasoning',
    models: ['grok-4.20-0309-non-reasoning', 'grok-4.3', 'grok-4.7'],
    // 默认模型本身不思考；reasoning_effort 只有部分型号接受，发了反而可能 400
    extraBody: {},
    maxTokensField: 'max_completion_tokens',
    defaultMaxTokens: 0,
    keyUrl: 'https://console.x.ai',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    api: 'openai',
    endpoints: [{ id: 'default', label: '官方', url: 'https://api.deepseek.com' }],
    defaultModel: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    // 思考默认开启且强度为 high，翻译用不着
    extraBody: { thinking: { type: 'disabled' } },
    maxTokensField: 'max_tokens',
    defaultMaxTokens: 8192,
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  {
    id: 'qwen',
    name: '通义千问 Qwen',
    api: 'openai',
    endpoints: [
      { id: 'cn', label: '中国（北京）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      { id: 'intl', label: '国际（新加坡）', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
    ],
    defaultModel: 'qwen3.8-flash',
    models: ['qwen3.8-flash', 'qwen3.7-plus', 'qwen4-max'],
    // 混合思考模型默认开着思考
    extraBody: { enable_thinking: false },
    maxTokensField: 'max_tokens',
    defaultMaxTokens: 0,
    keyUrl: 'https://bailian.console.aliyun.com/',
  },
  {
    id: 'kimi',
    name: 'Kimi 月之暗面',
    api: 'openai',
    endpoints: [
      { id: 'cn', label: '中国', url: 'https://api.moonshot.cn/v1' },
      { id: 'intl', label: '国际', url: 'https://api.moonshot.ai/v1' },
    ],
    defaultModel: 'kimi-k3.1-pro-highspeed',
    models: ['kimi-k3.1-pro-highspeed', 'kimi-k3.1-pro', 'kimi-k3'],
    // K3 一直在思考，不接受 thinking 参数，只能把强度从默认的 max 调到 low
    extraBody: { reasoning_effort: 'low' },
    maxTokensField: 'max_completion_tokens',
    defaultMaxTokens: 0,
    keyUrl: 'https://platform.kimi.com/',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    api: 'openai',
    endpoints: [
      { id: 'cn', label: '中国', url: 'https://api.minimax.cn/v1' },
      { id: 'cn-legacy', label: '中国（旧域名）', url: 'https://api.minimaxi.com/v1' },
      { id: 'intl', label: '国际', url: 'https://api.minimax.io/v1' },
    ],
    defaultModel: 'MiniMax-M3.1-Flash',
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M4', 'MiniMax-M3'],
    // M4 / M3.1-Flash 必须思考，也只接受 reasoning_split: true
    extraBody: { reasoning_split: true },
    // max_tokens 把思考也算进去，给小了正文会是空的
    maxTokensField: 'max_completion_tokens',
    defaultMaxTokens: 0,
    keyUrl: 'https://platform.minimax.cn/',
  },
];

export function providerById(id) {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];
}

// 实际请求用的接口前缀（去掉末尾的斜杠）。自定义地址可以填代理或中转服务
export function resolveEndpoint(def, cfg) {
  if (cfg?.endpoint === 'custom') return (cfg.customUrl ?? '').trim().replace(/\/+$/, '');
  const preset = def.endpoints.find((e) => e.id === cfg?.endpoint) ?? def.endpoints[0];
  return preset.url;
}

export function resolveModel(def, cfg) {
  return (cfg?.model ?? '').trim() || def.defaultModel;
}

// 设置里 extraBody 留空表示用默认值；填 {} 表示什么都不附加
export function resolveExtraBody(def, cfg) {
  const text = (cfg?.extraBody ?? '').trim();
  if (!text) return structuredClone(def.extraBody ?? {});
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('附加参数必须是 JSON 对象');
  return value;
}

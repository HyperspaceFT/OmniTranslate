// 支持的模型服务。Anthropic 走自家的 Messages API，其余都走 OpenAI 兼容的 Chat Completions 接口。
// endpoints 里的 url 是接口前缀：OpenAI 兼容的拼上 /chat/completions、/models，Anthropic 拼上 /messages、/models。
// models 只是设置页输入框的候选项，模型名可以随便填，也可以点「获取模型列表」从服务端拉取。
// 默认模型和参数按 2026 年 12 月各家官方文档选的。
//
// reasoning：思考预算。levels 是这家能选的档位，default 是默认档位（翻译要快，默认挑最快的一档），
//   body(level, model) 把档位换成这家的请求字段。各家写法不一样，有的还要看具体模型，见各自的注释。
//   另外每家都有「不指定」一档（auto），什么都不发，由服务端决定。
//   fields 是这家控制思考的字段（点号表示嵌套）：附加参数里写了其中任何一个，就不再生成思考字段，以附加参数为准，
//   免得两套写法一起发出去（有的服务会直接 400）
// fast：Fast 模式。default 是没动过开关时的默认值（可以是按模型名判断的函数），
//   body(model) 返回要加的请求字段；model(name, on) 返回开 / 关时实际用的模型名。没有的服务不显示开关
// note：设置页的说明，可以是按模型名生成的函数
// extraBody：默认附加到请求体里的参数（设置页可以改），同名字段会覆盖上面两项生成的字段
// maxTokensField / defaultMaxTokens：输出上限用哪个参数名、默认传多少（0 表示不传，由服务端决定）。
//   思考型模型的思考也算在上限里，上限给小了正文会被截断，所以除非必须，都不传
const LEVEL_LABELS = {
  off: '关闭', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', auto: '不指定（由服务端决定）',
};
export const LEVEL_SHORT_LABELS = {
  off: '关', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', auto: '自动',
};

// Claude：这几个模型的思考关不掉，「关闭」只能退成最低的 effort
const CLAUDE_ALWAYS_THINKS = /^claude-(opus-5-5|fable|mythos)/;
// Claude：Fast 模式只有这几个模型支持，别的模型带上 speed 会报错
const CLAUDE_FAST = /^claude-(opus-5-5|fable-5-2|mythos-5-2)/;
// OpenAI：这几个模型不接受 reasoning_effort: none
const OPENAI_NO_NONE = /^gpt-6(-astra|\.1-sol|\.2-)/;
// OpenAI：官方只列了这两个模型的 Fast 价格，别的模型不发 service_tier
const OPENAI_FAST = /^gpt-6(-luna|\.1-terra)/;
// Grok：接受 reasoning_effort 的型号（4.3、4.5、4.6、4.7…）；grok-4.20 系列接不接受文档没写，不发
const GROK_EFFORT = /^grok-4\.[3-9](?!\d)/;
// Gemini：「很高」(xhigh) 只有这两个模型支持
const GEMINI_XHIGH = /^gemini-4-(hydrogen|neon)/;
// Kimi：只有 K3.1 Pro 有高速版
const KIMI_PRO = /^kimi-k3\.1-pro(-highspeed)?$/;

export const PROVIDERS = [
  {
    id: 'openai',
    name: 'OpenAI',
    api: 'openai',
    endpoints: [{ id: 'default', label: '官方', url: 'https://api.openai.com/v1' }],
    defaultModel: 'gpt-6.1-terra',
    models: ['gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-astra'],
    reasoning: {
      levels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
      default: 'off',
      levelsFor: (model) => (OPENAI_NO_NONE.test(model) ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['off', 'low', 'medium', 'high', 'xhigh', 'max']),
      note: '「关闭」最快。GPT-6 Astra、GPT-6.1 Sol 和 GPT-6.2 系列不能关闭思考，选「关闭」时按「低」发送',
      body: (level, model) => ({
        reasoning_effort: level !== 'off' ? level : OPENAI_NO_NONE.test(model) ? 'low' : 'none',
      }),
      fields: ['reasoning_effort'],
    },
    fast: {
      supports: (model) => OPENAI_FAST.test(model),
      note: (model) => (OPENAI_FAST.test(model)
        ? '使用 Fast 服务等级（service_tier: fast），速度最高约 2.5 倍，价格是标准的 2 倍'
        : `官方只列了 GPT-6.1 Terra、GPT-6 Luna 的 Fast 价格，当前模型 ${model} 开了也不生效`),
      body: (model) => (OPENAI_FAST.test(model) ? { service_tier: 'fast' } : {}),
    },
    extraBody: {},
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
    reasoning: {
      levels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'],
      default: 'off',
      levelsFor: (model) => (CLAUDE_ALWAYS_THINKS.test(model) ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['off', 'low', 'medium', 'high', 'xhigh', 'max']),
      note: (model) => (CLAUDE_ALWAYS_THINKS.test(model)
        ? `${model} 不能关闭思考，选「关闭」时按「低」发送`
        : '「关闭」最快，其余档位用 effort 控制思考深度'),
      // Sonnet 5.5 用 between_tools 关掉思考（发 disabled 会 400）；Opus 5.5、Fable 关不掉；其他模型用 disabled
      body(level, model) {
        if (level !== 'off') return { output_config: { effort: level } };
        if (CLAUDE_ALWAYS_THINKS.test(model)) return { output_config: { effort: 'low' } };
        if (/^claude-sonnet-5-5/.test(model)) return { thinking: { type: 'between_tools' } };
        return { thinking: { type: 'disabled' } };
      },
      fields: ['thinking', 'output_config.effort'],
    },
    fast: {
      supports: (model) => CLAUDE_FAST.test(model),
      note: (model) => (CLAUDE_FAST.test(model)
        ? '使用 speed: fast，输出速度最高约 2.5 倍，价格是标准的 2 倍'
        : `只有 Claude Opus 5.5、Fable 5.2、Mythos 5.2 支持，当前模型 ${model} 开了也不生效`),
      body: (model) => (CLAUDE_FAST.test(model) ? { speed: 'fast' } : {}),
    },
    extraBody: {},
    // Messages API 必须带 max_tokens；思考也算在里面，所以留足余量
    maxTokensField: 'max_tokens',
    defaultMaxTokens: 16000,
    keyUrl: 'https://platform.claude.com/settings/keys',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    api: 'openai',
    endpoints: [{ id: 'default', label: '官方', url: 'https://generativelanguage.googleapis.com/v1beta/openai' }],
    defaultModel: 'gemini-4-hydrogen',
    models: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-neon', 'gemini-4-carbon'],
    // Gemini 3、4 的思考关不掉；不传时 Gemini 4 Hydrogen 默认是 high
    reasoning: {
      levels: ['low', 'medium', 'high', 'xhigh'],
      default: 'low',
      levelsFor: (model) => (GEMINI_XHIGH.test(model) ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high']),
      note: 'Gemini 3、4 的思考关不掉，「低」最快。「很高」只有 Gemini 4 Hydrogen、Neon 支持，其他模型按「高」发送',
      body: (level, model) => ({ reasoning_effort: level === 'xhigh' && !GEMINI_XHIGH.test(model) ? 'high' : level }),
      // reasoning_effort 和 thinking_config 不能一起发
      fields: ['reasoning_effort', 'extra_body.google.thinking_config'],
    },
    extraBody: {},
    maxTokensField: 'max_tokens',
    defaultMaxTokens: 0,
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'grok',
    name: 'xAI Grok',
    api: 'openai',
    endpoints: [{ id: 'default', label: '官方', url: 'https://api.x.ai/v1' }],
    defaultModel: 'grok-4.7',
    models: ['grok-4.7', 'grok-4.20-0309-non-reasoning', 'grok-4.6', 'grok-4.3'],
    // Grok 4.7 的思考关不掉，不传时是 high；grok-4.20 系列接不接受这个参数文档没写，不发
    reasoning: {
      levels: ['low', 'medium', 'high', 'xhigh'],
      default: 'low',
      supports: (model) => GROK_EFFORT.test(model),
      note: (model) => (GROK_EFFORT.test(model)
        ? '「低」最快（Grok 4.7 的思考关不掉，不传时是「高」）'
        : `${model} 不发思考强度参数，这项设置不生效`),
      body: (level, model) => (GROK_EFFORT.test(model) ? { reasoning_effort: level } : {}),
      fields: ['reasoning_effort'],
    },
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
    // 思考默认开启且强度为 high，翻译用不着。thinking 字段优先于 reasoning_effort，
    // 带上 thinking: enabled 可能让强度回到默认的 high，所以开启时只发 reasoning_effort
    reasoning: {
      levels: ['off', 'low', 'high', 'max'],
      default: 'off',
      note: '「关闭」最快；开启后按所选强度思考',
      body: (level) => (level === 'off' ? { thinking: { type: 'disabled' } } : { reasoning_effort: level }),
      fields: ['thinking', 'reasoning_effort'],
    },
    extraBody: {},
    // 不传时服务端默认：不思考 8K，思考 64K。固定传一个值的话开了思考容易截断
    maxTokensField: 'max_tokens',
    defaultMaxTokens: 0,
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
    // Qwen3.8-Flash-Next 是开源权重，阿里云上对应的托管模型就是 qwen3.8-flash
    defaultModel: 'qwen3.8-flash',
    models: ['qwen3.8-flash', 'qwen3.7-plus', 'qwen4-max'],
    // 混合思考模型默认开着思考。用 thinking_budget 限长度比 reasoning_effort 适用的模型多；两者不能同时传
    reasoning: {
      levels: ['off', 'low', 'medium', 'xhigh'],
      default: 'off',
      note: '「关闭」最快；开启后用 thinking_budget 限制思考长度：低 4096、中 16384 tokens，「很高」不限',
      body(level) {
        if (level === 'off') return { enable_thinking: false };
        const budget = { low: 4096, medium: 16384 }[level];
        return budget ? { enable_thinking: true, thinking_budget: budget } : { enable_thinking: true };
      },
      fields: ['enable_thinking', 'thinking_budget', 'reasoning_effort'],
    },
    extraBody: {},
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
    // K3 一直在思考，不接受 thinking 参数，只能把强度从默认的 max 调低
    reasoning: {
      levels: ['low', 'high', 'max'],
      default: 'low',
      note: 'K3 系列的思考关不掉，「低」最快（不传时服务端用「最高」）',
      body: (level) => ({ reasoning_effort: level }),
      fields: ['reasoning_effort'],
    },
    // 高速版是单独的模型名：智能相同，速度约 2～3 倍，价格 2 倍。开关决定 K3.1 Pro 用哪个版本
    fast: {
      supports: (model) => KIMI_PRO.test(model),
      // 没动过开关时跟着填的模型走：默认模型就是高速版，所以默认开着；明确填了 kimi-k3.1-pro 的保持普通版
      default: (model) => model === 'kimi-k3.1-pro-highspeed',
      note: (model) => (KIMI_PRO.test(model)
        ? '开：用 kimi-k3.1-pro-highspeed，速度约 2～3 倍，价格 2 倍；关：用 kimi-k3.1-pro'
        : `${model} 没有高速版，这项设置不生效`),
      model(name, on) {
        if (on && name === 'kimi-k3.1-pro') return 'kimi-k3.1-pro-highspeed';
        if (!on && name === 'kimi-k3.1-pro-highspeed') return 'kimi-k3.1-pro';
        return name;
      },
    },
    extraBody: {},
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
    defaultModel: 'MiniMax-M4',
    models: ['MiniMax-M4', 'MiniMax-M3.1-Flash', 'MiniMax-M3'],
    // M4、M3.1-Flash 必须思考（关闭会 400），不传强度时是 max；MiniMax-M3 忽略这个参数
    reasoning: {
      levels: ['low', 'medium', 'high', 'xhigh', 'max'],
      default: 'low',
      note: 'M4、M3.1-Flash 的思考关不掉，「低」最快（不传时服务端用「最高」）',
      body: (level) => ({ reasoning_effort: level }),
      fields: ['reasoning_effort'],
    },
    // reasoning_split 让思考过程单独放进 reasoning_content，不混在正文里；M4 只接受 true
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

// 设置里填的模型名，留空就是默认模型
export function configuredModel(def, cfg) {
  return (cfg?.model ?? '').trim() || def.defaultModel;
}

// 实际发给接口的模型名。Fast 是换用高速版模型的服务（Kimi）在这里换
export function resolveModel(def, cfg) {
  const model = configuredModel(def, cfg);
  return def.fast?.model ? def.fast.model(model, resolveFast(def, cfg)) : model;
}

// 设置里存的档位不在这家的列表里（没选过，或档位改过）就用默认档位；「不指定」每家都有
export function resolveReasoning(def, cfg) {
  return cfg?.reasoning === 'auto' || def.reasoning.levels.includes(cfg?.reasoning) ? cfg.reasoning : def.reasoning.default;
}

// 设置里没动过开关（null）就用这家的默认值
export function resolveFast(def, cfg) {
  if (!def.fast) return false;
  if (typeof cfg?.fast === 'boolean') return cfg.fast;
  const fallback = def.fast.default;
  return typeof fallback === 'function' ? fallback(configuredModel(def, cfg)) : Boolean(fallback);
}

export function reasoningChoices(def) {
  return [...def.reasoning.levels, 'auto'].map((id) => ({
    id,
    label: id === def.reasoning.default ? `${LEVEL_LABELS[id]}（默认）` : LEVEL_LABELS[id],
    shortLabel: LEVEL_SHORT_LABELS[id] ?? id,
  }));
}

export function supportsFast(def, model) {
  if (!def?.fast) return false;
  const target = (model ?? '').trim() || def.defaultModel;
  return def.fast.supports ? def.fast.supports(target) : true;
}

export function supportsReasoning(def, model) {
  if (!def?.reasoning) return false;
  const target = (model ?? '').trim() || def.defaultModel;
  return def.reasoning.supports ? def.reasoning.supports(target) : true;
}

// 针对具体模型的有效思考档位（去掉该模型不支持的档位，例如关不掉思考的去掉 off）
export function reasoningLevelsForModel(def, model) {
  if (!supportsReasoning(def, model)) return [];
  const target = (model ?? '').trim() || def.defaultModel;
  return def.reasoning.levelsFor ? def.reasoning.levelsFor(target) : [...def.reasoning.levels];
}

export function resolveReasoningForModel(def, model, level) {
  const levels = reasoningLevelsForModel(def, model);
  if (!levels.length) return 'auto';
  if (level === 'auto' || levels.includes(level)) return level;
  if (level === 'off' && !levels.includes('off') && levels.includes('low')) return 'low';
  if (level === 'xhigh' && !levels.includes('xhigh') && levels.includes('high')) return 'high';
  return levels.includes(def.reasoning.default) ? def.reasoning.default : levels[0];
}

export function reasoningChoicesForModel(def, model) {
  const levels = reasoningLevelsForModel(def, model);
  if (!levels.length) return [];
  const defaultLevel = resolveReasoningForModel(def, model, def.reasoning.default);
  return [...levels, 'auto'].map((id) => ({
    id,
    label: id === defaultLevel ? `${LEVEL_LABELS[id]}（默认）` : LEVEL_LABELS[id],
    shortLabel: LEVEL_SHORT_LABELS[id] ?? id,
  }));
}

// 切换下拉模型时的默认 Fast 状态：对按模型名区分高速版的服务（如 Kimi），按所选模型名本身判断
export function defaultFastForModel(def, cfg, model) {
  if (!supportsFast(def, model)) return false;
  const target = (model ?? '').trim() || configuredModel(def, cfg);
  if (def.fast?.model && typeof def.fast.default === 'function') return Boolean(def.fast.default(target));
  return resolveFast(def, { ...cfg, model: target });
}

// 按开关返回对应的模型名（仅对用模型名区分高速版的服务生效，如 Kimi）
export function fastModelVariant(def, model, on) {
  const target = (model ?? '').trim() || def.defaultModel;
  return def.fast?.model ? def.fast.model(target, Boolean(on)) : target;
}

export function modelDescriptor(def, cfg, modelName) {
  const model = (modelName ?? '').trim() || configuredModel(def, cfg);
  const fastCapable = supportsFast(def, model);
  const reasoningCapable = supportsReasoning(def, model);
  return {
    id: model,
    providerId: def.id,
    providerName: def.name,
    supportsFast: fastCapable,
    defaultFast: defaultFastForModel(def, cfg, model),
    fastVariantOn: fastCapable ? fastModelVariant(def, model, true) : model,
    fastVariantOff: fastCapable ? fastModelVariant(def, model, false) : model,
    fastNote: fastCapable ? fastNote(def, model) : '',
    supportsReasoning: reasoningCapable,
    reasoningLevels: reasoningChoicesForModel(def, model),
    defaultReasoning: resolveReasoningForModel(def, model, resolveReasoning(def, cfg)),
    reasoningNote: reasoningNote(def, model),
  };
}

const noteOf = (note, model) => (typeof note === 'function' ? note(model) : note ?? '');
export const reasoningNote = (def, model) => noteOf(def.reasoning.note, model);
export const fastNote = (def, model) => noteOf(def.fast?.note, model);

function hasField(obj, path) {
  let node = obj;
  for (const key of path.split('.')) {
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, key)) return false;
    node = node[key];
  }
  return true;
}

// 附加参数里自己写了控制思考的字段
export function customReasoning(def, extra) {
  return def.reasoning.fields.some((path) => hasField(extra, path));
}

// 思考预算和 Fast 模式对应的请求字段。extra 是附加参数（resolveExtraBody 的结果）
export function requestOptions(def, cfg, extra = {}) {
  const model = resolveModel(def, cfg);
  const level = resolveReasoning(def, cfg);
  const body = level === 'auto' || customReasoning(def, extra) ? {} : { ...def.reasoning.body(level, model) };
  if (resolveFast(def, cfg) && def.fast.body) Object.assign(body, def.fast.body(model));
  return body;
}

// 设置里 extraBody 留空表示用默认值；填 {} 表示什么都不附加
export function resolveExtraBody(def, cfg) {
  const text = (cfg?.extraBody ?? '').trim();
  if (!text) return structuredClone(def.extraBody ?? {});
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('附加参数必须是 JSON 对象');
  return value;
}

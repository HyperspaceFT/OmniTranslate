import {
  PROVIDERS, configuredModel, fastModelVariant, fastNote, modelDescriptor, providerById, reasoningChoicesForModel,
  reasoningNote, resolveFast, resolveModel, resolveReasoning, resolveReasoningForModel, supportsFast, supportsReasoning,
} from './providers.js';

// 设置全部存在 chrome.storage.local：API Key 不应该随 Google 账号同步到别的设备
const KEY = 'settings';

export const TOOLBAR_ACTIONS = ['translate', 'polish', 'grammar', 'summarize', 'explain', 'copy', 'sidepanel'];
export const BILINGUAL_STYLES = ['dimmed', 'accent', 'normal'];

function defaultProviders() {
  return Object.fromEntries(PROVIDERS.map((p) => [p.id, {
    apiKey: '',
    endpoint: p.endpoints[0].id,
    customUrl: '',
    // '' 表示用 providers.js 里的默认模型，以后默认模型更新了也能跟上
    model: '',
    // 在设置里勾选启用的模型列表（用于悬浮球、划词翻译、侧边栏的快捷切换）
    enabledModels: [p.defaultModel],
    // 思考预算档位，'' 表示用 providers.js 里的默认档位
    reasoning: '',
    // Fast 模式，null 表示用 providers.js 里的默认值；只对支持的服务 / 模型生效
    fast: null,
    // 0 表示用 providers.js 里的默认值
    maxTokens: 0,
    // 附加请求参数（JSON 文本），'' 表示用 providers.js 里的默认值
    extraBody: '',
  }]));
}

export const DEFAULT_SETTINGS = {
  activeProvider: PROVIDERS[0].id,
  // 划词 / 侧边栏 / 默认快捷选中的模型与推理参数，'' / null 表示跟随对应服务的默认设置
  activeModel: '',
  activeReasoning: '',
  activeFast: null,
  // 网页翻译单独用的服务 / 模型 / 参数，pageProvider 为 '' 表示跟随默认
  pageProvider: '',
  pageModel: '',
  pageReasoning: '',
  pageFast: null,
  targetLang: 'zh-CN',
  // 原文已经是目标语言时改译成这个语言
  altLang: 'en',
  // 附加在翻译提示词后面的要求，例如「技术文档，术语保留英文」
  translateStyle: '',
  // 'bilingual' 双语对照 | 'translation' 仅译文
  pageMode: 'bilingual',
  // 双语模式译文显示样式：'dimmed' 淡化译文（默认） | 'accent' 淡化引线 | 'normal' 与原文一致
  bilingualStyle: 'dimmed',
  // 边缘悬浮球
  floatingBallEnabled: true,
  floatingBallSide: 'right',
  floatingBallY: 0.62,
  floatingBallDisabledSites: [],
  toolbarEnabled: true,
  toolbarActions: [...TOOLBAR_ACTIONS],
  // 不显示划词工具栏的网站（hostname）
  disabledSites: [],
  // 打开就自动翻译的网站（hostname）
  autoTranslateSites: [],
  // 侧边栏输入框里按什么键执行：'enter' Enter 执行、Shift+Enter 换行（默认） | 'ctrl-enter' Ctrl+Enter 执行、Enter 换行
  sidepanelSendKey: 'enter',
  providers: defaultProviders(),
};

function cleanModelList(list) {
  return [...new Set(list.map((m) => (typeof m === 'string' ? m.trim() : '')).filter(Boolean))];
}

function cleanSites(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((s) => typeof s === 'string').map((s) => s.trim().toLowerCase()))];
}

// 用默认值补齐：旧版本存下来的设置缺新键，或者新增了服务
export function normalizeSettings(saved) {
  const base = structuredClone(DEFAULT_SETTINGS);
  if (!saved || typeof saved !== 'object') return base;
  for (const key of Object.keys(base)) {
    if (key === 'providers' || !(key in saved)) continue;
    base[key] = saved[key];
  }
  for (const p of PROVIDERS) {
    const cfg = saved.providers?.[p.id];
    if (cfg && typeof cfg === 'object') {
      Object.assign(base.providers[p.id], cfg);
      base.providers[p.id].enabledModels = Array.isArray(cfg.enabledModels)
        ? cleanModelList(cfg.enabledModels)
        : [configuredModel(p, base.providers[p.id])];
    }
  }
  if (!PROVIDERS.some((p) => p.id === base.activeProvider)) {
    base.activeProvider = PROVIDERS[0].id;
    base.activeModel = '';
    base.activeReasoning = '';
    base.activeFast = null;
  }
  if (typeof base.activeModel !== 'string') base.activeModel = '';
  if (typeof base.activeReasoning !== 'string') base.activeReasoning = '';
  if (typeof base.activeFast !== 'boolean') base.activeFast = null;

  if (!base.pageProvider || !PROVIDERS.some((p) => p.id === base.pageProvider)) {
    base.pageProvider = '';
    base.pageModel = '';
    base.pageReasoning = '';
    base.pageFast = null;
  } else {
    if (typeof base.pageModel !== 'string') base.pageModel = '';
    if (typeof base.pageReasoning !== 'string') base.pageReasoning = '';
    if (typeof base.pageFast !== 'boolean') base.pageFast = null;
  }

  if (!BILINGUAL_STYLES.includes(base.bilingualStyle)) base.bilingualStyle = 'dimmed';
  if (base.pageMode !== 'translation') base.pageMode = 'bilingual';
  base.floatingBallEnabled = base.floatingBallEnabled !== false;
  base.floatingBallSide = base.floatingBallSide === 'left' ? 'left' : 'right';
  base.floatingBallY = Number.isFinite(Number(base.floatingBallY))
    ? Math.max(0.06, Math.min(0.94, Number(base.floatingBallY)))
    : DEFAULT_SETTINGS.floatingBallY;
  base.floatingBallDisabledSites = cleanSites(base.floatingBallDisabledSites);
  base.disabledSites = cleanSites(base.disabledSites);
  base.autoTranslateSites = cleanSites(base.autoTranslateSites);
  if (base.sidepanelSendKey !== 'ctrl-enter') base.sidepanelSendKey = 'enter';
  return base;
}

export async function loadSettings() {
  const { [KEY]: saved } = await chrome.storage.local.get(KEY);
  return normalizeSettings(saved);
}

// 读-改-写串行执行，免得同一页面里连续两次修改互相覆盖
let queue = Promise.resolve();

// patch 合并到顶层；providers 按服务逐个合并，只需要传改动的字段
export function saveSettings(patch) {
  const run = queue.then(async () => {
    const current = await loadSettings();
    const { providers, ...rest } = patch;
    Object.assign(current, rest);
    if (providers) {
      for (const [id, cfg] of Object.entries(providers)) {
        if (current.providers[id]) Object.assign(current.providers[id], cfg);
      }
    }
    const normalized = normalizeSettings(current);
    await chrome.storage.local.set({ [KEY]: normalized });
    return normalized;
  });
  queue = run.catch(() => {});
  return run;
}

export function onSettingsChanged(callback) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY]) callback(normalizeSettings(changes[KEY].newValue));
  });
}

export function isConfigured(settings, providerId) {
  return Boolean(settings.providers[providerId]?.apiKey?.trim());
}

export function resolveEnabledModels(def, cfg) {
  if (Array.isArray(cfg?.enabledModels)) return cleanModelList(cfg.enabledModels);
  return [configuredModel(def, cfg)];
}

// 返回给悬浮球、划词菜单、侧边栏展示的「已启用模型」目录（按服务分组）。
// 优先列出已配置 API Key 的服务中启用的模型；若全部清空或尚未配置任何 Key，则提供安全的兜底项
export function getEnabledModelCatalog(settings) {
  const groups = [];
  const configuredProviders = PROVIDERS.filter((p) => isConfigured(settings, p.id));

  const pushProvider = (p, modelIds, configured) => {
    const cfg = settings.providers[p.id];
    const models = cleanModelList(modelIds).map((m) => modelDescriptor(p, cfg, m));
    if (models.length) groups.push({ providerId: p.id, providerName: p.name, configured, models });
  };

  for (const p of configuredProviders) {
    pushProvider(p, resolveEnabledModels(p, settings.providers[p.id]), true);
  }
  if (!groups.length && configuredProviders.length) {
    for (const p of configuredProviders) {
      pushProvider(p, [configuredModel(p, settings.providers[p.id])], true);
    }
  }
  if (!groups.length) {
    const active = providerById(settings.activeProvider);
    const list = resolveEnabledModels(active, settings.providers[active.id]);
    pushProvider(active, list.length ? list : [configuredModel(active, settings.providers[active.id])], false);
  }

  return {
    groups,
    items: groups.flatMap((g) => g.models.map((m) => ({ ...m, configured: g.configured }))),
  };
}

// 解析某次任务实际使用的服务、模型、Fast 模式与思考强度（支持单次请求覆盖）
export function resolveTaskSelection(settings, task, override = {}) {
  const isPage = task === 'page';
  const isPageDedicated = isPage && Boolean(settings.pageProvider);
  const baseProviderId = isPageDedicated ? settings.pageProvider : settings.activeProvider;
  const baseModel = isPageDedicated ? settings.pageModel : settings.activeModel;
  const baseReasoning = isPageDedicated ? settings.pageReasoning : settings.activeReasoning;
  const baseFast = isPageDedicated ? settings.pageFast : settings.activeFast;

  const providerId = override?.providerId && PROVIDERS.some((p) => p.id === override.providerId)
    ? override.providerId
    : baseProviderId;
  const sameAsBase = providerId === baseProviderId;
  const def = providerById(providerId);
  const rawCfg = settings.providers[def.id];

  const model = (typeof override?.model === 'string' && override.model.trim())
    ? override.model.trim()
    : (sameAsBase && baseModel ? baseModel : configuredModel(def, rawCfg));
  const rawReasoning = (typeof override?.reasoning === 'string' && override.reasoning.trim())
    ? override.reasoning.trim()
    : (sameAsBase && baseReasoning ? baseReasoning : rawCfg.reasoning);
  const rawFast = typeof override?.fast === 'boolean'
    ? override.fast
    : (sameAsBase && typeof baseFast === 'boolean' ? baseFast : rawCfg.fast);

  const reasoningCapable = supportsReasoning(def, model);
  const reasoning = reasoningCapable
    ? resolveReasoningForModel(def, model, resolveReasoning(def, { ...rawCfg, reasoning: rawReasoning }))
    : 'auto';
  const fastCapable = supportsFast(def, model);
  const fast = fastCapable ? resolveFast(def, { ...rawCfg, model, fast: rawFast }) : false;

  const cfg = {
    ...rawCfg,
    model,
    reasoning,
    fast: fastCapable ? fast : false,
  };
  const displayModel = resolveModel(def, cfg);

  return {
    def,
    cfg,
    providerId: def.id,
    providerName: def.name,
    model,
    displayModel,
    reasoning,
    fast,
    supportsFast: fastCapable,
    fastVariantOn: fastCapable ? fastModelVariant(def, model, true) : model,
    fastVariantOff: fastCapable ? fastModelVariant(def, model, false) : model,
    fastNote: fastCapable ? fastNote(def, model) : '',
    supportsReasoning: reasoningCapable,
    reasoningLevels: reasoningChoicesForModel(def, model),
    reasoningNote: reasoningNote(def, model),
    configured: isConfigured(settings, def.id),
    isPageDedicated,
  };
}

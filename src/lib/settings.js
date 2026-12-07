import { PROVIDERS } from './providers.js';

// 设置全部存在 chrome.storage.local：API Key 不应该随 Google 账号同步到别的设备
const KEY = 'settings';

export const TOOLBAR_ACTIONS = ['translate', 'polish', 'grammar', 'summarize', 'explain', 'copy', 'sidepanel'];

function defaultProviders() {
  return Object.fromEntries(PROVIDERS.map((p) => [p.id, {
    apiKey: '',
    endpoint: p.endpoints[0].id,
    customUrl: '',
    // '' 表示用 providers.js 里的默认模型，以后默认模型更新了也能跟上
    model: '',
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
  // 网页翻译单独用的服务，'' 表示跟随默认
  pageProvider: '',
  targetLang: 'zh-CN',
  // 原文已经是目标语言时改译成这个语言
  altLang: 'en',
  // 附加在翻译提示词后面的要求，例如「技术文档，术语保留英文」
  translateStyle: '',
  // 'bilingual' 双语对照 | 'translation' 仅译文
  pageMode: 'bilingual',
  toolbarEnabled: true,
  toolbarActions: [...TOOLBAR_ACTIONS],
  // 不显示划词工具栏的网站（hostname）
  disabledSites: [],
  // 打开就自动翻译的网站（hostname）
  autoTranslateSites: [],
  providers: defaultProviders(),
};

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
    if (cfg && typeof cfg === 'object') Object.assign(base.providers[p.id], cfg);
  }
  if (!PROVIDERS.some((p) => p.id === base.activeProvider)) base.activeProvider = PROVIDERS[0].id;
  if (base.pageProvider && !PROVIDERS.some((p) => p.id === base.pageProvider)) base.pageProvider = '';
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
    await chrome.storage.local.set({ [KEY]: current });
    return current;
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

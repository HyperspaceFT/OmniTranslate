import {
  PROVIDERS, configuredModel, customReasoning, fastNote, providerById, reasoningChoices, reasoningNote, resolveEndpoint,
  resolveExtraBody, resolveFast, resolveReasoning,
} from '../lib/providers.js';
import { LANGUAGES } from '../lib/languages.js';
import { TOOLBAR_ACTIONS, isConfigured, loadSettings, onSettingsChanged, saveSettings } from '../lib/settings.js';
import { listModels, streamChat } from '../lib/llm.js';
import { stripThinking } from '../lib/prompts.js';

const $ = (id) => document.getElementById(id);
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(globalThis.OmniIcons.create(el.dataset.icon, 16));

const ACTION_LABELS = {
  translate: '翻译',
  polish: '润色',
  grammar: '纠错',
  summarize: '总结',
  explain: '解释',
  copy: '复制',
  sidepanel: '在侧边栏中打开',
};

let settings = await loadSettings();
let selected = settings.activeProvider;
// 本次打开设置页时从服务端拉到的模型列表，按服务存
const fetchedModels = {};

// ---------- 保存 ----------

let pendingPatch = {};
let saveTimer = null;
let savedTimer = null;

function queueSave(patch, delay = 400) {
  const { providers, ...rest } = patch;
  Object.assign(pendingPatch, rest);
  if (providers) {
    pendingPatch.providers ??= {};
    for (const [id, cfg] of Object.entries(providers)) {
      pendingPatch.providers[id] = { ...pendingPatch.providers[id], ...cfg };
    }
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, delay);
}

async function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const patch = pendingPatch;
  pendingPatch = {};
  if (!Object.keys(patch).length) return;
  try {
    settings = await saveSettings(patch);
    showSaved('已保存');
    renderProviderList();
    renderEditorHead();
    renderPageProvider();
  } catch (error) {
    showSaved(`保存失败：${error.message}`, true);
  }
}

function showSaved(text, isError = false) {
  const el = $('saved');
  el.textContent = text;
  el.classList.toggle('error', isError);
  el.style.opacity = '1';
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { el.style.opacity = '0'; }, isError ? 5000 : 1500);
}

// 别的页面（弹出页、侧边栏）改了设置时同步过来；正在编辑的输入框不动
function setValue(id, value) {
  const el = $(id);
  if (document.activeElement !== el) el.value = value;
}

function providerPatch(cfg) {
  return { providers: { [selected]: cfg } };
}

// ---------- 模型服务 ----------

function renderProviderList() {
  $('provider-list').replaceChildren(...PROVIDERS.map((p) => {
    const button = document.createElement('button');
    button.classList.toggle('active', p.id === selected);
    const dot = document.createElement('span');
    dot.className = `dot${isConfigured(settings, p.id) ? ' on' : ''}`;
    dot.title = isConfigured(settings, p.id) ? '已填写 API Key' : '未填写 API Key';
    const name = document.createElement('span');
    name.textContent = p.name;
    button.append(dot, name);
    if (p.id === settings.activeProvider) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = '默认';
      button.append(tag);
    }
    button.addEventListener('click', async () => {
      await flushSave();
      selected = p.id;
      renderProviderList();
      renderEditor(true);
    });
    return button;
  }));
}

function renderEditorHead() {
  const isDefault = settings.activeProvider === selected;
  $('p-default-badge').hidden = !isDefault;
  $('p-make-default').hidden = !isConfigured(settings, selected) || isDefault;
}

function renderEndpointHelp() {
  const def = providerById(selected);
  const cfg = settings.providers[selected];
  const base = resolveEndpoint(def, { ...cfg, ...pendingPatch.providers?.[selected] });
  $('p-endpoint-help').textContent = base ? `请求发到 ${base}${def.api === 'anthropic' ? '/messages' : '/chat/completions'}` : '';
}

function renderModelOptions() {
  const def = providerById(selected);
  const fetched = fetchedModels[selected] ?? [];
  const ids = [...new Set([...def.models, ...fetched])];
  $('p-models').replaceChildren(...ids.map((id) => new Option(id, id)));
  $('p-model-help').textContent = fetched.length
    ? `已从服务端获取 ${fetched.length} 个模型，点输入框或输入关键字选择`
    : `留空使用默认模型 ${def.defaultModel}`;
}

// 思考预算和 Fast 的说明跟着当前填的模型变：有的档位、Fast 只对部分模型生效
function renderReasoning() {
  const def = providerById(selected);
  const cfg = { ...settings.providers[selected], ...pendingPatch.providers?.[selected] };
  const model = configuredModel(def, cfg);
  const select = $('p-reasoning');
  // 换了服务就重建选项；同一个服务里用户正在操作下拉框时不去动它
  if (select.dataset.provider !== selected) {
    select.replaceChildren(...reasoningChoices(def).map((c) => new Option(c.label, c.id)));
    select.dataset.provider = selected;
    select.value = resolveReasoning(def, cfg);
  } else if (document.activeElement !== select) {
    select.value = resolveReasoning(def, cfg);
  }
  let extra = {};
  try {
    extra = resolveExtraBody(def, cfg);
  } catch {
    // 附加参数格式不对时那一栏自己会提示
  }
  $('p-reasoning-help').textContent = customReasoning(def, extra)
    ? '附加参数里已经写了控制思考的字段，这一项不生效，以附加参数为准'
    : reasoningNote(def, model);
  $('p-fast-field').hidden = !def.fast;
  $('p-fast').checked = resolveFast(def, cfg);
  $('p-fast-help').textContent = def.fast ? fastNote(def, model) : '';
}

// switching 为 true 表示切换到了另一个服务：清掉上一个服务的测试结果和报错
function renderEditor(switching = false) {
  const def = providerById(selected);
  const cfg = settings.providers[selected];
  $('p-name').textContent = def.name;
  $('p-key-link').href = def.keyUrl;
  renderEditorHead();

  setValue('p-key', cfg.apiKey);

  const endpoint = $('p-endpoint');
  endpoint.replaceChildren(
    ...def.endpoints.map((e) => new Option(def.endpoints.length > 1 ? `${e.label}：${e.url}` : e.url, e.id)),
    new Option('自定义地址（代理 / 中转）', 'custom'),
  );
  endpoint.value = cfg.endpoint === 'custom' || def.endpoints.some((e) => e.id === cfg.endpoint) ? cfg.endpoint : def.endpoints[0].id;
  $('p-custom-url').hidden = endpoint.value !== 'custom';
  setValue('p-custom-url', cfg.customUrl);
  renderEndpointHelp();

  $('p-model').placeholder = `默认：${def.defaultModel}`;
  setValue('p-model', cfg.model);
  renderModelOptions();
  renderReasoning();

  $('p-max-tokens').placeholder = def.defaultMaxTokens ? `默认 ${def.defaultMaxTokens}` : '默认不传';
  setValue('p-max-tokens', cfg.maxTokens ? String(cfg.maxTokens) : '');
  $('p-max-tokens-help').textContent = def.defaultMaxTokens
    ? `留空使用 ${def.defaultMaxTokens}。思考过程也算在里面，设得太小回答会被截断`
    : `留空表示不传，由服务端决定（推荐）。参数名：${def.maxTokensField}`;

  $('p-extra').placeholder = JSON.stringify(def.extraBody ?? {});
  setValue('p-extra', cfg.extraBody ?? '');

  if (switching) {
    $('p-extra-error').textContent = '';
    $('p-test-result').textContent = '';
    $('p-test-result').className = 'test-result';
  }
}

$('p-key').addEventListener('input', (event) => {
  const apiKey = event.target.value.trim();
  const patch = providerPatch({ apiKey });
  // 默认服务还没配置的话，第一个填好 Key 的服务自动设为默认
  if (apiKey && settings.activeProvider !== selected && !isConfigured(settings, settings.activeProvider)) patch.activeProvider = selected;
  queueSave(patch);
});

$('p-key-toggle').addEventListener('click', () => {
  const input = $('p-key');
  input.type = input.type === 'password' ? 'text' : 'password';
});

$('p-endpoint').addEventListener('change', (event) => {
  $('p-custom-url').hidden = event.target.value !== 'custom';
  queueSave(providerPatch({ endpoint: event.target.value }), 0);
  renderEndpointHelp();
  if (event.target.value === 'custom') $('p-custom-url').focus();
});

$('p-custom-url').addEventListener('input', (event) => {
  queueSave(providerPatch({ customUrl: event.target.value.trim() }));
  renderEndpointHelp();
});

$('p-model').addEventListener('input', (event) => {
  queueSave(providerPatch({ model: event.target.value.trim() }));
  renderReasoning();
});

$('p-reasoning').addEventListener('change', (event) => queueSave(providerPatch({ reasoning: event.target.value }), 0));
$('p-fast').addEventListener('change', (event) => {
  queueSave(providerPatch({ fast: event.target.checked }), 0);
  renderReasoning();
});

$('p-max-tokens').addEventListener('input', (event) => {
  queueSave(providerPatch({ maxTokens: Math.max(0, Math.floor(Number(event.target.value) || 0)) }));
});

$('p-extra').addEventListener('input', (event) => {
  const text = event.target.value.trim();
  if (text) {
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要是 { … } 形式的对象');
    } catch (error) {
      $('p-extra-error').textContent = `JSON 格式不对，暂不保存：${error.message}`;
      return;
    }
  }
  $('p-extra-error').textContent = '';
  queueSave(providerPatch({ extraBody: text }));
  renderReasoning();
});

$('p-extra-reset').addEventListener('click', () => {
  $('p-extra').value = '';
  $('p-extra-error').textContent = '';
  queueSave(providerPatch({ extraBody: '' }), 0);
  renderReasoning();
});

$('p-make-default').addEventListener('click', () => queueSave({ activeProvider: selected }, 0));

$('p-fetch-models').addEventListener('click', async () => {
  await flushSave();
  const button = $('p-fetch-models');
  const id = selected;
  button.disabled = true;
  $('p-model-help').textContent = '正在获取…';
  try {
    fetchedModels[id] = await listModels(providerById(id), settings.providers[id]);
    if (selected === id) renderModelOptions();
    if (selected === id) $('p-model').focus();
  } catch (error) {
    if (selected === id) $('p-model-help').textContent = `获取失败：${error.message}`;
  } finally {
    button.disabled = false;
  }
});

$('p-test').addEventListener('click', async () => {
  await flushSave();
  const id = selected;
  const def = providerById(id);
  const result = $('p-test-result');
  const button = $('p-test');
  button.disabled = true;
  result.className = 'test-result';
  result.textContent = '正在测试…';
  const started = performance.now();
  try {
    const text = await streamChat(def, settings.providers[id], {
      system: 'You are a connectivity check. Reply with exactly: OK',
      user: 'ping',
    }, { signal: AbortSignal.timeout(60000) });
    if (selected !== id) return;
    const reply = stripThinking(text).trim().slice(0, 60) || '（空回复）';
    result.className = 'test-result ok';
    result.textContent = `连接成功，用时 ${((performance.now() - started) / 1000).toFixed(1)} 秒，回复：${reply}`;
  } catch (error) {
    if (selected !== id) return;
    result.className = 'test-result error';
    result.textContent = error.code === 'TIMEOUT' ? '60 秒内没有回复，请检查网络或接口地址' : error.message;
  } finally {
    button.disabled = false;
  }
});

// ---------- 翻译 ----------

for (const id of ['target-lang', 'alt-lang']) {
  for (const lang of LANGUAGES) $(id).append(new Option(lang.label, lang.code));
}

function renderPageProvider() {
  const active = providerById(settings.activeProvider);
  $('page-provider').replaceChildren(
    new Option(`跟随默认服务（${active.name}）`, ''),
    ...PROVIDERS.map((p) => new Option(`${p.name}${isConfigured(settings, p.id) ? '' : '（未配置）'}`, p.id)),
  );
  $('page-provider').value = settings.pageProvider;
}

function renderTranslation() {
  setValue('target-lang', settings.targetLang);
  setValue('alt-lang', settings.altLang);
  renderPageProvider();
  for (const button of $('page-mode').children) button.classList.toggle('active', button.dataset.mode === settings.pageMode);
  setValue('translate-style', settings.translateStyle);
}

$('target-lang').addEventListener('change', (event) => queueSave({ targetLang: event.target.value }, 0));
$('alt-lang').addEventListener('change', (event) => queueSave({ altLang: event.target.value }, 0));
$('page-provider').addEventListener('change', (event) => queueSave({ pageProvider: event.target.value }, 0));
$('translate-style').addEventListener('input', (event) => queueSave({ translateStyle: event.target.value }));
$('page-mode').addEventListener('click', (event) => {
  const mode = event.target.closest('button')?.dataset.mode;
  if (!mode) return;
  for (const button of $('page-mode').children) button.classList.toggle('active', button.dataset.mode === mode);
  queueSave({ pageMode: mode }, 0);
});

// ---------- 划词工具栏 ----------

for (const id of TOOLBAR_ACTIONS) {
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = id;
  box.addEventListener('change', () => {
    const chosen = [...$('toolbar-actions').querySelectorAll('input:checked')].map((b) => b.value);
    queueSave({ toolbarActions: TOOLBAR_ACTIONS.filter((a) => chosen.includes(a)) }, 0);
  });
  label.append(box, ACTION_LABELS[id]);
  $('toolbar-actions').append(label);
}

// 每行一个域名；粘贴整个网址也行，只取主机名
function parseSites(text) {
  const hosts = text.split(/[\n,，\s]+/)
    .map((line) => line.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, ''))
    .filter(Boolean);
  return [...new Set(hosts)];
}

function renderToolbar() {
  $('toolbar-enabled').checked = settings.toolbarEnabled;
  for (const box of $('toolbar-actions').querySelectorAll('input')) box.checked = settings.toolbarActions.includes(box.value);
  setValue('disabled-sites', settings.disabledSites.join('\n'));
  setValue('auto-sites', settings.autoTranslateSites.join('\n'));
}

$('toolbar-enabled').addEventListener('change', (event) => queueSave({ toolbarEnabled: event.target.checked }, 0));
$('disabled-sites').addEventListener('change', (event) => {
  queueSave({ disabledSites: parseSites(event.target.value) }, 0);
  event.target.value = parseSites(event.target.value).join('\n');
});
$('auto-sites').addEventListener('change', (event) => {
  queueSave({ autoTranslateSites: parseSites(event.target.value) }, 0);
  event.target.value = parseSites(event.target.value).join('\n');
});

// ---------- 快捷键和关于 ----------

const COMMAND_LABELS = {
  'toggle-page-translation': '翻译当前页面 / 显示原文',
  'open-side-panel': '打开侧边栏',
};

async function renderShortcuts() {
  const commands = await chrome.commands.getAll();
  $('shortcuts').replaceChildren(...commands.filter((c) => COMMAND_LABELS[c.name]).map((c) => {
    const row = document.createElement('div');
    row.className = 'row';
    const name = document.createElement('span');
    name.textContent = COMMAND_LABELS[c.name];
    const key = document.createElement(c.shortcut ? 'kbd' : 'span');
    key.textContent = c.shortcut || '未设置';
    if (!c.shortcut) key.className = 'muted';
    row.append(name, key);
    return row;
  }));
}

$('edit-shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
$('about').textContent = `OmniTranslate ${chrome.runtime.getManifest().version} · 设置和 API Key 只保存在本机`;

onSettingsChanged((next) => {
  settings = next;
  renderProviderList();
  renderEditor();
  renderTranslation();
  renderToolbar();
});

// 离开页面前把还没写入的修改存掉。visibilitychange 比 pagehide 早，关标签页时异步写入更有机会完成
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && saveTimer) flushSave();
});
window.addEventListener('pagehide', () => {
  if (saveTimer) flushSave();
});

renderProviderList();
renderEditor(true);
renderTranslation();
renderToolbar();
renderShortcuts();

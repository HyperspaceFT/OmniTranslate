import {
  PROVIDERS, configuredModel, customReasoning, defaultFastForModel, fastModelVariant, fastNote, providerById,
  reasoningChoices, reasoningNote, resolveEndpoint, resolveExtraBody, resolveFast, resolveReasoning,
  resolveReasoningForModel, supportsFast, supportsReasoning,
} from '../lib/providers.js';
import { LANGUAGES } from '../lib/languages.js';
import {
  TOOLBAR_ACTIONS, getEnabledModelCatalog, isConfigured, loadSettings, onSettingsChanged, resolveEnabledModels,
  resolveTaskSelection, saveSettings,
} from '../lib/settings.js';
import { listModels, streamChat } from '../lib/llm.js';
import { stripThinking } from '../lib/prompts.js';

const $ = (id) => document.getElementById(id);
const icon = (name, size = 15) => globalThis.OmniIcons.create(name, size);
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon, 15));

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

// ---------- 左侧导航高亮 ----------

const navItems = [...document.querySelectorAll('.nav-item')];
const navSections = navItems.map((n) => document.getElementById(n.dataset.section));
// 点击目录后页面会平滑滚动过去；滚动结束之前高亮停在点击的那一项上，不跟着途经的分区跳
let navLockTimer = null;

function setActiveNav(id) {
  for (const n of navItems) n.classList.toggle('active', n.dataset.section === id);
}

// 滚动时高亮当前分区：标题已经滚到顶栏下方的最后一个分区；滚到页底时取最后一个（它可能滚不到顶）
function syncNavToScroll() {
  if (navLockTimer) return;
  let current = navSections[0];
  for (const section of navSections) {
    if (section && section.getBoundingClientRect().top <= 120) current = section;
  }
  const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
  if (atBottom && window.scrollY > 0) current = navSections.at(-1);
  if (current) setActiveNav(current.id);
}

for (const item of navItems) {
  item.addEventListener('click', () => {
    setActiveNav(item.dataset.section);
    clearTimeout(navLockTimer);
    navLockTimer = setTimeout(() => { navLockTimer = null; }, 1500);
  });
}
window.addEventListener('scroll', syncNavToScroll, { passive: true });
window.addEventListener('scrollend', () => {
  clearTimeout(navLockTimer);
  navLockTimer = null;
});
// 打开时页面可能已经带着滚动位置（刷新后浏览器会恢复），先对一次
syncNavToScroll();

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
    renderEnabledSummary();
    renderProviderList();
    renderEditorHead();
    renderEnabledModels();
    renderPageModelControls();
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

// 别的页面（侧边栏、悬浮球）改了设置时同步过来；正在编辑的输入框不动
function setValue(id, value) {
  const el = $(id);
  if (el && document.activeElement !== el) el.value = value;
}

function providerPatch(cfg, providerId = selected) {
  return { providers: { [providerId]: cfg } };
}

function currentProviderCfg(id = selected) {
  return { ...settings.providers[id], ...pendingPatch.providers?.[id] };
}

function currentEnabledList(id = selected) {
  return resolveEnabledModels(providerById(id), currentProviderCfg(id));
}

function setEnabledList(id, list) {
  const clean = [...new Set(list.map((m) => m.trim()).filter(Boolean))];
  queueSave(providerPatch({ enabledModels: clean }, id), 0);
  // 先乐观更新本地内存以便 UI 立即响应
  settings.providers[id].enabledModels = clean;
  renderEnabledSummary();
  renderProviderList();
  if (id === selected) {
    renderEnabledModels();
    renderFetchedList();
  }
  renderPageModelControls();
}

function toggleModelEnabled(id, modelId) {
  const list = currentEnabledList(id);
  const next = list.includes(modelId) ? list.filter((m) => m !== modelId) : [...list, modelId];
  setEnabledList(id, next);
}

// ---------- 已启用模型总览 ----------

function renderEnabledSummary() {
  const box = $('enabled-summary');
  const configuredGroups = PROVIDERS
    .filter((p) => isConfigured(settings, p.id))
    .map((p) => ({
      provider: p,
      models: resolveEnabledModels(p, currentProviderCfg(p.id)),
    }))
    .filter((g) => g.models.length);

  const total = configuredGroups.reduce((sum, g) => sum + g.models.length, 0);
  $('enabled-total').textContent = `${total} 个`;

  if (!total) {
    const empty = document.createElement('div');
    empty.className = 'summary-empty';
    empty.textContent = PROVIDERS.some((p) => isConfigured(settings, p.id))
      ? '还没有启用任何模型，在下面勾选。'
      : '还没有填写 API Key。';
    box.replaceChildren(empty);
    return;
  }

  // 每个服务一行：服务名只写一次，后面跟它启用的模型
  const rows = [];
  for (const { provider, models } of configuredGroups) {
    const row = document.createElement('div');
    row.className = 'summary-group';

    const pTag = document.createElement('span');
    pTag.className = 'p-tag';
    pTag.textContent = provider.name;

    const list = document.createElement('div');
    list.className = 'summary-models';
    row.append(pTag, list);
    rows.push(row);

    for (const modelId of models) {
      const chip = document.createElement('span');
      chip.className = 'summary-chip';

      const mName = document.createElement('span');
      mName.className = 'm-name';
      mName.textContent = modelId;

      chip.append(mName);
      if (supportsFast(provider, modelId)) {
        const zap = document.createElement('span');
        zap.className = 'zap-dot';
        zap.title = '支持 Fast 模式';
        zap.append(icon('zap', 12));
        chip.append(zap);
      }

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'chip-x';
      removeBtn.title = `取消启用 ${modelId}`;
      removeBtn.setAttribute('aria-label', `取消启用 ${modelId}`);
      removeBtn.append(icon('close', 11));
      removeBtn.addEventListener('click', () => toggleModelEnabled(provider.id, modelId));
      chip.append(removeBtn);

      list.append(chip);
    }
  }
  box.replaceChildren(...rows);
}

// ---------- 模型服务列表与编辑区 ----------

function renderProviderList() {
  $('provider-list').replaceChildren(...PROVIDERS.map((p) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.classList.toggle('active', p.id === selected);
    const dot = document.createElement('span');
    dot.className = `dot${isConfigured(settings, p.id) ? ' on' : ''}`;
    dot.title = isConfigured(settings, p.id) ? '已填写 API Key' : '未填写 API Key';
    const name = document.createElement('span');
    name.className = 'p-label';
    name.textContent = p.name;
    const count = document.createElement('span');
    count.className = 'count-pill';
    const enabledCount = resolveEnabledModels(p, currentProviderCfg(p.id)).length;
    count.textContent = String(enabledCount);
    count.title = `已启用 ${enabledCount} 个模型`;
    button.append(dot, name, count);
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
  const base = resolveEndpoint(def, currentProviderCfg(selected));
  $('p-endpoint-help').textContent = base ? `请求发到 ${base}${def.api === 'anthropic' ? '/messages' : '/chat/completions'}` : '';
}

function renderModelOptions() {
  const def = providerById(selected);
  const fetched = fetchedModels[selected] ?? [];
  const enabled = currentEnabledList(selected);
  const ids = [...new Set([...def.models, ...enabled, ...fetched])];
  $('p-models').replaceChildren(...ids.map((id) => new Option(id, id)));
  $('p-model-help').textContent = `留空使用默认模型 ${def.defaultModel}`;
  $('p-fetch-help').textContent = fetched.length
    ? `已从服务端拉取 ${fetched.length} 个模型，可在下方筛选并勾选启用`
    : '';
}

function renderEnabledModels() {
  const def = providerById(selected);
  const enabled = currentEnabledList(selected);
  const enabledSet = new Set(enabled);
  const presetSet = new Set(def.models);
  // 展示预设模型 + 用户自定义已启用模型
  const candidates = [...new Set([...def.models, ...enabled])];
  $('p-enabled-count').textContent = `${enabled.length} 个`;

  $('p-enabled-chips').replaceChildren(...candidates.map((modelId) => {
    const on = enabledSet.has(modelId);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `model-chip${on ? ' on' : ''}`;
    chip.setAttribute('aria-pressed', on ? 'true' : 'false');

    const check = document.createElement('span');
    check.className = 'chip-check';
    if (on) check.append(icon('check', 11));

    const label = document.createElement('span');
    label.textContent = modelId;
    chip.append(check, label);

    if (supportsFast(def, modelId)) {
      const zap = document.createElement('span');
      zap.className = 'chip-zap';
      zap.title = '支持 Fast 模式';
      zap.append(icon('zap', 12));
      chip.append(zap);
    }

    if (!presetSet.has(modelId)) {
      const del = document.createElement('span');
      del.className = 'chip-del';
      del.title = '移除自定义模型';
      del.append(icon('close', 11));
      del.addEventListener('click', (event) => {
        event.stopPropagation();
        setEnabledList(selected, enabled.filter((m) => m !== modelId));
      });
      chip.append(del);
    }

    chip.addEventListener('click', () => toggleModelEnabled(selected, modelId));
    return chip;
  }));
}

function renderFetchedList() {
  const fetched = fetchedModels[selected] ?? [];
  const box = $('p-fetched-box');
  box.hidden = !fetched.length;
  if (!fetched.length) return;
  const query = $('p-fetched-filter').value.trim().toLowerCase();
  const enabledSet = new Set(currentEnabledList(selected));
  const matched = query ? fetched.filter((id) => id.toLowerCase().includes(query)) : fetched;
  const nodes = matched.slice(0, 200).map((modelId) => {
    const label = document.createElement('label');
    label.className = 'fetched-item';
    label.title = modelId;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = enabledSet.has(modelId);
    cb.addEventListener('change', () => toggleModelEnabled(selected, modelId));
    const text = document.createElement('span');
    text.textContent = modelId;
    label.append(cb, text);
    return label;
  });
  if (matched.length > 200) {
    const more = document.createElement('div');
    more.className = 'help';
    more.style.gridColumn = '1 / -1';
    more.style.padding = '4px 8px';
    more.textContent = `仅显示前 200 项（共匹配 ${matched.length} 个），请输入关键字缩小范围`;
    nodes.push(more);
  }
  $('p-fetched-list').replaceChildren(...nodes);
}

// 思考预算和 Fast 的说明跟着当前填的模型变：有的档位、Fast 只对部分模型生效
function renderReasoning() {
  const def = providerById(selected);
  const cfg = currentProviderCfg(selected);
  const model = configuredModel(def, cfg);
  const select = $('p-reasoning');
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
  $('p-custom-url-wrap').hidden = endpoint.value !== 'custom';
  setValue('p-custom-url', cfg.customUrl);
  renderEndpointHelp();

  $('p-model').placeholder = `默认：${def.defaultModel}`;
  setValue('p-model', cfg.model);
  renderEnabledModels();
  renderModelOptions();
  renderFetchedList();
  renderReasoning();

  $('p-max-tokens').placeholder = def.defaultMaxTokens ? `默认 ${def.defaultMaxTokens}` : '默认不传';
  setValue('p-max-tokens', cfg.maxTokens ? String(cfg.maxTokens) : '');
  $('p-max-tokens-help').textContent = def.defaultMaxTokens
    ? `留空使用 ${def.defaultMaxTokens}。思考过程也算在里面，设得太小回答会被截断`
    : `留空表示不传，由服务端决定（推荐）。参数名：${def.maxTokensField}`;

  $('p-extra').placeholder = JSON.stringify(def.extraBody ?? {});
  setValue('p-extra', cfg.extraBody ?? '');

  if (switching) {
    $('p-add-model').value = '';
    $('p-fetched-filter').value = '';
    $('p-extra-error').textContent = '';
    $('p-test-result').textContent = '';
    $('p-test-result').className = 'test-result';
  }
}

$('p-key').addEventListener('input', (event) => {
  const apiKey = event.target.value.trim();
  const patch = providerPatch({ apiKey });
  // 默认服务还没配置的话，第一个填好 Key 的服务自动设为默认
  if (apiKey && settings.activeProvider !== selected && !isConfigured(settings, settings.activeProvider)) {
    patch.activeProvider = selected;
    patch.activeModel = '';
    patch.activeReasoning = '';
    patch.activeFast = null;
  }
  queueSave(patch);
});

$('p-key-toggle').addEventListener('click', () => {
  const input = $('p-key');
  input.type = input.type === 'password' ? 'text' : 'password';
});

$('p-endpoint').addEventListener('change', (event) => {
  $('p-custom-url-wrap').hidden = event.target.value !== 'custom';
  queueSave(providerPatch({ endpoint: event.target.value }), 0);
  renderEndpointHelp();
  if (event.target.value === 'custom') $('p-custom-url').focus();
});

$('p-custom-url').addEventListener('input', (event) => {
  queueSave(providerPatch({ customUrl: event.target.value.trim() }));
  renderEndpointHelp();
});

function addCustomModel() {
  const input = $('p-add-model');
  const name = input.value.trim();
  if (!name) {
    input.focus();
    return;
  }
  const list = currentEnabledList(selected);
  if (!list.includes(name)) setEnabledList(selected, [...list, name]);
  input.value = '';
  renderModelOptions();
}

$('p-add-model-btn').addEventListener('click', addCustomModel);
$('p-add-model').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    addCustomModel();
  }
});
$('p-enable-all').addEventListener('click', () => {
  const def = providerById(selected);
  setEnabledList(selected, [...new Set([...currentEnabledList(selected), ...def.models])]);
});
$('p-enable-default').addEventListener('click', () => {
  const def = providerById(selected);
  setEnabledList(selected, [configuredModel(def, currentProviderCfg(selected))]);
});
$('p-fetched-filter').addEventListener('input', renderFetchedList);

$('p-model').addEventListener('input', (event) => {
  const model = event.target.value.trim();
  const patch = providerPatch({ model });
  if (selected === settings.activeProvider) patch.activeModel = '';
  queueSave(patch);
  renderReasoning();
});

$('p-reasoning').addEventListener('change', (event) => {
  const patch = providerPatch({ reasoning: event.target.value });
  if (selected === settings.activeProvider) patch.activeReasoning = '';
  queueSave(patch, 0);
});
$('p-fast').addEventListener('change', (event) => {
  const patch = providerPatch({ fast: event.target.checked });
  if (selected === settings.activeProvider) patch.activeFast = null;
  queueSave(patch, 0);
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

$('p-make-default').addEventListener('click', () => {
  queueSave({ activeProvider: selected, activeModel: '', activeReasoning: '', activeFast: null }, 0);
});

$('p-fetch-models').addEventListener('click', async () => {
  await flushSave();
  const button = $('p-fetch-models');
  const id = selected;
  button.disabled = true;
  $('p-fetch-help').textContent = '正在从服务端获取模型列表…';
  try {
    fetchedModels[id] = await listModels(providerById(id), settings.providers[id]);
    if (selected === id) {
      renderModelOptions();
      renderFetchedList();
      $('p-fetched-filter').focus();
    }
  } catch (error) {
    if (selected === id) $('p-fetch-help').textContent = `获取失败：${error.message}`;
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

// ---------- 翻译与双语显示 ----------

for (const id of ['target-lang', 'alt-lang']) {
  for (const lang of LANGUAGES) $(id).append(new Option(lang.label, lang.code));
}

function encodeModelChoice(providerId, modelId) {
  return `${providerId}::${modelId}`;
}

function decodeModelChoice(value) {
  const idx = value.indexOf('::');
  if (idx < 0) return null;
  return { providerId: value.slice(0, idx), model: value.slice(idx + 2) };
}

function renderPageModelControls() {
  const select = $('page-model-select');
  const activeSel = resolveTaskSelection(settings, 'translate');
  const pageSel = resolveTaskSelection(settings, 'page');
  const catalog = getEnabledModelCatalog(settings);

  const children = [
    new Option(`跟随默认模型（${activeSel.providerName} · ${activeSel.displayModel}）`, ''),
  ];
  const hasDedicatedInList = !settings.pageProvider || catalog.items.some(
    (m) => m.providerId === pageSel.providerId && m.id === pageSel.model,
  );
  if (!hasDedicatedInList) {
    const grp = document.createElement('optgroup');
    grp.label = `${pageSel.providerName}（当前专用）`;
    grp.append(new Option(pageSel.model, encodeModelChoice(pageSel.providerId, pageSel.model)));
    children.push(grp);
  }
  for (const g of catalog.groups) {
    const grp = document.createElement('optgroup');
    grp.label = g.configured ? g.providerName : `${g.providerName}（未配置）`;
    for (const m of g.models) grp.append(new Option(m.id, encodeModelChoice(g.providerId, m.id)));
    children.push(grp);
  }

  select.replaceChildren(...children);
  select.value = settings.pageProvider ? encodeModelChoice(pageSel.providerId, pageSel.model) : '';

  const showDedicatedParams = Boolean(settings.pageProvider);
  $('page-fast-row').hidden = !showDedicatedParams || !pageSel.supportsFast;
  if (showDedicatedParams && pageSel.supportsFast) {
    $('page-fast').checked = pageSel.fast;
    $('page-fast-help').textContent = pageSel.fastNote;
  }

  $('page-effort-row').hidden = !showDedicatedParams || !pageSel.supportsReasoning || !pageSel.reasoningLevels.length;
  if (showDedicatedParams && pageSel.supportsReasoning && pageSel.reasoningLevels.length) {
    const effortSelect = $('page-effort');
    effortSelect.replaceChildren(...pageSel.reasoningLevels.map((lv) => new Option(lv.label, lv.id)));
    effortSelect.value = pageSel.reasoning;
  }
}

function renderBilingualStyle() {
  const style = settings.bilingualStyle || 'dimmed';
  for (const button of $('bilingual-style').children) button.classList.toggle('active', button.dataset.style === style);
  $('bilingual-preview-tr').dataset.style = style;
}

function renderTranslation() {
  setValue('target-lang', settings.targetLang);
  setValue('alt-lang', settings.altLang);
  renderPageModelControls();
  for (const button of $('page-mode').children) button.classList.toggle('active', button.dataset.mode === settings.pageMode);
  renderBilingualStyle();
  setValue('translate-style', settings.translateStyle);
}

$('target-lang').addEventListener('change', (event) => queueSave({ targetLang: event.target.value }, 0));
$('alt-lang').addEventListener('change', (event) => queueSave({ altLang: event.target.value }, 0));

$('page-model-select').addEventListener('change', (event) => {
  const val = event.target.value;
  if (!val) {
    queueSave({ pageProvider: '', pageModel: '', pageReasoning: '', pageFast: null }, 0);
    return;
  }
  const parsed = decodeModelChoice(val);
  if (!parsed) return;
  const def = providerById(parsed.providerId);
  const cfg = settings.providers[def.id];
  const nextReasoning = supportsReasoning(def, parsed.model)
    ? resolveReasoningForModel(def, parsed.model, resolveReasoning(def, cfg))
    : '';
  const nextFast = supportsFast(def, parsed.model)
    ? defaultFastForModel(def, cfg, parsed.model)
    : null;
  queueSave({
    pageProvider: parsed.providerId,
    pageModel: parsed.model,
    pageReasoning: nextReasoning,
    pageFast: nextFast,
  }, 0);
});

$('page-fast').addEventListener('change', (event) => {
  const sel = resolveTaskSelection(settings, 'page');
  const nextFast = event.target.checked;
  const nextModel = fastModelVariant(sel.def, sel.model, nextFast);
  queueSave({ pageProvider: sel.providerId, pageModel: nextModel, pageFast: nextFast }, 0);
});

$('page-effort').addEventListener('change', (event) => {
  const sel = resolveTaskSelection(settings, 'page');
  queueSave({ pageProvider: sel.providerId, pageModel: sel.model, pageReasoning: event.target.value }, 0);
});

$('translate-style').addEventListener('input', (event) => queueSave({ translateStyle: event.target.value }));
$('page-mode').addEventListener('click', (event) => {
  const mode = event.target.closest('button')?.dataset.mode;
  if (!mode) return;
  for (const button of $('page-mode').children) button.classList.toggle('active', button.dataset.mode === mode);
  queueSave({ pageMode: mode }, 0);
});
$('bilingual-style').addEventListener('click', (event) => {
  const style = event.target.closest('button')?.dataset.style;
  if (!style) return;
  settings.bilingualStyle = style;
  renderBilingualStyle();
  queueSave({ bilingualStyle: style }, 0);
});

// ---------- 悬浮球与划词工具栏 ----------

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

function renderInteractions() {
  $('floating-ball-enabled').checked = settings.floatingBallEnabled !== false;
  setValue('ball-disabled-sites', (settings.floatingBallDisabledSites ?? []).filter(Boolean).join('\n'));
  $('toolbar-enabled').checked = settings.toolbarEnabled;
  for (const box of $('toolbar-actions').querySelectorAll('input')) box.checked = settings.toolbarActions.includes(box.value);
  setValue('disabled-sites', settings.disabledSites.filter(Boolean).join('\n'));
  setValue('auto-sites', settings.autoTranslateSites.filter(Boolean).join('\n'));
}

// 保存域名列表时保留本地文件（file://，空字符串）的独立开关状态，避免编辑其他域名时误清
function mergeSitesPreservingLocal(key, text) {
  const sites = parseSites(text);
  const hasLocal = (settings[key] ?? []).includes('');
  return { display: sites.join('\n'), value: hasLocal ? [...sites, ''] : sites };
}

$('floating-ball-enabled').addEventListener('change', (event) => queueSave({ floatingBallEnabled: event.target.checked }, 0));
$('ball-disabled-sites').addEventListener('change', (event) => {
  const { display, value } = mergeSitesPreservingLocal('floatingBallDisabledSites', event.target.value);
  queueSave({ floatingBallDisabledSites: value }, 0);
  event.target.value = display;
});
$('toolbar-enabled').addEventListener('change', (event) => queueSave({ toolbarEnabled: event.target.checked }, 0));
$('disabled-sites').addEventListener('change', (event) => {
  const { display, value } = mergeSitesPreservingLocal('disabledSites', event.target.value);
  queueSave({ disabledSites: value }, 0);
  event.target.value = display;
});
$('auto-sites').addEventListener('change', (event) => {
  const { display, value } = mergeSitesPreservingLocal('autoTranslateSites', event.target.value);
  queueSave({ autoTranslateSites: value }, 0);
  event.target.value = display;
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

function renderSendKey() {
  const key = settings.sidepanelSendKey === 'ctrl-enter' ? 'ctrl-enter' : 'enter';
  for (const button of $('send-key').children) button.classList.toggle('active', button.dataset.key === key);
  $('send-key-help').textContent = key === 'enter'
    ? '按 Enter 执行，Shift+Enter 换行'
    : '按 Ctrl+Enter 执行，Enter 换行';
}

$('send-key').addEventListener('click', (event) => {
  const key = event.target.closest('button')?.dataset.key;
  if (!key) return;
  settings.sidepanelSendKey = key;
  renderSendKey();
  queueSave({ sidepanelSendKey: key }, 0);
});

$('edit-shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
$('about').textContent = `OmniTranslate ${chrome.runtime.getManifest().version} · 设置和 API Key 只保存在本机`;

onSettingsChanged((next) => {
  settings = next;
  renderEnabledSummary();
  renderProviderList();
  renderEditor();
  renderTranslation();
  renderInteractions();
  renderSendKey();
});

// 离开页面前把还没写入的修改存掉。visibilitychange 比 pagehide 早，关标签页时异步写入更有机会完成
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && saveTimer) flushSave();
});
window.addEventListener('pagehide', () => {
  if (saveTimer) flushSave();
});

renderEnabledSummary();
renderProviderList();
renderEditor(true);
renderTranslation();
renderInteractions();
renderSendKey();
renderShortcuts();

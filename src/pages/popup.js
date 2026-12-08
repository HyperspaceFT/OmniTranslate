import { defaultFastForModel, fastModelVariant, providerById, resolveReasoning, resolveReasoningForModel, supportsFast, supportsReasoning } from '../lib/providers.js';
import { LANGUAGES } from '../lib/languages.js';
import { getEnabledModelCatalog, loadSettings, onSettingsChanged, resolveTaskSelection, saveSettings } from '../lib/settings.js';
import { queryTab, sendToTab } from '../lib/tabs.js';

const $ = (id) => document.getElementById(id);
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(globalThis.OmniIcons.create(el.dataset.icon, 15));

let settings = await loadSettings();
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

// 只有普通网页和本地文件能注入内容脚本。hostname 和内容脚本里的 location.hostname 对应（本地文件是空字符串）
const site = (() => {
  try {
    const url = new URL(tab?.url ?? '');
    return ['http:', 'https:', 'file:'].includes(url.protocol)
      ? { host: url.hostname.toLowerCase(), label: url.hostname || '本地文件' }
      : null;
  } catch {
    return null;
  }
})();
let pageState = site && tab?.id !== undefined ? await queryTab(tab.id, { type: 'getPageState' }) : null;
let pageError = '';

for (const lang of LANGUAGES) $('target-lang').append(new Option(lang.label, lang.code));

const encodeChoice = (providerId, modelId) => `${providerId}::${modelId}`;
function decodeChoice(value) {
  const idx = value.indexOf('::');
  return idx < 0 ? null : { providerId: value.slice(0, idx), model: value.slice(idx + 2) };
}

function render() {
  const sel = resolveTaskSelection(settings, 'page');
  $('no-key').hidden = sel.configured;
  $('no-key-text').textContent = `还没有填写 ${sel.providerName} 的 API Key`;

  // 已启用模型分组下拉
  const catalog = getEnabledModelCatalog(settings);
  const select = $('model-select');
  const groups = [];
  const hasCurrent = catalog.items.some((m) => m.providerId === sel.providerId && m.id === sel.model);
  if (!hasCurrent) {
    const grp = document.createElement('optgroup');
    grp.label = `${sel.providerName}（当前）`;
    grp.append(new Option(sel.displayModel, encodeChoice(sel.providerId, sel.model)));
    groups.push(grp);
  }
  for (const g of catalog.groups) {
    const grp = document.createElement('optgroup');
    grp.label = g.configured ? g.providerName : `${g.providerName}（未配置）`;
    for (const m of g.models) grp.append(new Option(m.id, encodeChoice(g.providerId, m.id)));
    groups.push(grp);
  }
  select.replaceChildren(...groups);
  select.value = encodeChoice(sel.providerId, sel.model);
  select.title = `${sel.providerName} · ${sel.displayModel}`;
  $('model-scope').hidden = !sel.isPageDedicated;

  // Fast 模式（仅支持时显示）
  $('fast-row').hidden = !sel.supportsFast;
  if (sel.supportsFast) {
    $('fast-toggle').checked = sel.fast;
    $('fast-row').title = sel.fastNote;
  }

  // Effort 思考强度（仅支持时显示）
  $('effort-row').hidden = !sel.supportsReasoning || !sel.reasoningLevels.length;
  if (sel.supportsReasoning && sel.reasoningLevels.length) {
    const eff = $('effort-select');
    eff.replaceChildren(...sel.reasoningLevels.map((lv) => new Option(lv.label, lv.id)));
    eff.value = sel.reasoning;
    $('effort-row').title = sel.reasoningNote;
  }

  $('target-lang').value = settings.targetLang;
  for (const button of $('page-mode').children) button.classList.toggle('active', button.dataset.mode === settings.pageMode);

  const toggle = $('toggle-page');
  toggle.disabled = !site;
  toggle.classList.toggle('active', Boolean(pageState?.active));
  toggle.classList.toggle('primary', !pageState?.active);
  $('toggle-label').textContent = !site ? '这个页面不能翻译' : pageState?.active ? '显示原文' : '翻译此页面';

  const status = $('page-status');
  status.classList.toggle('error', Boolean(pageError || pageState?.error));
  status.textContent = pageError || pageState?.error
    || (pageState?.active ? `已翻译 ${pageState.done}/${pageState.total} 段${pageState.failed ? `，${pageState.failed} 段失败` : ''}` : '');
  status.hidden = !status.textContent;

  $('site-card').hidden = !site;
  if (site) {
    $('site-name').textContent = site.label;
    $('site-ball').checked = settings.floatingBallEnabled !== false && !(settings.floatingBallDisabledSites ?? []).includes(site.host);
    $('site-toolbar').checked = settings.toolbarEnabled && !settings.disabledSites.includes(site.host);
    $('site-auto').checked = settings.autoTranslateSites.includes(site.host);
  }
}

async function update(patch) {
  settings = await saveSettings(patch);
  render();
}

function toggleListed(list, value, on) {
  const rest = (list ?? []).filter((item) => item !== value);
  return on ? [...rest, value] : rest;
}

function modelPatch(next) {
  // 若已配置网页专用模型则继续改网页专用项；否则改默认项（网页与划词同步）
  if (settings.pageProvider) {
    return {
      pageProvider: next.providerId,
      pageModel: next.model,
      pageReasoning: next.reasoning,
      pageFast: next.fast,
    };
  }
  return {
    activeProvider: next.providerId,
    activeModel: next.model,
    activeReasoning: next.reasoning,
    activeFast: next.fast,
  };
}

$('toggle-page').addEventListener('click', async () => {
  $('toggle-page').disabled = true;
  const result = await sendToTab(tab.id, { type: 'togglePage' });
  $('toggle-page').disabled = false;
  pageError = result?.error ?? '';
  if (!pageError) pageState = result;
  render();
  // 开始翻译后关掉弹窗，直接看页面；出错（比如没配 Key）就留着显示原因
  if (pageState?.active && !pageError && !pageState.error) setTimeout(() => window.close(), 150);
});

$('page-mode').addEventListener('click', (event) => {
  const mode = event.target.closest('button')?.dataset.mode;
  if (mode && mode !== settings.pageMode) update({ pageMode: mode });
});

$('target-lang').addEventListener('change', (event) => update({ targetLang: event.target.value }));

$('model-select').addEventListener('change', (event) => {
  const parsed = decodeChoice(event.target.value);
  if (!parsed) return;
  const def = providerById(parsed.providerId);
  const cfg = settings.providers[def.id];
  const reasoning = supportsReasoning(def, parsed.model)
    ? resolveReasoningForModel(def, parsed.model, resolveReasoning(def, cfg))
    : '';
  const fast = supportsFast(def, parsed.model)
    ? defaultFastForModel(def, cfg, parsed.model)
    : null;
  update(modelPatch({ providerId: parsed.providerId, model: parsed.model, reasoning, fast }));
});

$('fast-toggle').addEventListener('change', (event) => {
  const sel = resolveTaskSelection(settings, 'page');
  const nextFast = event.target.checked;
  const nextModel = fastModelVariant(sel.def, sel.model, nextFast);
  update(modelPatch({
    providerId: sel.providerId,
    model: nextModel,
    reasoning: sel.supportsReasoning ? sel.reasoning : '',
    fast: nextFast,
  }));
});

$('effort-select').addEventListener('change', (event) => {
  const sel = resolveTaskSelection(settings, 'page');
  update(modelPatch({
    providerId: sel.providerId,
    model: sel.model,
    reasoning: event.target.value,
    fast: sel.supportsFast ? sel.fast : null,
  }));
});

$('site-ball').addEventListener('change', (event) => {
  const on = event.target.checked;
  const patch = { floatingBallDisabledSites: toggleListed(settings.floatingBallDisabledSites, site.host, !on) };
  if (on && settings.floatingBallEnabled === false) patch.floatingBallEnabled = true;
  update(patch);
});

$('site-toolbar').addEventListener('change', (event) => {
  const on = event.target.checked;
  const patch = { disabledSites: toggleListed(settings.disabledSites, site.host, !on) };
  if (on && !settings.toolbarEnabled) patch.toolbarEnabled = true;
  update(patch);
});

$('site-auto').addEventListener('change', async (event) => {
  await update({ autoTranslateSites: toggleListed(settings.autoTranslateSites, site.host, event.target.checked) });
  if (event.target.checked && !pageState?.active) $('toggle-page').click();
});

$('open-sidepanel').addEventListener('click', () => {
  if (!tab?.windowId) return;
  // 必须在点击回调里直接调用，前面不能有 await
  chrome.sidePanel.open({ windowId: tab.windowId }).then(() => window.close(), (error) => {
    pageError = `打不开侧边栏：${error.message}`;
    render();
  });
});

for (const id of ['open-options', 'setup']) {
  $(id).addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
}

// 显示实际的快捷键（用户可能在 chrome://extensions/shortcuts 里改过或删掉了）
chrome.commands.getAll().then((commands) => {
  const keys = Object.fromEntries(commands.map((c) => [c.name, c.shortcut]));
  for (const [id, name] of [['toggle-key', 'toggle-page-translation'], ['sidepanel-key', 'open-side-panel']]) {
    $(id).textContent = keys[name] ?? '';
    $(id).hidden = !keys[name];
  }
});

onSettingsChanged((next) => {
  settings = next;
  render();
});

render();

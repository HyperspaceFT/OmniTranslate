import { defaultFastForModel, fastModelVariant, providerById, resolveReasoning, resolveReasoningForModel, supportsFast, supportsReasoning } from '../lib/providers.js';
import { LANGUAGES } from '../lib/languages.js';
import { TASKS } from '../lib/prompts.js';
import { getEnabledModelCatalog, loadSettings, onSettingsChanged, resolveTaskSelection, saveSettings } from '../lib/settings.js';
import { queryTab, sendToTab } from '../lib/tabs.js';
import { runTask } from '../lib/tasks.js';

const $ = (id) => document.getElementById(id);
const icon = (name, size = 15) => globalThis.OmniIcons.create(name, size);
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon, el.dataset.icon === 'zap' ? 13 : 15));

const HISTORY_KEY = 'history';
const HISTORY_LIMIT = 30;
// 网页上选了文字再点「在侧边栏中打开」：超过这个时间的就不自动处理了（可能是很久以前留下的）
const PENDING_MAX_AGE = 60_000;

let settings = await loadSettings();
let task = 'translate';
let controller = null;
let output = '';
let format = 'text';
let activeTab = null;
let activeSite = null;
let pageState = null;
let pageError = '';
let tabRefreshSeq = 0;

// 侧边栏绑定在当前浏览器窗口里，只跟踪本窗口的激活标签页
const myWindowId = await chrome.windows.getCurrent().then((w) => w?.id, () => undefined);

for (const [id, info] of Object.entries(TASKS)) {
  const btn = Object.assign(document.createElement('button'), {
    type: 'button',
    textContent: info.label,
    onclick: () => setTask(id),
  });
  btn.dataset.task = id;
  btn.setAttribute('role', 'tab');
  $('tasks').append(btn);
}
for (const lang of LANGUAGES) {
  $('target-lang').append(new Option(lang.label, lang.code));
  $('page-target-lang').append(new Option(lang.label, lang.code));
}

const encodeChoice = (providerId, modelId) => `${providerId}::${modelId}`;
function decodeChoice(value) {
  const idx = value.indexOf('::');
  return idx < 0 ? null : { providerId: value.slice(0, idx), model: value.slice(idx + 2) };
}

function parseSite(rawUrl) {
  try {
    const url = new URL(rawUrl ?? '');
    return ['http:', 'https:', 'file:'].includes(url.protocol)
      ? { host: url.hostname.toLowerCase(), label: url.hostname || '本地文件' }
      : null;
  } catch {
    return null;
  }
}

function toggleListed(list, value, on) {
  const rest = (list ?? []).filter((item) => item !== value);
  return on ? [...rest, value] : rest;
}

function pageModelPatch(next) {
  // 若已配置网页专用模型则继续改网页专用项；否则改默认项（网页与文本任务同步）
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

function populateModelSelect(select, sel, catalog) {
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
}

function renderPageControls() {
  const toggle = $('toggle-page');
  toggle.disabled = !activeSite;
  toggle.classList.toggle('active', Boolean(pageState?.active));
  $('toggle-label').textContent = !activeSite ? '这个页面不能翻译' : pageState?.active ? '显示原文' : '翻译此页面';

  for (const button of $('page-mode').children) button.classList.toggle('active', button.dataset.mode === settings.pageMode);

  const sitePill = $('page-site-pill');
  sitePill.hidden = !activeSite;
  if (activeSite) {
    sitePill.textContent = activeSite.label;
    sitePill.title = activeSite.label;
  }

  const status = $('page-status');
  status.classList.toggle('error', Boolean(pageError || pageState?.error));
  const progress = pageState?.active
    ? (pageState.busy
      ? `翻译中 ${pageState.done}/${Math.max(pageState.total, pageState.done)}${pageState.failed ? `，${pageState.failed} 段失败` : ''}`
      : `已翻译 ${pageState.done}/${pageState.total} 段${pageState.failed ? `，${pageState.failed} 段失败` : ''}`)
    : '';
  status.textContent = pageError || pageState?.error || progress;
  status.hidden = !status.textContent;

  $('site-card').hidden = !activeSite;
  if (activeSite) {
    $('site-name').textContent = activeSite.label;
    $('site-ball').checked = settings.floatingBallEnabled !== false && !(settings.floatingBallDisabledSites ?? []).includes(activeSite.host);
    $('site-toolbar').checked = settings.toolbarEnabled && !settings.disabledSites.includes(activeSite.host);
    $('site-auto').checked = settings.autoTranslateSites.includes(activeSite.host);
  }
}

function renderSettings() {
  const sel = resolveTaskSelection(settings, task);
  const pageSel = resolveTaskSelection(settings, 'page');
  const catalog = getEnabledModelCatalog(settings);

  populateModelSelect($('model-select'), sel, catalog);
  $('target-lang').value = settings.targetLang;
  $('input').placeholder = settings.sidepanelSendKey === 'ctrl-enter'
    ? '输入或粘贴文字，Ctrl+Enter 执行'
    : '输入或粘贴文字，Enter 执行，Shift+Enter 换行';

  // Fast 按钮（仅支持时显示）
  const fastBtn = $('fast-toggle');
  fastBtn.hidden = !sel.supportsFast;
  fastBtn.classList.toggle('on', sel.supportsFast && sel.fast);
  fastBtn.setAttribute('aria-pressed', sel.supportsFast && sel.fast ? 'true' : 'false');
  fastBtn.title = sel.fastNote || '切换 Fast 模式';

  // Effort 下拉（仅支持时显示）
  const showEffort = sel.supportsReasoning && sel.reasoningLevels.length > 0;
  $('effort-wrap').hidden = !showEffort;
  if (showEffort) {
    const eff = $('effort-select');
    eff.replaceChildren(...sel.reasoningLevels.map((lv) => new Option(lv.shortLabel || lv.label, lv.id)));
    eff.value = sel.reasoning;
    $('effort-wrap').title = sel.reasoningNote;
  }

  // 网页翻译抽屉内的设置项
  $('page-target-lang').value = settings.targetLang;
  populateModelSelect($('page-model-select'), pageSel, catalog);
  $('page-model-scope').hidden = !pageSel.isPageDedicated;

  $('page-fast-row').hidden = !pageSel.supportsFast;
  if (pageSel.supportsFast) {
    $('page-fast-toggle').checked = pageSel.fast;
    $('page-fast-row').title = pageSel.fastNote;
  }

  const showPageEffort = pageSel.supportsReasoning && pageSel.reasoningLevels.length > 0;
  $('page-effort-row').hidden = !showPageEffort;
  if (showPageEffort) {
    const eff = $('page-effort-select');
    eff.replaceChildren(...pageSel.reasoningLevels.map((lv) => new Option(lv.label, lv.id)));
    eff.value = pageSel.reasoning;
    $('page-effort-row').title = pageSel.reasoningNote;
  }

  const missingSel = !sel.configured ? sel : !pageSel.configured ? pageSel : null;
  $('no-key').hidden = !missingSel;
  if (missingSel) $('no-key-text').textContent = `还没有填写 ${missingSel.providerName} 的 API Key`;

  renderPageControls();
}

async function queryActiveTab() {
  const filter = myWindowId !== undefined ? { active: true, windowId: myWindowId } : { active: true, currentWindow: true };
  const [tab] = await chrome.tabs.query(filter);
  return tab ?? null;
}

async function refreshActiveTab({ resetState = false } = {}) {
  const seq = ++tabRefreshSeq;
  const tab = await queryActiveTab();
  if (seq !== tabRefreshSeq) return;
  const prevTabId = activeTab?.id;
  const prevUrl = activeTab?.url;
  activeTab = tab;
  activeSite = parseSite(tab?.url);
  if (resetState || tab?.id !== prevTabId || tab?.url !== prevUrl) {
    pageState = null;
    pageError = '';
  }
  renderPageControls();
  if (!activeSite || tab?.id === undefined) return;
  const state = await queryTab(tab.id, { type: 'getPageState' });
  if (seq !== tabRefreshSeq || activeTab?.id !== tab.id) return;
  pageState = state;
  renderPageControls();
}

function setTask(id) {
  task = id;
  for (const button of $('tasks').children) {
    button.classList.toggle('active', button.dataset.task === id);
    button.setAttribute('aria-selected', button.dataset.task === id);
  }
  placeTaskLine();
  $('lang-wrap').hidden = !TASKS[id].usesLanguage;
  renderRunButton();
}

// 把任务标签下面那段墨线摆到当前标签底下（样式见 sidepanel.css 的 .tasks::after）
function placeTaskLine() {
  const tasks = $('tasks');
  const active = tasks.querySelector('.active');
  // 侧边栏还没显示出来时量不到宽度，等下面的 ResizeObserver 再摆一次
  if (!active?.offsetWidth) return;
  tasks.style.setProperty('--line-x', `${active.offsetLeft}px`);
  tasks.style.setProperty('--line-w', `${active.offsetWidth}px`);
  // 第一次摆位不要动画：先让浏览器按新位置算完样式，再打开过渡
  if (!tasks.classList.contains('ready')) {
    void tasks.offsetWidth;
    tasks.classList.add('ready');
  }
}
new ResizeObserver(placeTaskLine).observe($('tasks'));

function renderRunButton() {
  $('run-label').textContent = controller ? '停止' : TASKS[task].label;
  $('run').classList.toggle('primary', !controller);
}

function updateCount() {
  const length = $('input').value.length;
  $('count').textContent = length ? `${length} 字` : '';
  // 没有可处理的文字时，执行按钮先不显眼（样式见 #run.primary.idle）；点它仍会把焦点放回输入框
  $('run').classList.toggle('idle', !$('input').value.trim());
}

function renderOutput(text, { running = false } = {}) {
  const box = $('output');
  const nearBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
  output = text;
  $('output-card').hidden = false;
  if (format === 'markdown') {
    box.classList.add('md');
    box.replaceChildren(globalThis.OmniMarkdown.render(text));
  } else {
    box.classList.remove('md');
    box.textContent = text;
  }
  box.classList.toggle('streaming', running && Boolean(text));
  box.classList.toggle('waiting', running && !text);
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

// 流式输出时每帧最多渲染一次（Markdown 每次都整段重画，回复长了逐段重画会卡）
let frame = 0;
let pendingText = '';
function cancelScheduledRender() {
  if (!frame) return;
  cancelAnimationFrame(frame);
  frame = 0;
}
function renderSoon(text) {
  pendingText = text;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (controller) renderOutput(pendingText, { running: true });
  });
}

function renderError(message) {
  output = '';
  $('output-card').hidden = false;
  const box = $('output');
  box.classList.remove('md', 'streaming', 'waiting');
  const el = document.createElement('div');
  el.className = 'error';
  el.textContent = message;
  box.replaceChildren(el);
}

async function run() {
  if (controller) {
    controller.abort();
    return;
  }
  const text = $('input').value;
  if (!text.trim()) {
    $('input').focus();
    return;
  }
  controller = new AbortController();
  const current = controller;
  renderRunButton();
  format = TASKS[task].format;
  $('meta').textContent = '';
  renderOutput('', { running: true });
  setShown(0);

  const runningTask = task;
  const sel = resolveTaskSelection(settings, runningTask);
  const isCurrent = () => controller === current;
  try {
    const result = await runTask({
      task: runningTask,
      text,
      targetLang: $('target-lang').value || settings.targetLang,
      providerId: sel.providerId,
      model: sel.model,
      reasoning: sel.supportsReasoning ? sel.reasoning : undefined,
      fast: sel.supportsFast ? sel.fast : undefined,
    }, {
      signal: current.signal,
      onMeta: (meta) => {
        if (!isCurrent()) return;
        format = meta.format;
        const info = `${meta.providerName} · ${meta.model}${meta.fast ? ' · Fast' : ''}`;
        $('meta').textContent = info;
        $('meta').title = info;
      },
      onText: (partial) => {
        if (isCurrent()) renderSoon(partial);
      },
    });
    const at = Date.now();
    if (isCurrent()) {
      cancelScheduledRender();
      renderOutput(result.text);
      shownAt = at;
    }
    saveHistory({ task: runningTask, input: text, output: result.text, format, at });
  } catch (error) {
    if (!isCurrent()) return;
    cancelScheduledRender();
    if (error.code === 'ABORT') renderOutput(output);
    else renderError(error.message);
  } finally {
    if (isCurrent()) {
      controller = null;
      renderRunButton();
    }
  }
}

function cancelRun() {
  cancelScheduledRender();
  controller?.abort();
  controller = null;
  renderRunButton();
}

// ---------- 历史记录 ----------

// 结果区正在显示的那条历史（用保存时间认）：它的原文和结果就在上面，列表里先不列，等结果区换成别的内容再列出来。
// 只记在内存里：关掉侧边栏再打开时结果区是空的，所有历史照常列出
let shownAt = 0;
let historyList = [];
function setShown(at) {
  shownAt = at;
  renderHistory(historyList);
}

async function loadHistory() {
  const { [HISTORY_KEY]: list } = await chrome.storage.local.get(HISTORY_KEY);
  return Array.isArray(list) ? list : [];
}

async function saveHistory(entry) {
  const list = await loadHistory();
  const next = [{ ...entry, input: entry.input.slice(0, 4000), output: entry.output.slice(0, 8000) }, ...list].slice(0, HISTORY_LIMIT);
  await chrome.storage.local.set({ [HISTORY_KEY]: next });
  renderHistory(next);
}

function renderHistory(list) {
  historyList = list;
  const listed = list.filter((entry) => entry.at !== shownAt);
  $('history').hidden = !listed.length;
  $('history-list').replaceChildren(...listed.map((entry) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    const top = document.createElement('span');
    top.className = 'h-top';
    const tag = document.createElement('span');
    tag.className = 'h-task';
    tag.textContent = TASKS[entry.task]?.label ?? entry.task;
    const time = document.createElement('span');
    time.textContent = new Date(entry.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    top.append(tag, time);
    const input = document.createElement('span');
    input.className = 'h-text';
    input.textContent = entry.input.replace(/\s+/g, ' ');
    const out = document.createElement('span');
    out.className = 'h-out';
    out.textContent = entry.output.replace(/\s+/g, ' ');
    button.append(top, input, out);
    button.addEventListener('click', () => {
      cancelRun();
      setTask(TASKS[entry.task] ? entry.task : 'translate');
      $('input').value = entry.input;
      updateCount();
      format = entry.format ?? TASKS[task].format;
      $('meta').textContent = '';
      renderOutput(entry.output);
      setShown(entry.at);
    });
    li.append(button);
    return li;
  }));
}

// ---------- 从网页传过来的文字 ----------

let lastPendingAt = 0;
async function takePending(pending) {
  if (!pending?.text || Date.now() - pending.at > PENDING_MAX_AGE || pending.at === lastPendingAt) return;
  lastPendingAt = pending.at;
  await chrome.storage.session.remove('pendingInput');
  cancelRun();
  $('input').value = pending.text;
  updateCount();
  setTask(TASKS[pending.task] ? pending.task : 'translate');
  run();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.pendingInput?.newValue) takePending(changes.pendingInput.newValue);
  if (area === 'local' && changes[HISTORY_KEY]) renderHistory(changes[HISTORY_KEY].newValue ?? []);
});

onSettingsChanged((next) => {
  settings = next;
  renderSettings();
});

// ---------- 事件 ----------

$('run').addEventListener('click', run);
$('input').addEventListener('input', updateCount);
$('input').addEventListener('keydown', (event) => {
  // 输入法选字时的回车只是确认候选词，不能当成执行
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  // Ctrl+Enter 两种设置下都执行；单按 Enter 只在「Enter 执行」时执行，这时 Shift+Enter 留给换行
  const plain = !event.shiftKey && !event.altKey && settings.sidepanelSendKey !== 'ctrl-enter';
  if (event.ctrlKey || event.metaKey || plain) {
    event.preventDefault();
    run();
  }
});
$('clear').addEventListener('click', () => {
  $('input').value = '';
  updateCount();
  $('input').focus();
});
$('copy').addEventListener('click', async () => {
  if (!output) return;
  await navigator.clipboard.writeText(output);
  const button = $('copy');
  button.replaceChildren(icon('check'), '已复制');
  setTimeout(() => button.replaceChildren(icon('copy'), '复制'), 1200);
});
$('use-output').addEventListener('click', () => {
  if (!output) return;
  $('input').value = output;
  updateCount();
  $('input').focus();
});
$('clear-history').addEventListener('click', () => chrome.storage.local.remove(HISTORY_KEY));

$('model-select').addEventListener('change', async (event) => {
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
  settings = await saveSettings({
    activeProvider: parsed.providerId,
    activeModel: parsed.model,
    activeReasoning: reasoning,
    activeFast: fast,
  });
  renderSettings();
});

$('fast-toggle').addEventListener('click', async () => {
  const sel = resolveTaskSelection(settings, task);
  if (!sel.supportsFast) return;
  const nextFast = !sel.fast;
  const nextModel = fastModelVariant(sel.def, sel.model, nextFast);
  settings = await saveSettings({
    activeProvider: sel.providerId,
    activeModel: nextModel,
    activeReasoning: sel.supportsReasoning ? sel.reasoning : '',
    activeFast: nextFast,
  });
  renderSettings();
});

$('effort-select').addEventListener('change', async (event) => {
  const sel = resolveTaskSelection(settings, task);
  settings = await saveSettings({
    activeProvider: sel.providerId,
    activeModel: sel.model,
    activeReasoning: event.target.value,
    activeFast: sel.supportsFast ? sel.fast : null,
  });
  renderSettings();
});

$('target-lang').addEventListener('change', async (event) => {
  settings = await saveSettings({ targetLang: event.target.value });
  renderSettings();
});
for (const id of ['open-options', 'setup']) $(id).addEventListener('click', () => chrome.runtime.openOptionsPage());

// ---------- 网页翻译与本站控制 ----------

async function updateSettings(patch) {
  settings = await saveSettings(patch);
  renderSettings();
}

$('page-more').addEventListener('click', () => {
  const drawer = $('page-drawer');
  const open = drawer.hidden;
  drawer.hidden = !open;
  $('page-more').setAttribute('aria-expanded', open ? 'true' : 'false');
  $('page-more').title = open ? '收起网页翻译与本站设置' : '展开网页翻译与本站设置';
});

$('toggle-page').addEventListener('click', async () => {
  if (!activeSite || activeTab?.id === undefined) return;
  const targetTabId = activeTab.id;
  $('toggle-page').disabled = true;
  const result = await sendToTab(targetTabId, { type: 'togglePage' });
  if (activeTab?.id !== targetTabId) return;
  $('toggle-page').disabled = false;
  if (typeof result?.active === 'boolean') {
    pageState = result;
    pageError = '';
  } else {
    pageError = result?.error ?? '';
  }
  renderPageControls();
});

$('page-mode').addEventListener('click', (event) => {
  const mode = event.target.closest('button')?.dataset.mode;
  if (mode && mode !== settings.pageMode) updateSettings({ pageMode: mode });
});

$('page-target-lang').addEventListener('change', (event) => updateSettings({ targetLang: event.target.value }));

$('page-model-select').addEventListener('change', (event) => {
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
  updateSettings(pageModelPatch({ providerId: parsed.providerId, model: parsed.model, reasoning, fast }));
});

$('page-fast-toggle').addEventListener('change', (event) => {
  const sel = resolveTaskSelection(settings, 'page');
  const nextFast = event.target.checked;
  const nextModel = fastModelVariant(sel.def, sel.model, nextFast);
  updateSettings(pageModelPatch({
    providerId: sel.providerId,
    model: nextModel,
    reasoning: sel.supportsReasoning ? sel.reasoning : '',
    fast: nextFast,
  }));
});

$('page-effort-select').addEventListener('change', (event) => {
  const sel = resolveTaskSelection(settings, 'page');
  updateSettings(pageModelPatch({
    providerId: sel.providerId,
    model: sel.model,
    reasoning: event.target.value,
    fast: sel.supportsFast ? sel.fast : null,
  }));
});

$('site-ball').addEventListener('change', (event) => {
  if (!activeSite) return;
  const on = event.target.checked;
  const patch = { floatingBallDisabledSites: toggleListed(settings.floatingBallDisabledSites, activeSite.host, !on) };
  if (on && settings.floatingBallEnabled === false) patch.floatingBallEnabled = true;
  updateSettings(patch);
});

$('site-toolbar').addEventListener('change', (event) => {
  if (!activeSite) return;
  const on = event.target.checked;
  const patch = { disabledSites: toggleListed(settings.disabledSites, activeSite.host, !on) };
  if (on && !settings.toolbarEnabled) patch.toolbarEnabled = true;
  updateSettings(patch);
});

$('site-auto').addEventListener('change', async (event) => {
  if (!activeSite) return;
  const checked = event.target.checked;
  const host = activeSite.host;
  await updateSettings({ autoTranslateSites: toggleListed(settings.autoTranslateSites, host, checked) });
  if (checked && activeSite?.host === host && !pageState?.active) $('toggle-page').click();
});

chrome.tabs.onActivated.addListener((info) => {
  if (myWindowId === undefined || info.windowId === myWindowId) refreshActiveTab();
});
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (myWindowId !== undefined && tab.windowId !== myWindowId) return;
  if (!tab.active) return;
  if (changeInfo.url || changeInfo.status === 'complete' || changeInfo.status === 'loading') {
    refreshActiveTab({ resetState: changeInfo.status === 'loading' });
  }
});
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'pageStateChanged') return;
  if (sender.tab?.id !== undefined && sender.tab.id === activeTab?.id) {
    pageState = message.state ?? null;
    pageError = '';
    renderPageControls();
  }
});

// 显示实际的整页翻译快捷键（用户可能在 chrome://extensions/shortcuts 里改过或删掉了）
chrome.commands.getAll().then((commands) => {
  const shortcut = commands.find((c) => c.name === 'toggle-page-translation')?.shortcut ?? '';
  $('toggle-key').textContent = shortcut;
  $('toggle-key').hidden = !shortcut;
});

renderSettings();
setTask('translate');
updateCount();
refreshActiveTab();
renderHistory(await loadHistory());
$('input').focus();
const { pendingInput } = await chrome.storage.session.get('pendingInput');
takePending(pendingInput);

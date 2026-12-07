import { PROVIDERS, providerById, resolveModel } from '../lib/providers.js';
import { LANGUAGES } from '../lib/languages.js';
import { TASKS } from '../lib/prompts.js';
import { isConfigured, loadSettings, onSettingsChanged, saveSettings } from '../lib/settings.js';
import { runTask } from '../lib/tasks.js';

const $ = (id) => document.getElementById(id);
const icon = (name, size = 16) => globalThis.OmniIcons.create(name, size);
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon));

const HISTORY_KEY = 'history';
const HISTORY_LIMIT = 30;
// 网页上选了文字再点「在侧边栏中打开」：超过这个时间的就不自动处理了（可能是很久以前留下的）
const PENDING_MAX_AGE = 60_000;

let settings = await loadSettings();
let task = 'translate';
let controller = null;
let output = '';
let format = 'text';

for (const [id, info] of Object.entries(TASKS)) {
  $('tasks').append(Object.assign(document.createElement('button'), {
    textContent: info.label,
    onclick: () => setTask(id),
  }));
  $('tasks').lastChild.dataset.task = id;
  $('tasks').lastChild.setAttribute('role', 'tab');
}
for (const lang of LANGUAGES) $('target-lang').append(new Option(lang.label, lang.code));

function renderSettings() {
  $('provider').replaceChildren(...PROVIDERS.map((p) => new Option(`${p.name}${isConfigured(settings, p.id) ? '' : '（未配置）'}`, p.id)));
  $('provider').value = settings.activeProvider;
  const def = providerById(settings.activeProvider);
  $('provider').title = `${def.name} · ${resolveModel(def, settings.providers[def.id])}`;
  $('target-lang').value = settings.targetLang;
  const configured = isConfigured(settings, def.id);
  $('no-key').hidden = configured;
  $('no-key-text').textContent = `还没有填写 ${def.name} 的 API Key`;
}

function setTask(id) {
  task = id;
  for (const button of $('tasks').children) {
    button.classList.toggle('active', button.dataset.task === id);
    button.setAttribute('aria-selected', button.dataset.task === id);
  }
  $('lang-wrap').hidden = !TASKS[id].usesLanguage;
  renderRunButton();
}

function renderRunButton() {
  $('run-label').textContent = controller ? '停止' : TASKS[task].label;
  $('run').classList.toggle('primary', !controller);
}

function updateCount() {
  const length = $('input').value.length;
  $('count').textContent = length ? `${length} 字` : '';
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

  const runningTask = task;
  // 被新的任务顶掉之后，这次的结果和报错都不再显示
  const isCurrent = () => controller === current;
  try {
    const result = await runTask({ task: runningTask, text, targetLang: settings.targetLang }, {
      signal: current.signal,
      onMeta: (meta) => {
        if (!isCurrent()) return;
        format = meta.format;
        $('meta').textContent = `${meta.providerName} · ${meta.model}`;
        $('meta').title = $('meta').textContent;
      },
      onText: (partial) => {
        if (isCurrent()) renderSoon(partial);
      },
    });
    if (isCurrent()) {
      cancelAnimationFrame(frame);
      renderOutput(result.text);
    }
    saveHistory({ task: runningTask, input: text, output: result.text, format, at: Date.now() });
  } catch (error) {
    if (!isCurrent()) return;
    if (error.code === 'ABORT') renderOutput(output);
    else renderError(error.message);
  } finally {
    if (isCurrent()) {
      controller = null;
      renderRunButton();
    }
  }
}

// 停掉正在进行的任务，不等它收尾
function cancelRun() {
  controller?.abort();
  controller = null;
  renderRunButton();
}

// ---------- 历史记录 ----------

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
  $('history').hidden = !list.length;
  $('history-list').replaceChildren(...list.map((entry) => {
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
    });
    li.append(button);
    return li;
  }));
}

// ---------- 从网页传过来的文字 ----------

// 启动时读一次、之后监听变化，同一条可能两边都收到，按时间戳只处理一次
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
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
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
$('provider').addEventListener('change', (event) => saveSettings({ activeProvider: event.target.value }));
$('target-lang').addEventListener('change', (event) => saveSettings({ targetLang: event.target.value }));
for (const id of ['open-options', 'setup']) $(id).addEventListener('click', () => chrome.runtime.openOptionsPage());

renderSettings();
setTask('translate');
updateCount();
renderHistory(await loadHistory());
$('input').focus();
const { pendingInput } = await chrome.storage.session.get('pendingInput');
takePending(pendingInput);

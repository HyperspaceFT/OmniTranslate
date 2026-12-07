import { PROVIDERS, providerById, resolveModel } from '../lib/providers.js';
import { LANGUAGES } from '../lib/languages.js';
import { isConfigured, loadSettings, saveSettings } from '../lib/settings.js';
import { queryTab, sendToTab } from '../lib/tabs.js';

const $ = (id) => document.getElementById(id);
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(globalThis.OmniIcons.create(el.dataset.icon, 16));

let settings = await loadSettings();
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

// 只有普通网页和本地文件能注入内容脚本。hostname 和内容脚本里的 location.hostname 对应（本地文件是空字符串）
const site = (() => {
  try {
    const url = new URL(tab?.url ?? '');
    return ['http:', 'https:', 'file:'].includes(url.protocol) ? { host: url.hostname, label: url.hostname || '本地文件' } : null;
  } catch {
    return null;
  }
})();
let pageState = site && tab?.id !== undefined ? await queryTab(tab.id, { type: 'getPageState' }) : null;
let pageError = '';

for (const lang of LANGUAGES) $('target-lang').append(new Option(lang.label, lang.code));

function render() {
  const active = providerById(settings.activeProvider);
  const configured = isConfigured(settings, active.id);
  $('no-key').hidden = configured;
  $('no-key-text').textContent = `还没有填写 ${active.name} 的 API Key`;

  const providerSelect = $('provider');
  providerSelect.replaceChildren(...PROVIDERS.map((p) => new Option(`${p.name}${isConfigured(settings, p.id) ? '' : '（未配置）'}`, p.id)));
  providerSelect.value = active.id;
  $('model').textContent = resolveModel(active, settings.providers[active.id]);
  $('model').title = $('model').textContent;
  $('target-lang').value = settings.targetLang;

  for (const button of $('page-mode').children) button.classList.toggle('active', button.dataset.mode === settings.pageMode);

  const toggle = $('toggle-page');
  toggle.disabled = !site;
  toggle.classList.toggle('active', Boolean(pageState?.active));
  $('toggle-label').textContent = !site ? '这个页面不能翻译' : pageState?.active ? '显示原文' : '翻译此页面';

  const status = $('page-status');
  status.classList.toggle('error', Boolean(pageError || pageState?.error));
  status.textContent = pageError || pageState?.error
    || (pageState?.active ? `已翻译 ${pageState.done}/${pageState.total} 段${pageState.failed ? `，${pageState.failed} 段失败` : ''}` : '');
  status.hidden = !status.textContent;

  for (const row of document.querySelectorAll('.site-row')) row.hidden = !site;
  if (site) {
    $('site-name').textContent = site.label;
    $('site-toolbar').checked = !settings.disabledSites.includes(site.host);
    $('site-auto').checked = settings.autoTranslateSites.includes(site.host);
  }
}

async function update(patch) {
  settings = await saveSettings(patch);
  render();
}

function toggleListed(list, value, on) {
  const rest = list.filter((item) => item !== value);
  return on ? [...rest, value] : rest;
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
$('provider').addEventListener('change', (event) => update({ activeProvider: event.target.value }));

$('site-toolbar').addEventListener('change', (event) => {
  update({ disabledSites: toggleListed(settings.disabledSites, site.host, !event.target.checked) });
});

$('site-auto').addEventListener('change', async (event) => {
  await update({ autoTranslateSites: toggleListed(settings.autoTranslateSites, site.host, event.target.checked) });
  if (event.target.checked && !pageState?.active) $('toggle-page').click();
});

$('open-sidepanel').addEventListener('click', () => {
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

render();

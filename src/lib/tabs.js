// 内容脚本：标签页在扩展安装 / 更新之前就打开了的话里面没有，用到时再注入。顺序和 manifest 里一致
const CONTENT_JS = ['src/shared/markdown.js', 'src/shared/icons.js', 'src/content/core.js', 'src/content/selection.js', 'src/content/page.js', 'src/content/dock.js'];
const CONTENT_CSS = ['src/content/page.css'];

// 给标签页里的内容脚本发消息；没有内容脚本就先注入再发。失败时返回 { error }
export async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    try {
      // 发不通说明页面里没有能用的内容脚本；扩展重新加载过的话旧的还在，先让它清理掉自己
      await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__omniTranslate?.dispose?.() });
      await chrome.scripting.insertCSS({ target: { tabId }, files: CONTENT_CSS });
      await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_JS });
    } catch {
      return { error: '这个页面不能使用（浏览器内置页面、扩展商店等）' };
    }
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch {
      return { error: '页面还没准备好，请刷新后重试' };
    }
  }
}

// 只读状态时不注入：没有内容脚本就当作没在翻译
export async function queryTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    return null;
  }
}

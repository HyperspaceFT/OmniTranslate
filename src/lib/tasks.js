import { loadSettings, resolveTaskSelection } from './settings.js';
import { TASKS, buildPrompt, isWordLike, parseSegments, stripThinking } from './prompts.js';
import { LlmError, streamChat } from './llm.js';

// 执行一次任务（后台给内容脚本用，侧边栏直接调用）。
// request: { task, text?, segments?, title?, targetLang?, providerId?, model?, reasoning?, fast? }
// onMeta 在发请求前调用一次，onText 收到的是去掉思考过程后、到目前为止的完整结果
export async function runTask(request, { signal, onMeta, onText, onActivity } = {}) {
  const settings = await loadSettings();
  const selection = resolveTaskSelection(settings, request.task, request);
  const { def, cfg } = selection;

  let task = request.task;
  if (task === 'translate' && isWordLike(request.text)) task = 'dictionary';
  if (task !== 'page' && task !== 'dictionary' && !TASKS[task]) throw new LlmError(`未知任务：${task}`, 'CONFIG');
  if (task === 'page' ? !request.segments?.length : !request.text?.trim()) throw new LlmError('没有需要处理的文字', 'EMPTY');

  const targetLang = request.targetLang || settings.targetLang;
  const prompt = buildPrompt(task, {
    text: request.text,
    segments: request.segments,
    title: request.title,
    targetLang,
    altLang: settings.altLang,
    style: settings.translateStyle,
  });

  onMeta?.({
    task,
    format: prompt.format,
    providerId: selection.providerId,
    providerName: selection.providerName,
    model: selection.displayModel,
    selectedModel: selection.model,
    reasoning: selection.reasoning,
    fast: selection.fast,
    supportsFast: selection.supportsFast,
    supportsReasoning: selection.supportsReasoning,
    targetLang,
  });

  const raw = await streamChat(def, cfg, prompt, {
    signal,
    onActivity,
    onText: onText && ((text) => onText(stripThinking(text, true))),
  });
  const text = stripThinking(raw).trim();
  if (!text) throw new LlmError(`${def.name} 返回了空结果`, 'EMPTY');
  if (task === 'page') return { text, segments: parseSegments(text, request.segments.length) };
  return { text };
}

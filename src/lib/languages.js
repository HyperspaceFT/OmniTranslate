// 目标语言。english 用在提示词里（模型对英文语言名最稳定），label 显示在界面上
export const LANGUAGES = [
  { code: 'zh-CN', label: '简体中文', english: 'Simplified Chinese' },
  { code: 'zh-TW', label: '繁体中文', english: 'Traditional Chinese' },
  { code: 'en', label: '英语', english: 'English' },
  { code: 'ja', label: '日语', english: 'Japanese' },
  { code: 'ko', label: '韩语', english: 'Korean' },
  { code: 'fr', label: '法语', english: 'French' },
  { code: 'de', label: '德语', english: 'German' },
  { code: 'es', label: '西班牙语', english: 'Spanish' },
  { code: 'pt', label: '葡萄牙语', english: 'Portuguese' },
  { code: 'it', label: '意大利语', english: 'Italian' },
  { code: 'ru', label: '俄语', english: 'Russian' },
  { code: 'uk', label: '乌克兰语', english: 'Ukrainian' },
  { code: 'ar', label: '阿拉伯语', english: 'Arabic' },
  { code: 'hi', label: '印地语', english: 'Hindi' },
  { code: 'th', label: '泰语', english: 'Thai' },
  { code: 'vi', label: '越南语', english: 'Vietnamese' },
  { code: 'id', label: '印尼语', english: 'Indonesian' },
  { code: 'ms', label: '马来语', english: 'Malay' },
  { code: 'tr', label: '土耳其语', english: 'Turkish' },
  { code: 'nl', label: '荷兰语', english: 'Dutch' },
  { code: 'pl', label: '波兰语', english: 'Polish' },
];

export function languageByCode(code) {
  return LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0];
}

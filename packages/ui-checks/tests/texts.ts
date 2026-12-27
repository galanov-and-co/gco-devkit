/** What the sample pages say in each language: `{title}` becomes the text of the page's language. */
const TEXTS: Record<string, Record<string, string>> = {
  en: {
    title: 'Settings',
    sentence: 'Some text about your account.',
    save: 'Save limit',
    name: 'Sign in',
    longWord: 'Saved',
    back: 'Previous',
  },
  'en-XA': {
    title: '[Šéţţîñĝš one]',
    sentence: '[Šöɱé ţéẋţ åƀöûţ ýöûŕ åççöûñţ. one two]',
    save: '[Šåṽé ļîɱîţ one]',
    name: '[Šîĝñ îñ one]',
    longWord: '[Šåṽéð one]',
    back: '[Þŕéṽîöûš one]',
  },
  de: {
    title: 'Einstellungen',
    sentence: 'Einige Angaben zu Ihrem Konto.',
    save: 'Limit speichern',
    name: 'Anmelden',
    longWord: 'Nutzungsbedingungen',
    back: 'Zurück',
  },
  th: {
    title: 'การตั้งค่า',
    sentence: 'ข้อความเกี่ยวกับบัญชีของคุณ',
    save: 'บันทึกขีดจำกัด',
    name: 'ชื่อผู้ใช้ที่นี่',
    longWord: 'บันทึกแล้ว',
    back: 'ก่อนหน้า',
  },
  ja: {
    title: '設定',
    sentence: 'アカウントについてのテキストです。',
    save: '上限を保存',
    name: 'サインイン',
    longWord: '保存しました',
    back: '前へ',
  },
  'ar-XB': {
    title: '\u200f\u202eSettings\u202c',
    sentence: '\u200f\u202eSome text about your account.\u202c',
    save: '\u200f\u202eSave limit\u202c',
    name: '\u200f\u202eSign in\u202c',
    longWord: '\u200f\u202eSaved\u202c',
    back: '\u200f\u202ePrevious\u202c',
  },
  ta: {
    title: 'அமைப்புகள்',
    sentence: 'உங்கள் கணக்கைப் பற்றிய உரை.',
    save: 'வரம்பைச் சேமியுங்கள்',
    name: 'உள்நுழையுங்கள்',
    longWord: 'நிறுத்திவைக்கப்பட்டிருந்தால்',
    back: 'முந்தையது',
  },
  my: {
    title: 'ဆက်တင်များ',
    sentence: 'သင့်အကောင့်အကြောင်း စာသား။',
    save: 'ကန့်သတ်ချက် သိမ်းမည်',
    name: 'အကောင့်ဝင်ရန်',
    longWord: 'ဝန်ဆောင်မှုစည်းမျဉ်းများကို',
    back: 'ရှေ့သို့',
  },
};

const BASE = `*{box-sizing:border-box} body{margin:0;font:16px/1.5 system-ui;color:#111;background:#fff} main{padding-inline:16px;max-inline-size:60rem}
button{font:inherit;min-block-size:44px;min-inline-size:44px;padding-inline:16px} p,h1,button{overflow-wrap:anywhere}
@media (prefers-color-scheme:dark){body{color:#eee;background:#111}}`;

export interface SamplePage {
  css?: string;
  head?: string;
  main?: string;
  /** After `</main>`. */
  after?: string;
}

/** A whole page with a title, a sentence and a button, plus what `page` adds. */
export function sampleHtml(
  { css = '', head = '', main = '', after = '' }: SamplePage,
  language: string,
): string {
  const direction = language.startsWith('ar') ? 'rtl' : 'ltr';
  const html = `<!doctype html><html lang="${language}" dir="${direction}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Sample</title><link rel="icon" href="data:,"><style>${BASE} ${css}</style>${head}</head>
<body><main><h1>{title}</h1><p>{sentence}</p><button type="button">{save}</button>${main}</main>${after}</body></html>`;
  return html.replaceAll(
    /\{(title|sentence|save|name|back|longWord)\}/g,
    (_, key: string) => TEXTS[language]![key]!,
  );
}

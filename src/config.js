// Настройки из переменных окружения (.env). Всё, что меняется часто, живёт в панели (таблица settings).
const fs = require('fs');
const path = require('path');

function loadDotEnv() {
  const file = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadDotEnv();

const env = (k, d = '') => (process.env[k] || d).trim();

function greenHost(u, id) {
  // у каждого инстанса свой сервер: 7201… → https://7201.api.green-api.com
  const own = /^\d{4}/.test(id || '') ? `https://${id.slice(0, 4)}.api.green-api.com` : 'https://api.green-api.com';
  u = (u || '').replace(/\/$/, '');
  return !u || u === 'https://api.green-api.com' ? own : u;
}
module.exports = {
  port: Number(env('PORT', '3000')),
  dataDir: env('DATA_DIR', path.join(__dirname, '..', 'data')),
  adminPassword: env('ADMIN_PASSWORD', ''),
  sessionSecret: env('SESSION_SECRET', 'change-me-' + require('os').hostname()),
  timezone: env('TZ_NAME', 'Asia/Almaty'),

  // WhatsApp Cloud API (официальный API Meta)
  wa: {
    provider: (env('WA_PROVIDER') || (env('GREEN_ID_INSTANCE') ? 'greenapi' : env('WAZZUP_API_KEY') ? 'wazzup' : env('D360_API_KEY') ? '360dialog' : 'meta')).toLowerCase(), // greenapi | wazzup | 360dialog | meta
    greenId: env('GREEN_ID_INSTANCE'),
    greenToken: env('GREEN_API_TOKEN'),
    greenUrl: greenHost(env('GREEN_API_URL'), env('GREEN_ID_INSTANCE')),
    wazzupKey: env('WAZZUP_API_KEY'),
    wazzupChannelId: env('WAZZUP_CHANNEL_ID'),
    wazzupBase: env('WAZZUP_API_BASE', 'https://api.wazzup24.com'),
    d360Key: env('D360_API_KEY'),
    d360Base: env('D360_API_BASE', 'https://waba-v2.360dialog.io'),
    webhookSecret: env('WEBHOOK_SECRET') || ((env('WAZZUP_API_KEY') || env('D360_API_KEY')) ? require('crypto').createHash('sha256').update('wh:' + (env('WAZZUP_API_KEY') || env('D360_API_KEY'))).digest('hex').slice(0, 40) : ''),
    publicUrl: env('PUBLIC_URL').replace(/\/$/, ''),
    token: env('WA_TOKEN'),
    phoneNumberId: env('WA_PHONE_NUMBER_ID'),
    verifyToken: env('WA_VERIFY_TOKEN', 'elevision-verify'),
    appSecret: env('WA_APP_SECRET'),
    apiVersion: env('WA_API_VERSION', 'v23.0'),
    apiBase: env('WA_API_BASE', 'https://graph.facebook.com'),
    businessAccountId: env('WA_BUSINESS_ACCOUNT_ID'),
  },

  // Мозг бота — Claude API
  anthropic: {
    apiKey: env('ANTHROPIC_API_KEY'),
    model: env('ANTHROPIC_MODEL', 'claude-sonnet-5-5'),
    baseUrl: env('ANTHROPIC_API_URL', 'https://api.anthropic.com'),
  },

  // Временная замена мозга: OpenAI API. Если задан OPENAI_API_KEY (и не выбран BRAIN_PROVIDER=anthropic), бот думает через OpenAI.
  openai: {
    apiKey: env('OPENAI_API_KEY'),
    model: env('OPENAI_MODEL', 'gpt-5.6-sol'),
    baseUrl: env('OPENAI_API_URL', 'https://api.openai.com'),
    effort: env('OPENAI_REASONING_EFFORT', 'low'),
  },
  brainProvider: (env('BRAIN_PROVIDER') || (env('OPENAI_API_KEY') ? 'openai' : 'anthropic')).toLowerCase(),

  // Куда отдавать назначенные встречи
  telegram: { token: env('TELEGRAM_BOT_TOKEN'), chatId: env('TELEGRAM_CHAT_ID') },
  crmWebhookUrl: env('CRM_WEBHOOK_URL'),
};

module.exports.is360 = () => module.exports.wa.provider === '360dialog';
module.exports.isWazzup = () => module.exports.wa.provider === 'wazzup';
module.exports.isGreen = () => module.exports.wa.provider === 'greenapi';
module.exports.sandbox = () => module.exports.isGreen() ? !(module.exports.wa.greenId && module.exports.wa.greenToken) : module.exports.isWazzup() ? !module.exports.wa.wazzupKey : module.exports.is360() ? !module.exports.wa.d360Key : (!module.exports.wa.token || !module.exports.wa.phoneNumberId);
module.exports.useOpenAI = () => module.exports.brainProvider === 'openai' && !!module.exports.openai.apiKey;
module.exports.mockBrain = () => !module.exports.useOpenAI() && !module.exports.anthropic.apiKey;
module.exports.brainName = () => module.exports.useOpenAI() ? `OpenAI (${module.exports.openai.model})` : `Claude (${module.exports.anthropic.model})`;

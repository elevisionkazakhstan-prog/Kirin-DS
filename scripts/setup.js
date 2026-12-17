// Первичная настройка: задаёт вопросы и создаёт файл .env. Запуск: npm run setup
const fs = require('fs'), path = require('path'), crypto = require('crypto'), readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const lines = rl[Symbol.asyncIterator]();
const ask = async (q, def = '') => { process.stdout.write(def ? `${q} [${def}]: ` : `${q}: `); const { value, done } = await lines.next(); return (done ? '' : String(value).trim()) || def; };
(async () => {
  const file = path.join(__dirname, '..', '.env');
  const old = fs.existsSync(file) ? Object.fromEntries(fs.readFileSync(file, 'utf8').split(/\r?\n/).map(l => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2]])) : {};
  console.log('\nНастройка Elevision Sales System. Enter — оставить значение в скобках или пропустить.\n');
  console.log('1) GREEN-API: откройте console.green-api.com → ваш инстанс. Скопируйте три значения.');
  const id = await ask('   idInstance', old.GREEN_ID_INSTANCE);
  const token = await ask('   apiTokenInstance', old.GREEN_API_TOKEN);
  const url = await ask('   apiUrl (из консоли GREEN-API)', old.GREEN_API_URL || (/^\d{4}/.test(id) ? `https://${id.slice(0, 4)}.api.green-api.com` : 'https://api.green-api.com'));
  console.log('\n2) OpenAI (ChatGPT API): platform.openai.com → API keys → Create new secret key. На счету должен быть баланс.');
  const openai = await ask('   Ключ OpenAI (sk-…)', old.OPENAI_API_KEY);
  const claude = old.ANTHROPIC_API_KEY || '';
  console.log('\n3) Пароль для входа в панель управления (придумайте).');
  const pass = await ask('   Пароль', old.ADMIN_PASSWORD);
  console.log('\n4) Поиск клиентов на картах (можно пропустить и добавить позже в панели: Настройки → Поиск клиентов).');
  console.log('   2GIS: dev.2gis.com → «Получить ключ». Google: console.cloud.google.com → Places API.');
  const gis = await ask('   Ключ 2GIS', old.TWOGIS_API_KEY);
  const gpl = await ask('   Ключ Google Places', old.GOOGLE_PLACES_API_KEY);
  console.log('\n5) Telegram-уведомления о встречах (можно пропустить — просто Enter).');
  const tg = await ask('   Токен Telegram-бота', old.TELEGRAM_BOT_TOKEN);
  const chat = tg ? await ask('   Chat id группы или ваш', old.TELEGRAM_CHAT_ID) : '';
  rl.close();
  const env = { ...old, PORT: old.PORT || '3000', GREEN_ID_INSTANCE: id, GREEN_API_TOKEN: token, GREEN_API_URL: url, OPENAI_API_KEY: openai, OPENAI_MODEL: old.OPENAI_MODEL || 'gpt-5.6-sol', ANTHROPIC_API_KEY: claude, ANTHROPIC_MODEL: old.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    ADMIN_PASSWORD: pass, SESSION_SECRET: old.SESSION_SECRET || crypto.randomBytes(24).toString('hex'), TELEGRAM_BOT_TOKEN: tg, TELEGRAM_CHAT_ID: chat, TWOGIS_API_KEY: gis, GOOGLE_PLACES_API_KEY: gpl };
  fs.writeFileSync(file, Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  console.log('\n✓ Настройки сохранены в файле .env');
  const miss = [!id && 'idInstance', !token && 'apiTokenInstance', !openai && !claude && 'ключ OpenAI', !pass && 'пароль'].filter(Boolean);
  if (miss.length) console.log('  Не заполнено: ' + miss.join(', ') + '. Бот запустится в тестовом режиме. Чтобы дозаполнить: npm run setup');
})();

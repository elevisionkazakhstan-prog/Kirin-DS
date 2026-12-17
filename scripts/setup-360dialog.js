// Привязывает бота к номеру в 360dialog: npm run connect
// Нужны в .env: D360_API_KEY и PUBLIC_URL (адрес бота с HTTPS, без порта и подчёркиваний в домене)
const config = require('../src/config');
(async () => {
  if (!config.wa.d360Key) throw new Error('В .env нет D360_API_KEY');
  if (!/^https:\/\/[^_:/]+(\/|$)/.test(config.wa.publicUrl + '/')) throw new Error('PUBLIC_URL должен быть вида https://bot.example.kz (HTTPS, без порта и подчёркиваний)');
  const h = { 'D360-API-KEY': config.wa.d360Key, 'Content-Type': 'application/json' };
  const url = config.wa.publicUrl + '/webhook';
  const r = await fetch(config.wa.d360Base + '/v1/configs/webhook', { method: 'POST', headers: h, body: JSON.stringify({ url, headers: { Authorization: 'Bearer ' + config.wa.webhookSecret } }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`360dialog ответил ${r.status}: ${JSON.stringify(j)}`);
  const g = await (await fetch(config.wa.d360Base + '/v1/configs/webhook', { headers: h })).json().catch(() => ({}));
  console.log('✓ Вебхук установлен:', g.url || url);
  console.log('Теперь запустите бота (npm start) и напишите на номер с другого телефона.');
})().catch(e => { console.error('✗ ' + e.message); process.exit(1); });

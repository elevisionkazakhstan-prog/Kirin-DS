// Привязывает бота к WhatsApp-провайдеру: npm run connect
const config = require('../src/config');
(async () => {
  if (!/^https:\/\/[^_:/]+(\/|$)/.test(config.wa.publicUrl + '/')) throw new Error('В .env нужен PUBLIC_URL вида https://bot.example.kz (HTTPS, без порта)');
  if (config.isWazzup()) {
    if (!config.wa.wazzupKey) throw new Error('В .env нет WAZZUP_API_KEY');
    const wz = require('../src/wazzup');
    const ch = await wz.channel();
    console.log(`✓ Канал: ${ch.transport === 'wapi' ? 'WhatsApp Business API' : ch.transport}, номер ${ch.plainId}, состояние ${ch.state}`);
    if (ch.transport !== 'wapi') console.log('  ВНИМАНИЕ: это не канал WhatsApp Business API. Бот сможет отвечать на входящие, но писать первым по базе не будет.');
    const w = await wz.setWebhook();
    console.log('✓ Вебхук установлен. Бот должен быть запущен и доступен по PUBLIC_URL в момент этой команды.');
    if (w.webhooksUri && !w.webhooksUri.startsWith(config.wa.publicUrl)) console.log('  Wazzup сообщает другой адрес: ' + w.webhooksUri);
  } else if (config.is360()) { require('./setup-360dialog'); return; }
  else throw new Error('Команда нужна только для Wazzup и 360dialog. Для Meta вебхук задаётся в кабинете разработчика (README).');
})().catch(e => { console.error('✗ ' + e.message); process.exit(1); });

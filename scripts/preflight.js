// Проверка боевых подключений перед запуском: npm run check
// Дополнительно: npm run check -- 77011234567  — отправит на этот номер тестовый шаблон cold_1
const config = require('../src/config');
const defaults = require('../src/knowledge');
const line = (ok, text) => console.log((ok ? '✓ ' : '✗ ') + text);
let bad = 0; const fail = t => { bad++; line(false, t); };

(async () => {
  // 1. Claude: один настоящий ответ бота
  if (config.mockBrain()) fail('не задан ключ OPENAI_API_KEY (или ANTHROPIC_API_KEY)');
  else try {
    const { db } = require('../src/db');
    const brain = require('../src/brain');
    const c = { id: -1, phone: '77000000000', name: 'Айдар', company: 'Тест Авто', stage: 'replied', fields: '{}' };
    db.prepare(`INSERT OR REPLACE INTO contacts(id, phone, name, company, stage) VALUES(-1,'70000000000','Айдар','Тест Авто','replied')`).run();
    db.prepare(`INSERT INTO messages(contact_id, direction, author, text) VALUES(-1,'in','client','Здравствуйте, а сколько стоит реклама у вас?')`).run();
    const out = await brain.think({ contact: c, slots: require('../src/slots').freeSlots(4), scenarioKey: 'sales' });
    db.prepare('DELETE FROM contacts WHERE id = -1').run();
    line(true, `${config.brainName()} отвечает. Пример ответа на «сколько стоит?»:`);
    for (const m of out.messages) console.log('    > ' + m);
  } catch (e) { fail('ИИ: ' + e.message); }

  // 2. WhatsApp: номер, токен, шаблоны
  const waBase = config.is360() ? config.wa.d360Base : `${config.wa.apiBase}/${config.wa.apiVersion}`;
  const g = async p => { const r = await fetch(`${waBase}/${p}`, { headers: require('../src/whatsapp').authHeaders() }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error?.message || j.meta?.developer_message || r.status); return j; };
  const checkTemplates = list => {
    for (const need of defaults.settings.templates) {
      const f = (list || []).find(x => x.name === need.name);
      if (!f) fail(`шаблон ${need.name}: не создан`);
      else if (String(f.status).toUpperCase() !== 'APPROVED') fail(`шаблон ${need.name}: статус ${f.status}`);
      else line(true, `шаблон ${need.name}: одобрен`);
    }
  };
  if (config.sandbox()) fail(config.isGreen() ? 'GREEN_ID_INSTANCE или GREEN_API_TOKEN не заданы (npm run setup)' : config.isWazzup() ? 'WAZZUP_API_KEY не задан' : config.is360() ? 'D360_API_KEY не задан' : 'WA_TOKEN или WA_PHONE_NUMBER_ID не заданы');
  else try {
    if (!config.adminPassword) fail('ADMIN_PASSWORD не задан: бот не запустится с подключённым WhatsApp');
    if (config.isGreen()) {
      const green = require('../src/greenapi');
      const st = await green.getState();
      if (st === 'authorized') line(true, 'GREEN-API: номер подключён (authorized)'); else fail(`GREEN-API: состояние ${st}. Отсканируйте QR-код в кабинете GREEN-API`);
      const set = await green.api('GET', 'getSettings');
      if (set?.wid) console.log('    номер: +' + String(set.wid).replace(/@.*/, ''));
      if (set?.webhookUrl) fail('GREEN-API: в кабинете задан Webhook URL — очистите его, иначе бот не получит сообщения (при запуске бот сделает это сам)');
      const to = process.argv[2];
      if (to) { const r = await green.sendText(to.replace(/\D/g, ''), 'Проверка связи: бот Elevision подключён'); line(true, `тестовое сообщение отправлено на ${to} (id ${r.id})`); }
      console.log(bad ? `\nНужно исправить: ${bad}` : '\nВсё готово к запуску'); process.exit(bad ? 1 : 0);
    }
    if (config.isWazzup()) {
      const wz = require('../src/wazzup');
      const ch = await wz.channel();
      if (ch.state === 'active') line(true, `Wazzup: канал ${ch.transport === 'wapi' ? 'WhatsApp Business API' : ch.transport}, номер ${ch.plainId}, активен`); else fail(`Wazzup: канал ${ch.plainId} в состоянии ${ch.state}`);
      if (ch.transport !== 'wapi') fail('канал не WhatsApp Business API: писать первым по базе бот не сможет');
      const w = await wz.api('GET', '/v3/webhooks');
      if (w.webhooksUri && w.webhooksUri.includes('/webhook/wazzup/')) line(true, 'Wazzup: вебхук установлен'); else fail('Wazzup: вебхук не установлен, выполните npm run connect');
      checkTemplates(await wz.templates(true));
    } else if (config.is360()) {
      const w = await g('v1/configs/webhook');
      if (w.url) line(true, `360dialog: ключ рабочий, вебхук ${w.url}`); else fail('360dialog: вебхук не установлен, выполните npm run connect');
      try { const t = await g('v1/configs/templates'); checkTemplates(t.waba_templates || t.data); } catch (e) { console.log('  (не удалось получить список шаблонов: ' + e.message + ')'); }
    } else {
      const n = await g(`${config.wa.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`);
      line(true, `WhatsApp: номер ${n.display_phone_number}, имя «${n.verified_name}», качество ${n.quality_rating || '—'}`);
      if (!config.wa.appSecret) fail('WA_APP_SECRET не задан: подпись вебхука не проверяется');
      if (config.wa.businessAccountId) checkTemplates((await g(`${config.wa.businessAccountId}/message_templates?fields=name,status,language&limit=200`)).data);
      else console.log('  (задайте WA_BUSINESS_ACCOUNT_ID, чтобы проверить статусы шаблонов)');
    }
    const to = process.argv[2];
    if (to) {
      const wa = require('../src/whatsapp'); const tpl = defaults.settings.templates[0];
      const r = await wa.sendTemplate(to.replace(/\D/g, ''), tpl, ['Тест', 'вашей компании']);
      line(true, `тестовый шаблон ${tpl.name} отправлен на ${to} (id ${r.id})`);
    }
  } catch (e) { fail('WhatsApp: ' + e.message); }

  console.log(bad ? `\nНужно исправить: ${bad}` : '\nВсё готово к запуску');
  process.exit(bad ? 1 : 0);
})();

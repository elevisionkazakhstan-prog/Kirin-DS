'use strict';
// Точка входа для Render: Mini App + Telegram-бот. Порт из PORT, база в DATA_DIR.
const { app } = require('./server');
const bot = require('./bot');

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`[tgapp] слушает :${port}`));
bot.start();

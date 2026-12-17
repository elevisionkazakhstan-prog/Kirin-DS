'use strict';
// Мультимодальный ввод: голос → текст, фото/скриншот → текст запроса (Google Gemini API).
const MODELS = String(process.env.GEMINI_VISION_MODELS || 'gemini-3.8-flash,gemini-3.5-flash,gemini-2.5-flash,gemini-flash-latest').split(',').map(s => s.trim()).filter(Boolean);

function key() { try { return require('./creds').get('gemini_key') || ''; } catch { return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || ''; } }
function configured() { return !!key(); }

async function ask(parts, timeout = 45000) {
  const k = key();
  if (!k) throw new Error('Распознавание речи и фото не настроено: добавьте GEMINI_API_KEY');
  let lastErr;
  for (const model of MODELS) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(k)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.1, maxOutputTokens: 3000 } }),
        signal: AbortSignal.timeout(timeout),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { lastErr = new Error((data.error && data.error.message) || `Gemini ${res.status}`); if (res.status === 400 || res.status === 403 || res.status === 404) continue; throw lastErr; }
      const text = ((data.candidates || [])[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
      if (text) return text;
      lastErr = new Error('Gemini вернул пустой ответ');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Gemini недоступен');
}

async function transcribe(buffer, mime = 'audio/ogg') {
  const prompt = 'Это голосовой запрос менеджера по продажам на русском, казахском или английском. Расшифруй речь дословно и верни ТОЛЬКО текст расшифровки, без кавычек и пояснений. Если это просьба найти контакты — сохрани её как есть.';
  return cleanText(await ask([{ text: prompt }, { inline_data: { mime_type: mime, data: buffer.toString('base64') } }]));
}

async function fromImage(buffer, mime = 'image/jpeg') {
  const prompt = 'На изображении может быть скриншот, фото визитки, списка компаний, вывески, страницы сайта или чата. Извлеки главный запрос пользователя: если просят найти контакты/компанию/человека/нишу — верни этот запрос одной строкой; если это список компаний — верни названия компаний по одному на строку; если это визитка — верни ФИО и компанию одной строкой. Верни ТОЛЬКО результат, без пояснений.';
  return cleanText(await ask([{ text: prompt }, { inline_data: { mime_type: mime, data: buffer.toString('base64') } }]));
}

function cleanText(t) {
  return String(t || '').replace(/^```[\s\S]*?\n/, '').replace(/```$/, '').replace(/^["«“]+|["»”]+$/g, '').trim().slice(0, 4000);
}

module.exports = { transcribe, fromImage, configured };

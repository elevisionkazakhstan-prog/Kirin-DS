'use strict';
// Публичные данные Instagram без API-ключа: профиль компании (email/телефон/имя) и подписчики.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function getJson(url, timeout = 12000) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'x-ig-app-id': '936619743392459', Accept: '*/*', 'Accept-Language': 'ru,en;q=0.8' },
      signal: AbortSignal.timeout(timeout), redirect: 'follow',
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text || text[0] !== '{') return null;
    return JSON.parse(text);
  } catch { return null; }
}

async function getProfile(username) {
  const h = String(username || '').replace(/^@/, '').replace(/[/?].*$/, '').trim();
  if (!h) return null;
  for (const host of ['www.instagram.com', 'i.instagram.com', 'instagram.com']) {
    const j = await getJson(`https://${host}/api/v1/users/web_profile_info/?username=${encodeURIComponent(h)}`);
    const u = j && j.data && j.data.user;
    if (u) return {
      username: u.username || h, full_name: u.full_name || '', bio: u.biography || '',
      email: (u.business_email || u.public_email || '').toLowerCase(),
      phone: u.business_phone_number || u.contact_phone_number || '',
      website: u.external_url || '', followers: u.edge_followed_by?.count || 0, id: u.id || u.pk || '',
    };
  }
  const htm = await getProfileHtml(h);
  return htm || null;
}


// Резерв, когда JSON-API сайта отвечает 404/401: читаем публичную HTML-страницу профиля.
function parseFollowers(s) {
  const m = String(s || '').replace(',', '.').match(/([\d.]+)\s*([KMB])?\s*(?:Followers|подписчик|подписчиков|подписчика)/i);
  if (!m) return 0;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
  return Math.round(parseFloat(m[1]) * mult);
}
function parseHtml(html, h) {
  if (!html || !/Instagram/.test(html)) return null;
  const og = (html.match(/<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']*)["']/i) || [])[1] || '';
  const titleM = (html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']/i) || [])[1] || '';
  const full = titleM.replace(/&#?\w+;/g, ' ').replace(/\s*\(@[^)]*\).*$/, '').replace(/\s*[•·].*$/, '').replace(/\s+/g, ' ').trim();
  const idM = (html.match(/"id"\s*:\s*"(\d{5,20})"/) || [])[1] || '';
  const bioM = (html.match(/"biography"\s*:\s*"((?:[^"\\]|\\.)*)"/) || [])[1] || '';
  const emailM = (html.match(/"business_email"\s*:\s*"([^"]*)"|"public_email"\s*:\s*"([^"]*)"/) || []);
  const phoneM = (html.match(/"business_phone_number"\s*:\s*"([^"]*)"/) || [])[1] || '';
  const followers = parseFollowers(og) || parseFollowers(bioM);
  if (!followers && !full && !idM) return null;
  return {
    username: h, full_name: full, bio: bioM.replace(/\\n/g, ' '),
    email: ((emailM[1] || emailM[2] || '') || '').toLowerCase(), phone: phoneM,
    website: '', followers, id: idM,
  };
}
async function getProfileHtml(h) {
  try {
    const res = await fetch('https://www.instagram.com/' + encodeURIComponent(h) + '/', {
      headers: {
        'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(15000), redirect: 'follow',
    });
    if (!res.ok) return null;
    return parseHtml(await res.text(), h);
  } catch { return null; }
}

// Подписчики аккаунта (первые N). Возвращает {username, full_name} — кандидаты в сотрудники.
async function followers(id, count = 30) {
  if (!id) return [];
  for (const host of ['i.instagram.com', 'www.instagram.com']) {
    const j = await getJson(`https://${host}/api/v1/friendships/${id}/followers/?count=${Math.min(count, 50)}`, 12000);
    if (j && Array.isArray(j.users)) return j.users.map(u => ({ username: u.username || '', full_name: u.full_name || '', is_private: !!u.is_private }));
  }
  return [];
}

module.exports = { getProfile, followers, parseHtml, parseFollowers };

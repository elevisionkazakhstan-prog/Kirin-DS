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
  return null;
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

module.exports = { getProfile, followers };

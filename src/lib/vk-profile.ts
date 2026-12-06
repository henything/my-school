export function vkProfileKey(input: string | null | undefined): string | null {
  if (!input?.trim()) return null;
  let text = input.trim().replace(/^@/, "");
  if (/^[1-9]\d{0,11}$/.test(text)) text = `id${text}`;
  if (!/^https?:\/\//i.test(text)) text = `https://${/^(www\.|m\.)?vk\.(com|ru)\//i.test(text) ? text : `vk.com/${text}`}`;
  let url: URL;
  try { url = new URL(text); } catch { throw new Error("Укажите ссылку на личный профиль VK."); }
  if (!/^https?:$/.test(url.protocol) || !/^(www\.|m\.)?vk\.(com|ru)$/.test(url.hostname) || url.username || url.password || url.port) throw new Error("Укажите ссылку на личный профиль VK.");
  const key = url.pathname.replace(/^\//, "").replace(/\/$/, "").toLowerCase();
  if (!/^[a-z0-9_.]{1,64}$/.test(key)) throw new Error("Укажите ссылку на один личный профиль VK.");
  return key;
}

export function vkProfileHref(input: string | null | undefined) {
  try { const key = vkProfileKey(input); return key ? `https://vk.com/${key}` : null; } catch { return null; }
}

export function contactMatchesProfile(profileUrl: string | null, contact: { sourceProfileKey: string | null } | null) {
  if (!contact) return false;
  try { return vkProfileKey(profileUrl) === contact.sourceProfileKey; } catch { return false; }
}

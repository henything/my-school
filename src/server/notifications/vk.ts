import { vkProfileKey } from "@/lib/vk-profile";
export class VkError extends Error {
  constructor(public code: number, public retryable: boolean) {
    super(code === 901 || code === 902 || code === 900
      ? "Родителю недоступны сообщения сообщества VK."
      : `Ошибка VK (${code}).`);
  }
}

export function vkConfiguration(schoolId: string) {
  const configured = Boolean(process.env.VK_ACCESS_TOKEN && /^\d+$/.test(process.env.VK_GROUP_ID ?? "") && process.env.VK_SCHOOL_ID === schoolId);
  return { configured, deliveryEnabled: configured && process.env.NOTIFICATIONS_DELIVERY_ENABLED === "true", groupId: process.env.VK_GROUP_ID ?? "" };
}

async function call<T>(schoolId: string, method: string, params: Record<string, string>): Promise<T> {
  if (!vkConfiguration(schoolId).configured) throw new Error("Подключение VK для этой школы не настроено.");
  let response: Response;
  try {
    response = await fetch(`https://api.vk.com/method/${method}`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...params, access_token: process.env.VK_ACCESS_TOKEN!, v: "5.199" }),
      signal: AbortSignal.timeout(8000), cache: "no-store"
    });
  } catch { throw new VkError(-1, true); }
  if (!response.ok) throw new VkError(response.status, response.status >= 500 || response.status === 429);
  let body: { response?: T; error?: { error_code: number } };
  try { body = await response.json(); } catch { throw new VkError(-2, true); }
  if (body.error) throw new VkError(body.error.error_code, [1, 6, 9, 10, 29].includes(body.error.error_code));
  if (body.response === undefined) throw new VkError(-2, true);
  return body.response;
}

export async function checkVkPermission(schoolId: string, userId: string) {
  const response = await call<{ is_allowed: number }>(schoolId, "messages.isMessagesFromGroupAllowed", {
    group_id: process.env.VK_GROUP_ID!, user_id: userId
  });
  return response.is_allowed === 1;
}

export async function resolveVkUser(schoolId: string, profileUrl: string) {
  const screenName = vkProfileKey(profileUrl);
  if (!screenName) throw new Error("В карточке родителя нет ссылки на VK.");
  const numeric = screenName.match(/^id([1-9]\d{0,11})$/);
  if (numeric) return numeric[1];
  const response = await call<{ type: string; object_id: number }>(schoolId, "utils.resolveScreenName", { screen_name: screenName });
  if (response.type !== "user" || !Number.isSafeInteger(response.object_id) || response.object_id <= 0) throw new Error("Ссылка не ведёт на личный профиль VK.");
  return String(response.object_id);
}

export async function sendVkReminder(schoolId: string, input: { userId: string; randomId: number; message: string; paymentUrl: string }) {
  if (!vkConfiguration(schoolId).deliveryEnabled) throw new Error("Отправка уведомлений выключена на сервере.");
  const response = await call<number>(schoolId, "messages.send", {
    user_id: input.userId, random_id: String(input.randomId), message: input.message,
    keyboard: JSON.stringify({ inline: true, buttons: [[{ action: { type: "open_link", link: input.paymentUrl, label: "Открыть счета" } }]] })
  });
  if (!Number.isInteger(response) || response <= 0) throw new VkError(-2, true);
  return String(response);
}

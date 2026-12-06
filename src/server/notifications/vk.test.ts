import { afterEach, describe, expect, it, vi } from "vitest";
import { checkVkPermission, sendVkReminder, vkConfiguration, VkError } from "./vk";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function configure() {
  vi.stubEnv("VK_SCHOOL_ID", "school"); vi.stubEnv("VK_GROUP_ID", "123"); vi.stubEnv("VK_ACCESS_TOKEN", "secret-test"); vi.stubEnv("NOTIFICATIONS_DELIVERY_ENABLED", "true");
}
describe("VK adapter", () => {
  it("fails closed for missing credentials, another school, and the delivery switch", async () => {
    configure(); vi.stubEnv("NOTIFICATIONS_DELIVERY_ENABLED", "false"); const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    expect(vkConfiguration("other").configured).toBe(false);
    await expect(sendVkReminder("school", { userId: "5", randomId: 1, message: "test", paymentUrl: "https://example.test/parent/payments" })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("passes a fixed provider id and open-link keyboard without putting the token in the URL", async () => {
    configure(); const fetch = vi.fn(async () => Response.json({ response: 123 })); vi.stubGlobal("fetch", fetch);
    await sendVkReminder("school", { userId: "5", randomId: 42, message: "test", paymentUrl: "https://example.test/parent/payments" });
    const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain("secret-test");
    const body = new URLSearchParams(String(options.body)); expect(body.get("random_id")).toBe("42");
    expect(JSON.parse(body.get("keyboard")!).buttons[0][0].action.link).toBe("https://example.test/parent/payments");
  });
  it("sanitizes provider errors and classifies privacy versus transient failure", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { error_code: 901, error_msg: "secret-test" } })));
    await expect(checkVkPermission("school", "5")).rejects.toMatchObject({ retryable: false, code: 901 });
    try { await checkVkPermission("school", "5"); } catch (e) { expect((e as Error).message).not.toContain("secret-test"); }
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("request secret-test"); }));
    await expect(checkVkPermission("school", "5")).rejects.toBeInstanceOf(VkError);
    await expect(checkVkPermission("school", "5")).rejects.toMatchObject({ retryable: true, code: -1 });
  });
});

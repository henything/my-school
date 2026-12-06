import { describe, expect, it } from "vitest";
import { contactMatchesProfile, vkProfileHref, vkProfileKey } from "./vk-profile";

describe("VK profile normalization", () => {
  it.each(["https://vk.ru/Galemanov", "http://m.vk.com/galemanov/?from=search", "vk.com/galemanov", "@galemanov", "galemanov"])("normalizes %s to the same source", value => {
    expect(vkProfileKey(value)).toBe("galemanov");
  });
  it("supports numeric profiles and empty sources", () => {
    expect(vkProfileKey("12345")).toBe("id12345");
    expect(vkProfileKey("https://vk.ru/id12345")).toBe("id12345");
    expect(vkProfileKey(" ")).toBeNull();
    expect(vkProfileHref("@name")).toBe("https://vk.com/name");
  });
  it.each(["https://evil.test/name", "https://vk.com.evil.test/name", "javascript:alert(1)", "https://name:password@vk.com/name", "https://vk.com/a/b", "https://vk.com:8080/name"])("rejects unsafe/non-profile input %s", value => {
    expect(() => vkProfileKey(value)).toThrow();
    expect(vkProfileHref(value)).toBeNull();
  });
  it("fails closed when the saved source no longer matches the binding", () => {
    expect(contactMatchesProfile("https://vk.ru/name", { sourceProfileKey: "name" })).toBe(true);
    expect(contactMatchesProfile("@other", { sourceProfileKey: "name" })).toBe(false);
    expect(contactMatchesProfile("@name", { sourceProfileKey: null })).toBe(false);
    expect(contactMatchesProfile(null, { sourceProfileKey: null })).toBe(true);
  });
});

// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutoVkSync } from "./auto-vk-sync";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
beforeEach(() => { vi.useFakeTimers(); refresh.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("automatic saved VK contact synchronization", () => {
  it("walks all stale pages without a click and restarts when a parent source changes", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body));
      return Response.json({ results: [], nextCursor: input.afterId ? null : "next-parent" });
    });
    vi.stubGlobal("fetch", fetch);
    const { rerender } = render(<AutoVkSync configured sourcesKey="existing-parent:@old" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      { action: "syncAll", onlyStale: true }, { action: "syncAll", onlyStale: true, afterId: "next-parent" }
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(<AutoVkSync configured sourcesKey="existing-parent:@old|new-parent:@new" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("retries a temporary failure after a minute and stops when the page unmounts", async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(Response.json({ results: [], nextCursor: null }));
    vi.stubGlobal("fetch", fetch);
    const { unmount } = render(<AutoVkSync configured sourcesKey="parent:@name" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole("status").textContent).toContain("Повторим проверку через минуту");
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(fetch).toHaveBeenCalledTimes(2); expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
    unmount(); await vi.advanceTimersByTimeAsync(60000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not contact VK before the school connection is configured", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    render(<AutoVkSync configured={false} sourcesKey="parent:@name" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60001); });
    expect(fetch).not.toHaveBeenCalled();
  });
});

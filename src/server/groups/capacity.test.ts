import { describe, expect, it } from "vitest";
import { countActiveChildren } from "./capacity";

describe("group capacity", () => {
  it("counts only active children for occupancy", () => {
    expect(
      countActiveChildren([
        { status: "ACTIVE" },
        { status: "PAUSED" },
        { status: "TRIAL" },
        { status: "ACTIVE" },
        { status: "ARCHIVED" }
      ])
    ).toBe(2);
  });

});

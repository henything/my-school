import { describe, expect, it } from "vitest";
import { serializeGroup } from "./group-service";
import { createGroupSchema, updateGroupSchema } from "./schemas";

const group = {
  id: "group-1",
  name: "Группа 81",
  address: null,
  status: "ACTIVE",
  capacityLimit: 15,
  comment: null,
  createdAt: new Date("2026-10-07T00:00:00.000Z"),
  branch: { id: "branch-1", name: "Филиал 81", address: "Адрес филиала" },
  mainCoach: {
    id: "coach-1",
    user: { id: "user-1", displayName: "Тренер", login: "coach", status: "ACTIVE" }
  },
  children: []
};

describe("group address", () => {
  it("returns the actual headcount without capacity or overflow even above the legacy limit", () => {
    const legacy = { ...group, capacityLimit: 1, children: Array.from({ length: 60 }, (_, i) => ({ id: String(i), status: "ACTIVE" })) };
    const result = serializeGroup(legacy);
    expect(result.activeChildrenCount).toBe(60);
    expect(result).not.toHaveProperty("capacityLimit"); expect(result).not.toHaveProperty("isOverCapacity");
  });
  it("ignores legacy limits in both create and update requests", () => {
    expect(createGroupSchema.parse({ name: "Группа", branchId: "00000000-0000-4000-8000-000000000001", mainCoachId: "00000000-0000-4000-8000-000000000002", capacityLimit: -1 })).not.toHaveProperty("capacityLimit");
    expect(updateGroupSchema.parse({ capacityLimit: 1 })).toEqual({});
  });
  it("uses the branch address until the group has its own", () => {
    expect(serializeGroup(group).address).toBe("Адрес филиала");
    expect(serializeGroup({ ...group, address: "Отдельный адрес" }).address).toBe("Отдельный адрес");
  });

  it("turns an empty address edit into a branch fallback", () => {
    expect(updateGroupSchema.parse({ address: "  Новый адрес  " }).address).toBe("Новый адрес");
    expect(updateGroupSchema.parse({ address: "  " }).address).toBeNull();
  });
});

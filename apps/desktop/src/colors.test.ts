import { describe, expect, it } from "vitest";
import { COLOR_TAGS, colorTagColor } from "./colors";

describe("颜色标签", () => {
  it("id 唯一且都能查到颜色", () => {
    const ids = COLOR_TAGS.map((tag) => tag.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const tag of COLOR_TAGS) {
      expect(colorTagColor(tag.id)).toBe(tag.color);
    }
  });

  it("空值或未知 id 返回 null", () => {
    expect(colorTagColor("")).toBeNull();
    expect(colorTagColor(null)).toBeNull();
    expect(colorTagColor(undefined)).toBeNull();
    expect(colorTagColor("nope")).toBeNull();
  });
});

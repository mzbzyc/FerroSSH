import { describe, expect, it } from "vitest";
import { fuzzyScore } from "./fuzzy";

describe("fuzzyScore", () => {
  it("空查询返回正分，未匹配返回 -1", () => {
    expect(fuzzyScore("", "anything")).toBe(1);
    expect(fuzzyScore("   ", "x")).toBe(1);
    expect(fuzzyScore("abcd", "abc")).toBe(-1);
    expect(fuzzyScore("zzz", "abc")).toBe(-1);
  });

  it("大小写不敏感且是子序列匹配", () => {
    expect(fuzzyScore("ABC", "abcdef")).toBeGreaterThan(0);
    expect(fuzzyScore("abc", "acb")).toBe(-1);
    expect(fuzzyScore("ab", "xxaxxbxx")).toBeGreaterThan(0);
  });

  it("连续匹配得分高于分散匹配", () => {
    expect(fuzzyScore("abc", "abcxxxx")).toBeGreaterThan(fuzzyScore("abc", "axbxcxx"));
  });

  it("词边界开头得分更高", () => {
    expect(fuzzyScore("web", "web-server")).toBeGreaterThan(fuzzyScore("web", "xxwebxx"));
  });
});

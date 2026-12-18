/** 会话颜色标签（colorTag）调色板 */
export interface ColorTagDef {
  id: string;
  label: string;
  color: string;
}

export const COLOR_TAGS: ColorTagDef[] = [
  { id: "red", label: "红", color: "#f87171" },
  { id: "orange", label: "橙", color: "#fb923c" },
  { id: "yellow", label: "黄", color: "#facc15" },
  { id: "green", label: "绿", color: "#34d399" },
  { id: "blue", label: "蓝", color: "#38bdf8" },
  { id: "purple", label: "紫", color: "#c084fc" },
  { id: "pink", label: "粉", color: "#f472b6" },
  { id: "gray", label: "灰", color: "#94a3b8" },
];

export function colorTagColor(id?: string | null): string | null {
  if (!id) return null;
  return COLOR_TAGS.find((tag) => tag.id === id)?.color ?? null;
}

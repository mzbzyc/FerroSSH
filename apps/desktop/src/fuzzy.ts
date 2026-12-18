/** 模糊匹配打分：query 为 text 的子序列时返回正分（越大越匹配），否则返回 -1 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const t = text.toLowerCase();
  let qi = 0;
  let score = 0;
  let streak = 0;
  let last = -2;
  for (let i = 0; i < t.length && qi < q.length; i += 1) {
    if (t[i] !== q[qi]) continue;
    streak = i === last + 1 ? streak + 1 : 0;
    score += 10 + streak * 5;
    if (i === 0 || /[\s:/\-_.@]/.test(t[i - 1])) score += 8;
    last = i;
    qi += 1;
  }
  if (qi !== q.length) return -1;
  return score - t.length * 0.1;
}

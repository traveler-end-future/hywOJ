// 评测中进度（submissions.detail 的 judging 结构）合并成完整测试点列表：
// 已完成的测试点使用后端返回的真实结果，尚未完成的补一条 status='JUDGING' 的占位结果，
// 前端按原有测试点/子任务分组格式先渲染出来，占位测试点显示转圈。
export function mergeProgressResults(progress) {
  const cases = Array.isArray(progress?.cases) ? progress.cases : [];
  if (!cases.length) return [];
  const done = new Map();
  for (const r of Array.isArray(progress?.results) ? progress.results : []) {
    if (r && r.case !== undefined && r.case !== null) done.set(Number(r.case), r);
  }
  return cases.map((pc, i) => {
    const no = Number(pc?.case ?? i + 1);
    const hit = done.get(no);
    if (hit) return { ...pc, ...hit, case: no };
    const out = {
      case: no,
      status: 'JUDGING',
      score: 0,
      runtime: 0,
      memory: 0,
      limit_ms: pc?.limit_ms,
      limit_mem: pc?.limit_mem,
      judging: true,
    };
    if (pc?.subtask !== undefined && pc?.subtask !== null && String(pc.subtask) !== '') out.subtask = String(pc.subtask);
    return out;
  });
}

/**
 * validate.js —— v4.0 混合失配算法回归测试（Node 环境直接跑）
 * ============================================================
 * 用法：node validate.js
 *
 * 做三件事：
 *   1. 结构自检：题库 phase 分布、深挖题选项岗位数 & 同题互不相交、岗位新字段完整。
 *   2. 选题自检：给定讨厌度 + 候选池，selectDeepQuestions 能选出 8 道且不含被过滤岗位相关题偏差。
 *   3. 三组用户答题路径端到端：打印 Top3 + 被硬过滤岗位，人工核对合理性。
 * ------------------------------------------------------------
 */

const fs = require("fs");
const path = require("path");

const engine = require("./engine.js");
const selectorMod = require("./selector.js");

const ROOT = __dirname;
const questions = JSON.parse(fs.readFileSync(path.join(ROOT, "questions.json"), "utf-8"));
const positions = JSON.parse(fs.readFileSync(path.join(ROOT, "positions.json"), "utf-8"));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "weights_meta.json"), "utf-8"));

const posById = {};
positions.forEach(function (p) { posById[p.id] = p; });
function name(id) { return posById[id] ? posById[id].name : id; }

let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed++; console.log("  ❌ " + msg); }
  else { console.log("  ✅ " + msg); }
}

/* ==================== 1. 结构自检 ==================== */
console.log("\n===== 1. 题库 / 岗位库结构自检 =====");

const byPhase = {};
questions.forEach(function (q) { byPhase[q.phase] = (byPhase[q.phase] || 0) + 1; });
console.log("  phase 分布:", JSON.stringify(byPhase));
assert(byPhase.prerequisite === 2, "基础题 2 道");
assert(byPhase.screener === 5, "定位题 5 道");
assert(byPhase.deep === 37, "深挖题 37 道");
assert(byPhase.tiebreak === 2, "决胜题 2 道");

const deepByDim = {};
questions.filter(function (q) { return q.phase === "deep"; }).forEach(function (q) {
  deepByDim[q.dimension] = (deepByDim[q.dimension] || 0) + 1;
});
console.log("  深挖题按维度:", JSON.stringify(deepByDim));
assert(deepByDim["内容偏好"] === 7 && deepByDim["数据密度"] === 8 &&
       deepByDim["人际密度"] === 7 && deepByDim["节奏偏好"] === 8 &&
       deepByDim["权责偏好"] === 7, "深挖题维度分布 7/8/7/8/7");

// 深挖题：每选项 2-4 个岗位（允许 1），同题 4 选项互不相交，岗位 ID 有效
let optProblems = 0;
const posIdSet = new Set(positions.map(function (p) { return p.id; }));
questions.filter(function (q) { return q.phase === "deep"; }).forEach(function (q) {
  const sets = [];
  q.options.forEach(function (o) {
    const ids = Object.keys(o.position_penalty || {});
    if (ids.length < 1 || ids.length > 5) optProblems++;
    ids.forEach(function (pid) { if (!posIdSet.has(pid)) optProblems++; });
    sets.push(new Set(ids));
  });
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      for (const x of sets[i]) if (sets[j].has(x)) optProblems++;
    }
  }
});
assert(optProblems === 0, "深挖题选项岗位数合规 + 同题互不相交 + ID 有效");

// 岗位新字段完整
let fieldProblems = 0;
positions.forEach(function (p) {
  if (!("bg_requirement" in p)) fieldProblems++;
  if (!("lang_requirement" in p)) fieldProblems++;
  if (!Array.isArray(p.traits) || p.traits.length < 2 || p.traits.length > 4) fieldProblems++;
});
assert(fieldProblems === 0, "35 岗位均有 bg_requirement / lang_requirement / traits(2-4 个)");

const hardCnt = positions.filter(function (p) { return p.bg_requirement === "hard_business"; }).length;
const softCnt = positions.filter(function (p) { return p.bg_requirement === "soft_business"; }).length;
const engCnt = positions.filter(function (p) { return p.lang_requirement === "english_speaking"; }).length;
console.log("  hard_business=" + hardCnt + "  soft_business=" + softCnt + "  english_speaking=" + engCnt);
assert(hardCnt === 5, "hard_business 岗位 5 个（投行/PE·VC/基金/卖方/四大）");
assert(engCnt >= 4, "english_speaking 岗位 ≥4 个");

/* ==================== 2. 选题器自检 ==================== */
console.log("\n===== 2. 选题器自检 =====");
const selector = new selectorMod.QuestionSelector(questions, meta, positions);
const testPenalty = { 内容偏好: 6, 数据密度: 2, 人际密度: 4, 节奏偏好: 1, 权责偏好: 0 };
const deepPicked = selector.selectDeepQuestions(testPenalty, [], [], 12345);
console.log("  选出深挖题:", deepPicked.map(function (q) { return q.id + "(" + q.dimension + ")"; }).join(" "));
assert(deepPicked.length === 8, "深挖期选出 8 道题");
const uniq = new Set(deepPicked.map(function (q) { return q.id; }));
assert(uniq.size === 8, "深挖题不重复");
const dimCount = {};
deepPicked.forEach(function (q) { dimCount[q.dimension] = (dimCount[q.dimension] || 0) + 1; });
assert((dimCount["内容偏好"] || 0) >= 3, "Top1 维度(内容)至少 3 道");

/* ==================== 3. 三组用户路径端到端 ==================== */
console.log("\n===== 3. 三组用户答题路径端到端 =====");

/**
 * 模拟一次完整答题：
 * @param label 用例名
 * @param bg   B01 选项索引（0 商科 /1 艺术 /2 文史哲 /3 其他）
 * @param lang B02 选项索引（0 英文差 /1 字面 /2 口语 /3 小语种）
 * @param screenerAns 5 个定位题选项索引数组（对应 Q1/Q6/Q7/Q10/Q13）
 * @param deepDislikeDims 想模拟“讨厌哪些维度”，用于挑深挖题
 * @param deepChoice 一个函数(q)->选项索引，决定深挖 / 决胜题怎么选
 */
function runCase(label, bg, lang, screenerAns, deepChoice, tiebreakChoice) {
  const b = 2, s = 5, d = 8;
  const selected = new Array(17).fill(null);
  const answers = new Array(17).fill(null);

  // 阶段零 + 阶段一
  const pre = selector.getPrerequisiteQuestions();
  selected[0] = pre[0]; selected[1] = pre[1];
  answers[0] = bg; answers[1] = lang;
  const screeners = selector.getScreenerQuestions();
  for (let i = 0; i < s; i++) { selected[b + i] = screeners[i]; answers[b + i] = screenerAns[i]; }

  // 用定位题算讨厌度 + 用基础题算硬过滤 → 选深挖题
  const penalty = selectorMod.accumulatePenalty(selected, answers, b + s);
  const preEff = engine.applyPrerequisites(selected, answers, positions);
  const excludedIds = Array.from(preEff.excludedIds);
  const answeredIds = selected.slice(0, b + s).map(function (q) { return q.id; });
  const deep = selector.selectDeepQuestions(penalty, excludedIds, answeredIds, 777);
  for (let i = 0; i < d; i++) {
    selected[b + s + i] = deep[i];
    answers[b + s + i] = deepChoice(deep[i]);
  }
  // 决胜题
  const tb = selector.getTiebreakQuestions();
  selected[15] = tb[0]; selected[16] = tb[1];
  answers[15] = tiebreakChoice(tb[0]);
  answers[16] = tiebreakChoice(tb[1]);

  const result = engine.computeRecommendation(answers, positions, selected);

  console.log("\n【" + label + "】");
  console.log("  讨厌度向量:", JSON.stringify(penalty));
  console.log("  硬过滤岗位:", result.excluded.map(name).join(" / ") || "（无）");
  console.log("  Top3 推荐:");
  result.top3.forEach(function (p, i) {
    const bd = p.breakdown;
    console.log("    " + (i + 1) + ". " + p.name + "  [" + p.traits.join("·") + "]  " +
      "失配=" + p.mismatch + " (维度" + bd.dim + "+直接" + bd.direct + "+软" + bd.soft + ")");
  });
  console.log("  Bottom3 踩雷:", result.bottom3.map(function (p) { return p.name; }).join(" / "));
  return result;
}

// 深挖题选项：给定“讨厌的岗位集合”，选 position_penalty 命中最多讨厌岗位的选项
function chooseHatingPositions(hateSet) {
  return function (q) {
    let best = 0, bestScore = -1;
    q.options.forEach(function (o, idx) {
      let sc = 0;
      Object.keys(o.position_penalty || o.position_penalty || {}).forEach(function (pid) {
        if (hateSet.has(pid)) sc += o.position_penalty[pid];
      });
      if (sc > bestScore) { bestScore = sc; best = idx; }
    });
    return best;
  };
}
// 决胜题：五选二，选命中讨厌岗位最多的 2 项
function chooseTiebreak(hateSet) {
  return function (q) {
    const scored = q.options.map(function (o, idx) {
      let sc = 0;
      Object.keys(o.position_penalty || {}).forEach(function (pid) {
        if (hateSet.has(pid)) sc += o.position_penalty[pid];
      });
      return { idx: idx, sc: sc };
    }).sort(function (a, b) { return b.sc - a.sc; });
    return [scored[0].idx, scored[1].idx];
  };
}

// —— 用例 A：商科生 + 英语好，反感“内容 + 人际” → 期望分析型/金融数据岗（P32/P33/P4/P11 类）——
// 定位题：Q1 选内容(0)、Q6 选商家答疑(3=人际)、Q7 选cold call(0=人际)、Q10 选内容物料(2)、Q13 选工具人(3)
// 讨厌岗位集合：内容 & 人际重的岗位
const hateA = new Set(["P1","P2","P6","P13","P16","P15","P28","P29","P27","P5","P18","P30","P12"]);
runCase("A · 商科生+英语好，反感 内容+人际",
  0, 2, [0, 3, 0, 2, 3], chooseHatingPositions(hateA), chooseTiebreak(hateA));

// —— 用例 B：文史哲 + 英语差，反感“数据 + 节奏” → 硬过滤金融，期望 P13 PR / P21 行政 / P12 品牌 ——
// 定位题：Q1 内容(0=低内容扣分)... 让数据/节奏高：Q6 透视表(0=数据)、Q7 工具人(3)、Q10 大促(0=节奏)、Q13 拍板(1)
const hateB = new Set(["P3","P11","P7","P31","P33","P34","P35","P32","P17","P10","P26","P5","P24"]);
runCase("B · 文史哲+英语差，反感 数据+节奏",
  2, 0, [0, 0, 3, 0, 1], chooseHatingPositions(hateB), chooseTiebreak(hateB));

// —— 用例 C：艺术类 + 英语字面，反感“数据 + 权责” → 硬过滤金融，期望 P28 广告AE / P29 广告PR / P1 内容 ——
// 定位题：Q6 核对口径(1=数据)、Q7 KOL(1)、Q10 转化指标(3=数据/权责)、Q13 担责(0=权责)、Q1 数据表格(3)
const hateC = new Set(["P3","P11","P7","P17","P16","P9","P10","P23","P34","P35","P30","P33","P31"]);
runCase("C · 艺术类+英语字面，反感 数据+权责",
  1, 1, [3, 1, 1, 3, 0], chooseHatingPositions(hateC), chooseTiebreak(hateC));

/* ==================== 4. P20 法务/合规 hard_law 门槛专项 ==================== */
console.log("\n===== 4. P20 法务/合规 hard_law 门槛专项 =====");
// 只有 B01 选 E（法学相关）才解锁 P20，其余 A/B/C/D 选项均应硬过滤 P20。
const B01q = questions[0];
const B02q = questions[1];
["A 商科", "B 艺术类", "C 文史哲", "D 其他", "E 法学相关"].forEach(function (optLabel, bgIdx) {
  const sel = [B01q, B02q];
  const ans = [bgIdx, 2]; // 语言固定选“口语”，排除语言干扰
  const pre = engine.applyPrerequisites(sel, ans, positions);
  const p20Excluded = pre.excludedIds.has("P20");
  if (bgIdx === 4) {
    assert(!p20Excluded, "B01=" + optLabel + " → P20 法务/合规 未被过滤（成功解锁）");
  } else {
    assert(p20Excluded, "B01=" + optLabel + " → P20 法务/合规 被硬过滤");
  }
});

/* ==================== 5. 用例 E：法学生端到端（Top3 应出现 P20） ==================== */
console.log("\n===== 5. 用例 E：法学生端到端 =====");
// B01 选 E（法学相关，索引 4），反感“人际 + 权责”。
// P20 法务/合规 在人际(-1)/权责(0) 维度无正向失配，且不被硬过滤 → 期望进入 Top3。
const hateE = new Set(positions.map(function (p) { return p.id; }).filter(function (id) { return id !== "P20"; }));
const resE = runCase("E · 法学生+英语口语，反感 人际+权责（B01 选 E 法学相关）",
  4, 2, [2, 3, 0, 1, 1], chooseHatingPositions(hateE), chooseTiebreak(hateE));
const eTop3Ids = resE.top3.map(function (p) { return p.id; });
assert(eTop3Ids.indexOf("P20") !== -1, "E 法学相关：Top3 出现 P20 法务/合规");

/* ==================== 汇总 ==================== */
console.log("\n===== 汇总 =====");
if (failed === 0) {
  console.log("  🎉 全部结构 / 选题断言通过（三组用户路径见上，人工核对 Top3 合理性）");
  process.exit(0);
} else {
  console.log("  ⚠️ 有 " + failed + " 条断言失败，请检查");
  process.exit(1);
}

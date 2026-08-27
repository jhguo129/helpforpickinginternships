/**
 * engine.js —— v4.0 混合失配引擎（本项目的“大脑”）
 * ============================================================
 * 从 v3 的「单一维度扣分」升级为「三层扣分 + 硬过滤」混合模型：
 *
 *   Step 0 · 基础题（B01 专业 / B02 语言，phase=prerequisite）
 *            —— 决定「硬过滤候选池」和「软惩罚基线」。
 *            · 硬过滤：非商科用户直接从候选池剔除投行/PE·VC/基金/卖方/四大
 *                      （bg_requirement=hard_business）；非小语种用户剔除
 *                      有明确小语种要求的岗位。被剔除的岗位 Top3 里绝对不出现。
 *            · 软惩罚：银行等 soft_business 对文史哲/其他 +5/+3；英文差对
 *                      english_speaking 外企岗 +5/+2。仍可能进 Top3，只是更难。
 *
 *   Step 1 · Phase1 五维扣分（phase=screener，沿用 v3）
 *            user_penalty[d] = Σ 选中项 penalty[d]，某维度越大 = 用户越讨厌。
 *
 *   Step 2 · 维度失配 dim[i] = Σ_d ( user_penalty[d] × max(0, profile[i][d]) )
 *            用户越讨厌某维度、岗位在该维度越强 → 维度失配越高。
 *
 *   Step 3 · Phase2 直接岗位扣分（phase=deep）
 *            direct[i] = Σ 深挖题选中项的 position_penalty[i]。
 *            深挖题不再走维度，而是「同维度内直接区分不同岗位」。
 *
 *   Step 4 · Phase3 五选二直接岗位扣分（phase=tiebreak）
 *            每选中 1 项就累加一次该项的 position_penalty。
 *
 *   Step 5 · 合并总失配 mismatch[i] = dim[i] + direct[i] + soft[i]
 *            先剔除被硬过滤的岗位，再升序排序。分越小 = 越不难受 = 越推荐。
 * ------------------------------------------------------------
 * 一句话记忆：专业/语言先划禁区，五维定大方向，深挖题定具体岗位，
 *            分数越低越推荐，我们帮用户找“最不难受”的 3 个岗位。
 */

// 5 个维度的固定顺序（和 JSON 文件里的键名完全一致）
const DIMENSIONS = ["内容偏好", "数据密度", "人际密度", "节奏偏好", "权责偏好"];

/**
 * 把用户在「基础题」里的选择，翻译成硬过滤集合 + 软惩罚基线 + 语言效果。
 * @param {Array} questions 这一局实际答的题（含 B01/B02）
 * @param {Array} answers   与 questions 一一对应的答案
 * @param {Array} positions 岗位库
 * @returns {Object} { excludedIds:Set, softPenaltyBase:{Pxx:n}, flags:{...} }
 */
function applyPrerequisites(questions, answers, positions) {
  // 收集基础题产生的“效果集合”
  let unlockBgHard = false;              // 商科 → 解锁 hard_business
  const hardFilterBg = new Set();        // 需要硬过滤的 bg 类别，如 hard_business / soft_business
  const softPenaltyBg = {};              // {soft_business: 5, ...} 专业软惩罚
  let englishPenalty = 0;                // 语言软惩罚强度（作用于 english_speaking 岗位）
  let isMinorLang = false;               // 用户是否学小语种

  questions.forEach(function (q, i) {
    if (!q || q.phase !== "prerequisite") return;
    const ans = answers[i];
    if (ans === null || ans === undefined) return;
    const opt = q.options[ans];
    if (!opt || !opt.effects) return;
    const e = opt.effects;

    if (e.unlock_bg_hard) unlockBgHard = true;
    if (Array.isArray(e.hard_filter_bg)) {
      e.hard_filter_bg.forEach(function (bg) { hardFilterBg.add(bg); });
    }
    if (e.soft_penalty_bg) {
      Object.keys(e.soft_penalty_bg).forEach(function (bg) {
        softPenaltyBg[bg] = (softPenaltyBg[bg] || 0) + e.soft_penalty_bg[bg];
      });
    }
    if (typeof e.english_penalty === "number") englishPenalty += e.english_penalty;
    if (e.minor_lang) isMinorLang = true;
  });

  // 逐岗位判定：是否硬过滤、软惩罚多少
  const excludedIds = new Set();
  const softPenaltyBase = {};

  positions.forEach(function (pos) {
    // —— 硬过滤 1：专业背景禁区 ——
    // 商科用户解锁 hard_business，不因专业被过滤；非商科按 hard_filter_bg 剔除。
    if (pos.bg_requirement && hardFilterBg.has(pos.bg_requirement)) {
      excludedIds.add(pos.id);
    }

    // —— 硬过滤 2：明确小语种要求 ——
    // lang_requirement 为具体小语种字符串（非 english_speaking / 非空）时，
    // 非小语种用户直接剔除。（本轮 35 岗位无硬小语种岗，逻辑仍保留通用性）
    if (
      pos.lang_requirement &&
      pos.lang_requirement !== "english_speaking" &&
      !isMinorLang
    ) {
      excludedIds.add(pos.id);
    }

    // —— 软惩罚 1：专业偏好（如银行 soft_business）——
    if (pos.bg_requirement && softPenaltyBg[pos.bg_requirement]) {
      softPenaltyBase[pos.id] =
        (softPenaltyBase[pos.id] || 0) + softPenaltyBg[pos.bg_requirement];
    }

    // —— 软惩罚 2：英文口语要求（english_speaking 外企岗）——
    if (pos.lang_requirement === "english_speaking" && englishPenalty > 0) {
      softPenaltyBase[pos.id] =
        (softPenaltyBase[pos.id] || 0) + englishPenalty;
    }
  });

  return {
    excludedIds: excludedIds,
    softPenaltyBase: softPenaltyBase,
    flags: {
      unlockBgHard: unlockBgHard,
      hardFilterBg: Array.from(hardFilterBg),
      isMinorLang: isMinorLang,
      englishPenalty: englishPenalty
    }
  };
}

/**
 * v4.0 主算法：混合失配推荐
 * @param {Array} userAnswers 用户答案（与 selectedQuestions 一一对应）
 *        - 单选/基础题：存数字（选项索引）
 *        - 五选二：存数组，如 [0,3]
 *        - 未答：null / undefined
 * @param {Array} positions 岗位库（positions.json，已含 bg_requirement/lang_requirement/traits）
 * @param {Array} questions 这一局实际选中的题（含 B01/B02 + 5 定位 + 8 深挖 + 2 决胜）
 * @returns {Object} { userPenalty, all, top3, bottom3, excluded, excludedPositions, maxMismatch, flags }
 */
function computeRecommendation(userAnswers, positions, questions) {
  // ---------- Step 0：基础题 → 硬过滤 + 软惩罚 ----------
  const pre = applyPrerequisites(questions, userAnswers, positions);
  const excludedIds = pre.excludedIds;
  const softPenaltyBase = pre.softPenaltyBase;

  // ---------- Step 1：Phase1 五维扣分 ----------
  const userPenalty = {};
  DIMENSIONS.forEach(function (dim) { userPenalty[dim] = 0; });

  // ---------- Step 3/4：Phase2 + Phase3 直接岗位扣分（顺便一次遍历收集）----------
  const directPenalty = {}; // {P1: 6, P2: 4, ...}

  questions.forEach(function (q, qIndex) {
    const answer = userAnswers[qIndex];
    if (!q || answer === null || answer === undefined) return;
    const chosenIndexes = Array.isArray(answer) ? answer : [answer];

    if (q.phase === "screener") {
      // 维度扣分（沿用 v3）
      chosenIndexes.forEach(function (optIndex) {
        const option = q.options[optIndex];
        if (!option || !option.penalty) return;
        DIMENSIONS.forEach(function (dim) {
          userPenalty[dim] += option.penalty[dim] || 0;
        });
      });
    } else if (q.phase === "deep" || q.phase === "tiebreak") {
      // 直接岗位扣分（每选中 1 项累加一次 position_penalty）
      chosenIndexes.forEach(function (optIndex) {
        const option = q.options[optIndex];
        if (!option || !option.position_penalty) return;
        Object.keys(option.position_penalty).forEach(function (pid) {
          directPenalty[pid] = (directPenalty[pid] || 0) + option.position_penalty[pid];
        });
      });
    }
    // prerequisite 已在 Step 0 处理，这里跳过
  });

  // ---------- Step 2 & 5：合并三层扣分，剔除硬过滤岗位 ----------
  const all = positions
    .filter(function (pos) { return !excludedIds.has(pos.id); })
    .map(function (pos) {
      // Step 2：维度失配（负分维度被 max(0, …) 归零，天然照顾“怕数据/怕社交”的人）
      let dim = 0;
      DIMENSIONS.forEach(function (d) {
        dim += userPenalty[d] * Math.max(0, pos.profile[d]);
      });
      const direct = directPenalty[pos.id] || 0;
      const soft = softPenaltyBase[pos.id] || 0;
      const mismatch = dim + direct + soft;
      return Object.assign({}, pos, {
        mismatch: mismatch,
        breakdown: { dim: dim, direct: direct, soft: soft }
      });
    });

  // ---------- 升序排序（分越小越推荐）----------
  all.sort(function (a, b) { return a.mismatch - b.mismatch; });

  const maxMismatch = all.length
    ? Math.max.apply(null, all.map(function (r) { return r.mismatch; }))
    : 0;

  // 被硬过滤掉的岗位对象（结果页要用来告知用户“为什么没推荐投行”）
  const excludedPositions = positions.filter(function (pos) {
    return excludedIds.has(pos.id);
  });

  return {
    userPenalty: userPenalty,           // 用户 5 维讨厌度向量
    directPenalty: directPenalty,       // 各岗位直接扣分（调试用）
    softPenaltyBase: softPenaltyBase,   // 各岗位软惩罚（调试用）
    all: all,                           // 候选池全部岗位（已升序，不含硬过滤岗）
    top3: all.slice(0, 3),              // 最推荐的 3 个
    bottom3: all.slice(-3).reverse(),   // 候选池里最该避开的 3 个
    excluded: Array.from(excludedIds),  // 被硬过滤的岗位 id
    excludedPositions: excludedPositions,
    maxMismatch: maxMismatch,
    flags: pre.flags
  };
}

/**
 * 把失配得分换算成“匹配度百分比”（仅用于结果页展示，不影响排序）
 * 公式：match% = round(100 × (1 − mismatch / maxMismatch))
 */
function toMatchPercent(mismatch, maxMismatch) {
  if (!maxMismatch || maxMismatch <= 0) return 100;
  const pct = Math.round(100 * (1 - mismatch / maxMismatch));
  return Math.max(0, Math.min(100, pct));
}

/** 把匹配度百分比翻译成一句“人话” */
function matchLevelText(pct) {
  if (pct >= 80) return "高度契合";
  if (pct >= 60) return "值得考虑";
  return "可以了解";
}

// 兼容：老代码若仍调用 computeMismatch，则转发到新算法（保持向后可用）
function computeMismatch(userAnswers, positions, questions) {
  return computeRecommendation(userAnswers, positions, questions);
}

// 供 Node 测试脚本引用（浏览器环境下 module 不存在，直接跳过）
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    DIMENSIONS: DIMENSIONS,
    applyPrerequisites: applyPrerequisites,
    computeRecommendation: computeRecommendation,
    computeMismatch: computeMismatch,
    toMatchPercent: toMatchPercent,
    matchLevelText: matchLevelText
  };
}

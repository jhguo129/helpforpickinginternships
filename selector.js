/**
 * selector.js —— v4.0 自适应选题引擎（四阶段问卷的“调度大脑”）
 * ============================================================
 * 只做一件事：根据「题库」+「用户当前讨厌度」+「基础题过滤后的候选池」
 *            → 决定「下一道该出哪道题」。
 *
 * 四阶段（总数固定 17 题，用户心智不变）：
 *   阶段零 · 基础题（B01–B02，2 题）：探查专业 / 语言，人人相同，
 *            用来划定「硬过滤候选池」和「软惩罚基线」（不参与五维计算）。
 *   阶段一 · 定位期（5 题）：五维各 1 道 screener，攒一份 5 维初始基线，人人相同。
 *   阶段二 · 深挖期（8 题）：看阶段一的讨厌度 + 候选池，挑「最能区分候选池内
 *            不同岗位」的深挖题，做到千人千卷。深挖题直接扣岗位分，不走维度。
 *   阶段三 · 决胜期（2 题）：跨维度气质五选二，帮用户在细分岗位间做最后取舍。
 *
 * 【v4 相比 v3 的关键升级】
 *   深挖题选题不再只看「维度配方」，而是在同维度候选题里，用 distinguishesScore
 *   = |q.distinguishes ∩ 候选池| / |q.distinguishes| 排序，优先选出能把当前候选池
 *   切得最开的题。这样即使两个用户讨厌同一个维度，只要候选池不同，深挖题也不同。
 * ------------------------------------------------------------
 */

const SELECTOR_DIMENSIONS = ["内容偏好", "数据密度", "人际密度", "节奏偏好", "权责偏好"];

// 每个阶段占多少题（总和 = 17）
const PHASE_LAYOUT = {
  prerequisite: 2, // 阶段零：基础题
  screener: 5,     // 阶段一：定位期
  deep: 8,         // 阶段二：深挖期
  tiebreak: 2      // 阶段三：决胜期
};

/**
 * 可复现的伪随机数生成器（mulberry32）——支持“分享链接看到同样的题”。
 */
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 用可复现随机数把数组洗牌（Fisher–Yates）。 */
function seededShuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

class QuestionSelector {
  /**
   * @param {Array} questionBank 完整题库（questions.json，约 46 道）
   * @param {Object} weightsMeta 维度定义（weights_meta.json）
   * @param {Array} positions 岗位库（用于计算候选池；可选，不传则区分度评分退化为纯配方）
   */
  constructor(questionBank, weightsMeta, positions) {
    this.bank = questionBank || [];
    this.meta = weightsMeta || null;
    this.dimensions =
      (weightsMeta && weightsMeta.dimensions) || SELECTOR_DIMENSIONS.slice();

    // 全部岗位 id（候选池 = 全集 - 硬过滤）
    this.allPositionIds = (positions || []).map(function (p) { return p.id; });

    // 预先按 phase 分好类
    this.prerequisitePool = this.bank.filter(function (q) { return q.phase === "prerequisite"; });
    this.screenerPool = this.bank.filter(function (q) { return q.phase === "screener"; });
    this.deepPool = this.bank.filter(function (q) {
      return q.phase === "deep" && q.type === "single";
    });
    this.tiebreakPool = this.bank.filter(function (q) { return q.phase === "tiebreak"; });
  }

  /* ---------------- 阶段零 · 基础题 ---------------- */

  /** 返回 2 道基础题（B01 专业 / B02 语言），人人相同、固定顺序。 */
  getPrerequisiteQuestions() {
    return this.prerequisitePool.slice(0, PHASE_LAYOUT.prerequisite);
  }

  /* ---------------- 阶段一 · 定位期 ---------------- */

  /** 返回固定 5 道 screener，严格按维度顺序（内容→数据→人际→节奏→权责）。 */
  getScreenerQuestions() {
    const dims = this.dimensions;
    const pool = this.screenerPool;
    const ordered = [];
    dims.forEach(function (dim) {
      const q = pool.find(function (item) { return item.dimension === dim; });
      if (q) ordered.push(q);
    });
    if (ordered.length < PHASE_LAYOUT.screener) {
      pool.forEach(function (q) {
        if (ordered.indexOf(q) === -1 && ordered.length < PHASE_LAYOUT.screener) {
          ordered.push(q);
        }
      });
    }
    return ordered.slice(0, PHASE_LAYOUT.screener);
  }

  /* ---------------- 阶段二 · 深挖期 ---------------- */

  /** 把 user_penalty 从“最讨厌”到“最不讨厌”排序，返回维度名数组。 */
  getSortedDims(userPenalty) {
    const dims = this.dimensions.slice();
    dims.sort(function (a, b) {
      const diff = (userPenalty[b] || 0) - (userPenalty[a] || 0);
      if (diff !== 0) return diff;
      return SELECTOR_DIMENSIONS.indexOf(a) - SELECTOR_DIMENSIONS.indexOf(b);
    });
    return dims;
  }

  /**
   * 区分度评分：这道题的 distinguishes 里，有多少落在“当前候选池”里。
   * score = |q.distinguishes ∩ candidatePool| / |q.distinguishes|
   * 分越高 = 越能把当前候选池里的岗位切开 → 越该优先问。
   * @param {Object} q 深挖题
   * @param {Set} candidateSet 候选池岗位 id 集合
   * @returns {number} 0~1
   */
  distinguishesScore(q, candidateSet) {
    const dis = q.distinguishes || [];
    if (dis.length === 0) return 0;
    let hit = 0;
    dis.forEach(function (pid) {
      if (candidateSet.has(pid)) hit++;
    });
    return hit / dis.length;
  }

  /**
   * 阶段二核心：根据讨厌度 + 候选池，从题库挑 8 道深挖题。
   * ------------------------------------------------------------
   * 维度配方（与产品设计一致）：Top1×3 + Top2×3 + mid×1 + bottom×1 = 8。
   * 每个目标维度内部，用「区分度评分」对候选题排序，优先选最能切开候选池的题；
   * 区分度相同再用 seed 洗牌 + 新鲜度排序，保证可复现且不雷同。
   *
   * @param {Object} userPenalty 阶段一后的 5 维讨厌度
   * @param {Array<string>} excludedIds 基础题硬过滤掉的岗位 id（不在候选池里）
   * @param {Array<string>} answeredIds 已出过的题 id（避免重复）
   * @param {number} seed 会话种子
   * @returns {Array} 8 道深挖题（已交错排列）
   */
  selectDeepQuestions(userPenalty, excludedIds, answeredIds, seed) {
    const answered = answeredIds || [];
    const excluded = excludedIds || [];
    const rng = makeRng(typeof seed === "number" ? seed : 1);

    // 候选池 = 全部岗位 - 硬过滤岗位
    const excludedSet = {};
    excluded.forEach(function (id) { excludedSet[id] = true; });
    const candidateSet = new Set(
      this.allPositionIds.filter(function (id) { return !excludedSet[id]; })
    );

    // 维度按讨厌度排序，定出 top1 / top2 / mid / bottom
    const sorted = this.getSortedDims(userPenalty);
    const plan = [
      { dim: sorted[0], count: 3 },
      { dim: sorted[1], count: 3 },
      { dim: sorted[2], count: 1 },
      { dim: sorted[sorted.length - 1], count: 1 }
    ];

    const usedIds = answered.slice();
    const picked = [];
    const self = this;

    plan.forEach(function (rule) {
      // 该维度、未被答过 / 未被本轮选过的候选题
      let pool = self.deepPool.filter(function (q) {
        return q.dimension === rule.dim && usedIds.indexOf(q.id) === -1;
      });
      // 先洗牌（打散并列项），再按「区分度」降序稳定排序 → 区分度最高的排前面
      pool = seededShuffle(pool, rng);
      pool = pool
        .map(function (q, i) {
          return { q: q, score: self.distinguishesScore(q, candidateSet), i: i };
        })
        .sort(function (a, b) {
          if (b.score !== a.score) return b.score - a.score; // 区分度高优先
          return a.i - b.i;                                  // 并列保持洗牌序
        })
        .map(function (item) { return item.q; });

      for (let k = 0; k < rule.count; k++) {
        if (pool.length === 0) break;
        const q = pool.shift();
        picked.push(q);
        usedIds.push(q.id);
      }
    });

    // 兜底：题不够就从剩余深挖题按区分度补满 8 道
    if (picked.length < PHASE_LAYOUT.deep) {
      let rest = this.deepPool.filter(function (q) {
        return usedIds.indexOf(q.id) === -1;
      });
      rest = seededShuffle(rest, rng)
        .map(function (q, i) {
          return { q: q, score: self.distinguishesScore(q, candidateSet), i: i };
        })
        .sort(function (a, b) {
          if (b.score !== a.score) return b.score - a.score;
          return a.i - b.i;
        })
        .map(function (item) { return item.q; });
      while (picked.length < PHASE_LAYOUT.deep && rest.length > 0) {
        const q = rest.shift();
        picked.push(q);
        usedIds.push(q.id);
      }
    }

    // 交错排列，避免连续同维度
    return this._interleaveByDimension(picked);
  }

  /** 把选中的题按维度“交错”排开，尽量不连续同维度。 */
  _interleaveByDimension(questions) {
    const buckets = {};
    questions.forEach(function (q) {
      if (!buckets[q.dimension]) buckets[q.dimension] = [];
      buckets[q.dimension].push(q);
    });
    let dimKeys = Object.keys(buckets);
    dimKeys.sort(function (a, b) { return buckets[b].length - buckets[a].length; });

    const result = [];
    let remaining = questions.length;
    while (remaining > 0) {
      for (let i = 0; i < dimKeys.length; i++) {
        const bucket = buckets[dimKeys[i]];
        if (bucket.length === 0) continue;
        const last = result[result.length - 1];
        if (last && last.dimension === dimKeys[i] && this._hasOtherNonEmpty(buckets, dimKeys, i)) {
          continue;
        }
        result.push(bucket.shift());
        remaining--;
      }
    }
    return result;
  }

  _hasOtherNonEmpty(buckets, dimKeys, skipIndex) {
    for (let i = 0; i < dimKeys.length; i++) {
      if (i === skipIndex) continue;
      if (buckets[dimKeys[i]].length > 0) return true;
    }
    return false;
  }

  /* ---------------- 阶段三 · 决胜期 ---------------- */

  /** 返回 2 道 tiebreak（五选二）气质决胜题。 */
  getTiebreakQuestions() {
    return this.tiebreakPool.slice(0, PHASE_LAYOUT.tiebreak);
  }

  /* ---------------- 展示辅助 ---------------- */

  /**
   * 根据整体题索引判断阶段 + 给出“第几 / 共几”，供答题页顶部标签用。
   * 顺序：基础(0~1) → 定位(2~6) → 深挖(7~14) → 决胜(15~16)
   */
  getPhaseInfo(idx) {
    const b = PHASE_LAYOUT.prerequisite;
    const s = PHASE_LAYOUT.screener;
    const d = PHASE_LAYOUT.deep;
    if (idx < b) {
      return { phase: "prerequisite", label: "第 0 阶段 · 基本信息", stageIndex: idx + 1, stageTotal: b };
    } else if (idx < b + s) {
      return { phase: "screener", label: "第 1 阶段 · 大方向定位", stageIndex: idx - b + 1, stageTotal: s };
    } else if (idx < b + s + d) {
      return { phase: "deep", label: "第 2 阶段 · 细节深挖", stageIndex: idx - b - s + 1, stageTotal: d };
    }
    return { phase: "tiebreak", label: "第 3 阶段 · 最终取舍", stageIndex: idx - b - s - d + 1, stageTotal: PHASE_LAYOUT.tiebreak };
  }
}

/**
 * 累加一批「题 + 答案」里 screener 的维度扣分，得到 5 维讨厌度向量。
 * 只处理 phase=screener 的 penalty；基础题 / 深挖题 / 决胜题不参与五维累加。
 */
function accumulatePenalty(questions, answers, count) {
  const penalty = {};
  SELECTOR_DIMENSIONS.forEach(function (dim) { penalty[dim] = 0; });

  const n = typeof count === "number" ? Math.min(count, questions.length) : questions.length;
  for (let i = 0; i < n; i++) {
    const q = questions[i];
    const ans = answers[i];
    if (!q || ans === null || ans === undefined) continue;
    if (q.phase !== "screener") continue; // 只累加定位期的维度扣分
    const chosen = Array.isArray(ans) ? ans : [ans];
    chosen.forEach(function (optIdx) {
      const opt = q.options[optIdx];
      if (!opt || !opt.penalty) return;
      SELECTOR_DIMENSIONS.forEach(function (dim) {
        penalty[dim] += (opt.penalty && opt.penalty[dim]) || 0;
      });
    });
  }
  return penalty;
}

// 供 Node 测试脚本引用
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    QuestionSelector: QuestionSelector,
    accumulatePenalty: accumulatePenalty,
    makeRng: makeRng,
    PHASE_LAYOUT: PHASE_LAYOUT
  };
}

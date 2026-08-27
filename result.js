/**
 * result.js —— 结果页渲染
 * ------------------------------------------------------------
 * 负责：
 *   1. 调用 engine.js 的 computeMismatch 算出排名
 *   2. 渲染 Top 3 岗位卡片（第 1 名视觉最突出）
 *      - 岗位名 + 大类标签 + 匹配度文案（不显示原始分数）
 *      - JD 关键词标签云（点击复制）
 *      - "去 BOSS 直聘搜这个" 按钮
 *      - "展开详情"：定位 + 入门难度 + Dirty Work
 *   3. 底部："看看我踩雷了哪些方向" / "重做测试" / "复制结果链接分享"
 * ------------------------------------------------------------
 */

function renderResult() {
  // 没有任何答案时，引导用户先做题
  const answered = App.state.answers.some(function (a) {
    return a !== null && a !== undefined;
  });
  if (!answered) {
    location.hash = "#/home";
    return;
  }

  // 算出排名（v4 混合失配：基础题过滤 + 维度扣分 + 直接岗位扣分 + 软惩罚）
  // 注意：自适应版本里用户这一局只答了 selectedQuestions（17 道），拿它去算。
  const result = computeRecommendation(App.state.answers, App.data.positions, App.state.selectedQuestions);

  // 方便在浏览器控制台 F12 里查看中间值
  window.__debug = {
    userPenalty: result.userPenalty,
    directPenalty: result.directPenalty,
    softPenaltyBase: result.softPenaltyBase,
    excluded: result.excluded,
    flags: result.flags,
    results: result.all
  };
  console.log("[不选难受的] 用户讨厌度向量 userPenalty =", result.userPenalty);
  console.log("[不选难受的] 直接岗位扣分 directPenalty =", result.directPenalty);
  console.log("[不选难受的] 硬过滤岗位 excluded =", result.excluded);
  console.log("[不选难受的] 候选池失配排名 all =", result.all);

  const maxMismatch = result.maxMismatch;

  // ——— 生成"这测评真的懂我"的个性化说明句 ———
  // 优先用答题时记录的、深挖期重点追问的 Top2 维度；
  // 万一没记到（比如老存档/分享链接），就用最终讨厌度现算 Top2 兜底。
  let topDims = Array.isArray(App.state.deepDims) && App.state.deepDims.length >= 2
    ? App.state.deepDims.slice(0, 2)
    : App.selector.getSortedDims(result.userPenalty).slice(0, 2);
  const dimA = topDims[0];
  const dimB = topDims[1];
  const adaptiveNote =
    '<p class="result-adaptive-note">系统发现你对<b>【' + dimA + '】</b>和<b>【' + dimB + '】</b>' +
    '这两个方向反感最强烈，于是为你重点追问了 <b>6 道</b>细节题，最终匹配到——</p>';

  // ——— 若因基础题硬过滤了某类岗位，给用户一段说明 ———
  const excludedNote = buildExcludedNote(result.excludedPositions, result.flags);

  const app = document.getElementById("app");
  app.innerHTML =
    '<section class="page result fade-in">' +
      '<div class="result-head">' +
        '<div class="home-badge">你的测评结果</div>' +
        '<h1 class="result-title">你的答案排除了明显不合适的方向，<br/>最匹配的 3 个岗位是——</h1>' +
        adaptiveNote +
        excludedNote +
      "</div>" +

      '<div class="top-cards" id="topCards"></div>' +

      '<div class="result-more">' +
        '<button class="btn btn-ghost" id="toggleBottom">看看我踩雷了哪些方向 ▾</button>' +
        '<div class="bottom-box hidden" id="bottomBox"></div>' +
      "</div>" +

      '<div class="result-actions">' +
        '<button class="btn btn-outline" id="shareBtn">复制结果链接分享</button>' +
        '<button class="btn btn-primary" id="redoBtn">重做测试</button>' +
      "</div>" +

      '<div class="toast" id="toast"></div>' +
    "</section>";

  // 渲染 Top 3 卡片
  renderTopCards(result.top3, maxMismatch);

  // 底部踩雷方向（默认收起）
  renderBottomBox(result.bottom3);

  // 绑定按钮
  document.getElementById("toggleBottom").addEventListener("click", function () {
    const box = document.getElementById("bottomBox");
    box.classList.toggle("hidden");
    this.textContent = box.classList.contains("hidden")
      ? "看看我踩雷了哪些方向 ▾"
      : "收起踩雷方向 ▴";
  });

  document.getElementById("redoBtn").addEventListener("click", function () {
    resetAll();
    location.hash = "#/home";
  });

  document.getElementById("shareBtn").addEventListener("click", function () {
    const url = buildShareUrl();
    copyText(url, "结果链接已复制，发给朋友就能看到同样结果 🎉");
  });
}

/**
 * 渲染 Top 3 推荐卡片
 */
function renderTopCards(top3, maxMismatch) {
  const box = document.getElementById("topCards");
  const rankLabels = ["最推荐", "备选", "也可以看看"];

  const html = top3.map(function (pos, i) {
    const pct = toMatchPercent(pos.mismatch, maxMismatch);
    const level = matchLevelText(pct);
    const rankClass = "rank-" + (i + 1); // rank-1 最突出

    return (
      '<div class="job-card ' + rankClass + '">' +
        '<div class="job-card-head">' +
          '<div class="rank-num">' + (i + 1) + "</div>" +
          '<div class="job-card-titles">' +
            '<div class="job-name">' + pos.name + "</div>" +
            '<div class="job-meta">' +
              '<span class="cat-tag">' + pos.category + "</span>" +
              '<span class="match-level">' + level + " · " + pct + "% 匹配</span>" +
            "</div>" +
          "</div>" +
        "</div>" +

        '<p class="job-tagline">' + pos.tagline + "</p>" +

        // JD 关键词标签云（点击复制）
        '<div class="kw-cloud">' +
          pos.keywords.map(function (kw) {
            return '<span class="kw-tag" data-kw="' + kw + '">' + kw + "</span>";
          }).join("") +
        "</div>" +

        '<div class="job-card-btns">' +
          '<a class="btn btn-boss" href="' + buildBossUrl(pos) + '" target="_blank" rel="noopener">去 BOSS 直聘搜这个 ↗</a>' +
          '<button class="link-btn expand-btn" data-id="' + pos.id + '">展开查看详情 ▾</button>' +
        "</div>" +

        // 展开详情（默认隐藏）
        '<div class="job-detail hidden" id="detail-' + pos.id + '">' +
          '<div class="detail-row"><span class="detail-k">入门难度</span><span class="detail-v">' + pos.difficulty + "</span></div>" +
          '<div class="detail-row"><span class="detail-k">公司命名变体</span><span class="detail-v">' + pos.company_variants + "</span></div>" +
          traitsRow(pos) +
          breakdownRow(pos) +
          '<div class="detail-row"><span class="detail-k">这些是你可能遇到的日常</span></div>' +
          '<ul class="dirty-list">' +
            pos.dirty_work.map(function (d) { return "<li>" + d + "</li>"; }).join("") +
          "</ul>" +
        "</div>" +
      "</div>"
    );
  }).join("");

  box.innerHTML = html;

  // 关键词点击复制
  box.querySelectorAll(".kw-tag").forEach(function (tag) {
    tag.addEventListener("click", function () {
      copyText(tag.getAttribute("data-kw"), "已复制关键词：" + tag.getAttribute("data-kw"));
    });
  });

  // 展开 / 收起详情
  box.querySelectorAll(".expand-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const detail = document.getElementById("detail-" + btn.getAttribute("data-id"));
      detail.classList.toggle("hidden");
      btn.textContent = detail.classList.contains("hidden")
        ? "展开查看详情 ▾"
        : "收起详情 ▴";
    });
  });
}

/**
 * 渲染底部"踩雷方向"（mismatch 最高的 3 个岗位）
 */
function renderBottomBox(bottom3) {
  const box = document.getElementById("bottomBox");
  const html =
    '<p class="bottom-tip">这几个方向撞上了你最不能忍的日常，投之前想清楚——你可能会难受：</p>' +
    bottom3.map(function (pos) {
      return (
        '<div class="bad-card">' +
          '<div class="bad-name">' + pos.name + '<span class="cat-tag">' + pos.category + "</span></div>" +
          '<p class="bad-tagline">' + pos.tagline + "</p>" +
          '<div class="bad-dirty">典型日常：' + pos.dirty_work.join(" · ") + "</div>" +
        "</div>"
      );
    }).join("");
  box.innerHTML = html;
}

/**
 * 生成气质标签行（把岗位的 traits 渲染成小标签）
 */
function traitsRow(pos) {
  if (!pos.traits || !pos.traits.length) return "";
  const tags = pos.traits.map(function (t) {
    return '<span class="trait-tag">' + t + "</span>";
  }).join("");
  return '<div class="detail-row"><span class="detail-k">岗位气质</span>' +
         '<span class="detail-v trait-cloud">' + tags + "</span></div>";
}

/**
 * 生成失配明细行：把「为什么推荐这个岗位」拆成三层扣分展示。
 * 例：维度失配 4 分 + 直接扣分 0 分 + 软惩罚 0 分 = 4 分（分越低越推荐）
 */
function breakdownRow(pos) {
  const b = pos.breakdown || { dim: 0, direct: 0, soft: 0 };
  const total = (b.dim || 0) + (b.direct || 0) + (b.soft || 0);
  return (
    '<div class="detail-row breakdown-row">' +
      '<span class="detail-k">为什么是它</span>' +
      '<span class="detail-v breakdown-v">' +
        '维度失配 <b>' + b.dim + '</b> + 直接扣分 <b>' + b.direct + '</b> + 软惩罚 <b>' + b.soft + '</b>' +
        ' = <b>' + total + '</b> 分<span class="breakdown-hint">（失配分越低越推荐）</span>' +
      "</span>" +
    "</div>"
  );
}

/**
 * 若因基础题（专业 / 语言）硬过滤了某类岗位，给用户一段解释。
 * @param {Array} excludedPositions 被硬过滤的岗位对象
 * @param {Object} flags 基础题效果标记
 */
function buildExcludedNote(excludedPositions, flags) {
  if (!excludedPositions || !excludedPositions.length) return "";
  // 取被过滤岗位名（最多列 5 个，避免太长）
  const names = excludedPositions.map(function (p) { return p.name; });
  const shown = names.slice(0, 5).join(" / ");
  const more = names.length > 5 ? " 等" : "";
  return (
    '<div class="excluded-note">' +
      '<span class="excluded-icon">🔒</span>' +
      '<span class="excluded-text">因为你选择的专业 / 语言背景，我们暂时没为你推荐 <b>' +
      shown + more + '</b> 这类有硬门槛的岗位。' +
      '如果你未来读研转商科、或补齐语言能力，可以重做测试解锁它们。</span>' +
    "</div>"
  );
}

/**
 * 用 JD 关键词构造 BOSS 直聘搜索链接
 * 取岗位名做搜索词（更贴近招聘平台叫法）
 */
function buildBossUrl(pos) {
  // 岗位名里可能有 "/"，取第一个叫法即可
  const query = pos.name.split("/")[0].trim();
  return "https://www.zhipin.com/web/geek/job?query=" + encodeURIComponent(query);
}

/**
 * 复制文本到剪贴板 + 弹一个小提示
 */
function copyText(text, tip) {
  const done = function () { showToast(tip); };
  const fallback = function () {
    // 老浏览器兜底：用一个临时 textarea
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); showToast(tip); }
    catch (e) { showToast("复制失败，请手动复制"); }
    document.body.removeChild(ta);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(fallback);
  } else {
    fallback();
  }
}

/**
 * 底部一闪而过的小提示
 */
function showToast(msg) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.add("show");
  clearTimeout(App._toastTimer);
  App._toastTimer = setTimeout(function () {
    toast.classList.remove("show");
  }, 2000);
}

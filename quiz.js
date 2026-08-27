/**
 * quiz.js —— 答题页逻辑（三阶段自适应版）
 * ------------------------------------------------------------
 * 负责：
 *   1. 渲染进度条 + 阶段标签 + 题干 + 选项
 *   2. 处理两种题型：
 *      - single（单选）：点一下就选中，选中即可"下一题"
 *      - multi_2of5（五选二）：最多选 2 个，选满 2 个才可"下一题"
 *   3. 上一题 / 下一题 导航；最后一题按钮变"看结果 →"
 *   4. 键盘快捷键 1-5 选择选项
 *   5. 每次选择都存 localStorage；答完自动跳结果页
 *
 * 【和老版本的差别】
 *   取当前题不再是 questions[currentIndex]（固定题库顺序），
 *   而是 App.state.selectedQuestions[currentIndex]（这一局个性化选中的 15 道）。
 *   渲染前先调 ensureQuestionSelected(idx)，在阶段边界自动完成个性化选题。
 * ------------------------------------------------------------
 */

/**
 * 渲染答题页（App.state.currentIndex 指向当前题）
 */
function renderQuiz() {
  const total = App.QUIZ_LENGTH;
  let idx = App.state.currentIndex;

  // 边界保护：索引别越界
  if (idx < 0) idx = 0;
  if (idx >= total) idx = total - 1;
  App.state.currentIndex = idx;

  // 关键：进入某题前，先确保这道题已被选定（阶段边界会在这里触发个性化选题）
  ensureQuestionSelected(idx);

  const q = App.state.selectedQuestions[idx];
  // 兜底：万一没取到题（数据异常），回首页避免白屏
  if (!q) {
    location.hash = "#/home";
    return;
  }

  const isMulti = q.type === "multi_2of5";
  const isPrereq = q.phase === "prerequisite";
  const answer = App.state.answers[idx];

  // 进度：整体第几题 / 共 17 题
  const progressPct = Math.round(((idx + 1) / total) * 100);

  // 阶段信息（第几阶段 · 阶段名（本阶段第几 / 共几））
  const phase = App.selector.getPhaseInfo(idx);
  const stageText = phase.label + "（" + phase.stageIndex + "/" + phase.stageTotal + "）";

  // 题型提示文案：基础题是“了解情况”，其余是“选最不能忍”
  const typeHint = isMulti
    ? "五选二 · 最多选 2 个"
    : (isPrereq ? "单选 · 选出最符合你情况的" : "单选 · 选出最不能忍的 1 个");

  const app = document.getElementById("app");
  app.innerHTML =
    '<section class="page quiz slide-in">' +
      // 顶部：退出 + 整体进度 + 阶段标签
      '<div class="quiz-top">' +
        '<button class="link-btn" id="backHome">← 退出</button>' +
        '<div class="quiz-progress-text">第 <b>' + (idx + 1) + '</b> / ' + total + ' 题</div>' +
        '<div class="dim-tag phase-' + phase.phase + '">' + stageText + '</div>' +
      "</div>" +
      '<div class="progress-bar"><div class="progress-fill" style="width:' + progressPct + '%"></div></div>' +

      // 中部：题干
      '<div class="quiz-body">' +
        '<div class="quiz-type-hint">' + typeHint + "</div>" +
        '<h2 class="quiz-title">' + q.title + "</h2>" +
        '<div class="options" id="options"></div>' +
      "</div>" +

      // 底部：上一题 / 下一题
      '<div class="quiz-nav">' +
        '<button class="btn btn-ghost" id="prevBtn"' + (idx === 0 ? " disabled" : "") + ">上一题</button>" +
        '<button class="btn btn-primary" id="nextBtn">' +
          (idx === total - 1 ? "看结果 →" : "下一题") +
        "</button>" +
      "</div>" +
    "</section>";

  // 渲染选项
  renderOptions(q, isMulti, answer);

  // 绑定按钮
  document.getElementById("backHome").addEventListener("click", function () {
    location.hash = "#/home";
  });
  document.getElementById("prevBtn").addEventListener("click", goPrev);
  document.getElementById("nextBtn").addEventListener("click", goNext);

  // 键盘快捷键 1-5
  bindKeyboard(q, isMulti);

  // 首次进入时更新一次"下一题"按钮的可用状态
  refreshNextButton(q, isMulti);
}

/**
 * 渲染当前题的所有选项
 * @param q 题目对象
 * @param isMulti 是否五选二
 * @param answer 该题当前答案
 */
function renderOptions(q, isMulti, answer) {
  const box = document.getElementById("options");
  const letters = ["A", "B", "C", "D", "E"];

  const html = q.options.map(function (opt, i) {
    const selected = isSelected(answer, i, isMulti);
    return (
      '<button class="option' + (selected ? " selected" : "") + '" data-index="' + i + '">' +
        '<span class="option-letter">' + letters[i] + "</span>" +
        '<span class="option-label">' + opt.label + "</span>" +
        '<span class="option-check">✓</span>' +
      "</button>"
    );
  }).join("");

  box.innerHTML = html;

  // 给每个选项绑定点击
  const btns = box.querySelectorAll(".option");
  btns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      const i = Number(btn.getAttribute("data-index"));
      selectOption(q, isMulti, i);
    });
  });
}

/**
 * 判断第 i 个选项当前是否被选中
 */
function isSelected(answer, i, isMulti) {
  if (isMulti) {
    return Array.isArray(answer) && answer.indexOf(i) !== -1;
  }
  return answer === i;
}

/**
 * 选中 / 取消选中某个选项
 */
function selectOption(q, isMulti, i) {
  const idx = App.state.currentIndex;

  if (isMulti) {
    // 五选二：维护一个数组
    let cur = Array.isArray(App.state.answers[idx])
      ? App.state.answers[idx].slice()
      : [];
    const pos = cur.indexOf(i);
    if (pos !== -1) {
      // 已选 → 再点一次取消
      cur.splice(pos, 1);
    } else {
      // 未选 → 选中；如果已经选了 2 个，就顶掉最早选的那个（体验更顺）
      if (cur.length >= 2) cur.shift();
      cur.push(i);
    }
    App.state.answers[idx] = cur.length ? cur : null;
  } else {
    // 单选：直接记这个索引
    App.state.answers[idx] = i;
  }

  saveSessionToStorage();

  // 重新渲染选项视觉 + 刷新"下一题"按钮
  renderOptions(q, isMulti, App.state.answers[idx]);
  refreshNextButton(q, isMulti);

  // 单选题选完后，稍等一下自动进下一题，减少一次点击（体验优化）
  if (!isMulti) {
    setTimeout(function () {
      goNext();
    }, 220);
  }
}

/**
 * 刷新"下一题 / 看结果"按钮是否可点
 * 规则：单选必须选 1 个；五选二必须选满 2 个
 */
function refreshNextButton(q, isMulti) {
  const nextBtn = document.getElementById("nextBtn");
  if (!nextBtn) return;
  const answer = App.state.answers[App.state.currentIndex];
  let ready;
  if (isMulti) {
    ready = Array.isArray(answer) && answer.length === 2;
  } else {
    ready = answer !== null && answer !== undefined;
  }
  nextBtn.disabled = !ready;
}

/**
 * 上一题
 */
function goPrev() {
  if (App.state.currentIndex > 0) {
    App.state.currentIndex -= 1;
    renderQuiz();
  }
}

/**
 * 下一题 / 看结果
 */
function goNext() {
  const total = App.QUIZ_LENGTH;
  const idx = App.state.currentIndex;
  const q = App.state.selectedQuestions[idx];
  if (!q) return;
  const isMulti = q.type === "multi_2of5";
  const answer = App.state.answers[idx];

  // 没答够就不许走（双保险，按钮理论上已 disabled）
  const ready = isMulti
    ? Array.isArray(answer) && answer.length === 2
    : answer !== null && answer !== undefined;
  if (!ready) return;

  if (idx < total - 1) {
    App.state.currentIndex += 1;
    renderQuiz();
  } else {
    // 最后一题：全部答完，去结果页
    location.hash = "#/result";
  }
}

/**
 * 绑定键盘 1-5 选择选项
 */
function bindKeyboard(q, isMulti) {
  // 先移除上一题的监听，避免重复叠加
  if (App._keyHandler) {
    document.removeEventListener("keydown", App._keyHandler);
  }
  App._keyHandler = function (e) {
    // 只处理当前在答题页时的按键
    if (!location.hash.startsWith("#/quiz")) return;
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= q.options.length) {
      selectOption(q, isMulti, n - 1);
    } else if (e.key === "Enter") {
      goNext();
    } else if (e.key === "ArrowLeft") {
      goPrev();
    }
  };
  document.addEventListener("keydown", App._keyHandler);
}

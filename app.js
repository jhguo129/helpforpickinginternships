/**
 * app.js —— v4.0 主控（路由 + 全局状态 + 数据加载 + 四阶段会话调度）
 * ============================================================
 * 负责“调度”，把各块拼起来：
 *   1. 启动加载 3 份 JSON（题库 / 岗位库 / 权重定义）
 *   2. 创建自适应选题引擎 App.selector（见 selector.js，v4 需要传 positions）
 *   3. 管理全局状态 App.state
 *   4. 极简哈希路由：首页 / 答题页 / 结果页
 *
 * 【v4 四阶段 17 题】
 *   阶段零 · 基础题 2 题（B01 专业 / B02 语言，索引 0~1，人人相同）
 *   阶段一 · 定位期 5 题（screener，索引 2~6，人人相同）
 *   阶段二 · 深挖期 8 题（deep，索引 7~14，个性化 + 候选池区分度选题）
 *   阶段三 · 决胜期 2 题（tiebreak，索引 15~16）
 * ------------------------------------------------------------
 */

const App = {
  data: {
    questions: null,   // 完整题库（约 46 道）
    positions: null,   // 35 个岗位
    meta: null         // 5 维定义 + 算法常量
  },

  selector: null,

  // 这一局固定题数（用户心智：永远 17 题 = 2 基础 + 5 定位 + 8 深挖 + 2 决胜）
  QUIZ_LENGTH: 17,

  // 各阶段边界（便于阅读）
  LAYOUT: { prerequisite: 2, screener: 5, deep: 8, tiebreak: 2 },

  state: {
    currentIndex: 0,
    answers: [],            // 单选/基础题存数字，五选二存数组，未答存 null（长度 17）
    selectedQuestions: [],  // 这一局实际选中的 17 道题对象
    seed: null,
    deepDims: []            // 深挖期重点追问的 Top2 维度名（结果页文案用）
  },

  // v4 换新存储键（升级算法后旧存档结构不兼容，直接换 key 重置）
  STORAGE_KEY: "bxns_session_v4"
};

async function bootstrap() {
  try {
    const [questions, positions, meta] = await Promise.all([
      fetch("questions.json").then(function (r) { return r.json(); }),
      fetch("positions.json").then(function (r) { return r.json(); }),
      fetch("weights_meta.json").then(function (r) { return r.json(); })
    ]);

    App.data.questions = questions;
    App.data.positions = positions;
    App.data.meta = meta;

    // v4：选题引擎需要 positions 才能算“候选池区分度”
    App.selector = new QuestionSelector(questions, meta, positions);

    loadSessionFromStorage();

    window.addEventListener("hashchange", renderRoute);
    if (!location.hash) location.hash = "#/home";
    renderRoute();
  } catch (err) {
    document.getElementById("app").innerHTML =
      '<div class="error-box">' +
      "<h2>数据加载失败 😢</h2>" +
      "<p>请通过本地服务器打开本页面（不要直接双击 index.html）。</p>" +
      '<p>在项目目录运行：<code>python3 -m http.server 8000</code>，' +
      "再访问 <code>http://localhost:8000</code>。</p>" +
      "</div>";
    console.error("[不选难受的] 数据加载失败：", err);
  }
}

/* ==================== 会话初始化与存档 ==================== */

/**
 * 开一局全新的答题：生成种子、铺好「基础 2 题 + 定位 5 题」、清空答案。
 * 基础题和定位题人人相同，开局就固定；深挖 / 决胜题进阶段边界时再个性化选。
 */
function startNewSession() {
  App.state.seed = Math.floor(Math.random() * 1e6);
  App.state.answers = new Array(App.QUIZ_LENGTH).fill(null);
  App.state.selectedQuestions = new Array(App.QUIZ_LENGTH).fill(null);
  App.state.deepDims = [];
  App.state.currentIndex = 0;

  // 阶段零：2 道基础题放到 0~1
  const pre = App.selector.getPrerequisiteQuestions();
  for (let i = 0; i < pre.length; i++) {
    App.state.selectedQuestions[i] = pre[i];
  }
  // 阶段一：5 道定位题放到 2~6
  const b = App.LAYOUT.prerequisite;
  const screeners = App.selector.getScreenerQuestions();
  for (let i = 0; i < screeners.length; i++) {
    App.state.selectedQuestions[b + i] = screeners[i];
  }
}

/**
 * 确保「第 idx 道题」已被选定；在阶段边界触发个性化选题（一旦定下不再变）。
 *   - 基础题 + 定位题（0~6）：开局已铺好。
 *   - 进入深挖期（idx>=7）：用「基础题算硬过滤」+「定位题算讨厌度」挑 8 道深挖题。
 *   - 进入决胜期（idx>=15）：放 2 道 tiebreak。
 */
function ensureQuestionSelected(idx) {
  const b = App.LAYOUT.prerequisite;         // 2
  const s = App.LAYOUT.screener;             // 5
  const d = App.LAYOUT.deep;                 // 8
  const deepStart = b + s;                   // 7
  const tbStart = b + s + d;                 // 15

  // —— 进入深挖期：挑 8 道深挖题（只在第一次进入时算一次）——
  if (idx >= deepStart && !App.state.selectedQuestions[deepStart]) {
    // 1) 用定位题（索引 b~b+s-1）算 5 维讨厌度
    const penalty = accumulatePenalty(
      App.state.selectedQuestions,
      App.state.answers,
      b + s
    );
    // 2) 用基础题算“硬过滤掉哪些岗位”，把它们排除出候选池
    const pre = applyPrerequisites(
      App.state.selectedQuestions,
      App.state.answers,
      App.data.positions
    );
    const excludedIds = pre.excludedIds ? Array.from(pre.excludedIds) : [];

    // 3) 记录重点深挖的 Top2 维度（结果页文案用）
    const sortedDims = App.selector.getSortedDims(penalty);
    App.state.deepDims = [sortedDims[0], sortedDims[1]];

    // 4) 已答题 id（基础 + 定位），避免深挖期重复
    const answeredIds = [];
    for (let i = 0; i < deepStart; i++) {
      if (App.state.selectedQuestions[i]) answeredIds.push(App.state.selectedQuestions[i].id);
    }

    // 5) 选出 8 道深挖题，填进 7~14
    const deep = App.selector.selectDeepQuestions(penalty, excludedIds, answeredIds, App.state.seed);
    for (let i = 0; i < d; i++) {
      App.state.selectedQuestions[deepStart + i] = deep[i] || null;
    }
    saveSessionToStorage();
  }

  // —— 进入决胜期：放 2 道 tiebreak ——
  if (idx >= tbStart && !App.state.selectedQuestions[tbStart]) {
    const tb = App.selector.getTiebreakQuestions();
    App.state.selectedQuestions[tbStart] = tb[0] || null;
    App.state.selectedQuestions[tbStart + 1] = tb[1] || null;
    saveSessionToStorage();
  }
}

function loadSessionFromStorage() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(App.STORAGE_KEY));
  } catch (e) {
    saved = null;
  }

  const valid =
    saved &&
    Array.isArray(saved.order) &&
    saved.order.length === App.QUIZ_LENGTH &&
    Array.isArray(saved.answers) &&
    saved.answers.length === App.QUIZ_LENGTH;

  if (!valid) {
    startNewSession();
    return;
  }

  App.state.seed = typeof saved.seed === "number" ? saved.seed : Math.floor(Math.random() * 1e6);
  App.state.answers = saved.answers.slice();
  App.state.deepDims = Array.isArray(saved.deepDims) ? saved.deepDims.slice() : [];
  App.state.currentIndex = 0;

  App.state.selectedQuestions = saved.order.map(function (qid) {
    if (!qid) return null;
    return App.data.questions.find(function (q) { return q.id === qid; }) || null;
  });

  // 兜底：基础 + 定位没存全就补上
  if (!App.state.selectedQuestions[0]) {
    const pre = App.selector.getPrerequisiteQuestions();
    for (let i = 0; i < pre.length; i++) {
      if (!App.state.selectedQuestions[i]) App.state.selectedQuestions[i] = pre[i];
    }
    const b = App.LAYOUT.prerequisite;
    const screeners = App.selector.getScreenerQuestions();
    for (let i = 0; i < screeners.length; i++) {
      if (!App.state.selectedQuestions[b + i]) App.state.selectedQuestions[b + i] = screeners[i];
    }
  }
}

function saveSessionToStorage() {
  try {
    const order = App.state.selectedQuestions.map(function (q) { return q ? q.id : null; });
    const payload = {
      seed: App.state.seed,
      order: order,
      answers: App.state.answers,
      deepDims: App.state.deepDims
    };
    localStorage.setItem(App.STORAGE_KEY, JSON.stringify(payload));
  } catch (e) {
    console.warn("无法写入 localStorage：", e);
  }
}

// 除当前存储键外，一并清掉历史遗留的旧键，避免脏数据残留影响首页判断
const LEGACY_STORAGE_KEYS = [
  "bxns_session_v2",
  "bxns_session_v3",
  "bxns_seed",
  "bxns_answers",
  "bxns_questionOrder"
];

function clearSessionStorage() {
  try {
    localStorage.removeItem(App.STORAGE_KEY);
    LEGACY_STORAGE_KEYS.forEach(function (k) {
      localStorage.removeItem(k);
    });
  } catch (e) {}
}

function resetAll() {
  clearSessionStorage();
  startNewSession();
}

/**
 * 读 localStorage 判断首页该显示哪一组按钮：
 *   - "none"   完全没有有效会话（首次访问 / 脏数据已清空）
 *   - "resume" 有会话但没答完（answered < 总题数）
 *   - "done"   已答完（answered >= 总题数）
 * 脏数据（JSON parse 失败）会被静默清空，并按 "none" 处理。
 */
function getHomeSessionInfo() {
  const total = App.QUIZ_LENGTH;
  let raw = null;
  try {
    raw = localStorage.getItem(App.STORAGE_KEY);
  } catch (e) {
    raw = null;
  }

  if (raw === null || raw === "") {
    return { mode: "none", answered: 0, total: total };
  }

  let saved = null;
  try {
    saved = JSON.parse(raw);
  } catch (e) {
    // 脏数据：静默清空，视为首次访问
    clearSessionStorage();
    return { mode: "none", answered: 0, total: total };
  }

  if (!saved || typeof saved !== "object") {
    clearSessionStorage();
    return { mode: "none", answered: 0, total: total };
  }

  const answers = Array.isArray(saved.answers) ? saved.answers : [];
  let answered = 0;
  for (let i = 0; i < answers.length; i++) {
    if (answers[i] !== null && answers[i] !== undefined) answered++;
  }

  // 只要存在任一会话痕迹（seed / order / 已答题）都算“有会话”
  const hasSession =
    typeof saved.seed === "number" ||
    Array.isArray(saved.order) ||
    answered > 0;

  if (!hasSession) {
    return { mode: "none", answered: 0, total: total };
  }

  if (answered >= total) {
    return { mode: "done", answered: answered, total: total };
  }
  return { mode: "resume", answered: answered, total: total };
}

/* ==================== 路由 ==================== */

function renderRoute() {
  const hash = location.hash || "#/home";
  const raw = hash.replace(/^#\/?/, "");
  const parts = raw.split("?");
  const path = parts[0];
  const query = parts[1];

  window.scrollTo(0, 0);

  if (path === "quiz") {
    if (query) {
      decodeSessionFromQuery(query);
      const params = new URLSearchParams(query);
      const i = params.get("i");
      if (i !== null && i !== "") {
        const target = Number(i) - 1;
        App.state.currentIndex = Math.max(0, Math.min(App.QUIZ_LENGTH - 1, target));
      }
    }
    renderQuiz();
  } else if (path === "result") {
    if (query) decodeSessionFromQuery(query);
    renderResult();
  } else {
    renderHome();
  }
}

/* ==================== 首页 ==================== */

function renderHome() {
  const total = App.QUIZ_LENGTH;
  const posCount = App.data.positions ? App.data.positions.length : 35;
  const app = document.getElementById("app");
  app.innerHTML =
    '<section class="page home fade-in">' +
      '<div class="home-hero">' +
        '<div class="home-badge">文科生 · 反向测岗</div>' +
        '<h1 class="home-title">手心手背都是屎，<br/>帮你选个没那么屎的</h1>' +
        '<p class="home-subtitle">' + total + ' 题快速定位你不适合的岗位，' +
        'Top 3 推荐没那么恶心的方向</p>' +
      "</div>" +

      '<div class="home-card">' +
        "<p>这是一套<b>负向排除法</b>测评：我们不问你「喜欢什么」，" +
        "而是让你挑出<b>最不能忍</b>的日常苦差事。</p>" +
      "</div>" +

      // 会话检测：根据 localStorage 里的进度渲染不同按钮组（竖直排列，12px 间距）
      '<div class="home-cta" style="display:flex;flex-direction:column;gap:12px;">' +
        buildHomeCtaHtml(getHomeSessionInfo()) +
      "</div>" +

      '<div class="home-foot">' +
        "<span>📝 共 " + total + " 题 · 约 3 分钟（2 基础 + 5 定位 + 8 深挖 + 2 决胜）</span>" +
        "<span>🔒 所有答案仅存在你自己的浏览器里，不上传服务器</span>" +
      "</div>" +
    "</section>";

  bindHomeCtaHandlers();
}

/** 根据会话状态生成首页 CTA 按钮组 HTML（主/次按钮沿用现有 .btn 样式） */
function buildHomeCtaHtml(info) {
  if (info.mode === "resume") {
    return (
      '<button class="btn btn-primary btn-lg" id="resumeBtn">继续上次（已答 ' +
      info.answered + "/" + info.total + " 题）</button>" +
      '<button class="btn btn-outline btn-lg" id="restartBtn">重新开始</button>'
    );
  }
  if (info.mode === "done") {
    return (
      '<button class="btn btn-primary btn-lg" id="viewResultBtn">查看上次结果</button>' +
      '<button class="btn btn-outline btn-lg" id="restartBtn">重新测试</button>'
    );
  }
  // "none"：首次访问，保留原样单按钮
  return '<button class="btn btn-primary btn-lg" id="startBtn">开始测试 →</button>';
}

/** 跳到第一道未答题（不重置任何状态）——供“开始测试 / 继续上次”共用 */
function goToFirstUnanswered() {
  const firstUnanswered = App.state.answers.findIndex(function (a) {
    return a === null || a === undefined;
  });
  App.state.currentIndex = firstUnanswered === -1 ? 0 : firstUnanswered;
  location.hash = "#/quiz";
}

function bindHomeCtaHandlers() {
  const startBtn = document.getElementById("startBtn");
  if (startBtn) startBtn.addEventListener("click", goToFirstUnanswered);

  const resumeBtn = document.getElementById("resumeBtn");
  if (resumeBtn) resumeBtn.addEventListener("click", goToFirstUnanswered);

  const viewResultBtn = document.getElementById("viewResultBtn");
  if (viewResultBtn) viewResultBtn.addEventListener("click", function () {
    location.hash = "#/result";
  });

  const restartBtn = document.getElementById("restartBtn");
  if (restartBtn) restartBtn.addEventListener("click", function () {
    // 清空所有会话存储 + 重置内存状态，立即刷新为“情况 C”界面
    resetAll();
    renderHome();
  });
}

/* ==================== 分享链接：会话 <-> URL 编解码 ==================== */

function buildShareUrl() {
  const a = App.state.answers.map(function (ans) {
    if (ans === null || ans === undefined) return "x";
    if (Array.isArray(ans)) return ans.join("+");
    return String(ans);
  }).join(".");

  const o = App.state.selectedQuestions.map(function (q) { return q ? q.id : ""; }).join(",");

  const base = location.href.split("#")[0];
  return base + "#/result?a=" + encodeURIComponent(a) + "&s=" + (App.state.seed || 0) + "&o=" + encodeURIComponent(o);
}

function decodeSessionFromQuery(query) {
  const params = new URLSearchParams(query);
  const a = params.get("a");
  const s = params.get("s");
  const o = params.get("o");
  const total = App.QUIZ_LENGTH;

  if (s !== null && s !== "") App.state.seed = Number(s);

  if (o) {
    const ids = decodeURIComponent(o).split(",");
    App.state.selectedQuestions = new Array(total).fill(null).map(function (_, i) {
      const qid = ids[i];
      if (!qid) return null;
      return App.data.questions.find(function (q) { return q.id === qid; }) || null;
    });
  }

  if (a) {
    const tokens = a.split(".");
    const answers = new Array(total).fill(null);
    tokens.forEach(function (token, i) {
      if (i >= total) return;
      if (token === "x" || token === "") {
        answers[i] = null;
      } else if (token.indexOf("+") !== -1) {
        answers[i] = token.split("+").map(Number);
      } else {
        answers[i] = Number(token);
      }
    });
    App.state.answers = answers;
  }
}

document.addEventListener("DOMContentLoaded", bootstrap);

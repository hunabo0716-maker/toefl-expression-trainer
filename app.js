(() => {
  "use strict";

  const DATA = window.TOEFL_APP_DATA;
  if (!DATA?.cards?.length) throw new Error("学习数据未加载");

  const STORAGE_KEY = "toefl-expression-trainer-state-v1";
  const INTERVALS = [1, 1, 3, 7, 14, 30];
  const app = document.querySelector("#app");
  const practiceLayer = document.querySelector("#practice-layer");
  const dialog = document.querySelector("#detail-dialog");
  const pageTitle = document.querySelector("#page-title");
  const liveRegion = document.querySelector("#live-region");
  const toast = document.querySelector("#toast");
  let route = "today";
  let session = null;
  let installPrompt = null;
  let words21 = null; // 21天单词 module (separate data file and storage key)
  let cloze = null; // 阅读填词 module (separate data file and storage key)
  const ROUTES = ["today", "library", "vocab", "words", "cloze", "saved", "me"];
  const VOCAB_ROUTES = ["vocab", "words", "cloze"];
  const isPracticingAny = () => Boolean(session || words21?.isPracticing() || cloze?.isPracticing());

  const defaultState = {
    version: 1,
    dataVersion: DATA.version,
    progress: {},
    favorites: [],
    settings: {
      dailyNew: 10,
      autoDaily: true,
      examDate: "",
      weakTask: "全部",
      includeOneStar: false,
      speechRate: 0.9,
      theme: "system",
    },
    lastBackupAt: "",
  };

  function cloneDefault() {
    return JSON.parse(JSON.stringify(defaultState));
  }

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!saved || typeof saved !== "object") return cloneDefault();
      return {
        ...cloneDefault(),
        ...saved,
        settings: { ...defaultState.settings, ...(saved.settings || {}) },
        progress: saved.progress || {},
        favorites: Array.isArray(saved.favorites) ? saved.favorites : [],
      };
    } catch {
      return cloneDefault();
    }
  }

  let state = loadState();

  function saveState() {
    state.dataVersion = DATA.version;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function escapeHtml(value = "") {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function todayKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function startOfToday() {
    const value = new Date();
    value.setHours(0, 0, 0, 0);
    return value.getTime();
  }

  function daysUntilExam() {
    if (!state.settings.examDate) return null;
    const exam = new Date(`${state.settings.examDate}T23:59:59`);
    const diff = Math.ceil((exam.getTime() - Date.now()) / 86400000);
    return Number.isFinite(diff) ? diff : null;
  }

  function getProgress(id) {
    if (!state.progress[id]) {
      state.progress[id] = {
        seen: false,
        r: 0,
        p: 0,
        due: 0,
        learnedAt: "",
        lastReviewedAt: "",
        lapses: 0,
        hard: false,
        productionDates: [],
        pending: false,
        specialOn: "",
      };
    }
    return state.progress[id];
  }

  function priorityWeight(priority) {
    return priority === "★★★" ? 3 : priority === "★★" ? 2 : 1;
  }

  function dailyNewLimit() {
    if (!state.settings.autoDaily || !state.settings.examDate) return Number(state.settings.dailyNew) || 10;
    const days = daysUntilExam();
    if (!days || days <= 0) return 0;
    const remaining = DATA.cards.filter((card) => !getProgress(card.id).seen && (card.priority !== "★" || state.settings.includeOneStar)).length;
    return Math.max(1, Math.ceil(remaining / Math.max(days - 2, 1)));
  }

  function stats() {
    const now = Date.now();
    const learned = DATA.cards.filter((card) => getProgress(card.id).seen);
    // "待复习" cards (marked wrong in 专项加练) join the formal review queue even if not yet due.
    const pending = learned.filter((card) => getProgress(card.id).pending);
    const due = learned.filter((card) => getProgress(card.id).due <= now || getProgress(card.id).pending);
    const hard = learned.filter((card) => getProgress(card.id).hard);
    const usable = learned.filter((card) => getProgress(card.id).p >= 2 && getProgress(card.id).r >= 3);
    const production = learned.filter((card) => {
      const progress = getProgress(card.id);
      return progress.r >= 2 && progress.p < 2 && progress.learnedAt && todayKey(new Date(progress.learnedAt)) !== todayKey();
    });
    const todayLearned = learned.filter((card) => todayKey(new Date(getProgress(card.id).learnedAt)) === todayKey()).length;
    return { learned, due, pending, hard, usable, production, todayLearned };
  }

  function showToast(message) {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => { toast.hidden = true; }, 2400);
  }

  function announce(message) {
    liveRegion.textContent = "";
    requestAnimationFrame(() => { liveRegion.textContent = message; });
  }

  function applyTheme() {
    const setting = state.settings.theme;
    const dark = setting === "dark" || (setting === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    // Keep the browser chrome / iOS status bar in step with a manually chosen theme.
    const chrome = dark ? "#101412" : "#f6f4ee";
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute("content", chrome));
    document.querySelector("#theme-toggle")?.setAttribute("aria-pressed", String(dark));
  }

  function syncNav() {
    document.querySelectorAll(".nav-item").forEach((button) => {
      const active = button.dataset.route === route || (button.dataset.route === "vocab" && VOCAB_ROUTES.includes(route));
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    });
  }

  function setRoute(next) {
    route = ROUTES.includes(next) ? next : "today";
    syncNav();
    // #words etc. can be bookmarked; today keeps the bare URL.
    const hash = route === "today" ? "" : `#${route}`;
    if (location.hash !== hash) history.replaceState(null, "", `${location.pathname}${location.search}${hash}`);
    renderRoute();
    app.focus({ preventScroll: true });
    if (typeof window.scrollTo === "function") window.scrollTo({ top: 0, behavior: "auto" });
  }

  // Re-render while keeping keyboard focus on the same control (settings re-render the whole page).
  function preserveFocus(render) {
    const id = document.activeElement?.id;
    render();
    if (id) document.getElementById(id)?.focus({ preventScroll: true });
  }

  function renderRoute() {
    const titles = { today: "今日", library: "表达", vocab: "词汇", words: "21天单词", cloze: "阅读填词 · 解题助手", saved: "难点与收藏", me: "我的" };
    pageTitle.textContent = titles[route];
    const eyebrow = document.querySelector(".topbar .eyebrow");
    const eyebrows = {
      vocab: "21天单词 · 阅读填词",
      words: `21 个 Unit · ${words21?.count?.toLocaleString("en-US") || "2,134"} 词 · 英文认中文`,
      cloze: "Complete the Words · 练习与复盘辅助",
    };
    if (eyebrow) eyebrow.textContent = eyebrows[route] || "共同认可版 v4 · 348 条";
    if (route === "today") renderToday();
    if (route === "library") renderLibrary();
    if (route === "saved") renderSaved();
    if (route === "me") renderMe();
    if (route === "words") {
      if (words21) words21.render(); else app.innerHTML = `<div class="card empty">21天单词数据未加载，请联网刷新一次。</div>`;
      addVocabBack();
    }
    if (route === "cloze") {
      if (cloze) cloze.render(); else app.innerHTML = `<div class="card empty">阅读填词数据未加载，请联网刷新一次。</div>`;
      addVocabBack();
    }
    if (route === "vocab") renderVocab();
  }

  function addVocabBack() {
    app.insertAdjacentHTML("afterbegin", `<button class="button ghost vocab-back" id="vocab-back" type="button"><span aria-hidden="true">‹</span> 词汇</button>`);
    document.querySelector("#vocab-back").addEventListener("click", () => setRoute("vocab"));
  }

  function vocabCards() {
    return `${cloze ? cloze.entryCard() : ""}${words21 ? words21.entryCard() : ""}`;
  }

  function bindVocabCards() {
    document.querySelector("#w21-entry")?.addEventListener("click", () => setRoute("words"));
    document.querySelector("#cz-entry")?.addEventListener("click", () => setRoute("cloze"));
  }

  function renderVocab() {
    app.innerHTML = `
      <div class="stack">
        <section class="card"><h2>词汇</h2><p class="small muted" style="margin:6px 0 0">阅读填词 · 解题助手：做题卡住时一步步提示，做完把错题录进来按类型补练。21天单词练英文认中文。两者进度分开保存。</p></section>
        <div class="mode-grid vocab-grid">${vocabCards()}</div>
      </div>`;
    bindVocabCards();
  }

  function renderToday() {
    const current = stats();
    const limit = dailyNewLimit();
    const newRemaining = Math.max(0, limit - current.todayLearned);
    const productionCount = Math.min(5, current.production.length);
    const examDays = daysUntilExam();
    const backlog = current.due.length > 80;
    const total = current.due.length + newRemaining + productionCount;
    app.innerHTML = `
      <div class="stack">
        ${isIosBrowserMode() ? `<div class="notice"><strong>建议先添加到主屏幕</strong><p class="small">iPhone 的 Safari 与主屏幕应用可能不共用进度。先点分享，再选“添加到主屏幕”，之后从图标开始学习。</p></div>` : ""}
        ${backlog ? `<div class="notice"><strong>复习积压 ${current.due.length} 条</strong><p class="small">系统会先安排待复习、三星和逾期更久的条目。可以分段完成，随时退出，进度即时保存。</p></div>` : ""}
        <section class="hero-card">
          <p class="muted small">默认静音 · 随时退出，进度即时保存</p>
          <div class="hero-number">${total}</div>
          <p class="muted">${current.due.length} 复习 · ${newRemaining} 新学 · ${productionCount} 运用</p>
          <button class="button warm full hero-start" id="start-session" type="button">开始今日智能训练</button>
        </section>
        <section aria-labelledby="special-title">
          <div class="section-head"><h2 id="special-title">专项加练</h2><span class="small muted">每次 10 题 · 用于加练，不改变正式进度</span></div>
          <div class="mode-grid">${Object.keys(SPECIAL_MODES).map(modeCard).join("")}</div>
        </section>
        ${words21 || cloze ? `<section aria-labelledby="vocab-title"><div class="section-head"><h2 id="vocab-title">词汇</h2><span class="small muted">进度独立保存</span></div><div class="mode-grid vocab-grid">${vocabCards()}</div></section>` : ""}
        <section class="grid-2">
          <div class="card metric"><span class="metric-label">已学</span><strong class="metric-value">${current.learned.length}<small> / 348</small></strong></div>
          <div class="card metric"><span class="metric-label">真正会用</span><strong class="metric-value">${current.usable.length}</strong></div>
        </section>
        <section class="card">
          <div class="section-head"><h2>今日安排</h2><span class="tag">${examDays === null ? "未设考试日期" : examDays >= 0 ? `距考试 ${examDays} 天` : "考试日期已过"}</span></div>
          <div class="stack">
            ${queuePreviewRow("到期复习", current.due.length, current.pending.length ? `含待复习 ${current.pending.length} 条，优先安排` : "按优先级与逾期时间排序")}
            ${queuePreviewRow("新表达", newRemaining, state.settings.autoDaily && state.settings.examDate ? `按剩余天数自动：${limit} 条/日` : `当前：${limit} 条/日`)}
            ${queuePreviewRow("情境运用", productionCount, "会认但还不会用")}
          </div>
        </section>
        <section class="card">
          <div class="section-head"><h2>掌握进度</h2><span class="small muted">回忆与运用分开计算</span></div>
          <div class="progress-track" role="progressbar" aria-label="已学进度" aria-valuemin="0" aria-valuemax="348" aria-valuenow="${current.learned.length}"><div class="progress-fill" style="width:${(current.learned.length / 348) * 100}%"></div></div>
          <p class="small muted" style="margin:10px 0 0">“会用”需要回忆达到 3 级，并在两个不同日期的今日训练中完成运用自查。专项加练不计入。</p>
        </section>
      </div>`;
    document.querySelector("#start-session").addEventListener("click", () => startSession());
    document.querySelectorAll("[data-special]").forEach((button) => button.addEventListener("click", () => startSpecial(button.dataset.special)));
    bindVocabCards();
  }

  function queuePreviewRow(label, value, note) {
    return `<div class="library-meta"><div><strong>${escapeHtml(label)}</strong><div class="small muted">${escapeHtml(note)}</div></div><strong>${value}</strong></div>`;
  }

  // ---- Expression groups decide which question types fit a card ----
  function cardGroup(card) {
    if (card.type === "单词") return "word";
    if (["句型框架", "句型"].includes(card.type)) return "frame";
    if (["连接语", "口语块"].includes(card.type)) return "connector";
    return "phrase"; // 搭配、短语、短语动词、介词、名词短语、搭配 / 习语
  }

  function choiceKind(card) {
    const group = cardGroup(card);
    if ((group === "frame" || group === "connector") && card.questions.functionChoice) return "function";
    if (card.questions.meaningChoice) return "meaning";
    return card.questions.functionChoice ? "function" : "recall";
  }

  function recallKind(card) {
    return cardGroup(card) === "word" && card.questions.typed ? "typed" : "recall";
  }

  // 专项加练: practice only. Never changes r / p / due; mistakes only flag the card as 待复习.
  const SPECIAL_MODES = {
    choice: { label: "选择辨义", desc: "选意思或功能", eligible: (card) => Boolean(card.questions.meaningChoice || card.questions.functionChoice), kind: choiceKind },
    recall: { label: "主动回忆", desc: "单词拼写，其余先想后自评", eligible: () => true, kind: recallKind },
    structure: { label: "补全结构", desc: "只练有合格挖空的表达", eligible: (card) => Boolean(card.questions.cloze), kind: () => "structure" },
    production: { label: "情境运用", desc: "按题型写或说一句并自查", eligible: () => true, kind: () => "production" },
  };
  const SPECIAL_SIZE = 10;

  function specialPool(mode) {
    const today = todayKey();
    const now = Date.now();
    return DATA.cards
      .filter((card) => { const progress = getProgress(card.id); return progress.seen && progress.specialOn !== today && SPECIAL_MODES[mode].eligible(card); })
      .sort((a, b) => {
        const pa = getProgress(a.id); const pb = getProgress(b.id);
        return Number(Boolean(pb.pending)) - Number(Boolean(pa.pending)) ||
          Number(pb.due <= now) - Number(pa.due <= now) ||
          Number(pb.hard) - Number(pa.hard) ||
          pb.lapses - pa.lapses ||
          pa.r - pb.r ||
          priorityWeight(b.priority) - priorityWeight(a.priority) ||
          a.id.localeCompare(b.id);
      });
  }

  function modeCard(mode) {
    const config = SPECIAL_MODES[mode];
    const count = specialPool(mode).length;
    const learnedAny = DATA.cards.some((card) => getProgress(card.id).seen);
    const learnedEligible = DATA.cards.some((card) => getProgress(card.id).seen && config.eligible(card));
    const reason = !learnedAny ? "先完成一次今日训练" : !learnedEligible ? "已学卡中暂无合格题" : "今天已练完";
    return `<button class="mode-card" type="button" id="special-${mode}" data-special="${mode}" ${count ? "" : "disabled"} aria-describedby="special-${mode}-count">
      <strong>${escapeHtml(config.label)}</strong>
      <span class="small muted">${escapeHtml(config.desc)}</span>
      <span class="mode-count" id="special-${mode}-count">${count ? `可练 ${count}` : escapeHtml(reason)}</span>
    </button>`;
  }

  const libraryUi = { search: "", task: "全部", priority: "全部", type: "全部" };

  function renderLibrary() {
    const types = [...new Set(DATA.cards.map((card) => card.type))].sort();
    app.innerHTML = `
      <div class="stack">
        <section class="filters" aria-label="词库筛选">
          <div class="field search"><label for="library-search">搜索英文、中文、功能或用法</label><input id="library-search" type="search" enterkeyhint="search" autocomplete="off" value="${escapeHtml(libraryUi.search)}" placeholder="例如 issue、请求、介词" /></div>
          ${selectField("task-filter", "题型", ["全部", "邮件", "学术讨论", "虚拟面试"], libraryUi.task)}
          ${selectField("priority-filter", "优先级", ["全部", "★★★", "★★", "★"], libraryUi.priority)}
          ${selectField("type-filter", "表达类型", ["全部", ...types], libraryUi.type)}
        </section>
        <div class="section-head"><h2 id="library-count" aria-live="polite"></h2><span class="small muted">点开查看 14 字段详情</span></div>
        <section class="library-list" id="library-results" aria-labelledby="library-count"></section>
      </div>`;
    renderLibraryResults();
    const search = document.querySelector("#library-search");
    // Only the result list is re-rendered, so the input (and any pinyin IME composition) is never replaced.
    search.addEventListener("input", (event) => { if (event.isComposing) return; libraryUi.search = search.value; renderLibraryResults(); });
    search.addEventListener("compositionend", () => { libraryUi.search = search.value; renderLibraryResults(); });
    search.addEventListener("keydown", (event) => { if (event.key === "Enter") search.blur(); });
    document.querySelector("#task-filter").addEventListener("change", (event) => { libraryUi.task = event.target.value; renderLibraryResults(); });
    document.querySelector("#priority-filter").addEventListener("change", (event) => { libraryUi.priority = event.target.value; renderLibraryResults(); });
    document.querySelector("#type-filter").addEventListener("change", (event) => { libraryUi.type = event.target.value; renderLibraryResults(); });
    document.querySelector("#library-results").addEventListener("click", (event) => {
      const button = event.target.closest("[data-card-id]");
      if (button) openDetail(button.dataset.cardId);
    });
  }

  function renderLibraryResults() {
    const query = libraryUi.search.trim().toLowerCase();
    const filtered = DATA.cards.filter((card) => {
      const haystack = `${card.term} ${card.meaning} ${card.function} ${card.tip}`.toLowerCase();
      return (!query || haystack.includes(query)) &&
        (libraryUi.task === "全部" || card.tasks.includes(libraryUi.task)) &&
        (libraryUi.priority === "全部" || card.priority === libraryUi.priority) &&
        (libraryUi.type === "全部" || card.type === libraryUi.type);
    });
    document.querySelector("#library-count").textContent = `${filtered.length} 条`;
    document.querySelector("#library-results").innerHTML = filtered.map(libraryItem).join("") || `<div class="empty">没有匹配的表达</div>`;
  }

  function selectField(id, label, values, selected, labels = {}) {
    return `<div class="field"><label for="${id}">${escapeHtml(label)}</label><select id="${id}">${values.map((value) => `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>${escapeHtml(labels[value] || value)}</option>`).join("")}</select></div>`;
  }

  function libraryItem(card) {
    const progress = getProgress(card.id);
    return `<button class="library-item" type="button" data-card-id="${card.id}">
      <div class="library-meta"><span class="tag">${escapeHtml(card.tasks.join(" · "))}</span><span class="tag-group">${progress.pending ? `<span class="tag pending">待复习</span>` : ""}<span class="tag priority">${card.priority}</span></span></div>
      <strong lang="en">${escapeHtml(card.term)}</strong>
      <p>${escapeHtml(card.meaning)}</p>
      <div class="small muted" style="margin-top:9px">${escapeHtml(card.function)} · 回忆 ${progress.r}/5 · 产出 ${progress.p}/2</div>
    </button>`;
  }

  function renderSaved() {
    const favorites = DATA.cards.filter((card) => state.favorites.includes(card.id));
    const hard = DATA.cards.filter((card) => getProgress(card.id).hard);
    const pending = DATA.cards.filter((card) => getProgress(card.id).pending);
    app.innerHTML = `
      <div class="stack">
        <section>
          <div class="section-head"><h2>待复习 ${pending.length}</h2><span class="small muted">专项答错或选“忘记”，下次今日训练优先</span></div>
          <div class="library-list">${pending.map(libraryItem).join("") || `<div class="card empty">没有待复习条目</div>`}</div>
        </section>
        <section>
          <div class="section-head"><h2>难点 ${hard.length}</h2><span class="small muted">累计忘记 4 次</span></div>
          <div class="library-list">${hard.map(libraryItem).join("") || `<div class="card empty">还没有难点条目</div>`}</div>
        </section>
        <section>
          <div class="section-head"><h2>收藏 ${favorites.length}</h2><span class="small muted">随时单独练习</span></div>
          <div class="library-list">${favorites.map(libraryItem).join("") || `<div class="card empty">在词库详情中点“收藏”</div>`}</div>
        </section>
      </div>`;
    document.querySelectorAll("[data-card-id]").forEach((button) => button.addEventListener("click", () => openDetail(button.dataset.cardId)));
  }

  function renderMe() {
    const current = stats();
    const lastBackup = state.lastBackupAt ? new Date(state.lastBackupAt).toLocaleDateString("zh-CN") : "尚未备份";
    app.innerHTML = `
      <div class="stack">
        <section class="grid-2">
          <div class="card metric"><span class="metric-label">回忆 3 级以上</span><strong class="metric-value">${current.learned.filter((card) => getProgress(card.id).r >= 3).length}</strong></div>
          <div class="card metric"><span class="metric-label">会用</span><strong class="metric-value">${current.usable.length}</strong></div>
        </section>
        <section class="card stack">
          <div><h2>学习设置</h2><p class="small muted">考试日期可选。填写后会自动估算每日新学量。</p></div>
          <div class="field"><label for="exam-date">考试日期</label><input id="exam-date" type="date" value="${escapeHtml(state.settings.examDate)}" /></div>
          <label class="checkitem"><input id="auto-daily" type="checkbox" ${state.settings.autoDaily ? "checked" : ""} /><span><strong>按考试日期自动计算</strong><br><span class="small muted">当前建议 ${dailyNewLimit()} 条/日</span></span></label>
          <div class="field"><label for="daily-new">每日新学量</label><input id="daily-new" type="number" min="1" max="80" value="${state.settings.dailyNew}" ${state.settings.autoDaily && state.settings.examDate ? "disabled" : ""} /></div>
          ${selectField("weak-task", "优先题型", ["全部", "邮件", "学术讨论", "虚拟面试"], state.settings.weakTask)}
          <label class="checkitem"><input id="include-one-star" type="checkbox" ${state.settings.includeOneStar ? "checked" : ""} /><span><strong>把一星表达加入自动新学</strong><br><span class="small muted">一星默认只在词库中选学</span></span></label>
          ${selectField("theme-select", "外观", ["system", "light", "dark"], state.settings.theme, { system: "跟随系统", light: "浅色", dark: "深色" })}
        </section>
        <section class="card stack">
          <div><h2>可选朗读</h2><p class="small muted">训练全程默认静音，不会自动发声。只有新学卡和词库详情里有“可选：听例句”，只读完整例句。${hasEnglishVoice() ? "" : "此设备暂未检测到英文语音，按钮会自动隐藏。"}</p></div>
          <div class="field"><label for="speech-rate">例句朗读速度 ${state.settings.speechRate}×</label><input id="speech-rate" type="range" min="0.6" max="1.2" step="0.1" value="${state.settings.speechRate}" aria-valuetext="${state.settings.speechRate} 倍" /></div>
        </section>
        <section class="card stack">
          <div><h2>安装与数据</h2><p class="small muted">数据仅保存在当前设备。上次备份：${escapeHtml(lastBackup)}</p></div>
          <button class="button full" id="install-app" type="button" ${isStandalone() ? "disabled" : ""}>${isStandalone() ? "已从主屏幕打开" : "安装到主屏幕"}</button>
          <div class="button-row"><button class="button secondary" id="export-data" type="button">导出备份</button><input id="import-data" class="sr-only file-input" type="file" accept="application/json,.json" /><label class="button secondary" for="import-data">导入备份</label></div>
          <button class="button danger full" id="reset-data" type="button">清除表达进度（348 条）</button>
          <button class="button danger full" id="reset-words21" type="button" ${words21 ? "" : "disabled"}>清除 21天单词进度</button>
          <button class="button danger full" id="reset-cloze" type="button" ${cloze ? "" : "disabled"}>清除阅读填词进度</button>
          <p class="small muted">数据版本 ${escapeHtml(DATA.version)} · ${DATA.cards.length} 条。Safari 与主屏幕应用的存储可能分开，请固定从主屏幕图标进入。</p>
        </section>
      </div>`;
    bindSettings();
  }

  function bindSettings() {
    const rerender = () => { saveState(); preserveFocus(renderMe); };
    document.querySelector("#exam-date").addEventListener("change", (event) => { state.settings.examDate = event.target.value; rerender(); });
    document.querySelector("#auto-daily").addEventListener("change", (event) => { state.settings.autoDaily = event.target.checked; rerender(); });
    document.querySelector("#daily-new").addEventListener("change", (event) => { state.settings.dailyNew = Math.min(80, Math.max(1, Number(event.target.value) || 10)); rerender(); });
    document.querySelector("#weak-task").addEventListener("change", (event) => { state.settings.weakTask = event.target.value; rerender(); });
    document.querySelector("#include-one-star").addEventListener("change", (event) => { state.settings.includeOneStar = event.target.checked; rerender(); });
    document.querySelector("#theme-select").addEventListener("change", (event) => { state.settings.theme = event.target.value; applyTheme(); rerender(); });
    document.querySelector("#speech-rate").addEventListener("input", (event) => { document.querySelector('label[for="speech-rate"]').textContent = `例句朗读速度 ${event.target.value}×`; });
    document.querySelector("#speech-rate").addEventListener("change", (event) => { state.settings.speechRate = Number(event.target.value); rerender(); });
    document.querySelector("#install-app").addEventListener("click", installApp);
    document.querySelector("#export-data").addEventListener("click", exportData);
    document.querySelector("#import-data").addEventListener("change", importData);
    document.querySelector("#reset-data").addEventListener("click", () => {
      if (!confirm("确定清除 348 条表达的学习进度、收藏和设置吗？21天单词和阅读填词不受影响。导出备份后仍可恢复。")) return;
      state = cloneDefault();
      saveState();
      applyTheme();
      renderMe();
      showToast("表达进度已清除");
    });
    document.querySelector("#reset-words21").addEventListener("click", () => {
      if (!words21 || !confirm("确定清除 21天单词的全部进度和统计吗？348 条表达不受影响。导出备份后仍可恢复。")) return;
      words21.reset();
      renderMe();
      showToast("21天单词进度已清除");
    });
    document.querySelector("#reset-cloze").addEventListener("click", () => {
      if (!cloze || !confirm("确定清除阅读填词的全部进度、错词和统计吗？表达和 21天单词不受影响。导出备份后仍可恢复。")) return;
      cloze.reset();
      renderMe();
      showToast("阅读填词进度已清除");
    });
  }

  function openDetail(id) {
    const card = DATA.cards.find((item) => item.id === id);
    if (!card) return;
    const progress = getProgress(id);
    const favorite = state.favorites.includes(id);
    dialog.dataset.cardId = id;
    dialog.setAttribute("aria-labelledby", "detail-title");
    dialog.innerHTML = `<div class="detail-body">
      <div class="library-meta"><span class="tag">${card.id} · ${escapeHtml(card.tasks.join(" · "))}</span><span class="tag priority">${card.priority}</span></div>
      <h2 class="practice-term" id="detail-title" lang="en" style="margin-top:16px">${escapeHtml(card.term)}</h2>
      <p class="practice-meaning">${escapeHtml(card.meaning)}</p>
      <p class="example" lang="en">${escapeHtml(card.example)}</p>
      ${speakButton()}
      <dl class="detail-grid">
        ${detailRow("功能", card.function)}${detailRow("表达类型 / 语域", `${card.type} · ${card.register}`)}${detailRow("用法提示", card.tip)}${detailRow("证据", `${card.source}；${card.coverage}；${card.evidence}`)}${detailRow("优先级理由", card.priorityReason)}${detailRow("学习进度", `回忆 ${progress.r}/5 · 运用 ${progress.p}/2 · 忘记 ${progress.lapses} 次${progress.pending ? " · 待复习" : ""}`)}
      </dl>
      <div class="detail-actions button-row"><button class="button secondary" id="close-detail" type="button">关闭</button><button class="button secondary" id="favorite-detail" type="button" aria-pressed="${favorite}">${favorite ? "取消收藏" : "收藏"}</button><button class="button" id="practice-detail" type="button">${progress.seen ? "加练这一条" : "学这一条"}</button></div>
    </div>`;
    dialog.showModal();
    dialog.querySelector(".detail-body").scrollTop = 0;
    document.querySelector("#close-detail").focus({ preventScroll: true });
    document.querySelector("#close-detail").addEventListener("click", () => dialog.close());
    bindSpeakButton(dialog, card);
    document.querySelector("#favorite-detail").addEventListener("click", () => {
      if (favorite) state.favorites = state.favorites.filter((value) => value !== id); else state.favorites.push(id);
      saveState(); dialog.close(); renderRoute(); showToast(favorite ? "已取消收藏" : "已收藏");
    });
    document.querySelector("#practice-detail").addEventListener("click", () => { dialog.close(); startSingle(card); });
  }

  function detailRow(term, value) {
    return `<div class="detail-row"><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(value)}</dd></div>`;
  }

  // ---- Sessions ----
  // smart   = 今日智能训练: the only flow that changes r / p / due (items carry formal: true)
  // special = 专项加练: practice only; mistakes flag 待复习
  // single  = 词库“学/加练这一条”: learning an unseen card is formal, re-practising a seen card is not
  function startSession() {
    const current = stats();
    const due = [...current.due].sort((a, b) => {
      const pa = getProgress(a.id); const pb = getProgress(b.id);
      return Number(Boolean(pb.pending)) - Number(Boolean(pa.pending)) ||
        priorityWeight(b.priority) - priorityWeight(a.priority) || pa.due - pb.due || Number(pb.hard) - Number(pa.hard);
    }).map((card) => ({ card, kind: reviewKind(card), formal: true }));
    const remainingNew = Math.max(0, dailyNewLimit() - current.todayLearned);
    const newCards = DATA.cards
      .filter((card) => !getProgress(card.id).seen && (card.priority !== "★" || state.settings.includeOneStar))
      .sort((a, b) => {
        const weakA = state.settings.weakTask !== "全部" && a.tasks.includes(state.settings.weakTask) ? 1 : 0;
        const weakB = state.settings.weakTask !== "全部" && b.tasks.includes(state.settings.weakTask) ? 1 : 0;
        return priorityWeight(b.priority) - priorityWeight(a.priority) || weakB - weakA || a.id.localeCompare(b.id);
      })
      .slice(0, remainingNew)
      .map((card) => ({ card, kind: "intro", formal: true }));
    const production = current.production
      .filter((card) => !getProgress(card.id).productionDates.includes(todayKey()))
      .slice(0, 5)
      .map((card) => ({ card, kind: "production", formal: true }));
    const queue = [...due, ...newCards, ...production];
    if (!queue.length) { showToast("今日计划已完成，可以做专项加练"); return; }
    beginSession(queue, "smart");
  }

  function startSpecial(mode) {
    const config = SPECIAL_MODES[mode];
    if (!config) return;
    const cards = specialPool(mode).slice(0, SPECIAL_SIZE);
    if (!cards.length) { showToast("这个专项今天没有可练的卡"); return; }
    beginSession(cards.map((card) => ({ card, kind: config.kind(card), formal: false, special: true })), "special", config.label);
  }

  function startSingle(card) {
    const seen = getProgress(card.id).seen;
    beginSession([{ card, kind: seen ? reviewKind(card) : "intro", formal: !seen }], seen ? "single" : "smart");
  }

  function beginSession(queue, mode, label = "") {
    session = { queue, index: 0, mode, label, startedAt: Date.now(), answerShown: false };
    openPracticeLayer();
    renderPractice();
  }

  let practiceOpener = null;
  const appShell = document.querySelector("#app-shell");

  function openPracticeLayer() {
    practiceOpener = document.activeElement;
    practiceLayer.hidden = false;
    document.body.classList.add("is-practicing");
    appShell.inert = true; // keeps Tab / screen readers inside the full-screen card
  }

  function closePracticeLayer() {
    practiceLayer.hidden = true;
    practiceLayer.innerHTML = "";
    document.body.classList.remove("is-practicing");
    appShell.inert = false;
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  }

  function restoreFocusAfterPractice() {
    const target = practiceOpener?.id ? document.getElementById(practiceOpener.id) : null;
    (target && !target.disabled ? target : app).focus({ preventScroll: true });
    practiceOpener = null;
  }

  // Adaptive route by expression group and recall level (L1 choice → L2/L3 structure / recall).
  function reviewKind(card) {
    const r = getProgress(card.id).r;
    const group = cardGroup(card);
    if (r <= 1) return choiceKind(card);
    if (group === "word") return recallKind(card);
    if (r === 2 && group !== "connector" && card.questions.cloze) return "structure";
    return "recall";
  }

  function renderPractice() {
    if (!session || session.index >= session.queue.length) { finishSession(); return; }
    session.answerShown = false;
    const item = session.queue[session.index];
    const percent = Math.round((session.index / session.queue.length) * 100);
    const badge = session.mode === "special" ? `<p class="practice-badge">专项加练 · ${escapeHtml(session.label)} · 不改变正式进度</p>`
      : session.mode === "single" ? `<p class="practice-badge">加练 · 不改变正式进度</p>` : "";
    practiceLayer.innerHTML = `<div class="practice-shell">
      <div class="practice-top"><button class="icon-button" id="exit-practice" type="button" aria-label="退出练习"><span aria-hidden="true">×</span></button><div class="progress-track" role="progressbar" aria-label="练习进度" aria-valuemin="0" aria-valuemax="${session.queue.length}" aria-valuenow="${session.index}" aria-valuetext="第 ${session.index + 1} 项，共 ${session.queue.length} 项"><div class="progress-fill" style="width:${percent}%"></div></div><span class="small muted practice-count" aria-hidden="true">${session.index + 1}/${session.queue.length}</span></div>
      ${badge}
      <section class="practice-card" id="practice-card" tabindex="-1" aria-live="off"></section>
      <div class="practice-actions" id="practice-actions"></div>
    </div>`;
    practiceLayer.scrollTop = 0;
    document.querySelector("#exit-practice").addEventListener("click", exitPractice);
    const renderers = { intro: renderIntro, meaning: renderMeaning, function: renderFunction, recall: renderRecall, typed: renderTyped, structure: renderStructure, production: renderProduction };
    (renderers[item.kind] || renderRecall)(item);
    // Move focus to the new card unless a renderer already focused an input (e.g. spelling).
    const area = document.querySelector("#practice-card");
    if (!area.contains(document.activeElement)) area.focus({ preventScroll: true });
  }

  function currentItem() {
    return session?.queue[session.index];
  }

  function kbd(key) {
    return `<span class="kbd" aria-hidden="true">${key}</span>`;
  }

  function revealInView(element) {
    element.setAttribute("tabindex", "-1");
    element.focus({ preventScroll: true });
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }

  // Enter in a single-line answer field submits it, like tapping the primary button.
  function submitOnEnter(input, buttonSelector) {
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      document.querySelector(buttonSelector)?.click();
    });
  }

  function normalizeAnswer(value) {
    return String(value).normalize("NFKC").toLowerCase().replace(/[’‘`]/g, "'").replace(/[.,!?;:"“”]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function shuffled(values) {
    const copy = [...values];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function renderIntro({ card }) {
    const area = document.querySelector("#practice-card");
    area.innerHTML = `<p class="practice-kicker">新学 · 先看懂</p><h2 class="practice-term" lang="en">${escapeHtml(card.term)}</h2><p class="practice-meaning">${escapeHtml(card.meaning)}</p><p class="example" lang="en">${escapeHtml(card.example)}</p>${speakButton()}<div class="answer-panel"><strong>用法提示</strong><p>${escapeHtml(card.tip)}</p><span class="tag">${escapeHtml(card.register)} · ${escapeHtml(card.type)}</span></div>`;
    bindSpeakButton(area, card);
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="intro-next" type="button">记下了，稍后考我</button>`;
    document.querySelector("#intro-next").addEventListener("click", () => {
      const progress = getProgress(card.id);
      progress.seen = true;
      progress.learnedAt ||= new Date().toISOString();
      progress.due = Date.now();
      // Same-day consolidation: recall, then structure. Ratings on the learning day cap r at 1 (see rateFormal).
      const recallAt = Math.min(session.queue.length, session.index + 4);
      session.queue.splice(recallAt, 0, { card, kind: recallKind(card), formal: true });
      const structureAt = Math.min(session.queue.length, recallAt + 3);
      const second = card.questions.cloze && cardGroup(card) !== "connector" ? "structure" : choiceKind(card);
      session.queue.splice(structureAt, 0, { card, kind: second, formal: true });
      saveState(); nextPractice();
    });
  }

  function renderMeaning({ card }) {
    renderChoice(card, "选择辨义 · 选意思", "这条表达最接近哪个意思？", card.questions.meaningChoice, card.meaning);
  }

  function renderFunction({ card }) {
    renderChoice(card, "选择辨义 · 选功能", "这条表达主要完成什么交际功能？", card.questions.functionChoice, card.function);
  }

  function renderChoice(card, kicker, question, data, answer) {
    if (!data) { renderRecall({ card }); return; }
    // Options are reshuffled on every showing so position can't be memorised.
    const options = shuffled(data.options);
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">${kicker}</p><p class="practice-prompt" id="choice-question">${question}</p><h2 class="practice-term" lang="en">${escapeHtml(card.term)}</h2><div class="option-list" role="group" aria-labelledby="choice-question">${options.map((option) => `<button class="option" type="button" data-option="${escapeHtml(option)}">${escapeHtml(option)}</button>`).join("")}</div><div id="choice-feedback" class="answer-panel" hidden><strong id="choice-result">正确答案</strong><p>${escapeHtml(answer)}</p><p class="small muted">${escapeHtml(card.tip)}</p></div>`;
    document.querySelector("#practice-actions").innerHTML = `<p class="small muted" style="text-align:center;margin:0">选一个答案</p>`;
    document.querySelectorAll(".option").forEach((button) => button.addEventListener("click", () => {
      const correct = button.dataset.option === answer;
      document.querySelectorAll(".option").forEach((optionButton) => {
        optionButton.disabled = true;
        optionButton.classList.toggle("correct", optionButton.dataset.option === answer);
      });
      if (!correct) button.classList.add("wrong");
      button.setAttribute("aria-describedby", "choice-result");
      document.querySelector("#choice-result").textContent = correct ? "选择正确" : "选错了，正确答案是";
      document.querySelector("#choice-feedback").hidden = false;
      revealInView(document.querySelector("#choice-feedback"));
      announce(correct ? "选择正确" : "选择不正确，已显示答案");
      showRatings(card, { objective: true, correct });
    }));
  }

  function renderRecall({ card }) {
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">主动回忆 · 先想再看</p><p class="practice-prompt">看到中文，先在心里说出或写出英文表达。</p><h2 class="practice-meaning">${escapeHtml(card.meaning)}</h2><textarea id="recall-answer" lang="en" rows="2" autocapitalize="none" spellcheck="false" aria-label="你的英文表达（可选）" placeholder="可选：写下来；也可以只在心里想"></textarea><div id="recall-reveal" class="answer-panel" hidden><h3 class="practice-term" lang="en">${escapeHtml(card.term)}</h3><p class="example" lang="en">${escapeHtml(card.example)}</p><p class="small muted">${escapeHtml(card.tip)}</p></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="reveal-answer" type="button">显示答案 ${kbd("空格")}</button>`;
    document.querySelector("#reveal-answer").addEventListener("click", () => {
      document.querySelector("#recall-reveal").hidden = false;
      document.querySelector("#recall-answer").blur();
      showRatings(card, { objective: false });
      revealInView(document.querySelector("#recall-reveal"));
      announce("答案已显示，请比较后评分");
    });
  }

  function renderTyped({ card }) {
    const accepted = card.questions.typed?.accepted || [];
    if (!accepted.length) { renderRecall({ card }); return; }
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">主动回忆 · 拼写</p><p class="practice-prompt">根据中文输入一个对应的英文词${accepted.length > 1 ? "（写出其中任意一个即可）" : ""}。</p><h2 class="practice-meaning">${escapeHtml(card.meaning)}</h2><input id="typed-answer" lang="en" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" aria-label="输入英文单词" placeholder="输入英文单词" /><div id="typed-feedback" class="answer-panel" hidden></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="check-typed" type="button">核对</button>`;
    const input = document.querySelector("#typed-answer"); input.focus({ preventScroll: true });
    submitOnEnter(input, "#check-typed");
    document.querySelector("#check-typed").addEventListener("click", () => {
      if (input.value.trim() === "") { showToast("先输入答案"); return; }
      const correct = accepted.some((answer) => normalizeAnswer(answer) === normalizeAnswer(input.value));
      input.readOnly = true;
      const feedback = document.querySelector("#typed-feedback");
      feedback.hidden = false;
      feedback.innerHTML = `<strong>${correct ? "拼写正确" : "不正确"}</strong>${correct ? "" : `<p class="small muted">你的答案：<span lang="en">${escapeHtml(input.value.trim())}</span></p>`}<p class="practice-term" lang="en">${escapeHtml(card.term)}</p><p class="small muted">${escapeHtml(card.tip)}</p>`;
      announce(correct ? "拼写正确" : "拼写不正确，已显示正确表达");
      showRatings(card, { objective: true, correct });
      input.blur();
      revealInView(feedback);
    });
  }

  function renderStructure({ card }) {
    const cloze = card.questions.cloze;
    if (!cloze) { renderRecall({ card }); return; }
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">补全结构</p><p class="practice-prompt">补全原创例句中的目标表达。</p><h2 class="practice-meaning" lang="en">${escapeHtml(cloze.prompt)}</h2><input id="cloze-answer" lang="en" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" aria-label="输入缺失部分" placeholder="输入缺失部分" /><div id="cloze-feedback" class="answer-panel" hidden></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="reveal-cloze" type="button">核对</button>`;
    const input = document.querySelector("#cloze-answer");
    submitOnEnter(input, "#reveal-cloze");
    document.querySelector("#reveal-cloze").addEventListener("click", () => {
      if (input.value.trim() === "") { showToast("先输入缺失部分"); input.focus(); return; }
      const correct = normalizeAnswer(input.value) === normalizeAnswer(cloze.answer);
      input.readOnly = true;
      const feedback = document.querySelector("#cloze-feedback");
      feedback.hidden = false;
      feedback.innerHTML = `<strong>${correct ? "结构正确" : "不正确"}</strong>${correct ? "" : `<p class="small muted">你的答案：<span lang="en">${escapeHtml(input.value.trim())}</span></p>`}<p class="practice-term" lang="en">${escapeHtml(cloze.answer)}</p><p class="small muted">${escapeHtml(card.tip)}</p>`;
      input.blur();
      showRatings(card, { objective: true, correct });
      revealInView(feedback);
      announce(correct ? "结构正确" : "结构不正确，已显示答案");
    });
  }

  function findTemplate(card) {
    const candidates = DATA.productionTemplates.filter((template) =>
      template.tasks.some((task) => card.tasks.includes(task)) &&
      (template.functions.includes("*") || template.functions.some((value) => card.function.includes(value) || value.includes(card.function))),
    );
    if (candidates.length) return candidates[Math.abs(hashCode(card.id)) % candidates.length];
    return DATA.productionTemplates.find((template) => template.tasks.some((task) => card.tasks.includes(task))) || DATA.productionTemplates[0];
  }

  function hashCode(text) {
    let value = 0;
    for (const char of text) value = ((value << 5) - value + char.charCodeAt(0)) | 0;
    return value;
  }

  function renderProduction(item) {
    const { card } = item;
    const template = findTemplate(card);
    const seeds = template.seeds?.length ? template.seeds : ["这个情境"];
    const seed = seeds[Math.abs(hashCode(card.id)) % seeds.length];
    const zh = template.zh.replaceAll("{term}", card.term).replaceAll("{seed}", seed);
    const en = template.en.replaceAll("{term}", card.term).replaceAll("{seed}", seed);
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">情境运用</p><span class="tag">${escapeHtml(template.tasks.join(" · "))}</span><h2 style="margin-top:14px">${escapeHtml(zh)}</h2><p class="small muted" lang="en">${escapeHtml(en)}</p><div class="notice"><strong>必须使用</strong><p class="practice-term" lang="en" style="font-size:1.25rem;margin:8px 0 0">${escapeHtml(card.term)}</p></div><textarea id="production-answer" lang="en" rows="3" autocapitalize="sentences" aria-label="你的句子" placeholder="写一句，或在心里说完后记下关键词"></textarea><div id="production-review" class="answer-panel" hidden><p class="example" lang="en">${escapeHtml(card.example)}</p><div class="checklist" role="group" aria-label="自查清单">${template.checks.map((check, index) => `<label class="checkitem"><input type="checkbox" data-check="${index}" /><span>${escapeHtml(check)}</span></label>`).join("")}<label class="checkitem"><input type="checkbox" data-check="term" /><span>我确实使用了目标表达</span></label><label class="checkitem"><input type="checkbox" data-check="structure" /><span>介词、动词形式和句子结构正确</span></label><label class="checkitem"><input type="checkbox" data-check="register" /><span>语气和情境相符</span></label></div></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="review-production" type="button">对照并自查</button>`;
    document.querySelector("#review-production").addEventListener("click", () => {
      document.querySelector("#production-review").hidden = false;
      document.querySelector("#production-answer").blur();
      document.querySelector("#practice-actions").innerHTML = `<div class="button-row"><button class="button secondary" id="production-later" type="button">${item.formal ? "稍后再练" : "下一题"}</button><button class="button" id="production-pass" type="button" disabled>全部满足</button></div>`;
      const checks = [...document.querySelectorAll("[data-check]")];
      const pass = document.querySelector("#production-pass");
      checks.forEach((check) => check.addEventListener("change", () => { pass.disabled = !checks.every((box) => box.checked); }));
      document.querySelector("#production-later").addEventListener("click", () => { if (!item.formal) markPracticed(card); nextPractice(); });
      pass.addEventListener("click", () => {
        if (item.formal) { completeProduction(card); return; }
        markPracticed(card); showToast("自查通过 · 加练不计入正式进度"); nextPractice();
      });
      revealInView(document.querySelector("#production-review"));
    });
  }

  // Formal only (今日智能训练). 专项情境运用 never grants p.
  function completeProduction(card) {
    const progress = getProgress(card.id);
    const key = todayKey();
    if (!progress.productionDates.includes(key)) progress.productionDates.push(key);
    progress.productionDates = progress.productionDates.slice(-4);
    progress.p = progress.productionDates.length >= 2 && progress.r >= 3 ? 2 : 1;
    saveState();
    showToast(progress.p === 2 ? "已达到“会用”标准" : "完成第一次运用，需隔天再通过一次");
    nextPractice();
  }

  // Objective questions grade themselves: a wrong answer can only be rated 忘记 or 模糊.
  function showRatings(card, { objective = false, correct = true } = {}) {
    session.answerShown = true;
    const wrong = objective && !correct;
    document.querySelector("#practice-actions").innerHTML = `<div class="rating-grid" role="group" aria-label="回忆质量评分"><button class="button secondary" data-rating="forgot" type="button">${kbd("1")}忘记</button><button class="button secondary" data-rating="fuzzy" type="button">${kbd("2")}模糊</button><button class="button" data-rating="remembered" type="button" ${wrong ? `disabled aria-describedby="rating-note"` : ""}>${kbd("3")}记得</button></div>${wrong ? `<p class="small muted rating-note" id="rating-note">答错了，只能选“忘记”或“模糊”</p>` : ""}<p class="small muted kbd-hint">Esc 退出</p>`;
    document.querySelectorAll("[data-rating]").forEach((button) => button.addEventListener("click", () => {
      if (button.disabled) return;
      rateCard(card, button.dataset.rating, { wrong });
    }));
  }

  function dueAfterDays(days) {
    const target = Date.now() + days * 86400000;
    if (!state.settings.examDate) return target;
    const exam = new Date(`${state.settings.examDate}T12:00:00`).getTime();
    return Math.min(target, Math.max(Date.now() + 600000, exam - 86400000));
  }

  function rateCard(card, rating, context = {}) {
    if (rating === "remembered" && context.wrong) return; // guarded in UI too
    const item = currentItem();
    if (item?.formal) rateFormal(card, rating); else ratePractice(card, rating, context);
    saveState();
    nextPractice();
  }

  function rateFormal(card, rating) {
    const progress = getProgress(card.id);
    const now = Date.now();
    const learningDay = Boolean(progress.learnedAt) && todayKey(new Date(progress.learnedAt)) === todayKey();
    const early = !learningDay && progress.seen && progress.due > now; // only reachable via 待复习
    progress.seen = true;
    progress.learnedAt ||= new Date().toISOString();
    progress.lastReviewedAt = new Date().toISOString();
    progress.pending = false;
    if (rating === "forgot") {
      progress.r = 1;
      progress.due = now + 600000;
      progress.lapses += 1;
      progress.hard = progress.lapses >= 4;
      if (progress.p >= 2) progress.p = 1;
      showToast("10 分钟后再见一次");
    } else if (learningDay) {
      // New card on its first day: consolidation builds r = 1 only; first spaced review is tomorrow.
      progress.r = 1;
      progress.due = Math.min(startOfToday() + 86400000, dueAfterDays(1));
      showToast("已记住，明天复习");
    } else if (rating === "fuzzy") {
      progress.r = Math.max(1, progress.r);
      progress.due = dueAfterDays(INTERVALS[Math.max(1, progress.r - 1)]);
      showToast("保持级别，缩短间隔");
    } else if (early) {
      // Reviewed before its due date (because of 待复习): reschedule, but no level-up.
      progress.r = Math.max(1, progress.r);
      progress.due = dueAfterDays(INTERVALS[progress.r]);
      showToast("提前复习：保持级别");
    } else {
      progress.r = Math.min(5, Math.max(1, progress.r + 1));
      progress.due = dueAfterDays(INTERVALS[progress.r]);
      showToast(`回忆升到 ${progress.r} 级`);
    }
  }

  // 专项 / 加练: never touches r, p, due or lapses.
  function ratePractice(card, rating, { wrong = false } = {}) {
    const progress = getProgress(card.id);
    if (session.mode === "special") progress.specialOn = todayKey();
    if (rating === "forgot" || wrong) {
      progress.pending = true;
      showToast("已标记待复习，下次今日训练优先");
    }
  }

  function markPracticed(card) {
    if (session.mode === "special") getProgress(card.id).specialOn = todayKey();
    saveState();
  }

  function nextPractice() {
    session.index += 1;
    renderPractice();
  }

  function finishSession() {
    const completed = session?.queue.length || 0;
    const practiceOnly = session && session.mode !== "smart";
    session = null;
    closePracticeLayer();
    saveState();
    renderRoute();
    restoreFocusAfterPractice();
    showToast(practiceOnly ? `加练完成 ${completed} 题 · 正式进度未改变` : `本轮完成 ${completed} 项`);
  }

  function exitPractice() {
    const practiceOnly = session && session.mode !== "smart";
    session = null;
    closePracticeLayer();
    saveState();
    renderRoute();
    restoreFocusAfterPractice();
    showToast(practiceOnly ? "已退出加练" : "已退出练习，进度已保存");
  }

  // ---- Optional audio: only on ungraded screens (新学卡, 词库详情), only full example sentences ----
  function hasEnglishVoice() {
    return "speechSynthesis" in window && speechSynthesis.getVoices().some((voice) => voice.lang?.toLowerCase().startsWith("en"));
  }

  function speakButton() {
    return `<button class="button ghost speak-example" type="button" ${hasEnglishVoice() ? "" : "hidden"}>可选：听例句</button>`;
  }

  function bindSpeakButton(root, card) {
    root.querySelector(".speak-example")?.addEventListener("click", () => speak(card.example));
  }

  function speak(text) {
    if (!hasEnglishVoice()) return;
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = Number(state.settings.speechRate) || 0.9;
    const voice = speechSynthesis.getVoices().find((item) => item.lang?.toLowerCase().startsWith("en"));
    if (voice) utterance.voice = voice;
    speechSynthesis.speak(utterance);
  }

  function exportData() {
    state.lastBackupAt = new Date().toISOString();
    saveState();
    const backup = { app: "TOEFL 表达训练", dataVersion: DATA.version, exportedAt: new Date().toISOString(), state };
    if (words21) backup.words21 = words21.exportState();
    if (cloze) backup.cloze = cloze.exportState();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `toefl-expression-backup-${todayKey()}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    renderMe();
  }

  async function importData(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed.app !== "TOEFL 表达训练" || !parsed.state?.progress) throw new Error("格式不匹配");
      // Older backups have no words21 / cloze field: that progress on this device is left untouched.
      // Validate the cloze part before writing anything, so a bad file changes nothing.
      if (parsed.cloze && cloze) cloze.validate(parsed.cloze);
      if (parsed.words21 && words21) words21.importState(parsed.words21);
      if (parsed.cloze && cloze) cloze.importState(parsed.cloze);
      state = { ...cloneDefault(), ...parsed.state, settings: { ...defaultState.settings, ...(parsed.state.settings || {}) } };
      const extras = [parsed.words21 && words21 ? "21天单词" : "", parsed.cloze && cloze ? "阅读填词" : ""].filter(Boolean);
      saveState(); applyTheme(); renderMe(); showToast(extras.length ? `备份已导入（含 ${extras.join("、")}）` : "备份已导入");
    } catch (error) {
      showToast(`导入失败：${error.message}`);
    }
    event.target.value = "";
  }

  async function installApp() {
    if (!installPrompt) { showToast(isIosBrowserMode() ? "在 Safari 点“分享”，再选“添加到主屏幕”" : "请用浏览器菜单选择“添加到主屏幕”"); return; }
    installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    renderMe();
  }

  function isStandalone() {
    return window.matchMedia("(display-mode: standalone)").matches || Boolean(navigator.standalone);
  }

  function isIosBrowserMode() {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
    return ios && !isStandalone();
  }

  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); installPrompt = event; if (route === "me") renderMe(); });
  window.addEventListener("appinstalled", () => { installPrompt = null; showToast("已添加到主屏幕"); });
  dialog.addEventListener("close", () => {
    // Return focus to the list item that opened the detail (lists may have re-rendered meanwhile).
    if (session) return;
    const opener = app.querySelector(`[data-card-id="${dialog.dataset.cardId}"]`);
    opener?.focus({ preventScroll: true });
  });
  window.addEventListener("keydown", (event) => {
    if (!session || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape") { event.preventDefault(); exitPractice(); return; }
    // Shortcuts never fire while the learner is typing an answer or operating another control.
    const active = document.activeElement;
    if (active?.matches("input, textarea, select, [contenteditable]")) return;
    if (event.key === " " && !session.answerShown && !active?.matches("button, label, a")) {
      const reveal = document.querySelector("#reveal-answer, #reveal-cloze");
      if (reveal) { event.preventDefault(); reveal.click(); }
      return;
    }
    if (!session.answerShown && /^[1-4]$/.test(event.key)) {
      document.querySelectorAll(".option:not(:disabled)")[Number(event.key) - 1]?.click();
      return;
    }
    if (session.answerShown && !event.repeat && ["1", "2", "3"].includes(event.key)) document.querySelectorAll("[data-rating]")[Number(event.key) - 1]?.click();
  });

  // Voices load asynchronously; reveal the optional audio buttons only once an English voice exists.
  if ("speechSynthesis" in window) {
    speechSynthesis.addEventListener?.("voiceschanged", () => {
      const available = hasEnglishVoice();
      document.querySelectorAll(".speak-example").forEach((button) => { button.hidden = !available; });
    });
  }
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ("serviceWorker" in navigator) {
    // A new release installs in the background; when it takes over a page that an older version
    // was controlling, reload once so the phone shows the update at the same address.
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloading) return;
      if (isPracticingAny()) { showToast("新版本已就绪，退出练习后刷新即可"); return; }
      reloading = true;
      location.reload();
    });
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").then((registration) => registration.update()).catch(() => {}));
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (state.settings.theme === "system") applyTheme(); });
  window.navigateApp = setRoute;
  window.toggleAppTheme = () => {
    const dark = document.documentElement.dataset.theme === "dark";
    state.settings.theme = dark ? "light" : "dark";
    saveState(); applyTheme(); renderRoute();
  };
  document.querySelector("#theme-toggle").addEventListener("click", window.toggleAppTheme);
  words21 = window.Words21Page?.create({
    app, practiceLayer, dialog, escapeHtml, showToast, announce, todayKey,
    openLayer: openPracticeLayer, closeLayer: closePracticeLayer, restoreFocus: restoreFocusAfterPractice,
    rerender: () => renderRoute(),
  }) || null;
  cloze = window.ClozePage?.create({
    app, practiceLayer, dialog, escapeHtml, showToast, announce, todayKey,
    openLayer: openPracticeLayer, closeLayer: closePracticeLayer, restoreFocus: restoreFocusAfterPractice,
    rerender: () => renderRoute(),
    getExamDate: () => state.settings.examDate || "",
  }) || null;
  window.addEventListener("hashchange", () => { const next = location.hash.slice(1) || "today"; if (next !== route && !isPracticingAny()) setRoute(next); });
  applyTheme();
  const initialRoute = location.hash.slice(1);
  if (ROUTES.includes(initialRoute) && initialRoute !== "today") { route = initialRoute; syncNav(); }
  renderRoute();
  document.querySelector(".bottom-nav").addEventListener("click", (event) => {
    const button = event.target.closest("[data-route]");
    if (button) setRoute(button.dataset.route);
  });
  document.body.dataset.appReady = "true";
})();

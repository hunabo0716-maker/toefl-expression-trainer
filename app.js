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
    const due = learned.filter((card) => getProgress(card.id).due <= now);
    const hard = learned.filter((card) => getProgress(card.id).hard);
    const usable = learned.filter((card) => getProgress(card.id).p >= 2 && getProgress(card.id).r >= 3);
    const production = learned.filter((card) => {
      const progress = getProgress(card.id);
      return progress.r >= 2 && progress.p < 2 && progress.learnedAt && todayKey(new Date(progress.learnedAt)) !== todayKey();
    });
    const todayLearned = learned.filter((card) => todayKey(new Date(getProgress(card.id).learnedAt)) === todayKey()).length;
    return { learned, due, hard, usable, production, todayLearned };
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

  function setRoute(next) {
    route = next;
    document.querySelectorAll(".nav-item").forEach((button) => {
      const active = button.dataset.route === route;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    });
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
    const titles = { today: "今日", library: "词库", saved: "难点与收藏", me: "我的" };
    pageTitle.textContent = titles[route];
    if (route === "today") renderToday();
    if (route === "library") renderLibrary();
    if (route === "saved") renderSaved();
    if (route === "me") renderMe();
  }

  function renderToday() {
    const current = stats();
    const limit = dailyNewLimit();
    const newRemaining = Math.max(0, limit - current.todayLearned);
    const examDays = daysUntilExam();
    const backlog = current.due.length > 80;
    app.innerHTML = `
      <div class="stack">
        ${isIosBrowserMode() ? `<div class="notice"><strong>建议先添加到主屏幕</strong><p class="small">iPhone 的 Safari 与主屏幕应用可能不共用进度。先点分享，再选“添加到主屏幕”，之后从图标开始学习。</p></div>` : ""}
        ${backlog ? `<div class="notice"><strong>复习积压 ${current.due.length} 条</strong><p class="small">系统会先安排三星、逾期更久和难点条目。可以分段完成，进度会即时保存。</p></div>` : ""}
        <div class="dashboard-grid">
          <section class="hero-card">
            <p class="muted small">今天先完成到期项</p>
            <div class="hero-number">${current.due.length + newRemaining + Math.min(5, current.production.length)}</div>
            <p class="muted">${current.due.length} 复习 · ${newRemaining} 新学 · ${Math.min(5, current.production.length)} 产出</p>
            <button class="button warm full" id="start-session" type="button">开始今日训练</button>
          </section>
          <section class="card metric"><span class="metric-label">已学</span><strong class="metric-value">${current.learned.length}<small> / 348</small></strong></section>
          <section class="card metric"><span class="metric-label">真正会用</span><strong class="metric-value">${current.usable.length}</strong></section>
        </div>
        <section class="card">
          <div class="section-head"><h2>今日安排</h2><span class="tag">${examDays === null ? "未设考试日期" : examDays >= 0 ? `距考试 ${examDays} 天` : "考试日期已过"}</span></div>
          <div class="stack">
            ${queuePreviewRow("到期复习", current.due.length, "按优先级与逾期时间排序")}
            ${queuePreviewRow("新表达", newRemaining, state.settings.autoDaily && state.settings.examDate ? `按剩余天数自动：${limit} 条/日` : `当前：${limit} 条/日`)}
            ${queuePreviewRow("产出训练", Math.min(5, current.production.length), "会认但还不会用")}
          </div>
        </section>
        <section class="card">
          <div class="section-head"><h2>掌握进度</h2><span class="small muted">回忆与产出分开计算</span></div>
          <div class="progress-track" role="progressbar" aria-label="已学进度" aria-valuemin="0" aria-valuemax="348" aria-valuenow="${current.learned.length}"><div class="progress-fill" style="width:${(current.learned.length / 348) * 100}%"></div></div>
          <p class="small muted" style="margin:10px 0 0">“会用”需要回忆达到 3 级，并在两个不同日期完成产出自查。</p>
        </section>
      </div>`;
    document.querySelector("#start-session").addEventListener("click", () => startSession());
  }

  function queuePreviewRow(label, value, note) {
    return `<div class="library-meta"><div><strong>${escapeHtml(label)}</strong><div class="small muted">${escapeHtml(note)}</div></div><strong>${value}</strong></div>`;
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
      <div class="library-meta"><span class="tag">${escapeHtml(card.tasks.join(" · "))}</span><span class="tag priority">${card.priority}</span></div>
      <strong lang="en">${escapeHtml(card.term)}</strong>
      <p>${escapeHtml(card.meaning)}</p>
      <div class="small muted" style="margin-top:9px">${escapeHtml(card.function)} · 回忆 ${progress.r}/5 · 产出 ${progress.p}/2</div>
    </button>`;
  }

  function renderSaved() {
    const favorites = DATA.cards.filter((card) => state.favorites.includes(card.id));
    const hard = DATA.cards.filter((card) => getProgress(card.id).hard);
    app.innerHTML = `
      <div class="stack">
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
          <div class="field"><label for="speech-rate">朗读速度 ${state.settings.speechRate}×</label><input id="speech-rate" type="range" min="0.6" max="1.2" step="0.1" value="${state.settings.speechRate}" aria-valuetext="${state.settings.speechRate} 倍" /></div>
        </section>
        <section class="card stack">
          <div><h2>安装与数据</h2><p class="small muted">数据仅保存在当前设备。上次备份：${escapeHtml(lastBackup)}</p></div>
          <button class="button full" id="install-app" type="button" ${isStandalone() ? "disabled" : ""}>${isStandalone() ? "已从主屏幕打开" : "安装到主屏幕"}</button>
          <div class="button-row"><button class="button secondary" id="export-data" type="button">导出备份</button><input id="import-data" class="sr-only file-input" type="file" accept="application/json,.json" /><label class="button secondary" for="import-data">导入备份</label></div>
          <button class="button danger full" id="reset-data" type="button">清除本机进度</button>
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
    document.querySelector("#speech-rate").addEventListener("input", (event) => { document.querySelector('label[for="speech-rate"]').textContent = `朗读速度 ${event.target.value}×`; });
    document.querySelector("#speech-rate").addEventListener("change", (event) => { state.settings.speechRate = Number(event.target.value); rerender(); });
    document.querySelector("#install-app").addEventListener("click", installApp);
    document.querySelector("#export-data").addEventListener("click", exportData);
    document.querySelector("#import-data").addEventListener("change", importData);
    document.querySelector("#reset-data").addEventListener("click", () => {
      if (!confirm("确定清除全部学习进度、收藏和设置吗？导出备份后仍可恢复。")) return;
      state = cloneDefault();
      saveState();
      applyTheme();
      renderMe();
      showToast("本机进度已清除");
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
      <dl class="detail-grid">
        ${detailRow("功能", card.function)}${detailRow("表达类型 / 语域", `${card.type} · ${card.register}`)}${detailRow("用法提示", card.tip)}${detailRow("证据", `${card.source}；${card.coverage}；${card.evidence}`)}${detailRow("优先级理由", card.priorityReason)}${detailRow("学习进度", `回忆 ${progress.r}/5 · 产出 ${progress.p}/2 · 忘记 ${progress.lapses} 次`)}
      </dl>
      <div class="detail-actions button-row"><button class="button secondary" id="close-detail" type="button">关闭</button><button class="button secondary" id="favorite-detail" type="button" aria-pressed="${favorite}">${favorite ? "取消收藏" : "收藏"}</button><button class="button" id="practice-detail" type="button">练这一条</button></div>
    </div>`;
    dialog.showModal();
    dialog.querySelector(".detail-body").scrollTop = 0;
    document.querySelector("#close-detail").focus({ preventScroll: true });
    document.querySelector("#close-detail").addEventListener("click", () => dialog.close());
    document.querySelector("#favorite-detail").addEventListener("click", () => {
      if (favorite) state.favorites = state.favorites.filter((value) => value !== id); else state.favorites.push(id);
      saveState(); dialog.close(); renderRoute(); showToast(favorite ? "已取消收藏" : "已收藏");
    });
    document.querySelector("#practice-detail").addEventListener("click", () => { dialog.close(); startSession([card]); });
  }

  function detailRow(term, value) {
    return `<div class="detail-row"><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(value)}</dd></div>`;
  }

  function startSession(onlyCards = null) {
    const now = Date.now();
    let queue;
    if (onlyCards) {
      queue = onlyCards.map((card) => ({ card, kind: getProgress(card.id).seen ? reviewKind(card) : "intro" }));
    } else {
      const current = stats();
      const due = [...current.due].sort((a, b) => {
        const pa = getProgress(a.id); const pb = getProgress(b.id);
        return priorityWeight(b.priority) - priorityWeight(a.priority) || pa.due - pb.due || Number(pb.hard) - Number(pa.hard);
      }).map((card) => ({ card, kind: reviewKind(card) }));
      const remainingNew = Math.max(0, dailyNewLimit() - current.todayLearned);
      const newCards = DATA.cards
        .filter((card) => !getProgress(card.id).seen && (card.priority !== "★" || state.settings.includeOneStar))
        .sort((a, b) => {
          const weakA = state.settings.weakTask !== "全部" && a.tasks.includes(state.settings.weakTask) ? 1 : 0;
          const weakB = state.settings.weakTask !== "全部" && b.tasks.includes(state.settings.weakTask) ? 1 : 0;
          return priorityWeight(b.priority) - priorityWeight(a.priority) || weakB - weakA || a.id.localeCompare(b.id);
        })
        .slice(0, remainingNew)
        .map((card) => ({ card, kind: "intro" }));
      const production = current.production
        .filter((card) => !getProgress(card.id).productionDates.includes(todayKey()))
        .slice(0, 5)
        .map((card) => ({ card, kind: "production" }));
      queue = [...due, ...newCards, ...production];
    }
    if (!queue.length) { showToast("今天的计划已经完成"); return; }
    session = { queue, index: 0, startedAt: now, answerShown: false };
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
    (target || app).focus({ preventScroll: true });
    practiceOpener = null;
  }

  function reviewKind(card) {
    const progress = getProgress(card.id);
    if (progress.r === 0) return "recall";
    if (progress.r === 1) return card.questions.meaningChoice ? "meaning" : card.questions.functionChoice ? "function" : "recall";
    if (progress.r === 2) return card.questions.typed ? "typed" : "recall";
    return "recall";
  }

  function renderPractice() {
    if (!session || session.index >= session.queue.length) { finishSession(); return; }
    session.answerShown = false;
    const item = session.queue[session.index];
    const percent = Math.round((session.index / session.queue.length) * 100);
    practiceLayer.innerHTML = `<div class="practice-shell">
      <div class="practice-top"><button class="icon-button" id="exit-practice" type="button" aria-label="退出练习"><span aria-hidden="true">×</span></button><div class="progress-track" role="progressbar" aria-label="练习进度" aria-valuemin="0" aria-valuemax="${session.queue.length}" aria-valuenow="${session.index}" aria-valuetext="第 ${session.index + 1} 项，共 ${session.queue.length} 项"><div class="progress-fill" style="width:${percent}%"></div></div><span class="small muted practice-count" aria-hidden="true">${session.index + 1}/${session.queue.length}</span></div>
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

  function renderIntro({ card }) {
    const area = document.querySelector("#practice-card");
    area.innerHTML = `<p class="practice-kicker">L0 · 第一次认识</p><h2 class="practice-term" lang="en">${escapeHtml(card.term)}</h2><p class="practice-meaning">${escapeHtml(card.meaning)}</p><p class="example" lang="en">${escapeHtml(card.example)}</p><div class="answer-panel"><strong>用法提示</strong><p>${escapeHtml(card.tip)}</p><div class="button-row"><button class="button secondary" id="speak-card" type="button">朗读例句</button><span class="tag">${escapeHtml(card.register)} · ${escapeHtml(card.type)}</span></div></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="intro-next" type="button">记下了，稍后考我</button>`;
    document.querySelector("#speak-card").addEventListener("click", () => speak(card.example));
    document.querySelector("#intro-next").addEventListener("click", () => {
      const progress = getProgress(card.id);
      progress.seen = true;
      progress.learnedAt ||= new Date().toISOString();
      progress.due = Date.now();
      const recallAt = Math.min(session.queue.length, session.index + 4);
      session.queue.splice(recallAt, 0, { card, kind: "recall" });
      const structureAt = Math.min(session.queue.length, recallAt + 3);
      session.queue.splice(structureAt, 0, { card, kind: card.questions.cloze ? "structure" : card.questions.functionChoice ? "function" : "recall" });
      saveState(); nextPractice();
    });
  }

  function renderMeaning({ card }) {
    renderChoice(card, "L1 · 识别意思", "这条表达最接近哪个意思？", card.questions.meaningChoice, card.meaning);
  }

  function renderFunction({ card }) {
    renderChoice(card, "L1 · 识别功能", "这条表达主要完成什么功能？", card.questions.functionChoice, card.function);
  }

  function renderChoice(card, kicker, question, data, answer) {
    if (!data) { renderRecall({ card }); return; }
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">${kicker}</p><p class="practice-prompt" id="choice-question">${question}</p><h2 class="practice-term" lang="en">${escapeHtml(card.term)}</h2><div class="option-list" role="group" aria-labelledby="choice-question">${data.options.map((option) => `<button class="option" type="button" data-option="${escapeHtml(option)}">${escapeHtml(option)}</button>`).join("")}</div><div id="choice-feedback" class="answer-panel" hidden><strong id="choice-result">正确答案</strong><p>${escapeHtml(answer)}</p><p class="small muted">${escapeHtml(card.tip)}</p></div>`;
    document.querySelector("#practice-actions").innerHTML = `<p class="small muted" style="text-align:center">先选择，再根据回忆质量评分</p>`;
    document.querySelectorAll(".option").forEach((button) => button.addEventListener("click", () => {
      const correct = button.dataset.option === answer;
      document.querySelectorAll(".option").forEach((optionButton) => {
        optionButton.disabled = true;
        optionButton.classList.toggle("correct", optionButton.dataset.option === answer);
      });
      if (!correct) button.classList.add("wrong");
      button.setAttribute("aria-describedby", "choice-result");
      document.querySelector("#choice-result").textContent = correct ? "选择正确" : "正确答案";
      document.querySelector("#choice-feedback").hidden = false;
      revealInView(document.querySelector("#choice-feedback"));
      announce(correct ? "选择正确" : "选择不正确，已显示答案");
      showRatings(card);
    }));
  }

  function renderRecall({ card }) {
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">L2 · 主动回忆</p><p class="practice-prompt">看到中文，先说出或写出英文表达。</p><h2 class="practice-meaning">${escapeHtml(card.meaning)}</h2><textarea id="recall-answer" lang="en" rows="2" autocapitalize="none" spellcheck="false" aria-label="你的英文表达（可选）" placeholder="可以在这里写，也可以直接说出来"></textarea><div id="recall-reveal" class="answer-panel" hidden><h3 class="practice-term" lang="en">${escapeHtml(card.term)}</h3><p class="example" lang="en">${escapeHtml(card.example)}</p><p class="small muted">${escapeHtml(card.tip)}</p><button class="button secondary" id="speak-card" type="button">朗读例句</button></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="reveal-answer" type="button">显示答案 ${kbd("空格")}</button>`;
    document.querySelector("#reveal-answer").addEventListener("click", () => {
      document.querySelector("#recall-reveal").hidden = false;
      document.querySelector("#speak-card").addEventListener("click", () => speak(card.example));
      showRatings(card);
      revealInView(document.querySelector("#recall-reveal"));
      announce("答案已显示，请比较后评分");
    });
  }

  function renderTyped({ card }) {
    const accepted = card.questions.typed?.accepted || [];
    if (!accepted.length) { renderRecall({ card }); return; }
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">L2 · 单词拼写</p><p class="practice-prompt">根据中文输入一个对应的英文词。</p><h2 class="practice-meaning">${escapeHtml(card.meaning)}</h2><input id="typed-answer" lang="en" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" aria-label="输入英文单词" placeholder="输入英文单词" /><div id="typed-feedback" class="answer-panel" hidden></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="check-typed" type="button">核对</button>`;
    const input = document.querySelector("#typed-answer"); input.focus({ preventScroll: true });
    submitOnEnter(input, "#check-typed");
    document.querySelector("#check-typed").addEventListener("click", () => {
      if (input.matches(":invalid") || input.value.trim() === "") { showToast("先输入答案"); return; }
      const normalize = (value) => value.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
      const correct = accepted.some((answer) => normalize(answer) === normalize(input.value));
      const feedback = document.querySelector("#typed-feedback");
      feedback.hidden = false;
      feedback.innerHTML = `<strong>${correct ? "拼写正确" : "再对照一下"}</strong><p class="practice-term" lang="en">${escapeHtml(card.term)}</p><p class="small muted">${escapeHtml(card.tip)}</p>`;
      announce(correct ? "拼写正确" : "答案不完全匹配，已显示正确表达");
      showRatings(card);
      input.blur();
      revealInView(feedback);
    });
  }

  function renderStructure({ card }) {
    const cloze = card.questions.cloze;
    if (!cloze) { renderFunction({ card }); return; }
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">L3 · 结构准确</p><p class="practice-prompt">补全原创例句中的目标表达。</p><h2 class="practice-meaning" lang="en">${escapeHtml(cloze.prompt)}</h2><input id="cloze-answer" lang="en" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" aria-label="输入缺失部分" placeholder="输入缺失部分" /><div id="cloze-feedback" class="answer-panel" hidden><strong>答案</strong><p class="practice-term" lang="en">${escapeHtml(cloze.answer)}</p><p class="small muted">${escapeHtml(card.tip)}</p></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="reveal-cloze" type="button">核对结构 ${kbd("空格")}</button>`;
    submitOnEnter(document.querySelector("#cloze-answer"), "#reveal-cloze");
    document.querySelector("#reveal-cloze").addEventListener("click", () => {
      document.querySelector("#cloze-feedback").hidden = false;
      document.querySelector("#cloze-answer").blur();
      showRatings(card);
      revealInView(document.querySelector("#cloze-feedback"));
      announce("结构答案已显示，请比较后评分");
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

  function renderProduction({ card }) {
    const template = findTemplate(card);
    const seeds = template.seeds?.length ? template.seeds : ["这个情境"];
    const seed = seeds[Math.abs(hashCode(card.id)) % seeds.length];
    const zh = template.zh.replaceAll("{term}", card.term).replaceAll("{seed}", seed);
    const en = template.en.replaceAll("{term}", card.term).replaceAll("{seed}", seed);
    document.querySelector("#practice-card").innerHTML = `<p class="practice-kicker">L4 · 情境产出</p><span class="tag">${escapeHtml(template.tasks.join(" · "))}</span><h2 style="margin-top:14px">${escapeHtml(zh)}</h2><p class="small muted" lang="en">${escapeHtml(en)}</p><div class="notice"><strong>必须使用</strong><p class="practice-term" lang="en" style="font-size:1.25rem;margin:8px 0 0">${escapeHtml(card.term)}</p></div><textarea id="production-answer" lang="en" rows="3" autocapitalize="sentences" aria-label="你的句子" placeholder="写一句，或说完后记下关键词"></textarea><div id="production-review" class="answer-panel" hidden><p class="example" lang="en">${escapeHtml(card.example)}</p><div class="checklist" role="group" aria-label="自查清单">${template.checks.map((check, index) => `<label class="checkitem"><input type="checkbox" data-check="${index}" /><span>${escapeHtml(check)}</span></label>`).join("")}<label class="checkitem"><input type="checkbox" data-check="term" /><span>我确实使用了目标表达</span></label><label class="checkitem"><input type="checkbox" data-check="structure" /><span>介词、动词形式和句子结构正确</span></label><label class="checkitem"><input type="checkbox" data-check="register" /><span>语气和情境相符</span></label></div></div>`;
    document.querySelector("#practice-actions").innerHTML = `<button class="button full" id="review-production" type="button">对照并自查</button>`;
    document.querySelector("#review-production").addEventListener("click", () => {
      document.querySelector("#production-review").hidden = false;
      document.querySelector("#practice-actions").innerHTML = `<div class="button-row"><button class="button secondary" id="production-later" type="button">稍后再练</button><button class="button" id="production-pass" type="button" disabled>全部满足</button></div>`;
      const checks = [...document.querySelectorAll("[data-check]")];
      const pass = document.querySelector("#production-pass");
      checks.forEach((check) => check.addEventListener("change", () => { pass.disabled = !checks.every((item) => item.checked); }));
      document.querySelector("#production-later").addEventListener("click", nextPractice);
      pass.addEventListener("click", () => completeProduction(card));
      revealInView(document.querySelector("#production-review"));
    });
  }

  function completeProduction(card) {
    const progress = getProgress(card.id);
    const key = todayKey();
    if (!progress.productionDates.includes(key)) progress.productionDates.push(key);
    progress.productionDates = progress.productionDates.slice(-4);
    progress.p = progress.productionDates.length >= 2 && progress.r >= 3 ? 2 : 1;
    saveState();
    showToast(progress.p === 2 ? "已达到“会用”标准" : "完成第一次产出，需隔天再通过一次");
    nextPractice();
  }

  function showRatings(card) {
    session.answerShown = true;
    document.querySelector("#practice-actions").innerHTML = `<div class="rating-grid" role="group" aria-label="回忆质量评分"><button class="button secondary" data-rating="forgot" type="button">${kbd("1")}忘记</button><button class="button secondary" data-rating="fuzzy" type="button">${kbd("2")}模糊</button><button class="button" data-rating="remembered" type="button">${kbd("3")}记得</button></div><p class="small muted kbd-hint">S 朗读 · Esc 退出</p>`;
    document.querySelectorAll("[data-rating]").forEach((button) => button.addEventListener("click", () => rateCard(card, button.dataset.rating)));
  }

  function dueAfterDays(days) {
    const target = Date.now() + days * 86400000;
    if (!state.settings.examDate) return target;
    const exam = new Date(`${state.settings.examDate}T12:00:00`).getTime();
    return Math.min(target, Math.max(Date.now() + 600000, exam - 86400000));
  }

  function rateCard(card, rating) {
    const progress = getProgress(card.id);
    progress.seen = true;
    progress.learnedAt ||= new Date().toISOString();
    progress.lastReviewedAt = new Date().toISOString();
    if (rating === "forgot") {
      progress.r = 1;
      progress.due = Date.now() + 600000;
      progress.lapses += 1;
      progress.hard = progress.lapses >= 4;
      if (progress.p >= 2) progress.p = 1;
      showToast("10 分钟后再见一次");
    } else if (rating === "fuzzy") {
      progress.r = Math.max(1, progress.r);
      progress.due = dueAfterDays(INTERVALS[Math.max(1, progress.r - 1)]);
      showToast("保持级别，缩短间隔");
    } else {
      progress.r = Math.min(5, Math.max(1, progress.r + 1));
      progress.due = dueAfterDays(INTERVALS[progress.r]);
      showToast(`回忆升到 ${progress.r} 级`);
    }
    saveState();
    nextPractice();
  }

  function nextPractice() {
    session.index += 1;
    renderPractice();
  }

  function finishSession() {
    const completed = session?.queue.length || 0;
    session = null;
    closePracticeLayer();
    saveState();
    renderRoute();
    restoreFocusAfterPractice();
    showToast(`本轮完成 ${completed} 项`);
  }

  function exitPractice() {
    session = null;
    closePracticeLayer();
    saveState();
    renderRoute();
    restoreFocusAfterPractice();
    showToast("已退出练习，进度已保存");
  }

  function speak(text) {
    if (!("speechSynthesis" in window)) { showToast("此浏览器不支持朗读"); return; }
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
    const blob = new Blob([JSON.stringify({ app: "TOEFL 表达训练", dataVersion: DATA.version, exportedAt: new Date().toISOString(), state }, null, 2)], { type: "application/json" });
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
      state = { ...cloneDefault(), ...parsed.state, settings: { ...defaultState.settings, ...(parsed.state.settings || {}) } };
      saveState(); applyTheme(); renderMe(); showToast("备份已导入");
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
    if (event.key.toLowerCase() === "s" && !event.repeat) {
      const card = session.queue[session.index]?.card;
      if (card) speak(card.type === "句型框架" ? card.example : card.term);
      return;
    }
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

  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (state.settings.theme === "system") applyTheme(); });
  window.navigateApp = setRoute;
  window.toggleAppTheme = () => {
    const dark = document.documentElement.dataset.theme === "dark";
    state.settings.theme = dark ? "light" : "dark";
    saveState(); applyTheme(); renderRoute();
  };
  document.querySelector("#theme-toggle").addEventListener("click", window.toggleAppTheme);
  applyTheme();
  renderRoute();
  document.querySelector(".bottom-nav").addEventListener("click", (event) => {
    const button = event.target.closest("[data-route]");
    if (button) setRoute(button.dataset.route);
  });
  document.body.dataset.appReady = "true";
})();

/* ============================================================
   task_kanri — アプリケーションロジック（バニラ JS / 依存なし）
   データはすべて localStorage に保存される
   ============================================================ */

(() => {
  'use strict';

  /* ===== 定数 ===== */

  const STORAGE_KEY = 'task-kanri:tasks:v1';
  const THEME_KEY = 'task-kanri:theme';
  const SORT_KEY = 'task-kanri:sort';
  const UNDO_TIMEOUT_MS = 6000;
  const TITLE_MAX = 200;

  const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };
  const PRIORITY_LABEL = { high: '高', medium: '中', low: '低' };
  const SORT_MODES = ['manual', 'due', 'priority', 'created'];

  /* ===== 状態 ===== */

  let tasks = loadTasks();
  let filter = 'all'; // all | active | completed
  let sortMode = SORT_MODES.includes(localStorage.getItem(SORT_KEY))
    ? localStorage.getItem(SORT_KEY)
    : 'manual';
  let query = '';
  let editingId = null;
  let focusEditOnRender = false;
  let dragId = null;
  let pendingUndo = null; // 削除直前のタスク配列スナップショット
  let toastTimer = null;

  /* ===== 要素参照 ===== */

  const $ = (sel) => document.querySelector(sel);
  const els = {
    addForm: $('#add-form'),
    newTitle: $('#new-title'),
    newDue: $('#new-due'),
    newPriority: $('#new-priority'),
    search: $('#search'),
    sort: $('#sort'),
    list: $('#task-list'),
    empty: $('#empty-state'),
    filterButtons: document.querySelectorAll('.filter-btn'),
    countAll: $('#count-all'),
    countActive: $('#count-active'),
    countCompleted: $('#count-completed'),
    progressBar: $('#progress-bar'),
    progressText: $('#progress-text'),
    itemsLeft: $('#items-left'),
    clearCompleted: $('#clear-completed'),
    themeToggle: $('#theme-toggle'),
    exportBtn: $('#export-btn'),
    importInput: $('#import-input'),
    toast: $('#toast'),
    toastMessage: $('#toast-message'),
    toastAction: $('#toast-action'),
  };

  /* ===== ユーティリティ ===== */

  function uid() {
    return typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : 't-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function truncate(str, max = 20) {
    return str.length > max ? str.slice(0, max) + '…' : str;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toDateString(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  /* ===== 永続化 ===== */

  function normalizeTask(t) {
    if (!t || typeof t !== 'object' || typeof t.title !== 'string' || !t.title.trim()) {
      return null;
    }
    return {
      id: typeof t.id === 'string' && t.id ? t.id : uid(),
      title: t.title.trim().slice(0, TITLE_MAX),
      due: typeof t.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.due) ? t.due : null,
      priority: Object.prototype.hasOwnProperty.call(PRIORITY_ORDER, t.priority) ? t.priority : 'medium',
      completed: Boolean(t.completed),
      createdAt: Number.isFinite(t.createdAt) ? t.createdAt : Date.now(),
    };
  }

  function loadTasks() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw === null) return seedTasks(); // 初回起動時のみサンプルを表示
      const data = JSON.parse(raw);
      return Array.isArray(data) ? data.map(normalizeTask).filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  function seedTasks() {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const now = Date.now();
    return [
      { id: uid(), title: '上のフォームから新しいタスクを追加してみよう', due: null, priority: 'high', completed: false, createdAt: now },
      { id: uid(), title: '⠿ をドラッグして並び替え（並び順が「手動」のとき）', due: toDateString(tomorrow), priority: 'medium', completed: false, createdAt: now - 1 },
      { id: uid(), title: 'チェックを付けるとタスクが完了になります', due: null, priority: 'low', completed: true, createdAt: now - 2 },
    ];
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
    } catch (e) {
      console.warn('localStorage への保存に失敗しました', e);
      showToast('保存に失敗しました。ストレージの空き容量を確認してください');
    }
  }

  /* ===== 表示対象の絞り込みと並び替え ===== */

  function visibleTasks() {
    let list = tasks.filter((t) => {
      if (filter === 'active' && t.completed) return false;
      if (filter === 'completed' && !t.completed) return false;
      if (query && !t.title.toLowerCase().includes(query)) return false;
      return true;
    });

    const NO_DUE = '9999-12-31'; // 期限なしは末尾に回すための番兵値
    const comparators = {
      due: (a, b) =>
        (a.due ?? NO_DUE).localeCompare(b.due ?? NO_DUE) ||
        PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority],
      priority: (a, b) =>
        PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
        (a.due ?? NO_DUE).localeCompare(b.due ?? NO_DUE),
      created: (a, b) => b.createdAt - a.createdAt,
    };
    const cmp = comparators[sortMode];
    if (cmp) list = [...list].sort(cmp);
    return list;
  }

  /* ===== 期限表示 ===== */

  function dueInfo(due, completed) {
    const [y, m, d] = due.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const fmt = y === today.getFullYear() ? `${m}月${d}日` : `${y}年${m}月${d}日`;
    if (completed) return { label: fmt, cls: '' };
    const diffDays = Math.round((date - today) / 86400000);
    if (diffDays < 0) return { label: `期限切れ・${fmt}`, cls: 'overdue' };
    if (diffDays === 0) return { label: '今日まで', cls: 'today' };
    if (diffDays === 1) return { label: '明日まで', cls: 'soon' };
    return { label: fmt, cls: '' };
  }

  /* ===== 描画 ===== */

  function render() {
    const list = visibleTasks();

    els.list.textContent = '';
    const frag = document.createDocumentFragment();
    for (const task of list) frag.appendChild(renderItem(task));
    els.list.appendChild(frag);

    els.empty.hidden = list.length !== 0;
    if (list.length === 0) els.empty.textContent = emptyMessage();

    updateCounts();

    if (focusEditOnRender) {
      focusEditOnRender = false;
      const input = els.list.querySelector('.task-item.editing .edit-title');
      if (input) {
        input.focus();
        input.select();
      }
    }
  }

  function renderItem(task) {
    const li = document.createElement('li');
    li.className = 'task-item' + (task.completed ? ' completed' : '');
    li.dataset.id = task.id;

    if (task.id === editingId) {
      li.classList.add('editing');
      li.appendChild(buildEditForm(task));
      return li;
    }

    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.textContent = '⠿';
    handle.title = 'ドラッグで並び替え';
    handle.setAttribute('aria-hidden', 'true');
    handle.draggable = sortMode === 'manual';
    handle.hidden = sortMode !== 'manual';
    li.appendChild(handle);

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'task-check';
    check.checked = task.completed;
    check.setAttribute(
      'aria-label',
      task.completed ? `「${task.title}」を未完了に戻す` : `「${task.title}」を完了にする`
    );
    li.appendChild(check);

    const body = document.createElement('div');
    body.className = 'task-body';

    const title = document.createElement('p');
    title.className = 'task-title';
    title.textContent = task.title;
    body.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'task-meta';

    const pri = document.createElement('span');
    pri.className = `badge priority-${task.priority}`;
    pri.textContent = `優先度: ${PRIORITY_LABEL[task.priority]}`;
    meta.appendChild(pri);

    if (task.due) {
      const info = dueInfo(task.due, task.completed);
      const due = document.createElement('span');
      due.className = 'badge due' + (info.cls ? ` ${info.cls}` : '');
      due.textContent = `📅 ${info.label}`;
      meta.appendChild(due);
    }

    body.appendChild(meta);
    li.appendChild(body);

    const actions = document.createElement('div');
    actions.className = 'task-actions';
    actions.appendChild(iconButton('edit-btn', `「${truncate(task.title)}」を編集`, '✏️'));
    actions.appendChild(iconButton('delete-btn', `「${truncate(task.title)}」を削除`, '🗑️'));
    li.appendChild(actions);

    return li;
  }

  function iconButton(cls, label, glyph) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `icon-btn ${cls}`;
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.textContent = glyph;
    return btn;
  }

  function buildEditForm(task) {
    const form = document.createElement('form');
    form.className = 'edit-form';

    const title = document.createElement('input');
    title.type = 'text';
    title.className = 'edit-title';
    title.required = true;
    title.maxLength = TITLE_MAX;
    title.value = task.title;
    title.setAttribute('aria-label', 'タスク名');
    form.appendChild(title);

    const row = document.createElement('div');
    row.className = 'edit-row';

    const due = document.createElement('input');
    due.type = 'date';
    due.className = 'edit-due';
    due.value = task.due ?? '';
    due.setAttribute('aria-label', '期限');
    row.appendChild(due);

    const pri = document.createElement('select');
    pri.className = 'edit-priority';
    pri.setAttribute('aria-label', '優先度');
    for (const [value, label] of [['high', '優先度: 高'], ['medium', '優先度: 中'], ['low', '優先度: 低']]) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      pri.appendChild(opt);
    }
    pri.value = task.priority;
    row.appendChild(pri);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn primary';
    saveBtn.textContent = '保存';
    row.appendChild(saveBtn);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn ghost cancel-btn';
    cancelBtn.textContent = 'キャンセル';
    row.appendChild(cancelBtn);

    form.appendChild(row);
    return form;
  }

  function emptyMessage() {
    if (tasks.length === 0) return 'タスクはまだありません。上のフォームから最初のタスクを追加しましょう ✨';
    if (query) return `「${query}」に一致するタスクはありません`;
    if (filter === 'active') return '未完了のタスクはありません。おつかれさまでした 🎉';
    if (filter === 'completed') return '完了済みのタスクはありません';
    return '表示できるタスクがありません';
  }

  function updateCounts() {
    const total = tasks.length;
    const done = tasks.filter((t) => t.completed).length;
    const active = total - done;
    const pct = total === 0 ? 0 : Math.round((done / total) * 100);

    els.countAll.textContent = total;
    els.countActive.textContent = active;
    els.countCompleted.textContent = done;
    els.itemsLeft.textContent = `残り ${active} 件`;
    els.progressBar.style.width = `${pct}%`;
    els.progressText.textContent = `${done} / ${total} 完了 (${pct}%)`;
    els.clearCompleted.disabled = done === 0;
  }

  /* ===== タスク操作 ===== */

  function addTask(title, due, priority) {
    tasks.unshift({
      id: uid(),
      title: title.slice(0, TITLE_MAX),
      due: due || null,
      priority,
      completed: false,
      createdAt: Date.now(),
    });
    save();
    render();
  }

  function toggleTask(id, completed) {
    const task = tasks.find((t) => t.id === id);
    if (!task) return;
    task.completed = completed;
    save();
    render();
  }

  function deleteTask(id) {
    const idx = tasks.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const snapshot = tasks.slice();
    const [removed] = tasks.splice(idx, 1);
    if (editingId === id) editingId = null;
    save();
    render();
    offerUndo(`「${truncate(removed.title)}」を削除しました`, snapshot);
  }

  function clearCompleted() {
    const doneCount = tasks.filter((t) => t.completed).length;
    if (doneCount === 0) return;
    const snapshot = tasks.slice();
    tasks = tasks.filter((t) => !t.completed);
    save();
    render();
    offerUndo(`完了済み ${doneCount} 件を削除しました`, snapshot);
  }

  function moveTask(draggedId, targetId, insertBefore) {
    const fromIdx = tasks.findIndex((t) => t.id === draggedId);
    if (fromIdx === -1) return;
    const [moved] = tasks.splice(fromIdx, 1);
    let toIdx = tasks.findIndex((t) => t.id === targetId);
    if (toIdx === -1) {
      tasks.splice(fromIdx, 0, moved); // 移動先が見つからなければ元に戻す
    } else {
      if (!insertBefore) toIdx += 1;
      tasks.splice(toIdx, 0, moved);
    }
    save();
    render();
  }

  /* ===== アンドゥ（元に戻す） ===== */

  function offerUndo(message, snapshot) {
    pendingUndo = snapshot;
    showToast(message, true);
  }

  function undo() {
    if (!pendingUndo) return;
    tasks = pendingUndo;
    pendingUndo = null;
    save();
    render();
    hideToast();
    showToast('元に戻しました');
  }

  /* ===== トースト ===== */

  function showToast(message, withUndo = false) {
    els.toastMessage.textContent = message;
    els.toastAction.hidden = !withUndo;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, UNDO_TIMEOUT_MS);
  }

  function hideToast() {
    els.toast.classList.remove('show');
    pendingUndo = null;
  }

  /* ===== テーマ ===== */

  const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    els.themeToggle.textContent = theme === 'dark' ? '☀️' : '🌙';
    els.themeToggle.setAttribute(
      'aria-label',
      theme === 'dark' ? 'ライトモードに切替' : 'ダークモードに切替'
    );
  }

  function resolveTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    return darkMedia.matches ? 'dark' : 'light';
  }

  /* ===== エクスポート / インポート ===== */

  function exportJson() {
    const data = {
      app: 'task_kanri',
      version: 1,
      exportedAt: new Date().toISOString(),
      tasks,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tasks-${toDateString(new Date()).replaceAll('-', '')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('JSON をエクスポートしました');
  }

  async function importJson(file) {
    try {
      const data = JSON.parse(await file.text());
      const raw = Array.isArray(data) ? data : data?.tasks;
      if (!Array.isArray(raw)) throw new Error('unsupported format');
      const imported = raw.map(normalizeTask).filter(Boolean);
      if (
        tasks.length > 0 &&
        !confirm(`現在の ${tasks.length} 件のタスクを、インポートする ${imported.length} 件で置き換えます。よろしいですか？`)
      ) {
        return;
      }
      tasks = imported;
      editingId = null;
      save();
      render();
      showToast(`${imported.length} 件のタスクをインポートしました`);
    } catch {
      showToast('インポートに失敗しました。JSON ファイルの内容を確認してください');
    }
  }

  /* ===== イベント登録 ===== */

  els.addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = els.newTitle.value.trim();
    if (!title) return;
    addTask(title, els.newDue.value, els.newPriority.value);
    els.addForm.reset();
    els.newPriority.value = 'medium';
    els.newTitle.focus();
  });

  els.search.addEventListener('input', () => {
    query = els.search.value.trim().toLowerCase();
    render();
  });

  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      els.search.value = '';
      query = '';
      render();
      els.search.blur();
    }
  });

  for (const btn of els.filterButtons) {
    btn.addEventListener('click', () => {
      filter = btn.dataset.filter;
      for (const b of els.filterButtons) {
        b.classList.toggle('is-active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      }
      render();
    });
  }

  els.sort.addEventListener('change', () => {
    sortMode = els.sort.value;
    localStorage.setItem(SORT_KEY, sortMode);
    render();
  });

  els.clearCompleted.addEventListener('click', clearCompleted);
  els.themeToggle.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  });
  els.exportBtn.addEventListener('click', exportJson);
  els.importInput.addEventListener('change', () => {
    const file = els.importInput.files && els.importInput.files[0];
    els.importInput.value = '';
    if (file) importJson(file);
  });
  els.toastAction.addEventListener('click', undo);

  // OS のテーマ変更に追従（手動で切り替えていない場合のみ）
  darkMedia.addEventListener('change', () => {
    if (!localStorage.getItem(THEME_KEY)) applyTheme(resolveTheme());
  });

  // 他のタブでの変更を反映
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      tasks = loadTasks();
      editingId = null;
      render();
    }
  });

  /* --- リスト内の操作（イベント委譲） --- */

  els.list.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const li = btn.closest('.task-item');
    if (!li) return;
    const id = li.dataset.id;

    if (btn.classList.contains('edit-btn')) {
      editingId = id;
      focusEditOnRender = true;
      render();
    } else if (btn.classList.contains('delete-btn')) {
      deleteTask(id);
    } else if (btn.classList.contains('cancel-btn')) {
      editingId = null;
      render();
    }
  });

  els.list.addEventListener('change', (e) => {
    if (!e.target.classList.contains('task-check')) return;
    const li = e.target.closest('.task-item');
    if (li) toggleTask(li.dataset.id, e.target.checked);
  });

  els.list.addEventListener('submit', (e) => {
    if (!e.target.classList.contains('edit-form')) return;
    e.preventDefault();
    const li = e.target.closest('.task-item');
    const task = tasks.find((t) => t.id === li.dataset.id);
    const title = e.target.querySelector('.edit-title').value.trim();
    if (task && title) {
      task.title = title.slice(0, TITLE_MAX);
      task.due = e.target.querySelector('.edit-due').value || null;
      task.priority = e.target.querySelector('.edit-priority').value;
    }
    editingId = null;
    save();
    render();
  });

  els.list.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && e.target.closest('.edit-form')) {
      editingId = null;
      render();
    }
  });

  /* --- ドラッグ&ドロップによる並び替え（手動順のときのみ） --- */

  els.list.addEventListener('dragstart', (e) => {
    if (sortMode !== 'manual') return;
    const li = e.target.closest('.task-item');
    if (!li) return;
    dragId = li.dataset.id;
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
  });

  els.list.addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearDropMarkers();
    const li = e.target.closest('.task-item');
    if (!li || li.dataset.id === dragId) return;
    const rect = li.getBoundingClientRect();
    const before = e.clientY < rect.top + rect.height / 2;
    li.classList.add(before ? 'drop-before' : 'drop-after');
  });

  els.list.addEventListener('drop', (e) => {
    if (!dragId) return;
    e.preventDefault();
    const li = e.target.closest('.task-item');
    if (li && li.dataset.id !== dragId) {
      const rect = li.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      moveTask(dragId, li.dataset.id, before);
    }
    endDrag();
  });

  els.list.addEventListener('dragend', endDrag);

  function endDrag() {
    dragId = null;
    clearDropMarkers();
    const dragging = els.list.querySelector('.dragging');
    if (dragging) dragging.classList.remove('dragging');
  }

  function clearDropMarkers() {
    for (const el of els.list.querySelectorAll('.drop-before, .drop-after')) {
      el.classList.remove('drop-before', 'drop-after');
    }
  }

  /* --- キーボードショートカット --- */

  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.target;
    const typing =
      el instanceof HTMLElement &&
      (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    if (typing) return;
    e.preventDefault();
    els.search.focus();
  });

  /* ===== 初期化 ===== */

  els.sort.value = sortMode;
  applyTheme(resolveTheme());
  render();
})();

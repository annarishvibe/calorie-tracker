/* Стройняшка — клиентская логика: роутер, авторизация, дневник, база блюд. */
(function () {
  'use strict';

  var $ = function (selector, root) { return (root || document).querySelector(selector); };
  var $$ = function (selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); };

  var MEAL_LABELS = ['Завтрак', 'Второй завтрак', 'Обед', 'Полдник', 'Ужин', 'Перед сном'];
  var APP_PAGES = ['diary', 'foods', 'settings'];
  var PAGE_TITLES = { diary: 'Дневник', foods: 'База блюд', settings: 'Настройки' };

  var state = {
    sb: null,
    config: null,
    user: null,
    profile: null,
    page: 'landing',
    view: 'diary',
    theme: 'system',
    foods: [],
    customFoods: [],
    selectedDate: todayISO(),
    monthEntries: [],
    entries: [],
    foodLimit: 60,
    foodQuery: '',
    foodCategory: 'all',
    modal: null,
    lastEstimate: null,
    authSeq: 0,
    revealObserver: null,
    installPrompt: null
  };

  /* ------------------------------ Утилиты ------------------------------ */

  function todayISO() { return isoDate(new Date()); }

  function isoDate(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, '0');
    var d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function parseDate(value) {
    var parts = String(value || '').split('-');
    return new Date(Number(parts[0]) || 1970, (Number(parts[1]) || 1) - 1, Number(parts[2]) || 1);
  }

  function addDays(value, amount) {
    var date = parseDate(value);
    date.setDate(date.getDate() + amount);
    return isoDate(date);
  }

  function fmt(value, digits) {
    var n = Number(value) || 0;
    return n.toLocaleString('ru-RU', { minimumFractionDigits: digits || 0, maximumFractionDigits: digits || 0 });
  }

  function round1(value) { return Math.round((Number(value) || 0) * 10) / 10; }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function dateRu(value, options) {
    return new Intl.DateTimeFormat('ru-RU', options).format(parseDate(value));
  }

  function errText(error) { return error && error.message ? error.message : String(error || 'Неизвестная ошибка'); }

  function mealLabel(index) {
    return index <= MEAL_LABELS.length ? MEAL_LABELS[index - 1] : 'Приём пищи ' + index;
  }

  function mealCount() {
    return Math.min(8, Math.max(2, Number(state.profile && state.profile.meals_per_day) || 4));
  }

  function mealOptions(selected) {
    var html = '';
    for (var i = 1; i <= mealCount(); i++) {
      html += '<option value="meal_' + i + '"' + (selected === 'meal_' + i ? ' selected' : '') + '>' + esc(mealLabel(i)) + '</option>';
    }
    return html;
  }

  function toast(message, isError, duration) {
    var root = $('#toast-root');
    if (!root) return;
    var el = document.createElement('div');
    el.className = 'toast' + (isError ? ' error' : '');
    el.textContent = message;
    root.appendChild(el);
    setTimeout(function () { el.remove(); }, duration || 4200);
  }

  function setBusy(button, flag, label) {
    if (!button) return;
    button.disabled = !!flag;
    if (flag) {
      button.dataset.original = button.innerHTML;
      if (label) button.textContent = label;
    } else if (button.dataset.original) {
      button.innerHTML = button.dataset.original;
      delete button.dataset.original;
    }
  }

  function allFoods() { return state.foods.concat(state.customFoods); }

  function findFood(id) {
    var list = allFoods();
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(id)) return list[i];
    }
    return null;
  }

  function targets() {
    var p = state.profile || {};
    if (p.use_manual_targets) {
      return {
        kcal: Number(p.daily_kcal) || 2000,
        protein: Number(p.protein_g) || 0,
        fat: Number(p.fat_g) || 0,
        carbs: Number(p.carbs_g) || 0
      };
    }
    return window.Nutrition.calculate(p);
  }

  function setMessage(selector, text, isError) {
    var node = $(selector);
    if (!node) return;
    node.textContent = text || '';
    node.style.color = isError === false ? 'var(--ok)' : '';
  }

  /* ------------------------------ Тема ------------------------------ */

  function applyTheme(theme) {
    var selected = theme || 'system';
    var resolved = selected;
    if (selected === 'system') {
      resolved = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', resolved);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0e0d0c' : '#f7f4ee');
    state.theme = selected;
    localStorage.setItem('sn-theme', selected);
    var settingsTheme = $('#set-theme');
    if (settingsTheme) settingsTheme.value = selected;
    $$('[data-theme-toggle]').forEach(function (button) {
      var icon = button.querySelector('i');
      if (icon) icon.className = resolved === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
    });
  }

  function toggleTheme() {
    var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    if (state.sb && state.user && state.profile) {
      state.profile.theme = next;
      state.sb.from('profiles').update({ theme: next }).eq('id', state.user.id).then(function () {});
    }
  }

  /* ------------------------------ Роутер ------------------------------ */

  function currentPage() {
    var params = new URLSearchParams(window.location.search);
    var page = params.get('page') || 'landing';
    return ['landing', 'login', 'register', 'onboarding', 'diary', 'foods', 'settings'].indexOf(page) === -1 ? 'landing' : page;
  }

  function go(page, options) {
    options = options || {};
    var url = new URL(window.location.href);
    if (page === 'landing') url.searchParams.delete('page');
    else url.searchParams.set('page', page);
    if (options.replace) window.history.replaceState({ page: page }, '', url.pathname + url.search + url.hash);
    else window.history.pushState({ page: page }, '', url.pathname + url.search + url.hash);
    showPage(page);
  }

  function showPage(page) {
    page = page || currentPage();

    if (APP_PAGES.indexOf(page) !== -1) {
      if (!state.user) { go('login', { replace: true }); return; }
      if (state.profile && !state.profile.onboarding_complete) { go('onboarding', { replace: true }); return; }
    }
    if (page === 'onboarding' && !state.user) { go('login', { replace: true }); return; }
    if ((page === 'login' || page === 'register') && state.user) {
      go(state.profile && !state.profile.onboarding_complete ? 'onboarding' : 'diary', { replace: true });
      return;
    }

    state.page = page;
    var shell = APP_PAGES.indexOf(page) !== -1 ? 'app' : page;
    $$('.page').forEach(function (node) {
      node.classList.toggle('hidden', node.dataset.page !== shell);
    });

    if (shell === 'app') {
      state.view = page;
      $$('.app-view').forEach(function (node) {
        node.classList.toggle('hidden', node.dataset.view !== page);
      });
      $$('.nav-item, .mobile-nav-item').forEach(function (node) {
        node.classList.toggle('active', node.dataset.appView === page);
      });
      $('#topbar-title').textContent = PAGE_TITLES[page] || 'Дневник';
      $('#topbar-date').textContent = new Intl.DateTimeFormat('ru-RU', {
        day: 'numeric', month: 'long', weekday: 'long'
      }).format(new Date());

      if (page === 'diary') { renderCalendar(); renderDay(); loadWeek(); }
      if (page === 'foods') { renderFoodChips(); renderFoods(); }
      if (page === 'settings') fillSettings();
    }

    if (page === 'landing') {
      renderLandingCategories();
      setupReveal();
    }

    window.scrollTo({ top: 0, behavior: 'auto' });
    closeSidebar();
  }

  /* ------------------------------ Загрузка ------------------------------ */

  document.addEventListener('DOMContentLoaded', init);
  window.addEventListener('popstate', function () { showPage(currentPage()); });

  async function init() {
    bindStaticEvents();
    applyTheme(localStorage.getItem('sn-theme') || 'system');
    setupReveal();
    renderLandingCategories();
    setupInstall();
    registerServiceWorker();

    await loadConfig();
    await loadFoods();
    renderLandingCategories();

    if (!state.sb) {
      setMessage('#login-message', 'Supabase не настроен. Проверьте assets/js/config.js или .env.', true);
      setMessage('#register-message', 'Supabase не настроен. Проверьте assets/js/config.js или .env.', true);
      showPage(currentPage());
      return;
    }

    state.sb.auth.onAuthStateChange(function (event, session) {
      if (event === 'SIGNED_OUT') {
        state.user = null;
        state.profile = null;
        state.entries = [];
        state.monthEntries = [];
        updateUserChip();
        if (APP_PAGES.indexOf(state.page) !== -1) go('login', { replace: true });
      } else if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'USER_UPDATED') {
        if (session && session.user) syncAuth(session.user);
      }
    });

    var sessionResult = await state.sb.auth.getSession();
    if (sessionResult.data && sessionResult.data.session && sessionResult.data.session.user) {
      await syncAuth(sessionResult.data.session.user);
    }
    showPage(currentPage());
  }

  async function loadConfig() {
    var cfg = Object.assign({}, window.APP_CONFIG || {});
    if (!cfg.supabaseUrl || !cfg.anonKey) {
      try {
        var response = await fetch('api/config', { cache: 'no-store' });
        if (response.ok) {
          var remote = await response.json();
          if (remote.supabaseUrl) cfg.supabaseUrl = remote.supabaseUrl;
          if (remote.anonKey) cfg.anonKey = remote.anonKey;
        }
      } catch (error) { /* статический хостинг без бэкенда */ }
    }

    state.config = cfg;
    if (cfg.supabaseUrl && cfg.anonKey && window.supabase) {
      state.sb = window.supabase.createClient(cfg.supabaseUrl, cfg.anonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
    }
  }

  async function loadFoods() {
    var urls = ['data/foods.json', 'api/foods?limit=2000', 'https://raw.githubusercontent.com/annarishvibe/calorie-tracker/main/data/foods.json'];
    var items = [];
    for (var i = 0; i < urls.length; i++) {
      try {
        var response = await fetch(urls[i], { cache: 'no-store' });
        if (!response.ok) continue;
        var data = await response.json();
        items = Array.isArray(data) ? data : (data.items || []);
        if (items.length) break;
      } catch (error) { /* пробуем следующий источник */ }
    }
    state.foods = window.FoodBase ? window.FoodBase.expand(items) : items;
  }

  async function loadCustomFoods() {
    if (!state.sb || !state.user) { state.customFoods = []; return; }
    var result = await state.sb.from('foods').select('*').eq('is_custom', true).order('name');
    state.customFoods = result.error ? [] : (result.data || []);
  }

  /* ------------------------------ Авторизация ------------------------------ */

  async function syncAuth(user) {
    var seq = ++state.authSeq;
    state.user = user;
    updateUserChip();

    var result = await state.sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (seq !== state.authSeq) return;

    if (result.error && result.error.code !== 'PGRST116') {
      toast('Не удалось загрузить профиль: ' + errText(result.error), true);
    }
    state.profile = result.data || null;

    if (!state.profile) {
      var created = await state.sb.from('profiles').upsert({
        id: user.id,
        display_name: (user.email || '').split('@')[0],
        email: user.email || null
      }).select().single();
      if (!created.error) state.profile = created.data;
    }

    await loadCustomFoods();
    if (seq !== state.authSeq) return;

    if (state.profile && state.profile.theme) applyTheme(state.profile.theme);
    updateUserChip();

    if (!state.profile || !state.profile.onboarding_complete) {
      fillOnboarding();
      if (state.page !== 'landing') go('onboarding', { replace: true });
      return;
    }

    if (state.page === 'login' || state.page === 'register' || state.page === 'onboarding') {
      await Promise.all([loadMonth(), loadDay(), loadWeek()]);
      go('diary', { replace: true });
      return;
    }

    if (APP_PAGES.indexOf(state.page) !== -1) {
      await Promise.all([loadMonth(), loadDay(), loadWeek()]);
      showPage(state.page);
    }
  }

  function updateUserChip() {
    var chip = $('#user-chip');
    if (!chip) return;
    var name = state.profile && state.profile.display_name;
    if (!name && state.user) name = (state.user.email || '').split('@')[0];
    chip.innerHTML = '<i class="fa-regular fa-circle-user"></i><span>' + esc(name || 'Гость') + '</span>';
    var email = $('#account-email');
    if (email) email.textContent = (state.user && state.user.email) || '—';
  }

  /* ------------------------------ Анкета ------------------------------ */

  function collectOnboarding() {
    return {
      display_name: $('#onb-name').value.trim(),
      sex: activeChip('onb-sex') || 'female',
      age: Number($('#onb-age').value),
      weight_kg: Number($('#onb-weight').value),
      height_cm: Number($('#onb-height').value),
      activity_level: $('#onb-activity').value,
      goal: activeChip('onb-goal') || 'maintain',
      meals_per_day: Math.min(8, Math.max(2, Number($('#onb-meals').value) || 4))
    };
  }

  function activeChip(group) {
    var node = $('[data-chip-group="' + group + '"] .chip.active');
    return node ? node.dataset.value : '';
  }

  function setChip(group, value) {
    $$('[data-chip-group="' + group + '"] .chip').forEach(function (chip) {
      chip.classList.toggle('active', chip.dataset.value === value);
    });
  }

  function fillOnboarding() {
    var p = state.profile || {};
    if (!$('#onb-name')) return;
    $('#onb-name').value = p.display_name || (state.user && (state.user.email || '').split('@')[0]) || '';
    setChip('onb-sex', p.sex || 'female');
    $('#onb-age').value = p.age || 30;
    $('#onb-weight').value = p.weight_kg || 65;
    $('#onb-height').value = p.height_cm || 170;
    $('#onb-activity').value = p.activity_level || 'moderate';
    setChip('onb-goal', p.goal || 'maintain');
    $('#onb-meals').value = p.meals_per_day || 4;
    updateOnboardingSummary();
  }

  function updateOnboardingSummary() {
    if (!$('#onb-kcal')) return;
    var result = window.Nutrition.calculate(collectOnboarding());
    $('#onb-kcal').textContent = fmt(result.kcal);
    $('#onb-bmr').textContent = fmt(result.bmr);
    $('#onb-maint').textContent = fmt(result.maintenance);
    $('#onb-per-meal').textContent = fmt(result.per_meal_kcal);
    $('#onb-protein').textContent = fmt(result.protein);
    $('#onb-fat').textContent = fmt(result.fat);
    $('#onb-carbs').textContent = fmt(result.carbs);
    $('#onb-progress').style.width = Math.min(100, result.kcal / 3500 * 100) + '%';
  }

  /* ------------------------------ Дневник ------------------------------ */

  async function loadMonth() {
    if (!state.user) return;
    var date = parseDate(state.selectedDate);
    var start = isoDate(new Date(date.getFullYear(), date.getMonth(), 1));
    var end = isoDate(new Date(date.getFullYear(), date.getMonth() + 1, 0));
    var result = await state.sb.from('diary_entries')
      .select('entry_date, kcal').eq('user_id', state.user.id)
      .gte('entry_date', start).lte('entry_date', end);
    state.monthEntries = result.error ? [] : (result.data || []);
    renderCalendar();
  }

  async function loadDay() {
    if (!state.user) return;
    var result = await state.sb.from('diary_entries').select('*')
      .eq('user_id', state.user.id).eq('entry_date', state.selectedDate)
      .order('created_at', { ascending: true });
    state.entries = result.error ? [] : (result.data || []);
    renderDay();
  }

  async function loadWeek() {
    var byDate = {};
    if (state.user) {
      var result = await state.sb.from('diary_entries').select('entry_date, kcal')
        .eq('user_id', state.user.id)
        .gte('entry_date', addDays(state.selectedDate, -6))
        .lte('entry_date', state.selectedDate);
      if (!result.error) {
        (result.data || []).forEach(function (row) {
          byDate[row.entry_date] = (byDate[row.entry_date] || 0) + (Number(row.kcal) || 0);
        });
      }
    }
    var html = '';
    for (var i = 6; i >= 0; i--) {
      var date = addDays(state.selectedDate, -i);
      html += '<div class="week-day' + (date === todayISO() ? ' is-today' : '') + '">' +
        '<span>' + esc(dateRu(date, { day: 'numeric', month: 'short' })) + '</span>' +
        '<strong>' + fmt(byDate[date] || 0) + '</strong><span>ккал</span></div>';
    }
    var node = $('#week-summary');
    if (node) node.innerHTML = html;
  }

  function renderCalendar() {
    var grid = $('#calendar-grid');
    if (!grid) return;
    var date = parseDate(state.selectedDate);
    var year = date.getFullYear();
    var month = date.getMonth();
    $('#calendar-month').textContent = dateRu(state.selectedDate, { month: 'long', year: 'numeric' });

    var counts = {};
    state.monthEntries.forEach(function (row) { counts[row.entry_date] = (counts[row.entry_date] || 0) + 1; });

    var first = new Date(year, month, 1);
    var offset = (first.getDay() + 6) % 7;
    var cells = [];
    var i;
    for (i = 0; i < offset; i++) {
      cells.push({ date: isoDate(new Date(year, month, 1 - offset + i)), other: true });
    }
    var daysInMonth = new Date(year, month + 1, 0).getDate();
    for (i = 1; i <= daysInMonth; i++) {
      cells.push({ date: isoDate(new Date(year, month, i)), other: false });
    }
    var nextDay = 1;
    while (cells.length < 42) {
      cells.push({ date: isoDate(new Date(year, month + 1, nextDay++)), other: true });
    }

    grid.innerHTML = cells.map(function (cell) {
      var classes = ['calendar-cell'];
      if (cell.other) classes.push('other');
      if (cell.date === todayISO()) classes.push('today');
      if (cell.date === state.selectedDate) classes.push('selected');
      var dot = counts[cell.date] ? '<span class="dot"></span>' : '';
      return '<button type="button" class="' + classes.join(' ') + '" data-date="' + cell.date + '">' +
        '<span>' + Number(cell.date.slice(-2)) + '</span>' + dot + '</button>';
    }).join('');
  }

  async function selectDate(date) {
    state.selectedDate = date;
    renderCalendar();
    await Promise.all([loadMonth(), loadDay(), loadWeek()]);
    renderDay();
  }

  function renderDay() {
    var total = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    state.entries.forEach(function (entry) {
      total.kcal += Number(entry.kcal) || 0;
      total.protein += Number(entry.protein) || 0;
      total.fat += Number(entry.fat) || 0;
      total.carbs += Number(entry.carbs) || 0;
    });
    var goal = targets();
    var ratio = goal.kcal ? Math.min(1.4, total.kcal / goal.kcal) : 0;

    if ($('#day-title')) $('#day-title').textContent = dateRu(state.selectedDate, { day: 'numeric', month: 'long' });
    if ($('#day-subtitle')) {
      $('#day-subtitle').textContent = dateRu(state.selectedDate, { weekday: 'long' }) +
        (state.selectedDate === todayISO() ? ' · сегодня' : '');
    }
    $('#totals-kcal').textContent = fmt(total.kcal);
    $('#totals-target').textContent = fmt(goal.kcal);
    $('#totals-protein').textContent = fmt(total.protein) + ' / ' + fmt(goal.protein);
    $('#totals-fat').textContent = fmt(total.fat) + ' / ' + fmt(goal.fat);
    $('#totals-carbs').textContent = fmt(total.carbs) + ' / ' + fmt(goal.carbs);
    $('#progress-bar').style.width = Math.min(100, ratio * 100) + '%';

    var ring = $('#dash-ring-value');
    if (ring) {
      var circumference = 2 * Math.PI * 52;
      ring.style.strokeDasharray = circumference;
      ring.style.strokeDashoffset = circumference * (1 - Math.min(1, ratio));
    }
    if ($('#dash-ring-percent')) $('#dash-ring-percent').textContent = Math.round(ratio * 100) + '%';

    var count = mealCount();
    var html = '';
    for (var i = 1; i <= count; i++) {
      var slot = 'meal_' + i;
      var items = state.entries.filter(function (entry) { return entry.meal_slot === slot; });
      var slotKcal = items.reduce(function (sum, entry) { return sum + (Number(entry.kcal) || 0); }, 0);
      html += '<div class="meal-section"><div class="meal-head"><div>' +
        '<strong>' + esc(mealLabel(i)) + '</strong> ' +
        '<small>' + fmt(slotKcal) + ' / ' + fmt(Math.round(goal.kcal / count)) + ' ккал</small></div>' +
        '<button class="icon-btn" type="button" data-meal="' + slot + '" aria-label="Добавить блюдо"><i class="fa-solid fa-plus"></i></button>' +
        '</div><div class="meal-body">';

      if (items.length) {
        html += items.map(function (entry) {
          return '<div class="entry-row">' +
            '<div class="entry-name"><strong>' + esc(entry.food_name) + '</strong><small>' + fmt(entry.grams, 1) + ' г</small></div>' +
            '<span class="entry-macros">Б ' + fmt(entry.protein, 1) + ' · Ж ' + fmt(entry.fat, 1) + ' · У ' + fmt(entry.carbs, 1) + '</span>' +
            '<span class="entry-kcal">' + fmt(entry.kcal, 1) + ' ккал</span>' +
            '<button class="entry-delete" type="button" data-id="' + esc(entry.id) + '" title="Удалить запись"><i class="fa-regular fa-trash-can"></i></button>' +
            '</div>';
        }).join('');
      } else {
        html += '<div class="empty-meal">Пока пусто — добавь что-нибудь вкусное.</div>';
      }

      html += '<button class="btn btn-ghost add-food" type="button" data-meal="' + slot + '">' +
        '<i class="fa-solid fa-plus"></i> Добавить блюдо</button></div></div>';
    }
    $('#meals-container').innerHTML = html;
  }

  async function addEntry(food, grams, slot, date) {
    var macros = window.Nutrition.byGrams(food, grams);
    var row = {
      user_id: state.user.id,
      entry_date: date,
      meal_slot: slot,
      food_id: food.is_custom ? food.id : null,
      food_name: food.name,
      grams: grams,
      kcal: macros.kcal,
      protein: macros.protein,
      fat: macros.fat,
      carbs: macros.carbs
    };
    var result = await state.sb.from('diary_entries').insert(row);
    if (result.error) { toast('Не удалось добавить запись: ' + errText(result.error), true); return false; }
    state.selectedDate = date;
    await Promise.all([loadMonth(), loadDay(), loadWeek()]);
    renderDay();
    toast('Добавлено: ' + food.name);
    return true;
  }

  /* ------------------------------ Модальное окно ------------------------------ */

  function openFoodModal(slot, presetFood, presetDate) {
    if (!state.user) {
      toast('Сначала создайте аккаунт — это минута', true);
      go('register');
      return;
    }
    state.modal = {
      slot: slot || 'meal_1',
      date: presetDate || state.selectedDate,
      selected: presetFood || null,
      query: '',
      category: 'all',
      limit: 40,
      tab: 'picker',
      estimate: null,
      estimateQuery: ''
    };
    $('#modal-title').textContent = presetFood ? 'Добавить блюдо' : 'Выбрать блюдо';
    $('#modal').classList.remove('hidden');
    document.body.classList.add('no-scroll');
    renderModal();
  }

  function closeModal() {
    $('#modal').classList.add('hidden');
    document.body.classList.remove('no-scroll');
    state.modal = null;
  }

  function renderModal() {
    if (!state.modal) return;
    var modal = state.modal;
    $('#modal-body').innerHTML =
      '<div class="tabs">' +
      '<button class="tab' + (modal.tab === 'picker' ? ' active' : '') + '" type="button" data-modal-tab="picker">Из базы</button>' +
      '<button class="tab' + (modal.tab === 'estimate' ? ' active' : '') + '" type="button" data-modal-tab="estimate">Оценить</button>' +
      '<button class="tab' + (modal.tab === 'custom' ? ' active' : '') + '" type="button" data-modal-tab="custom">Своё блюдо</button>' +
      '</div>' +
      '<div id="modal-picker" class="' + (modal.tab === 'picker' ? '' : 'hidden') + '">' +
      '<div class="form-grid compact" style="margin-bottom:12px">' +
      '<label class="field"><span>Поиск</span><input id="mp-search" type="search" value="' + esc(modal.query) + '" placeholder="Название блюда"></label>' +
      '<label class="field"><span>Категория</span><select id="mp-category"></select></label>' +
      '</div>' +
      '<div class="picker-list" id="mp-list"></div>' +
      '<div id="mp-selection"></div></div>' +
      '<div id="modal-estimate" class="' + (modal.tab === 'estimate' ? '' : 'hidden') + '">' +
      '<form id="mp-estimate-form" class="stack-form">' +
      '<label class="field"><span>Название блюда</span><input id="mp-estimate-input" type="text" value="' + esc(modal.estimateQuery) + '" placeholder="Например, паста карбонара"></label>' +
      '<button class="btn btn-outline btn-block" type="submit">Оценить состав</button>' +
      '</form><div id="mp-estimate-result"></div></div>' +
      '<div id="modal-custom" class="' + (modal.tab === 'custom' ? '' : 'hidden') + '">' +
      '<form id="mp-custom-form" class="modal-form" novalidate>' +
      '<label class="field field-wide"><span>Название</span><input id="mcf-name" type="text" required></label>' +
      '<label class="field"><span>Категория</span><input id="mcf-category" type="text" value="Свои блюда"></label>' +
      '<label class="field"><span>Ккал / 100 г</span><input id="mcf-kcal" type="number" min="0" step="0.1" required></label>' +
      '<label class="field"><span>Белки, г</span><input id="mcf-protein" type="number" min="0" step="0.1" value="0"></label>' +
      '<label class="field"><span>Жиры, г</span><input id="mcf-fat" type="number" min="0" step="0.1" value="0"></label>' +
      '<label class="field"><span>Углеводы, г</span><input id="mcf-carbs" type="number" min="0" step="0.1" value="0"></label>' +
      '<label class="field"><span>Порция, г</span><input id="mcf-serving" type="number" min="1" step="1" value="100"></label>' +
      '<label class="field"><span>Приём пищи</span><select id="mcf-meal">' + mealOptions(modal.slot) + '</select></label>' +
      '<label class="field"><span>Дата</span><input id="mcf-date" type="date" value="' + esc(modal.date) + '"></label>' +
      '<button class="btn btn-primary btn-block" type="submit"><i class="fa-solid fa-plus"></i> Создать и добавить</button>' +
      '</form></div>';

    fillModalCategories();
    renderPickerList();
    renderSelection();
    renderModalEstimate();

    $('#mp-search').addEventListener('input', function (event) {
      state.modal.query = event.target.value;
      state.modal.limit = 40;
      renderPickerList();
    });
    $('#mp-category').addEventListener('change', function (event) {
      state.modal.category = event.target.value;
      state.modal.limit = 40;
      renderPickerList();
    });
    $('#mp-list').addEventListener('click', function (event) {
      var button = event.target.closest('[data-food-id]');
      if (!button) return;
      state.modal.selected = findFood(button.dataset.foodId);
      renderPickerList();
      renderSelection();
    });
    $('#modal-picker').addEventListener('click', function (event) {
      if (event.target.closest('#mp-add')) confirmModalAdd();
    });
    $('#modal-picker').addEventListener('input', function (event) {
      if (event.target.id === 'mp-grams') updateModalPreview();
      if (event.target.id === 'mp-date') state.modal.date = event.target.value;
      if (event.target.id === 'mp-meal') state.modal.slot = event.target.value;
    });
    $('#mp-custom-form').addEventListener('submit', createCustomFromModal);

    $('#mp-estimate-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var query = $('#mp-estimate-input').value.trim();
      if (!query) return;
      state.modal.estimateQuery = query;
      state.modal.estimate = window.FoodBase.estimate(query);
      renderModalEstimate();
    });
    $('#modal-estimate').addEventListener('click', function (event) {
      if (event.target.closest('#mp-estimate-add')) addEstimateFromModal();
    });
    $('#modal-estimate').addEventListener('input', function (event) {
      if (event.target.id === 'mp-est-grams') updateEstimatePreview();
      if (event.target.id === 'mp-est-date') state.modal.date = event.target.value;
      if (event.target.id === 'mp-est-meal') state.modal.slot = event.target.value;
    });
  }

  function fillModalCategories() {
    var select = $('#mp-category');
    if (!select || !state.modal) return;
    var categories = [];
    allFoods().forEach(function (food) {
      if (food.category && categories.indexOf(food.category) === -1) categories.push(food.category);
    });
    categories.sort(function (a, b) { return a.localeCompare(b, 'ru'); });
    select.innerHTML = '<option value="all">Все категории</option>' + categories.map(function (category) {
      return '<option value="' + esc(category) + '"' + (state.modal.category === category ? ' selected' : '') + '>' + esc(category) + '</option>';
    }).join('');
  }

  function filteredFoods(query, category) {
    var q = String(query || '').trim().toLocaleLowerCase('ru');
    return allFoods().filter(function (food) {
      var text = (String(food.name) + ' ' + String(food.category || '')).toLocaleLowerCase('ru');
      return (!q || text.indexOf(q) !== -1) && (category === 'all' || food.category === category);
    });
  }

  function renderPickerList() {
    var list = $('#mp-list');
    if (!list || !state.modal) return;
    var filtered = filteredFoods(state.modal.query, state.modal.category);
    var shown = filtered.slice(0, state.modal.limit);
    list.innerHTML = shown.map(function (food) {
      var active = state.modal.selected && String(state.modal.selected.id) === String(food.id);
      return '<button class="picker-item' + (active ? ' selected' : '') + '" type="button" data-food-id="' + esc(food.id) + '">' +
        '<span>' + esc(food.name) + '<br><small>' + esc(food.category) + '</small></span>' +
        '<span class="num">' + fmt(food.kcal) + ' ккал</span></button>';
    }).join('') || '<div class="empty-meal" style="padding:14px">Ничего не найдено. Попробуйте другое слово или вкладку «Оценить».</div>';
  }

  function renderSelection() {
    var node = $('#mp-selection');
    if (!node || !state.modal) return;
    var food = state.modal.selected;
    if (!food) { node.innerHTML = ''; return; }
    var grams = food.serving_g || 100;
    node.innerHTML = '<div class="selected-line">Выбрано: <strong>' + esc(food.name) + '</strong> · ' + fmt(food.kcal) + ' ккал / 100 г</div>' +
      '<div class="modal-form">' +
      '<label class="field"><span>Граммы</span><input id="mp-grams" type="number" min="1" step="1" value="' + grams + '"></label>' +
      '<label class="field"><span>Приём пищи</span><select id="mp-meal">' + mealOptions(state.modal.slot) + '</select></label>' +
      '<label class="field field-wide"><span>Дата</span><input id="mp-date" type="date" value="' + esc(state.modal.date) + '"></label>' +
      '<div class="selected-line field-wide" id="mp-preview"></div>' +
      '<button class="btn btn-primary btn-block" type="button" id="mp-add"><i class="fa-solid fa-plus"></i> Добавить в дневник</button>' +
      '</div>';
    updateModalPreview();
  }

  function updateModalPreview() {
    var node = $('#mp-preview');
    if (!node || !state.modal || !state.modal.selected) return;
    var grams = Number($('#mp-grams').value) || 0;
    var macros = window.Nutrition.byGrams(state.modal.selected, grams);
    node.textContent = fmt(macros.kcal, 1) + ' ккал · Б ' + fmt(macros.protein, 1) +
      ' · Ж ' + fmt(macros.fat, 1) + ' · У ' + fmt(macros.carbs, 1);
  }

  async function confirmModalAdd() {
    if (!state.modal || !state.modal.selected) { toast('Сначала выберите блюдо', true); return; }
    var grams = Number($('#mp-grams').value);
    if (!(grams > 0)) { toast('Укажите вес порции больше нуля', true); return; }
    var date = $('#mp-date').value || state.selectedDate;
    var slot = $('#mp-meal').value;
    var ok = await addEntry(state.modal.selected, grams, slot, date);
    if (ok) { closeModal(); if (state.page !== 'diary') go('diary'); }
  }

  async function createCustomFromModal(event) {
    event.preventDefault();
    var food = {
      name: $('#mcf-name').value.trim(),
      category: $('#mcf-category').value.trim() || 'Свои блюда',
      kcal: Number($('#mcf-kcal').value),
      protein: Number($('#mcf-protein').value) || 0,
      fat: Number($('#mcf-fat').value) || 0,
      carbs: Number($('#mcf-carbs').value) || 0,
      serving_g: Number($('#mcf-serving').value) || 100,
      is_custom: true,
      created_by: state.user.id
    };
    if (!food.name || !(food.kcal >= 0)) { toast('Заполните название и калорийность', true); return; }
    var button = event.target.querySelector('[type="submit"]');
    setBusy(button, true, 'Сохраняем…');
    var result = await state.sb.from('foods').insert(food).select().single();
    setBusy(button, false);
    if (result.error) { toast('Не удалось сохранить блюдо: ' + errText(result.error), true); return; }
    state.customFoods.push(result.data);
    var ok = await addEntry(result.data, food.serving_g, $('#mcf-meal').value, $('#mcf-date').value || state.selectedDate);
    if (ok) { closeModal(); if (state.page !== 'diary') go('diary'); else renderFoods(); }
  }

  function renderModalEstimate() {
    var node = $('#mp-estimate-result');
    if (!node || !state.modal) return;
    var estimate = state.modal.estimate;
    if (!estimate) { node.innerHTML = ''; return; }
    node.innerHTML = '<div class="selected-line">Оценка: <strong>' + esc(estimate.name) + '</strong> · ' + fmt(estimate.kcal) + ' ккал / 100 г</div>' +
      '<div class="modal-form">' +
      '<label class="field"><span>Граммы</span><input id="mp-est-grams" type="number" min="1" step="1" value="100"></label>' +
      '<label class="field"><span>Приём пищи</span><select id="mp-est-meal">' + mealOptions(state.modal.slot) + '</select></label>' +
      '<label class="field field-wide"><span>Дата</span><input id="mp-est-date" type="date" value="' + esc(state.modal.date) + '"></label>' +
      '<div class="selected-line field-wide" id="mp-est-preview"></div>' +
      '<button class="btn btn-primary btn-block" type="button" id="mp-estimate-add"><i class="fa-solid fa-plus"></i> Добавить оценку в дневник</button>' +
      '</div>';
    updateEstimatePreview();
  }

  function updateEstimatePreview() {
    var node = $('#mp-est-preview');
    if (!node || !state.modal || !state.modal.estimate) return;
    var grams = Number($('#mp-est-grams').value) || 0;
    var macros = window.Nutrition.byGrams(state.modal.estimate, grams);
    node.textContent = fmt(macros.kcal, 1) + ' ккал · Б ' + fmt(macros.protein, 1) +
      ' · Ж ' + fmt(macros.fat, 1) + ' · У ' + fmt(macros.carbs, 1);
  }

  async function addEstimateFromModal() {
    if (!state.modal || !state.modal.estimate) return;
    var grams = Number($('#mp-est-grams').value);
    if (!(grams > 0)) { toast('Укажите вес порции', true); return; }
    var ok = await addEntry(state.modal.estimate, grams, $('#mp-est-meal').value, $('#mp-est-date').value || state.selectedDate);
    if (ok) { closeModal(); if (state.page !== 'diary') go('diary'); }
  }

  /* ------------------------------ База блюд ------------------------------ */

  function renderFoodChips() {
    var node = $('#food-categories');
    if (!node) return;
    var counts = {};
    allFoods().forEach(function (food) {
      var category = food.category || 'Другое';
      counts[category] = (counts[category] || 0) + 1;
    });
    var categories = Object.keys(counts).sort(function (a, b) { return a.localeCompare(b, 'ru'); });
    var html = '<button class="chip' + (state.foodCategory === 'all' ? ' active' : '') + '" type="button" data-cat="all">Все · ' + allFoods().length + '</button>';
    html += categories.map(function (category) {
      return '<button class="chip' + (state.foodCategory === category ? ' active' : '') + '" type="button" data-cat="' + esc(category) + '">' +
        esc(category) + ' · ' + counts[category] + '</button>';
    }).join('');
    node.innerHTML = html;
  }

  function renderFoods() {
    var grid = $('#foods-grid');
    if (!grid) return;
    var filtered = filteredFoods(state.foodQuery, state.foodCategory);
    $('#food-count').textContent = filtered.length + ' блюд';
    var shown = filtered.slice(0, state.foodLimit);
    grid.innerHTML = shown.map(function (food) {
      return '<article class="food-card">' +
        '<div class="food-card-top"><div><h3>' + esc(food.name) + (food.is_custom ? ' <span class="tag">своё</span>' : '') + '</h3>' +
        '<div class="food-cat">' + esc(food.category) + '</div></div>' +
        '<div class="food-kcal">' + fmt(food.kcal) + '<small> ккал</small></div></div>' +
        '<div class="food-macros"><span>Б <b>' + fmt(food.protein, 1) + '</b></span><span>Ж <b>' + fmt(food.fat, 1) + '</b></span><span>У <b>' + fmt(food.carbs, 1) + '</b></span><span>' + fmt(food.serving_g) + ' г</span></div>' +
        '<button class="btn btn-ghost btn-xs food-add" type="button" data-food-id="' + esc(food.id) + '"><i class="fa-solid fa-plus"></i> В дневник</button>' +
        '</article>';
    }).join('') || '<div class="empty-meal" style="padding:24px">Ничего не найдено. Загляните в «Оценку состава» справа.</div>';
    $('#foods-more').classList.toggle('hidden', shown.length >= filtered.length);
  }

  async function saveCustomFoodFromPage(event) {
    event.preventDefault();
    if (!state.user) { toast('Сначала войдите в аккаунт', true); go('login'); return; }
    var food = {
      name: $('#cf-name').value.trim(),
      category: $('#cf-category').value.trim() || 'Свои блюда',
      kcal: Number($('#cf-kcal').value),
      protein: Number($('#cf-protein').value) || 0,
      fat: Number($('#cf-fat').value) || 0,
      carbs: Number($('#cf-carbs').value) || 0,
      serving_g: Number($('#cf-serving').value) || 100,
      is_custom: true,
      created_by: state.user.id
    };
    if (!food.name || !(food.kcal >= 0)) { toast('Заполните название и калорийность', true); return; }
    var button = $('#cf-save');
    setBusy(button, true, 'Сохраняем…');
    var result = await state.sb.from('foods').insert(food).select().single();
    setBusy(button, false);
    if (result.error) { toast('Не удалось сохранить блюдо: ' + errText(result.error), true); return; }
    state.customFoods.push(result.data);
    event.target.reset();
    $('#cf-category').value = 'Свои блюда';
    $('#cf-serving').value = '100';
    renderFoodChips();
    renderFoods();
    toast('Блюдо «' + food.name + '» сохранено');
  }

  /* ------------------------------ Настройки ------------------------------ */

  function fillSettings() {
    var p = state.profile;
    if (!p || !$('#set-name')) return;
    $('#set-name').value = p.display_name || '';
    $('#set-sex').value = p.sex || 'female';
    $('#set-age').value = p.age || 30;
    $('#set-weight').value = p.weight_kg || 65;
    $('#set-height').value = p.height_cm || 170;
    $('#set-activity').value = p.activity_level || 'moderate';
    $('#set-goal').value = p.goal || 'maintain';
    $('#set-meals').value = p.meals_per_day || 4;
    $('#set-theme').value = p.theme || state.theme || 'system';
    $('#set-manual').checked = !!p.use_manual_targets;
    $('#manual-targets').classList.toggle('hidden', !p.use_manual_targets);
    var goal = targets();
    $('#set-kcal').value = Math.round(goal.kcal);
    $('#set-protein').value = Math.round(goal.protein);
    $('#set-fat').value = Math.round(goal.fat);
    $('#set-carbs').value = Math.round(goal.carbs);
    updateUserChip();
  }

  async function saveSettings(event) {
    event.preventDefault();
    if (!state.user) return;
    var profile = {
      display_name: $('#set-name').value.trim(),
      sex: $('#set-sex').value,
      age: Number($('#set-age').value),
      weight_kg: Number($('#set-weight').value),
      height_cm: Number($('#set-height').value),
      activity_level: $('#set-activity').value,
      goal: $('#set-goal').value,
      meals_per_day: Math.min(8, Math.max(2, Number($('#set-meals').value) || 4)),
      theme: $('#set-theme').value,
      use_manual_targets: $('#set-manual').checked,
      email: state.user.email || null
    };
    var calculated = window.Nutrition.calculate(profile);
    profile.daily_kcal = profile.use_manual_targets ? Number($('#set-kcal').value) : calculated.kcal;
    profile.protein_g = profile.use_manual_targets ? Number($('#set-protein').value) : calculated.protein;
    profile.fat_g = profile.use_manual_targets ? Number($('#set-fat').value) : calculated.fat;
    profile.carbs_g = profile.use_manual_targets ? Number($('#set-carbs').value) : calculated.carbs;

    var button = $('#set-save');
    setBusy(button, true, 'Сохраняем…');
    var result = await state.sb.from('profiles').update(profile).eq('id', state.user.id).select().single();
    setBusy(button, false);
    if (result.error) { toast('Не удалось сохранить настройки: ' + errText(result.error), true); return; }
    state.profile = result.data;
    applyTheme(profile.theme);
    updateUserChip();
    fillSettings();
    renderDay();
    toast('Настройки сохранены');
  }

  async function exportCsv() {
    if (!state.user) return;
    var result = await state.sb.from('diary_entries').select('*')
      .eq('user_id', state.user.id).order('entry_date').order('created_at');
    if (result.error) { toast('Не удалось выгрузить данные: ' + errText(result.error), true); return; }
    var lines = ['Дата;Приём пищи;Блюдо;Граммы;Ккал;Белки;Жиры;Углеводы'];
    (result.data || []).forEach(function (row) {
      lines.push([
        row.entry_date,
        mealLabel(Number(String(row.meal_slot).split('_')[1]) || 1),
        '"' + String(row.food_name).replace(/"/g, '""') + '"',
        row.grams, row.kcal, row.protein, row.fat, row.carbs
      ].join(';'));
    });
    var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = 'stroynyashka-' + todayISO() + '.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('Дневник выгружен в CSV');
  }

  /* ------------------------------ Лендинг ------------------------------ */

  function renderLandingCategories() {
    var node = $('#landing-categories');
    if (!node) return;
    var counts = {};
    allFoods().forEach(function (food) {
      var category = food.category || 'Другое';
      counts[category] = (counts[category] || 0) + 1;
    });
    var categories = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 8);
    node.innerHTML = categories.map(function (category) {
      return '<button class="category-card" type="button" data-category="' + esc(category) + '">' +
        '<strong>' + esc(category) + '</strong><span>' + counts[category] + '</span></button>';
    }).join('');

    var stat = $('[data-food-stat]');
    if (stat) stat.textContent = allFoods().length + '+';
  }

  function setupReveal() {
    if (!('IntersectionObserver' in window)) {
      $$('.reveal').forEach(function (node) { node.classList.add('in'); });
      return;
    }
    if (!state.revealObserver) {
      state.revealObserver = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('in');
            state.revealObserver.unobserve(entry.target);
          }
        });
      }, { threshold: 0.12 });
    }
    $$('.reveal:not(.in)').forEach(function (node) { state.revealObserver.observe(node); });
  }

  function renderLandingEstimate(estimate) {
    var node = $('#landing-estimate-result');
    if (!node) return;
    if (!estimate) {
      node.innerHTML = '<div class="estimate-placeholder"><i class="fa-solid fa-wand-magic-sparkles"></i><span>Здесь появится результат</span></div>';
      return;
    }
    node.innerHTML = '<div class="estimate-value">' +
      '<div class="estimate-cat">' + esc(estimate.category) + '</div>' +
      '<h3>' + esc(estimate.name) + '</h3>' +
      '<div class="estimate-kcal">' + fmt(estimate.kcal) + ' <small>ккал / 100 г</small></div>' +
      '<div class="estimate-macros"><span>Б ' + fmt(estimate.protein, 1) + ' г</span><span>Ж ' + fmt(estimate.fat, 1) + ' г</span><span>У ' + fmt(estimate.carbs, 1) + ' г</span></div>' +
      '<p class="estimate-note">' + esc(estimate.note) + '</p>' +
      '<button class="btn btn-primary" type="button" data-goto="register" style="margin-top:16px">Завести дневник</button>' +
      '</div>';
    bindGoto(node);
  }

  function renderFoodEstimate(estimate) {
    var node = $('#estimator-result');
    if (!node) return;
    if (!estimate) { node.innerHTML = ''; return; }
    node.innerHTML = '<h4>' + esc(estimate.name) + '</h4>' +
      '<div class="est-kcal">' + fmt(estimate.kcal) + ' ккал <span class="muted" style="font-size:12px">/ 100 г</span></div>' +
      '<div class="est-macros"><span>Б ' + fmt(estimate.protein, 1) + '</span><span>Ж ' + fmt(estimate.fat, 1) + '</span><span>У ' + fmt(estimate.carbs, 1) + '</span><span>' + esc(estimate.category) + '</span></div>' +
      '<p class="est-note">' + esc(estimate.note) + '</p>' +
      '<button class="btn btn-outline btn-sm" type="button" data-est-add>Добавить в дневник</button>';
    var add = node.querySelector('[data-est-add]');
    if (add) add.addEventListener('click', function () { openFoodModal('meal_1', estimate); });
  }

  /* ------------------------------ Сайдбар ------------------------------ */

  function openSidebar() {
    var sidebar = $('#sidebar');
    if (!sidebar) return;
    sidebar.classList.add('open');
    if (!$('.sidebar-backdrop')) {
      var backdrop = document.createElement('div');
      backdrop.className = 'sidebar-backdrop';
      backdrop.addEventListener('click', closeSidebar);
      document.body.appendChild(backdrop);
    }
  }

  function closeSidebar() {
    var sidebar = $('#sidebar');
    if (sidebar) sidebar.classList.remove('open');
    var backdrop = $('.sidebar-backdrop');
    if (backdrop) backdrop.remove();
  }

  /* ------------------------------ PWA ------------------------------ */

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }

  function isIOS() {
    return /iphone|ipad|ipod/i.test(window.navigator.userAgent) ||
      (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  }

  function showInstallButtons() {
    if (isStandalone()) return;
    $$('[data-install]').forEach(function (button) { button.classList.remove('hidden'); });
  }

  function hideInstallButtons() {
    $$('[data-install]').forEach(function (button) { button.classList.add('hidden'); });
  }

  function setupInstall() {
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      state.installPrompt = event;
      showInstallButtons();
    });
    window.addEventListener('appinstalled', function () {
      state.installPrompt = null;
      hideInstallButtons();
      toast('Стройняшка установлена — ищи иконку на домашнем экране', false, 6000);
    });
    if (isStandalone()) hideInstallButtons();
    else if (isIOS()) showInstallButtons();
  }

  function promptInstall() {
    if (state.installPrompt) {
      var prompt = state.installPrompt;
      state.installPrompt = null;
      prompt.prompt();
      prompt.userChoice.then(function () { hideInstallButtons(); });
      return;
    }
    if (isIOS()) {
      toast('На iPhone: кнопка «Поделиться» → «На экран Домой»', false, 7000);
      return;
    }
    toast('Откройте меню браузера и выберите «Установить приложение»', false, 6000);
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (window.location.protocol === 'file:') return;
    navigator.serviceWorker.register('sw.js').catch(function () { /* офлайн-режим недоступен */ });
  }

  /* ------------------------------ События ------------------------------ */

  function bindGoto(root) {
    $$('[data-goto]', root || document).forEach(function (node) {
      if (node.dataset.gotoBound) return;
      node.dataset.gotoBound = '1';
      node.addEventListener('click', function (event) {
        event.preventDefault();
        go(node.dataset.goto);
      });
    });
  }

  function bindStaticEvents() {
    bindGoto(document);

    $$('[data-theme-toggle]').forEach(function (button) {
      button.addEventListener('click', toggleTheme);
    });

    $$('[data-install]').forEach(function (button) {
      button.addEventListener('click', promptInstall);
    });

    var menuToggle = $('[data-menu-toggle]');
    if (menuToggle) {
      menuToggle.addEventListener('click', function () {
        var nav = $('.site-nav');
        if (nav) nav.classList.toggle('hidden');
      });
    }

    var sidebarToggle = $('[data-sidebar-toggle]');
    if (sidebarToggle) sidebarToggle.addEventListener('click', openSidebar);

    $$('[data-app-view]').forEach(function (button) {
      button.addEventListener('click', function () {
        go(button.dataset.appView);
      });
    });

    $$('[data-chip-group] .chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var group = chip.closest('[data-chip-group]').dataset.chipGroup;
        setChip(group, chip.dataset.value);
        if (group === 'onb-sex' || group === 'onb-goal') updateOnboardingSummary();
      });
    });

    $$('.stepper-btn').forEach(function (button) {
      button.addEventListener('click', function () {
        var input = $('#onb-meals');
        var next = Number(input.value) + Number(button.dataset.step);
        input.value = Math.min(8, Math.max(2, next));
        updateOnboardingSummary();
      });
    });

    var onboardingForm = $('#onboarding-form');
    if (onboardingForm) {
      onboardingForm.addEventListener('input', updateOnboardingSummary);
      onboardingForm.addEventListener('submit', submitOnboarding);
    }

    var loginForm = $('#login-form');
    if (loginForm) loginForm.addEventListener('submit', submitLogin);

    var registerForm = $('#register-form');
    if (registerForm) registerForm.addEventListener('submit', submitRegister);

    var forgot = $('#forgot-password');
    if (forgot) {
      forgot.addEventListener('click', async function () {
        var email = $('#login-email').value.trim();
        if (!email) { setMessage('#login-message', 'Сначала введите email.'); return; }
        if (!state.sb) { setMessage('#login-message', 'Supabase не настроен.'); return; }
        var result = await state.sb.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + window.location.pathname });
        setMessage('#login-message', result.error ? errText(result.error) : 'Ссылка для сброса пароля отправлена на ' + email, !result.error);
      });
    }

    var resend = $('#resend-confirmation');
    if (resend) {
      resend.addEventListener('click', async function () {
        var email = ($('#login-email').value || $('#register-email').value || '').trim();
        if (!email) { setMessage('#login-message', 'Введите email.'); return; }
        if (!state.sb) return;
        var result = await state.sb.auth.resend({ type: 'signup', email: email });
        setMessage('#login-message', result.error ? errText(result.error) : 'Письмо подтверждения отправлено повторно.', !result.error);
      });
    }

    $$('#sign-out, #sign-out-2').forEach(function (button) {
      button.addEventListener('click', async function () {
        if (!state.sb) return;
        await state.sb.auth.signOut();
        state.user = null;
        state.profile = null;
        state.entries = [];
        state.monthEntries = [];
        updateUserChip();
        go('landing');
        toast('Вы вышли из аккаунта');
      });
    });

    var calendarPrev = $('#calendar-prev');
    if (calendarPrev) {
      calendarPrev.addEventListener('click', function () {
        var date = parseDate(state.selectedDate);
        selectDate(isoDate(new Date(date.getFullYear(), date.getMonth() - 1, 1)));
      });
    }
    var calendarNext = $('#calendar-next');
    if (calendarNext) {
      calendarNext.addEventListener('click', function () {
        var date = parseDate(state.selectedDate);
        selectDate(isoDate(new Date(date.getFullYear(), date.getMonth() + 1, 1)));
      });
    }
    var calendarToday = $('#calendar-today');
    if (calendarToday) calendarToday.addEventListener('click', function () { selectDate(todayISO()); });

    var calendarGrid = $('#calendar-grid');
    if (calendarGrid) {
      calendarGrid.addEventListener('click', function (event) {
        var cell = event.target.closest('[data-date]');
        if (cell) selectDate(cell.dataset.date);
      });
    }

    var meals = $('#meals-container');
    if (meals) {
      meals.addEventListener('click', function (event) {
        var add = event.target.closest('[data-meal]');
        if (add) { openFoodModal(add.dataset.meal); return; }
        var remove = event.target.closest('[data-id]');
        if (remove) {
          state.sb.from('diary_entries').delete().eq('id', remove.dataset.id).eq('user_id', state.user.id)
            .then(function (result) {
              if (result.error) { toast('Не удалось удалить запись: ' + errText(result.error), true); return; }
              loadMonth(); loadDay(); loadWeek();
              toast('Запись удалена');
            });
        }
      });
    }

    var quickAdd = $('#quick-add');
    if (quickAdd) quickAdd.addEventListener('click', function () { openFoodModal('meal_1'); });

    var copyPrevious = $('#copy-previous');
    if (copyPrevious) {
      copyPrevious.addEventListener('click', async function () {
        if (!state.user) return;
        var previous = addDays(state.selectedDate, -1);
        var result = await state.sb.from('diary_entries').select('*')
          .eq('user_id', state.user.id).eq('entry_date', previous);
        if (result.error || !result.data || !result.data.length) { toast('На предыдущий день записей нет', true); return; }
        var rows = result.data.map(function (entry) {
          return {
            user_id: state.user.id,
            entry_date: state.selectedDate,
            meal_slot: entry.meal_slot,
            food_id: entry.food_id,
            food_name: entry.food_name,
            grams: entry.grams,
            kcal: entry.kcal,
            protein: entry.protein,
            fat: entry.fat,
            carbs: entry.carbs
          };
        });
        var inserted = await state.sb.from('diary_entries').insert(rows);
        if (inserted.error) { toast('Не удалось скопировать: ' + errText(inserted.error), true); return; }
        await Promise.all([loadDay(), loadMonth(), loadWeek()]);
        toast('Записи предыдущего дня скопированы');
      });
    }

    var clearDay = $('#clear-day');
    if (clearDay) {
      clearDay.addEventListener('click', async function () {
        if (!state.user || !state.entries.length) return;
        if (!window.confirm('Удалить все записи за выбранный день?')) return;
        var result = await state.sb.from('diary_entries').delete()
          .eq('user_id', state.user.id).eq('entry_date', state.selectedDate);
        if (result.error) { toast('Не удалось очистить день: ' + errText(result.error), true); return; }
        await Promise.all([loadDay(), loadMonth(), loadWeek()]);
        toast('День очищен');
      });
    }

    var foodSearch = $('#food-search');
    if (foodSearch) {
      foodSearch.addEventListener('input', function () {
        state.foodQuery = foodSearch.value;
        state.foodLimit = 60;
        renderFoods();
      });
    }

    var foodCategories = $('#food-categories');
    if (foodCategories) {
      foodCategories.addEventListener('click', function (event) {
        var chip = event.target.closest('[data-cat]');
        if (!chip) return;
        state.foodCategory = chip.dataset.cat;
        state.foodLimit = 60;
        renderFoodChips();
        renderFoods();
      });
    }

    var foodsMore = $('#foods-more');
    if (foodsMore) {
      foodsMore.addEventListener('click', function () {
        state.foodLimit += 60;
        renderFoods();
      });
    }

    var foodsGrid = $('#foods-grid');
    if (foodsGrid) {
      foodsGrid.addEventListener('click', function (event) {
        var button = event.target.closest('[data-food-id]');
        if (button) openFoodModal('meal_1', findFood(button.dataset.foodId));
      });
    }

    var customForm = $('#custom-food-form');
    if (customForm) customForm.addEventListener('submit', saveCustomFoodFromPage);

    var estimatorForm = $('#estimator-form');
    if (estimatorForm) {
      estimatorForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var query = $('#estimator-input').value.trim();
        if (!query) return;
        state.lastEstimate = window.FoodBase.estimate(query);
        renderFoodEstimate(state.lastEstimate);
      });
    }

    var landingEstimateForm = $('#landing-estimate-form');
    if (landingEstimateForm) {
      landingEstimateForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var query = $('#landing-estimate-input').value.trim();
        if (!query) return;
        renderLandingEstimate(window.FoodBase.estimate(query));
      });
    }

    var landingCategories = $('#landing-categories');
    if (landingCategories) {
      landingCategories.addEventListener('click', function (event) {
        var card = event.target.closest('[data-category]');
        if (!card) return;
        if (state.user) {
          state.foodCategory = card.dataset.category;
          go('foods');
        } else {
          go('register');
        }
      });
    }

    var settingsForm = $('#settings-form');
    if (settingsForm) settingsForm.addEventListener('submit', saveSettings);

    var manual = $('#set-manual');
    if (manual) {
      manual.addEventListener('change', function () {
        $('#manual-targets').classList.toggle('hidden', !manual.checked);
      });
    }

    var exportButton = $('#export-csv');
    if (exportButton) exportButton.addEventListener('click', exportCsv);

    var passwordForm = $('#password-form');
    if (passwordForm) {
      passwordForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        var password = $('#pwd-new').value;
        if (password !== $('#pwd-confirm').value) { toast('Пароли не совпадают', true); return; }
        if (password.length < 6) { toast('Пароль слишком короткий', true); return; }
        var result = await state.sb.auth.updateUser({ password: password });
        if (result.error) { toast('Не удалось обновить пароль: ' + errText(result.error), true); return; }
        passwordForm.reset();
        toast('Пароль обновлён');
      });
    }

    var modal = $('#modal');
    if (modal) {
      modal.addEventListener('click', function (event) {
        if (event.target.closest('[data-modal-close]')) closeModal();
        var tab = event.target.closest('[data-modal-tab]');
        if (tab && state.modal) {
          state.modal.tab = tab.dataset.modalTab;
          renderModal();
        }
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.modal) closeModal();
    });

    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
        if (state.theme === 'system') applyTheme('system');
      });
    }
  }

  async function submitLogin(event) {
    event.preventDefault();
    if (!state.sb) { setMessage('#login-message', 'Supabase не настроен.'); return; }
    var button = $('#login-submit');
    setBusy(button, true, 'Входим…');
    var result = await state.sb.auth.signInWithPassword({
      email: $('#login-email').value.trim(),
      password: $('#login-password').value
    });
    setBusy(button, false);
    if (result.error) {
      if (result.error.code === 'email_not_confirmed' || /email not confirmed/i.test(result.error.message || '')) {
        setMessage('#login-message', 'Почта ещё не подтверждена. Откройте ссылку из письма или отправьте его повторно.');
        $('#resend-confirmation').classList.remove('hidden');
      } else {
        setMessage('#login-message', errText(result.error));
      }
      return;
    }
    setMessage('#login-message', '');
    $('#resend-confirmation').classList.add('hidden');
    if (result.data && result.data.user) {
      await syncAuth(result.data.user);
      if (state.page === 'login') go('diary', { replace: true });
    }
  }

  async function submitRegister(event) {
    event.preventDefault();
    var password = $('#register-password').value;
    if (password !== $('#register-confirm').value) { setMessage('#register-message', 'Пароли не совпадают.'); return; }
    if (password.length < 6) { setMessage('#register-message', 'Пароль должен содержать минимум 6 символов.'); return; }
    if (!state.sb) { setMessage('#register-message', 'Supabase не настроен.'); return; }
    var button = $('#register-submit');
    setBusy(button, true, 'Создаём…');
    var result = await state.sb.auth.signUp({
      email: $('#register-email').value.trim(),
      password: password,
      options: { data: { display_name: $('#register-name').value.trim() } }
    });
    setBusy(button, false);
    if (result.error) { setMessage('#register-message', errText(result.error)); return; }
    if (result.data && result.data.session) {
      setMessage('#register-message', '');
      await syncAuth(result.data.session.user);
      if (state.page === 'register') go('diary', { replace: true });
    } else {
      setMessage('#register-message', 'Аккаунт создан. Подтвердите почту по ссылке из письма, затем войдите.', false);
      $('#login-email').value = $('#register-email').value;
      setTimeout(function () { go('login'); }, 1400);
    }
  }

  async function submitOnboarding(event) {
    event.preventDefault();
    if (!state.user) return;
    var profile = collectOnboarding();
    if (!profile.age || !profile.weight_kg || !profile.height_cm) { toast('Заполните возраст, вес и рост', true); return; }
    var calculated = window.Nutrition.calculate(profile);
    var payload = Object.assign({}, profile, {
      email: state.user.email || null,
      daily_kcal: calculated.kcal,
      protein_g: calculated.protein,
      fat_g: calculated.fat,
      carbs_g: calculated.carbs,
      use_manual_targets: false,
      onboarding_complete: true,
      theme: state.theme
    });
    var button = $('#onb-save');
    setBusy(button, true, 'Сохраняем…');
    var result = await state.sb.from('profiles').update(payload).eq('id', state.user.id).select().single();
    if (result.error || !result.data) {
      result = await state.sb.from('profiles').upsert(Object.assign({ id: state.user.id }, payload)).select().single();
    }
    setBusy(button, false);
    if (result.error) { toast('Не удалось сохранить анкету: ' + errText(result.error), true); return; }
    state.profile = result.data;
    updateUserChip();
    await Promise.all([loadMonth(), loadDay(), loadWeek()]);
    go('diary');
    toast('Готово! Твоя норма: ' + fmt(calculated.kcal) + ' ккал');
  }
})();

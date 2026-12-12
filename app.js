/**
 * 钢材数量表 - 云端实时同步版 (v9)
 * 后端：Supabase PostgreSQL + RLS 口令保护（不含明文密码）
 * 特性：多台手机实时同步、本地离线缓存兜底、中文品名一键筛选、纯数字搜规格、免心算加减、一键撤销
 */
(() => {
  'use strict';

  const SUPABASE_URL = 'https://slynjahbxojivdjjutds.supabase.co';
  const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNseW5qYWhieG9qaXZkamp1dGRzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwMjgzNDIsImV4cCI6MjExMjYwNDM0Mn0.UkPmhMS5-VT9ruN_fQakVxfxRB7OveevWraILznpuiI';

  const STORAGE_KEY_ITEMS = 'steel_stock_pwa_items_v1';
  const STORAGE_KEY_PIN = 'steel_stock_warehouse_pin_v1';

  const state = {
    pin: '',
    items: [],
    search: '',
    selectedName: '全部',
    numKeyboardMode: false,
    editingQtyId: null,
    qtyMode: 'sub', // sub | add | set
    editingPriceId: null,
    editingWeightId: null,
    lastUndo: null,
    syncTimer: null,
    isPulling: false
  };

  const $ = (id) => document.getElementById(id);

  function uid() {
    return 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  function fmtNum(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0';
    return Number(num.toFixed(2)).toString();
  }

  function fmtMoney(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0';
    return num.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }

  function lenClass(str) {
    const len = String(str).length;
    if (len >= 7) return 'len-lg';
    if (len >= 5) return 'len-md';
    return '';
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** 更新顶部云端状态灯 */
  function setSyncStatus(status, text) {
    const badge = $('syncBadge');
    const txt = $('syncText');
    badge.className = `sync-badge ${status}`;
    txt.textContent = text;
  }

  /** 带可选「撤销」按钮的轻提示 */
  let toastTimer = null;
  function toast(msg, undoInfo = null) {
    const el = $('toast');
    const msgEl = $('toastMsg');
    const undoBtn = $('btnToastUndo');
    msgEl.textContent = msg;
    state.lastUndo = undoInfo;
    undoBtn.style.display = undoInfo ? 'inline-block' : 'none';
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
      state.lastUndo = null;
    }, undoInfo ? 4500 : 2000);
  }

  /** 钢材常见首字与多音字拼音首字母精准表 */
  const FIRST_LETTER_MAP = {
    '槽': 'C', '彩': 'C', '长': 'C', '车': 'C', '船': 'C', '纯': 'C', '磁': 'C',
    '镀': 'D', '带': 'D', '低': 'D', '电': 'D', '吊': 'D', '顶': 'D', '锻': 'D', '大': 'D', '单': 'D',
    '方': 'F', '法': 'F', '防': 'F', '封': 'F', '覆': 'F',
    '工': 'G', '钢': 'G', '高': 'G', '轨': 'G', '管': 'G', '光': 'G', '国': 'G', '硅': 'G', '铬': 'G', '滚': 'G', '挂': 'G',
    '焊': 'H', '黑': 'H', '花': 'H', '合': 'H', '厚': 'H', '红': 'H', '黄': 'H', '护': 'H', '滑': 'H', '环': 'H',
    '角': 'J', '矩': 'J', '卷': 'J', '精': 'J', '加': 'J', '脚': 'J', '筋': 'J', '建': 'J', '结': 'J', '金': 'J',
    '开': 'K', '卡': 'K', '空': 'K', '抗': 'K', '扣': 'K',
    '螺': 'L', '冷': 'L', '铝': 'L', '六': 'L', '拉': 'L', '龙': 'L', '菱': 'L', '楼': 'L', '连': 'L', '绿': 'L',
    '锰': 'M', '镁': 'M', '模': 'M', '铆': 'M', '门': 'M', '磨': 'M', '马': 'M',
    '耐': 'N', '镍': 'N', '内': 'N', '扭': 'N',
    '盘': 'P', '平': 'P', '普': 'P', '喷': 'P', '坡': 'P', '排': 'P', '配': 'P',
    '轻': 'Q', '球': 'Q', '桥': 'Q', '切': 'Q', '强': 'Q', '铅': 'Q', '漆': 'Q',
    '热': 'R', '软': 'R', '熔': 'R',
    '三': 'S', '丝': 'S', '双': 'S', '四': 'S', '水': 'S', '酸': 'S', '塑': 'S', '竖': 'S', '伸': 'S',
    '铁': 'T', '铜': 'T', '碳': 'T', '弹': 'T', '条': 'T', '钛': 'T', '调': 'T', '套': 'T', '通': 'T', '梯': 'T', '涂': 'T',
    '无': 'W', '弯': 'W', '网': 'W', '瓦': 'W', '外': 'W', '微': 'W', '围': 'W', '五': 'W',
    '线': 'X', '型': 'X', '锌': 'X', '锡': 'X', '斜': 'X', '新': 'X', '小': 'X', '细': 'X', '箱': 'X',
    '圆': 'Y', '异': 'Y', '压': 'Y', '延': 'Y', '阳': 'Y', '硬': 'Y', '预': 'Y', '优': 'Y', '油': 'Y',
    '中': 'Z', '重': 'Z', '直': 'Z', '桩': 'Z', '轴': 'Z', '轧': 'Z', '铸': 'Z', '装': 'Z', '支': 'Z', '柱': 'Z', '折': 'Z', '紫': 'Z', '自': 'Z',
    '不': 'B', '扁': 'B', '板': 'B', '薄': 'B', '白': 'B', '棒': 'B', '包': 'B', '标': 'B', '保': 'B', '半': 'B', '边': 'B', '波': 'B',
    '艾': 'A', '安': 'A', '奥': 'A', '凹': 'A',
    '二': 'E', '耳': 'E'
  };

  const PINYIN_BOUNDARIES = [
    ['A', '阿'], ['B', '芭'], ['C', '擦'], ['D', '搭'], ['E', '蛾'],
    ['F', '发'], ['G', '噶'], ['H', '哈'], ['J', '击'], ['K', '喀'],
    ['L', '垃'], ['M', '妈'], ['N', '拿'], ['O', '哦'], ['P', '啪'],
    ['Q', '期'], ['R', '然'], ['S', '撒'], ['T', '塌'], ['W', '挖'],
    ['X', '昔'], ['Y', '压'], ['Z', '匝']
  ];

  const zhPinyinCollator =
    typeof Intl !== 'undefined' && Intl.Collator
      ? new Intl.Collator('zh-CN-u-co-pinyin', { sensitivity: 'base', numeric: true })
      : null;

  function zhCompare(a, b) {
    if (zhPinyinCollator) return zhPinyinCollator.compare(a, b);
    return String(a).localeCompare(String(b), 'zh-CN', { numeric: true });
  }

  function getFirstPinyinLetter(name) {
    const ch = String(name || '').trim().charAt(0);
    if (!ch) return '~';
    if (/[a-zA-Z]/.test(ch)) return ch.toUpperCase();
    if (FIRST_LETTER_MAP[ch]) return FIRST_LETTER_MAP[ch];
    if (/[\u4e00-\u9fff]/.test(ch)) {
      let letter = 'Z';
      for (let i = PINYIN_BOUNDARIES.length - 1; i >= 0; i--) {
        if (zhCompare(ch, PINYIN_BOUNDARIES[i][1]) >= 0) {
          letter = PINYIN_BOUNDARIES[i][0];
          break;
        }
      }
      return letter;
    }
    return '~';
  }

  function sortItemsByPinyin(list) {
    return [...list].sort((a, b) => {
      const la = getFirstPinyinLetter(a.name);
      const lb = getFirstPinyinLetter(b.name);
      if (la !== lb) return la < lb ? -1 : 1;
      const nameDiff = zhCompare(a.name || '', b.name || '');
      if (nameDiff !== 0) return nameDiff;
      return zhCompare(a.spec || '', b.spec || '');
    });
  }

  /* ==================== Supabase REST 云端通信层 ==================== */
  function sbHeaders(extra = {}) {
    return {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      'Content-Type': 'application/json',
      'x-warehouse-pin': state.pin || '',
      ...extra
    };
  }

  async function sbFetch(path, options = {}) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      ...options,
      headers: sbHeaders(options.headers || {})
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${errText}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async function verifyPinRemote(pin) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/verify_warehouse_pin`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ input_pin: pin })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ok = await res.json();
    return ok === true;
  }

  function saveLocalCache() {
    try {
      localStorage.setItem(STORAGE_KEY_ITEMS, JSON.stringify(state.items));
    } catch {}
  }

  function loadLocalCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_ITEMS);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        state.items = arr.map((i) => ({
          id: String(i.id || uid()),
          name: String(i.name || '').trim(),
          spec: String(i.spec || '').trim(),
          weight: Number(i.weight) || 0,
          price: Number(i.price) || 0,
          qty: Number(i.qty) || 0
        }));
      }
    } catch {}
  }

  /** 从云端拉取最新库存 */
  async function pullFromCloud(silent = false) {
    if (!state.pin || state.isPulling) return;
    state.isPulling = true;
    if (!silent) setSyncStatus('syncing', '同步中');
    try {
      const rows = await sbFetch('steel_items?select=id,name,spec,weight,price,qty&order=name.asc', {
        method: 'GET',
        cache: 'no-store'
      });
      if (Array.isArray(rows)) {
        state.items = rows.map((r) => ({
          id: String(r.id),
          name: String(r.name || '').trim(),
          spec: String(r.spec || '').trim(),
          weight: Number(r.weight) || 0,
          price: Number(r.price) || 0,
          qty: Number(r.qty) || 0
        }));
        saveLocalCache();
        render();
        setSyncStatus('ok', '已同步');
      }
    } catch (err) {
      console.error('拉取云端失败:', err);
      setSyncStatus('err', '离线');
      if (!silent) toast('网络不佳，当前显示本地缓存');
    } finally {
      state.isPulling = false;
    }
  }

  /** 单条写入云端（新增或全字段更新） */
  async function cloudUpsertItem(item) {
    setSyncStatus('syncing', '保存中');
    try {
      await sbFetch('steel_items', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          id: item.id,
          name: item.name,
          spec: item.spec,
          weight: Number(item.weight) || 0,
          price: Number(item.price) || 0,
          qty: Number(item.qty) || 0,
          updated_at: new Date().toISOString()
        })
      });
      setSyncStatus('ok', '已同步');
      return true;
    } catch (err) {
      console.error('云端保存失败:', err);
      setSyncStatus('err', '未同步');
      toast('云端保存失败，请检查网络后重试');
      return false;
    }
  }

  /** 单条局部更新（只改单个字段，避免多手机同时改不同字段冲突） */
  async function cloudPatchItem(id, patch) {
    setSyncStatus('syncing', '保存中');
    try {
      await sbFetch(`steel_items?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() })
      });
      setSyncStatus('ok', '已同步');
      return true;
    } catch (err) {
      console.error('云端更新失败:', err);
      setSyncStatus('err', '未同步');
      toast('云端同步失败，请检查网络');
      return false;
    }
  }

  /** 单条删除 */
  async function cloudDeleteItem(id) {
    setSyncStatus('syncing', '删除中');
    try {
      await sbFetch(`steel_items?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' }
      });
      setSyncStatus('ok', '已同步');
      return true;
    } catch (err) {
      console.error('云端删除失败:', err);
      setSyncStatus('err', '未同步');
      toast('云端删除失败，请检查网络');
      return false;
    }
  }

  /** 批量替换云端数据（用于 JSON 备份恢复或清空） */
  async function cloudReplaceAll(items) {
    setSyncStatus('syncing', '上传中');
    try {
      await sbFetch('steel_items?id=neq.__keep_none__', {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' }
      });
      if (items.length > 0) {
        const now = new Date().toISOString();
        const payload = items.map((i) => ({
          id: i.id,
          name: i.name,
          spec: i.spec,
          weight: Number(i.weight) || 0,
          price: Number(i.price) || 0,
          qty: Number(i.qty) || 0,
          updated_at: now
        }));
        await sbFetch('steel_items', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(payload)
        });
      }
      setSyncStatus('ok', '已同步');
      return true;
    } catch (err) {
      console.error('批量同步云端失败:', err);
      setSyncStatus('err', '未同步');
      toast('云端批量同步失败，请检查网络');
      return false;
    }
  }

  function hasAnyModalOpen() {
    return Boolean(document.querySelector('.modal-mask.open'));
  }

  function startAutoSync() {
    clearInterval(state.syncTimer);
    state.syncTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && !hasAnyModalOpen()) {
        pullFromCloud(true);
      }
    }, 20000);
  }

  /* ==================== 口令门禁逻辑 ==================== */
  function showPinGate(errMsg = '') {
    $('pinError').textContent = errMsg;
    $('pinInput').value = '';
    $('pinGate').classList.add('open');
    $('pinGate').setAttribute('aria-hidden', 'false');
    setTimeout(() => $('pinInput').focus(), 100);
  }

  function hidePinGate() {
    $('pinGate').classList.remove('open');
    $('pinGate').setAttribute('aria-hidden', 'true');
  }

  async function unlockWithPin(pin, silent = false) {
    const cleanPin = String(pin || '').trim();
    if (!cleanPin) return false;
    const btn = $('btnPinSubmit');
    if (!silent) {
      btn.disabled = true;
      btn.textContent = '验证中...';
      $('pinError').textContent = '';
    }
    try {
      const ok = await verifyPinRemote(cleanPin);
      if (ok) {
        state.pin = cleanPin;
        localStorage.setItem(STORAGE_KEY_PIN, cleanPin);
        hidePinGate();
        loadLocalCache();
        render();
        await pullFromCloud(false);
        startAutoSync();
        return true;
      }
      localStorage.removeItem(STORAGE_KEY_PIN);
      showPinGate('口令不对，请重新输入');
      return false;
    } catch {
      // 如果断网但本地曾验证过口令，允许离线浏览本地缓存
      if (silent && localStorage.getItem(STORAGE_KEY_PIN) === cleanPin) {
        state.pin = cleanPin;
        hidePinGate();
        loadLocalCache();
        render();
        setSyncStatus('err', '离线');
        toast('当前离线，显示上次缓存数据');
        startAutoSync();
        return true;
      }
      showPinGate('网络异常，请检查网络后重试');
      return false;
    } finally {
      if (!silent) {
        btn.disabled = false;
        btn.textContent = '进入云端库存';
      }
    }
  }

  /* ==================== 页面渲染与交互 ==================== */
  function runUndo() {
    const u = state.lastUndo;
    if (!u) return;
    const item = state.items.find((i) => i.id === u.id);
    if (item) {
      item[u.field] = u.oldVal;
      saveLocalCache();
      render();
      cloudPatchItem(item.id, { [u.field]: u.oldVal });
    }
    state.lastUndo = null;
    toast(`已撤销：${u.label} 恢复为 ${fmtNum(u.oldVal)}`);
  }

  function renderNameChips() {
    const wrap = $('nameChips');
    const uniqueNames = Array.from(new Set(sortItemsByPinyin(state.items).map((i) => i.name).filter(Boolean)));
    if (state.selectedName !== '全部' && !uniqueNames.includes(state.selectedName)) {
      state.selectedName = '全部';
    }
    const chips = ['全部', ...uniqueNames];
    wrap.innerHTML = chips
      .map(
        (name) =>
          `<button type="button" class="name-chip ${state.selectedName === name ? 'active' : ''}" data-name="${esc(name)}">${esc(name)}</button>`
      )
      .join('');
  }

  function getFiltered() {
    const kw = state.search.trim().toLowerCase();
    const matched = state.items.filter((i) => {
      if (state.selectedName !== '全部' && i.name !== state.selectedName) return false;
      if (!kw) return true;
      return i.name.toLowerCase().includes(kw) || i.spec.toLowerCase().includes(kw);
    });
    return sortItemsByPinyin(matched);
  }

  function render() {
    renderNameChips();
    const list = getFiltered();
    const tbody = $('tableBody');
    const empty = $('emptyTip');

    let sumWeight = 0;
    let sumQty = 0;
    let sumAmount = 0;
    for (const item of list) {
      const w = Number(item.weight) || 0;
      const p = Number(item.price) || 0;
      const q = Number(item.qty) || 0;
      sumWeight += w;
      sumQty += q;
      sumAmount += q * p;
    }

    $('totalRows').textContent = String(list.length);
    $('totalWeight').textContent = fmtNum(sumWeight);
    $('totalQty').textContent = fmtNum(sumQty);
    $('totalAmount').textContent = `¥${fmtMoney(sumAmount)}`;

    if (list.length === 0) {
      tbody.innerHTML = '';
      empty.style.display = 'block';
      return;
    }

    empty.style.display = 'none';
    tbody.innerHTML = list
      .map((item) => {
        const weightStr = fmtNum(item.weight);
        const priceStr = fmtNum(item.price);
        const qtyStr = fmtNum(item.qty);
        return `
          <tr data-id="${esc(item.id)}">
            <td class="cell-info" data-act="edit" data-id="${esc(item.id)}">
              <div class="info-name">${esc(item.name)}</div>
              <div class="info-spec">${esc(item.spec)}</div>
            </td>
            <td class="cell-num-td">
              <button type="button" class="num-pill weight-pill ${lenClass(weightStr)}" data-act="weight" data-id="${esc(item.id)}">${weightStr}</button>
            </td>
            <td class="cell-num-td">
              <button type="button" class="num-pill price-pill ${lenClass(priceStr)}" data-act="price" data-id="${esc(item.id)}">${priceStr}</button>
            </td>
            <td class="cell-num-td">
              <button type="button" class="num-pill qty-pill ${item.qty <= 0 ? 'is-zero' : ''} ${lenClass(qtyStr)}" data-act="qty" data-id="${esc(item.id)}">${qtyStr}</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function openModal(id) {
    const el = $(id);
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
  }

  function closeModal(id) {
    const el = $(id);
    el.classList.remove('open');
    el.setAttribute('aria-hidden', 'true');
  }

  function updateQtyModalUI() {
    const item = state.items.find((i) => i.id === state.editingQtyId);
    if (!item) return;

    document.querySelectorAll('#qtyModeBar .mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.qtyMode);
    });

    const input = $('qtyInput');
    const opEl = $('qtyOpText');
    const submitBtn = $('qtySubmitBtn');
    const quickGrid = $('qtyQuickGrid');
    submitBtn.className = `btn-save mode-${state.qtyMode}`;

    if (state.qtyMode === 'sub') {
      input.placeholder = '输入减掉的数量（拉走多少）';
      opEl.textContent = '−';
      opEl.className = 'pv-op';
      submitBtn.textContent = '确认减货';
      quickGrid.style.display = 'grid';
    } else if (state.qtyMode === 'add') {
      input.placeholder = '输入增加的数量（进货多少）';
      opEl.textContent = '+';
      opEl.className = 'pv-op op-add';
      submitBtn.textContent = '确认加货';
      quickGrid.style.display = 'grid';
    } else {
      input.placeholder = '直接输入最终总数量';
      opEl.textContent = '→';
      opEl.className = 'pv-op op-set';
      submitBtn.textContent = '确认改成此数';
      quickGrid.style.display = 'none';
    }
    updateQtyPreview();
  }

  function updateQtyPreview() {
    const item = state.items.find((i) => i.id === state.editingQtyId);
    if (!item) return;

    const cur = Number(item.qty) || 0;
    const raw = parseFloat($('qtyInput').value);
    const val = Number.isFinite(raw) && raw >= 0 ? raw : 0;

    $('qtyCurrentText').textContent = fmtNum(cur);
    const deltaEl = $('qtyDeltaText');
    const resEl = $('qtyResultText');

    let next = cur;
    let isWarn = false;
    if (state.qtyMode === 'sub') {
      deltaEl.textContent = fmtNum(val);
      if (val > cur) isWarn = true;
      next = Math.max(0, cur - val);
    } else if (state.qtyMode === 'add') {
      deltaEl.textContent = fmtNum(val);
      next = cur + val;
    } else {
      deltaEl.textContent = '改为';
      next = Number.isFinite(raw) && raw >= 0 ? raw : cur;
    }

    resEl.textContent = isWarn ? '0 (不足归零)' : fmtNum(next);
    resEl.classList.toggle('is-warn', isWarn);
  }

  function openQtyModal(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    state.editingQtyId = id;
    $('qtyModalTitle').textContent = `${item.name}（${item.spec}）`;
    $('qtyInput').value = state.qtyMode === 'set' ? fmtNum(item.qty) : '';
    updateQtyModalUI();
    openModal('qtyModal');
    setTimeout(() => {
      $('qtyInput').focus();
      if (state.qtyMode === 'set') $('qtyInput').select();
    }, 80);
  }

  function openPriceModal(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    state.editingPriceId = id;
    $('priceModalTitle').textContent = `改单价：${item.name}（${item.spec}）`;
    $('priceCurrentText').textContent = fmtNum(item.price);
    $('priceInput').value = item.price ? fmtNum(item.price) : '';
    openModal('priceModal');
    setTimeout(() => {
      $('priceInput').focus();
      $('priceInput').select();
    }, 80);
  }

  function openWeightModal(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    state.editingWeightId = id;
    $('weightModalTitle').textContent = `改重量：${item.name}（${item.spec}）`;
    $('weightCurrentText').textContent = fmtNum(item.weight);
    $('weightInput').value = item.weight ? fmtNum(item.weight) : '';
    openModal('weightModal');
    setTimeout(() => {
      $('weightInput').focus();
      $('weightInput').select();
    }, 80);
  }

  function openItemModal(id = null) {
    const item = id ? state.items.find((i) => i.id === id) : null;
    $('itemModalTitle').textContent = item ? '修改钢材记录' : '新增钢材';
    $('editId').value = item ? item.id : '';
    $('fieldName').value = item ? item.name : state.selectedName !== '全部' ? state.selectedName : '';
    $('fieldSpec').value = item ? item.spec : '';
    $('fieldWeight').value = item && item.weight ? fmtNum(item.weight) : '';
    $('fieldPrice').value = item && item.price ? fmtNum(item.price) : '';
    $('fieldQty').value = item ? fmtNum(item.qty) : '';
    $('btnDelete').style.display = item ? 'inline-block' : 'none';
    openModal('itemModal');
    setTimeout(() => (item || state.selectedName === '全部' ? $('fieldName') : $('fieldSpec')).focus(), 80);
  }

  /** 导出与备份 */
  function downloadFile(filename, content, type) {
    // 安卓 APK 内原生保存到手机“下载”文件夹
    if (window.AndroidBridge && typeof window.AndroidBridge.saveTextFile === 'function') {
      try {
        const saved = window.AndroidBridge.saveTextFile(filename, content, type);
        if (saved) return;
      } catch {}
    }
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCsv() {
    if (state.items.length === 0) return toast('当前没有数据');
    const escCsv = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const sorted = sortItemsByPinyin(state.items);
    const rows = [
      ['品名', '规格', '重量', '单价(元)', '数量', '小计(元)'],
      ...sorted.map((i) => [
        i.name,
        i.spec,
        fmtNum(i.weight),
        fmtNum(i.price),
        fmtNum(i.qty),
        fmtNum((Number(i.price) || 0) * (Number(i.qty) || 0))
      ])
    ];
    const csv = '\uFEFF' + rows.map((r) => r.map(escCsv).join(',')).join('\r\n');
    downloadFile(`钢材数量表_${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8;');
    closeModal('moreModal');
    toast('已导出 Excel (CSV)');
  }

  async function copyText() {
    const list = getFiltered();
    if (list.length === 0) return toast('当前没有数据');
    let totalWeight = 0;
    let totalAmount = 0;
    const lines = list.map((i, idx) => {
      const w = Number(i.weight) || 0;
      const p = Number(i.price) || 0;
      const q = Number(i.qty) || 0;
      totalWeight += w;
      totalAmount += p * q;
      const wPart = w > 0 ? ` 重:${fmtNum(w)}` : '';
      const pPart = p > 0 ? ` 价:${fmtNum(p)}元` : '';
      return `${idx + 1}. ${i.name} ${i.spec}${wPart}${pPart} 数:${fmtNum(q)}`;
    });
    const footParts = [];
    if (totalWeight > 0) footParts.push(`总重:${fmtNum(totalWeight)}`);
    if (totalAmount > 0) footParts.push(`总额:¥${fmtMoney(totalAmount)}`);
    const footer = footParts.length ? `\n合计：${footParts.join('  ')}` : '';
    const text = `【钢材数量表】\n${lines.join('\n')}${footer}`;
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.copyText === 'function') {
        window.AndroidBridge.copyText(text);
      } else {
        await navigator.clipboard.writeText(text);
      }
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    closeModal('moreModal');
    toast('已复制，可直接发微信');
  }

  function exportJson() {
    downloadFile(
      `钢材数量备份_${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify({ items: state.items }, null, 2),
      'application/json'
    );
    closeModal('moreModal');
    toast('已下载备份文件');
  }

  function importJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const data = JSON.parse(String(reader.result));
        const arr = Array.isArray(data) ? data : data.items;
        if (!Array.isArray(arr)) throw new Error();
        if (!confirm(`共 ${arr.length} 条记录，确定覆盖云端并恢复吗？`)) return;
        const nextItems = arr.map((i) => ({
          id: i.id || uid(),
          name: String(i.name || '').trim(),
          spec: String(i.spec || '').trim(),
          weight: Number(i.weight) || 0,
          price: Number(i.price) || 0,
          qty: Number(i.qty) || 0
        }));
        state.items = nextItems;
        saveLocalCache();
        render();
        closeModal('moreModal');
        const ok = await cloudReplaceAll(nextItems);
        if (ok) toast(`已恢复 ${nextItems.length} 条并同步云端`);
      } catch {
        toast('备份文件格式不对');
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function bindEvents() {
    // 口令表单提交
    $('pinForm').addEventListener('submit', (e) => {
      e.preventDefault();
      unlockWithPin($('pinInput').value, false);
    });

    // 顶部云端同步灯点击立即刷新
    $('syncBadge').addEventListener('click', async () => {
      await pullFromCloud(false);
      toast('已同步云端最新数据');
    });

    // 切回前台自动同步
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.pin && !hasAnyModalOpen()) {
        pullFromCloud(true);
      }
    });

    // 搜索与纯数字键盘切换
    const searchInput = $('searchInput');
    searchInput.addEventListener('input', (e) => {
      state.search = e.target.value;
      $('btnClearSearch').style.display = state.search ? 'inline-block' : 'none';
      render();
    });
    $('btnClearSearch').addEventListener('click', () => {
      state.search = '';
      searchInput.value = '';
      $('btnClearSearch').style.display = 'none';
      render();
    });
    $('btnNumKeyboard').addEventListener('click', () => {
      state.numKeyboardMode = !state.numKeyboardMode;
      const btn = $('btnNumKeyboard');
      btn.classList.toggle('active', state.numKeyboardMode);
      searchInput.setAttribute('inputmode', state.numKeyboardMode ? 'decimal' : 'text');
      searchInput.placeholder = state.numKeyboardMode
        ? '纯数字搜规格（如 50 / 16 / 10）...'
        : '输数字搜规格（如 50 / 16）或搜品名...';
      searchInput.focus();
    });

    // 中文品名一键筛选
    $('nameChips').addEventListener('click', (e) => {
      const chip = e.target.closest('.name-chip');
      if (!chip) return;
      const target = chip.dataset.name;
      state.selectedName = state.selectedName === target ? '全部' : target;
      render();
    });

    // 表格点击委托
    $('tableBody').addEventListener('click', (e) => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const { act, id } = el.dataset;
      if (act === 'qty') openQtyModal(id);
      else if (act === 'price') openPriceModal(id);
      else if (act === 'weight') openWeightModal(id);
      else if (act === 'edit') openItemModal(id);
    });

    // 顶栏按钮
    $('btnAdd').addEventListener('click', () => openItemModal(null));
    $('btnMore').addEventListener('click', () => openModal('moreModal'));

    // Toast 撤销按钮
    $('btnToastUndo').addEventListener('click', runUndo);

    // 关闭弹窗
    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => closeModal(b.dataset.close));
    });
    document.querySelectorAll('.modal-mask').forEach((m) => {
      m.addEventListener('click', (e) => {
        if (e.target === m) closeModal(m.id);
      });
    });

    // 数量弹窗模式切换
    $('qtyModeBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.mode-btn');
      if (!btn) return;
      state.qtyMode = btn.dataset.mode;
      const item = state.items.find((i) => i.id === state.editingQtyId);
      $('qtyInput').value = state.qtyMode === 'set' && item ? fmtNum(item.qty) : '';
      updateQtyModalUI();
      $('qtyInput').focus();
    });

    $('qtyInput').addEventListener('input', updateQtyPreview);

    $('qtyQuickGrid').addEventListener('click', (e) => {
      const chip = e.target.closest('.q-chip');
      if (!chip) return;
      const v = chip.dataset.val;
      if (v === 'clear') {
        $('qtyInput').value = '';
      } else {
        const cur = parseFloat($('qtyInput').value) || 0;
        $('qtyInput').value = fmtNum(cur + Number(v));
      }
      updateQtyPreview();
    });

    // 数量弹窗提交（同步云端 + 一键撤销）
    $('qtyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('qtyInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效数字');
      const item = state.items.find((i) => i.id === state.editingQtyId);
      if (!item) return;

      const oldQty = Number(item.qty) || 0;
      let nextQty = oldQty;
      let msg = '';

      if (state.qtyMode === 'sub') {
        if (val === 0) return toast('请输入减掉的数量');
        nextQty = Math.max(0, Number((oldQty - val).toFixed(4)));
        msg = `${item.name} −${fmtNum(val)}（剩 ${fmtNum(nextQty)}）`;
      } else if (state.qtyMode === 'add') {
        if (val === 0) return toast('请输入增加的数量');
        nextQty = Number((oldQty + val).toFixed(4));
        msg = `${item.name} +${fmtNum(val)}（现 ${fmtNum(nextQty)}）`;
      } else {
        nextQty = Number(val.toFixed(4));
        msg = `${item.name} 已改为 ${fmtNum(nextQty)}`;
      }

      item.qty = nextQty;
      saveLocalCache();
      render();
      closeModal('qtyModal');
      cloudPatchItem(item.id, { qty: nextQty });
      toast(msg, { id: item.id, field: 'qty', oldVal: oldQty, label: `${item.name}数量` });
    });

    // 改单价提交
    $('priceForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('priceInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效单价');
      const item = state.items.find((i) => i.id === state.editingPriceId);
      if (!item) return;
      const oldPrice = Number(item.price) || 0;
      item.price = Number(val.toFixed(4));
      saveLocalCache();
      render();
      closeModal('priceModal');
      cloudPatchItem(item.id, { price: item.price });
      toast(`单价已改为 ${fmtNum(item.price)}`, { id: item.id, field: 'price', oldVal: oldPrice, label: `${item.name}单价` });
    });

    // 改重量提交
    $('weightForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('weightInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效重量');
      const item = state.items.find((i) => i.id === state.editingWeightId);
      if (!item) return;
      const oldWeight = Number(item.weight) || 0;
      item.weight = Number(val.toFixed(4));
      saveLocalCache();
      render();
      closeModal('weightModal');
      cloudPatchItem(item.id, { weight: item.weight });
      toast(`重量已改为 ${fmtNum(item.weight)}`, { id: item.id, field: 'weight', oldVal: oldWeight, label: `${item.name}重量` });
    });

    // 新增 / 编辑整行提交
    $('itemForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const id = $('editId').value;
      const name = $('fieldName').value.trim();
      const spec = $('fieldSpec').value.trim();
      const weightRaw = $('fieldWeight').value.trim();
      const priceRaw = $('fieldPrice').value.trim();
      const weight = weightRaw === '' ? 0 : parseFloat(weightRaw);
      const price = priceRaw === '' ? 0 : parseFloat(priceRaw);
      const qty = parseFloat($('fieldQty').value);

      if (!name || !spec) return toast('请填写品名和规格');
      if (!Number.isFinite(weight) || weight < 0) return toast('请填写正确重量');
      if (!Number.isFinite(price) || price < 0) return toast('请填写正确单价');
      if (!Number.isFinite(qty) || qty < 0) return toast('请填写正确数量');

      let savedItem = null;
      if (id) {
        const item = state.items.find((i) => i.id === id);
        if (item) {
          item.name = name;
          item.spec = spec;
          item.weight = Number(weight.toFixed(4));
          item.price = Number(price.toFixed(4));
          item.qty = Number(qty.toFixed(4));
          savedItem = item;
        }
        toast('已修改并同步云端');
      } else {
        savedItem = {
          id: uid(),
          name,
          spec,
          weight: Number(weight.toFixed(4)),
          price: Number(price.toFixed(4)),
          qty: Number(qty.toFixed(4))
        };
        state.items.unshift(savedItem);
        toast('已新增并同步云端');
      }

      saveLocalCache();
      render();
      closeModal('itemModal');
      if (savedItem) cloudUpsertItem(savedItem);
    });

    $('btnDelete').addEventListener('click', () => {
      const id = $('editId').value;
      const item = state.items.find((i) => i.id === id);
      if (!item) return;
      if (!confirm(`确定从云端删除「${item.name} ${item.spec}」吗？`)) return;
      state.items = state.items.filter((i) => i.id !== id);
      saveLocalCache();
      render();
      closeModal('itemModal');
      cloudDeleteItem(id);
      toast('已删除');
    });

    // 导出与云端管理菜单
    $('btnManualSync').addEventListener('click', async () => {
      closeModal('moreModal');
      await pullFromCloud(false);
      toast('已从云端刷新最新数据');
    });
    $('btnCopyText').addEventListener('click', copyText);
    $('btnExportCsv').addEventListener('click', exportCsv);
    $('btnExportJson').addEventListener('click', exportJson);
    $('importJsonInput').addEventListener('change', (e) => {
      importJson(e.target.files[0]);
      e.target.value = '';
    });
    $('btnLogoutPin').addEventListener('click', () => {
      closeModal('moreModal');
      clearInterval(state.syncTimer);
      state.pin = '';
      localStorage.removeItem(STORAGE_KEY_PIN);
      showPinGate('');
    });
    $('btnClearAll').addEventListener('click', async () => {
      if (!confirm('警告：确定清空云端全部钢材记录吗？（建议先导出备份）')) return;
      state.items = [];
      saveLocalCache();
      render();
      closeModal('moreModal');
      const ok = await cloudReplaceAll([]);
      if (ok) toast('云端数据已清空');
    });
  }

  /** 旧缓存自动自愈刷新 */
  function ensureFreshDom() {
    const thead = document.querySelector('.steel-table thead');
    if (thead) {
      thead.innerHTML = `
        <tr>
          <th class="col-info">品名 / 规格</th>
          <th class="col-num">重量</th>
          <th class="col-num">单价</th>
          <th class="col-num">数量</th>
        </tr>
      `;
    }
    if ((!$('pinGate') || !$('syncBadge')) && !sessionStorage.getItem('steel_reloaded_v10')) {
      sessionStorage.setItem('steel_reloaded_v10', '1');
      if ('caches' in window) {
        caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).finally(() => {
          location.replace(`${location.pathname}?v=10`);
        });
      } else {
        location.replace(`${location.pathname}?v=10`);
      }
      return false;
    }
    return true;
  }

  function init() {
    if (!ensureFreshDom()) return;
    bindEvents();

    const savedPin = localStorage.getItem(STORAGE_KEY_PIN);
    if (savedPin) {
      unlockWithPin(savedPin, true);
    } else {
      showPinGate('');
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        location.reload();
      });
      navigator.serviceWorker.register('./sw.js?v=10').then((reg) => {
        reg.update().catch(() => {});
      }).catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();

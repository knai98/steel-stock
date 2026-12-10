/**
 * 钢材库存记 - 手机端极简钢材台账核心逻辑
 * 纯静态离线可用，数据自动保存于浏览器 localStorage
 */
(() => {
  'use strict';

  const STORAGE_KEY_ITEMS = 'steel_stock_pwa_items_v1';
  const STORAGE_KEY_LOGS = 'steel_stock_pwa_logs_v1';

  /** 默认示例数据，首次打开时自动展示 */
  const DEMO_ITEMS = [
    {
      id: 'demo_1',
      name: '镀锌方管',
      category: '钢管',
      spec: '50×50×3.0',
      material: 'Q235B',
      length: 6,
      unit: '支',
      unitWeight: 26.56,
      qty: 42,
      minQty: 15,
      location: 'A区1排',
      note: '友发/国标',
      updatedAt: Date.now() - 1000 * 60 * 35
    },
    {
      id: 'demo_2',
      name: '工字钢',
      category: '型钢',
      spec: '16#',
      material: 'Q235B',
      length: 6,
      unit: '支',
      unitWeight: 123.06,
      qty: 8,
      minQty: 10,
      location: '室外东侧',
      note: '待补货',
      updatedAt: Date.now() - 1000 * 60 * 120
    },
    {
      id: 'demo_3',
      name: '热轧钢板',
      category: '板材',
      spec: '10×1500×6000',
      material: 'Q355B',
      length: 6,
      unit: '张',
      unitWeight: 706.5,
      qty: 12,
      minQty: 5,
      location: '板材区B2',
      note: '',
      updatedAt: Date.now() - 1000 * 60 * 240
    },
    {
      id: 'demo_4',
      name: '螺纹钢',
      category: '建材/圆钢',
      spec: 'Φ16',
      material: 'HRB400E',
      length: 9,
      unit: '根',
      unitWeight: 14.22,
      qty: 165,
      minQty: 50,
      location: 'C区南头',
      note: '沙钢',
      updatedAt: Date.now() - 1000 * 60 * 500
    },
    {
      id: 'demo_5',
      name: '304不锈钢圆管',
      category: '不锈钢',
      spec: 'Φ38×1.5',
      material: '304',
      length: 6,
      unit: '支',
      unitWeight: 8.17,
      qty: 28,
      minQty: 10,
      location: '室内货架2层',
      note: '拉丝面',
      updatedAt: Date.now() - 1000 * 60 * 900
    }
  ];

  /** 理重计算器字段定义 */
  const CALC_SCHEMAS = {
    squareTube: [
      { key: 'a', label: '宽(mm)', def: 50 },
      { key: 'b', label: '高(mm)', def: 50 },
      { key: 't', label: '壁厚(mm)', def: 3 },
      { key: 'l', label: '长度(m)', def: 6 }
    ],
    roundTube: [
      { key: 'd', label: '外径(mm)', def: 48 },
      { key: 't', label: '壁厚(mm)', def: 3 },
      { key: 'l', label: '长度(m)', def: 6 }
    ],
    rebar: [
      { key: 'd', label: '直径(mm)', def: 16 },
      { key: 'l', label: '长度(m)', def: 9 }
    ],
    plate: [
      { key: 't', label: '厚度(mm)', def: 10 },
      { key: 'w', label: '宽度(mm)', def: 1500 },
      { key: 'l', label: '长度(m)', def: 6 }
    ],
    flatBar: [
      { key: 'w', label: '宽度(mm)', def: 50 },
      { key: 't', label: '厚度(mm)', def: 5 },
      { key: 'l', label: '长度(m)', def: 6 }
    ],
    angle: [
      { key: 'a', label: '边宽(mm)', def: 50 },
      { key: 't', label: '边厚(mm)', def: 5 },
      { key: 'l', label: '长度(m)', def: 6 }
    ]
  };

  /** 全局状态 */
  const state = {
    items: [],
    logs: [],
    activeTab: 'stock',
    search: '',
    category: '全部',
    lowStockOnly: false,
    sortBy: 'updated',
    logFilter: 'all',
    adjustItemId: null,
    adjustMode: 'in', // in | out | set
    deferredPrompt: null
  };

  /** DOM 缓存 */
  const $ = (id) => document.getElementById(id);

  /** 工具函数 */
  function generateId() {
    return 'st_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function formatNum(num, maxDecimals = 2) {
    if (!Number.isFinite(num)) return '0';
    return Number(num.toFixed(maxDecimals)).toString();
  }

  function formatTime(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatFullTime(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** 计算单条钢材总重（单位：吨） */
  function getItemTotalTon(item) {
    const qty = Number(item.qty) || 0;
    if (item.unit === '吨') {
      return qty;
    }
    const uw = Number(item.unitWeight) || 0;
    return (qty * uw) / 1000;
  }

  /** 是否处于低库存预警状态 */
  function isLowStock(item) {
    const min = Number(item.minQty);
    return Number.isFinite(min) && min > 0 && Number(item.qty) <= min;
  }

  /** 理重公式核心函数，返回 { singleKg, perMeterKg } */
  function computeSteelWeight(type, vals, density = 7.85) {
    const v = (k) => Math.max(0, Number(vals[k]) || 0);
    let perMeterKg = 0;
    let singleKg = 0;
    const len = v('l');

    switch (type) {
      case 'squareTube': {
        const a = v('a');
        const b = v('b');
        const t = v('t');
        const areaMm2 = Math.max(0, 2 * t * (a + b - 2 * t));
        perMeterKg = (areaMm2 * density) / 1000;
        singleKg = perMeterKg * len;
        break;
      }
      case 'roundTube': {
        const d = v('d');
        const t = v('t');
        const areaMm2 = Math.max(0, Math.PI * t * (d - t));
        perMeterKg = (areaMm2 * density) / 1000;
        singleKg = perMeterKg * len;
        break;
      }
      case 'rebar': {
        const d = v('d');
        const areaMm2 = (Math.PI * d * d) / 4;
        perMeterKg = (areaMm2 * density) / 1000;
        singleKg = perMeterKg * len;
        break;
      }
      case 'plate': {
        const t = v('t');
        const w = v('w'); // mm
        perMeterKg = (t * w * density) / 1000; // 每米长钢板重
        singleKg = perMeterKg * len;
        break;
      }
      case 'flatBar': {
        const w = v('w');
        const t = v('t');
        perMeterKg = (w * t * density) / 1000;
        singleKg = perMeterKg * len;
        break;
      }
      case 'angle': {
        const a = v('a');
        const t = v('t');
        const areaMm2 = Math.max(0, t * (2 * a - t));
        perMeterKg = (areaMm2 * density) / 1000;
        singleKg = perMeterKg * len;
        break;
      }
      default:
        break;
    }

    return {
      singleKg: Number.isFinite(singleKg) ? singleKg : 0,
      perMeterKg: Number.isFinite(perMeterKg) ? perMeterKg : 0
    };
  }

  /** Toast 提示 */
  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('show');
    }, 2200);
  }

  /** 数据持久化 */
  function loadData() {
    try {
      const rawItems = localStorage.getItem(STORAGE_KEY_ITEMS);
      const rawLogs = localStorage.getItem(STORAGE_KEY_LOGS);
      if (rawItems !== null) {
        state.items = JSON.parse(rawItems);
      } else {
        // 首次使用载入示例数据
        state.items = DEMO_ITEMS.map((item) => ({ ...item }));
        saveData();
      }
      state.logs = rawLogs ? JSON.parse(rawLogs) : [];
    } catch (err) {
      console.error('读取本地库存失败:', err);
      state.items = [];
      state.logs = [];
    }
  }

  function saveData() {
    try {
      localStorage.setItem(STORAGE_KEY_ITEMS, JSON.stringify(state.items));
      localStorage.setItem(STORAGE_KEY_LOGS, JSON.stringify(state.logs.slice(0, 500)));
      $('storageStatus').textContent = `已自动保存 · ${formatTime(Date.now())}`;
    } catch (err) {
      showToast('保存失败，浏览器存储空间可能已满');
    }
  }

  /** 写入一条出入库流水 */
  function addLog({ item, type, delta, beforeQty, afterQty, note }) {
    state.logs.unshift({
      id: generateId(),
      itemId: item.id,
      name: item.name,
      spec: item.spec,
      material: item.material || '',
      unit: item.unit || '支',
      type, // in | out | set
      delta,
      beforeQty,
      afterQty,
      note: note || '',
      createdAt: Date.now()
    });
  }

  /** 渲染顶部总统计 */
  function renderSummary() {
    const skuCount = state.items.length;
    let totalQty = 0;
    let totalTon = 0;
    let lowCount = 0;

    for (const item of state.items) {
      totalQty += Number(item.qty) || 0;
      totalTon += getItemTotalTon(item);
      if (isLowStock(item)) lowCount += 1;
    }

    $('statSkuCount').textContent = String(skuCount);
    $('statTotalQty').textContent = formatNum(totalQty, 2);
    $('statTotalTon').textContent = totalTon.toFixed(2);
    $('lowStockCount').textContent = String(lowCount);

    const lowBtn = $('btnLowStockOnly');
    lowBtn.classList.toggle('has-alert', lowCount > 0);
    lowBtn.classList.toggle('active', state.lowStockOnly);
  }

  /** 获取过滤与排序后的库存数组 */
  function getFilteredItems() {
    const kw = state.search.trim().toLowerCase();
    let list = state.items.filter((item) => {
      if (state.category !== '全部' && item.category !== state.category) {
        return false;
      }
      if (state.lowStockOnly && !isLowStock(item)) {
        return false;
      }
      if (kw) {
        const hay = `${item.name} ${item.spec} ${item.material} ${item.location} ${item.note} ${item.category}`.toLowerCase();
        return hay.includes(kw);
      }
      return true;
    });

    list = [...list].sort((a, b) => {
      switch (state.sortBy) {
        case 'qtyAsc':
          return (Number(a.qty) || 0) - (Number(b.qty) || 0);
        case 'qtyDesc':
          return (Number(b.qty) || 0) - (Number(a.qty) || 0);
        case 'weightDesc':
          return getItemTotalTon(b) - getItemTotalTon(a);
        case 'name':
          return (a.name || '').localeCompare(b.name || '', 'zh-CN');
        case 'updated':
        default:
          return (b.updatedAt || 0) - (a.updatedAt || 0);
      }
    });

    return list;
  }

  /** 渲染库存列表 */
  function renderStockList() {
    renderSummary();
    const list = getFilteredItems();
    const container = $('stockList');
    const emptyEl = $('stockEmpty');
    $('filteredCountText').textContent = `共 ${list.length} 项`;

    if (list.length === 0) {
      container.innerHTML = '';
      emptyEl.style.display = 'block';
      return;
    }

    emptyEl.style.display = 'none';
    container.innerHTML = list
      .map((item) => {
        const low = isLowStock(item);
        const totalTon = getItemTotalTon(item);
        const tonText =
          item.unit === '吨'
            ? `${formatNum(totalTon, 3)} 吨`
            : item.unitWeight > 0
            ? `约 ${totalTon.toFixed(3)} 吨`
            : '未填单重';
        const singleWeightText =
          item.unit !== '吨' && item.unitWeight > 0
            ? `单重 ${formatNum(Number(item.unitWeight), 2)} kg`
            : item.unit === '吨'
            ? '按吨计重'
            : '点编辑可算理重';

        const metaPills = [];
        if (item.material) metaPills.push(`<span class="meta-pill">${escapeHtml(item.material)}</span>`);
        if (item.length > 0) metaPills.push(`<span class="meta-pill">定尺 ${formatNum(Number(item.length), 2)}m</span>`);
        if (item.location) metaPills.push(`<span class="meta-pill">📍 ${escapeHtml(item.location)}</span>`);
        metaPills.push(`<span class="meta-pill">${escapeHtml(item.category || '其他')}</span>`);

        return `
          <article class="stock-card ${low ? 'is-low' : ''}" data-id="${escapeHtml(item.id)}">
            <div class="card-top">
              <div class="card-title-row">
                <span class="steel-name">${escapeHtml(item.name)}</span>
                <span class="steel-spec">${escapeHtml(item.spec)}</span>
                ${low ? `<span class="low-tag">低库存 ≤${formatNum(Number(item.minQty), 2)}</span>` : ''}
              </div>
              <button type="button" class="card-edit-btn" data-action="edit" data-id="${escapeHtml(item.id)}">编辑</button>
            </div>
            <div class="card-meta">${metaPills.join('')}</div>
            ${item.note ? `<div class="card-note">备注：${escapeHtml(item.note)}</div>` : ''}
            <div class="card-bottom">
              <div class="weight-info">
                <span class="weight-total">${tonText}</span>
                <span>${singleWeightText}</span>
              </div>
              <div class="stepper-wrap">
                <button type="button" class="step-btn minus" data-action="quick-minus" data-id="${escapeHtml(item.id)}" aria-label="减1">−</button>
                <button type="button" class="qty-trigger" data-action="adjust" data-id="${escapeHtml(item.id)}" title="点击快速出入库">
                  <strong>${formatNum(Number(item.qty), 2)}</strong>
                  <span>${escapeHtml(item.unit || '支')}</span>
                </button>
                <button type="button" class="step-btn plus" data-action="quick-plus" data-id="${escapeHtml(item.id)}" aria-label="加1">＋</button>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  /** 渲染出入库流水列表 */
  function renderLogs() {
    const container = $('logList');
    const emptyEl = $('logEmpty');
    const filtered = state.logs.filter((log) => state.logFilter === 'all' || log.type === state.logFilter);

    if (filtered.length === 0) {
      container.innerHTML = '';
      emptyEl.style.display = 'block';
      return;
    }

    emptyEl.style.display = 'none';
    container.innerHTML = filtered
      .map((log) => {
        let badgeText = '';
        if (log.type === 'in') {
          badgeText = `+${formatNum(Math.abs(log.delta), 2)}`;
        } else if (log.type === 'out') {
          badgeText = `-${formatNum(Math.abs(log.delta), 2)}`;
        } else {
          badgeText = `=${formatNum(log.afterQty, 2)}`;
        }

        const typeLabel = log.type === 'in' ? '入库' : log.type === 'out' ? '出库' : '盘点修正';

        return `
          <div class="log-card">
            <div class="log-main">
              <div class="log-title">${escapeHtml(log.name)} · ${escapeHtml(log.spec)}</div>
              <div class="log-sub">${formatTime(log.createdAt)} · ${typeLabel} (${formatNum(log.beforeQty, 2)} → ${formatNum(log.afterQty, 2)} ${escapeHtml(log.unit)})</div>
              ${log.note ? `<div class="log-note">备注：${escapeHtml(log.note)}</div>` : ''}
            </div>
            <div class="log-delta">
              <span class="log-badge ${log.type}">${badgeText}</span>
              <span class="log-after">结余 ${formatNum(log.afterQty, 2)} ${escapeHtml(log.unit)}</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  /** 快捷加减 1 */
  function quickStep(itemId, step) {
    const item = state.items.find((i) => i.id === itemId);
    if (!item) return;

    const beforeQty = Number(item.qty) || 0;
    const afterQty = Math.max(0, Number((beforeQty + step).toFixed(4)));
    if (afterQty === beforeQty) {
      showToast('库存已为 0');
      return;
    }

    item.qty = afterQty;
    item.updatedAt = Date.now();
    addLog({
      item,
      type: step > 0 ? 'in' : 'out',
      delta: afterQty - beforeQty,
      beforeQty,
      afterQty,
      note: '快捷按钮调整'
    });
    saveData();
    renderStockList();
    if (state.activeTab === 'logs') renderLogs();
    showToast(`${item.name} ${step > 0 ? '+1' : '-1'}，当前 ${formatNum(afterQty, 2)}${item.unit}`);
  }

  /** 打开/关闭弹窗 */
  function openModal(id) {
    const modal = $(id);
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
  }

  function closeModal(id) {
    const modal = $(id);
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
  }

  /** 打开快速出入库弹窗 */
  function openAdjustModal(itemId) {
    const item = state.items.find((i) => i.id === itemId);
    if (!item) return;

    state.adjustItemId = itemId;
    state.adjustMode = 'in';

    $('adjustTitle').textContent = `${item.name} ${item.spec}`;
    $('adjustSubTitle').textContent = `${item.material || '未填材质'}${item.location ? ' · ' + item.location : ''}`;
    $('adjustCurrentVal').textContent = `${formatNum(Number(item.qty), 2)} ${item.unit}`;
    $('adjustAmount').value = '';
    $('adjustNote').value = '';

    updateAdjustModeUI();
    openModal('adjustModal');
    setTimeout(() => $('adjustAmount').focus(), 120);
  }

  function updateAdjustModeUI() {
    const item = state.items.find((i) => i.id === state.adjustItemId);
    if (!item) return;

    document.querySelectorAll('#adjustModeTabs .mode-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.adjustMode);
    });

    const labelEl = $('adjustInputLabel');
    const submitBtn = $('adjustSubmitBtn');
    const quickWrap = $('quickDeltas');
    submitBtn.className = `btn-primary full-width mode-${state.adjustMode}`;

    if (state.adjustMode === 'in') {
      labelEl.textContent = `入库数量 (${item.unit})`;
      submitBtn.textContent = '确认入库';
      quickWrap.style.display = 'grid';
    } else if (state.adjustMode === 'out') {
      labelEl.textContent = `出库数量 (${item.unit})`;
      submitBtn.textContent = '确认出库';
      quickWrap.style.display = 'grid';
    } else {
      labelEl.textContent = `盘点后实际库存 (${item.unit})`;
      submitBtn.textContent = '确认盘点修改';
      quickWrap.style.display = 'none';
      if (!$('adjustAmount').value) {
        $('adjustAmount').value = formatNum(Number(item.qty), 2);
      }
    }
    updateAdjustPreview();
  }

  function updateAdjustPreview() {
    const item = state.items.find((i) => i.id === state.adjustItemId);
    if (!item) return;

    const current = Number(item.qty) || 0;
    const raw = parseFloat($('adjustAmount').value);
    const val = Number.isFinite(raw) && raw >= 0 ? raw : 0;

    let after = current;
    if (state.adjustMode === 'in') {
      after = current + val;
    } else if (state.adjustMode === 'out') {
      after = Math.max(0, current - val);
    } else {
      after = Number.isFinite(raw) && raw >= 0 ? raw : current;
    }
    $('adjustAfterVal').textContent = `${formatNum(after, 2)} ${item.unit}`;
  }

  /** 提交快速出入库 */
  function handleAdjustSubmit(e) {
    e.preventDefault();
    const item = state.items.find((i) => i.id === state.adjustItemId);
    if (!item) return;

    const val = parseFloat($('adjustAmount').value);
    if (!Number.isFinite(val) || val < 0) {
      showToast('请输入有效的数量');
      return;
    }

    const beforeQty = Number(item.qty) || 0;
    let afterQty = beforeQty;
    if (state.adjustMode === 'in') {
      if (val === 0) {
        showToast('入库数量需大于 0');
        return;
      }
      afterQty = Number((beforeQty + val).toFixed(4));
    } else if (state.adjustMode === 'out') {
      if (val === 0) {
        showToast('出库数量需大于 0');
        return;
      }
      if (val > beforeQty) {
        if (!confirm(`出库数量 (${val}) 大于当前库存 (${beforeQty})，确认将库存归零吗？`)) {
          return;
        }
      }
      afterQty = Math.max(0, Number((beforeQty - val).toFixed(4)));
    } else {
      afterQty = Number(val.toFixed(4));
    }

    const note = $('adjustNote').value.trim();
    item.qty = afterQty;
    item.updatedAt = Date.now();

    addLog({
      item,
      type: state.adjustMode,
      delta: afterQty - beforeQty,
      beforeQty,
      afterQty,
      note
    });

    saveData();
    renderStockList();
    renderLogs();
    closeModal('adjustModal');
    showToast('库存已更新');
  }

  /** 打开新增/编辑钢材弹窗 */
  function openItemModal(itemId = null) {
    const isEdit = Boolean(itemId);
    const item = isEdit ? state.items.find((i) => i.id === itemId) : null;

    $('itemModalTitle').textContent = isEdit ? '编辑钢材档案' : '新增钢材';
    $('editItemId').value = item ? item.id : '';
    $('fieldName').value = item ? item.name : '';
    $('fieldCategory').value = item ? item.category || '钢管' : '钢管';
    $('fieldSpec').value = item ? item.spec : '';
    $('fieldMaterial').value = item ? item.material || '' : 'Q235B';
    $('fieldLength').value = item ? item.length ?? '' : 6;
    $('fieldUnit').value = item ? item.unit || '支' : '支';
    $('fieldUnitWeight').value = item && item.unitWeight ? item.unitWeight : '';
    $('fieldQty').value = item ? item.qty : '';
    $('fieldMinQty').value = item && item.minQty ? item.minQty : '';
    $('fieldLocation').value = item ? item.location || '' : '';
    $('fieldNote').value = item ? item.note || '' : '';
    $('btnDeleteItem').style.display = isEdit ? 'inline-block' : 'none';
    $('inlineCalcBox').style.display = 'none';

    openModal('itemModal');
  }

  /** 保存新增/编辑钢材 */
  function handleItemSubmit(e) {
    e.preventDefault();
    const id = $('editItemId').value;
    const name = $('fieldName').value.trim();
    const spec = $('fieldSpec').value.trim();
    const qty = parseFloat($('fieldQty').value);

    if (!name || !spec) {
      showToast('请填写品名和规格型号');
      return;
    }
    if (!Number.isFinite(qty) || qty < 0) {
      showToast('请填写正确的库存数量');
      return;
    }

    const payload = {
      name,
      category: $('fieldCategory').value,
      spec,
      material: $('fieldMaterial').value.trim(),
      length: parseFloat($('fieldLength').value) || 0,
      unit: $('fieldUnit').value,
      unitWeight: parseFloat($('fieldUnitWeight').value) || 0,
      qty: Number(qty.toFixed(4)),
      minQty: parseFloat($('fieldMinQty').value) || 0,
      location: $('fieldLocation').value.trim(),
      note: $('fieldNote').value.trim(),
      updatedAt: Date.now()
    };

    if (id) {
      const idx = state.items.findIndex((i) => i.id === id);
      if (idx !== -1) {
        const old = state.items[idx];
        state.items[idx] = { ...old, ...payload };
        if (Number(old.qty) !== payload.qty) {
          addLog({
            item: state.items[idx],
            type: 'set',
            delta: payload.qty - Number(old.qty),
            beforeQty: Number(old.qty),
            afterQty: payload.qty,
            note: '编辑档案修改库存'
          });
        }
      }
      showToast('钢材信息已更新');
    } else {
      const newItem = { id: generateId(), ...payload };
      state.items.unshift(newItem);
      if (newItem.qty > 0) {
        addLog({
          item: newItem,
          type: 'in',
          delta: newItem.qty,
          beforeQty: 0,
          afterQty: newItem.qty,
          note: '新建期初建档'
        });
      }
      showToast('已新增钢材记录');
    }

    saveData();
    renderStockList();
    renderLogs();
    closeModal('itemModal');
  }

  /** 删除钢材 */
  function handleDeleteItem() {
    const id = $('editItemId').value;
    const item = state.items.find((i) => i.id === id);
    if (!item) return;

    if (!confirm(`确认删除「${item.name} ${item.spec}」吗？`)) return;
    state.items = state.items.filter((i) => i.id !== id);
    saveData();
    renderStockList();
    closeModal('itemModal');
    showToast('已删除');
  }

  /** 渲染理重计算器输入框（复用于独立计算器 & 弹窗内嵌速算） */
  function renderCalcInputs(containerId, type, onChange) {
    const schema = CALC_SCHEMAS[type] || CALC_SCHEMAS.squareTube;
    const container = $(containerId);
    container.innerHTML = schema
      .map(
        (f) => `
        <label class="field">
          <span>${f.label}</span>
          <input type="number" step="any" min="0" inputmode="decimal" data-key="${f.key}" value="${f.def}" />
        </label>
      `
      )
      .join('');
    container.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('input', onChange);
    });
    onChange();
  }

  function readCalcValues(containerId) {
    const vals = {};
    $(containerId)
      .querySelectorAll('input')
      .forEach((inp) => {
        vals[inp.dataset.key] = parseFloat(inp.value) || 0;
      });
    return vals;
  }

  function updateMainCalc() {
    const type = $('calcType').value;
    const density = parseFloat($('calcDensity').value) || 7.85;
    const res = computeSteelWeight(type, readCalcValues('calcInputs'), density);
    $('calcSingleKg').textContent = `${res.singleKg.toFixed(2)} kg`;
    $('calcPerMeterKg').textContent = `${res.perMeterKg.toFixed(2)} kg/m`;
  }

  let lastInlineWeight = 0;
  function updateInlineCalc() {
    const type = $('inlineCalcType').value;
    const material = ($('fieldMaterial').value || '').toUpperCase();
    const density = material.includes('316') ? 7.98 : material.includes('304') ? 7.93 : 7.85;
    const res = computeSteelWeight(type, readCalcValues('inlineCalcInputs'), density);
    lastInlineWeight = Number(res.singleKg.toFixed(2));
    $('inlineCalcPreview').textContent = `估算单件重：${lastInlineWeight} kg（每米 ${res.perMeterKg.toFixed(2)} kg，密度 ${density}）`;
  }

  /** 导出工具 */
  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function csvCell(val) {
    const s = String(val ?? '');
    if (/[",\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function exportStockCsv() {
    if (state.items.length === 0) {
      showToast('当前没有库存数据可导出');
      return;
    }
    const headers = ['品名', '分类', '规格型号', '材质', '定尺(米)', '库存数量', '单位', '单件理重(kg)', '估算总重(吨)', '低库存预警', '堆放库位', '备注', '最后更新'];
    const rows = state.items.map((i) => [
      i.name,
      i.category,
      i.spec,
      i.material,
      i.length || '',
      i.qty,
      i.unit,
      i.unitWeight || '',
      getItemTotalTon(i).toFixed(3),
      i.minQty || '',
      i.location || '',
      i.note || '',
      formatFullTime(i.updatedAt || Date.now())
    ]);
    const csv = '\uFEFF' + [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadFile(`钢材库存表_${dateStr}.csv`, csv, 'text/csv;charset=utf-8;');
    showToast('已导出 Excel (CSV) 库存表');
  }

  function exportLogsCsv() {
    if (state.logs.length === 0) {
      showToast('当前没有出入库流水可导出');
      return;
    }
    const headers = ['时间', '品名', '规格型号', '类型', '变动数量', '单位', '变动前', '变动后', '备注'];
    const rows = state.logs.map((l) => [
      formatFullTime(l.createdAt),
      l.name,
      l.spec,
      l.type === 'in' ? '入库' : l.type === 'out' ? '出库' : '盘点修正',
      l.delta,
      l.unit,
      l.beforeQty,
      l.afterQty,
      l.note || ''
    ]);
    const csv = '\uFEFF' + [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadFile(`钢材出入库流水_${dateStr}.csv`, csv, 'text/csv;charset=utf-8;');
    showToast('已导出出入库流水 CSV');
  }

  function exportJsonBackup() {
    const payload = {
      app: 'steel-stock-pwa',
      version: 1,
      exportedAt: new Date().toISOString(),
      items: state.items,
      logs: state.logs
    };
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadFile(`钢材库存备份_${dateStr}.json`, JSON.stringify(payload, null, 2), 'application/json');
    showToast('已下载 JSON 备份文件');
  }

  function importJsonBackup(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!Array.isArray(parsed.items)) {
          throw new Error('格式不正确');
        }
        if (!confirm(`检测到 ${parsed.items.length} 条钢材记录，确认覆盖当前本地数据吗？`)) {
          return;
        }
        state.items = parsed.items;
        state.logs = Array.isArray(parsed.logs) ? parsed.logs : [];
        saveData();
        renderStockList();
        renderLogs();
        showToast('备份数据已恢复');
      } catch (err) {
        showToast('备份文件格式错误，无法导入');
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  /** 一键复制微信文本清单 */
  async function copyWechatText() {
    const list = getFilteredItems();
    if (list.length === 0) {
      showToast('当前列表为空');
      return;
    }
    let totalTon = 0;
    const lines = list.map((item, idx) => {
      const ton = getItemTotalTon(item);
      totalTon += ton;
      const mat = item.material ? `[${item.material}]` : '';
      const loc = item.location ? ` (${item.location})` : '';
      const tonPart = ton > 0 ? ` ≈${ton.toFixed(2)}吨` : '';
      return `${idx + 1}. ${item.name} ${item.spec}${mat}：${formatNum(Number(item.qty), 2)}${item.unit}${tonPart}${loc}`;
    });

    const title = `【钢材库存清单 ${formatTime(Date.now())}】`;
    const footer = `合计：${list.length} 个规格，估算总重 ${totalTon.toFixed(2)} 吨`;
    const text = [title, ...lines, footer].join('\n');

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast('已复制库存清单，可直接粘贴发微信');
    } catch (err) {
      showToast('复制失败，请检查剪贴板权限');
    }
  }

  /** Tab 切换 */
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tabName}`);
    });
    document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    $('btnOpenAdd').style.display = tabName === 'stock' ? 'inline-flex' : 'none';
    if (tabName === 'logs') renderLogs();
  }

  /** 绑定全部交互事件 */
  function bindEvents() {
    // 底部导航
    document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 搜索框
    const searchInput = $('searchInput');
    const clearBtn = $('clearSearchBtn');
    searchInput.addEventListener('input', () => {
      state.search = searchInput.value;
      clearBtn.style.display = state.search ? 'inline-flex' : 'none';
      renderStockList();
    });
    clearBtn.addEventListener('click', () => {
      state.search = '';
      searchInput.value = '';
      clearBtn.style.display = 'none';
      renderStockList();
    });

    // 低库存预警筛选
    $('btnLowStockOnly').addEventListener('click', () => {
      state.lowStockOnly = !state.lowStockOnly;
      renderStockList();
    });

    // 分类标签
    $('categoryChips').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.category = chip.dataset.cat;
      document.querySelectorAll('#categoryChips .chip').forEach((c) => {
        c.classList.toggle('active', c === chip);
      });
      renderStockList();
    });

    // 排序
    $('sortSelect').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      renderStockList();
    });

    // 库存卡片事件委托
    $('stockList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === 'quick-minus') quickStep(id, -1);
      else if (action === 'quick-plus') quickStep(id, 1);
      else if (action === 'adjust') openAdjustModal(id);
      else if (action === 'edit') openItemModal(id);
    });

    // 悬浮新增
    $('btnOpenAdd').addEventListener('click', () => openItemModal(null));

    // 关闭弹窗（按钮 & 点击遮罩）
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });

    // 快速出入库模式切换
    $('adjustModeTabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.mode-tab');
      if (!tab) return;
      state.adjustMode = tab.dataset.mode;
      $('adjustAmount').value = '';
      updateAdjustModeUI();
    });

    $('adjustAmount').addEventListener('input', updateAdjustPreview);

    // 快捷增量芯片
    $('quickDeltas').addEventListener('click', (e) => {
      const chip = e.target.closest('.delta-chip');
      if (!chip) return;
      const add = parseFloat(chip.dataset.delta) || 0;
      const cur = parseFloat($('adjustAmount').value) || 0;
      $('adjustAmount').value = formatNum(cur + add, 2);
      updateAdjustPreview();
    });

    $('adjustForm').addEventListener('submit', handleAdjustSubmit);

    // 新增/编辑表单
    $('itemForm').addEventListener('submit', handleItemSubmit);
    $('btnDeleteItem').addEventListener('click', handleDeleteItem);

    // 内嵌理重速算
    $('btnToggleInlineCalc').addEventListener('click', () => {
      const box = $('inlineCalcBox');
      const show = box.style.display === 'none';
      box.style.display = show ? 'block' : 'none';
      if (show) {
        renderCalcInputs('inlineCalcInputs', $('inlineCalcType').value, updateInlineCalc);
      }
    });
    $('inlineCalcType').addEventListener('change', () => {
      renderCalcInputs('inlineCalcInputs', $('inlineCalcType').value, updateInlineCalc);
    });
    $('btnApplyInlineWeight').addEventListener('click', () => {
      if (lastInlineWeight > 0) {
        $('fieldUnitWeight').value = lastInlineWeight;
        showToast(`已填入单件重 ${lastInlineWeight} kg`);
      }
    });

    // 流水筛选与清空
    $('logFilterPills').addEventListener('click', (e) => {
      const pill = e.target.closest('.pill');
      if (!pill) return;
      state.logFilter = pill.dataset.type;
      document.querySelectorAll('#logFilterPills .pill').forEach((p) => {
        p.classList.toggle('active', p === pill);
      });
      renderLogs();
    });
    $('btnClearLogs').addEventListener('click', () => {
      if (state.logs.length === 0) return;
      if (!confirm('确认清空全部出入库流水记录吗？（不会影响当前库存）')) return;
      state.logs = [];
      saveData();
      renderLogs();
      showToast('流水已清空');
    });

    // 工具页独立理重计算器
    $('calcType').addEventListener('change', () => {
      renderCalcInputs('calcInputs', $('calcType').value, updateMainCalc);
    });
    $('calcDensity').addEventListener('change', updateMainCalc);

    // 导出/导入/分享
    $('btnCopyWechat').addEventListener('click', copyWechatText);
    $('btnCopyWechat2').addEventListener('click', copyWechatText);
    $('btnExportCsv').addEventListener('click', exportStockCsv);
    $('btnExportLogsCsv').addEventListener('click', exportLogsCsv);
    $('btnExportJson').addEventListener('click', exportJsonBackup);
    $('importJsonInput').addEventListener('change', (e) => {
      importJsonBackup(e.target.files[0]);
      e.target.value = '';
    });

    // 示例数据 & 清空全部
    $('btnLoadDemo').addEventListener('click', () => {
      if (!confirm('载入 5 条常见钢材示例数据？（会追加到现有列表或替换空列表）')) return;
      const existingSpecs = new Set(state.items.map((i) => `${i.name}_${i.spec}`));
      let added = 0;
      DEMO_ITEMS.forEach((demo) => {
        if (!existingSpecs.has(`${demo.name}_${demo.spec}`)) {
          state.items.push({ ...demo, id: generateId(), updatedAt: Date.now() });
          added++;
        }
      });
      saveData();
      renderStockList();
      showToast(added > 0 ? `已载入 ${added} 条示例钢材` : '示例钢材均已存在');
    });

    $('btnResetAll').addEventListener('click', () => {
      if (!confirm('确定清空全部钢材库存和出入库流水吗？此操作不可撤销！')) return;
      state.items = [];
      state.logs = [];
      saveData();
      renderStockList();
      renderLogs();
      showToast('全部数据已清空');
    });

    // PWA 安装提示
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredPrompt = e;
      $('btnInstallPwa').style.display = 'inline-flex';
    });
    $('btnInstallPwa').addEventListener('click', async () => {
      if (!state.deferredPrompt) return;
      state.deferredPrompt.prompt();
      await state.deferredPrompt.userChoice;
      state.deferredPrompt = null;
      $('btnInstallPwa').style.display = 'none';
    });
  }

  /** 注册 Service Worker */
  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  /** 初始化入口 */
  function init() {
    loadData();
    bindEvents();
    renderStockList();
    renderLogs();
    renderCalcInputs('calcInputs', $('calcType').value, updateMainCalc);
    registerServiceWorker();
  }

  document.addEventListener('DOMContentLoaded', init);
})();

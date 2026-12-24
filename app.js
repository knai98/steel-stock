/**
 * 钢材数量表 - 云端实时同步版 (v14 极简稳健同步+单条流水删除)
 * 后端：Supabase PostgreSQL + RLS 口令保护（不含明文密码）
 * 特性：
 * - 单支重量(kg) + 每吨单价(元/吨) 精准换算总重(吨)、单支参考价、总货值
 * - 顶栏「算账」三合一工具箱（开单算账+一键扣库存 / 普通大按键计算器 / 国标理重速算）
 * - 出入库流水记录、按品名批量调吨价、缺货/少货一键筛选、空格/乘号智能搜规格
 * - 铁皮仓库断网暂存队列 + 云端原子加减防并发覆盖 + 安卓 APK 原生桥接
 */
(() => {
  'use strict';

  const SUPABASE_URL = 'https://slynjahbxojivdjjutds.supabase.co';
  const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNseW5qYWhieG9qaXZkamp1dGRzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwMjgzNDIsImV4cCI6MjExMjYwNDM0Mn0.UkPmhMS5-VT9ruN_fQakVxfxRB7OveevWraILznpuiI';

  const STORAGE_KEY_ITEMS = 'steel_stock_pwa_items_v1';
  const STORAGE_KEY_PIN = 'steel_stock_warehouse_pin_v1';
  const STORAGE_KEY_PENDING = 'steel_stock_pending_ops_v1';
  const STORAGE_KEY_LOGS = 'steel_stock_logs_cache_v1';
  const STORAGE_KEY_BILL = 'steel_stock_bill_draft_v1';

  const LOW_STOCK_LIMIT = 5;
  const CHIP_LOW_STOCK = '__LOW__';

  /** 国标常用槽钢 / 工字钢每米理论重量表 (kg/m) */
  const SECTION_STEEL_TABLE = [
    { key: 'c5', label: '槽钢 5# (50×37×4.5)', kgPerM: 5.438 },
    { key: 'c6.3', label: '槽钢 6.3# (63×40×4.8)', kgPerM: 6.634 },
    { key: 'c8', label: '槽钢 8# (80×43×5)', kgPerM: 8.045 },
    { key: 'c10', label: '槽钢 10# (100×48×5.3)', kgPerM: 10.007 },
    { key: 'c12', label: '槽钢 12# (120×53×5.5)', kgPerM: 12.059 },
    { key: 'c14a', label: '槽钢 14a# (140×58×6)', kgPerM: 14.535 },
    { key: 'c16a', label: '槽钢 16a# (160×63×6.5)', kgPerM: 17.24 },
    { key: 'c18a', label: '槽钢 18a# (180×68×7)', kgPerM: 20.174 },
    { key: 'c20a', label: '槽钢 20a# (200×73×7)', kgPerM: 22.637 },
    { key: 'i10', label: '工字钢 10# (100×68×4.5)', kgPerM: 11.261 },
    { key: 'i12', label: '工字钢 12# (120×74×5)', kgPerM: 13.987 },
    { key: 'i14', label: '工字钢 14# (140×80×5.5)', kgPerM: 16.89 },
    { key: 'i16', label: '工字钢 16# (160×88×6)', kgPerM: 20.513 },
    { key: 'i18', label: '工字钢 18# (180×94×6.5)', kgPerM: 24.143 },
    { key: 'i20a', label: '工字钢 20a# (200×100×7)', kgPerM: 27.929 }
  ];

  const state = {
    pin: '',
    items: [],
    logs: [],
    pendingOps: [],
    search: '',
    selectedName: '全部',
    numKeyboardMode: false,
    editingQtyId: null,
    qtyMode: 'sub', // sub | add | set
    editingPriceId: null,
    editingWeightId: null,
    batchMode: 'add', // add | sub | set
    logRange: 'today', // today | 7d | all
    logType: 'all', // all | out | in
    calcTab: 'bill', // bill | std | theory
    billItems: [],
    billFreight: '',
    billDiscount: '',
    stdExpr: '',
    stdJustEvaluated: false,
    theoryType: 'square',
    theoryTargetId: null,
    theoryLastKg: 0,
    theoryLastLabel: '',
    lastUndo: null,
    syncTimer: null,
    isPulling: false,
    isFlushing: false
  };

  const $ = (id) => document.getElementById(id);

  function uid(prefix = 's') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function roundNum(n, digits = 4) {
    const num = Number(n);
    if (!Number.isFinite(num)) return 0;
    const f = Math.pow(10, digits);
    return Math.round((num + Number.EPSILON) * f) / f;
  }

  function fmtNum(n, digits = 2) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0';
    return Number(num.toFixed(digits)).toString();
  }

  function fmtTons(t) {
    const num = Number(t);
    if (!Number.isFinite(num) || num <= 0) return '0';
    const digits = num >= 100 ? 2 : 3;
    return Number(num.toFixed(digits)).toString();
  }

  function fmtMoney(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0';
    return num.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }

  /** 核心钢材换算纯函数（单重为 kg/支，单价为 元/吨） */
  function calcUnitPrice(weightKg, tonPrice) {
    const w = Number(weightKg) || 0;
    const p = Number(tonPrice) || 0;
    if (w <= 0 || p <= 0) return 0;
    return (w / 1000) * p;
  }

  function calcTotalTons(weightKg, qty) {
    const w = Number(weightKg) || 0;
    const q = Number(qty) || 0;
    if (w <= 0 || q <= 0) return 0;
    return (w * q) / 1000;
  }

  function calcLineAmount(weightKg, tonPrice, qty) {
    const tons = calcTotalTons(weightKg, qty);
    const p = Number(tonPrice) || 0;
    if (tons <= 0 || p <= 0) return 0;
    return tons * p;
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

  /** 仅用于前端展示：将粗紫色 Emoji 乘号柔和渲染为纤细 ×（绝不修改原始数据） */
  function fmtSpecView(spec) {
    return String(spec ?? '').replace(/[\u2716\uFE0F]+/g, '×');
  }

  /** 智能规格归一化：空格、乘号、星号、井号等一律等价，支持多数字分词搜 */
  function normalizeSearchStr(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[\u2716\uFE0F×*xX#=\/—\-（）()，,、]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function matchItemSearch(item, rawKw) {
    const kw = String(rawKw || '').trim().toLowerCase();
    if (!kw) return true;
    const rawHay = `${item.name || ''} ${item.spec || ''}`.toLowerCase();
    if (rawHay.includes(kw)) return true;
    const normHay = normalizeSearchStr(rawHay);
    const tokens = normalizeSearchStr(kw).split(' ').filter(Boolean);
    if (tokens.length === 0) return true;
    return tokens.every((tk) => normHay.includes(tk) || rawHay.includes(tk));
  }

  /** 更新顶部云端状态灯 */
  function setSyncStatus(status, text) {
    const badge = $('syncBadge');
    const txt = $('syncText');
    if (!badge || !txt) return;
    badge.className = `sync-badge ${status}`;
    txt.textContent = text;
  }

  function refreshPendingBadge() {
    if (state.pendingOps.length > 0) {
      setSyncStatus('pending', `待同步(${state.pendingOps.length})`);
    }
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
    }, undoInfo ? 4800 : 2200);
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

  /* ==================== 本地缓存与离线待同步队列 ==================== */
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

  function saveLogsCache() {
    try {
      localStorage.setItem(STORAGE_KEY_LOGS, JSON.stringify(state.logs.slice(0, 200)));
    } catch {}
  }

  function loadLogsCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_LOGS);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) state.logs = arr;
    } catch {}
  }

  function savePendingOps(updateBadge = true) {
    try {
      localStorage.setItem(STORAGE_KEY_PENDING, JSON.stringify(state.pendingOps));
    } catch {}
    if (updateBadge) refreshPendingBadge();
  }

  function loadPendingOps() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_PENDING);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) state.pendingOps = arr;
    } catch {}
  }

  function enqueuePendingOp(op, updateBadge = true) {
    state.pendingOps.push({ ...op, queuedAt: Date.now() });
    savePendingOps(updateBadge);
  }

  function saveBillDraft() {
    try {
      localStorage.setItem(
        STORAGE_KEY_BILL,
        JSON.stringify({
          items: state.billItems,
          freight: state.billFreight,
          discount: state.billDiscount
        })
      );
    } catch {}
  }

  function loadBillDraft() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_BILL);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d && Array.isArray(d.items)) {
        state.billItems = d.items;
        state.billFreight = d.freight ?? '';
        state.billDiscount = d.discount ?? '';
      }
    } catch {}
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
      const err = new Error(`HTTP ${res.status}: ${errText}`);
      err.status = res.status;
      throw err;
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

  /** 执行单条同步操作（供实时提交和离线队列补传共用） */
  async function execCloudOp(op) {
    const now = new Date().toISOString();
    if (op.type === 'adjust_qty') {
      try {
        const res = await sbFetch('rpc/adjust_steel_qty', {
          method: 'POST',
          body: JSON.stringify({ p_id: op.id, p_delta: Number(op.delta) || 0 })
        });
        if (typeof res === 'number' && Number.isFinite(res)) {
          const item = state.items.find((i) => i.id === op.id);
          if (item) {
            item.qty = res;
            saveLocalCache();
          }
        }
        return true;
      } catch (err) {
        // 若云端函数不可用（404），兼容回退 PATCH 最终值
        if (err && err.status === 404 && Number.isFinite(Number(op.fallbackQty))) {
          await sbFetch(`steel_items?id=eq.${encodeURIComponent(op.id)}`, {
            method: 'PATCH',
            headers: { Prefer: 'return=minimal' },
            body: JSON.stringify({ qty: Number(op.fallbackQty), updated_at: now })
          });
          return true;
        }
        throw err;
      }
    }

    if (op.type === 'patch') {
      await sbFetch(`steel_items?id=eq.${encodeURIComponent(op.id)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ ...op.patch, updated_at: now })
      });
      return true;
    }

    if (op.type === 'upsert') {
      const it = op.item;
      await sbFetch('steel_items', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          id: it.id,
          name: it.name,
          spec: it.spec,
          weight: Number(it.weight) || 0,
          price: Number(it.price) || 0,
          qty: Number(it.qty) || 0,
          updated_at: now
        })
      });
      return true;
    }

    if (op.type === 'batch_upsert') {
      const payload = (op.items || []).map((it) => ({
        id: it.id,
        name: it.name,
        spec: it.spec,
        weight: Number(it.weight) || 0,
        price: Number(it.price) || 0,
        qty: Number(it.qty) || 0,
        updated_at: now
      }));
      if (payload.length > 0) {
        await sbFetch('steel_items', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(payload)
        });
      }
      return true;
    }

    if (op.type === 'delete') {
      await sbFetch(`steel_items?id=eq.${encodeURIComponent(op.id)}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' }
      });
      return true;
    }

    if (op.type === 'insert_log') {
      await sbFetch('stock_logs', {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
        body: JSON.stringify(op.log)
      });
      return true;
    }

    if (op.type === 'delete_log') {
      await sbFetch(`stock_logs?id=eq.${encodeURIComponent(op.id)}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' }
      });
      return true;
    }

    return true;
  }

  /** 共享单飞锁，确保多处触发补传时严格串行不重发、不提前放行拉取 */
  let activeFlushPromise = null;

  /** 顺序补传待同步队列（流水永久性 4xx 绝不阻塞核心库存上传） */
  async function flushPendingOps(silent = true) {
    if (!state.pin) return false;
    if (state.pendingOps.length === 0) return true;
    if (activeFlushPromise) return activeFlushPromise;

    state.isFlushing = true;
    const totalStart = state.pendingOps.length;
    activeFlushPromise = (async () => {
      try {
        while (state.pendingOps.length > 0) {
          const nextOp = state.pendingOps[0];
          setSyncStatus('syncing', state.pendingOps.length > 1 ? `同步(${state.pendingOps.length})` : '保存中');
          try {
            await execCloudOp(nextOp);
            state.pendingOps.shift();
            savePendingOps(false);
          } catch (err) {
            const status = err && Number(err.status);
            // 流水日志遇到非网络/非服务端永久性错误（如 400/403/404/422）时丢弃该条日志，绝不堵塞核心库存
            if (
              (nextOp.type === 'insert_log' || nextOp.type === 'delete_log') &&
              status >= 400 &&
              status < 500 &&
              status !== 408 &&
              status !== 429
            ) {
              console.warn('跳过异常流水条目，避免阻塞库存同步:', err);
              state.pendingOps.shift();
              savePendingOps(false);
              continue;
            }
            throw err;
          }
        }
        setSyncStatus('ok', '已同步');
        if (!silent && totalStart > 1) toast(`已将 ${totalStart} 笔改动全部同步到云端`);
        return true;
      } catch (err) {
        console.error('补传待同步队列失败:', err);
        refreshPendingBadge();
        return false;
      } finally {
        state.isFlushing = false;
        activeFlushPromise = null;
      }
    })();

    return activeFlushPromise;
  }

  /** 安全提交一项云端操作：先安全入队落盘，再走串行同步管线立即上传 */
  async function dispatchCloudOp(op, silentError = false) {
    if (!state.pin) return false;
    enqueuePendingOp(op, false);
    const ok = await flushPendingOps(true);
    if (!ok && !silentError) {
      toast('网络波动，已暂存本机，恢复网络自动补传');
    }
    return ok;
  }

  /** 记一笔出入库操作流水（本地立显 + 云端同步） */
  function recordStockLog({ item, action, delta, beforeQty, afterQty, note = '' }) {
    const log = {
      id: uid('lg'),
      item_id: item.id || '',
      name: item.name || '',
      spec: item.spec || '',
      action,
      delta: roundNum(delta, 4),
      before_qty: roundNum(beforeQty, 4),
      after_qty: roundNum(afterQty, 4),
      weight: roundNum(item.weight || 0, 4),
      price: roundNum(item.price || 0, 4),
      note: String(note || ''),
      created_at: new Date().toISOString()
    };
    state.logs.unshift(log);
    if (state.logs.length > 200) state.logs = state.logs.slice(0, 200);
    saveLogsCache();
    dispatchCloudOp({ type: 'insert_log', log }, true);
  }

  /** 从云端拉取最新库存（若存在未同步队列，优先补传，绝不覆盖本地未传改动） */
  async function pullFromCloud(silent = false) {
    if (!state.pin || state.isPulling) return;
    state.isPulling = true;
    try {
      if (state.pendingOps.length > 0) {
        const flushed = await flushPendingOps(silent);
        if (!flushed) {
          if (!silent) toast(`尚有 ${state.pendingOps.length} 笔改动待联网补传`);
          return;
        }
      }
      if (!silent) setSyncStatus('syncing', '同步中');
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
      if (state.pendingOps.length > 0) {
        refreshPendingBadge();
      } else {
        setSyncStatus('err', '离线');
      }
      if (!silent) toast('网络不佳，当前显示本地缓存');
    } finally {
      state.isPulling = false;
    }
  }

  /** 从云端拉取最近 200 条出入库流水 */
  async function pullLogsFromCloud(silent = true) {
    if (!state.pin) return;
    try {
      const rows = await sbFetch(
        'stock_logs?select=id,item_id,name,spec,action,delta,before_qty,after_qty,weight,price,note,created_at&order=created_at.desc&limit=200',
        { method: 'GET', cache: 'no-store' }
      );
      if (Array.isArray(rows)) {
        // 合并尚未上传的本地待传流水，并剔除本地待删的流水
        const pendingLogIds = new Set(
          state.pendingOps.filter((o) => o.type === 'insert_log').map((o) => o.log.id)
        );
        const pendingDeleteIds = new Set(
          state.pendingOps.filter((o) => o.type === 'delete_log').map((o) => o.id)
        );
        const pendingLogs = state.logs.filter((l) => pendingLogIds.has(l.id) && !pendingDeleteIds.has(l.id));
        const seen = new Set(pendingLogs.map((l) => l.id));
        const merged = [...pendingLogs];
        for (const r of rows) {
          if (!seen.has(r.id) && !pendingDeleteIds.has(r.id)) {
            seen.add(r.id);
            merged.push({
              id: String(r.id),
              item_id: String(r.item_id || ''),
              name: String(r.name || ''),
              spec: String(r.spec || ''),
              action: String(r.action || 'set'),
              delta: Number(r.delta) || 0,
              before_qty: Number(r.before_qty) || 0,
              after_qty: Number(r.after_qty) || 0,
              weight: Number(r.weight) || 0,
              price: Number(r.price) || 0,
              note: String(r.note || ''),
              created_at: r.created_at || new Date().toISOString()
            });
          }
        }
        merged.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        state.logs = merged.slice(0, 200);
        saveLogsCache();
        renderLogsModal();
      }
    } catch (err) {
      console.error('拉取流水失败:', err);
      if (!silent) toast('流水刷新失败，显示本地记录');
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
      state.pendingOps = state.pendingOps.filter((o) => o.type === 'insert_log');
      savePendingOps();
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
        loadLogsCache();
        loadPendingOps();
        render();
        await pullFromCloud(false);
        pullLogsFromCloud(true);
        startAutoSync();
        return true;
      }
      localStorage.removeItem(STORAGE_KEY_PIN);
      showPinGate('口令不对，请重新输入');
      return false;
    } catch {
      if (silent && localStorage.getItem(STORAGE_KEY_PIN) === cleanPin) {
        state.pin = cleanPin;
        hidePinGate();
        loadLocalCache();
        loadLogsCache();
        loadPendingOps();
        render();
        if (state.pendingOps.length > 0) refreshPendingBadge();
        else setSyncStatus('err', '离线');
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

  /* ==================== 主页面渲染与筛选 ==================== */
  function runUndo() {
    const u = state.lastUndo;
    if (!u) return;
    const item = state.items.find((i) => i.id === u.id);
    if (item) {
      const curVal = Number(item[u.field]) || 0;
      item[u.field] = u.oldVal;
      saveLocalCache();
      render();
      if (u.field === 'qty' && Number.isFinite(Number(u.undoDelta)) && u.undoDelta !== 0) {
        dispatchCloudOp({
          type: 'adjust_qty',
          id: item.id,
          delta: u.undoDelta,
          fallbackQty: u.oldVal
        });
        recordStockLog({
          item,
          action: 'undo',
          delta: roundNum(u.oldVal - curVal, 4),
          beforeQty: curVal,
          afterQty: u.oldVal,
          note: '撤销上笔操作'
        });
      } else {
        dispatchCloudOp({ type: 'patch', id: item.id, patch: { [u.field]: u.oldVal } });
        if (u.field === 'qty') {
          recordStockLog({
            item,
            action: 'undo',
            delta: roundNum(u.oldVal - curVal, 4),
            beforeQty: curVal,
            afterQty: u.oldVal,
            note: '撤销上笔操作'
          });
        }
      }
    }
    state.lastUndo = null;
    toast(`已撤销：${u.label} 恢复为 ${fmtNum(u.oldVal)}`);
  }

  function renderNameChips() {
    const wrap = $('nameChips');
    const uniqueNames = Array.from(new Set(sortItemsByPinyin(state.items).map((i) => i.name).filter(Boolean)));
    const lowCount = state.items.filter((i) => (Number(i.qty) || 0) <= LOW_STOCK_LIMIT).length;

    if (
      state.selectedName !== '全部' &&
      state.selectedName !== CHIP_LOW_STOCK &&
      !uniqueNames.includes(state.selectedName)
    ) {
      state.selectedName = '全部';
    }

    const parts = [
      `<button type="button" class="name-chip ${state.selectedName === '全部' ? 'active' : ''}" data-name="全部">全部</button>`,
      `<button type="button" class="name-chip chip-low ${state.selectedName === CHIP_LOW_STOCK ? 'active' : ''}" data-name="${CHIP_LOW_STOCK}"><span class="low-dot"></span>缺/少货 ${lowCount}</button>`
    ];
    for (const name of uniqueNames) {
      parts.push(
        `<button type="button" class="name-chip ${state.selectedName === name ? 'active' : ''}" data-name="${esc(name)}">${esc(name)}</button>`
      );
    }
    wrap.innerHTML = parts.join('');
  }

  function getFiltered() {
    const matched = state.items.filter((i) => {
      if (state.selectedName === CHIP_LOW_STOCK) {
        if ((Number(i.qty) || 0) > LOW_STOCK_LIMIT) return false;
      } else if (state.selectedName !== '全部' && i.name !== state.selectedName) {
        return false;
      }
      return matchItemSearch(i, state.search);
    });

    if (state.selectedName === CHIP_LOW_STOCK) {
      return [...matched].sort((a, b) => {
        const qa = Number(a.qty) || 0;
        const qb = Number(b.qty) || 0;
        if (qa !== qb) return qa - qb;
        const la = getFirstPinyinLetter(a.name);
        const lb = getFirstPinyinLetter(b.name);
        if (la !== lb) return la < lb ? -1 : 1;
        return zhCompare(a.spec || '', b.spec || '');
      });
    }
    return sortItemsByPinyin(matched);
  }

  function render() {
    renderNameChips();
    const list = getFiltered();
    const tbody = $('tableBody');
    const empty = $('emptyTip');

    let sumTons = 0;
    let sumQty = 0;
    let sumAmount = 0;
    for (const item of list) {
      const w = Number(item.weight) || 0;
      const p = Number(item.price) || 0;
      const q = Number(item.qty) || 0;
      sumTons += calcTotalTons(w, q);
      sumQty += q;
      sumAmount += calcLineAmount(w, p, q);
    }

    $('totalRows').textContent = String(list.length);
    $('totalWeight').textContent = `${fmtTons(sumTons)}吨`;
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
        const weightNum = Number(item.weight) || 0;
        const priceNum = Number(item.price) || 0;
        const qtyNum = Number(item.qty) || 0;
        const weightStr = fmtNum(weightNum);
        const priceStr = fmtNum(priceNum);
        const qtyStr = fmtNum(qtyNum);
        const qtyStateClass = qtyNum <= 0 ? 'is-zero' : qtyNum <= LOW_STOCK_LIMIT ? 'is-low' : '';
        return `
          <tr data-id="${esc(item.id)}">
            <td class="cell-info" data-act="edit" data-id="${esc(item.id)}">
              <div class="info-name">${esc(item.name)}</div>
              <div class="info-spec">${esc(fmtSpecView(item.spec))}</div>
            </td>
            <td class="cell-num-td">
              <button type="button" class="num-pill weight-pill ${weightNum <= 0 ? 'is-empty' : ''} ${lenClass(weightStr)}" data-act="weight" data-id="${esc(item.id)}">${weightStr}</button>
            </td>
            <td class="cell-num-td">
              <button type="button" class="num-pill price-pill ${priceNum <= 0 ? 'is-empty' : ''} ${lenClass(priceStr)}" data-act="price" data-id="${esc(item.id)}">${priceStr}</button>
            </td>
            <td class="cell-num-td">
              <button type="button" class="num-pill qty-pill ${qtyStateClass} ${lenClass(qtyStr)}" data-act="qty" data-id="${esc(item.id)}">${qtyStr}</button>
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

  /* ==================== 弹窗1~4：单行数量/吨价/单重/整行编辑 ==================== */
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
      input.placeholder = '输入减掉的数量（拉走多少支）';
      opEl.textContent = '−';
      opEl.className = 'pv-op';
      submitBtn.textContent = '确认减货';
      quickGrid.style.display = 'grid';
    } else if (state.qtyMode === 'add') {
      input.placeholder = '输入增加的数量（进货多少支）';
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
    let calcCount = val;

    if (state.qtyMode === 'sub') {
      deltaEl.textContent = fmtNum(val);
      if (val > cur) isWarn = true;
      next = Math.max(0, cur - val);
      calcCount = val;
    } else if (state.qtyMode === 'add') {
      deltaEl.textContent = fmtNum(val);
      next = cur + val;
      calcCount = val;
    } else {
      deltaEl.textContent = '改为';
      next = Number.isFinite(raw) && raw >= 0 ? raw : cur;
      calcCount = next;
    }

    resEl.textContent = isWarn ? '0 (不足归零)' : fmtNum(next);
    resEl.classList.toggle('is-warn', isWarn);

    // 实时换算折合吨数、总金额与单支参考价
    const metaEl = $('qtyCalcMeta');
    const w = Number(item.weight) || 0;
    const p = Number(item.price) || 0;
    const unitPrice = calcUnitPrice(w, p);
    const labelPrefix = state.qtyMode === 'set' ? '改后总计' : '本次折合';

    if (w > 0 && p > 0) {
      const tons = calcTotalTons(w, calcCount);
      const amt = calcLineAmount(w, p, calcCount);
      metaEl.textContent =
        calcCount > 0
          ? `${labelPrefix} ${fmtTons(tons)} 吨 · 约 ¥${fmtMoney(amt)}（单支 ¥${fmtNum(unitPrice)}）`
          : `单重 ${fmtNum(w)} kg · 吨价 ${fmtNum(p)} 元/吨（单支约 ¥${fmtNum(unitPrice)}）`;
    } else if (w > 0) {
      const tons = calcTotalTons(w, calcCount);
      metaEl.textContent =
        calcCount > 0
          ? `${labelPrefix} ${fmtTons(tons)} 吨（单重 ${fmtNum(w)} kg，未填吨价）`
          : `单重 ${fmtNum(w)} kg/支（填入吨价可自动算支价与总额）`;
    } else if (p > 0) {
      metaEl.textContent = `吨价 ${fmtNum(p)} 元/吨（填入单重后可自动算支价与总金额）`;
    } else {
      metaEl.textContent = '';
    }
  }

  function openQtyModal(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    state.editingQtyId = id;
    $('qtyModalTitle').textContent = `${item.name}（${fmtSpecView(item.spec)}）`;
    $('qtyInput').value = state.qtyMode === 'set' ? fmtNum(item.qty) : '';
    updateQtyModalUI();
    openModal('qtyModal');
    setTimeout(() => {
      $('qtyInput').focus();
      if (state.qtyMode === 'set') $('qtyInput').select();
    }, 80);
  }

  function updatePricePreview() {
    const item = state.items.find((i) => i.id === state.editingPriceId);
    if (!item) return;
    const w = Number(item.weight) || 0;
    const p = parseFloat($('priceInput').value);
    const priceVal = Number.isFinite(p) && p >= 0 ? p : 0;
    const el = $('priceUnitPreview');
    if (w > 0 && priceVal > 0) {
      const up = calcUnitPrice(w, priceVal);
      const totalVal = calcLineAmount(w, priceVal, item.qty);
      el.textContent = `单重 ${fmtNum(w)} kg → 单支约 ¥${fmtNum(up)} · 当前库存货值 ¥${fmtMoney(totalVal)}`;
    } else if (w > 0) {
      el.textContent = `单重 ${fmtNum(w)} kg/支，输入吨价实时换算单支价`;
    } else {
      el.textContent = '单价为每吨价格（元/吨）；填入单重后可自动换算单支价';
    }
  }

  function openPriceModal(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    state.editingPriceId = id;
    $('priceModalTitle').textContent = `改吨价：${item.name}（${fmtSpecView(item.spec)}）`;
    $('priceCurrentText').textContent = fmtNum(item.price);
    $('priceInput').value = item.price ? fmtNum(item.price) : '';
    updatePricePreview();
    openModal('priceModal');
    setTimeout(() => {
      $('priceInput').focus();
      $('priceInput').select();
    }, 80);
  }

  function updateWeightPreview() {
    const item = state.items.find((i) => i.id === state.editingWeightId);
    if (!item) return;
    const w = parseFloat($('weightInput').value);
    const weightVal = Number.isFinite(w) && w >= 0 ? w : 0;
    const el = $('weightCalcPreview');
    const tons = calcTotalTons(weightVal, item.qty);
    const up = calcUnitPrice(weightVal, item.price);
    if (weightVal > 0) {
      const pricePart = up > 0 ? `单支约 ¥${fmtNum(up)} · ` : '';
      el.textContent = `${pricePart}现有 ${fmtNum(item.qty)} 支合计 ${fmtTons(tons)} 吨`;
    } else {
      el.textContent = '填入单支公斤数(kg)，底部总重与总货值将自动联动核算';
    }
  }

  function openWeightModal(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    state.editingWeightId = id;
    $('weightModalTitle').textContent = `改单重：${item.name}（${fmtSpecView(item.spec)}）`;
    $('weightCurrentText').textContent = fmtNum(item.weight);
    $('weightInput').value = item.weight ? fmtNum(item.weight) : '';
    updateWeightPreview();
    openModal('weightModal');
    setTimeout(() => {
      $('weightInput').focus();
      $('weightInput').select();
    }, 80);
  }

  function updateItemModalPreview() {
    const w = parseFloat($('fieldWeight').value) || 0;
    const p = parseFloat($('fieldPrice').value) || 0;
    const q = parseFloat($('fieldQty').value) || 0;
    const el = $('itemCalcPreview');
    if (w > 0 || p > 0) {
      const parts = [];
      if (w > 0 && p > 0) parts.push(`单支 ¥${fmtNum(calcUnitPrice(w, p))}`);
      if (w > 0 && q > 0) parts.push(`总重 ${fmtTons(calcTotalTons(w, q))} 吨`);
      if (w > 0 && p > 0 && q > 0) parts.push(`货值 ¥${fmtMoney(calcLineAmount(w, p, q))}`);
      el.textContent = parts.join(' · ');
    } else {
      el.textContent = '';
    }
  }

  function openItemModal(id = null) {
    const item = id ? state.items.find((i) => i.id === id) : null;
    const defaultName =
      state.selectedName !== '全部' && state.selectedName !== CHIP_LOW_STOCK ? state.selectedName : '';
    $('itemModalTitle').textContent = item ? '修改钢材记录' : '新增钢材';
    $('editId').value = item ? item.id : '';
    $('fieldName').value = item ? item.name : defaultName;
    $('fieldSpec').value = item ? item.spec : '';
    $('fieldWeight').value = item && item.weight ? fmtNum(item.weight) : '';
    $('fieldPrice').value = item && item.price ? fmtNum(item.price) : '';
    $('fieldQty').value = item ? fmtNum(item.qty) : '';
    $('btnDelete').style.display = item ? 'inline-block' : 'none';
    updateItemModalPreview();
    openModal('itemModal');
    setTimeout(() => (item || !defaultName ? $('fieldName') : $('fieldSpec')).focus(), 80);
  }

  /* ==================== 弹窗5：按品名批量改吨价 ==================== */
  function getBatchTargetItems() {
    const targetName = $('batchNameSelect').value;
    const skipZero = $('batchSkipZero').checked;
    return state.items.filter((i) => {
      if (targetName !== '__ALL__' && i.name !== targetName) return false;
      if (state.batchMode !== 'set' && skipZero && (Number(i.price) || 0) <= 0) return false;
      return true;
    });
  }

  function calcBatchNextPrice(oldPrice, val) {
    if (state.batchMode === 'add') return roundNum((Number(oldPrice) || 0) + val, 2);
    if (state.batchMode === 'sub') return Math.max(0, roundNum((Number(oldPrice) || 0) - val, 2));
    return roundNum(val, 2);
  }

  function updateBatchPriceUI() {
    document.querySelectorAll('#batchModeBar .mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.batchMode);
    });
    const input = $('batchPriceInput');
    const submitBtn = $('batchSubmitBtn');
    const skipWrap = $('batchSkipZeroWrap');
    const quickWrap = $('batchQuickGrid');

    submitBtn.className = `btn-save mode-${state.batchMode}`;
    if (state.batchMode === 'add') {
      input.placeholder = '输入上涨金额（元/吨）';
      submitBtn.textContent = '确认批量涨价';
      skipWrap.style.display = 'inline-flex';
      quickWrap.style.display = 'grid';
    } else if (state.batchMode === 'sub') {
      input.placeholder = '输入下调金额（元/吨）';
      submitBtn.textContent = '确认批量降价';
      skipWrap.style.display = 'inline-flex';
      quickWrap.style.display = 'grid';
    } else {
      input.placeholder = '输入统一吨价（元/吨）';
      submitBtn.textContent = '确认统一设价';
      skipWrap.style.display = 'none';
      quickWrap.style.display = 'none';
    }
    updateBatchPreview();
  }

  function updateBatchPreview() {
    const targets = getBatchTargetItems();
    const raw = parseFloat($('batchPriceInput').value);
    const val = Number.isFinite(raw) && raw >= 0 ? raw : null;
    const el = $('batchPreview');

    if (targets.length === 0) {
      el.textContent =
        state.batchMode !== 'set' && $('batchSkipZero').checked
          ? '当前所选品名下没有已填吨价的记录（可取消勾选“跳过0元”或改用“统一设为”）'
          : '当前所选品名下没有钢材记录';
      return;
    }
    if (val === null) {
      el.textContent = `已选中 ${targets.length} 条记录，请输入金额查看调价预览`;
      return;
    }
    const samples = targets.slice(0, 2).map((it) => {
      const nextP = calcBatchNextPrice(it.price, val);
      return `${it.name} ${it.spec}：${fmtNum(it.price)} → ${fmtNum(nextP)}`;
    });
    el.textContent = `将批量调整 ${targets.length} 条（例：${samples.join('；')}）`;
  }

  function openBatchPriceModal() {
    const select = $('batchNameSelect');
    const counts = new Map();
    for (const it of sortItemsByPinyin(state.items)) {
      if (!it.name) continue;
      counts.set(it.name, (counts.get(it.name) || 0) + 1);
    }
    const opts = [`<option value="__ALL__">全部钢材（共 ${state.items.length} 条）</option>`];
    for (const [name, cnt] of counts.entries()) {
      opts.push(`<option value="${esc(name)}">${esc(name)}（${cnt} 条）</option>`);
    }
    select.innerHTML = opts.join('');
    if (state.selectedName !== '全部' && state.selectedName !== CHIP_LOW_STOCK && counts.has(state.selectedName)) {
      select.value = state.selectedName;
    } else {
      select.value = '__ALL__';
    }
    $('batchPriceInput').value = '';
    updateBatchPriceUI();
    closeModal('moreModal');
    openModal('batchPriceModal');
    setTimeout(() => $('batchPriceInput').focus(), 80);
  }

  /* ==================== 弹窗6：出入库操作流水记录 ==================== */
  function formatLogTime(isoStr) {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (d.toDateString() === yest.toDateString()) return `昨天 ${hm}`;
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }

  function getFilteredLogs() {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const sevenDaysAgo = startOfToday - 6 * 86400000;

    return state.logs.filter((lg) => {
      const ts = new Date(lg.created_at).getTime();
      if (state.logRange === 'today' && ts < startOfToday) return false;
      if (state.logRange === '7d' && ts < sevenDaysAgo) return false;
      const delta = Number(lg.delta) || 0;
      if (state.logType === 'out' && delta >= 0) return false;
      if (state.logType === 'in' && delta <= 0) return false;
      return true;
    });
  }

  function renderLogsModal() {
    const list = getFilteredLogs();
    let outCount = 0;
    let outQty = 0;
    let outTons = 0;
    let outAmt = 0;
    let inCount = 0;
    let inQty = 0;
    let inTons = 0;

    for (const lg of list) {
      const d = Number(lg.delta) || 0;
      const w = Number(lg.weight) || 0;
      const p = Number(lg.price) || 0;
      if (d < 0) {
        const absQ = Math.abs(d);
        outCount += 1;
        outQty += absQ;
        outTons += calcTotalTons(w, absQ);
        outAmt += calcLineAmount(w, p, absQ);
      } else if (d > 0) {
        inCount += 1;
        inQty += d;
        inTons += calcTotalTons(w, d);
      }
    }

    $('logSummary').innerHTML = `
      <div class="log-sum-card is-out">
        <div class="log-sum-title">出库合计（${outCount} 笔）</div>
        <div class="log-sum-main">−${fmtNum(outQty)} 支 · ${fmtTons(outTons)} 吨</div>
        <div class="log-sum-sub">货值约 ¥${fmtMoney(outAmt)}</div>
      </div>
      <div class="log-sum-card is-in">
        <div class="log-sum-title">入库合计（${inCount} 笔）</div>
        <div class="log-sum-main">+${fmtNum(inQty)} 支 · ${fmtTons(inTons)} 吨</div>
        <div class="log-sum-sub">已同步云端流水</div>
      </div>
    `;

    const listEl = $('logList');
    if (list.length === 0) {
      listEl.innerHTML = '<div class="bill-empty">当前筛选范围内暂无出入库记录<br/>每次加减库存或开单扣库都会自动记录在这里</div>';
      return;
    }

    listEl.innerHTML = list
      .map((lg) => {
        const d = Number(lg.delta) || 0;
        const absQ = Math.abs(d);
        const cls = d < 0 ? 'out' : d > 0 ? 'in' : 'set';
        const actionTag =
          lg.action === 'bill_sub'
            ? '开单出库 '
            : lg.action === 'undo'
            ? '撤销 '
            : lg.action === 'set'
            ? '盘点改数 '
            : '';
        const badgeText = d < 0 ? `${actionTag}−${fmtNum(absQ)}支` : d > 0 ? `${actionTag}+${fmtNum(d)}支` : `${actionTag}无变动`;
        const tons = calcTotalTons(lg.weight, absQ);
        const amt = calcLineAmount(lg.weight, lg.price, absQ);
        const extraParts = [];
        if (tons > 0) extraParts.push(`${fmtTons(tons)}吨`);
        if (amt > 0) extraParts.push(`¥${fmtMoney(amt)}`);
        return `
          <div class="log-item">
            <div class="log-top">
              <div class="log-name">${esc(lg.name)} ${esc(fmtSpecView(lg.spec))}</div>
              <span class="log-badge ${cls}">${esc(badgeText)}</span>
            </div>
            <div class="log-mid">
              <span>${esc(formatLogTime(lg.created_at))} · 库存 ${fmtNum(lg.before_qty)} → ${fmtNum(lg.after_qty)}</span>
              <div class="log-mid-right">
                ${extraParts.length ? `<span class="log-money">${esc(extraParts.join(' · '))}</span>` : ''}
                <button type="button" class="log-del-btn" data-log-del="${esc(lg.id)}">删除</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  /** 删除单条出入库流水记录（仅删操作历史，不影响库存数量） */
  function deleteStockLog(logId) {
    const target = state.logs.find((l) => l.id === logId);
    if (!target) return;
    const d = Number(target.delta) || 0;
    const deltaText = d < 0 ? `−${fmtNum(Math.abs(d))}支` : d > 0 ? `+${fmtNum(d)}支` : '无变动';
    const ok = confirm(
      `确定删除这条记录吗？\n「${target.name} ${fmtSpecView(target.spec)}  ${deltaText}」\n（仅删除操作历史，不影响当前库存数量）`
    );
    if (!ok) return;

    state.logs = state.logs.filter((l) => l.id !== logId);
    saveLogsCache();
    renderLogsModal();

    // 若该流水尚未传至云端，先从待传队列剔除，避免先增后删多余请求
    const hadUnsentInsert = state.pendingOps.some((o) => o.type === 'insert_log' && o.log && o.log.id === logId);
    if (hadUnsentInsert) {
      state.pendingOps = state.pendingOps.filter((o) => !(o.type === 'insert_log' && o.log && o.log.id === logId));
      savePendingOps(false);
    }

    dispatchCloudOp({ type: 'delete_log', id: logId });
    toast('已删除该条记录');
  }

  async function copyLogsText() {
    const list = getFilteredLogs();
    if (list.length === 0) return toast('当前没有流水可复制');
    const rangeName = state.logRange === 'today' ? '今日' : state.logRange === '7d' ? '近7天' : '全部';
    const lines = list.map((lg, idx) => {
      const d = Number(lg.delta) || 0;
      const absQ = Math.abs(d);
      const sign = d < 0 ? `出库-${fmtNum(absQ)}支` : d > 0 ? `入库+${fmtNum(d)}支` : '改数';
      const tons = calcTotalTons(lg.weight, absQ);
      const amt = calcLineAmount(lg.weight, lg.price, absQ);
      const tPart = tons > 0 ? ` ${fmtTons(tons)}吨` : '';
      const aPart = amt > 0 ? ` ¥${fmtMoney(amt)}` : '';
      return `${idx + 1}. [${formatLogTime(lg.created_at)}] ${lg.name} ${lg.spec} ${sign}${tPart}${aPart} (余${fmtNum(lg.after_qty)})`;
    });
    const text = `【钢材出入库记录 · ${rangeName}】\n${lines.join('\n')}`;
    await writeClipboard(text);
    toast('已复制流水记录，可直接发微信');
  }

  /* ==================== 弹窗7：三合一算账工具箱 ==================== */
  function switchCalcTab(tab) {
    state.calcTab = tab;
    document.querySelectorAll('#calcTabBar .calc-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    $('calcPaneBill').classList.toggle('active', tab === 'bill');
    $('calcPaneStd').classList.toggle('active', tab === 'std');
    $('calcPaneTheory').classList.toggle('active', tab === 'theory');
    if (tab === 'bill') {
      populateBillNameFilter();
      renderBillList();
    } else if (tab === 'theory') {
      renderTheoryFields();
      calcTheoryWeight();
    }
  }

  function openCalcModal(tab = 'bill') {
    switchCalcTab(tab);
    openModal('calcModal');
  }

  /* ---------- Tab 1: 开单算账 ---------- */
  function populateBillNameFilter() {
    const sel = $('billNameFilter');
    const prev = sel.value || '全部';
    const names = Array.from(new Set(sortItemsByPinyin(state.items).map((i) => i.name).filter(Boolean)));
    sel.innerHTML =
      '<option value="全部">全部品名</option>' +
      names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    sel.value = names.includes(prev) ? prev : '全部';
  }

  function renderBillSearchResults() {
    const kw = $('billSearchInput').value.trim();
    const filterName = $('billNameFilter').value;
    const box = $('billSearchResults');
    if (!kw && filterName === '全部') {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }
    const matched = sortItemsByPinyin(
      state.items.filter((i) => {
        if (filterName !== '全部' && i.name !== filterName) return false;
        return matchItemSearch(i, kw);
      })
    ).slice(0, 30);

    if (matched.length === 0) {
      box.style.display = 'block';
      box.innerHTML = '<div class="bill-res-item"><span class="bill-res-sub">没有匹配的库存钢材，可点右侧「＋手填」</span></div>';
      return;
    }

    box.style.display = 'block';
    box.innerHTML = matched
      .map(
        (it) => `
          <div class="bill-res-item" data-pick-id="${esc(it.id)}">
            <div class="bill-res-info">
              <div class="bill-res-name">${esc(it.name)} ${esc(fmtSpecView(it.spec))}</div>
              <div class="bill-res-sub">单重:${fmtNum(it.weight)}kg · 吨价:${fmtNum(it.price)}元 · 库存:${fmtNum(it.qty)}支</div>
            </div>
            <span class="bill-res-add">＋加入</span>
          </div>
        `
      )
      .join('');
  }

  function addStockItemToBill(stockId) {
    const item = state.items.find((i) => i.id === stockId);
    if (!item) return;
    const existing = state.billItems.find((b) => b.stockId === stockId);
    if (existing) {
      existing.qty = roundNum((Number(existing.qty) || 0) + 1, 2);
      toast(`「${item.name} ${item.spec}」数量已 +1`);
    } else {
      state.billItems.push({
        bid: uid('b'),
        stockId: item.id,
        name: `${item.name} ${fmtSpecView(item.spec)}`,
        byTon: false,
        qty: 1,
        weight: Number(item.weight) || 0,
        price: Number(item.price) || 0
      });
    }
    $('billSearchInput').value = '';
    $('billSearchResults').style.display = 'none';
    saveBillDraft();
    renderBillList();
  }

  function addManualItemToBill(preset = {}) {
    state.billItems.push({
      bid: uid('b'),
      stockId: null,
      name: preset.name || '临时钢材',
      byTon: Boolean(preset.byTon),
      qty: preset.qty ?? 1,
      weight: preset.weight ?? 0,
      price: preset.price ?? 0
    });
    saveBillDraft();
    renderBillList();
  }

  function getBillRowMetrics(row) {
    const q = Number(row.qty) || 0;
    const w = Number(row.weight) || 0;
    const p = Number(row.price) || 0;
    if (row.byTon) {
      const tons = Math.max(0, q);
      const amt = tons * Math.max(0, p);
      return { tons, amt, unitPrice: 0 };
    }
    return {
      tons: calcTotalTons(w, q),
      amt: calcLineAmount(w, p, q),
      unitPrice: calcUnitPrice(w, p)
    };
  }

  function buildBillRowFootHtml(row) {
    const { tons, amt, unitPrice } = getBillRowMetrics(row);
    const stock = row.stockId ? state.items.find((i) => i.id === row.stockId) : null;
    const leftParts = [];
    if (row.byTon) {
      leftParts.push(`按吨计价 · ${fmtTons(tons)} 吨`);
    } else {
      if (unitPrice > 0) leftParts.push(`单支 ¥${fmtNum(unitPrice)}`);
      if (tons > 0) leftParts.push(`小计 ${fmtTons(tons)} 吨`);
      if ((Number(row.weight) || 0) <= 0) {
        leftParts.push('<span class="bill-warn">请填单重(kg)</span>');
      }
      if (stock) {
        const curQty = Number(stock.qty) || 0;
        const needQty = Number(row.qty) || 0;
        if (needQty > curQty) {
          leftParts.push(`<span class="bill-warn">超库存(剩${fmtNum(curQty)})</span>`);
        } else {
          leftParts.push(`库存 ${fmtNum(curQty)}支`);
        }
      }
    }
    return `
      <span>${leftParts.join(' · ')}</span>
      <span class="bill-sub-money">¥${fmtMoney(amt)}</span>
    `;
  }

  function updateBillTotals() {
    let totalPieces = 0;
    let totalTons = 0;
    let goodsAmount = 0;
    for (const row of state.billItems) {
      const { tons, amt } = getBillRowMetrics(row);
      if (!row.byTon) totalPieces += Number(row.qty) || 0;
      totalTons += tons;
      goodsAmount += amt;
    }
    const freight = Math.max(0, parseFloat(state.billFreight) || 0);
    const discount = Math.max(0, parseFloat(state.billDiscount) || 0);
    const finalAmt = Math.max(0, goodsAmount + freight - discount);

    $('billTotalCount').textContent = `${state.billItems.length}款 · ${fmtNum(totalPieces)}支`;
    $('billTotalTons').textContent = `${fmtTons(totalTons)}吨`;
    $('billTotalAmount').textContent = `¥${fmtMoney(finalAmt)}`;
  }

  function renderBillList() {
    $('billFreight').value = state.billFreight;
    $('billDiscount').value = state.billDiscount;
    const listEl = $('billItemsList');

    if (state.billItems.length === 0) {
      listEl.innerHTML =
        '<div class="bill-empty">在上方选品名或搜规格加入钢材，也可点「＋手填」<br/>自动算单支价、整车总吨数与应收总额（不改库存原价）</div>';
      updateBillTotals();
      return;
    }

    listEl.innerHTML = state.billItems
      .map((row) => {
        const isStock = Boolean(row.stockId);
        const inputsHtml = row.byTon
          ? `
            <div class="bill-inputs by-ton">
              <label class="mini-field">
                <span>过磅重量(吨)</span>
                <input type="number" step="any" min="0" inputmode="decimal" data-bfield="qty" data-bid="${esc(row.bid)}" value="${row.qty === '' ? '' : fmtNum(row.qty, 3)}" />
              </label>
              <label class="mini-field">
                <span>报吨价(元/吨)</span>
                <input type="number" step="any" min="0" inputmode="decimal" data-bfield="price" data-bid="${esc(row.bid)}" value="${row.price === '' ? '' : fmtNum(row.price)}" />
              </label>
            </div>
          `
          : `
            <div class="bill-inputs">
              <label class="mini-field">
                <span>支数</span>
                <input type="number" step="any" min="0" inputmode="decimal" data-bfield="qty" data-bid="${esc(row.bid)}" value="${row.qty === '' ? '' : fmtNum(row.qty)}" />
              </label>
              <label class="mini-field">
                <span>单重(kg)</span>
                <input type="number" step="any" min="0" inputmode="decimal" data-bfield="weight" data-bid="${esc(row.bid)}" value="${row.weight === '' ? '' : fmtNum(row.weight)}" />
              </label>
              <label class="mini-field">
                <span>报吨价(元)</span>
                <input type="number" step="any" min="0" inputmode="decimal" data-bfield="price" data-bid="${esc(row.bid)}" value="${row.price === '' ? '' : fmtNum(row.price)}" />
              </label>
            </div>
          `;
        return `
          <div class="bill-card" data-bid="${esc(row.bid)}">
            <div class="bill-card-head">
              <div class="bill-card-title">
                <span class="bill-tag ${isStock ? 'stock' : 'manual'}">${isStock ? '库存' : '临时'}</span>
                ${
                  isStock
                    ? `<span class="bill-name-text">${esc(row.name)}</span>`
                    : `<input type="text" class="bill-name-input" data-bfield="name" data-bid="${esc(row.bid)}" value="${esc(row.name)}" placeholder="品名规格" />`
                }
              </div>
              ${
                !isStock
                  ? `<button type="button" class="bill-mode-toggle" data-btoggle="${esc(row.bid)}">${row.byTon ? '切按支' : '切按吨'}</button>`
                  : ''
              }
              <button type="button" class="bill-del-btn" data-bdel="${esc(row.bid)}" aria-label="移除">✕</button>
            </div>
            ${inputsHtml}
            <div class="bill-card-foot" data-bfoot="${esc(row.bid)}">${buildBillRowFootHtml(row)}</div>
          </div>
        `;
      })
      .join('');
    updateBillTotals();
  }

  async function copyBillQuote() {
    if (state.billItems.length === 0) return toast('请先添加要报价的钢材');
    let totalPieces = 0;
    let totalTons = 0;
    let goodsAmount = 0;

    const lines = state.billItems.map((row, idx) => {
      const { tons, amt, unitPrice } = getBillRowMetrics(row);
      totalTons += tons;
      goodsAmount += amt;
      if (row.byTon) {
        return `${idx + 1}. ${row.name}：${fmtTons(tons)}吨 × ${fmtNum(row.price)}元/吨 = ¥${fmtMoney(amt)}`;
      }
      totalPieces += Number(row.qty) || 0;
      const upStr = unitPrice > 0 ? `（约¥${fmtNum(unitPrice)}/支）` : '';
      return `${idx + 1}. ${row.name}：${fmtNum(row.qty)}支 × ${fmtNum(row.weight)}kg = ${fmtTons(tons)}吨，${fmtNum(row.price)}元/吨${upStr}，小计 ¥${fmtMoney(amt)}`;
    });

    const freight = Math.max(0, parseFloat(state.billFreight) || 0);
    const discount = Math.max(0, parseFloat(state.billDiscount) || 0);
    const finalAmt = Math.max(0, goodsAmount + freight - discount);

    const extras = [];
    if (freight > 0) extras.push(`运费/装卸：+¥${fmtMoney(freight)}`);
    if (discount > 0) extras.push(`优惠/抹零：-¥${fmtMoney(discount)}`);

    const dateStr = new Date().toLocaleDateString('zh-CN');
    const text = [
      `【钢材报价 / 发货明细】(${dateStr})`,
      ...lines,
      '----------------',
      `货品合计：${state.billItems.length}款 ${fmtNum(totalPieces)}支 · 总重 ${fmtTons(totalTons)} 吨`,
      ...extras,
      `应收总额：¥${fmtMoney(finalAmt)}`
    ].join('\n');

    await writeClipboard(text);
    toast('已复制报价单，可直接发微信');
  }

  async function deductBillFromStock() {
    const stockRows = state.billItems.filter((r) => r.stockId && (Number(r.qty) || 0) > 0);
    if (stockRows.length === 0) {
      return toast('清单里没有关联库存的钢材可扣减');
    }
    const previewLines = [];
    const actions = [];
    for (const row of stockRows) {
      const item = state.items.find((i) => i.id === row.stockId);
      if (!item) continue;
      const cut = Number(row.qty) || 0;
      const oldQty = Number(item.qty) || 0;
      const nextQty = Math.max(0, roundNum(oldQty - cut, 4));
      previewLines.push(`• ${item.name} ${item.spec}：−${fmtNum(cut)} 支（${fmtNum(oldQty)} → ${fmtNum(nextQty)}）`);
      actions.push({ item, cut, oldQty, nextQty });
    }
    if (actions.length === 0) return toast('未找到对应库存记录');

    const ok = confirm(`确认按开单明细扣减以下 ${actions.length} 款库存吗？\n\n${previewLines.join('\n')}`);
    if (!ok) return;

    for (const act of actions) {
      act.item.qty = act.nextQty;
      dispatchCloudOp({
        type: 'adjust_qty',
        id: act.item.id,
        delta: -act.cut,
        fallbackQty: act.nextQty
      });
      recordStockLog({
        item: act.item,
        action: 'bill_sub',
        delta: -act.cut,
        beforeQty: act.oldQty,
        afterQty: act.nextQty,
        note: '开单一键出库'
      });
    }
    saveLocalCache();
    render();
    renderBillList();
    toast(`已一键扣减 ${actions.length} 款库存并记入出库流水`);
  }

  /* ---------- Tab 2: 普通计算器 + 单笔吨价速算 ---------- */
  let lastQuickTotal = 0;
  function updateQuickSteelBar() {
    const w = parseFloat($('quickW').value) || 0;
    const q = parseFloat($('quickQ').value) || 0;
    const p = parseFloat($('quickP').value) || 0;
    const resEl = $('quickSteelResult');
    const sendBtn = $('btnQuickSendToCalc');

    if (w <= 0 && q <= 0 && p <= 0) {
      resEl.textContent = '填入单重、支数、吨价自动换算';
      sendBtn.style.display = 'none';
      lastQuickTotal = 0;
      return;
    }

    const parts = [];
    const up = calcUnitPrice(w, p);
    const tons = calcTotalTons(w, q);
    const total = calcLineAmount(w, p, q);
    if (up > 0) parts.push(`单支 ¥${fmtNum(up)}`);
    if (tons > 0) parts.push(`总重 ${fmtTons(tons)}吨`);
    if (total > 0) parts.push(`总价 ¥${fmtMoney(total)}`);
    resEl.textContent = parts.length ? parts.join(' ｜ ') : '继续填写其他项自动算结果';

    if (total > 0 || up > 0) {
      lastQuickTotal = roundNum(total > 0 ? total : up, 2);
      sendBtn.style.display = 'inline-block';
    } else {
      lastQuickTotal = 0;
      sendBtn.style.display = 'none';
    }
  }

  /** 安全四则算式求值器（Shunting-yard 算法，绝不使用 eval） */
  function safeEvalArithmetic(exprStr) {
    const cleaned = String(exprStr || '')
      .replace(/×/g, '*')
      .replace(/÷/g, '/')
      .replace(/−/g, '-')
      .replace(/\s+/g, '');
    if (!cleaned) return 0;

    // 分词
    const tokens = [];
    let i = 0;
    while (i < cleaned.length) {
      const ch = cleaned[i];
      if ((ch >= '0' && ch <= '9') || ch === '.') {
        let numStr = '';
        let dots = 0;
        while (i < cleaned.length && ((cleaned[i] >= '0' && cleaned[i] <= '9') || cleaned[i] === '.')) {
          if (cleaned[i] === '.') dots += 1;
          if (dots > 1) throw new Error('bad number');
          numStr += cleaned[i];
          i += 1;
        }
        let val = parseFloat(numStr);
        if (!Number.isFinite(val)) throw new Error('bad number');
        if (cleaned[i] === '%') {
          val = val / 100;
          i += 1;
        }
        tokens.push({ type: 'num', val });
      } else if ('+-*/'.includes(ch)) {
        // 处理一元正负号
        const prev = tokens[tokens.length - 1];
        if ((ch === '-' || ch === '+') && (!prev || prev.type === 'op')) {
          let numStr = ch;
          i += 1;
          while (i < cleaned.length && ((cleaned[i] >= '0' && cleaned[i] <= '9') || cleaned[i] === '.')) {
            numStr += cleaned[i];
            i += 1;
          }
          if (numStr === '-' || numStr === '+') throw new Error('bad unary');
          let val = parseFloat(numStr);
          if (cleaned[i] === '%') {
            val = val / 100;
            i += 1;
          }
          tokens.push({ type: 'num', val });
        } else {
          tokens.push({ type: 'op', val: ch });
          i += 1;
        }
      } else if (ch === '%') {
        const prev = tokens[tokens.length - 1];
        if (prev && prev.type === 'num') prev.val = prev.val / 100;
        i += 1;
      } else {
        throw new Error('bad char');
      }
    }

    // 去除末尾悬挂运算符
    while (tokens.length > 0 && tokens[tokens.length - 1].type === 'op') {
      tokens.pop();
    }
    if (tokens.length === 0) return 0;

    const prec = { '+': 1, '-': 1, '*': 2, '/': 2 };
    const output = [];
    const ops = [];
    for (const tk of tokens) {
      if (tk.type === 'num') {
        output.push(tk.val);
      } else {
        while (ops.length > 0 && prec[ops[ops.length - 1]] >= prec[tk.val]) {
          output.push(ops.pop());
        }
        ops.push(tk.val);
      }
    }
    while (ops.length > 0) output.push(ops.pop());

    const stack = [];
    for (const tk of output) {
      if (typeof tk === 'number') {
        stack.push(tk);
      } else {
        const b = stack.pop();
        const a = stack.pop();
        if (a === undefined || b === undefined) throw new Error('syntax');
        if (tk === '+') stack.push(a + b);
        else if (tk === '-') stack.push(a - b);
        else if (tk === '*') stack.push(a * b);
        else if (tk === '/') {
          if (b === 0) throw new Error('div0');
          stack.push(a / b);
        }
      }
    }
    if (stack.length !== 1 || !Number.isFinite(stack[0])) throw new Error('syntax');
    return roundNum(stack[0], 6);
  }

  function formatExprPretty(expr) {
    return String(expr || '')
      .replace(/\*/g, '×')
      .replace(/\//g, '÷')
      .replace(/-/g, '−');
  }

  function updateStdScreen(previewVal = null) {
    $('stdExpr').textContent = formatExprPretty(state.stdExpr);
    if (previewVal !== null) {
      $('stdDisplay').textContent = String(previewVal);
      return;
    }
    if (!state.stdExpr) {
      $('stdDisplay').textContent = '0';
      return;
    }
    try {
      const val = safeEvalArithmetic(state.stdExpr);
      $('stdDisplay').textContent = fmtNum(val, 4);
    } catch {
      $('stdDisplay').textContent = formatExprPretty(state.stdExpr);
    }
  }

  function handleStdKey(key) {
    if (key === 'C') {
      state.stdExpr = '';
      state.stdJustEvaluated = false;
      updateStdScreen('0');
      return;
    }
    if (key === 'BS') {
      state.stdJustEvaluated = false;
      state.stdExpr = state.stdExpr.slice(0, -1);
      updateStdScreen();
      return;
    }
    if (key === '=') {
      if (!state.stdExpr) return;
      try {
        const res = safeEvalArithmetic(state.stdExpr);
        const resStr = fmtNum(res, 4);
        $('stdExpr').textContent = `${formatExprPretty(state.stdExpr)} =`;
        $('stdDisplay').textContent = resStr;
        state.stdExpr = resStr;
        state.stdJustEvaluated = true;
      } catch (err) {
        $('stdDisplay').textContent = err && err.message === 'div0' ? '不能除以0' : '算式有误';
        state.stdJustEvaluated = true;
      }
      return;
    }

    const isOp = ['+', '-', '*', '/'].includes(key);
    if (state.stdJustEvaluated) {
      state.stdJustEvaluated = false;
      if (!isOp && key !== '%') {
        state.stdExpr = '';
      }
    }

    if (isOp) {
      if (!state.stdExpr) {
        if (key === '-') state.stdExpr = '-';
      } else if (/[+\-*/]$/.test(state.stdExpr)) {
        state.stdExpr = state.stdExpr.slice(0, -1) + key;
      } else {
        state.stdExpr += key;
      }
    } else if (key === '.') {
      const seg = state.stdExpr.split(/[+\-*/]/).pop() || '';
      if (!seg.includes('.')) {
        state.stdExpr += seg === '' ? '0.' : '.';
      }
    } else if (key === '%') {
      if (state.stdExpr && /[0-9]$/.test(state.stdExpr)) {
        state.stdExpr += '%';
      }
    } else {
      state.stdExpr += key;
    }
    updateStdScreen();
  }

  /* ---------- Tab 3: 国标钢材理论单重速算 ---------- */
  function renderTheoryFields(preset = {}) {
    const box = $('theoryFields');
    const galvWrap = $('theoryGalvWrap');
    const type = state.theoryType;
    box.className = 'theory-fields';

    if (type === 'square') {
      box.classList.add('cols-3');
      galvWrap.style.display = 'inline-flex';
      box.innerHTML = `
        <label class="mini-field"><span>边长A(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thA" value="${esc(preset.a ?? '')}" placeholder="如 50" /></label>
        <label class="mini-field"><span>边长B(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thB" value="${esc(preset.b ?? '')}" placeholder="方管可留空" /></label>
        <label class="mini-field"><span>壁厚(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thT" value="${esc(preset.t ?? '')}" placeholder="如 2.0" /></label>
      `;
    } else if (type === 'round_pipe') {
      galvWrap.style.display = 'inline-flex';
      box.innerHTML = `
        <label class="mini-field"><span>外径(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thD" value="${esc(preset.d ?? '')}" placeholder="如 48" /></label>
        <label class="mini-field"><span>壁厚(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thT" value="${esc(preset.t ?? '')}" placeholder="如 1.9" /></label>
      `;
    } else if (type === 'angle') {
      box.classList.add('cols-3');
      galvWrap.style.display = 'inline-flex';
      box.innerHTML = `
        <label class="mini-field"><span>边宽A(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thA" value="${esc(preset.a ?? '')}" placeholder="如 50" /></label>
        <label class="mini-field"><span>边宽B(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thB" value="${esc(preset.b ?? '')}" placeholder="等边留空" /></label>
        <label class="mini-field"><span>边厚(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thT" value="${esc(preset.t ?? '')}" placeholder="如 5" /></label>
      `;
    } else if (type === 'flat') {
      galvWrap.style.display = 'inline-flex';
      box.innerHTML = `
        <label class="mini-field"><span>宽度(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thW" value="${esc(preset.w ?? '')}" placeholder="如 30" /></label>
        <label class="mini-field"><span>厚度(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thT" value="${esc(preset.t ?? '')}" placeholder="如 2.5" /></label>
      `;
    } else if (type === 'rebar') {
      galvWrap.style.display = 'none';
      box.classList.add('cols-1');
      box.innerHTML = `
        <label class="mini-field"><span>直径(mm)</span><input type="number" step="any" min="0" inputmode="decimal" id="thD" value="${esc(preset.d ?? '')}" placeholder="如 12" /></label>
      `;
    } else {
      galvWrap.style.display = 'inline-flex';
      box.classList.add('cols-1');
      const selKey = preset.sectionKey || SECTION_STEEL_TABLE[0].key;
      box.innerHTML = `
        <label class="mini-field">
          <span>选择国标型号（槽钢 / 工字钢）</span>
          <select id="thSection">
            ${SECTION_STEEL_TABLE.map(
              (s) =>
                `<option value="${esc(s.key)}" ${s.key === selKey ? 'selected' : ''}>${esc(s.label)} · ${s.kgPerM}kg/m</option>`
            ).join('')}
          </select>
        </label>
      `;
    }

    updateTheoryTargetUI();
    calcTheoryWeight();
  }

  function updateTheoryTargetUI() {
    const bar = $('theoryTargetBar');
    const applyBtn = $('btnTheoryApply');
    const item = state.theoryTargetId ? state.items.find((i) => i.id === state.theoryTargetId) : null;
    if (item) {
      bar.style.display = 'flex';
      $('theoryTargetText').textContent = `关联库存：${item.name}（${fmtSpecView(item.spec)}）`;
      applyBtn.textContent = `填入「${item.name}」单重`;
      $('theoryPickWrap').style.display = 'none';
    } else {
      bar.style.display = 'none';
      applyBtn.textContent = '选一行填入单重';
    }
  }

  function calcTheoryWeight() {
    const type = state.theoryType;
    const len = parseFloat($('theoryLen').value) || 0;
    const galvFactor = $('theoryGalv').checked && type !== 'rebar' ? 1.06 : 1;
    const tonPrice = parseFloat($('theoryTonPrice').value) || 0;

    let kgPerM = 0;
    let label = '';

    if (type === 'square') {
      const a = parseFloat($('thA')?.value) || 0;
      const bRaw = parseFloat($('thB')?.value);
      const b = Number.isFinite(bRaw) && bRaw > 0 ? bRaw : a;
      const t = parseFloat($('thT')?.value) || 0;
      if (a > 0 && b > 0 && t > 0 && t * 2 < Math.min(a, b)) {
        kgPerM = ((a + b) * 2 - 4 * t) * t * 0.00785;
        label = a === b ? `方管 ${a}×${a}×${t}` : `方矩管 ${a}×${b}×${t}`;
      }
    } else if (type === 'round_pipe') {
      const d = parseFloat($('thD')?.value) || 0;
      const t = parseFloat($('thT')?.value) || 0;
      if (d > 0 && t > 0 && t * 2 < d) {
        kgPerM = (d - t) * t * 0.02466;
        label = `圆管 ${d}×${t}`;
      }
    } else if (type === 'angle') {
      const a = parseFloat($('thA')?.value) || 0;
      const bRaw = parseFloat($('thB')?.value);
      const b = Number.isFinite(bRaw) && bRaw > 0 ? bRaw : a;
      const t = parseFloat($('thT')?.value) || 0;
      if (a > 0 && b > 0 && t > 0 && t < Math.min(a, b)) {
        kgPerM = (a + b - t) * t * 0.00785;
        label = a === b ? `角钢 ${a}×${t}` : `不等边角钢 ${a}×${b}×${t}`;
      }
    } else if (type === 'flat') {
      const w = parseFloat($('thW')?.value) || 0;
      const t = parseFloat($('thT')?.value) || 0;
      if (w > 0 && t > 0) {
        kgPerM = w * t * 0.00785;
        label = `扁铁/钢板 ${w}×${t}`;
      }
    } else if (type === 'rebar') {
      const d = parseFloat($('thD')?.value) || 0;
      if (d > 0) {
        kgPerM = d * d * 0.00617;
        label = `圆钢/螺纹钢 Ø${d}`;
      }
    } else if (type === 'channel') {
      const key = $('thSection')?.value;
      const row = SECTION_STEEL_TABLE.find((s) => s.key === key);
      if (row) {
        kgPerM = row.kgPerM;
        label = row.label.split(' (')[0];
      }
    }

    kgPerM = kgPerM * galvFactor;
    const singleKg = roundNum(kgPerM * Math.max(0, len), 2);
    state.theoryLastKg = singleKg;
    state.theoryLastLabel = label;

    $('theorySingleKg').textContent = `${fmtNum(singleKg)} kg`;
    if (singleKg > 0) {
      const parts = [`每米约 ${fmtNum(kgPerM, 3)} kg/m`, `按 ${fmtNum(len)} 米/支计算`];
      if (tonPrice > 0) {
        parts.push(`单支约 ¥${fmtNum(calcUnitPrice(singleKg, tonPrice))}`);
      }
      $('theorySubInfo').textContent = parts.join(' · ');
    } else {
      $('theorySubInfo').textContent = '输入正确尺寸和长度即可实时算出单支公斤数（壁厚须小于边长一半）';
    }
  }

  /** 根据某条库存记录自动猜选理重类型并预填尺寸 */
  function openTheoryForItem(item) {
    state.theoryTargetId = item.id;
    const name = item.name || '';
    const spec = item.spec || '';
    const nums = (spec.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
    let type = 'square';
    const preset = {};

    if (/圆管|镀锌管/.test(name)) {
      type = 'round_pipe';
      if (nums.length >= 2) {
        preset.d = nums[0];
        preset.t = nums[1];
      }
    } else if (/扁铁|钢板/.test(name)) {
      type = 'flat';
      if (nums.length >= 2) {
        preset.w = nums[0];
        preset.t = nums[1];
      }
    } else if (/角钢/.test(name)) {
      type = 'angle';
      if (nums.length >= 1) preset.a = nums[0] < 15 ? nums[0] * 10 : nums[0];
    } else if (/螺纹|圆钢/.test(name)) {
      type = 'rebar';
      if (nums.length >= 1) preset.d = nums[0];
    } else if (/槽钢|工字/.test(name)) {
      type = 'channel';
      const isI = /工字/.test(name);
      const numStr = nums.length ? String(nums[0]) : '';
      const hit = SECTION_STEEL_TABLE.find(
        (s) => s.key.startsWith(isI ? 'i' : 'c') && s.key.includes(numStr)
      );
      if (hit) preset.sectionKey = hit.key;
    } else {
      type = 'square';
      if (nums.length >= 3) {
        preset.a = nums[0];
        preset.b = nums[1];
        preset.t = nums[2];
      } else if (nums.length === 2) {
        preset.a = nums[0];
        preset.b = nums[1];
      }
    }

    state.theoryType = type;
    document.querySelectorAll('#theoryTypeBar .t-type').forEach((b) => {
      b.classList.toggle('active', b.dataset.type === type);
    });
    $('theoryGalv').checked = /热镀|镀锌/.test(name);
    if (item.price > 0) $('theoryTonPrice').value = fmtNum(item.price);

    closeModal('weightModal');
    openCalcModal('theory');
    renderTheoryFields(preset);
  }

  function applyTheoryWeightToItem(itemId) {
    if (state.theoryLastKg <= 0) return toast('请先输入尺寸算出有效单重');
    const item = state.items.find((i) => i.id === itemId);
    if (!item) return;
    const oldW = Number(item.weight) || 0;
    item.weight = roundNum(state.theoryLastKg, 2);
    saveLocalCache();
    render();
    dispatchCloudOp({ type: 'patch', id: item.id, patch: { weight: item.weight } });
    $('theoryPickWrap').style.display = 'none';
    closeModal('calcModal');
    toast(`已填入 ${item.name} 单重 ${fmtNum(item.weight)} kg`, {
      id: item.id,
      field: 'weight',
      oldVal: oldW,
      label: `${item.name}单重`
    });
  }

  function renderTheoryPickResults() {
    const kw = $('theoryPickSearch').value.trim();
    const list = sortItemsByPinyin(state.items.filter((i) => matchItemSearch(i, kw))).slice(0, 20);
    $('theoryPickResults').innerHTML = list.length
      ? list
          .map(
            (it) => `
              <div class="bill-res-item" data-th-pick="${esc(it.id)}">
                <div class="bill-res-info">
                  <div class="bill-res-name">${esc(it.name)} ${esc(fmtSpecView(it.spec))}</div>
                  <div class="bill-res-sub">当前单重:${fmtNum(it.weight)}kg · 库存:${fmtNum(it.qty)}支</div>
                </div>
                <span class="bill-res-add">填入</span>
              </div>
            `
          )
          .join('')
      : '<div class="bill-res-item"><span class="bill-res-sub">无匹配库存钢材</span></div>';
  }

  /* ==================== 导出与剪贴板 ==================== */
  async function writeClipboard(text) {
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.copyText === 'function') {
        window.AndroidBridge.copyText(text);
        return;
      }
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  }

  function downloadFile(filename, content, type) {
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
      ['品名', '规格', '单重(kg)', '吨价(元/吨)', '单支参考价(元)', '数量(支)', '总重(吨)', '货值(元)'],
      ...sorted.map((i) => {
        const w = Number(i.weight) || 0;
        const p = Number(i.price) || 0;
        const q = Number(i.qty) || 0;
        return [
          i.name,
          i.spec,
          fmtNum(w),
          fmtNum(p),
          fmtNum(calcUnitPrice(w, p)),
          fmtNum(q),
          fmtTons(calcTotalTons(w, q)),
          fmtNum(calcLineAmount(w, p, q))
        ];
      })
    ];
    const csv = '\uFEFF' + rows.map((r) => r.map(escCsv).join(',')).join('\r\n');
    downloadFile(`钢材数量表_${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8;');
    closeModal('moreModal');
    toast('已导出 Excel (CSV)');
  }

  async function copyText() {
    const list = getFiltered();
    if (list.length === 0) return toast('当前没有数据');
    let totalTons = 0;
    let totalAmount = 0;
    const lines = list.map((i, idx) => {
      const w = Number(i.weight) || 0;
      const p = Number(i.price) || 0;
      const q = Number(i.qty) || 0;
      const tons = calcTotalTons(w, q);
      const amt = calcLineAmount(w, p, q);
      totalTons += tons;
      totalAmount += amt;
      const wPart = w > 0 ? ` 单重:${fmtNum(w)}kg` : '';
      const pPart = p > 0 ? ` 吨价:${fmtNum(p)}元` : '';
      const tPart = tons > 0 ? `(${fmtTons(tons)}吨)` : '';
      return `${idx + 1}. ${i.name} ${i.spec}${wPart}${pPart} 数:${fmtNum(q)}支${tPart}`;
    });
    const footParts = [];
    if (totalTons > 0) footParts.push(`总重:${fmtTons(totalTons)}吨`);
    if (totalAmount > 0) footParts.push(`总货值:¥${fmtMoney(totalAmount)}`);
    const footer = footParts.length ? `\n合计：${footParts.join('  ')}` : '';
    const text = `【钢材数量表】\n${lines.join('\n')}${footer}`;
    await writeClipboard(text);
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

  /* ==================== 全局事件绑定 ==================== */
  function bindEvents() {
    // 口令登录
    $('pinForm').addEventListener('submit', (e) => {
      e.preventDefault();
      unlockWithPin($('pinInput').value, false);
    });

    // 状态灯点击：补传待同步队列并刷新云端
    $('syncBadge').addEventListener('click', async () => {
      await pullFromCloud(false);
      if (state.pendingOps.length === 0) toast('已同步云端最新数据');
    });

    // 网络恢复或切回前台自动补传 + 拉新
    window.addEventListener('online', () => {
      if (state.pin) pullFromCloud(false);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.pin && !hasAnyModalOpen()) {
        pullFromCloud(true);
      }
    });

    // 搜索与纯数字/电话键盘切换（tel 键盘自带数字、*、空格）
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
      searchInput.setAttribute('inputmode', state.numKeyboardMode ? 'tel' : 'text');
      searchInput.placeholder = state.numKeyboardMode
        ? '纯数字搜规格（如 50*1.9 / 30*2.5）...'
        : '输数字搜规格（如 50 1.9 / 30*2.5）或品名...';
      searchInput.focus();
    });

    // 中文品名 / 缺少货一键筛选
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
    $('btnCalc').addEventListener('click', () => openCalcModal(state.calcTab));
    $('btnLogs').addEventListener('click', () => {
      renderLogsModal();
      openModal('logModal');
      pullLogsFromCloud(true);
    });
    $('btnAdd').addEventListener('click', () => openItemModal(null));
    $('btnMore').addEventListener('click', () => openModal('moreModal'));

    // Toast 撤销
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

    // 弹窗1：数量加减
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
    $('qtyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('qtyInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效数字');
      const item = state.items.find((i) => i.id === state.editingQtyId);
      if (!item) return;

      const oldQty = Number(item.qty) || 0;
      let nextQty = oldQty;
      let delta = 0;
      let msg = '';
      let useAtomic = false;

      if (state.qtyMode === 'sub') {
        if (val === 0) return toast('请输入减掉的数量');
        nextQty = Math.max(0, roundNum(oldQty - val, 4));
        delta = roundNum(nextQty - oldQty, 4);
        useAtomic = true;
        msg = `${item.name} −${fmtNum(val)}（剩 ${fmtNum(nextQty)}）`;
      } else if (state.qtyMode === 'add') {
        if (val === 0) return toast('请输入增加的数量');
        nextQty = roundNum(oldQty + val, 4);
        delta = roundNum(val, 4);
        useAtomic = true;
        msg = `${item.name} +${fmtNum(val)}（现 ${fmtNum(nextQty)}）`;
      } else {
        nextQty = roundNum(val, 4);
        delta = roundNum(nextQty - oldQty, 4);
        msg = `${item.name} 已改为 ${fmtNum(nextQty)}`;
      }

      item.qty = nextQty;
      saveLocalCache();
      render();
      closeModal('qtyModal');

      if (useAtomic) {
        dispatchCloudOp({
          type: 'adjust_qty',
          id: item.id,
          delta: state.qtyMode === 'sub' ? -val : val,
          fallbackQty: nextQty
        });
      } else {
        dispatchCloudOp({ type: 'patch', id: item.id, patch: { qty: nextQty } });
      }

      recordStockLog({
        item,
        action: state.qtyMode,
        delta,
        beforeQty: oldQty,
        afterQty: nextQty
      });

      toast(msg, {
        id: item.id,
        field: 'qty',
        oldVal: oldQty,
        undoDelta: useAtomic ? -delta : 0,
        label: `${item.name}数量`
      });
    });

    // 弹窗2：改吨价
    $('priceInput').addEventListener('input', updatePricePreview);
    $('priceQuickGrid').addEventListener('click', (e) => {
      const chip = e.target.closest('.q-chip');
      if (!chip) return;
      const d = Number(chip.dataset.delta) || 0;
      const cur = parseFloat($('priceInput').value) || 0;
      $('priceInput').value = fmtNum(Math.max(0, cur + d));
      updatePricePreview();
    });
    $('priceForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('priceInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效吨价');
      const item = state.items.find((i) => i.id === state.editingPriceId);
      if (!item) return;
      const oldPrice = Number(item.price) || 0;
      item.price = roundNum(val, 2);
      saveLocalCache();
      render();
      closeModal('priceModal');
      dispatchCloudOp({ type: 'patch', id: item.id, patch: { price: item.price } });
      toast(`吨价已改为 ${fmtNum(item.price)} 元/吨`, {
        id: item.id,
        field: 'price',
        oldVal: oldPrice,
        label: `${item.name}吨价`
      });
    });

    // 弹窗3：改单重
    $('weightInput').addEventListener('input', updateWeightPreview);
    $('btnWeightToTheory').addEventListener('click', () => {
      const item = state.items.find((i) => i.id === state.editingWeightId);
      if (item) openTheoryForItem(item);
    });
    $('weightForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('weightInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效单重');
      const item = state.items.find((i) => i.id === state.editingWeightId);
      if (!item) return;
      const oldWeight = Number(item.weight) || 0;
      item.weight = roundNum(val, 4);
      saveLocalCache();
      render();
      closeModal('weightModal');
      dispatchCloudOp({ type: 'patch', id: item.id, patch: { weight: item.weight } });
      toast(`单重已改为 ${fmtNum(item.weight)} kg`, {
        id: item.id,
        field: 'weight',
        oldVal: oldWeight,
        label: `${item.name}单重`
      });
    });

    // 弹窗4：新增/编辑整行
    ['fieldWeight', 'fieldPrice', 'fieldQty'].forEach((id) => {
      $(id).addEventListener('input', updateItemModalPreview);
    });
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
      if (!Number.isFinite(weight) || weight < 0) return toast('请填写正确单重');
      if (!Number.isFinite(price) || price < 0) return toast('请填写正确吨价');
      if (!Number.isFinite(qty) || qty < 0) return toast('请填写正确数量');

      let savedItem = null;
      if (id) {
        const item = state.items.find((i) => i.id === id);
        if (item) {
          const oldQty = Number(item.qty) || 0;
          item.name = name;
          item.spec = spec;
          item.weight = roundNum(weight, 4);
          item.price = roundNum(price, 2);
          item.qty = roundNum(qty, 4);
          savedItem = item;
          if (item.qty !== oldQty) {
            recordStockLog({
              item,
              action: 'set',
              delta: roundNum(item.qty - oldQty, 4),
              beforeQty: oldQty,
              afterQty: item.qty,
              note: '编辑记录改数'
            });
          }
        }
        toast('已修改并同步云端');
      } else {
        savedItem = {
          id: uid(),
          name,
          spec,
          weight: roundNum(weight, 4),
          price: roundNum(price, 2),
          qty: roundNum(qty, 4)
        };
        state.items.unshift(savedItem);
        if (savedItem.qty > 0) {
          recordStockLog({
            item: savedItem,
            action: 'add',
            delta: savedItem.qty,
            beforeQty: 0,
            afterQty: savedItem.qty,
            note: '新增入库'
          });
        }
        toast('已新增并同步云端');
      }

      saveLocalCache();
      render();
      closeModal('itemModal');
      if (savedItem) dispatchCloudOp({ type: 'upsert', item: savedItem });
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
      dispatchCloudOp({ type: 'delete', id });
      toast('已删除');
    });

    // 弹窗5：批量改吨价
    $('btnOpenBatchPrice').addEventListener('click', openBatchPriceModal);
    $('batchNameSelect').addEventListener('change', updateBatchPreview);
    $('batchSkipZero').addEventListener('change', updateBatchPreview);
    $('batchPriceInput').addEventListener('input', updateBatchPreview);
    $('batchModeBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.mode-btn');
      if (!btn) return;
      state.batchMode = btn.dataset.mode;
      updateBatchPriceUI();
      $('batchPriceInput').focus();
    });
    $('batchQuickGrid').addEventListener('click', (e) => {
      const chip = e.target.closest('.q-chip');
      if (!chip) return;
      $('batchPriceInput').value = chip.dataset.val;
      updateBatchPreview();
    });
    $('batchPriceForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('batchPriceInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效金额');
      if (state.batchMode !== 'set' && val === 0) return toast('涨跌金额不能为 0');
      const targets = getBatchTargetItems();
      if (targets.length === 0) return toast('没有符合条件的钢材记录');

      const actionDesc =
        state.batchMode === 'add'
          ? `全部涨价 +${fmtNum(val)} 元/吨`
          : state.batchMode === 'sub'
          ? `全部降价 −${fmtNum(val)} 元/吨`
          : `全部统一设为 ${fmtNum(val)} 元/吨`;
      if (!confirm(`确定将这 ${targets.length} 条记录的吨价${actionDesc}吗？`)) return;

      for (const it of targets) {
        it.price = calcBatchNextPrice(it.price, val);
      }
      saveLocalCache();
      render();
      closeModal('batchPriceModal');
      dispatchCloudOp({ type: 'batch_upsert', items: targets });
      toast(`已批量更新 ${targets.length} 条吨价`);
    });

    // 弹窗6：出入库流水记录
    $('logRangeBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      state.logRange = btn.dataset.range;
      $('logRangeBar').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderLogsModal();
    });
    $('logTypeBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      state.logType = btn.dataset.type;
      $('logTypeBar').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderLogsModal();
    });
    $('logList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-log-del]');
      if (!btn) return;
      deleteStockLog(btn.dataset.logDel);
    });
    $('btnRefreshLogs').addEventListener('click', async () => {
      await pullLogsFromCloud(false);
      toast('流水记录已刷新');
    });
    $('btnCopyLogs').addEventListener('click', copyLogsText);

    // 弹窗7：算账工具箱切换
    $('calcTabBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.calc-tab');
      if (!btn) return;
      switchCalcTab(btn.dataset.tab);
    });

    // Tab 1: 开单算账事件
    $('billNameFilter').addEventListener('change', renderBillSearchResults);
    $('billSearchInput').addEventListener('input', renderBillSearchResults);
    $('billSearchInput').addEventListener('focus', renderBillSearchResults);
    $('billSearchResults').addEventListener('click', (e) => {
      const row = e.target.closest('[data-pick-id]');
      if (!row) return;
      addStockItemToBill(row.dataset.pickId);
    });
    $('btnBillAddManual').addEventListener('click', () => addManualItemToBill());
    $('billItemsList').addEventListener('input', (e) => {
      const el = e.target.closest('[data-bfield]');
      if (!el) return;
      const bid = el.dataset.bid;
      const field = el.dataset.bfield;
      const row = state.billItems.find((r) => r.bid === bid);
      if (!row) return;
      if (field === 'name') {
        row.name = el.value;
      } else {
        row[field] = el.value === '' ? '' : parseFloat(el.value) || 0;
      }
      saveBillDraft();
      const foot = $('billItemsList').querySelector(`[data-bfoot="${CSS.escape(bid)}"]`);
      if (foot) foot.innerHTML = buildBillRowFootHtml(row);
      updateBillTotals();
    });
    $('billItemsList').addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-bdel]');
      if (delBtn) {
        state.billItems = state.billItems.filter((r) => r.bid !== delBtn.dataset.bdel);
        saveBillDraft();
        renderBillList();
        return;
      }
      const toggleBtn = e.target.closest('[data-btoggle]');
      if (toggleBtn) {
        const row = state.billItems.find((r) => r.bid === toggleBtn.dataset.btoggle);
        if (row) {
          row.byTon = !row.byTon;
          saveBillDraft();
          renderBillList();
        }
      }
    });
    $('billFreight').addEventListener('input', (e) => {
      state.billFreight = e.target.value;
      saveBillDraft();
      updateBillTotals();
    });
    $('billDiscount').addEventListener('input', (e) => {
      state.billDiscount = e.target.value;
      saveBillDraft();
      updateBillTotals();
    });
    $('btnBillClear').addEventListener('click', () => {
      if (state.billItems.length === 0 && !state.billFreight && !state.billDiscount) return;
      if (!confirm('确定清空当前开单算账列表吗？')) return;
      state.billItems = [];
      state.billFreight = '';
      state.billDiscount = '';
      saveBillDraft();
      renderBillList();
    });
    $('btnBillCopy').addEventListener('click', copyBillQuote);
    $('btnBillDeduct').addEventListener('click', deductBillFromStock);

    // Tab 2: 普通计算器 + 单笔吨价速算事件
    ['quickW', 'quickQ', 'quickP'].forEach((id) => {
      $(id).addEventListener('input', updateQuickSteelBar);
    });
    $('btnQuickSendToCalc').addEventListener('click', () => {
      if (lastQuickTotal <= 0) return;
      state.stdExpr = fmtNum(lastQuickTotal, 2);
      state.stdJustEvaluated = false;
      updateStdScreen();
      toast('已送入下方计算器，可继续加运费或抹零');
    });
    $('stdKeypad').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-key]');
      if (!btn) return;
      handleStdKey(btn.dataset.key);
    });
    $('stdDisplay').addEventListener('click', async () => {
      const txt = $('stdDisplay').textContent.trim();
      if (!txt || txt === '0' || txt.includes('误') || txt.includes('除')) return;
      await writeClipboard(txt);
      toast(`已复制结果：${txt}`);
    });

    // Tab 3: 理重速算事件
    $('theoryTypeBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.t-type');
      if (!btn) return;
      state.theoryType = btn.dataset.type;
      $('theoryTypeBar').querySelectorAll('.t-type').forEach((b) => b.classList.toggle('active', b === btn));
      renderTheoryFields();
    });
    $('theoryFields').addEventListener('input', calcTheoryWeight);
    $('theoryFields').addEventListener('change', calcTheoryWeight);
    $('theoryLen').addEventListener('input', () => {
      const v = $('theoryLen').value.trim();
      $('theoryLenChips').querySelectorAll('.len-chip').forEach((b) => b.classList.toggle('active', b.dataset.len === v));
      calcTheoryWeight();
    });
    $('theoryLenChips').addEventListener('click', (e) => {
      const btn = e.target.closest('.len-chip');
      if (!btn) return;
      $('theoryLen').value = btn.dataset.len;
      $('theoryLenChips').querySelectorAll('.len-chip').forEach((b) => b.classList.toggle('active', b === btn));
      calcTheoryWeight();
    });
    $('theoryGalv').addEventListener('change', calcTheoryWeight);
    $('theoryTonPrice').addEventListener('input', calcTheoryWeight);
    $('btnTheoryClearTarget').addEventListener('click', () => {
      state.theoryTargetId = null;
      updateTheoryTargetUI();
    });
    $('btnTheoryToBill').addEventListener('click', () => {
      if (state.theoryLastKg <= 0) return toast('请先输入尺寸算出单支重量');
      const tonP = parseFloat($('theoryTonPrice').value) || 0;
      const targetItem = state.theoryTargetId ? state.items.find((i) => i.id === state.theoryTargetId) : null;
      if (targetItem) {
        addManualItemToBill({
          name: `${targetItem.name} ${targetItem.spec}`,
          weight: state.theoryLastKg,
          price: tonP || targetItem.price || 0,
          qty: 1
        });
      } else {
        addManualItemToBill({
          name: state.theoryLastLabel || '理论重量钢材',
          weight: state.theoryLastKg,
          price: tonP,
          qty: 1
        });
      }
      switchCalcTab('bill');
      toast('已加入开单算账清单');
    });
    $('btnTheoryApply').addEventListener('click', () => {
      if (state.theoryLastKg <= 0) return toast('请先输入尺寸算出单支重量');
      if (state.theoryTargetId) {
        applyTheoryWeightToItem(state.theoryTargetId);
        return;
      }
      const wrap = $('theoryPickWrap');
      const isOpen = wrap.style.display !== 'none';
      wrap.style.display = isOpen ? 'none' : 'block';
      if (!isOpen) {
        $('theoryPickSearch').value = '';
        renderTheoryPickResults();
        setTimeout(() => $('theoryPickSearch').focus(), 60);
      }
    });
    $('theoryPickSearch').addEventListener('input', renderTheoryPickResults);
    $('theoryPickResults').addEventListener('click', (e) => {
      const row = e.target.closest('[data-th-pick]');
      if (!row) return;
      applyTheoryWeightToItem(row.dataset.thPick);
    });

    // 弹窗8：更多菜单
    $('btnManualSync').addEventListener('click', async () => {
      closeModal('moreModal');
      await pullFromCloud(false);
      await pullLogsFromCloud(true);
      if (state.pendingOps.length === 0) toast('已从云端刷新最新数据');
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
          <th class="col-num">单重(kg)</th>
          <th class="col-num">吨价(元)</th>
          <th class="col-num">数量</th>
        </tr>
      `;
    }
    if (
      (!$('pinGate') || !$('syncBadge') || !$('calcModal') || !$('logModal') || !$('batchPriceModal')) &&
      !sessionStorage.getItem('steel_reloaded_v14')
    ) {
      sessionStorage.setItem('steel_reloaded_v14', '1');
      if ('caches' in window) {
        caches
          .keys()
          .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
          .finally(() => {
            location.replace(`${location.pathname}?v=14`);
          });
      } else {
        location.replace(`${location.pathname}?v=14`);
      }
      return false;
    }
    return true;
  }

  function init() {
    if (!ensureFreshDom()) return;
    loadBillDraft();
    loadPendingOps();
    loadLogsCache();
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
      navigator.serviceWorker
        .register('./sw.js?v=14')
        .then((reg) => {
          reg.update().catch(() => {});
        })
        .catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();

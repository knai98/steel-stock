/**
 * 钢材数量表 - 极简纯表格版（品名/规格 | 重量 | 单价 | 数量）
 * 手机窄屏四列宽敞排版，大位数清晰不挤压
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'steel_stock_pwa_items_v1';

  const DEMO_ITEMS = [
    { id: 'd1', name: '镀锌钢管', spec: 'DN50×3.0', weight: 326.5, price: 118, qty: 142 },
    { id: 'd2', name: '镀锌方管', spec: '50×50×3.0', weight: 2860, price: 125.5, qty: 1080 },
    { id: 'd3', name: '工字钢', spec: '16#', weight: 1476, price: 480, qty: 12 },
    { id: 'd4', name: '槽钢', spec: '10#', weight: 1710, price: 245, qty: 285 },
    { id: 'd5', name: '热轧钢板', spec: '10×1500×6000', weight: 5652, price: 3200, qty: 8 }
  ];

  const state = {
    items: [],
    search: '',
    editingQtyId: null,
    editingPriceId: null,
    editingWeightId: null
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

  /** 按字符长度微调字号，防止大位数撑爆窄屏单元格 */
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

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  /** 读取本地数据（无缝兼容旧版，自动补全 weight / price） */
  function loadData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          state.items = parsed.map((i) => ({
            id: i.id || uid(),
            name: String(i.name || '').trim(),
            spec: String(i.spec || '').trim(),
            weight: Number(i.weight) || 0,
            price: Number(i.price) || 0,
            qty: Number(i.qty) || 0
          }));
          return;
        }
      }
      state.items = DEMO_ITEMS.map((i) => ({ ...i }));
      saveData();
    } catch {
      state.items = [];
    }
  }

  function saveData() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.items));
  }

  /** 钢材常见首字与多音字拼音首字母精准表（兼容各手机浏览器） */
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

  /** GB2312 拼音首字母分段边界字（覆盖全部常用汉字） */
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

  /** 获取品名第一个字的拼音首字母（A-Z；英文字母直接大写；其他返回 '~' 排在末尾） */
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

  /** 按品名首字拼音首字母 A->Z 排序，同字母按品名拼音，同品名按规格自然数字序 */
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

  function getFiltered() {
    const kw = state.search.trim().toLowerCase();
    const matched = !kw
      ? state.items
      : state.items.filter(
          (i) => i.name.toLowerCase().includes(kw) || i.spec.toLowerCase().includes(kw)
        );
    return sortItemsByPinyin(matched);
  }

  /** 渲染四列纯表格 */
  function render() {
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

  /** 打开改数量弹窗 */
  function openQtyModal(id) {
    const item = state.items.find((i) => i.id === id);
    if (!item) return;
    state.editingQtyId = id;
    $('qtyModalTitle').textContent = `${item.name}（${item.spec}）`;
    $('qtyCurrentText').textContent = fmtNum(item.qty);
    $('qtyInput').value = fmtNum(item.qty);
    openModal('qtyModal');
    setTimeout(() => {
      $('qtyInput').focus();
      $('qtyInput').select();
    }, 80);
  }

  /** 打开改单价弹窗 */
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

  /** 打开改重量弹窗 */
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

  /** 打开新增 / 编辑整行弹窗 */
  function openItemModal(id = null) {
    const item = id ? state.items.find((i) => i.id === id) : null;
    $('itemModalTitle').textContent = item ? '修改钢材记录' : '新增钢材';
    $('editId').value = item ? item.id : '';
    $('fieldName').value = item ? item.name : '';
    $('fieldSpec').value = item ? item.spec : '';
    $('fieldWeight').value = item && item.weight ? fmtNum(item.weight) : '';
    $('fieldPrice').value = item && item.price ? fmtNum(item.price) : '';
    $('fieldQty').value = item ? fmtNum(item.qty) : '';
    $('btnDelete').style.display = item ? 'inline-block' : 'none';
    openModal('itemModal');
    setTimeout(() => $('fieldName').focus(), 80);
  }

  /** 导出与备份 */
  function downloadFile(filename, content, type) {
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
      await navigator.clipboard.writeText(text);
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
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        const arr = Array.isArray(data) ? data : data.items;
        if (!Array.isArray(arr)) throw new Error();
        if (!confirm(`共 ${arr.length} 条记录，确定恢复并覆盖当前数据吗？`)) return;
        state.items = arr.map((i) => ({
          id: i.id || uid(),
          name: String(i.name || '').trim(),
          spec: String(i.spec || '').trim(),
          weight: Number(i.weight) || 0,
          price: Number(i.price) || 0,
          qty: Number(i.qty) || 0
        }));
        saveData();
        render();
        closeModal('moreModal');
        toast('已恢复备份');
      } catch {
        toast('备份文件格式不对');
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function bindEvents() {
    // 搜索
    $('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value;
      $('btnClearSearch').style.display = state.search ? 'inline-block' : 'none';
      render();
    });
    $('btnClearSearch').addEventListener('click', () => {
      state.search = '';
      $('searchInput').value = '';
      $('btnClearSearch').style.display = 'none';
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

    // 关闭弹窗
    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => closeModal(b.dataset.close));
    });
    document.querySelectorAll('.modal-mask').forEach((m) => {
      m.addEventListener('click', (e) => {
        if (e.target === m) closeModal(m.id);
      });
    });

    // 改数量快捷按钮
    document.querySelectorAll('.q-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cur = parseFloat($('qtyInput').value) || 0;
        const delta = parseFloat(btn.dataset.delta) || 0;
        $('qtyInput').value = fmtNum(Math.max(0, cur + delta));
      });
    });

    $('qtyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('qtyInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效数字');
      const item = state.items.find((i) => i.id === state.editingQtyId);
      if (!item) return;
      item.qty = Number(val.toFixed(4));
      saveData();
      render();
      closeModal('qtyModal');
      toast('数量已更新');
    });

    // 改单价提交
    $('priceForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('priceInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效单价');
      const item = state.items.find((i) => i.id === state.editingPriceId);
      if (!item) return;
      item.price = Number(val.toFixed(4));
      saveData();
      render();
      closeModal('priceModal');
      toast('单价已更新');
    });

    // 改重量提交
    $('weightForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = parseFloat($('weightInput').value);
      if (!Number.isFinite(val) || val < 0) return toast('请输入有效重量');
      const item = state.items.find((i) => i.id === state.editingWeightId);
      if (!item) return;
      item.weight = Number(val.toFixed(4));
      saveData();
      render();
      closeModal('weightModal');
      toast('重量已更新');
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

      if (id) {
        const item = state.items.find((i) => i.id === id);
        if (item) {
          item.name = name;
          item.spec = spec;
          item.weight = Number(weight.toFixed(4));
          item.price = Number(price.toFixed(4));
          item.qty = Number(qty.toFixed(4));
        }
        toast('已修改');
      } else {
        state.items.unshift({
          id: uid(),
          name,
          spec,
          weight: Number(weight.toFixed(4)),
          price: Number(price.toFixed(4)),
          qty: Number(qty.toFixed(4))
        });
        toast('已新增');
      }
      saveData();
      render();
      closeModal('itemModal');
    });

    $('btnDelete').addEventListener('click', () => {
      const id = $('editId').value;
      const item = state.items.find((i) => i.id === id);
      if (!item) return;
      if (!confirm(`确定删除「${item.name} ${item.spec}」吗？`)) return;
      state.items = state.items.filter((i) => i.id !== id);
      saveData();
      render();
      closeModal('itemModal');
      toast('已删除');
    });

    // 导出菜单按钮
    $('btnCopyText').addEventListener('click', copyText);
    $('btnExportCsv').addEventListener('click', exportCsv);
    $('btnExportJson').addEventListener('click', exportJson);
    $('importJsonInput').addEventListener('change', (e) => {
      importJson(e.target.files[0]);
      e.target.value = '';
    });
    $('btnClearAll').addEventListener('click', () => {
      if (!confirm('确定清空全部钢材记录吗？')) return;
      state.items = [];
      saveData();
      render();
      closeModal('moreModal');
      toast('已清空全部数据');
    });
  }

  /** 确保表头与当前数据结构严格一致，并检测旧版 HTML 缓存自动自愈 */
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
    // 如果旧缓存的 index.html 缺少新版 DOM（如 weightModal 或 totalWeight），自动清缓存刷新一次
    if ((!$('weightModal') || !$('totalWeight')) && !sessionStorage.getItem('steel_reloaded_v7')) {
      sessionStorage.setItem('steel_reloaded_v7', '1');
      if ('caches' in window) {
        caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).finally(() => {
          location.replace(`${location.pathname}?v=7`);
        });
      } else {
        location.replace(`${location.pathname}?v=7`);
      }
      return false;
    }
    return true;
  }

  function init() {
    if (!ensureFreshDom()) return;
    loadData();
    bindEvents();
    render();
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        location.reload();
      });
      navigator.serviceWorker.register('./sw.js?v=7').then((reg) => {
        reg.update().catch(() => {});
      }).catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();

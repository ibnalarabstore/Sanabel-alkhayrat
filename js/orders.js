/* ============================================================
   قسم الطلبات في لوحة التحكم — القائمة + تفاصيل الطلب
   ملاحظة: هذا الملف ما بيلمس مسار الطلب في المتجر ولا إرسال
   الواتساب عند إتمام الطلب. هو قراءة وعرض + تغيير حالة الطلب.
   ============================================================ */

const STATUSES = [
  { key: 'new', label: 'جديد', cls: 'st-new' },
  { key: 'confirmed', label: 'تم التأكيد', cls: 'st-confirmed' },
  { key: 'shipping', label: 'قيد التوصيل', cls: 'st-shipping' },
  { key: 'delivered', label: 'تم التوصيل', cls: 'st-delivered' },
  { key: 'canceled', label: 'ملغي', cls: 'st-canceled' }
];

const state = {
  orders: [],
  products: {},
  term: '',
  range: 'all',
  statusFilter: 'all',
  selectedId: null,
  loading: true,
  error: null,
  inited: false
};

let ctx = { db: null, fs: null };

/* ---------- أدوات مساعدة ---------- */

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function orderDate(order) {
  const c = order && order.createdAt;
  if (!c) return null;
  if (typeof c.toDate === 'function') return c.toDate();
  if (typeof c.seconds === 'number') return new Date(c.seconds * 1000);
  const d = new Date(c);
  return isNaN(d.getTime()) ? null : d;
}

const dateFmt = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

function fmtDate(d) { return d ? dateFmt.format(d) : 'غير محدد'; }
function fmtDateTime(d) { return d ? dateFmt.format(d) + ' · ' + timeFmt.format(d) : 'غير محدد'; }

function money(amount, currency) {
  const n = Number(amount);
  if (amount === null || amount === undefined || amount === '' || isNaN(n)) return 'غير محدد';
  return (currency || '$') + n.toFixed(2);
}

function statusMeta(order) {
  const s = order && order.status;
  if (!s) return null;
  return STATUSES.find(function (x) { return x.key === s; }) || null;
}

/* الطلبات القديمة ما عندها حالة — بتتعد "غير محددة"، وبتنحسب ضمن
   الطلبات اللي بعدها بدها متابعة، متل الطلب الجديد. */
function isUnhandled(order) {
  const meta = statusMeta(order);
  return !meta || meta.key === 'new';
}

function statusPill(order) {
  const meta = statusMeta(order);
  if (!meta) return '<span class="status-pill st-unknown">غير محدد</span>';
  return '<span class="status-pill ' + meta.cls + '">' + esc(meta.label) + '</span>';
}

function orderRef(order) {
  if (order && order.orderNumber) return '#' + String(order.orderNumber).replace(/^#/, '');
  const id = String((order && order.id) || '');
  return id ? '#' + id.slice(-6).toUpperCase() : '#—';
}

function hasRealNumber(order) { return !!(order && order.orderNumber); }

function digitsOnly(value) { return String(value || '').replace(/\D/g, ''); }

/* رقم واتساب جاهز للاستخدام مباشرة، مع رمز لبنان 961 وما منكرّرو:
   031234567 · 03 123 456 · +961 3 123 456 · 00961 3 123 456 · 96131234567
   كلها بتطلع 96131234567. */
function waPhone(raw) {
  let d = digitsOnly(raw);
  if (!d) return '';
  while (d.indexOf('00') === 0) d = d.slice(2);      // 00961... -> 961...
  if (d.indexOf('9610') === 0) d = '961' + d.slice(4); // 961 0 3... -> 961 3...
  if (d.charAt(0) === '0') d = d.slice(1);            // 03... -> 3...
  if (d.indexOf('961') === 0) return d;               // already with the country code
  if (d.length >= 7 && d.length <= 8) return '961' + d; // local number without the 0
  return d;
}

function waLink(order) {
  const phone = waPhone(order && order.customerPhone);
  if (!phone) return '';
  const text = 'مرحبا ' + (order.customerName || '') + '، بخصوص طلبك ' + orderRef(order) + ' من سنابل الخيرات';
  return 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text);
}

function telLink(order) {
  const d = digitsOnly(order && order.customerPhone);
  return d ? 'tel:' + d : '';
}

function itemsOf(order) {
  return Array.isArray(order && order.items) ? order.items : [];
}

function boxCount(order) {
  return itemsOf(order).reduce(function (sum, item) {
    const q = Number(item && item.qty);
    return sum + (isNaN(q) ? 0 : q);
  }, 0);
}

/* إذا الطلب عليه رسم توصيل، منقول إذا كان محسوب على الإجمالي المسجّل أو لأ */
function totalHint(itemsSum, deliveryFee, total) {
  if (deliveryFee === null || deliveryFee === undefined) return '';
  const t = Number(total);
  const sum = Number(itemsSum) + Number(deliveryFee);
  if (isNaN(t) || isNaN(sum)) return '';
  return Math.abs(sum - t) < 0.011 ? ' <span class="total-hint">مع التوصيل</span>'
                                   : ' <span class="total-hint">بلا التوصيل</span>';
}

function itemsTotal(order) {
  return itemsOf(order).reduce(function (sum, item) {
    const t = Number(item && item.lineTotal);
    return sum + (isNaN(t) ? 0 : t);
  }, 0);
}

/* سعر الحبة / الكيلو من كتالوج المنتجات */
function unitPriceCell(item, order) {
  const product = state.products[item && item.productId];
  const price = Number(item && item.price);
  if (!product || isNaN(price)) return { text: '—', hint: '' };
  if (product.category === 'bag' && Number(product.weightKg) > 0) {
    return { text: money(price / Number(product.weightKg), order.currency), hint: 'كغ' };
  }
  if (Number(product.unitsPerBox) > 0) {
    return { text: money(price / Number(product.unitsPerBox), order.currency), hint: 'حبة' };
  }
  return { text: '—', hint: '' };
}

/* ---------- فاتورة PDF ---------- */

function invoiceMessage(order) {
  return 'مرحبا ' + (order.customerName || '') + '، هي فاتورة طلبك ' + orderRef(order) + ' من سنابل الخيرات';
}

function invoiceNode(order) {
  const currency = order.currency;
  const items = itemsOf(order);
  const itemsSum = itemsTotal(order);
  const deliveryFee = (order.deliveryFee === null || order.deliveryFee === undefined) ? null : Number(order.deliveryFee);
  const note = order.customerNote || order.note || order.notes || '';

  const rows = items.map(function (item) {
    const unit = unitPriceCell(item, order);
    return '<tr>' +
      '<td class="inv-name">' + esc(item.name || 'غير محدد') + (item.isOffer ? ' <span class="inv-offer">عرض</span>' : '') + '</td>' +
      '<td>' + esc(item.qty === undefined || item.qty === null ? '—' : item.qty) + '</td>' +
      '<td>' + esc(money(item.price, currency)) + '</td>' +
      '<td>' + esc(unit.text) + (unit.hint ? ' <span class="inv-hint">' + esc(unit.hint) + '</span>' : '') + '</td>' +
      '<td>' + esc(money(item.lineTotal, currency)) + '</td>' +
    '</tr>';
  }).join('');

  const node = document.createElement('div');
  node.className = 'inv-page';
  node.setAttribute('dir', 'rtl');
  node.innerHTML =
    '<div class="inv-head">' +
      '<div class="inv-brand">' +
        '<div class="inv-logo">🌾</div>' +
        '<div><h1>سنابل الخيرات للتموين</h1><p>فاتورة طلب</p></div>' +
      '</div>' +
      '<div class="inv-meta">' +
        '<div class="inv-ref">' + esc(orderRef(order)) + '</div>' +
        '<div class="inv-date">' + esc(fmtDateTime(orderDate(order))) + '</div>' +
      '</div>' +
    '</div>' +
    '<div class="inv-cust">' +
      '<div class="inv-kv"><span>الزبون</span><strong>' + esc(order.customerName || 'غير محدد') + '</strong></div>' +
      '<div class="inv-kv"><span>التلفون</span><strong dir="ltr">' + esc(order.customerPhone || 'غير محدد') + '</strong></div>' +
      '<div class="inv-kv"><span>العنوان</span><strong>' + esc(order.customerAddress || 'غير محدد') + '</strong></div>' +
      '<div class="inv-kv"><span>وقت الاستلام</span><strong>' + esc(order.customerTime || 'غير محدد') + '</strong></div>' +
    '</div>' +
    (items.length
      ? '<table class="inv-items"><thead><tr><th>الصنف</th><th>الصناديق</th><th>سعر الصندوق</th><th>سعر الحبة</th><th>المجموع</th></tr></thead><tbody>' + rows + '</tbody></table>'
      : '<p class="inv-empty">ما في أصناف محفوظة على هالطلب.</p>') +
    '<div class="inv-totals">' +
      '<div><span>مجموع الأصناف</span><span>' + esc(money(itemsSum, currency)) + '</span></div>' +
      '<div><span>رسم التوصيل</span><span>' + esc(deliveryFee === null ? 'غير محدد' : money(deliveryFee, currency)) + '</span></div>' +
      '<div class="inv-total"><span>الإجمالي</span><span>' + esc(money(order.total, currency)) + '</span></div>' +
    '</div>' +
    '<div class="inv-foot">' +
      '<div class="inv-status">' + statusPill(order) + '</div>' +
      '<div class="inv-note">' + (note ? 'ملاحظة: ' + esc(note) : '') + '</div>' +
    '</div>' +
    '<div class="inv-thanks">شكراً لتعاملكم مع سنابل الخيرات 🌾</div>';
  return node;
}

const PDF_LIBS = {
  canvas: 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js',
  pdf: 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'
};
let pdfLibsPromise = null;

function loadScript(src) {
  return new Promise(function (resolve, reject) {
    const el = document.createElement('script');
    el.src = src;
    el.async = true;
    el.onload = function () { resolve(); };
    el.onerror = function () { reject(new Error('تعذّر تحميل مكتبة الـPDF')); };
    document.head.appendChild(el);
  });
}

function ensurePdfLibs() {
  if (window.html2canvas && window.jspdf && window.jspdf.jsPDF) return Promise.resolve();
  if (!pdfLibsPromise) {
    pdfLibsPromise = loadScript(PDF_LIBS.canvas)
      .then(function () { return loadScript(PDF_LIBS.pdf); })
      .then(function () {
        if (!window.html2canvas || !window.jspdf || !window.jspdf.jsPDF) throw new Error('مكتبة الـPDF ما تحمّلت');
      })
      .catch(function (err) { pdfLibsPromise = null; throw err; });
  }
  return pdfLibsPromise;
}

/* منرسم الفاتورة على canvas بعدين منقصّها صفحات A4 */
async function buildInvoicePdf(order) {
  await ensurePdfLibs();
  const holder = document.createElement('div');
  holder.className = 'inv-holder';
  const node = invoiceNode(order);
  holder.appendChild(node);
  document.body.appendChild(holder);
  try {
    const canvas = await window.html2canvas(node, {
      scale: 2,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false,
      windowWidth: node.scrollWidth,
      windowHeight: node.scrollHeight
    });
    const JsPDF = window.jspdf.jsPDF;
    const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    const pageW = 210;
    const pageH = 297;
    const imgH = canvas.height * pageW / canvas.width;

    if (imgH <= pageH) {
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, pageW, imgH);
    } else {
      const pagePx = Math.floor(canvas.width * (pageH / pageW));
      let offset = 0;
      let first = true;
      while (offset < canvas.height) {
        const sliceH = Math.min(pagePx, canvas.height - offset);
        const slice = document.createElement('canvas');
        slice.width = canvas.width;
        slice.height = sliceH;
        const ctx = slice.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, slice.width, slice.height);
        ctx.drawImage(canvas, 0, offset, canvas.width, sliceH, 0, 0, canvas.width, sliceH);
        if (!first) pdf.addPage();
        pdf.addImage(slice.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, pageW, sliceH * pageW / canvas.width);
        first = false;
        offset += sliceH;
      }
    }
    return pdf.output('blob');
  } finally {
    holder.remove();
  }
}

function downloadFile(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
}

function setShareHint(text) {
  const hint = document.getElementById('shareHint');
  if (hint) hint.textContent = text || '';
}

async function shareInvoice(order) {
  const btn = document.getElementById('shareInvoice');
  const originalLabel = btn ? btn.textContent : '';
  const isMobile = (window.matchMedia && window.matchMedia('(max-width: 850px)').matches) ||
                   /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

  let canShareFiles = false;
  try {
    if (isMobile && navigator.canShare) {
      const probe = new File([new Blob(['%PDF'], { type: 'application/pdf' })], 'probe.pdf', { type: 'application/pdf' });
      canShareFiles = navigator.canShare({ files: [probe] });
    }
  } catch (err) { canShareFiles = false; }

  const wa = waLink(order);
  /* على الديسكتوب منفتح المحادثة فوراً قبل أي انتظار، وإلا المتصفح بيمنع النافذة */
  let waWindow = null;
  if (!canShareFiles && wa) waWindow = window.open(wa, '_blank');

  if (btn) { btn.disabled = true; btn.textContent = 'عم نجهّز الفاتورة...'; }
  setShareHint('');

  try {
    const blob = await buildInvoicePdf(order);
    const fileName = 'فاتورة-' + orderRef(order).replace('#', '') + '.pdf';
    const file = new File([blob], fileName, { type: 'application/pdf' });

    if (canShareFiles) {
      try {
        await navigator.share({ files: [file], title: fileName, text: invoiceMessage(order) });
        setShareHint('انفتحت قائمة المشاركة — اختار واتساب.');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    downloadFile(blob, fileName);
    if (!waWindow && wa) window.open(wa, '_blank');
    setShareHint('نزّلنا الفاتورة ' + fileName + ' وفتحنا محادثة واتساب — ضيف الملف من التنزيلات.');
  } catch (err) {
    if (waWindow && !waWindow.closed) waWindow.close();
    alert('ما قدرنا نجهّز الفاتورة: ' + (err && err.message ? err.message : err));
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = originalLabel; }
  }
}

/* ---------- فلترة ---------- */

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function rangeStart(range) {
  const now = new Date();
  if (range === 'today') return startOfDay(now);
  if (range === 'week') {
    const x = startOfDay(now);
    const offset = (x.getDay() + 6) % 7; /* الأسبوع بيبلّش الاثنين */
    x.setDate(x.getDate() - offset);
    return x;
  }
  if (range === 'month') {
    const x = startOfDay(now);
    x.setDate(1);
    return x;
  }
  return null;
}

function visibleOrders() {
  const term = state.term.trim().toLowerCase();
  const from = rangeStart(state.range);
  const list = state.orders.filter(function (order) {
    if (from) {
      const d = orderDate(order);
      if (!d || d < from) return false;
    }
    if (state.statusFilter === 'unknown') {
      if (statusMeta(order)) return false;
    } else if (state.statusFilter !== 'all') {
      const meta = statusMeta(order);
      if (!meta || meta.key !== state.statusFilter) return false;
    }
    if (term) {
      const hay = [
        order.customerName, order.customerPhone, order.orderNumber,
        orderRef(order), order.customerAddress
      ].filter(Boolean).join(' ').toLowerCase();
      if (hay.indexOf(term) === -1) return false;
    }
    return true;
  });
  return list.sort(function (a, b) {
    const da = orderDate(a);
    const db = orderDate(b);
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return db - da;
  });
}

/* ---------- الرسم ---------- */

function render() {
  const listView = document.getElementById('ordersListView');
  const detailView = document.getElementById('orderDetailView');
  if (!listView || !detailView) return;

  const selected = state.selectedId
    ? state.orders.find(function (o) { return o.id === state.selectedId; })
    : null;

  if (state.selectedId && !selected && !state.loading) {
    /* الطلب انحذف أو انسحب — نرجع للقائمة */
    state.selectedId = null;
  }

  if (state.selectedId) {
    listView.classList.add('hidden');
    detailView.classList.remove('hidden');
    renderDetail(detailView, state.orders.find(function (o) { return o.id === state.selectedId; }));
  } else {
    detailView.classList.add('hidden');
    listView.classList.remove('hidden');
    renderList();
  }
  renderBadge();
}

function renderBadge() {
  const badge = document.getElementById('ordersBadge');
  if (!badge) return;
  const count = state.orders.filter(isUnhandled).length;
  badge.textContent = count > 99 ? '99+' : String(count);
  badge.classList.toggle('hidden', count === 0);
}

function renderStats() {
  const todayStart = startOfDay(new Date());
  const todayOrders = state.orders.filter(function (o) {
    const d = orderDate(o);
    return d && d >= todayStart;
  });
  const newCount = state.orders.filter(isUnhandled).length;
  const sales = todayOrders.reduce(function (sum, o) {
    const t = Number(o.total);
    return sum + (isNaN(t) ? 0 : t);
  }, 0);
  const currency = (state.orders[0] && state.orders[0].currency) || '$';

  return '' +
    '<div class="stat-card gold">' +
      '<span class="stat-label">طلبات جديدة</span>' +
      '<span class="stat-value">' + newCount + '</span>' +
    '</div>' +
    '<div class="stat-card">' +
      '<span class="stat-label">طلبات اليوم</span>' +
      '<span class="stat-value">' + todayOrders.length + '</span>' +
    '</div>' +
    '<div class="stat-card">' +
      '<span class="stat-label">مبيعات اليوم</span>' +
      '<span class="stat-value">' + money(sales, currency) + '</span>' +
    '</div>';
}

function renderList() {
  const statsEl = document.getElementById('ordersStats');
  if (statsEl) statsEl.innerHTML = renderStats();

  const wrap = document.getElementById('ordersTableWrap');
  if (!wrap) return;

  if (state.error) {
    wrap.innerHTML = '<div class="empty-state"><p>ما قدرنا نقرأ الطلبات.</p>' +
      '<p style="font-size:.85rem;margin-top:8px;">' + esc(state.error) + '</p></div>';
    return;
  }
  if (state.loading) {
    wrap.innerHTML = '<div class="empty-state"><p>⏳ جاري تحميل الطلبات...</p></div>';
    return;
  }

  const list = visibleOrders();
  if (list.length === 0) {
    wrap.innerHTML = '<div class="empty-state"><p>لا توجد طلبات مطابقة.</p></div>';
    return;
  }

  const rows = list.map(function (order) {
    const wa = waLink(order);
    const boxes = boxCount(order);
    const items = itemsOf(order).length;
    return '' +
      '<tr class="order-row' + (isUnhandled(order) ? ' is-new' : '') + '" data-order-id="' + esc(order.id) + '">' +
        '<td data-label="رقم الطلب"><span class="order-ref">' +
          (isUnhandled(order) ? '<span class="order-dot"></span>' : '') +
          '<span class="ref-text' + (hasRealNumber(order) ? '' : ' order-ref-fallback') + '" dir="ltr"' +
          (hasRealNumber(order) ? '' : ' title="مرجع الطلب — الطلبات القديمة بلا رقم طلب"') + '>' +
          esc(orderRef(order)) + '</span></span></td>' +
        '<td data-label="التاريخ والوقت"><span class="order-when" dir="ltr">' + esc(fmtDateTime(orderDate(order))) + '</span></td>' +
        '<td data-label="الزبون"><span class="order-cust"><strong>' + esc(order.customerName || 'غير محدد') + '</strong>' +
          '<span>' + esc(order.customerAddress || 'العنوان غير محدد') + '</span></span></td>' +
        '<td data-label="الأصناف"><span class="order-items-count">' + items + ' صنف · ' + boxes + ' صندوق</span></td>' +
        '<td data-label="الإجمالي"><span class="order-total">' + esc(money(order.total, order.currency)) + '</span></td>' +
        '<td data-label="الحالة">' + statusPill(order) + '</td>' +
        '<td data-label="واتساب">' + (wa
          ? '<a class="wa-btn" href="' + esc(wa) + '" target="_blank" rel="noopener" data-stop="1">واتساب</a>'
          : '<span class="wa-btn is-off">بلا رقم</span>') + '</td>' +
      '</tr>';
  }).join('');

  wrap.innerHTML = '' +
    '<table class="orders-table">' +
      '<thead><tr>' +
        '<th>رقم الطلب</th><th>التاريخ والوقت</th><th>الزبون</th>' +
        '<th>الأصناف</th><th>الإجمالي</th><th>الحالة</th><th>واتساب</th>' +
      '</tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
    '</table>';

  wrap.querySelectorAll('tr[data-order-id]').forEach(function (tr) {
    tr.addEventListener('click', function (e) {
      if (e.target.closest('[data-stop]')) return;
      state.selectedId = tr.getAttribute('data-order-id');
      render();
      window.scrollTo(0, 0);
    });
  });
}

function renderDetail(container, order) {
  if (!order) {
    container.innerHTML = '<div class="empty-state"><p>الطلب غير موجود.</p></div>';
    return;
  }
  const currency = order.currency;
  const items = itemsOf(order);
  const wa = waLink(order);
  const tel = telLink(order);
  const total = order.total;
  const itemsSum = itemsTotal(order);
  const deliveryFee = (order.deliveryFee === null || order.deliveryFee === undefined) ? null : Number(order.deliveryFee);
  const note = order.customerNote || order.note || order.notes || '';
  const activeMeta = statusMeta(order);

  const itemsRows = items.map(function (item, index) {
    const unit = unitPriceCell(item, order);
    return '' +
      '<tr>' +
        '<td data-label="الصنف"><span class="item-name">' + esc(item.name || 'غير محدد') +
          (item.isOffer ? ' <span class="offer-tag">عرض</span>' : '') + '</span></td>' +
        '<td data-label="الصناديق">' + esc(item.qty === undefined || item.qty === null ? 'غير محدد' : item.qty) + '</td>' +
        '<td data-label="سعر الصندوق">' + esc(money(item.price, currency)) + '</td>' +
        '<td data-label="سعر الحبة">' + esc(unit.text) + (unit.hint ? ' <span class="unit-hint">' + esc(unit.hint) + '</span>' : '') + '</td>' +
        '<td data-label="المجموع">' + esc(money(item.lineTotal, currency)) + '</td>' +
      '</tr>';
  }).join('');

  const statusButtons = STATUSES.map(function (s) {
    const on = activeMeta && activeMeta.key === s.key;
    return '<button type="button" class="status-btn' + (on ? ' active ' + s.cls : '') + '" data-status="' + s.key + '">' + esc(s.label) + '</button>';
  }).join('');

  container.innerHTML = '' +
    '<div class="order-detail-head">' +
      '<button type="button" class="back-btn" id="backToOrders">→ رجوع للطلبات</button>' +
      '<span class="detail-ref" dir="ltr">' + esc(orderRef(order)) + '</span>' +
      statusPill(order) +
      '<span class="detail-when" dir="ltr">' + esc(fmtDateTime(orderDate(order))) + '</span>' +
    '</div>' +
    '<div class="order-detail-grid">' +
      '<div class="detail-card">' +
        '<h3>الأصناف</h3>' +
        (items.length
          ? '<table class="items-table"><thead><tr>' +
              '<th>الصنف</th><th>الصناديق</th><th>سعر الصندوق</th><th>سعر الحبة</th><th>المجموع</th>' +
            '</tr></thead><tbody>' + itemsRows + '</tbody></table>'
          : '<p class="muted">ما في أصناف محفوظة على هالطلب.</p>') +
        '<div class="order-totals">' +
          '<div class="kv"><span class="k">مجموع الأصناف</span><span class="v">' + esc(money(itemsSum, currency)) + '</span></div>' +
          '<div class="kv"><span class="k">رسم التوصيل</span><span class="v">' + esc(deliveryFee === null ? 'غير محدد' : money(deliveryFee, currency)) + '</span></div>' +
          '<div class="kv kv-total"><span class="k">الإجمالي' + totalHint(itemsSum, deliveryFee, total) + '</span><span class="v">' + esc(money(total, currency)) + '</span></div>' +
        '</div>' +
        '<div class="order-note">' +
          '<span class="k">ملاحظة الزبون</span>' +
          '<p>' + (note ? esc(note) : 'غير محدد') + '</p>' +
        '</div>' +
      '</div>' +
      '<div class="detail-side">' +
        '<div class="detail-card">' +
          '<h3>الزبون</h3>' +
          '<div class="kv"><span class="k">الاسم</span><span class="v">' + esc(order.customerName || 'غير محدد') + '</span></div>' +
          '<div class="kv"><span class="k">التلفون</span><span class="v">' +
            (tel ? '<a class="phone-link" href="' + esc(tel) + '">' + esc(order.customerPhone) + '</a>' : 'غير محدد') +
          '</span></div>' +
          '<div class="kv"><span class="k">العنوان</span><span class="v">' + esc(order.customerAddress || 'غير محدد') + '</span></div>' +
          '<div class="kv"><span class="k">وقت الاستلام</span><span class="v">' + esc(order.customerTime || 'غير محدد') + '</span></div>' +
        '</div>' +
        '<div class="detail-card">' +
          '<h3>حالة الطلب</h3>' +
          '<div class="status-actions" id="orderStatusActions">' + statusButtons + '</div>' +
          '<div class="detail-actions">' +
            (wa ? '<a class="btn-wa" href="' + esc(wa) + '" target="_blank" rel="noopener">واتساب مع الزبون</a>' : '') +
            '<button type="button" class="btn-share" id="shareInvoice">فاتورة PDF عالواتساب</button>' +
            '<button type="button" class="btn-print" id="printOrder">طباعة</button>' +
          '</div>' +
          '<p class="share-hint" id="shareHint"></p>' +
        '</div>' +
      '</div>' +
    '</div>';

  const back = container.querySelector('#backToOrders');
  if (back) back.addEventListener('click', function () {
    state.selectedId = null;
    render();
    window.scrollTo(0, 0);
  });

  const print = container.querySelector('#printOrder');
  if (print) print.addEventListener('click', function () { window.print(); });

  const shareBtn = container.querySelector('#shareInvoice');
  if (shareBtn) shareBtn.addEventListener('click', function () { shareInvoice(order); });

  const actions = container.querySelector('#orderStatusActions');
  if (actions) actions.addEventListener('click', function (e) {
    const btn = e.target.closest('.status-btn');
    if (!btn) return;
    const key = btn.getAttribute('data-status');
    setStatus(order, key);
  });
}

/* ---------- تغيير الحالة ---------- */

async function setStatus(order, key) {
  if (!ctx.db || !ctx.fs || !order) return;
  const meta = STATUSES.find(function (s) { return s.key === key; });
  if (!meta) return;
  const current = statusMeta(order);
  if (current && current.key === key) return;

  const btn = document.querySelector('.status-btn[data-status="' + key + '"]');
  if (btn) btn.disabled = true;

  try {
    const payload = { status: key };
    if (typeof ctx.fs.serverTimestamp === 'function') payload.statusUpdatedAt = ctx.fs.serverTimestamp();
    await ctx.fs.updateDoc(ctx.fs.doc(ctx.db, 'orders', order.id), payload);
  } catch (error) {
    alert('ما قدرنا نحفظ الحالة: ' + (error && error.message ? error.message : error));
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ---------- التركيب ---------- */

function bindUI() {
  const search = document.getElementById('searchOrders');
  if (search) search.addEventListener('input', function (e) {
    state.term = e.target.value;
    render();
  });

  const statusFilter = document.getElementById('orderStatusFilter');
  if (statusFilter) statusFilter.addEventListener('change', function (e) {
    state.statusFilter = e.target.value;
    render();
  });

  const ranges = document.getElementById('orderDateFilter');
  if (ranges) ranges.addEventListener('click', function (e) {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.range = btn.getAttribute('data-range');
    ranges.querySelectorAll('.seg-btn').forEach(function (b) { b.classList.remove('active'); });
    btn.classList.add('active');
    render();
  });
}

export function initOrders(options) {
  ctx = { db: options.db, fs: options.fs };
  if (state.inited) return;
  state.inited = true;
  bindUI();
  render();

  const q = ctx.fs.query(ctx.fs.collection(ctx.db, 'orders'));
  ctx.fs.onSnapshot(q, function (snapshot) {
    state.orders = snapshot.docs.map(function (d) {
      return Object.assign({ id: d.id }, d.data());
    });
    state.loading = false;
    state.error = null;
    render();
  }, function (error) {
    state.loading = false;
    state.error = (error && error.message) ? error.message : String(error);
    render();
  });
}

/* أسعار الحبة/الكيلو بتيجي من كتالوج المنتجات (نفس اللي بلوحة المنتجات) */
export function setProducts(list) {
  const map = {};
  (list || []).forEach(function (p) {
    if (p && p.id) map[p.id] = p;
  });
  state.products = map;
  render();
}

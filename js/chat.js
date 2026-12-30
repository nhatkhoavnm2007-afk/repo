/* Trợ lý AI + cổng hỗ trợ khách hàng, tìm món, đánh giá, trang Dữ liệu.
   - Tích hợp AI thật (Google Gemini / Groq / OpenAI / OpenRouter / Proxy) qua window.HVAI,
     có đầy đủ ngữ cảnh thực đơn, giá sau khuyến mãi, đơn hiện tại của bàn và hành động thêm giỏ/gọi nhân viên.
   - Tự động dự phòng sang AI nội bộ thông minh khi chưa cấu hình API key hoặc ngoại tuyến.
   - Trang Admin > Hỗ trợ khách: cấu hình AI, thử chat AI trực tiếp, AI gợi ý trả lời và AI tự động trả lời khách. */
(function () {
'use strict';
const A = window.HVAPP, S = window.Store, D = window.HV_DATA, AI = window.HVAI;
const { $, $$, esc, fmt } = A;

/* ---------- xử lý chữ ---------- */
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9%\s]/g, ' ').replace(/\s+/g, ' ').trim();
const has = (q, ...ws) => ws.some(w => new RegExp('(^| )' + w + '( |$)').test(q));
const NUMW = { mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10 };
const SYN = {
  uyenuong: ['uyen uong', 'lau 2 ngan', 'lau hai ngan', '2 ngan', 'hai ngan'], tuxuyen: ['tu xuyen', 'cay te', 'lau cay'], namthanh: ['lau nam', 'nam thanh', 'thanh mat'],
  thai: ['lau thai', 'tomyum', 'tom yum', 'thai'], cachua: ['ca chua'], bomy: ['bo my', 'ba chi bo', 'bo thai lat'], wagyu: ['wagyu', 'bo uc', 'bo wagyu'],
  bacbo: ['bo cuon', 'cuon mo', 'bo cuon mo'], cuu: ['cuu', 'thit cuu'], heo: ['heo', 'lon', 'ba chi heo', 'iberico'], tom: ['tom', 'tom su'], muc: ['muc', 'muc ong'],
  sodiep: ['so diep', 'diep', 'hokkaido'], vien: ['vien', 'ca vien', 'bo vien', 'tom vien', 'vien tha lau'], kimcham: ['kim cham', 'nam kim cham'],
  namtonghop: ['nam tong hop', 'nam dong co', 'nam huong'], dauhu: ['dau hu', 'dau phu', 'tau hu'], rau: ['rau', 'rau tong hop', 'cai', 'cai thao'],
  ngo: ['ngo', 'bap'], mikeo: ['mi keo', 'mi', 'mi tuoi'], mien: ['mien', 'mien khoai lang'], tratac: ['tra tac', 'tac'], tradao: ['tra dao', 'dao'],
  bia: ['bia', 'bia tuoi'], khucbach: ['khuc bach', 'che', 'trang mieng'],
};
function dishKeys() {
  const keys = [];
  A.menu().forEach(m => { const ks = new Set([norm(m.name)].concat(SYN[m.id] || SYN[m.model] || [])); ks.forEach(k => k && keys.push([k, m.id])); });
  return keys.sort((a, b) => b[0].length - a[0].length);
}
/* tìm các món trong câu, kèm số lượng đứng trước ("2 bo my", "hai phan tom") */
function findDishes(q) {
  let rest = ' ' + q + ' '; const out = [];
  dishKeys().forEach(([k, id]) => {
    const re = new RegExp('(?:(\\d+|' + Object.keys(NUMW).join('|') + ')\\s+(?:phan |dia |ly |chai |coc |nồi |noi |khay |suat )?)?' + k.replace(/ /g, '\\s+') + '(?= )', 'g');
    rest = rest.replace(re, (m0, n) => { const qty = n ? (+n || NUMW[n] || 1) : 1; const ex = out.find(x => x.id === id); if (ex) ex.qty += qty; else out.push({ id, qty: Math.min(qty, 20), explicit: !!n }); return ' '; });
  });
  return out;
}
function parseBudget(q) {
  let m = q.match(/(\d+(?:[.,]\d+)?)\s*(tr|trieu)\b/);
  if (m) return Math.round(parseFloat(m[1].replace(',', '.')) * 1000000);
  m = q.match(/(\d+)\s*(k|ngan|nghin)\b/);
  if (m) return parseInt(m[1], 10) * 1000;
  m = q.match(/(\d{3})\s?000\b/);
  if (m) return parseInt(m[1], 10) * 1000;
  return 0;
}

/* ---------- trạng thái chat trên iPad ---------- */
const LOG_KEY = () => 'hv:chat:' + A.getTable();
let log = [], mode = 'bot', seen = new Set(), unread = 0, since = 0, busy = false, lastMentionedIds = [];
function loadLog() {
  try { const j = JSON.parse(sessionStorage.getItem(LOG_KEY()) || 'null'); if (j) { log = j.log || []; mode = j.mode || 'bot'; since = j.since || Date.now(); seen = new Set(j.seen || []); return; } } catch (e) { /* */ }
  log = []; mode = 'bot'; since = Date.now(); seen = new Set();
}
function saveLog() { try { sessionStorage.setItem(LOG_KEY(), JSON.stringify({ log: log.slice(-80), mode, since, seen: Array.from(seen).slice(-200) })); } catch (e) { /* */ } }
function reset() { try { sessionStorage.removeItem(LOG_KEY()); } catch (e) { /* */ } loadLog(); unread = 0; lastMentionedIds = []; badge(); if ($('#chatD.on')) render(); }

function push(from, html, chips, extra) {
  log.push(Object.assign({ from, html, chips: chips || null, t: Date.now() }, extra || {}));
  saveLog(); render();
}
const bot = (html, chips, extra) => push('bot', html, chips, extra);
const BASE_CHIPS = [['Món bán chạy', 'q:món bán chạy'], ['Gợi ý cho 4 người', 'q:gợi ý cho 4 người'], ['Khuyến mãi hôm nay', 'q:khuyến mãi'], ['Món chay', 'q:món chay'], ['Không ăn cay', 'q:món không cay'], ['Món của tôi tới đâu rồi?', 'q:món của tôi'], ['Thanh toán', 'q:thanh toán'], ['Gặp nhân viên', 'staff']];

function aiHeaderText() {
  const cfg = AI ? AI.getConfig() : { enabled: false };
  if (!cfg.enabled) return '<b class="live">●</b> Nhắn trực tiếp với nhân viên';
  const st = AI.statusInfo(cfg);
  const badgeTxt = st.kind === 'remote' ? `<span class="aibadge">AI</span> ${esc(cfg.botName || 'Trợ lý AI')}` : esc(cfg.botName || 'Trợ lý ảo');
  return mode === 'staff'
    ? '<b class="live">●</b> Đang nhắn với nhân viên · <button class="lk" data-chip="bot">Quay lại AI</button>'
    : `${badgeTxt} · <button class="lk" data-chip="staff">Nhắn nhân viên</button>`;
}

function render() {
  const el = $('#chatLog'); if (!el) return;
  const rows = log.map((m, i) => {
    const who = m.from === 'staff'
      ? (m.ai ? '<span class="who">🤖 Trợ lý AI · Quầy hỗ trợ</span>' : '<span class="who">Nhân viên</span>')
      : (m.from === 'bot' && m.aiTag ? `<span class="who">${esc(m.aiTag)}</span>` : '');
    return `<div class="cm ${m.from}${m.ai ? ' isai' : ''}">${who}<div class="bub">${m.html}</div>${m.chips && i === log.length - 1 ? `<div class="cchips">${m.chips.map(c => `<button data-chip="${esc(c[1])}">${esc(c[0])}</button>`).join('')}</div>` : ''}</div>`;
  });
  if (busy) rows.push('<div class="cm bot typing"><div class="bub"><i></i><i></i><i></i></div></div>');
  el.innerHTML = rows.join('');
  el.scrollTop = el.scrollHeight;
  const cm = $('#chatMode'); if (cm) cm.innerHTML = aiHeaderText();
  const cfg = AI ? AI.getConfig() : { enabled: true };
  const isStaff = mode === 'staff' || !cfg.enabled;
  $$('#chatTabs [data-chip]').forEach(b => {
    const k = b.dataset.chip;
    b.classList.toggle('on', (k === 'staff') === isStaff);
    if (k === 'bot') b.hidden = !cfg.enabled;
  });
  const qbar = $('#chatQuick'); if (qbar) qbar.hidden = isStaff;
  const cq = $('#chatQ');
  if (cq) {
    cq.placeholder = isStaff ? 'Nhắn cho nhân viên…' : 'Hỏi AI bất cứ gì: “gợi ý 4 người tầm 1 triệu”, “thêm 2 bò Mỹ”…';
  }
}
function badge() {
  const b = $('#kChatN'); if (b) b.textContent = unread || '';
  const f = $('#aiFabN'); if (f) f.textContent = unread || '';
}
function open() {
  unread = 0; badge();
  const cfg = AI ? AI.getConfig() : { enabled: true, botName: 'Trợ lý AI' };
  if (!cfg.enabled) mode = 'staff';
  if (!log.length) {
    const c = A.cfg();
    if (!cfg.enabled) {
      bot(`Xin chào! Bạn hãy nhập tin nhắn bên dưới để nhắn trực tiếp với nhân viên của <b>${esc(c.name)}</b>.`, [['Gọi nhân viên tới bàn', 'call:staff'], ['Xem món đã gọi', 'orders']]);
    } else {
      const st = AI.statusInfo(cfg);
      const bName = cfg.botName || 'Trợ lý AI';
      const label = norm(bName).includes(norm(c.name)) ? `<b>${esc(bName)}</b>` : `<b>${esc(bName)}</b> của <b>${esc(c.name)}</b>`;
      const intro = st.kind === 'remote'
        ? `Xin chào! Mình là ${label}. Bạn có thể hỏi tự nhiên về thực đơn, gợi ý theo số người hoặc ngân sách, đặt món vào giỏ, xem trạng thái bếp hoặc thanh toán QR nhé!`
        : `Xin chào! Mình là ${label}. Mình có thể gợi ý món, báo giá và khuyến mãi, thêm món vào giỏ giúp bạn, gọi nhân viên hoặc hỗ trợ thanh toán.`;
      bot(intro, BASE_CHIPS, { text: `Xin chào! Mình là ${bName}.` });
    }
  } else render();
  setTimeout(() => { const q = $('#chatQ'); if (q && matchMedia('(pointer:fine)').matches) q.focus(); }, 250);
}

/* ---------- thẻ món trong chat ---------- */
function dishCard(id, qty, sim) {
  const m = A.item(id); if (!m) return '';
  const pr = A.priceOf(m, new Date()), off = m.on === false;
  return `<div class="cdish"><button class="cdimg" ${sim ? 'type="button" disabled' : `data-chip="open:${esc(id)}"`}>${A.img(m, '', 200)}</button><div><b>${esc(m.name)}</b><span class="mut">${esc(m.desc || '')}</span><span class="cpr">${off ? 'Tạm hết' : fmt(pr.price)}${pr.price < pr.orig && !off ? ` <s>${fmt(pr.orig)}</s>` : ''}</span></div>${off || sim ? '' : `<button class="cadd" data-chip="add:${esc(id)}:${qty || 1}" aria-label="Thêm ${esc(m.name)}">+${qty > 1 ? qty : ''}</button>`}</div>`;
}
const list = (ids, sim) => ids && ids.length ? `<div class="clist">${ids.map(id => dishCard(id, 1, sim)).join('')}</div>` : '';
function bestIds(n) {
  const cnt = {}; A.bills().filter(b => b.status === 'paid').forEach(b => (b.items || []).forEach(l => cnt[l.id] = (cnt[l.id] || 0) + l.qty));
  const on = A.menu().filter(m => m.on !== false);
  const ranked = on.slice().sort((a, b) => (cnt[b.id] || 0) - (cnt[a.id] || 0) || ((b.tags || []).includes('best') - (a.tags || []).includes('best')));
  return ranked.slice(0, n).map(m => m.id);
}
function combo(n, maxBudget) {
  n = Math.max(1, Math.min(20, n)); const on = id => { const m = A.item(id); return m && m.on !== false; };
  const pick = (ids, k) => ids.filter(on).slice(0, k);
  const lines = [];
  const pots = Math.ceil(n / 5); pick(['uyenuong', 'tuxuyen', 'thai', 'namthanh', 'cachua'], 1).forEach(id => lines.push([id, pots]));
  const meats = Math.max(1, Math.round(n * 0.75)); const mi = pick(['bomy', 'bacbo', 'heo', 'wagyu', 'cuu'], Math.min(3, meats));
  mi.forEach((id, i) => lines.push([id, Math.ceil(meats / mi.length) - (i === mi.length - 1 && meats % mi.length ? 1 : 0) || 1]));
  if (n >= 2) pick(['tom', 'vien', 'muc'], n >= 4 ? 2 : 1).forEach(id => lines.push([id, 1]));
  pick(['rau', 'kimcham'], 2).forEach(id => lines.push([id, Math.max(1, Math.round(n / 3))]));
  pick(['dauhu'], 1).forEach(id => lines.push([id, 1])); pick(['mikeo'], 1).forEach(id => lines.push([id, Math.max(1, Math.round(n / 3))]));
  pick(['tradao'], 1).forEach(id => lines.push([id, n]));
  if (maxBudget && maxBudget > 150000) {
    // cắt bớt số lượng món đắt nếu vượt ngân sách
    let guard = 20;
    while (comboTotal(lines) > maxBudget && lines.length > 2 && guard--) {
      let idx = -1, bestP = -1;
      lines.forEach(([id, q], i) => {
        if (i === 0) return;
        const p = A.priceOf(A.item(id), new Date()).price;
        if (q > 1 && p > bestP) { bestP = p; idx = i; }
      });
      if (idx >= 0) lines[idx][1]--;
      else lines.pop();
    }
  }
  return lines;
}
const comboTotal = lines => lines.reduce((a, [id, q]) => a + A.priceOf(A.item(id), new Date()).price * q, 0);

/* ---------- bộ não nội bộ thông minh (dự phòng khi chưa gắn API key / ngoại tuyến) ---------- */
function buildLocalReply(raw, opts) {
  opts = opts || {};
  const sim = !!opts.simulate;
  const tbl = opts.table != null ? opts.table : A.getTable();
  const q = norm(raw);
  if (!q) return null;
  const c = A.cfg(), now = new Date();
  let dishes = findDishes(q);
  if (!dishes.length && lastMentionedIds.length && /\b(mon do|mon nay|phan do|phan nay|them no|lay no|dat no)\b/.test(q)) {
    const qtyM = q.match(/\b(\d+|mot|hai|ba|bon|nam)\b/);
    const qn = qtyM ? (+qtyM[1] || NUMW[qtyM[1]] || 1) : 1;
    dishes = [{ id: lastMentionedIds[0], qty: qn, explicit: true }];
  }
  const ppl = (q.match(/(\d+|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi) (nguoi|khach|ban)\b/) || [])[1];
  const budget = parseBudget(q);

  if (has(q, 'nhan vien', 'gap nguoi', 'nguoi that', 'quan ly', 'khieu nai', 'phan nan', 'bao loi', 'gop y')) {
    return { handoff: true, text: 'Mình đã chuyển sang nhân viên.' };
  }
  if (/\b(huy|bo|xoa) (mon|gio)/.test(q)) {
    return { html: 'Món đã gửi bếp thì cần nhân viên huỷ giúp. Món còn trong giỏ thì bạn mở <b>Giỏ món</b> và bấm “−” để bớt.', chips: [['Mở giỏ món', 'cart'], ['Nhắn nhân viên', 'staff']], text: 'Món đã gửi bếp cần nhân viên huỷ giúp.' };
  }
  if (dishes.length && (dishes.some(d => d.explicit) && has(q, 'cho', 'xin') || has(q, 'them', 'goi', 'lay', 'order', 'dat', 'cho toi', 'cho minh', 'cho em', 'cho anh', 'cho chi', 'muon an', 'an'))) {
    const ok = [];
    dishes.forEach(d => {
      const m = A.item(d.id);
      if (m && m.on !== false) {
        if (!sim) A.addToCart(d.id, d.qty, '');
        ok.push(d.qty + ' × ' + esc(m.name));
      }
    });
    if (ok.length) {
      lastMentionedIds = dishes.map(d => d.id);
      return {
        html: `${sim ? '<span class="aiact">⚡ Hành động thử nghiệm: thêm vào giỏ</span><br>' : ''}Đã thêm vào giỏ: <b>${ok.join(', ')}</b>. Khi chọn xong, bạn bấm “Gửi bếp” để bếp làm ngay nhé.`,
        chips: [['Xem giỏ & gửi bếp', 'cart'], ['Gợi ý thêm món', 'q:món bán chạy']],
        text: 'Đã thêm vào giỏ: ' + ok.join(', '),
      };
    }
    return { html: 'Món bạn chọn đang tạm hết, bạn xem món khác nhé.', chips: BASE_CHIPS, text: 'Món bạn chọn đang tạm hết.' };
  }
  if (ppl || (budget && has(q, 'goi y', 'combo', 'tam', 'khoang', 'ngan sach', 'an gi', 'nen goi'))) {
    const n = ppl ? (+ppl || NUMW[ppl] || 2) : Math.max(2, Math.min(8, Math.round(budget / 250000) || 2));
    const ls = combo(n, budget);
    lastMentionedIds = ls.map(x => x[0]);
    return {
      html: `Gợi ý cho <b>${n} người</b>${budget ? ` (ngân sách khoảng ${fmt(budget)})` : ''} — tổng tạm tính <b>${fmt(comboTotal(ls))}</b> (đã trừ ưu đãi món):<div class="clist">${ls.map(([id, k]) => dishCard(id, k, sim)).join('')}</div>`,
      chips: [['Thêm cả combo vào giỏ', 'combo:' + n], ['Mở giỏ món', 'cart']],
      text: `Gợi ý combo cho ${n} người khoảng ${fmt(comboTotal(ls))}.`,
    };
  }
  if (budget && has(q, 'duoi', 're', 'nho hon', 'it hon')) {
    const ids = A.menu().filter(m => m.on !== false && A.priceOf(m, now).price <= budget).sort((a, b) => A.priceOf(a, now).price - A.priceOf(b, now).price).slice(0, 6).map(m => m.id);
    lastMentionedIds = ids;
    return {
      html: ids.length ? `Các món dưới <b>${fmt(budget)}</b> hiện đang phục vụ:` + list(ids, sim) : `Hiện chưa có món nào dưới ${fmt(budget)}, món nhẹ nhất từ ${fmt(Math.min(...A.menu().filter(m => m.on !== false).map(m => A.priceOf(m, now).price)))}.`,
      chips: [['Món bán chạy', 'q:món bán chạy'], ['Khuyến mãi hôm nay', 'q:khuyến mãi']],
      text: `Các món dưới ${fmt(budget)}.`,
    };
  }
  if (dishes.length && has(q, 'gia', 'bao nhieu', 'nhieu tien', 'may tien', 'bn')) {
    lastMentionedIds = dishes.map(d => d.id);
    return {
      html: dishes.map(d => { const m = A.item(d.id), p = A.priceOf(m, now); return `<b>${esc(m.name)}</b>: ${fmt(p.price)}${p.price < p.orig ? ` (giá gốc ${fmt(p.orig)}, đang giảm nhờ “${esc(p.promo.name)}”)` : ''}${m.on === false ? ' · <i>tạm hết</i>' : ''}`; }).join('<br>') + list(dishes.map(d => d.id), sim),
      text: 'Đã báo giá món bạn hỏi.',
    };
  }
  if (dishes.length && has(q, 'cay', 'chay', 'co cay', 'an chay')) {
    lastMentionedIds = dishes.map(d => d.id);
    return {
      html: dishes.map(d => { const m = A.item(d.id), t = m.tags || []; return `<b>${esc(m.name)}</b>: ${t.includes('spicy') ? 'có vị cay (có thể ghi chú “ít cay”)' : 'không cay'}${t.includes('veg') ? ', người ăn chay dùng được' : ''}.`; }).join('<br>') + list(dishes.map(d => d.id), sim),
      text: 'Đã kiểm tra vị cay/chay của món.',
    };
  }
  if (has(q, 'ban chay', 'ngon nhat', 'goi y', 'nen an', 'nen goi', 'dac biet', 'recommend', 'signature', 'mon ngon', 'ngon', 'hot')) {
    const ids = bestIds(5); lastMentionedIds = ids;
    return { html: 'Đây là các món được gọi nhiều nhất ở quán:' + list(ids, sim), chips: [['Gợi ý cho 4 người', 'q:gợi ý cho 4 người'], ['Món chay', 'q:món chay']], text: 'Đây là các món bán chạy nhất ở quán.' };
  }
  if (has(q, 'chay', 'an chay', 'thuan chay', 'vegan')) {
    const ids = A.menu().filter(m => (m.tags || []).includes('veg') && m.on !== false).map(m => m.id); lastMentionedIds = ids;
    return { html: 'Các món chay được (nước lẩu nấm là lựa chọn hợp nhất):' + list(ids, sim), text: 'Các món chay của quán.' };
  }
  if (has(q, 'khong cay', 'it cay', 'tre em', 'em be', 'con nit', 'tre nho', 'nguoi gia')) {
    const ids = A.menu().filter(m => m.cat === 'lau' && !(m.tags || []).includes('spicy') && m.on !== false).map(m => m.id); lastMentionedIds = ids;
    return { html: 'Nước lẩu không cay, hợp cho trẻ em và người lớn tuổi. Với lẩu cay, bạn có thể ghi chú “ít cay” khi thêm món.' + list(ids, sim), text: 'Các nước lẩu không cay.' };
  }
  if (has(q, 'cay', 'cay nhat', 'that cay')) {
    const ids = A.menu().filter(m => (m.tags || []).includes('spicy') && m.on !== false).map(m => m.id); lastMentionedIds = ids;
    return { html: 'Các món cay của quán:' + list(ids, sim), text: 'Các món cay của quán.' };
  }
  if (has(q, 'hai san', 'tom', 'muc', 'so')) {
    const ids = A.menu().filter(m => m.cat === 'haisan' && m.on !== false).map(m => m.id); lastMentionedIds = ids;
    return { html: 'Nhóm hải sản & viên thả lẩu đang có:' + list(ids, sim), text: 'Danh sách hải sản đang bán.' };
  }
  if (has(q, 'do uong', 'nuoc uong', 'uong gi', 'nuoc', 'trang mieng')) {
    const ids = A.menu().filter(m => m.cat === 'uong' && m.on !== false).map(m => m.id); lastMentionedIds = ids;
    return { html: 'Đồ uống & tráng miệng của quán:' + list(ids, sim), text: 'Danh sách đồ uống và tráng miệng.' };
  }
  if (has(q, 'khuyen mai', 'giam gia', 'uu dai', 'sale', 'voucher', 'km', 'giam')) {
    const act = A.promos().filter(p => A.promoActive(p, now));
    return {
      html: act.length ? 'Ưu đãi đang áp dụng lúc này:<ul>' + act.map(p => `<li><b>${esc(p.name)}</b> (${A.promoValue(p)}): ${esc(p.desc || A.promoScope(p))}</li>`).join('') + '</ul>Giá trên thực đơn đã tự trừ ưu đãi theo món. Ưu đãi hoá đơn được tính khi thanh toán.' : 'Hiện chưa có chương trình khuyến mãi nào. Bạn quay lại sau nhé!',
      text: act.length ? 'Đang có ' + act.length + ' chương trình khuyến mãi.' : 'Chưa có khuyến mãi.',
    };
  }
  if (has(q, 'wifi', 'wi fi', 'mat khau', 'pass', 'password', 'mang')) {
    return { html: c.wifi ? `Wi‑Fi của quán: <b>${esc(c.wifi)}</b>` : 'Quán chưa cài thông tin Wi‑Fi, bạn hỏi nhân viên giúp mình nhé.', text: c.wifi || 'Chưa cài Wi-Fi.' };
  }
  if (has(q, 'gio mo cua', 'mo cua', 'dong cua', 'may gio', 'gio', 'bao gio')) {
    return { html: `Giờ mở cửa: <b>${esc(c.hours || 'chưa cập nhật')}</b>.`, text: 'Giờ mở cửa: ' + (c.hours || '') };
  }
  if (has(q, 'dia chi', 'o dau', 'cho nao', 'duong', 'chi nhanh', 'ban do')) {
    return { html: `Địa chỉ: <b>${esc(c.address || '')}</b>.`, text: 'Địa chỉ: ' + (c.address || '') };
  }
  if (has(q, 'so dien thoai', 'sdt', 'hotline', 'dien thoai', 'lien he', 'dat ban')) {
    return { html: `Điện thoại / đặt bàn: <b>${esc(c.phone || '')}</b>.`, text: 'Điện thoại: ' + (c.phone || '') };
  }
  if (has(q, 'thanh toan', 'tinh tien', 'hoa don', 'bill', 'chuyen khoan', 'qr', 'tra tien', 'quet ma', 'the', 'tien mat')) {
    const op = A.openOrders(tbl);
    if (!op.length) return { html: `${esc(A.tName(tbl))} chưa gọi món nào nên chưa có hoá đơn.`, text: 'Bàn chưa gọi món nào.' };
    const t = A.calc(A.mergeLines(op));
    return {
      html: `Tổng dự kiến của ${esc(A.tName(tbl))}: <b>${fmt(t.total)}</b> (đã gồm ưu đãi và VAT ${t.vatPct}%). Quán nhận tiền mặt, thẻ và chuyển khoản QR.`,
      chips: [['Chuyển khoản bằng QR', 'qr'], ['Gọi nhân viên tính tiền', 'call:bill'], ['Xem món đã gọi', 'orders']],
      text: `Tổng dự kiến ${fmt(t.total)}.`,
    };
  }
  if (has(q, 'nuoc lau', 'them nuoc', 'cham nuoc', 'can nuoc', 'het nuoc')) {
    if (!sim) A.call('broth');
    return { html: `${sim ? '<span class="aiact">⚡ Hành động thử nghiệm: gọi thêm nước lẩu</span><br>' : ''}Mình đã báo nhân viên mang thêm nước lẩu ra bàn bạn rồi nhé.`, text: 'Đã báo nhân viên mang thêm nước lẩu.' };
  }
  if (has(q, 'chen', 'dua', 'muong', 'khan', 'bat', 'ly', 'coc', 'da', 'nuoc cham', 'tuong', 'sot')) {
    if (!sim) A.call('tools');
    return { html: `${sim ? '<span class="aiact">⚡ Hành động thử nghiệm: gọi thêm chén đũa</span><br>' : ''}Mình đã báo nhân viên mang thêm chén đũa, khăn và đồ chấm ra bàn.`, text: 'Đã báo nhân viên mang thêm chén đũa.' };
  }
  if (has(q, 'mon cua toi', 'bao lau', 'lau qua', 'cham qua', 'chua len', 'chua co', 'trang thai', 'toi dau', 'den dau', 'doi lau', 'chua thay')) {
    const op = A.openOrders(tbl);
    if (!op.length) return { html: `${esc(A.tName(tbl))} chưa gửi món nào cho bếp. Bạn chọn món rồi bấm “Gửi bếp” nhé.`, text: 'Bàn chưa gửi món.' };
    const old = op.filter(o => o.status !== 'served' && Date.now() - o.t > 15 * 60000);
    return {
      html: op.map(o => `Lượt gọi lúc ${A.hm(o.t)}: <b>${A.ST[o.status] || o.status}</b> (${o.items.reduce((a, l) => a + l.qty, 0)} món)`).join('<br>') + (old.length ? '<br>Có lượt gọi chờ hơn 15 phút, mình nhắc nhân viên giúp bạn nhé?' : ''),
      chips: old.length ? [['Nhắc bếp giúp tôi', 'remind'], ['Xem món đã gọi', 'orders']] : [['Xem món đã gọi', 'orders']],
      text: 'Đã kiểm tra trạng thái món đã gọi.',
    };
  }
  if (has(q, 'gio hang', 'gio mon', 'da chon', 'trong gio')) {
    const ls = sim ? [] : A.cartLines();
    return { html: ls.length ? 'Trong giỏ đang có: ' + ls.map(l => `${l.qty} × ${esc(l.name)}`).join(', ') + '.' : 'Giỏ món đang trống.', chips: [['Mở giỏ món', 'cart']], text: 'Đã kiểm tra giỏ món.' };
  }
  if (has(q, 'di ung', 'dau phong', 'lac', 'gluten', 'sua', 'hai san', 'tom cua', 'bau', 'mang thai')) {
    return { html: 'Nếu bạn dị ứng (hải sản, đậu phộng, sữa…), hãy ghi chú ở từng món hoặc nhắn nhân viên để bếp tách riêng dụng cụ. Nước lẩu nấm và lẩu cà chua không có hải sản.', chips: [['Nhắn nhân viên', 'staff'], ['Món chay', 'q:món chay']], text: 'Tư vấn dị ứng.' };
  }
  if (has(q, 'thuc don', 'menu', 'co mon gi', 'co gi', 'danh muc', 'mon an')) {
    return { html: 'Thực đơn có: ' + D.CATS.map(ct => `<button class="lk" ${sim ? 'type="button" disabled' : `data-chip="cat:${ct.id}"`}>${esc(ct.name)}</button>`).join(' · ') + '.', text: 'Danh mục thực đơn.' };
  }
  if (dishes.length) {
    lastMentionedIds = dishes.map(d => d.id);
    return { html: 'Món bạn hỏi đây:' + list(dishes.map(d => d.id), sim), text: 'Thông tin món bạn hỏi.' };
  }
  if (has(q, 'xin chao', 'chao', 'hello', 'hi', 'alo', 'ban oi', 'em oi', 'shop')) {
    return { html: 'Chào bạn! Bạn cần mình giúp gì nè?', chips: BASE_CHIPS, text: 'Chào bạn!' };
  }
  if (has(q, 'cam on', 'thanks', 'thank', 'ok', 'oke', 'tot', 'tuyet')) {
    return { html: 'Cảm ơn bạn! Chúc bạn ngon miệng 🍲', chips: BASE_CHIPS.slice(0, 4), text: 'Cảm ơn bạn!' };
  }
  const kn = AI && AI.getConfig().knowledge;
  if (kn) {
    const words = q.split(' ').filter(w => w.length >= 3);
    const knLines = kn.split(/\r?\n/).filter(line => words.some(w => norm(line).includes(w)));
    if (knLines.length) {
      return { html: knLines.map(l => esc(l)).join('<br>'), chips: BASE_CHIPS.slice(0, 4), text: knLines.join(' ') };
    }
  }
  return { html: 'Mình chưa hiểu rõ ý bạn lắm. Bạn thử hỏi theo các gợi ý bên dưới, hoặc nhắn trực tiếp cho nhân viên nhé.', chips: BASE_CHIPS, text: 'Chưa hiểu rõ câu hỏi.' };
}

/* ---------- thực thi kết quả AI thật (LLM) cho khách / hộp thử nghiệm ---------- */
function renderAIResult(res, opts) {
  opts = opts || {};
  const sim = !!opts.simulate;
  const actionNotes = [];
  let handoffReason = '';
  let askQR = false;

  (res.actions || []).forEach(act => {
    if (!act || typeof act !== 'object') return;
    if (act.type === 'add_cart' && act.id) {
      const m = A.item(act.id);
      const qty = Math.max(1, Math.min(20, +act.qty || 1));
      const note = String(act.note || '').slice(0, 80);
      if (m && m.on !== false) {
        if (!sim) A.addToCart(m.id, qty, note);
        actionNotes.push(`${sim ? '⚡ Thử nghiệm thêm giỏ' : '✓ Đã thêm vào giỏ'}: ${qty} × ${m.name}${note ? ` (${note})` : ''}`);
      }
    } else if (act.type === 'call' && ['staff', 'broth', 'tools', 'bill'].includes(act.kind)) {
      const map = { staff: 'gọi nhân viên tới bàn', broth: 'thêm nước lẩu', tools: 'thêm chén đũa/khăn', bill: 'yêu cầu thanh toán' };
      if (!sim) A.call(act.kind);
      actionNotes.push(`${sim ? '⚡ Thử nghiệm báo nhân viên' : '✓ Đã báo nhân viên'}: ${map[act.kind]}`);
    } else if (act.type === 'qr') {
      askQR = true;
    } else if (act.type === 'handoff') {
      handoffReason = String(act.reason || 'Khách cần nhân viên hỗ trợ trực tiếp');
    }
  });

  if (res.dishes && res.dishes.length) lastMentionedIds = res.dishes.slice();
  let html = AI.formatRich(res.reply);
  if (actionNotes.length) {
    html += '<div class="aiacts">' + actionNotes.map(n => `<span class="aiact">${esc(n)}</span>`).join('') + '</div>';
  }
  if (res.dishes && res.dishes.length) html += list(res.dishes, sim);

  const chips = (res.chips || []).slice(0, 4);
  if (actionNotes.some(n => n.includes('giỏ')) && !chips.some(c => c[1] === 'cart')) chips.unshift(['Xem giỏ & gửi bếp', 'cart']);
  if (askQR && !chips.some(c => c[1] === 'qr')) chips.unshift(['Chuyển khoản bằng QR', 'qr']);

  return {
    html,
    chips: chips.length ? chips : null,
    handoffReason,
    aiTag: `🤖 ${res.model || res.provider || 'AI'}`,
    text: res.reply,
  };
}

async function answer(raw) {
  const q = String(raw || '').trim(); if (!q) return;
  const cfg = AI ? AI.getConfig() : { enabled: false };
  if (AI && AI.isRemoteReady(cfg)) {
    busy = true; render();
    const hist = log.slice(0, -1).filter(m => m.from === 'me' || m.from === 'bot').slice(-8).map(m => ({
      role: m.from === 'me' ? 'user' : 'assistant',
      content: m.text || (m.html || '').replace(/<[^>]+>/g, ' ').trim(),
    }));
    const res = await AI.askGuest(q, hist, { table: A.getTable(), simulate: false });
    busy = false;
    if (res && res.source === 'remote') {
      const out = renderAIResult(res, { simulate: false });
      bot(out.html, out.chips, { aiTag: out.aiTag, text: out.text });
      if (out.handoffReason) {
        mode = 'staff'; saveLog();
        S.set('msgs', S.newId('m'), { table: String(A.getTable()), from: 'guest', text: `[AI chuyển nhân viên] ${q} (${out.handoffReason})`, t: Date.now() });
        render();
      }
      return;
    }
  }
  const loc = buildLocalReply(q, { simulate: false, table: A.getTable() });
  if (!loc) return;
  if (loc.handoff) { toStaff(true); return; }
  bot(loc.html, loc.chips || null, { text: loc.text || q });
}

function toStaff(fromBot) {
  mode = 'staff'; saveLog();
  bot('Mình đã chuyển sang <b>nhân viên</b>. Bạn nhập tin nhắn, nhân viên sẽ trả lời ngay tại đây.' + (fromBot ? ' Mình cũng đã báo nhân viên tới bàn.' : ''), fromBot ? null : [['Gọi nhân viên tới bàn', 'call:staff']], { text: 'Đã chuyển sang nhân viên.' });
  if (fromBot) A.call('staff');
}
function send(text) {
  text = String(text || '').trim().slice(0, 300); if (!text || busy) return;
  push('me', esc(text), null, { text });
  const cfg = AI ? AI.getConfig() : { enabled: true };
  if (mode === 'staff' || !cfg.enabled) {
    S.set('msgs', S.newId('m'), { table: String(A.getTable()), from: 'guest', text, t: Date.now() });
    return;
  }
  setTimeout(() => answer(text), 120);
}
function chip(v) {
  if (v.startsWith('q:')) { send(v.slice(2)); return; }
  if (v === 'staff') { if (mode === 'staff') return; toStaff(false); return; }
  if (v === 'bot') { if (mode === 'bot') return; mode = 'bot'; saveLog(); bot('Trợ lý AI đây! Bạn cần mình giúp gì nè?', BASE_CHIPS, { text: 'Quay lại trợ lý AI.' }); return; }
  if (v === 'cart') { A.openDrawer('cartD'); return; }
  if (v === 'orders') { A.openDrawer('ordD'); return; }
  if (v === 'qr') { A.kQR(); return; }
  if (v === 'remind') { A.call('staff'); S.set('msgs', S.newId('m'), { table: String(A.getTable()), from: 'guest', text: '[Trợ lý] Khách nhắc: có món chờ hơn 15 phút.', t: Date.now() }); bot('Đã nhắc nhân viên và bếp. Xin lỗi bạn vì phải chờ!', null, { text: 'Đã nhắc bếp.' }); return; }
  if (v.startsWith('call:')) { A.call(v.slice(5)); bot('Đã báo nhân viên rồi nhé.', null, { text: 'Đã báo nhân viên.' }); return; }
  if (v.startsWith('open:')) { A.closeDrawers(); A.openDish(v.slice(5)); return; }
  if (v.startsWith('add:')) { const [, id, k] = v.split(':'); const m = A.item(id); if (m && m.on !== false) { A.addToCart(id, +k || 1, ''); bot(`Đã thêm ${+k || 1} × <b>${esc(m.name)}</b> vào giỏ.`, [['Xem giỏ & gửi bếp', 'cart']], { text: `Đã thêm ${m.name}.` }); } return; }
  if (v.startsWith('combo:')) { const ls = combo(+v.slice(6)); ls.forEach(([id, k]) => A.addToCart(id, k, '')); bot(`Đã thêm combo ${ls.length} món vào giỏ. Bạn kiểm tra lại rồi bấm “Gửi bếp” nhé.`, [['Xem giỏ & gửi bếp', 'cart']], { text: 'Đã thêm combo vào giỏ.' }); return; }
  if (v.startsWith('cat:')) { A.closeDrawers(); const b = $(`#rail [data-kcat="${v.slice(4)}"]`); if (b) b.click(); return; }
}
/* tin nhắn nhân viên (hoặc AI tự động từ quầy) gửi về iPad */
function onMsgs() {
  if (!A.getTable()) return;
  const mine = S.all('msgs').filter(m => m.from === 'staff' && String(m.table) === String(A.getTable()) && m.t >= since && !seen.has(m.id)).sort((a, b) => a.t - b.t);
  if (!mine.length) return;
  mine.forEach(m => { seen.add(m.id); log.push({ from: 'staff', ai: !!m.ai, html: esc(m.text), text: m.text, t: m.t }); });
  mode = 'staff'; saveLog();
  if ($('#chatD.on')) render(); else { unread += mine.length; badge(); A.toast((mine[mine.length - 1].ai ? '🤖 AI: ' : 'Nhân viên: ') + mine[mine.length - 1].text, 5000); }
}

/* ---------- đánh giá sau bữa ăn (học từ app Haidilao/Grab) ---------- */
function rateHTML(table) {
  return `<div class="rate" data-rtable="${esc(table)}"><p class="mut sm" style="margin:0">Bạn thấy bữa ăn hôm nay thế nào?</p><div class="stars">${[1, 2, 3, 4, 5].map(i => `<button data-rate="${i}" aria-label="${i} sao">★</button>`).join('')}</div><div class="rtags">${['Món ngon', 'Phục vụ nhanh', 'Nhân viên thân thiện', 'Không gian đẹp', 'Món ra chậm', 'Giá cao'].map(t => `<button data-rtag="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>`;
}
document.addEventListener('click', e => {
  const st = e.target.closest('[data-rate]'), tg = e.target.closest('[data-rtag]');
  if (st) { const box = st.closest('.rate'); const n = +st.dataset.rate; $$('[data-rate]', box).forEach(b => b.classList.toggle('on', +b.dataset.rate <= n)); box.dataset.stars = n; saveRate(box); }
  if (tg) { tg.classList.toggle('on'); const box = tg.closest('.rate'); if (box.dataset.stars) saveRate(box); }
});
function saveRate(box) {
  const id = box.dataset.fid || (box.dataset.fid = S.newId('f'));
  S.set('feedback', id, { table: box.dataset.rtable, stars: +box.dataset.stars, tags: $$('[data-rtag].on', box).map(b => b.dataset.rtag), t: Date.now() });
  const p = box.querySelector('p'); if (p) p.textContent = 'Cảm ơn bạn đã đánh giá!';
}

/* ---------- tìm món nhanh ---------- */
document.addEventListener('input', e => {
  if (e.target.id !== 'kSearch') return;
  const q = norm(e.target.value);
  $$('#kgrid .dcard').forEach(card => { const t = norm(card.textContent); card.hidden = !!q && !q.split(' ').every(w => t.includes(w)); });
  $$('#kgrid .ksec').forEach(s => { s.hidden = !$$('.dcard', s).some(c => !c.hidden); });
  const none = q && !$$('#kgrid .dcard').some(c => !c.hidden); let nb = $('#kNone');
  if (none && !nb) { nb = document.createElement('p'); nb.id = 'kNone'; nb.className = 'mut'; $('#kgrid').prepend(nb); }
  if (nb) { nb.hidden = !none; nb.innerHTML = 'Không tìm thấy món phù hợp. <button class="lk" data-act="chatOpen">Hỏi trợ lý AI</button>'; }
});

/* ---------- sự kiện chat ---------- */
document.addEventListener('click', e => { const b = e.target.closest('[data-chip]'); if (b && b.closest('#chatD')) { e.preventDefault(); chip(b.dataset.chip); } });
document.addEventListener('submit', e => { if (e.target.id === 'chatF') { e.preventDefault(); const q = $('#chatQ'); send(q.value); q.value = ''; } });

/* ================= ADMIN: Hỗ trợ khách + Trung tâm AI ================= */
let supSel = null;
let aiPanel = 'none'; // 'none' | 'cfg' | 'test'
let aiDrafts = {}; // { [table]: { text, source, needsHuman, error } }
let aiDraftBusy = false;
let aiTestLog = [];
let aiTestBusy = false;
let aiTestTable = '1';
let aiPingResult = null;
const autoReplied = new Set();

const readKey = 'hv:supread';
const lastRead = () => { try { return JSON.parse(localStorage.getItem(readKey) || '{}'); } catch (e) { return {}; } };
function markRead(t) { const r = lastRead(); r[t] = Date.now(); try { localStorage.setItem(readKey, JSON.stringify(r)); } catch (e) { /* */ } }
function convs() {
  const by = {}; S.all('msgs').filter(m => Date.now() - m.t < 24 * 3600e3).forEach(m => { (by[m.table] = by[m.table] || []).push(m); });
  const r = lastRead();
  return Object.entries(by).map(([t, ms]) => { ms.sort((a, b) => a.t - b.t); return { t, ms, last: ms[ms.length - 1], unread: ms.filter(m => m.from === 'guest' && m.t > (r[t] || 0)).length }; }).sort((a, b) => b.last.t - a.last.t);
}
function unreadTotal() { return convs().reduce((a, c) => a + c.unread, 0); }
const QUICK = ['Dạ nhân viên tới bàn ngay ạ.', 'Dạ món đang được chuẩn bị, khoảng 5 phút nữa ạ.', 'Dạ quán đã nhận, cảm ơn anh/chị!', 'Dạ anh/chị vui lòng chờ một chút ạ.'];
const TEST_PROMPTS = ['Gợi ý cho 4 người tầm 1 triệu', 'Món nào không cay cho trẻ em?', 'Khuyến mãi hôm nay có gì?', 'Thêm 2 ba chỉ bò Mỹ và 1 trà đào'];

function aiStatusPill(st) {
  const cls = st.kind === 'remote' ? 'run' : st.kind === 'local' ? 'run' : st.kind === 'fallback' ? 'soon' : 'offp';
  return `<span class="pill ${cls}">🤖 ${esc(st.label)}</span>`;
}

function aiConfigHTML(cfg) {
  const prov = AI.PROVIDERS[cfg.provider] || AI.PROVIDERS.gemini;
  const models = prov.models || [];
  const customModel = models.includes(cfg.model) ? '' : cfg.model;
  return `<div class="card aicard" id="aiCfgCard">
    <div class="row" style="justify-content:space-between;margin-bottom:10px">
      <div><h3 style="margin:0">Cấu hình Trợ lý AI Hỗ trợ</h3><p class="mut sm" style="margin:2px 0 0">Gắn API key (Gemini miễn phí / Groq / OpenAI / Proxy) để nâng cấp AI hiểu ngữ cảnh sâu cho cả iPad và trang Hỗ trợ này.</p></div>
      <button type="button" class="lk" data-aip="close">Thu gọn</button>
    </div>
    <form id="aiCfgF" class="fgrid">
      <div class="row full" style="justify-content:space-between;gap:14px;background:var(--soft);padding:10px 12px;border-radius:12px">
        <label class="row" style="cursor:pointer;gap:10px"><span class="switch"><input type="checkbox" name="enabled" ${cfg.enabled ? 'checked' : ''}><span></span></span><span>Bật trợ lý AI cho khách trên iPad</span></label>
        <label class="row" style="cursor:pointer;gap:10px"><span class="switch"><input type="checkbox" name="autoReply" ${cfg.autoReply ? 'checked' : ''}><span></span></span><span>🤖 AI tự động trả lời tin nhắn khách gửi về quầy</span></label>
      </div>
      <label>Nhà cung cấp AI
        <select name="provider" id="aiProv">
          ${Object.entries(AI.PROVIDERS).map(([k, v]) => `<option value="${esc(k)}" ${k === cfg.provider ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}
        </select>
      </label>
      <label>Model AI
        <input name="model" id="aiModel" list="aiModelList" value="${esc(cfg.model)}" placeholder="${esc(prov.defaultModel)}">
        <datalist id="aiModelList">${models.map(m => `<option value="${esc(m)}">`).join('')}${customModel ? `<option value="${esc(customModel)}">` : ''}</datalist>
      </label>
      <label class="full" id="aiKeyWrap" ${cfg.provider === 'local' ? 'hidden' : ''}>
        API Key ${cfg.provider === 'custom' ? '(tuỳ chọn nếu máy chủ tự giữ khoá)' : ''}
        <div class="row" style="flex-wrap:nowrap">
          <input name="apiKey" id="aiKeyInp" type="password" autocomplete="off" value="${esc(cfg.apiKey || '')}" placeholder="${esc(prov.placeholder || 'Dán API key vào đây…')}">
          <button type="button" class="btn" id="aiEye" style="flex:none">Hiện</button>
        </div>
        <small class="mut" id="aiProvHint">${esc(prov.hint || '')}</small>
      </label>
      <label class="full" id="aiUrlWrap" ${cfg.provider === 'custom' ? '' : 'hidden'}>
        Endpoint URL (chuẩn OpenAI /v1/chat/completions)
        <input name="endpoint" value="${esc(cfg.endpoint || '')}" placeholder="https://your-ai-proxy.run.app/v1/chat/completions">
      </label>
      <label class="full row" id="aiShareWrap" ${cfg.provider === 'local' ? 'hidden' : ''} style="font-weight:500;cursor:pointer">
        <input type="checkbox" name="shareKey" ${cfg.shareKey ? 'checked' : ''} style="width:18px;height:18px;min-height:0">
        <span>Đồng bộ API key cho mọi iPad trong phòng nhà hàng <code>${esc(S.room)}</code> (tắt nếu chỉ muốn dùng AI trên máy quản lý này)</span>
      </label>
      <label>Tên trợ lý AI<input name="botName" maxlength="40" value="${esc(cfg.botName || '')}" placeholder="Trợ lý AI Hoả Vân"></label>
      <label>Phong cách trả lời
        <select name="tone">
          <option value="friendly" ${cfg.tone === 'friendly' ? 'selected' : ''}>Thân thiện, gần gũi</option>
          <option value="concise" ${cfg.tone === 'concise' ? 'selected' : ''}>Ngắn gọn, đi thẳng trọng tâm</option>
          <option value="formal" ${cfg.tone === 'formal' ? 'selected' : ''}>Trang trọng, nhà hàng cao cấp</option>
        </select>
      </label>
      <label class="full">Kiến thức & quy định riêng của nhà hàng (AI luôn đọc trước khi trả lời)
        <textarea name="knowledge" rows="3" maxlength="2000" placeholder="Ví dụ: Có chỗ đậu xe ô tô miễn phí tầng hầm; Có ghế trẻ em và phòng VIP 12 người; Khách sinh nhật trong tháng giảm 10% (xuất trình CCCD); Xuất hoá đơn VAT điện tử trong 24h.">${esc(cfg.knowledge || '')}</textarea>
      </label>
      ${aiPingResult ? `<div class="full note ${aiPingResult.ok ? 'aiok' : 'aierr'}">${aiPingResult.ok ? `<b>✓ Kết nối thành công (${aiPingResult.ms} ms):</b> ${esc(aiPingResult.text)}` : `<b>✕ Kết nối thất bại:</b> ${esc(aiPingResult.error)}`}</div>` : ''}
      <div class="row full" style="justify-content:space-between">
        <button type="button" class="btn" id="aiTestBtn">Kiểm tra kết nối AI</button>
        <div class="row">
          <button type="button" class="btn" data-aip="test">Mở chat thử AI</button>
          <button class="btn p">Lưu cấu hình AI</button>
        </div>
      </div>
    </form>
  </div>`;
}

function aiTestHTML(cfg) {
  const st = AI.statusInfo(cfg);
  const tables = Array.from({ length: +A.cfg().tables || 16 }, (_, i) => String(i + 1));
  return `<div class="card aicard" id="aiTestCard">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="row" style="gap:8px"><h3 style="margin:0">🧪 Chat thử với Trợ lý AI</h3><span class="pill ${st.kind === 'remote' ? 'run' : 'soon'}">${esc(st.short)}</span></div>
      <div class="row">
        <label class="row sm" style="gap:6px">Giả lập
          <select id="aiTestTbl" style="width:auto;min-height:36px;padding:0 10px">
            ${tables.map(t => `<option value="${t}" ${t === aiTestTable ? 'selected' : ''}>Bàn ${t}</option>`).join('')}
          </select>
        </label>
        <button type="button" class="lk" id="aiTestClear">Xoá chat</button>
        <button type="button" class="lk" data-aip="close">Thu gọn</button>
      </div>
    </div>
    <p class="mut sm" style="margin:0 0 10px">Thử đóng vai khách hỏi về thực đơn, giá, khuyến mãi, combo theo ngân sách hoặc đặt món. Không làm thay đổi đơn thật của bàn.</p>
    <div class="suplog aitestlog" id="aiTestLog">
      ${aiTestLog.length ? aiTestLog.map(m => `<div class="cm ${m.from === 'me' ? 'me' : 'bot'}">${m.aiTag ? `<span class="who">${esc(m.aiTag)}</span>` : ''}<div class="bub">${m.html}</div></div>`).join('') : '<p class="mut sm" style="margin:auto">Chọn câu hỏi mẫu bên dưới hoặc gõ câu hỏi bất kỳ để thử AI ngay.</p>'}
      ${aiTestBusy ? '<div class="cm bot typing"><div class="bub"><i></i><i></i><i></i></div></div>' : ''}
    </div>
    <div class="cchips" style="margin:8px 0">${TEST_PROMPTS.map(t => `<button type="button" data-aitestq="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    <form id="aiTestF" class="chatin" style="padding:8px 0 0;border:0">
      <input id="aiTestQ" placeholder="Hỏi thử AI như khách tại bàn…" autocomplete="off" maxlength="300">
      <button class="btn p" ${aiTestBusy ? 'disabled' : ''}>Gửi thử</button>
    </form>
  </div>`;
}

function adminPane(el) {
  const cs = convs(); if (!supSel && cs[0]) supSel = cs[0].t;
  const cur = cs.find(c => c.t === supSel);
  if (cur) markRead(cur.t);

  const cfg = AI ? AI.getConfig() : { enabled: false };
  const st = AI ? AI.statusInfo(cfg) : { kind: 'off', label: 'AI chưa tải', short: 'Tắt' };
  const draft = cur ? aiDrafts[cur.t] : null;
  const curOrders = cur ? A.openOrders(cur.t) : [];
  const curTotal = curOrders.length ? A.calc(A.mergeLines(curOrders)).total : 0;

  const rightBtns = `
    <button class="btn ${aiPanel === 'test' ? 'p' : ''}" data-aip="${aiPanel === 'test' ? 'close' : 'test'}">🧪 Thử chat AI</button>
    <button class="btn ${aiPanel === 'cfg' ? 'p' : ''}" data-aip="${aiPanel === 'cfg' ? 'close' : 'cfg'}">⚙️ Cấu hình AI</button>`;

  const banner = `<div class="card aibar">
    <div class="row" style="justify-content:space-between;gap:10px">
      <div class="row" style="gap:10px">
        ${aiStatusPill(st)}
        ${cfg.autoReply ? '<span class="pill run">Tự động trả lời: BẬT</span>' : '<span class="pill end">Tự động trả lời: TẮT</span>'}
        <span class="mut sm">${st.kind === 'remote' ? 'AI đang đọc trực tiếp thực đơn, khuyến mãi & đơn từng bàn.' : 'Đã sẵn sàng dùng ngay với AI nội bộ; gắn thêm API key Gemini miễn phí để trả lời tự nhiên như người thật.'}</span>
      </div>
      <div class="row">
        <label class="row sm" style="cursor:pointer;gap:6px"><span class="switch"><input type="checkbox" id="aiQuickAuto" ${cfg.autoReply ? 'checked' : ''}><span></span></span><span>Tự trả lời</span></label>
        ${st.kind !== 'remote' && aiPanel !== 'cfg' ? '<button class="lk" data-aip="cfg">Gắn API key Gemini →</button>' : ''}
      </div>
    </div>
  </div>`;

  el.innerHTML = A.head('Hỗ trợ khách · Trợ lý AI', 'Quản lý trợ lý AI cho iPad, dùng AI gợi ý hoặc tự động trả lời tin nhắn khách từ các bàn.', rightBtns) +
    banner +
    (aiPanel === 'cfg' ? aiConfigHTML(cfg) : '') +
    (aiPanel === 'test' ? aiTestHTML(cfg) : '') +
    `<div class="sup"><div class="card suplist">${cs.length ? cs.map(c => {
      const op = A.openOrders(c.t), sum = op.length ? A.calc(A.mergeLines(op)).total : 0;
      return `<button class="${c.t === supSel ? 'on' : ''}" data-sup="${esc(c.t)}"><b>${esc(A.tName(c.t))}${sum ? ` <small class="pill run" style="font-size:11px;padding:1px 7px">${fmt(sum)}</small>` : ''}</b>${c.unread && c.t !== supSel ? `<i class="nb">${c.unread}</i>` : ''}<span>${c.last.ai ? '🤖 ' : ''}${esc(c.last.text).slice(0, 60)}</span><small>${A.ago(c.last.t)}</small></button>`;
    }).join('') : '<div style="padding:8px 4px"><p class="mut" style="margin:0 0 8px">Chưa có tin nhắn khách nào hôm nay.</p><p class="mut sm" style="margin:0">Bạn có thể bấm <b>🧪 Thử chat AI</b> ở góc trên để kiểm tra AI ngay, hoặc mở <b>#ban</b> để thử từ iPad khách.</p></div>'}</div>
    <div class="card supthread">${cur ? `<div class="row" style="justify-content:space-between">
        <div>
          <h3 style="margin:0">${esc(A.tName(cur.t))}</h3>
          <small class="mut">${curOrders.length ? `Đang dùng · ${curOrders.length} lượt gọi · dự kiến ${fmt(curTotal)}` : 'Chưa có lượt gọi món mở'}</small>
        </div>
        <div class="row">
          <button class="btn g" id="aiDraftBtn" ${aiDraftBusy ? 'disabled' : ''}>${aiDraftBusy ? '⏳ AI đang soạn…' : '✨ AI gợi ý trả lời'}</button>
          <button class="lk r" data-act="supEnd" data-t="${esc(cur.t)}">Kết thúc hội thoại</button>
        </div>
      </div>
      <div class="suplog" id="supLog">${cur.ms.map(m => `<div class="cm ${m.from === 'guest' ? 'bot' : 'me'}${m.ai ? ' isai' : ''}">${m.ai ? '<span class="who">🤖 AI tự động trả lời</span>' : ''}<div class="bub">${esc(m.text)}</div><small class="mut">${A.hm(m.t)}</small></div>`).join('')}</div>
      ${draft ? `<div class="aidraft ${draft.needsHuman ? 'warn' : ''}">
        <div class="row" style="justify-content:space-between;margin-bottom:6px">
          <b>${draft.needsHuman ? '⚠️ Cần nhân viên kiểm tra · ' : ''}✨ Gợi ý từ ${draft.source === 'remote' ? 'AI ' + esc(draft.model || draft.provider || '') : 'AI Nội bộ'}</b>
          <button type="button" class="lk" data-aidraft="close">Đóng</button>
        </div>
        <p style="margin:0 0 8px">${esc(draft.text)}</p>
        <div class="row">
          <button type="button" class="btn p" data-aidraft="send">Gửi ngay cho khách</button>
          <button type="button" class="btn" data-aidraft="fill">Đưa vào ô nhập để sửa</button>
          <button type="button" class="lk" data-aidraft="regen">Tạo gợi ý khác</button>
        </div>
      </div>` : ''}
      <div class="cchips">${QUICK.map(t => `<button data-supq="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <form id="supF" class="chatin"><input id="supQ" placeholder="Trả lời ${esc(A.tName(cur.t))}…" autocomplete="off" maxlength="300"><button class="btn p">Gửi</button></form>` : '<p class="mut">Chọn một bàn bên trái để xem hội thoại và dùng AI gợi ý trả lời.</p>'}</div></div>`;

  const lg = $('#supLog'); if (lg) lg.scrollTop = lg.scrollHeight;
  const tl = $('#aiTestLog'); if (tl) tl.scrollTop = tl.scrollHeight;

  const f = $('#supF'); if (f) f.onsubmit = e => { e.preventDefault(); reply($('#supQ').value); };

  const qa = $('#aiQuickAuto');
  if (qa) qa.onchange = e => {
    AI.saveConfig({ autoReply: e.target.checked });
    A.toast(e.target.checked ? 'Đã bật AI tự động trả lời tin nhắn khách.' : 'Đã tắt AI tự động trả lời.');
    A.renderPane(true);
  };

  const db = $('#aiDraftBtn');
  if (db && cur) db.onclick = () => generateDraft(cur.t);

  /* sự kiện form cấu hình AI */
  const cf = $('#aiCfgF');
  if (cf) {
    const provSel = $('#aiProv'), modelInp = $('#aiModel'), keyWrap = $('#aiKeyWrap'), urlWrap = $('#aiUrlWrap'), shareWrap = $('#aiShareWrap'), hintEl = $('#aiProvHint'), keyInp = $('#aiKeyInp');
    provSel.onchange = () => {
      const p = AI.PROVIDERS[provSel.value] || AI.PROVIDERS.gemini;
      modelInp.value = p.defaultModel;
      modelInp.placeholder = p.defaultModel;
      $('#aiModelList').innerHTML = (p.models || []).map(m => `<option value="${esc(m)}">`).join('');
      keyWrap.hidden = provSel.value === 'local';
      shareWrap.hidden = provSel.value === 'local';
      urlWrap.hidden = provSel.value !== 'custom';
      keyInp.placeholder = p.placeholder || '';
      hintEl.textContent = p.hint || '';
    };
    const eye = $('#aiEye');
    if (eye) eye.onclick = () => {
      const show = keyInp.type === 'password';
      keyInp.type = show ? 'text' : 'password';
      eye.textContent = show ? 'Ẩn' : 'Hiện';
    };
    const readForm = () => ({
      enabled: cf.enabled.checked,
      autoReply: cf.autoReply.checked,
      provider: cf.provider.value,
      model: cf.model.value.trim() || (AI.PROVIDERS[cf.provider.value] || {}).defaultModel || '',
      apiKey: cf.apiKey ? cf.apiKey.value.trim() : '',
      endpoint: cf.endpoint ? cf.endpoint.value.trim() : '',
      shareKey: cf.shareKey ? cf.shareKey.checked : false,
      botName: cf.botName.value.trim() || AI.DEFAULTS.botName,
      tone: cf.tone.value,
      knowledge: cf.knowledge.value.trim(),
    });
    $('#aiTestBtn').onclick = async () => {
      const btn = $('#aiTestBtn');
      btn.disabled = true; btn.textContent = 'Đang kiểm tra…';
      aiPingResult = await AI.testConnection(readForm());
      A.renderPane(true);
    };
    cf.onsubmit = e => {
      e.preventDefault();
      aiPingResult = null;
      AI.saveConfig(readForm());
      A.toast('Đã lưu cấu hình AI. Các iPad đã tự cập nhật.');
      A.renderPane(true);
    };
  }

  /* sự kiện hộp chat thử AI */
  const tf = $('#aiTestF');
  if (tf) tf.onsubmit = e => { e.preventDefault(); runAdminTest($('#aiTestQ').value); };
  const tt = $('#aiTestTbl');
  if (tt) tt.onchange = e => { aiTestTable = e.target.value; };
  const tc = $('#aiTestClear');
  if (tc) tc.onclick = () => { aiTestLog = []; A.renderPane(true); };
}

async function generateDraft(table) {
  const cur = convs().find(c => c.t === table);
  if (!cur || aiDraftBusy) return;
  aiDraftBusy = true; A.renderPane(true);
  const res = await AI.suggestAdminReply(table, cur.ms);
  aiDraftBusy = false;
  aiDrafts[table] = res;
  A.renderPane(true);
}

async function runAdminTest(raw) {
  const text = String(raw || '').trim();
  if (!text || aiTestBusy) return;
  aiTestLog.push({ from: 'me', html: esc(text), text });
  aiTestBusy = true;
  A.renderPane(true);

  const cfg = AI.getConfig();
  if (AI.isRemoteReady(cfg)) {
    const hist = aiTestLog.slice(0, -1).slice(-8).map(m => ({ role: m.from === 'me' ? 'user' : 'assistant', content: m.text || '' }));
    const res = await AI.askGuest(text, hist, { table: aiTestTable, simulate: true });
    aiTestBusy = false;
    if (res && res.source === 'remote') {
      const out = renderAIResult(res, { simulate: true });
      aiTestLog.push({ from: 'bot', html: out.html, text: out.text, aiTag: out.aiTag });
      A.renderPane(true);
      setTimeout(() => { const q = $('#aiTestQ'); if (q) q.focus(); }, 50);
      return;
    }
    if (res && res.error) {
      aiTestLog.push({ from: 'bot', html: `<span class="err">Lỗi API (${esc(res.error)}) — đang dùng AI Nội bộ dự phòng:</span>`, text: '' });
    }
  }
  aiTestBusy = false;
  const loc = buildLocalReply(text, { simulate: true, table: aiTestTable });
  if (loc) {
    aiTestLog.push({ from: 'bot', html: loc.handoff ? '<span class="aiact">⚡ Chuyển nhân viên trực tiếp</span><br>Mình đã chuyển sang nhân viên hỗ trợ bạn ngay.' : loc.html, text: loc.text || '', aiTag: 'AI Nội bộ' });
  }
  A.renderPane(true);
  setTimeout(() => { const q = $('#aiTestQ'); if (q) q.focus(); }, 50);
}

function reply(text, isAi) {
  text = String(text || '').trim(); if (!text || !supSel) return;
  S.set('msgs', S.newId('m'), { table: String(supSel), from: 'staff', ai: !!isAi, text, t: Date.now() });
  delete aiDrafts[supSel];
  A.renderPane(true);
  setTimeout(() => { const q = $('#supQ'); if (q) q.focus(); }, 50);
}

document.addEventListener('click', e => {
  const ap = e.target.closest('[data-aip]');
  if (ap) { aiPanel = ap.dataset.aip === 'close' ? 'none' : ap.dataset.aip; A.renderPane(true); return; }
  const at = e.target.closest('[data-aitestq]');
  if (at) { runAdminTest(at.dataset.aitestq); return; }
  const ad = e.target.closest('[data-aidraft]');
  if (ad && supSel) {
    const act = ad.dataset.aidraft, d = aiDrafts[supSel];
    if (act === 'close') { delete aiDrafts[supSel]; A.renderPane(true); }
    else if (act === 'regen') { generateDraft(supSel); }
    else if (act === 'send' && d) { reply(d.text, false); }
    else if (act === 'fill' && d) { const inp = $('#supQ'); if (inp) { inp.value = d.text; inp.focus(); } }
    return;
  }
  const b = e.target.closest('[data-sup],[data-supq]'); if (!b) return;
  if (b.dataset.sup) { supSel = b.dataset.sup; A.renderPane(true); } else reply(b.dataset.supq);
});

function supEnd(t) {
  S.all('msgs').filter(m => String(m.table) === String(t)).forEach(m => S.del('msgs', m.id));
  delete aiDrafts[t];
  supSel = null; A.renderPane(true);
}

let knownMsgs = null;
async function maybeAutoReply(m) {
  if (!AI || autoReplied.has(m.id)) return;
  const cfg = AI.getConfig();
  if (!cfg.enabled || !cfg.autoReply) return;
  autoReplied.add(m.id);
  const tableMsgs = S.all('msgs').filter(x => String(x.table) === String(m.table) && Date.now() - x.t < 24 * 3600e3).sort((a, b) => a.t - b.t);
  if (tableMsgs.some(x => x.from === 'staff' && x.t > m.t)) return;
  const res = await AI.suggestAdminReply(m.table, tableMsgs);
  // kiểm tra lại xem nhân viên đã kịp trả lời trong lúc AI đang nghĩ chưa
  const fresh = S.all('msgs').filter(x => String(x.table) === String(m.table));
  if (fresh.some(x => x.from === 'staff' && x.t > m.t)) return;
  if (res.needsHuman) {
    aiDrafts[m.table] = res;
    A.beep(3);
    A.toast('⚠️ ' + A.tName(m.table) + ' cần nhân viên xử lý trực tiếp!', 7000);
    A.renderPane(false);
    return;
  }
  if (res.text) {
    S.set('msgs', S.newId('m'), { table: String(m.table), from: 'staff', ai: true, text: res.text, t: Date.now() });
    A.toast('🤖 AI đã tự trả lời ' + A.tName(m.table), 4500);
  }
}

function adminOnMsgs() {
  const all = S.all('msgs');
  if (knownMsgs) {
    all.forEach(m => {
      if (!knownMsgs.has(m.id)) {
        knownMsgs.add(m.id);
        if (m.from === 'guest' && Date.now() - m.t < 60000) {
          A.beep(2);
          A.toast(A.tName(m.table) + ' nhắn: ' + m.text, 6000);
          maybeAutoReply(m);
        }
      }
    });
  } else knownMsgs = new Set(all.map(m => m.id));
}

/* ================= ADMIN: Dữ liệu (Supabase, sao lưu, đánh giá) ================= */
const SQL = `-- Chạy 1 lần trong Supabase: SQL Editor > New query > dán > Run
create table if not exists public.hv_docs (
  room text not null,
  col  text not null,
  id   text not null,
  doc  jsonb not null,
  t    bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (room, col, id),
  constraint hv_col_ok check (col in ('config','menu','promos','orders','calls','bills','media','msgs','feedback')),
  constraint hv_id_ok check (char_length(id) between 1 and 80),
  constraint hv_size_ok check (pg_column_size(doc) < 1500000)
);
alter table public.hv_docs enable row level security;
-- Chỉ đọc/ghi được dữ liệu của đúng phòng nhà hàng này; không ai xoá được dữ liệu.
create policy "hv_read"   on public.hv_docs for select to anon, authenticated using (room = '${S.room}');
create policy "hv_insert" on public.hv_docs for insert to anon, authenticated with check (room = '${S.room}');
create policy "hv_update" on public.hv_docs for update to anon, authenticated using (room = '${S.room}') with check (room = '${S.room}');
grant select, insert, update on public.hv_docs to anon, authenticated;
alter table public.hv_docs replica identity full;
alter publication supabase_realtime add table public.hv_docs;`;
function dataPane(el) {
  const st = S.status, sbc = (window.HV_CONFIG || {}).supabase || {};
  const counts = S.COLS.map(c => [c, S.all(c).length]);
  const fb = S.all('feedback'), avg = fb.length ? fb.reduce((a, f) => a + (+f.stars || 0), 0) / fb.length : 0;
  const tagc = {}; fb.forEach(f => (f.tags || []).forEach(t => tagc[t] = (tagc[t] || 0) + 1));
  const NAMES = { config: 'Cấu hình', menu: 'Món đã sửa', promos: 'Khuyến mãi', orders: 'Lượt gọi món', calls: 'Yêu cầu từ bàn', bills: 'Hoá đơn', media: 'Ảnh tải lên', msgs: 'Tin nhắn hỗ trợ', feedback: 'Đánh giá' };
  const sbState = st.mode === 'supabase' ? (st.supabase === 'online' ? '<span class="pill run">Đang lưu trên Supabase</span>' : st.supabase === 'error' ? '<span class="pill offp">Lỗi Supabase</span>' : '<span class="pill end">Đang kết nối…</span>') : '<span class="pill end">Chưa kết nối Supabase</span>';
  el.innerHTML = A.head('Dữ liệu', 'Nơi lưu dữ liệu của nhà hàng, sao lưu và đánh giá của khách.') +
    `<div class="g2"><div style="display:grid;gap:14px;align-content:start">
      <div class="card"><h3>Cơ sở dữ liệu Supabase ${sbState}</h3>
        <p class="sm">Supabase là cơ sở dữ liệu PostgreSQL thật trên đám mây: đơn, hoá đơn, thực đơn… được lưu vĩnh viễn và đồng bộ tức thời cho mọi iPad. Khi chưa kết nối, app vẫn chạy bằng máy chủ đồng bộ công cộng (MQTT).</p>
        ${st.sbError ? `<p class="err">${esc(st.sbError)}</p>` : ''}
        <form id="sbF" class="fgrid"><label class="full">Project URL<input name="url" placeholder="https://xxxx.supabase.co" value="${esc(sbc.url || '')}"></label>
        <label class="full">Khoá anon public<input name="key" placeholder="eyJhbGciOi..." value="${esc(sbc.anonKey || '')}"></label>
        <div class="row full" style="justify-content:space-between"><span class="mut sm">Lưu trên máy này. Để mọi iPad tự dùng, điền vào <code>config.js</code>.</span><button class="btn p">Lưu & kết nối</button></div></form>
        <details style="margin-top:10px" ${st.supabase === 'online' ? '' : 'open'}><summary class="sm"><b>Lệnh SQL tạo bảng & cách cài Supabase</b></summary><ol class="sm"><li>Vào supabase.com, đăng nhập bằng GitHub, bấm <b>New project</b>.</li><li>Mở <b>SQL Editor</b>, dán đoạn lệnh bên dưới rồi bấm <b>Run</b>.</li><li>Vào <b>Project Settings → API</b>, chép <b>Project URL</b> và khoá <b>anon public</b>, dán vào ô phía trên.</li></ol><textarea readonly rows="9" style="font-family:monospace;font-size:12px;width:100%">${esc(SQL)}</textarea><button type="button" class="btn" data-act="sqlCopy">Chép lệnh SQL</button></details>
      </div>
      <div class="card"><h3>Đang lưu</h3><table class="stack"><tbody>${counts.map(([c, n]) => `<tr><td>${NAMES[c] || c}</td><td class="n"><b>${n}</b></td></tr>`).join('')}</tbody></table><p class="mut sm" style="margin:8px 0 0">Mã phòng dữ liệu: <code>${esc(S.room)}</code></p></div>
    </div><div style="display:grid;gap:14px;align-content:start">
      <div class="card"><h3>Đánh giá của khách</h3>${fb.length ? `<div class="bigt" style="color:#d99a00">${avg.toFixed(1)} ★</div><p class="mut sm">${fb.length} lượt đánh giá sau bữa ăn</p><div class="rtags">${Object.entries(tagc).sort((a, b) => b[1] - a[1]).map(([t, n]) => `<span class="pill run">${esc(t)} · ${n}</span>`).join(' ')}</div>` : '<p class="mut">Chưa có đánh giá. Khách đánh giá trên iPad sau khi thanh toán.</p>'}</div>
      <div class="card"><h3>Sao lưu & khôi phục</h3><p class="sm">Tải toàn bộ dữ liệu về máy (file .json) hoặc nạp lại từ file sao lưu.</p><div class="row"><button class="btn" data-act="bkExport">Tải bản sao lưu</button><label class="btn">Khôi phục từ file…<input type="file" accept="application/json,.json" id="bkFile" hidden></label></div></div>
    </div></div>`;
  $('#sbF').onsubmit = e => {
    e.preventDefault(); const url = e.target.url.value.trim().replace(/\/+$/, ''), key = e.target.key.value.trim();
    if (url && !/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/.test(url)) { A.toast('Project URL phải có dạng https://xxxx.supabase.co'); return; }
    try { if (url && key) localStorage.setItem('hv:sb', JSON.stringify({ url, anonKey: key })); else localStorage.removeItem('hv:sb'); } catch (x) { /* */ }
    A.toast('Đã lưu. Đang tải lại để kết nối…'); setTimeout(() => location.reload(), 700);
  };
  $('#bkFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const j = JSON.parse(await f.text()); let n = 0; Object.entries(j.data || {}).forEach(([col, docs]) => { if (!S.COLS.includes(col)) return; Object.entries(docs).forEach(([id, d]) => { if (d && typeof d === 'object' && !d._del) { S.set(col, id, d); n++; } }); }); A.toast('Đã khôi phục ' + n + ' bản ghi.'); A.renderPane(true); }
    catch (x) { A.toast('File sao lưu không hợp lệ.'); }
  };
}
function bkExport() {
  const data = {}; S.COLS.forEach(c => { data[c] = {}; Object.entries(S.raw(c)).forEach(([id, d]) => { if (!d._del) data[c][id] = d; }); });
  const blob = new Blob([JSON.stringify({ app: 'hoavan', room: S.room, at: new Date().toISOString(), data })], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'hoavan-saoluu-' + D.ymd(new Date()) + '.json'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

window.HVChat = { open, reset, onMsgs, rateHTML, adminPane, dataPane, adminOnMsgs, unreadTotal, supEnd, bkExport, SQL, answer, norm, findDishes, loadLog };
S.subscribe(col => { if (col === 'config' && $('#chatD.on')) render(); });
loadLog();
})();

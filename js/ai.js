/* HVAI: Động cơ AI cho phần Hỗ trợ khách hàng (iPad + Admin > Hỗ trợ khách).
   - Hỗ trợ gọi trực tiếp Google Gemini, Groq, OpenAI, OpenRouter hoặc Proxy URL tuỳ chỉnh.
   - Tự động cung cấp ngữ cảnh thời gian thực: thực đơn, giá sau khuyến mãi, món tạm hết, ưu đãi đang chạy,
     trạng thái đơn/giỏ của bàn hiện tại và kiến thức riêng do quản lý nhập.
   - Hỗ trợ hành động thực tế từ AI (thêm món vào giỏ, gợi ý thẻ món, gọi nhân viên/nước lẩu, mở VietQR, chuyển nhân viên).
   - Tự động dự phòng sang AI nội bộ thông minh khi chưa gắn API key hoặc khi mất mạng/quá hạn mức. */
(function () {
'use strict';

const LOCAL_KEY = 'hv:ai:local';
const PROVIDERS = {
  gemini: {
    label: 'Google Gemini (Khuyên dùng · Miễn phí)',
    defaultModel: 'gemini-4-helium',
    models: ['gemini-4-neon', 'gemini-4-helium', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    placeholder: 'AQ.... hoặc AIzaSy...',
    hint: 'Lấy khoá tại aistudio.google.com/apikey. gemini-4-helium & gemini-3.5-flash-lite chạy được miễn phí; gemini-4-neon cần bật thanh toán (billing) trên Google AI Studio.',
    needsKey: true,
    needsUrl: false,
  },
  groq: {
    label: 'Groq (Llama 3.3 · Miễn phí, nhanh)',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    placeholder: 'gsk_...',
    hint: 'Lấy khoá miễn phí tại console.groq.com/keys.',
    needsKey: true,
    needsUrl: false,
  },
  openai: {
    label: 'OpenAI (GPT-4o mini / 4.1 mini)',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    endpoint: 'https://api.openai.com/v1/chat/completions',
    placeholder: 'sk-...',
    hint: 'Lấy khoá tại platform.openai.com/api-keys.',
    needsKey: true,
    needsUrl: false,
  },
  openrouter: {
    label: 'OpenRouter (Nhiều model AI)',
    defaultModel: 'google/gemini-2.0-flash-001',
    models: ['google/gemini-2.0-flash-001', 'openai/gpt-4o-mini', 'anthropic/claude-3.5-haiku'],
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    placeholder: 'sk-or-v1-...',
    hint: 'Lấy khoá tại openrouter.ai/keys.',
    needsKey: true,
    needsUrl: false,
  },
  custom: {
    label: 'Proxy / Máy chủ AI riêng',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini'],
    endpoint: '',
    placeholder: 'Để trống nếu máy chủ tự giữ khoá',
    hint: 'Dùng URL proxy (Cloud Run, Cloudflare Worker, Ollama...) trả định dạng OpenAI /v1/chat/completions để không lộ API key trên trình duyệt.',
    needsKey: false,
    needsUrl: true,
  },
  local: {
    label: 'AI Nội bộ (Không cần API key)',
    defaultModel: 'hoavan-local',
    models: ['hoavan-local'],
    placeholder: '',
    hint: 'Chạy hoàn toàn trên thiết bị, hiểu tiếng Việt có/không dấu, tìm món, tính ngân sách, đặt món và gợi ý câu trả lời.',
    needsKey: false,
    needsUrl: false,
  },
};

const TONES = {
  friendly: 'Thân thiện, ấm áp, xưng "mình" hoặc "em" và gọi khách là "anh/chị" hoặc "bạn", ngắn gọn dễ đọc.',
  concise: 'Ngắn gọn, súc tích, đi thẳng vào trọng tâm, ưu tiên gạch đầu dòng hoặc số tiền rõ ràng.',
  formal: 'Lịch sự, trang trọng chuẩn nhà hàng cao cấp, xưng "Hoả Vân" hoặc "em" và gọi "quý khách".',
};

const DEFAULTS = {
  enabled: true,
  provider: 'gemini',
  model: 'gemini-4-helium',
  apiKey: '',
  endpoint: '',
  shareKey: true,
  autoReply: false,
  botName: 'Trợ lý AI Hoả Vân',
  tone: 'friendly',
  knowledge: '',
};

/* ---------- đọc & lưu cấu hình AI ---------- */
function readLocal() {
  try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}') || {}; }
  catch (e) { return {}; }
}
function writeLocal(obj) {
  try { localStorage.setItem(LOCAL_KEY, JSON.stringify(obj || {})); } catch (e) { /* */ }
}

function getConfig() {
  const S = window.Store;
  const fromFile = (window.HV_CONFIG && window.HV_CONFIG.ai) || {};
  const fromStore = (S && S.get('config', 'ai')) || {};
  const fromLocal = readLocal();
  const merged = Object.assign({}, DEFAULTS, fromFile, fromStore);
  // API key trên máy quản lý ưu tiên nếu không đồng bộ hoặc mới hơn
  if (fromLocal.apiKey && (!merged.apiKey || !merged.shareKey)) merged.apiKey = fromLocal.apiKey;
  if (fromLocal.endpoint && !merged.endpoint) merged.endpoint = fromLocal.endpoint;
  if (!PROVIDERS[merged.provider]) merged.provider = 'gemini';
  if (!merged.model) merged.model = PROVIDERS[merged.provider].defaultModel;
  return merged;
}

function saveConfig(patch) {
  const S = window.Store;
  const cur = getConfig();
  const next = Object.assign({}, cur, patch);
  if (!PROVIDERS[next.provider]) next.provider = 'gemini';
  if (!next.model) next.model = PROVIDERS[next.provider].defaultModel;
  const local = readLocal();
  local.apiKey = String(next.apiKey || '').trim();
  local.endpoint = String(next.endpoint || '').trim();
  writeLocal(local);

  const synced = {
    enabled: !!next.enabled,
    provider: next.provider,
    model: String(next.model || '').trim(),
    endpoint: String(next.endpoint || '').trim(),
    shareKey: !!next.shareKey,
    autoReply: !!next.autoReply,
    botName: String(next.botName || DEFAULTS.botName).trim().slice(0, 40),
    tone: TONES[next.tone] ? next.tone : 'friendly',
    knowledge: String(next.knowledge || '').trim().slice(0, 2000),
    apiKey: next.shareKey ? String(next.apiKey || '').trim() : '',
  };
  if (S) S.set('config', 'ai', synced);
  return getConfig();
}

function isRemoteReady(cfg) {
  cfg = cfg || getConfig();
  if (!cfg.enabled || cfg.provider === 'local') return false;
  if (cfg.provider === 'custom') return !!String(cfg.endpoint || '').trim();
  return !!String(cfg.apiKey || '').trim();
}

function statusInfo(cfg) {
  cfg = cfg || getConfig();
  if (!cfg.enabled) return { kind: 'off', label: 'AI đang tắt', short: 'Tắt' };
  if (cfg.provider === 'local') return { kind: 'local', label: 'AI Nội bộ đang bật', short: 'AI Nội bộ' };
  if (isRemoteReady(cfg)) {
    const pName = { gemini: 'Gemini', groq: 'Groq', openai: 'OpenAI', openrouter: 'OpenRouter', custom: 'AI Proxy' }[cfg.provider] || 'AI';
    return { kind: 'remote', label: `AI ${pName} (${cfg.model}) đang hoạt động`, short: `AI ${pName}` };
  }
  return { kind: 'fallback', label: 'Chưa gắn API key · Đang dùng AI Nội bộ dự phòng', short: 'AI Nội bộ (chưa có key)' };
}

/* ---------- xây dựng ngữ cảnh nhà hàng thời gian thực ---------- */
function buildContext(table) {
  const A = window.HVAPP, D = window.HV_DATA;
  const c = A.cfg(), now = new Date();
  const catName = id => (D.CATS.find(x => x.id === id) || {}).name || id;
  const tagName = { best: 'bán chạy', spicy: 'cay', premium: 'cao cấp', veg: 'chay được' };

  const menuLines = A.menu().map(m => {
    const pr = A.priceOf(m, now);
    const tags = (m.tags || []).map(t => tagName[t] || t).join(', ');
    const st = m.on === false ? ' [TẠM HẾT]' : '';
    const promo = pr.price < pr.orig ? ` (giá gốc ${A.fmt(pr.orig)}, giảm nhờ "${pr.promo.name}")` : '';
    return `- id="${m.id}" | ${m.name} | ${catName(m.cat)} | ${A.fmt(pr.price)}${promo}${tags ? ' | ' + tags : ''}${st} | ${m.desc || ''}`;
  }).join('\n');

  const actPromos = A.promos().filter(p => A.promoActive(p, now));
  const promoLines = actPromos.length
    ? actPromos.map(p => `- ${p.name} (${A.promoValue(p)}): ${p.desc || A.promoScope(p)}`).join('\n')
    : '- Hiện không có chương trình khuyến mãi nào.';

  let tableBlock = 'Chưa chọn bàn cụ thể.';
  if (table != null && table !== '') {
    const op = A.openOrders(table);
    const lines = A.mergeLines(op);
    const bill = A.calc(lines);
    const cartLs = String(table) === String(A.getTable()) ? A.cartLines() : [];
    const orderText = op.length
      ? op.map(o => {
          const mins = Math.max(0, Math.round((Date.now() - o.t) / 60000));
          const items = (o.items || []).map(l => `${l.qty}x ${l.name}${l.note ? ` (${l.note})` : ''}`).join(', ');
          return `  * Lượt ${A.hm(o.t)} (${mins} phút trước) [${A.ST[o.status] || o.status}]: ${items}`;
        }).join('\n')
      : '  * Chưa gửi lượt gọi món nào.';
    const cartText = cartLs.length
      ? cartLs.map(l => `${l.qty}x ${l.name}`).join(', ')
      : 'Trống';
    tableBlock = [
      `Bàn hiện tại: ${A.tName(table)}`,
      `Giỏ món chưa gửi bếp: ${cartText}`,
      `Các lượt đã gửi bếp:\n${orderText}`,
      op.length ? `Hoá đơn dự kiến hiện tại: ${A.fmt(bill.total)} (tạm tính ${A.fmt(bill.sub)}${bill.promo ? `, ưu đãi "${bill.promo.name}" -${A.fmt(bill.billDisc)}` : ''}, VAT ${bill.vatPct}%).` : 'Chưa có hoá đơn.',
    ].join('\n');
  }

  return [
    `THÔNG TIN NHÀ HÀNG:`,
    `- Tên: ${c.name} (${c.tagline || ''})`,
    `- Giới thiệu: ${c.about || ''}`,
    `- Địa chỉ: ${c.address || 'chưa cập nhật'}`,
    `- Giờ mở cửa: ${c.hours || 'chưa cập nhật'}`,
    `- Điện thoại: ${c.phone || 'chưa cập nhật'}`,
    `- Wi-Fi: ${c.wifi || 'hỏi nhân viên'}`,
    `- VAT: ${+c.vat || 0}% | Thanh toán: tiền mặt, thẻ${c.bankQR ? ', chuyển khoản VietQR tại bàn' : ''}`,
    ``,
    `THỰC ĐƠN HIỆN TẠI (CHỈ dùng đúng id có trong danh sách này):`,
    menuLines,
    ``,
    `KHUYẾN MÃI ĐANG ÁP DỤNG LÚC NÀY:`,
    promoLines,
    ``,
    `TRẠNG THÁI BÀN:`,
    tableBlock,
  ].join('\n');
}

/* ---------- gọi LLM ---------- */
async function callLLM(cfg, systemPrompt, messages, expectJson) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 22000);
  try {
    if (cfg.provider === 'gemini') {
      const reqGemini = async (mdl) => {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent`;
        const contents = messages.map(m => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: String(m.content || '') }],
        }));
        const isThinking = /^gemini-(4-|3\.[6-9]|3-)/.test(mdl);
        const body = {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: {
            temperature: 0.45,
            maxOutputTokens: isThinking ? 1400 : 900,
          },
        };
        if (expectJson) body.generationConfig.responseMimeType = 'application/json';
        if (isThinking) body.generationConfig.thinkingConfig = { thinkingLevel: 'LOW' };
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': String(cfg.apiKey || '').trim() },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        const j = await res.json().catch(() => ({}));
        return { res, j, mdl };
      };
      const primary = cfg.model || 'gemini-4-helium';
      const chain = [primary].concat(['gemini-4-helium', 'gemini-3.5-flash-lite'].filter(m => m !== primary));
      let last = null;
      for (let i = 0; i < chain.length; i++) {
        const r = await reqGemini(chain[i]);
        last = r;
        if (r.res.ok) break;
        if (!expectJson || ![404, 429, 503].includes(r.res.status)) break;
      }
      if (!last.res.ok) throw new Error((last.j.error && last.j.error.message) || `Gemini HTTP ${last.res.status}`);
      const parts = (((last.j.candidates || [])[0] || {}).content && last.j.candidates[0].content.parts) || [];
      const txt = parts.filter(p => !p.thought).map(p => p.text || '').join('').trim();
      if (!txt) throw new Error('Gemini không trả về nội dung.');
      return txt;
    }

    const prov = PROVIDERS[cfg.provider] || {};
    const url = (cfg.provider === 'custom' ? cfg.endpoint : (cfg.endpoint || prov.endpoint || '')).trim();
    if (!url) throw new Error('Chưa nhập Endpoint URL.');
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers['Authorization'] = 'Bearer ' + cfg.apiKey;
    if (cfg.provider === 'openrouter') {
      headers['HTTP-Referer'] = location.origin;
      headers['X-Title'] = 'Hoa Van Hotpot AI';
    }
    const payload = {
      model: cfg.model || prov.defaultModel || 'gpt-4o-mini',
      temperature: 0.45,
      max_tokens: 900,
      messages: [{ role: 'system', content: systemPrompt }].concat(messages.map(m => ({ role: m.role, content: String(m.content || '') }))),
    };
    if (expectJson && (cfg.provider === 'openai' || cfg.provider === 'groq')) {
      payload.response_format = { type: 'json_object' };
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((j.error && j.error.message) || j.message || `API HTTP ${res.status}`);
    const txt = ((((j.choices || [])[0] || {}).message || {}).content || j.reply || j.text || '').trim();
    if (!txt) throw new Error('AI không trả về nội dung.');
    return txt;
  } finally {
    clearTimeout(timer);
  }
}

function parseJSONLoose(txt) {
  if (!txt) return null;
  let s = String(txt).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try { return JSON.parse(s); } catch (e) { /* */ }
  const i = s.indexOf('{'), j = s.lastIndexOf('}');
  if (i >= 0 && j > i) {
    try { return JSON.parse(s.slice(i, j + 1)); } catch (e2) { /* */ }
  }
  return null;
}

/* ---------- định dạng an toàn (chống XSS) ---------- */
function formatRich(text) {
  const esc = window.HVAPP.esc;
  let s = esc(String(text || '').trim());
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  const lines = s.split(/\r?\n/);
  let out = '', inUl = false;
  lines.forEach(line => {
    const li = line.match(/^\s*[-•*]\s+(.+)$/);
    if (li) {
      if (!inUl) { out += '<ul>'; inUl = true; }
      out += `<li>${li[1]}</li>`;
    } else {
      if (inUl) { out += '</ul>'; inUl = false; }
      if (line.trim()) out += (out && !out.endsWith('</ul>') ? '<br>' : '') + line;
    }
  });
  if (inUl) out += '</ul>';
  return out || esc(text || '');
}

/* ---------- 1. Chat với khách hàng (iPad + hộp thử nghiệm Admin) ---------- */
async function askGuest(userText, history, opts) {
  opts = opts || {};
  const cfg = getConfig();
  const table = opts.table != null ? opts.table : window.HVAPP.getTable();
  const simulate = !!opts.simulate;

  if (!isRemoteReady(cfg)) {
    return { source: 'local', fallback: cfg.provider !== 'local' && cfg.enabled };
  }

  const systemPrompt = [
    `Bạn là "${cfg.botName || DEFAULTS.botName}", trợ lý AI chăm sóc khách hàng tại bàn cho nhà hàng lẩu ${window.HVAPP.cfg().name}.`,
    `Phong cách: ${TONES[cfg.tone] || TONES.friendly}`,
    cfg.knowledge ? `KIẾN THỨC & QUY ĐỊNH RIÊNG CỦA NHÀ HÀNG:\n${cfg.knowledge}` : '',
    '',
    buildContext(table),
    '',
    `QUY TẮC QUAN TRỌNG:`,
    `- Trả lời chính xác theo thực đơn và giá hiện có; KHÔNG bịa món hoặc giá không có trong danh sách.`,
    `- Nếu món có nhãn [TẠM HẾT], báo khách là đang tạm hết và gợi ý món tương tự đang bán.`,
    `- Nếu khách hỏi bằng ngôn ngữ khác (Anh/Trung/Hàn/Nhật...), trả lời bằng đúng ngôn ngữ đó.`,
    `- Khi khách muốn đặt/thêm món cụ thể, dùng action "add_cart" với đúng id món và số lượng (qty 1..20).`,
    `- Khi khách muốn gợi ý món hoặc hỏi về món cụ thể, đưa tối đa 5 id món phù hợp vào mảng "dishes" để hiển thị thẻ ảnh món có nút thêm nhanh.`,
    `- Khi khách cần thêm nước lẩu -> action {"type":"call","kind":"broth"}; cần chén đũa/khăn/nước chấm -> {"type":"call","kind":"tools"}; cần thanh toán -> {"type":"call","kind":"bill"}; gọi người tới bàn -> {"type":"call","kind":"staff"}.`,
    `- Khi khách muốn huỷ món đã gửi bếp, khiếu nại, phàn nàn, dị ứng nghiêm trọng hoặc muốn gặp nhân viên -> action {"type":"handoff","reason":"..."}.`,
    `- CHỈ trả về DUY NHẤT một JSON hợp lệ theo cấu trúc:`,
    `{"reply":"...","dishes":["id1"],"actions":[],"chips":[["Nhãn nút","q:câu hỏi tiếp theo"]]}`,
    `Trong chips, giá trị có thể là "q:<câu hỏi>", "cart", "orders", "qr", "staff", "combo:<số người>". Tối đa 4 chips ngắn gọn.`,
  ].filter(Boolean).join('\n');

  const msgs = (history || []).slice(-8).concat([{ role: 'user', content: userText }]);
  try {
    const raw = await callLLM(cfg, systemPrompt, msgs, true);
    const parsed = parseJSONLoose(raw);
    const validIds = new Set(window.HVAPP.menu().map(m => m.id));
    if (parsed && typeof parsed.reply === 'string') {
      const dishes = Array.isArray(parsed.dishes) ? parsed.dishes.filter(id => validIds.has(id)).slice(0, 6) : [];
      const actions = Array.isArray(parsed.actions) ? parsed.actions.slice(0, 8) : [];
      const chips = Array.isArray(parsed.chips)
        ? parsed.chips.filter(c => Array.isArray(c) && c.length >= 2 && typeof c[0] === 'string' && typeof c[1] === 'string').slice(0, 4)
        : [];
      return { source: 'remote', provider: cfg.provider, model: cfg.model, reply: parsed.reply, dishes, actions, chips, simulate };
    }
    return { source: 'remote', provider: cfg.provider, model: cfg.model, reply: raw, dishes: [], actions: [], chips: [], simulate };
  } catch (err) {
    console.warn('HVAI guest fallback:', err);
    return { source: 'local', fallback: true, error: String(err && err.message || err) };
  }
}

/* ---------- 2. AI hỗ trợ nhân viên (Gợi ý trả lời & Tự động trả lời trong Admin > Hỗ trợ) ---------- */
function isUrgentForHuman(text) {
  const norm = window.HVChat && window.HVChat.norm ? window.HVChat.norm : (s => String(s || '').toLowerCase());
  const q = norm(text);
  return /\b(khieu nai|phan nan|thai do|huy mon|huy don|bo mon|sai mon|tinh nham|tinh sai|hoan tien|giam gia them|quan ly|chu quan|di ung|nguy hiem|dau bung|do ban|co toc|con trung|qua lau)\b/.test(q);
}

function localDraftForAdmin(table, convMsgs) {
  const A = window.HVAPP, C = window.HVChat;
  const lastGuest = (convMsgs || []).slice().reverse().find(m => m.from === 'guest');
  const raw = lastGuest ? lastGuest.text : '';
  const q = C && C.norm ? C.norm(raw) : raw.toLowerCase();
  const c = A.cfg(), op = A.openOrders(table), bill = A.calc(A.mergeLines(op));

  if (/\b(huy|bo|xoa) (mon|don|gio)\b/.test(q)) {
    return { text: `Dạ em đã nhận yêu cầu điều chỉnh/huỷ món cho ${A.tName(table)} ạ. Nhân viên sẽ kiểm tra với bếp và xác nhận lại ngay với anh/chị nhé!`, needsHuman: true };
  }
  if (/\b(nuoc lau|cham nuoc|them nuoc|can nuoc|het nuoc)\b/.test(q)) {
    return { text: `Dạ vâng ạ, nhân viên đang mang thêm nước lẩu ra ${A.tName(table)} ngay cho anh/chị nhé!`, needsHuman: false };
  }
  if (/\b(chen|dua|muong|khan|da|ly|coc|nuoc cham|tuong|sot)\b/.test(q)) {
    return { text: `Dạ nhân viên đang mang thêm chén đũa, khăn và đồ chấm ra ${A.tName(table)} ngay ạ.`, needsHuman: false };
  }
  if (/\b(lau qua|cho lau|doi lau|qua lau|ra cham|cham qua|chua len|chua co|chua thay|bao lau|toi dau|den dau)\b/.test(q)) {
    const wait = op.length ? Math.max(1, Math.round((Date.now() - op[op.length - 1].t) / 60000)) : 0;
    return { text: `Dạ thành thật xin lỗi anh/chị đã phải chờ${wait ? ` (${wait} phút)` : ''} ạ! Em đã nhắc bếp ưu tiên ra món ngay cho ${A.tName(table)}, dự kiến khoảng 3–5 phút nữa món sẽ lên bàn ạ.`, needsHuman: wait >= 15 };
  }
  if (/\b(thanh toan|tinh tien|hoa don|bill|qr|chuyen khoan)\b/.test(q)) {
    return { text: op.length ? `Dạ hoá đơn dự kiến của ${A.tName(table)} hiện là ${A.fmt(bill.total)} (đã gồm ưu đãi và VAT ${bill.vatPct}%). Nhân viên sẽ mang hoá đơn ra bàn ngay, anh/chị cũng có thể quét mã VietQR trên iPad ạ.` : `Dạ hiện ${A.tName(table)} chưa ghi nhận lượt gọi món nào, nhân viên sẽ ra kiểm tra trực tiếp cho anh/chị ngay ạ.`, needsHuman: false };
  }
  if (/\b(wifi|wi fi|mat khau|pass)\b/.test(q)) {
    return { text: c.wifi ? `Dạ Wi‑Fi của quán là: ${c.wifi} ạ. Chúc anh/chị dùng bữa ngon miệng!` : `Dạ để em nhờ nhân viên ra hỗ trợ kết nối Wi‑Fi tại bàn cho anh/chị ngay ạ.`, needsHuman: false };
  }
  if (/\b(khuyen mai|giam gia|uu dai|voucher)\b/.test(q)) {
    const act = A.promos().filter(p => A.promoActive(p, new Date()));
    return { text: act.length ? `Dạ hôm nay quán đang có ưu đãi: ${act.map(p => `${p.name} (${A.promoValue(p)})`).join('; ')}. Giá theo món đã tự giảm trên thực đơn, ưu đãi hoá đơn sẽ áp dụng khi thanh toán ạ!` : `Dạ hiện tại quán chưa có chương trình khuyến mãi đang áp dụng ạ.`, needsHuman: false };
  }
  const dishes = C && C.findDishes ? C.findDishes(q) : [];
  if (dishes.length) {
    const info = dishes.map(d => {
      const m = A.item(d.id); if (!m) return '';
      const pr = A.priceOf(m, new Date());
      return `${m.name} (${m.on === false ? 'tạm hết' : A.fmt(pr.price)})`;
    }).filter(Boolean).join(', ');
    if (info) return { text: `Dạ về món anh/chị hỏi: ${info}. Anh/chị có muốn em đặt lên ${A.tName(table)} luôn không ạ?`, needsHuman: false };
  }
  if (isUrgentForHuman(raw)) {
    return { text: `Dạ thành thật xin lỗi anh/chị về trải nghiệm chưa tốt ạ. Quản lý/nhân viên sẽ tới ngay ${A.tName(table)} để hỗ trợ trực tiếp cho anh/chị!`, needsHuman: true };
  }
  return { text: `Dạ quán đã nhận tin nhắn từ ${A.tName(table)} ạ. Nhân viên sẽ hỗ trợ anh/chị ngay trong giây lát nhé!`, needsHuman: false };
}

async function suggestAdminReply(table, convMsgs, opts) {
  opts = opts || {};
  const cfg = getConfig();
  const local = localDraftForAdmin(table, convMsgs);
  if (!isRemoteReady(cfg)) {
    return Object.assign({ source: 'local' }, local);
  }
  const systemPrompt = [
    `Bạn là trợ lý AI hỗ trợ nhân viên quầy thu ngân của nhà hàng lẩu ${window.HVAPP.cfg().name} trả lời tin nhắn khách hàng đang ngồi tại bàn.`,
    `Phong cách: ${TONES[cfg.tone] || TONES.friendly}`,
    cfg.knowledge ? `KIẾN THỨC & QUY ĐỊNH RIÊNG:\n${cfg.knowledge}` : '',
    '',
    buildContext(table),
    '',
    `NHIỆM VỤ:`,
    `- Đọc hội thoại của bàn và viết 1 câu trả lời ngắn gọn (1–3 câu), lịch sự, tự nhiên như nhân viên nhà hàng gửi trực tiếp lên iPad của khách.`,
    `- Nếu là khiếu nại, yêu cầu huỷ món đã gửi bếp, sai hoá đơn, dị ứng nghiêm trọng hoặc khách yêu cầu gặp quản lý -> đặt "needsHuman": true.`,
    `- CHỈ trả về JSON: {"reply":"...","needsHuman":false}`,
  ].filter(Boolean).join('\n');

  const transcript = (convMsgs || []).slice(-10).map(m => ({
    role: m.from === 'guest' ? 'user' : 'assistant',
    content: m.text,
  }));
  if (!transcript.length) return { source: 'local', text: 'Dạ chào anh/chị, quán có thể hỗ trợ gì cho bàn mình ạ?', needsHuman: false };

  try {
    const raw = await callLLM(cfg, systemPrompt, transcript, true);
    const parsed = parseJSONLoose(raw);
    const text = parsed && typeof parsed.reply === 'string' ? parsed.reply.trim() : raw.trim();
    const needsHuman = !!(parsed && parsed.needsHuman) || isUrgentForHuman((convMsgs[convMsgs.length - 1] || {}).text || '');
    return { source: 'remote', provider: cfg.provider, model: cfg.model, text: text.slice(0, 300), needsHuman };
  } catch (err) {
    console.warn('HVAI admin draft fallback:', err);
    return Object.assign({ source: 'local', error: String(err && err.message || err) }, local);
  }
}

/* ---------- 3. Kiểm tra kết nối API ---------- */
async function testConnection(overrideCfg) {
  const cfg = Object.assign({}, getConfig(), overrideCfg || {});
  if (cfg.provider === 'local') {
    return { ok: true, ms: 1, text: 'AI Nội bộ đang sẵn sàng (không cần API key).' };
  }
  if (cfg.provider !== 'custom' && !String(cfg.apiKey || '').trim()) {
    return { ok: false, error: 'Bạn chưa nhập API key.' };
  }
  if (cfg.provider === 'custom' && !String(cfg.endpoint || '').trim()) {
    return { ok: false, error: 'Bạn chưa nhập Endpoint URL.' };
  }
  const t0 = performance.now();
  try {
    const raw = await callLLM(
      cfg,
      'Bạn là trợ lý nhà hàng lẩu Hoả Vân. Hãy trả lời đúng 1 câu tiếng Việt rất ngắn xác nhận bạn đã kết nối thành công.',
      [{ role: 'user', content: 'Xin chào, kiểm tra kết nối.' }],
      false
    );
    return { ok: true, ms: Math.round(performance.now() - t0), text: raw.slice(0, 180) };
  } catch (err) {
    return { ok: false, ms: Math.round(performance.now() - t0), error: String(err && err.message || err) };
  }
}

window.HVAI = {
  PROVIDERS,
  TONES,
  DEFAULTS,
  getConfig,
  saveConfig,
  isRemoteReady,
  statusInfo,
  buildContext,
  formatRich,
  askGuest,
  suggestAdminReply,
  isUrgentForHuman,
  testConnection,
};
})();

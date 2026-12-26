// static/js/storage.js
// ========================================
// 本地缓存管理（联系人 + 聊天记录）
// 全部为全局函数，供 app.js / roles.js 调用。
// ========================================

const CACHE_KEYS = {
  CONTACTS: 'pchat_contacts',
  CONTACTS_TIME: 'pchat_contacts_time',
  CHAT_HISTORY: 'pchat_history',
};

const CONTACTS_CACHE_DURATION = 60 * 60 * 1000; // 1小时
const HISTORY_MAX_ITEMS = 50;                   // 每会话保留最近 50 条

// ========================================
// 联系人列表（1 小时缓存）
// ========================================
function getContactsCache() {
  const raw = localStorage.getItem(CACHE_KEYS.CONTACTS);
  const time = parseInt(localStorage.getItem(CACHE_KEYS.CONTACTS_TIME) || '0');
  if (!raw || Date.now() - time > CONTACTS_CACHE_DURATION) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function setContactsCache(contacts) {
  // 安全修复（P2-6）：localStorage 写入可能因配额超限 / 隐私模式抛异常，
  // 这里统一 try/catch —— 缓存只是加速手段，失败绝不能让上层业务流程中断。
  try {
    localStorage.setItem(CACHE_KEYS.CONTACTS, JSON.stringify(contacts));
    localStorage.setItem(CACHE_KEYS.CONTACTS_TIME, String(Date.now()));
  } catch (e) {
    console.warn('写入联系人缓存失败（忽略）:', e && e.message);
  }
}

// ========================================
// 聊天记录（按登录会话版本隔离，保留最近 50 条）
// 存储结构：{ version: <sessionVersion>, messages: [...] }
// ========================================

// 读取当前会话的聊天缓存；版本不匹配时返回空并清除
function getChatHistoryCache(contactId) {
  const sessionVersion = sessionStorage.getItem('sessionVersion') || '';
  const key = `${CACHE_KEYS.CHAT_HISTORY}_${contactId}`;

  // 内存降级缓存优先（localStorage 写失败时仍能读到本页刚写入的内容）
  const mem = memoryHistoryCache.get(key);
  if (mem && mem.version === sessionVersion) return mem.messages;

  let raw = null;
  try {
    raw = localStorage.getItem(key);
  } catch (e) {
    return [];
  }
  if (!raw) return [];
  try {
    const data = JSON.parse(raw);
    if (data.version !== sessionVersion) {
      localStorage.removeItem(key);
      return [];
    }
    return Array.isArray(data.messages) ? data.messages : [];
  } catch {
    localStorage.removeItem(key);
    return [];
  }
}

// 配额超限时的内存降级缓存（key -> { version, messages }）。
// 只在本页生命周期内有效，刷新即丢；作用是让「缓存写不进去」不影响对话流程。
const memoryHistoryCache = new Map();
const MAX_CACHE_BYTES = 400 * 1024;   // 单会话缓存上限，超出继续裁剪
let warnedCacheQuota = false;

// 按体积裁剪：先保留最近 N 条；仍超限则对半砍，保证 payload 不会撑爆配额
function trimMessagesForCache(messages) {
  let trimmed = (messages || []).slice(-HISTORY_MAX_ITEMS);
  let payload = JSON.stringify(trimmed);
  let guard = 0;
  while (trimmed.length > 4 && payload.length > MAX_CACHE_BYTES && guard < 8) {
    trimmed = trimmed.slice(-Math.max(4, Math.floor(trimmed.length / 2)));
    payload = JSON.stringify(trimmed);
    guard += 1;
  }
  return trimmed;
}

function setChatHistoryCache(contactId, messages) {
  const sessionVersion = sessionStorage.getItem('sessionVersion') || '';
  const key = `${CACHE_KEYS.CHAT_HISTORY}_${contactId}`;
  // 安全修复（P2-6）：setItem 配额超限会抛异常，而生成流程正好会走到这里，
  // 不捕获就会让「AI 回复已拿到、却因缓存写入失败而中断」。
  const trimmed = trimMessagesForCache(messages);
  try {
    localStorage.setItem(key, JSON.stringify({ version: sessionVersion, messages: trimmed }));
    memoryHistoryCache.delete(key);
  } catch (e) {
    // 降级为内存缓存：页面内仍能读到，业务不中断
    memoryHistoryCache.set(key, { version: sessionVersion, messages: trimmed });
    if (!warnedCacheQuota) {
      warnedCacheQuota = true;
      console.warn('本地缓存写入失败，已降级为内存缓存:', e && e.message);
      try {
        if (typeof showToast === 'function') showToast('本地存储空间不足，聊天缓存已改为内存模式', 'info');
      } catch (_) { /* 提示失败忽略 */ }
    }
  }
}

function appendChatMessageCache(contactId, message) {
  const history = getChatHistoryCache(contactId);
  history.push(message);
  setChatHistoryCache(contactId, history);
}

// ========================================
// 清除所有缓存
// ========================================
function clearAllCache() {
  const keys = Object.values(CACHE_KEYS);
  memoryHistoryCache.clear();   // 同步清理内存降级缓存
  // 反向迭代：删除过程中 localStorage 长度会变化，正向迭代会漏删
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (k && keys.some(prefix => k.startsWith(prefix))) {
      localStorage.removeItem(k);
    }
  }
}

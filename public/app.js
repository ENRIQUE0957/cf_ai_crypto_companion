// ===== Blueberry Trader – app.js (drop-in) =====
const $ = (s) => document.querySelector(s);

// --- Chat log helpers ---
const log = $('#log');

function appendMsg(role, text) {
  // role: 'user' | 'bot'
  const div = document.createElement('div');
  div.className = `msg ${role === 'user' ? 'user' : 'bot'}`;
  div.textContent = text;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

// Fallback text appender (kept for non-chat notices)
function append(t) {
  const d = document.createElement('p');
  d.textContent = t;
  log.appendChild(d);
  log.scrollTop = log.scrollHeight;
}

// --- fetch wrapper ---
async function jfetch(url, opts = {}) {
  try {
    const r = await fetch(url, opts);
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      throw new Error(`${r.status} ${r.statusText} :: ${text}`);
    }
    const ct = r.headers.get('content-type') || '';
    if (ct.includes('application/json')) return await r.json();
    return await r.text();
  } catch (err) {
    console.error('FETCH ERROR', url, err);
    append(`⚠️ ${url} → ${err.message}`);
    throw err;
  }
}

// --- UI helpers (toasts / busy / flash) ---
function toast(msg, type = 'success', ms = 2400) {
  const host =
    document.getElementById('toast') ||
    (() => {
      const t = document.createElement('div');
      t.id = 'toast';
      document.body.appendChild(t);
      return t;
    })();
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => {
    el.classList.add('fade-out');
    el.addEventListener('animationend', () => el.remove(), { once: true });
  }, ms);
}
function busy(button, p) {
  if (!(button instanceof HTMLElement)) return p;
  button.classList.add('is-busy');
  button.disabled = true;
  const done = () => {
    button.classList.remove('is-busy');
    button.disabled = false;
  };
  return Promise.resolve(p).then(
    (x) => {
      done();
      return x;
    },
    (e) => {
      done();
      throw e;
    }
  );
}
function flash(selOrEl) {
  const el = typeof selOrEl === 'string' ? document.querySelector(selOrEl) : selOrEl;
  if (!el) return;
  el.classList.remove('flash');
  void el.offsetWidth; // restart animation
  el.classList.add('flash');
}

// --- elements ---
const $ask = $('#ask');
const $add = $('#add');
const $order = $('#order');
const $pf = $('#pf');
const $bt = $('#bt');

// --- Chat ---
$ask.onclick = async () => {
  const inputEl = $('#q');
  const input = inputEl.value.trim();
  if (!input) return;

  appendMsg('user', input);
  inputEl.value = '';

  try {
    const j = await busy(
      $ask,
      jfetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input }),
      })
    );
    appendMsg('bot', j.text || (typeof j === 'string' ? j : JSON.stringify(j)));
    toast('Answered', 'success');
  } catch (e) {
    appendMsg('bot', 'Sorry — I hit an error. Try again.');
    toast('Chat error', 'error');
  }
};

// --- Watchlist ---
$add.onclick = async () => {
  const symbol = $('#sym').value.trim();
  if (!symbol) return;

  try {
    await busy(
      $add,
      jfetch('/api/watchlist/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol }),
      })
    );
    await refreshWatch();
    toast(`Added ${symbol.toLowerCase()}`, 'success');
    flash('#watch');
  } catch {
    toast('Add failed', 'error');
  }
};

async function refreshWatch() {
  const ul = $('#watch');
  ul.innerHTML = '';
  try {
    const arr = await jfetch('/api/watchlist');
    for (const s of arr) {
      const li = document.createElement('li');
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = s;
      li.appendChild(tag);
      ul.appendChild(li);
    }
  } catch {
    // already logged by jfetch
  }
}

// --- Orders ---
$order.onclick = async () => {
  const side = $('#side').value;
  const symbol = ($('#osym').value || 'bitcoin').trim();
  const usd = +($('#usd').value || '0');

  try {
    const j = await busy(
      $order,
      jfetch('/api/order/market', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side, symbol, usd }),
      })
    );
    $('#orderOut').textContent = JSON.stringify(j, null, 2);
    toast(`${side.toUpperCase()} ${symbol} • $${usd}`, 'success');
    flash('#orderOut');
    append(`✅ ${side.toUpperCase()} ${symbol} $${usd}`);
  } catch {
    toast('Order failed', 'error');
  }
};

// --- Portfolio ---
$pf.onclick = async () => {
  try {
    const j = await busy($pf, jfetch('/api/portfolio'));
    $('#pfOut').textContent = JSON.stringify(j, null, 2);
    toast('Portfolio updated', 'success');
    flash('#pfOut');
  } catch {
    toast('Portfolio error', 'error');
  }
};

// --- Backtest ---
$bt.onclick = async () => {
  const symbol = ($('#bsym').value || 'bitcoin').trim();
  const fast = +$('#fast').value || 10;
  const slow = +$('#slow').value || 50;

  try {
    const j = await busy(
      $bt,
      jfetch('/api/backtest/sma', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, fast, slow }),
      })
    );
    $('#btOut').textContent = JSON.stringify(j, null, 2);
    toast('Backtest complete', 'success');
    flash('#btOut');
  } catch {
    toast('Backtest error', 'error');
  }
};

// initial load
refreshWatch();


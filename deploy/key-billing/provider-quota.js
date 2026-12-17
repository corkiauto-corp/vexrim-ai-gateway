// Inlined in the CPA Key Billing admin UI. Never derive account quotas from billed tokens.
const quotaText = (zh, en) => locale() === "zh-CN" ? zh : en;

function authFileDisplayName(file) {
  return file.note?.trim() || file.title?.trim() || (file.category === "codex" ? "GPT · Codex" : file.category);
}

function isCommandCode(provider) {
  return !provider.disabled && provider.auth_index && provider.type === "openai-compatibility" &&
    /^https:\/\/api\.commandcode\.ai\/provider\/v1\/?$/.test(provider.base_url);
}

function ccWindows(body) {
  const rows = [];
  for (const [key, seconds] of [["fiveHour", 18000], ["weekly", 604800]]) {
    const { used, cap, resetAt, exceeded } = body.windowLimits?.[key] || {};
    if (!Number.isFinite(cap) || cap <= 0 || !Number.isFinite(used) || used < 0) continue;
    const reset = new Date(resetAt);
    rows.push({
      window_seconds: seconds,
      remaining_percent: exceeded ? 0 : Math.max(0, (1 - used / cap) * 100),
      reset_at: Number.isFinite(resetAt) && resetAt > 0 && Number.isFinite(+reset) ? reset.toISOString() : undefined
    });
  }
  return rows;
}

function quotaPercent(row) {
  const n = row.remaining_percent;
  if (row.reset_at && !(Date.parse(row.reset_at) > Date.now())) return null;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

async function loadProviderQuotas(refresh, progress = () => {}) {
  if (currentRole !== "admin") return [];
  const session = sessionGeneration;
  // Required by the two directory endpoints. The quota windows themselves are not date-filtered.
  const range = new URLSearchParams({ from: new Date(Date.now() - 3600000).toISOString(), to: new Date().toISOString() });
  const read = async (name, fn) => {
    try { return await fn(); } catch (error) {
      if (error instanceof AuthError || error instanceof StaleRequestError) throw error;
      return { name, failed: true };
    }
  };
  const [auth, apiKeys] = await Promise.all([
    read("OAuth", () => plugin("GET", "/auth-files?include_weight=false&" + range)),
    read("API", () => plugin("GET", "/ai-providers?" + range))
  ]);
  const checks = [];
  if (auth.failed) checks.push(() => auth);
  for (const file of auth.files || []) {
    if (file.disabled) continue;
    const name = authFileDisplayName(file);
    checks.push(() => read(name, async () => {
      const query = file.quota_supported && file.auth_index && (refresh || !file.quota);
      const snapshot = query
        ? await plugin("GET", "/auth-files/quota?auth_index=" + encodeURIComponent(file.auth_index), null, { timeoutMS: AUTH_QUOTA_TIMEOUT_MS })
        : file.quota;
      return { name, plan: snapshot?.plan, windows: snapshot?.quota, fetched: snapshot?.fetched_at };
    }));
  }
  if (apiKeys.failed) checks.push(() => apiKeys);
  const seen = new Set();
  for (const provider of apiKeys.providers || []) {
    if (provider.disabled || (provider.auth_index && seen.has(provider.auth_index))) continue;
    seen.add(provider.auth_index);
    const name = provider.name || provider.type;
    checks.push(() => read(name, async () => {
      // Use the host's credential-bound request, not a browser request to an upstream.
      if (isCommandCode(provider)) {
        const result = await upstreamBalanceJSON(provider, "https://api.commandcode.ai/alpha/billing/credits");
        return { name, windows: ccWindows(result), fetched: new Date().toISOString() };
      }
      // Native adapters return a balance, not a percentage. Only query them on explicit refresh.
      const adapter = refresh && aiBalanceUpstream(provider);
      if (!adapter) return { name, balance: provider.balance };
      const balances = await adapter.read((path) => upstreamBalanceJSON(provider, "https://" + adapter.host + path), adapter.host);
      return { name, balance: { balances, fetched_at: new Date().toISOString() } };
    }));
  }
  const rows = [];
  for (let i = 0; i < checks.length; i += 3) {
    if (session !== sessionGeneration || currentRole !== "admin") throw new StaleRequestError();
    await Promise.all(checks.slice(i, i + 3).map(async (check, offset) => {
      const row = await check();
      if (session !== sessionGeneration || currentRole !== "admin") throw new StaleRequestError();
      rows[i + offset] = row;
      progress(rows.filter(Boolean));
    }));
  }
  return rows;
}

function providerWindow(row, fetched) {
  const percent = quotaPercent(row);
  const reset = Date.parse(row.reset_at);
  const observed = Date.parse(row.observed_at || fetched);
  const fallback = row.window_seconds === 18000 ? quotaText("5 小时", "5h")
    : row.window_seconds === 604800 ? m("backend.weekly_limit") : m("ui.quota");
  const label = row.label || row.label_message ? quotaLabel(row) : fallback;
  const value = percent == null ? "—" : Number(percent.toFixed(1)) + "%";
  const time = Number.isFinite(reset) && reset > Date.now()
    ? quotaText("重置 ", "Resets ") + compactResetDate(new Date(reset))
    : row.reset_at ? quotaText("请刷新额度", "Refresh quota") : "";
  return el("div", { class: "auth-quota-row" },
    el("div", { class: "auth-quota-head" }, el("span", { class: "auth-quota-label", text: label }),
      el("strong", { class: "auth-quota-value", text: value })),
    renderQuotaBar(percent, label),
    el("div", { class: "auth-quota-foot" },
      Number.isFinite(observed) && el("span", { text: quotaText("更新 ", "As of ") + compactResetDate(new Date(observed)) }),
      el("span", { class: "auth-quota-reset-time", text: time })));
}

function providerCard(row, number) {
  const name = row.name + (number ? ` #${number}` : "");
  let content;
  if (row.windows?.length) content = [...row.windows]
    .sort((a, b) => (b.window_seconds === 604800) - (a.window_seconds === 604800))
    .map((window) => providerWindow(window, row.fetched));
  else if (row.balance?.balances?.length) content = row.balance.balances.map((b) =>
    renderAIBalanceRow({ currency: b.currency, amount: b.amount, depleted: b.depleted, parts: [] }, row.balance.fetched_at));
  else content = el("span", { class: "muted small", text: row.failed ? quotaText("查询失败", "Query failed") : quotaText("暂无可用额度数据", "No quota data") });
  return el("div", { class: "provider-cell" },
    el("div", { class: "row" }, el("strong", { class: "mask-blur", text: name }), row.plan && el("span", { class: "tag plain", text: row.plan })),
    Array.isArray(content) ? el("div", { class: "provider-windows" }, content) : content);
}

let providerState = {};
function clearProviderQuotas() {
  providerState = {};
  $("provider-quotas").replaceChildren();
  for (const section of pages.admin.analysis.sections) section.displayed = null;
}

function showProviderQuotas(force = false) {
  if (currentRole !== "admin" || currentTab !== "analysis") return;
  // Wait for an authenticated admin read, even on a direct #admin/analysis login.
  // Once loaded, the snapshot belongs to this session, not the chart filters.
  if (!analysisQueries.admin.value && !resources.admin.currency.value) return;
  const state = providerState;
  if (!state.busy && (force || !state.rows)) {
    state.busy = true;
    guard(async () => {
      try {
        state.rows = await loadProviderQuotas(force, (rows) => {
          if (state !== providerState || !state.busy) return;
          state.rows = rows;
          paintProviderQuotas(state);
        });
      } finally {
        state.busy = false;
        if (state === providerState && currentRole === "admin") paintProviderQuotas(state);
      }
    });
  }
  paintProviderQuotas(state);
}

function paintProviderQuotas({ rows = [], busy }) {
  const totals = new Map(), counts = new Map();
  for (const row of rows) totals.set(row.name, 1 + (totals.get(row.name) || 0));
  const cards = rows.map((row) => {
    counts.set(row.name, 1 + (counts.get(row.name) || 0));
    return providerCard(row, totals.get(row.name) > 1 ? counts.get(row.name) : 0);
  });
  $("provider-quotas").replaceChildren(
    el("div", { class: "row spread" },
      el("div", { class: "provider-heading" },
        el("h2", { id: "provider-quota-heading", text: quotaText("供应商剩余额度", "Provider quota remaining") }),
        el("span", { class: "muted small", text: quotaText("当前快照 · 不受时间和成员筛选影响", "Current snapshot · independent of date and key filters") })),
      credentialActionButton("refresh", m("ui.update_quotas"), {
        disabled: busy, className: busy ? "loading" : "", run: () => showProviderQuotas(true)
      })),
    el("div", { class: "provider-grid", "aria-live": "polite" },
      cards.length ? cards : el("span", { class: "muted small", text: busy ? m("ui.loading") : m("ui.no_data") })));
}

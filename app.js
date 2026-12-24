/**
 * VV Catering — Order Manager Core Logic
 */
(function () {
  const CFG = window.VV_CONFIG;
  const DB = window.VV_DB;

  const STATUS_META = {
    pending: { label: "Pending", next: "cooking", nextLabel: "Start Cooking" },
    cooking: { label: "Cooking", next: "packed", nextLabel: "Mark Packed" },
    packed: { label: "Packed", next: "ready", nextLabel: "Mark Ready" },
    ready: { label: "Ready", next: "picked_up", nextLabel: "Picked Up" },
    picked_up: { label: "Picked Up", next: null, nextLabel: null },
    cancelled: { label: "Cancelled", next: null, nextLabel: null },
  };

  const state = {
    orders: [],
    settings: null,
    auditLog: [],
    filter: "all",
    search: "",
    sort: "newest",
    prepCollapsed: false,
    editingOrderId: null,
    formQty: {},
    formCustomItems: [],
    waOrder: null,
    waTemplate: "confirm",
    payOrderId: null,
  };

  const $ = (id) => document.getElementById(id);

  // ---------- Helpers ----------
  function fmtMoney(n) {
    const val = Math.round(Number(n) || 0);
    return "₹" + val.toLocaleString("en-IN");
  }

  function fmtQty(q) {
    const num = Number(q) || 0;
    return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(2)));
  }

  function normalizePhone(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.length === 10) return "91" + digits;
    if (digits.length === 12 && digits.startsWith("91")) return digits;
    if (digits.length === 11 && digits.startsWith("0")) return "91" + digits.slice(1);
    return digits;
  }

  function displayPhone(norm) {
    if (!norm) return "";
    if (norm.length === 12 && norm.startsWith("91")) return "+91 " + norm.slice(2);
    return "+" + norm;
  }

  function orderTotal(o) {
    const items = Array.isArray(o.items) ? o.items : [];
    return items.reduce((sum, it) => sum + (Number(it.qty) || 0) * (Number(it.price) || 0), 0);
  }

  function orderBalance(o) {
    return Math.max(0, orderTotal(o) - (Number(o.advance) || 0));
  }

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function csvCell(val) {
    const s = String(val ?? "").replace(/"/g, '""');
    return `"${s}"`;
  }

  async function sha256Hex(text) {
    const enc = new TextEncoder().encode(text);
    const buf = await crypto.subtle.digest("SHA-256", enc);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  let toastTimer = null;
  function showToast(text, actionLabel, onAction, duration = 4500) {
    const el = $("toast");
    const act = $("toast-action");
    $("toast-text").textContent = text;
    if (actionLabel && typeof onAction === "function") {
      act.textContent = actionLabel;
      act.classList.remove("hidden");
      act.onclick = () => {
        el.classList.add("hidden");
        onAction();
      };
    } else {
      act.classList.add("hidden");
      act.onclick = null;
    }
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), duration);
  }

  function addAudit(message) {
    const entry = {
      id: Date.now() + "-" + Math.random().toString(36).slice(2, 6),
      time: new Date().toISOString(),
      message,
    };
    state.auditLog.unshift(entry);
    if (state.auditLog.length > 250) state.auditLog = state.auditLog.slice(0, 250);
    DB.saveJson(DB.KEYS.audit, state.auditLog);
    return entry;
  }

  function nextOrderCode() {
    const prefix = (state.settings.event.orderPrefix || "VV").toUpperCase();
    let maxNum = 0;
    for (const o of state.orders) {
      const m = String(o.code || "").match(/(\d+)$/);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
    return `#${prefix}-${String(maxNum + 1).padStart(3, "0")}`;
  }

  function buildUpiLink(amount, orderCode) {
    const { upiId, upiName } = state.settings.paymentLinks;
    if (!upiId) return "";
    const params = new URLSearchParams({
      pa: upiId.trim(),
      pn: (upiName || CFG.business.name).trim(),
      am: String(Math.max(1, Math.round(Number(amount) || 0))),
      cu: "INR",
      tn: `Order ${String(orderCode || "").replace("#", "")}`,
    });
    return `upi://pay?${params.toString()}`;
  }

  // ---------- Settings & Persistence ----------
  function defaultSettings() {
    return {
      event: { ...CFG.defaultEvent },
      location: CFG.business.location,
      phones: [...CFG.business.phones],
      menu: CFG.defaultMenu.map((m) => ({ ...m, keywords: [...(m.keywords || [])] })),
      paymentLinks: { ...CFG.defaultPaymentLinks },
      snow: true,
    };
  }

  function loadLocalData() {
    state.orders = DB.loadJson(DB.KEYS.orders, []);
    state.auditLog = DB.loadJson(DB.KEYS.audit, []);
    const saved = DB.loadJson(DB.KEYS.settings, null);
    state.settings = saved
      ? {
          ...defaultSettings(),
          ...saved,
          event: { ...defaultSettings().event, ...(saved.event || {}) },
          paymentLinks: { ...defaultSettings().paymentLinks, ...(saved.paymentLinks || {}) },
          menu: Array.isArray(saved.menu) && saved.menu.length ? saved.menu : defaultSettings().menu,
        }
      : defaultSettings();

    // Ensure newly added default menu items (e.g. Big Rice, Payasam) exist on older devices
    const existingIds = new Set(state.settings.menu.map((m) => m.id));
    let menuUpdated = false;
    for (const def of CFG.defaultMenu) {
      if (!existingIds.has(def.id)) {
        state.settings.menu.push({ ...def, keywords: [...(def.keywords || [])] });
        menuUpdated = true;
      }
    }
    if (menuUpdated) DB.saveJson(DB.KEYS.settings, state.settings);
  }

  function saveSettings() {
    state.settings.updatedAt = new Date().toISOString();
    DB.saveSettings(state.settings);
    applyHeaderAndSnow();
  }

  function applyRemoteSettings(remote) {
    if (!remote || typeof remote !== "object") return;
    state.settings = {
      ...defaultSettings(),
      ...remote,
      event: { ...defaultSettings().event, ...(remote.event || {}) },
      paymentLinks: { ...defaultSettings().paymentLinks, ...(remote.paymentLinks || {}) },
      menu: Array.isArray(remote.menu) && remote.menu.length ? remote.menu : defaultSettings().menu,
    };
    applyHeaderAndSnow();
    renderAll();
  }

  // ---------- Festive Snow ----------
  function initSnow() {
    const layer = $("snow-layer");
    layer.innerHTML = "";
    const count = 22;
    for (let i = 0; i < count; i++) {
      const f = document.createElement("span");
      f.className = "snowflake";
      const size = 2 + Math.random() * 3.5;
      f.style.width = `${size}px`;
      f.style.height = `${size}px`;
      f.style.left = `${Math.random() * 100}%`;
      f.style.animationDuration = `${9 + Math.random() * 10}s`;
      f.style.animationDelay = `${-Math.random() * 14}s`;
      layer.appendChild(f);
    }
  }

  function applyHeaderAndSnow() {
    const meta = `${state.settings.event.title} • ${state.settings.event.date}`;
    $("header-event-meta").textContent = meta;
    $("lock-event-label").textContent = meta;
    $("snow-layer").classList.toggle("off", !state.settings.snow);
    $("toggle-snow").checked = !!state.settings.snow;
  }

  // ---------- PIN Lock Screen ----------
  function isUnlocked() {
    return (
      localStorage.getItem("vv_unlocked_v1") === "1" ||
      sessionStorage.getItem("vv_unlocked_v1") === "1"
    );
  }

  let isRefreshing = false;
  async function triggerRefresh(manual = false) {
    if (isRefreshing) return;
    if (!navigator.onLine) {
      updateSyncBadge(DB.getStatus());
      if (manual) showToast("Offline — showing saved orders on this phone");
      return;
    }
    isRefreshing = true;
    const btn = $("btn-refresh");
    if (btn) btn.classList.add("spinning");
    try {
      const res = await DB.refreshNow();
      if (res && Array.isArray(res.orders)) {
        state.orders = res.orders;
        renderAll();
      }
      if (res && res.needsPinForSheets) {
        showToast("Lock & unlock once with PIN to activate Sheet sync", "Lock Now", () => {
          localStorage.removeItem("vv_unlocked_v1");
          sessionStorage.removeItem("vv_unlocked_v1");
          $("app").classList.add("hidden");
          $("lock-screen").classList.remove("hidden");
        });
      } else if (manual) {
        showToast(res && res.ok ? "Orders synced to latest!" : "Checked — showing latest available");
      }
    } catch {
      if (manual) showToast("Could not reach cloud — showing saved orders");
    } finally {
      isRefreshing = false;
      if (btn) btn.classList.remove("spinning");
    }
  }

  function showApp() {
    $("lock-screen").classList.add("hidden");
    $("app").classList.remove("hidden");
    renderAll();
    DB.connect({
      onOrders: (remoteOrders) => {
        state.orders = remoteOrders;
        renderAll();
      },
      onSettings: applyRemoteSettings,
      onStatus: updateSyncBadge,
    }).then(() => triggerRefresh(false));
  }

  function updateSyncBadge(status) {
    const badge = $("sync-badge");
    badge.className = "sync-badge";
    if (status.firebase === "live" || status.sheets === "live") {
      badge.classList.add("live");
    } else if (status.firebase === "error" || status.sheets === "error") {
      badge.classList.add("error");
    }
    $("sync-badge-text").textContent = status.message || "Local Only";

    const fbPill = $("fb-status-pill");
    const gsPill = $("gs-status-pill");
    if (fbPill) {
      fbPill.textContent = status.firebase === "live" ? "Connected" : status.firebase === "error" ? "Error" : "Not configured";
      fbPill.className = `pill ${status.firebase === "live" ? "pill-ready" : status.firebase === "error" ? "pill-unpaid" : "pill-muted"}`;
    }
    if (gsPill) {
      gsPill.textContent = status.sheets === "live" ? "Connected" : status.sheets === "error" ? "Error" : "Not configured";
      gsPill.className = `pill ${status.sheets === "live" ? "pill-ready" : status.sheets === "error" ? "pill-unpaid" : "pill-muted"}`;
    }
  }

  function setupPinAuth() {
    const form = $("pin-form");
    const input = $("pin-input");
    const err = $("pin-error");

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const now = Date.now();
      const lockUntil = Number(localStorage.getItem("vv_lock_until") || 0);
      if (now < lockUntil) {
        const secs = Math.ceil((lockUntil - now) / 1000);
        err.textContent = `Too many tries. Wait ${secs}s.`;
        return;
      }

      const entered = input.value.trim();
      const digest = await sha256Hex(`${CFG.auth.salt}:${entered}`);
      if (digest === CFG.auth.pinHash) {
        localStorage.removeItem("vv_pin_attempts");
        localStorage.removeItem("vv_lock_until");
        if ($("remember-device").checked) {
          localStorage.setItem("vv_unlocked_v1", "1");
        } else {
          sessionStorage.setItem("vv_unlocked_v1", "1");
        }
        // Save PIN temporarily in cloud config if Sheets URL is set without PIN
        const cloud = DB.getCloudConfig();
        if (cloud.gsUrl && !cloud.gsPin) {
          cloud.gsPin = entered;
          DB.saveCloudConfig(cloud);
        }
        input.value = "";
        err.textContent = "";
        showApp();
      } else {
        const tries = Number(localStorage.getItem("vv_pin_attempts") || 0) + 1;
        localStorage.setItem("vv_pin_attempts", String(tries));
        input.classList.remove("shake");
        void input.offsetWidth;
        input.classList.add("shake");
        input.value = "";
        if (tries >= CFG.auth.maxAttempts) {
          localStorage.setItem("vv_lock_until", String(Date.now() + CFG.auth.lockoutSeconds * 1000));
          localStorage.setItem("vv_pin_attempts", "0");
          err.textContent = `Too many wrong tries. Locked for ${CFG.auth.lockoutSeconds}s.`;
        } else {
          err.textContent = `Incorrect PIN (${CFG.auth.maxAttempts - tries} tries left).`;
        }
      }
    });
  }

  // ---------- Rendering ----------
  function renderAll() {
    renderStats();
    renderPrepSummary();
    renderFilterChips();
    renderOrdersList();
    updateSyncBadge(DB.getStatus());
  }

  function renderStats() {
    const active = state.orders.filter((o) => o.status !== "cancelled");
    const readyCount = active.filter((o) => o.status === "ready").length;
    const doneCount = active.filter((o) => o.status === "picked_up").length;

    let totalSales = 0;
    let cashCollected = 0;
    let upiCollected = 0;
    let balanceDue = 0;

    for (const o of active) {
      const tot = orderTotal(o);
      const adv = Math.min(tot, Number(o.advance) || 0);
      totalSales += tot;
      balanceDue += Math.max(0, tot - adv);
      if (o.paymentMethod === "cash") cashCollected += adv;
      if (o.paymentMethod === "upi") upiCollected += adv;
    }

    $("stat-orders").textContent = String(active.length);
    $("stat-orders-sub").textContent = `${readyCount} ready • ${doneCount} picked up`;
    $("stat-cash").textContent = fmtMoney(cashCollected);
    $("stat-upi").textContent = fmtMoney(upiCollected);
    $("stat-balance").textContent = fmtMoney(balanceDue);
    $("stat-total-sales").textContent = `Total sales: ${fmtMoney(totalSales)}`;
  }

  function renderPrepSummary() {
    const active = state.orders.filter((o) => o.status !== "cancelled");
    const agg = new Map();

    // Seed active menu items first so they always show
    for (const m of state.settings.menu.filter((x) => x.active !== false)) {
      agg.set(m.name.toLowerCase(), { name: m.name, unit: m.unit || "KG", total: 0, done: 0 });
    }

    let totalContainers = 0;
    for (const o of active) {
      const isDone = ["packed", "ready", "picked_up"].includes(o.status);
      for (const it of o.items || []) {
        const key = String(it.name || "").toLowerCase();
        if (!agg.has(key)) {
          agg.set(key, { name: it.name, unit: it.unit || "unit", total: 0, done: 0 });
        }
        const entry = agg.get(key);
        const qty = Number(it.qty) || 0;
        entry.total += qty;
        if (isDone) entry.done += qty;
        totalContainers += Math.ceil(qty);
      }
    }

    $("prep-container-est").textContent = `Est. food-grade containers: ${totalContainers}`;
    const grid = $("prep-grid");
    grid.classList.toggle("hidden", state.prepCollapsed);
    $("btn-toggle-prep").textContent = state.prepCollapsed ? "Show" : "Hide";

    grid.innerHTML = Array.from(agg.values())
      .map((item) => {
        const rem = Math.max(0, item.total - item.done);
        const pct = item.total > 0 ? Math.min(100, Math.round((item.done / item.total) * 100)) : 0;
        return `
          <div class="prep-item">
            <div class="prep-item-name">${escapeHtml(item.name)}</div>
            <div class="prep-item-total">${fmtQty(item.total)} ${escapeHtml(item.unit)}</div>
            <div class="prep-progress"><div class="prep-progress-bar" style="width:${pct}%"></div></div>
            <div class="prep-item-meta">${fmtQty(item.done)} packed • ${fmtQty(rem)} left</div>
          </div>
        `;
      })
      .join("");
  }

  function renderFilterChips() {
    const counts = {
      all: state.orders.filter((o) => o.status !== "cancelled").length,
      pending: 0,
      cooking: 0,
      packed: 0,
      ready: 0,
      picked_up: 0,
      unpaid: 0,
      cancelled: 0,
    };
    for (const o of state.orders) {
      if (counts[o.status] !== undefined) counts[o.status]++;
      if (o.status !== "cancelled" && orderBalance(o) > 0) counts.unpaid++;
    }

    const tabs = [
      ["all", "All"],
      ["pending", "Pending"],
      ["cooking", "Cooking"],
      ["packed", "Packed"],
      ["ready", "Ready"],
      ["picked_up", "Picked Up"],
      ["unpaid", "Balance Due"],
      ["cancelled", "Cancelled"],
    ];

    $("filter-chips").innerHTML = tabs
      .map(
        ([key, label]) => `
        <button class="chip ${state.filter === key ? "active" : ""}" type="button" data-filter="${key}">
          ${label} <span class="chip-count">${counts[key]}</span>
        </button>`
      )
      .join("");

    $("filter-chips").querySelectorAll(".chip").forEach((btn) => {
      btn.onclick = () => {
        state.filter = btn.dataset.filter;
        renderFilterChips();
        renderOrdersList();
      };
    });
  }

  function getFilteredOrders() {
    const q = state.search.trim().toLowerCase();
    let list = state.orders.filter((o) => {
      if (state.filter === "all" && o.status === "cancelled") return false;
      if (state.filter === "unpaid") {
        if (o.status === "cancelled" || orderBalance(o) <= 0) return false;
      } else if (state.filter !== "all" && o.status !== state.filter) {
        return false;
      }
      if (!q) return true;
      const itemText = (o.items || []).map((i) => i.name).join(" ").toLowerCase();
      return (
        String(o.code || "").toLowerCase().includes(q) ||
        String(o.name || "").toLowerCase().includes(q) ||
        String(o.phone || "").toLowerCase().includes(q) ||
        String(o.notes || "").toLowerCase().includes(q) ||
        itemText.includes(q)
      );
    });

    list.sort((a, b) => {
      if (state.sort === "oldest") return (a.createdAt || "").localeCompare(b.createdAt || "");
      if (state.sort === "balance") return orderBalance(b) - orderBalance(a);
      if (state.sort === "name") return String(a.name || "").localeCompare(String(b.name || ""));
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });
    return list;
  }

  function renderOrdersList() {
    const list = getFilteredOrders();
    const wrap = $("orders-list");
    const empty = $("empty-state");

    if (!list.length) {
      wrap.innerHTML = "";
      empty.classList.remove("hidden");
      $("empty-title").textContent = state.orders.length ? "No matching orders" : "No orders yet";
      $("empty-desc").innerHTML = state.orders.length
        ? "Try clearing your search or switching status filter."
        : "Tap <strong>+ New Order</strong> to log your first pickup order.";
      return;
    }

    empty.classList.add("hidden");
    wrap.innerHTML = list
      .map((o) => {
        const tot = orderTotal(o);
        const bal = orderBalance(o);
        const st = STATUS_META[o.status] || STATUS_META.pending;
        const payLabel =
          bal === 0 && tot > 0
            ? `PAID • ${(o.paymentMethod || "cash").toUpperCase()}`
            : o.advance > 0
            ? `ADV ${fmtMoney(o.advance)} • ${(o.paymentMethod || "").toUpperCase()}`
            : "UNPAID";
        const payClass =
          bal === 0 && tot > 0
            ? o.paymentMethod === "upi"
              ? "pill-upi"
              : "pill-cash"
            : o.advance > 0
            ? "pill-cooking"
            : "pill-unpaid";

        const itemsHtml = (o.items || [])
          .map(
            (i) =>
              `<span class="item-tag"><strong>${fmtQty(i.qty)} ${escapeHtml(i.unit || "")}</strong> ${escapeHtml(i.name)}</span>`
          )
          .join("");

        const hasPhone = !!o.phone;
        const callBtn = hasPhone
          ? `<a class="btn btn-sm btn-call" href="tel:+${escapeHtml(o.phone)}">Call</a>`
          : `<button class="btn btn-sm btn-call" type="button" disabled title="No phone saved">No Call</button>`;

        const nextBtn = st.next
          ? `<button class="btn btn-sm btn-advance-status" type="button" data-action="next" data-id="${escapeHtml(o.id)}">${escapeHtml(st.nextLabel)}</button>`
          : "";

        const payBtn =
          o.status !== "cancelled" && bal > 0
            ? `<button class="btn btn-sm btn-secondary" type="button" data-action="pay" data-id="${escapeHtml(o.id)}">Mark Paid</button>`
            : "";

        return `
          <article class="order-card status-${escapeHtml(o.status)}">
            <div class="order-top">
              <div>
                <div class="order-id">${escapeHtml(o.code)}</div>
                <h3 class="order-name">${escapeHtml(o.name)}</h3>
                <p class="order-phone ${hasPhone ? "" : "no-phone"}">${
                  hasPhone ? escapeHtml(displayPhone(o.phone)) : "No phone saved — use Choose Chat"
                }</p>
              </div>
              <div class="order-badges">
                <span class="pill pill-${escapeHtml(o.status)}">${escapeHtml(st.label)}</span>
                <span class="pill ${payClass}">${escapeHtml(payLabel)}</span>
              </div>
            </div>

            <div class="order-items">${itemsHtml || '<span class="muted-xs">No items</span>'}</div>
            ${o.notes ? `<div class="order-note">${escapeHtml(o.notes)}</div>` : ""}

            <div class="order-money">
              <div class="money-nums">
                <span>Total: <strong>${fmtMoney(tot)}</strong></span>
                <span>Paid: <strong>${fmtMoney(o.advance || 0)}</strong></span>
                <span>Bal: <strong class="${bal > 0 ? "bal-due" : "bal-ok"}">${fmtMoney(bal)}</strong></span>
              </div>
            </div>

            <div class="order-actions">
              ${callBtn}
              <button class="btn btn-sm btn-whatsapp" type="button" data-action="wa" data-id="${escapeHtml(o.id)}">WhatsApp</button>
              ${nextBtn}
              ${payBtn}
              <button class="btn btn-sm btn-secondary" type="button" data-action="edit" data-id="${escapeHtml(o.id)}">Edit</button>
            </div>
          </article>
        `;
      })
      .join("");

    wrap.querySelectorAll("[data-action]").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.id;
        const order = state.orders.find((x) => x.id === id);
        if (!order) return;
        const act = btn.dataset.action;
        if (act === "edit") openOrderModal(order);
        if (act === "wa") openWaModal(order, defaultTemplateForOrder(order));
        if (act === "pay") openPayModal(order);
        if (act === "next") advanceOrderStatus(order);
      };
    });
  }

  // ---------- Order Actions ----------
  function advanceOrderStatus(order) {
    const meta = STATUS_META[order.status];
    if (!meta || !meta.next) return;
    const nextStatus = meta.next;
    order.status = nextStatus;
    order.updatedAt = new Date().toISOString();
    const audit = addAudit(`${order.code} (${order.name}) → ${STATUS_META[nextStatus].label}`);
    DB.saveJson(DB.KEYS.orders, state.orders);
    DB.upsertOrder(order, audit);
    renderAll();

    if (nextStatus === "packed" || nextStatus === "ready") {
      showToast(`${order.code} marked ${STATUS_META[nextStatus].label}`, "Send WhatsApp", () =>
        openWaModal(order, "ready")
      );
    } else if (nextStatus === "picked_up") {
      showToast(`${order.code} picked up!`, "Send Thank You", () =>
        openWaModal(order, "thanks")
      );
    } else {
      showToast(`${order.code} → ${STATUS_META[nextStatus].label}`);
    }
  }

  function openPayModal(order) {
    state.payOrderId = order.id;
    $("pay-modal-desc").textContent = `Balance due for ${order.code} (${order.name}): ${fmtMoney(orderBalance(order))}`;
    openModal("pay-modal");
  }

  function markPaidVia(method) {
    const order = state.orders.find((o) => o.id === state.payOrderId);
    if (!order) return;
    order.advance = orderTotal(order);
    order.paymentMethod = method;
    order.updatedAt = new Date().toISOString();
    const audit = addAudit(`${order.code} (${order.name}) marked FULL PAID via ${method.toUpperCase()}`);
    DB.saveJson(DB.KEYS.orders, state.orders);
    DB.upsertOrder(order, audit);
    closeModal("pay-modal");
    renderAll();
    showToast(`${order.code} paid via ${method.toUpperCase()}`, "Send Thank You", () =>
      openWaModal(order, "thanks")
    );
  }

  // ---------- Order Modal (New / Edit) ----------
  function openModal(id) {
    $(id).classList.remove("hidden");
  }
  function closeModal(id) {
    $(id).classList.add("hidden");
  }

  function openOrderModal(order = null) {
    state.editingOrderId = order ? order.id : null;
    state.formQty = {};
    state.formCustomItems = [];

    $("order-modal-title").textContent = order ? `Edit ${order.code}` : "New Order";
    $("btn-delete-order").classList.toggle("hidden", !order);
    $("quick-paste-input").value = "";
    $("phone-hint").textContent = "";

    $("order-phone").value = order ? (order.phone ? displayPhone(order.phone) : "") : "";
    $("order-name").value = order ? order.name : "";
    $("order-advance").value = order ? Number(order.advance) || 0 : 0;
    $("order-pay-method").value = order ? order.paymentMethod || "unpaid" : "unpaid";
    $("order-status").value = order ? order.status || "pending" : "pending";
    $("order-notes").value = order ? order.notes || "" : "";

    const activeMenu = state.settings.menu.filter((m) => m.active !== false);
    for (const m of activeMenu) state.formQty[m.id] = 0;

    if (order && Array.isArray(order.items)) {
      for (const it of order.items) {
        const match = activeMenu.find(
          (m) => m.id === it.menuId || m.name.toLowerCase() === String(it.name || "").toLowerCase()
        );
        if (match) {
          state.formQty[match.id] = Number(it.qty) || 0;
        } else {
          state.formCustomItems.push({
            name: it.name || "",
            qty: Number(it.qty) || 1,
            unit: it.unit || "item",
            price: Number(it.price) || 0,
          });
        }
      }
    }

    renderOrderItemsBuilder();
    renderCustomItemsBuilder();
    updateFormTotals();
    openModal("order-modal");
  }

  function renderOrderItemsBuilder() {
    const activeMenu = state.settings.menu.filter((m) => m.active !== false);
    $("order-menu-items").innerHTML = activeMenu
      .map(
        (m) => `
        <div class="builder-row">
          <div class="builder-info">
            <div class="builder-name">${escapeHtml(m.name)}</div>
            <div class="builder-price">${fmtMoney(m.price)} / ${escapeHtml(m.unit || "KG")}</div>
          </div>
          <div class="qty-stepper">
            <button class="qty-btn" type="button" data-step="-0.5" data-id="${escapeHtml(m.id)}">−</button>
            <input class="qty-input" type="number" min="0" step="0.25" value="${state.formQty[m.id] || 0}" data-qty-id="${escapeHtml(m.id)}" />
            <button class="qty-btn" type="button" data-step="0.5" data-id="${escapeHtml(m.id)}">+</button>
          </div>
        </div>`
      )
      .join("");

    $("order-menu-items").querySelectorAll(".qty-btn").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.id;
        const delta = Number(btn.dataset.step);
        const next = Math.max(0, Number(((Number(state.formQty[id]) || 0) + delta).toFixed(2)));
        state.formQty[id] = next;
        const inp = $("order-menu-items").querySelector(`[data-qty-id="${id}"]`);
        if (inp) inp.value = next;
        updateFormTotals();
      };
    });

    $("order-menu-items").querySelectorAll("[data-qty-id]").forEach((inp) => {
      inp.oninput = () => {
        const id = inp.dataset.qtyId;
        state.formQty[id] = Math.max(0, Number(inp.value) || 0);
        updateFormTotals();
      };
    });
  }

  function renderCustomItemsBuilder() {
    $("order-custom-items").innerHTML = state.formCustomItems
      .map(
        (c, idx) => `
        <div class="custom-item-row">
          <input type="text" placeholder="Item name" value="${escapeHtml(c.name)}" data-ci-field="name" data-idx="${idx}" />
          <input type="number" min="0" step="0.5" placeholder="Qty" value="${c.qty}" data-ci-field="qty" data-idx="${idx}" />
          <input type="text" placeholder="Unit" value="${escapeHtml(c.unit)}" data-ci-field="unit" data-idx="${idx}" />
          <input type="number" min="0" step="1" placeholder="₹/unit" value="${c.price}" data-ci-field="price" data-idx="${idx}" />
          <button class="icon-btn" type="button" data-ci-del="${idx}" title="Remove">✕</button>
        </div>`
      )
      .join("");

    $("order-custom-items").querySelectorAll("[data-ci-field]").forEach((inp) => {
      inp.oninput = () => {
        const idx = Number(inp.dataset.idx);
        const f = inp.dataset.ciField;
        state.formCustomItems[idx][f] = f === "qty" || f === "price" ? Number(inp.value) || 0 : inp.value;
        updateFormTotals();
      };
    });
    $("order-custom-items").querySelectorAll("[data-ci-del]").forEach((btn) => {
      btn.onclick = () => {
        state.formCustomItems.splice(Number(btn.dataset.ciDel), 1);
        renderCustomItemsBuilder();
        updateFormTotals();
      };
    });
  }

  function collectFormItems() {
    const items = [];
    for (const m of state.settings.menu.filter((x) => x.active !== false)) {
      const q = Number(state.formQty[m.id]) || 0;
      if (q > 0) {
        items.push({ menuId: m.id, name: m.name, qty: q, unit: m.unit || "KG", price: Number(m.price) || 0 });
      }
    }
    for (const c of state.formCustomItems) {
      if (c.name.trim() && Number(c.qty) > 0) {
        items.push({
          menuId: "custom",
          name: c.name.trim(),
          qty: Number(c.qty),
          unit: (c.unit || "item").trim(),
          price: Number(c.price) || 0,
        });
      }
    }
    return items;
  }

  function updateFormTotals() {
    const items = collectFormItems();
    const total = items.reduce((s, i) => s + i.qty * i.price, 0);
    const adv = Number($("order-advance").value) || 0;
    const bal = Math.max(0, total - adv);
    $("form-total").textContent = fmtMoney(total);
    $("form-balance").textContent = fmtMoney(bal);
  }

  function checkDuplicatePhone() {
    const norm = normalizePhone($("order-phone").value);
    const hint = $("phone-hint");
    if (!norm) {
      hint.textContent = "Blank phone? You can still choose any chat in WhatsApp.";
      return;
    }
    const matches = state.orders.filter(
      (o) => o.phone === norm && o.id !== state.editingOrderId && o.status !== "cancelled"
    );
    if (matches.length) {
      hint.textContent = `Heads up: ${matches[0].code} (${matches[0].name}) already uses this number!`;
      if (!$("order-name").value.trim()) $("order-name").value = matches[0].name;
    } else {
      hint.textContent = "";
    }
  }

  function parseQuickPaste() {
    const raw = $("quick-paste-input").value.trim();
    if (!raw) return showToast("Paste a WhatsApp order message first");

    const lower = raw.toLowerCase();
    // Extract phone number (10-12 digits)
    const phoneMatch = raw.match(/(?:\+?91[\s-]?)?([6-9]\d{9})/);
    if (phoneMatch) $("order-phone").value = "+91 " + phoneMatch[1];

    // Extract advance paid
    const advMatch = lower.match(/(?:adv(?:ance)?|paid)\s*(?:rs\.?|₹)?\s*(\d+)/);
    if (advMatch) $("order-advance").value = advMatch[1];

    // Extract payment method
    if (/\b(upi|gpay|phonepe|paytm)\b/.test(lower)) $("order-pay-method").value = "upi";
    else if (/\bcash\b/.test(lower)) $("order-pay-method").value = "cash";

    // Match menu items with quantities like "2kg biriyani" or "beef 1.5 kg"
    const activeMenu = state.settings.menu.filter((m) => m.active !== false);
    for (const m of activeMenu) {
      const kws = [m.name.toLowerCase(), ...(m.keywords || []).map((k) => k.toLowerCase())];
      for (const kw of kws) {
        const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const r1 = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:kg|kgs|kilo|pkt|pack|box|plate|pc|pcs)?\\s*${escaped}`, "i");
        const r2 = new RegExp(`${escaped}\\s*[:\\-]?\\s*(\\d+(?:\\.\\d+)?)`, "i");
        const m1 = lower.match(r1) || lower.match(r2);
        if (m1) {
          state.formQty[m.id] = Number(m1[1]);
          break;
        }
      }
    }

    // Guess customer name (first words before digits/keywords)
    const nameCandidate = raw
      .replace(/(?:\+?91[\s-]?)?[6-9]\d{9}/g, "")
      .split(/[\n,\d]/)[0]
      .replace(/\b(hi|hello|order|for|sir|bro|pls|please|need)\b/gi, "")
      .trim();
    if (nameCandidate && !$("order-name").value.trim()) {
      $("order-name").value = nameCandidate.slice(0, 40);
    }

    renderOrderItemsBuilder();
    updateFormTotals();
    checkDuplicatePhone();
    showToast("Order auto-filled — double check quantities & name!");
  }

  function saveOrderFromForm(openWaAfter = false) {
    const name = $("order-name").value.trim();
    if (!name) {
      $("order-name").focus();
      return showToast("Please enter customer name");
    }
    const items = collectFormItems();
    if (!items.length) return showToast("Please add at least one item");

    const now = new Date().toISOString();
    const isEdit = !!state.editingOrderId;
    const existing = isEdit ? state.orders.find((o) => o.id === state.editingOrderId) : null;

    const order = {
      id: existing ? existing.id : "ord_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      code: existing ? existing.code : nextOrderCode(),
      name,
      phone: normalizePhone($("order-phone").value),
      items,
      advance: Math.max(0, Number($("order-advance").value) || 0),
      paymentMethod: $("order-pay-method").value,
      status: $("order-status").value,
      notes: $("order-notes").value.trim(),
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };

    if (isEdit) {
      const idx = state.orders.findIndex((o) => o.id === existing.id);
      if (idx >= 0) state.orders[idx] = order;
    } else {
      state.orders.unshift(order);
    }

    const audit = addAudit(
      `${isEdit ? "Updated" : "Added"} ${order.code} (${order.name}) — ${fmtMoney(orderTotal(order))}`
    );
    DB.saveJson(DB.KEYS.orders, state.orders);
    DB.upsertOrder(order, audit);
    closeModal("order-modal");
    renderAll();

    if (openWaAfter) {
      openWaModal(order, defaultTemplateForOrder(order));
    } else {
      showToast(`${order.code} saved!`, "WhatsApp", () => openWaModal(order, defaultTemplateForOrder(order)));
    }
  }

  // ---------- Smart WhatsApp Composer ----------
  const WA_TEMPLATES = [
    ["confirm", "Confirmed"],
    ["advance", "Advance Paid"],
    ["ready", "Packed & Ready"],
    ["upi", "UPI Pay + Screenshot"],
    ["reminder", "Pickup Reminder"],
    ["thanks", "Thank You + Review"],
    ["custom", "Custom"],
  ];

  function defaultTemplateForOrder(order) {
    if (order.status === "ready" || order.status === "packed") return "ready";
    if (order.status === "picked_up" || (orderBalance(order) === 0 && orderTotal(order) > 0)) return "thanks";
    if (order.advance > 0) return "advance";
    return "confirm";
  }

  function buildMessage(order, tplKey) {
    const biz = CFG.business.name;
    const loc = state.settings.location || CFG.business.location;
    const ev = state.settings.event;
    const tot = orderTotal(order);
    const adv = Number(order.advance) || 0;
    const bal = orderBalance(order);
    const itemLines = (order.items || [])
      .map((i) => `• ${fmtQty(i.qty)} ${i.unit || ""} ${i.name} — ${fmtMoney(i.qty * i.price)}`)
      .join("\n");
    const methodLabel =
      order.paymentMethod === "upi" ? "UPI" : order.paymentMethod === "cash" ? "Cash" : "Unpaid";
    const payLine =
      bal === 0 && tot > 0
        ? `Payment: *PAID in full (${methodLabel})* ✅`
        : adv > 0
        ? `Advance Paid: ${fmtMoney(adv)} (${methodLabel})\nBalance Due: *${fmtMoney(bal)}*`
        : `Total Amount: *${fmtMoney(tot)}*`;

    const { upiId, googleReviewUrl } = state.settings.paymentLinks;
    const upiLink = buildUpiLink(bal || tot, order.code);

    switch (tplKey) {
      case "confirm":
        return `Hi ${order.name}! 👋\nYour order with *${biz}* (${ev.title} • ${ev.date}) is *confirmed*! 🎉\n\nOrder ID: *${order.code}*\n${itemLines}\n\n${payLine}\n\n📍 Pickup: ${loc}\n(${CFG.business.pickupNote})\nThank you!`;
      case "advance":
        return `Hi ${order.name}! Thank you 🙏\nWe received your advance payment of *${fmtMoney(adv)}* via *${methodLabel}* for order *${order.code}*.\n\n${itemLines}\nBalance due at pickup: *${fmtMoney(bal)}*\n📍 Pickup: ${loc}`;
      case "ready":
        return `Hi ${order.name}! Great news 🍽️✨\nYour *${biz}* order *${order.code}* is *packed & ready for pickup*!\n\n${itemLines}\n${payLine}\n\n📍 Pickup at: ${loc}\nPacked fresh in food-grade containers.`;
      case "upi":
        return `Hi ${order.name},\nHere are the payment details for your *${biz}* order *${order.code}*:\n\nAmount to Pay: *${fmtMoney(bal || tot)}*${
          upiId ? `\nUPI ID: ${upiId}\n\nPay directly here:\n${upiLink}` : ""
        }\n\nOnce paid, kindly *reply with the payment screenshot* so we can confirm your order. Thank you! 🙏`;
      case "reminder":
        return `Hi ${order.name}! Friendly reminder 😊\nYour *${biz}* order *${order.code}* is waiting for pickup on *${ev.date}* at *${loc}*.\n${
          bal > 0 ? `Balance Due: *${fmtMoney(bal)}*\n` : ""
        }See you soon!`;
      case "thanks":
        return `Merry Christmas & Thank you ${order.name}! 🎄❤️\nThank you for ordering from *${biz}* (*${order.code}*).\n${
          bal === 0 && tot > 0 ? `Payment confirmed: *Paid via ${methodLabel}* ✅\n` : ""
        }Hope you and your family enjoyed the food!${
          googleReviewUrl ? `\n\nIf you loved it, please leave us a quick Google Review:\n${googleReviewUrl}` : ""
        }\n\nWarm wishes,\n*${biz}*`;
      case "custom":
      default:
        return `Hi ${order.name},\nRegarding your *${biz}* order *${order.code}*:\n\n`;
    }
  }

  function openWaModal(order, tplKey = "confirm") {
    state.waOrder = order;
    state.waTemplate = tplKey;
    const hasPhone = !!order.phone;
    $("wa-recipient-info").textContent = hasPhone
      ? `${order.code} • ${order.name} (${displayPhone(order.phone)})`
      : `${order.code} • ${order.name} — No phone saved (choose chat in WhatsApp)`;
    $("wa-helper-note").textContent = hasPhone
      ? "Tap Open WhatsApp for direct chat, or Choose Chat to send to another contact/group."
      : "No phone number saved — tapping Open WhatsApp lets you pick any chat or group!";
    $("btn-wa-send").textContent = hasPhone ? "Open WhatsApp" : "Choose Chat in WhatsApp";
    $("btn-wa-choose-chat").classList.toggle("hidden", !hasPhone);

    renderWaTemplates();
    $("wa-message-text").value = buildMessage(order, tplKey);
    openModal("wa-modal");
  }

  function renderWaTemplates() {
    $("wa-templates").innerHTML = WA_TEMPLATES.map(
      ([key, label]) =>
        `<button class="tpl-pill ${state.waTemplate === key ? "active" : ""}" type="button" data-tpl="${key}">${label}</button>`
    ).join("");
    $("wa-templates").querySelectorAll(".tpl-pill").forEach((btn) => {
      btn.onclick = () => {
        state.waTemplate = btn.dataset.tpl;
        if (state.waTemplate === "upi" && !state.settings.paymentLinks.upiId) {
          showToast("Tip: Add your UPI ID in Settings → Payment & Links so it saves for everyone!");
        }
        renderWaTemplates();
        $("wa-message-text").value = buildMessage(state.waOrder, state.waTemplate);
      };
    });
  }

  // ---------- Settings ----------
  function openSettingsModal(defaultTab = "tab-menu") {
    $("set-event-title").value = state.settings.event.title;
    $("set-event-date").value = state.settings.event.date;
    $("set-biz-location").value = state.settings.location;
    $("set-biz-phones").value = (state.settings.phones || []).join(", ");
    $("toggle-snow").checked = !!state.settings.snow;

    $("set-upi-id").value = state.settings.paymentLinks.upiId || "";
    $("set-upi-name").value = state.settings.paymentLinks.upiName || CFG.business.name;
    $("set-review-url").value = state.settings.paymentLinks.googleReviewUrl || "";
    updateUpiPreview();

    const cloud = DB.getCloudConfig();
    $("set-gs-url").value = cloud.gsUrl || "";
    $("set-gs-pin").value = cloud.gsPin || "";
    $("set-fb-json").value = cloud.firebase && cloud.firebase.projectId ? JSON.stringify(cloud.firebase, null, 2) : "";

    renderSettingsMenuList();
    renderAuditLog();
    switchTab(defaultTab);
    openModal("settings-modal");
  }

  function switchTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabId));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === tabId));
  }

  function renderSettingsMenuList() {
    $("settings-menu-list").innerHTML = state.settings.menu
      .map(
        (m, idx) => `
        <div class="settings-menu-row">
          <input type="text" value="${escapeHtml(m.name)}" placeholder="Item name" data-mi="name" data-idx="${idx}" />
          <input type="number" min="0" value="${Number(m.price) || 0}" placeholder="Price" data-mi="price" data-idx="${idx}" />
          <input type="text" value="${escapeHtml(m.unit || "KG")}" placeholder="Unit" data-mi="unit" data-idx="${idx}" />
          <button class="btn-ghost-sm" type="button" data-mi-toggle="${idx}">${m.active === false ? "Hidden" : "Active"}</button>
          <button class="icon-btn" type="button" data-mi-del="${idx}" title="Remove">✕</button>
        </div>`
      )
      .join("");

    $("settings-menu-list").querySelectorAll("[data-mi]").forEach((inp) => {
      inp.oninput = () => {
        const idx = Number(inp.dataset.idx);
        const f = inp.dataset.mi;
        state.settings.menu[idx][f] = f === "price" ? Number(inp.value) || 0 : inp.value;
      };
    });
    $("settings-menu-list").querySelectorAll("[data-mi-toggle]").forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.miToggle);
        state.settings.menu[idx].active = state.settings.menu[idx].active === false;
        renderSettingsMenuList();
      };
    });
    $("settings-menu-list").querySelectorAll("[data-mi-del]").forEach((btn) => {
      btn.onclick = () => {
        if (state.settings.menu.length <= 1) return showToast("Keep at least one menu item");
        state.settings.menu.splice(Number(btn.dataset.miDel), 1);
        renderSettingsMenuList();
      };
    });
  }

  function updateUpiPreview() {
    const id = $("set-upi-id").value.trim();
    const name = $("set-upi-name").value.trim() || CFG.business.name;
    if (!id) {
      $("upi-preview-link").textContent = "Set your UPI ID above to generate links";
      return;
    }
    const p = new URLSearchParams({ pa: id, pn: name, am: "500", cu: "INR", tn: "Order VV-001" });
    $("upi-preview-link").textContent = `upi://pay?${p.toString()}`;
  }

  function renderAuditLog() {
    const list = $("audit-log-list");
    if (!state.auditLog.length) {
      list.innerHTML = `<p class="muted-sm">No activity logged yet.</p>`;
      return;
    }
    list.innerHTML = state.auditLog
      .map(
        (a) => `
        <div class="audit-row">
          <div>${escapeHtml(a.message)}</div>
          <div class="audit-time">${new Date(a.time).toLocaleString("en-IN")}</div>
        </div>`
      )
      .join("");
  }

  // ---------- Backup & Export ----------
  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportCsv() {
    const header = ["Order ID", "Name", "Phone", "Items", "Total", "Advance", "Balance", "Payment Method", "Status", "Notes", "Created At"];
    const rows = state.orders.map((o) => [
      o.code,
      o.name,
      o.phone ? displayPhone(o.phone) : "",
      (o.items || []).map((i) => `${fmtQty(i.qty)} ${i.unit || ""} ${i.name}`).join(" | "),
      orderTotal(o),
      o.advance || 0,
      orderBalance(o),
      o.paymentMethod || "unpaid",
      o.status,
      o.notes || "",
      o.createdAt || "",
    ]);
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
    downloadFile(`vv-catering-orders-${state.settings.event.date}.csv`, csv, "text/csv;charset=utf-8");
    showToast("CSV backup downloaded!");
  }

  function exportJson() {
    const payload = {
      exportedAt: new Date().toISOString(),
      settings: state.settings,
      orders: state.orders,
      auditLog: state.auditLog,
    };
    downloadFile(`vv-catering-backup-${state.settings.event.date}.json`, JSON.stringify(payload, null, 2), "application/json");
    showToast("JSON backup downloaded!");
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    $("btn-toggle-prep").onclick = () => {
      state.prepCollapsed = !state.prepCollapsed;
      renderPrepSummary();
    };
    $("search-input").oninput = (e) => {
      state.search = e.target.value;
      renderOrdersList();
    };
    $("sort-select").onchange = (e) => {
      state.sort = e.target.value;
      renderOrdersList();
    };

    $("fab-new-order").onclick = () => openOrderModal(null);
    $("btn-empty-new").onclick = () => openOrderModal(null);
    $("btn-refresh").onclick = () => triggerRefresh(true);
    $("btn-open-settings").onclick = () => openSettingsModal("tab-menu");
    $("sync-badge").onclick = () => openSettingsModal("tab-cloud");

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.onclick = () => closeModal(btn.dataset.close);
    });
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => {
        if (e.target === bd) bd.classList.add("hidden");
      });
    });

    // Order form
    $("btn-parse-paste").onclick = parseQuickPaste;
    $("order-phone").oninput = checkDuplicatePhone;
    $("order-advance").oninput = updateFormTotals;
    $("btn-add-custom-item").onclick = () => {
      state.formCustomItems.push({ name: "", qty: 1, unit: "pack", price: 0 });
      renderCustomItemsBuilder();
    };
    $("order-form").onsubmit = (e) => {
      e.preventDefault();
      saveOrderFromForm(false);
    };
    $("btn-save-and-wa").onclick = () => saveOrderFromForm(true);
    $("btn-delete-order").onclick = () => {
      const order = state.orders.find((o) => o.id === state.editingOrderId);
      if (!order) return;
      if (!confirm(`Delete ${order.code} (${order.name})? Tip: You can set Status to "Cancelled" instead to keep a record.`)) return;
      state.orders = state.orders.filter((o) => o.id !== order.id);
      const audit = addAudit(`Deleted ${order.code} (${order.name})`);
      DB.saveJson(DB.KEYS.orders, state.orders);
      DB.deleteOrder(order.id, audit);
      closeModal("order-modal");
      renderAll();
      showToast(`${order.code} deleted`);
    };

    // Pay modal
    $("btn-pay-cash").onclick = () => markPaidVia("cash");
    $("btn-pay-upi").onclick = () => markPaidVia("upi");

    // WhatsApp composer
    $("btn-wa-copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText($("wa-message-text").value);
        showToast("Message copied!");
      } catch {
        $("wa-message-text").select();
        document.execCommand("copy");
        showToast("Message copied!");
      }
    };
    $("btn-wa-send").onclick = () => {
      const text = encodeURIComponent($("wa-message-text").value);
      const phone = state.waOrder && state.waOrder.phone ? state.waOrder.phone : "";
      window.open(phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`, "_blank", "noopener");
    };
    $("btn-wa-choose-chat").onclick = () => {
      const text = encodeURIComponent($("wa-message-text").value);
      window.open(`https://wa.me/?text=${text}`, "_blank", "noopener");
    };

    // Settings tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });
    $("btn-add-menu-item").onclick = () => {
      state.settings.menu.push({
        id: "item-" + Date.now(),
        name: "New Item",
        price: 100,
        unit: "KG",
        active: true,
        keywords: [],
      });
      renderSettingsMenuList();
    };
    $("btn-save-menu").onclick = () => {
      state.settings.event.title = $("set-event-title").value.trim() || CFG.defaultEvent.title;
      state.settings.event.date = $("set-event-date").value.trim() || CFG.defaultEvent.date;
      state.settings.location = $("set-biz-location").value.trim() || CFG.business.location;
      state.settings.phones = $("set-biz-phones").value.split(",").map((s) => s.trim()).filter(Boolean);
      state.settings.snow = $("toggle-snow").checked;
      saveSettings();
      renderAll();
      showToast("Event & menu saved!");
    };
    $("toggle-snow").onchange = (e) => {
      state.settings.snow = e.target.checked;
      saveSettings();
    };
    $("btn-lock-app").onclick = () => {
      localStorage.removeItem("vv_unlocked_v1");
      sessionStorage.removeItem("vv_unlocked_v1");
      closeModal("settings-modal");
      $("app").classList.add("hidden");
      $("lock-screen").classList.remove("hidden");
    };

    // Payment & review links
    $("set-upi-id").oninput = updateUpiPreview;
    $("set-upi-name").oninput = updateUpiPreview;
    $("btn-save-payment-links").onclick = () => {
      state.settings.paymentLinks = {
        upiId: $("set-upi-id").value.trim(),
        upiName: $("set-upi-name").value.trim() || CFG.business.name,
        googleReviewUrl: $("set-review-url").value.trim(),
      };
      saveSettings();
      showToast("Payment & Google Review links saved!");
    };

    // Cloud & backups
    $("btn-save-cloud").onclick = async () => {
      let fbCfg = {};
      const rawFb = $("set-fb-json").value.trim();
      if (rawFb) {
        try {
          fbCfg = JSON.parse(rawFb);
        } catch {
          return showToast("Invalid Firebase JSON config");
        }
      }
      DB.saveCloudConfig({
        firebase: fbCfg,
        gsUrl: $("set-gs-url").value.trim(),
        gsPin: $("set-gs-pin").value.trim(),
      });
      await DB.connect({
        onOrders: (list) => {
          state.orders = list;
          renderAll();
        },
        onStatus: updateSyncBadge,
      });
      showToast("Cloud settings saved!");
    };
    $("btn-sync-sheet").onclick = async () => {
      if (!state.orders.length) return showToast("No local orders to sync");
      showToast(`Syncing ${state.orders.length} orders to Sheet & Firebase...`);
      const res = await DB.syncAllToSheet(state.orders, state.auditLog);
      showToast(
        res && res.ok
          ? `Synced ${state.orders.length} orders to Sheet & Firebase!`
          : res && res.skipped
          ? "Add your Google Apps Script URL first"
          : "Sheet sync failed — check URL & PIN"
      );
    };
    $("btn-pull-sheet").onclick = async () => {
      const res = await DB.pullFromSheet();
      if (res && res.ok && Array.isArray(res.orders)) {
        state.orders = res.orders;
        renderAll();
        showToast(`Pulled ${res.orders.length} orders from Sheet!`);
      } else {
        showToast(res && res.skipped ? "Add your Google Apps Script URL first" : "Could not pull from Sheet");
      }
    };
    $("btn-export-csv").onclick = exportCsv;
    $("btn-export-json").onclick = exportJson;
    $("input-import-json").onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (Array.isArray(data.orders)) {
          const stamped = data.orders.map((o) => ({
            ...o,
            id: o.id || "ord_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
            updatedAt: new Date().toISOString(),
          }));
          state.orders = DB.mergeOrders(state.orders, stamped);
          DB.saveJson(DB.KEYS.orders, state.orders);
        }
        if (data.settings) {
          state.settings = { ...defaultSettings(), ...data.settings };
          saveSettings();
        }
        if (Array.isArray(data.auditLog)) {
          state.auditLog = data.auditLog;
          DB.saveJson(DB.KEYS.audit, state.auditLog);
        }
        renderAll();
        showToast("Backup restored — syncing to cloud...");
        const syncRes = await DB.syncAllToSheet(state.orders, state.auditLog);
        showToast(
          syncRes && syncRes.ok
            ? `Restored & synced ${state.orders.length} orders to Sheet & Firebase!`
            : `Restored ${state.orders.length} orders locally (tap Sync All to Sheet if online)`
        );
      } catch {
        showToast("Invalid backup JSON file");
      }
      e.target.value = "";
    };
    $("btn-load-demo").onclick = () => {
      const now = new Date().toISOString();
      const samples = [
        {
          id: "demo_1",
          code: "#VV-001",
          name: "Arun Kumar",
          phone: "919876543210",
          items: [
            { menuId: "chicken-dum-biriyani", name: "Chicken Dum Biriyani", qty: 2, unit: "KG", price: 280 },
            { menuId: "beef-fry", name: "Beef Fry", qty: 0.5, unit: "KG", price: 750 },
          ],
          advance: 500,
          paymentMethod: "upi",
          status: "ready",
          notes: "Less spicy please",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "demo_2",
          code: "#VV-002",
          name: "Meera Nair",
          phone: "",
          items: [{ menuId: "chicken-fry", name: "Chicken Fry", qty: 1.5, unit: "KG", price: 600 }],
          advance: 900,
          paymentMethod: "cash",
          status: "pending",
          notes: "No phone — message in family group",
          createdAt: now,
          updatedAt: now,
        },
      ];
      state.orders = [...samples, ...state.orders.filter((o) => !String(o.id).startsWith("demo_"))];
      DB.saveJson(DB.KEYS.orders, state.orders);
      renderAll();
      showToast("2 demo orders loaded!");
    };
    $("btn-clear-all").onclick = () => {
      if (!confirm("Clear ALL local orders on this phone? (Download a backup first!)")) return;
      state.orders = [];
      DB.saveJson(DB.KEYS.orders, []);
      renderAll();
      showToast("Local orders cleared");
    };
  }

  // ---------- Boot ----------
  function init() {
    loadLocalData();
    initSnow();
    applyHeaderAndSnow();
    setupPinAuth();
    bindEvents();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("sw.js")
        .then((reg) => {
          reg.update().catch(() => {});
          document.addEventListener("visibilitychange", () => {
            if (!document.hidden && navigator.onLine) reg.update().catch(() => {});
          });
        })
        .catch(() => {});
    }

    // Native Install App button (Chrome/Edge/Android) + iOS/manual guide
    let deferredInstallPrompt = null;
    const installBtn = $("btn-install-app");
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true;
    if (isStandalone && installBtn) installBtn.classList.add("hidden");

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (installBtn) installBtn.classList.remove("hidden");
    });
    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      if (installBtn) installBtn.classList.add("hidden");
      showToast("VV Orders installed as an app!");
    });
    if (installBtn) {
      installBtn.onclick = async () => {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          await deferredInstallPrompt.userChoice;
          deferredInstallPrompt = null;
        } else {
          const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
          showToast(
            isIOS
              ? "On iPhone: tap Share (⬆️) → Add to Home Screen"
              : "Tap browser menu (⋮) → Install app / Add to Home screen",
            null,
            null,
            6000
          );
        }
      };
    }

    // Always pull latest orders when switching back to the app or regaining internet
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && isUnlocked()) triggerRefresh(false);
    });
    window.addEventListener("online", () => {
      showToast("Back online — syncing latest orders...");
      if (isUnlocked()) triggerRefresh(false);
    });
    window.addEventListener("offline", () => {
      updateSyncBadge(DB.getStatus());
      showToast("Offline — saved orders still work");
    });
    setInterval(() => {
      if (!document.hidden && navigator.onLine && isUnlocked()) triggerRefresh(false);
    }, 25000);

    if (isUnlocked()) {
      const cloud = DB.getCloudConfig();
      if (cloud.gsUrl && !cloud.gsPin) {
        // Pre-unlocked before Sheets was connected — prompt once for PIN so Sheet sync auto-configures.
        localStorage.removeItem("vv_unlocked_v1");
        sessionStorage.removeItem("vv_unlocked_v1");
      } else {
        showApp();
      }
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();

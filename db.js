/**
 * VV Catering — Dual Cloud Storage Adapter
 * Layer 1: Firebase Firestore (real-time sync + offline persistence)
 * Layer 2: Google Sheets via Apps Script (automatic safety backup mirror)
 * Layer 3: Local offline cache (instant startup, zero data loss on weak signal)
 */
(function () {
  const KEYS = {
    orders: "vv_orders_v1",
    settings: "vv_settings_v1",
    audit: "vv_audit_v1",
    cloud: "vv_cloud_v1",
    deleted: "vv_deleted_ids_v1",
  };

  let fbApp = null;
  let fbDb = null;
  let fbUnsub = null;
  let fbSettingsUnsub = null;
  let fbLoaded = false;
  let onRemoteOrders = null;
  let onRemoteSettings = null;
  let onStatusChange = null;
  let syncStatus = { firebase: "off", sheets: "off", message: "Offline" };

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      console.warn("Storage write failed:", e);
    }
  }

  function getCloudConfig() {
    const saved = loadJson(KEYS.cloud, {});
    const cfg = window.VV_CONFIG || {};
    return {
      firebase: saved.firebase && saved.firebase.projectId ? saved.firebase : cfg.firebase || {},
      gsUrl: saved.gsUrl || (cfg.googleSheets && cfg.googleSheets.webAppUrl) || "",
      gsPin: saved.gsPin || "",
    };
  }

  function saveCloudConfig(next) {
    saveJson(KEYS.cloud, next);
  }

  function emitStatus(patch) {
    syncStatus = { ...syncStatus, ...patch };
    if (!navigator.onLine) {
      syncStatus.message = "Offline (Saved)";
    } else if (syncStatus.firebase === "live" && syncStatus.sheets === "live") {
      syncStatus.message = "Live + Sheet";
    } else if (syncStatus.firebase === "live") {
      syncStatus.message = "Firebase Live";
    } else if (syncStatus.sheets === "live") {
      syncStatus.message = "Sheet Synced";
    } else if (syncStatus.firebase === "error" || syncStatus.sheets === "error") {
      syncStatus.message = "Sync Issue";
    } else {
      syncStatus.message = "Local Only";
    }
    if (typeof onStatusChange === "function") onStatusChange(syncStatus);
  }

  function getDeletedMap() {
    return loadJson(KEYS.deleted, {});
  }

  function markDeletedLocal(id) {
    const map = getDeletedMap();
    map[id] = new Date().toISOString();
    saveJson(KEYS.deleted, map);
  }

  function unmarkDeletedLocal(id) {
    const map = getDeletedMap();
    if (map[id]) {
      delete map[id];
      saveJson(KEYS.deleted, map);
    }
  }

  function mergeOrders(localList, remoteList, deletedMap) {
    const del = deletedMap || getDeletedMap();
    const map = new Map();
    for (const o of localList || []) {
      if (o && o.id) map.set(o.id, o);
    }
    for (const r of remoteList || []) {
      if (!r || !r.id) continue;
      const delTs = del[r.id] ? Date.parse(del[r.id]) || 0 : 0;
      const remTs = Date.parse(r.updatedAt || r.createdAt || 0) || 0;
      // Ignore remote copy if this order was explicitly deleted more recently
      if (delTs && remTs <= delTs) continue;
      if (delTs && remTs > delTs) unmarkDeletedLocal(r.id);

      const prev = map.get(r.id);
      if (!prev) {
        map.set(r.id, r);
      } else {
        const prevTs = Date.parse(prev.updatedAt || prev.createdAt || 0) || 0;
        if (remTs >= prevTs) map.set(r.id, r);
      }
    }
    // Remove anything currently tombstoned unless a newer update exists
    for (const [id, o] of Array.from(map.entries())) {
      if (del[id]) {
        const delTs = Date.parse(del[id]) || 0;
        const ts = Date.parse(o.updatedAt || o.createdAt || 0) || 0;
        if (ts <= delTs) map.delete(id);
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
    );
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function initFirebase(fbCfg) {
    if (!fbCfg || !fbCfg.apiKey || !fbCfg.projectId) {
      emitStatus({ firebase: "off" });
      return false;
    }
    try {
      if (!fbLoaded) {
        await loadScript("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
        await loadScript("https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js");
        await loadScript("https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-compat.js");
        fbLoaded = true;
      }
      if (fbUnsub) {
        fbUnsub();
        fbUnsub = null;
      }
      if (fbSettingsUnsub) {
        fbSettingsUnsub();
        fbSettingsUnsub = null;
      }
      if (fbApp && fbApp.options && fbApp.options.projectId !== fbCfg.projectId) {
        await fbApp.delete();
        fbApp = null;
      }
      if (!fbApp) {
        fbApp = window.firebase.initializeApp(fbCfg, "vv-catering-app");
      }
      // Attempt anonymous sign-in when enabled so firestore.rules (request.auth != null) works cleanly.
      try {
        const auth = fbApp.auth();
        if (!auth.currentUser) {
          await auth.signInAnonymously();
        }
      } catch (authErr) {
        console.warn("Firebase anonymous auth skipped/disabled:", authErr && authErr.code);
      }
      fbDb = fbApp.firestore();
      try {
        await fbDb.enablePersistence({ synchronizeTabs: true });
      } catch {
        // Ignore persistence warning if already enabled or multiple tabs open
      }

      fbUnsub = fbDb
        .collection("orders")
        .orderBy("createdAt", "desc")
        .onSnapshot(
          (snap) => {
            const list = [];
            snap.forEach((doc) => list.push({ ...doc.data(), id: doc.id }));
            // Merge safely so an empty/stale Firestore snapshot never wipes out local or restored JSON orders
            const local = loadJson(KEYS.orders, []);
            const merged = list.length ? mergeOrders(local, list) : local;
            saveJson(KEYS.orders, merged);
            emitStatus({ firebase: "live" });
            if (typeof onRemoteOrders === "function") onRemoteOrders(merged);
          },
          (err) => {
            console.warn("Firestore snapshot error:", err);
            emitStatus({ firebase: "error" });
          }
        );

      emitStatus({ firebase: "live" });
      return true;
    } catch (err) {
      console.warn("Firebase init error:", err);
      emitStatus({ firebase: "error" });
      return false;
    }
  }

  async function sheetRequest(payload) {
    const { gsUrl, gsPin } = getCloudConfig();
    if (!gsUrl) return { ok: false, skipped: true };
    try {
      const res = await fetch(gsUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ ...payload, pin: gsPin || "" }),
      });
      const data = await res.json();
      if (data && data.ok) {
        emitStatus({ sheets: "live" });
        return data;
      }
      emitStatus({ sheets: "error" });
      return data || { ok: false };
    } catch (err) {
      console.warn("Google Sheets sync error:", err);
      emitStatus({ sheets: "error" });
      return { ok: false, error: err.message };
    }
  }

  window.VV_DB = {
    KEYS,
    loadJson,
    saveJson,
    getCloudConfig,
    saveCloudConfig,
    getStatus: () => syncStatus,

    async connect(callbacks = {}) {
      onRemoteOrders = callbacks.onOrders || onRemoteOrders;
      onRemoteSettings = callbacks.onSettings || onRemoteSettings;
      onStatusChange = callbacks.onStatus || onStatusChange;
      const { firebase, gsUrl } = getCloudConfig();
      await initFirebase(firebase);
      emitStatus({ sheets: gsUrl ? "live" : "off" });
    },

    async saveSettings(settings) {
      saveJson(KEYS.settings, settings);
      if (fbDb) {
        try {
          await fbDb.collection("config").doc("app").set(settings, { merge: true });
        } catch (err) {
          console.warn("Firestore settings save error:", err && err.message);
        }
      }
      return sheetRequest({ action: "saveSettings", settings });
    },

    async upsertOrder(order, auditEntry) {
      unmarkDeletedLocal(order.id);
      if (fbDb) {
        try {
          await fbDb.collection("orders").doc(order.id).set(order, { merge: true });
        } catch (err) {
          console.warn("Firestore upsert error:", err);
          emitStatus({ firebase: "error" });
        }
      }
      // Mirror to Google Sheets asynchronously
      return sheetRequest({ action: "upsert", order, audit: auditEntry || null });
    },

    async deleteOrder(orderId, auditEntry) {
      markDeletedLocal(orderId);
      if (fbDb) {
        try {
          await fbDb.collection("orders").doc(orderId).delete();
        } catch (err) {
          console.warn("Firestore delete error:", err);
          emitStatus({ firebase: "error" });
        }
      }
      return sheetRequest({ action: "delete", orderId, audit: auditEntry || null });
    },

    mergeOrders,

    async syncAllToSheet(orders, auditLog) {
      // Also push every local order to Firestore so Firebase + Google Sheets stay 100% synced
      if (fbDb && Array.isArray(orders) && orders.length) {
        for (const o of orders) {
          if (!o || !o.id) continue;
          try {
            await fbDb.collection("orders").doc(o.id).set(o, { merge: true });
          } catch (err) {
            console.warn("Firestore bulk sync error:", err && err.message);
          }
        }
      }
      return sheetRequest({ action: "syncAll", orders, auditLog });
    },

    async refreshNow() {
      if (!navigator.onLine) {
        emitStatus({});
        return { ok: false, offline: true, orders: loadJson(KEYS.orders, []) };
      }
      const local = loadJson(KEYS.orders, []);
      let merged = local;
      let refreshed = false;

      // 1. Force server read from Firestore if available
      if (fbDb) {
        try {
          const snap = await fbDb.collection("orders").orderBy("createdAt", "desc").get({ source: "server" });
          const fbOrders = [];
          snap.forEach((doc) => fbOrders.push({ ...doc.data(), id: doc.id }));
          merged = mergeOrders(merged, fbOrders);
          const cfgDoc = await fbDb.collection("config").doc("app").get({ source: "server" });
          if (cfgDoc && cfgDoc.exists) {
            const remoteCfg = cfgDoc.data();
            const localCfg = loadJson(KEYS.settings, null);
            const localTs = localCfg ? Date.parse(localCfg.updatedAt || 0) || 0 : 0;
            const remTs = Date.parse(remoteCfg.updatedAt || 0) || 0;
            if (!localCfg || remTs >= localTs) {
              saveJson(KEYS.settings, remoteCfg);
              if (typeof onRemoteSettings === "function") onRemoteSettings(remoteCfg);
            }
          }
          emitStatus({ firebase: "live" });
          refreshed = true;
        } catch (err) {
          console.warn("Firestore server refresh skipped:", err && err.message);
        }
      } else {
        const { firebase } = getCloudConfig();
        if (firebase && firebase.projectId) {
          await initFirebase(firebase);
        }
      }

      // 2. Also pull from Google Sheets mirror so nothing is missed if Firestore fails
      const { gsUrl, gsPin } = getCloudConfig();
      if (gsUrl && gsPin) {
        const sheetRes = await sheetRequest({ action: "list" });
        if (sheetRes && sheetRes.ok && Array.isArray(sheetRes.orders)) {
          merged = mergeOrders(merged, sheetRes.orders);
          refreshed = true;
        }
        if (sheetRes && sheetRes.settings) {
          const localCfg = loadJson(KEYS.settings, null);
          const localTs = localCfg ? Date.parse(localCfg.updatedAt || 0) || 0 : 0;
          const remTs = Date.parse(sheetRes.settings.updatedAt || 0) || 0;
          if (!localCfg || remTs >= localTs) {
            saveJson(KEYS.settings, sheetRes.settings);
            if (typeof onRemoteSettings === "function") onRemoteSettings(sheetRes.settings);
          }
        }
      } else if (gsUrl && !gsPin) {
        emitStatus({ sheets: "error" });
        return { ok: refreshed, orders: merged, needsPinForSheets: true };
      }

      if (refreshed) {
        saveJson(KEYS.orders, merged);
        if (typeof onRemoteOrders === "function") onRemoteOrders(merged);
      }
      return { ok: refreshed, orders: merged };
    },

    async pullFromSheet() {
      if (!navigator.onLine) return { ok: false, offline: true };
      const res = await sheetRequest({ action: "list" });
      if (res && res.ok && Array.isArray(res.orders)) {
        const merged = mergeOrders(loadJson(KEYS.orders, []), res.orders);
        saveJson(KEYS.orders, merged);
        if (fbDb) {
          for (const o of merged) {
            try {
              await fbDb.collection("orders").doc(o.id).set(o, { merge: true });
            } catch {
              // continue
            }
          }
        }
        res.orders = merged;
      }
      return res;
    },
  };
})();

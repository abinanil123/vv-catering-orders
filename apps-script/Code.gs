/**
 * VV Catering — Google Sheets Backup & Sync Backend (Google Apps Script)
 *
 * Setup (2 minutes):
 * 1. Open a new Google Sheet → Extensions → Apps Script
 * 2. Paste this entire file into Code.gs and Save
 * 3. Go to Project Settings (gear icon) → Script Properties → Add Property:
 *      Property: TEAM_PIN
 *      Value:    (your team PIN)
 * 4. Click Deploy → New deployment → Web app
 *      Execute as: Me
 *      Who has access: Anyone
 * 5. Copy the Web App URL and paste it in the VV Catering app:
 *      Settings → Cloud & Backup → Google Apps Script Web App URL
 */

const ORDERS_SHEET = "Orders";
const AUDIT_SHEET = "AuditLog";
const SETTINGS_SHEET = "Settings";
const HEADERS = [
  "id",
  "code",
  "name",
  "phone",
  "itemsJson",
  "itemsSummary",
  "total",
  "advance",
  "balance",
  "paymentMethod",
  "status",
  "notes",
  "createdAt",
  "updatedAt",
];

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function getOrCreateSheet(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
    sh.getRange(1, 1, 1, headers.length).setFontWeight("bold");
  }
  return sh;
}

function isAuthorized(pin) {
  const expected = PropertiesService.getScriptProperties().getProperty("TEAM_PIN");
  if (!expected) return false;
  return String(pin || "") === String(expected);
}

function orderToRow(o) {
  const items = Array.isArray(o.items) ? o.items : [];
  const total = items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0);
  const advance = Number(o.advance) || 0;
  const balance = Math.max(0, total - advance);
  const summary = items.map((i) => `${i.qty} ${i.unit || ""} ${i.name}`).join(" | ");
  return [
    o.id || "",
    o.code || "",
    o.name || "",
    o.phone || "",
    JSON.stringify(items),
    summary,
    total,
    advance,
    balance,
    o.paymentMethod || "unpaid",
    o.status || "pending",
    o.notes || "",
    o.createdAt || "",
    o.updatedAt || "",
  ];
}

function rowToOrder(row) {
  let items = [];
  try {
    items = JSON.parse(row[4] || "[]");
  } catch (e) {
    items = [];
  }
  return {
    id: String(row[0] || ""),
    code: String(row[1] || ""),
    name: String(row[2] || ""),
    phone: String(row[3] || ""),
    items: items,
    advance: Number(row[7]) || 0,
    paymentMethod: String(row[9] || "unpaid"),
    status: String(row[10] || "pending"),
    notes: String(row[11] || ""),
    createdAt: String(row[12] || ""),
    updatedAt: String(row[13] || ""),
  };
}

function upsertRow(sh, order) {
  const data = sh.getDataRange().getValues();
  const rowVals = orderToRow(order);
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]) === String(order.id)) {
      sh.getRange(i + 1, 1, 1, HEADERS.length).setValues([rowVals]);
      return;
    }
  }
  sh.appendRow(rowVals);
}

function deleteRowById(sh, orderId) {
  const data = sh.getDataRange().getValues();
  for (let i = data.length - 1; i >= 1; i--) {
    if (String(data[i][0]) === String(orderId)) {
      sh.deleteRow(i + 1);
      return;
    }
  }
}

function appendAudit(entry) {
  if (!entry) return;
  const sh = getOrCreateSheet(AUDIT_SHEET, ["id", "time", "message"]);
  sh.appendRow([entry.id || "", entry.time || "", entry.message || ""]);
}

function doPost(e) {
  try {
    const body = JSON.parse((e.postData && e.postData.contents) || "{}");
    if (!isAuthorized(body.pin)) {
      return jsonOut({ ok: false, error: "Unauthorized" });
    }

    const sh = getOrCreateSheet(ORDERS_SHEET, HEADERS);
    const action = body.action;

    if (action === "upsert" && body.order) {
      upsertRow(sh, body.order);
      appendAudit(body.audit);
      return jsonOut({ ok: true });
    }

    if (action === "delete" && body.orderId) {
      deleteRowById(sh, body.orderId);
      appendAudit(body.audit);
      return jsonOut({ ok: true });
    }

    if (action === "syncAll" && Array.isArray(body.orders)) {
      // SAFE MERGE: Upsert every incoming order by ID instead of clearing the sheet,
      // so a phone with partial/stale data can NEVER wipe out existing orders.
      const existingData = sh.getDataRange().getValues();
      const rowIndexById = {};
      for (let i = 1; i < existingData.length; i++) {
        const id = String(existingData[i][0] || "");
        if (id) rowIndexById[id] = i + 1;
      }
      let added = 0;
      let updated = 0;
      for (let j = 0; j < body.orders.length; j++) {
        const incoming = body.orders[j];
        if (!incoming || !incoming.id) continue;
        const id = String(incoming.id);
        const rowVals = orderToRow(incoming);
        const existingRowNum = rowIndexById[id];
        if (existingRowNum) {
          const prevUpdated = String(existingData[existingRowNum - 1][13] || existingData[existingRowNum - 1][12] || "");
          const nextUpdated = String(incoming.updatedAt || incoming.createdAt || "");
          if (!prevUpdated || nextUpdated >= prevUpdated) {
            sh.getRange(existingRowNum, 1, 1, HEADERS.length).setValues([rowVals]);
            updated++;
          }
        } else {
          sh.appendRow(rowVals);
          added++;
        }
      }
      return jsonOut({ ok: true, count: body.orders.length, added: added, updated: updated });
    }

    if (action === "saveSettings" && body.settings) {
      const ssh = getOrCreateSheet(SETTINGS_SHEET, ["key", "valueJson", "updatedAt"]);
      ssh.clearContents();
      ssh.appendRow(["key", "valueJson", "updatedAt"]);
      ssh.getRange(1, 1, 1, 3).setFontWeight("bold");
      ssh.appendRow(["app_settings", JSON.stringify(body.settings), body.settings.updatedAt || new Date().toISOString()]);
      return jsonOut({ ok: true });
    }

    if (action === "list") {
      const data = sh.getDataRange().getValues();
      const orders = [];
      for (let i = 1; i < data.length; i++) {
        if (data[i][0]) orders.push(rowToOrder(data[i]));
      }
      let settings = null;
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const ssh = ss.getSheetByName(SETTINGS_SHEET);
      if (ssh) {
        const sData = ssh.getDataRange().getValues();
        if (sData.length >= 2 && sData[1][1]) {
          try { settings = JSON.parse(sData[1][1]); } catch (e) {}
        }
      }
      return jsonOut({ ok: true, orders: orders, settings: settings });
    }

    return jsonOut({ ok: false, error: "Unknown action" });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doGet() {
  return jsonOut({ ok: true, service: "VV Catering Orders API" });
}

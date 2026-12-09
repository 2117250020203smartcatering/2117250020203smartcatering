// Smart Catering Web Companion with Web Serial API (Direct USB ESP32 + Buzzer)
const STORAGE_KEY = "catering_web_state_v1";

const defaultState = {
  menuCatalog: [
    { id: 1, name: "Paneer Tikka Platter", category: "Starter", price: 180 },
    { id: 2, name: "Veg Dum Biryani", category: "Main Course", price: 240 },
    { id: 3, name: "Chicken Hyderabadi Biryani", category: "Main Course", price: 310 },
    { id: 4, name: "Butter Naan & Dal Makhani", category: "Main Course", price: 190 },
    { id: 5, name: "Gulab Jamun (2 pcs)", category: "Dessert", price: 90 },
    { id: 6, name: "Fresh Mango Lassi", category: "Beverage", price: 75 }
  ],
  events: [
    { id: 1, name: "Annual Tech Gala Dinner", client: "Apex Solutions", venue: "Grand Orchid Hall", status: "ACTIVE" },
    { id: 2, name: "Rohan & Meera Reception", client: "Rohan Kapoor", venue: "Lakeview Lawn", status: "PLANNED" }
  ],
  staff: [
    { id: 1, name: "Kesav", role: "Manager", rate: 450, uid: "D05AB9E3", assignedEventId: 1 },
    { id: 2, name: "Mahadevan", role: "Supervisor", rate: 380, uid: "E143F366", assignedEventId: 1 }
  ],
  cart: [
    { id: 1, name: "Paneer Tikka Platter", price: 180, qty: 100 },
    { id: 2, name: "Veg Dum Biryani", price: 240, qty: 80 }
  ],
  attendance: [],
  scans: [],
  invoices: []
};

let state = loadSavedState();
let lastScannedUid = "";
let serialPort = null;
let serialWriter = null;
let serialReader = null;

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return structuredClone(defaultState);
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (_) {}
}

// ==================== CUSTOM SINGLY LINKED LIST ====================
class MenuNode {
  constructor(entry) {
    this.entry = entry;
    this.next = null;
  }
}

class MenuOrderLinkedList {
  constructor(entries = []) {
    this.head = null;
    this.tail = null;
    entries.forEach(e => this.append(e));
  }
  append(entry) {
    const node = new MenuNode(entry);
    if (!this.head) this.head = this.tail = node;
    else { this.tail.next = node; this.tail = node; }
  }
  subtotal() {
    let sum = 0, curr = this.head;
    while (curr) { sum += curr.entry.price * curr.entry.qty; curr = curr.next; }
    return sum;
  }
  chainString() {
    if (!this.head) return "HEAD → NULL";
    const parts = ["HEAD"];
    let curr = this.head;
    while (curr) { parts.push(`[${curr.entry.name} ×${curr.entry.qty}]`); curr = curr.next; }
    parts.push("NULL");
    return parts.join(" → ");
  }
}

// ==================== WEB AUDIO FALLBACK + WEB SERIAL USB ====================
function beepSpeaker(freq, ms, delayMs = 0) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    const t = ctx.currentTime + delayMs / 1000;
    osc.start(t);
    osc.stop(t + ms / 1000);
  } catch (_) {}
}

async function sendEspCommand(cmd) {
  if (!serialWriter) return;
  try {
    const encoder = new TextEncoder();
    await serialWriter.write(encoder.encode(cmd + "\n"));
  } catch (_) {}
}

async function connectEsp32Usb() {
  if (!("serial" in navigator)) {
    setBanner("Web Serial API requires Google Chrome or Microsoft Edge on desktop.", false);
    return;
  }
  try {
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 115200 });
    serialWriter = serialPort.writable.getWriter();

    const pill = document.getElementById("usbStatusPill");
    pill.textContent = "● ESP32 USB: Connected";
    pill.className = "pill pill-ok";
    document.getElementById("connectUsbBtn").textContent = "Disconnect USB";
    setBanner("ESP32 connected directly to website via USB Serial @ 115200 baud! Tap any RFID card.", true);

    const decoder = new TextDecoderStream();
    serialPort.readable.pipeTo(decoder.writable);
    serialReader = decoder.readable.getReader();

    let buffer = "";
    while (true) {
      const { value, done } = await serialReader.read();
      if (done) break;
      if (!value) continue;
      buffer += value;
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line.startsWith("UID:")) {
          processUid(line.slice(4).trim());
        }
      }
    }
  } catch (err) {
    setBanner("USB connection closed or cancelled: " + err.message, false);
    disconnectEsp32Usb();
  }
}

async function disconnectEsp32Usb() {
  try { if (serialReader) await serialReader.cancel(); } catch (_) {}
  try { if (serialWriter) serialWriter.releaseLock(); } catch (_) {}
  try { if (serialPort) await serialPort.close(); } catch (_) {}
  serialPort = serialWriter = serialReader = null;
  const pill = document.getElementById("usbStatusPill");
  pill.textContent = "● ESP32 USB: Offline";
  pill.className = "pill pill-err";
  document.getElementById("connectUsbBtn").textContent = "Connect ESP32 (USB)";
}

// ==================== RFID PROCESSING (MATCHES JAVA LOGIC) ====================
function processUid(rawUid) {
  const uid = (rawUid || "").trim().toUpperCase();
  if (!uid) return;
  lastScannedUid = uid;
  document.getElementById("lastUidPill").textContent = "Last UID: " + uid;

  const staff = state.staff.find(s => (s.uid || "").toUpperCase() === uid);
  const timeStr = new Date().toLocaleTimeString();

  if (staff) {
    const ev = state.events.find(e => e.id === staff.assignedEventId && e.status === "ACTIVE");
    if (!ev) {
      const msg = `${staff.name} is NOT assigned to any ACTIVE event.`;
      sendEspCommand("ERR");
      beepSpeaker(420, 110, 0); beepSpeaker(420, 110, 150); beepSpeaker(420, 110, 300);
      logScan(timeStr, uid, "STAFF", msg, "ERR");
      setBanner("[DENIED · 3 Beeps] " + msg, false);
      renderAll();
      return;
    }

    const openShift = state.attendance.find(a => a.staffId === staff.id && a.eventId === ev.id && a.status === "ON SHIFT");
    if (openShift) {
      openShift.status = "CHECKED OUT";
      openShift.checkOut = timeStr;
      openShift.hours = 1.0;
      sendEspCommand("OK_OUT");
      beepSpeaker(1100, 90, 0); beepSpeaker(850, 110, 140);
      const msg = `${staff.name} (${staff.role}) CHECKED OUT → ${ev.name}`;
      logScan(timeStr, uid, "STAFF", msg, "OK_OUT");
      setBanner("[OK_OUT · 2 Beeps] " + msg, true);
    } else {
      state.attendance.unshift({
        staffId: staff.id,
        staffName: staff.name,
        role: staff.role,
        uid,
        eventId: ev.id,
        status: "ON SHIFT",
        checkIn: timeStr,
        checkOut: "Still On Shift",
        hours: 1.0,
        rate: staff.rate
      });
      sendEspCommand("OK_IN");
      beepSpeaker(1200, 140);
      const msg = `${staff.name} (${staff.role}) CHECKED IN → ${ev.name}`;
      logScan(timeStr, uid, "STAFF", msg, "OK_IN");
      setBanner("[OK_IN · 1 Beep] " + msg, true);
    }
  } else {
    const msg = `Unregistered Card (${uid}) — click 'Use Last UID' to assign it!`;
    sendEspCommand("ERR");
    beepSpeaker(420, 110, 0); beepSpeaker(420, 110, 150); beepSpeaker(420, 110, 300);
    logScan(timeStr, uid, "UNREGISTERED", msg, "ERR");
    setBanner("[ERR · 3 Beeps] " + msg, false);
  }

  saveState();
  renderAll();
}

function logScan(time, uid, type, action, cmd) {
  state.scans.unshift({ time, uid, type, action, cmd });
  if (state.scans.length > 30) state.scans.pop();
}

function setBanner(text, ok) {
  const b = document.getElementById("liveBanner");
  b.textContent = text;
  b.className = "live-banner " + (ok ? "live-ok" : "live-err");
}

// ==================== LOAD MYSQL SNAPSHOT ====================
async function loadMysqlSnapshot(quiet = false) {
  try {
    const res = await fetch("live-snapshot.json?ts=" + Date.now());
    if (!res.ok) throw new Error("Not found");
    const snap = await res.json();
    if (Array.isArray(snap.menuItems) && snap.menuItems.length) state.menuCatalog = snap.menuItems;
    if (Array.isArray(snap.events) && snap.events.length) state.events = snap.events;
    if (Array.isArray(snap.staff)) state.staff = snap.staff;
    if (Array.isArray(snap.invoices)) state.invoices = snap.invoices;
    saveState();
    renderAll();
    if (!quiet) setBanner(`Synced live MySQL snapshot (${snap.generatedAt})!`, true);
  } catch (_) {
    if (!quiet) setBanner("No live-snapshot.json found yet — using local web workspace.", false);
  }
}

// ==================== RENDER UI ====================
function renderAll() {
  const ll = new MenuOrderLinkedList(state.cart);
  const menuTotal = ll.subtotal();
  const staffCost = state.attendance.reduce((sum, a) => sum + (a.rate || 250) * (a.hours || 1), 0);
  const gst = (menuTotal + staffCost) * 0.18;
  const grandTotal = menuTotal + staffCost + gst;

  document.getElementById("kpiMenu").textContent = state.menuCatalog.length;
  document.getElementById("kpiEvents").textContent = state.events.filter(e => e.status === "ACTIVE").length + " / " + state.events.length;
  document.getElementById("kpiStaff").textContent = state.staff.length;
  document.getElementById("kpiInvoices").textContent = "₹" + Math.round(grandTotal);

  // Dropdowns
  const dishSel = document.getElementById("dishSelect");
  dishSel.innerHTML = "";
  state.menuCatalog.forEach(m => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = `${m.name} (₹${m.price})`;
    dishSel.appendChild(opt);
  });

  const evSel = document.getElementById("stAssignEvent");
  evSel.innerHTML = "";
  state.events.forEach(ev => {
    const opt = document.createElement("option");
    opt.value = ev.id;
    opt.textContent = `#${ev.id} ${ev.name} [${ev.status}]`;
    evSel.appendChild(opt);
  });

  // Staff Table
  const staffBody = document.getElementById("staffBody");
  staffBody.innerHTML = "";
  state.staff.forEach(s => {
    const ev = state.events.find(e => e.id === s.assignedEventId);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${s.name}</strong></td>
      <td>${s.role}</td>
      <td>₹${s.rate}/hr</td>
      <td><code>${s.uid || "—"}</code></td>
      <td>${ev ? ev.name : "Unassigned"}</td>
      <td><button class="btn btn-danger" style="height:26px;padding:0 8px;" data-del-st="${s.id}">×</button></td>
    `;
    staffBody.appendChild(tr);
  });
  staffBody.querySelectorAll("[data-del-st]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.staff = state.staff.filter(x => x.id !== Number(btn.dataset.delSt));
      saveState(); renderAll();
    });
  });

  // Attendance Table
  const attBody = document.getElementById("attBody");
  attBody.innerHTML = "";
  state.attendance.slice(0, 12).forEach(a => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${a.staffName}</td>
      <td>${a.role}</td>
      <td><code>${a.uid}</code></td>
      <td><strong>${a.status}</strong></td>
      <td>${a.checkIn}</td>
      <td>${a.checkOut}</td>
    `;
    attBody.appendChild(tr);
  });

  // Scans Table
  const scanBody = document.getElementById("scanBody");
  scanBody.innerHTML = "";
  state.scans.slice(0, 10).forEach(sc => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${sc.time}</td><td><code>${sc.uid}</code></td><td>${sc.type}</td><td>${sc.action}</td><td><strong>${sc.cmd}</strong></td>`;
    scanBody.appendChild(tr);
  });

  // Linked List
  document.getElementById("chainVisual").textContent = ll.chainString();
  const cartBody = document.getElementById("cartBody");
  cartBody.innerHTML = "";
  state.cart.forEach(item => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${item.name}</td><td>${item.qty}</td><td>₹${item.price}</td><td>₹${(item.price * item.qty).toFixed(2)}</td>
      <td><button class="btn btn-danger" style="height:26px;padding:0 8px;" data-del-cart="${item.id}">×</button></td>
    `;
    cartBody.appendChild(tr);
  });
  cartBody.querySelectorAll("[data-del-cart]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.cart = state.cart.filter(x => x.id !== Number(btn.dataset.delCart));
      saveState(); renderAll();
    });
  });

  // Events & Invoices
  const eventsBody = document.getElementById("eventsBody");
  eventsBody.innerHTML = "";
  state.events.forEach(ev => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${ev.id}</td><td>${ev.name}</td><td>${ev.client}</td><td>${ev.venue}</td><td><strong>${ev.status}</strong></td>`;
    eventsBody.appendChild(tr);
  });

  document.getElementById("invoiceSummary").textContent =
    `Menu Subtotal (Linked List) : ₹${menuTotal.toFixed(2)}\n` +
    `Staff Labor (RFID Shifts)   : ₹${staffCost.toFixed(2)}\n` +
    `GST (18%)                   : ₹${gst.toFixed(2)}\n` +
    `--------------------------------------\n` +
    `GRAND TOTAL                 : ₹${grandTotal.toFixed(2)}`;

  const invBody = document.getElementById("invoicesBody");
  invBody.innerHTML = "";
  state.invoices.forEach(inv => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>INV-${String(inv.id).padStart(4, "0")}</td><td>${inv.event}</td><td>₹${inv.menuTotal}</td><td>₹${inv.staffCost}</td><td><strong>₹${inv.grandTotal}</strong></td><td><strong>${inv.status}</strong></td>`;
    invBody.appendChild(tr);
  });
}

// ==================== EVENT LISTENERS ====================
document.querySelectorAll(".tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-pane").forEach(p => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.add("active");
  });
});

document.getElementById("connectUsbBtn").addEventListener("click", () => {
  if (serialPort) disconnectEsp32Usb();
  else connectEsp32Usb();
});

document.getElementById("testBuzzerBtn").addEventListener("click", () => {
  sendEspCommand("TEST_BUZZER");
  beepSpeaker(1150, 100);
});

document.getElementById("reloadSnapBtn").addEventListener("click", () => loadMysqlSnapshot(false));
document.getElementById("useLastUidBtn").addEventListener("click", () => {
  document.getElementById("stUid").value = lastScannedUid;
});

document.getElementById("addStaffBtn").addEventListener("click", () => {
  const name = document.getElementById("stName").value.trim();
  const uid = document.getElementById("stUid").value.trim().toUpperCase();
  if (!name || !uid) return;
  const nextId = state.staff.reduce((m, s) => Math.max(m, s.id), 0) + 1;
  state.staff.push({
    id: nextId,
    name,
    role: document.getElementById("stRole").value,
    rate: Number(document.getElementById("stRate").value) || 250,
    uid,
    assignedEventId: Number(document.getElementById("stAssignEvent").value) || 1
  });
  document.getElementById("stName").value = "";
  document.getElementById("stUid").value = "";
  saveState(); renderAll();
});

document.getElementById("simTapBtn").addEventListener("click", () => {
  const uid = document.getElementById("simUidInput").value.trim();
  if (uid) processUid(uid);
});

document.getElementById("addNodeBtn").addEventListener("click", () => {
  const id = Number(document.getElementById("dishSelect").value);
  const qty = Math.max(1, Number(document.getElementById("qtyInput").value) || 1);
  const dish = state.menuCatalog.find(m => m.id === id);
  if (!dish) return;
  const existing = state.cart.find(c => c.id === id);
  if (existing) existing.qty += qty;
  else state.cart.push({ id: dish.id, name: dish.name, price: dish.price, qty });
  saveState(); renderAll();
});

document.getElementById("addEventBtn").addEventListener("click", () => {
  const name = document.getElementById("evName").value.trim();
  if (!name) return;
  const nextId = state.events.reduce((m, e) => Math.max(m, e.id), 0) + 1;
  state.events.unshift({
    id: nextId,
    name,
    client: document.getElementById("evClient").value.trim() || "Client",
    venue: document.getElementById("evVenue").value.trim() || "Main Hall",
    status: "ACTIVE"
  });
  document.getElementById("evName").value = "";
  document.getElementById("evClient").value = "";
  document.getElementById("evVenue").value = "";
  saveState(); renderAll();
});

renderAll();
loadMysqlSnapshot(true);

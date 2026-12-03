// Nationwide page: compare an uploaded inventory export with the latest
// nationwide sheet. The server returns the sheet's cars that aren't in the
// file (shown as a table or a pivot of their makes and models, by year too if
// asked) and a nationwide sheet of the file's VINs (downloaded).
document.addEventListener("DOMContentLoaded", () => {
  "use strict";

  const VIEW_KEY = "nationwide.missingPivot"; // "1" when the pivot is showing
  const YEARS_KEY = "nationwide.separateYears"; // "1" when the pivot is split by year

  const form = document.getElementById("compare-form");
  const input = form.querySelector('input[type="file"]');
  const btn = form.querySelector('button[type="submit"]');
  const status = form.querySelector(".status");
  const section = document.getElementById("missing");
  const info = document.getElementById("missing-info");
  const table = document.getElementById("missing-table");
  const toggle = document.getElementById("pivot-toggle");
  const yearsBox = document.getElementById("separate-years");
  const exportBtn = document.getElementById("missing-export");

  const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const count = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  const COLUMNS = [
    { label: "State", get: (c) => c.state },
    { label: "City", get: (c) => c.city },
    { label: "Yr", get: (c) => c.year },
    { label: "Make", get: (c) => c.make },
    { label: "Model", get: (c) => c.model },
    { label: "Trim", get: (c) => c.trim },
    { label: "Drive", get: (c) => c.drive },
    { label: "VIN", get: (c) => c.vin, cls: "mono" },
    { label: "Color", get: (c) => c.color },
    { label: "Miles", get: (c) => c.miles.toLocaleString(), cls: "num" },
    { label: "Price", get: (c) => (c.price ? money.format(c.price) : "—"), cls: "num" },
    { label: "MSRP", get: (c) => (c.msrp ? money.format(c.msrp) : "n/a"), cls: "num" },
  ];
  const PIVOT_COLUMNS = [
    { label: "Make", get: (p) => p.make },
    { label: "Model", get: (p) => p.model },
    { label: "Count", get: (p) => p.count.toLocaleString(), cls: "num" },
  ];

  const YEAR_PIVOT_COLUMNS = [{ label: "Year", get: (p) => p.year }, ...PIVOT_COLUMNS];

  let result = null;
  let pivot = SF.store.get(VIEW_KEY) === "1";
  yearsBox.checked = SF.store.get(YEARS_KEY) === "1";

  // ---------- table ----------

  // The missing cars by year, make and model: most common first, then in the
  // plain pivot's order (make, model) with the newest year first.
  function yearPivot(cars) {
    const groups = new Map();
    for (const { year, make, model } of cars) {
      const key = JSON.stringify([year, make, model]);
      const g = groups.get(key);
      if (g) g.count++;
      else groups.set(key, { year, make, model, count: 1 });
    }
    const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    return [...groups.values()].sort((a, b) =>
      b.count - a.count || order(a.make, b.make) || order(a.model, b.model) || order(b.year, a.year));
  }

  // The columns, rows and total row (or null) to show now.
  function view() {
    if (!pivot) return { cols: COLUMNS, rows: result.missing, total: null };
    const cols = yearsBox.checked ? YEAR_PIVOT_COLUMNS : PIVOT_COLUMNS;
    const rows = yearsBox.checked ? yearPivot(result.missing) : result.pivot;
    const total = rows.length ? ["Total", ...Array(cols.length - 2).fill(""), result.missing.length.toLocaleString()] : null;
    return { cols, rows, total };
  }

  function render() {
    toggle.setAttribute("aria-pressed", String(pivot));
    document.getElementById("years-label").hidden = !pivot;
    if (!result) return;
    section.classList.toggle("pivot", pivot);

    const { cols, rows, total } = view();
    exportBtn.disabled = !rows.length;
    const cls = (c) => (c.cls ? ` class="${c.cls}"` : "");
    table.tHead.innerHTML = `<tr>${cols.map((c) => `<th scope="col"${cls(c)}>${c.label}</th>`).join("")}</tr>`;
    table.tBodies[0].innerHTML = rows.length
      ? rows.map((r) => `<tr>${cols.map((c) => `<td${cls(c)}>${esc(c.get(r))}</td>`).join("")}</tr>`).join("")
      : `<tr><td class="empty" colspan="${cols.length}">Every car on the latest Nationwide sheet is in the file.</td></tr>`;

    table.deleteTFoot();
    if (total) {
      table.createTFoot().innerHTML = `<tr>${total.map((t, i) => `<td${cls(cols[i])}>${t}</td>`).join("")}</tr>`;
    }
    table.parentElement.scrollTop = 0;
  }

  function showMissing() {
    const when = new Date(result.latest.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    info.textContent = `${count(result.missing.length, "car", "cars")} of the ${result.latest.cars.toLocaleString()} on the Nationwide sheet from ${when} · ${count(result.pivot.length, "make and model", "makes and models")}`;
    document.getElementById("unknown-codes").hidden = !result.unknownCodes;
    section.hidden = false;
    render();
  }

  toggle.addEventListener("click", () => {
    pivot = !pivot;
    SF.store.set(VIEW_KEY, pivot ? "1" : "0");
    render();
  });

  yearsBox.addEventListener("change", () => {
    SF.store.set(YEARS_KEY, yearsBox.checked ? "1" : "0");
    render();
  });

  // Download the table just as it's shown.
  exportBtn.addEventListener("click", () => {
    if (!result) return;
    const { cols, rows, total } = view();
    const lines = [cols.map((c) => c.label), ...rows.map((r) => cols.map((c) => c.get(r)))];
    if (total) lines.push(total);
    const cell = (v) => {
      const s = String(v ?? "");
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = lines.map((l) => l.map(cell).join(",")).join("\r\n") + "\r\n";
    const d = new Date();
    const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    const kind = !pivot ? "" : yearsBox.checked ? "_pivot_by_year" : "_pivot";
    // The BOM makes Excel read it as UTF-8.
    SF.download(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }), `not_in_uploaded_file${kind}_${day}.csv`);
  });

  // ---------- upload ----------

  function downloadSheet(sheet) {
    const bytes = Uint8Array.from(atob(sheet.data), (c) => c.charCodeAt(0));
    SF.download(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), sheet.name);
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (btn.disabled) return;
    if (!input.files.length) {
      SF.setStatus(status, "err", "Please choose the inventory export first.");
      return;
    }
    SF.setBusy(btn, true, "Comparing…");
    SF.setStatus(status, "info", "Uploading and comparing…");
    section.hidden = true; // don't leave an earlier file's table up
    result = null;
    try {
      result = await SF.fetchJSON("/api/nationwide/compare", { method: "POST", body: new FormData(form) });
      showMissing();

      const notes = [];
      if (result.duplicates) notes.push(`${count(result.duplicates, "duplicate VIN", "duplicate VINs")} skipped`);
      if (result.noVin) notes.push(`${count(result.noVin, "row", "rows")} without a VIN skipped`);
      const extra = notes.length ? ` ${notes.join(", ")}.` : "";
      if (result.sheet) {
        downloadSheet(result.sheet);
        SF.setStatus(status, "ok", `Downloaded ${result.sheet.name}: ${count(result.sheet.rows, "car", "cars")}.${extra}`);
      } else {
        SF.setStatus(status, "warn", `No VIN in the file can go on a sheet, so there's nothing to download.${extra}`);
      }
    } catch (err) {
      SF.setStatus(status, "err", err.message);
    } finally {
      SF.setBusy(btn, false);
    }
  });

  render();
});

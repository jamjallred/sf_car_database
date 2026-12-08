// Nationwide page, inventory export box. "Show sold cars" compares the file
// with the nationwide sheets picked (the latest by default): the server
// returns those sheets' cars that aren't in the file, shown as a table or a
// pivot of their makes and models (by year too if asked). Picking other
// sheets asks again with the file's VINs, so the file isn't sent or read
// again. "Generate updated unsold car list" downloads a nationwide sheet of
// the file's cars.
document.addEventListener("DOMContentLoaded", () => {
  "use strict";

  const VIEW_KEY = "nationwide.missingPivot"; // "1" when the pivot is showing
  const YEARS_KEY = "nationwide.separateYears"; // "1" when the pivot is split by year

  const form = document.getElementById("compare-form");
  const input = form.querySelector('input[type="file"]');
  const btn = form.querySelector('button[type="submit"]');
  const unsoldBtn = document.getElementById("unsold-btn");
  const status = form.querySelector(".status");
  const section = document.getElementById("missing");
  const info = document.getElementById("missing-info");
  const table = document.getElementById("missing-table");
  const toggle = document.getElementById("pivot-toggle");
  const yearsBox = document.getElementById("separate-years");
  const exportBtn = document.getElementById("missing-export");
  // Which nationwide sheets' cars to compare with (common.js), remembered
  // for 24 hours like the Inventory page's.
  const batchFilter = SF.batchPicker(document.getElementById("batch-filter"), { page: "nationwide", onChange: () => refreshMissing() });
  let missingReq = 0;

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
      : `<tr><td class="empty" colspan="${cols.length}">Every car on ${esc(batchFilter.phrase)} is in the file.</td></tr>`;

    table.deleteTFoot();
    if (total) {
      table.createTFoot().innerHTML = `<tr>${total.map((t, i) => `<td${cls(cols[i])}>${t}</td>`).join("")}</tr>`;
    }
    table.parentElement.scrollTop = 0;
  }

  function showMissing() {
    info.classList.remove("err");
    info.textContent = `${count(result.missing.length, "car", "cars")} from ${batchFilter.phrase} · ${count(result.pivot.length, "make and model", "makes and models")}`;
    document.getElementById("unknown-codes").hidden = !result.unknownCodes;
    section.hidden = false;
    render();
  }

  // Compare the file's VINs with the sheets now picked. Only the newest
  // answer is shown if the picks change again while one is on its way.
  async function refreshMissing() {
    if (!result) return;
    const id = ++missingReq;
    info.textContent = "Updating…";
    try {
      const res = await SF.fetchJSON("/api/nationwide/missing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vins: result.vins, batch: batchFilter.ids }),
      });
      if (id !== missingReq || !result) return;
      Object.assign(result, { missing: res.missing, pivot: res.pivot, batches: res.batches });
      showMissing();
    } catch (err) {
      if (id !== missingReq) return;
      info.classList.add("err");
      info.textContent = `Couldn't update the table: ${err.message}`;
    }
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

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (btn.disabled || !haveFile()) return;
    SF.setBusy(btn, true, "Comparing…");
    unsoldBtn.disabled = true;
    SF.setStatus(status, "info", "Uploading and comparing…");
    section.hidden = true; // don't leave an earlier file's table up
    result = null;
    missingReq++; // drop any update still on its way for the last file
    try {
      await batchFilter.ready;
      const url = "/api/nationwide/compare?" + batchFilter.addParams(new URLSearchParams());
      result = await SF.fetchJSON(url, { method: "POST", body: new FormData(form) });
      showMissing();

      const notes = [];
      if (result.duplicates) notes.push(`${count(result.duplicates, "duplicate VIN", "duplicate VINs")} skipped`);
      if (result.noVin) notes.push(`${count(result.noVin, "row", "rows")} without a VIN skipped`);
      SF.setStatus(status, "ok", `Compared the file's ${count(result.vins.length, "VIN", "VINs")}: ${count(result.missing.length, "sold car", "sold cars")} below.${notes.length ? ` ${notes.join(", ")}.` : ""}`);
    } catch (err) {
      SF.setStatus(status, "err", err.message);
    } finally {
      SF.setBusy(btn, false);
      unsoldBtn.disabled = false;
    }
  });

  function haveFile() {
    if (input.files.length) return true;
    SF.setStatus(status, "err", "Please choose the inventory export first.");
    return false;
  }

  // Generate updated unsold car list: a nationwide sheet of the file's cars.
  // The sold cars table, if any, stays as it is.
  unsoldBtn.addEventListener("click", async () => {
    if (unsoldBtn.disabled || !haveFile()) return;
    SF.setBusy(unsoldBtn, true, "Generating…");
    btn.disabled = true;
    SF.setStatus(status, "info", "Uploading and generating the unsold car list…");
    try {
      const resp = await fetch("/api/nationwide/unsold_sheet", { method: "POST", body: new FormData(form) });
      if (!resp.ok) throw new Error(await SF.errorMessage(resp));
      const name = SF.filenameFrom(resp, "nationwide_unsold.xlsx");
      SF.download(await resp.blob(), name);
      const summary = resp.headers.get("X-Sheet-Summary");
      SF.setStatus(status, "ok", `Downloaded ${name}${summary ? `: ${summary}` : ""}.`);
    } catch (err) {
      SF.setStatus(status, "err", err.message);
    } finally {
      SF.setBusy(unsoldBtn, false);
      btn.disabled = false;
    }
  });

  render();
});

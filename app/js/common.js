// Shared front-end code: header/nav, profile picker, drag-and-drop uploads,
// and the generic "upload → download a spreadsheet" form handler.
(() => {
  "use strict";

  const ICONS = {
    logo: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 17h14M6 17l1.5-5h9L18 17M8 12l1.2-3.5h5.6L16 12"/><circle cx="8" cy="17" r="1.6"/><circle cx="16" cy="17" r="1.6"/></svg>',
    file: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 17v-6M9 14l3-3 3 3"/></svg>',
    check: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l4 4 10-10"/></svg>',
  };

  const NAV = [
    { href: "/app/", label: "Home" },
    { href: "/app/generate_grounded", label: "Grounded" },
    { href: "/app/nationwide", label: "Nationwide" },
    { href: "/app/generate_final_report", label: "Final report" },
    { href: "/app/inventory", label: "Inventory" },
    { href: "/app/price_check", label: "Price check" },
    { href: "/app/fix_airport_codes", label: "Fix airport codes" },
  ];

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  // ---------- helpers ----------

  async function errorMessage(resp) {
    try {
      const body = await resp.json();
      if (body && body.error) return body.error;
    } catch { /* not JSON */ }
    return `Request failed (HTTP ${resp.status})`;
  }

  async function fetchJSON(url, opts) {
    const resp = await fetch(url, opts);
    if (!resp.ok) throw new Error(await errorMessage(resp));
    return resp.json();
  }

  function setStatus(el, kind, text) {
    if (!el) return;
    el.className = "status" + (kind ? ` show ${kind}` : "");
    el.textContent = text || "";
  }

  function setBusy(btn, busy, busyLabel) {
    if (!btn) return;
    const label = btn.querySelector(".label");
    if (busy) {
      btn.dataset.idleLabel = label ? label.textContent : "";
      if (label && busyLabel) label.textContent = busyLabel;
    } else if (label && btn.dataset.idleLabel) {
      label.textContent = btn.dataset.idleLabel;
    }
    btn.disabled = busy;
    btn.classList.toggle("busy", busy);
  }

  function filenameFrom(resp, fallback) {
    const cd = resp.headers.get("Content-Disposition") || "";
    const m = cd.match(/filename="?([^";]+)"?/i);
    return m ? m[1] : fallback;
  }

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------- header ----------

  function renderHeader() {
    const host = document.getElementById("topbar");
    if (!host) return;
    const path = location.pathname.replace(/\/+$/, "") || "/app";
    const links = NAV.map(({ href, label }) => {
      const active = (href.replace(/\/+$/, "") === path) ? ' class="active" aria-current="page"' : "";
      return `<a href="${href}"${active}>${label}</a>`;
    }).join("");

    host.className = "topbar";
    host.innerHTML = `
      <div class="topbar-inner">
        <a class="brand" href="/app/"><span class="brand-mark">${ICONS.logo}</span><span class="brand-name">SF Car Database</span></a>
        <nav class="nav">${links}</nav>
        <div class="profile">
          <label for="profile-select">Profile</label>
          <select id="profile-select"><option value="">Choose…</option></select>
        </div>
      </div>`;
    initProfile(host.querySelector("#profile-select"));
  }

  async function initProfile(select) {
    const saved = store.get("username") || "";
    let team = [];
    try {
      team = (await fetchJSON("/api/team")).team || [];
    } catch { /* leave empty */ }
    if (saved && !team.includes(saved)) team.push(saved);
    for (const name of team) select.add(new Option(name, name));
    select.value = saved;
    select.addEventListener("change", () => store.set("username", select.value));
  }

  // ---------- searchable multi-select dropdowns (States, Cities) ----------
  // A button that opens a panel with a search box and a ticked list. Nothing
  // ticked means "all". Arrow keys move through the list, Enter or Space
  // ticks, Esc closes. onChange runs after every tick.
  //
  // Options: keepOne stops the last ticked option from being unticked;
  // clearText and onClear change what the foot button says and does (it
  // unticks everything by default); describe(ticked options) gives the
  // button's text and tooltip as [text, title].

  function multiSelect(root, { noun, plural, onChange, keepOne = false, clearText = "Clear", onClear = null, describe = null }) {
    root.classList.add("ms");
    root.innerHTML = `
      <button type="button" class="ms-btn" aria-haspopup="listbox" aria-expanded="false">
        <span class="ms-text"></span><span class="ms-caret" aria-hidden="true">▾</span>
      </button>
      <div class="ms-panel" hidden>
        <input type="search" class="ms-search" autocomplete="off" spellcheck="false">
        <div class="ms-list" role="listbox" aria-multiselectable="true"></div>
        <div class="ms-foot"><span class="ms-count"></span><button type="button" class="link-btn ms-clear"></button></div>
      </div>`;
    const btn = root.querySelector(".ms-btn"), text = root.querySelector(".ms-text");
    const panel = root.querySelector(".ms-panel"), search = root.querySelector(".ms-search");
    const list = root.querySelector(".ms-list"), countEl = root.querySelector(".ms-count");
    const clearBtn = root.querySelector(".ms-clear");
    clearBtn.textContent = clearText;
    search.placeholder = `Search ${plural}…`;
    search.setAttribute("aria-label", `Search ${plural}`);
    btn.title = `Filter by ${noun}: tick one or more`;

    let options = []; // {value, label, hint}
    const selected = new Set();
    let shownOpts = [], active = -1;

    function updateButton() {
      const ticked = options.filter((o) => selected.has(o.value));
      const labels = ticked.map((o) => o.short || o.label);
      countEl.textContent = labels.length ? `${labels.length} selected` : `${options.length.toLocaleString()} ${plural}`;
      if (describe) {
        [text.textContent, btn.title] = describe(ticked);
        root.classList.toggle("has-value", !!onClear && clearable());
        clearBtn.disabled = !clearable();
        return;
      }
      text.textContent = !labels.length ? `All ${plural}`
        : labels.length <= 2 ? labels.join(", ") : `${labels.slice(0, 2).join(", ")} +${labels.length - 2}`;
      root.classList.toggle("has-value", labels.length > 0);
      btn.title = labels.length ? `${labels.length} ${labels.length === 1 ? noun : plural}: ${labels.join(", ")}` : `Filter by ${noun}: tick one or more`;
      countEl.textContent = labels.length ? `${labels.length} selected` : `${options.length.toLocaleString()} ${plural}`;
      clearBtn.disabled = !labels.length;
    }

    function renderList() {
      const term = search.value.trim().toLowerCase();
      shownOpts = term ? options.filter((o) => (o.label + " " + (o.hint || "")).toLowerCase().includes(term)) : options;
      const frag = document.createDocumentFragment();
      shownOpts.forEach((o, i) => {
        const row = frag.appendChild(document.createElement("label"));
        row.className = "ms-opt";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(selected.has(o.value)));
        row.dataset.i = i;
        const box = row.appendChild(document.createElement("input"));
        box.type = "checkbox";
        box.tabIndex = -1;
        box.checked = selected.has(o.value);
        row.appendChild(document.createElement("span")).textContent = o.label;
        if (o.hint) {
          const h = row.appendChild(document.createElement("span"));
          h.className = "ms-hint";
          h.textContent = o.hint;
        }
      });
      if (!shownOpts.length) {
        const none = frag.appendChild(document.createElement("div"));
        none.className = "ms-empty";
        none.textContent = options.length ? `No ${plural} match "${search.value.trim()}"` : `No ${plural} to choose from`;
      }
      list.replaceChildren(frag);
      setActive(shownOpts.length ? Math.min(Math.max(active, 0), shownOpts.length - 1) : -1);
    }

    function setActive(i) {
      list.querySelector(".ms-opt.active")?.classList.remove("active");
      active = i;
      const row = list.children[i];
      if (row?.classList.contains("ms-opt")) {
        row.classList.add("active");
        row.scrollIntoView({ block: "nearest" });
      }
    }

    function toggle(i) {
      const o = shownOpts[i];
      if (!o) return;
      if (keepOne && selected.size === 1 && selected.has(o.value)) return; // one must stay ticked
      if (selected.has(o.value)) selected.delete(o.value);
      else selected.add(o.value);
      const row = list.children[i];
      row.querySelector("input").checked = selected.has(o.value);
      row.setAttribute("aria-selected", String(selected.has(o.value)));
      updateButton();
      onChange();
    }

    function setOpen(open) {
      if (open === !panel.hidden) return;
      panel.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
      if (open) {
        search.value = "";
        active = 0;
        renderList();
        search.focus();
      }
    }

    btn.addEventListener("click", () => setOpen(panel.hidden));
    search.addEventListener("input", () => { active = 0; renderList(); });
    list.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the search box
    list.addEventListener("click", (e) => {
      const row = e.target.closest(".ms-opt");
      if (!row) return;
      e.preventDefault(); // we toggle the box ourselves
      setActive(Number(row.dataset.i));
      toggle(Number(row.dataset.i));
    });
    root.addEventListener("keydown", (e) => {
      if (panel.hidden) {
        if (e.key === "ArrowDown" && e.target === btn) { e.preventDefault(); setOpen(true); }
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (shownOpts.length) setActive((active + (e.key === "ArrowDown" ? 1 : shownOpts.length - 1)) % shownOpts.length);
      } else if (e.key === "Enter" || (e.key === " " && e.target !== search)) {
        e.preventDefault();
        toggle(active);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        btn.focus();
      } else if (e.key === "Tab") {
        setOpen(false);
      }
    });
    let clearable = () => selected.size > 0;
    clearBtn.addEventListener("click", () => {
      if (!clearable()) return;
      if (onClear) {
        onClear();
        renderList();
        search.focus();
        return;
      }
      selected.clear();
      renderList();
      updateButton();
      onChange();
      search.focus();
    });
    document.addEventListener("mousedown", (e) => {
      if (!panel.hidden && !root.contains(e.target)) setOpen(false);
    });

    updateButton();
    return {
      // When the foot button has something to do (onClear only).
      set clearable(fn) { clearable = fn; updateButton(); },
      get values() { return options.filter((o) => selected.has(o.value)).map((o) => o.value); },
      // Replaces the choices; ticked values that are no longer offered are dropped.
      setOptions(opts) {
        options = opts;
        const offered = new Set(opts.map((o) => o.value));
        for (const v of [...selected]) if (!offered.has(v)) selected.delete(v);
        if (!panel.hidden) renderList();
        updateButton();
      },
      setValues(vals) {
        selected.clear();
        const offered = new Set(options.map((o) => o.value));
        for (const v of vals || []) if (offered.has(v)) selected.add(v);
        if (!panel.hidden) renderList();
        updateButton();
      },
    };
  }

  // ---------- nationwide sheet batches ----------
  // Each car belongs to the batch of the latest nationwide sheet it was on
  // (GET /api/batches). The picker shows only the latest sheet's batch by
  // default; older ones can be ticked too. The choice is kept per page in this
  // browser for 24 hours after it was last changed, then goes back to the
  // latest sheet. "Latest" is kept as such, so a newer sheet takes its place.

  const BATCH_TTL = 24 * 60 * 60 * 1000;
  const fmtSheet = (at, long) => new Date(at).toLocaleString([], long
    ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric" });

  function batchPicker(root, { page, onChange }) {
    const key = "batches." + page;
    let batches = []; // [{id, at, cars, latest}], newest first
    const isDefault = (vals) => vals.length === 1 && vals[0] === "latest";

    function loadSaved() {
      try {
        const s = JSON.parse(localStorage.getItem(key));
        if (s && Date.now() - s.savedAt < BATCH_TTL) return [...(s.latest ? ["latest"] : []), ...(s.older || []).map(String)];
        localStorage.removeItem(key);
      } catch { /* none saved */ }
      return ["latest"];
    }
    function save() {
      const vals = ms.values;
      try {
        localStorage.setItem(key, JSON.stringify({
          latest: vals.includes("latest"), older: vals.filter((v) => v !== "latest").map(Number), savedAt: Date.now(),
        }));
      } catch { /* private mode */ }
    }
    function changed() { save(); onChange(); }

    const ms = multiSelect(root, {
      noun: "sheet", plural: "sheets", keepOne: true, clearText: "Latest only", onChange: changed,
      onClear: () => { ms.setValues(["latest"]); changed(); },
      describe: (ticked) => {
        if (!batches.length) return ["All cars", "No nationwide sheet has been saved yet, so every car is shown"];
        const cars = ticked.reduce((n, o) => n + o.cars, 0).toLocaleString();
        if (ticked.length === 1 && ticked[0].value === "latest") return [`Latest sheet (${ticked[0].short})`, `The cars on the latest nationwide sheet: ${cars}. Tick older sheets to add their cars too.`];
        if (ticked.length === 1) return [`Sheet of ${ticked[0].short}`, `The ${cars} cars from the sheet of ${ticked[0].short} that weren't on a later sheet`];
        return [`${ticked.length} sheets: ${ticked.map((o) => o.short).join(", ")}`, `${cars} cars from the sheets of ${ticked.map((o) => o.short).join(", ")}`];
      },
    });
    root.classList.add("batch-filter");
    ms.clearable = () => !isDefault(ms.values);

    const ready = fetchJSON("/api/batches").then((res) => {
      batches = res.batches || [];
      ms.setOptions(batches.map((b) => ({
        value: b.latest ? "latest" : String(b.id),
        label: fmtSheet(b.at, true) + (b.latest ? " (latest)" : ""),
        short: fmtSheet(b.at, false),
        hint: `${b.cars.toLocaleString()} car${b.cars === 1 ? "" : "s"}`,
        cars: b.cars,
      })));
      ms.setValues(loadSaved());
      if (!ms.values.length) ms.setValues(["latest"]); // the saved sheets no longer have cars of their own
    }).catch(() => {
      batches = [];
      ms.setOptions([]);
      ms.setValues([]);
    });

    const idOf = (v) => (v === "latest" ? batches.find((b) => b.latest)?.id : Number(v));
    return {
      ready,
      // The batch IDs picked, or null for every car (no sheet saved yet).
      get ids() { return batches.length ? ms.values.map(idOf).filter((id) => id != null) : null; },
      get isDefault() { return !batches.length || isDefault(ms.values); },
      // A phrase for counts: "the Nov 30 nationwide sheet" or "3 nationwide sheets".
      get phrase() {
        const ids = this.ids;
        if (!ids) return "";
        const one = ids.length === 1 && batches.find((b) => b.id === ids[0]);
        return one ? `the ${fmtSheet(one.at, true)} nationwide sheet` : `${ids.length} nationwide sheets`;
      },
      // Adds batch=… to URL parameters (nothing when every car is wanted).
      addParams(p) {
        const ids = this.ids;
        if (ids) p.set("batch", ids.join(","));
        return p;
      },
      reset() { ms.setValues(["latest"]); save(); },
      selectAll() { ms.setValues(batches.map((b) => (b.latest ? "latest" : String(b.id)))); save(); },
    };
  }

  // ---------- dropzones ----------

  function initDropzone(zone) {
    const input = zone.querySelector('input[type="file"]');
    const title = zone.querySelector(".dz-title");
    const icon = zone.querySelector(".dz-icon");
    const emptyTitle = title.textContent;
    const exts = (input.accept || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

    icon.innerHTML = ICONS.file;

    const refresh = () => {
      const f = input.files[0];
      zone.classList.toggle("has-file", !!f);
      title.textContent = f ? f.name : emptyTitle;
      icon.innerHTML = f ? ICONS.check : ICONS.file;
      zone.dispatchEvent(new CustomEvent("sf:file", { bubbles: true }));
    };

    input.addEventListener("change", refresh);
    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("over");
      const file = e.dataTransfer.files[0];
      if (!file) return;
      const ok = !exts.length || exts.some((x) => file.name.toLowerCase().endsWith(x));
      const status = zone.closest("form")?.querySelector(".status");
      if (!ok) {
        setStatus(status, "err", `${file.name} isn't a ${exts.join(" / ")} file.`);
        return;
      }
      setStatus(status, "", "");
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      refresh();
    });
    zone.reset = () => { input.value = ""; refresh(); };
  }

  // ---------- generic "upload → download workbook" forms ----------
  // <form data-endpoint="/api/..." data-busy="Generating…"> with dropzones,
  // a .status element and a submit button. Fires "sf:generated" with
  // { blob, filename, summary } on success.

  function initGenerateForm(form) {
    const status = form.querySelector(".status");
    const btn = form.querySelector('button[type="submit"]');

    form.addEventListener("submit", async (e) => {
      e.preventDefault();

      for (const input of form.querySelectorAll('input[type="file"][required]')) {
        if (!input.files.length) {
          const label = input.closest(".dropzone")?.dataset.label || "a file";
          setStatus(status, "err", `Please choose ${label} first.`);
          return;
        }
      }

      setBusy(btn, true, form.dataset.busy || "Working…");
      setStatus(status, "info", "Uploading and processing — large files can take a minute.");
      const started = performance.now();

      try {
        const resp = await fetch(form.dataset.endpoint, { method: "POST", body: new FormData(form) });
        if (!resp.ok) throw new Error(await errorMessage(resp));

        const blob = await resp.blob();
        const filename = filenameFrom(resp, form.dataset.fallbackName || "report.xlsx");
        const summary = resp.headers.get("X-Sheet-Summary");
        const saveError = resp.headers.get("X-Save-Error"); // the nationwide sheet's database save failed
        download(blob, filename);

        const secs = ((performance.now() - started) / 1000).toFixed(1);
        if (saveError) {
          setStatus(status, "err", `Downloaded ${filename} (${secs}s), but ${saveError}. Try generating it again.`);
        } else {
          setStatus(status, "ok", `Downloaded ${filename} (${secs}s).${summary ? " " + summary + "." : ""}`);
        }
        form.dispatchEvent(new CustomEvent("sf:generated", { detail: { blob, filename, summary } }));
      } catch (err) {
        setStatus(status, "err", err.message);
      } finally {
        setBusy(btn, false);
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    renderHeader();
    document.querySelectorAll(".dropzone").forEach(initDropzone);
    document.querySelectorAll("form[data-endpoint]").forEach(initGenerateForm);
  });

  window.SF = { fetchJSON, errorMessage, setStatus, setBusy, download, filenameFrom, store, multiSelect, batchPicker };
})();

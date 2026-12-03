// Fix airport codes: type a City and State for each airport code that isn't
// in the airport code map, then save them all with Submit Changes. Typed
// entries are kept for this browser tab until they're saved or cleared.
document.addEventListener("DOMContentLoaded", () => {
  "use strict";

  const DRAFT_KEY = "fixAirportCodes.draft"; // sessionStorage: {code: {city, state}}

  const $ = (id) => document.getElementById(id);
  const tbody = $("codes").tBodies[0];
  const info = $("codes-info"), readyInfo = $("ready-info");
  const submitBtn = $("submit-codes"), clearBtn = $("clear-codes"), status = $("codes-status");

  let codes = []; // [{code, zone, district, rental, cars}]
  let draft = {};
  try { draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY)) || {}; } catch { /* none */ }

  const saveDraft = () => {
    for (const k of Object.keys(draft)) if (!draft[k].city && !draft[k].state) delete draft[k];
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* private mode */ }
  };
  const tidy = (field, v) => (field === "state" ? v.trim().toUpperCase() : v.replace(/\s+/g, " ").trim());
  const stateOK = (s) => /^[A-Za-z]{2}$/.test(s);

  // Every input in reading order: row by row, City then State.
  const inputs = () => [...tbody.querySelectorAll("input.code-input")];

  function render() {
    if (!codes.length) {
      tbody.innerHTML = `<tr><td class="empty" colspan="7">Every airport code of the unmapped cars is in the airport code map.</td></tr>`;
      update();
      return;
    }
    const frag = document.createDocumentFragment();
    for (const c of codes) {
      const tr = frag.appendChild(document.createElement("tr"));
      tr.dataset.code = c.code;
      for (const field of ["city", "state"]) {
        const td = tr.appendChild(document.createElement("td"));
        td.className = "code-cell";
        const input = td.appendChild(document.createElement("input"));
        input.type = "text";
        input.className = "code-input";
        input.dataset.field = field;
        input.autocomplete = "off";
        input.spellcheck = false;
        input.setAttribute("aria-label", `${field === "city" ? "City" : "State"} for ${c.code}`);
        if (field === "state") { input.maxLength = 2; input.placeholder = "ST"; }
        input.value = draft[c.code]?.[field] || "";
      }
      for (const [v, cls] of [[c.code, "mono"], [c.zone], [c.district], [c.rental], [c.cars.toLocaleString(), "num"]]) {
        const td = tr.appendChild(document.createElement("td"));
        if (cls) td.className = cls;
        td.textContent = v;
      }
    }
    tbody.replaceChildren(frag);
    update();
  }

  // The rows with something typed, and what's wrong with any of them.
  function entries() {
    const ready = [], problems = [];
    for (const tr of tbody.querySelectorAll("tr[data-code]")) {
      const city = tidy("city", tr.querySelector('[data-field="city"]').value);
      const state = tidy("state", tr.querySelector('[data-field="state"]').value);
      tr.classList.remove("row-invalid");
      if (!city && !state) continue;
      if (!city || !state) problems.push(`${tr.dataset.code} needs a ${city ? "state" : "city"}`);
      else if (!stateOK(state)) problems.push(`${tr.dataset.code}'s state should be two letters, like OK`);
      else { ready.push({ code: tr.dataset.code, city, state }); continue; }
      tr.classList.add("row-invalid");
    }
    return { ready, problems };
  }

  function update() {
    info.textContent = codes.length
      ? `${codes.length.toLocaleString()} airport code${codes.length === 1 ? "" : "s"} · ${codes.reduce((n, c) => n + c.cars, 0).toLocaleString()} cars left off the sheet`
      : "";
    const { ready } = entries();
    const typed = Object.keys(draft).length;
    readyInfo.textContent = typed ? `${ready.length.toLocaleString()} of ${typed.toLocaleString()} filled in` : "";
    submitBtn.disabled = !typed;
    clearBtn.hidden = !typed;
  }

  // Typing is kept in the draft straight away; leaving a cell tidies it.
  tbody.addEventListener("input", (e) => {
    const input = e.target.closest("input.code-input");
    if (!input) return;
    const code = input.closest("tr").dataset.code;
    draft[code] = { ...(draft[code] || {}), [input.dataset.field]: input.value };
    saveDraft();
    update();
  });
  tbody.addEventListener("change", (e) => {
    const input = e.target.closest("input.code-input");
    if (!input) return;
    input.value = tidy(input.dataset.field, input.value);
    const code = input.closest("tr").dataset.code;
    draft[code] = { ...(draft[code] || {}), [input.dataset.field]: input.value };
    saveDraft();
    update();
  });

  // Enter finishes the cell and opens the next empty City or State: later
  // in the same row first, then the rows below. With none left, Submit
  // Changes gets the focus.
  tbody.addEventListener("keydown", (e) => {
    const input = e.target.closest("input.code-input");
    if (!input || e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const all = inputs();
    const next = all.slice(all.indexOf(input) + 1).find((i) => !i.value.trim());
    if (next) {
      next.focus();
      next.closest("tr").scrollIntoView({ block: "nearest" });
    } else {
      input.blur();
      submitBtn.focus();
    }
  });

  async function load() {
    try {
      const res = await SF.fetchJSON("/api/airport_codes/unmapped");
      codes = res.codes || [];
      // Drop typed entries for codes that are now in the map.
      const listed = new Set(codes.map((c) => c.code));
      for (const k of Object.keys(draft)) if (!listed.has(k)) delete draft[k];
      saveDraft();
      render();
    } catch (err) {
      info.textContent = "";
      tbody.innerHTML = `<tr><td class="empty" colspan="7">Couldn't load the airport codes.</td></tr>`;
      SF.setStatus(status, "err", err.message);
    }
  }

  submitBtn.addEventListener("click", async () => {
    const { ready, problems } = entries();
    if (problems.length) {
      SF.setStatus(status, "err", `Nothing was saved. ${problems.join("; ")}.`);
      tbody.querySelector("tr.row-invalid input")?.focus();
      return;
    }
    if (!ready.length) return;
    SF.setBusy(submitBtn, true, "Saving…");
    SF.setStatus(status, "info", `Saving ${ready.length.toLocaleString()} airport code${ready.length === 1 ? "" : "s"}…`);
    try {
      const res = await SF.fetchJSON("/api/airport_codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updatedBy: SF.store.get("username") || "", codes: ready }),
      });
      for (const c of ready) delete draft[c.code];
      saveDraft();
      const n = res.added + res.updated;
      SF.setStatus(status, "ok", `Saved ${n.toLocaleString()} airport code${n === 1 ? "" : "s"} to the airport code map. Their cars go on the nationwide sheet the next time it's generated.`);
      await load();
    } catch (err) {
      SF.setStatus(status, "err", `Nothing was saved: ${err.message}`);
    } finally {
      SF.setBusy(submitBtn, false);
      update();
    }
  });

  clearBtn.addEventListener("click", () => {
    draft = {};
    saveDraft();
    for (const i of inputs()) i.value = "";
    SF.setStatus(status, "", "");
    update();
  });

  window.addEventListener("beforeunload", (e) => {
    if (Object.keys(draft).length) e.preventDefault(); // typed entries that weren't submitted
  });

  load();
});

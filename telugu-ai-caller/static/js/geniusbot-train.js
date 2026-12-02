/**
 * GeniusBot step 4 (2 Dec 2026): train AI employees for each company.
 *  - Train Employees: the business profile (about, services, prices, contacts, Q&A, never-say) -> /api/business-profile
 *  - Create AI employee: a working form (the old one never sent a greeting, so every save failed)
 *  - Talk to an employee: a real voice conversation with the chosen employee (the old one only played one sample)
 * Loaded after app.js; it replaces app.js's deployNewEmployee and toggleSandboxVoice.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const MAX_FAQS = 40;

  // ---------------------------------------------------------------- Train Employees
  let loaded = false;

  function faqRow(q = "", a = "") {
    const row = document.createElement("div");
    row.className = "gb-faq-row";
    row.innerHTML = `
      <input class="gb-faq-q" maxlength="300" placeholder="Customer asks or says… e.g. Do you give a warranty?">
      <textarea class="gb-faq-a" rows="2" maxlength="800" placeholder="Your AI employee answers… e.g. Yes, 10 years on kitchens."></textarea>
      <button type="button" class="gb-faq-del" title="Remove" aria-label="Remove this question">✕</button>`;
    row.querySelector(".gb-faq-q").value = q;
    row.querySelector(".gb-faq-a").value = a;
    row.querySelector(".gb-faq-del").addEventListener("click", () => { row.remove(); updateAddButton(); });
    return row;
  }

  function updateAddButton() {
    const add = $("gbFaqAdd");
    if (add) add.disabled = $("gbFaqList").children.length >= MAX_FAQS || !canEdit();
  }

  const canEdit = () => ($("gbTrain") || {}).dataset?.canEdit === "yes";

  function showCompleteness(c) {
    if (!c) return;
    $("gbTrainPercent").textContent = `Profile ${c.percent}% complete`;
    $("gbTrainBar").style.width = `${c.percent}%`;
    $("gbTrainMeter").classList.toggle("done", c.percent === 100);
    $("gbTrainMissing").textContent = c.missing.length ? `Still to add: ${c.missing.join(", ").toLowerCase()}` : "Great: your AI employees know your business.";
  }

  async function loadProfile(force) {
    const form = $("gbTrainForm");
    if (!form || (loaded && !force)) return;
    try {
      const r = await fetch("/api/business-profile");
      const data = await r.json();
      if (!r.ok) throw new Error(data.detail || "Couldn't load your profile.");
      const p = data.profile;
      form.querySelectorAll("[name]").forEach((el) => { el.value = p[el.name] || ""; });
      const list = $("gbFaqList");
      list.replaceChildren(...(p.faqs.length ? p.faqs : [{ q: "", a: "" }]).map((f) => faqRow(f.q, f.a)));
      if (!canEdit()) form.querySelectorAll("input, textarea, button.gb-faq-del").forEach((el) => { el.disabled = true; });
      updateAddButton();
      showCompleteness(data.completeness);
      loaded = true;
    } catch (e) {
      $("gbTrainPercent").textContent = e.message;
    }
  }

  async function saveProfile(e) {
    e.preventDefault();
    const form = $("gbTrainForm"), btn = $("gbTrainSave"), status = $("gbTrainStatus");
    const body = {};
    form.querySelectorAll("[name]").forEach((el) => { body[el.name] = el.value.trim(); });
    body.faqs = [...document.querySelectorAll(".gb-faq-row")].map((row) => ({
      q: row.querySelector(".gb-faq-q").value.trim(), a: row.querySelector(".gb-faq-a").value.trim() }));
    const half = body.faqs.find((f) => (f.q && !f.a) || (!f.q && f.a));
    if (half) { status.textContent = "Each question needs an answer (or remove it)."; status.className = "warn"; return; }
    body.faqs = body.faqs.filter((f) => f.q && f.a);
    btn.disabled = true;
    status.textContent = "Saving…"; status.className = "";
    try {
      const r = await fetch("/api/business-profile", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.detail || "Couldn't save. Please try again.");
      showCompleteness(data.completeness);
      status.textContent = "Saved. Your AI employees use this from the next call."; status.className = "ok";
    } catch (err) {
      status.textContent = err.message; status.className = "warn";
    } finally { btn.disabled = false; }
  }

  // ---------------------------------------------------------------- Create AI employee
  async function createEmployee(e) {
    if (e) e.preventDefault();
    const err = $("neErr"), btn = $("neSave");
    const fail = (m, id) => { err.textContent = m; err.style.display = "block"; if (id) $(id).focus(); };
    err.style.display = "none";
    const name = $("neName").value.trim();
    if (name.length < 2) return fail("Please give her a name.", "neName");
    btn.disabled = true;
    try {
      const r = await fetch("/api/employees", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, role: $("neRole").value.trim() || "Sales Executive", language: $("neLanguage").value,
                               greeting: $("neGreeting").value.trim(), calling_objective: $("neGoal").value.trim(),
                               system_prompt: $("neInstructions").value.trim() }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.detail || "Couldn't create the AI employee.");
      if ($("neLive").checked) {
        const a = await fetch(`/api/employees/${data.employee_id}/activate`, { method: "POST" });
        if (!a.ok) { const d = await a.json().catch(() => ({})); throw new Error(d.detail || "Created, but couldn't make her live."); }
      }
      $("gbNewEmpForm").reset();
      await refreshEmployeeLists();
      window.switchCrmView("employees");
    } catch (ex) { fail(ex.message); } finally { btn.disabled = false; }
  }

  async function refreshEmployeeLists() {
    try {
      const r = await fetch("/api/employees");
      const data = await r.json();
      const select = $("sandboxEmpSelect");
      if (select) {
        const live = data.active_employee && data.active_employee.status === "live" ? data.active_employee.id : null;
        select.replaceChildren(...(data.employees || []).map((emp) => {
          const o = document.createElement("option");
          o.value = emp.id;
          o.textContent = `${emp.name}${emp.id === live ? " (live)" : ""}`;
          return o;
        }));
        if (live) select.value = live;
      }
      if (window.loadEmployeesView) window.loadEmployeesView();
    } catch (_) { /* the lists stay as they were */ }
  }

  // ---------------------------------------------------------------- Talk to an employee (real call)
  let talk = null;

  function bubble(who, text, kind) {
    const box = $("sandboxTranscriptBox");
    if (!box) return;
    if (box.dataset.started !== "yes") { box.replaceChildren(); box.dataset.started = "yes"; }
    const div = document.createElement("div");
    div.className = `gb-talk-bubble ${kind}`;
    const strong = document.createElement("strong");
    strong.textContent = who + ": ";
    div.append(strong, document.createTextNode(text));
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }

  function setMic(active) {
    const btn = $("sandboxMicBtn");
    if (!btn) return;
    btn.classList.toggle("gb-mic-live", active);
    btn.textContent = active ? "⏹️" : "🎙️";
    btn.title = active ? "End the test call" : "Start a test call";
  }

  async function toggleTalk() {
    const status = $("sandboxStatusText");
    if (talk && talk.isCallActive) { await talk.endCall(true); return; }
    if (talk) return; // still connecting
    if (typeof window.PipecatCallClient !== "function") { status.textContent = "Voice calls aren't available in this browser."; return; }
    const select = $("sandboxEmpSelect");
    const employeeId = select && select.value ? Number(select.value) : null;
    if (!employeeId) { status.textContent = "Create an AI employee first (My Employees → Create AI Employee)."; return; }
    const box = $("sandboxTranscriptBox");
    if (box) box.dataset.started = "no";
    talk = new window.PipecatCallClient();
    talk.onStatusChange = (text) => { status.textContent = text; };
    talk.onTranscript = (sender, text, type) => bubble(type === "ai" ? (select.selectedOptions[0]?.textContent || "AI employee") : "You", text, type);
    talk.onCallEnd = () => { setMic(false); talk = null; if (!/limit|live|suspended|sign/i.test(status.textContent)) status.textContent = "Call ended · ready to test again"; };
    setMic(true);
    await talk.startCall(null, null, { employeeId });
    if (talk && !talk.isCallActive && !talk.pc) { setMic(false); talk = null; }
  }

  // ---------------------------------------------------------------- wiring
  document.addEventListener("DOMContentLoaded", () => {
    const form = $("gbTrainForm");
    if (form) form.addEventListener("submit", saveProfile);
    const add = $("gbFaqAdd");
    if (add) add.addEventListener("click", () => { $("gbFaqList").appendChild(faqRow()); updateAddButton(); });
    const ne = $("gbNewEmpForm");
    if (ne) ne.addEventListener("submit", createEmployee);
    window.deployNewEmployee = createEmployee;
    window.toggleSandboxVoice = toggleTalk;

    const original = window.switchCrmView;
    if (typeof original === "function") {
      window.switchCrmView = function (view, ...rest) {
        const result = original.call(this, view, ...rest);
        if (view === "trainEmployees" || view === "training") loadProfile();
        if (view === "talkEmployee") refreshEmployeeLists();
        return result;
      };
      Object.assign(window.switchCrmView, original);
    }
    if (location.hash === "#trainEmployees") loadProfile();
  });
})();

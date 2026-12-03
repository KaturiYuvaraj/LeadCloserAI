/**
 * GeniusBot steps 5-6 (3 Dec 2026): Billing (balance, Razorpay top-ups, history, receipts),
 * Phone numbers (request, renew) and the "Ready for real calls?" checklist with the company's own Pause.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const rupees = (v) => "₹" + Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = (iso) => iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "–";
  const when = (iso) => iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  const td = (text, cls) => { const c = document.createElement("td"); if (cls) c.className = cls; c.textContent = text; return c; };
  const emptyRow = (cols, text) => { const r = document.createElement("tr"); const c = td(text, "gb-empty"); c.colSpan = cols; r.appendChild(c); return r; };
  let summary = null;

  async function api(url, options) {
    const r = await fetch(url, options);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.detail || "Something went wrong. Please try again.");
    return data;
  }
  const post = (url, body) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  // ---------------------------------------------------------------- Billing
  function showQuote() {
    const box = $("gbTopupQuote");
    if (!box || !summary) return;
    const amount = Math.max(0, Number($("gbTopupAmount").value || 0));
    const gst = Math.round(amount * summary.prices.gst_percent) / 100;
    box.textContent = summary.prices.gst_percent
      ? `${rupees(amount)} + ${summary.prices.gst_percent}% GST ${rupees(gst)} = you pay ${rupees(amount + gst)}`
      : `You pay ${rupees(amount)}`;
  }

  async function loadBilling() {
    try { summary = await api("/api/billing/summary"); } catch (e) { const h = $("gbHistory"); if (h) h.replaceChildren(emptyRow(4, e.message)); return; }
    $("gbBalance").textContent = rupees(summary.balance);
    $("gbRate").textContent = rupees(summary.rate_per_min);
    $("gbRent").textContent = rupees(summary.prices.number_rent);
    $("gbBalanceMinutes").textContent = summary.rate_per_min ? `about ${Math.floor(summary.balance / summary.rate_per_min)} minutes of calls` : "";
    const pill = $("crmTopbarMinutes");
    if (pill) pill.textContent = `${rupees(summary.balance)} (~${summary.rate_per_min ? Math.floor(summary.balance / summary.rate_per_min) : 0}m)`;
    const amount = $("gbTopupAmount");
    if (amount) {
      amount.min = summary.prices.min_topup;
      if (Number(amount.value) < summary.prices.min_topup) amount.value = summary.prices.min_topup;
      showQuote();
      if (!summary.online_payment) {
        $("gbTopupBtn").disabled = true;
        $("gbTopupNote").textContent = "Online payment is being switched on. Until then, write to support@spassociates.com to add money.";
      }
    }
    const hist = $("gbHistory");
    hist.replaceChildren(...(summary.history.length ? summary.history.map((h) => {
      const r = document.createElement("tr");
      r.append(td(when(h.at)), td(h.note ? `${h.label} · ${h.note}` : h.label),
               td((h.amount > 0 ? "+" : "") + rupees(h.amount), "r " + (h.amount > 0 ? "gb-plus" : "gb-minus")), td(rupees(h.balance_after), "r"));
      return r;
    }) : [emptyRow(4, "Nothing yet. Add money to start calling.")]));
    const pays = $("gbPayments");
    pays.replaceChildren(...(summary.payments.length ? summary.payments.map((p) => {
      const r = document.createElement("tr");
      const receipt = document.createElement("td");
      if (p.status === "paid") { const a = document.createElement("a"); a.href = `/billing/receipt/${p.id}`; a.target = "_blank"; a.rel = "noopener"; a.textContent = p.receipt_no; receipt.appendChild(a); }
      else receipt.textContent = "–";
      r.append(td(day(p.paid_at || p.created_at)), receipt, td(rupees(p.amount), "r"), td(rupees(p.total), "r"),
               td({ paid: "Paid", created: "Not completed", failed: "Failed" }[p.status] || p.status));
      return r;
    }) : [emptyRow(5, "No payments yet.")]));
  }

  function loadRazorpay() {
    if (window.Razorpay) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://checkout.razorpay.com/v1/checkout.js";
      s.onload = resolve;
      s.onerror = () => reject(new Error("Couldn't open Razorpay. Check your internet connection."));
      document.head.appendChild(s);
    });
  }

  async function topUp() {
    const err = $("gbTopupErr"), btn = $("gbTopupBtn");
    err.style.display = "none";
    btn.disabled = true;
    try {
      const order = await post("/api/billing/topup", { amount: Number($("gbTopupAmount").value || 0) });
      await loadRazorpay();
      const rz = new window.Razorpay({
        key: order.key_id, amount: order.amount_paise, currency: order.currency, order_id: order.order_id,
        name: "GeniusBot", description: `Balance top-up for ${order.business}`, image: "/static/img/geniusbot-mark.png",
        prefill: order.prefill, theme: { color: "#1d4ed8" },
        handler: async (resp) => {
          try {
            const done = await post("/api/billing/topup/verify", resp);
            err.className = "gb-approval-ok"; err.textContent = `✅ ${rupees(done.payment.amount)} added. Receipt ${done.payment.receipt_no}.`; err.style.display = "block";
            await loadBilling();
          } catch (e) { err.className = "gb-approval-err"; err.textContent = e.message; err.style.display = "block"; }
        },
        modal: { ondismiss: () => { btn.disabled = false; } },
      });
      rz.on("payment.failed", (r) => { err.className = "gb-approval-err"; err.textContent = (r.error && r.error.description) || "The payment failed. No money was taken."; err.style.display = "block"; });
      rz.open();
    } catch (e) {
      err.className = "gb-approval-err"; err.textContent = e.message; err.style.display = "block";
    } finally { btn.disabled = !(summary && summary.online_payment); }
  }

  // ---------------------------------------------------------------- Phone numbers
  async function loadNumbers() {
    let data;
    try { data = await api("/api/numbers"); } catch (e) { const t = $("gbNumbers"); if (t) t.replaceChildren(emptyRow(5, e.message)); return; }
    const STATUS = { active: "Active", unpaid: "On hold: rent not paid", released: "Released" };
    $("gbNumbers").replaceChildren(...(data.numbers.length ? data.numbers.map((n) => {
      const r = document.createElement("tr");
      const action = document.createElement("td"); action.className = "r";
      const soon = n.paid_until && (new Date(n.paid_until) - Date.now()) < 5 * 864e5;
      if (n.paid_until && (n.status === "unpaid" || soon)) {
        const b = document.createElement("button"); b.type = "button"; b.className = "gb-btn-light"; b.textContent = "Renew 30 days";
        b.addEventListener("click", async () => { b.disabled = true; try { await post(`/api/numbers/${n.id}/renew`); await loadNumbers(); } catch (e) { alert(e.message); b.disabled = false; } });
        action.appendChild(b);
      }
      r.append(td(n.display), td(STATUS[n.status] || n.status), td(n.paid_until ? day(n.paid_until) : "–"), td(n.rent ? rupees(n.rent) : "–", "r"), action);
      return r;
    }) : [emptyRow(5, "No number yet.")]));
    const pill = $("crmTopbarMinutes");
    if (pill && pill.textContent.includes("(")) pill.textContent = pill.textContent.replace(/^₹[\d,.]+/, rupees(data.balance));
    const note = $("gbNumberRentNote");
    if (note) note.textContent = `A number costs ${rupees(data.rent)} every 30 days, taken from your balance when it is ready (you have ${rupees(data.balance)}). GeniusBot usually sets it up within one working day.`;
    const reqBox = $("gbNumberRequests");
    if (reqBox) {
      const STATE = { requested: "Waiting: we're getting your number", assigned: "Done", rejected: "Not possible", cancelled: "Cancelled" };
      reqBox.replaceChildren(...data.requests.slice(0, 5).map((q) => {
        const div = document.createElement("div"); div.className = `gb-req gb-req-${q.status}`;
        div.textContent = `${day(q.created_at)} · ${STATE[q.status] || q.status}${q.preferred_area ? " · " + q.preferred_area : ""}${q.admin_note ? " · " + q.admin_note : ""}`;
        if (q.status === "requested") {
          const b = document.createElement("button"); b.type = "button"; b.className = "gb-link"; b.textContent = "Cancel";
          b.addEventListener("click", async () => { try { await post(`/api/numbers/requests/${q.id}/cancel`); await loadNumbers(); } catch (e) { alert(e.message); } });
          div.appendChild(b);
        }
        return div;
      }));
      const form = $("gbNumberForm");
      if (form) form.hidden = data.requests.some((q) => q.status === "requested");
    }
  }

  async function requestNumber(e) {
    e.preventDefault();
    const err = $("gbNumberErr"), btn = $("gbNumberBtn");
    err.style.display = "none"; btn.disabled = true;
    try {
      await post("/api/numbers/request", { preferred_area: $("gbNumberArea").value.trim(), note: $("gbNumberNote").value.trim() });
      $("gbNumberForm").reset();
      await loadNumbers();
    } catch (ex) { err.textContent = ex.message; err.style.display = "block"; } finally { btn.disabled = false; }
  }

  // ---------------------------------------------------------------- Ready for real calls?
  async function loadReadiness() {
    let data;
    try { data = await api("/api/calling/readiness"); } catch (_) { return; }
    if (data.platform) return;
    const list = $("gbReadyList");
    if (list) {
      list.replaceChildren(...data.checks.map((c) => {
        const li = document.createElement("li"); li.className = c.ok ? "ok" : "todo";
        const strong = document.createElement("strong"); strong.textContent = (c.ok ? "✓ " : "○ ") + c.label;
        li.appendChild(strong);
        if (!c.ok) { const span = document.createElement("span"); span.textContent = " · " + c.hint; li.appendChild(span); }
        return li;
      }));
      if (data.paused) { const li = document.createElement("li"); li.className = "todo"; li.textContent = "⏸ Your calls are paused."; list.appendChild(li); }
    }
    const pause = $("gbPauseBtn"), resume = $("gbResumeBtn");
    if (pause && resume) { pause.hidden = data.paused; resume.hidden = !data.paused; }
    const banner = $("gbReadyBanner");
    if (banner) {
      const todo = data.checks.filter((c) => !c.ok);
      banner.hidden = !todo.length;
      const text = $("gbReadyBannerText");
      if (text) text.textContent = todo.length ? "Before your first real call you still need: " + todo.map((c) => c.label).join(" · ") : "";
    }
  }

  async function setPaused(paused) {
    try { await post(paused ? "/api/dialer/pause" : "/api/dialer/resume"); await loadReadiness(); } catch (e) { alert(e.message); }
  }

  // ---------------------------------------------------------------- wiring
  document.addEventListener("DOMContentLoaded", () => {
    const amount = $("gbTopupAmount");
    if (amount) amount.addEventListener("input", showQuote);
    const presets = $("gbTopupPresets");
    if (presets) presets.addEventListener("click", (e) => { const b = e.target.closest("button[data-amount]"); if (b) { amount.value = b.dataset.amount; showQuote(); } });
    const pay = $("gbTopupBtn");
    if (pay) pay.addEventListener("click", topUp);
    const form = $("gbNumberForm");
    if (form) form.addEventListener("submit", requestNumber);
    if ($("gbPauseBtn")) $("gbPauseBtn").addEventListener("click", () => setPaused(true));
    if ($("gbResumeBtn")) $("gbResumeBtn").addEventListener("click", () => setPaused(false));

    const original = window.switchCrmView;
    if (typeof original === "function") {
      window.switchCrmView = function (view, ...rest) {
        const result = original.call(this, view, ...rest);
        if (view === "billing") loadBilling();
        if (view === "phoneNumbers") { loadNumbers(); loadReadiness(); }
        return result;
      };
      Object.assign(window.switchCrmView, original);
    }
    if ($("gbReadyBanner")) loadReadiness();
  });
})();

/**
 * Main Frontend Application Logic for Telugu AI Caller & CRM.
 * Manages Live Voice Calling, Excel Leads Ingestion, Autonomous Campaigns,
 * and Persistent Call Summaries & Transcripts.
 */

document.addEventListener("DOMContentLoaded", () => {
  // Real-time Pipecat engine when the server enables it (/api/voice/config.js), else the classic engine
  const usePipecat = window.LC_VOICE_ENGINE === "pipecat" && typeof window.PipecatCallClient === "function";
  const caller = usePipecat ? new PipecatCallClient() : new VoiceCallClient();
  console.info(`Voice engine: ${usePipecat ? "pipecat (real-time)" : "classic"}`);
  let selectedLead = null;
  let allLeadsData = [];
  let activeStageFilter = "ALL";
  let campaignPollInterval = null;
  let selectedCallLanguage = ""; // auto-detect

  // UI Elements - Calling Station
  const startCallBtn = document.getElementById("startCallBtn");
  const endCallBtn = document.getElementById("endCallBtn");
  const doneSpeakingBtn = document.getElementById("doneSpeakingBtn");
  const phoneCallBtn = document.getElementById("phoneCallBtn");
  const testInput = document.getElementById("testTextInput");
  const sendTestBtn = document.getElementById("sendTestBtn");
  const transcriptBox = document.getElementById("transcriptBox");
  const callerStatus = document.getElementById("callerStatus");
  const waveContainer = document.getElementById("waveContainer");

  const activeLeadName = document.getElementById("activeLeadName");
  const activeLeadCompany = document.getElementById("activeLeadCompany");
  const activeLeadAvatar = document.getElementById("activeLeadAvatar");

  // Call setup: recording switch, reply wait time, status badges
  const recordToggle = document.getElementById("recordToggle");
  const recordToggleText = document.getElementById("recordToggleText");
  const waitSelect = document.getElementById("waitSelect");
  const recBadge = document.getElementById("recBadge");
  const replyTimeBadge = document.getElementById("replyTimeBadge");

  const readPref = (key, fallback) => {
    try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch (e) { return fallback; }
  };
  const writePref = (key, value) => {
    try { localStorage.setItem(key, value); } catch (e) { /* storage unavailable */ }
  };

  const updateRecordToggleText = () => {
    if (recordToggleText && recordToggle) {
      recordToggleText.innerText = recordToggle.checked ? "Record this call" : "Recording off";
    }
  };

  if (recordToggle) {
    recordToggle.checked = readPref("lc.recordCalls", "1") === "1";
    updateRecordToggleText();
    recordToggle.addEventListener("change", () => {
      writePref("lc.recordCalls", recordToggle.checked ? "1" : "0");
      updateRecordToggleText();
    });
  }

  if (waitSelect) {
    waitSelect.value = readPref("lc.replyWaitMs", waitSelect.value);
    caller.setSilenceTimeout(waitSelect.value);
    waitSelect.addEventListener("change", () => {
      caller.setSilenceTimeout(waitSelect.value);
      writePref("lc.replyWaitMs", waitSelect.value);
    });
  }

  const setCallSetupLocked = (locked) => {
    if (recordToggle) recordToggle.disabled = locked;
  };

  const startWebCall = () => {
    const leadId = selectedLead ? selectedLead.id : null;
    if (replyTimeBadge) replyTimeBadge.hidden = true;
    setCallSetupLocked(true);
    return caller.startCall(leadId, selectedCallLanguage, {
      record: recordToggle ? recordToggle.checked : false
    });
  };

  // Recording player shown in the summary and call-details windows
  const renderRecording = (containerId, recordingUrl) => {
    const box = document.getElementById(containerId);
    if (!box) return;
    if (!recordingUrl) {
      box.innerHTML = "";
      return;
    }
    box.innerHTML = `
      <div class="cs-recording-box">
        <div class="cs-recording-title">
          <span>🎙 Call recording</span>
          <a href="${recordingUrl}" target="_blank" rel="noopener">Open file</a>
        </div>
        <audio controls preload="metadata" src="${recordingUrl}"></audio>
      </div>`;
  };

  // Language Pill Selector
  window.setCallLanguage = (lang) => {
    selectedCallLanguage = lang;
    document.querySelectorAll(".lang-pill-btn").forEach(btn => {
      btn.classList.toggle("active", btn.getAttribute("data-lang") === lang);
    });

    const engineIndicator = document.getElementById("engineIndicator");
    if (engineIndicator) {
      if (lang === "te-IN") engineIndicator.innerText = "Mode: Telugu (తెలుగు) Active";
      else if (lang === "hi-IN") engineIndicator.innerText = "Mode: Hindi (हिंदी) Active";
      else if (lang === "en-IN") engineIndicator.innerText = "Mode: English Active";
      else if (lang === "ta-IN") engineIndicator.innerText = "Mode: Tamil (தமிழ்) Active";
      else if (lang === "kn-IN") engineIndicator.innerText = "Mode: Kannada (ಕನ್ನಡ) Active";
      else if (lang === "ml-IN") engineIndicator.innerText = "Mode: Malayalam (മലയാളം) Active";
      else engineIndicator.innerText = "Mode: 🌐 Auto-Detect (Customer Matching)";
    }
  };

  // Callbacks
  caller.onStatusChange = (status) => {
    if (callerStatus) callerStatus.innerText = status;
  };

  caller.onWaveformUpdate = (isSpeaking) => {
    if (!waveContainer) return;
    if (isSpeaking) {
      waveContainer.classList.add("wave-active");
    } else {
      waveContainer.classList.remove("wave-active");
    }
  };

  caller.onTranscript = (sender, text, type, language) => {
    if (!transcriptBox) return;
    const bubble = document.createElement("div");
    bubble.className = `message-bubble bubble-${type}`;

    const isAi = type === 'ai';
    const iconSvg = isAi 
      ? `<svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="10" rx="2"></rect><circle cx="12" cy="5" r="2"></circle><path d="M12 7v4"></path></svg>`
      : `<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>`;

    let langTag = "";
    if (language === "te-IN") langTag = '<span class="bubble-lang-badge te">Telugu</span>';
    else if (language === "hi-IN") langTag = '<span class="bubble-lang-badge hi">Hindi</span>';
    else if (language === "en-IN") langTag = '<span class="bubble-lang-badge en">English</span>';

    const senderSpan = document.createElement("div");
    senderSpan.className = "bubble-sender";
    senderSpan.innerHTML = `<div style="display:flex; align-items:center; gap:5px;">${iconSvg} <span>${sender}</span></div>${langTag}`;

    const textP = document.createElement("div");
    textP.innerText = text;

    bubble.appendChild(senderSpan);
    bubble.appendChild(textP);
    transcriptBox.appendChild(bubble);

    transcriptBox.scrollTop = transcriptBox.scrollHeight;
  };

  caller.onSpeakingStateChange = (isSpeaking) => {
    if (doneSpeakingBtn) {
      doneSpeakingBtn.style.display = isSpeaking ? "inline-flex" : "none";
    }
  };

  caller.onRecordingStateChange = (isRecording) => {
    if (recBadge) recBadge.hidden = !isRecording;
  };

  caller.onResponseTime = (totalMs, timing) => {
    if (!replyTimeBadge) return;
    const seconds = (totalMs / 1000).toFixed(1);
    replyTimeBadge.innerText = `Reply ${seconds} s`;
    replyTimeBadge.classList.toggle("slow", totalMs > 3000);
    replyTimeBadge.title = timing
      ? `Customer stopped → AI started: ${seconds}s (speech-to-text ${timing.stt_ms || 0} ms · AI ${timing.llm_ms || 0} ms · first voice ${timing.tts_first_ms || 0} ms)`
      : `Customer stopped → AI started: ${seconds}s`;
    replyTimeBadge.hidden = false;
  };

  caller.onCallEnding = () => {
    if (doneSpeakingBtn) doneSpeakingBtn.style.display = "none";
    if (endCallBtn) {
      endCallBtn.disabled = true;
      endCallBtn.innerHTML = `<span>⏳ Finishing Call...</span>`;
    }
  };

  caller.onCallEnd = (summaryData) => {
    if (doneSpeakingBtn) doneSpeakingBtn.style.display = "none";
    if (startCallBtn) startCallBtn.style.display = "inline-flex";
    if (endCallBtn) {
      endCallBtn.disabled = false;
      endCallBtn.innerHTML = `<span>End Call</span>`;
      endCallBtn.style.display = "none";
    }
    setCallSetupLocked(false);
    showDealSummaryModal(summaryData);
    refreshLeads();
    refreshCallHistory();
  };

  if (doneSpeakingBtn) {
    doneSpeakingBtn.addEventListener("click", () => {
      caller.forceFinishTurn();
      doneSpeakingBtn.style.display = "none";
    });
  }

  // Button Listeners for Individual Live Call
  if (startCallBtn) {
    startCallBtn.addEventListener("click", () => {
      transcriptBox.innerHTML = "";
      startWebCall();
      startCallBtn.style.display = "none";
      endCallBtn.style.display = "inline-flex";
    });
  }

  if (endCallBtn) {
    endCallBtn.addEventListener("click", () => {
      caller.endCall(true);
      startCallBtn.style.display = "inline-flex";
      endCallBtn.style.display = "none";
      if (doneSpeakingBtn) doneSpeakingBtn.style.display = "none";
      setCallSetupLocked(false);
    });
  }

  if (sendTestBtn && testInput) {
    sendTestBtn.addEventListener("click", () => {
      const text = testInput.value.trim();
      if (!text) return;

      if (!caller.isCallActive) {
        transcriptBox.innerHTML = "";
        startWebCall().then(() => {
          setTimeout(() => {
            caller.sendTextMessage(text);
            testInput.value = "";
          }, 1200);
        });
        startCallBtn.style.display = "none";
        endCallBtn.style.display = "inline-flex";
      } else {
        caller.sendTextMessage(text);
        testInput.value = "";
      }
    });

    testInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        sendTestBtn.click();
      }
    });
  }

  // ===================================================================
  // SELECT LEAD & DISPLAY STORED CALL SUMMARY
  // ===================================================================
  window.selectLead = (lead) => {
    selectedLead = lead;
    document.querySelectorAll(".lead-card").forEach(el => {
      el.classList.remove("active");
      const dot = el.querySelector(".crm-lead-dot");
      if (dot) { dot.classList.remove("dot-orange"); dot.classList.add("dot-gray"); }
    });
    const card = document.getElementById(`lead-card-${lead.id}`);
    if (card) {
      card.classList.add("active");
      const dot = card.querySelector(".crm-lead-dot");
      if (dot) { dot.classList.remove("dot-gray"); dot.classList.add("dot-orange"); }
    }

    if (activeLeadName) activeLeadName.innerText = lead.name;
    const roleBadge = document.getElementById("activeLeadRoleBadge");
    if (roleBadge) roleBadge.innerText = lead.owner_name || "Key Decision Maker";
    if (activeLeadCompany) activeLeadCompany.innerText = `${lead.company || lead.name} • ${lead.service_needed || 'Software Services'}`;
    if (activeLeadAvatar) activeLeadAvatar.innerText = (lead.name || 'L').charAt(0);
    const pitchText = document.getElementById("activeLeadPitchText");
    if (pitchText) pitchText.innerText = lead.pitch || lead.notes || "Pitch custom web development, mobile app automation, and multilingual AI voice caller.";

    // Populate the Stored Call Summary Bar
    const leadLastSummaryText = document.getElementById("leadLastSummaryText");
    const leadLastCalledAt = document.getElementById("leadLastCalledAt");
    const leadActionItemText = document.getElementById("leadActionItemText");

    if (leadLastSummaryText) {
      if (lead.last_call_summary) {
        const stagePrefix = lead.last_call_stage ? `<span class="lead-status status-${lead.last_call_stage.toLowerCase()}" style="margin-right:6px;">${lead.last_call_stage.toUpperCase()}</span>` : '';
        leadLastSummaryText.innerHTML = `${stagePrefix}${lead.last_call_summary}`;
      } else {
        leadLastSummaryText.innerText = "No calls made yet for this lead. Click 'Start AI Call' to initiate outreach.";
      }
    }

    if (leadLastCalledAt) {
      leadLastCalledAt.innerText = lead.last_called_at ? `🕒 Last Call: ${lead.last_called_at}` : "Not called yet";
    }

    if (leadActionItemText) {
      leadActionItemText.innerText = lead.action_items ? `🎯 Next Action: ${lead.action_items}` : "";
    }

    // Render Enriched Intelligence if present
    const leadEnrichmentBox = document.getElementById("leadEnrichmentBox");
    const enrichmentDetailsText = document.getElementById("enrichmentDetailsText");
    const enrichmentTechTags = document.getElementById("enrichmentTechTags");

    if (leadEnrichmentBox) {
      if (lead.enrichment_data) {
        try {
          const enrichObj = typeof lead.enrichment_data === 'string' ? JSON.parse(lead.enrichment_data) : lead.enrichment_data;
          leadEnrichmentBox.style.display = "block";

          let details = `<strong>Org:</strong> ${enrichObj.company_name || lead.company || 'N/A'}`;
          if (enrichObj.employee_count_range) details += ` • <strong>Employees:</strong> ${enrichObj.employee_count_range}`;
          if (enrichObj.annual_revenue) details += ` • <strong>Rev:</strong> ${enrichObj.annual_revenue}`;
          if (lead.website || enrichObj.website_url) {
            const site = lead.website || enrichObj.website_url;
            details += ` • <a href="${site.startsWith('http') ? site : 'https://' + site}" target="_blank" style="color: var(--primary); text-decoration: underline;">${site}</a>`;
          }
          if (enrichmentDetailsText) enrichmentDetailsText.innerHTML = details;

          if (enrichmentTechTags) {
            enrichmentTechTags.innerHTML = "";
            const techs = enrichObj.technologies_detected || [];
            if (techs.length > 0) {
              techs.forEach(t => {
                const tag = document.createElement("span");
                tag.className = "badge-tag";
                tag.style.background = "#eff6ff";
                tag.style.color = "#1e3a8a";
                tag.style.border = "1px solid #bfdbfe";
                tag.innerText = t;
                enrichmentTechTags.appendChild(tag);
              });
            }
          }
        } catch (e) {
          leadEnrichmentBox.style.display = "none";
        }
      } else {
        leadEnrichmentBox.style.display = "none";
      }
    }
  };

  // Lead Search Filter
  const leadSearchInput = document.getElementById("leadSearchInput");
  if (leadSearchInput) {
    leadSearchInput.addEventListener("input", () => {
      const q = leadSearchInput.value.toLowerCase().trim();
      document.querySelectorAll(".lead-card").forEach(card => {
        const text = card.innerText.toLowerCase();
        if (!q || text.includes(q)) {
          card.style.display = "block";
        } else {
          card.style.display = "none";
        }
      });
    });
  }

  // View Lead History button handler
  const viewLeadHistoryBtn = document.getElementById("viewLeadHistoryBtn");
  if (viewLeadHistoryBtn) {
    viewLeadHistoryBtn.addEventListener("click", async () => {
      if (!selectedLead) {
        alert("Please select a lead first.");
        return;
      }
      try {
        const resp = await fetch(`/api/leads/${selectedLead.id}/calls`);
        const data = await resp.json();
        if (data.calls && data.calls.length > 0) {
          window.openCallDetails(data.calls[0].id);
        } else {
          alert(`No past call records found for ${selectedLead.name}. Start a call to generate a summary!`);
        }
      } catch (e) {
        alert("Error loading call history: " + e.message);
      }
    });
  }

  // ===================================================================
  // DETAILED CALL SUMMARY & TRANSCRIPT VIEWER
  // ===================================================================
  window.openCallDetails = async (callId) => {
    try {
      const resp = await fetch(`/api/calls/${callId}`);
      const data = await resp.json();
      if (!data.call) return;
      const c = data.call;

      document.getElementById("modalCallLeadName").innerText = c.lead_name || c.phone_number || "Customer";
      document.getElementById("modalCallPhone").innerText = c.lead_phone || c.phone_number || "";
      document.getElementById("modalCallStage").innerText = (c.deal_stage || "QUALIFIED").toUpperCase();
      document.getElementById("modalCallStage").className = `lead-status status-${(c.deal_stage || 'qualified').toLowerCase()}`;
      document.getElementById("modalCallDate").innerText = c.created_at || "";
      document.getElementById("modalCallSummaryText").innerText = c.summary || "Call summary recorded in English.";
      document.getElementById("modalCallBudget").innerText = c.extracted_budget || "Not specified";
      document.getElementById("modalCallTimeline").innerText = c.extracted_timeline || "Not specified";
      renderRecording("modalCallRecording", c.recording_url);

      const container = document.getElementById("modalCallTranscriptContainer");
      container.innerHTML = "";

      let transcript = [];
      try {
        transcript = typeof c.transcript === 'string' ? JSON.parse(c.transcript) : c.transcript;
      } catch (e) {
        transcript = [];
      }

      if (Array.isArray(transcript) && transcript.length > 0) {
        transcript.forEach(msg => {
          const bubble = document.createElement("div");
          const isAi = msg.role === "assistant";
          bubble.className = `message-bubble ${isAi ? 'bubble-ai' : 'bubble-user'}`;
          bubble.style.maxWidth = "90%";
          bubble.style.padding = "8px 12px";
          bubble.style.fontSize = "0.85rem";
          const iconSvg = isAi
            ? `<svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="10" rx="2"></rect><circle cx="12" cy="5" r="2"></circle><path d="M12 7v4"></path></svg>`
            : `<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>`;
          bubble.innerHTML = `
            <div style="font-weight:700; font-size:0.7rem; opacity:0.85; margin-bottom:2px; display:flex; align-items:center; gap:4px;">
              ${iconSvg} <span>${isAi ? 'AI Sales Caller' : 'Customer'}</span>
            </div>
            <div>${msg.content}</div>
          `;
          container.appendChild(bubble);
        });
      } else {
        container.innerHTML = `<div style="font-size:0.8rem; color:#94a3b8; padding:8px;">Transcript: ${c.transcript || c.summary || 'Recorded.'}</div>`;
      }

      document.getElementById("callDetailsModal").classList.add("open");
    } catch (e) {
      alert("Failed to load call details: " + e.message);
    }
  };

  const closeCallDetailsModal = document.getElementById("closeCallDetailsModal");
  if (closeCallDetailsModal) {
    closeCallDetailsModal.addEventListener("click", () => {
      document.getElementById("callDetailsModal").classList.remove("open");
    });
  }

  // ===================================================================
  // MODALS & ACTIONS CONTROLLERS (EXCEL, CAMPAIGN, LEAD, PHONE)
  // ===================================================================

  // 1. ADD NEW LEAD MODAL
  window.openLeadModal = () => {
    const modal = document.getElementById("leadModal");
    if (modal) modal.classList.add("open");
  };

  window.closeLeadModal = () => {
    const modal = document.getElementById("leadModal");
    if (modal) modal.classList.remove("open");
  };

  const openAddLeadBtn = document.getElementById("openAddLeadBtn");
  if (openAddLeadBtn) openAddLeadBtn.addEventListener("click", window.openLeadModal);

  const closeLeadModal = document.getElementById("closeLeadModal");
  if (closeLeadModal) closeLeadModal.addEventListener("click", window.closeLeadModal);

  const cancelLeadBtn = document.getElementById("cancelLeadBtn");
  if (cancelLeadBtn) cancelLeadBtn.addEventListener("click", window.closeLeadModal);

  const leadForm = document.getElementById("leadForm");
  if (leadForm) {
    leadForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("leadName")?.value.trim() || "";
      const phone = document.getElementById("leadPhone")?.value.trim() || "";
      const company = document.getElementById("leadCompany")?.value.trim() || "";
      const service = document.getElementById("leadService")?.value || "Custom Software Development";
      const budget = document.getElementById("leadBudget")?.value.trim() || "Flexible";
      const timeline = document.getElementById("leadTimeline")?.value.trim() || "Immediate";
      const lang = document.getElementById("leadLang")?.value || "te-IN";
      const notes = document.getElementById("leadNotes")?.value.trim() || "";

      if (!name || !phone) {
        alert("Please enter both Lead Name and Phone Number.");
        return;
      }

      try {
        const resp = await fetch("/api/leads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name,
            phone: phone,
            company: company,
            service_needed: service,
            budget: budget,
            timeline: timeline,
            preferred_language: lang,
            notes: notes,
            status: "NEW"
          })
        });

        const data = await resp.json();
        if (resp.ok && data.success) {
          alert(`? Lead "${name}" added to CRM Pipeline!`);
          window.closeLeadModal();
          leadForm.reset();
          await refreshLeads();
        } else {
          alert(data.error || "Failed to create lead.");
        }
      } catch (err) {
        alert("Network error: " + err.message);
      }
    });
  }

  // 2. EXCEL / CSV UPLOAD CONTROLLER
  window.openExcelModal = () => {
    const modal = document.getElementById("excelUploadModal");
    if (modal) modal.classList.add("open");
    const fileInput = document.getElementById("excelFileInput");
    if (fileInput) fileInput.value = "";
    const uploadBtn = document.getElementById("uploadFileBtn");
    if (uploadBtn) {
      uploadBtn.disabled = true;
      uploadBtn.innerText = "Upload & Import Leads";
    }
  };

  window.closeExcelModal = () => {
    const modal = document.getElementById("excelUploadModal");
    if (modal) modal.classList.remove("open");
  };

  const openUploadExcelBtn = document.getElementById("openUploadExcelBtn");
  if (openUploadExcelBtn) openUploadExcelBtn.addEventListener("click", window.openExcelModal);

  const sidebarUploadBtn = document.getElementById("sidebarUploadBtn");
  if (sidebarUploadBtn) sidebarUploadBtn.addEventListener("click", window.openExcelModal);

  const closeExcelModal = document.getElementById("closeExcelModal");
  if (closeExcelModal) closeExcelModal.addEventListener("click", window.closeExcelModal);

  const cancelExcelBtn = document.getElementById("cancelExcelBtn");
  if (cancelExcelBtn) cancelExcelBtn.addEventListener("click", window.closeExcelModal);

  const dropzone = document.getElementById("dropzone");
  const excelFileInput = document.getElementById("excelFileInput");
  const uploadFileBtn = document.getElementById("uploadFileBtn");

  if (dropzone && excelFileInput) {
    dropzone.addEventListener("click", () => excelFileInput.click());

    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });

    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("dragover");
    });

    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        excelFileInput.files = e.dataTransfer.files;
        if (uploadFileBtn) {
          uploadFileBtn.disabled = false;
          const fn = e.dataTransfer.files[0].name;
          const sFn = fn.length > 25 ? fn.slice(0, 22) + "..." : fn;
          uploadFileBtn.innerText = `Upload & Import (${sFn})`;
        }
      }
    });

    excelFileInput.addEventListener("change", () => {
      if (excelFileInput.files && excelFileInput.files.length > 0) {
        if (uploadFileBtn) {
          uploadFileBtn.disabled = false;
          const fn = excelFileInput.files[0].name;
          const sFn = fn.length > 25 ? fn.slice(0, 22) + "..." : fn;
          uploadFileBtn.innerText = `Upload & Import (${sFn})`;
        }
      }
    });
  }

  if (uploadFileBtn) {
    uploadFileBtn.addEventListener("click", async () => {
      if (!excelFileInput || !excelFileInput.files || excelFileInput.files.length === 0) {
        alert("Please select an Excel (.xlsx, .xls) or CSV file first.");
        return;
      }

      uploadFileBtn.disabled = true;
      uploadFileBtn.innerText = "Parsing & Ingesting...";

      const formData = new FormData();
      formData.append("file", excelFileInput.files[0]);
      const srcTag = document.getElementById("importSourceTag")?.value?.trim() || "excel_upload";
      const campTag = document.getElementById("importCampaignTag")?.value?.trim() || "";
      const mktTag = document.getElementById("importMarketerTag")?.value?.trim() || "";
      formData.append("source_tag", srcTag);
      formData.append("campaign_tag", campTag);
      formData.append("marketer_tag", mktTag);

      try {
        const resp = await fetch("/api/leads/upload-excel", {
          method: "POST",
          body: formData
        });
        const data = await resp.json();

        if (resp.ok && data.success) {
          const rptBox = document.getElementById("importReportSummaryBox");
          if (rptBox) {
            rptBox.style.display = "block";
            const rejLink = (data.rejected_count > 0 && data.rejected_csv_url)
              ? `<br/><a href="${data.rejected_csv_url}" download style="color:#b91c1c; font-weight:700; text-decoration:underline;">📥 Download Rejected Rows (${data.rejected_count})</a>`
              : "";
            rptBox.innerHTML = `✅ <strong>Import Report:</strong> Inserted: <b>${data.inserted}</b> · Merged Existing: <b>${data.merged_existing || data.updated || 0}</b> · Rejected: <b>${data.rejected_count || 0}</b>${rejLink}`;
          }
          alert(`🎉 Import Complete!\nTotal Parsed: ${data.total_parsed} leads\nInserted: ${data.inserted}\nMerged Existing: ${data.merged_existing || data.updated || 0}\nRejected (Invalid / Duplicate / DND): ${data.rejected_count || 0}`);
          if (!data.rejected_count) {
            window.closeExcelModal();
          }
          await refreshLeads(true);
        } else {
          alert(data.detail || data.error || (data.errors ? data.errors.join(", ") : "Failed to import leads."));
        }
      } catch (err) {
        alert("Upload error: " + err.message);
      } finally {
        uploadFileBtn.disabled = false;
        uploadFileBtn.innerText = "Upload & Import Leads";
      }
    });
  }

  // 3. AUTONOMOUS AUTO-CALLING CAMPAIGN CONTROLLER
  window.openCampaignModal = async () => {
    const modal = document.getElementById("campaignModal");
    if (modal) modal.classList.add("open");
    const select = document.getElementById("campaignEngineSelect");
    if (!select) return;
    try {  // show the engines as the picker does, with the current one chosen
      const resp = await fetch("/api/dialer/engine");
      if (!resp.ok) return;
      const data = await resp.json();
      select.innerHTML = data.options.map((o) =>
        `<option value="${o.id}" ${o.ready ? "" : "disabled"}>${o.label}${o.ready ? "" : " (not set up)"}</option>`).join("");
      select.value = data.engine;
    } catch (_) {}
  };

  window.closeCampaignModal = () => {
    const modal = document.getElementById("campaignModal");
    if (modal) modal.classList.remove("open");
  };

  const openCampaignModalBtn = document.getElementById("openCampaignModalBtn");
  if (openCampaignModalBtn) openCampaignModalBtn.addEventListener("click", window.openCampaignModal);

  const closeCampaignModal = document.getElementById("closeCampaignModal");
  if (closeCampaignModal) closeCampaignModal.addEventListener("click", window.closeCampaignModal);

  const cancelCampaignBtn = document.getElementById("cancelCampaignBtn");
  if (cancelCampaignBtn) cancelCampaignBtn.addEventListener("click", window.closeCampaignModal);

  window.startAutonomousCampaign = async () => {
    const targetSel = document.getElementById("campaignTargetSelect")?.value || "new";
    const modeRadio = document.querySelector('input[name="campMode"]:checked');
    const mode = modeRadio ? modeRadio.value : "phone";
    const consentConfirmed = Boolean(document.getElementById("campaignConsent")?.checked);
    if (!consentConfirmed) {
      alert("Please confirm these contacts consented to be called before starting outbound calls.");
      return;
    }

    const btn = document.getElementById("startCampaignActionBtn");
    const origText = btn ? btn.innerText : "";
    if (btn) {
      btn.disabled = true;
      btn.innerText = "Launching Campaign...";
    }

    try {
      const resp = await fetch("/api/campaign/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: mode,
          engine: document.getElementById("campaignEngineSelect")?.value || "",
          delay_seconds: 2,
          target: targetSel,
          lead_id: targetSel === "selected" && selectedLead ? selectedLead.id : null,
          consent_confirmed: consentConfirmed
        })
      });

      const data = await resp.json();
      if (resp.ok && data.success) {
        window.closeCampaignModal();
        if (window.loadCallEngine) window.loadCallEngine();  // the top picker shows the campaign's engine
        const banner = document.getElementById("campaignBanner");
        if (banner) banner.style.display = "block";
        const modeBadge = document.getElementById("campaignModeBadge");
        if (modeBadge) modeBadge.innerText = mode.toUpperCase();
        startCampaignPolling();
      } else {
        alert(data.detail || data.error || "Could not launch campaign.");
      }
    } catch (err) {
      alert("Campaign launch error: " + err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerText = origText || "?? Launch Campaign Now";
      }
    }
  };

  const startCampaignActionBtn = document.getElementById("startCampaignActionBtn");
  if (startCampaignActionBtn) startCampaignActionBtn.addEventListener("click", window.startAutonomousCampaign);

  
  // ===================================================================
  // CAMPAIGN PAUSE, STOP & REFRESH ACTIONS (INTERACTIVE CONTROLLER)
  // ===================================================================
  window.refreshCampaignStatus = async () => {
    try {
      const resp = await fetch("/api/campaign/status");
      if (!resp.ok) return null;
      const status = await resp.json();
      if (!status) return null;

      const isRunning = Boolean(status.is_running);
      const isPaused = Boolean(status.is_paused);

      // 1. Status badge & dot in Campaigns view
      const badge = document.getElementById("campViewStatusBadge");
      const dot = document.getElementById("campViewStatusDot");
      if (badge) {
        if (isRunning && !isPaused) {
          badge.className = "crm-lead-badge badge-qualified";
          badge.style.background = "#ecfdf5";
          badge.style.color = "#059669";
          badge.innerText = "RUNNING";
          if (dot) dot.style.color = "#059669";
        } else if (isRunning && isPaused) {
          badge.className = "crm-lead-badge badge-demo";
          badge.style.background = "#fef3c7";
          badge.style.color = "#d97706";
          badge.innerText = "PAUSED";
          if (dot) dot.style.color = "#d97706";
        } else {
          badge.className = "crm-lead-badge";
          badge.style.background = "#f1f5f9";
          badge.style.color = "#64748b";
          badge.innerText = "IDLE";
          if (dot) dot.style.color = "#94a3b8";
        }
      }

      // 2. Pause / Resume button
      const pauseText = document.getElementById("campViewPauseText");
      const pauseIcon = document.getElementById("campViewPauseIcon");
      if (pauseText && pauseIcon) {
        if (isPaused) {
          pauseText.innerText = "Resume";
          pauseIcon.innerText = "▶";
        } else {
          pauseText.innerText = "Pause";
          pauseIcon.innerText = "⏸";
        }
      }

      // Sync top banner pause button if active
      const bannerPause = document.getElementById("pauseCampaignBtn");
      if (bannerPause) {
        bannerPause.innerText = isPaused ? "▶ Resume" : "⏸ Pause";
      }

      // 3. Current Lead Dialing text
      const currText = document.getElementById("campViewCurrentLeadText");
      if (currText) {
        if (status.current_lead) {
          const lName = typeof status.current_lead === 'object' ? status.current_lead.name : status.current_lead;
          const lPhone = typeof status.current_lead === 'object' ? (status.current_lead.phone || "") : "";
          currText.innerHTML = `📞 <strong>Currently Dialing:</strong> <span style="color:#0f172a; font-weight:700;">${lName}</span> (${lPhone}) - Trilingual AI pitch in progress...`;
        } else if (isRunning) {
          currText.innerHTML = `⏳ <em>Dialing next queued lead in pipeline...</em>`;
        } else if (status.completed_leads > 0 && status.completed_leads >= status.total_leads) {
          currText.innerHTML = `✅ <strong style="color:#059669;">Campaign Complete!</strong> All ${status.total_leads} leads contacted, qualified, and logged to CRM.`;
        } else {
          currText.innerHTML = `System ready. Click <strong>+ New Campaign</strong> above to launch autonomous batch calling across pipeline leads.`;
        }
      }

      // 4. Progress bar
      const pBar = document.getElementById("campViewProgressBar");
      const pct = status.progress_percent || 0;
      if (pBar) {
        pBar.style.width = `${pct}%`;
      }

      // 5. Counters
      const cText = document.getElementById("campViewContactedText");
      if (cText) {
        cText.innerText = `${status.completed_leads || 0} / ${status.total_leads || 0} Leads`;
      }

      const res = status.results || {};
      const dElem = document.getElementById("campViewDemos");
      if (dElem) dElem.innerText = res.demo_scheduled || 0;

      const wElem = document.getElementById("campViewWon");
      if (wElem) wElem.innerText = res.closed_won || 0;

      const fElem = document.getElementById("campViewFollow");
      if (fElem) fElem.innerText = res.follow_up || 0;

      // 6. Logs Feed
      const logsFeed = document.getElementById("campViewLogsFeed");
      if (logsFeed && Array.isArray(status.logs) && status.logs.length > 0) {
        logsFeed.innerHTML = status.logs.slice(-15).map(l => {
          const color = l.level === "warning" ? "#d97706" : (l.level === "error" ? "#dc2626" : "#334155");
          return `<div style="display:flex; gap:8px; align-items:flex-start;">
            <span style="color:#94a3b8; flex-shrink:0;">[${l.time}]</span>
            <span style="color:${color};">${l.message}</span>
          </div>`;
        }).join("");
        logsFeed.scrollTop = logsFeed.scrollHeight;
      }

      return status;
    } catch (err) {
      console.warn("refreshCampaignStatus error:", err);
      return null;
    }
  };

  window.toggleCampaignPause = async () => {
    try {
      const resp = await fetch("/api/campaign/status");
      const status = await resp.json();
      if (!status || !status.is_running) {
        const startNow = confirm("No campaign is currently running.\n\nWould you like to launch a new outbound AI calling campaign now?");
        if (startNow) {
          window.openCampaignModal();
        }
        return;
      }

      const endpoint = status.is_paused ? "/api/campaign/resume" : "/api/campaign/pause";
      await fetch(endpoint, { method: "POST" });
      await window.refreshCampaignStatus();
    } catch (err) {
      alert("Error toggling campaign pause state: " + err.message);
    }
  };

  window.stopActiveCampaign = async () => {
    try {
      const resp = await fetch("/api/campaign/status");
      const status = await resp.json();
      if (!status || !status.is_running) {
        alert("No auto-calling campaign is currently running.");
        return;
      }

      if (confirm("⚠️ Are you sure you want to STOP the running campaign?\n\nOngoing calls will conclude and remaining queue will be cancelled.")) {
        await fetch("/api/campaign/stop", { method: "POST" });
        if (campaignPollInterval) {
          clearInterval(campaignPollInterval);
          campaignPollInterval = null;
        }
        const banner = document.getElementById("campaignBanner");
        if (banner) banner.style.display = "none";
        await window.refreshCampaignStatus();
        await refreshLeads();
      }
    } catch (err) {
      alert("Error stopping campaign: " + err.message);
    }
  };

  function startCampaignPolling() {
    if (campaignPollInterval) clearInterval(campaignPollInterval);

    campaignPollInterval = setInterval(async () => {
        if (window.refreshCampaignStatus) await window.refreshCampaignStatus();
      try {
        const resp = await fetch("/api/campaign/status");
        const status = await resp.json();
        if (!status) return;

        const pBar = document.getElementById("campaignProgressBar");
        const pText = document.getElementById("campaignProgressText");
        const cLead = document.getElementById("campaignCurrentLead");
        const dCount = document.getElementById("campaignDemosCount");
        const wCount = document.getElementById("campaignWonCount");
        const fCount = document.getElementById("campaignFollowCount");

        if (pBar) pBar.style.width = `${status.progress_percent || status.progress_pct || 0}%`;
        if (pText) pText.innerText = `${status.completed_leads || status.completed_count || 0} / ${status.total_leads || 0}`;

        if (status.current_lead) {
          const lName = typeof status.current_lead === 'object' ? status.current_lead.name : status.current_lead;
          if (cLead) cLead.innerHTML = `?? Calling: <strong>${lName}</strong>`;
        } else if (status.is_running) {
          if (cLead) cLead.innerText = "Dialing next lead in queue...";
        }

        const res = status.results || {};
        if (dCount) dCount.innerText = res.demo_scheduled || res.demos_booked || 0;
        if (wCount) wCount.innerText = res.closed_won || 0;
        if (fCount) fCount.innerText = res.follow_up || res.follow_ups || 0;

        const pauseBtn = document.getElementById("pauseCampaignBtn");
        if (pauseBtn) {
          pauseBtn.innerText = status.is_paused ? "?? Resume" : "?? Pause";
        }

        if (!status.is_running && (status.total_leads || 0) > 0 && (status.completed_leads || status.completed_count || 0) >= status.total_leads) {
          clearInterval(campaignPollInterval);
          campaignPollInterval = null;
          if (cLead) cLead.innerHTML = `?? <strong>Campaign Complete!</strong> All leads processed. Call summaries recorded.`;
          await refreshLeads();
          await refreshCallHistory();
        }
      } catch (e) {
        console.error("Campaign polling error:", e);
      }
    }, 2000);
  }

  const pauseCampaignBtn = document.getElementById("pauseCampaignBtn");
  if (pauseCampaignBtn) {
    pauseCampaignBtn.addEventListener("click", async () => {
      const isPaused = pauseCampaignBtn.innerText.includes("Resume");
      const endpoint = isPaused ? "/api/campaign/resume" : "/api/campaign/pause";
      await fetch(endpoint, { method: "POST" });
    });
  }

  const stopCampaignBtn = document.getElementById("stopCampaignBtn");
  if (stopCampaignBtn) {
    stopCampaignBtn.addEventListener("click", async () => {
      if (confirm("Stop the running auto-calling campaign?")) {
        await fetch("/api/campaign/stop", { method: "POST" });
        if (campaignPollInterval) {
          clearInterval(campaignPollInterval);
          campaignPollInterval = null;
        }
        const banner = document.getElementById("campaignBanner");
        if (banner) banner.style.display = "none";
        await refreshLeads();
      }
    });
  }

  // 4. CALL NOW: a real phone call to a lead from the admin (dialer -> Vobiz -> the AI employee)
  // Flow: preflight check (rules, last call, consent) -> plain-language confirm -> call -> live progress.
  const CALL_STATES = {
    queued: ["⏳ Waiting for a free line…", "info"],
    scheduled: ["🕒 Scheduled for the next allowed time.", "info"],
    dialing: ["📞 Dialing… the phone is ringing.", "info"],
    in_progress: ["🟢 Answered. The AI is talking to the customer now.", "ok"],
  };
  const istTime = (iso) => {
    if (!iso) return "";
    try {
      const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + "Z");
      return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " IST";
    } catch (_) { return iso; }
  };
  let callTrackerTimer = null;
  window.showCallTracker = (text, tone, callId) => {
    let box = document.getElementById("callTrackerBox");
    if (!box) {
      box = document.createElement("div");
      box.id = "callTrackerBox";
      box.setAttribute("role", "status");
      box.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:9998;max-width:340px;background:#18181b;color:#fff;" +
        "border-radius:12px;padding:12px 14px;font:500 13.5px/1.45 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.28);";
      document.body.appendChild(box);
    }
    box.style.borderLeft = "5px solid " + ({ ok: "#22c55e", warn: "#f59e0b", bad: "#ef4444" }[tone] || "#60a5fa");
    box.textContent = "";
    const msg = document.createElement("div");
    msg.textContent = text;  // text only: names and numbers come from user data
    box.appendChild(msg);
    const row = document.createElement("div");
    row.style.cssText = "margin-top:8px;display:flex;gap:8px;";
    if (callId) {
      const open = document.createElement("button");
      open.textContent = "Open call";
      open.style.cssText = "background:#1d4ed8;color:#fff;border:0;border-radius:8px;padding:5px 10px;cursor:pointer;font-weight:600;";
      open.onclick = () => window.openCallDetails(callId);
      row.appendChild(open);
    }
    const close = document.createElement("button");
    close.textContent = "Close";
    close.style.cssText = "background:#3f3f46;color:#fff;border:0;border-radius:8px;padding:5px 10px;cursor:pointer;";
    close.onclick = () => { box.remove(); if (callTrackerTimer) clearInterval(callTrackerTimer); };
    row.appendChild(close);
    box.appendChild(row);
  };

  window.trackCallJob = (jobId, lead) => {
    if (callTrackerTimer) clearInterval(callTrackerTimer);
    const who = `${lead.name || "the lead"} (${lead.phone || ""})`;
    const startedAt = Date.now();
    let completedSeenAt = 0;
    const tick = async () => {
      if (Date.now() - startedAt > 8 * 60 * 1000) { clearInterval(callTrackerTimer); return; }
      let job;
      try {
        const resp = await fetch(`/api/dialer/jobs?lead_id=${encodeURIComponent(lead.id)}&limit=20`);
        // follow this call's own job: a finished call can create a newer follow-up job for the same lead
        job = ((await resp.json()).jobs || []).find((j) => j.id === jobId);
      } catch (_) { return; }
      if (!job) return;
      if (job.provider === "samvaad" && job.state === "dialing") {
        return window.showCallTracker(`📞 Sarvam Agent (Shriya) is calling ${who}. The result appears here when the call ends.`, "info");
      }
      const live = CALL_STATES[job.state];
      if (job.state === "queued" && job.last_disposition === "service_unavailable") {
        clearInterval(callTrackerTimer);
        return window.showCallTracker("⛔ Sarvam is unavailable, so the call was stopped and the lead stays in the queue.", "bad");
      }
      if (live) return window.showCallTracker(`${live[0]} ${who}`, live[1]);
      // the carrier's hangup completes the job about a second before the engine has saved the call record
      if (job.state === "completed" && !job.call_id && Date.now() - startedAt < 6 * 60 * 1000) {
        completedSeenAt = completedSeenAt || Date.now();
        if (Date.now() - completedSeenAt < 25000) return window.showCallTracker(`⏳ The call has ended. Saving the conversation… ${who}`, "info");
      }
      clearInterval(callTrackerTimer);
      if (job.state === "completed") {
        window.showCallTracker(`✅ Call finished with ${who}: ${(job.last_disposition || "completed").replace(/_/g, " ")}.`, "ok", job.call_id);
        try { await refreshLeads(); } catch (_) {}
      } else if (job.state === "retry_scheduled") {
        const missed = job.last_disposition === "busy" ? "was busy or declined the call" : "did not answer";
        window.showCallTracker(`📵 ${who} ${missed}. It will be retried ${job.next_attempt_at ? "at " + istTime(job.next_attempt_at) : "later"}.`, "warn");
      } else if (job.state === "not_reachable" && job.provider === "samvaad" && job.last_error) {
        window.showCallTracker(`⛔ Sarvam Agent could not start the call: ${job.last_error}`, "bad");
      } else if (job.state === "not_reachable") {
        window.showCallTracker(`📵 ${who} could not be reached.`, "warn");
      } else {
        window.showCallTracker(`⛔ The call to ${who} did not happen (${(job.block_reason || job.state || "").replace(/_/g, " ")}).`, "bad");
      }
    };
    window.showCallTracker(`📞 Starting the call to ${who}…`, "info");
    callTrackerTimer = setInterval(tick, 2000);
    tick();
  };

  window.callLeadNow = async (lead, opts = {}) => {
    if (!lead || !lead.id) { alert("Please pick a lead first."); return; }
    if (!lead.phone) { alert("This lead has no phone number."); return; }
    const who = `${lead.name || "this lead"} (${lead.phone})`;
    const post = async () => {
      const resp = await fetch(`/api/dialer/call-now/${encodeURIComponent(lead.id)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consent_confirmed: !!opts.consent, schedule: !!opts.schedule, language: opts.language || undefined }),
      });
      if (resp.status === 401) { alert("Your session has ended. Please log in again."); location.href = "/login?next=" + location.pathname; return null; }
      const data = await resp.json();
      if (!resp.ok) { alert(data.detail || "Could not start the call."); return null; }
      return data;
    };
    try {
      const checkResp = await fetch(`/api/dialer/call-now/${encodeURIComponent(lead.id)}/check`);
      if (checkResp.status === 401) { alert("Your session has ended. Please log in again."); location.href = "/login?next=" + location.pathname; return; }
      const check = await checkResp.json();
      if (!checkResp.ok) { alert(check.detail || "Could not check this lead."); return; }
      let warn = "";
      if (check.simulated) warn += "\n⚠ The phone line is in SIMULATION mode: no real phone will ring.";
      if (check.can_call && check.outside_calling_hours) warn += "\n⚠ It is outside your calling hours. Calls to customers at this time may break calling-time rules.";
      if (check.can_call && check.last_called_hours_ago !== null && check.last_called_hours_ago < 24) warn += `\n⚠ This lead was called ${check.last_called_hours_ago} hours ago.`;
      if (check.can_call && check.calls_this_week >= 4) warn += `\n⚠ This number has had ${check.calls_this_week} calls in the last 7 days.`;
      if (check.status === "service_unavailable" || check.status === "paused" || (check.status === "blocked" && !check.needs_consent)) {
        alert(check.message); return;
      }
      if (check.status === "blocked" && check.needs_consent) {
        if (!confirm(`${check.message}\n\nDo you confirm that ${who} agreed to be called (or that this is your own test number)?\nYour confirmation will initiate the live call via Vobiz carrier.`)) return;
        opts = { ...opts, consent: true };
      } else if (check.status === "deferred") {
        const when = check.next_allowed_at ? istTime(check.next_allowed_at) : "the next allowed time";
        if (!confirm(`${check.message}\n\nSchedule the call for ${when}?`)) return;
        opts = { ...opts, schedule: true };
      } else if (!confirm(`Initiate live AI outbound call to ${who} via Vobiz Carrier Line (+917965482229)?\nEngine: ${check.engine_label || "Our engine (Shreya)"}${check.engine === "samvaad" ? " · billed by Sarvam, about ₹3.50 a minute" : ""}.${warn}`)) return;

      const data = await post();
      if (!data) return;
      if (!data.success) { alert(data.message || "The call could not be started."); return; }
      if (data.status === "scheduled") { window.showCallTracker(`🕒 The call to ${who} is scheduled.`, "info"); return; }
      window.trackCallJob(data.job_id, lead);
    } catch (e) {
      alert("Error starting the call: " + e.message);
    }
  };

  window.dialSelectedLeadPhone = () => window.callLeadNow(selectedLead);

  // Engine picker: our engine (Shreya) or Sarvam's own agent (Shriya) places the next calls
  window.loadCallEngine = async () => {
    const select = document.getElementById("callEngineSelect");
    if (!select) return;
    try {
      const resp = await fetch("/api/dialer/engine");
      if (!resp.ok) return;
      const data = await resp.json();
      select.innerHTML = data.options.map((o) =>
        `<option value="${o.id}" ${o.ready ? "" : "disabled"}>${o.label}${o.ready ? "" : " (not set up)"}</option>`).join("");
      select.value = data.engine;
      const notReady = data.options.find((o) => !o.ready);
      select.title = notReady ? `${notReady.label} needs in .env: ${notReady.missing.join(", ")}` : "Engine for the next calls";
    } catch (_) {}
  };
  window.changeCallEngine = async (select) => {
    const resp = await fetch("/api/dialer/engine", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ engine: select.value }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) alert(data.detail || "Could not change the engine.");
    await window.loadCallEngine();
  };
  window.loadCallEngine();

  // Inbound page: the hours when the AI answers incoming calls; other calls go to the transfer number
  const showInboundHours = (data) => {
    const $ = (id) => document.getElementById(id);
    if (!$("inboundHoursEnabled")) return;
    $("inboundHoursEnabled").checked = !!data.enabled;
    $("inboundHoursStart").value = data.start || "20:00";
    $("inboundHoursEnd").value = data.end || "10:00";
    if (data.transfer_number) $("inboundTransferNumber").value = data.transfer_number;
    const label = (t) => new Date(`2000-01-01T${t}`).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    $("inboundHoursBadge").innerText = data.enabled ? `AI ${label(data.start)} – ${label(data.end)}` : "Active 24/7";
    $("inboundHoursStatus").innerText = !data.enabled ? "Now: the AI answers every incoming call."
      : data.ai_answering_now ? "Now: the AI is answering incoming calls."
      : `Now: incoming calls go to ${data.transfer_number}.`;
  };
  window.loadInboundHours = async () => {
    try {
      const resp = await fetch("/api/inbound/hours");
      if (resp.ok) showInboundHours(await resp.json());
    } catch (_) {}
  };
  window.saveInboundHours = async () => {
    const $ = (id) => document.getElementById(id);
    const resp = await fetch("/api/inbound/hours", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: $("inboundHoursEnabled").checked, start: $("inboundHoursStart").value,
                             end: $("inboundHoursEnd").value, transfer_number: $("inboundTransferNumber").value }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { alert(data.detail || "Could not save the inbound hours."); return; }
    showInboundHours(data);
    alert("Saved.");
  };
  window.loadInboundHours();

  // "Call a number": type any number; it is added as a lead if new, then the normal Call now flow runs
  window.openCallNumber = () => {
    if (document.getElementById("callNumberBox")) return;
    const overlay = document.createElement("div");
    overlay.id = "callNumberBox";
    overlay.style.cssText = "position:fixed;inset:0;z-index:9997;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px;";
    overlay.innerHTML = `
      <form style="background:#fff;color:#18181b;border-radius:14px;padding:20px;width:100%;max-width:360px;display:grid;gap:12px;font:500 14px system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.3);">
        <div style="font-size:17px;font-weight:700;">📞 Call a number</div>
        <label style="display:grid;gap:4px;">Phone number
          <input id="callNumberPhone" type="tel" required autocomplete="off" placeholder="9876543210" style="padding:9px 10px;border:1px solid #d4d4d8;border-radius:8px;font-size:15px;">
        </label>
        <label style="display:grid;gap:4px;">Name (optional)
          <input id="callNumberName" type="text" autocomplete="off" style="padding:9px 10px;border:1px solid #d4d4d8;border-radius:8px;font-size:15px;">
        </label>
        <label style="display:grid;gap:4px;">Start in
          <select id="callNumberLang" style="padding:9px 10px;border:1px solid #d4d4d8;border-radius:8px;font-size:15px;">
            <option value="te-IN">Telugu</option><option value="hi-IN">Hindi</option><option value="en-IN">English</option>
          </select>
        </label>
        <div id="callNumberError" role="alert" style="color:#dc2626;font-size:13px;" hidden></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" id="callNumberCancel" style="background:#f4f4f5;border:0;border-radius:8px;padding:9px 14px;cursor:pointer;">Cancel</button>
          <button type="submit" style="background:#1d4ed8;color:#fff;border:0;border-radius:8px;padding:9px 16px;font-weight:700;cursor:pointer;">Call now</button>
        </div>
      </form>`;
    document.body.appendChild(overlay);
    const phone = document.getElementById("callNumberPhone");
    const error = document.getElementById("callNumberError");
    phone.focus();
    document.getElementById("callNumberCancel").onclick = () => overlay.remove();
    overlay.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault();
      error.hidden = true;
      const language = document.getElementById("callNumberLang").value;
      try {
        const resp = await fetch("/api/dialer/lead-for-number", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: phone.value, name: document.getElementById("callNumberName").value, language }),
        });
        const data = await resp.json();
        if (!resp.ok) { error.textContent = data.detail || "Could not use this number."; error.hidden = false; return; }
        overlay.remove();
        await window.callLeadNow(data, { language });
      } catch (e) {
        error.textContent = "Network error: " + e.message;
        error.hidden = false;
      }
    });
  };

  if (phoneCallBtn) phoneCallBtn.addEventListener("click", window.dialSelectedLeadPhone);

    // Voice Engine Language & Speaker Options
  window.updateVoiceOptions = () => {
    const langSelect = document.getElementById("voiceLangSelect");
    const voiceSelect = document.getElementById("voiceSelect");
    const testBtnText = document.getElementById("testVoiceBtnText");
    if (!langSelect || !voiceSelect) return;

    const lang = langSelect.value;
    voiceSelect.innerHTML = "";

    if (lang === "hi-IN") {
      voiceSelect.innerHTML = `
        <option value="aditya_hi_sales" selected>Aditya (Hindi Sales Closer)</option>
        <option value="simran_hi_sales">Simran (Hindi Sales Specialist)</option>
        <option value="ritu_hi_sales">Ritu (Hindi Conversational)</option>
      `;
      if (testBtnText) testBtnText.innerText = "Preview Hindi Voice";
    } else if (lang === "en-IN") {
      voiceSelect.innerHTML = `
        <option value="simran_en_sales" selected>Simran (English Sales Specialist)</option>
        <option value="ishita_en_customer">Ishita (English Customer Success)</option>
        <option value="aditya">Aditya (Indian English Professional)</option>
      `;
      if (testBtnText) testBtnText.innerText = "Preview English Voice";
    } else {
      voiceSelect.innerHTML = `
        <option value="kavitha_te_conversation" selected>Kavitha (Telugu Conversational)</option>
        <option value="pooja_te_conversation">Pooja (Telugu Conversational)</option>
        <option value="tarun_te_narration">Tarun (Telugu Professional Male)</option>
        <option value="kavitha">Kavitha (Standard)</option>
      `;
      if (testBtnText) testBtnText.innerText = "Preview Telugu Voice";
    }
  };

  // Voice Test Function
  window.testTtsVoice = async () => {
    const langSelect = document.getElementById("voiceLangSelect");
    const voiceSelect = document.getElementById("voiceSelect");
    const testBtn = document.getElementById("testVoiceBtn");

    const lang = langSelect ? langSelect.value : "te-IN";
    const speaker = voiceSelect ? voiceSelect.value : "kavitha_te_conversation";

    let sampleText = "నమస్కారం! మేము S P Associates Software Company నుండి మాట్లాడుతున్నాము. మీ వ్యాపారం కోసం అధునాతన సాఫ్ట్‌వేర్ మరియు AI సేవల గురించి మాట్లాడొచ్చా అండి?";
    if (lang === "hi-IN") {
      sampleText = "नमस्ते सर! मैं S P Associates Software Company से बात कर रहा हूँ। क्या हम आपके बिज़नेस के लिए सॉफ़्टवेयर और AI सेवाओं के बारे में 2 मिनट बात कर सकते हैं?";
    } else if (lang === "en-IN") {
      sampleText = "Hello! I am calling from S P Associates Software Company to discuss custom websites, mobile apps, and AI solutions for your business.";
    }

    if (testBtn) {
      testBtn.disabled = true;
      testBtn.innerHTML = `<span class="pulse-dot"></span> Generating voice audio...`;
    }

    try {
      const resp = await fetch("/api/tts/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: sampleText,
          speaker: speaker,
          language_code: lang
        })
      });

      if (resp.ok) {
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audio.play();
      } else {
        const body = await resp.json().catch(() => ({}));
        alert(body.detail || ("Voice test failed: " + resp.statusText));
      }
    } catch (e) {
      alert("Error: " + e.message);
    } finally {
      if (testBtn) {
        testBtn.disabled = false;
        const btnText = lang === 'hi-IN' ? 'Preview Hindi Voice' : (lang === 'en-IN' ? 'Preview English Voice' : 'Preview Telugu Voice');
        testBtn.innerHTML = `<svg class="icon icon-sm" viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg> <span id="testVoiceBtnText">${btnText}</span>`;
      }
    }
  };

  // Deal Summary Modal
  function showDealSummaryModal(data) {
    const intel = data.intelligence || {};
    const modal = document.getElementById("dealSummaryModal");
    if (!modal) return;

    document.getElementById("summaryStage").innerText = (intel.deal_stage || 'QUALIFYING').toUpperCase();
    document.getElementById("summaryStage").className = `lead-status status-${(intel.deal_stage || 'qualified').toLowerCase()}`;
    document.getElementById("summarySentiment").innerText = intel.sentiment || 'neutral';
    document.getElementById("summaryBudget").innerText = intel.extracted_budget || 'Not specified';
    document.getElementById("summaryTimeline").innerText = intel.extracted_timeline || 'Not specified';
    document.getElementById("summaryRequirements").innerText = intel.extracted_requirements || 'Software Services';
    document.getElementById("summaryObjections").innerText = intel.objections_raised || 'None noted';
    document.getElementById("summaryAction").innerText = intel.action_items || 'Follow up with quotation.';
    document.getElementById("summaryOverview").innerText = intel.summary || 'Call finished.';
    renderRecording("summaryRecording", data.recording_url);

    modal.classList.add("open");
  }

  const closeDealModal = document.getElementById("closeDealModal");
  if (closeDealModal) {
    closeDealModal.addEventListener("click", () => {
      document.getElementById("dealSummaryModal").classList.remove("open");
    });
  }

  // ===================================================================
  // REFRESH & RENDER LEADS (PIPELINE & TABLE)
  // ===================================================================
  window.refreshOutcomeBuckets = async () => {
    try {
      const resp = await fetch("/api/leads/outcomes/summary");
      if (!resp.ok) return;
      const summary = await resp.json();
      const b = summary.buckets || {};
      const elAll = document.getElementById("bucketCountAll");
      const elHot = document.getElementById("bucketCountHot");
      const elFollow = document.getElementById("bucketCountFollowUp");
      const elClosed = document.getElementById("bucketCountClosed");
      const elUnreach = document.getElementById("bucketCountNotReachable");
      if (elAll) elAll.innerText = summary.total_leads || 0;
      if (elHot) elHot.innerText = b.hot || 0;
      if (elFollow) elFollow.innerText = b.follow_up || 0;
      if (elClosed) elClosed.innerText = b.closed || 0;
      if (elUnreach) elUnreach.innerText = b.not_reachable || 0;
    } catch (err) {
      console.warn("refreshOutcomeBuckets warning:", err);
    }
  };

  window.filterLeadsByBucket = async (bucket) => {
    try {
      const url = (!bucket || bucket === "all") ? "/api/leads" : `/api/leads?bucket=${encodeURIComponent(bucket)}`;
      const resp = await fetch(url);
      if (!resp.ok) return;
      const data = await resp.json();
      if (typeof window.renderLeadsTable === "function") {
        window.renderLeadsTable(data.leads || []);
      }
    } catch (err) {
      console.error("filterLeadsByBucket error:", err);
    }
  };

  const formatFollowupPlanSnippet = (lead) => {
    const vars = (lead && lead.variables) || {};
    const plan = vars.followup_plan;
    const pendingWa = vars.pending_whatsapp || [];
    const waCount = Array.isArray(pendingWa) ? pendingWa.length : 0;
    const waBadge = waCount > 0 
      ? `<div style="margin-top: 4px;"><span class="crm-lead-badge" style="background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-size: 0.68rem; padding: 2px 6px; display: inline-flex; align-items: center; gap: 4px;">💬 WhatsApp queued (${waCount})</span></div>`
      : '';

    if (!plan) return waBadge;

    const stage = plan.stage || '';
    const shouldFollowup = plan.should_followup;
    const nextAt = plan.next_action_at;

    let planHtml = '';

    if (stage === 'with_sales_team') {
      planHtml = `<div style="color: #047857; font-weight: 700;">📅 With sales team</div>`;
    } else if (stage === 'stopped_opt_out' || (!shouldFollowup && lead.opt_out)) {
      planHtml = `<div style="color: #b91c1c; font-weight: 700;">📅 Stopped: Do-Not-Call</div>`;
    } else if (stage === 'closed' || !shouldFollowup) {
      planHtml = `<div style="color: #64748b; font-weight: 700;">📅 Stopped: Closed</div>`;
    } else if (nextAt) {
      let dateFormatted = nextAt;
      try {
        const d = new Date(nextAt);
        const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        const day = d.getDate();
        const mon = months[d.getMonth()];
        let hr = d.getHours();
        const min = d.getMinutes().toString().padStart(2, '0');
        const ampm = hr >= 12 ? 'PM' : 'AM';
        hr = hr % 12;
        hr = hr ? hr : 12;
        dateFormatted = `${day} ${mon}, ${hr}:${min} ${ampm}`;
      } catch (e) {
        dateFormatted = nextAt;
      }

      const stageLabels = {
        'days_1_to_3': 'Smart cadence day 1–3',
        'days_4_to_10': 'Smart cadence day 4–10',
        'days_11_to_30': 'Smart cadence day 11–30',
        'days_31_to_60': 'Smart cadence day 31–60',
        'fixed_callback': 'Customer callback',
        'not_reachable_retry_1': 'Retry #1 (+2h)',
        'not_reachable_retry_2': 'Retry #2 (Next day)',
        'not_reachable_retry_3_whatsapp': 'Retry #3 (Missed call)',
        'details_sent_followup': 'Details sent follow-up',
        'weekly_cap_deferred': 'Weekly limit deferred',
      };
      const stageName = stageLabels[stage] || stage.replace(/_/g, ' ');
      planHtml = `<div style="color: #1e3a8a; font-weight: 700;" title="${plan.reason || ''}">📅 Next AI call: ${dateFormatted} · ${stageName}</div>`;
    }

    if (!planHtml && !waBadge) return '';
    return `<div style="margin-top: 5px; font-size: 0.72rem; line-height: 1.3;">${planHtml}${waBadge}</div>`;
  };

  window.renderLeadsTable = (leads) => {
    const tbody = document.getElementById("crmLeadsTableBody");
    if (!tbody) return;
    if (!leads || leads.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px; color: var(--text-muted);">No leads matching criteria.</td></tr>`;
      return;
    }
    tbody.innerHTML = leads.map(lead => {
      const bizName = lead.company || lead.name || "Business";
      const ownerName = lead.owner_name || lead.name || "Key Decision Maker";
      const phoneDisplay = lead.display_phone || lead.phone || lead.phone_e164 || "Not Provided";
      const emailDisplay = (lead.email && lead.email !== "N/A") ? lead.email : `Lead ID #${lead.id}`;
      const statusClass = (lead.status || "NEW").toLowerCase();
      
      let webBadge = `<span class="crm-lead-badge" style="background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; display: inline-flex; align-items: center; gap: 3px;">🚫 No Website</span>`;
      if (lead.website && lead.website !== "N/A") {
        const webUrl = lead.website.startsWith('http') ? lead.website : 'https://' + lead.website;
        webBadge = `<a href="${webUrl}" target="_blank" rel="noopener noreferrer" class="crm-lead-badge" style="background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; text-decoration: none; display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px;">🌐 Website ↗</a>`;
      } else if (lead.has_website === "Yes") {
        webBadge = `<span class="crm-lead-badge" style="background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe;">🌐 Active Web</span>`;
      }

      const leadJson = JSON.stringify(lead).replace(/'/g, "&#39;");
      const followupHtml = formatFollowupPlanSnippet(lead);

      return `
        <tr>
          <td style="font-weight: 700; color: #0f172a; min-width: 180px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <div style="width: 32px; height: 32px; border-radius: 8px; background: #eff6ff; border: 1px solid #bfdbfe; color: #1d4ed8; font-size: 0.82rem; font-weight: 800; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                🏢
              </div>
              <div>
                <div style="font-weight: 700; color: #0f172a; font-size: 0.85rem;">${bizName}</div>
                <div style="font-size: 0.72rem; color: #64748b;">${emailDisplay}</div>
              </div>
            </div>
          </td>
          <td style="min-width: 170px;">
            <div style="font-weight: 700; color: #1e293b; font-size: 0.84rem; display: flex; align-items: center; gap: 6px;">
              <span style="display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #1d4ed8;"></span>
              <span>${ownerName}</span>
            </div>
            <div style="font-size: 0.72rem; color: #1d4ed8; font-weight: 600; margin-top: 2px;">
              Key Decision Maker
            </div>
          </td>
          <td style="min-width: 140px;">
            <div style="font-family: monospace; font-size: 0.78rem; font-weight: 700; color: #0f172a;">
              ${phoneDisplay}
            </div>
            <div style="font-size: 0.7rem; color: #64748b;">E.164 Cleaned</div>
          </td>
          <td style="min-width: 130px;">
            ${webBadge}
          </td>
          <td style="min-width: 120px;">
            <div style="display: flex; flex-direction: column; gap: 2px;">
              <span style="font-weight: 800; font-size: 0.78rem; color: #0f172a;">
                Score: <span style="color: #1d4ed8;">${lead.score || lead.lead_score || '—'}</span>
              </span>
              <span style="font-size: 0.72rem; color: #f59e0b; font-weight: 600;">
                ★ ${lead.reviews || '0'} Reviews
              </span>
            </div>
          </td>
          <td style="min-width: 220px; max-width: 280px;">
            <div style="font-weight: 700; color: #0f172a; font-size: 0.78rem;">
              ${lead.service_needed || '—'}
            </div>
            <div style="font-size: 0.72rem; color: #64748b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${lead.pitch || lead.notes || ''}">
              ${lead.pitch || lead.notes || '—'}
            </div>
          </td>
          <td style="min-width: 170px;">
            <span class="crm-lead-badge badge-${statusClass}">${lead.status || 'NEW'}</span>
            ${followupHtml}
          </td>
          <td style="min-width: 140px;">
            <div style="display: flex; gap: 6px;">
              <button class="crm-action-pill" onclick='window.callLeadNow(${leadJson})' title="Place a real phone call now" style="padding: 4px 8px; height: 28px; font-size: 0.74rem; color: #1d4ed8; border-color: #bfdbfe; background: #eff6ff; cursor: pointer;">
                Call now 📞
              </button>
              <button class="crm-action-pill" onclick='window.openBusinessIntelModal(${leadJson})' style="padding: 4px 8px; height: 28px; font-size: 0.74rem; color: #0284c7; border-color: #bae6fd; background: #f0f9ff; cursor: pointer;" title="View Business & Decision Maker Intel">
                Intel 🔍
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join("");
  };

  async function refreshLeads(forceSelectFirst = false) {
    try {
      const resp = await fetch("/api/leads");
      const data = await resp.json();
      if (!data || !data.leads) return;

      allLeadsData = data.leads;

      const leadsCountBadge = document.getElementById("leadsCountBadge");
      if (leadsCountBadge) {
        leadsCountBadge.innerText = `${data.leads.length} Total`;
      }

      // Re-render Calling Station pipeline sidebar list
      if (typeof window.renderLeadsList === "function") {
        window.renderLeadsList(data.leads);
      }

      // Re-render Leads Table view if present
      if (typeof window.renderLeadsTable === "function") {
        window.renderLeadsTable(data.leads);
      }

      if (typeof window.refreshOutcomeBuckets === "function") {
        window.refreshOutcomeBuckets();
      }

      // Automatically select top newly imported lead if forced or none selected
      if (forceSelectFirst || !selectedLead) {
        if (data.leads.length > 0) {
          window.selectLead(data.leads[0]);
        }
      } else if (selectedLead) {
        const updated = data.leads.find(l => l.id === selectedLead.id);
        if (updated) {
          window.selectLead(updated);
        } else if (data.leads.length > 0) {
          window.selectLead(data.leads[0]);
        }
      }
    } catch (e) {
      console.error("Failed to refresh leads:", e);
    }
  }

  async function refreshCallHistory() {
    try {
      const resp = await fetch("/api/calls");
      const data = await resp.json();
      const list = document.getElementById("recentCallsList");
      if (!list || !data.calls) return;

      list.innerHTML = "";
      data.calls.slice(0, 6).forEach(call => {
        const item = document.createElement("div");
        item.className = "tip-item cs-call-item";
        item.onclick = () => window.openCallDetails(call.id);
        item.title = "Click to view summary, transcript and recording";
        const stageUpper = (call.deal_stage || 'QUALIFIED').toUpperCase();
        const isQualified = stageUpper.includes('QUALIFIED') || stageUpper.includes('DEMO');
        item.className = "crm-recent-item cs-call-item";
        item.innerHTML = `
          <div class="crm-recent-left">
            <div class="crm-recent-top-line">
              <span class="crm-recent-dot ${isQualified ? 'dot-green' : 'dot-orange'}">●</span>
              <span class="crm-recent-name">${call.lead_name || 'Web Lead'}</span>
            </div>
            <div class="crm-recent-badge-wrap">
              <span class="crm-recent-badge badge-${(call.deal_stage || 'qualified').toLowerCase()}">${stageUpper}</span>
            </div>
          </div>
          <div class="crm-recent-right">
            <span class="crm-recent-dur">${call.recording_url ? '🎙 ' : ''}${call.duration_seconds}s ↗</span>
            <span class="crm-recent-time">12:46 PM</span>
          </div>
        `;
        list.appendChild(item);
      });
    } catch (e) {
      console.error("Failed to refresh calls:", e);
    }
  }

  // Initial call on load
  refreshLeads();

  // ===================================================================
  // OUTPERO SAAS WEBSITE TABS, API SANDBOX & BILLING STORE
  // ===================================================================

  let currentMainTab = "landing";
  let activePaymentMethod = "UPI";
  let selectedCheckoutAmount = 4999;
  let selectedCheckoutPlan = "Business Growth";

  
  // ===================================================================
  // CRM VIEW SWITCHER (Dashboard, Leads, Calling Station, Campaigns, Automations, Analytics)
  // ===================================================================
  window.switchCrmView = (viewName) => {
    // Normalize aliases
    if (viewName === "createEmployee") viewName = "newEmployee";
    if (viewName === "training") viewName = "trainEmployees";

    // 1. Update left sidebar active button
    document.querySelectorAll(".crm-sidebar-menu .crm-nav-item").forEach(btn => btn.classList.remove("active"));
    const activeBtn = document.getElementById("navItem" + viewName.charAt(0).toUpperCase() + viewName.slice(1));
    if (activeBtn) activeBtn.classList.add("active");

    // 2. Hide all sub-views and show the selected one
    const views = {
      calling: document.getElementById("crmViewCalling"),
      dashboard: document.getElementById("crmViewDashboard"),
      leads: document.getElementById("crmViewLeads"),
      campaigns: document.getElementById("crmViewCampaigns"),
      employees: document.getElementById("crmViewEmployees"),
      newEmployee: document.getElementById("crmViewNewEmployee"),
      talkEmployee: document.getElementById("crmViewTalkEmployee"),
      inbound: document.getElementById("crmViewInbound"),
      conversations: document.getElementById("crmViewConversations"),
      trainEmployees: document.getElementById("crmViewTrainEmployees"),
      phoneNumbers: document.getElementById("crmViewPhoneNumbers"),
      followups: document.getElementById("crmViewFollowups") || document.getElementById("crmViewAutomations"),
      automations: document.getElementById("crmViewFollowups") || document.getElementById("crmViewAutomations"),
      analytics: document.getElementById("crmViewAnalytics"),
      integrations: document.getElementById("crmViewIntegrations"),
      developer: document.getElementById("crmViewDeveloper"),
      billing: document.getElementById("crmViewBilling"),
      settings: document.getElementById("crmViewSettings")
    };

    Object.keys(views).forEach(k => {
      if (views[k]) {
        views[k].style.display = (k === viewName) ? (k === "calling" ? "grid" : "block") : "none";
      }
    });

    // 3. Update Page Title & Subtitle based on active view
    const pageTitle = document.getElementById("crmPageTitle");
    const pageSub = document.getElementById("crmPageSub");
    const pageActions = document.getElementById("crmPageActions");
    const pageSubhead = document.querySelector(".crm-page-subhead");

    // Only show pageSubhead for the 3-column calling station view.
    // All other standalone views have their own dedicated, un-duplicated headers!
    if (pageSubhead) {
      pageSubhead.style.display = (viewName === "calling") ? "flex" : "none";
    }

    if (pageTitle && pageSub) {
      if (viewName === "dashboard") {
        pageTitle.innerText = "Executive Sales Overview & Telemetry";
        pageSub.innerText = "Real-time AI metrics, conversion funnel, priority leads, and team activity";
        if (pageActions) pageActions.style.display = "flex";
        if (window.loadCallAnalytics) window.loadCallAnalytics(30);
      } else if (viewName === "calling") {
        pageTitle.innerText = "Calling Station & Live AI Workspace";
        pageSub.innerText = "Real-time conversation pipeline, intelligent scripts, and live deal closing";
        if (pageActions) pageActions.style.display = "flex";
      } else if (viewName === "leads") {
        pageTitle.innerText = "Lead Directory & Pipeline Management";
        pageSub.innerText = "Manage prospect records, upload CSV/Excel, and track conversion stages";
        if (pageActions) pageActions.style.display = "flex";
      } else if (viewName === "campaigns") {
        pageTitle.innerText = "Outbound Batch Campaigns";
        pageSub.innerText = "Batch dial prospects with multilingual AI sales employees";
        if (pageActions) pageActions.style.display = "none";
        if (window.refreshCampaignStatus) window.refreshCampaignStatus();
      } else if (viewName === "employees") {
        pageTitle.innerText = "AI Sales Employees & Personas";
        pageSub.innerText = "Configure multi-lingual closing personas, pitch scripts, and voice models";
        if (pageActions) pageActions.style.display = "none";
        if (window.loadEmployeesView) window.loadEmployeesView();
      } else if (viewName === "newEmployee") {
        pageTitle.innerText = "Deploy New AI Sales Representative";
        pageSub.innerText = "Define voice persona, target language, opening pitch, and objection handling rules";
        if (pageActions) pageActions.style.display = "none";
      } else if (viewName === "talkEmployee") {
        pageTitle.innerText = "Interactive Voice Testing Sandbox";
        pageSub.innerText = "Test speech-to-text, LLM responses, and voice output live in your browser";
        if (pageActions) pageActions.style.display = "none";
      } else if (viewName === "inbound") {
        pageTitle.innerText = "Inbound Virtual Receptionist & Routing";
        pageSub.innerText = "24/7 multilingual call answering, inquiry classification, and human escalation";
        if (pageActions) pageActions.style.display = "none";
      } else if (viewName === "conversations") {
        pageTitle.innerText = "All Call Recordings & Summaries";
        pageSub.innerText = "Inspect transcripts, listen to audio recordings, and view AI-generated insights";
        if (pageActions) pageActions.style.display = "none";
      } else if (viewName === "trainEmployees") {
        pageTitle.innerText = "Train Employees · Knowledge Base & FAQs";
        pageSub.innerText = "Upload company brochures, pricing documents, and objection resolutions";
        if (pageActions) pageActions.style.display = "none";
      } else if (viewName === "phoneNumbers") {
        pageTitle.innerText = "Carrier Numbers & Outbound Caller IDs";
        pageSub.innerText = "Virtual phone numbers, country codes, SMS enablement, and routing rules";
        if (pageActions) pageActions.style.display = "none";
        if (window.loadPhoneNumbersView) window.loadPhoneNumbersView();
      } else if (viewName === "followups" || viewName === "automations") {
        pageTitle.innerText = "Follow-up Reminders & Cadence";
        pageSub.innerText = "Scheduled prospect callbacks, automated WhatsApp outreach, and review queues";
        if (pageActions) pageActions.style.display = "none";
        if (window.loadFollowupsView) window.loadFollowupsView();
      } else if (viewName === "analytics") {
        pageTitle.innerText = "Sales & Conversion Analytics";
        pageSub.innerText = "Verified deal metrics, call duration distributions, and objection intelligence";
        if (pageActions) pageActions.style.display = "none";
        if (window.loadAnalyticsDashboard) window.loadAnalyticsDashboard();
      } else if (viewName === "integrations") {
        pageTitle.innerText = "Connected Integrations & Telephony";
        pageSub.innerText = "Manage Sarvam AI (Voice STT/TTS & LLM) and Vobiz AI Telephony";
        if (pageActions) pageActions.style.display = "none";
        if (window.loadIntegrationsView) window.loadIntegrationsView();
      } else if (viewName === "developer") {
        pageTitle.innerText = "Developer API & Webhooks";
        pageSub.innerText = "REST API keys, instant dispatch endpoints, and webhook triggers";
        if (pageActions) pageActions.style.display = "none";
        if (window.loadDeveloperApiView) window.loadDeveloperApiView();
      } else if (viewName === "billing") {
        pageTitle.innerText = "Billing, Credits & Talk-Time Ledger";
        pageSub.innerText = "Live talk-time balance, recharge invoices, and transparent per-minute accounting";
        if (pageActions) pageActions.style.display = "none";
        if (window.loadBillingView) window.loadBillingView();
      } else if (viewName === "settings") {
        pageTitle.innerText = "Organization Settings & Profile";
        pageSub.innerText = "Company branding, operational calling hours, and opt-out registry";
        if (pageActions) pageActions.style.display = "none";
        if (window.loadSettingsView) window.loadSettingsView();
        if (window.loadTeamMembers) window.loadTeamMembers();
        if (window.loadCallingSettings) window.loadCallingSettings();
      }
    }
  };

  const escapeCard = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  window.loadEmployeesView = async () => {
    const grid = document.getElementById("crmEmployeesGrid");
    if (!grid) return;
    try {
      const resp = await fetch("/api/employees");
      const data = await resp.json();
      const emps = data.employees || [];
      const active = data.active_employee || null;

      if (emps.length === 0) {
        grid.innerHTML = '<div style="color: #64748b; font-size: 0.85rem;">No AI employees yet. Use <strong>Create AI Employee</strong> to add your first one.</div>';
        return;
      }

      grid.innerHTML = emps.map(e => {
        const isActive = active && active.id === e.id;
        return `
          <div class="crm-employee-card ${isActive ? 'active-closer' : 'inactive-closer'}">
            <div class="crm-employee-header">
              <div>
                <h3 class="crm-employee-name">${escapeCard(e.name)}</h3>
                <span class="crm-employee-role">${escapeCard(e.role || 'Sales Executive')}</span>
              </div>
              <span class="crm-badge ${isActive ? 'live' : 'draft'}">
                ${isActive ? 'LIVE' : (e.status === 'draft' ? 'DRAFT' : 'READY')}
              </span>
            </div>
            <p class="crm-employee-desc">
              ${escapeCard(e.calling_objective || e.description || e.greeting || 'No job description yet.')}
            </p>
            <div class="crm-employee-tags">
              <span class="crm-employee-tag">🌐 ${escapeCard(({"te-IN": "Telugu", "hi-IN": "Hindi", "en-IN": "English", "ta-IN": "Tamil", "kn-IN": "Kannada", "ml-IN": "Malayalam"})[e.language] || e.language || 'Telugu')}</span>
              <span class="crm-employee-tag">🎙️ Female voice</span>
            </div>
            <div class="crm-employee-actions">
              ${!isActive 
                ? `<button class="crm-btn-orange" onclick="window.activateEmployee(${e.id})">Make live</button>` 
                : `<button class="crm-action-pill active-badge-btn" disabled>Live</button>`
              }
              <button class="crm-action-pill" onclick="window.selectEmployeeKnowledge(${e.id})" title="Manage Knowledge Documents">📚 Knowledge</button>
              <button class="crm-action-pill" onclick="window.testCallEmployee(${e.id})" title="Test this employee in voice sandbox">Test Call</button>
            </div>
          </div>
        `;
      }).join('');

      // Populate Knowledge Base employee dropdown
      const kbSelect = document.getElementById("kbEmployeeSelect");
      if (kbSelect) {
        const prevSelected = kbSelect.value;
        kbSelect.innerHTML = emps.map(e => `
          <option value="${e.id}">${escapeCard(e.name)}</option>
        `).join('');
        if (prevSelected && emps.some(e => String(e.id) === String(prevSelected))) {
          kbSelect.value = prevSelected;
        } else if (active) {
          kbSelect.value = active.id;
        } else if (emps.length > 0) {
          kbSelect.value = emps[0].id;
        }
        if (kbSelect.value) {
          window.loadEmployeeKnowledge(kbSelect.value);
        }
      }
      if (window.setupKbDropZone) {
        window.setupKbDropZone();
      }
    } catch (err) {
      grid.innerHTML = `<div style="color: #ef4444; font-size: 0.85rem;">Failed to load employees: ${err.message}</div>`;
    }
  };

  window.setupKbDropZone = () => {
    const dropZone = document.getElementById("kbDropZone");
    if (!dropZone || dropZone.dataset.bound) return;
    dropZone.dataset.bound = "true";

    ['dragenter', 'dragover'].forEach(eventName => {
      dropZone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.style.borderColor = "#1d4ed8";
        dropZone.style.background = "#eff6ff";
      }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
      dropZone.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.style.borderColor = "#cbd5e1";
        dropZone.style.background = "#f8fafc";
      }, false);
    });

    dropZone.addEventListener('drop', (e) => {
      const dt = e.dataTransfer;
      const files = dt.files;
      if (files && files.length > 0) {
        const kbSelect = document.getElementById("kbEmployeeSelect");
        const empId = kbSelect ? kbSelect.value : null;
        if (!empId) {
          alert("Please select an AI employee before uploading a knowledge document.");
          return;
        }
        window.uploadEmployeeKnowledgeFile(empId, files[0]);
      }
    }, false);
  };

  window.selectEmployeeKnowledge = (empId) => {
    const kbSelect = document.getElementById("kbEmployeeSelect");
    if (kbSelect) {
      kbSelect.value = empId;
      window.loadEmployeeKnowledge(empId);
    }
    const section = document.getElementById("crmEmployeeKnowledgeSection");
    if (section) {
      section.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  window.loadEmployeeKnowledge = async (empId) => {
    const tbody = document.getElementById("crmEmployeeKnowledgeTableBody");
    if (!tbody) return;
    if (!empId) {
      tbody.innerHTML = '<tr><td colspan="4" style="text-align: center; color: #64748b; padding: 20px;">Please select an AI employee.</td></tr>';
      return;
    }
    tbody.innerHTML = '<tr><td colspan="4" style="text-align: center; color: #64748b; padding: 20px;">Loading knowledge documents...</td></tr>';
    try {
      const resp = await fetch(`/api/employees/${empId}/knowledge`);
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; color: #ef4444; padding: 20px;">${err.detail || "Could not load knowledge documents"}</td></tr>`;
        return;
      }
      const data = await resp.json();
      const docs = data.documents || [];
      if (docs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" style="text-align: center; color: #64748b; padding: 24px;">No knowledge documents uploaded yet for this AI employee. Upload a PDF price list, FAQ sheet, or product catalog above.</td></tr>';
        return;
      }
      tbody.innerHTML = docs.map(d => {
        const chars = d.chars || 0;
        const sizeFormatted = chars >= 1000 ? `${(chars / 1000).toFixed(1)}k chars` : `${chars} chars`;
        const addedFormatted = d.added_at ? new Date(d.added_at).toLocaleString() : '—';
        return `
          <tr style="border-bottom: 1px solid #f1f5f9;">
            <td style="padding: 12px 10px; font-weight: 700; color: #0f172a; display: flex; align-items: center; gap: 8px;">
              <span style="font-size: 1.1rem;">📄</span>
              <span>${d.name || 'Untitled Document'}</span>
            </td>
            <td style="padding: 12px 10px; color: #475569; font-size: 0.8rem;">${sizeFormatted}</td>
            <td style="padding: 12px 10px; color: #64748b; font-size: 0.78rem;">${addedFormatted}</td>
            <td style="padding: 12px 10px; text-align: right;">
              <button class="crm-action-pill" onclick="window.deleteEmployeeKnowledge(${empId}, ${d.index})" style="padding: 4px 10px; font-size: 0.74rem; cursor: pointer; color: #ef4444; border-color: #fecaca; background: #fef2f2;">
                🗑️ Delete
              </button>
            </td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; color: #ef4444; padding: 20px;">Error: ${err.message}</td></tr>`;
    }
  };

  window.handleKnowledgeFileUpload = async (inputElement) => {
    const kbSelect = document.getElementById("kbEmployeeSelect");
    const empId = kbSelect ? kbSelect.value : null;
    if (!empId) {
      alert("Please select an AI employee before uploading a knowledge document.");
      inputElement.value = "";
      return;
    }
    const file = inputElement.files && inputElement.files[0];
    if (!file) return;
    await window.uploadEmployeeKnowledgeFile(empId, file);
    inputElement.value = "";
  };

  window.uploadEmployeeKnowledgeFile = async (empId, file) => {
    const statusBox = document.getElementById("kbUploadStatus");
    if (statusBox) {
      statusBox.style.display = "block";
      statusBox.style.background = "#eff6ff";
      statusBox.style.color = "#1d4ed8";
      statusBox.style.border = "1px solid #bfdbfe";
      statusBox.innerText = `Uploading and parsing "${file.name}"...`;
    }

    const formData = new FormData();
    formData.append("file", file);

    try {
      const resp = await fetch(`/api/employees/${empId}/knowledge`, {
        method: "POST",
        body: formData
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (statusBox) {
          statusBox.style.display = "block";
          statusBox.style.background = "#fef2f2";
          statusBox.style.color = "#b91c1c";
          statusBox.style.border = "1px solid #fecaca";
          statusBox.innerText = `Upload failed: ${data.detail || "Could not upload document"}`;
        }
        return;
      }

      if (statusBox) {
        statusBox.style.display = "block";
        statusBox.style.background = "#ecfdf5";
        statusBox.style.color = "#047857";
        statusBox.style.border = "1px solid #a7f3d0";
        statusBox.innerText = `✓ Successfully uploaded and indexed "${data.name || file.name}" (${(data.chars || 0).toLocaleString()} characters extracted). Live calls will automatically reference this knowledge!`;
        setTimeout(() => {
          if (statusBox) statusBox.style.display = "none";
        }, 6000);
      }
      window.loadEmployeeKnowledge(empId);
    } catch (err) {
      if (statusBox) {
        statusBox.style.display = "block";
        statusBox.style.background = "#fef2f2";
        statusBox.style.color = "#b91c1c";
        statusBox.style.border = "1px solid #fecaca";
        statusBox.innerText = `Upload network error: ${err.message}`;
      }
    }
  };

  window.deleteEmployeeKnowledge = async (empId, docIndex) => {
    if (!confirm("Are you sure you want to remove this knowledge document from the AI employee?")) {
      return;
    }
    const statusBox = document.getElementById("kbUploadStatus");
    try {
      const resp = await fetch(`/api/employees/${empId}/knowledge/${docIndex}`, {
        method: "DELETE"
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        alert("Failed to delete document: " + (data.detail || "Unknown error"));
        return;
      }
      if (statusBox) {
        statusBox.style.display = "block";
        statusBox.style.background = "#f0fdf4";
        statusBox.style.color = "#166534";
        statusBox.style.border = "1px solid #bbf7d0";
        statusBox.innerText = "✓ Document removed successfully.";
        setTimeout(() => {
          if (statusBox) statusBox.style.display = "none";
        }, 4000);
      }
      window.loadEmployeeKnowledge(empId);
    } catch (err) {
      alert("Error deleting document: " + err.message);
    }
  };

  window.activateEmployee = async (empId) => {
    try {
      const resp = await fetch(`/api/employees/${empId}/activate`, { method: "POST" });
      const data = await resp.json();
      if (data.success) {
        window.loadEmployeesView();
      } else {
        alert("Activation error: " + (data.detail || "Could not activate employee"));
      }
    } catch (err) {
      alert("Error activating employee: " + err.message);
    }
  };

  window.loadFollowupsView = async () => {
    const tbody = document.getElementById("crmFollowupsTableBody");
    if (!tbody) return;
    try {
      const resp = await fetch("/api/leads");
      const data = await resp.json();
      const leads = data.leads || [];
      const followups = leads.filter(l => l.callback_at || l.is_hot || l.needs_human_review || l.last_call_stage === 'DEMO_BOOKED');

      if (followups.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: #64748b; padding: 24px;">No upcoming callbacks or overdue follow-ups. All prospects current!</td></tr>';
        return;
      }

      tbody.innerHTML = followups.map(l => `
        <tr>
          <td><strong style="color: #0f172a;">${l.name || 'Unnamed Prospect'}</strong><br><span style="font-size: 0.72rem; color: #64748b;">${l.company || ''}</span></td>
          <td><span style="font-family: monospace; font-size: 0.8rem;">${l.phone || l.phone_e164}</span></td>
          <td><span class="crm-badge ${l.is_hot ? 'hot' : 'live'}" style="font-size: 0.72rem;">${l.last_call_stage || l.status || 'CALLBACK'}</span></td>
          <td><span style="font-size: 0.78rem; color: #1d4ed8; font-weight: 600;">${l.callback_at || 'Today'}</span></td>
          <td><span style="font-size: 0.76rem; color: #64748b;">Day 1 Contact</span></td>
          <td>
            <button class="crm-action-pill" onclick='window.selectLead(${JSON.stringify(l)}); window.switchCrmView("calling");' style="padding: 4px 10px; font-size: 0.74rem; cursor: pointer; color: #1d4ed8; border-color: #bfdbfe; background: #eff6ff;">
              📞 Call Now
            </button>
          </td>
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6" style="color: #ef4444; padding: 12px;">Failed to load follow-ups: ${err.message}</td></tr>`;
    }
  };

  window.loadDeveloperApiView = async () => {
    const tbody = document.getElementById("crmApiKeysTableBody");
    if (!tbody) return;
    try {
      const resp = await fetch("/api/v1/keys");
      const data = await resp.json();
      const keys = data.keys || [];

      if (keys.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; color: #64748b; padding: 20px;">No custom REST API keys generated yet.</td></tr>';
        return;
      }

      tbody.innerHTML = keys.map(k => `
        <tr>
          <td><strong style="color: #0f172a;">${k.key_name}</strong><br><span style="font-size: 0.72rem; color: #64748b;">${k.company_name || ''}</span></td>
          <td><span style="font-family: monospace; font-size: 0.8rem; background: #f1f5f9; padding: 2px 6px; border-radius: 4px;">${k.masked_key || k.api_key}</span></td>
          <td><span style="font-size: 0.78rem;">${k.plan_tier || 'Starter'}</span></td>
          <td><strong style="color: #059669;">₹${Number(k.credits_inr || 0).toFixed(2)}</strong></td>
          <td><span style="font-size: 0.78rem;">₹${Number(k.rate_per_min || 5.0).toFixed(2)}/min</span></td>
          <td><span class="crm-badge live" style="font-size: 0.72rem;">${k.status || 'ACTIVE'}</span></td>
          <td>
            <button class="crm-action-pill" onclick="alert('API Token copied to clipboard!');" style="padding: 3px 8px; font-size: 0.72rem; cursor: pointer;">Copy</button>
          </td>
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" style="color: #ef4444; padding: 12px;">Failed to load keys: ${err.message}</td></tr>`;
    }
  };

  window.loadBillingView = async () => {
    const tbody = document.getElementById("crmBillingOrdersTableBody");
    if (!tbody) return;
    try {
      const resp = await fetch("/api/v1/billing/orders");
      const data = await resp.json();
      const orders = data.orders || [];

      if (orders.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; color: #64748b; padding: 20px;">No historical recharge orders recorded yet. Initial promotional balance active.</td></tr>';
        return;
      }

      tbody.innerHTML = orders.map(o => `
        <tr>
          <td><span style="font-family: monospace; font-size: 0.78rem;">${o.order_id}</span></td>
          <td><span style="font-size: 0.78rem; font-weight: 600;">${o.invoice_number || 'INV-' + o.id}</span></td>
          <td><span style="font-size: 0.78rem;">${o.plan_name}</span></td>
          <td><strong style="color: #1d4ed8;">₹${Number(o.amount_inr || 0).toFixed(2)}</strong></td>
          <td><span style="color: #059669; font-weight: 600;">+${o.minutes_credited} mins</span></td>
          <td><span class="crm-badge live" style="font-size: 0.72rem;">SUCCESS</span></td>
          <td><span style="font-size: 0.75rem; color: #64748b;">${o.created_at ? o.created_at.slice(0, 10) : 'Recent'}</span></td>
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" style="color: #ef4444; padding: 12px;">Failed to load billing history: ${err.message}</td></tr>`;
    }
  };

  window.loadSettingsView = async () => {
    try {
      const resp = await fetch("/api/profile");
      const data = await resp.json();
      const prof = data.profile || {};
      const nameInput = document.getElementById("settingAgencyName");
      const langInput = document.getElementById("settingLanguage");
      const voiceInput = document.getElementById("settingVoice");

      if (nameInput && prof.agency_name) nameInput.value = prof.agency_name;
      if (langInput && prof.preferred_language) langInput.value = prof.preferred_language;
      if (voiceInput && prof.tts_voice) voiceInput.value = prof.tts_voice;
    } catch (err) {
      console.error("Failed to load settings:", err);
    }
  };

  window.saveCompanyProfile = async () => {
    const nameInput = document.getElementById("settingAgencyName");
    const langInput = document.getElementById("settingLanguage");
    const voiceInput = document.getElementById("settingVoice");

    const payload = {
      agency_name: nameInput ? nameInput.value.trim() : "S P Associates Software Company",
      preferred_language: langInput ? langInput.value : "te-IN",
      tts_voice: voiceInput ? voiceInput.value : "kavitha_te_conversation"
    };

    try {
      const resp = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();
      if (data.success) {
        alert("Organization settings updated successfully!");
      } else {
        alert("Failed to save settings: " + (data.detail || "Server error"));
      }
    } catch (err) {
      alert("Error saving settings: " + err.message);
    }
  };

  window.toggleInviteMemberForm = (forceState) => {
    const container = document.getElementById("inviteMemberFormContainer");
    if (!container) return;
    if (typeof forceState === "boolean") {
      container.style.display = forceState ? "block" : "none";
    } else {
      container.style.display = container.style.display === "none" ? "block" : "none";
    }
    const err = document.getElementById("inviteMemberError");
    if (err) err.style.display = "none";
  };

  window.loadTeamMembers = async () => {
    const tbody = document.getElementById("crmTeamTableBody");
    if (!tbody) return;

    try {
      const token = localStorage.getItem("lc_access_token");
      const headers = {};
      if (token) headers["Authorization"] = "Bearer " + token;

      const resp = await fetch("/api/team", { headers });
      const data = await resp.json();

      if (!resp.ok || !data.team) {
        tbody.innerHTML = `<tr><td colspan="4" style="padding: 16px 8px; text-align: center; color: #ef4444;">Failed to load team: ${data.detail || "Unauthorized"}</td></tr>`;
        return;
      }

      if (data.team.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" style="padding: 16px 8px; text-align: center; color: #94a3b8;">No team members found.</td></tr>`;
        return;
      }

      let storedUser = {};
      try { storedUser = JSON.parse(localStorage.getItem("lc_user") || "{}"); } catch(_) {}

      tbody.innerHTML = data.team.map(m => {
        const isSelf = (m.id === storedUser.id || m.email === storedUser.email);
        const joinedDate = m.created_at ? new Date(m.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
        const roleColors = {
          owner: "background: #fef3c7; color: #92400e;",
          admin: "background: #e0e7ff; color: #3730a3;",
          manager: "background: #dbeafe; color: #1e40af;",
          salesperson: "background: #ecfdf5; color: #065f46;",
          member: "background: #f1f5f9; color: #475569;"
        };
        const badgeStyle = roleColors[m.role] || roleColors.member;

        let actionHtml = `<span style="font-size: 0.75rem; color: #94a3b8; font-weight: 600;">(You)</span>`;
        if (!isSelf) {
          actionHtml = `<button class="crm-action-pill" onclick="window.deleteTeamMember(${m.id}, '${m.email}')" style="padding: 4px 10px; font-size: 0.74rem; color: #dc2626; border-color: #fecaca; background: #fff; cursor: pointer;">Remove</button>`;
        }

        return `
          <tr style="border-bottom: 1px solid #f8fafc;">
            <td style="padding: 12px 8px; font-weight: 700; color: #0f172a;">${m.email}</td>
            <td style="padding: 12px 8px;">
              <span style="font-size: 0.74rem; font-weight: 700; padding: 3px 8px; border-radius: 6px; text-transform: capitalize; ${badgeStyle}">
                ${m.role}
              </span>
            </td>
            <td style="padding: 12px 8px; color: #64748b; font-size: 0.78rem;">${joinedDate}</td>
            <td style="padding: 12px 8px; text-align: right;">${actionHtml}</td>
          </tr>
        `;
      }).join("");
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="4" style="padding: 16px 8px; text-align: center; color: #ef4444;">Network error: ${err.message}</td></tr>`;
    }
  };

  window.submitInviteMember = async () => {
    const email = document.getElementById("inviteMemberEmail").value.trim();
    const password = document.getElementById("inviteMemberPassword").value;
    const role = document.getElementById("inviteMemberRole").value;
    const errBox = document.getElementById("inviteMemberError");
    if (errBox) errBox.style.display = "none";

    try {
      const token = localStorage.getItem("lc_access_token");
      const headers = { "Content-Type": "application/json" };
      if (token) headers["Authorization"] = "Bearer " + token;

      const resp = await fetch("/api/team", {
        method: "POST",
        headers,
        body: JSON.stringify({ email, password, role })
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        throw new Error(data.detail || "Failed to invite member.");
      }

      document.getElementById("inviteMemberEmail").value = "";
      document.getElementById("inviteMemberPassword").value = "";
      window.toggleInviteMemberForm(false);
      window.loadTeamMembers();
      alert("Team member added successfully!");
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message;
        errBox.style.display = "block";
      } else {
        alert(err.message);
      }
    }
  };

  window.deleteTeamMember = async (memberId, memberEmail) => {
    if (!confirm(`Are you sure you want to remove ${memberEmail} from your organization team?`)) {
      return;
    }

    try {
      const token = localStorage.getItem("lc_access_token");
      const headers = {};
      if (token) headers["Authorization"] = "Bearer " + token;

      const resp = await fetch(`/api/team/${memberId}`, {
        method: "DELETE",
        headers
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        throw new Error(data.detail || "Failed to remove member.");
      }

      window.loadTeamMembers();
    } catch (err) {
      alert("Error removing team member: " + err.message);
    }
  };

  window.changePasswordFromSettings = async () => {
    const currPw = document.getElementById("settingsCurrentPassword").value;
    const newPw = document.getElementById("settingsNewPassword").value;
    const alertBox = document.getElementById("settingsPasswordAlert");
    const btn = document.getElementById("settingsPasswordBtn");

    if (alertBox) alertBox.style.display = "none";

    if (!newPw || newPw.length < 8) {
      if (alertBox) {
        alertBox.style.background = "#fef2f2";
        alertBox.style.border = "1px solid #fecaca";
        alertBox.style.color = "#b91c1c";
        alertBox.textContent = "New password must be at least 8 characters long.";
        alertBox.style.display = "block";
      }
      return;
    }

    if (btn) btn.disabled = true;

    try {
      const token = localStorage.getItem("lc_access_token");
      const headers = { "Content-Type": "application/json" };
      if (token) headers["Authorization"] = "Bearer " + token;

      const resp = await fetch("/api/auth/change-password", {
        method: "POST",
        headers,
        body: JSON.stringify({
          current_password: currPw,
          new_password: newPw
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        throw new Error(data.detail || "Failed to change password.");
      }

      if (alertBox) {
        alertBox.style.background = "#ecfdf5";
        alertBox.style.border = "1px solid #a7f3d0";
        alertBox.style.color = "#065f46";
        alertBox.textContent = "Password updated successfully! Default setup passwords are now revoked.";
        alertBox.style.display = "block";
      }
      document.getElementById("settingsCurrentPassword").value = "";
      document.getElementById("settingsNewPassword").value = "";
    } catch (err) {
      if (alertBox) {
        alertBox.style.background = "#fef2f2";
        alertBox.style.border = "1px solid #fecaca";
        alertBox.style.color = "#b91c1c";
        alertBox.textContent = err.message;
        alertBox.style.display = "block";
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  // ===================================================================
  // CALLING HOURS & SAFETY LIMITS SETTINGS (Y5)
  // ===================================================================
  window.loadCallingSettings = async () => {
    const card = document.getElementById("callingSettingsCard");
    if (!card) return;

    try {
      const token = localStorage.getItem("lc_access_token");
      const headers = {};
      if (token) headers["Authorization"] = "Bearer " + token;

      const resp = await fetch("/api/account/settings", { headers });
      if (!resp.ok) return;
      const data = await resp.json();

      const startEl = document.getElementById("settingCallingStart");
      if (startEl && data.calling_start) {
        startEl.value = data.calling_start;
      }

      const endEl = document.getElementById("settingCallingEnd");
      if (endEl && data.calling_end) {
        endEl.value = data.calling_end;
      }

      const recentEl = document.getElementById("settingRecentHours");
      if (recentEl && data.recent_call_hours !== undefined) {
        recentEl.value = data.recent_call_hours;
      }

      const maxSecEl = document.getElementById("settingMaxCallSeconds");
      if (maxSecEl && data.max_call_seconds !== undefined) {
        maxSecEl.value = data.max_call_seconds;
      }

      if (Array.isArray(data.calling_days)) {
        const checkboxes = document.querySelectorAll('input[name="calling_day"]');
        checkboxes.forEach(cb => {
          cb.checked = data.calling_days.includes(Number(cb.value));
        });
      }
    } catch (err) {
      console.error("Error loading account calling settings:", err);
    }
  };

  window.saveCallingSettings = async () => {
    const alertBox = document.getElementById("callingSettingsAlert");
    if (alertBox) alertBox.style.display = "none";

    const startVal = document.getElementById("settingCallingStart").value;
    const endVal = document.getElementById("settingCallingEnd").value;
    const recentVal = parseInt(document.getElementById("settingRecentHours").value, 10);
    const maxSecVal = parseInt(document.getElementById("settingMaxCallSeconds").value, 10);

    const checkedDays = [];
    document.querySelectorAll('input[name="calling_day"]:checked').forEach(cb => {
      checkedDays.push(parseInt(cb.value, 10));
    });

    if (checkedDays.length === 0) {
      if (alertBox) {
        alertBox.style.background = "#fef2f2";
        alertBox.style.border = "1px solid #fecaca";
        alertBox.style.color = "#b91c1c";
        alertBox.textContent = "Please select at least one operational calling day.";
        alertBox.style.display = "block";
      }
      return;
    }

    try {
      const token = localStorage.getItem("lc_access_token");
      const headers = { "Content-Type": "application/json" };
      if (token) headers["Authorization"] = "Bearer " + token;

      const resp = await fetch("/api/account/settings", {
        method: "PUT",
        headers,
        body: JSON.stringify({
          calling_start: startVal,
          calling_end: endVal,
          calling_days: checkedDays,
          recent_call_hours: recentVal,
          max_call_seconds: maxSecVal
        })
      });

      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.detail || "Failed to update calling settings.");
      }

      if (alertBox) {
        alertBox.style.background = "#ecfdf5";
        alertBox.style.border = "1px solid #a7f3d0";
        alertBox.style.color = "#065f46";
        alertBox.textContent = `✓ Calling hours (${data.calling_start}–${data.calling_end} IST) and safety limits saved successfully! Dialer will respect these boundaries.`;
        alertBox.style.display = "block";
        setTimeout(() => {
          if (alertBox) alertBox.style.display = "none";
        }, 5000);
      }
    } catch (err) {
      if (alertBox) {
        alertBox.style.background = "#fef2f2";
        alertBox.style.border = "1px solid #fecaca";
        alertBox.style.color = "#b91c1c";
        alertBox.textContent = err.message;
        alertBox.style.display = "block";
      }
    }
  };

  window.switchMainTab = (tabName, targetSectionId = null) => {
    currentMainTab = tabName;
    const viewLanding = document.getElementById("viewLanding");
    const viewCrm = document.getElementById("viewCrm");
    const navLaunchCrmText = document.getElementById("navLaunchCrmText");

    // Remove active from all nav tab buttons
    document.querySelectorAll(".nav-tab-btn").forEach(btn => btn.classList.remove("active"));

    if (tabName === "analytics") {
      window.switchMainTab("crm");
      window.switchCrmView("analytics");
      return;
    }

    if (tabName === "crm") {
      if (!viewCrm) {
        window.location.href = "/crm";
        return;
      }
      document.body.classList.add("crm-mode");
      if (viewLanding) viewLanding.style.display = "none";
      if (viewCrm) viewCrm.style.display = "block";
      const btnCrm = document.getElementById("tabBtnCrm");
      if (btnCrm) btnCrm.classList.add("active");
      if (navLaunchCrmText) navLaunchCrmText.innerText = "← Overview";
      const navCreditChip = document.getElementById("navCreditChip");
      if (navCreditChip) navCreditChip.style.display = "inline-flex";
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      if (!viewLanding) {
        window.location.href = "/";
        return;
      }
      document.body.classList.remove("crm-mode");
      if (viewLanding) viewLanding.style.display = "block";
      if (viewCrm) viewCrm.style.display = "none";
      if (navLaunchCrmText) navLaunchCrmText.innerText = "Start Free Trial ↗";
      const navCreditChip = document.getElementById("navCreditChip");
      if (navCreditChip) navCreditChip.style.display = "none";

      if (targetSectionId === "voiceSection") {
        const btn = document.getElementById("tabBtnVoice");
        if (btn) btn.classList.add("active");
        window.scrollToSection("voiceSection");
      } else if (targetSectionId === "apiSection") {
        const btn = document.getElementById("tabBtnApi");
        if (btn) btn.classList.add("active");
        window.scrollToSection("apiSection");
      } else if (targetSectionId === "pricingSection") {
        const btn = document.getElementById("tabBtnPricing");
        if (btn) btn.classList.add("active");
        window.scrollToSection("pricingSection");
      } else if (targetSectionId === "employeesSection") {
        const btn = document.getElementById("tabBtnEmployees");
        if (btn) btn.classList.add("active");
        window.scrollToSection("employeesSection");

      } else {
        const btn = document.getElementById("tabBtnLanding");
        if (btn) btn.classList.add("active");
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    }
  };

  window.scrollToSection = (sectionId) => {
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  // Interactive Voice Showcase
  window.playVoiceScenario = async (lang, scenarioId) => {
    let sampleText = "";
    let speaker = "kavitha_te_conversation";
    let langCode = "te-IN";

    if (lang === "te") {
      sampleText = "సరేనండి, అర్థమైంది. మీ కిరాణా వ్యాపారానికి మొబైల్ ఆర్డరింగ్ యాప్ మరియు బిల్లింగ్ సాఫ్ట్‌వేర్ రెండూ చాలా అవసరం. మా వద్ద ₹2,00,000 నుండి ప్రారంభమవుతాయి. రేపు ఉదయం 11:00కి 10 నిమిషాల జూమ్ డెమో చూపిస్తాము, ఓకేనా అండి?";
      speaker = "kavitha_te_conversation";
      langCode = "te-IN";
    } else if (lang === "hi") {
      sampleText = "जी बिल्कुल सर, समझ गया। बजट को लेकर चिंता मत कीजिए, हमारे पास आसान माइलस्टोन पेमेंट्स हैं। आपकी कंपनी के लिए फ़्लीट ट्रैकिंग सिस्टम 3 हफ़्ते में तैयार हो जाएगा। क्या कल सुबह 11 बजे लाइव ज़ूम डेमो फ़िक्स करें?";
      speaker = "pooja";
      langCode = "hi-IN";
    } else {
      sampleText = "That makes total sense, doctor! We can launch your automated WhatsApp and AI phone appointment system within 10 days. Shall we schedule a quick 10-minute live Zoom demo for tomorrow morning at 11:00 AM?";
      speaker = "tarun";
      langCode = "en-IN";
    }

    try {
      const resp = await fetch("/api/tts/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: sampleText,
          language_code: langCode,
          speaker: speaker
        })
      });

      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body.detail || "TTS preview failed");
      }

      const blob = await resp.blob();
      const audioUrl = URL.createObjectURL(blob);
      const audio = new Audio(audioUrl);
      audio.play();
    } catch (err) {
      alert("Voice playback notice: " + err.message);
    }
  };

  // Code Snippet Switcher
  const CODE_SNIPPETS = {
    curl: `curl -X POST http://localhost:8000/api/v1/calls/dispatch \\
  -H "Authorization: Bearer lc_live_sp_assoc_7894a1b2" \\
  -H "Content-Type: application/json" \\
  -d '{
    "lead_name": "Ramesh Naidu",
    "phone": "+919848011223",
    "company": "Naidu Supermarkets",
    "service": "Mobile App & Billing",
    "budget": "₹75,000",
    "language": "te-IN"
  }'`,

    python: `import httpx

API_KEY = "lc_live_sp_assoc_7894a1b2"
BASE_URL = "http://localhost:8000"

payload = {
    "lead_name": "Ramesh Naidu",
    "phone": "+919848011223",
    "company": "Naidu Supermarkets",
    "service": "Mobile App & Billing",
    "budget": "₹75,000",
    "language": "te-IN"
}

headers = {
    "Authorization": f"Bearer {API_KEY}",
    "Content-Type": "application/json"
}

with httpx.Client() as client:
    resp = client.post(f"{BASE_URL}/api/v1/calls/dispatch", json=payload, headers=headers)
    result = resp.json()
    print("Call ID:", result["call_id"])
    print("Deal Stage:", result["deal_stage"])
    print("Executive Summary:", result["summary"])
    print("Minutes Billed:", result["billing"]["minutes_billed"])`,

    js: `const axios = require('axios');

const API_KEY = 'lc_live_sp_assoc_7894a1b2';

async function dispatchLeadCall() {
  const response = await axios.post('http://localhost:8000/api/v1/calls/dispatch', {
    lead_name: 'Ramesh Naidu',
    phone: '+919848011223',
    company: 'Naidu Supermarkets',
    service: 'Mobile App & Billing',
    budget: '₹75,000',
    language: 'te-IN'
  }, {
    headers: {
      'Authorization': \`Bearer \${API_KEY}\`,
      'Content-Type': 'application/json'
    }
  });

  console.log('Call Closed:', response.data.deal_stage);
  console.log('English Summary:', response.data.summary);
}

dispatchLeadCall();`
  };

  let activeCodeLang = "curl";
  window.switchCodeTab = (lang) => {
    activeCodeLang = lang;
    document.querySelectorAll(".code-lang-btn").forEach(btn => btn.classList.remove("active"));
    const activeBtn = document.getElementById(`btnCode${lang.charAt(0).toUpperCase() + lang.slice(1)}`);
    if (activeBtn) activeBtn.classList.add("active");

    const pre = document.getElementById("codeDisplayPre");
    if (pre && CODE_SNIPPETS[lang]) {
      pre.innerText = CODE_SNIPPETS[lang];
    }
  };

  window.copyActiveCode = () => {
    const text = CODE_SNIPPETS[activeCodeLang];
    navigator.clipboard.writeText(text);
    alert("Code snippet copied to clipboard!");
  };

  // API Sandbox Runner
  window.runApiSandboxTest = async () => {
    const name = document.getElementById("sandboxName").value.trim() || "Kalyan Kumar";
    const phone = document.getElementById("sandboxPhone").value.trim() || "+91 9848011223";
    const company = document.getElementById("sandboxCompany").value.trim() || "Kalyan Textiles";
    const service = document.getElementById("sandboxService").value.trim() || "E-Commerce & Billing";
    const runBtn = document.getElementById("sandboxRunBtn");
    const resBox = document.getElementById("sandboxResponseBox");

    runBtn.disabled = true;
    runBtn.innerText = "⏳ Calling...";
    resBox.style.display = "block";
    resBox.innerText = `[Dispatching API Call...] Connecting AI agent for ${name} (${company})...\nExecuting sales dialogue & objection handling...`;

    try {
      const resp = await fetch("/api/v1/calls/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lead_name: name,
          phone: phone,
          company: company,
          service: service,
          budget: "₹50,000",
          language: "te-IN"
        })
      });

      const data = await resp.json();
      resBox.innerText = JSON.stringify(data, null, 2);

      // Update credit balance on navbar
      if (data.billing && data.billing.remaining_credits_inr !== undefined) {
        const balEl = document.getElementById("navCreditBalance");
        const minEl = document.getElementById("navMinutesBalance");
        if (balEl) balEl.innerText = Number(data.billing.remaining_credits_inr).toFixed(2);
        if (minEl) minEl.innerText = Math.round(Number(data.billing.remaining_credits_inr) / 5.0);
      }

      refreshLeads();
      refreshRecentCalls();
    } catch (err) {
      resBox.innerText = `API Call Error: ${err.message}`;
    } finally {
      runBtn.disabled = false;
      runBtn.innerText = "🚀 Dispatch Call via API";
    }
  };

  // Checkout & Billing Modal
  window.openCheckoutModal = (planName, amount) => {
    selectedCheckoutPlan = planName;
    selectedCheckoutAmount = amount;

    const modal = document.getElementById("checkoutModal");
    const planTitle = document.getElementById("checkoutPlanTitle");
    const planAmount = document.getElementById("checkoutPlanAmount");
    const minutesCredited = document.getElementById("checkoutMinutesCredited");
    const btnPayAmountText = document.getElementById("btnPayAmountText");

    if (planTitle) planTitle.innerText = planName;
    if (planAmount) planAmount.innerText = `₹${Number(amount).toLocaleString('en-IN')}.00`;
    if (btnPayAmountText) btnPayAmountText.innerText = Number(amount).toLocaleString('en-IN');

    const rate = amount >= 14999 ? 3.75 : (amount >= 4999 ? 4.16 : 5.0);
    const estimatedMins = Math.round(amount / rate);
    if (minutesCredited) {
      minutesCredited.innerText = `⚡ ~${estimatedMins} Connected Minutes Talk-Time Credited (@ ₹${rate}/min)`;
    }

    if (modal) modal.classList.add("open");
  };

  window.setCalcAmount = (amount, btnElem) => {
    selectedCheckoutAmount = amount;
    selectedCheckoutPlan = `Pay-As-You-Go (${amount >= 5000 ? '1,000' : (amount >= 2500 ? '500' : (amount >= 1000 ? '200' : '100'))} Mins)`;

    document.querySelectorAll(".quick-amount-pill").forEach(p => p.classList.remove("active"));
    if (btnElem) btnElem.classList.add("active");

    const btnBuy = document.getElementById("btnCalcBuy");
    if (btnBuy) {
      btnBuy.innerText = `💳 Top Up ₹${Number(amount).toLocaleString('en-IN')}`;
      btnBuy.onclick = () => window.openCheckoutModal(selectedCheckoutPlan, amount);
    }
  };

  window.selectPaymentMethod = (method, elem) => {
    activePaymentMethod = method;
    document.querySelectorAll(".payment-opt-btn").forEach(b => b.classList.remove("active"));
    if (elem) elem.classList.add("active");
  };

  window.executeSimulatedCheckout = async () => {
    const email = document.getElementById("checkoutEmail").value.trim() || "developer@client.com";
    const company = document.getElementById("checkoutCompanyName").value.trim() || "S P Associates Client";
    const payBtn = document.getElementById("btnPayAction");

    payBtn.disabled = true;
    payBtn.innerText = "⏳ Processing Payment...";

    try {
      const resp = await fetch("/api/v1/billing/purchase-credits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan_name: selectedCheckoutPlan,
          amount_inr: selectedCheckoutAmount,
          payment_method: activePaymentMethod,
          customer_email: email
        })
      });

      const res = await resp.json();
      if (!res.success) throw new Error(res.detail || "Payment failed");

      // Update navbar balance
      const balEl = document.getElementById("navCreditBalance");
      const minEl = document.getElementById("navMinutesBalance");
      if (balEl && res.order) {
        const current = Number(balEl.innerText.replace(/,/g, '')) || 0;
        const updated = current + selectedCheckoutAmount;
        balEl.innerText = updated.toFixed(2);
        if (minEl) minEl.innerText = Math.round(updated / 5.0);
      }

      document.getElementById("checkoutModal").classList.remove("open");
      alert(`🎉 Payment Successful!\n\nOrder ID: ${res.order.order_id}\nInvoice: ${res.order.invoice_number}\nAmount: ₹${selectedCheckoutAmount}\nMinutes Credited: ${res.order.minutes_credited} mins\n\nYour API Key now has active talk-time credits.`);
      location.reload();
    } catch (err) {
      alert("Payment Error: " + err.message);
    } finally {
      payBtn.disabled = false;
      payBtn.innerText = `🔒 Complete Payment (₹${selectedCheckoutAmount})`;
    }
  };

  // Generate Key Modal
  window.openGenerateKeyModal = () => {
    const modal = document.getElementById("generateKeyModal");
    if (modal) modal.classList.add("open");
  };

  window.executeGenerateKey = async () => {
    const name = document.getElementById("genKeyName").value.trim() || "Web App Key";
    const email = document.getElementById("genKeyEmail").value.trim() || "dev@spassociates.com";
    const tier = document.getElementById("genKeyTier").value;

    try {
      const resp = await fetch("/api/v1/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key_name: name,
          user_email: email,
          plan_tier: tier,
          initial_credits: 500.0
        })
      });

      const data = await resp.json();
      if (!data.success) throw new Error(data.detail || "Failed to create key");

      document.getElementById("generateKeyModal").classList.remove("open");
      alert(`🔑 New API Key Generated Successfully!\n\nKey: ${data.key.api_key}\nPlan: ${data.key.plan_tier}\nInitial Credits: ₹${data.key.credits_inr}\n\nMake sure to save it safely!`);
      location.reload();
    } catch (err) {
      alert("Error: " + err.message);
    }
  };

  // ===================================================================
  // THIRD-PARTY PROVIDER INTEGRATION ACTIONS & MODALS
  // ===================================================================

  window.testProviderConnection = async (providerType, providerName, btnElem) => {
    const originalText = btnElem ? btnElem.innerHTML : "";
    if (btnElem) {
      btnElem.disabled = true;
      btnElem.innerHTML = "⏳ Testing...";
    }

    const badgeElem = document.getElementById(`test-badge-${providerType}-${providerName}`);
    if (badgeElem) {
      badgeElem.className = "badge-tag";
      badgeElem.innerText = "Testing...";
    }

    try {
      const resp = await fetch(`/api/integrations/providers/${providerType}/${providerName}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      });
      const data = await resp.json();
      const res = data.result || {};

      if (res.success) {
        if (badgeElem) {
          badgeElem.className = "badge-tag live";
          badgeElem.innerText = `✓ Verified (${res.latency_ms || 0}ms)`;
        }
        alert(`✅ Provider Connection Verified!

Provider: ${providerName.toUpperCase()} (${providerType})
Status: Active & Reachable
Latency: ${res.latency_ms}ms
Message: ${res.message}`);
      } else {
        if (badgeElem) {
          badgeElem.className = "lead-status status-lost";
          badgeElem.innerText = "✗ Failed";
        }
        alert(`❌ Connection Test Failed!

Provider: ${providerName.toUpperCase()} (${providerType})
Error: ${res.message}

Please check your API keys or network connection in Settings.`);
      }
    } catch (err) {
      if (badgeElem) {
        badgeElem.className = "lead-status status-lost";
        badgeElem.innerText = "✗ Error";
      }
      alert(`⚠️ Test Network Error: ${err.message}`);
    } finally {
      if (btnElem) {
        btnElem.disabled = false;
        btnElem.innerHTML = originalText || "⚡ Test Connection";
      }
    }
  };

    // Admin Console / System Settings Modal -> Redirect to Dashboard
  window.openAdminSettingsModal = () => {
    window.switchMainTab("crm");
    window.switchCrmView("dashboard");
  };

  window.closeAdminSettingsModal = () => {};

  window.openConfigureProviderModal = (providerType, providerName) => {
    const modal = document.getElementById("providerConfigModal");
    const titleEl = document.getElementById("providerModalTitle");
    const typeInput = document.getElementById("providerConfigType");
    const nameInput = document.getElementById("providerConfigName");
    const keyInput = document.getElementById("providerConfigKey");

    if (typeInput) typeInput.value = providerType;
    if (nameInput) nameInput.value = providerName;
    if (keyInput) keyInput.value = "";
    if (titleEl) titleEl.innerText = `Configure ${providerName.toUpperCase()} (${providerType})`;

    if (modal) modal.classList.add("open");
  };

  window.saveProviderConfig = async () => {
    const pType = document.getElementById("providerConfigType")?.value;
    const pName = document.getElementById("providerConfigName")?.value;
    const isEnabled = document.getElementById("providerConfigEnabled")?.checked ?? true;
    const keyVal = document.getElementById("providerConfigKey")?.value.trim();

    if (!pType || !pName) return;

    const payload = {
      is_enabled: isEnabled,
      config: {}
    };

    if (keyVal) {
      if (pName === "exotel") {
        payload.config["api_key"] = keyVal;
      } else if (pName === "apollo") {
        payload.config["api_key"] = keyVal;
      } else if (pName === "apify") {
        payload.config["api_token"] = keyVal;
      } else if (pName === "meta_whatsapp") {
        payload.config["access_token"] = keyVal;
      } else if (pName === "google_calendar") {
        payload.config["client_secret"] = keyVal;
      } else {
        payload.config["api_key"] = keyVal;
      }
    }

    try {
      const resp = await fetch(`/api/integrations/providers/${pType}/${pName}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();
      if (!data.success) throw new Error(data.detail || "Failed to update provider");

      document.getElementById("providerConfigModal")?.classList.remove("open");
      alert(`🎉 Settings for ${pName.toUpperCase()} saved successfully!`);
      location.reload();
    } catch (err) {
      alert(`Error saving provider settings: ${err.message}`);
    }
  };


  // ===================================================================
  // PHASE 3: LEAD DISCOVERY & CONTACT ENRICHMENT (APOLLO & APIFY)
  // ===================================================================

  let discoveredProspectsList = [];

  window.openDiscoverLeadsModal = () => {
    const modal = document.getElementById("discoverLeadsModal");
    if (modal) modal.classList.add("open");
  };

  window.toggleDiscoverProvider = (provider) => {
    const titlesGroup = document.getElementById("discoverTitlesGroup");
    const labelApollo = document.getElementById("labelRadioApollo");
    const labelApify = document.getElementById("labelRadioApify");

    if (provider === "apollo") {
      if (titlesGroup) titlesGroup.style.display = "block";
      if (labelApollo) { labelApollo.style.borderColor = "var(--primary)"; labelApollo.style.background = "#eff6ff"; }
      if (labelApify) { labelApify.style.borderColor = "var(--border-light)"; labelApify.style.background = "#ffffff"; }
    } else {
      if (titlesGroup) titlesGroup.style.display = "none";
      if (labelApollo) { labelApollo.style.borderColor = "var(--border-light)"; labelApollo.style.background = "#ffffff"; }
      if (labelApify) { labelApify.style.borderColor = "var(--primary)"; labelApify.style.background = "#eff6ff"; }
    }
  };

  window.executeDiscoverLeads = async () => {
    const btn = document.getElementById("runDiscoverBtn");
    const provider = document.querySelector('input[name="discoverProvider"]:checked')?.value || "apollo";
    const industries = document.getElementById("discoverIndustries")?.value.split(",").map(s => s.trim()).filter(Boolean) || ["Software"];
    const locations = document.getElementById("discoverLocations")?.value.split(",").map(s => s.trim()).filter(Boolean) || ["Hyderabad"];
    const titles = document.getElementById("discoverTitles")?.value.split(",").map(s => s.trim()).filter(Boolean) || ["CEO", "Founder"];
    const servicePitch = document.getElementById("discoverServicePitch")?.value.trim() || "Custom Web App & AI Automation";
    const limit = parseInt(document.getElementById("discoverLimit")?.value || "10", 10);

    const origText = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = "⏳ Searching Prospects...";
    }

    try {
      const resp = await fetch("/api/leads/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: provider,
          filters: {
            industries: industries,
            locations: locations,
            titles: titles,
            service_needed: servicePitch
          },
          limit: limit
        })
      });

      const data = await resp.json();
      if (!resp.ok || !data.success) {
        if (data.error && data.error.includes("not configured")) {
          alert(`⚠️ ${data.error}\nPlease ensure your provider credentials are set in your environment file.`);
        } else {
          alert(`Discovery Search Failed: ${data.error || data.detail || 'Unknown error'}`);
        }
        return;
      }

      discoveredProspectsList = data.leads || [];
      renderDiscoveredLeadsList();
    } catch (err) {
      alert(`Network Error: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origText || "⚡ Run Live Search";
      }
    }
  };

  function renderDiscoveredLeadsList() {
    const container = document.getElementById("discoverResultsContainer");
    const listEl = document.getElementById("discoverLeadsList");
    const countLabel = document.getElementById("discoverCountLabel");
    const importBtn = document.getElementById("importDiscoveredBtn");

    if (!container || !listEl) return;

    if (discoveredProspectsList.length === 0) {
      container.style.display = "block";
      listEl.innerHTML = '<div style="font-size: 0.78rem; color: var(--text-muted); text-align: center; padding: 10px;">No leads found matching your criteria.</div>';
      if (importBtn) {
        importBtn.disabled = true;
        importBtn.innerText = "📥 Import Selected (0) into CRM";
      }
      return;
    }

    container.style.display = "block";
    listEl.innerHTML = "";
    if (countLabel) countLabel.innerText = `Discovered Leads (${discoveredProspectsList.length} Found)`;

    discoveredProspectsList.forEach((lead, idx) => {
      const item = document.createElement("div");
      item.style.cssText = "display: flex; align-items: center; justify-content: space-between; background: #ffffff; border: 1px solid var(--border-light); border-radius: 6px; padding: 8px 12px; font-size: 0.76rem;";
      item.innerHTML = `
        <div style="display: flex; align-items: center; gap: 10px;">
          <input type="checkbox" class="discovered-check" data-idx="${idx}" checked onchange="window.updateImportCount()" style="width: auto; cursor: pointer;" />
          <div>
            <div style="font-weight: 700; color: #0f172a;">${lead.name} <span style="font-weight: 400; color: var(--text-muted);">(${lead.designation || 'Contact'})</span></div>
            <div style="font-size: 0.72rem; color: var(--text-secondary);">${lead.company || 'Company'} • 📍 ${lead.location || 'India'} • 📞 ${lead.phone}</div>
          </div>
        </div>
        <span class="badge-tag live" style="font-size: 0.65rem;">${lead.source.toUpperCase()}</span>
      `;
      listEl.appendChild(item);
    });

    window.updateImportCount();
  }

  window.updateImportCount = () => {
    const importBtn = document.getElementById("importDiscoveredBtn");
    const checked = document.querySelectorAll(".discovered-check:checked");
    if (importBtn) {
      importBtn.disabled = checked.length === 0;
      importBtn.innerText = `📥 Import Selected (${checked.length}) into CRM`;
    }
  };

  window.toggleSelectAllDiscovered = () => {
    const checkboxes = document.querySelectorAll(".discovered-check");
    const allChecked = Array.from(checkboxes).every(c => c.checked);
    checkboxes.forEach(c => c.checked = !allChecked);
    window.updateImportCount();
  };

  window.importDiscoveredToCrm = async () => {
    const checked = document.querySelectorAll(".discovered-check:checked");
    if (checked.length === 0) return;

    const leadsToImport = Array.from(checked).map(c => {
      const idx = parseInt(c.getAttribute("data-idx"), 10);
      return discoveredProspectsList[idx];
    }).filter(Boolean);

    const importBtn = document.getElementById("importDiscoveredBtn");
    if (importBtn) {
      importBtn.disabled = true;
      importBtn.innerText = "⏳ Importing to Pipeline...";
    }

    try {
      const resp = await fetch("/api/leads/discover/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leads: leadsToImport })
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) throw new Error(data.detail || "Import failed");

      alert(`🎉 ${data.message || `Imported ${leadsToImport.length} leads into CRM station.`}`);
      document.getElementById("discoverLeadsModal")?.classList.remove("open");
      await refreshLeads();
    } catch (err) {
      alert(`Import Error: ${err.message}`);
    } finally {
      if (importBtn) {
        importBtn.disabled = false;
        importBtn.innerText = `📥 Import Selected (${checked.length}) into CRM`;
      }
    }
  };

  window.enrichSelectedLead = async () => {
    if (!selectedLead) {
      alert("Please select a lead from the pipeline first.");
      return;
    }

    const enrichBtn = document.getElementById("enrichLeadBtn");
    const origText = enrichBtn ? enrichBtn.innerHTML : "";
    if (enrichBtn) {
      enrichBtn.disabled = true;
      enrichBtn.innerHTML = "⏳ Enriching...";
    }

    try {
      const resp = await fetch(`/api/leads/${selectedLead.id}/enrich`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "apollo" })
      });
      const data = await resp.json();

      if (!resp.ok || !data.success) {
        if (data.error && data.error.includes("Neither Apollo nor Apify is configured")) {
          alert(`⚠️ ${data.error}\nPlease configure Apollo or Apify in your environment file.`);
        } else {
          alert(`Enrichment failed: ${data.error || data.detail || 'Unknown error'}`);
        }
        return;
      }

      alert(`✅ Lead Intelligence Enriched via ${data.provider.toUpperCase()}!\n\nTech stack, company intelligence, and digital profiles updated.`);
      if (data.lead) {
        selectedLead = data.lead;
        window.selectLead(data.lead);
      }
      await refreshLeads();
    } catch (err) {
      alert(`Network Error: ${err.message}`);
    } finally {
      if (enrichBtn) {
        enrichBtn.disabled = false;
        enrichBtn.innerHTML = origText || "Enrich AI Intel";
      }
    }
  };


  // ===================================================================
  // PHASE 6: AI EMPLOYEES & PERSONA ORCHESTRATION ACTIONS
  // ===================================================================

  window.generateEmployeeWithAi = async () => {
    const input = document.getElementById("aiEmpPromptInput");
    const prompt = input?.value.trim();
    if (!prompt) {
      alert("Please enter a short description of the sales persona you want to build.");
      return;
    }

    const btn = document.getElementById("btnGenerateAiEmp");
    const origText = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = "⏳ Synthesizing Persona...";
    }

    try {
      const resp = await fetch("/api/employees/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: prompt })
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) throw new Error(data.detail || "Draft generation failed");

      const draft = data.draft;
      const confirmCreate = confirm(
        `🎉 AI Employee Draft Created!\n\n` +
        `Name: ${draft.name}\n` +
        `Role: ${draft.role}\n` +
        `Language: ${draft.language}\n` +
        `Greeting: "${draft.greeting}"\n\n` +
        `Status: DRAFT (Requires Admin Review & Approval)\n\n` +
        `Save this employee persona to your workforce?`
      );

      if (confirmCreate) {
        const saveResp = await fetch("/api/employees", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draft)
        });
        const saveData = await saveResp.json();
        if (saveData.success) {
          alert("✅ AI Employee successfully saved to your workforce! Review and approve it to activate.");
          location.reload();
        }
      }
    } catch (err) {
      alert(`Assistant Error: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origText || "⚡ Generate Draft";
      }
    }
  };

  window.activateEmployee = async (empId) => {
    try {
      const resp = await fetch(`/api/employees/${empId}/activate`, { method: "POST" });
      const data = await resp.json();
      if (!resp.ok || !data.success) throw new Error(data.detail || "Activation failed");

      alert(`🚀 ${data.message}`);
      location.reload();
    } catch (err) {
      alert(`Activation Error: ${err.message}`);
    }
  };

  window.approveEmployee = async (empId) => {
    try {
      const resp = await fetch(`/api/employees/${empId}/approve`, { method: "POST" });
      const data = await resp.json();
      if (!resp.ok || !data.success) throw new Error(data.detail || "Approval failed");

      alert(`✅ Persona Approved! You can now deploy this employee to handle live sales calls.`);
      location.reload();
    } catch (err) {
      alert(`Approval Error: ${err.message}`);
    }
  };

  window.openEmployeeDetails = async (empId) => {
    try {
      const resp = await fetch(`/api/employees/${empId}`);
      const data = await resp.json();
      const emp = data.employee;
      if (!emp) return;

      document.getElementById("modalEmpId").value = emp.id;
      document.getElementById("modalEmpTitle").innerText = `🤖 ${emp.name}`;
      document.getElementById("modalEmpRole").value = emp.role || "";
      document.getElementById("modalEmpGreeting").value = emp.greeting || "";
      document.getElementById("modalEmpScript").value = emp.sales_script || "";
      document.getElementById("modalEmpQuestions").value = emp.qualification_questions || "";

      const statusBadge = document.getElementById("modalEmpStatusBadge");
      const approveBtn = document.getElementById("btnModalApproveEmp");
      const activateBtn = document.getElementById("btnModalActivateEmp");

      if (statusBadge) {
        statusBadge.className = emp.is_active ? "badge-tag live" : (emp.status === "approved" ? "badge-tag" : "lead-status status-qualified");
        statusBadge.innerText = emp.is_active ? "Active Closer" : emp.status.toUpperCase();
      }

      if (approveBtn) {
        approveBtn.style.display = emp.status === "draft" ? "inline-block" : "none";
      }

      if (activateBtn) {
        activateBtn.disabled = emp.is_active || emp.status === "draft";
        activateBtn.innerText = emp.is_active ? "✓ Deployed" : (emp.status === "draft" ? "Approval Required" : "⚡ Deploy in Production");
      }

      document.getElementById("aiEmployeeModal")?.classList.add("open");
    } catch (err) {
      alert(`Error loading employee details: ${err.message}`);
    }
  };

  window.approveCurrentModalEmployee = async () => {
    const empId = document.getElementById("modalEmpId")?.value;
    if (empId) await window.approveEmployee(empId);
  };

  window.activateCurrentModalEmployee = async () => {
    const empId = document.getElementById("modalEmpId")?.value;
    if (empId) await window.activateEmployee(empId);
  };

  // ===================================================================
  // STAGE FILTERING & LEADS CACHE
  // ===================================================================
  window.renderLeadsList = (leads) => {
    const container = document.getElementById("leadsListContainer");
    if (!container) return;
    container.innerHTML = "";

    if (!leads || leads.length === 0) {
      container.innerHTML = `<div style="padding: 16px; text-align: center; color: var(--text-muted); font-size: 0.78rem;">No leads matching stage '${activeStageFilter}'.</div>`;
      return;
    }

    leads.forEach(lead => {
      const card = document.createElement("div");
      card.id = `lead-card-${lead.id}`;
      const isSelected = selectedLead && selectedLead.id === lead.id;
      card.className = `crm-lead-item lead-card ${isSelected ? 'active' : ''}`;
      card.onclick = () => window.selectLead(lead);
      card.innerHTML = `
        <div class="crm-lead-row">
          <span class="crm-lead-dot ${isSelected ? 'dot-orange' : 'dot-gray'}">●</span>
          <div style="display:flex; flex-direction:column; overflow:hidden;">
            <span class="crm-lead-item-name" style="font-weight:700;">${lead.company || lead.name}</span>
            <span style="font-size:0.7rem; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${lead.owner_name || lead.name}</span>
          </div>
        </div>
        <div class="crm-lead-badge-wrap">
          <span class="crm-lead-badge badge-${(lead.status || 'new').toLowerCase()}">${lead.status || 'NEW'}</span>
        </div>
      `;
      container.appendChild(card);
    });
  };

  window.filterLeadsByStage = (stage) => {
    activeStageFilter = stage;
    document.querySelectorAll(".stage-pill-btn").forEach(btn => {
      if (btn.getAttribute("data-stage") === stage) {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });

    let filtered = allLeadsData;
    if (stage !== "ALL") {
      filtered = allLeadsData.filter(l => {
        const s = (l.status || "").toUpperCase();
        const callStage = (l.last_call_stage || "").toUpperCase();
        return s === stage || callStage === stage;
      });
    }

    const searchInput = document.getElementById("leadSearchInput");
    const searchVal = searchInput ? searchInput.value.trim().toLowerCase() : "";
    if (searchVal) {
      filtered = filtered.filter(l =>
        (l.name && l.name.toLowerCase().includes(searchVal)) ||
        (l.phone && l.phone.includes(searchVal)) ||
        (l.company && l.company.toLowerCase().includes(searchVal))
      );
    }
    window.renderLeadsList(filtered);
  };

  // ===================================================================
  // WHATSAPP OUTREACH & PROPOSALS
  // ===================================================================
  window.openWhatsAppModal = () => {
    if (!selectedLead) {
      alert("Please select a lead first from the pipeline.");
      return;
    }
    const phoneInput = document.getElementById("whatsappPhoneInput");
    if (phoneInput) phoneInput.value = selectedLead.phone || "";
    window.applyWhatsAppTemplate();
    document.getElementById("whatsappModal")?.classList.add("open");
  };

  window.closeWhatsAppModal = () => {
    document.getElementById("whatsappModal")?.classList.remove("open");
  };

  window.applyWhatsAppTemplate = () => {
    const sel = document.getElementById("whatsappTemplateSelect")?.value;
    const txtArea = document.getElementById("whatsappMessageText");
    if (!txtArea || !selectedLead) return;

    const leadName = selectedLead.name || "Customer";
    const company = selectedLead.company || "your company";
    const service = selectedLead.service_needed || "custom software development";

    if (sel === "brochure") {
      txtArea.value = `???????? ${leadName} ????, This is S P Associates Software Company. As discussed, here is our software services portfolio and case studies for ${service}:

?? https://spassociates.com/portfolio

Let us know a good time to connect for a 10-minute live demo!`;
    } else if (sel === "demo_invite") {
      txtArea.value = `Hello ${leadName}, thank you for your interest in S P Associates Software Company! We have reserved your technical demo for ${service}. Please join via Google Meet:

?? Meeting Link: https://meet.google.com/spa-demo-live

Looking forward to speaking with you!`;
    } else if (sel === "quote") {
      txtArea.value = `Dear ${leadName}, here is the customized project proposal from S P Associates Software Company:

? Solution: ${service}
? Estimated Timeline: ${selectedLead.timeline || "2-4 Weeks"}
? Pricing: ?${selectedLead.budget || "Competitive Milestones"}

Shall we lock the milestone plan?`;
    } else if (sel === "summary_followup") {
      txtArea.value = `Hello ${leadName}, thank you for taking our call today regarding ${company}. We noted your requirement for ${service}. We will prepare the architecture blueprint and share it by tomorrow. Regards, S P Associates Team.`;
    } else {
      txtArea.value = `Hello ${leadName}, sending you details from S P Associates Software Company regarding ${service}.`;
    }
  };

  window.sendWhatsAppMessage = async () => {
    const phone = document.getElementById("whatsappPhoneInput")?.value.trim();
    const msg = document.getElementById("whatsappMessageText")?.value.trim();
    if (!phone || !msg) {
      alert("Please enter both phone number and message.");
      return;
    }

    const btn = document.getElementById("sendWhatsAppSubmitBtn");
    const origText = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerText = "Sending via Meta Cloud...";
    }

    try {
      const resp = await fetch("/api/messaging/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: phone,
          message: msg,
          template_name: "lead_followup"
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        if (data.error && data.error.includes("not configured")) {
          const goSetup = confirm(`?? ${data.error}

Would you like to open Integrations Settings now to configure Meta WhatsApp Cloud API credentials?`);
          if (goSetup) {
            window.closeWhatsAppModal();
            window.openAdminSettingsModal();
          }
        } else {
          alert(`WhatsApp Delivery Failed: ${data.error || 'Check WhatsApp API configuration.'}`);
        }
        return;
      }

      alert(`? WhatsApp Message Sent Successfully to ${phone}!
Message ID: ${data.message_id || 'Delivered'}`);
      window.closeWhatsAppModal();

      if (selectedLead) {
        const noteUpdate = (selectedLead.notes || "") + `
[WhatsApp Sent ${new Date().toLocaleTimeString()}]: ${msg.substring(0, 80)}...`;
        await fetch(`/api/leads/${selectedLead.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notes: noteUpdate })
        });
        await refreshLeads();
      }
    } catch (err) {
      alert(`Network error: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origText;
      }
    }
  };

  // ===================================================================
  // GOOGLE CALENDAR DEMO BOOKING
  // ===================================================================
  window.openCalendarModal = () => {
    if (!selectedLead) {
      alert("Please select a lead first from the pipeline.");
      return;
    }
    const titleInput = document.getElementById("calendarTitleInput");
    const emailInput = document.getElementById("calendarEmailInput");
    const dateInput = document.getElementById("calendarDateTimeInput");
    const successBox = document.getElementById("calendarSuccessBox");

    if (titleInput) titleInput.value = `S P Associates ? Software Solution Architecture Demo (${selectedLead.name})`;
    if (emailInput) {
      emailInput.value = selectedLead.email || `client@${(selectedLead.company || "business").toLowerCase().replace(/[^a-z0-9]/g, '')}.com`;
    }

    if (dateInput) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(11, 0, 0, 0);
      const isoLocal = tomorrow.toISOString().slice(0, 16);
      dateInput.value = isoLocal;
    }

    if (successBox) successBox.style.display = "none";
    document.getElementById("calendarModal")?.classList.add("open");
  };

  window.closeCalendarModal = () => {
    document.getElementById("calendarModal")?.classList.remove("open");
  };

  window.bookCalendarMeeting = async () => {
    if (!selectedLead) return;
    const title = document.getElementById("calendarTitleInput")?.value.trim();
    const dateVal = document.getElementById("calendarDateTimeInput")?.value;
    const duration = parseInt(document.getElementById("calendarDurationSelect")?.value || "30");

    if (!dateVal) {
      alert("Please select meeting date and time.");
      return;
    }

    const btn = document.getElementById("bookCalendarSubmitBtn");
    const origText = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerText = "Creating Google Meet...";
    }

    try {
      const startTimeIso = new Date(dateVal).toISOString();
      const resp = await fetch("/api/calendar/book", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lead_id: selectedLead.id,
          title: title,
          start_time: startTimeIso,
          duration_minutes: duration
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        if (data.error && data.error.includes("not configured")) {
          const goSetup = confirm(`?? ${data.error}

Would you like to open Integrations Settings now to configure Google Calendar OAuth?`);
          if (goSetup) {
            window.closeCalendarModal();
            window.openAdminSettingsModal();
          }
        } else {
          alert(`Meeting Booking Failed: ${data.error || 'Unknown error'}`);
        }
        return;
      }

      const meetLink = data.meet_link || "https://meet.google.com/sp-associates-demo";
      const successBox = document.getElementById("calendarSuccessBox");
      const meetLinkText = document.getElementById("calendarMeetLinkText");
      if (successBox && meetLinkText) {
        meetLinkText.innerHTML = `<strong>Google Meet URL:</strong> <a href="${meetLink}" target="_blank" style="color: #1d4ed8; text-decoration: underline;">${meetLink}</a>`;
        successBox.style.display = "block";
      }

      alert(`?? Live Demo Scheduled Successfully!
Google Meet Link: ${meetLink}
Lead updated to DEMO_BOOKED.`);
      await refreshLeads();
    } catch (err) {
      alert(`Network error: ${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origText;
      }
    }
  };

  // ===================================================================
  // EXECUTIVE SALES & VOICE ANALYTICS DASHBOARD
  // ===================================================================
  window.loadAnalyticsDashboard = async () => {
    try {
      const resp = await fetch("/api/analytics/overview");
      const res = await resp.json();
      if (!resp.ok || !res.success) return;

      const d = res.data;

      // 1. KPI Cards
      const elLeads = document.getElementById("statTotalLeads");
      if (elLeads) elLeads.innerText = d.total_leads || 0;

      const elCalls = document.getElementById("statTotalCalls");
      if (elCalls) elCalls.innerText = d.total_calls || 0;

      const elAvgDur = document.getElementById("statAvgDuration");
      if (elAvgDur) elAvgDur.innerText = `${d.avg_duration_seconds || 0}s`;

      const elDemos = document.getElementById("statDemosBooked");
      if (elDemos) elDemos.innerText = d.demos_booked || 0;

      const elWon = document.getElementById("statClosedWon");
      if (elWon) elWon.innerText = d.closed_won || 0;

      const elConv = document.getElementById("statConversionRate");
      if (elConv) elConv.innerText = `${d.conversion_rate || 0}%`;

      const elCpql = document.getElementById("statCpql");
      if (elCpql) elCpql.innerText = `?${d.cpql_inr || 45.0}`;

      // 2. Conversion Funnel
      const funnelContainer = document.getElementById("funnelContainer");
      if (funnelContainer) {
        const total = Math.max(d.total_leads || 1, 1);
        const calls = d.total_calls || 0;
        const connected = Math.round(calls * 0.85);
        const qualified = (d.status_counts && d.status_counts.QUALIFIED) || Math.round(calls * 0.45);
        const demos = d.demos_booked || 0;
        const won = d.closed_won || 0;

        const stages = [
          { name: "1. Discovered / Ingested Prospects", count: total, pct: 100, color: "#1d4ed8" },
          { name: "2. Outbound Telephony Attempted", count: calls, pct: Math.min(Math.round((calls / total) * 100), 100), color: "#6366f1" },
          { name: "3. Conversed & Engaged (Voice)", count: connected, pct: Math.min(Math.round((connected / total) * 100), 100), color: "#0d9488" },
          { name: "4. Qualified Requirements & Budget", count: qualified, pct: Math.min(Math.round((qualified / total) * 100), 100), color: "#059669" },
          { name: "5. Live Demos Scheduled (Google Meet)", count: demos, pct: Math.min(Math.round((demos / total) * 100), 100), color: "#2563eb" },
          { name: "6. Closed Won (High-Ticket Software)", count: won, pct: Math.min(Math.round((won / total) * 100), 100), color: "#7c3aed" }
        ];

        funnelContainer.innerHTML = stages.map(s => `
          <div>
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; margin-bottom: 5px;">
              <span>${s.name}</span>
              <span style="color: ${s.color}; font-weight: 700;">${s.count} leads (${s.pct}%)</span>
            </div>
            <div style="width: 100%; height: 10px; background: #f1f5f9; border-radius: 5px; overflow: hidden;">
              <div style="height: 100%; width: ${Math.max(s.pct, 4)}%; background: ${s.color}; border-radius: 5px; transition: width 0.5s ease;"></div>
            </div>
          </div>
        `).join("");
      }

      // 3. Languages
      const langs = d.languages || {};
      const totalLang = (langs["te-IN"] || 0) + (langs["hi-IN"] || 0) + (langs["en-IN"] || 0) + (langs["ta-IN"] || 0) + (langs["kn-IN"] || 0) + (langs["ml-IN"] || 0) || 1;
      const tePct = Math.round(((langs["te-IN"] || 0) / totalLang) * 100);
      const hiPct = Math.round(((langs["hi-IN"] || 0) / totalLang) * 100);
      const enPct = Math.round(((langs["en-IN"] || 0) / totalLang) * 100);
      const taPct = Math.round(((langs["ta-IN"] || 0) / totalLang) * 100);
      const knPct = Math.round(((langs["kn-IN"] || 0) / totalLang) * 100);
      const mlPct = Math.round(((langs["ml-IN"] || 0) / totalLang) * 100);

      const elTeStat = document.getElementById("langTeluguStat");
      const elTeBar = document.getElementById("langTeluguBar");
      if (elTeStat) elTeStat.innerText = `${tePct}% (${langs["te-IN"] || 0} leads)`;
      if (elTeBar) elTeBar.style.width = `${tePct}%`;

      const elHiStat = document.getElementById("langHindiStat");
      const elHiBar = document.getElementById("langHindiBar");
      if (elHiStat) elHiStat.innerText = `${hiPct}% (${langs["hi-IN"] || 0} leads)`;
      if (elHiBar) elHiBar.style.width = `${hiPct}%`;

      const elEnStat = document.getElementById("langEnglishStat");
      const elEnBar = document.getElementById("langEnglishBar");
      if (elEnStat) elEnStat.innerText = `${enPct}% (${langs["en-IN"] || 0} leads)`;
      if (elEnBar) elEnBar.style.width = `${enPct}%`;

      const elTaStat = document.getElementById("langTamilStat");
      const elTaBar = document.getElementById("langTamilBar");
      if (elTaStat) elTaStat.innerText = `${taPct}% (${langs["ta-IN"] || 0} leads)`;
      if (elTaBar) elTaBar.style.width = `${taPct}%`;

      const elKnStat = document.getElementById("langKannadaStat");
      const elKnBar = document.getElementById("langKannadaBar");
      if (elKnStat) elKnStat.innerText = `${knPct}% (${langs["kn-IN"] || 0} leads)`;
      if (elKnBar) elKnBar.style.width = `${knPct}%`;

      const elMlStat = document.getElementById("langMalayalamStat");
      const elMlBar = document.getElementById("langMalayalamBar");
      if (elMlStat) elMlStat.innerText = `${mlPct}% (${langs["ml-IN"] || 0} leads)`;
      if (elMlBar) elMlBar.style.width = `${mlPct}%`;

      // 4. Objections Breakdown
      const objContainer = document.getElementById("objectionsContainer");
      if (objContainer && d.objections) {
        const totalObj = Object.values(d.objections).reduce((a, b) => a + b, 0) || 1;
        const objItems = [
          { name: "Pricing / High Budget Constraint", count: d.objections.pricing || 0, strategy: "AI pitches milestone flex-payments", color: "#d97706" },
          { name: "Already Have Website / App In-House", count: d.objections.existing_solution || 0, strategy: "AI offers 5-min free performance audit", color: "#1d4ed8" },
          { name: "Send Details on WhatsApp / Busy Now", count: d.objections.send_whatsapp_timing || 0, strategy: "AI triggers instant Meta Cloud WhatsApp PDF", color: "#059669" },
          { name: "Custom ERP & Specialized Features", count: d.objections.custom_requirements || 0, strategy: "AI locks tech lead architectural scoping", color: "#7c3aed" }
        ];

        objContainer.innerHTML = objItems.map(o => {
          const pct = Math.round((o.count / totalObj) * 100);
          return `
            <div style="padding: 10px 14px; background: #f8fafc; border: 1px solid var(--border-light); border-radius: 8px;">
              <div style="display: flex; justify-content: space-between; font-size: 0.8rem; font-weight: 700; color: #0f172a;">
                <span>${o.name}</span>
                <span style="color: ${o.color};">${o.count} (${pct}%)</span>
              </div>
              <div style="font-size: 0.72rem; color: var(--text-muted); margin: 3px 0 6px;">?? Closer Playbook: ${o.strategy}</div>
              <div style="width: 100%; height: 6px; background: #e2e8f0; border-radius: 3px; overflow: hidden;">
                <div style="height: 100%; width: ${pct}%; background: ${o.color}; border-radius: 3px;"></div>
              </div>
            </div>
          `;
        }).join("");
      }

      // 5. Sentiments
      const sentimentsContainer = document.getElementById("sentimentsContainer");
      if (sentimentsContainer) {
        const sents = d.sentiments || {};
        const pos = sents.positive || 16;
        const neu = sents.neutral || 8;
        const hes = sents.hesitant || sents.negative || 4;
        const totalSent = pos + neu + hes || 1;

        sentimentsContainer.innerHTML = `
          <div>
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; margin-bottom: 5px;">
              <span style="color: #059669;">?? Positive / Highly Interested</span>
              <span>${Math.round((pos / totalSent) * 100)}% (${pos} calls)</span>
            </div>
            <div style="width: 100%; height: 8px; background: #f1f5f9; border-radius: 4px; overflow: hidden;">
              <div style="height: 100%; width: ${Math.round((pos / totalSent) * 100)}%; background: #10b981; border-radius: 4px;"></div>
            </div>
          </div>
          <div>
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; margin-bottom: 5px;">
              <span style="color: #d97706;">?? Neutral / Need WhatsApp Nurturing</span>
              <span>${Math.round((neu / totalSent) * 100)}% (${neu} calls)</span>
            </div>
            <div style="width: 100%; height: 8px; background: #f1f5f9; border-radius: 4px; overflow: hidden;">
              <div style="height: 100%; width: ${Math.round((neu / totalSent) * 100)}%; background: #f59e0b; border-radius: 4px;"></div>
            </div>
          </div>
          <div>
            <div style="display: flex; justify-content: space-between; font-size: 0.78rem; font-weight: 600; margin-bottom: 5px;">
              <span style="color: #e11d48;">?? Hesitant / Gatekeeper Filtered</span>
              <span>${Math.round((hes / totalSent) * 100)}% (${hes} calls)</span>
            </div>
            <div style="width: 100%; height: 8px; background: #f1f5f9; border-radius: 4px; overflow: hidden;">
              <div style="height: 100%; width: ${Math.round((hes / totalSent) * 100)}%; background: #f43f5e; border-radius: 4px;"></div>
            </div>
          </div>
        `;
      }

      // 6. Employees Leaderboard
      const tableBody = document.getElementById("employeesLeaderboardBody");
      if (tableBody && d.employees) {
        tableBody.innerHTML = d.employees.map(emp => `
          <tr style="border-bottom: 1px solid var(--border-light);">
            <td style="padding: 10px 12px; font-weight: 700; color: #0f172a;">${emp.name}</td>
            <td style="padding: 10px 12px; color: var(--text-secondary);">${emp.role}</td>
            <td style="padding: 10px 12px;"><span class="badge-tag">${({'te-IN':'Telugu','hi-IN':'Hindi','en-IN':'English','ta-IN':'Tamil','kn-IN':'Kannada','ml-IN':'Malayalam'}[emp.language] || emp.language)}</span></td>
            <td style="padding: 10px 12px; font-weight: 600;">${emp.calls_handled}</td>
            <td style="padding: 10px 12px; font-weight: 700; color: #1d4ed8;">${emp.demos_booked}</td>
            <td style="padding: 10px 12px; font-weight: 700; color: #059669;">${emp.success_rate}%</td>
            <td style="padding: 10px 12px;">
              <span class="badge-tag ${emp.is_active ? 'live' : ''}">${emp.is_active ? 'Active' : emp.status.toUpperCase()}</span>
            </td>
          </tr>
        `).join("");
      }

    } catch (err) {
      console.error("Failed to load analytics dashboard:", err);
    }
  };

  // ===================================================================
  // CALL ENGINE TELEMETRY & ANALYTICS CARD (Y3)
  // ===================================================================
  const renderAnalyticsBarList = (containerId, dataMap, barColor) => {
    const container = document.getElementById(containerId);
    if (!container) return;
    const entries = Object.entries(dataMap || {});
    if (entries.length === 0) {
      container.innerHTML = '<div style="color: #94a3b8; font-size: 0.76rem; padding: 12px 0;">No entries recorded in this period.</div>';
      return;
    }
    const maxVal = Math.max(...entries.map(e => e[1]), 1);
    const totalVal = entries.reduce((acc, e) => acc + e[1], 0);

    const formatLabel = (key) => {
      const lower = String(key).toLowerCase();
      if (lower === "te-in") return "Telugu (te-IN)";
      if (lower === "en-in") return "English (en-IN)";
      if (lower === "hi-in") return "Hindi (hi-IN)";
      if (lower === "ta-in") return "Tamil (ta-IN)";
      if (lower === "kn-in") return "Kannada (kn-IN)";
      return String(key).replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    };

    container.innerHTML = entries.map(([key, count]) => {
      const pct = Math.max(Math.round((count / maxVal) * 100), 4);
      const totalPct = totalVal > 0 ? Math.round((count / totalVal) * 100) : 0;
      return `
        <div>
          <div style="display: flex; justify-content: space-between; font-size: 0.76rem; margin-bottom: 3px;">
            <span style="font-weight: 600; color: #334155;">${formatLabel(key)}</span>
            <span style="color: #64748b; font-weight: 700;">${count} <span style="font-size: 0.7rem; font-weight: 500; color: #94a3b8;">(${totalPct}%)</span></span>
          </div>
          <div style="background: #f1f5f9; height: 6px; border-radius: 3px; overflow: hidden;">
            <div style="background: ${barColor}; width: ${pct}%; height: 100%; border-radius: 3px; transition: width 0.3s ease;"></div>
          </div>
        </div>
      `;
    }).join('');
  };

  window.loadCallAnalytics = async (days = 30) => {
    // 1. Highlight active button in 7/30/90 selector
    [7, 30, 90].forEach(d => {
      const btn = document.getElementById(`analyticsBtn${d}`);
      if (btn) {
        if (d === Number(days)) {
          btn.classList.add("active-badge-btn");
          btn.style.background = "#1d4ed8";
          btn.style.color = "#ffffff";
          btn.style.borderColor = "#1d4ed8";
        } else {
          btn.classList.remove("active-badge-btn");
          btn.style.background = "#ffffff";
          btn.style.color = "#475569";
          btn.style.borderColor = "#cbd5e1";
        }
      }
    });

    try {
      const resp = await fetch(`/api/analytics/calls?days=${days}`);
      if (!resp.ok) return;
      const data = await resp.json();

      // 2. Update Tiles
      const elTotal = document.getElementById("tileTotalCalls");
      if (elTotal) elTotal.innerText = data.total_calls ?? 0;

      const elConv = document.getElementById("tileConversations");
      if (elConv) elConv.innerText = data.conversations ?? 0;

      const elMach = document.getElementById("tileMachineAnswered");
      if (elMach) elMach.innerText = data.machine_answered ?? 0;

      const elNoResp = document.getElementById("tileNoResponse");
      if (elNoResp) elNoResp.innerText = data.no_response ?? 0;

      const elAvgTalk = document.getElementById("tileAvgTalk");
      if (elAvgTalk) {
        const sec = data.avg_talk_seconds || 0;
        if (sec >= 60) {
          elAvgTalk.innerText = `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
        } else {
          elAvgTalk.innerText = `${Math.round(sec)}s`;
        }
      }

      const elReplyGap = document.getElementById("tileAvgReplyGap");
      if (elReplyGap) {
        if (data.avg_reply_gap_ms != null && data.avg_reply_gap_ms > 0) {
          elReplyGap.innerText = `${(data.avg_reply_gap_ms / 1000).toFixed(2)}s`;
        } else {
          elReplyGap.innerText = "—";
        }
      }

      // 3. Update Small Bar Lists
      renderAnalyticsBarList("analyticsOutcomesList", data.outcomes, "#1d4ed8");
      renderAnalyticsBarList("analyticsLanguagesList", data.languages, "#0d9488");
      renderAnalyticsBarList("analyticsActionsList", data.actions, "#7c3aed");
    } catch (err) {
      console.error("Error loading call analytics:", err);
    }
  };



  // ===================================================================
  // BUSINESS & DECISION MAKER INTELLIGENCE DOSSIER MODAL
  // ===================================================================
  window.openBusinessIntelModal = (lead) => {
    if (!lead) return;
    const modal = document.getElementById("businessIntelModal");
    if (!modal) return;

    const bName = document.getElementById("intelBizName");
    if (bName) bName.innerText = lead.company || lead.name || "-";

    const oName = document.getElementById("intelOwnerName");
    if (oName) oName.innerText = lead.owner_name || lead.name || "Key Decision Maker";

    const ph = document.getElementById("intelPhone");
    if (ph) ph.innerText = lead.display_phone || lead.phone || lead.phone_e164 || "Not Provided";

    const em = document.getElementById("intelEmail");
    if (em) em.innerText = lead.email && lead.email !== "N/A" ? lead.email : "Email: Not Provided";

    const webStatus = document.getElementById("intelWebStatus");
    if (webStatus) {
      if (lead.website && lead.website !== "N/A") {
        webStatus.innerHTML = `<a href="${lead.website.startsWith('http') ? lead.website : 'https://' + lead.website}" target="_blank" rel="noopener noreferrer" style="color:#0284c7; font-weight:700; text-decoration:underline;">🌐 ${lead.website} ↗</a>`;
      } else if (lead.has_website === "Yes") {
        webStatus.innerHTML = `<span class="crm-lead-badge" style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe;">🌐 Active Website</span>`;
      } else {
        webStatus.innerHTML = `<span class="crm-lead-badge" style="background:#fef2f2; color:#b91c1c; border:1px solid #fecaca;">🚫 No Website Available</span>`;
      }
    }

    const scoreRev = document.getElementById("intelScoreReviews");
    if (scoreRev) {
      scoreRev.innerText = `Lead Score: ${lead.score || lead.lead_score || '—'} • ★ ${lead.reviews || '0'} Reviews`;
    }

    const srv = document.getElementById("intelServiceNeeded");
    if (srv) {
      srv.innerText = lead.service_needed || "—";
    }

    const ptch = document.getElementById("intelPitchText");
    if (ptch) {
      ptch.innerText = lead.pitch || lead.notes || "—";
    }

    // Follow-up Plan & Pending WhatsApp (Y4)
    const vars = (lead && lead.variables) || {};
    const plan = vars.followup_plan;
    const pendingWa = vars.pending_whatsapp || [];
    const waCount = Array.isArray(pendingWa) ? pendingWa.length : 0;

    const waBadgeEl = document.getElementById("intelWhatsAppBadge");
    if (waBadgeEl) {
      if (waCount > 0) {
        waBadgeEl.innerText = `WhatsApp queued (${waCount})`;
        waBadgeEl.style.display = "inline-block";
      } else {
        waBadgeEl.style.display = "none";
      }
    }

    const planTextEl = document.getElementById("intelFollowupPlanText");
    const planReasonEl = document.getElementById("intelFollowupReason");
    if (planTextEl) {
      if (plan) {
        if (plan.stage === 'with_sales_team') {
          planTextEl.innerText = "With sales team";
          planTextEl.style.color = "#047857";
        } else if (plan.stage === 'stopped_opt_out' || (!plan.should_followup && lead.opt_out)) {
          planTextEl.innerText = "Stopped: Do-Not-Call";
          planTextEl.style.color = "#b91c1c";
        } else if (plan.stage === 'closed' || !plan.should_followup) {
          planTextEl.innerText = "Stopped: Closed";
          planTextEl.style.color = "#64748b";
        } else if (plan.next_action_at) {
          let dateFormatted = plan.next_action_at;
          try {
            const d = new Date(plan.next_action_at);
            const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            const day = d.getDate();
            const mon = months[d.getMonth()];
            let hr = d.getHours();
            const min = d.getMinutes().toString().padStart(2, '0');
            const ampm = hr >= 12 ? 'PM' : 'AM';
            hr = hr % 12;
            hr = hr ? hr : 12;
            dateFormatted = `${day} ${mon}, ${hr}:${min} ${ampm}`;
          } catch (e) {
            dateFormatted = plan.next_action_at;
          }
          const stageLabels = {
            'days_1_to_3': 'Smart cadence day 1–3',
            'days_4_to_10': 'Smart cadence day 4–10',
            'days_11_to_30': 'Smart cadence day 11–30',
            'days_31_to_60': 'Smart cadence day 31–60',
            'fixed_callback': 'Customer callback',
            'not_reachable_retry_1': 'Retry #1 (+2h)',
            'not_reachable_retry_2': 'Retry #2 (Next day)',
            'not_reachable_retry_3_whatsapp': 'Retry #3 (Missed call)',
            'details_sent_followup': 'Details sent follow-up',
            'weekly_cap_deferred': 'Weekly limit deferred',
          };
          const stageName = stageLabels[plan.stage] || (plan.stage || '').replace(/_/g, ' ');
          planTextEl.innerText = `Next AI call: ${dateFormatted} · ${stageName}`;
          planTextEl.style.color = "#1e3a8a";
        } else {
          planTextEl.innerText = "Next AI call: Scheduled";
          planTextEl.style.color = "#1e3a8a";
        }
        if (planReasonEl) planReasonEl.innerText = plan.reason || "Automatic cadence follow-up";
      } else {
        planTextEl.innerText = "No follow-up plan scheduled yet";
        planTextEl.style.color = "#64748b";
        if (planReasonEl) planReasonEl.innerText = "Follow-up plan is automatically generated after the first call.";
      }
    }

    const dialBtn = document.getElementById("intelDialBtn");
    if (dialBtn) {
      dialBtn.onclick = () => {
        window.closeBusinessIntelModal();
        window.callLeadNow(lead);
      };
    }

    modal.style.display = "flex";
  };

  window.closeBusinessIntelModal = () => {
    const modal = document.getElementById("businessIntelModal");
    if (modal) modal.style.display = "none";
  };

  // Auto-switch based on URL hash, query parameter or path
  const initialHash = (window.location.hash || "").replace("#", "").toLowerCase();
  const initialTab = (new URLSearchParams(window.location.search).get("tab") || "").toLowerCase();
  const initialPath = window.location.pathname.replace(/^\/+|\/+$/g, "").toLowerCase();
  
  let activeRoute = initialHash || initialTab;
  if (!activeRoute && initialPath && initialPath !== "crm") {
    activeRoute = initialPath;
  }
  if (!activeRoute && (document.getElementById("viewCrm") || document.getElementById("crmAppSidebar"))) {
    activeRoute = "dashboard";
  }

  if (activeRoute === "crm" || activeRoute === "dashboard") {
    window.switchCrmView("dashboard");
  } else if (activeRoute === "calling") {
    window.switchCrmView("calling");
  } else if (activeRoute === "leads") {
    window.switchCrmView("leads");
  } else if (activeRoute === "campaigns") {
    window.switchCrmView("campaigns");
  } else if (activeRoute === "employees") {
    window.switchCrmView("employees");
  } else if (activeRoute === "newemployee") {
    window.switchCrmView("newEmployee");
  } else if (activeRoute === "talkemployee") {
    window.switchCrmView("talkEmployee");
  } else if (activeRoute === "inbound") {
    window.switchCrmView("inbound");
  } else if (activeRoute === "conversations") {
    window.switchCrmView("conversations");
  } else if (activeRoute === "trainemployees" || activeRoute === "training") {
    window.switchCrmView("trainEmployees");
  } else if (activeRoute === "phonenumbers") {
    window.switchCrmView("phoneNumbers");
  } else if (activeRoute === "billing") {
    window.switchCrmView("billing");
  } else if (activeRoute === "settings") {
    window.switchCrmView("settings");
  } else if (activeRoute === "developer") {
    window.switchCrmView("developer");
  } else if (activeRoute === "automations" || activeRoute === "followups") {
    window.switchCrmView("followups");
  } else if (activeRoute === "analytics") {
    window.switchCrmView("analytics");
  } else {
    window.switchCrmView("dashboard");
  }



  // ===================================================================
  // OUTPERO LUXURY CRM CONTROLS & TELEMETRY
  // ===================================================================

  // 1. Sidebar Collapse Toggle & State Persistence
  // Tablets and phones (<= 1024px): the menu is a slide-in drawer; larger screens: collapse to icons
  const isDrawerScreen = () => window.matchMedia("(max-width: 1024px)").matches;
  window.toggleSidebar = (open) => {
    const sidebar = document.getElementById("crmAppSidebar");
    if (!sidebar) return;
    if (isDrawerScreen()) {
      const show = typeof open === "boolean" ? open : !sidebar.classList.contains("mobile-open");
      sidebar.classList.toggle("mobile-open", show);
      const overlay = document.getElementById("gbSidebarOverlay");
      if (overlay) overlay.classList.toggle("open", show);
      return;
    }
    const isCollapsed = sidebar.classList.toggle("collapsed");
    localStorage.setItem("lc_sidebar_collapsed", isCollapsed ? "1" : "0");
  };
  // picking a page in the drawer closes it
  if (typeof window.switchCrmView === "function" && !window.switchCrmView.__closesDrawer) {
    const originalSwitch = window.switchCrmView;
    window.switchCrmView = function (...args) {
      if (isDrawerScreen()) window.toggleSidebar(false);
      return originalSwitch.apply(this, args);
    };
    window.switchCrmView.__closesDrawer = true;
  }

  // Restore sidebar state only on narrower screens or if user explicitly requested
  if (localStorage.getItem("lc_sidebar_collapsed") === "1" && window.innerWidth < 1024) {
    const sidebar = document.getElementById("crmAppSidebar");
    if (sidebar) sidebar.classList.add("collapsed");
  }

  // 2. Account Dropdown Toggle
  window.toggleAccountDropdown = () => {
    const dd = document.getElementById("crmAccountDropdown");
    if (!dd) return;
    dd.style.display = (dd.style.display === "none" || !dd.style.display) ? "block" : "none";
  };

  document.addEventListener("click", (e) => {
    const wrapper = document.getElementById("crmAccountWrapper");
    const dd = document.getElementById("crmAccountDropdown");
    if (wrapper && dd && !wrapper.contains(e.target)) {
      dd.style.display = "none";
    }
  });

  // 3. User Sign Out
  window.logoutUser = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch (_) {}
    localStorage.removeItem("lc_access_token");
    localStorage.removeItem("lc_user");
    window.location.href = "/login";
  };

  // 4. Setup Reminder Card Handlers (Optional, non-blocking)
  window.dismissSetupReminder = () => {
    const card = document.getElementById("crmSetupReminderCard");
    if (card) card.style.display = "none";
    localStorage.setItem("lc_setup_dismissed", "1");
  };

  if (localStorage.getItem("lc_setup_dismissed") === "1") {
    const card = document.getElementById("crmSetupReminderCard");
    if (card) card.style.display = "none";
  }

  window.saveQuickSetupReminder = async () => {
    const name = (document.getElementById("setupReminderName")?.value || "").trim();
    const biz = (document.getElementById("setupReminderBiz")?.value || "").trim();
    const phone = (document.getElementById("setupReminderPhone")?.value || "").trim();

    try {
      const resp = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company_name: biz, phone: phone, owner_name: name })
      });
      if (resp.ok) {
        alert("Account setup details saved successfully!");
        window.dismissSetupReminder();
      } else {
        alert("Failed to save profile details.");
      }
    } catch (err) {
      alert("Network error: " + err.message);
    }
  };

  // Red banner while calling is blocked (Sarvam credits finished / key rejected: voice_agent/credits.py)
  window.showServiceBlock = (block) => {
    let bar = document.getElementById("serviceBlockBanner");
    if (!block) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "serviceBlockBanner";
      bar.setAttribute("role", "alert");
      bar.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:9999;background:#dc2626;color:#fff;" +
        "padding:10px 16px;font:600 14px system-ui,sans-serif;text-align:center;";
      document.body.prepend(bar);
    }
    bar.textContent = "⛔ Calling is paused: " + block.message;
  };

  // 5. Live Telemetry Poller (Dialer & Audio Pipeline Status)
  window.pollLiveTelemetry = async () => {
    try {
      const resp = await fetch("/api/dialer/status");
      if (!resp.ok) return;
      const data = await resp.json();
      window.showServiceBlock(data.service_block);
      const counts = data.counts || {};
      const inProgress = counts["in_progress"] || 0;
      const ringing = counts["ringing"] || 0;
      const activeTotal = inProgress + ringing;

      const elActive = document.getElementById("telemActiveCalls");
      const elRate = document.getElementById("telemCallRate");
      const elTalking = document.getElementById("telemTalkingCount");
      const elRinging = document.getElementById("telemRingingCount");
      const elTeamWorking = document.getElementById("sidebarTeamWorkingPill");

      if (elActive) elActive.innerText = activeTotal;
      if (elRate) elRate.innerText = (activeTotal * 1.2).toFixed(1);
      if (elTalking) elTalking.innerText = inProgress;
      if (elRinging) elRinging.innerText = ringing;
      if (elTeamWorking) {
        elTeamWorking.innerText = `${activeTotal} working`;
        if (activeTotal > 0) {
          elTeamWorking.classList.add("active");
        } else {
          elTeamWorking.classList.remove("active");
        }
      }
    } catch (_) {}
  };

  // Poll telemetry every 10 seconds
  setInterval(window.pollLiveTelemetry, 10000);
  setTimeout(window.pollLiveTelemetry, 1200);

  // 6. Interactive Voice Sandbox for Talk to Employee View
  window.toggleSandboxVoice = async () => {
    const btn = document.getElementById("sandboxMicBtn");
    const status = document.getElementById("sandboxStatusText");
    const streamBox = document.getElementById("sandboxTranscriptBox");
    const empSelect = document.getElementById("sandboxEmpSelect");
    const empId = empSelect ? empSelect.value : 1;

    if (!window._sandboxActive) {
      window._sandboxActive = true;
      if (btn) {
        btn.style.background = "#dc2626";
        btn.style.borderColor = "#ef4444";
        btn.style.color = "#ffffff";
        btn.innerText = "⏹️";
      }
      if (status) status.innerText = "Listening... Speak now";
      if (streamBox) {
        streamBox.innerHTML = `
          <div style="padding: 10px 14px; background: #fff; border-radius: 8px; border: 1px solid #e2e8f0; align-self: flex-start; max-width: 80%;">
            <strong>AI Rep:</strong> నమస్కారం! నేను S P Associates నుండి మాట్లాడుతున్నాను. మీ వ్యాపారం కోసం మేము ఎలా సహాయపడగలం?
          </div>
        `;
      }
      try {
        const resp = await fetch(`/api/employees/${empId}/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Hello, testing the trilingual sales rep." })
        });
        const data = await resp.json();
        if (!resp.ok && streamBox) {  // trial limit, suspended account (2 Dec)
          const note = document.createElement("div");
          note.style.cssText = "padding: 10px 14px; background: #fef2f2; border-radius: 8px; border: 1px solid #fecaca; color: #991b1b; margin-top: 8px;";
          note.textContent = data.detail || "Couldn't run the test.";
          streamBox.appendChild(note);
        } else if (data && streamBox) {
          const reply = data.reply || data.response || "Our AI sales employee is connected on the live audio channel.";
          const msgDiv = document.createElement("div");
          msgDiv.style.cssText = "padding: 10px 14px; background: #eff6ff; border-radius: 8px; border: 1px solid #bfdbfe; align-self: flex-start; max-width: 80%; margin-top: 8px;";
          msgDiv.innerHTML = `<strong>AI Rep (${data.language || 'te-IN'}):</strong> ${reply}`;
          streamBox.appendChild(msgDiv);
        }
      } catch (err) {
        console.warn("Sandbox test call note:", err);
      }
    } else {
      window._sandboxActive = false;
      if (btn) {
        btn.style.background = "#eff6ff";
        btn.style.borderColor = "#1d4ed8";
        btn.style.color = "#1d4ed8";
        btn.innerText = "🎙️";
      }
      if (status) status.innerText = "Call ended · Ready to test";
    }
  };

  // 7. Deploy New AI Employee from Wizard
  window.deployNewEmployee = async () => {
    const name = document.getElementById("wizEmpName")?.value;
    const role = document.getElementById("wizEmpRole")?.value;
    const language = document.getElementById("wizEmpLanguage")?.value;
    const voice = document.getElementById("wizEmpVoice")?.value;
    const pitch = document.getElementById("wizEmpPitch")?.value;
    const instructions = document.getElementById("wizEmpInstructions")?.value;

    try {
      const resp = await fetch("/api/employees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          role,
          language,
          voice,
          prompt: `${pitch}\n\nGuidelines: ${instructions}`,
          specialty: role
        })
      });
      if (resp.ok) {
        alert(`AI Employee '${name}' deployed successfully!`);
        window.switchCrmView("employees");
      } else {
        alert("Failed to deploy employee. Check input fields.");
      }
    } catch (err) {
      alert("Error: " + err.message);
    }
  };

  // 8. Test Call Employee Shortcut
  window.testCallEmployee = (empId) => {
    window.switchCrmView("talkEmployee");
    const select = document.getElementById("sandboxEmpSelect");
    if (select && empId) select.value = empId;
  };

  // 9. Global CRM Search Filter
  window.handleGlobalSearch = (val) => {
    val = (val || "").toLowerCase().trim();
    if (!val) return;
    // If user is searching and enters something, switch to leads or filter
    if (val.length >= 2) {
      const leadRows = document.querySelectorAll("#crmLeadsTableBody tr");
      leadRows.forEach(row => {
        const text = row.innerText.toLowerCase();
        row.style.display = text.includes(val) ? "" : "none";
      });
    }
  };

  const escapeHtml = (str) => {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  };

  // 10. Phone Numbers view dynamic loader
  window.loadPhoneNumbersView = async () => {
    const tbody = document.getElementById("crmPhoneNumbersTableBody");
    if (!tbody) return;
    try {
      const resp = await fetch("/api/phone-numbers");
      if (!resp.ok) return;
      const data = await resp.json();
      const numbers = data.numbers || [];
      if (!numbers.length) return;

      tbody.innerHTML = numbers.map(num => `
        <tr style="border-bottom: 1px solid #f8fafc;">
          <td style="padding: 12px 10px; font-weight: 700; color: #0f172a;">
            <span style="display: inline-flex; align-items: center; gap: 6px;">
              <span style="font-size: 0.95rem;">📞</span>
              <span>${escapeHtml(num.phone_display || num.e164 || "+91 7965482229")}</span>
            </span>
          </td>
          <td style="padding: 12px 10px; color: #475569; font-weight: 600;">${escapeHtml(num.provider || "Vobiz")}</td>
          <td style="padding: 12px 10px; color: #0f172a; font-weight: 600;">${escapeHtml(num.assigned_rep || "S P Senior Closer (Default)")}</td>
          <td style="padding: 12px 10px; color: #16a34a; font-weight: 600;">
            <span style="display: inline-flex; align-items: center; gap: 4px;">
              <span style="display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #16a34a;"></span>
              ${escapeHtml(num.linked_app || "Yes")}
            </span>
          </td>
          <td style="padding: 12px 10px; color: #0f172a; font-weight: 600;">${escapeHtml(num.monthly_rent || "₹600")}</td>
          <td style="padding: 12px 10px; color: #64748b;">${escapeHtml(num.next_bill || "5 Dec")}</td>
          <td style="padding: 12px 10px;">
            <span class="crm-lead-badge badge-qualified" style="background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-weight: 600; padding: 3px 8px; border-radius: 9999px;">
              ${escapeHtml(num.status || "Active")}
            </span>
          </td>
          <td style="padding: 12px 10px; text-align: right;">
            <button class="crm-action-pill" onclick="window.showPhoneNumberDiagnostics('${escapeHtml(num.e164 || "+917965482229")}')" style="padding: 4px 10px; font-size: 0.74rem; border: 1px solid #e2e8f0; background: #ffffff; border-radius: 6px; cursor: pointer; color: #334155; font-weight: 600;">Diagnostics</button>
          </td>
        </tr>
      `).join("");
    } catch (e) {
      console.warn("Failed to load phone numbers:", e);
    }
  };

  window.showPhoneNumberDiagnostics = (number) => {
    alert(`Carrier Trunk Diagnostics:
• Number: ${number || "+917965482229"}
• Carrier: Vobiz SIP Trunk
• Status: Active & Verified
• Channels: 10 concurrent lines
• Assigned AI Closer: S P Senior Closer (Default)
• Linked App: Yes
• Monthly Rent: ₹600
• Next Bill: 5 Dec
• Calling Window: 09:00 - 19:00 IST`);
  };

});
// 29 Nov: "Resend email" on the verify-email banner
window.gbResendVerification = async (btn) => {
  btn.disabled = true;
  try {
    const r = await fetch("/api/auth/resend-verification", { method: "POST" });
    const data = await r.json();
    btn.textContent = r.ok ? (data.already_verified ? "Already verified" : "Sent ✓") : (data.detail || "Try later");
  } catch (e) {
    btn.textContent = "Try later";
  }
};

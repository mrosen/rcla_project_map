// ============================================================
// js/views/ProjectEditorView.js — Edit & Create forms, asset management & Gemini AI drafting
// ============================================================

import { DEFAULT_CLUBS, SUPABASE_URL } from '../config.js';
import {
  escapeHtml,
  getProjectCoords,
  getProjectSpcUrl,
  getProjectSummaryText,
  getProjectType,
  normalizeSpcUrl,
  sortMilestonesByDate,
} from '../utils/formatters.js';
import { renderProjectAssetsAndLinks } from './ProjectDetailView.js';

export class ProjectEditorView {
  constructor(
    store,
    supabaseRepo,
    orchestratorClient,
    mapController,
    { onReloadData, onShowDetail, onShowOverview, onTriggerRiFetch, onTriggerSpcExport, onEnsureSignedIn }
  ) {
    this.store = store;
    this.supabaseRepo = supabaseRepo;
    this.orchestratorClient = orchestratorClient;
    this.mapController = mapController;
    this.onReloadData = onReloadData;
    this.onShowDetail = onShowDetail;
    this.onShowOverview = onShowOverview;
    this.onTriggerRiFetch = onTriggerRiFetch;
    this.onTriggerSpcExport = onTriggerSpcExport;
    this.onEnsureSignedIn = onEnsureSignedIn;

    this.pasteAbortCtrl = null;
    this.isUploadingImage = false;
    this.currentEditAssets = [];
  }

  cleanup() {
    if (this.pasteAbortCtrl) {
      this.pasteAbortCtrl.abort();
      this.pasteAbortCtrl = null;
    }
    this.mapController.cleanupEditMarkers();
  }

  // --- Character Counters ---

  _updateCounter(inputId, badgeId, max, warnAt, suffix = '') {
    const inp = document.getElementById(inputId);
    const badge = document.getElementById(badgeId);
    if (!inp || !badge) return;
    const len = inp.value.length;
    badge.textContent = `${len.toLocaleString()} / ${max.toLocaleString()}${suffix}`;
    badge.className =
      len > max
        ? 'char-counter counter-limit'
        : len >= warnAt
          ? 'char-counter counter-warn'
          : 'char-counter counter-normal';
  }

  // --- Milestone Builder ---

  renderMilestonesBuilder(milestones, isGlobalGrant) {
    const container = document.getElementById('milestones-builder-container');
    if (!container) return;
    container.innerHTML = '';

    let list = Array.isArray(milestones) ? sortMilestonesByDate(milestones) : [];
    if (list.length === 0) {
      list = isGlobalGrant
        ? [
            { name: 'Submitted', date: '', notes: 'Formal grant submission' },
            { name: 'Approved', date: '', notes: 'Approved by The Rotary Foundation (TRF)' },
          ]
        : [{ name: 'Project Initiated', date: '', notes: '' }];
    }
    list.forEach((m) => this.addMilestoneRow(m.name, m.date, m.notes));
  }

  addMilestoneRow(name = '', date = '', notes = '') {
    const container = document.getElementById('milestones-builder-container');
    if (!container) return;
    const row = document.createElement('div');
    row.className = 'milestone-row';
    row.innerHTML = `
      <input type="text" class="milestone-name" placeholder="Milestone (e.g. Submitted)" value="${escapeHtml(name)}">
      <input type="text" class="milestone-date" placeholder="YYYY-MM-DD" value="${escapeHtml(date)}">
      <input type="text" class="milestone-notes" placeholder="Notes or context..." value="${escapeHtml(notes)}">
      <div style="display:flex;gap:2px;justify-content:flex-end;">
        <button type="button" data-ms-move="-1" style="border:none;background:#e2e8f0;padding:2px 5px;border-radius:2px;cursor:pointer;font-size:10px;">↑</button>
        <button type="button" data-ms-move="1" style="border:none;background:#e2e8f0;padding:2px 5px;border-radius:2px;cursor:pointer;font-size:10px;">↓</button>
        <button type="button" data-ms-remove="1" style="border:none;background:#fee2e2;color:#ef4444;padding:2px 5px;border-radius:2px;cursor:pointer;font-size:10px;">✕</button>
      </div>
    `;
    row.querySelector('[data-ms-move="-1"]').addEventListener('click', () => {
      if (row.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling);
    });
    row.querySelector('[data-ms-move="1"]').addEventListener('click', () => {
      if (row.nextElementSibling) row.parentNode.insertBefore(row.nextElementSibling, row);
    });
    row.querySelector('[data-ms-remove="1"]').addEventListener('click', () => row.remove());
    container.appendChild(row);
  }

  sortMilestoneRowsInDom() {
    const payload = this.getTimelinePayload();
    const container = document.getElementById('milestones-builder-container');
    if (!container) return;
    container.innerHTML = '';
    payload.milestones.forEach((m) => this.addMilestoneRow(m.name, m.date, m.notes));
  }

  getTimelinePayload() {
    const backstory = document.getElementById('edit-timeline-backstory')?.value.trim() || '';
    const raw = [];
    document.querySelectorAll('#milestones-builder-container .milestone-row').forEach((r) => {
      const name = r.querySelector('.milestone-name')?.value.trim() || '';
      if (name) {
        raw.push({
          name,
          date: r.querySelector('.milestone-date')?.value.trim() || '',
          notes: r.querySelector('.milestone-notes')?.value.trim() || '',
        });
      }
    });
    const milestones = sortMilestonesByDate(raw).map((m, idx) => ({
      id: `m_${idx + 1}`,
      name: m.name,
      date: m.date,
      notes: m.notes,
    }));
    return { backstory, milestones };
  }

  getDetailsPayload() {
    const val = (id) => document.getElementById(id)?.value ?? '';
    const wf = parseFloat(val('edit-detail-world-fund') || 0) || 0;
    const ddf = parseFloat(val('edit-detail-ddf') || 0) || 0;
    const cash = parseFloat(val('edit-detail-club-cash') || 0) || 0;
    const host = val('edit-detail-host').trim();
    const intl = val('edit-detail-intl').trim();
    const shep = val('edit-shepard').trim();

    const partnerClubs = val('edit-detail-partner-clubs').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
    const partnerDists = val('edit-detail-partner-districts').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);

    const coopOrgs = [];
    const seen = new Set();
    const pushOrgs = (raw) => {
      String(raw || '')
        .split(/[\n,]+/)
        .forEach((s) => {
          const trimmed = s.trim();
          if (trimmed && !seen.has(trimmed.toLowerCase())) {
            seen.add(trimmed.toLowerCase());
            coopOrgs.push(trimmed);
          }
        });
    };
    pushOrgs(val('edit-detail-coop-orgs'));
    pushOrgs(val('edit-partner'));

    const curP =
      this.store.activeEditIdx !== null && this.store.activeEditIdx >= 0
        ? this.store.projects[this.store.activeEditIdx]
        : null;
    const existingClubId = curP?.club_id || curP?.details?.club_id || '';
    const effectiveClubId =
      existingClubId || (this.store.currentClubId && this.store.currentClubId !== 'all' ? this.store.currentClubId : 'lake-atitlan');

    return {
      club_id: effectiveClubId,
      world_fund: wf,
      district_ddf: ddf,
      club_contributions: cash,
      host_club: host,
      international_club: intl,
      shepherd: shep,
      partner_clubs: partnerClubs,
      partner_districts: partnerDists,
      cooperating_organizations: coopOrgs,
    };
  }

  addLinkInput(label = '', url = '') {
    const container = document.getElementById('modal-links-list');
    if (!container) return;
    const div = document.createElement('div');
    div.className = 'link-row';
    div.style.cssText = 'display:flex;gap:8px;margin-bottom:6px;';
    div.innerHTML = `
      <input type="text" placeholder="Label" value="${escapeHtml(label)}" style="width:35%;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;">
      <input type="text" placeholder="https://..." value="${escapeHtml(url)}" style="flex:1;padding:4px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;">
      <button type="button" style="background:#ef4444;color:white;border:none;padding:2px 8px;border-radius:4px;cursor:pointer;">✕</button>
    `;
    div.querySelector('button').addEventListener('click', () => div.remove());
    container.appendChild(div);
  }

  // --- Sync Chips & Actions ---

  renderSyncChips(projectId, gc, spc) {
    const badgesEl = document.getElementById('edit-sync-badges');
    if (!badgesEl) return;
    const gcCopy = { ...(gc || {}) };
    const spcCopy = spc || {};
    const p = this.store.findProjectById(projectId);

    if (p && Array.isArray(p.project_assets) && p.project_assets.length > 0) {
      const appAsset = p.project_assets.find((a) => /application.*\.pdf$/i.test(a.filename || ''));
      const repCount = p.project_assets.filter((a) => /report.*\.pdf$/i.test(a.filename || '')).length;
      if (appAsset) {
        gcCopy.has_application_pdf = true;
        gcCopy.application_pdf_name = gcCopy.application_pdf_name || appAsset.filename;
      }
      if (repCount > (gcCopy.report_count || 0)) gcCopy.report_count = repCount;
    }

    const prefix = projectId.toUpperCase().startsWith('GG')
      ? 'GG'
      : projectId.toUpperCase().startsWith('DG')
        ? 'DG'
        : 'Grant';
    const reportCount = gcCopy.report_count || 0;
    const reportTxt =
      reportCount > 0 ? ` (+${reportCount} status report PDF${reportCount > 1 ? 's' : ''})` : '';

    const gcHtml = gcCopy.has_application_pdf
      ? `<span class="sync-chip chip-green" title="${escapeHtml(gcCopy.application_pdf_name || '')}">📄 ${prefix} Appl PDF on file${reportTxt}</span>`
      : `<span class="sync-chip chip-gray">📄 No ${prefix} Appl PDF</span>`;

    const spcUrl =
      getProjectSpcUrl(p) || normalizeSpcUrl(spcCopy.spc_url || spcCopy.spc_project_id, spcCopy.spc_project_id);
    const spcHtml =
      spcCopy.exported || spcUrl
        ? spcUrl
          ? `<a href="${escapeHtml(spcUrl)}" target="_blank" rel="noopener" class="sync-chip chip-green" style="text-decoration:none;display:inline-flex;align-items:center;gap:4px;">✓ Synced to SPC ↗</a>`
          : '<span class="sync-chip chip-green">✓ Synced to SPC</span>'
        : '<span class="sync-chip chip-gray">Not exported to SPC</span>';

    badgesEl.innerHTML = gcHtml + spcHtml;
  }

  renderSyncActions(projectId, spc) {
    const actionsEl = document.getElementById('edit-sync-actions');
    if (!actionsEl) return;
    const p = this.store.findProjectById(projectId);
    const sUrl =
      getProjectSpcUrl(p) || normalizeSpcUrl(spc?.spc_url || spc?.spc_project_id, spc?.spc_project_id);

    actionsEl.innerHTML = `
      <a href="${escapeHtml(sUrl || 'https://spc.rotary.org')}" target="_blank" rel="noopener" style="padding:4px 8px;font-size:11px;background:${sUrl ? '#2563eb' : '#475569'};color:white;text-decoration:none;border-radius:4px;display:inline-flex;align-items:center;gap:4px;font-weight:bold;">🌐 Open SPC View ↗</a>
      <button type="button" id="btn-edit-ri-fetch" style="padding:4px 8px;font-size:11px;background:#e2e8f0;border:none;border-radius:4px;cursor:pointer;">📥 Re-check RI</button>
      <button type="button" id="btn-edit-spc-dry" style="padding:4px 8px;font-size:11px;background:#e0e7ff;color:#3730a3;border:1px solid #c7d2fe;border-radius:4px;cursor:pointer;font-weight:600;">🧪 SPC Dry Run</button>
      <button type="button" id="btn-edit-spc-live" style="padding:4px 8px;font-size:11px;background:#1d4ed8;color:white;border:none;border-radius:4px;cursor:pointer;font-weight:bold;">🚀 ${sUrl ? 'Re-export to SPC' : 'Export to SPC'}</button>
    `;

    document.getElementById('btn-edit-ri-fetch')?.addEventListener('click', () => this.onTriggerRiFetch(projectId));
    document.getElementById('btn-edit-spc-dry')?.addEventListener('click', () => this.onTriggerSpcExport(projectId, true));
    document.getElementById('btn-edit-spc-live')?.addEventListener('click', () => this.onTriggerSpcExport(projectId, false));
  }

  async loadProjectSyncStatus(projectId) {
    if (!projectId) return;
    const p = this.store.findProjectById(projectId);
    const localGc = { ...(p?.sync_status?.grant_center || {}) };
    const localSpc = { ...(p?.sync_status?.spc || {}) };

    this.renderSyncChips(projectId, localGc, localSpc);
    this.renderSyncActions(projectId, localSpc);

    try {
      const data = await this.orchestratorClient.getProjectSyncStatus(projectId);
      const gc = data.grant_center || {};
      const spc = data.spc || {};
      if (p) {
        p.sync_status = p.sync_status || {};
        p.sync_status.grant_center = gc;
        p.sync_status.spc = spc;
      }
      this.renderSyncChips(projectId, gc, spc);
      this.renderSyncActions(projectId, spc);
      if (document.getElementById('modal-existing-files')) {
        await this.loadEditFiles(projectId);
      }
    } catch {
      this.renderSyncChips(projectId, localGc, localSpc);
      this.renderSyncActions(projectId, localSpc);
    }
  }

  // --- Edit Form ---

  openEditForm(idx) {
    this.cleanup();
    this.store.activeEditIdx = Number(idx);
    const p = this.store.projects[this.store.activeEditIdx];
    if (!p) return;

    const gid = String(p.id || p.grant_id || '').trim();
    const coords = getProjectCoords(p) || { lat: 14.703454, lng: -91.191623 };
    const pType = getProjectType(p);
    const initialText = getProjectSummaryText(p);

    const newUrl = new URL(window.location);
    newUrl.searchParams.set('project', gid);
    newUrl.searchParams.set('edit', 'true');
    window.history.replaceState({ projectId: gid, edit: true }, '', newUrl);

    const briefVal = (p.brief_overview || p.description || '').trim();
    const completeVal = (p.complete_overview || p.narrative || '').trim();
    const startDateVal = p.start_date || (p.start_year ? `${p.start_year}-01-01` : '');
    const endDateVal = p.end_date || '';
    const dObj = p.details || {};

    const cleanCoopList = [];
    const seenM = new Set();
    let rawM = dObj.cooperating_organizations || [];
    if (typeof rawM === 'string') rawM = [rawM];
    if (rawM.length === 0 && p.partner) rawM = [p.partner];
    rawM.forEach((item) => {
      if (typeof item === 'string') {
        item.split(/[\n,]+/).forEach((s) => {
          const t = s.trim();
          if (t && !seenM.has(t.toLowerCase())) {
            seenM.add(t.toLowerCase());
            cleanCoopList.push(t);
          }
        });
      }
    });
    const cleanCoopStr = cleanCoopList.join(', ');

    const rp = document.getElementById('right-pane');
    rp.innerHTML = `
      <div class="panel" id="edit-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;border-bottom:2px solid #d97706;padding-bottom:6px;">
          <h2 style="border:none;padding:0;margin:0;color:#d97706;">✏️ Edit Project &amp; Media</h2>
          <div style="display:flex;gap:6px;">
            <button type="button" id="btn-edit-cancel" style="padding:5px 12px;border:none;background:#94a3b8;color:white;border-radius:4px;cursor:pointer;font-size:12px;">Cancel</button>
            <button type="button" id="btn-save-project" style="padding:5px 14px;border:none;background:#059669;color:white;border-radius:4px;cursor:pointer;font-weight:bold;font-size:12px;">Save Changes</button>
          </div>
        </div>
        <div id="edit-sync-bar" style="display:flex;justify-content:space-between;align-items:center;background:#f8fafc;border:1px solid #e2e8f0;padding:8px 12px;border-radius:6px;margin-bottom:12px;font-size:12px;">
          <div id="edit-sync-badges" style="display:flex;gap:8px;align-items:center;">
            <span class="sync-chip chip-gray">Checking sync status…</span>
          </div>
          <div id="edit-sync-actions" style="display:flex;gap:6px;"></div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;background:#f5f3ff;border:1px solid #ddd6fe;padding:8px 12px;border-radius:6px;margin-bottom:12px;">
          <div style="font-size:12px;color:#5b21b6;font-weight:600;">
            ✨ <strong>Gemini AI Assistant:</strong> Auto-draft overviews, timeline &amp; details
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" id="btn-ai-pdf" class="btn-ai">📄 Auto-fill from App PDF</button>
            <button type="button" id="btn-ai-notes" class="btn-ai">📝 Auto-fill from Notes / Paste</button>
          </div>
        </div>
        <div id="ai-status-banner" style="display:none;padding:8px 12px;border-radius:6px;font-size:12px;margin-bottom:12px;"></div>
        <div style="background:#eff6ff;border:1px solid #bfdbfe;padding:8px 12px;border-radius:6px;font-size:12px;color:#1e40af;margin-bottom:12px;">
          📍 <strong>Map Pinning Active:</strong> Drag the marker on the map or click anywhere on the map to set coordinates.
        </div>
        <div id="edit-photo-area"></div>
        <div style="margin-bottom:12px;">
          <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:4px;">Manage Staged Photos &amp; Files</label>
          <div id="modal-existing-files">Loading assets…</div>
        </div>
        <div id="paste-status-banner" style="display:none;background:#fef3c7;border:1px solid #fde047;padding:8px 12px;border-radius:4px;font-size:12px;color:#854d0e;margin-bottom:10px;"></div>
        <div class="paste-drop-zone" id="edit-paste-drop-zone">
          📋 <strong>Paste Images (Ctrl+V) or Click to Upload:</strong> Press <code>Ctrl+V</code> anywhere on this page to paste, or click here to browse files.
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Project ID / Grant Number *</label>
            <input type="text" id="edit-id" value="${escapeHtml(gid)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-weight:bold;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Project Type</label>
            <select id="edit-type" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;background:white;">
              <option value="Club Direct / Donation" ${pType === 'Club Direct / Donation' ? 'selected' : ''}>Club Direct / Donation</option>
              <option value="District Grant" ${pType === 'District Grant' ? 'selected' : ''}>District Grant</option>
              <option value="Club-to-Club Grant" ${pType === 'Club-to-Club Grant' ? 'selected' : ''}>Club-to-Club Grant</option>
              <option value="Global Grant" ${pType === 'Global Grant' ? 'selected' : ''}>Global Grant</option>
            </select>
          </div>
        </div>
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">
            <label style="font-size:11px;font-weight:bold;">Project Title * <span style="font-weight:normal;color:#64748b;">(SPC prjTitle max 50 chars)</span></label>
            <span id="counter-title" class="char-counter counter-normal">0 / 50</span>
          </div>
          <input type="text" id="edit-title" maxlength="60" value="${escapeHtml(p.title || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Project Start Date <span style="font-weight:normal;color:#64748b;">(YYYY-MM-DD or YYYY-MM)</span></label>
            <input type="text" id="edit-start-date" placeholder="YYYY-MM-DD" value="${escapeHtml(startDateVal)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Project End Date <span style="font-weight:normal;color:#64748b;">(YYYY-MM-DD or YYYY-MM)</span></label>
            <input type="text" id="edit-end-date" placeholder="YYYY-MM-DD" value="${escapeHtml(endDateVal)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
        </div>
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">
            <label style="font-size:11px;font-weight:bold;">Brief Overview <span style="font-weight:normal;color:#64748b;">(Exported to SPC prjOverview — max 100 chars)</span></label>
            <span id="counter-brief" class="char-counter counter-normal">0 / 100 characters</span>
          </div>
          <textarea id="edit-brief-overview" rows="2" maxlength="150" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;line-height:1.4;box-sizing:border-box;">${escapeHtml(briefVal)}</textarea>
        </div>
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">
            <label style="font-size:11px;font-weight:bold;">Complete Overview <span style="font-weight:normal;color:#64748b;">(Exported to SPC prjDetailedDescription — max 1,000 chars)</span></label>
            <span id="counter-complete" class="char-counter counter-normal">0 / 1,000 characters</span>
          </div>
          <textarea id="edit-complete-overview" rows="4" maxlength="1200" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;line-height:1.4;box-sizing:border-box;">${escapeHtml(completeVal)}</textarea>
        </div>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:12px;border-radius:6px;margin-bottom:14px;">
          <label style="font-size:12px;font-weight:bold;color:#1e293b;display:block;margin-bottom:4px;">⏱️ Project Timeline &amp; Milestones</label>
          <div style="margin-bottom:8px;">
            <label style="font-size:11px;font-weight:bold;color:#475569;display:block;margin-bottom:2px;">Backstory Narrative</label>
            <textarea id="edit-timeline-backstory" rows="2" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;box-sizing:border-box;">${escapeHtml(p.timeline?.backstory || '')}</textarea>
          </div>
          <label style="font-size:11px;font-weight:bold;color:#475569;display:block;margin-bottom:4px;">Milestones</label>
          <div id="milestones-builder-container"></div>
          <div style="display:flex;gap:6px;margin-top:6px;">
            <button type="button" id="btn-add-milestone" style="padding:4px 10px;font-size:11px;background:#e2e8f0;border:none;border-radius:4px;cursor:pointer;font-weight:600;">+ Add Milestone</button>
            <button type="button" id="btn-sort-milestones" style="padding:4px 10px;font-size:11px;background:#dbeafe;color:#1d4ed8;border:1px solid #bfdbfe;border-radius:4px;cursor:pointer;font-weight:600;">⇅ Sort by Date</button>
          </div>
        </div>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:12px;border-radius:6px;margin-bottom:14px;">
          <label style="font-size:12px;font-weight:bold;color:#1e293b;display:block;margin-bottom:6px;">💰 Financial Breakdown &amp; Partner Organizations</label>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:10px;">
            <div>
              <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">TRF World Fund ($)</label>
              <input type="number" id="edit-detail-world-fund" value="${escapeHtml(dObj.world_fund || 0)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
            </div>
            <div>
              <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">District DDF ($)</label>
              <input type="number" id="edit-detail-ddf" value="${escapeHtml(dObj.district_ddf || 0)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
            </div>
            <div>
              <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Club Contributions ($)</label>
              <input type="number" id="edit-detail-club-cash" value="${escapeHtml(dObj.club_contributions || 0)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;">
            <div>
              <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Host Club &amp; District</label>
              <input type="text" id="edit-detail-host" value="${escapeHtml(dObj.host_club || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
            </div>
            <div>
              <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">International Sponsor Club &amp; District</label>
              <input type="text" id="edit-detail-intl" value="${escapeHtml(dObj.international_club || p.international_club_name || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
            </div>
          </div>
          <div style="margin-bottom:10px;">
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Contributing / Partner Rotary Clubs (comma-separated)</label>
            <input type="text" id="edit-detail-partner-clubs" value="${escapeHtml(Array.isArray(dObj.partner_clubs) ? dObj.partner_clubs.join(', ') : dObj.partner_clubs || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;box-sizing:border-box;">
          </div>
          <div style="margin-bottom:10px;">
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Contributing / Partner Districts (comma-separated)</label>
            <input type="text" id="edit-detail-partner-districts" value="${escapeHtml(Array.isArray(dObj.partner_districts) ? dObj.partner_districts.join(', ') : dObj.partner_districts || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;box-sizing:border-box;">
          </div>
          <div style="margin-bottom:4px;">
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Cooperating Partner Organizations / NGOs (comma-separated)</label>
            <input type="text" id="edit-detail-coop-orgs" value="${escapeHtml(cleanCoopStr)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;box-sizing:border-box;">
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:10px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Budget / Amount ($)</label>
            <input type="number" id="edit-amount" value="${escapeHtml(p.amount || p.budget || 0)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Status</label>
            <input type="text" id="edit-status" value="${escapeHtml(p.status || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Category</label>
            <input type="text" id="edit-category" value="${escapeHtml(p.category || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Latitude</label>
            <input type="text" id="edit-lat" value="${coords.lat.toFixed(6)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Longitude</label>
            <input type="text" id="edit-lng" value="${coords.lng.toFixed(6)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Shepherd / Lead Rotarian</label>
            <input type="text" id="edit-shepard" value="${escapeHtml(p.shepard || p.shepherd || dObj.shepherd || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Key Partner / NGO</label>
            <input type="text" id="edit-partner" value="${escapeHtml(cleanCoopStr || p.partner || '')}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
        </div>
        <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:4px;">Full Narrative &amp; Historical Notes</label>
        <textarea id="edit-narrative" style="width:100%;height:180px;font-family:monospace;padding:8px;border:1px solid #cbd5e1;border-radius:4px;box-sizing:border-box;line-height:1.5;">${escapeHtml(initialText)}</textarea>
        <div style="margin-top:14px;margin-bottom:14px;">
          <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:4px;">Web Links</label>
          <div id="modal-links-list"></div>
          <button type="button" id="btn-add-link" style="margin-top:4px;padding:4px 8px;font-size:11px;cursor:pointer;background:#e2e8f0;border:none;border-radius:4px;">+ Add Link</button>
        </div>
        <div style="margin-bottom:20px;">
          <input type="file" id="modal-file-upload" multiple style="display:none;">
        </div>
      </div>
    `;

    // Wire listeners
    document.getElementById('btn-edit-cancel')?.addEventListener('click', () => this.onShowDetail(this.store.activeEditIdx));
    document.getElementById('btn-save-project')?.addEventListener('click', () => this.saveProjectEdits());
    document.getElementById('btn-ai-pdf')?.addEventListener('click', () => this.synthesizeFromAi(gid, 'pdf'));
    document.getElementById('btn-ai-notes')?.addEventListener('click', () => this.openAiNotesModal(gid));
    document.getElementById('edit-paste-drop-zone')?.addEventListener('click', () => document.getElementById('modal-file-upload')?.click());
    document.getElementById('modal-file-upload')?.addEventListener('change', (e) => this._handleFileInputUpload(e, gid));
    document.getElementById('edit-type')?.addEventListener('change', (e) => this.renderMilestonesBuilder(null, e.target.value === 'Global Grant'));
    document.getElementById('btn-add-milestone')?.addEventListener('click', () => this.addMilestoneRow());
    document.getElementById('btn-sort-milestones')?.addEventListener('click', () => this.sortMilestoneRowsInDom());
    document.getElementById('btn-add-link')?.addEventListener('click', () => this.addLinkInput());

    document.getElementById('edit-title')?.addEventListener('input', () => this._updateCounter('edit-title', 'counter-title', 50, 45));
    document.getElementById('edit-brief-overview')?.addEventListener('input', () => this._updateCounter('edit-brief-overview', 'counter-brief', 100, 85, ' characters'));
    document.getElementById('edit-complete-overview')?.addEventListener('input', () => this._updateCounter('edit-complete-overview', 'counter-complete', 1000, 900, ' characters'));

    renderProjectAssetsAndLinks(p, 'edit-photo-area', null);
    this.loadEditFiles(gid);
    this._attachPasteListener(gid);
    this.loadProjectSyncStatus(gid);
    this.renderMilestonesBuilder(p.timeline?.milestones, pType === 'Global Grant');
    this._updateCounter('edit-title', 'counter-title', 50, 45);
    this._updateCounter('edit-brief-overview', 'counter-brief', 100, 85, ' characters');
    this._updateCounter('edit-complete-overview', 'counter-complete', 1000, 900, ' characters');

    this._loadLinksIntoEditForm(p, gid);
    this.mapController.setupLocationPicker(coords, (lat, lng) => {
      const latEl = document.getElementById('edit-lat');
      const lngEl = document.getElementById('edit-lng');
      if (latEl) latEl.value = lat.toFixed(6);
      if (lngEl) lngEl.value = lng.toFixed(6);
    });
  }

  async _loadLinksIntoEditForm(p, gid) {
    let links = p.project_links || [];
    if (links.length === 0) {
      links = await this.supabaseRepo.fetchProjectLinks(gid);
    }
    if (links.length > 0) {
      links.forEach((l) => {
        const u = l.url && l.url.includes('spc.rotary.org') ? normalizeSpcUrl(l.url) : l.url || '';
        this.addLinkInput(l.label, u);
      });
    } else {
      this.addLinkInput();
    }
  }

  _attachPasteListener(projectId) {
    if (this.pasteAbortCtrl) this.pasteAbortCtrl.abort();
    this.pasteAbortCtrl = new AbortController();
    window.addEventListener(
      'paste',
      (e) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (let i = 0; i < items.length; i++) {
          if (items[i].type?.startsWith('image/')) {
            const blob = items[i].getAsFile();
            if (blob) {
              e.preventDefault();
              this._uploadImageBlob(blob, projectId);
              return;
            }
          }
        }
      },
      { signal: this.pasteAbortCtrl.signal }
    );
  }

  async _uploadImageBlob(blob, projectId) {
    if (this.isUploadingImage) return;
    if (!(await this.onEnsureSignedIn())) return;
    this.isUploadingImage = true;

    const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    let ext = (blob.type && blob.type.split('/')[1]) || 'png';
    if (ext === 'jpeg') ext = 'jpg';
    const filename = `paste_${timestamp}.${ext}`;
    const file = new File([blob], filename, { type: blob.type || 'image/png' });

    const banner = document.getElementById('paste-status-banner');
    if (banner) {
      banner.style.display = 'block';
      banner.textContent = `⏳ Uploading image: ${filename}...`;
    }

    try {
      const asset = await this.supabaseRepo.uploadProjectAsset(projectId, file, 'image');
      const p = this.store.findProjectById(projectId);
      if (p) {
        p.project_assets = (p.project_assets || []).filter((a) => a.filename !== filename);
        p.project_assets.push(asset);
      }

      const textarea = document.getElementById('edit-narrative');
      if (textarea) {
        const tag = `\n\n![${filename}](${asset.public_url})\n\n`;
        const start = textarea.selectionStart || textarea.value.length;
        const end = textarea.selectionEnd || textarea.value.length;
        textarea.value = textarea.value.substring(0, start) + tag + textarea.value.substring(end);
        textarea.selectionStart = textarea.selectionEnd = start + tag.length;
      }

      if (banner) {
        banner.textContent = '✅ Image uploaded and inserted into narrative!';
        setTimeout(() => {
          banner.style.display = 'none';
        }, 3000);
      }
      renderProjectAssetsAndLinks(p, 'edit-photo-area', null);
      await this.loadEditFiles(projectId);
    } catch (err) {
      if (banner) banner.textContent = `❌ Upload failed: ${err.message || err}`;
    } finally {
      this.isUploadingImage = false;
    }
  }

  async _handleFileInputUpload(event, projectId) {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    if (!(await this.onEnsureSignedIn())) return;

    const banner = document.getElementById('paste-status-banner');
    if (banner) {
      banner.style.display = 'block';
      banner.textContent = `⏳ Uploading ${files.length} file(s)...`;
    }

    const seen = new Set();
    const fileList = Array.from(files).filter((f) => {
      const fn = (f.name || '').trim().toLowerCase();
      if (!fn || seen.has(fn)) return false;
      seen.add(fn);
      return true;
    });

    try {
      const p = this.store.findProjectById(projectId);
      for (const file of fileList) {
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        const fileType = ['mp4', 'mov', 'webm'].includes(ext)
          ? 'video'
          : ['pdf', 'doc', 'docx', 'txt', 'xls', 'xlsx'].includes(ext)
            ? 'document'
            : 'image';
        const asset = await this.supabaseRepo.uploadProjectAsset(projectId, file, fileType);
        if (p) {
          p.project_assets = (p.project_assets || []).filter((a) => a.filename !== file.name);
          p.project_assets.push(asset);
        }
      }
      if (banner) {
        banner.textContent = '✅ Files uploaded successfully!';
        setTimeout(() => {
          banner.style.display = 'none';
        }, 3000);
      }
      renderProjectAssetsAndLinks(p, 'edit-photo-area', null);
      await this.loadEditFiles(projectId);
    } catch (err) {
      if (banner) banner.textContent = `❌ Upload failed: ${err.message || err}`;
    }
  }

  async loadEditFiles(projectId) {
    const container = document.getElementById('modal-existing-files');
    if (!container) return;

    let assets = await this.supabaseRepo.fetchProjectAssets(projectId);
    if (assets.length === 0) {
      const p = this.store.findProjectById(projectId);
      assets = p?.project_assets || [];
    }

    const seen = new Set();
    assets = assets.filter((a) => {
      const fn = (a.filename || '').trim();
      if (!fn || seen.has(fn.toLowerCase())) return false;
      seen.add(fn.toLowerCase());
      return true;
    });
    this.currentEditAssets = assets;

    if (assets.length === 0) {
      container.innerHTML = '<div style="color:#888;font-size:12px;font-style:italic;">No files or photos uploaded yet.</div>';
      return;
    }

    const wrapper = document.createElement('div');
    wrapper.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;margin-top:6px;';

    assets.forEach((a, i) => {
      const fn = a.filename || '';
      const isImg = a.file_type === 'image' || /\.(jpg|jpeg|png|gif|webp)$/i.test(fn);
      const isVid = a.file_type === 'video' || /\.(mp4|mov|webm)$/i.test(fn);
      const isAppPdf = /application.*\.pdf$/i.test(fn);
      const isReportPdf = /report.*\.pdf$/i.test(fn);
      const isCover = isImg && a.display_order === 0;
      const src = a.public_url || '';

      const card = document.createElement('div');
      card.id = `file-thumb-${i}`;
      card.style.cssText = `position:relative;border:1px solid ${isCover ? '#10b981' : '#cbd5e1'};border-radius:6px;padding:6px;background:#fff;width:140px;box-sizing:border-box;display:flex;flex-direction:column;box-shadow:0 1px 2px rgba(0,0,0,0.05);`;

      const mediaHtml = isImg
        ? `<a href="${escapeHtml(src)}" target="_blank" rel="noopener"><img src="${escapeHtml(src)}" style="width:100%;height:80px;object-fit:cover;border-radius:4px;cursor:pointer;"></a>`
        : isVid
          ? '<div style="font-size:32px;line-height:80px;text-align:center;background:#f1f5f9;border-radius:4px;">🎬</div>'
          : `<a href="${escapeHtml(src)}" target="_blank" rel="noopener" style="text-decoration:none;display:block;font-size:32px;line-height:80px;text-align:center;background:#f1f5f9;border-radius:4px;">${isAppPdf ? '📋' : isReportPdf ? '📊' : '📄'}</a>`;

      card.innerHTML = `
        ${mediaHtml}
        <div style="font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:4px;" title="${escapeHtml(fn)}">${escapeHtml(fn)}</div>
        ${
          isCover
            ? '<div style="font-size:10px;color:#059669;font-weight:bold;margin-top:3px;text-align:center;">★ Cover Photo</div>'
            : isImg
              ? '<button type="button" data-action="set-cover" style="font-size:10px;padding:2px 6px;margin-top:3px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:3px;cursor:pointer;color:#475569;width:100%;">☆ Set Cover</button>'
              : ''
        }
        ${
          isAppPdf
            ? '<div style="margin-top:4px;display:flex;flex-direction:column;gap:3px;"><span style="font-size:9px;background:#eff6ff;color:#2563eb;border:1px solid #bfdbfe;border-radius:3px;padding:2px 4px;font-weight:bold;text-align:center;">📋 Application PDF</span><button type="button" data-action="ai-pdf" style="font-size:9px;background:#8b5cf6;color:white;border:none;border-radius:3px;padding:3px 6px;cursor:pointer;font-weight:600;">✨ AI Auto-fill</button></div>'
            : isReportPdf
              ? '<div style="margin-top:4px;"><span style="display:block;font-size:9px;background:#f0fdf4;color:#16a34a;border:1px solid #bbf7d0;border-radius:3px;padding:2px 4px;font-weight:bold;text-align:center;">📊 Status Report</span></div>'
              : ''
        }
        <input type="text" class="asset-caption-input" data-filename="${escapeHtml(fn)}" value="${escapeHtml(a.caption || '')}" placeholder="Caption / description" style="width:100%;font-size:10px;padding:3px 4px;margin-top:4px;border:1px solid #e2e8f0;border-radius:3px;box-sizing:border-box;">
        <button type="button" data-action="delete-asset" style="position:absolute;top:-6px;right:-6px;background:#ef4444;color:white;border:none;border-radius:50%;width:18px;height:18px;font-size:10px;cursor:pointer;line-height:18px;text-align:center;padding:0;z-index:2;" title="Delete file">✕</button>
      `;

      card.querySelector('[data-action="set-cover"]')?.addEventListener('click', async () => {
        if (!(await this.onEnsureSignedIn())) return;
        await this.supabaseRepo.setCoverPhoto(projectId, fn);
        const p = this.store.findProjectById(projectId);
        if (p?.project_assets) {
          p.project_assets.forEach((x) => {
            x.display_order = x.filename === fn ? 0 : 1;
          });
        }
        await this.loadEditFiles(projectId);
        renderProjectAssetsAndLinks(p, 'edit-photo-area', null);
      });

      card.querySelector('[data-action="ai-pdf"]')?.addEventListener('click', () => this.synthesizeFromAi(projectId, 'pdf'));

      card.querySelector('.asset-caption-input')?.addEventListener('change', async (e) => {
        if (!(await this.onEnsureSignedIn())) return;
        await this.supabaseRepo.saveAssetCaption(projectId, fn, e.target.value);
        const p = this.store.findProjectById(projectId);
        const asset = p?.project_assets?.find((x) => x.filename === fn);
        if (asset) asset.caption = e.target.value.trim();
      });

      card.querySelector('[data-action="delete-asset"]')?.addEventListener('click', async () => {
        if (!confirm(`Are you sure you want to delete "${fn}"?`)) return;
        if (!(await this.onEnsureSignedIn())) return;
        try {
          await this.supabaseRepo.deleteProjectAsset(projectId, fn);
          const p = this.store.findProjectById(projectId);
          if (p?.project_assets) {
            p.project_assets = p.project_assets.filter((x) => x.filename !== fn);
          }
          card.remove();
          renderProjectAssetsAndLinks(p, 'edit-photo-area', null);
        } catch (err) {
          alert(`Error deleting file: ${err.message}`);
        }
      });

      wrapper.appendChild(card);
    });

    container.innerHTML = '';
    container.appendChild(wrapper);
  }

  async saveProjectEdits() {
    if (!(await this.onEnsureSignedIn())) return;
    const p = this.store.projects[this.store.activeEditIdx];
    if (!p) return;

    const oldGid = String(p.id || p.grant_id || '').trim();
    const btn = document.getElementById('btn-save-project');
    if (btn) {
      btn.textContent = 'Saving...';
      btn.disabled = true;
    }

    const val = (id) => document.getElementById(id)?.value ?? '';
    const newGid = val('edit-id').trim() || oldGid;
    const parsedLat = parseFloat(val('edit-lat'));
    const parsedLng = parseFloat(val('edit-lng'));
    const numAmt = parseFloat(val('edit-amount') || '0') || 0;
    const startDateVal = val('edit-start-date').trim();
    const endDateVal = val('edit-end-date').trim();

    const fullPayload = {
      id: newGid,
      title: val('edit-title'),
      project_type: val('edit-type'),
      status: val('edit-status'),
      category: val('edit-category'),
      budget: numAmt,
      start_year: startDateVal ? parseInt(startDateVal.slice(0, 4), 10) || p.start_year : p.start_year,
      shepherd: val('edit-shepard'),
      partner: val('edit-partner'),
      narrative: val('edit-narrative'),
      position_lat: Number.isNaN(parsedLat) ? null : parsedLat,
      position_lng: Number.isNaN(parsedLng) ? null : parsedLng,
      brief_overview: val('edit-brief-overview').trim(),
      complete_overview: val('edit-complete-overview').trim(),
      start_date: startDateVal || null,
      end_date: endDateVal || null,
      timeline: this.getTimelinePayload(),
      details: this.getDetailsPayload(),
    };

    const links = [];
    document.querySelectorAll('#modal-links-list .link-row').forEach((r) => {
      const inputs = r.querySelectorAll('input');
      if (inputs[0]?.value.trim() && inputs[1]?.value.trim()) {
        links.push({ label: inputs[0].value.trim(), url: inputs[1].value.trim() });
      }
    });

    const captionUpdates = [];
    document.querySelectorAll('#modal-existing-files .asset-caption-input').forEach((inp) => {
      const fn = inp.getAttribute('data-filename');
      if (fn) captionUpdates.push({ filename: fn, caption: inp.value.trim() });
    });

    try {
      const { warning } = await this.supabaseRepo.saveProject(oldGid, fullPayload);
      await this.supabaseRepo.replaceProjectLinks(newGid, links);
      if (captionUpdates.length > 0) {
        await Promise.all(
          captionUpdates.map((cu) => this.supabaseRepo.saveAssetCaption(newGid, cu.filename, cu.caption))
        );
      }

      this.cleanup();
      await this.onReloadData();
      const targetIdx = this.store.findProjectIndexById(newGid);
      this.onShowDetail(targetIdx !== -1 ? targetIdx : 0);
      if (warning) alert(warning);
    } catch (err) {
      alert(`Error saving project to Supabase: ${err.message || err}`);
    } finally {
      if (btn) {
        btn.textContent = 'Save Changes';
        btn.disabled = false;
      }
    }
  }

  // --- Create Form ---

  openCreateForm() {
    this.cleanup();
    this.store.activeEditIdx = -1;

    const currentYear = new Date().getFullYear();
    const clubMeta = this.store.getCurrentClubMeta();
    const clubPrefix =
      this.store.currentClubId && this.store.currentClubId !== 'all' && this.store.currentClubId !== 'lake-atitlan'
        ? this.store.currentClubId.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 8)
        : 'CLUB';
    const defaultGid = `${clubPrefix}_${currentYear}_NewProject`;
    const defaultCoords = {
      lat: Number.isFinite(Number(clubMeta?.default_lat)) ? Number(clubMeta.default_lat) : 14.703454,
      lng: Number.isFinite(Number(clubMeta?.default_lng)) ? Number(clubMeta.default_lng) : -91.191623,
    };

    const newUrl = new URL(window.location);
    newUrl.searchParams.delete('project');
    newUrl.searchParams.delete('id');
    newUrl.searchParams.set('new', 'true');
    window.history.replaceState({}, '', newUrl);

    const rp = document.getElementById('right-pane');
    rp.innerHTML = `
      <div class="panel" id="edit-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;border-bottom:2px solid #8b5cf6;padding-bottom:6px;">
          <h2 style="border:none;padding:0;margin:0;color:#8b5cf6;">➕ Create New Project</h2>
          <div style="display:flex;gap:6px;">
            <button type="button" id="btn-create-cancel" style="padding:5px 12px;border:none;background:#94a3b8;color:white;border-radius:4px;cursor:pointer;font-size:12px;">Cancel</button>
            <button type="button" id="btn-save-project" style="padding:5px 14px;border:none;background:#059669;color:white;border-radius:4px;cursor:pointer;font-weight:bold;font-size:12px;">Create Project</button>
          </div>
        </div>
        <div style="background:#eff6ff;border:1px solid #bfdbfe;padding:8px 12px;border-radius:6px;font-size:12px;color:#1e40af;margin-bottom:12px;">
          📍 <strong>Map Pinning Active:</strong> Drag the marker on the map or click anywhere on the map to set coordinates.
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Project ID / Grant Number *</label>
            <input type="text" id="edit-id" value="${escapeHtml(defaultGid)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-weight:bold;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Project Type</label>
            <select id="edit-type" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;background:white;">
              <option value="Club Direct / Donation" selected>Club Direct / Donation</option>
              <option value="District Grant">District Grant</option>
              <option value="Club-to-Club Grant">Club-to-Club Grant</option>
              <option value="Global Grant">Global Grant</option>
            </select>
          </div>
        </div>
        <div style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">
            <label style="font-size:11px;font-weight:bold;">Project Title *</label>
            <span id="counter-title" class="char-counter counter-normal">0 / 50</span>
          </div>
          <input type="text" id="edit-title" maxlength="60" placeholder="Project Title" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Project Start Date</label>
            <input type="text" id="edit-start-date" value="${currentYear}-01-01" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Project End Date</label>
            <input type="text" id="edit-end-date" placeholder="YYYY-MM-DD" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
        </div>
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">
            <label style="font-size:11px;font-weight:bold;">Brief Overview (max 100 chars)</label>
            <span id="counter-brief" class="char-counter counter-normal">0 / 100</span>
          </div>
          <textarea id="edit-brief-overview" rows="2" maxlength="150" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;box-sizing:border-box;"></textarea>
        </div>
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">
            <label style="font-size:11px;font-weight:bold;">Complete Overview (max 1,000 chars)</label>
            <span id="counter-complete" class="char-counter counter-normal">0 / 1,000</span>
          </div>
          <textarea id="edit-complete-overview" rows="4" maxlength="1200" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;box-sizing:border-box;"></textarea>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:10px;margin-bottom:10px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Budget ($)</label>
            <input type="number" id="edit-amount" value="0" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Start Year</label>
            <input type="text" id="edit-year" value="${currentYear}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Status</label>
            <input type="text" id="edit-status" value="proposed" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Category</label>
            <input type="text" id="edit-category" value="Community Service" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Latitude</label>
            <input type="text" id="edit-lat" value="${defaultCoords.lat.toFixed(6)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Longitude</label>
            <input type="text" id="edit-lng" value="${defaultCoords.lng.toFixed(6)}" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Shepherd</label>
            <input type="text" id="edit-shepard" placeholder="Rotarian Shepherd" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
          <div>
            <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:2px;">Key Partner</label>
            <input type="text" id="edit-partner" placeholder="Partner organization" style="width:100%;padding:6px;border:1px solid #cbd5e1;border-radius:4px;">
          </div>
        </div>
        <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:4px;">Narrative &amp; Field Notes</label>
        <textarea id="edit-narrative" style="width:100%;height:180px;font-family:monospace;padding:8px;border:1px solid #cbd5e1;border-radius:4px;box-sizing:border-box;line-height:1.5;"></textarea>
        <div style="margin-top:14px;margin-bottom:14px;">
          <label style="font-size:11px;font-weight:bold;display:block;margin-bottom:4px;">Web Links</label>
          <div id="modal-links-list"></div>
          <button type="button" id="btn-add-link" style="margin-top:4px;padding:4px 8px;font-size:11px;cursor:pointer;background:#e2e8f0;border:none;border-radius:4px;">+ Add Link</button>
        </div>
      </div>
    `;

    document.getElementById('btn-create-cancel')?.addEventListener('click', () => this.onShowOverview());
    document.getElementById('btn-save-project')?.addEventListener('click', () => this.saveNewProject());
    document.getElementById('btn-add-link')?.addEventListener('click', () => this.addLinkInput());
    document.getElementById('edit-title')?.addEventListener('input', () => this._updateCounter('edit-title', 'counter-title', 50, 45));
    document.getElementById('edit-brief-overview')?.addEventListener('input', () => this._updateCounter('edit-brief-overview', 'counter-brief', 100, 85));
    document.getElementById('edit-complete-overview')?.addEventListener('input', () => this._updateCounter('edit-complete-overview', 'counter-complete', 1000, 900));

    this.addLinkInput();
    this.mapController.setupLocationPicker(defaultCoords, (lat, lng) => {
      const latEl = document.getElementById('edit-lat');
      const lngEl = document.getElementById('edit-lng');
      if (latEl) latEl.value = lat.toFixed(6);
      if (lngEl) lngEl.value = lng.toFixed(6);
    });
  }

  async saveNewProject() {
    if (!(await this.onEnsureSignedIn())) return;
    const btn = document.getElementById('btn-save-project');
    if (btn) {
      btn.textContent = 'Creating...';
      btn.disabled = true;
    }

    const val = (id) => document.getElementById(id)?.value ?? '';
    const gid = val('edit-id').trim();
    if (!gid) {
      alert('Please enter a Project ID / Grant Number.');
      if (btn) {
        btn.textContent = 'Create Project';
        btn.disabled = false;
      }
      return;
    }

    const parsedLat = parseFloat(val('edit-lat'));
    const parsedLng = parseFloat(val('edit-lng'));
    const numAmt = parseFloat(val('edit-amount') || '0') || 0;
    const intYear = parseInt(val('edit-year'), 10) || null;
    const pType = val('edit-type') || 'Club Direct / Donation';
    const startDateVal = val('edit-start-date').trim() || (intYear ? `${intYear}-01-01` : '');
    const activeClubId =
      this.store.currentClubId && this.store.currentClubId !== 'all' ? this.store.currentClubId : 'lake-atitlan';
    const activeClubMeta = this.store.getClubMetaById(activeClubId) || DEFAULT_CLUBS[0];

    const initialMilestones =
      pType === 'Global Grant'
        ? [
            { id: 'm_1', name: 'Submitted', date: startDateVal, notes: 'Submitted to Rotary International' },
            { id: 'm_2', name: 'Approved', date: '', notes: 'Approved by The Rotary Foundation' },
          ]
        : [{ id: 'm_1', name: 'Project Initiated', date: startDateVal, notes: '' }];

    const fullPayload = {
      id: gid,
      title: val('edit-title').trim() || 'Untitled Project',
      project_type: pType,
      status: val('edit-status') || 'proposed',
      category: val('edit-category') || 'Community Service',
      budget: numAmt,
      start_year: intYear || (startDateVal ? parseInt(startDateVal.slice(0, 4), 10) || null : null),
      shepherd: val('edit-shepard'),
      partner: val('edit-partner'),
      narrative: val('edit-narrative'),
      position_lat: Number.isNaN(parsedLat) ? null : parsedLat,
      position_lng: Number.isNaN(parsedLng) ? null : parsedLng,
      brief_overview: val('edit-brief-overview').trim(),
      complete_overview: val('edit-complete-overview').trim(),
      start_date: startDateVal || null,
      end_date: val('edit-end-date').trim() || null,
      timeline: { backstory: '', milestones: initialMilestones },
      details: {
        club_id: activeClubId,
        host_club: activeClubMeta.name || 'Rotary Club of Lake Atitlán',
        host_district: activeClubMeta.district || '4250',
      },
    };

    const links = [];
    document.querySelectorAll('#modal-links-list .link-row').forEach((r) => {
      const inputs = r.querySelectorAll('input');
      if (inputs[0]?.value.trim() && inputs[1]?.value.trim()) {
        links.push({ label: inputs[0].value.trim(), url: inputs[1].value.trim() });
      }
    });

    try {
      const { warning } = await this.supabaseRepo.saveProject(null, fullPayload);
      await this.supabaseRepo.replaceProjectLinks(gid, links);
      this.cleanup();
      await this.onReloadData();
      const targetIdx = this.store.findProjectIndexById(gid);
      this.onShowDetail(targetIdx !== -1 ? targetIdx : 0);
      if (warning) alert(warning);
    } catch (err) {
      alert(`Error creating project: ${err.message || err}`);
    } finally {
      if (btn) {
        btn.textContent = 'Create Project';
        btn.disabled = false;
      }
    }
  }

  // --- Gemini AI Synthesis ---

  openAiNotesModal() {
    const modal = document.getElementById('ai-notes-modal');
    const input = document.getElementById('ai-notes-input');
    const errorEl = document.getElementById('ai-notes-error');
    if (modal) {
      modal.style.display = 'flex';
      if (input) {
        input.value = '';
        input.focus();
      }
      if (errorEl) errorEl.style.display = 'none';
    }
  }

  closeAiNotesModal() {
    const modal = document.getElementById('ai-notes-modal');
    if (modal) modal.style.display = 'none';
  }

  executeAiDraftFromNotes() {
    const input = document.getElementById('ai-notes-input');
    const errorEl = document.getElementById('ai-notes-error');
    const text = input?.value.trim() || '';
    if (!text) {
      if (errorEl) {
        errorEl.style.display = 'block';
        errorEl.textContent = 'Please paste some notes or text first.';
      }
      return;
    }
    const p = this.store.projects[this.store.activeEditIdx];
    const gid = String(p?.id || p?.grant_id || '').trim();
    this.closeAiNotesModal();
    this.synthesizeFromAi(gid, 'notes', text);
  }

  async synthesizeFromAi(projectId, source = 'pdf', notesText = '', customApiKey = null) {
    if (!(await this.onEnsureSignedIn())) return;
    const banner = document.getElementById('ai-status-banner');
    if (banner) {
      banner.style.display = 'block';
      banner.style.background = '#fef3c7';
      banner.style.borderColor = '#fde047';
      banner.style.color = '#854d0e';
      banner.textContent = '⏳ Google Gemini is analyzing project data and drafting structured fields...';
    }

    try {
      const payload = {
        source,
        notes_text: notesText || '',
        project_type: document.getElementById('edit-type')?.value || '',
      };
      const effectiveKey =
        customApiKey?.trim() || localStorage.getItem('gemini_api_key') || sessionStorage.getItem('gemini_api_key') || '';
      if (effectiveKey) {
        payload.api_key = effectiveKey;
        sessionStorage.setItem('gemini_api_key', effectiveKey);
        localStorage.setItem('gemini_api_key', effectiveKey);
      }

      let data = null;
      try {
        data = await this.orchestratorClient.synthesizeProject(projectId, payload);
      } catch (backendErr) {
        const errType = backendErr?.detail?.error || '';
        if (errType === 'GEMINI_API_KEY_REQUIRED' || errType === 'INVALID_API_KEY') {
          const userKey = prompt(
            'Please enter your Google Gemini API key (obtain a free key at https://aistudio.google.com/app/apikey):'
          );
          if (userKey?.trim()) {
            const trimmed = userKey.trim();
            sessionStorage.setItem('gemini_api_key', trimmed);
            localStorage.setItem('gemini_api_key', trimmed);
            this.orchestratorClient.saveGeminiKey(trimmed).catch(() => {});
            return this.synthesizeFromAi(projectId, source, notesText, trimmed);
          }
          return;
        }
        data = await this._synthesizeWithGeminiDirect(projectId, source, notesText, effectiveKey);
      }

      if (data?.draft) {
        this.applyAiDraftToForm(data.draft);
        if (banner) {
          banner.style.background = '#dcfce7';
          banner.style.borderColor = '#86efac';
          banner.style.color = '#166534';
          banner.innerHTML = `✨ <strong>Gemini drafted project fields!</strong>${data.model_used ? ` <span style="font-size:11px;opacity:0.85;">(via ${escapeHtml(data.model_used)})</span>` : ''} Review the overviews, timeline milestones, and details below before saving.`;
        }
      }
    } catch (err) {
      if (banner) {
        banner.style.background = '#fee2e2';
        banner.style.borderColor = '#fca5a5';
        banner.style.color = '#991b1b';
        banner.innerHTML = `❌ <strong>Gemini Error:</strong> ${escapeHtml(err.message || err)} <button type="button" id="btn-change-gemini-key" style="margin-left:8px;padding:3px 8px;font-size:11px;font-weight:600;background:#dc2626;color:white;border:none;border-radius:4px;cursor:pointer;">🔑 Change API Key</button>`;
        document.getElementById('btn-change-gemini-key')?.addEventListener('click', () => {
          const newKey = prompt('Enter your Google Gemini API key:');
          if (newKey?.trim()) {
            const trimmed = newKey.trim();
            sessionStorage.setItem('gemini_api_key', trimmed);
            localStorage.setItem('gemini_api_key', trimmed);
            this.orchestratorClient.saveGeminiKey(trimmed).catch(() => {});
            this.synthesizeFromAi(projectId, source, notesText, trimmed);
          }
        });
      }
    }
  }

  async _synthesizeWithGeminiDirect(projectId, source, notesText, customApiKey) {
    let apiKey = customApiKey || sessionStorage.getItem('gemini_api_key') || localStorage.getItem('gemini_api_key');
    if (!apiKey) {
      const userKey = prompt('Please enter your Google Gemini API key:');
      if (!userKey?.trim()) throw new Error('Gemini API key is required.');
      apiKey = userKey.trim();
      sessionStorage.setItem('gemini_api_key', apiKey);
      localStorage.setItem('gemini_api_key', apiKey);
    }

    const parts = [];
    if (source === 'pdf') {
      let pdfUrl = null;
      const appAsset =
        this.currentEditAssets.find((a) => /application.*\.pdf$/i.test(a.filename || '')) ||
        this.currentEditAssets.find((a) => /\.pdf$/i.test(a.filename || ''));
      if (appAsset) {
        pdfUrl =
          appAsset.public_url ||
          `${SUPABASE_URL}/storage/v1/object/public/project-media/${encodeURIComponent(projectId)}/${encodeURIComponent(appAsset.filename)}`;
      } else {
        const sbAsset = await this.supabaseRepo.findApplicationPdfAsset(projectId);
        if (sbAsset) {
          pdfUrl =
            sbAsset.public_url ||
            `${SUPABASE_URL}/storage/v1/object/public/project-media/${sbAsset.storage_path}`;
        }
      }
      if (!pdfUrl) throw new Error(`Application PDF not found in storage for ${projectId}.`);
      const pdfRes = await fetch(pdfUrl);
      if (!pdfRes.ok) throw new Error(`Application PDF could not be fetched for ${projectId}.`);
      const bytes = new Uint8Array(await pdfRes.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      parts.push({ inline_data: { mime_type: 'application/pdf', data: window.btoa(binary) } });
    } else if (!notesText?.trim()) {
      throw new Error('Please enter project notes to synthesize.');
    }

    parts.push({
      text:
        `Analyze the Rotary project '${projectId}' and return ONLY valid JSON with keys: ` +
        `brief_overview (<=100 chars), complete_overview (<=1000 chars), start_date, end_date, ` +
        `timeline { backstory, milestones [{ name, date, notes }] }, ` +
        `details { budget, world_fund, district_ddf, club_contributions, host_club, host_district, international_club, international_district, partner_clubs, partner_districts, cooperating_organizations }, ` +
        `location { city, state, country, latitude, longitude }.` +
        (source === 'notes' ? `\n\nNOTES:\n${notesText.trim()}` : ''),
    });

    const models = ['gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-flash-latest'];
    let lastError = null;
    for (const modelName of models) {
      const gRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: { response_mime_type: 'application/json', temperature: 0.2 },
          }),
        }
      );
      if (!gRes.ok) {
        lastError = new Error(`HTTP ${gRes.status}`);
        continue;
      }
      const gData = await gRes.json();
      const text = gData?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text) {
        const cleaned = text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
        let draft = JSON.parse(cleaned);
        if (Array.isArray(draft) && draft.length > 0) draft = draft[0];
        return { draft, model_used: modelName };
      }
    }
    throw lastError || new Error('Failed to generate draft with Gemini.');
  }

  applyAiDraftToForm(draft) {
    if (!draft) return;
    if (Array.isArray(draft) && draft.length > 0) draft = draft[0];

    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v !== undefined && v !== null) el.value = v;
    };

    if (draft.brief_overview) {
      setVal('edit-brief-overview', draft.brief_overview);
      this._updateCounter('edit-brief-overview', 'counter-brief', 100, 85, ' characters');
    }
    if (draft.complete_overview) {
      setVal('edit-complete-overview', draft.complete_overview);
      this._updateCounter('edit-complete-overview', 'counter-complete', 1000, 900, ' characters');
    }
    if (draft.start_date) setVal('edit-start-date', draft.start_date);
    if (draft.end_date) setVal('edit-end-date', draft.end_date);
    if (draft.timeline?.backstory) setVal('edit-timeline-backstory', draft.timeline.backstory);
    if (Array.isArray(draft.timeline?.milestones)) {
      const container = document.getElementById('milestones-builder-container');
      if (container) {
        container.innerHTML = '';
        sortMilestonesByDate(draft.timeline.milestones).forEach((m) =>
          this.addMilestoneRow(m.name, m.date, m.notes)
        );
      }
    }
    if (draft.details) {
      if (draft.details.budget > 0) setVal('edit-amount', draft.details.budget);
      if (draft.details.world_fund !== undefined) setVal('edit-detail-world-fund', draft.details.world_fund);
      if (draft.details.district_ddf !== undefined) setVal('edit-detail-ddf', draft.details.district_ddf);
      if (draft.details.club_contributions !== undefined) setVal('edit-detail-club-cash', draft.details.club_contributions);
      if (draft.details.host_club) {
        setVal('edit-detail-host', draft.details.host_club + (draft.details.host_district ? ` (D${draft.details.host_district})` : ''));
      }
      if (draft.details.international_club) {
        setVal(
          'edit-detail-intl',
          draft.details.international_club + (draft.details.international_district ? ` (D${draft.details.international_district})` : '')
        );
      }
      if (Array.isArray(draft.details.partner_clubs) && draft.details.partner_clubs.length) {
        setVal('edit-detail-partner-clubs', draft.details.partner_clubs.join(', '));
      }
      if (Array.isArray(draft.details.partner_districts) && draft.details.partner_districts.length) {
        setVal('edit-detail-partner-districts', draft.details.partner_districts.join(', '));
      }
      if (draft.details.cooperating_organizations?.length) {
        const orgsStr = Array.isArray(draft.details.cooperating_organizations)
          ? draft.details.cooperating_organizations.join(', ')
          : draft.details.cooperating_organizations;
        setVal('edit-detail-coop-orgs', orgsStr);
        setVal('edit-partner', orgsStr);
      }
    }
    if (draft.location && Number.isFinite(Number(draft.location.latitude)) && Number.isFinite(Number(draft.location.longitude))) {
      const dLat = Number(draft.location.latitude);
      const dLng = Number(draft.location.longitude);
      if (dLat !== 0 && dLng !== 0) {
        setVal('edit-lat', dLat.toFixed(6));
        setVal('edit-lng', dLng.toFixed(6));
        this.mapController.setEditMarkerPosition(dLat, dLng);
      }
    }
  }
}

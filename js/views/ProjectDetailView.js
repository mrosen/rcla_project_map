// ============================================================
// js/views/ProjectDetailView.js — Public detail view, gallery, sanitized Markdown & timeline
// ============================================================

import {
  escapeHtml,
  getProjectSpcUrl,
  getProjectSummaryText,
  getProjectType,
  normalizeSpcUrl,
  sanitizeMarkdown,
  sortMilestonesByDate,
} from '../utils/formatters.js';

export function renderHeaderSpcBadgeHtml(project) {
  const spcUrl = getProjectSpcUrl(project);
  if (!spcUrl) return '';
  return `<a href="${escapeHtml(spcUrl)}" target="_blank" rel="noopener" class="badge" style="background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;text-decoration:none;display:inline-flex;align-items:center;gap:4px;font-weight:600;" title="Official project entry on Rotary Service Project Center (SPC)">✓ Synced to Rotary SPC ↗</a>`;
}

export function renderDetailSpcActionsHtml(project) {
  if (!project) return '';
  const gid = String(project.id || project.grant_id || '').trim();
  const spcUrl = getProjectSpcUrl(project);
  if (spcUrl) {
    return `
      <a id="detail-spc-view-btn" href="${escapeHtml(spcUrl)}" target="_blank" rel="noopener" style="background:#2563eb;color:white;text-decoration:none;padding:5px 10px;border-radius:4px;font-size:12px;display:inline-flex;align-items:center;gap:4px;font-weight:bold;" title="Open project in Rotary Service Project Center">🌐 Open SPC View ↗</a>
      <button type="button" data-action="export-spc" data-gid="${escapeHtml(gid)}" style="background:#1d4ed8;color:white;border:none;padding:5px 10px;border-radius:4px;font-size:12px;display:inline-flex;align-items:center;gap:4px;font-weight:bold;cursor:pointer;" title="Re-export or update project in Rotary Service Project Center">🚀 Export to SPC</button>
    `;
  }
  return `
    <button type="button" data-action="export-spc" data-gid="${escapeHtml(gid)}" style="background:#2563eb;color:white;border:none;padding:5px 10px;border-radius:4px;font-size:12px;display:inline-flex;align-items:center;gap:4px;font-weight:bold;cursor:pointer;" title="Export this project to Rotary Service Project Center">🚀 Export to SPC</button>
    <a id="detail-spc-view-btn" href="https://spc.rotary.org" target="_blank" rel="noopener" style="background:#475569;color:white;text-decoration:none;padding:5px 10px;border-radius:4px;font-size:12px;display:inline-flex;align-items:center;gap:4px;font-weight:bold;" title="Open Rotary Service Project Center">🌐 Open SPC View ↗</a>
  `;
}

export function renderProjectAssetsAndLinks(project, photoContainerId, docContainerId) {
  if (!project) return;
  const rawAssets = project.project_assets || [];
  const rawLinks = project.project_links || [];

  const seenAssets = new Set();
  const assets = [];
  rawAssets.forEach((a) => {
    const fn = (a.filename || '').trim();
    if (fn && !seenAssets.has(fn.toLowerCase())) {
      seenAssets.add(fn.toLowerCase());
      assets.push(a);
    }
  });

  const seenLinks = new Set();
  const links = [];
  rawLinks.forEach((l) => {
    const u = (l.url || '').trim();
    if (u && !seenLinks.has(u.toLowerCase())) {
      seenLinks.add(u.toLowerCase());
      links.push(l);
    }
  });

  const spcUrl = getProjectSpcUrl(project);
  if (spcUrl && !seenLinks.has(spcUrl.toLowerCase())) {
    seenLinks.add(spcUrl.toLowerCase());
    links.push({ label: 'Rotary Service Project Center (SPC)', url: spcUrl });
  }

  const images = assets
    .filter((a) => a.file_type === 'image' || /\.(jpg|jpeg|png|gif|webp)$/i.test(a.filename || ''))
    .sort((a, b) => (a.display_order ?? 99) - (b.display_order ?? 99));
  const docs = assets.filter(
    (a) => a.file_type !== 'image' && !/\.(jpg|jpeg|png|gif|webp)$/i.test(a.filename || '')
  );

  const photoArea = photoContainerId ? document.getElementById(photoContainerId) : null;
  if (photoArea) {
    if (images.length > 0) {
      photoArea.innerHTML = `<div class="photo-carousel">${images
        .map((a) => {
          const src = a.public_url || '';
          const cap = a.caption || a.filename;
          return `
            <div style="display:flex;flex-direction:column;flex-shrink:0;align-items:center;">
              <a href="${escapeHtml(src)}" target="_blank" rel="noopener">
                <img src="${escapeHtml(src)}" alt="${escapeHtml(cap)}" title="${escapeHtml(cap)}">
              </a>
              ${
                a.caption
                  ? `<span style="font-size:11px;color:#64748b;margin-top:3px;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(a.caption)}">${escapeHtml(a.caption)}</span>`
                  : ''
              }
            </div>
          `;
        })
        .join('')}</div>`;
    } else {
      photoArea.innerHTML = '';
    }
  }

  const filesArea = docContainerId ? document.getElementById(docContainerId) : null;
  if (filesArea) {
    if (docs.length > 0 || links.length > 0) {
      filesArea.innerHTML = `<h3>Attached Documents &amp; Web Links</h3><div class="files-section" id="files-list-${escapeHtml(docContainerId)}"></div>`;
      const list = document.getElementById(`files-list-${docContainerId}`);
      docs.forEach((a) => {
        const link = document.createElement('a');
        link.href = a.public_url || '#';
        link.target = '_blank';
        link.rel = 'noopener';
        const icon = a.file_type === 'video' ? '🎬' : '📄';
        let label = escapeHtml(a.caption || a.filename);
        if (a.caption && a.caption !== a.filename) {
          label += ` <span style="font-size:11px;color:#888;">(${escapeHtml(a.filename)})</span>`;
        }
        link.innerHTML = `<span class="file-icon">${icon}</span> ${label}`;
        list.appendChild(link);
      });
      links.forEach((l) => {
        const a = document.createElement('a');
        const linkUrl =
          l.url && l.url.includes('spc.rotary.org') ? normalizeSpcUrl(l.url) : l.url || '';
        a.href = linkUrl;
        a.target = '_blank';
        a.rel = 'noopener';
        const isSpc =
          linkUrl.includes('spc.rotary.org') || (l.label && l.label.toLowerCase().includes('spc'));
        const icon = isSpc ? '🌐' : '🔗';
        let labelText = escapeHtml(l.label || linkUrl);
        if (isSpc && !labelText.includes('↗')) labelText += ' ↗';
        a.innerHTML = `<span class="file-icon">${icon}</span> ${labelText}`;
        list.appendChild(a);
      });
    } else {
      filesArea.innerHTML = '';
    }
  }
}

export class ProjectDetailView {
  constructor(store, mapController, { onShowList, onOpenEdit, onExportSpc }) {
    this.store = store;
    this.mapController = mapController;
    this.onShowList = onShowList;
    this.onOpenEdit = onOpenEdit;
    this.onExportSpc = onExportSpc;
  }

  render(idx) {
    this.mapController.hoverMarkerStop();
    this.store.currentView = 'detail';
    this.store.currentIndex = idx;
    this.mapController.highlightMarker(idx);

    const project = this.store.projects[idx];
    if (!project) return;
    const gid = String(project.id || project.grant_id || '').trim();

    const newUrl = new URL(window.location);
    newUrl.searchParams.set('project', gid);
    newUrl.searchParams.delete('edit');
    newUrl.searchParams.delete('mode');
    newUrl.searchParams.delete('new');
    window.history.replaceState({ projectId: gid }, '', newUrl);

    const pType = getProjectType(project);
    const amt = project.amount
      ? `$${Number(project.amount).toLocaleString()}`
      : project.budget
        ? `$${Number(project.budget).toLocaleString()}`
        : '—';
    const rawText = getProjectSummaryText(project);
    const pStatus = escapeHtml((project.status || '').toLowerCase());

    const editBtn = this.store.isMaintenanceMode
      ? `<button type="button" id="btn-detail-edit" style="background:#d97706;color:white;border:none;padding:5px 12px;border-radius:4px;cursor:pointer;font-weight:bold;font-size:12px;" title="Edit project metadata, photos, documents and sync">✏️ Edit Project</button>`
      : '';

    const spcBadge = this.store.isMaintenanceMode
      ? `<span id="detail-spc-badge" style="display:inline-flex;gap:6px;">${renderDetailSpcActionsHtml(project)}</span>`
      : '';

    const briefLead = project.brief_overview?.trim()
      ? `<div style="font-size:14px;color:#1e3a8a;background:#eff6ff;border-left:4px solid #3b82f6;padding:10px 14px;border-radius:0 6px 6px 0;margin-bottom:14px;line-height:1.5;font-weight:500;">${escapeHtml(project.brief_overview.trim())}</div>`
      : '';

    const timelineHtml = this._buildTimelineHtml(project.timeline);
    const detailsHtml = this._buildDetailsHtml(project.details);

    const completeOverviewHtml =
      project.complete_overview?.trim() && project.complete_overview.trim() !== rawText.trim()
        ? `<div style="background:#fff;border:1px solid #ddd;border-radius:6px;padding:12px;line-height:1.6;color:#334155;margin-bottom:12px;">
            <div style="font-weight:bold;font-size:11px;color:#64748b;text-transform:uppercase;margin-bottom:4px;">Complete Overview (SPC)</div>
            ${escapeHtml(project.complete_overview.trim())}
          </div>`
        : '';

    const rp = document.getElementById('right-pane');
    rp.innerHTML = `
      <div class="panel" id="detail-panel" tabindex="0" style="outline:none;">
        <div style="display:flex;align-items:flex-start;gap:10px;margin-bottom:12px;">
          <div style="flex:1">
            <h2 style="border:none;padding:0;margin-bottom:4px;">${escapeHtml(project.title || 'Untitled')}</h2>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <span class="badge badge-type">${escapeHtml(pType)}</span>
              <span class="badge badge-${pStatus}">${escapeHtml(project.status || '—')}</span>
              <span id="detail-header-spc-badge">${renderHeaderSpcBadgeHtml(project)}</span>
              <span style="color:#888;font-size:12px;">${escapeHtml(gid)}</span>
              <span style="color:#888;font-size:12px;">${escapeHtml(project.start_date || project.start_year || '')}${project.end_date ? ` → ${escapeHtml(project.end_date)}` : ''}</span>
            </div>
          </div>
          <div style="display:flex;gap:6px;">
            ${spcBadge}
            ${editBtn}
            <button type="button" id="btn-detail-back-list" style="background:#1a3a5c;color:white;border:none;padding:5px 10px;border-radius:4px;cursor:pointer;font-size:12px;">← All Projects</button>
          </div>
        </div>
        ${briefLead}
        <div id="photo-area"></div>
        ${completeOverviewHtml}
        <h3 style="margin-top:16px;margin-bottom:6px;">Summary &amp; Narrative</h3>
        <div class="narrative" id="narrative-body" style="padding:10px;background:#fff;border:1px solid #ddd;border-radius:6px;line-height:1.6;"></div>
        ${timelineHtml}
        ${detailsHtml}
        <h3>Project Details &amp; Meta</h3>
        <div class="meta-grid">
          <div class="meta-item"><label>Budget / Amount</label><span>${amt}</span></div>
          <div class="meta-item"><label>Project Type</label><span>${escapeHtml(pType)}</span></div>
          <div class="meta-item"><label>Category</label><span>${escapeHtml(project.category || '—')}</span></div>
          <div class="meta-item"><label>Shepherd</label><span>${escapeHtml(project.shepard || project.shepherd || '—')}</span></div>
          <div class="meta-item"><label>Key Partner</label><span>${escapeHtml(project.partner || '—')}</span></div>
          <div class="meta-item"><label>Beneficiaries</label><span>${escapeHtml(project.beneficiaries || '—')}</span></div>
        </div>
        <div id="files-area"></div>
      </div>
    `;

    // Render sanitized Markdown narrative (DOMPurify + marked)
    const narrativeEl = document.getElementById('narrative-body');
    if (narrativeEl) {
      narrativeEl.innerHTML = sanitizeMarkdown(rawText);
    }

    renderProjectAssetsAndLinks(project, 'photo-area', 'files-area');

    document.getElementById('btn-detail-back-list')?.addEventListener('click', () => this.onShowList());
    document.getElementById('btn-detail-edit')?.addEventListener('click', () => this.onOpenEdit(idx));
    rp.querySelectorAll('[data-action="export-spc"]').forEach((btn) => {
      btn.addEventListener('click', () => this.onExportSpc(btn.getAttribute('data-gid'), false));
    });
  }

  refreshSpcBadges(project) {
    const headerEl = document.getElementById('detail-header-spc-badge');
    if (headerEl) headerEl.innerHTML = renderHeaderSpcBadgeHtml(project);

    const detailEl = document.getElementById('detail-spc-badge');
    if (detailEl) {
      detailEl.innerHTML = this.store.isMaintenanceMode ? renderDetailSpcActionsHtml(project) : '';
      detailEl.querySelectorAll('[data-action="export-spc"]').forEach((btn) => {
        btn.addEventListener('click', () => this.onExportSpc(btn.getAttribute('data-gid'), false));
      });
    }
  }

  _buildTimelineHtml(tObj) {
    if (!tObj || (!tObj.backstory && !(tObj.milestones && tObj.milestones.length > 0))) return '';
    let html = '<h3>⏱️ Project Timeline &amp; Milestones</h3>';
    if (tObj.backstory?.trim()) {
      html += `
        <div style="background:#fff;border:1px solid #ddd;border-radius:6px;padding:12px;margin-bottom:12px;line-height:1.6;font-size:13px;color:#334155;">
          <div style="font-weight:bold;font-size:11px;color:#64748b;text-transform:uppercase;margin-bottom:4px;">Backstory &amp; Origins</div>
          ${escapeHtml(tObj.backstory.trim())}
        </div>
      `;
    }
    if (Array.isArray(tObj.milestones) && tObj.milestones.length > 0) {
      const sorted = sortMilestonesByDate(tObj.milestones);
      html += '<div class="timeline-container">';
      sorted.forEach((m) => {
        html += `
          <div class="timeline-step">
            ${m.date ? `<div class="timeline-date">${escapeHtml(m.date)}</div>` : ''}
            <div class="timeline-title">${escapeHtml(m.name || '')}</div>
            ${m.notes ? `<div class="timeline-notes">${escapeHtml(m.notes)}</div>` : ''}
          </div>
        `;
      });
      html += '</div>';
    }
    return html;
  }

  _buildDetailsHtml(dObj) {
    if (
      !dObj ||
      !(
        dObj.world_fund ||
        dObj.district_ddf ||
        dObj.club_contributions ||
        dObj.host_club ||
        dObj.international_club ||
        dObj.partner_clubs?.length ||
        dObj.partner_districts?.length ||
        dObj.cooperating_organizations?.length
      )
    ) {
      return '';
    }
    let html = '<h3>💰 Funding, Clubs &amp; Partners</h3><div class="meta-grid" style="margin-bottom:10px;">';
    if (dObj.world_fund) {
      html += `<div class="meta-item"><label>TRF World Fund</label><span>$${Number(dObj.world_fund).toLocaleString()}</span></div>`;
    }
    if (dObj.district_ddf) {
      html += `<div class="meta-item"><label>District DDF</label><span>$${Number(dObj.district_ddf).toLocaleString()}</span></div>`;
    }
    if (dObj.club_contributions) {
      html += `<div class="meta-item"><label>Club Contributions</label><span>$${Number(dObj.club_contributions).toLocaleString()}</span></div>`;
    }
    if (dObj.host_club) {
      const hLabel = escapeHtml(dObj.host_club) + (dObj.host_district ? ` (D${escapeHtml(dObj.host_district)})` : '');
      html += `<div class="meta-item"><label>Host Club</label><span>${hLabel}</span></div>`;
    }
    if (dObj.international_club) {
      const iLabel =
        escapeHtml(dObj.international_club) +
        (dObj.international_district ? ` (D${escapeHtml(dObj.international_district)})` : '');
      html += `<div class="meta-item"><label>International Sponsor</label><span>${iLabel}</span></div>`;
    }
    html += '</div>';

    let pClubs = dObj.partner_clubs || [];
    if (typeof pClubs === 'string') pClubs = pClubs.split(',').map((s) => s.trim()).filter(Boolean);
    if (pClubs.length > 0) {
      html += `<div style="margin-bottom:8px;font-size:12px;"><strong style="color:#475569;">Contributing / Partner Clubs:</strong> ${pClubs
        .map(
          (c) =>
            `<span class="badge" style="background:#e0f2fe;color:#0369a1;font-size:11px;margin:2px 3px;display:inline-block;">${escapeHtml(c)}</span>`
        )
        .join('')}</div>`;
    }

    let pDists = dObj.partner_districts || [];
    if (typeof pDists === 'string') pDists = pDists.split(',').map((s) => s.trim()).filter(Boolean);
    if (pDists.length > 0) {
      html += `<div style="margin-bottom:8px;font-size:12px;"><strong style="color:#475569;">Partner Districts:</strong> ${pDists
        .map((d) => {
          const s = String(d);
          const label = s.toLowerCase().startsWith('d') || s.toLowerCase().startsWith('district') ? s : `District ${s}`;
          return `<span class="badge" style="background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;font-size:11px;margin:2px 3px;display:inline-block;">${escapeHtml(label)}</span>`;
        })
        .join('')}</div>`;
    }

    let rawOrgs = dObj.cooperating_organizations || [];
    if (typeof rawOrgs === 'string') rawOrgs = [rawOrgs];
    const pOrgs = [];
    const seen = new Set();
    rawOrgs.forEach((item) => {
      if (typeof item === 'string') {
        item.split(/[\n,]+/).forEach((s) => {
          const trimmed = s.trim();
          if (trimmed && !seen.has(trimmed.toLowerCase())) {
            seen.add(trimmed.toLowerCase());
            pOrgs.push(trimmed);
          }
        });
      }
    });
    if (pOrgs.length > 0) {
      html += `<div style="margin-bottom:12px;font-size:12px;"><strong style="color:#475569;">Partner Organizations / NGOs:</strong> ${pOrgs
        .map(
          (o) =>
            `<span class="badge" style="background:#fef3c7;color:#92400e;font-size:11px;margin:2px 3px;display:inline-block;">${escapeHtml(o)}</span>`
        )
        .join('')}</div>`;
    }
    return html;
  }
}

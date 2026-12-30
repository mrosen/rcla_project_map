// ============================================================
// js/views/ProjectListView.js — Sortable project list table & sync badges
// ============================================================

import { escapeHtml, getProjectSpcUrl, getProjectType, sortProjects } from '../utils/formatters.js';
import { attachFilterBarListeners, renderFilterBarHtml } from './filterBar.js';

export function renderProjectSyncBadgeHtml(p) {
  if (!p) return '—';
  const spcUrl = getProjectSpcUrl(p);
  const isSpc = Boolean((p.sync_status && p.sync_status.spc && p.sync_status.spc.exported) || spcUrl);
  const gc = (p.sync_status && p.sync_status.grant_center) || {};
  const assets = Array.isArray(p.project_assets) ? p.project_assets : [];
  const hasApp =
    Boolean(gc.has_application_pdf) || assets.some((a) => /application.*\.pdf$/i.test(a.filename || ''));
  const assetRepCount = assets.filter((a) => /report.*\.pdf$/i.test(a.filename || '')).length;
  const reportCount = Math.max(gc.report_count || 0, assetRepCount);

  if (isSpc) {
    if (spcUrl) {
      return `<a href="${escapeHtml(spcUrl)}" target="_blank" rel="noopener" class="sync-chip chip-green spc-badge-link" style="text-decoration:none;font-size:11px;white-space:nowrap;display:inline-flex;align-items:center;gap:3px;" title="Official project entry on Rotary Service Project Center (SPC)">✓ Synced ↗</a>`;
    }
    return '<span class="sync-chip chip-green" style="font-size:11px;white-space:nowrap;display:inline-flex;align-items:center;gap:3px;">✓ Synced</span>';
  }
  if (hasApp || reportCount > 0) {
    const repNote = reportCount > 0 ? ` (+${reportCount} report${reportCount > 1 ? 's' : ''})` : '';
    return `<span class="sync-chip chip-orange" style="font-size:11px;white-space:nowrap;display:inline-flex;align-items:center;gap:3px;" title="Grant Center docs on file${escapeHtml(repNote)}, not yet exported to SPC">📄 GC Only</span>`;
  }
  return '<span class="sync-chip chip-gray" style="font-size:11px;white-space:nowrap;display:inline-flex;align-items:center;gap:3px;" title="Not yet synced to Rotary SPC">Not Synced</span>';
}

export class ProjectListView {
  constructor(store, mapController, onSelectProject) {
    this.store = store;
    this.mapController = mapController;
    this.onSelectProject = onSelectProject;
  }

  render() {
    this.store.currentView = 'list';
    const newUrl = new URL(window.location);
    newUrl.searchParams.delete('project');
    newUrl.searchParams.delete('id');
    newUrl.searchParams.delete('edit');
    newUrl.searchParams.delete('new');
    window.history.replaceState({}, '', newUrl);

    const rp = document.getElementById('right-pane');
    if (!document.getElementById('list-panel')) {
      rp.innerHTML = `
        <div class="panel" id="list-panel">
          <h2>All Projects</h2>
          ${renderFilterBarHtml(this.store)}
          <table id="project-table">
            <thead>
              <tr>
                <th data-col="id" title="Click to sort by ID">ID</th>
                <th data-col="title" title="Click to sort by Project Title">Project</th>
                <th data-col="project_type" title="Click to sort by Type">Type</th>
                <th data-col="category" title="Click to sort by Category">Category</th>
                <th data-col="start_year" title="Click to sort by Year">Year</th>
                <th data-col="status" title="Click to sort by Status">Status</th>
                <th data-col="sync_status" title="Click to sort by Sync Status">Sync Status</th>
                <th data-col="amount" style="text-align:right" title="Click to sort by Budget">Budget</th>
              </tr>
            </thead>
            <tbody id="project-tbody"></tbody>
          </table>
        </div>
      `;
      attachFilterBarListeners(this.store, () => this.renderRows());
      this._attachSortListeners();
    }

    this._updateSortIndicators();
    this.renderRows();
  }

  _attachSortListeners() {
    const table = document.getElementById('project-table');
    if (!table) return;
    table.querySelectorAll('th[data-col]').forEach((th) => {
      th.addEventListener('click', () => {
        const col = th.getAttribute('data-col');
        if (this.store.tableSort.column === col) {
          this.store.tableSort.direction = this.store.tableSort.direction === 'asc' ? 'desc' : 'asc';
        } else {
          this.store.tableSort.column = col;
          this.store.tableSort.direction =
            col === 'amount' || col === 'start_year' || col === 'sync_status' ? 'desc' : 'asc';
        }
        this._updateSortIndicators();
        this.renderRows();
      });
    });
  }

  _updateSortIndicators() {
    const table = document.getElementById('project-table');
    if (!table) return;
    table.querySelectorAll('th[data-col]').forEach((th) => {
      const col = th.getAttribute('data-col');
      const baseTitle = th.getAttribute('data-label') || th.textContent.replace(/[▲▼↕\s]+$/, '');
      th.setAttribute('data-label', baseTitle);
      if (this.store.tableSort.column === col) {
        const icon = this.store.tableSort.direction === 'asc' ? ' ▲' : ' ▼';
        th.innerHTML = `${escapeHtml(baseTitle)} <span style="font-size:10px;display:inline-block;">${icon}</span>`;
        th.style.background = '#0e253c';
      } else {
        th.innerHTML = `${escapeHtml(baseTitle)} <span style="opacity:0.35;font-size:9px;display:inline-block;">↕</span>`;
        th.style.background = '#1a3a5c';
      }
    });
  }

  renderRows() {
    let filtered = this.store.getFilteredProjects();
    if (this.store.tableSort.column) {
      filtered = sortProjects(filtered, this.store.tableSort.column, this.store.tableSort.direction);
    }
    this.mapController.syncVisibleMarkers(filtered);

    const tbody = document.getElementById('project-tbody');
    if (!tbody) return;

    tbody.innerHTML = filtered
      .map((p) => {
        const idx = this.store.projects.indexOf(p);
        const amt = p.amount
          ? `$${Number(p.amount).toLocaleString()}`
          : p.budget
            ? `$${Number(p.budget).toLocaleString()}`
            : '—';
        const pStatus = escapeHtml((p.status || '').toLowerCase());
        return `
          <tr data-idx="${idx}">
            <td style="font-size:11px;color:#888;white-space:nowrap;"><strong>${escapeHtml(p.id || p.grant_id)}</strong></td>
            <td>${escapeHtml(p.title || 'Untitled')}</td>
            <td><span class="badge badge-type">${escapeHtml(getProjectType(p))}</span></td>
            <td>${escapeHtml(p.category || '—')}</td>
            <td>${escapeHtml(p.start_year || '—')}</td>
            <td><span class="badge badge-${pStatus}">${escapeHtml(p.status || '—')}</span></td>
            <td>${renderProjectSyncBadgeHtml(p)}</td>
            <td style="text-align:right">${amt}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('tr[data-idx]').forEach((row) => {
      const idx = Number(row.getAttribute('data-idx'));
      row.addEventListener('click', (e) => {
        if (e.target.closest('a.spc-badge-link')) return;
        this.onSelectProject(idx);
      });
      row.addEventListener('mouseenter', () => this.mapController.hoverMarkerStart(idx));
      row.addEventListener('mouseleave', () => this.mapController.hoverMarkerStop());
    });
  }
}

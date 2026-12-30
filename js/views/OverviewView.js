// ============================================================
// js/views/OverviewView.js — Club overview panel, KPIs & Chart.js breakdown
// ============================================================

import { getProjectType, projectMatchesClub } from '../utils/formatters.js';
import { attachFilterBarListeners, renderFilterBarHtml } from './filterBar.js';

export class OverviewView {
  constructor(store, mapController, onUpdateClubBranding) {
    this.store = store;
    this.mapController = mapController;
    this.onUpdateClubBranding = onUpdateClubBranding;
    this.chart = null;
  }

  render() {
    this.store.currentView = 'overview';
    const newUrl = new URL(window.location);
    newUrl.searchParams.delete('project');
    newUrl.searchParams.delete('id');
    newUrl.searchParams.delete('edit');
    newUrl.searchParams.delete('new');
    window.history.replaceState({}, '', newUrl);

    const rp = document.getElementById('right-pane');
    if (!document.getElementById('overview-panel')) {
      rp.innerHTML = `
        <div class="panel" id="overview-panel">
          <h2>Club Projects Overview <span id="ov-filter-notice"></span></h2>
          ${renderFilterBarHtml(this.store)}
          <div style="background:white;border:1px solid #ddd;border-radius:6px;padding:14px;line-height:1.7;margin-bottom:16px;">
            <p id="ov-club-description"></p>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3, 1fr);gap:10px;margin-bottom:16px;">
            <div style="background:white;border:1px solid #ddd;border-radius:6px;padding:12px;text-align:center;">
              <div id="ov-total-count" style="font-size:22px;font-weight:bold;color:#1a3a5c;">0</div>
              <div style="font-size:11px;color:#888;text-transform:uppercase;">Projects in View</div>
            </div>
            <div style="background:white;border:1px solid #ddd;border-radius:6px;padding:12px;text-align:center;">
              <div id="ov-total-funding" style="font-size:22px;font-weight:bold;color:#1a3a5c;">$0.00M</div>
              <div style="font-size:11px;color:#888;text-transform:uppercase;">Funding in View</div>
            </div>
            <div style="background:white;border:1px solid #ddd;border-radius:6px;padding:12px;text-align:center;">
              <div id="ov-split-count" style="font-size:22px;font-weight:bold;color:#1a3a5c;">0 / 0</div>
              <div style="font-size:11px;color:#888;text-transform:uppercase;">Global Grants / Direct &amp; Other</div>
            </div>
          </div>
          <div style="background:white;border:1px solid #ddd;border-radius:6px;padding:14px;margin-bottom:14px;">
            <h3 style="margin-top:0;">Project Types Breakdown</h3>
            <div style="position:relative;height:220px;"><canvas id="chart-types"></canvas></div>
          </div>
        </div>
      `;
      attachFilterBarListeners(this.store, () => this.updateContent());
    }

    this.onUpdateClubBranding();
    this.updateContent();
  }

  updateContent() {
    const filtered = this.store.getFilteredProjects();
    this.mapController.syncVisibleMarkers(filtered);

    const totalFunding = filtered.reduce((s, p) => s + (Number(p.amount) || Number(p.budget) || 0), 0);
    const ggCount = filtered.filter((p) => getProjectType(p) === 'Global Grant').length;
    const directCount = filtered.filter((p) => getProjectType(p) !== 'Global Grant').length;

    const clubMeta = this.store.getClubMetaById(this.store.currentClubId);
    const clubTotal = this.store.projects.filter((p) =>
      projectMatchesClub(p, this.store.currentClubId, clubMeta)
    ).length;

    const f = this.store.filters;
    const hasSubFilter = Boolean(f.type || f.status || f.sync || f.category || f.year || f.search);

    const noticeEl = document.getElementById('ov-filter-notice');
    if (noticeEl) {
      if (hasSubFilter) {
        noticeEl.innerHTML = `<span style="font-size:12px;color:#d97706;font-weight:normal;"> (Filtered: ${filtered.length} of ${clubTotal})</span>`;
      } else if (this.store.currentClubId !== 'all' && clubTotal < this.store.projects.length) {
        noticeEl.innerHTML = `<span style="font-size:12px;color:#64748b;font-weight:normal;"> (${filtered.length} club projects of ${this.store.projects.length} total)</span>`;
      } else {
        noticeEl.innerHTML = '';
      }
    }

    const countEl = document.getElementById('ov-total-count');
    if (countEl) countEl.textContent = String(filtered.length);

    const fundingEl = document.getElementById('ov-total-funding');
    if (fundingEl) fundingEl.textContent = `$${(totalFunding / 1e6).toFixed(2)}M`;

    const splitEl = document.getElementById('ov-split-count');
    if (splitEl) splitEl.textContent = `${ggCount} / ${directCount}`;

    this._renderTypeChart(filtered);
  }

  _renderTypeChart(filteredProjects) {
    const canvas = document.getElementById('chart-types');
    if (!canvas || !window.Chart) return;
    if (this.chart) this.chart.destroy();

    const typeMap = {};
    filteredProjects.forEach((p) => {
      const t = getProjectType(p);
      typeMap[t] = (typeMap[t] || 0) + 1;
    });

    const labels = Object.keys(typeMap);
    const counts = Object.values(typeMap);

    this.chart = new window.Chart(canvas, {
      type: 'doughnut',
      data: {
        labels: labels.length ? labels : ['No Data'],
        datasets: [
          {
            data: counts.length ? counts : [1],
            backgroundColor: counts.length ? ['#1a3a5c', '#8b5cf6', '#059669', '#f59e0b', '#dc2626'] : ['#cbd5e1'],
          },
        ],
      },
      options: { responsive: true, maintainAspectRatio: false },
    });
  }
}

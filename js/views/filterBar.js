// ============================================================
// js/views/filterBar.js — Shared filter bar HTML and event wiring
// ============================================================

import { capitalize, escapeHtml, getProjectType } from '../utils/formatters.js';

export function renderFilterBarHtml(store) {
  const types = Array.from(new Set(store.projects.map((p) => getProjectType(p)).filter(Boolean))).sort();
  const statuses = Array.from(new Set(store.projects.map((p) => p.status).filter(Boolean))).sort();
  const categories = Array.from(new Set(store.projects.map((p) => p.category).filter(Boolean))).sort();
  const years = Array.from(new Set(store.projects.map((p) => p.start_year).filter(Boolean))).sort();

  const f = store.filters;
  const typeOptions = types
    .map((t) => `<option value="${escapeHtml(t)}" ${f.type === t ? 'selected' : ''}>${escapeHtml(t)}</option>`)
    .join('');
  const statusOptions = statuses
    .map(
      (s) =>
        `<option value="${escapeHtml(s)}" ${f.status === s ? 'selected' : ''}>${escapeHtml(capitalize(s))}</option>`
    )
    .join('');
  const catOptions = categories
    .map((c) => `<option value="${escapeHtml(c)}" ${f.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`)
    .join('');
  const yearOptions = years
    .map(
      (y) =>
        `<option value="${escapeHtml(y)}" ${f.year === String(y) ? 'selected' : ''}>${escapeHtml(y)}</option>`
    )
    .join('');

  return `
    <div class="filters">
      <select id="filter-type"><option value="">All Grant / Project Types</option>${typeOptions}</select>
      <select id="filter-status"><option value="">All statuses</option>${statusOptions}</select>
      <select id="filter-sync">
        <option value="">All Sync Statuses</option>
        <option value="synced" ${f.sync === 'synced' ? 'selected' : ''}>✓ Synced to SPC</option>
        <option value="unsynced" ${f.sync === 'unsynced' ? 'selected' : ''}>Not Synced</option>
      </select>
      <select id="filter-category"><option value="">All categories</option>${catOptions}</select>
      <select id="filter-year"><option value="">All years</option>${yearOptions}</select>
      <input id="filter-search" type="text" placeholder="Search title, ID, partner…" value="${escapeHtml(f.search)}" style="flex:1;min-width:120px;">
    </div>
  `;
}

export function attachFilterBarListeners(store, onFilterChanged) {
  const map = {
    'filter-type': 'type',
    'filter-status': 'status',
    'filter-sync': 'sync',
    'filter-category': 'category',
    'filter-year': 'year',
    'filter-search': 'search',
  };
  Object.entries(map).forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', (e) => {
      store.filters[key] = e.target.value;
      onFilterChanged();
    });
  });
}

// ============================================================
// js/state/store.js — Encapsulated application state store
// ============================================================

import { DEFAULT_CLUBS } from '../config.js';
import { getProjectSpcUrl, getProjectType, projectMatchesClub } from '../utils/formatters.js';

export class AppStore {
  constructor() {
    this.projects = [];
    this.clubs = DEFAULT_CLUBS.map((c) => ({ ...c }));
    this.currentClubId = this._getInitialClubIdFromUrl();
    this.currentView = 'overview';
    this.currentIndex = 0;
    this.activeEditIdx = null;
    this.isMaintenanceMode = false;
    this.authSession = null;
    this.activeProjectId = null;

    this.filters = {
      type: '',
      status: '',
      category: '',
      year: '',
      sync: '',
      search: '',
    };

    this.tableSort = {
      column: null,
      direction: 'asc',
    };
  }

  _getInitialClubIdFromUrl() {
    if (typeof window === 'undefined') return 'lake-atitlan';
    const params = new URLSearchParams(window.location.search);
    const raw = (params.get('club') || '').trim().toLowerCase();
    return raw || 'lake-atitlan';
  }

  getClubMetaById(clubId) {
    if (!clubId || clubId === 'all') return null;
    const found = this.clubs.find((c) => String(c.id || '').toLowerCase() === String(clubId).toLowerCase());
    return found || this.clubs[0] || DEFAULT_CLUBS[0];
  }

  getCurrentClubMeta() {
    return this.getClubMetaById(this.currentClubId) || DEFAULT_CLUBS[0];
  }

  findProjectById(projectId) {
    if (!projectId) return null;
    const target = String(projectId).trim().toLowerCase();
    return this.projects.find((item) => String(item.id || item.grant_id || '').trim().toLowerCase() === target) || null;
  }

  findProjectIndexById(projectId) {
    if (!projectId) return -1;
    const target = String(projectId).trim().toLowerCase();
    return this.projects.findIndex((item) => String(item.id || item.grant_id || '').trim().toLowerCase() === target);
  }

  mergeClubs(loadedClubs) {
    if (!Array.isArray(loadedClubs) || loadedClubs.length === 0) return this.clubs;
    const byId = {};
    DEFAULT_CLUBS.forEach((c) => {
      byId[c.id] = { ...c };
    });
    loadedClubs.forEach((c) => {
      if (c && c.id) {
        byId[c.id] = { ...(byId[c.id] || {}), ...c };
      }
    });
    const merged = Object.values(byId);
    merged.sort((a, b) => {
      if (a.id === 'lake-atitlan') return -1;
      if (b.id === 'lake-atitlan') return 1;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    this.clubs = merged;
    return this.clubs;
  }

  getFilteredProjects() {
    const t = (this.filters.type || '').trim().toLowerCase();
    const s = (this.filters.status || '').trim().toLowerCase();
    const syncVal = (this.filters.sync || '').trim().toLowerCase();
    const c = (this.filters.category || '').trim().toLowerCase();
    const y = (this.filters.year || '').trim();
    const q = (this.filters.search || '').trim().toLowerCase();
    const clubMeta = this.getClubMetaById(this.currentClubId);

    return this.projects.filter((p) => {
      if (!projectMatchesClub(p, this.currentClubId, clubMeta)) return false;
      if (t && getProjectType(p).toLowerCase() !== t) return false;
      if (s && String(p.status || '').trim().toLowerCase() !== s) return false;
      if (syncVal) {
        const isSpc = Boolean((p.sync_status && p.sync_status.spc && p.sync_status.spc.exported) || getProjectSpcUrl(p));
        if (syncVal === 'synced' && !isSpc) return false;
        if (syncVal === 'unsynced' && isSpc) return false;
      }
      if (c && String(p.category || '').trim().toLowerCase() !== c) return false;
      if (y && String(p.start_year || '').trim() !== y) return false;
      if (q) {
        const match =
          (p.title && p.title.toLowerCase().includes(q)) ||
          (p.id && String(p.id).toLowerCase().includes(q)) ||
          (p.grant_id && String(p.grant_id).toLowerCase().includes(q)) ||
          (p.partner && p.partner.toLowerCase().includes(q)) ||
          (p.shepard && p.shepard.toLowerCase().includes(q)) ||
          (p.shepherd && p.shepherd.toLowerCase().includes(q)) ||
          (p.narrative && p.narrative.toLowerCase().includes(q)) ||
          (p.description && p.description.toLowerCase().includes(q));
        if (!match) return false;
      }
      return true;
    });
  }
}

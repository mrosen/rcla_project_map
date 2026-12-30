// ============================================================
// js/app.js — Composition root & UI wiring for RCLA Project Map
// ============================================================

import { OrchestratorClient } from './api/orchestratorClient.js';
import { SupabaseRepo } from './api/supabaseRepo.js';
import { MaintainerController } from './maintainer/MaintainerController.js';
import { MapController } from './map/MapController.js';
import { AppStore } from './state/store.js';
import { escapeHtml } from './utils/formatters.js';
import { OverviewView } from './views/OverviewView.js';
import { ProjectDetailView, renderProjectAssetsAndLinks } from './views/ProjectDetailView.js';
import { ProjectEditorView } from './views/ProjectEditorView.js';
import { ProjectListView } from './views/ProjectListView.js';

class RclaProjectMapApp {
  constructor() {
    this.store = new AppStore();
    this.supabaseRepo = new SupabaseRepo();
    this.orchestratorClient = new OrchestratorClient(this.supabaseRepo);
    this.initialized = false;

    this.mapController = new MapController(this.store, (idx) => this.showDetail(idx));

    this.overviewView = new OverviewView(this.store, this.mapController, () => this.updateClubBrandingUI());
    this.listView = new ProjectListView(this.store, this.mapController, (idx) => this.showDetail(idx));

    this.maintainerController = new MaintainerController(
      this.store,
      this.supabaseRepo,
      this.orchestratorClient,
      this.mapController,
      {
        onReloadData: () => this.reloadProjects(),
        onRefreshCurrentView: () => this.refreshCurrentView(),
        onClubCreated: (clubId) => this.handleClubSelectionChange(clubId),
        onProjectSpcUpdated: (projectId, guid) => this.applyExportedSpcGuid(projectId, guid),
      }
    );

    this.detailView = new ProjectDetailView(this.store, this.mapController, {
      onShowList: () => this.showList(),
      onOpenEdit: (idx) => this.openEditForm(idx),
      onExportSpc: (gid, dryRun) => this.maintainerController.triggerProjectSpcExport(gid, dryRun),
    });

    this.editorView = new ProjectEditorView(
      this.store,
      this.supabaseRepo,
      this.orchestratorClient,
      this.mapController,
      {
        onReloadData: () => this.reloadProjects(),
        onShowDetail: (idx) => this.showDetail(idx),
        onShowOverview: () => this.showOverview(),
        onTriggerRiFetch: (gid) => this.maintainerController.triggerProjectRiFetch(gid),
        onTriggerSpcExport: (gid, dryRun) => this.maintainerController.triggerProjectSpcExport(gid, dryRun),
        onEnsureSignedIn: () => this.maintainerController.ensureSignedIn(),
      }
    );
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;

    this._wireStaticDomListeners();
    this._initDivider();
    this.maintainerController.init();

    const loadedClubs = await this.supabaseRepo.loadClubs();
    if (loadedClubs) this.store.mergeClubs(loadedClubs);
    this.renderClubSelectorOptions();
    this.updateClubBrandingUI();

    try {
      await this.reloadProjects();
      this.mapController.buildMap();

      const params = new URLSearchParams(window.location.search);
      const targetId = params.get('project') || params.get('id');
      if (targetId) {
        const foundIdx = this.store.findProjectIndexById(targetId);
        if (foundIdx !== -1) {
          const isEdit = params.get('edit') === 'true' || params.get('mode') === 'edit';
          if (isEdit) this.openEditForm(foundIdx);
          else this.showDetail(foundIdx);
          return;
        }
      }

      this.showOverview();
      if (this.store.currentClubId !== 'lake-atitlan') {
        this.mapController.fitToClubProjects();
      }
    } catch (err) {
      this._updateBackendStatusError(err);
      const rp = document.getElementById('right-pane');
      if (rp) {
        rp.innerHTML = `<div style="padding:20px;color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;margin:16px;">
          <strong>Unable to load project data from Supabase.</strong><br>
          <span style="font-size:12px;">${escapeHtml(err.message || err)}</span>
        </div>`;
      }
    }
  }

  async reloadProjects() {
    const projects = await this.supabaseRepo.loadProjects();
    this.store.projects = projects;
    this._updateBackendStatusConnected(projects.length);
    this.renderClubSelectorOptions();
    this.updateClubBrandingUI();
    if (this.mapController.map) {
      this.mapController.rebuildMarkers();
    }
    return projects;
  }

  _updateBackendStatusConnected(count) {
    const indicator = document.getElementById('backend-status-indicator');
    const text = document.getElementById('backend-status-text');
    const dbBadge = document.getElementById('db-status-badge');
    if (indicator) {
      indicator.style.background = 'rgba(16, 185, 129, 0.2)';
      indicator.style.borderColor = '#10b981';
      indicator.style.color = '#34d399';
      indicator.title = `Live connection to Supabase Cloud (${count} projects).`;
    }
    if (text) text.textContent = `⚡ Supabase Cloud (${count})`;
    if (dbBadge) {
      dbBadge.textContent = '⚡ DB: Supabase (Live)';
      dbBadge.style.background = '#059669';
    }
  }

  _updateBackendStatusError(err) {
    const text = document.getElementById('backend-status-text');
    const dbBadge = document.getElementById('db-status-badge');
    if (text) text.textContent = '⚠️ Supabase Offline';
    if (dbBadge) {
      dbBadge.textContent = `⚠️ DB Error: ${err?.message || 'Offline'}`;
      dbBadge.style.background = '#dc2626';
    }
  }

  // --- Navigation & Views ---

  _setActiveNav(view) {
    document.getElementById('btn-overview')?.classList.toggle('active', view === 'overview');
    document.getElementById('btn-list')?.classList.toggle('active', view === 'list');
  }

  showOverview() {
    this.editorView.cleanup();
    this._setActiveNav('overview');
    this.overviewView.render();
  }

  showList() {
    this.editorView.cleanup();
    this._setActiveNav('list');
    this.listView.render();
  }

  showDetail(idx) {
    this.editorView.cleanup();
    this._setActiveNav('');
    this.detailView.render(idx);
  }

  openEditForm(idx) {
    if (!this.store.isMaintenanceMode) {
      this.maintainerController.toggleMaintenanceMode(true);
    }
    this._setActiveNav('');
    this.editorView.openEditForm(idx);
  }

  openCreateForm() {
    if (!this.store.isMaintenanceMode) {
      this.maintainerController.toggleMaintenanceMode(true);
    }
    this._setActiveNav('');
    this.editorView.openCreateForm();
  }

  refreshCurrentView() {
    if (this.store.currentView === 'overview') {
      this.overviewView.updateContent();
    } else if (this.store.currentView === 'list') {
      this.listView.renderRows();
    } else if (this.store.currentView === 'detail' && this.store.projects[this.store.currentIndex]) {
      this.detailView.render(this.store.currentIndex);
    }
  }

  // --- Multi-Club Switcher ---

  renderClubSelectorOptions() {
    const sel = document.getElementById('club-selector');
    if (!sel) return;
    const options = this.store.clubs
      .map((c) => {
        const distLabel = c.district ? ` (D${c.district})` : '';
        const selected = this.store.currentClubId === c.id ? 'selected' : '';
        return `<option value="${escapeHtml(c.id)}" ${selected}>${escapeHtml(c.name + distLabel)}</option>`;
      })
      .join('');
    const allSel = this.store.currentClubId === 'all' ? 'selected' : '';
    sel.innerHTML =
      options +
      `<option value="all" ${allSel}>🌎 All Rotary Clubs (${this.store.projects.length})</option>` +
      '<option value="__add_club__">➕ Add Rotary Club…</option>';
  }

  updateClubBrandingUI() {
    const titleEl = document.getElementById('nav-club-title');
    const ovDescEl = document.getElementById('ov-club-description');
    if (this.store.currentClubId === 'all') {
      if (titleEl) titleEl.textContent = 'Rotary Multi-Club — Project Map';
      document.title = 'Rotary Multi-Club — Project Map';
      if (ovDescEl) {
        ovDescEl.textContent =
          'Viewing community development projects, Global Grants, District Grants, and direct club initiatives across all participating Rotary Clubs.';
      }
    } else {
      const meta = this.store.getCurrentClubMeta();
      const cName = meta?.name || 'Rotary Club of Lake Atitlán';
      if (titleEl) titleEl.textContent = `${cName} — Projects`;
      document.title = `${cName} — Project Map`;
      if (ovDescEl) {
        ovDescEl.textContent =
          meta?.description ||
          `${cName}${meta?.district ? ` (District ${meta.district})` : ''} funds and partners on community development projects through Global Grants, District Grants, Club-to-Club collaborations, and direct club donations.`;
      }
    }
  }

  handleClubSelectionChange(val) {
    if (val === '__add_club__') {
      const sel = document.getElementById('club-selector');
      if (sel) sel.value = this.store.currentClubId;
      this.maintainerController.openAddClubModal();
      return;
    }

    this.store.currentClubId = val || 'lake-atitlan';
    const newUrl = new URL(window.location);
    if (this.store.currentClubId === 'lake-atitlan') newUrl.searchParams.delete('club');
    else newUrl.searchParams.set('club', this.store.currentClubId);
    window.history.replaceState({}, '', newUrl);

    this.updateClubBrandingUI();
    this.renderClubSelectorOptions();

    if (this.store.currentView === 'overview') this.overviewView.updateContent();
    else if (this.store.currentView === 'list') this.listView.renderRows();
    else this.showOverview();

    this.mapController.fitToClubProjects();
  }

  async applyExportedSpcGuid(projectId, guid) {
    if (!projectId || !guid) return;
    const liveSpcUrl = `https://spc.rotary.org/project?guid=${encodeURIComponent(guid)}`;
    const p = this.store.findProjectById(projectId);
    if (p) {
      p.sync_status = p.sync_status || {};
      p.sync_status.spc = {
        ...(p.sync_status.spc || {}),
        exported: true,
        in_sync: true,
        spc_project_id: guid,
        spc_url: liveSpcUrl,
      };
      p.spc_url = liveSpcUrl;
      p.spc_id = guid;
      if (this.store.currentView === 'detail' && this.store.projects[this.store.currentIndex] === p) {
        this.detailView.refreshSpcBadges(p);
        renderProjectAssetsAndLinks(p, 'photo-area', 'files-area');
      }
      if (document.getElementById('edit-sync-badges')) {
        this.editorView.renderSyncChips(projectId, p.sync_status.grant_center, p.sync_status.spc);
        this.editorView.renderSyncActions(projectId, p.sync_status.spc);
      }
    }
    const fresh = await this.supabaseRepo.loadProjectById(projectId);
    if (fresh) {
      const idx = this.store.findProjectIndexById(projectId);
      if (idx !== -1) this.store.projects[idx] = { ...this.store.projects[idx], ...fresh };
    }
  }

  // --- Static DOM Event Listeners ---

  _wireStaticDomListeners() {
    document.getElementById('btn-overview')?.addEventListener('click', () => this.showOverview());
    document.getElementById('btn-list')?.addEventListener('click', () => this.showList());
    document.getElementById('nav-club-title')?.addEventListener('dblclick', () => this.maintainerController.toggleMaintenanceMode());
    document.getElementById('club-selector')?.addEventListener('change', (e) => this.handleClubSelectionChange(e.target.value));
    document.getElementById('btn-maint-toggle')?.addEventListener('click', () => this.maintainerController.toggleMaintenanceMode());
    document.getElementById('backend-status-indicator')?.addEventListener('click', () => this.maintainerController.toggleMaintenanceMode());

    // Maintainer bar buttons
    document.getElementById('btn-maintainer-signin')?.addEventListener('click', () => this.maintainerController.openMaintainerAuthModal());
    document.getElementById('btn-rotary-account')?.addEventListener('click', () => this.maintainerController.openRotaryAuthModal(false));
    document.getElementById('btn-new-project')?.addEventListener('click', () => this.openCreateForm());
    document.getElementById('btn-sync-dry')?.addEventListener('click', () => this.maintainerController.triggerSync(true));
    document.getElementById('btn-sync-live')?.addEventListener('click', () => this.maintainerController.triggerSync(false));
    document.getElementById('btn-spc-dry')?.addEventListener('click', () => this.maintainerController.triggerSpcExport(true));
    document.getElementById('btn-spc-live')?.addEventListener('click', () => this.maintainerController.triggerSpcExport(false));
    document.getElementById('btn-cancel-task')?.addEventListener('click', () => this.maintainerController.cancelActiveTask());
    document.getElementById('btn-toggle-logs')?.addEventListener('click', () => this.maintainerController.toggleLogConsole());
    document.getElementById('btn-exit-maint')?.addEventListener('click', () => this.maintainerController.toggleMaintenanceMode(false));

    // Maintainer Supabase Auth modal
    document.getElementById('btn-close-maint-auth')?.addEventListener('click', () => this.maintainerController.closeMaintainerAuthModal(false));
    document.getElementById('btn-cancel-maint-auth')?.addEventListener('click', () => this.maintainerController.closeMaintainerAuthModal(false));
    document.getElementById('btn-submit-maint-signin')?.addEventListener('click', () => this.maintainerController.submitMaintainerSignIn());
    document.getElementById('btn-maint-signout')?.addEventListener('click', () => this.maintainerController.signOutMaintainer());
    document.getElementById('maint-password-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.maintainerController.submitMaintainerSignIn();
    });

    // AI Notes modal
    document.getElementById('btn-close-ai-notes')?.addEventListener('click', () => this.editorView.closeAiNotesModal());
    document.getElementById('btn-cancel-ai-notes')?.addEventListener('click', () => this.editorView.closeAiNotesModal());
    document.getElementById('btn-run-ai-notes')?.addEventListener('click', () => this.editorView.executeAiDraftFromNotes());

    // MyRotary Auth & MFA modal
    document.getElementById('btn-close-rotary-auth')?.addEventListener('click', () => this.maintainerController.closeRotaryAuthModal());
    document.getElementById('btn-cancel-rotary-auth')?.addEventListener('click', () => this.maintainerController.closeRotaryAuthModal());
    document.getElementById('btn-save-rotary-auth')?.addEventListener('click', () => this.maintainerController.saveRotaryCredentialsAndContinue());
    document.getElementById('btn-clear-rotary-auth')?.addEventListener('click', () => this.maintainerController.clearRotaryCredentials());
    document.getElementById('btn-default-rotary-auth')?.addEventListener('click', () => this.maintainerController.useServerDefaultRotaryCredentials());
    document.getElementById('btn-submit-rotary-mfa')?.addEventListener('click', () => this.maintainerController.submitRotaryMfaCode());

    // Add Club modal
    document.getElementById('btn-close-add-club')?.addEventListener('click', () => this.maintainerController.closeAddClubModal());
    document.getElementById('btn-cancel-add-club')?.addEventListener('click', () => this.maintainerController.closeAddClubModal());
    document.getElementById('btn-geocode-club')?.addEventListener('click', () => this.maintainerController.geocodeNewClubCity());
    document.getElementById('btn-save-new-club')?.addEventListener('click', () => this.maintainerController.saveNewClub());
  }

  _initDivider() {
    const divider = document.getElementById('divider');
    const mapPane = document.getElementById('map-pane');
    const app = document.getElementById('app');
    if (!divider || !mapPane || !app) return;

    let dragging = false;
    let startX = 0;
    let startWidth = 0;

    divider.addEventListener('mousedown', (e) => {
      dragging = true;
      startX = e.clientX;
      startWidth = mapPane.getBoundingClientRect().width;
      divider.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const appWidth = app.getBoundingClientRect().width;
      const newWidth = startWidth + (e.clientX - startX);
      const pct = Math.min(Math.max((newWidth / appWidth) * 100, 15), 85);
      mapPane.style.flex = `0 0 ${pct}%`;
    });

    document.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      divider.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    });
  }
}

const app = new RclaProjectMapApp();
window.__rclaApp = app;

window.initMap = () => {
  app.init();
};

// Handle the case where Google Maps already finished loading before the ES module evaluated
if (window.__googleMapsReady || (window.google && window.google.maps)) {
  app.init();
}

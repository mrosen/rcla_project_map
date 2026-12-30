// ============================================================
// js/maintainer/MaintainerController.js — Maintainer auth, MyRotary credentials/MFA, Add Club & SSE logs
// ============================================================

import { getEffectiveBackendUrl } from '../config.js';

const MAINT_IDLE_POLL_MS = 45000;
const MAINT_RUNNING_POLL_MS = 3000;

export class MaintainerController {
  constructor(
    store,
    supabaseRepo,
    orchestratorClient,
    mapController,
    { onReloadData, onRefreshCurrentView, onClubCreated, onProjectSpcUpdated }
  ) {
    this.store = store;
    this.supabaseRepo = supabaseRepo;
    this.orchestratorClient = orchestratorClient;
    this.mapController = mapController;
    this.onReloadData = onReloadData;
    this.onRefreshCurrentView = onRefreshCurrentView;
    this.onClubCreated = onClubCreated;
    this.onProjectSpcUpdated = onProjectSpcUpdated;

    this.evtSource = null;
    this.pollTimeout = null;
    this.logPollInterval = null;
    this.lastStatus = 'idle';
    this.mfaPromptShownForRun = false;
    this.pendingRotaryAction = null;
    this._authResolve = null;
  }

  init() {
    this.store.isMaintenanceMode = this._checkInitialMaintenanceMode();
    this.applyMaintenanceModeUI();
    this.updateRotaryAccountButtonUI();

    this.supabaseRepo.getSession().then((session) => {
      this.store.authSession = session;
      this.updateMaintainerAuthButtonUI();
    });

    this.supabaseRepo.onAuthStateChange((session) => {
      this.store.authSession = session;
      this.updateMaintainerAuthButtonUI();
    });

    if (this.store.isMaintenanceMode) {
      this.startClient();
    }

    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'M' || e.key === 'm')) {
        e.preventDefault();
        this.toggleMaintenanceMode();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (this.lastStatus !== 'running' && this.pollTimeout) {
          clearTimeout(this.pollTimeout);
          this.pollTimeout = null;
        }
      } else if (this.store.isMaintenanceMode) {
        this.pollStatus();
      }
    });
  }

  _checkInitialMaintenanceMode() {
    const params = new URLSearchParams(window.location.search);
    const maintParam = params.get('maint') || params.get('admin');
    const editParam = params.get('edit') || params.get('mode');

    if (maintParam !== null) {
      const val = maintParam.toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(val)) {
        sessionStorage.setItem('rcla_maint_mode', 'true');
        return true;
      }
      if (['false', '0', 'no', 'off'].includes(val)) {
        sessionStorage.setItem('rcla_maint_mode', 'false');
        return false;
      }
    }
    if (editParam !== null && ['true', '1', 'edit'].includes(editParam.toLowerCase())) {
      sessionStorage.setItem('rcla_maint_mode', 'true');
      return true;
    }
    return sessionStorage.getItem('rcla_maint_mode') === 'true';
  }

  toggleMaintenanceMode(forceState) {
    this.store.isMaintenanceMode =
      forceState !== undefined ? Boolean(forceState) : !this.store.isMaintenanceMode;
    sessionStorage.setItem('rcla_maint_mode', this.store.isMaintenanceMode ? 'true' : 'false');
    this.applyMaintenanceModeUI();

    if (this.store.isMaintenanceMode) {
      this.startClient();
      if (!this.store.authSession) {
        this.openMaintainerAuthModal();
      }
    } else {
      this.stopClient();
    }
    this.onRefreshCurrentView();
  }

  applyMaintenanceModeUI() {
    const panel = document.getElementById('maintainer-panel');
    const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (panel) panel.style.display = this.store.isMaintenanceMode ? 'flex' : 'none';

    const toggleBtn = document.getElementById('btn-maint-toggle');
    if (toggleBtn) {
      if (this.store.isMaintenanceMode) {
        toggleBtn.style.display = 'inline-flex';
        toggleBtn.style.background = '#d97706';
        toggleBtn.style.color = '#fff';
        toggleBtn.style.borderColor = '#b45309';
        toggleBtn.innerHTML = '🛠️ Maint Mode ON (✕ Exit)';
      } else {
        toggleBtn.style.display = 'none';
      }
    }

    const indicator = document.getElementById('backend-status-indicator');
    if (indicator) indicator.style.display = this.store.isMaintenanceMode ? 'inline-flex' : 'none';

    const hasBackend = isLocal || Boolean(getEffectiveBackendUrl());
    document.querySelectorAll('.local-only-btn').forEach((el) => {
      el.style.display = hasBackend && this.store.isMaintenanceMode ? '' : 'none';
    });

    this.updateMaintainerAuthButtonUI();
  }

  // --- Supabase Email + Password Maintainer Auth Modal ---

  updateMaintainerAuthButtonUI() {
    const btn = document.getElementById('btn-maintainer-signin');
    if (!btn) return;
    const email = this.store.authSession?.user?.email;
    if (email) {
      const short = email.length > 20 ? `${email.slice(0, 18)}…` : email;
      btn.textContent = `👤 ${short}`;
      btn.style.background = '#059669';
      btn.title = `Signed in as maintainer ${email} (click to sign out or switch account)`;
    } else {
      btn.textContent = '🔑 Maintainer Sign In';
      btn.style.background = '#dc2626';
      btn.title = 'Sign in with your Supabase Maintainer account to edit projects or run sync jobs';
    }
  }

  async ensureSignedIn() {
    const session = await this.supabaseRepo.getSession();
    this.store.authSession = session;
    this.updateMaintainerAuthButtonUI();
    if (session?.access_token) return true;

    return new Promise((resolve) => {
      this._authResolve = resolve;
      this.openMaintainerAuthModal();
    });
  }

  openMaintainerAuthModal() {
    const modal = document.getElementById('maintainer-auth-modal');
    if (!modal) return;
    const signedInBox = document.getElementById('maint-signed-in-box');
    const signInForm = document.getElementById('maint-signin-form');
    const emailSpan = document.getElementById('maint-signed-in-email');
    const errEl = document.getElementById('maint-auth-error');
    if (errEl) errEl.style.display = 'none';

    const userEmail = this.store.authSession?.user?.email;
    if (userEmail) {
      if (signedInBox) signedInBox.style.display = 'block';
      if (signInForm) signInForm.style.display = 'none';
      if (emailSpan) emailSpan.textContent = userEmail;
    } else {
      if (signedInBox) signedInBox.style.display = 'none';
      if (signInForm) signInForm.style.display = 'block';
      const emailInp = document.getElementById('maint-email-input');
      if (emailInp) emailInp.focus();
    }
    modal.style.display = 'flex';
  }

  closeMaintainerAuthModal(authenticated = false) {
    const modal = document.getElementById('maintainer-auth-modal');
    if (modal) modal.style.display = 'none';
    if (this._authResolve) {
      const res = this._authResolve;
      this._authResolve = null;
      res(authenticated);
    }
  }

  async submitMaintainerSignIn() {
    const email = document.getElementById('maint-email-input')?.value.trim() || '';
    const password = document.getElementById('maint-password-input')?.value || '';
    const errEl = document.getElementById('maint-auth-error');
    const btn = document.getElementById('btn-submit-maint-signin');

    if (!email || !password) {
      if (errEl) {
        errEl.style.display = 'block';
        errEl.textContent = 'Please enter both email and password.';
      }
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Signing in…';
    }
    if (errEl) errEl.style.display = 'none';

    try {
      const session = await this.supabaseRepo.signInWithPassword(email, password);
      this.store.authSession = session;
      this.updateMaintainerAuthButtonUI();
      const pwdInp = document.getElementById('maint-password-input');
      if (pwdInp) pwdInp.value = '';
      this.closeMaintainerAuthModal(true);
    } catch (err) {
      if (errEl) {
        errEl.style.display = 'block';
        errEl.textContent = err.message || 'Sign-in failed. Check your Supabase credentials.';
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Sign In';
      }
    }
  }

  async signOutMaintainer() {
    await this.supabaseRepo.signOut();
    this.store.authSession = null;
    this.updateMaintainerAuthButtonUI();
    this.closeMaintainerAuthModal(false);
  }

  // --- SSE Log Stream & Status Polling ---

  _schedulePoll(delayMs) {
    if (this.pollTimeout) {
      clearTimeout(this.pollTimeout);
      this.pollTimeout = null;
    }
    if (!this.store.isMaintenanceMode) return;
    if (document.hidden && this.lastStatus !== 'running') return;
    this.pollTimeout = setTimeout(() => this.pollStatus(), delayMs || MAINT_IDLE_POLL_MS);
  }

  startClient() {
    if (!this.store.isMaintenanceMode) return;
    const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (!isLocal && !getEffectiveBackendUrl()) return;

    this.fetchLogHistory();

    if (!this.evtSource) {
      try {
        this.evtSource = this.orchestratorClient.createLogEventSource();
        this.evtSource.onmessage = (event) => {
          const line = event.data || '';
          this._appendLogLine(line);
          this._inspectLogLine(line);
        };
        this.evtSource.onerror = () => {
          const badge = document.getElementById('sync-status-badge');
          if (badge) {
            badge.textContent = 'Sync: Local Offline';
            badge.style.background = '#64748b';
          }
        };
      } catch {
        // Ignore EventSource connection failures when orchestrator is offline
      }
    }
    this.pollStatus();
  }

  stopClient() {
    if (this.pollTimeout) {
      clearTimeout(this.pollTimeout);
      this.pollTimeout = null;
    }
    if (this.evtSource) {
      try {
        this.evtSource.close();
      } catch {}
      this.evtSource = null;
    }
  }

  _appendLogLine(line, color = null) {
    const logDiv = document.getElementById('log-output');
    const drawer = document.getElementById('log-drawer');
    if (!logDiv) return;
    const div = document.createElement('div');
    div.className = 'log-line';
    if (color) div.style.color = color;
    div.textContent = line;
    logDiv.appendChild(div);
    if (drawer) drawer.scrollTop = drawer.scrollHeight;
  }

  _inspectLogLine(line) {
    if (line.includes('[MFA_REQUIRED]') && !this.mfaPromptShownForRun) {
      this.mfaPromptShownForRun = true;
      this.openRotaryAuthModal(true);
    }

    const mPid = line.match(
      /(?:Processing:\s*|Targeting single specific project:\s*|Supabase projects [(]|SPC export for\s+)([A-Za-z0-9_-]+)/i
    );
    if (mPid?.[1]) this.store.activeProjectId = mPid[1].trim();

    const mGuid = line.match(/(?:(?:Created|Updated)\s+in\s+SPC:\s*|SPC Project Key:\s*|guid=)([0-9a-fA-F-]{32,36})/i);
    if (mGuid?.[1] && this.store.activeProjectId) {
      this.onProjectSpcUpdated(this.store.activeProjectId, mGuid[1].trim());
    }
  }

  async fetchLogHistory() {
    try {
      const data = await this.orchestratorClient.getLogHistory();
      const logDiv = document.getElementById('log-output');
      const drawer = document.getElementById('log-drawer');
      if (logDiv && data?.logs?.length) {
        logDiv.innerHTML = '';
        data.logs.forEach((line) => {
          this._appendLogLine(line);
          this._inspectLogLine(line);
        });
        if (drawer) drawer.scrollTop = drawer.scrollHeight;
      }
    } catch {}
  }

  startLogPolling(durationMs = 300000) {
    if (this.logPollInterval) clearInterval(this.logPollInterval);
    this.fetchLogHistory();
    const endTime = Date.now() + durationMs;
    this.logPollInterval = setInterval(async () => {
      try {
        await this.fetchLogHistory();
        const sData = await this.orchestratorClient.getStatus();
        if (sData.status !== 'running') {
          await this.fetchLogHistory();
          clearInterval(this.logPollInterval);
          this.logPollInterval = null;
          return;
        }
      } catch {}
      if (Date.now() > endTime) {
        clearInterval(this.logPollInterval);
        this.logPollInterval = null;
      }
    }, 1500);
  }

  async pollStatus() {
    if (!this.store.isMaintenanceMode) return;
    try {
      const data = await this.orchestratorClient.getStatus();
      const badge = document.getElementById('sync-status-badge');
      if (badge) {
        let label = String(data.status || 'idle').toUpperCase();
        if (data.task) label += ` (${data.task === 'spc_export' ? 'SPC' : 'GrantCenter'})`;
        badge.textContent = `Status: ${label}`;
        badge.style.background =
          data.status === 'running' ? '#d97706' : data.status === 'error' ? '#dc2626' : '#059669';
      }

      const cancelBtn = document.getElementById('btn-cancel-task');
      if (cancelBtn) {
        cancelBtn.style.display = data.status === 'running' ? 'inline-block' : 'none';
        if (data.status !== 'running') {
          cancelBtn.disabled = false;
          cancelBtn.textContent = '🛑 Cancel Task';
        }
      }

      if (data.waiting_for_mfa && !this.mfaPromptShownForRun) {
        this.mfaPromptShownForRun = true;
        this.openRotaryAuthModal(true);
      }

      if (this.lastStatus === 'running' && data.status !== 'running') {
        await this.fetchLogHistory();
        await this.onReloadData();
        this.onRefreshCurrentView();
      }

      this.lastStatus = data.status;
      this._schedulePoll(data.status === 'running' ? MAINT_RUNNING_POLL_MS : MAINT_IDLE_POLL_MS);
    } catch {
      const badge = document.getElementById('sync-status-badge');
      if (badge) {
        badge.textContent = 'Orchestrator: Offline';
        badge.style.background = '#64748b';
      }
      this._schedulePoll(MAINT_IDLE_POLL_MS);
    }
  }

  toggleLogConsole(forceOpen) {
    const drawer = document.getElementById('log-drawer');
    if (!drawer) return;
    const willOpen = forceOpen || drawer.style.display === 'none' || !drawer.style.display;
    drawer.style.display = willOpen ? 'block' : 'none';
    if (willOpen) {
      this.fetchLogHistory();
      drawer.scrollTop = drawer.scrollHeight;
    }
  }

  // --- MyRotary Session Credentials & MFA Modal ---

  getSessionRotaryCredentials() {
    return {
      email: sessionStorage.getItem('rcla_rotary_email') || '',
      password: sessionStorage.getItem('rcla_rotary_password') || '',
      useDefault: sessionStorage.getItem('rcla_rotary_use_default') === 'true',
    };
  }

  updateRotaryAccountButtonUI() {
    const btn = document.getElementById('btn-rotary-account');
    if (!btn) return;
    const creds = this.getSessionRotaryCredentials();
    if (creds.email) {
      const shortEmail = creds.email.length > 22 ? `${creds.email.slice(0, 20)}…` : creds.email;
      btn.textContent = `🔐 MyRotary: ${shortEmail}`;
      btn.style.background = '#059669';
    } else if (creds.useDefault) {
      btn.textContent = '🔐 MyRotary: Server Default';
      btn.style.background = '#0284c7';
    } else {
      btn.textContent = '🔐 MyRotary Account';
      btn.style.background = '#0284c7';
    }
  }

  ensureRotaryCredentials(actionCallback) {
    const creds = this.getSessionRotaryCredentials();
    if ((creds.email && creds.password) || creds.useDefault) {
      actionCallback(creds);
      return;
    }
    this.pendingRotaryAction = actionCallback;
    this.openRotaryAuthModal(false);
  }

  openRotaryAuthModal(showMfa = false) {
    const modal = document.getElementById('rotary-auth-modal');
    if (!modal) return;
    const creds = this.getSessionRotaryCredentials();
    const emailInp = document.getElementById('rotary-email-input');
    const passInp = document.getElementById('rotary-password-input');
    const mfaSec = document.getElementById('rotary-mfa-section');
    const statusEl = document.getElementById('rotary-auth-status');

    if (emailInp) emailInp.value = creds.email || '';
    if (passInp) passInp.value = creds.password || '';
    if (mfaSec) mfaSec.style.display = showMfa ? 'block' : 'none';
    if (statusEl) {
      statusEl.textContent = creds.email
        ? `✓ Session configured for ${creds.email}`
        : creds.useDefault
          ? 'ℹ️ Currently using Server Default (.env) credentials.'
          : '';
      statusEl.style.color = creds.email ? '#059669' : '#0284c7';
    }

    modal.style.display = 'flex';
    if (showMfa) {
      const mfaInp = document.getElementById('rotary-mfa-input');
      if (mfaInp) {
        mfaInp.value = '';
        mfaInp.focus();
      }
    } else {
      emailInp?.focus();
    }
  }

  closeRotaryAuthModal() {
    const modal = document.getElementById('rotary-auth-modal');
    if (modal) modal.style.display = 'none';
    this.pendingRotaryAction = null;
  }

  saveRotaryCredentialsAndContinue() {
    const email = document.getElementById('rotary-email-input')?.value.trim() || '';
    const password = document.getElementById('rotary-password-input')?.value || '';
    const statusEl = document.getElementById('rotary-auth-status');

    if (!email || !password) {
      if (statusEl) {
        statusEl.textContent = '⚠️ Enter both MyRotary email and password, or click "Use Server Default".';
        statusEl.style.color = '#dc2626';
      }
      return;
    }

    sessionStorage.setItem('rcla_rotary_email', email);
    sessionStorage.setItem('rcla_rotary_password', password);
    sessionStorage.removeItem('rcla_rotary_use_default');
    this.updateRotaryAccountButtonUI();

    const cb = this.pendingRotaryAction;
    this.pendingRotaryAction = null;
    const modal = document.getElementById('rotary-auth-modal');
    if (modal) modal.style.display = 'none';
    if (typeof cb === 'function') cb(this.getSessionRotaryCredentials());
  }

  useServerDefaultRotaryCredentials() {
    sessionStorage.removeItem('rcla_rotary_email');
    sessionStorage.removeItem('rcla_rotary_password');
    sessionStorage.setItem('rcla_rotary_use_default', 'true');
    this.updateRotaryAccountButtonUI();

    const cb = this.pendingRotaryAction;
    this.pendingRotaryAction = null;
    const modal = document.getElementById('rotary-auth-modal');
    if (modal) modal.style.display = 'none';
    if (typeof cb === 'function') cb(this.getSessionRotaryCredentials());
  }

  clearRotaryCredentials() {
    sessionStorage.removeItem('rcla_rotary_email');
    sessionStorage.removeItem('rcla_rotary_password');
    sessionStorage.removeItem('rcla_rotary_use_default');
    const emailInp = document.getElementById('rotary-email-input');
    const passInp = document.getElementById('rotary-password-input');
    if (emailInp) emailInp.value = '';
    if (passInp) passInp.value = '';
    this.updateRotaryAccountButtonUI();
  }

  async submitRotaryMfaCode() {
    const code = document.getElementById('rotary-mfa-input')?.value.trim() || '';
    const mfaStatus = document.getElementById('rotary-mfa-status');
    if (!code) return;
    if (!(await this.ensureSignedIn())) return;
    try {
      await this.orchestratorClient.submitMfaCode(code);
      if (mfaStatus) {
        mfaStatus.style.display = 'block';
        mfaStatus.textContent = '✅ Verification code sent to MyRotary session!';
      }
      setTimeout(() => this.closeRotaryAuthModal(), 1000);
    } catch (err) {
      alert(`Failed to submit MFA code: ${err.message}`);
    }
  }

  // --- Job Triggers & Cancellation ---

  _prepareJobUi() {
    this.mfaPromptShownForRun = false;
    const cancelBtn = document.getElementById('btn-cancel-task');
    if (cancelBtn) {
      cancelBtn.style.display = 'inline-block';
      cancelBtn.disabled = false;
      cancelBtn.textContent = '🛑 Cancel Task';
    }
    this.toggleLogConsole(true);
    this.startLogPolling();
  }

  async triggerSync(dryRun = true) {
    if (!(await this.ensureSignedIn())) return;
    this.ensureRotaryCredentials(async (creds) => {
      this._prepareJobUi();
      try {
        await this.orchestratorClient.triggerGrantCenterSync({
          dryRun,
          rotaryEmail: creds.email,
          rotaryPassword: creds.password,
          clubId: this.store.currentClubId !== 'all' ? this.store.currentClubId : 'lake-atitlan',
        });
      } catch (err) {
        this._appendLogLine(`❌ Grant Center sync failed: ${err.message}`, '#f87171');
      }
    });
  }

  async triggerSpcExport(dryRun = true) {
    if (!(await this.ensureSignedIn())) return;
    this.ensureRotaryCredentials(async (creds) => {
      this._prepareJobUi();
      try {
        await this.orchestratorClient.triggerSpcExport({
          dryRun,
          rotaryEmail: creds.email,
          rotaryPassword: creds.password,
          clubId: this.store.currentClubId !== 'all' ? this.store.currentClubId : 'lake-atitlan',
        });
      } catch (err) {
        this._appendLogLine(`❌ SPC export failed: ${err.message}`, '#f87171');
      }
    });
  }

  async triggerProjectRiFetch(projectId) {
    if (!(await this.ensureSignedIn())) return;
    this.store.activeProjectId = projectId;
    this.ensureRotaryCredentials(async (creds) => {
      if (!confirm(`Fetch files and reconcile attachments from Rotary Grant Center for ${projectId}?`)) return;
      this._prepareJobUi();
      try {
        await this.orchestratorClient.triggerProjectRiFetch(projectId, {
          rotaryEmail: creds.email,
          rotaryPassword: creds.password,
          clubId: this.store.currentClubId !== 'all' ? this.store.currentClubId : 'lake-atitlan',
        });
      } catch (err) {
        this._appendLogLine(`❌ RI fetch failed: ${err.message}`, '#f87171');
      }
    });
  }

  async triggerProjectSpcExport(projectId, dryRun = true) {
    if (!(await this.ensureSignedIn())) return;
    this.store.activeProjectId = projectId;
    this.ensureRotaryCredentials(async (creds) => {
      if (!dryRun) {
        const acctNote = creds.email ? `MyRotary account: ${creds.email}` : 'Server default MyRotary account';
        if (
          !confirm(
            `Proceed with LIVE export to Rotary Service Project Center (SPC) for project ${projectId}?\n\nAccount: ${acctNote}\nClub: ${this.store.getCurrentClubMeta().name || this.store.currentClubId}`
          )
        ) {
          return;
        }
      }
      this._prepareJobUi();
      this._appendLogLine(
        `[${new Date().toLocaleTimeString()}] Initiating SPC export for ${projectId} (${dryRun ? 'Dry Run' : 'Live'})...`,
        '#38bdf8'
      );
      try {
        await this.orchestratorClient.triggerProjectSpcExport(projectId, {
          dryRun,
          rotaryEmail: creds.email,
          rotaryPassword: creds.password,
          clubId: this.store.currentClubId !== 'all' ? this.store.currentClubId : 'lake-atitlan',
        });
      } catch (err) {
        this._appendLogLine(`❌ Error triggering SPC export: ${err.message}`, '#f87171');
      }
    });
  }

  async cancelActiveTask() {
    if (!(await this.ensureSignedIn())) return;
    const cancelBtn = document.getElementById('btn-cancel-task');
    if (cancelBtn) {
      cancelBtn.disabled = true;
      cancelBtn.textContent = '🛑 Cancelling…';
    }
    this._appendLogLine(`[${new Date().toLocaleTimeString()}] 🛑 Sending cancel request to orchestrator...`, '#f87171');
    try {
      await this.orchestratorClient.cancelActiveTask();
      if (this.logPollInterval) {
        clearInterval(this.logPollInterval);
        this.logPollInterval = null;
      }
      const badge = document.getElementById('sync-status-badge');
      if (badge) {
        badge.textContent = 'Status: CANCELLED';
        badge.style.background = '#64748b';
      }
      await this.fetchLogHistory();
      this.pollStatus();
    } catch (err) {
      alert(`Failed to cancel task: ${err.message}`);
    } finally {
      if (cancelBtn) {
        cancelBtn.disabled = false;
        cancelBtn.textContent = '🛑 Cancel Task';
      }
    }
  }

  // --- Add Club Modal ---

  openAddClubModal() {
    const modal = document.getElementById('add-club-modal');
    const errEl = document.getElementById('add-club-error');
    if (errEl) errEl.style.display = 'none';
    if (modal) {
      modal.style.display = 'flex';
      const nameInp = document.getElementById('new-club-name');
      if (nameInp) {
        nameInp.value = '';
        nameInp.focus();
      }
    }
  }

  closeAddClubModal() {
    const modal = document.getElementById('add-club-modal');
    if (modal) modal.style.display = 'none';
  }

  async geocodeNewClubCity() {
    const city = document.getElementById('new-club-city')?.value.trim() || '';
    const state = document.getElementById('new-club-state')?.value.trim() || '';
    const country = document.getElementById('new-club-country')?.value.trim() || '';
    const addr = [city, state, country].filter(Boolean).join(', ');
    if (!addr) {
      alert('Please enter a City / Municipality or Country first.');
      return;
    }
    try {
      const { lat, lng } = await this.mapController.geocodeAddress(addr);
      const latInp = document.getElementById('new-club-lat');
      const lngInp = document.getElementById('new-club-lng');
      if (latInp) latInp.value = lat.toFixed(4);
      if (lngInp) lngInp.value = lng.toFixed(4);
    } catch (err) {
      alert(err.message);
    }
  }

  async saveNewClub() {
    if (!(await this.ensureSignedIn())) return;
    const name = document.getElementById('new-club-name')?.value.trim() || '';
    const district = document.getElementById('new-club-district')?.value.trim() || '';
    const country = document.getElementById('new-club-country')?.value.trim() || 'United States';
    const city = document.getElementById('new-club-city')?.value.trim() || '';
    const state = document.getElementById('new-club-state')?.value.trim() || '';
    const lat = parseFloat(document.getElementById('new-club-lat')?.value || '14.74');
    const lng = parseFloat(document.getElementById('new-club-lng')?.value || '-91.20');
    const desc = document.getElementById('new-club-description')?.value.trim() || '';
    const errEl = document.getElementById('add-club-error');

    if (!name) {
      if (errEl) {
        errEl.style.display = 'block';
        errEl.textContent = 'Please enter the Club Name.';
      }
      return;
    }

    const shortName = name.replace(/^(?:Rotary Club of\s+|Club Rotario de\s+)/i, '').trim() || name;
    const slug =
      shortName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'rotary-club';

    let newClubObj = {
      id: slug,
      name,
      short_name: shortName,
      district,
      country,
      default_city: city,
      default_state: state,
      default_lat: Number.isFinite(lat) ? lat : 14.74,
      default_lng: Number.isFinite(lng) ? lng : -91.2,
      default_zoom: 9,
      default_language: country.toLowerCase().includes('guatemala') ? 'Spanish' : 'English',
      description:
        desc ||
        `${name}${district ? ` (District ${district})` : ''} community service projects, District Grants, and Global Grants.`,
    };

    const btn = document.getElementById('btn-save-new-club');
    if (btn) {
      btn.textContent = 'Saving…';
      btn.disabled = true;
    }

    try {
      try {
        const bData = await this.orchestratorClient.upsertClub(newClubObj);
        if (bData?.club) newClubObj = { ...newClubObj, ...bData.club };
      } catch {
        // Fallback to direct Supabase persistence when orchestrator is unreachable
      }

      const idx = this.store.clubs.findIndex((c) => c.id === newClubObj.id);
      if (idx >= 0) this.store.clubs[idx] = { ...this.store.clubs[idx], ...newClubObj };
      else this.store.clubs.push(newClubObj);

      await this.supabaseRepo.saveClubsRegistry(newClubObj, this.store.clubs);
      this.closeAddClubModal();
      this.onClubCreated(newClubObj.id);
    } finally {
      if (btn) {
        btn.textContent = '➕ Register Club';
        btn.disabled = false;
      }
    }
  }
}

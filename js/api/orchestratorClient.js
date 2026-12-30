// ============================================================
// js/api/orchestratorClient.js — Authenticated FastAPI Orchestrator HTTP/SSE client
// ============================================================

import { getEffectiveBackendUrl } from '../config.js';

export class OrchestratorClient {
  constructor(supabaseRepo) {
    this.supabaseRepo = supabaseRepo;
  }

  get baseUrl() {
    return getEffectiveBackendUrl();
  }

  async _authHeaders(includeJson = true) {
    const headers = {};
    if (includeJson) headers['Content-Type'] = 'application/json';
    const token = await this.supabaseRepo.getAccessToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  async _request(path, options = {}) {
    const url = `${this.baseUrl}${path}`;
    const headers = await this._authHeaders(options.body !== undefined);
    const res = await fetch(url, {
      ...options,
      headers: { ...headers, ...(options.headers || {}) },
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
    if (!res.ok) {
      const detail = data?.detail;
      const err = new Error(
        typeof detail === 'string'
          ? detail
          : detail?.message || `HTTP ${res.status}`
      );
      err.status = res.status;
      err.detail = detail;
      throw err;
    }
    return data;
  }

  async verifyAuth() {
    return this._request('/api/auth/me', { method: 'GET' });
  }

  async getStatus() {
    const res = await fetch(`${this.baseUrl}/api/status`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async getLogHistory() {
    const res = await fetch(`${this.baseUrl}/api/logs/history`);
    if (!res.ok) return { logs: [] };
    return res.json();
  }

  createLogEventSource() {
    return new EventSource(`${this.baseUrl}/api/logs`);
  }

  async getProjectSyncStatus(projectId) {
    const res = await fetch(`${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/sync-status`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async upsertClub(clubObj) {
    return this._request('/api/clubs', {
      method: 'POST',
      body: JSON.stringify(clubObj),
    });
  }

  async triggerGrantCenterSync({ dryRun, rotaryEmail, rotaryPassword, clubId }) {
    return this._request(`/api/grantcenter/sync?dry_run=${dryRun ? 'true' : 'false'}`, {
      method: 'POST',
      body: JSON.stringify({
        dry_run: Boolean(dryRun),
        rotary_email: rotaryEmail || null,
        rotary_password: rotaryPassword || null,
        club_id: clubId || 'lake-atitlan',
      }),
    });
  }

  async triggerSpcExport({ dryRun, rotaryEmail, rotaryPassword, clubId }) {
    return this._request(`/api/spc/export?dry_run=${dryRun ? 'true' : 'false'}`, {
      method: 'POST',
      body: JSON.stringify({
        dry_run: Boolean(dryRun),
        rotary_email: rotaryEmail || null,
        rotary_password: rotaryPassword || null,
        club_id: clubId || 'lake-atitlan',
      }),
    });
  }

  async triggerProjectSpcExport(projectId, { dryRun, rotaryEmail, rotaryPassword, clubId }) {
    return this._request(
      `/api/projects/${encodeURIComponent(projectId)}/export-spc?dry_run=${dryRun ? 'true' : 'false'}`,
      {
        method: 'POST',
        body: JSON.stringify({
          dry_run: Boolean(dryRun),
          rotary_email: rotaryEmail || null,
          rotary_password: rotaryPassword || null,
          club_id: clubId || 'lake-atitlan',
        }),
      }
    );
  }

  async triggerProjectRiFetch(projectId, { rotaryEmail, rotaryPassword, clubId }) {
    return this._request(`/api/projects/${encodeURIComponent(projectId)}/fetch-ri-files`, {
      method: 'POST',
      body: JSON.stringify({
        rotary_email: rotaryEmail || null,
        rotary_password: rotaryPassword || null,
        club_id: clubId || 'lake-atitlan',
      }),
    });
  }

  async synthesizeProject(projectId, payload) {
    return this._request(`/api/projects/${encodeURIComponent(projectId)}/synthesize`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async saveGeminiKey(apiKey) {
    return this._request('/api/config/gemini-key', {
      method: 'POST',
      body: JSON.stringify({ api_key: apiKey }),
    });
  }

  async submitMfaCode(code) {
    return this._request('/api/rotary/mfa-code', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  }

  async cancelActiveTask() {
    return this._request('/api/cancel', { method: 'POST' });
  }
}

// ============================================================
// js/api/supabaseRepo.js — Canonical Supabase Auth, Postgres & Storage client
// ============================================================

import { SUPABASE_ANON_KEY, SUPABASE_URL } from '../config.js';

export class SupabaseRepo {
  constructor() {
    this.client = null;
    try {
      if (window.supabase && typeof window.supabase.createClient === 'function') {
        this.client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      }
    } catch (err) {
      console.warn('Supabase SDK initialization error:', err);
    }
  }

  get isConnected() {
    return Boolean(this.client);
  }

  // --- Authentication ---

  async getSession() {
    if (!this.client) return null;
    const { data, error } = await this.client.auth.getSession();
    if (error) {
      console.warn('Supabase getSession warning:', error.message);
      return null;
    }
    return data?.session || null;
  }

  async getAccessToken() {
    const session = await this.getSession();
    return session?.access_token || null;
  }

  onAuthStateChange(callback) {
    if (!this.client) return null;
    return this.client.auth.onAuthStateChange((_event, session) => callback(session));
  }

  async signInWithPassword(email, password) {
    if (!this.client) throw new Error('Supabase client is not initialized.');
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data.session;
  }

  async signOut() {
    if (!this.client) return;
    await this.client.auth.signOut();
  }

  // --- Projects ---

  async loadProjects() {
    if (!this.client) {
      throw new Error('Supabase client is unavailable. Check network connectivity.');
    }
    const { data, error } = await this.client
      .from('projects')
      .select('*, project_links(*), project_assets(*)')
      .order('id');
    if (error) throw error;
    return data || [];
  }

  async loadProjectById(projectId) {
    if (!this.client) return null;
    const { data, error } = await this.client
      .from('projects')
      .select('*, project_links(*), project_assets(*)')
      .eq('id', projectId)
      .single();
    if (error) return null;
    return data;
  }

  async saveProject(oldId, fullPayload) {
    if (!this.client) throw new Error('Supabase client is not connected.');
    const newId = fullPayload.id;
    let warning = null;

    const runWrite = async (payload) => {
      if (oldId && newId !== oldId) {
        const ins = await this.client.from('projects').insert(payload);
        if (ins.error) throw ins.error;
        await this.client.from('projects').delete().eq('id', oldId);
      } else if (oldId) {
        const up = await this.client.from('projects').upsert(payload);
        if (up.error) throw up.error;
      } else {
        const ins = await this.client.from('projects').insert(payload);
        if (ins.error) throw ins.error;
      }
    };

    try {
      await runWrite(fullPayload);
    } catch (err) {
      const msg = String(err?.message || err?.details || err?.hint || '').toLowerCase();
      if (msg.includes('column') || msg.includes('schema cache') || msg.includes('does not exist')) {
        warning =
          'Core project fields saved, but extended columns could not be saved because the SQL schema migration has not been run yet.';
        const corePayload = {
          id: fullPayload.id,
          title: fullPayload.title,
          project_type: fullPayload.project_type,
          status: fullPayload.status,
          category: fullPayload.category,
          budget: fullPayload.budget,
          start_year: fullPayload.start_year,
          shepherd: fullPayload.shepherd,
          partner: fullPayload.partner,
          narrative: fullPayload.narrative,
          position_lat: fullPayload.position_lat,
          position_lng: fullPayload.position_lng,
        };
        await runWrite(corePayload);
      } else {
        throw err;
      }
    }
    return { warning };
  }

  // --- Links & Assets ---

  async fetchProjectLinks(projectId) {
    if (!this.client) return [];
    const { data, error } = await this.client
      .from('project_links')
      .select('*')
      .eq('project_id', projectId)
      .order('display_order', { ascending: true });
    return error ? [] : data || [];
  }

  async replaceProjectLinks(projectId, links) {
    if (!this.client) return;
    await this.client.from('project_links').delete().eq('project_id', projectId);
    if (links.length > 0) {
      const payload = links.map((l, idx) => ({
        project_id: projectId,
        label: l.label,
        url: l.url,
        display_order: idx,
      }));
      const { error } = await this.client.from('project_links').insert(payload);
      if (error) throw error;
    }
  }

  async fetchProjectAssets(projectId) {
    if (!this.client) return [];
    const { data, error } = await this.client
      .from('project_assets')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true });
    return error ? [] : data || [];
  }

  async uploadProjectAsset(projectId, file, fileType) {
    if (!this.client) throw new Error('Supabase client not initialized.');
    const filename = file.name;
    const storagePath = `${projectId}/${filename}`;
    const upRes = await this.client.storage
      .from('project-media')
      .upload(storagePath, file, { upsert: true, contentType: file.type || 'application/octet-stream' });
    if (upRes.error) throw upRes.error;

    const pubData = this.client.storage.from('project-media').getPublicUrl(storagePath);
    const publicUrl = pubData?.data?.publicUrl || '';

    await this.client.from('project_assets').delete().match({ project_id: projectId, filename });
    const insRes = await this.client
      .from('project_assets')
      .insert({
        project_id: projectId,
        filename,
        file_type: fileType,
        mime_type: file.type || 'application/octet-stream',
        storage_path: storagePath,
        public_url: publicUrl,
      })
      .select();

    if (insRes.error) throw insRes.error;
    return insRes.data?.[0] || { filename, public_url: publicUrl, file_type: fileType };
  }

  async deleteProjectAsset(projectId, filename) {
    if (!this.client) throw new Error('Supabase client not initialized.');
    const storagePath = `${projectId}/${filename}`;
    const rem = await this.client.storage.from('project-media').remove([storagePath]);
    if (rem.error) console.warn('Storage remove warning:', rem.error);
    const del = await this.client.from('project_assets').delete().match({ project_id: projectId, filename });
    if (del.error) throw del.error;
  }

  async setCoverPhoto(projectId, filename) {
    if (!this.client) return;
    await this.client.from('project_assets').update({ display_order: 1 }).eq('project_id', projectId);
    await this.client.from('project_assets').update({ display_order: 0 }).match({ project_id: projectId, filename });
  }

  async saveAssetCaption(projectId, filename, caption) {
    if (!this.client) return;
    await this.client
      .from('project_assets')
      .update({ caption: (caption || '').trim() })
      .match({ project_id: projectId, filename });
  }

  async findApplicationPdfAsset(projectId) {
    if (!this.client) return null;
    const { data, error } = await this.client
      .from('project_assets')
      .select('*')
      .eq('project_id', projectId)
      .ilike('filename', '%application%.pdf');
    if (error || !data || data.length === 0) return null;
    return data[0];
  }

  // --- Clubs Registry ---

  async loadClubs() {
    if (this.client) {
      try {
        const res = await this.client.from('clubs').select('*').order('name');
        if (!res.error && res.data && res.data.length > 0) {
          return res.data;
        }
      } catch (e) {
        console.debug('public.clubs lookup fallback:', e);
      }
    }
    try {
      const storageUrl = `${SUPABASE_URL}/storage/v1/object/public/project-media/system/clubs_registry.json?t=${Date.now()}`;
      const sRes = await fetch(storageUrl);
      if (sRes.ok) {
        const sData = await sRes.json();
        if (Array.isArray(sData) && sData.length > 0) return sData;
      }
    } catch (e) {
      console.debug('clubs_registry.json lookup fallback:', e);
    }
    return null;
  }

  async saveClubsRegistry(newClubObj, allClubs) {
    if (!this.client) return;
    try {
      await this.client.from('clubs').upsert(newClubObj);
    } catch (e) {
      console.debug('public.clubs upsert skipped:', e);
    }
    try {
      const blob = new Blob([JSON.stringify(allClubs, null, 2)], { type: 'application/json' });
      await this.client.storage.from('project-media').upload('system/clubs_registry.json', blob, {
        upsert: true,
        contentType: 'application/json',
      });
    } catch (e) {
      console.warn('clubs_registry.json upload warning:', e);
    }
  }
}

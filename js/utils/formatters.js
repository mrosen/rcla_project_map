// ============================================================
// js/utils/formatters.js — Pure formatting, parsing, sorting & sanitization helpers
// ============================================================

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

export function normalizeClubCompareText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function getProjectType(p) {
  if (!p) return 'Club Direct / Donation';
  if (p.project_type && String(p.project_type).trim()) return p.project_type;
  const id = String(p.id || p.grant_id || '').toUpperCase();
  if (id.startsWith('GG')) return 'Global Grant';
  if (id.startsWith('DG')) return 'District Grant';
  if (id.startsWith('C2C') || id.startsWith('CLUB-TO-CLUB')) return 'Club-to-Club Grant';
  return 'Club Direct / Donation';
}

export function getProjectSummaryText(p) {
  if (!p) return '';
  return p.narrative || p.description || p.notes || '';
}

export function getProjectCoords(project) {
  if (!project) return null;
  let latVal = project.position_lat !== undefined ? project.position_lat : project.lat;
  let lngVal = project.position_lng !== undefined ? project.position_lng : project.lng;

  if (typeof latVal === 'string' && latVal.includes(',')) {
    const parts = latVal.split(',');
    latVal = parts[0].trim();
    lngVal = parts[1].trim();
  }
  const lat = Number(latVal);
  const lng = Number(lngVal);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

export function normalizeSpcUrl(url, guid) {
  const cleanGuid = guid && typeof guid === 'string' ? guid.trim() : '';
  if (/^[0-9a-fA-F-]{32,36}$/.test(cleanGuid)) {
    return 'https://spc.rotary.org/project?guid=' + encodeURIComponent(cleanGuid);
  }

  if (url && typeof url === 'string') {
    const u = url.trim();
    if (/^[0-9a-fA-F-]{32,36}$/.test(u)) {
      return 'https://spc.rotary.org/project?guid=' + encodeURIComponent(u);
    }
    if (u.startsWith('http')) {
      if (u.includes('guid=')) return u;
      if (u.includes('/project/detail/')) {
        return u.replace(/\/project\/detail\//g, '/project?guid=');
      }
      const match = u.match(/([0-9a-fA-F-]{32,36})/);
      if (match) {
        return 'https://spc.rotary.org/project?guid=' + encodeURIComponent(match[1]);
      }
      if (cleanGuid) {
        return 'https://spc.rotary.org/project?guid=' + encodeURIComponent(cleanGuid);
      }
      return '';
    }
  }

  if (cleanGuid) {
    if (cleanGuid.startsWith('http')) return normalizeSpcUrl(cleanGuid);
    return 'https://spc.rotary.org/project?guid=' + encodeURIComponent(cleanGuid);
  }
  return '';
}

export function getProjectSpcUrl(project) {
  if (!project) return '';
  const spcData = (project.sync_status && project.sync_status.spc) || {};
  const candidate = spcData.spc_url || spcData.url || project.spc_url;
  const guid = spcData.spc_project_id || spcData.guid || project.spc_id || project.spc_guid;
  const url = normalizeSpcUrl(candidate, guid);
  if (url) return url;

  if (Array.isArray(project.project_links)) {
    const sLink = project.project_links.find(
      (l) => (l.url && l.url.includes('spc.rotary.org')) || (l.label && l.label.toLowerCase().includes('spc'))
    );
    if (sLink && sLink.url) return normalizeSpcUrl(sLink.url);
  }
  return '';
}

export function parseMilestoneDateValue(dateStr) {
  if (!dateStr) return Infinity;
  const s = String(dateStr).trim();
  if (!s) return Infinity;
  const m = s.match(/^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?$/);
  if (m) {
    const y = parseInt(m[1], 10);
    const mo = m[2] ? parseInt(m[2], 10) - 1 : 0;
    const d = m[3] ? parseInt(m[3], 10) : 1;
    return Date.UTC(y, mo, d);
  }
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) return parsed;
  const yMatch = s.match(/\b(19\d{2}|20\d{2})\b/);
  if (yMatch) {
    return Date.UTC(parseInt(yMatch[1], 10), 0, 1);
  }
  return Infinity;
}

export function sortMilestonesByDate(milestones) {
  if (!Array.isArray(milestones)) return [];
  return milestones
    .map((item, idx) => ({ item, idx, ts: parseMilestoneDateValue(item && item.date) }))
    .sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx))
    .map((w) => w.item);
}

export function projectMatchesClub(p, clubId, clubMeta) {
  if (!p) return false;
  if (!clubId || clubId === 'all') return true;

  const targetId = String(clubId).toLowerCase().trim();
  const pClubId = String(p.club_id || (p.details && p.details.club_id) || '').toLowerCase().trim();
  if (pClubId && pClubId === targetId) return true;
  if (!pClubId && targetId === 'lake-atitlan') return true;

  if (!clubMeta) return false;
  const shortNorm = normalizeClubCompareText(
    clubMeta.short_name || String(clubMeta.name || '').replace(/^Rotary Club of\s+/i, '')
  );
  const fullNorm = normalizeClubCompareText(clubMeta.name);
  if (!shortNorm) return false;

  const d = p.details || {};
  let candidates = [d.host_club, d.international_club, p.international_club_name, p.partner];
  if (Array.isArray(d.partner_clubs)) {
    candidates = candidates.concat(d.partner_clubs);
  } else if (typeof d.partner_clubs === 'string' && d.partner_clubs) {
    candidates = candidates.concat(d.partner_clubs.split(/[,;\n]+/));
  }

  return candidates.some((cand) => {
    const cNorm = normalizeClubCompareText(cand);
    return Boolean(cNorm && (cNorm.includes(shortNorm) || (fullNorm && cNorm.includes(fullNorm))));
  });
}

export function sortProjects(list, column, direction) {
  if (!column) return list;
  const factor = direction === 'desc' ? -1 : 1;
  return list.slice().sort((a, b) => {
    switch (column) {
      case 'id':
        return String(a.id || a.grant_id || '')
          .toLowerCase()
          .localeCompare(String(b.id || b.grant_id || '').toLowerCase(), undefined, { numeric: true }) * factor;
      case 'title':
        return String(a.title || '').toLowerCase().localeCompare(String(b.title || '').toLowerCase()) * factor;
      case 'project_type':
        return getProjectType(a).toLowerCase().localeCompare(getProjectType(b).toLowerCase()) * factor;
      case 'category':
        return String(a.category || '').toLowerCase().localeCompare(String(b.category || '').toLowerCase()) * factor;
      case 'start_year':
        return ((Number(a.start_year) || 0) - (Number(b.start_year) || 0)) * factor;
      case 'status':
        return String(a.status || '').toLowerCase().localeCompare(String(b.status || '').toLowerCase()) * factor;
      case 'sync_status': {
        const rank = (p) => {
          if ((p.sync_status && p.sync_status.spc && p.sync_status.spc.exported) || getProjectSpcUrl(p)) return 2;
          const gc = (p.sync_status && p.sync_status.grant_center) || {};
          const assets = Array.isArray(p.project_assets) ? p.project_assets : [];
          const hasAssets = assets.some((x) => /(?:application|report).*\.pdf$/i.test(x.filename || ''));
          return gc.has_application_pdf || (gc.report_count || 0) > 0 || hasAssets ? 1 : 0;
        };
        const diff = rank(a) - rank(b);
        return diff !== 0
          ? diff * factor
          : String(a.title || '').toLowerCase().localeCompare(String(b.title || '').toLowerCase());
      }
      case 'amount':
        return ((Number(a.amount) || Number(a.budget) || 0) - (Number(b.amount) || Number(b.budget) || 0)) * factor;
      default:
        return 0;
    }
  });
}

export function sanitizeMarkdown(rawText, markedLib = null, domPurifyLib = null) {
  const raw = String(rawText || '').trim();
  if (!raw) {
    return '<span style="color:#94a3b8;font-style:italic;">No narrative available yet.</span>';
  }
  const parser = markedLib || (typeof window !== 'undefined' ? window.marked : null);
  const purifier = domPurifyLib || (typeof window !== 'undefined' ? window.DOMPurify : null);

  if (parser && typeof parser.parse === 'function') {
    const html = parser.parse(raw);
    if (purifier && typeof purifier.sanitize === 'function') {
      return purifier.sanitize(html);
    }
    return escapeHtml(raw).replace(/\n/g, '<br>');
  }
  return escapeHtml(raw).replace(/\n/g, '<br>');
}

export function markerColor(status) {
  switch (String(status || '').toLowerCase()) {
    case 'closed':
      return 'orange';
    case 'approved':
      return 'green';
    case 'proposed':
      return 'blue';
    default:
      return 'red';
  }
}

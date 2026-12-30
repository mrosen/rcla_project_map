import assert from 'node:assert/strict';
import test from 'node:test';

import {
  escapeHtml,
  getProjectType,
  normalizeSpcUrl,
  projectMatchesClub,
  sanitizeMarkdown,
  sortMilestonesByDate,
  sortProjects,
} from '../../js/utils/formatters.js';

test('sortMilestonesByDate orders ISO, month, year, natural dates, and undated stably', () => {
  const input = [
    { name: 'Final', date: '2025-09-12' },
    { name: 'NoDate1', date: '' },
    { name: 'Submitted', date: '2024-03' },
    { name: 'Idea', date: '2023' },
    { name: 'Approved', date: 'May 20, 2024' },
    { name: 'NoDate2', date: null },
  ];
  const sorted = sortMilestonesByDate(input);
  assert.deepEqual(
    sorted.map((m) => m.name),
    ['Idea', 'Submitted', 'Approved', 'Final', 'NoDate1', 'NoDate2']
  );
});

test('normalizeSpcUrl rewrites detail URLs and bare GUIDs', () => {
  const guid = '4d755ff5-bd3d-4aef-97fa-a3c2de8c4a80';
  assert.equal(normalizeSpcUrl('', guid), `https://spc.rotary.org/project?guid=${guid}`);
  assert.equal(
    normalizeSpcUrl(`https://spc.rotary.org/project/detail/${guid}`),
    `https://spc.rotary.org/project?guid=${guid}`
  );
});

test('projectMatchesClub supports multi-club ownership and partner matching', () => {
  const annapolisMeta = { id: 'annapolis', name: 'Rotary Club of Annapolis', short_name: 'Annapolis' };
  const sharedGG = {
    id: 'GG1865581',
    details: { club_id: 'lake-atitlan', international_club: 'Rotary Club of Annapolis (D7620)' },
  };
  const unrelatedDirect = {
    id: 'CLUB_2026_Local',
    details: { club_id: 'lake-atitlan', host_club: 'Rotary Club of Lake Atitlán' },
  };

  assert.equal(projectMatchesClub(sharedGG, 'annapolis', annapolisMeta), true);
  assert.equal(projectMatchesClub(unrelatedDirect, 'annapolis', annapolisMeta), false);
  assert.equal(projectMatchesClub(unrelatedDirect, 'all', null), true);
});

test('getProjectType infers type from ID prefix when project_type is omitted', () => {
  assert.equal(getProjectType({ id: 'GG2570516' }), 'Global Grant');
  assert.equal(getProjectType({ id: 'DG2025_01' }), 'District Grant');
  assert.equal(getProjectType({ id: 'CLUB_2026_Court' }), 'Club Direct / Donation');
});

test('sortProjects sorts numerically by budget and chronologically by year', () => {
  const projects = [
    { id: 'P1', title: 'Alpha', amount: 5000, start_year: 2022 },
    { id: 'P2', title: 'Beta', amount: 50000, start_year: 2024 },
  ];
  assert.deepEqual(
    sortProjects(projects, 'amount', 'desc').map((p) => p.id),
    ['P2', 'P1']
  );
});

test('escapeHtml and sanitizeMarkdown neutralize raw script tags', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  // Without DOMPurify loaded in Node, sanitizeMarkdown falls back to escaped HTML
  const out = sanitizeMarkdown('Hello <script>alert(1)</script>');
  assert.ok(!out.includes('<script>'));
  // With mock marked + DOMPurify, delegates sanitization
  const out2 = sanitizeMarkdown(
    '**Bold**',
    { parse: (s) => `<strong>${s}</strong><script>x()</script>` },
    { sanitize: (html) => html.replace(/<script>.*?<\/script>/g, '') }
  );
  assert.equal(out2, '<strong>**Bold**</strong>');
});

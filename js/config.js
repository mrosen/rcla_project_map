// ============================================================
// js/config.js — Frontend configuration & default club registry
// ============================================================

export const CLOUD_RUN_BACKEND_URL = 'https://rcla-orchestrator-648257320724.us-central1.run.app';

export const SUPABASE_URL = 'https://rqhmsincnmxrgtipvkif.supabase.co';
export const SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
  'eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJxaG1zaW5jbm14cmd0aXB2a2lmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk1MTgwMzUsImV4cCI6MjEwNTA5NDAzNX0.' +
  'XJY9Q6akA4KF0Ei5Ri8blJ1yxfNM75l-oNK9nR1H40o';

export function getEffectiveBackendUrl() {
  if (typeof window === 'undefined') return CLOUD_RUN_BACKEND_URL;
  if (window.location.port === '8000') return '';
  if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
    return 'http://127.0.0.1:8000';
  }
  return window.RCLA_BACKEND_URL || localStorage.getItem('rcla_backend_url') || CLOUD_RUN_BACKEND_URL;
}

export const DEFAULT_CLUBS = [
  {
    id: 'lake-atitlan',
    name: 'Rotary Club of Lake Atitlán',
    short_name: 'Lake Atitlán',
    rotary_club_id: '84633',
    spc_club_key: '7de94f72-4330-4015-9ba9-5fac50225049',
    district: '4250',
    country: 'Guatemala',
    default_city: 'Panajachel',
    default_state: 'Sololá Department',
    default_lat: 14.703454,
    default_lng: -91.191623,
    default_zoom: 10,
    language_iso: 'Spanish',
    description:
      'The Rotary Club of Lake Atitlán funds community development projects across Guatemala through Global Grants, District Grants, Club-to-Club collaborations, and direct club donations.',
  },
  {
    id: 'annapolis',
    name: 'Rotary Club of Annapolis',
    short_name: 'Annapolis',
    rotary_club_id: '5853',
    spc_club_key: '6ef2a008-17d8-424b-b280-c59dfdaedce3',
    district: '7620',
    country: 'United States',
    default_city: 'Annapolis',
    default_state: 'Maryland',
    default_lat: 38.9784,
    default_lng: -76.4922,
    default_zoom: 6,
    language_iso: 'English',
    description:
      'The Rotary Club of Annapolis (District 7620) supports local community service initiatives in Maryland and international humanitarian Global Grants worldwide.',
  },
  {
    id: 'northfield',
    name: 'Rotary Club of Northfield',
    short_name: 'Northfield',
    rotary_club_id: '2157',
    spc_club_key: 'bc4485ed-daef-494e-b006-97c0b22a4ee7',
    district: '5960',
    country: 'United States',
    default_city: 'Northfield',
    default_state: 'Minnesota',
    default_lat: 44.4583,
    default_lng: -93.1616,
    default_zoom: 6,
    language_iso: 'English',
    description:
      'The Rotary Club of Northfield (District 5960) partners on international Global Grants and local community development projects.',
  },
  {
    id: 'fort-collins',
    name: 'Rotary Club of Fort Collins',
    short_name: 'Fort Collins',
    rotary_club_id: '1100',
    spc_club_key: 'cb49c6f4-80fe-4221-bd35-c265bba54167',
    district: '5440',
    country: 'United States',
    default_city: 'Fort Collins',
    default_state: 'Colorado',
    default_lat: 40.5853,
    default_lng: -105.0844,
    default_zoom: 6,
    language_iso: 'English',
    description:
      'The Rotary Club of Fort Collins (District 5440) supports local and international service projects and Global Grants.',
  },
  {
    id: 'bainbridge-island',
    name: 'Rotary Club of Bainbridge Island',
    short_name: 'Bainbridge Island',
    rotary_club_id: '',
    spc_club_key: '',
    district: '5020',
    country: 'United States',
    default_city: 'Bainbridge Island',
    default_state: 'Washington',
    default_lat: 47.6262,
    default_lng: -122.5212,
    default_zoom: 6,
    language_iso: 'English',
    description:
      'The Rotary Club of Bainbridge Island (District 5020) partners on local community initiatives and international Global Grants.',
  },
];

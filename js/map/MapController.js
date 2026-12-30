// ============================================================
// js/map/MapController.js — Google Maps controller, markers, Places search & location picker
// ============================================================

import { getProjectCoords, markerColor } from '../utils/formatters.js';

export class MapController {
  constructor(store, onSelectProject) {
    this.store = store;
    this.onSelectProject = onSelectProject;
    this.map = null;
    this.markers = [];
    this.searchMarker = null;
    this.editMarker = null;
    this.mapClickListener = null;
    this.activeHoverMarker = null;
    this.hoverPulseTimeout = null;
  }

  buildMap() {
    const mapElement = document.getElementById('map');
    if (!mapElement || !window.google || !window.google.maps) return;

    this.map = new window.google.maps.Map(mapElement, {
      zoom: 10,
      center: { lat: 14.703454, lng: -91.191623 },
      mapTypeId: 'roadmap',
      mapTypeControl: true,
      mapTypeControlOptions: {
        style: window.google.maps.MapTypeControlStyle.HORIZONTAL_BAR,
        position: window.google.maps.ControlPosition.TOP_LEFT,
        mapTypeIds: ['roadmap', 'satellite', 'hybrid', 'terrain'],
      },
      fullscreenControl: true,
    });
    this.rebuildMarkers();
    this._initPlacesSearch();
  }

  _initPlacesSearch() {
    const input = document.getElementById('map-search-input');
    if (!input || !window.google?.maps?.places || !this.map) return;
    try {
      const autocomplete = new window.google.maps.places.Autocomplete(input);
      autocomplete.bindTo('bounds', this.map);
      autocomplete.addListener('place_changed', () => {
        const place = autocomplete.getPlace();
        if (!place?.geometry?.location) return;
        if (this.searchMarker) this.searchMarker.setMap(null);
        this.searchMarker = new window.google.maps.Marker({
          map: this.map,
          position: place.geometry.location,
          title: place.name || 'Searched location',
          icon: 'https://maps.google.com/mapfiles/ms/icons/blue-dot.png',
        });
        if (place.geometry.viewport) {
          this.map.fitBounds(place.geometry.viewport);
        } else {
          this.map.setCenter(place.geometry.location);
          this.map.setZoom(15);
        }
      });
    } catch (e) {
      console.warn('Could not initialize Google Places Autocomplete:', e);
    }
  }

  rebuildMarkers() {
    if (!this.map || !window.google?.maps) return;
    this.markers.forEach((m) => m && m.setMap(null));
    this.markers = this.store.projects.map((project, idx) => {
      const coords = getProjectCoords(project);
      if (!coords) return null;
      const marker = new window.google.maps.Marker({
        position: coords,
        map: this.map,
        title: project.title,
        icon: `https://maps.google.com/mapfiles/ms/icons/${markerColor(project.status)}-dot.png`,
      });
      marker.addListener('click', () => this.onSelectProject(idx));
      return marker;
    });
  }

  syncVisibleMarkers(filteredProjects) {
    if (!this.markers.length) return;
    const filteredSet = new Set(filteredProjects);
    this.store.projects.forEach((p, idx) => {
      const marker = this.markers[idx];
      if (marker) marker.setVisible(filteredSet.has(p));
    });
  }

  resetMarkers() {
    this.markers.forEach((m, i) => {
      const project = this.store.projects[i];
      if (!m || !project) return;
      m.setIcon(`https://maps.google.com/mapfiles/ms/icons/${markerColor(project.status)}-dot.png`);
      m.setZIndex(1);
    });
  }

  highlightMarker(idx) {
    this.resetMarkers();
    const active = this.markers[idx];
    if (active && this.map) {
      active.setIcon('https://maps.google.com/mapfiles/ms/icons/red-dot.png');
      active.setZIndex(999);
      const pos = active.getPosition();
      if (pos) {
        const bounds = this.map.getBounds();
        if (!bounds || !bounds.contains(pos)) {
          this.map.panTo(pos);
        }
      }
    }
  }

  hoverMarkerStart(idx) {
    const m = this.markers[idx];
    if (!m || !window.google?.maps) return;
    if (this.activeHoverMarker === m && this.hoverPulseTimeout) return;
    this.hoverMarkerStop();

    this.activeHoverMarker = m;
    m.setZIndex(1000);
    m.setAnimation(window.google.maps.Animation.BOUNCE);

    this.hoverPulseTimeout = setTimeout(() => {
      if (this.activeHoverMarker === m) {
        m.setAnimation(null);
        m.setZIndex(idx === this.store.currentIndex && this.store.currentView === 'detail' ? 999 : 1);
        this.activeHoverMarker = null;
        this.hoverPulseTimeout = null;
      }
    }, 800);
  }

  hoverMarkerStop() {
    if (this.hoverPulseTimeout) {
      clearTimeout(this.hoverPulseTimeout);
      this.hoverPulseTimeout = null;
    }
    if (this.activeHoverMarker) {
      this.activeHoverMarker.setAnimation(null);
      const oldIdx = this.markers.indexOf(this.activeHoverMarker);
      this.activeHoverMarker.setZIndex(
        oldIdx === this.store.currentIndex && this.store.currentView === 'detail' ? 999 : 1
      );
      this.activeHoverMarker = null;
    }
  }

  fitToClubProjects() {
    if (!this.map || !window.google?.maps) return;
    const filtered = this.store.getFilteredProjects();
    const pts = filtered.map(getProjectCoords).filter(Boolean);

    if (pts.length > 1) {
      const bounds = new window.google.maps.LatLngBounds();
      pts.forEach((pt) => bounds.extend(pt));
      this.map.fitBounds(bounds);
    } else if (pts.length === 1) {
      this.map.setCenter(pts[0]);
      this.map.setZoom(12);
    } else if (this.store.currentClubId !== 'all') {
      const meta = this.store.getCurrentClubMeta();
      if (meta && Number.isFinite(Number(meta.default_lat)) && Number.isFinite(Number(meta.default_lng))) {
        this.map.setCenter({ lat: Number(meta.default_lat), lng: Number(meta.default_lng) });
        this.map.setZoom(Number(meta.default_zoom) || 10);
      }
    }
  }

  setupLocationPicker(initialCoords, onCoordsChanged) {
    if (!this.map || !window.google?.maps) return;
    if (this.editMarker) this.editMarker.setMap(null);

    this.editMarker = new window.google.maps.Marker({
      position: initialCoords,
      map: this.map,
      draggable: true,
      animation: window.google.maps.Animation.DROP,
      zIndex: 1000000,
    });

    this.editMarker.addListener('drag', (e) => {
      onCoordsChanged(e.latLng.lat(), e.latLng.lng());
    });

    if (this.mapClickListener) {
      window.google.maps.event.removeListener(this.mapClickListener);
    }
    this.mapClickListener = this.map.addListener('click', (e) => {
      if (this.editMarker) this.editMarker.setPosition(e.latLng);
      onCoordsChanged(e.latLng.lat(), e.latLng.lng());
    });

    this.map.panTo(initialCoords);
  }

  setEditMarkerPosition(lat, lng) {
    if (this.editMarker && window.google?.maps) {
      this.editMarker.setPosition({ lat, lng });
      if (this.map) this.map.panTo({ lat, lng });
    }
  }

  cleanupEditMarkers() {
    if (this.editMarker) {
      this.editMarker.setMap(null);
      this.editMarker = null;
    }
    if (this.searchMarker) {
      this.searchMarker.setMap(null);
      this.searchMarker = null;
    }
    if (this.mapClickListener && window.google?.maps) {
      window.google.maps.event.removeListener(this.mapClickListener);
      this.mapClickListener = null;
    }
  }

  geocodeAddress(address) {
    return new Promise((resolve, reject) => {
      if (!window.google?.maps?.Geocoder) {
        reject(new Error('Google Maps Geocoder is not available yet.'));
        return;
      }
      const geocoder = new window.google.maps.Geocoder();
      geocoder.geocode({ address }, (results, status) => {
        if (status === 'OK' && results?.[0]?.geometry?.location) {
          const loc = results[0].geometry.location;
          resolve({ lat: loc.lat(), lng: loc.lng() });
        } else {
          reject(new Error(`Could not geocode "${address}": ${status}`));
        }
      });
    });
  }
}

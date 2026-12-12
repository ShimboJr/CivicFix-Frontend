/**
 * MapControls.jsx
 *
 * Shared, lightweight Leaflet map primitives reused across LiveTrackingMap,
 * LocationPicker, and CommunityMap:
 *   - MAP_TILE_LAYERS   — Street (OSM) & Satellite (Esri World Imagery) presets
 *   - MapLayerToggle    — sleek floating pill to switch Street ↔ Satellite
 *   - MapResizer        — calls map.invalidateSize() on mount & container resize
 *                         so Leaflet tiles never render half-clipped on mobile
 */

import { useEffect } from 'react';
import { TileLayer, useMap } from 'react-leaflet';

const MAP_TILE_LAYERS = {
  street: {
    label:       'Street',
    icon:        'bi-map',
    url:         'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom:     19,
  },
  satellite: {
    label:       'Satellite',
    icon:        'bi-globe-americas',
    url:         'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
    maxZoom:     19,
  },
};

/**
 * Renders the currently selected TileLayer cleanly (remounting via key when
 * switching layers so stale tiles are never blended).
 */
export function BaseTileLayer({ layer = 'street' }) {
  const cfg = MAP_TILE_LAYERS[layer] ?? MAP_TILE_LAYERS.street;
  return (
    <TileLayer
      key={layer}
      url={cfg.url}
      attribution={cfg.attribution}
      maxZoom={cfg.maxZoom}
    />
  );
}

/**
 * Keeps Leaflet's internal viewport dimensions synced when the container
 * mounts inside responsive tabs/cards or resizes on orientation change.
 */
export function MapResizer() {
  const map = useMap();

  useEffect(() => {
    if (!map) return;
    const container = map.getContainer();
    // Initial tick after CSS layout settles
    const id = setTimeout(() => map.invalidateSize({ animate: false }), 120);

    if (typeof ResizeObserver === 'undefined' || !container) {
      return () => clearTimeout(id);
    }

    const observer = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    observer.observe(container);

    return () => {
      clearTimeout(id);
      observer.disconnect();
    };
  }, [map]);

  return null;
}

/**
 * Floating segmented pill rendered in the top-right corner of any map wrapper
 * (outside <MapContainer>, inside its position:relative container) so admins
 * and residents can switch between Street and Satellite views with one tap.
 */
export function MapLayerToggle({ layer, onChange, style }) {
  return (
    <div
      role="group"
      aria-label="Map layer"
      style={{
        position:     'absolute',
        top:          10,
        right:        10,
        zIndex:       450,
        display:      'inline-flex',
        background:   'rgba(255,255,255,0.95)',
        backdropFilter: 'blur(6px)',
        borderRadius: 8,
        padding:      2,
        boxShadow:    '0 2px 8px rgba(0,0,0,0.16)',
        border:       '1px solid rgba(15,23,42,0.12)',
        ...style,
      }}
    >
      {Object.entries(MAP_TILE_LAYERS).map(([key, cfg]) => {
        const active = layer === key;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            aria-pressed={active}
            style={{
              border:       'none',
              background:   active ? 'var(--cf-primary)' : 'transparent',
              color:        active ? '#fff' : '#334155',
              fontSize:     '0.72rem',
              fontWeight:   active ? 700 : 500,
              padding:      '0.28rem 0.55rem',
              borderRadius: 6,
              cursor:       'pointer',
              display:      'inline-flex',
              alignItems:   'center',
              gap:          '0.28rem',
              transition:   'background 140ms, color 140ms',
              lineHeight:   1.2,
            }}
          >
            <i className={`bi ${cfg.icon}`} style={{ fontSize: '0.74rem' }} />
            {cfg.label}
          </button>
        );
      })}
    </div>
  );
}

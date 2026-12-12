/**
 * LiveTrackingMap.jsx
 *
 * Admin-only component that renders a Leaflet map for a LiveLocationSession.
 *
 * ── GPS Drift & Stationary Handling ───────────────────────────────────────────
 *   Raw GPS pings jitter within ±8–35 m even when a person has not moved.
 *   We run every session's trail through `processLocationTrail()` (utils/gpsUtils):
 *     • Stationary session  → renders a single crisp beacon/pin + accuracy circle
 *       and a "Stationary" badge — NEVER draws a distorted zig-zag stub line.
 *     • Moving session      → renders a smooth dual-layer route line (white halo
 *       casing + civic-blue path), start & end markers, and total distance moved.
 *
 * ── Interactive Ergonomics ────────────────────────────────────────────────────
 *   • Street ↔ Satellite layer toggle (crucial where street labels are sparse)
 *   • Smart Auto-Follow: pans smoothly on new pings, pauses immediately if the
 *     admin drags the map to inspect surroundings, and offers a one-tap Re-center
 *   • Responsive `MapResizer` so tiles never clip on orientation/drawer changes
 *   • Custom pulsing live beacon marker (active) and clean Start/End markers (ended)
 *
 * Props:
 *   sessionId        {string}  — LiveLocationSession._id to track
 *   onEnded          {fn?}     — optional callback fired when status turns non-active
 *   onLocationUpdate {fn?}     — optional callback fired after every successful fetch
 */

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  MapContainer,
  Marker,
  Circle,
  Polyline,
  CircleMarker,
  Tooltip,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import api from '../services/api';
import {
  processLocationTrail,
  formatDistance,
  getAccuracyQuality,
  isSameCoord,
} from '../utils/gpsUtils';
import { BaseTileLayer, MapLayerToggle, MapResizer } from './MapControls';

// ── Constants ─────────────────────────────────────────────────────────────────
const POLL_INTERVAL_MS   = 10_000;   // 10-second polling cadence (active only)
const STALE_THRESHOLD_MS = 60_000;   // warn if lastPingAt > 60 s ago
const DEFAULT_CENTER     = [6.5244, 3.3792]; // Lagos — same as LocationPicker
const DEFAULT_ZOOM       = 16;

// Accuracy-circle appearance (live red, history slate-teal)
const LIVE_ACCURACY_CIRCLE_OPTIONS = {
  color:       '#dc2626',
  fillColor:   '#ef4444',
  fillOpacity: 0.10,
  weight:      1.5,
};

const HISTORY_ACCURACY_CIRCLE_OPTIONS = {
  color:       '#0B4F6C',
  fillColor:   '#0B4F6C',
  fillOpacity: 0.08,
  weight:      1.5,
  dashArray:   '4 4',
};

// Dual-layer polyline styling — white casing underneath keeps the path legible
// on both OpenStreetMap Street tiles and Esri Satellite imagery.
const TRAIL_CASING_OPTIONS = {
  color:   '#ffffff',
  weight:  6.5,
  opacity: 0.85,
  lineCap: 'round',
  lineJoin:'round',
};

const TRAIL_ACTIVE_OPTIONS = {
  color:     '#2563eb',
  weight:    3.5,
  opacity:   0.92,
  lineCap:   'round',
  lineJoin:  'round',
};

const TRAIL_HISTORY_OPTIONS = {
  color:     '#0B4F6C',
  weight:    3.5,
  opacity:   0.92,
  lineCap:   'round',
  lineJoin:  'round',
};

// Hoverable point style (history — only shown for distinct movement waypoints)
const HISTORY_POINT_OPTIONS = {
  radius:      4.5,
  color:       '#ffffff',
  fillColor:   '#0B4F6C',
  fillOpacity: 0.95,
  weight:      1.75,
};

// Status chip colours
const STATUS_CHIPS = {
  active:  { bg: '#dcfce7', border: '#16a34a', text: '#15803d' },
  ended:   { bg: '#f8fafc', border: '#94a3b8', text: '#475569' },
  expired: { bg: '#fee2e2', border: '#fca5a5', text: '#b91c1c' },
};

// ── Custom Leaflet icons ───────────────────────────────────────────────────────
function makeDotIcon(color, label, size = 16) {
  const half = size / 2;
  return L.divIcon({
    className: '',
    html: `
      <div style="
        background:${color};border:2.5px solid #fff;
        border-radius:50%;width:${size}px;height:${size}px;
        box-shadow:0 2px 6px rgba(0,0,0,0.38);
      " title="${label}"></div>`,
    iconSize:   [size, size],
    iconAnchor: [half, half],
  });
}

// Pulsing red GPS beacon for an active live session
const LIVE_BEACON_ICON = L.divIcon({
  className: '',
  html: `
    <div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
      <span style="
        position:absolute;inset:0;border-radius:50%;
        background:rgba(220,38,38,0.28);
        animation:ltm-beacon-ring 1.8s ease-out infinite;
      "></span>
      <span style="
        position:relative;width:15px;height:15px;border-radius:50%;
        background:#dc2626;border:3px solid #ffffff;
        box-shadow:0 2px 8px rgba(185,28,28,0.55);
      "></span>
    </div>`,
  iconSize:   [28, 28],
  iconAnchor: [14, 14],
});

// Single clean stationary anchor icon for ended sessions with no movement
const STATIONARY_END_ICON = L.divIcon({
  className: '',
  html: `
    <div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;">
      <span style="
        width:18px;height:18px;border-radius:50%;
        background:#0B4F6C;border:3px solid #ffffff;
        box-shadow:0 2px 8px rgba(11,79,108,0.45);
        display:flex;align-items:center;justify-content:center;
      ">
        <span style="width:5px;height:5px;border-radius:50%;background:#F59E0B;"></span>
      </span>
    </div>`,
  iconSize:   [24, 24],
  iconAnchor: [12, 12],
});

const START_ICON = makeDotIcon('#16a34a', 'Sharing started here', 16);
const END_ICON   = makeDotIcon('#dc2626', 'Last known location',  16);

// ── Helper — relative time string ─────────────────────────────────────────────
function relativeTime(dateStr) {
  if (!dateStr) return 'never';
  const diffMs  = Date.now() - new Date(dateStr).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 5)   return 'just now';
  if (diffSec < 60)  return `${diffSec} second${diffSec !== 1 ? 's' : ''} ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60)  return `${diffMin} minute${diffMin !== 1 ? 's' : ''} ago`;
  const diffH   = Math.floor(diffMin / 60);
  return `${diffH} hour${diffH !== 1 ? 's' : ''} ago`;
}

// ── Helper — absolute date/time string ────────────────────────────────────────
function fmtDateTime(dateStr) {
  if (!dateStr) return '—';
  return new Date(dateStr).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

// ── Sub-component: smart auto-follow + exposes imperative map ref ─────────────
function LiveMapController({ center, followLive, onUserDrag, mapInstanceRef }) {
  const map = useMap();

  useEffect(() => {
    if (mapInstanceRef) mapInstanceRef.current = map;
  }, [map, mapInstanceRef]);

  // Pause auto-follow when the admin manually drags the map so it doesn't
  // yank the viewport away while they inspect nearby roads or landmarks.
  useMapEvents({
    dragstart: () => {
      if (onUserDrag) onUserDrag();
    },
  });

  useEffect(() => {
    if (followLive && center && map) {
      map.panTo(center, { animate: true, duration: 0.6 });
    }
  }, [center, followLive, map]);

  return null;
}

// ── Sub-component: fits map bounds once per finished session ──────────────────
function BoundsFitter({ positions, sessionId }) {
  const map      = useMap();
  const fittedId = useRef(null);

  useEffect(() => {
    if (!map || !positions.length) return;
    if (fittedId.current === sessionId) return;

    if (positions.length >= 2) {
      map.fitBounds(positions, { padding: [44, 44], maxZoom: 17 });
    } else {
      map.setView(positions[0], 16, { animate: false });
    }
    fittedId.current = sessionId;
  }, [positions, sessionId, map]);

  return null;
}

// ── Main component ────────────────────────────────────────────────────────────
export default function LiveTrackingMap({ sessionId, onEnded, onLocationUpdate }) {
  const [session,      setSession]      = useState(null);
  const [loading,      setLoading]      = useState(true);
  const [fetchError,   setFetchError]   = useState('');
  const [relPingTime,  setRelPingTime]  = useState('');
  const [isStale,      setIsStale]      = useState(false);
  const [mapReady,     setMapReady]     = useState(false);
  const [mapLayer,     setMapLayer]     = useState('street');   // 'street' | 'satellite'
  const [followLive,   setFollowLive]   = useState(true);

  const pollerRef      = useRef(null);
  const tickerRef      = useRef(null);  // 1-s UI clock for relative time
  const isActiveRef    = useRef(true);  // false once status != 'active' or unmount
  const mapInstanceRef = useRef(null);

  // ── Fetch session data ────────────────────────────────────────────────────
  const fetchSession = useCallback(async () => {
    try {
      const { data } = await api.get(`/live-location/${sessionId}`);
      setSession(data);
      setFetchError('');

      if (onLocationUpdate) onLocationUpdate(data);

      if (data.status !== 'active') {
        isActiveRef.current = false;
        clearInterval(pollerRef.current);
        clearInterval(tickerRef.current);
        if (onEnded) onEnded(data.status);
      }
    } catch (err) {
      setFetchError(err.message || 'Failed to fetch tracking data');
    } finally {
      setLoading(false);
    }
  }, [sessionId, onEnded, onLocationUpdate]);

  // ── On mount: initial fetch + polling (active only) + 1-s UI ticker ──────
  useEffect(() => {
    isActiveRef.current = true;
    fetchSession();

    pollerRef.current = setInterval(() => {
      if (isActiveRef.current) fetchSession();
    }, POLL_INTERVAL_MS);

    tickerRef.current = setInterval(() => {
      if (!isActiveRef.current) return;
      setSession((prev) => {
        if (!prev) return prev;
        const diffMs = prev.lastPingAt
          ? Date.now() - new Date(prev.lastPingAt).getTime()
          : Infinity;
        setIsStale(diffMs > STALE_THRESHOLD_MS);
        setRelPingTime(relativeTime(prev.lastPingAt));
        return prev;
      });
    }, 1_000);

    return () => {
      isActiveRef.current = false;
      clearInterval(pollerRef.current);
      clearInterval(tickerRef.current);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // ── Process raw trail to eliminate stationary GPS jitter & outliers ───────
  const processed = useMemo(
    () => processLocationTrail(session?.locationTrail, session?.currentLocation),
    [session?.locationTrail, session?.currentLocation]
  );

  const isFinished = Boolean(session && session.status !== 'active');

  // When stationary, anchor cleanly on the sharpest point so the marker never
  // hops erratically between noisy readings.  When moving, use latest fix.
  const activePoint = processed.isStationary
    ? (processed.anchorPoint ?? session?.currentLocation ?? null)
    : (session?.currentLocation ?? processed.filteredPoints[processed.filteredPoints.length - 1] ?? null);

  const currentPos = useMemo(
    () => (activePoint ? [activePoint.latitude, activePoint.longitude] : null),
    [activePoint]
  );

  const accuracyM      = activePoint?.accuracy ?? session?.currentLocation?.accuracy ?? null;
  const accuracyBadge  = getAccuracyQuality(accuracyM);

  const filteredPoints = processed.filteredPoints;
  const trailPositions = useMemo(
    () => filteredPoints.map((p) => [p.latitude, p.longitude]),
    [filteredPoints]
  );

  const showMovementLine = !processed.isStationary && trailPositions.length >= 2;

  const startPoint = filteredPoints.length > 0 ? filteredPoints[0] : null;
  const endPoint   = filteredPoints.length > 0 ? filteredPoints[filteredPoints.length - 1] : null;

  const startPos = useMemo(
    () => (startPoint ? [startPoint.latitude, startPoint.longitude] : null),
    [startPoint]
  );
  const endPos = useMemo(
    () => (endPoint ? [endPoint.latitude, endPoint.longitude] : null),
    [endPoint]
  );

  const hasDistinctEnd = Boolean(endPos && startPos && !isSameCoord(startPos, endPos));

  // Share-window caption: "Shared from X to Y"
  const sessionStartedAt = session?.locationTrail?.[0]?.timestamp ?? session?.startedAt ?? session?.createdAt;
  const sessionEndedAt   = session?.endedAt ?? session?.expiresAt;

  const statusChip = STATUS_CHIPS[session?.status] ?? STATUS_CHIPS.expired;

  // ── Re-center / Fit handler ───────────────────────────────────────────────
  const handleRecenter = useCallback(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    if (!isFinished && currentPos) {
      setFollowLive(true);
      map.flyTo(currentPos, Math.max(map.getZoom(), 16), { duration: 0.6 });
    } else if (showMovementLine) {
      map.fitBounds(trailPositions, { padding: [44, 44], maxZoom: 17, animate: true });
    } else if (startPos) {
      map.flyTo(startPos, 16, { duration: 0.6 });
    }
  }, [isFinished, currentPos, showMovementLine, trailPositions, startPos]);

  // ── Loading ───────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div style={{
        border:       '2px solid #dc2626',
        borderRadius: 12,
        padding:      '1.5rem',
        background:   '#fff',
        display:      'flex',
        alignItems:   'center',
        gap:          '0.75rem',
        color:        'var(--cf-text-muted)',
        fontSize:     '0.875rem',
        marginBottom: '1.25rem',
      }}>
        <div className="cf-spinner" style={{ width: 24, height: 24, borderWidth: 3 }} />
        Loading tracking data…
      </div>
    );
  }

  // ── Fetch error ───────────────────────────────────────────────────────────
  if (fetchError && !session) {
    return (
      <div className="cf-alert cf-alert-error" style={{ marginBottom: '1.25rem' }}>
        <i className="bi bi-exclamation-circle-fill" />
        {fetchError} — map unavailable
      </div>
    );
  }

  // ── Border / shadow differ for finished vs live ───────────────────────────
  const wrapperBorder  = isFinished ? '#64748b' : '#dc2626';
  const wrapperShadow  = isFinished
    ? '0 2px 8px rgba(0,0,0,0.06)'
    : '0 0 0 3px rgba(220,38,38,0.12), 0 4px 16px rgba(185,28,28,0.1)';
  const headerBg       = isFinished ? '#f8fafc' : '#fff5f5';

  // Clamp visual radius to avoid flooding the entire continent on 5km cell bounces
  const visualAccuracyRadius = accuracyM != null && accuracyM > 0 ? Math.min(accuracyM, 500) : null;

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div
      style={{
        border:       `2px solid ${wrapperBorder}`,
        borderRadius: 14,
        overflow:     'hidden',
        background:   '#fff',
        marginBottom: '1.25rem',
        boxShadow:    wrapperShadow,
      }}
    >
      {/* ── Header bar ──────────────────────────────────────────────────── */}
      <div style={{
        padding:      '0.75rem 1rem',
        background:   headerBg,
        borderBottom: '1px solid rgba(100,116,139,0.18)',
        display:      'flex',
        alignItems:   'center',
        gap:          '0.6rem',
        flexWrap:     'wrap',
      }}>
        {/* Pulsing dot — only when active */}
        {session?.status === 'active' && (
          <span
            aria-hidden="true"
            style={{
              display:      'inline-block',
              width:        10,
              height:       10,
              borderRadius: '50%',
              background:   '#dc2626',
              flexShrink:   0,
              animation:    'ltm-pulse 1.5s ease-out infinite',
            }}
          />
        )}

        {/* History icon — only when finished */}
        {isFinished && (
          <i
            className="bi bi-clock-history"
            style={{ color: '#64748b', fontSize: '0.95rem', flexShrink: 0 }}
          />
        )}

        <span style={{
          fontWeight:  700,
          fontSize:    '0.9375rem',
          color:       isFinished ? '#334155' : '#b91c1c',
          fontFamily:  'var(--cf-font-heading)',
        }}>
          <i
            className={isFinished ? 'bi bi-map' : 'bi bi-broadcast-pin'}
            style={{ marginRight: '0.35rem' }}
          />
          {isFinished ? 'Movement History' : 'Live Location Tracking'}
        </span>

        {/* Session status chip */}
        <span style={{
          display:       'inline-flex',
          alignItems:    'center',
          padding:       '0.15rem 0.6rem',
          background:    statusChip.bg,
          border:        `1px solid ${statusChip.border}`,
          borderRadius:  999,
          fontSize:      '0.72rem',
          fontWeight:    700,
          color:         statusChip.text,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
        }}>
          {session?.status ?? 'unknown'}
        </span>

        {/* Movement state chip (Stationary vs Moving) */}
        {(currentPos || startPos) && (
          <span style={{
            display:      'inline-flex',
            alignItems:   'center',
            gap:          '0.28rem',
            padding:      '0.15rem 0.58rem',
            background:   processed.isStationary ? '#f1f5f9' : '#eff6ff',
            border:       `1px solid ${processed.isStationary ? '#cbd5e1' : '#93c5fd'}`,
            borderRadius: 999,
            fontSize:     '0.72rem',
            fontWeight:   600,
            color:        processed.isStationary ? '#475569' : '#1d4ed8',
          }}>
            <i className={`bi ${processed.isStationary ? 'bi-record-circle' : 'bi-signpost-split'}`} />
            {processed.isStationary
              ? 'Stationary'
              : `Moved ${formatDistance(processed.totalDistanceM)}`}
          </span>
        )}

        {/* Reporter name */}
        {session?.reporter?.name && (
          <span style={{ fontSize: '0.8rem', color: 'var(--cf-text-secondary)', marginLeft: 'auto' }}>
            <i className="bi bi-person me-1" />
            {session.reporter.name}
          </span>
        )}
      </div>

      {/* ── Share-window caption (finished sessions only) ────────────────── */}
      {isFinished && (sessionStartedAt || sessionEndedAt) && (
        <div style={{
          padding:      '0.55rem 1rem',
          background:   '#f1f5f9',
          borderBottom: '1px solid #e2e8f0',
          fontSize:     '0.8rem',
          color:        '#475569',
          display:      'flex',
          alignItems:   'center',
          gap:          '0.45rem',
          flexWrap:     'wrap',
        }}>
          <i className="bi bi-calendar-range" style={{ color: '#64748b', flexShrink: 0 }} />
          <span>
            Shared from{' '}
            <strong>{fmtDateTime(sessionStartedAt)}</strong>
            {sessionEndedAt && (
              <> to <strong>{fmtDateTime(sessionEndedAt)}</strong></>
            )}
          </span>
          <span style={{ marginLeft: 'auto', fontStyle: 'italic', color: '#64748b' }}>
            {processed.isStationary
              ? `Stationary · ${processed.validPoints.length} ping${processed.validPoints.length !== 1 ? 's' : ''} received`
              : `${formatDistance(processed.totalDistanceM)} travelled · ${filteredPoints.length} path waypoints`}
          </span>
        </div>
      )}

      {/* ── Staleness warning (active sessions only) ─────────────────────── */}
      {session?.status === 'active' && isStale && (
        <div
          role="alert"
          style={{
            padding:      '0.6rem 1rem',
            background:   '#fef3c7',
            borderBottom: '1px solid #f59e0b',
            display:      'flex',
            gap:          '0.5rem',
            alignItems:   'center',
            fontSize:     '0.8125rem',
            color:        '#92400e',
          }}
        >
          <i className="bi bi-exclamation-triangle-fill" style={{ color: '#d97706', flexShrink: 0 }} />
          <span>
            <strong>No pings received for over 60 seconds.</strong>{' '}
            The resident may have lost connection, locked their screen, or be in a signal dead zone.
            Attempt contact via phone.
          </span>
        </div>
      )}

      {/* ── Legend (finished sessions) ───────────────────────────────────── */}
      {isFinished && (startPos || currentPos) && (
        <div style={{
          padding:      '0.45rem 1rem',
          background:   '#f8fafc',
          borderBottom: '1px solid #e2e8f0',
          display:      'flex',
          gap:          '1.1rem',
          flexWrap:     'wrap',
          fontSize:     '0.76rem',
          color:        '#475569',
          alignItems:   'center',
        }}>
          {processed.isStationary ? (
            <>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <span style={{
                  width: 12, height: 12, borderRadius: '50%',
                  background: '#0B4F6C', border: '2px solid #fff',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
                  display: 'inline-block', flexShrink: 0,
                }} />
                Stationary location
              </span>
              <span style={{ marginLeft: 'auto', fontStyle: 'italic', color: '#64748b' }}>
                Resident remained at this location{accuracyM ? ` (±${Math.round(accuracyM)} m GPS accuracy)` : ''}
              </span>
            </>
          ) : (
            <>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <span style={{
                  width: 12, height: 12, borderRadius: '50%',
                  background: '#16a34a', border: '2px solid #fff',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
                  display: 'inline-block', flexShrink: 0,
                }} />
                Sharing started here
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <span style={{
                  width: 12, height: 12, borderRadius: '50%',
                  background: '#dc2626', border: '2px solid #fff',
                  boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
                  display: 'inline-block', flexShrink: 0,
                }} />
                Last known location
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <span style={{
                  width: 16, height: 3.5,
                  background: '#0B4F6C',
                  display: 'inline-block', flexShrink: 0,
                  borderRadius: 2,
                }} />
                Movement path
              </span>
              <span style={{ marginLeft: 'auto', fontStyle: 'italic', color: '#94a3b8' }}>
                Hover or tap any waypoint for timestamp
              </span>
            </>
          )}
        </div>
      )}

      {/* ── Map ─────────────────────────────────────────────────────────── */}
      <div style={{ height: 390, position: 'relative' }}>
        {!currentPos && !startPos && (
          <div style={{
            position:       'absolute',
            inset:          0,
            display:        'flex',
            flexDirection:  'column',
            alignItems:     'center',
            justifyContent: 'center',
            background:     '#f8fafc',
            zIndex:         500,
            gap:            '0.5rem',
            color:          'var(--cf-text-muted)',
            fontSize:       '0.875rem',
          }}>
            <i className="bi bi-geo-alt" style={{ fontSize: '2rem', opacity: 0.35 }} />
            {isFinished ? 'No location data recorded for this session.' : 'Waiting for first location ping…'}
          </div>
        )}

        {/* Street / Satellite toggle */}
        <MapLayerToggle layer={mapLayer} onChange={setMapLayer} />

        {/* Re-center / Fit button */}
        {(currentPos || startPos) && (
          <button
            type="button"
            onClick={handleRecenter}
            title={!isFinished ? 'Re-center on live location & resume auto-follow' : 'Re-center map'}
            style={{
              position:       'absolute',
              bottom:         28,
              right:          10,
              zIndex:         450,
              background:     !isFinished && !followLive ? '#dc2626' : 'rgba(255,255,255,0.95)',
              color:          !isFinished && !followLive ? '#ffffff' : '#1e293b',
              border:         '1px solid rgba(15,23,42,0.14)',
              borderRadius:   8,
              padding:        '0.35rem 0.65rem',
              fontSize:       '0.74rem',
              fontWeight:     600,
              cursor:         'pointer',
              boxShadow:      '0 2px 8px rgba(0,0,0,0.16)',
              display:        'inline-flex',
              alignItems:     'center',
              gap:            '0.32rem',
              backdropFilter: 'blur(6px)',
            }}
          >
            <i className="bi bi-crosshair2" />
            {!isFinished && !followLive ? 'Resume Follow' : 'Re-center'}
          </button>
        )}

        <MapContainer
          center={currentPos || startPos || DEFAULT_CENTER}
          zoom={DEFAULT_ZOOM}
          style={{ height: '100%', width: '100%' }}
          whenReady={() => setMapReady(true)}
        >
          <BaseTileLayer layer={mapLayer} />
          <MapResizer />

          {/* ── ACTIVE SESSION ──────────────────────────────────────────── */}
          {!isFinished && (
            <>
              {mapReady && (
                <LiveMapController
                  center={currentPos}
                  followLive={followLive}
                  onUserDrag={() => setFollowLive(false)}
                  mapInstanceRef={mapInstanceRef}
                />
              )}

              {/* Accuracy circle (rendered below polyline & beacon) */}
              {currentPos && visualAccuracyRadius != null && (
                <Circle
                  center={currentPos}
                  radius={visualAccuracyRadius}
                  pathOptions={LIVE_ACCURACY_CIRCLE_OPTIONS}
                />
              )}

              {/* Dual-layer movement trail — ONLY rendered when genuine movement occurred */}
              {showMovementLine && (
                <>
                  <Polyline positions={trailPositions} pathOptions={TRAIL_CASING_OPTIONS} />
                  <Polyline positions={trailPositions} pathOptions={TRAIL_ACTIVE_OPTIONS} />
                  {startPos && !isSameCoord(startPos, currentPos) && (
                    <Marker position={startPos} icon={START_ICON}>
                      <Tooltip direction="top" offset={[0, -10]} opacity={0.95}>
                        <span style={{ fontSize: '0.74rem', fontWeight: 600, color: '#15803d' }}>
                          Started here
                        </span>
                      </Tooltip>
                    </Marker>
                  )}
                </>
              )}

              {/* Pulsing live beacon at current/anchored position */}
              {currentPos && (
                <Marker position={currentPos} icon={LIVE_BEACON_ICON}>
                  <Tooltip direction="top" offset={[0, -14]} opacity={0.96}>
                    <span style={{ fontSize: '0.75rem', fontWeight: 600 }}>
                      {session?.reporter?.name || 'Resident'} · {processed.isStationary ? 'Stationary' : 'Moving'}
                      {accuracyM != null && <><br />GPS accuracy: ±{Math.round(accuracyM)} m</>}
                    </span>
                  </Tooltip>
                </Marker>
              )}
            </>
          )}

          {/* ── FINISHED SESSION — static Movement History ──────────────── */}
          {isFinished && (
            <>
              {mapReady && (
                <LiveMapController
                  center={null}
                  followLive={false}
                  mapInstanceRef={mapInstanceRef}
                />
              )}

              {mapReady && (trailPositions.length > 0 || startPos) && (
                <BoundsFitter
                  positions={showMovementLine ? trailPositions : (startPos ? [startPos] : [])}
                  sessionId={sessionId}
                />
              )}

              {processed.isStationary ? (
                /* ── Stationary finished view: single crisp anchor + accuracy cone ── */
                <>
                  {startPos && visualAccuracyRadius != null && (
                    <Circle
                      center={startPos}
                      radius={visualAccuracyRadius}
                      pathOptions={HISTORY_ACCURACY_CIRCLE_OPTIONS}
                    />
                  )}
                  {startPos && (
                    <Marker position={startPos} icon={STATIONARY_END_ICON}>
                      <Tooltip direction="top" offset={[0, -12]} opacity={0.96}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#0B4F6C' }}>
                          Stationary location
                          {sessionStartedAt && (
                            <><br />{fmtDateTime(sessionStartedAt)} – {fmtDateTime(sessionEndedAt)}</>
                          )}
                          {accuracyM != null && <><br />Accuracy: ±{Math.round(accuracyM)} m</>}
                        </span>
                      </Tooltip>
                    </Marker>
                  )}
                </>
              ) : (
                /* ── Moving finished view: clean dual-layer path + waypoints ── */
                <>
                  {showMovementLine && (
                    <>
                      <Polyline positions={trailPositions} pathOptions={TRAIL_CASING_OPTIONS} />
                      <Polyline positions={trailPositions} pathOptions={TRAIL_HISTORY_OPTIONS} />
                    </>
                  )}

                  {filteredPoints.slice(1, -1).map((p, idx) => (
                    <CircleMarker
                      key={idx}
                      center={[p.latitude, p.longitude]}
                      pathOptions={HISTORY_POINT_OPTIONS}
                      radius={4.5}
                    >
                      <Tooltip direction="top" offset={[0, -6]} opacity={0.95}>
                        <span style={{ fontSize: '0.75rem' }}>
                          {p.timestamp
                            ? new Date(p.timestamp).toLocaleString('en-GB', {
                                hour: '2-digit', minute: '2-digit', second: '2-digit',
                                day: 'numeric', month: 'short',
                              })
                            : 'Unknown time'}
                          {p.accuracy != null && <><br />±{Math.round(p.accuracy)} m</>}
                        </span>
                      </Tooltip>
                    </CircleMarker>
                  ))}

                  {startPos && (
                    <Marker position={startPos} icon={START_ICON}>
                      <Tooltip direction="top" offset={[0, -10]} opacity={0.95}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#15803d' }}>
                          <i className="bi bi-flag-fill" style={{ marginRight: '0.3rem' }} />
                          Sharing started here
                          {startPoint?.timestamp && (
                            <><br />{new Date(startPoint.timestamp).toLocaleString('en-GB', {
                              hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short',
                            })}</>
                          )}
                        </span>
                      </Tooltip>
                    </Marker>
                  )}

                  {hasDistinctEnd && (
                    <Marker position={endPos} icon={END_ICON}>
                      <Tooltip direction="top" offset={[0, -10]} opacity={0.95}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#b91c1c' }}>
                          <i className="bi bi-geo-alt-fill" style={{ marginRight: '0.3rem' }} />
                          Last known location
                          {endPoint?.timestamp && (
                            <><br />{new Date(endPoint.timestamp).toLocaleString('en-GB', {
                              hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short',
                            })}</>
                          )}
                        </span>
                      </Tooltip>
                    </Marker>
                  )}
                </>
              )}
            </>
          )}
        </MapContainer>
      </div>

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <div style={{
        padding:    '0.65rem 1rem',
        borderTop:  '1px solid var(--cf-border-light)',
        display:    'flex',
        flexWrap:   'wrap',
        gap:        '0.45rem 1.25rem',
        fontSize:   '0.78rem',
        color:      'var(--cf-text-secondary)',
        background: '#fafafa',
        alignItems: 'center',
      }}>
        {/* ── Active session footer ──────────────────────────────────────── */}
        {!isFinished && (
          <>
            <span>
              <i className="bi bi-clock me-1" />
              Last ping:&nbsp;
              <strong style={{ color: isStale ? '#b91c1c' : 'var(--cf-text)' }}>
                {relPingTime || relativeTime(session?.lastPingAt)}
              </strong>
            </span>

            {accuracyM != null && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                <i className="bi bi-crosshair" />
                Accuracy: <strong>±{Math.round(accuracyM)} m</strong>
                <span style={{
                  fontSize:     '0.68rem',
                  fontWeight:   600,
                  padding:      '0.08rem 0.42rem',
                  borderRadius: 999,
                  background:   accuracyBadge.bg,
                  color:        accuracyBadge.color,
                }}>
                  {accuracyBadge.label}
                </span>
              </span>
            )}

            {currentPos && (
              <span style={{ fontFamily: 'monospace', fontSize: '0.72rem', color: 'var(--cf-text-muted)' }}>
                {currentPos[0].toFixed(6)}, {currentPos[1].toFixed(6)}
              </span>
            )}

            <span style={{ marginLeft: 'auto' }}>
              <i className="bi bi-map me-1" />
              {processed.isStationary
                ? 'No movement detected yet'
                : `${filteredPoints.length} waypoint${filteredPoints.length !== 1 ? 's' : ''} · ${formatDistance(processed.totalDistanceM)}`}
            </span>

            <span style={{
              width:     '100%',
              fontSize:  '0.7rem',
              color:     'var(--cf-text-muted)',
              fontStyle: 'italic',
              marginTop: '0.1rem',
            }}>
              <i className="bi bi-info-circle me-1" />
              Updates every ~10 s via polling with GPS drift filtering enabled. Drag the map anytime to inspect surrounding streets.
            </span>
          </>
        )}

        {/* ── Finished session footer ────────────────────────────────────── */}
        {isFinished && (
          <>
            <span>
              <i className="bi bi-check2-circle me-1" style={{ color: '#64748b' }} />
              Session <strong>{session.status}</strong>
              {session.endedAt
                ? <> · ended {fmtDateTime(session.endedAt)}</>
                : session.expiresAt
                  ? <> · expired {fmtDateTime(session.expiresAt)}</>
                  : null
              }
            </span>

            {startPos && (
              <span style={{ fontFamily: 'monospace', fontSize: '0.72rem', color: 'var(--cf-text-muted)' }}>
                {(endPos ?? startPos)[0].toFixed(6)}, {(endPos ?? startPos)[1].toFixed(6)}
              </span>
            )}

            <span style={{ marginLeft: 'auto' }}>
              <i className="bi bi-map me-1" />
              {processed.isStationary
                ? 'Stationary session'
                : `${formatDistance(processed.totalDistanceM)} · ${filteredPoints.length} waypoints`}
            </span>

            <span style={{
              width:     '100%',
              fontSize:  '0.7rem',
              color:     'var(--cf-text-muted)',
              fontStyle: 'italic',
              marginTop: '0.1rem',
            }}>
              <i className="bi bi-info-circle me-1" />
              {processed.isStationary
                ? 'GPS drift noise has been filtered out — the resident remained within the shown accuracy radius.'
                : 'GPS drift noise has been filtered out. Hover or tap any waypoint on the path to see its timestamp.'}
            </span>
          </>
        )}
      </div>

      {/* Inject keyframes once */}
      <style>{`
        @keyframes ltm-pulse {
          0%   { box-shadow: 0 0 0 0 rgba(220,38,38,0.7); }
          70%  { box-shadow: 0 0 0 8px rgba(220,38,38,0); }
          100% { box-shadow: 0 0 0 0 rgba(220,38,38,0); }
        }
        @keyframes ltm-beacon-ring {
          0%   { transform: scale(0.6); opacity: 0.9; }
          75%  { transform: scale(1.65); opacity: 0; }
          100% { transform: scale(1.65); opacity: 0; }
        }
      `}</style>
    </div>
  );
}

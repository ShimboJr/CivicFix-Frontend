/**
 * EmergencyDetail.jsx
 *
 * Admin-only detail view for a single EmergencyReport.
 * Accessible at /admin/emergency-reports/:id — linked from every card/row in
 * AdminEmergencyReports regardless of the report's current status.
 *
 * Layout mirrors IssueDetail.jsx:
 *   - Back button → /admin/emergency-reports
 *   - Two-column grid (stacks on mobile):
 *       Left  (main): type badge, description, media gallery, reporter info
 *       Right (sidebar): status + controls, location (address + "Open in Maps"), meta
 *
 * Status controls are embedded here so admins can act without returning to the
 * list view. Changes update local state optimistically and re-fetch on error.
 *
 * API endpoints used:
 *   GET /api/emergency-reports/:id            → getEmergencyReportById (admin only)
 *   PUT /api/emergency-reports/:id/acknowledge → acknowledgeReport
 *   PUT /api/emergency-reports/:id/status      → updateReportStatus
 */

import { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate, Link }      from 'react-router-dom';
import api                                   from '../services/api';
import DashboardLayout                       from '../components/DashboardLayout';
import LiveTrackingMap                       from '../components/LiveTrackingMap';
import SessionMessagingPanel                  from '../components/SessionMessagingPanel';
import { processLocationTrail }              from '../utils/gpsUtils';

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function minutesAgo(dateStr) {
  return Math.floor((Date.now() - new Date(dateStr).getTime()) / 60_000);
}

function formatAge(dateStr) {
  const m = minutesAgo(dateStr);
  if (m < 1)   return 'just now';
  if (m < 60)  return `${m} min ago`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m ago` : `${h}h ago`;
}

// Status chip colours — kept in sync with AdminEmergencyReports
const STATUS_COLORS = {
  New:           { bg: '#fff5f5', border: '#fecaca',  text: '#b91c1c' },
  Acknowledged:  { bg: '#eff6ff', border: '#93c5fd',  text: '#1e40af' },
  Escalated:     { bg: '#fff7ed', border: '#fdba74',  text: '#c2410c' },
  Resolved:      { bg: '#f0fdf4', border: '#86efac',  text: '#15803d' },
  'False Alarm': { bg: '#f8fafc', border: '#cbd5e1',  text: '#475569' },
};

const VALID_STATUSES = ['Acknowledged', 'Escalated', 'Resolved', 'False Alarm'];

// ── Route-link helpers ────────────────────────────────────────────────────────

// Minimum filtered movement waypoints before "View Full Route" is meaningful.
const MIN_TRAIL_POINTS = 2;

// Maximum intermediate waypoints Google Maps accepts through the free URL scheme.
const MAX_WAYPOINTS = 8;

// How often to silently re-fetch report fields during an active live session.
// Intentionally offset from the location-ping (12 s) and message-poll (13 s)
// intervals so all three pollers never fire simultaneously on the same tick.
// Future note: if this page ever needs to be more efficient, a single combined
// "active-session state" endpoint could replace all three separate loops.
const REPORT_POLL_MS = 14_000;

/**
 * buildRouteUrl(trail, destination)
 *
 * Builds a Google Maps Directions URL that shows the full movement path from
 * the first recorded ping to the most-recent known position (destination).
 *
 * Because a long session can have hundreds of trail points — far beyond what the
 * Google Maps URL scheme accepts — the intermediate waypoints are downsampled to
 * at most MAX_WAYPOINTS evenly-spaced points taken from trail[1..trail.length-2].
 * The first ping is always the origin; destination (currentLocation) is always
 * the endpoint.  The label "approximate path" in the UI reflects this trade-off.
 *
 * Returns null when there are too few points to form a meaningful route.
 *
 * @param {Array<{latitude:number,longitude:number}>} trail  — full locationTrail
 * @param {{latitude:number,longitude:number}}        destination — currentLocation
 * @returns {string|null}
 */
function buildRouteUrl(trail, destination) {
  if (!trail || !destination) return null;

  // Filter out stationary GPS jitter before building a Google Maps route so a
  // resident who hasn't moved doesn't generate a nonsensical loop of waypoints.
  const processed = processLocationTrail(trail, destination);
  if (processed.isStationary || processed.filteredPoints.length < MIN_TRAIL_POINTS) {
    return null;
  }

  const cleanTrail = processed.filteredPoints;
  const origin     = cleanTrail[0];

  // Intermediate points: strip the first (= origin) and last (≈ destination)
  // so they are not duplicated as waypoints.
  const intermediates = cleanTrail.slice(1, -1);

  // Downsample to at most MAX_WAYPOINTS evenly-spaced intermediate points.
  let sampled = intermediates;
  if (intermediates.length > MAX_WAYPOINTS) {
    sampled = [];
    for (let i = 0; i < MAX_WAYPOINTS; i++) {
      // Map i → index in intermediates, spreading evenly from 0 to length-1.
      const idx = Math.round(i * (intermediates.length - 1) / (MAX_WAYPOINTS - 1));
      sampled.push(intermediates[idx]);
    }
  }

  const fmt = (p) => `${p.latitude.toFixed(6)},${p.longitude.toFixed(6)}`;

  const params = new URLSearchParams({
    api:         '1',
    origin:      fmt(origin),
    destination: fmt(destination),
    travelmode:  'driving',
  });

  if (sampled.length > 0) {
    params.set('waypoints', sampled.map(fmt).join('|'));
  }

  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * buildHandoffText(report, liveTrackingPos)
 *
 * Builds the formatted plaintext block that gets written to the clipboard or
 * passed to navigator.share.  Called at the moment the admin taps the button
 * so it always reflects the latest liveTrackingPos — never a stale snapshot.
 *
 * @param {object} report          — the EmergencyReport document
 * @param {object} liveTrackingPos — { latitude, longitude, accuracy?, lastPingAt?, trail? }
 * @returns {string}
 */
function buildHandoffText(report, liveTrackingPos) {
  const reporterName = report.reporter?.name || 'Unknown';
  const refId        = `#${String(report._id).slice(-8).toUpperCase()}`;
  const lat          = liveTrackingPos.latitude.toFixed(6);
  const lng          = liveTrackingPos.longitude.toFixed(6);
  const accuracy     = liveTrackingPos.accuracy != null
    ? ` \u00b1${Math.round(liveTrackingPos.accuracy)}m`
    : '';
  const age = liveTrackingPos.lastPingAt
    ? ` — ${formatAge(liveTrackingPos.lastPingAt)}`
    : '';

  const pinUrl   = `https://www.google.com/maps?q=${lat},${lng}`;
  const routeUrl = buildRouteUrl(liveTrackingPos.trail, liveTrackingPos);

  const lines = [
    `\uD83D\uDEA8 CivicFix Emergency \u2014 Live Location for ${reporterName} (${refId})`,
    `Last known: ${lat}, ${lng}${accuracy}${age}`,
    `Directions: ${pinUrl}`,
    ...(routeUrl ? [`Full route (approx): ${routeUrl}`] : []),
  ];

  return lines.join('\n');
}

// ── Subcomponent: expandable media item ──────────────────────────────────────
function MediaItem({ item, idx, onLightbox }) {
  if (item.type === 'image') {
    return (
      <div style={{ flex: '0 0 auto' }}>
        <img
          src={item.url}
          alt={`Evidence ${idx + 1}`}
          onClick={() => onLightbox(item.url)}
          style={{
            width: 120, height: 90,
            objectFit: 'cover',
            borderRadius: 8,
            cursor: 'zoom-in',
            border: '1.5px solid var(--cf-border)',
            transition: 'opacity 150ms',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.opacity = '0.82'; }}
          onMouseLeave={(e) => { e.currentTarget.style.opacity = '1'; }}
          title="Click to enlarge"
        />
      </div>
    );
  }

  // Video
  return (
    <div style={{ flex: '0 0 auto' }}>
      <video
        src={item.url}
        controls
        playsInline
        style={{
          maxWidth: 320, width: '100%',
          borderRadius: 8,
          border: '1.5px solid var(--cf-border)',
          display: 'block',
        }}
      />
      {typeof item.durationSeconds === 'number' && (
        <p style={{ margin: '0.25rem 0 0', fontSize: '0.72rem', color: 'var(--cf-text-muted)' }}>
          {Math.round(item.durationSeconds)}s
        </p>
      )}
    </div>
  );
}

// ── Main component ───────────────────────────────────────────────────────────
export default function EmergencyDetail() {
  const { id }    = useParams();
  const navigate  = useNavigate();

  const [report,        setReport]        = useState(null);
  const [loading,       setLoading]       = useState(true);
  const [error,         setError]         = useState('');
  const [notFound,      setNotFound]      = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError,   setActionError]   = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [lightbox,      setLightbox]      = useState(null); // image URL or null

  // Live-location session — null while loading, false when none, object when found.
  // Covers active, ended, and expired sessions so the map stays visible after
  // a session ends (switching to the static Movement History view).
  const [liveSession,     setLiveSession]     = useState(null);
  const [liveSessionDone, setLiveSessionDone] = useState(false); // true once polled

  // Reactive live-location coordinates for "Open in Maps" and "View Full Route".
  // Seeded from liveSession.currentLocation on first resolution, then kept
  // up-to-date by onLocationUpdate fired by LiveTrackingMap on every poll.
  // Shape: { latitude, longitude, accuracy?, lastPingAt?, trail? } | null
  //   trail — the full locationTrail array as of the last poll; used by
  //            buildRouteUrl to construct the waypointed route link.
  const [liveTrackingPos, setLiveTrackingPos] = useState(null);

  // Clipboard feedback — 'idle' | 'copied' | 'error'
  // Briefly switches to 'copied' after a successful writeText so the button
  // turns green for 2 seconds without needing a toast library.
  const [copyFeedback, setCopyFeedback] = useState('idle');

  // ── Fetch report ────────────────────────────────────────────────────────────
  const fetchReport = useCallback(async () => {
    if (!id || id === 'null' || id === 'undefined') {
      setNotFound(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { data } = await api.get(`/emergency-reports/${id}`);
      setReport(data);
    } catch (err) {
      if (err.response?.status === 404) {
        setNotFound(true);
      } else {
        setError('Could not load this report. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { fetchReport(); }, [fetchReport]);

  // ── Silent report re-fetch — no loading-state change ──────────────────────
  // Used exclusively by the polling loop below.  Unlike fetchReport(), this
  // never sets `loading` to true, so the page never flashes a spinner on a
  // background poll tick.  On any error it swallows silently — a transient
  // network glitch must not wipe the currently-displayed data.
  const silentRefetchReport = useCallback(async () => {
    if (!id || id === 'null' || id === 'undefined') return;
    try {
      const { data } = await api.get(`/emergency-reports/${id}`);
      setReport(data);
    } catch {
      // Network glitch — keep displaying last-good data.
    }
  }, [id]);

  // ── Poll report fields while the linked live session is active ─────────────
  // Only 'active' sessions can have mutable report fields (the resident can
  // call PATCH /note / "Add details" at any time during the session).
  // The moment liveSession.status transitions away from 'active' — via the
  // onEnded callback on LiveTrackingMap — React re-runs this effect with the
  // new status value, the early-return fires, and the stale interval is
  // cleared by the cleanup function.  Nothing polls a static ended/expired
  // session.
  useEffect(() => {
    if (liveSession?.status !== 'active') return;

    const interval = setInterval(silentRefetchReport, REPORT_POLL_MS);
    return () => clearInterval(interval);
  }, [liveSession?.status, silentRefetchReport]);

  // ── Fetch linked live session once the report is loaded ─────────────────────
  // Returns any session (active, ended, or expired) linked to this report.
  // An ended/expired session is still worth showing as a static Movement
  // History view — keeping the same "always-accessible detail" principle
  // already applied to EmergencyDetail itself.
  useEffect(() => {
    if (!report) return;
    api.get(`/live-location/by-report/${id}`)
      .then(({ data }) => {
        const s = data.session || null;
        setLiveSession(s);
        // Pre-seed liveTrackingPos from the initial fetch so the "Open in Maps"
        // link has valid coordinates immediately (before LiveTrackingMap fires
        // its own first internal poll).
        if (s?.currentLocation) {
          setLiveTrackingPos({
            latitude:    s.currentLocation.latitude,
            longitude:   s.currentLocation.longitude,
            accuracy:    s.currentLocation.accuracy ?? null,
            lastPingAt:  s.lastPingAt ?? null,
            trail:       s.locationTrail ?? [],
          });
        }
      })
      .catch(() => setLiveSession(null))
      .finally(() => setLiveSessionDone(true));
  }, [report, id]);

  // ── Callback: keep liveTrackingPos in sync with LiveTrackingMap polls ────────
  // LiveTrackingMap calls this after every successful fetch (initial load + every
  // 10-second poll).  We update liveTrackingPos so the "Open in Maps" link always
  // reflects the true most-recent known position while the admin has the page open.
  const handleLocationUpdate = useCallback((sessionData) => {
    if (sessionData?.currentLocation) {
      setLiveTrackingPos({
        latitude:   sessionData.currentLocation.latitude,
        longitude:  sessionData.currentLocation.longitude,
        accuracy:   sessionData.currentLocation.accuracy ?? null,
        lastPingAt: sessionData.lastPingAt ?? null,
        // Keep the full trail so buildRouteUrl always has the latest points.
        trail:      sessionData.locationTrail ?? [],
      });
    }
  }, []);

  // ── Responder handoff actions ─────────────────────────────────────────────────
  // Text is built at call time (not stored in state) so it always reflects the
  // latest liveTrackingPos at the moment the admin taps — never a cached snapshot.

  const handleCopy = useCallback(async () => {
    if (!liveTrackingPos || !report) return;
    try {
      await navigator.clipboard.writeText(buildHandoffText(report, liveTrackingPos));
      setCopyFeedback('copied');
      setTimeout(() => setCopyFeedback('idle'), 2000);
    } catch {
      setCopyFeedback('error');
      setTimeout(() => setCopyFeedback('idle'), 2500);
    }
  }, [liveTrackingPos, report]);

  const handleShare = useCallback(async () => {
    if (!liveTrackingPos || !report) return;
    const text = buildHandoffText(report, liveTrackingPos);
    try {
      await navigator.share({
        title: `CivicFix Emergency — ${report.reporter?.name || 'Unknown'}`,
        text,
      });
    } catch {
      // User cancelled or share was denied — treat as a normal interaction, not
      // an error; the admin chose not to complete the share.  No feedback needed.
    }
  }, [liveTrackingPos, report]);

  // ── Actions ─────────────────────────────────────────────────────────────────
  const handleAcknowledge = async () => {
    setActionError('');
    setActionSuccess('');
    setActionLoading(true);
    try {
      const res    = await api.put(`/emergency-reports/${id}/acknowledge`);
      const updated = res.data?.report ?? res.data;
      setReport(updated);
      setActionSuccess('Report acknowledged.');
    } catch (err) {
      setActionError(err.message || 'Could not acknowledge report.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleStatusChange = async (status) => {
    setActionError('');
    setActionSuccess('');
    setActionLoading(true);
    try {
      const { data } = await api.put(`/emergency-reports/${id}/status`, { status });
      setReport(data);
      setActionSuccess(`Status updated to "${status}".`);
    } catch (err) {
      setActionError(err.message || 'Could not update status.');
    } finally {
      setActionLoading(false);
    }
  };

  // ── Loading ──────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <DashboardLayout title="Emergency Report">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '3rem 0', color: 'var(--cf-text-muted)' }}>
          <div className="cf-spinner" />
          Loading report…
        </div>
      </DashboardLayout>
    );
  }

  // ── Not found ────────────────────────────────────────────────────────────────
  if (notFound) {
    return (
      <DashboardLayout title="Report Not Found">
        <div style={{ maxWidth: 480, margin: '3rem auto', textAlign: 'center', padding: '2.5rem', background: 'var(--cf-surface)', borderRadius: 'var(--cf-radius-lg)', border: '1px solid var(--cf-border-light)' }}>
          <i className="bi bi-file-earmark-x" style={{ fontSize: '2.75rem', color: 'var(--cf-text-muted)', display: 'block', marginBottom: '1rem' }} />
          <h1 style={{ fontSize: '1.1rem', marginBottom: '0.5rem' }}>Report not found</h1>
          <p style={{ color: 'var(--cf-text-secondary)', fontSize: '0.875rem', marginBottom: '1.5rem', lineHeight: 1.6 }}>
            This report couldn't be found. It may have been removed or the link is no longer valid.
          </p>
          <Link to="/admin/emergency-reports" className="cf-btn cf-btn-outline" style={{ fontSize: '0.875rem' }}>
            <i className="bi bi-arrow-left" /> Back to list
          </Link>
        </div>
      </DashboardLayout>
    );
  }

  // ── Error ────────────────────────────────────────────────────────────────────
  if (error) {
    return (
      <DashboardLayout title="Emergency Report">
        <div className="cf-alert cf-alert-error" style={{ maxWidth: 500 }}>
          <i className="bi bi-exclamation-circle-fill" />
          {error}
        </div>
      </DashboardLayout>
    );
  }

  // ── Main render ──────────────────────────────────────────────────────────────
  const col = STATUS_COLORS[report.status] ?? STATUS_COLORS['False Alarm'];
  const hasCoords = report.location?.latitude != null && report.location?.longitude != null;

  return (
    <DashboardLayout title="Emergency Report Detail">

      {/* Lightbox */}
      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 9999,
            background: 'rgba(0,0,0,0.87)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'zoom-out',
          }}
        >
          <img src={lightbox} alt="Full view"
            style={{ maxHeight: '90vh', maxWidth: '90vw', borderRadius: 8, boxShadow: 'var(--cf-shadow-lg)' }} />
        </div>
      )}

      {/* ── Back nav ──────────────────────────────────────────────────────── */}
      <Link
        to="/admin/emergency-reports"
        className="cf-btn cf-btn-outline"
        style={{ marginBottom: '1.25rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8125rem', padding: '0.4rem 0.9rem' }}
      >
        <i className="bi bi-arrow-left" /> All Emergency Reports
      </Link>

      {/* ── Two-column layout ─────────────────────────────────────────────── */}
      <div className="row g-4 align-items-start">

        {/* ── LEFT: main content ─────────────────────────────────────────── */}
        <div className="col-12 col-lg-8">

          {/* ── Live tracking map — rendered FIRST when active ─────────── */}
          {/* A live session is more actionable than any static field below  */}
          {liveSession && liveSessionDone && (
            <LiveTrackingMap
              sessionId={liveSession._id}
              onEnded={(newStatus) =>
                // Keep the map mounted — update the local session status so
                // LiveTrackingMap switches to its static Movement History view
                // rather than disappearing.  The admin should always be able
                // to review where the person was, even after the session ends.
                setLiveSession((prev) => prev ? { ...prev, status: newStatus } : prev)
              }
              onLocationUpdate={handleLocationUpdate}
            />
          )}

          {/* ── Status Updates (admin → resident messaging) ──────────────────
               Rendered whenever a live session exists (active or post-active).
               The panel itself handles the active-vs-read-only switch so we
               never need to unmount it on session end — the full message history
               is still worth reviewing after tracking stops.                   */}
          {liveSession && liveSessionDone && (
            <SessionMessagingPanel
              sessionId={liveSession._id}
              sessionStatus={liveSession.status}
              confirmedSafeAt={liveSession.reporterConfirmedSafeAt ?? null}
            />
          )}

          {/* ── Responder Handoff panel ───────────────────────────────────────
               Only rendered when a live session exists and we have a known
               position.  Gives admins one-tap access to Copy or Share a
               formatted location block without manually reading out coords.  */}
          {liveTrackingPos && liveSessionDone && (
            <div style={{
              border:        '1.5px solid #7c3aed44',
              borderRadius:  12,
              background:    '#faf5ff',
              marginBottom:  '1.25rem',
              overflow:      'hidden',
            }}>

              {/* Header */}
              <div style={{
                padding:      '0.6rem 1rem',
                background:   '#7c3aed',
                display:      'flex',
                alignItems:   'center',
                gap:          '0.55rem',
              }}>
                <i className="bi bi-send-fill" style={{ color: '#e9d5ff', fontSize: '0.9rem' }} />
                <span style={{ color: '#fff', fontWeight: 700, fontSize: '0.875rem', fontFamily: 'var(--cf-font-heading)' }}>
                  Responder Handoff
                </span>
                <span style={{
                  marginLeft:    'auto',
                  fontSize:      '0.7rem',
                  color:         '#d8b4fe',
                  fontStyle:     'italic',
                }}>
                  Share current location with police / security
                </span>
              </div>

              {/* Preview of what will be copied / shared */}
              <pre style={{
                margin:      0,
                padding:     '0.75rem 1rem',
                fontSize:    '0.75rem',
                fontFamily:  'monospace',
                color:       '#4c1d95',
                background:  'transparent',
                whiteSpace:  'pre-wrap',
                wordBreak:   'break-word',
                lineHeight:  1.55,
                borderBottom:'1px solid #ede9fe',
              }}>
                {buildHandoffText(report, liveTrackingPos)}
              </pre>

              {/* Action buttons */}
              <div style={{
                padding:    '0.6rem 1rem',
                display:    'flex',
                gap:        '0.6rem',
                flexWrap:   'wrap',
                alignItems: 'center',
              }}>

                {/* Copy Details */}
                <button
                  id="er-handoff-copy"
                  onClick={handleCopy}
                  style={{
                    display:      'inline-flex',
                    alignItems:   'center',
                    gap:          '0.4rem',
                    padding:      '0.45rem 1rem',
                    borderRadius: 8,
                    border:       'none',
                    fontWeight:   700,
                    fontSize:     '0.82rem',
                    cursor:       'pointer',
                    transition:   'background 200ms, color 200ms',
                    background:   copyFeedback === 'copied' ? '#16a34a'
                                : copyFeedback === 'error'  ? '#b91c1c'
                                : '#7c3aed',
                    color:        '#fff',
                  }}
                >
                  <i className={`bi ${copyFeedback === 'copied' ? 'bi-check-lg' : copyFeedback === 'error' ? 'bi-x-circle' : 'bi-clipboard'}`} />
                  {copyFeedback === 'copied' ? 'Copied ✓'
                    : copyFeedback === 'error' ? 'Copy failed'
                    : 'Copy Details'}
                </button>

                {/* Share — only rendered when the Web Share API is available.
                    navigator.share is absent on most desktop browsers, so hiding
                    the button when unavailable avoids a silently-failing click. */}
                {typeof navigator.share === 'function' && (
                  <button
                    id="er-handoff-share"
                    onClick={handleShare}
                    style={{
                      display:      'inline-flex',
                      alignItems:   'center',
                      gap:          '0.4rem',
                      padding:      '0.45rem 1rem',
                      borderRadius: 8,
                      border:       '1.5px solid #7c3aed',
                      background:   '#fff',
                      color:        '#7c3aed',
                      fontWeight:   700,
                      fontSize:     '0.82rem',
                      cursor:       'pointer',
                    }}
                  >
                    <i className="bi bi-share" />
                    Share
                  </button>
                )}

                <span style={{ fontSize: '0.7rem', color: '#6d28d9', fontStyle: 'italic', marginLeft: 'auto' }}>
                  <i className="bi bi-info-circle me-1" />
                  Updates with each new ping
                </span>
              </div>
            </div>
          )}

          {/* Placeholder while the session check is in-flight */}
          {!liveSessionDone && report?.type === 'Live Location SOS' && (
            <div style={{
              border: '2px solid #dc262644', borderRadius: 14,
              padding: '1rem', marginBottom: '1.25rem',
              display: 'flex', alignItems: 'center', gap: '0.65rem',
              color: 'var(--cf-text-muted)', fontSize: '0.875rem',
              background: '#fff5f5',
            }}>
              <div className="cf-spinner" style={{ width: 20, height: 20, borderWidth: 2 }} />
              Checking for live tracking session…
            </div>
          )}

          {/* Header card */}
          <div className="cf-card" style={{ marginBottom: '1rem' }}>

            {/* Type badge + report ID */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
              <div style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                background: '#b91c1c', color: '#fff',
                padding: '0.3rem 0.9rem', borderRadius: '999px',
                fontWeight: 800, fontSize: '0.9rem',
              }}>
                <i className="bi bi-exclamation-triangle-fill" />
                {report.type}
              </div>

              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                padding: '0.2rem 0.65rem',
                background: col.bg, border: `1px solid ${col.border}`,
                borderRadius: '999px', color: col.text,
                fontSize: '0.75rem', fontWeight: 700,
              }}>
                {report.status}
              </span>

              <span style={{ marginLeft: 'auto', fontSize: '0.73rem', color: 'var(--cf-text-muted)', fontFamily: 'monospace' }}>
                #{String(report._id).slice(-8).toUpperCase()}
              </span>
            </div>

            {/* Description */}
            <h2 style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--cf-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.35rem' }}>
              <i className="bi bi-card-text me-1" style={{ color: '#dc2626' }} />Description
            </h2>
            <p style={{ margin: '0 0 0.5rem', fontSize: '0.9rem', color: 'var(--cf-text)', lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>
              {report.description}
            </p>

            {/* Timestamps */}
            <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--cf-text-muted)' }}>
              <i className="bi bi-clock me-1" />
              Submitted {formatAge(report.createdAt)} · {formatDate(report.createdAt)}
            </p>
          </div>

          {/* Media gallery */}
          {report.media?.length > 0 && (
            <div className="cf-card" style={{ marginBottom: '1rem' }}>
              <h2 style={{ fontSize: '0.9rem', fontWeight: 600, marginBottom: '0.85rem' }}>
                <i className="bi bi-camera-video me-2" style={{ color: '#dc2626' }} />
                Evidence
                <span style={{ fontWeight: 400, color: 'var(--cf-text-muted)', marginLeft: '0.35rem' }}>
                  ({report.media.length} file{report.media.length !== 1 ? 's' : ''})
                </span>
              </h2>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', alignItems: 'flex-start' }}>
                {report.media.map((item, idx) => (
                  <MediaItem key={idx} item={item} idx={idx} onLightbox={setLightbox} />
                ))}
              </div>
            </div>
          )}

          {/* Reporter contact card */}
          <div className="cf-card" style={{ marginBottom: '1rem' }}>
            <h2 style={{ fontSize: '0.9rem', fontWeight: 600, marginBottom: '1rem' }}>
              <i className="bi bi-person-fill me-2" style={{ color: '#dc2626' }} />Reporter
            </h2>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: '0.6rem 1.5rem' }}>
              {/* Name */}
              <div>
                <p style={{ margin: '0 0 0.15rem', fontSize: '0.72rem', fontWeight: 700, color: 'var(--cf-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Name</p>
                <p style={{ margin: 0, fontSize: '0.88rem', fontWeight: 600, color: 'var(--cf-text)' }}>
                  {report.reporter?.name ?? '—'}
                </p>
              </div>

              {/* Email */}
              <div>
                <p style={{ margin: '0 0 0.15rem', fontSize: '0.72rem', fontWeight: 700, color: 'var(--cf-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Email</p>
                {report.reporter?.email
                  ? <a href={`mailto:${report.reporter.email}`} style={{ fontSize: '0.85rem', color: 'var(--cf-primary)', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                      <i className="bi bi-envelope" />{report.reporter.email}
                    </a>
                  : <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--cf-text-muted)' }}>—</p>
                }
              </div>

              {/* Contact phone — report-level field (E.164, set at submission) */}
              <div style={{ gridColumn: '1 / -1' }}>
                <p style={{ margin: '0 0 0.15rem', fontSize: '0.72rem', fontWeight: 700, color: 'var(--cf-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Contact Phone
                </p>
                {report.contactPhone
                  ? <a
                      href={`tel:${report.contactPhone}`}
                      style={{ fontSize: '0.88rem', color: 'var(--cf-primary)', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontWeight: 600 }}
                    >
                      <i className="bi bi-telephone-fill" style={{ color: '#dc2626' }} />
                      {report.contactPhone}
                    </a>
                  : <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--cf-text-muted)' }}>Not provided</p>
                }
              </div>
            </div>
          </div>

          {/* Acknowledgement info (if set) */}
          {report.acknowledgedBy && (
            <div className="cf-card" style={{ marginBottom: '1rem', border: '1px solid #bfdbfe', background: '#eff6ff' }}>
              <p style={{ margin: 0, fontSize: '0.85rem', color: '#1e40af', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <i className="bi bi-check2-circle" style={{ fontSize: '1.1rem', flexShrink: 0 }} />
                <span>
                  Acknowledged by <strong>{report.acknowledgedBy?.name}</strong>
                  {report.acknowledgedAt && <> on {formatDate(report.acknowledgedAt)}</>}
                </span>
              </p>
            </div>
          )}

        </div>{/* /col-lg-8 */}

        {/* ── RIGHT: sidebar ─────────────────────────────────────────────── */}
        <div className="col-12 col-lg-4 d-flex flex-column gap-3">

          {/* Status + controls */}
          <div className="cf-card">
            <h3 style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.85rem', color: 'var(--cf-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Status &amp; Actions
            </h3>

            {/* Current status chip */}
            <div style={{ marginBottom: '1rem' }}>
              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                padding: '0.3rem 0.85rem',
                background: col.bg, border: `1.5px solid ${col.border}`,
                borderRadius: '999px', color: col.text,
                fontSize: '0.85rem', fontWeight: 700,
              }}>
                {report.status}
              </span>
            </div>

            {/* Feedback messages */}
            {actionSuccess && (
              <div style={{ marginBottom: '0.75rem', padding: '0.5rem 0.75rem', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 6, fontSize: '0.82rem', color: '#15803d', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <i className="bi bi-check-circle-fill" />{actionSuccess}
              </div>
            )}
            {actionError && (
              <div style={{ marginBottom: '0.75rem', padding: '0.5rem 0.75rem', background: '#fff5f5', border: '1px solid #fecaca', borderRadius: 6, fontSize: '0.82rem', color: '#b91c1c', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <i className="bi bi-exclamation-circle-fill" />{actionError}
              </div>
            )}

            {/* Acknowledge button — only shown for New reports */}
            {report.status === 'New' && (
              <button
                onClick={handleAcknowledge}
                disabled={actionLoading}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.45rem',
                  width: '100%', padding: '0.6rem',
                  background: '#b91c1c', color: '#fff',
                  border: 'none', borderRadius: 'var(--cf-radius-md)',
                  fontWeight: 700, fontSize: '0.9rem',
                  cursor: actionLoading ? 'not-allowed' : 'pointer',
                  opacity: actionLoading ? 0.65 : 1,
                  marginBottom: '0.65rem',
                  transition: 'background 150ms',
                }}
                onMouseEnter={(e) => { if (!actionLoading) e.currentTarget.style.background = '#991b1b'; }}
                onMouseLeave={(e) => { e.currentTarget.style.background = '#b91c1c'; }}
              >
                {actionLoading
                  ? <span className="spinner-border spinner-border-sm" role="status" aria-hidden="true" />
                  : <i className="bi bi-check2-circle" />
                }
                Acknowledge
              </button>
            )}

            {/* Status dropdown */}
            {report.status !== 'Resolved' && report.status !== 'False Alarm' && (
              <div>
                <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 600, color: 'var(--cf-text-secondary)', marginBottom: '0.35rem' }}>
                  Change status
                </label>
                <select
                  id="er-detail-status-select"
                  defaultValue=""
                  disabled={actionLoading}
                  onChange={(e) => {
                    if (e.target.value) handleStatusChange(e.target.value);
                    e.target.value = '';
                  }}
                  style={{
                    width: '100%',
                    padding: '0.5rem 0.75rem',
                    border: '1.5px solid var(--cf-border)',
                    borderRadius: 'var(--cf-radius-md)',
                    background: 'var(--cf-surface)',
                    color: 'var(--cf-text)',
                    fontSize: '0.86rem',
                    cursor: 'pointer',
                  }}
                >
                  <option value="">Select new status…</option>
                  {VALID_STATUSES
                    .filter((s) => s !== report.status)
                    .map((s) => <option key={s} value={s}>{s}</option>)
                  }
                </select>
              </div>
            )}

            {/* Terminal-status message */}
            {(report.status === 'Resolved' || report.status === 'False Alarm') && (
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--cf-text-muted)' }}>
                <i className="bi bi-lock me-1" />
                This report is {report.status.toLowerCase()} and no further actions are available.
              </p>
            )}
          </div>

          {/* Location */}
          <div className="cf-card">
            <h3 style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.75rem', color: 'var(--cf-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              <i className="bi bi-geo-alt-fill me-1" style={{ color: '#dc2626' }} />
              {liveTrackingPos ? 'Current Location' : 'Location'}
            </h3>

            {/* ── Live-session location ──────────────────────────────────────
                 When a linked LiveLocationSession exists, show the most-recent
                 known position (from currentLocation, kept up-to-date by the
                 onLocationUpdate poll), not the static starting-point stored on
                 report.location.  The starting-point address is shown below as
                 a secondary reference so the admin still knows the origin.     */}
            {liveTrackingPos ? (
              <>
                {/* Live coords chip */}
                <div style={{
                  display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
                  padding: '0.2rem 0.6rem',
                  background: liveSession?.status === 'active' ? '#dcfce7' : '#f1f5f9',
                  border: `1px solid ${liveSession?.status === 'active' ? '#16a34a' : '#94a3b8'}`,
                  borderRadius: 999, fontSize: '0.72rem', fontWeight: 700,
                  color: liveSession?.status === 'active' ? '#15803d' : '#475569',
                  marginBottom: '0.5rem',
                }}>
                  <i className={`bi ${liveSession?.status === 'active' ? 'bi-broadcast-pin' : 'bi-clock-history'}`} />
                  {liveSession?.status === 'active' ? 'Live position' : 'Last known position'}
                </div>

                {/* Coordinates */}
                <p style={{ margin: '0 0 0.35rem', fontSize: '0.72rem', color: 'var(--cf-text-muted)', fontFamily: 'monospace' }}>
                  {liveTrackingPos.latitude.toFixed(6)}, {liveTrackingPos.longitude.toFixed(6)}
                </p>

                {/* Context: age + accuracy — the two numbers a responder needs */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem 0.85rem', marginBottom: '0.65rem' }}>
                  {liveTrackingPos.lastPingAt && (
                    <span style={{ fontSize: '0.78rem', color: 'var(--cf-text-secondary)', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <i className="bi bi-clock" style={{ color: '#64748b' }} />
                      Last known: <strong>{formatAge(liveTrackingPos.lastPingAt)}</strong>
                    </span>
                  )}
                  {liveTrackingPos.accuracy != null && (
                    <span style={{ fontSize: '0.78rem', color: 'var(--cf-text-secondary)', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <i className="bi bi-crosshair" style={{ color: '#64748b' }} />
                      <strong>±{Math.round(liveTrackingPos.accuracy)} m</strong>
                    </span>
                  )}
                </div>

                {/* Action links row */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginBottom: '0.75rem' }}>

                  {/* Open in Maps — single pin at the current/last-known position */}
                  <a
                    href={`https://www.google.com/maps?q=${liveTrackingPos.latitude},${liveTrackingPos.longitude}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontSize: '0.8rem', color: 'var(--cf-primary)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
                  >
                    <i className="bi bi-map" /> Open in Maps
                  </a>

                  {/* View Full Route — only shown when the trail has enough points
                      to form a meaningful route (MIN_TRAIL_POINTS).  Uses
                      buildRouteUrl to downsample the full locationTrail to at most
                      MAX_WAYPOINTS intermediate points before building the URL, so
                      the link stays within what Google Maps accepts for free.      */}
                  {(() => {
                    const routeUrl = buildRouteUrl(liveTrackingPos.trail, liveTrackingPos);
                    return routeUrl ? (
                      <a
                        href={routeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          fontSize: '0.8rem', fontWeight: 600,
                          color: '#7c3aed',
                          display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                        }}
                      >
                        <i className="bi bi-signpost-split" />
                        View Full Route
                        <span style={{ fontWeight: 400, color: 'var(--cf-text-muted)', fontSize: '0.72rem' }}>
                          (approximate path)
                        </span>
                      </a>
                    ) : null;
                  })()}

                </div>

                {/* Divider + starting-point reference */}
                {report.location?.address && (
                  <div style={{ borderTop: '1px solid var(--cf-border-light)', paddingTop: '0.65rem', marginTop: '0.1rem' }}>
                    <p style={{ margin: '0 0 0.15rem', fontSize: '0.72rem', fontWeight: 700, color: 'var(--cf-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Starting address
                    </p>
                    <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--cf-text-muted)', lineHeight: 1.5, wordBreak: 'break-word' }}>
                      {report.location.address}
                    </p>
                  </div>
                )}
              </>
            ) : (
              /* ── Static report location (no linked live session) ───────── */
              <>
                <p style={{ margin: '0 0 0.25rem', fontSize: '0.88rem', color: 'var(--cf-text)', wordBreak: 'break-word', lineHeight: 1.5 }}>
                  {report.location?.address || '—'}
                </p>

                {hasCoords && (
                  <p style={{ margin: '0 0 0.35rem', fontSize: '0.72rem', color: 'var(--cf-text-muted)', fontFamily: 'monospace' }}>
                    {report.location.latitude.toFixed(6)}, {report.location.longitude.toFixed(6)}
                  </p>
                )}

                {hasCoords && (
                  <a
                    href={`https://www.google.com/maps?q=${report.location.latitude},${report.location.longitude}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ fontSize: '0.8rem', color: 'var(--cf-primary)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
                  >
                    <i className="bi bi-map" /> Open in Maps
                  </a>
                )}
              </>
            )}
          </div>

          {/* Meta details */}
          <div className="cf-card" style={{ fontSize: '0.8125rem' }}>
            <h3 style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.75rem', color: 'var(--cf-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Details
            </h3>
            {[
              { label: 'Report ID',   value: `#${String(report._id).slice(-8).toUpperCase()}` },
              { label: 'Submitted',   value: formatDate(report.createdAt) },
              { label: 'Last updated',value: formatDate(report.updatedAt) },
              { label: 'Reporter',    value: report.reporter?.name || '—' },
              { label: 'Ack. by',     value: report.acknowledgedBy?.name || '—' },
              { label: 'Ack. at',     value: formatDate(report.acknowledgedAt) },
              { label: 'Media files', value: report.media?.length ?? 0 },
            ].map(({ label, value }) => (
              <div key={label} style={{ display: 'flex', justifyContent: 'space-between', padding: '0.4rem 0', borderBottom: '1px solid var(--cf-border-light)' }}>
                <span style={{ color: 'var(--cf-text-muted)' }}>{label}</span>
                <span style={{ fontWeight: 500, color: 'var(--cf-text)', textAlign: 'right', maxWidth: '55%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {String(value)}
                </span>
              </div>
            ))}
          </div>

        </div>{/* /col-lg-4 */}
      </div>{/* /row */}

    </DashboardLayout>
  );
}

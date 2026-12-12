/**
 * utils/gpsUtils.js
 *
 * Shared geospatial & GPS signal-processing helpers for CivicFix live tracking,
 * movement history, and route-handoff links.
 *
 * Why this exists:
 *   Raw browser/mobile GPS fixes jitter by ±8–35 m even when a person is
 *   standing completely still (multipath reflections, cold-start satellite lock,
 *   Wi-Fi/cell handover).  Plotting every raw ping directly onto a Leaflet
 *   polyline produces distorted short "hairball" lines when the resident hasn't
 *   moved at all.
 *
 * Processing pipeline (pure, deterministic, safe on legacy DB trails):
 *   1. Validate coordinates & drop NaN / out-of-range readings.
 *   2. Reject gross coarse outliers (e.g. >150 m accuracy when sharp fixes exist)
 *      and physically impossible teleport spikes (>75 m/s).
 *   3. Collapse cold-start refinement: if the initial point had coarse accuracy
 *      and a sharp fix arrives shortly after inside its uncertainty cone, adopt
 *      the sharper fix as the true starting anchor instead of drawing a false
 *      initial line segment.
 *   4. Apply an adaptive accuracy-aware stationary gate so consecutive jitter
 *      within the device's own confidence radius is not emitted as movement.
 *   5. Classify the session as `stationary` vs `moving`, compute true travelled
 *      distance, and return clean display points for Leaflet + Google Maps URLs.
 */

const EARTH_RADIUS_M = 6_371_000;

/** Minimum displacement (metres) before a point counts as real movement. */
export const MIN_MOVEMENT_METERS = 15;

/** Minimum total filtered movement (metres) to classify a session as moving. */
export const STATIONARY_DISTANCE_THRESHOLD_M = 22;

/** Maximum physically plausible speed (m/s) ≈ 270 km/h before treating as GPS jump. */
const MAX_PLAUSIBLE_SPEED_MPS = 75;

/** Accuracy above this (metres) is treated as coarse/noisy when sharp fixes exist. */
const COARSE_ACCURACY_M = 120;

/**
 * Great-circle Haversine distance in metres between two WGS-84 coordinates.
 */
export function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat  = toRad(lat2 - lat1);
  const dLng  = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Format a distance in metres as a crisp human-readable string (e.g. "180 m", "1.4 km").
 */
export function formatDistance(meters) {
  if (!Number.isFinite(meters) || meters < 1) return '0 m';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

/**
 * Classify a horizontal GPS accuracy radius (metres) into a human-readable quality badge.
 */
export function getAccuracyQuality(accuracyM) {
  if (accuracyM == null || !Number.isFinite(accuracyM)) {
    return { level: 'unknown', label: 'Unknown', color: '#64748b', bg: '#f1f5f9' };
  }
  if (accuracyM <= 18) {
    return { level: 'high', label: 'High precision', color: '#15803d', bg: '#dcfce7' };
  }
  if (accuracyM <= 50) {
    return { level: 'good', label: 'Good signal', color: '#0369a1', bg: '#e0f2fe' };
  }
  if (accuracyM <= 120) {
    return { level: 'moderate', label: 'Moderate GPS', color: '#b45309', bg: '#fef3c7' };
  }
  return { level: 'low', label: 'Low precision', color: '#b91c1c', bg: '#fee2e2' };
}

/**
 * Compute an adaptive movement noise floor between two GPS fixes.
 * Uses the larger reported accuracy (capped so wide readings still allow
 * real vehicle/walking displacement to register).
 */
export function computeNoiseFloorMeters(accA, accB) {
  const maxAcc = Math.max(
    Number.isFinite(accA) ? accA : 15,
    Number.isFinite(accB) ? accB : 15
  );
  // 0.9× reported 1σ accuracy covers typical stationary jitter while letting
  // genuine walking (~1.4 m/s → ~17 m per 12 s ping) register promptly.
  return Math.max(MIN_MOVEMENT_METERS, Math.min(maxAcc * 0.9, 45));
}

/**
 * Check whether two coordinate pairs are effectively identical (within 0.5 m).
 */
export function isSameCoord(a, b) {
  if (!a || !b) return false;
  return haversineMeters(a[0], a[1], b[0], b[1]) < 0.5;
}

/**
 * Process a raw `locationTrail` array into a clean, drift-free movement summary.
 *
 * @param {Array<{latitude:number, longitude:number, accuracy?:number, timestamp?:string|Date}>} rawTrail
 * @param {{latitude:number, longitude:number, accuracy?:number, timestamp?:string|Date}|null} [currentLocation]
 * @returns {{
 *   validPoints: Array,          // all valid raw points
 *   filteredPoints: Array,       // drift-filtered movement path
 *   isStationary: boolean,       // true when resident has not meaningfully moved
 *   anchorPoint: object | null,  // cleanest representative point when stationary
 *   totalDistanceM: number,      // total filtered path distance in metres
 *   netDisplacementM: number,    // straight-line start → end distance
 *   medianAccuracyM: number|null // typical horizontal accuracy across session
 * }}
 */
export function processLocationTrail(rawTrail = [], currentLocation = null) {
  // 1. Validate raw points
  const validPoints = (Array.isArray(rawTrail) ? rawTrail : []).filter(
    (p) =>
      p &&
      typeof p.latitude === 'number' &&
      typeof p.longitude === 'number' &&
      Number.isFinite(p.latitude) &&
      Number.isFinite(p.longitude) &&
      Math.abs(p.latitude) <= 90 &&
      Math.abs(p.longitude) <= 180
  );

  if (validPoints.length === 0) {
    const fallback =
      currentLocation &&
      Number.isFinite(currentLocation.latitude) &&
      Number.isFinite(currentLocation.longitude)
        ? currentLocation
        : null;
    return {
      validPoints:      fallback ? [fallback] : [],
      filteredPoints:   fallback ? [fallback] : [],
      isStationary:     true,
      anchorPoint:      fallback,
      totalDistanceM:   0,
      netDisplacementM: 0,
      medianAccuracyM:  fallback?.accuracy ?? null,
    };
  }

  // Median accuracy across points that report one
  const accValues = validPoints
    .map((p) => p.accuracy)
    .filter((a) => typeof a === 'number' && Number.isFinite(a) && a > 0)
    .sort((a, b) => a - b);

  const medianAccuracyM = accValues.length
    ? accValues[Math.floor(accValues.length / 2)]
    : null;

  const hasSharpFixes = accValues.some((a) => a <= 40);

  // 2. Drop gross coarse outliers if sharper fixes exist in the session
  const qualityPoints = hasSharpFixes
    ? validPoints.filter((p) => p.accuracy == null || p.accuracy <= COARSE_ACCURACY_M)
    : validPoints;

  const working = qualityPoints.length > 0 ? qualityPoints : validPoints;

  // 3. Walk points chronologically: collapse cold-start refinement, reject spikes,
  //    and apply the adaptive stationary noise gate.
  const filtered = [working[0]];

  for (let i = 1; i < working.length; i++) {
    const prev = filtered[filtered.length - 1];
    const curr = working[i];
    const dist = haversineMeters(prev.latitude, prev.longitude, curr.latitude, curr.longitude);

    // Check implied speed to filter sudden teleport glitches
    const tPrev = prev.timestamp ? new Date(prev.timestamp).getTime() : null;
    const tCurr = curr.timestamp ? new Date(curr.timestamp).getTime() : null;
    const dtSec = tPrev && tCurr ? (tCurr - tPrev) / 1000 : null;

    if (dtSec != null && dtSec > 0 && dtSec < 60 && dist > 120 && dist / dtSec > MAX_PLAUSIBLE_SPEED_MPS) {
      // Physically impossible jump within <1 min — skip outlier
      continue;
    }

    // Cold-start refinement: if we only have the starting anchor so far and the
    // new point is dramatically sharper while lying within the first fix's error
    // radius, refine the anchor rather than emitting a spurious short line.
    if (
      filtered.length === 1 &&
      prev.accuracy != null &&
      curr.accuracy != null &&
      curr.accuracy <= prev.accuracy * 0.7 &&
      dist <= Math.max(prev.accuracy * 1.25, 35)
    ) {
      filtered[0] = {
        ...curr,
        // Preserve the original session start timestamp on the refined anchor
        timestamp: prev.timestamp ?? curr.timestamp,
      };
      continue;
    }

    const noiseFloor = computeNoiseFloorMeters(prev.accuracy, curr.accuracy);

    if (dist < noiseFloor) {
      // Stationary jitter — do not emit a fake path segment.
      // If we are still on the very first anchor and this reading is sharper,
      // gently upgrade the anchor coordinates while preserving start timestamp.
      if (
        filtered.length === 1 &&
        curr.accuracy != null &&
        (prev.accuracy == null || curr.accuracy < prev.accuracy)
      ) {
        filtered[0] = {
          ...curr,
          timestamp: prev.timestamp ?? curr.timestamp,
        };
      }
      continue;
    }

    filtered.push(curr);
  }

  // 4. Compute path metrics
  let totalDistanceM = 0;
  for (let i = 1; i < filtered.length; i++) {
    totalDistanceM += haversineMeters(
      filtered[i - 1].latitude,
      filtered[i - 1].longitude,
      filtered[i].latitude,
      filtered[i].longitude
    );
  }

  const first = filtered[0];
  const last  = filtered[filtered.length - 1];
  const netDisplacementM =
    filtered.length >= 2
      ? haversineMeters(first.latitude, first.longitude, last.latitude, last.longitude)
      : 0;

  // Also check maximum excursion from the weighted centroid of all working points.
  // If every raw ping stays tightly clustered within the GPS uncertainty cone,
  // the user never actually moved even if two opposite jitter swings crossed the gate.
  const avgLat = working.reduce((s, p) => s + p.latitude, 0) / working.length;
  const avgLng = working.reduce((s, p) => s + p.longitude, 0) / working.length;
  const maxExcursionM = working.reduce(
    (max, p) => Math.max(max, haversineMeters(avgLat, avgLng, p.latitude, p.longitude)),
    0
  );

  const stationaryRadiusM = Math.max(
    STATIONARY_DISTANCE_THRESHOLD_M,
    Math.min((medianAccuracyM ?? 16) * 1.35, 50)
  );

  const isStationary =
    filtered.length < 2 ||
    (totalDistanceM < STATIONARY_DISTANCE_THRESHOLD_M && maxExcursionM <= stationaryRadiusM) ||
    (filtered.length === 2 && netDisplacementM < stationaryRadiusM && maxExcursionM <= stationaryRadiusM);

  // Pick the cleanest anchor point when stationary: prefer the sharpest recent
  // fix (highest precision) so the marker sits as close as possible to reality.
  let anchorPoint = filtered[filtered.length - 1];
  if (isStationary) {
    const sortedBySharpness = [...working].sort((a, b) => {
      const accA = a.accuracy ?? 9999;
      const accB = b.accuracy ?? 9999;
      if (Math.abs(accA - accB) > 3) return accA - accB;
      // Tie-breaker: prefer most recent fix
      const tA = a.timestamp ? new Date(a.timestamp).getTime() : 0;
      const tB = b.timestamp ? new Date(b.timestamp).getTime() : 0;
      return tB - tA;
    });
    anchorPoint = {
      ...sortedBySharpness[0],
      // Keep the latest timestamp on current view while preserving sharp coords
      timestamp: working[working.length - 1].timestamp ?? sortedBySharpness[0].timestamp,
    };
  }

  return {
    validPoints,
    filteredPoints: isStationary ? [anchorPoint] : filtered,
    isStationary,
    anchorPoint,
    totalDistanceM:   isStationary ? 0 : totalDistanceM,
    netDisplacementM: isStationary ? 0 : netDisplacementM,
    medianAccuracyM,
  };
}


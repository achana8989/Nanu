const { Driver } = require('../models');

/**
 * Haversine distance in km between two lat/lng points.
 */
function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Estimate fare for a trip.
 * Returns { base, distanceFee, timeFee, total, distance, duration }
 */
function calculateFare({ pickupLat, pickupLng, destLat, destLng, fareConfig, surgeMultiplier = 1, vehicleType = 'motorbike' }) {
  const distance = haversine(pickupLat, pickupLng, destLat, destLng);
  const duration = distance * 4; // rough estimate: 15 km/h avg in Zebilla

  const vm = fareConfig.vehicleMultipliers?.[vehicleType] || 1;
  const base = fareConfig.baseFare * vm;
  const distanceFee = fareConfig.perKm * distance * vm;
  const timeFee = fareConfig.perMinute * duration * vm;
  const subtotal = base + distanceFee + timeFee;
  const total = Math.max(fareConfig.minFare, subtotal * surgeMultiplier);

  return {
    base: +base.toFixed(2),
    distanceFee: +distanceFee.toFixed(2),
    timeFee: +timeFee.toFixed(2),
    total: +total.toFixed(2),
    distance: +distance.toFixed(2),
    duration: Math.round(duration),
    surgeMultiplier,
    currency: 'GHS',
  };
}

/**
 * Find drivers within `maxDistance` metres of a point.
 */
async function findNearbyDrivers(lng, lat, maxDistance = 5000) {
  return Driver.find({
    isOnline: true,
    isBusy: false,
    status: 'approved',
    location: {
      $near: {
        $geometry: { type: 'Point', coordinates: [lng, lat] },
        $maxDistance: maxDistance,
      },
    },
  }).limit(10);
}

/**
 * Calculate surge multiplier based on current driver utilisation.
 * If >surgeThreshold fraction of online drivers are busy → apply surge.
 */
async function calculateSurge(fareConfig) {
  const online = await Driver.countDocuments({ isOnline: true, status: 'approved' });
  if (!online) return 1;
  const busy = await Driver.countDocuments({ isOnline: true, isBusy: true, status: 'approved' });
  const utilisation = busy / online;
  return utilisation >= (fareConfig?.surgeThreshold || 0.7)
    ? fareConfig?.surgeMultiplier || 1.5
    : 1;
}

module.exports = { haversine, calculateFare, findNearbyDrivers, calculateSurge };

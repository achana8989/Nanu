const { Driver, Ride, FareConfig } = require('../models');
const { calculateFare, findNearbyDrivers, calculateSurge } = require('../utils/fare');
const { sendSMS } = require('../utils/sms');

const activeRides = new Map();     // rideId → rideData
const driverSockets = new Map();   // driverId → socketId
const userSockets = new Map();     // userId → socketId

function setupSocketHandlers(io) {
  io.use(async (socket, next) => {
    const token = socket.handshake.auth.token;
    if (!token) return next(new Error('Authentication error'));
    try {
      const jwt = require('jsonwebtoken');
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.user = decoded;
      next();
    } catch {
      next(new Error('Authentication error'));
    }
  });

  io.on('connection', (socket) => {
    const { id: userId, role } = socket.user;
    console.log(`[Socket] ${role} ${userId} connected: ${socket.id}`);

    if (role === 'driver') driverSockets.set(userId, socket.id);
    if (role === 'user') userSockets.set(userId, socket.id);

    // ── Driver: update location ──────────────────────────────────────────────
    socket.on('driver:updateLocation', async ({ lat, lng, heading }) => {
      await Driver.findByIdAndUpdate(userId, {
        location: { type: 'Point', coordinates: [lng, lat] },
        heading: heading || 0,
      });
      // Broadcast to admin dashboard
      io.to('admin_room').emit('dashboard:driverMoved', { driverId: userId, lat, lng, heading });

      // If driver has active ride, notify rider
      for (const [rideId, ride] of activeRides) {
        if (ride.driverId === userId) {
          const riderSocketId = userSockets.get(ride.riderId);
          if (riderSocketId) {
            io.to(riderSocketId).emit('ride:driverLocation', { lat, lng, heading });
          }
        }
      }
    });

    // ── Driver: go online/offline ────────────────────────────────────────────
    socket.on('driver:setOnline', async ({ online }) => {
      await Driver.findByIdAndUpdate(userId, { isOnline: online });
      io.to('admin_room').emit('dashboard:driverStatus', { driverId: userId, online });
    });

    // ── Rider: request ride ──────────────────────────────────────────────────
    socket.on('ride:request', async (data) => {
      const { pickupLat, pickupLng, pickupAddress, destLat, destLng, destAddress, paymentMethod } = data;

      try {
        const fareConfig = await FareConfig.findOne({ isActive: true });
        const drivers = await findNearbyDrivers(pickupLng, pickupLat, 5000);

        if (!drivers.length) {
          return socket.emit('ride:noDrivers', { message: 'No Candoo drivers available nearby. Try again shortly.' });
        }

        const surge = await calculateSurge(fareConfig);
        const fare = calculateFare({ pickupLat, pickupLng, destLat, destLng, fareConfig, surgeMultiplier: surge });

        const ride = await Ride.create({
          rider: userId,
          status: 'searching',
          pickup: { address: pickupAddress, coordinates: [pickupLng, pickupLat] },
          destination: { address: destAddress, coordinates: [destLng, destLat] },
          estimatedFare: fare.total,
          distance: fare.distance,
          duration: fare.duration,
          surgeMultiplier: surge,
          paymentMethod,
        });

        activeRides.set(ride._id.toString(), { riderId: userId, driverId: null, status: 'searching' });
        socket.emit('ride:created', { rideId: ride._id, estimatedFare: fare, surge });

        // Broadcast ride request to nearby drivers
        for (const driver of drivers.slice(0, 5)) {
          const driverSocketId = driverSockets.get(driver._id.toString());
          if (driverSocketId) {
            io.to(driverSocketId).emit('ride:newRequest', {
              rideId: ride._id,
              pickupAddress,
              destAddress,
              pickupLat, pickupLng,
              estimatedFare: fare.total,
              distance: fare.distance,
              paymentMethod,
              riderName: data.riderName || 'Rider',
              riderRating: data.riderRating || 5.0,
            });
          }
        }

        // Auto-cancel if no driver accepts in 2 minutes
        setTimeout(async () => {
          const current = activeRides.get(ride._id.toString());
          if (current && current.status === 'searching') {
            await Ride.findByIdAndUpdate(ride._id, { status: 'cancelled', cancelledBy: 'system', cancelReason: 'No driver found' });
            activeRides.delete(ride._id.toString());
            socket.emit('ride:cancelled', { reason: 'No driver accepted your request. Please try again.' });
          }
        }, 120_000);

        io.to('admin_room').emit('dashboard:newRide', { rideId: ride._id, pickupLat, pickupLng, destLat, destLng });
      } catch (err) {
        socket.emit('ride:error', { message: 'Failed to request ride' });
        console.error('[ride:request]', err);
      }
    });

    // ── Driver: accept ride ──────────────────────────────────────────────────
    socket.on('ride:accept', async ({ rideId }) => {
      const ride = await Ride.findById(rideId).populate('rider', 'name phone rating');
      if (!ride || ride.status !== 'searching') return;

      const driver = await Driver.findByIdAndUpdate(userId, { isBusy: true }, { new: true });

      await Ride.findByIdAndUpdate(rideId, { driver: userId, status: 'accepted' });
      activeRides.set(rideId, { riderId: ride.rider._id.toString(), driverId: userId, status: 'accepted' });

      const riderSocketId = userSockets.get(ride.rider._id.toString());
      if (riderSocketId) {
        io.to(riderSocketId).emit('ride:driverAccepted', {
          driverId: userId,
          driverName: driver.name,
          driverPhone: driver.phone,
          driverRating: driver.rating,
          vehicleType: driver.vehicleType,
          vehicleNumber: driver.vehicleNumber,
          vehicleColor: driver.vehicleColor,
          eta: '5 mins',
        });
      }
      socket.emit('ride:acceptConfirmed', {
        rideId,
        riderName: ride.rider.name,
        riderPhone: ride.rider.phone,
        pickupAddress: ride.pickup.address,
        destAddress: ride.destination.address,
        estimatedFare: ride.estimatedFare,
      });
      io.to('admin_room').emit('dashboard:rideAccepted', { rideId, driverId: userId });
    });

    // ── Driver: arrived at pickup ────────────────────────────────────────────
    socket.on('ride:arrived', async ({ rideId }) => {
      await Ride.findByIdAndUpdate(rideId, { status: 'arriving' });
      const rideState = activeRides.get(rideId);
      if (rideState) {
        const riderSocketId = userSockets.get(rideState.riderId);
        if (riderSocketId) io.to(riderSocketId).emit('ride:driverArrived', { rideId });
      }
    });

    // ── Driver: start ride ───────────────────────────────────────────────────
    socket.on('ride:start', async ({ rideId }) => {
      await Ride.findByIdAndUpdate(rideId, { status: 'ongoing', startedAt: new Date() });
      const rideState = activeRides.get(rideId);
      if (rideState) {
        rideState.status = 'ongoing';
        const riderSocketId = userSockets.get(rideState.riderId);
        if (riderSocketId) io.to(riderSocketId).emit('ride:started', { rideId });
      }
      io.to('admin_room').emit('dashboard:rideStarted', { rideId });
    });

    // ── Driver: complete ride ────────────────────────────────────────────────
    socket.on('ride:complete', async ({ rideId, finalFare }) => {
      const ride = await Ride.findByIdAndUpdate(rideId,
        { status: 'completed', actualFare: finalFare, completedAt: new Date(), paymentStatus: 'paid' },
        { new: true }
      );
      await Driver.findByIdAndUpdate(userId, {
        isBusy: false,
        $inc: { totalRides: 1, totalEarnings: finalFare * 0.8 },
      });
      activeRides.delete(rideId);
      const rideState = activeRides.get(rideId);
      if (rideState) {
        const riderSocketId = userSockets.get(rideState.riderId);
        if (riderSocketId) io.to(riderSocketId).emit('ride:completed', { rideId, finalFare });
      }
      socket.emit('ride:completedConfirmed', { rideId, earned: finalFare * 0.8 });
      io.to('admin_room').emit('dashboard:rideCompleted', { rideId, fare: finalFare });
    });

    // ── Cancellation ─────────────────────────────────────────────────────────
    socket.on('ride:cancel', async ({ rideId, reason }) => {
      const ride = await Ride.findById(rideId);
      if (!ride) return;

      await Ride.findByIdAndUpdate(rideId, {
        status: 'cancelled',
        cancelReason: reason,
        cancelledBy: role,
      });

      if (role === 'driver') await Driver.findByIdAndUpdate(userId, { isBusy: false });
      activeRides.delete(rideId);

      const rideState = activeRides.get(rideId);
      if (rideState) {
        const otherSocketId = role === 'driver'
          ? userSockets.get(rideState.riderId)
          : driverSockets.get(rideState.driverId);
        if (otherSocketId) io.to(otherSocketId).emit('ride:cancelledByOther', { rideId, reason });
      }
      io.to('admin_room').emit('dashboard:rideCancelled', { rideId });
    });

    // ── In-app chat ───────────────────────────────────────────────────────────
    socket.on('chat:message', ({ rideId, message, senderType }) => {
      const rideState = activeRides.get(rideId);
      if (!rideState) return;
      const targetSocketId = senderType === 'driver'
        ? userSockets.get(rideState.riderId)
        : driverSockets.get(rideState.driverId);
      if (targetSocketId) {
        io.to(targetSocketId).emit('chat:message', { rideId, message, senderType, timestamp: new Date() });
      }
    });

    // ── SOS button ────────────────────────────────────────────────────────────
    socket.on('ride:sos', async ({ rideId, lat, lng }) => {
      await Ride.findByIdAndUpdate(rideId, { sosActivated: true });
      io.to('admin_room').emit('dashboard:sos', { rideId, userId, role, lat, lng, timestamp: new Date() });
      socket.emit('sos:acknowledged', { message: 'Emergency services have been notified. Stay calm.' });
    });

    // ── Admin joins room ──────────────────────────────────────────────────────
    socket.on('admin:join', () => {
      if (role === 'admin' || role === 'superadmin') socket.join('admin_room');
    });

    // ── Disconnect ────────────────────────────────────────────────────────────
    socket.on('disconnect', async () => {
      if (role === 'driver') {
        driverSockets.delete(userId);
        await Driver.findByIdAndUpdate(userId, { isOnline: false, socketId: null });
      }
      if (role === 'user') userSockets.delete(userId);
    });
  });

  return io;
}

module.exports = { setupSocketHandlers };

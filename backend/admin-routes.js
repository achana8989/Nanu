const express = require('express');
const { User, Driver, Ride, FareConfig, Complaint, Admin } = require('../models');
const { requireRole } = require('../middleware/auth');
const router = express.Router();

// ── Analytics overview ────────────────────────────────────────────────────────
router.get('/analytics', requireRole(['admin', 'superadmin']), async (req, res) => {
  const now = new Date();
  const today = new Date(now.setHours(0, 0, 0, 0));
  const week = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const month = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [
    totalUsers, newUsersToday, totalDrivers, activeDrivers,
    totalRides, ridesToday, ridesThisWeek, ridesThisMonth,
    revenueToday, revenueWeek, revenueMonth,
    completedRides, cancelledRides,
  ] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ createdAt: { $gte: today } }),
    Driver.countDocuments({ status: 'approved' }),
    Driver.countDocuments({ isOnline: true, status: 'approved' }),
    Ride.countDocuments(),
    Ride.countDocuments({ createdAt: { $gte: today } }),
    Ride.countDocuments({ createdAt: { $gte: week } }),
    Ride.countDocuments({ createdAt: { $gte: month } }),
    Ride.aggregate([{ $match: { createdAt: { $gte: today }, status: 'completed' } }, { $group: { _id: null, total: { $sum: '$actualFare' } } }]),
    Ride.aggregate([{ $match: { createdAt: { $gte: week }, status: 'completed' } }, { $group: { _id: null, total: { $sum: '$actualFare' } } }]),
    Ride.aggregate([{ $match: { createdAt: { $gte: month }, status: 'completed' } }, { $group: { _id: null, total: { $sum: '$actualFare' } } }]),
    Ride.countDocuments({ status: 'completed' }),
    Ride.countDocuments({ status: 'cancelled' }),
  ]);

  res.json({
    users: { total: totalUsers, newToday: newUsersToday },
    drivers: { total: totalDrivers, active: activeDrivers },
    rides: { total: totalRides, today: ridesToday, thisWeek: ridesThisWeek, thisMonth: ridesThisMonth, completed: completedRides, cancelled: cancelledRides },
    revenue: {
      today: revenueToday[0]?.total || 0,
      thisWeek: revenueWeek[0]?.total || 0,
      thisMonth: revenueMonth[0]?.total || 0,
    },
  });
});

// ── Rides per day (last 14 days) ───────────────────────────────────────────────
router.get('/analytics/rides-chart', requireRole(['admin', 'superadmin']), async (req, res) => {
  const days = parseInt(req.query.days) || 14;
  const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const data = await Ride.aggregate([
    { $match: { createdAt: { $gte: from } } },
    { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 }, revenue: { $sum: '$actualFare' } } },
    { $sort: { _id: 1 } },
  ]);
  res.json(data);
});

// ── Live rides ────────────────────────────────────────────────────────────────
router.get('/rides/live', requireRole(['admin', 'superadmin']), async (req, res) => {
  const rides = await Ride.find({ status: { $in: ['searching', 'accepted', 'arriving', 'ongoing'] } })
    .populate('rider', 'name phone')
    .populate('driver', 'name phone vehicleType vehicleNumber location')
    .sort('-createdAt')
    .limit(50);
  res.json(rides);
});

// ── Driver management ─────────────────────────────────────────────────────────
router.get('/drivers', requireRole(['admin', 'superadmin']), async (req, res) => {
  const { status, page = 1, limit = 20, q } = req.query;
  const filter = {};
  if (status) filter.status = status;
  if (q) filter.$or = [{ name: new RegExp(q, 'i') }, { phone: new RegExp(q, 'i') }, { vehicleNumber: new RegExp(q, 'i') }];
  const drivers = await Driver.find(filter).sort('-createdAt').skip((page - 1) * limit).limit(+limit);
  const total = await Driver.countDocuments(filter);
  res.json({ drivers, total, page: +page, pages: Math.ceil(total / limit) });
});

router.patch('/drivers/:id/status', requireRole(['admin', 'superadmin']), async (req, res) => {
  const { status, reason } = req.body;
  const driver = await Driver.findByIdAndUpdate(req.params.id, { status }, { new: true });
  if (!driver) return res.status(404).json({ error: 'Driver not found' });
  // TODO: notify driver via SMS/push
  res.json(driver);
});

// ── User management ───────────────────────────────────────────────────────────
router.get('/users', requireRole(['admin', 'superadmin']), async (req, res) => {
  const { page = 1, limit = 20, q } = req.query;
  const filter = {};
  if (q) filter.$or = [{ name: new RegExp(q, 'i') }, { phone: new RegExp(q, 'i') }];
  const users = await User.find(filter).sort('-createdAt').skip((page - 1) * limit).limit(+limit);
  const total = await User.countDocuments(filter);
  res.json({ users, total });
});

// ── Fare configuration ────────────────────────────────────────────────────────
router.get('/fare-config', requireRole(['admin', 'superadmin']), async (req, res) => {
  const config = await FareConfig.findOne({ isActive: true });
  res.json(config);
});

router.put('/fare-config', requireRole(['superadmin']), async (req, res) => {
  const config = await FareConfig.findOneAndUpdate(
    { isActive: true },
    { ...req.body, updatedBy: req.user.id },
    { upsert: true, new: true }
  );
  res.json(config);
});

// ── Complaints ────────────────────────────────────────────────────────────────
router.get('/complaints', requireRole(['admin', 'superadmin']), async (req, res) => {
  const { status, page = 1, limit = 20 } = req.query;
  const filter = status ? { status } : {};
  const complaints = await Complaint.find(filter).sort('-createdAt').skip((page - 1) * limit).limit(+limit);
  const total = await Complaint.countDocuments(filter);
  res.json({ complaints, total });
});

router.patch('/complaints/:id', requireRole(['admin', 'superadmin']), async (req, res) => {
  const complaint = await Complaint.findByIdAndUpdate(
    req.params.id,
    { ...req.body, resolvedBy: req.user.id },
    { new: true }
  );
  res.json(complaint);
});

module.exports = router;

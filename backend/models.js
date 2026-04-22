const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// ─── User Model ───────────────────────────────────────────────────────────────
const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  phone: { type: String, required: true, unique: true, trim: true },
  email: { type: String, trim: true, lowercase: true },
  avatar: String,
  otp: String,
  otpExpiry: Date,
  isVerified: { type: Boolean, default: false },
  isActive: { type: Boolean, default: true },
  deviceToken: String,
  location: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: [Number],
  },
  rating: { type: Number, default: 5.0, min: 1, max: 5 },
  totalRides: { type: Number, default: 0 },
  wallet: { type: Number, default: 0 },
  preferredPayment: { type: String, enum: ['cash', 'momo_mtn', 'momo_vodafone', 'momo_airteltigo'], default: 'cash' },
}, { timestamps: true });
userSchema.index({ location: '2dsphere' });

// ─── Driver Model ─────────────────────────────────────────────────────────────
const driverSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  phone: { type: String, required: true, unique: true },
  email: String,
  avatar: String,
  otp: String,
  otpExpiry: Date,
  isVerified: { type: Boolean, default: false },
  isOnline: { type: Boolean, default: false },
  isBusy: { type: Boolean, default: false },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'suspended'], default: 'pending' },
  vehicleType: { type: String, enum: ['motorbike', 'tricycle'], required: true },
  vehicleNumber: { type: String, required: true },
  vehicleColor: String,
  licenseNumber: { type: String, required: true },
  idType: { type: String, enum: ['ghana_card', 'passport', 'voter_id'] },
  idNumber: String,
  idImageUrl: String,
  location: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: [Number],
  },
  heading: { type: Number, default: 0 },
  rating: { type: Number, default: 5.0, min: 1, max: 5 },
  totalRides: { type: Number, default: 0 },
  totalEarnings: { type: Number, default: 0 },
  deviceToken: String,
  socketId: String,
  bankAccount: String,
  momoNumber: String,
  momoProvider: String,
}, { timestamps: true });
driverSchema.index({ location: '2dsphere' });

// ─── Ride Model ───────────────────────────────────────────────────────────────
const rideSchema = new mongoose.Schema({
  rider: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  driver: { type: mongoose.Schema.Types.ObjectId, ref: 'Driver' },
  status: {
    type: String,
    enum: ['searching', 'accepted', 'arriving', 'ongoing', 'completed', 'cancelled'],
    default: 'searching',
  },
  pickup: {
    address: { type: String, required: true },
    coordinates: { type: [Number], required: true },
  },
  destination: {
    address: { type: String, required: true },
    coordinates: { type: [Number], required: true },
  },
  distance: Number,            // km
  duration: Number,            // minutes
  estimatedFare: Number,       // GHS
  actualFare: Number,          // GHS
  surgeMultiplier: { type: Number, default: 1.0 },
  paymentMethod: { type: String, enum: ['cash', 'momo_mtn', 'momo_vodafone', 'momo_airteltigo'], default: 'cash' },
  paymentStatus: { type: String, enum: ['pending', 'paid', 'failed'], default: 'pending' },
  driverRating: { type: Number, min: 1, max: 5 },
  riderRating: { type: Number, min: 1, max: 5 },
  driverComment: String,
  riderComment: String,
  cancelReason: String,
  cancelledBy: { type: String, enum: ['rider', 'driver', 'system'] },
  route: [[Number]],           // array of [lng, lat] waypoints
  startedAt: Date,
  completedAt: Date,
  sosActivated: { type: Boolean, default: false },
}, { timestamps: true });
rideSchema.index({ createdAt: -1 });
rideSchema.index({ rider: 1, createdAt: -1 });
rideSchema.index({ driver: 1, createdAt: -1 });

// ─── Fare Config Model ────────────────────────────────────────────────────────
const fareConfigSchema = new mongoose.Schema({
  baseFare: { type: Number, default: 2.0 },         // GHS
  perKm: { type: Number, default: 1.5 },            // GHS/km
  perMinute: { type: Number, default: 0.2 },        // GHS/min
  minFare: { type: Number, default: 3.0 },          // GHS
  surgeThreshold: { type: Number, default: 0.7 },   // 70% driver utilisation
  surgeMultiplier: { type: Number, default: 1.5 },
  cancelFee: { type: Number, default: 1.0 },
  driverCommission: { type: Number, default: 0.8 }, // 80% goes to driver
  vehicleMultipliers: {
    motorbike: { type: Number, default: 1.0 },
    tricycle: { type: Number, default: 1.3 },
  },
  isActive: { type: Boolean, default: true },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
}, { timestamps: true });

// ─── Admin Model ──────────────────────────────────────────────────────────────
const adminSchema = new mongoose.Schema({
  name: String,
  email: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['superadmin', 'admin', 'support'], default: 'admin' },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });
adminSchema.methods.comparePassword = async function (pw) {
  return bcrypt.compare(pw, this.passwordHash);
};
adminSchema.pre('save', async function () {
  if (this.isModified('passwordHash')) {
    this.passwordHash = await bcrypt.hash(this.passwordHash, 12);
  }
});

// ─── Complaint Model ──────────────────────────────────────────────────────────
const complaintSchema = new mongoose.Schema({
  ride: { type: mongoose.Schema.Types.ObjectId, ref: 'Ride' },
  reportedBy: { type: mongoose.Schema.Types.ObjectId },
  reportedByType: { type: String, enum: ['user', 'driver'] },
  against: { type: mongoose.Schema.Types.ObjectId },
  againstType: { type: String, enum: ['user', 'driver'] },
  category: { type: String, enum: ['safety', 'payment', 'behavior', 'route', 'app_issue', 'other'] },
  description: String,
  status: { type: String, enum: ['open', 'reviewing', 'resolved', 'closed'], default: 'open' },
  resolution: String,
  resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
}, { timestamps: true });

module.exports = {
  User: mongoose.model('User', userSchema),
  Driver: mongoose.model('Driver', driverSchema),
  Ride: mongoose.model('Ride', rideSchema),
  FareConfig: mongoose.model('FareConfig', fareConfigSchema),
  Admin: mongoose.model('Admin', adminSchema),
  Complaint: mongoose.model('Complaint', complaintSchema),
};

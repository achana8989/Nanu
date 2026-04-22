const express = require('express');
const jwt = require('jsonwebtoken');
const { User, Driver, Admin } = require('../models');
const { sendOTP } = require('../utils/sms');
const router = express.Router();

const generateOTP = () => Math.floor(100000 + Math.random() * 900000).toString();
const signToken = (id, role) => jwt.sign({ id, role }, process.env.JWT_SECRET, { expiresIn: '30d' });

// ── User/Driver: request OTP ─────────────────────────────────────────────────
router.post('/otp/request', async (req, res) => {
  try {
    const { phone, role = 'user' } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number required' });

    const otp = generateOTP();
    const otpExpiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    const Model = role === 'driver' ? Driver : User;
    await Model.findOneAndUpdate(
      { phone },
      { otp, otpExpiry },
      { upsert: true, new: true }
    );

    await sendOTP(phone, otp);

    // In dev mode, return OTP for testing
    const devResponse = process.env.NODE_ENV === 'development' ? { otp } : {};
    res.json({ message: 'OTP sent successfully', ...devResponse });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── User/Driver: verify OTP & login ─────────────────────────────────────────
router.post('/otp/verify', async (req, res) => {
  try {
    const { phone, otp, role = 'user', name } = req.body;
    const Model = role === 'driver' ? Driver : User;

    const record = await Model.findOne({ phone });
    if (!record) return res.status(404).json({ error: 'Phone not found' });
    if (record.otp !== otp) return res.status(400).json({ error: 'Invalid OTP' });
    if (record.otpExpiry < new Date()) return res.status(400).json({ error: 'OTP expired' });

    const update = { otp: null, otpExpiry: null, isVerified: true };
    if (name && !record.name) update.name = name;
    const updated = await Model.findByIdAndUpdate(record._id, update, { new: true }).select('-otp -otpExpiry');

    const token = signToken(updated._id, role);
    res.json({ token, user: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Driver: complete registration ────────────────────────────────────────────
router.post('/driver/register', async (req, res) => {
  try {
    const { phone, name, vehicleType, vehicleNumber, vehicleColor, licenseNumber, idType, idNumber } = req.body;
    const driver = await Driver.findOneAndUpdate(
      { phone },
      { name, vehicleType, vehicleNumber, vehicleColor, licenseNumber, idType, idNumber, status: 'pending' },
      { new: true }
    );
    if (!driver) return res.status(404).json({ error: 'Driver not found. Request OTP first.' });
    res.json({ message: 'Registration submitted. Awaiting admin approval.', driver });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Admin login ───────────────────────────────────────────────────────────────
router.post('/admin/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const admin = await Admin.findOne({ email, isActive: true });
    if (!admin) return res.status(401).json({ error: 'Invalid credentials' });
    const valid = await admin.comparePassword(password);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
    const token = signToken(admin._id, admin.role);
    res.json({ token, admin: { id: admin._id, name: admin.name, email: admin.email, role: admin.role } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

const express = require("express");
const mongoose = require("mongoose");
const app = express();
const cors = require("cors");
const Zone = require("./models/Zone");
const ENV = require("./config/env");
const { connectMongo } = require("./config/db");
const bookingRouter = require("./routes/book");
const { reserveRouter, startReservationCron } = require("./routes/reserve");
const Reservation = require("./models/Reservation"); // Import Reservation model

// ================== CORS CONFIGURATION ==================
// In development: allow all origins. In production: use CORS_ORIGIN env var
const corsOptions = ENV.CORS_ORIGIN
  ? {
    origin: ENV.CORS_ORIGIN.split(",").map((s) => s.trim()),
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }
  : {
    origin: true, // Allow all origins in development
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  };

app.use(cors(corsOptions));
console.log("🔒 CORS configured:", ENV.CORS_ORIGIN ? `allowed origins: ${ENV.CORS_ORIGIN}` : "all origins allowed (dev mode)");

app.use(express.json());

// ================== REQUEST LOGGING MIDDLEWARE ==================
app.use((req, res, next) => {
  console.log(`📨 [${new Date().toISOString()}] ${req.method} ${req.path}`, {
    origin: req.get('origin'),
    userAgent: req.get('user-agent')?.substring(0, 50),
  });
  next();
});

// ================== HEALTH CHECK ENDPOINT ==================
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    database: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
  });
});

// ================== DB CONNECT ==================
connectMongo()
  .then(() => {
    // 🔥 Start cron jobs ONLY after DB connects
    // Legacy Prebooking cron removed

    startReservationCron();
    console.log("📅 Reservation expiry cron started");
  })
  .catch((err) => {
    console.error("❌ Mongo connection error:", err);
    process.exit(1);
  });

// ================== ROUTES ==================
// Mount booking router
app.use("/api/book", bookingRouter);

// ================== GET ZONES (must come before reserveRouter) ==================
// ================== GET ZONES (must come before reserveRouter) ==================
app.get("/", async (req, res) => {
  try {
    // 1. Fetch Zones
    const zones = await Zone.find({ isActive: true }).sort({ name: 1 }).lean();

    // 2. Fetch ALL Active Reservations (Only for active zones to optimize? Or just all active)
    const activeReservations = await Reservation.find({
      status: { $in: ["active", "booked", "reserved"] },
    }).lean();

    const now = new Date();

    const response = zones.map((zone) => {
      // Filter reservations for this zone
      const zoneRes = activeReservations.filter(r => r.zoneId.toString() === zone._id.toString());

      // Strict Status-Based Counting
      // "reserved" & "parked" => HOLD capacity (Hard Booking)
      // "booked" => Soft Intent (Does not reduce availability)
      const reservedCount = zoneRes.filter(r => ["reserved", "parked"].includes(r.status)).length;
      const prebookedCount = zoneRes.filter(r => r.status === "booked").length;

      // Available = Capacity - (Reserved + Parked)
      // Prebooked does NOT reduce availability until arrival
      const dynamicAvailable = Math.max(0, (zone.capacity || 0) - reservedCount);

      return {
        _id: zone._id,
        name: zone.name || "Unnamed Zone",
        polygon: zone.polygon || [],

        // Return explicit counts
        capacity: zone.capacity || 0,
        available: dynamicAvailable,

        // Computed stats
        reserved: reservedCount,
        prebooked: prebookedCount,
      };
    });

    res.json(response);
  } catch (err) {
    console.error("❌ GET / ERROR:", err);
    res.status(500).json({ message: "Server error", error: err.message });
  }
});

// Mount reserve router after zones endpoint
app.use("/", reserveRouter);

// ================== START SERVER ==================
const PORT = ENV.PORT || 5000;

// Start server immediately (don't wait for DB connection)
app.listen(PORT, () => {
  console.log(`🚀 Backend server listening on http://localhost:${PORT}`);
  console.log(`📡 Health check available at: http://localhost:${PORT}/health`);
  console.log(`📍 Zones API available at: http://localhost:${PORT}/`);
});

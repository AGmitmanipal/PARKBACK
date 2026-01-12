const express = require("express");
const mongoose = require("mongoose");
const cron = require("node-cron");

const Reservation = require("../models/Reservation");
const Zone = require("../models/Zone");

const router = express.Router();

let cronStarted = false;

function startReservationCron() {
  if (cronStarted) return;
  cronStarted = true;

  // ================= CRON JOB =================
  // Runs every minute to auto-expire reservations
  cron.schedule("* * * * *", async () => {
    const now = new Date();

    try {
      // Find active/booked/reserved/parked reservations that have expired
      const expiredList = await Reservation.find({
        status: { $in: ["active", "booked", "reserved", "parked"] },
        toTime: { $lt: now }
      });

      if (expiredList.length > 0) {
        console.log(`♻️ Found ${expiredList.length} expired reservations. Processing cleanup...`);

        // 1. Mark as expired
        await Reservation.updateMany(
          { _id: { $in: expiredList.map(r => r._id) } },
          { $set: { status: "expired" } }
        );

        // Note: We no longer update Zone.available here; availability is computed dynamically.
      }

    } catch (err) {
      console.error("❌ Cron error:", err);
    }
  });
}

// ================= GET USER BOOKINGS =================
router.get("/reserve/book", async (req, res) => {
  const userId = req.query.userId || req.query.email;

  if (!userId) {
    return res.status(400).json({ message: "userId required" });
  }

  try {
    const bookings = await Reservation.find({ userId }).sort({ toTime: -1 });
    const detailed = await Promise.all(bookings.map(async b => {
      const z = await Zone.findById(b.zoneId).select("name");
      return {
        ...b.toObject(),
        zoneName: z ? z.name : "Unknown Zone"
      };
    }));
    res.json(detailed);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to load bookings" });
  }
});

// ================= MAKE RESERVATION (TIME-SLOT BASED) =================
router.post("/reserve", async (req, res) => {
  const { userId, zoneId, fromTime, toTime } = req.body;

  if (!userId || !zoneId || !fromTime || !toTime) {
    return res.status(400).json({ message: "Missing required fields" });
  }

  const start = new Date(fromTime);
  const end = new Date(toTime);

  if (start >= end) {
    return res.status(400).json({ message: "Invalid time range" });
  }

  // STRICT VALIDATION: Check for past time
  // "Same minute as current time -> block" (as requested)
  // We compare raw milliseconds.
  if (start.getTime() <= Date.now()) {
    return res.status(400).json({
      message: "Cannot book or reserve past time. Please select a future time."
    });
  }

  try {
    // 1. Get Zone Capacity
    const zone = await Zone.findById(zoneId);
    if (!zone) return res.status(404).json({ message: "Zone not found" });

    // 0. ANTI-CLASH & AUTO-CONVERSION (Refined)
    // Check if user ALREADY has an active reservation
    const existing = await Reservation.findOne({
      userId,
      zoneId,
      status: { $in: ["active", "booked", "reserved", "parked"] }
    });

    // Determine intent: Accessing NOW vs Future
    const isAccessingNow = start.getTime() <= (Date.now() + 5 * 60000);

    if (existing) {
      const isParkNow = isAccessingNow;
      const overlapsOwn = (existing.fromTime < end) && (existing.toTime > start);

      if (overlapsOwn && isParkNow) {
        // ARRIVAL CONVERSION LOGIC
        // If user is "booked" (Soft) and arriving (Now), try to convert to "reserved" (Hard)
        if (existing.status === "booked") {
          // CRITICAL: Check Real-time Availability BEFORE converting
          const currentHardCount = await Reservation.countDocuments({
            zoneId,
            status: { $in: ["reserved", "parked"] },
            $and: [{ fromTime: { $lt: end } }, { toTime: { $gt: start } }]
          });

          const liveAvailable = (zone.capacity || 0) - currentHardCount;

          if (liveAvailable <= 0) {
            return res.status(409).json({ message: "Zone full. Please wait or try later." });
          }

          // Space found -> Convert to Reserved
          existing.status = "reserved";
          existing.parkedAt = new Date();
          await existing.save();

          return res.json({
            message: "Welcome! Booking activated.",
            reservationId: existing._id,
            status: "reserved"
          });
        }

        // If already reserved/parked, just return success
        if (["reserved", "parked"].includes(existing.status)) {
          return res.json({
            message: "Welcome back!",
            reservationId: existing._id,
            status: existing.status
          });
        }
      }

      if (overlapsOwn) {
        return res.status(409).json({ message: "You already have an active reservation." });
      }
    }

    // 2. CAPACITY CHECK (The "Clash" Fix)
    // Only enforced if we are creating a HARD reservation ("reserved" / "parked")
    // "booked" (Soft) does NOT check capacity (or checks only if you want to limit overbooking, but prompt says 'Prebooking never blocks')

    // Determine initial status
    const initialStatus = isAccessingNow ? "reserved" : "booked";

    if (initialStatus === "reserved") {
      // HARD CHECK: Count only hard bookings
      const hardOverlapCount = await Reservation.countDocuments({
        zoneId: zoneId,
        status: { $in: ["active", "reserved", "parked"] },
        $and: [
          { fromTime: { $lt: end } },
          { toTime: { $gt: start } }
        ]
      });

      if (hardOverlapCount >= zone.capacity) {
        return res.status(409).json({ message: "Zone is actively full. Cannot reserve now." });
      }
    }
    // Else if "booked", we skip strict capacity check (Soft Limit)

    const newReservation = new Reservation({
      userId,
      zoneId,
      fromTime: start,
      toTime: end,
      status: initialStatus
    });

    await newReservation.save();

    res.json({
      message: "Reservation Successful",
      reservationId: newReservation._id,
      status: initialStatus
    });

  } catch (err) {
    console.error("Reservation Error:", err);
    res.status(500).json({ message: "Server Error" });
  }
});

// ================= CANCEL RESERVATION =================
router.delete("/reserve/:id", async (req, res) => {
  try {
    const r = await Reservation.findById(req.params.id);
    if (!r) return res.status(404).json({ message: "Reservation not found" });

    r.status = "cancelled";
    await r.save();

    // No need to increment Zone.available

    res.json({ message: "Cancelled successfully" });
  } catch (err) {
    res.status(500).json({ message: "Cancel failed" });
  }
});

module.exports = { reserveRouter: router, startReservationCron };

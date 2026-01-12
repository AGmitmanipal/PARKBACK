const mongoose = require("mongoose");
const ENV = require("./env");

/**
 * Connect to MongoDB database
 * MONGODB_URI should include database name: mongodb://host:port/parkingappDB
 * Collections used:
 * - parkingzones: Zone documents
 * - reservations: Reservation documents (Mongoose pluralizes "Reservation" model name)
 * - prebookings: PreBooking documents (Mongoose pluralizes "PreBooking" model name)
 */
async function connectMongo() {
  // 0 = disconnected, 1 = connected, 2 = connecting, 3 = disconnecting
  if (mongoose.connection.readyState === 1) {
    console.log("✅ MongoDB already connected to database:", mongoose.connection.db.databaseName);
    return;
  }
  if (mongoose.connection.readyState === 2) return;

  // DEBUG: Log the actual MONGODB_URI value (mask password for security)
  const uriForLog = ENV.MONGODB_URI.replace(/:([^:@]+)@/, ':***@'); // Mask password
  console.log("🔍 DEBUG: Connecting with MONGODB_URI:", uriForLog);
  console.log("🔍 DEBUG: MONGODB_URI length:", ENV.MONGODB_URI.length);
  console.log("🔍 DEBUG: MONGODB_URI type:", typeof ENV.MONGODB_URI);

  await mongoose.connect(ENV.MONGODB_URI);
  const dbName = mongoose.connection.db.databaseName;
  console.log("✅ MongoDB connected to database:", dbName);
  
  // Verify expected collections exist
  const collections = await mongoose.connection.db.listCollections().toArray();
  const collectionNames = collections.map(c => c.name);
  console.log("📋 Collections available:", collectionNames.join(", "));
  
  // Verify critical collections exist
  if (!collectionNames.includes("parkingzones")) {
    console.warn("⚠️ Warning: 'parkingzones' collection not found in database:", dbName);
  }
  if (!collectionNames.includes("reservations")) {
    console.warn("⚠️ Warning: 'reservations' collection not found in database:", dbName);
  }
}

module.exports = { connectMongo };



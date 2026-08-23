import mongoose from "mongoose";
import dotenv from "dotenv-defaults";

dotenv.config();

const db = mongoose.connection;
const mongoUrl =
  process.env.MONGODB_URI?.trim() || process.env.MONGO_URL?.trim();
const retryDelayMs = 5000;
let retryTimer = null;

const scheduleReconnect = () => {
  if (retryTimer || !mongoUrl) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connectDatabase();
  }, retryDelayMs);
  retryTimer.unref?.();
};

export const connectDatabase = async () => {
  if (!mongoUrl) {
    console.error(
      "MongoDB is not configured. Set MONGODB_URI (preferred) or MONGO_URL."
    );
    return;
  }
  if (db.readyState === 1 || db.readyState === 2) return;

  try {
    await mongoose.connect(mongoUrl, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      serverSelectionTimeoutMS: 10000,
    });
    console.log("MongoDB connection created");
  } catch (error) {
    console.error(
      `MongoDB connection failed (${error?.code || error?.name || "unknown"}); retrying in ${retryDelayMs / 1000}s.`
    );
    scheduleReconnect();
  }
};

db.on("error", () => {
  console.error("MongoDB connection error");
});

db.on("disconnected", () => {
  console.warn("MongoDB disconnected; scheduling reconnect");
  scheduleReconnect();
});

connectDatabase();

export default db;

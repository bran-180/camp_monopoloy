import http from "http";
import express from "express";
import dotenv from "dotenv";
import morgan from "morgan";
import path from "path";
import cors from "cors";
import { Server } from "socket.io";

import db from "./backend/src/mongo.js";
import apiRouter from "./backend/src/api.js";
import socket from "./backend/src/socket.js";

dotenv.config();

const { PORT, WEB_DOMAIN } = process.env;
const port = PORT || 2022;
const app = express();
const server = http.createServer(app);
const socketOrigins = [
  `http://localhost:${port}`,
  "http://localhost:3000",
  ...(WEB_DOMAIN
    ? [`https://${WEB_DOMAIN}`, `http://${WEB_DOMAIN}`]
    : []),
];
const io = new Server(server, {
  cors: {
    origin: WEB_DOMAIN ? socketOrigins : true,
    methods: ["GET", "POST"],
  },
});

const getDatabaseStatus = () => {
  const connected = db.readyState === 1;
  const topologyType = db.getClient?.()?.topology?.description?.type || "Unknown";
  const transactionsSupported =
    topologyType === "ReplicaSetWithPrimary" || topologyType === "Sharded";

  return { connected, topologyType, transactionsSupported };
};

app.use(express.json());
app.use(cors());
app.use(morgan("dev"));
app.use(express.static(path.join(process.cwd(), "frontend/build")));
app.use((request, response, next) => {
  request.io = io;
  next();
});

app.get("/api/health", (req, res) => {
  const database = getDatabaseStatus();
  const healthy = database.connected && database.transactionsSupported;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "unavailable",
    database,
    message: !database.connected
      ? "MongoDB is not connected"
      : !database.transactionsSupported
        ? "MongoDB must be a replica set or sharded cluster because game operations use transactions"
        : undefined,
  });
});

app.use(
  "/api",
  (req, res, next) => {
    if (db.readyState !== 1) {
      return res.status(503).json({
        error: "database_unavailable",
        message: "The backend is running, but MongoDB is not connected yet.",
      });
    }
    return next();
  },
  apiRouter
);

app.get("/*", (req, res) => {
  res.sendFile(path.join(process.cwd(), "frontend/build", "index.html"));
});

socket(io);

db.on("open", () => {
  const database = getDatabaseStatus();
  console.log(`MongoDB connected (${database.topologyType})`);
  if (!database.transactionsSupported) {
    console.error(
      "MongoDB transactions are unavailable. Use Atlas or the replica-set Docker Compose service."
    );
  }
});

server.listen(port, () => {
  console.log(`App listening at http://localhost:${port}`);
});

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import express from "express";
import mongoose from "mongoose";
import dotenv from "dotenv-defaults";

import apiRouter from "./api.js";
import { RESET_SCOPE_OPTIONS, resetGameData } from "./initdata.js";
import User from "../models/user.js";
import Team from "../models/team.js";
import Land from "../models/land.js";
import Resource from "../models/resource.js";
import Pair from "../models/pair.js";
import Broadcast from "../models/broadcast.js";

dotenv.config();

const RUN_INTEGRATION_TESTS = process.env.RUN_INTEGRATION_TESTS === "1";
const TEST_DATABASE_PREFIX = "camp_monopoly_codex_e2e_";
const TEST_PASSWORD = "codex-e2e-temporary-password";
const ALL_SCOPES = RESET_SCOPE_OPTIONS.map(({ id }) => id);

const buildTestMongoUri = () => {
  const sourceUri = process.env.MONGODB_URI || process.env.MONGO_URL;
  const databaseName = process.env.TEST_DB_NAME;
  if (!sourceUri) throw new Error("MONGODB_URI or MONGO_URL is required");
  if (!databaseName?.startsWith(TEST_DATABASE_PREFIX)) {
    throw new Error(`TEST_DB_NAME must start with ${TEST_DATABASE_PREFIX}`);
  }
  if (!/^camp_monopoly_codex_e2e_[a-z0-9_]+$/i.test(databaseName)) {
    throw new Error("TEST_DB_NAME contains unsafe characters");
  }

  const uri = new URL(sourceUri);
  uri.pathname = `/${databaseName}`;
  return { databaseName, uri: uri.toString() };
};

const integrationTest = RUN_INTEGRATION_TESTS ? test : test.skip;

integrationTest("local game API integration matrix", async (t) => {
  const { databaseName, uri } = buildTestMongoUri();
  let server;
  let baseUrl;
  const tokens = {};
  const emitted = [];

  const request = async (path, { method = "GET", token, body, timeout = 8000 } = {}) => {
    const response = await fetch(`${baseUrl}/api${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const text = await response.text();
    let data = text;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        // Some legacy endpoints intentionally return plain text.
      }
    }
    return { status: response.status, data };
  };

  const login = async (username) => {
    const response = await request("/login", {
      method: "POST",
      body: { username, password: TEST_PASSWORD },
    });
    assert.equal(response.status, 200);
    assert.equal(response.data.username, username);
    assert.ok(response.data.token);
    tokens[username.toLowerCase()] = response.data.token;
  };

  const resetData = async (scopes = ALL_SCOPES) => {
    await resetGameData(scopes);
  };

  await mongoose.connect(uri, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    serverSelectionTimeoutMS: 10000,
  });
  assert.equal(mongoose.connection.name, databaseName);

  try {
    await resetGameData(ALL_SCOPES, { includeUsers: true });
    const users = await User.find();
    for (const user of users) {
      user.password = TEST_PASSWORD;
      await user.save();
    }

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.io = {
        room: {},
        emit: (event, payload) => emitted.push({ event, payload }),
      };
      next();
    });
    app.use("/api", apiRouter);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${address.port}`;

    await t.test("initial data, login, and role permissions", async () => {
      for (const username of ["admin", "NPC", "team01", "team09"]) {
        await login(username);
      }

      const failedLogin = await request("/login", {
        method: "POST",
        body: { username: "admin", password: "incorrect" },
      });
      assert.equal(failedLogin.status, 200);
      assert.equal(failedLogin.data.username, "");

      const noToken = await request("/team");
      assert.equal(noToken.status, 401);
      const npcTeams = await request("/team", { token: tokens.npc });
      assert.equal(npcTeams.status, 200);
      assert.equal(npcTeams.data.length, 9);

      const ownTeam = await request("/team/1", { token: tokens.team01 });
      assert.equal(ownTeam.status, 200);
      assert.equal(ownTeam.data.id, 1);
      const otherTeam = await request("/team/2", { token: tokens.team01 });
      assert.equal(otherTeam.status, 403);
      const operatorDenied = await request("/add", {
        method: "POST",
        token: tokens.team01,
        body: { id: 1, dollar: 1000 },
      });
      assert.equal(operatorDenied.status, 403);

      const lands = await request("/land");
      assert.equal(lands.status, 200);
      assert.equal(lands.data.length, 37);
      const events = await request("/allEvents");
      assert.equal(events.status, 200);
      assert.deepEqual(events.data.map(({ id }) => id), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    await t.test("NPC cash, bank, Bitcoin, transfer, and validation flows", async () => {
      await resetData(["teams", "resources", "gameState"]);

      let result = await request("/add", {
        method: "POST",
        token: tokens.npc,
        body: { id: 1, dollar: 5000 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Team.findOne({ id: 1 })).money, 45000);

      result = await request("/bankTransfer", {
        method: "POST",
        token: tokens.npc,
        body: { targetTeam: 1, dollar: 5000 },
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.money, 40000);
      assert.equal(result.data.bank, 5000);

      result = await request("/bankTransfer", {
        method: "POST",
        token: tokens.npc,
        body: { targetTeam: 1, dollar: -2000 },
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.money, 42000);
      assert.equal(result.data.bank, 3000);

      result = await request("/bankControl", {
        method: "POST",
        token: tokens.npc,
        body: { targetTeam: 1, dollar: 1000 },
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.bank, 4000);
      assert.equal((await request("/bankControl", {
        method: "POST",
        token: tokens.npc,
        body: { targetTeam: 1, dollar: -5000 },
      })).status, 400);

      result = await request("/sellResource", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, resourceId: 0, number: 2, mode: 1 },
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.quantity, 2);
      assert.equal(result.data.money, 22000);

      result = await request("/sellResource", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, resourceId: 0, number: 1, mode: 0 },
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.quantity, 1);
      assert.equal(result.data.money, 32000);

      result = await request("/controlResource", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, resourceId: 0, number: 3, mode: 1 },
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.quantity, 4);
      assert.equal((await request("/controlResource", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, resourceId: 0, number: 5, mode: 0 },
      })).status, 400);

      await Team.updateMany({}, { money: 40000 });
      result = await request("/transfer", {
        method: "POST",
        token: tokens.npc,
        body: { from: 1, to: 2, IsEstate: false, dollar: 5000 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Team.findOne({ id: 1 })).money, 35000);
      assert.equal((await Team.findOne({ id: 2 })).money, 45000);
      result = await request("/transfer?from=1&to=2&IsEstate=false&dollar=1000", {
        token: tokens.npc,
      });
      assert.equal(result.status, 200);
      assert.deepEqual(result.data, { from: 34000, to: 46000 });
      assert.equal((await request("/transfer?from=1&to=2&IsEstate=false&dollar=1000")).status, 401);
      assert.equal((await request("/transfer", {
        method: "POST",
        token: tokens.npc,
        body: { from: 1, to: 2, IsEstate: false, dollar: -1000 },
      })).status, 400);
      assert.equal((await request("/transfer", {
        method: "POST",
        token: tokens.npc,
        body: { from: 1, to: 1, IsEstate: false, dollar: 1000 },
      })).status, 403);
    });

    await t.test("NPC ordinary and linked large-property lifecycle", async () => {
      await resetData(["teams", "lands"]);
      await Team.updateOne({ id: 1 }, { money: 200000 });

      let result = await request("/property/purchase", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 2 },
      });
      assert.equal(result.status, 200);
      let land = await Land.findOne({ id: 2 });
      assert.equal(land.owner, 1);
      assert.equal(land.level, 1);
      assert.equal((await request("/property/purchase", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 2, landId: 2 },
      })).status, 409);

      result = await request("/property/upgrade", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 2 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Land.findOne({ id: 2 })).level, 2);
      result = await request("/property/demolish", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 2 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Land.findOne({ id: 2 })).level, 1);

      result = await request("/property/purchase", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 13, development: "Hotel" },
      });
      assert.equal(result.status, 200);
      assert.deepEqual(result.data.landIds, [13, 14]);
      let linked = await Land.find({ id: { $in: [13, 14] } }).sort({ id: 1 });
      assert.deepEqual(linked.map(({ owner }) => owner), [1, 1]);
      assert.deepEqual(linked.map(({ development }) => development), ["Hotel", "Hotel"]);

      result = await request("/property/upgrade", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 14 },
      });
      assert.equal(result.status, 200);
      linked = await Land.find({ id: { $in: [13, 14] } }).sort({ id: 1 });
      assert.deepEqual(linked.map(({ level }) => level), [2, 2]);
      result = await request("/property/demolish", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 13 },
      });
      assert.equal(result.status, 200);
      linked = await Land.find({ id: { $in: [13, 14] } }).sort({ id: 1 });
      assert.deepEqual(linked.map(({ level }) => level), [1, 1]);

      await Team.updateOne({ id: 2 }, { money: 200000 });
      result = await request("/property/purchase", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 2, landId: 26, development: "Park" },
      });
      assert.equal(result.status, 200);
      assert.equal((await request("/property/upgrade", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 2, landId: 27 },
      })).status, 400);
    });

    await t.test("NPC 2026 card monetary outcomes use existing cash and transfer operations", async () => {
      await resetData(["teams"]);

      for (const dollar of [-5000, -3000, 6767, 6000]) {
        const result = await request("/add", {
          method: "POST",
          token: tokens.npc,
          body: { id: 1, dollar },
        });
        assert.equal(result.status, 200);
      }
      assert.equal((await Team.findOne({ id: 1 })).money, 44767);

      const transfers = [
        { from: 2, to: 1, dollar: 2000 }, // 國稅局
        { from: 3, to: 1, dollar: 5000 }, // ㄅ 級分
        { from: 4, to: 5, dollar: 6000 }, // 咪兔：以 3,000 過路費為例，支付兩倍
        { from: 6, to: 7, dollar: 1500 }, // 老熟人：以 3,000 過路費為例，支付一半
        { from: 8, to: 9, dollar: 2500 }, // 待罪羔羊：由指定隊伍代付
      ];
      for (const body of transfers) {
        const result = await request("/transfer", {
          method: "POST",
          token: tokens.npc,
          body: { ...body, IsEstate: false },
        });
        assert.equal(result.status, 200);
      }
      assert.equal((await Team.findOne({ id: 1 })).money, 51767);
      assert.equal((await Team.findOne({ id: 2 })).money, 38000);
      assert.equal((await Team.findOne({ id: 3 })).money, 35000);
      assert.equal((await Team.findOne({ id: 4 })).money, 34000);
      assert.equal((await Team.findOne({ id: 5 })).money, 46000);
      assert.equal((await Team.findOne({ id: 6 })).money, 38500);
      assert.equal((await Team.findOne({ id: 7 })).money, 41500);
      assert.equal((await Team.findOne({ id: 8 })).money, 37500);
      assert.equal((await Team.findOne({ id: 9 })).money, 42500);

      await Team.updateOne({ id: 1 }, { money: 48000 });
      await Team.updateOne({ id: 2 }, { money: 10000 });
      await Team.updateOne({ id: 3 }, { money: 12000 });
      for (const body of [
        { id: 1, dollar: -12000 },
        { id: 2, dollar: 6000 },
        { id: 3, dollar: 6000 },
      ]) {
        const result = await request("/add", {
          method: "POST",
          token: tokens.npc,
          body,
        });
        assert.equal(result.status, 200);
      }
      assert.equal((await Team.findOne({ id: 1 })).money, 36000);
      assert.equal((await Team.findOne({ id: 2 })).money, 16000);
      assert.equal((await Team.findOne({ id: 3 })).money, 18000);
    });

    await t.test("legacy hidden special-operation endpoints remain stable", async () => {
      await resetData(["teams", "lands", "notifications"]);
      await Team.updateMany({}, { money: 40000 });

      let result = await request("/rob", {
        method: "POST",
        token: tokens.npc,
        body: { id: 1 },
      });
      assert.equal(result.status, 200);
      assert.equal(result.data.building, null);

      result = await request("/tape", { method: "POST", token: tokens.npc, body: {} });
      assert.equal(result.status, 200);
      assert.equal(await Team.countDocuments({ money: 35000 }), 9);

      await request("/ownership", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 2, level: 1 },
      });
      result = await request("/goldenFruit", {
        method: "POST",
        token: tokens.npc,
        body: { building: 2 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Land.findOne({ id: 2 })).owner, 0);
      assert.ok((await Team.findOne({ id: 1 })).money > 35000);

      await request("/ownership", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 2, landId: 3, level: 1 },
      });
      await Team.updateOne({ id: 2 }, { money: 1000 });
      result = await request("/rob", {
        method: "POST",
        token: tokens.npc,
        body: { id: 1 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Land.findOne({ id: 3 })).owner, 1);

      result = await request("/equility", {
        method: "POST",
        token: tokens.npc,
        body: { id: 2 },
      });
      assert.equal(result.status, 200);

      await request("/ownership", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 4, level: 1 },
      });
      await request("/ownership", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1, landId: 7, level: 1 },
      });
      await Team.updateMany({ id: { $in: [1, 2] } }, { money: 100000 });
      result = await request("/aquire", {
        method: "POST",
        token: tokens.npc,
        body: { land: (await Land.findOne({ id: 4 })).name, teamId: 2 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Land.findOne({ id: 4 })).owner, 2);
      result = await request("/exchange", {
        method: "POST",
        token: tokens.npc,
        body: {
          land: (await Land.findOne({ id: 4 })).name,
          otherLand: (await Land.findOne({ id: 7 })).name,
          teamId: 2,
          otherTeamId: 1,
        },
      });
      assert.equal(result.status, 200);
      assert.equal((await Land.findOne({ id: 4 })).owner, 1);
      assert.equal((await Land.findOne({ id: 7 })).owner, 2);

      result = await request("/shipRepair", {
        method: "POST",
        token: tokens.npc,
        body: { teamId: 1 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Team.findOne({ id: 1 })).dice, 2);
    });

    await t.test("Admin settings, announcements, reset, and permissions", async () => {
      await resetData();

      let result = await request("/updateResourcePrice", {
        method: "POST",
        token: tokens.npc,
        body: { resourceId: 0, price: 12000 },
      });
      assert.equal(result.status, 403);
      result = await request("/updateResourcePrice", {
        method: "POST",
        token: tokens.admin,
        body: { resourceId: 0, price: 12000 },
      });
      assert.equal(result.status, 200);
      assert.equal((await Resource.findOne({ id: 0 })).price, 12000);

      await Team.updateMany({}, { bank: 10000 });
      result = await request("/interest", {
        method: "POST",
        token: tokens.admin,
        body: { rate: 1.1 },
      });
      assert.equal(result.status, 200);
      assert.equal(await Team.countDocuments({ bank: 11000 }), 9);
      assert.equal((await Pair.findOne({ key: "bankInterestRate" })).value, 1.1);

      result = await request("/broadcast", {
        method: "POST",
        token: tokens.npc,
        body: { title: "E2E", description: "announcement", level: 1 },
      });
      assert.equal(result.status, 200);
      assert.equal(await Broadcast.countDocuments({ title: "E2E" }), 1);
      const announcement = await Broadcast.findOne({ title: "E2E" });
      assert.equal((await request(`/broadcast/${announcement.createdAt}`, {
        method: "DELETE",
        token: tokens.npc,
      })).status, 403);
      assert.equal((await request(`/broadcast/${announcement.createdAt}`, {
        method: "DELETE",
        token: tokens.admin,
      })).status, 200);
      assert.equal(await Broadcast.countDocuments({ title: "E2E" }), 0);

      await Team.updateOne({ id: 1 }, { money: 123 });
      result = await request("/reset", {
        method: "POST",
        token: tokens.admin,
        body: { scopes: ["teams"], adminPassword: "incorrect" },
      });
      assert.equal(result.status, 403);
      assert.equal((await Team.findOne({ id: 1 })).money, 123);
      result = await request("/reset", {
        method: "POST",
        token: tokens.admin,
        body: { scopes: ["teams"], adminPassword: TEST_PASSWORD },
      });
      assert.equal(result.status, 200);
      assert.equal((await Team.findOne({ id: 1 })).money, 40000);
    });

    await t.test("every major-event selection and branch executes through the API", async () => {
      const selections = [
        { id: 1 },
        { id: 2 },
        { id: 3 },
        { id: 4 },
        { id: 5 },
        { id: 6, branch: "labor" },
        { id: 6, branch: "property" },
        { id: 7, branch: "market" },
        { id: 7, branch: "landlord" },
        { id: 8, branch: "maga" },
        { id: 8, branch: "revolution" },
        { id: 9 },
        { id: 10, branch: "capitalism" },
        { id: 10, branch: "communism" },
      ];

      for (const selection of selections) {
        await resetData(["teams", "lands", "resources", "events", "notifications", "gameState"]);
        await Team.updateMany({}, { bank: 10000 });
        await request("/ownership", {
          method: "POST",
          token: tokens.npc,
          body: { teamId: 1, landId: 2, level: 2 },
        });

        const result = await request("/event", {
          method: "POST",
          token: tokens.admin,
          body: { ...selection, content: `E2E event ${selection.id} ${selection.branch || "default"}` },
          timeout: 15000,
        });
        assert.equal(result.status, 200, JSON.stringify({ selection, response: result.data }));
        assert.equal(result.data.event.id, selection.id);
        assert.equal((await Pair.findOne({ key: "currentEvent" })).value, selection.id);
        assert.equal(result.data.event.description, `E2E event ${selection.id} ${selection.branch || "default"}`);
      }
    });

    assert.ok(emitted.some(({ event }) => event === "broadcast"));
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState === 1) {
      assert.equal(mongoose.connection.name, databaseName);
      assert.ok(databaseName.startsWith(TEST_DATABASE_PREFIX));
      await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
  }
});

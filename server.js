const express = require("express");
const cors = require("cors");
const { MongoClient } = require("mongodb");
require("dotenv").config();

const { Gateway, Wallets } = require('fabric-network');
const path = require('path');
const fs = require('fs');

async function connectFabric() {
  const ccpPath = path.resolve(__dirname, 'connection-org1.json');
  const ccp = JSON.parse(fs.readFileSync(ccpPath, 'utf8'));

  const walletPath = path.join(__dirname, 'wallet');
  const wallet = await Wallets.newFileSystemWallet(walletPath);

  const identity = await wallet.get('appUser');
  if (!identity) {
    throw new Error('appUser tidak ditemukan di wallet');
  }

  const gateway = new Gateway();
  await gateway.connect(ccp, {
    wallet,
    identity: 'appUser',
    discovery: { enabled: false }
  });

  const network = await gateway.getNetwork('mychannel');
  const contract = network.getContract('saf');

  return { gateway, contract };
}

const app = express();

// 🔥 CORS SUPER AMAN (ALLOW SEMUA)
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  next();
});

app.use(cors());
app.use(express.json());
const uri = process.env.MONGO_URI;
const client = new MongoClient(uri);

let db;

async function connectDB() {
  await client.connect();
  db = client.db("saf_db");
  console.log("MongoDB Connected");
}
connectDB();

app.get("/", (req, res) => {
  res.send("SAF API WSL 🚀");
});

app.listen(3000, () => {
  console.log("Server running on port 3000");
});
app.post("/batch", async (req, res) => {
  try {
    const data = req.body;

    const result = await db.collection("batches").insertOne({
      batch_id: data.batch_id,
      origin: data.origin,
      production_date: new Date(),
      initial_volume: data.initial_volume,
      created_at: new Date()
    });

    res.json({ message: "Batch created", result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/test-fabric", async (req, res) => {
  try {
    const { contract, gateway } = await connectFabric();

    const result = await contract.evaluateTransaction("GetAllBatches");

    await gateway.disconnect();

    res.json({
      message: "Fabric connected",
      data: result.toString()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// =======================
// 🔥 PRODUCTION
// =======================
app.post("/production", async (req, res) => {
  try {
    const { batch_id, Vi, Vn, Vk, loss_percent } = req.body;

    const L = Vi * loss_percent;
    const pi = L * (Vi / (Vi + Vn));
    const pn = L * (Vn / (Vi + Vn));

    const data = {
      batch_id,
      production: {
        Vi,
        Vn,
        Vk,
        loss: { L, pi, pn }
      },
      created_at: new Date()
    };

    // 🔥 SIMPAN KE MONGODB
    await db.collection("batches").updateOne(
      { batch_id },
      { $set: data },
      { upsert: true }
    );

    // 🔥 CONNECT KE FABRIC
    const { contract, gateway } = await connectFabric();

    // 🔥 KIRIM KE BLOCKCHAIN
    await contract.submitTransaction(
      "CreateBatch",
      batch_id,
      JSON.stringify(data)
    );

    await gateway.disconnect();

    res.json({
      message: "Production + Blockchain success",
      data
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// =======================
// 🔥 LOADING
// =======================
app.post("/loading", async (req, res) => {
  try {
    const { batch_id, Vship_in } = req.body;

    const batch = await db.collection("batches").findOne({ batch_id });

    const Vload = batch.production.Vi;
    const Lload = Vload - Vship_in;

    const pi_load = Lload * (batch.production.Vi / Vload);
    const pn_load = Lload * (batch.production.Vn / Vload);

    const result = {
      Vload,
      Vship_in,
      Lload,
      pi_load,
      pn_load,
      Vi_ship_in: batch.production.Vi - pi_load,
      Vn_ship_in: batch.production.Vn - pn_load
    };

    await db.collection("batches").updateOne(
      { batch_id },
      { $set: { loading: result } }
    );
const { contract, gateway } = await connectFabric();

    await contract.submitTransaction(
      "UpdateLoading",
      batch_id,
      JSON.stringify(result)
    );

    await gateway.disconnect();

    res.json({ message: "Loading + Blockchain success", result });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});


// =======================
// 🔥 SHIPPING
// =======================
app.post("/shipping", async (req, res) => {
  try {
    const { batch_id, Vship_out } = req.body;

    const batch = await db.collection("batches").findOne({ batch_id });

    const Vship_in = batch.loading.Vship_in;
    const Lship = Vship_in - Vship_out;

    const pi_ship = Lship * (batch.loading.Vi_ship_in / Vship_in);
    const pn_ship = Lship * (batch.loading.Vn_ship_in / Vship_in);

    const result = {
      Vship_out,
      Lship,
      pi_ship,
      pn_ship,
      Vi_ship_out: batch.loading.Vi_ship_in - pi_ship,
      Vn_ship_out: batch.loading.Vn_ship_in - pn_ship
    };

    await db.collection("batches").updateOne(
      { batch_id },
      { $set: { shipping: result } }
    );
 // 🔥 Blockchain
    const { contract, gateway } = await connectFabric();

    await contract.submitTransaction(
      "UpdateShipping",
      batch_id,
      JSON.stringify(result)
    );

    await gateway.disconnect();

    res.json({ message: "Shipping + Blockchain success", result });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});


// =======================
// 🔥 TERMINAL
// =======================
app.post("/terminal", async (req, res) => {
  try {
    const { batch_id, Vterm_prev, Vterm_now } = req.body;

    const batch = await db.collection("batches").findOne({ batch_id });

    const Vterm_in = Vterm_now - Vterm_prev;
    const Vship_out = batch.shipping.Vship_out;

    const Lterm = Vship_out - Vterm_in;

    const pi_term =
      (batch.shipping.Vi_ship_out * Lterm) / Vship_out;

    const pn_term =
      (batch.shipping.Vn_ship_out * Lterm) / Vship_out;

    const result = {
      Vterm_prev,
      Vterm_now,
      Vterm_in,
      Lterm,
      pi_term,
      pn_term,
      Vi_term_in: batch.shipping.Vi_ship_out - pi_term,
      Vn_term_in: batch.shipping.Vn_ship_out - pn_term
    };

    await db.collection("batches").updateOne(
      { batch_id },
      {
        $set: {
          terminal: result,
          remaining_volume: Vterm_now   // 🔥 FIX UTAMA
        }
      }
    );

// 🔥 Blockchain
    const { contract, gateway } = await connectFabric();

    await contract.submitTransaction(
      "UpdateTerminal",
      batch_id,
      JSON.stringify(result)
    );

    await gateway.disconnect();

    res.json({ message: "Terminal + Blockchain success", result });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =======================
// 🔥 FUELING (FIFO)
// =======================
app.post("/fueling", async (req, res) => {
  try {
    const { volume } = req.body;

    let remaining = volume;
    let allocations = [];

    const batches = await db.collection("batches")
      .find({ remaining_volume: { $gt: 0 } })
      .sort({ created_at: 1 })
      .toArray();

    for (let batch of batches) {
      if (remaining <= 0) break;

      let take = Math.min(batch.remaining_volume, remaining);

      await db.collection("batches").updateOne(
        { _id: batch._id },
        { $inc: { remaining_volume: -take } }
      );

      allocations.push({
        batch_id: batch.batch_id,
        allocated_volume: take
      });

      remaining -= take;
    }

    await db.collection("fueling").insertOne({
      total_volume: volume,
      allocations,
      created_at: new Date()
    });
    // 🔥 Blockchain (multi-batch FIFO 🔥🔥🔥)
    const { contract, gateway } = await connectFabric();

    await contract.submitTransaction(
      "RecordFueling",
      JSON.stringify(fuelingData)
    );

    await gateway.disconnect();

    res.json({
      message: "Fueling + Blockchain success",
      allocations
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

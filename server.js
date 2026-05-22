const express = require("express");
const cors = require("cors");
const { MongoClient } = require("mongodb");
require("dotenv").config();

const crypto = require('crypto');
const FabricCAServices = require('fabric-ca-client');
const { Gateway, Wallets } = require('fabric-network');
async function buildWallet(Wallets, walletPath) {
  let wallet;
  if (walletPath) {
    wallet = await Wallets.newFileSystemWallet(walletPath);
  } else {
    wallet = await Wallets.newInMemoryWallet();
  }
  return wallet;
}
const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');

const ORG_MAPPING = {
  'Org1MSP': 'Pertamina Patra Niaga',
  'Org2MSP': 'Auditor ISCC'
}

const USER_ROLES = {
  'Production': 'Production',
  'Loading':    'Loading',
  'Shipping':   'Shipping',
  'Terminal':   'Terminal',
  'Aviation Fuel Business':    'Aviation Fuel Business',
  'Auditor':             'Auditor ISCC'
}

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

app.listen(3001, () => {
  console.log("Server running on port 3000");
});

// =======================
// 📦 BATCH
// =======================
app.post("/batch", async (req, res) => {
  try {
    const { batch_id, origin } = req.body;

    const result = await db.collection("batches").insertOne({
      batch_id,
      origin,
      created_at: new Date(),

      production: null,
      loading: null,
      shipping: null,
      terminal: null,

      remaining_volume: 0
    });

    res.json({ message: "Batch created", result });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =======================
// 🔧 TEST FABRIC
// =======================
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
app.post("/production", authenticateUser, authorizeRole('Production'), async (req, res) => {
  try {
    console.log("📥 Request masuk:", req.body);

    const {
      batch_id,
      Vf,
      Vi,
      Vn,
      Vk,
      production_location,
      production_datetime,
      HV,
      pathway,
      feedstock_supplier,
      feedstock_origin,
      type_of_feedstock,
      feedstock_volume,
      feedstock_receiving_date,
      feedstock_emission
    } = req.body;
  // 🔥 VALIDASI
    if (!batch_id || !Vi || !Vn || !HV || !pathway) {
      return res.status(400).json({ error: "Data tidak lengkap" });
    }
    let emissionFactor;
    if (type_of_feedstock === 'Used Cooking Oil' &&  pathway === 'HEFA') {
      emissionFactor = 13.9;
    } else if (type_of_feedstock === 'Used Cooking Oil' && pathway === 'Co-processing') {
      emissionFactor = 16.7;
    } else {
      return res.status(400).json({ error: `Pathway '${pathway}' tidak dikenali` });
    }
    // Hitung SAF Emission sesuai formula: Vn x (984,561/1294716) x HV x 1000 x 13,9
    const SAF_emission = Vn * (984.561 / 1294716) * HV *1000 * emissionFactor;

    const productionDoc = {
      batch_id,
      production: {
      Vf,
      Vi,
      Vn,
      Vk,
      production_datetime: production_datetime || new Date().toISOString(),
      SAF_emission,
      production_location,
      HV,
      pathway
      },
      feedstock: {
        supplier: feedstock_supplier,
        origin: feedstock_origin,
        type: type_of_feedstock,
        volume: feedstock_volume,
        receiving_date: feedstock_receiving_date,
        emission: feedstock_emission
      },
      created_at: new Date()
    };

    console.log("Insert ke MongoDB:", JSON.stringify(productionDoc));

    const mongoResult = await db.collection("batches").updateOne(
      { batch_id },
      { $set: productionDoc },
      { upsert: true }
    );

    console.log("✅ MongoDB result:", JSON.stringify(mongoResult));

    // 🔥 CONNECT KE FABRIC
    const { contract, gateway } = await connectFabric();

    // 🔥 KIRIM KE BLOCKCHAIN
    await contract.submitTransaction(
      "CreateBatch",
      batch_id,
      JSON.stringify(productionDoc)
    );

    await gateway.disconnect();

    res.json({
      message: "Production + Blockchain success",
      data: productionDoc
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// =======================
// 🔥 LOADING
// =======================
app.post("/loading", authenticateUser, authorizeRole('Loading'), async (req, res) => {
  try {
    const { batch_id, Vload, Vship_in, loading_datetime } = req.body;

    const batch = await db.collection("batches").findOne({ batch_id });

    const Vi = batch.production.Vi;
    const Vn = batch.production.Vn;
    const HV = batch.production.HV;
    const Lload = Vload - Vship_in;

    const pi_load = (batch.production.Vi * Lload / Vload);
    const pn_load = (batch.production.Vn * Lload / Vload);

    const Vi_ship_in = batch.production.Vi - pi_load;
    const Vn_ship_in = Vn - pn_load;

    const SAF_emission = Vn_ship_in * (984.561 / 1294716) * HV *1000 * 13.9;

    const result = {
      Vload,
      Vship_in,
      Lload,
      pi_load,
      pn_load,
      Vi_ship_in,
      Vn_ship_in,
      loading_datetime: loading_datetime || new Date().toISOString(),
      SAF_emission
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
app.post("/shipping", authenticateUser, authorizeRole('Shipping'), async (req, res) => {
  try {
    const {
      batch_id,
      Vship_out,
      shipment_id,
      transportation_type,
      shipping_datetime
    } = req.body;

    const batch = await db.collection("batches").findOne({ batch_id });

    const Vship_in = batch.loading.Vship_in;
    const HV = batch.production.HV;
    const Lship = Vship_in - Vship_out;

    const pi_ship = (batch.loading.Vi_ship_in * Lship / Vship_in);
    const pn_ship = (batch.loading.Vn_ship_in * Lship / Vship_in);
    const Vi_ship_out = batch.loading.Vi_ship_in - pi_ship;
    const Vn_ship_out = batch.loading.Vn_ship_in - pn_ship;

    const SAF_emission = Vn_ship_out * (984.561 / 1294716) * HV * 1000 * 13.9;

    const result = {
      Vship_out,
      Lship,
      pi_ship,
      pn_ship,
      Vi_ship_out,
      Vn_ship_out,
      shipment_id,
      transportation_type,
      shipping_datetime: shipping_datetime || new Date().toISOString(),
      SAF_emission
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
app.post("/terminal", authenticateUser, authorizeRole('Terminal'), async (req, res) => {
  try {
    const {
      batch_id,
      terminal_location,
      tank_id,
      Vtank_now,
      terminal_datetime
    } = req.body;

    if (!batch_id || !terminal_location || !tank_id || Vtank_now === undefined) {
      return res.status(400).json({ error: "Data tidak lengkap" });
    }

    const batch = await db.collection("batches").findOne({ batch_id });
    if (!batch) return res.status(404).json({ error: "Batch tidak ditemukan" });

    const HV = batch.production.HV;
    const Vship_out = batch.shipping.Vship_out;
    const Vi_ship_out = batch.shipping.Vi_ship_out;
    const Vn_ship_out = batch.shipping.Vn_ship_out;

    // Vtank_prev = Vtank_now batch sebelumnya di tank yang sama
    const tankState = await db.collection("tanks").findOne({ tank_id });
    const Vtank_prev = tankState ? tankState.Vtank_now : 0;

    // Hitung sesuai formula PDF
    const Vtank_in = Vtank_now - Vtank_prev;
    const Lterm = Vship_out - Vtank_in;

    const pi_term = (Vi_ship_out * Lterm) / Vship_out;
    const pn_term = (Vn_ship_out * Lterm) / Vship_out;

    const Vi_term_in = Vi_ship_out - pi_term;
    const Vn_term_in = Vn_ship_out - pn_term;

    // Vi_term_now & Vn_term_now = milik batch ini sendiri (fresh, bukan akumulasi)
    // Ini yang akan berkurang saat fueling
    const Vi_term_now = Vi_term_in;
    const Vn_term_now = Vn_term_in;

    const SAF_emission = Vn_term_in * (984.561 / 1294716) * HV * 1000 * 13.9;

    const terminalResult = {
      terminal_location,
      tank_id,
      Vtank_prev,
      Vtank_now,
      Vtank_in,
      Lterm,
      pi_term,
      pn_term,
      Vi_term_in,
      Vn_term_in,
      Vi_term_now,   // sisa Vi batch ini di tank (awal = Vi_term_in)
      Vn_term_now,   // sisa Vn batch ini di tank (awal = Vn_term_in)
      terminal_datetime: terminal_datetime || new Date().toISOString(),
      SAF_emission
    };

    // Update batch di MongoDB
    await db.collection("batches").updateOne(
      { batch_id },
      { $set: { terminal: terminalResult } }
    );

    // Update state tank:
    // - Vtank_now = jadi Vtank_prev untuk batch berikutnya
    // - fifo_queue = tambah entry batch ini dengan remaining masing-masing
    await db.collection("tanks").updateOne(
      { tank_id },
      {
        $set: {
          tank_id,
          Vtank_now,          // jadi Vtank_prev untuk batch berikutnya
          last_batch_id: batch_id,
          updated_at: new Date()
        },
        $push: {
          fifo_queue: {
            batch_id,
            Vi_term_in,
            Vn_term_in,
            remaining_Vi: Vi_term_in,  // sisa Vi batch ini, berkurang saat fueling
            remaining_Vn: Vn_term_in,  // sisa Vn batch ini, berkurang saat fueling
            entered_at: new Date()
          }
        }
      },
      { upsert: true }
    );

    // Blockchain
    const { contract, gateway } = await connectFabric();
    await contract.submitTransaction(
      "UpdateTerminal",
      batch_id,
      JSON.stringify(terminalResult)
    );
    await gateway.disconnect();

    res.json({ message: "Terminal + Blockchain success", result: terminalResult });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// =======================
// 🔥 FUELING (FIFO per Tank)
// =======================
app.post("/fueling", authenticateUser, authorizeRole('Aviation Fuel Business'), async (req, res) => {
  try {
    const { tank_id, volume, n, recipient, fueling_datetime} = req.body;  // n = % konsentrasi neat SAF

    if (!tank_id || !volume || n === undefined) {
      return res.status(400).json({ error: "tank_id, volume, dan n wajib diisi" });
    }
    if (!recipient || !recipient.name) {
      return res.status(400).json({ error: "recipient.name wajib diisi" });
    }
    const tankState = await db.collection("tanks").findOne({ tank_id });
    if (!tankState) return res.status(404).json({ error: "Tank tidak ditemukan" });

    // Hitung kebutuhan Vn_fuel total dari formula: Vn_fuel = (n x Vfuel) / 100
    const Vn_fuel_needed = (n * volume) / 100;

    let remaining_Vn = Vn_fuel_needed;  // sisa Vn yang masih perlu dipenuhi
    let allocations = [];
    let Vi_fuel_total = 0;
    let Vn_fuel_total = 0;
    let fifo_queue = tankState.fifo_queue || [];

    // FIFO: ambil Vn dari batch tertua dulu
    for (let i = 0; i < fifo_queue.length; i++) {
      if (remaining_Vn <= 0) break;

      const entry = fifo_queue[i];
      if (entry.remaining_Vn <= 0) continue;

      const Vn_fuel = Math.min(entry.remaining_Vn, remaining_Vn);

      // Vi_fuel proporsional dari Vfuel total, bukan dari Vn_fuel
      // ratio = Vn_fuel diambil dari batch ini / total Vn_fuel_needed
      const ratio = Vn_fuel_needed > 0 ? Vn_fuel / Vn_fuel_needed : 0;
      const Vi_fuel = ratio * volume;  // 🔥 proporsional dari Vfuel (volume), bukan Vi_term_in

      Vi_fuel_total += Vi_fuel;
      Vn_fuel_total += Vn_fuel;

      const remaining_Vi_sesudah = entry.remaining_Vi - Vi_fuel;
      const remaining_Vn_sesudah = entry.remaining_Vn - Vn_fuel;

      allocations.push({
        batch_id: entry.batch_id,
        Vi_fuel,
        Vn_fuel,
        remaining_Vi_sebelum: entry.remaining_Vi,
        remaining_Vn_sebelum: entry.remaining_Vn,
        remaining_Vi_sesudah,
        remaining_Vn_sesudah
      });

      fifo_queue[i].remaining_Vi = remaining_Vi_sesudah;
      fifo_queue[i].remaining_Vn = remaining_Vn_sesudah;
      remaining_Vn -= Vn_fuel;
    }

    if (remaining_Vn > 0) {
      return res.status(400).json({
        error: `Vn tidak mencukupi di tank ${tank_id}, kurang ${remaining_Vn} (butuh Vn_fuel=${Vn_fuel_needed})`,
        partial_allocations: allocations
      });
    }

    // Update fifo_queue di tank
    await db.collection("tanks").updateOne(
      { tank_id },
      {
        $set: {
          Vtank_now: tankState.Vtank_now - volume,
          fifo_queue,
          updated_at: new Date()
        }
      }
    );

    // Update Vi_term_now & Vn_term_now di masing-masing batch
    for (const alloc of allocations) {
      await db.collection("batches").updateOne(
        { batch_id: alloc.batch_id },
        {
          $set: {
            "terminal.Vi_term_now": alloc.remaining_Vi_sesudah,
            "terminal.Vn_term_now": alloc.remaining_Vn_sesudah
          }
        }
      );
    }

    // Buat summary sumber batch
    const batch_sources = allocations.map(a => ({
      batch_id: a.batch_id,
      Vn_fuel_dari_batch: a.Vn_fuel,
      Vi_fuel_dari_batch: a.Vi_fuel
    }));

    // Simpan record fueling
    const fuelingData = {
      tank_id,
      Vfuel: volume,
      n,
      Vn_fuel: Vn_fuel_total,     // = (n x Vfuel) / 100
      Vi_fuel_total,
      batch_sources,              // keterangan Vfuel diambil dari batch mana saja
      allocations,
      recipient: {                        // 🔥 simpan recipient
        name: recipient.name,
        address: recipient.address || '-',
        contract_number: recipient.contract_number || '-'
      },
      datetime: new Date()
    };

    const fuelingDataForBlockchain = {
      tank_id,
      Vfuel: volume,
      n,
      Vn_fuel: Vn_fuel_total,
      Vi_fuel_total,
      batch_sources,
      allocations,
      fueling_datetime: fueling_datetime || new Date().toISOString(),
      };
    // Blockchain
    const { contract, gateway } = await connectFabric();
    const transaction = contract.createTransaction("RecordFueling");
    const txId = transaction.getTransactionId();
    await transaction.submit(JSON.stringify(fuelingDataForBlockchain));
    await gateway.disconnect();

    fuelingData.blockchain_tx_id = txId;
    await db.collection("fueling").insertOne(fuelingData);
    res.json({
      message: "Fueling + Blockchain success",
      fueling_id: fuelingData._id,
      blockchain_tx_id: txId,
      Vfuel: volume,
      n,
      Vn_fuel: Vn_fuel_total,
      Vi_fuel_total,
      sumber_batch: batch_sources,       // 🔥 keterangan diambil dari batch mana
      detail_allocations: allocations,
      recipient: {                           // 🔥 tambah ini
        name: recipient.name,
        address: recipient.address || '-',
        contract_number: recipient.contract_number || '-'
      },
      datetime: new Date()
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});
// =======================
// 🔥 INSTALL DEPENDENCY
// =======================
// npm install pdfkit


// =======================
// 🔥 HARDCODE SUPPLIER INFO
// =======================
const SUPPLIER_INFO = {
  name: "PT Pertamina Patra Niaga",
  address: "Jalan HR Rasuna Said Kav.\nGd. Wisma Tugu II 2nd Floor\nJakarta 12920, Indonesia",
  certification_system: "ISCC CORSIA",
  certificate_number: "ISCC-CORSIA-Cert-ID250-18170300"
};

// =======================
// 🔥 GENERATE PoS PDF
// =======================
// =======================
// 🔥 GENERATE PoS PDF (via Excel template → LibreOffice → PDF)
// =======================
app.get("/pos/blockchain/:tx_id", authenticateUser, authorizeRole('Aviation Fuel Business'), async (req, res) => {
  try {
    const { tx_id } = req.params;
    const { execFile } = require('child_process');
    const os = require('os');

    // Ambil data fueling dari MongoDB
    const fueling = await db.collection("fueling").findOne({
      blockchain_tx_id: tx_id
    });
    if (!fueling) return res.status(404).json({ error: "Fueling tidak ditemukan" });

    const recipientData = fueling.recipient || {};

    // Ambil data batch dari blockchain
    const { contract, gateway } = await connectFabric();
    const batchTraces = [];
    for (const source of fueling.batch_sources) {
      try {
        const batchData = await contract.evaluateTransaction("ReadBatch", source.batch_id);
        const batch = JSON.parse(batchData.toString());
        batchTraces.push({
          batch_id: source.batch_id,
          Vn_fuel: source.Vn_fuel_dari_batch,
          Vi_fuel: source.Vi_fuel_dari_batch,
          ...batch
        });
      } catch (e) {
        console.error(`Gagal ambil batch ${source.batch_id}:`, e.message);
      }
    }
    await gateway.disconnect();

    const primaryBatch = batchTraces[0] || {};
    const production = primaryBatch.production || {};
    const feedstock = primaryBatch.feedstock || {};

    // Hitung mass & energy
    const HV = production.HV || 44;
    const totalVn = fueling.Vn_fuel || 0;
    const massKg = totalVn * (984.561 / 1294716);
    const energyContent = Math.round(massKg * HV * 1000);

    // Parse alamat recipient (pisahkan per baris)
    const recipientAddress = (recipientData.address || '').split(',');
    const recipientAddr1 = recipientAddress[0]?.trim() || '';
    const recipientAddr2 = recipientAddress.slice(1, 3).join(',').trim() || '';
    const recipientAddr3 = recipientAddress.slice(3).join(',').trim() || '';

    // Siapkan data untuk script Python
    const posData = {
      fueling_id: fueling._id.toString(),
      blockchain_tx_id: fueling.blockchain_tx_id,
      place_and_date: `${primaryBatch.terminal?.terminal_location || '-'} || ${fueling.datetime || '-'}`,
      date_of_issuance: new Date().toLocaleDateString('id-ID'),
      production_datetime: production.production_datetime || '-',
      batch_ids: fueling.batch_sources.map(b => b.batch_id).join(', '),
      mass_kg: massKg.toFixed(3),
      recipient_name: recipientData.name || '',
      recipient_address_1: recipientAddr1,
      recipient_address_2: recipientAddr2,
      recipient_address_3: recipientAddr3,
      contract_number: recipientData.contract_number || '',
      type_of_product: production.pathway || 'HEFA-SPK',
      type_of_raw_material: feedstock.type || '-',
      country_of_origin: feedstock.origin || '-',
      quantity_mt: massKg.toFixed(3),
      energy_content_mj: String(energyContent)
    };

    // Output PDF path
    const outputPdf = path.join(os.tmpdir(), `PoS_${tx_id}.pdf`);
    const scriptPath = path.join(__dirname, 'generate_pos.py');

    // Jalankan script Python
    await new Promise((resolve, reject) => {
      execFile('./venv/bin/python', [scriptPath, JSON.stringify(posData), outputPdf], 
        { timeout: 90000 },
        (error, stdout, stderr) => {
          if (error) {
            console.error('Python error:', stderr);
            reject(new Error(stderr || error.message));
            return;
          }
          try {
            const result = JSON.parse(stdout);
            if (result.error) reject(new Error(result.error));
            else resolve(result);
          } catch (e) {
            reject(new Error('Invalid response from Python script'));
          }
        }
      );
    });

    // Kirim PDF ke client
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=PoS_${tx_id}.pdf`);
    
    const pdfStream = fs.createReadStream(outputPdf);
    pdfStream.pipe(res);
    pdfStream.on('end', () => {
      fs.unlink(outputPdf, () => {}); // hapus temp file setelah selesai
    });

  } catch (err) {
    console.error(err);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    }
  }
});
// =======================
// 🔥 GET TRACE BY BLOCKCHAIN TX ID
// =======================
app.get("/trace/blockchain/:tx_id", authenticateUser, authorizeRole('Auditor ISCC', 'Production', 'Loading', 'Shipping', 'Terminal', 'Aviation Fuel Business'), async (req, res) => {
  try {
    const { tx_id } = req.params;

    // Cari fueling berdasarkan blockchain tx id
    const fueling = await db.collection("fueling").findOne({
      blockchain_tx_id: tx_id
    });

    if (!fueling) {
      return res.status(404).json({
        error: "Fueling tidak ditemukan"
      });
    }

    // Connect ke Fabric
    const { contract, gateway } = await connectFabric();

    const batchTraces = [];

    // Ambil seluruh trace batch
    for (const source of fueling.batch_sources) {
      try {
        const batchData = await contract.evaluateTransaction(
          "ReadBatch",
          source.batch_id
        );

        const batch = JSON.parse(batchData.toString());

        batchTraces.push({
          batch_id: source.batch_id,

          allocation: {
            Vn_fuel_dari_batch: source.Vn_fuel_dari_batch,
            Vi_fuel_dari_batch: source.Vi_fuel_dari_batch
          },

          production: batch.production || null,
          feedstock: batch.feedstock || null,
          loading: batch.loading || null,
          shipping: batch.shipping || null,
          terminal: batch.terminal || null
        });

      } catch (e) {
        console.error(`Gagal ambil batch ${source.batch_id}:`, e.message);

        batchTraces.push({
          batch_id: source.batch_id,
          error: e.message
        });
      }
    }

    await gateway.disconnect();

    // Response final
    res.json({
      fueling: {
        blockchain_tx_id: fueling.blockchain_tx_id,
        tank_id: fueling.tank_id,
        Vfuel: fueling.Vfuel,
        n: fueling.n,
        Vn_fuel: fueling.Vn_fuel,
        Vi_fuel_total: fueling.Vi_fuel_total,
        fueling_datetime: fueling.fueling_datetime,
        recipient: fueling.recipient || {}
      },

      trace: batchTraces
    });

  } catch (err) {
    console.error(err);

    res.status(500).json({
      error: err.message
    });
  }
});
//Enroll Admin
app.post('/api/enroll-admin', async (req, res) => {
  try {
    const { orgMSP } = req.body
    // orgMSP = 'Org1MSP' atau 'Org2MSP'

    const isOrg1 = orgMSP === 'Org1MSP'

    const caURL = isOrg1 
      ? 'https://localhost:7054' 
      : 'https://localhost:8054'
    
    const mspId = orgMSP

    const caClient = new FabricCAServices(caURL, {
      trustedRoots: [],
      verify: false
    })

    const wallet = await buildWallet(Wallets, path.join(__dirname, 'wallet'))

    // Cek apakah admin sudah ada
    const adminKey = isOrg1 ? 'admin_org1' : 'admin_org2'
    const existingAdmin = await wallet.get(adminKey)
    if (existingAdmin) {
      return res.json({ success: true, message: `Admin ${adminKey} sudah ada di wallet` })
    }

    // Enroll admin
    const enrollment = await caClient.enroll({
      enrollmentID: 'admin',
      enrollmentSecret: 'adminpw'
    })

    const identity = {
      credentials: {
        certificate: enrollment.certificate,
        privateKey: enrollment.key.toBytes()
      },
      mspId: mspId,
      type: 'X.509'
    }

    await wallet.put(adminKey, identity)

    res.json({ success: true, message: `Admin ${adminKey} berhasil di-enroll` })

  } catch (error) {
    res.status(500).json({ success: false, error: error.message })
  }
})

// Register User
app.post('/api/register-user', async (req, res) => {
  try {
    const { username, role, orgMSP } = req.body
    const ccpPath = path.resolve(__dirname, 'connection-org1.json')
    const ccp = JSON.parse(fs.readFileSync(ccpPath, 'utf8'))

    const caInfo = ccp.certificateAuthorities['ca.org1.example.com']
    const caClient = new FabricCAServices(caInfo.url)

    // Load admin identity
    const wallet = await buildWallet(Wallets, path.join(__dirname, 'wallet'))
    const adminIdentity = await wallet.get('admin_org1')

    const provider = wallet.getProviderRegistry().getProvider(adminIdentity.type)
    const adminUser = await provider.getUserContext(adminIdentity, 'admin_org1')

    // Register user
    const secret = await caClient.register({
      enrollmentID: username,
      enrollmentSecret: 'password123',
      role: 'client',
      attrs: [
        { name: 'role', value: role, ecert: true },
        { name: 'org',  value: ORG_MAPPING[orgMSP], ecert: true }
      ]
    }, adminUser)

    // Enroll user
    const enrollment = await caClient.enroll({
      enrollmentID: username,
      enrollmentSecret: secret
    })

    // Simpan ke wallet
    const identity = {
      credentials: {
        certificate: enrollment.certificate,
        privateKey: enrollment.key.toBytes()
      },
      mspId: orgMSP,
      type: 'X.509',
      role: role,
      org: ORG_MAPPING[orgMSP]
    }
    await wallet.put(username, identity)

    const registry = readRegistry()
    registry[username] = { role, org: ORG_MAPPING[orgMSP], mspId: orgMSP }
    writeRegistry(registry)

    res.json({
      success: true,
      message: `User ${username} berhasil didaftarkan`,
      org: ORG_MAPPING[orgMSP],
      role: USER_ROLES[role]
    })

  } catch (error) {
    res.status(500).json({ success: false, error: error.message })
  }
})

// ===== MIDDLEWARE RBAC =====
async function authenticateUser(req, res, next) {
  try {
    const { username } = req.headers // kirim username di header request

    if (!username) {
      return res.status(401).json({ success: false, error: 'Username tidak ditemukan di header' })
    }

    // Cek apakah user ada di wallet
    const wallet = await buildWallet(Wallets, path.join(__dirname, 'wallet'))
    const identity = await wallet.get(username)

    if (!identity) {
      return res.status(401).json({ success: false, error: 'User tidak terdaftar di wallet' })
    }

    // Ambil role dari registry
    const registry = readRegistry()
    const userInfo = registry[username]
    if (!userInfo) {
      return res.status(401).json({ success: false, error: `User '${username}' tidak ada di registry` })
    }


    // Ambil role dari identity (simpan di req untuk dipakai endpoint)
    req.username = username
    req.mspId = identity.mspId
    req.org = userInfo.org
    req.role = userInfo.role

    next()
  } catch (error) {
    res.status(500).json({ success: false, error: error.message })
  }
}

// ===== MIDDLEWARE ROLE CHECK =====
function authorizeRole(...allowedRoles) {
  return (req, res, next) => {
    if (!allowedRoles.includes(req.role)) {
      return res.status(403).json({
        success: false,
        error: `Akses ditolak. Role '${req.role}' tidak diizinkan di endpoint ini.`
      })
    }
    next()
  }
}
// Endpoint untuk update role di wallet (jalankan sekali)
app.post('/api/fix-wallet', async (req, res) => {
  try {
    const { username, role, orgMSP } = req.body
    const wallet = await buildWallet(Wallets, path.join(__dirname, 'wallet'))
    const identity = await wallet.get(username)
    if (!identity) return res.status(404).json({ error: 'User tidak ada di wallet' })

    identity.role = role
    identity.org = ORG_MAPPING[orgMSP]
    await wallet.put(username, identity)

    res.json({ success: true, message: `Role ${username} diupdate ke ${role}` })
  } catch (error) {
    res.status(500).json({ success: false, error: error.message })
  }
})

function readRegistry() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'user-registry.json'), 'utf8'))
  } catch { return {} }
}
function writeRegistry(data) {
  fs.writeFileSync(path.join(__dirname, 'user-registry.json'), JSON.stringify(data, null, 2))
}

app.get('/batches', async (req, res) => {
  try {
    const batches = await db.collection('batches').find({}).toArray();
    res.json(batches);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tambahkan di server.js backend
app.get('/fueling-list', async (req, res) => {
  try {
    const fuelings = await db.collection('fueling').find({}).sort({ datetime: -1 }).toArray();
    res.json(fuelings);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const express = require("express");
const { Pool } = require("pg");

const app = express();
app.use(express.json());
app.use(express.static("public"));

if (!process.env.DATABASE_URL) {
  console.error("HIBA: DATABASE_URL nincs beállítva!");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost")
    ? false
    : { rejectUnauthorized: false }
});

async function setupDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      player_id TEXT PRIMARY KEY,
      money BIGINT DEFAULT 0,
      saves INTEGER DEFAULT 0,
      matches INTEGER DEFAULT 0,
      points INTEGER DEFAULT 0,
      infinite_money BOOLEAN DEFAULT FALSE,
      data JSONB DEFAULT '{}'::jsonb
    );

    CREATE TABLE IF NOT EXISTS promo_codes (
      code TEXT PRIMARY KEY,
      reward INTEGER NOT NULL,
      max_uses INTEGER NOT NULL,
      uses INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS code_redemptions (
      player_id TEXT NOT NULL,
      code TEXT NOT NULL,
      PRIMARY KEY (player_id, code)
    );

    CREATE TABLE IF NOT EXISTS limited_gloves (
      id INTEGER PRIMARY KEY,
      sold INTEGER DEFAULT 0
    );
  `);

  await pool.query(`
    INSERT INTO promo_codes (code, reward, max_uses)
    VALUES ('PLAYKEEPER2027', 5000, 100)
    ON CONFLICT (code) DO NOTHING
  `);

  await pool.query(`
    INSERT INTO limited_gloves (id, sold)
    VALUES (1, 0)
    ON CONFLICT (id) DO NOTHING
  `);
}

async function getPlayer(playerId) {
  const result = await pool.query(
    `INSERT INTO players (player_id)
     VALUES ($1)
     ON CONFLICT (player_id) DO NOTHING`,
    [playerId]
  );

  const player = await pool.query(
    "SELECT * FROM players WHERE player_id = $1",
    [playerId]
  );

  return player.rows[0];
}

app.get("/api/state", async (req, res) => {
  try {
    const playerId = req.query.playerId;

    if (!playerId) {
      return res.status(400).json({ error: "Hiányzó játékosazonosító." });
    }

    const player = await getPlayer(playerId);
    res.json(player);
  } catch (error) {
    console.error("State hiba:", error.message);
    res.status(500).json({ error: "Adatbázishiba." });
  }
});

app.post("/api/finish-match", async (req, res) => {
  try {
    const { playerId, saves = 0, won = false, draw = false } = req.body;

    if (!playerId) {
      return res.status(400).json({ error: "Hiányzó játékosazonosító." });
    }

    await getPlayer(playerId);

    const points = won ? 3 : draw ? 1 : 0;

    const result = await pool.query(`
      UPDATE players
      SET saves = saves + $2,
          matches = matches + 1,
          points = points + $3,
          money = CASE
            WHEN infinite_money THEN money
            ELSE money + 200
          END
      WHERE player_id = $1
      RETURNING *
    `, [playerId, Math.max(0, Number(saves) || 0), points]);

    res.json(result.rows[0]);
  } catch (error) {
    console.error("Meccs hiba:", error.message);
    res.status(500).json({ error: "Nem sikerült menteni a meccset." });
  }
});

app.post("/api/redeem", async (req, res) => {
  try {
    const { playerId, code } = req.body;

    if (!playerId || !code) {
      return res.status(400).json({ error: "Hiányzó adat." });
    }

    await getPlayer(playerId);

    if (code === "Cristofertheagoat") {
      await pool.query(
        "UPDATE players SET infinite_money = TRUE WHERE player_id = $1",
        [playerId]
      );

      return res.json({ success: true, message: "Végtelen pénz aktiválva!" });
    }

    const cleanCode = String(code).toUpperCase();

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const promo = await client.query(`
        UPDATE promo_codes
        SET uses = uses + 1
        WHERE code = $1 AND uses < max_uses
        RETURNING reward
      `, [cleanCode]);

      if (promo.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: "Érvénytelen vagy elfogyott kód."
        });
      }

      const redeemed = await client.query(`
        INSERT INTO code_redemptions (player_id, code)
        VALUES ($1, $2)
        ON CONFLICT DO NOTHING
        RETURNING player_id
      `, [playerId, cleanCode]);

      if (redeemed.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Ezt a kódot már beváltottad." });
      }

      await client.query(`
        UPDATE players
        SET money = CASE
          WHEN infinite_money THEN money
          ELSE money + $2
        END
        WHERE player_id = $1
      `, [playerId, promo.rows[0].reward]);

      await client.query("COMMIT");
      res.json({ success: true, message: "Sikeres beváltás!" });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Kód hiba:", error.message);
    res.status(500).json({ error: "Nem sikerült beváltani a kódot." });
  }
});

app.post("/api/buy-limited-glove", async (req, res) => {
  const client = await pool.connect();

  try {
    const { playerId } = req.body;

    if (!playerId) {
      return res.status(400).json({ error: "Hiányzó játékosazonosító." });
    }

    await getPlayer(playerId);
    await client.query("BEGIN");

    const stock = await client.query(`
      UPDATE limited_gloves
      SET sold = sold + 1
      WHERE id = 1 AND sold < 5
      RETURNING sold
    `);

    if (stock.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Mind az 5 kesztyű elkelt!" });
    }

    const purchase = await client.query(`
      UPDATE players
      SET money = money - 15000
      WHERE player_id = $1
        AND (infinite_money = TRUE OR money >= 15000)
      RETURNING money
    `, [playerId]);

    if (purchase.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Nincs elég pénzed!" });
    }

    await client.query("COMMIT");

    res.json({
      success: true,
      serial: stock.rows[0].sold + "/5",
      money: purchase.rows[0].money
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Kesztyű hiba:", error.message);
    res.status(500).json({ error: "Vásárlási hiba." });
  } finally {
    client.release();
  }
});

app.get("/api/limited-stock", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT sold FROM limited_gloves WHERE id = 1"
    );

    res.json({
      sold: result.rows[0]?.sold ?? 0,
      total: 5
    });
  } catch (error) {
    res.status(500).json({ error: "Nem sikerült lekérni a készletet." });
  }
});

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", game: "PLAY KEEPER" });
});

const PORT = process.env.PORT || 3000;

setupDatabase()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log("PLAY KEEPER server running on port " + PORT);
    });
  })
  .catch((error) => {
    console.error("Adatbázis-indítási hiba:", error.message);
    process.exit(1);
  });

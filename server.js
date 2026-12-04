const express = require("express");
const { Pool } = require("pg");

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));

const PORT = process.env.PORT || 3000;

if (!process.env.DATABASE_URL) {
  console.error("HIBA: A DATABASE_URL adatbázis-kapcsolat hiányzik!");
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
      id TEXT PRIMARY KEY,
      money INTEGER NOT NULL DEFAULT 1000,
      saves INTEGER NOT NULL DEFAULT 0,
      matches INTEGER NOT NULL DEFAULT 0,
      points INTEGER NOT NULL DEFAULT 0,
      infinite_money BOOLEAN NOT NULL DEFAULT FALSE,
      data JSONB NOT NULL DEFAULT '{}'::jsonb
    );

    CREATE TABLE IF NOT EXISTS promo_codes (
      code TEXT PRIMARY KEY,
      reward INTEGER NOT NULL,
      max_uses INTEGER NOT NULL,
      uses INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS code_redemptions (
      player_id TEXT NOT NULL,
      code TEXT NOT NULL,
      PRIMARY KEY (player_id, code)
    );

    CREATE TABLE IF NOT EXISTS limited_gloves (
      id INTEGER PRIMARY KEY,
      sold INTEGER NOT NULL DEFAULT 0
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

  console.log("PLAY KEEPER adatbázis készen áll.");
}

function validPlayerId(id) {
  return typeof id === "string" &&
    /^[a-zA-Z0-9_-]{3,80}$/.test(id);
}

async function getPlayer(id) {
  await pool.query(
    "INSERT INTO players (id) VALUES ($1) ON CONFLICT (id) DO NOTHING",
    [id]
  );

  const result = await pool.query(
    "SELECT * FROM players WHERE id = $1",
    [id]
  );

  return result.rows[0];
}

// Játékosadatok lekérése
app.post("/api/state", async (req, res) => {
  try {
    const { playerId } = req.body;

    if (!validPlayerId(playerId)) {
      return res.status(400).json({ error: "Érvénytelen játékosazonosító." });
    }

    const player = await getPlayer(playerId);

    res.json({
      money: player.infinite_money ? "infinite" : player.money,
      saves: player.saves,
      matches: player.matches,
      points: player.points,
      data: player.data
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Nem sikerült betölteni az adatokat." });
  }
});

// Meccs befejezése és jutalom
app.post("/api/finish-match", async (req, res) => {
  const client = await pool.connect();

  try {
    const { playerId, saves = 0, won = false, draw = false } = req.body;

    if (!validPlayerId(playerId)) {
      return res.status(400).json({ error: "Érvénytelen játékosazonosító." });
    }

    if (!Number.isInteger(saves) || saves < 0 || saves > 100) {
      return res.status(400).json({ error: "Érvénytelen védésszám." });
    }

    await client.query("BEGIN");

    await client.query(
      "INSERT INTO players (id) VALUES ($1) ON CONFLICT (id) DO NOTHING",
      [playerId]
    );

    const result = await client.query(
      `UPDATE players
       SET matches = matches + 1,
           saves = saves + $2,
           points = points + $3,
           money = CASE WHEN infinite_money THEN money ELSE money + 200 END
       WHERE id = $1
       RETURNING money, saves, matches, points, infinite_money`,
      [playerId, saves, won ? 3 : draw ? 1 : 0]
    );

    await client.query("COMMIT");

    const p = result.rows[0];

    res.json({
      success: true,
      reward: 200,
      money: p.infinite_money ? "infinite" : p.money,
      saves: p.saves,
      matches: p.matches,
      points: p.points
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({ error: "A meccs mentése nem sikerült." });
  } finally {
    client.release();
  }
});

// Promó- és jutalomkódok
app.post("/api/redeem", async (req, res) => {
  const client = await pool.connect();

  try {
    const { playerId, code } = req.body;

    if (!validPlayerId(playerId) ||
        typeof code !== "string" ||
        code.length > 60) {
      return res.status(400).json({ error: "Hibás adatok." });
    }

    await client.query("BEGIN");

    await client.query(
      "INSERT INTO players (id) VALUES ($1) ON CONFLICT (id) DO NOTHING",
      [playerId]
    );

    if (code === "Cristofertheagoat") {
      await client.query(
        "UPDATE players SET infinite_money = TRUE WHERE id = $1",
        [playerId]
      );

      await client.query("COMMIT");
      return res.json({ success: true, infiniteMoney: true });
    }

    const promo = await client.query(
      "SELECT * FROM promo_codes WHERE code = $1 FOR UPDATE",
      [code.trim().toUpperCase()]
    );

    if (!promo.rows.length ||
        promo.rows[0].uses >= promo.rows[0].max_uses) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Érvénytelen vagy elfogyott kód." });
    }

    const alreadyUsed = await client.query(
      "SELECT 1 FROM code_redemptions WHERE player_id = $1 AND code = $2",
      [playerId, code.trim().toUpperCase()]
    );

    if (alreadyUsed.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Ezt a kódot már beváltottad." });
    }

    const reward = promo.rows[0].reward;
    const finalCode = code.trim().toUpperCase();

    await client.query(
      "INSERT INTO code_redemptions (player_id, code) VALUES ($1, $2)",
      [playerId, finalCode]
    );

    await client.query(
      "UPDATE promo_codes SET uses = uses + 1 WHERE code = $1",
      [finalCode]
    );

    await client.query(
      `UPDATE players
       SET money = CASE WHEN infinite_money THEN money ELSE money + $2 END
       WHERE id = $1`,
      [playerId, reward]
    );

    await client.query("COMMIT");

    res.json({ success: true, reward });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({ error: "A kód beváltása nem sikerült." });
  } finally {
    client.release();
  }
});

// Az öt darab limitált kesztyű közös készlete
app.post("/api/buy-limited-glove", async (req, res) => {
  const client = await pool.connect();

  try {
    const { playerId } = req.body;

    if (!validPlayerId(playerId)) {
      return res.status(400).json({ error: "Érvénytelen játékosazonosító." });
    }

    await client.query("BEGIN");

    await client.query(
      "INSERT INTO players (id) VALUES ($1) ON CONFLICT (id) DO NOTHING",
      [playerId]
    );

    const playerResult = await client.query(
      "SELECT * FROM players WHERE id = $1 FOR UPDATE",
      [playerId]
    );

    const player = playerResult.rows[0];

    if (!player.infinite_money && player.money < 15000) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Nincs elég pénzed." });
    }

    const stock = await client.query(
      `UPDATE limited_gloves
       SET sold = sold + 1
       WHERE id = 1 AND sold < 5
       RETURNING sold`
    );

    if (!stock.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Mind az öt kesztyű elkelt." });
    }

    if (!player.infinite_money) {
      await client.query(
        "UPDATE players SET money = money - 15000 WHERE id = $1",
        [playerId]
      );
    }

    const serial = stock.rows[0].sold;

    await client.query("COMMIT");

    res.json({
      success: true,
      serial: serial,
      total: 5,
      name: "Ultra Limited Edition"
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({ error: "A vásárlás nem sikerült." });
  } finally {
    client.release();
  }
});

// Közös kesztyűkészlet állapota
app.get("/api/limited-stock", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT sold FROM limited_gloves WHERE id = 1"
    );

    const sold = result.rows[0]?.sold || 0;

    res.json({
      sold,
      remaining: 5 - sold
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "A készlet nem tölthető be." });
  }
});

async function startServer() {
  await setupDatabase();

  app.listen(PORT, () => {
    console.log("PLAY KEEPER fut a " + PORT + " porton.");
  });
}

startServer().catch(error => {
  console.error("A szerver indítása nem sikerült:", error);
  process.exit(1);
});
app.listen(process.env.PORT || 3000, "0.0.0.0", () => {
  console.log("PLAY KEEPER server running");
});

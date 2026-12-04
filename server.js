const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const DB = path.join(__dirname, "playkeeper-data.json");

function loadData() {
  if (!fs.existsSync(DB)) {
    fs.writeFileSync(DB, JSON.stringify({
      players: {},
      codes: {
        PLAYKEEPER2027: {
          reward: 5000,
          maxUses: 100,
          usedBy: []
        }
      }
    }, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB, "utf8"));
}

function saveData(data) {
  fs.writeFileSync(DB, JSON.stringify(data, null, 2));
}

app.post("/api/finish-match", (req, res) => {
  const { playerId } = req.body;

  if (typeof playerId !== "string" ||
      playerId.length < 5 ||
      playerId.length > 100) {
    return res.status(400).json({ error: "Hibás játékosazonosító." });
  }

  const data = loadData();

  if (!data.players[playerId]) {
    data.players[playerId] = { matches: 0, money: 0 };
  }

  const player = data.players[playerId];
  player.matches++;

  let rewardCode = null;

  if (player.matches % 100 === 0) {
    rewardCode = "PK100-" +
      crypto.randomBytes(3).toString("hex").toUpperCase();

    data.codes[rewardCode] = {
      reward: 1000,
      maxUses: 1,
      usedBy: []
    };
  }

  saveData(data);

  res.json({
    matches: player.matches,
    rewardCode
  });
});

app.post("/api/redeem", (req, res) => {
  const { playerId, code } = req.body;

  if (typeof playerId !== "string" ||
      typeof code !== "string") {
    return res.status(400).json({ error: "Hibás adatok." });
  }

  const data = loadData();
  const normalized = code.trim().toUpperCase();

  if (normalized === "CRISTOFERTHEAGOAT") {
    return res.json({
      success: true,
      infiniteMoney: true,
      message: "Végtelen pénz aktiválva!"
    });
  }

  const item = data.codes[normalized];

  if (!item) {
    return res.status(404).json({ error: "Ismeretlen kód." });
  }

  if (item.usedBy.includes(playerId)) {
    return res.status(409).json({ error: "Ezt a kódot már beváltottad." });
  }

  if (item.usedBy.length >= item.maxUses) {
    return res.status(409).json({ error: "Ez a kód elfogyott." });
  }

  item.usedBy.push(playerId);

  if (!data.players[playerId]) {
    data.players[playerId] = { matches: 0, money: 0 };
  }

  data.players[playerId].money += item.reward;
  saveData(data);

  res.json({
    success: true,
    reward: item.reward,
    message: "Sikeres beváltás!"
  });
});

app.get("/api/state", (req, res) => {
  const playerId = req.query.playerId;

  if (typeof playerId !== "string") {
    return res.status(400).json({ error: "Hiányzó játékosazonosító." });
  }

  const data = loadData();
  const player = data.players[playerId] || {
    matches: 0,
    money: 0
  };

  res.json(player);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log("PLAY KEEPER fut a " + PORT + " porton.");
});

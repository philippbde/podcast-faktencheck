// Re-score saved predictions locally, without provider calls or access to API keys.
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const db = new DatabaseSync(path.join(__dirname, '../data/app.db'), { readOnly: true });
try {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='comparisons'").get()) {
    console.log("Noch keine Vergleichsläufe gespeichert.");
  } else {
    console.table(db.prepare(`SELECT model, COUNT(*) AS Versuche, SUM(answer IS NULL) AS Fehlend,
      SUM(answer=expected) AS Richtig, SUM(answer=1 AND expected=0) AS Fehlalarm,
      SUM(answer=0 AND expected=1) AS Verpasst, ROUND(AVG(ms)) AS Dauer_ms, SUM(usd) AS USD
      FROM comparisons WHERE expected IS NOT NULL GROUP BY model ORDER BY model`).all());
  }
} finally { db.close(); }

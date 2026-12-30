// Zero-dependency Vercel build script.
// Reads INFOWEAVE_API_URL (public backend HTTPS tunnel URL, NEVER a secret!)
// and writes frontend/config.js so the static HTML/CSS/JS frontend connects
// cleanly to your tunneled local FastAPI server.

const fs = require("fs");
const path = require("path");

const targetPath = path.join(__dirname, "..", "frontend", "config.js");
const rawUrl = (process.env.INFOWEAVE_API_URL || "http://127.0.0.1:8000").trim();
const apiBaseUrl = rawUrl.replace(/\/+$/, "");
const envName = process.env.VERCEL_ENV || (rawUrl.startsWith("https://") ? "production" : "development");

const content = `// Auto-generated at build time by scripts/build_frontend_config.js
window.INFOWEAVE_CONFIG = {
    apiBaseUrl: ${JSON.stringify(apiBaseUrl)},
    environment: ${JSON.stringify(envName)}
};
`;

fs.writeFileSync(targetPath, content, "utf8");
console.log(`[InfoWeave] Wrote frontend/config.js (environment=${envName}, apiBaseUrl=${apiBaseUrl})`);

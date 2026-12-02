// Publica a versão do package.json: push, tag vX.Y.Z e Release com dist/piphin-module-audio-X.Y.Z.zip.
// Uso: npm run module  e depois  npm run release -- notas.md
// Token: variável GH_TOKEN ou, se não houver, o login do GitHub salvo no Git (Credential Manager), como na Central.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const V = require(path.join(ROOT, "package.json")).version;
const OWNER = "Ruiso-Outside", REPO = "ArasakaAudio", TAG = "v" + V;
const ASSET = path.join(ROOT, "dist", `piphin-module-audio-${V}.zip`);
const notesFile = process.argv[2];
const NOTES = (notesFile ? fs.readFileSync(notesFile, "utf8").trim() + "\n\n" : "") + "Instale ou atualize pela Arasaka Central (Explorar › Arasaka Audio).";

const env = { ...process.env, GCM_INTERACTIVE: "never", GIT_TERMINAL_PROMPT: "0" };
function token() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  const cred = execFileSync("git", ["credential", "fill"], { input: "protocol=https\nhost=github.com\n\n", env }).toString();
  const t = (cred.match(/^password=(.*)$/m) || [])[1];
  if (!t) throw new Error("sem token: defina GH_TOKEN ou faça login no GitHub pelo Git");
  return t;
}
const HEADERS = { Authorization: "Bearer " + token(), Accept: "application/vnd.github+json", "User-Agent": "ArasakaAudio-release" };
async function api(method, url, body, extra = {}) {
  const r = await fetch(url, { method, headers: { ...HEADERS, ...extra }, body });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

(async () => {
  if (!fs.existsSync(ASSET)) throw new Error(`falta ${path.relative(ROOT, ASSET)} (rode npm run module)`);
  execFileSync("git", ["push", "origin", "HEAD"], { cwd: ROOT, stdio: "inherit", env });
  // Release como rascunho até o .zip subir (a Central nunca vê um Release sem o pacote)
  const rel = await api("POST", `https://api.github.com/repos/${OWNER}/${REPO}/releases`, JSON.stringify({ tag_name: TAG, target_commitish: execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT }).toString().trim(), name: `Arasaka Audio ${V}`, body: NOTES, draft: true }), { "content-type": "application/json" });
  const up = await api("POST", rel.upload_url.replace(/\{.*\}$/, "") + "?name=" + encodeURIComponent(path.basename(ASSET)), fs.readFileSync(ASSET), { "content-type": "application/zip" });
  await api("PATCH", `https://api.github.com/repos/${OWNER}/${REPO}/releases/${rel.id}`, JSON.stringify({ draft: false }), { "content-type": "application/json" });
  console.log(`publicado: https://github.com/${OWNER}/${REPO}/releases/tag/${TAG} (${up.name}, ${(up.size / 1024).toFixed(0)} KB)`);
})().catch((e) => { console.error(e.message); process.exit(1); });

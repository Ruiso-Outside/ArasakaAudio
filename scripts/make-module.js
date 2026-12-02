// Gera dist/piphin-module-audio-<versão>.zip: o Arasaka Audio como módulo da Arasaka Central.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const pkg = require(path.join(root, "package.json"));
const stage = path.join(root, "dist", "module-stage");
const out = path.join(root, "dist", `piphin-module-audio-${pkg.version}.zip`);

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, "icons"), { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(root, "module", "module.json"), "utf8"));
manifest.version = pkg.version;
fs.writeFileSync(path.join(stage, "module.json"), JSON.stringify(manifest, null, 2));
// motor: module/ inteiro (backend, engine, limiter e a ponte do Windows em win/), menos o manifesto
fs.cpSync(path.join(root, "module"), stage, { recursive: true, filter: (src) => path.basename(src) !== "module.json" && !/\.(md|log)$/.test(src) });
fs.cpSync(path.join(root, "web"), path.join(stage, "web"), { recursive: true });
if (fs.existsSync(path.join(root, "i18n"))) fs.cpSync(path.join(root, "i18n"), path.join(stage, "i18n"), { recursive: true, filter: (src) => !/\.jsonl$|config\.json$/.test(src) });
fs.copyFileSync(path.join(root, "icons", "audio.png"), path.join(stage, "icons", "audio.png"));

fs.rmSync(out, { force: true });
// .zip: no Windows, o tar do sistema (cria pela extensão); no Linux, pelo Python (vem em toda distribuição)
if (process.platform === "win32") execFileSync(path.join(process.env.SystemRoot || "C:\Windows", "System32", "tar.exe"), ["-a", "-c", "-f", out, "-C", stage, "."], { stdio: "inherit" });
else execFileSync("python3", ["-c", "import os,sys,zipfile\nr,o=sys.argv[1],sys.argv[2]\nwith zipfile.ZipFile(o,'w',zipfile.ZIP_DEFLATED) as z:\n for d,_,fs in os.walk(r):\n  for f in fs:\n   p=os.path.join(d,f);z.write(p,os.path.relpath(p,r))", stage, out], { stdio: "inherit" });
fs.rmSync(stage, { recursive: true, force: true });
console.log("módulo:", out, `(${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);

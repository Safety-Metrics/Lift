// Static Lift Planner MVP (no build tools). Runs locally + GitHub Pages.
// Three.js via CDN.
import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";
import { OrbitControls } from "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/controls/OrbitControls.js";

const $ = (id) => document.getElementById(id);

const MODEL_OPTIONS = ["JLG 1055","JLG 1255","Genie 1056","Genie 1256","Xtreme 1055","Xtreme 1255"];
const MODE_OPTIONS_BY_MODEL = {
  "JLG 1055": ["Frame leveling"],
  "JLG 1255": ["Frame leveling"],
  "Genie 1056": ["Stabilizers UP","Stabilizers DOWN","No Stabilizers"],
  "Genie 1256": ["Stabilizers UP","Stabilizers DOWN","No Stabilizers"],
  "Xtreme 1055": ["No Stabilizers","Stabilizers UP","Stabilizers DOWN"],
  "Xtreme 1255": ["No Stabilizers","Stabilizers UP","Stabilizers DOWN"],
};

function manufacturerFromModel(modelKey){
  if (modelKey.startsWith("JLG")) return "JLG";
  if (modelKey.startsWith("Genie")) return "Genie";
  return "Xtreme";
}
function modelNumberFromKey(modelKey){
  return modelKey.split(" ").slice(1).join(" ");
}

function num(s){
  const n = Number(String(s||"").replace(/[^0-9.]/g,""));
  return Number.isFinite(n) ? n : 0;
}

// DB in-memory (loaded from db.json or imported)
let DB = { version: 1, exportedAt: null, sources: [], chartPoints: [] };

async function loadInitialDb(){
  const res = await fetch("./db.json", { cache: "no-store" });
  if(!res.ok) throw new Error("Failed to load db.json");
  DB = await res.json();
  updateDbCounts();
}

function updateDbCounts(){
  $("dbSourcesCount").textContent = String(DB.sources.length);
  $("dbPointsCount").textContent = String(DB.chartPoints.length);
}

function findSource(sourceId){
  return DB.sources.find(s => s.id === sourceId) || null;
}

function nearestLowerSafePoint({ modelKey, mode, attachment, reachFt, heightFt }){
  const candidates = DB.chartPoints.filter(p =>
    p.modelKey === modelKey &&
    p.mode === mode &&
    p.attachment === attachment &&
    p.reachFt >= reachFt &&
    p.heightFt >= heightFt
  );
  if (candidates.length === 0) return null;
  candidates.sort((a,b) => ((a.reachFt - reachFt)*1000 + (a.heightFt - heightFt)) - ((b.reachFt - reachFt)*1000 + (b.heightFt - heightFt)));
  return candidates[0];
}

function setStatus(ok, label){
  $("statusIcon").className = "statusicon " + (ok ? "good" : "bad");
  $("statusIcon").textContent = ok ? "✓" : "!";
  $("statusLabel").className = "statuslabel " + (ok ? "good" : "bad");
  $("statusLabel").textContent = label;
}

function fmtLb(n){
  if(n == null) return "—";
  const v = Math.round(n);
  return v.toLocaleString() + " lb";
}

function render(){
  const modelKey = $("model").value;
  const mode = $("mode").value;
  const attachment = $("attachment").value;

  $("manufacturer").value = manufacturerFromModel(modelKey);

  const reachFt = Number($("reach").value);
  const heightFt = Number($("height").value);
  $("reachBadge").textContent = reachFt.toFixed(1);
  $("heightBadge").textContent = heightFt.toFixed(1);

  const totalLoad = num($("load").value) + num($("rigging").value) + num($("spreader").value) + num($("other").value);
  $("totalLoad").textContent = fmtLb(totalLoad);

  const point = nearestLowerSafePoint({ modelKey, mode, attachment, reachFt, heightFt });
  const source = point ? findSource(point.sourceId) : null;

  const ratedCapacity = point ? point.capacityLb : null;
  const margin = ratedCapacity == null ? null : ratedCapacity - totalLoad;

  $("ratedCapacity").textContent = ratedCapacity == null ? "—" : fmtLb(ratedCapacity);
  $("margin").textContent = margin == null || ratedCapacity == null ? "—" : fmtLb(margin);

  if (!ratedCapacity){
    if (DB.chartPoints.length <= 2){
      setStatus(false, "PROHIBITED – DB missing (import OEM chart points)");
    } else {
      setStatus(false, "PROHIBITED – No matching DB point for geometry");
    }
  } else if (totalLoad <= 0){
    setStatus(false, "PROHIBITED – Enter total load");
  } else if (margin < 0){
    setStatus(false, "PROHIBITED – Over capacity");
  } else {
    setStatus(true, "AUTHORIZED");
  }

  $("lookupPoint").textContent = point
    ? `Reach ${point.reachFt} ft, Height ${point.heightFt} ft → ${point.capacityLb.toLocaleString()} lb`
    : "—";

  $("lookupSource").textContent = source
    ? `${source.manufacturer} ${source.model} • ${source.docName}${source.page ? ` • Page ${source.page}` : ""}${source.revision ? ` • Rev ${source.revision}` : ""}`
    : "";

  update3D(reachFt, heightFt);
}

// Admin: CSV import
function parseCsv(text){
  const lines = String(text||"").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return { rows: [], errors: ["CSV needs a header and at least 1 data row."] };
  const header = lines[0].toLowerCase().replace(/\s+/g,"");
  if (header !== "reach_ft,height_ft,capacity_lb"){
    return { rows: [], errors: ["CSV header must be exactly: reach_ft,height_ft,capacity_lb"] };
  }
  const rows = [];
  const errors = [];
  for (let i=1;i<lines.length;i++){
    const parts = lines[i].split(",").map(p=>p.trim());
    if (parts.length !== 3){ errors.push(`Line ${i+1}: Expected 3 columns.`); continue; }
    const r = Number(parts[0]), h = Number(parts[1]), c = Number(parts[2]);
    if (![r,h,c].every(n=>Number.isFinite(n))){ errors.push(`Line ${i+1}: Non-numeric value.`); continue; }
    if (r < 0 || h < 0 || c <= 0){ errors.push(`Line ${i+1}: reach/height >=0, capacity >0.`); continue; }
    rows.push({ reachFt: r, heightFt: h, capacityLb: c });
  }
  const seen = new Set();
  for (const row of rows){
    const k = row.reachFt + "|" + row.heightFt;
    if (seen.has(k)) errors.push(`Duplicate reach/height pair: (${row.reachFt}, ${row.heightFt})`);
    seen.add(k);
  }
  return { rows, errors };
}

function makeSourceId(mfg, model, docName){
  return (mfg + "-" + model + "-" + docName).toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,80);
}

function ensureSourceForCurrent(){
  const modelKey = $("model").value;
  const mfg = manufacturerFromModel(modelKey);
  const model = modelNumberFromKey(modelKey);

  const docName = $("srcDoc").value.trim() || `${mfg} ${model} OEM Chart`;
  const page = $("srcPage").value.trim() || undefined;
  const revision = $("srcRev").value.trim() || undefined;

  // find existing exact match
  const existing = DB.sources.find(s => s.manufacturer===mfg && s.model===model && s.docName===docName);
  if (existing) return existing.id;

  const id = makeSourceId(mfg, model, docName);
  const src = { id, manufacturer: mfg, model, sourceType: "OEM Manual", docName, page, revision };
  DB.sources.push(src);
  updateDbCounts();
  return id;
}

function importCsv(){
  const msg = $("adminMsg");
  msg.className = "adminmsg";
  msg.textContent = "";

  const docOk = $("srcDoc").value.trim().length > 0;
  const pageOk = $("srcPage").value.trim().length > 0;
  if (!docOk && !pageOk){
    msg.classList.add("bad");
    msg.textContent = "Enter at least Source Doc name OR Page (audit requirement).";
    return;
  }

  const parsed = parseCsv($("csv").value);
  if (parsed.errors.length){
    msg.classList.add("bad");
    msg.innerHTML = "<b>Fix these:</b><br/>" + parsed.errors.map(e => "• " + e).join("<br/>");
    return;
  }

  const modelKey = $("model").value;
  const mode = $("mode").value;
  const attachment = $("attachment").value;
  const sourceId = ensureSourceForCurrent();

  const incoming = parsed.rows.map(r => ({
    modelKey, mode, attachment,
    reachFt: r.reachFt, heightFt: r.heightFt, capacityLb: r.capacityLb,
    sourceId, note: "Imported CSV"
  }));

  // merge (new replaces same key)
  const map = new Map();
  for (const p of DB.chartPoints){
    const k = [p.modelKey,p.mode,p.attachment,p.reachFt,p.heightFt].join("|");
    map.set(k,p);
  }
  for (const p of incoming){
    const k = [p.modelKey,p.mode,p.attachment,p.reachFt,p.heightFt].join("|");
    map.set(k,p);
  }
  DB.chartPoints = Array.from(map.values());
  DB.exportedAt = new Date().toISOString();
  updateDbCounts();

  msg.classList.add("good");
  msg.textContent = `Imported ${incoming.length} points for ${modelKey} • ${mode}.`;
  render();
}

function downloadDb(){
  const blob = new Blob([JSON.stringify(DB, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "liftplan-chart-db.json";
  a.click();
  URL.revokeObjectURL(url);
}

async function loadDbFile(file){
  const text = await file.text();
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid JSON");
  if (!Array.isArray(parsed.sources) || !Array.isArray(parsed.chartPoints)) throw new Error("JSON must contain sources[] and chartPoints[]");
  DB = parsed;
  updateDbCounts();
  $("adminMsg").className = "adminmsg good";
  $("adminMsg").textContent = `Loaded DB: ${DB.sources.length} sources • ${DB.chartPoints.length} points.`;
  render();
}

// UI init
function initUi(){
  // model select
  const modelSel = $("model");
  for (const m of MODEL_OPTIONS){
    const opt = document.createElement("option");
    opt.value = m; opt.textContent = m;
    modelSel.appendChild(opt);
  }
  modelSel.value = "Genie 1056";

  function populateModes(){
    const m = modelSel.value;
    const modes = MODE_OPTIONS_BY_MODEL[m] || ["No Stabilizers"];
    const modeSel = $("mode");
    modeSel.innerHTML = "";
    for (const md of modes){
      const opt = document.createElement("option");
      opt.value = md; opt.textContent = md;
      modeSel.appendChild(opt);
    }
    modeSel.value = modes[0];
  }
  populateModes();

  modelSel.addEventListener("change", () => { populateModes(); render(); });

  ["mode","reach","height","load","rigging","spreader","other"].forEach(id => {
    $(id).addEventListener("input", render);
    $(id).addEventListener("change", render);
  });

  $("btnExport").addEventListener("click", () => window.print());

  $("btnAdmin").addEventListener("click", () => {
    $("adminPanel").classList.toggle("hidden");
    $("btnAdmin").textContent = $("adminPanel").classList.contains("hidden") ? "Admin" : "Close Admin";
  });

  $("btnImportCsv").addEventListener("click", importCsv);
  $("btnClearCsv").addEventListener("click", () => { $("csv").value = "reach_ft,height_ft,capacity_lb\n"; $("adminMsg").textContent = ""; $("adminMsg").className="adminmsg"; });

  $("btnDownloadDb").addEventListener("click", downloadDb);
  $("fileLoadDb").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try { await loadDbFile(file); }
    catch(err){
      $("adminMsg").className = "adminmsg bad";
      $("adminMsg").textContent = err.message || "Failed to load DB JSON.";
    }
    e.target.value = "";
  });
}

// 3D scene (schematic)
let renderer, scene, camera, controls;
let baseMesh, boomMesh, pickMesh;
let lastW=0,lastH=0;

function init3D(){
  const canvas = $("scene");
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  scene = new THREE.Scene();

  camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
  camera.position.set(8, 7, 10);
  scene.add(camera);

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;

  // lights
  scene.add(new THREE.AmbientLight(0xffffff, 0.7));
  const dir = new THREE.DirectionalLight(0xffffff, 0.8);
  dir.position.set(10, 12, 6);
  scene.add(dir);

  // ground grid
  const grid = new THREE.GridHelper(40, 40, 0x335a99, 0x22304a);
  grid.position.y = 0;
  scene.add(grid);

  // base
  baseMesh = new THREE.Mesh(
    new THREE.BoxGeometry(2.4, 0.6, 1.2),
    new THREE.MeshStandardMaterial({ color: 0x2c64ff, metalness: 0.2, roughness: 0.6 })
  );
  baseMesh.position.set(0, 0.3, 0);
  scene.add(baseMesh);

  // pivot mast
  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.12, 0.12, 1.2, 24),
    new THREE.MeshStandardMaterial({ color: 0x9fb6e8, metalness: 0.2, roughness: 0.5 })
  );
  mast.position.set(0.9, 0.9, 0);
  scene.add(mast);

  // boom (a thin box that we will scale/rotate)
  boomMesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 0.14, 0.14),
    new THREE.MeshStandardMaterial({ color: 0x9fb6e8, metalness: 0.2, roughness: 0.5 })
  );
  boomMesh.position.set(1.2, 1.2, 0);
  scene.add(boomMesh);

  // pick point
  pickMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.18, 20, 20),
    new THREE.MeshStandardMaterial({ color: 0x3ddc97, metalness: 0.1, roughness: 0.4 })
  );
  pickMesh.position.set(4, 4, 0);
  scene.add(pickMesh);

  window.addEventListener("resize", () => resize3D());
  resize3D();
  animate();
}

function resize3D(){
  const canvas = $("scene");
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));
  if (w === lastW && h === lastH) return;
  lastW = w; lastH = h;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

function update3D(reachFt, heightFt){
  // scale down so it fits nicely
  const x = (reachFt / 3) + 0.9;
  const y = (heightFt / 3) + 0.9;
  pickMesh.position.set(x, y, 0);

  // boom from pivot (0.9,0.9,0) to pick point
  const pivot = new THREE.Vector3(0.9, 0.9, 0);
  const target = new THREE.Vector3(x, y, 0);
  const dir = new THREE.Vector3().subVectors(target, pivot);
  const len = dir.length();

  boomMesh.scale.set(len, 1, 1);
  // Position boom midpoint
  const mid = new THREE.Vector3().addVectors(pivot, target).multiplyScalar(0.5);
  boomMesh.position.copy(mid);

  // Rotate boom to face target
  const angle = Math.atan2(dir.y, dir.x);
  boomMesh.rotation.set(0, 0, angle);
}

function animate(){
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}

(async function main(){
  initUi();
  init3D();
  await loadInitialDb();
  render();
})();

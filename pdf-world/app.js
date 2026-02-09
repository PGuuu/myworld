import * as THREE from "three";
import { dbPut, dbGetAll, dbDelete, dbClear } from "./db.js";

// ---------- Utils ----------
function uid() {
  return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "_" + Math.random().toString(16).slice(2);
}

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

async function fileToArrayBuffer(file) {
  return await file.arrayBuffer();
}

function makeBookLabelTexture(text) {
  const w = 512, h = 256;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d");

  // background
  ctx.fillStyle = "rgba(255,255,255,0.10)";
  ctx.fillRect(0, 0, w, h);

  // border
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, w - 20, h - 20);

  // text
  ctx.fillStyle = "rgba(255,255,255,0.90)";
  ctx.font = "bold 34px ui-sans-serif, system-ui";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  const pad = 26;
  const lines = wrapText(ctx, text, w - pad * 2);
  lines.slice(0, 3).forEach((ln, i) => ctx.fillText(ln, pad, pad + i * 42));

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function wrapText(ctx, text, maxWidth) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width <= maxWidth) line = test;
    else { if (line) lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  // If it's a CJK filename with no spaces, fallback to chunking
  if (lines.length === 1 && ctx.measureText(lines[0]).width > maxWidth) {
    const s = lines[0];
    lines.length = 0;
    let cur = "";
    for (const ch of s) {
      const test = cur + ch;
      if (ctx.measureText(test).width <= maxWidth) cur = test;
      else { lines.push(cur); cur = ch; }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

// ---------- PDF Viewer ----------
const pdfCanvas = document.getElementById("pdfCanvas");
const viewerEmpty = document.getElementById("viewerEmpty");
const pager = document.getElementById("pager");
const pageInfo = document.getElementById("pageInfo");
const prevPageBtn = document.getElementById("prevPage");
const nextPageBtn = document.getElementById("nextPage");
const selectedTitleEl = document.getElementById("selectedTitle");
const btnDelete = document.getElementById("btnDelete");
const btnClear = document.getElementById("btnClear");

let currentPdf = null; // { id, name, bytes(ArrayBuffer) }
let pdfDoc = null;
let pageNum = 1;
let pageCount = 1;

async function loadPdfIntoViewer(bytes, name) {
  const pdfjsLib = window.__pdfjsLib;
  if (!pdfjsLib) throw new Error("PDF.js 尚未載入");

  currentPdf = { ...currentPdf, name, bytes };

  pdfDoc = await pdfjsLib.getDocument({ data: bytes }).promise;
  pageCount = pdfDoc.numPages;
  pageNum = 1;

  viewerEmpty.classList.add("hidden");
  pdfCanvas.style.display = "block";
  pager.classList.remove("hidden");

  await renderPage();
}

async function renderPage() {
  if (!pdfDoc) return;
  const ctx = pdfCanvas.getContext("2d");

  const page = await pdfDoc.getPage(pageNum);

  // Fit page to canvas container
  const container = pdfCanvas.parentElement;
  const containerW = container.clientWidth;
  const containerH = container.clientHeight;

  const viewport1 = page.getViewport({ scale: 1.0 });
  const scale = Math.min(containerW / viewport1.width, containerH / viewport1.height);
  const viewport = page.getViewport({ scale });

  pdfCanvas.width = Math.floor(viewport.width);
  pdfCanvas.height = Math.floor(viewport.height);

  ctx.clearRect(0, 0, pdfCanvas.width, pdfCanvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  pageInfo.textContent = `Page ${pageNum} / ${pageCount}`;
  prevPageBtn.disabled = (pageNum <= 1);
  nextPageBtn.disabled = (pageNum >= pageCount);
}

prevPageBtn.addEventListener("click", async () => {
  if (!pdfDoc) return;
  pageNum = clamp(pageNum - 1, 1, pageCount);
  await renderPage();
});
nextPageBtn.addEventListener("click", async () => {
  if (!pdfDoc) return;
  pageNum = clamp(pageNum + 1, 1, pageCount);
  await renderPage();
});

// ---------- Three.js World ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x0b0f14, 6, 26);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 200);
camera.position.set(0, 4.2, 8.5);

const clock = new THREE.Clock();

const ambient = new THREE.AmbientLight(0xffffff, 0.65);
scene.add(ambient);

const dir = new THREE.DirectionalLight(0xffffff, 0.9);
dir.position.set(6, 10, 6);
scene.add(dir);

// ground
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(60, 60),
  new THREE.MeshStandardMaterial({ color: 0x0f1620, roughness: 1.0, metalness: 0.0 })
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = 0;
scene.add(ground);

// shelf area hint grid
const grid = new THREE.GridHelper(20, 20, 0xffffff, 0xffffff);
grid.material.opacity = 0.08;
grid.material.transparent = true;
grid.position.y = 0.001;
scene.add(grid);

// books group
const booksGroup = new THREE.Group();
scene.add(booksGroup);

// Raycaster for clicks
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

// simple orbit-ish control (drag rotate)
let isDragging = false;
let lastX = 0, lastY = 0;
let yaw = 0, pitch = -0.30;
let radius = 9;

function updateCamera() {
  pitch = clamp(pitch, -1.1, -0.05);
  const x = Math.sin(yaw) * Math.cos(pitch) * radius;
  const z = Math.cos(yaw) * Math.cos(pitch) * radius;
  const y = Math.sin(pitch) * radius + 6;
  camera.position.set(x, y, z);
  camera.lookAt(0, 1.0, 0);
}
updateCamera();

renderer.domElement.addEventListener("pointerdown", (e) => {
  isDragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
});
window.addEventListener("pointerup", () => { isDragging = false; });
window.addEventListener("pointermove", (e) => {
  if (!isDragging) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
  yaw -= dx * 0.0035;
  pitch -= dy * 0.0035;
  updateCamera();
});

// Click select book
renderer.domElement.addEventListener("click", async (e) => {
  // avoid click after drag big
  if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) return;

  const rect = renderer.domElement.getBoundingClientRect();
  mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(mouse, camera);
  const hits = raycaster.intersectObjects(booksGroup.children, true);
  if (!hits.length) return;

  const obj = hits[0].object;
  const bookMesh = obj.userData.bookRoot || obj; // label plane child -> root
  const bookId = bookMesh.userData.id;
  const bookName = bookMesh.userData.name;

  await selectBook(bookId, bookName);
});

function makeBookMesh(record) {
  const { id, name } = record;

  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.8, 1.0, 0.25),
    new THREE.MeshStandardMaterial({ color: 0x1d2b3a, roughness: 0.85, metalness: 0.05 })
  );

  // label plane
  const labelTex = makeBookLabelTexture(name);
  const label = new THREE.Mesh(
    new THREE.PlaneGeometry(0.78, 0.98),
    new THREE.MeshStandardMaterial({ map: labelTex, transparent: true, roughness: 1.0 })
  );
  label.position.set(0, 0, 0.128);
  label.userData.bookRoot = body;
  body.add(label);

  body.userData.id = id;
  body.userData.name = name;

  return body;
}

function layoutBooks() {
  const cols = 10;
  const spacingX = 1.0;
  const spacingZ = 0.55;
  booksGroup.children.forEach((b, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = (col - (cols - 1) / 2) * spacingX;
    const z = (row * spacingZ) - 3.0;
    b.position.set(x, 0.55, z);
    b.rotation.y = (col % 2 === 0) ? 0.08 : -0.08;
  });
}

async function refreshFromDB() {
  booksGroup.clear();
  const records = await dbGetAll();
  // newest first
  records.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  for (const r of records) booksGroup.add(makeBookMesh(r));
  layoutBooks();
}
await refreshFromDB();

// ---------- Selection + actions ----------
async function selectBook(id, name) {
  const all = await dbGetAll();
  const rec = all.find(r => r.id === id);
  if (!rec) return;

  // Visual highlight: scale bump
  booksGroup.children.forEach(m => (m.scale.setScalar(m.userData.id === id ? 1.08 : 1.0)));

  selectedTitleEl.textContent = name;
  btnDelete.disabled = false;

  // Load into viewer
  currentPdf = { id, name, bytes: rec.bytes };
  await loadPdfIntoViewer(rec.bytes, name);
}

btnDelete.addEventListener("click", async () => {
  if (!currentPdf?.id) return;
  await dbDelete(currentPdf.id);
  currentPdf = null;
  pdfDoc = null;
  selectedTitleEl.textContent = "尚未選取";
  btnDelete.disabled = true;

  pdfCanvas.style.display = "none";
  pager.classList.add("hidden");
  viewerEmpty.classList.remove("hidden");

  await refreshFromDB();
});

btnClear.addEventListener("click", async () => {
  const ok = confirm("確定要清空全部 PDF 嗎？（離線資料會被刪除）");
  if (!ok) return;
  await dbClear();

  currentPdf = null;
  pdfDoc = null;
  selectedTitleEl.textContent = "尚未選取";
  btnDelete.disabled = true;

  pdfCanvas.style.display = "none";
  pager.classList.add("hidden");
  viewerEmpty.classList.remove("hidden");

  await refreshFromDB();
});

// ---------- Drag & Drop Import ----------
const dropOverlay = document.getElementById("dropOverlay");

function isPdfFile(f) {
  return f && (f.type === "application/pdf" || (f.name || "").toLowerCase().endsWith(".pdf"));
}

window.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dropOverlay.classList.remove("hidden");
});
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropOverlay.classList.remove("hidden");
});
window.addEventListener("dragleave", (e) => {
  // If leaving window
  if (e.relatedTarget === null) dropOverlay.classList.add("hidden");
});
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropOverlay.classList.add("hidden");

  const files = [...(e.dataTransfer?.files || [])].filter(isPdfFile);
  if (!files.length) return;

  for (const file of files) {
    const bytes = await fileToArrayBuffer(file);
    const record = {
      id: uid(),
      name: file.name,
      bytes, // ArrayBuffer
      createdAt: Date.now()
    };
    await dbPut(record);
  }

  await refreshFromDB();
});

// ---------- Render loop ----------
function tick() {
  const dt = clock.getDelta();
  // subtle float animation
  booksGroup.children.forEach((b, i) => {
    b.position.y = 0.55 + Math.sin((clock.elapsedTime * 1.2) + i * 0.35) * 0.02;
  });

  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}
tick();

window.addEventListener("resize", async () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  if (pdfDoc) await renderPage();
});

// ---------- Optional: Future hook for File System Access API ----------
// 之後你想加「指定資料夾存檔」可以在這裡做：
// - window.showDirectoryPicker()
// - 保存 handle 到 IndexedDB
// - 將 PDF bytes 寫入 FileSystemWritableFileStream

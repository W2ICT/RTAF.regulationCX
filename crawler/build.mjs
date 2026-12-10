// ฝังข้อมูล data/docs.json (gzip + base64) ลงใน index.html ให้เป็นไฟล์เดียวที่เปิดตรงๆ ได้
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "data/docs.json");
const HTML = path.join(ROOT, "index.html");

// แปลงเลขไทยเป็นเลขอารบิกทุกช่องข้อความ (ทำซ้ำได้ ไม่เสียหาย) แล้วเขียนกลับ data/docs.json
const arabic = v => typeof v === "string" ? v.replace(/[๐-๙]/g, d => "๐๑๒๓๔๕๖๗๘๙".indexOf(d))
  : Array.isArray(v) ? v.map(arabic) : v;
const data = JSON.parse(fs.readFileSync(DATA, "utf8"));
for (const d of data.docs) for (const k of ["title", "category", "tags", "text"]) d[k] = arabic(d[k]);
for (const d of data.docs) d.title = d.title.replace(/[​﻿]/g, "").replace(/\s+/g, " ").trim(); // ตัดอักขระล่องหน
// ตัดขีดนำหน้าที่ติดมาจากรายการย่อยบนเว็บ เช่น "- - ", "-- "
for (const d of data.docs) d.title = d.title.replace(/^[-–>»\s]+(?=\S)/, "");
// ตัดเลขลำดับข้อที่ติดมาจากหน้าเว็บ เช่น "1. ", "10) " (เลขไทยแปลงเป็นอารบิกแล้วข้างบน)
for (const d of data.docs) d.title = d.title.replace(/^\d{1,2}\s*[.)]\s*(?=\D)/, "").trim();
// title_overrides ใน sources.json: แก้ชื่อที่เว็บต้นทางตัดสั้น/ผิด  { "ชื่อเดิมที่ได้มา": "ชื่อที่ถูกต้อง" } (เฉพาะรายการของแหล่งนั้น)
{
  const srcs = JSON.parse(fs.readFileSync(path.join(ROOT, "crawler/sources.json"), "utf8")).sources;
  for (const s of srcs) {
    if (!s.title_overrides) continue;
    for (const d of data.docs) if ((d.srcKey || "").startsWith(s.id) && s.title_overrides[d.title]) d.title = s.title_overrides[d.title];
  }
}
// เติมปีให้รายการที่ยังไม่มี จากชื่อเรื่องแบบ "ปี 69" / "ปีงบประมาณ 68" (ช่วง 50-99 -> 2550-2599)
for (const d of data.docs) {
  if (d.year) continue;
  const m = d.title.match(/ปี(?:งบประมาณ)?\s*(\d{2})(?!\d)/);
  if (m && Number(m[1]) >= 50) d.year = 2500 + Number(m[1]);
}
// ตัดรายการซ้ำ: ไฟล์เดียวกัน (sha1 เท่ากัน) หรือเนื้อหาข้อความเหมือนกัน หรือ ชื่อ+ขนาดเท่ากัน (กรณีไม่มีข้อความ) -> เก็บฉบับแรก
const normTitle = t => t.replace(/\s+/g, "").toLowerCase();
const seen = new Map(), kept = [];
for (const d of data.docs) {
  const keys = [d.sha1 && "h:" + d.sha1, d.text && d.text.length > 200 && "t:" + d.text, !d.text && d.sizeMB && "n:" + normTitle(d.title) + "|" + d.sizeMB].filter(Boolean);
  const hit = keys.map(k => seen.get(k)).find(Boolean);
  if (hit) {
    (hit.alsoIn ||= []).push({ id: d.id, dept: d.dept, url: d.url, srcKey: d.srcKey }, ...(d.alsoIn || []));
    console.log(`ซ้ำ: "${d.title.slice(0, 50)}" (${d.dept}) = "${hit.title.slice(0, 50)}" (${hit.dept})`);
    continue;
  }
  keys.forEach(k => seen.set(k, d));
  kept.push(d);
}
data.docs = kept;

// ---------- ประวัติการอัปเดต (data/changelog.json) ----------
// เทียบสถานะเอกสารกับรอบก่อน (state) → บันทึก เพิ่มใหม่ / หายไป / เปลี่ยน (ชื่อ ปี สถานะ หน่วย) เป็นรายการของวันนี้
// build ซ้ำในวันเดียวกันจะรวมเข้ารายการเดียว · ใส่หมายเหตุรอบนี้ได้: node crawler/build.mjs --note "ข้อความ"
const CL = path.join(ROOT, "data/changelog.json");
const FIELDS = ["title", "year", "status", "dept"];
const snap = d => [d.title, d.year || null, d.status || "", d.dept];
const curState = Object.fromEntries(kept.map(d => [d.id, snap(d)]));
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Bangkok" }); // YYYY-MM-DD เวลาไทย
const noteArg = (() => { const i = process.argv.indexOf("--note"); return i > 0 ? process.argv[i + 1] : ""; })();
let cl = fs.existsSync(CL) ? JSON.parse(fs.readFileSync(CL, "utf8")) : null;
if (!cl) {
  // ครั้งแรก: สร้างประวัติย้อนหลังจากวันที่ดึงเอกสาร (fetched)
  const byDate = new Map();
  for (const d of kept) { const k = (d.fetched || today).slice(0, 10); (byDate.get(k) || byDate.set(k, []).get(k)).push(d.id); }
  let total = 0;
  cl = { entries: [...byDate.keys()].sort().map((date, i) => ({ date, total: (total += byDate.get(date).length), note: i ? "" : "เริ่มต้นคลัง", added: byDate.get(date), removed: [], changed: [] })), state: curState };
} else {
  const prev = cl.state || {};
  const added = Object.keys(curState).filter(id => !prev[id]);
  const removed = Object.keys(prev).filter(id => !curState[id]).map(id => ({ id, title: prev[id][0], dept: prev[id][3] }));
  const changed = [];
  for (const id of Object.keys(curState)) {
    if (!prev[id]) continue;
    FIELDS.forEach((f, i) => { if (JSON.stringify(prev[id][i]) !== JSON.stringify(curState[id][i])) changed.push({ id, f, from: prev[id][i], to: curState[id][i] }); });
  }
  if (added.length || removed.length || changed.length || noteArg) {
    let e = cl.entries.find(x => x.date === today);
    if (!e) cl.entries.push(e = { date: today, total: 0, note: "", added: [], removed: [], changed: [] });
    const addedSet = new Set(e.added.concat(added));
    e.added = [...addedSet];
    e.removed = e.removed.filter(r => !curState[r.id]).concat(removed.filter(r => !addedSet.has(r.id)));
    e.added = e.added.filter(id => curState[id]);
    for (const c of changed) {
      if (addedSet.has(c.id)) continue; // ใหม่ในรอบนี้อยู่แล้ว ไม่ต้องนับเป็นแก้ไข
      const old = e.changed.find(x => x.id === c.id && x.f === c.f);
      if (old) old.to = c.to; else e.changed.push(c);
    }
    e.changed = e.changed.filter(c => JSON.stringify(c.from) !== JSON.stringify(c.to) && curState[c.id]);
    if (noteArg) e.note = noteArg;
    console.log(`ประวัติการอัปเดต ${today}: ใหม่ ${added.length} · หายไป ${removed.length} · เปลี่ยน ${changed.length}`);
  }
  cl.state = curState;
}
const last = cl.entries[cl.entries.length - 1];
if (last) last.total = kept.length;
fs.writeFileSync(CL, JSON.stringify(cl));
data.changelog = cl.entries; // ฝังไปกับข้อมูล (ไม่เก็บ state)

const raw = JSON.stringify(data);
delete data.changelog;
fs.writeFileSync(DATA, JSON.stringify(data, null, 1));
const b64 = zlib.gzipSync(Buffer.from(raw), { level: 9 }).toString("base64");
const html = fs.readFileSync(HTML, "utf8");
const block = `<!--DATA--><script id="embedded" type="application/octet-stream">${b64}</script><!--/DATA-->`;
if (!/<!--DATA-->[\s\S]*?<!--\/DATA-->/.test(html)) throw new Error("ไม่พบตำแหน่งฝังข้อมูลใน index.html");
let out = html.replace(/<!--DATA-->[\s\S]*?<!--\/DATA-->/, () => block);
// ชุดข้อมูลที่เข้ารหัส (หน่วยที่ต้องใส่รหัสก่อนดู เช่น ยก.ทอ.) จาก data/locked/*.enc.json — ฝังเป็นข้อความเข้ารหัสอย่างเดียว ไม่มีรหัส/ข้อความธรรมดาในไฟล์
{
  const dir = path.join(ROOT, "data/locked");
  const blobs = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(".enc.json")).sort().map(f => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))) : [];
  const lockedBlock = `<!--LOCKED--><script id="locked" type="application/json">${JSON.stringify(blobs)}</script><!--/LOCKED-->`;
  const a = out.indexOf("<!--LOCKED-->"), z = out.indexOf("<!--/LOCKED-->");
  if (a < 0 || z < 0) throw new Error("ไม่พบตำแหน่งฝังข้อมูลที่เข้ารหัสใน index.html");
  out = out.slice(0, a) + lockedBlock + out.slice(z + "<!--/LOCKED-->".length);
  console.log(`ฝังชุดข้อมูลที่เข้ารหัส ${blobs.length} ชุด`);
}
fs.writeFileSync(HTML, out);
console.log(`ฝังข้อมูลแล้ว: ${(raw.length / 1048576).toFixed(1)} MB -> ${(b64.length / 1048576).toFixed(1)} MB ใน index.html`);

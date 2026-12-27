"use strict";
// Checks schedules/ and looks for private data anywhere in the repository. Needs nothing but Node:
//   node tests/check-data.js
// An error stops the check. A warning is something to compare with the paper schedule; it may be right.
// The repository and its logs are public: a privacy error says where, never what.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { unzip } = require("./zip.js");

const ROOT = path.join(__dirname, "..");
const FIRST_MONTH = "2026-12"; // the oldest schedule; months are added and never removed
// the same rotation as index.html (S.anchor, S.anchorShift): mornings run 2, 1, 4, 3
const ANCHOR = Date.UTC(2026, 11, 1);
const ANCHOR_TEAM = 2;

const FILE_KEYS = ["type", "v", "month", "entries"];
const ENTRY_KEYS = ["date", "shift", "team", "aocc", "mtb", "aoccN", "mtbN", "note", "vac", "sick", "ot"];
const MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
// The only words besides initials that a text field may hold. Anything else could be a name.
// A new kind of leave goes in this list.
const WORDS = ["OT", "SICK", "VAC", "S", "ลา", "ลาป่วย", "ลาพักผ่อน", "ลากิจ", "ลาคลอด", "อบรม", "เปลี่ยน", "แทน"];
const INI = /^[A-Z]{2}$/;

const DAY = 864e5;
const mod4 = (n) => ((n % 4) + 4) % 4;
const dayNo = (s) => Date.parse(s + "T00:00:00Z");
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
const isDate = (s) => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && !isNaN(dayNo(s)) && isoDay(dayNo(s)) === s;
const teamOn = (date, shift) => {
  const morning = mod4(ANCHOR_TEAM - 1 - (dayNo(date) - ANCHOR) / DAY) + 1;
  return shift === "m" ? morning : (morning % 4) + 1;
};
const nextMonth = (m) => {
  const [y, n] = m.split("-").map(Number);
  return n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, "0")}`;
};
const daysOf = (month) => {
  const days = [];
  for (let t = dayNo(month + "-01"); isoDay(t).startsWith(month); t += DAY) days.push(isoDay(t));
  return days;
};
const sameKeys = (x, keys) => Object.keys(x).sort().join() === [...keys].sort().join();
const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const shiftName = (t) => (t === "m" ? "เช้า" : "เย็น");
const thDay = (s) => `${+s.slice(8)} ${MONTHS[s.slice(5, 7) - 1]}`;
const words = (s) => s.split(/[\s,()\-/]+/).filter(Boolean);
const repeated = (list) => [...new Set(list.filter((x, i) => list.indexOf(x) !== i))];

// seen: initials in earlier months, to point out new ones
function checkMonth(data, month, seen = new Set()) {
  const errors = [];
  const warnings = [];
  const result = { errors, warnings, slots: {} };
  if (!isObj(data) || !sameKeys(data, FILE_KEYS)) errors.push(`ช่องระดับไฟล์ต้องเป็น ${FILE_KEYS.join(", ")} เท่านั้น`);
  if (data?.type !== "mtb-schedule" || data?.v !== 1) errors.push(`type ต้องเป็น "mtb-schedule" และ v ต้องเป็น 1`);
  if (data?.month !== month) errors.push(`month ในไฟล์ไม่ตรงกับชื่อไฟล์ ${month}.json`);
  if (!Array.isArray(data?.entries) || !data.entries.length) {
    errors.push("ไม่มีรายการกะ (entries)");
    return result;
  }

  for (const [i, e] of data.entries.entries()) {
    if (!isObj(e) || !isDate(e.date) || !["m", "n"].includes(e.shift)) {
      errors.push(`รายการที่ ${i + 1}: วันที่ต้องเป็น ปี-เดือน-วัน ที่มีจริง และกะต้องเป็น m หรือ n`);
      continue;
    }
    const at = `${thDay(e.date)} กะ${shiftName(e.shift)}`;
    const bad = (t) => errors.push(`${at}: ${t}`);
    const look = (t) => warnings.push(`${at}: ${t}`);
    if (!sameKeys(e, ENTRY_KEYS)) {
      const missing = ENTRY_KEYS.filter((k) => !(k in e));
      bad(missing.length ? `ขาดช่อง ${missing.join(", ")}` : "มีช่องเกินจากรูปแบบเดิม");
      continue;
    }
    const lists = [e.aocc, e.mtb];
    const texts = ["aoccN", "mtbN", "note", "vac", "sick", "ot"];
    if (!lists.every(Array.isArray) || !texts.every((k) => typeof e[k] === "string") || !Number.isInteger(e.team)) {
      bad("ชนิดข้อมูลผิด (aocc กับ mtb เป็นรายการ, team เป็นตัวเลข, ช่องอื่นเป็นข้อความ)");
      continue;
    }

    // a sheet can end with the first days of the next month
    const spill = e.date.startsWith(nextMonth(month)) && +e.date.slice(8) <= 7;
    if (!e.date.startsWith(month) && !spill) bad(`ไม่ใช่วันของใบเดือน ${month}`);
    const slot = `${e.date}|${e.shift}`;
    if (result.slots[slot]) bad("มีซ้ำสองรายการ");
    result.slots[slot] = e;
    const team = teamOn(e.date, e.shift);
    if (e.team !== team) bad(`เป็นผลัด ${e.team} แต่ตามรอบต้องเป็นผลัด ${team}`);

    const people = [...e.aocc, ...e.mtb];
    const night = [e.aoccN, e.mtbN].filter(Boolean);
    // not printed: whatever is here instead of initials could be a name
    if (![...people, ...night].every((x) => typeof x === "string" && INI.test(x)))
      bad("ช่องคนมีค่าที่ไม่ใช่ตัวย่อ A-Z สองตัว");
    for (const k of ["note", "vac", "sick", "ot"])
      if (!words(e[k]).every((w) => INI.test(w) || WORDS.includes(w)))
        bad(`ช่อง ${k} มีคำที่ไม่ใช่ตัวย่อ อาจเป็นชื่อจริง (ถ้าเป็นคำใหม่ที่ใช้ได้ เพิ่มใน WORDS ของ check-data.js)`);

    for (const [name, list] of [
      ["AOCC", e.aocc],
      ["MTB", e.mtb],
    ]) {
      if (!list.length) bad(`ไม่มีคนที่ ${name}`);
      else if (list.length < 3 || list.length > 4) look(`${name} มี ${list.length} คน (ปกติ 3-4 คน)`);
      if (repeated(list).length) bad(`${repeated(list).join(", ")} ซ้ำใน ${name}`);
    }
    const both = e.aocc.filter((x) => e.mtb.includes(x));
    if (both.length) bad(`${both.join(", ")} อยู่ทั้ง AOCC และ MTB ในกะเดียวกัน`);
    const away = [...words(e.vac), ...words(e.sick)].filter((x) => people.includes(x));
    if (away.length) bad(`${away.join(", ")} ลาอยู่ แต่ยังมีชื่อเข้ากะ`);

    if (e.shift === "m" && night.length) bad("กะเช้าต้องไม่มีคนอยู่รอบดึก (aoccN, mtbN)");
    if (e.shift === "n")
      for (const [k, list] of [
        ["aoccN", e.aocc],
        ["mtbN", e.mtb],
      ]) {
        if (!e[k]) look(`ไม่มีคนอยู่รอบดึก (${k})`);
        else if (!list.includes(e[k])) bad(`คนอยู่รอบดึก (${k}) ไม่ได้อยู่ในกะนั้น`);
      }

    const extra = words(e.ot).filter((x) => INI.test(x) && !people.includes(x));
    if (extra.length) look(`${extra.join(", ")} อยู่ช่อง OT แต่ไม่มีชื่อในกะ อาจใส่สลับกับช่องลา`);

    // "A-B" in the note: B works instead of A
    for (const [, out, into] of e.note.matchAll(/\b([A-Z]{2})-([A-Z]{2})\b/g)) {
      if (into === "OT") continue;
      if (!people.includes(into)) look(`เขียนว่า ${out}-${into} แต่ ${into} ไม่มีชื่อในกะ`);
      if (people.includes(out)) look(`เขียนว่า ${out}-${into} แต่ ${out} ยังมีชื่อในกะ`);
    }
    if (seen.size) {
      const fresh = people.filter((x) => INI.test(x) && !seen.has(x));
      if (fresh.length) look(`ตัวย่อที่ไม่เคยมีในเดือนก่อน: ${fresh.join(", ")}`);
    }
  }

  // a sheet belongs to one team, so a team that is in the file must have all its shifts
  const got = Object.values(result.slots);
  for (const team of [1, 2, 3, 4]) {
    if (!got.some((e) => e.team === team)) {
      warnings.push(`ยังไม่มีสเก็ตของผลัด ${team}`);
      continue;
    }
    const lost = daysOf(month).flatMap((d) =>
      ["m", "n"].filter((t) => teamOn(d, t) === team && !result.slots[`${d}|${t}`]).map((t) => `${thDay(d)} ${shiftName(t)}`),
    );
    if (lost.length) errors.push(`ผลัด ${team} ขาดกะ: ${lost.join(", ")}`);
  }
  return result;
}

// files: name -> text of everything in schedules/
function checkSchedules(files) {
  const errors = [];
  const warnings = [];
  const say = (name, r) => {
    errors.push(...r.errors.map((t) => `schedules/${name}: ${t}`));
    warnings.push(...r.warnings.map((t) => `schedules/${name}: ${t}`));
  };
  const read = (name) => {
    try {
      return JSON.parse(files[name]);
    } catch (e) {
      errors.push(`schedules/${name}: ${name in files ? "เปิดเป็น JSON ไม่ได้" : "ไม่มีไฟล์นี้"}`);
      return null;
    }
  };
  const isMonthFile = (n) => /^\d{4}-(0[1-9]|1[0-2])\.json$/.test(n);
  if (!Object.keys(files).every((n) => n === "index.json" || isMonthFile(n)))
    errors.push("schedules/: มีไฟล์ที่ไม่ใช่ index.json หรือ ปี-เดือน.json");

  const index = read("index.json");
  let months = [];
  if (index) {
    const bad = (t) => errors.push(`schedules/index.json: ${t}`);
    if (!isObj(index) || !sameKeys(index, ["months", "updated"])) bad("ต้องมีแค่ช่อง months และ updated");
    const [d, m, y, ...rest] = String(index.updated).split(" ");
    if (!/^([1-9]|[12]\d|3[01])$/.test(d) || !MONTHS.includes(m) || !/^\d\d$/.test(y) || rest.length)
      bad("updated ต้องเป็นวันที่แบบ 23 ธ.ค. 69");
    if (!Array.isArray(index.months) || !index.months.every((x) => isMonthFile(x + ".json"))) bad("months ต้องเป็นรายการ ปี-เดือน");
    else months = index.months;
    const have = Object.keys(files).filter(isMonthFile).map((n) => n.slice(0, 7));
    const unlisted = have.filter((x) => !months.includes(x));
    if (unlisted.length) bad(`ยังไม่ได้ใส่เดือน ${unlisted.join(", ")}`);
    const last = [...months, ...have].sort().at(-1) || FIRST_MONTH;
    const want = [];
    for (let x = FIRST_MONTH; x <= last; x = nextMonth(x)) want.push(x);
    if (months.join() !== want.join()) bad(`months ต้องเรียงและครบทุกเดือน: ${want.join(", ")}`);
  }

  const seen = new Set();
  const slots = {};
  for (const month of [...new Set(months)].sort()) {
    const data = read(month + ".json");
    if (!data) continue;
    const r = checkMonth(data, month, seen);
    for (const [k, e] of Object.entries(r.slots)) {
      // the last days of one sheet can be on the next one too; the app then uses the newer file
      const before = slots[k];
      if (before && JSON.stringify([before.aocc, before.mtb]) !== JSON.stringify([e.aocc, e.mtb]))
        r.warnings.push(`${thDay(e.date)} กะ${shiftName(e.shift)}: คนไม่ตรงกับในไฟล์เดือนก่อน แอปจะใช้ของไฟล์นี้`);
      slots[k] = e;
      for (const x of [e.aocc, e.mtb].flat()) seen.add(x);
    }
    say(month + ".json", r);
  }
  return { errors, warnings };
}

// ---------- private data ----------
// Finds the shapes of private data: a title or rank followed by first and last name, or a 6-digit staff number.
// The real names are not listed here, because this file is public. Made-up people in tests/ are
// called ทดสอบ… and have numbers starting with 0000.
const NAME =
  /(?<![ก-๙])(?:นาย|นางสาว|นาง|น\.ส\.|ว่าที่|[รพจส]\.(?:[สจอต]\.)?[ตทอจ]\.)[ ]?(?:หญิง[ ]?)?(?!ทดสอบ|สาว|หญิง)[ก-๙]{2,}[ ]+[ก-๙]{2,}/;
const STAFF_NO = /(?<![\w#.\-+/=])(?!0000)\d{6}(?![\w.\-+/=])/;
const FORBIDDEN = /\.(png|jpe?g|heic|heif|webp|gif|bmp|tiff?|pdf|csv|tsv|xlsx?|docx?|zip|7z|rar|bundle)$/i;

function privacyProblems(name, text) {
  const errors = [];
  const line = (at) => text.slice(0, at).split("\n").length;
  for (const [re, what] of [
    [NAME, "มีข้อความที่ดูเหมือนชื่อจริง"],
    [STAFF_NO, "มีเลข 6 หลักที่ดูเหมือนเลขรับเงินเดือน"],
  ]) {
    const m = re.exec(text);
    if (m) errors.push(`${name} บรรทัด ${line(m.index)}: ${what}`);
  }
  return errors;
}
// Office files embedded in index.html: their text, and who wrote them
function templateProblems(html) {
  const errors = [];
  const found = [...html.matchAll(/"(UEsD[A-Za-z0-9+/=]+)"/g)];
  if (!found.length) errors.push("index.html: หาแม่แบบ Word/Excel ไม่เจอ");
  found.forEach(([, base64], i) => {
    for (const [part, data] of Object.entries(unzip(Buffer.from(base64, "base64")))) {
      if (!/\.(xml|rels)$/.test(part)) continue;
      const where = `index.html แม่แบบที่ ${i + 1} ${part}`;
      const xml = data.toString("utf8");
      // Word splits a sentence into runs, so join them and keep the paragraphs apart
      const text = xml.replace(/<\/(w:p|si|c)>/g, "\n").replace(/<[^>]+>/g, "");
      errors.push(...privacyProblems(where, text));
      if (/<(dc:creator|cp:lastModifiedBy|Manager)>[^<]+</.test(xml)) errors.push(`${where}: มีชื่อผู้เขียนไฟล์`);
    }
  });
  return errors;
}
function checkPrivacy(root) {
  const errors = [];
  const list = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  for (const name of new Set(list.split("\0").filter(Boolean))) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    if (FORBIDDEN.test(name)) {
      errors.push(`${name}: ห้ามใส่รูป รายชื่อ หรือเอกสารใน repo สาธารณะ`);
      continue;
    }
    errors.push(...privacyProblems(name, fs.readFileSync(file, "utf8")));
  }
  errors.push(...templateProblems(fs.readFileSync(path.join(root, "index.html"), "utf8")));
  return { errors, warnings: [] };
}

function readSchedules(root) {
  const dir = path.join(root, "schedules");
  return Object.fromEntries(fs.readdirSync(dir).map((n) => [n, fs.readFileSync(path.join(dir, n), "utf8")]));
}

function main() {
  const results = [checkSchedules(readSchedules(ROOT)), checkPrivacy(ROOT)];
  const errors = results.flatMap((r) => r.errors);
  const warnings = results.flatMap((r) => r.warnings);
  const onGitHub = !!process.env.GITHUB_ACTIONS;
  for (const t of errors) console.log(onGitHub ? `::error::${t}` : `ผิด   ${t}`);
  for (const t of warnings) console.log(onGitHub ? `::warning::${t}` : `ดูอีกที ${t}`);
  const total = errors.length ? `ไม่ผ่าน: ต้องแก้ ${errors.length} จุด` : "ผ่าน";
  const summary = `${total}${warnings.length ? ` · ควรเทียบกับใบจริง ${warnings.length} จุด` : ""}`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [...errors.map((t) => `- ❌ ${t}`), ...warnings.map((t) => `- ⚠️ ${t}`)];
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ตรวจสเก็ตและข้อมูลส่วนตัว: ${summary}\n\n${lines.join("\n")}\n`);
  }
  process.exitCode = errors.length ? 1 : 0;
}
if (require.main === module) main();
module.exports = { checkMonth, checkSchedules, checkPrivacy, privacyProblems, templateProblems, readSchedules, teamOn, ROOT };

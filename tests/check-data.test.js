"use strict";
// Breaks a good schedule in one way at a time, to prove that check-data.js notices.
const test = require("node:test");
const assert = require("node:assert/strict");
const { checkSchedules, checkPrivacy, privacyProblems, teamOn, ROOT } = require("./check-data.js");

// a month of made-up shifts: team 1 is AA…AG, team 2 BA…BG and so on
function goodMonth(month) {
  const entries = [];
  const days = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  for (const team of [1, 2, 3, 4])
    for (let d = 1; d <= days; d++)
      for (const shift of ["m", "n"]) {
        const date = `${month}-${String(d).padStart(2, "0")}`;
        if (teamOn(date, shift) !== team) continue;
        const p = [..."ABCDEFG"].map((x) => "ABCD"[team - 1] + x);
        const night = shift === "n";
        entries.push({
          ...{ date, shift, team, aocc: p.slice(0, 3), mtb: p.slice(3, 6) },
          ...{ aoccN: night ? p[1] : "", mtbN: night ? p[4] : "", note: "", vac: p[6], sick: "", ot: "" },
        });
      }
  return { type: "mtb-schedule", v: 1, month, entries };
}
const files = (...months) => ({
  "index.json": { months: months.map((m) => m.month), updated: "5 ม.ค. 70" },
  ...Object.fromEntries(months.map((m) => [m.month + ".json", m])),
});
const check = (x) =>
  checkSchedules(Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])));

test("a good schedule passes", () => {
  assert.deepEqual(check(files(goodMonth("2026-12"), goodMonth("2027-01"))), { errors: [], warnings: [] });
});
test("the first days of the next month may be on the sheet", () => {
  const dec = goodMonth("2026-12");
  dec.entries.push(goodMonth("2027-01").entries.find((e) => e.date === "2027-01-01" && e.shift === "n"));
  assert.deepEqual(check(files(dec)).errors, []);
});

const night = (m) => m.entries.find((e) => e.shift === "n");
const day = (m) => m.entries.find((e) => e.shift === "m");
// [what is broken, how, the words the message must have]
const BROKEN = [
  ["renamed field", (m) => ((day(m).AOCC = day(m).aocc), delete day(m).aocc), "ขาดช่อง aocc"],
  ["extra field", (m) => (day(m).phone = ""), "ช่องเกิน"],
  ["extra field in the file", (m) => (m.by = ""), "ช่องระดับไฟล์"],
  ["list written as text", (m) => (day(m).mtb = "AD AE"), "ชนิดข้อมูลผิด"],
  ["team written as text", (m) => (day(m).team = "1"), "ชนิดข้อมูลผิด"],
  ["other version", (m) => (m.v = 2), "v ต้องเป็น 1"],
  ["month of another file", (m) => (m.month = "2027-01"), "ไม่ตรงกับชื่อไฟล์"],
  ["a day that doesn't exist", (m) => (day(m).date = "2026-12-32"), "มีจริง"],
  ["a day of another month", (m) => (day(m).date = "2027-02-02"), "ไม่ใช่วันของใบ"],
  ["shift with another letter", (m) => (day(m).shift = "d"), "m หรือ n"],
  ["wrong team", (m) => (day(m).team = 3), "ตามรอบต้องเป็นผลัด"],
  ["same shift twice", (m) => m.entries.push(day(m)), "ซ้ำสองรายการ"],
  ["a shift left out", (m) => m.entries.splice(3, 1), "ขาดกะ"],
  ["one person in both buildings", (m) => day(m).mtb.push(day(m).aocc[0]), "อยู่ทั้ง AOCC และ MTB"],
  ["one person twice", (m) => day(m).mtb.push(day(m).mtb[0]), "ซ้ำใน MTB"],
  ["nobody in a building", (m) => (day(m).aocc = []), "ไม่มีคนที่ AOCC"],
  ["on leave and at work", (m) => (day(m).sick = day(m).mtb[1]), "ลาอยู่"],
  ["late person from elsewhere", (m) => (night(m).mtbN = night(m).aocc[0]), "รอบดึก (mtbN)"],
  ["late person in the morning", (m) => (day(m).aoccN = day(m).aocc[0]), "กะเช้าต้องไม่มี"],
  ["a name instead of initials", (m) => (day(m).aocc[1] = "สมมติ"), "ไม่ใช่ตัวย่อ"],
  ["a name as the late person", (m) => (night(m).aoccN = "สมมติ"), "ไม่ใช่ตัวย่อ"],
  ["a Thai name in the note", (m) => (day(m).note = "AA-สมมติ"), "อาจเป็นชื่อจริง"],
  ["an English name in the note", (m) => (day(m).note = "SOMEONE-AA"), "อาจเป็นชื่อจริง"],
  ["a staff number", (m) => (day(m).vac = "000099"), "อาจเป็นชื่อจริง"],
];
for (const [name, breakIt, message] of BROKEN)
  test(`error: ${name}`, () => {
    const m = goodMonth("2026-12");
    const f = files(m); // named before the change
    breakIt(m);
    const { errors } = check(f);
    assert.ok(errors.some((t) => t.includes(message)), `expected "${message}" in:\n${errors.join("\n")}`);
    // these logs are public
    assert.doesNotMatch(errors.join("\n"), /สมมติ|SOMEONE|000099/);
  });

const DOUBTFUL = [
  ["swap whose stand-in is missing", (m) => (day(m).note = "BG-CA"), "CA ไม่มีชื่อในกะ"],
  ["OT without a shift", (m) => (day(m).ot = "CA"), "สลับกับช่องลา"],
  ["two people in a building", (m) => day(m).mtb.pop(), "มี 2 คน"],
  ["no late person", (m) => (night(m).aoccN = ""), "ไม่มีคนอยู่รอบดึก"],
  ["one team not there yet", (m) => (m.entries = m.entries.filter((e) => e.team !== 3)), "ยังไม่มีสเก็ตของผลัด 3"],
];
for (const [name, change, message] of DOUBTFUL)
  test(`warning only: ${name}`, () => {
    const m = goodMonth("2026-12");
    change(m);
    const { errors, warnings } = check(files(m));
    assert.deepEqual(errors, []);
    assert.ok(warnings.some((t) => t.includes(message)), warnings.join("\n"));
  });

test("warning only: initials never seen before", () => {
  const jan = goodMonth("2027-01");
  day(jan).aocc[2] = "ZZ";
  const { errors, warnings } = check(files(goodMonth("2026-12"), jan));
  assert.deepEqual(errors, []);
  assert.match(warnings.join(), /ไม่เคยมีในเดือนก่อน: ZZ/);
});

test("the list of months must be complete", () => {
  const dec = goodMonth("2026-12");
  const jan = goodMonth("2027-01");
  const broken = (change) => {
    const f = files(dec, jan);
    change(f);
    return check(f).errors.join("\n");
  };
  assert.match(broken((f) => f["index.json"].months.pop()), /ยังไม่ได้ใส่เดือน 2027-01/);
  assert.match(broken((f) => f["index.json"].months.shift()), /ยังไม่ได้ใส่เดือน 2026-12/);
  assert.match(broken((f) => (f["index.json"].months.shift(), delete f["2026-12.json"])), /ครบทุกเดือน/);
  assert.match(broken((f) => delete f["2027-01.json"]), /ไม่มีไฟล์นี้/);
  assert.match(broken((f) => (f["index.json"].updated = "โดย สมมติ")), /updated/);
  assert.match(broken((f) => (f["jan.json"] = {})), /มีไฟล์ที่ไม่ใช่/);
  assert.match(broken((f) => (f["2027-01.json"] = "{")), /เปิดเป็น JSON ไม่ได้/);
});

test("private data is noticed, and not repeated in the message", () => {
  // put together here so that this file doesn't match itself
  const name = (title) => title + "สมมติ" + " " + "ไม่มีจริง";
  for (const title of ["นาย", "นาง", "นางสาว", "น.ส.", "นาย ", "จ.ท.", "พ.จ.อ. ", "ว่าที่ ร.ต.", "ว่าที่ ร.ต.หญิง "]) {
    const found = privacyProblems("x", `ให้กับ ${name(title)} ต่อไป`);
    assert.equal(found.length, 1, title);
    assert.doesNotMatch(found[0], /สมมติ/);
  }
  assert.equal(privacyProblems("x", `เลข ${"12345" + "6"} ค่ะ`).length, 1);
  assert.deepEqual(privacyProblems("x", "มิถุนายน กันยายน #123" + "456 2026-12-01"), []);
});
test("nothing private in the repository", () => {
  assert.deepEqual(checkPrivacy(ROOT).errors, []);
});

"use strict";
// Made-up people and shifts for the tests. Every first name starts with ทดสอบ and every staff number
// with 0000, which is how check-data.js tells them from real ones.
const { teamOn } = require("./check-data.js");

const TEAMS = { 1: ["W", "หนึ่ง"], 2: ["X", "สอง"], 3: ["Y", "สาม"], 4: ["Z", "สี่"] };
const LAST = ["เอ", "บี", "ซี", "ดี", "อี", "เอฟ", "จี"];
// every kind of title, because each form writes them differently
const TITLES = ["นาย", "นางสาว", "น.ส.", "นาง", "ว่าที่ ร.ต.", "ว่าที่ ร.ต.หญิง", "จ.ส.อ."];
const POS = ["จนท.ปกท.3", "จนท.ปกท.4", "จทส.ปกท.5", "จทส.ปกท.6"].map((x) => x + " งพบ.สบบ.ฝปข.ทสภ.");

const people = Object.entries(TEAMS).flatMap(([team, [letter, word]]) =>
  LAST.map((last, i) => ({
    ini: letter + "ABCDEFG"[i],
    shift: team,
    role: ["หน.", "ผช.หน."][i] || "พนง.",
    title: TITLES[(i + Number(team)) % TITLES.length],
    first: "ทดสอบ" + word,
    // characters that break HTML, XML or CSV when they are not escaped
    last: letter + "ABCDEFG"[i] === "XE" ? `อี<b>&"สอง"` : last,
    sal: `0000${team}${i}`,
    pos: letter + "ABCDEFG"[i] === "YC" ? "" : POS[i % 4],
  })),
);
const COLS = ["ini", "shift", "role", "title", "first", "last", "sal", "pos"];
const cell = (v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const rosterCsv = "\ufeff" + [COLS, ...people.map((p) => COLS.map((k) => cell(p[k])))].map((r) => r.join(",")).join("\r\n");

// A to D work at AOCC and E to G at MTB, so A and E are the heads
function schedule(month) {
  const entries = [];
  const last = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
  for (let d = 1; d <= last; d++)
    for (const shift of ["m", "n"]) {
      const date = `${month}-${String(d).padStart(2, "0")}`;
      const team = teamOn(date, shift);
      const p = [..."ABCDEFG"].map((x) => TEAMS[team][0] + x);
      const late = shift === "n";
      entries.push({
        ...{ date, shift, team, aocc: p.slice(0, 4), mtb: p.slice(4), aoccN: late ? p[1] : "", mtbN: late ? p[5] : "" },
        ...{ note: "", vac: "", sick: "", ot: "" },
      });
    }
  return { type: "mtb-schedule", v: 1, month, entries };
}
const madeUpSchedules = {
  "index.json": JSON.stringify({ months: ["2026-12", "2027-01"], updated: "1 ธ.ค. 69" }),
  "2026-12.json": JSON.stringify(schedule("2026-12")),
  "2027-01.json": JSON.stringify(schedule("2027-01")),
};
module.exports = { people, rosterCsv, madeUpSchedules };

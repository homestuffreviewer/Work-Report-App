"use strict";
// Uses the app in a real browser the way a colleague does, downloads every kind of report, checklist
// and leave form, and compares the text in each file with tests/golden/.
//   npm test                    compare
//   npm run update-golden       after a wanted change: write the files again, then read the diff
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { unzip } = require("./zip.js");
const { checkMonth, readSchedules, teamOn, ROOT } = require("./check-data.js");
const { people, rosterCsv, madeUpSchedules } = require("./people.js");

const APP = "http://app.test/";
const SHARED = "https://homestuffreviewer.github.io/Work-Report-App/schedules/";
const INDEX = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const GOLDEN = path.join(__dirname, "golden");
const id = (ini) => {
  const i = people.findIndex((p) => p.ini === ini);
  return `p${people[i].sal}_${i}`; // the way importCSV makes them
};

let browser;
test.before(async () => {
  // without a UTF-8 locale Chromium on Linux drops Thai file names
  browser = await chromium.launch({ env: { ...process.env, LC_ALL: "C.UTF-8" } });
});
test.after(() => browser?.close());

// opens the app at a fixed moment in Bangkok, with no network but the shared schedule
async function withApp(options, use) {
  const { now = "2026-12-14T10:00:00", schedules = madeUpSchedules, roster = true, hash = "", sharp = 1 } = options;
  const context = await browser.newContext({
    timezoneId: "Asia/Bangkok",
    locale: "th-TH",
    viewport: { width: 1400, height: 1000 },
    deviceScaleFactor: sharp,
  });
  const problems = [];
  try {
    await context.route("**/*", (route) => {
      const url = route.request().url().split("#")[0];
      if (/^(data|blob):/.test(url)) return route.continue();
      if (url === APP) return route.fulfill({ contentType: "text/html; charset=utf-8", body: INDEX });
      const file = url.startsWith(SHARED) && schedules[url.slice(SHARED.length)];
      if (file) return route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: file });
      // web fonts only change how the screen looks; the app works without them
      if (!url.startsWith("https://fonts.") && !url.endsWith("/favicon.ico")) problems.push("unexpected request: " + url);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (e) => problems.push("page error: " + e.message));
    await page.clock.setFixedTime(new Date(now + "+07:00"));
    await page.goto(APP + "#cal");
    await page.getByText("ดึงสเก็ตจากส่วนกลางแล้ว").waitFor();
    if (roster) {
      await page.setInputFiles("#er-in", { name: "roster.csv", mimeType: "text/csv", buffer: Buffer.from(rosterCsv) });
      await page.getByText(`นำเข้ารายชื่อ ${people.length} คน`).waitFor();
    }
    await page.evaluate((h) => (location.hash = h), hash || "report");
    await page.locator(`#tab-${hash || "report"}`).waitFor();
    await use(page);
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
  }
}
async function save(page, button) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click(button)]);
  return { name: download.suggestedFilename(), data: fs.readFileSync(await download.path()) };
}
const choose = (page, seg, value) => page.click(`#${seg} button[data-v="${value}"]`);
async function setDate(page, field, value) {
  await page.fill(field, value);
  await page.dispatchEvent(field, "change");
}

function golden(name, text) {
  const file = path.join(GOLDEN, name + ".txt");
  text = text.trimEnd() + "\n";
  if (process.env.UPDATE_GOLDEN) return fs.writeFileSync(file, text);
  assert.ok(fs.existsSync(file), `no golden file ${name}.txt`);
  assert.equal(text, fs.readFileSync(file, "utf8"), `the text differs from tests/golden/${name}.txt`);
}

// ---------- Word and Excel ----------
const TPL = Object.fromEntries([...INDEX.matchAll(/([mnal]):"(UEsD[^"]+)"/g)].map(([, k, v]) => [k, unzip(Buffer.from(v, "base64"))]));
const unescape = (s) => s.replace(/&(lt|gt|quot|amp);/g, (_, k) => ({ lt: "<", gt: ">", quot: '"', amp: "&" })[k]);
const textOf = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`, "g"))].map((m) => unescape(m[1])).join("");

// the file opens, holds everything the form does, and only the filled-in parts differ from it
async function openOffice(page, data, tpl, filled) {
  const parts = unzip(data);
  assert.deepEqual(Object.keys(parts).sort(), Object.keys(TPL[tpl]).sort());
  for (const [name, bytes] of Object.entries(parts)) {
    if (!filled.includes(name)) {
      assert.ok(bytes.equals(TPL[tpl][name]), `${name} should be the same as in the form`);
      continue;
    }
    const xml = bytes.toString("utf8");
    assert.doesNotMatch(xml, /\{\{|\}\}|undefined|NaN|\[object/, name);
    const error = await page.evaluate(
      (x) => new DOMParser().parseFromString(x, "application/xml").querySelector("parsererror")?.textContent,
      xml,
    );
    assert.equal(error, undefined, name);
  }
  return parts;
}
async function docxText(page, data, tpl) {
  const parts = await openOffice(page, data, tpl, ["word/document.xml"]);
  const xml = parts["word/document.xml"].toString("utf8");
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map(([p]) => textOf(p, "w:t").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}
async function xlsxText(page, data) {
  const parts = await openOffice(page, data, "l", ["xl/worksheets/sheet1.xml", "xl/workbook.xml"]);
  const xml = (name) => parts[name].toString("utf8");
  const shared = [...xml("xl/sharedStrings.xml").matchAll(/<si>[\s\S]*?<\/si>/g)].map(([s]) => textOf(s, "t"));
  const cells = [...xml("xl/worksheets/sheet1.xml").matchAll(/<c r="(\w+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)]
    .map(([, ref, attrs, body = ""]) => {
      const value = textOf(body, "v");
      const text = /t="s"/.test(attrs) ? shared[value] : /t="inlineStr"/.test(attrs) ? textOf(body, "t") : value;
      return text?.trim() ? `${ref}: ${text.replace(/\s+/g, " ").trim()}` : "";
    })
    .filter(Boolean);
  const sheet = /<sheet [^>]*name="([^"]*)"/.exec(xml("xl/workbook.xml"))[1];
  return [`ชีต: ${sheet}`, ...cells].join("\n");
}

// ---------- daily reports ----------
test("MTB report, morning", () =>
  withApp({}, async (page) => {
    await page.fill("#r-eman", "547");
    const file = await save(page, "#r-export");
    assert.equal(file.name, "MTB Report 08.00-17.00 14-12-69.docx");
    golden("mtb-report-morning", await docxText(page, file.data, "m"));
  }));

test("MTB report, night over New Year", () =>
  withApp({ now: "2026-12-31T20:00:00" }, async (page) => {
    await choose(page, "r-type", "n");
    for (const [k, v] of Object.entries({ eman: 612, darr: 101, ddep: 102, iarr: 203, idep: 204 })) await page.fill("#r-" + k, String(v));
    assert.equal(await page.inputValue("#r-total"), "610");
    assert.equal(await page.inputValue("#r-release"), "204");
    const file = await save(page, "#r-export");
    assert.equal(file.name, "MTB Report 17.00-08.00 1-01-70.docx");
    golden("mtb-report-night", await docxText(page, file.data, "n"));

    // the next shift must not start with this shift's numbers
    await setDate(page, "#r-date", "2027-01-04");
    assert.equal(await page.inputValue("#r-eman"), "");
    assert.equal(await page.inputValue("#r-total"), "");
    // and the saved report can be opened again with them
    await page.evaluate(() => (location.hash = "cal"));
    await page.click("#c-hist [data-open]");
    await page.locator("#tab-report").waitFor();
    assert.equal(await page.inputValue("#r-date"), "2026-12-31");
    assert.equal(await page.inputValue("#r-total"), "610");
  }));

test("AOCC report, morning with item 9, then the night after it", () =>
  withApp({}, async (page) => {
    await choose(page, "r-bld", "AOCC");
    await page.fill("#r-fpos1", "10001");
    await page.fill("#r-fpos2", "10040");
    await page.click("#r-stbox summary");
    await page.fill('[data-k="S2"]', "ขัดข้อง <10.00-11.00>");
    await page.fill('[data-k="N2"]', "แจ้งช่างแล้ว & ใช้ได้ปกติ");
    // pasted from an older report: its opening and closing name the wrong teams and must be replaced
    await page.fill(
      "#r-i9",
      "ตามรายงาน หน.พนง.งานกะ งพบ.สบบ.ฝปข.ทสภ. ผลัดที่ 9 เที่ยวบิน XX123 ยกเลิก\nบรรทัดที่สอง\nทั้งนี้ได้ส่งเวร หนช.พนง.งานกะ งพบ.สบบ.ฝปข.ทสภ.ผลัด 9 ติดตามต่อไป",
    );
    await page.dispatchEvent("#r-i9", "change");
    const day = await save(page, "#r-export");
    assert.equal(day.name, "AOCC REPORT 0800-1700 14 ธ.ค.69.docx");
    const text = await docxText(page, day.data, "a");
    assert.doesNotMatch(text, /ผลัด(ที่)? ?9/);
    golden("aocc-report-morning", text);

    await choose(page, "r-type", "n");
    assert.equal(await page.inputValue("#r-fpos1"), "10041"); // goes on from the morning
    assert.equal(await page.inputValue('[data-k="S2"]'), "");
    await page.fill("#r-fpos2", "10077");
    await choose(page, "r-i9on", "");
    const night = await save(page, "#r-export");
    assert.equal(night.name, "AOCC REPORT 1700-0800 14 ธ.ค.69.docx");
    golden("aocc-report-night", await docxText(page, night.data, "a"));
  }));

test("heads come from the schedule, and team numbers follow the rotation", () =>
  withApp({}, async (page) => {
    const head = { MTB: "E", AOCC: "A" };
    for (const date of ["2026-12-01", "2026-12-16", "2026-12-31", "2027-01-15"])
      for (const shift of ["m", "n"])
        for (const bld of ["MTB", "AOCC"]) {
          await setDate(page, "#r-date", date);
          await choose(page, "r-type", shift);
          await choose(page, "r-bld", bld);
          const team = teamOn(date, shift);
          assert.equal(await page.textContent("#r-me-team"), String(team), `${date} ${shift}`);
          const picked = await page.locator('#r-me .chip[aria-pressed="true"]').textContent();
          assert.equal(picked, " WXYZ"[team] + head[bld], `${date} ${shift} ${bld}`);
        }
  }));

test("flight numbers from CSV and XLSX exports", () =>
  withApp({ now: "2026-12-14T20:00:00" }, async (page) => {
    await choose(page, "r-type", "n");
    const values = async () => {
      const out = [];
      for (const k of ["darr", "ddep", "iarr", "idep", "total", "release"]) out.push(await page.inputValue("#r-" + k));
      return out.join();
    };
    const csv = 'Date 14/12/2026\nArr I,Dep I,Arr D,Dep D,Total Flight\n"1,203",204,101,102,"1,610"\n';
    await page.setInputFiles("#r-file", { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await page.getByText("นำเข้าแล้วจาก a.csv").waitFor();
    assert.equal(await values(), "101,102,1203,204,1610,204");
    assert.doesNotMatch(await page.textContent("#r-import-msg"), /ไม่ตรง|ไม่เท่า/);

    const xlsx = await page.evaluate(async () => {
      const z = new JSZip();
      const row = (n, list, type) =>
        `<row r="${n}">${list.map((v, i) => `<c r="${"ABCDE"[i]}${n}"${type}>${type ? `<is><t>${v}</t></is>` : `<v>${v}</v>`}</c>`).join("")}</row>`;
      z.file("xl/workbook.xml", `<workbook xmlns:r="r"><sheets><sheet name="a" sheetId="1" r:id="rId1"/></sheets></workbook>`);
      z.file("xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`);
      z.file(
        "xl/worksheets/sheet1.xml",
        `<worksheet><sheetData>${row(1, ["Dep D", "Arr D", "Dep I", "Arr I", "Total Flight"], ' t="inlineStr"')}${row(2, [12, 11, 14, 13, 51], "")}</sheetData></worksheet>`,
      );
      return z.generateAsync({ type: "base64" });
    });
    await page.setInputFiles("#r-file", { name: "b.xlsx", mimeType: "application/zip", buffer: Buffer.from(xlsx, "base64") });
    await page.getByText("นำเข้าแล้วจาก b.xlsx").waitFor();
    assert.equal(await values(), "11,12,13,14,50,14");
    assert.match(await page.textContent("#r-import-msg"), /51.*ไม่เท่ากับผลบวก.*50/); // the file's own total is wrong
  }));

// ---------- checklists ----------
// one line of text per row of the sheet, with its columns kept apart
const sheetText = (page) =>
  page.evaluate(() => {
    const flat = (el) => el.textContent.replace(/[^\S\n]+/g, " ").trim();
    const lines = (el) => {
      if (el.matches(".ln, .who")) return [[...el.children].map(flat).join(" | ")];
      if (![...el.children].some((c) => c.tagName === "DIV")) return [flat(el)];
      return [...el.childNodes].flatMap((n) => (n.nodeType === 1 ? lines(n) : [n.textContent.trim()]));
    };
    return lines(document.querySelector("#print-root .p2")).filter(Boolean).join("\n");
  });
const pageShape = (page) =>
  page.evaluate(() => {
    const { width, height } = document.querySelector("#k-paper .p2").getBoundingClientRect();
    return height / width;
  });
const screenshot = (page) => page.locator("#k-paper .p2").screenshot({ style: "#toast { display: none !important }" });
// Every page of the PDF must be a full A4 picture that looks like the sheet on screen. The app draws the
// PDF by itself, so text can go missing there while the screen is fine. Both pictures are cut into
// a grid, and the darkness of each square is compared; exact points differ between computers.
// A good page stays under 0.05, one without its text is above 0.13.
async function checkPdf(page, data, sheets) {
  assert.equal(data.subarray(0, 5).toString(), "%PDF-");
  const pictures = [...data.toString("latin1").matchAll(/\/DCTDecode \/Length (\d+) >>\nstream\n/g)].map((m) =>
    data.subarray(m.index + m[0].length, m.index + m[0].length + +m[1]),
  );
  assert.equal(pictures.length, sheets.length);
  for (const [i, jpeg] of pictures.entries()) {
    const { size, worst } = await page.evaluate(
      async (files) => {
        const grids = [];
        let size;
        for (const b64 of files) {
          const img = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
          size ??= [img.width, img.height];
          const canvas = new OffscreenCanvas(600, 840);
          const ctx = canvas.getContext("2d");
          ctx.imageSmoothingQuality = "high";
          // the sheet starts at the top and is as wide as the page
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, 600, 840);
          ctx.drawImage(img, 0, 0, 600, (600 * img.height) / img.width);
          const { data } = ctx.getImageData(0, 0, 600, 840);
          const grid = new Array(10 * 14).fill(0);
          for (let y = 0; y < 840; y++)
            for (let x = 0; x < 600; x++)
              grid[Math.floor(y / 60) * 10 + Math.floor(x / 60)] += (255 - data[(y * 600 + x) * 4]) / 255 / 3600;
          grids.push(grid);
        }
        return { size, worst: Math.max(...grids[0].map((v, n) => Math.abs(v - grids[1][n]))) };
      },
      [jpeg.toString("base64"), sheets[i].toString("base64")],
    );
    assert.deepEqual(size, [2480, 3508]);
    assert.ok(worst < 0.08, `page ${i + 1} of the PDF differs from the sheet on screen (${worst.toFixed(3)})`);
  }
}

for (const [shift, word, hours] of [
  ["m", "morning", "0800-1700"],
  ["n", "night", "1700-0800"],
]) {
  test(`MTB checklist, ${word}`, () =>
    withApp({ hash: "check", sharp: 4 }, async (page) => {
      await choose(page, "k-type", shift);
      await choose(page, "k-bld", "MTB");
      golden(`checklist-P-2-${word}`, await sheetText(page));
      assert.ok((await pageShape(page)) < 1.4143, "longer than one A4 page");
      const file = await save(page, "#k-pdf");
      assert.equal(file.name, `MTB CHECKLIST ${hours} 14 ธ.ค.69.pdf`);
      await checkPdf(page, file.data, [await screenshot(page)]);
    }));

  test(`AOCC checklists, ${word}`, () =>
    withApp({ hash: "check", sharp: 4 }, async (page) => {
      await choose(page, "k-type", shift);
      await choose(page, "k-bld", "AOCC");
      const sheets = [];
      for (const form of ["A-4", "A-1", "A-2", "A-3"]) {
        await choose(page, "k-form", form);
        golden(`checklist-${form}-${word}`, await sheetText(page));
        assert.ok((await pageShape(page)) < 1.4143, `${form} is longer than one A4 page`);
        sheets.push(await screenshot(page));
      }
      const all = await save(page, "#k-pdfall");
      assert.equal(all.name, `AOCC CHECKLIST ${hours} 14 ธ.ค.69.pdf`);
      await checkPdf(page, all.data, sheets);
    }));
}

test("a filled-in checklist keeps its marks and can be printed", () =>
  withApp({ hash: "check" }, async (page) => {
    await page.evaluate(() => (window.print = () => (window.printed = document.querySelectorAll("#print-root .p2").length)));
    await choose(page, "k-bld", "MTB");
    await page.click('.ci[data-k="1"] [data-v="n"]');
    await page.fill('[data-tm="2"]', "09:30");
    await page.fill('[data-x="da"]', "12");
    await page.fill('[data-x="n13"]', "3");
    await page.fill("#k-note", 'ส่งเวร <เรื่องที่ 1> & "2"\nบรรทัดที่สอง');
    golden("checklist-P-2-filled", await sheetText(page));

    await choose(page, "k-bld", "AOCC");
    await choose(page, "k-form", "A-1");
    await page.click('#k-team .chip[data-id="' + id("WB") + '"]'); // takes the first of the three out
    await page.click('.ci[data-k="new"] [data-v="y"]');
    await page.fill('[data-x="r1"]', "HS-TST");
    await page.click('.ci[data-k="2"] [data-h]');
    golden("checklist-A-1-filled", await sheetText(page));
    await page.click("#k-printall");
    assert.equal(await page.evaluate(() => window.printed), 4);
    const printed = (await page.pdf({ preferCSSPageSize: true })).toString("latin1");
    assert.equal(printed.match(/\/Type\s*\/Page\b/g).length, 4);

    await choose(page, "k-bld", "MTB"); // still there after looking at another sheet
    assert.equal(await page.inputValue('[data-x="da"]'), "12");
    await page.click("#k-print");
    assert.equal(await page.evaluate(() => window.printed), 1);
  }));

// ---------- leave and swap form ----------
test("leave and swap form", () =>
  withApp({ hash: "leave" }, async (page) => {
    // chips are for the person's own team first, so show everybody where needed
    const pick = async (box, ini) => {
      const open = page.locator(`${box} [data-open]`);
      if (await open.count()) await open.click();
      await page.click(`${box} .chip[data-id="${id(ini)}"]`);
    };
    await pick("#l-req", "WB");
    await setDate(page, "#l-month", "2026-12");
    const leave = (n) => `#l-leaves .lv:nth-child(${n})`;
    await page.fill(`${leave(1)} .lpick`, "2026-12-15");
    await page.dispatchEvent(`${leave(1)} .lpick`, "change");
    await page.fill(`${leave(2)} [data-f="s"]`, "18 ธันวาคม 2569");
    await page.fill(`${leave(2)} [data-f="n"]`, 'ใบรับรองแพทย์ <1> & "2"');
    await page.fill("#l-totv", "1 วัน");
    await page.fill("#l-tots", "2 วัน");
    const rows = [
      ["#l-swaps", 1, "2026-12-24", "n", "XE"],
      ["#l-swaps", 2, "2026-12-31", "n", "YD"], // two months and two years
      ["#l-swaps", 3, "2026-12-26", "m", "ZE"],
      ["#l-subs", 1, "2026-12-10", "m", "YC"], // has no position in the roster
      ["#l-subs", 2, "2026-12-11", "n", "XB"],
    ];
    for (const [list, n, date, kind, ini] of rows) {
      const box = `${list} .lv:nth-child(${n})`;
      await setDate(page, `${box} .dpick`, date);
      await page.click(`${box} [data-kind="${kind}"]`);
      await pick(`${box} .pp`, ini);
    }
    assert.match(await page.textContent("#l-paper"), /ยังไม่มีตำแหน่งของ YC/);
    const file = await save(page, "#l-export");
    assert.equal(file.name, "บันทึกข้อความ การลา เปลี่ยน-แทนกะ WB ธ.ค.69.xlsx");
    golden("leave-form", await xlsxText(page, file.data));

    await page.click("#l-clear");
    const empty = await save(page, "#l-export");
    golden("leave-form-empty", await xlsxText(page, empty.data));
  }));

// ---------- schedules and stored data ----------
const published = readSchedules(ROOT);
for (const month of JSON.parse(published["index.json"]).months)
  test(`the published schedule of ${month} works in the app`, () =>
    withApp({ now: month + "-05T10:00:00", schedules: published, roster: false, hash: "cal" }, async (page) => {
      const key = (e) => `${e.date}|${e.shift}`;
      // when two files hold the same shift the app shows the newer one
      const shown = new Map(
        Object.keys(published)
          .filter((n) => n !== "index.json")
          .sort()
          .flatMap((n) => JSON.parse(published[n]).entries.map((e) => [key(e), e])),
      );
      const want = [...shown.values()].filter((e) => e.date.startsWith(month)).sort((a, b) => (key(a) < key(b) ? -1 : 1));
      await page.getByText(`มีข้อมูล ${want.length} กะ`).waitFor();
      const file = await save(page, "#c-schedout");
      const data = JSON.parse(file.data);
      assert.deepEqual(data.entries, want);
      assert.deepEqual(checkMonth(data, month).errors, []); // the app writes the format the calendar app reads
    }));

test("a backup brings everything to another computer", async () => {
  let backup;
  let before;
  const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("mtb-report-app-v1")));
  await withApp({}, async (page) => {
    await page.fill("#r-eman", "5");
    await save(page, "#r-export");
    await page.evaluate(() => (location.hash = "settings"));
    await page.selectOption("#s-me", id("WE"));
    backup = await save(page, "#s-backup");
    before = await stored(page);
  });
  await withApp({ roster: false, hash: "settings" }, async (page) => {
    await page.setInputFiles("#s-restore", { name: "b.json", mimeType: "application/json", buffer: backup.data });
    await page.getByText("นำเข้าข้อมูลสำรองแล้ว").waitFor();
    assert.deepEqual(await stored(page), before);
    assert.equal(before.roster.length, people.length);
    assert.equal(before.history.length, 1);
  });
});

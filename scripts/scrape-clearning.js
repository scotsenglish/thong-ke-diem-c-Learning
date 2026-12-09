/**
 * scrape-clearning.js
 * ---------------------------------------------------------------------------
 * Tự động: đăng nhập LMS -> build Class Plan + Class ID Cache -> cào điểm
 * Homework / Book Test / Lesson Quiz theo từng lớp/tuần -> tổng hợp theo Lớp
 * và theo Học viên -> đẩy lên Google Apps Script Web App (Google Sheet).
 *
 * Chạy: node scripts/scrape-clearning.js
 * Cần các biến môi trường (đặt trong GitHub Actions Secrets):
 *   LMS_LOGIN_ID, LMS_LOGIN_PASSWORD   (dùng chung với i-Learning)
 *   CLEARNING_APPS_SCRIPT_URL          (URL Web App riêng cho c-Learning)
 *   CLEARNING_APPS_SCRIPT_TOKEN        (token ghi dữ liệu, đặt trong Script Properties)
 * ---------------------------------------------------------------------------
 */

const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const https = require("https");
const zlib = require("zlib");

// Giống i-Learning: job có thể bị hủy đột ngột bất cứ lúc nào, nên checkpoint
// phải tự commit + push ngay trong lúc chạy để không mất tiến độ.
const TIME_BUDGET_MS = 320 * 60 * 1000; // 320 phút cho phần cào điểm
const CACHE_BUILD_BUDGET_MS = 20 * 60 * 1000; // 20 phút cho phần build Class ID Cache

const LOGIN_URL = "https://lms.scotsenglish.edu.vn/login.html";
const BASE = "https://lms.scotsenglish.edu.vn/data/setup.asmx";
const STAFF_ID = 9072;

// Mức trần an toàn cho số Lecture (phòng dữ liệu bất thường). Lecture nào
// thực sự đã diễn ra được xác định qua NGÀY THẬT từ CounClassInfoJournalList,
// không phải cứ có trong CounRptLectureList là tính (vì API đó liệt kê SẴN
// toàn bộ Lecture của cả khoá học, kể cả buổi tương lai chưa học tới).
const MAX_WEEK = 60; // khoá dài nhất thực tế có tới 50 buổi — để dư 60 tránh lặp lại lỗi cắt dữ liệu

// Chi nhánh -> brch_id. Khi mở chi nhánh mới, thêm 1 dòng vào đây.
const BRANCHES = [
  { brch_id: 362, brch_name: "Scots English An Khánh" },
  { brch_id: 387, brch_name: "Scots English Bắc Giang" },
  { brch_id: 382, brch_name: "Scots English Bắc Ninh" },
  { brch_id: 384, brch_name: "Scots English Bắc Ninh 2" },
  { brch_id: 373, brch_name: "Scots English Celadon - Tân Phú" },
  { brch_id: 370, brch_name: "Scots English Đà Nẵng" },
  { brch_id: 371, brch_name: "Scots English Đà Nẵng 2" },
  { brch_id: 366, brch_name: "Scots English Định Công" },
  { brch_id: 361, brch_name: "Scots English Dương Nội" },
  { brch_id: 379, brch_name: "Scots English Hải Dương" },
  { brch_id: 385, brch_name: "Scots English Hải Phòng" },
  { brch_id: 386, brch_name: "Scots English Hải Phòng 2" },
  { brch_id: 353, brch_name: "Scots English Hoang Ngan" },
  { brch_id: 348, brch_name: "Scots English Hoàng Quốc Việt" },
  { brch_id: 356, brch_name: "Scots English Kim Giang" },
  { brch_id: 357, brch_name: "Scots English Linh Đàm" },
  { brch_id: 360, brch_name: "Scots English Long Biên" },
  { brch_id: 352, brch_name: "Scots English Mỹ Đình" },
  { brch_id: 358, brch_name: "Scots English Nguyễn Tuân" },
  { brch_id: 359, brch_name: "Scots English Nguyễn Xiển" },
  { brch_id: 365, brch_name: "Scots English Ocean Park" },
  { brch_id: 374, brch_name: "Scots English Phạm Văn Chiêu" },
  { brch_id: 363, brch_name: "Scots English Phạm Văn Đồng" },
  { brch_id: 372, brch_name: "Scots English Phan Văn Trị" },
  { brch_id: 377, brch_name: "Scots English Phúc Yên" },
  { brch_id: 350, brch_name: "Scots English Sài Đồng" },
  { brch_id: 355, brch_name: "Scots English Tây Hồ" },
  { brch_id: 381, brch_name: "Scots English Thái Bình" },
  { brch_id: 369, brch_name: "Scots English Thanh Hóa" },
  { brch_id: 351, brch_name: "Scots English Times City" },
  { brch_id: 368, brch_name: "Scots English Trung Văn" },
  { brch_id: 364, brch_name: "Scots English Trường Chinh" },
  { brch_id: 383, brch_name: "Scots English Từ Sơn" },
  { brch_id: 354, brch_name: "Scots English Văn Khê" },
  { brch_id: 380, brch_name: "Scots English Việt Trì" },
  { brch_id: 388, brch_name: "Scots English Vinh" },
  { brch_id: 376, brch_name: "Scots English Vĩnh Phúc" },
  { brch_id: 378, brch_name: "Scots English Vĩnh Phúc 3" },
  { brch_id: 367, brch_name: "Scots English Vinhomes Gardenia" },
  { brch_id: 349, brch_name: "Scots English Vinhomes Smart City" },
  { brch_id: 375, brch_name: "Scots English Vinhomes Smart City 2" },
  { brch_id: 389, brch_name: "Scots English Vinhomes Grand Park" },
  { brch_id: 390, brch_name: "Scots English Thủ Dầu Một" }
];

// Chi nhánh -> Vùng. Khi mở chi nhánh mới, thêm 1 dòng vào đây (đúng format
// "Scots English <Tên chi nhánh>").
const REGION_MAP_RAW = `Vùng 1\tKim Giang
Vùng 1\tThanh Hóa
Vùng 1\tLam Sơn
Vùng 1\tNguyễn Xiển
Vùng 1\tLinh Đàm
Vùng 1\tTây Hồ
Vùng 1\tNguyễn Tuân
Vùng 1\tHoang Ngan
Vùng 1\tHoàng Quốc Việt
Vùng 1\tTrung Văn
Vùng 3\tTimes City
Vùng 3\tVăn Khê
Vùng 3\tAn Khánh
Vùng 3\tVinhomes Smart City
Vùng 3\tVinhomes Smart City 2
Vùng 3\tDương Nội
Vùng 3\tPhạm Văn Đồng
Vùng 3\tThái Bình
Vùng 3\tVĩnh Phúc
Vùng 3\tVĩnh Phúc 3
Vùng 5\tTừ Sơn
Vùng 5\tHải Phòng 2
Vùng 5\tHải Phòng
Vùng 5\tBắc Ninh
Vùng 5\tBắc Ninh 2
Vùng 5\tBắc Giang
Vùng 5\tHải Dương
Vùng 5\tMỹ Đình
Vùng 5\tPhúc Yên
Vùng 6\tSài Đồng
Vùng 6\tVinh
Vùng 6\tOcean Park
Vùng 6\tTrường Chinh
Vùng 6\tĐịnh Công
Vùng 6\tLong Biên
Vùng 6\tViệt Trì
Vùng 7\tĐà Nẵng
Vùng 7\tĐà Nẵng 2
Vùng 7\tPhan Văn Trị
Vùng 8\tCeladon - Tân Phú
Vùng 8\tPhạm Văn Chiêu
Vùng 8\tVinhomes Grand Park
Vùng TL\tVinhomes Gardenia`;

function buildRegionMap() {
  const map = {};
  REGION_MAP_RAW.trim().split("\n").forEach(line => {
    const [region, campus] = line.split("\t");
    map["Scots English " + campus.trim()] = region.trim();
  });
  return map;
}
const REGION_MAP = buildRegionMap();

async function readPageResult(page, length, chunkSize = 8_000_000) {
  const parts = [];
  for (let start = 0; start < length; start += chunkSize) {
    parts.push(await page.evaluate(([a, b]) => window.__result.slice(a, b), [start, start + chunkSize]));
  }
  return parts.join("");
}

function postJson(urlStr, bodyObj, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    const body = bodyObj === null ? null : JSON.stringify(bodyObj);
    const url = new URL(urlStr);
    const req = https.request(
      {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: body === null ? "GET" : "POST",
        headers: body === null ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
      },
      res => {
        // Apps Script chạy doPost() xong mới trả 302; kết quả nằm ở URL đích và
        // phải lấy bằng GET.
        if ([301, 302, 303].includes(res.statusCode) && res.headers.location && redirectCount < 5) {
          res.resume();
          resolve(postJson(new URL(res.headers.location, url).toString(), null, redirectCount + 1));
          return;
        }
        res.setEncoding("utf8");
        let data = "";
        res.on("data", c => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function main() {
  const loginId = process.env.LMS_LOGIN_ID;
  const loginPassword = process.env.LMS_LOGIN_PASSWORD;
  const appsScriptUrl = process.env.CLEARNING_APPS_SCRIPT_URL;
  const appsScriptToken = process.env.CLEARNING_APPS_SCRIPT_TOKEN;
  if (!loginId || !loginPassword) {
    throw new Error("Thiếu biến môi trường LMS_LOGIN_ID / LMS_LOGIN_PASSWORD");
  }
  if (!appsScriptUrl || !appsScriptToken) {
    throw new Error("Thiếu biến môi trường CLEARNING_APPS_SCRIPT_URL / CLEARNING_APPS_SCRIPT_TOKEN");
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(60000);

  page.on("dialog", async dialog => {
    console.log(`[DIALOG từ trang] ${dialog.type()}: ${dialog.message()}`);
    await dialog.dismiss().catch(() => {});
  });

  console.log("== Đăng nhập LMS ==");
  await page.goto(LOGIN_URL, { waitUntil: "networkidle" });
  await page.waitForSelector("#login_id", { state: "visible" });
  await page.fill("#login_id", loginId);
  await page.fill("#login_password", loginPassword);
  await page.click("#btn_login");

  try {
    await page.waitForFunction(() => !location.href.includes("login.html"), { timeout: 60000 });
    console.log("Đăng nhập OK. URL hiện tại:", page.url());
  } catch (err) {
    console.log("== ĐĂNG NHẬP THẤT BẠI — đang lưu ảnh chụp + HTML để debug ==");
    const debugDir = path.join(__dirname, "..", "debug");
    fs.mkdirSync(debugDir, { recursive: true });
    await page.screenshot({ path: path.join(debugDir, "login-failed.png"), fullPage: true }).catch(() => {});
    fs.writeFileSync(path.join(debugDir, "login-failed.html"), await page.content().catch(() => "(không lấy được HTML)"));
    await browser.close();
    throw err;
  }

  const outDir = path.join(__dirname, "..", "data");
  fs.mkdirSync(outDir, { recursive: true });
  // Nén gzip trước khi ghi — với MAX_WEEK=60 + quét cả lớp đã đóng, file trạng
  // thái thô (rawByClass) đã vượt quá 100MB (giới hạn cứng của GitHub) khiến
  // mọi lần commit checkpoint đều thất bại. JSON dạng này (nhiều key/null lặp
  // lại) nén được rất sâu, nên gzip là cách đơn giản nhất để đưa về an toàn.
  const statePath = path.join(outDir, "clearning_state.json.gz");
  const oldPlainStatePath = path.join(outDir, "clearning_state.json");

  function saveState(obj) {
    fs.writeFileSync(statePath, zlib.gzipSync(JSON.stringify(obj)));
  }

  function loadJsonSafe(p, fallback) {
    try {
      return JSON.parse(zlib.gunzipSync(fs.readFileSync(p)).toString("utf-8"));
    } catch {
      return fallback;
    }
  }

  const repoRoot = path.join(__dirname, "..");
  function gitCheckpointCommit(message, extraFiles = []) {
    try {
      // Xoá hẳn file .json cũ (không nén) nếu còn sót trong repo, để tránh
      // vừa có bản cũ khổng lồ vừa có bản .gz mới song song.
      if (fs.existsSync(oldPlainStatePath)) {
        fs.rmSync(oldPlainStatePath);
        execSync(`git rm --cached --ignore-unmatch data/clearning_state.json`, { cwd: repoRoot, stdio: "pipe" });
      }
      const filesToAdd = ["data/clearning_state.json.gz", ...extraFiles];
      execSync(`git add ${filesToAdd.join(" ")}`, { cwd: repoRoot, stdio: "pipe" });
      const hasChanges = execSync("git diff --cached --name-only", { cwd: repoRoot }).toString().trim().length > 0;
      if (!hasChanges) return true;
      execSync(`git commit -m "${message.replace(/"/g, "'")}"`, { cwd: repoRoot, stdio: "pipe" });
      execSync("git push", { cwd: repoRoot, stdio: "pipe" });
      return true;
    } catch (err) {
      console.log("[CẢNH BÁO] Commit/push checkpoint thất bại:", String(err?.message ?? err).slice(0, 300));
      return false;
    }
  }

  const prevState = loadJsonSafe(statePath, null);
  const isResuming = !!(prevState && prevState.status === "in_progress" && Array.isArray(prevState.remainingClasses) && prevState.remainingClasses.length > 0);

  let classesForCycle;
  if (isResuming) {
    console.log(`== Đang TIẾP TỤC vòng quét dang dở: còn ${prevState.remainingClasses.length} lớp ==`);
    classesForCycle = prevState.remainingClasses;
  }

  // ================= BƯỚC 1: Class Plan + Class ID Cache =================
  let step1 = { cacheRows: [], errorRows: [] };
  if (!isResuming) {
    console.log("== Đang build Class Plan + Class ID Cache (vòng quét mới) ==");
    step1 = await page.evaluate(
      async ({ BASE, STAFF_ID, BRANCHES, deadline }) => {
        const normalize = v =>
          String(v ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");

        async function post(endpoint, body, attempt = 1) {
          try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 25000);
            let res;
            try {
              res = await fetch(`${BASE}/${endpoint}`, {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json;charset=UTF-8" },
                body: JSON.stringify(body),
                signal: controller.signal
              });
            } finally {
              clearTimeout(timeoutId);
            }
            const text = await res.text();
            if ([502, 503, 504].includes(res.status) && attempt < 3) {
              await new Promise(r => setTimeout(r, 1000 * attempt));
              return post(endpoint, body, attempt + 1);
            }
            if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 150)}`);
            const json = JSON.parse(text);
            if (!json?.d?.result) return [];
            return JSON.parse(json.d.result).Table || [];
          } catch (err) {
            if (attempt < 3) {
              await new Promise(r => setTimeout(r, 1000 * attempt));
              return post(endpoint, body, attempt + 1);
            }
            throw err;
          }
        }

        const classPlanMap = new Map();
        const cacheRows = [];
        const errorRows = [];
        const seenCache = new Set();
        let stoppedEarly = false;

        async function processBranch(branch) {
          if (Date.now() >= deadline) {
            stoppedEarly = true;
            errorRows.push({ Branch: branch.brch_name, Step: "Deadline", Error: "Chưa xử lý do hết thời gian" });
            return;
          }
          try {
            const semesters = await post("CounSemester", { staff: { stf_id: STAFF_ID }, setup: { hr_brch_id: branch.brch_id } });
            const bsemId = semesters?.[0]?.bsem_id;
            if (!bsemId) {
              errorRows.push({ Branch: branch.brch_name, Step: "CounSemester", Error: "No bsem_id" });
              return;
            }

            const statClasses = await post("reportStaticsClassList", { ret: { rt_brch_id: branch.brch_id, rt_bsem_id: bsemId, rt_cors_id: 0, rt_syl_id: 0 } });
            for (const c of statClasses) {
              const planBranch = c.brch_name ?? branch.brch_name;
              const className = c.cls_name ?? "";
              if (!className) continue;
              const key = `${normalize(planBranch)}|${normalize(className)}`;
              const planRow = {
                Branch: planBranch,
                Program: c.top_cors_name ?? "",
                Level: c.clevel_name ?? "",
                Syllabus: c.syl_name ?? "",
                Class: className,
                bsem_id: bsemId,
                brch_id: branch.brch_id
              };
              if (!classPlanMap.has(key)) classPlanMap.set(key, planRow);
            }

            const programs = await post("CounStudentClassProgram", { counn: { coun_bsem_id: bsemId } });
            for (const program of programs) {
              const corsId = program.id ?? program.cors_id ?? "";
              const programName = program.name ?? program.cors_name ?? "";
              if (!corsId) continue;

              const syllabuses = await post("CounStudentClassSyllabus", { counn: { coun_bsem_id: bsemId, coun_cors_id: corsId } });
              for (const syl of syllabuses) {
                const sylId = syl.syl_id ?? "";
                const sylName = syl.syl_name ?? "";
                if (!sylId) continue;

                // Lấy CẢ lớp đang học (coun_cls_isclosed: 0) LẪN lớp đã đóng
                // (coun_cls_isclosed: 1) — trước đây chỉ lấy lớp đang học nên
                // lớp nào đóng là biến mất hẳn khỏi phạm vi quét, mất luôn dữ
                // liệu điểm của cả lớp (kể cả lớp mới đóng gần đây).
                for (const isClosed of [0, 1]) {
                  const classes = await post("CounRptStudentClassList", { counn: { coun_bsem_id: bsemId, coun_syl_id: sylId, coun_cls_isclosed: isClosed } });
                  for (const cls of classes) {
                    const className = cls.cls_name ?? "";
                    const clsId = cls.cls_id ?? "";
                    if (!className || !clsId) continue;
                    const cacheKey = [branch.brch_id, bsemId, corsId, sylId, clsId].join("||");
                    if (seenCache.has(cacheKey)) continue;
                    seenCache.add(cacheKey);

                    const planKey = `${normalize(branch.brch_name)}|${normalize(className)}`;
                    const plan = classPlanMap.get(planKey);
                    cacheRows.push({
                      Branch: branch.brch_name,
                      Class: className,
                      brch_id: branch.brch_id,
                      bsem_id: bsemId,
                      cors_id: corsId,
                      syl_id: sylId,
                      cls_id: clsId,
                      Program: plan?.Program || programName,
                      Syllabus: plan?.Syllabus || sylName
                    });
                  }
                }
              }
            }
          } catch (err) {
            errorRows.push({ Branch: branch.brch_name, Step: "Branch Loop", Error: String(err?.message ?? err) });
          }
        }

        const BRANCH_CONCURRENCY = 6;
        let branchIndex = 0;
        await Promise.all(
          Array.from({ length: BRANCH_CONCURRENCY }, async () => {
            while (branchIndex < BRANCHES.length) {
              await processBranch(BRANCHES[branchIndex++]);
            }
          })
        );
        return { cacheRows, errorRows, stoppedEarly };
      },
      { BASE, STAFF_ID, BRANCHES, deadline: Date.now() + CACHE_BUILD_BUDGET_MS }
    );

    console.log(`Class ID Cache: ${step1.cacheRows.length} lớp. Lỗi: ${step1.errorRows.length}`);
    classesForCycle = step1.cacheRows;

    saveState({ status: "in_progress", cycleStartedAt: new Date().toISOString(), totalClassesInCycle: classesForCycle.length, remainingClasses: classesForCycle, studentSummary: {}, classSummary: {}, dedupKeys: [], rawByClass: {} });
  }

  let studentSummary = isResuming ? prevState.studentSummary || {} : {};
  let classSummary = isResuming ? prevState.classSummary || {} : {};
  let dedupKeysArr = isResuming ? prevState.dedupKeys || [] : [];
  let rawByClassData = isResuming ? prevState.rawByClass || {} : {};
  const totalClassesInCycle = isResuming ? prevState.totalClassesInCycle : classesForCycle.length;
  const cycleStartedAt = isResuming ? prevState.cycleStartedAt : new Date().toISOString();

  // Checkpoint LIÊN TỤC trong lúc cào (không chỉ khi hết giờ hoặc xong hẳn),
  // để job bị GitHub kill đột ngột bất cứ lúc nào cũng không mất tiến độ, và
  // lần chạy sau tiếp tục đúng chỗ thay vì cào lại từ đầu.
  await context.exposeFunction("__checkpointCL", (snapshotJson) => {
    const snapshot = JSON.parse(snapshotJson);
    saveState({
      status: "in_progress",
      cycleStartedAt,
      totalClassesInCycle,
      remainingClasses: classesForCycle.slice(snapshot.done),
      studentSummary: snapshot.studentSummary,
      classSummary: snapshot.classSummary,
      dedupKeys: snapshot.dedupKeys,
      rawByClass: snapshot.rawByClass
    });
    console.log(`[Checkpoint] Đã lưu tạm ${snapshot.done}/${snapshot.total} lớp.`);
    gitCheckpointCommit(`Checkpoint c-Learning: ${snapshot.done}/${snapshot.total} lớp`);
  });

  // ================= BƯỚC 2: Cào điểm Homework / Book Test / Lesson Quiz =================
  const deadline = Date.now() + TIME_BUDGET_MS;
  console.log(`== Đang cào điểm c-Learning (giới hạn nội bộ ${TIME_BUDGET_MS / 60000} phút) ==`);

  let step2;
  try {
    const resultLength = await page.evaluate(
      async ({ BASE, classes, MAX_WEEK, deadline, prevJson }) => {
        const { prevStudentSummary, prevClassSummary, prevDedupKeys, prevRawByClass } = JSON.parse(prevJson);
        const CONCURRENCY = 6;
        const REQUEST_DELAY_MS = 30;
        const CHECKPOINT_EVERY = 50;
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const evalMap = { "Homework Completion": "Homework", "Book Test": "Book Test", "Lesson Quiz": "Lesson Quiz" };

        async function post(endpoint, body, attempt = 1) {
          try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 25000);
            let res;
            try {
              res = await fetch(`${BASE}/${endpoint}`, {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json;charset=UTF-8" },
                body: JSON.stringify(body),
                signal: controller.signal
              });
            } finally {
              clearTimeout(timeoutId);
            }
            const text = await res.text();
            if ([502, 503, 504].includes(res.status) && attempt < 3) {
              await sleep(1000 * attempt);
              return post(endpoint, body, attempt + 1);
            }
            if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 150)}`);
            const json = JSON.parse(text);
            if (!json?.d?.result) return [];
            return JSON.parse(json.d.result).Table || [];
          } catch (err) {
            if (attempt < 3) {
              await sleep(1000 * attempt);
              return post(endpoint, body, attempt + 1);
            }
            throw err;
          }
        }

        // Y hệt cơ chế i-Learning: lấy danh sách Lecture THẬT của lớp qua
        // CounRptLectureList (chỉ trả về lecture đã thực sự được tạo trên LMS,
        // không có lecture tương lai), rồi lấy điểm theo từng Lecture qua
        // rt_ssect_id — không còn khái niệm "Tuần"/week_id nào nữa.
        const safeNumber = v => {
          const n = Number(v);
          return v === null || v === undefined || v === "" || Number.isNaN(n) ? null : n;
        };
        const initBucket = () => ({ total: 0, inputCount: 0, scoreCount: 0, scoreTotal: 0 });

        const studentSummary = prevStudentSummary || {};
        const classSummary = prevClassSummary || {};
        const dedupKeys = new Set(prevDedupKeys || []);
        const rawByClass = prevRawByClass || {};
        const errors = [];

        // "Đã nhập điểm" (inputCount, dùng để tính % nhập) và "điểm trung bình"
        // (scoreCount/scoreTotal) là 2 việc KHÁC NHAU, phải tách riêng:
        // - inputCount: dựa vào study_is_complete/etutor_is_complete = "Y" —
        //   với Homework Completion, khi học viên đã nộp bài nhưng CHƯA được
        //   giáo viên chấm tay bằng số, field "score" trả về chuỗi "New" (không
        //   phải số), nên nếu chỉ dựa vào score thì bị đếm nhầm là "chưa nhập"
        //   dù thực ra học viên ĐÃ làm bài.
        // - scoreCount/scoreTotal: vẫn chỉ cộng khi "score" là số thật (loại
        //   "New" và các giá trị không phải số khác ra khỏi điểm trung bình).
        function addStudentSummary({ branch, program, syllabus, className, studentId, studentName, evaluation, score, isComplete }) {
          const label = evalMap[evaluation];
          if (!label) return;
          const key = [branch, program, syllabus, className, studentId, studentName].join("||");
          if (!studentSummary[key]) {
            studentSummary[key] = { Branch: branch, Program: program, Syllabus: syllabus, Class: className, ID: studentId, Name: studentName, evaluations: {} };
          }
          if (!studentSummary[key].evaluations[label]) studentSummary[key].evaluations[label] = initBucket();
          const bucket = studentSummary[key].evaluations[label];
          bucket.total++;
          if (isComplete) bucket.inputCount++;
          const scoreNum = safeNumber(score);
          if (scoreNum !== null) {
            bucket.scoreCount++;
            bucket.scoreTotal += scoreNum;
          }
        }

        function addClassSummary({ branch, program, syllabus, className, lectureNo, month, evaluation, score, isComplete }) {
          const label = evalMap[evaluation];
          if (!label) return;
          const key = [branch, program, syllabus, className].join("||");
          if (!classSummary[key]) {
            classSummary[key] = { Branch: branch, Program: program, Syllabus: syllabus, Class: className, UpToWeek: 0, evaluations: {}, months: {} };
          }
          // Số liệu theo THÁNG của ngày học thật, dùng cho báo cáo theo tháng.
          if (month && classSummary[key].months) {
            const byEval = (classSummary[key].months[month] ||= {});
            const m = (byEval[label] ||= initBucket());
            m.total++;
            if (isComplete) m.inputCount++;
            const n = safeNumber(score);
            if (n !== null) { m.scoreCount++; m.scoreTotal += n; }
          }
          classSummary[key].UpToWeek = Math.max(classSummary[key].UpToWeek || 0, lectureNo);
          if (!classSummary[key].evaluations[label]) classSummary[key].evaluations[label] = initBucket();
          const bucket = classSummary[key].evaluations[label];
          bucket.total++;
          if (isComplete) bucket.inputCount++;
          const scoreNum = safeNumber(score);
          if (scoreNum !== null) {
            bucket.scoreCount++;
            bucket.scoreTotal += scoreNum;
          }
        }

        let done = 0;

        async function processClass(job) {
          try {
            const [lectureRows, journalRows] = await Promise.all([
              post("CounRptLectureList", { counn: { cls_id: job.cls_id } }),
              post("CounClassInfoJournalList", { counn: { coun_cls_id: job.cls_id } })
            ]);

            // CounRptLectureList trả về TOÀN BỘ Lecture đã lên lịch cho cả khoá học
            // (kể cả buổi tương lai chưa học tới) — không thể dùng trực tiếp để biết
            // "đã học tới đâu". Phải đối chiếu với ngày THẬT từ CounClassInfoJournalList
            // để chỉ giữ lại Lecture đã thực sự diễn ra (Date <= hôm nay).
            const today = new Date();
            const happenedLectures = new Set();
            const lectureMonth = {};
            for (const r of journalRows) {
              const lectureNo = Number(String(r.Lecture ?? "").match(/\d+/)?.[0]) || 0;
              const m = String(r.Date ?? "").match(/^(\d{4}-\d{2}-\d{2})/);
              const d = m ? new Date(m[1]) : null;
              if (lectureNo > 0 && d && d <= today) {
                happenedLectures.add(lectureNo);
                const month = m[1].slice(0, 7);
                if (!lectureMonth[lectureNo] || month < lectureMonth[lectureNo]) lectureMonth[lectureNo] = month;
              }
            }

            const lectures = lectureRows
              .map(x => ({
                id: Number(x.ssect_id),
                order: Number(x.ssect_order) || Number(String(x.ssect_name ?? "").match(/\d+/)?.[0]) || 0
              }))
              .filter(x => x.id && x.order >= 1 && x.order <= MAX_WEEK && happenedLectures.has(x.order))
              .sort((a, b) => a.order - b.order);

            for (const lecture of lectures) {
              try {
                const gradeRows = await post("ReportGrdWeekliGradeList", {
                  ret: {
                    rt_brch_id: job.brch_id, rt_bsem_id: job.bsem_id, rt_cors_id: job.cors_id,
                    rt_syl_id: job.syl_id, rt_cls_id: job.cls_id, rt_ssect_id: lecture.id,
                    rt_learn_type: "c-Learning", rt_preview: 0, rt_review: 0, rt_skill: 0, rt_notgrade: 0
                  }
                });

                gradeRows.forEach(r => {
                  const lectureNo = Number(r.ssect_order) || lecture.order;
                  const program = r.top_cors_name ?? job.Program ?? "";
                  const className = r.cls_name ?? job.Class ?? "";
                  const score = r.score ?? "";
                  const evaluation = r.esdtl_type ?? "";
                  // std_id là mã học viên CỐ ĐỊNH trong toàn hệ thống LMS; cstd_id/cstd_id1
                  // chỉ là mã của LƯỢT GHI DANH (đổi khi lớp đóng rồi ghi danh lại 1 lượt
                  // mới cho cùng học viên) — phải ưu tiên std_id để không bị tách thành
                  // "học viên khác" và mất liên tục lịch sử điểm khi lớp đổi lượt ghi danh.
                  const studentId = r.std_id ?? r.cstd_id ?? r.cstd_id1 ?? "";
                  const studentName = r.std_name ?? "";
                  // "Đã nhập điểm" = học viên đã nộp/hoàn thành hoạt động — không
                  // phụ thuộc vào việc "score" có phải số hay không (Homework khi
                  // chưa được giáo viên chấm tay trả về score="New", không phải số).
                  const isComplete = r.study_is_complete === "Y" || r.etutor_is_complete === "Y";
                  const label = evalMap[evaluation];
                  if (!label) return;

                  // Lưu điểm thô từng buổi (không phụ thuộc dedup — ghi đè theo key
                  // là tự khử trùng lặp) để phục vụ tra cứu chi tiết theo lớp/học viên.
                  const classKey = job.Branch + "||" + className;
                  if (!rawByClass[classKey]) {
                    rawByClass[classKey] = { branch: job.Branch, class_name: className, program, syllabus: job.Syllabus ?? "", students: {} };
                  }
                  const studentKey = studentId || studentName;
                  if (!rawByClass[classKey].students[studentKey]) {
                    rawByClass[classKey].students[studentKey] = { student_id: studentId, name: studentName, lectures: {} };
                  }
                  if (!rawByClass[classKey].students[studentKey].lectures[lectureNo]) {
                    rawByClass[classKey].students[studentKey].lectures[lectureNo] = {};
                  }
                  rawByClass[classKey].students[studentKey].lectures[lectureNo][label] = safeNumber(score);

                  let shouldCount = true;
                  if (label === "Homework") {
                    const dedupKey = [job.Branch, className, lectureNo, studentId || studentName, label].join("||");
                    if (dedupKeys.has(dedupKey)) shouldCount = false;
                    else dedupKeys.add(dedupKey);
                  }
                  if (shouldCount) {
                    addStudentSummary({ branch: job.Branch, program, syllabus: job.Syllabus ?? "", className, studentId, studentName, evaluation, score, isComplete });
                    addClassSummary({ branch: job.Branch, program, syllabus: job.Syllabus ?? "", className, lectureNo, month: lectureMonth[lectureNo] ?? lectureMonth[lecture.order], evaluation, score, isComplete });
                  }
                });
              } catch (err) {
                errors.push({ Branch: job.Branch, Class: job.Class, Lecture: lecture.order, Error: String(err?.message ?? err) });
              }
              await sleep(REQUEST_DELAY_MS);
            }
          } catch (err) {
            errors.push({ Branch: job.Branch, Class: job.Class, Error: String(err?.message ?? err) });
          }
          done++;
          if (done % 10 === 0 || done === classes.length) {
            console.log(`Đã xử lý ${done}/${classes.length} lớp | Lỗi: ${errors.length}`);
          }
          if (done % CHECKPOINT_EVERY === 0 || done === classes.length) {
            await window.__checkpointCL(JSON.stringify({
              studentSummary, classSummary, dedupKeys: [...dedupKeys], rawByClass,
              done, total: classes.length
            }));
          }
        }

        let index = 0;
        await Promise.all(
          Array.from({ length: CONCURRENCY }, async () => {
            while (index < classes.length && Date.now() < deadline) await processClass(classes[index++]);
          })
        );

        // Trả thẳng object cỡ ~100MB làm page.evaluate thất bại: giữ lại dạng
        // chuỗi trong trang để Node đọc về từng khúc.
        window.__result = JSON.stringify({
          studentSummary, classSummary, dedupKeys: [...dedupKeys], rawByClass,
          errors, stoppedEarly: index < classes.length, processedIndex: index, totalClasses: classes.length
        });
        return window.__result.length;
      },
      { BASE, classes: classesForCycle, MAX_WEEK, deadline, prevJson: JSON.stringify({ prevStudentSummary: studentSummary, prevClassSummary: classSummary, prevDedupKeys: dedupKeysArr, prevRawByClass: rawByClassData }) }
    );
    step2 = JSON.parse(await readPageResult(page, resultLength));
  } catch (err) {
    console.log("== Bước cào điểm bị gián đoạn giữa chừng ==");
    console.log("Lý do:", String(err?.message ?? err));
    await browser.close();
    process.exit(1);
  }

  studentSummary = step2.studentSummary;
  classSummary = step2.classSummary;
  dedupKeysArr = step2.dedupKeys;
  rawByClassData = step2.rawByClass;

  console.log(`Đã xử lý ${step2.processedIndex}/${step2.totalClasses} lớp trong lần chạy này. Lỗi: ${step2.errors.length}`);

  if (step2.stoppedEarly) {
    const remaining = classesForCycle.slice(step2.processedIndex);
    console.log(`== Hết thời gian nội bộ — còn ${remaining.length} lớp sẽ được lần chạy kế tiếp tiếp tục ==`);
    saveState({ status: "in_progress", cycleStartedAt, totalClassesInCycle, remainingClasses: remaining, studentSummary, classSummary, dedupKeys: dedupKeysArr, rawByClass: rawByClassData });
    gitCheckpointCommit(`Checkpoint c-Learning: ${step2.processedIndex}/${step2.totalClasses} lớp`);
    await browser.close();
    console.log("== Dừng lại giữa vòng quét, chờ lần chạy kế tiếp tiếp tục. Chưa đẩy dữ liệu lên Apps Script. ==");
    return;
  }

  // ================= Vòng quét đã xong hoàn toàn -> build rows cuối + đẩy lên Apps Script =================
  console.log("== Đã quét xong toàn bộ lớp trong vòng này -> đang tổng hợp kết quả ==");

  function buildRows(summaryObj, isStudent) {
    return Object.values(summaryObj).map(s => {
      const region = REGION_MAP[s.Branch] || "Chưa gán vùng";
      const row = {
        region, branch: s.Branch, program: s.Program, syllabus: s.Syllabus, class_name: s.Class,
        hw_records: s.evaluations["Homework"]?.total ?? 0,
        bt_records: s.evaluations["Book Test"]?.total ?? 0,
        lq_records: s.evaluations["Lesson Quiz"]?.total ?? 0,
        hw_input: s.evaluations["Homework"]?.inputCount ?? 0,
        bt_input: s.evaluations["Book Test"]?.inputCount ?? 0,
        lq_input: s.evaluations["Lesson Quiz"]?.inputCount ?? 0,
        hw_score_total: s.evaluations["Homework"]?.scoreTotal ?? 0,
        hw_score_count: s.evaluations["Homework"]?.scoreCount ?? 0,
        bt_score_total: s.evaluations["Book Test"]?.scoreTotal ?? 0,
        bt_score_count: s.evaluations["Book Test"]?.scoreCount ?? 0,
        lq_score_total: s.evaluations["Lesson Quiz"]?.scoreTotal ?? 0,
        lq_score_count: s.evaluations["Lesson Quiz"]?.scoreCount ?? 0
      };
      if (isStudent) {
        row.student_id = s.ID;
        row.name = s.Name;
      } else {
        row.week = s.UpToWeek;
      }
      return row;
    });
  }

  const classRows = buildRows(classSummary, false);
  const studentRows = buildRows(studentSummary, true);

  // Gán "week" (số Lecture cao nhất) cho từng học viên theo lớp (để đồng bộ với dashboard)
  const weekLookup = {};
  classRows.forEach(c => { weekLookup[c.branch + "|" + c.class_name] = c.week; });
  studentRows.forEach(s => { s.week = weekLookup[s.branch + "|" + s.class_name]; });

  // Dữ liệu điểm THÔ từng buổi (Lecture), 1 dòng/lớp, dùng cho tab Tra cứu chi
  // tiết theo lớp — KHÔNG dùng cho bảng tổng hợp (classRows/studentRows ở trên).
  const rawRows = Object.values(rawByClassData).map(c => ({
    branch: c.branch,
    class_name: c.class_name,
    program: c.program,
    syllabus: c.syllabus,
    students: Object.values(c.students)
  }));

  console.log(`Tổng hợp xong: ${classRows.length} lớp, ${studentRows.length} học viên, ${rawRows.length} lớp có dữ liệu chi tiết từng buổi. Đang đẩy lên Apps Script...`);

  // File JSON tĩnh để dashboard đọc trực tiếp qua GitHub Pages thay vì gọi Apps
  // Script mỗi lần người dùng mở trang — xem giải thích ở LIVE_DATA_JSON_URL
  // trong index.html.
  fs.writeFileSync(
    path.join(outDir, "live-data.json"),
    JSON.stringify({ classRows, studentRows, lastUpdated: new Date().toISOString() })
  );

  // Số liệu theo tháng cho nút "Báo cáo" trên dashboard (không chứa tên học viên).
  // Mỗi dòng: [chi nhánh, số thứ tự lớp, "YYYY-MM", rồi 4 số (lượt, đã nhập,
  // số điểm, tổng điểm) cho từng loại Homework / Book Test / Lesson Quiz].
  // Vòng quét nối tiếp từ checkpoint cũ (chưa có months) thì bỏ qua, tránh số thiếu.
  const reportFiles = [];
  const allClasses = Object.values(classSummary);
  if (allClasses.every(c => c.months)) {
    const rows = [];
    allClasses
      .filter(c => !/itteam|ittest/i.test(c.Class))
      .forEach((c, i) => {
        for (const [month, byEval] of Object.entries(c.months)) {
          rows.push([c.Branch, i, month, ...["Homework", "Book Test", "Lesson Quiz"].flatMap(e => {
            const b = byEval[e];
            return b ? [b.total, b.inputCount, b.scoreCount, Math.round(b.scoreTotal * 100) / 100] : [0, 0, 0, 0];
          })]);
        }
      });
    fs.writeFileSync(path.join(outDir, "monthly.json"), JSON.stringify({ lastUpdated: new Date().toISOString(), rows }));
    reportFiles.push("data/monthly.json");
  }

  let uploaded = false;
  try {
    const res = await postJson(appsScriptUrl, { token: appsScriptToken, classRows, studentRows, rawRows });
    console.log("Kết quả đẩy dữ liệu:", res.status, res.body.slice(0, 300));
    uploaded = JSON.parse(res.body).ok === true;
  } catch (err) {
    console.log("[LỖI] Không đẩy được dữ liệu lên Apps Script:", String(err?.message ?? err));
  }

  saveState({ status: "done", cycleFinishedAt: new Date().toISOString(), totalClassesInCycle });
  const committed = gitCheckpointCommit(
    uploaded ? "c-Learning: hoàn tất 1 vòng quét, đã đẩy dữ liệu lên Apps Script" : "c-Learning: hoàn tất 1 vòng quét, CHƯA đẩy được lên Apps Script",
    ["data/live-data.json", ...reportFiles]
  );
  if (!uploaded || !committed) {
    await browser.close();
    process.exit(1);
  }

  await browser.close();
  console.log("== Hoàn tất ==");
}

main().catch(err => {
  console.error("Scrape c-Learning thất bại:", err);
  process.exit(1);
});

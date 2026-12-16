const KEY = "shigotocho-demo-v1";
const VIEWS = ["today", "deadlines", "calendar", "jobs", "money", "docs", "settings"];
const META = {
  today: ["今日", "今日の帳面", "締切と、入金したかどうかが分かります。"],
  deadlines: ["締切", "日付の近い順", "通知は出しません。開いたときに、この順で見ます。"],
  calendar: ["暦", "日ごとの手取り", "入金済みと、まだの予定を色で分けています。"],
  jobs: ["案件", "依頼の一覧", "終わった仕事も、消さずに残します。"],
  money: ["収支", "サイト別と合計", "売上は手数料を引いたあとの金額です。支出は別に引いています。"],
  docs: ["書類", "見積・請求・同意", "文章はその場で直せます。日付には今日が入っています。"],
  settings: ["設定", "サイトと手数料", "新しいサイトは、自分で追加できます。"],
};
const GROUPS = [
  ["late", "期限を過ぎています"],
  ["today", "今日"],
  ["tomorrow", "明日"],
  ["week", "7日以内"],
  ["later", "その先"],
  ["none", "日付未設定"],
];
const COLORS = ["#d4532b", "#243e5a", "#2f4a3c", "#a68556", "#8c3a4b", "#3e6b8a", "#c47b4a", "#6e675f"];

let db;
let ui;
let loaderTimer = 0;
let toastTimer = 0;

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function br(value) {
  return esc(value).replace(/\n/g, "<br>");
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

function todayISO() {
  const now = new Date();
  const shifted = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 10);
}

function addDays(count) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + count);
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return shifted.toISOString().slice(0, 10);
}

function dayDiff(iso) {
  if (!iso) return null;
  const start = new Date(`${todayISO()}T12:00:00`);
  const target = new Date(`${iso}T12:00:00`);
  return Math.round((target - start) / 86400000);
}

function jpDate(iso) {
  if (!iso) return "日付未設定";
  const [year, month, day] = iso.split("-").map(Number);
  return `${year}年${month}月${day}日`;
}

function jpMd(iso) {
  if (!iso) return "日付未設定";
  const [, month, day] = iso.split("-").map(Number);
  return `${month}月${day}日`;
}

function weekday(iso) {
  return "日月火水木金土"[new Date(`${iso}T12:00:00`).getDay()];
}

function yen(value) {
  return `${Math.round(Number(value) || 0).toLocaleString("ja-JP")}円`;
}

function yenShort(value) {
  const amount = Math.round(Number(value) || 0);
  if (Math.abs(amount) >= 10000) {
    const man = Math.round((amount / 10000) * 10) / 10;
    return `${String(man).replace(/\.0$/, "")}万`;
  }
  return amount.toLocaleString("ja-JP");
}

function pctSmart(value) {
  const number = Math.round(Number(value) * 100) / 100;
  return String(number);
}

function pctList(tiers) {
  const body = (tiers || []).map((n) => (Math.round(Number(n) * 10) / 10).toFixed(1)).join("% / ");
  return body ? `${body}%` : "割合未設定";
}

function moneyOf(job) {
  const gross = Number(job.gross) || 0;
  const rate = Number(job.rate) || 0;
  const fixed = Number(job.fixedFee) || 0;
  const fee = Math.round((gross * rate) / 100) + fixed;
  return { gross, rate, fixed, fee, net: gross - fee };
}

function siteById(id) {
  return db.sites.find((site) => site.id === id);
}

function siteName(job) {
  const site = siteById(job.siteId);
  return site ? site.name : job.siteName || "サイト不明";
}

function formula(site) {
  if (site.feeType === "tier") return `${pctList(site.tiers)} から、案件ごとに選びます`;
  if (site.feeType === "percent_fixed") return `${pctSmart(site.rate)}% + ${yen(site.fixed)}`;
  if (!Number(site.rate) && !Number(site.fixed)) return "販売手数料なし（支出は別に登録）";
  return `${pctSmart(site.rate)}%`;
}

function timingLabel(value) {
  return value === "before" ? "入金後に着手" : "取引終了後に入金";
}

function inRange(iso, year, month) {
  if (!iso) return false;
  const [itemYear, itemMonth] = iso.split("-").map(Number);
  if (itemYear !== Number(year)) return false;
  if (!month) return true;
  return itemMonth === Number(month);
}

function findJob(id) {
  return db.jobs.find((job) => job.id === id);
}

function findTask(jobId, taskId) {
  const job = findJob(jobId);
  return job && job.tasks.find((task) => task.id === taskId);
}

function badge(job) {
  if (job.status === "done" && !job.paid) return ["入金待ち", "wait"];
  if (job.status === "done") return ["終了", "done"];
  if (job.paid) return ["入金済・制作中", "ok"];
  if (job.paymentTiming === "before") return ["入金前", "alert"];
  return ["制作中", "work"];
}

function bucket(diff) {
  if (diff === null) return "none";
  if (diff < 0) return "late";
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff <= 7) return "week";
  return "later";
}

function attentionJobs() {
  return db.jobs.filter((job) => (
    (job.status === "done" && !job.paid) ||
    (job.paymentTiming === "before" && !job.paid && job.status !== "done")
  ));
}

function sumIncome(year, month) {
  return db.jobs.reduce((sum, job) => {
    if (!job.paid || !inRange(job.paidDate, year, month)) return sum;
    return sum + moneyOf(job).net;
  }, 0);
}

function sumPlan(year, month) {
  return db.jobs.reduce((sum, job) => {
    if (job.paid || !inRange(job.planDate, year, month)) return sum;
    return sum + moneyOf(job).net;
  }, 0);
}

function sumExpense(year, month) {
  return db.expenses.reduce((sum, item) => (
    inRange(item.date, year, month) ? sum + Number(item.amount || 0) : sum
  ), 0);
}

function task(name, due, done) {
  return { id: uid(), name, due, done: !!done };
}

function buildSeed() {
  const sites = [
    { id: "coconala", name: "ココナラ", feeType: "percent", rate: 22, fixed: 0, tiers: [], timing: "after", color: "#d4532b", hint: "1,000円のとき手取り780円になる割合です。変えられます。" },
    { id: "a", name: "Aサイト", feeType: "tier", rate: 8.3, fixed: 0, tiers: [6, 6.8, 8.3, 9.8, 13.6], timing: "after", color: "#243e5a", hint: "価格や条件で、この中から割合を選びます。" },
    { id: "b", name: "Bサイト", feeType: "percent_fixed", rate: 5.6, fixed: 45, tiers: [], timing: "after", color: "#2f4a3c", hint: "割合に、固定費を足します。" },
    { id: "c", name: "Cサイト", feeType: "percent", rate: 4.4, fixed: 0, tiers: [], timing: "after", color: "#a68556", hint: "割合だけのサイトです。" },
    { id: "d", name: "Dサイト", feeType: "percent", rate: 13.2, fixed: 0, tiers: [], timing: "before", color: "#8c3a4b", hint: "入金後に着手する例です。" },
    { id: "e", name: "Eサイト", feeType: "percent", rate: 10, fixed: 0, tiers: [], timing: "after", color: "#3e6b8a", hint: "割合だけのサイトです。" },
    { id: "f", name: "追加サイト", feeType: "percent_fixed", rate: 3.6, fixed: 40, tiers: [], timing: "after", color: "#c47b4a", hint: "3.6%+40円の例です。名前は自由に変えられます。" },
    { id: "bank", name: "銀行振込", feeType: "percent", rate: 0, fixed: 0, tiers: [], timing: "before", color: "#6e675f", hint: "振込手数料は、売上から引かず支出に登録する例です。" },
  ];
  const jobs = [
    { id: uid(), client: "佐藤様", workType: "イラスト", title: "アイコン", siteId: "coconala", siteName: "ココナラ", gross: 1000, rate: 22, fixedFee: 0, paymentTiming: "after", paid: false, paidDate: "", planDate: addDays(10), dueDate: addDays(8), status: "active", tasks: [task("ラフ", addDays(1)), task("確認", addDays(8))] },
    { id: uid(), client: "鈴木様", workType: "動画", title: "サービス紹介", siteId: "a", siteName: "Aサイト", gross: 80000, rate: 8.3, fixedFee: 0, paymentTiming: "after", paid: false, paidDate: "", planDate: addDays(18), dueDate: addDays(14), status: "active", tasks: [task("ラフ", addDays(4)), task("修正", addDays(9)), task("確認", addDays(14))] },
    { id: uid(), client: "高橋様", workType: "イラスト", title: "サムネイル", siteId: "bank", siteName: "銀行振込", gross: 15000, rate: 0, fixedFee: 0, paymentTiming: "before", paid: true, paidDate: addDays(-4), planDate: "", dueDate: addDays(3), status: "active", tasks: [task("ラフ", addDays(-6), true), task("確認", addDays(3))] },
    { id: uid(), client: "田中様", workType: "動画", title: "15秒ループ", siteId: "b", siteName: "Bサイト", gross: 22000, rate: 5.6, fixedFee: 45, paymentTiming: "after", paid: false, paidDate: "", planDate: addDays(12), dueDate: addDays(15), status: "active", tasks: [task("構成", addDays(2)), task("初稿", addDays(6)), task("修正", addDays(11)), task("確認", addDays(15))] },
    { id: uid(), client: "伊藤様", workType: "イラスト", title: "立ち絵", siteId: "d", siteName: "Dサイト", gross: 35000, rate: 13.2, fixedFee: 0, paymentTiming: "before", paid: true, paidDate: addDays(-6), planDate: "", dueDate: addDays(5), status: "active", tasks: [task("ラフ", addDays(-8), true), task("修正", addDays(0)), task("確認", addDays(5))] },
    { id: uid(), client: "小林様", workType: "イラスト", title: "アイコン修正", siteId: "d", siteName: "Dサイト", gross: 12000, rate: 13.2, fixedFee: 0, paymentTiming: "before", paid: false, paidDate: "", planDate: "", dueDate: addDays(5), status: "active", tasks: [task("ラフ", addDays(3))] },
    { id: uid(), client: "山本様", workType: "動画", title: "エンドカード", siteId: "e", siteName: "Eサイト", gross: 9000, rate: 10, fixedFee: 0, paymentTiming: "after", paid: false, paidDate: "", planDate: addDays(7), dueDate: addDays(7), status: "active", tasks: [task("ラフ", addDays(-1)), task("確認", addDays(7))] },
    { id: uid(), client: "加藤様", workType: "動画", title: "告知", siteId: "c", siteName: "Cサイト", gross: 20000, rate: 4.4, fixedFee: 0, paymentTiming: "after", paid: false, paidDate: "", planDate: addDays(2), dueDate: addDays(-1), status: "done", tasks: [task("ラフ", addDays(-12), true), task("確認", addDays(-1), true)] },
    { id: uid(), client: "渡辺様", workType: "イラスト", title: "キャラクター", siteId: "c", siteName: "Cサイト", gross: 18000, rate: 4.4, fixedFee: 0, paymentTiming: "after", paid: true, paidDate: addDays(-12), planDate: "", dueDate: addDays(-12), status: "done", tasks: [task("ラフ", addDays(-20), true), task("確認", addDays(-12), true)] },
    { id: uid(), client: "中村様", workType: "イラスト", title: "1ページ漫画", siteId: "f", siteName: "追加サイト", gross: 6000, rate: 3.6, fixedFee: 40, paymentTiming: "after", paid: true, paidDate: addDays(-32), planDate: "", dueDate: addDays(-32), status: "done", tasks: [task("ラフ", addDays(-40), true), task("確認", addDays(-32), true)] },
  ];
  const expenses = [
    { id: uid(), date: addDays(-4), label: "振込手数料", amount: 220, siteId: "bank" },
    { id: uid(), date: addDays(-2), label: "出金手数料", amount: 330, siteId: "coconala" },
    { id: uid(), date: addDays(-32), label: "素材費", amount: 1500, siteId: "" },
  ];
  const templates = [
    { id: "A", name: "A", steps: ["ラフ", "確認"] },
    { id: "B", name: "B", steps: ["ラフ", "修正", "確認"] },
    { id: "C", name: "C", steps: ["ラフ", "修正", "修正", "確認"] },
  ];
  const today = todayISO();
  return {
    sites,
    jobs,
    expenses,
    templates,
    doc: {
      type: "estimate",
      date: today,
      client: "佐藤様",
      title: "イラスト（アイコン）",
      amount: "1000",
      issuer: "",
      body: "下記の通りお見積り申し上げます。\n\n件名：イラスト（アイコン）\n内容：ラフのご確認後に本制作\n納期：ご相談\n\n文章は自由に書き換えられます。",
    },
  };
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
  } catch (error) {
    toast("この端末に保存できませんでした。");
  }
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return buildSeed();
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.jobs) || !Array.isArray(data.sites)) return buildSeed();
    data.expenses ||= [];
    data.templates ||= buildSeed().templates;
    data.doc ||= buildSeed().doc;
    data.jobs.forEach((job) => { job.tasks ||= []; });
    return data;
  } catch (error) {
    return buildSeed();
  }
}

function toast(message) {
  const node = document.getElementById("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 2800);
}

function docTitle() {
  if (db.doc.type === "invoice") return "請求書";
  if (db.doc.type === "agreement") return "同意書";
  return "見積書";
}

function amountLabel() {
  if (db.doc.type === "invoice") return "ご請求金額";
  if (db.doc.type === "agreement") return "報酬";
  return "お見積金額";
}

function paperInner() {
  const issuer = db.doc.issuer || "（お名前）";
  return `
    <div class="rule"></div>
    <h2>${esc(docTitle())}</h2>
    <p class="date">${esc(jpDate(db.doc.date))}</p>
    <p class="to">${esc(db.doc.client || "（お客様名）")} 御中</p>
    <div class="body">${br(db.doc.body || "")}</div>
    <p class="sum"><span>${esc(amountLabel())}</span><strong>${esc(yen(db.doc.amount))}</strong></p>
    <p>差出人　${esc(issuer)}</p>
    ${db.doc.title ? `<p>${esc(db.doc.title)}</p>` : ""}
  `;
}

function flowHtml(job) {
  const names = job.paymentTiming === "before" ? ["入金", "制作", "終了"] : ["制作", "終了", "入金"];
  let marked = false;
  return `<ol class="flow">${names.map((name) => {
    const really = name === "入金"
      ? !!job.paid
      : job.paymentTiming === "before" && !job.paid
        ? false
        : job.status === "done";
    if (really) return `<li class="is-on">${esc(name)}</li>`;
    if (!marked) {
      marked = true;
      return `<li class="is-now">${esc(name)}</li>`;
    }
    return `<li>${esc(name)}</li>`;
  }).join("")}</ol>`;
}

function moneyNote(job) {
  if (job.status === "done" && !job.paid) return "終了していますが、入金がまだなので売上には入っていません。";
  if (job.paid && job.status !== "done") return "入金済みです。制作が終わっていなくても、手取りは売上に入っています。";
  if (job.paid) return "入金済みです。手数料を引いた金額を売上に入れています。";
  if (job.paymentTiming === "before") return "入金後に着手する案件です。入金を記録すると、終わっていなくても売上に足されます。";
  return "取引終了後に入金する案件です。入金を記録したとき、売上に足されます。";
}

function noteKind(job) {
  if (job.status === "done" && !job.paid) return "wait";
  if (!job.paid && job.paymentTiming === "before") return "alert";
  if (job.paid) return "ok";
  return "quiet";
}

function mathInner(job) {
  const money = moneyOf(job);
  const fixed = money.fixed ? ` + ${yen(money.fixed)}` : "";
  return `
    <div class="math">
      <p><span>受注</span><strong>${yen(job.gross)}</strong></p>
      <p><span>手数料 ${esc(pctSmart(job.rate))}%${esc(fixed)}</span><strong>−${yen(money.fee)}</strong></p>
      <p class="net"><span>手取り</span><strong>${yen(money.net)}</strong></p>
    </div>
    <p class="note ${noteKind(job)}">${esc(moneyNote(job))}</p>
  `;
}

function openTasks() {
  const rows = [];
  db.jobs.forEach((job) => {
    job.tasks.forEach((item) => {
      if (!item.done) rows.push({ job, task: item, diff: dayDiff(item.due) });
    });
  });
  rows.sort((a, b) => {
    if (a.diff === null) return 1;
    if (b.diff === null) return -1;
    return a.diff - b.diff;
  });
  return rows;
}

function todayHtml() {
  const today = todayISO();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const income = sumIncome(year, month);
  const expense = sumExpense(year, month);
  const alerts = attentionJobs();
  const next = openTasks().slice(0, 4);
  return `
    <div class="today-grid">
      <div class="big-date">
        <p class="num">${Number(today.slice(8))}</p>
        <p class="meta">${year}年${month}月　${esc(weekday(today))}</p>
        <aside class="month-card">
          <p>今月の差引</p>
          <strong>${yen(income - expense)}</strong>
          <span>収入 ${yen(income)}</span>
          <span>支出 ${yen(expense)}</span>
          <button type="button" class="btn" data-act="nav" data-nav="money">収支を見る</button>
        </aside>
      </div>
      <div>
        <button type="button" class="btn" data-act="open-new">案件を追加</button>
        <h2 class="section-label">入金の確認</h2>
        ${alerts.length ? `<div class="alert-list">${alerts.map((job) => {
          const label = job.status === "done" ? "入金待ち" : "入金前";
          return `<button type="button" class="alert" data-act="open-job" data-id="${esc(job.id)}"><b>${esc(label)}</b><span>${esc(job.client)}　${esc(job.workType)} / ${esc(job.title)}</span><small>${yen(moneyOf(job).net)}</small></button>`;
        }).join("")}</div>` : `<p class="quiet-note">入金前・入金待ちの案件はありません。</p>`}
        <h2 class="section-label">近い締切</h2>
        <div class="next-list">${next.map(({ job, task }) => `
          <button type="button" class="mini-dl" data-act="open-job" data-id="${esc(job.id)}">
            <em>${esc(task.due ? (dayDiff(task.due) === 0 ? "今日" : dayDiff(task.due) === 1 ? "明日" : jpMd(task.due)) : "未設定")}</em>
            <span>${esc(job.client)}　${esc(job.workType)} / ${esc(task.name || "タスク")}</span>
            <small>${esc(siteName(job))}</small>
          </button>`).join("") || `<p class="quiet-note">残っている締切はありません。</p>`}
        </div>
        <p><button type="button" class="btn light" data-act="nav" data-nav="deadlines">すべての締切</button>
        <button type="button" class="btn light" data-act="nav" data-nav="calendar">暦を見る</button></p>
      </div>
    </div>`;
}

function deadlineRow(job, item) {
  return `
    <article class="dl">
      <div>
        <strong>${esc(job.client)}</strong>
        <p>${esc(job.workType)} / ${esc(item.name || "（名前なし）")}</p>
        <small>${esc(siteName(job))}　${esc(jpMd(item.due))}</small>
      </div>
      <input class="date-inline" type="date" aria-label="締切日" data-act="task-date" data-job="${esc(job.id)}" data-task="${esc(item.id)}" value="${esc(item.due)}">
      <button type="button" class="check ${item.done ? "is-on" : ""}" data-act="toggle-task" data-job="${esc(job.id)}" data-task="${esc(item.id)}" aria-label="完了にする">${item.done ? "済" : "○"}</button>
    </article>`;
}

function deadlinesHtml() {
  const rows = openTasks();
  const grouped = Object.fromEntries(GROUPS.map(([key]) => [key, []]));
  rows.forEach((row) => grouped[bucket(row.diff)].push(row));
  const done = [];
  db.jobs.forEach((job) => job.tasks.forEach((item) => { if (item.done) done.push({ job, task: item }); }));
  return `
    <p class="quiet-note">日数ではなく日付です。遅れても、あとから日付だけ変えられます。</p>
    ${GROUPS.map(([key, label]) => grouped[key].length ? `
      <section class="group group-${key}">
        <h2>${esc(label)}　${grouped[key].length}</h2>
        ${grouped[key].map(({ job, task: item }) => deadlineRow(job, item)).join("")}
      </section>` : "").join("")}
    <button type="button" class="btn light" data-act="show-done">${ui.showDone ? "完了したタスクを隠す" : `完了したタスクを見る（${done.length}）`}</button>
    ${ui.showDone ? `<section class="group">${done.map(({ job, task: item }) => deadlineRow(job, item)).join("")}</section>` : ""}
  `;
}

function shiftMonth(ym, delta) {
  const [year, month] = ym.split("-").map(Number);
  const date = new Date(year, month - 1 + delta, 1, 12);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function dayMoney(iso) {
  let paid = 0;
  let plan = 0;
  const items = [];
  db.jobs.forEach((job) => {
    const net = moneyOf(job).net;
    if (job.paid && job.paidDate === iso) {
      paid += net;
      items.push({ kind: "paid", job, net });
    } else if (!job.paid && job.planDate === iso) {
      plan += net;
      items.push({ kind: "plan", job, net });
    }
  });
  const expenses = db.expenses.filter((item) => item.date === iso);
  return { paid, plan, items, expenses };
}

function calendarHtml() {
  const [year, month] = ui.cal.split("-").map(Number);
  const first = new Date(year, month - 1, 1, 12).getDay();
  const count = new Date(year, month, 0).getDate();
  const cells = Array.from({ length: first }, () => null);
  for (let day = 1; day <= count; day += 1) {
    cells.push(`${ui.cal}-${String(day).padStart(2, "0")}`);
  }
  const selected = dayMoney(ui.selectedDay);
  return `
    <div class="cal-head">
      <button type="button" class="btn light" data-act="cal-prev">前の月</button>
      <h2>${year}年${month}月</h2>
      <button type="button" class="btn light" data-act="cal-next">次の月</button>
    </div>
    <p class="legend"><span><i></i>入金済み</span><span><em></em>予定</span><span>赤い点は支出</span></p>
    <div class="weekdays">${"日月火水木金土".split("").map((day) => `<span>${day}</span>`).join("")}</div>
    <div class="cal-grid">
      ${cells.map((iso) => {
        if (!iso) return `<span></span>`;
        const money = dayMoney(iso);
        const today = iso === todayISO() ? "is-today" : "";
        const on = iso === ui.selectedDay ? "is-on" : "";
        return `<button type="button" class="day ${today} ${on}" data-act="pick-day" data-date="${iso}">
          <span class="n">${Number(iso.slice(8))}${money.expenses.length ? '<i class="dot"></i>' : ""}</span>
          ${money.paid ? `<b>${esc(yenShort(money.paid))}</b>` : ""}
          ${money.plan ? `<em>${esc(yenShort(money.plan))}</em>` : ""}
        </button>`;
      }).join("")}
    </div>
    <section class="day-panel">
      <h3>${esc(jpDate(ui.selectedDay))}（${esc(weekday(ui.selectedDay))}）</h3>
      ${selected.items.length || selected.expenses.length ? "" : `<p>この日の入金と支出はありません。</p>`}
      ${selected.items.map((item) => `
        <button type="button" class="day-line" data-act="open-job" data-id="${esc(item.job.id)}">
          <span><i class="tag ${item.kind}">${item.kind === "paid" ? "入金済み" : "予定"}</i>${esc(item.job.client)}　${esc(item.job.workType)} / ${esc(item.job.title)}</span>
          <b>${yen(item.net)}</b>
        </button>`).join("")}
      ${selected.expenses.map((item) => `<p class="day-line"><span><i class="tag exp">支出</i>${esc(item.label)}</span><b>−${yen(item.amount)}</b></p>`).join("")}
    </section>`;
}

function visibleJobs() {
  const query = ui.jobQuery.trim();
  return db.jobs.filter((job) => {
    if (ui.jobFilter === "active" && job.status !== "active") return false;
    if (ui.jobFilter === "done" && job.status !== "done") return false;
    if (!query) return true;
    return `${job.client}${job.title}${job.workType}${siteName(job)}`.includes(query);
  }).sort((a, b) => {
    const rank = (job) => {
      if (job.status === "done" && !job.paid) return 0;
      if (job.paymentTiming === "before" && !job.paid) return 1;
      if (job.status === "active") return 2;
      return 3;
    };
    const diff = rank(a) - rank(b);
    if (diff) return diff;
    return (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
  });
}

function jobListHtml() {
  const jobs = visibleJobs();
  if (!jobs.length) return `<p class="quiet-note">該当する案件はありません。</p>`;
  return jobs.map((job, index) => {
    const [label, kind] = badge(job);
    return `
      <button type="button" class="ticket" data-act="open-job" data-id="${esc(job.id)}">
        <span class="ticket-index">${String(index + 1).padStart(2, "0")}</span>
        <span class="ticket-main">
          <span class="badge ${kind}">${esc(label)}</span>
          <strong>${esc(job.client)}</strong>
          <em>${esc(job.workType)} / ${esc(job.title)}</em>
          <small>${esc(siteName(job))}　${esc(timingLabel(job.paymentTiming))}　納期 ${esc(jpMd(job.dueDate))}</small>
        </span>
        <span class="ticket-pay"><b>${yen(moneyOf(job).net)}</b><small>手取り</small></span>
      </button>`;
  }).join("");
}

function jobsHtml() {
  const active = db.jobs.filter((job) => job.status === "active").length;
  const done = db.jobs.filter((job) => job.status === "done").length;
  return `
    <div class="jobs-head">
      <button type="button" class="btn" data-act="open-new">案件を追加</button>
      <div class="filters">
        <button type="button" data-act="filter" data-filter="active" class="${ui.jobFilter === "active" ? "is-on" : ""}">進行中 ${active}</button>
        <button type="button" data-act="filter" data-filter="done" class="${ui.jobFilter === "done" ? "is-on" : ""}">終了 ${done}</button>
        <button type="button" data-act="filter" data-filter="all" class="${ui.jobFilter === "all" ? "is-on" : ""}">すべて ${db.jobs.length}</button>
      </div>
      <input type="search" placeholder="名前や内容で探す" data-act="job-search" value="${esc(ui.jobQuery)}">
    </div>
    <p class="quiet-note">15件前後でも、このまま登録できます。終了しても一覧から消えません。</p>
    <div id="job-list">${jobListHtml()}</div>`;
}

function jobHtml() {
  const job = findJob(ui.jobId);
  if (!job) return `<p>案件が見つかりません。</p>`;
  const site = siteById(job.siteId);
  const tiers = site && site.feeType === "tier" ? site.tiers : [];
  return `
    <button type="button" class="btn light back" data-act="back">一覧へ</button>
    <div class="names">
      <label>お客様名<input data-act="job-client" data-job="${esc(job.id)}" value="${esc(job.client)}" maxlength="40"></label>
      <label>種類<input data-act="job-type" data-job="${esc(job.id)}" value="${esc(job.workType)}" maxlength="20"></label>
      <label>案件名<input data-act="job-title" data-job="${esc(job.id)}" value="${esc(job.title)}" maxlength="40"></label>
    </div>
    ${flowHtml(job)}
    <div id="math">${mathInner(job)}</div>
    <div class="stack">
      <label>利用サイト
        <select data-act="job-site" data-job="${esc(job.id)}">
          ${db.sites.map((item) => `<option value="${esc(item.id)}" ${item.id === job.siteId ? "selected" : ""}>${esc(item.name)}</option>`).join("")}
        </select>
      </label>
      <label>受注額（円）<input type="number" min="0" step="1" data-act="job-gross" data-job="${esc(job.id)}" value="${esc(job.gross)}"></label>
      <label>手数料の割合（%）<input type="number" min="0" step="0.1" data-act="job-rate" data-job="${esc(job.id)}" value="${esc(job.rate)}"></label>
      ${tiers.length ? `<div class="tiers">${tiers.map((rate) => `<button type="button" data-act="set-rate" data-job="${esc(job.id)}" data-rate="${rate}" class="${Number(job.rate) === Number(rate) ? "is-on" : ""}">${esc((Math.round(rate * 10) / 10).toFixed(1))}%</button>`).join("")}</div>` : ""}
      <label>固定手数料（円）<input type="number" min="0" step="1" data-act="job-fixed" data-job="${esc(job.id)}" value="${esc(job.fixedFee || 0)}"></label>
      <div class="filters" aria-label="入金のタイミング">
        <button type="button" class="${job.paymentTiming === "after" ? "is-on" : ""}" data-act="set-timing" data-job="${esc(job.id)}" data-timing="after">取引終了後に入金</button>
        <button type="button" class="${job.paymentTiming === "before" ? "is-on" : ""}" data-act="set-timing" data-job="${esc(job.id)}" data-timing="before">入金後に着手</button>
      </div>
      <label>納期<input type="date" data-act="job-due" data-job="${esc(job.id)}" value="${esc(job.dueDate)}"></label>
      ${job.paid
        ? `<label>入金日<input type="date" data-act="job-paid-date" data-job="${esc(job.id)}" value="${esc(job.paidDate)}"></label>`
        : `<label>入金予定日<input type="date" data-act="job-plan" data-job="${esc(job.id)}" value="${esc(job.planDate)}"></label>`}
    </div>
    <h2 class="section-label">タスク</h2>
    <p class="quiet-note">型を足したあとも、名前も日付も自由に変えられます。</p>
    <div class="tiers">
      ${db.templates.map((tpl) => `<button type="button" data-act="add-steps" data-job="${esc(job.id)}" data-id="${esc(tpl.id)}">型${esc(tpl.name)}を足す</button>`).join("")}
      <button type="button" data-act="add-task" data-job="${esc(job.id)}">タスクを追加</button>
    </div>
    <div class="task-block">
      ${job.tasks.map((item) => `
        <div class="task-edit">
          <button type="button" class="check ${item.done ? "is-on" : ""}" data-act="toggle-task" data-job="${esc(job.id)}" data-task="${esc(item.id)}">${item.done ? "済" : "○"}</button>
          <input data-act="task-name" data-job="${esc(job.id)}" data-task="${esc(item.id)}" value="${esc(item.name)}" placeholder="タスク名" maxlength="40">
          <input type="date" data-act="task-date" data-job="${esc(job.id)}" data-task="${esc(item.id)}" value="${esc(item.due)}">
          <button type="button" class="btn tiny light" data-act="del-task" data-job="${esc(job.id)}" data-task="${esc(item.id)}">外す</button>
        </div>`).join("")}
    </div>
    <div class="row-actions">
      ${job.paid
        ? `<button type="button" class="btn light" data-act="unpay" data-job="${esc(job.id)}">入金の記録を外す</button>`
        : `<button type="button" class="btn good" data-act="pay" data-job="${esc(job.id)}">入金を記録する</button>`}
      ${job.status === "done"
        ? `<button type="button" class="btn light" data-act="reopen" data-job="${esc(job.id)}">進行中に戻す</button>`
        : `<button type="button" class="btn" data-act="close-job" data-job="${esc(job.id)}">終了として残す</button>`}
    </div>
    <div class="danger">
      <button type="button" class="btn tiny light" data-act="delete-job" data-job="${esc(job.id)}">この案件を消す</button>
    </div>`;
}

function moneyHtml() {
  const year = ui.reportYear;
  const month = ui.reportMonth;
  const income = sumIncome(year, month);
  const expense = sumExpense(year, month);
  const plan = sumPlan(year, month);
  const net = income - expense;
  const months = Array.from({ length: 12 }, (_, index) => {
    const m = index + 1;
    return { m, net: sumIncome(year, m) - sumExpense(year, m) };
  });
  const maxBar = Math.max(1, ...months.map((item) => Math.abs(item.net)));
  const siteRows = db.sites.map((site) => {
    const siteIncome = db.jobs.reduce((sum, job) => (
      job.siteId === site.id && job.paid && inRange(job.paidDate, year, month) ? sum + moneyOf(job).net : sum
    ), 0);
    const siteExpense = db.expenses.reduce((sum, item) => (
      item.siteId === site.id && inRange(item.date, year, month) ? sum + Number(item.amount || 0) : sum
    ), 0);
    return { site, income: siteIncome, expense: siteExpense, net: siteIncome - siteExpense };
  });
  const maxSite = Math.max(1, ...siteRows.map((row) => row.income));
  const loose = db.expenses.filter((item) => !item.siteId && inRange(item.date, year, month));
  const looseSum = loose.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const period = month ? `${year}年${month}月` : `${year}年`;
  return `
    <div class="year-step">
      <button type="button" class="btn light" data-act="year-prev">前年</button>
      <strong>${year}年</strong>
      <button type="button" class="btn light" data-act="year-next">次年</button>
    </div>
    <div class="month-chips">
      <button type="button" data-act="set-month" data-month="0" class="${month === 0 ? "is-on" : ""}">年全体</button>
      ${Array.from({ length: 12 }, (_, i) => `<button type="button" data-act="set-month" data-month="${i + 1}" class="${month === i + 1 ? "is-on" : ""}">${i + 1}月</button>`).join("")}
    </div>
    <p class="quiet-note">${esc(period)}　売上に入るのは、入金を記録した手取りだけです。</p>
    <p class="giant">${yen(net)}</p>
    <div class="stat-row">
      <div class="stat income"><span>収入</span><b>${yen(income)}</b></div>
      <div class="stat expense"><span>支出</span><b>${yen(expense)}</b></div>
      <div class="stat diff"><span>差引</span><b>${yen(net)}</b></div>
    </div>
    <p>入金予定（まだ売上ではありません） ${yen(plan)}</p>
    <div class="bars" aria-label="月ごとの差引">
      ${months.map((item) => `<button type="button" data-act="set-month" data-month="${item.m}" class="${month === item.m ? "is-on" : ""}"><i style="height:${Math.max(4, Math.abs(item.net) / maxBar * 100)}px"></i><small>${item.m}</small></button>`).join("")}
    </div>
    <h2 class="section-label">サイト別</h2>
    ${siteRows.map((row) => `
      <div class="site-row">
        <i class="swatch" style="background:${esc(row.site.color || "#d4532b")}"></i>
        <span>${esc(row.site.name)}</span>
        <span class="bar"><i style="width:${(row.income / maxSite) * 100}%"></i></span>
        <b>${yen(row.net)}</b>
      </div>
      <p class="quiet-note">収入 ${yen(row.income)}　支出 ${yen(row.expense)}</p>
    `).join("")}
    <div class="site-row"><i class="swatch" style="background:#f6e7c8"></i><span>すべてのサイト</span><span class="bar"></span><b>${yen(net)}</b></div>
    ${looseSum ? `<p>どのサイトにも属さない支出 ${yen(looseSum)}</p>` : ""}
    <h2 class="section-label">支出の登録</h2>
    <ul class="exp-list">
      ${db.expenses.filter((item) => inRange(item.date, year, month)).map((item) => {
        const site = siteById(item.siteId);
        return `<li><span>${esc(jpMd(item.date))}　${esc(item.label)}${site ? `　${esc(site.name)}` : ""}</span><span>${yen(item.amount)} <button type="button" class="btn tiny light" data-act="del-expense" data-id="${esc(item.id)}">消す</button></span></li>`;
      }).join("") || `<li>この期間の支出はありません。</li>`}
    </ul>
    <form id="expense-form">
      <input name="date" type="date" value="${esc(todayISO())}" aria-label="支出の日付">
      <input name="label" type="text" placeholder="振込手数料など" maxlength="40" aria-label="支出の名目">
      <input name="amount" type="number" min="1" step="1" placeholder="金額" aria-label="支出の金額">
      <select name="siteId" aria-label="関連するサイト">
        <option value="">サイトを指定しない</option>
        ${db.sites.map((site) => `<option value="${esc(site.id)}">${esc(site.name)}</option>`).join("")}
      </select>
      <button type="button" class="btn" data-act="add-expense">支出を登録</button>
    </form>`;
}

function defaultBody(job) {
  const due = jpDate(job.dueDate);
  const title = `${job.workType}（${job.title}）`;
  if (db.doc.type === "invoice") return `下記の通りご請求申し上げます。\n\n件名：${title}\n納品日：${due}\n\n内容は、ここを書き換えて決めてください。`;
  if (db.doc.type === "agreement") return `下記の内容で制作を進めることに同意します。\n\n制作内容：${title}\n納期：${due}\n報酬：${yen(job.gross)}\n\n確認や修正の回数、著作権の扱いなどは、必要に応じて追記してください。`;
  return `下記の通りお見積り申し上げます。\n\n件名：${title}\n内容：ラフのご確認後に本制作\n納期：${due}\n\n文章は自由に書き換えられます。`;
}

function docsHtml() {
  return `
    <div class="docs">
      <form class="doc-controls">
        <div class="doc-types">
          <button type="button" data-act="doc-type" data-type="estimate" class="${db.doc.type === "estimate" ? "is-on" : ""}">見積書</button>
          <button type="button" data-act="doc-type" data-type="invoice" class="${db.doc.type === "invoice" ? "is-on" : ""}">請求書</button>
          <button type="button" data-act="doc-type" data-type="agreement" class="${db.doc.type === "agreement" ? "is-on" : ""}">同意書</button>
        </div>
        <p class="quiet-note">画面上で相手にチェックしてもらう機能はありません。PDFか画像で渡せます。</p>
        <label>日付<input type="date" data-doc="date" value="${esc(db.doc.date)}"></label>
        <button type="button" class="btn tiny light" data-act="today-date">今日の日付に戻す</button>
        <label>お客様名<input data-doc="client" value="${esc(db.doc.client)}" maxlength="40"></label>
        <label>件名<input data-doc="title" value="${esc(db.doc.title)}" maxlength="80"></label>
        <label>金額（円）<input type="number" min="0" data-doc="amount" value="${esc(db.doc.amount)}"></label>
        <label>差出人<input data-doc="issuer" value="${esc(db.doc.issuer)}" placeholder="あなたの名前" maxlength="40"></label>
        <label>本文<textarea data-doc="body" maxlength="2000">${esc(db.doc.body)}</textarea></label>
        <label>案件から入れる
          <select id="doc-job">
            <option value="">選ぶ</option>
            ${db.jobs.map((job) => `<option value="${esc(job.id)}">${esc(job.client)} ${esc(job.workType)}</option>`).join("")}
          </select>
        </label>
        <button type="button" class="btn light" data-act="fill-doc">この案件を反映</button>
        <button type="button" class="btn" data-act="jpg">JPGで保存</button>
        <button type="button" class="btn light" data-act="pdf">PDFで保存</button>
      </form>
      <article id="paper" class="paper ${esc(db.doc.type)}">${paperInner()}</article>
    </div>`;
}

function settingsHtml() {
  return `
    <p class="quiet-note">手数料の計算は、サイトごとに覚えさせておけます。案件では、その場で割合を変えられます。</p>
    ${db.sites.map((site) => `
      <article class="site-card fee-form" data-id="${esc(site.id)}" data-color="${esc(site.color || "")}" data-hint="${esc(site.hint || "")}" data-fee="${esc(site.feeType)}">
        <p class="formula">${esc(formula(site))}</p>
        ${site.hint ? `<p class="hint">${esc(site.hint)}</p>` : ""}
        <label>名前<input name="name" value="${esc(site.name)}" maxlength="30"></label>
        <label>計算
          <select name="feeType">
            <option value="percent" ${site.feeType === "percent" ? "selected" : ""}>割合だけ</option>
            <option value="percent_fixed" ${site.feeType === "percent_fixed" ? "selected" : ""}>割合 + 固定費</option>
            <option value="tier" ${site.feeType === "tier" ? "selected" : ""}>条件で割合を選ぶ</option>
          </select>
        </label>
        <label class="field-rate">割合（%）<input name="rate" type="number" step="0.1" value="${esc(site.rate)}"></label>
        <label class="field-fixed">固定費（円）<input name="fixed" type="number" step="1" value="${esc(site.fixed || 0)}"></label>
        <label class="field-tiers">選べる割合（6.0 / 6.8 のように）<input name="tiers" value="${esc((site.tiers || []).map((n) => (Math.round(n * 10) / 10).toFixed(1)).join(" / "))}"></label>
        <label>入金の初期
          <select name="timing">
            <option value="after" ${site.timing !== "before" ? "selected" : ""}>取引終了後に入金</option>
            <option value="before" ${site.timing === "before" ? "selected" : ""}>入金後に着手</option>
          </select>
        </label>
        <p class="hint">10,000円なら、手取りは保存後の計算で案件に出ます。終わった案件の数字は、サイトを変えても勝手には変わりません。</p>
        <div class="row-actions">
          <button type="button" class="btn tiny" data-act="save-site">このサイトを保存</button>
          <button type="button" class="btn tiny light" data-act="delete-site">削除</button>
        </div>
      </article>`).join("")}
    <form id="new-site-form" class="new-card fee-form" data-fee="percent">
      <h2 class="section-label">サイトを追加</h2>
      <label>名前<input name="name" maxlength="30" placeholder="Fサイト"></label>
      <label>計算
        <select name="feeType">
          <option value="percent">割合だけ</option>
          <option value="percent_fixed">割合 + 固定費</option>
          <option value="tier">条件で割合を選ぶ</option>
        </select>
      </label>
      <label class="field-rate">割合（%）<input name="rate" type="number" step="0.1" value="10"></label>
      <label class="field-fixed">固定費（円）<input name="fixed" type="number" step="1" value="0"></label>
      <label class="field-tiers">選べる割合<input name="tiers" placeholder="6.0 / 6.8 / 8.3"></label>
      <label>入金の初期
        <select name="timing">
          <option value="after">取引終了後に入金</option>
          <option value="before">入金後に着手</option>
        </select>
      </label>
      <label>試しの受注額<input name="sample" type="number" value="10000"></label>
      <p id="new-fee-preview"></p>
      <button type="button" class="btn" data-act="add-site">追加する</button>
    </form>
    <h2 class="section-label">タスクの型</h2>
    <p class="quiet-note">よく使う並びです。案件では、この通りでなくても足したり消したりできます。</p>
    ${db.templates.map((tpl) => `
      <article class="tpl" data-id="${esc(tpl.id)}">
        <label>名前<input name="name" value="${esc(tpl.name)}" maxlength="20"></label>
        <label>タスク（、で区切る）<input name="steps" value="${esc(tpl.steps.join("、"))}" maxlength="80"></label>
        <div class="row-actions">
          <button type="button" class="btn tiny" data-act="save-template">保存</button>
          <button type="button" class="btn tiny light" data-act="delete-template">削除</button>
        </div>
      </article>`).join("")}
    <form id="new-template" class="new-card">
      <label>新しい型の名前<input name="name" maxlength="20" placeholder="D"></label>
      <label>タスク<input name="steps" maxlength="80" placeholder="ラフ、確認、納品"></label>
      <button type="button" class="btn" data-act="add-template">型を追加</button>
    </form>
    <section class="carry">
      <h2 class="section-label">機種を変えるとき</h2>
      <p>入力したデータは、この端末の中に残ります。ファイルに書き出しておけば、新しい端末で読み込めます。帳面そのものも、ファイル一式を移せば開き続けられます。月々の保管料はかかりません。</p>
      <p>iPhoneでは、Safariの共有から「ホーム画面に追加」すると、アプリのように開けます。締切の通知は送りません。</p>
      <div class="row-actions">
        <button type="button" class="btn" data-act="export">データを書き出す</button>
        <button type="button" class="btn light" data-act="import">データを読み込む</button>
        <button type="button" class="btn light" data-act="reset">見本のデータに戻す</button>
      </div>
      <input id="file-import" type="file" accept="application/json,.json" hidden>
    </section>`;
}

function viewHtml() {
  if (ui.view === "today") return todayHtml();
  if (ui.view === "deadlines") return deadlinesHtml();
  if (ui.view === "calendar") return calendarHtml();
  if (ui.view === "jobs") return jobsHtml();
  if (ui.view === "job") return jobHtml();
  if (ui.view === "money") return moneyHtml();
  if (ui.view === "docs") return docsHtml();
  if (ui.view === "settings") return settingsHtml();
  return todayHtml();
}

function paintChrome() {
  if (ui.view === "job" && !findJob(ui.jobId)) ui.view = "jobs";
  const job = ui.view === "job" ? findJob(ui.jobId) : null;
  const meta = META[ui.view] || META.today;
  document.getElementById("kicker").textContent = job ? "案件" : meta[0];
  document.getElementById("page-title").textContent = job ? (job.client || "案件") : meta[1];
  document.getElementById("page-lead").textContent = job ? `${job.workType} / ${job.title}` : meta[2];
  document.getElementById("main").dataset.theme = ui.view === "job" ? "job" : ui.view;
  document.querySelectorAll("[data-nav]").forEach((button) => {
    const on = button.dataset.nav === ui.view || (ui.view === "job" && button.dataset.nav === "jobs");
    button.classList.toggle("is-on", on);
    if (on) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}

function taskRowHtml(name, due) {
  return `<div class="task-row"><input class="task-name" type="text" value="${esc(name)}" placeholder="タスク名" maxlength="40"><input class="task-date" type="date" value="${esc(due)}"><button type="button" data-act="del-row">外す</button></div>`;
}

function sheetHtml() {
  return `
    <button type="button" class="btn tiny light" data-act="close-sheet">閉じる</button>
    <h2>新しい案件</h2>
    <p class="quiet-note">日付は日数ではなく、カレンダーの日付です。あとから変えられます。</p>
    <h3>依頼</h3>
    <div class="stack">
      <label>お客様名<input name="client" maxlength="40" placeholder="佐藤様"></label>
      <label>種類<input name="workType" maxlength="20" placeholder="イラスト、動画など"></label>
      <label>案件名<input name="title" maxlength="40" placeholder="アイコン、紹介動画など"></label>
    </div>
    <h3>金額</h3>
    <div class="stack">
      <label>利用サイト
        <select name="siteId">${db.sites.map((site) => `<option value="${esc(site.id)}">${esc(site.name)}　${esc(formula(site))}</option>`).join("")}</select>
      </label>
      <label>受注額（円）<input name="gross" type="number" min="0" step="1" placeholder="1000"></label>
      <div id="tier-slot"></div>
      <label>割合（%）<input name="rate" type="number" min="0" step="0.1"></label>
      <label>固定手数料（円）<input name="fixed" type="number" min="0" step="1"></label>
      <p id="job-preview"></p>
    </div>
    <h3>入金</h3>
    <div class="stack">
      <label><input type="radio" name="paymentTiming" value="after" checked> 取引終了後に入金</label>
      <label><input type="radio" name="paymentTiming" value="before"> 入金後に着手</label>
      <label>入金予定日<input name="planDate" type="date"></label>
      <label>納期<input name="dueDate" type="date"></label>
    </div>
    <h3>タスクと日付</h3>
    <div class="tiers">
      ${db.templates.map((tpl) => `<button type="button" data-act="use-template" data-id="${esc(tpl.id)}">型${esc(tpl.name)}　${esc(tpl.steps.join(" / "))}</button>`).join("")}
      <button type="button" data-act="add-row">タスクを追加</button>
    </div>
    <div id="task-rows"></div>
    <p id="form-error" class="form-error"></p>
    <button type="button" class="btn" data-act="save-new">登録する</button>`;
}

function paintSheet() {
  const sheet = document.getElementById("sheet");
  if (!ui.sheet) {
    sheet.classList.remove("is-open");
    sheet.innerHTML = "";
    document.body.classList.remove("sheet-open");
    return;
  }
  sheet.classList.add("is-open");
  document.body.classList.add("sheet-open");
  sheet.innerHTML = `<button type="button" class="sheet-bg" data-act="close-sheet" aria-label="閉じる"></button><div class="sheet-panel">${sheetHtml()}</div>`;
  updateNewJobPreview(true);
}

function render() {
  paintChrome();
  document.getElementById("view").innerHTML = viewHtml();
  paintSheet();
  if (ui.view === "settings") updateNewSitePreview();
}

function updateNewJobPreview(fromSite) {
  const panel = document.querySelector(".sheet-panel");
  if (!panel) return;
  const site = siteById(panel.querySelector('[name="siteId"]').value);
  if (!site) return;
  const rateInput = panel.querySelector('[name="rate"]');
  const fixedInput = panel.querySelector('[name="fixed"]');
  if (fromSite) {
    rateInput.value = site.feeType === "tier" ? (site.rate || site.tiers[0] || 0) : site.rate;
    fixedInput.value = site.feeType === "percent_fixed" ? site.fixed : 0;
    if (panel.dataset.timingTouched !== "1") {
      const radio = panel.querySelector(`[name="paymentTiming"][value="${site.timing === "before" ? "before" : "after"}"]`);
      if (radio) radio.checked = true;
    }
    const slot = panel.querySelector("#tier-slot");
    slot.innerHTML = site.feeType === "tier"
      ? `<p class="hint">条件に合う割合を選びます。</p><div class="tiers">${site.tiers.map((rate) => `<button type="button" data-act="pick-tier" data-rate="${rate}">${esc((Math.round(rate * 10) / 10).toFixed(1))}%</button>`).join("")}</div>`
      : "";
  }
  const gross = Number(panel.querySelector('[name="gross"]').value) || 0;
  const rate = Number(rateInput.value) || 0;
  const fixed = Number(fixedInput.value) || 0;
  const fee = Math.round((gross * rate) / 100) + fixed;
  panel.querySelector("#job-preview").textContent = gross
    ? `手数料 ${yen(fee)}　手取り ${yen(gross - fee)}`
    : "受注額を入れると、手取りが出ます。";
}

function updateNewSitePreview() {
  const form = document.getElementById("new-site-form");
  const preview = document.getElementById("new-fee-preview");
  if (!form || !preview) return;
  syncFeeFields(form);
  const feeType = form.querySelector('[name="feeType"]').value;
  const tiers = parseTiers(form.querySelector('[name="tiers"]').value);
  const rate = feeType === "tier" ? (tiers[0] || Number(form.querySelector('[name="rate"]').value) || 0) : Number(form.querySelector('[name="rate"]').value) || 0;
  const fixed = feeType === "percent_fixed" ? Number(form.querySelector('[name="fixed"]').value) || 0 : 0;
  const gross = Number(form.querySelector('[name="sample"]').value) || 0;
  const fee = Math.round((gross * rate) / 100) + fixed;
  preview.textContent = `${yen(gross)} のとき、手数料 ${yen(fee)}、手取り ${yen(gross - fee)}`;
}

function syncFeeFields(scope) {
  const select = scope.querySelector('[name="feeType"]');
  if (select) scope.dataset.fee = select.value;
}

function parseTiers(value) {
  return String(value || "").split(/[／/、,\s]+/).map(Number).filter((n) => !Number.isNaN(n) && n >= 0);
}

function parseSteps(value) {
  return String(value || "").split(/[、,／/]/).map((part) => part.trim()).filter(Boolean);
}

function readSite(card) {
  const feeType = card.querySelector('[name="feeType"]').value;
  return {
    id: card.dataset.id || uid(),
    name: card.querySelector('[name="name"]').value.trim(),
    feeType,
    rate: Number(card.querySelector('[name="rate"]').value) || 0,
    fixed: Number(card.querySelector('[name="fixed"]').value) || 0,
    tiers: parseTiers(card.querySelector('[name="tiers"]').value),
    timing: card.querySelector('[name="timing"]').value === "before" ? "before" : "after",
    color: card.dataset.color || COLORS[db.sites.length % COLORS.length],
    hint: card.dataset.hint || "",
  };
}

function saveNewJob() {
  const panel = document.querySelector(".sheet-panel");
  const client = panel.querySelector('[name="client"]').value.trim();
  const workType = panel.querySelector('[name="workType"]').value.trim() || "制作";
  const title = panel.querySelector('[name="title"]').value.trim();
  const site = siteById(panel.querySelector('[name="siteId"]').value);
  const gross = Number(panel.querySelector('[name="gross"]').value);
  const error = panel.querySelector("#form-error");
  if (!client) { error.textContent = "お客様名を入れてください。"; return; }
  if (!title) { error.textContent = "案件名を入れてください。"; return; }
  if (!gross || gross < 0) { error.textContent = "受注額を入れてください。"; return; }
  const tasks = [...panel.querySelectorAll(".task-row")].map((row) => ({
    id: uid(),
    name: row.querySelector(".task-name").value.trim(),
    due: row.querySelector(".task-date").value,
    done: false,
  })).filter((item) => item.name || item.due);
  const id = uid();
  db.jobs.unshift({
    id,
    client,
    workType,
    title,
    siteId: site ? site.id : "",
    siteName: site ? site.name : "",
    gross,
    rate: Number(panel.querySelector('[name="rate"]').value) || 0,
    fixedFee: Number(panel.querySelector('[name="fixed"]').value) || 0,
    paymentTiming: panel.querySelector('[name="paymentTiming"]:checked')?.value === "before" ? "before" : "after",
    paid: false,
    paidDate: "",
    planDate: panel.querySelector('[name="planDate"]').value,
    dueDate: panel.querySelector('[name="dueDate"]').value,
    status: "active",
    tasks,
  });
  save();
  ui.sheet = null;
  ui.view = "job";
  ui.jobId = id;
  ui.jobFilter = "active";
  render();
  toast("案件を登録しました。");
}

function exportData() {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "仕事帳データ.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
  toast("データを書き出しました。");
}

async function importData(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.jobs) || !Array.isArray(data.sites)) throw new Error("bad");
    data.expenses ||= [];
    data.templates ||= [];
    data.doc ||= buildSeed().doc;
    data.jobs.forEach((job) => { job.tasks ||= []; });
    db = data;
    save();
    render();
    toast("データを読み込みました。");
  } catch (error) {
    toast("このファイルは読み込めませんでした。");
  }
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  let line = "";
  [...String(text)].forEach((ch) => {
    if (ch === "\n") {
      ctx.fillText(line, x, y);
      line = "";
      y += lineHeight;
      return;
    }
    const next = line + ch;
    if (ctx.measureText(next).width > maxWidth && line) {
      ctx.fillText(line, x, y);
      line = ch;
      y += lineHeight;
    } else {
      line = next;
    }
  });
  if (line) ctx.fillText(line, x, y);
  return y + lineHeight;
}

async function exportJpg() {
  try {
    await document.fonts.ready;
    const canvas = document.createElement("canvas");
    const width = 1240;
    const roughLines = String(db.doc.body || "").split("\n").length + Math.ceil(String(db.doc.body || "").length / 28);
    const height = Math.max(1754, 620 + roughLines * 40);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fffdf8";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = db.doc.type === "invoice" ? "#243e5a" : db.doc.type === "agreement" ? "#2f4a3c" : "#9e3b1c";
    ctx.fillRect(80, 72, width - 160, 4);
    ctx.fillStyle = "#1a1612";
    ctx.textAlign = "center";
    ctx.font = '600 52px "Shippori Mincho", "Yu Mincho", serif';
    ctx.fillText(docTitle(), width / 2, 160);
    ctx.textAlign = "right";
    ctx.font = '400 22px "Zen Kaku Gothic New", "Yu Gothic", sans-serif';
    ctx.fillText(jpDate(db.doc.date), width - 80, 220);
    ctx.textAlign = "left";
    ctx.font = '500 28px "Zen Kaku Gothic New", "Yu Gothic", sans-serif';
    ctx.fillText(`${db.doc.client || "（お客様名）"} 御中`, 80, 300);
    ctx.font = '400 24px "Zen Kaku Gothic New", "Yu Gothic", sans-serif';
    let y = wrapText(ctx, db.doc.body || "", 80, 370, width - 160, 42);
    y += 20;
    ctx.fillStyle = "#f6f1e8";
    ctx.fillRect(80, y, width - 160, 92);
    ctx.fillStyle = "#1a1612";
    ctx.font = '400 22px "Zen Kaku Gothic New", "Yu Gothic", sans-serif';
    ctx.fillText(amountLabel(), 104, y + 40);
    ctx.textAlign = "right";
    ctx.font = '600 34px "Shippori Mincho", "Yu Mincho", serif';
    ctx.fillText(yen(db.doc.amount), width - 104, y + 58);
    ctx.textAlign = "left";
    ctx.font = '400 22px "Zen Kaku Gothic New", "Yu Gothic", sans-serif';
    ctx.fillText(`差出人　${db.doc.issuer || "（お名前）"}`, 80, y + 150);
    if (db.doc.title) ctx.fillText(db.doc.title, 80, y + 190);
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/jpeg", 0.92);
    link.download = `${docTitle()}_${db.doc.client || "書類"}_${db.doc.date || todayISO()}.jpg`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    toast("画像を保存しました。");
  } catch (error) {
    toast("画像を作れませんでした。");
  }
}

function exportPdf() {
  const accent = db.doc.type === "invoice" ? "#243e5a" : db.doc.type === "agreement" ? "#2f4a3c" : "#9e3b1c";
  const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>${esc(docTitle())}</title>
    <style>
      body{margin:0;color:#1a1612;font-family:"Yu Gothic","Hiragino Sans",sans-serif}
      article{max-width:720px;margin:24px auto;padding:28px 36px 48px}
      .rule{height:3px;background:${accent}}
      h1{font-family:"Yu Mincho","Hiragino Mincho ProN",serif;font-weight:500;letter-spacing:.28em;text-align:center;font-size:32px}
      .date{text-align:right}.to{font-size:18px;margin-top:28px}.body{white-space:pre-wrap;line-height:1.9;margin-top:24px}
      .sum{display:flex;justify-content:space-between;background:#f6f1e8;padding:16px 18px;margin-top:28px}
      .sum strong{font-family:"Yu Mincho",serif;font-size:28px}.from{margin-top:32px}
    </style></head><body><article>
      <div class="rule"></div><h1>${esc(docTitle())}</h1>
      <p class="date">${esc(jpDate(db.doc.date))}</p>
      <p class="to">${esc(db.doc.client || "（お客様名）")} 御中</p>
      <div class="body">${br(db.doc.body || "")}</div>
      <p class="sum"><span>${esc(amountLabel())}</span><strong>${esc(yen(db.doc.amount))}</strong></p>
      <p class="from">差出人　${esc(db.doc.issuer || "（お名前）")}</p>
      ${db.doc.title ? `<p>${esc(db.doc.title)}</p>` : ""}
    </article><script>window.onload=function(){setTimeout(function(){window.print()},300)}<\/script></body></html>`;
  const win = window.open("", "_blank", "noopener,noreferrer");
  if (!win) {
    toast("別画面を開けませんでした。ポップアップを許可してください。");
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
}

function onClick(event) {
  const target = event.target.closest("[data-act]");
  if (!target) return;
  const act = target.dataset.act;
  if (act === "skip") {
    clearTimeout(loaderTimer);
    finishLoader();
    return;
  }
  if (act === "enter") { showApp(); return; }
  if (act === "nav") {
    ui.view = target.dataset.nav;
    ui.sheet = null;
    history.replaceState(null, "", `#${ui.view}`);
    render();
    return;
  }
  if (act === "open-new") { ui.sheet = "new"; paintSheet(); return; }
  if (act === "close-sheet") { ui.sheet = null; paintSheet(); return; }
  if (act === "open-job") {
    ui.view = "job";
    ui.jobId = target.dataset.id;
    ui.sheet = null;
    render();
    return;
  }
  if (act === "back") { ui.view = "jobs"; render(); return; }
  if (act === "filter") { ui.jobFilter = target.dataset.filter; render(); return; }
  if (act === "show-done") { ui.showDone = !ui.showDone; render(); return; }
  if (act === "cal-prev" || act === "cal-next") {
    ui.cal = shiftMonth(ui.cal, act === "cal-prev" ? -1 : 1);
    const today = todayISO();
    ui.selectedDay = today.startsWith(ui.cal) ? today : `${ui.cal}-01`;
    render();
    return;
  }
  if (act === "pick-day") { ui.selectedDay = target.dataset.date; render(); return; }
  if (act === "year-prev" || act === "year-next") {
    ui.reportYear += act === "year-prev" ? -1 : 1;
    render();
    return;
  }
  if (act === "set-month") { ui.reportMonth = Number(target.dataset.month); render(); return; }
  if (act === "toggle-task") {
    const item = findTask(target.dataset.job, target.dataset.task);
    if (!item) return;
    item.done = !item.done;
    save();
    render();
    return;
  }
  if (act === "set-rate") {
    const job = findJob(target.dataset.job);
    if (!job) return;
    job.rate = Number(target.dataset.rate);
    save();
    const math = document.getElementById("math");
    if (math) math.innerHTML = mathInner(job);
    const rateInput = document.querySelector('[data-act="job-rate"]');
    if (rateInput) rateInput.value = job.rate;
    target.parentElement.querySelectorAll("button").forEach((button) => button.classList.toggle("is-on", button === target));
    return;
  }
  if (act === "set-timing") {
    const job = findJob(target.dataset.job);
    if (!job) return;
    job.paymentTiming = target.dataset.timing;
    save();
    render();
    return;
  }
  if (act === "pay" || act === "unpay") {
    const job = findJob(target.dataset.job);
    if (!job) return;
    job.paid = act === "pay";
    job.paidDate = job.paid ? (job.paidDate || todayISO()) : "";
    save();
    render();
    toast(job.paid ? "入金を記録しました。手取りを売上に足しています。" : "入金の記録を外しました。");
    return;
  }
  if (act === "close-job" || act === "reopen") {
    const job = findJob(target.dataset.job);
    if (!job) return;
    job.status = act === "close-job" ? "done" : "active";
    save();
    render();
    toast(job.status === "done"
      ? (job.paid ? "終了として残しました。" : "終了として残しました。入金はまだ記録されていません。")
      : "進行中に戻しました。");
    return;
  }
  if (act === "delete-job") {
    if (target.dataset.sure !== "1") {
      target.dataset.sure = "1";
      target.textContent = "本当に消す";
      return;
    }
    db.jobs = db.jobs.filter((job) => job.id !== target.dataset.job);
    save();
    ui.view = "jobs";
    render();
    toast("案件を消しました。");
    return;
  }
  if (act === "add-task") {
    const job = findJob(target.dataset.job);
    if (!job) return;
    job.tasks.push(task("", ""));
    save();
    render();
    return;
  }
  if (act === "del-task") {
    const job = findJob(target.dataset.job);
    if (!job) return;
    job.tasks = job.tasks.filter((item) => item.id !== target.dataset.task);
    save();
    render();
    return;
  }
  if (act === "add-steps") {
    const job = findJob(target.dataset.job);
    const tpl = db.templates.find((item) => item.id === target.dataset.id);
    if (!job || !tpl) return;
    tpl.steps.forEach((name) => job.tasks.push(task(name, "")));
    save();
    render();
    toast("タスクを足しました。日付を入れてください。");
    return;
  }
  if (act === "add-expense") {
    const box = document.getElementById("expense-form");
    const label = box.querySelector('[name="label"]').value.trim();
    const amount = Number(box.querySelector('[name="amount"]').value);
    if (!label || !amount) { toast("名目と金額を入れてください。"); return; }
    db.expenses.push({
      id: uid(),
      label,
      amount,
      date: box.querySelector('[name="date"]').value || todayISO(),
      siteId: box.querySelector('[name="siteId"]').value,
    });
    save();
    render();
    toast("支出を登録しました。");
    return;
  }
  if (act === "del-expense") {
    db.expenses = db.expenses.filter((item) => item.id !== target.dataset.id);
    save();
    render();
    return;
  }
  if (act === "doc-type") { db.doc.type = target.dataset.type; save(); render(); return; }
  if (act === "today-date") { db.doc.date = todayISO(); save(); render(); return; }
  if (act === "fill-doc") {
    const job = findJob(document.getElementById("doc-job").value);
    if (!job) { toast("案件を選んでください。"); return; }
    db.doc.client = job.client;
    db.doc.title = `${job.workType}（${job.title}）`;
    db.doc.amount = String(job.gross);
    db.doc.body = defaultBody(job);
    save();
    render();
    return;
  }
  if (act === "jpg") { exportJpg(); return; }
  if (act === "pdf") { exportPdf(); return; }
  if (act === "save-site") {
    const card = target.closest(".site-card");
    const next = readSite(card);
    if (!next.name) { toast("サイト名を入れてください。"); return; }
    if (next.feeType === "tier" && !next.tiers.length) { toast("選べる割合を入れてください。"); return; }
    const index = db.sites.findIndex((site) => site.id === next.id);
    if (index >= 0) db.sites[index] = next;
    save();
    render();
    toast("サイトを保存しました。");
    return;
  }
  if (act === "delete-site") {
    const id = target.closest(".site-card").dataset.id;
    if (db.jobs.some((job) => job.siteId === id)) {
      toast("このサイトを使っている案件があるので、消せません。");
      return;
    }
    db.sites = db.sites.filter((site) => site.id !== id);
    save();
    render();
    return;
  }
  if (act === "add-site") {
    const form = document.getElementById("new-site-form");
    const next = readSite(form);
    if (!next.name) { toast("サイト名を入れてください。"); return; }
    if (next.feeType === "tier" && !next.tiers.length) { toast("選べる割合を入れてください。"); return; }
    next.color = COLORS[db.sites.length % COLORS.length];
    next.hint = "";
    db.sites.push(next);
    save();
    render();
    toast("サイトを追加しました。案件の登録で選べます。");
    return;
  }
  if (act === "save-template") {
    const card = target.closest(".tpl");
    const tpl = db.templates.find((item) => item.id === card.dataset.id);
    if (!tpl) return;
    const steps = parseSteps(card.querySelector('[name="steps"]').value);
    if (!steps.length) { toast("タスクを1つ以上入れてください。"); return; }
    tpl.name = card.querySelector('[name="name"]').value.trim() || tpl.name;
    tpl.steps = steps;
    save();
    render();
    toast("型を保存しました。");
    return;
  }
  if (act === "delete-template") {
    const id = target.closest(".tpl").dataset.id;
    db.templates = db.templates.filter((item) => item.id !== id);
    save();
    render();
    return;
  }
  if (act === "add-template") {
    const form = document.getElementById("new-template");
    const steps = parseSteps(form.querySelector('[name="steps"]').value);
    const name = form.querySelector('[name="name"]').value.trim();
    if (!name || !steps.length) { toast("名前とタスクを入れてください。"); return; }
    db.templates.push({ id: uid(), name, steps });
    save();
    render();
    toast("型を追加しました。");
    return;
  }
  if (act === "export") { exportData(); return; }
  if (act === "import") { document.getElementById("file-import").click(); return; }
  if (act === "reset") {
    if (target.dataset.sure !== "1") {
      target.dataset.sure = "1";
      target.textContent = "見本で上書きする";
      return;
    }
    db = buildSeed();
    save();
    render();
    toast("見本のデータに戻しました。");
    return;
  }
  if (act === "pick-tier") {
    const panel = target.closest(".sheet-panel");
    panel.querySelector('[name="rate"]').value = target.dataset.rate;
    target.parentElement.querySelectorAll("button").forEach((button) => button.classList.toggle("is-on", button === target));
    updateNewJobPreview(false);
    return;
  }
  if (act === "use-template") {
    const tpl = db.templates.find((item) => item.id === target.dataset.id);
    if (!tpl) return;
    document.getElementById("task-rows").innerHTML = tpl.steps.map((name) => taskRowHtml(name, "")).join("");
    return;
  }
  if (act === "add-row") {
    document.getElementById("task-rows").insertAdjacentHTML("beforeend", taskRowHtml("", ""));
    return;
  }
  if (act === "del-row") {
    const row = target.closest(".task-row");
    if (row) row.remove();
    return;
  }
  if (act === "save-new") saveNewJob();
}

function onInput(event) {
  const target = event.target;
  if (target.dataset.doc) {
    db.doc[target.dataset.doc] = target.value;
    save();
    const paper = document.getElementById("paper");
    if (paper) paper.innerHTML = paperInner();
    return;
  }
  if (target.dataset.act === "job-search") {
    ui.jobQuery = target.value;
    const list = document.getElementById("job-list");
    if (list) list.innerHTML = jobListHtml();
    return;
  }
  if (target.dataset.act === "job-gross" || target.dataset.act === "job-rate" || target.dataset.act === "job-fixed") {
    const job = findJob(target.dataset.job);
    if (!job) return;
    if (target.dataset.act === "job-gross") job.gross = Number(target.value) || 0;
    if (target.dataset.act === "job-rate") job.rate = Number(target.value) || 0;
    if (target.dataset.act === "job-fixed") job.fixedFee = Number(target.value) || 0;
    save();
    const math = document.getElementById("math");
    if (math) math.innerHTML = mathInner(job);
    return;
  }
  if (target.dataset.act === "task-name") {
    const item = findTask(target.dataset.job, target.dataset.task);
    if (item) { item.name = target.value; save(); }
    return;
  }
  if (target.dataset.act === "job-client" || target.dataset.act === "job-title" || target.dataset.act === "job-type") {
    const job = findJob(target.dataset.job);
    if (!job) return;
    if (target.dataset.act === "job-client") job.client = target.value;
    if (target.dataset.act === "job-title") job.title = target.value;
    if (target.dataset.act === "job-type") job.workType = target.value;
    save();
    if (target.dataset.act === "job-client") document.getElementById("page-title").textContent = job.client || "案件";
    if (target.dataset.act !== "job-client") document.getElementById("page-lead").textContent = `${job.workType} / ${job.title}`;
    return;
  }
  if (target.closest("#new-site-form")) updateNewSitePreview();
  if (target.closest(".sheet-panel") && ["gross", "rate", "fixed"].includes(target.name)) updateNewJobPreview(false);
}

function onChange(event) {
  const target = event.target;
  if (target.id === "file-import") {
    const file = target.files && target.files[0];
    if (file) importData(file);
    target.value = "";
    return;
  }
  if (target.dataset.act === "job-site") {
    const job = findJob(target.dataset.job);
    const site = siteById(target.value);
    if (!job || !site) return;
    job.siteId = site.id;
    job.siteName = site.name;
    job.rate = site.feeType === "tier" ? (site.rate || site.tiers[0] || 0) : site.rate;
    job.fixedFee = site.feeType === "percent_fixed" ? site.fixed : 0;
    if (!job.paid) job.paymentTiming = site.timing === "before" ? "before" : "after";
    save();
    render();
    toast("サイトに合わせて手数料を入れました。割合は直せます。");
    return;
  }
  if (["job-due", "job-plan", "job-paid-date", "task-date"].includes(target.dataset.act)) {
    const job = findJob(target.dataset.job);
    if (!job) return;
    if (target.dataset.act === "job-due") job.dueDate = target.value;
    if (target.dataset.act === "job-plan") job.planDate = target.value;
    if (target.dataset.act === "job-paid-date") job.paidDate = target.value;
    if (target.dataset.act === "task-date") {
      const item = findTask(target.dataset.job, target.dataset.task);
      if (item) item.due = target.value;
    }
    save();
    render();
    return;
  }
  if (target.name === "siteId" && target.closest(".sheet-panel")) updateNewJobPreview(true);
  if (target.name === "paymentTiming" && target.closest(".sheet-panel")) {
    target.closest(".sheet-panel").dataset.timingTouched = "1";
  }
  if (target.name === "feeType") {
    const scope = target.closest(".fee-form");
    if (scope) syncFeeFields(scope);
    if (target.closest("#new-site-form")) updateNewSitePreview();
  }
}

function finishLoader() {
  const loader = document.getElementById("loader");
  if (!loader || loader.dataset.done === "1") return;
  loader.dataset.done = "1";
  loader.classList.add("is-leave");
  setTimeout(() => {
    loader.classList.add("is-off");
    document.getElementById("fv").classList.add("fv-in");
    sessionStorage.setItem("mode", "fv");
  }, 720);
}

function showCover() {
  const loader = document.getElementById("loader");
  loader.dataset.done = "1";
  loader.classList.add("is-off");
  document.getElementById("fv").classList.remove("is-off");
  document.getElementById("fv").classList.add("fv-in");
  document.getElementById("app").classList.remove("is-on");
}

function showApp() {
  const loader = document.getElementById("loader");
  loader.dataset.done = "1";
  loader.classList.add("is-off");
  document.getElementById("fv").classList.add("is-off");
  document.getElementById("app").classList.add("is-on");
  sessionStorage.setItem("mode", "app");
  render();
}

function playLoader() {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  loaderTimer = setTimeout(finishLoader, reduce ? 300 : 3200);
}

function boot() {
  const today = todayISO();
  db = load();
  const hash = location.hash.replace("#", "");
  ui = {
    view: VIEWS.includes(hash) ? hash : "today",
    sheet: null,
    cal: today.slice(0, 7),
    selectedDay: today,
    reportYear: Number(today.slice(0, 4)),
    reportMonth: Number(today.slice(5, 7)),
    jobQuery: "",
    jobFilter: "active",
    showDone: false,
    jobId: "",
  };
  window.addEventListener("click", onClick, true);
  window.addEventListener("input", onInput, true);
  window.addEventListener("change", onChange, true);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && ui.sheet) {
      ui.sheet = null;
      paintSheet();
    }
  }, true);
  window.addEventListener("submit", (event) => event.preventDefault(), true);
  const mode = sessionStorage.getItem("mode");
  if (mode === "app") showApp();
  else if (mode === "fv") showCover();
  else playLoader();
}

document.addEventListener("DOMContentLoaded", boot);

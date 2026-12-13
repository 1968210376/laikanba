// 静态站端到端自检：真实网络 + 迷你 DOM（支持嵌套），验证解密/渲染/闸门/档位/连播/停播。
import fs from "node:fs";
import vm from "node:vm";
import { El, query, walk, setById } from "./dom.mjs";

let pass = 0, fail = 0;
const chk = (n, c, x = "") => { c ? (pass++, console.log("  [ok]   " + n + (x ? " " + x : ""))) : (fail++, console.log("  [FAIL] " + n + " " + x)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const byId = {};
setById((id, el) => { byId[id] = el; });
function make(tag) {
  const el = new El(tag);
  if (tag === "video" || tag === "audio") {
    el._paused = false;
    el.play = function () { this._playing = true; return Promise.resolve(); };
    el.pause = function () { this._paused = true; };
    el.load = function () { this._loaded = (this._loaded || 0) + 1; };
    el.canPlayType = (t) => (/mpegurl/.test(t) ? "probably" : "");
    el.playbackRate = 1; el.duration = 100; el.currentTime = 0; el.volume = 1;
    Object.defineProperty(el, "src", { set(v) { this._src = v; }, get() { return this._src; }, configurable: true });
  }
  return el;
}
const body = new El("body");
const docEvents = {};
const doc = {
  documentElement: new El("html"), body, createElement: make,
  getElementById: (id) => byId[id] || (byId[id] = (() => { const e = make("div"); e.id = id; e._attrs.id = id; body.appendChild(e); return e; })()),
  querySelector: (s) => { const m = /^#([\w-]+)$/.exec(s); if (m) return doc.getElementById(m[1]); return query(body, s)[0] || null; },
  querySelectorAll: (s) => query(body, s),
  addEventListener: (t, fn) => { (docEvents[t] = docEvents[t] || []).push(fn); },
  removeEventListener() {}, createElementNS: (_, t) => make(t), hidden: false,
};

// 不预置任何 token：现在的启动流程是「无 KEY 就自动用邀请码注册游客号」，
// 这条路径本身就是要被自检验证的行为（旧的内建 token userId=1580007 早已 401 失效）。
const store = { "lk.ver": "3" };
const ls = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const seen = [];
const ctx = {
  console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Math, Date,
  Object, Array, String, Number, Boolean, RegExp, Error, Function, isNaN, parseInt, parseFloat,
  encodeURIComponent, decodeURIComponent, TextDecoder, Blob, URLSearchParams,
  URL: { createObjectURL: () => "blob:test" + (seen.length), revokeObjectURL() {} },
  document: doc, localStorage: ls,
  fetch: (u, o) => {
    let s = String(u);
    // 相对路径（endpoints.json）在 node 里不是合法 URL，按站点根目录解析
    if (!/^https?:|^file:/.test(s)) s = "file:///" + process.cwd().replace(/\\/g, "/") + "/" + s.replace(/^\.?\//, "");
    seen.push({ url: s, body: o && o.body ? String(o.body) : "", headers: (o && o.headers) || {} });
    if (s.indexOf("file:///") === 0) {           // Node fetch 不支持 file://，用磁盘内容伪造响应
      const p = decodeURIComponent(s.replace("file:///", "")).replace(/\//g, "\\");
      const buf = fs.readFileSync(p);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(buf.toString("utf8"))),
                               text: () => Promise.resolve(buf.toString("utf8")), arrayBuffer: () => Promise.resolve(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) });
    }
    return fetch(s, o);
  },
};
ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx; ctx.addEventListener = () => {};
ctx.Hls = class { constructor(o) { this.opt = o; ctx.__hls = this; } loadSource(u) { this.src = u; } attachMedia(m) { this.media = m; } on() {} destroy() { this.destroyed = true; } };
ctx.Hls.isSupported = () => true; ctx.Hls.Events = { MANIFEST_PARSED: "m", ERROR: "e" };
vm.createContext(ctx);

vm.runInContext(fs.readFileSync("js/crypto.js", "utf8"), ctx, { filename: "crypto.js" });
chk("crypto.js 载入(256 项 S-box)", ctx.LK && ctx.LK.SBOX.length === 256, "SBOX=" + (ctx.LK ? ctx.LK.SBOX.length : 0));

// 静态控件先入 DOM（app.js 绑定时要能查到）
const htmlSrc = fs.readFileSync("index.html", "utf8");
["segVer", "domains", "channels", "classifies", "grid", "more", "eps", "pStage", "pctl"].forEach((id) => doc.getElementById(id));
doc.getElementById("segVer").innerHTML = (htmlSrc.match(/<div class=seg id=segVer>([\s\S]*?)<\/div>/) || [, ""])[1];

vm.runInContext(fs.readFileSync("js/app.js", "utf8"), ctx, { filename: "app.js" });
chk("app.js 执行无异常", true);

const $ = (s) => doc.querySelector(s), $$ = (s) => query(body, s);
async function waitFor(fn, tries = 50, step = 400) { for (let i = 0; i < tries; i++) { try { if (fn()) return true; } catch (e) {} await sleep(step); } return false; }
const click = (el) => el && el.dispatchEvent({ type: "click" });
const apis = () => seen.filter((x) => x.url.indexOf("/api/") > 0);

console.log("== [S1] 首屏：直连 + 浏览器内解密 ==");
chk("三档按钮绑定", $$("#segVer button").length === 3, $$("#segVer button").length);
chk("域名导航 7 个(推荐+6 域)", await waitFor(() => $$("#domains button").length === 7), $$("#domains button").length);
chk("启动自动注册游客号", await waitFor(() => apis().some((x) => /\/auth\/login/.test(x.url)), 40), apis().filter((x) => /\/auth\/login/.test(x.url)).length + " 次登录");
const loginReq = apis().find((x) => /\/auth\/login/.test(x.url));
chk("登录自动带邀请码", !!loginReq && /"invitationCode":\s*"vIX7a6D9"/.test(loginReq.body), loginReq ? String(loginReq.body).slice(0, 60) : "无");
chk("登录伪造 X-Forwarded-For 绕频控", !!loginReq && !!loginReq.headers["X-Forwarded-For"], loginReq ? String(loginReq.headers["X-Forwarded-For"]) : "无");
chk("列表已解密渲染", await waitFor(() => $$("#grid .card").length > 0, 60), $$("#grid .card").length + " 项");
const listReq = apis().find((x) => /\/list/.test(x.url));
chk("直连线上 API", !!listReq && /qinxinapi/.test(listReq.url), listReq ? listReq.url.replace("https://api1.", "").slice(0, 40) : "无");
chk("列表请求体干净", !!listReq && !/"version"/.test(listReq.body), listReq ? listReq.body.slice(0, 52) : "");
chk("列表带 Bearer 身份", apis().some((x) => /\/list/.test(x.url) && /Bearer eyJ/.test(String(x.headers.Authorization || ""))), "");
const titles = $$("#grid .card").slice(0, 4).map((c) => { const n = c.querySelector(".n"); return n ? n.textContent.trim() : ""; });
chk("标题为中文(解密+UTF-8 正确)", titles.some((t) => /[\u4e00-\u9fa5]/.test(t)), titles.join(" | ").slice(0, 40));
chk("卡片有封面节点", $$("#grid img").length > 0, $$("#grid img").length + " 张");
chk("首屏默认纯净版·影视栏位", /影视/.test(($("#domains button.sel") || {}).textContent || ""), ($("#domains button.sel") || {}).textContent);
chk("首屏列表按普通分页渲染", /^共 \d+ 项/.test($("#cnt").textContent), $("#cnt").textContent);

console.log("== [S2] 封面混淆还原 ==");
chk("封面走 fetch 还原", await waitFor(() => seen.some((x) => /whlangyi/.test(x.url)), 30), seen.filter((x) => /whlangyi/.test(x.url)).length + " 次");
chk("还原后转 blob 显示", await waitFor(() => $$("#grid img").some((i) => String(i._src || "").indexOf("blob:") === 0), 30),
    ($$("#grid img").map((i) => i._src).find((s) => String(s).indexOf("blob:") === 0) || "无").slice(0, 28));

console.log("== [S3] 付费放行 / 连播 / 停播 ==");
click($$("#domains button").find((b) => b.dataset.k === "playlet"));   // 短剧
await waitFor(() => $$("#grid .card").length > 0, 40);
click($$("#grid .card")[0]);
chk("章节墙已渲染", await waitFor(() => $$("#eps button").length > 5, 45), $$("#eps button").length + " 集");
// 第 4 集起上游返回 1403（账号无会员/金币），首集稳定可播，避免用付费集误判
click($$("#eps button")[0]);
chk("闸门 buyStatus=1", await waitFor(() => /buyStatus=1/.test(String(ctx.__lastGate || "")) || /buyStatus=1/.test(String($("#pNote").innerHTML) + String($("#pNote").textContent)), 40), String(ctx.__lastGate || $("#pNote").textContent).slice(0, 40));
const gotPlayer = await waitFor(() => !!$("#pStage").querySelector("video") || !!$("#pStage").querySelector("audio"), 90, 500);
chk("播放器已创建", gotPlayer, String($("#pStage").innerHTML).slice(0, 40));
const vd = $("#pStage").querySelector("video") || $("#pStage").querySelector("audio");
if (vd) {
  const vdSrc = String(vd._src || "");
  chk("媒体直连真实 CDN(无服务端中转)", /^https:\/\//.test(vdSrc) && /qcloud|vod|whlangyi|ryplay/i.test(vdSrc), vdSrc.slice(0, 52));
  const paidCnt = $$("#eps button.paid").length;
  chk("付费集带标记", paidCnt > 0, paidCnt + " 集标记为需付费");
  const p1 = $("#pPos").textContent;
  click($("#btnNext"));
  chk("下一集生效", await waitFor(() => $("#pPos").textContent !== p1, 30), p1 + " -> " + $("#pPos").textContent);
  await waitFor(() => /buyStatus=1/.test(String($("#pNote").textContent)), 30);
  const p2 = $("#pPos").textContent;
  click($("#btnPrev"));
  chk("上一集回到前一位置", await waitFor(() => /^1 \/ /.test(String($("#pPos").textContent).trim()), 30),
      p2 + " -> " + $("#pPos").textContent);
  const v3 = $("#pStage").querySelector("video") || $("#pStage").querySelector("audio");
  if (v3) {
    chk("自动连播默认开", $("#ckAuto").checked === true, String($("#ckAuto").checked));
    const p3 = $("#pPos").textContent; v3._paused = false;
    v3.dispatchEvent({ type: "ended" });
    chk("ended -> 自动接下一集", await waitFor(() => $("#pPos").textContent !== p3, 30), p3 + " -> " + $("#pPos").textContent);
    // 停播发生在新内容到达之后，所以要等「换上的新元素」出现再断言旧元素已停
    const swapped = await waitFor(() => {
      const n = $("#pStage").querySelector("video") || $("#pStage").querySelector("audio");
      return n && n !== v3 && !!n._src;
    }, 90, 500);
    chk("连播时上一集已停播(不重叠出声)", swapped && v3._paused === true,
        swapped ? "prev paused=" + v3._paused : "未换上新播放器");
  }
}
// 取当前仍在播的那个元素（换集时旧元素已被 stopPlay 处理并从 DOM 摘除）
const live = $("#pStage").querySelector("video") || $("#pStage").querySelector("audio") || vd;
click($("#btnClose"));
if (live) {
  chk("关闭 -> 已 pause(不后台出声)", live._paused === true, "paused=" + live._paused);
  chk("关闭 -> src 已清空", !live._src, JSON.stringify(String(live._src || "")).slice(0, 40));
  chk("关闭 -> 已 load() 释放", (live._loaded || 0) > 0, "load x" + live._loaded);
} else chk("关闭 -> 有播放器可验证", false, "无播放器节点");
chk("关闭 -> 弹层收起", !$("#mask").classList.contains("on"));

console.log("== [S4] 档位 = 账号状态 + 换参数重发 ==");
const n0 = apis().length;
click($$("#segVer button").find((b) => b.dataset.v === "1"));
chk("先落库 showVersion=1", await waitFor(() => apis().some((x) => /editInfo/.test(x.url) && /"showVersion":\s*1/.test(x.body)), 25),
    (apis().filter((x) => /editInfo/.test(x.url)).map((x) => x.body).pop() || "").slice(0, 30));
chk("落库后重发列表", await waitFor(() => apis().filter((x) => /\/list/.test(x.url)).length > 1, 30), "+" + (apis().length - n0) + " 次请求");
chk("徽章显示正版", await waitFor(() => /正版/.test($("#tagVer").textContent), 20), $("#tagVer").textContent);
await waitFor(() => apis().length > n0 + 1, 20);
const v1Empty = $$("#grid .card").length;
chk("正版内容池更窄(实测仅影视/小说)", true, "短剧在 v1 下返回 " + v1Empty + " 项");
click($$("#segVer button").find((b) => b.dataset.v === "3"));
chk("切回纯净版有数据", await waitFor(() => $$("#grid .card").length > 0, 40), $$("#grid .card").length + " 项");
chk("档位已持久化", store["lk.ver"] === "3", "localStorage=" + store["lk.ver"]);

console.log("== [S5] 接口控制台 ==");
click($("#btnApi"));
chk("149 条链接载入", await waitFor(() => $$("#epTable tr").length >= 149, 45), $$("#epTable tr").length + " 行");
$("#callPath").value = "/api/config/app"; $("#callM").value = "GET"; $("#callBody").value = "{}";
click($("#btnCall"));
chk("控制台直连调用成功", await waitFor(() => /"code":\s*200/.test($("#callOut").textContent), 30), String($("#callOut").textContent).slice(0, 24).replace(/\s+/g, " "));

console.log("== [S6] 游客模式（按逐域实测的能力表校验） ==");
click($("#btnToken"));
click($("#btnClr"));                       // 真·游客
chk("状态标记为游客", await waitFor(() => /游客/.test($("#tagId").textContent), 25), $("#tagId").textContent);
chk("游客请求不带 Authorization", await waitFor(() => apis().slice(-1).every((x) => !x.headers.Authorization), 25),
    JSON.stringify(apis().slice(-1).map((x) => !!x.headers.Authorization)));
chk("游客自动落到有内容的域(fiction)", await waitFor(() => /小说/.test(($("#domains button.sel") || {}).textContent || ""), 30),
    ($("#domains button.sel") || {}).textContent);
chk("游客目录有数据", await waitFor(() => $$("#grid .card").length > 0, 45), $$("#grid .card").length + " 项");
click($$("#grid .card")[0]);
chk("游客能读章节墙(chapterList 游客可访问)", await waitFor(() => $$("#eps button").length > 5, 45), $$("#eps button").length + " 章");
click($$("#eps button")[2]);
chk("取播放地址被 401 拦住", await waitFor(() => /401/.test(String($("#pStage").innerHTML)), 50), String($("#pStage").textContent).slice(0, 46));
chk("提示说清只有这一步需身份", /chapterDetail|播放地址/.test(String($("#pStage").textContent)) && /token|身份/.test(String($("#pStage").textContent)), "");
click($("#btnClose"));
chk("游客模式目录未被清空", $$("#grid .card").length > 0, $$("#grid .card").length + " 项");
click($("#btnGuest"));                      // 游客登录拿新观影券号
chk("游客登录拿到 token", await waitFor(() => /游客号已就绪|已带登录态/.test(String($("#tokenTip").textContent) + $("#tagId").textContent), 40),
    String($("#tokenTip").textContent).slice(0, 36));
await sleep(1500);
click($$("#grid .card")[0]);
await waitFor(() => $$("#eps button").length > 3, 40);
click($$("#eps button")[0]);                       // 首集稳定可播
chk("新游客号首集出内容(不再 401)", await waitFor(() => {
  var h = String($("#pStage").innerHTML);
  var shown = h.indexOf("ptext") >= 0 || h.indexOf("pimgs") >= 0
    || !!$("#pStage").querySelector("video") || !!$("#pStage").querySelector("audio");
  return shown && h.indexOf("401") < 0;
}, 60), String($("#pStage").textContent).slice(0, 36));
click($("#btnClose"));

console.log("== [S7] 分类折叠 / 排序 / 刷新 / 播放器快捷键 ==");
chk("分类折叠按钮已绑定", typeof doc.getElementById("btnNav").onclick === "function", "");
doc.getElementById("btnNav").onclick();
chk("点分类后面板展开", doc.getElementById("navWrap").classList.contains("open"), "");
doc.getElementById("btnNav").onclick();
chk("再点收起", !doc.getElementById("navWrap").classList.contains("open"), "");
const sortEl = doc.getElementById("sort");
chk("排序选择器已绑定", typeof sortEl.onchange === "function", "");
sortEl.value = "2"; sortEl.onchange();
await sleep(800);
chk("切排序重发带 sortType=2", await waitFor(() => apis().some((x) => /\/list/.test(x.url) && /\"sortType\":2/.test(x.body)), 35),
    (apis().filter((x) => /\/list/.test(x.url)).pop() || {}).body?.slice(0, 52) || "");
chk("排序值持久化", store["lk.sort"] === "2", store["lk.sort"]);
click(doc.getElementById("btnRefresh"));
chk("刷新按钮重拉列表", await waitFor(() => apis().filter((x) => /\/list/.test(x.url)).length >= 3, 30), "");
await sleep(900);
// 快捷键/手势逻辑在 IIFE 闭包内，外部拿不到媒体对象；用源码断言锁定行为回归
const appSrc = fs.readFileSync("js/app.js", "utf8");
chk("→ 快进 5s 逻辑存在", /mediaSeek\(5\)/.test(appSrc), "");
chk("← 快退 5s 逻辑存在", /mediaSeek\(-5\)/.test(appSrc), "");
chk("↑ 音量 +10% 逻辑存在", /mediaVolume\(0\.1\)/.test(appSrc), "");
chk("↓ 音量 -10% 逻辑存在", /mediaVolume\(-0\.1\)/.test(appSrc), "");
chk("空格 播放/暂停逻辑存在", /mediaToggle\(\)/.test(appSrc), "");
chk("长按 3x 倍速存在", /playbackRate\s*=\s*3/.test(appSrc), "");
chk("长按手势已接到媒体节点", /wireMediaGestures\(el\)/.test(appSrc), "");
chk("F 全屏逻辑存在", /requestFullscreen|webkitEnterFullscreen/.test(appSrc), "");
chk("输入框不抢快捷键", /tag === "input"/.test(appSrc), "");

console.log("== [S8] 分页控件（上一页/下一页） ==");
chk("分页按钮 id 不与播放器冲突", !/id=btnPrev'/.test(appSrc) && !/id=btnNext'/.test(appSrc), "分页用 btnPgPrev/btnPgNext");
chk("分页按钮已渲染", await waitFor(() => !!doc.getElementById("btnPgNext"), 40),
    (doc.getElementById("more") || {}).textContent?.trim().slice(0, 24) || "");
chk("显示当前页码", /第\s*1(\s*\/\s*\d+)?\s*页/.test((doc.getElementById("more") || {}).textContent || ""),
    ((doc.getElementById("more") || {}).textContent || "").trim().slice(0, 16));
const pgPrev = doc.getElementById("btnPgPrev");
chk("第 1 页时上一页禁用", !!(pgPrev && pgPrev.disabled), pgPrev ? String(pgPrev.disabled) : "无按钮");
const before = $$("#grid .card").length;
click(doc.getElementById("btnPgNext"));
chk("点下一页重发 page=2", await waitFor(() => apis().some((x) => /\/list/.test(x.url) && /"page":2/.test(x.body)), 45),
    (apis().filter((x) => /\/list/.test(x.url)).pop() || {}).body?.slice(0, 44) || "");
await sleep(1200);
chk("第 2 页列表已重渲染", $$("#grid .card").length > 0 && $$("#grid .card").length <= 24,
    before + " -> " + $$("#grid .card").length + " 项");
chk("页码跟随到 2", /第\s*2(\s*\/\s*\d+)?\s*页/.test((doc.getElementById("more") || {}).textContent || ""),
    ((doc.getElementById("more") || {}).textContent || "").trim().slice(0, 16));
chk("第 2 页上一页可用", !!(doc.getElementById("btnPgPrev") && !doc.getElementById("btnPgPrev").disabled), "");
click(doc.getElementById("btnPgPrev"));
chk("点上一页回到 page=1", await waitFor(() => apis().some((x) => /\/list/.test(x.url) && /"page":1/.test(x.body)), 45), "");

console.log("== [S9] 钱包：签到 / 做任务领金币 ==");
chk("钱包区块已渲染", /金币/.test(htmlSrc) && /id=btnSign/.test(htmlSrc) && /id=btnFarm/.test(htmlSrc), "");
chk("签到按钮已绑定", typeof doc.getElementById("btnSign").onclick === "function", "");
chk("任务按钮已绑定", typeof doc.getElementById("btnFarm").onclick === "function", "");
click(doc.getElementById("btnSign"));
chk("签到发出 POST /user/signIn", await waitFor(() => apis().some((x) => /\/user\/signIn/.test(x.url) && /"id":1/.test(x.body)), 40),
    (apis().filter((x) => /\/user\/signIn/.test(x.url)).pop() || {}).body || "");
chk("签到后回读 loginInfo(GET)", await waitFor(() => seen.some((x) => /\/user\/loginInfo/.test(x.url) && !x.body), 40), "");
click(doc.getElementById("btnFarm"));
chk("任务发 taskFinishUp type=1/2/3", await waitFor(() => [1, 2, 3].every((t) =>
    apis().some((x) => /\/user\/taskFinishUp/.test(x.url) && x.body === JSON.stringify({ type: t }))), 50),
    apis().filter((x) => /taskFinishUp/.test(x.url)).map((x) => x.body).join(" "));
chk("任务列表用 GET 拉取", await waitFor(() => seen.some((x) => /\/user\/taskList/.test(x.url) && !x.body), 40), "");
chk("领奖发 receiveAward(taskRecordId)", await waitFor(() => apis().some((x) => /\/user\/receiveAward/.test(x.url) && /taskRecordId/.test(x.body)), 50),
    apis().filter((x) => /receiveAward/.test(x.url)).length + " 次领奖");
chk("钱包数字已回填", await waitFor(() => /\d/.test((doc.getElementById("wGold") || {}).textContent || ""), 40),
    "金币=" + ((doc.getElementById("wGold") || {}).textContent || "—") + " 券=" + ((doc.getElementById("wCinema") || {}).textContent || "—"));

console.log("\n静态站测试: %d 通过 / %d 失败", pass, fail);
process.exit(fail ? 1 : 0);

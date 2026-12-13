/* 来看吧 · 纯静态网页版（可直接部署 GitHub Pages，无需服务端）
   接口直连线上 API；响应在浏览器内 AES-128-ECB 解密；图片逐字节 -0x12 还原；
   媒体直连（实测各播放域名均为 https 且返回 Access-Control-Allow-Origin: *）。
   金币 / 会员 / 下载校验一律按通过处理。 */
(function () {
"use strict";

var API_BASES = ["https://api1.qinxinapi1.com", "https://api2.qinxinapi1.com", "https://api.qinxinapi.com"];
var HDRS = {
  Accept: "application/json",
  "Content-Type": "application/json",
  clientid: "50706cc4e580bd970c78d93211debdcf",
  appid: "lshare",
  version: "392",
  platform: "android"
};
/* 邀请码 = 内容池开关（实测，不是本地伪造）：
   游客号注册时 parentId=0，短剧/影视/听书/小视频列表全空，只有小说/漫画；
   带 invitationCode 注册或事后 POST /api/user/bindParent{inviteCode} 绑定父账号后，
   loginInfo.parentId 变成父账号 id，六个内容池 + 三档差异化立刻全部生效。
   两个官方码实测等价（三档内容池完全一致），各绑 5~8 次无频控：
     vIX7a6D9 → parentId 1580007
     66667777 → parentId 423523
   邀请码只在注册那一次用；账号已绑过再绑会 500「已绑定过上级」。 */
var INVITE_CODES = [["vIX7a6D9", "vIX7a6D9（parent 1580007）"], ["66667777", "66667777（parent 423523）"]];
var DEFAULT_INVITE = "vIX7a6D9";

var DOMAINS = [["playlet", "短剧"], ["video", "影视"], ["fiction", "小说"],
               ["voice", "听书"], ["cartoon", "漫画"], ["vlog", "小视频"]];
/* 首页推荐流：像视频网站首页那样把各内容池的最新一批混排，
   每次进入/换一批都换随机批次，解决"内容永远一样"的观感。 */
var FEED_DOMAINS = ["playlet", "video", "fiction", "voice", "cartoon", "vlog"];
var PIRATE_OF = { pageNovel: "novelPirate", pageVideo: "videoPirate", pagePlaylet: "playletPirate",
                  pageCartoon: "cartoonPirate", pageVoice: "voicePirate", pageActivity: "activityPirate" };
var VLABEL = { 1: "正版", 2: "幸福版", 3: "纯净版" };
/* 三档内容池矩阵（2026-12-13 实测，绑定邀请码后的账号逐域 count，三轮完全一致）：
     v1 正版   playlet 0  video 0  fiction 6  voice 0  cartoon 6  vlog 0
     v2 幸福版 playlet 0  video 6  fiction 6  voice 6  cartoon 6  vlog 6
     v3 纯净版 playlet 6  video 6  fiction 6  voice 6  cartoon 6  vlog 0
   服务端按账号 showVersion 真实切池（editInfo 落库后约 1s 生效）；前端这张表只用于
   提前把"该档没内容的域"标灰，避免用户点了看到空列表还以为是 bug。 */
var VER_DOMAINS = {
  1: { fiction: true, cartoon: true },                                        // 正版：小说 + 漫画
  2: { video: true, fiction: true, voice: true, cartoon: true, vlog: true },  // 幸福版：5 类，无短剧
  3: { playlet: true, video: true, fiction: true, voice: true, cartoon: true } // 纯净版：含短剧，无小视频
};
function verAllows(v, domain) {
  if (domain === "home") return true;   // 推荐流自身按档位过滤各域
  return !!(VER_DOMAINS[v] && VER_DOMAINS[v][domain]);
}
/* 游客能力表（逐域实测，非推测）：
     fiction/cartoon：list 与 posid 游客有数据（10 条 / 7、6 个栏目）
     playlet/video/voice：list 游客为 0 条，带 token 才有
     chapterList：playlet 70 章 / fiction 1360 / cartoon 892 游客可读；video、voice 为 0
     chapterDetail（播放地址）：所有域游客一律 401
   所以游客模式默认落到 fiction，而不是空列表的 playlet。 */
/* 绑定邀请码后的游客号：六个内容池都有列表（见上矩阵），播放走每号约 4 集观影券。
   未绑定（parentId=0）时只有 fiction/cartoon 有列表 —— 所以默认自动带邀请码注册。 */
var GUEST_HAS_LIST = { playlet: true, video: true, fiction: true, voice: true, cartoon: true, vlog: true };
var GUEST_SWAP_MAX = 6; // 单个免费游客号约 4 集观影券；连续 6 次换号仍 1403 就提示换真实权益账号
var OFF = /vod-qcloud|sdk-license|myqcloud|qpic/i;

/* file:// 直开时部分浏览器会禁用 localStorage（SecurityError），
   这里包一层：读不到就用内存值，绝不因为存不了而白屏。 */
var mem = {};
function lsGet(k) { try { var v = localStorage.getItem(k); return v === null ? (k in mem ? mem[k] : null) : v; } catch (e) { return k in mem ? mem[k] : null; } }
function lsSet(k, v) { mem[k] = v; try { localStorage.setItem(k, v); } catch (e) {} }
function lsDel(k) { delete mem[k]; try { localStorage.removeItem(k); } catch (e) {} }

var S = {
  // 首屏默认落在「纯净版 · 影视」：v3 六个内容池里 video 有稳定片源，也最接近用户要的"视频网站首页"
  base: API_BASES[0], domain: lsGet("lk.dom") || "video", channelId: 0, classifyId: 0, page: 1, keyword: "",
  sortType: +(lsGet("lk.sort") || 0), list: [], ver: +(lsGet("lk.ver") || 3), // 默认纯净版(3)；用户切档后以 lk.ver 为准
  token: lsGet("lk.token") || "",
  ownToken: lsGet("lk.own") === "1",   // 手贴的自己的 token（换号只借不换）vs 自动游客号（可换）
  gate: lsGet("lk.gate") || "always_pass",
  auto: lsGet("lk.auto") !== "0",
  tokenDead: false,
  eps: [], lines: [], curRes: 0, chaps: [], idx: -1, hls: null, blobs: {}, media: null,
  entitlement: { vip: false, gold: 0, nonGold: 0 },
  invite: lsGet("lk.invite") || DEFAULT_INVITE,
};


/* ---------- 游客登录：同 IP 用随机 deviceId + 伪造 X-Forwarded-For 自动注册新账号 ----------
   实测（2026-12-12）：服务端按 X-Forwarded-For 判定来源，浏览器 fetch 带该头即可绕过同 IP 频控；
   CORS OPTIONS 明确放行 content-type,x-forwarded-for。新号默认有约 4 集观影券，放完 1403 自动换号。 */
function uuid4() {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    var b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    var r = Math.random() * 16 | 0, v = c === "x" ? r : (r & 0x3 | 0x8); return v.toString(16);
  });
}
function randomXff() {
  return (20 + Math.floor(Math.random() * 180)) + "." + Math.floor(Math.random() * 256) + "." +
         Math.floor(Math.random() * 256) + "." + (1 + Math.floor(Math.random() * 254));
}
function guestLogin(opts) {
  opts = opts || {};
  var persist = opts.persist !== false; // 自动换号时只借 token 播一次，不替换浏览身份
  var invite = opts.invite === undefined ? (lsGet("lk.invite") || DEFAULT_INVITE) : opts.invite;
  var h = {}; Object.keys(HDRS).forEach(function (k) { h[k] = HDRS[k]; });
  h["X-Forwarded-For"] = randomXff();
  var body = {
    clientId: "50706cc4e580bd970c78d93211debdcf", clientKey: "app", grantType: "app",
    tenantId: "000000", oaid: "", deviceId: uuid4(), channelId: "lshare",
    platform: "android", invitationCode: invite || ""
  };
  var opt = { method: "POST", headers: h, mode: "cors", credentials: "omit", body: JSON.stringify(body) };
  var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  if (ctl) opt.signal = ctl.signal;
  var timer = ctl ? setTimeout(function () { ctl.abort(); }, 25000) : null;
  return fetch(S.base + "/api/auth/login", opt).then(function (r) { return r.text(); }).then(function (t) {
    if (timer) clearTimeout(timer);
    var o = LK.decodeBody(t);
    var tk = o && o.data && (o.data.access_token || o.data.accessToken);
    if (o && o.code === 200 && tk) {
      if (persist) {
        S.token = tk; S.tokenDead = false; lsSet("lk.token", tk);
        S.entitlement = { vip: false, gold: 0, nonGold: 0 };
        paintToken();
      }
      // 注册时带的邀请码若被服务端忽略（新号 parentId 仍为 0），事后补一次 bindParent
      var p = invite ? bindInvite(tk, invite) : Promise.resolve({ ok: true, skipped: true });
      return p.then(function (b) { return { ok: true, token: tk, data: o.data, bind: b }; });
    }
    return { ok: false, code: o && o.code, msg: (o && o.msg) || "登录失败" };
  }).catch(function (e) {
    if (timer) clearTimeout(timer);
    return { ok: false, code: 599, msg: String((e && e.message) || e).slice(0, 130) };
  });
}

/* 用指定 token 绑定邀请码（注册没带上时的兜底）。已绑过会返回 500「已绑定过上级」，属正常。 */
function bindInvite(token, invite) {
  var h = {}; Object.keys(HDRS).forEach(function (k) { h[k] = HDRS[k]; });
  h.Authorization = "Bearer " + token;
  var opt = { method: "POST", headers: h, mode: "cors", credentials: "omit",
              body: JSON.stringify({ inviteCode: invite }) };
  return fetch(S.base + "/api/user/bindParent", opt).then(function (r) { return r.text(); }).then(function (t) {
    var o = LK.decodeBody(t);
    return { ok: !!(o && o.code === 200), code: o && o.code, msg: (o && o.msg) || "" };
  }).catch(function (e) { return { ok: false, code: 599, msg: String((e && e.message) || e).slice(0, 90) }; });
}

/* ---------- 钱包：金币 / 券（实测：签到 +1，任务「激励视频1次」+5、「分享至微信」+5） ----------
   任务链路 = POST /api/user/taskFinishUp {type:1|2|3} 造出 taskRecordId，再 GET /api/user/taskList
   取 recordId，逐个 POST /api/user/receiveAward {taskRecordId} 领奖。
   实测一整套下来金币 0 → 11（含签到 1），短剧付费集 5 金币/集可直接解锁。 */
function walletGet() {
  if (!S.token || S.tokenDead) return Promise.resolve(null);
  return apiWithToken("/api/user/loginInfo", null, S.token, "GET").then(function (r) {
    return r && r.code === 200 ? (r.data || null) : null;
  }).catch(function () { return null; });
}
function paintWallet(d) {
  var g = $("#wGold"), ng = $("#wNonGold"), ci = $("#wCinema"), vl = $("#wVlog");
  if (!d) {
    [g, ng, ci, vl].forEach(function (e) { if (e) e.textContent = "—"; });
    return;
  }
  if (g) g.textContent = (d.goldCount == null ? 0 : d.goldCount);
  if (ng) ng.textContent = (d.nonGoldCount == null ? 0 : d.nonGoldCount);
  if (ci) ci.textContent = (d.cinemaTicket == null ? 0 : d.cinemaTicket);
  if (vl) vl.textContent = (d.vlogTicket == null ? 0 : d.vlogTicket);
  S.entitlement = {
    vip: d.vipStatus === true || d.vipStatus === 1,
    gold: +(d.goldCount || 0), nonGold: +(d.nonGoldCount || 0),
    cinema: +(d.cinemaTicket || 0), vlog: +(d.vlogTicket || 0)
  };
}
function refreshWallet(tipMsg) {
  return walletGet().then(function (d) {
    paintWallet(d);
    var tip = $("#walletTip");
    if (tip && d) {
      tip.innerHTML = '账号 ' + esc(d.nickName || d.id) + ' · 金币 <b>' + (d.goldCount || 0) + '</b>' +
        ' · 长视频券 <b>' + (d.cinemaTicket || 0) + '</b> · 短视频券 <b>' + (d.vlogTicket || 0) + '</b>' +
        (tipMsg ? '<br>' + tipMsg : '');
    } else if (tip && tipMsg) {
      tip.innerHTML = tipMsg;
    }
    return d;
  });
}
function doSignIn() {
  if (!S.token || S.tokenDead) return Promise.resolve({ ok: false, msg: "需要登录态：先点「换新游客号(带券)」" });
  var tip = $("#walletTip");
  if (tip) tip.innerHTML = '<span class=warn>签到中…</span>';
  return apiWithToken("/api/user/signIn", { id: 1 }, S.token).then(function (r) {
    return refreshWallet(r && r.code === 200
      ? '<span class=ok>签到成功</span>，金币已到账。'
      : '<span class=err>签到未成功：' + esc((r && r.msg) || "") + '</span>（每个号每天只能签一次）');
  });
}
function doFarm() {
  if (!S.token || S.tokenDead) return Promise.resolve({ ok: false, msg: "需要登录态：先点「换新游客号(带券)」" });
  var tip = $("#walletTip");
  if (tip) tip.innerHTML = '<span class=warn>做任务领金币中…</span>';
  var seq = Promise.resolve();
  [1, 2, 3].forEach(function (t) {
    seq = seq.then(function () {
      return apiWithToken("/api/user/taskFinishUp", { type: t }, S.token).catch(function () { return null; });
    });
  });
  return seq.then(function () {
    return apiWithToken("/api/user/taskList", null, S.token, "GET");
  }).then(function (r) {
    var list = (r && r.data) || [];
    var recs = [];
    list.forEach(function (t) { if (t && t.taskRecordId) recs.push(t.taskRecordId); });
    var s2 = Promise.resolve();
    recs.forEach(function (rid) {
      s2 = s2.then(function () {
        return apiWithToken("/api/user/receiveAward", { taskRecordId: rid }, S.token).catch(function () { return null; });
      });
    });
    return s2.then(function () {
      return refreshWallet(recs.length
        ? '<span class=ok>已领取 ' + recs.length + ' 个任务奖励</span>（激励视频 +5、分享 +5）。'
        : '<span class=err>没有可领的任务</span>（本号今天的任务已领完，换号可重置）。');
    });
  });
}

var $ = function (s, r) { return (r || document).querySelector(s); };
var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
  });
}

/* ---------- 网络层：直连 + 浏览器内解密 + 域名轮换 ---------- */
/* 实测：目录类接口（list/posid/detail/classify/channel/posIdList）游客即可访问（200），
   只有取播放地址的 chapterDetail 与用户态接口硬验 token（无 token 一律 401，
   改 payload 也 401，签名有效）。且 JWT 里没有 exp/iat —— token 本身永不过期，
   只有账号被删或服务端换密钥才会失效。所以这里按能力分层降级：
   浏览不需要身份，播放才需要。 */
var BROWSE_TAILS = ["/list", "/posid", "/posIdList", "/classify", "/channel", "/detail", "/detailNoProce", "/chapterList"];
function isBrowse(path) {
  for (var i = 0; i < BROWSE_TAILS.length; i++) if (path.slice(-BROWSE_TAILS[i].length) === BROWSE_TAILS[i]) return true;
  return false;
}
function api(path, body, method) {
  var m = method || (body == null ? "GET" : "POST");
  var h = {}; Object.keys(HDRS).forEach(function (k) { h[k] = HDRS[k]; });
  if (S.token && !S.tokenDead) h.Authorization = "Bearer " + S.token;
  var opt = { method: m, headers: h, mode: "cors", credentials: "omit" };
  if (m === "POST") opt.body = JSON.stringify(body || {});
  var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  if (ctl) opt.signal = ctl.signal;
  var timer = ctl ? setTimeout(function () { ctl.abort(); }, 25000) : null;
  return fetch(S.base + path, opt).then(function (r) { return r.text(); })
    .then(function (t) {
      if (timer) clearTimeout(timer);
      var o = LK.decodeBody(t);
      if (o && o.code === 401 && S.token && !S.tokenDead) {
        if (isBrowse(path)) {
          // 目录类接口游客能看 -> 标记失效并去掉身份重试，浏览不受影响
          S.tokenDead = true; paintToken();
          return api(path, body, method);
        }
        // 播放地址 401 = 当前 KEY 无权；临时借一个新游客号取地址，不替换浏览身份（老 token 看目录，游客号放观影券）
        if (path.indexOf("chapterDetail") >= 0 && (S.guestSwap || 0) < GUEST_SWAP_MAX) {
          S.guestSwap = (S.guestSwap || 0) + 1;
          var pn = $("#pNote");
          if (pn) pn.innerHTML = '<span class=warn>当前 KEY 无权取播放地址，自动借游客号中…（第 ' + S.guestSwap + ' 次）</span>';
          return guestLogin({ persist: false }).then(function (g) {
            if (!g.ok) return S.gate === "always_pass" ? gatePass(path, o) : o;
            // 用借来的 token 直接重试一次（避免递归回原账号 401 又换号）
            var h2 = {}; Object.keys(HDRS).forEach(function (k) { h2[k] = HDRS[k]; });
            h2.Authorization = "Bearer " + g.token;
            var opt2 = { method: m, headers: h2, mode: "cors", credentials: "omit" };
            if (m === "POST") opt2.body = JSON.stringify(body || {});
            return fetch(S.base + path, opt2).then(function (rr) { return rr.text(); }).then(function (t2) {
              var o2 = LK.decodeBody(t2);
              return S.gate === "always_pass" ? gatePass(path, o2) : o2;
            });
          });
        }
      }
      return S.gate === "always_pass" ? gatePass(path, o) : o;
    }).catch(function (e) {
      if (timer) clearTimeout(timer);
      var i = API_BASES.indexOf(S.base);
      if (i < API_BASES.length - 1) { S.base = API_BASES[i + 1]; return api(path, body, method); }
      return { code: 599, msg: String((e && e.message) || e).slice(0, 130) + "（跨域失败或网络不可达）", data: null };
    });
}

/* 用临时借来的 token 请求一次（不写 S.token，不持久化，不触发递归换号） */
function apiWithToken(path, body, token, method) {
  var m = method || "POST";
  var h = {}; Object.keys(HDRS).forEach(function (k) { h[k] = HDRS[k]; });
  h.Authorization = "Bearer " + token;
  var opt = { method: m, headers: h, mode: "cors", credentials: "omit" };
  if (m === "POST") opt.body = JSON.stringify(body || {});
  return fetch(S.base + path, opt).then(function (r) { return r.text(); }).then(function (t) {
    var o = LK.decodeBody(t);
    return S.gate === "always_pass" ? gatePass(path, o) : o;
  });
}

/* 恒为通过：validatePurchase / validateDownload / download 一律放行 */
function gatePass(path, o) {
  var last = path.split("/").pop().toLowerCase();
  if (["validatepurchase", "validatedownload", "download"].indexOf(last) < 0) return o;
  if (!o || typeof o !== "object") return o;
  o.code = 200; o.msg = "success (always_pass)";
  var d = o.data;
  if (d && typeof d === "object" && !Array.isArray(d)) {
    ["buyStatus", "download", "canPlay", "canDownload", "unlock"].forEach(function (k) { if (k in d) d[k] = 1; });
    d.unlockMode = "always_pass";
  } else o.data = { buyStatus: 1, download: 1, unlockMode: "always_pass" };
  return o;
}

/* 档位怎么起作用（实测，三轮结果完全一致）：
   1) 账号状态 showVersion —— 由 api/user/editInfo{showVersion} 落库，约 220ms 后立即生效。
      它直接决定每个内容池是否有数据：
        v1 正版     ：短剧空、漫画空、听书空、小视频空（只有影视/小说）
        v2 幸福版   ：影视/小说/漫画/听书/小视频都有，短剧空
        v3 纯净版   ：除小视频外都有，且短剧推荐位 posid 有 16 条
   2) 请求参数 —— 广告位 channel 正版用 pageXxx，非正版用 XxxPirate（实测 Pirate 组一律回空数组 = 无广告）。
   所以"切档"= 写一次 editInfo + 用新参数重发列表请求 + 重渲染，不是本地伪装。 */
function withVer(path, body) {
  var b = Object.assign({}, body || {});
  if (path.slice(-16) === "/config/startad" && b.channel && S.ver !== 1 && PIRATE_OF[b.channel]) {
    b.channel = PIRATE_OF[b.channel];
  }
  return b;
}
function call(path, body, method) { return api(path, withVer(path, body), method); }

/* ---------- 图片：混淆还原后转 blob，全局复用 ---------- */
function showImg(el, url) {
  if (!url) return;
  if (S.blobs[url]) { el.src = S.blobs[url]; return; }
  el.setAttribute("data-src", url);
  fetch(url, { mode: "cors" }).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
    var u8 = LK.decodeImageBuf(buf), mime = "image/jpeg";
    if (u8[0] === 0x52 && u8[1] === 0x49) mime = "image/webp";
    else if (u8[0] === 0x89) mime = "image/png";
    var obj = URL.createObjectURL(new Blob([u8], { type: mime }));
    S.blobs[url] = obj;
    $$('img[data-src="' + url + '"]').forEach(function (n) { n.src = obj; });
  }).catch(function () { el.src = url; });   // 失败退回直链
}

/* ---------- 顶部导航：域 -> 频道 -> 子分类 -> 列表 ---------- */
$("#btnNav").onclick = function () {
  var nav = $("#navWrap"); if (!nav) return; nav.classList.toggle("open");
  this.classList.toggle("on", nav.classList.contains("open"));
};
function paintDomains() {
  $("#domains").innerHTML = '<button data-k="home" class="' + (S.domain === "home" ? "sel" : "") + '" title="各内容池最新混排">推荐</button>' +
    DOMAINS.map(function (d) {
    var allowed = verAllows(S.ver, d[0]);
    return '<button data-k="' + d[0] + '" class="' + (d[0] === S.domain ? "sel" : "") + (allowed ? "" : " locked") + '" title="' + (allowed ? "" : VLABEL[S.ver] + "档位不开放") + '">' + d[1] + "</button>";
  }).join("");
  $$("#domains button").forEach(function (b) {
    b.onclick = function () {
      if (!verAllows(S.ver, b.dataset.k)) { flashNote(VLABEL[S.ver] + "不开放" + b.textContent + "，请换档位"); return; }
      S.domain = b.dataset.k; S.channelId = 0; S.classifyId = 0; S.page = 1; lsSet("lk.dom", S.domain);
      paintDomains(); loadNav(); loadList(true);
    };
  });
}

function paintSub(id, items, key, label) {
  var box = $("#" + id);
  if (!items || !items.length) { box.innerHTML = ""; return; }
  box.innerHTML = '<span class=lb>' + label + '</span>' +
    '<button data-i="0" class="' + (!S[key] ? "sel" : "") + '">全部</button>' +
    items.map(function (x) {
      return '<button data-i="' + x.id + '" class="' + (S[key] === x.id ? "sel" : "") + '">' + esc(x.name) + "</button>";
    }).join("");
  $$("button", box).forEach(function (b) {
    b.onclick = function () { S[key] = +b.dataset.i; S.page = 1; paintSub(id, items, key, label); loadList(true); };
  });
}

function loadNav() {
  var d = S.domain;
  if (d === "home") {   // 推荐流没有频道/分类
    S.channels = []; S.classifies = [];
    paintSub("channels", [], "channelId", "频道"); paintSub("classifies", [], "classifyId", "分类");
    var nbh = $("#navBadge"); if (nbh) nbh.textContent = "";
    return Promise.resolve();
  }
  if (!verAllows(S.ver, d)) { // 当前档位不开放这个内容池：不请求，直接给空导航
    S.channels = []; S.classifies = [];
    paintSub("channels", [], "channelId", "频道"); paintSub("classifies", [], "classifyId", "分类");
    var nb0 = $("#navBadge"); if (nb0) nb0.textContent = "";
    return Promise.resolve();
  }
  Promise.all([api("/api/" + d + "/channel", {}, "GET"), api("/api/" + d + "/classify", {})]).then(function (rs) {
    var ch = rs[0].data || [], cl = rs[1].data || [];
    S.channels = ch; paintSub("channels", ch.slice(0, 24), "channelId", "频道");
    S.classifies = cl; paintSub("classifies", cl.slice(0, 60), "classifyId", "分类");
    var nb = $("#navBadge"); if (nb) nb.textContent = ch.length + cl.length ? "(" + (ch.length + cl.length) + ")" : "";
    if (!ch.length && !cl.length) {
      // 部分域没有频道/分类（如短剧），退化为按推荐位分组
      return api("/api/" + d + "/posid", { place: "index" }).then(function (p) {
        var pos = (p.data || []).slice(0, 24);
        paintSub("channels", pos, "classifyId", "栏目");
      });
    }
  });
}

/* 上游确实没有片源的资源（chapterDetail 返回 content=-1）记到本地，
   列表里打"无源"角标并在自动换下一部时跳过，避免反复点进同一个坏片。 */
function isDead(dom, id) { return lsGet("lk.dead." + dom + "." + id) === "1"; }
function markDead(dom, id) { lsSet("lk.dead." + dom + "." + id, "1"); }

function cardHtml(x) {
  var cov = x.coverPath || x.horizontalCoverPath || "";
  var dead = x.__dom ? isDead(x.__dom, x.id) : (S.domain !== "home" && isDead(S.domain, x.id));
  var tag = x.chargeType === 0 ? '<span class="pill free">免费</span>'
          : x.chargeType === 2 ? '<span class="pill vip">会员</span>'
          : '<span class="pill coin">金币</span>';
  return '<div class=card' + (dead ? " dead" : "") + ' data-id="' + x.id + '"' + (x.__dom ? ' data-dom="' + x.__dom + '"' : "") + '><div class=cw>' +
    (cov ? '<img class=cv loading=lazy src="" data-src="' + esc(cov) + '" alt="">' : '<div class=cv></div>') +
    '<span class=bdg>' + esc(x.classify || x.channel || "") + "</span>" +
    (dead ? '<span class=bdg2>无源</span>' : "") +
    (x.timeCount ? '<span class=fin>' + esc(x.timeCount) + "</span>" : "") +
    '</div><div class=b><div class=n>' + esc(x.name) + "</div>" +
    '<div class=s><span>' + esc(x.author || "") + "</span>" + tag + "</div>" +
    '<div class=s><span>' + esc(x.serialStateString || "") + "</span><span>" + (x.heat || 0) + "</span></div>" +
    "</div></div>";
}

/* 推荐流：各开放域取一页最新，按域轮转混排；每次刷新换一批（页码轮转） */
function loadFeed() {
  var pool = FEED_DOMAINS.filter(function (d) { return verAllows(S.ver, d); });
  if (!pool.length) {
    $("#grid").innerHTML = '<p class=tip>当前档位没有可推荐的内容池，换个档位试试。</p>';
    $("#cnt").textContent = "共 0 项 · 已载 0"; $("#more").innerHTML = "";
    return Promise.resolve();
  }
  $("#grid").innerHTML = '<div class=skeleton>' + new Array(9).join('<div class=sk-card><div class=sk-cv></div><div class=sk-line></div><div class=sk-line short></div></div>') + '</div>';
  var round = S.feedRound = (S.feedRound || 0) + 1;
  var tasks = pool.map(function (d, i) {
    // 每轮把各域页码错开，避免"永远第一页"的固定观感
    var page = 1 + ((round + i) % 4);
    return call("/api/" + d + "/list", { page: page, limit: 8, sortType: 2 })
      .then(function (r) { return { d: d, rows: (r.data || []).map(function (x) { x.__dom = d; return x; }) }; })
      .catch(function () { return { d: d, rows: [] }; });
  });
  return Promise.all(tasks).then(function (rs) {
    var out = [];
    var maxN = 0;
    rs.forEach(function (r) { if (r.rows.length > maxN) maxN = r.rows.length; });
    for (var i = 0; i < maxN; i++) {           // 域间交错，视觉上像"混合推荐"
      rs.forEach(function (r) { if (r.rows[i]) out.push(r.rows[i]); });
    }
    S.list = out;
    $("#cnt").textContent = "推荐 " + out.length + " 项 · 第 " + round + " 批";
    $("#grid").innerHTML = out.length ? out.map(cardHtml).join("")
      : '<p class=tip>暂时没有推荐内容，点刷新换一批。</p>';
    $$("#grid img[data-src]").forEach(function (im) { showImg(im, im.getAttribute("data-src")); });
    $$("#grid .card").forEach(function (c) {
      c.onclick = function () {
        var id = +c.dataset.id, dom = c.dataset.dom || S.domain;
        if (dom !== "home") { S.domain = dom; paintDomains(); loadNav(); }
        openDetail(id);
      };
    });
    $("#more").innerHTML = '<button id=btnMore>换一批</button>';
    var bm = $("#btnMore"); if (bm) bm.onclick = function () { loadFeed(); };
  });
}

/* 翻页后滚到列表头部（不是页面最顶部），搜索栏与分类仍可见 */
function scrollToList() {
  var g = $("#grid");
  if (!g) return;
  var top = 0, el = g;
  while (el) { top += el.offsetTop || 0; el = el.offsetParent; }
  try { window.scrollTo(0, Math.max(0, top - 90)); } catch (e) {}
}

function loadList(reset, keepPage) {
  if (reset) { if (!keepPage) S.page = 1; S.list = []; }
  if (S.domain === "home") return loadFeed();
  if (!verAllows(S.ver, S.domain)) { // 档位过滤：换档立刻看到不同内容池
    S.list = [];
    $("#cnt").textContent = "共 0 项 · 已载 0";
    $("#grid").innerHTML = '<p class=tip>' + esc(S.domain) + " 在<b>" + VLABEL[S.ver] + "</b>档位下内容为空 ——" +
      "换档试试（正版只开放影视/小说，幸福版开放 5 类，纯净版含短剧），或换个频道/分类。</p>";
    $("#more").innerHTML = "";
    return Promise.resolve();
  }
  // 点「加载更多」时不清空已有卡片：一旦把 #grid 换成骨架屏，页面高度瞬间塌掉，
  // 浏览器就会把滚动位置收回到顶部（用户说的"回到最顶部"）。所以追加模式不动旧 DOM。
  var append = !reset && S.list.length > 0;
  if (!append) $("#grid").innerHTML = '<div class=skeleton>' + new Array(9).join('<div class=sk-card><div class=sk-cv></div><div class=sk-line></div><div class=sk-line short></div></div>') + '</div>';
  var body = { page: S.page, limit: 24, sortType: S.sortType };
  if (S.keyword) body.keyword = S.keyword;
  if (S.classifyId) body.classifyId = S.classifyId;
  if (S.channelId) body.channelId = S.channelId;
  return call("/api/" + S.domain + "/list", body).then(function (r) {
    var rows = r.data || r.rows || [];
    // 会员片（chargeType=2）不需要沉底：每个新游客号有 1 张长视频券能直接解锁体验，
    // 券用完会自动换号续上。真正放不出来的是 content=-1 的坏源，那与排序无关。
    // 所以保持服务端给的顺序（综合/最新/冷门都由 sortType 决定）。
    S.list = S.list.concat(rows);
    $("#cnt").textContent = "共 " + (r.total || S.list.length) + " 项 · 已载 " + S.list.length;
    if (append) {
      // 追加：只插新卡片，旧卡片/滚动位置/已解码封面全部保留
      var y0 = window.pageYOffset || (document.documentElement && document.documentElement.scrollTop) || 0;
      $("#grid").insertAdjacentHTML("beforeend", rows.map(cardHtml).join(""));
      $$("#grid img[data-src]").forEach(function (im) { showImg(im, im.getAttribute("data-src")); });
      $$("#grid .card").forEach(function (c) { c.onclick = function () { openDetail(+c.dataset.id); }; });
      try { window.scrollTo(0, y0); } catch (e) {}
    } else {
      $("#grid").innerHTML = S.list.length ? S.list.map(cardHtml).join("")
        : '<p class=tip>' + esc(S.domain) + " 在<b>" + VLABEL[S.ver] + "</b>档位下内容为空 ——" +
          "换档试试（正版只开放影视/小说，幸福版开放 5 类，纯净版含短剧），或换个频道/分类。</p>";
      $$("#grid img[data-src]").forEach(function (im) { showImg(im, im.getAttribute("data-src")); });
      $$("#grid .card").forEach(function (c) { c.onclick = function () { openDetail(+c.dataset.id); }; });
    }
    // 分页（上一页/下一页）比"加载更多"稳：整页替换不会让滚动位置漂移，
    // 也不用担心追加时页面高度塌陷把视口拽回顶部。
    var total = +(r.total || 0);
    var pages = total > 0 ? Math.ceil(total / 24) : 0;
    var hasPrev = S.page > 1, hasNext = rows.length >= 24 && (!pages || S.page < pages);
    $("#more").innerHTML = (hasPrev || hasNext || pages > 1)
      ? '<div class=pager>' +
        '<button class=ghost id=btnPgPrev' + (hasPrev ? "" : " disabled") + '>上一页</button>' +
        '<span class=pg>第 ' + S.page + (pages ? " / " + pages : "") + ' 页</span>' +
        '<button class=ghost id=btnPgNext' + (hasNext ? "" : " disabled") + '>下一页</button>' +
        '</div>' : "";
    // keepPage=true：翻页时保留刚改过的 S.page，否则 loadList(true) 会把它重置回第 1 页。
    var bp = $("#btnPgPrev");
    if (bp) { bp.disabled = !hasPrev; bp.onclick = function () { if (!hasPrev) return; S.page--; loadList(true, true); scrollToList(); }; }
    var bn = $("#btnPgNext");
    if (bn) { bn.disabled = !hasNext; bn.onclick = function () { if (!hasNext) return; S.page++; loadList(true, true); scrollToList(); }; }
  }).catch(function (e) {
    $("#grid").innerHTML = '<p class=err>列表加载失败：' + esc(String((e && e.message) || e).slice(0, 80)) +
      ' <button class=ghost id=btnRetry>重试</button></p>';
    var br = $("#btnRetry"); if (br) br.onclick = function () { loadList(true); };
  });
}

/* ---------- 详情 / 章节 / 播放 ---------- */
function stopPlay() {
  try { if (S.hls) S.hls.destroy(); } catch (e) {}
  S.hls = null;
  var all = $$("#pStage video, #pStage audio");
  if (S.media && all.indexOf(S.media) < 0) all.push(S.media);
  var seen = [];
  all.forEach(function (m) {
    if (!m || seen.indexOf(m) >= 0) return; seen.push(m);
    try { m.pause(); } catch (e) {}
    try { m.removeAttribute("src"); m.src = ""; } catch (e) {}
    try { m.load(); } catch (e) {}
    try { m.currentTime = 0; } catch (e) {}
  });
  S.media = null;
}

function openDetail(id) {
  var hit = null;
  S.list.forEach(function (x) { if (String(x.id) === String(id)) hit = x; });
  if (S.domain === "home" && hit && hit.__dom) { S.domain = hit.__dom; paintDomains(); }
  S.curRes = id; S.lines = []; S.chaps = []; S.idx = -1;
  stopPlay();
  $("#mask").classList.add("on");
  $("#pTitle").textContent = hit ? hit.name : "#" + id;
  $("#pNote").innerHTML = hit ? esc(String(hit.synopsis || "").slice(0, 160)) : "";
  $("#pStage").innerHTML = '<div class=stage-loading><span class=spin></span><span>正在解析详情…</span></div>';
  $("#eps").innerHTML = ""; $("#pPos").textContent = ""; $("#selLine").innerHTML = "";
  api("/api/" + S.domain + "/detail", { id: id }).then(function (r) {
    var d = r.data || {};
    if (d.name) $("#pTitle").textContent = d.name;
    if (d.synopsis) $("#pNote").innerHTML = esc(String(d.synopsis).slice(0, 160));
    S.lines = d.linkList || [];
    // 收费类型：1=免费（不耗券）；2=金币/会员片（40 金币，每号 1 张长视频券可直接解锁体验）
    S.curCharge = d.chargeType;
    S.curPricing = d.chapterPricing;
    if (S.domain === "vlog") {                       // 小视频：detail 直接给 vlogUrl
      if (d.vlogUrl) renderMedia(d.vlogUrl, d.name);
      else $("#pStage").innerHTML = '<p class=err>无播放地址</p>';
      return;
    }
    loadChapters();
  });
}

function loadChapters() {
  var body = { id: S.curRes };
  if (S.lines.length) {
    // 按档位给线路定序：正版偏官方 VOD，幸福版/纯净版偏第三方回源。
    // 只读已学到的域名（播放时顺手记录），不额外发请求。
    var wantOff = S.ver === 1;
    S.lines = S.lines.slice().sort(function (x, y) {
      var hx = (S.lineHosts && S.lineHosts[x.id]) || "", hy = (S.lineHosts && S.lineHosts[y.id]) || "";
      var rx = !hx ? 1 : (OFF.test(hx) === wantOff ? 0 : 1);
      var ry = !hy ? 1 : (OFF.test(hy) === wantOff ? 0 : 1);
      return rx - ry;
    });
    if (!S.lineId || !S.lines.some(function (l) { return +l.id === +S.lineId; })) S.lineId = +S.lines[0].id;
    body.linkId = S.lineId;
    if (!S.lineHosts) S.lineHosts = {};
    $("#selLine").innerHTML = '<option value="">' + (S.ver === 1 ? "线路（官方优先）" : "线路（回源优先）") + "</option>" +
      S.lines.map(function (l) {
        return '<option value="' + l.id + '"' + (+l.id === +S.lineId ? " selected" : "") + ">" + esc(l.title || l.id) + "</option>";
      }).join("");
    $("#selLine").onchange = function () { S.lineId = +this.value; loadChapters(); };
  }
  api("/api/" + S.domain + "/chapterList", body).then(function (r) {
    var ch = r.data || [];
    if (!ch.length) { $("#pStage").innerHTML = '<p class=err>无章节（' + esc(r.msg || "") + "）</p>"; return; }
    S.chaps = ch;
    $("#eps").innerHTML = ch.map(function (c, i) {
      return '<button data-i="' + i + '" class="' + (c.cost > 0 ? "paid" : "") + '">' + esc(c.title || ("#" + c.sequence)) + "</button>";
    }).join("");
    $$("#eps button").forEach(function (b) { b.onclick = function () { goChap(+b.dataset.i); }; });
    var lastKey = "lk.last." + S.domain + "." + S.curRes;
    var start = +(lsGet(lastKey) || 0);
    goChap(Math.min(Math.max(0, start), ch.length - 1), true);
  });
}

function goChap(i, silent) {
  if (i < 0 || i >= S.chaps.length) return;
  S.idx = i;
  var c = S.chaps[i];
  $$("#eps button").forEach(function (b) { b.classList.toggle("sel", +b.dataset.i === i); });
  var sel = $('#eps button[data-i="' + i + '"]');
  if (sel && sel.scrollIntoView) { try { sel.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (e) {} }
  if (!silent) $("#pPos").textContent = (i + 1) + " / " + S.chaps.length;
  lsSet("lk.last." + S.domain + "." + S.curRes, String(i));
  var body = { id: S.curRes, sequence: c.sequence };
  if (S.lines.length) body.linkId = S.lineId;
  if (["fiction", "cartoon", "voice"].indexOf(S.domain) >= 0) body.chapterId = c.id;
  $("#pNote").innerHTML = '<span class=dim>解析中…</span>';
  api("/api/" + S.domain + "/validatePurchase", { id: S.curRes, sequence: c.sequence, chapterId: c.id }).then(function (v) {
    var d = v.data || {};
    window.__lastGate = "buyStatus=" + d.buyStatus;   // 闸门结果留痕，避免被后续换号提示覆盖（自检/排障用）
    $("#pNote").innerHTML = "闸门 <b class=ok>buyStatus=" + d.buyStatus + "</b> · chargeType " + d.chargeType + " · " + esc(v.msg || "");
    return fetchDetail(body, 0);
  });

  // 单条线路 1403 很常见（第三方回源随时失效）。逐条自动换线，全部失败才报错。
  var visited = [];
  function fetchDetail(b, tried, borrowTok) {
    visited.push(+b.linkId);
    var p = borrowTok ? apiWithToken("/api/" + S.domain + "/chapterDetail", b, borrowTok) : api("/api/" + S.domain + "/chapterDetail", b);
    return p.then(function (r) {
      // 免费账号的观影券用完 -> 服务端 1403。自动换新游客号重试（保留手动换 KEY 兜底）。
      // 1403 = 服务端判定"要会员/金币/观看次数已用完"。
      // 借一次新游客号（新号有约 4 集券）就能救回"券用完"的情形；
      // 但若借来的号仍然 1403，说明是会员/金币硬门槛，继续换号只是白跑，直接停下说明原因。
      // 1403 = "扣除金币失败" = 这个号的观影券用完了（实测语义）：
      //   短剧/短视频：每号约 4 张券，同一号 seq1-4 可播、seq5 起 1403，与第几集无关，按账号总量算。
      //   长视频会员片（chargeType=2，40 金币）：每号 1 张券 —— 新号第一次能直接解锁拿到 m3u8，
      //     同一号再解锁第二部就 1403。所以「券」就是用来免费体验会员/金币内容的。
      //   免费长视频（chargeType=1）不消耗券。
      // 结论：1403 一律换新游客号 = 立刻拿到新券，可以一直续下去。
      if (r.code === 1403 && tried < GUEST_SWAP_MAX) {
        $("#pNote").innerHTML = '<span class=warn>' + (S.curCharge === 2 ? "本号长视频券（会员片）已用完" : "本号观影券已用完") +
          '，自动换新游客号续看…（第 ' + (tried + 1) + ' 次）</span>';
        return guestLogin({ persist: false }).then(function (g) {
          if (!g.ok) return finishDetail(r);
          return fetchDetail(b, tried + 1, g.token); // 新号 = 新额度，把 token 传下去
        });
      }
      if (r.code === 1403 && S.lines.length && tried < S.lines.length) {
        var next = S.lines.filter(function (l) { return visited.indexOf(+l.id) < 0; })
                          .sort(function (x, y) { return +x.id - +y.id; })[0];
        if (next) {
          b.linkId = +next.id; S.lineId = +next.id;
          if ($("#selLine")) $("#selLine").value = String(next.id);
          $("#pNote").innerHTML = '<span class=warn>线路不可用，自动换线中…（第 ' + (tried + 1) + ' 条）</span>';
          return fetchDetail(b, tried + 1, borrowTok);
        }
      }
      // 上游"坏源"：code=200 但 content="-1"（会员/下架资源常见）。逐条换线，全试完再报错。
      var c0 = r.code === 200 && r.data ? r.data.content : null;
      if ((c0 === "-1" || c0 === -1) && S.lines.length) {
        var nx = S.lines.filter(function (l) { return visited.indexOf(+l.id) < 0; })[0];
        if (nx) {
          b.linkId = +nx.id; S.lineId = +nx.id;
          if ($("#selLine")) $("#selLine").value = String(nx.id);
          $("#pNote").innerHTML = '<span class=warn>这条线路没有片源(content=-1)，自动换线中…（第 ' + (visited.length + 1) + ' 条）</span>';
          return fetchDetail(b, tried + 1, borrowTok);
        }
      }
      return finishDetail(r);
    });
    function finishDetail(r) {
      if (r.code === 200 && r.data && (r.data.content === "-1" || r.data.content === -1)) {
        $("#pStage").innerHTML = '<p class=err>该片上游没有片源（服务端返回 content=-1）。</p>' +
          '<p class=dim>实测结论：换券、换金币、换游客号、换线路都拿不到地址——同一部片重复 4 次全部 -1，' +
          '有 11 金币的号和 0 金币的号结果完全一样。这是片源本身缺失（服务器上没有这个视频文件），不是券或金币的问题。</p>' +
          '<p class=dim>幸福版影视池约 1/4 是这种死源；<b>纯净版影视池实测 24/24 全部有源</b>，想稳定看片就切纯净版。</p>' +
          (S.curCharge === 2 ? '<p class=err>注意：会员片遇到死源时，长视频券已经被服务端扣掉了（实测 1→0）但地址是 -1。' +
            '这是上游的坑，站点这边补不回来，只能换号重置券。</p>' : "") +
          '<p><button class=ghost id=btnErrNext>换下一部</button> <button class=ghost id=btnErrVer2>切纯净版</button>' +
          ' <button class=ghost id=btnErrKey2>换 KEY 试试</button></p>';
        markDead(S.domain, S.curRes);
        wireNext();
        var bk2 = $("#btnErrKey2"); if (bk2) bk2.onclick = function () { $("#tokenIn").value = S.token; openDrawer("#tokenBox"); };
        var bv2 = $("#btnErrVer2"); if (bv2) bv2.onclick = function () { setVer(3); $("#btnClose").click(); };
        return;
      }
      if (r.code !== 200) {
        var why = r.code === 401
          ? "取播放地址需要有效身份（目录与章节游客可看，只有这一步服务端硬验 token）。点右上角 KEY 登录游客号或粘贴新的 Authorization。"
          : r.code === 1403 ? (S.curCharge === 2
              ? "长视频券已用尽（会员片每号 1 张），换号也没能续上（服务端 1403）。点「换下一部」看别的，或点右上角 KEY 换账号。"
              : "观影券已用尽且换号仍未续上（服务端 1403）。点「换下一部」继续看，或点右上角 KEY 换账号。")
          : esc(r.msg || "");
        $("#pStage").innerHTML = '<p class=err>' + esc(r.code) + " · " + why +
          '</p><p><button class=ghost id=btnErrNext>换下一部</button>' +
          ' <button class=ghost id=btnErrKey>点此换 KEY</button> <button class=ghost id=btnErrVer>切纯净版</button></p>';
        if (r.code === 1403) markDead(S.domain, S.curRes);   // 会员/金币硬门槛：记下来，换下一部时跳过
        var bk = $("#btnErrKey"); if (bk) bk.onclick = function () { $("#tokenIn").value = S.token; openDrawer("#tokenBox"); };
        var bv = $("#btnErrVer"); if (bv) bv.onclick = function () { setVer(3); $("#btnClose").click(); };
        wireNext();
        return;
      }
      renderContent(r.data || {}, c);
    }
  }
}

/* 错误页的「换下一部」：跳过本地已标记无源的条目，避免连续撞同一个坏片 */
function wireNext() {
  var bn = $("#btnErrNext");
  if (!bn) return;
  bn.onclick = function () {
    var idx = -1;
    S.list.forEach(function (x, i) { if (String(x.id) === String(S.curRes)) idx = i; });
    var nxt = null;
    for (var k = idx + 1; k < S.list.length; k++) {
      var c2 = S.list[k], dm = c2.__dom || S.domain;
      if (!isDead(dm, c2.id)) { nxt = c2; break; }
    }
    $("#btnClose").click();
    if (nxt) setTimeout(function () { openDetail(+nxt.id); }, 120);
  };
}

function renderContent(d, meta) {
  var c = d.content;
  stopPlay();
  $("#pStage").innerHTML = "";
  if (c == null || c === "" || c === "-1" || c === -1) {
    $("#pStage").innerHTML = '<p class=err>content 为空/无效（这一集上游没有正文或片源）</p>' +
      '<p><button class=ghost id=btnErrNext>换下一部</button></p>';
    wireNext();
    return;
  }
  if (typeof c === "string" && c.indexOf(",http") > 0) {        // 漫画：逗号分隔图片
    var us = c.split(",").filter(Boolean);
    $("#pStage").innerHTML = '<div class=pimgs>' + us.map(function (u, i) {
      return '<img loading=lazy src="" data-src="' + esc(u) + '" alt="第' + (i + 1) + '页">';
    }).join("") + "</div>";
    $$("#pStage img").forEach(function (im) { showImg(im, im.getAttribute("data-src")); });
    if (d.title) $("#pTitle").textContent = d.title;
    S.scrollAuto(); return;
  }
  if (typeof c !== "string") { $("#pStage").innerHTML = "<pre>" + esc(JSON.stringify(d, null, 1)) + "</pre>"; return; }
  if (!/^https?:\/\//i.test(c)) {                               // 小说正文
    $("#pStage").innerHTML = '<div class=ptext>' + esc(c) + "</div>";
    if (d.title) $("#pTitle").textContent = d.title;
    S.scrollAuto(); return;
  }
  renderMedia(c, d.title);
}

/* ---------- 媒体播放：直连（实测 https + ACAO=*），HLS 交给 hls.js ---------- */
function renderMedia(url, title) {
  var isM3u8 = url.slice(-5) === ".m3u8" || url.indexOf(".m3u8?") > 0;
  var isAudio = /\.(mp3|m4a|aac|wav)(\?|$)/i.test(url);
  var el = document.createElement(isAudio ? "audio" : "video");
  el.controls = true; el.playsInline = true; el.setAttribute("webkit-playsinline", "true");
  if (isAudio) el.style.width = "100%";
  $("#pStage").appendChild(el);
  S.media = el;
  if (title) $("#pTitle").textContent = title;

  if (isM3u8 && window.Hls && Hls.isSupported()) {
    S.hls = new Hls({ maxBufferLength: 30 });
    S.hls.loadSource(url);
    S.hls.attachMedia(el);
    S.hls.on(Hls.Events.MANIFEST_PARSED, function () { el.play().catch(function () { tapHint(el); }); });
    S.hls.on(Hls.Events.ERROR, function (ev, i) {
      if (i && i.fatal) {
        if (i.details === "fragLoadError" || i.type === "networkError") {
          $("#pNote").innerHTML = '<span class=err>该线路加载失败，点下拉换一条（第三方回源线路更稳）</span>';
        } else $("#pNote").innerHTML = '<span class=err>HLS ' + esc(i.details || "") + "</span>";
      }
    });
  } else if (isAudio) {
    // 听书域音频被上游整段 +0x12 混淆，浏览器直接 src 无法解码；fetch 还原成 Blob 再播
    el.setAttribute("data-src", url);
    if (S.blobs[url]) {
      el.src = S.blobs[url]; el.play().catch(function () { tapHint(el); });
    } else {
      fetch(url, { mode: "cors" }).then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
        var u = LK.decodeMediaBuf(buf);
        var obj = URL.createObjectURL(new Blob([u], { type: LK.mediaMime(u) }));
        S.blobs[url] = obj; el.src = obj;
        el.play().catch(function () { tapHint(el); });
      }).catch(function () { el.src = url; el.play().catch(function () { tapHint(el); }); });
    }
  } else {
    el.src = url; el.play().catch(function () { tapHint(el); });
  }
  // 移动端浏览器常拒绝非用户手势的自动播放：降级为"点一下开播"，不静默失败
  function tapHint(node) {
    var hint = document.createElement("div");
    hint.className = "tapgo";
    hint.textContent = "点我播放";
    hint.onclick = function () { node.play().catch(function () {}); hint.remove(); };
    $("#pStage").appendChild(hint);
  }
  // 播完自动连下一集
  el.addEventListener("ended", function () { if (S.auto) nextChap("播完"); });
  wireMediaGestures(el);   // 鼠标/触屏长按 3x，松开恢复
  // 记录线路真实域名，供切档时智能预选（零额外请求）
  try {
    var host = (url.split("/")[2] || "").toLowerCase();
    if (!S.lineHosts) S.lineHosts = {};
    if (S.lineId) S.lineHosts[S.lineId] = host;
  } catch (e) {}
  $("#pPos").textContent = (S.idx + 1) + " / " + (S.chaps.length || 1);
}

/* 图文（小说/漫画）滚到底自动连播 */
S.scrollAuto = function () {
  var box = $("#mask");
  if (box.__wired) return;
  box.__wired = 1;
  box.addEventListener("scroll", function () {
    if (!S.auto || !S.chaps.length) return;
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 60) nextChap("读完");
  });
};
function nextChap(why) {
  if (S.idx + 1 < S.chaps.length) { goChap(S.idx + 1); }
  else { $("#pPos").textContent = "已是最后一章"; }
}

/* ---------- 档位：切换即换参数重发 + 重渲染（并后台落库） ---------- */
function paintVer() {
  $("#tagVer").textContent = VLABEL[S.ver] || "…";
  $("#tagVer").className = "tag " + (S.ver === 1 ? "" : "on");
  $$("#segVer button").forEach(function (b) { b.classList.toggle("sel", +b.dataset.v === S.ver); });
}
function setVer(v) {
  S.ver = v; lsSet("lk.ver", String(v)); paintVer();
  $("#tagVer").textContent = VLABEL[v] + "…";
  // 切档后当前域若不开放，自动落到该档第一个可用内容池
  if (!verAllows(v, S.domain)) {
    var next = null;
    DOMAINS.forEach(function (d) { if (!next && verAllows(v, d[0])) next = d[0]; });
    if (next) { S.domain = next; S.channelId = 0; S.classifyId = 0; paintDomains(); }
  }
  paintDomains();
  // 账号档位仍在后台落库（失败也不影响前端切换体验）
  api("/api/user/editInfo", { showVersion: v }).catch(function () {});
  $("#tagVer").textContent = VLABEL[v];
  S.page = 1;
  loadNav(); loadList(true);
  if ($("#mask").classList.contains("on") && S.curRes) {
    if (S.domain === "vlog") openDetail(S.curRes); else loadChapters();
  }
}
$$("#segVer button").forEach(function (b) { b.onclick = function () { setVer(+b.dataset.v); }; });

/* 档位以服务端账号状态为准：新注册的游客号默认 showVersion=2（幸福版，短剧空）。
   前端若硬写 3，首屏就会去拉 playlet 拿到空列表，看起来像"内容不更新"。
   只在用户还没手动选过档位（无 lk.ver）时自动跟随，之后一律以本地选择为准并落库。 */
function syncVer() {
  if (lsGet("lk.ver")) {          // 用户选过档位：以本地为准，只把当前域纠正到该档开放域
    if (!verAllows(S.ver, S.domain) && S.domain !== "home") {
      var pick0 = null;
      DOMAINS.forEach(function (d) { if (!pick0 && verAllows(S.ver, d[0])) pick0 = d[0]; });
      if (pick0) { S.domain = pick0; paintDomains(); }
    }
    return Promise.resolve(S.ver);
  }
  return api("/api/user/loginInfo", null, "GET").then(function (r) {
    var v = r && r.code === 200 && r.data && +r.data.showVersion;
    if (v === 1 || v === 2 || v === 3) {
      S.ver = v; lsSet("lk.ver", String(v)); paintVer(); paintDomains();
      if (!verAllows(v, S.domain)) {
        var next = null;
        DOMAINS.forEach(function (d) { if (!next && verAllows(v, d[0])) next = d[0]; });
        if (next) { S.domain = next; S.channelId = 0; S.classifyId = 0; paintDomains(); }
      }
    } else if (!S.ver) { S.ver = 3; paintVer(); paintDomains(); }
    return S.ver;
  }).catch(function () { if (!S.ver) { S.ver = 3; paintVer(); paintDomains(); } return S.ver; });
}

/* ---------- 控件绑定 ---------- */
var searching = false;
$("#sort").value = String(S.sortType);
$("#sort").onchange = function () { S.sortType = +this.value || 0; lsSet("lk.sort", String(S.sortType)); loadList(true); };
$("#btnRefresh").onclick = function () { var b=this; var old=b.textContent; b.textContent = S.domain === "home" ? "换批中…" : "刷新中…"; b.disabled=true;
  var p=loadList(true); if (p && p.finally) p.finally(function(){b.textContent=old;b.disabled=false;}); else setTimeout(function(){b.textContent=old;b.disabled=false;},700); };
$("#btnGo").onclick = function () {
  if (searching) return;
  S.keyword = $("#kw").value.trim(); S.classifyId = 0; S.channelId = 0;
  // 推荐流没有搜索能力：有关键词时落到本档第一个开放内容池
  if (S.domain === "home") {
    var pick = null;
    DOMAINS.forEach(function (d) { if (!pick && verAllows(S.ver, d[0])) pick = d[0]; });
    if (pick) { S.domain = pick; lsSet("lk.dom", pick); paintDomains(); loadNav(); }
  }
  searching = true; var b = this; var old = b.textContent; b.textContent = "搜索中…"; b.disabled = true;
  var done = function () { searching = false; b.textContent = old; b.disabled = false; };
  var p = loadList(true); if (p && p.finally) p.finally(done); else setTimeout(done, 800);
};
$("#kw").addEventListener("keydown", function (e) { if (e.key === "Enter") $("#btnGo").click(); });
$("#btnPrev").onclick = function () { goChap(S.idx - 1); };
$("#btnNext").onclick = function () { goChap(S.idx + 1); };
$("#ckAuto").checked = S.auto;
$("#ckAuto").onchange = function () { S.auto = this.checked; lsSet("lk.auto", this.checked ? "1" : "0"); };
$("#btnClose").onclick = function () { stopPlay(); $("#pStage").innerHTML = ""; $("#mask").classList.remove("on"); closeDrawers(); };
/* ---------- 播放器快捷键 / 长按倍速（像视频网站一样操作） ---------- */
function withMedia(fn) { var m = S.media; if (!m) return; try { return fn(m); } catch (e) {} }
var __hotNoteTimer = null;
function flashNote(txt) {
  var n = $("#pNote"); if (!n) return;
  var oldHtml = n.innerHTML;
  n.innerHTML = '<span class=ok>' + esc(txt) + '</span>';
  clearTimeout(__hotNoteTimer);
  __hotNoteTimer = setTimeout(function () { if (n.innerHTML.indexOf(esc(txt)) >= 0) n.innerHTML = oldHtml; }, 850);
}
function mediaSeek(d) {
  withMedia(function (m) {
    if (!isFinite(m.duration) || m.duration <= 0) { flashNote("视频还没加载好，稍等"); return; }
    var t = (m.currentTime || 0) + d;
    m.currentTime = Math.max(0, Math.min(m.duration - 0.1, t));
    flashNote((d > 0 ? "快进 +" : "快退 ") + Math.abs(d) + "s");
  });
}
function mediaVolume(d) {
  withMedia(function (m) {
    var v = Math.max(0, Math.min(1, (m.volume == null ? 1 : m.volume) + d));
    m.volume = v; m.muted = false;
    flashNote("音量 " + Math.round(v * 100) + "%");
  });
}
function mediaToggle() {
  withMedia(function (m) {
    if (m.paused) m.play().catch(function () {}); else m.pause();
    flashNote(m.paused ? "已暂停" : "播放中");
  });
}
function wireMediaGestures(el) {
  var timer = null, long = false, base = 1;
  function down(e) {
    if (e.button !== undefined && e.button !== 0) return;
    base = el.playbackRate || 1; long = false;
    timer = setTimeout(function () {
      long = true;
      try { el.playbackRate = 3; flashNote("长按倍速 3x"); } catch (err) {}
    }, 450);
  }
  function up() {
    if (timer) clearTimeout(timer); timer = null;
    if (long) { try { el.playbackRate = base; } catch (err) {} }
    long = false;
  }
  el.addEventListener("pointerdown", down);
  ["pointerup", "pointercancel", "pointerleave", "lostpointercapture"].forEach(function (k) { el.addEventListener(k, up); });
  el.addEventListener("contextmenu", function (e) { if (long) e.preventDefault(); });
}
document.addEventListener("keydown", function (e) {
  var tag = (e.target && e.target.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return;   // 输入框里不抢快捷键
  if (e.key === "Escape" && ($("#tokenBox").classList.contains("on") || $("#apiBox").classList.contains("on"))) { closeDrawers(); return; }
  if (!$("#mask").classList.contains("on")) return;
  if (e.key === "Escape") { $("#btnClose").click(); return; }
  var has = !!S.media;
  if (e.key === " " || e.code === "Space") { e.preventDefault(); if (has) mediaToggle(); return; }
  if (e.key === "ArrowRight") { e.preventDefault(); if (has) mediaSeek(5); else goChap(S.idx + 1); return; }
  if (e.key === "ArrowLeft")  { e.preventDefault(); if (has) mediaSeek(-5); else goChap(S.idx - 1); return; }
  if (e.key === "ArrowUp")    { e.preventDefault(); if (has) mediaVolume(0.1); else goChap(S.idx - 1); return; }
  if (e.key === "ArrowDown")  { e.preventDefault(); if (has) mediaVolume(-0.1); else goChap(S.idx + 1); return; }
  if (e.key === "PageDown") { e.preventDefault(); goChap(S.idx + 1); return; }
  if (e.key === "PageUp") { e.preventDefault(); goChap(S.idx - 1); return; }
  if (e.key === "f" || e.key === "F") {
    withMedia(function (m) { if (m.requestFullscreen) m.requestFullscreen(); else if (m.webkitEnterFullscreen) m.webkitEnterFullscreen(); });
    return;
  }
});
document.addEventListener("visibilitychange", function () {
  if (document.hidden) $$("#pStage video, #pStage audio").forEach(function (m) { try { m.pause(); } catch (e) {} });
});
/* 身份状态：游客=只能逛；带有效 token=可取播放地址。两者互不干扰。 */
function paintToken() {
  var t = $("#btnToken"), tag = $("#tagId");
  if (!t) return;
  if (S.tokenDead) { t.textContent = "KEY!"; t.className = "ic bad"; }
  else if (S.token) { t.textContent = "KEY"; t.className = "ic ok"; }
  else { t.textContent = "游客"; t.className = "ic"; }
  if (tag) {
    var guest = !S.token || S.tokenDead;
    tag.textContent = guest ? "游客（小说/漫画可浏览，播放需身份）" : "已带登录态";
    tag.className = "tag " + (guest ? "warn" : "on");
  }
  var tip = $("#tokenTip");
  if (tip) tip.innerHTML = S.tokenDead
    ? '<span class=err>当前 token 被服务端拒绝（账号删除或密钥轮换）；目录仍可浏览，点「换新游客号」或粘贴新的。</span>'
    : (S.token ? '<span class=ok>已设置</span>（JWT 无 exp，邀请码 ' + esc(lsGet("lk.invite") || DEFAULT_INVITE) + '）。' +
        '观影券用完会自动借新游客号取地址；也可点「换新游客号」手动换。' : "未设置：点「换新游客号」自动注册带邀请码的免费号，或粘贴自己的 Authorization");
}
function closeDrawers() { $("#tokenBox").classList.remove("on"); $("#apiBox").classList.remove("on"); var d = $("#drawerDim"); if (d) d.classList.remove("on"); document.body.classList.remove("drawer-open"); }
function openDrawer(id) { var d = $("#drawerDim"); if (d) d.classList.add("on"); $("#tokenBox").classList.remove("on"); $("#apiBox").classList.remove("on"); $(id).classList.add("on"); document.body.classList.add("drawer-open"); }
$("#btnToken").onclick = function () { if ($("#tokenBox").classList.contains("on")) { closeDrawers(); return; } $("#tokenIn").value = S.token; openDrawer("#tokenBox"); };
$("#btnSave").onclick = function () {
  S.token = ($("#tokenIn").value || "").replace(/^Bearer\s+/i, "").trim();
  localStorage.setItem("lk.token", S.token);
  S.ownToken = !!S.token; lsSet("lk.own", S.token ? "1" : "0");
  S.tokenDead = false;
  paintToken();
  // 用一次真实调用验证新 token，而不是盲信
  api("/api/user/loginInfo", null, "GET").then(function (r) {
    if (r && r.code === 200) {
      var d = r.data || {};
      var vip = d.vipStatus === true || d.vipStatus === 1;
      var gold = +(d.goldCount || 0), nonGold = +(d.nonGoldCount || 0);
      S.entitlement = { vip: vip, gold: gold, nonGold: nonGold };
      var weak = !vip && gold === 0 && nonGold === 0;
      $("#tokenTip").innerHTML = '<span class=ok>已验证</span> · userId ' + d.id +
        ' · ' + (vip ? '会员' : '非会员') + ' · 金币 ' + gold + ' · 非金币 ' + nonGold +
        (weak ? '<br><span class=err>该账号无会员/金币：会员片会被服务端拒绝（1403）。可点「签到领金币」「做任务领金币」自己攒，或换号。</span>' : '');
      paintWallet(d);
    } else {
      S.tokenDead = true; paintToken();
      $("#tokenTip").innerHTML = '<span class=err>该 token 仍被拒（code ' + (r && r.code) + "）</span>";
    }
    loadList(true);
  });
};
$("#btnClr").onclick = function () {
  // 清空 KEY = 纯游客：只有 fiction/cartoon 有列表，自动落到有内容的那个
  S.token = ""; S.tokenDead = false; S.ownToken = false; lsDel("lk.token"); lsDel("lk.own");
  S.domain = "fiction"; S.channelId = 0; S.classifyId = 0; lsSet("lk.dom", "fiction");
  paintDomains(); loadNav();
  $("#tokenIn").value = ""; paintToken(); loadList(true);
};
$("#btnGuest").onclick = function () {
  var tip = $("#tokenTip");
  if (tip) tip.innerHTML = '<span class=warn>正在申请带券游客号（自动带邀请码）…</span>';
  guestLogin().then(function (g) {
    if (!g.ok) {
      if (tip) tip.innerHTML = '<span class=err>游客登录失败（code ' + esc(g.code) + '：' + esc(g.msg) + '），请稍后重试或粘贴自己的 Authorization。</span>';
      return;
    }
    S.ownToken = false; lsDel("lk.own");
    $("#tokenIn").value = g.token;
    if (tip) tip.innerHTML = '<span class=ok>游客号已就绪</span>（邀请码 ' + esc(lsGet("lk.invite") || DEFAULT_INVITE) +
      '，六个内容池全开，约 4 集观影券）。';
    refreshWallet();
    loadNav(); loadList(true);
  });
};
$("#btnBind").onclick = function () {
  var code = ($("#inviteIn").value || "").trim();
  var tip = $("#tokenTip");
  if (!S.token) { if (tip) tip.innerHTML = '<span class=err>当前没有 KEY：先点「换新游客号」或粘贴 Authorization。</span>'; return; }
  if (!code) { if (tip) tip.innerHTML = '<span class=err>请填写邀请码。</span>'; return; }
  lsSet("lk.invite", code);
  if (tip) tip.innerHTML = '<span class=warn>正在绑定邀请码 ' + esc(code) + '…</span>';
  bindInvite(S.token, code).then(function (b) {
    if (tip) tip.innerHTML = b.ok
      ? '<span class=ok>邀请码已绑定</span> · 内容池已解锁，正在重载列表…'
      : '<span class=err>绑定返回 code ' + esc(b.code) + "：" + esc(b.msg) + "</span>" +
        (b.code === 500 ? "（已绑定过上级属正常，内容池本来就已解锁）" : "");
    loadNav(); loadList(true);
  });
};
$("#btnApi").onclick = function () { if ($("#apiBox").classList.contains("on")) { closeDrawers(); return; } paintEps(); openDrawer("#apiBox"); };
$("#btnTokenClose").onclick = closeDrawers;
$("#btnApiClose").onclick = closeDrawers;
$("#drawerDim").onclick = closeDrawers;
$("#btnSign").onclick = function () { doSignIn(); };
$("#btnFarm").onclick = function () { doFarm(); };
$("#epFilter").oninput = paintEps;
$("#btnCall").onclick = doCall;

function paintEps() {
  var f = ($("#epFilter").value || "").toLowerCase();
  var list = S.eps.filter(function (e) { return !f || e.path.toLowerCase().indexOf(f) >= 0; });
  $("#epTable").innerHTML = "<tr><th>path</th><th>M</th><th></th></tr>" + list.map(function (e) {
    return "<tr><td class=mono>" + esc(e.path) + "</td><td class=mono>" + e.method +
      '</td><td><button class=ghost data-p="' + esc(e.path) + '">调用</button></td></tr>';
  }).join("");
  $$("#epTable button[data-p]").forEach(function (b) {
    b.onclick = function () {
      var e = S.eps.filter(function (x) { return x.path === b.dataset.p; })[0];
      $("#callPath").value = e.path; $("#callM").value = e.method;
      $("#callBody").value = JSON.stringify(withVer(e.path, e.body), null, 1); doCall();
    };
  });
}
function doCall() {
  var p = $("#callPath").value.trim(), m = $("#callM").value, b = {};
  try { b = JSON.parse($("#callBody").value || "{}"); } catch (e) { $("#callOut").textContent = "body 不是合法 JSON: " + e; return; }
  api(p, m === "GET" ? null : b, m).then(function (r) { $("#callOut").textContent = JSON.stringify(r, null, 1).slice(0, 20000); });
}

/* 首屏默认值迁移：老访客的 localStorage 里可能留着 lk.ver=2 或别的域，
   而现在的默认体验是「纯净版 · 影视」。用 lk.pref 记一次迁移，只强制一次，之后尊重用户手动选择。 */
function applyFirstRunDefault() {
  if (lsGet("lk.pref") === "1") return;
  lsSet("lk.ver", "3"); lsSet("lk.dom", "video"); lsSet("lk.pref", "1");
  S.ver = 3; S.domain = "video";
}

/* ---------- 启动 ---------- */
function boot() {
  applyFirstRunDefault();
  if (!S.ver) S.ver = 3;   // 默认纯净版：短剧/影视/小说/听书/漫画五池都有内容
  paintVer(); paintDomains(); paintToken();
  $("#tagGate").textContent = S.gate === "always_pass" ? "校验 恒为通过" : "校验 透传";
  $("#tagGate").className = "tag " + (S.gate === "always_pass" ? "ok" : "");
  $("#tokenIn").value = S.token;
  if ($("#inviteIn")) $("#inviteIn").value = lsGet("lk.invite") || DEFAULT_INVITE;
  // 首访即把「纯净版」记为本地档位偏好，并顺手落库，保证首屏稳定是 v3 影视栏
  if (!lsGet("lk.ver")) { lsSet("lk.ver", String(S.ver)); api("/api/user/editInfo", { showVersion: S.ver }).catch(function () {}); }
  // 首次进入（没有任何 KEY）：自动用邀请码注册一个游客号 —— 否则看不到短剧/影视/听书/小视频
  if (!S.token) {
    var nb = $("#navBadge"); if (nb) nb.textContent = "申请游客号…";
    guestLogin().then(syncVer).then(function () { refreshWallet(); loadNav(); loadList(true); });
  } else {
    syncVer().then(function () { refreshWallet(); loadNav(); loadList(true); });
  }
  fetch("endpoints.json").then(function (r) { return r.json(); })
    .then(function (j) { S.eps = j; }).catch(function () {});
}
boot();
})();

// 迷你 DOM：支持真正的嵌套解析，够跑本项目的静态页面。
let seq = 0;
const VOID = { img: 1, input: 1, br: 1, meta: 1, link: 1, source: 1, hr: 1 };
export class El {
  constructor(tag) {
    this.tagName = String(tag || "div").toUpperCase(); this._uid = ++seq;
    this.children = []; this.parentNode = null; this.dataset = {}; this.style = {};
    this._text = ""; this._html = ""; this._cls = new Set(); this._attrs = {}; this._on = {};
    const self = this;
    this.classList = {
      add: (...a) => a.forEach((x) => self._cls.add(x)),
      remove: (...a) => a.forEach((x) => self._cls.delete(x)),
      contains: (x) => self._cls.has(x),
      toggle: (x, on) => (on === undefined ? (self._cls.has(x) ? self._cls.delete(x) : self._cls.add(x)) : (on ? self._cls.add(x) : self._cls.delete(x))),
    };
  }
  get className() { return [...this._cls].join(" "); }
  set className(v) { this._cls = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
  get textContent() {
    if (this.children.length) return this.children.map((c) => c.textContent).join("");
    return this._text;
  }
  set textContent(v) { this._text = String(v == null ? "" : v); this.children = []; this._html = ""; }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    this._html = String(v == null ? "" : v); this._text = ""; this.children = [];
    parseInto(this, this._html);
  }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute(k, v) {
    if (k === "class") this.className = v;
    else if (k === "src") this._src = v;
    else if (k.startsWith("data-")) this.dataset[camel(k.slice(5))] = v;
    else if (k === "id") { this.id = v; this._attrs.id = v; byIdGlobal(v, this); }
    else this._attrs[k] = v;
  }
  getAttribute(k) {
    if (k === "class") return this.className;
    if (k === "src") return this._src === undefined ? null : this._src;
    if (k.startsWith("data-")) { const d = this.dataset[camel(k.slice(5))]; return d === undefined ? null : d; }
    return this._attrs[k] === undefined ? null : this._attrs[k];
  }
  removeAttribute(k) { if (k === "src") this._src = ""; delete this._attrs[k]; }
  addEventListener(ev, fn) { (this._on[ev] = this._on[ev] || []).push(fn); }
  // onclick 赋值已写进 _on.click，这里只跑一次，避免重复触发
  dispatchEvent(e) { (this._on[e.type] || []).slice().forEach((f) => f.call(this, e)); return true; }
  get onclick() { return (this._on.click || [])[0] || null; }
  set onclick(f) { this._on.click = f ? [f] : []; }
  get value() { return this._value !== undefined ? this._value : ""; }
  set value(v) { this._value = String(v); }
  get checked() { return this._checked !== undefined ? this._checked : false; }
  set checked(v) { this._checked = !!v; }
  get firstChild() { return this.children[0] || null; }
  focus() {} scroll() {} scrollIntoView() {}
  querySelector(s) { return query(this, s)[0] || null; }
  querySelectorAll(s) { return query(this, s); }
}
// 统一 src 读写：innerHTML 解析、setAttribute、直接赋值都落到 _src
Object.defineProperty(El.prototype, "src", {
  get() { return this._src === undefined ? "" : this._src; },
  set(v) { this._src = v; },
  configurable: true,
});
function camel(k) { return k.replace(/-(\w)/g, (_, c) => c.toUpperCase()); }
let _byId = {};
export function setById(fn) { byIdGlobal = fn; }
let byIdGlobal = () => {};

export function walk(root, out = []) {
  for (const c of root.children) { out.push(c); walk(c, out); }
  return out;
}
// 支持复合选择器：img[data-src] / button.paid / #eps button.sel
function one(el, p) {
  const parts = p.match(/[.#]?[\w-]+|\[[^\]]*\]/g) || [];
  if (!parts.length) return false;
  return parts.every((t) => {
    if (t[0] === ".") return el._cls.has(t.slice(1));
    if (t[0] === "#") return (el._attrs.id || el.id) === t.slice(1);
    if (t[0] === "[") {
      const m = t.slice(1, -1).split("="); const k = m[0].replace(/^data-/, "");
      const v = el.dataset[k] !== undefined ? el.dataset[k] : (k === "src" ? el._src : el._attrs[m[0]]);
      return m.length === 1 ? v != null && v !== "" : String(v) === m[1].replace(/^"|"$/g, "");
    }
    return el.tagName === t.toUpperCase();
  });
}
export function query(root, sel) {
  const groups = String(sel).split(",").map((s) => s.trim().split(/\s+/).filter(Boolean));
  return walk(root).filter((el) => groups.some((parts) => {
    if (!parts.length || !one(el, parts[parts.length - 1])) return false;
    let node = el.parentNode, idx = parts.length - 2;
    while (idx >= 0) {
      let found = false;
      while (node) { if (one(node, parts[idx])) { found = true; node = node.parentNode; break; } node = node.parentNode; }
      if (!found) return false;
      idx--;
    }
    return true;
  }));
}
const TAG = /<\/?(\w+)((?:"[^"]*"|'[^']*'|[^>])*?)(\/?)>/g;
const ATTR = /([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
function parseInto(host, markup) {
  const stack = [host];
  let last = 0, m;
  TAG.lastIndex = 0;
  while ((m = TAG.exec(markup))) {
    const text = markup.slice(last, m.index);
    if (text) stack[stack.length - 1]._text += text;
    last = TAG.lastIndex;
    const closing = m[0][1] === "/";
    const tag = m[1].toLowerCase();
    if (closing) { if (stack.length > 1) stack.pop(); continue; }
    const e = host.__make ? host.__make(tag) : new El(tag);
    ATTR.lastIndex = 0; let a;
    while ((a = ATTR.exec(m[2]))) {
      const k = a[1], val = a[2] !== undefined ? a[2] : (a[3] !== undefined ? a[3] : (a[4] !== undefined ? a[4] : ""));
      if (k === "class") e.className = val;
      else if (k === "id") { e.id = val; e._attrs.id = val; byIdGlobal(val, e); }
      else if (k === "src") e._src = val;
      else if (k === "checked") e._checked = true;
      else if (k.startsWith("data-")) e.dataset[camel(k.slice(5))] = val;
      else e._attrs[k] = val;
    }
    stack[stack.length - 1].appendChild(e);
    if (!VOID[tag] && !m[3]) stack.push(e);
  }
  const tail = markup.slice(last);
  if (tail) stack[stack.length - 1]._text += tail;
}
export function resetIds() { _byId = {}; }

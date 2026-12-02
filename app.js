// 내 경매 대시보드. 이 파일에는 자료가 없다. 자료는 비공개 저장소에서 본인 열쇠로만 읽는다.
const OWNER = "candj0818", REPO = "auction-watch";
const API = "https://api.github.com";
const BASE = `${API}/repos/${OWNER}/${REPO}`;
// 열쇠 이름은 겹치면 안 되므로 만든 날짜·시각을 붙인다 (예: auction-dashboard-20261202-1405)
const keyName = () => { const t = new Date(Date.now() + 9 * 3600e3).toISOString(); return `auction-dashboard-${t.slice(0, 10).replace(/-/g, "")}-${t.slice(11, 16).replace(":", "")}`; };
const KEY_PAGE = () => "https://github.com/settings/personal-access-tokens/new?" + new URLSearchParams({
  name: keyName(), description: "내 경매 대시보드", target_name: OWNER, expires_in: "365", contents: "read", issues: "write" });
const COURTS = {
  "서울": ["서울중앙", "서울동부", "서울서부", "서울남부", "서울북부"],
  "경기·인천": ["의정부", "고양", "남양주", "인천", "부천", "수원", "성남", "여주", "평택", "안산", "안양"],
};
const ALL = Object.values(COURTS).flat();
const $app = document.getElementById("app"), $toast = document.getElementById("toast");
let token = "", aes = null, board = null, seen = {}, waiting = [], fails = [], lastCourt = "";

// ---------- 작은 도구 ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false && x !== ""));
  return el;
}
let toastTimer;
function toast(text, ms = 5000) {
  $toast.textContent = text; $toast.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $toast.classList.remove("on"), ms);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } }, del(k) { try { localStorage.removeItem(k); } catch { /* 없음 */ } } };

// ---------- 열쇠 잠금 ----------
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function derive(pass, salt) {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function seal(text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(text))) };
}
async function unseal({ iv, ct }) {
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, aes, unb64(ct)));
}
async function saveSeen() { store.set("auction.seen", JSON.stringify(await seal(JSON.stringify(seen)))); }
async function loadSeen() {
  try { seen = JSON.parse(await unseal(JSON.parse(store.get("auction.seen")))); } catch { seen = {}; }
}

// ---------- 깃허브 ----------
class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
async function api(url, { raw = false, method = "GET", body } = {}) {
  let r;
  try {
    r = await fetch(url, { method, cache: "no-store", headers: { Authorization: `Bearer ${token}`, Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, body: body && JSON.stringify(body) });
  } catch { throw new ApiError(0, "인터넷 연결을 확인하세요."); }
  if (!r.ok) {
    const why = { 401: "열쇠가 틀렸거나 기간이 끝났습니다. 새 열쇠를 넣어 주세요.", 403: "열쇠 권한이 모자랍니다. Contents 읽기, Issues 쓰기를 확인하세요.", 404: "자료를 찾지 못했습니다. 열쇠에 auction-watch 저장소가 선택됐는지 확인하세요." }[r.status];
    throw new ApiError(r.status, why || `깃허브 오류 ${r.status}. 잠시 뒤 다시 해 보세요.`);
  }
  return raw ? r.text() : r.json();
}
const fileUrl = (p) => `${BASE}/contents/${p.split("/").map(encodeURIComponent).join("/")}`;
let pc = null; // PC 쪽 마이옥션 자동 가져오기 상태
async function load() {
  board = JSON.parse(await api(fileUrl("data/대시보드.json"), { raw: true }));
  pc = await api(fileUrl("data/마이옥션상태.json"), { raw: true }).then(JSON.parse).catch(() => null);
}
async function reload() {
  try { await load(); render(); } catch (e) { toast(e.message); }
}

/** 명령들을 이슈 하나로 보내고, 처리될 때까지 기다린다. */
async function send(cmds, label) {
  const issue = await api(`${BASE}/issues`, { method: "POST", body: { title: "대시보드 요청", body: cmds.join("\n") } });
  const job = { label }; waiting.push(job); render();
  toast("보냈습니다. 보통 1~3분 걸립니다.");
  (async () => {
    try {
      for (let i = 0; i < 100; i++) {
        await sleep(5000);
        let now;
        try { now = await api(`${BASE}/issues/${issue.number}`); } catch (e) { if (e.status === 0) continue; throw e; }
        if (now.state !== "closed") continue;
        const cs = await api(`${BASE}/issues/${issue.number}/comments`);
        await load();
        const lines = cs.flatMap((c) => c.body.split("\n")).map((l) => l.trim()).filter(Boolean);
        fails.push(...lines.filter((l) => l.includes("못했습니다")).map((text) => ({ text, cmds })));
        toast(lines.filter((l) => !l.includes("못했습니다")).join("\n") || "처리하지 못한 것이 있습니다.", 8000);
        return;
      }
      toast("아직 처리 중입니다. 잠시 뒤 새로고침해 보세요.", 8000);
    } catch (e) { toast(e.message); } finally { waiting = waiting.filter((w) => w !== job); render(); }
  })();
}

// ---------- 사건번호 읽기 ----------
function parseCase(text, court) {
  const m = text.match(/((?:19|20)\d{2})\s*(?:타경|-|\s)\s*(\d{1,7})(?!\d)/);
  if (!m) return { error: "사건번호를 2025타경12345처럼 써 주세요." };
  const head = text.slice(0, m.index).replace(/지방법원|지법|지원|법원|[\s,/]/g, "");
  if (head && !ALL.includes(head)) return { error: `법원 이름 '${head}'은(는) 목록에 없습니다. 서울·경기·인천 법원만 됩니다.` };
  const c = head || court || "";
  return { court: c, no: `${m[1]}타경${Number(m[2])}`, memo: text.slice(m.index + m[0].length).replace(/\s+/g, " ").trim() };
}

// ---------- 날짜·돈 ----------
const WEEK = "일월화수목금토";
const todayUTC = () => { const t = new Date(Date.now() + 9 * 3600e3); return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()); };
const ymd = (s) => /^\d{8}$/.test(s || "") ? new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6))) : null;
const dleft = (s) => { const t = ymd(s); return t ? Math.round((t - todayUTC()) / 864e5) : null; };
const day = (s) => { const t = ymd(s); return t ? `${t.getUTCFullYear()}.${t.getUTCMonth() + 1}.${t.getUTCDate()}(${WEEK[t.getUTCDay()]})` : "-"; };
const hm = (s) => /^\d{4}$/.test(s || "") ? ` ${s.slice(0, 2)}:${s.slice(2)}` : "";
const dtext = (n) => n === null ? "" : n === 0 ? "오늘!" : n > 0 ? `D-${n}` : "지남";
function won(n) {
  n = Math.floor(Number(n) || 0);
  if (!n) return "-";
  if (n < 1e4) return `${n.toLocaleString()}원`;
  const e = Math.floor(n / 1e8), m = Math.floor(n % 1e8 / 1e4);
  return [e && `${e}억`, m && `${m.toLocaleString()}만`].filter(Boolean).join(" ") + "원";
}
const full = (n) => Number(n) ? `${Math.floor(Number(n)).toLocaleString()}원` : "-";
const keyOf = (c) => `${c.법원} ${c.번호}`;

function info(c) {
  const items = Object.entries(c.정보?.물건 || {}).map(([seq, i]) => ({ seq, ...i, n: dleft(i.기일) }));
  const up = items.filter((i) => i.n !== null && i.n >= 0).sort((a, b) => a.n - b.n)[0];
  const ended = c.정보?.종국 || "";
  return { items, ended, main: up || items[0] || null, n: up && !ended ? up.n : null };
}

// ---------- 화면: 첫 설정과 잠금 ----------
function setupView(msg = "") {
  const err = h("p", { className: "err", role: "alert" }, msg);
  const tk = h("input", { type: "password", id: "tk", autocomplete: "off", spellcheck: false, required: true, placeholder: "github_pat_…" });
  const p1 = h("input", { type: "password", id: "p1", autocomplete: "new-password", required: true, minLength: 8 });
  const p2 = h("input", { type: "password", id: "p2", autocomplete: "new-password", required: true, minLength: 8 });
  const go = h("button", { className: "main" }, "시작하기");
  $app.replaceChildren(h("div", { className: "top" }, h("h1", {}, "내 경매")),
    h("form", { className: "panel", onsubmit: async (e) => {
      e.preventDefault(); err.textContent = "";
      const t = tk.value.trim();
      if (!t.startsWith("github_pat_")) { err.textContent = "github_pat_ 로 시작하는 열쇠를 넣어 주세요."; return; }
      if (p1.value.length < 8) { err.textContent = "암호는 8자 이상이어야 합니다."; return; }
      if (p1.value !== p2.value) { err.textContent = "암호 두 개가 다릅니다."; return; }
      go.disabled = true; go.textContent = "확인 중…";
      try {
        token = t; await load();
        const salt = crypto.getRandomValues(new Uint8Array(16));
        aes = await derive(p1.value, salt);
        if (!store.set("auction.key", JSON.stringify({ salt: b64(salt), ...(await seal(t)) }))) throw new Error("이 브라우저에 저장할 수 없습니다. 개인정보 보호 창이 아닌지 확인하세요.");
        seen = {}; markAll(); await saveSeen(); render();
      } catch (x) { token = ""; err.textContent = x.message; go.disabled = false; go.textContent = "시작하기"; }
    } },
      h("p", {}, "처음 한 번만 깃허브 열쇠를 넣으면 됩니다. 열쇠는 이 기기에만, 아래 암호로 잠가서 보관합니다."),
      h("ol", { className: "steps" },
        h("li", {}, h("a", { href: KEY_PAGE(), target: "_blank", rel: "noopener noreferrer" }, "열쇠 만들기 화면 열기"), " (깃허브 로그인 필요)"),
        h("li", {}, "Repository access에서 ", h("b", {}, "Only select repositories → auction-watch"), " 하나만 고르기"),
        h("li", {}, "Permissions가 ", h("b", {}, "Contents: Read-only, Issues: Read and write"), " 인지 보기"),
        h("li", {}, "Generate token을 누르고 나온 열쇠를 복사해 아래에 붙이기")),
      err, h("label", { htmlFor: "tk" }, "깃허브 열쇠"), tk,
      h("label", { htmlFor: "p1" }, "이 화면을 열 때 쓸 암호 (8자 이상)"), p1,
      h("label", { htmlFor: "p2" }, "암호 한 번 더"), p2, go));
}

function lockView() {
  const err = h("p", { className: "err", role: "alert" });
  const pw = h("input", { type: "password", id: "pw", autocomplete: "current-password", required: true });
  const go = h("button", { className: "main" }, "열기");
  $app.replaceChildren(h("div", { className: "top" }, h("h1", {}, "내 경매")),
    h("form", { className: "panel", onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ""; go.disabled = true; go.textContent = "여는 중…";
      try {
        const box = JSON.parse(store.get("auction.key"));
        aes = await derive(pw.value, unb64(box.salt));
        try { token = await unseal(box); } catch { throw new Error("암호가 맞지 않습니다."); }
        await loadSeen(); await loadCalcs(); await load(); render();
      } catch (x) {
        err.textContent = x.message; go.disabled = false; go.textContent = "열기"; pw.select();
      }
    } }, h("input", { type: "text", autocomplete: "username", value: "내 경매", hidden: true, readOnly: true }),
      err, h("label", { htmlFor: "pw" }, "암호"), pw, go),
    h("div", { className: "foot" }, h("button", { className: "small", type: "button", onclick: reset }, "암호를 잊음 · 열쇠 다시 넣기")));
  pw.focus();
}
function reset() {
  if (!confirm("이 기기에 저장한 열쇠를 지우고 처음부터 다시 설정할까요? 사건 자료는 지워지지 않습니다.")) return;
  store.del("auction.key"); store.del("auction.seen"); token = ""; aes = null; board = null; setupView();
}

// ---------- 화면: 대시보드 ----------
function markAll() { seen = Object.fromEntries(board.사건.map((c) => [keyOf(c), (c.기록 || []).length])); }
function news() {
  return board.사건.flatMap((c) => {
    const log = c.기록 || [], from = seen[keyOf(c)] ?? 0;
    return log.slice(from > log.length ? 0 : from).filter((r) => r.내용 !== "알림 등록").map((r) => ({ ...r, c }));
  }).sort((a, b) => b.날짜.localeCompare(a.날짜));
}

let draft = { no: "", memo: "", many: "", manyOpen: false };
function addForm() {
  const err = h("p", { className: "err", role: "alert" });
  const court = h("select", { id: "court", onchange: () => { lastCourt = court.value; } }, h("option", { value: "" }, "자동 찾기"),
    Object.entries(COURTS).map(([g, list]) => h("optgroup", { label: g }, list.map((c) => h("option", { value: c, selected: c === lastCourt }, c)))));
  const no = h("input", { id: "no", autocomplete: "off", placeholder: "2025타경12345", value: draft.no, oninput: () => { draft.no = no.value; } });
  const memo = h("input", { id: "memo", autocomplete: "off", maxLength: 200, placeholder: "예: 현장 가보기, 시세 확인", value: draft.memo, oninput: () => { draft.memo = memo.value; } });
  const many = h("textarea", { id: "many", placeholder: "안산 2025타경12345 메모\n2025타경67890", value: draft.many, oninput: () => { draft.many = many.value; } });
  const submit = async (btn, list) => {
    err.textContent = "";
    const bad = list.find((x) => x.error);
    if (bad) { err.textContent = bad.error; return; }
    const dup = list.find((x) => !x.memo && x.court && board.사건.some((c) => c.법원 === x.court && c.번호 === x.no));
    if (dup) { err.textContent = `${dup.court} ${dup.no}은(는) 이미 있습니다.`; return; }
    btn.disabled = true;
    try {
      await send(list.map((x) => `등록 ${x.court} ${x.no} ${x.memo}`.replace(/\s+/g, " ").trim()), list.length > 1 ? `${list.length}건 등록 중` : `${list[0].court} ${list[0].no} 등록 중`.trim());
      draft = { no: "", memo: "", many: "", manyOpen: false }; adding = false; render();
    } catch (x) { err.textContent = x.message; btn.disabled = false; }
  };
  const one = h("button", { className: "main" }, "등록");
  const bulk = h("button", { className: "main", type: "button", onclick: () => {
    const rows = many.value.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!rows.length) { err.textContent = "한 줄에 하나씩 써 주세요."; return; }
    if (rows.length > 30) { err.textContent = "한 번에 30건까지 됩니다."; return; }
    submit(bulk, rows.map((l) => parseCase(l, court.value)));
  } }, "모두 등록");
  return h("section", { className: "panel" }, err,
    h("form", { onsubmit: (e) => {
      e.preventDefault();
      const c = parseCase(no.value, court.value);
      submit(one, [c.error ? c : { ...c, memo: memo.value.replace(/\s+/g, " ").trim() || c.memo }]);
    } },
      h("div", { className: "row" },
        h("div", {}, h("label", { htmlFor: "court" }, "법원"), court),
        h("div", {}, h("label", { htmlFor: "no" }, "사건번호"), no)),
      h("label", { htmlFor: "memo" }, "메모 (안 써도 됨)"), memo, one,
      h("p", { className: "hint" }, "법원을 고르면 1분 안에 끝납니다. 몰라도 16개 법원에서 찾아 줍니다(약 2분).")),
    h("details", { open: draft.manyOpen, ontoggle: (e) => { draft.manyOpen = e.target.open; } }, h("summary", {}, "여러 건 한 번에 넣기"), many, bulk));
}

// ---------- 화면 이동 (뒤로 가기 단추가 그대로 먹는다) ----------
let view = { type: "list" }, listScroll = 0;
history.replaceState(null, "");
function go(next) {
  if (view.type === "list") listScroll = scrollY;
  view = next; history.pushState(next, ""); render(); scrollTo(0, 0);
}
function back() { history.back(); }
addEventListener("popstate", (e) => {
  if (!board) return;
  view = e.state || { type: "list" }; render();
  scrollTo(0, view.type === "list" ? listScroll : 0);
});
const findCase = (k) => board.사건.find((c) => keyOf(c) === k);

// ---------- 마이옥션 자료 ----------
const myCache = new Map(), photoCache = new Map();
const MIME = { jpg: "image/jpeg", png: "image/png", gif: "image/gif" };
async function photo(name) {
  if (!photoCache.has(name)) {
    photoCache.set(name, (async () => {
      const r = await fetch(fileUrl(`마이옥션/${name}`), { cache: "no-store", headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.raw+json" } });
      if (!r.ok) throw new Error("그림을 불러오지 못했습니다.");
      return URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: MIME[name.split(".").at(-1)] || "image/jpeg" }));
    })());
    photoCache.get(name).catch(() => photoCache.delete(name));
  }
  return photoCache.get(name);
}
const watcher = new IntersectionObserver((list) => {
  for (const e of list) if (e.isIntersecting) {
    watcher.unobserve(e.target);
    const im = e.target;
    photo(im.dataset.name).then((u) => { im.src = u; im.classList.add("on"); }).catch(() => { im.alt = "불러오지 못했습니다"; im.classList.add("fail"); });
  }
}, { rootMargin: "800px" });
function lazyImg(name, alt, cls = "") {
  const im = h("img", { alt, className: cls });
  im.dataset.name = name; watcher.observe(im);
  return im;
}
async function loadMy(c) {
  const ver = keyOf(c) + c.마이옥션.저장일 + (board.확인시각 || "");
  if (!myCache.has(ver)) myCache.set(ver, JSON.parse(await api(fileUrl(`마이옥션/${c.법원}_${c.번호}.json`), { raw: true })));
  return myCache.get(ver);
}
const num = (s) => Number(String(s || "").replace(/[^\d]/g, "")) || 0;
const secOf = (it, t) => it.섹션.find((s) => s.제목.includes(t));
/** '제목 칸 + 값 칸' 표 → [[제목, 값]] */
function kv(sec) {
  const out = [];
  for (const rows of sec?.표 || []) for (const r of rows) for (let i = 0; i < r.length; i += 1) {
    if (!r[i].h) continue;
    const vals = []; let k = i + 1;
    while (k < r.length && !r[k].h) { if (r[k].t) vals.push(r[k].t); k += 1; }
    if (vals.length) out.push([r[i].t.replace(/\n/g, " "), vals.join("\n")]);
  }
  return out;
}
/** 머리줄이 있는 표 → { 줄: [{머리: 값}], 글: [[제목, 글]] }. 합쳐진 칸은 아래 줄에도 채운다. */
function grid(sec) {
  const rows = [], notes = [];
  let heads = null, noteLeft = 0;
  for (const t of sec?.표 || []) {
    if (t[0]?.length > 1 && t[0].every((c) => c.h)) heads = t[0].map((c) => c.t.replace(/\n/g, "/"));
    const carry = [];
    for (const r of t) {
      if (r.length > 1 && r.every((c) => c.h)) continue;
      const wide = heads && r.some((c) => (c.s || 1) >= heads.length - 2 && heads.length > 3);
      if (!heads || wide) {
        const text = r.slice(r.length > 1 ? 1 : 0).map((c) => c.t).filter(Boolean).join("\n");
        if (noteLeft > 0 && r.length === 1) { notes.at(-1)[1] += "\n" + text; noteLeft -= 1; continue; }
        if (text) notes.push([r.length > 1 ? r[0].t.replace(/\n/g, " ") : "", text]);
        noteLeft = (r[0].r || 1) - 1;
        continue;
      }
      const o = { _new: [] }; let k = 0;
      for (let col = 0; col < heads.length; col += 1) {
        if (carry[col]?.left > 0) { carry[col].left -= 1; o[heads[col]] = carry[col].t; continue; }
        const cell = r[k]; k += 1;
        o[heads[col]] = cell?.t || ""; o._new.push(heads[col]);
        if (cell?.r > 1) carry[col] = { left: cell.r - 1, t: cell.t };
      }
      rows.push(o);
    }
  }
  return { 줄: rows, 글: notes };
}
const pick = (o, ...names) => { for (const n of names) for (const k of Object.keys(o)) if (k.includes(n) && o[k]) return o[k]; return ""; };
const tag = (text, cls = "") => h("span", { className: `tag ${cls}` }, text);
const fateTag = (t) => t ? tag(t, /인수/.test(t) ? "bad" : /기준/.test(t) ? "warn" : "ok") : null;
const pairs = (list) => h("dl", {}, list.filter(([, v]) => v).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
const block = (title, ...kids) => { const list = kids.flat(3).filter(Boolean); return list.length ? h("section", { className: "block" }, title && h("h3", {}, title), list) : null; };

// ---------- 물건 화면의 칸들 ----------
/** 긴 검토의견: 번호 제목과 '항목: 내용'을 눈에 띄게 */
function opinion(text) {
  return text.split("\n").filter(Boolean).map((l) => {
    if (/^\d+\.\s/.test(l)) return h("h4", {}, l);
    const m = l.match(/^([^:.]{2,28}):\s*(.*)$/);
    return m ? h("p", {}, h("b", {}, m[1]), m[2] ? h("br") : "", m[2]) : h("p", {}, l);
  });
}
function tenantCards(it) {
  const { 줄, 글 } = grid(secOf(it, "임차인"));
  const cards = 줄.map((o) => {
    const [deposit = "", rent = ""] = pick(o, "보증금").split("\n"), power = /^O/i.test(pick(o, "대항력"));
    return h("li", {}, h("div", { className: "line" }, h("strong", {}, pick(o, "임차인")), power ? tag("대항력 있음", "bad") : tag("대항력 없음", "ok")),
      h("div", { className: "big" }, num(deposit) ? `보증금 ${won(num(deposit))}` : `보증금 ${deposit || "-"}`, rent && h("small", {}, num(rent) ? `월세 ${won(num(rent))}` : rent.replace("(월)", "월세 "))),
      pairs([["점유", pick(o, "점유").replace(/\n/g, " ")], ...pick(o, "전입").split("\n").map((l) => l.split(/:\s*/)).filter((p) => p.length === 2), ["기간·비고", pick(o, "비고")]]));
  });
  return [cards.length ? h("ul", { className: "cards" }, cards) : h("p", { className: "hint" }, "조사된 임차인이 없습니다."), 글.map(([k, t]) => block(k.replace("현황조사서 ", ""), h("p", { className: "long" }, t)))];
}
function registryCards(sec) {
  return h("ul", { className: "cards" }, grid(sec).줄.map((o) => h("li", {},
    h("div", { className: "line" }, h("strong", {}, pick(o, "권리소유", "권리종류", "권리")), fateTag(pick(o, "인수", "소멸"))),
    h("div", {}, h("small", {}, pick(o, "성립일자", "접수", "일자")), " ", pick(o, "권리자")),
    num(pick(o, "금액")) ? h("div", { className: "big" }, won(num(pick(o, "금액")))) : null,
    pick(o, "비고") && h("small", {}, pick(o, "비고").replace(/\n/g, " · ")))));
}
function dividendCards(sec) {
  return h("ul", { className: "cards" }, grid(sec).줄.map((o) => h("li", { className: /합계/.test(pick(o, "권리")) ? "sum" : "" },
    h("div", { className: "line" }, h("strong", {}, o["권리"], o["권리자"] ? ` · ${o["권리자"]}` : ""), fateTag(pick(o, "소멸여부"))),
    pairs([["받을 돈", num(pick(o, "채권액")) ? won(num(pick(o, "채권액"))) : ""], ["배당", num(pick(o, "배당금")) ? won(num(pick(o, "배당금"))) : pick(o, "배당금")], ["못 받는 돈", num(pick(o, "미수금")) ? won(num(pick(o, "미수금"))) : ""]]))));
}
function appraisalCards(sec) {
  const { 줄, 글 } = grid(sec), groups = [];
  for (const o of 줄) {
    if (!groups.length || o._new.includes("목록")) groups.push({ name: o["목록"], addr: pick(o, "주소"), price: pick(o, "감정가"), memo: pick(o, "비고"), rows: [] });
    groups.at(-1).rows.push([pick(o, "구조").replace(/\n/g, " ").replace(/,?\.{3}$/, ""), pick(o, "면적").replace(/\n/g, " ")]);
  }
  return [h("ul", { className: "cards" }, groups.map((g) => h("li", {},
    h("div", { className: "line" }, h("strong", {}, g.name.replace(/\n/g, " ")), h("span", {}, won(num(g.price.split("\n")[0])))),
    h("table", {}, h("tbody", {}, g.rows.map(([a, b]) => h("tr", {}, h("td", {}, a), h("td", { className: "r" }, b))))),
    g.memo && h("small", {}, g.memo.replace(/\n/g, " · "))))), 글.map(([k, t]) => block(k, h("p", { className: "long" }, t)))];
}
function simpleTable(heads, rows) {
  return h("div", { className: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, heads.map((x) => h("th", {}, x)))), h("tbody", {}, rows.map((r) => h("tr", {}, r.map((v, i) => h("td", { className: i ? "r" : "" }, v)))))));
}
function generic(sec) {
  const g = grid(sec), p = kv(sec);
  return block(sec.제목, sec.글 && h("p", { className: "long" }, sec.글), p.length ? pairs(p) : null,
    !p.length && g.줄.map((o) => h("div", { className: "box" }, pairs(Object.entries(o).filter(([k]) => k !== "_new")))), !p.length && g.글.map(([k, t]) => h("p", { className: "long" }, k && h("b", {}, k + " "), t)));
}

/** 사건 자료(법원·마이옥션)에서 위험 신호를 찾는다. [등급, 제목, 설명] 등급: bad 위험 / warn 주의 / info 참고 */
const WORDS = [
  ["bad", /유치권/, "유치권 신고가 있습니다", "공사대금 등을 받을 때까지 점유할 수 있어 낙찰자가 떠안을 수 있습니다."],
  ["bad", /법정지상권/, "법정지상권 문제가 있습니다", "땅과 건물 주인이 달라질 수 있습니다. 지료를 내거나 철거·소송 위험이 있습니다."],
  ["bad", /지분\s*(매각|경매)|공유지분/, "지분만 파는 사건입니다", "물건 전체를 쓸 수 없고 다른 공유자와 협의가 필요합니다."],
  ["bad", /대지권\s*미등기|대지권\s*없음/, "대지권 문제가 있습니다", "땅에 대한 권리를 따로 확인해야 합니다."],
  ["bad", /토지\s*별도\s*등기/, "토지 별도등기가 있습니다", "토지에 남는 권리를 떠안을 수 있습니다."],
  ["bad", /선순위\s*(전세권|가처분|가등기|임차인)/, "말소되지 않는 선순위 권리가 있습니다", "낙찰 뒤에도 남아 떠안을 수 있습니다."],
  ["bad", /예고등기|가처분/, "가처분·예고등기가 보입니다", "소유권 다툼 등으로 낙찰이 뒤집힐 수 있습니다."],
  ["bad", /분묘/, "분묘(무덤)가 있습니다", "분묘기지권 때문에 땅 사용이 제한될 수 있습니다."],
  ["warn", /농지취득자격|농취증/, "농지취득자격증명이 필요합니다", "못 내면 보증금을 잃을 수 있습니다."],
  ["warn", /맹지|도로\s*없음/, "길이 없는 땅일 수 있습니다", "건축·사용이 어렵습니다."],
  ["warn", /권원\s*미상|소유자\s*미상/, "권리가 불분명한 설비·물건이 있습니다", "누구 것인지 다툼이 생길 수 있습니다."],
  ["warn", /제시\s*외/, "등기 안 된 건물(제시외)이 있습니다", "매각에 포함되는지, 철거 대상인지 확인하세요."],
  ["info", /일괄\s*매각/, "여러 부동산을 한꺼번에 팝니다", "일부만 살 수 없습니다."],
];
function risks(c, it) {
  const out = [], s = it?.요약 || {}, push = (lv, t, d) => { if (!out.some((x) => x[1] === t)) out.push([lv, t, d]); };
  if (c.정보?.정지) push("bad", c.정보.정지, "경매 절차가 멈춰 있습니다. 입찰 전에 진행 여부를 꼭 확인하세요.");
  if (c.정보?.종국) push("info", `사건 종료: ${c.정보.종국}`, "");
  // 임차인: 대항력 + 배당요구 여부로 떠안을 돈을 가늠한다
  const ten = it ? grid(secOf(it, "임차인")).줄 : [];
  let take = 0, unknown = 0;
  for (const o of ten) {
    if (!/^O/i.test(pick(o, "대항력"))) continue;
    const dep = pick(o, "보증금").split("\n")[0], asked = /배당요구:\s*(있음|\d)/.test(pick(o, "전입")), name = pick(o, "임차인");
    if (/미상/.test(dep) || !num(dep)) { unknown += 1; continue; }
    if (!asked) { take += num(dep); push("bad", `${name}: 대항력 있고 배당요구 없음`, `보증금 ${won(num(dep))}을 낙찰자가 그대로 떠안습니다. 대신 그 임대차(월세)도 이어받습니다.`); }
    else push("warn", `${name}: 대항력 있고 배당요구함`, "배당으로 다 못 받은 보증금은 낙찰자가 떠안습니다. 예상배당표를 보세요.");
  }
  if (unknown) push("bad", `보증금을 모르는 대항력 임차인 ${unknown}명`, "떠안을 돈이 얼마인지 모릅니다. 현장에서 계약 내용을 꼭 확인하세요.");
  if (s.예상인수 && s.예상인수 > take) push("bad", `예상배당표상 떠안을 돈 ${won(s.예상인수)}`, "마이옥션 예상배당표 기준입니다.");
  for (const t of s.특수 || []) push("bad", `${t} 표시 물건`, "마이옥션이 특수물건으로 표시했습니다.");
  // 글 전체에서 낱말 찾기
  const text = [c.정보 && Object.values(c.정보.물건 || {}).map((i) => i.비고).join("\n"), c.정보?.사건명,
    ...(it ? it.섹션.flatMap((z) => [z.글, ...(z.표 || []).flat(2).map((x) => x.t)]) : []),
    ...(it?.서류 || []).flatMap((d) => [...(d.글자 || []), ...(d.섹션 || []).flatMap((z) => [z.글, ...(z.표 || []).flat(2).map((x) => x.t)])])].filter(Boolean).join("\n");
  const plain = text.replace(/[^\n]*(권리\s*또는\s*가처분으로|가등기담보권|대항요건을\s*먼저\s*갖춘|소멸되지\s*아니하는\s*것|미등기건물\s*등이\s*있을)[^\n]*/g, ""); // 매각물건명세서 양식 문구
  // 위반건축물: 해제 기록이 있으면 '이력'으로 낮춘다 (건축물대장 변동사항)
  const viol = (plain.match(/위반\s*건축|위반건/g) || []).length, freed = /위반\s*건축\s*물?\s*해\s*제|위반건축물해제/.test(plain.replace(/\s+/g, ""));
  if (viol && freed) push("info", "위반건축물 이력 있음(해제 기록 있음)", "건축물대장 변동사항에서 등재와 해제를 함께 확인하세요. 해제 뒤 다시 등재됐는지는 최신 대장으로 확인하세요.");
  else if (viol) push("warn", "위반건축물 기록이 있습니다", "지금도 위반인지, 해제됐는지 건축물대장 변동사항을 확인하세요(분석 탭에 판단이 있으면 그쪽이 더 정확합니다). 위반 중이면 이행강제금·대출 제한·영업 문제가 생길 수 있습니다.");
  for (const [lv, re, t, d] of WORDS) if (re.test(plain)) push(lv, t, d);
  if (/공유물\s*분할/.test(c.정보?.사건명 || "")) push("info", "공유물분할을 위한 경매입니다", "근저당 없이 개시결정이 기준이 되는 경우가 많아, 오래된 임차인의 대항력이 넓게 인정될 수 있습니다.");
  const fails = (c.정보?.기일결과 || []).filter((r) => r.결과 === "유찰").length;
  if (fails) push("info", `${fails}회 유찰`, "유찰될 때마다 최저가가 20~30% 내려갑니다(법원마다 다름).");
  const evict = it ? num(kv(secOf(it, "명도비용"))[0]?.[1]) : 0;
  if (evict) push("info", `예상 명도비용 ${won(evict)}`, "점유자를 내보내는 데 드는 비용입니다(마이옥션 추정).");
  const order = { bad: 0, warn: 1, info: 2 };
  return out.sort((a, b) => order[a[0]] - order[b[0]]);
}
const CHECKS = ["입찰 1주 전 공개되는 최신 매각물건명세서", "건축물대장의 위반건축물 표시", "현장 방문: 실제 점유자·영업 상태", "대출 가능 금액(근린·상가는 낮게 나올 수 있음)", "입찰 당일 아침 사건 진행 여부(변경·취하)"];
function riskBlock(c, it) {
  const list = risks(c, it);
  return block("조심할 점 (자동 정리)", list.length ? h("ul", { className: "risks" }, list.map(([lv, t, d]) => h("li", { className: lv }, h("b", {}, t), d && h("p", {}, d))))
    : h("p", { className: "hint" }, "자료에서 찾은 위험 신호는 없습니다."),
    h("h4", {}, "입찰 전에 직접 확인할 것"), h("ul", { className: "checks" }, CHECKS.map((t) => h("li", {}, t))),
    h("p", { className: "hint" }, "자료의 낱말과 표를 보고 자동으로 찾은 것입니다. 빠지거나 틀릴 수 있습니다. 서류를 직접 읽은 판단은 ‘분석’ 탭을 보세요."));
}
function alerts(c, it) {
  const list = risks(c, it).filter(([lv]) => lv !== "info").slice(0, 4);
  return list.length ? h("ul", { className: "alerts" }, list.map(([lv, t]) => h("li", { className: lv }, t))) : null;
}

/** Claude 분석 보고서(마크다운: ##, -, **)를 안전하게 그린다. (근거 서류 몇 쪽)은 누르면 그 쪽으로 간다. */
const anCache = new Map();
const DOC_NAMES = { "매각물건명세서": "매각물건명세서", "건축물대장": "건축물대장", "감정평가서": "감정평가서", "등기부(건물)": "등기부(건물)", "등기부(토지)": "등기부(토지)", "건물 등기부": "등기부(건물)", "토지 등기부": "등기부(토지)", "등기부": "등기부(건물)" };
function inline(text, k, n) {
  const out = [];
  const re = /\*\*(.+?)\*\*|\(([^()]*?(매각물건명세서|건축물대장|감정평가서|등기부\(건물\)|등기부\(토지\)|건물 등기부|토지 등기부|등기부)\s*(\d+)쪽[^()]*)\)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(h("b", {}, m[1]));
    else {
      const name = DOC_NAMES[m[3]], page = Number(m[4]) - 1;
      out.push(h("button", { type: "button", className: "cite", onclick: () => go({ type: "doc", key: k, n, name, page }) }, m[2]));
    }
    last = re.lastIndex;
  }
  out.push(text.slice(last));
  return out;
}
function markdown(md, k, n) {
  const blocks = [];
  let cur = null, list = null;
  for (const raw of md.split("\n")) {
    const line = raw.trimEnd();
    if (/^##\s/.test(line)) { cur = h("section", { className: "block" }, h("h3", {}, line.replace(/^##\s+/, ""))); blocks.push(cur); list = null; continue; }
    if (!cur) { cur = h("section", { className: "block" }); blocks.push(cur); }
    if (/^\s*[-*]\s+/.test(line)) {
      if (!list) { list = h("ul", { className: "md" }); cur.append(list); }
      list.append(h("li", { className: /^\s{2,}/.test(line) ? "sub" : "" }, inline(line.replace(/^\s*[-*]\s+/, "").replace(/^\[ \]\s*/, "☐ "), k, n)));
    } else if (line.trim()) { list = null; cur.append(h("p", {}, inline(line.replace(/^>\s*/, ""), k, n))); } else list = null;
  }
  return blocks;
}
function analysisTab(c) {
  const k = keyOf(c), my = c.마이옥션, ver = k + (my?.분석 || "");
  if (!my?.분석) return [block("Claude 분석", h("p", { className: "hint" }, my ? "분석을 준비하고 있습니다. PC가 켜져 있으면 곧 나타납니다." : "마이옥션 서류를 받으면 PC에서 Claude가 서류를 읽고 분석을 씁니다."))];
  if (anCache.has(ver)) return markdown(anCache.get(ver), k, view.n || 0);
  api(fileUrl(`마이옥션/${c.법원}_${c.번호}_분석.md`), { raw: true }).then((t) => { anCache.set(ver, t); if (view.type === "case" && view.key === k) render(); }).catch((e) => toast(e.message));
  return [h("p", { className: "hint pad" }, "분석을 불러오는 중…")];
}

/** 시세 탭: 감정평가서 속 시세 근거 쪽, 감정가 단가, 인근 낙찰, 실거래가 조회 링크 */
const MARKET_KEYS = [[/거래\s*사례/, "인근 거래사례(실제 매매)"], [/평가\s*(사례|전례|선례)/, "인근 평가사례"], [/지가\s*수준|시세는|시세수준/, "인근 시세 의견"], [/비교\s*표준지|표준지\s*공시지가/, "표준지 공시지가"], [/임대\s*사례|임대료/, "임대 사례"]];
function marketTab(c, it, x) {
  const k = keyOf(c), i = x.main || {}, n = view.n || 0, addr = i.주소?.[0] || "";
  const ap = it ? grid(secOf(it, "감정평가현황")).줄 : [];
  const land = ap.filter((o) => /토지/.test(o["목록"] || "")), bld = ap.filter((o) => /건물/.test(o["목록"] || "") && o._new.includes("목록"));
  const rows = [];
  for (const o of land) {
    const [total, per] = pick(o, "감정가").split("\n"), m2 = num(per), area = (pick(o, "면적").match(/([\d.,]+)\s*㎡/) || [])[1];
    rows.push(["땅값(감정)", `${won(num(total))}${area ? ` · ${area}㎡` : ""}`], ["땅 단가", m2 ? `㎡당 ${won(m2)} · 평당 ${won(m2 * 3.3058)}` : "-"]);
  }
  for (const o of bld) rows.push([`${(o["목록"] || "건물").split("\n")[0]} (감정)`, won(num(pick(o, "감정가").split("\n")[0]))]);
  const ap2 = (it?.서류 || []).find((d) => d.키 === "judgement");
  const pages = [];
  (ap2?.글자 || []).forEach((t, j) => { const hit = MARKET_KEYS.filter(([re]) => re.test(t)).map(([, name]) => name); if (hit.length) pages.push([j, hit]); });
  const stat = it ? grid(secOf(it, "낙찰통계")).줄.map((o) => [pick(o, "기간"), pick(o, "물건수"), num(pick(o, "평균감정가")), num(pick(o, "평균낙찰가"))]).filter(([, , a, b]) => a && b) : [];
  const q = encodeURIComponent(addr), a = (t, href, cls = "") => h("a", { className: `btn ${cls}`, href, target: "_blank", rel: "noopener noreferrer" }, t);
  return [
    block("감정가로 본 단가", rows.length ? pairs(rows) : h("p", { className: "hint" }, "감정평가 표가 없습니다."),
      h("p", { className: "hint" }, "감정가는 평가 시점 기준입니다. 실제 거래가와 다를 수 있습니다.")),
    ap2 ? block("감정평가서 속 시세 근거", pages.length ? h("ul", { className: "cards" }, pages.map(([j, hit]) => h("li", {},
      h("button", { type: "button", className: "jump", onclick: () => go({ type: "doc", key: k, n, name: "감정평가서", page: j }) }, h("b", {}, `${j + 1}쪽`), h("span", {}, hit.join(" · "))))))
      : h("p", { className: "hint" }, "글자를 읽은 쪽이 없어 찾지 못했습니다. 감정평가서를 직접 넘겨 보세요."),
      h("p", { className: "hint" }, "감정평가사가 조사한 주변 실거래·평가 사례와 공시지가가 있는 쪽입니다. 눌러서 바로 보세요.")) : null,
    stat.length ? block("인근 낙찰가율 (마이옥션, 종류 섞임)", simpleTable(["기간", "건수", "낙찰가율"], stat.map(([p, cnt, av, bv]) => [p, cnt, `${Math.round(bv * 100 / av)}%`]))) : null,
    block("직접 더 찾아보기",
      h("div", { className: "links" },
        a("국토부 실거래가", "https://rt.molit.go.kr/"),
        a("밸류맵(건물 거래)", "https://www.valueupmap.com/"),
        a("디스코(건물 거래)", "https://www.disco.re/"),
        addr && a("네이버 부동산 근처 매물", `https://map.naver.com/p/search/${q}`, "naver")),
      h("p", { className: "hint" }, "실거래가 공개시스템에서 ‘상업업무용’을 고르고 이 동네를 찾으면 실제 매매 신고가를 볼 수 있습니다.")),
  ];
}

/** 입찰가 계산: 넣은 가정으로 "최대 얼마까지"를 계산한다. 추천값이 아니다. */
let calcs = {};
async function saveCalcs() { store.set("auction.calc", JSON.stringify(await seal(JSON.stringify(calcs)))); }
async function loadCalcs() { try { calcs = JSON.parse(await unseal(JSON.parse(store.get("auction.calc")))); } catch { calcs = {}; } }
function calcTab(c, it, x) {
  const k = keyOf(c), i = x.main || {}, s = it?.요약 || {};
  const ten = it ? grid(secOf(it, "임차인")).줄 : [];
  const take = Math.max(s.예상인수 || 0, ten.filter((o) => /^O/i.test(pick(o, "대항력")) && !/배당요구:\s*(있음|\d)/.test(pick(o, "전입"))).reduce((a, o) => a + num(pick(o, "보증금").split("\n")[0]), 0));
  const evict = it ? num(kv(secOf(it, "명도비용"))[0]?.[1]) : 0;
  const home = /아파트|주택|다세대|빌라|연립|다가구/.test(s.종류 || "");
  const stat = it ? grid(secOf(it, "낙찰통계")).줄.map((o) => [pick(o, "기간"), num(pick(o, "평균감정가")), num(pick(o, "평균낙찰가"))]).filter(([, a, b]) => a && b) : [];
  const v = { 시세: 0, 인수: take, 미상: 0, 명도: evict, 세율: home ? 1.1 : 4.6, 기타: 0, 이익: 0, ...(calcs[k] || {}) };
  const out = h("div", { className: "result" });
  const field = (key, label, unit, hint) => {
    const input = h("input", { inputMode: "decimal", value: unit === "원" ? (v[key] ? Math.round(v[key] / 1e4).toLocaleString() : "0") : String(v[key]), "aria-label": label,
      oninput: () => { const n = Number(input.value.replace(/[^\d.]/g, "")) || 0; v[key] = unit === "원" ? n * 1e4 : n; calcs[k] = { ...v }; draw(); clearTimeout(calcTab.t); calcTab.t = setTimeout(saveCalcs, 600); } });
    return h("label", { className: "field" }, h("span", {}, label), h("div", { className: "inp" }, input, h("em", {}, unit === "원" ? "만원" : unit)), hint && h("small", {}, hint));
  };
  const draw = () => {
    if (!v.시세) {
      out.replaceChildren(h("p", { className: "hint" }, "위에 예상 시세를 넣으면 계산합니다. 시세는 ‘시세’ 탭의 감정평가서 사례와 실거래가를 보고 직접 정하세요."),
        i.감정가 ? h("button", { type: "button", className: "small", onclick: () => { v.시세 = i.감정가; calcs[k] = { ...v }; saveCalcs(); render(); } }, `감정가(${won(i.감정가)})로 일단 넣어 보기`) : null);
      return;
    }
    const costs = v.인수 + v.미상 + v.명도 + v.기타 + v.시세 * v.이익 / 100;
    const max = Math.max(0, Math.floor((v.시세 - costs) / (1 + v.세율 / 100) / 1e4) * 1e4);
    const low = i.최저가 || 0, ok = max >= low && low > 0;
    out.replaceChildren(
      h("div", { className: "big" }, h("small", {}, "이 가정으로 쓸 수 있는 최대 입찰가"), h("strong", {}, won(max))),
      pairs([["최저가와 비교", low ? (ok ? `최저가보다 ${won(max - low)} 높음 → 입찰 가능` : `최저가보다 ${won(low - max)} 낮음 → 이 가정으로는 손해`) : "-"],
        ["감정가 대비", i.감정가 ? `${Math.round(max * 100 / i.감정가)}%` : "-"],
        ["유찰되면 다음 최저가", low ? `약 ${won(low * 0.7)} (30% 내림 기준, 법원마다 20~30%)` : "-"],
        ["입찰보증금(현금)", low ? `${won(low * Number(i.보증금률 || 10) / 100)}` : "-"],
        ["들어갈 돈 합계", `${won(max + max * v.세율 / 100 + v.인수 + v.미상 + v.명도 + v.기타)} (입찰가+세금+떠안을 돈+비용)`]]),
      stat.length ? h("p", { className: "hint" }, "참고, 인근 낙찰가율(마이옥션, 종류 섞임): " + stat.map(([p, a, b]) => `${p} ${Math.round(b * 100 / a)}%`).join(" · ")) : null);
  };
  draw();
  return [block("가정 넣기",
    field("시세", "예상 시세(팔 수 있는 값)", "원", "‘시세’ 탭 자료를 보고 직접 넣으세요."),
    field("인수", "떠안을 보증금", "원", take ? "대항력 있고 배당요구 없는 임차인 보증금·예상배당표 기준" : ""),
    field("미상", "보증금 모르는 임차인 대비 여유", "원", "모르는 보증금이 있으면 넉넉히 넣으세요."),
    field("명도", "명도·이사비", "원", evict ? "마이옥션 예상 명도비용. 임차인을 계속 두면 0" : ""),
    field("세율", "취득세 등 비율", "%", home ? "주택은 집 수·금액에 따라 1~12%" : "상가·토지·건물 4.6%"),
    field("기타", "수리·법무·위반 시정 등", "원", ""),
    field("이익", "원하는 이익(시세 대비)", "%", "0이면 본전 가격")),
    block("결과", out, h("p", { className: "hint" }, "넣은 가정으로 계산한 값일 뿐 추천 입찰가가 아닙니다. 시세·대출·세금은 전문가와 확인하세요."))];
}

function tabsFor(c, it, x) {
  const s = c.정보, k = keyOf(c), T = [];
  const used = new Set(["변호사", "권리분석", "진행일정", "매각일정", "감정평가현황", "건축물현황", "임차인", "등기부", "배당", "주의사항", "지역분석", "낙찰사례", "낙찰통계", "명도비용", "사건기본정보"]);
  const S = (t) => it && secOf(it, t), basic = it ? kv(S("사건기본정보")).filter(([a]) => !/감정가|최저가|입찰보증금|소재지/.test(a)) : [];
  if (c.마이옥션) T.push(["분석", () => analysisTab(c)]);
  T.push(["기본", () => [
    riskBlock(c, it),
    block("물건 정보", basic.length ? pairs(basic) : null, x.main?.주소.length > 1 ? pairs([["주소", x.main.주소.join("\n")]]) : null),
    block("법원 비고", x.main?.비고 && h("p", { className: "long" }, x.main.비고), S("주의사항") && pairs(kv(S("주의사항")).filter(([a]) => a !== "주의사항"))),
    s && block("법원", pairs([["법원", `${s.법원명} ${s.담당}`], ["전화", s.전화], ["사건명", s.사건명], ["개시결정", day(s.개시결정)], ["배당요구종기", day(s.배당요구종기)], ["청구금액", Number(s.청구금액) ? full(s.청구금액) : ""]])),
    it && it.섹션.filter((z) => ![...used].some((u) => z.제목.includes(u))).map(generic)]]);
  if (x.main) T.push(["입찰가", () => calcTab(c, it, x)]);
  if (x.main) T.push(["시세", () => marketTab(c, it, x)]);
  if (it && (S("변호사") || S("권리분석") || S("배당"))) T.push(["권리분석", () => [
    S("변호사") && block("변호사 검토의견", h("div", { className: "opinion" }, opinion(S("변호사").글))),
    S("권리분석") && block(S("권리분석").제목, S("권리분석").글 && h("p", { className: "long" }, S("권리분석").글), kv(S("권리분석")).map(([a, b]) => [h("h4", {}, a), h("p", { className: "long" }, b.replace(/\n/g, " "))])),
    S("배당") && block("예상배당표", dividendCards(S("배당")))]]);
  if (it && S("임차인")) T.push(["임차인", () => [S("임차인").참고 && h("p", { className: "hint" }, S("임차인").참고.replace(/^\[|\]$/g, "")), tenantCards(it)]]);
  const regs = it ? it.섹션.filter((z) => z.제목.includes("등기부")) : [];
  if (regs.length) T.push(["등기", () => regs.map((z) => block(z.제목, z.참고 && h("p", { className: "hint" }, z.참고.replace(/^\[|\]$/g, "")), registryCards(z)))]);
  if (it && (S("감정평가현황") || S("건축물현황"))) T.push(["감정·건물", () => [S("감정평가현황") && block("감정평가", appraisalCards(S("감정평가현황"))), S("건축물현황") && block("건축물 현황", pairs(kv(S("건축물현황"))))]]);
  T.push(["일정", () => {
    const sale = it ? grid(S("매각일정")).줄 : [], steps = it ? grid(S("진행일정")).줄 : [];
    return [sale.length ? block("매각일정", simpleTable(["기일", "최저가", "비율", "결과"], sale.map((o) => [pick(o, "매각기일"), won(num(pick(o, "최저가"))), pick(o, "비율"), pick(o, "상태")]))) : null,
      s?.기일결과.length ? block("법원 기일 결과", simpleTable(["기일", "결과"], s.기일결과.map((r) => [day(r.날짜), r.결과]))) : null,
      steps.length ? block("진행일정", simpleTable(["진행", "날짜"], steps.map((o) => [o["진행"] || pick(o, "진행"), o["날짜"] || pick(o, "날짜")]))) : null];
  }]);
  if (it && (S("지역분석") || S("낙찰사례"))) T.push(["주변", () => [
    S("지역분석") && block("지역", pairs(kv(S("지역분석")))),
    S("낙찰사례") && block("인근 낙찰사례", h("ul", { className: "cards" }, grid(S("낙찰사례")).줄.map((o) => { const [d1, no] = pick(o, "입찰일").split("\n"), [a, b] = pick(o, "감정가").split("\n"), [p, q] = pick(o, "매각").split("\n"); return h("li", {}, h("div", { className: "line" }, h("strong", {}, pick(o, "물건")), null), h("div", { className: "big" }, won(num(p)), h("small", {}, q || "")), h("small", {}, `${d1 || ""} ${no || ""} · 감정가 ${won(num(a))} · 최저가 ${won(num(b))}`)); }))),
    S("낙찰통계") && block("인근 낙찰통계", simpleTable(["기간", "건수", "평균 감정가", "평균 낙찰가", "유찰"], grid(S("낙찰통계")).줄.map((o) => [pick(o, "기간"), pick(o, "물건수"), won(num(pick(o, "평균감정가"))), won(num(pick(o, "평균낙찰가"))), pick(o, "유찰")]))),
    S("명도비용") && block("예상 명도비용", pairs(kv(S("명도비용"))))]]);
  T.push(["기록", () => [block("변동 기록", h("ul", { className: "log" }, [...(c.기록 || [])].reverse().map((r) => h("li", {}, h("time", {}, r.날짜), r.내용)))), manage(c, k)]]);
  return T;
}
function manage(c, k) {
  const act = (btn, cmd, label) => async () => { btn.disabled = true; try { await send([cmd], label); } catch (e) { toast(e.message); btn.disabled = false; } };
  const edit = h("button", { className: "small", type: "button", onclick: () => {
    const v = prompt("메모", c.메모 || "");
    if (v === null || v.trim() === (c.메모 || "")) return;
    act(edit, `메모 ${k} ${v.replace(/\s+/g, " ").trim().slice(0, 200)}`.trim(), `${k} 메모 고치는 중`)();
  } }, c.메모 ? "메모 고치기" : "메모 쓰기");
  const del = h("button", { className: "small danger", type: "button", onclick: () => {
    if (confirm(`${k}을(를) 목록에서 지울까요? 변동 기록과 저장한 서류도 함께 지워집니다.`)) act(del, `삭제 ${k}`, `${k} 삭제 중`)();
  } }, "이 사건 삭제");
  return h("div", { className: "acts" }, edit, del);
}

const DOC_ORDER = ["등기부(건물)", "등기부(토지)", "건축물대장", "감정평가서", "물건사진", "매각물건명세서", "현황조사서"];
function docGrid(k, n, it) {
  return h("div", { className: "docs" }, DOC_ORDER.map((name) => {
    const doc = name === "물건사진" ? (it.사진.length ? { 쪽: it.사진, 단위: "장" } : null) : (it.서류 || []).find((d) => d.이름 === name);
    const count = doc?.쪽 ? `${doc.쪽.length}${doc.단위 || "쪽"}` : doc ? "보기" : "없음";
    return h("button", { type: "button", className: "doc", disabled: !doc, onclick: () => go({ type: "doc", key: k, n, name }) }, h("b", {}, name.replace("(", " ").replace(")", "")), h("small", {}, count));
  }));
}
function mapLinks(addr, site) {
  const q = encodeURIComponent(addr), a = (t, href, cls) => h("a", { className: `btn ${cls}`, href, target: "_blank", rel: "noopener noreferrer" }, t);
  return h("div", { className: "maps" }, addr && a("네이버지도", `https://map.naver.com/p/search/${q}`, "naver"), addr && a("카카오맵", `https://map.kakao.com/link/search/${q}`, "kakao"), a("마이옥션", site, ""));
}
const header = (title, right) => h("header", { className: "bar" }, h("button", { className: "back", type: "button", onclick: back, "aria-label": "뒤로" }, "‹"), h("strong", {}, title), right || h("span"));

function heroPhotos(k, n, it) {
  const count = h("span", { className: "count" }, `1 / ${it.사진.length}`);
  const strip = h("div", { className: "strip", onscroll: () => { count.textContent = `${Math.round(strip.scrollLeft / strip.clientWidth) + 1} / ${it.사진.length}`; } },
    it.사진.map((name) => h("button", { type: "button", className: "shot", "aria-label": "사진 크게 보기", onclick: () => go({ type: "doc", key: k, n, name: "물건사진" }) }, lazyImg(name, "물건 사진"))));
  return h("div", { className: "hero" }, strip, count);
}

function caseView() {
  const c = findCase(view.key);
  if (!c) { view = { type: "list" }; return listView(); }
  const k = view.key, x = info(c), i = x.main, n = view.n || 0;
  const my = c.마이옥션 && myCache.get(k + c.마이옥션.저장일 + (board.확인시각 || ""));
  if (c.마이옥션 && !my) loadMy(c).then(() => { if (view.type === "case" && view.key === k) render(); }).catch((e) => toast(e.message));
  const it = my?.물건[n] || null, pct = i && i.감정가 && i.최저가 ? Math.round(i.최저가 * 100 / i.감정가) : 0;
  const fails = c.정보 ? (it ? grid(secOf(it, "매각일정")).줄.filter((o) => /유찰/.test(pick(o, "상태"))).length : 0) : 0;
  const addr = i?.주소[0] || "", T = tabsFor(c, it, x), cur = Math.max(0, T.findIndex(([t]) => t === (view.tab || (c.마이옥션?.분석 ? "분석" : "기본"))));
  const body = h("div", { className: "tabbody" }, T[cur][1]());
  const tabs = h("nav", { className: "tabs" }, T.map(([t], j) => h("button", { type: "button", className: j === cur ? "on" : "", "aria-current": j === cur ? "true" : undefined, onclick: () => {
    view = { ...view, tab: t }; history.replaceState(view, ""); const top = tabs.getBoundingClientRect().top; render();
    const now = document.querySelector(".tabs"); if (now && top < 60) scrollTo(0, now.offsetTop - 52);
  } }, t)));
  return [header(k, x.ended ? tag("종료", "") : x.n !== null ? tag(dtext(x.n), x.n <= 7 ? "bad" : "blue") : h("span")),
    my?.물건.length > 1 && h("div", { className: "pickitem" }, my.물건.map((m, j) => h("button", { type: "button", className: "small" + (j === n ? " on" : ""), onclick: () => { view = { ...view, n: j }; history.replaceState(view, ""); render(); } }, `물건 ${j + 1}`))),
    it?.사진.length ? heroPhotos(k, n, it) : null,
    h("div", { className: "summary" },
      h("div", { className: "line" }, it?.요약.종류 ? tag(it.요약.종류, "blue") : null, i ? tag(i.상태.replace("(진행)", ""), "") : null, x.ended ? tag(x.ended, "bad") : null),
      h("h1", {}, addr || k), c.메모 && h("p", { className: "memo" }, c.메모),
      it && (it.요약.건물평 || it.요약.토지평) ? h("p", { className: "area" }, [it.요약.건물평 && `건물 ${it.요약.건물평}평`, it.요약.토지평 && `토지 ${it.요약.토지평}평`].filter(Boolean).join(" · ")) : null,
      i ? h("div", { className: "prices" },
        h("div", {}, h("span", {}, "감정가"), h("s", {}, won(i.감정가))),
        h("div", { className: "now" }, h("span", {}, "최저가"), h("strong", {}, won(i.최저가)), pct ? tag(`${pct}%`, "bad") : null),
        pct ? h("progress", { className: "pct", max: 100, value: Math.min(100, pct), "aria-label": `감정가의 ${pct}%` }) : null,
        h("div", { className: "cells" },
          h("div", {}, h("small", {}, "입찰일"), h("b", {}, i.기일 ? day(i.기일).replace(/^\d{4}\./, "") + hm(i.시각) : "미정")),
          h("div", {}, h("small", {}, `보증금 ${i.보증금률}%`), h("b", {}, i.최저가 ? won(i.최저가 * Number(i.보증금률) / 100) : "-")),
          h("div", {}, h("small", {}, "유찰"), h("b", {}, it ? `${fails}회` : i.상태 === "유찰" ? "있음" : "-")))) : null,
      c.오류 && h("p", { className: "err" }, c.오류)),
    alerts(c, it),
    it ? docGrid(k, n, it) : h("p", { className: "hint pad" }, c.마이옥션 ? "마이옥션 정보를 불러오는 중…" : "서류와 권리분석은 PC에서 ‘마이옥션 저장’을 실행하면 나타납니다."),
    mapLinks(addr, it?.주소 || c.마이옥션?.물건[0]?.주소 || "http://www.my-auction.co.kr/"),
    tabs, body,
    my && h("p", { className: "hint pad" }, `마이옥션 정보는 ${my.저장일} 기준입니다. 입찰 전에는 법원 서류를 직접 확인하세요.`)];
}

function docView() {
  const c = findCase(view.key), my = c?.마이옥션 && myCache.get(view.key + c.마이옥션.저장일 + (board.확인시각 || ""));
  if (!my) { if (c?.마이옥션) loadMy(c).then(render).catch((e) => toast(e.message)); return [header(view.name || ""), h("p", { className: "hint pad" }, "불러오는 중…")]; }
  const it = my.물건[view.n || 0], isPhoto = view.name === "물건사진";
  const doc = isPhoto ? { 쪽: it.사진 } : (it.서류 || []).find((d) => d.이름 === view.name);
  if (!doc) return [header(view.name), h("p", { className: "hint pad" }, "서류가 없습니다.")];
  if (doc.섹션) return [header(view.name), h("div", { className: "tabbody" }, doc.섹션.map(generic))];
  const total = doc.쪽.length;
  return [header(view.name, tag(`${total}${isPhoto ? "장" : "쪽"}`, "")), h("div", { className: isPhoto ? "pages photos" : "pages" },
    doc.쪽.map((name, j) => h("figure", {}, lazyImg(name, `${view.name} ${j + 1}`, isPhoto ? "" : "sheet"), h("figcaption", {}, `${j + 1} / ${total}`))))];
}

// ---------- 화면: 목록 ----------
function caseCard(c) {
  const k = keyOf(c), x = info(c), i = x.main, m = c.마이옥션?.물건[0], s = m?.요약 || {};
  const pct = i && i.감정가 && i.최저가 ? Math.round(i.최저가 * 100 / i.감정가) : 0;
  const badge = x.ended ? tag("종료", "") : x.n === null ? tag("기일 미정", "") : tag(dtext(x.n), x.n <= 7 ? "bad" : "blue");
  return h("button", { type: "button", className: "card", onclick: () => go({ type: "case", key: k }) },
    h("div", { className: "thumb" }, m?.사진?.[0] ? lazyImg(m.사진[0], "") : h("span", { className: "nophoto" }, c.법원), badge),
    h("div", { className: "cbody" },
      h("div", { className: "who" }, `${k}${s.종류 ? " · " + s.종류 : ""}`),
      c.메모 && h("div", { className: "memo" }, c.메모),
      h("div", { className: "addr" }, i?.주소[0] || ""),
      c.오류 && h("div", { className: "err" }, c.오류),
      i?.최저가 ? h("div", { className: "price" }, h("strong", {}, won(i.최저가)), pct ? h("span", {}, `${pct}%`) : null) : null,
      i?.기일 ? h("div", { className: "when" }, `${day(i.기일)}${hm(i.시각)} 입찰 · ${i.상태.replace("(진행)", "")}`) : null,
      h("div", { className: "chips" }, (s.특수 || []).map((t) => tag(t, "warn")), s.예상인수 ? tag(`인수 예상 ${won(s.예상인수)}`, "bad") : s.대항력 ? tag(`대항력 ${s.대항력}명`, "warn") : null)));
}

function failNote(f) {
  const close = () => { fails = fails.filter((x) => x !== f); render(); };
  const m = f.text.match(/(\d{4}타경\d+)은\(는\) 여러 법원에 있습니다: (.+)\. 법원을 골라/);
  if (!m) return h("div", { className: "note bad" }, f.text, h("div", { className: "acts" }, h("button", { className: "small", type: "button", onclick: close }, "닫기")));
  const no = m[1], cmd = f.cmds.find((c) => c.includes(no)) || "", memo = cmd.slice(cmd.indexOf(no) + no.length).trim();
  return h("div", { className: "note" }, h("b", {}, `${no}이(가) 여러 법원에 있습니다. 내 물건을 고르세요.`),
    m[2].split(" / ").map((x) => {
      const p = x.indexOf("("), court = x.slice(0, p);
      const b = h("button", { className: "pick", type: "button", onclick: async () => {
        b.disabled = true;
        try { await send([`등록 ${court} ${no} ${memo}`.trim()], `${court} ${no} 등록 중`); close(); } catch (e) { toast(e.message); b.disabled = false; }
      } }, h("b", {}, court), x.slice(p + 1, -1));
      return b;
    }), h("div", { className: "acts" }, h("button", { className: "small", type: "button", onclick: close }, "닫기")));
}

let adding = false;
function listView() {
  const at = board.확인시각 ? new Date(board.확인시각) : null, age = at ? (Date.now() - at) / 3600e3 : 0;
  const cases = board.사건.map((c) => ({ c, x: info(c) })).sort((a, b) => (a.x.n ?? 1e9) - (b.x.n ?? 1e9));
  const groups = [
    ["7일 안에 입찰", cases.filter(({ x }) => x.n !== null && x.n <= 7)],
    ["다음 입찰", cases.filter(({ x }) => x.n !== null && x.n > 7)],
    ["기일 미정 · 확인 필요", cases.filter(({ x }) => x.n === null && !x.ended)],
    ["끝난 사건", cases.filter(({ x }) => x.ended)],
  ];
  const fresh = news();
  const now = h("button", { className: "small", type: "button", onclick: async () => {
    if (at && Date.now() - at < 6e5) { toast("10분 안에 이미 확인했습니다."); return; }
    now.disabled = true;
    try { await send(["지금 확인"], "법원 사이트 전체 확인 중"); } catch (e) { toast(e.message); now.disabled = false; }
  } }, "지금 확인");
  const showAdd = adding || !cases.length;
  return [
    h("div", { className: "top" }, h("div", {}, h("h1", {}, "내 경매"), h("small", {}, at ? `${at.toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })} 확인 · ${cases.length}건` : "아직 확인 전")), now),
    cases.length ? h("button", { className: "addbtn", type: "button", "aria-expanded": String(showAdd), onclick: () => { adding = !adding; render(); } }, showAdd ? "등록 닫기" : "+ 사건 등록") : "",
    showAdd ? addForm() : "",
    age > 30 ? h("p", { className: "note bad" }, `${Math.floor(age / 24)}일 넘게 새로 확인되지 않았습니다. '지금 확인'을 눌러 보세요.`) : "",
    pc && pc.로그인 === false ? h("p", { className: "note bad" }, pc.안내 || "마이옥션 로그인이 풀렸습니다. PC에서 로그인해 주세요.") : "",
    pc?.분석안내 ? h("p", { className: "note" }, pc.분석안내) : "",
    ...(board.안내 || []).map((t) => h("p", { className: "note bad" }, t)),
    ...(board.오류줄 || []).map((t) => h("p", { className: "note" }, `읽지 못한 줄: ${t}`)),
    ...fails.map(failNote),
    ...waiting.map((w) => h("p", { className: "note" }, `${w.label}…`)),
    ...(fresh.length ? [h("h2", {}, `새 소식 ${fresh.length}건`, h("button", { className: "small", type: "button", onclick: async () => { markAll(); await saveSeen(); render(); } }, "다 봤어요")),
      h("ul", { className: "news" }, fresh.map((r) => h("li", {}, h("b", {}, `${r.날짜.slice(5).replace("-", "/")} · ${keyOf(r.c)}${r.c.메모 ? " · " + r.c.메모 : ""}`), r.내용)))] : []),
    ...groups.filter(([, l]) => l.length).flatMap(([t, l]) => [h("h2", {}, t), ...l.map(({ c }) => caseCard(c))]),
    cases.length ? "" : h("p", { className: "note" }, "아직 등록한 사건이 없습니다. 위에 사건번호를 넣어 보세요."),
    h("div", { className: "foot" }, h("div", { className: "acts" },
      h("button", { className: "small", type: "button", onclick: reload }, "새로고침"),
      h("button", { className: "small", type: "button", onclick: () => { token = ""; aes = null; board = null; view = { type: "list" }; myCache.clear(); photoCache.clear(); lockView(); } }, "잠그기"),
      h("button", { className: "small", type: "button", onclick: reset }, "열쇠 지우기")),
      h("p", {}, "매일 아침 7시쯤 법원경매 사이트를 확인합니다. 입찰 전에는 법원 공고와 매각물건명세서를 꼭 직접 확인하세요."))];
}

function render() {
  if (!board) return;
  const jump = view.type === "doc" && Number.isInteger(view.page) && !view.jumped ? view.page : null;
  const y = scrollY, strip = document.querySelector(".strip")?.scrollLeft || 0, tabx = document.querySelector(".tabs")?.scrollLeft || 0;
  const kids = view.type === "case" ? caseView() : view.type === "doc" ? docView() : listView();
  $app.className = view.type + "view";
  $app.replaceChildren(...kids.flat(3).filter((k) => k !== null && k !== undefined && k !== false && k !== ""));
  const s2 = document.querySelector(".strip"), t2 = document.querySelector(".tabs");
  if (s2) s2.scrollLeft = strip;
  if (t2) t2.scrollLeft = tabx;
  scrollTo(0, y);
  if (jump !== null) {
    view.jumped = true; history.replaceState(view, "");
    const fig = document.querySelectorAll(".pages figure")[jump];
    if (fig) { // 앞쪽 그림이 늦게 뜨며 위치가 밀리므로, 앞쪽을 먼저 불러오고 몇 번 다시 맞춘다
      document.querySelectorAll(".pages img").forEach((im, j) => { if (j <= jump) { watcher.unobserve(im); photo(im.dataset.name).then((u) => { im.src = u; im.classList.add("on"); }).catch(() => {}); } });
      [0, 400, 1200, 2500].forEach((ms) => setTimeout(() => { if (view.type === "doc") fig.scrollIntoView(); }, ms));
    }
  }
}

document.addEventListener("visibilitychange", () => { if (!document.hidden && board && view.type !== "doc" && !document.activeElement?.matches("input,textarea,select")) reload(); });
store.get("auction.key") ? lockView() : setupView();

// 내 경매 대시보드. 이 파일에는 자료가 없다. 자료는 비공개 저장소에서 본인 열쇠로만 읽는다.
const OWNER = "candj0818", REPO = "auction-watch";
const API = "https://api.github.com";
const BASE = `${API}/repos/${OWNER}/${REPO}`;
const KEY_PAGE = "https://github.com/settings/personal-access-tokens/new?" + new URLSearchParams({
  name: "auction-dashboard", description: "내 경매 대시보드", target_name: OWNER, expires_in: "366", contents: "read", issues: "write" });
const COURTS = {
  "서울": ["서울중앙", "서울동부", "서울서부", "서울남부", "서울북부"],
  "경기·인천": ["의정부", "고양", "남양주", "인천", "부천", "수원", "성남", "여주", "평택", "안산", "안양"],
};
const ALL = Object.values(COURTS).flat();
const $app = document.getElementById("app"), $toast = document.getElementById("toast");
let token = "", aes = null, board = null, seen = {}, open = new Set(), waiting = [], fails = [], lastCourt = "";

// ---------- 작은 도구 ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false && x !== ""));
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
async function load() { board = JSON.parse(await api(fileUrl("data/대시보드.json"), { raw: true })); }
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
        h("li", {}, h("a", { href: KEY_PAGE, target: "_blank", rel: "noopener noreferrer" }, "열쇠 만들기 화면 열기"), " (깃허브 로그인 필요)"),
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
        await loadSeen(); await load(); render();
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
      draft = { no: "", memo: "", many: "", manyOpen: false }; render();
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

function leaf(x) {
  if (x.ended) return h("div", { className: "leaf none" }, h("strong", {}, "종료"), h("span", {}, x.ended));
  const t = x.main && ymd(x.main.기일);
  if (!t) return h("div", { className: "leaf none" }, h("strong", {}, "기일 미정"));
  const n = x.main.n;
  return h("div", { className: "leaf " + (n < 0 ? "" : n <= 3 ? "now" : n <= 7 ? "soon" : "") },
    h("span", {}, `${t.getUTCFullYear()}년 ${t.getUTCMonth() + 1}월`), h("strong", {}, t.getUTCDate()), h("span", {}, `${WEEK[t.getUTCDay()]}요일`), h("em", {}, dtext(n)));
}

function itemBlock(i, many, log) {
  const last = log.filter((r) => r.물건 === i.seq).sort((a, b) => b.날짜.localeCompare(a.날짜))[0];
  const row = (k, v) => v ? [h("dt", {}, k), h("dd", {}, v)] : [];
  return [many && h("h3", {}, `물건 ${i.seq}`), h("dl", {},
    row("상태", i.상태), row("입찰일", i.기일 ? `${day(i.기일)}${hm(i.시각)} ${dtext(i.n)}` : "미정"),
    row("입찰기간", i.입찰시작 && `${day(i.입찰시작)} ~ ${day(i.입찰끝)}`),
    row("최저가", full(i.최저가)), row("보증금", i.최저가 && `${full(i.최저가 * Number(i.보증금률) / 100)} (${i.보증금률}%)`),
    row("감정가", full(i.감정가)), row("매각가", i.매각가 && full(i.매각가)), row("최근 결과", last && `${day(last.날짜)} ${last.결과}`),
    row("주소", i.주소.join("\n")), row("비고", i.비고))];
}

// ---------- 마이옥션 ----------
const myCache = new Map(), photoCache = new Map(), openSec = new Set();
function myChips(m) {
  const s = m.물건[0]?.요약 || {};
  return h("div", { className: "chips" },
    (s.건물평 || s.토지평) && h("span", {}, [s.종류, s.건물평 && `건물 ${s.건물평}평`, s.토지평 && `토지 ${s.토지평}평`].filter(Boolean).join(" · ")),
    (s.특수 || []).map((t) => h("span", { className: "warn" }, t)),
    s.임차인 ? h("span", { className: s.대항력 ? "warn" : "" }, `임차인 ${s.임차인}명${s.대항력 ? ` · 대항력 ${s.대항력}명` : ""}`) : null,
    s.예상인수 ? h("span", { className: "bad" }, `예상 인수금 ${won(s.예상인수)}`) : null);
}
async function photo(name) {
  if (!photoCache.has(name)) {
    const r = await fetch(fileUrl(`마이옥션/${name}`), { cache: "no-store", headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.raw+json" } });
    if (!r.ok) throw new Error("사진을 불러오지 못했습니다.");
    photoCache.set(name, URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: "image/jpeg" })));
  }
  return photoCache.get(name);
}
/** 표: '제목 칸 + 값 칸' 줄은 목록으로, 머리줄이 있는 표는 한 줄을 카드 하나로 보여준다(휴대폰용). */
function myTable(rows, header) {
  const heads = rows[0].every((c) => c.h) ? rows[0] : header;
  const bodyRows = rows[0].every((c) => c.h) ? rows.slice(1) : rows;
  if (!heads || bodyRows.some((r) => r[0].h && r.length < heads.length && r[0].s)) {
    const pairs = [];
    for (const r of bodyRows) {
      if (r[0].h) for (let i = 0; i < r.length; i += 1) {
        if (!r[i].h) continue;
        const vals = []; let k = i + 1;
        while (k < r.length && !r[k].h) { if (r[k].t) vals.push(r[k].t); k += 1; }
        if (vals.length) pairs.push(h("dt", {}, r[i].t), h("dd", {}, vals.join("\n")));
      } else pairs.push(h("dt", {}, ""), h("dd", {}, r.map((c) => c.t).filter(Boolean).join(" · ")));
    }
    return h("dl", {}, pairs);
  }
  // rowspan으로 합쳐진 칸을 아래 줄에 이어 붙인다
  const carry = [], out = [];
  for (const r of bodyRows) {
    const line = []; let k = 0, fresh = 0;
    for (let col = 0; col < heads.length; col += 1) {
      if (carry[col]?.left > 0) { carry[col].left -= 1; line.push({ t: "" }); continue; }
      const cell = r[k]; k += 1;
      if (!cell) { line.push({ t: "" }); continue; }
      fresh += cell.t ? 1 : 0; line.push(cell);
      if (cell.r > 1) carry[col] = { left: cell.r - 1 };
      for (let x = 1; x < (cell.s || 1) && col + 1 < heads.length; x += 1) { col += 1; line.push({ t: "" }); }
    }
    if (fresh) out.push(h("li", {}, line.map((c, i) => c.t && h("div", {}, h("small", {}, heads[i]?.t || ""), h("span", {}, c.t)))));
  }
  return h("ul", { className: "rows" }, out);
}
function mySection(sec, key) {
  const open1 = openSec.has(key);
  const d = h("details", { className: "sec", open: open1, ontoggle: (e) => { e.target.open ? openSec.add(key) : openSec.delete(key); } }, h("summary", {}, sec.제목, sec.참고 && h("small", {}, sec.참고.replace(/^\[|\]$/g, ""))));
  if (sec.글) d.append(h("p", { className: "long" }, sec.글));
  let header = null;
  for (const t of sec.표) {
    if (t.length === 1 && t[0].every((c) => c.h)) { header = t[0]; continue; }
    d.append(myTable(t, header)); header = null;
  }
  return d;
}
function myBlock(c) {
  const box = h("div", { className: "my" }), k = keyOf(c);
  if (!c.마이옥션) { box.append(h("h3", {}, "마이옥션 정보"), h("p", { className: "hint" }, "아직 가져오지 않았습니다. PC에서 ‘마이옥션 저장’을 실행하면 나타납니다.")); return box; }
  const ver = k + c.마이옥션.저장일;
  const draw = (d) => {
    box.replaceChildren(h("h3", {}, `마이옥션 정보 (${d.저장일} 기준)`));
    d.물건.forEach((it, n) => {
      if (d.물건.length > 1) box.append(h("h3", {}, it.머리));
      if (it.사진.length) {
        const strip = h("div", { className: "photos" });
        it.사진.forEach((name) => { const im = h("img", { alt: "물건 사진", loading: "lazy" }); strip.append(im); photo(name).then((u) => { im.src = u; }).catch(() => im.remove()); });
        box.append(strip);
      }
      it.섹션.forEach((sec, i) => box.append(mySection(sec, `${k}/${n}/${i}`)));
    });
  };
  if (myCache.has(ver)) { draw(myCache.get(ver)); return box; }
  box.append(h("h3", {}, "마이옥션 정보"), h("p", { className: "hint" }, "불러오는 중…"));
  api(fileUrl(`마이옥션/${c.법원}_${c.번호}.json`), { raw: true }).then((t) => { const d = JSON.parse(t); myCache.set(ver, d); draw(d); }).catch((e) => box.replaceChildren(h("p", { className: "err" }, e.message)));
  return box;
}

function caseCard(c) {
  const k = keyOf(c), x = info(c), i = x.main, s = c.정보, isOpen = open.has(k);
  const pct = i && i.감정가 && i.최저가 ? Math.round(i.최저가 * 100 / i.감정가) : 0;
  const head = h("button", { className: "head", type: "button", "aria-expanded": String(isOpen), onclick: () => { isOpen ? open.delete(k) : open.add(k); render(); } }, leaf(x),
    h("div", {},
      h("div", { className: "who" }, `${k}${i ? " · " + i.상태.replace("(진행)", "") : ""}${s?.정지 ? " · " + s.정지 : ""}${x.items.length > 1 ? ` · 물건 ${x.items.length}개` : ""}`),
      c.메모 && h("div", { className: "memo" }, c.메모),
      i && h("div", { className: "addr" }, i.주소.at(-1) || "주소 없음"),
      c.마이옥션 && myChips(c.마이옥션),
      c.오류 && h("div", { className: "err" }, c.오류),
      i && i.최저가 ? [h("div", { className: "price" }, h("span", {}, "최저가"), h("strong", {}, won(i.최저가)), h("span", {}, `${pct ? `감정가의 ${pct}% · ` : ""}보증금 ${won(i.최저가 * Number(i.보증금률) / 100)}`)),
        pct ? h("progress", { className: "bar", max: 100, value: Math.min(pct, 100), "aria-label": `감정가 대비 ${pct}%` }) : null] : null));
  const el = h("article", { className: "case" }, head);
  if (!isOpen) return el;
  const body = h("div", { className: "body" });
  if (s) {
    body.append(...x.items.flatMap((it) => itemBlock(it, x.items.length > 1, s.기일결과)).filter(Boolean));
    body.append(myBlock(c));
    body.append(h("h3", {}, "사건 정보"), h("dl", {}, h("dt", {}, "법원"), h("dd", {}, `${s.법원명} ${s.담당}`), h("dt", {}, "전화"), h("dd", {}, s.전화 || "-"),
      h("dt", {}, "사건명"), h("dd", {}, s.사건명 || "-"), h("dt", {}, "개시결정"), h("dd", {}, day(s.개시결정)), h("dt", {}, "배당요구종기"), h("dd", {}, day(s.배당요구종기)), h("dt", {}, "청구금액"), h("dd", {}, full(s.청구금액))));
    body.append(h("h3", {}, "변동 기록"), h("ul", { className: "log" }, [...(c.기록 || [])].reverse().map((r) => h("li", {}, h("time", {}, r.날짜), r.내용))));
  }
  const act = (btn, cmd, label) => async () => {
    btn.disabled = true;
    try { await send([cmd], label); } catch (e) { toast(e.message); btn.disabled = false; }
  };
  const edit = h("button", { className: "small", type: "button", onclick: () => {
    const v = prompt("메모", c.메모 || "");
    if (v === null || v.trim() === (c.메모 || "")) return;
    act(edit, `메모 ${k} ${v.replace(/\s+/g, " ").trim().slice(0, 200)}`.trim(), `${k} 메모 고치는 중`)();
  } }, "메모 고치기");
  const del = h("button", { className: "small danger", type: "button", onclick: () => {
    if (confirm(`${k}을(를) 목록에서 지울까요? 변동 기록도 함께 지워집니다.`)) act(del, `삭제 ${k}`, `${k} 삭제 중`)();
  } }, "삭제");
  body.append(h("div", { className: "acts" }, h("a", { className: "btn", target: "_blank", rel: "noopener noreferrer", href: c.마이옥션?.물건[0]?.주소 || "http://www.my-auction.co.kr/" }, "마이옥션 열기"), edit, del));
  el.append(body);
  return el;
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

function render() {
  if (!board) return;
  const y = scrollY, at = board.확인시각 ? new Date(board.확인시각) : null;
  const age = at ? (Date.now() - at) / 3600e3 : 0;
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
  $app.replaceChildren(
    h("div", { className: "top" }, h("div", {}, h("h1", {}, "내 경매"), h("small", {}, at ? `${at.toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })} 확인 · ${cases.length}건` : "아직 확인 전")), now),
    addForm(),
    age > 30 ? h("p", { className: "note bad" }, `${Math.floor(age / 24)}일 넘게 새로 확인되지 않았습니다. '지금 확인'을 눌러 보세요.`) : "",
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
      h("button", { className: "small", type: "button", onclick: () => { token = ""; aes = null; board = null; lockView(); } }, "잠그기"),
      h("button", { className: "small", type: "button", onclick: reset }, "열쇠 지우기")),
      h("p", {}, "매일 아침 7시쯤 법원경매 사이트를 확인합니다. 입찰 전에는 법원 공고와 매각물건명세서를 꼭 직접 확인하세요.")));
  scrollTo(0, y);
}

document.addEventListener("visibilitychange", () => { if (!document.hidden && board && !document.activeElement?.matches("input,textarea,select")) reload(); });
store.get("auction.key") ? lockView() : setupView();

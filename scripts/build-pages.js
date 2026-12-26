#!/usr/bin/env node
/**
 * ピッチの辞書 — 静的ページ生成スクリプト（SEO用・日英2言語）
 *
 * index.html（SPA）に埋め込まれた用語データ(TERMS)・英訳(TR_EN)・戦術ボード(VIZ)を読み取り、
 *   日本語
 *     terms/<id>/index.html … 用語ページ 118枚
 *     terms/index.html      … 全用語一覧
 *   英語
 *     en/index.html         … 英語トップ（ランディング）
 *     en/terms/index.html   … 英語の全用語一覧
 *     en/terms/<id>/index.html … 英語の用語ページ 118枚
 *   共通
 *     terms.css             … 上記ページ用CSS（戦術ボードのアニメCSSは index.html から抽出）
 *     sitemap.xml           … 全URL（日英）
 *     llms.txt              … AIアシスタント向けのサイト案内（英語の用語一覧と日本語の用語一覧）
 * を生成する。
 *
 * 使い方:  node scripts/build-pages.js
 *   index.html の用語データや戦術ボードを更新したら、必ずこれを実行してからコミットする。
 *   （GitHub Pages はコミット済みファイルをそのまま配信するため、生成物もコミットする）
 *
 * 日英の対応付けは hreflang で明示している。同じ用語の日本語ページと英語ページは
 * 互いに alternate として参照し合う。英訳は118語すべてに存在する（TR_EN）。
 * 戦術ボード内のキャプションも VIZ_TXT により英語に差し替わる。
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SITE = "https://pitch.kokokikaku.com";
const UPDATES = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts", "updates.json"), "utf8"));
if (!/^\d{4}-\d{2}-\d{2}$/.test(UPDATES.modified) || !Array.isArray(UPDATES.entries) || !UPDATES.entries.length ||
    UPDATES.entries.some((entry, i) => !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) || entry.date > UPDATES.modified ||
      (i > 0 && entry.date > UPDATES.entries[i - 1].date) || ["ja", "en"].some(lang => !entry[lang]?.title ||
        !Array.isArray(entry[lang].items) || !entry[lang].items.length || entry[lang].items.some(item => typeof item !== "string" || !item.trim())))) {
  throw new Error("更新情報は実公開日順で、日英の見出しと本文をそろえてください");
}
// index.html は CRLF。抽出・照合はすべて LF に正規化した上で行う
const src = fs.readFileSync(path.join(ROOT, "index.html"), "utf8").replace(/\r\n/g, "\n");

/* ---------- 1) index.html のメインスクリプトを Node 上で評価してデータを取り出す ---------- */
const scriptStart = src.indexOf("<script>\n/* ================= SVG 戦術ボード部品");
if (scriptStart < 0) throw new Error("メインスクリプトの開始位置が見つかりません");
const scriptEnd = src.indexOf("</script>", scriptStart);
const mainJs = src.slice(scriptStart + "<script>".length, scriptEnd);

// DOM / ブラウザAPIをすべて「何をしても壊れないダミー」に置き換える
function makeStub() {
  const fn = function () { return stub; };
  const stub = new Proxy(fn, {
    get(_, k) {
      // Symbol系（Symbol.match 等）を返すと正規表現扱いされて String.includes が落ちるので undefined に
      if (typeof k === "symbol") return k === Symbol.toPrimitive ? () => "" : undefined;
      if (k === "toString" || k === "valueOf") return () => "";
      if (k === "then") return undefined;
      if (k === "length") return 0;
      if (k === "matches") return false;
      return stub;
    },
    set() { return true; },
    apply() { return stub; },
    construct() { return stub; },
    has() { return true; },
  });
  return stub;
}
const stub = makeStub();
const ctx = vm.createContext({
  window: stub, document: stub, navigator: stub, localStorage: stub, history: stub,
  location: { hash: "", pathname: "/", search: "" }, matchMedia: () => ({ matches: false }),
  setTimeout: () => 0, clearTimeout: () => 0, requestAnimationFrame: () => 0,
  prompt: () => "", alert: () => {}, console, gtag: () => {}, dataLayer: [],
  encodeURIComponent, decodeURIComponent, URLSearchParams,
});
vm.runInContext(mainJs, ctx, { filename: "index.html(main)" });
const D = vm.runInContext("({TERMS,CAT,EMOJI,TR_EN,I18N,TREND,VIZ,trViz,shortTermName})", ctx);
const { TERMS, CAT, EMOJI, TR_EN, I18N, TREND, VIZ, trViz } = D;
if (!TERMS || !TERMS.length) throw new Error("TERMS が空です");
const missingEn = TERMS.filter((t) => !TR_EN[t.id] || !TR_EN[t.id].one || !TR_EN[t.id].why);
if (missingEn.length) throw new Error("英訳が欠けている用語: " + missingEn.map((t) => t.id).join(", "));

/* 戦術ボードのSVGを言語別に描く。
   trViz() は index.html 側の変数 lang を見て VIZ_TXT でキャプションを差し替えるので、
   呼び出す前に lang をその言語に設定する。 */
function vizFor(t, lang) {
  if (!VIZ[t.viz]) return "";
  vm.runInContext("lang=" + JSON.stringify(lang), ctx);
  const svg = trViz(VIZ[t.viz]());
  vm.runInContext('lang="ja"', ctx);
  return svg;
}

/* ---------- 2) index.html から戦術ボード用CSSと共有<defs>を抽出 ---------- */
function between(s, a, b, inclusive = true) {
  const i = s.indexOf(a); if (i < 0) throw new Error("not found: " + a);
  const j = s.indexOf(b, i + a.length); if (j < 0) throw new Error("not found: " + b);
  return inclusive ? s.slice(i, j + b.length) : s.slice(i + a.length, j);
}
const vizCss = between(src, ".viz{", ".viz svg{width:100%;height:auto;display:block}");
const animCss = between(src, "/* ---------- SVG anim ---------- */", "@media (prefers-reduced-motion: reduce){", false)
  + "@media (prefers-reduced-motion: reduce){.mv,.mv2,.pulse,.dash,.fadein,.blinkel{animation:none}}\n@keyframes blink{50%{opacity:.25}}\n";
const sharedDefs = between(src, "<!-- 共有グラデーション＆フィルター定義 -->", "</defs></svg>");
// Static-page search submits only to this site's own interactive home.
const cspMeta = (src.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/) || [""])[0].replace("form-action 'none'", "form-action 'self'");
const gaId = (src.match(/gtag\/js\?id=([A-Z0-9-]+)/) || [])[1] || "";
const adsClient = (src.match(/adsbygoogle\.js\?client=([a-z0-9-]+)/) || [])[1] || "";
// AdSense: Pitch Dictionary - Term Content - Responsive (2026-10-11).
// Manual placement is limited to term pages; domain-wide Auto ads stay disabled.
const TERM_AD_SLOT = "7497202207";
const TERM_AD_CSS = `.tdisplay{margin-top:26px;min-width:0;min-height:280px}
.tdisplay-label{font-size:11px;color:var(--muted);margin-bottom:8px;text-align:center}
.tdisplay:has(.adsbygoogle[data-ad-status="unfilled"]){display:none}`;
function termAd(lang) {
  return adsClient ? `<section class="tdisplay" aria-label="${lang === "ja" ? "広告" : "Advertisement"}">
      <p class="tdisplay-label">${lang === "ja" ? "広告" : "Advertisement"}</p>
      <ins class="adsbygoogle" style="display:block" data-ad-client="${adsClient}" data-ad-slot="${TERM_AD_SLOT}" data-ad-format="auto" data-full-width-responsive="true"></ins>
      <script>try{(window.adsbygoogle=window.adsbygoogle||[]).push({});}catch(_){}</script>
    </section>` : "";
}

/* ---------- 3) ユーティリティ ---------- */
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const strip = (s) => String(s == null ? "" : s).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
/* 文の単位で n 字に収める。英語の description 用。
   clip() は文字数で機械的に切るので、英語だと "explanation of th…" のように
   単語の途中で終わる。検索結果の説明文が全118ページで途切れていた（2026-09-10 判明）。
   先頭の文は必ず入れ、続く文は丸ごと収まるときだけ足す。 */
const fitSentences = (sentences, n) => {
  const parts = sentences.map((s) => strip(s)).filter(Boolean);
  let out = parts[0] || "";
  if (out.length > n) {
    const cut = out.slice(0, n - 1);
    out = cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)) + "…";
  }
  for (const s of parts.slice(1)) {
    if (out.length + 1 + s.length > n) break;
    out += " " + s;
  }
  return out;
};
const CATS = ["live", "column", "data", "rule"];
const byCat = Object.fromEntries(CATS.map((c) => [c, TERMS.filter((t) => t.cat === c)]));

/* 言語ごとの表記ゆれを1か所にまとめる */
const shortJa = (t) => D.shortTermName(t);
// 英語名の「/」より前だけを取ると語が欠けるもの。"Near / Far Post" が "Near" になり、
// タイトルが "What is Near in football?" になっていた（2026-09 時点で英語ページ最多の表示）。
const SHORT_EN = {
  nearfar: "Near Post & Far Post",
  numadv: "Numerical Superiority",
  pkfk: "Penalties & Free Kicks",
  overhead: "Overhead Kick",
  zonal: "Zonal Marking",
};
const shortEn = (t) => SHORT_EN[t.id] || t.en.split("(")[0].split("/")[0].trim();
// "Near Post & Far Post" のように2語を並べた名前は複数扱いにする。
const whatIs = (sn) => (sn.includes(" & ") ? "What are" : "What is");
const nameOf = (t, lang) => (lang === "ja" ? t.name : t.en);
const shortOf = (t, lang) => (lang === "ja" ? shortJa(t) : shortEn(t));
const subOf = (t, lang) => (lang === "ja" ? t.en : t.name);
const oneOf = (t, lang) => strip(lang === "ja" ? t.one : TR_EN[t.id].one);
const catchOf = (t, lang) => (lang === "ja" ? t.catch : TR_EN[t.id].catch);
const pkfkDoubleTouch = {
  ja: '<p class="why"><b>PKでうっかりボールに2回触れたら？</b><br>両足で同時に蹴ったり、蹴った直後にボールが反対側の足や脚に当たったりした場合です。ほかに反則がなければ、ボールがゴールに入ったときは試合中のPKでもPK戦でも蹴り直します。入らなければ、試合中は守備側の間接FKです。ただし、守備側に明らかな利益があると主審が判断すればプレーを続けます。PK戦では失敗として記録します。 <a href="https://www.theifab.com/laws/latest/the-penalty-kick/">IFAB 第14条</a>・<a href="https://www.theifab.com/laws/latest/determining-the-outcome-of-a-match/">第10条（英語）</a></p>',
  en: '<p class="why"><b>What if a penalty taker accidentally touches the ball twice?</b><br>This covers kicking with both feet at once or the ball hitting the other foot or leg immediately after the kick. If no other offence occurs and the ball goes in, the kick is retaken, both during a match and in a shootout. If it does not go in, the defending team gets an indirect free kick during a match, unless playing on clearly benefits that team and the referee applies advantage. In a shootout the kick is recorded as a miss. <a href="https://www.theifab.com/laws/latest/the-penalty-kick/">IFAB Law 14</a> · <a href="https://www.theifab.com/laws/latest/determining-the-outcome-of-a-match/">Law 10</a>.</p>',
};
const whyOf = (t, lang) => (lang === "ja" ? t.why : TR_EN[t.id].why);
const useWhoOf = (t, lang) => (lang === "ja" ? t.use.who : (TR_EN[t.id].who || "In commentary"));
const useTextOf = (t, lang) => (lang === "ja" ? t.use.text : TR_EN[t.id].text);
const catLabel = (cat, lang) => (lang === "ja" ? CAT[cat].label : CAT[cat].labelEn);
const catName = (cat, lang) => strip(catLabel(cat, lang)).replace(/^\S+\s/, "");
const lvlOf = (t, lang) => I18N[lang].lvl[t.lvl];

/* URL設計：日本語はルート直下、英語は /en/ 配下。同じ用語IDを共有する */
const homePath = (lang) => (lang === "ja" ? "/" : "/en/");
const indexPath = (lang) => (lang === "ja" ? "/terms/" : "/en/terms/");
const termPath = (id, lang) => (lang === "ja" ? `/terms/${id}/` : `/en/terms/${id}/`);
const abs = (p) => SITE + p;

const today = new Date().toISOString().slice(0, 10);
let lastmod = today;
try { lastmod = execSync("git log -1 --format=%cs -- index.html", { cwd: ROOT }).toString().trim() || today; } catch (_) {}

// UI/search fixes do not revise every term's explanation. Preserve its known content date.
const CONTENT_UPDATED = {
  "terms/press": "2026-12-26",
  "terms/pressback": "2026-12-26",
  "terms/counter": "2026-12-26",
  "terms/through": "2026-12-26",
  "terms/uranuke": "2026-12-26",
  "terms/clear": "2026-12-26",
  "terms/secondball": "2026-12-26",
  "terms/thirdman": "2026-12-26",
  "terms/anchor": "2026-12-26",
  "terms/supersub": "2026-12-26",
  "terms/layoff": "2026-12-26",
  "terms/volante": "2026-12-26",
  "terms/physcontact": "2026-12-15",
  "en/terms/physcontact": "2026-12-15",
  "terms/gegen": "2026-12-26",
  "en/terms/gegen": "2026-12-15",
  "terms/arrow": "2026-11-11",
  "terms/wallpass": "2026-11-11",
  "terms/nearfar": "2026-11-24",
  "terms/dogso": "2026-12-07",
  "en/terms/dogso": "2026-12-07"
};
const previousMeta = new Map();
for (const rel of ["terms", "en", "en/terms", "updates", "en/updates", ...TERMS.flatMap(t=>["terms/"+t.id,"en/terms/"+t.id])]) {
  const file=path.join(ROOT,rel,"index.html");
  if(!fs.existsSync(file))continue;
  const html=fs.readFileSync(file,"utf8");
  previousMeta.set(rel,{modified:(html.match(/"dateModified":"(\d{4}-\d{2}-\d{2})"/)||[])[1],cssLink:(html.match(/<link rel="stylesheet" href="\/terms\.css\?v=[^"]+">/)||[])[0]});
}
const previousCss=fs.existsSync(path.join(ROOT,"terms.css"))?fs.readFileSync(path.join(ROOT,"terms.css"),"utf8").replace(/\r\n/g,"\n"):"";
const termModified=(id,lang)=>{const rel=(lang==="ja"?"terms/":"en/terms/")+id;return CONTENT_UPDATED[rel]||previousMeta.get(rel)?.modified||lastmod;};
const previousSitemap=fs.existsSync(path.join(ROOT,"sitemap.xml"))?fs.readFileSync(path.join(ROOT,"sitemap.xml"),"utf8"):"";
const sitemapDates=new Map([...previousSitemap.matchAll(/<loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod>/g)].map(m=>[m[1],m[2]]));
const pageDate=p=>(p==="/"||p==="/terms/")?"2026-11-11":sitemapDates.get(abs(p))||lastmod;

/* ---------- 4) 共通ヘッダ / フッタ ---------- */
const UI = {
  ja: {
    htmlLang: "ja", ogLocale: "ja_JP",
    brand: "ピッチの辞書", brandsub: "PITCH DICTIONARY",
    search: "用語を検索（例：ハーフスペース、xG）", searchAria: "用語を検索",
    switchTo: "English", switchAria: "Switch to English",
    home: "🏠 ホーム（動く戦術ボード）", glossary: "📚 全用語一覧",
    privacy: "プライバシーポリシー", contact: "お問い合わせ", company: "ここ企画",
    footNote: "図解はすべてオリジナルの戦術ボードで表現しています（実際の試合映像・写真は使用していません）。<br>本サイトにはアフィリエイト広告（PR）を含む場合があります。",
    crumbHome: "ピッチの辞書", crumbGlossary: "用語一覧",
    vizCap: "オリジナルの戦術ボードで図解（青＝注目チーム／赤＝相手、攻撃方向は左→右）。ボードは自動で動きます。",
    appBtn: (n) => `Webで図を拡大する（ほか${n}語も見る）`,
    share: "この用語をシェア：",
    prevNext: "前後の用語",
    asideTitle: (label, n) => `${label} の用語（${n}語）`,
    allTerms: (n) => `📚 全${n}語の一覧を見る →`,
    otherLang: (name) => `🇬🇧 Read this term in English: ${name} →`,
  },
  en: {
    htmlLang: "en", ogLocale: "en_GB",
    brand: "PITCH DICTIONARY", brandsub: "Football terms, visualized",
    search: "Search terms (e.g. half-space, xG)", searchAria: "Search terms",
    switchTo: "日本語", switchAria: "日本語に切り替え",
    home: "🏠 Home", glossary: "📚 All terms",
    privacy: "Privacy policy", contact: "Contact", company: "Koko Kikaku",
    footNote: "All diagrams are original tactics-board illustrations. No real match footage or photographs are used.<br>This site may contain affiliate advertising (PR).",
    crumbHome: "PITCH DICTIONARY", crumbGlossary: "All terms",
    vizCap: "An original tactics board (blue = the team in focus, red = the opponent; attacking left to right). The board animates on its own.",
    appBtn: (n) => `⚽ Enlarge on the web (${n} more terms, each with its own board)`,
    share: "Share this term:",
    prevNext: "Previous and next term",
    asideTitle: (label, n) => `${label} (${n} terms)`,
    allTerms: (n) => `📚 Browse all ${n} terms →`,
    otherLang: (name) => `🇯🇵 この用語を日本語で読む：${name} →`,
  },
};

// SNSで共有されたときの画像。og-v2.png は日本語のコピー入りなので、英語ページには og-en.png を出す。
const ogImage = (lang) => (lang === "en" ? "og-en.png" : "og-v2.png");

// iOSアプリ（日本のApp Storeのみで配信中）への Safari スマートバナー。英語ページには出さない。
const APP_BANNER = '<meta name="apple-itunes-app" content="app-id=6794986070">\n';

const pitchLoader = '<script src="/pitch-board.js?v=3" defer></script>';
const interfaceLinks = [
  '<link rel="stylesheet" href="/pitch-interface.css?v=2">',
  '<script src="/pitch-interface.js?v=2" defer></script>',
];
const hasPitch = svg => /<rect\b[^>]*fill="url\(#m\d+g\)"/.test(svg);

function head({ lang, title, desc, url, altUrl, altPath, jsonld, ogType = "article", includeAds = true, includeVizControls = false, includePitchBoard = false }) {
  const u = UI[lang];
  const jaUrl = lang === "ja" ? url : altUrl;
  const enUrl = lang === "en" ? url : altUrl;
  return `<!DOCTYPE html>
<html lang="${u.htmlLang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="ja" href="${jaUrl}">
<link rel="alternate" hreflang="en" href="${enUrl}">
<link rel="alternate" hreflang="x-default" href="${enUrl}">
<meta name="theme-color" content="#1536C4">
${lang === "ja" ? APP_BANNER : ""}<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="${ogType}">
<meta property="og:site_name" content="${esc(u.brand)}">
<meta property="og:locale" content="${u.ogLocale}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}/${ogImage(lang)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${SITE}/${ogImage(lang)}">
<meta name="referrer" content="strict-origin-when-cross-origin">
${cspMeta}
${jsonld.map((o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`).join("\n")}
${gaId ? `<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=${gaId}"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied',region:["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE","IS","LI","NO","GB","CH"]});gtag('js',new Date());gtag('config','${gaId}');</script>` : ""}
${adsClient && includeAds ? `<!-- Google AdSense -->
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${adsClient}" crossorigin="anonymous"></script>` : ""}
<link rel="icon" type="image/svg+xml" href="/icon.svg">
<link rel="apple-touch-icon" href="/icon-512.png">
<link rel="manifest" href="/manifest.json">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Zen+Maru+Gothic:wght@700;900&family=Oswald:wght@600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/terms.css?v=${today.replace(/-/g, "")}">
<link rel="stylesheet" href="/polish.css?v=20261111b">
${interfaceLinks.join("\n")}
${includeVizControls ? '<link rel="stylesheet" href="/viz-controls.css?v=20261116">\n<script src="/viz-controls.js?v=20261116" defer></script>\n' : ''}${includePitchBoard ? pitchLoader + '\n' : ''}\
</head>
<body>
${sharedDefs}
<header class="th">
  <div class="wrap thbar">
    <a class="tlogo" href="${homePath(lang)}"><img src="/mascotc.webp" alt="" width="40" height="40"><span><b>${esc(u.brand)}</b><small>${esc(u.brandsub)}</small></span></a>
    <form class="tsearch" action="/" method="get" role="search">
      <input type="search" name="q" placeholder="${esc(u.search)}" aria-label="${esc(u.searchAria)}">
      ${lang === "en" ? '<input type="hidden" name="lang" value="en">' : ""}
      <button type="submit" aria-label="${esc(u.searchAria)}">🔍</button>
    </form>
    <a class="tlang" href="${altPath || altUrl}" hreflang="${lang === "ja" ? "en" : "ja"}" lang="${lang === "ja" ? "en" : "ja"}" aria-label="${esc(u.switchAria)}">${esc(u.switchTo)}</a>
  </div>
</header>
`;
}

function foot(lang, { showUpdates = false, includeAffiliates = true, enableOffline = false } = {}) {
  const u = UI[lang];
  return `
<footer class="tf">
  <div class="wrap">
    <nav class="tfnav" aria-label="${lang === "ja" ? "サイト内リンク" : "Site links"}">
      <a href="${homePath(lang)}">${esc(u.home)}</a>
      <a href="${indexPath(lang)}">${esc(u.glossary)}</a>${showUpdates ? `\n      <a href="${lang === "ja" ? "/updates/" : "/en/updates/"}">${lang === "ja" ? "更新情報" : "Updates"}</a>` : ""}
      <a href="/privacy.html${lang === "en" ? "#en" : ""}">${esc(u.privacy)}</a>
      <a href="https://docs.google.com/forms/d/e/1FAIpQLSeqM293xJzyK9ft7QF4lvvim8A679jueHyFA1YDXeUypalYwA/viewform" target="_blank" rel="noopener">${esc(u.contact)}</a>
      <a class="koko-brand" href="https://kokokikaku.com/" target="_blank" rel="noopener"><img src="/assets/brand/koko-mascot.webp" alt="" width="40" height="40"><img src="/assets/brand/koko-wordmark.webp" alt="${esc(u.company)}" width="81" height="33"></a>
    </nav>
    <p class="tfnote">${u.footNote}</p>
    <p class="tfcopy">© 2026 ${esc(u.company)} / ${esc(u.brand)}</p>
  </div>
</footer>
${includeAffiliates ? '<script src="/affiliates.js?v=20261111b" defer></script>' : ""}
<!-- koko-ask-chatgpt -->
<script src="/ask-chatgpt.js?v=3" data-product="pitch" defer></script>${enableOffline ? '\n<script>if("serviceWorker" in navigator){ navigator.serviceWorker.register("/sw.js").catch(function(){}); }</script>' : ""}
</body>
</html>
`;
}

function catBadge(cat, lang) {
  const c = CAT[cat];
  return `<a class="tcat" href="${indexPath(lang)}#cat-${cat}" style="--cc:${c.col};--ccd:${c.d}">${esc(catLabel(cat, lang))}</a>`;
}
function currentChip(t, lang) {
  return `<span class="tchip" aria-current="page" style="--cc:${CAT[t.cat].col};--ccd:${CAT[t.cat].d}"><span>${EMOJI[t.id] || "⚽"}</span>${esc(shortOf(t, lang))}</span>`;
}
function chip(t, lang) {
  return `<a class="tchip" href="${termPath(t.id, lang)}" style="--cc:${CAT[t.cat].col};--ccd:${CAT[t.cat].d}"><span>${EMOJI[t.id] || "⚽"}</span>${esc(shortOf(t, lang))}</a>`;
}

/* ---------- 5) 用語ページ ---------- */
const readingExamples = require('./reading-examples.json');
function readingExample(id, lang) {
  if (lang !== 'ja' || !Object.hasOwn(readingExamples, id)) return '';
  const ex = readingExamples[id];
  if (!TERMS.some(term => term.id === ex.id) || id === ex.id) throw Error('Invalid term reference in ' + id);
  const link = '<a href="' + esc(termPath(ex.id, lang)) + '">' + esc(ex.link) + '</a>';
  return '\n    <section class="tstep reading-example"><h2>' + esc(ex.heading) + '</h2>' +
    '<p class="why">' + esc(ex.before) + link + esc(ex.after) + '</p></section>';
}

function termPage(t, lang) {
  const u = UI[lang];
  const c = CAT[t.cat];
  const name = nameOf(t, lang), sn = shortOf(t, lang);
  const one = oneOf(t, lang);
  const url = abs(termPath(t.id, lang));
  const altLang = lang === "ja" ? "en" : "ja";
  const altPath = termPath(t.id, altLang);
  const altUrl = abs(altPath);

  // Search-intent refinements for existing pages; keep the visual glossary identity.
  const searchCopy = lang === "en" ? {
    physcontact: {
      title: "Physical contact in football: when is a shoulder charge a foul? | Pitch Dictionary",
      desc: "See how the distance to the ball and the force of a challenge help distinguish a fair shoulder charge from a foul under IFAB Law 12."
    },
    gegen: {
      title: "What is Gegenpressing? Counter-pressing vs a high press | Pitch Dictionary",
      desc: "Gegenpressing means trying to regain the ball immediately after losing it. Watch players block passing lanes and compare counter-pressing with a high press."
    },
    carry: {
      title: 'Ball carrying in football: what is a carry? | Pitch Dictionary',
      desc: 'A ball carry is when a player moves with the ball at their feet. See how a centre-back can carry into midfield, draw a defender out and open a passing lane.'
    },
    dogso: {
      title: 'What is DOGSO in football? Red card and penalty decisions | Pitch Dictionary',
      desc: 'DOGSO means denying a goal or an obvious goal-scoring opportunity. See what referees consider under IFAB Law 12 and when a penalty can mean a yellow card.'
    },
    nearfar: {
      title: 'Near post vs far post in football: how to tell them apart | Pitch Dictionary',
      desc: 'The near post is the goalpost closest to the player crossing the ball. The far post is the other one. See both positions on an animated football tactics board.'
    },
    halfspace: {
      title: 'What is a half-space in football? See the five lanes | Pitch Dictionary',
      desc: 'A half-space is the lane between the centre and a wing. See where the two half-spaces sit and why a player receiving there can open up passing angles.'
    },
    xg: {
      title: 'What is xG in football? Expected goals explained | Pitch Dictionary',
      desc: 'Expected goals (xG) estimates the chance of a shot becoming a goal. See how shot location and situation affect the estimate, and how to read xG in a match.'
    },
    apt: {
      title: 'Actual Playing Time (APT) in football: meaning & calculation | PITCH DICTIONARY',
      desc: 'APT is the total time the ball is in play during a football match. See an illustrated calculation and how actual playing time differs from added time.'
    },
    cutback: {
      title: 'Cutback in football: meaning & animated example | PITCH DICTIONARY',
      desc: 'A cutback is a pass pulled back from near the goal line to a teammate farther from goal. See the movement and why it creates chances on an animated board.'
    },
    anchor: {
      title: 'Anchor in football: defensive midfield role | PITCH DICTIONARY',
      desc: 'An anchor sits in front of the defence, blocks central passing lanes and links the build-up. See the defensive midfield role on an animated tactics board.'
    },
    // 2026-09-25 時点（28日間）: 124表示・0クリック・平均7.8位。
    // 検索語は "volante football position" / "what is a volante in soccer" / "volante meaning"。
    // 用語名が "What is 10-Second..." と冠詞抜けになるので個別に。2026/27 の IFAB 改正（2026年W杯から適用）。
    sub10: {
      title: 'The 10-second substitution rule in football, explained | PITCH DICTIONARY',
      desc: 'From 2026/27, a substituted player must leave at the nearest line within 10 seconds, or the replacement has to wait a minute. See it on an animated board.'
    },
    volante: {
      title: 'Volante in football: role, single & double pivot | PITCH DICTIONARY',
      desc: 'Volante means "steering wheel" in Portuguese. Learn the role of a defensive midfielder and the difference between a single pivot and a double pivot.'
    }
  }[t.id] : {
    press: {
      title: 'ハイプレスとは？サッカーで奪いに行く位置と動きを図解｜ピッチの辞書',
      desc: 'ハイプレスは相手ゴールに近い位置で、味方と連動してボールを奪いに行く守備。GKからのパスを追う場面で、ゲーゲンプレスとの違いを説明します。'
    },
    through: {
      title: 'スルーパスとは？どこに出すのか、裏抜けとの違いを図解｜ピッチの辞書',
      desc: 'スルーパスは味方が走り込むスペースに送るパス。中盤の選手がボールを出す先と、FWが守備ラインの裏へ走り出すタイミングを図で追います。'
    },
    uranuke: {
      title: 'サッカーの裏抜けとは？FWが走る位置とタイミングを図解｜ピッチの辞書',
      desc: '裏抜けは相手の守備ラインの背後に走り込む動き。FWが走る方向、スルーパスとの関係、パスを受けなくても味方にスペースが生まれる場面を解説します。'
    },
    clear: {
      title: 'サッカーのクリアとは？ゴール前でボールを逃がす方向を図解｜ピッチの辞書',
      desc: 'クリアはゴール前の危険を避けるためボールを遠くへ出すプレー。相手のクロスを跳ね返す場面で、蹴る方向とセカンドボールの行方を解説します。'
    },
    secondball: {
      title: 'セカンドボールとは？サッカーでこぼれ球を拾う動きを図解｜ピッチの辞書',
      desc: 'セカンドボールは、競り合いの後などにどちらの選手も保持していないこぼれ球。ヘディングで跳ね返した後の落下点と、中盤の選手の動きを解説します。'
    },
    physcontact: {
      title: "フィジカルコンタクトとは？肩の接触と反則の違い｜ピッチの辞書",
      desc: "サッカーのフィジカルコンタクトは、競り合いなどで選手の体が触れ合うこと。肩同士でも反則になるのはどんなときか、ボールとの距離と当たり方を図で見比べます。"
    },
    gegen: {
      title: "ゲーゲンプレスとは？ボールを失った直後の守備を図解｜ピッチの辞書",
      desc: "ゲーゲンプレス（カウンタープレス）は、ボールを失った直後に奪い返そうとする守備。相手に寄せる選手とパスコースをふさぐ選手の動き、ハイプレスとの違いを解説します。"
    },
    dogso: {
      title: 'DOGSO（ドグソ）とは？退場と警告の違いを図解｜ピッチの辞書',
      desc: 'DOGSOは反則でゴールや決定的な得点機会を阻止すること。審判が見る4つの観点と、PKが与えられた場面で警告になる条件を、IFAB競技規則に沿って解説します。'
    },
    midshot: {
      title: 'サッカーのミドルシュートとは？どこから打つかを図解｜ピッチの辞書',
      desc: 'ミドルシュートはペナルティーエリアの外から狙うシュート。打つ位置を図で確認し、ゴール前を固める相手にミドルが効く理由を解説します。'
    },
    supersub: {
      title: 'サッカーのスーパーサブとは？途中出場で流れを変える役割を図解｜ピッチの辞書',
      desc: 'スーパーサブは、試合の途中から出場して流れを変える切り札の選手。疲れが見える相手にどう仕掛けるのか、交代後の動きを図で紹介します。'
    },
    layoff: {
      title: 'レイオフとは？サッカーの「落とし」とワンツーの違いを図解｜ピッチの辞書',
      desc: 'レイオフは、前線で受けたボールを味方に短く落とすパスです。出し手に返すとワンツー、別の味方に落とすと3人目を使う攻撃に。誰が前を向けるのか、動く図で追えます。'
    },
    hattrick: {
      title: 'ハットトリックとは？サッカーで同じ選手が1試合3得点｜ピッチの辞書',
      desc: 'サッカーで同じ選手が1試合に3点を取ることをハットトリックと呼びます。3得点が連続する必要はありません。実況での使い方も紹介します。'
    },
    pressback: {
      title: 'サッカーのプレスバックとは？後ろから追う守備を図解｜ピッチの辞書',
      desc: 'プレスバックは、抜かれた選手が戻りながら、ボールを持つ相手に後ろや斜め後ろから圧力をかける守備。前からのプレスとの違いを図で確認できます。'
    },
    nearfar: {
      title: 'サッカーのニアサイドとファーサイドの違い｜ポストの位置を図解',
      desc: 'クロスを上げる選手から見て、手前のゴールポスト側がニア、奥の側がファーです。クロスを上げるサイドが変わるとニアとファーも入れ替わります。動く戦術ボードで位置関係を確認できます。'
    },
    wallpass: {
      title: 'サッカーのワンツーとは？壁パスの動きと使い方を図解｜ピッチの辞書',
      desc: 'サッカーのワンツー（壁パス）は、味方へパスを出し、走りながらリターンを受ける2人の連係です。パスを出す→走る→返してもらう動きと、3人目の動きとの違いを、動く戦術ボードで解説します。'
    },
    apt: {
      title: 'サッカーのAPTとは？意味・計算例とアディショナルタイムとの違い｜ピッチの辞書',
      desc: 'APTはActual Playing Timeの略で、サッカーでボールがインプレーだった時間の合計です。アディショナルタイムとの違いと、100分から中断40分を除く計算例を、動く図解で解説します。'
    },
    // 2026-09-25 時点（28日間）: 94表示・平均31.5位。「ボランチ 英語」「ボランチ ポルトガル語」「ボランチ ハンドル」で探されている。
    volante: {
      title: 'サッカーのボランチとは？位置と役割、アンカーとの違いを図解｜ピッチの辞書',
      desc: 'ボランチはディフェンスラインの前で守備と攻撃をつなぐ選手です。中盤の底を1人で守るときと、ダブルボランチで分担するときの位置を図で確認できます。ポルトガル語の語源や英語表現も紹介します。'
    },
    // 2026-09-25 時点（28日間）: 29表示・平均11.4位。「飲水タイム 英語」で探されている。
    hydration: {
      title: '飲水タイムとは？英語での言い方と意味を3秒図解｜ピッチの辞書',
      desc: '飲水タイムは英語で Hydration Break（drinks break とも）。猛暑の試合で前後半に1回ずつ設けられる約1分の給水休憩のこと。実況での使われ方と、試合の流れへの影響を図解。'
    }
  }[t.id] || null;
  const title = lang === "ja" && t.id === "golasso" ? "ゴラッソとは？スーパーゴールの意味と使い方｜ピッチの辞書"
    : searchCopy ? searchCopy.title : lang === "ja"
    ? `${sn}とは？意味をサッカー戦術ボードで3秒図解｜ピッチの辞書`
    : `${whatIs(sn)} ${sn} in football? Explained with a moving tactics board | PITCH DICTIONARY`;
  const desc = searchCopy ? searchCopy.desc : lang === "ja"
    ? clip(`${name}（${t.en}）とは：${one} 実況・コラム・データで使われるサッカー用語「${sn}」の意味を、初心者向けに動く戦術ボードで図解。${strip(t.use.text)}`, 150)
    // 英語ページの説明文に日本語名（t.name）を入れない。検索結果の冒頭にカナが並ぶと
    // 英語圏の検索者には外国語ページに見え、2位に出ても押されなかった（305表示・0クリック）。
    // 定義を先頭に置き、以降は文が丸ごと入るときだけ足す。
    : fitSentences([
      `${name} in football: ${one}`,
      `A beginner-friendly explanation of "${sn}", visualized on an animated tactics board.`,
      TR_EN[t.id].text,
    ], 155);

  const rel = (t.rel || []).map((r) => TERMS.find((x) => x.id === r)).filter(Boolean);
  const sib = byCat[t.cat];
  const i = sib.findIndex((x) => x.id === t.id);
  const prev = sib[(i - 1 + sib.length) % sib.length], next = sib[(i + 1) % sib.length];
  const svg = vizFor(t, lang);
  const pitchBoard = hasPitch(svg);
  const animatedViz = [...svg.matchAll(/\bclass=["']([^"']*)["']/g)].some(match =>
    match[1].split(/\s+/).some(name => ['mv', 'mv2', 'pulse', 'dash', 'fadein', 'blinkel'].includes(name)));

  const shareText = lang === "ja"
    ? `「${sn}」ってこういう意味⚽ サッカー用語を3秒で図解『ピッチの辞書』`
    : `What “${sn}” actually means ⚽ Football terms explained in 3 seconds — PITCH DICTIONARY`;
  const tag = lang === "ja" ? " #サッカー用語" : " #football";
  const xUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText + tag)}&url=${encodeURIComponent(url)}`;
  const lineUrl = `https://social-plugins.line.me/lineit/share?url=${encodeURIComponent(url)}&text=${encodeURIComponent(shareText)}`;
  const waUrl = `https://wa.me/?text=${encodeURIComponent(shareText + " " + url)}`;
  const rdUrl = `https://www.reddit.com/submit?url=${encodeURIComponent(url)}&title=${encodeURIComponent(shareText)}`;

  const setName = lang === "ja" ? "ピッチの辞書 サッカー用語集" : "PITCH DICTIONARY football glossary";
  const jsonld = [
    {
      "@context": "https://schema.org", "@type": "DefinedTerm",
      name, alternateName: subOf(t, lang), description: one, url,
      inDefinedTermSet: { "@type": "DefinedTermSet", name: setName, url: abs(indexPath(lang)) },
      termCode: t.id, inLanguage: lang,
    },
    {
      "@context": "https://schema.org", "@type": "Article",
      headline: lang === "ja" ? `${sn}とは？意味を戦術ボードで図解` : `${whatIs(sn)} ${sn}? A football term, visualized`,
      description: desc, url, inLanguage: lang,
      mainEntityOfPage: url, dateModified: termModified(t.id,lang), image: SITE + "/" + ogImage(lang),
      author: { "@type": "Organization", name: UI[lang].company, url: "https://kokokikaku.com/" },
      publisher: { "@type": "Organization", name: UI[lang].company, url: "https://kokokikaku.com/", logo: { "@type": "ImageObject", url: SITE + "/icon-512.png" } },
      about: { "@type": "Thing", name: lang === "ja" ? "サッカー用語" : "Football terminology" },
      keywords: [sn, subOf(t, lang), lang === "ja" ? "サッカー用語" : "football term", catName(t.cat, lang)].join(","),
    },
    {
      "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: u.crumbHome, item: abs(homePath(lang)) },
        { "@type": "ListItem", position: 2, name: u.crumbGlossary, item: abs(indexPath(lang)) },
        { "@type": "ListItem", position: 3, name: sn, item: url },
      ],
    },
  ];

  const leadHtml = lang === "ja"
    ? `<strong>${esc(sn)}とは</strong>、${esc(t.id === "golasso" ? "無回転ミドルや鮮やかなボレーなど、思わず声が出るようなスーパーゴールのことです。" : one)}`
    : `<strong>${esc(sn)}</strong> — ${esc(one)}`;

  return head({ lang, title, desc, url, altUrl, altPath, jsonld, includeVizControls: animatedViz, includePitchBoard: pitchBoard }) + `
<main class="wrap tmain">
  <nav class="crumb" aria-label="${lang === "ja" ? "パンくず" : "Breadcrumb"}"><a href="${homePath(lang)}">${esc(u.crumbHome)}</a> › <a href="${indexPath(lang)}">${esc(u.crumbGlossary)}</a> › <a href="${indexPath(lang)}#cat-${t.cat}">${esc(catName(t.cat, lang))}</a> › <span>${esc(sn)}</span></nav>

  <article class="tarticle" style="--cc:${c.col};--ccd:${c.d}">
    <div class="tmeta">${catBadge(t.cat, lang)}<span class="tlvl">${esc(lvlOf(t, lang))}</span></div>
    <h1><span class="temoji" aria-hidden="true">${EMOJI[t.id] || "⚽"}</span>${esc(name)}</h1>
    <p class="ten"><span lang="${lang === "ja" ? "en" : "ja"}">${esc(subOf(t, lang))}</span>${lang === "ja" && t.kana ? `<span class="tkana">読み：${esc(t.kana)}</span>` : ""}</p>
    <p class="tlead">${leadHtml}</p>

    <p class="taltlang"><a href="${altPath}" hreflang="${altLang}" lang="${altLang}">${esc(u.otherLang(shortOf(t, altLang)))}</a></p>

    <section class="tstep">
      <h2><span class="snum">1</span>${esc(I18N[lang].m1)}</h2>
      <p class="tcatch">${catchOf(t, lang)}</p>${t.id === "dogso" && lang === "ja" ? `<p><a href="#dogso-decision">退場か警告か、判定の考え方を見る</a></p>` : ""}${t.id === "wallpass" && lang === "ja" ? `
      <h3>ワンツーと壁パスは同じ意味？</h3><p>同じ2人の連係を指します。パスを出した選手がすぐに前へ走り、味方からのリターンを受けます。ボールを受けるのが別の選手になる<a href="/terms/thirdman/">「3人目の動き」</a>とは区別します。</p>` : ""}${t.id === "nearfar" && lang === "ja" ? `
      <h3>クロスでは、どちらのポストがニア？</h3><p><a href="/terms/cross/">クロス</a>を上げる選手に近いゴールポストがニアポスト、遠いゴールポストがファーポストです。選手が反対のサイドからクロスを上げると、ニアとファーも入れ替わります。</p>` : ""}
    </section>

    <section class="tstep">
      <h2><span class="snum">2</span>${esc(t.id === "apt" ? (lang === "ja" ? "📊 計算例を図で見る" : "📊 An illustrated calculation") : I18N[lang].m2)}</h2>
      <div class="viz"${animatedViz ? ' id="term-viz" data-viz-controls' : ''}${pitchBoard ? ` data-pitch-board data-viz-key="${t.viz}"` : ''}>${svg}</div>
      <p class="vizcap">${esc(t.id === "apt" ? (lang === "ja" ? "計算例：100分 − 中断40分 ＝ APT60分。各ハーフの最後に追加する時間とは別です。実際の試合成績ではありません。" : "Example: 100 elapsed minutes − 40 minutes of stoppages = 60 minutes APT. This is time in play, not added time. These are illustrative figures, not match statistics.") : u.vizCap)}</p>
      <p class="tapp"><a class="tbtn" href="${lang === "ja" ? "/#" + t.id : "/?lang=en#" + t.id}">${esc(u.appBtn(TERMS.length - 1))}</a></p>
    </section>

    <section class="tstep">
      <h2${t.id === "dogso" && lang === "ja" ? ` id="dogso-decision" style="scroll-margin-top:220px"` : ""}><span class="snum">3</span>${esc(I18N[lang].m3)}</h2>
      <p class="why">${whyOf(t, lang)}</p>
      <div class="usage"><span class="who">${esc(useWhoOf(t, lang))}</span>${useTextOf(t, lang)}</div>${t.id === "pkfk" ? String.fromCharCode(10)+"      "+pkfkDoubleTouch[lang] : ""}
    </section>${readingExample(t.id, lang)}

    <div class="affslot" data-aff="term" data-lang="${lang}" data-term="${t.id}" data-cat="${t.cat}" hidden></div>

    ${rel.length ? `<section class="tstep">
      <h2>${esc(I18N[lang].mRel)}</h2>
      <div class="tchips">${rel.map((r) => chip(r, lang)).join("")}${t.id === "longthrow" ? (lang === "en" ? '<a class="tchip" href="/en/terms/count5/" style="--cc:#FF9F1C;--ccd:#B25E00"><span>⏱</span>Countdown for a delayed throw-in</a>' : '<a class="tchip" href="/terms/count5/" style="--cc:#FF9F1C;--ccd:#B25E00"><span>⏱</span>スローインを遅らせたときの5秒</a>') : ""}</div>
    </section>` : ""}

    ${storeLinks(lang)}

    <div class="tshare">
      <span>${esc(u.share)}</span>
      <a class="sbtn x" href="${xUrl}" target="_blank" rel="noopener noreferrer">𝕏 Post</a>
      ${lang === "ja"
        ? `<a class="sbtn line" href="${lineUrl}" target="_blank" rel="noopener noreferrer">💬 LINE</a>`
        : `<a class="sbtn wa" href="${waUrl}" target="_blank" rel="noopener noreferrer">💬 WhatsApp</a>
      <a class="sbtn rd" href="${rdUrl}" target="_blank" rel="noopener noreferrer">Reddit</a>`}
    </div>

    <nav class="tpn" aria-label="${esc(u.prevNext)}">
      <a href="${termPath(prev.id, lang)}" rel="prev">← ${esc(shortOf(prev, lang))}</a>
      <a href="${termPath(next.id, lang)}" rel="next">${esc(shortOf(next, lang))} →</a>
    </nav>
    ${termAd(lang)}
  </article>

  <aside class="taside">
    <h2 style="--cc:${c.col};--ccd:${c.d}">${esc(u.asideTitle(catLabel(t.cat, lang), sib.length))}</h2>
    <div class="tchips">${sib.map((s) => lang === "en" && s.id === t.id ? currentChip(s, lang) : chip(s, lang)).join("")}</div>
    <p class="tmore"><a href="${indexPath(lang)}">${esc(u.allTerms(TERMS.length))}</a></p>
  </aside>
</main>
` + foot(lang);
}

// Keep store artwork in sync with the Japanese home page.
function storeLinks(lang) {
  if (lang === "ja") {
    const nav = src.match(/<nav class="store-badges"[^>]*>[\s\S]*?<\/nav>/);
    if (!nav) throw new Error("Missing home page store links");
    return nav[0].replace('class="store-badges"', 'class="term-stores"');
  }
  return `<nav class="term-stores" aria-label="Get Pitch Dictionary">
      <a href="https://play.google.com/store/apps/details?id=com.kokokikaku.pitch&amp;hl=en">Google Play</a>
      <a href="https://apps.apple.com/jp/app/id6794986070">App Store (Japan only)</a>
    </nav>`;
}

/* ---------- 6) 用語一覧ページ ---------- */
function indexPage(lang) {
  const u = UI[lang];
  const url = abs(indexPath(lang));
  const altLang = lang === "ja" ? "en" : "ja";
  const altPath = indexPath(altLang);
  const altUrl = abs(altPath);
  const n = TERMS.length;

  const title = lang === "ja"
    ? `サッカー用語一覧（全${n}語）｜意味を戦術ボードで図解 - ピッチの辞書`
    : `Football glossary — all ${n} terms, each with an animated tactics board | PITCH DICTIONARY`;
  const desc = lang === "ja"
    ? `実況・コラム・データ・ルールで使われるサッカー用語${n}語を、初心者向けに一言解説＋動く戦術ボードで図解。ハーフスペース、ネガトラ、xG、ゲーゲンプレス、DOGSOなど。`
    : `All ${n} football terms used in live commentary, tactics columns, stats and the Laws of the Game — each with a one-line definition and an animated tactics board. Half-space, gegenpressing, xG, DOGSO and more.`;

  const setName = lang === "ja" ? "ピッチの辞書 サッカー用語集" : "PITCH DICTIONARY football glossary";
  const jsonld = [
    {
      "@context": "https://schema.org", "@type": "DefinedTermSet", name: setName, url, inLanguage: lang,
      hasDefinedTerm: TERMS.map((t) => ({ "@type": "DefinedTerm", name: nameOf(t, lang), alternateName: subOf(t, lang), url: abs(termPath(t.id, lang)) })),
    },
    {
      "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: u.crumbHome, item: abs(homePath(lang)) },
        { "@type": "ListItem", position: 2, name: u.crumbGlossary, item: url },
      ],
    },
  ];
  const trend = TREND.map((id) => TERMS.find((t) => t.id === id)).filter(Boolean);

  const lead = lang === "ja"
    ? `実況・コラム・データ・ルールの4カテゴリ。用語名をタップすると、意味の一言解説と<strong>動く戦術ボード</strong>による図解ページが開きます。`
    : `Four categories: live commentary, tactics columns, data and stats, and the Laws of the Game. Tap a term for a one-line definition and an <strong>animated tactics board</strong>.`;
  const trendHead = lang === "ja" ? "🔥 いま実況・SNSでよく飛び交うワード" : "🔥 Trending in commentary and on social right now";

  const pageHead = head({ lang, title, desc, url, altUrl, altPath, jsonld, ogType: "website" });
  const englishHead = () => pageHead
    .replace("</head>", "<style>\n  .guide-skip{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);}\n  .guide-skip:focus{position:fixed;top:12px;left:12px;z-index:1500;width:auto;height:auto;clip-path:none;padding:9px 13px;border-radius:7px;background:#fff;color:#172440;outline:3px solid #ffd84d;text-decoration:underline;}\n  @media print{.guide-skip{display:none;}}\n</style>\n" + "</head>")
    .replace("<body>\n", "<body>\n" + "<a class=\"guide-skip\" href=\"#glossary-start\">Skip to glossary</a>\n");
  return (lang === "en" ? englishHead() : pageHead) + `
<main class="wrap tmain tindex">
  <nav class="crumb" aria-label="${lang === "ja" ? "パンくず" : "Breadcrumb"}"><a href="${homePath(lang)}">${esc(u.crumbHome)}</a> › <span>${esc(u.crumbGlossary)}</span></nav>
  <article class="tarticle">
    <h1${lang === "en" ? ' id="glossary-start" tabindex="-1"' : ""}>${lang === "ja" ? "サッカー用語一覧" : "Football glossary"} <small>${lang === "ja" ? `全${n}語` : `${n} terms`}</small></h1>
    <p class="tlead">${lead}</p>
    <p class="taltlang"><a href="${altPath}" hreflang="${altLang}">${lang === "ja" ? "🇬🇧 Read the glossary in English →" : "🇯🇵 この用語集を日本語で読む →"}</a></p>${lang === "en" ? '\n    <p><a href="#android-app">Find the Android app on Google Play</a></p>' : ""}
    <nav class="tjump" aria-label="${lang === "ja" ? "カテゴリ" : "Categories"}">${CATS.map((c) => `<a href="#cat-${c}" style="--cc:${CAT[c].col};--ccd:${CAT[c].d}">${esc(catLabel(c, lang))}（${byCat[c].length}）</a>`).join("")}</nav>

    <section class="tstep">
      <h2>${esc(trendHead)}</h2>
      <div class="tchips">${trend.map((t) => chip(t, lang)).join("")}</div>
    </section>

    ${CATS.map((c) => `<section class="tstep tcatsec" id="cat-${c}" style="--cc:${CAT[c].col};--ccd:${CAT[c].d}">
      <h2>${esc(catLabel(c, lang))} <small>${byCat[c].length}${lang === "ja" ? "語" : " terms"}</small></h2>
      <ul class="tlist">
        ${byCat[c].map((t) => `<li><a href="${termPath(t.id, lang)}"><span class="temoji" aria-hidden="true">${EMOJI[t.id] || "⚽"}</span><b>${esc(nameOf(t, lang))}</b><i lang="${lang === "ja" ? "en" : "ja"}">${esc(subOf(t, lang))}</i><span class="tone">${esc(oneOf(t, lang))}</span></a></li>`).join("\n        ")}
      </ul>
    </section>`).join("\n")}

    ${lang === "en" ? storeLinks(lang).replace('<nav class="term-stores" aria-label="Get Pitch Dictionary">', '<nav class="term-stores" id="android-app" tabindex="-1" aria-label="Get Pitch Dictionary">') : storeLinks(lang)}
    <div class="affslot" data-aff="home" data-lang="${lang}" hidden></div>
  </article>
</main>
` + foot(lang, { enableOffline: lang === "en" });
}

/* ---------- 7) 英語トップ（ランディング） ---------- */
function enLanding() {
  const lang = "en", u = UI.en, n = TERMS.length;
  const url = abs("/en/");
  const altPath = "/?lang=ja";
  const altUrl = abs("/");
  const title = 'Football & Soccer Glossary with Animated Diagrams | Pitch Dictionary';
  const desc = `Look up ${n} football and soccer terms, from offside and xG to the half-space. See each definition on an animated tactics board. Read free on the web or try the Android app.`;
  const jsonld = [
    {
      "@context": "https://schema.org", "@type": "WebSite", name: "PITCH DICTIONARY",
      url, inLanguage: "en",
      publisher: { "@type": "Organization", name: "Koko Kikaku", url: "https://kokokikaku.com/" },
    },
    {
      "@context": "https://schema.org", "@type": "FAQPage", inLanguage: "en",
      mainEntity: [
        { "@type": "Question", name: "Is PITCH DICTIONARY free?", acceptedAnswer: { "@type": "Answer", text: `Yes. All ${n} football terms are free to read and no sign-up is required.` } },
        { "@type": "Question", name: "Are the diagrams real match footage?", acceptedAnswer: { "@type": "Answer", text: "No. Every diagram is an original tactics board drawn as an SVG animation. No match footage or photographs are used." } },
        { "@type": "Question", name: "What is a half-space in football?", acceptedAnswer: { "@type": "Answer", text: "The zone between the centre and the wing when the pitch is split into five vertical lanes. Defenders are unsure who should mark there, which is what makes it valuable." } },
        { "@type": "Question", name: "What does xG (expected goals) mean?", acceptedAnswer: { "@type": "Answer", text: "A number between 0 and 1 estimating how likely a shot was to become a goal, based on its position and situation. It judges a performance beyond the scoreline." } },
      ],
    },
    {
      "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: [{ "@type": "ListItem", position: 1, name: "PITCH DICTIONARY", item: url }],
    },
  ];
  const trend = TREND.map((id) => TERMS.find((t) => t.id === id)).filter(Boolean);

  return head({ lang, title, desc, url, altUrl, altPath, jsonld, ogType: "website" }) + `
<main class="wrap tmain tindex">
  <article class="tarticle">
    <h1>Football and soccer terms, visualized</h1>
    <p class="tlead">Half-space? Negative transition? xG? You don't have to be a football buff. Every one of the <strong>${n} terms</strong> in this glossary comes with its own <strong>animated tactics board</strong>, so you can see what the words mean instead of just reading a definition.</p>
    <p class="taltlang"><a href="${altPath}" hreflang="ja">🇯🇵 日本語版はこちら →</a></p>

    <p class="tapp"><a class="tbtn" href="${indexPath("en")}">📚 Browse all ${n} terms →</a></p>
    ${storeLinks(lang)}

    <section class="tstep">
      <h2>🔥 Trending in commentary and on social right now</h2>
      <div class="tchips">${trend.map((t) => chip(t, "en")).join("")}</div>
    </section>

    <section class="tstep">
      <h2>Four ways football gets talked about</h2>
      <ul class="seocats">
        ${CATS.map((c) => {
          const blurb = {
            live: "Words you hear while the match is on. Delay, low block, second ball, cutting inside.",
            column: "Words that fill tactics columns. Half-space, the five lanes, positional play, the false nine.",
            data: "Words for talking in numbers. xG, xA, PPDA, heat maps, possession.",
            rule: "Words that explain a decision. Offside, VAR, advantage, DOGSO.",
          }[c];
          return `<li><b>${esc(catLabel(c, "en"))}</b> — ${esc(blurb)} <a href="${indexPath("en")}#cat-${c}">${byCat[c].length} terms →</a></li>`;
        }).join("\n        ")}
      </ul>
    </section>

    <section class="tstep">
      <h2>How each term is explained</h2>
      <ol class="seocats">
        <li><b>In a nutshell</b> — one line that gets you to the idea.</li>
        <li><b>See it move</b> — an original tactics board where the players and the ball actually move.</li>
        <li><b>Why it matters</b> — what to watch for, and how commentators use the word.</li>
      </ol>
    </section>

    <section class="tstep">
      <h2>Questions people ask</h2>
      <dl class="seofaq">
        <dt>Is it free?</dt>
        <dd>Yes. All ${n} terms, no sign-up.</dd>
        <dt>Are the diagrams real match footage?</dt>
        <dd>No. Every board is an original SVG animation. No footage or photographs are used.</dd>
        <dt>Does it work offline?</dt>
        <dd>While online, open this English homepage or the <a href="/en/terms/">English glossary</a>, then open the terms you want to read later. Pages saved by your browser may be available offline. Your first visit, uncached terms, and online-only features need an internet connection.</dd>
      </dl>
    </section>

    <div class="affslot" data-aff="home" data-lang="en" hidden></div>

    <nav class="seolinks" aria-label="All term pages">
      <h2>All ${n} terms</h2>
      <div>${TERMS.map((t) => `<a href="${termPath(t.id, "en")}">${esc(shortEn(t))}</a>`).join("")}</div>
    </nav>
  </article>
</main>
` + foot("en", { showUpdates: true, enableOffline: true });
}

/* Public updates describe released Web features only; the two pages share one source. */
function updateTermLink(entry, lang) {
  if (entry.relatedTerm === undefined) return "";
  const id = entry.relatedTerm;
  if (typeof id !== "string" || !/^[a-z0-9-]+$/.test(id) || !TERMS.some(term => term.id === id)) {
    throw new Error("更新情報の関連用語が辞書に見つかりません");
  }
  const label = lang === "en" ? "Read the dictionary entry (Japanese)" : "用語ページを読む";
  return `<p><a href="${termPath(id, "ja")}" hreflang="ja">${esc(label)}</a></p>`;
}

function updatesPage(lang) {
  const en = lang === "en";
  const name = en ? "Updates" : "更新情報";
  const url = abs(en ? "/en/updates/" : "/updates/");
  const altPath = en ? "/updates/" : "/en/updates/";
  const title = en ? "Updates | PITCH DICTIONARY" : "更新情報 | ピッチの辞書";
  const desc = en ? "Released improvements to the PITCH DICTIONARY website, including search and animated tactics-board introductions." : "ピッチの辞書Web版で公開した改善の記録です。用語検索と動く戦術ボードの入口などの変更を、公開日とともに紹介します。";
  const jsonld = [{ "@context": "https://schema.org", "@type": "WebPage", name: title, url, inLanguage: lang,
    dateModified: UPDATES.modified, isPartOf: { "@type": "WebSite", name: UI[lang].brand, url: abs(homePath(lang)) } },
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: UI[lang].brand, item: abs(homePath(lang)) },
      { "@type": "ListItem", position: 2, name, item: url }] }];
  const html = head({ lang, title, desc, url, altUrl: abs(altPath), altPath, jsonld, ogType: "website", includeAds: false }) + `
<main class="wrap tmain tindex">
  <article class="tarticle">
    <nav class="crumb" aria-label="${en ? "Breadcrumb" : "パンくず"}"><a href="${homePath(lang)}">${esc(UI[lang].brand)}</a> › <span>${name}</span></nav>
    <h1>${name}</h1>
    <p class="tlead">${en ? "Changes already released on the website, listed by their release dates." : "Web版で公開した改善を、実際の公開日とともに載せています。"}</p>
    ${UPDATES.entries.map(entry => `<section class="tstep"><time datetime="${entry.date}">${entry.date}</time>
      <h2>${esc(entry[lang].title)}</h2>
      <ul>${entry[lang].items.map(item => `<li>${esc(item)}</li>`).join("\n")}</ul>${updateTermLink(entry, lang)}
    </section>`).join("\n")}
    <p class="tapp"><a class="tbtn" href="/?lang=${lang}">${en ? "Open the interactive dictionary" : "動く図解で用語を探す"}</a></p>
  </article>
</main>
` + foot(lang, { includeAffiliates: false });
  return html.replace(/[ \t]+$/gm, "");
}

/* ---------- 8) CSS ---------- */
const css = `/* 生成物: scripts/build-pages.js が作成。直接編集しない */
@import url("/pitch-watermark.css");
:root{--bg:#EAF2FF;--panel:#fff;--ink:#111C36;--muted:#46577A;--accent:#FFC01E;--accentD:#E07C00;--cyan:#1E96E0;--r:18px;
  --round:"Zen Maru Gothic","Zen Kaku Gothic New","Hiragino Maru Gothic ProN",sans-serif}
*{margin:0;padding:0;box-sizing:border-box}
html{scroll-behavior:smooth}
body{background:#1536C4;color:var(--ink);font-family:"Zen Kaku Gothic New","Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;font-size:16px;line-height:1.75;min-height:100vh;-webkit-font-smoothing:antialiased}
.wrap{max-width:1080px;margin:0 auto;padding:0 18px}
a{color:#0E6EAF}
/* header */
.th{position:sticky;top:0;z-index:50;background:linear-gradient(180deg,#FFC93A,var(--accent) 55%,var(--accentD) 165%);box-shadow:0 3px 16px rgba(10,20,50,.2)}
.th::after{content:"";display:block;height:5px;background:linear-gradient(90deg,#12203C,#12203C 14%,#FFC01E 24%,#FFD84D 50%,#FFC01E 76%,#12203C 86%,#12203C)}
.thbar{display:flex;align-items:center;gap:12px;padding:10px 18px;flex-wrap:wrap}
.tlogo{display:flex;align-items:center;gap:10px;text-decoration:none;white-space:nowrap}
.tlogo img{width:40px;height:40px;border-radius:12px;background:#1536C4;border:2px solid rgba(255,255,255,.85);object-fit:contain;padding:1px}
.tlogo b{display:block;font-family:"Dela Gothic One",var(--round);font-size:19px;color:#fff;line-height:1.1;text-shadow:-2px -2px 0 #12203C,2px -2px 0 #12203C,-2px 2px 0 #12203C,2px 2px 0 #12203C,0 -2px 0 #12203C,0 2px 0 #12203C,-2px 0 0 #12203C,2px 0 0 #12203C}
.tlogo small{display:block;color:#1B2A4A;font-size:10.5px;font-weight:700;letter-spacing:.18em;font-family:Oswald,sans-serif;margin-top:2px}
.tsearch{flex:1;min-width:180px;max-width:440px;display:flex;position:relative}
.tsearch input{width:100%;padding:10px 46px 10px 18px;border-radius:999px;background:#fff;border:2px solid rgba(20,45,95,.18);font:inherit;font-size:15px;outline:none}
.tsearch input:focus{border-color:#12203C}
.tsearch button{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:32px;height:32px;border:none;border-radius:50%;background:#12203C;color:#fff;cursor:pointer;font-size:14px}
.tlang{flex:none;font-family:Oswald,var(--round),sans-serif;font-weight:700;font-size:13px;letter-spacing:.04em;text-decoration:none;
  background:#12203C;color:#fff;border:2px solid #12203C;border-radius:999px;padding:7px 15px;white-space:nowrap;transition:filter .15s,transform .15s}
.tlang:hover{filter:brightness(1.25);transform:translateY(-1px);color:#fff}
/* main */
.tmain{padding:22px 18px 40px;display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:22px;align-items:start}
@media (max-width:900px){.tmain{grid-template-columns:1fr}}
.crumb{grid-column:1/-1;font-size:13px;color:rgba(255,255,255,.85);margin-bottom:-6px;overflow-wrap:anywhere}
.crumb a{color:#fff;font-weight:700}
.tarticle{background:var(--panel);border:2.5px solid rgba(20,40,90,.14);border-radius:22px;padding:24px 24px 26px;box-shadow:0 8px 0 rgba(20,40,90,.12),0 20px 40px rgba(0,0,0,.25);position:relative;overflow:hidden;min-width:0}
.tarticle::before{content:"";position:absolute;left:0;right:0;top:0;height:8px;background:linear-gradient(90deg,var(--cc,#FFC01E),color-mix(in srgb,var(--cc,#FFC01E) 60%,#fff))}
.tmeta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}
.tcat{font-size:12.5px;font-weight:800;color:var(--ccd,#B26A00);text-decoration:none;background:color-mix(in srgb,var(--cc,#FFC01E) 14%,#fff);border:1.5px solid color-mix(in srgb,var(--cc,#FFC01E) 45%,#fff);padding:4px 12px;border-radius:999px}
.tlvl{font-size:12.5px;font-weight:800;color:var(--accentD);background:#FFF4D6;border:1.5px solid #FFD98A;padding:4px 12px;border-radius:999px}
h1{font-family:var(--round);font-weight:900;font-size:clamp(24px,5.2vw,34px);line-height:1.3;letter-spacing:.01em;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h1 small{font-size:.5em;color:var(--muted);font-weight:700}
.temoji{display:inline-grid;place-items:center;width:1.5em;height:1.5em;border-radius:.45em;background:#fff;border:2.5px solid var(--cc,#FFC01E);box-shadow:0 3px 0 var(--cc,#FFC01E);font-size:.85em;flex:none}
.ten{font-family:Oswald,sans-serif;font-size:14px;color:var(--muted);letter-spacing:.08em;text-transform:uppercase;margin:6px 0 12px;display:flex;gap:14px;flex-wrap:wrap}
.tkana{font-family:inherit;text-transform:none;letter-spacing:0;font-size:13px}
.tlead{font-size:17px;line-height:1.85;margin-bottom:8px}
/* 言語切り替えの導線 */
.taltlang{margin:12px 0 4px;font-size:14px;font-weight:800}
.taltlang a{display:inline-block;text-decoration:none;color:#0E6EAF;background:#F1F6FF;border:2px solid rgba(30,150,224,.3);border-radius:999px;padding:7px 16px;transition:background .15s,transform .12s}
.taltlang a:hover{background:#E2EEFF;transform:translateY(-1px)}
.tstep{margin-top:26px}
.tstep h2{font-family:var(--round);font-size:16px;font-weight:900;color:#12203C;display:flex;align-items:center;gap:9px;margin-bottom:10px;padding-bottom:6px;border-bottom:2px dashed rgba(20,40,90,.14)}
.tstep h2 small{font-size:12.5px;color:var(--muted);font-weight:700}
.snum{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;background:#12203C;color:var(--accent);font-family:Oswald,sans-serif;font-size:13px;flex:none}
.tcatch{font-family:var(--round);font-size:20px;font-weight:900;line-height:1.55;color:#12203C;background:linear-gradient(180deg,#FFF8E1,#FFF1C2);border-left:6px solid var(--accent);border-radius:0 14px 14px 0;padding:14px 18px}
${vizCss}
.viz{margin-top:4px}
.vizcap{font-size:13px;color:var(--muted);text-align:center;margin-top:8px;line-height:1.65}
.term-stores{display:flex;align-items:center;justify-content:center;gap:24px;padding:12px;flex-wrap:wrap;margin:18px auto}
.term-stores a{display:inline-flex;align-items:center;min-height:48px;border-radius:7px;flex:none;font-weight:800}
.term-stores img{display:block;height:48px;width:auto}
.term-stores a:focus-visible{outline:3px solid currentColor;outline-offset:5px}
.tapp{text-align:center;margin-top:12px}
.tbtn{display:inline-block;font-weight:900;color:#12203C;text-decoration:none;font-size:14.5px;background:linear-gradient(92deg,#FFDA6A,#FFC01E);border:2px solid #12203C;padding:10px 20px;border-radius:999px;box-shadow:0 4px 0 #12203C;transition:transform .12s}
.tbtn:hover{transform:translateY(-2px)}
.why{font-size:15.5px;line-height:1.95}
.why b{color:var(--accentD)}
.usage{font-size:14.5px;color:var(--ink);background:#EAF4FF;border-left:4px solid var(--cyan);border-radius:0 10px 10px 0;padding:13px 17px;line-height:1.8;margin-top:12px}
.usage .who{font-size:12px;color:#0E6EAF;font-weight:800;letter-spacing:.06em;display:block;margin-bottom:3px}
.tchips{display:flex;flex-wrap:wrap;gap:8px}
.tchip{display:inline-flex;align-items:center;gap:6px;font-size:13.5px;font-weight:800;padding:7px 14px 7px 9px;border-radius:999px;text-decoration:none;background:#fff;color:var(--ccd,#0E6EAF);border:2px solid color-mix(in srgb,var(--cc,#1E96E0) 45%,#fff);transition:background .15s,transform .12s}
.tchip:hover{background:color-mix(in srgb,var(--cc,#1E96E0) 12%,#fff);transform:translateY(-1px)}
.tchip span{font-size:15px}
.tshare{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:26px;font-size:13.5px;font-weight:700;color:var(--muted)}
.sbtn{display:inline-block;text-decoration:none;font-weight:800;font-size:13.5px;padding:8px 16px;border-radius:999px;color:#fff;border:2px solid #12203C;box-shadow:0 3px 0 #12203C}
.sbtn.x{background:#111}.sbtn.line{background:#06C755}.sbtn.wa{background:#1FA855}.sbtn.rd{background:#FF4500}
.sbtn:hover{color:#fff}
.tpn{display:flex;justify-content:space-between;gap:12px;margin-top:22px;padding-top:16px;border-top:2px dashed rgba(20,40,90,.14);font-weight:800;font-size:14px}
.tpn a{text-decoration:none;color:#0E6EAF}
.taside{background:rgba(255,255,255,.12);border:1.5px solid rgba(255,255,255,.28);border-radius:20px;padding:18px 16px;color:#fff;position:sticky;top:96px}
.taside h2{font-family:var(--round);font-size:15px;font-weight:900;margin-bottom:12px;color:#fff}
.taside .tchip{font-size:13px;padding:6px 12px 6px 8px}
.tmore{margin-top:14px;font-size:14px;font-weight:800}.tmore a{color:#FFD84D}
/* index / landing */
.tindex{grid-template-columns:1fr}
.tjump{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 4px}
.tjump a{text-decoration:none;font-weight:800;font-size:13.5px;color:var(--ccd);background:color-mix(in srgb,var(--cc) 14%,#fff);border:2px solid color-mix(in srgb,var(--cc) 45%,#fff);padding:7px 14px;border-radius:999px}
.tcatsec{scroll-margin-top:90px}
.tcatsec h2{color:var(--ccd);border-bottom-color:color-mix(in srgb,var(--cc) 50%,#fff)}
.tlist{list-style:none;display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px}
.tlist a{display:grid;grid-template-columns:auto 1fr;grid-template-rows:auto auto;column-gap:10px;align-items:center;text-decoration:none;color:var(--ink);background:#fff;border:2px solid rgba(20,40,90,.12);border-radius:14px;padding:11px 13px;height:100%;transition:transform .12s,border-color .12s}
.tlist a:hover{transform:translateY(-2px);border-color:var(--cc)}
.tlist .temoji{grid-row:1/3;font-size:20px}
.tlist b{font-family:var(--round);font-size:15.5px;font-weight:900;line-height:1.3}
.tlist i{font-style:normal;font-family:Oswald,sans-serif;font-size:11px;color:var(--muted);letter-spacing:.06em;text-transform:uppercase;margin-left:8px}
.tlist .tone{grid-column:2;font-size:12.5px;color:#33456A;line-height:1.5}
.seocats{list-style:none;display:grid;gap:8px;padding-left:0}
.seocats li{background:#F6F9FF;border-left:4px solid var(--cyan);border-radius:0 10px 10px 0;padding:9px 14px;font-size:14px;line-height:1.75}
.seocats b{color:#12203C}
ol.seocats{counter-reset:s}
ol.seocats li{list-style:none}
.seofaq dt{font-weight:900;font-size:14.5px;margin-top:12px;color:#12203C}
.seofaq dd{font-size:14.5px;color:#33456A;margin-left:0}
.seolinks h2{margin-top:26px}
.seolinks div{display:flex;flex-wrap:wrap;gap:6px}
.seolinks a{font-size:12.5px;font-weight:700;color:#0E6EAF;text-decoration:none;background:#F1F6FF;border:1px solid rgba(30,150,224,.28);border-radius:999px;padding:4px 11px}
.seolinks a:hover{background:#E2EEFF}
/* affiliate slot（affiliates.js が描画） */
${TERM_AD_CSS}
.affslot{margin-top:26px}
.affbox{border:2px dashed rgba(20,40,90,.18);border-radius:16px;padding:14px 16px 16px;background:#FBFCFF;position:relative}
.affbox .afft{display:flex;align-items:center;gap:8px;font-family:var(--round);font-weight:900;font-size:15px;color:#12203C;margin-bottom:10px}
.affpr{font-size:10.5px;font-weight:800;letter-spacing:.08em;color:#fff;background:#6B7A99;border-radius:4px;padding:2px 6px;flex:none}
.affgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px}
.affcard{display:flex;flex-direction:column;gap:4px;text-decoration:none;color:var(--ink);background:#fff;border:2px solid rgba(20,40,90,.12);border-radius:14px;padding:12px 14px;transition:transform .12s,border-color .12s}
.affcard:hover{transform:translateY(-2px);border-color:var(--accent)}
.affcard .affbadge{font-size:11px;font-weight:800;color:var(--accentD)}
.affcard b{font-family:var(--round);font-size:15px;font-weight:900;line-height:1.35}
.affcard p{font-size:12.5px;color:#33456A;line-height:1.55}
.affcard .affbtn{margin-top:6px;align-self:flex-start;font-size:12.5px;font-weight:900;color:#12203C;background:var(--accent);border:2px solid #12203C;border-radius:999px;padding:5px 12px;box-shadow:0 2px 0 #12203C}
.affraw{display:grid;gap:10px}
.affraw>div{overflow-x:auto}
.affraw img{max-width:100%;height:auto}
.affnote{font-size:11.5px;color:var(--muted);margin-top:8px;line-height:1.7}
/* footer */
.tf{border-top:1px solid rgba(255,255,255,.2);padding:26px 0 44px;color:rgba(255,255,255,.88);font-size:13.5px;text-align:center;line-height:2}
.tfnav{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 18px;font-weight:800}
.tfnav a{color:#fff;text-decoration:none}
.tfnav a:hover{color:#FFD84D}
.tfnote{margin-top:12px;font-size:12.5px;color:rgba(255,255,255,.75)}
.tfcopy{margin-top:10px;font-size:12.5px;color:#A9BEDF}
@media (max-width:640px){
  .tarticle{padding:18px 15px 20px;border-radius:18px}
  .tmain{padding:16px 12px 30px;gap:16px}
  .tcatch{font-size:17.5px;padding:12px 14px}
  .tlist{grid-template-columns:1fr}
  .taside{position:static}
  .tsearch{order:3;flex-basis:100%;max-width:none}
  .tsearch input{font-size:16px}
}
/* ---------- 戦術ボードのアニメーション（index.html から抽出） ---------- */
${animCss}`;

/* ---------- 9) 書き出し ---------- */
function writePage(relDir, html) {
  const previous=previousMeta.get(relDir.replace(/\\/g,"/"));
  if(previous?.cssLink&&previousCss===css)html=html.replace(/<link rel="stylesheet" href="\/terms\.css\?v=[^"]+">/,previous.cssLink);
  const dir = path.join(ROOT, relDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), html);
}

// Top-page metadata edits do not change term content or its modification dates.
// A placement-only update keeps the existing content, dates, URLs and CSS intact.
if (process.argv.includes("--styles-only")) {
  fs.writeFileSync(path.join(ROOT, "terms.css"), css);
  console.log("Shared term stylesheet generated; pages and dates preserved.");
  process.exit(0);
}

if (process.argv.includes("--ad-placements-only")) {
  for (const lang of ["ja", "en"]) for (const t of TERMS) {
    const file = path.join(ROOT, lang === "ja" ? "terms" : "en/terms", t.id, "index.html");
    const previous = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const withoutAd = previous.replace(/\n    <section class="tdisplay"[\s\S]*?<\/section>/g, "");
    if (withoutAd.split("\n  </article>").length !== 2) throw new Error("用語ページの本文を特定できません: " + file);
    const updated = withoutAd.replace("\n  </article>", "\n    " + termAd(lang) + "\n  </article>");
    fs.writeFileSync(file, updated);
  }
  const cssFile = path.join(ROOT, "terms.css");
  const previousCss = fs.readFileSync(cssFile, "utf8").replace(/\r\n/g, "\n");
  const withoutAdCss = previousCss.replace(/^\.tdisplay[^\n]*\n?/gm, "");
  if (!withoutAdCss.includes(".affslot{")) throw new Error("広告用CSSの挿入位置がありません");
  fs.writeFileSync(cssFile, withoutAdCss.replace(".affslot{", TERM_AD_CSS + "\n.affslot{"));
  console.log(`✅ 日英${TERMS.length * 2}用語ページの広告枠とCSSのみを更新しました（本文・日付は保持）。`);
  process.exit(0);
}

// Ship just the progressive enhancement to existing term pages, preserving their copy and dates.
if (process.argv.includes('--pitch-board-only')) {
  let count = 0;
  const pages = new Map([
    ...['terms', 'en', 'en/terms', 'updates', 'en/updates'].map(page => [page, null]),
    ...TERMS.flatMap(term => [[`terms/${term.id}`, term.viz], [`en/terms/${term.id}`, term.viz]]),
  ]);
  for (const [page, viz] of pages) {
    const file = path.join(ROOT, page, 'index.html');
    const previous = fs.readFileSync(file, 'utf8');
    const eol = previous.includes('\r\n') ? '\r\n' : '\n';
    const links = [...interfaceLinks];
    const pitch = viz && hasPitch(previous);
    if (pitch) { links.push(pitchLoader); count++; }
    let html = previous
      .replace(/^<(?:link|script)\b[^\n]*\/pitch-(?:interface|board)\.(?:css|js)\?v=[^\n]*\r?\n/gm, '')
      .replace('</head>', `${links.join(eol)}${eol}</head>`);
    if (pitch) html = html.replace(/<div class="viz"([^>]*)>/, (match, attributes) => {
      const base = attributes.replace(/ data-pitch-board\b| data-viz-key="[^"]*"/g, '');
      return `<div class="viz"${base} data-pitch-board data-viz-key="${viz}">`;
    });
    if (html !== previous) fs.writeFileSync(file, html);
  }
  console.log(`Interface styles: ${pages.size} pages, including ${count} 3D pitch pages`);
  process.exit(0);
}

// Refresh store links on all term pages without removing other generated files.
if (process.argv.includes("--acquisition-only")) {
  fs.writeFileSync(path.join(ROOT, "terms.css"), css);
  for (const lang of ["ja", "en"]) {
    const termRoot = lang === "ja" ? "terms" : "en/terms";
    writePage(termRoot, indexPage(lang));
    for (const id of TERMS.map(t => t.id)) {
      const term = TERMS.find(item => item.id === id);
      if (!term) throw new Error("Unknown acquisition term: " + id);
      writePage(path.join(termRoot, id), termPage(term, lang));
    }
  }
  writePage("en", enLanding());
  process.exit(0);
}

// Keep the existing stylesheet version when regenerating only the English landing page.
if (process.argv.includes("--english-home-only")) {
  const file = path.join(ROOT, "en", "index.html");
  const previous = fs.readFileSync(file, "utf8");
  const cssLink = previous.match(/<link rel="stylesheet" href="\/terms\.css\?v=[^"]+">/);
  let html = enLanding();
  if (cssLink) html = html.replace(/<link rel="stylesheet" href="\/terms\.css\?v=[^"]+">/, cssLink[0]);
  writePage("en", html);
  console.log("English landing page generated; term pages and their dates preserved.");
  process.exit(0);
}

for(const generated of ["terms","en"]){
  const target=path.resolve(ROOT,generated);
  if(path.dirname(target)!==path.resolve(ROOT))throw new Error("生成先がリポジトリ外です");
  fs.rmSync(target,{recursive:true,force:true});
}

for (const lang of ["ja", "en"]) {
  for (const t of TERMS) writePage(path.join(lang === "ja" ? "terms" : "en/terms", t.id), termPage(t, lang));
  writePage(lang === "ja" ? "terms" : "en/terms", indexPage(lang));
}
writePage("en", enLanding());
writePage("updates", updatesPage("ja"));
writePage("en/updates", updatesPage("en"));
fs.writeFileSync(path.join(ROOT, "terms.css"), css);

/* index.html の内部リンク一覧を静的に埋め込む（JSを実行しないクローラー対策） */
{
  const file = path.join(ROOT, "index.html");
  const raw = fs.readFileSync(file, "utf8");
  const open = '<div id="seolinklist">';
  const i = raw.indexOf(open);
  if (i < 0) {
    console.warn("⚠ index.html に #seolinklist が見つからないため、内部リンクの埋め込みをスキップしました");
  } else {
    const j = raw.indexOf("</div>", i);
    const links = TERMS.map((t) => `<a href="${termPath(t.id, "ja")}">${esc(shortJa(t))}</a>`).join("");
    const next = raw.slice(0, i + open.length) + links + raw.slice(j);
    if (next !== raw) fs.writeFileSync(file, next);
  }
}

const urls = [
  { loc: abs("/"), lastmod:pageDate("/"), changefreq: "weekly", priority: "1.0" },
  { loc: abs("/en/"), lastmod:pageDate("/en/"), changefreq: "weekly", priority: "0.9" },
  { loc: abs("/terms/"), lastmod:pageDate("/terms/"), changefreq: "weekly", priority: "0.9" },
  { loc: abs("/en/terms/"), lastmod:pageDate("/en/terms/"), changefreq: "weekly", priority: "0.8" },
];
for (const lang of ["ja", "en"]) {
  for (const t of TERMS) {
    urls.push({
      loc: abs(termPath(t.id, lang)), lastmod:termModified(t.id,lang), changefreq: "monthly",
      priority: TREND.includes(t.id) ? (lang === "ja" ? "0.8" : "0.7") : (lang === "ja" ? "0.7" : "0.6"),
    });
  }
}
urls.push({ loc: abs("/privacy.html"), lastmod:pageDate("/privacy.html"), changefreq: "yearly", priority: "0.2" });
urls.push({ loc: abs("/updates/"), lastmod: UPDATES.modified, changefreq: "monthly", priority: "0.3" });
urls.push({ loc: abs("/en/updates/"), lastmod: UPDATES.modified, changefreq: "monthly", priority: "0.3" });

fs.writeFileSync(path.join(ROOT, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n` +
  urls.map((u) => `  <url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`).join("\n") +
  `\n</urlset>\n`);

/* ---------- llms.txt（AIアシスタント向けのサイト案内） ----------
   ChatGPT などからの流入があるので、どのURLに何があるかを平文でまとめて渡す。
   英語を先に置き、日本語の一覧は後ろに付ける。 */
const llmsLine = (t, lang) => `- [${shortOf(t, lang)}](${abs(termPath(t.id, lang))}): ${oneOf(t, lang)}`;
fs.writeFileSync(path.join(ROOT, "llms.txt"), [
  "# PITCH DICTIONARY (ピッチの辞書)",
  "",
  `> A beginner-friendly visual glossary of ${TERMS.length} football (soccer) terms. Every term has an original animated tactics board, a one-line definition, why it matters, and how commentators use it. Available in English and Japanese. Free, no sign-up.`,
  "",
  "- English home: " + abs("/en/"),
  "- All English terms: " + abs("/en/terms/"),
  "- Japanese home (日本語): " + abs("/"),
  "- Website updates (English): " + abs("/en/updates/"),
  "- Web版の更新情報 (日本語): " + abs("/updates/"),
  "- Privacy policy: " + abs("/privacy.html"),
  "- Publisher: Koko Kikaku (ここ企画), Kyoto, Japan — https://kokokikaku.com/",
  "",
  "## Terms (English)",
  "",
  ...TERMS.map((t) => llmsLine(t, "en")),
  "",
  "## 用語（日本語）",
  "",
  ...TERMS.map((t) => llmsLine(t, "ja")),
  "",
].join("\n"));

console.log(`✅ 日本語 ${TERMS.length + 2} ページ / 英語 ${TERMS.length + 3} ページ / terms.css / sitemap.xml（${urls.length} URL）/ llms.txt を生成しました。lastmod=${lastmod}`);

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const {test} = require('node:test');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/\r\n/g,'\n');
const start = source.indexOf('<script>\n/* ================= SVG 戦術ボード部品');
const main = source.slice(start + 8, source.indexOf('</script>', start));
function stubNode(){
  const fn=()=>proxy;
  const proxy=new Proxy(fn,{get(_,key){
    if(typeof key==='symbol')return key===Symbol.toPrimitive?()=> '':undefined;
    if(key==='then')return undefined;
    if(key==='length')return 0;
    if(key==='toString'||key==='valueOf')return ()=>'';
    if(key==='matches')return false;
    return proxy;
  },set(){return true;},apply(){return proxy;}});
  return proxy;
}
const stub=stubNode();
const context=vm.createContext({window:stub,document:stub,navigator:stub,localStorage:stub,history:stub,
  location:{hash:'',pathname:'/',search:''},matchMedia:()=>({matches:false}),setTimeout:()=>0,
  clearTimeout(){},requestAnimationFrame:()=>0,prompt:()=>'',alert(){},console,gtag(){},dataLayer:[],
  encodeURIComponent,decodeURIComponent,URLSearchParams});
vm.runInContext(main,context,{timeout:3000});
const api=vm.runInContext('({TERMS,matchingTerms,shortTermName})',context);
const find=q=>Array.from(api.matchingTerms(q),t=>t.id);
const jsonld=html=>[...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m=>JSON.parse(m[1]));

test('Japanese question and soccer qualifier resolve to the intended term',()=>{
  for(const query of ['ワンツーとは','サッカー ワンツーとは','サッカーワンツーの意味','壁パス'])assert.equal(find(query)[0],'wallpass');
});
test('width, case, kana and multiple search words are supported',()=>{
  for(const query of ['ｘＧ','Ｘｇ','xG meaning'])assert.equal(find(query)[0],'xg');
  assert.equal(find('ﾊｲﾌﾟﾚｽ')[0],'press');
  assert.equal(find('わんつー 壁パス')[0],'wallpass');
});
test('a matching name wins over a mention inside another definition',()=>{
  assert.equal(find('ハイプレス')[0],'press');
  assert.equal(find('what is one two?')[0],'wallpass');
});
test('unmatched user input stays unmatched and term labels never become empty',()=>{
  assert.equal(find('<script>alert(1)</script>').length,0);
  assert.equal(api.shortTermName(api.TERMS.find(t=>t.id==='arrow')),'攻守の矢印');
  assert.equal(api.TERMS.length,118);
  for(const term of api.TERMS)assert.ok(api.shortTermName(term).trim());
});
test('all generated term pages preserve canonical/hreflang, readable definitions and same-origin search',()=>{
  for(const lang of ['ja','en'])for(const term of api.TERMS){
    const relative=(lang==='ja'?'terms/':'en/terms/')+term.id+'/index.html';
    const html=fs.readFileSync(path.join(root,relative),'utf8');
    const url='https://pitch.kokokikaku.com/'+relative.replace('index.html','');
    assert.ok(html.includes('<link rel="canonical" href="'+url+'">'),relative);
    assert.ok(html.includes('hreflang="ja"')&&html.includes('hreflang="en"'),relative);
    assert.ok(html.includes("form-action 'self'"),relative);
    assert.ok(/<form class="tsearch" action="\/" method="get"/.test(html),relative);
    assert.ok(!/<title>とは/.test(html),relative);
    const objects=jsonld(html),defined=objects.find(o=>o['@type']==='DefinedTerm');
    assert.ok(defined.name&&defined.description&&defined.url===url,relative);
    assert.ok(html.includes('<p class="tlead">'),relative);
    const before=execFileSync('git',['show','origin/main:'+relative],{cwd:root,encoding:'utf8'});
    const oldDate=jsonld(before).find(o=>o['@type']==='Article').dateModified;
    const newDate=objects.find(o=>o['@type']==='Article').dateModified;
    if(lang==='ja'&&['arrow','wallpass'].includes(term.id))assert.equal(newDate,'2026-11-11');
    else if(lang==='ja'&&term.id==='nearfar')assert.equal(newDate,'2026-11-24');
    else if(term.id==='dogso')assert.equal(newDate,'2026-12-07');
    else if(lang==='ja'&&Object.hasOwn(require('./reading-examples.json'),term.id))assert.equal(newDate,'2026-12-26');
    else if(['physcontact','gegen'].includes(term.id))assert.equal(newDate,'2026-12-15');
    else assert.equal(newDate,oldDate,'unrelated content date changed: '+relative);
  }
});
test('home FAQ structured answers are also visible, and introductory links exist without JS',()=>{
  const body=source.slice(source.indexOf('<body'));
  for(const q of jsonld(source).find(o=>o['@type']==='FAQPage').mainEntity){
    assert.ok(body.includes(q.name),q.name);
    assert.ok(q.acceptedAnswer.text.trim());
  }
  assert.ok(source.includes('aria-label="サッカー用語を検索"'));
  for(const id of ['offside','press','buildup','negatrans','xg','wallpass'])assert.ok(source.match(/<nav class="watchterms"[\s\S]*?<\/nav>/)[0].includes('/terms/'+id+'/'));
  assert.ok(body.includes('まだ保存されていないページは通信が必要'));
});
test('sitemap keeps all 243 canonical pages and matches the published privacy update date',()=>{
  const sitemap=fs.readFileSync(path.join(root,'sitemap.xml'),'utf8');
  assert.equal([...sitemap.matchAll(/<url>/g)].length,243);
  const privacyDate=sitemap.match(/<loc>https:\/\/pitch.kokokikaku.com\/privacy.html<\/loc><lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/);
  assert.ok(privacyDate);
  const policy=fs.readFileSync(path.join(root,'privacy.html'),'utf8');
  const dates=[...policy.matchAll(/<time datetime="(\d{4}-\d{2}-\d{2})"/g)].map(match=>match[1]);
  assert.deepEqual(dates,[privacyDate[1],privacyDate[1]]);
});

test('contact and counter-pressing keep the rule and the tactical examples distinct in both languages',()=>{
  const cases=[
    ['physcontact','フィジカルコンタクトとは','theifab.com/laws/latest/fouls-and-misconduct/',/不用意なチャージは反則/,/careless charge is a foul/],
    ['gegen','ゲーゲンプレスとは','fifatrainingcentre.com/',/パスの通り道をふさぐ/,/close off passing lanes/],
  ];
  for (const [id,query,ref,jaCaption,enCaption] of cases) {
    assert.equal(find(query)[0],id);
    for(const lang of ['ja','en']){
      const relative=(lang==='ja'?'terms/':'en/terms/')+id+'/index.html';
      const html=fs.readFileSync(path.join(root,relative),'utf8');
      const diagram=html.match(/data-viz-key="[^"]+">\s*(<svg[^>]+>[\s\S]*?<\/svg>)/)[1];
      assert.match(diagram,lang==='ja'?jaCaption:enCaption);
      assert.ok(html.match(/<p class="why">([\s\S]*?)<\/p>/)[1].includes(ref));
      assert.doesNotMatch(html,/肩と肩＝正当|肩同士のチャージは正当|背後から＝ファウル|Shoulder to shoulder = fair|from behind = foul|5秒以内に全員|within 5 seconds mob/i);
    }
  }
});

test('13 match examples link to relevant Japanese entries without changing the English terms',()=>{
  const refs=require('./reading-examples.json');
  assert.equal(Object.keys(refs).length,13);
  for (const [id,ex] of Object.entries(refs)){
    const read=rel=>fs.readFileSync(path.join(root,rel,'index.html'),'utf8');
    const html=read('terms/'+id);
    const examples=html.match(/<section class="tstep reading-example">[\s\S]*?<\/section>/g);
    assert.equal(examples?.length,1,id);
    assert.ok(examples[0].includes(ex.heading));
    assert.ok(examples[0].includes('<a href="/terms/'+ex.id+'/">'+ex.link+'</a>'));
    assert.notEqual(id,ex.id);
    assert.ok(read('terms/'+ex.id).includes('<h1>'));
    assert.ok(!read('en/terms/'+id).includes('reading-example'));
    assert.ok(html.indexOf('reading-example')>html.indexOf('class="viz"'));
  }
});

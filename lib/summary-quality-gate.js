const {unfinishedClaim}=require('./team-evidence');
const {warnDepthShape}=require('./publisher');

const HANGUL=/[ᄀ-ᇿ㄰-㆏가-힣]/;
const MAX_BULLET_LEVEL=4;
// Keep these exceptions closed: labels must be standalone, and a product name may only
// end at punctuation/space or one of the listed Korean particles.
const PRODUCT_NAME_CTS_WLAN=/(?<![\p{L}\p{N}_\-\p{Cf}\p{Default_Ignorable_Code_Point}])제품명[ \t]+CTS-WLAN(?=$|[ \t.,!?;:，。！？；：)\]}>”’"'…]|(?:으로|에서|에게|께서|까지|부터|처럼|보다|과|와|은|는|이|가|을|를|의|에|로|도|만)(?=$|[ \t.,!?;:，。！？；：)\]}>”’"'…]))/gu;
const ORDER_CODE_CTS_WLAN=/(?<![\p{L}\p{N}_\-\p{Cf}\p{Default_Ignorable_Code_Point}])발주[ \t]*코드[ \t]+CTS-WLAN(?=-[A-Za-z0-9]{4}-[A-Za-z0-9]{2}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}(?=$|[ \t.,!?;:，。！？；：)\]}>”’"'…]|(?:으로|에서|에게|께서|까지|부터|처럼|보다|과|와|은|는|이|가|을|를|의|에|로|도|만)(?=$|[ \t.,!?;:，。！？；：)\]}>”’"'…])))/gu;

// Language and structure block the summary (issue #130); volume is advisory only (issue #57).
function evaluateSummaryQuality(content,config) {
  const headings=new Map();
  for(const category of Object.values(config.categories||{})) {
    if(!headings.has(category.parent)) headings.set(category.parent,new Set());
    if(category.label) headings.get(category.parent).add(category.label);
  }
  const blocking=[];
  const perSubcategory={};
  const indents=[];
  let contentBullets=0;
  let canonicalHeadings=0;
  let parent=null;
  let subcategory=null;
  const team=config.env.reportAudience==='team';
  // HTML comments are never rendered; blank them out, keeping newlines so line numbers stay stable.
  const rendered=String(content).replace(/<!--[\s\S]*?-->/g,comment=>comment.replace(/[^\n]/g,''));
  rendered.split('\n').forEach((line,index)=>{
    const text=line.trim();
    if(!text||text===config.env.sectionHeader||/^\*작성:.*\*$/.test(text)||/^-{3,}$/.test(text)) return;
    const bullet=line.match(/^(\s*)[-*+]\s+(.*)$/);
    if(bullet) {
      while(indents.length&&indents.at(-1)>=bullet[1].length) indents.pop();
      indents.push(bullet[1].length);
      const item=bullet[2].trim();
      if(indents.length===1) {
        parent=headings.has(item)?item:null;
        subcategory=parent&&!headings.get(parent).size?parent:null;
        if(parent) {
          canonicalHeadings++;
          return;
        }
      }
      if(indents.length===2&&parent&&headings.get(parent).has(item)) {
        subcategory=`${parent} > ${item}`;
        return;
      }
      contentBullets++;
      if(subcategory) perSubcategory[subcategory]=(perSubcategory[subcategory]||0)+1;
      if(indents.length>MAX_BULLET_LEVEL) blocking.push({code:'bullet_too_deep',line:index+1});
    }
    // Only rendered text counts: tags and their attributes, image alt text, link targets and wiki-link
    // targets are hidden, and a short leading label such as "변경:" or "↳ 목적:" is Korean even when
    // its content is not.
    const visibleBody=text.replace(/^[-*+]\s+/,'')
      .replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\]\([^)]*\)/g,']')
      .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g,'$1').replace(/<[^>]*>/g,'')
    const body=visibleBody.replace(/^(?:↳\s*)?[^:：]{1,20}[:：]\s*/,'');
    if(!HANGUL.test(body)) blocking.push({code:'non_korean_line',line:index+1});
    if(team) {
      if (visibleBody.includes('〔검토용')) blocking.push({code:'review_label_leak',line:index+1});
      if (/(?:경고|오류|실패|초과|누락|장애)\s*(?:와|과|및|그리고|또는|혹은|[\p{P}\p{S}])[^.!?。！？;\d]{0,32}(?:경고|오류|실패|초과|누락|장애)[이가은는]?\s*0\s*건/u.test(body)) {
        blocking.push({code:'combined_zero_count',line:index+1});
      }
      if (unfinishedClaim(body)) {
        blocking.push({code:'unfinished_claim',line:index+1});
      }
      const identifierBody=visibleBody.replace(/(^|[^A-Za-z0-9_-])Ed25519(?![A-Za-z0-9_-])/g,'$1')
        .replace(PRODUCT_NAME_CTS_WLAN,match=>match.replace('CTS-WLAN',''))
        .replace(ORDER_CODE_CTS_WLAN,match=>match.replace('CTS-WLAN',''));
      if(/`|\b(?:sha(?:256)?|hash|srcversion)\b|(?:\/(?:home|usr|opt)\/|\b(?:src|lib|dist|test|scripts)\/)[\w./-]+/i.test(visibleBody)
        ||/\b[A-Za-z_]\w*\s*\(\s*\)|\b[\w.-]+\.(?:c|h|cpp|hpp|js|py|sh|ko|json|ya?ml|toml|md)\b|\b(?:git|node|python3?|bash|bitbake|pytest|curl|systemctl|jq)\s+[A-Za-z_-][\w/-]*/i.test(visibleBody)
        ||/\bEd25519(?=[_-])/.test(visibleBody)
        ||/\b(?:ChangeIp(?:Address)?|Reset(?:Notice)?|journal|cts-wlan|KeepAlive|depth\d+|freeform)\b/i.test(identifierBody)
        ||/\b(?=[0-9a-f]{7,64}\b)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/i.test(identifierBody)) {
        blocking.push({code:'implementation_identifier',line:index+1});
      }
      if(/(?:습니다|입니다|했다|하였다|되었다|한다|된다|이다|있다|없다)[.!?]?\s*$/.test(body)) blocking.push({code:'report_sentence_ending',line:index+1});
      if(/[가-힣][.!?]\s*\S/.test(body)) blocking.push({code:'multiple_sentences_per_line',line:index+1});
    }
  });
  if(team) {
    const highlights=[...rendered.matchAll(/<u\b[^>]*>/gi)].length;
    const policy=config.reportFilter?.leaderHighlight;
    if(highlights&&policy?.enabled===false) blocking.push({code:'highlight_disabled'});
    if(policy?.maxLines>0&&highlights>policy.maxLines) blocking.push({code:'highlight_limit_exceeded'});
  }
  if(!canonicalHeadings) blocking.push({code:'missing_canonical_heading'});
  if(!contentBullets) blocking.push({code:'no_content_bullets'});
  const shape=warnDepthShape(content,config,()=>{});
  const busiest=Object.entries(perSubcategory).sort((left,right)=>right[1]-left[1])[0];
  return {blocking,advisory:{totalBullets:shape.bulletCount,contentBullets,
    advisoryMaxBullets:shape.advisoryMaxBullets,exceedsAdvisoryMax:shape.exceeded,
    maxBulletsPerSubcategory:busiest?{subcategory:busiest[0],bullets:busiest[1]}:null}};
}

module.exports={evaluateSummaryQuality};

'use strict';
const { cleanText, nextProps } = require('./index.cjs');
const PARSERS=Object.freeze(['kr36','chinastarmarket','zhangtongshe','gzwsh','pedaily','cls']);
const LIMITS=Object.freeze({list:1048576,detail:2097152,content:8000});
function decode(input,kind='list',encoding='utf-8') {
  if(!Object.hasOwn(LIMITS,kind)||!['list','detail'].includes(kind))throw Error('RESPONSE_KIND_INVALID');
  const bytes=Buffer.isBuffer(input)?input:Buffer.from(typeof input==='string'?input:'');
  if(bytes.length>LIMITS[kind])throw Error('RESPONSE_CAP');
  if(!['utf-8','utf8','gbk','gb2312','gb18030'].includes(encoding.toLowerCase()))throw Error('ENCODING_UNSUPPORTED');
  try{return new TextDecoder(/^gb/.test(encoding)?'gb18030':'utf-8',{fatal:true}).decode(bytes);}catch{throw Error('ENCODING_INVALID');}
}
function dateValue(value) {
  if(typeof value==='number'||/^\d{10,13}$/.test(String(value||''))){const n=Number(value);if(!Number.isFinite(n))return '';try{return new Date(n<1e12?n*1000:n).toISOString();}catch{return '';}}
  if(typeof value!=='string')return '';
  const m=value.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);if(!m)return '';
  const [y,mo,d]=m.slice(1).map(Number),dt=new Date(Date.UTC(y,mo-1,d));
  return dt.getUTCFullYear()===y&&dt.getUTCMonth()===mo-1&&dt.getUTCDate()===d?`${m[1]}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`:'';
}
function articleURL(value,source) {
  if(typeof value!=='string'||value.length>2048)return '';
  try {const u=new URL(value.replaceAll('&amp;','&'),source.listEndpoint);
    if(u.protocol!=='https:'||u.host!==source.host||u.username||u.password)return '';
    u.hash=''; if(/\.(?:jpg|jpeg|png|gif|webp|svg|pdf|docx?|mp4|zip)$/i.test(u.pathname)||/\/(?:api|login|account|users|search|statics)(?:\/|$)/i.test(u.pathname))return '';
    const ok=({kr36:/^\/(?:p|newsflashes)\/\d+\/?$/,chinastarmarket:/^\/(?:detail|article|news)\/\d+\/?$/,cls:/^\/detail\/\d+\/?$/,pedaily:/^\/\d{6}\/\d+\.shtml$/,zhangtongshe:/^\/news\/detail\/?$/,gzwsh:/\.(?:s?html?)$/i})[source.parserId];
    if(!ok?.test(u.pathname)||/\/(?:index|list)(?:_\d+)?\./i.test(u.pathname))return '';
    if(source.parserId==='zhangtongshe'&&!/^[a-zA-Z0-9_-]+$/.test(u.searchParams.get('id')||''))return '';
    return u.href;
  } catch{return '';}
}
function list(input,source,encoding='utf-8') {
  if(!PARSERS.includes(source.parserId))throw Error('PARSER_UNKNOWN');
  const html=decode(input,'list',encoding),items=[],seen=new Set();
  const push=(title,url,date)=>{title=cleanText(title);url=articleURL(url,source);if(!url||seen.has(url)||title.length<8||title.length>200||items.length>=Math.min(source.maxItems||15,90))return;seen.add(url);items.push({title,url,date:dateValue(date)});};
  if(source.parserId==='zhangtongshe') {try{const data=JSON.parse(html);if(data.success!==true||!Array.isArray(data.result?.records))return [];for(const r of data.result.records)if(r.id)push(r.newsTitle,'/news/detail?id='+encodeURIComponent(r.id),r.publishTime||r.createTime);}catch{}return items;}
  const p=nextProps(html),candidates=[p.newsflashList?.data?.items,p.newsflashList?.items,p.articleList?.data?.items,p.articleList?.items,p.feedList?.data?.items,p.feedList?.items,p.newsList?.data,p.newsList?.list,p.articleList?.data,p.list?.data,p.data?.list,p.telegraphList,p.data?.items,p.items];
  for(const rows of candidates)if(Array.isArray(rows))for(const a of rows){const id=a.id||a.entity_id||a.newsId;push(a.title||a.entity_name||a.name,a.url||a.link||(id?'/'+(source.parserId==='kr36'?'p':'detail')+'/'+id:''),a.published_at||a.publish_time||a.publishTime||a.ctime||a.date);}
  if(items.length)return items;
  for(const m of html.matchAll(/<a\b([^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)){
    const title=cleanText(m[3])||m[1].match(/\btitle\s*=\s*["']([^"']+)/i)?.[1]||'';
    const after=html.slice(m.index+m[0].length,m.index+m[0].length+180).split(/<a\b/i)[0];
    const before=html.slice(Math.max(0,m.index-100),m.index).split(/<\/a>/i).at(-1);
    push(title,m[2],m[0]+' '+after+' '+before);
  }
  return items;
}
function bodyBlock(html){
  const selectors=/\b(?:TRS_Editor|article_content|content_text|con_text|zwgk_cont|news_cont|main_content|article-content|article-body|article-detail|content-area|news-content|content|zoom)\b/i;
  for(const m of html.matchAll(/<(article|div)\b([^>]*)>/gi)){
    if(m[1].toLowerCase()!=='article'&&!selectors.test(m[2].match(/(?:class|id)\s*=\s*["']([^"']+)["']/i)?.[1]||''))continue;
    const re=new RegExp('<\\/?'+m[1]+'\\b[^>]*>','gi');re.lastIndex=m.index+m[0].length;let depth=1,tag;
    while((tag=re.exec(html))){depth+=tag[0][1]==='/'?-1:1;if(depth===0){const body=html.slice(m.index+m[0].length,tag.index);if(cleanText(body).length>=100)return body;break;}}
  }
  return '';
}
function detail(input,item,source,encoding='utf-8') {
  if(!PARSERS.includes(source.parserId))throw Error('PARSER_UNKNOWN');const html=decode(input,'detail',encoding);if(!html.trim())return null;
  const p=nextProps(html);let a=p.articleDetail||p.detail||p.data||p;
  if(source.parserId==='zhangtongshe'){try{const j=JSON.parse(html);a=j.success===true?j.result||{}:{};}catch{}}
  let body=typeof a.content==='string'?a.content:typeof a.body==='string'?a.body:typeof a.text==='string'?a.text:bodyBlock(html);
  const content=cleanText(body).slice(0,LIMITS.content);if(content.length<100)return null;
  const title=cleanText(a.title||a.newsTitle||html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]||item.title);
  let date=dateValue(a.publishTime||a.published_at||a.ctime||a.date);
  for(const m of html.matchAll(/<meta\b[^>]*>/gi))if(/(?:name|property)=["'](?:publishdate|pubdate|date|article:published_time|datepublished)["']/i.test(m[0]))date ||= dateValue(m[0].match(/content=["']([^"']+)/i)?.[1]);
  date ||= dateValue(html.match(/<time\b[^>]*datetime=["']([^"']+)/i)?.[1])||dateValue(item.date);
  return title.length>=8?{title,content,url:item.url,date}:null;
}
module.exports={PARSERS,LIMITS,decode,dateValue,articleURL,list,detail};

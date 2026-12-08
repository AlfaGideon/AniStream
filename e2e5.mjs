import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
async function scenario(name, fetchImpl){
  const dom=new JSDOM('<!doctype html><div id="app"></div>',{url:'https://localhost/',runScripts:'outside-only',pretendToBeVisual:true});
  const {window}=dom;
  const wasm=readFileSync('/tmp/checkbuild/app.wasm');
  window.fetch=(url)=>{const href=decodeURIComponent(String(url));
    if(href.includes('.wasm'))return Promise.resolve({ok:true,status:200,arrayBuffer:async()=>wasm.buffer.slice(wasm.byteOffset,wasm.byteOffset+wasm.byteLength)});
    return fetchImpl(href);};
  window.TextEncoder=TextEncoder;window.TextDecoder=TextDecoder;window.WebAssembly=WebAssembly;
  for(const k of ['window','document','localStorage','HTMLElement','Element','CustomEvent','MouseEvent','Node','getComputedStyle','TextEncoder','TextDecoder','WebAssembly','HTMLImageElement'])
    Object.defineProperty(globalThis,k,{value:k==='window'?window:window[k],configurable:true,writable:true});
  globalThis.fetch=window.fetch;globalThis.AbortController=window.AbortController;
  window.HTMLMediaElement.prototype.play=()=>Promise.resolve();
  window.HTMLMediaElement.prototype.pause=()=>{};window.HTMLMediaElement.prototype.load=()=>{};
  window.HTMLMediaElement.prototype.canPlayType=()=>'';
  window.HTMLElement.prototype.scrollTo=()=>{};window.scrollTo=()=>{};
  window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
  window.eval(readFileSync('/tmp/checkbuild/app.js','utf8').replace(/await Promise\.resolve\(\)\.then\(\(\) => hls\)/g,'await Promise.resolve({ default: window.__FakeHls })'));
  window.__FakeHls=class{static isSupported(){return true;}static Events={};static ErrorTypes={};};
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  await wait(5000);
  const doc=window.document;
  const cards=[...new Set([...doc.querySelectorAll('[data-open]')].map(b=>b.dataset.open))];
  const empty=Boolean(doc.querySelector('.empty-state'));
  console.log(`${name}: cards=${cards.length} emptyState=${empty} sample=${cards.slice(0,3).join(',')||'-'}`);
  return {window,doc,cards};
}
const json=p=>Promise.resolve({ok:true,status:200,json:async()=>p});
// A: everything blocked (RU mobile network)
await scenario('all sources blocked', ()=>Promise.reject(new TypeError('Failed to fetch')));
// B: only AniLibria latest works, search returns nothing
await scenario('only AniLibria latest', href=>{
  if(href.includes('/anime/releases/latest'))return json([{id:10338,name:{main:'Я перевоплотился в гоблина, вопросы есть?'},year:2026,type:{value:'TV'},episodes:[{ordinal:1,hls_720:'https://c/1.m3u8'}]}]);
  if(href.includes('/app/search/releases'))return json([]);
  if(/\/anime\/releases\/\d+/.test(href))return json({id:10338,name:{main:'Я перевоплотился в гоблина, вопросы есть?'},year:2026,type:{value:'TV'},episodes:[{ordinal:1,hls_720:'https://c/1.m3u8'}]});
  return Promise.reject(new TypeError('Failed to fetch'));
});
// C: nothing playable anywhere, only metadata
await scenario('metadata only, no playback', href=>{
  if(href.includes('graphql.anilist.co'))return json({data:{Page:{pageInfo:{hasNextPage:false},media:[{id:1,idMal:1,type:'ANIME',format:'TV',siteUrl:'https://anilist.co/anime/1',title:{userPreferred:'Test'},coverImage:{extraLarge:'https://i/c.jpg'},averageScore:80,seasonYear:2020,episodes:12,genres:['Action'],trailer:null,relations:{edges:[]},streamingEpisodes:[],externalLinks:[]}]}}});
  if(href.includes('api.jikan.moe'))return json({data:[],pagination:{has_next_page:false}});
  if(href.includes('kitsu.io'))return json({data:[],included:[],links:{}});
  if(href.includes('anilibria.top'))return json([]);
  return Promise.reject(new TypeError('Failed to fetch'));
});

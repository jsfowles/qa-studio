// Local read-only relay for a protected preview. Credentials stay in memory.
import {createServer} from 'node:http';
import {readFile,unlink} from 'node:fs/promises';
const configPath=process.argv[2];
const {share,url,port=4324,frameOrigin}=JSON.parse(await readFile(configPath,'utf8'));
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Use a valid local preview port.');
const frame=frameOrigin?new URL(frameOrigin):null;
if(frame&&(frame.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(frame.hostname)))throw new Error('Prototype framing is limited to a loopback dashboard.');
await unlink(configPath);
const source=new URL(url||share),cookies=new Map();
function remember(response){for(const value of response.headers.getSetCookie()){const pair=value.split(';',1)[0],i=pair.indexOf('=');cookies.set(pair.slice(0,i),pair.slice(i+1));}}
function cookie(){return [...cookies].map(([k,v])=>`${k}=${v}`).join('; ');}
let next=source;
for(let i=0;i<6;i++){
 const response=await fetch(next,{redirect:'manual',headers:{Cookie:cookie()}});remember(response);
 if(response.status>=300&&response.status<400){const dest=new URL(response.headers.get('location'),next);if(dest.origin!==source.origin)throw new Error('Preview access did not stay on the expected host.');next=dest;continue;}
 if(response.status!==200)throw new Error('Preview access failed.');
 break;
}
const origin=source.origin;
const inject='<script>window.QAStudio={pagePath:location.pathname,destroy(){}};</script><script defer src="http://127.0.0.1:4318/dist/playback/qa-playback.js"></script>';
const server=createServer(async(req,res)=>{
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);res.end('This preview relay is read-only.');return;}
 try{
  const incoming=new URL(req.url,`http://127.0.0.1:${port}`);
  const url=new URL(incoming.pathname+incoming.search,origin);url.searchParams.delete('qaPlayback');url.searchParams.delete('_vercel_share');
  const response=await fetch(url,{method:req.method,redirect:'manual',headers:{Cookie:cookie()}});remember(response);
  if(response.status>=300&&response.status<400){
   const dest=new URL(response.headers.get('location'),origin);
   if(dest.origin!==origin)throw new Error('The deployed preview requires renewed access.');
   res.writeHead(response.status,{Location:dest.pathname+dest.search});res.end();return;
  }
  const headers={};
  for(const [key,value]of response.headers)if(!['set-cookie','content-encoding','content-length','transfer-encoding','connection'].includes(key))headers[key]=value;
  headers['cache-control']='private, no-store';
  // Only the relayed HTML copy can be framed by the configured local dashboard.
  // The upstream site's protection and all other CSP directives stay unchanged.
  if(frame&&(headers['content-type']||'').includes('text/html')){
   delete headers['x-frame-options'];
   const rules=(headers['content-security-policy']||'').split(';').map(s=>s.trim()).filter(s=>s&&!/^frame-ancestors(?:\s|$)/i.test(s));
   rules.push(`frame-ancestors ${frame.origin}`);
   headers['content-security-policy']=rules.join('; ');
  }
  let body=Buffer.from(await response.arrayBuffer());
  if((headers['content-type']||'').includes('text/html')&&response.status===200)body=Buffer.from(body.toString().replace(/<head([^>]*)>/i,`<head$1>${inject}`));
  res.writeHead(response.status,headers);res.end(req.method==='HEAD'?undefined:body);
 }catch{res.writeHead(502,{'Content-Type':'text/plain','Cache-Control':'no-store'});res.end('The hosted preview could not be loaded. Reload the review after preview access is restored.');}
});
server.listen(port,'127.0.0.1',()=>console.log(`Hosted preview relay: http://127.0.0.1:${port}/`));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>process.exit(0)));

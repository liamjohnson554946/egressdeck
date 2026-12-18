import http from "node:http";
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir, chmod, unlink } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { normalize } from "./src/config.mjs";
import { buildScript, collectSecretValues, probeScript, redactSecrets, sshArgs } from "./src/remote.mjs";
const scrypt = promisify(scryptCallback);
const port = Number(process.env.PORT || 8780);
const localMode = process.env.PANEL_LOCAL_DEPLOY === "1";
if (localMode && (typeof process.getuid !== "function" || process.getuid() !== 0)) throw new Error("本机部署模式必须以 root 运行");
const dataDir = process.env.PANEL_DATA_DIR || path.join(os.homedir(), ".proxy-egress-panel");
const authFile = path.join(dataDir, "auth.json");
const appDir = path.dirname(fileURLToPath(import.meta.url));
const uiFile = path.join(appDir, "public", "index.html");
const sessions = new Map(); const jobs = new Map(); const attempts = new Map(); let runningJob = null; let auth = null; let setupInProgress = false;
const MAX_BODY_BYTES = 1_000_000;
const MAX_JOB_LINES = 600;
const MAX_JOB_LINE_CHARS = 4_000;
const MAX_JOB_LOG_BYTES = 256 * 1024;
const MAX_PROCESS_LINE_BYTES = 64 * 1024;
const configuredJobTimeout = Number(process.env.PANEL_JOB_TIMEOUT_MS);
const JOB_TIMEOUT_MS = Number.isFinite(configuredJobTimeout) && configuredJobTimeout > 0 ? configuredJobTimeout : 15 * 60 * 1000;
await mkdir(dataDir, { recursive: true, mode: 0o700 }); await chmod(dataDir, 0o700);
try { const stored = JSON.parse(await readFile(authFile, "utf8")); if (!stored || typeof stored !== "object" || !/^[A-Za-z0-9_.-]{3,64}$/.test(stored.username || "") || !/^[a-f0-9]{32}$/i.test(stored.salt || "") || !/^[a-f0-9]{128}$/i.test(stored.hash || "") || !Number.isFinite(stored.createdAt)) throw new Error("面板账号文件格式无效；请检查或移走损坏的 auth.json 后重新设置账号"); auth = stored; } catch (e) { if (e.code !== "ENOENT") throw e; }
function json(res, code, body) { const data = Buffer.from(JSON.stringify(body)); res.writeHead(code, { "content-type": "application/json; charset=utf-8", "content-length": data.length, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }); res.end(data); }
function validHost(req) { const h = req.headers.host || ""; return ["localhost:"+port,"127.0.0.1:"+port,"[::1]:"+port].includes(h); }
function originOk(req) { return req.headers.origin === "http://" + req.headers.host; }
function bodyTooLarge() { const error = new Error("请求内容过大"); error.statusCode = 413; return error; }
async function body(req) {
  const announced = Number(req.headers["content-length"]);
  if (Number.isFinite(announced) && announced > MAX_BODY_BYTES) { req.resume(); throw bodyTooLarge(); }
  const chunks = []; let bytes = 0; let tooLarge = false;
  for await (const part of req) {
    if (tooLarge) continue;
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) { tooLarge = true; chunks.length = 0; continue; }
    chunks.push(chunk);
  }
  if (tooLarge) throw bodyTooLarge();
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { throw new Error("JSON 请求无效"); }
}
function session(req) { const cookie=(req.headers.cookie||"").split(";").map(x=>x.trim()).find(x=>x.startsWith("panel_session=")); return cookie ? sessions.get(cookie.slice(14)) : null; }
function setCookie(res, token) { res.setHeader("set-cookie", "panel_session="+token+"; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800"); }
function clearCookie(res) { res.setHeader("set-cookie", "panel_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"); }
async function setCloudflareDns(cf) {
  const headers={Authorization:"Bearer "+cf.apiToken,"Content-Type":"application/json"}; const base="https://api.cloudflare.com/client/v4";
  const z=await fetch(base+"/zones?name="+encodeURIComponent(cf.zone),{headers,signal:AbortSignal.timeout(15000)}); const zj=await z.json(); if(!z.ok||!zj.success||!zj.result?.length) throw new Error("Cloudflare Zone 查询失败；请确认 Token 有 Zone:Read 和目标 Zone 权限");
  const zoneId=zj.result.find(x=>x.name===cf.zone)?.id; if(!zoneId) throw new Error("Token 无法访问所填 Cloudflare Zone");
  const url=base+"/zones/"+zoneId+"/dns_records?type=A&name="+encodeURIComponent(cf.domain); const q=await fetch(url,{headers,signal:AbortSignal.timeout(15000)}); const qj=await q.json(); if(!q.ok||!qj.success) throw new Error("Cloudflare DNS 记录读取失败；需要 Zone:DNS:Edit 权限");
  const conflict=await fetch(base+"/zones/"+zoneId+"/dns_records?name="+encodeURIComponent(cf.domain),{headers,signal:AbortSignal.timeout(15000)}); const cj=await conflict.json(); if(!conflict.ok||!cj.success) throw new Error("Cloudflare DNS 检查失败"); if(cj.result.some(x=>x.type!=="A")) throw new Error("该主机名存在非 A DNS 记录；为避免覆盖，已停止部署");
  const record=qj.result.find(x=>x.name===cf.domain); const payload={type:"A",name:cf.domain,content:cf.originIp,ttl:1,proxied:true}; const method=record?"PUT":"POST"; const endpoint=record?base+"/zones/"+zoneId+"/dns_records/"+record.id:base+"/zones/"+zoneId+"/dns_records";
  const r=await fetch(endpoint,{method,headers,body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)}); const j=await r.json(); if(!r.ok||!j.success) throw new Error("Cloudflare A 记录设置失败；请确认 Token 有目标 Zone 的 DNS:Edit 权限"); return "Cloudflare A 记录已设置为代理模式（橙云）。";
}
function serializeJob(j) { return { id:j.id,state:j.state,lines:j.lines,subscriptionUrl:j.subscriptionUrl||"",subscriptionYaml:j.subscriptionUrl?"":(j.subscriptionYaml||""),client:j.client||"",enabled:j.enabled||[],startedAt:j.startedAt,finishedAt:j.finishedAt||null }; }
function appendJobLine(job, line) {
  if (job.logTruncated) return;
  if (job.lines.length >= MAX_JOB_LINES || job.logBytes >= MAX_JOB_LOG_BYTES) { job.logTruncated = true; return; }
  let text = String(line);
  if (text.length > MAX_JOB_LINE_CHARS) text = text.slice(0, MAX_JOB_LINE_CHARS) + "…[此行已截断]";
  let bytes = Buffer.byteLength(text);
  const remaining = MAX_JOB_LOG_BYTES - job.logBytes;
  if (bytes > remaining) {
    const suffix = "…[日志已截断]";
    const keep = Math.max(0, remaining - Buffer.byteLength(suffix));
    text = Buffer.from(text).subarray(0, keep).toString("utf8") + suffix;
    bytes = Buffer.byteLength(text);
  }
  if (!text || bytes > remaining) { job.logTruncated = true; return; }
  job.lines.push(text); job.logBytes += bytes;
  if (job.lines.length >= MAX_JOB_LINES || job.logBytes >= MAX_JOB_LOG_BYTES) job.logTruncated = true;
}
function stopChild(child, signal = "SIGTERM") { if (!child || (child.exitCode !== null && child.exitCode !== undefined)) return; try { child.kill(signal); } catch {} }
function runProcess(command, args, script, secrets, onLine) {
  return new Promise((resolve, reject) => {
    let child; let timer; let killTimer; let settled = false; let forcedError = null; const streams = { stdout: { buffer: "", decoder: new TextDecoder() }, stderr: { buffer: "", decoder: new TextDecoder() } };
    const finish = (error) => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(killTimer); error ? reject(error) : resolve(); };
    const requestStop = (error) => {
      if (settled || forcedError) return;
      forcedError = error; stopChild(child);
      killTimer = setTimeout(() => { stopChild(child, "SIGKILL"); finish(forcedError); }, 1000); killTimer.unref();
    };
    const emit = (stream, chunk) => {
      stream.buffer += stream.decoder.decode(chunk, { stream: true });
      const rows = stream.buffer.split(/\r?\n/); stream.buffer = rows.pop() || "";
      for (const line of rows) onLine(redactSecrets(line, secrets));
      if (Buffer.byteLength(stream.buffer) > MAX_PROCESS_LINE_BYTES) { onLine("远程输出单行过长，已截断。"); stream.buffer = ""; }
    };
    const flush = (stream) => {
      stream.buffer += stream.decoder.decode(); if (!stream.buffer) return;
      if (Buffer.byteLength(stream.buffer) > MAX_PROCESS_LINE_BYTES) onLine("远程输出单行过长，已截断。"); else onLine(redactSecrets(stream.buffer, secrets)); stream.buffer = "";
    };
    try { child = spawn(command, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); } catch (error) { finish(error); return; }
    timer = setTimeout(() => requestStop(new Error("任务执行超时")), JOB_TIMEOUT_MS); timer.unref();
    child.stdout.on("data", (chunk) => emit(streams.stdout, chunk)); child.stderr.on("data", (chunk) => emit(streams.stderr, chunk));
    child.on("error", (error) => requestStop(error)); child.stdin.on("error", (error) => requestStop(error));
    child.on("close", (code, signal) => { flush(streams.stdout); flush(streams.stderr); finish(forcedError || (code === 0 ? null : new Error(command === "ssh" ? "SSH 命令结束：exit=" + code + " signal=" + (signal || "none") : "本机部署命令结束：exit=" + code + " signal=" + (signal || "none")))); });
    try { child.stdin.end(script); } catch (error) { requestStop(error); }
  });
}
function startLocal(script, secrets, onLine) { return runProcess("bash", ["-s"], script, secrets, onLine); }
async function startSsh(server, script, secrets, onLine) { return runProcess("ssh", await sshArgs(server), script, secrets, onLine); }
async function runJob(job, deployment, rawBody) {
  try {
    appendJobLine(job,localMode?"在本机 VPS 安装和配置所选出口…":"通过 SSH 安装和配置所选出口…"); const secretValues=collectSecretValues(rawBody);
    const execute=localMode?(_server,script,secrets,onLine)=>startLocal(script,secrets,onLine):(_server,script,secrets,onLine)=>startSsh(deployment.server,script,secrets,onLine);
    await execute(deployment.server,buildScript(deployment),secretValues,(line)=>appendJobLine(job,line));
    if(deployment.certificate){
      appendJobLine(job,"远端服务已部署，检查 Cloudflare Token 权限并更新 DNS 记录…");
      try { appendJobLine(job,await setCloudflareDns(deployment.certificate)); }
      catch (error) { job.state="partial"; appendJobLine(job,"远端已部署，但 Cloudflare DNS 更新失败："+(error.message||"未知错误").slice(0,300)); return; }
    }
    job.state="completed"; appendJobLine(job,localMode?"本机部署完成。":"部署完成。首次 SSH 连接请核验服务器主机指纹。");
  } catch(e) { job.state="failed"; appendJobLine(job,"失败："+(e.message||"未知错误").slice(0,300)); } finally { job.finishedAt=Date.now(); if (runningJob === job) runningJob=null; }
}
function fail(res, code, error) { json(res,code,{error:String(error).slice(0,400)}); }
const server=http.createServer(async(req,res)=>{
  try { if(!validHost(req)) return fail(res,400,"面板仅允许 localhost / 127.0.0.1 / ::1 访问"); if(["POST","PUT","PATCH","DELETE"].includes(req.method)&&!originOk(req)) return fail(res,403,"请求来源检查失败");
    const url=new URL(req.url,"http://localhost");
    if(req.method==="GET"&&url.pathname==="/"){ const html=await readFile(uiFile); res.writeHead(200,{"content-type":"text/html; charset=utf-8","content-length":html.length,"cache-control":"no-store","content-security-policy":"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'","x-frame-options":"DENY","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}); return res.end(html); }
    if(req.method==="GET"&&url.pathname==="/api/setup-status") return json(res,200,{configured:Boolean(auth)});
    if(req.method==="POST"&&url.pathname==="/api/setup"){ if(auth||setupInProgress) return fail(res,409,"面板已完成首次设置或正在设置"); setupInProgress=true; try { const b=await body(req); const u=String(b.username||""); const p=String(b.password||""); if(!/^[A-Za-z0-9_.-]{3,64}$/.test(u)||p.length<14||p.length>256) return fail(res,400,"用户名需 3-64 位；密码需 14-256 位"); const salt=randomBytes(16); const hash=await scrypt(p,salt,64); const record={username:u,salt:salt.toString("hex"),hash:hash.toString("hex"),createdAt:Date.now()}; let created=false; try { await writeFile(authFile,JSON.stringify(record),{mode:0o600,flag:"wx"}); created=true; await chmod(authFile,0o600); } catch(e) { if(created) await unlink(authFile).catch(()=>{}); throw e; } auth=record; const token=randomBytes(32).toString("hex"); sessions.set(token,{username:u,expires:Date.now()+28800000}); setCookie(res,token); return json(res,200,{username:u}); } finally { setupInProgress=false; } }
    if(req.method==="POST"&&url.pathname==="/api/login"){ const ip=req.socket.remoteAddress||"local"; const item=attempts.get(ip)||{count:0,until:0}; if(item.until>Date.now()) return fail(res,429,"登录失败次数过多，请稍后再试"); const b=await body(req); const usernameIn=String(b.username||""); const password=String(b.password||""); const salt=auth?Buffer.from(auth.salt,"hex"):Buffer.alloc(16); const expected=auth?Buffer.from(auth.hash,"hex"):Buffer.alloc(64); const actual=Buffer.from(await scrypt(password,salt,64)); const match=auth&&usernameIn===auth.username&&timingSafeEqual(actual,expected); if(!match){ item.count++; if(item.count>=5){item.count=0;item.until=Date.now()+300000;} attempts.set(ip,item); return fail(res,401,"用户名或密码错误"); } attempts.delete(ip); const token=randomBytes(32).toString("hex"); sessions.set(token,{username:auth.username,expires:Date.now()+28800000}); setCookie(res,token); return json(res,200,{username:auth.username}); }
    if(req.method==="POST"&&url.pathname==="/api/logout"){ const c=(req.headers.cookie||"").split(";").map(x=>x.trim()).find(x=>x.startsWith("panel_session=")); if(c)sessions.delete(c.slice(14)); clearCookie(res); return json(res,200,{ok:true}); }
    const current=session(req); if(!current||current.expires<Date.now()){clearCookie(res);return fail(res,401,"请先登录");}
    if(req.method==="GET"&&url.pathname==="/api/me") return json(res,200,{username:current.username,deploymentMode:localMode?"local":"ssh"});
    if(req.method==="POST"&&url.pathname==="/api/test"){ const b=await body(req); const d=normalize({...b,cloudflare:{enabled:false},exits:{direct:{...(b.exits?.direct||{})}}},localMode?[[port,"面板本机控制端口"]]:[]); const job={id:randomBytes(12).toString("hex"),state:"running",lines:[],logBytes:0,logTruncated:false,startedAt:Date.now()}; appendJobLine(job,localMode?"检查面板所在 VPS 的本机部署环境…":"SSH 连通性检查中…"); if(runningJob)return fail(res,409,"已有部署或检查正在进行"); runningJob=job;jobs.set(job.id,job); const execute=localMode?(_server,script,secrets,onLine)=>startLocal(script,secrets,onLine):(_server,script,secrets,onLine)=>startSsh(d.server,script,secrets,onLine); execute(d.server,probeScript(),[],line=>appendJobLine(job,line)).then(()=>{job.state="completed";job.finishedAt=Date.now();appendJobLine(job,localMode?"本机运行环境检查完成。":"SSH 检查完成。请确保 root 公钥认证可用。");if(runningJob===job)runningJob=null;}).catch(e=>{job.state="failed";job.finishedAt=Date.now();appendJobLine(job,"检查失败："+e.message);if(runningJob===job)runningJob=null;}); return json(res,202,{id:job.id}); }
    if(req.method==="POST"&&url.pathname==="/api/deploy"){ if(runningJob)return fail(res,409,"已有部署任务正在运行"); const b=await body(req); if(b.confirm!=="DEPLOY")return fail(res,400,"请在确认框中勾选同意远程安装"); const deployment=normalize(b,localMode?[[port,"面板本机控制端口"]]:[]); if(runningJob)return fail(res,409,"已有部署任务正在运行"); if(deployment.server.user!=="root")return fail(res,400,"当前只支持以 root 进行 SSH 部署；请使用专用 root SSH 密钥"); const job={id:randomBytes(12).toString("hex"),state:"running",lines:[],logBytes:0,logTruncated:false,startedAt:Date.now(),subscriptionUrl:deployment.subscription.url,subscriptionYaml:deployment.subscription.yaml,client:deployment.client,enabled:deployment.enabled}; appendJobLine(job,"已接收部署请求。"); runningJob=job;jobs.set(job.id,job); void runJob(job,deployment,b); return json(res,202,{id:job.id,subscriptionUrl:job.subscriptionUrl,client:job.client,enabled:job.enabled}); }
    if(req.method==="GET"&&url.pathname.startsWith("/api/jobs/")){ const id=url.pathname.slice("/api/jobs/".length); const job=jobs.get(id); if(!job)return fail(res,404,"任务不存在"); return json(res,200,serializeJob(job)); }
    return fail(res,404,"未找到");
  } catch(e) { return fail(res,e.statusCode||400,e.message||"请求失败"); }
});
server.listen(port,"127.0.0.1",()=>{ console.log("Proxy Egress Panel listening on http://127.0.0.1:"+port); console.log("First-run credentials are created in the browser; auth hash stored in "+authFile); });
for(const signal of ["SIGINT","SIGTERM"]){process.on(signal,()=>{server.close(()=>process.exit(0));setTimeout(()=>process.exit(1),3000).unref();});}
setInterval(()=>{const now=Date.now();for(const [t,s] of sessions)if(s.expires<now)sessions.delete(t);for(const [k,j] of jobs)if(j.finishedAt&&now-j.finishedAt>86400000)jobs.delete(k);},60000).unref();

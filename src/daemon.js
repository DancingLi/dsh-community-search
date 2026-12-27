import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'

const pending=new Map()
const running=new Map()
const messages={
  BROWSER_CLI_NOT_FOUND:'请检查 Browser Skill 的安装目录或 browserPath。',
  BROWSER_DAEMON_UNAVAILABLE:'请检查 bsk status 及宿主进程服务。必要时在原环境中托管运行 bsk daemon start --foreground。',
  BROWSER_STATUS_FAILED:'无法读取 Browser Skill 状态，请检查 bsk status、权限和本机连接。',
  BROWSER_DISCONNECTED:'请启动浏览器并检查 Browser Skill 扩展连接。',
  BROWSER_SELECTION_REQUIRED:'请用 bsk browsers 核对实例，配置唯一的 browserId 或标签。',
  BROWSER_PROTOCOL_MISMATCH:'请核对 Browser Skill 后台和浏览器扩展的版本与协议。',
  INCOGNITO_REQUIRED:'请确认所选扩展已允许在无痕模式下运行。经用户同意，也可将 browserMode 设为 standard，使用共享登录状态的普通专属窗口。',
  BROWSER_IDENTITY_MISMATCH:'浏览器实例、会话标识或窗口模式与请求不符，请核对 Browser Skill 连接。',
  BROWSER_START_FAILED:'无法确认浏览器会话，请检查 Browser Skill 的连接和窗口权限。',
  BROWSER_CLEANUP_FAILED:'无法确认测试会话已关闭，请检查本次创建的浏览器窗口。'
}

export function browserHint(code) {
  return Object.hasOwn(messages,code) ? messages[code] : undefined
}

function failure(code,info) {
  return Object.assign(Error(browserHint(code)),{code,info})
}

function launch(key,binary,service) {
  if (running.has(key)) return 'pending'
  if (!service?.spawn) return 'unavailable'
  try {
    const handle=service.spawn({argv:[binary,'daemon','start','--foreground'],cwd:homedir(),
      env:{BSK_AUTO_START:'0',...(process.env.BSK_HOME?{BSK_HOME:process.env.BSK_HOME}:{})},
      stdio:{stdin:'ignore',stdout:{maxBytes:4096},stderr:{maxBytes:4096}},graceMs:1500})
    const clear=()=>running.delete(key)
    handle.done.then(clear,clear)
    running.set(key,handle)
    return 'started'
  } catch { return 'unavailable' }
}

const version=value=>typeof value==='string' && /^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(value)?value:undefined

async function probe({cli,binary,subprocess,wait=delay},key,signal) {
  const info={daemon:'unknown',connected:false}
  try {
    info.cliVersion=version(await cli(['--version'],signal))
    if (!info.cliVersion) throw failure('BROWSER_STATUS_FAILED',info)
    for (let attempt=0;attempt<=5;attempt++) {
      if (attempt) await wait(1000,undefined,{signal})
      signal.throwIfAborted()
      let status
      try { status=await cli(['status'],signal) }
      catch (err) {
        signal.throwIfAborted()
        if (attempt>0 && attempt<5 && running.has(key) && ['started','pending'].includes(info.daemon) && ['timeout','timed_out'].includes(err.code)) continue
        if (err.code!=='BROWSER_DAEMON_UNAVAILABLE' || !err.missing) throw err
        if (!attempt) info.daemon=launch(key,binary,subprocess)
        if (attempt===5 || info.daemon==='unavailable' || (attempt && !running.has(key))) {
          info.daemon='unavailable'
          throw failure('BROWSER_DAEMON_UNAVAILABLE',info)
        }
        continue
      }
      if (!Array.isArray(status?.browsers)) throw failure('BROWSER_STATUS_FAILED',info)
      if (info.daemon==='unknown' || (info.daemon==='started' && !running.has(key))) info.daemon='reused'
      info.daemonVersion=version(status.daemon_version)
      info.protocol=version(status.protocol_version)
      info.instances=status.browsers.length
      if (info.instances) return {info,browsers:status.browsers}
    }
    throw failure('BROWSER_DISCONNECTED',info)
  } catch (err) {
    signal.throwIfAborted()
    throw failure(browserHint(err.code)?err.code:'BROWSER_STATUS_FAILED',info)
  }
}

async function sharedProbe(options,signal) {
  signal?.throwIfAborted()
  const key=JSON.stringify([options.binary,process.env.BSK_HOME])
  let job=pending.get(key)
  if (!job) {
    job={controller:new AbortController(),users:0}
    pending.set(key,job)
    job.promise=probe(options,key,job.controller.signal).finally(()=>{
      if (pending.get(key)===job) pending.delete(key)
    })
  }
  job.users++
  let cancel
  try {
    if (!signal) return await job.promise
    const stopped=new Promise((_,reject)=>{
      cancel=()=>reject(signal.reason)
      signal.addEventListener('abort',cancel,{once:true})
    })
    return await Promise.race([job.promise,stopped])
  } finally {
    signal?.removeEventListener('abort',cancel)
    if (!--job.users && pending.get(key)===job) {
      pending.delete(key)
      job.controller.abort()
    }
  }
}

export async function readyBrowser(options,selector,signal) {
  const {info,browsers}=await sharedProbe(options,signal)
  signal?.throwIfAborted()
  const matches=selector ? browsers.filter(b=>b?.instance_id===selector || b?.label===selector) : browsers
  if (matches.length!==1) throw failure('BROWSER_SELECTION_REQUIRED',info)
  const b=matches[0]
  if (typeof b?.instance_id!=='string' || !/^[^-\s\p{C}][^\s\p{C}]*$/u.test(b.instance_id)) throw failure('BROWSER_STATUS_FAILED',info)
  const selected={...info,extensionVersion:version(b.extension_version),extensionProtocol:version(b.extension_protocol_version)}
  if (b.unresponsive) throw failure('BROWSER_DISCONNECTED',selected)
  if (b.version_skew || !info.protocol?.startsWith('2.') || info.protocol!==selected.extensionProtocol) throw failure('BROWSER_PROTOCOL_MISMATCH',selected)
  return {id:b.instance_id,info:{...selected,connected:true}}
}

import { readFileSync } from 'node:fs'

const {name,version} = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'))
const repo = 'DancingLi/dsh-community-search'
const git = `git+https://github.com/${repo}.git`
const pinned = /^(?:(?:git\+)?https:\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:|github:)?DancingLi\/dsh-community-search(?:\.git)?#[a-f0-9]{40}$/i
const stable = /^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/

export async function github(path,signal) {
  const response = await fetch(`https://api.github.com/repos/${repo}/${path}`,{
    headers:{accept:'application/vnd.github+json','user-agent':`${name}/${version}`},
    redirect:'error', signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000)
  })
  if (!response.ok) throw Error(`GitHub HTTP ${response.status}`)
  return response.json()
}

export function releaseState(current,next) {
  const [core,pre]=current.split('-')
  if (!stable.test(core) || !stable.test(next)) return 'invalid-release'
  const [major,minor,patch]=next.split('.').map(Number)
  const [currentMajor,currentMinor,currentPatch]=core.split('.').map(Number)
  if (major!==currentMajor) return 'major-change'
  if (minor!==currentMinor) return minor>currentMinor?'available':'current'
  return patch>currentPatch || (patch===currentPatch && pre) ? 'available':'current'
}

function latestVersion(release) {
  const tag=release?.tag_name
  if (typeof tag!=='string' || tag[0]!=='v' || release.draft!==false || release.prerelease!==false || release.html_url!==`https://github.com/${repo}/releases/tag/${tag}`) return
  if (stable.test(tag.slice(1))) return tag.slice(1)
}

export async function releaseInfo(signal) {
  try {
    const latest=latestVersion(await github('releases/latest',signal))
    if (latest) return {latest,state:releaseState(version,latest)}
  } catch { signal?.throwIfAborted() }
  return {state:'unknown'}
}

export async function update({manager,apply=false,busy=()=>false,read=github,signal,starting=()=>{}}) {
  if (!manager) return {state:'no-manager'}
  const installed = (await manager.listBundles({names:[name]})).find(item=>item.name===name)
  if (!installed?.installed || !installed.enabled || installed.update!=='git' || !pinned.test(installed.source) || installed.version!==version) return {state:'not-pinned',version}
  if (busy()) return {state:'busy'}
  const next=latestVersion(await read('releases/latest',signal))
  if (!next) return {state:'invalid-release'}
  const state=releaseState(version,next)
  if (state!=='available') return {state,version,...(state==='major-change'?{next}:{})}
  const {sha} = await read(`commits/v${next}`,signal)
  if (!/^[a-f0-9]{40}$/.test(sha)) return {state:'invalid-target'}
  const file = await read(`contents/package.json?ref=${sha}`,signal)
  const pkg = JSON.parse(Buffer.from(file.content,'base64').toString('utf8'))
  if (pkg.name!==name || pkg.version!==next || pkg.dsh?.bundle?.patch!=='./cordis.patch.yml' || !pkg.engines?.dsh ||
      ['dependencies','devDependencies','optionalDependencies','peerDependencies'].some(key=>Object.keys(pkg[key]??{}).length) ||
      Object.keys(pkg.scripts??{}).some(key=>!['test','smoke'].includes(key))) return {state:'manual-review',version,next}
  const spec=`${git}#${sha}`
  if (!apply) return {state:'available',version,next,spec}
  signal?.throwIfAborted()
  if (busy()) return {state:'busy'}
  starting()
  const result=await manager.updateBundle(name,next,{spec})
  const {application,error,restartReason}=result.result
  const reason=error?.diagnostic?.includes('HMR transactions cannot be nested')?'nested-hmr':restartReason
  return {state:application,step:result.step,version,next,restore:result.restore?.application,errorCode:error?.code,reason}
}

export function watch(ctx,config,state,{read=github,initialMs=60000}={}) {
  const controller=new AbortController()
  let checking,preview
  state.updates={version,enabled:config.autoUpdate!==false,last:'not-checked'}
  const run=apply=>update({manager:ctx.get('pluginManager'),apply,read,busy:()=>state.stops.size>0 || state.inUse>0 || state.updating,
    signal:controller.signal,starting:()=>{state.updating=true}}).catch(error=>({state:'check-failed',reason:/^GitHub HTTP \d{3}$/.test(error.message)?error.message:'连接或校验失败'}))
  state.check=()=>preview??=run(false).then(result=>{
    state.updates.preview=result
    return result
  }).finally(()=>{preview=undefined})
  ctx.effect(()=>{
    if (!state.updates.enabled) return ()=>controller.abort()
    let initial,recurring
    const check=()=>{
      if (controller.signal.aborted || checking) return
      checking=run(true).then(result=>{
        state.updates.last=result
        state.updates.lastCheckedAt=new Date().toISOString()
        if (result.reason==='nested-hmr') state.onForeground=arm
      }).finally(()=>{checking=undefined;state.updating=false})
    }
    const clear=()=>{clearTimeout(initial);clearInterval(recurring)}
    const arm=()=>{
      if (controller.signal.aborted) return
      state.onForeground=undefined
      clear()
      initial=setTimeout(check,initialMs)
      recurring=setInterval(check,12*3600000)
      initial.unref?.()
      recurring.unref?.()
    }
    arm()
    ctx.on('plugin-manager/operation',event=>{
      if (event.phase!=='settled' || event.application!=='applied' || event.enabled===false) return
      if ((event.target===name && ['install','bundle'].includes(event.reason)) ||
          (event.reason==='plugin' && event.target===ctx.fiber?.entry?.id)) arm()
    },{global:true})
    return ()=>{clear();controller.abort();state.onForeground=undefined}
  })
}

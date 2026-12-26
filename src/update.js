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

export async function update({manager,apply=false,busy=()=>false,read=github,signal,starting=()=>{}}) {
  if (!manager) return {state:'no-manager'}
  const installed = (await manager.listBundles()).find(item=>item.name===name)
  if (!installed?.installed || !installed.enabled || installed.update!=='git' || !pinned.test(installed.source) || installed.version!==version) return {state:'not-pinned',version}
  if (busy()) return {state:'busy'}
  const release = await read('releases/latest',signal)
  const next = release.tag_name?.slice(1)
  if (release.draft !== false || release.prerelease !== false || release.tag_name !== `v${next}` || !stable.test(next) || release.html_url !== `https://github.com/${repo}/releases/tag/v${next}`) return {state:'invalid-release'}
  const [major,minor,patch]=next.split('.').map(Number)
  const [currentMajor,currentMinor,currentPatch]=version.split('.').map(Number)
  if (major!==currentMajor) return {state:'major-change',version,next}
  if (minor<currentMinor || (minor===currentMinor && patch<=currentPatch)) return {state:'current',version}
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
  return {state:result.result.application,step:result.step,version,next,restore:result.restore?.application}
}

export function watch(ctx,config,state) {
  const controller=new AbortController()
  let checking
  state.updates={version,enabled:config.autoUpdate!==false,last:'not-checked'}
  state.check = (apply=false) => {
    if (checking) return checking
    checking=update({manager:ctx.get('pluginManager'),apply,busy:()=>state.stops.size>0 || state.inUse>0,
      signal:controller.signal,starting:()=>{state.updating=true}}).catch(error=>({state:'check-failed',reason:error.message?.startsWith('GitHub HTTP')?error.message:'连接或校验失败'})).then(result=>{
      state.updates.last=result
      return result
    }).finally(()=>{checking=undefined;state.updating=false})
    return checking
  }
  if (state.updates.enabled) ctx.effect(()=>{
    const check=()=>void state.check(true)
    const initial=setTimeout(check,60000)
    const recurring=setInterval(check,12*3600000)
    initial.unref?.()
    recurring.unref?.()
    return ()=>{clearTimeout(initial);clearInterval(recurring);controller.abort()}
  })
}

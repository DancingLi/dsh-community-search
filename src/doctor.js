import { Browser, bridge } from './browser.js'
import { browserHint } from './daemon.js'
import { capacity, preflight, routes } from './dispatch.js'
import { browserMode, pageParameters, searchParameters } from './parameters.js'
import { Ledger, maxWorkers, plan } from './search.js'
import { releaseInfo } from './update.js'

function schemas(ctx,agent,groups) {
  const registered=typeof ctx.tools.get==='function'
  const search=registered?ctx.tools.get('community_search',agent)?.parameters:searchParameters
  const pages=groups.map(pageParameters)
  const fields=s=>Object.keys(s?.properties ?? {}).length
  const shape=(s,keys)=>s?.type==='object' && s.additionalProperties===false && keys.every(k=>s.properties?.[k]?.type)
  const searchFields=fields(search),pageFields=fields(pages[0])
  const valid=searchFields===fields(searchParameters) && shape(search,Object.keys(searchParameters.properties)) &&
    ['doctor','retry','continue'].every(action=>search.properties.action.enum?.includes(action)) &&
    search.properties.browserMode.enum?.length===1 && search.properties.browserMode.enum[0]===browserMode && search.properties.browserMode.default===browserMode &&
    search.properties.languages.items?.enum?.join(',')===searchParameters.properties.languages.items.enum.join(',') &&
    pages.every((page,i)=>fields(page)===14 && shape(page,['action','lang','url','note','quote','lead']) &&
      page.required?.includes('action') && page.required.includes('lang') && page.properties.lang.enum?.join(',')===groups[i].join(','))
  return {valid:!!valid,searchFields,pageFields,searchSource:registered?'registration':'definition',pageSource:'definition'}
}

function assignments(timeline,groups) {
  if (!timeline) return {state:'not-provided'}
  const missing=groups.flat().filter(lang=>!timeline.tasks[lang])
  return {state:missing.length?'incomplete':'mapped',missing,groups:groups.map(group=>[...new Set(group.map(lang=>timeline.tasks[lang]).filter(Boolean))])}
}

async function inspectModel(ctx,agent,signal,config,args,p) {
  const result={state:'blocked',availableWorkers:0}
  const blocked=reason=>({...result,reason})
  try {
    result.availableWorkers=capacity(ctx,agent)
    const allowed=routes(ctx)
    result.allowedRoutes=allowed.length
    if (!allowed.length) return blocked('MODEL_NOT_ALLOWED')
    const selected=args.selection
    if (!selected && config.dispatch!=='auto') return {...result,state:'needs-selection'}
    const {provider,model}=selected ?? config
    const effort=selected?.reasoning_effort ?? config.effort
    const route=allowed.find(x=>x.provider===provider && x.model===model)
    if (!route) return blocked('MODEL_NOT_ALLOWED')
    if (!effort || (!selected && (!Number.isInteger(config.workers) || config.workers<1 || config.workers>maxWorkers))) return blocked('MODEL_CONFIG_INCOMPLETE')
    if (selected && selected.workers!==p.groups.length) return blocked('INVALID_WORKER_COUNT')
    if (p.groups.length>result.availableWorkers) return blocked('INSUFFICIENT_CAPACITY')
    const checked=await preflight(ctx,agent,{route,effort},signal)
    if (args.mode==='visual' && !checked.images) return blocked('IMAGES_UNAVAILABLE')
    return {...result,state:'ready',route,effort,effectiveEffort:checked.effectiveEffort,images:checked.images}
  } catch (err) {
    signal.throwIfAborted()
    if (['EFFORT_UNSUPPORTED','INSUFFICIENT_CAPACITY'].includes(err.code)) return blocked(err.code)
    return blocked(result.availableWorkers?'MODEL_PREFLIGHT_FAILED':'SPAWN_UNAVAILABLE')
  }
}

async function inspectBrowser(ctx,config,signal,p) {
  let b,reason,cleanup='not-needed'
  try {
    const cli=bridge(config,ctx.get('subprocess'))
    b=new Browser({ledger:new Ledger(p),idx:0,locks:new Map(),cli,browserId:config.browserId,signal})
    await b.start()
  } catch (err) {
    reason=browserHint(err.code)?err.code:'BROWSER_START_FAILED'
  } finally {
    if (b?.started) {
      try {await b.close();cleanup='closed'}
      catch {cleanup='failed';reason??='BROWSER_CLEANUP_FAILED'}
    }
  }
  signal.throwIfAborted()
  return {...b?.diagnostics.browser,mode:browserMode,cleanup,reason,guidance:browserHint(reason)}
}

export async function doctor(ctx,state,config,args,exec) {
  const count=args.selection?.workers ?? config.workers ?? 2
  const workers=args.depth==='quick'?1:Number.isInteger(count) && count>=1 && count<=maxWorkers?count:2
  const p=plan({...args,query:'环境自检',workers})
  const schema=schemas(ctx,exec.agent,p.groups)
  const timeline=assignments(args.timeline,p.groups)
  const stop=new AbortController()
  const signal=AbortSignal.any([exec.signal,stop.signal])
  signal.throwIfAborted()
  state.stops.add(stop)
  try {
    const checks=await Promise.allSettled([releaseInfo(signal),inspectModel(ctx,exec.agent,signal,config,args,p),inspectBrowser(ctx,config,signal,p)])
    signal.throwIfAborted()
    const [release,model,browser]=checks.map(check=>{
      if (check.status==='rejected') throw check.reason
      return check.value
    })
    const blocked=!!browser.reason || !schema.valid || model.state==='blocked' || timeline.state==='incomplete'
    return {state:blocked?'blocked':model.state,pluginVersion:state.updates.version,release,schemas:schema,groups:p.groups,timeline,model,browser,startedWorkers:0}
  } finally {state.stops.delete(stop)}
}

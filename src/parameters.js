import { catalog } from './search.js'

const str = (description, values) => ({type:'string',description,...(values ? {enum:values} : {})})
const object = (properties,required=[]) => ({type:'object',properties,required,additionalProperties:false})
const langs = Object.keys(catalog)

export const searchParameters = object({
  action:{...str('Default search. retry requires user confirmation. plan, sources, status and check_update launch no workers. configure and configure_updates open settings.', ['search','retry','plan','sources','status','configure','configure_updates','check_update']),default:'search'},
  retryId:str('For retry only. Pass the last retry.id with no other search parameters.'),
  query:str('Required for search and plan. Public question only, 1–1000 characters. Never put model settings here.'),
  languages:{type:'array',items:{type:'string',enum:langs},description:'All six by default'},
  sites:{type:'array',items:{type:'string'},description:'Up to 12 shared public domains'},
  sitesByLanguage:{...object(Object.fromEntries(langs.map(l=>[l,{type:'array',items:{type:'string'}}]))),description:'Up to 12 additional domains per language'},
  selection:{...object({
    provider:str('Authorized provider ID'),model:str('Exact model ID'),
    reasoning_effort:str('Supported effort ID or default'),workers:{type:'integer',enum:[1,2,3,4,5,6]}
  },['provider','model','reasoning_effort','workers']),description:'For plan/search, pass the user’s exact one-time choice. Search still requires confirmation.'},
  timeline:{...object({
    tree:str('Existing tree ID'),tasks:object(Object.fromEntries(langs.map(l=>[l,{type:'string'}])))
  },['tree','tasks']),description:'For plan/search with Timeline, map each requested language to its assigned task ID.'},
  depth:str('deep exchanges leads. quick uses one worker.',['deep','quick']),
  mode:str('hybrid uses screenshots only when needed.',['hybrid','semantic','visual']),
  attended:{type:'boolean',description:'Offer interactive help with verification. Default skip.'}
})

export function pageParameters(group) {
  return object({
    action:str('Step',['open','view','search','click','scroll','back','screenshot','help','cite','exchange']),
    lang:str('Assigned language',group),
    url:str('Public HTTPS URL required for open'),
    ref:str('Current @eN required for search, click or a cropped screenshot of content'),
    text:str('Localized query required for search, optional match for view'),
    up:{type:'boolean',description:'Scroll upwards'},
    note:str('Observation and conditions on the current page, required for cite'),
    stance:str('Evidence type',['context','support','against']),
    quote:str('Short exact excerpt from the visible post, up to 240 characters'),
    date:str('Publication date as shown, omit if unknown'),
    relation:str('Original observation or a secondhand report',['original','retelling']),
    originalUrl:str('For retelling only. Public link to the reported original, if known'),
    location:str('Comment number or timecode'),lead:str('Short term to cross-check')
  },['action','lang'])
}

export function openExample(p,idx) {
  const lang=p.groups[idx][0]
  return JSON.stringify({action:'open',lang,url:`https://${p.sources[lang][0]}/`})
}

function fail(code,message) {
  throw Object.assign(Error(`${code} ${message}`),{code})
}

function validate(value,schema,field) {
  const invalid=()=>fail('INVALID_FIELD',`请检查字段 ${field} 的类型或可选值`)
  if (schema.type==='array') {
    if (!Array.isArray(value)) invalid()
    for (const item of value) validate(item,schema.items,field)
  } else if (schema.type==='object') {
    if (!value || typeof value!=='object' || Array.isArray(value)) invalid()
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties,key)) {
        if (key==='language' || key==='op') {
          const target=key==='op'?'action':schema===searchParameters?'languages':'lang'
          fail('UNKNOWN_FIELD',`请将 ${key} 改为 ${target}`)
        }
        fail('UNKNOWN_FIELD',`仅支持 ${Object.keys(schema.properties).join(', ')}`)
      }
      validate(value[key],schema.properties[key],key)
    }
    requireFields(value,schema.required)
  } else {
    if (schema.type==='integer' ? !Number.isInteger(value) : typeof value!==schema.type) invalid()
    if (schema.enum && !schema.enum.includes(value)) {
      if (field==='lang') fail('UNASSIGNED_LANGUAGE',`本组仅分配了 ${schema.enum.join(', ')}`)
      invalid()
    }
  }
}

function requireFields(args,fields) {
  const missing=fields.filter(k=>!Object.hasOwn(args,k) || (typeof args[k]==='string' && !args[k].trim()))
  if (missing.length) fail('MISSING_FIELD',`缺少 ${missing.join(', ')}`)
}

export function validateSearch(args) {
  validate(args,searchParameters,'community_search')
  if (args.action==='retry') {
    requireFields(args,['retryId'])
    if (Object.keys(args).length!==2) fail('INVALID_FIELD','补查仅接受 action 和 retryId')
  } else if ('retryId' in args) fail('INVALID_FIELD','仅补查可以使用 retryId')
  if (['plan','search'].includes(args.action ?? 'search')) requireFields(args,['query'])
  else if (args.selection || args.timeline) fail('INVALID_FIELD','selection 和 timeline 仅适用于 plan 或 search')
  if (args.timeline) {
    const {tree,tasks}=args.timeline
    const valid=id=>typeof id==='string' && /^[\p{L}\p{N}_.:#-]{1,80}$/u.test(id)
    if (!valid(tree) || !(args.languages ?? langs).every(l=>valid(tasks[l])) || !Object.values(tasks).every(valid)) {
      fail('INVALID_FIELD','timeline 需要有效的树编号和每个检索语言的任务编号')
    }
  }
}

const fieldsByAction = {open:['url'],search:['ref','text'],click:['ref'],screenshot:['ref'],cite:['note']}

export function validatePage(args,schema) {
  if (args && typeof args==='object' && !Array.isArray(args) && !Object.keys(args).length) {
    fail('EMPTY_ARGUMENTS','缺少 action 和 lang。打开页面还需要 url')
  }
  validate(args,schema,'community_page')
  requireFields(args,fieldsByAction[args.action] ?? [])
}

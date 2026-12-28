import { catalog } from './search.js'

const str = (description, values) => ({type:'string',description,...(values ? {enum:values} : {})})
const object = (properties,required=[]) => ({type:'object',properties,required,additionalProperties:false})
const langs = Object.keys(catalog)
export const browserMode = 'standard'

export const searchParameters = object({
  action:{...str('Start a new search once. For the same search use retry for gaps or continue for further research, with the latest ID and no new selection or confirmation. doctor checks GitHub releases, models and groups, and may start Browser Skill to test a temporary standard window. No site navigation or workers. plan, sources, status and check_update launch no workers. configure and configure_updates open settings.', ['search','retry','continue','plan','doctor','sources','status','configure','configure_updates','check_update']),default:'search'},
  retryId:str('For retry only. Pass the last retry.id with no other search parameters.'),
  searchId:str('For continue only. Pass the latest searchId and optionally languages from the initial search. Valid once for 15 minutes in this session.'),
  query:str('Required for search and plan. Public question only, 1–1000 characters. Never put model settings here.'),
  languages:{type:'array',items:{type:'string',enum:langs},description:'Non-empty array, e.g. ["zh","en"] or ["es","ru"] for Spanish and Russian. All eight by default. For the original six use ["zh","en","de","fr","ja","ko"].'},
  sites:{type:'array',items:{type:'string'},description:'Up to 12 shared public domains'},
  sitesByLanguage:{...object(Object.fromEntries(langs.map(l=>[l,{type:'array',items:{type:'string'}}]))),description:'Up to 12 additional domains per language'},
  selection:{...object({
    provider:str('Authorized provider ID'),model:str('Exact model ID'),
    reasoning_effort:str('Supported effort ID or default'),workers:{type:'integer',enum:langs.map((_,i)=>i+1)}
  },['provider','model','reasoning_effort','workers']),description:'Only for doctor/plan/search when the user already specified all four values. Otherwise omit and let the plugin ask once when starting the search.'},
  timeline:{...object({
    tree:str('Existing tree ID'),tasks:object(Object.fromEntries(langs.map(l=>[l,{type:'string'}])))
  },['tree','tasks']),description:'For doctor/plan/search with Timeline, map each requested language to its assigned task ID. IDs use 1–80 letters, digits or _ . : # -.'},
  depth:str('deep exchanges leads. quick uses one worker.',['deep','quick']),
  mode:str('hybrid uses screenshots only when needed.',['hybrid','semantic','visual']),
  browserMode:{...str('Omit this field. For compatibility, doctor, plan and search accept only standard. Dedicated windows share login state, cookies and browsing history.',[browserMode]),default:browserMode},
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
    note:str('Observation from an actual post or comment, required for cite. Never cite a loading error or site notice.'),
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
  return openCall(lang,p.sources[lang][0])
}

function openCall(lang,site) {
  return JSON.stringify({action:'open',lang,url:`https://${site}/`})
}

function fail(code,message) {
  throw Object.assign(Error(`${code} ${message}`),{code})
}

const aliases={language:'lang',op:'action',uri:'url',reasoningEffort:'reasoning_effort'}

function unknownField(key,schema,field,prefix) {
  if (field==='community_search' && ['language','lang'].includes(key)) {
    fail('UNKNOWN_FIELD',`请将 ${key} 改为 languages，如 ["zh","en"]`)
  }
  if (Object.hasOwn(aliases,key) && Object.hasOwn(schema.properties,aliases[key])) {
    const target=aliases[key]
    const hint=target==='lang'?`，本组仅可用 ${schema.properties.lang.enum.join(', ')}`:''
    fail('UNKNOWN_FIELD',`请将 ${key} 改为 ${prefix}${target}${hint}`)
  }
  fail('UNKNOWN_FIELD',`${field} 仅支持 ${Object.keys(schema.properties).join(', ')}`)
}

function validate(value,schema,field) {
  const invalid=()=>{
    if (field==='browserMode') fail('INVALID_FIELD','请省略 browserMode。仅支持普通专属窗口 standard，会共享登录状态和 Cookie 并留下浏览记录。')
    if (field==='languages') fail('INVALID_FIELD',`languages 需要非空数组，如 ["zh","en"]，仅支持 ${langs.join(', ')}`)
    const options=schema.enum ? `，可选 ${schema.enum.join(', ')}` : ''
    fail('INVALID_FIELD',`${field} 需要 ${schema.type}${options}`)
  }
  if (schema.type==='array') {
    if (!Array.isArray(value)) invalid()
    if (field==='languages' && !value.length) invalid()
    if (value.length>12 && (field==='sites' || field.startsWith('sitesByLanguage.'))) fail('INVALID_FIELD',`${field} 最多指定 12 个域名`)
    for (const item of value) validate(item,schema.items,field)
  } else if (schema.type==='object') {
    if (!value || typeof value!=='object' || Array.isArray(value)) invalid()
    const keys=Object.keys(value)
    const root=field==='community_search' || field==='community_page'
    const prefix=root?'':`${field}.`
    for (const key of keys) {
      if (!Object.hasOwn(schema.properties,key)) unknownField(key,schema,field,prefix)
    }
    requireFields(value,schema.required,prefix,field==='community_page'?pageHint(schema):'')
    for (const key of keys) {
      validate(value[key],schema.properties[key],prefix+key)
    }
  } else {
    if (schema.type==='integer' ? !Number.isInteger(value) : typeof value!==schema.type) invalid()
    if (schema.enum && !schema.enum.includes(value)) {
      if (field==='lang' && langs.includes(value)) fail('UNASSIGNED_LANGUAGE',`本组 lang 仅可用 ${schema.enum.join(', ')}`)
      invalid()
    }
  }
}

function requireFields(args,fields,prefix='',hint='') {
  const missing=fields.filter(k=>!Object.hasOwn(args,k) || args[k]===undefined || (typeof args[k]==='string' && !args[k].trim()))
  if (missing.length) fail('MISSING_FIELD',`缺少 ${missing.map(k=>prefix+k).join(', ')}${hint}`)
}

export function validateSearch(args) {
  validate(args,searchParameters,'community_search')
  if (args.action==='retry') {
    requireFields(args,['retryId'])
    if (Object.keys(args).length!==2) fail('INVALID_FIELD','补查仅接受 action 和 retryId')
  } else if ('retryId' in args) fail('INVALID_FIELD','仅补查可以使用 retryId')
  if (args.action==='continue') {
    requireFields(args,['searchId'])
    if (Object.keys(args).some(k=>!['action','searchId','languages'].includes(k))) fail('INVALID_FIELD','继续检索仅接受 action、searchId 和可选的 languages')
  } else if ('searchId' in args) fail('INVALID_FIELD','仅继续检索可以使用 searchId')
  if (args.browserMode && !['plan','doctor','search'].includes(args.action ?? 'search')) fail('INVALID_FIELD','browserMode 仅适用于 doctor、plan 或 search')
  if (['plan','search'].includes(args.action ?? 'search')) {
    requireFields(args,['query'],'','。预览示例 {"action":"plan","query":"耳机断连"}')
    if (args.query.length>1000) fail('INVALID_FIELD','query 最多 1000 字符')
  } else if (args.action!=='doctor' && (args.selection || args.timeline)) fail('INVALID_FIELD','selection 和 timeline 仅适用于 doctor、plan 或 search')
  if (args.timeline) {
    const {tree,tasks}=args.timeline
    validateId(tree,'timeline.tree')
    if (args.action!=='doctor') requireFields(tasks,args.languages ?? langs,'timeline.tasks.')
    for (const [lang,id] of Object.entries(tasks)) validateId(id,`timeline.tasks.${lang}`)
  }
}

function validateId(id,field) {
  if (!/^[\p{L}\p{N}_.:#-]{1,80}$/u.test(id)) fail('INVALID_FIELD',`${field} 需要 1 到 80 个字母、数字或 _ . : # -`)
}

const fieldsByAction = {open:['url'],search:['ref','text'],click:['ref'],screenshot:['ref'],cite:['note']}

function pageHint(schema) {
  const group=schema.properties.lang.enum
  const example=openCall(group[0],catalog[group[0]][0])
  return `。本组 lang 仅可用 ${group.join(', ')}。请将 url 换为相关公开网址，示例 ${example}`
}

export function validatePage(args,schema) {
  if (!args || typeof args!=='object' || Array.isArray(args)) fail('INVALID_FIELD',`请传含 action 和 lang 的对象${pageHint(schema)}`)
  if (!Object.keys(args).length) fail('EMPTY_ARGUMENTS',`缺少 action 和 lang${pageHint(schema)}`)
  validate(args,schema,'community_page')
  const fields=fieldsByAction[args.action] ?? []
  requireFields(args,fields,'','。'+fields.map(k=>schema.properties[k].description).join('。'))
}

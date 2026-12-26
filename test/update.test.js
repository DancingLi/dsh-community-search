import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import pkgInfo from '../package.json' with {type:'json'}

const file = new URL('../src/update.js', import.meta.url)
const api = existsSync(file) ? await import(file) : {}
const repo='DancingLi/dsh-community-search'
const sha='1a'.repeat(20)
const name='dsh-community-search'
const [major,minor,patch]=pkgInfo.version.split('.').map(Number)
const newer=`${major}.${minor}.${patch+10}`
function fixture() {
  assert.equal(typeof api.update,'function','缺少按 Git 提交更新的实现')
  const installed={name,version:pkgInfo.version,enabled:true,installed:true,update:'git',source:`github:${repo}#${'b'.repeat(40)}`}
  const release={tag_name:`v${newer}`,draft:false,prerelease:false,html_url:`https://github.com/${repo}/releases/tag/v${newer}`}
  const manifest={name,version:newer,dsh:pkgInfo.dsh,engines:pkgInfo.engines}
  const calls=[]
  const changes=[]
  const read=async path=>{
    calls.push(path)
    if(path==='releases/latest')return release
    if(path===`commits/v${newer}`)return {sha}
    if(path===`contents/package.json?ref=${sha}`)return {content:Buffer.from(JSON.stringify(manifest)).toString('base64')}
    throw Error('Unexpected path')
  }
  const manager={listBundles:async()=>[installed], updateBundle:async(...args)=>{changes.push(args);return {step:'install',result:{application:'applied'}}}}
  const go=(apply=true,busy=()=>false)=>api.update({manager,apply,busy,read})
  return {go,installed,manifest,release,manager,changes,calls}
}

test('只升级到同仓库正式版本的完整提交，预览不安装',async()=>{
  const {go,changes}=fixture()
  assert.equal((await go(false)).state,'available')
  assert.equal(changes.length,0)
  assert.equal((await go()).state,'applied')
  assert.deepEqual(changes,[[name,newer,{spec:`git+https://github.com/${repo}.git#${sha}`}]])
})

test('本地链接、非官方来源和已有任务不触发安装',async()=>{
  for (const source of ['link:./package','github:someone/dsh-community-search#'+sha,'github:'+repo+'#main']) {
    const {go,changes,installed,calls}=fixture()
    installed.source=source
    await go()
    assert.equal(changes.length+calls.length,0)
  }
  const {go,changes}=fixture()
  assert.equal((await go(true,()=>true)).state,'busy')
  assert.equal(changes.length,0)
})

test('拒绝预发布、降级、包名错误、生命周期脚本和跨大版本自动安装',async()=>{
  for(const [target,state] of [[pkgInfo.version,'current'],[`${major+1}.0.0`,'major-change']]){
    const f=fixture()
    f.release.tag_name=`v${target}`
    f.release.html_url=`https://github.com/${repo}/releases/tag/v${target}`
    assert.equal((await f.go()).state,state)
    assert.equal(f.changes.length,0)
  }
  for(const mutate of [r=>r.release.prerelease=true,r=>r.release.draft=true,r=>r.release.tag_name='v1.0.0',r=>r.release.tag_name='v2.0.0',r=>r.manifest.name='other',r=>r.manifest.scripts={postinstall:'no'},r=>r.manifest.version='1.2.0']){
    const f=fixture();mutate(f);await f.go();assert.equal(f.changes.length,0)
  }
})

test('准确反馈 DSH 重启与回退状态',async()=>{
  const f=fixture()
  f.manager.updateBundle=async()=>({step:'install',result:{application:'failed'},restore:{application:'applied'}})
  assert.equal((await f.go()).restore,'applied')
  f.manager.updateBundle=async()=>({step:'install',result:{application:'restart-required'}})
  assert.equal((await f.go()).state,'restart-required')
})

test('发行清单提供可安装的补丁、双语元数据和图标',async()=>{
  const pkg=new URL('../package.json',import.meta.url)
  assert.ok(existsSync(pkg))
  const m=(await import(pkg,{with:{type:'json'}})).default
  assert.equal(m.name,name)
  assert.ok(m.engines.dsh.includes('0.4.0-alpha.2'))
  for(const relative of [m.dsh.bundle.patch,m.exports['./icon'],m.exports['.'],'locale/en.json','locale/zh.json'])assert.ok(existsSync(new URL(relative,pkg)))
  for(const locale of ['en','zh']){
    const {meta}=(await import(new URL(`locale/${locale}.json`,pkg),{with:{type:'json'}})).default
    assert.ok(meta.title && meta.description.includes('Browser Skill'))
  }
})

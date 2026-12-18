import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

test('OpenCode discovers the GUI and serves the workspace file', {
  skip: !process.env.OPENCODE_BIN, timeout: 25000
}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'reader-host-'))
  t.after(() => rm(home,{recursive:true,force:true}))
  const config = join(home,'config','opencode')
  await mkdir(config,{recursive:true})
  await writeFile(join(config,'opencode.json'),JSON.stringify({plugins:[process.cwd()]}))
  const contents = '%PDF-1.7\n%%EOF'
  await writeFile(join(home,'test.pdf'),contents)
  const password = randomBytes(24).toString('hex')
  const env = {HOME:home, PATH:process.env.PATH, OPENCODE_SERVER_PASSWORD:password}
  for (const name of ['config','data','state','cache'])
    env[`XDG_${name.toUpperCase()}_HOME`] = join(home,name)
  const proc = spawn(process.env.OPENCODE_BIN, ['serve','--hostname','127.0.0.1','--port','0'],
    {cwd:home,env,stdio:['ignore','pipe','inherit']})
  const done = once(proc,'exit')
  t.after(async () => { proc.kill(); await done })
  const [line] = await once(createInterface({input:proc.stdout}),'line')
  const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)[0]
  async function api(path,body) {
    const res = await fetch(url+'/api/'+path,{
      method:body ? 'POST':'GET',
      headers:{Authorization:'Basic '+Buffer.from('opencode:'+password).toString('base64'),
        'Content-Type':'application/json'},
      body:JSON.stringify(body)
    })
    assert.ok(res.ok, `${path}: ${res.status}`)
    return res.json()
  }
  for (let attempt=0; attempt<80; attempt++) {
    if ((await api('plugin')).data.some(p=>p.id==='opencode-pdf-reader' && p.state.status==='active')) break
    await delay(100)
  }
  assert.match((await api('plugin/gui?id=opencode-pdf-reader')).data.manifest,/plugin\.toml$/)
  const {output} = await api('rpc/pdf-reader/inspect',{input:{path:'test.pdf'}})
  assert.equal(output.size,contents.length)
  assert.ok(output.revision)
  assert.equal(output.data,undefined)
  const response = await fetch(url+'/api/fs/read/test.pdf',{
    headers:{Authorization:'Basic '+Buffer.from('opencode:'+password).toString('base64')}
  })
  assert.equal(await response.text(),contents)
})

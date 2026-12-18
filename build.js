import { cp, mkdir, readFile, writeFile, readdir, rm, stat } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import pdfium from '@embedpdf/engine-runtime-wasm32/wasm-inline'

// Select EmbedPDF's in-thread transport at build time. Rune's isolated
// browser can start the viewer without ever replying from a blob worker.
const result = await build({
  entryPoints:['viewer/reader.js'],bundle:true,write:false,metafile:true,
  minify:true,target:'es2022',format:'iife',legalComments:'inline',
  // Rune uses an opaque origin. Disable optional stamp persistence there.
  define:{indexedDB:'undefined',Worker:'undefined'},
  logOverride:{'empty-import-meta':'silent'},
  plugins:[{name:'inline-pdfium',setup(builder) {
    builder.onResolve({
      filter:/^(?:@embedpdf\/engine-runtime-wasm32\/wasm-inline|\.\/embedpdf-worker\.source-[^/]+\.js)$/
    },({path})=>({path,namespace:'unused'}))
    builder.onLoad({filter:/.*/,namespace:'unused'},()=>({
      contents:'throw Error("Use the supplied PDFium binary")'
    }))
  }}]
})
const pack = data => gzipSync(data,{level:9}).toString('base64')
const html = (await readFile('viewer/index.html','utf8'))
  .replace('{{viewer}}',pack(result.outputFiles[0].contents))
if (Buffer.byteLength(html)>4*1024*1024) throw Error('Viewer exceeds Rune inline HTML limit')
// Desktop walks the plugin directory before loading the VM. Each source file
// must fit in 2 MiB, independently of the 4 MiB limit on the final HTML.
async function modules(prefix,content) {
  const names = []
  for (let i=0;i<content.length;i+=524288) {
    const name = `${prefix}-${names.length}`
    names.push(name)
    await writeFile(`gui/${name}.js`,`module.exports = ${JSON.stringify(content.slice(i,i+524288))}\n`)
  }
  for (const f of await readdir('gui')) {
    if (f.startsWith(prefix+'-') && /-\d+\.js$/.test(f) && !names.includes(f.slice(0,-3)))
      await rm('gui/'+f)
  }
  return `[${names.map(name=>`require("./${name}")`)}]`
}
await writeFile('gui/assets.js',`module.exports = ${await modules('assets',html)}.join("")\n`)
await writeFile('gui/pdfium-index.js',`module.exports = ${await modules('pdfium',pdfium)}\n`)
let total = 0
for (const file of await readdir('gui')) {
  const {size} = await stat('gui/'+file)
  if (size>2*1024*1024) throw Error(`gui/${file} exceeds Rune's 2 MiB file limit`)
  total += size
}
if (total>16*1024*1024) throw Error("Plugin exceeds Rune's 16 MiB folder limit")
const packages = new Set(['@embedpdf/engine-runtime-wasm32'])
const inputs = Object.keys(result.metafile.inputs)
const release = process.argv.includes('--release')
const out = 'dist/opencode-pdf-reader'
if (release) {
  await rm(out,{recursive:true,force:true})
  await mkdir(out,{recursive:true})
  const server = await build({
    entryPoints:['server/index.js'],outfile:`${out}/server/index.js`,
    platform:'node',format:'esm',bundle:true,metafile:true,legalComments:'inline'
  })
  inputs.push(...Object.keys(server.metafile.inputs))
}
for (const path of inputs) {
  const name = /^node_modules\/(@[^/]+\/[^/]+|[^/]+)\//.exec(path)?.[1]
  if (name) packages.add(name)
}
const notices = await Promise.all([...packages].sort().map(async name=>{
  const dir = 'node_modules/'+name+'/'
  const {version,license} = JSON.parse(await readFile(dir+'package.json','utf8'))
  const files = (await readdir(dir)).filter(f=>/^(license|notice|copying)([.-]|$)/i.test(f))
  const texts = await Promise.all(files.map(f=>readFile(dir+f,'utf8')))
  return `## ${name} ${version}${license ? ` (${license})` : ''}\n\n${texts.join('\n')}`
}))
if (release) notices.push(await readFile('docs/OpenCode-LICENSE','utf8'))
await writeFile('NOTICE',notices.join('\n\n'))
if (release) {
  const {name,version,description,repository,type,exports} = JSON.parse(await readFile('package.json','utf8'))
  await writeFile(`${out}/package.json`,JSON.stringify({name,version,description,repository,type,exports},null,2)+'\n')
  for (const file of ['gui','NOTICE','README.md','docs/selection.png'])
    await cp(file,`${out}/${file}`,{recursive:true})
  const archive=`${name}-${version}.zip`
  await rm(`dist/${archive}`,{force:true})
  execFileSync('zip',['-qr',archive,name],{cwd:'dist'})
}

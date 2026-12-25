// Build the Sites Worker from an explicit allowlist of the gym's UI assets.
import {readFileSync as read, writeFileSync as write, mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {build} from 'esbuild'
import {uiModules} from '../../host/assets.mjs'
import {models} from '../../agents.mjs'

process.chdir(fileURLToPath(new URL('..',import.meta.url)))
const modules='../node_modules/'
const initial = {models, workday:'Connect', tenant:'', connected:[], runs:[]}
const html=read('../public/index.html','utf8')
const assets={
  '/':['text/html; charset=utf-8',html],
  '/favicon.svg':['image/svg+xml',read('../public/favicon.svg','utf8')],
  '/gym.svg':['image/svg+xml',read('../public/gym.svg','utf8')],
  '/runs.svg':['image/svg+xml',read('../public/runs.svg','utf8')],
  '/style.css':['text/css; charset=utf-8',read('../public/style.css','utf8')],
  '/inter.woff2':['font/woff2',read(modules+'@fontsource-variable/inter/files/inter-latin-wght-normal.woff2','base64')],
  '/inter-license.txt':['text/plain',read(modules+'@fontsource-variable/inter/LICENSE','utf8')],
}
// One JS response keeps every import on the same release during a rollout.
const ui = await build({
  absWorkingDir:resolve('../public'), entryPoints:['app.js'], bundle:true, format:'esm', write:false, metafile:true,
})
for (const file of Object.keys(ui.metafile.inputs)) {
  if (!uiModules.includes(file)) throw Error('Unexpected UI dependency: '+file)
}
assets['/app.js'] = ['text/javascript; charset=utf-8',ui.outputFiles[0].text]
const source = [html,...uiModules.map(name=>read('../public/'+name,'utf8'))]
for(const [id,name] of Object.entries({claude:'claude',gemini:'googlegemini',openai:'openai'}))
  assets['/'+id+'.svg']=['image/svg+xml',read(modules+'simple-icons/icons/'+name+'.svg','utf8')]
const icons = new Set(['pause','rotate-ccw','play','minimize-2','maximize-2'])
for(const [,name] of source.join('\n').matchAll(/(?:\/icons\/|icon\(')([a-z0-9-]+)/g))icons.add(name)
for(const name of icons)assets['/icons/'+name+'.svg']=['image/svg+xml',read(modules+'lucide-static/icons/'+name+'.svg','utf8')]
mkdirSync('dist/server',{recursive:true})
mkdirSync('dist/.openai',{recursive:true})
write('dist/.openai/hosting.json', JSON.stringify({project_id:process.env.SITE_PROJECT_ID,d1:'DB',r2:'BUCKET'}))
await build({
  absWorkingDir:resolve('.'),entryPoints:['worker/index.js'], bundle:true, format:'esm', outfile:'dist/server/index.js',
  footer:{js:'const assets='+JSON.stringify(assets)+'\nconst initial='+JSON.stringify(initial)}
})
console.log(Object.keys(assets).length+' public assets, no local state')

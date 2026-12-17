// Build the Sites Worker from an explicit allowlist of the gym's UI assets.
import {readFileSync as read, writeFileSync as write, mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {uiModules} from '../../assets.mjs'
import {models} from '../../agents.mjs'

process.chdir(fileURLToPath(new URL('..',import.meta.url)))
const modules='../node_modules/'
const initial = {models, hosted:true, workday:'Connect', tenant:'', connected:[], runs:[]}
const html=read('../public/index.html','utf8')
const assets={
  '/':['text/html; charset=utf-8',html],
  '/favicon.svg':['image/svg+xml',read('../public/favicon.svg','utf8')],
  '/style.css':['text/css; charset=utf-8',read('../public/style.css','utf8')],
  '/inter.woff2':['font/woff2',read(modules+'@fontsource-variable/inter/files/inter-latin-wght-normal.woff2','base64')],
  '/inter-license.txt':['text/plain',read(modules+'@fontsource-variable/inter/LICENSE','utf8')],
}
const source = [html]
for(const name of uiModules){
  const script = read('../public/'+name,'utf8')
  assets['/'+name] = ['text/javascript; charset=utf-8',script]
  source.push(script)
}
for(const [id,name] of Object.entries({claude:'claude',gemini:'googlegemini',openai:'openai'}))
  assets['/'+id+'.svg']=['image/svg+xml',read(modules+'simple-icons/icons/'+name+'.svg','utf8')]
const icons = new Set(['pause','rotate-ccw','play','minimize-2','maximize-2'])
for(const [,name] of source.join('\n').matchAll(/(?:\/icons\/|icon\(')([a-z0-9-]+)/g))icons.add(name)
for(const name of icons)assets['/icons/'+name+'.svg']=['image/svg+xml',read(modules+'lucide-static/icons/'+name+'.svg','utf8')]
mkdirSync('dist/server',{recursive:true})
mkdirSync('dist/.openai',{recursive:true})
write('dist/.openai/hosting.json', JSON.stringify({project_id:process.env.SITE_PROJECT_ID,d1:'DB'}))
write('dist/server/index.js',read('worker/index.js','utf8')+'\nconst assets='+JSON.stringify(assets)+'\nconst initial='+JSON.stringify(initial)+'\n')
console.log(Object.keys(assets).length+' public assets, no local state')

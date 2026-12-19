import { readFile } from 'node:fs/promises'
import { replay } from '../research.mjs'

if (!process.argv[2]) throw Error('Usage: npm run replay -- path/to/evidence.json')
const packet = JSON.parse(await readFile(process.argv[2], 'utf8'))
// The checksum is a corruption check. Establish provenance independently.
console.log(JSON.stringify(replay(packet), null, 2))

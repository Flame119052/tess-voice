import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync } from 'node:fs'
const source = readFileSync('assets/icon.svg', 'utf8')
function render(name, svg, width) {
  writeFileSync(
    'assets/' + name + '.png',
    new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng(),
  )
}
render('app', source, 1024)
const mark = source.match(/<path id="voice" [^>]+\/>/)[0]
for (const [name, stroke] of [
  ['tray', '#fff'],
  ['trayTemplate', '#000'],
  ['tray-live', '#ff5148'],
]) {
  render(
    name,
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="20 21 88 88">${mark.replace(/stroke="[^"]+"/, `stroke="${stroke}"`)}</svg>`,
    96,
  )
}

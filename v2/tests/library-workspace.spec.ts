import {test,jasper,expect} from './support/fixture'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {crc32,deflateRawSync} from 'node:zlib'

// A real compressed Office Open XML fixture with sparse cells, shared
// strings, inline text, number formats and a cached formula value.
function workbook(){
  const parts:Record<string,string>={
    'xl/workbook.xml':'<workbook xmlns:r="urn:relationships"><sheets><sheet name="Materials" r:id="rId2"/><sheet name="Budget" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml':'<sst><si><t>Material</t></si><si><r><t>Uni</t></r><r><t>ts</t></r></si></sst>',
    'xl/styles.xml':'<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="10"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Share</t></is></c><c r="C1" t="str"><v>Due</v></c></row><row><c r="A2" s="1"><f>1/4</f><v>0.25</v></c><c r="C2" s="2"><v>46023</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml':'<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row><c r="A2" t="str"><v>Birch</v></c><c r="B2"><v>12</v></c></row><row><c r="A3" t="str"><v>Oak</v></c><c r="B3"><v>3</v></c></row></sheetData></worksheet>'
  }
  const local:Buffer[]=[],central:Buffer[]=[]
  let offset=0
  for(const [path,text] of Object.entries(parts)){
    const data=Buffer.from(text),packed=deflateRawSync(data)
    const name=Buffer.from(path)
    const item=Buffer.alloc(30),dir=Buffer.alloc(46)
    item.writeUInt32LE(0x04034b50)
    item.writeUInt16LE(20,4)
    item.writeUInt16LE(8,8)
    item.writeUInt32LE(crc32(data),14)
    item.writeUInt32LE(packed.length,18)
    item.writeUInt32LE(data.length,22)
    item.writeUInt16LE(name.length,26)
    dir.writeUInt32LE(0x02014b50)
    item.copy(dir,6,4,30)
    dir.writeUInt32LE(offset,42)
    offset+=item.length+name.length+packed.length
    local.push(item,name,packed)
    central.push(dir,name)
  }
  const end=Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(Object.keys(parts).length,8)
  end.writeUInt16LE(Object.keys(parts).length,10)
  end.writeUInt32LE(Buffer.concat(central).length,12)
  end.writeUInt32LE(offset,16)
  return Buffer.concat([...local,...central,end])
}
test('Files indexes unopened chats, follows linked headings and exports the exact note without changing the conversation',async({hq:{page,dir,app,server,resize}})=>{
  const folder=join(dir,'Library')
  await mkdir(folder)
  const main=join(folder,'Details.md')
  const saved=join(dir,'copy.md')
  const note='# Agenda\n\n## Materials\n\nSelect warm finishes.'
  await writeFile(main,'# Overview\n\n[Open the plan](Team%20plan.md#materials)\n\n[Outside](../outside.md)')
  await writeFile(join(folder,'Team plan.md'),note)
  await writeFile(join(dir,'outside.md'),'Other document')
  await app.evaluate(({dialog},path)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:path})},saved)
  for(const sid of ['jasper-other','atlas-meeting','jasper-meeting']){
    server.threads.set(sid,[{role:'assistant',row_id:2,timestamp:1680000000,text:'[Notes]('+main+')'}])
    server.titles.set(sid,sid==='jasper-other'?'April plans':'March meeting')
  }
  await jasper(page)
  await page.locator('#composer').fill('Keep my outline')
  await page.locator('.place-bar').getByRole('button',{name:'Files'}).click()
  const library=page.locator('.workspace-files')
  await expect(library.getByRole('button',{name:/Details\.md/})).toContainText('2 mentions')
  expect(server.calls.some(c=>c.method==='session.resume'&&c.params.session_id==='jasper-other')).toBe(false)
  await library.getByLabel('File date').selectOption('1')
  await expect(library.getByText('Details.md')).toHaveCount(0)
  await library.getByLabel('File date').selectOption('all')
  await library.getByLabel('File scope').selectOption('account')
  await expect(library.getByRole('button',{name:/Details\.md/})).toHaveCount(2,{timeout:30000})
  await library.getByLabel('Search files').fill('April plans')
  await library.getByRole('button',{name:/Details\.md/}).click()
  const dialog=page.locator('.file-dialog')
  await expect(dialog.getByLabel('Source chat',{exact:true})).toBeVisible()
  await dialog.getByRole('button',{name:'Open the plan'}).click()
  await expect(dialog.getByRole('heading',{name:'Materials'})).toBeFocused()
  await dialog.getByLabel('Jump to heading').selectOption('0')
  await expect(dialog.getByRole('heading',{name:'Agenda'})).toBeFocused()
  await dialog.getByRole('button',{name:'Save a copy'}).click()
  await expect.poll(()=>readFile(saved,'utf8').catch(()=>'')).toBe(note)
  await dialog.getByRole('button',{name:'Back to note'}).click()
  await dialog.getByRole('button',{name:'Outside',exact:true}).click()
  await expect(dialog.getByRole('alert')).toContainText('outside the selected folder')
  await expect(dialog).not.toContainText('Other document')
  await page.keyboard.press('Escape')
  await library.getByLabel('Search files').fill('')
  await resize(520,500)
  for(const theme of ['light','dark'] as const){
    await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'})
    await page.screenshot({path:'test-results/index-'+theme+'.png',scale:'css'})
    expect(await library.evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0)
  }
  const row=library.getByRole('button',{name:/Details\.md/}).filter({hasText:'Jasper'})
  await row.click()
  await dialog.getByRole('button',{name:'Pin to Tiles'}).click()
  await expect(dialog.getByRole('button',{name:'Unpin from Tiles'})).toBeVisible()
  await dialog.getByRole('button',{name:'Hide from Files'}).click()
  const owner = server.profiles.find(profile=>profile.name==='default')!
  const pinsKey = 'hermes-hq-sync.pins'
  owner.ui_meta_revisions[pinsKey]++
  owner.ui_meta[pinsKey].data.pins[0].label = 'Mobile revision'
  await dialog.getByRole('button',{name:'Hide and unpin'}).click()
  await expect(dialog.getByRole('alert')).toContainText('Tiles changed')
  expect(owner.ui_meta[pinsKey].data.pins[0].label).toBe('Mobile revision')
  await dialog.getByRole('button',{name:'Hide from Files'}).click()
  await dialog.getByRole('button',{name:'Hide and unpin'}).click()
  await expect(row).toHaveCount(0)
  await expect(library.getByRole('button',{name:/Details\.md/})).toContainText('Atlas')
  expect((await page.evaluate(()=>window.hq.call('tiles',{action:'list'}))).pins).toHaveLength(0)
  await library.getByRole('button',{name:'Hidden files (1)'}).click()
  await row.click()
  await dialog.getByRole('button',{name:'Restore in Files'}).click()
  await library.getByRole('button',{name:'Show visible files'}).click()
  await row.click()
  await dialog.getByLabel('Source chat',{exact:true}).selectOption('jasper-other')
  await dialog.getByRole('button',{name:'Open source chat'}).click()
  await expect(page.locator('.chat-title')).toContainText('April plans')
  await page.getByRole('button',{name:'Bot Chat',exact:true}).click()
  await expect(page.locator('#composer')).toHaveValue('Keep my outline')
})

test('workbook sheets sort and filter cached values at minimum size, with a safe damaged workbook fallback',async({hq:{page,dir,server,resize}})=>{
  const good=join(dir,'Supplies.xlsx'),bad=join(dir,'Damaged.xlsx')
  await writeFile(good,workbook())
  await writeFile(bad,'not a workbook')
  server.threads.set('jasper-studio',[{role:'assistant',row_id:1,text:'[Work]('+good+') [Other]('+bad+')'}])
  await jasper(page)
  await resize(520,500)
  await page.locator('.place-bar').getByRole('button',{name:'Files'}).click()
  const files=page.locator('.workspace-files')
  await files.getByRole('button',{name:/Supplies\.xlsx/}).click()
  const dialog=page.locator('.file-dialog')
  await dialog.getByRole('button',{name:'Units',exact:true}).click()
  await expect(dialog.locator('tbody tr').first()).toContainText('Oak')
  await dialog.getByLabel('Filter rows').fill('birch')
  await expect(dialog.locator('tbody tr')).toHaveCount(1)
  await expect(dialog.getByRole('button',{name:'Copy filtered rows'})).toBeVisible()
  await dialog.getByRole('tab',{name:'Budget',exact:true}).click()
  await expect(dialog.locator('tbody')).toContainText('25.00%')
  await expect(dialog.locator('tbody')).toContainText('2026')
  await expect(dialog.locator('tbody')).not.toContainText('1/4')
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
  await page.screenshot({path:'test-results/workbook-dark.png',scale:'css'})
  await page.keyboard.press('Escape')
  await files.getByRole('button',{name:/Damaged\.xlsx/}).click()
  await expect(dialog).toContainText('No workbook preview')
  await expect(dialog.getByRole('button',{name:'Save a copy'})).toBeVisible()
})

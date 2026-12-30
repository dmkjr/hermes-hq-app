import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { AxeBuilder } from '@axe-core/playwright'
import { expect, jasper, test, type Session } from './support/fixture'

// Build real ZIP entries in memory. Sheet names, relationship IDs, part names
// and display order are deliberately independent of one another.
function archive(parts: Record<string, string>) {
  const chunks: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [path, source] of Object.entries(parts)) {
    const name = Buffer.from(path)
    const bytes = Buffer.from(source)
    const compressed = deflateRawSync(bytes)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(bytes), 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(bytes.length, 22)
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50)
    local.copy(entry, 6, 4)
    entry.writeUInt32LE(offset, 42)
    chunks.push(local, name, compressed)
    directory.push(entry, name)
    offset += local.length + name.length + compressed.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(directory.length / 2, 8)
  end.writeUInt16LE(directory.length / 2, 10)
  end.writeUInt32LE(Buffer.concat(directory).length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, ...directory, end])
}

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageNS = 'http://schemas.openxmlformats.org/package/2006'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
const sheet = (rows: string) => `<worksheet xmlns="${ns}"><sheetData>${rows}</sheetData></worksheet>`
const longCell = 'Swatch reference\n' + 'WX39'.repeat(1024) + 'needle\tOak, "smoked"\nsecond line'
const label = 'Materials & samples'
const header = 'Name\tUnits\tNotes\tReady'
const cedar = 'Cedar\t12\t"' + longCell.replaceAll('"', '""') + '"\tTRUE'
const birch = 'Birch\t2\tKeep\tFALSE'
const fir = 'Fir\t2\tKeep\t100'
const notReady = '\t\t\tFALSE'
const blank = '\t\t\t'
const original = [header, cedar, notReady, blank, birch, blank, fir].join('\n')

function workbook() {
  return {
    '[Content_Types].xml': `<Types xmlns="${packageNS}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
      <Override PartName="/xl/sharedStrings.xml" ContentType="${mime}.sharedStrings+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/>
      ${['items', 'empty', 'sheet1', 'totals']
        .map(
          (name) => `<Override PartName="/xl/worksheets/${name}.xml" ContentType="${mime}.worksheet+xml"/>`,
        )
        .join('')}
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageNS}/relationships">
      <Relationship Id="book" Type="${rel}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>
      <sheet name="Materials &amp; samples" sheetId="19" r:id="stock"/>
      <sheet name="Internal" sheetId="3" state="veryHidden" r:id="private"/>
      <sheet name="Empty" sheetId="14" r:id="empty"/>
      <sheet name="Costs" sheetId="8" r:id="prices"/>
    </sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageNS}/relationships">
      <Relationship Id="styles" Type="${rel}/styles" Target="styles.xml"/>
      <Relationship Id="strings" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/>
      <Relationship Id="prices" Type="${rel}/worksheet" Target="/xl/worksheets/totals.xml"/>
      <Relationship Id="empty" Type="${rel}/worksheet" Target="worksheets/empty.xml"/>
      <Relationship Id="private" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="stock" Type="${rel}/worksheet" Target="worksheets/items.xml"/>
    </Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${ns}"><cellXfs count="2">
      <xf numFmtId="0"/><xf numFmtId="7" applyNumberFormat="1"/>
    </cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<sst xmlns="${ns}"><si><t>Name</t></si>
      <si><r><t>Ce</t></r><r><t>dar</t></r><rPh sb="0" eb="5"><t>Phonetic hint</t></rPh></si></sst>`,
    'xl/worksheets/items.xml': sheet(`
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="str"><v>Units</v></c>
        <c r="C1" t="str"><v>Notes</v></c><c r="D1" t="str"><v>Ready</v></c></row>
      <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>12</v></c>
        <c r="C2" t="inlineStr"><is><t xml:space="preserve">${longCell}</t></is></c>
        <c r="D2" t="b"><v>1</v></c></row>
      <row r="3"><c r="A3" t="s"/><c r="D3" t="b"><f>NOT(TRUE)</f></c></row>
      <row r="5"><c r="A5" t="str"><v>Birch</v></c><c r="B5"><f>SUM(100,200)</f><v>2</v></c>
        <c r="C5" t="str"><v>Keep</v></c><c r="D5" t="b"><v>0</v></c></row>
      <row r="6"/>
      <row r="7"><c r="A7" t="str"><v>Fir</v></c><c r="B7"><v>2</v></c>
        <c r="C7" t="str"><v>Keep</v></c><c r="D7"><f>1+99</f></c></row>`),
    'xl/worksheets/sheet1.xml': sheet('<row><c t="str"><v>Hidden material</v></c></row>'),
    'xl/worksheets/empty.xml': sheet(''),
    'xl/worksheets/totals.xml': sheet(`
      <row><c t="str"><v>Price</v></c><c t="str"><v>${'Long heading '.repeat(80)}</v></c></row>
      <row><c s="1"><v>2.5</v></c><c t="str"><v>Display A</v></c></row>
      <row><c s="1"><v>-3.25</v></c><c t="str"><v>Display B</v></c></row>
      <row><c s="1"><v>2.15</v></c><c t="str"><v>Display C</v></c></row>`),
  }
}

async function openFiles({ page, dir, server }: Session, files: Record<string, Buffer | string>) {
  const paths = []
  for (const [name, body] of Object.entries(files)) {
    const path = join(dir, name)
    await writeFile(path, body)
    paths.push('MEDIA: ' + path)
  }
  const reply = server.threads.get('jasper-main')!.at(-1)!
  reply.text = reply.content = paths.join('\n')
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (value) => {
      document.body.dataset.copied = value
    }
  })
  await jasper(page)
  await page.locator('#composer').fill('Keep the original outline')
  return {
    dialog: page.locator('.file-dialog'),
    clipboard: () => page.evaluate(() => document.body.dataset.copied),
    open: (name: string) =>
      page.locator('.message .file-chip button').filter({ hasText: name }).press('Enter'),
  }
}

test('XLSX retains sparse rows, stable source numbers and complete cell boundaries in every copy mode', async ({
  hq,
}, info) => {
  const { page, resize, server } = hq
  const { dialog, open, clipboard } = await openFiles(hq, { 'Inventory.xlsx': archive(workbook()) })
  await open('Inventory.xlsx')
  const rows = dialog.locator('tbody tr')
  const picker = dialog.getByRole('tablist', { name: 'Sheets', exact: true })
  const tab = (name: string) => picker.getByRole('tab', { name, exact: true })
  const filter = dialog.getByLabel('Filter rows')
  const button = (name: string) => dialog.getByRole('button', { name, exact: !name.includes(' in row ') })
  const units = dialog.getByRole('columnheader', { name: /Units/ })
  const copy = async (name: string, expected: string) => {
    await button(name).press('Enter')
    await expect.poll(clipboard).toBe(expected)
  }
  await expect(picker.getByRole('tab')).toHaveText([label, 'Empty', 'Costs'])
  await expect(rows).toHaveCount(6)
  await expect(dialog.locator('tbody th')).toHaveText(['2', '3', '4', '5', '6', '7'])
  // A formula saved without its value is worked out. One saved with it keeps it.
  await expect(rows.nth(1).locator('.copy-cell')).toHaveText(['', '', '', 'FALSE'])
  await expect(rows.last().locator('.copy-cell')).toHaveText(['Fir', '2', 'Keep', '100'])
  for (const index of [2, 4])
    await expect(rows.nth(index).locator('.copy-cell')).toHaveText(['', '', '', ''])
  await expect(dialog).not.toContainText(/NOT\(TRUE\)|SUM\(|1\+99|Hidden material|Phonetic hint/)
  await expect(rows.first().locator('.copy-cell').nth(2)).toHaveText(longCell)
  for (const [width, height] of [
    [1440, 900],
    [520, 500],
  ]) {
    await resize(width, height)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
      const bounds = await dialog.locator('.table-scroll').evaluate((grid) => {
        const body = grid.closest('.dialog-body')!
        const cell = grid.querySelector('tbody tr:first-child td:nth-child(4) button')!
        return [grid.scrollWidth, grid.clientWidth, cell.clientHeight, body.scrollWidth - body.clientWidth]
      })
      expect(bounds[0]).toBeLessThan(bounds[1] * 3)
      expect(bounds[2]).toBeGreaterThanOrEqual(28)
      expect(bounds[2]).toBeLessThan(height * 0.2)
      expect(bounds[3]).toBeLessThanOrEqual(1)
      await dialog.screenshot({
        path: info.outputPath(`inventory-${width}-${colorScheme}.png`),
        scale: 'css',
      })
    }
  }
  const scan = await new AxeBuilder({ page }).setLegacyMode().include('.file-table').analyze()
  expect(scan.violations.filter((v) => ['critical', 'serious'].includes(v.impact || ''))).toEqual([])
  await button('Copy CSV').press('Tab')
  await expect(button('Name')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(units.getByRole('button')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(button('Copy Units in row 2')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(button('Copy Notes in row 2')).toBeFocused()
  await page.keyboard.press('PageDown')
  expect(await button('Copy Notes in row 2').evaluate((cell) => cell.scrollTop)).toBeGreaterThan(0)
  await page.keyboard.press('PageUp')
  expect(await button('Copy Notes in row 2').evaluate((cell) => cell.scrollTop)).toBe(0)
  await page.keyboard.press('ArrowDown')
  await expect(button('Copy Notes in row 3')).toBeFocused()
  await page.keyboard.press('End')
  await expect(button('Copy row 3')).toBeFocused()
  await page.keyboard.press('Home')
  await expect(button('Copy Name in row 3')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(tab(label)).toBeFocused()
  await filter.fill('NEEDLE')
  await expect(rows).toHaveCount(1)
  await expect(filter).toBeFocused()
  await expect(rows.locator('mark')).toHaveText('needle')
  await expect(rows.locator('mark')).toBeInViewport()
  await dialog.screenshot({ path: info.outputPath('match-small.png'), scale: 'css' })
  await copy('Copy Notes in row 2', longCell)
  await copy('Copy row 2', cedar)
  await copy('Copy filtered rows', header + '\n' + cedar)
  await copy('Copy CSV', 'Name,Units,Notes,Ready\nCedar,12,"' + longCell.replaceAll('"', '""') + '",TRUE')
  await filter.fill('absent')
  await expect(dialog).toContainText('No matching rows')
  await expect(rows).toHaveCount(0)
  await copy('Copy original order', original)
  await filter.fill('keep')
  await units.getByRole('button').press('Enter')
  await expect(units).toHaveAttribute('aria-sort', 'ascending')
  await expect(dialog.locator('tbody th')).toHaveText(['5', '7'])
  await copy('Copy filtered rows', [header, birch, fir].join('\n'))
  await copy('Copy original order', original)
  await filter.fill('')
  await expect(dialog.locator('tbody th')).toHaveText(['5', '7', '2', '3', '4', '6'])
  await copy('Copy table', [header, birch, fir, cedar, notReady, blank, blank].join('\n'))
  await units.getByRole('button').press('Enter')
  await expect(dialog.locator('tbody th')).toHaveText(['2', '5', '7', '3', '4', '6'])
  await button('Clear sort').press('Enter')
  await expect(dialog.locator('tbody th')).toHaveText(['2', '3', '4', '5', '6', '7'])
  await button('Show text').press('Enter')
  await expect(dialog.locator('pre')).toHaveText(original)
  await copy('Copy text', original)
  await tab(label).press('ArrowRight')
  await expect(tab('Empty')).toBeFocused()
  await expect(tab('Empty')).toHaveAttribute('aria-selected', 'true')
  await expect(dialog).toContainText('This sheet is empty.')
  await expect(rows).toHaveCount(0)
  await tab('Costs').click()
  await expect(filter).toHaveValue('')
  await expect(button('Copy Price in row 2')).toHaveText(/^\$2[.,]50$/)
  await button('Price').press('Enter')
  await expect(dialog.locator('tbody th')).toHaveText(['3', '4', '2'])
  await button('Price ↑').press('Enter')
  await expect(dialog.locator('tbody th')).toHaveText(['2', '4', '3'])
  await button('Price ↓').press('Enter')
  await expect(dialog.locator('tbody th')).toHaveText(['2', '3', '4'])
  expect(await dialog.locator('thead').evaluate((el) => el.clientHeight)).toBeLessThan(100)
  await tab(label).click()
  await expect(units).toHaveAttribute('aria-sort', 'none')
  await expect(rows).toHaveCount(6)
  await page.keyboard.press('Escape')
  await expect(page.locator('#composer')).toHaveValue('Keep the original outline')
  expect(server.calls.filter((c) => ['prompt.submit', 'file.attach'].includes(c.method))).toEqual([])
})

test('a workbook never substitutes an unrelated worksheet for an invalid or external relationship', async ({
  hq,
}) => {
  const book = workbook()
  const files: Record<string, Buffer> = {}
  for (const [name, target] of [
    ['External', 'TargetMode="External" Target="https://example.invalid/book.xml"'],
    ['Unresolved', 'Target="worksheets/missing.xml"'],
    ['Parent', 'Target="../worksheets/items.xml"'],
  ]) {
    files[name + '.xlsx'] = archive({
      ...book,
      'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>
        <sheet name="Wrong sheet" sheetId="1" r:id="unsafe"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="unsafe" ${target}/></Relationships>`,
    })
  }
  files['Broken.xlsx'] = archive({ ...book, 'xl/worksheets/items.xml': '<worksheet><sheetData>' })
  files['Invalid.xlsx'] = archive({
    ...book,
    'xl/worksheets/items.xml': sheet('<row r="5"><c r="A9"><v>6</v></c></row>'),
  })
  files['Ambiguous.xlsx'] = archive({
    ...book,
    'xl/_rels/workbook.xml.rels': book['xl/_rels/workbook.xml.rels'].replace('Id="private"', 'Id="stock"'),
  })
  files['Expanded.xlsx'] = archive({
    ...book,
    'xl/sharedStrings.xml': `<sst xmlns="${ns}"><si><t>${'X'.repeat(32767)}</t></si></sst>`,
    'xl/worksheets/items.xml': sheet('<row><c t="s"><v>0</v></c></row>'.repeat(500)),
  })
  const external: string[] = []
  await hq.page.route('https://example.invalid/**', (route) => {
    external.push(route.request().url())
    return route.abort()
  })
  const { dialog, open } = await openFiles(hq, files)
  for (const name of Object.keys(files)) {
    await open(name)
    await expect(dialog).toContainText('No workbook preview')
    await expect(dialog).not.toContainText('Hidden material')
    await expect(dialog.getByRole('button', { name: 'Save a copy' })).toBeEnabled()
    await hq.page.keyboard.press('Escape')
  }
  expect(external).toEqual([])
})

test('Files opens by menu, pin and search with bounded sparse previews and a readable fallback', async ({
  hq,
}) => {
  const { page, resize, server } = hq
  const book = workbook()
  book['xl/workbook.xml'] = book['xl/workbook.xml'].replaceAll('r:', 'rel:').replace('xmlns:r=', 'xmlns:rel=')
  book['xl/worksheets/items.xml'] = sheet(`
    <row r="1"><c r="A1" t="str"><v>Product</v></c></row>
    <row r="103"><c r="A103" t="str"><v>Row 103</v></c></row>
    <row r="1048576"><c r="A1048576" t="str"><v>Last row</v></c></row>`)
  const { dialog, clipboard } = await openFiles(hq, {
    'Planning.xlsx': archive(book),
    'Broken.csv': 'Label,Notes\nCedar,"Unfinished',
    'Stock.tsv': 'Item\tNote\nMaple\t"Warm\twood"\n\nOak\tCool\n',
  })
  await resize(520, 500)
  const rail = page.getByRole('navigation', { name: 'Workspace' })
  const files = page.locator('.workspace-files')
  const open = (name: string) => files.getByRole('button').filter({ hasText: name }).press('Enter')
  const back = async () => {
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('#composer')).toHaveValue('Keep the original outline')
    await expect(page.locator('.chat-title')).toContainText('Jasper')
  }
  await rail.getByRole('button', { name: 'More', exact: true }).click()
  await page
    .getByRole('group', { name: 'More destinations' })
    .getByRole('button', { name: 'Files', exact: true })
    .click()
  await open('Planning.xlsx')
  await expect(dialog).toContainText('Showing 1000 of 1048575 rows')
  await expect(dialog.locator('tbody tr')).toHaveCount(100)
  await dialog.getByRole('button', { name: 'Show more rows' }).press('Enter')
  await expect(dialog.locator('tbody tr')).toHaveCount(200)
  await dialog.getByLabel('Filter rows').fill('row')
  await expect(dialog.locator('tbody th')).toHaveText(['103'])
  await dialog.getByRole('button', { name: 'Copy filtered rows' }).press('Enter')
  await expect.poll(clipboard).toBe('Product\nRow 103')
  await back()
  await rail.locator('.place-bar').getByRole('button', { name: 'Files', exact: true }).click()
  await open('Broken.csv')
  await expect(dialog.locator('pre')).toHaveText('Label,Notes\nCedar,"Unfinished')
  await expect(dialog.locator('table')).toHaveCount(0)
  await back()
  await rail.getByRole('button', { name: 'Search', exact: true }).click()
  const find = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
  await find.fill('Files')
  await find.press('Enter')
  await open('Stock.tsv')
  await expect(dialog.locator('tbody tr')).toHaveCount(3)
  await dialog.getByRole('button', { name: 'Copy table' }).press('Enter')
  await expect.poll(clipboard).toBe('Item\tNote\nMaple\t"Warm\twood"\n\t\nOak\tCool')
  await back()
  expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
})

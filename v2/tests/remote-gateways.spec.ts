import {base,installStudio} from './support/studio'
import {readBoard,reviseBoard,studioFiles} from './support/remote-library'
import type { ElectronApplication, Page } from '@playwright/test'
import { expect, Fixture, jasper, test } from './support/fixture'
import { checkRemoteChat } from './support/remote-chat'

const button = (page: Pick<Page, 'getByRole'>, name: string) => page.getByRole('button', { name, exact: true })
const signInAttempts = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as typeof globalThis & { studioAttempts: number }).studioAttempts)



test.use({ withWorkspace: true })

async function checkRemoteSettings(page: Page, studio: Fixture) {
  await button(page, 'Settings').click()
  const panel = page.getByRole('dialog', { name: 'Settings', exact: true })
  const nav = panel.getByRole('navigation')
  const open = (name: string) => nav.getByRole('button', { name, exact: true }).click()
  for (const name of ['Advanced settings', 'Memory settings', 'Model & reasoning'])
    await expect(nav.getByRole('button', { name, exact: true })).toBeVisible()
  await open('Read aloud')
  await expect(panel.getByText('Speaking voice for Jasper')).toBeVisible()
  await expect(panel.getByLabel('Microphone')).toHaveCount(0)
  const finder = nav.getByRole('combobox', { name: 'Search settings' })
  await finder.fill('microphone')
  await expect(nav.getByRole('option', { name: /^Microphone/ })).toHaveCount(0)
  await finder.fill('gateway transcription')
  await finder.press('Enter')
  await expect(panel.getByRole('switch', { name: 'Gateway transcription' })).toBeFocused()
  await expect(panel.getByRole('switch', { name: 'Gateway transcription' })).not.toBeChecked()
  await expect(finder).toHaveValue('gateway transcription')
  await nav.getByRole('button', { name: 'Clear settings search' }).click()
  await open('Vault')
  await expect(panel.getByText('Notes account')).toBeVisible()
  await expect(panel.getByRole('button', { name: /Add to Vault|Keys & environment/ })).toHaveCount(0)
  await open('Usage')
  await expect(panel.getByText('Studio local')).toBeVisible()
  await expect(panel.getByText('Usage analytics')).toHaveCount(0)
  await open('System status')
  await expect(panel.getByText('Ready', { exact: true })).toBeVisible()
  await expect(panel.getByText('Hermes Console')).toHaveCount(0)
  await open('About HQ Bot')
  await expect(panel.getByText('Remote gateway')).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await button(page, 'Search').click()
  const find = page.getByRole('dialog', { name: 'Search' })
  await find.getByRole('combobox').fill('Advanced settings')
  await expect(find.getByRole('option', { name: /^Advanced settings/ }).first()).toBeVisible()
  await find.getByRole('combobox').fill('')
  await page.keyboard.press('Escape')
  await expect(find).toBeHidden()
  const rail = page.locator('.place-bar')
  await expect(rail.getByRole('button', { name: 'Kanban', exact: true })).toBeVisible()
  await rail.getByRole('button', { name: 'Jobs', exact: true }).click()
  await expect(page.getByRole('main', { name: 'Jobs' })).toContainText('Morning briefing')
  const browse = page.getByRole('button', { name: /Browse Blueprints/ })
  await expect(browse).toHaveCount(0)
  await button(page,'New job').click()
  const jobs=page.locator('.jobs-workspace')
  await jobs.getByLabel('Blueprint',{exact:true}).selectOption('agenda')
  await expect(button(page,'Review blueprint')).toBeDisabled()
  await jobs.getByLabel('Team',{exact:true}).fill('South')
  await button(page,'Review blueprint').click()
  await expect(jobs).toContainText('Team · South')
  await button(page,'Create job').click()
  await jobs.getByRole('button',{name:/Morning briefing/}).click()
  await button(page,'History').click()
  await expect(jobs).toContainText('First result')
  await button(page,'Edit').click()
  await expect(jobs).toContainText('Script-only job')
  await expect(jobs).toContainText('Europe/Paris')
  await expect(jobs.getByLabel('Instructions for Jasper')).toHaveCount(0)
  await jobs.getByLabel('Name',{exact:true}).fill('Room counts')
  await button(page,'Save changes').click()
  await expect(jobs.locator('.job-editor')).toHaveCount(0)
  const result=await page.evaluate(()=>window.hq.call('jobDetails',{id:'studio-0',profile:'jasper',action:'get'}))
  expect(result.job?.name).toBe('Room counts')

  studio.jobs.set('jasper', [])
  await button(page, 'Refresh jobs').click()
  await expect(browse).toBeVisible()
  const search = jobs.getByRole('searchbox')
  await search.fill('Agenda')
  await expect(browse).toHaveCount(0)
  await search.clear()
  await browse.click()
  await page.getByRole('menuitem', { name: 'Agenda' }).click()
  await expect(jobs.getByLabel('Blueprint', { exact: true })).toHaveValue('agenda')
  await expect(jobs.getByLabel('Team', { exact: true })).toBeVisible()
  await button(page, 'Cancel').click()
  await rail.getByRole('button', { name: 'Chat', exact: true }).click()
}

test('More → Gateways signs into a separate HQ chat and preserves the local draft', async ({
  hq: { app, page, resize, server },
}) => {
  test.setTimeout(120000)
  const studio = new Fixture()
  try {
    await installStudio(app, studio)
    await jasper(page)
    const draft = page.locator('#composer')
    await draft.fill('Keep this draft here')
    await page.locator('.bot-button[data-profile="atlas"]').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Set as Main Bot' }).click()
    const bar = page.locator('.place-bar')
    await bar.getByRole('button', { name: 'More' }).click()
    const menu = page.getByRole('group', { name: 'More destinations' })
    await menu.getByRole('button', { name: 'Pin Gateways', exact: true }).click()
    await menu.getByRole('button', { name: 'Gateways', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Gateways' })
    await expect(dialog).toContainText('Local Hermes')
    await button(page, 'Add gateway').click()
    const address = page.getByLabel('Gateway address')
    const name = page.getByLabel('Gateway name (optional)')
    const submit = button(page, 'Sign in with Nous')
    await expect(button(page, 'Continue')).toBeDisabled()
    await address.fill(base)
    await name.fill('Studio')
    await name.press('Enter')
    await expect(submit).toBeFocused()
    await expect(page.getByRole('dialog', { name: 'Add gateway' })).toContainText(base)
    expect(await signInAttempts(app)).toBe(0)
    await submit.click()
    await expect.poll(() => signInAttempts(app)).toBe(1)
    await expect(button(page, 'Cancel sign-in')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(submit).toBeFocused()
    await button(page, 'Back').click()
    await expect(address).toBeFocused()
    await expect(address).toHaveValue(base)
    await expect(name).toHaveValue('Studio')
    expect(app.windows()).toHaveLength(1)

    await name.press('Enter')
    await submit.press('Enter')
    await expect(dialog).toBeHidden()
    await expect.poll(() => app.windows().length).toBe(2)
    const remote = app.windows().find((w) => w !== page)!
    await jasper(remote)
    await expect(remote.getByTitle('Hermes', { exact: true })).toContainText('Main Bot')
    await expect(page.getByTitle('Atlas', { exact: true })).toContainText('Main Bot')
    await checkRemoteChat(remote)
    await checkRemoteSettings(remote, studio)
    await expect(remote.locator('#composer')).toHaveValue('')
    await remote.locator('#composer').fill('Remote only')
    await remote.locator('#composer').press('Enter')
    await expect(remote.locator('.message').last()).toContainText('Received Remote only')
    expect(studio.calls.some((c) => c.method === 'profiles.list')).toBe(true)
    expect(studio.calls.some((c) => c.profile === 'jasper' && c.method === 'prompt.submit')).toBe(true)
    expect(server.calls.some((c) => c.method === 'prompt.submit')).toBe(false)
    await expect(draft).toHaveValue('Keep this draft here')

    await remote.locator('.place-bar').getByRole('button', { name: 'More' }).click()
    await remote
      .getByRole('group', { name: 'More destinations' })
      .getByRole('button', { name: 'Gateways', exact: true })
      .click()
    const selected = remote.getByRole('dialog', { name: 'Gateways' })
    await expect(selected).toContainText('Studio')
    await expect(selected).toContainText('Connected')
    const account = await remote.evaluate(() => window.hq.call('gatewayList', undefined))
    expect(account.active).toBeTruthy()
    expect(account.gateways).toEqual([{ id: account.active, name: 'Studio', base, open: true }])
    await button(remote, 'Sign in again').click()
    await expect(remote.getByLabel('Gateway address')).toHaveValue(base)
    await remote.keyboard.press('Escape')
    await selected.getByRole('button', { name: /^Local Hermes .*Switch$/ }).click()
    await expect(selected).toBeHidden()
    expect(app.windows()).toHaveLength(2)
    await remote.close()

    await resize(520, 500)
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await button(page, 'Search').click()
    const search = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox')
    await search.fill('Gateways')
    await search.press('Enter')
    await dialog.getByRole('button', { name: /^Studio .*Switch$/ }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(() => app.windows().length).toBe(2)
    const reopened = app.windows().find((w) => w !== page)!
    await reopened.getByTitle('Jasper', { exact: true }).click()
    await expect(reopened.locator('.message').last()).toContainText('Received Remote only')
    expect(await signInAttempts(app)).toBe(2)
    // Things that never left this Mac: one queued message and one recording.
    await reopened.evaluate(async () => {
      const samples = 1600
      const data = new ArrayBuffer(44 + samples * 2)
      const view = new DataView(data)
      const tag = (at: number, word: string) => [...word].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
      tag(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); tag(8, 'WAVEfmt ')
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
      view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true)
      view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, samples * 2, true)
      await window.hq.call('memoTakes', { action: 'save', profile: 'jasper', key: 'jasper::', clip: { data, wave: [10], seconds: 0.1 } })
      await window.hq.call('outbox', { action: 'add', id: 'waiting', profile: 'jasper', key: 'jasper::', text: 'Not sent yet', files: [] })
    })
    await reopened.close()
    await bar.getByRole('button', { name: 'Gateways' }).click()
    await button(page, 'Remove Studio').click()
    await expect(page.getByRole('dialog', { name: 'Remove gateway?' })).toContainText(
      'Its drafts, 1 unsent message and 1 voice recording here are deleted')
    await button(page, 'Remove gateway').click()
    await button(page, 'Add gateway').click()
    await expect(address).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(button(page, 'Add gateway')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(draft).toHaveValue('Keep this draft here')
  } finally {
    for (const socket of studio.gateway.clients) socket.terminate()
    studio.gateway.close()
  }
})

test('All Gateways keeps same-named Bots separate and ends only confirmed activity in the owning window',async({hq:{app,page,resize,server}})=>{
  test.setTimeout(150000)
  const studio=new Fixture()
  try {
    await installStudio(app,studio)
    await app.evaluate(({dialog})=>{
      const state=globalThis as typeof globalThis & {studioAttempts:number; switches:number}
      state.studioAttempts=1
      state.switches=0
      dialog.showMessageBoxSync=()=>++state.switches===1?0:1
    })
    await jasper(page)
    await page.locator('#composer').fill('Local only')
    await page.evaluate(address=>window.hq.call('gatewayAdd',{address,name:'Studio'}),base)
    await expect.poll(()=>app.windows().length).toBe(2)
    const remote=app.windows().find(w=>w!==page)!
    await jasper(remote)
    await remote.locator('#composer').fill('Remote only')
    const account=await remote.evaluate(()=>window.hq.call('gatewayList',undefined))
    await remote.evaluate(id=>window.hq.call('gatewayRename',{id,name:'Office'}),account.active)
    await expect(remote.locator('.side-footer').getByRole('button',{name:/Office Connected/})).toBeVisible()
    await remote.evaluate(()=>window.hq.call('gatewayUse',{id:''}))
    await resize(520,500)
    await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'})
    await page.evaluate(()=>{
      // A silent synthetic track exercises permission, MediaRecorder and
      // cleanup without opening any physical microphone.
      const state=window as typeof window & {fixtureInput:MediaStream;fixtureSource:AudioContext}
      const ctx=new AudioContext()
      state.fixtureSource=ctx
      const input=ctx.createMediaStreamDestination()
      state.fixtureInput=input.stream
      navigator.mediaDevices.getUserMedia=async()=>input.stream
    })
    await button(page,'Start voice input').click()
    await expect(button(page,'Discard recording')).toBeVisible()
    const track=()=>page.evaluate(()=>(window as typeof window & {fixtureInput:MediaStream}).fixtureInput.getAudioTracks()[0].readyState)
    await expect.poll(track).toBe('live')
    await page.locator('.place-bar').getByRole('button',{name:'More'}).click()
    await page.getByRole('group',{name:'More destinations'}).getByRole('button',{name:'Gateways',exact:true}).click()
    await page.getByRole('button',{name:/Browse all Bots/}).click()
    const dialog=page.getByRole('dialog',{name:'All Gateways'})
    await dialog.getByRole('searchbox').fill('Jasper')
    await expect(dialog.getByRole('button',{name:/Jasper/})).toHaveCount(2)
    await dialog.getByRole('searchbox').fill('Office Jasper')
    const destination=dialog.getByRole('button',{name:/Jasper/})
    await expect(destination).toHaveCount(1)
    await destination.click()
    await expect.poll(()=>app.evaluate(()=>(globalThis as typeof globalThis & {switches:number}).switches)).toBe(1)
    await expect(dialog).toBeVisible()
    expect(await track()).toBe('live')
    await destination.click()
    await expect(dialog).toBeHidden()
    await expect.poll(track).toBe('ended')
    await expect(remote.locator('#composer')).toHaveValue('Remote only')
    await expect(page.locator('#composer')).toHaveValue('Local only')
    expect([...server.calls,...studio.calls].filter(c=>c.method==='prompt.submit')).toHaveLength(0)
    await page.evaluate(()=>(window as typeof window & {fixtureSource:AudioContext}).fixtureSource.close())
  } finally {
    for(const socket of studio.gateway.clients)socket.terminate()
    studio.gateway.close()
  }
})

test('Studio files keep the source chat, remote version history, saved page and nested repository separate from the Mac',async({hq:{app,page}})=>{
  test.setTimeout(180000)
  const studio=new Fixture()
  try{
    const message=studio.threads.get('jasper-main')!.at(-1)!
    message.text=message.content='[Board](/Studio/Board.html)'
    await installStudio(app,studio)
    await studioFiles(app,base)
    await jasper(page)
    await page.locator('#composer').fill('Local outline')
    await page.evaluate(address=>window.hq.call('gatewayAdd',{address,name:'Studio'}),base)
    await expect.poll(()=>app.windows().length).toBe(2)
    const remote=app.windows().find(w=>w!==page)!
    await jasper(remote)
    await remote.locator('#composer').fill('Remote outline')
    await button(remote,'Files').first().click()
    const library=remote.locator('.workspace-files')
    await library.getByRole('button',{name:/Board\.html/}).click()
    const dialog=remote.locator('.file-dialog')
    await expect(dialog.frameLocator('iframe').locator('h2')).toHaveText('First draft')
    await expect(remote.evaluate(()=>window.hq.call('pageVersions',{profile:'jasper',id:'/Studio/Board.html',action:'list'}))).rejects.toThrow()
    await button(remote,'Versions').click()
    await button(remote,'Save version…').click()
    await expect(dialog.getByLabel('Page version').locator('option')).toHaveCount(2)
    await reviseBoard(app)
    await button(remote,'Reload page').click()
    await expect(dialog.frameLocator('iframe').locator('h2')).toHaveText('Updated by another client')
    await button(remote,'Versions').click()
    await dialog.getByLabel('Page version').selectOption('1')
    await expect(dialog.frameLocator('iframe').locator('h2')).toHaveText('First draft')
    await button(remote,'Restore version…').click()
    await expect.poll(()=>readBoard(app)).toEqual({live:'<h2>First draft</h2>',saved:'<h2>Updated by another client</h2>',
      confirmed:['Save a version of this tile?','Replace this file with version 1?']})
    await expect(dialog.getByText('Viewing version 1')).toHaveCount(0)
    await remote.keyboard.press('Escape')
    await button(remote,'Browse folder').click()
    await library.getByRole('button',{name:/Design/}).click()
    await library.getByRole('button',{name:/Notes\.md/}).click()
    await expect(dialog.getByRole('heading',{name:'Walnut samples'})).toBeVisible()
    await remote.keyboard.press('Escape')
    await library.getByLabel('Folder view').selectOption('changes')
    await expect(library).not.toContainText('Outside.md')
    await expect(library).toContainText('Old.md')
    await library.getByRole('button',{name:/Notes\.md/}).click()
    await expect(library.getByLabel('Staged diff',{exact:true})).toContainText('+Staged veneer')
    await expect(library.getByLabel('Working tree diff',{exact:true})).toContainText('+Working veneer')
    await button(remote,'Back to changes').click()
    await button(remote,'Chat files').click()
    await library.getByRole('button',{name:/Board\.html/}).click()
    await dialog.getByLabel('Ask about this page').fill('Check the headline')
    await button(remote,'Add to draft').click()
    await expect(remote.locator('#composer')).toHaveValue(/Remote outline.*Check the headline.*on the gateway.*Board\.html.*jasper-main/s)
    await expect(page.locator('#composer')).toHaveValue('Local outline')
    expect(studio.calls.some(call=>call.method==='prompt.submit')).toBe(false)
  } finally{
    for(const socket of studio.gateway.clients)socket.terminate()
    studio.gateway.close()
  }
})

test('expired remote session shows the error and Sign in again reconnects the offline Hermes window', async ({
  hq: { app, page },
}) => {
  test.setTimeout(120000)
  const studio = new Fixture()
  try {
    await installStudio(app, studio)
    await app.evaluate(() => {
      ;(globalThis as typeof globalThis & { studioAttempts: number }).studioAttempts = 1
    })
    await jasper(page)
    await page.evaluate((address) => window.hq.call('gatewayAdd', { address, name: 'Studio' }), base)
    await expect.poll(() => app.windows().length).toBe(2)
    const remote = app.windows().find((w) => w !== page)!
    await jasper(remote)
    await remote.locator('#composer').fill('Draft before expiry')
    await expect
      .poll(async () => remote.evaluate(async () => (await window.hq.call('recentChats', undefined))?.selected))
      .toBe('jasper::')

    await app.evaluate(() => {
      const prior = globalThis.fetch
      let expired = true
      globalThis.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input)
        if (url.pathname === '/auth/native/token') {
          expired = false
          return prior(input, init)
        }
        if (expired && url.pathname === '/api/auth/ws-ticket') {
          return new Response(null, { status: 403 })
        }
        return prior(input, init)
      }
    })
    for (const socket of studio.gateway.clients) socket.terminate()

    await remote.reload()
    await expect(remote.getByRole('button', { name: 'Offline · Reconnect', exact: true })).toBeVisible()
    await expect(remote.locator('.offline-error')).toContainText(/Sign in again/)
    // The Bots list says so too. This is the one above the message field.
    await expect(remote.getByRole('complementary', { name: 'Bots' }).getByRole('button', { name: 'Sign in again', exact: true })).toBeVisible()
    const reauth = remote.locator('.offline-reauth')
    await expect(reauth).toHaveText('Sign in again')
    await expect(remote.locator('#composer')).toHaveValue('Draft before expiry')

    await remote.locator('.place-bar').getByRole('button', { name: 'More', exact: true }).click()
    await remote
      .getByRole('group', { name: 'More destinations' })
      .getByRole('button', { name: 'Gateways', exact: true })
      .click()
    const gateways = remote.getByRole('dialog', { name: 'Gateways', exact: true })
    await expect(gateways).toContainText(/did not accept this sign-in|Sign in again/)
    await remote.keyboard.press('Escape')
    await expect(gateways).toBeHidden()

    await reauth.click()
    const login = remote.getByRole('dialog', { name: 'Sign in again', exact: true })
    await expect(login.getByLabel('Gateway address')).toHaveValue(base)
    await button(remote, 'Continue').click()
    await button(remote, 'Sign in with Nous').click()
    await expect(login).toBeHidden()
    await expect(remote.locator('.offline-toast')).toHaveCount(0)
    await expect(remote.locator('.cached-chat')).toHaveCount(0)
    await expect(remote.locator('#composer')).toHaveValue('Draft before expiry')
    await remote.locator('#composer').press('Enter')
    await expect(remote.locator('.message').last()).toContainText('Received Draft before expiry')
    await remote.close()
  } finally {
    for (const socket of studio.gateway.clients) socket.terminate()
    studio.gateway.close()
  }
})

test('a project on a remote gateway gets its folder from that computer',async({hq:{app,page}})=>{
  test.setTimeout(180000)
  const studio=new Fixture()
  const made:Record<string,unknown>[]=[],added:Record<string,unknown>[]=[]
  const answer=studio.answer.bind(studio)
  studio.answer=(profile,method,params:Record<string,any>)=>{
    if(method==='projects.create'){
      made.push(params)
      const project={id:'made',slug:'made',name:params.name,created_at:100,primary_path:params.folders[0],folders:[{path:params.folders[0]}]}
      studio.projectLists.set(profile,[project] as never)
      return {project}
    }
    if(method==='projects.add_folder'){
      added.push(params)
      return {project:(studio.projectLists.get(profile) as unknown[])[0]}
    }
    return answer(profile,method,params)
  }
  try{
    await installStudio(app,studio)
    await studioFiles(app,base)
    await jasper(page)
    await page.evaluate(address=>window.hq.call('gatewayAdd',{address,name:'Studio'}),base)
    await expect.poll(()=>app.windows().length).toBe(2)
    const remote=app.windows().find(w=>w!==page)!
    await jasper(remote)
    // The window cannot register a folder nobody picked.
    await expect(remote.evaluate(()=>window.hq.rpc('jasper','projects.create',{name:'Design',folders:['/Studio/Design']}))).rejects.toThrow()
    await remote.getByRole('navigation',{name:'Workspace'}).getByRole('button',{name:'More',exact:true}).click()
    await remote.getByRole('group',{name:'More destinations'}).getByRole('button',{name:'Projects',exact:true}).click()
    await button(remote,'New project').click()
    await button(remote,'Choose folders').click()
    const picker=remote.getByRole('dialog',{name:'Choose folder'})
    await expect(button(picker,'Use “Studio”')).toBeEnabled()
    await expect(picker).not.toContainText('Board.html')
    await button(picker,'Up').click()
    await expect(picker.getByRole('alert')).toHaveText('This folder isn’t there anymore.')
    await expect(button(picker,'Retry')).toBeVisible()
    await expect(button(picker,'Use “/”')).toBeDisabled()
    await remote.keyboard.press('Escape')
    await button(remote,'Choose folders').click()
    await button(picker,'Design').click()
    await expect(picker).toContainText('No folders in here.')
    await remote.screenshot({path:'test-results/parity-gateway-folder.png',scale:'css'})
    await button(picker,'Up to Studio').click()
    await button(picker,'Design').click()
    await button(picker,'Use “Design”').click()
    await expect(remote.getByLabel('Project name')).toHaveValue('Design')
    await button(remote,'Create project').click()
    await expect(remote.getByText('/Studio/Design').first()).toBeVisible()
    expect(made.map(item=>item.folders)).toEqual([['/Studio/Design']])
    await button(remote,'Add folder').click()
    await expect(button(picker,'Use “Studio”')).toBeEnabled()
    await button(picker,'Use “Studio”').click()
    await expect(picker).toHaveCount(0)
    await expect.poll(()=>added).toEqual([{id:'made',path:'/Studio',profile:'jasper'}])
    // The project's own files, from its settings and from the menu on its page.
    const files=remote.getByRole('dialog',{name:'Project files'})
    await remote.getByRole('button',{name:/^Project files/}).click()
    await expect(files).toContainText('/Studio/Design')
    await expect(files.getByRole('alert')).toHaveCount(0)
    await remote.screenshot({path:'test-results/parity-gateway-project-files.png',scale:'css'})
    await remote.keyboard.press('Escape')
    await expect(files).toHaveCount(0)
    await remote.getByRole('navigation',{name:'Workspace'}).getByRole('button',{name:'More',exact:true}).click()
    await remote.getByRole('group',{name:'More destinations'}).getByRole('button',{name:'Sessions',exact:true}).click()
    await remote.getByRole('group',{name:'Session list'}).getByRole('button',{name:'Projects'}).click()
    await remote.getByRole('button',{name:/^Design/}).click()
    await button(remote,'Project actions').click()
    await remote.getByRole('menuitem',{name:'Project files'}).click()
    await expect(files).toContainText('/Studio/Design')
  }finally{
    for(const socket of studio.gateway.clients)socket.terminate()
    studio.gateway.close()
  }
})

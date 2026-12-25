import { projectOptions } from './support/projects'
import {test,expect,jasper,otherChats,type Fixture} from './support/fixture'
import {services} from './support/services'
import type {Page} from '@playwright/test'

const folder='/Studio/Bookmarks'
const sid='jasper-poster'
function project(server:Fixture){
  server.projectLists.set('jasper',[{id:'book',slug:'book',name:'Bookmark designs',primary_path:folder,created_at:100}])
  server.threads.set(sid,[{row_id:9,role:'assistant',text:'Print a sample.'}])
  server.titles.set(sid,'Poster print')
  server.projectRows.set('jasper/book',[{id:sid,title:'Poster print',git_branch:'layout/header'}])
  const answer=server.answer.bind(server)
  server.answer=(profile,method,params)=>{
    const result=answer(profile,method,params) as {sessions?:{id:string}[]}|undefined
    if(method==='session.list'&&result?.sessions){
      const row=result.sessions.find(r=>r.id===sid)
      if(row)Object.assign(row,{cwd:folder,workspace:folder,git_branch:'layout/header'})
    }
    return result
  }
}
async function workspace(page:Page) {
  await page.getByRole('button',{name:'More',exact:true}).press('Enter')
  await page.getByRole('group',{name:'More destinations'}).getByRole('button',{name:'Sessions',exact:true}).press('Enter')
  if (await page.evaluate(() => innerWidth >= 760)) await page.getByRole('button',{name:'Expand Sessions'}).click()
  return page.getByRole('main',{name:'Sessions'})
}

test('project rows omit only empty GUI placeholders and collapse known history aliases', async ({hq:{page,server,resize}}) => {
  project(server)
  const answer = server.answer.bind(server)
  server.answer = (profile, method, params) => {
    if (profile === 'jasper' && method === 'projects.project_sessions') {
      const blank = {source:'gui',message_count:0,title:''}
      return {project:{id:'book',label:'Bookmark designs',shelfSessions:[
        {id:'proof',title:'Final print',_lineage_ids:['proof',sid]},
        {id:'empty',...blank}, {id:'pinned',...blank,pinned:true}, {id:'new',...blank,unread:true},
      ]}}
    }
    return answer(profile, method, params)
  }
  await jasper(page)
  await resize(520,500)
  const panel = await workspace(page)
  await panel.getByRole('button',{name:'Projects',exact:true}).click()
  await panel.getByRole('button',{name:/^Bookmark designs/}).click()
  const rows = panel.locator('.project-conversation')
  await expect(rows).toHaveCount(3)
  await expect(rows.filter({hasText:'Final print'})).toHaveCount(1)
  await expect(rows.filter({hasText:'Pinned'})).toHaveCount(1)
  await expect(rows.filter({hasText:'Unread'})).toHaveCount(1)
  await expect(rows.filter({hasText:'Poster print'})).toHaveCount(0)
})

test('Projects keeps unread visible while the same chat is working', async ({hq:{page,server,resize}}) => {
  project(server)
  server.liveSessions.add(sid)
  server.active.set(sid, 'printing')
  server.unreadSessions.add(sid)
  await jasper(page)
  await resize(520, 500)
  const sessions = await workspace(page)
  await sessions.getByRole('button', {name:'Projects', exact:true}).click()
  const book = sessions.getByRole('button', {name:/^Bookmark designs/})
  await expect(book).toHaveAccessibleName(/1 Unread.*Working/)
  await book.click()
  const row = sessions.locator('.project-conversation').filter({hasText:'Poster print'})
  await expect(row).toHaveAccessibleName(/Working.*Unread/)
  expect(server.unreadSessions.has(sid)).toBe(true)
})

test('Projects counts unread chats by folder and clears the count after a refresh', async ({
  hq: { page, server, resize },
}) => {
  project(server)
  server.projectLists.get('jasper')!.push({id:'studio', slug:'studio', name:'Studio', primary_path:'/Studio', created_at:90})
  const proof = 'jasper-proof'
  server.threads.set(proof, [{row_id:10, role:'assistant', text:'Ready for review.'}])
  server.unreadSessions.add(sid)
  server.unreadSessions.add(proof)
  const answer = server.answer.bind(server)
  server.answer = (profile, method, params) => method === 'projects.tree' && profile === 'jasper'
    ? {projects:[{id:'book', sessionIds:[proof]}]}
    : answer(profile, method, params)
  await jasper(page)
  await resize(520, 500)
  const sessions = await workspace(page)
  await sessions.getByRole('button', {name:'Projects', exact:true}).click()
  const book = sessions.getByRole('button', {name:/^Bookmark designs/})
  await expect(book).toHaveAccessibleName(/2 Unread.*@jasper/)
  await expect(sessions.getByRole('button', {name:/^Studio/})).not.toContainText('Unread')
  server.unreadSessions.delete(proof)
  server.send('jasper', proof, 'sessions.changed', {})
  await expect(book).toContainText('1 Unread')
  server.unreadSessions.delete(sid)
  server.send('jasper', sid, 'sessions.changed', {})
  await expect(book).not.toContainText('Unread')
  expect(server.calls.some(c => c.method === 'projects.project_sessions')).toBe(false)
})

test('Projects shows active work on the folder before opening it and clears it when the chat finishes', async ({
  hq: { page, server, resize },
}) => {
  project(server)
  server.projectLists.get('jasper')!.push({id:'studio', slug:'studio', name:'Studio', primary_path:'/Studio', created_at:90})
  server.projectFolders.set('jasper-main', {project:{id:'book'}})
  server.liveSessions.add(sid)
  server.active.set(sid, 'printing')
  await jasper(page)
  await resize(1060, 610)
  await page.emulateMedia({colorScheme:'dark', reducedMotion:'no-preference'})
  await page.getByRole('button', {name:'More', exact:true}).press('Enter')
  await page.getByRole('group', {name:'More destinations'}).getByRole('button', {name:'Sessions', exact:true}).press('Enter')
  const panel = page.getByRole('complementary', {name:'Sessions'})
  await expect(panel.locator('.session-conversation').filter({hasText:'Poster print'}).locator('.session-working')).toBeVisible()
  await panel.getByRole('button', {name:'Projects', exact:true}).press('Enter')
  const book = panel.getByRole('button', {name:/^Bookmark designs/})
  const working = book.locator('.session-working')
  await expect(book).toContainText('@jasper')
  await expect(working).toHaveText('Working')
  await expect(book).toHaveAccessibleName(/Bookmark designs.*Working.*@jasper/)
  await expect(working.locator('.spin')).toHaveCSS('animation-name', 'spin')
  await panel.screenshot({path:'test-results/project-activity-dark.png', scale:'css'})
  await expect(panel.locator('.project-directory .session-working')).toHaveCount(1)
  await panel.getByRole('button', {name:'Favorite Bookmark designs'}).press('Enter')
  await expect(panel.locator('section').filter({hasText:'Favorites'}).locator('.session-working')).toBeVisible()
  await panel.getByRole('button', {name:'Expand Sessions'}).press('Enter')
  await page.emulateMedia({colorScheme:'light', reducedMotion:'reduce'})
  await resize(520, 500)
  const compact = page.getByRole('main', {name:'Sessions'})
  const mark = compact.locator('.project-directory .session-working')
  await expect(mark.locator('.spin')).toHaveCSS('animation-name', 'none')
  await compact.screenshot({path:'test-results/project-activity-light.png', scale:'css'})
  server.active.delete(sid)
  server.send('jasper', sid, 'sessions.changed', {})
  await expect(mark).toHaveCount(0)
  await expect(compact.getByRole('button', {name:/^Bookmark designs/})).toBeVisible()
  // A second window starts a turn in a chat this window last saw idle.
  server.active.set('jasper-main', 'printing-again')
  server.send('jasper', 'jasper-main', 'sessions.changed', {})
  await expect(mark).toBeVisible()
  server.active.delete('jasper-main')
  server.send('jasper', 'jasper-main', 'sessions.changed', {})
  await expect(mark).toHaveCount(0)
  expect(server.calls.some(c => c.method === 'projects.project_sessions')).toBe(false)
})

test('Projects reuses membership for active chats and skips Bots without projects', async ({
  hq: { page, server, resize },
}) => {
  server.projectLists.set('jasper', [{id:'proofs', slug:'proofs', name:'Proofs', created_at:100}])
  for (const id of [sid, 'atlas-print']) {
    server.threads.set(id, [{row_id:9,role:'assistant',text:'Print a sample.'}])
    server.titles.set(id, 'Poster print')
    server.active.set(id, 'printing')
  }
  const trees: string[] = []
  let assigned = true
  const answer = server.answer.bind(server)
  server.answer = (profile, method, params) => {
    if (method !== 'projects.tree') return answer(profile, method, params)
    trees.push(profile)
    return {projects:[{id:'proofs',sessionIds:assigned ? [sid] : []}]}
  }
  await jasper(page)
  await resize(1060, 610)
  const sessions = await workspace(page)
  const projects = sessions.getByRole('button', { name: 'Projects', exact: true })
  // Atlas’s chat is in no project, so it works under Home.
  const working = sessions.locator('[data-project]:not([data-project="home"]) .session-working')
  await projects.click()
  await expect(working).toBeVisible()
  await sessions.getByRole('button', { name: 'Chats', exact: true }).click()
  await expect(working).toBeHidden()
  await projects.click()
  await expect(working).toBeVisible()
  expect(trees).toEqual(['jasper'])
  expect(server.calls.find(c => c.method === 'projects.tree')?.params).toMatchObject({
    preview_limit: 1, include_discovered: false,
  })
  assigned = false
  await sessions.getByRole('button', { name: 'Refresh list' }).click()
  await expect(working).toHaveCount(0)
  expect(trees).toEqual(['jasper', 'jasper'])
})

test('a new chat in a project without a folder shows work until the local turn completes', async ({
  hq: { page, server, resize },
}) => {
  server.projectLists.set('jasper', [{id:'proofs', slug:'proofs', name:'Proofs', created_at:100}])
  await jasper(page)
  await resize(520, 500)
  const open = () => page.getByRole('button', {name:'Other chats with Jasper'}).click()
  const drawer = otherChats(page)
  const projects = drawer.getByRole('button', {name:'Projects', exact:true})
  const folder = drawer.getByRole('button', {name:/^Proofs/})
  await open()
  await projects.press('Enter')
  await folder.press('Enter')
  await drawer.getByRole('button', {name:'New chat in Proofs'}).press('Enter')
  const composer = page.locator('#composer')
  await composer.fill('Please hold this proof')
  await composer.press('Enter')
  await expect.poll(() => server.active.size).toBe(1)
  const [active] = server.active.keys()
  await open()
  await projects.press('Enter')
  await expect(folder.locator('.session-working')).toBeVisible()
  expect(server.calls.filter(c => c.method === 'projects.tree')).toHaveLength(0)
  server.complete('jasper', 'Proof reviewed.', active)
  await expect(folder.locator('.session-working')).toHaveCount(0)
  await expect(folder).toBeVisible()
})

test('project icon styles preview, persist and reset from the Sessions project header', async ({
  hq: { page, server, resize },
}, info) => {
  project(server)
  await jasper(page)
  const draft = page.locator('#composer')
  await draft.fill('Keep the bookmark draft')
  const sessions = await workspace(page)
  const projects = sessions.getByRole('button', { name: 'Projects', exact: true })
  const row = sessions.locator('.project-directory .row').filter({ hasText: 'Bookmark designs' })
  const edit = sessions.getByRole('button', { name: 'Change project icon' })
  const dialog = page.getByRole('dialog', { name: 'Project icon', exact: true })
  const styles = dialog.getByRole('group', { name: 'Icon style' })
  const icons = dialog.getByRole('group', { name: 'Project icons' })
  const saved = () => page.evaluate((key) =>
    JSON.parse(localStorage.getItem('hq.settings')!).sessionPrefs.projectLooks[key], folder)
  const open = async () => {
    await projects.press('Enter')
    await row.press('Enter')
    await edit.press('Enter')
    await expect(dialog).toBeVisible()
  }
  await resize(1440, 900)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await open()
  await expect(styles.getByRole('button')).toHaveCount(7)
  await expect(styles.getByRole('button', { name: 'Outline' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  const star = icons.getByRole('button', { name: 'Star' })
  await expect(star).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Space')
  await expect(icons.getByRole('button', { name: 'Heart' })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByLabel('Project color').selectOption('6')
  await expect.poll(saved).toEqual({ symbol: 'heart.fill', color: 6 })
  await dialog.screenshot({ path: info.outputPath('project-icons-light.png'), scale: 'css' })
  await resize(520, 500)
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  const top = (await styles.boundingBox())!.y
  for (const style of ['Outline', 'Ring', 'Disc', 'Letters', 'Emoji', 'Tile']) {
    await styles.getByRole('button', { name: style }).click()
    await expect(icons.getByRole('button').first()).toBeInViewport()
    await expect(icons.locator('.project-glyph').first()).toHaveAttribute('data-style', style)
    expect((await styles.boundingBox())!.y).toBeCloseTo(top, 0)
    expect(await dialog.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  }
  expect(await saved()).toEqual({ symbol: 'heart.fill', color: 6 })
  await star.click()
  await expect.poll(saved).toEqual({ symbol: 'star.square.fill', color: 6 })
  await dialog.screenshot({ path: info.outputPath('project-icons-dark.png'), scale: 'css' })
  await page.keyboard.press('Escape')
  await expect(edit).toBeFocused()
  await sessions.getByRole('button', { name: 'Back to projects' }).press('Enter')
  await expect(row.getByRole('img', { name: 'Star · Tile · Teal' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(draft).toHaveValue('Keep the bookmark draft')

  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('button', { name: 'Pin Sessions', exact: true }).click()
  await page.keyboard.press('Escape')
  await page.reload()
  await page.locator('.place-bar').getByRole('button', { name: 'Sessions', exact: true }).click()
  await open()
  await expect(styles.getByRole('button', { name: 'Tile' })).toHaveAttribute('aria-pressed', 'true')
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await styles.getByRole('button', { name: 'Emoji' }).click()
  await dialog.getByLabel('Custom project emoji').fill('👩🏽‍💻')
  await expect.poll(saved).toEqual({ emoji: '👩🏽‍💻', color: 6 })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(draft).toHaveValue('Keep the bookmark draft')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await page.getByRole('dialog', { name: 'Search' }).getByRole('combobox').fill('Sessions')
  await page.getByRole('option').filter({ hasText: 'Chats across all Bots' }).click()
  await open()
  await expect(dialog.getByLabel('Custom project emoji')).toHaveValue('👩🏽‍💻')
  await styles.getByRole('button', { name: 'Letters' }).click()
  await icons.getByRole('button', { name: 'B', exact: true }).click()
  await expect.poll(saved).toEqual({ symbol: 'b.square', color: 6 })
  await dialog.getByRole('button', { name: 'Use folder' }).click()
  await expect.poll(saved).toEqual({ color: 6 })
  await page.keyboard.press('Escape')
  await expect(edit.locator('svg.project-mark')).toHaveAttribute('aria-label', 'Teal')
  await page.keyboard.press('Escape')
  await expect(draft).toHaveValue('Keep the bookmark draft')
})

test('a project keeps its chosen color and emoji across Sessions and the Projects page', async ({
  hq: { page, server, resize },
}) => {
  project(server)
  server.projectLists.get('jasper')!.push({ id: 'print', slug: 'print', name: 'Print samples', created_at: 101 })
  await jasper(page)
  await resize(520, 500)
  const sessions = await workspace(page)
  await sessions.getByRole('button', { name: 'Projects', exact: true }).press('Enter')
  const row = sessions.locator('.project-directory .row').filter({ hasText: 'Bookmark designs' })
  await row.press('Enter')
  const edit = sessions.getByRole('button', { name: 'Change project icon' })
  const icon = page.getByRole('dialog', { name: 'Project icon', exact: true })
  await edit.press('Enter')
  await icon.getByLabel('Project color').selectOption('0')
  await page.keyboard.press('Escape')
  const back = sessions.getByRole('button', { name: 'Back to projects' })
  await back.press('Enter')
  await expect(row.getByRole('img', { name: 'Red' })).toBeVisible()
  await row.press('Enter')
  await edit.press('Enter')
  await icon.getByRole('button', { name: 'Emoji', exact: true }).click()
  await icon.getByLabel('Custom project emoji').fill('📚')
  await page.keyboard.press('Escape')
  await back.press('Enter')
  await expect(row.locator('.project-mark')).toContainText('📚')
  await page.getByRole('button', { name: 'More', exact: true }).press('Enter')
  await page.getByRole('group', { name: 'More destinations' })
    .getByRole('button', { name: 'Projects', exact: true }).press('Enter')
  const projects = page.getByRole('main', { name: 'Projects' })
  const projectRows = projects.locator('.project-directory .row')
  await expect(projectRows.nth(1)).toHaveCSS('border-top-width', '0px')
  const mark = projectRows.filter({ hasText: 'Bookmark designs' }).locator('.project-mark')
  await expect(mark).toContainText('📚')
  await expect(mark.locator('[aria-label="Red"]')).toBeVisible()
  await expect(projects.getByRole('searchbox')).toBeInViewport({ ratio: 1 })
  expect(await projects.locator('.directory-list').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('Projects visibility and recent-chat settings apply separately in Sessions and the chat drawer',async({
  hq:{page,server,resize},
})=>{
  project(server)
  await jasper(page)
  const draft=page.locator('#composer')
  await draft.fill('Keep the current plan')
  const sessions=await workspace(page)
  const chats=sessions.locator('.session-conversation')
  const row=chats.filter({hasText:'Poster print'})
  const projects=sessions.getByRole('button',{name:'Projects',exact:true})
  const option=async (name:string)=>{
    await sessions.getByRole('button',{name:/^Sort and group chats/}).press('Enter')
    await page.getByRole('menuitemcheckbox',{name,exact:true}).press('Enter')
  }
  await expect(row).toHaveCount(1)
  await expect(projects).toBeVisible()
  await option('Show Projects tab')
  await expect(projects).toHaveCount(0)
  await expect(row).toHaveCount(1)
  await option('Project chats in Recent')
  await expect(row).toHaveCount(0)
  const field=sessions.getByRole('searchbox',{name:'Search all chats'})
  await field.fill('Poster')
  await expect(row).toHaveCount(1)
  await field.fill('')
  await expect(row).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(draft).toHaveValue('Keep the current plan')
  await page.getByRole('button',{name:'Other chats with Jasper'}).press('Enter')
  const drawer=otherChats(page)
  await expect(drawer.getByRole('button',{name:'All Bots',exact:true})).toBeVisible()
  await expect(drawer.getByRole('button',{name:'Projects',exact:true})).toHaveCount(0)
  await resize(520,500)
  await workspace(page)
  await expect(projects).toHaveCount(0)
  await option('Show Projects tab')
  await expect(projects).toBeVisible()
  await expect(row).toHaveCount(0)
  await option('Project chats in Recent')
  await expect(row).toHaveCount(1)
  await expect(sessions.getByRole('searchbox',{name:'Search all chats'})).toHaveValue('')
  expect(server.calls.some(c=>c.method==='prompt.submit')).toBe(false)
})

test('a project links and removes a mirror, shows review facts, copies the branch and closes only the HQ label',async({
  hq:{page,server,resize},
},info)=>{
  project(server)
  let linked:Record<string,unknown>|undefined,closed=false
  const calls=services(server,({profile,path,method,query,body})=>{
    if(profile!=='jasper')return 404
    if(path.endsWith('/pr-repos')){
      if(method==='GET')return {repos:linked?[linked]:[]}
      if(method==='DELETE'&&query.get('project')===folder){linked=undefined;return {ok:true}}
      if(method==='PUT'&&body.project===folder){
        linked={...body,mirror:!!body.public_repo,main:'trunk'}
        return {repo:linked}
      }
    }
    if(path.endsWith('/pr-status'))return {sessions:[{profile,id:sid,manual:closed,items:[{
      number:45,repo:'library/print',branch:'layout/header',base:'trunk',title:'Adjust the heading',state:'open',
      comments:[{author:'Editor',body:'Move the heading left'}],
      checks:{state:'failed',runs:[{name:'Layout test',conclusion:'failed'}]},
    }]}]}
    if(path.endsWith('/pr-mark')&&method==='PUT'&&body.id===sid&&body.profile===profile){
      closed=body.closed===true
      return {ok:true,closed}
    }
    return 404
  })
  await jasper(page)
  const draft=page.locator('#composer')
  await draft.fill('Keep my print note')
  await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{document.body.dataset.copied=text}})
  const projects=await projectOptions(page, 'Bookmark designs')
  await projects.getByRole('switch',{name:'Show branch on rows'}).click()
  await projects.getByRole('button',{name:/^Linked repository/}).press('Enter')
  const link=page.getByRole('dialog',{name:'Linked repository'})
  const publicRepo=link.getByLabel('Public repository (optional)')
  await expect(link.getByLabel('Repository folder')).toHaveValue(folder)
  await publicRepo.fill('https://github.com/library/print')
  await link.getByRole('button',{name:'Link repository'}).press('Enter')
  await expect(link).toContainText('trunk')
  await expect(publicRepo).toHaveValue('library/print')
  expect(linked).toMatchObject({path:folder,project:folder,public_repo:'library/print'})
  await link.getByRole('button',{name:'Unlink repository'}).press('Enter')
  await expect(link.getByRole('button',{name:'Link repository'})).toBeEnabled()
  expect(linked).toBeUndefined()
  await page.keyboard.press('Escape')
  const sessions=await workspace(page)
  await sessions.getByRole('button',{name:'Projects',exact:true}).press('Enter')
  await sessions.getByRole('button',{name:/^Bookmark designs/}).press('Enter')
  const chat=sessions.getByRole('button',{name:/^Poster print/})
  await expect(chat).toContainText('layout/header')
  await expect(sessions.getByRole('button',{name:/^Linked repository/})).toHaveCount(0)
  await chat.focus()
  await page.keyboard.press('Tab')
  const branch=sessions.getByRole('button',{name:'Branch and pull requests: Poster print'})
  await expect(branch).toBeFocused()
  await expect(branch.locator('..')).toHaveCSS('opacity','1')
  await branch.press('Enter')
  const review=page.getByRole('dialog',{name:'Branch and pull requests'})
  await expect(review).toContainText('Adjust the heading')
  await expect(review).toContainText('Editor · Move the heading left')
  await expect(review).toContainText('Layout test · failed')
  await review.getByRole('button',{name:/Copy branch name/}).first().press('Enter')
  await expect.poll(()=>page.evaluate(()=>document.body.dataset.copied)).toBe('layout/header')
  for(const colorScheme of ['light','dark'] as const){
    await resize(520,500)
    await page.emulateMedia({colorScheme,reducedMotion:'reduce'})
    expect(await review.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({path:info.outputPath('review-'+colorScheme+'.png'),scale:'css'})
  }
  await review.getByRole('button',{name:/^Mark closed in HQ/}).press('Enter')
  await expect(review.getByRole('button',{name:/^Reopen in HQ/})).toBeVisible()
  expect(closed).toBe(true)
  await review.getByRole('button',{name:/^Reopen in HQ/}).press('Enter')
  await expect(review.getByRole('button',{name:/^Mark closed in HQ/})).toBeVisible()
  expect(closed).toBe(false)
  await page.keyboard.press('Escape')
  await page.locator('.place-bar').getByRole('button',{name:'Chat',exact:true}).press('Enter')
  await expect(draft).toHaveValue('Keep my print note')
  expect(server.calls.some(c=>c.method==='prompt.submit')).toBe(false)
  expect(calls.filter(c=>c.path.endsWith('/pr-mark')).map(c=>c.body)).toEqual([
    {profile:'jasper',id:sid,closed:true},{profile:'jasper',id:sid,closed:false},
  ])
})

test('a project distinguishes a failed read from an empty list and offers retry', async ({
  hq: { page, server, resize },
}) => {
  server.projectLists.set('jasper', [{ id: 'proofs', slug: 'proofs', name: 'Proofs', created_at: 100 }])
  const answer = server.answer.bind(server)
  let offline = true
  server.answer = (profile, method, params) => {
    if (profile === 'jasper' && method === 'projects.project_sessions' && params.project_id === 'proofs') {
      if (offline) throw Error('Session service unavailable')
      return { project: { id: 'proofs', label: 'Proofs', shelfSessions: [], hasMore: false } }
    }
    return answer(profile, method, params)
  }
  await jasper(page)
  await resize(520, 500)
  const sessions = await workspace(page)
  await sessions.getByRole('button', { name: 'Projects', exact: true }).press('Enter')
  await sessions.locator('.project-directory .row').filter({ hasText: 'Proofs' }).press('Enter')
  const empty = sessions.getByText('No chats in this project yet.')
  await expect(sessions.getByRole('alert')).toContainText('Some project chats could not be loaded.')
  await expect(empty).toHaveCount(0)
  offline = false
  await sessions.getByRole('button', { name: 'Try again' }).press('Enter')
  await expect(empty).toBeVisible()
  await expect(sessions.getByRole('alert')).toHaveCount(0)
  await expect(sessions.getByRole('button', { name: 'New chat in Proofs' })).toBeEnabled()
})

test('a folderless project finds older chats beyond the recent profile window', async ({hq:{page,server,resize}}) => {
  server.projectLists.set('jasper', [{id:'book',slug:'book',name:'Proofs',created_at:100}])
  const answer = server.answer.bind(server)
  server.answer = (profile, method, params) => {
    if (profile !== 'jasper' || method !== 'projects.project_sessions') return answer(profile, method, params)
    const sessions = params.session_limit == null ? [{id:'proof',title:'Older proof'}] : []
    return {project:{id:'book',label:'Proofs',repos:[{groups:[{sessions}]}]}}
  }
  await jasper(page)
  await resize(520,500)
  const panel = await workspace(page)
  await panel.getByRole('button',{name:'Projects',exact:true}).click()
  await panel.getByRole('button',{name:/^Proofs/}).click()
  await expect(panel.locator('.project-conversation')).toHaveText(/Older proof/)
})

test('a single project header keeps chats visible and loads older rows on scroll', async ({
  hq: { page, server, resize },
}, info) => {
  const name = 'Book release and illustration samples'
  server.projectLists.set('jasper', [{ id: 'book', slug: 'book', name, created_at: 100 }])
  server.threads.set('jasper-proof', [{row_id: 1, role: 'user', text: 'Review the cover.'}])
  server.active.set('jasper-proof', 'review')
  const chats = Array.from({ length: 45 }, (_, index) => ({
    id: 'proof-' + index, title: 'Print proof ' + (index + 1), preview: 'Check the spine width.',
    last_active: Math.floor(Date.now() / 1000) - index * 60, git_branch: 'layout/cover',
  }))
  const limits: number[] = []
  const answer = server.answer.bind(server)
  server.answer = (profile, method, params) => {
    if (method === 'projects.tree' && profile === 'jasper') return {projects: [{id: 'book', sessionIds: ['jasper-proof']}]}
    if (method === 'projects.project_sessions' && profile === 'jasper' && params.project_id === 'book') {
      const limit = Number(params.limit)
      limits.push(limit)
      return { project: { id: 'book', label: name, shelfSessions: chats.slice(0, limit), hasMore: limit < chats.length } }
    }
    return answer(profile, method, params)
  }
  await jasper(page)
  await resize(1060, 610)
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem('hq.settings') || '{}')
    prefs.interfaceStyle = { ...prefs.interfaceStyle, scale: 'largest' }
    localStorage.setItem('hq.settings', JSON.stringify(prefs))
  })
  await page.reload()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-contrast', value: 'more' },
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-reduced-transparency', value: 'reduce' },
    { name: 'prefers-reduced-motion', value: 'reduce' },
  ] })
  await expect(page.locator('html')).toHaveAttribute('data-ui-scale','largest')
  await page.getByRole('button', { name: 'More', exact: true }).press('Enter')
  await page.getByRole('group', { name: 'More destinations' }).getByRole('button', { name: 'Sessions', exact: true }).press('Enter')
  const panel = page.getByRole('complementary', { name: 'Sessions' })
  await panel.getByRole('button', { name: 'Projects', exact: true }).press('Enter')
  const book = panel.getByRole('button', { name: /^Book release/ })
  await expect(book.locator('.session-working')).toBeInViewport({ratio:1})
  await expect(book.locator('.session-working .spin')).toHaveCSS('animation-name', 'none')
  await book.press('Enter')
  const heading = panel.locator('.project-heading')
  await expect(heading.getByRole('button', { name: 'Back to projects' })).toBeFocused()
  await expect(heading.getByRole('button', { name: 'New chat in ' + name, exact: true })).toContainText('New chat')
  await expect(panel.getByRole('button', { name: 'New chat', exact: true })).toBeHidden()
  await expect(panel.getByRole('button', { name: 'Project settings' })).toHaveCount(0)
  await expect(panel.getByText('Project options')).toHaveCount(0)
  await expect(panel.getByLabel('Default Bot')).toHaveCount(0)
  expect(await heading.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const rows = panel.locator('.project-chat')
  await expect(rows).toHaveCount(32)
  const first = rows.first()
  await expect(first.locator('.session-summary')).toHaveText('Check the spine width.')
  await expect(first.locator('.project-conversation')).toHaveAccessibleDescription('@jasper')
  await expect(first.locator('time')).toBeVisible()
  await page.mouse.move(1, 1)
  await expect(first.locator('.project-actions')).toHaveCSS('opacity', '0')
  await panel.screenshot({ path: info.outputPath('project-contrast.png'), scale:'css' })
  await first.hover()
  await expect(first.locator('.project-actions')).toHaveCSS('opacity', '1')
  await page.mouse.move(1, 1)
  await first.locator('.project-conversation').focus()
  await expect(first.locator('.project-actions')).toHaveCSS('opacity', '1')
  await panel.getByRole('button', { name: 'Older chats' }).scrollIntoViewIfNeeded()
  await expect(rows).toHaveCount(45)
  await expect(rows.last()).toContainText('Print proof 45')
  await expect(panel.getByRole('button', { name: 'Older chats' })).toHaveCount(0)
  expect([...new Set(limits)]).toEqual([32,82])
  await panel.getByRole('button', { name: 'Expand Sessions' }).press('Enter')
  const main = page.getByRole('main', { name: 'Sessions' })
  await expect(main.locator('.project-conversation:focus')).toBeInViewport({ratio:1})
  await resize(520, 500)
  await main.getByRole('button', { name: 'Back to projects' }).focus()
  await expect(main.locator('.project-heading')).toBeInViewport({ratio:1})
  await page.screenshot({ path: info.outputPath('project-compact.png'), scale:'css' })
  await cdp.detach()
})

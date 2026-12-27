import {test,expect,jasper} from './support/fixture'
import {services} from './support/services'
test.use({withAgent:true})
test('read a tool result across three pages and copy the whole run in order',async({hq:{page,server,resize}})=>{
 const value='x'.repeat(20000)+'y'.repeat(20000)+'last line'
 const id='jasper-main'
 const path='/api/plugins/hermes-hq-performance/sessions/jasper-main/messages/202/content'
 const calls=services(server,q=>{
  if(q.profile!=='jasper')return 403
  if(q.path===path)return {content:value}
  if(q.path===path+'/preview'){
    const offset=Number(q.query.get('offset'))
    return {schema:'tool.preview.v1',offset,total_chars:value.length,content:value.slice(offset,offset+20000),next_offset:offset+20000<value.length?offset+20000:null}
  }
  return 404
 })
 server.threads.get(id)!.push(
   {row_id:201,role:'user',text:'Inspect my samples'},
   {row_id:202,role:'tool',tool_call_id:'samples',name:'read_file',text:'Short display',truncated:true,
     display_payload_ref:{schema:'tool.content.v1',row_id:202,session_id:id,profile:'jasper',bytes:value.length}},
   {row_id:203,role:'tool',tool_call_id:'inspect',name:'terminal',text:'Checked the samples.'},
   {row_id:204,role:'assistant',text:'The samples look good.'})
 await page.getByTitle('Jasper',{exact:true}).click()
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText:async(v:string)=>{document.documentElement.dataset.copied=v}
 }}))
 await resize(520,500)
 const group=page.locator('.chat .tool-group').last()
 await group.locator(':scope > summary').press('Enter')
 expect(calls.filter(q=>q.path.includes('/content'))).toHaveLength(0)
 const detail=group.locator('details').first()
 await detail.locator('summary').press('Enter')
 const region=detail.getByRole('region',{name:'Output'})
 await expect(detail.getByText('Page 1 of 3')).toBeVisible({timeout:30000})
 await expect(region).toHaveText(value.slice(0,20000))
 await detail.getByRole('button',{name:'Next'}).press('Enter')
 await expect(region).toHaveText(value.slice(20000,40000),{timeout:20000})
 await detail.getByRole('button',{name:'Next'}).click()
 await expect(region).toHaveText('last line',{timeout:20000})
 await expect(detail.getByRole('button',{name:'Next'})).toBeDisabled()
 await page.screenshot({path:'test-results/step-output-dark.png',scale:'css'})
 await detail.getByRole('button',{name:'Previous'}).click()
 await expect(detail.getByText('Page 2 of 3')).toBeVisible({timeout:20000})
 await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'})
 await page.screenshot({path:'test-results/step-output-light.png',scale:'css'})
 expect(await page.locator('.transcript').first().evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
 const copied=()=>page.evaluate(()=>document.documentElement.dataset.copied)
 await detail.getByRole('button',{name:'Copy output'}).click()
 await expect.poll(copied,{timeout:20000}).toBe(value)
 await group.getByRole('button',{name:'Copy all steps'}).click()
 await expect.poll(copied,{timeout:20000}).toBe('read_file\n'+value+'\n\nterminal\nChecked the samples.')
 expect(calls.filter(q=>q.path===path+'/preview').map(q=>q.query.get('offset'))).toEqual(['0','20000','40000','20000'])
})
test('typing tells the user about provider delays and only discloses a safe summary by choice',async({hq:{page,server}})=>{
 await jasper(page)
 const emit=(type:string,p:Record<string,unknown>={})=>server.send('jasper','jasper-main',type,p,'held')
 const chat=page.locator('.chat')
 const working=chat.locator('.working-indicator')
 emit('message.start')
 emit('thinking.delta',{text:'⏳ Still waiting on Studio'})
 await expect(working).toContainText('Still waiting on Studio')
 emit('thinking.delta',{text:'⠇Doing something private'})
 await expect(working).not.toContainText('waiting on Studio')
 emit('status.update',{kind:'fallback',text:'Switched to fallback model.'})
 emit('reasoning.delta',{text:'Private thought to suppress'})
 emit('reasoning.available',{text:'Compared the two drafts.'})
 emit('message.complete',{text:'I picked the second draft.'})
 await expect(chat).toContainText('Switched to fallback model.')
 await expect(chat).toContainText('I picked the second draft.')
 await expect(chat).not.toContainText('Compared the two drafts.')
 await page.getByRole('button',{name:'Settings',exact:true}).click()
 const settings=page.getByRole('dialog',{name:'Settings',exact:true})
 await settings.getByRole('button',{name:'Chat & browser',exact:true}).click()
 await settings.getByRole('switch',{name:'Show thinking summaries'}).click()
 await page.keyboard.press('Escape')
 await expect(chat.locator('.thought-detail summary')).toContainText('Thinking')
 await chat.locator('.thought-detail summary').press('Enter')
 await expect(chat.getByText('Compared the two drafts.')).toBeVisible()
 await expect(chat).not.toContainText('Private thought to suppress')
 await expect(chat).not.toContainText('something private')
})

test('a late command result fills its step without bringing back the working indicator', async ({hq:{page,server}}) => {
  await jasper(page)
  const chat = page.locator('.chat')
  const working = chat.locator('.working-indicator')
  const emit = (type:string, payload:Record<string,unknown> = {}) =>
    server.send('jasper','jasper-main',type,payload,'samples')
  const step = {tool_id:'sample',name:'terminal',args:{command:'echo sample'}}
  emit('message.start')
  emit('tool.start',step)
  await expect(working).toBeVisible()
  emit('message.complete',{text:'The report is ready.',status:'completed'})
  await expect(chat.getByText('The report is ready.',{exact:true})).toBeVisible()
  await expect(working).toBeHidden()
  emit('tool.complete',{...step,result_text:'Sample output',duration_s:1})
  await page.getByRole('tab',{name:'Tool calls',exact:true}).click()
  const detail = page.locator('.tool-step').first()
  await detail.locator('summary').press('Enter')
  await expect(detail).toContainText('Sample output')
  await expect(working).toBeHidden()
  await expect(chat.getByText('The report is ready.',{exact:true})).toBeVisible()
})

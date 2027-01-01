import { DatabaseSync } from 'node:sqlite'

// The files earlier versions of HQ made, word for word. Never change one: they stand for files on people's computers.

const settings = `CREATE TABLE settings(name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;`
const v1 = `
CREATE TABLE bots(
  ord INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  instructions TEXT NOT NULL, instructions_at INTEGER NOT NULL, access TEXT NOT NULL, folder TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, revision INTEGER NOT NULL,
  avatar TEXT NOT NULL DEFAULT '', emoji TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
  memory TEXT NOT NULL DEFAULT '', memory_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE chats(
  sid TEXT PRIMARY KEY, bot TEXT NOT NULL, session_id TEXT NOT NULL, kind TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '', derived TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0,
  unread_at INTEGER NOT NULL DEFAULT 0, extra TEXT NOT NULL DEFAULT '{}', preview TEXT NOT NULL DEFAULT '',
  last_seq INTEGER NOT NULL DEFAULT 0, count INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
  updated INTEGER NOT NULL, resets INTEGER NOT NULL DEFAULT 0, summary TEXT NOT NULL DEFAULT '',
  summary_upto INTEGER NOT NULL DEFAULT 0);
CREATE INDEX chats_bot ON chats(bot, updated DESC);
CREATE TABLE messages(
  sid TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL UNIQUE, run TEXT NOT NULL, role TEXT NOT NULL,
  at INTEGER NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(sid, seq)) WITHOUT ROWID;
CREATE TABLE runs(
  ord INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL UNIQUE, sid TEXT NOT NULL, state TEXT NOT NULL,
  text TEXT NOT NULL, files TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', job TEXT NOT NULL DEFAULT '',
  row TEXT NOT NULL DEFAULT '', ack TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL,
  started INTEGER NOT NULL DEFAULT 0, ended INTEGER NOT NULL DEFAULT 0, code TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '', partial TEXT NOT NULL DEFAULT '');
CREATE INDEX runs_open ON runs(state, ord);
CREATE INDEX runs_sid ON runs(sid, ord);
CREATE TABLE resumes(
  sid TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, token TEXT NOT NULL,
  upto INTEGER NOT NULL, PRIMARY KEY(sid, provider, model));
`
const change = (schema: string, from: string, to: string) => {
  if (schema.split(from).length !== 2) throw Error('The saved schema has no single ' + from)
  return schema.replace(from, to)
}
const v2 = change(v1, 'CREATE TABLE runs(', 'CREATE INDEX messages_run ON messages(run);\nCREATE TABLE runs(') + settings
const v3 = change(v2, "partial TEXT NOT NULL DEFAULT ''", "partial TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT ''")
const v4 =
  change(
    change(v3, "phone TEXT NOT NULL DEFAULT ''", "phone TEXT NOT NULL DEFAULT '',\n  heard INTEGER NOT NULL DEFAULT 0"),
    'summary_upto INTEGER NOT NULL DEFAULT 0', "summary_upto INTEGER NOT NULL DEFAULT 0, named_by TEXT NOT NULL DEFAULT ''",
  ) +
  `
CREATE TABLE gone(run TEXT PRIMARY KEY, sid TEXT NOT NULL, read INTEGER NOT NULL, reason TEXT NOT NULL,
  at INTEGER NOT NULL) WITHOUT ROWID;`
const v5 =
  change(v4, "named_by TEXT NOT NULL DEFAULT ''", "named_by TEXT NOT NULL DEFAULT '',\n  project TEXT NOT NULL DEFAULT ''") +
  `
CREATE INDEX chats_project ON chats(project);
CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);`
export const oldSchemas = { 1: v1, 2: v2, 3: v3, 4: v4, 5: v5 } as const
export type OldVersion = keyof typeof oldSchemas

/** A file as that version left it, with a Bot, two chats, what was said, and one message that still waits. */
export function writeOldHost(path: string, version: OldVersion) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; BEGIN IMMEDIATE; ${oldSchemas[version]} PRAGMA user_version=${version}; COMMIT`)
  db.exec(`
    INSERT INTO bots(id,name,instructions,instructions_at,access,folder,provider,model,effort,revision,memory)
      VALUES('otto','Otto','Water the plants.',1,'folder','/Users/me/HQ/otto','openai','sample','high',3,'- Likes tea');
    INSERT INTO chats(sid,bot,session_id,kind,created,updated) VALUES('agent:otto:main','otto','s1','main',1,1);
    INSERT INTO chats(sid,bot,session_id,kind,label,model,pinned,extra,preview,last_seq,count,created,updated,resets,summary,summary_upto)
      VALUES('agent:otto:hq-a','otto','s2','side','Garden','openai/other',1,'{"icon":"leaf"}','Peas',2,2,1,9,1,'About peas',1);
    INSERT INTO messages(sid,seq,id,run,role,at,text,data) VALUES
      ('agent:otto:hq-a',1,'m-1','r1','user',5,'What first?','{}'), ('agent:otto:hq-a',2,'m-2','r1','assistant',6,'Peas','{"ended":"done"}');
    INSERT INTO runs(run,sid,state,text,files,ack,created) VALUES
      ('r1','agent:otto:hq-a','done','What first?','[]','started',5), ('r2','agent:otto:hq-a','waiting','And then?','[]','queued',7);
    INSERT INTO resumes(sid,provider,model,token,upto) VALUES('agent:otto:hq-a','codex','sample','t1',2);
    ${version > 1 ? "INSERT INTO settings(name,value) VALUES('about','I live by the sea.');" : ''}
    ${version > 2 ? "UPDATE runs SET phone='phone-1' WHERE run='r2';" : ''}
    ${version > 4 ? "INSERT INTO projects(id,name,created,updated) VALUES('p-1','Allotment',3,3); UPDATE chats SET project='p-1' WHERE label='Garden';" : ''}
    ${version > 3 ? "UPDATE runs SET heard=1 WHERE run='r1'; UPDATE chats SET named_by='phone-1' WHERE label='Garden'; INSERT INTO gone(run,sid,read,reason,at) VALUES('r0','agent:otto:main',1,'startedOver',4);" : ''}
  `)
  return db
}

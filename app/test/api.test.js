const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'asmkz-'));
process.env.AI_SMART_MATH_DB=path.join(temp,'test.sqlite');
delete process.env.AI_API_KEY; delete process.env.AI_MODEL;
const {db,api}=require('../server');
let studentForAI,taskForAI,attemptForAI;
after(()=>{db.close();fs.rmSync(temp,{recursive:true,force:true})});
async function call(url,method='GET',payload){
 const {Readable}=require('node:stream');
 const req=Readable.from(payload===undefined?[]:[JSON.stringify(payload)]);req.method=method;
 const headers={},chunks=[];const res={writeHead(status,h){this.status=status;Object.assign(headers,h)},end(chunk){if(chunk)chunks.push(Buffer.from(chunk))}};
 await api(req,res,new URL(url,'http://localhost'));const text=Buffer.concat(chunks).toString();return{status:res.status,headers,data:headers['content-type']?.includes('json')?JSON.parse(text):text};
}

test('grades 1–9 curriculum is grade-filtered and does not claim official objectives',async()=>{
 const {status,data}=await call('/api/curriculum?grade=7');assert.equal(status,200);assert.ok(data.length>=8);assert.ok(data.every(x=>x.grade===7));assert.ok(data.every(x=>x.objective===''));assert.ok(data.every(x=>x.objective_source==='topic-catalog-unverified'));
});

test('students, tasks, attempts and mastery persist in SQLite',async()=>{
 const {data:classes}=await call('/api/classes');assert.equal(classes.length,9);const cls=classes.find(x=>x.grade===7);const {status:createdStatus,data:student}=await call('/api/students','POST',{name:'Тест Оқушы',classId:cls.id});assert.equal(createdStatus,201);studentForAI=student;
 const topic=(await call('/api/curriculum?grade=7')).data[0].topic;const task=(await call('/api/tasks','POST',{classId:cls.id,topic,prompt:'6 × 4 = ?',answer:'24',solution:'6 · 4 = 24'})).data;taskForAI=task;
 let result=await call(`/api/tasks/${task.id}/submit`,'POST',{studentId:student.id,answer:'24'});assert.equal(result.data.correct,true);assert.equal(result.data.mastery,100);
 result=await call(`/api/tasks/${task.id}/submit`,'POST',{studentId:student.id,answer:'20',steps:'6 × 4 = 20'});assert.equal(result.data.correct,false);assert.equal(result.data.mastery,50);attemptForAI=result.data.id;
 const profile=await call('/api/students/'+student.id);assert.equal(profile.data.attempts.length,2);assert.equal(profile.data.progress[0].mastery,50);
 const dash=await call('/api/dashboard?classId='+cls.id);assert.equal(dash.data.students,1);assert.equal(dash.data.average,50);assert.equal(dash.data.mastery,50);assert.equal(dash.data.needsRevision,1);
 const other=(await call('/api/tasks','POST',{classId:cls.id,topic,prompt:'12 × 4 = ?',answer:'48',difficulty:2})).data;
 await call('/api/tasks','POST',{classId:cls.id,topic,prompt:'18 × 4 = ?',answer:'72',difficulty:2});
 await call(`/api/tasks/${task.id}/submit`,'POST',{studentId:student.id,answer:'24'});await call(`/api/tasks/${other.id}/submit`,'POST',{studentId:student.id,answer:'48'});
 const next=await call(`/api/tasks/${task.id}/next?studentId=${student.id}`);assert.equal(next.data.task.difficulty,2);
 const open=(await call('/api/tasks','POST',{classId:cls.id,topic,prompt:'Түсіндіріңіз: бөлшектерді қалай қосамыз?',answer:''})).data;
 const openResult=await call(`/api/tasks/${open.id}/submit`,'POST',{studentId:student.id,answer:'Ортақ бөлімге келтіремін.',steps:'Мысал арқылы түсіндірдім'});assert.equal(openResult.data.correct,null);assert.equal(openResult.data.nextDifficulty,'teacher-review');
 const pending=(await call(`/api/tasks/${open.id}/attempts`)).data[0];assert.equal(pending.graded,0);await call(`/api/attempts/${pending.id}`,'PATCH',{correct:true,feedback:'Жақсы түсіндірдіңіз.'});assert.equal((await call('/api/students/'+student.id)).data.progress.find(x=>x.topic===topic).mastery,80);
});

test('AI unconfigured path returns a visible error, never substitute content',async()=>{
 const response=await call('/api/ai/generate','POST',{type:'Тест',grade:7,topic:'Бөлшектер'});assert.equal(response.status,503);assert.equal(response.data.code,'AI_NOT_CONFIGURED');assert.match(response.data.error,/AI_API_KEY/);assert.equal(response.data.content,undefined);
});

test('AI error analysis and follow-up chat are persisted with student context',async()=>{
 const oldKey=process.env.AI_API_KEY,oldModel=process.env.AI_MODEL,oldFetch=global.fetch;process.env.AI_API_KEY='test-only';process.env.AI_MODEL='test-model';let requests=[];
 global.fetch=async(_url,options)=>{const payload=JSON.parse(options.body);requests.push(payload);const last=payload.messages.at(-1).content;const content=last.startsWith('Analyze')?JSON.stringify({category:'calculation',error_step:'1',incorrect_step:'6 × 4 = 20',why:'Көбейту нәтижесі қате есептелген.',rule:'6 · 4 = 24',corrected_solution:'6 · 4 = 24',review_topic:'Көбейту кестесі',prerequisite_topic:'Көбейту кестесі',prerequisite_grade:3,confidence:.9,exercises:['7 × 4','6 × 5'],answer_key:['28','30']}):'Өткен түсіндіруде көбейтуді қайта тексердік. Жақсы сұрақ!';return new Response(JSON.stringify({choices:[{message:{content}}]}),{status:200,headers:{'content-type':'application/json'}})};
 try{
  let out=await call('/api/ai/error-analysis','POST',{studentId:studentForAI.id,taskId:taskForAI.id,attemptId:attemptForAI,problem:taskForAI.prompt,answer:'20',steps:'6 × 4 = 20'});assert.equal(out.status,200);assert.equal(out.data.analysis.category,'calculation');assert.equal(out.data.prerequisite.verified,false);const saved=await call('/api/students/'+studentForAI.id);assert.equal(saved.data.errorAnalyses.length,1);assert.equal(saved.data.knowledgeGaps.length,1);
  const first=await call('/api/ai/tutor','POST',{studentId:studentForAI.id,taskId:taskForAI.id,conversationId:out.data.conversationId,question:'Неге көбейту қате?',language:'kk'});assert.equal(first.status,200);assert.equal(first.data.messagesSaved,true);const second=await call('/api/ai/tutor','POST',{studentId:studentForAI.id,taskId:taskForAI.id,conversationId:out.data.conversationId,question:'Тағы бір мысал берші',language:'kk'});assert.equal(second.status,200);assert.ok(requests[2].messages.length>=4);const conv=await call(`/api/ai/conversations?studentId=${studentForAI.id}&taskId=${taskForAI.id}`);assert.equal(conv.data.messages.length,5);
 }finally{global.fetch=oldFetch;if(oldKey===undefined)delete process.env.AI_API_KEY;else process.env.AI_API_KEY=oldKey;if(oldModel===undefined)delete process.env.AI_MODEL;else process.env.AI_MODEL=oldModel;}
});

test('teacher materials save and update; reports export stored results',async()=>{
 const saved=await call('/api/materials','POST',{type:'ҚМЖ',grade:7,topic:'Теңдеулер',objective:'Мұғалім енгізген мақсат',content:'Материалдың мазмұны'});assert.equal(saved.status,201);assert.equal((await call('/api/materials')).data[0].content,'Материалдың мазмұны');await call('/api/materials/'+saved.data.id,'PATCH',{content:'Өңделген мазмұн'});assert.equal((await call('/api/materials')).data[0].content,'Өңделген мазмұн');
 const r=await call('/api/reports.csv?grade=7');assert.equal(r.status,200);assert.match(r.data,/Тест Оқушы/);
});

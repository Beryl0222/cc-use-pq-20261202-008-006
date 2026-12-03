import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'net';
import { exhibitServer } from '../src/http.js';
import { era,failure,open,segment,source } from './support.js';

const panelText='1474年徐馆员修复木函。徐澄并未登记卷册。沈校书收藏拓片。徐澄远行他乡。徐澄记档目录。徐澄修葺旧架并收藏残片。';
const clipText='1474年徐澄登记簿册。';

function panelMarks() {
  const restore=segment(panelText,'修复');
  const register=segment(panelText,'登记');
  const collect=segment(panelText,'收藏');
  const depart=segment(panelText,'远行');
  const note=segment(panelText,'记档');
  const merged=segment(panelText,'修葺旧架并收藏');
  const mend=segment(panelText,'修葺');
  const keep=segment(panelText,'收藏',merged.start);
  return {restore,register,collect,depart,note,merged,mend,keep};
}

function submission(id:string,set:string,reviewer:string,covered:{start:number;end:number}[],
  marks:{id:string;trigger:{start:number;end:number};verb:string;voice:string;position:string;
    person:string|null;years:{first:number;last:number}|null}[]) {
  return {id,set,reviewer,covered,marks};
}

function panelSetup(desk:ReturnType<typeof open>) {
  desk.putDocument(source('Panel',panelText,{anchor:era}));
  desk.putDocument(source('Clipping',clipText,{kind:'archive',anchor:era}));
  desk.putBlindSet({id:'PanelRound',document:'Panel',revision:1,
    roster:['EditorA','EditorB','EditorD'],adjudicators:['EditorC']});
  desk.putBlindSet({id:'ClipRound',document:'Clipping',revision:1,
    roster:['EditorA','EditorB'],adjudicators:['EditorC']});
  const spans=panelMarks();
  const full=[{start:0,end:panelText.length}];
  const departStart=panelText.indexOf('徐澄远行');
  const noteStart=panelText.indexOf('徐澄记档');
  const partial=[{start:0,end:departStart},{start:noteStart,end:panelText.length}];
  const a=submission('SubA','PanelRound','EditorA',full,[
    {id:'a1',trigger:spans.restore,verb:'restore',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
    {id:'a2',trigger:spans.register,verb:'register',voice:'narration',position:'negated',person:'AncientXu',years:era},
    {id:'a3',trigger:spans.collect,verb:'collect',voice:'narration',position:'affirmed',person:'Fei',years:era},
    {id:'a4',trigger:spans.depart,verb:'depart',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
    {id:'a5',trigger:spans.note,verb:'register',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
    {id:'a6',trigger:spans.merged,verb:'restore',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
  ]);
  const b=submission('SubB','PanelRound','EditorB',partial,[
    {id:'b1',trigger:spans.restore,verb:'restore',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
    {id:'b2',trigger:spans.register,verb:'register',voice:'narration',position:'negated',person:'Fei',years:era},
    {id:'b3',trigger:spans.collect,verb:'collect',voice:'documented',position:'affirmed',person:'Fei',years:era},
    {id:'b4',trigger:spans.mend,verb:'restore',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
    {id:'b5',trigger:spans.keep,verb:'collect',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
  ]);
  const clipRegister=segment(clipText,'登记');
  const a2=submission('ClipA','ClipRound','EditorA',[{start:0,end:clipText.length}],[
    {id:'ca',trigger:clipRegister,verb:'register',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
  ]);
  const b2=submission('ClipB','ClipRound','EditorB',[{start:0,end:clipText.length}],[
    {id:'cb',trigger:clipRegister,verb:'register',voice:'narration',position:'affirmed',person:'Fei',years:era},
  ]);
  return {a,b,a2,b2,spans,clipRegister};
}

test('blind review reconciles coverage, coordinates and disputes, then releases determined fields',()=>{
  const desk=open();
  try {
    const {a,b,a2,b2,spans,clipRegister}=panelSetup(desk);
    assert.equal(desk.putBlindSet({id:'PanelRound',document:'Panel',revision:1,
      roster:['EditorA','EditorB','EditorD'],adjudicators:['EditorC']}).created,false);
    failure(()=>desk.putBlindSet({id:'PanelRound',document:'Panel',revision:1,
      roster:['EditorA','EditorB'],adjudicators:['EditorC']}),'set-conflict');
    assert.equal(desk.putBlindSubmission(a).created,true);
    assert.equal(desk.putBlindSubmission(a).created,false);
    assert.equal(desk.putBlindSubmission(b).created,true);
    assert.equal(desk.putBlindSubmission(a2).created,true);
    assert.equal(desk.putBlindSubmission(b2).created,true);
    failure(()=>desk.blindComparison('PanelRound'),'missing-comparison');
    const closed=desk.closeBlindSet('PanelRound');
    assert.equal(closed.created,true);
    assert.equal(closed.seq,1);
    const clipClosed=desk.closeBlindSet('ClipRound');
    assert.equal(desk.closeBlindSet('PanelRound').created,false);

    const comparison=desk.blindComparison('PanelRound');
    assert.equal(comparison.digest,closed.digest);
    assert.equal(comparison.groups.length,6);
    const [g1,g2,g3,g4,g5,g6]=comparison.groups;
    assert.equal(g1.coordinates,'identical');
    assert.equal(g1.presenceStatus,'agreed-present');
    assert.equal(g1.attributes.verb.status,'agreed');
    assert.deepEqual(g2.attributes.person,{status:'disputed',values:['AncientXu','Fei']});
    assert.equal(g2.attributes.position.status,'agreed');
    assert.equal(g2.attributes.years.status,'agreed');
    assert.deepEqual(g3.attributes.voice,{status:'disputed',values:['documented','narration']});
    assert.equal(g3.attributes.person.status,'agreed');
    assert.deepEqual(g4.presence,[{reviewer:'EditorA',status:'marked'},{reviewer:'EditorB',status:'unseen'}]);
    assert.equal(g4.presenceStatus,'single');
    assert.deepEqual(g5.presence,[{reviewer:'EditorA',status:'marked'},{reviewer:'EditorB',status:'explicit-none'}]);
    assert.equal(g5.presenceStatus,'disputed');
    assert.equal(g6.coordinates,'reconcilable');
    assert.equal(g6.merged,true);
    assert.deepEqual(g6.attributes.verb,{status:'disputed',values:['collect','restore']});
    assert.equal(g6.attributes.person.status,'agreed');
    assert.deepEqual(comparison.roster.map(row=>[row.reviewer,row.submission]),
      [['EditorA','SubA'],['EditorB','SubB'],['EditorD',null]]);

    const round1=desk.putBlindRelease({id:'Round1',sets:['PanelRound','ClipRound']});
    assert.equal(round1.created,true);
    assert.equal(desk.blindRelease('Round1').statements,7);
    const before=desk.blindReleaseSearch('Round1',{person:'AncientXu',verb:'register'});
    assert.equal(before.total,0);
    const toneOnly=desk.blindReleaseSearch('Round1',{position:'negated'});
    assert.equal(toneOnly.total,1);
    assert.deepEqual(toneOnly.matches[0].open,['person']);
    assert.equal(toneOnly.matches[0].determined.position,'negated');
    assert.equal(desk.blindReleaseSearch('Round1',{person:'AncientXu'}).total,2);
    assert.equal(desk.blindReleaseSearch('Round1',{voice:'narration'}).total,4);
    assert.equal(desk.blindReleaseConflicts('Round1').items.length,0);

    const ruling={id:'Rule1',set:'PanelRound',group:g2.span,attribute:'person',value:'AncientXu',
      basis:closed.digest,adjudicator:'EditorC',note:'核对原文确认归属'};
    failure(()=>desk.putBlindRuling({...ruling,adjudicator:'EditorA'}),'unknown-adjudicator');
    failure(()=>desk.putBlindRuling({...ruling,basis:'0'.repeat(64)}),'unknown-basis');
    failure(()=>desk.putBlindRuling({...ruling,group:{start:0,end:1}}),'unknown-group');
    failure(()=>desk.putBlindRuling({...ruling,group:g1.span,attribute:'verb',value:'restore'}),
      'attribute-not-open');
    assert.equal(desk.putBlindRuling(ruling).current,true);
    assert.equal(desk.putBlindRuling(ruling).created,false);
    failure(()=>desk.putBlindRuling({...ruling,id:'Rule1b'}),'ruling-conflict');
    assert.equal(desk.putBlindRuling({id:'Rule2',set:'ClipRound',group:clipRegister,
      attribute:'person',value:'AncientXu',basis:clipClosed.digest,adjudicator:'EditorC',
      note:'核对原文确认归属'}).created,true);

    desk.putBlindRelease({id:'Round2',sets:['PanelRound','ClipRound']});
    const after=desk.blindReleaseSearch('Round2',{person:'AncientXu',verb:'register'});
    assert.equal(after.total,2);
    assert.deepEqual(after.matches.map(row=>row.determined.position).sort(),['affirmed','negated']);
    const conflicts=desk.blindReleaseConflicts('Round2');
    assert.equal(conflicts.items.length,1);
    assert.equal(conflicts.items[0].group,'AncientXu/register');
    assert.deepEqual(conflicts.items[0].affirmingLineages,['Clipping']);
    assert.deepEqual(conflicts.items[0].denyingLineages,['Panel']);
    assert.equal(desk.replayBlindRelease('Round1').verified,true);
    assert.equal(desk.blindReleaseSearch('Round1',{person:'AncientXu',verb:'register'}).total,0);

    const late=desk.putBlindSubmission(submission('SubD','PanelRound','EditorD',
      [{start:0,end:panelText.indexOf('徐澄远行')}],[
      {id:'d1',trigger:spans.restore,verb:'restore',voice:'narration',position:'affirmed',person:'AncientXu',years:era},
      {id:'d2',trigger:spans.register,verb:'register',voice:'narration',position:'negated',person:'AncientXu',years:era},
    ]));
    assert.equal(late.seq,2);
    assert.notEqual(late.digest,closed.digest);
    const status=desk.blindSetStatus('PanelRound');
    assert.equal(status.seq,2);
    assert.deepEqual(status.roster.map(row=>row.submitted),[true,true,true]);
    assert.equal(status.rulings.length,1);
    assert.equal(status.rulings[0].id,'Rule1');
    assert.equal(status.rulings[0].current,false);
    assert.deepEqual(status.rulings[0].stillOpen,{applies:true,relocated:false,span:g2.span});
    assert.equal(desk.blindComparison('PanelRound').digest,late.digest);
    assert.equal(desk.blindComparison('PanelRound',1).digest,closed.digest);
    failure(()=>desk.putBlindRelease({id:'Round2',sets:['PanelRound','ClipRound']}),'release-conflict');
    assert.equal(desk.replayBlindRelease('Round2').verified,true);

    assert.equal(desk.putBlindRuling({...ruling,id:'Rule3',basis:late.digest}).current,true);
    assert.equal(desk.putBlindRuling({id:'Rule4',set:'PanelRound',group:g5.span,attribute:'presence',
      value:'absent',basis:late.digest,adjudicator:'EditorC',note:'核对原文确认无此主张'}).created,true);
    desk.putBlindRelease({id:'Round3',sets:['PanelRound','ClipRound']});
    assert.equal(desk.blindReleaseSearch('Round3',{person:'AncientXu',verb:'register'}).total,2);
    assert.equal(desk.blindReleaseSearch('Round3',{person:'AncientXu',verb:'register',
      position:'affirmed'}).total,1);
    assert.equal(desk.blindRelease('Round3').pending.length,4);
    const collation=desk.blindCollation('PanelRound');
    assert.equal(collation.digest,late.digest);
    assert.equal(collation.groups[1].basis,g2.basis);
    assert.equal(collation.groups[1].determination.decided.person,'AncientXu');
    assert.equal(collation.groups[1].determination.rulings[0],'Rule3');
  } finally {desk.close();}
});

test('blind submissions enforce roster, coverage and closure rules',()=>{
  const desk=open();
  try {
    const text='1474年徐澄修复木函。';
    desk.putDocument(source('Solo',text,{anchor:era}));
    failure(()=>desk.putBlindSet({id:'Bad',document:'Solo',revision:1,
      roster:['A1','A2'],adjudicators:['A1']}),'overlapping-role');
    failure(()=>desk.putBlindSet({id:'Bad',document:'Solo',revision:1,
      roster:['A1','A1'],adjudicators:['Z1']}),'duplicate-reviewer');
    failure(()=>desk.putBlindSet({id:'Bad',document:'Missing',revision:1,
      roster:['A1','A2'],adjudicators:['Z1']}),'missing-document');
    desk.putBlindSet({id:'SoloRound',document:'Solo',revision:1,roster:['A1','A2'],adjudicators:['Z1']});
    desk.putBlindSet({id:'OpenRound',document:'Solo',revision:1,roster:['A1','A2'],adjudicators:['Z1']});
    const restore=segment(text,'修复');
    const base={set:'SoloRound',reviewer:'A1',covered:[{start:0,end:text.length}],
      marks:[{id:'m1',trigger:restore,verb:'restore',voice:'narration',position:'affirmed',
        person:'AncientXu',years:era}]};
    failure(()=>desk.putBlindSubmission({...base,id:'S0',set:'Missing'}),'missing-set');
    failure(()=>desk.putBlindSubmission({...base,id:'S0',reviewer:'A3'}),'unknown-reviewer');
    failure(()=>desk.putBlindSubmission({...base,id:'S0',reviewer:'A1',
      covered:[{start:0,end:3}]}),'mark-outside-coverage');
    failure(()=>desk.putBlindSubmission({...base,id:'S0',reviewer:'A1',
      covered:[{start:0,end:5},{start:4,end:text.length}]}),'overlapping-coverage');
    failure(()=>desk.putBlindSubmission({...base,id:'S0',reviewer:'A1',
      marks:[base.marks[0],{...base.marks[0],id:'m2',trigger:{start:restore.start,end:restore.end+1}}]}),
      'overlapping-mark');
    failure(()=>desk.putBlindSubmission({...base,id:'S0',reviewer:'A1',
      marks:[base.marks[0],{...base.marks[0]}]}),'duplicate-mark');
    assert.equal(desk.putBlindSubmission({...base,id:'S1',reviewer:'A1'}).created,true);
    failure(()=>desk.putBlindSubmission({...base,id:'S1',reviewer:'A1',
      marks:[{...base.marks[0],person:'Fei'}]}),'submission-conflict');
    failure(()=>desk.putBlindSubmission({...base,id:'S2',reviewer:'A1'}),'reviewer-already-submitted');
    failure(()=>desk.closeBlindSet('OpenRound'),'empty-set');
    desk.putBlindSubmission({...base,id:'S3',set:'OpenRound',reviewer:'A1'});
    failure(()=>desk.putBlindRuling({id:'R0',set:'OpenRound',group:restore,attribute:'person',
      value:'AncientXu',basis:'0'.repeat(64),adjudicator:'Z1',note:'核'}),'set-not-closed');
    failure(()=>desk.putBlindRelease({id:'TooEarly',sets:['OpenRound']}),'set-not-closed');
    failure(()=>desk.blindComparison('OpenRound'),'missing-comparison');
    failure(()=>desk.blindCollation('OpenRound'),'set-not-closed');
    const closed=desk.closeBlindSet('SoloRound');
    assert.equal(closed.seq,1);
    const comparison=desk.blindComparison('SoloRound');
    assert.equal(comparison.groups[0].presenceStatus,'single');
    assert.deepEqual(comparison.groups[0].presence,[{reviewer:'A1',status:'marked'}]);
    const release=desk.putBlindRelease({id:'SoloRelease',sets:['SoloRound']});
    assert.equal(release.created,true);
    assert.equal(desk.blindReleaseSearch('SoloRelease',{}).total,0);
    assert.equal(desk.blindRelease('SoloRelease').pending.length,1);
    assert.equal(desk.putBlindRuling({id:'R1',set:'SoloRound',group:restore,attribute:'presence',
      value:'present',basis:closed.digest,adjudicator:'Z1',note:'核对原文确认'}).created,true);
    assert.equal(desk.putBlindRuling({id:'R2',set:'SoloRound',group:restore,attribute:'person',
      value:'AncientXu',basis:closed.digest,adjudicator:'Z1',note:'核对原文确认'}).created,true);
    desk.putBlindRelease({id:'SoloFinal',sets:['SoloRound']});
    const found=desk.blindReleaseSearch('SoloFinal',{person:'AncientXu'});
    assert.equal(found.total,1);
    assert.deepEqual(found.matches[0].open,['verb','voice','position','years']);
    assert.equal(desk.replayBlindRelease('SoloFinal').verified,true);
  } finally {desk.close();}
});

test('blind review endpoints serve the workflow over HTTP',async t=>{
  const desk=open();
  const server=exhibitServer(desk);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    const complete=once(server,'close');
    server.close();
    await complete;
    desk.close();
  });
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const post=async(path:string,payload:unknown)=>{
    const response=await fetch(base+path,{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
    return {status:response.status,body:await response.json() as Record<string,unknown>};
  };
  const text='1474年徐澄修复木函。';
  const doc=source('Web',text,{anchor:era});
  assert.equal((await post('/documents',doc)).status,201);
  const set={id:'WebRound',document:'Web',revision:1,roster:['E1','E2'],adjudicators:['E3']};
  assert.equal((await post('/blind-sets',set)).status,201);
  const restore=segment(text,'修复');
  const mark=(id:string)=>({id,trigger:restore,verb:'restore',voice:'narration',
    position:'affirmed',person:'AncientXu',years:era});
  const covered=[{start:0,end:text.length}];
  assert.equal((await post('/blind-sets/WebRound/submissions',
    {id:'W1',set:'WebRound',reviewer:'E1',covered,marks:[mark('w1')]})).status,201);
  assert.equal((await post('/blind-sets/WebRound/submissions',
    {id:'W2',set:'WebRound',reviewer:'E2',covered,marks:[{...mark('w2'),person:'Fei'}]})).status,201);
  const closed=await post('/blind-sets/WebRound/close',{});
  assert.equal(closed.status,201);
  const digest=closed.body.digest as string;
  const comparison=await fetch(base+'/blind-sets/WebRound/comparison');
  assert.equal(comparison.status,200);
  const report=await comparison.json() as {digest:string;groups:{basis:string}[]};
  assert.equal(report.digest,digest);
  const collation=await fetch(base+'/blind-sets/WebRound/collation');
  assert.equal(collation.status,200);
  const reading=await collation.json() as {groups:{basis:string}[]};
  assert.equal(reading.groups[0].basis,report.groups[0].basis);
  const status=await fetch(base+'/blind-sets/WebRound');
  assert.equal((await status.json() as {closed:boolean}).closed,true);
  const ruling=await post('/blind-sets/WebRound/rulings',{id:'WR1',set:'WebRound',
    group:restore,attribute:'person',value:'AncientXu',basis:digest,adjudicator:'E3',note:'核'});
  assert.equal(ruling.status,201);
  assert.equal((await post('/blind-releases',{id:'WebRelease',sets:['WebRound']})).status,201);
  const found=await post('/blind-releases/WebRelease/search',{person:'AncientXu'});
  assert.equal(found.status,200);
  assert.equal(found.body.total,1);
  const replay=await fetch(base+'/blind-releases/WebRelease/replay');
  assert.equal((await replay.json() as {verified:boolean}).verified,true);
  const conflicts=await fetch(base+'/blind-releases/WebRelease/conflicts');
  assert.equal(conflicts.status,200);
});

import { choice,fields,integer,key,list,object,word } from './input.js';
import { compareText,inYears,includes,need,positions,shares,splitBoundary,voices } from './model.js';
import type { Document,Position,Registry,Span,Voice,YearRange } from './model.js';
import { digest } from './evidence.js';

export type Attribute='verb'|'voice'|'position'|'person'|'years';
export const attributeNames:Attribute[]=['verb','voice','position','person','years'];
export type RulingAttribute=Attribute|'presence';
const rulingAttributes:RulingAttribute[]=['verb','voice','position','person','years','presence'];
export type Value=string|YearRange|null;

export interface BlindSet {
  id:string;
  document:string;
  revision:number;
  roster:string[];
  adjudicators:string[];
}

export interface BlindMark {
  id:string;
  trigger:Span;
  verb:string;
  voice:Voice;
  position:Position;
  person:string|null;
  years:YearRange|null;
}

export interface BlindSubmission {
  id:string;
  set:string;
  reviewer:string;
  covered:Span[];
  marks:BlindMark[];
}

export interface Ruling {
  id:string;
  set:string;
  group:Span;
  attribute:RulingAttribute;
  value:Value;
  basis:string;
  adjudicator:string;
  note:string;
}

export interface ReleaseManifest {
  id:string;
  sets:string[];
}

export interface AttributeState {
  status:'agreed'|'disputed'|'single';
  values:Value[];
}

export interface ComparisonGroup {
  span:Span;
  basis:string;
  raw:string;
  coordinates:'identical'|'reconcilable';
  merged:boolean;
  marks:{reviewer:string;submission:string;mark:string;trigger:Span;verb:string;
    voice:Voice;position:Position;person:string|null;years:YearRange|null}[];
  presence:{reviewer:string;status:'marked'|'explicit-none'|'unseen'}[];
  presenceStatus:'agreed-present'|'disputed'|'single';
  attributes:Record<Attribute,AttributeState>;
}

export interface ComparisonReport {
  set:string;
  seq:number;
  document:string;
  revision:number;
  lineage:string;
  registry:string;
  roster:{reviewer:string;submission:string|null}[];
  groups:ComparisonGroup[];
}

export type Determination=
  {status:'determined';value:Value;origin:'agreement'|'ruling';ruling:string|null}|
  {status:'open';candidates:Value[]};

export interface ReleaseEntry {
  set:string;
  document:string;
  revision:number;
  lineage:string;
  span:Span;
  basis:string;
  raw:string;
  presence:'present'|'absent'|'undetermined';
  attributes:Record<Attribute,Determination>;
  open:string[];
  marks:{reviewer:string;mark:string}[];
  rulings:string[];
  releaseBasis:string;
}

function yearValue(raw:unknown,path:string):YearRange|null {
  if(raw===null) return null;
  const data=object(raw,path);
  fields(data,['first','last'],path);
  const first=integer(data.first,path+'.first',1,9999);
  return {first,last:integer(data.last,path+'.last',first,9999)};
}

export function blindSet(raw:unknown):BlindSet {
  const data=object(raw,'blind set');
  fields(data,['id','document','revision','roster','adjudicators'],'blind set');
  const roster=list(data.roster,'roster',2,4,(x,f)=>key(x,f)).sort(compareText);
  need(new Set(roster).size===roster.length,'duplicate-reviewer','初审名单有重复人员');
  const adjudicators=list(data.adjudicators,'adjudicators',1,3,(x,f)=>key(x,f)).sort(compareText);
  need(new Set(adjudicators).size===adjudicators.length,'duplicate-adjudicator','裁决名单有重复人员');
  need(!adjudicators.some(name=>roster.includes(name)),'overlapping-role','裁决人不能同时担任初审');
  return {id:key(data.id,'blind set id'),document:key(data.document,'document'),
    revision:integer(data.revision,'revision',1,10000),roster,adjudicators};
}

function span(raw:unknown,path:string):Span {
  const data=object(raw,path);
  fields(data,['start','end'],path);
  const start=integer(data.start,path+'.start',0,99999);
  return {start,end:integer(data.end,path+'.end',start+1,100000)};
}

function blindMark(raw:unknown,path:string,registry:Registry):BlindMark {
  const data=object(raw,path);
  fields(data,['id','trigger','verb','voice','position','person','years'],path);
  const person=data.person===null?null:key(data.person,path+'.person');
  const verb=key(data.verb,path+'.verb');
  need(!person||registry.people.some(row=>row.id===person),'unknown-person','人工标注的人物未登记');
  need(registry.predicates.some(row=>row.id===verb),'unknown-predicate','人工标注的谓词未登记');
  return {id:key(data.id,path+'.id'),trigger:span(data.trigger,path+'.trigger'),verb,
    voice:choice(data.voice,voices,path+'.voice'),
    position:choice(data.position,positions,path+'.position'),
    person,years:yearValue(data.years,path+'.years')};
}

export function blindSubmission(raw:unknown,registry:Registry):BlindSubmission {
  const data=object(raw,'blind submission');
  fields(data,['id','set','reviewer','covered','marks'],'blind submission');
  const covered=list(data.covered,'covered',1,400,span).sort((a,b)=>a.start-b.start||a.end-b.end);
  for(let i=1;i<covered.length;i++)
    need(covered[i-1].end<=covered[i].start,'overlapping-coverage','查看范围互相重叠');
  const marks=list(data.marks,'marks',0,4000,(x,f)=>blindMark(x,f,registry));
  const ids=new Set<string>();
  const triggers:Span[]=[];
  for(const mark of marks) {
    need(!ids.has(mark.id),'duplicate-mark','同一提交中标注编号重复');
    ids.add(mark.id);
    need(!triggers.some(trigger=>shares(trigger,mark.trigger)),'overlapping-mark','同一提交中触发区间重叠');
    triggers.push(mark.trigger);
  }
  return {id:key(data.id,'blind submission id'),set:key(data.set,'set'),
    reviewer:key(data.reviewer,'reviewer'),covered,marks};
}

export function checkSubmissionText(submission:BlindSubmission,text:string) {
  for(const part of [...submission.covered,...submission.marks.map(mark=>mark.trigger)]) {
    need(part.end<=text.length&&splitBoundary(text,part.start)&&splitBoundary(text,part.end),
      'invalid-offset','人工标注坐标不属于完整字符');
  }
  for(const mark of submission.marks)
    need(submission.covered.some(range=>includes(mark.trigger,range)),
      'mark-outside-coverage','标注不在声明的查看范围内');
}

export function ruling(raw:unknown):Ruling {
  const data=object(raw,'ruling');
  fields(data,['id','set','group','attribute','value','basis','adjudicator','note'],'ruling');
  const attribute=choice(data.attribute,rulingAttributes,'attribute');
  const basis=word(data.basis,'basis',64);
  need(/^[a-f0-9]{64}$/.test(basis),'invalid-digest','裁决前件指纹格式错误');
  let value:Value;
  if(attribute==='years') value=yearValue(data.value,'value');
  else if(attribute==='person') value=data.value===null?null:key(data.value,'value');
  else if(attribute==='presence') value=choice(data.value,['present','absent'],'value');
  else if(attribute==='voice') value=choice(data.value,voices,'value');
  else if(attribute==='position') value=choice(data.value,positions,'value');
  else value=key(data.value,'value');
  return {id:key(data.id,'ruling id'),set:key(data.set,'set'),group:span(data.group,'group'),
    attribute,value,basis,adjudicator:key(data.adjudicator,'adjudicator'),
    note:word(data.note,'note',1000)};
}

export function releaseManifest(raw:unknown):ReleaseManifest {
  const data=object(raw,'blind release');
  fields(data,['id','sets'],'blind release');
  const sets=list(data.sets,'sets',1,35,(x,f)=>key(x,f)).sort(compareText);
  need(new Set(sets).size===sets.length,'duplicate-set','展册重复引用同一提交组合');
  return {id:key(data.id,'blind release id'),sets};
}

interface FlatMark {
  reviewer:string;
  submission:string;
  mark:BlindMark;
}

function ordered(values:Map<string,Value>):Value[] {
  return [...values.values()].sort((a,b)=>compareText(JSON.stringify(a)??'null',JSON.stringify(b)??'null'));
}

function stateFor(marks:BlindMark[],reviewers:number,pick:(mark:BlindMark)=>Value):AttributeState {
  const seen=new Map<string,Value>();
  for(const mark of marks) {
    const value=pick(mark);
    const tag=JSON.stringify(value)??'null';
    if(!seen.has(tag)) seen.set(tag,value);
  }
  const values=ordered(seen);
  return {status:values.length>1?'disputed':reviewers>1?'agreed':'single',values};
}

function groupView(doc:Document,submissions:BlindSubmission[],cluster:FlatMark[],registryDigest:string):ComparisonGroup {
  const start=Math.min(...cluster.map(item=>item.mark.trigger.start));
  const end=Math.max(...cluster.map(item=>item.mark.trigger.end));
  const place={start,end};
  const raw=doc.text.slice(start,end);
  const basis=digest({document:doc.id,revision:doc.revision,lineage:doc.lineage,
    registry:registryDigest,start,end,raw});
  const distinct=new Set(cluster.map(item=>item.mark.trigger.start+'/'+item.mark.trigger.end));
  const tallies=new Map<string,number>();
  for(const item of cluster) tallies.set(item.reviewer,(tallies.get(item.reviewer)??0)+1);
  const counts=[...tallies.values()];
  let merged=counts.some(count=>count!==counts[0]);
  const orderedCluster=[...cluster].sort((a,b)=>a.mark.trigger.start-b.mark.trigger.start||
    b.mark.trigger.end-a.mark.trigger.end);
  let edge=-1,edgeKey='';
  for(const item of orderedCluster) {
    const tag=item.mark.trigger.start+'/'+item.mark.trigger.end;
    if(item.mark.trigger.end<=edge&&tag!==edgeKey) merged=true;
    if(item.mark.trigger.end>edge) {edge=item.mark.trigger.end;edgeKey=tag;}
  }
  const marked=new Set(cluster.map(item=>item.reviewer));
  const presence=submissions.map(submission=>{
    if(marked.has(submission.reviewer)) return {reviewer:submission.reviewer,status:'marked' as const};
    const examined=submission.covered.some(range=>includes(place,range));
    return {reviewer:submission.reviewer,status:examined?'explicit-none' as const:'unseen' as const};
  });
  const presenceStatus:ComparisonGroup['presenceStatus']=
    presence.some(row=>row.status==='explicit-none')?'disputed':
    marked.size>=2&&presence.every(row=>row.status==='marked')?'agreed-present':'single';
  const marks=cluster.map(item=>item.mark);
  return {
    span:place,basis,raw,
    coordinates:distinct.size===1?'identical':'reconcilable',
    merged,
    marks:cluster.map(item=>({reviewer:item.reviewer,submission:item.submission,mark:item.mark.id,
      trigger:item.mark.trigger,verb:item.mark.verb,voice:item.mark.voice,position:item.mark.position,
      person:item.mark.person,years:item.mark.years})),
    presence,presenceStatus,
    attributes:{
      verb:stateFor(marks,marked.size,mark=>mark.verb),
      voice:stateFor(marks,marked.size,mark=>mark.voice),
      position:stateFor(marks,marked.size,mark=>mark.position),
      person:stateFor(marks,marked.size,mark=>mark.person),
      years:stateFor(marks,marked.size,mark=>mark.years),
    },
  };
}

export function reconcile(doc:Document,set:BlindSet,submissions:BlindSubmission[],seq:number,
  registryDigest:string):ComparisonReport {
  const flat:FlatMark[]=[];
  for(const submission of submissions)
    for(const mark of submission.marks) flat.push({reviewer:submission.reviewer,submission:submission.id,mark});
  flat.sort((a,b)=>a.mark.trigger.start-b.mark.trigger.start||a.mark.trigger.end-b.mark.trigger.end||
    compareText(a.reviewer,b.reviewer)||compareText(a.mark.id,b.mark.id));
  const clusters:FlatMark[][]=[];
  let current:FlatMark[]=[],edge=-1;
  for(const item of flat) {
    if(current.length&&item.mark.trigger.start>=edge) {
      clusters.push(current);
      current=[];
      edge=-1;
    }
    current.push(item);
    edge=Math.max(edge,item.mark.trigger.end);
  }
  if(current.length) clusters.push(current);
  return {
    set:set.id,seq,document:doc.id,revision:doc.revision,lineage:doc.lineage,registry:registryDigest,
    roster:set.roster.map(reviewer=>({reviewer,
      submission:submissions.find(row=>row.reviewer===reviewer)?.id??null})),
    groups:clusters.map(cluster=>groupView(doc,submissions,cluster,registryDigest)),
  };
}

export function determine(comparison:ComparisonReport,rulings:Ruling[]):ReleaseEntry[] {
  const byTarget=new Map<string,Ruling>();
  for(const item of rulings) {
    const target=comparison.groups.find(group=>group.span.start===item.group.start&&
      group.span.end===item.group.end);
    need(target,'release-scope','裁决引用的位置不在封存比较中',500);
    byTarget.set(item.group.start+'/'+item.group.end+'/'+item.attribute,item);
  }
  return comparison.groups.map(group=>{
    const prefix=group.span.start+'/'+group.span.end+'/';
    const applied:string[]=[];
    const open:string[]=[];
    let presence:ReleaseEntry['presence'];
    const presenceRuling=byTarget.get(prefix+'presence');
    if(presenceRuling) {
      presence=presenceRuling.value==='present'?'present':'absent';
      applied.push(presenceRuling.id);
    } else if(group.presenceStatus==='agreed-present') presence='present';
    else { presence='undetermined';open.push('presence'); }
    const attributes={} as Record<Attribute,Determination>;
    for(const name of attributeNames) {
      const item=byTarget.get(prefix+name);
      if(item) {
        attributes[name]={status:'determined',value:item.value,origin:'ruling',ruling:item.id};
        applied.push(item.id);
        continue;
      }
      const state=group.attributes[name];
      if(state.status==='agreed')
        attributes[name]={status:'determined',value:state.values[0],origin:'agreement',ruling:null};
      else { attributes[name]={status:'open',candidates:state.values};open.push(name); }
    }
    const determined:Record<string,Value>={};
    for(const name of attributeNames) {
      const item=attributes[name];
      if(item.status==='determined') determined[name]=item.value;
    }
    return {
      set:comparison.set,document:comparison.document,revision:comparison.revision,
      lineage:comparison.lineage,span:group.span,basis:group.basis,raw:group.raw,
      presence,attributes,open,
      marks:group.marks.map(item=>({reviewer:item.reviewer,mark:item.mark})),
      rulings:applied,
      releaseBasis:digest({basis:group.basis,presence,determined,rulings:applied}),
    };
  });
}

function releaseQuery(raw:unknown) {
  const data=object(raw,'release query');
  fields(data,['person','verb','voice','position','years','limit'],'release query');
  let years:YearRange|null=null;
  if(data.years!==undefined) {
    const limits=object(data.years,'years');
    fields(limits,['first','last'],'years');
    const first=integer(limits.first,'years.first',1,9999);
    years={first,last:integer(limits.last,'years.last',first,9999)};
  }
  return {
    person:data.person===undefined?null:key(data.person,'person'),
    verb:data.verb===undefined?null:key(data.verb,'verb'),
    voice:data.voice===undefined?null:choice(data.voice,voices,'voice'),
    position:data.position===undefined?null:choice(data.position,positions,'position'),
    years,limit:data.limit===undefined?50:integer(data.limit,'limit',1,100),
  };
}

function decided(entry:ReleaseEntry,name:Attribute):Value|undefined {
  const item=entry.attributes[name];
  return item.status==='determined'?item.value:undefined;
}

function decidedValues(entry:ReleaseEntry) {
  return Object.fromEntries(attributeNames.flatMap(name=>{
    const value=decided(entry,name);
    return value===undefined?[]:[[name,value]];
  }));
}

function releaseView(entry:ReleaseEntry) {
  return {set:entry.set,document:entry.document,revision:entry.revision,span:entry.span,
    basis:entry.basis,releaseBasis:entry.releaseBasis,raw:entry.raw,presence:entry.presence,
    determined:decidedValues(entry),open:entry.open,rulings:entry.rulings};
}

function orderEntries(entries:ReleaseEntry[]) {
  entries.sort((a,b)=>compareText(a.document,b.document)||a.revision-b.revision||
    a.span.start-b.span.start||a.span.end-b.span.end||compareText(a.set,b.set));
  return entries;
}

export function releaseSearch(entries:ReleaseEntry[],raw:unknown) {
  const query=releaseQuery(raw);
  const matches=entries.filter(entry=>{
    if(entry.presence!=='present') return false;
    if(query.person!==null&&decided(entry,'person')!==query.person) return false;
    if(query.verb!==null&&decided(entry,'verb')!==query.verb) return false;
    if(query.voice!==null&&decided(entry,'voice')!==query.voice) return false;
    if(query.position!==null&&decided(entry,'position')!==query.position) return false;
    if(query.years) {
      const years=decided(entry,'years');
      if(years===null||typeof years!=='object'||!inYears(years,query.years)) return false;
    }
    return true;
  });
  orderEntries(matches);
  return {total:matches.length,open:entries.filter(entry=>entry.open.length).length,
    matches:matches.slice(0,query.limit).map(releaseView)};
}

interface Historical {
  entry:ReleaseEntry;
  person:string;
  verb:string;
  position:'affirmed'|'negated';
  years:YearRange;
}

function historical(entry:ReleaseEntry):Historical|null {
  if(entry.presence!=='present') return null;
  const person=decided(entry,'person'),verb=decided(entry,'verb'),voice=decided(entry,'voice'),
    position=decided(entry,'position'),years=decided(entry,'years');
  if(typeof person!=='string'||typeof verb!=='string') return null;
  if(voice!=='narration'&&voice!=='documented') return null;
  if(position!=='affirmed'&&position!=='negated') return null;
  if(years===null||years===undefined||typeof years!=='object') return null;
  return {entry,person,verb,position,years};
}

export function releaseConflicts(entries:ReleaseEntry[]) {
  const usable=entries.flatMap(entry=>{
    const item=historical(entry);
    return item?[item]:[];
  });
  const groups=new Map<string,{affirm:Historical[];deny:Historical[]}>();
  for(const item of usable) {
    const name=item.person+'/'+item.verb;
    const group=groups.get(name)??{affirm:[],deny:[]};
    groups.set(name,group);
    (item.position==='affirmed'?group.affirm:group.deny).push(item);
  }
  const report=[];
  for(const [group,{affirm,deny}] of groups) {
    if(!affirm.length||!deny.length) continue;
    const years=new Map<string,{first:number;last:number;affirm:Set<string>;deny:Set<string>;witnesses:Set<string>}>();
    for(const yes of affirm) {
      for(const no of deny) {
        if(yes.entry.lineage===no.entry.lineage) continue;
        const first=Math.max(yes.years.first,no.years.first);
        const last=Math.min(yes.years.last,no.years.last);
        if(first>last) continue;
        const index=first+'-'+last;
        const row=years.get(index)??{first,last,affirm:new Set(),deny:new Set(),witnesses:new Set()};
        row.affirm.add(yes.entry.lineage);
        row.deny.add(no.entry.lineage);
        row.witnesses.add(yes.entry.releaseBasis);
        row.witnesses.add(no.entry.releaseBasis);
        years.set(index,row);
      }
    }
    for(const row of [...years.values()].sort((a,b)=>a.first-b.first||a.last-b.last)) {
      const witnesses=usable.filter(item=>row.witnesses.has(item.entry.releaseBasis))
        .sort((a,b)=>compareText(a.entry.document,b.entry.document)||a.entry.revision-b.entry.revision||
          a.entry.span.start-b.entry.span.start);
      report.push({group,first:row.first,last:row.last,
        affirmingLineages:[...row.affirm].sort(compareText),denyingLineages:[...row.deny].sort(compareText),
        witnesses:witnesses.map(item=>({set:item.entry.set,document:item.entry.document,
          revision:item.entry.revision,basis:item.entry.basis,releaseBasis:item.entry.releaseBasis,
          position:item.position,raw:item.entry.raw}))});
    }
  }
  return report.sort((a,b)=>compareText(a.group,b.group)||a.first-b.first||a.last-b.last);
}

function stillApplies(comparison:ComparisonReport,item:Ruling) {
  const exact=comparison.groups.find(group=>group.span.start===item.group.start&&
    group.span.end===item.group.end);
  const moved=exact??comparison.groups.find(group=>shares(group.span,item.group));
  if(!moved) return {applies:false,relocated:false,span:null};
  const open=item.attribute==='presence'?moved.presenceStatus!=='agreed-present':
    moved.attributes[item.attribute].status!=='agreed';
  return {applies:open,relocated:exact===undefined,span:moved.span};
}

export function blindStatus(set:BlindSet,submissions:BlindSubmission[],
  latest:{seq:number;digest:string}|null,comparison:ComparisonReport|null,rulings:Ruling[]) {
  const byReviewer=new Map(submissions.map(row=>[row.reviewer,row]));
  const tally=(status:'disputed'|'single')=>comparison?{
    presence:comparison.groups.filter(group=>group.presenceStatus===status).length,
    ...Object.fromEntries(attributeNames.map(name=>[name,
      comparison.groups.filter(group=>group.attributes[name].status===status).length])),
  }:null;
  return {
    set:set.id,document:set.document,revision:set.revision,
    roster:set.roster.map(reviewer=>({reviewer,submitted:byReviewer.has(reviewer),
      submission:byReviewer.get(reviewer)?.id??null})),
    adjudicators:set.adjudicators,
    closed:comparison!==null,seq:latest?.seq??null,digest:latest?.digest??null,
    submissions:submissions.map(row=>({id:row.id,reviewer:row.reviewer,
      marks:row.marks.length,covered:row.covered})),
    groups:comparison?.groups.length??null,
    disputes:tally('disputed'),single:tally('single'),
    rulings:rulings.map(item=>{
      const current=latest!==null&&item.basis===latest.digest;
      return {id:item.id,group:item.group,attribute:item.attribute,value:item.value,
        adjudicator:item.adjudicator,basis:item.basis,current,
        stillOpen:!current&&comparison?stillApplies(comparison,item):null};
    }),
  };
}

export function collate(comparison:ComparisonReport,entries:ReleaseEntry[]) {
  return {
    set:comparison.set,seq:comparison.seq,document:comparison.document,revision:comparison.revision,
    groups:comparison.groups.map((group,index)=>({
      span:group.span,basis:group.basis,raw:group.raw,coordinates:group.coordinates,merged:group.merged,
      marks:group.marks,presence:group.presence,
      determination:{
        presence:entries[index].presence,
        decided:decidedValues(entries[index]),
        open:entries[index].open,rulings:entries[index].rulings,releaseBasis:entries[index].releaseBasis,
      },
    })),
  };
}
